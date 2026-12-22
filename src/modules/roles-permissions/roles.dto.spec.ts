import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { CreateRoleDto } from './roles.dto.js';

describe('role form validation', () => {
  it('rejects role names containing non-letter characters', () => {
    const dto = Object.assign(new CreateRoleDto(), {
      name: 'Reception 2',
      code: 'RECEPTION_2',
      permissionCodes: [],
    });

    expect(validateSync(dto).map((error) => error.property)).toContain('name');
  });
});
