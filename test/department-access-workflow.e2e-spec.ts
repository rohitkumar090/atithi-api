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
const PREFIX = 'dept.access.e2e.';
const CODE_PREFIX = 'DEPT_ACCESS_E2E_';

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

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
  dept1Id: string;
  dept1GateId: string;
  dept1OfficeId: string;
  dept2Id: string;
  dept2GateId: string;
  dept2OfficeId: string;
  dept3Id: string;
  dept3GateId: string;
  dept3OfficeId: string;
  dept4Id: string;
  dept4GateId: string;
  dept4OfficeId: string;
  users: Record<
    | 'host1'
    | 'host2'
    | 'host3'
    | 'host4'
    | 'hod2'
    | 'hod3'
    | 'hod4'
    | 'gateGuard'
    | 'dept1Guard'
    | 'dept2Guard'
    | 'dept3Guard'
    | 'dept4Guard',
    { id: string; email: string; fullName: string }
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

  const upsertDepartment = (code: string, name: string) =>
    prisma.department.upsert({
      where: { organizationId_code: { organizationId: organization.id, code } },
      create: { organizationId: organization.id, code, name },
      update: { isActive: true, deletedAt: null },
    });

  const dept1 = await upsertDepartment(`${CODE_PREFIX}D1`, 'E2E Dept One');
  const dept2 = await upsertDepartment(`${CODE_PREFIX}D2`, 'E2E Dept Two');
  const dept3 = await upsertDepartment(`${CODE_PREFIX}D3`, 'E2E Dept Three');
  const dept4 = await upsertDepartment(`${CODE_PREFIX}D4`, 'E2E Dept Four');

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
    `${CODE_PREFIX}MAIN_GATE`,
    'E2E Main Gate',
    mainGateType.id,
    null,
  );
  const dept1Gate = await upsertLocation(
    `${CODE_PREFIX}D1_GATE`,
    'E2E Dept 1 Gate',
    gateType.id,
    dept1.id,
  );
  const dept1Office = await upsertLocation(
    `${CODE_PREFIX}D1_OFFICE`,
    'E2E Dept 1 Office',
    officeType.id,
    dept1.id,
  );
  const dept2Gate = await upsertLocation(
    `${CODE_PREFIX}D2_GATE`,
    'E2E Dept 2 Gate',
    gateType.id,
    dept2.id,
  );
  const dept2Office = await upsertLocation(
    `${CODE_PREFIX}D2_OFFICE`,
    'E2E Dept 2 Office',
    officeType.id,
    dept2.id,
  );
  const dept3Gate = await upsertLocation(
    `${CODE_PREFIX}D3_GATE`,
    'E2E Dept 3 Gate',
    gateType.id,
    dept3.id,
  );
  const dept3Office = await upsertLocation(
    `${CODE_PREFIX}D3_OFFICE`,
    'E2E Dept 3 Office',
    officeType.id,
    dept3.id,
  );
  const dept4Gate = await upsertLocation(
    `${CODE_PREFIX}D4_GATE`,
    'E2E Dept 4 Gate',
    gateType.id,
    dept4.id,
  );
  const dept4Office = await upsertLocation(
    `${CODE_PREFIX}D4_OFFICE`,
    'E2E Dept 4 Office',
    officeType.id,
    dept4.id,
  );

  const passwordHash = await hashPassword(PASSWORD);
  const makeUser = async (
    key: string,
    fullName: string,
    roleCode: string,
    scope: { locationId?: string; departmentId?: string },
    employeeDepartmentId?: string,
  ) => {
    const email = `${PREFIX}${key.toLowerCase()}@example.com`;
    const user = await prisma.user.upsert({
      where: { emailNormalized: email },
      create: {
        organizationId: organization.id,
        email,
        emailNormalized: email,
        fullName,
        passwordHash,
        status: 'ACTIVE',
        mustChangePassword: false,
        emailVerifiedAt: new Date(),
      },
      update: {
        fullName,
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
          designation: 'Staff',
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
    return { id: user.id, email, fullName };
  };

  const users = {
    host1: await makeUser('host1', 'Host One', 'EMPLOYEE', {}, dept1.id),
    host2: await makeUser('host2', 'Host Two', 'EMPLOYEE', {}, dept2.id),
    host3: await makeUser('host3', 'Host Three', 'EMPLOYEE', {}, dept3.id),
    host4: await makeUser('host4', 'Host Four', 'EMPLOYEE', {}, dept4.id),
    hod2: await makeUser('hod2', 'HOD Two', 'HOD', {}),
    hod3: await makeUser('hod3', 'HOD Three', 'HOD', {}),
    hod4: await makeUser('hod4', 'HOD Four', 'HOD', {}),
    gateGuard: await makeUser('gateGuard', 'Main Gate Guard', 'MAIN_GATE_GUARD', {
      locationId: mainGate.id,
    }),
    dept1Guard: await makeUser(
      'dept1Guard',
      'Dept 1 Guard',
      'DEPARTMENT_GATE_GUARD',
      { locationId: dept1Gate.id },
    ),
    dept2Guard: await makeUser(
      'dept2Guard',
      'Dept 2 Guard',
      'DEPARTMENT_GATE_GUARD',
      { locationId: dept2Gate.id },
    ),
    dept3Guard: await makeUser(
      'dept3Guard',
      'Dept 3 Guard',
      'DEPARTMENT_GATE_GUARD',
      { locationId: dept3Gate.id },
    ),
    dept4Guard: await makeUser(
      'dept4Guard',
      'Dept 4 Guard',
      'DEPARTMENT_GATE_GUARD',
      { locationId: dept4Gate.id },
    ),
  };

  await prisma.department.update({
    where: { id: dept2.id },
    data: { headUserId: users.hod2.id },
  });
  await prisma.department.update({
    where: { id: dept3.id },
    data: { headUserId: users.hod3.id },
  });
  await prisma.department.update({
    where: { id: dept4.id },
    data: { headUserId: users.hod4.id },
  });

  return {
    prisma,
    organizationId: organization.id,
    mainGateId: mainGate.id,
    dept1Id: dept1.id,
    dept1GateId: dept1Gate.id,
    dept1OfficeId: dept1Office.id,
    dept2Id: dept2.id,
    dept2GateId: dept2Gate.id,
    dept2OfficeId: dept2Office.id,
    dept3Id: dept3.id,
    dept3GateId: dept3Gate.id,
    dept3OfficeId: dept3Office.id,
    dept4Id: dept4.id,
    dept4GateId: dept4Gate.id,
    dept4OfficeId: dept4Office.id,
    users,
  };
}

describe('Department access workflows (e2e)', () => {
  let app: INestApplication<App>;
  let fixtures: Fixtures;
  const outbox: Array<{ to: string; subject: string; text: string }> = [];
  let gateGuard: ReturnType<typeof request.agent>;
  let host1: ReturnType<typeof request.agent>;
  let host2: ReturnType<typeof request.agent>;
  let host3: ReturnType<typeof request.agent>;
  let host4: ReturnType<typeof request.agent>;
  let hod2: ReturnType<typeof request.agent>;
  let hod3: ReturnType<typeof request.agent>;
  let hod4: ReturnType<typeof request.agent>;
  let dept1Guard: ReturnType<typeof request.agent>;
  let dept2Guard: ReturnType<typeof request.agent>;
  let dept3Guard: ReturnType<typeof request.agent>;
  let dept4Guard: ReturnType<typeof request.agent>;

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

  beforeAll(async () => {
    fixtures = await seedFixtures();
    await fixtures.prisma.visit.deleteMany({
      where: { visitorEmail: { startsWith: PREFIX } },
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
      where: { location: { code: { startsWith: CODE_PREFIX } } },
    });

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(EmailService)
      .useValue({
        isConfigured: () => true,
        assertConfigured: () => undefined,
        sendNotification: async (to: string, subject: string, text: string) => {
          outbox.push({ to, subject, text });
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
    host1 = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.host1.email,
    );
    host2 = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.host2.email,
    );
    host3 = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.host3.email,
    );
    host4 = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.host4.email,
    );
    hod2 = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.hod2.email,
    );
    hod3 = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.hod3.email,
    );
    hod4 = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.hod4.email,
    );
    dept1Guard = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.dept1Guard.email,
    );
    dept2Guard = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.dept2Guard.email,
    );
    dept3Guard = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.dept3Guard.email,
    );
    dept4Guard = await login(
      request.agent(app.getHttpServer()),
      fixtures.users.dept4Guard.email,
    );

    const admin = await login(
      request.agent(app.getHttpServer()),
      'admin@admin.com',
      'password',
    );
    for (const [agent, locationId] of [
      [gateGuard, fixtures.mainGateId],
      [dept1Guard, fixtures.dept1GateId],
      [dept2Guard, fixtures.dept2GateId],
      [dept3Guard, fixtures.dept3GateId],
      [dept4Guard, fixtures.dept4GateId],
    ] as const) {
      const payload = await gatePayload(admin, locationId);
      await agent
        .post(`${api}/guard-duty/start`)
        .send({ payload })
        .expect(201);
    }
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
        where: { location: { code: { startsWith: CODE_PREFIX } } },
      });
      await fixtures.prisma.user.deleteMany({
        where: { emailNormalized: { startsWith: PREFIX } },
      });
      await fixtures.prisma.location.deleteMany({
        where: { code: { startsWith: CODE_PREFIX } },
      });
      await fixtures.prisma.department.deleteMany({
        where: { code: { startsWith: CODE_PREFIX } },
      });
      await fixtures.prisma.$disconnect();
    }
    if (app) await app.close();
  });

  it('handles host assignment, guard assignment with approving host, and visitor mail link (host-selected vs HOD)', async () => {
    const visitorEmail = `${PREFIX}visitor@example.com`;
    const created = await gateGuard
      .post(`${api}/visits`)
      .send({
        mainGateLocationId: fixtures.mainGateId,
        visitorName: 'Multi Dept Visitor',
        visitorEmail,
        visitorPhone: '9876543210',
        hostUserId: fixtures.users.host1.id,
        destinationLocationId: fixtures.dept1OfficeId,
        purpose: 'Initial meeting',
        expectedDepartureAt: new Date(Date.now() + 6 * 3_600_000).toISOString(),
        arrivalMode: 'WALKING',
      })
      .expect(201);
    const visitId = created.body.id as string;

    await host1.post(`${api}/visits/${visitId}/approve`).expect(201);
    await gateGuard
      .post(`${api}/visits/${visitId}/checkin`)
      .attach('photo', Buffer.from('fake-jpeg-binary'), {
        filename: 'visitor.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);

    const mailWithLink = outbox.find(
      (entry) =>
        entry.to === visitorEmail && entry.text.includes('/visit-access/'),
    );
    expect(mailWithLink).toBeTruthy();
    const token = mailWithLink!.text.split('/visit-access/')[1].trim();

    // Visitor enters Dept 1 and meets Host 1.
    const origAccessId = created.body.departmentAccesses[0].id as string;
    await dept1Guard
      .post(`${api}/visits/department-access/${origAccessId}/entry`)
      .send({ locationId: fixtures.dept1GateId })
      .expect(201);

    // 1. Current host assigns Dept 2 -> immediately APPROVED with approvedBy = Host One.
    const hostGrant = await host1
      .post(`${api}/visits/${visitId}/department-access/grant`)
      .send({
        departmentId: fixtures.dept2Id,
        locationId: fixtures.dept2OfficeId,
        hostUserId: fixtures.users.host2.id,
        purpose: 'Host assigned Dept 2',
        expectedDepartureAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
      })
      .expect(201);
    expect(hostGrant.body.success).toBe(true);

    const afterHostGrant = (await host1.get(`${api}/visits/${visitId}`).expect(200))
      .body;
    const dept2Access = afterHostGrant.departmentAccesses.find(
      (a: { id: string }) => a.id === hostGrant.body.accessId,
    );
    expect(dept2Access.status).toBe('APPROVED');
    expect(dept2Access.approvedBy).toEqual({
      id: fixtures.users.host1.id,
      fullName: 'Host One',
    });
    expect(dept2Access.host).toEqual({
      id: fixtures.users.host2.id,
      fullName: 'Host Two',
    });

    // Visitor leaves Dept 1 and enters Dept 2 (Host 2 can also view visit and start/end meeting).
    await dept1Guard
      .post(`${api}/visits/department-access/${origAccessId}/exit`)
      .send({ locationId: fixtures.dept1GateId, hostMet: true })
      .expect(201);
    await dept2Guard
      .post(`${api}/visits/department-access/${dept2Access.id}/entry`)
      .send({ locationId: fixtures.dept2GateId })
      .expect(201);

    const host2Detail = await host2.get(`${api}/visits/${visitId}`).expect(200);
    expect(host2Detail.body.id).toBe(visitId);
    const passRecord = await fixtures.prisma.visitPass.findUniqueOrThrow({
      where: { visitId },
    });
    await host2
      .post(`${api}/visits/meetings/scan`)
      .send({ token: passRecord.token })
      .expect(201);
    await host2
      .post(`${api}/visits/meetings/scan`)
      .send({ token: passRecord.token })
      .expect(201);

    // 2. Main Gate Guard grants Dept 3 and puts approving host (Host Three) in approvedBy.
    const guardGrant = await gateGuard
      .post(`${api}/visits/${visitId}/department-access/grant`)
      .send({
        departmentId: fixtures.dept3Id,
        locationId: fixtures.dept3OfficeId,
        hostUserId: fixtures.users.host3.id,
        approvalContactUserId: fixtures.users.host3.id,
        approvalMedium: 'PHONE_CALL',
        purpose: 'Guard assigned Dept 3',
        expectedDepartureAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
      })
      .expect(201);
    const afterGuardGrant = (
      await gateGuard.get(`${api}/visits/${visitId}`).expect(200)
    ).body;
    const dept3Access = afterGuardGrant.departmentAccesses.find(
      (a: { id: string }) => a.id === guardGrant.body.accessId,
    );
    expect(dept3Access.status).toBe('APPROVED');
    expect(dept3Access.approvedBy).toEqual({
      id: fixtures.users.host3.id,
      fullName: 'Host Three',
    });
    expect(dept3Access.approvalContact).toEqual({
      id: fixtures.users.host3.id,
      fullName: 'Host Three',
    });
    expect(dept3Access.requestedBy).toEqual({
      id: fixtures.users.gateGuard.id,
      fullName: 'Main Gate Guard',
    });
    const host3Detail = await host3.get(`${api}/visits/${visitId}`).expect(200);
    expect(host3Detail.body.id).toBe(visitId);

    // Visitor leaves Dept 2 and enters Dept 3.
    await dept2Guard
      .post(`${api}/visits/department-access/${dept2Access.id}/exit`)
      .send({ locationId: fixtures.dept2GateId, hostMet: true })
      .expect(201);
    await dept3Guard
      .post(`${api}/visits/department-access/${dept3Access.id}/entry`)
      .send({ locationId: fixtures.dept3GateId })
      .expect(201);
    await dept3Guard
      .post(`${api}/visits/department-access/${dept3Access.id}/exit`)
      .send({ locationId: fixtures.dept3GateId, hostMet: true })
      .expect(201);

    // 3. Visitor requests Dept 4 from mail link WITH Host Four selected -> goes ONLY to Host Four.
    const publicInfo = await request(app.getHttpServer())
      .get(`${api}/public/visit-access/${token}`)
      .expect(200);
    expect(publicInfo.body.activeDepartmentIds).toEqual([]);

    const visitorReqWithHost = await request(app.getHttpServer())
      .post(`${api}/public/visit-access/${token}`)
      .send({
        departmentId: fixtures.dept4Id,
        locationId: fixtures.dept4OfficeId,
        hostUserId: fixtures.users.host4.id,
        purpose: 'Visitor requested Host Four',
        expectedDepartureAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
      })
      .expect(201);
    const reqWithHostId = visitorReqWithHost.body.accessId as string;

    // HOD4 must NOT see or approve a request routed to Host Four.
    const hod4Pending = await hod4
      .get(`${api}/visits/requests/department-access`)
      .expect(200);
    expect(
      hod4Pending.body.some((item: { id: string }) => item.id === reqWithHostId),
    ).toBe(false);
    await hod4
      .post(`${api}/visits/department-access/${reqWithHostId}/decision`)
      .send({ decision: 'APPROVE' })
      .expect(403);

    // Host Four sees the request, can view visit details, sees actionable notification, and approves it.
    const host4Pending = await host4
      .get(`${api}/visits/requests/department-access`)
      .expect(200);
    expect(
      host4Pending.body.some(
        (item: { id: string; approvalStage: string }) =>
          item.id === reqWithHostId && item.approvalStage === 'DEPARTMENT',
      ),
    ).toBe(true);
    await host4.get(`${api}/visits/${visitId}`).expect(200);

    const host4NotifsBefore = await host4.get(`${api}/notifications`).expect(200);
    expect(
      host4NotifsBefore.body.some(
        (n: { entityId: string; actionable: boolean }) =>
          n.entityId === reqWithHostId && n.actionable === true,
      ),
    ).toBe(true);

    await host4
      .post(`${api}/visits/department-access/${reqWithHostId}/decision`)
      .send({ decision: 'APPROVE' })
      .expect(201);

    const host4NotifsAfter = await host4.get(`${api}/notifications`).expect(200);
    expect(
      host4NotifsAfter.body.some(
        (n: { entityId: string; actionable: boolean }) =>
          n.entityId === reqWithHostId && n.actionable === false,
      ),
    ).toBe(true);

    const afterHost4Approve = (
      await host4.get(`${api}/visits/${visitId}`).expect(200)
    ).body;
    const dept4AccessApproved = afterHost4Approve.departmentAccesses.find(
      (a: { id: string }) => a.id === reqWithHostId,
    );
    expect(dept4AccessApproved.status).toBe('APPROVED');
    expect(dept4AccessApproved.approvedBy).toEqual({
      id: fixtures.users.host4.id,
      fullName: 'Host Four',
    });

    // Visitor enters and exits Dept 4.
    await dept4Guard
      .post(`${api}/visits/department-access/${reqWithHostId}/entry`)
      .send({ locationId: fixtures.dept4GateId })
      .expect(201);
    await dept4Guard
      .post(`${api}/visits/department-access/${reqWithHostId}/exit`)
      .send({ locationId: fixtures.dept4GateId, hostMet: true })
      .expect(201);

    // 4. Visitor requests Dept 2 again WITHOUT selecting a host -> goes to HOD Two, who approves.
    const visitorReqWithoutHost = await request(app.getHttpServer())
      .post(`${api}/public/visit-access/${token}`)
      .send({
        departmentId: fixtures.dept2Id,
        locationId: fixtures.dept2OfficeId,
        purpose: 'Visitor requested Dept 2 without host',
        expectedDepartureAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
      })
      .expect(201);
    const reqWithoutHostId = visitorReqWithoutHost.body.accessId as string;

    // Host Two must NOT see or approve a request without a selected host; HOD Two must!
    const host2Pending = await host2
      .get(`${api}/visits/requests/department-access`)
      .expect(200);
    expect(
      host2Pending.body.some(
        (item: { id: string }) => item.id === reqWithoutHostId,
      ),
    ).toBe(false);
    await host2
      .post(`${api}/visits/department-access/${reqWithoutHostId}/decision`)
      .send({ decision: 'APPROVE' })
      .expect(403);

    const hod2Pending = await hod2
      .get(`${api}/visits/requests/department-access`)
      .expect(200);
    expect(
      hod2Pending.body.some(
        (item: { id: string; approvalStage: string }) =>
          item.id === reqWithoutHostId && item.approvalStage === 'DEPARTMENT',
      ),
    ).toBe(true);

    // Wrong HOD (HOD 3) cannot approve Dept 2 request.
    await hod3
      .post(`${api}/visits/department-access/${reqWithoutHostId}/decision`)
      .send({ decision: 'APPROVE' })
      .expect(403);

    // HOD Two approves -> visitor gets Dept 2 access with approvedBy = HOD Two.
    await hod2
      .post(`${api}/visits/department-access/${reqWithoutHostId}/decision`)
      .send({ decision: 'APPROVE' })
      .expect(201);

    const afterHod2Approve = (
      await hod2.get(`${api}/visits/${visitId}`).expect(200)
    ).body;
    const dept2SecondAccess = afterHod2Approve.departmentAccesses.find(
      (a: { id: string }) => a.id === reqWithoutHostId,
    );
    expect(dept2SecondAccess.status).toBe('APPROVED');
    expect(dept2SecondAccess.approvedBy).toEqual({
      id: fixtures.users.hod2.id,
      fullName: 'HOD Two',
    });

    // Visitor enters and exits Dept 2 on the HOD-approved access, then checks out at Main Gate.
    await dept2Guard
      .post(`${api}/visits/department-access/${reqWithoutHostId}/entry`)
      .send({ locationId: fixtures.dept2GateId })
      .expect(201);
    await dept2Guard
      .post(`${api}/visits/department-access/${reqWithoutHostId}/exit`)
      .send({ locationId: fixtures.dept2GateId, hostMet: true })
      .expect(201);

    const checkedOut = await gateGuard
      .post(`${api}/visits/${visitId}/checkout`)
      .send({})
      .expect(201);
    expect(checkedOut.body.status).toBe('COMPLETED');

    // Mail link stops working after checkout.
    await request(app.getHttpServer())
      .get(`${api}/public/visit-access/${token}`)
      .expect(409);
  });

  it('allows guard to record current host as approvedBy and lets selected host reject a mail-link request', async () => {
    const visitorEmail = `${PREFIX}visitor2@example.com`;
    const created = await gateGuard
      .post(`${api}/visits`)
      .send({
        mainGateLocationId: fixtures.mainGateId,
        visitorName: 'Reject Flow Visitor',
        visitorEmail,
        visitorPhone: '9876543211',
        hostUserId: fixtures.users.host1.id,
        destinationLocationId: fixtures.dept1OfficeId,
        purpose: 'Initial meeting two',
        expectedDepartureAt: new Date(Date.now() + 6 * 3_600_000).toISOString(),
        arrivalMode: 'WALKING',
      })
      .expect(201);
    const visitId = created.body.id as string;

    await host1.post(`${api}/visits/${visitId}/approve`).expect(201);
    await gateGuard
      .post(`${api}/visits/${visitId}/checkin`)
      .attach('photo', Buffer.from('fake-jpeg-binary'), {
        filename: 'visitor2.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);

    const mailWithLink = outbox.find(
      (entry) =>
        entry.to === visitorEmail && entry.text.includes('/visit-access/'),
    );
    expect(mailWithLink).toBeTruthy();
    const token = mailWithLink!.text.split('/visit-access/')[1].trim();

    // Guard assigns Dept 2 using current visit host (Host One) as approving host via EMAIL.
    const guardWithCurrentHost = await gateGuard
      .post(`${api}/visits/${visitId}/department-access/grant`)
      .send({
        departmentId: fixtures.dept2Id,
        locationId: fixtures.dept2OfficeId,
        approvalContactUserId: fixtures.users.host1.id,
        approvalMedium: 'EMAIL',
        purpose: 'Guard recorded approval from current host',
        expectedDepartureAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
      })
      .expect(201);

    const detailAfterGuard = (
      await gateGuard.get(`${api}/visits/${visitId}`).expect(200)
    ).body;
    const dept2ByGuard = detailAfterGuard.departmentAccesses.find(
      (a: { id: string }) => a.id === guardWithCurrentHost.body.accessId,
    );
    expect(dept2ByGuard.status).toBe('APPROVED');
    expect(dept2ByGuard.approvedBy).toEqual({
      id: fixtures.users.host1.id,
      fullName: 'Host One',
    });

    // Visitor requests Dept 3 with Host Three selected, and Host Three rejects it.
    const req = await request(app.getHttpServer())
      .post(`${api}/public/visit-access/${token}`)
      .send({
        departmentId: fixtures.dept3Id,
        locationId: fixtures.dept3OfficeId,
        hostUserId: fixtures.users.host3.id,
        purpose: 'Visitor asks Host Three',
        expectedDepartureAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
      })
      .expect(201);

    await host3
      .post(`${api}/visits/department-access/${req.body.accessId}/decision`)
      .send({ decision: 'REJECT', reason: 'Host is unavailable' })
      .expect(201);

    const afterReject = (
      await host3.get(`${api}/visits/${visitId}`).expect(200)
    ).body;
    const rejectedAccess = afterReject.departmentAccesses.find(
      (a: { id: string }) => a.id === req.body.accessId,
    );
    expect(rejectedAccess.status).toBe('REJECTED');
    expect(rejectedAccess.rejectedBy).toEqual({
      id: fixtures.users.host3.id,
      fullName: 'Host Three',
    });
  });
});
