import { expect, test, type Page } from '@playwright/test';

async function addExpense(page: Page, description: string) {
  await page.locator('button.fab').click();
  const dialog = page.getByRole('dialog', { name: 'NEW TRANSACTION' });
  await dialog.getByRole('textbox', { name: 'Amount' }).fill('12.34');
  await dialog.getByRole('textbox', { name: 'Description' }).fill(description);
  await dialog.getByLabel('Category', { exact: true }).selectOption({ label: 'Grocery & Supermarket' });
  await dialog.getByRole('button', { name: 'SAVE', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(description, { exact: true })).toBeVisible();
}

test('creates, persists, backs up, clears, and atomically restores a transaction', async ({ page }, testInfo) => {
  const description = `E2E restore ${Date.now()}`;
  await page.goto('./');
  await page.locator('button.fab').click();
  await page.getByRole('textbox', { name: 'Amount' }).fill('12.34');
  await page.getByRole('textbox', { name: 'Description' }).fill(description);
  await page.getByRole('button', { name: 'SAVE' }).click();
  await expect(page.getByText(description)).toBeVisible();
  await page.reload();
  await expect(page.getByText(description)).toBeVisible();

  await page.getByRole('link', { name: 'Settings' }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: /system backup json/i }).click();
  const download = await downloadPromise;
  const backupPath = testInfo.outputPath('spendwise-backup.json');
  await download.saveAs(backupPath);

  await page.getByRole('button', { name: /clear all transactions/i }).click();
  await page.getByRole('button', { name: /confirm destruction/i }).click();
  await expect(page.getByText(/all transactions have been removed/i)).toBeVisible();

  await page.getByLabel('Restore backup JSON file').setInputFiles(backupPath);
  await expect(page.getByRole('dialog', { name: 'Replace all SpendWise data?' })).toBeVisible();
  await page.getByRole('button', { name: 'Restore backup', exact: true }).click();
  await expect(page.getByText(/backup restored/i)).toBeVisible();
  await page.getByRole('link', { name: 'Transactions' }).click();
  await expect(page.getByText(description)).toBeVisible();
});

test('rejects a corrupted restore without changing existing data', async ({ page }, testInfo) => {
  await page.goto('./?page=settings');
  const invalidPath = testInfo.outputPath('invalid-backup.json');
  await import('node:fs/promises').then(fs => fs.writeFile(invalidPath, '{broken'));
  await page.getByLabel('Restore backup JSON file').setInputFiles(invalidPath);
  await expect(page.getByText(/backup is not valid json/i)).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Replace all SpendWise data?' })).toHaveCount(0);
});

test('bulk categorizes and deletes only selected ledger rows across reloads', async ({ page }) => {
  await page.goto('./?page=transactions');
  const selected = ['EXAMPLE_BULK_ONE', 'EXAMPLE_BULK_TWO'];
  const retained = 'EXAMPLE_BULK_KEEP';
  for (const description of [...selected, retained]) await addExpense(page, description);

  const results = page.getByRole('region', { name: 'Transaction results' });
  const row = (description: string) => results.locator('.ledger-row').filter({
    has: page.getByRole('checkbox', { name: `Select ${description}`, exact: true }),
  });
  for (const description of selected) await row(description).getByRole('checkbox').check();
  await expect(page.getByText('2 selected', { exact: true })).toBeVisible();
  await expect(row(retained).getByRole('checkbox')).not.toBeChecked();

  const category = page.getByRole('combobox', { name: 'Bulk category' });
  const categoryLabel = await category.getByRole('option', { name: /Rent payments/ }).textContent();
  await category.selectOption({ label: categoryLabel! });
  await page.getByRole('button', { name: 'Bulk Categorize' }).click();
  for (const description of selected) await expect(row(description)).toContainText('Rent payments');
  await expect(row(retained)).toContainText('Grocery & Supermarket');

  await page.reload();
  for (const description of selected) {
    await expect(row(description)).toContainText('Rent payments');
    await row(description).getByRole('checkbox').check();
  }
  await page.getByRole('button', { name: 'Bulk Delete' }).click();
  const confirm = page.getByRole('dialog', { name: 'Bulk delete transactions?' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Delete selected' }).click();
  await expect(confirm).toBeHidden();

  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await expect(row(retained)).toContainText('Grocery & Supermarket');
    for (const description of selected) await expect(row(description)).toHaveCount(0);
    await expect(results.locator('.ledger-row')).toHaveCount(1);
  }
});

test('restores a deleted ledger row with Undo and keeps it after reload', async ({ page }) => {
  await page.goto('./?page=transactions');
  const description = 'EXAMPLE_UNDO_EXPENSE';
  await addExpense(page, description);
  const row = page.getByText(description, { exact: true });

  await page.getByRole('button', { name: `Delete ${description}` }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete transaction?' });
  await confirm.getByRole('button', { name: 'Delete transaction', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: `Deleted ${description}.` })).toBeVisible();
  await expect(page.getByText('No transactions yet.')).toBeVisible();
  await expect(row).toHaveCount(0);

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(row).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeHidden();
  await page.reload();
  await expect(row).toBeVisible();
});

test('previews, cancels, imports, and detects duplicate CSV uploads in Settings', async ({ page }) => {
  await page.goto('./?page=settings');
  const description = 'EXAMPLE_CSV_EXPENSE';
  const file = {
    name: 'example-expense.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`Date,Description,Amount,Currency,Account\n2026-06-15,${description},-17.50,EUR,EXAMPLE_CARD\n`),
  };
  const upload = page.getByLabel('Import Excel or CSV file');
  const preview = page.getByRole('dialog', { name: 'Import Preview' });
  const transactions = page.getByRole('link', { name: 'Transactions', exact: true });
  const settings = page.getByRole('link', { name: 'Settings', exact: true });

  await upload.setInputFiles(file);
  await expect(preview.getByRole('row', { name: /New.*EXAMPLE_CSV_EXPENSE/ })).toBeVisible();
  await preview.getByRole('button', { name: 'Cancel' }).click();
  await expect(preview).toBeHidden();
  await transactions.click();
  await expect(page.getByText('No transactions yet.')).toBeVisible();

  await settings.click();
  await upload.setInputFiles(file);
  await preview.getByRole('button', { name: 'Import 1 new' }).click();
  await expect(preview).toBeHidden();
  await expect(page.getByText('Imported 1 transactions. 0 duplicate(s) skipped.')).toBeVisible();
  await transactions.click();
  await expect(page.getByText(description, { exact: true })).toBeVisible();

  await settings.click();
  await upload.setInputFiles(file);
  await expect(preview.getByRole('button', { name: 'Duplicate (1)', exact: true })).toBeVisible();
  await expect(preview.getByRole('row', { name: /Duplicate.*EXAMPLE_CSV_EXPENSE/ })).toBeVisible();
  await expect(preview.getByRole('button', { name: 'Import transactions' })).toBeDisabled();
  await preview.getByRole('button', { name: 'Cancel' }).click();
  await transactions.click();
  await page.reload();
  await expect(page.getByText(description, { exact: true })).toHaveCount(1);
});
