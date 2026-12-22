import {
  Body,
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
import { PermissionGuard } from '../../common/permission.guard.js';
import { RequirePermissions } from '../../common/permissions.decorator.js';
import {
  EndDutyDto,
  GuardDutyAuditQueryDto,
  GuardDutyListQueryDto,
  HandoverReasonDto,
  ResolveLocationQrDto,
  RevokeDutySessionDto,
  StartDutyDto,
  TransferDutyDto,
} from './guard-duty.dto.js';
import { GuardDutyService } from './guard-duty.service.js';

@Controller('v1/guard-duty')
@UseGuards(AuthGuard, PermissionGuard)
export class GuardDutyController {
  constructor(private readonly duty: GuardDutyService) {}

  @Get('me')
  @RequirePermissions('guard-duty.view-own')
  me(@CurrentUser() actor: AuthenticatedUser) {
    return this.duty.me(actor);
  }

  @Post('resolve-qr')
  @RequirePermissions('guard-duty.scan-location-qr')
  resolveQr(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ResolveLocationQrDto,
  ) {
    return this.duty.resolveLocationQr(actor, body);
  }

  @Post('start')
  @RequirePermissions('guard-duty.start')
  start(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: StartDutyDto,
  ) {
    return this.duty.start(actor, body);
  }

  @Post('end')
  @RequirePermissions('guard-duty.end')
  end(@CurrentUser() actor: AuthenticatedUser, @Body() body: EndDutyDto) {
    return this.duty.end(actor, body);
  }

  @Post('transfer')
  @RequirePermissions('guard-duty.transfer')
  transfer(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: TransferDutyDto,
  ) {
    return this.duty.transfer(actor, body);
  }

  @Post('temporary-away')
  @RequirePermissions('guard-duty.temporary-away')
  temporarilyAway(@CurrentUser() actor: AuthenticatedUser) {
    return this.duty.temporarilyAway(actor);
  }

  @Post('resume')
  @RequirePermissions('guard-duty.resume')
  resume(@CurrentUser() actor: AuthenticatedUser) {
    return this.duty.resume(actor);
  }

  @Get('history')
  @RequirePermissions('guard-duty.view-history')
  history(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: GuardDutyListQueryDto,
  ) {
    return this.duty.history(actor, query);
  }

  @Post('handover')
  @RequirePermissions('guard-duty.end')
  initiateHandover(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: HandoverReasonDto,
  ) {
    return this.duty.initiateHandover(actor, body);
  }

  @Post('handover/:id/accept')
  @RequirePermissions('guard-duty.takeover')
  acceptHandover(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.duty.acceptHandover(actor, id);
  }

  @Post('handover/:id/cancel')
  @RequirePermissions('guard-duty.end')
  cancelHandover(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.duty.cancelHandover(actor, id);
  }

  @Get('handovers')
  @RequirePermissions('guard-duty.view-own')
  handovers(@CurrentUser() actor: AuthenticatedUser) {
    return this.duty.listHandovers(actor);
  }

  /* Administration */

  @Get('sessions')
  @RequirePermissions('guard-duty.view-all')
  sessions(@Query() query: GuardDutyListQueryDto) {
    return this.duty.listSessions(query);
  }

  @Get('coverage')
  @RequirePermissions('guard-duty.view-coverage')
  coverage() {
    return this.duty.coverage();
  }

  @Post('sessions/:id/revoke')
  @RequirePermissions('guard-duty.revoke-session')
  revokeSession(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RevokeDutySessionDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.duty.revokeSession(id, actor, body);
  }

  @Get('audit')
  @RequirePermissions('guard-duty.view-audit')
  audit(@Query() query: GuardDutyAuditQueryDto) {
    return this.duty.auditEvents(query);
  }
}
