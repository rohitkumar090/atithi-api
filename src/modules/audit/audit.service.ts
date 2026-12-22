import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { auditRequestMetadata } from '../../common/audit-request-context.js';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { AuditLogQueryDto } from './audit.dto.js';

const ACTOR_SELECT = {
  id: true,
  fullName: true,
  email: true,
} satisfies Prisma.UserSelect;

const ENTITY_TYPE_LABELS: Record<string, string> = {
  User: 'User',
  Role: 'Role',
  Permission: 'Permission',
  Organization: 'Organization',
  Department: 'Department',
  Building: 'Building',
  Floor: 'Floor',
  LocationType: 'Location type',
  Location: 'Location',
  AuthSession: 'Session',
  audit_log: 'Audit log',
};

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: AuditLogQueryDto) {
    const showAll = query.limit === 0;
    const page = showAll ? 1 : Math.max(1, query.page ?? 1);
    const limit = showAll ? 0 : Math.min(Math.max(query.limit ?? 10, 1), 100);
    const where: Prisma.AuditLogWhereInput = {};

    if (query.action?.trim()) {
      where.action = { contains: query.action.trim(), mode: 'insensitive' };
    }
    if (query.entityType?.trim()) {
      where.entityType = query.entityType.trim();
    }
    if (query.actorId) {
      where.actorId = query.actorId;
    }
    if (query.from || query.to) {
      where.occurredAt = {};
      if (query.from) where.occurredAt.gte = new Date(query.from);
      if (query.to) {
        const to = new Date(query.to);
        if (/^\d{4}-\d{2}-\d{2}$/.test(query.to)) {
          to.setUTCHours(23, 59, 59, 999);
        }
        where.occurredAt.lte = to;
      }
    }

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        ...(showAll ? {} : { skip: (page - 1) * limit, take: limit }),
        select: {
          id: true,
          action: true,
          entityType: true,
          entityId: true,
          summary: true,
          ipAddress: true,
          userAgent: true,
          occurredAt: true,
          actor: { select: ACTOR_SELECT },
        },
      }),
    ]);

    return {
      items: rows.map((row) => ({
        id: row.id,
        action: row.action,
        entityType: row.entityType,
        entityTypeLabel: ENTITY_TYPE_LABELS[row.entityType] ?? row.entityType,
        entityId: row.entityId,
        summary: row.summary,
        ipAddress: row.ipAddress,
        userAgent: row.userAgent,
        occurredAt: row.occurredAt.toISOString(),
        actor: row.actor,
      })),
      page,
      limit: showAll ? total : limit,
      total,
      totalPages: showAll ? 1 : Math.max(1, Math.ceil(total / limit)),
    };
  }

  /** People that appear in the log, for the Performed By filter. */
  async actors() {
    const rows = await this.prisma.auditLog.findMany({
      where: { actorId: { not: null } },
      distinct: ['actorId'],
      select: { actor: { select: ACTOR_SELECT } },
    });
    return rows
      .map((row) => row.actor)
      .filter(
        (actor): actor is { id: string; fullName: string; email: string } =>
          actor !== null,
      )
      .sort((left, right) => left.fullName.localeCompare(right.fullName));
  }

  /** Entity types present in the log, for the Entity filter. */
  async entities() {
    const rows = await this.prisma.auditLog.groupBy({
      by: ['entityType'],
      _count: { _all: true },
      orderBy: { entityType: 'asc' },
    });
    return rows.map((row) => ({
      value: row.entityType,
      label: ENTITY_TYPE_LABELS[row.entityType] ?? row.entityType,
      count: row._count._all,
    }));
  }

  /** Delete one event; the removal itself is appended so history stays traceable. */
  async remove(id: string, actor: AuthenticatedUser) {
    const removed = await this.prisma.auditLog.findUnique({
      where: { id },
      select: { id: true, action: true, entityType: true, entityId: true, occurredAt: true },
    });
    if (!removed) throw new NotFoundException('Audit event not found');
    await this.prisma.auditLog.delete({ where: { id } });
    await this.recordDeletion(actor.id, [removed], 'Audit event deleted from the audit log.');
    return { message: 'Audit event deleted.' };
  }

  /** Delete several events in one operation with a single trace event. */
  async bulkRemove(ids: string[], actor: AuthenticatedUser) {
    const unique = [...new Set(ids)];
    if (!unique.length) return { message: 'No audit events selected.', deleted: 0 };

    const removed = await this.prisma.auditLog.findMany({
      where: { id: { in: unique } },
      select: { id: true, action: true, entityType: true, entityId: true, occurredAt: true },
    });
    if (!removed.length) throw new NotFoundException('No matching audit events were found');
    await this.prisma.auditLog.deleteMany({ where: { id: { in: removed.map((row) => row.id) } } });
    await this.recordDeletion(actor.id, removed, 'Audit events deleted in bulk from the audit log.');
    return { message: `${removed.length} audit event(s) deleted.`, deleted: removed.length };
  }

  private async recordDeletion(
    actorId: string,
    removed: Array<{
      id: string;
      action: string;
      entityType: string;
      entityId: string | null;
      occurredAt: Date;
    }>,
    reason: string,
  ) {
    await this.prisma.auditLog.create({
      data: {
        actorId,
        action: 'audit-log.delete',
        entityType: 'audit_log',
        summary: {
          reason,
          count: removed.length,
          events: removed.map((row) => ({
            id: row.id,
            action: row.action,
            entityType: row.entityType,
            entityId: row.entityId,
            occurredAt: row.occurredAt.toISOString(),
          })),
        },
        ...auditRequestMetadata(),
      },
    });
  }
}
