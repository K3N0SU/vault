import type { Request } from 'express';
import { auditLog } from '../db/schema';
import { clientIp, type Ctx } from '../context';

export type AuditEvent =
  | 'auth.register'
  | 'auth.login.success'
  | 'auth.login.failure'
  | 'auth.login.locked'
  | 'auth.mfa.success'
  | 'auth.mfa.failure'
  | 'auth.logout'
  | 'auth.password.change'
  | 'auth.password.reset.request'
  | 'auth.password.reset.complete'
  | 'auth.totp.enabled'
  | 'auth.totp.disabled'
  | 'auth.recovery.used'
  | 'auth.recovery.regenerated'
  | 'auth.session.revoked'
  | 'auth.ratelimited'
  | 'csrf.rejected'
  | 'authz.denied'
  | 'account.created'
  | 'account.deleted'
  | 'account.number.revealed'
  | 'import.committed'
  | 'advisor.granted'
  | 'advisor.revoked'
  | 'admin.unlock'
  | 'export.downloaded'
  | 'budget.updated'
  | 'lots.selected'
  | 'share.created'
  | 'share.revoked'
  | 'share.viewed'
  | 'share.rejected'
  | 'bank.linked'
  | 'bank.synced'
  | 'bank.removed'
  | 'auth.passkey.registered'
  | 'auth.passkey.removed'
  | 'auth.passkey.success'
  | 'auth.passkey.failure';

export function audit(
  ctx: Ctx,
  req: Request | null,
  event: AuditEvent,
  userId: string | null,
  detail?: Record<string, unknown>,
) {
  ctx.db
    .insert(auditLog)
    .values({
      userId,
      event,
      ip: req ? clientIp(req) : null,
      userAgent: req ? (req.get('user-agent') ?? '').slice(0, 200) : null,
      detail: detail ? JSON.stringify(detail) : null,
      createdAt: ctx.config.now(),
    })
    .run();
}
