import type { Request } from 'express';

export interface AuthScopeAssignment {
  scopeType: 'GLOBAL' | 'DEPARTMENT' | 'LOCATION';
  departmentId: string | null;
  locationId: string | null;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  mustChangePassword: boolean;
  permissions: string[];
  roles?: string[];
  scopes?: AuthScopeAssignment[];
  isImpersonating?: boolean;
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthenticatedUser;
  sessionId?: string;
  sessionExpiresAt: Date;
  isImpersonating?: boolean;
}
