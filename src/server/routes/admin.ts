import { Router } from 'express';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Ctx } from '../context';
import { auditLog, users } from '../db/schema';
import { requireAuth, requireRole } from '../auth/middleware';
import { audit } from '../lib/audit';

export function adminRouter(ctx: Ctx): Router {
  const r = Router();
  r.use(requireAuth, requireRole(ctx, 'admin'));

  r.get('/users', (_req, res) => {
    const t = ctx.config.now();
    res.json(
      ctx.db
        .select()
        .from(users)
        .orderBy(users.createdAt)
        .all()
        .map((u) => ({
          id: u.id,
          email: u.email,
          displayName: u.displayName,
          role: u.role,
          totpEnabled: u.totpEnabled,
          locked: u.lockedUntil != null && u.lockedUntil > t,
          createdAt: u.createdAt,
        })),
    );
  });

  r.post('/users/:id/unlock', (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    const result = ctx.db.update(users).set({ failedLogins: 0, lockedUntil: null }).where(eq(users.id, id)).run();
    if (result.changes === 0) return res.status(404).json({ error: 'not_found' });
    audit(ctx, req, 'admin.unlock', req.auth!.user.id, { target: id });
    res.json({ ok: true });
  });

  r.get('/audit', (req, res) => {
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    const rows = ctx.db
      .select({
        id: auditLog.id,
        event: auditLog.event,
        createdAt: auditLog.createdAt,
        ip: auditLog.ip,
        detail: auditLog.detail,
        email: users.email,
      })
      .from(auditLog)
      .leftJoin(users, eq(auditLog.userId, users.id))
      .orderBy(desc(auditLog.id))
      .limit(limit)
      .all();
    res.json(rows.map((a) => ({ ...a, detail: a.detail ? JSON.parse(a.detail) : null })));
  });

  return r;
}
