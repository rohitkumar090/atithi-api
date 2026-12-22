import {
  Controller,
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
import { VisitNotificationService } from './visit-notification.service.js';

@Controller('v1/notifications')
@UseGuards(AuthGuard)
export class VisitsNotificationsController {
  constructor(private readonly notifications: VisitNotificationService) {}

  @Get()
  list(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('unread') unread?: string,
  ) {
    return this.notifications.list(actor.id, unread === 'true');
  }

  @Post('read-all')
  readAll(@CurrentUser() actor: AuthenticatedUser) {
    return this.notifications.markAllRead(actor.id);
  }

  @Post(':id/read')
  read(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.notifications.markRead(id, actor.id);
  }
}
