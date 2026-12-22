import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  Sse,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { MessageEvent } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { interval, map, merge, type Observable } from 'rxjs';
import { AuthGuard } from '../../common/auth.guard.js';
import { CurrentUser } from '../../common/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import { PermissionGuard } from '../../common/permission.guard.js';
import { RequirePermissions } from '../../common/permissions.decorator.js';
import {
  CheckoutDto,
  CheckInDto,
  ConfirmPreVisitDto,
  CreatePreVisitDto,
  CreateShortVisitDto,
  CreateVisitDto,
  DepartmentAccessGrantDto,
  DepartmentAccessDecisionDto,
  DepartmentEntryDto,
  DepartmentExitDto,
  ExtensionGuardDecisionDto,
  ExtensionHostDecisionDto,
  ExtensionReasonDto,
  ExtensionRequestDto,
  HostSearchQueryDto,
  PreVisitOptionsQueryDto,
  RejectVisitDto,
  ScanPassDto,
  StartMeetingDto,
  UpdateVisitDto,
  VisitListQueryDto,
  VisitOptionsQueryDto,
  UserGateAttendanceQueryDto,
} from './visits.dto.js';
import { VisitsService } from './visits.service.js';
import { VisitsRealtimeService } from './visits-realtime.service.js';

interface UploadedPhoto {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

@Controller('v1/visits')
@UseGuards(AuthGuard, PermissionGuard)
export class VisitsController {
  constructor(
    private readonly visits: VisitsService,
    private readonly realtime: VisitsRealtimeService,
  ) {}

  @Sse('events')
  @RequirePermissions('visits.view')
  events(@CurrentUser() actor: AuthenticatedUser): Observable<MessageEvent> {
    return merge(
      this.realtime.subscribe(actor.id),
      interval(25_000).pipe(
        map((): MessageEvent => ({
          type: 'heartbeat',
          data: '',
        })),
      ),
    );
  }

  @Get()
  @RequirePermissions('visits.view')
  list(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: VisitListQueryDto,
  ) {
    return this.visits.list(actor, query);
  }

  @Get('user-gate-attendance')
  @RequirePermissions('user.gate-attendance.view')
  userGateAttendance(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: UserGateAttendanceQueryDto,
  ) {
    return this.visits.userGateAttendance(actor, query);
  }

  @Post('user-gate-attendance/:attendanceId/checkout')
  @RequirePermissions('visits.checkout')
  checkoutUserGateAttendance(
    @Param('attendanceId', ParseUUIDPipe) attendanceId: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.checkoutUserGateAttendance(attendanceId, actor);
  }

  @Get('context')
  @RequirePermissions('visits.view')
  context(@CurrentUser() actor: AuthenticatedUser) {
    return this.visits.context(actor);
  }

  @Get('pre-visits/options')
  @RequirePermissions('visits.view')
  preVisitOptions(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: PreVisitOptionsQueryDto,
  ) {
    return this.visits.preVisitOptions(actor, query.hostUserId);
  }

  @Get('pre-visits/hosts')
  @RequirePermissions('visits.view')
  preVisitHosts(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: HostSearchQueryDto,
  ) {
    return this.visits.preVisitHosts(actor, query);
  }

  @Post('pre-visits')
  @RequirePermissions('visits.view')
  createPreVisit(
    @Body() body: CreatePreVisitDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.createPreVisit(body, actor);
  }

  @Get('hosts')
  hosts(
    @Query() query: HostSearchQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    const canCreateVisit = actor.permissions.includes('visits.create');
    const canRequestDepartmentAccess = actor.permissions.includes(
      'visits.access.request',
    );
    if (
      !canCreateVisit &&
      (!canRequestDepartmentAccess || !query.departmentId)
    ) {
      throw new ForbiddenException(
        'You do not have permission to view host options',
      );
    }
    return this.visits.hostOptions(query);
  }

  @Get('departments')
  @RequirePermissions('visits.view')
  departments() {
    return this.visits.departments();
  }

  @Get('locations')
  @RequirePermissions('visits.view')
  locations(@Query() query: VisitOptionsQueryDto) {
    return this.visits.locations(query);
  }

  @Get('requests/extensions')
  @RequirePermissions('visits.view')
  pendingExtensionRequests(@CurrentUser() actor: AuthenticatedUser) {
    return this.visits.pendingExtensionRequests(actor);
  }

  @Get('requests/department-access')
  @RequirePermissions('visits.view')
  pendingDepartmentAccessRequests(@CurrentUser() actor: AuthenticatedUser) {
    return this.visits.pendingDepartmentAccessRequests(actor);
  }

  @Post()
  @RequirePermissions('visits.create')
  create(
    @Body() body: CreateVisitDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.create(body, actor);
  }

  @Post('short')
  @RequirePermissions('visits.create')
  createShort(
    @Body() body: CreateShortVisitDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.createShortVisit(body, actor);
  }

  @Post('short/:id/photo')
  @RequirePermissions('visits.create')
  @UseInterceptors(FileInterceptor('photo'))
  updateShortVisitPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() photo: UploadedPhoto | undefined,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.updateVisitPhoto(id, actor, photo, 'SHORT');
  }

  @Post('scan')
  @RequirePermissions('visits.scan')
  scan(@Body() body: ScanPassDto, @CurrentUser() actor: AuthenticatedUser) {
    return this.visits.scan(body, actor);
  }

  @Post('meetings/scan')
  @RequirePermissions('visits.scan')
  scanMeeting(
    @Body() body: ScanPassDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.scanMeeting(body, actor);
  }

  @Post('department-access/:accessId/entry')
  @RequirePermissions('visits.department.entry')
  departmentEntry(
    @Param('accessId', ParseUUIDPipe) accessId: string,
    @Body() body: DepartmentEntryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.departmentEntry(accessId, actor, body);
  }

  @Post('department-access/:accessId/exit')
  @RequirePermissions('visits.department.exit')
  departmentExit(
    @Param('accessId', ParseUUIDPipe) accessId: string,
    @Body() body: DepartmentExitDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.departmentExit(accessId, actor, body);
  }

  @Post('department-access/:accessId/decision')
  @RequirePermissions('visits.view')
  decideDepartmentAccess(
    @Param('accessId', ParseUUIDPipe) accessId: string,
    @Body() body: DepartmentAccessDecisionDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.decideDepartmentAccess(accessId, actor, body);
  }

  @Post(':visitId/department-access/grant')
  @RequirePermissions('visits.view')
  grantDepartmentAccess(
    @Param('visitId', ParseUUIDPipe) visitId: string,
    @Body() body: DepartmentAccessGrantDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.grantDepartmentAccess(visitId, actor, body);
  }

  @Post('meetings/:meetingId/complete')
  @RequirePermissions('visits.meeting.complete')
  completeMeeting(
    @Param('meetingId', ParseUUIDPipe) meetingId: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.completeMeeting(meetingId, actor);
  }

  @Post('extensions/:extensionId/approve')
  @RequirePermissions('visits.extension.approve')
  approveExtension(
    @Param('extensionId', ParseUUIDPipe) extensionId: string,
    @Body() body: ExtensionReasonDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.decideExtension(extensionId, actor, {
      decision: 'APPROVE',
      reason: body.reason,
    });
  }

  @Post('extensions/:extensionId/reject')
  @RequirePermissions('visits.extension.reject')
  rejectExtension(
    @Param('extensionId', ParseUUIDPipe) extensionId: string,
    @Body() body: ExtensionReasonDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.decideExtension(extensionId, actor, {
      decision: 'REJECT',
      reason: body.reason,
    });
  }

  @Post('extensions/:extensionId/guard-decision')
  @RequirePermissions('visits.extension.request')
  guardExtensionDecision(
    @Param('extensionId', ParseUUIDPipe) extensionId: string,
    @Body() body: ExtensionGuardDecisionDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.guardExtensionDecision(extensionId, actor, body);
  }

  @Post('extensions/:extensionId/host-decision')
  @RequirePermissions('visits.extension.request')
  hostExtensionDecision(
    @Param('extensionId', ParseUUIDPipe) extensionId: string,
    @Body() body: ExtensionHostDecisionDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.hostExtensionDecision(extensionId, actor, body);
  }

  @Get(':id')
  @RequirePermissions('visits.view')
  detail(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.detail(id, actor);
  }

  @Patch(':id')
  @RequirePermissions('visits.edit')
  updateVisit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateVisitDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.updateVisit(id, actor, body);
  }

  @Patch(':id/photo')
  @RequirePermissions('visits.edit')
  @UseInterceptors(FileInterceptor('photo'))
  updateVisitPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() photo: UploadedPhoto | undefined,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.updateVisitPhoto(id, actor, photo);
  }

  @Get(':id/activity')
  @RequirePermissions('visits.view')
  activity(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.activity(id, actor);
  }

  @Get(':id/photo')
  @RequirePermissions('visits.view')
  async photo(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Headers('x-visitor-pass') passToken: string | undefined,
    @Res() response: Response,
  ) {
    const photo = await this.visits.photo(id, actor, passToken);
    response.setHeader('Content-Type', photo.contentType);
    response.setHeader('Cache-Control', 'private, max-age=60');
    response.send(photo.buffer);
  }

  @Post(':id/approve')
  @RequirePermissions('visits.approve')
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.approve(id, actor);
  }

  @Post(':id/reject')
  @RequirePermissions('visits.reject')
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RejectVisitDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.reject(id, actor, body);
  }

  @Post(':id/checkin')
  @RequirePermissions('visits.checkin')
  @UseInterceptors(FileInterceptor('photo'))
  checkIn(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CheckInDto,
    @UploadedFile() photo: UploadedPhoto | undefined,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.checkIn(id, actor, photo, body);
  }

  @Get(':id/pass')
  @RequirePermissions('visits.pass.print')
  pass(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.pass(id, actor);
  }

  @Post(':id/meetings')
  @RequirePermissions('visits.meeting.start')
  startMeeting(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: StartMeetingDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.startMeeting(id, actor, body);
  }

  @Post(':id/extensions')
  @RequirePermissions('visits.extension.request')
  requestExtension(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ExtensionRequestDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.requestExtension(id, actor, body);
  }

  @Post(':id/access-link')
  @RequirePermissions('visits.access.request')
  accessLink(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.createAccessLinkForVisit(id, actor);
  }

  @Post(':id/checkout')
  @RequirePermissions('visits.checkout')
  checkout(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CheckoutDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.visits.checkout(id, actor, body);
  }
}
