export interface ParsedCardEmailText {
  amount: number;
  merchant: string;
  date: Date;
  currency: string;
  details: string;
}

const DEBIT_PHRASE = /\b(?:spesa|pagamento|acquisto|addebito|hai pagato|payment|purchase|charg(?:e|ed)|debit(?:ed)?)\b/i;
const CREDIT_PHRASE = /\b(?:rimborso|storno|riaccredito|accredito|bonifico ricevuto|refund(?:ed)?|credited)\b/i;

const NUMBER = String.raw`-?(?:\d{1,3}(?:[., ]\d{3})+(?:[.,]\d{2})?|\d+(?:[.,]\d{1,2})?)(?!\d|[.,/]\d)`;
const AMOUNT_PATTERNS = [
  new RegExp(String.raw`(?:€|\beur\b)\s*(${NUMBER})|(?<![\d.,/])(${NUMBER})\s*(?:€|\beur\b)`, 'i'),
  new RegExp(String.raw`(?:${DEBIT_PHRASE.source}|${CREDIT_PHRASE.source})[^\d€-]{0,30}(${NUMBER})`, 'i')
];

const MERCHANT_PATTERNS = [
  /presso\s*:?\s*([a-z0-9à-ÿ&' .\-/*#]{2,100}?)(?=\s*(?:il|in data|alle|ore|con carta|con la carta|su carta|,|$))/i,
  /esercente\s*:?\s*([a-z0-9à-ÿ&' .\-/*#]{2,100}?)(?=\s*(?:il|in data|alle|ore|con carta|con la carta|su carta|,|$))/i,
  /a favore di\s*:?\s*([a-z0-9à-ÿ&' .\-/*#]{2,100}?)(?=\s*(?:il|in data|alle|ore|con carta|con la carta|su carta|,|$))/i,
  /da\s+([a-z0-9à-ÿ&' .\-/*#]{2,100}?)(?=\s*(?:il|in data|alle|ore|con carta|con la carta|su carta|,|$))/i,
  /(?:pagamento|spesa|acquisto)\s+carta\s+([a-z0-9à-ÿ&' .\-/*#]{2,100}?)(?=\s+(?:di|da|il|in data|alle|ore|,|$))/i
];

const GENERIC_MERCHANT_WORDS = new Set([
  'TRANSAZIONE',
  'CARTA',
  'PAGAMENTO',
  'OPERAZIONE',
  'SPESA',
  'ACQUISTO',
  'CARD',
  'EUR',
  'EURO'
]);

function normalizeText(text: string): string {
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractAmount(text: string): { value: number; index: number; length: number } | null {
  for (const pattern of AMOUNT_PATTERNS) {
    const match = pattern.exec(text);
    const raw = match?.[1] ?? match?.[2];
    if (!match || !raw) continue;

    const compact = raw.replace(/\s/g, '');
    const decimalIndex = compact.search(/[.,]\d{1,2}$/);
    const whole = (decimalIndex < 0 ? compact : compact.slice(0, decimalIndex)).replace(/[.,]/g, '');
    const decimals = decimalIndex < 0 ? '' : compact.slice(decimalIndex + 1);
    const value = Number(decimals ? `${whole}.${decimals}` : whole);
    if (Number.isFinite(value)) return { value, index: match.index + match[0].indexOf(raw), length: raw.length };
  }

  return null;
}

function extractMerchant(text: string): string {
  for (const pattern of MERCHANT_PATTERNS) {
    const match = text.match(pattern);
    if (!match?.[1]) continue;

    const cleaned = sanitizeMerchantCandidate(match[1]);
    if (cleaned) return cleaned;
  }

  return 'Card transaction';
}

function sanitizeMerchantCandidate(candidate: string): string | null {
  let normalized = candidate
    .replace(/^[\s:;,-]+/, '')
    .replace(/[\s:;,.-]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) return null;

  normalized = normalized.replace(/^l['’]\s*/i, '');
  normalized = normalized.replace(/^(?:esercente|merchant)\s*:?\s*/i, '');

  const upper = normalized.toUpperCase();
  const words = upper.split(' ').filter(Boolean);
  if (words.length === 0) return null;

  const hasMeaningfulWord = words.some(word => !GENERIC_MERCHANT_WORDS.has(word));
  if (!hasMeaningfulWord) return null;

  return upper;
}

function extractDate(text: string, fallbackDate: Date): Date {
  const dateMatch = text.match(
    /(?<![\d.,/])(\d{1,2})([/.])(\d{1,2})(?:\2(\d{2}|\d{4}))?(?!\d|[.,/]\d)(?:\s*(?:alle(?:\s+ore)?|ore)?\s*(\d{1,2}):(\d{2}))?/i
  );

  if (!dateMatch) return fallbackDate;

  const day = Number.parseInt(dateMatch[1], 10);
  const month = Number.parseInt(dateMatch[3], 10);
  const yearPart = dateMatch[4];
  let year = yearPart
    ? (Number.parseInt(yearPart, 10) < 100
      ? 2000 + Number.parseInt(yearPart, 10)
      : Number.parseInt(yearPart, 10))
    : fallbackDate.getFullYear();
  const hours = Number.parseInt(dateMatch[5] ?? '0', 10);
  const minutes = Number.parseInt(dateMatch[6] ?? '0', 10);

  let parsed = new Date(year, month - 1, day, hours, minutes, 0, 0);
  if (!yearPart && parsed.getTime() > fallbackDate.getTime() + 24 * 60 * 60 * 1000) {
    year -= 1;
    parsed = new Date(year, month - 1, day, hours, minutes, 0, 0);
  }
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day ||
    parsed.getHours() !== hours ||
    parsed.getMinutes() !== minutes
  ) {
    return fallbackDate;
  }
  return parsed;
}

function isIncomeNotification(text: string, amountIndex: number): boolean {
  const opening = text.slice(0, amountIndex);
  const nearby = opening.slice(-100);
  const direction = [...nearby.matchAll(new RegExp(
    `(${CREDIT_PHRASE.source})|${DEBIT_PHRASE.source}`, 'gi'
  ))].at(-1);
  if (direction) return Boolean(direction[1]);

  const header = opening.slice(0, 100);
  if (DEBIT_PHRASE.test(header)) return false;
  return CREDIT_PHRASE.test(header);
}

export function parseCardEmailText(text: string, fallbackDate: Date): ParsedCardEmailText | null {
  const normalizedText = normalizeText(text);
  const amount = extractAmount(normalizedText);

  if (!amount || amount.value === 0) return null;

  const signedAmount = isIncomeNotification(normalizedText, amount.index)
    ? Math.abs(amount.value)
    : -Math.abs(amount.value);

  return {
    amount: signedAmount,
    merchant: extractMerchant(normalizedText),
    date: extractDate(
      normalizedText.slice(0, amount.index) + ' ' + normalizedText.slice(amount.index + amount.length),
      fallbackDate
    ),
    currency: 'EUR',
    details: normalizedText
  };
}
