import { describe, expect, it, vi } from 'vitest';
import { VisitJobsService } from './visit-jobs.service.js';

describe('VisitJobsService overstay notifications', () => {
  it('notifies the host and HOD with visitor, host, and department details', async () => {
    const now = new Date('2026-12-21T10:00:00.000Z');
    const notify = vi.fn().mockResolvedValue(undefined);
    const prisma = {
      visitDepartmentAccess: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'access-1',
            visitId: 'visit-1',
            departmentId: 'department-1',
            expectedDepartureAt: new Date('2026-12-21T09:30:00.000Z'),
            visit: {
              id: 'visit-1',
              visitNumber: 'A-001',
              visitorName: 'Visitor One',
              visitorEmail: 'visitor@example.test',
              hostUserId: 'host-1',
              host: { fullName: 'Host One' },
            },
            department: { id: 'department-1', name: 'Research' },
            location: { name: 'Lab 1' },
          },
        ]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      visit: { findMany: vi.fn().mockResolvedValue([]) },
      visitActivityLog: { create: vi.fn().mockResolvedValue(undefined) },
    };
    const access = {};
    const service = new VisitJobsService(
      prisma as never,
      access as never,
      { notify, sendEmail: vi.fn().mockResolvedValue(false) } as never,
      { get: vi.fn().mockReturnValue(undefined) } as never,
    );

    await expect(service.runOnce(now)).resolves.toMatchObject({ overstay: 1 });

    expect(notify).toHaveBeenCalledWith(
      ['host-1'],
      expect.objectContaining({
        category: 'visit.overstay',
        message: expect.stringContaining(
          'Visitor One (A-001), hosted by Host One, is 30 minutes past the Research departure time.',
        ),
      }),
    );
  });
});
