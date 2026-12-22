import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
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
  AssignGuardLocationsDto,
  TemporaryGuardAccessDto,
  UpdateGuardAccessDto,
} from './guard-duty.dto.js';
import { GuardAccessService } from './guard-access.service.js';

@Controller('v1/guard-access')
@UseGuards(AuthGuard, PermissionGuard)
export class GuardAccessController {
  constructor(private readonly access: GuardAccessService) {}

  @Get('gate-locations')
  @RequirePermissions('guard-access.view')
  gateLocations() {
    return this.access.gateCatalog();
  }

  @Delete('temporary-access/:eligibilityId')
  @RequirePermissions('guard-access.manage-temporary-access')
  revokeTemporaryAccess(
    @Param('eligibilityId', ParseUUIDPipe) eligibilityId: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.access.revokeTemporaryAccess(eligibilityId, actor.id);
  }

  @Get(':userId')
  @RequirePermissions('guard-access.view')
  view(@Param('userId', ParseUUIDPipe) userId: string) {
    return this.access.accessProfileView(userId);
  }

  @Put(':userId')
  @RequirePermissions('guard-access.manage')
  update(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() body: UpdateGuardAccessDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.access.updateAccessProfile(userId, body, actor.id);
  }

  @Put(':userId/locations')
  @RequirePermissions('guard-access.assign-locations')
  assignLocations(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() body: AssignGuardLocationsDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.access.assignLocations(userId, body, actor.id);
  }

  @Delete(':userId/locations/:locationId')
  @RequirePermissions('guard-access.assign-locations')
  removeLocation(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('locationId', ParseUUIDPipe) locationId: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.access.removeLocation(userId, locationId, actor.id);
  }

  @Post(':userId/temporary-access')
  @RequirePermissions('guard-access.manage-temporary-access')
  grantTemporaryAccess(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() body: TemporaryGuardAccessDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.access.grantTemporaryAccess(userId, body, actor.id);
  }
}
