import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { CreateUserDto, UpdateUserDto } from './users.dto.js';

describe('user form validation', () => {
  it('accepts a letter-only name, email, and optional ten-digit phone', () => {
    const dto = Object.assign(new CreateUserDto(), {
      fullName: 'Ana María',
      email: 'ana@example.test',
      phone: '1234567890',
      userType: 'NON_ADMINISTRATION',
      roleIds: [],
    });

    expect(validateSync(dto)).toHaveLength(0);
  });

  it('rejects names with numbers and phone numbers that are not ten digits', () => {
    const dto = Object.assign(new CreateUserDto(), {
      fullName: 'Ana2',
      email: 'ana@example.test',
      phone: '12345',
      roleIds: [],
    });

    const invalidFields = validateSync(dto).map((error) => error.property);
    expect(invalidFields).toContain('fullName');
    expect(invalidFields).toContain('phone');
  });

  it('rejects an unsupported user type', () => {
    const dto = Object.assign(new CreateUserDto(), {
      fullName: 'Ana María',
      email: 'ana@example.test',
      userType: 'CONTRACTOR',
      roleIds: [],
    });

    expect(validateSync(dto).map((error) => error.property)).toContain(
      'userType',
    );
  });

  it('accepts a valid optional email in the user update payload', () => {
    const dto = Object.assign(new UpdateUserDto(), {
      email: 'new.email@example.test',
    });

    expect(validateSync(dto)).toHaveLength(0);
  });

  it('rejects malformed email in the user update payload', () => {
    const dto = Object.assign(new UpdateUserDto(), { email: 'not-an-email' });

    expect(validateSync(dto).map((error) => error.property)).toContain('email');
  });
});
