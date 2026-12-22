import { describe, expect, it, vi } from 'vitest';
import {
  VisitsService,
  confirmedHostMet,
  departmentEntryDepartureTime,
  formatVisitNumber,
  visitDisplayStatus,
} from './visits.service.js';

const now = new Date('2026-12-14T10:00:00.000Z');

describe('formatVisitNumber', () => {
  it('formats sequential IDs and rolls over each thousand to the next letter', () => {
    expect(formatVisitNumber(1n)).toBe('A-001');
    expect(formatVisitNumber(999n)).toBe('A-999');
    expect(formatVisitNumber(1000n)).toBe('B-000');
    expect(formatVisitNumber(1001n)).toBe('B-001');
    expect(formatVisitNumber(26000n)).toBe('AA-000');
  });
});

describe('user gate attendance register', () => {
  it('limits results to the actor organization and applies date and search filters', async () => {
    const account = { organizationId: 'org-1' };
    const items = [
      {
        id: 'attendance-1',
        user: {
          id: 'staff-1',
          profilePhotoPath: 'user-photos/staff-1.jpg',
          fullName: 'Employee One',
        },
      },
    ];
    const findMany = vi.fn().mockResolvedValue(items);
    const count = vi.fn().mockResolvedValue(1);
    const transaction = vi.fn().mockResolvedValue([items, 1]);
    const prisma = {
      user: { findFirst: vi.fn().mockResolvedValue(account) },
      userGateVisit: { findMany, count },
      $transaction: transaction,
    };
    const service = new VisitsService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.userGateAttendance(
        { id: 'admin-1' } as never,
        {
          page: 2,
          limit: 20,
          search: 'Employee',
          attendanceDate: '2026-12-20',
        },
      ),
    ).resolves.toMatchObject({
      items: [
        {
          user: {
            id: 'staff-1',
            fullName: 'Employee One',
            profilePhotoUrl: '/admin/users/staff-1/attendance-photo',
          },
        },
      ],
      page: 2,
      limit: 20,
      total: 1,
      totalPages: 1,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: 'org-1',
          attendanceDate: new Date('2026-12-20T00:00:00.000Z'),
          user: {
            is: {
              OR: expect.arrayContaining([
                expect.objectContaining({
                  fullName: expect.objectContaining({ contains: 'Employee' }),
                }),
              ]),
            },
          },
        }),
        skip: 20,
        take: 20,
      }),
    );
    expect(transaction).toHaveBeenCalledWith([findMany.mock.results[0].value, count.mock.results[0].value]);
  });

  it('rejects invalid calendar dates rather than returning misleading results', async () => {
    const prisma = {
      user: { findFirst: vi.fn().mockResolvedValue({ organizationId: 'org-1' }) },
      userGateVisit: { findMany: vi.fn(), count: vi.fn() },
      $transaction: vi.fn(),
    };
    const service = new VisitsService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.userGateAttendance(
        { id: 'admin-1' } as never,
        {
          page: 1,
          limit: 10,
          search: '',
          attendanceDate: '2026-02-30',
        },
      ),
    ).rejects.toThrow('Attendance date must be a valid calendar date');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('user gate attendance checkout', () => {
  it('records an OUT event at the active gate and completes the attendance', async () => {
    const attendance = {
      id: 'attendance-1',
      attendanceDate: new Date('2026-12-20T00:00:00.000Z'),
      status: 'INSIDE',
      events: [{ locationId: 'entry-gate-1' }],
      user: { id: 'staff-1' },
    };
    const transaction = {
      userGateVisit: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      userGateEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma = {
      user: { findFirst: vi.fn().mockResolvedValue({ organizationId: 'org-1' }) },
      userGateVisit: { findFirst: vi.fn().mockResolvedValue(attendance) },
      $transaction: vi.fn(
        async (callback: (tx: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const access = {
      assertMainGateOperation: vi.fn().mockResolvedValue({
        gate: { id: 'exit-gate-1' },
        dutySessionId: 'duty-1',
      }),
    };
    const service = new VisitsService(
      prisma as never,
      access as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const actor = { id: 'guard-1' } as never;

    await expect(
      service.checkoutUserGateAttendance('attendance-1', actor),
    ).resolves.toMatchObject({
      id: 'attendance-1',
      status: 'COMPLETED',
    });
    expect(access.assertMainGateOperation).toHaveBeenCalledWith(
      actor,
      undefined,
      'entry-gate-1',
    );
    expect(transaction.userGateVisit.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'attendance-1', status: 'INSIDE' },
        data: expect.objectContaining({
          status: 'COMPLETED',
          checkedOutAt: expect.any(Date),
        }),
      }),
    );
    expect(transaction.userGateEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userGateVisitId: 'attendance-1',
          direction: 'OUT',
          locationId: 'exit-gate-1',
          guardUserId: 'guard-1',
          guardDutySessionId: 'duty-1',
        }),
      }),
    );
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'user.gate.out',
          entityId: 'attendance-1',
        }),
      }),
    );
  });

  it('rejects checkout for attendance that is no longer inside', async () => {
    const prisma = {
      user: { findFirst: vi.fn().mockResolvedValue({ organizationId: 'org-1' }) },
      userGateVisit: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'attendance-1',
          status: 'COMPLETED',
          events: [],
          user: { id: 'staff-1' },
        }),
      },
      $transaction: vi.fn(),
    };
    const access = { assertMainGateOperation: vi.fn() };
    const service = new VisitsService(
      prisma as never,
      access as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.checkoutUserGateAttendance('attendance-1', { id: 'guard-1' } as never),
    ).rejects.toThrow('This user has already checked out');
    expect(access.assertMainGateOperation).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('user ID card gate visits', () => {
  it('uses one timezone-local daily visit and records alternating IN/OUT scans', async () => {
    const user = {
      id: 'user-card-1',
      organizationId: 'org-1',
      fullName: 'Employee One',
      email: 'employee@example.com',
      phone: '9012345678',
      status: 'ACTIVE',
      deletedAt: null,
      profilePhotoPath: null,
      organization: { id: 'org-1', timezone: 'Asia/Kolkata' },
      employeeProfile: null,
      identityCard: null,
    };
    const card = { userId: user.id, cardNumber: 'AT-000001', user };
    const currentVisits = [
      null,
      { id: 'daily-visit-1', status: 'INSIDE' },
      { id: 'daily-visit-1', status: 'COMPLETED' },
    ];
    const transaction = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      userGateVisit: {
        findUnique: vi.fn().mockImplementation(() =>
          Promise.resolve(currentVisits.shift()),
        ),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'daily-visit-1' }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      userGateEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    const dailyVisit = {
      id: 'daily-visit-1',
      status: 'INSIDE',
      events: [],
    };
    const prisma = {
      userIdentityCard: { findUnique: vi.fn().mockResolvedValue(card) },
      $transaction: vi.fn(
        async (callback: (tx: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
      userGateVisit: {
        findUniqueOrThrow: vi.fn().mockResolvedValue(dailyVisit),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const access = {
      assertMainGateOperation: vi.fn().mockResolvedValue({
        gate: { id: 'main-gate-1', name: 'Main Gate' },
        dutySessionId: 'duty-1',
      }),
    };
    const service = new VisitsService(
      prisma as never,
      access as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const actor = {
      id: 'guard-1',
      email: 'guard@example.com',
      fullName: 'Gate Guard',
      permissions: ['visits.scan'],
    };

    const first = await service.scan(
      { token: 'ATITHI-USER:secret-card-token', locationId: 'main-gate-1' },
      actor,
    );
    const second = await service.scan(
      { token: 'ATITHI-USER:secret-card-token', locationId: 'main-gate-1' },
      actor,
    );
    const third = await service.scan(
      { token: 'ATITHI-USER:secret-card-token', locationId: 'main-gate-1' },
      actor,
    );

    expect(first).toMatchObject({
      recordType: 'USER_GATE_VISIT',
      direction: 'IN',
      visit: { id: 'daily-visit-1' },
    });
    expect(second).toMatchObject({
      recordType: 'USER_GATE_VISIT',
      direction: 'OUT',
      visit: { id: 'daily-visit-1' },
    });
    expect(third).toMatchObject({
      recordType: 'USER_GATE_VISIT',
      direction: 'IN',
      visit: { id: 'daily-visit-1' },
    });
    expect(transaction.userGateVisit.create).toHaveBeenCalledTimes(1);
    expect(transaction.$executeRaw).toHaveBeenCalledTimes(3);
    expect(transaction.userGateEvent.create.mock.calls.map(([call]) => call.data.direction))
      .toEqual(['IN', 'OUT', 'IN']);
    expect(transaction.userGateVisit.findUnique.mock.calls[0][0].where.userId_attendanceDate)
      .toEqual(expect.objectContaining({ userId: user.id }));
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(3);
  });

  it('rejects user card scans at a department gate', async () => {
    const prisma = {
      userIdentityCard: { findUnique: vi.fn() },
    };
    const access = {
      assertMainGateOperation: vi
        .fn()
        .mockRejectedValue(new Error('Main gate only')),
    };
    const service = new VisitsService(
      prisma as never,
      access as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.scan(
        { token: 'ATITHI-USER:secret-card-token', locationId: 'dept-gate-1' },
        {
          id: 'guard-1',
          email: 'guard@example.com',
          fullName: 'Gate Guard',
          permissions: ['visits.scan'],
        },
      ),
    ).rejects.toThrow('Main gate only');
    expect(prisma.userIdentityCard.findUnique).not.toHaveBeenCalled();
  });
});

describe('short visit restrictions', () => {
  const shortVisit = {
    id: 'visit-short',
    visitType: 'SHORT',
    status: 'CHECKED_IN',
    departmentAccesses: [],
    meetings: [],
  };
  const actor = {
    id: 'user-1',
    email: 'user@example.com',
    fullName: 'Gate Guard',
    permissions: ['visits.create'],
  };
  const createService = () => {
    const prisma = {
      visit: { findFirst: vi.fn().mockResolvedValue(shortVisit) },
    };
    const access = { visibilityWhere: vi.fn().mockResolvedValue({}) };
    return {
      prisma,
      service: new VisitsService(
        prisma as never,
        access as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ),
    };
  };

  it('rejects short-visit time extensions', async () => {
    const { service, prisma } = createService();

    await expect(
      service.requestExtension('visit-short', actor, {} as never),
    ).rejects.toThrow('Short visits cannot be extended');
    expect(prisma.visit.findFirst).toHaveBeenCalledTimes(1);
  });

  it('rejects granting short visits access to another department', async () => {
    const { service, prisma } = createService();

    await expect(
      service.grantDepartmentAccess('visit-short', actor, {} as never),
    ).rejects.toThrow(
      'Short visits cannot receive access to another department',
    );
    expect(prisma.visit.findFirst).toHaveBeenCalledTimes(1);
  });

  it('rejects creating a visitor access link for a short visit', async () => {
    const { service, prisma } = createService();

    await expect(
      service.createAccessLinkForVisit('visit-short', actor),
    ).rejects.toThrow(
      'Short visits cannot request access to another department',
    );
    expect(prisma.visit.findFirst).toHaveBeenCalledTimes(1);
  });

  it('creates a checked-in short visit with a 15-minute deadline and pass', async () => {
    const savedVisit = {
      id: 'visit-short',
      visitNumber: 'A-001',
      status: 'CHECKED_IN',
    };
    const transaction = {
      $queryRaw: vi.fn().mockResolvedValue([{ value: 1n }]),
      visit: {
        create: vi.fn().mockResolvedValue(savedVisit),
        findUniqueOrThrow: vi.fn().mockResolvedValue(savedVisit),
      },
      visitDepartmentAccess: { create: vi.fn() },
      visitActivityLog: { create: vi.fn() },
    };
    const prisma = {
      organization: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'org-1' }) },
      department: {
        findFirst: vi.fn().mockResolvedValue({ id: 'dept-1', name: 'IT' }),
      },
      user: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'host-1',
          fullName: 'Host One',
          email: 'host@example.com',
        }),
      },
      location: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce({ id: 'location-1', name: 'Office' })
          .mockResolvedValueOnce({ id: 'department-gate-1' }),
      },
      $transaction: vi.fn(
        async (callback: (tx: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
      auditLog: { create: vi.fn() },
    };
    const access = {
      assertMainGateOperation: vi.fn().mockResolvedValue({
        gate: { id: 'main-gate-1', name: 'Main Gate' },
        dutySessionId: 'duty-1',
      }),
    };
    const passes = { issue: vi.fn().mockResolvedValue({ id: 'pass-1' }) };
    const realtime = { publish: vi.fn() };
    const notifications = { notifyInBackground: vi.fn() };
    const service = new VisitsService(
      prisma as never,
      access as never,
      notifications as never,
      passes as never,
      realtime as never,
      {} as never,
    );

    await expect(
      service.createShortVisit(
        {
          visitorName: 'Visitor One',
          visitorPhone: '9012345678',
          deliveryFor: 'FACULTY_STAFF',
          hostUserId: 'host-1',
          departmentId: 'dept-1',
          destinationLocationId: 'location-1',
          shortVisitPurpose: 'DELIVERY',
          approvalMedium: 'PHONE_CALL',
          arrivalMode: 'WALKING',
        },
        actor,
      ),
    ).resolves.toEqual({
      id: 'visit-short',
      visitNumber: 'A-001',
      expectedDepartureAt: expect.any(String),
      passIssued: true,
    });

    const visitData = transaction.visit.create.mock.calls[0][0].data;
    expect(visitData.status).toBe('CHECKED_IN');
    expect(visitData.visitType).toBe('SHORT');
    expect(
      visitData.expectedDepartureAt.getTime() - visitData.checkedInAt.getTime(),
    ).toBe(15 * 60 * 1000);
    expect(passes.issue).toHaveBeenCalledWith('visit-short', actor.id);
  });
});

describe('short visit photo capture', () => {
  const actor = { id: 'guard-1' } as never;
  const photo = {
    buffer: Buffer.from('captured image'),
    mimetype: 'image/jpeg',
    size: 14,
  };

  const createService = (visit: object) => {
    const prisma = {
      visit: { findFirst: vi.fn().mockResolvedValue(visit) },
    };
    const access = { visibilityWhere: vi.fn().mockResolvedValue({}) };
    return {
      prisma,
      service: new VisitsService(
        prisma as never,
        access as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ),
    };
  };

  it('only accepts photo capture for a short visit', async () => {
    const { prisma, service } = createService({
      id: 'visit-1',
      visitType: 'ORDINARY',
      createdByUserId: actor.id,
    });

    await expect(
      service.updateVisitPhoto('visit-1', actor, photo, 'SHORT'),
    ).rejects.toThrow('This photo upload is only available for short visits');
    expect(prisma.visit.findFirst).toHaveBeenCalledOnce();
  });

  it('only lets the visit creator attach the short-visit photo', async () => {
    const { prisma, service } = createService({
      id: 'visit-1',
      visitType: 'SHORT',
      createdByUserId: 'another-user',
    });

    await expect(
      service.updateVisitPhoto('visit-1', actor, photo, 'SHORT'),
    ).rejects.toThrow('You can only capture a photo for a short visit you created');
    expect(prisma.visit.findFirst).toHaveBeenCalledOnce();
  });
});

describe('visit host and location options', () => {
  it('resolves department and location from assigned locations when the host profile lacks a department', async () => {
    const host = {
      id: 'host-1',
      fullName: 'Host One',
      email: 'host@example.com',
      phone: null,
      employeeProfile: {
        departmentId: null,
        department: null,
      },
      inchargeLocations: [
        {
          id: 'location-1',
          departmentId: 'dept-1',
          department: { id: 'dept-1', name: 'Accounts' },
        },
      ],
      roleAssignments: [
        {
          location: {
            id: 'location-1',
            departmentId: 'dept-1',
            department: { id: 'dept-1', name: 'Accounts' },
          },
        },
      ],
    };
    const prisma = {
      user: { findMany: vi.fn().mockResolvedValue([host]) },
    };
    const service = new VisitsService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.hostOptions({ search: '', limit: 15 }),
    ).resolves.toEqual([
      {
        id: host.id,
        fullName: host.fullName,
        email: host.email,
        phone: host.phone,
        employeeProfile: host.employeeProfile,
        departmentId: 'dept-1',
        departmentName: 'Accounts',
        defaultLocationId: 'location-1',
      },
    ]);
  });

  it('limits long-stay options to Hostel and Guest House location types', async () => {
    const prisma = {
      location: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const service = new VisitsService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await service.locations({ stayOnly: true, search: '' });

    expect(prisma.location.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          locationType: { code: { in: ['HOSTEL', 'GUEST_HOUSE'] } },
        }),
      }),
    );
  });
});

describe('pre-visit invitations', () => {
  const actor = {
    id: 'host-1',
    email: 'host@example.com',
    fullName: 'Host One',
    permissions: ['visits.previsit.create'],
  };

  const createService = (
    prisma: object,
    access: object,
    notifications: object,
    passes: object,
    realtime: object,
    config: object,
  ) =>
    new VisitsService(
      prisma as never,
      access as never,
      notifications as never,
      passes as never,
      realtime as never,
      config as never,
    );

  const createCheckInFixture = (
    expectedArrivalAt: Date,
    expectedDepartureAt: Date,
  ) => {
    const visit = {
      id: 'visit-1',
      status: 'APPROVED',
      visitNumber: 'A-042',
      visitorName: 'Visitor One',
      visitorEmail: 'visitor@example.com',
      hostUserId: actor.id,
      mainGateLocationId: 'gate-1',
      expectedArrivalAt,
      expectedDepartureAt: null,
      arrivalMode: null,
      arrivalModeNote: null,
      vehicleNumber: null,
      visitorPhotoPath: null,
      departmentAccesses: [],
      meetings: [],
      pass: null,
    };
    const checkedInVisit = {
      ...visit,
      status: 'CHECKED_IN',
      mainGateLocationId: 'gate-2',
      checkedInAt: new Date(),
      expectedDepartureAt,
    };
    const transaction = {
      visit: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValue(checkedInVisit),
      },
      visitActivityLog: { create: vi.fn() },
    };
    const prisma = {
      visit: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(visit)
          .mockResolvedValueOnce(checkedInVisit),
      },
      $transaction: vi.fn(
        async (callback: (tx: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
      visitAccessLink: { create: vi.fn() },
      auditLog: { create: vi.fn() },
    };
    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      assertMainGateOperation: vi.fn().mockResolvedValue({
        gate: { id: 'gate-2', name: 'North Gate' },
        dutySessionId: 'duty-2',
      }),
      dutyContext: vi.fn().mockResolvedValue({
        isGuard: true,
        categories: ['MAIN_GATE'],
        active: {
          locationId: 'gate-2',
          locationType: 'MAIN_GATE',
          sessionId: 'duty-2',
        },
      }),
    };
    const notifications = {
      sendEmail: vi.fn(),
      notify: vi.fn(),
    };
    const service = createService(
      prisma,
      access,
      notifications,
      { issue: vi.fn().mockResolvedValue({ token: 'pass-token' }) },
      {},
      { get: vi.fn().mockReturnValue('https://atithi.example') },
    );
    return { service, transaction, notifications, visit };
  };

  it('finds hosts with lowercase two-character name searches', async () => {
    const hosts = [
      {
        id: 'host-2',
        fullName: 'Kamal Singh',
        email: 'kamal@example.com',
        phone: null,
        employeeProfile: null,
      },
    ];
    const prisma = {
      user: {
        findFirst: vi.fn().mockResolvedValue({ organizationId: 'org-1' }),
        findMany: vi.fn().mockResolvedValue(hosts),
      },
    };
    const service = createService(
      prisma,
      { isGlobal: vi.fn().mockReturnValue(true) },
      {},
      {},
      {},
      {},
    );

    await expect(
      service.preVisitHosts(actor, { search: 'ka', limit: 50 }),
    ).resolves.toEqual(hosts);
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            {
              fullName: { contains: 'ka', mode: 'insensitive' },
            },
          ]),
        }),
      }),
    );
  });

  it('creates a long visit with stay-location department access included', async () => {
    const stayStartAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const stayEndAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
    const transaction = {
      $queryRaw: vi.fn().mockResolvedValue([{ value: 42n }]),
      visit: {
        create: vi.fn().mockResolvedValue({
          id: 'visit-1',
          visitNumber: 'A-042',
        }),
      },
      visitDepartmentAccess: { create: vi.fn() },
      visitActivityLog: { create: vi.fn() },
    };
    const prisma = {
      organization: {
        findFirstOrThrow: vi.fn().mockResolvedValue({ id: 'org-1' }),
      },
      user: {
        findFirst: vi.fn().mockResolvedValue({
          id: actor.id,
          organizationId: 'org-1',
          email: actor.email,
          employeeProfile: { departmentId: 'dept-1' },
        }),
      },
      department: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce({ id: 'dept-1', name: 'Research' })
          .mockResolvedValueOnce({ id: 'dept-2' }),
      },
      location: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce({
            id: 'office-1',
            departmentId: 'dept-1',
            name: 'Office',
          })
          .mockResolvedValueOnce({
            id: 'stay-1',
            departmentId: 'dept-2',
            name: 'Guest House',
          })
          .mockResolvedValueOnce({ id: 'dept-gate-2' })
          .mockResolvedValueOnce({ id: 'dept-gate-1' }),
      },
      $transaction: vi.fn(
        async (callback: (tx: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    };
    const access = {
      assertMainGateOperation: vi.fn().mockResolvedValue({
        gate: { id: 'gate-1', name: 'Main Gate' },
        dutySessionId: 'duty-1',
      }),
      dutyContext: vi.fn().mockResolvedValue({
        active: { sessionId: 'duty-1', locationId: 'gate-1' },
      }),
    };
    const notifications = {
      notifyInBackground: vi.fn(),
      sendEmailInBackground: vi.fn(),
    };
    const service = createService(
      prisma,
      access,
      notifications,
      {},
      { publish: vi.fn() },
      {},
    );

    await expect(
      service.create(
        {
          visitorName: 'Visitor One',
          visitorEmail: 'visitor@example.com',
          visitorPhone: '9012345678',
          hostUserId: actor.id,
          departmentId: 'dept-1',
          destinationLocationId: 'office-1',
          purpose: 'Long stay',
          visitType: 'LONG',
          stayStartAt: stayStartAt.toISOString(),
          stayEndAt: stayEndAt.toISOString(),
          stayLocationId: 'stay-1',
          arrivalMode: 'WALKING',
        },
        actor,
      ),
    ).resolves.toMatchObject({ id: 'visit-1', visitNumber: 'A-042' });

    expect(transaction.visit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          visitType: 'LONG',
          stayStartAt,
          stayEndAt,
          stayLocationId: 'stay-1',
          expectedDepartureAt: stayEndAt,
        }),
      }),
    );
    expect(prisma.location.findFirst).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          locationType: { code: { in: ['HOSTEL', 'GUEST_HOUSE'] } },
        }),
      }),
    );
    expect(transaction.visitDepartmentAccess.create).toHaveBeenCalledTimes(2);
    expect(transaction.visitDepartmentAccess.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          departmentId: 'dept-2',
          locationId: 'dept-gate-2',
          status: 'APPROVED',
          isOriginal: false,
          expectedDepartureAt: stayEndAt,
        }),
      }),
    );
  });

  it('creates an invitation without adding an unconfirmed visit to the register', async () => {
    const arrival = new Date(Date.now() + 60 * 60 * 1000);
    const prisma = {
      user: {
        findFirst: vi.fn().mockResolvedValue({
          id: actor.id,
          organizationId: 'org-1',
          fullName: actor.fullName,
          email: actor.email,
          employeeProfile: { departmentId: 'dept-1' },
        }),
        findFirstOrThrow: vi
          .fn()
          .mockResolvedValue({
            organizationId: 'org-1',
            organization: { timezone: 'Asia/Kolkata' },
          }),
      },
      department: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'dept-1',
          name: 'Research',
        }),
      },
      location: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([
            { id: 'office-1', name: 'Office', incharges: [] },
          ])
          .mockResolvedValueOnce([{ id: 'gate-1', name: 'Main Gate' }]),
      },
      preVisitInvitation: {
        create: vi.fn().mockResolvedValue({ id: 'invitation-1' }),
      },
    };
    const notifications = { sendEmailInBackground: vi.fn() };
    const access = {
      isGlobal: vi.fn().mockReturnValue(false),
      explicitDepartmentIds: vi.fn().mockReturnValue([]),
      assignedLocationIds: vi.fn().mockReturnValue([]),
    };
    const service = createService(
      prisma,
      access,
      notifications,
      {},
      {},
      { get: vi.fn().mockReturnValue('https://atithi.example') },
    );

    await expect(
      service.createPreVisit(
        {
          visitorName: 'Visitor One',
          visitorEmail: 'visitor@example.com',
          expectedArrivalAt: arrival.toISOString(),
        },
        actor,
      ),
    ).resolves.toMatchObject({ success: true });

    expect(prisma.preVisitInvitation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          hostUserId: actor.id,
          departmentId: 'dept-1',
          destinationLocationId: 'office-1',
          mainGateLocationId: 'gate-1',
          expectedArrivalAt: arrival,
          expiresAt: arrival,
          visitorEmail: 'visitor@example.com',
        }),
      }),
    );
    expect(notifications.sendEmailInBackground).toHaveBeenCalledWith(
      'visitor@example.com',
      'Confirm your scheduled visit',
      expect.stringContaining('https://atithi.example/pre-visit/'),
    );
  });

  it('lets a Super Admin select a host and resolves that host department and destination', async () => {
    const superAdmin = {
      ...actor,
      permissions: [],
      roles: ['SUPER_ADMIN'],
    };
    const prisma = {
      user: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce({ organizationId: 'org-1' })
          .mockResolvedValueOnce({
            id: 'host-2',
            organizationId: 'org-1',
            fullName: 'Host Two',
            email: 'host-two@example.com',
            employeeProfile: { departmentId: 'dept-2' },
          }),
      },
      department: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'dept-2',
          name: 'Facilities',
        }),
      },
      location: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'office-2',
              name: 'Server Room',
              incharges: [{ id: 'host-2' }],
            },
            { id: 'office-3', name: 'Store Room', incharges: [] },
          ])
          .mockResolvedValueOnce([{ id: 'gate-1' }]),
      },
      userRoleAssignment: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    };
    const service = createService(
      prisma,
      {
        isGlobal: vi.fn().mockReturnValue(true),
        assignedLocationIds: vi.fn().mockReturnValue([]),
      },
      {},
      {},
      {},
      {},
    );

    await expect(
      service.preVisitOptions(superAdmin, 'host-2'),
    ).resolves.toMatchObject({
      host: {
        id: 'host-2',
        fullName: 'Host Two',
        email: 'host-two@example.com',
      },
      department: { id: 'dept-2', name: 'Facilities' },
      destination: { id: 'office-2', name: 'Server Room' },
    });
  });

  it('returns the active pass when a confirmed invitation link is opened again', async () => {
    const prisma = {
      preVisitInvitation: {
        findUnique: vi.fn().mockResolvedValue({
          status: 'CONFIRMED',
          visit: {
            deletedAt: null,
            status: 'APPROVED',
            pass: { token: 'pass-token', revokedAt: null },
          },
        }),
      },
    };
    const service = createService(prisma, {}, {}, {}, {}, {});

    await expect(
      service.publicPreVisitInfo('invitation-token'),
    ).resolves.toEqual({
      status: 'CONFIRMED',
      passToken: 'pass-token',
    });
  });

  it('creates an approved visit and pass only after the visitor confirms', async () => {
    const expectedArrivalAt = new Date(Date.now() + 60 * 60 * 1000);
    const invitation = {
      id: 'invitation-1',
      organizationId: 'org-1',
      hostUserId: actor.id,
      departmentId: 'dept-1',
      mainGateLocationId: 'gate-1',
      destinationLocationId: 'office-1',
      visitorName: 'Visitor One',
      visitorEmail: 'visitor@example.com',
      expectedArrivalAt,
      expiresAt: expectedArrivalAt,
      status: 'PENDING_CONFIRMATION',
      host: { id: actor.id, fullName: actor.fullName },
      department: { id: 'dept-1', name: 'Research' },
      mainGateLocation: { id: 'gate-1', name: 'Main Gate' },
      destinationLocation: { id: 'office-1', name: 'Office' },
      organization: { timezone: 'Asia/Kolkata' },
    };
    const transaction = {
      preVisitInvitation: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn(),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ value: 42n }]),
      visit: {
        create: vi.fn().mockResolvedValue({
          id: 'visit-1',
          visitNumber: 'A-042',
        }),
      },
      location: {
        findFirst: vi.fn().mockResolvedValue({ id: 'department-gate-1' }),
      },
      visitDepartmentAccess: { create: vi.fn() },
      visitActivityLog: { create: vi.fn() },
    };
    const prisma = {
      preVisitInvitation: {
        findUnique: vi.fn().mockResolvedValue(invitation),
      },
      location: {
        findMany: vi.fn().mockResolvedValue([{ id: 'gate-1' }]),
      },
      $transaction: vi.fn(
        async (callback: (tx: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    };
    const notifications = {
      sendEmailInBackground: vi.fn(),
      notify: vi.fn(),
    };
    const passes = {
      issueInTransaction: vi.fn().mockResolvedValue({ token: 'pass-token' }),
    };
    const realtime = { publish: vi.fn() };
    const service = createService(
      prisma,
      { usersAssignedToLocation: vi.fn().mockResolvedValue(['guard-1']) },
      notifications,
      passes,
      realtime,
      { get: vi.fn().mockReturnValue('https://atithi.example') },
    );

    const result = await service.confirmPreVisit('invite-token', {
      visitorPhone: '9876543210',
      purpose: 'Research meeting',
    });

    expect(transaction.visit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'APPROVED',
          approvedByUserId: actor.id,
          arrivalMode: null,
          expectedArrivalAt,
          expectedDepartureAt: null,
          visitorPhone: '9876543210',
        }),
      }),
    );
    expect(transaction.preVisitInvitation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'PENDING_CONFIRMATION',
        }),
      }),
    );
    expect(passes.issueInTransaction).toHaveBeenCalledWith(
      transaction,
      'visit-1',
      null,
    );
    expect(notifications.sendEmailInBackground).toHaveBeenCalledWith(
      invitation.visitorEmail,
      'Your Atithi visitor pass',
      expect.stringContaining(
        'https://atithi.example/visitor-pass/pass-token',
      ),
    );
    expect(result).toMatchObject({
      success: true,
      visitNumber: 'A-042',
      passToken: 'pass-token',
      passUrl: 'https://atithi.example/visitor-pass/pass-token',
    });
  });

  it('accepts a confirmed pre-visit pass at any active main gate', async () => {
    const visit = {
      id: 'visit-1',
      status: 'APPROVED',
      expectedArrivalAt: new Date(Date.now() + 60 * 60 * 1000),
      expectedDepartureAt: null,
      departmentAccesses: [],
      meetings: [],
      pass: null,
      visitorPhotoPath: null,
    };
    const prisma = {
      visit: { findFirst: vi.fn().mockResolvedValue(visit) },
      visitActivityLog: { create: vi.fn() },
    };
    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      dutyContext: vi.fn().mockResolvedValue({
        isGuard: true,
        categories: ['MAIN_GATE'],
        active: {
          locationId: 'gate-2',
          locationType: 'MAIN_GATE',
          sessionId: 'duty-2',
        },
      }),
      gateLocations: vi.fn(
        async (_actor: unknown, kind: 'MAIN_GATE' | 'DEPARTMENT_GATE') =>
        kind === 'MAIN_GATE'
          ? [{ id: 'gate-2', name: 'North Gate' }]
          : [],
      ),
    };
    const service = createService(
      prisma,
      access,
      {},
      {
        findByTokenIncludingRevoked: vi
          .fn()
          .mockResolvedValue({ visitId: visit.id, revokedAt: null }),
      },
      {},
      {},
    );

    await expect(
      service.scan({ token: 'x'.repeat(32) }, actor),
    ).resolves.toMatchObject({ id: visit.id, status: 'APPROVED' });
    expect(prisma.visitActivityLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          locationId: 'gate-2',
          eventType: 'visit.scanned',
        }),
      }),
    );
  });

  it('records the guard-selected departure time and actual gate at pre-visit check-in', async () => {
    const expectedDepartureAt = new Date(Date.now() + 4 * 60 * 60 * 1000);
    const fixture = createCheckInFixture(
      new Date(Date.now() + 30 * 60 * 1000),
      expectedDepartureAt,
    );

    await fixture.service.checkIn(
      fixture.visit.id,
      actor,
      undefined,
      {
        proceedWithoutPhoto: true,
        arrivalMode: 'WALKING',
        expectedDepartureAt: expectedDepartureAt.toISOString(),
      },
    );

    expect(fixture.transaction.visit.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          expectedDepartureAt,
          mainGateLocationId: 'gate-2',
        }),
      }),
    );
    expect(fixture.notifications.notify).toHaveBeenCalledWith(
      [actor.id],
      expect.objectContaining({
        message: 'Visitor One checked in at North Gate.',
      }),
    );
  });

  it('records the approver and method when an early pre-visit check-in is allowed', async () => {
    const expectedArrivalAt = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const expectedDepartureAt = new Date(Date.now() + 4 * 60 * 60 * 1000);
    const fixture = createCheckInFixture(
      expectedArrivalAt,
      expectedDepartureAt,
    );

    await fixture.service.checkIn(
      fixture.visit.id,
      actor,
      undefined,
      {
        proceedWithoutPhoto: true,
        arrivalMode: 'WALKING',
        expectedDepartureAt: expectedDepartureAt.toISOString(),
        approvalContactName: 'Facilities Manager',
        approvalMedium: 'PHONE_CALL',
      },
    );

    expect(fixture.transaction.visitActivityLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          summary: expect.stringContaining(
            'Approved by Facilities Manager via phone call',
          ),
          metadata: expect.objectContaining({
            scheduledArrivalApproval: {
              expectedArrivalAt: expectedArrivalAt.toISOString(),
              approvalContactName: 'Facilities Manager',
              approvalMedium: 'PHONE_CALL',
              approvalNote: null,
            },
          }),
        }),
      }),
    );
  });

  it('prevents checking in a long visit before its stay start date', async () => {
    const visit = {
      id: 'visit-1',
      status: 'APPROVED',
      visitType: 'LONG',
      stayStartAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      expectedArrivalAt: null,
      expectedDepartureAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
      mainGateLocationId: 'gate-1',
    };
    const prisma = {
      visit: { findFirst: vi.fn().mockResolvedValue(visit) },
    };
    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      assertMainGateOperation: vi.fn().mockResolvedValue({
        gate: { id: 'gate-1', name: 'Main Gate' },
        dutySessionId: 'duty-1',
      }),
    };
    const service = createService(prisma, access, {}, {}, {}, {});

    await expect(
      service.checkIn(visit.id, actor, undefined, {
        proceedWithoutPhoto: true,
        arrivalMode: 'WALKING',
      }),
    ).rejects.toThrow('cannot be checked in before its stay start date');
  });

  it('prevents editing a long visit departure without changing its stay end date', async () => {
    const visit = { id: 'visit-1', visitType: 'LONG' };
    const prisma = {
    visit: { findFirst: vi.fn().mockResolvedValue(visit) },
    };
    const access = { visibilityWhere: vi.fn().mockResolvedValue({}) };
    const service = createService(prisma, access, {}, {}, {}, {});

    await expect(
    service.updateVisit('visit-1', actor, {
      expectedDepartureAt: new Date(
        Date.now() + 24 * 60 * 60 * 1000,
      ).toISOString(),
    }),
    ).rejects.toThrow('A long visit departure follows its stay end date');
  });

  it.each([
    ['early', 2],
    ['late', -2],
  ])(
    'requires guard approval for a %s check-in outside the one-hour window',
    async (_direction, offsetHours) => {
      const expectedArrivalAt = new Date(
        Date.now() + Number(offsetHours) * 60 * 60 * 1000,
      );
      const visit = {
        id: 'visit-1',
        status: 'APPROVED',
        mainGateLocationId: 'gate-1',
        expectedArrivalAt,
        expectedDepartureAt: null,
      };
      const prisma = {
        visit: { findFirst: vi.fn().mockResolvedValue(visit) },
      };
      const access = {
        visibilityWhere: vi.fn().mockResolvedValue({}),
        assertMainGateOperation: vi.fn().mockResolvedValue({
          gate: { id: 'gate-1', name: 'Main Gate' },
          dutySessionId: 'duty-1',
        }),
      };
      const service = createService(prisma, access, {}, {}, {}, {});
      const expectedDepartureAt = new Date(
        Date.now() + 4 * 60 * 60 * 1000,
      );

      await expect(
        service.checkIn(
          visit.id,
          actor,
          undefined,
          {
            proceedWithoutPhoto: true,
            arrivalMode: 'WALKING',
            expectedDepartureAt: expectedDepartureAt.toISOString(),
          },
        ),
      ).rejects.toThrow('outside its 1-hour arrival window');
    },
  );
});

describe('long visit re-entry', () => {
  const actor = {
    id: 'guard-1',
    fullName: 'Gate Guard',
    permissions: ['visits.checkout'],
  };

  it('keeps the visit approved and the pass active after a temporary main-gate checkout', async () => {
    const stayEndAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const visit = {
      id: 'visit-1',
      status: 'CHECKED_IN',
      visitType: 'LONG',
      stayEndAt,
      expectedDepartureAt: stayEndAt,
      hostUserId: 'host-1',
      mainGateLocationId: 'gate-1',
      visitorName: 'Visitor One',
      departmentAccesses: [{ status: 'EXITED' }],
      meetings: [],
      extensionRequests: [],
      pass: null,
      visitorPhotoPath: null,
    };
    const transaction = {
      visit: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      visitDepartmentAccess: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      visitActivityLog: { create: vi.fn() },
    };
    const prisma = {
      visit: { findFirst: vi.fn().mockResolvedValue(visit) },
      $transaction: vi.fn(
        async (callback: (tx: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
      auditLog: { create: vi.fn() },
    };
    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      assertMainGateOperation: vi.fn().mockResolvedValue({
        gate: { id: 'gate-2', name: 'North Gate' },
        dutySessionId: 'duty-1',
      }),
      dutyContext: vi.fn().mockResolvedValue({
        isGuard: false,
        categories: [],
        active: null,
      }),
    };
    const passes = { revoke: vi.fn() };
    const notifications = { notify: vi.fn() };
    const service = new VisitsService(
      prisma as never,
      access as never,
      notifications as never,
      passes as never,
      {} as never,
      {} as never,
    );

    await service.checkout('visit-1', actor as never, {} as never);

    expect(transaction.visit.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'APPROVED' }),
      }),
    );
    expect(transaction.visitDepartmentAccess.updateMany).toHaveBeenCalledWith({
      where: { visitId: 'visit-1', status: 'EXITED' },
      data: { allowReentry: true },
    });
    expect(passes.revoke).not.toHaveBeenCalled();
    expect(notifications.notify).toHaveBeenCalledWith(
      ['host-1'],
      expect.objectContaining({ category: 'visit.checked_out' }),
    );
  });

  it('checks a long visitor back in on the existing visit without clearing the active pass', async () => {
    const stayEndAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const visit = {
      id: 'visit-1',
      status: 'APPROVED',
      visitType: 'LONG',
      stayStartAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      stayEndAt,
      expectedArrivalAt: null,
      expectedDepartureAt: stayEndAt,
      checkedOutAt: new Date(Date.now() - 60 * 60 * 1000),
      checkedOutByUserId: 'guard-1',
      exitGateLocationId: 'gate-1',
      overrideReason: null,
      visitNumber: 'A-042',
      visitorName: 'Visitor One',
      visitorEmail: 'visitor@example.com',
      hostUserId: 'host-1',
      mainGateLocationId: 'gate-1',
      arrivalMode: 'WALKING',
      arrivalModeNote: null,
      vehicleNumber: null,
      visitorPhotoPath: null,
      departmentAccesses: [],
      meetings: [],
      pass: null,
    };
    const checkedInVisit = {
      ...visit,
      status: 'CHECKED_IN',
      checkedInAt: new Date(),
      checkedInByUserId: actor.id,
      checkedOutAt: null,
      checkedOutByUserId: null,
      exitGateLocationId: null,
      mainGateLocationId: 'gate-2',
    };
    const transaction = {
      visit: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValue(checkedInVisit),
      },
      visitActivityLog: { create: vi.fn() },
    };
    const prisma = {
      visit: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(visit)
          .mockResolvedValueOnce(checkedInVisit),
      },
      $transaction: vi.fn(
        async (callback: (tx: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
      visitAccessLink: { create: vi.fn() },
      auditLog: { create: vi.fn() },
    };
    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      assertMainGateOperation: vi.fn().mockResolvedValue({
        gate: { id: 'gate-2', name: 'North Gate' },
        dutySessionId: 'duty-1',
      }),
      dutyContext: vi.fn().mockResolvedValue({
        isGuard: false,
        categories: [],
        active: null,
      }),
    };
    const passes = {
      issue: vi.fn().mockResolvedValue({ token: 'same-long-visit-pass' }),
      revoke: vi.fn(),
    };
    const notifications = { sendEmail: vi.fn(), notify: vi.fn() };
    const service = new VisitsService(
      prisma as never,
      access as never,
      notifications as never,
      passes as never,
      {} as never,
      { get: vi.fn().mockReturnValue('https://atithi.example') } as never,
    );

    await service.checkIn('visit-1', actor as never, undefined, {
      proceedWithoutPhoto: true,
      arrivalMode: 'WALKING',
    });

    expect(transaction.visit.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'visit-1', status: 'APPROVED' },
        data: expect.objectContaining({
          status: 'CHECKED_IN',
          checkedOutAt: null,
          checkedOutByUserId: null,
          exitGateLocationId: null,
        }),
      }),
    );
    expect(passes.issue).toHaveBeenCalledWith('visit-1', actor.id);
    expect(passes.revoke).not.toHaveBeenCalled();
  });

  it('accepts the active long-visit pass at a main gate during the stay period', async () => {
    const stayStartAt = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const stayEndAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const visit = {
      id: 'visit-1',
      status: 'APPROVED',
      visitType: 'LONG',
      stayStartAt,
      stayEndAt,
      expectedDepartureAt: stayEndAt,
      expectedArrivalAt: null,
      mainGateLocationId: 'gate-1',
      visitorName: 'Visitor One',
      departmentAccesses: [],
      meetings: [],
      pass: null,
      visitorPhotoPath: null,
    };
    const prisma = {
      visit: { findFirst: vi.fn().mockResolvedValue(visit) },
      visitActivityLog: { create: vi.fn() },
    };
    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      dutyContext: vi.fn().mockResolvedValue({
        isGuard: true,
        active: {
          locationId: 'gate-1',
          locationType: 'MAIN_GATE',
          sessionId: 'duty-1',
        },
      }),
      gateLocations: vi.fn(async (_user: unknown, kind: string) =>
        kind === 'MAIN_GATE' ? [{ id: 'gate-1' }] : [],
      ),
    };
    const passes = {
      findByTokenIncludingRevoked: vi
        .fn()
        .mockResolvedValue({ visitId: 'visit-1', revokedAt: null }),
    };
    const service = new VisitsService(
      prisma as never,
      access as never,
      {} as never,
      passes as never,
      {} as never,
      {} as never,
    );

    await service.scan({ token: 'long-stay-pass' } as never, actor as never);

    expect(prisma.visitActivityLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          visitId: 'visit-1',
          locationId: 'gate-1',
        }),
      }),
    );
  });

  it('returns visitor details with a department access denial for a valid pass scan', async () => {
    const visit = {
      id: 'visit-1',
      organizationId: 'org-1',
      status: 'CHECKED_IN',
      visitType: 'ORDINARY',
      checkedInAt: new Date(),
      visitorName: 'Visitor One',
      visitorEmail: 'visitor@example.com',
      visitorPhone: '9876543210',
      visitorPhotoPath: null,
      department: { id: 'dept-1', code: 'AA', name: 'Academic Affairs' },
      destinationLocation: { id: 'office-1', code: 'KO', name: 'Kamal Office' },
      mainGateLocationId: 'main-gate',
      departmentAccesses: [],
      meetings: [],
      extensionRequests: [],
      pass: { revokedAt: null },
    };
    const prisma = {
      visit: { findFirst: vi.fn().mockResolvedValue(visit) },
      location: {
        findFirst: vi.fn().mockResolvedValue({ organizationId: 'org-1' }),
      },
      auditLog: { create: vi.fn() },
      visitActivityLog: { create: vi.fn() },
    };
    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      dutyContext: vi.fn().mockResolvedValue({
        isGuard: true,
        active: {
          locationId: 'dept-gate',
          locationType: 'DEPARTMENT_GATE',
          departmentId: 'dept-1',
          sessionId: 'duty-1',
        },
      }),
      gateLocations: vi.fn(async (_user: unknown, kind: string) =>
        kind === 'DEPARTMENT_GATE'
          ? [{ id: 'dept-gate', departmentId: 'dept-1' }]
          : [],
      ),
    };
    const passes = {
      findByTokenIncludingRevoked: vi
        .fn()
        .mockResolvedValue({
          visitId: 'visit-1',
          revokedAt: null,
          visit: { organizationId: 'org-1' },
        }),
    };
    const service = new VisitsService(
      prisma as never,
      access as never,
      {} as never,
      passes as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.scan({ token: 'visitor-pass' } as never, actor as never),
    ).resolves.toMatchObject({
      id: 'visit-1',
      visitorName: 'Visitor One',
      visitorEmail: 'visitor@example.com',
      visitorPhone: '9876543210',
      departmentScan: {
        allowed: false,
        denialReason: expect.stringContaining('does not have approved access'),
      },
    });
    expect(prisma.auditLog.create).toHaveBeenCalled();
    expect(prisma.visitActivityLog.create).not.toHaveBeenCalled();
  });

  it('reactivates a revoked long-visit pass when scanned at a main gate during its stay', async () => {
    const visit = {
      id: 'visit-1',
      status: 'APPROVED',
      visitType: 'LONG',
      stayStartAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      stayEndAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      expectedDepartureAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      expectedArrivalAt: null,
      mainGateLocationId: 'gate-1',
      visitorName: 'Visitor One',
      departmentAccesses: [],
      meetings: [],
      pass: null,
      visitorPhotoPath: null,
    };
    const prisma = {
      visit: { findFirst: vi.fn().mockResolvedValue(visit) },
      visitActivityLog: { create: vi.fn() },
    };
    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      dutyContext: vi.fn().mockResolvedValue({
        isGuard: true,
        active: {
          locationId: 'gate-1',
          locationType: 'MAIN_GATE',
          sessionId: 'duty-1',
        },
      }),
      gateLocations: vi.fn(async (_user: unknown, kind: string) =>
        kind === 'MAIN_GATE' ? [{ id: 'gate-1' }] : [],
      ),
    };
    const passes = {
      findByTokenIncludingRevoked: vi
        .fn()
        .mockResolvedValue({ visitId: 'visit-1', revokedAt: new Date() }),
      issue: vi.fn().mockResolvedValue({ token: 'same-long-visit-pass' }),
    };
    const service = new VisitsService(
      prisma as never,
      access as never,
      {} as never,
      passes as never,
      {} as never,
      {} as never,
    );

    await service.scan({ token: 'same-long-visit-pass' } as never, actor as never);

    expect(passes.issue).toHaveBeenCalledWith('visit-1', actor.id);
    expect(prisma.visitActivityLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          visitId: 'visit-1',
          locationId: 'gate-1',
        }),
      }),
    );
  });

  it('allows a new department-entry record for the same long visit', async () => {
    const departureAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const visit = {
      id: 'visit-1',
      status: 'CHECKED_IN',
      visitType: 'LONG',
      stayEndAt: departureAt,
      expectedDepartureAt: departureAt,
      hostUserId: 'host-1',
      mainGateLocationId: 'gate-1',
      visitorName: 'Visitor One',
      departmentAccesses: [],
      meetings: [],
      pass: null,
      visitorPhotoPath: null,
    };
    const exitedAccess = {
      id: 'access-1',
      visitId: 'visit-1',
      departmentId: 'dept-1',
      locationId: 'office-1',
      hostUserId: 'host-1',
      status: 'EXITED',
      allowReentry: true,
      returnToOriginal: false,
      purpose: 'Long stay',
      expectedDepartureAt: departureAt,
      visit,
      department: { id: 'dept-1', name: 'Accounts' },
    };
    const transaction = {
      visitDepartmentAccess: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockResolvedValue({ id: 'access-2' }),
      },
      visitActivityLog: { create: vi.fn() },
    };
    const prisma = {
      visitDepartmentAccess: {
        findUnique: vi.fn().mockResolvedValue(exitedAccess),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      visit: { findFirst: vi.fn().mockResolvedValue(visit) },
      $transaction: vi.fn(
        async (callback: (tx: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
      auditLog: { create: vi.fn() },
    };
    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      assertDepartmentOperation: vi.fn().mockResolvedValue({
        locationId: 'dept-gate-1',
        dutySessionId: 'duty-1',
      }),
      dutyContext: vi.fn().mockResolvedValue({
        isGuard: false,
        categories: [],
        active: null,
      }),
    };
    const service = new VisitsService(
      prisma as never,
      access as never,
      { notify: vi.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await service.departmentEntry('access-1', actor as never, {
      locationId: 'dept-gate-1',
    });

    expect(transaction.visitDepartmentAccess.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        visitId: 'visit-1',
        departmentId: 'dept-1',
        status: 'APPROVED',
      }),
    });
    expect(transaction.visitActivityLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          visitId: 'visit-1',
          metadata: expect.objectContaining({
            departmentAccessId: 'access-2',
            reentryPermissionUsed: true,
          }),
        }),
      }),
    );
  });

  it('automatically allows department re-entry while a long stay is active', async () => {
    const stayEndAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const visit = {
      id: 'visit-1',
      status: 'CHECKED_IN',
      visitType: 'LONG',
      stayEndAt,
      expectedDepartureAt: stayEndAt,
      hostUserId: 'host-1',
      visitorName: 'Visitor One',
      departmentAccesses: [],
      meetings: [],
      pass: null,
      visitorPhotoPath: null,
    };
    const insideAccess = {
      id: 'access-1',
      visitId: 'visit-1',
      departmentId: 'dept-1',
      locationId: 'office-1',
      status: 'INSIDE',
      visit,
      department: { name: 'Accounts' },
      returnToOriginal: false,
      isOriginal: true,
    };
    const transaction = {
      visitDepartmentAccess: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      visitMeeting: { updateMany: vi.fn() },
      visitActivityLog: { create: vi.fn() },
    };
    const prisma = {
      visitDepartmentAccess: {
        findUnique: vi.fn().mockResolvedValue(insideAccess),
      },
      visitMeeting: { findFirst: vi.fn().mockResolvedValue(null) },
      visit: { findFirst: vi.fn().mockResolvedValue(visit) },
      $transaction: vi.fn(
        async (callback: (tx: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
      auditLog: { create: vi.fn() },
    };
    const access = {
      visibilityWhere: vi.fn().mockResolvedValue({}),
      assertDepartmentOperation: vi.fn().mockResolvedValue({
        locationId: 'dept-gate-1',
        dutySessionId: 'duty-1',
      }),
      dutyContext: vi.fn().mockResolvedValue({
        isGuard: false,
        categories: [],
        active: null,
      }),
    };
    const service = new VisitsService(
      prisma as never,
      access as never,
      { notify: vi.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await service.departmentExit('access-1', actor as never, {
      locationId: 'dept-gate-1',
      hostMet: true,
      allowReentry: false,
    });

    expect(transaction.visitDepartmentAccess.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'EXITED',
          allowReentry: true,
        }),
      }),
    );
  });
});

const base = {
  status: 'CHECKED_IN',
  expectedDepartureAt: new Date('2026-12-14T12:00:00.000Z'),
  departmentAccesses: [] as Array<{
    status: string;
    expectedDepartureAt: Date | null;
    departmentId?: string;
  }>,
  meetings: [] as Array<{ status: string }>,
};

describe('visitDisplayStatus', () => {
  it('keeps the stored status before check-in', () => {
    expect(
      visitDisplayStatus({ ...base, status: 'PENDING_APPROVAL' }, now),
    ).toBe('PENDING_APPROVAL');
    expect(visitDisplayStatus({ ...base, status: 'REJECTED' }, now)).toBe(
      'REJECTED',
    );
    expect(visitDisplayStatus({ ...base, status: 'COMPLETED' }, now)).toBe(
      'COMPLETED',
    );
  });

  it('keeps a long visit active through its stay end date and marks it overstay afterward', () => {
    const stayEndAt = new Date('2026-12-20T23:59:59.999Z');
    const longVisit = {
      ...base,
      status: 'APPROVED',
      visitType: 'LONG',
      stayEndAt,
    };

    expect(visitDisplayStatus(longVisit, new Date('2026-12-20T12:00:00Z'))).toBe(
      'APPROVED',
    );
    expect(visitDisplayStatus(longVisit, new Date('2026-12-21T00:00:00Z'))).toBe(
      'OVERSTAY',
    );
    expect(
      visitDisplayStatus(
        {
          ...longVisit,
          status: 'CHECKED_IN',
          expectedDepartureAt: new Date('2026-12-19T00:00:00Z'),
        },
        new Date('2026-12-20T12:00:00Z'),
      ),
    ).toBe('CHECKED_IN');
  });

  describe('department gate checkout and entry timing', () => {
    it('uses the existing expected departure when the department guard omits one', () => {
      const savedDeparture = new Date('2026-12-14T11:00:00.000Z');
      const mainGateDeparture = new Date('2026-12-14T12:00:00.000Z');

      expect(
        departmentEntryDepartureTime(
          undefined,
          savedDeparture,
          mainGateDeparture,
        ),
      ).toBe(savedDeparture);
      expect(
        departmentEntryDepartureTime(
          undefined,
          null,
          mainGateDeparture,
        ),
      ).toBe(mainGateDeparture);
    });

    it('requires the guard to record whether the host was met only when no meeting exists', () => {
      expect(confirmedHostMet(true, false)).toBe(true);
      expect(confirmedHostMet(false, false)).toBe(false);
      expect(() => confirmedHostMet(false)).toThrow(
        'Confirm whether the visitor met with the host before checkout',
      );
    });
  });

  describe('visit extension workflow', () => {
    const createService = (
      prisma: object,
      access: object,
      notifications: object,
      realtime: object,
    ) =>
      new VisitsService(
        prisma as never,
        access as never,
        notifications as never,
        {} as never,
        realtime as never,
        {} as never,
      );

    it('applies a host extension immediately and records it as approved', async () => {
      const currentDepartureAt = new Date(Date.now() + 60 * 60 * 1000);
      const requestedDepartureAt = new Date(
        currentDepartureAt.getTime() + 10 * 60 * 1000,
      );
      const createdExtension = { id: 'extension-1' };
      const transaction = {
        visitTimeExtensionRequest: {
          create: vi.fn().mockResolvedValue(createdExtension),
        },
        visitDepartmentAccess: { update: vi.fn() },
        visit: { update: vi.fn() },
        visitActivityLog: { create: vi.fn() },
      };
      const prisma = {
        $transaction: vi.fn(
          async (callback: (tx: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
        visit: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'visit-1',
            status: 'CHECKED_IN',
            hostUserId: 'host-1',
            expectedDepartureAt: currentDepartureAt,
            mainGateLocationId: 'main-gate',
            visitorName: 'Test Visitor',
            host: { fullName: 'Host' },
            departmentAccesses: [
              {
                id: 'access-1',
                status: 'INSIDE',
                departmentId: 'department-1',
                locationId: 'location-1',
                expectedDepartureAt: currentDepartureAt,
              },
            ],
          }),
        },
        visitTimeExtensionRequest: { findFirst: vi.fn().mockResolvedValue(null) },
        location: {
          findUnique: vi.fn().mockResolvedValue({ departmentId: 'department-1' }),
        },
        userRoleAssignment: { findMany: vi.fn().mockResolvedValue([]) },
      };
      const notifications = { notify: vi.fn() };
      const access = {
        visibilityWhere: vi.fn().mockResolvedValue({}),
        dutyContext: vi.fn().mockResolvedValue({ isGuard: false, active: null }),
        isGlobal: vi.fn().mockReturnValue(false),
        departmentGateApproverIds: vi.fn().mockResolvedValue(['guard-1']),
        mainGateApproverIds: vi.fn().mockResolvedValue(['main-guard']),
      };
      const realtime = { publish: vi.fn() };
      const service = createService(prisma, access, notifications, realtime);

      await service.requestExtension(
        'visit-1',
        { id: 'host-1' } as never,
        {
          departmentAccessId: 'access-1',
          requestedDepartureAt: requestedDepartureAt.toISOString(),
          reason: 'Meeting is running late',
        },
      );

      expect(transaction.visitTimeExtensionRequest.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'APPROVED',
            workflowStage: 'HOST_REVIEW',
          }),
        }),
      );
      expect(transaction.visitDepartmentAccess.update).toHaveBeenCalledWith({
        where: { id: 'access-1' },
        data: {
          expectedDepartureAt: requestedDepartureAt,
          overstayFlaggedAt: null,
        },
      });
      expect(notifications.notify).toHaveBeenCalledWith(
        ['guard-1', 'main-guard'],
        expect.objectContaining({ category: 'visit.extension.guard_review' }),
      );
    });

    it('lets an on-duty guard add time to the active extension instead of blocking or duplicating it', async () => {
      const currentDepartureAt = new Date(Date.now() + 60 * 60 * 1000);
      const requestedDepartureAt = new Date(
        currentDepartureAt.getTime() + 15 * 60 * 1000,
      );
      const activeExtension = {
        id: 'extension-1',
        status: 'APPROVED',
        workflowStage: 'HOST_REVIEW',
        requestedDepartureAt: currentDepartureAt,
      };
      const transaction = {
        visitTimeExtensionRequest: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          create: vi.fn(),
        },
        visitDepartmentAccess: { update: vi.fn() },
        visit: { update: vi.fn() },
        visitActivityLog: { create: vi.fn() },
      };
      const prisma = {
        $transaction: vi.fn(
          async (callback: (tx: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
        visit: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'visit-1',
            status: 'CHECKED_IN',
            hostUserId: 'host-1',
            expectedDepartureAt: currentDepartureAt,
            mainGateLocationId: 'main-gate',
            visitorName: 'Test Visitor',
            host: { fullName: 'Host' },
            departmentAccesses: [
              {
                id: 'access-1',
                status: 'INSIDE',
                departmentId: 'department-1',
                locationId: 'location-1',
                expectedDepartureAt: currentDepartureAt,
              },
            ],
          }),
        },
        visitTimeExtensionRequest: {
          findFirst: vi.fn((args: { where: { workflowStage?: string } }) =>
            Promise.resolve(
              args.where.workflowStage === 'HOD_REVIEW' ? null : activeExtension,
            ),
          ),
        },
        location: {
          findUnique: vi.fn().mockResolvedValue({ departmentId: 'department-1' }),
        },
        userRoleAssignment: { findMany: vi.fn().mockResolvedValue([]) },
      };
      const notifications = { notify: vi.fn() };
      const access = {
        visibilityWhere: vi.fn().mockResolvedValue({}),
        dutyContext: vi.fn().mockResolvedValue({
          isGuard: true,
          active: {
            locationType: 'DEPARTMENT_GATE',
            locationId: 'location-1',
          },
        }),
        isGlobal: vi.fn().mockReturnValue(false),
        assertDepartmentOperation: vi.fn(),
        departmentGateApproverIds: vi.fn().mockResolvedValue(['guard-1']),
        mainGateApproverIds: vi.fn().mockResolvedValue(['main-guard']),
      };
      const realtime = { publish: vi.fn() };
      const service = createService(prisma, access, notifications, realtime);

      await service.requestExtension(
        'visit-1',
        { id: 'guard-1' } as never,
        {
          departmentAccessId: 'access-1',
          requestedDepartureAt: requestedDepartureAt.toISOString(),
          reason: 'Meeting is running late again',
        },
      );

      expect(
        transaction.visitTimeExtensionRequest.updateMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { requestedDepartureAt },
        }),
      );
      expect(transaction.visitTimeExtensionRequest.create).not.toHaveBeenCalled();
      expect(transaction.visitDepartmentAccess.update).toHaveBeenCalledWith({
        where: { id: 'access-1' },
        data: {
          expectedDepartureAt: requestedDepartureAt,
          overstayFlaggedAt: null,
        },
      });
      expect(notifications.notify).toHaveBeenCalledWith(
        ['guard-1', 'main-guard'],
        expect.objectContaining({ category: 'visit.extension.guard_review' }),
      );
      expect(access.assertDepartmentOperation).toHaveBeenCalledWith(
        { id: 'guard-1' },
        'department-1',
        'location-1',
      );
    });

    it('notifies the escalating main-gate guard to manually approve or reject', async () => {
      const currentDepartureAt = new Date('2026-12-14T12:00:00.000Z');
      const currentMainGateDepartureAt = new Date('2026-12-14T13:00:00.000Z');
      const extension = {
        id: 'extension-1',
        visitId: 'visit-1',
        departmentAccessId: 'access-1',
        requestedByUserId: 'host-1',
        currentDepartureAt,
        currentMainGateDepartureAt,
        requestedDepartureAt: new Date('2026-12-14T12:30:00.000Z'),
        status: 'APPROVED',
        workflowStage: 'HOST_REVIEW',
        visit: {
          hostUserId: 'host-1',
          departmentId: 'department-1',
          mainGateLocationId: 'main-gate',
          expectedDepartureAt: currentMainGateDepartureAt,
          visitorName: 'Test Visitor',
        },
        departmentAccess: {
          id: 'access-1',
          departmentId: 'department-1',
          locationId: 'location-1',
        },
      };
      const transaction = {
        visitTimeExtensionRequest: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        visitDepartmentAccess: { update: vi.fn() },
        visit: { update: vi.fn() },
        visitActivityLog: { create: vi.fn() },
      };
      const prisma = {
        $transaction: vi.fn(
          async (callback: (tx: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
        visitTimeExtensionRequest: {
          findUnique: vi.fn().mockResolvedValue(extension),
        },
        location: {
          findUnique: vi.fn().mockResolvedValue({ departmentId: 'department-1' }),
        },
        userRoleAssignment: { findMany: vi.fn().mockResolvedValue([]) },
      };
      const access = {
        dutyContext: vi.fn().mockResolvedValue({
          isGuard: true,
          active: {
            locationType: 'MAIN_GATE',
            locationId: 'main-gate',
          },
        }),
        assertDepartmentOperation: vi.fn(),
        assertMainGateOperation: vi.fn(),
        departmentApproverIds: vi.fn().mockResolvedValue(['hod-1']),
        departmentGateApproverIds: vi.fn().mockResolvedValue(['guard-1']),
        mainGateApproverIds: vi.fn().mockResolvedValue([]),
      };
      const notifications = {
        markExtensionNotificationRead: vi.fn(),
        notify: vi.fn(),
      };
      const realtime = { publish: vi.fn() };
      const service = createService(prisma, access, notifications, realtime);

      await service.guardExtensionDecision(
        'extension-1',
        { id: 'main-guard' } as never,
        { decision: 'ESCALATE' },
      );

      expect(transaction.visitTimeExtensionRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'extension-1',
            status: 'APPROVED',
            workflowStage: 'HOST_REVIEW',
          },
          data: {
            status: 'PENDING_APPROVAL',
            workflowStage: 'HOD_REVIEW',
          },
        }),
      );
      expect(transaction.visitDepartmentAccess.update).toHaveBeenCalledWith({
        where: { id: 'access-1' },
        data: {
          expectedDepartureAt: currentDepartureAt,
          overstayFlaggedAt: null,
        },
      });
      expect(notifications.notify).toHaveBeenCalledWith(
        ['host-1'],
        expect.objectContaining({
          category: 'visit.extension.host_confirmation',
        }),
      );
      expect(notifications.notify).toHaveBeenCalledWith(
        ['hod-1'],
        expect.objectContaining({ category: 'visit.extension.hod_alert' }),
      );
      expect(notifications.notify).toHaveBeenCalledWith(
        ['guard-1', 'main-guard'],
        expect.objectContaining({ category: 'visit.extension.guard_ack' }),
      );
    });

    it('applies the extension immediately when the HOD approves it', async () => {
      const currentDepartureAt = new Date('2026-12-14T12:00:00.000Z');
      const currentMainGateDepartureAt = new Date('2026-12-14T13:00:00.000Z');
      const requestedDepartureAt = new Date('2026-12-14T13:30:00.000Z');
      const extension = {
        id: 'extension-1',
        visitId: 'visit-1',
        departmentAccessId: 'access-1',
        requestedByUserId: 'host-1',
        currentDepartureAt,
        currentMainGateDepartureAt,
        requestedDepartureAt,
        status: 'PENDING_APPROVAL',
        workflowStage: 'HOD_REVIEW',
        requiresMainGateApproval: false,
        visit: {
          hostUserId: 'host-1',
          departmentId: 'department-1',
          mainGateLocationId: 'main-gate',
          expectedDepartureAt: currentMainGateDepartureAt,
          visitorName: 'Test Visitor',
        },
        departmentAccess: {
          id: 'access-1',
          departmentId: 'department-1',
          locationId: 'location-1',
        },
      };
      const transaction = {
        visitTimeExtensionRequest: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        visitDepartmentAccess: { update: vi.fn() },
        visit: { update: vi.fn() },
        visitActivityLog: { create: vi.fn() },
      };
      const prisma = {
        $transaction: vi.fn(
          async (callback: (tx: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
        visitTimeExtensionRequest: {
          findUnique: vi.fn().mockResolvedValue(extension),
          findUniqueOrThrow: vi.fn().mockResolvedValue(extension),
        },
        location: {
          findUnique: vi.fn().mockResolvedValue({ departmentId: 'department-1' }),
        },
        userRoleAssignment: { findMany: vi.fn().mockResolvedValue([]) },
        auditLog: { create: vi.fn() },
      };
      const access = {
        isGlobal: vi.fn().mockReturnValue(false),
        departmentIdsFor: vi.fn().mockResolvedValue(['department-1']),
        departmentApproverIds: vi.fn().mockResolvedValue(['hod-1']),
        departmentGateApproverIds: vi.fn().mockResolvedValue(['guard-1']),
        mainGateApproverIds: vi.fn().mockResolvedValue(['main-guard']),
      };
      const notifications = {
        markExtensionNotificationRead: vi.fn(),
        notify: vi.fn(),
      };
      const realtime = { publish: vi.fn() };
      const service = createService(prisma, access, notifications, realtime);

      await service.decideExtension(
        'extension-1',
        {
          id: 'hod-1',
          permissions: ['visits.extension.approve'],
        } as never,
        { decision: 'APPROVE' },
      );

      expect(transaction.visitTimeExtensionRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'extension-1',
            status: 'PENDING_APPROVAL',
            workflowStage: 'HOD_REVIEW',
          },
          data: expect.objectContaining({
            status: 'APPROVED',
            workflowStage: 'COMPLETE',
            departmentDecidedByUserId: 'hod-1',
          }),
        }),
      );
      expect(transaction.visitDepartmentAccess.update).toHaveBeenCalledWith({
        where: { id: 'access-1' },
        data: {
          expectedDepartureAt: requestedDepartureAt,
          overstayFlaggedAt: null,
        },
      });
      expect(notifications.notify).toHaveBeenCalledWith(
        ['host-1', 'guard-1', 'main-guard'],
        expect.objectContaining({
          category: 'visit.extension.approved',
          message: expect.stringContaining('approved and applied'),
        }),
      );
    });

    it('notifies the guard after host confirmation without applying the escalated extension yet', async () => {
      const currentDepartureAt = new Date('2026-12-14T12:00:00.000Z');
      const currentMainGateDepartureAt = new Date('2026-12-14T13:00:00.000Z');
      const requestedDepartureAt = new Date('2026-12-14T13:30:00.000Z');
      const extension = {
        id: 'extension-1',
        visitId: 'visit-1',
        departmentAccessId: 'access-1',
        status: 'PENDING_APPROVAL',
        workflowStage: 'HOD_REVIEW',
        currentDepartureAt,
        currentMainGateDepartureAt,
        requestedDepartureAt,
        visit: {
          hostUserId: 'host-1',
          mainGateLocationId: 'main-gate',
          expectedDepartureAt: currentMainGateDepartureAt,
          visitorName: 'Test Visitor',
        },
      };
      const transaction = {
        visitTimeExtensionRequest: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        visitActivityLog: { create: vi.fn() },
      };
      const prisma = {
        $transaction: vi.fn(
          async (callback: (tx: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
        visitTimeExtensionRequest: {
          findUnique: vi.fn().mockResolvedValue(extension),
        },
        visitDepartmentAccess: {
          findUniqueOrThrow: vi.fn().mockResolvedValue({
            departmentId: 'department-1',
            locationId: 'location-1',
          }),
        },
        location: {
          findUnique: vi.fn().mockResolvedValue({ departmentId: 'department-1' }),
        },
        userRoleAssignment: { findMany: vi.fn().mockResolvedValue([]) },
      };
      const access = {
        departmentGateApproverIds: vi.fn().mockResolvedValue(['guard-1']),
        mainGateApproverIds: vi.fn().mockResolvedValue(['main-guard']),
      };
      const notifications = {
        markExtensionNotificationRead: vi.fn(),
        notify: vi.fn(),
      };
      const realtime = { publish: vi.fn() };
      const service = createService(prisma, access, notifications, realtime);

      await service.hostExtensionDecision(
        'extension-1',
        { id: 'host-1' } as never,
        { decision: 'CONFIRM' },
      );

      expect(transaction.visitTimeExtensionRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'extension-1',
            status: 'PENDING_APPROVAL',
            workflowStage: 'HOD_REVIEW',
          },
          data: { workflowStage: 'GUARD_ACK' },
        }),
      );
      expect(notifications.notify).toHaveBeenCalledWith(
        ['guard-1', 'main-guard'],
        expect.objectContaining({
          category: 'visit.extension.guard_ack',
          message: expect.stringContaining(
            'original departure time remains active',
          ),
        }),
      );
    });

    it('rejects an escalated extension without reapplying its requested time', async () => {
      const extension = {
        id: 'extension-1',
        visitId: 'visit-1',
        departmentAccessId: 'access-1',
        requestedByUserId: 'host-1',
        status: 'PENDING_APPROVAL',
        workflowStage: 'HOD_REVIEW',
        requiresMainGateApproval: false,
        visit: {
          hostUserId: 'host-1',
          departmentId: 'department-1',
          mainGateLocationId: 'main-gate',
          visitorName: 'Test Visitor',
        },
        departmentAccess: {
          id: 'access-1',
          departmentId: 'department-1',
          locationId: 'location-1',
        },
      };
      const transaction = {
        visitTimeExtensionRequest: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        visitActivityLog: { create: vi.fn() },
      };
      const prisma = {
        $transaction: vi.fn(
          async (callback: (tx: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
        visitTimeExtensionRequest: {
          findUnique: vi.fn().mockResolvedValue(extension),
        },
        location: {
          findUnique: vi.fn().mockResolvedValue({ departmentId: 'department-1' }),
        },
        userRoleAssignment: { findMany: vi.fn().mockResolvedValue([]) },
      };
      const access = {
        isGlobal: vi.fn().mockReturnValue(false),
        departmentIdsFor: vi.fn().mockResolvedValue(['department-1']),
        departmentApproverIds: vi.fn().mockResolvedValue([]),
        departmentGateApproverIds: vi.fn().mockResolvedValue(['guard-1']),
      };
      const notifications = {
        markExtensionNotificationRead: vi.fn(),
        notify: vi.fn(),
      };
      const realtime = { publish: vi.fn() };
      const service = createService(prisma, access, notifications, realtime);

      await service.decideExtension(
        'extension-1',
        {
          id: 'hod-1',
          permissions: ['visits.extension.reject'],
        } as never,
        { decision: 'REJECT', reason: 'Not approved' },
      );

      expect(transaction.visitTimeExtensionRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'REJECTED',
            workflowStage: 'COMPLETE',
          }),
        }),
      );
      expect(notifications.notify).toHaveBeenCalledWith(
        ['guard-1'],
        expect.objectContaining({ category: 'visit.extension.hod_rejected' }),
      );
    });

    it('applies the extension only after host confirmation and completes on guard acknowledgement', async () => {
      const currentDepartureAt = new Date('2026-12-14T12:00:00.000Z');
      const currentMainGateDepartureAt = new Date('2026-12-14T13:00:00.000Z');
      const requestedDepartureAt = new Date('2026-12-14T13:30:00.000Z');
      const extension = {
        id: 'extension-1',
        visitId: 'visit-1',
        departmentAccessId: 'access-1',
        status: 'PENDING_APPROVAL',
        workflowStage: 'HOST_CONFIRMATION',
        currentDepartureAt,
        currentMainGateDepartureAt,
        requestedDepartureAt,
        visit: {
          hostUserId: 'host-1',
          mainGateLocationId: 'main-gate',
          expectedDepartureAt: currentMainGateDepartureAt,
          visitorName: 'Test Visitor',
        },
        departmentAccess: {
          id: 'access-1',
          departmentId: 'department-1',
          locationId: 'location-1',
        },
      };
      const transaction = {
        visitTimeExtensionRequest: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        visitDepartmentAccess: { update: vi.fn() },
        visit: { update: vi.fn() },
        visitActivityLog: { create: vi.fn() },
      };
      const prisma = {
        $transaction: vi.fn(
          async (callback: (tx: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
        visitTimeExtensionRequest: {
          findUnique: vi.fn().mockResolvedValue(extension),
        },
        visitDepartmentAccess: {
          findUniqueOrThrow: vi.fn().mockResolvedValue({
            departmentId: 'department-1',
            locationId: 'location-1',
          }),
        },
        location: {
          findUnique: vi.fn().mockResolvedValue({ departmentId: 'department-1' }),
        },
        userRoleAssignment: { findMany: vi.fn().mockResolvedValue([]) },
      };
      const access = {
        departmentGateApproverIds: vi.fn().mockResolvedValue(['guard-1']),
        mainGateApproverIds: vi.fn().mockResolvedValue(['main-guard']),
      };
      const notifications = {
        markExtensionNotificationRead: vi.fn(),
        notify: vi.fn(),
      };
      const realtime = { publish: vi.fn() };
      const service = createService(prisma, access, notifications, realtime);

      await service.hostExtensionDecision(
        'extension-1',
        { id: 'host-1' } as never,
        { decision: 'CONFIRM' },
      );

      expect(transaction.visitTimeExtensionRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { workflowStage: 'GUARD_ACK' },
        }),
      );
      expect(transaction.visitDepartmentAccess.update).toHaveBeenCalledWith({
        where: { id: 'access-1' },
        data: {
          expectedDepartureAt: requestedDepartureAt,
          overstayFlaggedAt: null,
        },
      });
      expect(notifications.notify).toHaveBeenCalledWith(
        ['guard-1', 'main-guard'],
        expect.objectContaining({ category: 'visit.extension.guard_ack' }),
      );

      const guardTransaction = {
        visitTimeExtensionRequest: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        visitDepartmentAccess: { update: vi.fn() },
        visit: { update: vi.fn() },
        visitActivityLog: { create: vi.fn() },
      };
      const guardPrisma = {
        $transaction: vi.fn(
          async (callback: (tx: typeof guardTransaction) => Promise<unknown>) =>
            callback(guardTransaction),
        ),
        visitTimeExtensionRequest: {
          findUnique: vi.fn().mockResolvedValue({
            ...extension,
            workflowStage: 'GUARD_ACK',
          }),
        },
      };
      const guardAccess = {
        dutyContext: vi.fn().mockResolvedValue({
          isGuard: true,
          active: { locationType: 'DEPARTMENT_GATE', locationId: 'location-1' },
        }),
        assertDepartmentOperation: vi.fn(),
      };
      const guardNotifications = { markExtensionNotificationRead: vi.fn() };
      const guardService = createService(
        guardPrisma,
        guardAccess,
        guardNotifications,
        realtime,
      );

      await guardService.guardExtensionDecision(
        'extension-1',
        { id: 'guard-1' } as never,
        { decision: 'DONE' },
      );

      expect(
        guardTransaction.visitTimeExtensionRequest.updateMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'extension-1',
            status: 'PENDING_APPROVAL',
            workflowStage: 'GUARD_ACK',
          },
          data: { status: 'APPROVED', workflowStage: 'COMPLETE' },
        }),
      );
      expect(guardTransaction.visitDepartmentAccess.update).toHaveBeenCalledWith({
        where: { id: 'access-1' },
        data: {
          expectedDepartureAt: requestedDepartureAt,
          overstayFlaggedAt: null,
        },
      });
    });

    it('keeps the original departure time when the guard rejects after host approval', async () => {
      const currentDepartureAt = new Date('2026-12-14T12:00:00.000Z');
      const currentMainGateDepartureAt = new Date('2026-12-14T13:00:00.000Z');
      const extension = {
        id: 'extension-1',
        visitId: 'visit-1',
        departmentAccessId: 'access-1',
        status: 'PENDING_APPROVAL',
        workflowStage: 'GUARD_ACK',
        currentDepartureAt,
        currentMainGateDepartureAt,
        requestedDepartureAt: new Date('2026-12-14T13:30:00.000Z'),
        visit: {
          hostUserId: 'host-1',
          mainGateLocationId: 'main-gate',
          expectedDepartureAt: currentMainGateDepartureAt,
          visitorName: 'Test Visitor',
        },
        departmentAccess: { id: 'access-1', departmentId: 'department-1' },
      };
      const transaction = {
        visitTimeExtensionRequest: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        visitDepartmentAccess: { update: vi.fn() },
        visit: { update: vi.fn() },
        visitActivityLog: { create: vi.fn() },
      };
      const prisma = {
        $transaction: vi.fn(
          async (callback: (tx: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
        visitTimeExtensionRequest: {
          findUnique: vi.fn().mockResolvedValue(extension),
        },
      };
      const access = {
        dutyContext: vi.fn().mockResolvedValue({
          isGuard: true,
          active: { locationType: 'DEPARTMENT_GATE', locationId: 'location-1' },
        }),
        assertDepartmentOperation: vi.fn(),
      };
      const notifications = {
        markExtensionNotificationRead: vi.fn(),
        notify: vi.fn(),
      };
      const realtime = { publish: vi.fn() };
      const service = createService(prisma, access, notifications, realtime);

      await service.guardExtensionDecision(
        'extension-1',
        { id: 'guard-1' } as never,
        { decision: 'REJECT' },
      );

      expect(transaction.visitTimeExtensionRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'REJECTED',
            workflowStage: 'COMPLETE',
          }),
        }),
      );
      expect(transaction.visitDepartmentAccess.update).toHaveBeenCalledWith({
        where: { id: 'access-1' },
        data: {
          expectedDepartureAt: currentDepartureAt,
          overstayFlaggedAt: null,
        },
      });
      expect(notifications.notify).toHaveBeenCalledWith(
        ['host-1'],
        expect.objectContaining({
          category: 'visit.extension.guard_rejected',
        }),
      );
    });

    it('lets the guard manually approve an escalated extension without host confirmation', async () => {
      const currentDepartureAt = new Date('2026-12-14T12:00:00.000Z');
      const currentMainGateDepartureAt = new Date('2026-12-14T13:00:00.000Z');
      const requestedDepartureAt = new Date('2026-12-14T13:30:00.000Z');
      const extension = {
        id: 'extension-1',
        visitId: 'visit-1',
        departmentAccessId: 'access-1',
        status: 'PENDING_APPROVAL',
        workflowStage: 'HOD_REVIEW',
        currentDepartureAt,
        currentMainGateDepartureAt,
        requestedDepartureAt,
        visit: {
          hostUserId: 'host-1',
          mainGateLocationId: 'main-gate',
          expectedDepartureAt: currentMainGateDepartureAt,
          visitorName: 'Test Visitor',
        },
        departmentAccess: { id: 'access-1', departmentId: 'department-1' },
      };
      const transaction = {
        visitTimeExtensionRequest: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        visitDepartmentAccess: { update: vi.fn() },
        visit: { update: vi.fn() },
        visitActivityLog: { create: vi.fn() },
      };
      const prisma = {
        $transaction: vi.fn(
          async (callback: (tx: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
        visitTimeExtensionRequest: {
          findUnique: vi.fn().mockResolvedValue(extension),
        },
      };
      const access = {
        dutyContext: vi.fn().mockResolvedValue({
          isGuard: true,
          active: { locationType: 'DEPARTMENT_GATE', locationId: 'location-1' },
        }),
        assertDepartmentOperation: vi.fn(),
        departmentApproverIds: vi.fn().mockResolvedValue(['hod-1']),
      };
      const notifications = {
        markExtensionNotificationRead: vi.fn(),
        notify: vi.fn(),
      };
      const realtime = { publish: vi.fn() };
      const service = createService(prisma, access, notifications, realtime);

      await service.guardExtensionDecision(
        'extension-1',
        { id: 'guard-1' } as never,
        { decision: 'MANUAL_APPROVE', approvalMethod: 'EMAIL' },
      );

      expect(transaction.visitDepartmentAccess.update).toHaveBeenCalledWith({
        where: { id: 'access-1' },
        data: {
          expectedDepartureAt: requestedDepartureAt,
          overstayFlaggedAt: null,
        },
      });
      expect(transaction.visit.update).toHaveBeenCalledWith({
        where: { id: 'visit-1' },
        data: {
          expectedDepartureAt: requestedDepartureAt,
          mainGateOverstayFlaggedAt: null,
        },
      });
    });

    it('records the guard manual approval method and applies the extension', async () => {
      const currentDepartureAt = new Date('2026-12-14T12:00:00.000Z');
      const currentMainGateDepartureAt = new Date('2026-12-14T13:00:00.000Z');
      const requestedDepartureAt = new Date('2026-12-14T13:30:00.000Z');
      const extension = {
        id: 'extension-1',
        visitId: 'visit-1',
        departmentAccessId: 'access-1',
        status: 'PENDING_APPROVAL',
        workflowStage: 'HOD_REVIEW',
        currentDepartureAt,
        currentMainGateDepartureAt,
        requestedDepartureAt,
        visit: {
          hostUserId: 'host-1',
          departmentId: 'department-1',
          mainGateLocationId: 'main-gate',
          expectedDepartureAt: currentMainGateDepartureAt,
          visitorName: 'Test Visitor',
        },
        departmentAccess: { id: 'access-1', departmentId: 'department-1' },
      };
      const transaction = {
        visitTimeExtensionRequest: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        visitDepartmentAccess: { update: vi.fn() },
        visit: { update: vi.fn() },
        visitActivityLog: { create: vi.fn() },
      };
      const prisma = {
        $transaction: vi.fn(
          async (callback: (tx: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
        visitTimeExtensionRequest: {
          findUnique: vi.fn().mockResolvedValue(extension),
        },
      };
      const access = {
        dutyContext: vi.fn().mockResolvedValue({
          isGuard: true,
          active: { locationType: 'DEPARTMENT_GATE', locationId: 'location-1' },
        }),
        assertDepartmentOperation: vi.fn(),
        departmentApproverIds: vi.fn().mockResolvedValue(['hod-1']),
      };
      const notifications = {
        markExtensionNotificationRead: vi.fn(),
        notify: vi.fn(),
      };
      const realtime = { publish: vi.fn() };
      const service = createService(prisma, access, notifications, realtime);

      await service.guardExtensionDecision(
        'extension-1',
        { id: 'guard-1' } as never,
        {
          decision: 'MANUAL_APPROVE',
          approvalMethod: 'OTHER',
          approvalMethodOther: 'In-person verbal approval',
        },
      );

      expect(transaction.visitTimeExtensionRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'APPROVED',
            workflowStage: 'COMPLETE',
            decisionReason:
              'Manually approved by guard using OTHER: In-person verbal approval',
          }),
        }),
      );
      expect(transaction.visitActivityLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            metadata: expect.objectContaining({
              approvalMethod: 'OTHER',
              approvalMethodOther: 'In-person verbal approval',
            }),
          }),
        }),
      );
      expect(transaction.visitDepartmentAccess.update).toHaveBeenCalledWith({
        where: { id: 'access-1' },
        data: {
          expectedDepartureAt: requestedDepartureAt,
          overstayFlaggedAt: null,
        },
      });
    });
  });

  it('reports a checked in visitor without department access', () => {
    expect(visitDisplayStatus(base, now)).toBe('CHECKED_IN');
  });

  it('reports the department presence', () => {
    expect(
      visitDisplayStatus(
        {
          ...base,
          departmentAccesses: [
            {
              status: 'INSIDE',
              expectedDepartureAt: new Date('2026-12-14T11:00:00.000Z'),
            },
          ],
        },
        now,
      ),
    ).toBe('INSIDE_DEPARTMENT');
  });

  it('reports a department overstay only after the department departure', () => {
    expect(
      visitDisplayStatus(
        {
          ...base,
          departmentAccesses: [
            {
              status: 'INSIDE',
              expectedDepartureAt: new Date('2026-12-14T09:30:00.000Z'),
            },
          ],
        },
        now,
      ),
    ).toBe('OVERSTAY');
  });

  it('reports a main gate overstay when the visitor never entered a department', () => {
    expect(
      visitDisplayStatus(
        { ...base, expectedDepartureAt: new Date('2026-12-14T09:00:00.000Z') },
        now,
      ),
    ).toBe('OVERSTAY');
  });

  it('shows department checkout to the active department guard but keeps host overstay', () => {
    const visit = {
      ...base,
      expectedDepartureAt: new Date('2026-12-14T09:00:00.000Z'),
      departmentAccesses: [
        {
          departmentId: 'department-1',
          status: 'EXITED',
          expectedDepartureAt: new Date('2026-12-14T09:30:00.000Z'),
        },
      ],
    };

    expect(visitDisplayStatus(visit, now, 'department-1')).toBe(
      'DEPARTMENT_EXITED',
    );
    expect(visitDisplayStatus(visit, now)).toBe('OVERSTAY');
  });

  it('reports the live meeting while the department departure is still in the future', () => {
    expect(
      visitDisplayStatus(
        {
          ...base,
          departmentAccesses: [
            {
              status: 'INSIDE',
              expectedDepartureAt: new Date('2026-12-14T11:00:00.000Z'),
            },
          ],
          meetings: [{ status: 'IN_PROGRESS' }, { status: 'COMPLETED' }],
        },
        now,
      ),
    ).toBe('MEETING_IN_PROGRESS');
  });

  it('reports overstay instead of an active meeting after department departure', () => {
    expect(
      visitDisplayStatus(
        {
          ...base,
          departmentAccesses: [
            {
              status: 'INSIDE',
              expectedDepartureAt: new Date('2026-12-14T09:30:00.000Z'),
            },
          ],
          meetings: [{ status: 'IN_PROGRESS' }],
        },
        now,
      ),
    ).toBe('OVERSTAY');
  });

  it('reports main gate overstay instead of an active meeting without department access', () => {
    expect(
      visitDisplayStatus(
        {
          ...base,
          expectedDepartureAt: new Date('2026-12-14T09:30:00.000Z'),
          meetings: [{ status: 'IN_PROGRESS' }],
        },
        now,
      ),
    ).toBe('OVERSTAY');
  });

  describe('department access workflows', () => {
    const createService = (
      prisma: object,
      access: object,
      notifications: object,
      realtime: object,
    ) =>
      new VisitsService(
        prisma as never,
        access as never,
        notifications as never,
        {} as never,
        realtime as never,
        {} as never,
      );

    it('approves immediately with the current host as approvedBy when a host grants department access', async () => {
      const future = new Date(Date.now() + 3_600_000);
      const transaction = {
        visitDepartmentAccess: {
          create: vi.fn().mockResolvedValue({ id: 'access-new' }),
        },
        visit: { update: vi.fn() },
        visitActivityLog: { create: vi.fn() },
      };
      const prisma = {
        $transaction: vi.fn(
          async (callback: (tx: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
        visit: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'visit-1',
            status: 'CHECKED_IN',
            hostUserId: 'host-1',
            departmentId: 'dept-1',
            mainGateLocationId: 'main-gate-1',
            visitorName: 'Test Visitor',
            expectedDepartureAt: new Date(Date.now() + 7_200_000),
            meetings: [],
            departmentAccesses: [
              { id: 'access-orig', departmentId: 'dept-1', status: 'INSIDE' },
            ],
          }),
        },
        department: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'dept-2',
            name: 'Accounts',
            headUserId: 'hod-2',
          }),
        },
        location: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'loc-2',
            name: 'Accounts Office',
          }),
        },
        user: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'host-2',
            fullName: 'Accounts Host',
          }),
        },
        visitDepartmentAccess: {
          findFirst: vi.fn().mockResolvedValue(null),
        },
        auditLog: { create: vi.fn() },
      };
      const access = {
        visibilityWhere: vi.fn().mockResolvedValue({}),
        dutyContext: vi.fn().mockResolvedValue({ isGuard: false, active: null }),
        isGlobal: vi.fn().mockReturnValue(false),
        usersAssignedToLocation: vi.fn().mockResolvedValue([]),
        departmentGateApproverIds: vi.fn().mockResolvedValue(['dept2-guard']),
      };
      const notifications = { notify: vi.fn() };
      const realtime = { publish: vi.fn() };
      const service = createService(prisma, access, notifications, realtime);

      const result = await service.grantDepartmentAccess(
        'visit-1',
        { id: 'host-1', fullName: 'Current Host', roles: ['EMPLOYEE'] } as never,
        {
          departmentId: 'dept-2',
          locationId: 'loc-2',
          hostUserId: 'host-2',
          purpose: 'Invoice verification',
          expectedDepartureAt: future.toISOString(),
        },
      );

      expect(result).toEqual({ success: true, accessId: 'access-new' });
      expect(transaction.visitDepartmentAccess.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          visitId: 'visit-1',
          departmentId: 'dept-2',
          locationId: 'loc-2',
          hostUserId: 'host-2',
          approvalContactUserId: null,
          status: 'APPROVED',
          requestedByUserId: 'host-1',
          approvedByUserId: 'host-1',
        }),
      });
      expect(transaction.visitActivityLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          metadata: expect.objectContaining({
            approvedByHostUserId: 'host-1',
            approvedByHostName: 'Current Host',
          }),
        }),
      });
    });

    it('records the approving host in approvedByUserId when a main gate guard grants access', async () => {
      const future = new Date(Date.now() + 3_600_000);
      const transaction = {
        visitDepartmentAccess: {
          create: vi.fn().mockResolvedValue({ id: 'access-guard' }),
        },
        visit: { update: vi.fn() },
        visitActivityLog: { create: vi.fn() },
      };
      const prisma = {
        $transaction: vi.fn(
          async (callback: (tx: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
        visit: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'visit-1',
            status: 'CHECKED_IN',
            hostUserId: 'host-1',
            departmentId: 'dept-1',
            mainGateLocationId: 'main-gate-1',
            visitorName: 'Test Visitor',
            expectedDepartureAt: new Date(Date.now() + 7_200_000),
            meetings: [],
            departmentAccesses: [
              { id: 'access-orig', departmentId: 'dept-1', status: 'EXITED' },
            ],
          }),
        },
        department: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'dept-2',
            name: 'Accounts',
            headUserId: 'hod-2',
          }),
        },
        location: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'loc-2',
            name: 'Accounts Office',
          }),
        },
        user: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'host-2',
            fullName: 'Approving Host Two',
          }),
        },
        visitDepartmentAccess: {
          findFirst: vi.fn().mockResolvedValue(null),
        },
        auditLog: { create: vi.fn() },
      };
      const access = {
        visibilityWhere: vi.fn().mockResolvedValue({}),
        dutyContext: vi.fn().mockResolvedValue({
          isGuard: true,
          categories: ['MAIN_GATE'],
          active: {
            sessionId: 'sess-1',
            locationId: 'main-gate-1',
            locationType: 'MAIN_GATE',
          },
        }),
        isGlobal: vi.fn().mockReturnValue(false),
        assertMainGateOperation: vi.fn().mockResolvedValue({
          gate: { id: 'main-gate-1' },
          dutySessionId: 'sess-1',
        }),
        usersAssignedToLocation: vi.fn().mockResolvedValue([]),
        departmentGateApproverIds: vi.fn().mockResolvedValue(['dept2-guard']),
      };
      const notifications = { notify: vi.fn() };
      const realtime = { publish: vi.fn() };
      const service = createService(prisma, access, notifications, realtime);

      await service.grantDepartmentAccess(
        'visit-1',
        { id: 'guard-1', fullName: 'Main Guard', roles: ['MAIN_GATE_GUARD'] } as never,
        {
          departmentId: 'dept-2',
          locationId: 'loc-2',
          hostUserId: 'host-2',
          approvalContactUserId: 'host-2',
          approvalMedium: 'PHONE_CALL',
          purpose: 'Accounts clearance',
          expectedDepartureAt: future.toISOString(),
        },
      );

      expect(transaction.visitDepartmentAccess.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          status: 'APPROVED',
          requestedByUserId: 'guard-1',
          approvalContactUserId: 'host-2',
          approvedByUserId: 'host-2',
          approvalMedium: 'PHONE_CALL',
        }),
      });
    });

    it('routes visitor mail-link requests to the selected host when chosen, otherwise to the department HOD', async () => {
      const future = new Date(Date.now() + 3_600_000);
      const makePrisma = () => ({
        visitAccessLink: {
          findUnique: vi.fn().mockResolvedValue({
            expiresAt: future,
            revokedAt: null,
            visit: {
              id: 'visit-1',
              visitNumber: 'VIS-1',
              visitorName: 'Visitor',
              visitorEmail: 'visitor@example.com',
              status: 'CHECKED_IN',
              hostUserId: 'host-1',
              departmentId: 'dept-1',
              expectedDepartureAt: new Date(Date.now() + 7_200_000),
              host: { id: 'host-1', fullName: 'Host One' },
              department: { id: 'dept-1', name: 'Dept One' },
            },
          }),
        },
        department: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'dept-2',
            name: 'Dept Two',
            headUserId: 'hod-2',
          }),
        },
        location: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'loc-2',
            name: 'Office Two',
          }),
        },
        user: {
          findFirst: vi.fn().mockResolvedValue({ id: 'host-2' }),
          findMany: vi
            .fn()
            .mockResolvedValue([{ email: 'approver@example.com' }]),
        },
        visitDepartmentAccess: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockResolvedValue({ id: 'access-req-1' }),
        },
        visitActivityLog: { create: vi.fn() },
      });

      const access = {
        departmentApproverIds: vi.fn().mockResolvedValue(['hod-2']),
        mainGateApproverIds: vi.fn().mockResolvedValue(['main-gate-guard-1']),
      };

      const notificationsHost = { notify: vi.fn(), sendEmail: vi.fn() };
      const serviceHost = createService(
        makePrisma(),
        access,
        notificationsHost,
        { publish: vi.fn() },
      );
      await serviceHost.publicAccessRequest('token-1', {
        departmentId: 'dept-2',
        locationId: 'loc-2',
        hostUserId: 'host-2',
        purpose: 'Meet host two',
        expectedDepartureAt: future.toISOString(),
      });
      expect(notificationsHost.notify).toHaveBeenCalledWith(
        ['host-2'],
        expect.objectContaining({
          category: 'visit.access.requested',
          entityId: 'access-req-1',
        }),
      );
      expect(access.departmentApproverIds).not.toHaveBeenCalled();
      expect(notificationsHost.notify).toHaveBeenCalledWith(
        ['main-gate-guard-1'],
        expect.objectContaining({
          category: 'visit.access.guard_review',
          entityId: 'access-req-1',
        }),
      );

      const notificationsHod = { notify: vi.fn(), sendEmail: vi.fn() };
      const serviceHod = createService(
        makePrisma(),
        access,
        notificationsHod,
        { publish: vi.fn() },
      );
      await serviceHod.publicAccessRequest('token-2', {
        departmentId: 'dept-2',
        locationId: 'loc-2',
        purpose: 'General department visit',
        expectedDepartureAt: future.toISOString(),
      });
      expect(access.departmentApproverIds).toHaveBeenCalledWith('dept-2');
      expect(notificationsHod.notify).toHaveBeenCalledWith(
        ['hod-2'],
        expect.objectContaining({
          category: 'visit.access.requested',
          entityId: 'access-req-1',
        }),
      );
      expect(notificationsHod.notify).toHaveBeenCalledWith(
        ['main-gate-guard-1'],
        expect.objectContaining({
          category: 'visit.access.guard_review',
          entityId: 'access-req-1',
        }),
      );
    });
  });
});
