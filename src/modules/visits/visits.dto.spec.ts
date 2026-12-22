import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import {
  CheckInDto,
  CreateShortVisitDto,
  CreateVisitDto,
  HostSearchQueryDto,
  UpdateVisitDto,
  UserGateAttendanceQueryDto,
  VisitOptionsQueryDto,
} from './visits.dto.js';

describe('HostSearchQueryDto', () => {
  it('converts and accepts the 50-result host query from the department access form', async () => {
    const query = plainToInstance(HostSearchQueryDto, {
      departmentId: '8bc6d47f-0e19-4e31-b46b-33320a9062e7',
      limit: '50',
    });

    expect(query.limit).toBe(50);
    await expect(validate(query)).resolves.toEqual([]);
  });
});

describe('CheckInDto', () => {
  it('accepts only the explicit proceed-without-photo choice', async () => {
    const optedIn = plainToInstance(CheckInDto, {
      proceedWithoutPhoto: 'true',
    });
    const defaultChoice = plainToInstance(CheckInDto, {});
    const declined = plainToInstance(CheckInDto, {
      proceedWithoutPhoto: 'false',
    });

    expect(optedIn.proceedWithoutPhoto).toBe(true);
    expect(defaultChoice.proceedWithoutPhoto).toBe(false);
    expect(declined.proceedWithoutPhoto).toBe(false);
    await expect(validate(optedIn)).resolves.toEqual([]);
    await expect(validate(defaultChoice)).resolves.toEqual([]);
  });

  it('accepts recorded approval details for an out-of-window arrival', async () => {
    const dto = plainToInstance(CheckInDto, {
      approvalContactName: 'Facilities Manager',
      approvalMedium: 'PHONE_CALL',
    });

    await expect(validate(dto)).resolves.toEqual([]);
  });
});

describe('CreateVisitDto', () => {
  const requiredFields = {
    visitorName: 'Visitor One',
    visitorEmail: 'visitor@example.com',
    visitorPhone: '9012345678',
    hostUserId: '8bc6d47f-0e19-4e31-b46b-33320a9062e7',
    destinationLocationId: 'f6b6d309-3eed-4cc7-8714-04ba40cce950',
    purpose: 'Long stay',
    arrivalMode: 'WALKING',
    visitType: 'LONG',
  };

  it('requires start and end dates for long visits', async () => {
    const dto = plainToInstance(CreateVisitDto, requiredFields);
    const errors = await validate(dto);

    expect(errors.map((error) => error.property)).toEqual(
      expect.arrayContaining(['stayStartAt', 'stayEndAt']),
    );
  });

  it('accepts a long visit period without a separate departure time', async () => {
    const dto = plainToInstance(CreateVisitDto, {
      ...requiredFields,
      stayStartAt: '2026-12-19T00:00:00.000Z',
      stayEndAt: '2026-12-20T23:59:59.999Z',
    });

    await expect(validate(dto)).resolves.toEqual([]);
  });
});

describe('CreateShortVisitDto', () => {
  const requiredFields = {
    visitorName: 'Visitor One',
    visitorPhone: '9012345678',
    deliveryFor: 'FACULTY_STAFF',
    hostUserId: '8bc6d47f-0e19-4e31-b46b-33320a9062e7',
    departmentId: '8bc6d47f-0e19-4e31-b46b-33320a9062e7',
    destinationLocationId: 'f6b6d309-3eed-4cc7-8714-04ba40cce950',
    shortVisitPurpose: 'DELIVERY',
    approvalMedium: 'PHONE_CALL',
    arrivalMode: 'WALKING',
  };

  it('allows optional visitor email for a valid faculty/staff recipient', async () => {
    const dto = plainToInstance(CreateShortVisitDto, requiredFields);

    await expect(validate(dto)).resolves.toEqual([]);
  });

  it('requires student identity details and approval-method description when applicable', async () => {
    const dto = plainToInstance(CreateShortVisitDto, {
      ...requiredFields,
      deliveryFor: 'STUDENT',
      shortVisitPurpose: 'OTHER',
      approvalMedium: 'OTHER',
    });
    const properties = (await validate(dto)).map((error) => error.property);

    expect(properties).toEqual(
      expect.arrayContaining([
        'studentName',
        'studentPhone',
        'degreeSemester',
        'hostelNumber',
        'roomNumber',
        'purposeOther',
        'approvalNote',
      ]),
    );
    expect(properties).not.toContain('hostUserId');
  });
});

describe('VisitOptionsQueryDto', () => {
  it('parses the stay-only location filter', async () => {
    const query = plainToInstance(VisitOptionsQueryDto, {
      stayOnly: 'true',
    });

    expect(query.stayOnly).toBe(true);
    await expect(validate(query)).resolves.toEqual([]);
  });
});

describe('UserGateAttendanceQueryDto', () => {
  it('validates pagination and accepts a calendar-date filter', async () => {
    const query = plainToInstance(UserGateAttendanceQueryDto, {
      page: '2',
      limit: '20',
      search: 'Employee',
      attendanceDate: '2026-12-20',
    });

    expect(query.page).toBe(2);
    expect(query.limit).toBe(20);
    await expect(validate(query)).resolves.toEqual([]);
  });

  it('rejects malformed calendar-date filters', async () => {
    const query = plainToInstance(UserGateAttendanceQueryDto, {
      attendanceDate: '20-12-2026',
    });

    expect((await validate(query)).map((error) => error.property)).toContain(
      'attendanceDate',
    );
  });
});

describe('UpdateVisitDto', () => {
  it('validates editable visitor fields while allowing partial updates', async () => {
    const update = plainToInstance(UpdateVisitDto, {
      visitorName: 'Updated Visitor',
      visitorEmail: 'visitor@example.test',
    });

    await expect(validate(update)).resolves.toEqual([]);
    await expect(
      validate(plainToInstance(UpdateVisitDto, { visitorName: 'A' })),
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          property: 'visitorName',
          constraints: expect.objectContaining({ minLength: expect.any(String) }),
        }),
      ]),
    );
  });
});
