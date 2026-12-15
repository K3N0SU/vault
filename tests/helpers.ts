import request from 'supertest';
import { configFromEnv, type AppConfig } from '../src/server/config';
import { openDatabase, type DB } from '../src/server/db/client';
import { createApp } from '../src/server/app';
import { makeCtx, type Ctx } from '../src/server/context';

export interface TestEnv {
  ctx: Ctx;
  db: DB;
  app: ReturnType<typeof createApp>;
  clock: { t: number };
  mail: { email: string; url: string }[];
}

export function makeEnv(overrides: Partial<AppConfig> = {}): TestEnv {
  const clock = { t: Date.UTC(2026, 11, 1, 12, 0, 0) };
  const mail: { email: string; url: string }[] = [];
  const db = openDatabase(':memory:');
  const config = configFromEnv({ now: () => clock.t, ...overrides });
  const ctx: Ctx = makeCtx(db, config, { sendPasswordReset: (email, url) => void mail.push({ email, url }) });
  return { ctx, db, app: createApp(ctx, { staticDir: '__none__' }), clock, mail };
}

export class Client {
  agent: ReturnType<typeof request.agent>;
  csrf = '';
  clientId?: string;
  constructor(public env: TestEnv) {
    this.agent = request.agent(env.app);
  }
  async refreshCsrf() {
    const r = await this.agent.get('/api/auth/csrf');
    this.csrf = r.body.csrfToken;
  }
  private headers() {
    const h: Record<string, string> = { 'x-csrf-token': this.csrf };
    if (this.clientId) h['x-vault-client'] = this.clientId;
    return h;
  }
  get(path: string) {
    return this.agent.get(path).set(this.clientId ? { 'x-vault-client': this.clientId } : {});
  }
  async send(method: 'post' | 'put' | 'patch' | 'delete', path: string, body?: unknown) {
    if (!this.csrf) await this.refreshCsrf();
    const res = await this.agent[method](path).set(this.headers()).send(body as object);
    if (res.body?.csrfToken) this.csrf = res.body.csrfToken;
    return res;
  }
  post(path: string, body?: unknown) {
    return this.send('post', path, body);
  }
  async register(email: string, password = 'a-long-enough-password', displayName = 'Test User') {
    const r = await this.post('/api/auth/register', { email, password, displayName });
    if (r.status !== 201) throw new Error(`register failed ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.user as { id: string };
  }
  async login(email: string, password = 'a-long-enough-password') {
    return this.post('/api/auth/login', { email, password });
  }
}
