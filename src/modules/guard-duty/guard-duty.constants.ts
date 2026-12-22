export const MAIN_GATE = 'MAIN_GATE';
export const DEPARTMENT_GATE = 'DEPARTMENT_GATE';

export type GateCategory = typeof MAIN_GATE | typeof DEPARTMENT_GATE;

export const GATE_CATEGORIES: GateCategory[] = [MAIN_GATE, DEPARTMENT_GATE];

export const MAIN_GATE_GUARD_ROLE = 'MAIN_GATE_GUARD';
export const DEPARTMENT_GATE_GUARD_ROLE = 'DEPARTMENT_GATE_GUARD';
export const MULTI_GATE_GUARD_ROLE = 'MULTI_GATE_GUARD';

/** Roles that operate through a self-service duty session. */
export const GUARD_ROLES = [
  MAIN_GATE_GUARD_ROLE,
  DEPARTMENT_GATE_GUARD_ROLE,
  MULTI_GATE_GUARD_ROLE,
] as const;

/** The QR payload prefix keeps gate QRs separate from visitor pass tokens. */
export const LOCATION_QR_PREFIX = 'atithi-gate:';

/** Gate categories a set of role codes may operate. */
export function gateCategoriesForRoles(roles: string[] | undefined): GateCategory[] {
  const set = new Set(roles ?? []);
  const categories: GateCategory[] = [];
  if (set.has(MULTI_GATE_GUARD_ROLE) || set.has(MAIN_GATE_GUARD_ROLE)) {
    categories.push(MAIN_GATE);
  }
  if (set.has(MULTI_GATE_GUARD_ROLE) || set.has(DEPARTMENT_GATE_GUARD_ROLE)) {
    categories.push(DEPARTMENT_GATE);
  }
  return categories;
}

export function isGuardRoleSet(roles: string[] | undefined): boolean {
  return (roles ?? []).some((role) =>
    (GUARD_ROLES as readonly string[]).includes(role),
  );
}

/** A guard role alone is not administrative authority. */
export function hasAdministrativeRole(roles: string[] | undefined): boolean {
  return (roles ?? []).some((role) =>
    ['SUPER_ADMIN', 'HOD', 'EMPLOYEE'].includes(role),
  );
}
