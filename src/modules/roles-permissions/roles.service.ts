import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { TrashService } from '../trash/trash.service.js';
import { auditRequestMetadata } from '../../common/audit-request-context.js';
import type { CreateRoleDto, UpdateRoleDto } from './roles.dto.js';

@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly trash: TrashService,
  ) {}

  list() {
    return this.prisma.role.findMany({
      where: { deletedAt: null },
      orderBy: [{ isSystemRole: 'desc' }, { name: 'asc' }],
      include: {
        assignments: {
          where: { isActive: true },
          orderBy: { createdAt: 'asc' },
          take: 3,
          select: {
            user: {
              select: { id: true, fullName: true },
            },
          },
        },
        permissions: {
          include: { permission: true },
          orderBy: { permission: { module: 'asc' } },
        },
        _count: {
          select: {
            assignments: { where: { isActive: true } },
          },
        },
      },
    });
  }

  async listAssignedUsers(roleId: string) {
    const role = await this.prisma.role.findFirst({
      where: { id: roleId, deletedAt: null },
      select: {
        assignments: {
          where: { isActive: true, user: { deletedAt: null } },
          orderBy: { createdAt: 'asc' },
          select: {
            user: { select: { id: true, fullName: true, email: true } },
          },
        },
      },
    });
    if (!role) throw new NotFoundException('Role not found');
    return role.assignments.map(({ user }) => user);
  }

  listPermissions() {
    return this.prisma.permission.findMany({
      orderBy: [{ module: 'asc' }, { code: 'asc' }],
    });
  }

  async create(dto: CreateRoleDto, actorId: string) {
    const org = await this.prisma.organization.findFirstOrThrow({
      orderBy: { createdAt: 'asc' },
    });
    const permissionRecords = await this.findPermissions(dto.permissionCodes);
    const code = dto.code
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, '_');
    try {
      const role = await this.prisma.role.create({
        data: {
          organizationId: org.id,
          code,
          name: dto.name.trim(),
          description: dto.description?.trim() || null,
          isSystemRole: false,
          permissions: {
            create: permissionRecords.map((permission) => ({
              permissionId: permission.id,
            })),
          },
        },
        include: { permissions: { include: { permission: true } } },
      });
      await this.audit(actorId, 'role.create', role.id, { code });
      return role;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('A role with this code already exists');
      }
      throw error;
    }
  }

  async update(id: string, dto: UpdateRoleDto, actorId: string) {
    const role = await this.getRole(id);
    this.assertEditable(role.code);
    const updated = await this.prisma.role.update({
      where: { id },
      data: {
        name: dto.name?.trim(),
        description: dto.description?.trim(),
        isActive: dto.isActive,
      },
    });
    const action =
      dto.isActive === undefined
        ? 'role.update'
        : dto.isActive
          ? 'role.activate'
          : 'role.deactivate';
    await this.audit(actorId, action, id, {
      updatedFields: Object.keys(dto),
    });
    return updated;
  }

  async replacePermissions(
    id: string,
    permissionCodes: string[],
    actorId: string,
  ) {
    const role = await this.getRole(id);
    this.assertEditable(role.code);
    const permissions = await this.findPermissions(permissionCodes);
    await this.prisma.$transaction(async (transaction) => {
      await transaction.rolePermission.deleteMany({ where: { roleId: id } });
      if (permissions.length) {
        await transaction.rolePermission.createMany({
          data: permissions.map((permission) => ({
            roleId: id,
            permissionId: permission.id,
          })),
        });
      }
    });
    await this.audit(actorId, 'role.permissions.replace', id, {
      permissionCodes: permissions.map((permission) => permission.code),
    });
    return this.prisma.role.findUniqueOrThrow({
      where: { id },
      include: { permissions: { include: { permission: true } } },
    });
  }

  async remove(id: string, actorId: string) {
    const role = await this.getRole(id);
    if (role.isSystemRole || role.code === 'SUPER_ADMIN') {
      throw new ForbiddenException(
        'System roles cannot be deleted',
      );
    }

    const assignmentCount = await this.prisma.userRoleAssignment.count({
      where: { roleId: id, isActive: true },
    });
    if (assignmentCount > 0) {
      throw new ConflictException(
        `This role is assigned to ${assignmentCount} user(s). Remove those assignments before deleting it.`,
      );
    }

    await this.trash.softDelete('roles', id, actorId);
    return { success: true };
  }

  private async getRole(id: string) {
    const role = await this.prisma.role.findUnique({ where: { id } });
    if (!role || role.deletedAt) throw new NotFoundException('Role not found');
    return role;
  }

  private assertEditable(code: string): void {
    if (code === 'SUPER_ADMIN') {
      throw new ForbiddenException('The Super Admin role cannot be edited');
    }
  }

  private async findPermissions(codes: string[]) {
    const uniqueCodes = Array.from(new Set(codes));
    const records = await this.prisma.permission.findMany({
      where: { code: { in: uniqueCodes } },
    });
    if (records.length !== uniqueCodes.length) {
      throw new NotFoundException(
        'One or more permission codes are not in the catalogue',
      );
    }
    return records;
  }

  private async audit(
    actorId: string,
    action: string,
    roleId: string,
    summary: object,
  ) {
    await this.prisma.auditLog.create({
      data: {
        actorId,
        action,
        entityType: 'Role',
        entityId: roleId,
        summary,
        ...auditRequestMetadata(),
      },
    });
  }
}
