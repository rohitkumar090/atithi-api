import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import {
  gateCategoriesForRoles,
  type GateCategory,
} from './guard-duty.constants.js';
import { GuardAccessService } from './guard-access.service.js';

const mainGateArea = {
  id: 'main-gate-a',
  name: 'Main Gate A',
  code: 'MAIN_A',
  isActive: true,
  departmentId: null,
  department: null,
  locationType: { id: 't1', code: 'MAIN_GATE', name: 'Main Gate' },
};

const mainGateB = {
  ...mainGateArea,
  id: 'main-gate-b',
  name: 'Main Gate B',
  code: 'MAIN_B',
};

const biologyGate = {
  id: 'biology-gate',
  name: 'Biology Gate',
  code: 'BIO_GATE',
  isActive: true,
  departmentId: 'biology',
  department: { id: 'biology', name: 'Biology' },
  locationType: { id: 't2', code: 'DEPARTMENT_GATE', name: 'Department Gate' },
};

const unlinkedDepartmentGate = {
  ...biologyGate,
  id: 'unlinked-gate',
  departmentId: null,
  department: null,
};

function actor(roles: string[]): AuthenticatedUser {
  return {
    id: 'guard-1',
    fullName: 'Guard',
    email: 'guard@example.test',
    mustChangePassword: false,
    permissions: [],
    roles,
    scopes: [],
  };
}

function serviceWith(options: {
  profile?: { mainGateScope: string; departmentGateScope: string } | null;
  eligibility?: Array<{
    locationId: string;
    isTemporary: boolean;
    validFrom?: Date | null;
    validUntil?: Date | null;
  }>;
}) {
  const prisma = {
    guardAccessProfile: {
      findUnique: vi.fn().mockResolvedValue(options.profile ?? null),
    },
    guardLocationEligibility: {
      findMany: vi.fn().mockResolvedValue(options.eligibility ?? []),
    },
    location: {
      findMany: vi.fn(
        async (args: {
          where: { locationType?: { code?: string }; id?: { in?: string[] } };
        }) => {
          const code = args.where.locationType?.code;
          const allowed = args.where.id?.in;
          const all =
            code === 'MAIN_GATE'
              ? [mainGateArea, mainGateB]
              : code === 'DEPARTMENT_GATE'
                ? [biologyGate]
                : [];
          return allowed
            ? all.filter((location) => allowed.includes(location.id))
            : all;
        },
      ),
    },
  } as unknown as PrismaService;
  return new GuardAccessService(prisma);
}

describe('guard duty role categories', () => {
  it('maps guard roles to the allowed gate categories', () => {
    expect(gateCategoriesForRoles(['MAIN_GATE_GUARD'])).toEqual(['MAIN_GATE']);
    expect(gateCategoriesForRoles(['DEPARTMENT_GATE_GUARD'])).toEqual([
      'DEPARTMENT_GATE',
    ]);
    expect(gateCategoriesForRoles(['MULTI_GATE_GUARD'])).toEqual([
      'MAIN_GATE',
      'DEPARTMENT_GATE',
    ]);
    expect(gateCategoriesForRoles(['EMPLOYEE'])).toEqual([]);
  });
});

describe('GuardAccessService location authorization', () => {
  it('allows a main gate guard at a main gate when no scope is configured', async () => {
    const service = serviceWith({});
    const result = await service.authorizeLocation(
      actor(['MAIN_GATE_GUARD']),
      mainGateArea,
    );
    expect(result.allowed).toBe(true);
  });

  it('denies a gate category the role cannot operate', async () => {
    const service = serviceWith({});
    const result = await service.authorizeLocation(
      actor(['MAIN_GATE_GUARD']),
      biologyGate,
    );
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('cannot operate');
  });

  it('denies a selected location that is not assigned to the guard', async () => {
    const service = serviceWith({
      profile: { mainGateScope: 'SELECTED', departmentGateScope: 'SELECTED' },
      eligibility: [{ locationId: mainGateArea.id, isTemporary: false }],
    });
    const guard = actor(['MAIN_GATE_GUARD']);

    expect(
      (await service.authorizeLocation(guard, mainGateArea)).allowed,
    ).toBe(true);
    const denied = await service.authorizeLocation(guard, mainGateB);
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toContain('not assigned');
  });

  it('denies a department gate without a department', async () => {
    const service = serviceWith({});
    const result = await service.authorizeLocation(
      actor(['DEPARTMENT_GATE_GUARD']),
      unlinkedDepartmentGate,
    );
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('not linked to a department');
  });

  it('denies a user without a guard role', async () => {
    const service = serviceWith({});
    const result = await service.authorizeLocation(actor(['EMPLOYEE']), mainGateArea);
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('guard duty role');
  });

  it('lists eligible locations within the role category', async () => {
    const service = serviceWith({});
    const locations = await service.eligibleLocations(actor(['MAIN_GATE_GUARD']));
    expect(locations.map((location) => location.id)).toEqual([
      mainGateArea.id,
      mainGateB.id,
    ]);
  });

  it('lists only selected locations for a restricted scope', async () => {
    const service = serviceWith({
      profile: { mainGateScope: 'SELECTED', departmentGateScope: 'SELECTED' },
      eligibility: [{ locationId: mainGateB.id, isTemporary: false }],
    });
    const locations = await service.eligibleLocations(actor(['MAIN_GATE_GUARD']));
    expect(locations.map((location) => location.id)).toEqual([mainGateB.id]);
  });

  it('lets a multi-gate guard work in both categories', async () => {
    const service = serviceWith({});
    const guard = actor(['MULTI_GATE_GUARD']);
    const categories: GateCategory[] = service.categoriesFor(guard);
    expect(categories).toEqual(['MAIN_GATE', 'DEPARTMENT_GATE']);
    expect((await service.authorizeLocation(guard, mainGateArea)).allowed).toBe(true);
    expect((await service.authorizeLocation(guard, biologyGate)).allowed).toBe(true);
  });
});
