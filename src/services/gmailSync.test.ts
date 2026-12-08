import { describe, expect, it, vi } from 'vitest';
import {
  buildGmailSearchQuery,
  resolveGmailSearchQuery,
  syncCardTransactionsFromGmail,
  extractMessageBody,
  extractMessageBodyFromMessage,
  findLikelyDuplicateTransactionIds,
  isGmailTokenValid
} from './gmailSync';

function toBase64Url(value: string): string {
  return Buffer.from(value, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

describe('gmailSync utilities', () => {
  it('builds query filtering by sender', () => {
    expect(buildGmailSearchQuery('alerts@example.com')).toBe('from:alerts@example.com');
  });

  it('uses a custom personal-mail query when configured', () => {
    expect(resolveGmailSearchQuery({
      senderEmail: 'alerts@example.com',
      searchQuery: 'subject:card-payment newer_than:90d'
    })).toBe('subject:card-payment newer_than:90d');
  });

  it('passes custom personal-mail query to Gmail list API', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ messages: [] })
    });

    vi.stubGlobal('fetch', fetchMock);

    await syncCardTransactionsFromGmail({
      accessToken: ['token', 'abc'].join('-'),
      senderEmail: 'alerts@example.com',
      searchQuery: 'subject:card-payment newer_than:90d',
      maxResults: 7
    });

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.get('q')).toBe('subject:card-payment newer_than:90d');
    expect(url.searchParams.get('maxResults')).toBe('7');

    vi.unstubAllGlobals();
  });

  it('paginates Gmail message listings up to the configured limit without duplicate ids', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ messages: [{ id: 'a' }], nextPageToken: 'next' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ messages: [{ id: 'a' }, { id: 'b' }] }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'a', payload: {}, snippet: '' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'b', payload: {}, snippet: '' }) });
    vi.stubGlobal('fetch', fetchMock);

    const result = await syncCardTransactionsFromGmail({ accessToken: 'token', senderEmail: 'sender@example.com', maxResults: 2 });

    expect(result).toMatchObject({ scanned: 2, skipped: 2, imported: 0 });
    expect(new URL(String(fetchMock.mock.calls[1][0])).searchParams.get('pageToken')).toBe('next');
    vi.unstubAllGlobals();
  });

  it('stops safely when Gmail repeats a pagination token', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ messages: [{ id: 'a' }], nextPageToken: 'same' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ messages: [{ id: 'a' }], nextPageToken: 'same' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'a', payload: {}, snippet: '' }) });
    vi.stubGlobal('fetch', fetchMock);

    const result = await syncCardTransactionsFromGmail({ accessToken: 'token', senderEmail: 'sender@example.com', maxResults: 25 });

    expect(result).toMatchObject({ scanned: 1, skipped: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    vi.unstubAllGlobals();
  });

  it('retries rate limits, reports partial message failures, and surfaces expired authorization', async () => {
    const rateLimitedFetch = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 429, statusText: 'Too Many Requests', headers: { get: () => '0' } })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ messages: [] }) });
    vi.stubGlobal('fetch', rateLimitedFetch);
    await expect(syncCardTransactionsFromGmail({ accessToken: 'token', senderEmail: 'sender@example.com' })).resolves.toMatchObject({ success: true, scanned: 0 });
    expect(rateLimitedFetch).toHaveBeenCalledTimes(2);

    const partialFetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ messages: [{ id: 'good' }, { id: 'bad' }] }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'good', payload: {}, snippet: '' }) })
      .mockResolvedValueOnce({ ok: false, status: 400, statusText: 'Bad Request', headers: { get: () => null } });
    vi.stubGlobal('fetch', partialFetch);
    const partial = await syncCardTransactionsFromGmail({ accessToken: 'token', senderEmail: 'sender@example.com' });
    expect(partial).toMatchObject({ success: false, scanned: 2, skipped: 1 });
    expect(partial.errors[0]).toContain('Message bad');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401, statusText: 'Unauthorized', headers: { get: () => null } }));
    await expect(syncCardTransactionsFromGmail({ accessToken: 'expired', senderEmail: 'sender@example.com' })).rejects.toThrow('authorization expired');
    vi.unstubAllGlobals();
  });

  it('requires a token to remain valid beyond the expiry safety window', () => {
    expect(isGmailTokenValid({ accessToken: 'ok', expiresAt: Date.now() + 31_000 })).toBe(true);
    expect(isGmailTokenValid({ accessToken: 'soon', expiresAt: Date.now() + 29_000 })).toBe(false);
  });

  it('extracts plain text body from nested payload', () => {
    const payload = {
      mimeType: 'multipart/alternative',
      parts: [
        {
          mimeType: 'text/html',
          body: { data: toBase64Url('<p>HTML fallback</p>') }
        },
        {
          mimeType: 'text/plain',
          body: { data: toBase64Url('Hai effettuato una spesa di € 12,34 presso TEST SHOP') }
        }
      ]
    };

    expect(extractMessageBody(payload)).toContain('spesa di € 12,34');
  });

  it('loads text body from attachmentId when inline data is missing', async () => {
    const payload = {
      mimeType: 'multipart/alternative',
      parts: [
        {
          mimeType: 'text/plain',
          body: { attachmentId: 'att-1' }
        }
      ]
    };

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: toBase64Url('Esercente: Example Parking Terminal') })
    });

    vi.stubGlobal('fetch', fetchMock);

    const result = await extractMessageBodyFromMessage('token-abc', 'msg-123', payload);

    expect(result).toContain('Esercente: Example Parking Terminal');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toContain('/messages/msg-123/attachments/att-1?');

    vi.unstubAllGlobals();
  });

  it('finds duplicate ids by gmail message id', () => {
    const txs = [
      { id: 1, date: new Date('2026-02-01'), amount: -10, description: 'SHOP A', tags: ['gmail', 'gmail-msg:abc'] },
      { id: 2, date: new Date('2026-02-01'), amount: -10, description: 'SHOP A', tags: ['gmail', 'gmail-msg:abc'] },
      { id: 3, date: new Date('2026-02-01'), amount: -10, description: 'SHOP A', tags: ['gmail', 'gmail-msg:def'] }
    ];

    expect(findLikelyDuplicateTransactionIds(txs)).toEqual([2]);
  });

  it('keeps a generic Gmail row beside a same-day purchase', () => {
    const txs = [
      { id: 10, date: new Date('2026-02-07'), amount: -2.5, description: 'Transazione carta', tags: ['gmail'] },
      { id: 11, date: new Date('2026-02-07'), amount: -2.5, description: 'EXAMPLE PARKING TERMINAL', tags: [] }
    ];

    expect(findLikelyDuplicateTransactionIds(txs)).toEqual([]);
  });

  it('keeps a generic statement row beside a same-day purchase', () => {
    const txs = [
      { id: 30, date: new Date('2026-02-07'), amount: -2.5, description: 'Transazione carta', tags: [] },
      { id: 31, date: new Date('2026-02-07'), amount: -2.5, description: 'EXAMPLE PARKING TERMINAL', tags: [] }
    ];

    expect(findLikelyDuplicateTransactionIds(txs)).toEqual([]);
  });

  it('keeps generic rows across nearby timestamps', () => {
    const txs = [
      { id: 40, date: new Date('2026-02-07T00:05:00.000Z'), amount: -7.28, description: 'Transazione carta', tags: ['gmail'] },
      { id: 41, date: new Date('2026-02-06T23:40:00.000Z'), amount: -7.28, description: 'EXAMPLE PAY *EXAMPLE TRAVEL 00000000001', tags: [] }
    ];

    expect(findLikelyDuplicateTransactionIds(txs)).toEqual([]);
  });

  it('does not remove generic transactions when no specific counterpart exists', () => {
    const txs = [
      { id: 21, date: new Date('2026-02-07'), amount: -2.5, description: 'Transazione carta', tags: ['gmail'] },
      { id: 22, date: new Date('2026-02-07'), amount: -2.5, description: 'Transazione carta', tags: ['gmail'] }
    ];

    expect(findLikelyDuplicateTransactionIds(txs)).toEqual([]);
  });

  it('keeps the named copy when the generic row has the same message ID', () => {
    const source = { date: new Date('2026-02-07'), amount: -2.5, tags: ['gmail-msg:EXAMPLE_ID'], currency: 'EUR' };
    expect(findLikelyDuplicateTransactionIds([
      { ...source, id: 1, description: 'Card transaction' },
      { ...source, id: 2, description: 'EXAMPLE PARKING' }
    ])).toEqual([1]);
  });

  it('matches alerts across account labels only when the currency agrees', () => {
    const source = { date: new Date('2026-02-07'), amount: -2.5, description: 'EXAMPLE PARKING' };
    const statement = { ...source, id: 2, tags: [], currency: 'EUR', account: 'Visa' };
    const alert = { ...source, id: 1, tags: ['gmail-sync'], account: 'Card alerts' };
    expect(findLikelyDuplicateTransactionIds([{ ...alert, currency: 'USD' }, statement])).toEqual([]);
    expect(findLikelyDuplicateTransactionIds([{ ...alert, currency: 'EUR' }, statement])).toEqual([1]);
    expect(findLikelyDuplicateTransactionIds([{ ...alert, currency: 'EUR', tags: [] }, statement])).toEqual([]);
  });

  it('matches a generic Gmail row only with merchant evidence and a unique counterpart', () => {
    const source = { date: new Date('2026-02-07'), currency: 'EUR' };
    const statement = {
      ...source, id: 2, description: 'EXAMPLE PARKING', tags: [], account: 'Visa', amount: -10.08
    };
    const alert = {
      ...source, id: 1, description: 'Card transaction', tags: [], account: 'Payment card (email)', amount: -10.075
    };
    const identified = { ...alert, details: 'Card payment at EXAMPLE PARKING' };
    expect(findLikelyDuplicateTransactionIds([alert, statement])).toEqual([]);
    expect(findLikelyDuplicateTransactionIds([identified, statement])).toEqual([1]);
    expect(findLikelyDuplicateTransactionIds([identified, statement, { ...statement, id: 3 }])).toEqual([]);
    expect(findLikelyDuplicateTransactionIds([identified, statement, { ...identified, id: 4 }])).toEqual([]);
  });

  it('removes shorter gmail merchant when csv has richer but equivalent merchant name', () => {
    const txs = [
      { id: 50, currency: 'EUR', date: new Date('2026-02-07'), amount: -2.5, description: 'EXAMPLE PARKING', tags: ['gmail', 'gmail-msg:msg-50'] },
      { id: 51, currency: 'EUR', date: new Date('2026-02-07'), amount: -2.5, description: 'Example Parking Terminal', tags: [] }
    ];

    expect(findLikelyDuplicateTransactionIds(txs)).toEqual([50]);
  });

  it('removes gmail merchant with missing reference suffix when csv has same base merchant', () => {
    const txs = [
      { id: 60, currency: 'EUR', date: new Date('2026-02-03'), amount: -7.28, description: 'EXAMPLE PAY *EXAMPLE TRAVEL', tags: ['gmail', 'gmail-msg:msg-60'] },
      { id: 61, currency: 'EUR', date: new Date('2026-02-03'), amount: -7.28, description: 'Example Pay *Example Travel 00000000001', tags: [] }
    ];

    expect(findLikelyDuplicateTransactionIds(txs)).toEqual([60]);
  });

  it('removes a card alert duplicate when XLSX has richer merchant details', () => {
    const txs = [
      {
        id: 70, currency: 'EUR',
        date: new Date('2026-06-12T10:05:00.000Z'),
        amount: -1.6,
        description: 'ACME HEALTH CENTER',
        tags: ['gmail', 'gmail-msg:msg-70']
      },
      {
        id: 71, currency: 'EUR',
        date: new Date('2026-06-12T00:00:00.000Z'),
        amount: -1.6,
        description: 'Acme Health Center City',
        details: 'Card payment on 12/06/2026 at 10:05 at Acme Health Center City',
        tags: []
      }
    ];

    expect(findLikelyDuplicateTransactionIds(txs)).toEqual([70]);
  });

});
