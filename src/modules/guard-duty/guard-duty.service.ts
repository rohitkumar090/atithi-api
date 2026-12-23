import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { auditRequestMetadata } from '../../common/audit-request-context.js';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  GATE_LOCATION_SELECT,
  GuardAccessService,
  SESSION_INCLUDE,
  serialiseDutySession,
  type DutySessionRow,
  type GateLocationRow,
} from './guard-access.service.js';
import {
  DEPARTMENT_GATE,
  MAIN_GATE,
} from './guard-duty.constants.js';
import type {
  EndDutyDto,
  GuardDutyAuditQueryDto,
  GuardDutyListQueryDto,
  HandoverReasonDto,
  ResolveLocationQrDto,
  RevokeDutySessionDto,
  StartDutyDto,
  TransferDutyDto,
} from './guard-duty.dto.js';
import { LocationQrService } from './location-qr.service.js';

const HANDOVER_INCLUDE = {
  location: { select: GATE_LOCATION_SELECT },
  outgoingGuard: { select: { id: true, fullName: true, email: true } },
  incomingGuard: { select: { id: true, fullName: true, email: true } },
} satisfies Prisma.GuardDutyHandoverInclude;

type HandoverRow = Prisma.GuardDutyHandoverGetPayload<{
  include: typeof HANDOVER_INCLUDE;
}>;

function handoverView(row: HandoverRow) {
  return {
    id: row.id,
    status: row.status,
    reason: row.reason,
    handoverAt: row.handoverAt,
    acceptedAt: row.acceptedAt,
    createdAt: row.createdAt,
    outgoingSessionId: row.outgoingSessionId,
    replacementSessionId: row.replacementSessionId,
    location: {
      id: row.location.id,
      name: row.location.name,
      code: row.location.code,
      locationType: row.location.locationType,
      department: row.location.department,
    },
    outgoingGuard: row.outgoingGuard,
    incomingGuard: row.incomingGuard,
  };
}

function locationView(location: {
  id: string;
  name: string;
  code: string;
  isActive: boolean;
  departmentId: string | null;
  department: { id: string; name: string } | null;
  locationType: { id: string; code: string; name: string } | null;
}) {
  return {
    id: location.id,
    name: location.name,
    code: location.code,
    isActive: location.isActive,
    departmentId: location.departmentId,
    department: location.department,
    locationType: location.locationType,
  };
}

@Injectable()
export class GuardDutyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GuardAccessService,
    private readonly qr: LocationQrService,
  ) {}

  /* ------------------------------------------------------------------ *
   * Guard self-service
   * ------------------------------------------------------------------ */

  async activeSessionRow(userId: string): Promise<DutySessionRow | null> {
    return this.prisma.guardDutySession.findFirst({
      where: { guardUserId: userId, status: 'ACTIVE' },
      include: SESSION_INCLUDE,
    });
  }

  async me(actor: AuthenticatedUser) {
    const [context, eligibleLocations, active] = await Promise.all([
      this.access.dutyContext(actor),
      this.access.eligibleLocations(actor),
      this.activeSessionRow(actor.id),
    ]);
    const pendingHandovers = context.isGuard
      ? await this.pendingHandoversFor(actor, EligibleIdSet(eligibleLocations))
      : [];
    return {
      guard: {
        id: actor.id,
        fullName: actor.fullName,
        email: actor.email,
      },
      isGuard: context.isGuard,
      categories: context.categories,
      activeDuty: active ? serialiseDutySession(active) : null,
      eligibleLocations: eligibleLocations.map((location) => locationView(location)),
      pendingHandovers,
    };
  }

  private async pendingHandoversFor(
    actor: AuthenticatedUser,
    _eligibleIds: Set<string>,
  ) {
    const rows = await this.prisma.guardDutyHandover.findMany({
      where: {
        status: 'PENDING',
        outgoingGuardId: { not: actor.id },
        outgoingSession: { status: 'ACTIVE' },
      },
      include: HANDOVER_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
    const allowed: HandoverRow[] = [];
    for (const row of rows) {
      const authorization = await this.access.authorizeLocation(
        actor,
        row.location as GateLocationRow,
      );
      if (authorization.allowed) allowed.push(row);
    }
    return allowed.map(handoverView);
  }

  async resolveLocationQr(actor: AuthenticatedUser, dto: ResolveLocationQrDto) {
    const resolved = await this.qr.resolvePayload(dto.payload);
    const location = resolved.location as GateLocationRow;
    const authorization = await this.access.authorizeLocation(actor, location);
    const active = await this.access.activeSessionFor(actor.id);

    if (authorization.allowed) {
      await this.recordEvent({
        dutySessionId: active?.sessionId ?? null,
        guardUserId: actor.id,
        locationId: location.id,
        eventType: 'LOCATION_VERIFIED',
        performedBy: actor.id,
        metadata: { credentialId: resolved.credentialId },
      });
    } else {
      await this.recordDenied(
        actor,
        location.id,
        authorization.reason ?? 'Not authorized for this gate',
      );
    }

    const guardsAtGate = await this.access.activeSessionCountAtLocation(location.id);
    return {
      location: locationView(location),
      authorized: authorization.allowed,
      reason: authorization.reason ?? null,
      alreadyOnDuty: active
        ? {
            sessionId: active.sessionId,
            locationId: active.locationId,
            sameLocation: active.locationId === location.id,
          }
        : null,
      guardsOnDuty: guardsAtGate,
    };
  }

  async start(actor: AuthenticatedUser, dto: StartDutyDto) {
    const resolved = await this.qr.resolvePayload(dto.payload);
    const location = resolved.location as GateLocationRow;
    const authorization = await this.access.authorizeLocation(actor, location);
    if (!authorization.allowed) {
      await this.recordDenied(
        actor,
        location.id,
        authorization.reason ?? 'Not authorized for this gate',
      );
      throw new ForbiddenException(
        authorization.reason ?? 'You are not authorized to work at this gate',
      );
    }

    const active = await this.activeSessionRow(actor.id);
    if (active) {
      if (active.locationId === location.id) {
        // A repeated Start Duty request returns the same session.
        return serialiseDutySession(active);
      }
      throw new ConflictException(
        'You already have an active duty session. End it or transfer duty first',
      );
    }

    try {
      const session = await this.prisma.$transaction(async (transaction) => {
        const created = await transaction.guardDutySession.create({
          data: {
            organizationId: resolved.location.organizationId,
            guardUserId: actor.id,
            locationId: location.id,
            locationTypeCode: resolved.locationType,
            departmentId: location.departmentId,
            status: 'ACTIVE',
            startMethod: 'LOCATION_QR',
            locationQrCredentialId: resolved.credentialId,
            deviceInfo: dto.deviceInfo?.trim() || null,
          },
          include: SESSION_INCLUDE,
        });
        await transaction.guardDutyEvent.create({
          data: {
            dutySessionId: created.id,
            guardUserId: actor.id,
            locationId: location.id,
            eventType: 'DUTY_STARTED',
            performedBy: actor.id,
            metadata: {
              startMethod: 'LOCATION_QR',
              credentialId: resolved.credentialId,
            },
          },
        });
        return created;
      });
      await this.audit(actor.id, 'guard_duty.started', session.id, {
        guardUserId: actor.id,
        locationId: location.id,
        locationType: resolved.locationType,
      });
      return serialiseDutySession(session);
    } catch (error) {
      // The partial unique index catches two simultaneous starts.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.activeSessionRow(actor.id);
        if (existing) return serialiseDutySession(existing);
        throw new ConflictException('Duty was already started');
      }
      throw error;
    }
  }

  async end(actor: AuthenticatedUser, dto: EndDutyDto) {
    const active = await this.activeSessionRow(actor.id);
    if (!active) {
      return {
        success: true,
        alreadyEnded: true,
        session: null,
        guardsAtGate: 0,
      };
    }
    const pendingHandover = await this.prisma.guardDutyHandover.findFirst({
      where: { outgoingSessionId: active.id, status: 'PENDING' },
    });
    if (pendingHandover) {
      throw new ConflictException(
        'A handover is pending for this duty session. Cancel it or let the next guard accept it',
      );
    }
    const now = new Date();
    const reason = dto.reason?.trim() || 'Duty ended by guard';
    const ended = await this.prisma.$transaction(async (transaction) => {
      const claimed = await transaction.guardDutySession.updateMany({
        where: { id: active.id, status: 'ACTIVE' },
        data: {
          status: 'ENDED',
          endedAt: now,
          endedBy: actor.id,
          endReason: reason,
        },
      });
      if (claimed.count !== 1) return null;
      await transaction.guardDutyEvent.create({
        data: {
          dutySessionId: active.id,
          guardUserId: actor.id,
          locationId: active.locationId,
          eventType: 'DUTY_ENDED',
          reason,
          performedBy: actor.id,
        },
      });
      return transaction.guardDutySession.findUniqueOrThrow({
        where: { id: active.id },
        include: SESSION_INCLUDE,
      });
    });
    if (!ended) {
      return {
        success: true,
        alreadyEnded: true,
        session: null,
        guardsAtGate: await this.access.activeSessionCountAtLocation(
          active.locationId,
        ),
      };
    }
    await this.audit(actor.id, 'guard_duty.ended', active.id, {
      locationId: active.locationId,
      reason,
    });
    return {
      success: true,
      alreadyEnded: false,
      session: serialiseDutySession(ended),
      guardsAtGate: await this.access.activeSessionCountAtLocation(
        active.locationId,
      ),
    };
  }

  async transfer(actor: AuthenticatedUser, dto: TransferDutyDto) {
    const resolved = await this.qr.resolvePayload(dto.payload);
    const location = resolved.location as GateLocationRow;
    const active = await this.activeSessionRow(actor.id);
    if (!active) {
      throw new ConflictException(
        'You do not have an active duty session to transfer',
      );
    }
    if (active.locationId === location.id) {
      return serialiseDutySession(active);
    }
    const authorization = await this.access.authorizeLocation(actor, location);
    if (!authorization.allowed) {
      await this.recordDenied(
        actor,
        location.id,
        authorization.reason ?? 'Not authorized for this gate',
      );
      throw new ForbiddenException(
        authorization.reason ?? 'You are not authorized to work at this gate',
      );
    }

    const now = new Date();
    const created = await this.prisma.$transaction(async (transaction) => {
      const claimed = await transaction.guardDutySession.updateMany({
        where: { id: active.id, status: 'ACTIVE' },
        data: {
          status: 'TRANSFERRED',
          endedAt: now,
          endedBy: actor.id,
          endReason: `Transferred duty to ${location.name}`,
        },
      });
      if (claimed.count !== 1) {
        throw new ConflictException('The current duty session already ended');
      }
      const next = await transaction.guardDutySession.create({
        data: {
          organizationId: resolved.location.organizationId,
          guardUserId: actor.id,
          locationId: location.id,
          locationTypeCode: resolved.locationType,
          departmentId: location.departmentId,
          status: 'ACTIVE',
          startMethod: 'LOCATION_QR',
          locationQrCredentialId: resolved.credentialId,
          deviceInfo: dto.deviceInfo?.trim() || null,
        },
        include: SESSION_INCLUDE,
      });
      await transaction.guardDutyEvent.create({
        data: {
          dutySessionId: active.id,
          guardUserId: actor.id,
          locationId: active.locationId,
          eventType: 'DUTY_TRANSFERRED',
          performedBy: actor.id,
          metadata: {
            toLocationId: location.id,
            toSessionId: next.id,
          },
        },
      });
      await transaction.guardDutyEvent.create({
        data: {
          dutySessionId: next.id,
          guardUserId: actor.id,
          locationId: location.id,
          eventType: 'DUTY_STARTED',
          performedBy: actor.id,
          metadata: {
            startMethod: 'TRANSFER',
            transferredFromSessionId: active.id,
            fromLocationId: active.locationId,
          },
        },
      });
      return next;
    });
    await this.audit(actor.id, 'guard_duty.transferred', created.id, {
      fromSessionId: active.id,
      fromLocationId: active.locationId,
      toLocationId: location.id,
    });
    return serialiseDutySession(created);
  }

  async temporarilyAway(actor: AuthenticatedUser) {
    const active = await this.activeSessionRow(actor.id);
    if (!active) throw new ConflictException('You are not on duty');
    if (active.temporarilyAwaySince) return serialiseDutySession(active);
    const now = new Date();
    const updated = await this.prisma.$transaction(async (transaction) => {
      await transaction.guardDutyEvent.create({
        data: {
          dutySessionId: active.id,
          guardUserId: actor.id,
          locationId: active.locationId,
          eventType: 'TEMPORARILY_AWAY',
          performedBy: actor.id,
        },
      });
      return transaction.guardDutySession.update({
        where: { id: active.id },
        data: { temporarilyAwaySince: now },
        include: SESSION_INCLUDE,
      });
    });
    return serialiseDutySession(updated);
  }

  async resume(actor: AuthenticatedUser) {
    const active = await this.activeSessionRow(actor.id);
    if (!active) throw new ConflictException('You are not on duty');
    const now = new Date();
    const updated = await this.prisma.$transaction(async (transaction) => {
      await transaction.guardDutyEvent.create({
        data: {
          dutySessionId: active.id,
          guardUserId: actor.id,
          locationId: active.locationId,
          eventType: 'DUTY_RESUMED',
          performedBy: actor.id,
        },
      });
      return transaction.guardDutySession.update({
        where: { id: active.id },
        data: { temporarilyAwaySince: null, lastSeenAt: now },
        include: SESSION_INCLUDE,
      });
    });
    return serialiseDutySession(updated);
  }

  async history(actor: AuthenticatedUser, query: GuardDutyListQueryDto) {
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const page = Math.max(1, Number(query.page) || 1);
    const where: Prisma.GuardDutySessionWhereInput = {
      guardUserId: actor.id,
      ...(query.status ? { status: query.status } : {}),
      ...(query.locationId ? { locationId: query.locationId } : {}),
      ...this.dateRange(query),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.guardDutySession.findMany({
        where,
        include: SESSION_INCLUDE,
        orderBy: { startedAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.guardDutySession.count({ where }),
    ]);
    return {
      items: rows.map(serialiseDutySession),
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /* ------------------------------------------------------------------ *
   * Handover
   * ------------------------------------------------------------------ */

  async initiateHandover(actor: AuthenticatedUser, dto: HandoverReasonDto) {
    const active = await this.activeSessionRow(actor.id);
    if (!active) {
      throw new ConflictException('You need an active duty session to start a handover');
    }
    const existing = await this.prisma.guardDutyHandover.findFirst({
      where: { outgoingSessionId: active.id, status: 'PENDING' },
      include: HANDOVER_INCLUDE,
    });
    if (existing) return handoverView(existing);

    const created = await this.prisma.guardDutyHandover.create({
      data: {
        organizationId: active.organizationId,
        outgoingSessionId: active.id,
        outgoingGuardId: actor.id,
        locationId: active.locationId,
        reason: dto.reason?.trim() || null,
        status: 'PENDING',
      },
      include: HANDOVER_INCLUDE,
    });
    await this.audit(actor.id, 'guard_duty.handover.initiated', created.id, {
      sessionId: active.id,
      locationId: active.locationId,
      reason: created.reason,
    });
    return handoverView(created);
  }

  async cancelHandover(actor: AuthenticatedUser, handoverId: string) {
    const handover = await this.prisma.guardDutyHandover.findUnique({
      where: { id: handoverId },
      include: HANDOVER_INCLUDE,
    });
    if (!handover) throw new NotFoundException('Handover not found');
    if (
      handover.outgoingGuardId !== actor.id &&
      !actor.permissions.includes('guard-duty.manage-handover')
    ) {
      throw new ForbiddenException('You cannot cancel this handover');
    }
    if (handover.status !== 'PENDING') {
      throw new ConflictException('This handover is no longer pending');
    }
    const updated = await this.prisma.guardDutyHandover.update({
      where: { id: handoverId },
      data: { status: 'CANCELLED' },
      include: HANDOVER_INCLUDE,
    });
    await this.audit(actor.id, 'guard_duty.handover.cancelled', handoverId, {
      sessionId: handover.outgoingSessionId,
    });
    return handoverView(updated);
  }

  async acceptHandover(actor: AuthenticatedUser, handoverId: string) {
    const handover = await this.prisma.guardDutyHandover.findUnique({
      where: { id: handoverId },
      include: {
        ...HANDOVER_INCLUDE,
        outgoingSession: true,
      },
    });
    if (!handover) throw new NotFoundException('Handover not found');
    if (handover.status !== 'PENDING') {
      throw new ConflictException('This handover is no longer pending');
    }
    if (handover.outgoingGuardId === actor.id) {
      throw new BadRequestException('You cannot accept your own handover');
    }
    if (handover.outgoingSession.status !== 'ACTIVE') {
      throw new ConflictException('The outgoing duty session already ended');
    }
    const authorization = await this.access.authorizeLocation(
      actor,
      handover.location as GateLocationRow,
    );
    if (!authorization.allowed) {
      await this.recordDenied(
        actor,
        handover.locationId,
        authorization.reason ?? 'Not authorized for this gate',
      );
      throw new ForbiddenException(
        authorization.reason ?? 'You are not authorized to work at this gate',
      );
    }
    const active = await this.activeSessionRow(actor.id);
    if (active) {
      throw new ConflictException(
        'End your current duty before accepting a handover',
      );
    }

    const now = new Date();
    const created = await this.prisma.$transaction(async (transaction) => {
      const claimed = await transaction.guardDutyHandover.updateMany({
        where: { id: handoverId, status: 'PENDING' },
        data: {
          status: 'ACCEPTED',
          incomingGuardId: actor.id,
          acceptedAt: now,
          handoverAt: now,
        },
      });
      if (claimed.count !== 1) {
        throw new ConflictException('This handover was already accepted');
      }
      const ended = await transaction.guardDutySession.updateMany({
        where: { id: handover.outgoingSessionId, status: 'ACTIVE' },
        data: {
          status: 'ENDED',
          endedAt: now,
          endedBy: actor.id,
          endReason: `Handover accepted by ${actor.fullName}`,
        },
      });
      if (ended.count !== 1) {
        throw new ConflictException('The outgoing duty session already ended');
      }
      const next = await transaction.guardDutySession.create({
        data: {
          organizationId: handover.organizationId,
          guardUserId: actor.id,
          locationId: handover.locationId,
          locationTypeCode: handover.outgoingSession.locationTypeCode,
          departmentId: handover.outgoingSession.departmentId,
          status: 'ACTIVE',
          startMethod: 'HANDOVER',
          deviceInfo: handover.outgoingSession.deviceInfo,
        },
        include: SESSION_INCLUDE,
      });
      await transaction.guardDutyHandover.update({
        where: { id: handoverId },
        data: { replacementSessionId: next.id },
      });
      await transaction.guardDutyEvent.create({
        data: {
          dutySessionId: next.id,
          guardUserId: actor.id,
          locationId: handover.locationId,
          eventType: 'DUTY_TAKEN_OVER',
          performedBy: actor.id,
          metadata: {
            handoverId,
            outgoingSessionId: handover.outgoingSessionId,
            outgoingGuardId: handover.outgoingGuardId,
          },
        },
      });
      await transaction.guardDutyEvent.create({
        data: {
          dutySessionId: handover.outgoingSessionId,
          guardUserId: handover.outgoingGuardId,
          locationId: handover.locationId,
          eventType: 'DUTY_ENDED',
          reason: `Handover accepted by ${actor.fullName}`,
          performedBy: actor.id,
          metadata: { handoverId, replacementSessionId: next.id },
        },
      });
      return next;
    });
    await this.audit(actor.id, 'guard_duty.handover.accepted', handoverId, {
      outgoingSessionId: handover.outgoingSessionId,
      replacementSessionId: created.id,
      locationId: handover.locationId,
    });
    return {
      handoverId,
      session: serialiseDutySession(created),
    };
  }

  async listHandovers(actor: AuthenticatedUser) {
    const rows = await this.prisma.guardDutyHandover.findMany({
      where:
        actor.permissions.includes('guard-duty.view-all')
          ? {}
          : {
              OR: [
                { outgoingGuardId: actor.id },
                { incomingGuardId: actor.id },
              ],
            },
      include: HANDOVER_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map(handoverView);
  }

  /* ------------------------------------------------------------------ *
   * Administration
   * ------------------------------------------------------------------ */

  async listSessions(query: GuardDutyListQueryDto) {
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const page = Math.max(1, Number(query.page) || 1);
    const where: Prisma.GuardDutySessionWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.guardUserId ? { guardUserId: query.guardUserId } : {}),
      ...(query.locationId ? { locationId: query.locationId } : {}),
      ...this.dateRange(query),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.guardDutySession.findMany({
        where,
        include: SESSION_INCLUDE,
        orderBy: { startedAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.guardDutySession.count({ where }),
    ]);
    return {
      items: rows.map(serialiseDutySession),
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async coverage() {
    const [gates, activeSessions] = await Promise.all([
      this.access.gateCatalog(),
      this.prisma.guardDutySession.findMany({
        where: { status: 'ACTIVE' },
        include: {
          guard: {
            select: {
              id: true,
              fullName: true,
              email: true,
              phone: true,
              profilePhotoPath: true,
            },
          },
        },
        orderBy: { startedAt: 'asc' },
      }),
    ]);
    const byLocation = new Map<string, typeof activeSessions>();
    for (const session of activeSessions) {
      const list = byLocation.get(session.locationId) ?? [];
      list.push(session);
      byLocation.set(session.locationId, list);
    }
    const locations = gates.map((gate) => {
      const sessions = byLocation.get(gate.id) ?? [];
      return {
        location: locationView(gate),
        covered: sessions.length > 0,
        guards: sessions.map((session) => ({
          sessionId: session.id,
          startedAt: session.startedAt,
          startMethod: session.startMethod,
          temporarilyAwaySince: session.temporarilyAwaySince,
          guard: {
            id: session.guard.id,
            fullName: session.guard.fullName,
            email: session.guard.email,
            phone: session.guard.phone,
            profilePhotoUrl: session.guard.profilePhotoPath
              ? `/admin/users/${session.guard.id}/photo`
              : null,
          },
        })),
      };
    });
    const coveredGates = locations.filter((row) => row.covered).length;
    return {
      summary: {
        totalGates: locations.length,
        coveredGates,
        uncoveredGates: locations.length - coveredGates,
        onDutyGuards: activeSessions.length,
      },
      locations,
    };
  }

  async revokeSession(
    id: string,
    actor: AuthenticatedUser,
    dto: RevokeDutySessionDto,
  ) {
    const session = await this.prisma.guardDutySession.findUnique({
      where: { id },
      include: SESSION_INCLUDE,
    });
    if (!session) throw new NotFoundException('Duty session not found');
    if (session.status !== 'ACTIVE') {
      throw new ConflictException('Only an active duty session can be revoked');
    }
    const reason = dto.reason.trim();
    const updated = await this.prisma.$transaction(async (transaction) => {
      const claimed = await transaction.guardDutySession.updateMany({
        where: { id, status: 'ACTIVE' },
        data: {
          status: 'REVOKED',
          endedAt: new Date(),
          endedBy: actor.id,
          endReason: reason,
        },
      });
      if (claimed.count !== 1) {
        throw new ConflictException('The duty session already ended');
      }
      await transaction.guardDutyEvent.create({
        data: {
          dutySessionId: id,
          guardUserId: session.guardUserId,
          locationId: session.locationId,
          eventType: 'SESSION_REVOKED',
          reason,
          performedBy: actor.id,
        },
      });
      return transaction.guardDutySession.findUniqueOrThrow({
        where: { id },
        include: SESSION_INCLUDE,
      });
    });
    await this.audit(actor.id, 'guard_duty.session.revoked', id, {
      guardUserId: session.guardUserId,
      locationId: session.locationId,
      reason,
    });
    return serialiseDutySession(updated);
  }

  async auditEvents(query: GuardDutyAuditQueryDto) {
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const page = Math.max(1, Number(query.page) || 1);
    const where: Prisma.GuardDutyEventWhereInput = {
      ...(query.guardUserId ? { guardUserId: query.guardUserId } : {}),
      ...(query.locationId ? { locationId: query.locationId } : {}),
      ...(query.eventType
        ? { eventType: query.eventType as Prisma.EnumGuardDutyEventTypeFilter['equals'] }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.guardDutyEvent.findMany({
        where,
        include: {
          guard: { select: { id: true, fullName: true } },
          actor: { select: { id: true, fullName: true } },
          session: { select: { id: true, status: true } },
        },
        orderBy: { eventTime: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.guardDutyEvent.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        eventType: row.eventType,
        eventTime: row.eventTime,
        reason: row.reason,
        metadata: row.metadata,
        guard: row.guard,
        actor: row.actor,
        session: row.session,
        locationId: row.locationId,
      })),
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /** Flags active sessions that exceed the configured maximum duration. */
  async flagLongSessions(now = new Date()): Promise<number> {
    const hours = Number(process.env.GUARD_DUTY_MAX_HOURS ?? 12);
    const cutoff = new Date(now.getTime() - Math.max(1, hours) * 3_600_000);
    const rows = await this.prisma.guardDutySession.findMany({
      where: {
        status: 'ACTIVE',
        startedAt: { lt: cutoff },
        maxDurationFlaggedAt: null,
      },
      take: 50,
      include: {
        guard: { select: { id: true, fullName: true } },
        location: { select: { name: true } },
      },
    });
    let flagged = 0;
    for (const row of rows) {
      const claimed = await this.prisma.guardDutySession.updateMany({
        where: { id: row.id, maxDurationFlaggedAt: null },
        data: { maxDurationFlaggedAt: now },
      });
      if (claimed.count !== 1) continue;
      flagged += 1;
      await this.prisma.notification
        .create({
          data: {
            recipientUserId: row.guardUserId,
            category: 'guard.duty.max_duration',
            title: 'Duty session is longer than usual',
            message: `Your duty at ${row.location.name} has run for more than ${hours} hours. Review the session or end your duty.`,
            entityType: 'GuardDutySession',
            entityId: row.id,
            deduplicationKey: `guard-duty-max:${row.id}`,
          },
        })
        .catch(() => undefined);
      await this.prisma.auditLog.create({
        data: {
          actorId: null,
          action: 'guard_duty.session.max_duration',
          entityType: 'GuardDutySession',
          entityId: row.id,
          summary: {
            guardUserId: row.guardUserId,
            locationId: row.locationId,
            startedAt: row.startedAt.toISOString(),
            hours,
          },
          ...auditRequestMetadata(),
        },
      });
    }
    return flagged;
  }

  /* ------------------------------------------------------------------ *
   * Helpers
   * ------------------------------------------------------------------ */

  private dateRange(query: GuardDutyListQueryDto) {
    const startedAt: Prisma.DateTimeFilter = {};
    if (query.from) startedAt.gte = new Date(query.from);
    if (query.to) startedAt.lte = new Date(query.to);
    return Object.keys(startedAt).length ? { startedAt } : {};
  }

  private async recordEvent(input: {
    dutySessionId: string | null;
    guardUserId: string;
    locationId: string | null;
    eventType:
      | 'LOCATION_VERIFIED'
      | 'ACTIVATION_DENIED';
    performedBy: string | null;
    reason?: string;
    metadata?: Prisma.InputJsonValue;
  }) {
    await this.prisma.guardDutyEvent.create({
      data: {
        dutySessionId: input.dutySessionId,
        guardUserId: input.guardUserId,
        locationId: input.locationId,
        eventType: input.eventType,
        reason: input.reason ?? null,
        performedBy: input.performedBy,
        metadata: input.metadata,
      },
    });
  }

  private async recordDenied(
    actor: AuthenticatedUser,
    locationId: string,
    reason: string,
  ) {
    await this.recordEvent({
      dutySessionId: null,
      guardUserId: actor.id,
      locationId,
      eventType: 'ACTIVATION_DENIED',
      performedBy: actor.id,
      reason,
    });
    await this.audit(actor.id, 'guard_duty.activation_denied', locationId, {
      guardUserId: actor.id,
      locationId,
      reason,
    });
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
        entityType: 'GuardDutySession',
        entityId,
        summary,
        ...auditRequestMetadata(),
      },
    });
  }
}

function EligibleIdSet(locations: GateLocationRow[]): Set<string> {
  return new Set(locations.map((location) => location.id));
}
