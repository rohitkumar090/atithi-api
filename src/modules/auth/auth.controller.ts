import {
  Body,
  Controller,
  Get,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AllowPasswordChange } from '../../common/allow-password-change.decorator.js';
import { AuthGuard } from '../../common/auth.guard.js';
import type { AuthenticatedRequest } from '../../common/auth.types.js';
import { CurrentUser } from '../../common/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import {
  ChangePasswordDto,
  EmailDto,
  LoginDto,
  TokenPasswordDto,
} from './auth.dto.js';
import { AuthService } from './auth.service.js';

@Controller('v1/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login')
  login(
    @Body() body: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.auth.login(
      body.email,
      body.password,
      request,
      response,
      body.rememberMe ?? false,
    );
  }

  @Post('logout')
  @UseGuards(AuthGuard)
  @AllowPasswordChange()
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.auth.logout(request, response);
    return { success: true };
  }

  @Post('logout-all')
  @UseGuards(AuthGuard)
  async logoutAll(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.auth.logoutAll(user.id, response, request);
    return { success: true };
  }

  @Post('exit-impersonation')
  exitImpersonation(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.auth.exitImpersonation(request, response);
  }

  @Post('refresh')
  refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.auth.refresh(request, response);
  }

  @Get('me')
  @UseGuards(AuthGuard)
  @AllowPasswordChange()
  me(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.auth.currentUser(user.id).then((payload) => ({
      ...payload,
      isImpersonating: request.isImpersonating ?? false,
      sessionExpiresAt: request.sessionExpiresAt.toISOString(),
    }));
  }

  @Post('forgot-password')
  async forgotPassword(@Body() body: EmailDto) {
    await this.auth.requestPasswordReset(body.email);
    return {
      message:
        'If an active account exists, a password reset link has been sent.',
    };
  }

  @Post('reset-password')
  async resetPassword(@Body() body: TokenPasswordDto) {
    await this.auth.setPassword(body.token, body.password);
    return { success: true };
  }

  @Post('set-password')
  async setPassword(@Body() body: TokenPasswordDto) {
    await this.auth.setPassword(body.token, body.password);
    return { success: true };
  }

  @Post('change-password')
  @UseGuards(AuthGuard)
  @AllowPasswordChange()
  async changePassword(
    @Body() body: ChangePasswordDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: AuthenticatedRequest,
  ) {
    await this.auth.changePassword(
      user.id,
      request.sessionId ?? '',
      body.currentPassword,
      body.newPassword,
    );
    return { success: true };
  }
}
