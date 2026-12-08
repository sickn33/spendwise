import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addTransaction, db } from '../db/database';
import { cleanupLikelyGmailDuplicates, syncCardTransactionsFromGmail } from './gmailSync';

const date = new Date(2026, 1, 10, 14, 21);
const options = { accessToken: 'EXAMPLE_TOKEN', senderEmail: 'alerts@example.com' };

function seedAlert(id: string, description: string, currency = 'EUR', account = 'Payment card (email)') {
  return addTransaction({
    date, description, amount: -12.34, currency, account, details: 'EXAMPLE_ALERT',
    categoryId: 1, isRecurring: false, isContabilized: false, tags: ['gmail', `gmail-msg:${id}`]
  });
}

function seedStatement(overrides: { description?: string; amount?: number; currency?: string } = {}) {
  return addTransaction({
    date, description: 'EXAMPLE MARKET', amount: -12.34, currency: 'EUR', account: 'Visa',
    details: 'EXAMPLE_STATEMENT', categoryId: 1, isRecurring: false, isContabilized: true, tags: [],
    ...overrides
  });
}

function gmailFetch(list: string[]) {
  const mock = vi.fn(async (value: string) => {
    const path = new URL(value).pathname;
    const id = path.split('/').at(-1);
    const response = id === 'messages'
      ? { messages: list.map(id => ({ id })) }
      : { id, internalDate: String(date.getTime()), payload: {
        mimeType: 'text/plain',
        body: { data: Buffer.from('Spesa di EUR 12,34 presso EXAMPLE MARKET il 10/02/2026 alle 14:21.').toString('base64url') }
      } };
    return { ok: true, json: async () => response };
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

describe('syncCardTransactionsFromGmail import', () => {
  beforeEach(async () => {
    await db.transactions.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('skips indexed specific alerts before fetching and preserves equivalent purchases with distinct IDs', async () => {
    await seedAlert('EXAMPLE_FIRST', 'EXAMPLE MARKET');
    const fetch = gmailFetch(['EXAMPLE_FIRST', 'EXAMPLE_SECOND', 'EXAMPLE_THIRD']);

    const result = await syncCardTransactionsFromGmail(options);

    expect(result).toMatchObject({ scanned: 3, imported: 2, skipped: 1, updated: 0, removed: 0 });
    expect(fetch.mock.calls.slice(1).map(([url]) => new URL(url).pathname.split('/').at(-1)))
      .toEqual(['EXAMPLE_SECOND', 'EXAMPLE_THIRD']);
    expect(await db.transactions.toArray()).toMatchObject([
      { description: 'EXAMPLE MARKET', tags: ['gmail', 'gmail-msg:EXAMPLE_FIRST'] },
      { amount: -12.34, description: 'EXAMPLE MARKET', tags: ['gmail', 'bank-card', 'gmail-msg:EXAMPLE_SECOND'] },
      { amount: -12.34, description: 'EXAMPLE MARKET', tags: ['gmail', 'bank-card', 'gmail-msg:EXAMPLE_THIRD'] },
    ]);
  });

  it('limits concurrent Gmail detail fetches to five', async () => {
    const ids = Array.from({ length: 8 }, (_, index) => `EXAMPLE_${index}`);
    const fetch = gmailFetch(ids);
    const respond = fetch.getMockImplementation()!;
    const releases: Array<() => void> = [];
    let active = 0;
    let peak = 0;
    fetch.mockImplementation(async url => {
      if (new URL(url).pathname.endsWith('/messages')) return respond(url);
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>(resolve => releases.push(resolve));
      active--;
      return respond(url);
    });

    const sync = syncCardTransactionsFromGmail(options);
    try {
      await vi.waitFor(() => expect(releases).toHaveLength(5));
      releases.splice(0).reverse().forEach(release => release());
      await vi.waitFor(() => expect(releases).toHaveLength(3));
    } finally {
      releases.splice(0).forEach(release => release());
    }

    await expect(sync).resolves.toMatchObject({ imported: 8 });
    expect(peak).toBe(5);
    expect((await db.transactions.toArray()).map(row => row.tags.at(-1)))
      .toEqual(ids.map(id => `gmail-msg:${id}`));
  });

  it('links one equivalent alert to a statement across account labels and preserves a later distinct alert', async () => {
    const statementId = await seedStatement({ amount: -12.335 });
    await seedStatement({ currency: 'USD' });
    await seedStatement({ description: 'EXAMPLE PARKING' });
    gmailFetch(['EXAMPLE_MATCH']);

    await expect(syncCardTransactionsFromGmail(options)).resolves.toMatchObject({ imported: 0, skipped: 1, updated: 1 });
    expect(await db.transactions.get(statementId)).toMatchObject({
      account: 'Visa', details: 'EXAMPLE_STATEMENT', isContabilized: true,
      tags: expect.arrayContaining(['gmail-msg:EXAMPLE_MATCH'])
    });

    const fetch = gmailFetch(['EXAMPLE_MATCH', 'EXAMPLE_DISTINCT']);
    await expect(syncCardTransactionsFromGmail(options)).resolves.toMatchObject({ imported: 1, skipped: 1, removed: 0 });
    expect(fetch.mock.calls.slice(1).map(([url]) => new URL(url).pathname.split('/').at(-1))).toEqual(['EXAMPLE_DISTINCT']);
    expect(await db.transactions.count()).toBe(4);
  });

  it('keeps new alerts when several distinct message IDs could match the same statement', async () => {
    await seedStatement();
    gmailFetch(['EXAMPLE_FIRST', 'EXAMPLE_SECOND']);

    await expect(syncCardTransactionsFromGmail(options)).resolves.toMatchObject({ imported: 2, skipped: 0, removed: 0 });
    expect(await db.transactions.count()).toBe(3);
  });

  it('keeps the message identity on the statement after manual cleanup', async () => {
    const statementId = await seedStatement();
    const duplicateId = await seedAlert('EXAMPLE_MATCH', 'EXAMPLE MARKET');
    await expect(cleanupLikelyGmailDuplicates()).resolves.toMatchObject({ removedIds: [duplicateId] });
    expect(await db.transactions.get(statementId)).toMatchObject({
      account: 'Visa', tags: expect.arrayContaining(['gmail-msg:EXAMPLE_MATCH'])
    });

    gmailFetch(['EXAMPLE_MATCH', 'EXAMPLE_DISTINCT']);
    await expect(syncCardTransactionsFromGmail(options)).resolves.toMatchObject({ imported: 1, skipped: 1 });
    expect(await db.transactions.count()).toBe(2);
  });

  it('upgrades the generic row by message ID while retaining another same-amount named purchase', async () => {
    const genericId = await seedAlert('EXAMPLE_GENERIC', 'Card transaction');
    const namedId = await seedAlert('EXAMPLE_NAMED', 'EXAMPLE MARKET');
    gmailFetch(['EXAMPLE_GENERIC', 'EXAMPLE_NAMED']);

    await expect(syncCardTransactionsFromGmail(options))
      .resolves.toMatchObject({ imported: 0, updated: 1, removed: 0 });
    expect(await db.transactions.get(genericId)).toMatchObject({ description: 'EXAMPLE MARKET' });
    expect(await db.transactions.get(namedId)).toMatchObject({ details: 'EXAMPLE_ALERT' });
  });

  it('preserves generic rows with mismatched currency or account', async () => {
    const currencyId = await seedAlert('EXAMPLE_USD', 'Transazione carta', 'USD');
    const accountId = await seedAlert('EXAMPLE_CARD', 'Transazione carta', 'EUR', 'EXAMPLE_OTHER_CARD');
    gmailFetch(['EXAMPLE_USD', 'EXAMPLE_CARD']);

    await expect(syncCardTransactionsFromGmail(options))
      .resolves.toMatchObject({ imported: 0, updated: 0, removed: 0, skipped: 2 });
    expect(await db.transactions.get(currencyId)).toMatchObject({ description: 'Transazione carta', currency: 'USD' });
    expect(await db.transactions.get(accountId)).toMatchObject({ description: 'Transazione carta', account: 'EXAMPLE_OTHER_CARD' });
  });
});
