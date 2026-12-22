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
  DEPARTMENT_GATE,
  GATE_CATEGORIES,
  MAIN_GATE,
  gateCategoriesForRoles,
  isGuardRoleSet,
  type GateCategory,
} from './guard-duty.constants.js';
import type {
  AssignGuardLocationsDto,
  TemporaryGuardAccessDto,
  UpdateGuardAccessDto,
} from './guard-duty.dto.js';

const ORG_WIDE_ROLES = new Set(['SUPER_ADMIN']);

export const GATE_LOCATION_SELECT = {
  id: true,
  name: true,
  code: true,
  departmentId: true,
  isActive: true,
  department: { select: { id: true, name: true } },
  locationType: { select: { id: true, code: true, name: true } },
} satisfies Prisma.LocationSelect;

export interface GateLocationRow {
  id: string;
  name: string;
  code: string;
  departmentId: string | null;
  isActive: boolean;
  department: { id: string; name: string } | null;
  locationType: { id: string; code: string; name: string } | null;
}

export interface ActiveDutyInfo {
  sessionId: string;
  locationId: string;
  locationName: string;
  locationCode: string;
  locationType: GateCategory;
  departmentId: string | null;
  departmentName: string | null;
  startedAt: Date;
  temporarilyAwaySince: Date | null;
}

export interface DutyContext {
  isGuard: boolean;
  isGlobal: boolean;
  categories: GateCategory[];
  active: ActiveDutyInfo | null;
}

export interface GateAuthorization {
  allowed: boolean;
  reason?: string;
  location?: GateLocationRow;
}

const SESSION_INCLUDE = {
  guard: { select: { id: true, fullName: true, email: true } },
  location: { select: GATE_LOCATION_SELECT },
  department: { select: { id: true, name: true } },
} satisfies Prisma.GuardDutySessionInclude;

export type DutySessionRow = Prisma.GuardDutySessionGetPayload<{
  include: typeof SESSION_INCLUDE;
}>;

export function serialiseDutySession(session: DutySessionRow) {
  return {
    id: session.id,
    status: session.status,
    startMethod: session.startMethod,
    deviceInfo: session.deviceInfo,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    endReason: session.endReason,
    lastSeenAt: session.lastSeenAt,
    temporarilyAwaySince: session.temporarilyAwaySince,
    locationTypeCode: session.locationTypeCode,
    guard: session.guard,
    location: {
      id: session.location.id,
      name: session.location.name,
      code: session.location.code,
      locationType: session.location.locationType,
      department: session.location.department,
    },
    department: session.department,
  };
}

export { SESSION_INCLUDE };

/**
 * Guard access policy.
 *
 * Three independent things decide what a guard may do:
 *   1. the guard system role (MAIN_GATE_GUARD, DEPARTMENT_GATE_GUARD, MULTI_GATE_GUARD),
 *   2. the location eligibility configuration (all gates of a category, or
 *      only the selected locations, plus time-limited temporary access),
 *   3. the active duty session, which selects the operational location.
 *
 * A guard with no saved scope configuration may work at any active gate of
 * their role category; once an administrator saves a SELECTED scope the guard
 * is limited to the eligible locations.
 */
@Injectable()
export class GuardAccessService {
  constructor(private readonly prisma: PrismaService) {}

  isGlobal(actor: AuthenticatedUser): boolean {
    const hasGlobalScope =
      actor.scopes?.some((scope) => scope.scopeType === 'GLOBAL') ?? false;
    if (!hasGlobalScope) return false;
    return (actor.roles ?? []).some((role) => ORG_WIDE_ROLES.has(role));
  }

  isGuard(actor: AuthenticatedUser): boolean {
    return isGuardRoleSet(actor.roles);
  }

  categoriesFor(actor: AuthenticatedUser): GateCategory[] {
    return gateCategoriesForRoles(actor.roles);
  }

  async activeSessionFor(userId: string): Promise<ActiveDutyInfo | null> {
    const session = await this.prisma.guardDutySession.findFirst({
      where: { guardUserId: userId, status: 'ACTIVE' },
      include: { location: { select: GATE_LOCATION_SELECT } },
    });
    if (!session) return null;
    const typeCode = session.location.locationType?.code;
    if (typeCode !== MAIN_GATE && typeCode !== DEPARTMENT_GATE) {
      return null;
    }
    return {
      sessionId: session.id,
      locationId: session.locationId,
      locationName: session.location.name,
      locationCode: session.location.code,
      locationType: typeCode,
      departmentId: session.departmentId,
      departmentName: session.location.department?.name ?? null,
      startedAt: session.startedAt,
      temporarilyAwaySince: session.temporarilyAwaySince,
    };
  }

  async dutyContext(actor: AuthenticatedUser): Promise<DutyContext> {
    const isGuard = this.isGuard(actor);
    return {
      isGuard,
      isGlobal: this.isGlobal(actor),
      categories: this.categoriesFor(actor),
      active: isGuard ? await this.activeSessionFor(actor.id) : null,
    };
  }

  async activeSessionCountAtLocation(locationId: string): Promise<number> {
    return this.prisma.guardDutySession.count({
      where: { locationId, status: 'ACTIVE' },
    });
  }

  /** Every active gate CTA location that matches the guard's role category. */
  async gateCatalog(): Promise<GateLocationRow[]> {
    return this.prisma.location.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        locationType: { code: { in: GATE_CATEGORIES } },
      },
      orderBy: [{ locationType: { name: 'asc' } }, { name: 'asc' }],
      select: GATE_LOCATION_SELECT,
    });
  }

  private async eligibilityRows(userId: string) {
    const now = new Date();
    return this.prisma.guardLocationEligibility.findMany({
      where: {
        guardUserId: userId,
        accessStatus: 'ACTIVE',
        OR: [
          { isTemporary: false },
          { isTemporary: true, validFrom: { lte: now }, validUntil: { gt: now } },
          { isTemporary: true, validFrom: { lte: now }, validUntil: null },
        ],
      },
      orderBy: [{ isTemporary: 'asc' }, { createdAt: 'asc' }],
    });
  }

  private async profileFor(userId: string) {
    return this.prisma.guardAccessProfile.findUnique({ where: { userId } });
  }

  /** The gate locations this guard may activate right now. */
  async eligibleLocations(actor: AuthenticatedUser): Promise<GateLocationRow[]> {
    const categories = this.categoriesFor(actor);
    if (!categories.length) return [];
    const [profile, eligibility] = await Promise.all([
      this.profileFor(actor.id),
      this.eligibilityRows(actor.id),
    ]);
    const selectedIds = Array.from(new Set(eligibility.map((row) => row.locationId)));
    const rows: GateLocationRow[] = [];
    for (const category of categories) {
      const scope =
        category === MAIN_GATE
          ? (profile?.mainGateScope ?? 'ALL')
          : (profile?.departmentGateScope ?? 'ALL');
      if (scope === 'SELECTED' && selectedIds.length === 0) continue;
      const locations = await this.prisma.location.findMany({
        where: {
          deletedAt: null,
          isActive: true,
          locationType: { code: category },
          ...(category === DEPARTMENT_GATE ? { departmentId: { not: null } } : {}),
          ...(scope === 'SELECTED' ? { id: { in: selectedIds } } : {}),
        },
        orderBy: { name: 'asc' },
        select: GATE_LOCATION_SELECT,
      });
      rows.push(...locations.filter((location) => location.isActive));
    }
    return rows;
  }

  /**
   * Decides whether this guard may activate a specific gate location.
   * Returns the reason on refusal so callers can log a denial.
   */
  async authorizeLocation(
    actor: AuthenticatedUser,
    location: GateLocationRow | null,
  ): Promise<GateAuthorization> {
    if (!this.isGuard(actor)) {
      return {
        allowed: false,
        reason: 'Your account does not have a guard duty role',
      };
    }
    if (!location || !location.isActive || !location.locationType) {
      return { allowed: false, reason: 'This location is not active' };
    }
    const typeCode = location.locationType.code;
    if (typeCode !== MAIN_GATE && typeCode !== DEPARTMENT_GATE) {
      return { allowed: false, reason: 'This location is not a gate' };
    }
    if (typeCode === DEPARTMENT_GATE && !location.departmentId) {
      return {
        allowed: false,
        reason: 'This department gate is not linked to a department',
      };
    }
    const categories = this.categoriesFor(actor);
    if (!categories.includes(typeCode)) {
      return {
        allowed: false,
        reason: `Your role cannot operate at a ${typeCode === MAIN_GATE ? 'main gate' : 'department gate'}`,
      };
    }
    const [profile, eligibility] = await Promise.all([
      this.profileFor(actor.id),
      this.eligibilityRows(actor.id),
    ]);
    const scope =
      typeCode === MAIN_GATE
        ? (profile?.mainGateScope ?? 'ALL')
        : (profile?.departmentGateScope ?? 'ALL');
    if (scope === 'SELECTED') {
      const allowedIds = new Set(eligibility.map((row) => row.locationId));
      if (!allowedIds.has(location.id)) {
        return {
          allowed: false,
          reason: 'You are not assigned to this gate location',
        };
      }
    }
    return { allowed: true, location };
  }

  async authorizeLocationId(
    actor: AuthenticatedUser,
    locationId: string,
  ): Promise<GateAuthorization> {
    const location = await this.findGateLocation(locationId);
    if (!location) {
      return { allowed: false, reason: 'Gate location not found' };
    }
    return this.authorizeLocation(actor, location);
  }

  async findGateLocation(locationId: string): Promise<GateLocationRow | null> {
    const location = await this.prisma.location.findFirst({
      where: { id: locationId, deletedAt: null },
      select: GATE_LOCATION_SELECT,
    });
    return location;
  }

  /* ------------------------------------------------------------------ *
   * Guard access configuration
   * ------------------------------------------------------------------ */

  async accessProfileView(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: {
        id: true,
        fullName: true,
        email: true,
        status: true,
        employeeProfile: { select: { employeeCode: true, designation: true } },
        roleAssignments: {
          where: { isActive: true, role: { isActive: true } },
          select: { role: { select: { id: true, code: true, name: true } } },
        },
      },
    });
    if (!user) throw new NotFoundException('User not found');

    const [profile, eligibility, catalog] = await Promise.all([
      this.profileFor(userId),
      this.prisma.guardLocationEligibility.findMany({
        where: { guardUserId: userId },
        orderBy: { createdAt: 'asc' },
        include: {
          location: { select: GATE_LOCATION_SELECT },
          assigner: { select: { id: true, fullName: true } },
        },
      }),
      this.gateCatalog(),
    ]);
    const roles = user.roleAssignments.map((assignment) => assignment.role);
    return {
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        status: user.status,
        employeeCode: user.employeeProfile?.employeeCode ?? null,
        designation: user.employeeProfile?.designation ?? null,
        roles,
      },
      isGuard: isGuardRoleSet(roles.map((role) => role.code)),
      categories: gateCategoriesForRoles(roles.map((role) => role.code)),
      profile: {
        mainGateScope: profile?.mainGateScope ?? 'ALL',
        departmentGateScope: profile?.departmentGateScope ?? 'ALL',
      },
      eligibleLocationIds: eligibility
        .filter((row) => {
          if (row.accessStatus !== 'ACTIVE' || !row.location.isActive) return false;
          if (!row.isTemporary) return true;
          const now = Date.now();
          const fromOk = !row.validFrom || row.validFrom.getTime() <= now;
          const untilOk = !row.validUntil || row.validUntil.getTime() > now;
          return fromOk && untilOk;
        })
        .map((row) => row.locationId),
      permanentLocations: eligibility
        .filter((row) => !row.isTemporary)
        .map((row) => ({
          id: row.id,
          accessStatus: row.accessStatus,
          location: row.location,
          assignedBy: row.assigner,
          createdAt: row.createdAt,
        })),
      temporaryAccess: eligibility
        .filter((row) => row.isTemporary)
        .map((row) => ({
          id: row.id,
          accessStatus: row.accessStatus,
          validFrom: row.validFrom,
          validUntil: row.validUntil,
          reason: row.reason,
          revokedAt: row.revokedAt,
          location: row.location,
          grantedBy: row.assigner,
          createdAt: row.createdAt,
        })),
      gateLocations: catalog,
    };
  }

  async updateAccessProfile(
    userId: string,
    dto: UpdateGuardAccessDto,
    actorId: string,
  ) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, organizationId: true },
    });
    if (!user) throw new NotFoundException('User not found');

    await this.prisma.guardAccessProfile.upsert({
      where: { userId },
      create: {
        userId,
        mainGateScope: dto.mainGateScope ?? 'ALL',
        departmentGateScope: dto.departmentGateScope ?? 'ALL',
        updatedBy: actorId,
      },
      update: {
        ...(dto.mainGateScope ? { mainGateScope: dto.mainGateScope } : {}),
        ...(dto.departmentGateScope
          ? { departmentGateScope: dto.departmentGateScope }
          : {}),
        updatedBy: actorId,
      },
    });

    if (dto.locationIds) {
      await this.replacePermanentLocations(userId, dto.locationIds, actorId);
    } else {
      await this.audit(actorId, 'guard_access.updated', userId, {
        userId,
        mainGateScope: dto.mainGateScope ?? null,
        departmentGateScope: dto.departmentGateScope ?? null,
      });
    }
    return this.accessProfileView(userId);
  }

  async assignLocations(
    userId: string,
    dto: AssignGuardLocationsDto,
    actorId: string,
  ) {
    await this.assertUser(userId);
    await this.replacePermanentLocations(userId, dto.locationIds, actorId);
    return this.accessProfileView(userId);
  }

  async removeLocation(userId: string, locationId: string, actorId: string) {
    await this.assertUser(userId);
    const location = await this.findGateLocation(locationId);
    if (!location) throw new NotFoundException('Gate location not found');
    await this.prisma.guardLocationEligibility.deleteMany({
      where: { guardUserId: userId, locationId, isTemporary: false },
    });
    await this.audit(actorId, 'guard_access.location.removed', userId, {
      userId,
      locationId,
    });
    return this.accessProfileView(userId);
  }

  async grantTemporaryAccess(
    userId: string,
    dto: TemporaryGuardAccessDto,
    actorId: string,
  ) {
    await this.assertUser(userId);
    const location = await this.findGateLocation(dto.locationId);
    if (!location || !location.isActive || !location.locationType) {
      throw new NotFoundException('Gate location not found');
    }
    if (
      location.locationType.code !== MAIN_GATE &&
      location.locationType.code !== DEPARTMENT_GATE
    ) {
      throw new BadRequestException(
        'Temporary access can only be granted for a gate location',
      );
    }
    if (
      location.locationType.code === DEPARTMENT_GATE &&
      !location.departmentId
    ) {
      throw new BadRequestException(
        'This department gate is not linked to a department',
      );
    }
    const validFrom = new Date(dto.validFrom);
    const validUntil = new Date(dto.validUntil);
    if (Number.isNaN(validFrom.getTime()) || Number.isNaN(validUntil.getTime())) {
      throw new BadRequestException('Enter a valid temporary access window');
    }
    if (validUntil <= validFrom) {
      throw new BadRequestException(
        'The temporary access must end after it starts',
      );
    }
    if (validUntil <= new Date()) {
      throw new BadRequestException(
        'The temporary access end time must be in the future',
      );
    }
    const existing = await this.prisma.guardLocationEligibility.findUnique({
      where: {
        guardUserId_locationId_isTemporary: {
          guardUserId: userId,
          locationId: dto.locationId,
          isTemporary: true,
        },
      },
    });
    const data = {
      accessStatus: 'ACTIVE' as const,
      validFrom,
      validUntil,
      assignedBy: actorId,
      reason: dto.reason?.trim() || null,
      revokedAt: null,
      revokedBy: null,
    };
    const row = existing
      ? await this.prisma.guardLocationEligibility.update({
          where: { id: existing.id },
          data,
        })
      : await this.prisma.guardLocationEligibility.create({
          data: {
            guardUserId: userId,
            locationId: dto.locationId,
            isTemporary: true,
            ...data,
          },
        });
    await this.audit(actorId, 'guard_access.temporary.granted', userId, {
      userId,
      locationId: dto.locationId,
      eligibilityId: row.id,
      validFrom: validFrom.toISOString(),
      validUntil: validUntil.toISOString(),
    });
    return this.accessProfileView(userId);
  }

  async revokeTemporaryAccess(eligibilityId: string, actorId: string) {
    const row = await this.prisma.guardLocationEligibility.findUnique({
      where: { id: eligibilityId },
    });
    if (!row || !row.isTemporary) {
      throw new NotFoundException('Temporary gate access not found');
    }
    if (row.accessStatus === 'REVOKED') return this.accessProfileView(row.guardUserId);
    const updated = await this.prisma.guardLocationEligibility.update({
      where: { id: eligibilityId },
      data: {
        accessStatus: 'REVOKED',
        revokedAt: new Date(),
        revokedBy: actorId,
      },
    });
    await this.audit(actorId, 'guard_access.temporary.revoked', updated.guardUserId, {
      userId: updated.guardUserId,
      eligibilityId: updated.id,
      locationId: updated.locationId,
    });
    return this.accessProfileView(updated.guardUserId);
  }

  /** Marks expired temporary access rows as revoked. Returns the row count. */
  async expireTemporaryAccess(now = new Date()): Promise<number> {
    const result = await this.prisma.guardLocationEligibility.updateMany({
      where: {
        isTemporary: true,
        accessStatus: 'ACTIVE',
        validUntil: { lte: now },
      },
      data: { accessStatus: 'REVOKED', revokedAt: now },
    });
    return result.count;
  }

  private async assertUser(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true },
    });
    if (!user) throw new NotFoundException('User not found');
  }

  private async replacePermanentLocations(
    userId: string,
    locationIds: string[],
    actorId: string,
  ) {
    const uniqueIds = Array.from(new Set(locationIds));
    const locations = uniqueIds.length
      ? await this.prisma.location.findMany({
          where: {
            id: { in: uniqueIds },
            deletedAt: null,
            locationType: { code: { in: GATE_CATEGORIES } },
          },
          select: { id: true },
        })
      : [];
    if (locations.length !== uniqueIds.length) {
      throw new BadRequestException(
        'Only main gate and department gate locations can be assigned',
      );
    }
    await this.prisma.$transaction(async (transaction) => {
      await transaction.guardLocationEligibility.deleteMany({
        where: { guardUserId: userId, isTemporary: false },
      });
      if (uniqueIds.length) {
        await transaction.guardLocationEligibility.createMany({
          data: uniqueIds.map((locationId) => ({
            guardUserId: userId,
            locationId,
            isTemporary: false,
            accessStatus: 'ACTIVE' as const,
            assignedBy: actorId,
          })),
          skipDuplicates: true,
        });
      }
    });
    await this.audit(actorId, 'guard_access.locations.assigned', userId, {
      userId,
      locationIds: uniqueIds,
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
        entityType: 'User',
        entityId,
        summary,
        ...auditRequestMetadata(),
      },
    });
  }
}
