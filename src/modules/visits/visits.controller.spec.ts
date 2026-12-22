import { describe, expect, it, vi } from 'vitest';
import { VisitsController } from './visits.controller.js';

describe('VisitsController.hosts', () => {
  it('allows a department-access requester to list hosts for a selected department', () => {
    const visits = { hostOptions: vi.fn().mockReturnValue([]) };
    const controller = new VisitsController(visits as never, {} as never);
    const query = { departmentId: 'department-1', limit: 50 } as never;
    const actor = {
      permissions: ['visits.access.request'],
    } as never;

    expect(controller.hosts(query, actor)).toEqual([]);
    expect(visits.hostOptions).toHaveBeenCalledWith(query);
  });

  describe('VisitsController.userGateAttendance', () => {
    it('passes the current user and filters to the attendance register', () => {
      const response = { items: [], total: 0 };
      const visits = { userGateAttendance: vi.fn().mockReturnValue(response) };
      const controller = new VisitsController(visits as never, {} as never);
      const query = { page: 1, limit: 10, search: 'Employee' } as never;
      const actor = { id: 'admin-1' } as never;

      expect(controller.userGateAttendance(actor, query)).toBe(response);
      expect(visits.userGateAttendance).toHaveBeenCalledWith(actor, query);
    });
  });

  it('rejects department-access requesters without a department filter', () => {
    const visits = { hostOptions: vi.fn() };
    const controller = new VisitsController(visits as never, {} as never);
    const actor = {
      permissions: ['visits.access.request'],
    } as never;

    expect(() => controller.hosts({} as never, actor)).toThrow(
      'You do not have permission to view host options',
    );
    expect(visits.hostOptions).not.toHaveBeenCalled();
  });

  it('continues to allow visit creators to use general host search', () => {
    const visits = { hostOptions: vi.fn().mockReturnValue([]) };
    const controller = new VisitsController(visits as never, {} as never);
    const query = {} as never;
    const actor = {
      permissions: ['visits.create'],
    } as never;

    expect(controller.hosts(query, actor)).toEqual([]);
    expect(visits.hostOptions).toHaveBeenCalledWith(query);
  });
});
