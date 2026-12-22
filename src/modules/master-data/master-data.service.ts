import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type RoleScopeType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { TrashService } from '../trash/trash.service.js';
import { LocationQrService } from '../guard-duty/location-qr.service.js';
import { auditRequestMetadata } from '../../common/audit-request-context.js';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import type {
  CreateBuildingDto,
  CreateDepartmentDto,
  CreateDesignationDto,
  CreateFloorDto,
  CreateFloorsBatchDto,
  CreateLocationDto,
  CreateLocationTypeDto,
  MasterDataEmployeeQueryDto,
  MasterDataListQueryDto,
  MasterDataOptionsQueryDto,
  UpdateBuildingDto,
  UpdateDepartmentDto,
  UpdateDesignationDto,
  UpdateFloorDto,
  UpdateLocationDto,
  UpdateLocationTypeDto,
} from './master-data.dto.js';

const INCHARGE_SELECT = {
  id: true,
  fullName: true,
  email: true,
  status: true,
  employeeProfile: { select: { designation: true } },
} satisfies Prisma.UserSelect;

const LOCATION_LIST_INCHARGE_SELECT = {
  ...INCHARGE_SELECT,
  profilePhotoPath: true,
} satisfies Prisma.UserSelect;

@Injectable()
export class MasterDataService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly trash: TrashService,
    private readonly locationQr: LocationQrService,
  ) {}

  /* ------------------------------------------------------------------ *
   * Designations
   * ------------------------------------------------------------------ */

  async listDesignations(
    query: MasterDataListQueryDto,
  ) {
    const organization = await this.organization();
    const pagination = this.pagination(query);
    const where: Prisma.DesignationWhereInput = {
      organizationId: organization.id,
      ...(query.search
        ? {
            OR: [
              {
                name: {
                  contains: query.search.trim(),
                  mode: 'insensitive',
                },
              },
              {
                description: {
                  contains: query.search.trim(),
                  mode: 'insensitive',
                },
              },
            ],
          }
        : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.designation.findMany({
        where,
        ...pagination.args,
        orderBy: { name: 'asc' },
      }),
      this.prisma.designation.count({ where }),
    ]);
    return this.page(items, pagination.page, pagination.limit, total);
  }

  async createDesignation(
    dto: CreateDesignationDto,
    actor: AuthenticatedUser,
  ) {
    const organization = await this.organization();
    try {
      const designation = await this.prisma.designation.create({
        data: {
          organizationId: organization.id,
          name: dto.name.trim(),
          description: dto.description?.trim() || null,
          isActive: dto.isActive ?? true,
        },
      });
      await this.audit(
        actor.id,
        'designation.create',
        'Designation',
        designation.id,
        { name: designation.name },
      );
      return designation;
    } catch (error) {
      this.rethrowUnique(error, 'A designation with this name already exists');
    }
  }

  async updateDesignation(
    id: string,
    dto: UpdateDesignationDto,
    actor: AuthenticatedUser,
  ) {
    const organization = await this.organization();
    const current = await this.prisma.designation.findFirst({
      where: { id, organizationId: organization.id },
    });
    if (!current) throw new NotFoundException('Designation not found');
    try {
      const designation = await this.prisma.designation.update({
        where: { id },
        data: {
          name: dto.name?.trim(),
          description:
            dto.description === undefined
              ? undefined
              : dto.description?.trim() || null,
          isActive: dto.isActive,
        },
      });
      await this.audit(actor.id, 'designation.update', 'Designation', id, {
        changedFields: Object.keys(dto),
      });
      return designation;
    } catch (error) {
      this.rethrowUnique(error, 'A designation with this name already exists');
    }
  }

  /* ------------------------------------------------------------------ *
   * Departments
   * ------------------------------------------------------------------ */

  async listDepartments(
    query: MasterDataListQueryDto,
    actor: AuthenticatedUser,
  ) {
    const pagination = this.pagination(query);
    const where: Prisma.DepartmentWhereInput = {
      ...this.departmentScopeWhere(actor),
      deletedAt: null,
      ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
      ...(query.buildingId
        ? { buildings: { some: { buildingId: query.buildingId } } }
        : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search.trim(), mode: 'insensitive' } },
              { code: { contains: query.search.trim(), mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.department.findMany({
        where,
        ...pagination.args,
        orderBy: { name: 'asc' },
        include: {
          ...this.departmentInclude,
          head: { select: LOCATION_LIST_INCHARGE_SELECT },
        },
      }),
      this.prisma.department.count({ where }),
    ]);
    const serializedItems = items.map((department) => ({
      ...department,
      head: department.head
        ? (() => {
            const { profilePhotoPath, ...head } = department.head;
            return {
              ...head,
              profilePhotoUrl: profilePhotoPath
                ? `/admin/users/${head.id}/photo`
                : null,
            };
          })()
        : null,
    }));
    return this.page(
      serializedItems,
      pagination.page,
      pagination.limit,
      total,
    );
  }

  async departmentOptions(
    query: MasterDataOptionsQueryDto,
    actor: AuthenticatedUser,
  ) {
    return this.prisma.department.findMany({
      where: {
        ...this.departmentScopeWhere(actor),
        deletedAt: null,
        isActive: true,
        ...(query.buildingId
          ? { buildings: { some: { buildingId: query.buildingId } } }
          : {}),
        ...(query.search
          ? {
              OR: [
                {
                  name: { contains: query.search.trim(), mode: 'insensitive' },
                },
                {
                  code: { contains: query.search.trim(), mode: 'insensitive' },
                },
              ],
            }
          : {}),
      },
      take: query.limit,
      orderBy: { name: 'asc' },
      select: { id: true, code: true, name: true },
    });
  }

  async getDepartment(id: string, actor: AuthenticatedUser) {
    const department = await this.prisma.department.findFirst({
      where: { id, deletedAt: null, ...this.departmentScopeWhere(actor) },
      include: this.departmentInclude,
    });
    if (!department) throw new NotFoundException('Department not found');
    return department;
  }

  async createDepartment(dto: CreateDepartmentDto, actor: AuthenticatedUser) {
    this.assertGlobalScope(actor);
    const organization = await this.organization();
    this.assertAssignPermission(
      'department.assign_hod',
      dto.headUserId,
      null,
      actor,
    );
    await this.assertIncharge(organization.id, dto.headUserId);
    const code =
      dto.code?.trim().toUpperCase() ??
      (await this.uniqueDepartmentCode(organization.id, dto.name));
    try {
      const department = await this.prisma.department.create({
        data: {
          organizationId: organization.id,
          code,
          name: dto.name.trim(),
          description: dto.description?.trim() || null,
          headUserId: dto.headUserId || null,
          isActive: dto.isActive ?? true,
        },
      });
      await this.audit(
        actor.id,
        'department.create',
        'Department',
        department.id,
        {
          code: department.code,
          name: department.name,
        },
      );
      return this.getDepartment(department.id, actor);
    } catch (error) {
      this.rethrowUnique(error, 'A department with this code already exists');
    }
  }

  async updateDepartment(
    id: string,
    dto: UpdateDepartmentDto,
    actor: AuthenticatedUser,
  ) {
    const current = await this.getDepartment(id, actor);
    const organization = await this.organization();
    this.assertAssignPermission(
      'department.assign_hod',
      dto.headUserId,
      current.headUserId,
      actor,
    );
    await this.assertIncharge(
      organization.id,
      dto.headUserId === undefined ? current.headUserId : dto.headUserId,
    );
    const code =
      dto.code === undefined ? undefined : dto.code.trim().toUpperCase();
    try {
      await this.prisma.department.update({
        where: { id },
        data: {
          code,
          name: dto.name?.trim(),
          description:
            dto.description === undefined
              ? undefined
              : dto.description?.trim() || null,
          headUserId: dto.headUserId === undefined ? undefined : dto.headUserId,
          isActive: dto.isActive,
        },
      });
      await this.audit(actor.id, 'department.update', 'Department', id, {
        changedFields: Object.keys(dto),
      });
      return this.getDepartment(id, actor);
    } catch (error) {
      this.rethrowUnique(error, 'A department with this code already exists');
    }
  }

  /* ------------------------------------------------------------------ *
   * Buildings
   * ------------------------------------------------------------------ */

  async listBuildings(query: MasterDataListQueryDto, actor: AuthenticatedUser) {
    const pagination = this.pagination(query);
    const where: Prisma.BuildingWhereInput = {
      ...this.buildingScopeWhere(actor),
      deletedAt: null,
      ...(query.departmentId
        ? { departments: { some: { departmentId: query.departmentId } } }
        : {}),
      ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search.trim(), mode: 'insensitive' } },
              { code: { contains: query.search.trim(), mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.building.findMany({
        where,
        ...pagination.args,
        orderBy: { name: 'asc' },
        include: this.buildingInclude,
      }),
      this.prisma.building.count({ where }),
    ]);
    return this.page(items, pagination.page, pagination.limit, total);
  }

  async buildingOptions(
    query: MasterDataOptionsQueryDto,
    actor: AuthenticatedUser,
  ) {
    return this.prisma.building.findMany({
      where: {
        ...this.buildingScopeWhere(actor),
        deletedAt: null,
        isActive: true,
        ...(query.departmentId
          ? { departments: { some: { departmentId: query.departmentId } } }
          : {}),
        ...(query.search
          ? {
              OR: [
                {
                  name: { contains: query.search.trim(), mode: 'insensitive' },
                },
                {
                  code: { contains: query.search.trim(), mode: 'insensitive' },
                },
              ],
            }
          : {}),
      },
      take: query.limit,
      orderBy: { name: 'asc' },
      select: { id: true, code: true, name: true },
    });
  }

  async getBuilding(id: string, actor: AuthenticatedUser) {
    const building = await this.prisma.building.findFirst({
      where: { id, deletedAt: null, ...this.buildingScopeWhere(actor) },
      include: this.buildingInclude,
    });
    if (!building) throw new NotFoundException('Building not found');
    return building;
  }

  async createBuilding(dto: CreateBuildingDto, actor: AuthenticatedUser) {
    const organization = await this.organization();
    this.assertAssignPermission(
      'building.assign_incharge',
      dto.inchargeUserId,
      null,
      actor,
    );
    await this.assertIncharge(organization.id, dto.inchargeUserId);
    await this.assertDepartments(dto.departmentIds ?? [], organization.id);
    const code =
      dto.code?.trim().toUpperCase() ??
      (await this.uniqueBuildingCode(organization.id, dto.name));
    try {
      const building = await this.prisma.building.create({
        data: {
          organizationId: organization.id,
          code,
          name: dto.name.trim(),
          address: dto.address?.trim() || null,
          description: dto.description?.trim() || null,
          inchargeUserId: dto.inchargeUserId || null,
          isActive: dto.isActive ?? true,
          departments: {
            create: (dto.departmentIds ?? []).map((departmentId) => ({
              departmentId,
            })),
          },
        },
      });
      await this.audit(actor.id, 'building.create', 'Building', building.id, {
        code: building.code,
        name: building.name,
      });
      return this.getBuilding(building.id, actor);
    } catch (error) {
      this.rethrowUnique(error, 'A building with this code already exists');
    }
  }

  async updateBuilding(
    id: string,
    dto: UpdateBuildingDto,
    actor: AuthenticatedUser,
  ) {
    const current = await this.getBuilding(id, actor);
    const organization = await this.organization();
    this.assertAssignPermission(
      'building.assign_incharge',
      dto.inchargeUserId,
      current.inchargeUserId,
      actor,
    );
    await this.assertIncharge(
      organization.id,
      dto.inchargeUserId === undefined
        ? current.inchargeUserId
        : dto.inchargeUserId,
    );
    if (dto.departmentIds !== undefined) {
      await this.assertDepartments(dto.departmentIds, organization.id);
    }
    try {
      await this.prisma.$transaction(async (transaction) => {
        await transaction.building.update({
          where: { id },
          data: {
            code: dto.code?.trim().toUpperCase(),
            name: dto.name?.trim(),
            address:
              dto.address === undefined
                ? undefined
                : dto.address?.trim() || null,
            description:
              dto.description === undefined
                ? undefined
                : dto.description?.trim() || null,
            inchargeUserId:
              dto.inchargeUserId === undefined ? undefined : dto.inchargeUserId,
            isActive: dto.isActive,
          },
        });
        if (dto.departmentIds !== undefined) {
          await transaction.buildingDepartment.deleteMany({
            where: { buildingId: id },
          });
          if (dto.departmentIds.length) {
            await transaction.buildingDepartment.createMany({
              data: dto.departmentIds.map((departmentId) => ({
                buildingId: id,
                departmentId,
              })),
            });
          }
        }
      });
      await this.audit(actor.id, 'building.update', 'Building', id, {
        changedFields: Object.keys(dto),
      });
      return this.getBuilding(id, actor);
    } catch (error) {
      this.rethrowUnique(error, 'A building with this code already exists');
    }
  }

  /* ------------------------------------------------------------------ *
   * Floors
   * ------------------------------------------------------------------ */

  async listFloors(query: MasterDataListQueryDto, actor: AuthenticatedUser) {
    const pagination = this.pagination(query);
    const where: Prisma.FloorWhereInput = {
      ...this.floorScopeWhere(actor),
      deletedAt: null,
      ...(query.buildingId ? { buildingId: query.buildingId } : {}),
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search.trim(), mode: 'insensitive' } },
              { code: { contains: query.search.trim(), mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.floor.findMany({
        where,
        ...pagination.args,
        orderBy: [{ building: { name: 'asc' } }, { floorNumber: 'asc' }],
        include: this.floorInclude,
      }),
      this.prisma.floor.count({ where }),
    ]);
    return this.page(items, pagination.page, pagination.limit, total);
  }

  async floorOptions(
    query: MasterDataOptionsQueryDto,
    actor: AuthenticatedUser,
  ) {
    return this.prisma.floor.findMany({
      where: {
        ...this.floorScopeWhere(actor),
        deletedAt: null,
        isActive: true,
        ...(query.buildingId ? { buildingId: query.buildingId } : {}),
        ...(query.departmentId ? { departmentId: query.departmentId } : {}),
        ...(query.search
          ? {
              OR: [
                {
                  name: { contains: query.search.trim(), mode: 'insensitive' },
                },
                {
                  code: { contains: query.search.trim(), mode: 'insensitive' },
                },
              ],
            }
          : {}),
      },
      take: query.limit,
      orderBy: [{ building: { name: 'asc' } }, { floorNumber: 'asc' }],
      select: {
        id: true,
        code: true,
        name: true,
        floorNumber: true,
        buildingId: true,
        departmentId: true,
      },
    });
  }

  async getFloor(id: string, actor: AuthenticatedUser) {
    const floor = await this.prisma.floor.findFirst({
      where: { id, deletedAt: null, ...this.floorScopeWhere(actor) },
      include: this.floorInclude,
    });
    if (!floor) throw new NotFoundException('Floor not found');
    return floor;
  }

  async createFloor(dto: CreateFloorDto, actor: AuthenticatedUser) {
    const building = await this.activeBuilding(dto.buildingId, actor);
    await this.assertFloorDepartment(dto.departmentId, building);
    const organization = await this.organization();
    this.assertAssignPermission(
      'floor.assign_incharge',
      dto.inchargeUserId,
      null,
      actor,
    );
    await this.assertIncharge(organization.id, dto.inchargeUserId);
    const code =
      dto.code?.trim().toUpperCase() ??
      (await this.uniqueFloorCode(building.id, dto.name));
    try {
      const floor = await this.prisma.floor.create({
        data: {
          buildingId: building.id,
          departmentId: dto.departmentId || null,
          code,
          name: dto.name.trim(),
          floorNumber:
            dto.floorNumber?.trim() ||
            (await this.nextFloorNumber(building.id)),
          description: dto.description?.trim() || null,
          inchargeUserId: dto.inchargeUserId || null,
          isActive: dto.isActive ?? true,
        },
      });
      await this.audit(actor.id, 'floor.create', 'Floor', floor.id, {
        code: floor.code,
        buildingId: floor.buildingId,
      });
      return this.getFloor(floor.id, actor);
    } catch (error) {
      this.rethrowUnique(
        error,
        'A floor with this code already exists in this building',
      );
    }
  }

  async createFloorsBatch(dto: CreateFloorsBatchDto, actor: AuthenticatedUser) {
    const building = await this.activeBuilding(dto.buildingId, actor);
    await this.assertFloorDepartment(dto.departmentId, building);
    const organization = await this.organization();
    this.assertAssignPermission(
      'floor.assign_incharge',
      dto.inchargeUserId,
      null,
      actor,
    );
    await this.assertIncharge(organization.id, dto.inchargeUserId);
    const names = dto.names.map((name) => name.trim());
    if (!names.length) {
      throw new ConflictException('Provide at least one floor name');
    }
    const seen = new Set<string>();
    for (const name of names) {
      const key = name.toLowerCase();
      if (seen.has(key)) {
        throw new ConflictException(`Duplicate floor name: ${name}`);
      }
      seen.add(key);
    }
    try {
      const createdIds = await this.prisma.$transaction(async (transaction) => {
        const currentFloors = await transaction.floor.findMany({
          where: { buildingId: building.id },
          select: { code: true },
        });
        const existing = new Set(currentFloors.map((floor) => floor.code));
        const startNumber = currentFloors.length;
        const ids: string[] = [];
        for (const [index, name] of names.entries()) {
          const code = this.floorCodeFromSet(existing, name);
          const floor = await transaction.floor.create({
            data: {
              buildingId: building.id,
              departmentId: dto.departmentId || null,
              code,
              name,
              floorNumber: String(startNumber + index + 1),
              inchargeUserId: dto.inchargeUserId || null,
              isActive: dto.isActive ?? true,
            },
          });
          ids.push(floor.id);
        }
        return ids;
      });
      await this.audit(
        actor.id,
        'floor.create_batch',
        'Floor',
        createdIds[0] ?? building.id,
        {
          buildingId: building.id,
          count: createdIds.length,
        },
      );
      return this.prisma.floor.findMany({
        where: { id: { in: createdIds } },
        orderBy: { floorNumber: 'asc' },
        include: this.floorInclude,
      });
    } catch (error) {
      this.rethrowUnique(
        error,
        'A floor with this code already exists in this building',
      );
    }
  }

  async updateFloor(id: string, dto: UpdateFloorDto, actor: AuthenticatedUser) {
    const current = await this.getFloor(id, actor);
    const buildingId = dto.buildingId ?? current.buildingId;
    const building = await this.activeBuilding(buildingId, actor);
    const departmentId =
      dto.departmentId === undefined ? current.departmentId : dto.departmentId;
    await this.assertFloorDepartment(departmentId, building);
    const organization = await this.organization();
    this.assertAssignPermission(
      'floor.assign_incharge',
      dto.inchargeUserId,
      current.inchargeUserId,
      actor,
    );
    await this.assertIncharge(
      organization.id,
      dto.inchargeUserId === undefined
        ? current.inchargeUserId
        : dto.inchargeUserId,
    );
    try {
      await this.prisma.floor.update({
        where: { id },
        data: {
          buildingId: dto.buildingId,
          departmentId: dto.departmentId,
          code: dto.code?.trim().toUpperCase(),
          name: dto.name?.trim(),
          floorNumber: dto.floorNumber?.trim(),
          description:
            dto.description === undefined
              ? undefined
              : dto.description?.trim() || null,
          inchargeUserId:
            dto.inchargeUserId === undefined ? undefined : dto.inchargeUserId,
          isActive: dto.isActive,
        },
      });
      await this.audit(actor.id, 'floor.update', 'Floor', id, {
        changedFields: Object.keys(dto),
      });
      return this.getFloor(id, actor);
    } catch (error) {
      this.rethrowUnique(
        error,
        'A floor with this code already exists in this building',
      );
    }
  }

  /* ------------------------------------------------------------------ *
   * Location types
   * ------------------------------------------------------------------ */

  async listLocationTypes(
    query: MasterDataListQueryDto,
    actor: AuthenticatedUser,
  ) {
    const pagination = this.pagination(query);
    const organization = await this.organization();
    const where: Prisma.LocationTypeWhereInput = {
      ...this.locationTypeScopeWhere(actor),
      organizationId: organization.id,
      deletedAt: null,
      ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search.trim(), mode: 'insensitive' } },
              { code: { contains: query.search.trim(), mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.locationType.findMany({
        where,
        ...pagination.args,
        orderBy: { name: 'asc' },
        include: { _count: { select: { locations: true } } },
      }),
      this.prisma.locationType.count({ where }),
    ]);
    return this.page(items, pagination.page, pagination.limit, total);
  }

  async locationTypeOptions(
    query: MasterDataOptionsQueryDto,
    actor: AuthenticatedUser,
  ) {
    const organization = await this.organization();
    return this.prisma.locationType.findMany({
      where: {
        ...this.locationTypeScopeWhere(actor),
        organizationId: organization.id,
        deletedAt: null,
        isActive: true,
        ...(query.search
          ? {
              OR: [
                {
                  name: { contains: query.search.trim(), mode: 'insensitive' },
                },
                {
                  code: { contains: query.search.trim(), mode: 'insensitive' },
                },
              ],
            }
          : {}),
      },
      take: query.limit,
      orderBy: { name: 'asc' },
      select: { id: true, code: true, name: true },
    });
  }

  async getLocationType(id: string, actor: AuthenticatedUser) {
    const organization = await this.organization();
    const locationType = await this.prisma.locationType.findFirst({
      where: {
        id,
        organizationId: organization.id,
        deletedAt: null,
        ...this.locationTypeScopeWhere(actor),
      },
      include: { _count: { select: { locations: true } } },
    });
    if (!locationType) throw new NotFoundException('Location type not found');
    return locationType;
  }

  async createLocationType(
    dto: CreateLocationTypeDto,
    actor: AuthenticatedUser,
  ) {
    this.assertGlobalScope(actor);
    const organization = await this.organization();
    const code =
      dto.code?.trim().toUpperCase() ??
      (await this.uniqueLocationTypeCode(organization.id, dto.name));
    try {
      const type = await this.prisma.locationType.create({
        data: {
          organizationId: organization.id,
          code,
          name: dto.name.trim(),
          description: dto.description?.trim() || null,
          isActive: dto.isActive ?? true,
        },
      });
      await this.audit(
        actor.id,
        'location_type.create',
        'LocationType',
        type.id,
        {
          code: type.code,
          name: type.name,
        },
      );
      return type;
    } catch (error) {
      this.rethrowUnique(
        error,
        'A location type with this code already exists',
      );
    }
  }

  async updateLocationType(
    id: string,
    dto: UpdateLocationTypeDto,
    actor: AuthenticatedUser,
  ) {
    this.assertGlobalScope(actor);
    const organization = await this.organization();
    const current = await this.prisma.locationType.findFirst({
      where: { id, organizationId: organization.id },
    });
    if (!current) throw new NotFoundException('Location type not found');
    if (current.isSystem && dto.isActive === false) {
      throw new ConflictException(
        'System location types cannot be deactivated',
      );
    }
    if (
      current.isSystem &&
      dto.code &&
      dto.code.trim().toUpperCase() !== current.code
    ) {
      throw new ConflictException(
        'System location type codes cannot be changed',
      );
    }
    if (dto.isActive === false) {
      const locations = await this.prisma.location.count({
        where: { locationTypeId: id, isActive: true },
      });
      if (locations > 0) {
        throw new ConflictException(
          'Reassign or deactivate locations using this type before deactivating it',
        );
      }
    }
    try {
      const type = await this.prisma.locationType.update({
        where: { id },
        data: {
          code: dto.code?.trim().toUpperCase(),
          name: dto.name?.trim(),
          description:
            dto.description === undefined
              ? undefined
              : dto.description?.trim() || null,
          isActive: dto.isActive,
        },
      });
      await this.audit(actor.id, 'location_type.update', 'LocationType', id, {
        changedFields: Object.keys(dto),
      });
      return type;
    } catch (error) {
      this.rethrowUnique(
        error,
        'A location type with this code already exists',
      );
    }
  }

  /* ------------------------------------------------------------------ *
   * Locations
   * ------------------------------------------------------------------ */

  async listLocations(query: MasterDataListQueryDto, actor: AuthenticatedUser) {
    const pagination = this.pagination(query);
    const where: Prisma.LocationWhereInput = {
      ...this.locationScopeWhere(actor),
      deletedAt: null,
      ...(query.buildingId ? { buildingId: query.buildingId } : {}),
      ...(query.floorId ? { floorId: query.floorId } : {}),
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(query.locationTypeId ? { locationTypeId: query.locationTypeId } : {}),
      ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search.trim(), mode: 'insensitive' } },
              { code: { contains: query.search.trim(), mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.location.findMany({
        where,
        ...pagination.args,
        orderBy: { name: 'asc' },
        include: {
          ...this.locationInclude,
          incharges: { select: LOCATION_LIST_INCHARGE_SELECT },
        },
      }),
      this.prisma.location.count({ where }),
    ]);
    const serializedItems = items.map((location) => ({
      ...location,
      incharges: location.incharges.map((incharge) => {
        const { profilePhotoPath, ...user } = incharge;
        return {
          ...user,
          profilePhotoUrl: profilePhotoPath
            ? `/admin/users/${user.id}/photo`
            : null,
        };
      }),
    }));
    return this.page(
      serializedItems,
      pagination.page,
      pagination.limit,
      total,
    );
  }

  async locationOptions(
    query: MasterDataOptionsQueryDto,
    actor: AuthenticatedUser,
  ) {
    const where: Prisma.LocationWhereInput = {
      ...this.locationScopeWhere(actor),
      deletedAt: null,
      isActive: true,
      ...(query.buildingId ? { buildingId: query.buildingId } : {}),
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search.trim(), mode: 'insensitive' } },
              { code: { contains: query.search.trim(), mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    return this.prisma.location.findMany({
      where,
      take: query.limit,
      orderBy: { name: 'asc' },
      select: {
        id: true,
        code: true,
        name: true,
        buildingId: true,
        floorId: true,
        departmentId: true,
      },
    });
  }

  async getLocation(id: string, actor: AuthenticatedUser) {
    const location = await this.prisma.location.findFirst({
      where: { id, deletedAt: null, ...this.locationScopeWhere(actor) },
      include: this.locationInclude,
    });
    if (!location) throw new NotFoundException('Location not found');
    return location;
  }

  async createLocation(dto: CreateLocationDto, actor: AuthenticatedUser) {
    const relationships = await this.resolveLocationRelations(dto, actor);
    const organization = await this.organization();
    const inchargeUserIds =
      dto.inchargeUserIds ?? (dto.inchargeUserId ? [dto.inchargeUserId] : []);
    this.assertLocationInchargePermission(inchargeUserIds, [], actor);
    await this.assertIncharges(organization.id, inchargeUserIds);
    const code =
      dto.code?.trim().toUpperCase() ??
      (await this.uniqueLocationCode(organization.id, dto.name));
    try {
      const location = await this.prisma.location.create({
        data: {
          ...relationships,
          code,
          name: dto.name.trim(),
          description: dto.description?.trim() || null,
          ...(inchargeUserIds.length
            ? {
                incharges: {
                  connect: inchargeUserIds.map((id) => ({ id })),
                },
              }
            : {}),
          isActive: dto.isActive ?? true,
        },
      });
      await this.audit(actor.id, 'location.create', 'Location', location.id, {
        code: location.code,
        buildingId: location.buildingId,
      });
      // Gate locations get their permanent QR credential straight away.
      await this.locationQr.ensureForLocation(location.id, actor.id);
      return this.getLocation(location.id, actor);
    } catch (error) {
      this.rethrowUnique(error, 'A location with this code already exists');
    }
  }

  async updateLocation(
    id: string,
    dto: UpdateLocationDto,
    actor: AuthenticatedUser,
  ) {
    const current = await this.getLocation(id, actor);
    const relationships = await this.resolveLocationRelations(
      {
        buildingId:
          dto.buildingId === undefined ? current.buildingId : dto.buildingId,
        floorId: dto.floorId === undefined ? current.floorId : dto.floorId,
        departmentId:
          dto.departmentId === undefined
            ? current.departmentId
            : dto.departmentId,
        parentLocationId:
          dto.parentLocationId === undefined
            ? current.parentLocationId
            : dto.parentLocationId,
        locationTypeId:
          dto.locationTypeId === undefined
            ? current.locationTypeId
            : dto.locationTypeId,
      },
      actor,
      id,
    );
    const organization = await this.organization();
    const inchargeUserIds =
      dto.inchargeUserIds !== undefined
        ? dto.inchargeUserIds
        : dto.inchargeUserId === undefined
          ? undefined
          : dto.inchargeUserId
            ? [dto.inchargeUserId]
            : [];
    const currentInchargeUserIds = current.incharges.map((user) => user.id);
    this.assertLocationInchargePermission(
      inchargeUserIds,
      currentInchargeUserIds,
      actor,
    );
    if (inchargeUserIds !== undefined) {
      await this.assertIncharges(organization.id, inchargeUserIds);
    }
    try {
      const location = await this.prisma.location.update({
        where: { id },
        data: {
          ...relationships,
          code: dto.code?.trim().toUpperCase(),
          name: dto.name?.trim(),
          description:
            dto.description === undefined
              ? undefined
              : dto.description?.trim() || null,
          incharges:
            inchargeUserIds === undefined
              ? undefined
              : {
                  set: inchargeUserIds.map((userId) => ({ id: userId })),
                },
          isActive: dto.isActive,
        },
      });
      await this.audit(actor.id, 'location.update', 'Location', id, {
        changedFields: Object.keys(dto),
      });
      // A location that became a gate also becomes eligible for gate QR duty.
      await this.locationQr.ensureForLocation(location.id, actor.id);
      return this.getLocation(location.id, actor);
    } catch (error) {
      this.rethrowUnique(error, 'A location with this code already exists');
    }
  }

  /* ------------------------------------------------------------------ *
   * Delete (moves the record to Trash)
   * ------------------------------------------------------------------ */

  async removeDepartment(id: string, actor: AuthenticatedUser) {
    await this.getDepartment(id, actor);
    return this.trash.softDelete('departments', id, actor.id);
  }

  async removeBuilding(id: string, actor: AuthenticatedUser, cascade = false) {
    await this.getBuilding(id, actor);
    return this.trash.softDelete('buildings', id, actor.id, { cascade });
  }

  async removeFloor(id: string, actor: AuthenticatedUser, cascade = false) {
    await this.getFloor(id, actor);
    return this.trash.softDelete('floors', id, actor.id, { cascade });
  }

  async removeLocationType(id: string, actor: AuthenticatedUser) {
    await this.getLocationType(id, actor);
    return this.trash.softDelete('locationTypes', id, actor.id);
  }

  async removeLocation(id: string, actor: AuthenticatedUser) {
    await this.getLocation(id, actor);
    return this.trash.softDelete('locations', id, actor.id);
  }

  /* ------------------------------------------------------------------ *
   * Shared lookups
   * ------------------------------------------------------------------ */

  async searchEmployees(
    query: MasterDataEmployeeQueryDto,
    actor: AuthenticatedUser,
  ) {
    const organization = await this.organization();
    return this.prisma.user.findMany({
      where: {
        organizationId: organization.id,
        status: 'ACTIVE',
        deletedAt: null,
        ...(query.roleCode === 'HOD'
          ? {
              roleAssignments: {
                some: {
                  isActive: true,
                  role: {
                    organizationId: organization.id,
                    code: 'HOD',
                    isActive: true,
                  },
                },
              },
            }
          : {}),
        ...(this.isGlobal(actor)
          ? {}
          : {
              employeeProfile: {
                is: { department: { is: this.departmentScopeWhere(actor) } },
              },
            }),
        ...(query.search
          ? {
              OR: [
                {
                  fullName: {
                    contains: query.search.trim(),
                    mode: 'insensitive',
                  },
                },
                {
                  email: { contains: query.search.trim(), mode: 'insensitive' },
                },
              ],
            }
          : {}),
      },
      take: query.limit,
      orderBy: { fullName: 'asc' },
      select: {
        id: true,
        fullName: true,
        email: true,
        employeeProfile: {
          select: {
            designation: true,
            department: { select: { id: true, name: true } },
          },
        },
      },
    });
  }

  private async resolveLocationRelations(
    input: {
      buildingId?: string | null;
      floorId?: string | null;
      departmentId?: string | null;
      parentLocationId?: string | null;
      locationTypeId?: string | null;
    },
    actor: AuthenticatedUser,
    currentId?: string,
  ) {
    const organization = await this.organization();
    let buildingId = input.buildingId ?? null;
    let departmentId = input.departmentId ?? null;
    let floorId = input.floorId ?? null;
    let floor: {
      id: string;
      buildingId: string;
      departmentId: string | null;
    } | null = null;
    if (floorId) {
      floor = await this.prisma.floor.findFirst({
        where: {
          id: floorId,
          isActive: true,
          deletedAt: null,
          ...this.floorScopeWhere(actor),
        },
        select: { id: true, buildingId: true, departmentId: true },
      });
      if (!floor) throw new NotFoundException('Active floor not found');
      if (buildingId && buildingId !== floor.buildingId) {
        throw new ConflictException(
          'The selected floor belongs to another building',
        );
      }
      buildingId = floor.buildingId;
      departmentId = departmentId ?? floor.departmentId;
    }
    if (buildingId) {
      const building = await this.prisma.building.findFirst({
        where: {
          id: buildingId,
          isActive: true,
          deletedAt: null,
          organizationId: organization.id,
          ...this.buildingScopeWhere(actor),
        },
        include: { departments: { select: { departmentId: true } } },
      });
      if (!building) throw new NotFoundException('Active building not found');
      if (
        departmentId &&
        building.departments.length > 0 &&
        !building.departments.some((link) => link.departmentId === departmentId)
      ) {
        throw new ConflictException(
          'The building is not associated with this department',
        );
      }
    } else if (floor) {
      throw new ConflictException('A floor requires its building');
    }
    if (departmentId) {
      const department = await this.prisma.department.findFirst({
        where: {
          id: departmentId,
          organizationId: organization.id,
          isActive: true,
          deletedAt: null,
          ...this.departmentScopeWhere(actor),
        },
      });
      if (!department)
        throw new NotFoundException('Active department not found');
    }
    if (input.parentLocationId) {
      const parent = await this.prisma.location.findFirst({
        where: {
          id: input.parentLocationId,
          organizationId: organization.id,
          isActive: true,
          deletedAt: null,
          ...this.locationScopeWhere(actor),
        },
        select: { id: true, parentLocationId: true },
      });
      if (!parent || parent.id === currentId) {
        throw new ConflictException('The parent location is invalid');
      }
      let ancestorId = parent.parentLocationId;
      while (ancestorId) {
        if (ancestorId === currentId) {
          throw new ConflictException(
            'A location cannot be nested under its own descendant',
          );
        }
        const ancestor = await this.prisma.location.findUnique({
          where: { id: ancestorId },
          select: { parentLocationId: true },
        });
        ancestorId = ancestor?.parentLocationId ?? null;
      }
    }
    if (input.locationTypeId) {
      const locationType = await this.prisma.locationType.findFirst({
        where: {
          id: input.locationTypeId,
          isActive: true,
          deletedAt: null,
          organizationId: organization.id,
        },
        select: { id: true },
      });
      if (!locationType)
        throw new NotFoundException('Active location type not found');
    }
    return {
      organizationId: organization.id,
      buildingId,
      floorId,
      departmentId,
      parentLocationId: input.parentLocationId ?? null,
      locationTypeId: input.locationTypeId ?? null,
    };
  }

  private async activeBuilding(buildingId: string, actor: AuthenticatedUser) {
    const building = await this.prisma.building.findFirst({
      where: {
        id: buildingId,
        isActive: true,
        deletedAt: null,
        ...this.buildingScopeWhere(actor),
      },
      include: { departments: { select: { departmentId: true } } },
    });
    if (!building) throw new NotFoundException('Active building not found');
    return building;
  }

  private async assertFloorDepartment(
    departmentId: string | null | undefined,
    building: {
      organizationId: string;
      departments: Array<{ departmentId: string }>;
    },
  ) {
    if (!departmentId) return;
    const department = await this.prisma.department.findFirst({
      where: {
        id: departmentId,
        organizationId: building.organizationId,
        isActive: true,
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!department) throw new NotFoundException('Active department not found');
    if (
      building.departments.length > 0 &&
      !building.departments.some((link) => link.departmentId === departmentId)
    ) {
      throw new ConflictException(
        'The building is not associated with this department',
      );
    }
  }

  private async assertDepartments(
    departmentIds: string[],
    organizationId: string,
  ) {
    if (!departmentIds.length) return;
    const departments = await this.prisma.department.findMany({
      where: {
        id: { in: Array.from(new Set(departmentIds)) },
        organizationId,
        isActive: true,
        deletedAt: null,
      },
      select: { id: true },
    });
    if (departments.length !== new Set(departmentIds).size) {
      throw new NotFoundException(
        'One or more active departments do not exist',
      );
    }
  }

  private async assertIncharge(organizationId: string, userId?: string | null) {
    if (!userId) return;
    const user = await this.prisma.user.findFirst({
      where: { id: userId, organizationId, status: 'ACTIVE', deletedAt: null },
      select: { id: true },
    });
    if (!user) {
      throw new NotFoundException('Incharge must be an active internal user');
    }
  }

  private async assertIncharges(organizationId: string, userIds: string[]) {
    if (!userIds.length) return;
    const users = await this.prisma.user.findMany({
      where: {
        id: { in: userIds },
        organizationId,
        status: 'ACTIVE',
        deletedAt: null,
      },
      select: { id: true },
    });
    if (users.length !== new Set(userIds).size) {
      throw new NotFoundException(
        'In-charges must be active internal users',
      );
    }
  }

  private assertLocationInchargePermission(
    nextUserIds: string[] | undefined,
    currentUserIds: string[],
    actor: AuthenticatedUser,
  ) {
    const addsIncharge = nextUserIds?.some(
      (userId) => !currentUserIds.includes(userId),
    );
    if (addsIncharge && !actor.permissions.includes('location.assign_incharge')) {
      throw new ForbiddenException('You cannot assign this incharge');
    }
  }

  private assertAssignPermission(
    permission: string,
    next: string | null | undefined,
    current: string | null | undefined,
    actor: AuthenticatedUser,
  ) {
    if (!next || next === current) return;
    if (!actor.permissions.includes(permission)) {
      throw new ForbiddenException('You cannot assign this incharge');
    }
  }

  private assertGlobalScope(actor: AuthenticatedUser) {
    if (!this.isGlobal(actor)) {
      throw new ForbiddenException(
        'This master data action requires a global scope',
      );
    }
  }

  private isGlobal(actor: AuthenticatedUser) {
    return actor.scopes?.some((scope) => scope.scopeType === 'GLOBAL') ?? false;
  }

  private scopes(actor: AuthenticatedUser, type: RoleScopeType) {
    return (actor.scopes ?? []).filter((scope) => scope.scopeType === type);
  }

  private noScope(): Prisma.StringFilter {
    return { in: [] };
  }

  private departmentScopeWhere(
    actor: AuthenticatedUser,
  ): Prisma.DepartmentWhereInput {
    if (this.isGlobal(actor)) return {};
    const departmentIds = this.scopes(actor, 'DEPARTMENT')
      .map((scope) => scope.departmentId)
      .filter(Boolean) as string[];
    const locationIds = this.scopes(actor, 'LOCATION')
      .map((scope) => scope.locationId)
      .filter(Boolean) as string[];
    const terms: Prisma.DepartmentWhereInput[] = [];
    if (departmentIds.length) terms.push({ id: { in: departmentIds } });
    if (locationIds.length) {
      terms.push({ locations: { some: { id: { in: locationIds } } } });
    }
    return terms.length ? { OR: terms } : { id: this.noScope() };
  }

  private buildingScopeWhere(
    actor: AuthenticatedUser,
  ): Prisma.BuildingWhereInput {
    if (this.isGlobal(actor)) return {};
    const departmentIds = this.scopes(actor, 'DEPARTMENT')
      .map((scope) => scope.departmentId)
      .filter(Boolean) as string[];
    const locationIds = this.scopes(actor, 'LOCATION')
      .map((scope) => scope.locationId)
      .filter(Boolean) as string[];
    const terms: Prisma.BuildingWhereInput[] = [];
    if (departmentIds.length) {
      terms.push({
        departments: { some: { departmentId: { in: departmentIds } } },
      });
    }
    if (locationIds.length) {
      terms.push({ locations: { some: { id: { in: locationIds } } } });
    }
    return terms.length ? { OR: terms } : { id: this.noScope() };
  }

  private floorScopeWhere(actor: AuthenticatedUser): Prisma.FloorWhereInput {
    if (this.isGlobal(actor)) return {};
    const departmentIds = this.scopes(actor, 'DEPARTMENT')
      .map((scope) => scope.departmentId)
      .filter(Boolean) as string[];
    const locationIds = this.scopes(actor, 'LOCATION')
      .map((scope) => scope.locationId)
      .filter(Boolean) as string[];
    const terms: Prisma.FloorWhereInput[] = [];
    if (departmentIds.length) {
      terms.push({ departmentId: { in: departmentIds } });
      terms.push({
        building: {
          departments: { some: { departmentId: { in: departmentIds } } },
        },
      });
    }
    if (locationIds.length) {
      terms.push({ locations: { some: { id: { in: locationIds } } } });
    }
    return terms.length ? { OR: terms } : { id: this.noScope() };
  }

  private locationScopeWhere(
    actor: AuthenticatedUser,
  ): Prisma.LocationWhereInput {
    if (this.isGlobal(actor)) return {};
    const departmentIds = this.scopes(actor, 'DEPARTMENT')
      .map((scope) => scope.departmentId)
      .filter(Boolean) as string[];
    const locationIds = this.scopes(actor, 'LOCATION')
      .map((scope) => scope.locationId)
      .filter(Boolean) as string[];
    const terms: Prisma.LocationWhereInput[] = [];
    if (departmentIds.length)
      terms.push({ departmentId: { in: departmentIds } });
    if (locationIds.length) terms.push({ id: { in: locationIds } });
    return terms.length ? { OR: terms } : { id: this.noScope() };
  }

  private locationTypeScopeWhere(
    actor: AuthenticatedUser,
  ): Prisma.LocationTypeWhereInput {
    if (this.isGlobal(actor)) return {};
    return { locations: { some: this.locationScopeWhere(actor) } };
  }

  /* ------------------------------------------------------------------ *
   * Codes
   * ------------------------------------------------------------------ */

  private baseCode(name: string) {
    const normalized = name
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
    return normalized || 'RECORD';
  }

  private async uniqueDepartmentCode(
    organizationId: string,
    name: string,
    ignoreId?: string,
  ) {
    const base = this.baseCode(name);
    let candidate = base;
    let suffix = 1;
    while (
      await this.prisma.department.findFirst({
        where: {
          organizationId,
          code: candidate,
          ...(ignoreId ? { id: { not: ignoreId } } : {}),
        },
        select: { id: true },
      })
    ) {
      suffix += 1;
      candidate = `${base}_${suffix}`;
    }
    return candidate;
  }

  private async uniqueBuildingCode(
    organizationId: string,
    name: string,
    ignoreId?: string,
  ) {
    const base = this.baseCode(name);
    let candidate = base;
    let suffix = 1;
    while (
      await this.prisma.building.findFirst({
        where: {
          organizationId,
          code: candidate,
          ...(ignoreId ? { id: { not: ignoreId } } : {}),
        },
        select: { id: true },
      })
    ) {
      suffix += 1;
      candidate = `${base}_${suffix}`;
    }
    return candidate;
  }

  private async uniqueFloorCode(
    buildingId: string,
    name: string,
    ignoreId?: string,
  ) {
    const base = this.baseCode(name);
    let candidate = base;
    let suffix = 1;
    while (
      await this.prisma.floor.findFirst({
        where: {
          buildingId,
          code: candidate,
          ...(ignoreId ? { id: { not: ignoreId } } : {}),
        },
        select: { id: true },
      })
    ) {
      suffix += 1;
      candidate = `${base}_${suffix}`;
    }
    return candidate;
  }

  private floorCodeFromSet(existing: Set<string>, name: string) {
    const base = this.baseCode(name);
    let candidate = base;
    let suffix = 1;
    while (existing.has(candidate)) {
      suffix += 1;
      candidate = `${base}_${suffix}`;
    }
    existing.add(candidate);
    return candidate;
  }

  private async uniqueLocationCode(
    organizationId: string,
    name: string,
    ignoreId?: string,
  ) {
    const base = this.baseCode(name);
    let candidate = base;
    let suffix = 1;
    while (
      await this.prisma.location.findFirst({
        where: {
          organizationId,
          code: candidate,
          ...(ignoreId ? { id: { not: ignoreId } } : {}),
        },
        select: { id: true },
      })
    ) {
      suffix += 1;
      candidate = `${base}_${suffix}`;
    }
    return candidate;
  }

  private async uniqueLocationTypeCode(organizationId: string, name: string) {
    const base = this.baseCode(name);
    let candidate = base;
    let suffix = 1;
    while (
      await this.prisma.locationType.findFirst({
        where: { organizationId, code: candidate },
        select: { id: true },
      })
    ) {
      suffix += 1;
      candidate = `${base}_${suffix}`;
    }
    return candidate;
  }

  private async nextFloorNumber(buildingId: string) {
    const count = await this.prisma.floor.count({ where: { buildingId } });
    return String(count + 1);
  }

  /* ------------------------------------------------------------------ *
   * Helpers
   * ------------------------------------------------------------------ */

  private async organization() {
    return this.prisma.organization.findFirstOrThrow({
      orderBy: { createdAt: 'asc' },
    });
  }

  private readonly departmentInclude = {
    head: { select: INCHARGE_SELECT },
    buildings: {
      include: {
        building: { select: { id: true, code: true, name: true } },
      },
    },
    _count: {
      select: { employeeProfiles: true, locations: true, floors: true },
    },
  } satisfies Prisma.DepartmentInclude;

  private readonly buildingInclude = {
    incharge: { select: INCHARGE_SELECT },
    departments: {
      include: { department: { select: { id: true, code: true, name: true } } },
    },
    _count: { select: { floors: true, locations: true } },
  } satisfies Prisma.BuildingInclude;

  private readonly floorInclude = {
    building: { select: { id: true, code: true, name: true } },
    department: { select: { id: true, code: true, name: true } },
    incharge: { select: INCHARGE_SELECT },
    _count: { select: { locations: true } },
  } satisfies Prisma.FloorInclude;

  private readonly locationInclude = {
    building: { select: { id: true, code: true, name: true } },
    floor: { select: { id: true, code: true, name: true, floorNumber: true } },
    department: { select: { id: true, code: true, name: true } },
    locationType: { select: { id: true, code: true, name: true } },
    incharges: { select: INCHARGE_SELECT },
    _count: { select: { children: true } },
  } satisfies Prisma.LocationInclude;

  private pagination(query: MasterDataListQueryDto): {
    page: number;
    limit: number;
    args: { skip?: number; take?: number };
  } {
    const page = query.limit === 0 ? 1 : query.page;
    return {
      page,
      limit: query.limit,
      args:
        query.limit === 0
          ? {}
          : { skip: (page - 1) * query.limit, take: query.limit },
    };
  }

  private page<T>(items: T[], page: number, limit: number, total: number) {
    return {
      items,
      page,
      limit: limit === 0 ? total : limit,
      total,
      totalPages: limit === 0 ? 1 : Math.max(1, Math.ceil(total / limit)),
    };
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

  private rethrowUnique(error: unknown, message: string): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new ConflictException(message);
    }
    throw error;
  }
}
