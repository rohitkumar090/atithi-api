import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../../common/auth.guard.js';
import { CurrentUser } from '../../common/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import { PermissionGuard } from '../../common/permission.guard.js';
import { RequirePermissions } from '../../common/permissions.decorator.js';
import { UpdateOrganizationDto } from './organization.dto.js';
import { OrganizationService } from './organization.service.js';

@Controller('v1')
@UseGuards(AuthGuard, PermissionGuard)
export class OrganizationController {
  constructor(private readonly organization: OrganizationService) {}

  @Get('organization')
  @RequirePermissions('organization.view')
  getOrganization(@CurrentUser() actor: AuthenticatedUser) {
    return this.organization.getProfile(actor);
  }

  @Patch('organization')
  @RequirePermissions('organization.manage')
  updateOrganization(
    @Body() body: UpdateOrganizationDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.organization.updateProfile(body, actor);
  }
}
