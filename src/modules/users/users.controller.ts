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
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
  UseGuards,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MinLength,
} from 'class-validator';
import { AuthGuard } from '../../common/auth.guard.js';
import { CurrentUser } from '../../common/current-user.decorator.js';
import type {
  AuthenticatedRequest,
  AuthenticatedUser,
} from '../../common/auth.types.js';
import { PermissionGuard } from '../../common/permission.guard.js';
import { RequirePermissions } from '../../common/permissions.decorator.js';
import {
  AdminChangePasswordDto,
  AssignLocationsDto,
  AssignRolesDto,
  CreateUserDto,
  UpdateUserDto,
} from './users.dto.js';
import { UsersService } from './users.service.js';

class UserListQuery {
  @IsOptional()
  page = 1;

  @IsOptional()
  limit = 20;

  @IsOptional()
  @IsString()
  search = '';

  @IsOptional()
  @IsIn(['ADMINISTRATION', 'NON_ADMINISTRATION'])
  userType?: 'ADMINISTRATION' | 'NON_ADMINISTRATION';

  @IsOptional()
  @IsIn(['ACTIVE', 'INACTIVE'])
  status?: 'ACTIVE' | 'INACTIVE';

  @IsOptional()
  @IsUUID('4')
  roleId?: string;
}

class UserStatusDto {
  @IsIn(['ACTIVE', 'SUSPENDED', 'DEACTIVATED'])
  status!: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED';

  @IsString()
  @MinLength(3)
  reason!: string;
}

interface UploadedPhoto {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

@Controller('v1/admin/users')
@UseGuards(AuthGuard, PermissionGuard)
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @RequirePermissions('user.view')
  list(@Query() query: UserListQuery) {
    const page = Math.max(1, Number(query.page) || 1);
    const requestedLimit = Number(query.limit);
    const limit =
      requestedLimit === 0
        ? 0
        : Math.min(100, Math.max(1, requestedLimit || 20));
    return this.users.list(page, limit, query.search.trim(), {
      userType: query.userType,
      status: query.status,
      roleId: query.roleId,
    });
  }

  @Get(':id')
  @RequirePermissions('user.view')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.detail(id);
  }

  @Get(':id/id-card')
  @RequirePermissions('user.view')
  idCard(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.idCard(id);
  }

  @Post(':id/photo')
  @RequirePermissions('user.update')
  @UseInterceptors(
    FileInterceptor('photo', { limits: { fileSize: 5 * 1024 * 1024 } }),
  )
  updateProfilePhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() photo: UploadedPhoto | undefined,
  ) {
    return this.users.updateProfilePhoto(id, photo);
  }

  @Delete(':id/photo')
  @RequirePermissions('user.update')
  removeProfilePhoto(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.removeProfilePhoto(id);
  }

  @Get(':id/photo')
  @RequirePermissions('user.view')
  async profilePhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @Res() response: Response,
  ) {
    return this.writeProfilePhoto(id, response);
  }

  @Get(':id/attendance-photo')
  @RequirePermissions('user.gate-attendance.view')
  async attendancePhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @Res() response: Response,
  ) {
    return this.writeProfilePhoto(id, response);
  }

  private async writeProfilePhoto(id: string, response: Response) {
    const photo = await this.users.profilePhoto(id);
    response.setHeader('Content-Type', photo.contentType);
    response.setHeader('Cache-Control', 'private, max-age=60');
    response.send(photo.buffer);
  }

  @Post()
  @RequirePermissions('user.create', 'user.assign_role')
  create(@Body() body: CreateUserDto, @CurrentUser() actor: AuthenticatedUser) {
    return this.users.create(body, actor.id);
  }

  @Patch(':id')
  @RequirePermissions('user.update')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateUserDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.users.update(id, body, actor);
  }

  @Patch(':id/status')
  @RequirePermissions('user.deactivate')
  updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UserStatusDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.users.setStatus(id, body.status, actor.id, body.reason);
  }

  @Patch(':id/password')
  @RequirePermissions('user.update')
  changePassword(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AdminChangePasswordDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.users.changeUserPassword(id, body.newPassword, actor);
  }

  @Delete(':id')
  @RequirePermissions('user.update')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.users.remove(id, actor.id);
  }

  @Post(':id/impersonate')
  @RequirePermissions('user.impersonate')
  impersonate(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.users.impersonate(
      id,
      actor.id,
      request.sessionId,
      request,
      response,
    );
  }

  @Put(':id/roles')
  @RequirePermissions('user.assign_role')
  assignRoles(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AssignRolesDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.users.assignRoles(id, body.roleIds, actor.id);
  }

  @Put(':id/locations')
  @RequirePermissions('location.assign_incharge')
  assignLocations(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AssignLocationsDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.users.assignLocations(id, body.locationIds, actor);
  }

  @Post(':id/resend-credentials')
  @RequirePermissions('user.create')
  resendCredentials(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.users.resendCredentials(id, actor.id);
  }
}
