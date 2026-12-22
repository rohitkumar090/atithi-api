import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { GuardAccessService } from '../guard-duty/guard-access.service.js';
import { VisitAccessService } from './visit-access.service.js';

const mainGate = {
  id: 'main-gate-1',
  name: 'Main Gate A',
  code: 'MAIN_A',
  isActive: true,
  departmentId: null,
  department: null,
  locationType: { id: 'type-main', code: 'MAIN_GATE', name: 'Main Gate' },
};

const departmentGate = {
  id: 'department-gate-1',
  name: 'Biology Department Gate',
  code: 'BIO_GATE',
  isActive: true,
  departmentId: 'department-1',
  department: { id: 'department-1', name: 'Biology' },
  locationType: {
    id: 'type-dept',
    code: 'DEPARTMENT_GATE',
    name: 'Department Gate',
  },
};

function sessionAt(location: typeof mainGate | typeof departmentGate) {
  return {
    id: 'session-1',
    status: 'ACTIVE',
    locationId: location.id,
    departmentId: location.departmentId,
    startedAt: new Date('2026-12-15T08:00:00.000Z'),
    temporarilyAwaySince: null,
    location,
  };
}

function makePrisma(activeSession: unknown) {
  return {
    guardDutySession: {
      findFirst: vi.fn().mockResolvedValue(activeSession),
      findMany: vi.fn().mockResolvedValue([]),
    },
    guardAccessProfile: { findUnique: vi.fn().mockResolvedValue(null) },
    guardLocationEligibility: { findMany: vi.fn().mockResolvedValue([]) },
    location: {
      findFirst: vi.fn(async (args: { where: { id?: string } }) => {
        if (args.where.id === mainGate.id) return mainGate;
        if (args.where.id === departmentGate.id) return departmentGate;
        return null;
      }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    department: { findMany: vi.fn().mockResolvedValue([]) },
    userRoleAssignment: { findMany: vi.fn().mockResolvedValue([]) },
  } as unknown as PrismaService;
}

function guardActor(role: string, activeSession: unknown): AuthenticatedUser {
  return {
    id: 'guard-1',
    email: 'guard@example.test',
    fullName: 'Guard',
    mustChangePassword: false,
    permissions: ['visits.view', 'visits.create', 'visits.checkin'],
    roles: [role],
    scopes: [{ scopeType: 'GLOBAL', departmentId: null, locationId: null }],
  };
}

describe('VisitAccessService with guard duty sessions', () => {
  it('shows every organisation visit to a main gate guard on duty', async () => {
    const prisma = makePrisma(sessionAt(mainGate));
    const service = new VisitAccessService(prisma, new GuardAccessService(prisma));
    const actor = guardActor('MAIN_GATE_GUARD', sessionAt(mainGate));

    await expect(service.visibilityWhere(actor)).resolves.toEqual({});
  });

  it('shows only the duty department visits to a department gate guard', async () => {
    const prisma = makePrisma(sessionAt(departmentGate));
    const service = new VisitAccessService(prisma, new GuardAccessService(prisma));
    const actor = guardActor(
      'DEPARTMENT_GATE_GUARD',
      sessionAt(departmentGate),
    );

    await expect(service.visibilityWhere(actor)).resolves.toEqual({
      departmentAccesses: {
        some: {
          departmentId: 'department-1',
          status: { not: 'REJECTED' },
        },
      },
    });
  });

  it('shows no operational visit list to a guard who is off duty', async () => {
    const prisma = makePrisma(null);
    const service = new VisitAccessService(prisma, new GuardAccessService(prisma));
    const actor = guardActor('MAIN_GATE_GUARD', null);

    await expect(service.visibilityWhere(actor)).resolves.toEqual({
      id: { in: [] },
    });
  });

  it('refuses main gate operations while the guard is off duty', async () => {
    const prisma = makePrisma(null);
    const service = new VisitAccessService(prisma, new GuardAccessService(prisma));
    const actor = guardActor('MAIN_GATE_GUARD', null);

    await expect(
      service.assertMainGateOperation(actor, mainGate.id),
    ).rejects.toThrow('Start your duty at a main gate before this action');
  });

  it('uses the active duty gate for a main gate guard on duty', async () => {
    const prisma = makePrisma(sessionAt(mainGate));
    const service = new VisitAccessService(prisma, new GuardAccessService(prisma));
    const actor = guardActor('MAIN_GATE_GUARD', sessionAt(mainGate));

    const operation = await service.assertMainGateOperation(actor);
    expect(operation.gate.id).toBe(mainGate.id);
    expect(operation.dutySessionId).toBe('session-1');
  });

  it('allows a global Super Admin to operate at a matching department gate', async () => {
    const prisma = makePrisma(null);
    const service = new VisitAccessService(prisma, new GuardAccessService(prisma));
    const superAdmin: AuthenticatedUser = {
      id: 'admin-1',
      email: 'admin@example.test',
      fullName: 'Super Admin',
      mustChangePassword: false,
      permissions: ['visits.department.entry', 'visits.department.exit'],
      roles: ['SUPER_ADMIN'],
      scopes: [{ scopeType: 'GLOBAL', departmentId: null, locationId: null }],
    };

    await expect(
      service.assertDepartmentOperation(
        superAdmin,
        departmentGate.departmentId,
        departmentGate.id,
      ),
    ).resolves.toEqual({
      locationId: departmentGate.id,
      dutySessionId: null,
    });
    await expect(
      service.assertDepartmentOperation(
        superAdmin,
        'another-department',
        departmentGate.id,
      ),
    ).rejects.toThrow('This gate does not serve the visit department');
  });

  it('keeps host visibility for a non-guard user including department-access hosts', async () => {
    const prisma = makePrisma(null);
    const service = new VisitAccessService(prisma, new GuardAccessService(prisma));
    const host: AuthenticatedUser = {
      id: 'host-1',
      email: 'host@example.test',
      fullName: 'Host',
      mustChangePassword: false,
      permissions: ['visits.view'],
      roles: ['EMPLOYEE'],
      scopes: [{ scopeType: 'GLOBAL', departmentId: null, locationId: null }],
    };

    const where = await service.visibilityWhere(host);
    expect(where).toMatchObject({
      OR: expect.arrayContaining([
        { hostUserId: 'host-1' },
        { departmentAccesses: { some: { hostUserId: 'host-1' } } },
      ]),
    });
  });
});
