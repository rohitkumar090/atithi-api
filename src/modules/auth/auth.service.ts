import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createHash,
  randomBytes,
  scrypt as callbackScrypt,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';
import type { Request, Response } from 'express';
import { PrismaService } from '../../prisma/prisma.service.js';
import { auditRequestMetadata } from '../../common/audit-request-context.js';
import {
  deleteUserProfilePhoto,
  loadUserProfilePhoto,
  saveUserProfilePhoto,
  type UploadedUserPhoto,
} from '../../common/user-photo.storage.js';
import { EmailService } from '../email/email.service.js';

const scrypt = promisify(callbackScrypt);
const SESSION_COOKIE = 'atithi_session';
const IMPERSONATION_COOKIE = 'atithi_impersonation';
const SESSION_TTL_MS = 60 * 60 * 1000;
const REMEMBERED_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const IMPERSONATION_TTL_MS = 60 * 60 * 1000;

interface RoleAssignmentPermissions {
  scopeType: string;
  role: {
    code: string;
    permissions: Array<{ permission: { code: string } }>;
  };
}

@Injectable()
export class AuthService {
  private globalSuperAdminPermissions: Promise<string[]> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly email: EmailService,
  ) {}

  hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  assertAccountEmailConfigured(): void {
    this.email.assertConfigured();
  }

  sendAccountCreatedEmail(
    email: string,
    fullName: string,
    temporaryPassword: string,
  ): Promise<void> {
    return this.email.sendAccountCreated(email, fullName, temporaryPassword);
  }

  async effectivePermissions(
    assignments: RoleAssignmentPermissions[],
  ): Promise<string[]> {
    const assigned = Array.from(
      new Set(
        assignments.flatMap((assignment) =>
          assignment.role.permissions.map((item) => item.permission.code),
        ),
      ),
    );
    const isGlobalSuperAdmin = assignments.some(
      (assignment) =>
        assignment.role.code === 'SUPER_ADMIN' &&
        assignment.scopeType === 'GLOBAL',
    );
    if (!isGlobalSuperAdmin) return assigned;

    if (!this.globalSuperAdminPermissions) {
      this.globalSuperAdminPermissions = this.prisma.permission
        .findMany({ select: { code: true } })
        .then((permissions) => permissions.map((permission) => permission.code))
        .catch((error: unknown) => {
          this.globalSuperAdminPermissions = null;
          throw error;
        });
    }
    return this.globalSuperAdminPermissions;
  }

  readSessionCookie(cookieHeader?: string): string | undefined {
    return this.readCookie(cookieHeader, SESSION_COOKIE);
  }

  readImpersonationCookie(cookieHeader?: string): string | undefined {
    return this.readCookie(cookieHeader, IMPERSONATION_COOKIE);
  }

  clearImpersonationCookie(response: Response, request?: Request): void {
    response.clearCookie(IMPERSONATION_COOKIE, this.cookieOptions(request));
  }

  clearSessionCookies(response: Response, request?: Request): void {
    response.clearCookie(SESSION_COOKIE, this.cookieOptions(request));
    this.clearImpersonationCookie(response, request);
  }

  private readCookie(
    cookieHeader: string | undefined,
    cookieName: string,
  ): string | undefined {
    const cookie = cookieHeader
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${cookieName}=`));
    return cookie
      ? decodeURIComponent(cookie.slice(cookieName.length + 1))
      : undefined;
  }

  private firstHeaderValue(value: string | string[] | undefined): string | undefined {
    const raw = Array.isArray(value) ? value[0] : value;
    return raw?.split(',')[0]?.trim();
  }

  private isHttpsRequest(request?: Request): boolean {
    const isProduction =
      this.config.get<string>('app.env') === 'production';
    if (!request) return isProduction;

    const forwardedProto = this.firstHeaderValue(
      request.headers?.['x-forwarded-proto'],
    )?.toLowerCase();
    if (forwardedProto === 'https') return true;
    if (forwardedProto === 'http') return false;
    if (request.secure) return true;

    const origin = this.firstHeaderValue(request.headers?.origin);
    if (origin?.startsWith('https://')) return true;
    if (origin?.startsWith('http://')) return false;

    return isProduction;
  }

  private isCrossOriginRequest(request?: Request): boolean {
    if (!request?.headers) return false;

    const fetchSite = this.firstHeaderValue(
      request.headers['sec-fetch-site'],
    )?.toLowerCase();
    if (fetchSite === 'same-origin' || fetchSite === 'same-site' || fetchSite === 'none') {
      return false;
    }
    if (fetchSite === 'cross-site') {
      return true;
    }

    const origin = this.firstHeaderValue(request.headers.origin);
    const host =
      this.firstHeaderValue(request.headers['x-forwarded-host']) ??
      this.firstHeaderValue(request.headers.host);
    if (!origin || !host) return false;

    try {
      return new URL(origin).host.toLowerCase() !== host.toLowerCase();
    } catch {
      return false;
    }
  }

  private cookieOptions(request?: Request) {
    const secure = this.isHttpsRequest(request);
    const crossOrigin = this.isCrossOriginRequest(request);

    if (crossOrigin && secure) {
      return {
        httpOnly: true,
        secure: true,
        sameSite: 'none' as const,
        partitioned: true,
        path: '/',
      };
    }

    return {
      httpOnly: true,
      secure,
      sameSite: 'lax' as const,
      path: '/',
    };
  }

  async login(
    email: string,
    password: string,
    request: Request,
    response: Response,
    rememberMe = false,
  ) {
    const normalizedEmail = normalizeEmail(email);
    const attemptKey = this.hashToken(
      `${normalizedEmail}|${request.ip ?? 'unknown'}`,
    );
    const now = new Date();
    const failedAttempts = await this.prisma.authLoginAttempt.findUnique({
      where: { key: attemptKey },
    });
    if (failedAttempts?.blockedUntil && failedAttempts.blockedUntil > now) {
      throw new UnauthorizedException('Email or password is incorrect');
    }
    const user = await this.prisma.user.findUnique({
      where: { emailNormalized: normalizedEmail },
      include: {
        roleAssignments: {
          where: { isActive: true, role: { isActive: true } },
          include: {
            role: {
              include: { permissions: { include: { permission: true } } },
            },
          },
        },
      },
    });
    if (
      !user ||
      user.status !== 'ACTIVE' ||
      Boolean(user.deletedAt) ||
      !user.passwordHash ||
      !(await verifyPassword(password, user.passwordHash))
    ) {
      await this.recordFailedLogin(attemptKey, failedAttempts, now);
      throw new UnauthorizedException('Email or password is incorrect');
    }
    await this.prisma.authLoginAttempt.deleteMany({
      where: { key: attemptKey },
    });

    const sessionToken = randomBytes(32).toString('hex');
    const expiresAt = new Date(
      Date.now() + (rememberMe ? REMEMBERED_SESSION_TTL_MS : SESSION_TTL_MS),
    );
    await this.prisma.authSession.create({
      data: {
        userId: user.id,
        tokenHash: this.hashToken(sessionToken),
        expiresAt,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'],
      },
    });
    response.cookie(SESSION_COOKIE, sessionToken, {
      ...this.cookieOptions(request),
      expires: expiresAt,
    });
    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    return {
      user: safeUser(user),
      roles: user.roleAssignments.map((assignment) => assignment.role.code),
      isImpersonating: false,
      sessionExpiresAt: expiresAt.toISOString(),
      permissions: await this.effectivePermissions(user.roleAssignments),
    };
  }

  async logout(request: Request, response: Response): Promise<void> {
    const tokens = [
      this.readSessionCookie(request.headers.cookie),
      this.readImpersonationCookie(request.headers.cookie),
    ].filter((token): token is string => Boolean(token));
    if (tokens.length > 0) {
      await this.prisma.authSession.updateMany({
        where: {
          tokenHash: { in: tokens.map((token) => this.hashToken(token)) },
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      });
    }
    this.clearSessionCookies(response, request);
  }

  async logoutAll(
    userId: string,
    response: Response,
    request?: Request,
  ): Promise<void> {
    await this.prisma.authSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (request && this.readImpersonationCookie(request.headers.cookie)) {
      this.clearImpersonationCookie(response, request);
    } else {
      this.clearSessionCookies(response, request);
    }
  }

  async refresh(request: Request, response: Response) {
    const token = this.readSessionCookie(request.headers.cookie);
    if (!token)
      throw new UnauthorizedException('Session is invalid or expired');
    const tokenHash = this.hashToken(token);
    const session = await this.prisma.authSession.findUnique({
      where: { tokenHash },
      include: { user: true },
    });
    const now = new Date();
    if (
      !session ||
      session.expiresAt <= now ||
      session.user.status !== 'ACTIVE' ||
      Boolean(session.user.deletedAt)
    ) {
      throw new UnauthorizedException('Session is invalid or expired');
    }
    if (session.revokedAt) {
      await this.logoutAll(session.userId, response, request);
      throw new UnauthorizedException(
        'Session token reuse detected; sign in again',
      );
    }

    const nextToken = randomBytes(32).toString('hex');
    const expiresAt = session.expiresAt;
    const rotated = await this.prisma.$transaction(async (transaction) => {
      const revoked = await transaction.authSession.updateMany({
        where: {
          id: session.id,
          tokenHash,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        data: { revokedAt: now },
      });
      if (revoked.count !== 1) return false;
      const nextSession = await transaction.authSession.create({
        data: {
          userId: session.userId,
          tokenHash: this.hashToken(nextToken),
          expiresAt,
          ipAddress: request.ip,
          userAgent: request.headers['user-agent'],
        },
      });
      if (this.readImpersonationCookie(request.headers.cookie)) {
        await transaction.authSession.updateMany({
          where: { impersonatorSessionId: session.id, revokedAt: null },
          data: { impersonatorSessionId: nextSession.id },
        });
      }
      return true;
    });
    if (!rotated) {
      await this.logoutAll(session.userId, response, request);
      throw new UnauthorizedException(
        'Session token reuse detected; sign in again',
      );
    }
    response.cookie(SESSION_COOKIE, nextToken, {
      ...this.cookieOptions(request),
      expires: expiresAt,
    });
    return {
      ...(await this.currentUser(session.userId)),
      sessionExpiresAt: expiresAt.toISOString(),
    };
  }

  async startImpersonation(
    targetUserId: string,
    actorUserId: string,
    actorSessionId: string,
    request: Request,
    response: Response,
  ) {
    const parentSession = await this.prisma.authSession.findUnique({
      where: { id: actorSessionId },
      include: {
        user: {
          include: {
            roleAssignments: {
              where: { isActive: true, role: { isActive: true } },
              include: {
                role: {
                  include: {
                    permissions: { include: { permission: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
    const now = new Date();
    if (
      !parentSession ||
      parentSession.userId !== actorUserId ||
      parentSession.impersonatorSessionId !== null ||
      parentSession.revokedAt ||
      parentSession.expiresAt <= now ||
      parentSession.user.status !== 'ACTIVE' ||
      parentSession.user.mustChangePassword
    ) {
      throw new UnauthorizedException('Your administrator session is invalid');
    }

    const canImpersonate = parentSession.user.roleAssignments.some(
      (assignment) =>
        assignment.role.permissions.some(
          ({ permission }) => permission.code === 'user.impersonate',
        ),
    );
    if (!canImpersonate) {
      throw new ForbiddenException(
        'You do not have permission to impersonate users',
      );
    }
    if (targetUserId === actorUserId) {
      throw new ForbiddenException('You cannot impersonate your own account');
    }

    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      include: {
        roleAssignments: {
          where: { isActive: true, role: { isActive: true } },
          include: {
            role: {
              include: {
                permissions: { include: { permission: true } },
              },
            },
          },
        },
      },
    });
    if (!target || target.status !== 'ACTIVE') {
      throw new ConflictException('Only active user accounts can be impersonated');
    }
    if (target.organizationId !== parentSession.user.organizationId) {
      throw new ForbiddenException(
        'You can only impersonate users in your organization',
      );
    }
    if (target.mustChangePassword) {
      throw new ConflictException(
        'This user must change their password before they can be impersonated',
      );
    }
    const bootstrapEmail = normalizeEmail(
      this.config.get<string>('BOOTSTRAP_ADMIN_EMAIL') ?? 'admin@admin.com',
    );
    const hasSuperAdminRole =
      await this.prisma.userRoleAssignment.findFirst({
        where: { userId: target.id, role: { code: 'SUPER_ADMIN' } },
      });
    if (target.emailNormalized === bootstrapEmail || hasSuperAdminRole) {
      throw new ForbiddenException('The Super Admin account is protected');
    }

    const sessionToken = randomBytes(32).toString('hex');
    const expiresAt = new Date(
      Math.min(now.getTime() + IMPERSONATION_TTL_MS, parentSession.expiresAt.getTime()),
    );
    await this.prisma.$transaction(async (transaction) => {
      await transaction.authSession.updateMany({
        where: {
          impersonatorSessionId: parentSession.id,
          revokedAt: null,
        },
        data: { revokedAt: now },
      });
      await transaction.authSession.create({
        data: {
          userId: target.id,
          impersonatorSessionId: parentSession.id,
          tokenHash: this.hashToken(sessionToken),
          expiresAt,
          ipAddress: request.ip,
          userAgent: request.headers['user-agent'],
        },
      });
      await transaction.auditLog.create({
        data: {
          actorId: actorUserId,
          action: 'user.impersonate.start',
          entityType: 'User',
          entityId: target.id,
          summary: { targetEmail: target.emailNormalized },
          ...auditRequestMetadata(),
        },
      });
    });
    response.cookie(IMPERSONATION_COOKIE, sessionToken, {
      ...this.cookieOptions(request),
      expires: expiresAt,
    });

    return {
      user: safeUser(target),
      roles: target.roleAssignments.map((assignment) => assignment.role.code),
      permissions: await this.effectivePermissions(target.roleAssignments),
      isImpersonating: true,
      sessionExpiresAt: expiresAt.toISOString(),
    };
  }

  async exitImpersonation(request: Request, response: Response) {
    const parentToken = this.readSessionCookie(request.headers.cookie);
    const impersonationToken = this.readImpersonationCookie(
      request.headers.cookie,
    );
    if (!parentToken || !impersonationToken) {
      this.clearImpersonationCookie(response, request);
      throw new UnauthorizedException('No active impersonation session');
    }

    const parentSession = await this.prisma.authSession.findUnique({
      where: { tokenHash: this.hashToken(parentToken) },
      include: { user: true },
    });
    if (
      !parentSession ||
      parentSession.impersonatorSessionId !== null ||
      parentSession.revokedAt ||
      parentSession.expiresAt <= new Date() ||
      parentSession.user.status !== 'ACTIVE'
    ) {
      this.clearSessionCookies(response, request);
      throw new UnauthorizedException('Your administrator session has expired');
    }

    const impersonationSession = await this.prisma.authSession.findUnique({
      where: { tokenHash: this.hashToken(impersonationToken) },
    });
    if (
      impersonationSession?.impersonatorSessionId === parentSession.id
    ) {
      await this.prisma.$transaction(async (transaction) => {
        await transaction.authSession.updateMany({
          where: { id: impersonationSession.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await transaction.auditLog.create({
          data: {
            actorId: parentSession.userId,
            action: 'user.impersonate.end',
            entityType: 'User',
            entityId: impersonationSession.userId,
            ...auditRequestMetadata(),
          },
        });
      });
    }

    this.clearImpersonationCookie(response, request);
    return { success: true };
  }

  private async recordFailedLogin(
    key: string,
    previous: { attemptCount: number; windowStartedAt: Date } | null,
    now: Date,
  ): Promise<void> {
    const windowMs = 15 * 60 * 1000;
    if (
      !previous ||
      previous.windowStartedAt.getTime() <= now.getTime() - windowMs
    ) {
      await this.prisma.authLoginAttempt.upsert({
        where: { key },
        create: { key, attemptCount: 1, windowStartedAt: now },
        update: { attemptCount: 1, windowStartedAt: now, blockedUntil: null },
      });
      return;
    }

    const attempt = await this.prisma.authLoginAttempt.update({
      where: { key },
      data: { attemptCount: { increment: 1 } },
    });
    if (attempt.attemptCount >= 5) {
      await this.prisma.authLoginAttempt.update({
        where: { key },
        data: { blockedUntil: new Date(now.getTime() + windowMs) },
      });
    }
  }

  async currentUser(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: {
        roleAssignments: {
          where: { isActive: true, role: { isActive: true } },
          include: {
            role: {
              include: { permissions: { include: { permission: true } } },
            },
          },
        },
      },
    });
    return {
      user: safeUser(user),
      roles: user.roleAssignments.map((assignment) => assignment.role.code),
      isImpersonating: false,
      permissions: await this.effectivePermissions(user.roleAssignments),
    };
  }

  async selfProfile(userId: string) {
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
        ? `/auth/me/photo?v=${user.updatedAt.getTime()}`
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

  async updateSelfProfile(userId: string, fullName: string) {
    const normalizedFullName = fullName.trim().replace(/ +/g, ' ');
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { fullName: normalizedFullName },
    });
    await this.prisma.auditLog.create({
      data: {
        actorId: userId,
        action: 'user.profile.update',
        entityType: 'User',
        entityId: userId,
        summary: { updatedFields: ['fullName'] },
        ...auditRequestMetadata(),
      },
    });
    return { user: safeUser(updated) };
  }

  updateSelfPhoto(userId: string, photo: UploadedUserPhoto | undefined) {
    return saveUserProfilePhoto(this.prisma, userId, photo, '/auth/me/photo');
  }

  removeSelfPhoto(userId: string) {
    return deleteUserProfilePhoto(this.prisma, userId);
  }

  selfPhoto(userId: string) {
    return loadUserProfilePhoto(this.prisma, userId);
  }

  async requestPasswordReset(email: string): Promise<void> {
    const normalizedEmail = normalizeEmail(email);
    const user = await this.prisma.user.findUnique({
      where: { emailNormalized: normalizedEmail },
    });
    if (!user || user.status !== 'ACTIVE') return;

    await this.issuePasswordToken(
      user.id,
      'PASSWORD_RESET',
      'Reset your Atithi password',
      user.fullName,
      user.email,
    );
  }

  async issueInvitation(
    userId: string,
    fullName: string,
    email: string,
  ): Promise<void> {
    await this.issuePasswordToken(
      userId,
      'INVITATION',
      'Activate your Atithi account',
      fullName,
      email,
    );
  }

  private async issuePasswordToken(
    userId: string,
    type: 'INVITATION' | 'PASSWORD_RESET',
    subject: string,
    fullName: string,
    email: string,
  ): Promise<void> {
    const token = randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(token);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    await this.prisma.$transaction([
      this.prisma.passwordResetToken.updateMany({
        where: { userId, type, usedAt: null },
        data: { usedAt: new Date() },
      }),
      this.prisma.passwordResetToken.create({
        data: { userId, type, tokenHash, expiresAt },
      }),
    ]);
    await this.email.sendPasswordLink(email, fullName, token, subject);
  }

  async setPassword(token: string, password: string): Promise<void> {
    const now = new Date();
    const tokenRecord = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: this.hashToken(token) },
      include: { user: true },
    });
    if (!tokenRecord || tokenRecord.usedAt || tokenRecord.expiresAt <= now) {
      throw new UnauthorizedException(
        'This password link is invalid or has expired',
      );
    }

    const passwordHash = await hashPassword(password);
    await this.prisma.$transaction(async (transaction) => {
      const consumed = await transaction.passwordResetToken.updateMany({
        where: { id: tokenRecord.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (consumed.count !== 1)
        throw new UnauthorizedException(
          'This password link is invalid or has expired',
        );
      await transaction.user.update({
        where: { id: tokenRecord.userId },
        data: {
          passwordHash,
          status: 'ACTIVE',
          mustChangePassword: false,
          emailVerifiedAt: tokenRecord.user.emailVerifiedAt ?? now,
        },
      });
      await transaction.authSession.updateMany({
        where: { userId: tokenRecord.userId, revokedAt: null },
        data: { revokedAt: now },
      });
    });
  }

  async changePassword(
    userId: string,
    sessionId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    if (
      !user.passwordHash ||
      !(await verifyPassword(currentPassword, user.passwordHash))
    ) {
      throw new UnauthorizedException('Current password is incorrect');
    }
    if (currentPassword === newPassword) {
      throw new UnauthorizedException(
        'Choose a password different from your current password',
      );
    }

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: {
          passwordHash: await hashPassword(newPassword),
          mustChangePassword: false,
        },
      }),
      this.prisma.authSession.updateMany({
        where: { userId, id: { not: sessionId }, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(
  password: string,
  encoded: string,
): Promise<boolean> {
  const [algorithm, saltHex, hashHex] = encoded.split('$');
  if (algorithm !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = (await scrypt(
    password,
    Buffer.from(saltHex, 'hex'),
    expected.length,
  )) as Buffer;
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function safeUser(user: {
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  status: string;
  mustChangePassword: boolean;
  profilePhotoPath?: string | null;
  updatedAt?: Date;
}) {
  const version = user.updatedAt ? user.updatedAt.getTime() : 0;
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    phone: user.phone,
    status: user.status,
    mustChangePassword: user.mustChangePassword,
    profilePhotoUrl: user.profilePhotoPath
      ? `/auth/me/photo?v=${version}`
      : null,
  };
}
