import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Response } from 'express';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthService } from '../modules/auth/auth.service.js';
import { ALLOW_PASSWORD_CHANGE_KEY } from './allow-password-change.decorator.js';
import type { AuthenticatedRequest } from './auth.types.js';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const response = context.switchToHttp().getResponse<Response>();
    const parentToken = this.authService.readSessionCookie(
      request.headers.cookie,
    );
    const impersonationToken = this.authService.readImpersonationCookie(
      request.headers.cookie,
    );
    const include = {
      user: {
        include: {
          roleAssignments: {
            where: { isActive: true, role: { isActive: true } },
            include: {
              role: {
                include: { permissions: { include: { permission: true } } },
              },
            },
          },
        },
      },
    } as const;
    const findSession = (token: string) =>
      this.prisma.authSession.findUnique({
        where: { tokenHash: this.authService.hashToken(token) },
        include,
      });

    let session: Awaited<ReturnType<typeof findSession>> = null;
    let isImpersonating = false;
    const now = new Date();
    const isSessionActive = (
      candidate: NonNullable<typeof session>,
    ): boolean =>
      !candidate.revokedAt &&
      candidate.expiresAt > now &&
      candidate.user.status === 'ACTIVE' &&
      !candidate.user.deletedAt;

    if (impersonationToken) {
      const [parentSession, impersonationSession] = await Promise.all([
        parentToken ? findSession(parentToken) : Promise.resolve(null),
        findSession(impersonationToken),
      ]);
      const actorCanImpersonate = parentSession?.user.roleAssignments.some(
        (assignment) =>
          assignment.role.permissions.some(
            ({ permission }) => permission.code === 'user.impersonate',
          ),
      );
      const parentIsActive =
        parentSession !== null &&
        parentSession.impersonatorSessionId === null &&
        isSessionActive(parentSession) &&
        !parentSession.user.mustChangePassword;
      const impersonationIsValid =
        impersonationSession !== null &&
        parentSession !== null &&
        impersonationSession.impersonatorSessionId === parentSession.id &&
        isSessionActive(impersonationSession);

      if (parentIsActive && impersonationIsValid && actorCanImpersonate) {
        session = impersonationSession;
        isImpersonating = true;
      } else if (parentIsActive) {
        this.authService.clearImpersonationCookie(response, request);
        session = parentSession;
      } else {
        this.authService.clearSessionCookies(response, request);
        throw new UnauthorizedException('Impersonation session is invalid');
      }
    } else {
      if (!parentToken) throw new UnauthorizedException('Sign in is required');
      session = await findSession(parentToken);
      if (session?.impersonatorSessionId) {
        throw new UnauthorizedException('Sign in is required');
      }
    }

    if (
      !session ||
      !isSessionActive(session)
    ) {
      throw new UnauthorizedException('Session is invalid or expired');
    }

    const allowPasswordChange = this.reflector.getAllAndOverride<boolean>(
      ALLOW_PASSWORD_CHANGE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (session.user.mustChangePassword && !allowPasswordChange) {
      throw new ForbiddenException(
        'Change your temporary password before continuing',
      );
    }

    const permissions = await this.authService.effectivePermissions(
      session.user.roleAssignments,
    );
    request.authUser = {
      id: session.user.id,
      email: session.user.email,
      fullName: session.user.fullName,
      mustChangePassword: session.user.mustChangePassword,
      permissions,
      roles: Array.from(
        new Set(
          session.user.roleAssignments.map((assignment) => assignment.role.code),
        ),
      ),
      scopes: session.user.roleAssignments.map((assignment) => ({
        scopeType: assignment.scopeType,
        departmentId: assignment.departmentId,
        locationId: assignment.locationId,
      })),
      isImpersonating,
    };
    request.isImpersonating = isImpersonating;
    request.sessionId = session.id;
    request.sessionExpiresAt = session.expiresAt;
    await this.prisma.authSession.update({
      where: { id: session.id },
      data: { lastUsedAt: new Date() },
    });
    return true;
  }
}
