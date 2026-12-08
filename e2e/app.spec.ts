import { expect, test } from '@playwright/test';

const pages = [
  ['Dashboard', 'CONTROL PANEL', ''],
  ['Transactions', 'TRANSACTIONS LOG', '?page=transactions'],
  ['Budgets', 'BUDGET MANAGER', '?page=budgets'],
  ['Savings', 'SAVINGS GOALS', '?page=savings'],
  ['Reports', 'MONTHLY REPORT', '?page=reports'],
  ['Comparison', 'Monthly Comparison', '?page=comparison'],
  ['Categories', 'CATEGORY MANAGEMENT', '?page=categories'],
  ['Settings', 'SYSTEM SETTINGS', '?page=settings'],
] as const;

test('loads, exposes URL-addressable navigation, and follows browser history', async ({ page }) => {
  const runtimeErrors: string[] = [];
  page.on('pageerror', error => runtimeErrors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') runtimeErrors.push(message.text());
  });
  await page.goto('./');
  await expect(page.getByRole('heading', { name: 'CONTROL PANEL' })).toBeVisible();

  for (const [label, heading, query] of pages.slice(1)) {
    await page.getByRole('link', { name: label, exact: true }).click();
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${query.replace('?', '\\?')}$`));
    await expect(page.getByRole('link', { name: label, exact: true })).toHaveAttribute('aria-current', 'page');
  }

  await page.goBack();
  await expect(page.getByRole('heading', { name: 'CATEGORY MANAGEMENT' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'CATEGORY MANAGEMENT' })).toBeVisible();
  expect(runtimeErrors).toEqual([]);
});

test('deep links, theme persistence, and transaction dialog keyboard behavior work', async ({ page }) => {
  await page.goto('./?page=settings');
  await expect(page.getByRole('heading', { name: 'SYSTEM SETTINGS' })).toBeVisible();
  await page.getByRole('link', { name: 'Dashboard' }).click();

  const theme = page.getByRole('button', { name: /dark mode/i });
  await theme.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  const trigger = page.locator('button.fab');
  await trigger.focus();
  await page.keyboard.press('Alt+n');
  const dialog = page.getByRole('dialog', { name: 'NEW TRANSACTION' });
  await expect(dialog).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Amount' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('modifier shortcuts navigate to every page and focus ledger search', async ({ page }) => {
  await page.goto('./?page=settings');
  await expect(page.getByRole('heading', { name: 'SYSTEM SETTINGS' })).toBeVisible();

  for (const [index, [label, heading, query]] of pages.entries()) {
    await page.keyboard.press(`Alt+${index + 1}`);
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    await expect(page).toHaveURL(url => url.search === query);
    await expect(page.getByRole('link', { name: label, exact: true })).toHaveAttribute('aria-current', 'page');
  }

  await page.keyboard.press('Alt+/');
  await expect(page).toHaveURL(url => url.search === '?page=transactions');
  await expect(page.getByRole('searchbox', { name: 'Search', exact: true })).toBeFocused();
});

test('single-key shortcuts require opt-in, persist, and leave input typing alone', async ({ page }) => {
  await page.goto('./');
  const trigger = page.locator('button.fab');
  const transaction = page.getByRole('dialog', { name: 'NEW TRANSACTION' });
  const helpButton = page.getByRole('button', { name: 'Keyboard shortcuts' });
  const help = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  const optIn = help.getByRole('checkbox', { name: /enable single-key shortcuts/i });

  await trigger.focus();
  await page.keyboard.press('n');
  await expect(transaction).toBeHidden();

  await helpButton.click();
  await expect(optIn).not.toBeChecked();
  await optIn.check();
  await page.keyboard.press('Escape');
  await expect(help).toBeHidden();
  await page.reload();
  await helpButton.click();
  await expect(optIn).toBeChecked();
  await page.keyboard.press('Escape');

  await trigger.focus();
  await page.keyboard.press('n');
  await expect(transaction).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(transaction).toBeHidden();

  await page.keyboard.press('/');
  const search = page.getByRole('searchbox', { name: 'Search', exact: true });
  await expect(search).toBeFocused();
  await search.pressSequentially('n/?');
  await expect(search).toHaveValue('n/?');
  await expect(search).toBeFocused();
  await expect(transaction).toBeHidden();
  await expect(help).toBeHidden();
});
