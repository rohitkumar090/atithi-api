import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { auditRequestMetadata } from '../../common/audit-request-context.js';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import { todayBoundsInTimeZone } from '../../common/timezone-date.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { normalizeEmail } from '../auth/auth.service.js';
import { VisitAccessService } from './visit-access.service.js';
import { VisitNotificationService } from './visit-notification.service.js';
import { VisitPassService } from './visit-pass.service.js';
import { VisitsRealtimeService } from './visits-realtime.service.js';
import type {
  CheckoutDto,
  CheckInDto,
  CreateVisitDto,
  DepartmentAccessGrantDto,
  DepartmentAccessDecisionDto,
  DepartmentEntryDto,
  DepartmentExitDto,
  ExtensionDecisionDto,
  ExtensionGuardDecisionDto,
  ExtensionHostDecisionDto,
  ExtensionRequestDto,
  ConfirmPreVisitDto,
  CreatePreVisitDto,
  CreateShortVisitDto,
  HostSearchQueryDto,
  PublicVisitAccessDto,
  RejectVisitDto,
  ScanPassDto,
  StartMeetingDto,
  UpdateVisitDto,
  VisitListQueryDto,
  VisitOptionsQueryDto,
  UserGateAttendanceQueryDto,
} from './visits.dto.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ACCESS_LINK_TTL_MS = 12 * 60 * 60 * 1000;
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const PHOTO_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** Indian mobile numbers start with 6, 7, 8 or 9 and have 10 digits. */
const MOBILE_PATTERN = /^[6-9]\d{9}$/;

const ID_RULES: Record<string, { pattern: RegExp; message: string }> = {
  AADHAAR: {
    pattern: /^[2-9]\d{11}$/,
    message: 'Aadhaar must be 12 digits and cannot start with 0 or 1',
  },
  PAN: {
    pattern: /^[A-Z]{5}\d{4}[A-Z]$/,
    message:
      'PAN must be 5 letters, 4 digits and 1 letter, for example ABCDE1234F',
  },
  PASSPORT: {
    pattern: /^[A-Z]\d{7}$/,
    message: 'Passport must be 1 letter and 7 digits, for example A1234567',
  },
};

const VEHICLE_ARRIVAL_MODES = new Set(['TWO_WHEELER', 'FOUR_WHEELER']);
const VEHICLE_PATTERN = /^[A-Z0-9-]{5,15}$/;

export interface UploadedVisitorPhoto {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

const VISIT_INCLUDE = {
  host: { select: { id: true, fullName: true, email: true, phone: true } },
  createdBy: { select: { id: true, fullName: true, email: true } },
  approvedBy: { select: { id: true, fullName: true } },
  checkedInBy: { select: { id: true, fullName: true } },
  checkedOutBy: { select: { id: true, fullName: true } },
  department: { select: { id: true, code: true, name: true } },
  destinationLocation: { select: { id: true, code: true, name: true } },
  stayLocation: {
    select: {
      id: true,
      code: true,
      name: true,
      department: { select: { id: true, name: true } },
    },
  },
  mainGateLocation: { select: { id: true, code: true, name: true } },
  exitGateLocation: { select: { id: true, code: true, name: true } },
  pass: { select: { issuedAt: true, revokedAt: true, token: true } },
  departmentAccesses: {
    orderBy: { createdAt: 'asc' },
    include: {
      department: { select: { id: true, name: true } },
      location: { select: { id: true, name: true, code: true } },
      host: { select: { id: true, fullName: true } },
      requestedBy: { select: { id: true, fullName: true } },
      approvedBy: { select: { id: true, fullName: true } },
      approvalContact: { select: { id: true, fullName: true } },
      rejectedBy: { select: { id: true, fullName: true } },
      mainGateApprovedBy: { select: { id: true, fullName: true } },
      meetings: { orderBy: { startedAt: 'desc' } },
      extensions: { orderBy: { createdAt: 'desc' } },
    },
  },
  meetings: { orderBy: { startedAt: 'desc' } },
  extensionRequests: { orderBy: { createdAt: 'desc' } },
} satisfies Prisma.VisitInclude;

type VisitWithRelations = Prisma.VisitGetPayload<{
  include: typeof VISIT_INCLUDE;
}>;

export function departmentEntryDepartureTime(
  requestedAt: Date | undefined,
  accessDepartureAt: Date | null,
  mainGateDepartureAt: Date,
): Date {
  return requestedAt ?? accessDepartureAt ?? mainGateDepartureAt;
}

export function confirmedHostMet(
  hasMeeting: boolean,
  hostMet?: boolean,
): boolean {
  if (hasMeeting) return true;
  if (hostMet === undefined) {
    throw new BadRequestException(
      'Confirm whether the visitor met with the host before checkout',
    );
  }
  return hostMet;
}

export function visitDisplayStatus(
  visit: {
    status: string;
    visitType?: string;
    stayEndAt?: Date | null;
    expectedDepartureAt: Date | null;
    departmentAccesses: Array<{
      status: string;
      expectedDepartureAt: Date | null;
      departmentId?: string;
    }>;
    meetings: Array<{ status: string }>;
  },
  now = new Date(),
  departmentId?: string,
): string {
  const longStayOverdue =
    visit.visitType === 'LONG' &&
    Boolean(visit.stayEndAt && visit.stayEndAt < now);
  if (visit.status !== 'CHECKED_IN') {
    return visit.status === 'APPROVED' && longStayOverdue
      ? 'OVERSTAY'
      : visit.status;
  }
  const inside = visit.departmentAccesses.find(
    (access) => access.status === 'INSIDE',
  );
  if (
    !inside &&
    departmentId &&
    visit.departmentAccesses.some(
      (access) =>
        access.departmentId === departmentId && access.status === 'EXITED',
    )
  ) {
    return 'DEPARTMENT_EXITED';
  }
  if (visit.visitType === 'LONG' && visit.stayEndAt) {
    if (longStayOverdue) return 'OVERSTAY';
  } else {
    const expectedDepartureAt = inside
      ? inside.expectedDepartureAt
      : visit.expectedDepartureAt;
    if (expectedDepartureAt && expectedDepartureAt < now) return 'OVERSTAY';
  }
  if (visit.meetings.some((meeting) => meeting.status === 'IN_PROGRESS')) {
    return 'MEETING_IN_PROGRESS';
  }
  return inside ? 'INSIDE_DEPARTMENT' : 'CHECKED_IN';
}

function normalisePhone(value: string): string {
  return value.replace(/[^\d+]/g, '').replace(/^\+?91/, '');
}

function dateInTimeZone(value: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value);
  const part = (type: string) =>
    parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function normaliseVehicleNumber(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9-]/g, '');
}

export function formatVisitNumber(sequenceValue: bigint): string {
  if (sequenceValue < 1n) {
    throw new RangeError('Visit number sequence must be positive');
  }

  let letterValue = sequenceValue / 1000n + 1n;
  let prefix = '';
  while (letterValue > 0n) {
    const remainder = (letterValue - 1n) % 26n;
    prefix = String.fromCharCode(65 + Number(remainder)) + prefix;
    letterValue = (letterValue - 1n) / 26n;
  }

  const suffix = (sequenceValue % 1000n).toString().padStart(3, '0');
  return `${prefix}-${suffix}`;
}

@Injectable()
export class VisitsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: VisitAccessService,
    private readonly notifications: VisitNotificationService,
    private readonly passes: VisitPassService,
    private readonly realtime: VisitsRealtimeService,
    private readonly config: ConfigService,
  ) {}

  /* ------------------------------------------------------------------ *
   * List / detail
   * ------------------------------------------------------------------ */

  async list(actor: AuthenticatedUser, query: VisitListQueryDto) {
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const page = Math.max(1, Number(query.page) || 1);
    const [visibility, duty] = await Promise.all([
      this.access.visibilityWhere(actor),
      this.access.dutyContext(actor),
    ]);
    const departmentDutyId = this.departmentDutyId(duty);
    let todayStart: Date | undefined;
    let todayEnd: Date | undefined;
    if (query.date === 'today') {
      const org = await this.prisma.organization.findFirst({
        where: { users: { some: { id: actor.id } } },
        select: { timezone: true },
      });
      const bounds = todayBoundsInTimeZone(
        new Date(),
        org?.timezone || 'Asia/Kolkata',
      );
      todayStart = bounds.start;
      todayEnd = bounds.end;
    }

    const where: Prisma.VisitWhereInput = {
      deletedAt: null,
      ...(query.visitId ? { id: query.visitId } : {}),
      ...(query.visitType ? { visitType: query.visitType } : {}),
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(query.preVisit === 'true'
        ? { preVisitInvitation: { isNot: null } }
        : query.preVisit === 'false'
          ? { preVisitInvitation: { is: null } }
          : {}),
      ...(todayStart && todayEnd
        ? { createdAt: { gte: todayStart, lt: todayEnd } }
        : {}),
      AND: [
        visibility,
        ...(query.scope === 'host' ? [{ hostUserId: actor.id }] : []),
      ],
      ...this.statusWhere(query.status, departmentDutyId),
      ...(query.search
        ? {
            OR: [
              {
                visitNumber: {
                  contains: query.search.trim(),
                  mode: Prisma.QueryMode.insensitive,
                },
              },
              {
                visitorName: {
                  contains: query.search.trim(),
                  mode: Prisma.QueryMode.insensitive,
                },
              },
              {
                visitorEmail: {
                  contains: query.search.trim(),
                  mode: Prisma.QueryMode.insensitive,
                },
              },
              {
                visitorPhone: {
                  contains: query.search.trim(),
                  mode: Prisma.QueryMode.insensitive,
                },
              },
            ],
          }
        : {}),
    };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.visit.findMany({
        where,
        include: VISIT_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.visit.count({ where }),
    ]);

    const visitIds = rows.map((visit) => visit.id);
    const mainGateEvents = visitIds.length
      ? await this.prisma.visitActivityLog.findMany({
          where: {
            visitId: { in: visitIds },
            eventType: { in: ['visit.checked_in', 'visit.checked_out'] },
          },
          orderBy: { occurredAt: 'asc' },
          select: {
            visitId: true,
            eventType: true,
            occurredAt: true,
          },
        })
      : [];
    const eventsByVisitId = new Map<
      string,
      Array<{ eventType: string; occurredAt: Date }>
    >();
    for (const event of mainGateEvents) {
      const events = eventsByVisitId.get(event.visitId) ?? [];
      events.push({
        eventType: event.eventType,
        occurredAt: event.occurredAt,
      });
      eventsByVisitId.set(event.visitId, events);
    }
    const items = rows.map((visit) => ({
      ...this.serialise(visit, departmentDutyId),
      mainGateEvents: eventsByVisitId.get(visit.id) ?? [],
    }));

    return {
      items,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async userGateAttendance(
    actor: AuthenticatedUser,
    query: UserGateAttendanceQueryDto,
  ) {
    const account = await this.prisma.user.findFirst({
      where: { id: actor.id, status: 'ACTIVE', deletedAt: null },
      select: { organizationId: true },
    });
    if (!account) throw new NotFoundException('User account not found');

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const search = query.search?.trim() ?? '';
    let attendanceDate: Date | undefined;
    if (query.attendanceDate) {
      attendanceDate = new Date(`${query.attendanceDate}T00:00:00.000Z`);
      if (
        Number.isNaN(attendanceDate.getTime()) ||
        attendanceDate.toISOString().slice(0, 10) !== query.attendanceDate
      ) {
        throw new BadRequestException('Attendance date must be a valid calendar date');
      }
    }

    const where: Prisma.UserGateVisitWhereInput = {
      organizationId: account.organizationId,
      ...(attendanceDate ? { attendanceDate } : {}),
      ...(search
        ? {
            user: {
              is: {
                OR: [
                  {
                    fullName: {
                      contains: search,
                      mode: Prisma.QueryMode.insensitive,
                    },
                  },
                  {
                    email: {
                      contains: search,
                      mode: Prisma.QueryMode.insensitive,
                    },
                  },
                  {
                    phone: {
                      contains: search,
                      mode: Prisma.QueryMode.insensitive,
                    },
                  },
                  {
                    identityCard: {
                      is: {
                        cardNumber: {
                          contains: search,
                          mode: Prisma.QueryMode.insensitive,
                        },
                      },
                    },
                  },
                ],
              },
            },
          }
        : {}),
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.userGateVisit.findMany({
        where,
        include: {
          user: {
            select: {
              id: true,
              fullName: true,
              email: true,
              phone: true,
              profilePhotoPath: true,
              employeeProfile: {
                select: {
                  designation: true,
                  department: { select: { name: true } },
                },
              },
              identityCard: { select: { cardNumber: true } },
            },
          },
          events: {
            orderBy: { occurredAt: 'asc' },
            include: {
              location: { select: { id: true, name: true } },
              guard: { select: { id: true, fullName: true } },
            },
          },
        },
        orderBy: [{ attendanceDate: 'desc' }, { checkedInAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.userGateVisit.count({ where }),
    ]);

    return {
      items: items.map(({ user, ...visit }) => {
        const { profilePhotoPath, ...publicUser } = user;
        return {
          ...visit,
          user: {
            ...publicUser,
            profilePhotoUrl: profilePhotoPath
              ? `/admin/users/${user.id}/attendance-photo`
              : null,
          },
        };
      }),
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async checkoutUserGateAttendance(
    attendanceId: string,
    actor: AuthenticatedUser,
  ) {
    const account = await this.prisma.user.findFirst({
      where: { id: actor.id, status: 'ACTIVE', deletedAt: null },
      select: { organizationId: true },
    });
    if (!account) throw new NotFoundException('User account not found');

    const attendance = await this.prisma.userGateVisit.findFirst({
      where: {
        id: attendanceId,
        organizationId: account.organizationId,
      },
      select: {
        id: true,
        attendanceDate: true,
        status: true,
        events: {
          orderBy: { occurredAt: 'desc' },
          take: 1,
          select: { locationId: true },
        },
        user: { select: { id: true } },
      },
    });
    if (!attendance) throw new NotFoundException('User gate visit not found');
    if (attendance.status !== 'INSIDE') {
      throw new ConflictException('This user has already checked out');
    }

    const operation = await this.access.assertMainGateOperation(
      actor,
      undefined,
      attendance.events[0]?.locationId,
    );
    const checkedOutAt = new Date();
    await this.prisma.$transaction(async (transaction) => {
      const updated = await transaction.userGateVisit.updateMany({
        where: { id: attendance.id, status: 'INSIDE' },
        data: { status: 'COMPLETED', checkedOutAt },
      });
      if (updated.count !== 1) {
        throw new ConflictException(
          'This user’s gate visit changed while checking out. Refresh and try again.',
        );
      }
      await transaction.userGateEvent.create({
        data: {
          userGateVisitId: attendance.id,
          direction: 'OUT',
          occurredAt: checkedOutAt,
          locationId: operation.gate.id,
          guardUserId: actor.id,
          guardDutySessionId: operation.dutySessionId,
        },
      });
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: actor.id,
        action: 'user.gate.out',
        entityType: 'UserGateVisit',
        entityId: attendance.id,
        summary: {
          userId: attendance.user.id,
          gateId: operation.gate.id,
          direction: 'OUT',
          attendanceDate: attendance.attendanceDate.toISOString().slice(0, 10),
        },
        ...auditRequestMetadata(),
      },
    });

    return {
      id: attendance.id,
      status: 'COMPLETED' as const,
      checkedOutAt,
    };
  }

  /** Translates the derived register status into a database filter. */
  private statusWhere(
    status?: string,
    departmentDutyId?: string,
  ): Prisma.VisitWhereInput {
    const now = new Date();
    switch (status) {
      case 'PENDING_APPROVAL':
      case 'REJECTED':
      case 'COMPLETED':
      case 'EXPIRED':
      case 'CANCELLED':
        return { status };
      case 'APPROVED':
        return {
          status,
          NOT: {
            visitType: 'LONG',
            stayEndAt: { lt: now },
          },
        };
      case 'INSIDE_DEPARTMENT':
        return {
          status: 'CHECKED_IN',
          OR: [
            {
              visitType: 'LONG',
              stayEndAt: { gte: now },
              departmentAccesses: { some: { status: 'INSIDE' } },
            },
            {
              visitType: { not: 'LONG' },
              departmentAccesses: {
                some: {
                  status: 'INSIDE',
                  OR: [
                    { expectedDepartureAt: null },
                    { expectedDepartureAt: { gte: now } },
                  ],
                },
              },
            },
          ],
          meetings: { none: { status: 'IN_PROGRESS' } },
        };
      case 'MEETING_IN_PROGRESS':
        return {
          status: 'CHECKED_IN',
          meetings: { some: { status: 'IN_PROGRESS' } },
          OR: [
            {
              visitType: 'LONG',
              stayEndAt: { gte: now },
            },
            {
              visitType: { not: 'LONG' },
              OR: [
                {
                  departmentAccesses: {
                    some: {
                      status: 'INSIDE',
                      OR: [
                        { expectedDepartureAt: null },
                        { expectedDepartureAt: { gte: now } },
                      ],
                    },
                  },
                },
                {
                  departmentAccesses: { none: { status: 'INSIDE' } },
                  expectedDepartureAt: { gte: now },
                },
              ],
            },
          ],
        };
      case 'OVERSTAY':
        if (departmentDutyId) {
          return {
            OR: [
              {
                status: 'CHECKED_IN',
                visitType: 'LONG',
                stayEndAt: { lt: now },
              },
              {
                status: 'CHECKED_IN',
                visitType: { not: 'LONG' },
                departmentAccesses: {
                  some: {
                    departmentId: departmentDutyId,
                    status: 'INSIDE',
                    expectedDepartureAt: { lt: now },
                  },
                },
              },
            ],
          };
        }
        return {
          OR: [
            {
              status: 'CHECKED_IN',
              OR: [
                {
                  visitType: { not: 'LONG' },
                  departmentAccesses: {
                    some: {
                      status: 'INSIDE',
                      expectedDepartureAt: { lt: now },
                    },
                  },
                },
                {
                  departmentAccesses: { none: { status: 'INSIDE' } },
                  OR: [
                    { visitType: 'LONG', stayEndAt: { lt: now } },
                    {
                      visitType: { not: 'LONG' },
                      expectedDepartureAt: { lt: now },
                    },
                  ],
                },
              ],
            },
            { status: 'APPROVED', visitType: 'LONG', stayEndAt: { lt: now } },
          ],
        };
      case 'DEPARTMENT_EXITED':
        return departmentDutyId
          ? {
              status: 'CHECKED_IN',
              AND: [
                {
                  departmentAccesses: {
                    some: {
                      departmentId: departmentDutyId,
                      status: 'EXITED',
                    },
                  },
                },
                { departmentAccesses: { none: { status: 'INSIDE' } } },
              ],
            }
          : { id: { in: [] } };
      case 'CHECKED_IN':
        return {
          status: 'CHECKED_IN',
          departmentAccesses: { none: { status: 'INSIDE' } },
          meetings: { none: { status: 'IN_PROGRESS' } },
          OR: [
            { visitType: 'LONG', stayEndAt: { gte: now } },
            {
              visitType: { not: 'LONG' },
              expectedDepartureAt: { gte: now },
            },
          ],
        };
      default:
        return {};
    }
  }

  async context(actor: AuthenticatedUser) {
    const duty = await this.access.dutyContext(actor);
    const [mainGates, departmentGates, departments] = await Promise.all([
      this.access.gateLocations(actor, 'MAIN_GATE'),
      this.access.gateLocations(actor, 'DEPARTMENT_GATE'),
      this.departments(),
    ]);
    const dutyRequired = duty.isGuard && !duty.active && !duty.isGlobal;
    const operationalContext = duty.isGuard
      ? (duty.active?.locationType ?? null)
      : null;
    return {
      mainGates,
      departmentGates,
      departments,
      isGlobal: duty.isGlobal,
      isGuard: duty.isGuard,
      categories: duty.categories,
      activeDuty: duty.active,
      dutyRequired,
      operationalContext,
    };
  }

  async pendingExtensionRequests(actor: AuthenticatedUser) {
    const canApprove = actor.permissions.includes('visits.extension.approve');
    const canReject = actor.permissions.includes('visits.extension.reject');
    const visibility = await this.access.visibilityWhere(actor);
    const [departmentIds, duty] = await Promise.all([
      this.access.departmentIdsFor(actor),
      this.access.dutyContext(actor),
    ]);
    const isGlobal = this.access.isGlobal(actor);
    const assignedLocationIds = this.access.assignedLocationIds(actor);
    const requests = await this.prisma.visitTimeExtensionRequest.findMany({
      where: {
        visit: { is: { deletedAt: null, AND: [visibility] } },
      },
      include: {
        departmentAccess: {
          select: {
            id: true,
            expectedDepartureAt: true,
            department: { select: { id: true, name: true, headUserId: true } },
          },
        },
        visit: {
          select: {
            id: true,
            visitNumber: true,
            visitorName: true,
            visitorPhotoPath: true,
            expectedDepartureAt: true,
            departmentId: true,
            mainGateLocationId: true,
            host: { select: { id: true, fullName: true } },
            department: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const decisionUserIds = Array.from(
      new Set(
        requests.flatMap((request) =>
          [
            request.departmentDecidedByUserId,
            request.mainGateDecidedByUserId,
          ].filter((userId): userId is string => Boolean(userId)),
        ),
      ),
    );
    const decisionUsers = decisionUserIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: decisionUserIds } },
          select: { id: true, fullName: true },
        })
      : [];
    const decisionUsersById = new Map(
      decisionUsers.map((decisionUser) => [decisionUser.id, decisionUser]),
    );

    return requests.flatMap((request) => {
      const { visitorPhotoPath, ...visit } = request.visit;
      const isDepartmentReviewer =
        isGlobal ||
        departmentIds.includes(request.departmentAccess.department.id);
      const isMainGateReviewer =
        request.requiresMainGateApproval &&
        (isGlobal ||
          (duty.isGuard && duty.active
            ? duty.active.locationType === 'MAIN_GATE' &&
              duty.active.locationId === request.visit.mainGateLocationId &&
              duty.categories.includes('MAIN_GATE')
            : assignedLocationIds.includes(request.visit.mainGateLocationId)));
      const isRequester = request.requestedByUserId === actor.id;
      const isReviewerStage =
        request.workflowStage === 'LEGACY' ||
        request.workflowStage === 'HOD_REVIEW';
      const isRelevantReviewer =
        isReviewerStage &&
        (isDepartmentReviewer ||
          (request.workflowStage === 'LEGACY' && isMainGateReviewer));
      if (!isRequester && !isRelevantReviewer) return [];
      const isPending =
        request.status === 'PENDING_APPROVAL' && isReviewerStage;
      const decisionUserId =
        request.mainGateDecidedByUserId ?? request.departmentDecidedByUserId;
      const decisionUser = decisionUserId
        ? decisionUsersById.get(decisionUserId)
        : undefined;
      const decisionBy = decisionUser
        ? {
            ...decisionUser,
            role: request.mainGateDecidedByUserId
              ? 'Main Gate'
              : request.departmentDecidedByUserId ===
                  request.departmentAccess.department.headUserId
                ? 'Department HOD'
                : 'Department reviewer',
          }
        : null;

      return [
        {
          ...request,
          isRequester,
          canApprove:
            isPending && !isRequester && isRelevantReviewer && canApprove,
          canReject:
            isPending && !isRequester && isRelevantReviewer && canReject,
          decisionBy,
          visit: {
            ...visit,
            hasPhoto: Boolean(visitorPhotoPath),
          },
        },
      ];
    });
  }

  async pendingDepartmentAccessRequests(actor: AuthenticatedUser) {
    const canReview =
      actor.permissions.includes('visits.access.approve') ||
      actor.permissions.includes('visits.view');
    if (!canReview) return [];

    const [departmentIds, duty] = await Promise.all([
      this.access.departmentIdsFor(actor),
      this.access.dutyContext(actor),
    ]);
    const isGlobal = this.access.isGlobal(actor);
    const assignedLocationIds = this.access.assignedLocationIds(actor);
    const mainGateLocationIds =
      duty.isGuard &&
      duty.active?.locationType === 'MAIN_GATE' &&
      duty.categories.includes('MAIN_GATE')
        ? [duty.active.locationId]
        : assignedLocationIds;
    const reviewerScopes: Prisma.VisitDepartmentAccessWhereInput[] = [];
    if (departmentIds.length) {
      reviewerScopes.push({
        departmentId: { in: departmentIds },
        hostUserId: null,
      });
    }
    reviewerScopes.push({ hostUserId: actor.id });
    if (mainGateLocationIds.length) {
      reviewerScopes.push({
        requiresMainGateApproval: true,
        visit: {
          is: { mainGateLocationId: { in: mainGateLocationIds } },
        },
      });
    }
    const requests = await this.prisma.visitDepartmentAccess.findMany({
      where: {
        status: 'PENDING_APPROVAL',
        isOriginal: false,
        visit: { is: { deletedAt: null } },
        ...(isGlobal ? {} : { OR: reviewerScopes }),
      },
      include: {
        department: { select: { id: true, name: true } },
        location: { select: { id: true, name: true, code: true } },
        host: { select: { id: true, fullName: true } },
        requestedBy: { select: { id: true, fullName: true } },
        approvedBy: { select: { id: true, fullName: true } },
        approvalContact: { select: { id: true, fullName: true } },
        visit: {
          select: {
            id: true,
            visitNumber: true,
            visitorName: true,
            expectedDepartureAt: true,
            mainGateLocationId: true,
            host: { select: { id: true, fullName: true } },
            department: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    const requestDepartmentIds = Array.from(
      new Set(
        requests
          .filter((request) => !request.hostUserId)
          .map((request) => request.departmentId),
      ),
    );
    const departmentApproverEntries = await Promise.all(
      requestDepartmentIds.map(async (departmentId) => [
        departmentId,
        await this.access.departmentApproverIds(departmentId),
      ] as const),
    );
    const departmentApprovers = new Map(departmentApproverEntries);

    const visibleRequests: Array<
      (typeof requests)[number] & {
        approvalStage: 'DEPARTMENT' | 'MAIN_GATE';
      }
    > = [];
    for (const request of requests) {
      const departmentStage = !request.approvedByUserId;
      const mainGateStage =
        request.requiresMainGateApproval &&
        Boolean(request.approvedByUserId) &&
        !request.mainGateApprovedByUserId;
      const canReviewDepartment =
        departmentStage &&
        (request.hostUserId
          ? request.hostUserId === actor.id
          : (departmentApprovers.get(request.departmentId)?.includes(actor.id) ??
            false));
      const canReviewMainGate =
        mainGateStage &&
        (isGlobal ||
          mainGateLocationIds.includes(request.visit.mainGateLocationId));

      if (canReviewDepartment) {
        visibleRequests.push({ ...request, approvalStage: 'DEPARTMENT' });
      } else if (canReviewMainGate) {
        visibleRequests.push({ ...request, approvalStage: 'MAIN_GATE' });
      }
    }
    return visibleRequests;
  }

  async hostOptions(query: HostSearchQueryDto) {
    const search = query.search?.trim() ?? '';
    const conditions: Prisma.UserWhereInput[] = [];
    if (search) {
      conditions.push({
        OR: [
          { fullName: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
          { phone: { contains: search, mode: 'insensitive' } },
          {
            employeeProfile: {
              employeeCode: { contains: search, mode: 'insensitive' },
            },
          },
        ],
      });
    }
    if (query.departmentId) {
      conditions.push({
        OR: [
          { employeeProfile: { departmentId: query.departmentId } },
          { headedDepartments: { some: { id: query.departmentId } } },
          {
            inchargeLocations: {
              some: { departmentId: query.departmentId },
            },
          },
          {
            roleAssignments: {
              some: { isActive: true, departmentId: query.departmentId },
            },
          },
        ],
      });
    }
    const hosts = await this.prisma.user.findMany({
      where: {
        status: 'ACTIVE',
        deletedAt: null,
        ...(conditions.length ? { AND: conditions } : {}),
      },
      take: Math.min(50, Math.max(1, Number(query.limit) || 15)),
      orderBy: { fullName: 'asc' },
      select: {
        id: true,
        fullName: true,
        email: true,
        phone: true,
        employeeProfile: {
          select: {
            employeeCode: true,
            designation: true,
            departmentId: true,
            department: { select: { id: true, name: true } },
          },
        },
        inchargeLocations: {
          where: {
            isActive: true,
            deletedAt: null,
            departmentId: { not: null },
            locationType: {
              code: { notIn: ['MAIN_GATE', 'DEPARTMENT_GATE'] },
            },
          },
          select: {
            id: true,
            departmentId: true,
            department: { select: { id: true, name: true } },
          },
        },
        roleAssignments: {
          where: {
            isActive: true,
            role: { isActive: true },
            location: {
              isActive: true,
              deletedAt: null,
              departmentId: { not: null },
              locationType: {
                code: { notIn: ['MAIN_GATE', 'DEPARTMENT_GATE'] },
              },
            },
          },
          select: {
            location: {
              select: {
                id: true,
                departmentId: true,
                department: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
    });
    return hosts.map((host) => {
      const assignedLocations = [
        ...host.inchargeLocations,
        ...host.roleAssignments.flatMap(({ location }) =>
          location ? [location] : [],
        ),
      ];
      const assignedDepartmentIds = new Set(
        assignedLocations
          .map((location) => location.departmentId)
          .filter((id): id is string => Boolean(id)),
      );
      const departmentId =
        host.employeeProfile?.departmentId ??
        (assignedDepartmentIds.size === 1
          ? [...assignedDepartmentIds][0]
          : null);
      const sameDepartmentLocations = assignedLocations.filter(
        (location) => location.departmentId === departmentId,
      );
      const locationIds = new Set(
        sameDepartmentLocations.map((location) => location.id),
      );
      const departmentName =
        host.employeeProfile?.department?.name ??
        sameDepartmentLocations.find((location) => location.department)?.department
          ?.name ??
        null;
      return {
        id: host.id,
        fullName: host.fullName,
        email: host.email,
        phone: host.phone,
        employeeProfile: host.employeeProfile,
        departmentId,
        departmentName,
        defaultLocationId:
          locationIds.size === 1 ? [...locationIds][0] : null,
      };
    });
  }

  async departments() {
    return this.prisma.department.findMany({
      where: { deletedAt: null, isActive: true },
      orderBy: { name: 'asc' },
      select: { id: true, code: true, name: true },
    });
  }

  async locations(query: VisitOptionsQueryDto) {
    return this.prisma.location.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        locationType: query.stayOnly
          ? { code: { in: ['HOSTEL', 'GUEST_HOUSE'] } }
          : { code: { notIn: ['MAIN_GATE', 'DEPARTMENT_GATE'] } },
        ...(query.departmentId ? { departmentId: query.departmentId } : {}),
        ...(query.search
          ? { name: { contains: query.search.trim(), mode: 'insensitive' } }
          : {}),
      },
      orderBy: { name: 'asc' },
      take: 100,
      select: { id: true, code: true, name: true, departmentId: true },
    });
  }

  async detail(id: string, actor: AuthenticatedUser) {
    const visit = await this.findVisibleVisit(id, actor);
    const duty = await this.access.dutyContext(actor);
    return this.serialise(visit, this.departmentDutyId(duty));
  }

  async updateVisit(
    id: string,
    actor: AuthenticatedUser,
    dto: UpdateVisitDto,
  ) {
    const visit = await this.findVisibleVisit(id, actor);
    const data: Prisma.VisitUpdateInput = {};
    const changedFields: string[] = [];

    if (dto.visitorName !== undefined) {
      data.visitorName = dto.visitorName.trim();
      changedFields.push('visitorName');
    }
    if (dto.visitorEmail !== undefined) {
      const email = normalizeEmail(dto.visitorEmail);
      if (!EMAIL_PATTERN.test(email)) {
        throw new BadRequestException('Enter a valid visitor email');
      }
      data.visitorEmail = email;
      changedFields.push('visitorEmail');
    }
    if (dto.visitorPhone !== undefined) {
      const phone = normalisePhone(dto.visitorPhone);
      if (!MOBILE_PATTERN.test(phone)) {
        throw new BadRequestException(
          'Enter a valid 10 digit mobile number that starts with 6, 7, 8 or 9',
        );
      }
      data.visitorPhone = phone;
      changedFields.push('visitorPhone');
    }
    if (dto.purpose !== undefined) {
      data.purpose = dto.purpose.trim();
      changedFields.push('purpose');
    }
    if (dto.expectedDepartureAt !== undefined) {
      if (visit.visitType === 'LONG') {
        throw new BadRequestException(
          'A long visit departure follows its stay end date',
        );
      }
      if (visit.visitType === 'SHORT') {
        throw new BadRequestException(
          'A short visit has a fixed 15-minute departure time',
        );
      }
      const departure = new Date(dto.expectedDepartureAt);
      if (Number.isNaN(departure.getTime())) {
        throw new BadRequestException('Enter a valid expected departure time');
      }
      data.expectedDepartureAt = departure;
      changedFields.push('expectedDepartureAt');
    }
    if (dto.arrivalMode !== undefined) {
      data.arrivalMode = dto.arrivalMode;
      changedFields.push('arrivalMode');
    }

    const nextArrivalMode = dto.arrivalMode ?? visit.arrivalMode;
    const nextArrivalNote =
      dto.arrivalModeNote === undefined
        ? visit.arrivalModeNote
        : dto.arrivalModeNote?.trim() || null;
    if (nextArrivalMode === 'OTHER' && !nextArrivalNote) {
      throw new BadRequestException('Describe the arrival mode');
    }
    if (
      dto.arrivalModeNote !== undefined ||
      dto.arrivalMode !== undefined
    ) {
      data.arrivalModeNote =
        nextArrivalMode === 'OTHER' ? nextArrivalNote : null;
      changedFields.push('arrivalModeNote');
    }

    const nextIdType =
      dto.visitorIdType === undefined
        ? visit.visitorIdType
        : dto.visitorIdType;
    const nextRawIdNumber =
      dto.visitorIdNumber === undefined
        ? visit.visitorIdNumber
        : dto.visitorIdNumber;
    const idNumber = (nextRawIdNumber ?? '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    if (idNumber && !nextIdType) {
      throw new BadRequestException('Select the visitor ID type');
    }
    if (idNumber && nextIdType) {
      const rule = ID_RULES[nextIdType];
      if (!rule.pattern.test(idNumber)) {
        throw new BadRequestException(rule.message);
      }
    }
    if (dto.visitorIdType !== undefined) {
      data.visitorIdType = dto.visitorIdType;
      changedFields.push('visitorIdType');
    }
    if (dto.visitorIdNumber !== undefined) {
      data.visitorIdNumber = idNumber || null;
      changedFields.push('visitorIdNumber');
    }

    const nextVehicleNumber =
      dto.vehicleNumber === undefined
        ? visit.vehicleNumber
        : normaliseVehicleNumber(dto.vehicleNumber ?? '');
    const nextModeNeedsVehicle = Boolean(
      nextArrivalMode && VEHICLE_ARRIVAL_MODES.has(nextArrivalMode),
    );
    if (nextModeNeedsVehicle && !nextVehicleNumber) {
      throw new BadRequestException(
        'Enter the vehicle number for a two or four wheeler arrival',
      );
    }
    if (nextVehicleNumber && !VEHICLE_PATTERN.test(nextVehicleNumber)) {
      throw new BadRequestException('Enter a valid vehicle number');
    }
    if (
      dto.vehicleNumber !== undefined ||
      (dto.arrivalMode !== undefined &&
        !nextModeNeedsVehicle)
    ) {
      data.vehicleNumber = nextModeNeedsVehicle
        ? nextVehicleNumber
        : null;
      changedFields.push('vehicleNumber');
    }

    if (changedFields.length === 0) {
      throw new BadRequestException('Change at least one visit detail');
    }

    const updated = await this.prisma.$transaction(async (transaction) => {
      const record = await transaction.visit.update({
        where: { id },
        data,
        include: VISIT_INCLUDE,
      });
      await transaction.visitActivityLog.create({
        data: {
          visitId: id,
          actorUserId: actor.id,
          eventType: 'visit.updated',
          summary: 'Visitor or visit details updated',
          metadata: { changedFields },
        },
      });
      return record;
    });

    this.realtime.publish([actor.id, visit.hostUserId]);
    await this.audit(actor.id, 'visit.updated', id, { changedFields });
    const duty = await this.access.dutyContext(actor);
    return this.serialise(updated, this.departmentDutyId(duty));
  }

  async updateVisitPhoto(
    id: string,
    actor: AuthenticatedUser,
    photo: UploadedVisitorPhoto | undefined,
    expectedVisitType?: 'SHORT',
  ) {
    if (!photo?.buffer?.length) {
      throw new BadRequestException('Capture a visitor photo before saving');
    }
    const visit = await this.findVisibleVisit(id, actor);
    if (expectedVisitType && visit.visitType !== expectedVisitType) {
      throw new ConflictException(
        'This photo upload is only available for short visits',
      );
    }
    if (
      expectedVisitType === 'SHORT' &&
      visit.createdByUserId !== actor.id
    ) {
      throw new ForbiddenException(
        'You can only capture a photo for a short visit you created',
      );
    }
    const photoPath = await this.savePhoto(id, photo);
    const updated = await this.prisma.$transaction(async (transaction) => {
      const record = await transaction.visit.update({
        where: { id },
        data: { visitorPhotoPath: photoPath },
        include: VISIT_INCLUDE,
      });
      await transaction.visitActivityLog.create({
        data: {
          visitId: id,
          actorUserId: actor.id,
          eventType: 'visit.photo_updated',
          summary: 'Visitor photo replaced',
        },
      });
      return record;
    });
    this.realtime.publish([actor.id, visit.hostUserId]);
    await this.audit(actor.id, 'visit.photo_updated', id, {
      photoReplaced: true,
    });
    const duty = await this.access.dutyContext(actor);
    return this.serialise(updated, this.departmentDutyId(duty));
  }

  async activity(id: string, actor: AuthenticatedUser) {
    await this.findVisibleVisit(id, actor);
    return this.prisma.visitActivityLog.findMany({
      where: { visitId: id },
      orderBy: { occurredAt: 'desc' },
      select: {
        id: true,
        eventType: true,
        summary: true,
        metadata: true,
        occurredAt: true,
        actor: { select: { id: true, fullName: true } },
        location: { select: { id: true, name: true } },
      },
    });
  }

  async photo(
    id: string,
    actor: AuthenticatedUser,
    passToken?: string,
  ) {
    let visitorPhotoPath: string | null;
    if (passToken) {
      const pass = await this.passes.findActiveByToken(passToken);
      const duty = await this.access.dutyContext(actor);
      if (
        !pass ||
        pass.visitId !== id ||
        !duty.isGuard ||
        duty.active?.locationType !== 'DEPARTMENT_GATE'
      ) {
        throw new NotFoundException('The visitor photo is not available');
      }
      const [gate] = await this.access.gateLocations(actor, 'DEPARTMENT_GATE');
      if (!gate || gate.id !== duty.active.locationId) {
        throw new NotFoundException('The visitor photo is not available');
      }
      const gateOrganization = await this.prisma.location.findFirst({
        where: { id: gate.id, deletedAt: null, isActive: true },
        select: { organizationId: true },
      });
      if (
        !gateOrganization ||
        gateOrganization.organizationId !== pass.visit.organizationId
      ) {
        throw new NotFoundException('The visitor photo is not available');
      }
      const visit = await this.prisma.visit.findFirst({
        where: {
          id,
          organizationId: gateOrganization.organizationId,
          deletedAt: null,
        },
        select: { visitorPhotoPath: true },
      });
      visitorPhotoPath = visit?.visitorPhotoPath ?? null;
    } else {
      const visit = await this.findVisibleVisit(id, actor);
      visitorPhotoPath = visit.visitorPhotoPath;
    }
    if (!visitorPhotoPath) {
      throw new NotFoundException('This visit has no visitor photo');
    }
    const absolute = join(process.cwd(), 'storage', visitorPhotoPath);
    const buffer = await readFile(absolute).catch(() => null);
    if (!buffer) throw new NotFoundException('The visitor photo is missing');
    const extension = visitorPhotoPath.split('.').pop() ?? 'jpg';
    return {
      buffer,
      contentType:
        extension === 'png'
          ? 'image/png'
          : extension === 'webp'
            ? 'image/webp'
            : 'image/jpeg',
    };
  }

  async preVisitHosts(
    actor: AuthenticatedUser,
    query: HostSearchQueryDto,
  ) {
    if (!this.access.isGlobal(actor)) {
      throw new ForbiddenException(
        'Only a Super Admin can select another host',
      );
    }
    const account = await this.prisma.user.findFirst({
      where: { id: actor.id, status: 'ACTIVE', deletedAt: null },
      select: { organizationId: true },
    });
    if (!account) throw new NotFoundException('User account not found');
    const search = query.search?.trim() ?? '';
    return this.prisma.user.findMany({
      where: {
        organizationId: account.organizationId,
        status: 'ACTIVE',
        deletedAt: null,
        ...(search
          ? {
              OR: [
                { fullName: { contains: search, mode: 'insensitive' } },
                { email: { contains: search, mode: 'insensitive' } },
                { phone: { contains: search, mode: 'insensitive' } },
                {
                  employeeProfile: {
                    employeeCode: { contains: search, mode: 'insensitive' },
                  },
                },
              ],
            }
          : {}),
      },
      take: Math.min(50, Math.max(1, Number(query.limit) || 50)),
      orderBy: { fullName: 'asc' },
      select: {
        id: true,
        fullName: true,
        email: true,
        phone: true,
        employeeProfile: {
          select: {
            employeeCode: true,
            designation: true,
            departmentId: true,
            department: { select: { id: true, name: true } },
          },
        },
      },
    });
  }

  async preVisitOptions(
    actor: AuthenticatedUser,
    selectedHostUserId?: string,
  ) {
    const isGlobal = this.access.isGlobal(actor);
    if (
      !actor.permissions.includes('visits.previsit.create') &&
      !isGlobal
    ) {
      throw new ForbiddenException(
        'You do not have permission to create pre-visit invitations',
      );
    }
    if (selectedHostUserId && !isGlobal) {
      throw new ForbiddenException(
        'Only a Super Admin can select another host',
      );
    }
    const actorAccount = await this.prisma.user.findFirst({
      where: { id: actor.id, status: 'ACTIVE', deletedAt: null },
      select: { organizationId: true },
    });
    if (!actorAccount) throw new NotFoundException('User account not found');
    const hostUserId = selectedHostUserId ?? actor.id;
    const host = await this.prisma.user.findFirst({
      where: {
        id: hostUserId,
        organizationId: actorAccount.organizationId,
        status: 'ACTIVE',
        deletedAt: null,
      },
      select: {
        id: true,
        organizationId: true,
        fullName: true,
        email: true,
        employeeProfile: { select: { departmentId: true } },
      },
    });
    if (!host) throw new NotFoundException('Host account not found');

    let departmentIds = host.employeeProfile?.departmentId
      ? [host.employeeProfile.departmentId]
      : host.id === actor.id
        ? this.access.explicitDepartmentIds(actor)
        : [];
    if (!departmentIds.length) {
      const [headedDepartments, hostLocations, roleAssignments] =
        await Promise.all([
          this.prisma.department.findMany({
            where: {
              organizationId: host.organizationId,
              headUserId: host.id,
              isActive: true,
              deletedAt: null,
            },
            select: { id: true },
          }),
          this.prisma.location.findMany({
            where: {
              organizationId: host.organizationId,
              incharges: { some: { id: host.id } },
              departmentId: { not: null },
              isActive: true,
              deletedAt: null,
            },
            select: { departmentId: true },
          }),
          this.prisma.userRoleAssignment.findMany({
            where: {
              userId: host.id,
              isActive: true,
              role: { isActive: true },
              OR: [
                { departmentId: { not: null } },
                { location: { departmentId: { not: null } } },
              ],
            },
            select: {
              departmentId: true,
              location: { select: { departmentId: true } },
            },
          }),
        ]);
      departmentIds = Array.from(
        new Set([
          ...headedDepartments.map((department) => department.id),
          ...hostLocations
            .map((location) => location.departmentId)
            .filter((id): id is string => Boolean(id)),
          ...roleAssignments.flatMap((assignment) => [
            ...(assignment.departmentId ? [assignment.departmentId] : []),
            ...(assignment.location?.departmentId
              ? [assignment.location.departmentId]
              : []),
          ]),
        ]),
      );
    }
    if (departmentIds.length !== 1) {
      throw new ConflictException(
        'The selected host must have one primary department to create a pre-visit',
      );
    }
    const department = await this.prisma.department.findFirst({
      where: {
        id: departmentIds[0],
        organizationId: host.organizationId,
        isActive: true,
        deletedAt: null,
      },
      select: { id: true, name: true },
    });
    if (!department) {
      throw new ConflictException(
        'Your primary department is not active. Contact an administrator.',
      );
    }

    const [destinations, mainGates] = await Promise.all([
      this.prisma.location.findMany({
        where: {
          organizationId: host.organizationId,
          departmentId: department.id,
          isActive: true,
          deletedAt: null,
          locationType: {
            code: { notIn: ['MAIN_GATE', 'DEPARTMENT_GATE'] },
          },
        },
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          incharges: { where: { id: host.id }, select: { id: true } },
        },
      }),
      this.prisma.location.findMany({
        where: {
          organizationId: host.organizationId,
          isActive: true,
          deletedAt: null,
          locationType: { code: 'MAIN_GATE' },
        },
        orderBy: { name: 'asc' },
        select: { id: true },
      }),
    ]);
    if (!destinations.length) {
      throw new ConflictException(
        'No active destination locations are configured for your department',
      );
    }
    if (!mainGates.length) {
      throw new ConflictException(
        'No active main gate is configured for this organization',
      );
    }
    const hostLocationIds = new Set(
      host.id === actor.id
        ? this.access.assignedLocationIds(actor)
        : (
            await this.prisma.userRoleAssignment.findMany({
                where: {
                  userId: host.id,
                  isActive: true,
                  role: { isActive: true },
                  locationId: { not: null },
                },
                select: { locationId: true },
              })
            )
              .map((assignment) => assignment.locationId)
              .filter((id): id is string => Boolean(id)),
    );
    const hostDestinations = destinations.filter(
      (location) =>
        location.incharges.length > 0 || hostLocationIds.has(location.id),
    );
    const destination =
      hostDestinations.length === 1
        ? hostDestinations[0]
        : destinations.length === 1
          ? destinations[0]
          : null;
    if (!destination) {
      throw new ConflictException(
        'A unique destination could not be determined for the selected host. Assign a destination to the host or department.',
      );
    }
    return {
      host: { id: host.id, fullName: host.fullName, email: host.email },
      department,
      destination,
      mainGateLocationId: mainGates[0].id,
    };
  }

  async createPreVisit(dto: CreatePreVisitDto, actor: AuthenticatedUser) {
    const options = await this.preVisitOptions(actor, dto.hostUserId);
    const hostAccount = await this.prisma.user.findFirstOrThrow({
      where: { id: options.host.id, status: 'ACTIVE', deletedAt: null },
      select: {
        organizationId: true,
        organization: { select: { timezone: true } },
      },
    });
    const visitorName = dto.visitorName.trim();
    const visitorEmail = normalizeEmail(dto.visitorEmail);
    if (!EMAIL_PATTERN.test(visitorEmail)) {
      throw new BadRequestException('Enter a valid visitor email');
    }
    const expectedArrivalAt = new Date(dto.expectedArrivalAt);
    if (
      Number.isNaN(expectedArrivalAt.getTime()) ||
      expectedArrivalAt <= new Date()
    ) {
      throw new BadRequestException('Expected arrival must be in the future');
    }

    const token = randomBytes(32).toString('base64url');
    const invitation = await this.prisma.preVisitInvitation.create({
      data: {
        organizationId: hostAccount.organizationId,
        hostUserId: options.host.id,
        departmentId: options.department.id,
        mainGateLocationId: options.mainGateLocationId,
        destinationLocationId: options.destination.id,
        visitorName,
        visitorEmail,
        expectedArrivalAt,
        tokenHash: this.hash(token),
        expiresAt: expectedArrivalAt,
      },
    });
    const confirmUrl = this.publicUrl(`/pre-visit/${token}`);
    this.notifications.sendEmailInBackground(
      visitorEmail,
      'Confirm your scheduled visit',
      `${options.host.fullName} invited you to visit ${options.department.name} at ${options.destination.name}. Expected arrival: ${this.formatOrganizationDateTime(expectedArrivalAt, hostAccount.organization.timezone)}. Present your pass at any main gate after confirming your details:\n${confirmUrl}`,
    );
    return {
      success: true,
      invitationId: invitation.id,
      message: 'Pre-visit invitation sent to the visitor.',
    };
  }

  private publicUrl(path: string): string {
    const frontendUrl = this.config.get<string>('FRONTEND_URL')?.trim();
    return frontendUrl ? new URL(path, frontendUrl).toString() : path;
  }

  private formatOrganizationDateTime(date: Date, timeZone: string): string {
    return new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone,
    }).format(date);
  }

  private async findPendingPreVisit(token: string) {
    const invitation = await this.prisma.preVisitInvitation.findUnique({
      where: { tokenHash: this.hash(token) },
      include: {
        host: { select: { id: true, fullName: true } },
        department: { select: { id: true, name: true } },
        mainGateLocation: { select: { id: true, name: true } },
        destinationLocation: { select: { id: true, name: true } },
        organization: { select: { timezone: true } },
      },
    });
    if (
      !invitation ||
      invitation.status !== 'PENDING_CONFIRMATION' ||
      invitation.expiresAt <= new Date()
    ) {
      throw new NotFoundException(
        'This pre-visit invitation is invalid or has expired',
      );
    }
    return invitation;
  }

  async publicPreVisitInfo(token: string) {
    const invitation = await this.prisma.preVisitInvitation.findUnique({
      where: { tokenHash: this.hash(token) },
      include: {
        host: { select: { id: true, fullName: true } },
        department: { select: { id: true, name: true } },
        destinationLocation: { select: { id: true, name: true } },
        visit: {
          select: {
            deletedAt: true,
            status: true,
            pass: { select: { token: true, revokedAt: true } },
          },
        },
      },
    });
    if (!invitation) {
      throw new NotFoundException(
        'This pre-visit invitation is invalid or has expired',
      );
    }
    if (invitation.status === 'CONFIRMED') {
      const pass = invitation.visit?.pass;
      if (
        !pass ||
        pass.revokedAt ||
        invitation.visit?.deletedAt ||
        !['APPROVED', 'CHECKED_IN', 'COMPLETED'].includes(
          invitation.visit?.status ?? '',
        )
      ) {
        throw new NotFoundException('This visitor pass is no longer available');
      }
      return { status: 'CONFIRMED' as const, passToken: pass.token };
    }
    if (
      invitation.status !== 'PENDING_CONFIRMATION' ||
      invitation.expiresAt <= new Date()
    ) {
      throw new NotFoundException(
        'This pre-visit invitation is invalid or has expired',
      );
    }
    return {
      status: 'PENDING' as const,
      visitorName: invitation.visitorName,
      visitorEmail: invitation.visitorEmail,
      hostName: invitation.host.fullName,
      department: invitation.department.name,
      destination: invitation.destinationLocation.name,
      expectedArrivalAt: invitation.expectedArrivalAt,
    };
  }

  async confirmPreVisit(token: string, dto: ConfirmPreVisitDto) {
    const invitation = await this.findPendingPreVisit(token);
    const visitorPhone = normalisePhone(dto.visitorPhone);
    if (!MOBILE_PATTERN.test(visitorPhone)) {
      throw new BadRequestException(
        'Enter a valid 10 digit mobile number that starts with 6, 7, 8 or 9',
      );
    }
    const idNumber = (dto.visitorIdNumber ?? '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    if (Boolean(idNumber) !== Boolean(dto.visitorIdType)) {
      throw new BadRequestException(
        'Enter both the visitor ID type and ID number, or leave both blank',
      );
    }
    if (dto.visitorIdType && idNumber) {
      const rule = ID_RULES[dto.visitorIdType];
      if (!rule.pattern.test(idNumber)) {
        throw new BadRequestException(rule.message);
      }
    }
    const purpose = dto.purpose.trim();
    if (purpose.length < 3) {
      throw new BadRequestException('Describe the visit purpose');
    }

    const now = new Date();
    const { visit, pass } = await this.prisma.$transaction(async (transaction) => {
      const claimed = await transaction.preVisitInvitation.updateMany({
        where: {
          id: invitation.id,
          status: 'PENDING_CONFIRMATION',
          expiresAt: { gt: now },
        },
        data: { status: 'CONFIRMED', confirmedAt: now },
      });
      if (claimed.count !== 1) {
        throw new ConflictException(
          'This pre-visit invitation has already been confirmed or expired',
        );
      }

      const [{ value: visitNumberSequence }] = await transaction.$queryRaw<
        Array<{ value: bigint }>
      >`SELECT nextval('visit_number_sequence') AS value`;
      const createdVisit = await transaction.visit.create({
        data: {
          visitNumber: formatVisitNumber(visitNumberSequence),
          organizationId: invitation.organizationId,
          createdByUserId: invitation.hostUserId,
          mainGateLocationId: invitation.mainGateLocationId,
          hostUserId: invitation.hostUserId,
          departmentId: invitation.departmentId,
          destinationLocationId: invitation.destinationLocationId,
          visitorName: invitation.visitorName,
          visitorEmail: invitation.visitorEmail,
          visitorPhone,
          visitorIdType: dto.visitorIdType ?? null,
          visitorIdNumber: idNumber || null,
          purpose,
          belongingsCount: 0,
          arrivalMode: null,
          expectedArrivalAt: invitation.expectedArrivalAt,
          expectedDepartureAt: null,
          status: 'APPROVED',
          approvedByUserId: invitation.hostUserId,
          approvedAt: now,
        },
      });
      const departmentGate = await transaction.location.findFirst({
        where: {
          departmentId: invitation.departmentId,
          isActive: true,
          deletedAt: null,
          locationType: { code: 'DEPARTMENT_GATE' },
        },
        orderBy: { name: 'asc' },
        select: { id: true },
      });
      await transaction.visitDepartmentAccess.create({
        data: {
          visitId: createdVisit.id,
          departmentId: invitation.departmentId,
          locationId: departmentGate?.id ?? invitation.destinationLocationId,
          status: 'APPROVED',
          isOriginal: true,
          hostUserId: invitation.hostUserId,
          purpose,
          requestedByUserId: invitation.hostUserId,
          approvedByUserId: invitation.hostUserId,
          approvedAt: now,
        },
      });
      await transaction.visitActivityLog.create({
        data: {
          visitId: createdVisit.id,
          eventType: 'visit.previsit.confirmed',
          summary: 'Visitor confirmed the scheduled pre-visit',
          metadata: { preVisitInvitationId: invitation.id },
        },
      });
      const pass = await this.passes.issueInTransaction(
        transaction,
        createdVisit.id,
        null,
      );
      await transaction.preVisitInvitation.update({
        where: { id: invitation.id },
        data: { visitId: createdVisit.id },
      });
      return { visit: createdVisit, pass };
    });

    const passUrl = this.publicUrl(`/visitor-pass/${pass.token}`);
    this.notifications.sendEmailInBackground(
      invitation.visitorEmail,
      'Your Atithi visitor pass',
      `Visit ID: ${visit.visitNumber}\nScheduled arrival: ${this.formatOrganizationDateTime(invitation.expectedArrivalAt, invitation.organization.timezone)}\nDestination: ${invitation.destinationLocation.name}, ${invitation.department.name}\nShow your QR pass at any main gate:\n${passUrl}`,
    );
    const mainGateLocations = await this.prisma.location.findMany({
      where: {
        organizationId: invitation.organizationId,
        isActive: true,
        deletedAt: null,
        locationType: { code: 'MAIN_GATE' },
      },
      select: { id: true },
    });
    const gateGuards = Array.from(
      new Set(
        (
          await Promise.all(
            mainGateLocations.map((gate) =>
              this.access.usersAssignedToLocation(gate.id),
            ),
          )
        ).flat(),
      ),
    );
    await this.notifications.notify(gateGuards, {
      category: 'visit.approved',
      title: 'Pre-visit confirmed',
      message: `${invitation.visitorName} confirmed ${visit.visitNumber} for ${this.formatOrganizationDateTime(invitation.expectedArrivalAt, invitation.organization.timezone)}.`,
      visitId: visit.id,
    });
    await this.notifications.notify([invitation.hostUserId], {
      category: 'visit.previsit.confirmed',
      title: 'Visitor confirmed the pre-visit',
      message: `${invitation.visitorName} confirmed visit ${visit.visitNumber}.`,
      visitId: visit.id,
    });
    this.realtime.publish([invitation.hostUserId, ...gateGuards]);
    return {
      success: true,
      visitNumber: visit.visitNumber,
      passToken: pass.token,
      passUrl,
    };
  }

  async publicVisitorPass(token: string) {
    const pass = await this.passes.findActiveByToken(token);
    if (
      !pass ||
      pass.visit.deletedAt ||
      !['APPROVED', 'CHECKED_IN', 'COMPLETED'].includes(pass.visit.status) ||
      (pass.visit.status === 'APPROVED' &&
        !pass.visit.expectedArrivalAt &&
        pass.visit.expectedDepartureAt &&
        pass.visit.expectedDepartureAt <= new Date())
    ) {
      throw new NotFoundException('This visitor pass is invalid or expired');
    }
    const qr = await this.passes.qrSvg(pass.visitId);
    return {
      visitNumber: pass.visit.visitNumber,
      visitorName: pass.visit.visitorName,
      hostName: pass.visit.host.fullName,
      department: pass.visit.department.name,
      destination: pass.visit.destinationLocation.name,
      mainGate: pass.visit.expectedArrivalAt
        ? null
        : pass.visit.mainGateLocation.name,
      expectedArrivalAt: pass.visit.expectedArrivalAt,
      expectedDepartureAt: pass.visit.expectedDepartureAt,
      status: pass.visit.status,
      qrSvg: qr.qrSvg,
    };
  }

  /* ------------------------------------------------------------------ *
   * Walk-in request
   * ------------------------------------------------------------------ */

  async create(dto: CreateVisitDto, actor: AuthenticatedUser) {
    const email = normalizeEmail(dto.visitorEmail);
    const phone = normalisePhone(dto.visitorPhone);
    if (!EMAIL_PATTERN.test(email)) {
      throw new BadRequestException('Enter a valid visitor email');
    }
    if (!MOBILE_PATTERN.test(phone)) {
      throw new BadRequestException(
        'Enter a valid 10 digit mobile number that starts with 6, 7, 8 or 9',
      );
    }
    if (dto.arrivalMode === 'OTHER' && !dto.arrivalModeNote?.trim()) {
      throw new BadRequestException('Describe the arrival mode');
    }

    const idNumber = (dto.visitorIdNumber ?? '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    if (idNumber && !dto.visitorIdType) {
      throw new BadRequestException('Select the visitor ID type');
    }
    if (dto.visitorIdType && idNumber) {
      const rule = ID_RULES[dto.visitorIdType];
      if (!rule.pattern.test(idNumber)) {
        throw new BadRequestException(rule.message);
      }
    }

    const needsVehicle = VEHICLE_ARRIVAL_MODES.has(dto.arrivalMode);
    const vehicleNumber = needsVehicle
      ? normaliseVehicleNumber(dto.vehicleNumber ?? '')
      : '';
    if (needsVehicle && !vehicleNumber) {
      throw new BadRequestException(
        'Enter the vehicle number for a two or four wheeler arrival',
      );
    }
    if (vehicleNumber && !VEHICLE_PATTERN.test(vehicleNumber)) {
      throw new BadRequestException('Enter a valid vehicle number');
    }

    const organization = await this.prisma.organization.findFirstOrThrow({
      orderBy: { createdAt: 'asc' },
    });
    const host = await this.prisma.user.findFirst({
      where: {
        id: dto.hostUserId,
        organizationId: organization.id,
        status: 'ACTIVE',
        deletedAt: null,
      },
      include: { employeeProfile: { select: { departmentId: true } } },
    });
    if (!host) {
      throw new NotFoundException('The selected host is not an active user');
    }

    const departmentId =
      host.employeeProfile?.departmentId ?? dto.departmentId ?? null;
    if (!departmentId) {
      throw new ConflictException(
        'This host has no department. Select the visit department.',
      );
    }
    const department = await this.prisma.department.findFirst({
      where: {
        id: departmentId,
        organizationId: organization.id,
        isActive: true,
        deletedAt: null,
      },
      select: { id: true, name: true, headUserId: true },
    });
    if (!department) {
      throw new NotFoundException('The visit department is not active');
    }

    const destination = await this.prisma.location.findFirst({
      where: {
        id: dto.destinationLocationId,
        organizationId: organization.id,
        isActive: true,
        deletedAt: null,
      },
      select: { id: true, departmentId: true, name: true },
    });
    if (!destination) {
      throw new NotFoundException('The destination location is not active');
    }
    if (
      destination.departmentId &&
      destination.departmentId !== department.id
    ) {
      throw new ConflictException(
        'The destination location does not belong to the host department',
      );
    }

    const visitType = dto.visitType ?? 'ORDINARY';
    let stayStartAt: Date | null = null;
    let stayEndAt: Date | null = null;
    let expectedDepartureAt: Date;
    if (visitType === 'LONG') {
      stayStartAt = dto.stayStartAt ? new Date(dto.stayStartAt) : null;
      stayEndAt = dto.stayEndAt ? new Date(dto.stayEndAt) : null;
      if (
        !stayStartAt ||
        !stayEndAt ||
        Number.isNaN(stayStartAt.getTime()) ||
        Number.isNaN(stayEndAt.getTime())
      ) {
        throw new BadRequestException(
          'Select a valid start and end date for the long visit',
        );
      }
      if (stayEndAt <= stayStartAt) {
        throw new BadRequestException(
          'The long visit end date must be on or after its start date',
        );
      }
      if (stayEndAt <= new Date()) {
        throw new BadRequestException(
          'The long visit end date must be in the future',
        );
      }
      expectedDepartureAt = stayEndAt;
    } else {
      if (dto.stayStartAt || dto.stayEndAt || dto.stayLocationId) {
        throw new BadRequestException(
          'Stay dates and location are only available for long visits',
        );
      }
      expectedDepartureAt = dto.expectedDepartureAt
        ? new Date(dto.expectedDepartureAt)
        : new Date(Number.NaN);
      if (Number.isNaN(expectedDepartureAt.getTime())) {
        throw new BadRequestException('Enter a valid expected departure time');
      }
      if (expectedDepartureAt <= new Date()) {
        throw new BadRequestException(
          'The expected departure time must be in the future',
        );
      }
    }

    const stayLocation = dto.stayLocationId
      ? await this.prisma.location.findFirst({
          where: {
            id: dto.stayLocationId,
            organizationId: organization.id,
            isActive: true,
            deletedAt: null,
            locationType: { code: { in: ['HOSTEL', 'GUEST_HOUSE'] } },
          },
          select: { id: true, name: true, departmentId: true },
        })
      : null;
    if (dto.stayLocationId && !stayLocation) {
      throw new NotFoundException(
        'The selected stay location is not active or configured for stays',
      );
    }
    let stayDepartmentGateId: string | null = null;
    if (
      stayLocation?.departmentId &&
      stayLocation.departmentId !== department.id
    ) {
      const stayDepartment = await this.prisma.department.findFirst({
        where: {
          id: stayLocation.departmentId,
          organizationId: organization.id,
          isActive: true,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (!stayDepartment) {
        throw new NotFoundException('The stay location department is not active');
      }
      const stayDepartmentGate = await this.prisma.location.findFirst({
        where: {
          organizationId: organization.id,
          departmentId: stayDepartment.id,
          isActive: true,
          deletedAt: null,
          locationType: { code: 'DEPARTMENT_GATE' },
        },
        orderBy: { name: 'asc' },
        select: { id: true },
      });
      stayDepartmentGateId = stayDepartmentGate?.id ?? null;
    }

    const mainGate = await this.resolveMainGate(actor, dto.mainGateLocationId);
    const duty = await this.access.dutyContext(actor);
    const dutySessionId = duty.active?.sessionId ?? null;
    const dutyLocationId = duty.active?.locationId ?? null;

    const departmentGate = await this.prisma.location.findFirst({
      where: {
        departmentId: department.id,
        isActive: true,
        deletedAt: null,
        locationType: { code: 'DEPARTMENT_GATE' },
      },
      orderBy: { name: 'asc' },
      select: { id: true },
    });

    const visit = await this.prisma.$transaction(async (transaction) => {
      const [{ value: visitNumberSequence }] = await transaction.$queryRaw<
        Array<{ value: bigint }>
      >`SELECT nextval('visit_number_sequence') AS value`;
      const created = await transaction.visit.create({
        data: {
          visitNumber: formatVisitNumber(visitNumberSequence),
          organizationId: organization.id,
          createdByUserId: actor.id,
          mainGateLocationId: mainGate.id,
          hostUserId: host.id,
          departmentId: department.id,
          destinationLocationId: destination.id,
          visitorName: dto.visitorName.trim(),
          visitorEmail: email,
          visitorPhone: phone,
          visitorIdType: dto.visitorIdType ?? null,
          visitorIdNumber: idNumber || null,
          purpose: dto.purpose.trim(),
          visitType,
          stayStartAt,
          stayEndAt,
          stayLocationId: stayLocation?.id ?? null,
          belongingsCount: dto.belongingsCount ?? 0,
          arrivalMode: dto.arrivalMode,
          arrivalModeNote: dto.arrivalModeNote?.trim() || null,
          vehicleNumber: vehicleNumber || null,
          expectedDepartureAt,
          status: 'PENDING_APPROVAL',
        },
      });
      await transaction.visitDepartmentAccess.create({
        data: {
          visitId: created.id,
          departmentId: department.id,
          locationId: departmentGate?.id ?? destination.id,
          status: 'APPROVED',
          isOriginal: true,
          hostUserId: host.id,
          purpose: dto.purpose.trim(),
          requestedByUserId: actor.id,
          approvedByUserId: host.id,
          approvedAt: new Date(),
          ...(visitType === 'LONG' ? { expectedDepartureAt } : {}),
        },
      });
      if (
        stayLocation?.departmentId &&
        stayLocation.departmentId !== department.id
      ) {
        await transaction.visitDepartmentAccess.create({
          data: {
            visitId: created.id,
            departmentId: stayLocation.departmentId,
            locationId: stayDepartmentGateId ?? stayLocation.id,
            status: 'APPROVED',
            isOriginal: false,
            hostUserId: host.id,
            purpose: dto.purpose.trim(),
            requestedByUserId: actor.id,
            approvedByUserId: host.id,
            approvedAt: new Date(),
            expectedDepartureAt: stayEndAt,
          },
        });
      }
      await transaction.visitActivityLog.create({
        data: {
          visitId: created.id,
          actorUserId: actor.id,
          guardDutySessionId: dutySessionId,
          locationId: dutyLocationId ?? mainGate.id,
          eventType: 'visit.requested',
          summary: `Walk-in request created at ${mainGate.name}`,
          metadata: {
            mainGateLocationId: mainGate.id,
            visitType,
            ...(stayStartAt ? { stayStartAt: stayStartAt.toISOString() } : {}),
            ...(stayEndAt ? { stayEndAt: stayEndAt.toISOString() } : {}),
            ...(stayLocation
              ? {
                  stayLocationId: stayLocation.id,
                  stayDepartmentId: stayLocation.departmentId,
                }
              : {}),
          },
        },
      });
      return created;
    });

    this.realtime.publish([actor.id, host.id]);
    this.notifications.notifyInBackground([host.id], {
      category: 'visit.request',
      title: 'New visitor request',
      message: `${visit.visitorName} is waiting at ${mainGate.name} for your approval.`,
      visitId: visit.id,
    });
    this.notifications.sendEmailInBackground(
      host.email,
      'New visitor request in Atithi',
      `${visit.visitorName} (${visit.visitorPhone}) is waiting at ${mainGate.name} for your approval. Visit ID ${visit.visitNumber}.`,
    );

    return { id: visit.id, visitNumber: visit.visitNumber };
  }

  async createShortVisit(dto: CreateShortVisitDto, actor: AuthenticatedUser) {
    const visitorPhone = normalisePhone(dto.visitorPhone);
    const recipientPhone = normalisePhone(
      dto.deliveryFor === 'STUDENT' ? dto.studentPhone ?? '' : dto.visitorPhone,
    );
    if (!MOBILE_PATTERN.test(visitorPhone)) {
      throw new BadRequestException(
        'Enter a valid 10 digit visitor mobile number that starts with 6, 7, 8 or 9',
      );
    }
    if (dto.deliveryFor === 'STUDENT' && !MOBILE_PATTERN.test(recipientPhone)) {
      throw new BadRequestException(
        'Enter a valid 10 digit student mobile number that starts with 6, 7, 8 or 9',
      );
    }
    if (dto.arrivalMode === 'OTHER' && !dto.arrivalModeNote?.trim()) {
      throw new BadRequestException('Describe the arrival mode');
    }
    if (
      dto.approvalMedium === 'OTHER' &&
      !dto.approvalNote?.trim()
    ) {
      throw new BadRequestException('Describe the approval method');
    }

    const needsVehicle = VEHICLE_ARRIVAL_MODES.has(dto.arrivalMode);
    const vehicleNumber = needsVehicle
      ? normaliseVehicleNumber(dto.vehicleNumber ?? '')
      : '';
    if (needsVehicle && !vehicleNumber) {
      throw new BadRequestException(
        'Enter the vehicle number for a two or four wheeler arrival',
      );
    }
    if (vehicleNumber && !VEHICLE_PATTERN.test(vehicleNumber)) {
      throw new BadRequestException('Enter a valid vehicle number');
    }

    const organization = await this.prisma.organization.findFirstOrThrow({
      orderBy: { createdAt: 'asc' },
    });
    const department = await this.prisma.department.findFirst({
      where: {
        id: dto.departmentId,
        organizationId: organization.id,
        isActive: true,
        deletedAt: null,
      },
      select: { id: true, name: true, headUserId: true },
    });
    if (!department) {
      throw new NotFoundException('The visit department is not active');
    }

    const host =
      dto.deliveryFor === 'FACULTY_STAFF'
        ? await this.prisma.user.findFirst({
            where: {
              id: dto.hostUserId,
              organizationId: organization.id,
              status: 'ACTIVE',
              deletedAt: null,
              OR: [
                { employeeProfile: { departmentId: department.id } },
                { headedDepartments: { some: { id: department.id } } },
                { inchargeLocations: { some: { departmentId: department.id } } },
                {
                  roleAssignments: {
                    some: { isActive: true, departmentId: department.id },
                  },
                },
              ],
            },
            select: { id: true, fullName: true, email: true },
          })
        : await this.prisma.user.findFirst({
            where: {
              id: actor.id,
              organizationId: organization.id,
              status: 'ACTIVE',
              deletedAt: null,
            },
            select: { id: true, fullName: true, email: true },
          });
    if (!host) {
      throw new NotFoundException(
        dto.deliveryFor === 'STUDENT'
          ? 'The signed-in user is not active'
          : 'The selected host is not active in this department',
      );
    }

    const destination = await this.prisma.location.findFirst({
      where: {
        id: dto.destinationLocationId,
        organizationId: organization.id,
        departmentId: department.id,
        isActive: true,
        deletedAt: null,
        locationType: { code: { notIn: ['MAIN_GATE', 'DEPARTMENT_GATE'] } },
      },
      select: { id: true, name: true },
    });
    if (!destination) {
      throw new NotFoundException(
        'The destination location is not active in the selected department',
      );
    }
    const departmentGate = await this.prisma.location.findFirst({
      where: {
        departmentId: department.id,
        organizationId: organization.id,
        isActive: true,
        deletedAt: null,
        locationType: { code: 'DEPARTMENT_GATE' },
      },
      orderBy: { name: 'asc' },
      select: { id: true },
    });
    if (!departmentGate) {
      throw new ConflictException(
        'The selected department does not have an active department gate',
      );
    }

    const mainGate = await this.resolveMainGate(actor, dto.mainGateLocationId);
    const operation = await this.access.assertMainGateOperation(
      actor,
      mainGate.id,
      mainGate.id,
    );
    const checkedInAt = new Date();
    const expectedDepartureAt = new Date(checkedInAt.getTime() + 15 * 60 * 1000);
    const recipientName =
      dto.deliveryFor === 'STUDENT'
        ? dto.studentName!.trim()
        : host.fullName;
    const shortVisitData = {
      deliveryFor: dto.deliveryFor,
      recipientName,
      recipientPhone,
      shortVisitPurpose: dto.shortVisitPurpose,
      purposeOther: dto.purposeOther?.trim() || null,
      itemType: dto.itemType?.trim() || null,
      companyPlatform: dto.companyPlatform?.trim() || null,
      itemDescription: dto.itemDescription?.trim() || null,
      remarks: dto.remarks?.trim() || null,
      degreeSemester: dto.degreeSemester?.trim() || null,
      hostelNumber: dto.hostelNumber?.trim() || null,
      roomNumber: dto.roomNumber?.trim() || null,
      approvalContactName: recipientName,
      approvalMedium: dto.approvalMedium,
      approvalNote: dto.approvalNote?.trim() || null,
    };
    const purpose =
      dto.shortVisitPurpose === 'OTHER'
        ? dto.purposeOther!.trim()
        : dto.shortVisitPurpose.replace(/_/g, ' ').toLowerCase();

    const visit = await this.prisma.$transaction(async (transaction) => {
      const [{ value: visitNumberSequence }] = await transaction.$queryRaw<
        Array<{ value: bigint }>
      >`SELECT nextval('visit_number_sequence') AS value`;
      const created = await transaction.visit.create({
        data: {
          visitNumber: formatVisitNumber(visitNumberSequence),
          organizationId: organization.id,
          createdByUserId: actor.id,
          mainGateLocationId: operation.gate.id,
          hostUserId: host.id,
          departmentId: department.id,
          destinationLocationId: destination.id,
          visitorName: dto.visitorName.trim(),
          visitorEmail: dto.visitorEmail?.trim()
            ? normalizeEmail(dto.visitorEmail)
            : '',
          visitorPhone,
          purpose,
          visitType: 'SHORT',
          shortVisitData,
          arrivalMode: dto.arrivalMode,
          arrivalModeNote: dto.arrivalModeNote?.trim() || null,
          vehicleNumber: vehicleNumber || null,
          expectedDepartureAt,
          checkedInAt,
          checkedInByUserId: actor.id,
          status: 'CHECKED_IN',
        },
      });
      await transaction.visitDepartmentAccess.create({
        data: {
          visitId: created.id,
          departmentId: department.id,
          locationId: departmentGate.id,
          status: 'APPROVED',
          isOriginal: true,
          hostUserId: host.id,
          purpose,
          requestedByUserId: actor.id,
          approvedByUserId: actor.id,
          approvedAt: checkedInAt,
          approvalContactName: recipientName,
          approvalMedium: dto.approvalMedium,
          approvalNote: dto.approvalNote?.trim() || null,
          expectedDepartureAt,
        },
      });
      await transaction.visitActivityLog.create({
        data: {
          visitId: created.id,
          actorUserId: actor.id,
          guardDutySessionId: operation.dutySessionId,
          locationId: operation.gate.id,
          eventType: 'visit.checked_in',
          summary: `Short visit checked in at ${operation.gate.name}; approved by ${recipientName} via ${dto.approvalMedium.toLowerCase().replace(/_/g, ' ')}.`,
          metadata: {
            visitType: 'SHORT',
            departmentId: department.id,
            destinationLocationId: destination.id,
            expectedDepartureAt: expectedDepartureAt.toISOString(),
            shortVisitData,
          },
        },
      });
      return transaction.visit.findUniqueOrThrow({
        where: { id: created.id },
        include: VISIT_INCLUDE,
      });
    });

    const pass = await this.passes.issue(visit.id, actor.id);
    this.realtime.publish([actor.id, host.id]);
    if (dto.deliveryFor === 'FACULTY_STAFF') {
      this.notifications.notifyInBackground([host.id], {
        category: 'visit.checked_in',
        title: 'Short-visit guest checked in',
        message: `${visit.visitorName} checked in at ${mainGate.name}.`,
        visitId: visit.id,
      });
    }
    await this.audit(actor.id, 'visit.short_checked_in', visit.id, {
      visitNumber: visit.visitNumber,
      visitType: 'SHORT',
      expectedDepartureAt: expectedDepartureAt.toISOString(),
      passId: pass.id,
    });

    return {
      id: visit.id,
      visitNumber: visit.visitNumber,
      expectedDepartureAt: expectedDepartureAt.toISOString(),
      passIssued: true,
    };
  }

  /* ------------------------------------------------------------------ *
   * Host approval
   * ------------------------------------------------------------------ */

  async approve(id: string, actor: AuthenticatedUser) {
    const visit = await this.findVisibleVisit(id, actor);
    await this.assertHostDecisionRight(visit, actor);
    if (visit.status !== 'PENDING_APPROVAL') {
      throw new ConflictException(
        `This visit cannot be approved because it is ${visit.status.toLowerCase().replace(/_/g, ' ')}`,
      );
    }
    const updated = await this.prisma.$transaction(async (transaction) => {
      const result = await transaction.visit.updateMany({
        where: { id, status: 'PENDING_APPROVAL' },
        data: {
          status: 'APPROVED',
          approvedByUserId: actor.id,
          approvedAt: new Date(),
        },
      });
      if (result.count !== 1) {
        throw new ConflictException('This visit was already decided');
      }
      await transaction.visitActivityLog.create({
        data: {
          visitId: id,
          actorUserId: actor.id,
          eventType: 'visit.approved',
          summary: 'Host approved the visit request',
        },
      });
      return transaction.visit.findUniqueOrThrow({
        where: { id },
        include: VISIT_INCLUDE,
      });
    });

    const gateGuards = await this.access.usersAssignedToLocation(
      visit.mainGateLocationId,
    );
    this.realtime.publish([
      visit.createdByUserId,
      visit.hostUserId,
      ...gateGuards,
    ]);
    await this.notifications.notify(gateGuards, {
      category: 'visit.approved',
      title: 'Visitor approved',
      message: `${visit.visitorName} is approved. Capture the photo and complete check-in.`,
      visitId: id,
    });
    await this.audit(actor.id, 'visit.approved', id, {
      visitNumber: visit.visitNumber,
    });
    return this.serialise(updated);
  }

  async reject(id: string, actor: AuthenticatedUser, dto: RejectVisitDto) {
    const visit = await this.findVisibleVisit(id, actor);
    await this.assertHostDecisionRight(visit, actor);
    if (visit.status !== 'PENDING_APPROVAL') {
      throw new ConflictException('This visit was already decided');
    }
    const reason = dto.reason.trim();
    if (reason.length < 3) {
      throw new BadRequestException('Enter a rejection reason');
    }
    await this.prisma.$transaction(async (transaction) => {
      const result = await transaction.visit.updateMany({
        where: { id, status: 'PENDING_APPROVAL' },
        data: {
          status: 'REJECTED',
          rejectedByUserId: actor.id,
          rejectedAt: new Date(),
          rejectionReason: reason,
        },
      });
      if (result.count !== 1) {
        throw new ConflictException('This visit was already decided');
      }
      await transaction.visitActivityLog.create({
        data: {
          visitId: id,
          actorUserId: actor.id,
          eventType: 'visit.rejected',
          summary: `Host rejected the visit request: ${reason}`,
        },
      });
    });

    // The audit trail keeps the rejection after the request is cleaned up.
    await this.audit(actor.id, 'visit.rejected', id, {
      visitNumber: visit.visitNumber,
      visitorName: visit.visitorName,
      rejectionReason: reason,
    });
    const gateGuards = await this.access.usersAssignedToLocation(
      visit.mainGateLocationId,
    );
    this.realtime.publish([
      visit.createdByUserId,
      visit.hostUserId,
      ...gateGuards,
    ]);
    await this.notifications.notify(gateGuards, {
      category: 'visit.rejected',
      title: 'Visitor rejected',
      message: `${visit.visitorName} was rejected: ${reason}`,
      visitId: id,
    });
    return this.detail(id, actor);
  }

  private async assertHostDecisionRight(
    visit: { hostUserId: string; departmentId: string },
    actor: AuthenticatedUser,
  ) {
    if (visit.hostUserId === actor.id) return;
    const canApprove = actor.permissions.includes('visits.approve');
    const departments = canApprove
      ? await this.access.departmentIdsFor(actor)
      : [];
    const inDepartment = departments.includes(visit.departmentId);
    if (!canApprove || !(this.access.isGlobal(actor) || inDepartment)) {
      throw new ForbiddenException(
        'Only the selected host or an authorised approver can decide this request',
      );
    }
  }

  /* ------------------------------------------------------------------ *
   * Main gate check-in and pass
   * ------------------------------------------------------------------ */

  async checkIn(
    id: string,
    actor: AuthenticatedUser,
    photo: UploadedVisitorPhoto | undefined,
    dto: CheckInDto,
  ) {
    const visit = await this.findVisibleVisit(id, actor);
    const operation = await this.access.assertMainGateOperation(
      actor,
      undefined,
      visit.mainGateLocationId,
    );
    if (visit.status === 'CHECKED_IN' || visit.status === 'COMPLETED') {
      throw new ConflictException('This visitor is already checked in');
    }
    if (visit.status !== 'APPROVED') {
      throw new ConflictException('Only an approved visit can be checked in');
    }
    if (
      visit.visitType === 'LONG' &&
      visit.stayStartAt &&
      visit.stayStartAt > new Date()
    ) {
      throw new ConflictException(
        'This long visit cannot be checked in before its stay start date',
      );
    }
    const visitExpiryAt =
      visit.visitType === 'LONG'
        ? (visit.stayEndAt ?? visit.expectedDepartureAt)
        : visit.expectedDepartureAt;
    if (!visit.expectedArrivalAt && visitExpiryAt && visitExpiryAt <= new Date()) {
      throw new ConflictException('This scheduled visit has expired');
    }
    const checkedInAt = new Date();
    const expectedArrivalAt = visit.expectedArrivalAt;
    const outsideArrivalWindow =
      expectedArrivalAt !== null &&
      (checkedInAt.getTime() < expectedArrivalAt.getTime() - 60 * 60 * 1000 ||
        checkedInAt.getTime() > expectedArrivalAt.getTime() + 60 * 60 * 1000);
    const approvalContactName = dto.approvalContactName?.trim();
    const approvalMedium = dto.approvalMedium;
    if (
      outsideArrivalWindow &&
      (!approvalContactName || !approvalMedium)
    ) {
      throw new BadRequestException(
        'This visit is outside its 1-hour arrival window. Record who approved the early or late check-in and the method.',
      );
    }
    if (
      outsideArrivalWindow &&
      approvalMedium === 'OTHER' &&
      !dto.approvalNote?.trim()
    ) {
      throw new BadRequestException(
        'Describe the approval method used for this early or late check-in.',
      );
    }
    const scheduledArrivalApproval =
      outsideArrivalWindow &&
      expectedArrivalAt &&
      approvalContactName &&
      approvalMedium
        ? {
            expectedArrivalAt: expectedArrivalAt.toISOString(),
            approvalContactName,
            approvalMedium,
            approvalNote: dto.approvalNote?.trim() || null,
          }
        : null;
    let expectedDepartureAt: Date | undefined;
    if (visit.expectedArrivalAt) {
      expectedDepartureAt = dto.expectedDepartureAt
        ? new Date(dto.expectedDepartureAt)
        : undefined;
      if (
        !expectedDepartureAt ||
        Number.isNaN(expectedDepartureAt.getTime()) ||
        expectedDepartureAt <= new Date()
      ) {
        throw new BadRequestException(
          'Set an expected departure time after now',
        );
      }
    }
    if (!photo?.buffer?.length && !dto.proceedWithoutPhoto) {
      throw new BadRequestException('Capture the visitor photo to check in');
    }
    const arrivalMode = dto.arrivalMode ?? visit.arrivalMode;
    if (!arrivalMode) {
      throw new BadRequestException('Select the visitor arrival mode');
    }
    const arrivalModeNote =
      dto.arrivalMode === undefined
        ? visit.arrivalModeNote
        : arrivalMode === 'OTHER'
          ? dto.arrivalModeNote?.trim() || null
          : null;
    if (arrivalMode === 'OTHER' && !arrivalModeNote) {
      throw new BadRequestException('Describe the arrival mode');
    }
    const needsVehicle = VEHICLE_ARRIVAL_MODES.has(arrivalMode);
    const vehicleNumber =
      dto.arrivalMode === undefined
        ? visit.vehicleNumber
        : needsVehicle
          ? normaliseVehicleNumber(dto.vehicleNumber ?? '')
          : null;
    if (needsVehicle && !vehicleNumber) {
      throw new BadRequestException(
        'Enter the vehicle number for a two or four wheeler arrival',
      );
    }
    if (vehicleNumber && !VEHICLE_PATTERN.test(vehicleNumber)) {
      throw new BadRequestException('Enter a valid vehicle number');
    }
    const photoPath = photo?.buffer?.length
      ? await this.savePhoto(id, photo)
      : undefined;

    const updated = await this.prisma.$transaction(async (transaction) => {
      const result = await transaction.visit.updateMany({
        where: { id, status: 'APPROVED' },
        data: {
          status: 'CHECKED_IN',
          checkedInAt,
          checkedInByUserId: actor.id,
          ...(expectedDepartureAt ? { expectedDepartureAt } : {}),
          ...(visit.expectedArrivalAt || visit.visitType === 'LONG'
            ? { mainGateLocationId: operation.gate.id }
            : {}),
          ...(visit.visitType === 'LONG' && visit.checkedOutAt
            ? {
                checkedOutAt: null,
                checkedOutByUserId: null,
                exitGateLocationId: null,
                overrideReason: null,
              }
            : {}),
          arrivalMode,
          arrivalModeNote,
          vehicleNumber,
          ...(photoPath ? { visitorPhotoPath: photoPath } : {}),
        },
      });
      if (result.count !== 1) {
        throw new ConflictException('This visit was already checked in');
      }
      await transaction.visitActivityLog.create({
        data: {
          visitId: id,
          actorUserId: actor.id,
          guardDutySessionId: operation.dutySessionId,
          locationId: operation.gate.id,
          eventType: 'visit.checked_in',
          summary: scheduledArrivalApproval
            ? `Visitor checked in outside the scheduled arrival window at ${operation.gate.name}. Approved by ${scheduledArrivalApproval.approvalContactName} via ${scheduledArrivalApproval.approvalMedium.toLowerCase().replace(/_/g, ' ')}.`
            : `Visitor checked in at ${operation.gate.name}`,
          metadata: {
            mainGateLocationId: operation.gate.id,
            checkInGateLocationId: operation.gate.id,
            ...(scheduledArrivalApproval
              ? { scheduledArrivalApproval }
              : {}),
          },
        },
      });
      return transaction.visit.findUniqueOrThrow({
        where: { id },
        include: VISIT_INCLUDE,
      });
    });

    const pass = await this.passes.issue(id, actor.id);
    const link = await this.createAccessLink(id);
    const passUrl = this.publicUrl(`/visitor-pass/${pass.token}`);
    await this.notifications.sendEmail(
      visit.visitorEmail,
      'Your Atithi visitor pass',
      `Visit ID: ${visit.visitNumber}\n\nYou are checked in. Show your QR pass at the gate:\n${passUrl}\n\nRequest access to another department during your active visit:\n${link.url}`,
    );
    await this.notifications.notify([visit.hostUserId], {
      category: 'visit.checked_in',
      title: 'Visitor checked in',
      message: `${visit.visitorName} checked in at ${operation.gate.name}.`,
      visitId: id,
    });
    await this.audit(actor.id, 'visit.checked_in', id, {
      visitNumber: visit.visitNumber,
      ...(scheduledArrivalApproval ? { scheduledArrivalApproval } : {}),
    });
    return this.detail(updated.id, actor);
  }

  async pass(id: string, actor: AuthenticatedUser) {
    const visit = await this.findVisibleVisit(id, actor);
    if (!this.access.isGlobal(actor)) {
      const duty = await this.access.dutyContext(actor);
      const onDuty = duty.isGuard && Boolean(duty.active);
      const isGate = this.access
        .assignedLocationIds(actor)
        .includes(visit.mainGateLocationId);
      const ownsVisit =
        visit.hostUserId === actor.id || visit.createdByUserId === actor.id;
      if (!onDuty && !isGate && !ownsVisit) {
        throw new ForbiddenException('You cannot print this pass');
      }
    }
    const qr = await this.passes.qrSvg(id);
    return { visitId: id, visitNumber: qr.visitNumber, qrSvg: qr.qrSvg };
  }

  private async resolveMainGate(actor: AuthenticatedUser, locationId?: string) {
    const operation = await this.access.assertMainGateOperation(
      actor,
      locationId,
    );
    return operation.gate;
  }

  private async savePhoto(
    visitId: string,
    photo: UploadedVisitorPhoto,
  ): Promise<string> {
    const extension = PHOTO_TYPES[photo.mimetype];
    if (!extension) {
      throw new BadRequestException(
        'The photo must be a JPEG, PNG or WebP image',
      );
    }
    if (photo.size > PHOTO_MAX_BYTES) {
      throw new BadRequestException('The photo must be smaller than 5 MB');
    }
    const relative = `visit-photos/${visitId}-${Date.now()}.${extension}`;
    const absolute = join(process.cwd(), 'storage', relative);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, photo.buffer);
    return relative;
  }

  /* ------------------------------------------------------------------ *
   * Scanning
   * ------------------------------------------------------------------ */

  async scan(dto: ScanPassDto, actor: AuthenticatedUser) {
    const scanToken = dto.token.trim();
    if (scanToken.startsWith('ATITHI-USER:')) {
      return this.scanUserIdentityCard(
        scanToken.slice('ATITHI-USER:'.length),
        dto.locationId,
        actor,
      );
    }
    const pass = await this.passes.findByTokenIncludingRevoked(
      scanToken,
    );
    if (!pass) throw new NotFoundException('This pass is not recognised');

    const duty = await this.access.dutyContext(actor);
    let locationId: string;
    let dutySessionId: string | null = null;
    if (duty.isGuard) {
      if (!duty.active) {
        throw new ForbiddenException(
          'Start your duty before scanning a visitor pass',
        );
      }
      if (dto.locationId && dto.locationId !== duty.active.locationId) {
        throw new ForbiddenException(
          'This action must be done at your active duty gate',
        );
      }
      locationId = duty.active.locationId;
      dutySessionId = duty.active.sessionId;
    } else {
      if (!dto.locationId) {
        throw new ForbiddenException(
          'Select an active gate to verify this pass',
        );
      }
      locationId = dto.locationId;
    }

    const [mainGates, departmentGates] = await Promise.all([
      this.access.gateLocations(actor, 'MAIN_GATE'),
      this.access.gateLocations(actor, 'DEPARTMENT_GATE'),
    ]);
    const mainGate = mainGates.find((gate) => gate.id === locationId);
    const departmentGate = departmentGates.find(
      (gate) => gate.id === locationId,
    );
    if (!mainGate && !departmentGate) {
      throw new ForbiddenException('You are not assigned to this gate');
    }
    let visit: VisitWithRelations;
    if (departmentGate) {
      const gateOrganization = await this.prisma.location.findFirst({
        where: { id: departmentGate.id, deletedAt: null, isActive: true },
        select: { organizationId: true },
      });
      if (
        !gateOrganization ||
        gateOrganization.organizationId !== pass.visit.organizationId
      ) {
        throw new NotFoundException('This pass is not recognised');
      }
      const scannedVisit = await this.prisma.visit.findFirst({
        where: {
          id: pass.visitId,
          organizationId: gateOrganization.organizationId,
          deletedAt: null,
        },
        include: VISIT_INCLUDE,
      });
      if (!scannedVisit) throw new NotFoundException('This pass is not recognised');
      visit = scannedVisit;
    } else {
      visit = await this.findVisibleVisit(pass.visitId, actor);
    }
    const denyDepartmentEntry = async (reason: string) => {
      await this.prisma.auditLog.create({
        data: {
          actorId: actor.id,
          action: 'visit.scan.denied',
          entityType: 'Visit',
          entityId: visit.id,
          summary: {
            reason,
            locationId,
            ...(departmentGate
              ? { departmentId: departmentGate.departmentId }
              : {}),
          },
          ...auditRequestMetadata(),
        },
      });
      return {
        id: visit.id,
        visitNumber: visit.visitNumber,
        status: visit.status,
        displayStatus: visitDisplayStatus(visit),
        visitorName: visit.visitorName,
        visitorEmail: visit.visitorEmail,
        visitorPhone: visit.visitorPhone,
        purpose: visit.purpose,
        hasPhoto: Boolean(visit.visitorPhotoPath),
        host: visit.host,
        department: visit.department,
        destinationLocation: visit.destinationLocation,
        departmentScan: { allowed: false, denialReason: reason },
      };
    };
    const scanAt = new Date();
    const longVisitAwaitingCheckIn =
      visit.status === 'APPROVED' &&
      visit.visitType === 'LONG' &&
      Boolean(visit.stayStartAt && visit.stayStartAt <= scanAt) &&
      Boolean(visit.stayEndAt && visit.stayEndAt >= scanAt);
    if (
      pass.revokedAt &&
      (!longVisitAwaitingCheckIn || !mainGate)
    ) {
      throw new NotFoundException('This pass is not recognised');
    }
    if (pass.revokedAt) {
      await this.passes.issue(visit.id, actor.id);
    }
    const preVisitAwaitingCheckIn =
      visit.status === 'APPROVED' &&
      (Boolean(visit.expectedArrivalAt) || longVisitAwaitingCheckIn) &&
      Boolean(mainGate);
    if (visit.status !== 'CHECKED_IN' && !preVisitAwaitingCheckIn) {
      if (departmentGate) {
        return denyDepartmentEntry(
          'Visitor must be checked in at the main gate before entering a department.',
        );
      }
      throw new ConflictException(
        'Access denied: the visitor is not approved for gate entry',
      );
    }
    if (departmentGate) {
      const departmentAccess = visit.departmentAccesses
        .filter((access) => access.departmentId === departmentGate.departmentId)
        .sort((a, b) => {
          const createdAtDifference =
            b.createdAt.getTime() - a.createdAt.getTime();
          if (createdAtDifference !== 0) return createdAtDifference;
          const priority = (status: string) =>
            status === 'INSIDE' ? 3 : status === 'APPROVED' ? 2 : 1;
          return priority(b.status) - priority(a.status);
        })[0];
      if (
        !departmentAccess ||
        !['APPROVED', 'INSIDE', 'EXITED'].includes(departmentAccess.status) ||
        (departmentAccess.status === 'EXITED' && !departmentAccess.allowReentry)
      ) {
        return denyDepartmentEntry(
          'This visitor does not have approved access to this department.',
        );
      }
    }

    await this.prisma.visitActivityLog.create({
      data: {
        visitId: visit.id,
        actorUserId: actor.id,
        guardDutySessionId: dutySessionId,
        locationId,
        eventType: 'visit.scanned',
        summary: 'Visitor pass scanned',
        metadata: { locationId },
      },
    });
    return {
      ...this.serialise(visit),
      ...(departmentGate ? { departmentScan: { allowed: true } } : {}),
    };
  }

  private async scanUserIdentityCard(
    qrToken: string,
    requestedLocationId: string | undefined,
    actor: AuthenticatedUser,
  ) {
    if (!qrToken || qrToken.length > 64) {
      throw new NotFoundException('This user ID card is not recognised');
    }
    const operation = await this.access.assertMainGateOperation(
      actor,
      requestedLocationId,
    );
    const card = await this.prisma.userIdentityCard.findUnique({
      where: { qrToken },
      include: {
        user: {
          include: {
            organization: { select: { id: true, timezone: true } },
            employeeProfile: {
              include: { department: { select: { name: true } } },
            },
            identityCard: true,
          },
        },
      },
    });
    if (!card || card.user.status !== 'ACTIVE' || card.user.deletedAt) {
      throw new NotFoundException(
        'This user ID card is invalid or the account is inactive',
      );
    }

    const scannedAt = new Date();
    const attendanceDate = dateInTimeZone(
      scannedAt,
      card.user.organization.timezone,
    );
    const dateValue = new Date(`${attendanceDate}T00:00:00.000Z`);
    const event = await this.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${card.userId}))
      `;
      const current = await transaction.userGateVisit.findUnique({
        where: {
          userId_attendanceDate: {
            userId: card.userId,
            attendanceDate: dateValue,
          },
        },
      });
      if (current?.status === 'INSIDE') {
        const updated = await transaction.userGateVisit.updateMany({
          where: { id: current.id, status: 'INSIDE' },
          data: { status: 'COMPLETED', checkedOutAt: scannedAt },
        });
        if (updated.count !== 1) {
          throw new ConflictException(
            'This user’s gate visit changed while scanning. Scan again.',
          );
        }
        await transaction.userGateEvent.create({
          data: {
            userGateVisitId: current.id,
            direction: 'OUT',
            occurredAt: scannedAt,
            locationId: operation.gate.id,
            guardUserId: actor.id,
            guardDutySessionId: operation.dutySessionId,
          },
        });
        return { visitId: current.id, direction: 'OUT' as const };
      }

      const activeVisit = await transaction.userGateVisit.findFirst({
        where: { userId: card.userId, status: 'INSIDE' },
        select: { attendanceDate: true },
      });
      if (activeVisit) {
        throw new ConflictException(
          'This user still has an open gate visit from another day. Resolve the previous checkout first.',
        );
      }

      let visitId = current?.id;
      if (current) {
        const updated = await transaction.userGateVisit.updateMany({
          where: { id: current.id, status: 'COMPLETED' },
          data: { status: 'INSIDE', checkedOutAt: null },
        });
        if (updated.count !== 1) {
          throw new ConflictException(
            'This user’s gate visit changed while scanning. Scan again.',
          );
        }
      } else {
        const created = await transaction.userGateVisit.create({
          data: {
            organizationId: card.user.organizationId,
            userId: card.userId,
            attendanceDate: dateValue,
            status: 'INSIDE',
            checkedInAt: scannedAt,
          },
        });
        visitId = created.id;
      }
      if (!visitId) {
        throw new ConflictException('Could not create the user’s gate visit');
      }
      await transaction.userGateEvent.create({
        data: {
          userGateVisitId: visitId,
          direction: 'IN',
          occurredAt: scannedAt,
          locationId: operation.gate.id,
          guardUserId: actor.id,
          guardDutySessionId: operation.dutySessionId,
        },
      });
      return { visitId, direction: 'IN' as const };
    });

    const attendance = await this.prisma.userGateVisit.findUniqueOrThrow({
      where: { id: event.visitId },
      include: {
        events: {
          orderBy: { occurredAt: 'asc' },
          include: {
            location: { select: { id: true, name: true } },
            guard: { select: { id: true, fullName: true } },
          },
        },
      },
    });
    await this.prisma.auditLog.create({
      data: {
        actorId: actor.id,
        action: `user.gate.${event.direction.toLowerCase()}`,
        entityType: 'UserGateVisit',
        entityId: attendance.id,
        summary: {
          userId: card.user.id,
          cardNumber: card.cardNumber,
          gateId: operation.gate.id,
          direction: event.direction,
          attendanceDate,
        },
        ...auditRequestMetadata(),
      },
    });
    return {
      recordType: 'USER_GATE_VISIT' as const,
      direction: event.direction,
      attendanceDate,
      visit: attendance,
      user: {
        id: card.user.id,
        fullName: card.user.fullName,
        email: card.user.email,
        phone: card.user.phone,
        cardNumber: card.cardNumber,
        profilePhotoUrl: card.user.profilePhotoPath
          ? `/admin/users/${card.user.id}/photo`
          : null,
        designation: card.user.employeeProfile?.designation ?? null,
        department: card.user.employeeProfile?.department?.name ?? null,
      },
    };
  }

  async scanMeeting(dto: ScanPassDto, actor: AuthenticatedUser) {
    const pass = await this.passes.findActiveByToken(dto.token.trim());
    if (!pass) throw new NotFoundException('This pass is not recognised');
    const visit = await this.findVisibleVisit(pass.visitId, actor);
    if (visit.status !== 'CHECKED_IN') {
      throw new ConflictException('The visit is not active');
    }

    const meeting = visit.meetings.find(
      (item) => item.status === 'IN_PROGRESS',
    );
    const insideDepartmentAccess = visit.departmentAccesses.find(
      (item) => item.status === 'INSIDE',
    );
    const isVisitOrDepartmentHost =
      visit.hostUserId === actor.id ||
      meeting?.hostUserId === actor.id ||
      insideDepartmentAccess?.hostUserId === actor.id;
    if (!isVisitOrDepartmentHost) {
      throw new ForbiddenException(
        'Only the visit host can manage this meeting',
      );
    }

    if (meeting) {
      if (!actor.permissions.includes('visits.meeting.complete')) {
        throw new ForbiddenException(
          'You do not have permission to end this meeting',
        );
      }
      await this.completeMeeting(meeting.id, actor);
    } else {
      if (!actor.permissions.includes('visits.meeting.start')) {
        throw new ForbiddenException(
          'You do not have permission to start this meeting',
        );
      }
      const access = insideDepartmentAccess;
      if (!access) {
        throw new ConflictException(
          'The visitor must be inside a department before the meeting starts',
        );
      }
      await this.startMeeting(visit.id, actor, {
        departmentAccessId: access.id,
      });
    }

    return this.detail(visit.id, actor);
  }

  /* ------------------------------------------------------------------ *
   * Department entry and exit
   * ------------------------------------------------------------------ */

  async departmentEntry(
    accessId: string,
    actor: AuthenticatedUser,
    dto: DepartmentEntryDto,
  ) {
    const access = await this.prisma.visitDepartmentAccess.findUnique({
      where: { id: accessId },
      include: {
        visit: { include: VISIT_INCLUDE },
        department: { select: { id: true, name: true } },
      },
    });
    if (!access) throw new NotFoundException('Department access not found');
    const visit = access.visit;

    if (visit.status !== 'CHECKED_IN') {
      throw new ConflictException(
        'The visitor is not checked in at the main gate',
      );
    }
    const operation = await this.access.assertDepartmentOperation(
      actor,
      access.departmentId,
      dto.locationId,
    );

    if (!visit.expectedDepartureAt) {
      throw new ConflictException(
        'Set the expected departure time at main-gate check-in first',
      );
    }
    if (visit.visitType === 'SHORT' && dto.expectedDepartureAt) {
      throw new BadRequestException(
        'A short visit has a fixed 15-minute departure time',
      );
    }
    const expected =
      visit.visitType === 'SHORT'
        ? visit.expectedDepartureAt
        : departmentEntryDepartureTime(
            dto.expectedDepartureAt
              ? new Date(dto.expectedDepartureAt)
              : undefined,
            access.expectedDepartureAt,
            visit.expectedDepartureAt,
          );
    if (!expected) {
      throw new ConflictException(
        'The visit does not have a valid expected departure time',
      );
    }

    if (access.status !== 'APPROVED' && access.status !== 'EXITED') {
      throw new ConflictException(
        access.status === 'INSIDE'
          ? 'The visitor is already inside this department'
          : 'This department access is not approved',
      );
    }
    if (access.status === 'EXITED' && !access.allowReentry) {
      throw new ConflictException(
        'This department access is closed and cannot be re-entered',
      );
    }

    const inside = await this.prisma.visitDepartmentAccess.findFirst({
      where: { visitId: visit.id, status: 'INSIDE' },
      select: { id: true, department: { select: { name: true } } },
    });
    if (inside && inside.id !== access.id) {
      throw new ConflictException(
        `The visitor is still inside ${inside.department.name}`,
      );
    }

    const gateLocationId =
      operation.locationId ?? dto.locationId ?? access.locationId;
    const entryNote = dto.note?.trim();
    let targetId = access.id;

    await this.prisma.$transaction(async (transaction) => {
      if (access.status === 'EXITED') {
        const consumed = await transaction.visitDepartmentAccess.updateMany({
          where: {
            id: access.id,
            status: 'EXITED',
            allowReentry: true,
          },
          data: { allowReentry: false },
        });
        if (consumed.count !== 1) {
          throw new ConflictException(
            'The department re-entry permission was already used',
          );
        }
        const nextAccess = await transaction.visitDepartmentAccess.create({
          data: {
            visitId: visit.id,
            departmentId: access.departmentId,
            locationId: gateLocationId,
            hostUserId: access.hostUserId,
            status: 'APPROVED',
            isOriginal: false,
            returnToOriginal: access.returnToOriginal,
            allowReentry: false,
            purpose: access.purpose,
            requestedByUserId: actor.id,
            approvedByUserId: actor.id,
            approvedAt: new Date(),
          },
        });
        targetId = nextAccess.id;
      }

      const claimed = await transaction.visitDepartmentAccess.updateMany({
        where: { id: targetId, status: 'APPROVED' },
        data: {
          status: 'INSIDE',
          entryAt: new Date(),
          entryByUserId: actor.id,
          expectedDepartureAt: expected,
          overstayFlaggedAt: null,
          locationId: gateLocationId,
        },
      });
      if (claimed.count !== 1) {
        throw new ConflictException(
          'The department entry was already recorded',
        );
      }
      await transaction.visitActivityLog.create({
        data: {
          visitId: visit.id,
          actorUserId: actor.id,
          guardDutySessionId: operation.dutySessionId,
          locationId: gateLocationId,
          eventType: 'visit.department.entry',
          summary: `Visitor entered ${access.department.name}`,
          metadata: {
            departmentAccessId: targetId,
            expectedDepartureAt: expected.toISOString(),
            reentryPermissionUsed: access.status === 'EXITED',
            ...(entryNote ? { note: entryNote } : {}),
          },
        },
      });
    });

    await this.notifications.notify([visit.hostUserId], {
      category: 'visit.department.arrival',
      title: 'Visitor arrived in your department',
      message: `${visit.visitorName} is inside ${access.department.name}.`,
      visitId: visit.id,
    });
    await this.audit(actor.id, 'visit.department.entry', visit.id, {
      departmentAccessId: targetId,
      departmentId: access.departmentId,
      ...(entryNote ? { note: entryNote } : {}),
    });
    return this.detail(visit.id, actor);
  }

  async departmentExit(
    accessId: string,
    actor: AuthenticatedUser,
    dto: DepartmentExitDto,
  ) {
    const access = await this.prisma.visitDepartmentAccess.findUnique({
      where: { id: accessId },
      include: { visit: true, department: { select: { name: true } } },
    });
    if (!access) throw new NotFoundException('Department access not found');
    if (access.status !== 'INSIDE') {
      throw new ConflictException('The visitor is not inside this department');
    }
    const operation = await this.access.assertDepartmentOperation(
      actor,
      access.departmentId,
      dto.locationId,
    );
    const meeting = await this.prisma.visitMeeting.findFirst({
      where: {
        departmentAccessId: accessId,
        status: { in: ['IN_PROGRESS', 'COMPLETED'] },
      },
      select: { id: true },
    });
    const hostMet = confirmedHostMet(Boolean(meeting), dto.hostMet);
    const allowReentry =
      (access.visit.visitType === 'LONG' &&
        Boolean(access.visit.stayEndAt && access.visit.stayEndAt > new Date())) ||
      (dto.allowReentry ?? false);

    let returnToOriginalGranted = false;
    await this.prisma.$transaction(async (transaction) => {
      const claimed = await transaction.visitDepartmentAccess.updateMany({
        where: { id: accessId, status: 'INSIDE' },
        data: {
          status: 'EXITED',
          exitAt: new Date(),
          exitByUserId: actor.id,
          allowReentry,
        },
      });
      if (claimed.count !== 1) {
        throw new ConflictException('The department exit was already recorded');
      }
      if (access.returnToOriginal && !access.isOriginal) {
        const originalAccess =
          await transaction.visitDepartmentAccess.updateMany({
            where: {
              visitId: access.visitId,
              isOriginal: true,
              status: 'EXITED',
            },
            data: { allowReentry: true },
          });
        returnToOriginalGranted = originalAccess.count > 0;
      }
      await transaction.visitMeeting.updateMany({
        where: { departmentAccessId: accessId, status: 'IN_PROGRESS' },
        data: {
          status: 'COMPLETED',
          endedAt: new Date(),
          endedByUserId: actor.id,
        },
      });
      await transaction.visitActivityLog.create({
        data: {
          visitId: access.visitId,
          actorUserId: actor.id,
          guardDutySessionId: operation.dutySessionId,
          locationId: operation.locationId ?? access.locationId,
          eventType: 'visit.department.exit',
          summary: `Visitor left ${access.department.name}`,
          metadata: {
            departmentAccessId: accessId,
            allowReentry,
            hostMet,
            returnToOriginalGranted,
          },
        },
      });
    });

    await this.notifications.notify([access.visit.hostUserId], {
      category: 'visit.department.exit',
      title: 'Visitor left your department',
      message: `${access.visit.visitorName} left ${access.department.name}.`,
      visitId: access.visitId,
    });
    await this.audit(actor.id, 'visit.department.exit', access.visitId, {
      departmentAccessId: accessId,
      allowReentry,
      hostMet,
      returnToOriginalGranted,
    });
    return this.detail(access.visitId, actor);
  }

  /* ------------------------------------------------------------------ *
   * Meetings
   * ------------------------------------------------------------------ */

  async startMeeting(
    visitId: string,
    actor: AuthenticatedUser,
    dto: StartMeetingDto,
  ) {
    const visit = await this.findVisibleVisit(visitId, actor);
    if (visit.status !== 'CHECKED_IN') {
      throw new ConflictException('The visit is not active');
    }
    const departmentAccess = visit.departmentAccesses.find(
      (access) => access.id === dto.departmentAccessId,
    );
    if (!departmentAccess) {
      throw new NotFoundException('Department access not found');
    }
    const isHost =
      visit.hostUserId === actor.id ||
      departmentAccess.hostUserId === actor.id;
    if (!isHost) {
      const departments = await this.access.departmentIdsFor(actor);
      if (
        !this.access.isGlobal(actor) &&
        !departments.includes(departmentAccess.departmentId)
      ) {
        throw new ForbiddenException('Only the host can start this meeting');
      }
    }
    if (departmentAccess.status !== 'INSIDE') {
      throw new ConflictException(
        'The visitor must be inside the department before the meeting starts',
      );
    }
    const active = await this.prisma.visitMeeting.findFirst({
      where: { visitId, status: 'IN_PROGRESS' },
    });
    if (active) {
      throw new ConflictException('A meeting is already in progress');
    }

    const meetingHostUserId = departmentAccess.hostUserId ?? visit.hostUserId;
    const meeting = await this.prisma.$transaction(async (transaction) => {
      const created = await transaction.visitMeeting.create({
        data: {
          visitId,
          departmentAccessId: departmentAccess.id,
          hostUserId: meetingHostUserId,
          startedByUserId: actor.id,
        },
      });
      await transaction.visitActivityLog.create({
        data: {
          visitId,
          actorUserId: actor.id,
          eventType: 'visit.meeting.started',
          summary: 'Host started the meeting',
          metadata: { meetingId: created.id },
        },
      });
      return created;
    });

    await this.notifications.notify([visit.hostUserId], {
      category: 'visit.meeting.started',
      title: 'Meeting started',
      message: `The meeting with ${visit.visitorName} started.`,
      visitId,
    });
    await this.audit(actor.id, 'visit.meeting.start', visitId, {
      meetingId: meeting.id,
    });
    this.realtime.publish([visit.hostUserId]);
    return { meetingId: meeting.id, ...(await this.detail(visitId, actor)) };
  }

  async completeMeeting(meetingId: string, actor: AuthenticatedUser) {
    const meeting = await this.prisma.visitMeeting.findUnique({
      where: { id: meetingId },
      include: { visit: { select: { id: true, hostUserId: true } } },
    });
    if (!meeting) throw new NotFoundException('Meeting not found');
    if (meeting.status !== 'IN_PROGRESS') {
      throw new ConflictException('This meeting is already completed');
    }
    if (
      meeting.visit.hostUserId !== actor.id &&
      meeting.hostUserId !== actor.id
    ) {
      const departments = await this.access.departmentIdsFor(actor);
      if (!this.access.isGlobal(actor)) {
        const visit = await this.prisma.visit.findUniqueOrThrow({
          where: { id: meeting.visitId },
          select: { departmentId: true },
        });
        if (!departments.includes(visit.departmentId)) {
          throw new ForbiddenException(
            'Only the host can complete this meeting',
          );
        }
      }
    }
    await this.prisma.$transaction(async (transaction) => {
      await transaction.visitMeeting.update({
        where: { id: meetingId },
        data: {
          status: 'COMPLETED',
          endedAt: new Date(),
          endedByUserId: actor.id,
        },
      });
      await transaction.visitActivityLog.create({
        data: {
          visitId: meeting.visitId,
          actorUserId: actor.id,
          eventType: 'visit.meeting.completed',
          summary: 'Host completed the meeting',
          metadata: { meetingId },
        },
      });
    });
    await this.audit(actor.id, 'visit.meeting.complete', meeting.visitId, {
      meetingId,
    });
    this.realtime.publish([meeting.visit.hostUserId]);
    return this.detail(meeting.visitId, actor);
  }

  /* ------------------------------------------------------------------ *
   * Time extensions
   * ------------------------------------------------------------------ */

  async requestExtension(
    visitId: string,
    actor: AuthenticatedUser,
    dto: ExtensionRequestDto,
  ) {
    const visit = await this.findVisibleVisit(visitId, actor);
    if (visit.visitType === 'SHORT') {
      throw new ForbiddenException(
        'Short visits cannot be extended',
      );
    }
    if (visit.status !== 'CHECKED_IN') {
      throw new ConflictException('Only an active visit can be extended');
    }
    const access = visit.departmentAccesses.find(
      (item) => item.id === dto.departmentAccessId,
    );
    if (!access) throw new NotFoundException('Department access not found');
    if (access.status !== 'INSIDE') {
      throw new ConflictException(
        'The visitor must be inside the department to request more time',
      );
    }
    const duty = await this.access.dutyContext(actor);
    const isHost =
      visit.hostUserId === actor.id || access.hostUserId === actor.id;
    const isGlobal = this.access.isGlobal(actor);
    const guardInitiated = !isHost && duty.isGuard && !isGlobal;
    if (!isHost && !duty.isGuard && !this.access.isGlobal(actor)) {
      throw new ForbiddenException(
        'Only the visit host or an on-duty guard can extend this visit',
      );
    }
    if (guardInitiated) {
      if (!duty.active) {
        throw new ForbiddenException('Start your guard duty before extending');
      }
      if (duty.active.locationType === 'DEPARTMENT_GATE') {
        await this.access.assertDepartmentOperation(
          actor,
          access.departmentId,
          duty.active.locationId,
        );
      } else {
        await this.access.assertMainGateOperation(
          actor,
          duty.active.locationId,
          visit.mainGateLocationId,
        );
      }
    }
    const requested = new Date(dto.requestedDepartureAt);
    if (Number.isNaN(requested.getTime()) || requested <= new Date()) {
      throw new BadRequestException('Request a time in the future');
    }
    const current =
      access.expectedDepartureAt ?? visit.expectedDepartureAt;
    if (!current) {
      throw new ConflictException(
        'Set the expected departure time before requesting an extension',
      );
    }
    if (requested <= current) {
      throw new BadRequestException(
        'The new departure must be later than the current expected departure',
      );
    }
    const awaitingHigherApproval =
      await this.prisma.visitTimeExtensionRequest.findFirst({
        where: {
          visitId,
          status: 'PENDING_APPROVAL',
          workflowStage: 'HOD_REVIEW',
        },
      });
    if (awaitingHigherApproval) {
      throw new ConflictException(
        'This extension is awaiting higher approval from the department HOD',
      );
    }

    const activeHostExtension =
      await this.prisma.visitTimeExtensionRequest.findFirst({
        where: {
          visitId,
          status: { in: ['APPROVED', 'PENDING_APPROVAL'] },
          workflowStage: 'HOST_REVIEW',
        },
        orderBy: { createdAt: 'desc' },
      });
    if (activeHostExtension) {
      const extension = await this.prisma.$transaction(async (transaction) => {
        const updated =
          await transaction.visitTimeExtensionRequest.updateMany({
            where: {
              id: activeHostExtension.id,
              status: activeHostExtension.status,
              workflowStage: 'HOST_REVIEW',
            },
            data: { requestedDepartureAt: requested },
          });
        if (updated.count !== 1) {
          throw new ConflictException(
            'This extension was already handled; refresh and try again',
          );
        }
        await transaction.visitDepartmentAccess.update({
          where: { id: access.id },
          data: { expectedDepartureAt: requested, overstayFlaggedAt: null },
        });
        if (
          visit.expectedDepartureAt &&
          requested > visit.expectedDepartureAt
        ) {
          await transaction.visit.update({
            where: { id: visitId },
            data: {
              expectedDepartureAt: requested,
              mainGateOverstayFlaggedAt: null,
            },
          });
        }
        await transaction.visitActivityLog.create({
          data: {
            visitId,
            actorUserId: actor.id,
            eventType: 'visit.extension.additional_time',
            summary: `Additional time added until ${requested.toISOString()}`,
            metadata: {
              extensionId: activeHostExtension.id,
              previousRequestedDepartureAt:
                activeHostExtension.requestedDepartureAt.toISOString(),
              requestedDepartureAt: requested.toISOString(),
              reason: dto.reason.trim(),
            },
          },
        });
        return {
          ...activeHostExtension,
          requestedDepartureAt: requested,
        };
      });
      const guards = await this.extensionGuardRecipients(
        access.departmentId,
        access.locationId,
        visit.mainGateLocationId,
      );
      await this.notifications.notify(guards, {
        category: 'visit.extension.guard_review',
        title: 'Visitor departure time extended again',
        message: `${visit.visitorName}'s departure time was extended again until ${requested.toLocaleString()}. Mark done or send for higher approval.`,
        visitId,
        entityType: 'VisitTimeExtensionRequest',
        entityId: extension.id,
      });
      this.realtime.publish([...new Set([actor.id, visit.hostUserId, ...guards])]);
      return extension;
    }
    const activePendingExtension =
      await this.prisma.visitTimeExtensionRequest.findFirst({
        where: { visitId, status: 'PENDING_APPROVAL' },
      });
    if (activePendingExtension) {
      throw new ConflictException('An extension request is already pending');
    }

    const extension = await this.prisma.$transaction(async (transaction) => {
      const created = await transaction.visitTimeExtensionRequest.create({
        data: {
          visitId,
          departmentAccessId: access.id,
          requestedByUserId: actor.id,
          currentDepartureAt: current,
          currentMainGateDepartureAt:
            visit.expectedDepartureAt ?? visit.checkedInAt ?? visit.createdAt,
          requestedDepartureAt: requested,
          reason: dto.reason.trim(),
          requiresMainGateApproval: false,
          status: guardInitiated ? 'PENDING_APPROVAL' : 'APPROVED',
          workflowStage: guardInitiated ? 'HOST_CONFIRMATION' : 'HOST_REVIEW',
        },
      });
      await transaction.visitDepartmentAccess.update({
        where: { id: access.id },
        data: { expectedDepartureAt: requested, overstayFlaggedAt: null },
      });
      if (
        visit.expectedDepartureAt &&
        requested > visit.expectedDepartureAt
      ) {
        await transaction.visit.update({
          where: { id: visitId },
          data: {
            expectedDepartureAt: requested,
            mainGateOverstayFlaggedAt: null,
          },
        });
      }
      await transaction.visitActivityLog.create({
        data: {
          visitId,
          actorUserId: actor.id,
          eventType: guardInitiated
            ? 'visit.extension.guard_requested'
            : 'visit.extension.requested',
          summary: `Extension applied until ${requested.toISOString()}`,
          metadata: { extensionId: created.id },
        },
      });
      return created;
    });

    if (guardInitiated) {
      await this.notifications.notify([visit.hostUserId], {
        category: 'visit.extension.host_confirmation',
        title: 'Guard extended the visitor departure time',
        message: `${visit.visitorName}'s departure time was extended. Confirm or reject this extension.`,
        visitId,
        entityType: 'VisitTimeExtensionRequest',
        entityId: extension.id,
      });
      this.realtime.publish([visit.hostUserId, actor.id]);
    } else {
      const guards = await this.extensionGuardRecipients(
        access.departmentId,
        access.locationId,
        visit.mainGateLocationId,
      );
      await this.notifications.notify(guards, {
        category: 'visit.extension.guard_review',
        title: 'Visitor departure time extended by host',
        message: `${visit.host.fullName} extended ${visit.visitorName}'s departure time. Mark done or send for higher approval.`,
        visitId,
        entityType: 'VisitTimeExtensionRequest',
        entityId: extension.id,
      });
      this.realtime.publish([...new Set([actor.id, visit.hostUserId, ...guards])]);
    }
    return extension;
  }

  async guardExtensionDecision(
    extensionId: string,
    actor: AuthenticatedUser,
    dto: ExtensionGuardDecisionDto,
  ) {
    const extension =
      await this.prisma.visitTimeExtensionRequest.findUnique({
        where: { id: extensionId },
        include: {
          visit: true,
          departmentAccess: { select: { id: true, departmentId: true, locationId: true } },
        },
      });
    if (!extension) throw new NotFoundException('Extension request not found');
    await this.assertExtensionGuard(actor, extension);

    const isHostAppliedReview =
      extension.workflowStage === 'HOST_REVIEW' &&
      ['APPROVED', 'PENDING_APPROVAL'].includes(extension.status);
    const isGuardAcknowledgement =
      ['HOD_REVIEW', 'GUARD_ACK'].includes(extension.workflowStage) &&
      extension.status === 'PENDING_APPROVAL';
    if (!isHostAppliedReview && !isGuardAcknowledgement) {
      throw new ConflictException('This extension is not awaiting guard action');
    }

    if (
      dto.decision === 'DONE' &&
      extension.workflowStage === 'HOD_REVIEW'
    ) {
      throw new ConflictException(
        'Record the manual approval method before completing an escalated extension',
      );
    }

    if (dto.decision === 'DONE') {
      await this.prisma.$transaction(async (transaction) => {
        const updated =
          await transaction.visitTimeExtensionRequest.updateMany({
            where: {
              id: extensionId,
              status: extension.status,
              workflowStage: extension.workflowStage,
            },
            data: { status: 'APPROVED', workflowStage: 'COMPLETE' },
          });
        if (updated.count !== 1) {
          throw new ConflictException('This extension was already handled');
        }
        if (isGuardAcknowledgement) {
          await transaction.visitDepartmentAccess.update({
            where: { id: extension.departmentAccessId },
            data: {
              expectedDepartureAt: extension.requestedDepartureAt,
              overstayFlaggedAt: null,
            },
          });
          if (
            extension.requestedDepartureAt >
            (extension.currentMainGateDepartureAt ??
              extension.visit.expectedDepartureAt ??
              extension.visit.checkedInAt ??
              extension.visit.createdAt)
          ) {
            await transaction.visit.update({
              where: { id: extension.visitId },
              data: {
                expectedDepartureAt: extension.requestedDepartureAt,
                mainGateOverstayFlaggedAt: null,
              },
            });
          }
        }
        await transaction.visitActivityLog.create({
          data: {
            visitId: extension.visitId,
            actorUserId: actor.id,
            eventType: 'visit.extension.guard_done',
            summary: 'Guard marked the extension notification as done',
            metadata: { extensionId },
          },
        });
      });
      await this.notifications.markExtensionNotificationRead(
        extensionId,
        actor.id,
      );
      this.realtime.publish([extension.visit.hostUserId]);
      return { success: true };
    }

    if (dto.decision === 'MANUAL_APPROVE') {
      if (extension.workflowStage !== 'HOD_REVIEW') {
        throw new ConflictException(
          'Manual approval is only available after an extension is escalated',
        );
      }
      if (!dto.approvalMethod) {
        throw new BadRequestException('Select the approval method');
      }
      const approvalMethodOther = dto.approvalMethodOther?.trim() || null;
      if (dto.approvalMethod === 'OTHER' && !approvalMethodOther) {
        throw new BadRequestException(
          'Describe the other approval method',
        );
      }
      const approvalMethodLabel =
        dto.approvalMethod === 'OTHER'
          ? `OTHER: ${approvalMethodOther}`
          : dto.approvalMethod;
      await this.prisma.$transaction(async (transaction) => {
        const updated =
          await transaction.visitTimeExtensionRequest.updateMany({
            where: {
              id: extensionId,
              status: 'PENDING_APPROVAL',
              workflowStage: 'HOD_REVIEW',
            },
            data: {
              status: 'APPROVED',
              workflowStage: 'COMPLETE',
              decisionReason: `Manually approved by guard using ${approvalMethodLabel}`,
            },
          });
        if (updated.count !== 1) {
          throw new ConflictException('This extension was already handled');
        }
        await transaction.visitDepartmentAccess.update({
          where: { id: extension.departmentAccessId },
          data: {
            expectedDepartureAt: extension.requestedDepartureAt,
            overstayFlaggedAt: null,
          },
        });
        if (
          extension.requestedDepartureAt >
          (extension.currentMainGateDepartureAt ??
            extension.visit.expectedDepartureAt ??
            extension.visit.checkedInAt ??
            extension.visit.createdAt)
        ) {
          await transaction.visit.update({
            where: { id: extension.visitId },
            data: {
              expectedDepartureAt: extension.requestedDepartureAt,
              mainGateOverstayFlaggedAt: null,
            },
          });
        }
        await transaction.visitActivityLog.create({
          data: {
            visitId: extension.visitId,
            actorUserId: actor.id,
            eventType: 'visit.extension.guard_manual_approved',
            summary: `Guard manually approved extension using ${approvalMethodLabel}`,
            metadata: {
              extensionId,
              approvalMethod: dto.approvalMethod,
              approvalMethodOther,
            },
          },
        });
      });
      await this.notifications.markExtensionNotificationRead(
        extensionId,
        actor.id,
      );
      const departmentHeads = await this.access.departmentApproverIds(
        extension.visit.departmentId,
      );
      await this.notifications.notify(
        [extension.visit.hostUserId, ...departmentHeads],
        {
          category: 'visit.extension.approved',
          title: 'Guard manually approved the extension',
          message: `${extension.visit.visitorName}'s extension was approved using ${approvalMethodLabel}.`,
          visitId: extension.visitId,
          entityType: 'VisitTimeExtensionRequest',
          entityId: extensionId,
        },
      );
      this.realtime.publish([
        actor.id,
        extension.visit.hostUserId,
        ...departmentHeads,
      ]);
      return { success: true, manuallyApproved: true };
    }

    if (dto.decision === 'REJECT') {
      if (!isGuardAcknowledgement) {
        throw new ConflictException(
          'Only a host-approved extension can be rejected by the guard',
        );
      }
      await this.prisma.$transaction(async (transaction) => {
        const updated =
          await transaction.visitTimeExtensionRequest.updateMany({
            where: {
              id: extensionId,
              status: 'PENDING_APPROVAL',
              workflowStage: 'GUARD_ACK',
            },
            data: {
              status: 'REJECTED',
              workflowStage: 'COMPLETE',
              decisionReason: 'Rejected by guard',
            },
          });
        if (updated.count !== 1) {
          throw new ConflictException('This extension was already handled');
        }
        await transaction.visitDepartmentAccess.update({
          where: { id: extension.departmentAccessId },
          data: {
            expectedDepartureAt: extension.currentDepartureAt,
            overstayFlaggedAt: null,
          },
        });
        await transaction.visit.update({
          where: { id: extension.visitId },
          data: {
            expectedDepartureAt:
              extension.currentMainGateDepartureAt ??
              extension.visit.expectedDepartureAt,
            mainGateOverstayFlaggedAt: null,
          },
        });
        await transaction.visitActivityLog.create({
          data: {
            visitId: extension.visitId,
            actorUserId: actor.id,
            eventType: 'visit.extension.guard_rejected',
            summary: 'Guard rejected the host-confirmed extension',
            metadata: { extensionId },
          },
        });
      });
      await this.notifications.markExtensionNotificationRead(
        extensionId,
        actor.id,
      );
      await this.notifications.notify([extension.visit.hostUserId], {
        category: 'visit.extension.guard_rejected',
        title: 'Guard rejected the extension',
        message: `${extension.visit.visitorName}'s departure time remains unchanged.`,
        visitId: extension.visitId,
        entityType: 'VisitTimeExtensionRequest',
        entityId: extensionId,
      });
      this.realtime.publish([extension.visit.hostUserId, actor.id]);
      return { success: true, rejected: true };
    }

    if (extension.workflowStage !== 'HOST_REVIEW') {
      throw new ConflictException(
        'Only a host-applied extension can be sent for higher approval',
      );
    }
    await this.prisma.$transaction(async (transaction) => {
      const updated = await transaction.visitTimeExtensionRequest.updateMany({
        where: {
          id: extensionId,
          status: extension.status,
          workflowStage: 'HOST_REVIEW',
        },
        data: {
          status: 'PENDING_APPROVAL',
          workflowStage: 'HOD_REVIEW',
        },
      });
      if (updated.count !== 1) {
        throw new ConflictException('This extension was already handled');
      }
      await transaction.visitDepartmentAccess.update({
        where: { id: extension.departmentAccessId },
        data: {
          expectedDepartureAt: extension.currentDepartureAt,
          overstayFlaggedAt: null,
        },
      });
      await transaction.visit.update({
        where: { id: extension.visitId },
        data: {
          expectedDepartureAt:
            extension.currentMainGateDepartureAt ??
            extension.visit.expectedDepartureAt,
          mainGateOverstayFlaggedAt: null,
        },
      });
      await transaction.visitActivityLog.create({
        data: {
          visitId: extension.visitId,
          actorUserId: actor.id,
          eventType: 'visit.extension.escalated',
          summary: 'Guard sent the extension for HOD approval',
          metadata: { extensionId },
        },
      });
    });
    await this.notifications.markExtensionNotificationRead(
      extensionId,
      actor.id,
    );

    const [departmentHeads, guardRecipients] = await Promise.all([
      this.access.departmentApproverIds(extension.visit.departmentId),
      this.extensionGuardRecipients(
        extension.departmentAccess.departmentId,
        extension.departmentAccess.locationId,
        extension.visit.mainGateLocationId,
      ),
    ]);
    const guards = Array.from(new Set([...guardRecipients, actor.id]));
    await Promise.all([
      this.notifications.notify([extension.visit.hostUserId], {
        category: 'visit.extension.host_confirmation',
        title: 'Higher approval confirmation required',
        message: `The guard sent ${extension.visit.visitorName}'s departure extension for higher approval. Confirm once approval is received, or reject it. The original departure time remains active until the guard completes it.`,
        visitId: extension.visitId,
        entityType: 'VisitTimeExtensionRequest',
        entityId: extensionId,
      }),
      this.notifications.notify(departmentHeads, {
        category: 'visit.extension.hod_alert',
        title: 'Visitor extension sent for higher approval',
        message: `A guard sent ${extension.visit.visitorName}'s departure extension for higher approval. The host will confirm whether approval was received.`,
        visitId: extension.visitId,
        entityType: 'VisitTimeExtensionRequest',
        entityId: extensionId,
      }),
      this.notifications.notify(guards, {
        category: 'visit.extension.guard_ack',
        title: 'Extension sent for higher approval',
        message: `${extension.visit.visitorName}'s extension is awaiting higher approval. You may manually approve it by recording the approval method, or reject it.`,
        visitId: extension.visitId,
        entityType: 'VisitTimeExtensionRequest',
        entityId: extensionId,
      }),
    ]);
    this.realtime.publish([
      actor.id,
      extension.visit.hostUserId,
      ...departmentHeads,
      ...guards,
    ]);
    return { success: true, awaitingHostConfirmation: true };
  }

  async hostExtensionDecision(
    extensionId: string,
    actor: AuthenticatedUser,
    dto: ExtensionHostDecisionDto,
  ) {
    const extension =
      await this.prisma.visitTimeExtensionRequest.findUnique({
        where: { id: extensionId },
        include: { visit: true },
      });
    if (!extension) throw new NotFoundException('Extension request not found');
    if (extension.visit.hostUserId !== actor.id) {
      throw new ForbiddenException('Only the visitor host can decide');
    }
    const awaitingHostConfirmation =
      extension.workflowStage === 'HOST_CONFIRMATION' ||
      extension.workflowStage === 'HOD_REVIEW';
    if (extension.status !== 'PENDING_APPROVAL' || !awaitingHostConfirmation) {
      throw new ConflictException('This extension is not awaiting confirmation');
    }
    const isEscalatedByGuard = extension.workflowStage === 'HOD_REVIEW';

    const departmentAccess =
      await this.prisma.visitDepartmentAccess.findUniqueOrThrow({
        where: { id: extension.departmentAccessId },
        select: { departmentId: true, locationId: true },
      });
    const guards = await this.extensionGuardRecipients(
      departmentAccess.departmentId,
      departmentAccess.locationId,
      extension.visit.mainGateLocationId,
    );
    if (dto.decision === 'REJECT') {
      await this.prisma.$transaction(async (transaction) => {
        const updated = await transaction.visitTimeExtensionRequest.updateMany({
          where: {
            id: extensionId,
            status: 'PENDING_APPROVAL',
            workflowStage: extension.workflowStage,
          },
          data: {
            status: 'REJECTED',
            workflowStage: 'COMPLETE',
            decisionReason: 'Rejected by host',
          },
        });
        if (updated.count !== 1) {
          throw new ConflictException('This extension was already decided');
        }
        await transaction.visitDepartmentAccess.update({
          where: { id: extension.departmentAccessId },
          data: {
            expectedDepartureAt: extension.currentDepartureAt,
            overstayFlaggedAt: null,
          },
        });
        await transaction.visit.update({
          where: { id: extension.visitId },
          data: {
            expectedDepartureAt:
              extension.currentMainGateDepartureAt ??
              extension.visit.expectedDepartureAt,
            mainGateOverstayFlaggedAt: null,
          },
        });
        await transaction.visitActivityLog.create({
          data: {
            visitId: extension.visitId,
            actorUserId: actor.id,
            eventType: 'visit.extension.rejected',
            summary: 'Host rejected the extension',
            metadata: { extensionId },
          },
        });
      });
      await this.notifications.markExtensionNotificationRead(
        extensionId,
        actor.id,
      );
      await this.notifications.notify(guards, {
        category: 'visit.extension.host_rejected',
        title: 'Host rejected the extension',
        message: `${extension.visit.visitorName}'s departure time remains unchanged.`,
        visitId: extension.visitId,
        entityType: 'VisitTimeExtensionRequest',
        entityId: extensionId,
      });
      this.realtime.publish([...guards, actor.id]);
      return { success: true, rejected: true };
    }

    await this.prisma.$transaction(async (transaction) => {
      const updated = await transaction.visitTimeExtensionRequest.updateMany({
        where: {
          id: extensionId,
          status: 'PENDING_APPROVAL',
          workflowStage: extension.workflowStage,
        },
        data: { workflowStage: 'GUARD_ACK' },
      });
      if (updated.count !== 1) {
        throw new ConflictException('This extension was already decided');
      }
      if (!isEscalatedByGuard) {
        await transaction.visitDepartmentAccess.update({
          where: { id: extension.departmentAccessId },
          data: {
            expectedDepartureAt: extension.requestedDepartureAt,
            overstayFlaggedAt: null,
          },
        });
      }
      if (
        !isEscalatedByGuard &&
        extension.requestedDepartureAt >
          (extension.currentMainGateDepartureAt ??
            extension.visit.expectedDepartureAt ??
            extension.visit.checkedInAt ??
            extension.visit.createdAt)
      ) {
        await transaction.visit.update({
          where: { id: extension.visitId },
          data: {
            expectedDepartureAt: extension.requestedDepartureAt,
            mainGateOverstayFlaggedAt: null,
          },
        });
      }
      await transaction.visitActivityLog.create({
        data: {
          visitId: extension.visitId,
          actorUserId: actor.id,
          eventType: 'visit.extension.host_confirmed',
          summary: 'Host confirmed the extension',
          metadata: { extensionId },
        },
      });
    });
    await this.notifications.markExtensionNotificationRead(
      extensionId,
      actor.id,
    );
    await this.notifications.notify(guards, {
      category: 'visit.extension.guard_ack',
      title: isEscalatedByGuard
        ? 'Host confirmed higher approval'
        : 'Host confirmed the extension',
      message: isEscalatedByGuard
        ? `The host confirmed HOD approval and that the HOD emailed you about ${extension.visit.visitorName}'s extension. The original departure time remains active until you mark done; reject to keep it unchanged.`
        : `${extension.visit.visitorName}'s departure time has been extended. Mark done or reject the request.`,
      visitId: extension.visitId,
      entityType: 'VisitTimeExtensionRequest',
      entityId: extensionId,
    });
    this.realtime.publish([...guards, actor.id]);
    return { success: true, awaitingGuardAcknowledgement: true };
  }

  private async assertExtensionGuard(
    actor: AuthenticatedUser,
    extension: {
      visit: { mainGateLocationId: string };
      departmentAccess: { departmentId: string };
    },
  ) {
    const duty = await this.access.dutyContext(actor);
    if (!duty.isGuard || !duty.active) {
      throw new ForbiddenException('An active guard duty session is required');
    }
    if (duty.active.locationType === 'DEPARTMENT_GATE') {
      await this.access.assertDepartmentOperation(
        actor,
        extension.departmentAccess.departmentId,
        duty.active.locationId,
      );
      return;
    }
    await this.access.assertMainGateOperation(
      actor,
      duty.active.locationId,
      extension.visit.mainGateLocationId,
    );
  }

  private async departmentGuardRecipients(
    departmentId: string,
    locationId: string,
  ): Promise<string[]> {
    const [onDuty, location] = await Promise.all([
      this.access.departmentGateApproverIds(departmentId),
      this.prisma.location.findUnique({
        where: { id: locationId },
        select: { departmentId: true },
      }),
    ]);
    const assigned = await this.prisma.userRoleAssignment.findMany({
      where: {
        isActive: true,
        OR: [
          { locationId },
          ...(location?.departmentId
            ? [{ departmentId: location.departmentId }]
            : []),
        ],
        role: {
          isActive: true,
          code: { in: ['DEPARTMENT_GATE_GUARD', 'MULTI_GATE_GUARD'] },
        },
        user: { status: 'ACTIVE', deletedAt: null },
      },
      distinct: ['userId'],
      select: { userId: true },
    });
    return Array.from(
      new Set([...onDuty, ...assigned.map((assignment) => assignment.userId)]),
    );
  }

  private async extensionGuardRecipients(
    departmentId: string,
    locationId: string,
    mainGateLocationId: string,
  ): Promise<string[]> {
    const [departmentGuards, mainGateGuards] = await Promise.all([
      this.departmentGuardRecipients(departmentId, locationId),
      this.access.mainGateApproverIds(mainGateLocationId),
    ]);
    return Array.from(new Set([...departmentGuards, ...mainGateGuards]));
  }

  async decideExtension(
    extensionId: string,
    actor: AuthenticatedUser,
    dto: ExtensionDecisionDto,
  ) {
    const extension = await this.prisma.visitTimeExtensionRequest.findUnique({
      where: { id: extensionId },
      include: {
        visit: true,
        departmentAccess: {
          select: { id: true, departmentId: true, locationId: true },
        },
      },
    });
    if (!extension) throw new NotFoundException('Extension request not found');
    if (extension.status !== 'PENDING_APPROVAL') {
      throw new ConflictException('This extension was already decided');
    }

    const reviewerRole = await this.extensionReviewerRole(actor, extension);

    if (dto.decision === 'REJECT') {
      if (
        extension.workflowStage !== 'HOD_REVIEW' &&
        extension.workflowStage !== 'LEGACY'
      ) {
        throw new ConflictException(
          'This extension is not awaiting reviewer approval',
        );
      }
      if (!actor.permissions.includes('visits.extension.reject')) {
        throw new ForbiddenException('You cannot reject extensions');
      }
      await this.prisma.$transaction(async (transaction) => {
        const updated = await transaction.visitTimeExtensionRequest.updateMany({
          where: {
            id: extensionId,
            status: 'PENDING_APPROVAL',
            workflowStage: extension.workflowStage,
          },
          data: {
            status: 'REJECTED',
            workflowStage: 'COMPLETE',
            decisionReason: dto.reason?.trim() || null,
            ...(reviewerRole === 'MAIN_GATE'
              ? {
                  mainGateDecidedByUserId: actor.id,
                  mainGateDecidedAt: new Date(),
                }
              : {
                  departmentDecidedByUserId: actor.id,
                  departmentDecidedAt: new Date(),
                }),
          },
        });
        if (updated.count === 0) {
          throw new ConflictException('This extension was already decided');
        }
        await transaction.visitActivityLog.create({
          data: {
            visitId: extension.visitId,
            actorUserId: actor.id,
            eventType: 'visit.extension.rejected',
            summary: 'Extension request rejected',
          },
        });
      });
      await this.notifications.notify([extension.requestedByUserId], {
        category: 'visit.extension.rejected',
        title: 'Extension rejected',
        message: `Your extension request for ${extension.visit.visitorName} was rejected.`,
        visitId: extension.visitId,
      });
      await this.notifications.markExtensionNotificationRead(
        extensionId,
        actor.id,
      );
      const recipients = new Set([
        extension.requestedByUserId,
        extension.visit.hostUserId,
        ...(await this.access.departmentApproverIds(
          extension.visit.departmentId,
        )),
        ...(await this.access.departmentGateApproverIds(
          extension.visit.departmentId,
        )),
      ]);
      if (extension.workflowStage === 'HOD_REVIEW') {
        const rejectionGuards = await this.departmentGuardRecipients(
          extension.departmentAccess.departmentId,
          extension.departmentAccess.locationId,
        );
        await this.notifications.notify(rejectionGuards, {
          category: 'visit.extension.hod_rejected',
          title: 'HOD rejected the extension',
          message: `${extension.visit.visitorName}'s departure time remains unchanged.`,
          visitId: extension.visitId,
          entityType: 'VisitTimeExtensionRequest',
          entityId: extensionId,
        });
        rejectionGuards.forEach((userId) => recipients.add(userId));
      }
      if (extension.requiresMainGateApproval) {
        const gateApprovers = await this.access.mainGateApproverIds(
          extension.visit.mainGateLocationId,
        );
        gateApprovers.forEach((userId) => recipients.add(userId));
      }
      this.realtime.publish([...recipients]);
      return { success: true };
    }

    if (!actor.permissions.includes('visits.extension.approve')) {
      throw new ForbiddenException('You cannot approve extensions');
    }
    if (extension.workflowStage === 'HOD_REVIEW') {
      if (reviewerRole !== 'DEPARTMENT') {
        throw new ForbiddenException(
          'Only a department reviewer can approve this extension',
        );
      }
      return this.applyExtension(
        extension.id,
        actor,
        dto.reason ?? null,
        reviewerRole,
      );
    }
    if (extension.workflowStage !== 'LEGACY') {
      throw new ConflictException(
        'This extension is not awaiting reviewer approval',
      );
    }
    return this.applyExtension(
      extension.id,
      actor,
      dto.reason ?? null,
      reviewerRole,
    );
  }

  private async extensionReviewerRole(
    actor: AuthenticatedUser,
    extension: {
      visit: { departmentId: string; mainGateLocationId: string };
      departmentAccess: { departmentId: string };
      requiresMainGateApproval: boolean;
    },
  ): Promise<'DEPARTMENT' | 'MAIN_GATE'> {
    if (this.access.isGlobal(actor)) return 'DEPARTMENT';

    const departmentIds = await this.access.departmentIdsFor(actor);
    if (departmentIds.includes(extension.departmentAccess.departmentId)) {
      return 'DEPARTMENT';
    }

    if (
      extension.requiresMainGateApproval &&
      (await this.isMainGateActor(actor, extension.visit.mainGateLocationId))
    ) {
      return 'MAIN_GATE';
    }

    throw new ForbiddenException(
      'You cannot decide this extension for the department or main gate',
    );
  }

  /** Super Admin, an assigned main gate user, or a guard on main gate duty. */
  private async isMainGateActor(
    actor: AuthenticatedUser,
    mainGateLocationId: string,
  ): Promise<boolean> {
    if (this.access.isGlobal(actor)) return true;
    const duty = await this.access.dutyContext(actor);
    if (duty.isGuard && duty.active) {
      return (
        duty.active.locationType === 'MAIN_GATE' &&
        duty.active.locationId === mainGateLocationId &&
        duty.categories.includes('MAIN_GATE')
      );
    }
    return this.access.assignedLocationIds(actor).includes(mainGateLocationId);
  }

  private async applyExtension(
    extensionId: string,
    actor: AuthenticatedUser,
    reason: string | null,
    reviewerRole: 'DEPARTMENT' | 'MAIN_GATE',
  ) {
    const extension =
      await this.prisma.visitTimeExtensionRequest.findUniqueOrThrow({
        where: { id: extensionId },
        include: {
          visit: true,
          departmentAccess: {
            select: { departmentId: true, locationId: true },
          },
        },
      });
    await this.prisma.$transaction(async (transaction) => {
      const updated = await transaction.visitTimeExtensionRequest.updateMany({
        where: {
          id: extensionId,
          status: 'PENDING_APPROVAL',
          workflowStage: extension.workflowStage,
        },
        data: {
          status: 'APPROVED',
          workflowStage: 'COMPLETE',
          decisionReason: reason,
          ...(reviewerRole === 'MAIN_GATE'
            ? {
                mainGateDecidedByUserId: actor.id,
                mainGateDecidedAt: new Date(),
              }
            : {
                departmentDecidedByUserId: actor.id,
                departmentDecidedAt: new Date(),
              }),
        },
      });
      if (updated.count === 0) {
        throw new ConflictException('This extension was already decided');
      }
      await transaction.visitDepartmentAccess.update({
        where: { id: extension.departmentAccessId },
        data: {
          expectedDepartureAt: extension.requestedDepartureAt,
          overstayFlaggedAt: null,
        },
      });
      if (
        extension.visit.expectedDepartureAt &&
        extension.requestedDepartureAt > extension.visit.expectedDepartureAt
      ) {
        await transaction.visit.update({
          where: { id: extension.visitId },
          data: {
            expectedDepartureAt: extension.requestedDepartureAt,
            mainGateOverstayFlaggedAt: null,
          },
        });
      }
      await transaction.visitActivityLog.create({
        data: {
          visitId: extension.visitId,
          actorUserId: actor.id,
          eventType: 'visit.extension.approved',
          summary: `Extension approved until ${extension.requestedDepartureAt.toISOString()}`,
          metadata: { extensionId },
        },
      });
    });

    await this.notifications.markExtensionNotificationRead(
      extensionId,
      actor.id,
    );
    const guards = await this.extensionGuardRecipients(
      extension.departmentAccess.departmentId,
      extension.departmentAccess.locationId,
      extension.visit.mainGateLocationId,
    );
    const approvalRecipients = new Set([
      extension.visit.hostUserId,
      extension.requestedByUserId,
      ...guards,
    ]);
    await this.notifications.notify([...approvalRecipients], {
      category: 'visit.extension.approved',
      title: 'Extension approved and applied',
      message: `More time was approved and applied for ${extension.visit.visitorName}.`,
      visitId: extension.visitId,
      entityType: 'VisitTimeExtensionRequest',
      entityId: extensionId,
    });
    await this.audit(actor.id, 'visit.extension.approved', extension.visitId, {
      extensionId,
    });
    const recipients = new Set([
      ...approvalRecipients,
      ...guards,
      ...(await this.access.departmentApproverIds(
        extension.visit.departmentId,
      )),
      ...(await this.access.departmentGateApproverIds(
        extension.visit.departmentId,
      )),
    ]);
    if (extension.requiresMainGateApproval) {
      const gateApprovers = await this.access.mainGateApproverIds(
        extension.visit.mainGateLocationId,
      );
      gateApprovers.forEach((userId) => recipients.add(userId));
    }
    this.realtime.publish([...recipients]);
    return { success: true, awaitingMainGateApproval: false };
  }

  /* ------------------------------------------------------------------ *
   * Another department access
   * ------------------------------------------------------------------ */

  async createAccessLinkForVisit(visitId: string, actor: AuthenticatedUser) {
    const visit = await this.findVisibleVisit(visitId, actor);
    if (visit.visitType === 'SHORT') {
      throw new ForbiddenException(
        'Short visits cannot request access to another department',
      );
    }
    if (visit.status !== 'CHECKED_IN') {
      throw new ConflictException(
        'Only an active visit can request more access',
      );
    }
    const link = await this.createAccessLink(visitId);
    const sent = await this.notifications.sendEmail(
      visit.visitorEmail,
      'Request access to another department',
      `Use this secure link to request access to another department during your visit ${visit.visitNumber}:\n${link.url}`,
    );
    return { ...link, emailSent: sent };
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  private async createAccessLink(visitId: string) {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + ACCESS_LINK_TTL_MS);
    await this.prisma.visitAccessLink.create({
      data: { visitId, tokenHash: this.hash(token), expiresAt },
    });
    const frontendUrl = this.config.get<string>('FRONTEND_URL') ?? '';
    const url = frontendUrl
      ? new URL(`/visit-access/${token}`, frontendUrl).toString()
      : `/visit-access/${token}`;
    return { url, expiresAt };
  }

  private async findAccessLink(token: string) {
    const link = await this.prisma.visitAccessLink.findUnique({
      where: { tokenHash: this.hash(token) },
      include: {
        visit: {
          include: {
            host: { select: { id: true, fullName: true } },
            department: { select: { id: true, name: true } },
            departmentAccesses: {
              select: {
                departmentId: true,
                status: true,
                allowReentry: true,
              },
            },
          },
        },
      },
    });
    if (!link || link.revokedAt || link.expiresAt < new Date()) {
      throw new NotFoundException(
        'This visitor link is invalid or has expired',
      );
    }
    if (link.visit.status !== 'CHECKED_IN') {
      throw new ConflictException('This visit is no longer active');
    }
    if (link.visit.visitType === 'SHORT') {
      throw new ForbiddenException(
        'Short visits cannot request access to another department',
      );
    }
    return link;
  }

  async publicAccessInfo(token: string) {
    const link = await this.findAccessLink(token);
    const [departments, locations, hosts] = await Promise.all([
      this.departments(),
      this.prisma.location.findMany({
        where: {
          deletedAt: null,
          isActive: true,
          departmentId: { not: null },
          locationType: { code: { notIn: ['MAIN_GATE', 'DEPARTMENT_GATE'] } },
        },
        orderBy: { name: 'asc' },
        take: 300,
        select: { id: true, name: true, departmentId: true },
      }),
      this.prisma.user.findMany({
        where: {
          status: 'ACTIVE',
          deletedAt: null,
          OR: [
            { employeeProfile: { departmentId: { not: null } } },
            {
              headedDepartments: { some: { isActive: true, deletedAt: null } },
            },
            {
              inchargeLocations: {
                some: {
                  isActive: true,
                  deletedAt: null,
                  departmentId: { not: null },
                },
              },
            },
            {
              roleAssignments: {
                some: {
                  isActive: true,
                  departmentId: { not: null },
                },
              },
            },
          ],
        },
        orderBy: { fullName: 'asc' },
        take: 500,
        select: {
          id: true,
          fullName: true,
          employeeProfile: { select: { departmentId: true } },
          headedDepartments: {
            where: { isActive: true, deletedAt: null },
            select: { id: true },
          },
          inchargeLocations: {
            where: {
              isActive: true,
              deletedAt: null,
              departmentId: { not: null },
            },
            select: { departmentId: true },
          },
          roleAssignments: {
            where: { isActive: true, departmentId: { not: null } },
            select: { departmentId: true },
          },
        },
      }),
    ]);
    const activeDepartmentIds = Array.from(
      new Set(
        (link.visit.departmentAccesses ?? [])
          .filter(
            (access) =>
              ['PENDING_APPROVAL', 'APPROVED', 'INSIDE'].includes(
                access.status,
              ) ||
              (access.status === 'EXITED' && access.allowReentry),
          )
          .map((access) => access.departmentId),
      ),
    );
    return {
      visitNumber: link.visit.visitNumber,
      visitorName: link.visit.visitorName,
      hostName: link.visit.host.fullName,
      department: link.visit.department,
      expectedDepartureAt: link.visit.expectedDepartureAt,
      accessUntil: link.expiresAt,
      activeDepartmentIds,
      departments,
      locations,
      hosts: hosts.map((host) => ({
        id: host.id,
        fullName: host.fullName,
        departmentIds: Array.from(
          new Set(
            [
              host.employeeProfile?.departmentId,
              ...host.headedDepartments.map((department) => department.id),
              ...host.inchargeLocations.map(
                (location) => location.departmentId,
              ),
              ...host.roleAssignments.map(
                (assignment) => assignment.departmentId,
              ),
            ].filter((departmentId): departmentId is string =>
              Boolean(departmentId),
            ),
          ),
        ),
      })),
    };
  }

  async grantDepartmentAccess(
    visitId: string,
    actor: AuthenticatedUser,
    dto: DepartmentAccessGrantDto,
  ) {
    const visit = await this.findVisibleVisit(visitId, actor);
    if (visit.visitType === 'SHORT') {
      throw new ForbiddenException(
        'Short visits cannot receive access to another department',
      );
    }
    if (visit.status !== 'CHECKED_IN') {
      throw new ConflictException('Only an active visit can receive access');
    }
    if (
      dto.departmentId === visit.departmentId &&
      visit.departmentAccesses.every(
        (item) => item.departmentId === visit.departmentId,
      )
    ) {
      throw new ConflictException('Select a different department');
    }
    const department = await this.prisma.department.findFirst({
      where: { id: dto.departmentId, deletedAt: null, isActive: true },
      select: { id: true, name: true, headUserId: true },
    });
    if (!department) throw new NotFoundException('Department not found');
    const location = await this.prisma.location.findFirst({
      where: {
        id: dto.locationId,
        departmentId: department.id,
        deletedAt: null,
        isActive: true,
        locationType: { code: { notIn: ['MAIN_GATE', 'DEPARTMENT_GATE'] } },
      },
      select: { id: true, name: true },
    });
    if (!location) {
      throw new ConflictException(
        'The destination location does not belong to the selected department',
      );
    }

    const duty = await this.access.dutyContext(actor);
    const currentVisitHostIds = new Set<string>([
      visit.hostUserId,
      ...visit.meetings.map((meeting) => meeting.hostUserId),
      ...visit.departmentAccesses
        .filter(
          (access) =>
            Boolean(access.hostUserId) &&
            ['APPROVED', 'INSIDE', 'EXITED'].includes(access.status),
        )
        .map((access) => access.hostUserId as string),
    ]);
    const isHost = currentVisitHostIds.has(actor.id);
    const isGuard =
      duty.isGuard && !isHost && !this.access.isGlobal(actor);
    if (!isHost && !isGuard && !this.access.isGlobal(actor)) {
      throw new ForbiddenException(
        'Only a current or previous meeting host or an on-duty main gate guard can grant access',
      );
    }
    if (isGuard) {
      if (!duty.active || duty.active.locationType !== 'MAIN_GATE') {
        throw new ForbiddenException(
          'Start your duty at a main gate before granting access',
        );
      }
      await this.access.assertMainGateOperation(
        actor,
        duty.active.locationId,
        visit.mainGateLocationId,
      );
      if (!dto.approvalContactUserId || !dto.approvalMedium) {
        throw new BadRequestException(
          'Record the host who approved access and the communication method',
        );
      }
    }

    const requestedDeparture = new Date(dto.expectedDepartureAt);
    if (
      Number.isNaN(requestedDeparture.getTime()) ||
      requestedDeparture <= new Date()
    ) {
      throw new BadRequestException('Enter a departure time in the future');
    }
    const validateDepartmentHost = async (userId: string) => {
      const host = await this.prisma.user.findFirst({
        where: {
          id: userId,
          status: 'ACTIVE',
          deletedAt: null,
          OR: [
            { employeeProfile: { departmentId: department.id } },
            { headedDepartments: { some: { id: department.id } } },
            { inchargeLocations: { some: { departmentId: department.id } } },
            {
              roleAssignments: {
                some: { isActive: true, departmentId: department.id },
              },
            },
          ],
        },
        select: { id: true, fullName: true },
      });
      if (!host) {
        throw new ConflictException(
          'The selected host does not belong to this department',
        );
      }
      return host;
    };
    const validateApprovalHost = async (userId: string) => {
      if (currentVisitHostIds.has(userId)) {
        const currentHost = await this.prisma.user.findFirst({
          where: { id: userId, status: 'ACTIVE', deletedAt: null },
          select: { id: true, fullName: true },
        });
        if (currentHost) return currentHost;
      }
      return validateDepartmentHost(userId);
    };
    if (dto.hostUserId) await validateDepartmentHost(dto.hostUserId);
    const approvalContact = dto.approvalContactUserId
      ? await validateApprovalHost(dto.approvalContactUserId)
      : null;
    if (dto.approvalMedium === 'OTHER' && !dto.approvalNote?.trim()) {
      throw new BadRequestException(
        'Describe the other communication method',
      );
    }
    const existing = await this.prisma.visitDepartmentAccess.findFirst({
      where: {
        visitId,
        departmentId: department.id,
        OR: [
          { status: { in: ['PENDING_APPROVAL', 'APPROVED', 'INSIDE'] } },
          { status: 'EXITED', allowReentry: true },
        ],
      },
    });
    if (existing) {
      throw new ConflictException(
        existing.status === 'EXITED'
          ? 'Use the existing temporary-return permission for this department'
          : 'This visit already has active access to the selected department',
      );
    }

    const approvedByUserId = isGuard ? approvalContact!.id : actor.id;
    const approvedByName = isGuard
      ? approvalContact!.fullName
      : actor.fullName;

    const access = await this.prisma.$transaction(async (transaction) => {
      const created = await transaction.visitDepartmentAccess.create({
        data: {
          visitId,
          departmentId: department.id,
          locationId: location.id,
          hostUserId: dto.hostUserId ?? null,
          approvalContactUserId: isGuard ? approvalContact!.id : null,
          approvalMedium: isGuard ? dto.approvalMedium : null,
          approvalNote: isGuard ? dto.approvalNote?.trim() || null : null,
          status: 'APPROVED',
          purpose: dto.purpose.trim(),
          expectedDepartureAt: requestedDeparture,
          requestedByUserId: actor.id,
          approvedByUserId,
          approvedAt: new Date(),
        },
      });
      if (
        visit.expectedDepartureAt &&
        requestedDeparture > visit.expectedDepartureAt
      ) {
        await transaction.visit.update({
          where: { id: visitId },
          data: {
            expectedDepartureAt: requestedDeparture,
            mainGateOverstayFlaggedAt: null,
          },
        });
      }
      await transaction.visitActivityLog.create({
        data: {
          visitId,
          actorUserId: actor.id,
          eventType: 'visit.access.directly_granted',
          summary: isGuard
            ? `Direct access to ${department.name} granted (approved by ${approvedByName})`
            : `Access to ${department.name} assigned and approved by ${approvedByName}`,
          metadata: {
            departmentAccessId: created.id,
            approvedByHostUserId: approvedByUserId,
            approvedByHostName: approvedByName,
            ...(isGuard
              ? {
                  recordedByGuardUserId: actor.id,
                  recordedByGuardName: actor.fullName,
                  approvalMedium: dto.approvalMedium,
                  ...(dto.approvalNote?.trim()
                    ? { approvalNote: dto.approvalNote.trim() }
                    : {}),
                }
              : {}),
          },
        },
      });
      return created;
    });
    const [assignedGuards, departmentGateGuards] = await Promise.all([
      this.access.usersAssignedToLocation(location.id),
      this.access.departmentGateApproverIds(department.id),
    ]);
    const gateGuards = Array.from(
      new Set([...assignedGuards, ...departmentGateGuards]),
    );
    const recipients = [
      visit.hostUserId,
      ...(dto.hostUserId ? [dto.hostUserId] : []),
      ...gateGuards,
    ];
    await this.notifications.notify(recipients, {
      category: 'visit.access.approved',
      title: 'Visitor access granted',
      message: `${visit.visitorName} is authorised for ${department.name}.`,
      visitId,
    });
    this.realtime.publish([...new Set([actor.id, ...recipients])]);
    await this.audit(actor.id, 'visit.access.directly_granted', visitId, {
      departmentAccessId: access.id,
      departmentId: department.id,
      approvedByUserId,
    });
    return { success: true, accessId: access.id };
  }

  async publicAccessRequest(token: string, dto: PublicVisitAccessDto) {
    const link = await this.findAccessLink(token);
    const visit = link.visit;

    const department = await this.prisma.department.findFirst({
      where: { id: dto.departmentId, deletedAt: null, isActive: true },
      select: { id: true, name: true, headUserId: true },
    });
    if (!department) throw new NotFoundException('Department not found');
    if (department.id === visit.departmentId) {
      throw new ConflictException('Select a different department');
    }
    const location = await this.prisma.location.findFirst({
      where: {
        id: dto.locationId,
        departmentId: department.id,
        deletedAt: null,
        isActive: true,
      },
      select: { id: true, name: true },
    });
    if (!location) {
      throw new ConflictException(
        'The destination location does not belong to the selected department',
      );
    }
    if (dto.hostUserId) {
      const host = await this.prisma.user.findFirst({
        where: {
          id: dto.hostUserId,
          status: 'ACTIVE',
          deletedAt: null,
          OR: [
            { employeeProfile: { departmentId: department.id } },
            { headedDepartments: { some: { id: department.id } } },
            { inchargeLocations: { some: { departmentId: department.id } } },
            {
              roleAssignments: {
                some: { isActive: true, departmentId: department.id },
              },
            },
          ],
        },
        select: { id: true },
      });
      if (!host) {
        throw new ConflictException(
          'The selected host does not belong to this department',
        );
      }
    }
    const requested = new Date(dto.expectedDepartureAt);
    if (Number.isNaN(requested.getTime()) || requested <= new Date()) {
      throw new BadRequestException('Request a departure time in the future');
    }
    const requestedMainGateExit = dto.expectedMainGateExitAt
      ? new Date(dto.expectedMainGateExitAt)
      : null;
    const requiresMainGateApproval =
      visit.expectedDepartureAt !== null &&
      requested > visit.expectedDepartureAt;
    if (requiresMainGateApproval) {
      if (!requestedMainGateExit) {
        throw new BadRequestException(
          'Enter the expected main gate exit time for this extension',
        );
      }
      if (requestedMainGateExit < requested) {
        throw new BadRequestException(
          'The main gate exit must be later than the department departure',
        );
      }
    }

    const existing = await this.prisma.visitDepartmentAccess.findFirst({
      where: {
        visitId: visit.id,
        departmentId: department.id,
        OR: [
          { status: { in: ['PENDING_APPROVAL', 'APPROVED', 'INSIDE'] } },
          { status: 'EXITED', allowReentry: true },
        ],
      },
    });
    if (existing) {
      throw new ConflictException(
        'This visit already has access to the selected department',
      );
    }

    const access = await this.prisma.visitDepartmentAccess.create({
      data: {
        visitId: visit.id,
        departmentId: department.id,
        locationId: location.id,
        hostUserId: dto.hostUserId ?? null,
        status: 'PENDING_APPROVAL',
        purpose: dto.purpose.trim(),
        returnToOriginal: dto.returnToOriginal ?? false,
        requiresMainGateApproval,
        expectedDepartureAt: requested,
        requestedMainGateExitAt: requestedMainGateExit,
      },
    });
    await this.prisma.visitActivityLog.create({
      data: {
        visitId: visit.id,
        eventType: 'visit.access.requested',
        summary: `Visitor requested access to ${department.name}`,
        metadata: {
          departmentAccessId: access.id,
          ...(requestedMainGateExit
            ? { requestedMainGateExitAt: requestedMainGateExit.toISOString() }
            : {}),
        },
      },
    });

    const approvers = dto.hostUserId
      ? [dto.hostUserId]
      : await this.access.departmentApproverIds(department.id);
    const mainGateApprovers = await this.access.mainGateApproverIds(
      visit.mainGateLocationId,
    );
    await this.notifications.notify(approvers, {
      category: 'visit.access.requested',
      title: dto.hostUserId
        ? 'Visitor requested your department'
        : 'Another department access requested',
      message: `${visit.visitorName} asked for access to ${department.name}.`,
      visitId: visit.id,
      entityType: 'VisitDepartmentAccess',
      entityId: access.id,
    });
    await this.notifications.notify(mainGateApprovers, {
      category: 'visit.access.guard_review',
      title: 'Visitor department access decision needed',
      message: `${visit.visitorName} requested access to ${department.name}. Approve only after recording who approved it and the method.`,
      visitId: visit.id,
      entityType: 'VisitDepartmentAccess',
      entityId: access.id,
    });
    if (approvers.length) {
      const approverUsers = await this.prisma.user.findMany({
        where: { id: { in: approvers }, status: 'ACTIVE', deletedAt: null },
        select: { email: true },
      });
      await Promise.all(
        approverUsers.map((approver) =>
          this.notifications.sendEmail(
            approver.email,
            dto.hostUserId
              ? 'Department visit approval requested'
              : 'Department HOD visit approval requested',
            `${visit.visitorName} (${visit.visitNumber}) requested access to ${department.name}. Review this request in Atithi.`,
          ),
        ),
      );
    }
    this.realtime.publish([
      ...new Set([
        visit.hostUserId,
        ...approvers,
        ...mainGateApprovers,
      ]),
    ]);
    await this.notifications.sendEmail(
      visit.visitorEmail,
      'Your department access request was submitted',
      `Your request to visit ${department.name} was sent for approval.`,
    );
    return {
      success: true,
      accessId: access.id,
      message: dto.hostUserId
        ? 'Your request was sent to the selected host for approval.'
        : 'Your request was sent to the department HOD for approval.',
    };
  }

  async decideDepartmentAccess(
    accessId: string,
    actor: AuthenticatedUser,
    dto: DepartmentAccessDecisionDto,
  ) {
    const access = await this.prisma.visitDepartmentAccess.findUnique({
      where: { id: accessId },
      include: {
        visit: { include: VISIT_INCLUDE },
        department: { select: { id: true, name: true } },
      },
    });
    if (!access) throw new NotFoundException('Department access not found');
    if (access.status !== 'PENDING_APPROVAL') {
      throw new ConflictException('This access request was already decided');
    }
    const visit = access.visit;
    const isMainGateDecision = dto.mainGateApproval === true;

    if (dto.decision === 'REJECT') {
      if (isMainGateDecision) {
        if (access.mainGateApprovedByUserId) {
          throw new ConflictException(
            'This request is not awaiting main gate approval',
          );
        }
        if (!(await this.isMainGateActor(actor, visit.mainGateLocationId))) {
          throw new ForbiddenException(
            'Only the main gate can reject this request',
          );
        }
      } else {
        if (access.approvedByUserId) {
          throw new ConflictException(
            'This request is awaiting main gate approval',
          );
        }
        const departmentApprovers = await this.access.departmentApproverIds(
          access.departmentId,
        );
        const canDecideDepartment = access.hostUserId
          ? access.hostUserId === actor.id
          : departmentApprovers.includes(actor.id);
        if (
          !canDecideDepartment
        ) {
          throw new ForbiddenException(
            access.hostUserId
              ? 'Only the selected destination host can decide this request'
              : 'Only the department HOD can decide this request',
          );
        }
      }
      await this.prisma.$transaction(async (transaction) => {
        const result = await transaction.visitDepartmentAccess.updateMany({
          where: { id: accessId, status: 'PENDING_APPROVAL' },
          data: {
            status: 'REJECTED',
            rejectedByUserId: actor.id,
            rejectedAt: new Date(),
            rejectionReason: dto.reason?.trim() || null,
          },
        });
        if (result.count !== 1) {
          throw new ConflictException(
            'This access request was already decided',
          );
        }
        await transaction.visitActivityLog.create({
          data: {
            visitId: visit.id,
            actorUserId: actor.id,
            eventType: 'visit.access.rejected',
            summary: `Access to ${access.department.name} rejected`,
          },
        });
      });
      await this.notifications.markDepartmentAccessNotificationRead(
        accessId,
        actor.id,
      );
      await this.notifications.notify([visit.hostUserId], {
        category: 'visit.access.rejected',
        title: 'Department access rejected',
        message: `Access to ${access.department.name} for ${visit.visitorName} was rejected.`,
        visitId: visit.id,
      });
      await this.notifications.sendEmail(
        visit.visitorEmail,
        'Your department access request was rejected',
        `Your request to visit ${access.department.name} was rejected.`,
      );
      const recipients = new Set([
        visit.hostUserId,
        ...(access.hostUserId ? [access.hostUserId] : []),
        ...(access.requestedByUserId ? [access.requestedByUserId] : []),
        ...(await this.access.departmentApproverIds(access.departmentId)),
        ...(await this.access.mainGateApproverIds(visit.mainGateLocationId)),
      ]);
      this.realtime.publish([...recipients]);
      return { success: true };
    }

    if (isMainGateDecision) {
      if (access.mainGateApprovedByUserId) {
        throw new ConflictException(
          'This request is not awaiting main gate approval',
        );
      }
      if (!(await this.isMainGateActor(actor, visit.mainGateLocationId))) {
        throw new ForbiddenException(
          'Only the main gate can approve this access request',
        );
      }
      if (!dto.approvalContactName?.trim() || !dto.approvalMedium) {
        throw new BadRequestException(
          'Record who approved this request and the communication method',
        );
      }
      if (
        dto.approvalMedium === 'OTHER' &&
        !dto.approvalNote?.trim()
      ) {
        throw new BadRequestException(
          'Describe the other communication method',
        );
      }
    } else {
      if (access.approvedByUserId) {
        throw new ConflictException(
          'This request is awaiting main gate approval',
        );
      }
      const departmentApprovers = await this.access.departmentApproverIds(
        access.departmentId,
      );
      const canDecideDepartment = access.hostUserId
        ? access.hostUserId === actor.id
        : departmentApprovers.includes(actor.id);
      if (
        !canDecideDepartment
      ) {
        throw new ForbiddenException(
          access.hostUserId
            ? 'Only the selected destination host can decide this request'
            : 'Only the department HOD can decide this request',
        );
      }
    }

    const decidedAt = new Date();
    const decisionData = isMainGateDecision
      ? {
          status: 'APPROVED' as const,
          approvedAt: decidedAt,
          approvalContactUserId: null,
          approvalContactName: dto.approvalContactName!.trim(),
          approvalMedium: dto.approvalMedium!,
          approvalNote: dto.approvalNote?.trim() || null,
          mainGateApprovedByUserId: actor.id,
          mainGateApprovedAt: decidedAt,
        }
      : {
          status: 'APPROVED' as const,
          approvedByUserId: actor.id,
          approvedAt: decidedAt,
        };
    const approvedByName = isMainGateDecision
      ? dto.approvalContactName!.trim()
      : actor.fullName;
    if (access.requiresMainGateApproval && !access.expectedDepartureAt) {
      throw new BadRequestException('This request has no departure time');
    }

    await this.prisma.$transaction(async (transaction) => {
      const result = await transaction.visitDepartmentAccess.updateMany({
        where: { id: accessId, status: 'PENDING_APPROVAL' },
        data: decisionData,
      });
      if (result.count !== 1) {
        throw new ConflictException(
          'This access request was already decided',
        );
      }
      if (access.requiresMainGateApproval) {
        await transaction.visit.update({
          where: { id: visit.id },
          data: {
            expectedDepartureAt:
              access.requestedMainGateExitAt ?? access.expectedDepartureAt!,
            mainGateOverstayFlaggedAt: null,
          },
        });
      }
      await transaction.visitActivityLog.create({
        data: {
          visitId: visit.id,
          actorUserId: actor.id,
          eventType: 'visit.access.approved',
          summary: `Access to ${access.department.name} approved by ${approvedByName}`,
          metadata: {
            departmentAccessId: accessId,
            approvalStage: isMainGateDecision ? 'MAIN_GATE' : 'DEPARTMENT',
            approvedByName,
            ...(isMainGateDecision
              ? {
                  approvalMedium: dto.approvalMedium,
                  ...(dto.approvalNote?.trim()
                    ? { approvalNote: dto.approvalNote.trim() }
                    : {}),
                }
              : {}),
          },
        },
      });
    });

    await this.notifications.markDepartmentAccessNotificationRead(
      accessId,
      actor.id,
    );
    const approvedHostRecipients = [
      visit.hostUserId,
      ...(access.hostUserId ? [access.hostUserId] : []),
    ];
    await this.notifications.notify(approvedHostRecipients, {
      category: 'visit.access.approved',
      title: 'Department access approved',
      message: `${visit.visitorName} may now visit ${access.department.name}.`,
      visitId: visit.id,
    });
    await this.notifications.sendEmail(
      visit.visitorEmail,
      'Your department access request was approved',
      `Your request to visit ${access.department.name} was approved. Show your visitor pass at the department gate.`,
    );
    const [locationGuards, departmentGateGuards] = await Promise.all([
      this.prisma.location
        .findUnique({ where: { id: access.locationId }, select: { id: true } })
        .then((location) =>
          location ? this.access.usersAssignedToLocation(location.id) : [],
        ),
      this.access.departmentGateApproverIds(access.departmentId),
    ]);
    const gateGuards = Array.from(
      new Set([...locationGuards, ...departmentGateGuards]),
    );
    await this.notifications.notify(gateGuards, {
      category: 'visit.access.approved',
      title: 'Approved visitor for your gate',
      message: `${visit.visitorName} is authorised for ${access.department.name}.`,
      visitId: visit.id,
    });
    await this.audit(actor.id, 'visit.access.approved', visit.id, {
      departmentAccessId: accessId,
    });
    const departmentApprovers = await this.access.departmentApproverIds(
      access.departmentId,
    );
    const mainGateApprovers = await this.access.mainGateApproverIds(
      visit.mainGateLocationId,
    );
    this.realtime.publish([
      visit.hostUserId,
      ...(access.hostUserId ? [access.hostUserId] : []),
      ...(access.requestedByUserId ? [access.requestedByUserId] : []),
      ...departmentApprovers,
      ...mainGateApprovers,
      ...gateGuards,
    ]);
    return { success: true };
  }

  /* ------------------------------------------------------------------ *
   * Final checkout
   * ------------------------------------------------------------------ */

  async checkout(visitId: string, actor: AuthenticatedUser, dto: CheckoutDto) {
    const visit = await this.findVisibleVisit(visitId, actor);
    const operation = await this.access.assertMainGateOperation(
      actor,
      undefined,
      visit.mainGateLocationId,
    );
    const gate = operation.gate;
    const checkedOutAt = new Date();
    const temporaryLongStayCheckout =
      visit.visitType === 'LONG' &&
      Boolean(visit.stayEndAt && visit.stayEndAt > checkedOutAt);
    if (visit.status === 'COMPLETED') {
      throw new ConflictException('This visit is already checked out');
    }
    if (visit.status !== 'CHECKED_IN') {
      throw new ConflictException('The visitor is not checked in');
    }

    const blockers: string[] = [];
    const inside = visit.departmentAccesses.find(
      (access) => access.status === 'INSIDE',
    );
    if (inside) {
      blockers.push(
        `Visitor is still inside ${inside.department.name} (${inside.location.name})`,
      );
    }
    const activeMeeting = visit.meetings.find(
      (meeting) => meeting.status === 'IN_PROGRESS',
    );
    if (activeMeeting) blockers.push('A meeting is still in progress');
    if (
      visit.departmentAccesses.some(
        (access) => access.status === 'PENDING_APPROVAL',
      )
    ) {
      blockers.push('A department access request is awaiting approval');
    }
    if (
      visit.extensionRequests.some(
        (extension) => extension.status === 'PENDING_APPROVAL',
      )
    ) {
      blockers.push('An extension request is awaiting approval');
    }

    if (blockers.length) {
      const canOverride =
        Boolean(dto.overrideReason?.trim()) &&
        actor.permissions.includes('visits.override');
      if (!canOverride) {
        throw new HttpException(
          {
            statusCode: HttpStatus.CONFLICT,
            message: dto.overrideReason?.trim()
              ? 'You cannot override this checkout'
              : 'Resolve the open items before checkout',
            blockers,
          },
          HttpStatus.CONFLICT,
        );
      }
    }

    await this.prisma.$transaction(async (transaction) => {
      const result = await transaction.visit.updateMany({
        where: { id: visitId, status: 'CHECKED_IN' },
        data: {
          status: temporaryLongStayCheckout ? 'APPROVED' : 'COMPLETED',
          checkedOutAt,
          checkedOutByUserId: actor.id,
          exitGateLocationId: gate.id,
          overrideReason: blockers.length
            ? (dto.overrideReason ?? '').trim()
            : null,
        },
      });
      if (result.count !== 1) {
        throw new ConflictException('This visit was already checked out');
      }
      if (blockers.length) {
        await transaction.visitDepartmentAccess.updateMany({
          where: { visitId, status: 'INSIDE' },
          data: {
            status: 'EXITED',
            exitAt: new Date(),
            exitByUserId: actor.id,
          },
        });
        await transaction.visitMeeting.updateMany({
          where: { visitId, status: 'IN_PROGRESS' },
          data: {
            status: 'COMPLETED',
            endedAt: new Date(),
            endedByUserId: actor.id,
          },
        });
      }
      if (temporaryLongStayCheckout) {
        await transaction.visitDepartmentAccess.updateMany({
          where: { visitId, status: 'EXITED' },
          data: { allowReentry: true },
        });
      }
      await transaction.visitActivityLog.create({
        data: {
          visitId,
          actorUserId: actor.id,
          guardDutySessionId: operation.dutySessionId,
          locationId: gate.id,
          eventType: 'visit.checked_out',
          summary: temporaryLongStayCheckout
            ? `Visitor temporarily checked out at ${gate.name}`
            : blockers.length
              ? `Final checkout completed with override at ${gate.name}`
              : `Final checkout completed at ${gate.name}`,
          metadata: {
            ...(temporaryLongStayCheckout
              ? { temporaryLongStayCheckout: true }
              : {}),
            ...(blockers.length
              ? { overrideReason: dto.overrideReason, blockers }
              : {}),
          },
        },
      });
    });

    if (!temporaryLongStayCheckout) {
      await this.passes.revoke(visitId);
    }
    await this.notifications.notify([visit.hostUserId], {
      category: temporaryLongStayCheckout
        ? 'visit.checked_out'
        : 'visit.completed',
      title: temporaryLongStayCheckout
        ? 'Visitor temporarily checked out'
        : 'Visitor checked out',
      message: `${visit.visitorName} ${
        temporaryLongStayCheckout ? 'temporarily checked out' : 'checked out'
      } at ${gate.name}.`,
      visitId,
    });
    await this.audit(
      actor.id,
      blockers.length ? 'visit.checkout.override' : 'visit.checked_out',
      visitId,
      {
        exitGateLocationId: gate.id,
        ...(temporaryLongStayCheckout
          ? { temporaryLongStayCheckout: true }
          : {}),
        ...(blockers.length
          ? { overrideReason: dto.overrideReason, blockers }
          : {}),
      },
    );
    return this.detail(visitId, actor);
  }

  /* ------------------------------------------------------------------ *
   * Helpers
   * ------------------------------------------------------------------ */

  private async findVisibleVisit(
    id: string,
    actor: AuthenticatedUser,
  ): Promise<VisitWithRelations> {
    const visibility = await this.access.visibilityWhere(actor);
    const visit = await this.prisma.visit.findFirst({
      where: { id, deletedAt: null, AND: [visibility] },
      include: VISIT_INCLUDE,
    });
    if (!visit) throw new NotFoundException('Visit not found');
    return visit;
  }

  private departmentDutyId(
    duty: Awaited<ReturnType<VisitAccessService['dutyContext']>>,
  ): string | undefined {
    return duty.isGuard &&
      duty.active?.locationType === 'DEPARTMENT_GATE' &&
      duty.categories.includes('DEPARTMENT_GATE')
      ? (duty.active.departmentId ?? undefined)
      : undefined;
  }

  private serialise(visit: VisitWithRelations, departmentId?: string) {
    const now = new Date();
    const rawDisplayStatus = visitDisplayStatus(visit, now, departmentId);
    return {
      ...visit,
      displayStatus:
        departmentId && rawDisplayStatus === 'OVERSTAY'
          ? 'INSIDE_DEPARTMENT'
          : rawDisplayStatus,
      hasPhoto: Boolean(visit.visitorPhotoPath),
      visitorPhotoPath: undefined,
      hasPass: Boolean(visit.pass && !visit.pass.revokedAt),
      pass: visit.pass
        ? { issuedAt: visit.pass.issuedAt, revokedAt: visit.pass.revokedAt }
        : null,
      departmentAccesses: visit.departmentAccesses.map((access) => ({
        ...access,
        host: access.host ?? null,
        requestedBy: access.requestedBy ?? null,
        approvedBy: access.approvedBy ?? null,
        approvalContact: access.approvalContact ?? null,
        rejectedBy: access.rejectedBy ?? null,
        mainGateApprovedBy: access.mainGateApprovedBy ?? null,
        isOverstay:
          !departmentId &&
          access.status === 'INSIDE' &&
          Boolean(access.expectedDepartureAt) &&
          (access.expectedDepartureAt as Date) < now,
      })),
    };
  }

  private async audit(
    actorId: string,
    action: string,
    entityId: string,
    summary: object,
  ) {
    await this.prisma.auditLog.create({
      data: {
        actorId,
        action,
        entityType: 'Visit',
        entityId: entityId.match(/^[0-9a-f-]{36}$/i) ? entityId : null,
        summary,
        ...auditRequestMetadata(),
      },
    });
  }
}
