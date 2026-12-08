import { bulkAddTransactions, db } from '../db/database';
import type { Transaction } from '../types';
import { classifyWithSnapshot, loadCategorySnapshot } from './classifier';
import { parseCardEmailText } from './cardEmailParser';
import { toCents } from '../utils/money';

const GOOGLE_IDENTITY_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const GMAIL_TOKEN_STORAGE_KEY = 'spendwise-gmail-token';
const GMAIL_SETTINGS_STORAGE_KEY = 'spendwise-gmail-settings';

export interface GmailSyncSettings {
  googleClientId: string;
  senderEmail: string;
  searchQuery: string;
  maxResults: number;
  autoSync: boolean;
  pollingMinutes: number;
}

export interface GmailAccessToken {
  accessToken: string;
  expiresAt: number;
}

export interface GmailSyncResult {
  success: boolean;
  scanned: number;
  imported: number;
  updated: number;
  removed: number;
  skipped: number;
  errors: string[];
}

export interface GmailDuplicateCleanupResult {
  scanned: number;
  removed: number;
  removedIds: number[];
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GoogleTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

interface GoogleWindow extends Window {
  google?: {
    accounts?: {
      oauth2?: {
        initTokenClient: (config: {
          client_id: string;
          scope: string;
          callback: (response: GoogleTokenResponse) => void;
        }) => GoogleTokenClient;
      };
    };
  };
}

interface GmailMessageRef {
  id: string;
}

interface GmailMessageListResponse {
  messages?: GmailMessageRef[];
  nextPageToken?: string;
}

interface GmailMessageBody {
  data?: string;
  attachmentId?: string;
}

interface GmailMessagePayload {
  mimeType?: string;
  body?: GmailMessageBody;
  parts?: GmailMessagePayload[];
  headers?: GmailMessageHeader[];
}

interface GmailMessageHeader {
  name?: string;
  value?: string;
}

interface GmailMessageDetail {
  id: string;
  snippet?: string;
  internalDate?: string;
  payload?: GmailMessagePayload;
}

interface GmailAttachmentResponse {
  data?: string;
}

interface DuplicateScanTransaction {
  id?: number;
  date: Date;
  amount: number;
  description: string;
  tags: string[];
  details?: string;
  currency?: string;
  account?: string;
}

const GENERIC_MERCHANT_NAMES = new Set([
  'transazione carta',
  'pagamento carta',
  'operazione carta',
  'spesa carta',
  'card transaction'
]);

export const DEFAULT_GMAIL_SYNC_SETTINGS: GmailSyncSettings = {
  googleClientId: import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '',
  senderEmail: 'alerts@example.com',
  searchQuery: '',
  maxResults: 25,
  autoSync: false,
  pollingMinutes: 10
};

export function loadGmailSyncSettings(): GmailSyncSettings {
  const raw = localStorage.getItem(GMAIL_SETTINGS_STORAGE_KEY);
  if (!raw) return DEFAULT_GMAIL_SYNC_SETTINGS;

  try {
    const parsed = JSON.parse(raw) as Partial<GmailSyncSettings>;
    return {
      googleClientId: parsed.googleClientId ?? DEFAULT_GMAIL_SYNC_SETTINGS.googleClientId,
      senderEmail: parsed.senderEmail ?? DEFAULT_GMAIL_SYNC_SETTINGS.senderEmail,
      searchQuery: parsed.searchQuery ?? DEFAULT_GMAIL_SYNC_SETTINGS.searchQuery,
      maxResults: parsed.maxResults ?? DEFAULT_GMAIL_SYNC_SETTINGS.maxResults,
      autoSync: parsed.autoSync ?? DEFAULT_GMAIL_SYNC_SETTINGS.autoSync,
      pollingMinutes: parsed.pollingMinutes ?? DEFAULT_GMAIL_SYNC_SETTINGS.pollingMinutes
    };
  } catch {
    return DEFAULT_GMAIL_SYNC_SETTINGS;
  }
}

export function saveGmailSyncSettings(settings: GmailSyncSettings): void {
  localStorage.setItem(GMAIL_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
}

export function loadGmailToken(): GmailAccessToken | null {
  const raw = sessionStorage.getItem(GMAIL_TOKEN_STORAGE_KEY);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as GmailAccessToken;
    if (!parsed.accessToken || typeof parsed.expiresAt !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveGmailToken(token: GmailAccessToken): void {
  sessionStorage.setItem(GMAIL_TOKEN_STORAGE_KEY, JSON.stringify(token));
}

export function clearGmailToken(): void {
  sessionStorage.removeItem(GMAIL_TOKEN_STORAGE_KEY);
  localStorage.removeItem(GMAIL_TOKEN_STORAGE_KEY);
}

export function isGmailTokenValid(token: GmailAccessToken | null): boolean {
  if (!token) return false;
  return token.expiresAt > Date.now() + 30_000;
}

export function buildGmailSearchQuery(senderEmail: string): string {
  return `from:${senderEmail.trim().toLowerCase()}`;
}

export function resolveGmailSearchQuery(settings: Pick<GmailSyncSettings, 'senderEmail' | 'searchQuery'>): string {
  const customQuery = settings.searchQuery.trim();
  return customQuery || buildGmailSearchQuery(settings.senderEmail);
}

function normalizeForDuplicateCheck(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasGmailTag(tags: string[] | undefined): boolean {
  if (!tags?.length) return false;
  if (tags.includes('gmail') || tags.includes('gmail-sync')) return true;
  return tags.some(tag => tag.startsWith('gmail-msg:'));
}

function merchantTokens(value: string): string[] {
  return normalizeForDuplicateCheck(value)
    .split(' ')
    .filter(Boolean)
    .filter(token => token.length > 1)
    .filter(token => !/^\d+$/.test(token));
}

export function areLikelySameMerchant(a: string, b: string): boolean {
  const normalizedA = normalizeForDuplicateCheck(a);
  const normalizedB = normalizeForDuplicateCheck(b);
  if (!normalizedA || !normalizedB) return false;

  if (normalizedA === normalizedB) return true;
  if (normalizedA.includes(normalizedB) && normalizedB.length >= 8) return true;
  if (normalizedB.includes(normalizedA) && normalizedA.length >= 8) return true;

  const tokensA = merchantTokens(a);
  const tokensB = merchantTokens(b);
  if (tokensA.length === 0 || tokensB.length === 0) return false;

  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  const intersection = [...setA].filter(token => setB.has(token)).length;
  const minSize = Math.min(setA.size, setB.size);

  if (minSize === 0) return false;
  if (intersection / minSize >= 0.8) return true;
  return false;
}

export function isGenericMerchantName(merchant: string): boolean {
  const normalized = normalizeForDuplicateCheck(merchant);
  if (!normalized) return true;
  return GENERIC_MERCHANT_NAMES.has(normalized);
}

function decodeBase64Url(data: string): string {
  const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const decoded = atob(padded);
  const bytes = Uint8Array.from(decoded, char => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function findBodyData(payload: GmailMessagePayload | undefined, mimeType: string): string | null {
  if (!payload) return null;

  if (payload.mimeType === mimeType && payload.body?.data) {
    return payload.body.data;
  }

  if (!payload.parts?.length) {
    return null;
  }

  for (const part of payload.parts) {
    const found = findBodyData(part, mimeType);
    if (found) return found;
  }

  return null;
}

export function extractMessageBody(payload: GmailMessagePayload | undefined): string {
  const plainText = findBodyData(payload, 'text/plain');
  if (plainText) {
    return decodeBase64Url(plainText);
  }

  const htmlText = findBodyData(payload, 'text/html');
  if (htmlText) {
    return stripHtml(decodeBase64Url(htmlText));
  }

  return '';
}

function findBodyPart(payload: GmailMessagePayload | undefined, mimeType: string): GmailMessagePayload | null {
  if (!payload) return null;

  if (payload.mimeType === mimeType) {
    return payload;
  }

  if (!payload.parts?.length) {
    return null;
  }

  for (const part of payload.parts) {
    const found = findBodyPart(part, mimeType);
    if (found) return found;
  }

  return null;
}

async function resolveBodyPartText(
  accessToken: string,
  messageId: string,
  part: GmailMessagePayload | null
): Promise<string> {
  if (!part?.body) return '';

  if (part.body.data) {
    return decodeBase64Url(part.body.data);
  }

  const attachmentId = part.body.attachmentId;
  if (!attachmentId) return '';

  const attachment = await gmailGet<GmailAttachmentResponse>(
    accessToken,
    `messages/${messageId}/attachments/${attachmentId}`
  );

  if (!attachment.data) return '';
  return decodeBase64Url(attachment.data);
}

export async function extractMessageBodyFromMessage(
  accessToken: string,
  messageId: string,
  payload: GmailMessagePayload | undefined
): Promise<string> {
  const plainPart = findBodyPart(payload, 'text/plain');
  const plainText = await resolveBodyPartText(accessToken, messageId, plainPart);
  if (plainText.trim()) {
    return plainText;
  }

  const htmlPart = findBodyPart(payload, 'text/html');
  const htmlText = await resolveBodyPartText(accessToken, messageId, htmlPart);
  if (htmlText.trim()) {
    return stripHtml(htmlText);
  }

  return extractMessageBody(payload);
}

function getHeaderValue(payload: GmailMessagePayload | undefined, headerName: string): string {
  const headers = payload?.headers;
  if (!headers?.length) return '';

  const found = headers.find(header => header.name?.toLowerCase() === headerName.toLowerCase());
  return found?.value?.trim() ?? '';
}

function extractMessageIdTags(tags: string[] | undefined): string[] {
  if (!tags?.length) return [];
  return tags
    .filter(tag => tag.startsWith('gmail-msg:'))
    .map(tag => tag.replace('gmail-msg:', '').trim())
    .filter(Boolean);
}

const DAY_MS = 24 * 60 * 60 * 1000;
const GMAIL_ACCOUNT = 'Payment card (email)';
const MATCHED_STATEMENT_TAG = 'gmail-statement-match';

function isGmailCardAlert(row: Pick<DuplicateScanTransaction, 'account' | 'tags'>): boolean {
  return !row.tags?.includes(MATCHED_STATEMENT_TAG) &&
    (row.account?.trim().toLowerCase() === GMAIL_ACCOUNT.toLowerCase() || hasGmailTag(row.tags));
}

function matchesStatementMerchant(alert: Pick<DuplicateScanTransaction, 'description' | 'details'>, statement: DuplicateScanTransaction): boolean {
  if (isGenericMerchantName(statement.description)) return false;
  if (!isGenericMerchantName(alert.description)) return areLikelySameMerchant(alert.description, statement.description);

  const merchant = normalizeForDuplicateCheck(statement.description);
  const source = normalizeForDuplicateCheck(alert.details ?? '');
  return merchant.length >= 4 && ` ${source} `.includes(` ${merchant} `);
}

function matchedStatementTags(statement: DuplicateScanTransaction, messageId: string): string[] {
  return [...(statement.tags ?? []), MATCHED_STATEMENT_TAG, `gmail-msg:${messageId}`];
}

type TimedAmount = Pick<DuplicateScanTransaction, 'date' | 'amount' | 'currency'>;

function amountWindowKey(transaction: TimedAmount, dayOffset = 0): string {
  const day = Math.floor(transaction.date.getTime() / DAY_MS) + dayOffset;
  return JSON.stringify([toCents(transaction.amount), transaction.currency?.trim().toUpperCase() ?? '', day]);
}

function indexByAmountWindow<T extends TimedAmount>(index: Map<string, T[]>, transaction: T): void {
  const key = amountWindowKey(transaction);
  const bucket = index.get(key) ?? [];
  bucket.push(transaction);
  index.set(key, bucket);
}

function nearbyAmountMatches<T extends TimedAmount>(index: Map<string, T[]>, transaction: TimedAmount): T[] {
  return [-1, 0, 1]
    .flatMap(offset => index.get(amountWindowKey(transaction, offset)) ?? [])
    .filter(candidate => Math.abs(candidate.date.getTime() - transaction.date.getTime()) <= DAY_MS);
}

function planGmailDuplicateCleanup(transactions: DuplicateScanTransaction[]) {
  const toDelete = new Set<number>();
  const links: Array<{ statementId: number; tags: string[] }> = [];
  const byMessageId = new Map<string, DuplicateScanTransaction[]>();
  const candidates = transactions.filter((row): row is DuplicateScanTransaction & { id: number } => row.id !== undefined);
  for (const row of candidates) {
    for (const messageId of new Set(extractMessageIdTags(row.tags))) {
      const key = JSON.stringify([messageId, row.currency?.trim().toUpperCase(), row.account?.trim().toLowerCase()]);
      const group = byMessageId.get(key) ?? [];
      group.push(row);
      byMessageId.set(key, group);
    }
  }

  for (const group of byMessageId.values()) {
    group.sort((a, b) => Number(isGenericMerchantName(a.description)) - Number(isGenericMerchantName(b.description))
      || a.id! - b.id!);
    for (const row of group.slice(1)) toDelete.add(row.id!);
  }

  const statements = new Map<string, typeof candidates>();
  const alerts = new Map<string, typeof candidates>();
  for (const row of candidates) {
    if (toDelete.has(row.id) || !row.currency?.trim() || row.tags?.includes(MATCHED_STATEMENT_TAG)) continue;
    indexByAmountWindow(isGmailCardAlert(row) ? alerts : statements, row);
  }

  // A heuristic match must be unambiguous in both directions.
  for (const group of alerts.values()) {
    for (const alert of group) {
      const matches = nearbyAmountMatches(statements, alert).filter(statement => matchesStatementMerchant(alert, statement));
      if (matches.length !== 1) continue;
      const [statement] = matches;
      if (nearbyAmountMatches(alerts, statement).filter(other => matchesStatementMerchant(other, statement)).length !== 1) continue;
      const messageIds = [...new Set(extractMessageIdTags(alert.tags))];
      if (messageIds.length > 1) continue;
      if (messageIds.length === 1) {
        links.push({ statementId: statement.id, tags: matchedStatementTags(statement, messageIds[0]) });
      }
      toDelete.add(alert.id);
    }
  }

  return { removedIds: [...toDelete].sort((a, b) => a - b), links };
}

export function findLikelyDuplicateTransactionIds(transactions: DuplicateScanTransaction[]): number[] {
  return planGmailDuplicateCleanup(transactions).removedIds;
}

export async function cleanupLikelyGmailDuplicates(): Promise<GmailDuplicateCleanupResult> {
  return db.transaction('rw', db.transactions, async () => {
    const transactions = await db.transactions.toArray();
    const { removedIds, links } = planGmailDuplicateCleanup(transactions);
    for (const { statementId, tags } of links) {
      await db.transactions.update(statementId, { tags, updatedAt: new Date() });
    }
    if (removedIds.length > 0) await db.transactions.bulkDelete(removedIds);
    return { scanned: transactions.length, removed: removedIds.length, removedIds };
  });
}

async function gmailGet<T>(
  accessToken: string,
  path: string,
  params: Record<string, string | number | undefined> = {}
): Promise<T> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    query.set(key, String(value));
  }

  const url = `https://gmail.googleapis.com/gmail/v1/users/me/${path}?${query.toString()}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (response.ok) return response.json() as Promise<T>;
    if (response.status === 401 || response.status === 403) {
      throw new Error('Gmail authorization expired or was revoked. Reconnect the account.');
    }
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt === 2) {
      throw new Error(`Gmail API request failed (${response.status} ${response.statusText})`);
    }
    const retryAfter = Number(response.headers?.get?.('Retry-After') ?? 0);
    const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(retryAfter * 1_000, 5_000)
      : 100 * 2 ** attempt;
    await new Promise(resolve => window.setTimeout(resolve, delayMs));
  }
  throw new Error('Gmail API request failed after retries');
}

export async function loadGoogleIdentityScript(): Promise<void> {
  const googleWindow = window as GoogleWindow;
  if (googleWindow.google?.accounts?.oauth2) {
    return;
  }

  const existing = document.querySelector<HTMLScriptElement>(
    'script[data-spendwise-google-identity="true"]'
  );

  if (existing) {
    await new Promise<void>((resolve, reject) => {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Unable to load Google Identity script')), {
        once: true
      });
    });
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = GOOGLE_IDENTITY_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.dataset.spendwiseGoogleIdentity = 'true';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Unable to load Google Identity script'));
    document.head.appendChild(script);
  });
}

export async function requestGmailAccessToken(clientId: string): Promise<GmailAccessToken> {
  if (!clientId.trim()) {
    throw new Error('Google Client ID mancante');
  }

  await loadGoogleIdentityScript();
  const googleWindow = window as GoogleWindow;
  const oauth2 = googleWindow.google?.accounts?.oauth2;

  if (!oauth2) {
    throw new Error('Google Identity non disponibile');
  }

  return new Promise<GmailAccessToken>((resolve, reject) => {
    const tokenClient = oauth2.initTokenClient({
      client_id: clientId.trim(),
      scope: GMAIL_SCOPE,
      callback: (response: GoogleTokenResponse) => {
        if (response.error || !response.access_token || !response.expires_in) {
          reject(new Error(response.error_description ?? response.error ?? 'Autorizzazione Gmail fallita'));
          return;
        }

        resolve({
          accessToken: response.access_token,
          expiresAt: Date.now() + response.expires_in * 1000
        });
      }
    });

    tokenClient.requestAccessToken({ prompt: 'consent' });
  });
}

export async function syncCardTransactionsFromGmail(options: {
  accessToken: string;
  senderEmail: string;
  searchQuery?: string;
  maxResults?: number;
}): Promise<GmailSyncResult> {
  const query = resolveGmailSearchQuery({
    senderEmail: options.senderEmail,
    searchQuery: options.searchQuery ?? ''
  });
  const maxResults = Math.min(500, Math.max(1, Math.trunc(options.maxResults ?? 25)));

  const messageRefs: GmailMessageRef[] = [];
  const seenMessageIds = new Set<string>();
  const seenPageTokens = new Set<string>();
  let pageToken: string | undefined;
  do {
    const listResponse = await gmailGet<GmailMessageListResponse>(options.accessToken, 'messages', {
      q: query,
      maxResults: maxResults - messageRefs.length,
      pageToken
    });
    for (const message of listResponse.messages ?? []) {
      if (seenMessageIds.has(message.id)) continue;
      seenMessageIds.add(message.id);
      messageRefs.push(message);
      if (messageRefs.length >= maxResults) break;
    }
    const nextPageToken = listResponse.nextPageToken;
    if (nextPageToken && seenPageTokens.has(nextPageToken)) break;
    if (nextPageToken) seenPageTokens.add(nextPageToken);
    pageToken = nextPageToken;
  } while (pageToken && messageRefs.length < maxResults);
  if (!messageRefs.length) {
    return {
      success: true,
      scanned: 0,
      imported: 0,
      updated: 0,
      removed: 0,
      skipped: 0,
      errors: []
    };
  }

  const messageTags = messageRefs.map(ref => `gmail-msg:${ref.id}`);
  const existingSpecific = new Set<string>();
  const indexed = await db.transactions.where('tags').anyOf(messageTags).distinct().toArray();
  for (const row of indexed) {
    if (!isGenericMerchantName(row.description)) {
      for (const id of extractMessageIdTags(row.tags)) existingSpecific.add(id);
    }
  }

  const pending = messageRefs.filter(ref => !existingSpecific.has(ref.id));
  const fetched = new Array<Awaited<ReturnType<typeof fetchAlert>>>(pending.length);

  async function fetchAlert(ref: GmailMessageRef) {
    try {
      const detail = await gmailGet<GmailMessageDetail>(options.accessToken, `messages/${ref.id}`, { format: 'full' });
      if (detail.id !== ref.id) throw new Error('Gmail returned a different message ID');
      const receivedAt = new Date(Number(detail.internalDate));
      const fallbackDate = Number.isFinite(receivedAt.getTime()) ? receivedAt : new Date();
      const subject = getHeaderValue(detail.payload, 'Subject');
      const bodyText = await extractMessageBodyFromMessage(options.accessToken, ref.id, detail.payload);
      const sourceText = [subject, bodyText, detail.snippet].filter(Boolean).join(' | ');
      return { id: ref.id, parsed: parseCardEmailText(sourceText, fallbackDate) };
    } catch (error) {
      return { id: ref.id, error: `Message ${ref.id}: ${error instanceof Error ? error.message : 'Unknown error'}` };
    }
  }

  let next = 0;
  await Promise.all(Array.from({ length: Math.min(5, pending.length) }, async () => {
    while (next < pending.length) {
      const index = next++;
      fetched[index] = await fetchAlert(pending[index]);
    }
  }));

  const errors = fetched.flatMap(entry => entry.error ? [entry.error] : []);
  const alerts = fetched.flatMap(entry => entry.parsed ? [{ id: entry.id, ...entry.parsed }] : []);
  const result: GmailSyncResult = {
    success: errors.length === 0,
    scanned: messageRefs.length,
    imported: 0,
    updated: 0,
    removed: 0,
    skipped: messageRefs.length - alerts.length - errors.length,
    errors
  };
  if (!alerts.length) return result;

  const snapshot = await loadCategorySnapshot();
  return db.transaction('rw', db.transactions, async () => {
    // Recheck the IDs after the network requests, including concurrent imports.
    const rows = await db.transactions.where('tags').anyOf(alerts.map(alert => `gmail-msg:${alert.id}`)).distinct().toArray();
    const byMessageId = new Map<string, Transaction[]>();
    for (const row of rows) {
      for (const id of extractMessageIdTags(row.tags)) {
        const group = byMessageId.get(id) ?? [];
        group.push(row);
        byMessageId.set(id, group);
      }
    }

    const dates = alerts.map(alert => alert.date.getTime());
    const candidates = await db.transactions.where('date').between(
      new Date(Math.min(...dates) - DAY_MS), new Date(Math.max(...dates) + DAY_MS), true, true
    ).toArray();
    const legacyAlerts = new Map<string, Transaction[]>();
    const existingAlerts = new Map<string, Transaction[]>();
    const statements = new Map<string, Transaction[]>();
    for (const row of candidates) {
      if (isGmailCardAlert(row)) {
        indexByAmountWindow(existingAlerts, row);
        if (!extractMessageIdTags(row.tags).length) indexByAmountWindow(legacyAlerts, row);
      } else if (!row.tags?.includes(MATCHED_STATEMENT_TAG) && !isGenericMerchantName(row.description)) {
        indexByAmountWindow(statements, row);
      }
    }

    const statementMatches = new Map<string, Transaction[]>();
    const statementMatchCounts = new Map<number, number>();
    for (const alert of alerts) {
      if (byMessageId.has(alert.id)) continue;
      const matches = nearbyAmountMatches(statements, alert).filter(row =>
        matchesStatementMerchant({ description: alert.merchant, details: alert.details }, row));
      statementMatches.set(alert.id, matches);
      for (const row of matches) {
        statementMatchCounts.set(row.id!, (statementMatchCounts.get(row.id!) ?? 0) + 1);
      }
    }

    const toAdd: Omit<Transaction, 'id' | 'createdAt' | 'updatedAt'>[] = [];
    for (const alert of alerts) {
      const details = alert.details.slice(0, 400);
      const existing = byMessageId.get(alert.id) ?? [];
      if (existing.length) {
        const [row] = existing;
        if (existing.length === 1 && row.id !== undefined && row.account === GMAIL_ACCOUNT
          && row.currency?.trim().toUpperCase() === alert.currency
          && toCents(row.amount) === toCents(alert.amount)
          && isGenericMerchantName(row.description) && !isGenericMerchantName(alert.merchant)
          && extractMessageIdTags(row.tags).every(id => id === alert.id)) {
          const { categoryId } = classifyWithSnapshot(snapshot, alert.merchant, details, alert.amount);
          await db.transactions.update(row.id, {
            description: alert.merchant,
            details,
            categoryId,
            updatedAt: new Date()
          });
          result.updated++;
        }
        result.skipped++;
        continue;
      }

      // Legacy Gmail rows can be linked when they carry the identical source text and timestamp.
      const legacy = nearbyAmountMatches(legacyAlerts, alert).filter(row =>
        row.id !== undefined && row.date.getTime() === alert.date.getTime() &&
        row.details === details && row.description === alert.merchant);
      if (legacy.length === 1) {
        const [row] = legacy;
        await db.transactions.update(row.id!, { tags: [...(row.tags ?? []), `gmail-msg:${alert.id}`], updatedAt: new Date() });
        const bucket = legacyAlerts.get(amountWindowKey(row))!;
        bucket.splice(bucket.indexOf(row), 1);
        result.updated++;
        result.skipped++;
        continue;
      }

      const matches = statementMatches.get(alert.id) ?? [];
      if (matches.length === 1) {
        const [statement] = matches;
        if (statementMatchCounts.get(statement.id!) === 1 &&
          !nearbyAmountMatches(existingAlerts, statement).some(other => matchesStatementMerchant(other, statement))) {
          await db.transactions.update(statement.id!, {
            tags: matchedStatementTags(statement, alert.id),
            updatedAt: new Date()
          });
          result.updated++;
          result.skipped++;
          continue;
        }
      }

      const { categoryId } = classifyWithSnapshot(snapshot, alert.merchant, details, alert.amount);
      toAdd.push({
        date: alert.date,
        description: alert.merchant,
        details,
        amount: alert.amount,
        currency: alert.currency,
        categoryId,
        isRecurring: false,
        tags: ['gmail', 'bank-card', `gmail-msg:${alert.id}`],
        account: GMAIL_ACCOUNT,
        isContabilized: false
      });
    }
    if (toAdd.length) await bulkAddTransactions(toAdd);
    result.imported = toAdd.length;
    return result;
  });
}
