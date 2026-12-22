import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../common/auth.guard.js';
import { CurrentUser } from '../../common/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import { PermissionGuard } from '../../common/permission.guard.js';
import { RequirePermissions } from '../../common/permissions.decorator.js';
import { AuditLogQueryDto, BulkDeleteAuditLogsDto } from './audit.dto.js';
import { AuditService } from './audit.service.js';

@Controller('v1/audit-logs')
@UseGuards(AuthGuard, PermissionGuard)
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermissions('audit.view')
  list(@Query() query: AuditLogQueryDto) {
    return this.audit.list(query);
  }

  @Get('actors')
  @RequirePermissions('audit.view')
  actors() {
    return this.audit.actors();
  }

  @Get('entities')
  @RequirePermissions('audit.view')
  entities() {
    return this.audit.entities();
  }

  @Post('bulk-delete')
  @RequirePermissions('audit.delete')
  bulkRemove(
    @Body() body: BulkDeleteAuditLogsDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.audit.bulkRemove(body.ids, actor);
  }

  @Delete(':id')
  @RequirePermissions('audit.delete')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.audit.remove(id, actor);
  }
}
