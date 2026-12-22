import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../common/auth.guard.js';
import { CurrentUser } from '../../common/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import { PermissionGuard } from '../../common/permission.guard.js';
import { RequirePermissions } from '../../common/permissions.decorator.js';
import {
  CreateRoleDto,
  ReplaceRolePermissionsDto,
  UpdateRoleDto,
} from './roles.dto.js';
import { RolesService } from './roles.service.js';

@Controller('v1/admin')
@UseGuards(AuthGuard, PermissionGuard)
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get('roles')
  @RequirePermissions('role.view')
  list() {
    return this.roles.list();
  }

  @Get('roles/:id/assignments')
  @RequirePermissions('role.view')
  assignedUsers(@Param('id', ParseUUIDPipe) id: string) {
    return this.roles.listAssignedUsers(id);
  }

  @Post('roles')
  @RequirePermissions('role.create')
  create(@Body() body: CreateRoleDto, @CurrentUser() actor: AuthenticatedUser) {
    return this.roles.create(body, actor.id);
  }

  @Patch('roles/:id')
  @RequirePermissions('role.update')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateRoleDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.roles.update(id, body, actor.id);
  }

  @Put('roles/:id/permissions')
  @RequirePermissions('role.assign_permission')
  replacePermissions(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReplaceRolePermissionsDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.roles.replacePermissions(id, body.permissionCodes, actor.id);
  }

  @Delete('roles/:id')
  @RequirePermissions('role.update')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.roles.remove(id, actor.id);
  }

  @Get('permissions')
  @RequirePermissions('permission.view')
  permissions() {
    return this.roles.listPermissions();
  }
}
