import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import {
  ConfirmPreVisitDto,
  PublicVisitAccessDto,
} from './visits.dto.js';
import { VisitsService } from './visits.service.js';

/**
 * Visitor-facing endpoints. They are protected by the single-use, time-limited
 * link token in the path; there is no general public visit API.
 */
@Controller('v1/public')
export class PublicVisitsController {
  constructor(private readonly visits: VisitsService) {}

  @Get('visit-access/:token')
  info(@Param('token') token: string) {
    return this.visits.publicAccessInfo(token);
  }

  @Post('visit-access/:token')
  request(@Param('token') token: string, @Body() body: PublicVisitAccessDto) {
    return this.visits.publicAccessRequest(token, body);
  }

  @Get('pre-visits/:token')
  preVisitInfo(@Param('token') token: string) {
    return this.visits.publicPreVisitInfo(token);
  }

  @Post('pre-visits/:token/confirm')
  confirmPreVisit(
    @Param('token') token: string,
    @Body() body: ConfirmPreVisitDto,
  ) {
    return this.visits.confirmPreVisit(token, body);
  }

  @Get('visitor-pass/:token')
  visitorPass(@Param('token') token: string) {
    return this.visits.publicVisitorPass(token);
  }
}
