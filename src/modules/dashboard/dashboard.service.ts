import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { VisitAccessService } from '../visits/visit-access.service.js';
import { visitDisplayStatus } from '../visits/visits.service.js';

const TREND_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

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

function dateKeyInTimeZone(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const part = (type: string) =>
    parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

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
    const can = (permission: string) => actor.permissions.includes(permission);

    const baseWhere: Prisma.VisitWhereInput = {
      deletedAt: null,
      AND: [visibility],
    };
    const withBase = (
      ...conditions: Prisma.VisitWhereInput[]
    ): Prisma.VisitWhereInput => ({
      deletedAt: null,
      AND: [visibility, ...conditions],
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
      roleRows,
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
        take: 6,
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
        take: 8,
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
      actor.roles?.length
        ? this.prisma.role.findMany({
            where: {
              organizationId: account.organizationId,
              code: { in: actor.roles },
              deletedAt: null,
            },
            select: { code: true, name: true },
          })
        : Promise.resolve([]),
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

    const roleNameByCode = new Map(
      roleRows.map((role) => [role.code, role.name]),
    );
    const roles = (actor.roles ?? []).map((code) => ({
      code,
      name: roleNameByCode.get(code) ?? code.replace(/_/g, ' '),
    }));
    const primaryRole =
      roles.find((role) => role.code === 'SUPER_ADMIN') ?? roles[0] ?? null;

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

    const resources: Array<{
      key: string;
      label: string;
      value: number;
      icon: string;
      to: string;
    }> = [];
    const [activeUsers, departments, locations, rolesCount] =
      await Promise.all([
        can('user.view')
          ? this.prisma.user.count({
              where: {
                organizationId: account.organizationId,
                status: 'ACTIVE',
                deletedAt: null,
              },
            })
          : Promise.resolve(null),
        can('department.view')
          ? this.prisma.department.count({
              where: {
                organizationId: account.organizationId,
                isActive: true,
                deletedAt: null,
              },
            })
          : Promise.resolve(null),
        can('location.view')
          ? this.prisma.location.count({
              where: {
                organizationId: account.organizationId,
                isActive: true,
                deletedAt: null,
              },
            })
          : Promise.resolve(null),
        can('role.view')
          ? this.prisma.role.count({
              where: {
                organizationId: account.organizationId,
                isActive: true,
                deletedAt: null,
              },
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

    const scopeLabel = isGlobal
      ? 'Organization-wide'
      : duty.isGuard
        ? duty.active
          ? `Active duty · ${duty.active.locationName}`
          : 'Guard dashboard'
        : roles.some((role) => role.code === 'HOD')
          ? 'Your departments and hosted visits'
          : 'Your visits';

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
        scopeLabel,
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
    };
  }
}

export type DashboardSummary = Awaited<
  ReturnType<DashboardService['summary']>
>;
