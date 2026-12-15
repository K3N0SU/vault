import type { NextFunction, Request, Response } from 'express';
import { and, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { advisorGrants, type Role } from '../db/schema';
import { audit } from '../lib/audit';
import { loadSession } from './session';

export function attachSession(ctx: Ctx) {
  return (req: Request, _res: Response, next: NextFunction) => {
    req.auth = loadSession(ctx, req) ?? undefined;
    next();
  };
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.auth || req.auth.session.mfaPending) {
    return res.status(401).json({ error: 'unauthenticated' });
  }
  next();
}

export function requireRole(ctx: Ctx, ...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth || !roles.includes(req.auth.user.role)) {
      audit(ctx, req, 'authz.denied', req.auth?.user.id ?? null, { path: req.path, method: req.method });
      return res.status(403).json({ error: 'forbidden' });
    }
    next();
  };
}

export interface Scope {
  viewerId: string;
  ownerId: string;
  canWrite: boolean;
}

export function resolveScope(ctx: Ctx, req: Request, res: Response): Scope | null {
  const user = req.auth!.user;
  if (user.role === 'owner') return { viewerId: user.id, ownerId: user.id, canWrite: true };
  if (user.role === 'advisor') {
    const clientId = req.get('x-vault-client');
    if (!clientId) {
      res.status(400).json({ error: 'client_required', message: 'Select a client first' });
      return null;
    }
    const grant = ctx.db
      .select()
      .from(advisorGrants)
      .where(and(eq(advisorGrants.ownerId, clientId), eq(advisorGrants.advisorId, user.id)))
      .get();
    if (!grant) {
      audit(ctx, req, 'authz.denied', user.id, { path: req.path, clientId });
      res.status(404).json({ error: 'not_found' });
      return null;
    }
    return { viewerId: user.id, ownerId: clientId, canWrite: false };
  }
  audit(ctx, req, 'authz.denied', user.id, { path: req.path });
  res.status(403).json({ error: 'forbidden' });
  return null;
}

export function requireWrite(ctx: Ctx, req: Request, res: Response, scope: Scope): boolean {
  if (scope.canWrite) return true;
  audit(ctx, req, 'authz.denied', scope.viewerId, { path: req.path, method: req.method, reason: 'read-only' });
  res.status(403).json({ error: 'read_only', message: 'Advisor access is read-only' });
  return false;
}
