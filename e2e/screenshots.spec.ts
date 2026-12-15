import { expect, test, type Page } from '@playwright/test';
import { DEMO_PASSWORD, DEMO_USERS, login } from './helpers';

test.use({ colorScheme: 'light' });

async function settle(page: Page) {
  await expect(page.locator('.loading')).toHaveCount(0, { timeout: 15_000 });
  await page.waitForTimeout(1600);
}

async function shoot(page: Page, path: string, name: string, fullPage = false) {
  await page.goto(path);
  await settle(page);
  await page.screenshot({ path: `docs/${name}.png`, fullPage });
}

test('capture docs screenshots', async ({ page }) => {
  test.setTimeout(180_000);
  await login(page, DEMO_USERS.owner);
  await expect(page.getByText('Synthetic demo data').first()).toBeVisible();
  await shoot(page, '/', 'dashboard');
  await shoot(page, '/risk', 'risk');
  await shoot(page, '/tax-lots', 'taxlots');
  await shoot(page, '/planner', 'planner');
  await shoot(page, '/ledger', 'ledger');
  await shoot(page, '/budgets', 'budgets');

  await page.goto('/security');
  await settle(page);
  await page.getByRole('button', { name: 'Set up' }).click();
  await page.getByLabel('Confirm your password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('img.qr')).toBeVisible();
  await page.screenshot({ path: 'docs/2fa.png' });

  await page.evaluate(() => localStorage.setItem('vault.theme', 'dark'));
  await shoot(page, '/', 'dashboard-dark');
});
