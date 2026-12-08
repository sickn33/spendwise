import { db, bulkAddTransactions, updateTransaction } from '../db/database';
import { classifyWithSnapshot, loadCategorySnapshot } from './classifier';
import { areLikelySameMerchant, isGenericMerchantName } from './gmailSync';
import type { Transaction } from '../types';
import { toCents } from '../utils/money';
import { format, parseISO } from 'date-fns';

interface ImportResult {
    success: boolean;
    imported: number;
    skipped: number;
    updated: number;
    errors: string[];
}

export interface ImportPreviewItem {
    date: Date;
    description: string;
    details: string;
    amount: number;
    currency: string;
    account: string;
    categoryId: number;
    status: 'new' | 'duplicate' | 'modified';
    existingId?: number;
}

export interface ImportPreviewResult {
    success: boolean;
    items: ImportPreviewItem[];
    newCount: number;
    duplicateCount: number;
    modifiedCount: number;
    errors: string[];
}

type Cell = string | number | boolean | Date | null;
type ImportRow = Omit<Transaction, 'id' | 'createdAt' | 'updatedAt' | 'tags' | 'isRecurring'>;

interface ParsedImport {
    rows: ImportRow[];
    errors: string[];
}

const DAY_MS = 86_400_000;
const parsedFiles = new WeakMap<File, Promise<ParsedImport>>();
const columns = {
    date: ['date', 'data'],
    description: ['description', 'operazione'],
    details: ['details', 'dettagli', 'notes'],
    account: ['account', 'conto o carta'],
    booked: ['contabilizzazione'],
    category: ['category', 'categoria'],
    currency: ['currency', 'valuta'],
    amount: ['amount', 'importo'],
};

function normalizeKey(value: string | undefined): string {
    return (value ?? '').trim().toLowerCase();
}

function findHeader(rows: Cell[][]): number {
    return rows.slice(0, 20).findIndex(row => {
        const headers = row.map(cell => normalizeKey(String(cell ?? '')));
        return [columns.date, columns.description, columns.amount]
            .every(aliases => aliases.some(alias => headers.includes(alias)));
    });
}

function parseCSVRows(text: string, separator: string): Cell[][] {
    const rows: Cell[][] = [];
    let row: Cell[] = [];
    let cell = '';
    let quoted = false;

    for (let index = 0; index < text.length; index++) {
        const char = text[index];
        if (char === '"' && (quoted || cell.length === 0)) {
            if (quoted && text[index + 1] === '"') {
                cell += '"';
                index++;
            } else {
                quoted = !quoted;
            }
        } else if (!quoted && (char === separator || char === '\n' || char === '\r')) {
            row.push(cell);
            cell = '';
            if (char !== separator) {
                rows.push(row);
                row = [];
                if (char === '\r' && text[index + 1] === '\n') index++;
            }
        } else {
            cell += char;
        }
    }

    if (quoted) throw new Error('Unclosed quoted CSV field');
    if (row.length || cell) rows.push([...row, cell]);
    return rows;
}

export async function parseCSVFile(file: File): Promise<Cell[][]> {
    const source = await (typeof file.text === 'function' ? file.text() : new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(file);
    }));
    const text = source.replace(/^\uFEFF/, '');
    // The exported CSV uses commas. Also accept semicolon-delimited bank CSVs.
    const candidates = [',', ';'];
    let parseError: unknown;
    for (const separator of candidates) {
        try {
            const rows = parseCSVRows(text, separator);
            if (findHeader(rows) >= 0) return rows;
        } catch (error) {
            parseError = error;
        }
    }
    throw parseError ?? new Error('Could not find header row in CSV file');
}

async function readRows(file: File): Promise<Cell[][]> {
    if (/\.csv$/i.test(file.name)) return parseCSVFile(file);
    const { readSheet } = await import('read-excel-file/browser');
    const rows = await readSheet(file);
    return rows.map(row => row.map(cell => (
        typeof cell === 'string' || typeof cell === 'number' || typeof cell === 'boolean' || cell instanceof Date
            ? cell : null
    )));
}

function parseAmount(cell: Cell, italianAmountColumn: boolean): number | null {
    if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null;
    if (typeof cell !== 'string') return null;

    const value = cell.replace(/[€\s]/g, '');
    if (!/^[+-]?\d+(?:[.,]\d+)*$/.test(value)) return null;
    const comma = value.lastIndexOf(',');
    const dot = value.lastIndexOf('.');
    const separatorIndex = Math.max(comma, dot);
    const repeatedSeparator = separatorIndex >= 0 && value.indexOf(value[separatorIndex]) !== separatorIndex;
    const groupedInteger = ((comma < 0 || dot < 0) && repeatedSeparator)
        || (italianAmountColumn && comma < 0 && /^[+-]?\d{1,3}\.\d{3}$/.test(value));
    if (groupedInteger && !/^[+-]?\d{1,3}(?:[.,]\d{3})+$/.test(value)) return null;
    const decimalIndex = groupedInteger ? -1 : separatorIndex;
    const whole = (decimalIndex < 0 ? value : value.slice(0, decimalIndex)).replace(/[.,]/g, '');
    const amount = Number(decimalIndex < 0 ? whole : `${whole}.${value.slice(decimalIndex + 1)}`);
    return Number.isFinite(amount) ? amount : null;
}

function parseDate(cell: Cell, dayFirst: boolean): Date {
    if (cell instanceof Date) return cell;
    if (typeof cell === 'number') return new Date((cell - 25569) * DAY_MS);
    if (typeof cell !== 'string') return new Date(NaN);

    const date = cell.trim();
    const localDate = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(date);
    if (localDate) {
        const [, first, second, year] = localDate;
        const [day, month] = dayFirst ? [first, second] : [second, first];
        return parseISO(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`);
    }
    return /^\d{4}-\d{2}-\d{2}/.test(date) ? parseISO(date) : new Date(date);
}

async function parseImport(file: File): Promise<ParsedImport> {
    const data = await readRows(file);
    const header = findHeader(data);
    if (header < 0) throw new Error('Could not find header row in Excel file');

    const positions = new Map(data[header].map((cell, index) => [normalizeKey(String(cell ?? '')), index]));
    const indexes = Object.fromEntries(Object.entries(columns).map(([field, aliases]) => [
        field, aliases.map(alias => positions.get(alias)).find(index => index !== undefined),
    ])) as Record<keyof typeof columns, number | undefined>;

    const snapshot = await loadCategorySnapshot();
    const rows: ImportRow[] = [];
    const errors: string[] = [];
    const italianAmountColumn = positions.has('importo') && !positions.has('amount');
    for (const row of data.slice(header + 1)) {
        const get = (field: keyof typeof columns): Cell => row[indexes[field] ?? -1] ?? null;
        const description = String(get('description') ?? '').trim();
        const dateCell = get('date');
        const amount = parseAmount(get('amount'), italianAmountColumn);
        if (dateCell === null || dateCell === '' || !description || !amount) continue;

        const date = parseDate(dateCell, positions.has('data') && !positions.has('date'));
        if (!Number.isFinite(date.getTime())) {
            errors.push(`Could not parse date for transaction: ${description}`);
            continue;
        }

        const details = String(get('details') ?? '');
        const category = String(get('category') ?? '').trim();
        const categoryNumber = /^\d+$/.test(category) ? Number(category) : undefined;
        const categoryId = categoryNumber !== undefined && snapshot.categoryIds.has(categoryNumber)
            ? categoryNumber : classifyWithSnapshot(snapshot, description, details, amount, category).categoryId;

        rows.push({
            date, description, details, amount, categoryId,
            currency: String(get('currency') || 'EUR').trim().toUpperCase() || 'EUR',
            account: String(get('account') ?? '').trim(),
            isContabilized: String(get('booked') ?? '').trim().toUpperCase() === 'SI',
        });
    }
    return { rows, errors };
}

function getParsedImport(file: File): Promise<ParsedImport> {
    const cached = parsedFiles.get(file);
    if (cached) return cached;

    const parsed = parseImport(file).catch(error => {
        parsedFiles.delete(file);
        throw error;
    });
    parsedFiles.set(file, parsed);
    return parsed;
}

function identity(row: ImportRow | Transaction): string[] {
    return [normalizeKey(row.currency), normalizeKey(row.account)];
}

async function planImport(parsed: ParsedImport) {
    const errors = [...parsed.errors];
    const entries: Array<{ row: ImportRow; status: ImportPreviewItem['status']; existingId?: number }> = [];
    let ambiguous = false;
    if (!parsed.rows.length) return { entries, errors, ambiguous };

    let min = Infinity;
    let max = -Infinity;
    for (const { date } of parsed.rows) {
        min = Math.min(min, date.getTime());
        max = Math.max(max, date.getTime());
    }

    const existing = await db.transactions.where('date')
        .between(new Date(min - 2 * DAY_MS), new Date(max + 2 * DAY_MS), true, true).toArray();
    const partialIndex = new Map<string, Transaction[]>();
    const utcMidnightIndex = new Map<string, Transaction[]>();
    const amountIndex = new Map<string, Transaction[]>();

    function partialKey(row: ImportRow | Transaction, day = format(row.date, 'yyyy-MM-dd')): string {
        return JSON.stringify([day, ...identity(row),
            normalizeKey(row.description), normalizeKey(row.details)]);
    }

    function amountKey(row: ImportRow | Transaction, dayOffset = 0): string {
        return JSON.stringify([...identity(row), toCents(row.amount), Math.floor(row.date.getTime() / DAY_MS) + dayOffset]);
    }

    for (const row of existing) {
        const partial = partialKey(row);
        const partialMatches = partialIndex.get(partial) ?? [];
        partialMatches.push(row);
        partialIndex.set(partial, partialMatches);

        if (!isGenericMerchantName(row.description)) {
            const key = amountKey(row);
            const bucket = amountIndex.get(key) ?? [];
            bucket.push(row);
            amountIndex.set(key, bucket);
        } else if (row.date.getTime() % DAY_MS === 0) {
            const utcKey = partialKey(row, row.date.toISOString().slice(0, 10));
            const bucket = utcMidnightIndex.get(utcKey) ?? [];
            bucket.push(row);
            utcMidnightIndex.set(utcKey, bucket);
        }
    }

    const seen = new Set<string>();
    const stagedUpdates = new Set<number>();
    for (const row of parsed.rows) {
        const partial = partialKey(row);
        const amount = toCents(row.amount);
        const exact = JSON.stringify([partial, amount]);
        const matches = partialIndex.get(partial) ?? [];
        const generic = isGenericMerchantName(row.description);
        const legacyMatches = generic ? [...(utcMidnightIndex.get(partial) ?? [])] : [];
        if (generic && row.date.getTime() % DAY_MS === 0) {
            const utcKey = partialKey(row, row.date.toISOString().slice(0, 10));
            if (utcKey !== partial) legacyMatches.push(...(partialIndex.get(utcKey) ?? []));
        }
        let status: ImportPreviewItem['status'] = 'duplicate';
        let existingId: number | undefined;

        if (!seen.has(exact) && !matches.some(match => toCents(match.amount) === amount)
            && !legacyMatches.some(match => toCents(match.amount) === amount &&
                Math.abs(match.date.getTime() - row.date.getTime()) <= DAY_MS)) {
            const [match] = matches;
            if (matches.length > 1 || (match?.id !== undefined && stagedUpdates.has(match.id))) {
                errors.push(`Ambiguous modified transaction match: ${row.description} on ${format(row.date, 'yyyy-MM-dd')}`);
                ambiguous = true;
            } else if (match?.id !== undefined) {
                status = 'modified';
                existingId = match.id;
                stagedUpdates.add(match.id);
            } else if (generic || ![-2, -1, 0, 1, 2].some(offset =>
                amountIndex.get(amountKey(row, offset))?.some(candidate =>
                    Math.abs(candidate.date.getTime() - row.date.getTime()) <= 1.5 * DAY_MS &&
                    areLikelySameMerchant(row.description, candidate.description)
                )
            )) {
                status = 'new';
            }
        }
        seen.add(exact);
        entries.push({ row, status, existingId });
    }
    return { entries, errors, ambiguous };
}

export async function previewCardExcel(file: File): Promise<ImportPreviewResult> {
    try {
        const { entries, errors, ambiguous } = await planImport(await getParsedImport(file));
        const items = entries.map(({ row, status, existingId }) => ({
            date: new Date(row.date), description: row.description, details: row.details, amount: row.amount,
            currency: row.currency, account: row.account, categoryId: row.categoryId, status, existingId,
        }));
        return {
            success: !ambiguous, items, errors,
            newCount: items.filter(item => item.status === 'new').length,
            duplicateCount: items.filter(item => item.status === 'duplicate').length,
            modifiedCount: items.filter(item => item.status === 'modified').length,
        };
    } catch (error) {
        return {
            success: false, items: [], newCount: 0, duplicateCount: 0, modifiedCount: 0,
            errors: [`Preview error: ${error instanceof Error ? error.message : 'Unknown error'}`],
        };
    }
}

export async function importCardExcel(file: File, updateExisting = false): Promise<ImportResult> {
    const result: ImportResult = { success: false, imported: 0, skipped: 0, updated: 0, errors: [] };
    try {
        const parsed = await getParsedImport(file);
        return await db.transaction('rw', [db.transactions, db.categories], async () => {
            // Validate against the current ledger while reusing the decoded and classified rows.
            const { entries, errors, ambiguous } = await planImport(parsed);
            result.errors = errors;
            if (ambiguous) return result;

            const liveCategories = await db.categories.toArray();
            const liveIds = new Set(liveCategories.map(category => category.id));
            let snapshot: Awaited<ReturnType<typeof loadCategorySnapshot>> | undefined;
            const additions: Array<Omit<Transaction, 'id' | 'createdAt' | 'updatedAt'>> = [];
            const updates: Array<{ id: number; row: ImportRow }> = [];
            for (const { row: cachedRow, status, existingId } of entries) {
                if (status !== 'new' && !(status === 'modified' && updateExisting && existingId !== undefined)) continue;
                let row = cachedRow;
                if (!liveIds.has(row.categoryId)) {
                    snapshot ??= await loadCategorySnapshot();
                    const income = row.amount > 0;
                    const classifiedId = classifyWithSnapshot(snapshot, row.description, row.details, row.amount).categoryId;
                    const defaultId = income ? snapshot.incomeId : snapshot.expenseId;
                    const categoryId = liveIds.has(classifiedId) ? classifiedId
                        : liveIds.has(defaultId) ? defaultId
                            : (liveCategories.find(category => category.isIncome === income) ?? liveCategories[0])?.id;
                    if (categoryId === undefined) throw new Error('No categories available for import');
                    row = { ...row, categoryId };
                }
                if (status === 'new') additions.push({ ...row, isRecurring: false, tags: [] });
                else if (existingId !== undefined) {
                    updates.push({ id: existingId, row });
                }
            }

            for (const { id, row } of updates) await updateTransaction(id, row);
            if (additions.length > 0) await bulkAddTransactions(additions);
            return {
                ...result, success: true, imported: additions.length, updated: updates.length,
                skipped: entries.length - additions.length - updates.length,
            };
        });
    } catch (error) {
        result.errors.push(`Import error: ${error instanceof Error ? error.message : 'Unknown error'}`);
        return result;
    }
}

export function sanitizeSpreadsheetCell(value: string): string {
    return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function downloadBlob(blob: Blob, filename: string): void {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    URL.revokeObjectURL(link.href);
}

const exportHeaders = ['Date', 'Description', 'Details', 'Amount', 'Currency', 'Category', 'Account'];

function exportRow(transaction: Transaction): Array<string | number> {
    return [
        transaction.date.toLocaleDateString('en-US'),
        sanitizeSpreadsheetCell(transaction.description),
        sanitizeSpreadsheetCell(transaction.details ?? ''),
        transaction.amount,
        sanitizeSpreadsheetCell(transaction.currency),
        transaction.categoryId,
        sanitizeSpreadsheetCell(transaction.account ?? ''),
    ];
}

export async function exportToExcel(transactions: Transaction[], filename = 'spendwise_export.xlsx'): Promise<void> {
    const { default: writeXlsxFile } = await import('write-excel-file/browser');
    const file = writeXlsxFile([exportHeaders, ...transactions.map(exportRow)], { sheet: 'Transactions' });
    downloadBlob(await file.toBlob(), filename);
}

export function exportToCSV(transactions: Transaction[], filename = 'spendwise_export.csv'): void {
    const csv = [exportHeaders, ...transactions.map(exportRow)].map(row => row.map(value => {
        const text = String(value);
        return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    }).join(',')).join('\r\n');
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), filename);
}
