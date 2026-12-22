import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { auditRequestMetadata } from '../../common/audit-request-context.js';
import { TRASH_ENTITIES, type TrashEntity } from './trash.dto.js';

interface EntityDefinition {
  title: string;
  action: string;
}

const DEFINITIONS: Record<TrashEntity, EntityDefinition> = {
  departments: { title: 'Department', action: 'department.delete' },
  buildings: { title: 'Building', action: 'building.delete' },
  floors: { title: 'Floor', action: 'floor.delete' },
  locationTypes: { title: 'Location Type', action: 'location_type.delete' },
  locations: { title: 'Location', action: 'location.delete' },
  users: { title: 'User', action: 'user.delete' },
  roles: { title: 'Role', action: 'role.delete' },
};

export interface TrashRow {
  entity: TrashEntity;
  entityTitle: string;
  id: string;
  label: string;
  code: string | null;
  deletedAt: Date;
  deletedBy: string | null;
  deletedByName: string;
}

export interface TrashListResult {
  items: TrashRow[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  counts: Record<TrashEntity, number>;
}

@Injectable()
export class TrashService {
  constructor(private readonly prisma: PrismaService) {}

  /* ------------------------------------------------------------------ *
   * Listing
   * ------------------------------------------------------------------ */

  async list(query: {
    entity?: TrashEntity;
    search?: string;
    deletedBy?: string;
    from?: string;
    to?: string;
    page?: number;
    limit?: number;
  }): Promise<TrashListResult> {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.max(0, Math.min(query.limit ?? 10, 100));
    const search = query.search?.trim();
    const deletedAt = this.dateRange(query.from, query.to);
    const deletedBy = query.deletedBy || undefined;
    const text = search ?? '';

    const [departments, buildings, floors, locationTypes, locations, users, roles] =
      await Promise.all([
        this.prisma.department.findMany({
          where: {
            deletedAt,
            ...(deletedBy ? { deletedBy } : {}),
            ...(search
              ? {
                  OR: [
                    { name: { contains: text, mode: Prisma.QueryMode.insensitive } },
                    { code: { contains: text, mode: Prisma.QueryMode.insensitive } },
                  ],
                }
              : {}),
          },
          select: { id: true, name: true, code: true, deletedAt: true, deletedBy: true },
        }),
        this.prisma.building.findMany({
          where: {
            deletedAt,
            ...(deletedBy ? { deletedBy } : {}),
            ...(search
              ? {
                  OR: [
                    { name: { contains: text, mode: Prisma.QueryMode.insensitive } },
                    { code: { contains: text, mode: Prisma.QueryMode.insensitive } },
                  ],
                }
              : {}),
          },
          select: { id: true, name: true, code: true, deletedAt: true, deletedBy: true },
        }),
        this.prisma.floor.findMany({
          where: {
            deletedAt,
            ...(deletedBy ? { deletedBy } : {}),
            ...(search
              ? {
                  OR: [
                    { name: { contains: text, mode: Prisma.QueryMode.insensitive } },
                    { code: { contains: text, mode: Prisma.QueryMode.insensitive } },
                  ],
                }
              : {}),
          },
          select: { id: true, name: true, code: true, deletedAt: true, deletedBy: true },
        }),
        this.prisma.locationType.findMany({
          where: {
            deletedAt,
            ...(deletedBy ? { deletedBy } : {}),
            ...(search
              ? {
                  OR: [
                    { name: { contains: text, mode: Prisma.QueryMode.insensitive } },
                    { code: { contains: text, mode: Prisma.QueryMode.insensitive } },
                  ],
                }
              : {}),
          },
          select: { id: true, name: true, code: true, deletedAt: true, deletedBy: true },
        }),
        this.prisma.location.findMany({
          where: {
            deletedAt,
            ...(deletedBy ? { deletedBy } : {}),
            ...(search
              ? {
                  OR: [
                    { name: { contains: text, mode: Prisma.QueryMode.insensitive } },
                    { code: { contains: text, mode: Prisma.QueryMode.insensitive } },
                  ],
                }
              : {}),
          },
          select: { id: true, name: true, code: true, deletedAt: true, deletedBy: true },
        }),
        this.prisma.user.findMany({
          where: {
            deletedAt,
            ...(deletedBy ? { deletedBy } : {}),
            ...(search
              ? {
                  OR: [
                    { fullName: { contains: text, mode: Prisma.QueryMode.insensitive } },
                    { email: { contains: text, mode: Prisma.QueryMode.insensitive } },
                  ],
                }
              : {}),
          },
          select: {
            id: true,
            fullName: true,
            email: true,
            deletedAt: true,
            deletedBy: true,
          },
        }),
        this.prisma.role.findMany({
          where: {
            deletedAt,
            ...(deletedBy ? { deletedBy } : {}),
            ...(search
              ? {
                  OR: [
                    { name: { contains: text, mode: Prisma.QueryMode.insensitive } },
                    { code: { contains: text, mode: Prisma.QueryMode.insensitive } },
                  ],
                }
              : {}),
          },
          select: { id: true, name: true, code: true, deletedAt: true, deletedBy: true },
        }),
      ]);

    const rows: TrashRow[] = [
      ...departments.map((row) =>
        this.row('departments', row.id, row.name, row.code, row.deletedAt, row.deletedBy),
      ),
      ...buildings.map((row) =>
        this.row('buildings', row.id, row.name, row.code, row.deletedAt, row.deletedBy),
      ),
      ...floors.map((row) =>
        this.row('floors', row.id, row.name, row.code, row.deletedAt, row.deletedBy),
      ),
      ...locationTypes.map((row) =>
        this.row('locationTypes', row.id, row.name, row.code, row.deletedAt, row.deletedBy),
      ),
      ...locations.map((row) =>
        this.row('locations', row.id, row.name, row.code, row.deletedAt, row.deletedBy),
      ),
      ...users.map((row) =>
        this.row('users', row.id, row.fullName, row.email, row.deletedAt, row.deletedBy),
      ),
      ...roles.map((row) =>
        this.row('roles', row.id, row.name, row.code, row.deletedAt, row.deletedBy),
      ),
    ];

    const counts = Object.fromEntries(
      TRASH_ENTITIES.map((entity) => [
        entity,
        rows.filter((row) => row.entity === entity).length,
      ]),
    ) as Record<TrashEntity, number>;

    const names = await this.deletedByNames(
      rows.map((row) => row.deletedBy).filter((id): id is string => Boolean(id)),
    );
    for (const row of rows) {
      row.deletedByName = row.deletedBy ? (names.get(row.deletedBy) ?? 'Unknown user') : 'System';
    }

    const filtered = query.entity ? rows.filter((row) => row.entity === query.entity) : rows;
    filtered.sort(
      (a, b) => b.deletedAt.getTime() - a.deletedAt.getTime() || a.label.localeCompare(b.label),
    );

    const total = filtered.length;
    const effectiveLimit = limit === 0 ? Math.max(total, 1) : limit;
    const totalPages = Math.max(1, Math.ceil(total / effectiveLimit));
    const currentPage = Math.min(page, totalPages);
    const items = filtered.slice(
      (currentPage - 1) * effectiveLimit,
      currentPage * effectiveLimit,
    );

    return {
      items,
      page: currentPage,
      limit: limit === 0 ? total : limit,
      total,
      totalPages,
      counts,
    };
  }

  async deleters() {
    const selections = await Promise.all([
      this.prisma.department.findMany({
        where: { deletedAt: { not: null }, deletedBy: { not: null } },
        select: { deletedBy: true },
        distinct: ['deletedBy'],
      }),
      this.prisma.building.findMany({
        where: { deletedAt: { not: null }, deletedBy: { not: null } },
        select: { deletedBy: true },
        distinct: ['deletedBy'],
      }),
      this.prisma.floor.findMany({
        where: { deletedAt: { not: null }, deletedBy: { not: null } },
        select: { deletedBy: true },
        distinct: ['deletedBy'],
      }),
      this.prisma.locationType.findMany({
        where: { deletedAt: { not: null }, deletedBy: { not: null } },
        select: { deletedBy: true },
        distinct: ['deletedBy'],
      }),
      this.prisma.location.findMany({
        where: { deletedAt: { not: null }, deletedBy: { not: null } },
        select: { deletedBy: true },
        distinct: ['deletedBy'],
      }),
      this.prisma.user.findMany({
        where: { deletedAt: { not: null }, deletedBy: { not: null } },
        select: { deletedBy: true },
        distinct: ['deletedBy'],
      }),
      this.prisma.role.findMany({
        where: { deletedAt: { not: null }, deletedBy: { not: null } },
        select: { deletedBy: true },
        distinct: ['deletedBy'],
      }),
    ]);
    const ids = Array.from(
      new Set(
        selections
          .flat()
          .map((row) => row.deletedBy)
          .filter((id): id is string => Boolean(id)),
      ),
    );
    if (!ids.length) return [];
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, fullName: true, email: true },
    });
    return users
      .map((user) => ({ id: user.id, label: user.fullName || user.email, email: user.email }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  /* ------------------------------------------------------------------ *
   * Soft delete (used by the entity modules)
   * ------------------------------------------------------------------ */

  async softDelete(
    entity: TrashEntity,
    id: string,
    actorId: string,
    options: { cascade?: boolean } = {},
  ): Promise<{ message: string }> {
    switch (entity) {
      case 'departments':
        return this.deleteDepartment(id, actorId);
      case 'buildings':
        return this.deleteBuilding(id, actorId, Boolean(options.cascade));
      case 'floors':
        return this.deleteFloor(id, actorId, Boolean(options.cascade));
      case 'locationTypes':
        return this.deleteLocationType(id, actorId);
      case 'locations':
        return this.deleteLocation(id, actorId);
      case 'users':
        return this.deleteUser(id, actorId);
      case 'roles':
        return this.deleteRole(id, actorId);
      default:
        throw new NotFoundException('Unsupported Trash entity');
    }
  }

  private async deleteDepartment(id: string, actorId: string) {
    const department = await this.prisma.department.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, name: true, code: true },
    });
    if (!department) throw new NotFoundException('Department not found');

    const [buildings, users] = await Promise.all([
      this.prisma.buildingDepartment.count({ where: { departmentId: id } }),
      this.prisma.employeeProfile.count({ where: { departmentId: id } }),
    ]);
    const now = new Date();
    await this.prisma.$transaction(async (transaction) => {
      // Buildings and users are not deleted with the department: they are only detached.
      await transaction.buildingDepartment.deleteMany({ where: { departmentId: id } });
      await transaction.floor.updateMany({
        where: { departmentId: id },
        data: { departmentId: null },
      });
      await transaction.location.updateMany({
        where: { departmentId: id },
        data: { departmentId: null },
      });
      await transaction.employeeProfile.updateMany({
        where: { departmentId: id },
        data: { departmentId: null },
      });
      await transaction.userRoleAssignment.updateMany({
        where: { departmentId: id },
        data: { departmentId: null },
      });
      await transaction.department.update({
        where: { id },
        data: { deletedAt: now, deletedBy: actorId, isActive: false, headUserId: null },
      });
    });
    await this.audit(actorId, DEFINITIONS.departments.action, 'Department', id, {
      name: department.name,
      code: department.code,
      detachedBuildings: buildings,
      detachedUsers: users,
    });
    return {
      message: `Department moved to Trash. ${buildings} building(s) and ${users} user(s) were detached.`,
    };
  }

  private async deleteBuilding(id: string, actorId: string, cascade: boolean) {
    const building = await this.prisma.building.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, name: true, code: true },
    });
    if (!building) throw new NotFoundException('Building not found');

    const floors = await this.prisma.floor.findMany({
      where: { buildingId: id, deletedAt: null },
      select: { id: true },
    });
    const floorIds = floors.map((floor) => floor.id);
    const locationWhere: Prisma.LocationWhereInput = {
      deletedAt: null,
      OR: [
        { buildingId: id },
        ...(floorIds.length ? [{ floorId: { in: floorIds } }] : []),
      ],
    };
    const locations = await this.prisma.location.count({ where: locationWhere });
    if (!cascade && (floorIds.length > 0 || locations > 0)) {
      throw new ConflictException(
        `This building has ${floorIds.length} floor(s) and ${locations} location(s) linked. Confirm deleting them along with the building.`,
      );
    }

    const now = new Date();
    await this.prisma.$transaction(async (transaction) => {
      if (locations > 0) {
        await transaction.location.updateMany({
          where: locationWhere,
          data: { deletedAt: now, deletedBy: actorId, isActive: false },
        });
      }
      if (floorIds.length > 0) {
        await transaction.floor.updateMany({
          where: { buildingId: id, deletedAt: null },
          data: { deletedAt: now, deletedBy: actorId, isActive: false },
        });
      }
      await transaction.buildingDepartment.deleteMany({ where: { buildingId: id } });
      await transaction.building.update({
        where: { id },
        data: {
          deletedAt: now,
          deletedBy: actorId,
          isActive: false,
          inchargeUserId: null,
        },
      });
    });
    await this.audit(actorId, DEFINITIONS.buildings.action, 'Building', id, {
      name: building.name,
      code: building.code,
      deletedFloors: floorIds.length,
      deletedLocations: locations,
    });
    return {
      message: `Building moved to Trash with ${floorIds.length} floor(s) and ${locations} location(s).`,
    };
  }

  private async deleteFloor(id: string, actorId: string, cascade: boolean) {
    const floor = await this.prisma.floor.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, name: true, code: true, buildingId: true },
    });
    if (!floor) throw new NotFoundException('Floor not found');

    const locationWhere: Prisma.LocationWhereInput = { floorId: id, deletedAt: null };
    const locations = await this.prisma.location.count({ where: locationWhere });
    if (!cascade && locations > 0) {
      throw new ConflictException(
        `This floor has ${locations} location(s) linked. Confirm deleting them along with the floor.`,
      );
    }

    const now = new Date();
    await this.prisma.$transaction(async (transaction) => {
      if (locations > 0) {
        await transaction.location.updateMany({
          where: locationWhere,
          data: { deletedAt: now, deletedBy: actorId, isActive: false },
        });
      }
      await transaction.floor.update({
        where: { id },
        data: { deletedAt: now, deletedBy: actorId, isActive: false, inchargeUserId: null },
      });
    });
    await this.audit(actorId, DEFINITIONS.floors.action, 'Floor', id, {
      name: floor.name,
      code: floor.code,
      buildingId: floor.buildingId,
      deletedLocations: locations,
    });
    return {
      message: `Floor moved to Trash with ${locations} location(s).`,
    };
  }

  private async deleteLocationType(id: string, actorId: string) {
    const type = await this.prisma.locationType.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, name: true, code: true, isSystem: true },
    });
    if (!type) throw new NotFoundException('Location type not found');
    if (type.isSystem) {
      throw new ForbiddenException('System location types cannot be deleted');
    }
    const now = new Date();
    await this.prisma.locationType.update({
      where: { id },
      data: { deletedAt: now, deletedBy: actorId, isActive: false },
    });
    await this.audit(actorId, DEFINITIONS.locationTypes.action, 'LocationType', id, {
      name: type.name,
      code: type.code,
    });
    return { message: 'Location type moved to Trash.' };
  }

  private async deleteLocation(id: string, actorId: string) {
    const location = await this.prisma.location.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, name: true, code: true },
    });
    if (!location) throw new NotFoundException('Location not found');
    const now = new Date();
    await this.prisma.$transaction(async (transaction) => {
      await transaction.location.updateMany({
        where: { parentLocationId: id },
        data: { parentLocationId: null },
      });
      await transaction.location.update({
        where: { id },
        data: {
          deletedAt: now,
          deletedBy: actorId,
          isActive: false,
          incharges: { set: [] },
        },
      });
    });
    await this.audit(actorId, DEFINITIONS.locations.action, 'Location', id, {
      name: location.name,
      code: location.code,
    });
    return { message: 'Location moved to Trash.' };
  }

  private async deleteUser(id: string, actorId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, fullName: true, email: true },
    });
    if (!user) throw new NotFoundException('User not found');
    const now = new Date();
    await this.prisma.$transaction(async (transaction) => {
      await transaction.authSession.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: now },
      });
      // Clear leadership and incharge references so the account no longer owns records.
      await transaction.department.updateMany({
        where: { headUserId: id },
        data: { headUserId: null },
      });
      await transaction.building.updateMany({
        where: { inchargeUserId: id },
        data: { inchargeUserId: null },
      });
      await transaction.floor.updateMany({
        where: { inchargeUserId: id },
        data: { inchargeUserId: null },
      });
      await transaction.user.update({
        where: { id },
        data: {
          deletedAt: now,
          deletedBy: actorId,
          inchargeLocations: { set: [] },
        },
      });
    });
    await this.audit(actorId, DEFINITIONS.users.action, 'User', id, {
      email: user.email,
      fullName: user.fullName,
    });
    return { message: 'User moved to Trash.' };
  }

  private async deleteRole(id: string, actorId: string) {
    const role = await this.prisma.role.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, name: true, code: true },
    });
    if (!role) throw new NotFoundException('Role not found');
    const now = new Date();
    await this.prisma.$transaction(async (transaction) => {
      await transaction.userRoleAssignment.updateMany({
        where: { roleId: id },
        data: { isActive: false },
      });
      await transaction.role.update({
        where: { id },
        data: { deletedAt: now, deletedBy: actorId, isActive: false },
      });
    });
    await this.audit(actorId, DEFINITIONS.roles.action, 'Role', id, {
      name: role.name,
      code: role.code,
    });
    return { message: 'Role moved to Trash.' };
  }

  /* ------------------------------------------------------------------ *
   * Restore / permanent delete
   * ------------------------------------------------------------------ */

  async restore(entity: TrashEntity, id: string, actorId: string) {
    this.assertEntity(entity);
    let label = '';
    try {
      switch (entity) {
        case 'departments': {
          const record = await this.prisma.department.findFirst({
            where: { id, deletedAt: { not: null } },
            select: { name: true },
          });
          if (!record) throw new NotFoundException('Trash record not found');
          await this.prisma.department.update({
            where: { id },
            data: { deletedAt: null, deletedBy: null, isActive: true },
          });
          label = record.name;
          break;
        }
        case 'buildings': {
          const record = await this.prisma.building.findFirst({
            where: { id, deletedAt: { not: null } },
            select: { name: true },
          });
          if (!record) throw new NotFoundException('Trash record not found');
          await this.prisma.building.update({
            where: { id },
            data: { deletedAt: null, deletedBy: null, isActive: true },
          });
          label = record.name;
          break;
        }
        case 'floors': {
          const record = await this.prisma.floor.findFirst({
            where: { id, deletedAt: { not: null } },
            select: { name: true },
          });
          if (!record) throw new NotFoundException('Trash record not found');
          await this.prisma.floor.update({
            where: { id },
            data: { deletedAt: null, deletedBy: null, isActive: true },
          });
          label = record.name;
          break;
        }
        case 'locationTypes': {
          const record = await this.prisma.locationType.findFirst({
            where: { id, deletedAt: { not: null } },
            select: { name: true },
          });
          if (!record) throw new NotFoundException('Trash record not found');
          await this.prisma.locationType.update({
            where: { id },
            data: { deletedAt: null, deletedBy: null, isActive: true },
          });
          label = record.name;
          break;
        }
        case 'locations': {
          const record = await this.prisma.location.findFirst({
            where: { id, deletedAt: { not: null } },
            select: { name: true },
          });
          if (!record) throw new NotFoundException('Trash record not found');
          await this.prisma.location.update({
            where: { id },
            data: { deletedAt: null, deletedBy: null, isActive: true },
          });
          label = record.name;
          break;
        }
        case 'users': {
          const record = await this.prisma.user.findFirst({
            where: { id, deletedAt: { not: null } },
            select: { fullName: true },
          });
          if (!record) throw new NotFoundException('Trash record not found');
          await this.prisma.user.update({
            where: { id },
            data: { deletedAt: null, deletedBy: null },
          });
          label = record.fullName;
          break;
        }
        case 'roles': {
          const record = await this.prisma.role.findFirst({
            where: { id, deletedAt: { not: null } },
            select: { name: true },
          });
          if (!record) throw new NotFoundException('Trash record not found');
          await this.prisma.role.update({
            where: { id },
            data: { deletedAt: null, deletedBy: null, isActive: true },
          });
          label = record.name;
          break;
        }
      }
    } catch (error) {
      this.rethrowForeign(error, 'This record cannot be restored while a conflicting record exists.');
    }
    await this.audit(actorId, 'trash.restore', DEFINITIONS[entity].title, id, {
      name: label,
      entity: DEFINITIONS[entity].title,
    });
    return { message: `${DEFINITIONS[entity].title} restored.` };
  }

  async permanentDelete(entity: TrashEntity, id: string, actorId: string) {
    this.assertEntity(entity);
    let label = '';
    try {
      await this.prisma.$transaction(async (transaction) => {
        switch (entity) {
          case 'departments': {
            const record = await transaction.department.findFirst({
              where: { id, deletedAt: { not: null } },
              select: { name: true },
            });
            if (!record) throw new NotFoundException('Trash record not found');
            label = record.name;
            await transaction.buildingDepartment.deleteMany({ where: { departmentId: id } });
            await transaction.employeeProfile.updateMany({
              where: { departmentId: id },
              data: { departmentId: null },
            });
            await transaction.department.delete({ where: { id } });
            break;
          }
          case 'buildings': {
            const record = await transaction.building.findFirst({
              where: { id, deletedAt: { not: null } },
              select: { name: true, floors: { select: { id: true } } },
            });
            if (!record) throw new NotFoundException('Trash record not found');
            label = record.name;
            const floorIds = record.floors.map((floor) => floor.id);
            const [activeFloors, activeLocations] = await Promise.all([
              transaction.floor.count({ where: { buildingId: id, deletedAt: null } }),
              transaction.location.count({
                where: {
                  deletedAt: null,
                  OR: [{ buildingId: id }, { floorId: { in: floorIds } }],
                },
              }),
            ]);
            if (activeFloors > 0 || activeLocations > 0) {
              throw new ConflictException(
                'This building still has active floors or locations. Delete them first.',
              );
            }
            await transaction.location.deleteMany({
              where: {
                OR: [{ buildingId: id }, { floorId: { in: floorIds } }],
              },
            });
            await transaction.buildingDepartment.deleteMany({ where: { buildingId: id } });
            await transaction.floor.deleteMany({ where: { buildingId: id } });
            await transaction.building.delete({ where: { id } });
            break;
          }
          case 'floors': {
            const record = await transaction.floor.findFirst({
              where: { id, deletedAt: { not: null } },
              select: { name: true },
            });
            if (!record) throw new NotFoundException('Trash record not found');
            label = record.name;
            const activeLocations = await transaction.location.count({
              where: { floorId: id, deletedAt: null },
            });
            if (activeLocations > 0) {
              throw new ConflictException(
                'This floor still has active locations. Delete them first.',
              );
            }
            await transaction.location.deleteMany({ where: { floorId: id } });
            await transaction.floor.delete({ where: { id } });
            break;
          }
          case 'locationTypes': {
            const record = await transaction.locationType.findFirst({
              where: { id, deletedAt: { not: null } },
              select: { name: true },
            });
            if (!record) throw new NotFoundException('Trash record not found');
            label = record.name;
            await transaction.location.updateMany({
              where: { locationTypeId: id },
              data: { locationTypeId: null },
            });
            await transaction.locationType.delete({ where: { id } });
            break;
          }
          case 'locations': {
            const record = await transaction.location.findFirst({
              where: { id, deletedAt: { not: null } },
              select: { name: true },
            });
            if (!record) throw new NotFoundException('Trash record not found');
            label = record.name;
            await transaction.location.updateMany({
              where: { parentLocationId: id },
              data: { parentLocationId: null },
            });
            await transaction.userRoleAssignment.updateMany({
              where: { locationId: id },
              data: { locationId: null },
            });
            await transaction.location.delete({ where: { id } });
            break;
          }
          case 'users': {
            const record = await transaction.user.findFirst({
              where: { id, deletedAt: { not: null } },
              select: { fullName: true },
            });
            if (!record) throw new NotFoundException('Trash record not found');
            label = record.fullName;
            await transaction.user.delete({ where: { id } });
            break;
          }
          case 'roles': {
            const record = await transaction.role.findFirst({
              where: { id, deletedAt: { not: null } },
              select: { name: true },
            });
            if (!record) throw new NotFoundException('Trash record not found');
            label = record.name;
            await transaction.userRoleAssignment.deleteMany({ where: { roleId: id } });
            await transaction.rolePermission.deleteMany({ where: { roleId: id } });
            await transaction.role.delete({ where: { id } });
            break;
          }
        }
      });
    } catch (error) {
      this.rethrowForeign(
        error,
        'This record is still referenced by other records and cannot be permanently deleted.',
      );
    }
    await this.audit(actorId, 'trash.permanent_delete', DEFINITIONS[entity].title, id, {
      name: label,
      entity: DEFINITIONS[entity].title,
    });
    return { message: `${DEFINITIONS[entity].title} permanently deleted.` };
  }

  async bulkRestore(records: Array<{ entity: TrashEntity; id: string }>, actorId: string) {
    return this.bulk(records, (record) => this.restore(record.entity, record.id, actorId));
  }

  async bulkPermanentDelete(
    records: Array<{ entity: TrashEntity; id: string }>,
    actorId: string,
  ) {
    return this.bulk(records, (record) =>
      this.permanentDelete(record.entity, record.id, actorId),
    );
  }

  private async bulk(
    records: Array<{ entity: TrashEntity; id: string }>,
    action: (record: { entity: TrashEntity; id: string }) => Promise<{ message: string }>,
  ) {
    const results: Array<{
      entity: TrashEntity;
      id: string;
      success: boolean;
      message: string;
    }> = [];
    for (const record of records) {
      try {
        const result = await action(record);
        results.push({ ...record, success: true, message: result.message });
      } catch (error) {
        if (!(error instanceof HttpException)) throw error;
        const response = error.getResponse();
        const message =
          typeof response === 'string'
            ? response
            : typeof response === 'object' &&
                response !== null &&
                'message' in response &&
                typeof response.message === 'string'
              ? response.message
              : 'Trash action failed.';
        results.push({ ...record, success: false, message });
      }
    }
    const failed = results.filter((result) => !result.success);
    const successful = results.length - failed.length;
    return {
      message:
        failed.length === 0
          ? `${successful} record(s) processed successfully.`
          : `${successful} of ${results.length} record(s) processed. ${failed[0].message}`,
      results,
    };
  }

  /* ------------------------------------------------------------------ *
   * Helpers
   * ------------------------------------------------------------------ */

  private row(
    entity: TrashEntity,
    id: string,
    label: string,
    code: string | null,
    deletedAt: Date | null,
    deletedBy: string | null,
  ): TrashRow {
    return {
      entity,
      entityTitle: DEFINITIONS[entity].title,
      id,
      label,
      code,
      deletedAt: deletedAt ?? new Date(),
      deletedBy,
      deletedByName: 'System',
    };
  }

  private dateRange(from?: string, to?: string): Prisma.DateTimeNullableFilter {
    const range: Prisma.DateTimeNullableFilter = { not: null };
    if (from) range.gte = new Date(from);
    if (to) {
      range.lte = /^\d{4}-\d{2}-\d{2}$/.test(to)
        ? new Date(`${to}T23:59:59.999Z`)
        : new Date(to);
    }
    return range;
  }

  private async deletedByNames(ids: string[]) {
    const unique = Array.from(new Set(ids));
    if (!unique.length) return new Map<string, string>();
    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, fullName: true, email: true },
    });
    return new Map(users.map((user) => [user.id, user.fullName || user.email]));
  }

  private assertEntity(entity: string): asserts entity is TrashEntity {
    if (!(TRASH_ENTITIES as readonly string[]).includes(entity)) {
      throw new NotFoundException('Unsupported Trash entity');
    }
  }

  private rethrowForeign(error: unknown, message: string): never {
    if (error instanceof HttpException) throw error;
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      ['P2002', 'P2003', 'P2014'].includes(error.code)
    ) {
      throw new ConflictException(message);
    }
    throw error;
  }

  private async audit(
    actorId: string,
    action: string,
    entityType: string,
    entityId: string,
    summary: object,
  ) {
    await this.prisma.auditLog.create({
      data: {
        actorId,
        action,
        entityType,
        entityId,
        summary,
        ...auditRequestMetadata(),
      },
    });
  }
}
