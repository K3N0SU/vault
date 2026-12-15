import { expect, test } from '@playwright/test';
import { DEMO_USERS, codeFor, login, register, uniqueEmail, watchConsole } from './helpers';

const PAGES: [string, string][] = [
  ['/', 'Net worth'],
  ['/accounts', 'Accounts'],
  ['/cashflow', 'Cash flow'],
  ['/budgets', 'Budgets'],
  ['/investments', 'Performance'],
  ['/risk', 'Risk'],
  ['/tax-lots', 'Tax lots'],
  ['/rebalance', 'Rebalance'],
  ['/planner', 'Retirement plan'],
  ['/import', 'Import'],
  ['/connections', 'Connections'],
  ['/ledger', 'Ledger'],
  ['/security', 'Security'],
];

test('owner can sign in and every page renders without console or CSP errors', async ({ page }) => {
  const errors = watchConsole(page);
  await login(page, DEMO_USERS.owner);
  await expect(page.getByText('Synthetic demo data').first()).toBeVisible();
  await expect(page.locator('.stat').first()).toContainText('$');
  for (const [path, text] of PAGES) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(path === '/' ? 'Jordan' : text);
    await expect(page.locator('.loading')).toHaveCount(0, { timeout: 15_000 });
    if (['/', '/cashflow', '/risk', '/planner'].includes(path)) await expect(page.locator('svg.recharts-surface').first()).toBeVisible();
  }
  await page.goto('/ledger');
  await expect(page.getByText('Balanced', { exact: true })).toBeVisible();
  await expect(page.getByText('10 of 10')).toBeVisible();
  expect(errors).toEqual([]);
});

test('account detail shows history and reveals the account number on request', async ({ page }) => {
  await login(page, DEMO_USERS.owner);
  await page.goto('/accounts');
  await page.getByText('Everyday Checking').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Everyday Checking');
  await expect(page.getByRole('table').last().locator('tbody tr')).toHaveCount(25);
  await page.getByRole('button', { name: 'Show number' }).click();
  await expect(page.locator('.page-head')).not.toContainText('••••');
});

test('advisor is read-only: no import or connections, no account-number reveal', async ({ page }) => {
  await login(page, DEMO_USERS.advisor);
  await expect(page.locator('.stat').first()).toContainText('$', { timeout: 15_000 });
  await expect(page.getByLabel('Client')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Import' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Connections' })).toHaveCount(0);
  await page.goto('/accounts');
  await expect(page.getByText('Everyday Checking')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add account' })).toHaveCount(0);
  await page.getByText('Everyday Checking').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Everyday Checking');
  await expect(page.getByRole('button', { name: 'Show number' })).toHaveCount(0);
});

test('TOTP: set up with the shown key, then sign in with a code', async ({ page }) => {
  const email = uniqueEmail('totp');
  const password = 'e2e-only-passphrase-1';
  await register(page, email, password);
  await page.goto('/security');
  await page.getByRole('button', { name: 'Set up' }).click();
  await page.getByLabel('Confirm your password').fill(password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('img.qr')).toBeVisible();
  const secret = (await page.locator('.share-url').innerText()).trim();
  await page.getByLabel('Code from the app').fill(codeFor(secret));
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.locator('.codes span')).toHaveCount(10);
  await page.getByRole('button', { name: 'I have saved them' }).click();
  await expect(page.locator('.badge.ok').first()).toHaveText('On');

  await page.getByRole('button', { name: 'Sign out' }).click();
  await login(page, email, password, { mfa: true });
  await page.getByLabel('6-digit code from your authenticator app').fill(codeFor(secret, 1));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('Synthetic demo data').first()).toBeVisible();
});

test('passkey: register with a virtual authenticator, then sign in without a password', async ({ page, context }) => {
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const email = uniqueEmail('passkey');
  const password = 'e2e-only-passphrase-2';
  await register(page, email, password);
  await page.goto('/security');
  await page.getByRole('button', { name: 'Add passkey' }).click();
  await page.getByLabel('Name').fill('Virtual key');
  await page.getByLabel('Confirm password').fill(password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('.codes span')).toHaveCount(10);
  await page.getByRole('button', { name: 'I have saved them' }).click();
  await expect(page.getByText('Virtual key')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.getByText('Synthetic demo data').first()).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await login(page, email, password, { mfa: true });
  await page.getByRole('button', { name: /passkey/i }).first().click();
  await expect(page.getByText('Synthetic demo data').first()).toBeVisible();
});

test('share link opens a read-only view, and stops working once revoked', async ({ page, browser }) => {
  await login(page, DEMO_USERS.owner);
  await page.goto('/security');
  await page.getByLabel('Label').fill('E2E reviewer');
  await page.getByRole('button', { name: 'Create link' }).click();
  const url = (await page.locator('.share-url').innerText()).trim();
  expect(url).toMatch(/\/shared#t=/);

  const guest = await browser.newContext();
  const g = await guest.newPage();
  await g.goto(url);
  await expect(g.getByRole('heading', { level: 1 })).toContainText("Jordan Ellis's finances");
  await expect(g.getByText('Net worth').first()).toBeVisible();
  await expect(g.locator('body')).not.toContainText('••••');

  await page.getByRole('button', { name: 'Done' }).click();
  await page.locator('.list-item', { hasText: 'E2E reviewer' }).getByRole('button', { name: 'Revoke' }).click();
  await g.reload();
  await expect(g.locator('.alert')).toBeVisible();
  await guest.close();
});

test('bank connection: consent at the sandbox bank, import, and reconcile on sync', async ({ page }) => {
  await login(page, DEMO_USERS.owner);
  await page.goto('/connections');
  await page.getByRole('button', { name: 'Connect Sandbox Bank' }).click();
  await expect(page.getByRole('button', { name: 'Allow access' })).toBeVisible();
  await page.getByRole('button', { name: 'Allow access' }).click();
  await expect(page).toHaveURL(/\/connections\?linked=1/);
  await expect(page.getByText('Connected. Accounts and 90 days')).toBeVisible();
  await page.getByRole('button', { name: 'Sync now' }).first().click();
  await expect(page.getByText(/Imported \d+ new transactions/)).toBeVisible();
  await expect(page.getByText('Reconciled').first()).toBeVisible();
});
