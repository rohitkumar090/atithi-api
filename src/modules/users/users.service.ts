import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import QRCode from 'qrcode';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import { auditRequestMetadata } from '../../common/audit-request-context.js';
import {
  AuthService,
  hashPassword,
  normalizeEmail,
} from '../auth/auth.service.js';
import { TrashService } from '../trash/trash.service.js';
import type { CreateUserDto, UpdateUserDto } from './users.dto.js';

const USER_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const USER_PHOTO_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

interface UploadedUserPhoto {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly config: ConfigService,
    private readonly trash: TrashService,
  ) {}

  async list(
    page: number,
    limit: number,
    search: string,
    filters: {
      userType?: 'ADMINISTRATION' | 'NON_ADMINISTRATION';
      status?: 'ACTIVE' | 'INACTIVE';
      roleId?: string;
    } = {},
  ) {
    const showAll = limit === 0;
    const currentPage = showAll ? 1 : page;
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      ...(filters.userType ? { userType: filters.userType } : {}),
      ...(filters.status
        ? {
            status:
              filters.status === 'ACTIVE' ? 'ACTIVE' : { not: 'ACTIVE' },
          }
        : {}),
      ...(filters.roleId
        ? {
            roleAssignments: {
              some: {
                roleId: filters.roleId,
                isActive: true,
                role: { isActive: true },
              },
            },
          }
        : {}),
      ...(search
        ? {
            OR: [
              {
                fullName: {
                  contains: search,
                  mode: Prisma.QueryMode.insensitive,
                },
              },
              {
                email: { contains: search, mode: Prisma.QueryMode.insensitive },
              },
              {
                employeeProfile: {
                  employeeCode: {
                    contains: search,
                    mode: Prisma.QueryMode.insensitive,
                  },
                },
              },
            ],
          }
        : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        ...(showAll ? {} : { skip: (page - 1) * limit, take: limit }),
        orderBy: { createdAt: 'desc' },
        include: {
          employeeProfile: true,
          inchargeLocations: {
            select: { id: true, name: true },
          },
          roleAssignments: {
            where: { isActive: true, role: { isActive: true } },
            include: { role: { select: { id: true, code: true, name: true } } },
          },
        },
      }),
      this.prisma.user.count({ where }),
    ]);
    return {
      items: items.map(publicUser),
      page: currentPage,
      limit: showAll ? total : limit,
      total,
      totalPages: showAll ? 1 : Math.max(1, Math.ceil(total / limit)),
    };
  }

  async detail(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      include: {
        organization: { select: { name: true } },
        employeeProfile: {
          include: { department: { select: { id: true, name: true } } },
        },
        identityCard: { select: { cardNumber: true, issuedAt: true } },
        inchargeLocations: { select: { id: true, name: true } },
        roleAssignments: {
          where: { isActive: true, role: { isActive: true } },
          include: {
            role: { select: { id: true, code: true, name: true } },
            department: { select: { id: true, name: true } },
            location: { select: { id: true, name: true } },
          },
        },
      },
    });
    if (!user) throw new NotFoundException('User not found');

    return {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      userType: user.userType,
      status: user.status,
      mustChangePassword: user.mustChangePassword,
      emailVerifiedAt: user.emailVerifiedAt,
      lastLoginAt: user.lastLoginAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      profilePhotoUrl: user.profilePhotoPath
        ? `/admin/users/${user.id}/photo`
        : null,
      organizationName: user.organization.name,
      employeeProfile: user.employeeProfile
        ? {
            employeeCode: user.employeeProfile.employeeCode,
            designation: user.employeeProfile.designation,
            departmentName: user.employeeProfile.departmentName,
            department: user.employeeProfile.department,
          }
        : null,
      roles: user.roleAssignments.map((assignment) => ({
        id: assignment.role.id,
        code: assignment.role.code,
        name: assignment.role.name,
        scopeType: assignment.scopeType,
        scopeKey: assignment.scopeKey,
        department: assignment.department,
        location: assignment.location,
      })),
      locations: user.inchargeLocations,
      identityCard: user.identityCard,
    };
  }

  async create(dto: CreateUserDto, actorId: string) {
    this.auth.assertAccountEmailConfigured();
    const email = dto.email.trim();
    const emailNormalized = normalizeEmail(email);
    if (
      emailNormalized ===
      normalizeEmail(
        this.config.get<string>('BOOTSTRAP_ADMIN_EMAIL') ?? 'admin@admin.com',
      )
    ) {
      throw new ConflictException(
        'This email is reserved for the bootstrap administrator',
      );
    }
    const org = await this.prisma.organization.findFirstOrThrow({
      orderBy: { createdAt: 'asc' },
    });
    const roles = await this.prisma.role.findMany({
      where: { id: { in: dto.roleIds }, isActive: true },
      select: { id: true, code: true },
    });
    if (roles.length !== new Set(dto.roleIds).size) {
      throw new NotFoundException(
        'One or more selected roles do not exist or are inactive',
      );
    }
    if (roles.some((role) => role.code === 'SUPER_ADMIN')) {
      throw new ForbiddenException(
        'The Super Admin role is reserved for the bootstrap account',
      );
    }

    try {
      const temporaryPassword = randomBytes(18).toString('base64url');
      const user = await this.prisma.user.create({
        data: {
          organizationId: org.id,
          email,
          emailNormalized,
          fullName: dto.fullName.trim(),
          phone: dto.phone?.trim() || null,
          userType: dto.userType,
          passwordHash: await hashPassword(temporaryPassword),
          status: 'ACTIVE',
          mustChangePassword: true,
          emailVerifiedAt: new Date(),
          employeeProfile:
            dto.employeeCode || dto.designation
              ? {
                  create: {
                    employeeCode: dto.employeeCode?.trim() || null,
                    designation: dto.designation?.trim() || null,
                  },
                }
              : undefined,
          roleAssignments: {
            create: roles.map((role) => ({
              roleId: role.id,
              assignedBy: actorId,
            })),
          },
        },
        include: {
          employeeProfile: true,
          roleAssignments: {
            include: { role: { select: { id: true, code: true, name: true } } },
          },
        },
      });
      await this.ensureIdentityCard(user.id);
      await this.audit(actorId, 'user.create', 'User', user.id, {
        email: emailNormalized,
      });
      await this.auth.sendAccountCreatedEmail(
        user.email,
        user.fullName,
        temporaryPassword,
      );
      return publicUser(user);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'A user with this email or employee code already exists',
        );
      }
      throw error;
    }
  }

  async update(id: string, dto: UpdateUserDto, actor: AuthenticatedUser) {
    const actorId = actor.id;
    if (dto.email !== undefined) {
      if (!actor.roles?.includes('SUPER_ADMIN')) {
        throw new ForbiddenException(
          'Only a Super Admin can change a user email',
        );
      }
      if (id === actorId) {
        throw new ForbiddenException('You cannot change your own email');
      }
    }

    const user = await this.findUser(id);
    this.assertNotBootstrap(user.emailNormalized);
    const email = dto.email?.trim();
    const emailNormalized = email ? normalizeEmail(email) : undefined;
    if (
      emailNormalized &&
      emailNormalized ===
        normalizeEmail(
          this.config.get<string>('BOOTSTRAP_ADMIN_EMAIL') ?? 'admin@admin.com',
        )
    ) {
      throw new ConflictException(
        'This email is reserved for the bootstrap administrator',
      );
    }

    const updated = await this.prisma.user
      .update({
        where: { id },
        data: {
          email,
          emailNormalized,
          fullName: dto.fullName?.trim(),
          phone: dto.phone?.trim(),
          userType: dto.userType,
          employeeProfile:
            dto.employeeCode !== undefined || dto.designation !== undefined
              ? {
                  upsert: {
                    create: {
                      employeeCode: dto.employeeCode?.trim() || null,
                      designation: dto.designation?.trim() || null,
                    },
                    update: {
                      employeeCode: dto.employeeCode?.trim() || null,
                      designation: dto.designation?.trim() || null,
                    },
                  },
                }
              : undefined,
        },
        include: {
          employeeProfile: true,
          roleAssignments: {
            where: { isActive: true, role: { isActive: true } },
            include: { role: { select: { id: true, code: true, name: true } } },
          },
        },
      })
      .catch((error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          throw new ConflictException(
            'A user with this email or employee code already exists',
          );
        }
        throw error;
      });
    await this.audit(actorId, 'user.update', 'User', id, {
      updatedFields: Object.keys(dto),
    });
    return publicUser(updated);
  }

  async setStatus(
    id: string,
    status: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED',
    actorId: string,
    reason: string,
  ) {
    const user = await this.findUser(id);
    this.assertNotBootstrap(user.emailNormalized);
    if (user.status === 'INVITED' && status === 'ACTIVE') {
      throw new ConflictException(
        'Use the send-login-credentials action to activate this account',
      );
    }
    if (id === actorId && status !== 'ACTIVE') {
      const adminRole = await this.prisma.userRoleAssignment.findFirst({
        where: {
          userId: id,
          isActive: true,
          role: { code: 'SUPER_ADMIN', isActive: true },
        },
      });
      if (adminRole)
        throw new ForbiddenException(
          'You cannot deactivate your own administrator account',
        );
    }
    const updated = await this.prisma.user.update({
      where: { id },
      data: { status },
      include: {
        employeeProfile: true,
        roleAssignments: {
          where: { isActive: true, role: { isActive: true } },
          include: { role: { select: { id: true, code: true, name: true } } },
        },
      },
    });
    if (status !== 'ACTIVE') {
      await this.prisma.authSession.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    await this.audit(actorId, `user.${status.toLowerCase()}`, 'User', id, {
      reason: reason.trim(),
    });
    return publicUser(updated);
  }

  async remove(id: string, actorId: string) {
    const user = await this.findUser(id);
    this.assertNotBootstrap(user.emailNormalized);
    if (id === actorId) {
      throw new ForbiddenException('You cannot delete your own account');
    }

    const superAdminAssignment = await this.prisma.userRoleAssignment.findFirst(
      {
        where: { userId: id, role: { code: 'SUPER_ADMIN' } },
      },
    );
    if (superAdminAssignment) {
      throw new ForbiddenException('The Super Admin account is protected');
    }

    const activeAdminAssignment =
      await this.prisma.userRoleAssignment.findFirst({
        where: {
          userId: id,
          isActive: true,
          role: { code: 'SUPER_ADMIN', isActive: true },
        },
      });
    if (user.status === 'ACTIVE' && activeAdminAssignment) {
      const activeAdminCount = await this.prisma.userRoleAssignment.count({
        where: {
          isActive: true,
          role: { code: 'SUPER_ADMIN', isActive: true },
          user: { status: 'ACTIVE', deletedAt: null },
        },
      });
      if (activeAdminCount <= 1) {
        throw new ConflictException(
          'The last active organization administrator cannot be deleted',
        );
      }
    }

    await this.trash.softDelete('users', id, actorId);
    return { success: true };
  }

  impersonate(
    targetUserId: string,
    actorUserId: string,
    sessionId: string | undefined,
    request: Request & { isImpersonating?: boolean },
    response: Response,
  ) {
    if (request.isImpersonating) {
      throw new ForbiddenException('Nested impersonation is not allowed');
    }
    if (!sessionId) {
      throw new NotFoundException('Administrator session not found');
    }
    return this.auth.startImpersonation(
      targetUserId,
      actorUserId,
      sessionId,
      request,
      response,
    );
  }

  async assignLocations(
    userId: string,
    locationIds: string[],
    actor: AuthenticatedUser,
  ) {
    const user = await this.findUser(userId);
    this.assertNotBootstrap(user.emailNormalized);
    const uniqueLocationIds = Array.from(new Set(locationIds));
    const globalScope =
      actor.scopes?.some((scope) => scope.scopeType === 'GLOBAL') ?? false;
    const departmentIds = (actor.scopes ?? [])
      .filter((scope) => scope.scopeType === 'DEPARTMENT')
      .map((scope) => scope.departmentId)
      .filter((id): id is string => Boolean(id));
    const scopedLocationIds = (actor.scopes ?? [])
      .filter((scope) => scope.scopeType === 'LOCATION')
      .map((scope) => scope.locationId)
      .filter((id): id is string => Boolean(id));
    const scopeTerms = [
      ...(departmentIds.length
        ? [{ departmentId: { in: departmentIds } }]
        : []),
      ...(scopedLocationIds.length
        ? [{ id: { in: scopedLocationIds } }]
        : []),
    ];
    const locations = uniqueLocationIds.length
      ? await this.prisma.location.findMany({
          where: {
            id: { in: uniqueLocationIds },
            organizationId: user.organizationId,
            deletedAt: null,
            ...(globalScope
              ? {}
              : { OR: scopeTerms.length ? scopeTerms : [{ id: { in: [] } }] }),
          },
          select: { id: true },
        })
      : [];
    if (locations.length !== uniqueLocationIds.length) {
      throw new NotFoundException(
        'One or more selected locations do not exist',
      );
    }

    const updatedUser = await this.prisma.user.update({
      where: { id: userId },
      data: {
        inchargeLocations: {
          set: uniqueLocationIds.map((id) => ({ id })),
        },
      },
      select: {
        inchargeLocations: { select: { id: true, name: true } },
      },
    });
    await this.audit(actor.id, 'user.locations.assign', 'User', userId, {
      locationIds: uniqueLocationIds,
    });
    return { locations: updatedUser.inchargeLocations };
  }

  async assignRoles(userId: string, roleIds: string[], actorId: string) {
    const user = await this.findUser(userId);
    this.assertNotBootstrap(user.emailNormalized);
    const roles = await this.prisma.role.findMany({
      where: { id: { in: roleIds }, isActive: true },
      select: { id: true, code: true },
    });
    if (roles.length !== new Set(roleIds).size) {
      throw new NotFoundException(
        'One or more selected roles do not exist or are inactive',
      );
    }
    if (roles.some((role) => role.code === 'SUPER_ADMIN')) {
      throw new ForbiddenException('The Super Admin role cannot be assigned');
    }
    if (userId === actorId) {
      const currentAdminRole = await this.prisma.userRoleAssignment.findFirst({
        where: {
          userId,
          isActive: true,
          role: { code: 'SUPER_ADMIN', isActive: true },
        },
        include: { role: true },
      });
      if (currentAdminRole && !roleIds.includes(currentAdminRole.roleId)) {
        throw new ForbiddenException(
          'You cannot remove your own last administrator role',
        );
      }
    }
    await this.prisma.$transaction(async (transaction) => {
      await transaction.userRoleAssignment.updateMany({
        where: { userId, isActive: true, roleId: { notIn: roleIds } },
        data: { isActive: false },
      });
      for (const role of roles) {
        await transaction.userRoleAssignment.upsert({
          where: {
            userId_roleId_scopeKey: {
              userId,
              roleId: role.id,
              scopeKey: 'GLOBAL',
            },
          },
          create: {
            userId,
            roleId: role.id,
            assignedBy: actorId,
            scopeType: 'GLOBAL',
            scopeKey: 'GLOBAL',
          },
          update: { isActive: true, assignedBy: actorId },
        });
      }
    });
    await this.audit(actorId, 'user.roles.assign', 'User', userId, {
      roleCodes: roles.map((role) => role.code),
    });
    return this.prisma.user
      .findUniqueOrThrow({
        where: { id: userId },
        include: {
          employeeProfile: true,
          roleAssignments: {
            where: { isActive: true, role: { isActive: true } },
            include: { role: { select: { id: true, code: true, name: true } } },
          },
        },
      })
      .then(publicUser);
  }

  async resendCredentials(id: string, actorId: string) {
    const user = await this.findUser(id);
    this.assertNotBootstrap(user.emailNormalized);
    if (
      user.status !== 'INVITED' &&
      !(user.status === 'ACTIVE' && user.mustChangePassword)
    ) {
      throw new ConflictException(
        'Credentials can only be sent to invited accounts or accounts awaiting their first password change',
      );
    }

    const temporaryPassword = randomBytes(18).toString('base64url');
    await this.prisma.user.update({
      where: { id },
      data: {
        passwordHash: await hashPassword(temporaryPassword),
        status: 'ACTIVE',
        mustChangePassword: true,
        emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
      },
    });
    await this.audit(actorId, 'user.credentials.resend', 'User', id, {});
    await this.auth.sendAccountCreatedEmail(
      user.email,
      user.fullName,
      temporaryPassword,
    );
    return { success: true };
  }

  async idCard(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      include: {
        organization: { select: { name: true } },
        employeeProfile: {
          include: { department: { select: { name: true } } },
        },
        roleAssignments: {
          where: { isActive: true, role: { isActive: true } },
          include: { role: { select: { name: true } } },
        },
        identityCard: true,
      },
    });
    if (!user) throw new NotFoundException('User not found');
    const card = user.identityCard ?? (await this.ensureIdentityCard(user.id));
    const qrSvg = await QRCode.toString(`ATITHI-USER:${card.qrToken}`, {
      type: 'svg',
      margin: 1,
      width: 240,
      errorCorrectionLevel: 'H',
    });
    return {
      userId: user.id,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      status: user.status,
      profilePhotoUrl: user.profilePhotoPath
        ? `/admin/users/${user.id}/photo`
        : null,
      cardNumber: card.cardNumber,
      designation: user.employeeProfile?.designation ?? null,
      department: user.employeeProfile?.department?.name ?? null,
      roleNames: user.roleAssignments.map((assignment) => assignment.role.name),
      organizationName: user.organization.name,
      qrSvg,
    };
  }

  async updateProfilePhoto(userId: string, photo: UploadedUserPhoto | undefined) {
    if (!photo?.buffer?.length) {
      throw new BadRequestException('Select a profile photo');
    }
    const extension = USER_PHOTO_TYPES[photo.mimetype];
    if (!extension) {
      throw new BadRequestException(
        'The profile photo must be JPEG, PNG or WebP',
      );
    }
    if (photo.size > USER_PHOTO_MAX_BYTES) {
      throw new BadRequestException('The profile photo must be smaller than 5 MB');
    }
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true },
    });
    if (!user) throw new NotFoundException('User not found');

    const relative = `user-photos/${userId}-${Date.now()}.${extension}`;
    const absolute = join(process.cwd(), 'storage', relative);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, photo.buffer);
    await this.prisma.user.update({
      where: { id: userId },
      data: { profilePhotoPath: relative },
    });
    return { success: true, photoUrl: `/admin/users/${userId}/photo` };
  }

  async removeProfilePhoto(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, profilePhotoPath: true },
    });
    if (!user) throw new NotFoundException('User not found');
    if (!user.profilePhotoPath) return { success: true };

    const storageRoot = resolve(process.cwd(), 'storage');
    const absolutePath = resolve(storageRoot, user.profilePhotoPath);
    const storageRelativePath = relative(storageRoot, absolutePath);
    if (
      storageRelativePath === '..' ||
      storageRelativePath.startsWith(`..${sep}`) ||
      isAbsolute(storageRelativePath)
    ) {
      throw new InternalServerErrorException(
        'The stored profile photo path is invalid',
      );
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: { profilePhotoPath: null },
    });
    try {
      await unlink(absolutePath);
    } catch (error) {
      if (
        !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
      ) {
        throw new InternalServerErrorException(
          'The photo was removed from the ID card, but its stored file could not be deleted',
        );
      }
    }
    return { success: true };
  }

  async profilePhoto(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { profilePhotoPath: true },
    });
    if (!user?.profilePhotoPath) {
      throw new NotFoundException('User profile photo not found');
    }
    const extension = user.profilePhotoPath.split('.').pop();
    const contentType =
      extension === 'png'
        ? 'image/png'
        : extension === 'webp'
          ? 'image/webp'
          : 'image/jpeg';
    const buffer = await readFile(
      join(process.cwd(), 'storage', user.profilePhotoPath),
    );
    return { buffer, contentType };
  }

  private async ensureIdentityCard(userId: string) {
    const existing = await this.prisma.userIdentityCard.findUnique({
      where: { userId },
    });
    if (existing) return existing;
    try {
      return await this.prisma.$transaction(async (transaction) => {
        const [{ value: sequence }] = await transaction.$queryRaw<
          Array<{ value: bigint }>
        >`SELECT nextval('user_card_number_sequence') AS value`;
        return transaction.userIdentityCard.create({
          data: {
            userId,
            cardNumber: `AT-${sequence.toString().padStart(6, '0')}`,
            qrToken: randomBytes(32).toString('base64url'),
          },
        });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const racedCard = await this.prisma.userIdentityCard.findUnique({
          where: { userId },
        });
        if (racedCard) return racedCard;
      }
      throw error;
    }
  }

  private async findUser(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user || user.deletedAt) throw new NotFoundException('User not found');
    return user;
  }

  private assertNotBootstrap(emailNormalized: string): void {
    const bootstrapEmail = normalizeEmail(
      this.config.get<string>('BOOTSTRAP_ADMIN_EMAIL') ?? 'admin@admin.com',
    );
    if (emailNormalized === bootstrapEmail) {
      throw new ForbiddenException(
        'The bootstrap Super Admin account is protected',
      );
    }
  }

  private async audit(
    actorId: string,
    action: string,
    entityType: string,
    entityId: string,
    summary: object,
  ) {
    await this.prisma.auditLog.create({
      data: {
        actorId,
        action,
        entityType,
        entityId,
        summary,
        ...auditRequestMetadata(),
      },
    });
  }
}

function publicUser<
  T extends {
    id: string;
    fullName: string;
    email: string;
    phone: string | null;
    userType: string;
    status: string;
    mustChangePassword: boolean;
    createdAt: Date;
    employeeProfile?: {
      employeeCode: string | null;
      designation: string | null;
    } | null;
    profilePhotoPath?: string | null;
    roleAssignments: Array<{
      role: { id: string; code: string; name: string };
    }>;
    inchargeLocations?: Array<{ id: string; name: string }>;
  },
>(user: T) {
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    phone: user.phone,
    userType: user.userType,
    status: user.status,
    mustChangePassword: user.mustChangePassword,
    createdAt: user.createdAt,
    profilePhotoUrl: user.profilePhotoPath
      ? `/admin/users/${user.id}/photo`
      : null,
    employeeProfile: user.employeeProfile,
    ...(user.inchargeLocations
      ? {
          locations: user.inchargeLocations.map(({ id, name }) => ({
            id,
            name,
          })),
        }
      : {}),
    roles: user.roleAssignments.map((assignment) => assignment.role),
  };
}
