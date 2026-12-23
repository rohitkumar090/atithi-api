import { describe, expect, it, vi } from 'vitest';
import { VisitNotificationService } from './visit-notification.service.js';

describe('VisitNotificationService.list', () => {
  it('starts notification persistence without waiting for it', () => {
    const prisma = {
      notification: { createMany: vi.fn() },
    };
    const service = new VisitNotificationService(prisma as never, {} as never);
    const notify = vi
      .spyOn(service, 'notify')
      .mockImplementation(() => new Promise<void>(() => {}));

    expect(
      service.notifyInBackground(['host-1'], {
        category: 'visit.request',
        title: 'New visitor request',
        message: 'A visitor is waiting.',
        visitId: 'visit-1',
      }),
    ).toBeUndefined();
    expect(notify).toHaveBeenCalledOnce();
  });

  it('adds active Super Admins and department approvers to visit notifications', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 4 });
    const assignmentFindMany = vi.fn(({ where }: { where: { role: { code: string } } }) =>
      Promise.resolve(
        where.role.code === 'SUPER_ADMIN'
          ? [{ userId: 'admin-1' }]
          : [{ userId: 'hod-role-1' }],
      ),
    );
    const prisma = {
      visit: {
        findUnique: vi.fn().mockResolvedValue({
          organizationId: 'organization-1',
          departmentId: 'department-1',
        }),
      },
      visitDepartmentAccess: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      userRoleAssignment: { findMany: assignmentFindMany },
      department: {
        findMany: vi.fn().mockResolvedValue([
          { head: { id: 'hod-head-1', status: 'ACTIVE', deletedAt: null } },
        ]),
      },
      notification: { createMany },
    };
    const service = new VisitNotificationService(prisma as never, {} as never);

    await service.notify(['host-1', 'hod-head-1'], {
      category: 'visit.request',
      title: 'New visitor request',
      message: 'A visitor is waiting.',
      visitId: 'visit-1',
    });

    expect(createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          expect.objectContaining({ recipientUserId: 'host-1' }),
          expect.objectContaining({ recipientUserId: 'admin-1' }),
          expect.objectContaining({ recipientUserId: 'hod-head-1' }),
          expect.objectContaining({ recipientUserId: 'hod-role-1' }),
        ]),
        skipDuplicates: true,
      }),
    );
    expect(
      createMany.mock.calls[0][0].data.map(
        (notification: { recipientUserId: string }) =>
          notification.recipientUserId,
      ),
    ).toHaveLength(4);
    expect(assignmentFindMany).toHaveBeenCalledTimes(2);
  });

  it('starts email delivery without waiting for SMTP to finish', () => {
    const email = {
      isConfigured: vi.fn().mockReturnValue(true),
      sendNotification: vi.fn(() => new Promise<void>(() => {})),
    };
    const service = new VisitNotificationService({} as never, email as never);

    expect(
      service.sendEmailInBackground(
        'host@example.test',
        'New visitor request',
        'A visitor is waiting.',
      ),
    ).toBeUndefined();
    expect(email.sendNotification).toHaveBeenCalledWith(
      'host@example.test',
      'New visitor request',
      'A visitor is waiting.',
    );
  });

  it('keeps guard acknowledgement notifications actionable during HOD review', async () => {
    const notification = {
      id: 'notification-guard-ack',
      category: 'visit.extension.guard_ack',
      title: 'Extension sent for higher approval',
      message: 'Manually approve with the method or reject.',
      entityType: 'VisitTimeExtensionRequest',
      entityId: 'extension-1',
      readAt: new Date('2026-12-17T10:00:00.000Z'),
      createdAt: new Date('2026-12-17T09:00:00.000Z'),
    };
    const prisma = {
      notification: { findMany: vi.fn().mockResolvedValue([notification]) },
      visitTimeExtensionRequest: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'extension-1',
            visitId: 'visit-1',
            status: 'PENDING_APPROVAL',
            workflowStage: 'HOD_REVIEW',
            visit: { hostUserId: 'host-1' },
          },
        ]),
      },
    };
    const service = new VisitNotificationService(
      prisma as never,
      {} as never,
    );

    await expect(service.list('main-gate-guard-1', false)).resolves.toEqual([
      expect.objectContaining({
        actionable: true,
        workflowStage: 'HOD_REVIEW',
        visitId: 'visit-1',
      }),
    ]);
  });

  it('keeps read workflow notifications actionable until their extension is decided', async () => {
    const notification = {
      id: 'notification-1',
      category: 'visit.extension.host_confirmation',
      title: 'Higher approval confirmation required',
      message: 'Confirm or reject the extension.',
      entityType: 'VisitTimeExtensionRequest',
      entityId: 'extension-1',
      readAt: new Date('2026-12-17T10:00:00.000Z'),
      createdAt: new Date('2026-12-17T09:00:00.000Z'),
    };
    const prisma = {
      notification: { findMany: vi.fn().mockResolvedValue([notification]) },
      visitTimeExtensionRequest: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'extension-1',
              status: 'PENDING_APPROVAL',
              workflowStage: 'HOD_REVIEW',
              visit: { hostUserId: 'host-1' },
            },
          ])
          .mockResolvedValueOnce([
            {
              id: 'extension-1',
              status: 'APPROVED',
              workflowStage: 'COMPLETE',
              visit: { hostUserId: 'host-1' },
            },
          ]),
      },
    };
    const service = new VisitNotificationService(
      prisma as never,
      {} as never,
    );

    await expect(service.list('host-1', false)).resolves.toEqual([
      expect.objectContaining({ actionable: true }),
    ]);
    await expect(service.list('host-1', false)).resolves.toEqual([
      expect.objectContaining({ actionable: false }),
    ]);
  });

  it('tracks actionable state on department access notifications until decided', async () => {
    const notification = {
      id: 'notification-access-1',
      category: 'visit.access.requested',
      title: 'Visitor requested your department',
      message: 'Visitor asked for access.',
      entityType: 'VisitDepartmentAccess',
      entityId: 'access-1',
      readAt: new Date('2026-12-17T10:00:00.000Z'),
      createdAt: new Date('2026-12-17T09:00:00.000Z'),
    };
    const prisma = {
      notification: { findMany: vi.fn().mockResolvedValue([notification]) },
      visitDepartmentAccess: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'access-1',
              visitId: 'visit-2',
              status: 'PENDING_APPROVAL',
              hostUserId: 'host-2',
              approvedByUserId: null,
              requiresMainGateApproval: false,
              mainGateApprovedByUserId: null,
            },
          ])
          .mockResolvedValueOnce([
            {
              id: 'access-1',
              visitId: 'visit-2',
              status: 'APPROVED',
              hostUserId: 'host-2',
              approvedByUserId: 'host-2',
              requiresMainGateApproval: false,
              mainGateApprovedByUserId: null,
            },
          ]),
      },
    };
    const service = new VisitNotificationService(
      prisma as never,
      {} as never,
    );

    await expect(service.list('host-2', false)).resolves.toEqual([
      expect.objectContaining({ actionable: true, visitId: 'visit-2' }),
    ]);
    await expect(service.list('host-2', false)).resolves.toEqual([
      expect.objectContaining({ actionable: false }),
    ]);
  });

  it('keeps main-gate fallback department access approvals actionable', async () => {
    const notification = {
      id: 'notification-gate-review',
      category: 'visit.access.guard_review',
      title: 'Visitor department access decision needed',
      message: 'Record approval details before approving.',
      entityType: 'VisitDepartmentAccess',
      entityId: 'access-2',
      readAt: null,
      createdAt: new Date('2026-12-17T09:00:00.000Z'),
    };
    const prisma = {
      notification: { findMany: vi.fn().mockResolvedValue([notification]) },
      visitDepartmentAccess: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'access-2',
            status: 'PENDING_APPROVAL',
            hostUserId: 'host-2',
            approvedByUserId: null,
            requiresMainGateApproval: false,
            mainGateApprovedByUserId: null,
          },
        ]),
      },
    };
    const service = new VisitNotificationService(prisma as never, {} as never);

    await expect(service.list('main-gate-guard-1', false)).resolves.toEqual([
      expect.objectContaining({ actionable: true }),
    ]);
  });
});
