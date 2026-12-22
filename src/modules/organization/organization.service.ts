import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { auditRequestMetadata } from '../../common/audit-request-context.js';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import type { UpdateOrganizationDto } from './organization.dto.js';

@Injectable()
export class OrganizationService {
  constructor(private readonly prisma: PrismaService) {}

  async getProfile(actor: AuthenticatedUser) {
    this.assertGlobalScope(actor);
    return this.prisma.organization.findFirstOrThrow({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        code: true,
        address: true,
        timezone: true,
        defaultPolicies: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async updateProfile(dto: UpdateOrganizationDto, actor: AuthenticatedUser) {
    this.assertGlobalScope(actor);
    const organization = await this.prisma.organization.findFirstOrThrow({
      orderBy: { createdAt: 'asc' },
    });
    const updated = await this.prisma.organization.update({
      where: { id: organization.id },
      data: {
        name: dto.name?.trim(),
        code: dto.code?.trim().toUpperCase(),
        address: dto.address?.trim() || null,
        timezone: dto.timezone?.trim(),
        defaultPolicies: dto.defaultPolicies as Prisma.InputJsonValue | undefined,
      },
    });
    await this.audit(actor.id, 'organization.update', 'Organization', updated.id, dto);
    return updated;
  }

  private assertGlobalScope(actor: AuthenticatedUser) {
    if (!actor.scopes?.some((scope) => scope.scopeType === 'GLOBAL')) {
      throw new ForbiddenException('This organization-wide action requires a global scope');
    }
  }

  private async audit(
    actorId: string,
    action: string,
    entityType: string,
    entityId: string,
    summary: object,
  ) {
    await this.prisma.auditLog.create({
      data: {
        actorId,
        action,
        entityType,
        entityId,
        summary,
        ...auditRequestMetadata(),
      },
    });
  }
}
