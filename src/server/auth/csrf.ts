import type { NextFunction, Request, Response } from 'express';
import type { Ctx } from '../context';
import { hmacHex, randomToken, safeEqual } from '../lib/crypto';
import { audit } from '../lib/audit';
import { cookieOptions, parseCookies, preCookieName } from './session';

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function csrfTokenForBinding(ctx: Ctx, binding: string) {
  return hmacHex(ctx.config.csrfSecret, binding);
}

export function bindingFor(req: Request, ctx: Ctx): string | undefined {
  if (req.auth) return `sid:${req.auth.session.id}`;
  const pre = parseCookies(req)[preCookieName(ctx)];
  return pre ? `pre:${pre}` : undefined;
}

export function issueCsrfToken(ctx: Ctx, req: Request, res: Response): string {
  let binding = bindingFor(req, ctx);
  if (!binding) {
    const pre = randomToken(24);
    res.cookie(preCookieName(ctx), pre, cookieOptions(ctx, 24 * 60 * 60_000));
    binding = `pre:${pre}`;
  }
  return csrfTokenForBinding(ctx, binding);
}

export function csrfGuard(ctx: Ctx) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!UNSAFE.has(req.method)) return next();
    const origin = req.get('origin');
    const fetchSite = req.get('sec-fetch-site');
    const binding = bindingFor(req, ctx);
    const header = req.get('x-csrf-token') ?? '';
    let reason: string | null = null;
    if (fetchSite === 'cross-site') reason = 'cross-site fetch';
    else if (origin && !ctx.config.allowedOrigins.includes(origin)) reason = 'origin not allowed';
    else if (!binding) reason = 'no session or pre-session cookie';
    else if (!safeEqual(header, csrfTokenForBinding(ctx, binding))) reason = 'token mismatch';
    if (reason) {
      audit(ctx, req, 'csrf.rejected', req.auth?.user.id ?? null, { reason, path: req.path });
      return res.status(403).json({ error: 'csrf', message: 'Request failed CSRF validation' });
    }
    next();
  };
}
