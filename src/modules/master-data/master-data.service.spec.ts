import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { LocationQrService } from '../guard-duty/location-qr.service.js';
import { TrashService } from '../trash/trash.service.js';
import { MasterDataService } from './master-data.service.js';

describe('MasterDataService designations', () => {
  const actor: AuthenticatedUser = {
    id: 'admin-1',
    email: 'admin@example.test',
    fullName: 'Admin',
    mustChangePassword: false,
    permissions: ['department.manage'],
    scopes: [{ scopeType: 'GLOBAL', departmentId: null, locationId: null }],
  };

  it('lists designations within the organization and searches name or description', async () => {
    const designationFindMany = vi.fn().mockResolvedValue([]);
    const designationCount = vi.fn().mockResolvedValue(0);
    const prisma = {
      organization: {
        findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'organization-1' }),
      },
      designation: {
        findMany: designationFindMany,
        count: designationCount,
      },
      $transaction: vi.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
    } as unknown as PrismaService;
    const service = new MasterDataService(
      prisma,
      {} as TrashService,
      {} as LocationQrService,
    );

    await service.listDesignations({
      page: 1,
      limit: 10,
      search: 'Professor',
    });

    expect(designationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId: 'organization-1',
          OR: [
            {
              name: { contains: 'Professor', mode: 'insensitive' },
            },
            {
              description: { contains: 'Professor', mode: 'insensitive' },
            },
          ],
        },
        orderBy: { name: 'asc' },
      }),
    );
    expect(designationCount).toHaveBeenCalled();
  });

  it('trims designation values when creating and audits the change', async () => {
    const designationCreate = vi.fn().mockResolvedValue({
      id: 'designation-1',
      name: 'Professor',
      description: 'Academic role',
    });
    const auditCreate = vi.fn().mockResolvedValue(undefined);
    const prisma = {
      organization: {
        findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'organization-1' }),
      },
      designation: { create: designationCreate },
      auditLog: { create: auditCreate },
    } as unknown as PrismaService;
    const service = new MasterDataService(
      prisma,
      {} as TrashService,
      {} as LocationQrService,
    );

    await service.createDesignation(
      { name: '  Professor  ', description: '  Academic role  ' },
      actor,
    );

    expect(designationCreate).toHaveBeenCalledWith({
      data: {
        organizationId: 'organization-1',
        name: 'Professor',
        description: 'Academic role',
        isActive: true,
      },
    });
    expect(auditCreate).toHaveBeenCalled();
  });

  it('updates designation status', async () => {
    const designationUpdate = vi.fn().mockResolvedValue({
      id: 'designation-1',
      name: 'Professor',
      isActive: false,
    });
    const prisma = {
      organization: {
        findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'organization-1' }),
      },
      designation: {
        findFirst: vi.fn().mockResolvedValue({ id: 'designation-1' }),
        update: designationUpdate,
      },
      auditLog: { create: vi.fn().mockResolvedValue(undefined) },
    } as unknown as PrismaService;
    const service = new MasterDataService(
      prisma,
      {} as TrashService,
      {} as LocationQrService,
    );

    await service.updateDesignation('designation-1', { isActive: false }, actor);

    expect(designationUpdate).toHaveBeenCalledWith({
      where: { id: 'designation-1' },
      data: {
        name: undefined,
        description: undefined,
        isActive: false,
      },
    });
  });
});

describe('MasterDataService departments', () => {
  it('returns a profile photo URL for the department head without exposing the storage path', async () => {
    const departmentFindMany = vi.fn().mockResolvedValue([
      {
        id: 'department-1',
        name: 'Research',
        head: {
          id: 'user-1',
          fullName: 'Head of Department',
          email: 'head@example.test',
          status: 'ACTIVE',
          profilePhotoPath: 'user-photos/head.jpg',
          employeeProfile: null,
        },
        buildings: [],
        _count: { employeeProfiles: 1, locations: 0, floors: 0 },
      },
    ]);
    const prisma = {
      organization: {
        findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'organization-1' }),
      },
      department: {
        findMany: departmentFindMany,
        count: vi.fn().mockResolvedValue(1),
      },
      $transaction: vi.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
    } as unknown as PrismaService;
    const service = new MasterDataService(
      prisma,
      {} as TrashService,
      {} as LocationQrService,
    );
    const actor: AuthenticatedUser = {
      id: 'admin-1',
      email: 'admin@example.test',
      fullName: 'Admin',
      mustChangePassword: false,
      permissions: ['department.view'],
      scopes: [{ scopeType: 'GLOBAL', departmentId: null, locationId: null }],
    };

    const result = await service.listDepartments(
      { page: 1, limit: 10 },
      actor,
    );

    expect(result.items[0].head).toMatchObject({
      id: 'user-1',
      profilePhotoUrl: '/admin/users/user-1/photo',
    });
    expect(result.items[0].head).not.toHaveProperty('profilePhotoPath');
    expect(departmentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          head: {
            select: expect.objectContaining({ profilePhotoPath: true }),
          },
        }),
      }),
    );
  });
});

describe('MasterDataService employee options', () => {
  it('filters department head options to active HOD role assignments', async () => {
    const userFindMany = vi.fn().mockResolvedValue([]);
    const prisma = {
      organization: {
        findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'organization-1' }),
      },
      user: { findMany: userFindMany },
    } as unknown as PrismaService;
    const service = new MasterDataService(
      prisma,
      {} as TrashService,
      {} as LocationQrService,
    );
    const actor: AuthenticatedUser = {
      id: 'admin-1',
      email: 'admin@example.test',
      fullName: 'Admin',
      mustChangePassword: false,
      permissions: ['employee.view'],
      scopes: [{ scopeType: 'GLOBAL', departmentId: null, locationId: null }],
    };

    await service.searchEmployees({ roleCode: 'HOD', limit: 100 }, actor);

    expect(userFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          roleAssignments: {
            some: {
              isActive: true,
              role: {
                organizationId: 'organization-1',
                code: 'HOD',
                isActive: true,
              },
            },
          },
        }),
      }),
    );
  });
});

describe('MasterDataService locations', () => {
  it('creates a location with multiple in-charges', async () => {
    const userFindMany = vi
      .fn()
      .mockResolvedValue([{ id: 'user-1' }, { id: 'user-2' }]);
    const locationCreate = vi.fn().mockResolvedValue({
      id: 'location-1',
      code: 'OFFICE',
      buildingId: null,
    });
    const locationFindFirst = vi.fn().mockResolvedValue({
      id: 'location-1',
      name: 'Office',
      incharges: [],
    });
    const ensureForLocation = vi.fn().mockResolvedValue(undefined);
    const prisma = {
      organization: {
        findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'organization-1' }),
      },
      user: { findMany: userFindMany },
      location: {
        create: locationCreate,
        findFirst: locationFindFirst,
      },
      auditLog: { create: vi.fn().mockResolvedValue(undefined) },
    } as unknown as PrismaService;
    const service = new MasterDataService(
      prisma,
      {} as TrashService,
      { ensureForLocation } as unknown as LocationQrService,
    );
    const actor: AuthenticatedUser = {
      id: 'admin-1',
      email: 'admin@example.test',
      fullName: 'Admin',
      mustChangePassword: false,
      permissions: ['location.assign_incharge'],
      scopes: [{ scopeType: 'GLOBAL', departmentId: null, locationId: null }],
    };

    await service.createLocation(
      {
        name: 'Office',
        code: 'OFFICE',
        inchargeUserIds: ['user-1', 'user-2'],
      },
      actor,
    );

    expect(locationCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          incharges: {
            connect: [{ id: 'user-1' }, { id: 'user-2' }],
          },
        }),
      }),
    );
    expect(userFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { in: ['user-1', 'user-2'] },
        }),
      }),
    );
    expect(ensureForLocation).toHaveBeenCalledWith('location-1', 'admin-1');
  });

  it('returns an in-charge photo URL without exposing its storage path', async () => {
    const locationFindMany = vi.fn().mockResolvedValue([
      {
        id: 'location-1',
        incharges: [
          {
            id: 'user-1',
            fullName: 'Location Incharge',
            email: 'incharge@example.test',
            status: 'ACTIVE',
            profilePhotoPath: 'user-photos/user-1.jpg',
            employeeProfile: null,
          },
        ],
      },
    ]);
    const prisma = {
      organization: {
        findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'organization-1' }),
      },
      location: {
        findMany: locationFindMany,
        count: vi.fn().mockResolvedValue(1),
      },
      $transaction: vi.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
    } as unknown as PrismaService;
    const service = new MasterDataService(
      prisma,
      {} as TrashService,
      {} as LocationQrService,
    );
    const actor: AuthenticatedUser = {
      id: 'admin-1',
      email: 'admin@example.test',
      fullName: 'Admin',
      mustChangePassword: false,
      permissions: ['location.view'],
      scopes: [{ scopeType: 'GLOBAL', departmentId: null, locationId: null }],
    };

    const result = await service.listLocations(
      { page: 1, limit: 10 } as never,
      actor,
    );

    expect(result.items[0].incharges[0]).toMatchObject({
      id: 'user-1',
      profilePhotoUrl: '/admin/users/user-1/photo',
    });
    expect(result.items[0].incharges[0]).not.toHaveProperty(
      'profilePhotoPath',
    );
    expect(locationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          incharges: {
            select: expect.objectContaining({ profilePhotoPath: true }),
          },
        }),
      }),
    );
  });
});
