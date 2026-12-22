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
import { BulkTrashDto, TrashQueryDto, type TrashEntity } from './trash.dto.js';
import { TrashService } from './trash.service.js';

@Controller('v1/trash')
@UseGuards(AuthGuard, PermissionGuard)
export class TrashController {
  constructor(private readonly trash: TrashService) {}

  @Get()
  @RequirePermissions('trash.view')
  list(@Query() query: TrashQueryDto) {
    return this.trash.list(query);
  }

  @Get('deleters')
  @RequirePermissions('trash.view')
  deleters() {
    return this.trash.deleters();
  }

  @Post('bulk-restore')
  @RequirePermissions('trash.restore')
  bulkRestore(@Body() body: BulkTrashDto, @CurrentUser() actor: AuthenticatedUser) {
    return this.trash.bulkRestore(body.records, actor.id);
  }

  @Post('bulk-delete')
  @RequirePermissions('trash.permanent-delete')
  bulkDelete(@Body() body: BulkTrashDto, @CurrentUser() actor: AuthenticatedUser) {
    return this.trash.bulkPermanentDelete(body.records, actor.id);
  }

  @Post(':entity/:id/restore')
  @RequirePermissions('trash.restore')
  restore(
    @Param('entity') entity: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.trash.restore(entity as TrashEntity, id, actor.id);
  }

  @Delete(':entity/:id')
  @RequirePermissions('trash.permanent-delete')
  permanentDelete(
    @Param('entity') entity: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.trash.permanentDelete(entity as TrashEntity, id, actor.id);
  }
}
