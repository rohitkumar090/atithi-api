import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '../../common/auth.guard.js';
import { CurrentUser } from '../../common/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import { PermissionGuard } from '../../common/permission.guard.js';
import { RequirePermissions } from '../../common/permissions.decorator.js';
import { BackupService } from './backup.service.js';
import { BACKUP_PERMISSIONS } from './backup.types.js';
import {
  CreateBackupDto,
  CreateScheduleDto,
  RestoreBackupDto,
  UpdateRetentionDto,
  UpdateScheduleDto,
} from './backup.dto.js';

@Controller('v1/database-backups')
@UseGuards(AuthGuard, PermissionGuard)
export class BackupController {
  constructor(private readonly backups: BackupService) {}

  @Get()
  @RequirePermissions(BACKUP_PERMISSIONS.view)
  list(@Query() query: Record<string, string>) {
    return this.backups.list(query);
  }

  @Get('overview')
  @RequirePermissions(BACKUP_PERMISSIONS.view)
  overview() {
    return this.backups.overview();
  }

  @Get('analytics')
  @RequirePermissions(BACKUP_PERMISSIONS.view)
  analytics() {
    return this.backups.analytics();
  }

  @Get('activities')
  @RequirePermissions(BACKUP_PERMISSIONS.view)
  activities() {
    return this.backups.activities();
  }

  @Get('retention')
  @RequirePermissions(BACKUP_PERMISSIONS.retentionView)
  retention() {
    return this.backups.getRetention();
  }

  @Put('retention')
  @RequirePermissions(BACKUP_PERMISSIONS.retentionUpdate)
  updateRetention(
    @Body() dto: UpdateRetentionDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.backups.updateRetention(dto, actor);
  }

  @Get('schedules')
  @RequirePermissions(BACKUP_PERMISSIONS.scheduleView)
  listSchedules() {
    return this.backups.listSchedules();
  }

  @Post('schedules')
  @RequirePermissions(BACKUP_PERMISSIONS.scheduleCreate)
  createSchedule(
    @Body() dto: CreateScheduleDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.backups.createSchedule(dto, actor);
  }

  @Patch('schedules/:id')
  @RequirePermissions(BACKUP_PERMISSIONS.scheduleUpdate)
  updateSchedule(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateScheduleDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.backups.updateSchedule(id, dto, actor);
  }

  @Delete('schedules/:id')
  @RequirePermissions(BACKUP_PERMISSIONS.scheduleDelete)
  deleteSchedule(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.backups.deleteSchedule(id, actor);
  }

  @Post()
  @RequirePermissions(BACKUP_PERMISSIONS.create)
  create(
    @Body() dto: CreateBackupDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.backups.createManualBackup(dto, actor);
  }

  @Get(':id')
  @RequirePermissions(BACKUP_PERMISSIONS.view)
  details(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.backups.details(id);
  }

  @Post(':id/verify')
  @HttpCode(200)
  @RequirePermissions(BACKUP_PERMISSIONS.verify)
  verify(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.backups.verify(id, actor);
  }

  @Post(':id/restore')
  @HttpCode(202)
  @RequirePermissions(BACKUP_PERMISSIONS.restoreExecute)
  restore(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: RestoreBackupDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.backups.startRestore(id, dto, actor);
  }

  @Get(':id/download')
  @RequirePermissions(BACKUP_PERMISSIONS.download)
  async download(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.backups.download(id, actor);
    const safeName = file.fileName.replace(/["\r\n]/g, '_');
    response.setHeader('Content-Type', 'application/octet-stream');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    );
    response.setHeader('Content-Length', String(file.size));
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(file.stream);
  }

  @Delete(':id')
  @RequirePermissions(BACKUP_PERMISSIONS.delete)
  remove(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.backups.deleteBackup(id, actor);
  }
}
