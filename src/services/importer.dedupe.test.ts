import { beforeEach, describe, expect, it } from 'vitest';
import { addTransaction, db } from '../db/database';
import { importCardExcel, previewCardExcel, sanitizeSpreadsheetCell } from './importer';
import { invalidateClassifierCache } from './classifier';
import { createBackupSnapshot, parseBackupText, serializeBackup } from './backup';

const header = 'Date,Description,Category,Amount,Currency,Account,Notes\r\n';

describe('spreadsheet import duplicate safety', () => {
  beforeEach(async () => {
    await db.transactions.clear();
    await db.categories.clear();
    await db.categories.add({
      id: 7, name: 'EXAMPLE_CATEGORY', keywords: [], icon: 'E', color: '#000000', isDefault: false, isIncome: false
    });
    invalidateClassifierCache();
  });

  it('skips a currency- and account-matched existing Gmail purchase with an equivalent merchant', async () => {
    await addTransaction({
      date: new Date(2026, 5, 12, 10, 5), amount: -1.6, description: 'EXAMPLE HEALTH CENTER',
      account: 'EXAMPLE_CARD', currency: 'EUR', tags: ['gmail', 'gmail-msg:EXAMPLE_ID'],
      details: 'Card notification', categoryId: 7, isRecurring: false, isContabilized: false
    });
    const csv = new File([header, '6/12/2026,Example Health Center City,7,-1.60,EUR,EXAMPLE_CARD,\r\n'], 'card.csv');

    await expect(importCardExcel(csv)).resolves.toMatchObject({ success: true, imported: 0, skipped: 1 });
  });

  it('previews and commits the same CSV duplicates while keeping distinct currencies and accounts', async () => {
    const first = '6/12/2026,"EXAMPLE SHOP, ""ROME""",7,-1.60,EUR,EXAMPLE_CARD,"First line\r\nSecond line"\r\n';
    const csv = new File([
      '\uFEFF', header, first, first,
      first.replace(',EUR,', ',USD,'),
      first.replace('EXAMPLE_CARD', 'EXAMPLE_OTHER_CARD'),
    ], 'export.csv');

    const preview = await previewCardExcel(csv);
    expect(preview).toMatchObject({ success: true, newCount: 3, duplicateCount: 1 });
    expect(preview.items[0]).toMatchObject({
      date: new Date(2026, 5, 12), categoryId: 7, description: 'EXAMPLE SHOP, "ROME"', details: 'First line\r\nSecond line',
    });
    await expect(importCardExcel(csv)).resolves.toMatchObject({ success: true, imported: 3, skipped: 1 });
    await expect(importCardExcel(csv)).resolves.toMatchObject({ success: true, imported: 0, skipped: 4 });
  });

  it.each([
    ['-1,005', -1.005],
    ['-12,50', -12.5],
    ['1.234,56', 1234.56],
    ['1,234.56', 1234.56],
    ['1,000,000', 1000000],
    ['10.075', 10.075],
  ])('parses %s as %s', async (input, amount) => {
    const csv = new File([header, `6/12/2026,Example shop,7,"${input}",EUR,Visa,\r\n`], 'card.csv');
    await expect(previewCardExcel(csv)).resolves.toMatchObject({ items: [{ amount }] });
  });

  it('preserves a dot thousands separator in an Italian statement', async () => {
    const csv = new File(['Data;Operazione;Importo\r\n12/06/2026;Example shop;-1.234\r\n'], 'card.csv');
    await expect(previewCardExcel(csv)).resolves.toMatchObject({ items: [{ amount: -1234 }] });
  });

  it('revalidates cached categories for both new and modified rows before committing', async () => {
    const fallbackId = await db.categories.add({
      name: 'Other expenses', keywords: [], icon: 'E', color: '#000000', isDefault: true, isIncome: false
    });
    const existingId = await addTransaction({
      date: new Date(2026, 5, 12), description: 'Existing shop', details: '', amount: -5, categoryId: fallbackId,
      currency: 'EUR', account: 'Visa', isRecurring: false, isContabilized: false, tags: []
    });
    const csv = new File([
      header, '6/12/2026,Existing shop,7,-6,EUR,Visa,\r\n', '6/12/2026,New shop,7,-4,EUR,Visa,\r\n'
    ], 'card.csv');
    await expect(previewCardExcel(csv)).resolves.toMatchObject({
      items: [{ categoryId: 7, status: 'modified' }, { categoryId: 7, status: 'new' }]
    });
    await db.categories.delete(7);
    await expect(importCardExcel(csv, true)).resolves.toMatchObject({ success: true, imported: 1, updated: 1 });
    await expect(db.transactions.get(existingId)).resolves.toMatchObject({ categoryId: fallbackId, amount: -6 });
    expect(parseBackupText(serializeBackup(await createBackupSnapshot())).transactions)
      .toMatchObject([{ categoryId: fallbackId }, { categoryId: fallbackId }]);
  });

  it('dedupes a legacy UTC-midnight generic row against the same local calendar date and rounded amount', async () => {
    await addTransaction({
      date: new Date('2026-12-01T00:00:00Z'), amount: -10.075, description: 'Card transaction',
      account: 'Visa', currency: 'EUR', tags: [], details: '', categoryId: 7, isRecurring: false, isContabilized: false
    });
    const csv = new File([header, '2026-12-01,Card transaction,7,-10.08,EUR,Visa,\r\n'], 'card.csv');
    await expect(previewCardExcel(csv)).resolves.toMatchObject({ duplicateCount: 1 });
    await expect(importCardExcel(csv)).resolves.toMatchObject({ success: true, imported: 0, skipped: 1 });
  });

  it('round-trips an XLSX workbook with SpendWise export columns', async () => {
    const { default: writeXlsxFile } = await import('write-excel-file/browser');
    const blob = await writeXlsxFile([
      ['Date', 'Description', 'Category', 'Amount', 'Currency', 'Account', 'Notes'],
      ['6/12/2026', 'EXAMPLE SHOP', 7, -1.60, 'USD', 'EXAMPLE_CARD', 'EXAMPLE_NOTE'],
    ]).toBlob();
    const file = new File([blob], 'export.xlsx');

    await expect(previewCardExcel(file)).resolves.toMatchObject({
      newCount: 1,
      items: [{ date: new Date(2026, 5, 12), categoryId: 7, currency: 'USD', details: 'EXAMPLE_NOTE' }],
    });
    await expect(importCardExcel(file)).resolves.toMatchObject({ success: true, imported: 1 });
  });

  it('neutralizes spreadsheet formulas and preserves ordinary cells', () => {
    for (const prefix of ['=', '+', '-', '@', '\t', '\r']) {
      expect(sanitizeSpreadsheetCell(`${prefix}EXAMPLE`)).toBe(`'${prefix}EXAMPLE`);
    }
    expect(sanitizeSpreadsheetCell('EXAMPLE SHOP')).toBe('EXAMPLE SHOP');
  });
});
