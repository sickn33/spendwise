import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const destinations = ['Dashboard', 'Transactions', 'Budgets', 'Savings', 'Reports', 'Comparison', 'Categories', 'Settings'];
const wcagTags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

test.use({ locale: 'en-US', timezoneId: 'UTC' });

async function openTrendTable(page: Page) {
  const disclosure = page.locator('summary').filter({ hasText: 'View trend data' });
  const table = page.getByRole('table', { name: 'Monthly spending trend' });
  await expect(disclosure).toBeVisible();
  await expect(table).toBeHidden();
  await disclosure.focus();
  await expect(disclosure).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(table).toBeVisible();
  await expect(table.getByRole('columnheader')).toHaveText(['Month', 'Expenses']);
  await expect(table.getByRole('row', { name: /May 2026/ }).getByRole('cell')).toHaveText('€12.50');
  await expect(table.getByRole('row', { name: /June 2026/ }).getByRole('cell')).toHaveText('€24.75');
}

test('all primary pages and the transaction dialog have no WCAG A/AA violations', async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date('2026-06-20T12:00:00Z'));
  await page.goto('./?page=settings');
  await page.getByLabel('Import Excel or CSV file').setInputFiles({
    name: 'example-chart-data.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from([
      'Date,Description,Category,Amount,Currency,Account',
      '2026-05-15,EXAMPLE_MAY_EXPENSE,Grocery & Supermarket,-12.50,EUR,EXAMPLE_CARD',
      '2026-06-15,EXAMPLE_JUNE_EXPENSE,Grocery & Supermarket,-24.75,EUR,EXAMPLE_CARD',
    ].join('\n')),
  });
  await page.getByRole('dialog', { name: 'Import Preview' }).getByRole('button', { name: 'Import 2 new' }).click();
  await expect(page.getByText('Imported 2 transactions. 0 duplicate(s) skipped.')).toBeVisible();

  for (const destination of destinations) {
    await page.getByRole('link', { name: destination, exact: true }).click();
    await expect(page.locator('main h1')).toBeVisible();
    if (destination === 'Dashboard' || destination === 'Reports') await openTrendTable(page);
    if (destination === 'Comparison') {
      await expect(page.getByLabel('Category spending comparison')).toBeVisible();
      const comparison = page.getByRole('row', { name: /Grocery & Supermarket/ });
      await expect(comparison.getByRole('cell', { name: '€24.75', exact: true })).toBeVisible();
      await expect(comparison.getByRole('cell', { name: '€12.50', exact: true })).toBeVisible();
    }

    const results = await new AxeBuilder({ page })
      .withTags(wcagTags)
      .analyze();
    await testInfo.attach(`axe-${destination}`, { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
    expect(results.violations, `${destination}: ${results.violations.map(item => item.id).join(', ')}`).toEqual([]);
  }

  await page.getByRole('link', { name: 'Dashboard' }).click();
  await page.locator('button.fab').click();
  await expect(page.getByRole('dialog', { name: 'NEW TRANSACTION' })).toBeVisible();
  const dialogResults = await new AxeBuilder({ page }).withTags(wcagTags).analyze();
  expect(dialogResults.violations).toEqual([]);
});
