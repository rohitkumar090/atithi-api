import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../common/auth.guard.js';
import { CurrentUser } from '../../common/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import { PermissionGuard } from '../../common/permission.guard.js';
import { RequirePermissions } from '../../common/permissions.decorator.js';
import {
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
import { MasterDataService } from './master-data.service.js';

@Controller('v1/master-data')
@UseGuards(AuthGuard, PermissionGuard)
export class MasterDataController {
  constructor(private readonly masterData: MasterDataService) {}

  /* Designations */

  @Get('designations')
  @RequirePermissions('department.view')
  listDesignations(
    @Query() query: MasterDataListQueryDto,
  ) {
    return this.masterData.listDesignations(query);
  }

  @Get('designations/for-user')
  @RequirePermissions('user.view')
  userDesignationOptions(@Query() query: MasterDataListQueryDto) {
    return this.masterData.listDesignations(query);
  }

  @Post('designations')
  @RequirePermissions('department.manage')
  createDesignation(
    @Body() body: CreateDesignationDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.createDesignation(body, actor);
  }

  @Post('designations/for-user')
  @RequirePermissions('user.view')
  createDesignationForUser(
    @Body() body: CreateDesignationDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    const canManageDesignation =
      actor.permissions.includes('department.manage') ||
      actor.permissions.includes('user.create') ||
      actor.permissions.includes('user.update');
    if (!canManageDesignation) {
      throw new ForbiddenException(
        'You do not have permission to add a designation from the user form',
      );
    }
    return this.masterData.createDesignation(body, actor);
  }

  @Patch('designations/:id')
  @RequirePermissions('department.manage')
  updateDesignation(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateDesignationDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.updateDesignation(id, body, actor);
  }

  /* Departments */

  @Get('departments')
  @RequirePermissions('department.view')
  listDepartments(
    @Query() query: MasterDataListQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.listDepartments(query, actor);
  }

  @Get('departments/options')
  @RequirePermissions('department.view')
  departmentOptions(
    @Query() query: MasterDataOptionsQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.departmentOptions(query, actor);
  }

  @Get('departments/:id')
  @RequirePermissions('department.view')
  getDepartment(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.getDepartment(id, actor);
  }

  @Post('departments')
  @RequirePermissions('department.manage')
  createDepartment(
    @Body() body: CreateDepartmentDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.createDepartment(body, actor);
  }

  @Patch('departments/:id')
  @RequirePermissions('department.manage')
  updateDepartment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateDepartmentDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.updateDepartment(id, body, actor);
  }

  @Delete('departments/:id')
  @RequirePermissions('department.manage')
  deleteDepartment(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.removeDepartment(id, actor);
  }

  /* Buildings */

  @Get('buildings')
  @RequirePermissions('building.view')
  listBuildings(
    @Query() query: MasterDataListQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.listBuildings(query, actor);
  }

  @Get('buildings/options')
  @RequirePermissions('building.view')
  buildingOptions(
    @Query() query: MasterDataOptionsQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.buildingOptions(query, actor);
  }

  @Get('buildings/:id')
  @RequirePermissions('building.view')
  getBuilding(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.getBuilding(id, actor);
  }

  @Post('buildings')
  @RequirePermissions('building.manage')
  createBuilding(
    @Body() body: CreateBuildingDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.createBuilding(body, actor);
  }

  @Patch('buildings/:id')
  @RequirePermissions('building.manage')
  updateBuilding(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateBuildingDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.updateBuilding(id, body, actor);
  }

  @Delete('buildings/:id')
  @RequirePermissions('building.manage')
  deleteBuilding(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('cascade') cascade: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.removeBuilding(id, actor, cascade === 'true');
  }

  /* Floors */

  @Get('floors')
  @RequirePermissions('floor.view')
  listFloors(
    @Query() query: MasterDataListQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.listFloors(query, actor);
  }

  @Get('floors/options')
  @RequirePermissions('floor.view')
  floorOptions(
    @Query() query: MasterDataOptionsQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.floorOptions(query, actor);
  }

  @Get('floors/:id')
  @RequirePermissions('floor.view')
  getFloor(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.getFloor(id, actor);
  }

  @Post('floors')
  @RequirePermissions('floor.manage')
  createFloor(
    @Body() body: CreateFloorDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.createFloor(body, actor);
  }

  @Post('floors/batch')
  @RequirePermissions('floor.manage')
  createFloorsBatch(
    @Body() body: CreateFloorsBatchDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.createFloorsBatch(body, actor);
  }

  @Patch('floors/:id')
  @RequirePermissions('floor.manage')
  updateFloor(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateFloorDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.updateFloor(id, body, actor);
  }

  @Delete('floors/:id')
  @RequirePermissions('floor.manage')
  deleteFloor(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('cascade') cascade: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.removeFloor(id, actor, cascade === 'true');
  }

  /* Location types */

  @Get('location-types')
  @RequirePermissions('location_type.view')
  listLocationTypes(
    @Query() query: MasterDataListQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.listLocationTypes(query, actor);
  }

  @Get('location-types/options')
  @RequirePermissions('location_type.view')
  locationTypeOptions(
    @Query() query: MasterDataOptionsQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.locationTypeOptions(query, actor);
  }

  @Get('location-types/:id')
  @RequirePermissions('location_type.view')
  getLocationType(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.getLocationType(id, actor);
  }

  @Post('location-types')
  @RequirePermissions('location_type.manage')
  createLocationType(
    @Body() body: CreateLocationTypeDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.createLocationType(body, actor);
  }

  @Patch('location-types/:id')
  @RequirePermissions('location_type.manage')
  updateLocationType(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateLocationTypeDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.updateLocationType(id, body, actor);
  }

  @Delete('location-types/:id')
  @RequirePermissions('location_type.manage')
  deleteLocationType(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.removeLocationType(id, actor);
  }

  /* Locations */

  @Get('locations')
  @RequirePermissions('location.view')
  listLocations(
    @Query() query: MasterDataListQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.listLocations(query, actor);
  }

  @Get('locations/options')
  @RequirePermissions('location.view')
  locationOptions(
    @Query() query: MasterDataOptionsQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.locationOptions(query, actor);
  }

  @Get('locations/:id')
  @RequirePermissions('location.view')
  getLocation(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.getLocation(id, actor);
  }

  @Post('locations')
  @RequirePermissions('location.manage')
  createLocation(
    @Body() body: CreateLocationDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.createLocation(body, actor);
  }

  @Patch('locations/:id')
  @RequirePermissions('location.manage')
  updateLocation(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateLocationDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.updateLocation(id, body, actor);
  }

  @Delete('locations/:id')
  @RequirePermissions('location.manage')
  deleteLocation(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.removeLocation(id, actor);
  }

  /* Incharge options */

  @Get('employees')
  @RequirePermissions('employee.view')
  searchEmployees(
    @Query() query: MasterDataEmployeeQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.masterData.searchEmployees(query, actor);
  }
}
