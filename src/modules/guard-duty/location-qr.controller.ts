import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '../../common/auth.guard.js';
import { CurrentUser } from '../../common/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import { PermissionGuard } from '../../common/permission.guard.js';
import { RequirePermissions } from '../../common/permissions.decorator.js';
import { LocationQrService } from './location-qr.service.js';

@Controller('v1/locations')
@UseGuards(AuthGuard, PermissionGuard)
export class LocationQrController {
  constructor(private readonly qr: LocationQrService) {}

  @Get(':locationId/qr')
  @RequirePermissions('location-qr.view')
  details(@Param('locationId', ParseUUIDPipe) locationId: string) {
    return this.qr.details(locationId);
  }

  @Post(':locationId/qr/generate')
  @RequirePermissions('location-qr.generate')
  generate(
    @Param('locationId', ParseUUIDPipe) locationId: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.qr.generate(locationId, actor.id);
  }

  @Post(':locationId/qr/regenerate')
  @RequirePermissions('location-qr.regenerate')
  regenerate(
    @Param('locationId', ParseUUIDPipe) locationId: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.qr.regenerate(locationId, actor.id);
  }

  @Post(':locationId/qr/revoke')
  @RequirePermissions('location-qr.revoke')
  revoke(
    @Param('locationId', ParseUUIDPipe) locationId: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.qr.revoke(locationId, actor.id);
  }

  @Get(':locationId/qr/download')
  @RequirePermissions('location-qr.print')
  async download(
    @Param('locationId', ParseUUIDPipe) locationId: string,
    @Res() response: Response,
  ) {
    const buffer = await this.qr.downloadPng(locationId);
    response.setHeader('Content-Type', 'image/png');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="gate-qr-${locationId}.png"`,
    );
    response.setHeader('Cache-Control', 'private, no-store');
    response.send(buffer);
  }
}
