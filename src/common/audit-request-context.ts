import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';

export interface AuditRequestMetadata {
  ipAddress: string | null;
  userAgent: string | null;
}

/** Request metadata made available to audit writes without threading it through every service. */
export const auditRequestStorage = new AsyncLocalStorage<AuditRequestMetadata>();

/** Normalise Express/Node address forms so the log shows a readable IPv4 or IPv6 value. */
export function normalizeIpAddress(value: string | undefined | null): string | null {
  if (!value) return null;
  const address = value.trim();
  if (!address) return null;
  const mapped = address.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (mapped) return mapped[1];
  if (address === '::1') return '127.0.0.1';
  return address;
}

export function auditRequestMetadata(): AuditRequestMetadata {
  const context = auditRequestStorage.getStore();
  const userAgent = context?.userAgent?.slice(0, 512) ?? null;
  return { ipAddress: context?.ipAddress ?? null, userAgent };
}

/** Express middleware: runs the request inside the audit metadata context. */
export function auditRequestContextMiddleware(
  request: Request,
  _response: Response,
  next: NextFunction,
): void {
  const header = request.headers['user-agent'];
  auditRequestStorage.run(
    {
      ipAddress: normalizeIpAddress(request.ip ?? request.socket?.remoteAddress),
      userAgent: typeof header === 'string' ? header : null,
    },
    next,
  );
}
