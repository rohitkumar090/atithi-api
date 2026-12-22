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
import { GuardDutyJobsService } from '../src/modules/guard-duty/guard-duty-jobs.service.js';

const scrypt = promisify(callbackScrypt);
const PASSWORD = 'Guard@12345';
const PREFIX = 'guard.demo.';
const databaseUrl = process.env.DATABASE_URL as string;
const api = '/api/v1';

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

interface Fixtures {
  prisma: PrismaClient;
  organizationId: string;
  locations: Record<
    'mainGateA' | 'mainGateB' | 'biologyGate' | 'physicsGate' | 'chemistryGate' | 'biologyOffice' | 'physicsOffice' | 'chemistryOffice',
    string
  >;
  departments: Record<'biology' | 'physics' | 'chemistry', string>;
  users: Record<
    | 'guardA'
    | 'guardB'
    | 'guardC'
    | 'bioGuard'
    | 'multiGuard'
    | 'hostBio'
    | 'hostPhysics'
    | 'hostChemistry',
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
  const departmentGateType = await locationType('DEPARTMENT_GATE');
  const officeType = await locationType('OFFICE');

  const department = (code: string, name: string) =>
    prisma.department.upsert({
      where: { organizationId_code: { organizationId: organization.id, code } },
      create: { organizationId: organization.id, code, name },
      update: { isActive: true, deletedAt: null },
    });
  const biology = await department('GUARD_DEMO_BIO', 'Guard Demo Biology');
  const physics = await department('GUARD_DEMO_PHY', 'Guard Demo Physics');
  const chemistry = await department('GUARD_DEMO_CHEM', 'Guard Demo Chemistry');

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

  const mainGateA = await upsertLocation(
    'GUARD_DEMO_MAIN_A',
    'Guard Demo Main Gate A',
    mainGateType.id,
    null,
  );
  const mainGateB = await upsertLocation(
    'GUARD_DEMO_MAIN_B',
    'Guard Demo Main Gate B',
    mainGateType.id,
    null,
  );
  const biologyGate = await upsertLocation(
    'GUARD_DEMO_BIO_GATE',
    'Guard Demo Biology Gate',
    departmentGateType.id,
    biology.id,
  );
  const physicsGate = await upsertLocation(
    'GUARD_DEMO_PHY_GATE',
    'Guard Demo Physics Gate',
    departmentGateType.id,
    physics.id,
  );
  const chemistryGate = await upsertLocation(
    'GUARD_DEMO_CHEM_GATE',
    'Guard Demo Chemistry Gate',
    departmentGateType.id,
    chemistry.id,
  );
  const biologyOffice = await upsertLocation(
    'GUARD_DEMO_BIO_OFFICE',
    'Guard Demo Biology Office',
    officeType.id,
    biology.id,
  );
  const physicsOffice = await upsertLocation(
    'GUARD_DEMO_PHY_OFFICE',
    'Guard Demo Physics Office',
    officeType.id,
    physics.id,
  );
  const chemistryOffice = await upsertLocation(
    'GUARD_DEMO_CHEM_OFFICE',
    'Guard Demo Chemistry Office',
    officeType.id,
    chemistry.id,
  );

  const passwordHash = await hashPassword(PASSWORD);
  const makeUser = async (
    key: keyof Fixtures['users'],
    name: string,
    roleCode: string,
    departmentId?: string,
  ) => {
    const email = `${PREFIX}${key.toLowerCase()}@example.com`;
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
    if (departmentId) {
      await prisma.employeeProfile.upsert({
        where: { userId: user.id },
        create: {
          userId: user.id,
          departmentId,
          designation: 'Host',
        },
        update: { departmentId },
      });
    }
    const roleRecord = await role(roleCode);
    await prisma.userRoleAssignment.upsert({
      where: {
        userId_roleId_scopeKey: {
          userId: user.id,
          roleId: roleRecord.id,
          scopeKey: 'GLOBAL',
        },
      },
      create: {
        userId: user.id,
        roleId: roleRecord.id,
        scopeType: 'GLOBAL',
        scopeKey: 'GLOBAL',
      },
      update: { isActive: true },
    });
    return { id: user.id, email };
  };

  const users = {
    guardA: await makeUser('guardA', 'Guard Demo A', 'MAIN_GATE_GUARD'),
    guardB: await makeUser('guardB', 'Guard Demo B', 'MAIN_GATE_GUARD'),
    guardC: await makeUser('guardC', 'Guard Demo C', 'MAIN_GATE_GUARD'),
    bioGuard: await makeUser('bioGuard', 'Guard Demo Biology', 'DEPARTMENT_GATE_GUARD'),
    multiGuard: await makeUser('multiGuard', 'Guard Demo Multi', 'MULTI_GATE_GUARD'),
    hostBio: await makeUser('hostBio', 'Guard Demo Host Biology', 'EMPLOYEE', biology.id),
    hostPhysics: await makeUser('hostPhysics', 'Guard Demo Host Physics', 'EMPLOYEE', physics.id),
    hostChemistry: await makeUser('hostChemistry', 'Guard Demo Host Chemistry', 'EMPLOYEE', chemistry.id),
  };

  return {
    prisma,
    organizationId: organization.id,
    locations: {
      mainGateA: mainGateA.id,
      mainGateB: mainGateB.id,
      biologyGate: biologyGate.id,
      physicsGate: physicsGate.id,
      chemistryGate: chemistryGate.id,
      biologyOffice: biologyOffice.id,
      physicsOffice: physicsOffice.id,
      chemistryOffice: chemistryOffice.id,
    },
    departments: {
      biology: biology.id,
      physics: physics.id,
      chemistry: chemistry.id,
    },
    users,
  };
}

/** Clears transactional data only, keeping the seeded users and gates. */
async function resetDutyData(fixtures: Fixtures) {
  const prisma = fixtures.prisma;
  const demoUsers = { emailNormalized: { startsWith: PREFIX } };
  await prisma.visit.deleteMany({
    where: { visitorEmail: { startsWith: PREFIX } },
  });
  await prisma.notification.deleteMany({
    where: { recipient: { emailNormalized: { startsWith: PREFIX } } },
  });
  await prisma.guardDutyHandover.deleteMany({
    where: { outgoingGuard: demoUsers },
  });
  await prisma.guardDutyEvent.deleteMany({ where: { guard: demoUsers } });
  await prisma.guardDutySession.deleteMany({ where: { guard: demoUsers } });
  await prisma.guardLocationEligibility.deleteMany({
    where: { guard: demoUsers },
  });
  await prisma.guardAccessProfile.deleteMany({ where: { user: demoUsers } });
  await prisma.locationQrCredential.deleteMany({
    where: { location: { code: { startsWith: 'GUARD_DEMO_' } } },
  });
}

async function cleanupFixtures(fixtures: Fixtures) {
  const prisma = fixtures.prisma;
  const demoUsers = { emailNormalized: { startsWith: PREFIX } };
  await resetDutyData(fixtures);
  await prisma.userRoleAssignment.deleteMany({ where: { user: demoUsers } });
  await prisma.user.deleteMany({ where: demoUsers });
  await prisma.location.deleteMany({
    where: { code: { startsWith: 'GUARD_DEMO_' } },
  });
  await prisma.department.deleteMany({
    where: { code: { startsWith: 'GUARD_DEMO_' } },
  });
}

describe('Guard duty & gate access (e2e)', () => {
  let app: INestApplication<App>;
  let fixtures: Fixtures;
  let admin: ReturnType<typeof request.agent>;
  let guardA: ReturnType<typeof request.agent>;
  let guardB: ReturnType<typeof request.agent>;
  let guardC: ReturnType<typeof request.agent>;
  let bioGuard: ReturnType<typeof request.agent>;
  let multiGuard: ReturnType<typeof request.agent>;
  let hostBio: ReturnType<typeof request.agent>;
  let gates: Record<string, string>;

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

  const generateGateQr = async (locationId: string) => {
    await admin.post(`${api}/locations/${locationId}/qr/generate`).expect(201);
    const credential = await fixtures.prisma.locationQrCredential.findFirstOrThrow({
      where: { locationId, isActive: true },
    });
    return {
      payload: decryptGateCredential(credential.encryptedCredential),
      credentialId: credential.id,
      reference: credential.credentialReference,
    };
  };

  const createVisit = async (
    agent: ReturnType<typeof request.agent>,
    options: {
      hostUserId: string;
      departmentId: string;
      destinationLocationId: string;
      name: string;
    },
  ) => {
    const email = `${PREFIX}${options.name.toLowerCase().replace(/\s+/g, '.')}@example.com`;
    const response = await agent
      .post(`${api}/visits`)
      .send({
        visitorName: options.name,
        visitorEmail: email,
        visitorPhone: '9876500022',
        hostUserId: options.hostUserId,
        departmentId: options.departmentId,
        destinationLocationId: options.destinationLocationId,
        purpose: 'Guard duty visibility test',
        expectedDepartureAt: new Date(Date.now() + 4 * 3_600_000).toISOString(),
        arrivalMode: 'WALKING',
      })
      .expect(201);
    return response.body as { id: string; visitNumber: string; departmentAccesses: Array<{ id: string }> };
  };

  beforeAll(async () => {
    fixtures = await seedFixtures();
    await resetDutyData(fixtures);

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(EmailService)
      .useValue({
        isConfigured: () => true,
        assertConfigured: () => undefined,
        sendNotification: async () => undefined,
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

    const server = app.getHttpServer();
    admin = await login(request.agent(server), 'admin@admin.com', 'password');
    guardA = await login(request.agent(server), fixtures.users.guardA.email);
    guardB = await login(request.agent(server), fixtures.users.guardB.email);
    guardC = await login(request.agent(server), fixtures.users.guardC.email);
    bioGuard = await login(request.agent(server), fixtures.users.bioGuard.email);
    multiGuard = await login(request.agent(server), fixtures.users.multiGuard.email);
    hostBio = await login(request.agent(server), fixtures.users.hostBio.email);

    gates = {
      mainGateA: (await generateGateQr(fixtures.locations.mainGateA)).payload,
      mainGateB: (await generateGateQr(fixtures.locations.mainGateB)).payload,
      biologyGate: (await generateGateQr(fixtures.locations.biologyGate)).payload,
      physicsGate: (await generateGateQr(fixtures.locations.physicsGate)).payload,
      chemistryGate: (await generateGateQr(fixtures.locations.chemistryGate)).payload,
    };
  });

  afterAll(async () => {
    if (fixtures) {
      await cleanupFixtures(fixtures);
      await fixtures.prisma.$disconnect();
    }
    if (app) await app.close();
  });

  /* ---------------------------------------------------------------- *
   * System roles & permissions
   * ---------------------------------------------------------------- */

  it('keeps Super Admin, HOD and Employee and replaces the retired roles with the guard roles', async () => {
    const response = await admin.get(`${api}/admin/roles`).expect(200);
    const roles = response.body as Array<{
      code: string;
      isSystemRole: boolean;
      permissions: Array<{ permission: { code: string } }>;
    }>;
    const codes = roles.map((role) => role.code);
    for (const kept of [
      'SUPER_ADMIN',
      'HOD',
      'EMPLOYEE',
      'MAIN_GATE_GUARD',
      'DEPARTMENT_GATE_GUARD',
      'MULTI_GATE_GUARD',
    ]) {
      expect(codes).toContain(kept);
    }
    for (const retired of [
      'ORG_ADMIN',
      'STORE_OFFICER',
      'AUDITOR',
      'DEPARTMENT_GUARD',
    ]) {
      expect(codes).not.toContain(retired);
    }
    const guardRole = roles.find((role) => role.code === 'MAIN_GATE_GUARD');
    expect(guardRole?.isSystemRole).toBe(true);
    const permissionCodes = guardRole?.permissions.map((item) => item.permission.code) ?? [];
    expect(permissionCodes).toContain('guard-duty.start');
    expect(permissionCodes).toContain('visits.main-gate.checkin');
    expect(permissionCodes).not.toContain('guard-access.manage');
    expect(permissionCodes).not.toContain('location-qr.generate');
  });

  it('gives Super Admin every new guard-duty, access, QR and visit permission', async () => {
    const response = await admin.get(`${api}/auth/me`).expect(200);
    const permissions = response.body.permissions as string[];
    for (const code of [
      'guard-duty.view-own',
      'guard-duty.start',
      'guard-duty.end',
      'guard-duty.scan-location-qr',
      'guard-duty.transfer',
      'guard-duty.takeover',
      'guard-duty.view-history',
      'guard-duty.view-all',
      'guard-duty.view-coverage',
      'guard-duty.revoke-session',
      'guard-access.view',
      'guard-access.manage',
      'guard-access.assign-locations',
      'guard-access.manage-temporary-access',
      'location-qr.view',
      'location-qr.generate',
      'location-qr.regenerate',
      'location-qr.revoke',
      'location-qr.print',
      'visits.main-gate.view-all',
      'visits.department.scan',
      'visits.department.overstay',
      'visits.multigate.view',
    ]) {
      expect(permissions).toContain(code);
    }
  });

  it('keeps administrative permissions away from guard roles', async () => {
    const gate = await guardA.get(`${api}/auth/me`).expect(200);
    expect(gate.body.roles).toEqual(['MAIN_GATE_GUARD']);
    expect(gate.body.permissions).toContain('guard-duty.start');
    expect(gate.body.permissions).not.toContain('guard-access.manage');
    expect(gate.body.permissions).not.toContain('user.view');
    expect(gate.body.permissions).not.toContain('location-qr.generate');

    const dept = await bioGuard.get(`${api}/auth/me`).expect(200);
    expect(dept.body.permissions).toContain('visits.department.entry');
    expect(dept.body.permissions).not.toContain('visits.create');

    const multi = await multiGuard.get(`${api}/auth/me`).expect(200);
    expect(multi.body.permissions).toContain('visits.multigate.view');
    expect(multi.body.permissions).toContain('visits.department.exit');
    expect(multi.body.permissions).toContain('visits.main-gate.checkout');
  });

  /* ---------------------------------------------------------------- *
   * Location QR
   * ---------------------------------------------------------------- */

  it('generates a secure gate QR without location ids or personal data', async () => {
    const response = await admin
      .get(`${api}/locations/${fixtures.locations.mainGateA}/qr`)
      .expect(200);
    expect(response.body.qrSvg).toContain('<svg');
    expect(response.body.credential.isActive).toBe(true);
    expect(response.body.credential.reference).toMatch(/^GATE-[0-9A-F]{10}$/);
    expect(gates.mainGateA).toMatch(/^atithi-gate:v1:/);
    expect(gates.mainGateA).not.toContain(fixtures.locations.mainGateA);
    expect(gates.mainGateA).not.toContain(fixtures.organizationId);
    expect(gates.mainGateA).not.toContain('@');
  });

  it('refuses to generate a gate QR for a non-gate location', async () => {
    await admin
      .post(`${api}/locations/${fixtures.locations.biologyOffice}/qr/generate`)
      .expect(400);
  });

  it('blocks guard roles from generating or regenerating location QRs', async () => {
    await guardA
      .post(`${api}/locations/${fixtures.locations.mainGateA}/qr/regenerate`)
      .expect(403);
    await guardA
      .post(`${api}/locations/${fixtures.locations.mainGateA}/qr/revoke`)
      .expect(403);
  });

  it('rejects invalid, visitor-pass and revoked gate QR codes', async () => {
    // Not a gate payload.
    await guardA
      .post(`${api}/guard-duty/resolve-qr`)
      .send({ payload: randomBytes(32).toString('base64url') })
      .expect(400);
    // Unknown gate payload.
    await guardA
      .post(`${api}/guard-duty/resolve-qr`)
      .send({ payload: 'atithi-gate:v1:unknown-token-value' })
      .expect(404);
    // A gate QR can never be used as a visitor pass.
    await guardA
      .post(`${api}/visits/scan`)
      .send({ token: gates.mainGateA, locationId: fixtures.locations.mainGateA })
      .expect(404);

    // A gate QR is generated once and can never be regenerated or changed.
    const regenerateAttempt = await admin
      .post(`${api}/locations/${fixtures.locations.physicsGate}/qr/regenerate`)
      .expect(409);
    expect(regenerateAttempt.body.message).toContain('cannot be regenerated');

    const physicsCredential = await fixtures.prisma.locationQrCredential.findFirstOrThrow({
      where: { locationId: fixtures.locations.physicsGate },
    });
    const physicsPayload = decryptGateCredential(
      physicsCredential.encryptedCredential,
    );
    const stillValid = await bioGuard
      .post(`${api}/guard-duty/resolve-qr`)
      .send({ payload: physicsPayload })
      .expect(201);
    expect(stillValid.body.authorized).toBe(true);
    expect(stillValid.body.location.id).toBe(fixtures.locations.physicsGate);

    // A revoked QR cannot start duty, and a new one cannot be issued.
    await admin
      .post(`${api}/locations/${fixtures.locations.physicsGate}/qr/revoke`)
      .expect(201);
    await bioGuard
      .post(`${api}/guard-duty/resolve-qr`)
      .send({ payload: physicsPayload })
      .expect(409);
    await admin
      .post(`${api}/locations/${fixtures.locations.physicsGate}/qr/generate`)
      .expect(409);
    const physicsDetails = await admin
      .get(`${api}/locations/${fixtures.locations.physicsGate}/qr`)
      .expect(200);
    expect(physicsDetails.body.credential.isActive).toBe(false);
    await fixtures.prisma.locationQrCredential.deleteMany({
      where: { locationId: fixtures.locations.physicsGate },
    });
  });

  it('refuses duty at an inactive gate location', async () => {
    await admin
      .patch(`${api}/master-data/locations/${fixtures.locations.chemistryGate}`)
      .send({ isActive: false })
      .expect(200);
    await guardA
      .post(`${api}/guard-duty/resolve-qr`)
      .send({ payload: gates.chemistryGate })
      .expect(409);
    await admin
      .patch(`${api}/master-data/locations/${fixtures.locations.chemistryGate}`)
      .send({ isActive: true })
      .expect(200);
  });

  it('downloads the printable gate QR as a PNG', async () => {
    const response = await admin
      .get(`${api}/locations/${fixtures.locations.mainGateA}/qr/download`)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(response.headers['content-type']).toContain('image/png');
    expect((response.body as Buffer).subarray(1, 4).toString()).toBe('PNG');
  });

  /* ---------------------------------------------------------------- *
   * Guard duty sessions
   * ---------------------------------------------------------------- */

  let guardASessionId = '';
  let biologyVisitId = '';
  let biologyVisitPassToken = '';

  it('starts duty by scanning the gate location QR and is idempotent', async () => {
    const started = await guardA
      .post(`${api}/guard-duty/start`)
      .send({ payload: gates.mainGateA, deviceInfo: 'e2e-terminal' })
      .expect(201);
    expect(started.body.status).toBe('ACTIVE');
    expect(started.body.location.id).toBe(fixtures.locations.mainGateA);
    guardASessionId = started.body.id;

    // Duplicate Start Duty must not create a second session.
    const duplicate = await guardA
      .post(`${api}/guard-duty/start`)
      .send({ payload: gates.mainGateA })
      .expect(201);
    expect(duplicate.body.id).toBe(guardASessionId);

    const sessions = await admin
      .get(`${api}/guard-duty/sessions?guardUserId=${fixtures.users.guardA.id}&status=ACTIVE`)
      .expect(200);
    expect(sessions.body.items).toHaveLength(1);

    const me = await guardA.get(`${api}/guard-duty/me`).expect(200);
    expect(me.body.activeDuty.id).toBe(guardASessionId);
  });

  it('refuses a second location while a guard is already on duty', async () => {
    const refused = await guardA
      .post(`${api}/guard-duty/start`)
      .send({ payload: gates.mainGateB })
      .expect(409);
    expect(refused.body.message).toContain('already have an active duty session');
  });

  it('allows several guards to be on duty at the same gate', async () => {
    const started = await guardB
      .post(`${api}/guard-duty/start`)
      .send({ payload: gates.mainGateA })
      .expect(201);
    expect(started.body.location.id).toBe(fixtures.locations.mainGateA);
    const coverage = await admin.get(`${api}/guard-duty/coverage`).expect(200);
    const gateA = (coverage.body.locations as Array<{ location: { id: string }; guards: unknown[] }>).find(
      (row) => row.location.id === fixtures.locations.mainGateA,
    );
    expect(gateA?.guards.length).toBeGreaterThanOrEqual(2);

    // End duty safely and allow a repeated End Duty.
    const ended = await guardB.post(`${api}/guard-duty/end`).send({}).expect(201);
    expect(ended.body.success).toBe(true);
    expect(ended.body.session.status).toBe('ENDED');
    const again = await guardB.post(`${api}/guard-duty/end`).send({}).expect(201);
    expect(again.body.alreadyEnded).toBe(true);

    // Old sessions stay in duty history.
    const history = await guardB.get(`${api}/guard-duty/history`).expect(200);
    expect(history.body.items[0].id).toBe(started.body.id);
    expect(history.body.items[0].status).toBe('ENDED');
  });

  it('limits a guard to the configured eligible locations', async () => {
    // guardC: selected scope with Main Gate A only.
    const updated = await admin
      .put(`${api}/guard-access/${fixtures.users.guardC.id}`)
      .send({
        mainGateScope: 'SELECTED',
        departmentGateScope: 'SELECTED',
        locationIds: [fixtures.locations.mainGateA],
      })
      .expect(200);
    expect(updated.body.eligibleLocationIds).toEqual([
      fixtures.locations.mainGateA,
    ]);

    const resolved = await guardC
      .post(`${api}/guard-duty/resolve-qr`)
      .send({ payload: gates.mainGateB })
      .expect(201);
    expect(resolved.body.authorized).toBe(false);
    expect(resolved.body.reason).toContain('not assigned');

    const refused = await guardC
      .post(`${api}/guard-duty/start`)
      .send({ payload: gates.mainGateB })
      .expect(403);
    expect(refused.body.message).toContain('not assigned');

    const allowed = await guardC
      .post(`${api}/guard-duty/resolve-qr`)
      .send({ payload: gates.mainGateA })
      .expect(201);
    expect(allowed.body.authorized).toBe(true);

    // Guard cannot manage its own guard access configuration.
    await guardC
      .put(`${api}/guard-access/${fixtures.users.guardC.id}`)
      .send({ mainGateScope: 'ALL' })
      .expect(403);
  });

  it('ignores temporary gate access after it expires', async () => {
    const now = new Date();
    await admin
      .post(`${api}/guard-access/${fixtures.users.guardC.id}/temporary-access`)
      .send({
        locationId: fixtures.locations.mainGateB,
        reason: 'Cover for another gate',
        validFrom: now.toISOString(),
        validUntil: new Date(now.getTime() + 400).toISOString(),
      })
      .expect(201);

    await new Promise((resolve) => setTimeout(resolve, 700));

    const resolved = await guardC
      .post(`${api}/guard-duty/resolve-qr`)
      .send({ payload: gates.mainGateB })
      .expect(201);
    expect(resolved.body.authorized).toBe(false);

    // The job marks expired temporary access as revoked.
    const jobs = app.get(GuardDutyJobsService);
    const result = await jobs.runOnce();
    expect(result.expiredAccess).toBeGreaterThanOrEqual(1);
    const view = await admin
      .get(`${api}/guard-access/${fixtures.users.guardC.id}`)
      .expect(200);
    const temporary = view.body.temporaryAccess as Array<{ accessStatus: string }>;
    expect(temporary.some((row) => row.accessStatus === 'REVOKED')).toBe(true);
  });

  /* ---------------------------------------------------------------- *
   * Visit visibility & operations
   * ---------------------------------------------------------------- */

  it('lets Main Gate Guards see visits created at any main gate by any guard', async () => {
    // guardA is on duty at Main Gate A.
    const bioVisit = await createVisit(guardA, {
      hostUserId: fixtures.users.hostBio.id,
      departmentId: fixtures.departments.biology,
      destinationLocationId: fixtures.locations.biologyOffice,
      name: 'Biology Visitor A',
    });
    biologyVisitId = bioVisit.id;
    const physicsVisit = await createVisit(guardA, {
      hostUserId: fixtures.users.hostPhysics.id,
      departmentId: fixtures.departments.physics,
      destinationLocationId: fixtures.locations.physicsOffice,
      name: 'Physics Visitor A',
    });
    const chemistryVisit = await createVisit(guardA, {
      hostUserId: fixtures.users.hostChemistry.id,
      departmentId: fixtures.departments.chemistry,
      destinationLocationId: fixtures.locations.chemistryOffice,
      name: 'Chemistry Visitor A',
    });

    // guardB starts duty at Main Gate B and creates another Biology visit.
    await guardB
      .post(`${api}/guard-duty/start`)
      .send({ payload: gates.mainGateB })
      .expect(201);
    const bioVisitAtGateB = await createVisit(guardB, {
      hostUserId: fixtures.users.hostBio.id,
      departmentId: fixtures.departments.biology,
      destinationLocationId: fixtures.locations.biologyOffice,
      name: 'Biology Visitor B',
    });

    const guardAList = await guardA.get(`${api}/visits?limit=100`).expect(200);
    const guardAIds = (guardAList.body.items as Array<{ id: string }>).map((item) => item.id);
    const guardBList = await guardB.get(`${api}/visits?limit=100`).expect(200);
    const guardBIds = (guardBList.body.items as Array<{ id: string }>).map((item) => item.id);

    for (const id of [
      biologyVisitId,
      physicsVisit.id,
      chemistryVisit.id,
      bioVisitAtGateB.id,
    ]) {
      expect(guardAIds).toContain(id);
      expect(guardBIds).toContain(id);
    }

    const context = await guardA.get(`${api}/visits/context`).expect(200);
    expect(context.body.activeDuty.locationName).toBe('Guard Demo Main Gate A');
    expect(context.body.operationalContext).toBe('MAIN_GATE');
    expect(context.body.dutyRequired).toBe(false);
  });

  it('shows a Department Gate Guard only the visits authorised for that department', async () => {
    await bioGuard
      .post(`${api}/guard-duty/start`)
      .send({ payload: gates.biologyGate })
      .expect(201);

    const list = await bioGuard.get(`${api}/visits?limit=100`).expect(200);
    const ids = (list.body.items as Array<{ id: string }>).map((item) => item.id);
    expect(ids).toContain(biologyVisitId);
    expect(ids).not.toContain(
      (await fixtures.prisma.visit.findFirstOrThrow({
        where: { visitorName: 'Physics Visitor A' },
      })).id,
    );
    expect(ids).not.toContain(
      (await fixtures.prisma.visit.findFirstOrThrow({
        where: { visitorName: 'Chemistry Visitor A' },
      })).id,
    );

    const context = await bioGuard.get(`${api}/visits/context`).expect(200);
    expect(context.body.operationalContext).toBe('DEPARTMENT_GATE');
    expect(context.body.activeDuty.departmentName).toBe('Guard Demo Biology');
    expect(context.body.mainGates).toHaveLength(0);
    expect(context.body.dutyRequired).toBe(false);
  });

  it('denies main gate operations to a guard on department gate duty', async () => {
    await bioGuard
      .post(`${api}/visits`)
      .send({
        visitorName: 'Denied Visitor',
        visitorEmail: `${PREFIX}denied@example.com`,
        visitorPhone: '9876500023',
        hostUserId: fixtures.users.hostBio.id,
        departmentId: fixtures.departments.biology,
        destinationLocationId: fixtures.locations.biologyOffice,
        purpose: 'Should be denied at a department gate',
        expectedDepartureAt: new Date(Date.now() + 3_600_000).toISOString(),
        arrivalMode: 'WALKING',
      })
      .expect(403);
  });

  it('runs the department entry and exit flow through active duty', async () => {
    // Host approves, the main gate guard checks in and issues the pass.
    await hostBio
      .post(`${api}/visits/${biologyVisitId}/approve`)
      .expect(201);
    await guardA
      .post(`${api}/visits/${biologyVisitId}/checkin`)
      .attach('photo', Buffer.from('fake-jpeg-binary'), {
        filename: 'visitor.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);
    const pass = await fixtures.prisma.visitPass.findUniqueOrThrow({
      where: { visitId: biologyVisitId },
    });
    biologyVisitPassToken = pass.token;

    const visit = await bioGuard
      .get(`${api}/visits/${biologyVisitId}`)
      .expect(200);
    const biologyAccessId = (visit.body.departmentAccesses as Array<{ id: string }>)[0].id;

    const scanned = await bioGuard
      .post(`${api}/visits/scan`)
      .send({
        token: biologyVisitPassToken,
        locationId: fixtures.locations.biologyGate,
      })
      .expect(201);
    expect(scanned.body.id).toBe(biologyVisitId);

    // Cross-department entry is refused for the Biology gate guard, even on
    // a checked-in Physics visit.
    const physicsVisit = await fixtures.prisma.visit.findFirstOrThrow({
      where: { visitorName: 'Physics Visitor A' },
      select: { id: true, departmentAccesses: { select: { id: true } } },
    });
    await admin.post(`${api}/visits/${physicsVisit.id}/approve`).expect(201);
    await guardA
      .post(`${api}/visits/${physicsVisit.id}/checkin`)
      .attach('photo', Buffer.from('fake-jpeg-binary'), {
        filename: 'visitor.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);
    await bioGuard
      .post(
        `${api}/visits/department-access/${physicsVisit.departmentAccesses[0].id}/entry`,
      )
      .send({
        expectedDepartureAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
      })
      .expect(403);

    const entry = await bioGuard
      .post(`${api}/visits/department-access/${biologyAccessId}/entry`)
      .send({
        expectedDepartureAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
      })
      .expect(201);
    expect(entry.body.displayStatus).toBe('INSIDE_DEPARTMENT');

    const exit = await bioGuard
      .post(`${api}/visits/department-access/${biologyAccessId}/exit`)
      .send({})
      .expect(201);
    expect(exit.body.displayStatus).toBe('CHECKED_IN');

    // The entry activity is tied to the duty session and gate location.
    const activity = await fixtures.prisma.visitActivityLog.findFirst({
      where: { visitId: biologyVisitId, eventType: 'visit.department.entry' },
    });
    expect(activity?.guardDutySessionId).toBeTruthy();
    expect(activity?.locationId).toBe(fixtures.locations.biologyGate);
  });

  it('switches a Multi-Gate Guard between main gate and department scope on transfer', async () => {
    const started = await multiGuard
      .post(`${api}/guard-duty/start`)
      .send({ payload: gates.mainGateA })
      .expect(201);
    expect(started.body.location.id).toBe(fixtures.locations.mainGateA);

    const allVisits = await multiGuard.get(`${api}/visits?limit=100`).expect(200);
    const allIds = (allVisits.body.items as Array<{ id: string }>).map((item) => item.id);
    const physicsId = (
      await fixtures.prisma.visit.findFirstOrThrow({
        where: { visitorName: 'Physics Visitor A' },
      })
    ).id;
    expect(allIds).toContain(biologyVisitId);
    expect(allIds).toContain(physicsId);

    const transferred = await multiGuard
      .post(`${api}/guard-duty/transfer`)
      .send({ payload: gates.biologyGate })
      .expect(201);
    expect(transferred.body.location.id).toBe(fixtures.locations.biologyGate);

    const history = await multiGuard.get(`${api}/guard-duty/history`).expect(200);
    const statuses = (history.body.items as Array<{ status: string }>).map(
      (item) => item.status,
    );
    expect(statuses).toContain('TRANSFERRED');
    expect(statuses).toContain('ACTIVE');

    const biologyVisits = await multiGuard.get(`${api}/visits?limit=100`).expect(200);
    const biologyIds = (biologyVisits.body.items as Array<{ id: string }>).map(
      (item) => item.id,
    );
    expect(biologyIds).toContain(biologyVisitId);
    expect(biologyIds).not.toContain(physicsId);

    // Main gate actions are no longer available at the department gate.
    await multiGuard
      .post(`${api}/visits`)
      .send({
        visitorName: 'Multi Gate Denied',
        visitorEmail: `${PREFIX}multidenied@example.com`,
        visitorPhone: '9876500024',
        hostUserId: fixtures.users.hostBio.id,
        departmentId: fixtures.departments.biology,
        destinationLocationId: fixtures.locations.biologyOffice,
        purpose: 'Main gate action while on department duty',
        expectedDepartureAt: new Date(Date.now() + 3_600_000).toISOString(),
        arrivalMode: 'WALKING',
      })
      .expect(403);
  });

  it('blocks visitor operations without an active duty session', async () => {
    // guardC is off duty: empty register and clear off-duty state.
    const list = await guardC.get(`${api}/visits`).expect(200);
    expect(list.body.items).toHaveLength(0);
    const context = await guardC.get(`${api}/visits/context`).expect(200);
    expect(context.body.dutyRequired).toBe(true);
    expect(context.body.mainGates).toHaveLength(0);

    // Off duty, the visit is outside this guard's scope (not found).
    await guardC
      .post(`${api}/visits/scan`)
      .send({ token: biologyVisitPassToken })
      .expect(404);
    await guardC
      .post(`${api}/visits/${biologyVisitId}/checkout`)
      .send({})
      .expect(404);
    await guardC
      .post(`${api}/visits`)
      .send({
        visitorName: 'Off Duty Visitor',
        visitorEmail: `${PREFIX}offduty@example.com`,
        visitorPhone: '9876500025',
        hostUserId: fixtures.users.hostBio.id,
        departmentId: fixtures.departments.biology,
        destinationLocationId: fixtures.locations.biologyOffice,
        purpose: 'Off duty create attempt',
        expectedDepartureAt: new Date(Date.now() + 3_600_000).toISOString(),
        arrivalMode: 'WALKING',
      })
      .expect(403);

    // A location QR payload cannot be started when it belongs to a non-gate.
    await guardC
      .post(`${api}/guard-duty/start`)
      .send({ payload: randomBytes(32).toString('base64url') })
      .expect(400);
  });

  /* ---------------------------------------------------------------- *
   * Handover, admin control and long-session check
   * ---------------------------------------------------------------- */

  it('transfers duty with a handover that another eligible guard accepts', async () => {
    const initiated = await guardA
      .post(`${api}/guard-duty/handover`)
      .send({ reason: 'Shift change' })
      .expect(201);
    expect(initiated.body.status).toBe('PENDING');

    // guardB still has an active session at Main Gate B.
    await guardB
      .post(`${api}/guard-duty/handover/${initiated.body.id}/accept`)
      .expect(409);

    await guardB.post(`${api}/guard-duty/end`).send({}).expect(201);
    const accepted = await guardB
      .post(`${api}/guard-duty/handover/${initiated.body.id}/accept`)
      .expect(201);
    expect(accepted.body.session.location.id).toBe(fixtures.locations.mainGateA);
    expect(accepted.body.session.startMethod).toBe('HANDOVER');

    const guardAMe = await guardA.get(`${api}/guard-duty/me`).expect(200);
    expect(guardAMe.body.activeDuty).toBeNull();
    const guardAHistory = await guardA.get(`${api}/guard-duty/history`).expect(200);
    expect(guardAHistory.body.items[0].status).toBe('ENDED');
    expect(guardAHistory.body.items[0].endReason).toContain('Handover accepted');

    const events = await admin
      .get(`${api}/guard-duty/audit?eventType=DUTY_TAKEN_OVER`)
      .expect(200);
    expect(
      (events.body.items as Array<{ guard: { id: string } }>).some(
        (item) => item.guard.id === fixtures.users.guardB.id,
      ),
    ).toBe(true);
  });

  it('lets Super Admin inspect coverage, revoke a session and see the audit trail', async () => {
    const coverage = await admin.get(`${api}/guard-duty/coverage`).expect(200);
    expect(coverage.body.summary.totalGates).toBeGreaterThanOrEqual(5);

    const active = await admin
      .get(`${api}/guard-duty/sessions?status=ACTIVE&limit=100`)
      .expect(200);
    const guardBSession = (active.body.items as Array<{
      id: string;
      guard: { id: string };
    }>).find((item) => item.guard.id === fixtures.users.guardB.id);
    expect(guardBSession).toBeTruthy();

    // A guard cannot call the administration endpoints.
    await guardA.get(`${api}/guard-duty/sessions`).expect(403);
    await guardA
      .post(`${api}/guard-duty/sessions/${guardBSession!.id}/revoke`)
      .send({ reason: 'Not allowed' })
      .expect(403);

    const revoked = await admin
      .post(`${api}/guard-duty/sessions/${guardBSession!.id}/revoke`)
      .send({ reason: 'Shift ended by supervisor' })
      .expect(201);
    expect(revoked.body.status).toBe('REVOKED');

    const guardBMe = await guardB.get(`${api}/guard-duty/me`).expect(200);
    expect(guardBMe.body.activeDuty).toBeNull();
    const guardBList = await guardB.get(`${api}/visits`).expect(200);
    expect(guardBList.body.items).toHaveLength(0);
  });

  it('flags a duty session that runs longer than the allowed duration', async () => {
    const started = await guardA
      .post(`${api}/guard-duty/start`)
      .send({ payload: gates.mainGateA })
      .expect(201);
    await fixtures.prisma.guardDutySession.update({
      where: { id: started.body.id },
      data: { startedAt: new Date(Date.now() - 13 * 3_600_000) },
    });

    const jobs = app.get(GuardDutyJobsService);
    const result = await jobs.runOnce();
    expect(result.flaggedSessions).toBeGreaterThanOrEqual(1);

    const notification = await fixtures.prisma.notification.findFirst({
      where: {
        recipientUserId: fixtures.users.guardA.id,
        deduplicationKey: `guard-duty-max:${started.body.id}`,
      },
    });
    expect(notification).not.toBeNull();

    await guardA.post(`${api}/guard-duty/end`).send({ reason: 'Test done' }).expect(201);
  });
});
