// Auto-classification service for SpendWise
import Dexie from 'dexie';
import { db, getCategories } from '../db/database';


interface ClassificationResult {
    categoryId: number;
    confidence: number;
    method: 'keyword' | 'merchant' | 'bank-card' | 'default';
}

// Store merchant -> category mappings for learning
const merchantCache = new Map<string, number>();

// Normalize text for matching
function normalizeText(text: string): string {
    return text
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '') // Remove accents
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

// Extract merchant name from description
function extractMerchant(description: string): string {
    // Remove common suffixes like dates, card numbers, etc.
    const normalized = normalizeText(description);
    // Take first few words as merchant identifier
    return normalized.split(' ').slice(0, 3).join(' ');
}

interface CategorySnapshot {
    named: ReadonlyMap<string, number>;
    categoryIds: ReadonlySet<number>;
    keywords: ReadonlyArray<{ keyword: string; categoryId: number }>;
    incomeId: number;
    expenseId: number;
}

let historyLoad: Promise<void> | undefined;

export function invalidateClassifierCache(): void {
    merchantCache.clear();
    historyLoad = undefined;
}

export function clearMerchantCache(): void {
    invalidateClassifierCache();
}

Dexie.on('storagemutated', parts => {
    const prefix = `idb://${db.name}`;
    if (parts[`${prefix}/categories/`] || parts[`${prefix}/transactions/:dels`]) {
        invalidateClassifierCache();
    }
});

export async function initializeClassifier(): Promise<void> {
    invalidateClassifierCache();
}

// Called by app startup and after restoring a backup. History is loaded on demand.
export async function buildMerchantCacheFromHistory(): Promise<void> {
    await initializeClassifier();
}

function loadRecentMerchantHistory(): Promise<void> {
    if (historyLoad) return historyLoad;

    const pending = db.transactions.orderBy('date').reverse().limit(1000).toArray()
        .then(transactions => {
            if (historyLoad !== pending) return;
            for (const transaction of transactions) {
                const merchant = extractMerchant(transaction.description);
                if (merchant && !merchantCache.has(merchant)) {
                    merchantCache.set(merchant, transaction.categoryId);
                }
            }
        }).catch(error => {
            if (historyLoad === pending) historyLoad = undefined;
            throw error;
        });
    historyLoad = pending;
    return pending;
}

export async function loadCategorySnapshot(): Promise<CategorySnapshot> {
    const categories = await getCategories();
    const named = new Map<string, number>();
    const keywords: Array<{ keyword: string; categoryId: number }> = [];
    for (const category of categories) {
        if (category.id === undefined) continue;
        named.set(category.name.trim().toLowerCase(), category.id);
        for (const rawKeyword of category.keywords) {
            const keyword = normalizeText(rawKeyword);
            if (keyword) keywords.push({ keyword, categoryId: category.id });
        }
    }

    return {
        named,
        categoryIds: new Set(named.values()),
        keywords: keywords.sort((a, b) => b.keyword.length - a.keyword.length),
        incomeId: named.get('incoming transfers') ?? categories.find(c => c.isDefault && c.isIncome)?.id ?? 1,
        expenseId: named.get('other expenses') ?? categories.find(c => c.isDefault && !c.isIncome)?.id ?? 1
    };
}

export function classifyWithSnapshot(
    snapshot: CategorySnapshot,
    description: string,
    details: string,
    amount: number,
    cardCategory?: string
): ClassificationResult {
    const directId = snapshot.named.get(cardCategory?.trim().toLowerCase() ?? '');
    if (directId !== undefined) {
        return { categoryId: directId, confidence: 1, method: 'bank-card' };
    }

    const searchText = normalizeText(`${description} ${details}`);
    const match = snapshot.keywords.find(({ keyword }) => searchText.includes(keyword));
    if (match) {
        return {
            categoryId: match.categoryId,
            confidence: Math.min(0.8, 10 * match.keyword.length / searchText.length),
            method: 'keyword'
        };
    }

    const rememberedId = merchantCache.get(extractMerchant(description));
    if (rememberedId !== undefined) {
        return { categoryId: rememberedId, confidence: 0.9, method: 'merchant' };
    }

    return { categoryId: amount > 0 ? snapshot.incomeId : snapshot.expenseId, confidence: 0.3, method: 'default' };
}

export async function classifyTransaction(
    description: string,
    details: string,
    amount: number,
    cardCategory?: string
): Promise<ClassificationResult> {
    const [snapshot] = await Promise.all([loadCategorySnapshot(), loadRecentMerchantHistory()]);
    return classifyWithSnapshot(snapshot, description, details, amount, cardCategory);
}

export function learnFromCorrection(description: string, categoryId: number): void {
    const merchant = extractMerchant(description);
    if (merchant) merchantCache.set(merchant, categoryId);
}

// Get classification suggestions for a partial description
export async function getSuggestions(
    partialDescription: string
): Promise<Array<{ description: string; categoryId: number }>> {
    const normalized = normalizeText(partialDescription);
    if (normalized.length < 2) return [];

    const transactions = await db.transactions
        .orderBy('date')
        .reverse()
        .limit(1000)
        .toArray();

    const seen = new Set<string>();
    const suggestions: Array<{ description: string; categoryId: number }> = [];

    for (const t of transactions) {
        const tNormalized = normalizeText(t.description);
        if (tNormalized.includes(normalized) && !seen.has(tNormalized)) {
            seen.add(tNormalized);
            suggestions.push({
                description: t.description,
                categoryId: t.categoryId
            });
            if (suggestions.length >= 5) break;
        }
    }

    return suggestions;
}
