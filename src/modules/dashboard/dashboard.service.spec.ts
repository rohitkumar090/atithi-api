import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { VisitAccessService } from '../visits/visit-access.service.js';
import { DashboardService } from './dashboard.service.js';

function createBasePrismaMock() {
  return {
    user: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'user-1',
        organizationId: 'org-1',
        organization: { timezone: 'Asia/Kolkata', name: 'Atithi' },
      }),
      count: vi.fn().mockResolvedValue(4),
    },
    visit: {
      groupBy: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([]),
    },
    visitActivityLog: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    notification: {
      count: vi.fn().mockResolvedValue(0),
    },
    role: {
      findMany: vi.fn().mockResolvedValue([{ code: 'SUPER_ADMIN', name: 'Super Admin' }]),
      count: vi.fn().mockResolvedValue(5),
    },
    department: {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(3),
    },
    location: {
      count: vi.fn().mockResolvedValue(6),
    },
    preVisitInvitation: {
      count: vi.fn().mockResolvedValue(2),
    },
    visitTimeExtensionRequest: {
      count: vi.fn().mockResolvedValue(1),
      findMany: vi.fn().mockResolvedValue([]),
    },
    visitDepartmentAccess: {
      count: vi.fn().mockResolvedValue(1),
      findMany: vi.fn().mockResolvedValue([]),
      groupBy: vi.fn().mockResolvedValue([]),
    },
    visitMeeting: {
      count: vi.fn().mockResolvedValue(2),
    },
    auditLog: {
      count: vi.fn().mockResolvedValue(12),
    },
    databaseBackup: {
      count: vi.fn().mockResolvedValue(3),
    },
  };
}

describe('DashboardService', () => {
  it('builds role-specific overview for EMPLOYEE and omits superAdminOverview', async () => {
    const prisma = createBasePrismaMock();
    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      dutyContext: vi.fn().mockResolvedValue({ isGuard: false, active: null }),
      departmentIdsFor: vi.fn().mockResolvedValue([]),
      isGlobal: vi.fn().mockReturnValue(false),
    } as unknown as VisitAccessService;
    const service = new DashboardService(prisma as unknown as PrismaService, access);

    const result = await service.summary({
      id: 'user-1',
      email: 'emp@example.com',
      fullName: 'Employee',
      mustChangePassword: false,
      roles: ['EMPLOYEE'],
      permissions: ['visits.view', 'visits.approve', 'visits.previsit.create'],
    } satisfies AuthenticatedUser);

    expect(result.superAdminOverview).toBeNull();
    expect(result.overview.variant).toBe('EMPLOYEE');
    expect(result.overview.config.showTopDepartments).toBe(false);
    expect(result.overview.config.showDepartmentVisitsChart).toBe(false);
    expect(result.overview.config.showAdminOverview).toBe(false);
    expect(result.overview.config.showPendingHostApprovals).toBe(true);
    expect(result.overview.config.todayCardKeys).toContain('activeMeetings');
    expect(result.overview.todayStats.activeMeetings).toBe(2);
  });

  it('builds MAIN_GATE_GUARD overview identical to Super Admin except Administration Overview', async () => {
    const prisma = createBasePrismaMock();
    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      dutyContext: vi.fn().mockResolvedValue({
        isGuard: true,
        categories: ['MAIN_GATE'],
        active: {
          sessionId: 'sess-1',
          locationId: 'gate-1',
          locationName: 'Main Gate 1',
          locationCode: 'MG-1',
          locationType: 'MAIN_GATE',
          departmentId: null,
          departmentName: null,
          startedAt: new Date(),
          temporarilyAwaySince: null,
        },
      }),
      departmentIdsFor: vi.fn().mockResolvedValue([]),
      isGlobal: vi.fn().mockReturnValue(false),
    } as unknown as VisitAccessService;
    const service = new DashboardService(prisma as unknown as PrismaService, access);

    const result = await service.summary({
      id: 'guard-1',
      email: 'guard@example.com',
      fullName: 'Main Gate Guard',
      mustChangePassword: false,
      roles: ['MAIN_GATE_GUARD'],
      permissions: ['visits.view', 'visits.main-gate.view-all', 'user.view'],
    } satisfies AuthenticatedUser);

    expect(result.superAdminOverview).toBeNull();
    expect(result.overview.variant).toBe('MAIN_GATE_GUARD');
    expect(result.overview.config.showAdminOverview).toBe(false);
    expect(result.overview.config.showTopDepartments).toBe(true);
    expect(result.overview.config.showDepartmentVisitsChart).toBe(true);
    expect(result.overview.config.todayCardKeys).toHaveLength(10);
  });

  it('builds DEPARTMENT_GATE_GUARD overview using active duty department or assigned department fallback', async () => {
    const prisma = createBasePrismaMock();
    prisma.user.findFirst
      .mockResolvedValueOnce({
        id: 'guard-2',
        organizationId: 'org-1',
        organization: { timezone: 'Asia/Kolkata', name: 'Atithi' },
      })
      .mockResolvedValueOnce({
        employeeProfile: { departmentId: 'dept-assigned' },
        inchargeLocations: [],
        headedDepartments: [],
        roleAssignments: [],
      });
    prisma.department.findMany.mockResolvedValue([{ id: 'dept-assigned', name: 'Engineering' }]);

    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({ id: { in: [] } }),
      dutyContext: vi.fn().mockResolvedValue({
        isGuard: true,
        categories: ['DEPARTMENT_GATE'],
        active: null,
      }),
      departmentIdsFor: vi.fn().mockResolvedValue([]),
      isGlobal: vi.fn().mockReturnValue(false),
    } as unknown as VisitAccessService;
    const service = new DashboardService(prisma as unknown as PrismaService, access);

    const result = await service.summary({
      id: 'guard-2',
      email: 'dguard@example.com',
      fullName: 'Dept Guard',
      mustChangePassword: false,
      roles: ['DEPARTMENT_GATE_GUARD'],
      permissions: ['visits.view', 'visits.department.view'],
    } satisfies AuthenticatedUser);

    expect(result.overview.variant).toBe('DEPARTMENT_GATE_GUARD');
    expect(result.overview.config.summaryCardKeys).toEqual([
      'totalVisits',
      'preVisits',
      'ordinaryVisits',
      'longVisits',
      'shortVisits',
    ]);
    expect(result.overview.config.todayCardKeys).toEqual([
      'todaysVisits',
      'checkInVisits',
      'checkOutVisits',
    ]);
    expect(result.overview.config.showDepartmentVisitsChart).toBe(true);
    expect(result.overview.config.showAdminOverview).toBe(false);
    expect(result.context.scopeLabel).toContain('Engineering');
  });

  it('builds HOD overview without Top Departments, Department-wise Visits, or Administration Overview', async () => {
    const prisma = createBasePrismaMock();
    prisma.department.findMany.mockResolvedValue([{ id: 'dept-hod', name: 'Finance' }]);
    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      dutyContext: vi.fn().mockResolvedValue({ isGuard: false, active: null }),
      departmentIdsFor: vi.fn().mockResolvedValue(['dept-hod']),
      isGlobal: vi.fn().mockReturnValue(false),
    } as unknown as VisitAccessService;
    const service = new DashboardService(prisma as unknown as PrismaService, access);

    const result = await service.summary({
      id: 'hod-1',
      email: 'hod@example.com',
      fullName: 'HOD User',
      mustChangePassword: false,
      roles: ['HOD'],
      permissions: ['visits.view', 'visits.department.view', 'visits.approve'],
    } satisfies AuthenticatedUser);

    expect(result.overview.variant).toBe('HOD');
    expect(result.overview.config.showTopDepartments).toBe(false);
    expect(result.overview.config.showDepartmentVisitsChart).toBe(false);
    expect(result.overview.config.showAdminOverview).toBe(false);
    expect(result.overview.config.showPendingTimeExtensions).toBe(true);
    expect(result.overview.config.showPendingDepartmentAccesses).toBe(true);
  });

  it('adapts CUSTOM roles strictly to their granted permissions', async () => {
    const prisma = createBasePrismaMock();
    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      dutyContext: vi.fn().mockResolvedValue({ isGuard: false, active: null }),
      departmentIdsFor: vi.fn().mockResolvedValue([]),
      isGlobal: vi.fn().mockReturnValue(false),
    } as unknown as VisitAccessService;
    const service = new DashboardService(prisma as unknown as PrismaService, access);

    const auditOnlySummary = await service.summary({
      id: 'custom-1',
      email: 'auditor@example.com',
      fullName: 'Custom Auditor',
      mustChangePassword: false,
      roles: ['SECURITY_AUDITOR'],
      permissions: ['user.view', 'audit.view', 'database_backup.view'],
    } satisfies AuthenticatedUser);

    expect(auditOnlySummary.overview.variant).toBe('CUSTOM');
    expect(auditOnlySummary.overview.config.showChartsSection).toBe(false);
    expect(auditOnlySummary.overview.config.showAdminOverview).toBe(true);
    expect(auditOnlySummary.resources.map((r) => r.key)).toEqual([
      'users',
      'audit',
      'backups',
    ]);

    await expect(
      service.analytics(
        {
          id: 'custom-1',
          email: 'auditor@example.com',
          fullName: 'Custom Auditor',
          mustChangePassword: false,
          roles: ['SECURITY_AUDITOR'],
          permissions: ['user.view', 'audit.view'],
        },
        { chart: 'activity', range: 'today' },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('builds dynamic superAdminOverview for SUPER_ADMIN users', async () => {
    const prisma = createBasePrismaMock();
    prisma.visit.groupBy
      .mockResolvedValueOnce([
        { status: 'PENDING_APPROVAL', _count: { _all: 2 } },
        { status: 'CHECKED_IN', _count: { _all: 3 } },
      ])
      .mockResolvedValueOnce([
        { visitType: 'ORDINARY', _count: { _all: 3 } },
        { visitType: 'LONG', _count: { _all: 1 } },
        { visitType: 'SHORT', _count: { _all: 1 } },
      ])
      .mockResolvedValueOnce([{ departmentId: 'dept-1', _count: { _all: 4 } }])
      .mockResolvedValueOnce([{ departmentId: 'dept-1', _count: { _all: 2 } }])
      .mockResolvedValueOnce([{ departmentId: 'dept-1', _count: { _all: 4 } }]);
    prisma.department.findMany.mockResolvedValue([{ id: 'dept-1', name: 'Operations' }]);

    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      dutyContext: vi.fn().mockResolvedValue({ isGuard: false, active: null }),
      departmentIdsFor: vi.fn().mockResolvedValue([]),
      isGlobal: vi.fn().mockReturnValue(true),
    } as unknown as VisitAccessService;
    const service = new DashboardService(prisma as unknown as PrismaService, access);

    const result = await service.summary({
      id: 'admin-1',
      email: 'admin@example.com',
      fullName: 'Super Admin',
      mustChangePassword: false,
      roles: ['SUPER_ADMIN'],
      permissions: ['visits.view', 'user.view'],
    } satisfies AuthenticatedUser);

    expect(result.superAdminOverview).not.toBeNull();
    expect(result.superAdminOverview?.summaryCards).toMatchObject({
      totalVisits: 5,
      preVisits: 2,
      ordinaryVisits: 3,
      longVisits: 1,
      shortVisits: 1,
    });
    expect(result.superAdminOverview?.analytics.visitTypeBar).toHaveLength(4);
    expect(result.superAdminOverview?.todayStats.topDepartments).toEqual([
      { id: 'dept-1', name: 'Operations', count: 2 },
    ]);
    expect(result.superAdminOverview?.analytics.peakVisitingHours).toHaveLength(19);
    expect(result.superAdminOverview?.analytics.peakVisitingHours[0]?.label).toBe('6 AM');
    expect(result.superAdminOverview?.analytics.peakVisitingHours[18]?.label).toBe('12 AM');
  });

  it('supports chart range filters for authorized visit roles', async () => {
    const prisma = createBasePrismaMock();
    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      dutyContext: vi.fn().mockResolvedValue({ isGuard: false, active: null }),
      departmentIdsFor: vi.fn().mockResolvedValue([]),
      isGlobal: vi.fn().mockReturnValue(false),
    } as unknown as VisitAccessService;
    const service = new DashboardService(prisma as unknown as PrismaService, access);

    const empActivity = await service.analytics(
      {
        id: 'user-1',
        email: 'emp@example.com',
        fullName: 'Employee',
        mustChangePassword: false,
        roles: ['EMPLOYEE'],
        permissions: ['visits.view'],
      },
      { chart: 'activity', range: 'today' },
    );
    expect(empActivity.chart).toBe('activity');

    const monthActivity = await service.analytics(
      {
        id: 'admin-1',
        email: 'admin@example.com',
        fullName: 'Super Admin',
        mustChangePassword: false,
        roles: ['SUPER_ADMIN'],
        permissions: ['visits.view'],
      },
      { chart: 'activity', range: 'month' },
    );
    expect(monthActivity.chart).toBe('activity');
    if (monthActivity.chart === 'activity') {
      expect(monthActivity.labels).toHaveLength(12);
    }

    const customPeak = await service.analytics(
      {
        id: 'admin-1',
        email: 'admin@example.com',
        fullName: 'Super Admin',
        mustChangePassword: false,
        roles: ['SUPER_ADMIN'],
        permissions: ['visits.view'],
      },
      {
        chart: 'peakHours',
        range: 'custom',
        from: '2026-12-01',
        to: '2026-12-23',
      },
    );
    expect(customPeak.chart).toBe('peakHours');
    if (customPeak.chart === 'peakHours') {
      expect(customPeak.items).toHaveLength(19);
      expect(customPeak.items[0]?.label).toBe('6 AM');
      expect(customPeak.items[18]?.label).toBe('12 AM');
    }
  });
});
