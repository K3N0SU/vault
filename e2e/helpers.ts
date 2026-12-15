import { expect, type Page } from '@playwright/test';
import { base32Decode, totp } from '../src/server/lib/totp';
import { DEMO_PASSWORD, DEMO_USERS } from '../src/server/db/demo';

export { DEMO_PASSWORD, DEMO_USERS };

export function watchConsole(page: Page) {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const url = m.location().url;
    if (/status of 401/.test(m.text()) && /\/api\/auth\/me$/.test(url)) return;
    errors.push(`${m.text()} (${url})`);
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

export async function login(page: Page, email: string, password = DEMO_PASSWORD, opts: { mfa?: boolean } = {}) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  if (opts.mfa) await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
  else await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

export async function register(page: Page, email: string, password: string, name = 'Test Person') {
  await page.goto('/register');
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/register'));
}

export function codeFor(secretB32: string, offsetSteps = 0) {
  return totp(base32Decode(secretB32.replace(/\s/g, '')), Date.now() + offsetSteps * 30_000);
}

export function uniqueEmail(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
}
