import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { ZodError } from 'zod';
import type { Ctx } from './context';
import { attachSession } from './auth/middleware';
import { csrfGuard } from './auth/csrf';
import { authRouter } from './auth/routes';
import { dataRouter } from './routes/data';
import { adminRouter } from './routes/admin';
import { securityHeaders } from './security';
import { insightsRouter } from './routes/insights';
import { sharedViewRouter, shareLinksRouter } from './routes/sharing';
import { connectionsRouter } from './routes/connections';
import type { MockBank } from './connectors/mockbank';

export function createApp(ctx: Ctx, opts: { staticDir?: string; mockBank?: MockBank } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', ctx.config.production ? 1 : false);
  app.use(securityHeaders(ctx.config.production));
  if (opts.mockBank) app.use('/mock-bank', opts.mockBank.router());

  const api = express.Router();
  api.use(express.json({ limit: '2mb' }));
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.use(attachSession(ctx));
  api.use(csrfGuard(ctx));
  api.use('/auth', authRouter(ctx));
  api.use('/admin', adminRouter(ctx));
  api.use('/shared', sharedViewRouter(ctx));
  api.use('/share-links', shareLinksRouter(ctx));
  api.use('/connections', connectionsRouter(ctx));
  api.use(dataRouter(ctx));
  api.use(insightsRouter(ctx));
  api.use((_req, res) => res.status(404).json({ error: 'not_found' }));
  app.use('/api', api);

  const staticDir = opts.staticDir ?? resolve('dist/web');
  if (existsSync(staticDir)) {
    app.use(express.static(staticDir, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(resolve(staticDir, 'index.html')));
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      return res.status(400).json({
        error: 'validation',
        message: err.issues[0]?.message ?? 'Invalid input',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const e = err as { type?: string; status?: number };
    if (e?.type === 'entity.parse.failed') return res.status(400).json({ error: 'validation', message: 'Malformed JSON' });
    if (e?.type === 'entity.too.large') return res.status(413).json({ error: 'too_large' });
    console.error(err);
    res.status(500).json({ error: 'internal' });
  });
  return app;
}
