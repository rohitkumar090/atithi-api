import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import {
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt as callbackScrypt,
} from 'node:crypto';
import { promisify } from 'node:util';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { EmailService } from '../src/modules/email/email.service.js';

const scrypt = promisify(callbackScrypt);
const PASSWORD = 'Visitor@12345';
const PREFIX = 'visit.demo.';

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

/** Mirrors LocationQrService decryption so the test can scan a real gate QR. */
function decryptGateCredential(encrypted: string): string {
  const secret =
    process.env.QR_CREDENTIAL_SECRET ??
    process.env.COOKIE_SECRET ??
    'atithi-local-gate-qr-credential-secret';
  const key = createHash('sha256').update(secret).digest();
  const [iv, tag, data] = encrypted.split('.');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(iv, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(data, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

const databaseUrl = process.env.DATABASE_URL as string;

interface Fixtures {
  prisma: PrismaClient;
  organizationId: string;
  mainGateId: string;
  departmentId: string;
  departmentGateId: string;
  destinationId: string;
  otherDepartmentId: string;
  otherDepartmentGateId: string;
  users: Record<
    | 'host'
    | 'otherHost'
    | 'gateGuard'
    | 'deptGuard'
    | 'hod'
    | 'hodSecondDepartment'
    | 'otherDeptGuard',
    { id: string; email: string }
  >;
}

async function seedFixtures(): Promise<Fixtures> {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
  });
  const organization = await prisma.organization.findFirstOrThrow({
    orderBy: { createdAt: 'asc' },
  });
  const role = async (code: string) =>
    prisma.role.findFirstOrThrow({
      where: { organizationId: organization.id, code },
    });
  const locationType = async (code: string) =>
    prisma.locationType.findFirstOrThrow({
      where: { organizationId: organization.id, code },
    });

  const mainGateType = await locationType('MAIN_GATE');
  const gateType = await locationType('DEPARTMENT_GATE');
  const officeType = await locationType('OFFICE');

  const department = await prisma.department.upsert({
    where: {
      organizationId_code: {
        organizationId: organization.id,
        code: 'VISIT_DEMO_DEPT',
      },
    },
    create: {
      organizationId: organization.id,
      code: 'VISIT_DEMO_DEPT',
      name: 'Visit Demo Department',
    },
    update: { isActive: true, deletedAt: null },
  });
  const otherDepartment = await prisma.department.upsert({
    where: {
      organizationId_code: {
        organizationId: organization.id,
        code: 'VISIT_DEMO_DEPT_2',
      },
    },
    create: {
      organizationId: organization.id,
      code: 'VISIT_DEMO_DEPT_2',
      name: 'Visit Demo Other Department',
    },
    update: { isActive: true, deletedAt: null },
  });

  const upsertLocation = (
    code: string,
    name: string,
    typeId: string,
    departmentId: string | null,
  ) =>
    prisma.location.upsert({
      where: { organizationId_code: { organizationId: organization.id, code } },
      create: {
        organizationId: organization.id,
        code,
        name,
        locationTypeId: typeId,
        departmentId,
      },
      update: {
        isActive: true,
        deletedAt: null,
        locationTypeId: typeId,
        departmentId,
      },
    });

  const mainGate = await upsertLocation(
    'VISIT_DEMO_MAIN_GATE',
    'Visit Demo Main Gate',
    mainGateType.id,
    null,
  );
  const departmentGate = await upsertLocation(
    'VISIT_DEMO_DEPT_GATE',
    'Visit Demo Department Gate',
    gateType.id,
    department.id,
  );
  const destination = await upsertLocation(
    'VISIT_DEMO_OFFICE',
    'Visit Demo Office',
    officeType.id,
    department.id,
  );
  const otherDepartmentGate = await upsertLocation(
    'VISIT_DEMO_DEPT_GATE_2',
    'Visit Demo Department Gate Two',
    gateType.id,
    otherDepartment.id,
  );

  const passwordHash = await hashPassword(PASSWORD);
  const makeUser = async (
    key:
      | 'host'
      | 'otherHost'
      | 'gateGuard'
      | 'deptGuard'
      | 'hod'
      | 'hodSecondDepartment'
      | 'otherDeptGuard',
    name: string,
    roleCode: string,
    scope: { locationId?: string; departmentId?: string },
    employeeDepartmentId?: string,
  ) => {
    const email = `${PREFIX}${key.toLowerCase()}@example.com`.toLowerCase();
    const user = await prisma.user.upsert({
      where: { emailNormalized: email },
      create: {
        organizationId: organization.id,
        email,
        emailNormalized: email,
        fullName: name,
        passwordHash,
        status: 'ACTIVE',
        mustChangePassword: false,
        emailVerifiedAt: new Date(),
      },
      update: {
        passwordHash,
        status: 'ACTIVE',
        mustChangePassword: false,
        deletedAt: null,
        deletedBy: null,
      },
    });
    if (employeeDepartmentId) {
      await prisma.employeeProfile.upsert({
        where: { userId: user.id },
        create: {
          userId: user.id,
          departmentId: employeeDepartmentId,
          designation: 'Scientist',
        },
        update: { departmentId: employeeDepartmentId },
      });
    }
    const roleRecord = await role(roleCode);
    const scopeKey = scope.locationId
      ? `LOCATION:${scope.locationId}`
      : scope.departmentId
        ? `DEPARTMENT:${scope.departmentId}`
        : 'GLOBAL';
    await prisma.userRoleAssignment.upsert({
      where: {
        userId_roleId_scopeKey: {
          userId: user.id,
          roleId: roleRecord.id,
          scopeKey,
        },
      },
      create: {
        userId: user.id,
        roleId: roleRecord.id,
        scopeType: scope.locationId
          ? 'LOCATION'
          : scope.departmentId
            ? 'DEPARTMENT'
            : 'GLOBAL',
        scopeKey,
        locationId: scope.locationId ?? null,
        departmentId: scope.departmentId ?? null,
      },
      update: {
        isActive: true,
        locationId: scope.locationId ?? null,
        departmentId: scope.departmentId ?? null,
      },
    });
    return { id: user.id, email };
  };

  const users = {
    host: await makeUser(
      'host',
      'Visit Demo Host',
      'EMPLOYEE',
      {},
      department.id,
    ),
    otherHost: await makeUser(
      'otherHost',
      'Visit Demo Other Host',
      'EMPLOYEE',
      {},
      otherDepartment.id,
    ),
    gateGuard: await makeUser(
      'gateGuard',
      'Visit Demo Gate Guard',
      'MAIN_GATE_GUARD',
      {
        locationId: mainGate.id,
      },
    ),
    deptGuard: await makeUser(
      'deptGuard',
      'Visit Demo Department Guard',
      'DEPARTMENT_GATE_GUARD',
      {
        locationId: departmentGate.id,
      },
    ),
    hod: await makeUser('hod', 'Visit Demo HOD', 'HOD', {}),
    // The same HOD also approves the second department in this test.
    hodSecondDepartment: await makeUser(
      'hodSecondDepartment',
      'Visit Demo HOD Two',
      'HOD',
      {},
    ),
    otherDeptGuard: await makeUser(
      'otherDeptGuard',
      'Visit Demo Other Department Guard',
      'DEPARTMENT_GATE_GUARD',
      { locationId: otherDepartmentGate.id },
    ),
  };

  await prisma.department.update({
    where: { id: department.id },
    data: { headUserId: users.hod.id },
  });
  await prisma.department.update({
    where: { id: otherDepartment.id },
    data: { headUserId: users.hodSecondDepartment.id },
  });

  return {
    prisma,
    organizationId: organization.id,
    mainGateId: mainGate.id,
    departmentId: department.id,
    departmentGateId: departmentGate.id,
    destinationId: destination.id,
    otherDepartmentId: otherDepartment.id,
    otherDepartmentGateId: otherDepartmentGate.id,
    users,
  };
}

describe('Walk-in visit workflow (e2e)', () => {
  let app: INestApplication<App>;
  let fixtures: Fixtures;
  const outbox: string[] = [];
  let gateGuard: ReturnType<typeof request.agent>;
  let host: ReturnType<typeof request.agent>;
  let otherHost: ReturnType<typeof request.agent>;
  let hod: ReturnType<typeof request.agent>;
  let deptGuard: ReturnType<typeof request.agent>;
  let hodTwo: ReturnType<typeof request.agent>;
  let otherDeptGuard: ReturnType<typeof request.agent>;

  const api = '/api/v1';

  const login = async (
    agent: ReturnType<typeof request.agent>,
    email: string,
    password = PASSWORD,
  ) => {
    const response = await agent
      .post(`${api}/auth/login`)
      .send({ email, password });
    if (response.status !== 200 && response.status !== 201) {
      throw new Error(
        `Login failed for ${email}: ${response.status} ${JSON.stringify(response.body)}`,
      );
    }
    return agent;
  };

  /** Generates the gate QR as Super Admin and returns the scanned payload. */
  const gatePayload = async (
    admin: ReturnType<typeof request.agent>,
    locationId: string,
  ) => {
    await admin.post(`${api}/locations/${locationId}/qr/generate`).expect(201);
    const credential =
      await fixtures.prisma.locationQrCredential.findFirstOrThrow({
        where: { locationId, isActive: true },
      });
    return decryptGateCredential(credential.encryptedCredential);
  };

  const visitorEmail = `${PREFIX}visitor@example.com`;
  const visitorPhone = '9876500011';

  const createWalkIn = async () => {
    const response = await gateGuard
      .post(`${api}/visits`)
      .send({
        mainGateLocationId: fixtures.mainGateId,
        visitorName: 'Demo Visitor',
        visitorEmail,
        visitorPhone,
        visitorIdType: 'AADHAAR',
        visitorIdNumber: '9876 5432 1098',
        hostUserId: fixtures.users.host.id,
        destinationLocationId: fixtures.destinationId,
        purpose: 'Research collaboration meeting',
        expectedDepartureAt: new Date(Date.now() + 4 * 3_600_000).toISOString(),
        belongingsCount: 1,
        arrivalMode: 'WALKING',
      })
      .expect(201);
    return response.body;
  };

  beforeAll(async () => {
    fixtures = await seedFixtures();
    await fixtures.prisma.visit.deleteMany({
      where: { visitorEmail: { startsWith: PREFIX } },
    });
    // Clear any leftover duty data for the demo users and gates.
    await fixtures.prisma.guardDutyHandover.deleteMany({
      where: { outgoingGuard: { emailNormalized: { startsWith: PREFIX } } },
    });
    await fixtures.prisma.guardDutySession.deleteMany({
      where: { guard: { emailNormalized: { startsWith: PREFIX } } },
    });
    await fixtures.prisma.guardLocationEligibility.deleteMany({
      where: { guard: { emailNormalized: { startsWith: PREFIX } } },
    });
    await fixtures.prisma.guardAccessProfile.deleteMany({
      where: { user: { emailNormalized: { startsWith: PREFIX } } },
    });
    await fixtures.prisma.locationQrCredential.deleteMany({
      where: { location: { code: { startsWith: 'VISIT_DEMO_' } } },
    });

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      // Capture outbound mail instead of using the configured SMTP server.
      .overrideProvider(EmailService)
      .useValue({
        isConfigured: () => true,
        assertConfigured: () => undefined,
        sendNotification: async (
          _to: string,
          _subject: string,
          text: string,
        ) => {
          outbox.push(text);
        },
        sendAccountCreated: async () => undefined,
        sendPasswordLink: async () => undefined,
      })
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();

    gateGuard = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.gateGuard.email,
    );
    host = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.host.email,
    );
    otherHost = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.otherHost.email,
    );
    hod = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.hod.email,
    );
    deptGuard = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.deptGuard.email,
    );
    hodTwo = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.hodSecondDepartment.email,
    );
    otherDeptGuard = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.otherDeptGuard.email,
    );

    // Guards operate through an active duty session started by scanning the
    // gate location QR, exactly like the real app.
    const admin = await login(
      request.agent(app.getHttpServer()),
      'admin@admin.com',
      'password',
    );
    const mainPayload = await gatePayload(admin, fixtures.mainGateId);
    await gateGuard
      .post(`${api}/guard-duty/start`)
      .send({ payload: mainPayload })
      .expect(201);
    const deptPayload = await gatePayload(admin, fixtures.departmentGateId);
    await deptGuard
      .post(`${api}/guard-duty/start`)
      .send({ payload: deptPayload })
      .expect(201);
    const otherPayload = await gatePayload(
      admin,
      fixtures.otherDepartmentGateId,
    );
    await otherDeptGuard
      .post(`${api}/guard-duty/start`)
      .send({ payload: otherPayload })
      .expect(201);
  });

  afterAll(async () => {
    if (fixtures) {
      await fixtures.prisma.visit.deleteMany({
        where: { visitorEmail: { startsWith: PREFIX } },
      });
      await fixtures.prisma.notification.deleteMany({
        where: { recipient: { emailNormalized: { startsWith: PREFIX } } },
      });
      await fixtures.prisma.userRoleAssignment.deleteMany({
        where: { user: { emailNormalized: { startsWith: PREFIX } } },
      });
      await fixtures.prisma.guardDutyHandover.deleteMany({
        where: { outgoingGuard: { emailNormalized: { startsWith: PREFIX } } },
      });
      await fixtures.prisma.guardDutySession.deleteMany({
        where: { guard: { emailNormalized: { startsWith: PREFIX } } },
      });
      await fixtures.prisma.guardLocationEligibility.deleteMany({
        where: { guard: { emailNormalized: { startsWith: PREFIX } } },
      });
      await fixtures.prisma.guardAccessProfile.deleteMany({
        where: { user: { emailNormalized: { startsWith: PREFIX } } },
      });
      await fixtures.prisma.locationQrCredential.deleteMany({
        where: { location: { code: { startsWith: 'VISIT_DEMO_' } } },
      });
      await fixtures.prisma.user.deleteMany({
        where: { emailNormalized: { startsWith: PREFIX } },
      });
      await fixtures.prisma.location.deleteMany({
        where: { code: { startsWith: 'VISIT_DEMO_' } },
      });
      await fixtures.prisma.department.deleteMany({
        where: { code: { startsWith: 'VISIT_DEMO_' } },
      });
      await fixtures.prisma.$disconnect();
    }
    if (app) await app.close();
  });

  it('lets the main gate guard register a walk-in request', async () => {
    const visit = await createWalkIn();
    expect(visit.visitNumber).toMatch(/^[A-Z]+-\d{3}$/);
    expect(visit.status).toBe('PENDING_APPROVAL');
    expect(visit.displayStatus).toBe('PENDING_APPROVAL');
    expect(visit.host.id).toBe(fixtures.users.host.id);
    expect(visit.department.id).toBe(fixtures.departmentId);
    expect(visit.departmentAccesses).toHaveLength(1);
    expect(visit.departmentAccesses[0].isOriginal).toBe(true);
  });

  it('does not issue a pass or photo before approval', async () => {
    const [visit] = (await gateGuard.get(`${api}/visits`).expect(200)).body
      .items as Array<{ id: string; hasPass: boolean; hasPhoto: boolean }>;
    expect(visit.hasPass).toBe(false);
    expect(visit.hasPhoto).toBe(false);
  });

  it('rejects an Aadhaar number that does not match the ID type', async () => {
    await gateGuard
      .post(`${api}/visits`)
      .send({
        visitorName: 'Bad ID Visitor',
        visitorEmail,
        visitorPhone,
        visitorIdType: 'AADHAAR',
        visitorIdNumber: '123456789012',
        hostUserId: fixtures.users.host.id,
        destinationLocationId: fixtures.destinationId,
        purpose: 'Aadhaar validation check',
        expectedDepartureAt: new Date(Date.now() + 3_600_000).toISOString(),
        arrivalMode: 'WALKING',
      })
      .expect(400);
  });

  it('rejects a mobile number that does not start with 6 to 9', async () => {
    await gateGuard
      .post(`${api}/visits`)
      .send({
        visitorName: 'Bad Phone Visitor',
        visitorEmail,
        visitorPhone: '1234567890',
        hostUserId: fixtures.users.host.id,
        destinationLocationId: fixtures.destinationId,
        purpose: 'Mobile validation check',
        expectedDepartureAt: new Date(Date.now() + 3_600_000).toISOString(),
        arrivalMode: 'WALKING',
      })
      .expect(400);
  });

  it('requires a vehicle number for a two wheeler arrival', async () => {
    await gateGuard
      .post(`${api}/visits`)
      .send({
        visitorName: 'No Vehicle Visitor',
        visitorEmail,
        visitorPhone,
        hostUserId: fixtures.users.host.id,
        destinationLocationId: fixtures.destinationId,
        purpose: 'Vehicle number check',
        expectedDepartureAt: new Date(Date.now() + 3_600_000).toISOString(),
        arrivalMode: 'TWO_WHEELER',
      })
      .expect(400);
  });

  it('prevents another host from approving the request', async () => {
    const [visit] = (await gateGuard.get(`${api}/visits`).expect(200)).body
      .items as Array<{
      id: string;
    }>;
    // The visit is not visible to another host at all, so the request is 404.
    await otherHost.post(`${api}/visits/${visit.id}/approve`).expect(404);
    await otherHost.get(`${api}/visits/${visit.id}`).expect(404);
  });

  it('lets the host approve and notifies the gate guard', async () => {
    const [visit] = (await host.get(`${api}/visits?scope=host`).expect(200))
      .body.items as Array<{
      id: string;
    }>;
    const approved = await host
      .post(`${api}/visits/${visit.id}/approve`)
      .expect(201);
    expect(approved.body.status).toBe('APPROVED');
    expect(approved.body.approvedBy.id).toBe(fixtures.users.host.id);

    const notifications = await gateGuard
      .get(`${api}/notifications`)
      .expect(200);
    expect(
      notifications.body.some(
        (item: { category: string }) => item.category === 'visit.approved',
      ),
    ).toBe(true);
  });

  it('requires a visitor photo before check-in', async () => {
    const [visit] = (await gateGuard.get(`${api}/visits`).expect(200)).body
      .items as Array<{
      id: string;
    }>;
    await gateGuard.post(`${api}/visits/${visit.id}/checkin`).expect(400);
  });

  it('checks the visitor in with a photo and issues a QR pass', async () => {
    const [visit] = (await gateGuard.get(`${api}/visits`).expect(200)).body
      .items as Array<{
      id: string;
    }>;
    const checkedIn = await gateGuard
      .post(`${api}/visits/${visit.id}/checkin`)
      .attach('photo', Buffer.from('fake-jpeg-binary'), {
        filename: 'visitor.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);
    expect(checkedIn.body.status).toBe('CHECKED_IN');
    expect(checkedIn.body.hasPhoto).toBe(true);
    expect(checkedIn.body.hasPass).toBe(true);
    expect(checkedIn.body.checkedInAt).toBeTruthy();

    const pass = await gateGuard
      .get(`${api}/visits/${visit.id}/pass`)
      .expect(200);
    expect(pass.body.qrSvg).toContain('<svg');
    expect(pass.body.visitNumber).toBe(checkedIn.body.visitNumber);

    // A second check-in must not create a second entry.
    await gateGuard
      .post(`${api}/visits/${visit.id}/checkin`)
      .attach('photo', Buffer.from('fake-jpeg-binary'), {
        filename: 'visitor.jpg',
        contentType: 'image/jpeg',
      })
      .expect(409);
  });

  it('lets the department guard scan the pass', async () => {
    const visit = (await gateGuard.get(`${api}/visits`).expect(200)).body
      .items[0];
    const token = (
      await fixtures.prisma.visitPass.findUniqueOrThrow({
        where: { visitId: visit.id },
      })
    ).token;
    const scanned = await deptGuard
      .post(`${api}/visits/scan`)
      .send({ token, locationId: fixtures.departmentGateId })
      .expect(201);
    expect(scanned.body.id).toBe(visit.id);
    expect(scanned.body.departmentAccesses[0].status).toBe('APPROVED');
  });

  it('rejects an unknown QR token', async () => {
    await deptGuard
      .post(`${api}/visits/scan`)
      .send({ token: randomBytes(32).toString('base64url') })
      .expect(404);
  });

  it('blocks another department guard from recording department entry', async () => {
    const visit = (await gateGuard.get(`${api}/visits`).expect(200)).body
      .items[0];
    const accessId = visit.departmentAccesses[0].id;
    await otherDeptGuard
      .post(`${api}/visits/department-access/${accessId}/entry`)
      .send({
        locationId: fixtures.otherDepartmentGateId,
        expectedDepartureAt: new Date(Date.now() + 3_600_000).toISOString(),
      })
      .expect(403);
  });

  it('records department entry with an expected department departure', async () => {
    const visit = (await gateGuard.get(`${api}/visits`).expect(200)).body
      .items[0];
    const accessId = visit.departmentAccesses[0].id;
    const departmentDepartureAt = new Date(
      Date.now() + 3_600_000,
    ).toISOString();
    const entry = await deptGuard
      .post(`${api}/visits/department-access/${accessId}/entry`)
      .send({
        locationId: fixtures.departmentGateId,
        expectedDepartureAt: departmentDepartureAt,
      })
      .expect(201);
    expect(entry.body.displayStatus).toBe('INSIDE_DEPARTMENT');
    expect(entry.body.departmentAccesses[0].status).toBe('INSIDE');
    expect(entry.body.departmentAccesses[0].entryAt).toBeTruthy();
    expect(entry.body.departmentAccesses[0].expectedDepartureAt).toBe(
      departmentDepartureAt,
    );
    expect(entry.body.expectedDepartureAt).toBe(visit.expectedDepartureAt);

    const notifications = await host.get(`${api}/notifications`).expect(200);
    expect(
      notifications.body.some(
        (item: { category: string }) =>
          item.category === 'visit.department.arrival',
      ),
    ).toBe(true);
  });

  it('rejects a department departure later than the main gate departure', async () => {
    const visit = (await gateGuard.get(`${api}/visits`).expect(200)).body
      .items[0];
    await deptGuard
      .post(
        `${api}/visits/department-access/${visit.departmentAccesses[0].id}/entry`,
      )
      .send({
        locationId: fixtures.departmentGateId,
        expectedDepartureAt: new Date(
          Date.now() + 48 * 3_600_000,
        ).toISOString(),
      })
      .expect(400);
  });

  it('lets the host start and complete the meeting', async () => {
    const visit = (await host.get(`${api}/visits?scope=host`).expect(200)).body
      .items[0];
    const token = (
      await fixtures.prisma.visitPass.findUniqueOrThrow({
        where: { visitId: visit.id },
      })
    ).token;
    await otherHost
      .post(`${api}/visits/meetings/scan`)
      .send({ token })
      .expect(404);

    const started = await host
      .post(`${api}/visits/meetings/scan`)
      .send({ token })
      .expect(201);
    expect(started.body.displayStatus).toBe('MEETING_IN_PROGRESS');

    const activeAccess = visit.departmentAccesses.find(
      (access: { status: string }) => access.status === 'INSIDE',
    );
    expect(activeAccess).toBeTruthy();
    await fixtures.prisma.visitDepartmentAccess.update({
      where: { id: activeAccess.id },
      data: { expectedDepartureAt: new Date(Date.now() - 60_000) },
    });

    const gateVisits = (await gateGuard.get(`${api}/visits`).expect(200)).body
      .items;
    const departmentVisits = (await deptGuard.get(`${api}/visits`).expect(200))
      .body.items;
    expect(
      gateVisits.find((item: { id: string }) => item.id === visit.id)
        ?.displayStatus,
    ).toBe('OVERSTAY');
    expect(
      departmentVisits.find((item: { id: string }) => item.id === visit.id)
        ?.displayStatus,
    ).toBe('OVERSTAY');
    const meetingStatusFilter = (
      await gateGuard
        .get(`${api}/visits?status=MEETING_IN_PROGRESS`)
        .expect(200)
    ).body.items;
    expect(
      meetingStatusFilter.some((item: { id: string }) => item.id === visit.id),
    ).toBe(false);
    const overstayStatusFilter = (
      await deptGuard.get(`${api}/visits?status=OVERSTAY`).expect(200)
    ).body.items;
    expect(
      overstayStatusFilter.some((item: { id: string }) => item.id === visit.id),
    ).toBe(true);

    await fixtures.prisma.visitDepartmentAccess.update({
      where: { id: activeAccess.id },
      data: { expectedDepartureAt: new Date(Date.now() + 3_600_000) },
    });
    const completed = await host
      .post(`${api}/visits/meetings/scan`)
      .send({ token })
      .expect(201);
    expect(completed.body.displayStatus).toBe('INSIDE_DEPARTMENT');
  });

  it('runs the extension approval without main gate approval', async () => {
    const visit = (await host.get(`${api}/visits?scope=host`).expect(200)).body
      .items[0];
    const response = await host
      .post(`${api}/visits/${visit.id}/extensions`)
      .send({
        departmentAccessId: visit.departmentAccesses[0].id,
        requestedDepartureAt: new Date(
          Date.now() + 3 * 3_600_000,
        ).toISOString(),
        reason: 'Experiment needs more time',
      });
    if (response.status !== 201) {
      throw new Error(
        `extension request failed: ${JSON.stringify(response.body)}`,
      );
    }
    const request = response;
    expect(request.body.requiresMainGateApproval).toBe(false);
    const hostRequests = await host
      .get(`${api}/visits/requests/extensions`)
      .expect(200);
    expect(
      hostRequests.body.find(
        (item: { id: string }) => item.id === request.body.id,
      ),
    ).toMatchObject({
      isRequester: true,
      canApprove: false,
      canReject: false,
      status: 'PENDING_APPROVAL',
    });
    const departmentGuardRequests = await deptGuard
      .get(`${api}/visits/requests/extensions`)
      .expect(200);
    expect(
      departmentGuardRequests.body.find(
        (item: { id: string }) => item.id === request.body.id,
      ),
    ).toMatchObject({
      canApprove: true,
      canReject: true,
      status: 'PENDING_APPROVAL',
    });
    const pending = await hod
      .get(`${api}/visits/requests/extensions`)
      .expect(200);
    expect(
      pending.body.some(
        (item: { id: string; canApprove: boolean; canReject: boolean }) =>
          item.id === request.body.id && item.canApprove && item.canReject,
      ),
    ).toBe(true);

    const decided = await hod
      .post(`${api}/visits/extensions/${request.body.id}/approve`)
      .send({})
      .expect(201);
    expect(decided.body.awaitingMainGateApproval).toBe(false);
    const noLongerPending = await hod
      .get(`${api}/visits/requests/extensions`)
      .expect(200);
    expect(
      noLongerPending.body.find(
        (item: { id: string }) => item.id === request.body.id,
      ),
    ).toMatchObject({
      status: 'APPROVED',
      canApprove: false,
      canReject: false,
      decisionBy: {
        id: fixtures.users.hod.id,
        role: 'Department HOD',
      },
    });

    const refreshed = (await host.get(`${api}/visits/${visit.id}`).expect(200))
      .body;
    expect(refreshed.departmentAccesses[0].expectedDepartureAt).toBe(
      request.body.requestedDepartureAt,
    );
  });

  it('lets department and main gate reviewers independently approve a conflicting extension', async () => {
    const visit = (await host.get(`${api}/visits?scope=host`).expect(200)).body
      .items[0];
    const request = await host
      .post(`${api}/visits/${visit.id}/extensions`)
      .send({
        departmentAccessId: visit.departmentAccesses[0].id,
        requestedDepartureAt: new Date(
          Date.now() + 10 * 3_600_000,
        ).toISOString(),
        reason: 'Extended experiment',
      })
      .expect(201);
    expect(request.body.requiresMainGateApproval).toBe(true);
    const pendingDepartmentReview = await hod
      .get(`${api}/visits/requests/extensions`)
      .expect(200);
    expect(
      pendingDepartmentReview.body.some(
        (item: { id: string; canApprove: boolean; canReject: boolean }) =>
          item.id === request.body.id && item.canApprove && item.canReject,
      ),
    ).toBe(true);

    const departmentGuardRequests = await deptGuard
      .get(`${api}/visits/requests/extensions`)
      .expect(200);
    expect(
      departmentGuardRequests.body.some(
        (item: { id: string; canApprove: boolean; canReject: boolean }) =>
          item.id === request.body.id && item.canApprove && item.canReject,
      ),
    ).toBe(true);

    const pendingMainGateReview = await gateGuard
      .get(`${api}/visits/requests/extensions`)
      .expect(200);
    expect(
      pendingMainGateReview.body.some(
        (item: { id: string; canApprove: boolean; canReject: boolean }) =>
          item.id === request.body.id && item.canApprove && item.canReject,
      ),
    ).toBe(true);

    const departmentDecision = await hod
      .post(`${api}/visits/extensions/${request.body.id}/approve`)
      .send({})
      .expect(201);
    expect(departmentDecision.body.awaitingMainGateApproval).toBe(false);
    const completedMainGateReview = await gateGuard
      .get(`${api}/visits/requests/extensions`)
      .expect(200);
    expect(
      completedMainGateReview.body.find(
        (item: {
          id: string;
          status: string;
          canApprove: boolean;
          canReject: boolean;
        }) => item.id === request.body.id,
      ),
    ).toMatchObject({
      status: 'APPROVED',
      canApprove: false,
      canReject: false,
    });

    const refreshed = (await host.get(`${api}/visits/${visit.id}`).expect(200))
      .body;
    expect(new Date(refreshed.expectedDepartureAt).getTime()).toBe(
      new Date(request.body.requestedDepartureAt).getTime(),
    );
  });

  it('lets the main gate independently approve a conflicting extension', async () => {
    const visit = (await host.get(`${api}/visits?scope=host`).expect(200)).body
      .items[0];
    const request = await host
      .post(`${api}/visits/${visit.id}/extensions`)
      .send({
        departmentAccessId: visit.departmentAccesses[0].id,
        requestedDepartureAt: new Date(
          Date.now() + 14 * 3_600_000,
        ).toISOString(),
        reason: 'Main gate review is needed',
      })
      .expect(201);
    expect(request.body.requiresMainGateApproval).toBe(true);

    await gateGuard
      .post(`${api}/visits/extensions/${request.body.id}/approve`)
      .send({})
      .expect(201);

    const history = await hod
      .get(`${api}/visits/requests/extensions`)
      .expect(200);
    expect(
      history.body.find((item: { id: string }) => item.id === request.body.id),
    ).toMatchObject({
      status: 'APPROVED',
      decisionBy: {
        id: fixtures.users.gateGuard.id,
        role: 'Main Gate',
      },
    });
  });

  it('lets a relevant reviewer reject and keeps the decision in extension history', async () => {
    const visit = (await host.get(`${api}/visits?scope=host`).expect(200)).body
      .items[0];
    const request = await host
      .post(`${api}/visits/${visit.id}/extensions`)
      .send({
        departmentAccessId: visit.departmentAccesses[0].id,
        requestedDepartureAt: new Date(
          Date.now() + 36 * 3_600_000,
        ).toISOString(),
        reason: 'Additional work requires more time',
      })
      .expect(201);

    await hodTwo
      .post(`${api}/visits/extensions/${request.body.id}/reject`)
      .send({})
      .expect(403);
    await gateGuard
      .post(`${api}/visits/extensions/${request.body.id}/reject`)
      .send({})
      .expect(201);
    const history = await gateGuard
      .get(`${api}/visits/requests/extensions`)
      .expect(200);
    expect(
      history.body.find((item: { id: string }) => item.id === request.body.id),
    ).toMatchObject({
      status: 'REJECTED',
      canApprove: false,
      canReject: false,
    });
  });

  it('records department exit without completing the visit', async () => {
    const visit = (
      await gateGuard.get(`${api}/visits`).expect(200)
    ).body.items.find(
      (item: {
        status: string;
        departmentAccesses: Array<{ status: string }>;
      }) =>
        item.status === 'CHECKED_IN' &&
        item.departmentAccesses.some((access) => access.status === 'INSIDE'),
    );
    if (!visit) throw new Error('Expected a visitor inside the department');
    const expiredAt = new Date(Date.now() - 60_000);
    await fixtures.prisma.visit.update({
      where: { id: visit.id },
      data: { expectedDepartureAt: expiredAt },
    });
    await fixtures.prisma.visitDepartmentAccess.update({
      where: { id: visit.departmentAccesses[0].id },
      data: { expectedDepartureAt: expiredAt },
    });
    const exited = await deptGuard
      .post(
        `${api}/visits/department-access/${visit.departmentAccesses[0].id}/exit`,
      )
      .send({ locationId: fixtures.departmentGateId })
      .expect(201);
    expect(exited.body.departmentAccesses[0].status).toBe('EXITED');
    expect(exited.body.status).toBe('CHECKED_IN');
    expect(exited.body.displayStatus).toBe('DEPARTMENT_EXITED');

    const hostView = await host.get(`${api}/visits/${visit.id}`).expect(200);
    expect(hostView.body.displayStatus).toBe('OVERSTAY');
    const departmentOverstays = await deptGuard
      .get(`${api}/visits?status=OVERSTAY`)
      .expect(200);
    expect(
      departmentOverstays.body.items.some(
        (item: { id: string }) => item.id === visit.id,
      ),
    ).toBe(false);
  });

  it('completes the final main gate checkout', async () => {
    const visit = (await gateGuard.get(`${api}/visits`).expect(200)).body
      .items[0];
    const checkedOut = await gateGuard
      .post(`${api}/visits/${visit.id}/checkout`)
      .send({})
      .expect(201);
    expect(checkedOut.body.status).toBe('COMPLETED');
    expect(checkedOut.body.checkedOutAt).toBeTruthy();
    expect(checkedOut.body.exitGateLocation.id).toBe(fixtures.mainGateId);

    await gateGuard
      .post(`${api}/visits/${visit.id}/checkout`)
      .send({})
      .expect(409);
  });

  it('keeps the full activity history', async () => {
    const [visit] = (await gateGuard.get(`${api}/visits`).expect(200)).body
      .items as Array<{
      id: string;
    }>;
    const activity = await gateGuard
      .get(`${api}/visits/${visit.id}/activity`)
      .expect(200);
    const events = activity.body.map(
      (item: { eventType: string }) => item.eventType,
    );
    expect(events).toEqual(
      expect.arrayContaining([
        'visit.requested',
        'visit.approved',
        'visit.checked_in',
        'visit.department.entry',
        'visit.meeting.started',
        'visit.meeting.completed',
        'visit.extension.approved',
        'visit.department.exit',
        'visit.checked_out',
      ]),
    );
  });

  it('blocks checkout while the visitor is still inside a department', async () => {
    const visit = await createWalkIn();
    await host.post(`${api}/visits/${visit.id}/approve`).expect(201);
    await gateGuard
      .post(`${api}/visits/${visit.id}/checkin`)
      .attach('photo', Buffer.from('fake-jpeg-binary'), {
        filename: 'visitor.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);
    await deptGuard
      .post(
        `${api}/visits/department-access/${visit.departmentAccesses[0].id}/entry`,
      )
      .send({
        locationId: fixtures.departmentGateId,
        expectedDepartureAt: new Date(Date.now() + 3_600_000).toISOString(),
      })
      .expect(201);

    const blocked = await gateGuard
      .post(`${api}/visits/${visit.id}/checkout`)
      .send({})
      .expect(409);
    expect(blocked.body.blockers[0]).toContain('still inside');
  });

  it('lets the host reject and the cleanup job remove the request after an hour', async () => {
    const visit = await createWalkIn();
    await host
      .post(`${api}/visits/${visit.id}/reject`)
      .send({ reason: 'Host is not available today' })
      .expect(201);

    const stillThere = await host.get(`${api}/visits/${visit.id}`).expect(200);
    expect(stillThere.body.status).toBe('REJECTED');
    expect(stillThere.body.rejectionReason).toBe('Host is not available today');

    // Run the cleanup as if an hour had passed.
    const { VisitJobsService } =
      await import('../src/modules/visits/visit-jobs.service.js');
    const jobs = app.get(VisitJobsService);
    const result = await jobs.runOnce(new Date(Date.now() + 2 * 3_600_000));
    expect(result.cleaned).toBeGreaterThanOrEqual(1);

    await host.get(`${api}/visits/${visit.id}`).expect(404);
    const audit = await fixtures.prisma.auditLog.findFirst({
      where: { action: 'visit.rejected.cleanup', entityId: visit.id },
    });
    expect(audit).not.toBeNull();
  });

  it('shows department visitors to the department guard only', async () => {
    const deptList = await deptGuard.get(`${api}/visits`).expect(200);
    const ids = deptList.body.items.map((item: { id: string }) => item.id);
    expect(ids.length).toBeGreaterThan(0);

    const otherGuardList = await otherDeptGuard
      .get(`${api}/visits`)
      .expect(200);
    expect(otherGuardList.body.items).toHaveLength(0);
  });

  it('lets the HOD approve access to another department for the visitor', async () => {
    const visit = (
      await host.get(`${api}/visits?scope=host`).expect(200)
    ).body.items.find(
      (item: { displayStatus: string }) =>
        item.displayStatus === 'INSIDE_DEPARTMENT',
    );
    expect(visit).toBeTruthy();

    const link = await host
      .post(`${api}/visits/${visit.id}/access-link`)
      .expect(201);
    expect(link.body.url).toContain('/visit-access/');
    const token = (link.body.url as string).split('/visit-access/')[1];

    const info = await request(app.getHttpServer())
      .get(`${api}/public/visit-access/${token}`)
      .expect(200);
    expect(info.body.visitNumber).toBe(visit.visitNumber);
    expect(
      info.body.hosts.some(
        (host: { id: string; departmentIds: string[] }) =>
          host.id === fixtures.users.hodSecondDepartment.id &&
          host.departmentIds.includes(fixtures.otherDepartmentId),
      ),
    ).toBe(true);

    const submitted = await request(app.getHttpServer())
      .post(`${api}/public/visit-access/${token}`)
      .send({
        departmentId: fixtures.otherDepartmentId,
        locationId: fixtures.otherDepartmentGateId,
        hostUserId: fixtures.users.otherHost.id,
        purpose: 'Second department discussion',
        expectedDepartureAt: new Date(Date.now() + 3_600_000).toISOString(),
        returnToOriginal: true,
      })
      .expect(201);

    const pending = (await host.get(`${api}/visits/${visit.id}`).expect(200))
      .body.departmentAccesses as Array<{ id: string; status: string }>;
    expect(pending.some((access) => access.status === 'PENDING_APPROVAL')).toBe(
      true,
    );

    const hodVisits = await hodTwo.get(`${api}/visits`).expect(200);
    expect(
      hodVisits.body.items.some((item: { id: string }) => item.id === visit.id),
    ).toBe(true);
    await hodTwo.get(`${api}/visits/${visit.id}`).expect(200);
    const pendingRequests = await hodTwo
      .get(`${api}/visits/requests/department-access`)
      .expect(200);
    expect(
      pendingRequests.body.some(
        (item: { id: string; approvalStage: string }) =>
          item.id === submitted.body.accessId &&
          item.approvalStage === 'DEPARTMENT',
      ),
    ).toBe(true);
    const originalDepartmentRequests = await hod
      .get(`${api}/visits/requests/department-access`)
      .expect(200);
    expect(
      originalDepartmentRequests.body.some(
        (item: { id: string }) => item.id === submitted.body.accessId,
      ),
    ).toBe(false);
    await deptGuard
      .post(
        `${api}/visits/department-access/${submitted.body.accessId}/decision`,
      )
      .send({ decision: 'REJECT' })
      .expect(403);

    await hodTwo
      .post(
        `${api}/visits/department-access/${submitted.body.accessId}/decision`,
      )
      .send({ decision: 'APPROVE' })
      .expect(201);

    const approved = (await host.get(`${api}/visits/${visit.id}`).expect(200))
      .body.departmentAccesses as Array<{ id: string; status: string }>;
    expect(
      approved.find((access) => access.id === submitted.body.accessId)?.status,
    ).toBe('APPROVED');
    const reviewedRequests = await hodTwo
      .get(`${api}/visits/requests/department-access`)
      .expect(200);
    expect(
      reviewedRequests.body.some(
        (item: { id: string }) => item.id === submitted.body.accessId,
      ),
    ).toBe(false);

    const visitBeforeDepartmentChange = (
      await host.get(`${api}/visits/${visit.id}`).expect(200)
    ).body;
    const originalAccess = visitBeforeDepartmentChange.departmentAccesses.find(
      (access: { isOriginal: boolean; status: string }) =>
        access.isOriginal && access.status === 'INSIDE',
    );
    expect(originalAccess).toBeTruthy();
    await deptGuard
      .post(`${api}/visits/department-access/${originalAccess.id}/exit`)
      .send({ locationId: fixtures.departmentGateId })
      .expect(201);

    const expectedDepartureAt = new Date(
      Date.now() + 30 * 60_000,
    ).toISOString();
    await otherDeptGuard
      .post(`${api}/visits/department-access/${submitted.body.accessId}/entry`)
      .send({
        locationId: fixtures.otherDepartmentGateId,
        expectedDepartureAt,
      })
      .expect(201);
    const temporaryExit = await otherDeptGuard
      .post(`${api}/visits/department-access/${submitted.body.accessId}/exit`)
      .send({
        locationId: fixtures.otherDepartmentGateId,
        allowReentry: true,
      })
      .expect(201);
    expect(
      temporaryExit.body.departmentAccesses.find(
        (access: { id: string }) => access.id === submitted.body.accessId,
      ).allowReentry,
    ).toBe(true);

    const returned = await otherDeptGuard
      .post(`${api}/visits/department-access/${submitted.body.accessId}/entry`)
      .send({
        locationId: fixtures.otherDepartmentGateId,
        expectedDepartureAt,
      })
      .expect(201);
    expect(returned.body.id).toBe(visit.id);
    expect(
      returned.body.departmentAccesses.find(
        (access: { id: string }) => access.id === submitted.body.accessId,
      ).allowReentry,
    ).toBe(false);
    expect(
      returned.body.departmentAccesses.filter(
        (access: { department: { id: string } }) =>
          access.department.id === fixtures.otherDepartmentId,
      ),
    ).toHaveLength(2);

    const laterAccess = returned.body.departmentAccesses.find(
      (access: { department: { id: string }; status: string }) =>
        access.department.id === fixtures.otherDepartmentId &&
        access.status === 'INSIDE',
    );
    await otherDeptGuard
      .post(`${api}/visits/department-access/${laterAccess.id}/exit`)
      .send({ locationId: fixtures.otherDepartmentGateId })
      .expect(201);
    await otherDeptGuard
      .post(`${api}/visits/department-access/${laterAccess.id}/entry`)
      .send({
        locationId: fixtures.otherDepartmentGateId,
        expectedDepartureAt,
      })
      .expect(409);

    const visitAfterOtherDepartmentExit = (
      await host.get(`${api}/visits/${visit.id}`).expect(200)
    ).body;
    expect(
      visitAfterOtherDepartmentExit.departmentAccesses.find(
        (access: { id: string }) => access.id === originalAccess.id,
      ).allowReentry,
    ).toBe(true);
    const originalDepartmentReturn = await deptGuard
      .post(`${api}/visits/department-access/${originalAccess.id}/entry`)
      .send({
        locationId: fixtures.departmentGateId,
        expectedDepartureAt,
      })
      .expect(201);
    expect(originalDepartmentReturn.body.id).toBe(visit.id);
    expect(
      originalDepartmentReturn.body.departmentAccesses.find(
        (access: { id: string }) => access.id === originalAccess.id,
      ).allowReentry,
    ).toBe(false);
    const returnedOriginalAccess =
      originalDepartmentReturn.body.departmentAccesses.find(
        (access: { department: { id: string }; status: string }) =>
          access.department.id === fixtures.departmentId &&
          access.status === 'INSIDE',
      );
    await deptGuard
      .post(`${api}/visits/department-access/${returnedOriginalAccess.id}/exit`)
      .send({ locationId: fixtures.departmentGateId })
      .expect(201);
    await deptGuard
      .post(
        `${api}/visits/department-access/${returnedOriginalAccess.id}/entry`,
      )
      .send({
        locationId: fixtures.departmentGateId,
        expectedDepartureAt,
      })
      .expect(409);
  });

  it('stores a normalised vehicle number and ID number for a two wheeler arrival', async () => {
    const created = await gateGuard
      .post(`${api}/visits`)
      .send({
        mainGateLocationId: fixtures.mainGateId,
        visitorName: 'Two Wheeler Visitor',
        visitorEmail,
        visitorPhone,
        visitorIdType: 'PAN',
        visitorIdNumber: 'abcde1234f',
        hostUserId: fixtures.users.host.id,
        destinationLocationId: fixtures.destinationId,
        purpose: 'Two wheeler arrival check',
        expectedDepartureAt: new Date(Date.now() + 3_600_000).toISOString(),
        arrivalMode: 'TWO_WHEELER',
        vehicleNumber: 'pb65ab1234',
      })
      .expect(201);

    expect(created.body.vehicleNumber).toBe('PB65AB1234');
    expect(created.body.visitorIdType).toBe('PAN');
    expect(created.body.visitorIdNumber).toBe('ABCDE1234F');
  });

  it('shows department visits to the HOD and lets them approve a pending visit', async () => {
    const visit = await createWalkIn();
    const list = await hod.get(`${api}/visits`).expect(200);
    expect(
      list.body.items.some((item: { id: string }) => item.id === visit.id),
    ).toBe(true);
    await hod.get(`${api}/visits/${visit.id}`).expect(200);
    const approved = await hod
      .post(`${api}/visits/${visit.id}/approve`)
      .expect(201);
    expect(approved.body.status).toBe('APPROVED');
    expect(approved.body.approvedBy.id).toBe(fixtures.users.hod.id);
  });
});
