import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import {
  DAY_MS,
  PEAK_HOUR_SLOTS,
  dateKeyInTimeZone,
  formatHourLabel,
  formatMonthLabel,
  hourInTimeZone,
  monthKeyInTimeZone,
  startOfDateKeyInTimeZone,
  todayBoundsInTimeZone,
} from '../../common/timezone-date.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { VisitAccessService } from '../visits/visit-access.service.js';
import { visitDisplayStatus } from '../visits/visits.service.js';
import type { DashboardAnalyticsQueryDto } from './dashboard.dto.js';

const TREND_DAYS = 7;

const STATUS_BREAKDOWN = [
  { key: 'PENDING_APPROVAL', label: 'Pending approval', tone: 'warning' },
  { key: 'APPROVED', label: 'Approved', tone: 'info' },
  { key: 'CHECKED_IN', label: 'On site', tone: 'primary' },
  { key: 'COMPLETED', label: 'Completed', tone: 'success' },
  { key: 'REJECTED', label: 'Rejected', tone: 'danger' },
  { key: 'CANCELLED', label: 'Cancelled', tone: 'secondary' },
  { key: 'EXPIRED', label: 'Expired', tone: 'secondary' },
] as const;

const VISIT_TYPE_LABELS: Record<string, string> = {
  ORDINARY: 'Ordinary',
  LONG: 'Long visit',
  SHORT: 'Short visit',
};

export type DashboardVariant =
  | 'SUPER_ADMIN'
  | 'MAIN_GATE_GUARD'
  | 'DEPARTMENT_GATE_GUARD'
  | 'HOD'
  | 'EMPLOYEE'
  | 'CUSTOM';

export type SummaryCardKey =
  | 'totalVisits'
  | 'preVisits'
  | 'ordinaryVisits'
  | 'longVisits'
  | 'shortVisits';

export type TodayCardKey =
  | 'todaysVisits'
  | 'todaysPreVisits'
  | 'pendingVisitRequests'
  | 'approvedVisits'
  | 'checkInVisits'
  | 'insideDepartment'
  | 'overstayVisits'
  | 'checkOutVisits'
  | 'timeExtensionRequests'
  | 'departmentAccessRequests'
  | 'insideNow'
  | 'activeMeetings'
  | 'pendingPreVisitConfirmations';

export interface DashboardOverviewConfig {
  variant: DashboardVariant;
  summaryCardKeys: SummaryCardKey[];
  showSummarySection: boolean;
  todayCardKeys: TodayCardKey[];
  showTodaySection: boolean;
  showTopDepartments: boolean;
  showTopVisitingHours: boolean;
  showChartsSection: boolean;
  showDepartmentVisitsChart: boolean;
  showRecentVisits: boolean;
  showRecentActivities: boolean;
  showPendingTimeExtensions: boolean;
  showPendingDepartmentAccesses: boolean;
  showPendingHostApprovals: boolean;
  showAdminOverview: boolean;
}

interface ResolvedDashboardScope {
  variant: DashboardVariant;
  visitWhere: Prisma.VisitWhereInput;
  preVisitWhere: Prisma.PreVisitInvitationWhereInput;
  scopedDeptIds: string[];
  useDepartmentEntryExit: boolean;
  scopeLabel: string;
  config: DashboardOverviewConfig;
}

const ALL_SUMMARY_CARD_KEYS: SummaryCardKey[] = [
  'totalVisits',
  'preVisits',
  'ordinaryVisits',
  'longVisits',
  'shortVisits',
];

const FULL_TODAY_CARD_KEYS: TodayCardKey[] = [
  'todaysVisits',
  'todaysPreVisits',
  'pendingVisitRequests',
  'approvedVisits',
  'checkInVisits',
  'insideDepartment',
  'overstayVisits',
  'checkOutVisits',
  'timeExtensionRequests',
  'departmentAccessRequests',
];

const DEPARTMENT_GUARD_TODAY_CARD_KEYS: TodayCardKey[] = [
  'todaysVisits',
  'checkInVisits',
  'checkOutVisits',
];

const EMPLOYEE_TODAY_CARD_KEYS: TodayCardKey[] = [
  'todaysVisits',
  'todaysPreVisits',
  'pendingVisitRequests',
  'approvedVisits',
  'insideNow',
  'activeMeetings',
  'overstayVisits',
  'checkOutVisits',
  'timeExtensionRequests',
  'pendingPreVisitConfirmations',
];

function weekdayLabel(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
  }).format(date);
}

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: VisitAccessService,
  ) {}

  async summary(actor: AuthenticatedUser) {
    const account = await this.prisma.user.findFirst({
      where: { id: actor.id, status: 'ACTIVE', deletedAt: null },
      select: {
        id: true,
        organizationId: true,
        organization: { select: { timezone: true, name: true } },
      },
    });
    if (!account) throw new NotFoundException('User account not found');

    const timeZone = account.organization.timezone || 'Asia/Kolkata';
    const now = new Date();

    const [visibility, duty, departmentIds] = await Promise.all([
      this.access.visibilityWhere(actor),
      this.access.dutyContext(actor),
      this.access.departmentIdsFor(actor),
    ]);
    const isGlobal = this.access.isGlobal(actor);
    const isSuperAdmin = Boolean(actor.roles?.includes('SUPER_ADMIN'));
    const can = (permission: string) => actor.permissions.includes(permission);

    const roleRows = actor.roles?.length
      ? await this.prisma.role.findMany({
          where: {
            organizationId: account.organizationId,
            code: { in: actor.roles },
            deletedAt: null,
          },
          select: { code: true, name: true },
        })
      : [];

    const roleNameByCode = new Map(
      roleRows.map((role) => [role.code, role.name]),
    );
    const roles = (actor.roles ?? []).map((code) => ({
      code,
      name: roleNameByCode.get(code) ?? code.replace(/_/g, ' '),
    }));
    const primaryRole =
      roles.find((role) => role.code === 'SUPER_ADMIN') ?? roles[0] ?? null;

    const resources = await this.buildResources(
      account.organizationId,
      can,
      isSuperAdmin,
    );

    const resolvedScope = await this.resolveDashboardScope({
      actor,
      organizationId: account.organizationId,
      duty,
      visibility,
      departmentIds,
      hasResources: resources.length > 0,
    });

    const baseWhere = resolvedScope.visitWhere;
    const withBase = (
      ...conditions: Prisma.VisitWhereInput[]
    ): Prisma.VisitWhereInput => ({
      deletedAt: null,
      AND: [baseWhere, ...conditions],
    });

    const windowStart = new Date(now.getTime() - TREND_DAYS * DAY_MS);
    const todayKey = dateKeyInTimeZone(now, timeZone);
    const trendDayKeys = Array.from({ length: TREND_DAYS }, (_, index) =>
      dateKeyInTimeZone(
        new Date(now.getTime() - (TREND_DAYS - 1 - index) * DAY_MS),
        timeZone,
      ),
    );
    const trendLabels = trendDayKeys.map((_, index) =>
      weekdayLabel(
        new Date(now.getTime() - (TREND_DAYS - 1 - index) * DAY_MS),
        timeZone,
      ),
    );

    const [
      statusGroups,
      typeGroups,
      departmentGroups,
      overstayCount,
      trendCreated,
      trendCompleted,
      recentRows,
      activityRows,
      unreadNotifications,
    ] = await Promise.all([
      this.prisma.visit.groupBy({
        by: ['status'],
        where: baseWhere,
        _count: { _all: true },
      }),
      this.prisma.visit.groupBy({
        by: ['visitType'],
        where: baseWhere,
        _count: { _all: true },
      }),
      this.prisma.visit.groupBy({
        by: ['departmentId'],
        where: baseWhere,
        _count: { _all: true },
        orderBy: { _count: { departmentId: 'desc' } },
        take: 6,
      }),
      this.prisma.visit.count({
        where: withBase({
          status: 'CHECKED_IN',
          OR: [
            { visitType: 'LONG', stayEndAt: { lt: now } },
            {
              visitType: { not: 'LONG' },
              departmentAccesses: {
                some: { status: 'INSIDE', expectedDepartureAt: { lt: now } },
              },
            },
            {
              visitType: { not: 'LONG' },
              departmentAccesses: { none: { status: 'INSIDE' } },
              expectedDepartureAt: { lt: now },
            },
          ],
        }),
      }),
      this.prisma.visit.findMany({
        where: withBase({ createdAt: { gte: windowStart } }),
        select: { createdAt: true },
      }),
      this.prisma.visit.findMany({
        where: withBase({
          status: 'COMPLETED',
          checkedOutAt: { gte: windowStart },
        }),
        select: { checkedOutAt: true },
      }),
      this.prisma.visit.findMany({
        where: baseWhere,
        orderBy: [{ createdAt: 'desc' }],
        take: 8,
        select: {
          id: true,
          visitNumber: true,
          visitorName: true,
          visitType: true,
          status: true,
          createdAt: true,
          checkedInAt: true,
          expectedDepartureAt: true,
          stayEndAt: true,
          host: { select: { fullName: true } },
          department: { select: { name: true } },
          destinationLocation: { select: { name: true } },
          departmentAccesses: {
            select: {
              status: true,
              expectedDepartureAt: true,
              departmentId: true,
            },
          },
          meetings: { select: { status: true } },
        },
      }),
      this.prisma.visitActivityLog.findMany({
        where: {
          visit: { is: baseWhere },
        },
        orderBy: { occurredAt: 'desc' },
        take: 10,
        select: {
          id: true,
          eventType: true,
          summary: true,
          occurredAt: true,
          actor: { select: { id: true, fullName: true } },
          visit: {
            select: { id: true, visitNumber: true, visitorName: true },
          },
        },
      }),
      this.prisma.notification.count({
        where: { recipientUserId: actor.id, readAt: null },
      }),
    ]);

    const statusCounts = new Map<string, number>(
      statusGroups.map((group) => [group.status, group._count._all]),
    );
    const countStatus = (status: string) => statusCounts.get(status) ?? 0;
    const totalVisits = statusGroups.reduce(
      (total, group) => total + group._count._all,
      0,
    );

    const createdByDay = new Map<string, number>();
    for (const row of trendCreated) {
      const key = dateKeyInTimeZone(row.createdAt, timeZone);
      createdByDay.set(key, (createdByDay.get(key) ?? 0) + 1);
    }
    const completedByDay = new Map<string, number>();
    let completedToday = 0;
    for (const row of trendCompleted) {
      if (!row.checkedOutAt) continue;
      const key = dateKeyInTimeZone(row.checkedOutAt, timeZone);
      completedByDay.set(key, (completedByDay.get(key) ?? 0) + 1);
      if (key === todayKey) completedToday += 1;
    }
    const visitsToday = createdByDay.get(todayKey) ?? 0;

    const departmentNames = departmentGroups.length
      ? await this.prisma.department.findMany({
          where: { id: { in: departmentGroups.map((group) => group.departmentId) } },
          select: { id: true, name: true },
        })
      : [];
    const departmentNameById = new Map(
      departmentNames.map((department) => [department.id, department.name]),
    );

    const canApproveVisits =
      can('visits.approve') || can('visits.reject');
    const canReviewDepartmentAccess =
      can('visits.access.approve') || isGlobal;
    const canReviewExtensions =
      can('visits.extension.approve') || isGlobal;

    const [pendingDepartmentAccess, pendingExtensions] = await Promise.all([
      canReviewDepartmentAccess
        ? this.prisma.visitDepartmentAccess.count({
            where: {
              status: 'PENDING_APPROVAL',
              isOriginal: false,
              visit: { is: { deletedAt: null } },
              ...(isGlobal
                ? {}
                : {
                    OR: [
                      ...(departmentIds.length
                        ? [{ departmentId: { in: departmentIds }, hostUserId: null }]
                        : []),
                      { hostUserId: actor.id },
                    ],
                  }),
            },
          })
        : Promise.resolve(0),
      canReviewExtensions
        ? this.prisma.visitTimeExtensionRequest.count({
            where: {
              status: 'PENDING_APPROVAL',
              visit: { is: baseWhere },
            },
          })
        : Promise.resolve(0),
    ]);

    const pendingApprovals = countStatus('PENDING_APPROVAL');
    const tasks: Array<{
      key: string;
      label: string;
      count: number;
      tone: string;
      to: string;
    }> = [];
    if (canApproveVisits) {
      tasks.push({
        key: 'visit-approvals',
        label: 'Visit requests to review',
        count: pendingApprovals,
        tone: 'warning',
        to: '/visits',
      });
    }
    if (canReviewDepartmentAccess) {
      tasks.push({
        key: 'department-access',
        label: 'Department access requests',
        count: pendingDepartmentAccess,
        tone: 'info',
        to: '/notifications',
      });
    }
    if (canReviewExtensions) {
      tasks.push({
        key: 'extensions',
        label: 'Time extension requests',
        count: pendingExtensions,
        tone: 'primary',
        to: '/notifications',
      });
    }

    const overview = await this.buildRoleOverview({
      actor,
      organizationId: account.organizationId,
      timeZone,
      now,
      baseWhere,
      withBase,
      resolvedScope,
      totalVisits,
      overstayCount,
      typeGroups,
      trendDayKeys,
      trendLabels,
      createdByDay,
      completedByDay,
    });

    const superAdminOverview = isSuperAdmin ? overview : null;

    return {
      generatedAt: now.toISOString(),
      organizationName: account.organization.name,
      viewer: {
        id: account.id,
        fullName: actor.fullName,
        roles,
        primaryRole,
      },
      context: {
        isGlobal,
        isGuard: duty.isGuard,
        isDutyActive: Boolean(duty.active),
        activeDuty: duty.active,
        scopeLabel: resolvedScope.scopeLabel,
      },
      stats: {
        totalVisits,
        visitsToday,
        currentlyInside: countStatus('CHECKED_IN'),
        pendingApprovals,
        approvedWaiting: countStatus('APPROVED'),
        completedToday,
        overstay: overstayCount,
        unreadNotifications,
      },
      trends: {
        labels: trendLabels,
        visits: trendDayKeys.map((key) => createdByDay.get(key) ?? 0),
        completed: trendDayKeys.map((key) => completedByDay.get(key) ?? 0),
      },
      statusBreakdown: STATUS_BREAKDOWN.map((item) => ({
        key: item.key,
        label: item.label,
        tone: item.tone,
        value: countStatus(item.key),
      })),
      visitTypeBreakdown: typeGroups.map((group) => ({
        key: group.visitType,
        label: VISIT_TYPE_LABELS[group.visitType] ?? group.visitType,
        value: group._count._all,
      })),
      departmentBreakdown: departmentGroups.map((group) => ({
        name:
          departmentNameById.get(group.departmentId) ?? 'Unassigned department',
        count: group._count._all,
      })),
      recentVisits: recentRows.map((visit) => ({
        id: visit.id,
        visitNumber: visit.visitNumber,
        visitorName: visit.visitorName,
        visitType: visit.visitType,
        status: visit.status,
        displayStatus: visitDisplayStatus(visit, now),
        hostName: visit.host.fullName,
        departmentName: visit.department.name,
        destinationName: visit.destinationLocation.name,
        createdAt: visit.createdAt.toISOString(),
        checkedInAt: visit.checkedInAt?.toISOString() ?? null,
        expectedDepartureAt: visit.expectedDepartureAt?.toISOString() ?? null,
      })),
      recentActivity: activityRows.map((entry) => ({
        id: entry.id,
        eventType: entry.eventType,
        summary: entry.summary,
        occurredAt: entry.occurredAt.toISOString(),
        actorName: entry.actor?.fullName ?? 'System',
        visitId: entry.visit.id,
        visitNumber: entry.visit.visitNumber,
        visitorName: entry.visit.visitorName,
      })),
      tasks,
      resources,
      overview,
      superAdminOverview,
    };
  }

  private async buildResources(
    organizationId: string,
    can: (permission: string) => boolean,
    isSuperAdmin: boolean,
  ) {
    const resources: Array<{
      key: string;
      label: string;
      value: number;
      icon: string;
      to: string;
    }> = [];

    const [
      activeUsers,
      departments,
      locations,
      rolesCount,
      auditCount,
      backupCount,
      activeGuardsCount,
      designationsCount,
    ] = await Promise.all([
      can('user.view')
        ? this.prisma.user.count({
            where: {
              organizationId,
              status: 'ACTIVE',
              deletedAt: null,
            },
          })
        : Promise.resolve(null),
      can('department.view')
        ? this.prisma.department.count({
            where: {
              organizationId,
              isActive: true,
              deletedAt: null,
            },
          })
        : Promise.resolve(null),
      can('location.view')
        ? this.prisma.location.count({
            where: {
              organizationId,
              isActive: true,
              deletedAt: null,
            },
          })
        : Promise.resolve(null),
      can('role.view')
        ? this.prisma.role.count({
            where: {
              organizationId,
              isActive: true,
              deletedAt: null,
            },
          })
        : Promise.resolve(null),
      !isSuperAdmin && can('audit.view') && this.prisma.auditLog
        ? this.prisma.auditLog.count()
        : Promise.resolve(null),
      !isSuperAdmin &&
      can('database_backup.view') &&
      this.prisma.databaseBackup
        ? this.prisma.databaseBackup.count()
        : Promise.resolve(null),
      !isSuperAdmin &&
      (can('guard-duty.view-all') || can('guard-duty.view-coverage')) &&
      this.prisma.guardDutySession
        ? this.prisma.guardDutySession.count({
            where: { organizationId, status: 'ACTIVE' },
          })
        : Promise.resolve(null),
      !isSuperAdmin && can('designation.view') && this.prisma.designation
        ? this.prisma.designation.count({
            where: { organizationId, isActive: true },
          })
        : Promise.resolve(null),
    ]);

    if (activeUsers !== null) {
      resources.push({
        key: 'users',
        label: 'Active users',
        value: activeUsers,
        icon: 'users',
        to: '/admin/users',
      });
    }
    if (departments !== null) {
      resources.push({
        key: 'departments',
        label: 'Departments',
        value: departments,
        icon: 'building',
        to: '/master-data/departments',
      });
    }
    if (locations !== null) {
      resources.push({
        key: 'locations',
        label: 'Locations',
        value: locations,
        icon: 'mapPin',
        to: '/master-data/locations',
      });
    }
    if (rolesCount !== null) {
      resources.push({
        key: 'roles',
        label: 'Roles',
        value: rolesCount,
        icon: 'shield',
        to: '/admin/roles',
      });
    }
    if (auditCount !== null) {
      resources.push({
        key: 'audit',
        label: 'Audit logs',
        value: auditCount,
        icon: 'clock',
        to: '/admin/audit-log',
      });
    }
    if (backupCount !== null) {
      resources.push({
        key: 'backups',
        label: 'Database backups',
        value: backupCount,
        icon: 'database',
        to: '/admin/database-backup',
      });
    }
    if (activeGuardsCount !== null) {
      resources.push({
        key: 'guards',
        label: 'Active guards on duty',
        value: activeGuardsCount,
        icon: 'shield',
        to: '/guard-duty',
      });
    }
    if (designationsCount !== null) {
      resources.push({
        key: 'designations',
        label: 'Designations',
        value: designationsCount,
        icon: 'users',
        to: '/master-data/designations',
      });
    }

    return resources;
  }

  private async resolveDashboardScope(input: {
    actor: AuthenticatedUser;
    organizationId: string;
    duty: {
      isGuard: boolean;
      active: {
        locationId: string;
        locationName: string;
        locationType: 'MAIN_GATE' | 'DEPARTMENT_GATE';
        departmentId: string | null;
        departmentName: string | null;
      } | null;
      categories?: Array<'MAIN_GATE' | 'DEPARTMENT_GATE'>;
    };
    visibility: Prisma.VisitWhereInput;
    departmentIds: string[];
    hasResources: boolean;
  }): Promise<ResolvedDashboardScope> {
    const { actor, organizationId, duty, visibility, departmentIds, hasResources } =
      input;
    const roles = actor.roles ?? [];
    const can = (permission: string) => actor.permissions.includes(permission);
    const isSuperAdmin = roles.includes('SUPER_ADMIN');

    let variant: DashboardVariant = 'CUSTOM';
    if (isSuperAdmin) {
      variant = 'SUPER_ADMIN';
    } else if (duty.isGuard) {
      if (duty.active?.locationType === 'MAIN_GATE') {
        variant = 'MAIN_GATE_GUARD';
      } else if (duty.active?.locationType === 'DEPARTMENT_GATE') {
        variant = 'DEPARTMENT_GATE_GUARD';
      } else if (roles.includes('MAIN_GATE_GUARD')) {
        variant = 'MAIN_GATE_GUARD';
      } else if (roles.includes('MULTI_GATE_GUARD')) {
        variant = duty.categories?.includes('MAIN_GATE')
          ? 'MAIN_GATE_GUARD'
          : 'DEPARTMENT_GATE_GUARD';
      } else {
        variant = 'DEPARTMENT_GATE_GUARD';
      }
    } else if (roles.includes('HOD')) {
      variant = 'HOD';
    } else if (roles.includes('EMPLOYEE')) {
      variant = 'EMPLOYEE';
    }

    if (variant === 'SUPER_ADMIN') {
      return {
        variant,
        visitWhere: { organizationId, deletedAt: null },
        preVisitWhere: { organizationId },
        scopedDeptIds: [],
        useDepartmentEntryExit: false,
        scopeLabel: 'Organization-wide',
        config: {
          variant,
          summaryCardKeys: ALL_SUMMARY_CARD_KEYS,
          showSummarySection: true,
          todayCardKeys: FULL_TODAY_CARD_KEYS,
          showTodaySection: true,
          showTopDepartments: true,
          showTopVisitingHours: true,
          showChartsSection: true,
          showDepartmentVisitsChart: true,
          showRecentVisits: true,
          showRecentActivities: true,
          showPendingTimeExtensions: true,
          showPendingDepartmentAccesses: true,
          showPendingHostApprovals: false,
          showAdminOverview: hasResources,
        },
      };
    }

    const userAssignments = await this.loadUserScopeDetails(
      actor.id,
      organizationId,
    );

    if (variant === 'MAIN_GATE_GUARD') {
      const restrictedMainGateIds =
        !duty.active &&
        userAssignments.guardProfile?.mainGateScope === 'SELECTED'
          ? userAssignments.eligibleMainGateIds
          : null;
      const visitWhere: Prisma.VisitWhereInput =
        restrictedMainGateIds !== null
          ? restrictedMainGateIds.length
            ? {
                organizationId,
                deletedAt: null,
                mainGateLocationId: { in: restrictedMainGateIds },
              }
            : { id: { in: [] } }
          : { organizationId, deletedAt: null };
      const preVisitWhere: Prisma.PreVisitInvitationWhereInput =
        restrictedMainGateIds !== null
          ? restrictedMainGateIds.length
            ? {
                organizationId,
                mainGateLocationId: { in: restrictedMainGateIds },
              }
            : { id: { in: [] } }
          : { organizationId };

      return {
        variant,
        visitWhere,
        preVisitWhere,
        scopedDeptIds: [],
        useDepartmentEntryExit: false,
        scopeLabel: duty.active
          ? `Active duty · ${duty.active.locationName}`
          : restrictedMainGateIds !== null
            ? 'Assigned main gates'
            : 'Main gate · Organization-wide',
        config: {
          variant,
          summaryCardKeys: ALL_SUMMARY_CARD_KEYS,
          showSummarySection: true,
          todayCardKeys: FULL_TODAY_CARD_KEYS,
          showTodaySection: true,
          showTopDepartments: true,
          showTopVisitingHours: true,
          showChartsSection: true,
          showDepartmentVisitsChart: true,
          showRecentVisits: true,
          showRecentActivities: true,
          showPendingTimeExtensions: true,
          showPendingDepartmentAccesses: true,
          showPendingHostApprovals: false,
          showAdminOverview: false,
        },
      };
    }

    if (variant === 'DEPARTMENT_GATE_GUARD') {
      const scopedDeptIds =
        duty.active?.locationType === 'DEPARTMENT_GATE' &&
        duty.active.departmentId
          ? [duty.active.departmentId]
          : userAssignments.guardAssignedDeptIds;

      const deptNames = await this.departmentNamesFor(scopedDeptIds);
      const visitWhere: Prisma.VisitWhereInput = scopedDeptIds.length
        ? {
            organizationId,
            deletedAt: null,
            OR: [
              { departmentId: { in: scopedDeptIds } },
              {
                departmentAccesses: {
                  some: {
                    departmentId: { in: scopedDeptIds },
                    status: { not: 'REJECTED' },
                  },
                },
              },
            ],
          }
        : { id: { in: [] } };
      const preVisitWhere: Prisma.PreVisitInvitationWhereInput =
        scopedDeptIds.length
          ? { organizationId, departmentId: { in: scopedDeptIds } }
          : { id: { in: [] } };

      const deptLabel = deptNames.length
        ? deptNames.join(', ')
        : duty.active?.departmentName ?? 'Department gate';

      return {
        variant,
        visitWhere,
        preVisitWhere,
        scopedDeptIds,
        useDepartmentEntryExit: true,
        scopeLabel: duty.active
          ? `Active duty · ${duty.active.locationName}${duty.active.departmentName ? ` (${duty.active.departmentName})` : ''}`
          : scopedDeptIds.length
            ? `Assigned department · ${deptLabel}`
            : 'No department assigned yet',
        config: {
          variant,
          summaryCardKeys: ALL_SUMMARY_CARD_KEYS,
          showSummarySection: true,
          todayCardKeys: DEPARTMENT_GUARD_TODAY_CARD_KEYS,
          showTodaySection: true,
          showTopDepartments: false,
          showTopVisitingHours: false,
          showChartsSection: true,
          showDepartmentVisitsChart: true,
          showRecentVisits: true,
          showRecentActivities: true,
          showPendingTimeExtensions: false,
          showPendingDepartmentAccesses: false,
          showPendingHostApprovals: false,
          showAdminOverview: false,
        },
      };
    }

    if (variant === 'HOD') {
      const hodDeptIds = Array.from(
        new Set([...departmentIds, ...userAssignments.assignedDeptIds]),
      );
      const deptNames = await this.departmentNamesFor(hodDeptIds);
      const visitWhere: Prisma.VisitWhereInput = hodDeptIds.length
        ? {
            organizationId,
            deletedAt: null,
            OR: [
              { departmentId: { in: hodDeptIds } },
              {
                departmentAccesses: {
                  some: {
                    departmentId: { in: hodDeptIds },
                    status: { not: 'REJECTED' },
                  },
                },
              },
            ],
          }
        : {
            organizationId,
            deletedAt: null,
            OR: [{ hostUserId: actor.id }, { createdByUserId: actor.id }],
          };
      const preVisitWhere: Prisma.PreVisitInvitationWhereInput =
        hodDeptIds.length
          ? { organizationId, departmentId: { in: hodDeptIds } }
          : { organizationId, hostUserId: actor.id };

      return {
        variant,
        visitWhere,
        preVisitWhere,
        scopedDeptIds: hodDeptIds,
        useDepartmentEntryExit: false,
        scopeLabel: deptNames.length
          ? `Department overview · ${deptNames.join(', ')}`
          : 'Your assigned departments',
        config: {
          variant,
          summaryCardKeys: ALL_SUMMARY_CARD_KEYS,
          showSummarySection: true,
          todayCardKeys: FULL_TODAY_CARD_KEYS,
          showTodaySection: true,
          showTopDepartments: false,
          showTopVisitingHours: true,
          showChartsSection: true,
          showDepartmentVisitsChart: false,
          showRecentVisits: true,
          showRecentActivities: true,
          showPendingTimeExtensions: true,
          showPendingDepartmentAccesses: true,
          showPendingHostApprovals: false,
          showAdminOverview: false,
        },
      };
    }

    if (variant === 'EMPLOYEE') {
      const visitWhere: Prisma.VisitWhereInput = {
        organizationId,
        deletedAt: null,
        OR: [
          { hostUserId: actor.id },
          { createdByUserId: actor.id },
          { meetings: { some: { hostUserId: actor.id } } },
          { departmentAccesses: { some: { hostUserId: actor.id } } },
        ],
      };
      const preVisitWhere: Prisma.PreVisitInvitationWhereInput = {
        organizationId,
        hostUserId: actor.id,
      };

      return {
        variant,
        visitWhere,
        preVisitWhere,
        scopedDeptIds: [],
        useDepartmentEntryExit: false,
        scopeLabel: 'Your hosted visits & invitations',
        config: {
          variant,
          summaryCardKeys: ALL_SUMMARY_CARD_KEYS,
          showSummarySection: true,
          todayCardKeys: EMPLOYEE_TODAY_CARD_KEYS,
          showTodaySection: true,
          showTopDepartments: false,
          showTopVisitingHours: true,
          showChartsSection: true,
          showDepartmentVisitsChart: false,
          showRecentVisits: true,
          showRecentActivities: true,
          showPendingTimeExtensions: false,
          showPendingDepartmentAccesses: false,
          showPendingHostApprovals: true,
          showAdminOverview: false,
        },
      };
    }

    // CUSTOM role: completely permission-driven dashboard
    const hasVisitAccess = [
      'visits.view',
      'visits.department.view',
      'visits.main-gate.view-all',
      'visits.multigate.view',
      'visits.checkin',
      'visits.checkout',
      'visits.approve',
      'visits.department.entry',
      'visits.department.exit',
    ].some((permission) => can(permission));

    const hasGlobalVisitAccess =
      can('visits.main-gate.view-all') || can('visits.multigate.view');
    const customDeptIds = Array.from(
      new Set([...departmentIds, ...userAssignments.assignedDeptIds]),
    );

    const visitWhere: Prisma.VisitWhereInput = !hasVisitAccess
      ? { id: { in: [] } }
      : hasGlobalVisitAccess
        ? { organizationId, deletedAt: null }
        : customDeptIds.length
          ? {
              organizationId,
              deletedAt: null,
              OR: [
                { departmentId: { in: customDeptIds } },
                {
                  departmentAccesses: {
                    some: {
                      departmentId: { in: customDeptIds },
                      status: { not: 'REJECTED' },
                    },
                  },
                },
                { hostUserId: actor.id },
                { createdByUserId: actor.id },
              ],
            }
          : { organizationId, deletedAt: null, AND: [visibility] };

    const preVisitWhere: Prisma.PreVisitInvitationWhereInput = !hasVisitAccess
      ? { id: { in: [] } }
      : hasGlobalVisitAccess
        ? { organizationId }
        : customDeptIds.length
          ? {
              organizationId,
              OR: [
                { departmentId: { in: customDeptIds } },
                { hostUserId: actor.id },
              ],
            }
          : { organizationId, hostUserId: actor.id };

    const summaryCardKeys: SummaryCardKey[] = [];
    if (hasVisitAccess) {
      summaryCardKeys.push('totalVisits');
      if (can('visits.previsit.create') || can('visits.view') || hasGlobalVisitAccess) {
        summaryCardKeys.push('preVisits');
      }
      summaryCardKeys.push('ordinaryVisits', 'longVisits', 'shortVisits');
    }

    const todayCardKeys: TodayCardKey[] = [];
    if (hasVisitAccess) {
      todayCardKeys.push('todaysVisits');
      if (can('visits.previsit.create') || hasGlobalVisitAccess) {
        todayCardKeys.push('todaysPreVisits');
      }
      if (can('visits.approve') || can('visits.reject') || hasGlobalVisitAccess) {
        todayCardKeys.push('pendingVisitRequests', 'approvedVisits');
      }
      if (
        can('visits.checkin') ||
        can('visits.main-gate.checkin') ||
        can('visits.department.entry') ||
        can('visits.scan') ||
        hasGlobalVisitAccess
      ) {
        todayCardKeys.push('checkInVisits');
      }
      if (
        can('visits.department.view') ||
        can('visits.department.entry') ||
        can('visits.department.exit') ||
        hasGlobalVisitAccess
      ) {
        todayCardKeys.push('insideDepartment');
      }
      if (
        can('visits.department.overstay') ||
        can('visits.checkout') ||
        can('visits.main-gate.checkout') ||
        hasGlobalVisitAccess ||
        can('visits.view')
      ) {
        todayCardKeys.push('overstayVisits');
      }
      if (
        can('visits.checkout') ||
        can('visits.main-gate.checkout') ||
        can('visits.department.exit') ||
        hasGlobalVisitAccess
      ) {
        todayCardKeys.push('checkOutVisits');
      }
      if (
        can('visits.extension.approve') ||
        can('visits.extension.reject') ||
        can('visits.extension.request') ||
        hasGlobalVisitAccess
      ) {
        todayCardKeys.push('timeExtensionRequests');
      }
      if (
        can('visits.access.approve') ||
        can('visits.access.request') ||
        hasGlobalVisitAccess
      ) {
        todayCardKeys.push('departmentAccessRequests');
      }
      if (can('visits.meeting.start') || can('visits.meeting.complete')) {
        todayCardKeys.push('activeMeetings');
      }
    }

    const canViewMultiDepts =
      hasGlobalVisitAccess ||
      (can('department.view') && customDeptIds.length !== 1) ||
      customDeptIds.length > 1;

    return {
      variant,
      visitWhere,
      preVisitWhere,
      scopedDeptIds: customDeptIds,
      useDepartmentEntryExit: false,
      scopeLabel: hasGlobalVisitAccess
        ? 'Organization-wide permissions'
        : hasVisitAccess
          ? 'Custom role · Permission-scoped visits'
          : 'Custom role · Workspace overview',
      config: {
        variant,
        summaryCardKeys,
        showSummarySection: summaryCardKeys.length > 0,
        todayCardKeys,
        showTodaySection: todayCardKeys.length > 0,
        showTopDepartments: hasVisitAccess && canViewMultiDepts,
        showTopVisitingHours: hasVisitAccess,
        showChartsSection: hasVisitAccess,
        showDepartmentVisitsChart: hasVisitAccess && canViewMultiDepts,
        showRecentVisits: hasVisitAccess,
        showRecentActivities: hasVisitAccess,
        showPendingTimeExtensions:
          can('visits.extension.approve') || can('visits.extension.reject'),
        showPendingDepartmentAccesses: can('visits.access.approve'),
        showPendingHostApprovals: can('visits.approve') || can('visits.reject'),
        showAdminOverview: hasResources,
      },
    };
  }

  private async loadUserScopeDetails(userId: string, organizationId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId },
      select: {
        employeeProfile: { select: { departmentId: true } },
        inchargeLocations: {
          where: { deletedAt: null, isActive: true },
          select: {
            id: true,
            departmentId: true,
            locationType: { select: { code: true } },
          },
        },
        headedDepartments: {
          where: { deletedAt: null, isActive: true },
          select: { id: true },
        },
        roleAssignments: {
          where: { isActive: true, role: { isActive: true } },
          select: {
            departmentId: true,
            location: {
              select: {
                id: true,
                departmentId: true,
                locationType: { select: { code: true } },
              },
            },
          },
        },
      },
    });

    const [guardProfile, eligibilities] = await Promise.all([
      this.prisma.guardAccessProfile
        ? this.prisma.guardAccessProfile.findUnique({ where: { userId } })
        : Promise.resolve(null),
      this.prisma.guardLocationEligibility
        ? this.prisma.guardLocationEligibility.findMany({
            where: {
              guardUserId: userId,
              accessStatus: 'ACTIVE',
              OR: [
                { isTemporary: false },
                {
                  isTemporary: true,
                  validUntil: { gt: new Date() },
                },
                { isTemporary: true, validUntil: null },
              ],
            },
            select: {
              locationId: true,
              location: {
                select: {
                  departmentId: true,
                  locationType: { select: { code: true } },
                },
              },
            },
          })
        : Promise.resolve([]),
    ]);

    const assignedDeptIds = Array.from(
      new Set(
        [
          user?.employeeProfile?.departmentId,
          ...(user?.headedDepartments ?? []).map((d) => d.id),
          ...(user?.inchargeLocations ?? []).map((l) => l.departmentId),
          ...(user?.roleAssignments ?? []).flatMap((a) => [
            a.departmentId,
            a.location?.departmentId ?? null,
          ]),
        ].filter((id): id is string => Boolean(id)),
      ),
    );

    const eligibleMainGateIds = Array.from(
      new Set(
        [
          ...eligibilities
            .filter((row) => row.location.locationType?.code === 'MAIN_GATE')
            .map((row) => row.locationId),
          ...(user?.inchargeLocations ?? [])
            .filter((l) => l.locationType?.code === 'MAIN_GATE')
            .map((l) => l.id),
          ...(user?.roleAssignments ?? [])
            .filter((a) => a.location?.locationType?.code === 'MAIN_GATE')
            .map((a) => a.location!.id),
        ].filter(Boolean),
      ),
    );

    let guardAssignedDeptIds = Array.from(
      new Set(
        [
          ...eligibilities
            .filter(
              (row) =>
                row.location.locationType?.code === 'DEPARTMENT_GATE' &&
                row.location.departmentId,
            )
            .map((row) => row.location.departmentId as string),
          ...(user?.inchargeLocations ?? [])
            .filter(
              (l) =>
                l.locationType?.code === 'DEPARTMENT_GATE' && l.departmentId,
            )
            .map((l) => l.departmentId as string),
          ...(user?.roleAssignments ?? []).flatMap((a) => [
            a.departmentId,
            a.location?.locationType?.code === 'DEPARTMENT_GATE'
              ? (a.location.departmentId ?? null)
              : null,
          ]),
          user?.employeeProfile?.departmentId,
        ].filter((id): id is string => Boolean(id)),
      ),
    );

    if (
      guardAssignedDeptIds.length === 0 &&
      guardProfile?.departmentGateScope === 'ALL' &&
      this.prisma.location?.findMany
    ) {
      const deptGateLocations = await this.prisma.location.findMany({
        where: {
          organizationId,
          deletedAt: null,
          isActive: true,
          locationType: { code: 'DEPARTMENT_GATE' },
          departmentId: { not: null },
        },
        select: { departmentId: true },
      });
      guardAssignedDeptIds = Array.from(
        new Set(
          deptGateLocations
            .map((loc) => loc.departmentId)
            .filter((id): id is string => Boolean(id)),
        ),
      );
    }

    return {
      guardProfile,
      assignedDeptIds,
      eligibleMainGateIds,
      guardAssignedDeptIds,
    };
  }

  private async departmentNamesFor(departmentIds: string[]): Promise<string[]> {
    if (!departmentIds.length) return [];
    const rows = await this.prisma.department.findMany({
      where: { id: { in: departmentIds }, deletedAt: null },
      select: { name: true },
      orderBy: { name: 'asc' },
    });
    return rows.map((row) => row.name);
  }

  private async buildRoleOverview(input: {
    actor: AuthenticatedUser;
    organizationId: string;
    timeZone: string;
    now: Date;
    baseWhere: Prisma.VisitWhereInput;
    withBase: (...conditions: Prisma.VisitWhereInput[]) => Prisma.VisitWhereInput;
    resolvedScope: ResolvedDashboardScope;
    totalVisits: number;
    overstayCount: number;
    typeGroups: Array<{ visitType: string; _count: { _all: number } }>;
    trendDayKeys: string[];
    trendLabels: string[];
    createdByDay: Map<string, number>;
    completedByDay: Map<string, number>;
  }) {
    const {
      actor,
      organizationId,
      timeZone,
      now,
      baseWhere,
      withBase,
      resolvedScope,
      totalVisits,
      overstayCount,
      typeGroups,
      trendDayKeys,
      trendLabels,
      createdByDay,
      completedByDay,
    } = input;

    const { config, preVisitWhere, scopedDeptIds, useDepartmentEntryExit } =
      resolvedScope;

    if (
      !config.showSummarySection &&
      !config.showTodaySection &&
      !config.showChartsSection
    ) {
      return {
        variant: resolvedScope.variant,
        config,
        summaryCards: {
          totalVisits: 0,
          preVisits: 0,
          preVisitConfirmed: 0,
          preVisitPending: 0,
          ordinaryVisits: 0,
          longVisits: 0,
          shortVisits: 0,
        },
        todayStats: {
          todaysVisits: 0,
          todaysPreVisits: 0,
          pendingVisitRequests: 0,
          approvedVisits: 0,
          checkInVisits: 0,
          insideDepartment: 0,
          overstayVisits: 0,
          checkOutVisits: 0,
          timeExtensionRequests: 0,
          departmentAccessRequests: 0,
          insideNow: 0,
          activeMeetings: 0,
          pendingPreVisitConfirmations: 0,
          topDepartments: [],
          topVisitingHours: [],
        },
        analytics: {
          visitActivity: {
            labels: trendLabels,
            created: trendDayKeys.map(() => 0),
            checkedIn: trendDayKeys.map(() => 0),
            checkedOut: trendDayKeys.map(() => 0),
          },
          visitTypeBar: [],
          peakVisitingHours: PEAK_HOUR_SLOTS.map((hour) => ({
            hour,
            label: formatHourLabel(hour),
            count: 0,
          })),
          departmentVisits: [],
        },
        pendingTimeExtensions: [],
        pendingDepartmentAccesses: [],
        pendingHostApprovals: [],
      };
    }

    const { start: todayStart, end: todayEnd } = todayBoundsInTimeZone(
      now,
      timeZone,
    );
    const windowStart = new Date(now.getTime() - TREND_DAYS * DAY_MS);

    const deptAccessScopeWhere: Prisma.VisitDepartmentAccessWhereInput =
      scopedDeptIds.length
        ? { departmentId: { in: scopedDeptIds } }
        : {};

    const scopedExtensionWhere: Prisma.VisitTimeExtensionRequestWhereInput = {
      status: 'PENDING_APPROVAL',
      visit: { is: baseWhere },
      ...(scopedDeptIds.length
        ? { departmentAccess: { departmentId: { in: scopedDeptIds } } }
        : {}),
    };

    const scopedDepartmentAccessPendingWhere: Prisma.VisitDepartmentAccessWhereInput =
      {
        status: 'PENDING_APPROVAL',
        isOriginal: false,
        visit: { is: baseWhere },
        ...(scopedDeptIds.length ? { departmentId: { in: scopedDeptIds } } : {}),
      };

    const [
      preVisitTotal,
      preVisitConfirmed,
      preVisitPending,
      todaysVisits,
      todaysPreVisits,
      todaysPendingVisits,
      todaysApprovedVisits,
      todaysCheckInVisits,
      insideDepartmentCount,
      todaysCheckOutVisits,
      todaysTimeExtensions,
      todaysDepartmentAccessRequests,
      insideNowCount,
      activeMeetingsCount,
      todaysDepartmentGroups,
      todaysVisitTimes,
      trendCheckInsRaw,
      trendDeptExitsRaw,
      allVisitHourRows,
      allDepartmentGroups,
      pendingExtensionRows,
      pendingDepartmentAccessRows,
      pendingHostApprovalRows,
    ] = await Promise.all([
      this.prisma.preVisitInvitation.count({ where: preVisitWhere }),
      this.prisma.visit.count({
        where: withBase({ preVisitInvitation: { isNot: null } }),
      }),
      this.prisma.preVisitInvitation.count({
        where: { ...preVisitWhere, status: 'PENDING_CONFIRMATION' },
      }),
      this.prisma.visit.count({
        where: withBase({ createdAt: { gte: todayStart, lt: todayEnd } }),
      }),
      this.prisma.preVisitInvitation.count({
        where: {
          ...preVisitWhere,
          createdAt: { gte: todayStart, lt: todayEnd },
        },
      }),
      this.prisma.visit.count({
        where: withBase({
          status: 'PENDING_APPROVAL',
          approvalRequestedAt: { gte: todayStart, lt: todayEnd },
        }),
      }),
      this.prisma.visit.count({
        where: withBase({ approvedAt: { gte: todayStart, lt: todayEnd } }),
      }),
      useDepartmentEntryExit && scopedDeptIds.length
        ? this.prisma.visitDepartmentAccess.count({
            where: {
              ...deptAccessScopeWhere,
              entryAt: { gte: todayStart, lt: todayEnd },
              visit: { is: baseWhere },
            },
          })
        : this.prisma.visit.count({
            where: withBase({ checkedInAt: { gte: todayStart, lt: todayEnd } }),
          }),
      this.prisma.visit.count({
        where: withBase({
          status: 'CHECKED_IN',
          departmentAccesses: {
            some: {
              status: 'INSIDE',
              ...(scopedDeptIds.length
                ? { departmentId: { in: scopedDeptIds } }
                : {}),
            },
          },
        }),
      }),
      useDepartmentEntryExit && scopedDeptIds.length
        ? this.prisma.visitDepartmentAccess.count({
            where: {
              ...deptAccessScopeWhere,
              exitAt: { gte: todayStart, lt: todayEnd },
              visit: { is: baseWhere },
            },
          })
        : this.prisma.visit.count({
            where: withBase({ checkedOutAt: { gte: todayStart, lt: todayEnd } }),
          }),
      this.prisma.visitTimeExtensionRequest.count({
        where: {
          createdAt: { gte: todayStart, lt: todayEnd },
          visit: { is: baseWhere },
          ...(scopedDeptIds.length
            ? { departmentAccess: { departmentId: { in: scopedDeptIds } } }
            : {}),
        },
      }),
      this.prisma.visitDepartmentAccess.count({
        where: {
          isOriginal: false,
          createdAt: { gte: todayStart, lt: todayEnd },
          visit: { is: baseWhere },
          ...(scopedDeptIds.length ? { departmentId: { in: scopedDeptIds } } : {}),
        },
      }),
      this.prisma.visit.count({
        where: withBase({ status: 'CHECKED_IN' }),
      }),
      config.todayCardKeys.includes('activeMeetings') && this.prisma.visitMeeting
        ? this.prisma.visitMeeting.count({
            where: {
              hostUserId: actor.id,
              status: 'IN_PROGRESS',
              visit: { is: { deletedAt: null } },
            },
          })
        : Promise.resolve(0),
      config.showTopDepartments
        ? this.prisma.visit.groupBy({
            by: ['departmentId'],
            where: withBase({ createdAt: { gte: todayStart, lt: todayEnd } }),
            _count: { _all: true },
            orderBy: { _count: { departmentId: 'desc' } },
            take: 5,
          })
        : Promise.resolve([]),
      this.prisma.visit.findMany({
        where: withBase({
          OR: [
            { createdAt: { gte: todayStart, lt: todayEnd } },
            { checkedInAt: { gte: todayStart, lt: todayEnd } },
          ],
        }),
        select: { createdAt: true, checkedInAt: true },
      }),
      useDepartmentEntryExit && scopedDeptIds.length
        ? this.prisma.visitDepartmentAccess.findMany({
            where: {
              ...deptAccessScopeWhere,
              entryAt: { gte: windowStart },
              visit: { is: baseWhere },
            },
            select: { entryAt: true },
          })
        : this.prisma.visit.findMany({
            where: withBase({ checkedInAt: { gte: windowStart } }),
            select: { checkedInAt: true },
          }),
      useDepartmentEntryExit && scopedDeptIds.length
        ? this.prisma.visitDepartmentAccess.findMany({
            where: {
              ...deptAccessScopeWhere,
              exitAt: { gte: windowStart },
              visit: { is: baseWhere },
            },
            select: { exitAt: true },
          })
        : Promise.resolve([]),
      this.prisma.visit.findMany({
        where: baseWhere,
        select: { createdAt: true, checkedInAt: true },
      }),
      config.showDepartmentVisitsChart
        ? resolvedScope.variant === 'DEPARTMENT_GATE_GUARD' &&
          scopedDeptIds.length
          ? this.prisma.visitDepartmentAccess.groupBy({
              by: ['departmentId'],
              where: {
                departmentId: { in: scopedDeptIds },
                status: { not: 'REJECTED' },
                visit: { is: baseWhere },
              },
              _count: { _all: true },
              orderBy: { _count: { departmentId: 'desc' } },
              take: 10,
            })
          : this.prisma.visit.groupBy({
              by: ['departmentId'],
              where: baseWhere,
              _count: { _all: true },
              orderBy: { _count: { departmentId: 'desc' } },
              take: 10,
            })
        : Promise.resolve([]),
      config.showPendingTimeExtensions
        ? this.prisma.visitTimeExtensionRequest.findMany({
            where: scopedExtensionWhere,
            orderBy: { createdAt: 'desc' },
            take: 10,
            select: {
              id: true,
              visitId: true,
              currentDepartureAt: true,
              requestedDepartureAt: true,
              reason: true,
              workflowStage: true,
              requiresMainGateApproval: true,
              createdAt: true,
              visit: {
                select: {
                  visitNumber: true,
                  visitorName: true,
                  department: { select: { name: true } },
                },
              },
              departmentAccess: {
                select: {
                  department: { select: { name: true } },
                },
              },
            },
          })
        : Promise.resolve([]),
      config.showPendingDepartmentAccesses
        ? this.prisma.visitDepartmentAccess.findMany({
            where: scopedDepartmentAccessPendingWhere,
            orderBy: { createdAt: 'desc' },
            take: 10,
            select: {
              id: true,
              visitId: true,
              purpose: true,
              requiresMainGateApproval: true,
              createdAt: true,
              visit: {
                select: {
                  visitNumber: true,
                  visitorName: true,
                },
              },
              department: { select: { id: true, name: true } },
              location: { select: { name: true } },
              host: { select: { fullName: true } },
            },
          })
        : Promise.resolve([]),
      config.showPendingHostApprovals
        ? this.prisma.visit.findMany({
            where: withBase({ status: 'PENDING_APPROVAL' }),
            orderBy: { createdAt: 'desc' },
            take: 10,
            select: {
              id: true,
              visitNumber: true,
              visitorName: true,
              visitType: true,
              createdAt: true,
              department: { select: { name: true } },
              destinationLocation: { select: { name: true } },
            },
          })
        : Promise.resolve([]),
    ]);

    const allDepartmentIds = Array.from(
      new Set([
        ...todaysDepartmentGroups.map((g) => g.departmentId),
        ...allDepartmentGroups.map((g) => g.departmentId),
      ]),
    );
    const deptRows = allDepartmentIds.length
      ? await this.prisma.department.findMany({
          where: { id: { in: allDepartmentIds } },
          select: { id: true, name: true },
        })
      : [];
    const deptMap = new Map(deptRows.map((d) => [d.id, d.name]));

    const typeCountMap = new Map(
      typeGroups.map((group) => [group.visitType, group._count._all]),
    );

    const checkInByDay = new Map<string, number>();
    for (const row of trendCheckInsRaw as Array<{
      checkedInAt?: Date | null;
      entryAt?: Date | null;
    }>) {
      const ts = row.entryAt ?? row.checkedInAt;
      if (!ts) continue;
      const key = dateKeyInTimeZone(ts, timeZone);
      checkInByDay.set(key, (checkInByDay.get(key) ?? 0) + 1);
    }

    const effectiveCompletedByDay = new Map(completedByDay);
    if (useDepartmentEntryExit && scopedDeptIds.length) {
      effectiveCompletedByDay.clear();
      for (const row of trendDeptExitsRaw as Array<{ exitAt?: Date | null }>) {
        if (!row.exitAt) continue;
        const key = dateKeyInTimeZone(row.exitAt, timeZone);
        effectiveCompletedByDay.set(
          key,
          (effectiveCompletedByDay.get(key) ?? 0) + 1,
        );
      }
    }

    const todayHourCounts = new Map<number, number>();
    for (const row of todaysVisitTimes) {
      const ref = row.checkedInAt ?? row.createdAt;
      if (ref >= todayStart && ref < todayEnd) {
        const hour = hourInTimeZone(ref, timeZone);
        todayHourCounts.set(hour, (todayHourCounts.get(hour) ?? 0) + 1);
      }
    }
    const topVisitingHours = Array.from(todayHourCounts.entries())
      .map(([hour, count]) => ({
        hour,
        label: formatHourLabel(hour),
        count,
      }))
      .sort((a, b) => b.count - a.count || a.hour - b.hour)
      .slice(0, 5);

    const overallHourCounts = Array.from({ length: 24 }, () => 0);
    for (const row of allVisitHourRows) {
      const hour = hourInTimeZone(row.checkedInAt ?? row.createdAt, timeZone);
      overallHourCounts[hour] += 1;
    }
    const peakVisitingHours = PEAK_HOUR_SLOTS.map((hour) => ({
      hour,
      label: formatHourLabel(hour),
      count: overallHourCounts[hour] ?? 0,
    }));

    return {
      variant: resolvedScope.variant,
      config,
      summaryCards: {
        totalVisits,
        preVisits: preVisitTotal,
        preVisitConfirmed,
        preVisitPending,
        ordinaryVisits: typeCountMap.get('ORDINARY') ?? 0,
        longVisits: typeCountMap.get('LONG') ?? 0,
        shortVisits: typeCountMap.get('SHORT') ?? 0,
      },
      todayStats: {
        todaysVisits,
        todaysPreVisits,
        pendingVisitRequests: todaysPendingVisits,
        approvedVisits: todaysApprovedVisits,
        checkInVisits: todaysCheckInVisits,
        insideDepartment: insideDepartmentCount,
        overstayVisits: overstayCount,
        checkOutVisits: todaysCheckOutVisits,
        timeExtensionRequests: todaysTimeExtensions,
        departmentAccessRequests: todaysDepartmentAccessRequests,
        insideNow: insideNowCount,
        activeMeetings: activeMeetingsCount,
        pendingPreVisitConfirmations: preVisitPending,
        topDepartments: todaysDepartmentGroups.map((group) => ({
          id: group.departmentId,
          name: deptMap.get(group.departmentId) ?? 'Unassigned department',
          count: group._count._all,
        })),
        topVisitingHours,
      },
      analytics: {
        visitActivity: {
          labels: trendLabels,
          created: trendDayKeys.map((key) => createdByDay.get(key) ?? 0),
          checkedIn: trendDayKeys.map((key) => checkInByDay.get(key) ?? 0),
          checkedOut: trendDayKeys.map(
            (key) => effectiveCompletedByDay.get(key) ?? 0,
          ),
        },
        visitTypeBar: [
          {
            key: 'ORDINARY',
            label: 'Ordinary',
            value: typeCountMap.get('ORDINARY') ?? 0,
          },
          {
            key: 'LONG',
            label: 'Long Visit',
            value: typeCountMap.get('LONG') ?? 0,
          },
          {
            key: 'SHORT',
            label: 'Short Visit',
            value: typeCountMap.get('SHORT') ?? 0,
          },
          {
            key: 'PRE_VISIT',
            label: 'Pre-Visit',
            value: preVisitTotal,
          },
        ],
        peakVisitingHours,
        departmentVisits: allDepartmentGroups.map((group) => ({
          id: group.departmentId,
          name: deptMap.get(group.departmentId) ?? 'Unassigned department',
          count: group._count._all,
        })),
      },
      pendingTimeExtensions: pendingExtensionRows.map((row) => ({
        id: row.id,
        visitId: row.visitId,
        visitNumber: row.visit.visitNumber,
        visitorName: row.visit.visitorName,
        departmentName:
          row.departmentAccess.department.name ||
          row.visit.department.name ||
          'Department',
        currentDepartureAt: row.currentDepartureAt.toISOString(),
        requestedDepartureAt: row.requestedDepartureAt.toISOString(),
        reason: row.reason,
        workflowStage: row.workflowStage,
        requiresMainGateApproval: row.requiresMainGateApproval,
        createdAt: row.createdAt.toISOString(),
      })),
      pendingDepartmentAccesses: pendingDepartmentAccessRows.map((row) => ({
        id: row.id,
        visitId: row.visitId,
        visitNumber: row.visit.visitNumber,
        visitorName: row.visit.visitorName,
        departmentId: row.department.id,
        departmentName: row.department.name,
        locationName: row.location.name,
        hostName: row.host?.fullName ?? null,
        purpose: row.purpose,
        requiresMainGateApproval: row.requiresMainGateApproval,
        createdAt: row.createdAt.toISOString(),
      })),
      pendingHostApprovals: pendingHostApprovalRows.map((row) => ({
        id: row.id,
        visitNumber: row.visitNumber,
        visitorName: row.visitorName,
        visitType: row.visitType,
        departmentName: row.department.name,
        destinationName: row.destinationLocation.name,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  async analytics(actor: AuthenticatedUser, query: DashboardAnalyticsQueryDto) {
    const account = await this.prisma.user.findFirst({
      where: { id: actor.id, status: 'ACTIVE', deletedAt: null },
      select: {
        id: true,
        organizationId: true,
        organization: { select: { timezone: true } },
      },
    });
    if (!account) throw new NotFoundException('User account not found');

    const [visibility, duty, departmentIds] = await Promise.all([
      this.access.visibilityWhere(actor),
      this.access.dutyContext(actor),
      this.access.departmentIdsFor(actor),
    ]);

    const resolvedScope = await this.resolveDashboardScope({
      actor,
      organizationId: account.organizationId,
      duty,
      visibility,
      departmentIds,
      hasResources: false,
    });

    if (!resolvedScope.config.showChartsSection) {
      throw new ForbiddenException(
        'You do not have permission to access visit analytics',
      );
    }

    const timeZone = account.organization.timezone || 'Asia/Kolkata';
    const now = new Date();
    const { start: todayStart, end: todayEnd } = todayBoundsInTimeZone(
      now,
      timeZone,
    );
    const baseWhere = resolvedScope.visitWhere;
    const withBase = (
      ...conditions: Prisma.VisitWhereInput[]
    ): Prisma.VisitWhereInput => ({
      deletedAt: null,
      AND: [baseWhere, ...conditions],
    });

    const defaultRange = query.chart === 'activity' ? 'week' : 'all';
    const range = query.range ?? defaultRange;

    let rangeStart: Date | undefined;
    let rangeEnd: Date | undefined;

    if (range === 'today') {
      rangeStart = todayStart;
      rangeEnd = todayEnd;
    } else if (range === 'week') {
      rangeStart = new Date(todayStart.getTime() - (TREND_DAYS - 1) * DAY_MS);
      rangeEnd = todayEnd;
    } else if (range === 'month') {
      if (query.chart === 'activity') {
        const currentMonthKey = monthKeyInTimeZone(now, timeZone);
        const [year, month] = currentMonthKey.split('-').map(Number);
        const startMonth = new Date(Date.UTC(year, month - 12, 1));
        const startMonthKey = `${startMonth.getUTCFullYear()}-${String(startMonth.getUTCMonth() + 1).padStart(2, '0')}-01`;
        rangeStart = startOfDateKeyInTimeZone(startMonthKey, timeZone);
        rangeEnd = todayEnd;
      } else {
        const currentMonthKey = monthKeyInTimeZone(now, timeZone);
        rangeStart = startOfDateKeyInTimeZone(`${currentMonthKey}-01`, timeZone);
        rangeEnd = todayEnd;
      }
    } else if (range === 'custom') {
      if (!query.from || !query.to) {
        throw new BadRequestException(
          'Select both start and end dates for a custom range',
        );
      }
      if (query.from > query.to) {
        throw new BadRequestException('Start date must be before end date');
      }
      rangeStart = startOfDateKeyInTimeZone(query.from, timeZone);
      rangeEnd = new Date(
        startOfDateKeyInTimeZone(query.to, timeZone).getTime() + DAY_MS,
      );
      const daySpan = Math.round(
        (rangeEnd.getTime() - rangeStart.getTime()) / DAY_MS,
      );
      if (daySpan > 366) {
        throw new BadRequestException(
          'Date range cannot exceed 366 days',
        );
      }
    }

    const dateFilter = (field: 'createdAt' | 'checkedInAt' | 'checkedOutAt') =>
      rangeStart && rangeEnd ? { [field]: { gte: rangeStart, lt: rangeEnd } } : {};

    if (query.chart === 'visitType') {
      const [typeGroups, preVisitCount] = await Promise.all([
        this.prisma.visit.groupBy({
          by: ['visitType'],
          where: withBase(dateFilter('createdAt')),
          _count: { _all: true },
        }),
        this.prisma.preVisitInvitation.count({
          where: {
            ...resolvedScope.preVisitWhere,
            ...(rangeStart && rangeEnd
              ? { createdAt: { gte: rangeStart, lt: rangeEnd } }
              : {}),
          },
        }),
      ]);
      const typeCountMap = new Map(
        typeGroups.map((group) => [group.visitType, group._count._all]),
      );
      return {
        chart: 'visitType' as const,
        items: [
          {
            key: 'ORDINARY',
            label: 'Ordinary',
            value: typeCountMap.get('ORDINARY') ?? 0,
          },
          {
            key: 'LONG',
            label: 'Long Visit',
            value: typeCountMap.get('LONG') ?? 0,
          },
          {
            key: 'SHORT',
            label: 'Short Visit',
            value: typeCountMap.get('SHORT') ?? 0,
          },
          {
            key: 'PRE_VISIT',
            label: 'Pre-Visit',
            value: preVisitCount,
          },
        ],
      };
    }

    if (query.chart === 'peakHours') {
      const rows = await this.prisma.visit.findMany({
        where: withBase(
          rangeStart && rangeEnd
            ? {
                OR: [
                  { checkedInAt: { gte: rangeStart, lt: rangeEnd } },
                  { createdAt: { gte: rangeStart, lt: rangeEnd } },
                ],
              }
            : {},
        ),
        select: { createdAt: true, checkedInAt: true },
      });
      const hourCounts = Array.from({ length: 24 }, () => 0);
      for (const row of rows) {
        const ref = row.checkedInAt ?? row.createdAt;
        if (rangeStart && rangeEnd && (ref < rangeStart || ref >= rangeEnd)) {
          continue;
        }
        const hour = hourInTimeZone(ref, timeZone);
        hourCounts[hour] += 1;
      }
      return {
        chart: 'peakHours' as const,
        items: PEAK_HOUR_SLOTS.map((hour) => ({
          hour,
          label: formatHourLabel(hour),
          count: hourCounts[hour] ?? 0,
        })),
      };
    }

    // chart === 'activity'
    const effectiveStart =
      rangeStart ?? new Date(todayStart.getTime() - (TREND_DAYS - 1) * DAY_MS);
    const effectiveEnd = rangeEnd ?? todayEnd;

    const deptAccessScopeWhere: Prisma.VisitDepartmentAccessWhereInput =
      resolvedScope.scopedDeptIds.length
        ? { departmentId: { in: resolvedScope.scopedDeptIds } }
        : {};

    const [createdRows, checkedInRowsRaw, checkedOutRowsRaw] =
      await Promise.all([
        this.prisma.visit.findMany({
          where: withBase({
            createdAt: { gte: effectiveStart, lt: effectiveEnd },
          }),
          select: { createdAt: true },
        }),
        resolvedScope.useDepartmentEntryExit &&
        resolvedScope.scopedDeptIds.length
          ? this.prisma.visitDepartmentAccess.findMany({
              where: {
                ...deptAccessScopeWhere,
                entryAt: { gte: effectiveStart, lt: effectiveEnd },
                visit: { is: baseWhere },
              },
              select: { entryAt: true },
            })
          : this.prisma.visit.findMany({
              where: withBase({
                checkedInAt: { gte: effectiveStart, lt: effectiveEnd },
              }),
              select: { checkedInAt: true },
            }),
        resolvedScope.useDepartmentEntryExit &&
        resolvedScope.scopedDeptIds.length
          ? this.prisma.visitDepartmentAccess.findMany({
              where: {
                ...deptAccessScopeWhere,
                exitAt: { gte: effectiveStart, lt: effectiveEnd },
                visit: { is: baseWhere },
              },
              select: { exitAt: true },
            })
          : this.prisma.visit.findMany({
              where: withBase({
                checkedOutAt: { gte: effectiveStart, lt: effectiveEnd },
              }),
              select: { checkedOutAt: true },
            }),
      ]);

    const checkedInRows = (
      checkedInRowsRaw as Array<{
        checkedInAt?: Date | null;
        entryAt?: Date | null;
      }>
    ).map((row) => ({ checkedInAt: row.entryAt ?? row.checkedInAt ?? null }));
    const checkedOutRows = (
      checkedOutRowsRaw as Array<{
        checkedOutAt?: Date | null;
        exitAt?: Date | null;
      }>
    ).map((row) => ({ checkedOutAt: row.exitAt ?? row.checkedOutAt ?? null }));

    if (range === 'today') {
      const createdByHour = new Map<number, number>();
      const checkedInByHour = new Map<number, number>();
      const checkedOutByHour = new Map<number, number>();
      for (const row of createdRows) {
        const hour = hourInTimeZone(row.createdAt, timeZone);
        createdByHour.set(hour, (createdByHour.get(hour) ?? 0) + 1);
      }
      for (const row of checkedInRows) {
        if (!row.checkedInAt) continue;
        const hour = hourInTimeZone(row.checkedInAt, timeZone);
        checkedInByHour.set(hour, (checkedInByHour.get(hour) ?? 0) + 1);
      }
      for (const row of checkedOutRows) {
        if (!row.checkedOutAt) continue;
        const hour = hourInTimeZone(row.checkedOutAt, timeZone);
        checkedOutByHour.set(hour, (checkedOutByHour.get(hour) ?? 0) + 1);
      }
      return {
        chart: 'activity' as const,
        labels: PEAK_HOUR_SLOTS.map((hour) => formatHourLabel(hour)),
        created: PEAK_HOUR_SLOTS.map((hour) => createdByHour.get(hour) ?? 0),
        checkedIn: PEAK_HOUR_SLOTS.map((hour) => checkedInByHour.get(hour) ?? 0),
        checkedOut: PEAK_HOUR_SLOTS.map((hour) => checkedOutByHour.get(hour) ?? 0),
      };
    }

    const totalDays = Math.max(
      1,
      Math.round((effectiveEnd.getTime() - effectiveStart.getTime()) / DAY_MS),
    );
    const useMonthBuckets = range === 'month' || totalDays > 45;

    if (useMonthBuckets) {
      const monthKeys: string[] = [];
      if (range === 'month') {
        const currentMonthKey = monthKeyInTimeZone(now, timeZone);
        const [year, month] = currentMonthKey.split('-').map(Number);
        for (let offset = 11; offset >= 0; offset -= 1) {
          const d = new Date(Date.UTC(year, month - 1 - offset, 15));
          monthKeys.push(
            `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`,
          );
        }
      } else {
        for (let idx = 0; idx < totalDays; idx += 1) {
          const key = monthKeyInTimeZone(
            new Date(effectiveStart.getTime() + idx * DAY_MS + 12 * 3600 * 1000),
            timeZone,
          );
          if (!monthKeys.includes(key)) monthKeys.push(key);
        }
      }
      const createdByMonth = new Map<string, number>();
      const checkedInByMonth = new Map<string, number>();
      const checkedOutByMonth = new Map<string, number>();
      for (const row of createdRows) {
        const k = monthKeyInTimeZone(row.createdAt, timeZone);
        createdByMonth.set(k, (createdByMonth.get(k) ?? 0) + 1);
      }
      for (const row of checkedInRows) {
        if (!row.checkedInAt) continue;
        const k = monthKeyInTimeZone(row.checkedInAt, timeZone);
        checkedInByMonth.set(k, (checkedInByMonth.get(k) ?? 0) + 1);
      }
      for (const row of checkedOutRows) {
        if (!row.checkedOutAt) continue;
        const k = monthKeyInTimeZone(row.checkedOutAt, timeZone);
        checkedOutByMonth.set(k, (checkedOutByMonth.get(k) ?? 0) + 1);
      }
      return {
        chart: 'activity' as const,
        labels: monthKeys.map((key) => formatMonthLabel(key)),
        created: monthKeys.map((key) => createdByMonth.get(key) ?? 0),
        checkedIn: monthKeys.map((key) => checkedInByMonth.get(key) ?? 0),
        checkedOut: monthKeys.map((key) => checkedOutByMonth.get(key) ?? 0),
      };
    }

    const dayKeys = Array.from({ length: totalDays }, (_, idx) =>
      dateKeyInTimeZone(
        new Date(effectiveStart.getTime() + idx * DAY_MS + 12 * 3600 * 1000),
        timeZone,
      ),
    );
    const dayLabels = Array.from({ length: totalDays }, (_, idx) =>
      weekdayLabel(
        new Date(effectiveStart.getTime() + idx * DAY_MS + 12 * 3600 * 1000),
        timeZone,
      ),
    );
    const createdByDay = new Map<string, number>();
    const checkedInByDay = new Map<string, number>();
    const checkedOutByDay = new Map<string, number>();
    for (const row of createdRows) {
      const k = dateKeyInTimeZone(row.createdAt, timeZone);
      createdByDay.set(k, (createdByDay.get(k) ?? 0) + 1);
    }
    for (const row of checkedInRows) {
      if (!row.checkedInAt) continue;
      const k = dateKeyInTimeZone(row.checkedInAt, timeZone);
      checkedInByDay.set(k, (checkedInByDay.get(k) ?? 0) + 1);
    }
    for (const row of checkedOutRows) {
      if (!row.checkedOutAt) continue;
      const k = dateKeyInTimeZone(row.checkedOutAt, timeZone);
      checkedOutByDay.set(k, (checkedOutByDay.get(k) ?? 0) + 1);
    }
    return {
      chart: 'activity' as const,
      labels: dayLabels,
      created: dayKeys.map((key) => createdByDay.get(key) ?? 0),
      checkedIn: dayKeys.map((key) => checkedInByDay.get(key) ?? 0),
      checkedOut: dayKeys.map((key) => checkedOutByDay.get(key) ?? 0),
    };
  }
}

export type DashboardSummary = Awaited<
  ReturnType<DashboardService['summary']>
>;
