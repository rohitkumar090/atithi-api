import { Injectable, Logger } from '@nestjs/common';
import { EmailService } from '../email/email.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';

export interface VisitNotificationInput {
  category: string;
  title: string;
  message: string;
  visitId: string;
  entityType?: string;
  entityId?: string;
  dedupeKey?: string;
}

@Injectable()
export class VisitNotificationService {
  private readonly logger = new Logger(VisitNotificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
  ) {}

  isEmailConfigured(): boolean {
    return this.email.isConfigured();
  }

  /**
   * Stores in-app notifications. The deduplication key keeps scheduled jobs
   * from adding the same alert twice.
   */
  async notify(
    recipientIds: Array<string | null | undefined>,
    input: VisitNotificationInput,
  ): Promise<void> {
    const additionalRecipientIds = await this.additionalRecipients(input);
    const ids = Array.from(
      new Set(
        [...recipientIds, ...additionalRecipientIds].filter(
          (id): id is string => Boolean(id),
        ),
      ),
    );
    if (!ids.length) return;
    await this.prisma.notification.createMany({
      data: ids.map((recipientUserId) => ({
        recipientUserId,
        category: input.category,
        title: input.title,
        message: input.message,
        entityType: input.entityType ?? 'Visit',
        entityId: input.entityId ?? input.visitId,
        deduplicationKey: input.dedupeKey
          ? `${input.dedupeKey}:${recipientUserId}`
          : null,
      })),
      skipDuplicates: true,
    });
  }

  private async additionalRecipients(
    input: VisitNotificationInput,
  ): Promise<string[]> {
    const visit = await this.prisma.visit.findUnique({
      where: { id: input.visitId },
      select: { organizationId: true, departmentId: true },
    });
    if (!visit) return [];

    const visitAccesses = await this.prisma.visitDepartmentAccess.findMany({
      where: { visitId: input.visitId },
      select: { departmentId: true },
    });
    const departmentIds = new Set([
      visit.departmentId,
      ...visitAccesses.map(({ departmentId }) => departmentId),
    ]);
    const relevantDepartmentIds = Array.from(departmentIds);
    const [superAdmins, departmentHeads, departmentHods] = await Promise.all([
      this.prisma.userRoleAssignment.findMany({
        where: {
          isActive: true,
          role: {
            organizationId: visit.organizationId,
            code: 'SUPER_ADMIN',
            isActive: true,
            deletedAt: null,
          },
          user: {
            organizationId: visit.organizationId,
            status: 'ACTIVE',
            deletedAt: null,
          },
        },
        distinct: ['userId'],
        select: { userId: true },
      }),
      this.prisma.department.findMany({
        where: {
          id: { in: relevantDepartmentIds },
          organizationId: visit.organizationId,
          deletedAt: null,
          isActive: true,
        },
        select: {
          head: {
            select: { id: true, status: true, deletedAt: true },
          },
        },
      }),
      this.prisma.userRoleAssignment.findMany({
        where: {
          isActive: true,
          role: {
            organizationId: visit.organizationId,
            code: 'HOD',
            isActive: true,
            deletedAt: null,
          },
          user: {
            organizationId: visit.organizationId,
            status: 'ACTIVE',
            deletedAt: null,
          },
          OR: [
            { departmentId: { in: relevantDepartmentIds } },
            { location: { departmentId: { in: relevantDepartmentIds } } },
          ],
        },
        distinct: ['userId'],
        select: { userId: true },
      }),
    ]);

    return [
      ...superAdmins.map(({ userId }) => userId),
      ...departmentHeads
        .map(({ head }) =>
          head?.status === 'ACTIVE' && !head.deletedAt ? head.id : null,
        )
        .filter((userId): userId is string => Boolean(userId)),
      ...departmentHods.map(({ userId }) => userId),
    ];
  }

  notifyInBackground(
    recipientIds: Array<string | null | undefined>,
    input: VisitNotificationInput,
  ): void {
    void this.notify(recipientIds, input).catch((error: unknown) => {
      this.logger.error(
        `Visit notification task failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    });
  }

  /**
   * Sends an email when SMTP is configured. Visit flows never fail because the
   * mail server is down; the in-app notification is the source of truth.
   */
  async sendEmail(to: string, subject: string, text: string): Promise<boolean> {
    if (!this.isEmailConfigured()) return false;
    try {
      await this.email.sendNotification(to, subject, text);
      return true;
    } catch (error) {
      this.logger.warn(
        `Visit email to ${to} failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return false;
    }
  }

  sendEmailInBackground(to: string, subject: string, text: string): void {
    void this.sendEmail(to, subject, text).catch((error: unknown) => {
      this.logger.error(
        `Visit email task for ${to} failed unexpectedly: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    });
  }

  async list(recipientId: string, onlyUnread: boolean) {
    const notifications = await this.prisma.notification.findMany({
      where: { recipientUserId: recipientId, ...(onlyUnread ? { readAt: null } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        category: true,
        title: true,
        message: true,
        entityType: true,
        entityId: true,
        readAt: true,
        createdAt: true,
      },
    });
    const extensionIds = Array.from(
      new Set(
        notifications
          .flatMap((notification) =>
            notification.entityType === 'VisitTimeExtensionRequest' &&
            notification.entityId
              ? [notification.entityId]
              : [],
          ),
      ),
    );
    const departmentAccessIds = Array.from(
      new Set(
        notifications
          .flatMap((notification) =>
            notification.entityType === 'VisitDepartmentAccess' &&
            notification.entityId
              ? [notification.entityId]
              : [],
          ),
      ),
    );
    if (!extensionIds.length && !departmentAccessIds.length) return notifications;

    const extensions = extensionIds.length
      ? await this.prisma.visitTimeExtensionRequest.findMany({
          where: { id: { in: extensionIds } },
          select: {
            id: true,
            visitId: true,
            status: true,
            workflowStage: true,
            visit: { select: { hostUserId: true } },
          },
        })
      : [];
    const extensionById = new Map(
      extensions.map((extension) => [extension.id, extension]),
    );

    const departmentAccesses = departmentAccessIds.length
      ? await this.prisma.visitDepartmentAccess.findMany({
          where: { id: { in: departmentAccessIds } },
          select: {
            id: true,
            visitId: true,
            status: true,
            hostUserId: true,
            approvedByUserId: true,
            requiresMainGateApproval: true,
            mainGateApprovedByUserId: true,
          },
        })
      : [];
    const departmentAccessById = new Map(
      departmentAccesses.map((access) => [access.id, access]),
    );

    return notifications.map((notification) => {
      if (
        notification.entityType === 'VisitDepartmentAccess' &&
        notification.entityId
      ) {
        const access = departmentAccessById.get(notification.entityId);
        if (!access) return { ...notification, actionable: false };
        const pending = access.status === 'PENDING_APPROVAL';
        const actionable =
          (['visit.access.requested', 'visit.access.department'].includes(
            notification.category,
          ) &&
            pending &&
            !access.approvedByUserId &&
            (!access.hostUserId || access.hostUserId === recipientId)) ||
          (notification.category === 'visit.access.guard_review' &&
            pending &&
            !access.mainGateApprovedByUserId) ||
          (notification.category === 'visit.access.main_gate' &&
            pending &&
            access.requiresMainGateApproval &&
            !access.mainGateApprovedByUserId);
        return {
          ...notification,
          actionable,
          visitId: access.visitId ?? null,
        };
      }
      if (
        notification.entityType !== 'VisitTimeExtensionRequest' ||
        !notification.entityId
      ) {
        return notification;
      }
      const extension = extensionById.get(notification.entityId);
      if (!extension) return { ...notification, actionable: false };
      const pending = extension.status === 'PENDING_APPROVAL';
      const actionable =
        (notification.category === 'visit.extension.guard_review' &&
          ['APPROVED', 'PENDING_APPROVAL'].includes(extension.status) &&
          extension.workflowStage === 'HOST_REVIEW') ||
        (notification.category === 'visit.extension.guard_ack' &&
          pending &&
          ['HOD_REVIEW', 'GUARD_ACK'].includes(extension.workflowStage)) ||
        ([
          'visit.extension.host_confirmation',
          'visit.extension.hod_waiting',
        ].includes(notification.category) &&
          pending &&
          ['HOD_REVIEW', 'HOST_CONFIRMATION'].includes(
            extension.workflowStage,
          ) &&
          extension.visit.hostUserId === recipientId) ||
        ([
          'visit.extension.hod_alert',
          'visit.extension.hod_review',
        ].includes(notification.category) &&
          pending &&
          extension.workflowStage === 'HOD_REVIEW');
      return {
        ...notification,
        actionable,
        workflowStage: extension.workflowStage,
        visitId: extension.visitId ?? null,
      };
    });
  }

  async markRead(id: string, recipientId: string) {
    await this.prisma.notification.updateMany({
      where: { id, recipientUserId: recipientId, readAt: null },
      data: { readAt: new Date() },
    });
    return { success: true };
  }

  async markAllRead(recipientId: string) {
    await this.prisma.notification.updateMany({
      where: { recipientUserId: recipientId, readAt: null },
      data: { readAt: new Date() },
    });
    return { success: true };
  }

  async markExtensionNotificationRead(
    extensionId: string,
    recipientId: string,
  ): Promise<void> {
    await this.prisma.notification.updateMany({
      where: {
        recipientUserId: recipientId,
        entityType: 'VisitTimeExtensionRequest',
        entityId: extensionId,
        readAt: null,
      },
      data: { readAt: new Date() },
    });
  }

  async markDepartmentAccessNotificationRead(
    accessId: string,
    recipientId: string,
  ): Promise<void> {
    await this.prisma.notification.updateMany({
      where: {
        recipientUserId: recipientId,
        entityType: 'VisitDepartmentAccess',
        entityId: accessId,
        readAt: null,
      },
      data: { readAt: new Date() },
    });
  }
}
