import { ConflictException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service.js';
import { TrashService } from '../trash/trash.service.js';
import { RolesService } from './roles.service.js';

const trash = () =>
  ({
    softDelete: vi.fn().mockResolvedValue({ message: 'Role moved to Trash.' }),
  }) as unknown as TrashService;

describe('role list', () => {
  it('includes up to three active assignee identities and counts active assignments', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const prisma = {
      role: { findMany },
    } as unknown as PrismaService;
    const service = new RolesService(prisma, trash());

    await expect(service.list()).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          assignments: {
            where: { isActive: true },
            orderBy: { createdAt: 'asc' },
            take: 3,
            select: { user: { select: { id: true, fullName: true } } },
          },
          _count: {
            select: { assignments: { where: { isActive: true } } },
          },
        }),
      }),
    );
  });

  it('lists every active, non-deleted user assigned to a role', async () => {
    const findFirst = vi.fn().mockResolvedValue({
      assignments: [
        {
          user: {
            id: 'user-1',
            fullName: 'First User',
            email: 'first@example.test',
          },
        },
      ],
    });
    const service = new RolesService(
      { role: { findFirst } } as unknown as PrismaService,
      trash(),
    );

    await expect(service.listAssignedUsers('role-id')).resolves.toEqual([
      {
        id: 'user-1',
        fullName: 'First User',
        email: 'first@example.test',
      },
    ]);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'role-id', deletedAt: null },
        select: expect.objectContaining({
          assignments: expect.objectContaining({
            where: { isActive: true, user: { deletedAt: null } },
          }),
        }),
      }),
    );
  });
});

describe('role deletion', () => {
  const customRole = {
    id: 'role-id',
    code: 'CUSTOM_ROLE',
    isSystemRole: false,
    deletedAt: null,
  };

  it('moves an unassigned role to Trash instead of deleting it', async () => {
    const trashService = trash();
    const prisma = {
      role: { findUnique: vi.fn().mockResolvedValue(customRole) },
      userRoleAssignment: { count: vi.fn().mockResolvedValue(0) },
    } as unknown as PrismaService;
    const service = new RolesService(prisma, trashService);

    await expect(service.remove(customRole.id, 'admin-id')).resolves.toEqual({
      success: true,
    });
    expect(trashService.softDelete).toHaveBeenCalledWith(
      'roles',
      customRole.id,
      'admin-id',
    );
  });

  describe('role status', () => {
    it('updates active status and writes the corresponding audit event', async () => {
      const role = {
        id: 'role-id',
        code: 'CUSTOM_ROLE',
        name: 'Custom role',
        description: null,
        isSystemRole: false,
        isActive: true,
        deletedAt: null,
      };
      const updateRole = vi.fn().mockResolvedValue({ ...role, isActive: false });
      const createAuditLog = vi.fn().mockResolvedValue({});
      const prisma = {
        role: {
          findUnique: vi.fn().mockResolvedValue(role),
          update: updateRole,
        },
        auditLog: { create: createAuditLog },
      } as unknown as PrismaService;
      const service = new RolesService(prisma, trash());

      await expect(
        service.update(role.id, { isActive: false }, 'admin-id'),
      ).resolves.toMatchObject({ isActive: false });
      expect(updateRole).toHaveBeenCalledWith({
        where: { id: role.id },
        data: {
          name: undefined,
          description: undefined,
          isActive: false,
        },
      });
      expect(createAuditLog).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'role.deactivate' }),
      });
    });
  });

  it('blocks deletion while active user assignments remain', async () => {
    const trashService = trash();
    const prisma = {
      role: { findUnique: vi.fn().mockResolvedValue(customRole) },
      userRoleAssignment: { count: vi.fn().mockResolvedValue(2) },
    } as unknown as PrismaService;
    const service = new RolesService(prisma, trashService);

    await expect(service.remove(customRole.id, 'admin-id')).rejects.toThrow(
      ConflictException,
    );
    expect(trashService.softDelete).not.toHaveBeenCalled();
  });

  it('protects system roles from deletion', async () => {
    const trashService = trash();
    const prisma = {
      role: {
        findUnique: vi.fn().mockResolvedValue({
          ...customRole,
          isSystemRole: true,
        }),
      },
    } as unknown as PrismaService;
    const service = new RolesService(prisma, trashService);

    await expect(service.remove(customRole.id, 'admin-id')).rejects.toThrow(
      ForbiddenException,
    );
    expect(trashService.softDelete).not.toHaveBeenCalled();
  });

  it('protects the Super Admin role even if it is not marked as a system role', async () => {
    const trashService = trash();
    const prisma = {
      role: {
        findUnique: vi.fn().mockResolvedValue({
          ...customRole,
          code: 'SUPER_ADMIN',
        }),
      },
    } as unknown as PrismaService;
    const service = new RolesService(prisma, trashService);

    await expect(service.remove(customRole.id, 'admin-id')).rejects.toThrow(
      ForbiddenException,
    );
    expect(trashService.softDelete).not.toHaveBeenCalled();
  });
});
