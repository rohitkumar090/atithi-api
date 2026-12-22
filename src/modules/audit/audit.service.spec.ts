import { describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from './audit.service.js';

describe('audit log pagination', () => {
  it('returns all matching events when limit is zero', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const prisma = {
      auditLog: {
        count: vi.fn().mockResolvedValue(125),
        findMany,
      },
      $transaction: vi.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
    } as unknown as PrismaService;
    const service = new AuditService(prisma);

    const result = await service.list({ page: 1, limit: 0 });

    expect(findMany).toHaveBeenCalledOnce();
    const query = findMany.mock.calls[0]?.[0];
    expect(query).not.toHaveProperty('skip');
    expect(query).not.toHaveProperty('take');
    expect(result).toMatchObject({
      page: 1,
      limit: 125,
      total: 125,
      totalPages: 1,
    });
  });
});
