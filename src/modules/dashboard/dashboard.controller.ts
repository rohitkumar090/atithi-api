import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../../common/auth.guard.js';
import { CurrentUser } from '../../common/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import { PermissionGuard } from '../../common/permission.guard.js';
import { DashboardAnalyticsQueryDto } from './dashboard.dto.js';
import { DashboardService } from './dashboard.service.js';

@Controller('v1/dashboard')
@UseGuards(AuthGuard, PermissionGuard)
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  summary(@CurrentUser() actor: AuthenticatedUser) {
    return this.dashboard.summary(actor);
  }

  @Get('analytics')
  analytics(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: DashboardAnalyticsQueryDto,
  ) {
    return this.dashboard.analytics(actor, query);
  }
}
