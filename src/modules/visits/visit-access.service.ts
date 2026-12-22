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
  GuardAccessService,
  type DutyContext,
} from '../guard-duty/guard-access.service.js';
import {
  DEPARTMENT_GATE,
  MAIN_GATE,
  hasAdministrativeRole,
} from '../guard-duty/guard-duty.constants.js';

export const MAIN_GATE_CODE = 'MAIN_GATE';
export const DEPARTMENT_GATE_CODE = 'DEPARTMENT_GATE';

export interface GateLocation {
  id: string;
  name: string;
  code: string;
  departmentId: string | null;
  department: { id: string; name: string } | null;
}

export interface GateOperationContext {
  gate: GateLocation;
  dutySessionId: string | null;
}

export interface DepartmentOperationContext {
  locationId: string | null;
  dutySessionId: string | null;
}

/**
 * Resolves what a signed-in user may operate.
 *
 * Guard roles work through their active duty session:
 *   - main gate duty sees every organisation visit,
 *   - department gate duty sees only visits with access to that department.
 * Administrative roles and hosts keep the role-scope rules.
 */
@Injectable()
export class VisitAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly guardAccess: GuardAccessService,
  ) {}

  /** Global organisation authority (Super Admin with a GLOBAL scope only). */
  isGlobal(actor: AuthenticatedUser): boolean {
    const hasGlobalScope =
      actor.scopes?.some((scope) => scope.scopeType === 'GLOBAL') ?? false;
    if (!hasGlobalScope) return false;
    return this.guardAccess.isGlobal(actor);
  }

  assignedLocationIds(actor: AuthenticatedUser): string[] {
    return (actor.scopes ?? [])
      .filter((scope) => scope.scopeType === 'LOCATION' && scope.locationId)
      .map((scope) => scope.locationId as string);
  }

  explicitDepartmentIds(actor: AuthenticatedUser): string[] {
    return (actor.scopes ?? [])
      .filter((scope) => scope.scopeType === 'DEPARTMENT' && scope.departmentId)
      .map((scope) => scope.departmentId as string);
  }

  dutyContext(actor: AuthenticatedUser): Promise<DutyContext> {
    return this.guardAccess.dutyContext(actor);
  }

  /** A guard whose only roles are guard roles: strictly duty-scoped. */
  private isPureGuard(actor: AuthenticatedUser): boolean {
    return (
      this.guardAccess.isGuard(actor) &&
      !hasAdministrativeRole(actor.roles) &&
      !this.isGlobal(actor)
    );
  }

  /**
   * Gate locations the actor can choose today. Guard roles get only their
   * active duty gate (empty while off duty). Administrative users get the
   * assigned gates, or every gate when global.
   */
  async gateLocations(
    actor: AuthenticatedUser,
    kind: 'MAIN_GATE' | 'DEPARTMENT_GATE',
  ): Promise<GateLocation[]> {
    if (this.isGlobal(actor)) return this.allGateLocations(kind);

    const duty = await this.dutyContext(actor);
    if (duty.isGuard) {
      if (duty.active) {
        if (
          duty.active.locationType === kind &&
          duty.categories.includes(kind)
        ) {
          const gate = await this.findGate(duty.active.locationId, kind).catch(
            () => null,
          );
          return gate ? [gate] : [];
        }
        if (this.isPureGuard(actor)) return [];
      }
      if (this.isPureGuard(actor)) return [];
    }

    const assigned = this.assignedLocationIds(actor);
    if (!assigned.length) return [];
    const rows = await this.prisma.location.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        id: { in: assigned },
        locationType: { code: kind },
      },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        code: true,
        departmentId: true,
        department: { select: { id: true, name: true } },
      },
    });
    return rows;
  }

  private async allGateLocations(
    kind: 'MAIN_GATE' | 'DEPARTMENT_GATE',
  ): Promise<GateLocation[]> {
    return this.prisma.location.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        locationType: { code: kind },
      },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        code: true,
        departmentId: true,
        department: { select: { id: true, name: true } },
      },
    });
  }

  async departmentIdsFor(actor: AuthenticatedUser): Promise<string[]> {
    if (this.isGlobal(actor)) {
      const all = await this.prisma.department.findMany({
        where: { deletedAt: null, isActive: true },
        select: { id: true },
      });
      return all.map((department) => department.id);
    }

    const duty = await this.dutyContext(actor);
    if (duty.isGuard) {
      if (duty.active) {
        return duty.active.locationType === DEPARTMENT_GATE &&
          duty.active.departmentId &&
          duty.categories.includes(DEPARTMENT_GATE)
          ? [duty.active.departmentId]
          : [];
      }
      if (this.isPureGuard(actor)) return [];
    }

    const explicit = this.explicitDepartmentIds(actor);
    const headed = await this.prisma.department.findMany({
      where: { headUserId: actor.id, deletedAt: null },
      select: { id: true },
    });
    const locationIds = this.assignedLocationIds(actor);
    const gateDepartments = locationIds.length
      ? await this.prisma.location.findMany({
          where: { id: { in: locationIds }, departmentId: { not: null } },
          select: { departmentId: true },
        })
      : [];
    return Array.from(
      new Set([
        ...explicit,
        ...headed.map((department) => department.id),
        ...gateDepartments.map((location) => location.departmentId as string),
      ]),
    );
  }

  /**
   * Authorises a main gate operation and returns the gate to use.
   *
   * Guards must be on duty at a main gate; the active duty gate is the
   * operating gate. Main gate guards do not need to be assigned to the gate
   * that originally created the visit.
   */
  async assertMainGateOperation(
    actor: AuthenticatedUser,
    requestedLocationId?: string,
    fallbackLocationId?: string,
  ): Promise<GateOperationContext> {
    const duty = await this.dutyContext(actor);
    if (duty.isGuard) {
      if (!duty.active) {
        throw new ForbiddenException(
          'Start your duty at a main gate before this action',
        );
      }
      if (duty.active.locationType !== MAIN_GATE) {
        throw new ForbiddenException(
          'Main gate operations are not available while you are on duty at a department gate',
        );
      }
      if (!duty.categories.includes(MAIN_GATE)) {
        throw new ForbiddenException('Your role cannot operate at a main gate');
      }
      if (
        requestedLocationId &&
        requestedLocationId !== duty.active.locationId
      ) {
        throw new ForbiddenException(
          'This action must be done at your active duty gate',
        );
      }
      const gate = await this.findGate(duty.active.locationId, MAIN_GATE_CODE);
      return { gate, dutySessionId: duty.active.sessionId };
    }

    if (this.isGlobal(actor)) {
      const locationId = requestedLocationId ?? fallbackLocationId;
      if (!locationId) {
        throw new BadRequestException('Select the main gate location');
      }
      return {
        gate: await this.findGate(locationId, MAIN_GATE_CODE),
        dutySessionId: null,
      };
    }

    const assigned = this.assignedLocationIds(actor);
    const requested = requestedLocationId ?? fallbackLocationId;
    if (requested) {
      if (!assigned.includes(requested)) {
        throw new ForbiddenException('You are not assigned to this main gate');
      }
      return {
        gate: await this.findGate(requested, MAIN_GATE_CODE),
        dutySessionId: null,
      };
    }
    const gates = await this.gateLocations(actor, MAIN_GATE);
    if (!gates.length) {
      throw new ForbiddenException('You are not assigned to a main gate');
    }
    return { gate: gates[0], dutySessionId: null };
  }

  /**
   * Authorises a department operation (entry or exit).
   *
   * Guard roles must be on duty at the department gate of the same department.
   * HOD and administrators keep department-scope authorisation.
   */
  async assertDepartmentOperation(
    actor: AuthenticatedUser,
    departmentId: string,
    locationId?: string,
  ): Promise<DepartmentOperationContext> {
    const duty = await this.dutyContext(actor);
    if (this.isGlobal(actor)) {
      if (locationId) {
        const gate = await this.assertDepartmentGate(actor, locationId);
        if (gate.departmentId !== departmentId) {
          throw new ForbiddenException(
            'This gate does not serve the visit department',
          );
        }
      }
      return { locationId: locationId ?? null, dutySessionId: null };
    }

    if (duty.isGuard) {
      if (!duty.active) {
        throw new ForbiddenException(
          'Start your duty at a department gate before this action',
        );
      }
      if (duty.active.locationType !== DEPARTMENT_GATE) {
        throw new ForbiddenException(
          'Department operations are not available while you are on duty at a main gate',
        );
      }
      if (!duty.categories.includes(DEPARTMENT_GATE)) {
        throw new ForbiddenException(
          'Your role cannot operate at a department gate',
        );
      }
      if (locationId && locationId !== duty.active.locationId) {
        throw new ForbiddenException(
          'This action must be done at your active duty gate',
        );
      }
      if (duty.active.departmentId !== departmentId) {
        await this.deniedDepartmentAttempt(actor, departmentId, locationId ?? null);
        throw new ForbiddenException(
          'This gate does not serve the visit department',
        );
      }
      return {
        locationId: duty.active.locationId,
        dutySessionId: duty.active.sessionId,
      };
    }

    if (locationId) {
      const gate = (
        await this.gateLocations(actor, DEPARTMENT_GATE)
      ).find((location) => location.id === locationId);
      if (!gate) {
        await this.deniedDepartmentAttempt(actor, departmentId, locationId);
        throw new ForbiddenException('You are not assigned to this gate');
      }
      if (gate.departmentId && gate.departmentId !== departmentId) {
        await this.deniedDepartmentAttempt(actor, departmentId, locationId);
        throw new ForbiddenException(
          'This gate does not serve the visit department',
        );
      }
      return { locationId, dutySessionId: null };
    }

    const departments = await this.departmentIdsFor(actor);
    if (!departments.includes(departmentId)) {
      await this.deniedDepartmentAttempt(actor, departmentId, null);
      throw new ForbiddenException('You cannot operate this department');
    }
    return { locationId: null, dutySessionId: null };
  }

  async assertMainGate(
    actor: AuthenticatedUser,
    locationId: string,
  ): Promise<GateLocation> {
    const operation = await this.assertMainGateOperation(actor, locationId);
    return operation.gate;
  }

  async assertDepartmentGate(
    actor: AuthenticatedUser,
    locationId: string,
  ): Promise<GateLocation> {
    const location = await this.findGate(locationId, DEPARTMENT_GATE_CODE);
    if (this.isGlobal(actor)) return location;

    const duty = await this.dutyContext(actor);
    if (duty.isGuard) {
      if (duty.active && duty.active.locationId === location.id) {
        return location;
      }
      throw new ForbiddenException(
        'You are not on duty at this department gate',
      );
    }
    if (!this.assignedLocationIds(actor).includes(location.id)) {
      throw new ForbiddenException(
        'You are not assigned to this department gate',
      );
    }
    return location;
  }

  private async findGate(
    locationId: string,
    kind: 'MAIN_GATE' | 'DEPARTMENT_GATE',
  ): Promise<GateLocation> {
    const location = await this.prisma.location.findFirst({
      where: { id: locationId, deletedAt: null },
      select: {
        id: true,
        name: true,
        code: true,
        isActive: true,
        departmentId: true,
        locationType: { select: { code: true } },
        department: { select: { id: true, name: true } },
      },
    });
    if (!location) throw new NotFoundException('Gate location not found');
    if (!location.isActive) {
      throw new ConflictException('The selected gate location is inactive');
    }
    if (location.locationType?.code !== kind) {
      throw new ConflictException(
        kind === MAIN_GATE_CODE
          ? 'The selected location is not a main gate'
          : 'The selected location is not a department gate',
      );
    }
    return {
      id: location.id,
      name: location.name,
      code: location.code,
      departmentId: location.departmentId,
      department: location.department,
    };
  }

  /** Active-duty guards at the gate are notified together with assigned users. */
  async usersAssignedToLocation(locationId: string): Promise<string[]> {
    const [assignments, dutySessions] = await Promise.all([
      this.prisma.userRoleAssignment.findMany({
        where: {
          isActive: true,
          locationId,
          user: { status: 'ACTIVE', deletedAt: null },
          role: { isActive: true },
        },
        distinct: ['userId'],
        select: { userId: true },
      }),
      this.prisma.guardDutySession.findMany({
        where: { locationId, status: 'ACTIVE' },
        distinct: ['guardUserId'],
        select: { guardUserId: true },
      }),
    ]);
    return Array.from(
      new Set([
        ...assignments.map((assignment) => assignment.userId),
        ...dutySessions.map((session) => session.guardUserId),
      ]),
    );
  }

  async departmentApproverIds(departmentId: string): Promise<string[]> {
    const department = await this.prisma.department.findUnique({
      where: { id: departmentId },
      select: { headUserId: true },
    });
    const assignments = await this.prisma.userRoleAssignment.findMany({
      where: {
        isActive: true,
        role: { isActive: true, code: 'HOD' },
        user: { status: 'ACTIVE', deletedAt: null },
        OR: [{ departmentId }, { location: { departmentId } }],
      },
      distinct: ['userId'],
      select: { userId: true },
    });
    return Array.from(
      new Set([
        ...(department?.headUserId ? [department.headUserId] : []),
        ...assignments.map((assignment) => assignment.userId),
      ]),
    );
  }

  async departmentGateApproverIds(departmentId: string): Promise<string[]> {
    const sessions = await this.prisma.guardDutySession.findMany({
      where: {
        departmentId,
        locationTypeCode: DEPARTMENT_GATE_CODE,
        status: 'ACTIVE',
      },
      distinct: ['guardUserId'],
      select: { guardUserId: true },
    });
    return sessions.map((session) => session.guardUserId);
  }

  /** Users who may approve at the main gate: on-duty guards and Super Admins. */
  async mainGateApproverIds(locationId: string): Promise<string[]> {
    const guards = await this.usersAssignedToLocation(locationId);
    const admins = await this.prisma.userRoleAssignment.findMany({
      where: {
        isActive: true,
        role: { isActive: true, code: 'SUPER_ADMIN' },
        user: { status: 'ACTIVE', deletedAt: null },
      },
      distinct: ['userId'],
      select: { userId: true },
    });
    return Array.from(
      new Set([...guards, ...admins.map((admin) => admin.userId)]),
    );
  }

  async deniedDepartmentAttempt(
    actor: AuthenticatedUser,
    departmentId: string,
    locationId: string | null,
  ): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorId: actor.id,
        action: 'visit.department.denied',
        entityType: 'Department',
        entityId: departmentId,
        summary: { reason: 'Unauthorised department operation', locationId },
        ...auditRequestMetadata(),
      },
    });
  }

  /**
   * Visibility rule for the visit register.
   *
   * - Super Admin: everything.
   * - Guard role with an active duty session:
   *     main gate   -> every organisation visit,
   *     dept gate   -> visits with access to the duty department.
   * - Guard role off duty: no operational list.
   * - Hosts, HOD and other users: their own visits, their departments and
   *   their assigned locations.
   */
  async visibilityWhere(
    actor: AuthenticatedUser,
  ): Promise<Prisma.VisitWhereInput> {
    if (this.isGlobal(actor)) return {};

    const duty = await this.dutyContext(actor);
    if (duty.isGuard) {
      if (duty.active) {
        if (
          duty.active.locationType === MAIN_GATE &&
          duty.categories.includes(MAIN_GATE)
        ) {
          return {};
        }
        if (
          duty.active.locationType === DEPARTMENT_GATE &&
          duty.categories.includes(DEPARTMENT_GATE)
        ) {
          return {
            departmentAccesses: {
              some: {
                departmentId: duty.active.departmentId ?? '__none__',
                status: { not: 'REJECTED' },
              },
            },
          };
        }
        return { id: { in: [] } };
      }
      if (this.isPureGuard(actor)) return { id: { in: [] } };
    }

    const [departmentIds, mainGates, departmentGates] = await Promise.all([
      this.departmentIdsFor(actor),
      this.gateLocations(actor, MAIN_GATE),
      this.gateLocations(actor, DEPARTMENT_GATE),
    ]);
    const locationIds = Array.from(
      new Set([
        ...this.assignedLocationIds(actor),
        ...mainGates.map((location) => location.id),
        ...departmentGates.map((location) => location.id),
      ]),
    );
    const visibleDepartmentIds = Array.from(
      new Set([
        ...departmentIds,
        ...departmentGates
          .map((location) => location.departmentId)
          .filter((id): id is string => Boolean(id)),
      ]),
    );
    const terms: Prisma.VisitWhereInput[] = [
      { hostUserId: actor.id },
      { createdByUserId: actor.id },
      { approvedByUserId: actor.id },
      { meetings: { some: { hostUserId: actor.id } } },
      { departmentAccesses: { some: { hostUserId: actor.id } } },
    ];
    if (locationIds.length) {
      terms.push({ mainGateLocationId: { in: locationIds } });
      terms.push({
        departmentAccesses: { some: { locationId: { in: locationIds } } },
      });
    }
    if (visibleDepartmentIds.length) {
      terms.push({
        departmentAccesses: {
          some: { departmentId: { in: visibleDepartmentIds } },
        },
      });
    }
    return { OR: terms };
  }
}
