import { ConfigService } from '@nestjs/config';
import { ForbiddenException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service.js';
import { EmailService } from '../email/email.service.js';
import {
  AuthService,
  hashPassword,
  normalizeEmail,
  verifyPassword,
} from './auth.service.js';

describe('authentication helpers', () => {
  it('normalizes email addresses before account lookup', () => {
    expect(normalizeEmail('  ADMIN@Example.com ')).toBe('admin@example.com');
  });

  it('hashes passwords and rejects mismatches', async () => {
    const encoded = await hashPassword('correct horse battery staple');
    expect(encoded).toMatch(/^scrypt\$[a-f0-9]+\$[a-f0-9]+$/);
    await expect(
      verifyPassword('correct horse battery staple', encoded),
    ).resolves.toBe(true);
    await expect(verifyPassword('incorrect', encoded)).resolves.toBe(false);
  });
});

describe('effective permissions', () => {
  it('grants the current permission catalog to a global Super Admin', async () => {
    const prisma = {
      permission: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ code: 'visits.department.entry' }, { code: 'visits.department.exit' }]),
      },
    } as unknown as PrismaService;
    const service = new AuthService(
      prisma,
      new ConfigService(),
      {} as EmailService,
    );

    await expect(
      service.effectivePermissions([
        {
          scopeType: 'GLOBAL',
          role: {
            code: 'SUPER_ADMIN',
            permissions: [{ permission: { code: 'user.impersonate' } }],
          },
        },
      ]),
    ).resolves.toEqual([
      'visits.department.entry',
      'visits.department.exit',
    ]);
  });

  it('does not expand a non-global or non-admin role permission set', async () => {
    const findMany = vi.fn();
    const prisma = {
      permission: { findMany },
    } as unknown as PrismaService;
    const service = new AuthService(
      prisma,
      new ConfigService(),
      {} as EmailService,
    );

    await expect(
      service.effectivePermissions([
        {
          scopeType: 'GLOBAL',
          role: {
            code: 'EMPLOYEE',
            permissions: [{ permission: { code: 'visits.view' } }],
          },
        },
      ]),
    ).resolves.toEqual(['visits.view']);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe('login session duration', () => {
  it.each([
    { label: 'without remember me', rememberMe: undefined, durationMs: 60 * 60 * 1000 },
    { label: 'with remember me', rememberMe: true, durationMs: 8 * 60 * 60 * 1000 },
  ])('sets the session expiry $label', async ({ rememberMe, durationMs }) => {
    const user = {
      id: 'user-id',
      fullName: 'Test User',
      email: 'test@example.test',
      emailNormalized: 'test@example.test',
      phone: null,
      status: 'ACTIVE',
      mustChangePassword: false,
      passwordHash: await hashPassword('correct-password'),
      roleAssignments: [],
    };
    let sessionExpiresAt: Date | undefined;
    const prisma = {
      authLoginAttempt: {
        findUnique: vi.fn().mockResolvedValue(null),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      authSession: {
        create: vi.fn(async (input: { data: { expiresAt: Date } }) => {
          sessionExpiresAt = input.data.expiresAt;
          return {};
        }),
      },
      user: {
        findUnique: vi.fn().mockResolvedValue(user),
        update: vi.fn().mockResolvedValue(user),
      },
    } as unknown as PrismaService;
    const cookie = vi.fn();
    const service = new AuthService(
      prisma,
      new ConfigService(),
      {} as EmailService,
    );
    const startedAt = Date.now();

    const result = await service.login(
      user.email,
      'correct-password',
      {
        ip: '127.0.0.1',
        headers: { 'user-agent': 'test-agent' },
      } as Request,
      { cookie } as unknown as Response,
      rememberMe,
    );

    expect(sessionExpiresAt).toBeDefined();
    const expiry = sessionExpiresAt;
    if (!expiry) throw new Error('Login did not create an authentication session');
    expect(expiry.getTime()).toBeGreaterThanOrEqual(startedAt + durationMs);
    expect(expiry.getTime()).toBeLessThanOrEqual(Date.now() + durationMs);
    expect(result.sessionExpiresAt).toBe(expiry.toISOString());
    expect(cookie).toHaveBeenCalledWith(
      'atithi_session',
      expect.any(String),
      expect.objectContaining({ expires: expiry }),
    );
  });

  it('uses sameSite lax for same-origin proxied HTTPS requests and partitioned none for cross-site HTTPS', async () => {
    const user = {
      id: 'user-id',
      fullName: 'Test User',
      email: 'test@example.test',
      emailNormalized: 'test@example.test',
      phone: null,
      status: 'ACTIVE',
      mustChangePassword: false,
      passwordHash: await hashPassword('correct-password'),
      roleAssignments: [],
    };
    const prisma = {
      authLoginAttempt: {
        findUnique: vi.fn().mockResolvedValue(null),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      authSession: {
        create: vi.fn().mockResolvedValue({}),
      },
      user: {
        findUnique: vi.fn().mockResolvedValue(user),
        update: vi.fn().mockResolvedValue(user),
      },
    } as unknown as PrismaService;
    const cookie = vi.fn();
    const service = new AuthService(
      prisma,
      new ConfigService({ app: { env: 'production' } }),
      {} as EmailService,
    );

    await service.login(
      user.email,
      'correct-password',
      {
        ip: '127.0.0.1',
        headers: {
          'user-agent': 'test-agent',
          'x-forwarded-proto': 'https',
          'sec-fetch-site': 'same-origin',
        },
      } as unknown as Request,
      { cookie } as unknown as Response,
      false,
    );

    expect(cookie).toHaveBeenLastCalledWith(
      'atithi_session',
      expect.any(String),
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
      }),
    );

    await service.login(
      user.email,
      'correct-password',
      {
        ip: '127.0.0.1',
        headers: {
          'user-agent': 'test-agent',
          'x-forwarded-proto': 'https',
          'sec-fetch-site': 'cross-site',
          origin: 'https://frontend.example.com',
          host: 'api.example.com',
        },
      } as unknown as Request,
      { cookie } as unknown as Response,
      false,
    );

    expect(cookie).toHaveBeenLastCalledWith(
      'atithi_session',
      expect.any(String),
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: 'none',
        partitioned: true,
        path: '/',
      }),
    );
  });
});

describe('impersonation sessions', () => {
  it('creates an audited target session linked to the administrator session', async () => {
    const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000)
    const parentSession = {
      id: 'admin-session',
      userId: 'admin-id',
      impersonatorSessionId: null,
      revokedAt: null,
      expiresAt,
      user: {
        id: 'admin-id',
        organizationId: 'org-id',
        status: 'ACTIVE',
        mustChangePassword: false,
        roleAssignments: [{
          role: {
            permissions: [{ permission: { code: 'user.impersonate' } }],
          },
        }],
      },
    }
    const target = {
      id: 'target-id',
      organizationId: 'org-id',
      email: 'target@example.test',
      emailNormalized: 'target@example.test',
      fullName: 'Target User',
      phone: null,
      status: 'ACTIVE',
      mustChangePassword: false,
      roleAssignments: [{
        role: {
          code: 'EMPLOYEE',
          permissions: [{ permission: { code: 'employee.view' } }],
        },
      }],
    }
    const createSession = vi.fn().mockResolvedValue({})
    const updateSessions = vi.fn().mockResolvedValue({ count: 0 })
    const createAuditLog = vi.fn().mockResolvedValue({})
    const transaction = {
      authSession: { create: createSession, updateMany: updateSessions },
      auditLog: { create: createAuditLog },
    }
    const prisma = {
      authSession: { findUnique: vi.fn().mockResolvedValue(parentSession) },
      user: { findUnique: vi.fn().mockResolvedValue(target) },
      userRoleAssignment: { findFirst: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(
        async (callback: (tx: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    } as unknown as PrismaService
    const cookie = vi.fn()
    const service = new AuthService(
      prisma,
      new ConfigService({ BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test' }),
      {} as EmailService,
    )

    await expect(
      service.startImpersonation(
        target.id,
        parentSession.userId,
        parentSession.id,
        {
          ip: '127.0.0.1',
          headers: { 'user-agent': 'test-agent' },
        } as Request,
        { cookie } as unknown as Response,
      ),
    ).resolves.toMatchObject({
      roles: ['EMPLOYEE'],
      permissions: ['employee.view'],
      isImpersonating: true,
    })
    expect(updateSessions).toHaveBeenCalledWith({
      where: { impersonatorSessionId: parentSession.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    })
    expect(createSession).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: target.id,
        impersonatorSessionId: parentSession.id,
        tokenHash: expect.any(String),
      }),
    })
    expect(createAuditLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: parentSession.userId,
        action: 'user.impersonate.start',
        entityId: target.id,
      }),
    })
    expect(cookie).toHaveBeenCalledWith(
      'atithi_impersonation',
      expect.any(String),
      expect.objectContaining({ httpOnly: true }),
    )
  })

  it('rejects starting impersonation without the dedicated permission', async () => {
    const parentSession = {
      id: 'admin-session',
      userId: 'admin-id',
      impersonatorSessionId: null,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: {
        id: 'admin-id',
        status: 'ACTIVE',
        mustChangePassword: false,
        roleAssignments: [],
      },
    }
    const findTarget = vi.fn()
    const prisma = {
      authSession: { findUnique: vi.fn().mockResolvedValue(parentSession) },
      user: { findUnique: findTarget },
    } as unknown as PrismaService
    const service = new AuthService(
      prisma,
      new ConfigService({ BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test' }),
      {} as EmailService,
    )

    await expect(
      service.startImpersonation(
        'target-id',
        parentSession.userId,
        parentSession.id,
        { headers: {} } as Request,
        {} as Response,
      ),
    ).rejects.toThrow(ForbiddenException)
    expect(findTarget).not.toHaveBeenCalled()
  })

  it('revokes the target session and restores the original session on exit', async () => {
    const parentToken = 'admin-token'
    const targetToken = 'target-token'
    const parentSession = {
      id: 'admin-session',
      userId: 'admin-id',
      impersonatorSessionId: null,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: { status: 'ACTIVE' },
    }
    const targetSession = {
      id: 'target-session',
      userId: 'target-id',
      impersonatorSessionId: parentSession.id,
      revokedAt: null,
    }
    const updateTarget = vi.fn().mockResolvedValue({ count: 1 })
    const createAuditLog = vi.fn().mockResolvedValue({})
    const transaction = {
      authSession: { updateMany: updateTarget },
      auditLog: { create: createAuditLog },
    }
    const findSession = vi.fn(({ where }: { where: { tokenHash: string } }) =>
      Promise.resolve(
        where.tokenHash === hashToken(parentToken)
          ? parentSession
          : targetSession,
      ),
    )
    const prisma = {
      authSession: { findUnique: findSession },
      $transaction: vi.fn(
        async (callback: (tx: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    } as unknown as PrismaService
    const clearCookie = vi.fn()
    const service = new AuthService(
      prisma,
      new ConfigService(),
      {} as EmailService,
    )

    await expect(
      service.exitImpersonation(
        {
          headers: {
            cookie: `atithi_session=${parentToken}; atithi_impersonation=${targetToken}`,
          },
        } as Request,
        { clearCookie } as unknown as Response,
      ),
    ).resolves.toEqual({ success: true })
    expect(updateTarget).toHaveBeenCalledWith({
      where: { id: targetSession.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    })
    expect(createAuditLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: parentSession.userId,
        action: 'user.impersonate.end',
      }),
    })
    expect(clearCookie).toHaveBeenCalledWith(
      'atithi_impersonation',
      expect.objectContaining({ httpOnly: true }),
    )
  })
})

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

describe('self profile updates', () => {
  it('updates only normalized fullName and returns profilePhotoUrl', async () => {
    const updatedUser = {
      id: 'admin-id',
      fullName: 'Super Admin Updated',
      email: 'admin@example.test',
      phone: null,
      status: 'ACTIVE',
      mustChangePassword: false,
      profilePhotoPath: 'user-photos/admin-id-1.jpg',
      updatedAt: new Date(1700000000000),
    }
    const updateUser = vi.fn().mockResolvedValue(updatedUser)
    const createAuditLog = vi.fn().mockResolvedValue({})
    const prisma = {
      user: { update: updateUser },
      auditLog: { create: createAuditLog },
    } as unknown as PrismaService
    const service = new AuthService(
      prisma,
      new ConfigService(),
      {} as EmailService,
    )

    const result = await service.updateSelfProfile('admin-id', '  Super   Admin Updated ')
    expect(updateUser).toHaveBeenCalledWith({
      where: { id: 'admin-id' },
      data: { fullName: 'Super Admin Updated' },
    })
    expect(createAuditLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'admin-id',
        action: 'user.profile.update',
        entityId: 'admin-id',
      }),
    })
    expect(result.user.profilePhotoUrl).toBe('/auth/me/photo?v=1700000000000')
  })
})
