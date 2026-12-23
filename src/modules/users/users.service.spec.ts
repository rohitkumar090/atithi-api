import { ConfigService } from '@nestjs/config';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuthService, verifyPassword } from '../auth/auth.service.js';
import { TrashService } from '../trash/trash.service.js';
import { CreateUserDto, UpdateUserDto } from './users.dto.js';
import { UsersService } from './users.service.js';

const trash = () =>
  ({
    softDelete: vi.fn().mockResolvedValue({ message: 'User moved to Trash.' }),
  }) as unknown as TrashService;

describe('user listing', () => {
  it('includes locations assigned to each user', async () => {
    const userFindMany = vi.fn().mockResolvedValue([
      {
        id: 'user-id',
        fullName: 'Assigned User',
        email: 'assigned@example.test',
        phone: null,
        userType: 'NON_ADMINISTRATION',
        status: 'ACTIVE',
        mustChangePassword: false,
        createdAt: new Date(),
        employeeProfile: null,
        inchargeLocations: [{ id: 'location-id', name: 'Main Office' }],
        roleAssignments: [],
      },
    ]);
    const prisma = {
      user: {
        findMany: userFindMany,
        count: vi.fn().mockResolvedValue(1),
      },
      $transaction: vi.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
    } as unknown as PrismaService;
    const service = new UsersService(
      prisma,
      {} as AuthService,
      new ConfigService(),
      trash(),
    );

    const result = await service.list(1, 10, '', {
      userType: 'ADMINISTRATION',
      status: 'INACTIVE',
      roleId: '00000000-0000-4000-8000-000000000001',
    });

    expect(result.items[0]).toMatchObject({
      locations: [{ id: 'location-id', name: 'Main Office' }],
    });
    expect(userFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userType: 'ADMINISTRATION',
          status: { not: 'ACTIVE' },
          roleAssignments: {
            some: {
              roleId: '00000000-0000-4000-8000-000000000001',
              isActive: true,
              role: { isActive: true },
            },
          },
        }),
        include: expect.objectContaining({
          inchargeLocations: { select: { id: true, name: true } },
        }),
      }),
    );
  });
});

describe('user details', () => {
  it('returns a profile with active role scope and photo metadata', async () => {
    const userFindFirst = vi.fn().mockResolvedValue({
      id: 'user-id',
      fullName: 'Asha Sharma',
      email: 'asha@example.test',
      phone: '9876543210',
      userType: 'ADMINISTRATION',
      status: 'ACTIVE',
      mustChangePassword: false,
      emailVerifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      lastLoginAt: new Date('2026-06-01T00:00:00.000Z'),
      createdAt: new Date('2025-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-06-01T00:00:00.000Z'),
      profilePhotoPath: 'user-photos/asha.jpg',
      organization: { name: 'Atithi Campus' },
      employeeProfile: {
        employeeCode: 'EMP-12',
        designation: 'Coordinator',
        departmentName: 'Academic Affairs',
        department: { id: 'department-id', name: 'Academic Affairs' },
      },
      identityCard: null,
      inchargeLocations: [{ id: 'location-id', name: 'Main Office' }],
      roleAssignments: [
        {
          scopeType: 'GLOBAL',
          scopeKey: 'GLOBAL',
          role: { id: 'role-id', code: 'ADMIN', name: 'Administrator' },
          department: null,
          location: null,
        },
      ],
    });
    const prisma = {
      user: { findFirst: userFindFirst },
    } as unknown as PrismaService;
    const service = new UsersService(
      prisma,
      {} as AuthService,
      new ConfigService(),
      trash(),
    );

    const result = await service.detail('user-id');

    expect(result).toMatchObject({
      id: 'user-id',
      fullName: 'Asha Sharma',
      profilePhotoUrl: '/admin/users/user-id/photo',
      organizationName: 'Atithi Campus',
      employeeProfile: {
        employeeCode: 'EMP-12',
        department: { name: 'Academic Affairs' },
      },
      roles: [{ id: 'role-id', scopeType: 'GLOBAL' }],
      locations: [{ id: 'location-id', name: 'Main Office' }],
    });
    expect(userFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'user-id', deletedAt: null },
        include: expect.objectContaining({
          organization: { select: { name: true } },
          identityCard: { select: { cardNumber: true, issuedAt: true } },
        }),
      }),
    );
  });
});

describe('user location assignment', () => {
  it('assigns multiple locations to a user', async () => {
    const userUpdate = vi.fn().mockResolvedValue({
      inchargeLocations: [
        { id: 'location-1', name: 'Main Office' },
        { id: 'location-2', name: 'Reception' },
      ],
    });
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'user-id',
          emailNormalized: 'user@example.test',
          organizationId: 'org-id',
          deletedAt: null,
        }),
        update: userUpdate,
      },
      location: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ id: 'location-1' }, { id: 'location-2' }]),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    } as unknown as PrismaService;
    const service = new UsersService(
      prisma,
      {} as AuthService,
      new ConfigService({ BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test' }),
      trash(),
    );

    await expect(
      service.assignLocations(
        'user-id',
        ['location-1', 'location-2'],
        {
          id: 'admin-id',
          email: 'admin@example.test',
          fullName: 'Admin',
          mustChangePassword: false,
          permissions: ['location.assign_incharge'],
          scopes: [
            { scopeType: 'GLOBAL', departmentId: null, locationId: null },
          ],
        },
      ),
    ).resolves.toEqual({
      locations: [
        { id: 'location-1', name: 'Main Office' },
        { id: 'location-2', name: 'Reception' },
      ],
    });

    expect(userUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          inchargeLocations: {
            set: [{ id: 'location-1' }, { id: 'location-2' }],
          },
        },
      }),
    );
  });
});

describe('user creation', () => {
  it('creates an active account and emails the matching temporary password', async () => {
    const userData: {
      email: string;
      emailNormalized: string;
      fullName: string;
      phone: string | null;
      userType: 'ADMINISTRATION' | 'NON_ADMINISTRATION';
      passwordHash: string;
      status: 'ACTIVE';
      mustChangePassword: boolean;
    } = {
      email: '',
      emailNormalized: '',
      fullName: '',
      phone: null,
      userType: 'NON_ADMINISTRATION',
      passwordHash: '',
      status: 'ACTIVE',
      mustChangePassword: true,
    };
    const createUser = vi.fn(async ({ data }: { data: typeof userData }) => {
      Object.assign(userData, data);
      return {
        id: 'user-id',
        ...userData,
        createdAt: new Date(),
        employeeProfile: null,
        roleAssignments: [],
      };
    });
    const sendAccountCreatedEmail = vi.fn(
      async (_email: string, _name: string, _password: string) => {},
    );
    const createIdentityCard = vi.fn().mockResolvedValue({
      userId: 'user-id',
      cardNumber: 'AT-000001',
      qrToken: 'random-qr-token',
    });
    const prisma = {
      organization: {
        findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'org-id' }),
      },
      role: { findMany: vi.fn().mockResolvedValue([]) },
      user: { create: createUser },
      userIdentityCard: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(
        async (
          callback: (transaction: {
            $queryRaw: () => Promise<Array<{ value: bigint }>>;
            userIdentityCard: { create: typeof createIdentityCard };
          }) => Promise<unknown>,
        ) =>
          callback({
            $queryRaw: vi.fn().mockResolvedValue([{ value: 1n }]),
            userIdentityCard: { create: createIdentityCard },
          }),
      ),
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    } as unknown as PrismaService;
    const auth = {
      assertAccountEmailConfigured: vi.fn(),
      sendAccountCreatedEmail,
    } as unknown as AuthService;
    const service = new UsersService(
      prisma,
      auth,
      new ConfigService({ BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test' }),
      trash(),
    );
    const dto = {
      fullName: 'New User',
      email: 'new.user@example.test',
      userType: 'ADMINISTRATION',
      roleIds: [],
    } satisfies CreateUserDto;

    const created = await service.create(dto, 'admin-id');
    const mailedPassword = sendAccountCreatedEmail.mock.calls[0]?.[2] ?? '';

    expect(created).toMatchObject({
      status: 'ACTIVE',
      mustChangePassword: true,
      userType: 'ADMINISTRATION',
    });
    expect(createIdentityCard).toHaveBeenCalledWith({
      data: {
        userId: 'user-id',
        cardNumber: 'AT-000001',
        qrToken: expect.any(String),
      },
    });
    expect(sendAccountCreatedEmail).toHaveBeenCalledWith(
      dto.email,
      dto.fullName,
      expect.any(String),
    );
    await expect(
      verifyPassword(mailedPassword, userData.passwordHash),
    ).resolves.toBe(true);
  });

  it('converts an old invited account to active when resending credentials', async () => {
    let updatedPasswordHash = '';
    const updateUser = vi.fn(
      async ({
        data,
      }: {
        data: {
          passwordHash: string;
          status: 'ACTIVE';
          mustChangePassword: boolean;
          emailVerifiedAt: Date;
        };
      }) => {
        updatedPasswordHash = data.passwordHash;
        return {};
      },
    );
    const sendAccountCreatedEmail = vi.fn(
      async (_email: string, _name: string, _password: string) => {},
    );
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'user-id',
          email: 'new.user@example.test',
          emailNormalized: 'new.user@example.test',
          fullName: 'New User',
          status: 'INVITED',
          mustChangePassword: false,
          emailVerifiedAt: null,
          deletedAt: null,
        }),
        update: updateUser,
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    } as unknown as PrismaService;
    const auth = {
      sendAccountCreatedEmail,
    } as unknown as AuthService;
    const service = new UsersService(
      prisma,
      auth,
      new ConfigService({ BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test' }),
      trash(),
    );

    await service.resendCredentials('user-id', 'admin-id');
    const mailedPassword = sendAccountCreatedEmail.mock.calls[0]?.[2] ?? '';

    expect(updateUser).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'ACTIVE',
          mustChangePassword: true,
        }),
      }),
    );
    await expect(
      verifyPassword(mailedPassword, updatedPasswordHash),
    ).resolves.toBe(true);
  });
});

describe('user deletion', () => {
  const user = {
    id: 'user-id',
    emailNormalized: 'user@example.test',
    status: 'DEACTIVATED',
    deletedAt: null,
  };

  it('moves the account to Trash instead of deleting it', async () => {
    const trashService = trash();
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue(user) },
      userRoleAssignment: { findFirst: vi.fn().mockResolvedValue(null) },
    } as unknown as PrismaService;
    const service = new UsersService(
      prisma,
      {} as AuthService,
      new ConfigService({ BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test' }),
      trashService,
    );

    await expect(service.remove(user.id, 'admin-id')).resolves.toEqual({
      success: true,
    });

    expect(trashService.softDelete).toHaveBeenCalledWith(
      'users',
      user.id,
      'admin-id',
    );
  });

  it('prevents deleting the last active organization administrator', async () => {
    const trashService = trash();
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ ...user, status: 'ACTIVE' }),
      },
      userRoleAssignment: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 'assignment-id' }),
        count: vi.fn().mockResolvedValue(1),
      },
    } as unknown as PrismaService;
    const service = new UsersService(
      prisma,
      {} as AuthService,
      new ConfigService({ BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test' }),
      trashService,
    );

    await expect(service.remove(user.id, 'admin-id')).rejects.toThrow(
      ConflictException,
    );
    expect(trashService.softDelete).not.toHaveBeenCalled();
  });

  it('prevents an administrator from deleting their own account', async () => {
    const trashService = trash();
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue(user) },
    } as unknown as PrismaService;
    const service = new UsersService(
      prisma,
      {} as AuthService,
      new ConfigService({ BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test' }),
      trashService,
    );

    await expect(service.remove(user.id, user.id)).rejects.toThrow(
      ForbiddenException,
    );
    expect(trashService.softDelete).not.toHaveBeenCalled();
  });
});

describe('user profile photo removal', () => {
  it('clears the stored photo and tolerates a file already removed from storage', async () => {
    const user = {
      id: 'user-id',
      profilePhotoPath: 'user-photos/user-id-missing.jpg',
    };
    const updateUser = vi.fn().mockResolvedValue({});
    const prisma = {
      user: {
        findFirst: vi.fn().mockResolvedValue(user),
        update: updateUser,
      },
    } as unknown as PrismaService;
    const service = new UsersService(
      prisma,
      {} as AuthService,
      new ConfigService({ BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test' }),
      trash(),
    );

    await expect(service.removeProfilePhoto(user.id)).resolves.toEqual({
      success: true,
    });
    expect(updateUser).toHaveBeenCalledWith({
      where: { id: user.id },
      data: { profilePhotoPath: null },
    });
  });
});

describe('user email updates', () => {
  const target = {
    id: 'target-user',
    email: 'old@example.test',
    emailNormalized: 'old@example.test',
    fullName: 'Target User',
    phone: null,
    status: 'ACTIVE',
    mustChangePassword: false,
    deletedAt: null,
  };
  const updatedUser = {
    ...target,
    email: 'New.Email@example.test',
    createdAt: new Date(),
    employeeProfile: null,
    roleAssignments: [],
  };

  it('lets a Super Admin update another user email and persists its normalized form', async () => {
    const updateUser = vi.fn().mockResolvedValue(updatedUser);
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue(target),
        update: updateUser,
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    } as unknown as PrismaService;
    const service = new UsersService(
      prisma,
      {} as AuthService,
      new ConfigService({ BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test' }),
      trash(),
    );
    const dto = { email: 'New.Email@example.test' } satisfies UpdateUserDto;

    await service.update('target-user', dto, {
      id: 'super-admin',
      email: 'admin@example.test',
      fullName: 'Admin',
      mustChangePassword: false,
      permissions: ['user.update'],
      roles: ['SUPER_ADMIN'],
    });

    expect(updateUser).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          email: 'New.Email@example.test',
          emailNormalized: 'new.email@example.test',
        }),
      }),
    );
  });

  it('rejects email updates from non-Super Admins before touching the user', async () => {
    const findUser = vi.fn();
    const updateUser = vi.fn();
    const prisma = {
      user: { findUnique: findUser, update: updateUser },
    } as unknown as PrismaService;
    const service = new UsersService(
      prisma,
      {} as AuthService,
      new ConfigService({ BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test' }),
      trash(),
    );

    await expect(
      service.update(
        'target-user',
        { email: 'new@example.test' },
        {
          id: 'regular-user',
          email: 'regular@example.test',
          fullName: 'Regular User',
          mustChangePassword: false,
          permissions: ['user.update'],
          roles: ['DEPARTMENT_ADMIN'],
        },
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(findUser).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('rejects changing the acting Super Admin email', async () => {
    const findUser = vi.fn();
    const prisma = {
      user: { findUnique: findUser },
    } as unknown as PrismaService;
    const service = new UsersService(
      prisma,
      {} as AuthService,
      new ConfigService({ BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test' }),
      trash(),
    );

    await expect(
      service.update(
        'super-admin',
        { email: 'new@example.test' },
        {
          id: 'super-admin',
          email: 'admin@example.test',
          fullName: 'Admin',
          mustChangePassword: false,
          permissions: ['user.update'],
          roles: ['SUPER_ADMIN'],
        },
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(findUser).not.toHaveBeenCalled();
  });

  it('rejects changing any Super Admin user email even by another Super Admin', async () => {
    const findUser = vi.fn();
    const prisma = {
      user: { findUnique: findUser },
      userRoleAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'ra-1' }) },
    } as unknown as PrismaService;
    const service = new UsersService(
      prisma,
      {} as AuthService,
      new ConfigService({ BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test' }),
      trash(),
    );

    await expect(
      service.update(
        'other-super-admin',
        { email: 'new@example.test' },
        {
          id: 'super-admin',
          email: 'admin@example.test',
          fullName: 'Admin',
          mustChangePassword: false,
          permissions: ['user.update'],
          roles: ['SUPER_ADMIN'],
        },
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(findUser).not.toHaveBeenCalled();
  });
});

describe('admin user password change', () => {
  const target = {
    id: 'target-user',
    email: 'user@example.test',
    emailNormalized: 'user@example.test',
    fullName: 'Regular User',
    phone: null,
    status: 'ACTIVE',
    mustChangePassword: false,
    deletedAt: null,
  };

  it('lets a Super Admin change a non-super-admin user password and revokes active sessions', async () => {
    let savedHash = '';
    const updateUser = vi.fn(async (input: { data: { passwordHash: string } }) => {
      savedHash = input.data.passwordHash;
      return {};
    });
    const revokeSessions = vi.fn().mockResolvedValue({ count: 1 });
    const createAudit = vi.fn().mockResolvedValue({});
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue(target),
        update: updateUser,
      },
      userRoleAssignment: { findFirst: vi.fn().mockResolvedValue(null) },
      authSession: { updateMany: revokeSessions },
      auditLog: { create: createAudit },
      $transaction: vi.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
    } as unknown as PrismaService;
    const service = new UsersService(
      prisma,
      {} as AuthService,
      new ConfigService({ BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test' }),
      trash(),
    );

    await expect(
      service.changeUserPassword(target.id, 'NewPass1234', {
        id: 'super-admin',
        email: 'admin@example.test',
        fullName: 'Super Admin',
        mustChangePassword: false,
        permissions: ['user.update'],
        roles: ['SUPER_ADMIN'],
      }),
    ).resolves.toEqual({ success: true });

    await expect(verifyPassword('NewPass1234', savedHash)).resolves.toBe(true);
    expect(revokeSessions).toHaveBeenCalledWith({
      where: { userId: target.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it('rejects password changes from non-Super Admins', async () => {
    const prisma = {} as unknown as PrismaService;
    const service = new UsersService(
      prisma,
      {} as AuthService,
      new ConfigService({ BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test' }),
      trash(),
    );

    await expect(
      service.changeUserPassword(target.id, 'NewPass1234', {
        id: 'dept-admin',
        email: 'dept@example.test',
        fullName: 'Dept Admin',
        mustChangePassword: false,
        permissions: ['user.update'],
        roles: ['DEPARTMENT_ADMIN'],
      }),
    ).rejects.toThrow(ForbiddenException);
  });
});
