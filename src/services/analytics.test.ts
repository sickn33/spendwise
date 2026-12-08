// Test suite for analytics service
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { getLedgerVersion, getOrLoad, invalidateQueryCache } from './queryCache';

// Mock the database module
vi.mock('../db/database', () => ({
  getCategories: vi.fn().mockResolvedValue([]),
  getTransactions: vi.fn().mockResolvedValue([])
}));

import {
  getMonthlyStats,
  getSpendingTrend,
  getCategoryBreakdown,
  getTopExpenses,
  getDailyAverageSpending,
  getDashboardBundle,
  getReportsBundle,
  getCategorySpendMap,
  generateReportData
} from './analytics';
import { getCategories, getTransactions } from '../db/database';

describe('Analytics Service', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 0, 15, 12));
    invalidateQueryCache();
    vi.mocked(getCategories).mockResolvedValue([]);
    vi.mocked(getTransactions).mockResolvedValue([]);
  });

  afterEach(() => vi.useRealTimers());

  describe('getMonthlyStats', () => {
    it('should return correct stats for a month with no transactions', async () => {
      vi.mocked(getTransactions).mockResolvedValueOnce([]);

      const result = await getMonthlyStats(new Date(2026, 0, 15)); // January 2026

      expect(result).toEqual({
        month: '2026-01',
        totalIncome: 0,
        totalExpenses: 0,
        categoryBreakdown: {},
        transactionCount: 0
      });
    });

    it('should calculate income and expenses correctly', async () => {
      const mockTransactions = [
        { id: 1, amount: 1000, categoryId: 1, date: new Date(2026, 0, 10) }, // Income
        { id: 2, amount: -50, categoryId: 2, date: new Date(2026, 0, 12) },  // Expense
        { id: 3, amount: -150, categoryId: 2, date: new Date(2026, 0, 15) }, // Expense
        { id: 4, amount: 500, categoryId: 1, date: new Date(2026, 0, 20) },  // Income
      ];

      vi.mocked(getTransactions).mockResolvedValueOnce(mockTransactions);

      const result = await getMonthlyStats(new Date(2026, 0, 15));

      expect(result.totalIncome).toBe(1500);
      expect(result.totalExpenses).toBe(200);
      expect(result.transactionCount).toBe(4);
      expect(result.categoryBreakdown).toEqual({ 2: 200 });
    });

    it('should create correct category breakdown', async () => {
      const mockTransactions = [
        { id: 1, amount: -100, categoryId: 1, date: new Date(2026, 0, 10) },
        { id: 2, amount: -50, categoryId: 2, date: new Date(2026, 0, 12) },
        { id: 3, amount: -150, categoryId: 1, date: new Date(2026, 0, 15) },
      ];

      vi.mocked(getTransactions).mockResolvedValueOnce(mockTransactions);

      const result = await getMonthlyStats(new Date(2026, 0, 15));

      expect(result.categoryBreakdown).toEqual({
        1: 250,
        2: 50
      });
    });

    it('should format month correctly', async () => {
      vi.mocked(getTransactions).mockResolvedValueOnce([]);

      const result = await getMonthlyStats(new Date(2026, 11, 15)); // December 2026

      expect(result.month).toBe('2026-12');
    });
  });

  describe('getSpendingTrend', () => {
    it('rejects invalid month counts', async () => {
      await expect(getSpendingTrend(0)).rejects.toThrow('positive integer');
    });
    it('should return trend for specified number of months', async () => {
      vi.mocked(getTransactions).mockResolvedValue([]);

      const result = await getSpendingTrend(3);

      // Should have 3 data points
      expect(result.length).toBe(3);
      expect(result.every(r => r.value === 0)).toBe(true);
    });

    it('should return 6 months by default', async () => {
      vi.mocked(getTransactions).mockResolvedValue([]);

      const result = await getSpendingTrend();

      expect(result.length).toBe(6);
    });
  });

  describe('getCategoryBreakdown', () => {
    it('should filter only expenses when onlyExpenses is true', async () => {
      const mockTransactions = [
        { id: 1, amount: 1000, categoryId: 1, date: new Date() }, // Income - should be ignored
        { id: 2, amount: -100, categoryId: 2, date: new Date() }, // Expense
      ];

      const mockCategories = [
        { id: 1, name: 'Salary', icon: '💰', color: '#4CAF50', keywords: [], isDefault: true, isIncome: true },
        { id: 2, name: 'Food', icon: '🍕', color: '#FF5722', keywords: [], isDefault: true, isIncome: false },
      ];

      vi.mocked(getTransactions).mockResolvedValueOnce(mockTransactions);
      vi.mocked(getCategories).mockResolvedValueOnce(mockCategories);

      const result = await getCategoryBreakdown(new Date(2026, 0, 1), new Date(2026, 0, 31), true);

      expect(result.length).toBe(1);
      expect(result[0].label).toBe('Food');
      expect(result[0].value).toBe(100);
    });

    it('should sort by value descending', async () => {
      const mockTransactions = [
        { id: 1, amount: -50, categoryId: 1, date: new Date() },
        { id: 2, amount: -200, categoryId: 2, date: new Date() },
        { id: 3, amount: -100, categoryId: 3, date: new Date() },
      ];

      const mockCategories = [
        { id: 1, name: 'Cat1', icon: '1️⃣', color: '#111', keywords: [], isDefault: true, isIncome: false },
        { id: 2, name: 'Cat2', icon: '2️⃣', color: '#222', keywords: [], isDefault: true, isIncome: false },
        { id: 3, name: 'Cat3', icon: '3️⃣', color: '#333', keywords: [], isDefault: true, isIncome: false },
      ];

      vi.mocked(getTransactions).mockResolvedValueOnce(mockTransactions);
      vi.mocked(getCategories).mockResolvedValueOnce(mockCategories);

      const result = await getCategoryBreakdown(new Date(2026, 0, 1), new Date(2026, 0, 31));

      expect(result[0].value).toBe(200);
      expect(result[1].value).toBe(100);
      expect(result[2].value).toBe(50);
    });
  });

  describe('getTopExpenses', () => {
    it('should return only expenses (negative amounts)', async () => {
      const mockTransactions = [
        { id: 1, amount: 1000, categoryId: 1, date: new Date() },  // Income
        { id: 2, amount: -500, categoryId: 2, date: new Date() },  // Expense
        { id: 3, amount: -100, categoryId: 2, date: new Date() },  // Expense
      ];

      vi.mocked(getTransactions).mockResolvedValueOnce(mockTransactions);

      const result = await getTopExpenses(new Date(2026, 0, 1), new Date(2026, 0, 31));

      expect(result.length).toBe(2);
      expect(result.every(t => t.amount < 0)).toBe(true);
    });

    it('should sort by amount ascending (biggest expenses first)', async () => {
      const mockTransactions = [
        { id: 1, amount: -100, categoryId: 1, date: new Date() },
        { id: 2, amount: -500, categoryId: 2, date: new Date() },
        { id: 3, amount: -250, categoryId: 3, date: new Date() },
      ];

      vi.mocked(getTransactions).mockResolvedValueOnce(mockTransactions);

      const result = await getTopExpenses(new Date(2026, 0, 1), new Date(2026, 0, 31));

      expect(result[0].amount).toBe(-500);
      expect(result[1].amount).toBe(-250);
      expect(result[2].amount).toBe(-100);
    });

    it('should limit results to specified count', async () => {
      const mockTransactions = Array.from({ length: 20 }, (_, i) => ({
        id: i + 1,
        amount: -(i + 1) * 10,
        categoryId: 1,
        date: new Date()
      }));

      vi.mocked(getTransactions).mockResolvedValueOnce(mockTransactions);

      const result = await getTopExpenses(new Date(2026, 0, 1), new Date(2026, 0, 31), 5);

      expect(result.length).toBe(5);
    });
  });

  describe('getDailyAverageSpending', () => {
    it('rejects invalid day counts', async () => {
      await expect(getDailyAverageSpending(0)).rejects.toThrow('positive integer');
    });
    it('should calculate daily average correctly', async () => {
      const mockTransactions = [
        { id: 1, amount: -300, categoryId: 1, date: new Date() },
        { id: 2, amount: -200, categoryId: 2, date: new Date() },
        { id: 3, amount: 1000, categoryId: 3, date: new Date() }, // Income - ignored
      ];

      vi.mocked(getTransactions).mockResolvedValueOnce(mockTransactions);

      const result = await getDailyAverageSpending(30);

      // Total expenses: 500, divided by 30 days = 16.67
      expect(result).toBeCloseTo(16.67, 1);
    });

    it('should return 0 when no expenses', async () => {
      vi.mocked(getTransactions).mockResolvedValueOnce([]);

      const result = await getDailyAverageSpending(30);

      expect(result).toBe(0);
    });
  });

  describe('generateReportData', () => {
    it('keeps income out of expense category percentages', async () => {
      vi.mocked(getTransactions).mockResolvedValueOnce([
        { id: 1, amount: 1000, categoryId: 1, date: new Date() },
        { id: 2, amount: -100, categoryId: 2, date: new Date() },
      ]);
      vi.mocked(getCategories).mockResolvedValueOnce([
        { id: 1, name: 'Income', icon: 'I', color: '#0a0', keywords: [], isDefault: true, isIncome: true },
        { id: 2, name: 'Food', icon: 'F', color: '#a00', keywords: [], isDefault: true, isIncome: false },
      ]);
      vi.mocked(getTransactions).mockResolvedValue([]);

      const report = await generateReportData(new Date(2026, 0, 1), new Date(2026, 0, 31));

      expect(report.totalIncome).toBe(1000);
      expect(report.totalExpenses).toBe(100);
      expect(report.categoryBreakdown).toHaveLength(1);
      expect(report.categoryBreakdown[0]).toMatchObject({ amount: 100, percentage: 100, transactionCount: 1 });
    });
  });
  it('deduplicates overlapping dashboard reads and computes trends and amounts in cents', async () => {
    vi.mocked(getTransactions).mockResolvedValue([
      { id: 1, amount: -0.1, categoryId: 2, date: new Date(2026, 0, 10) },
      { id: 2, amount: -0.2, categoryId: 2, date: new Date(2026, 0, 10) },
      { id: 3, amount: 0.4, categoryId: 1, date: new Date(2026, 0, 10) },
      { id: 4, amount: -0.5, categoryId: 2, date: new Date(2025, 11, 12) }
    ]);
    const [dashboard, matching] = await Promise.all([getDashboardBundle(2026, 1), getDashboardBundle(2026, 1)]);
    expect(dashboard).toBe(matching);
    expect(getTransactions).toHaveBeenCalledTimes(1);
    expect(dashboard.summary).toMatchObject({ totalIncome: 0.4, totalExpenses: 0.3, categoryBreakdown: { 2: 0.3 } });
    expect(dashboard.previousStats.totalExpenses).toBe(0.5);
    expect(dashboard.dailyTrend).toEqual([{ date: '2026-01-10', value: 0.3 }]);
    expect(dashboard.monthlyTrend.slice(-2)).toEqual([
      { date: '2025-12', value: 0.5 }, { date: '2026-01', value: 0.3 }
    ]);
  });

  it('merges overlapping report history and selected ranges without double-counting', async () => {
    vi.mocked(getTransactions).mockResolvedValue([
      { id: 1, amount: -0.1, categoryId: 2, date: new Date(2026, 0, 10) },
      { id: 2, amount: -0.2, categoryId: 2, date: new Date(2026, 0, 11) },
      { id: 3, amount: 0.4, categoryId: 1, date: new Date(2026, 0, 11) },
      { id: 4, amount: -0.5, categoryId: 2, date: new Date(2025, 11, 12) }
    ]);
    const start = new Date(2026, 0, 1);
    const end = new Date(2026, 0, 31);
    const report = await getReportsBundle(start, end);
    expect(getTransactions).toHaveBeenCalledTimes(1);
    expect(report.netChange).toBe(0.1);
    expect(report.categoryBreakdown[0]).toMatchObject({ amount: 0.3, percentage: 100, transactionCount: 2 });
    expect(report.dailyTrend.map(day => day.value)).toEqual([0.1, 0.2]);
    expect(report.monthlyTrend.slice(-2).map(month => month.value)).toEqual([0.5, 0.3]);
    expect(await getCategorySpendMap(start, end)).toEqual(new Map([[2, 0.3]]));
  });

});


describe('query cache and indexed transaction reads', () => {
  afterEach(() => invalidateQueryCache());

  it('does not repopulate invalidated entries from in-flight requests and retries failures', async () => {
    let finish!: (value: string) => void;
    const stale = getOrLoad('stale:query', () => new Promise(resolve => { finish = resolve; }));
    await Promise.resolve();
    invalidateQueryCache('stale:');
    const fresh = await getOrLoad('stale:query', async () => 'fresh');
    finish('stale');
    expect(await stale).toBe('stale');
    expect(await getOrLoad('stale:query', async () => 'unexpected')).toBe(fresh);
    await expect(getOrLoad('failure', async () => { throw new Error('failed'); })).rejects.toThrow('failed');
    expect(await getOrLoad('failure', async () => 'retry')).toBe('retry');
  });

  it('evicts the oldest completed queries when the cache fills', async () => {
    const loader = vi.fn(async () => 1);
    await getOrLoad('old', loader);
    for (let index = 0; index < 64; index++) {
      await getOrLoad(`other:${index}`, async () => index);
    }
    await getOrLoad('old', loader);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('uses stable indexed pages and invalidates only committed changes', async () => {
    const {
      db, addCategory, bulkAddTransactions, bulkDeleteTransactions,
      bulkUpdateTransactionCategory, getTransactions, getTransactionsPage
    } = await vi.importActual<typeof import('../db/database')>('../db/database');
    const date = new Date(2026, 0, 15);
    const range = { dateFrom: date, dateTo: date };
    const transaction = {
      date, description: 'Groceries', details: '', currency: 'EUR', isRecurring: false,
      tags: ['weekly'], account: 'Test ledger', isContabilized: true
    };
    try {
      const categoryId = await addCategory({ name: 'Food', icon: '', color: '', keywords: [], isDefault: false, isIncome: false });
      const version = getLedgerVersion();
      await getOrLoad('ledger:cache', async () => 'before');
      await bulkAddTransactions([
        { ...transaction, amount: -0.1, categoryId },
        { ...transaction, amount: -0.2, categoryId },
        { ...transaction, amount: 0.4, categoryId: categoryId + 1 },
        { ...transaction, date: new Date(2026, 0, 16), amount: -9, categoryId }
      ]);

      expect(getLedgerVersion()).toBeGreaterThan(version);
      expect(await getOrLoad('ledger:cache', async () => 'after')).toBe('after');
      const [newest, oldest] = await getTransactions({ ...range, categoryId });
      expect((await getTransactions({ ...range, categoryId, limit: 1 })).map(row => row.id)).toEqual([newest.id]);
      const first = await getTransactionsPage({ ...range, categoryId, search: 'food', pageSize: 1 });
      const second = await getTransactionsPage({ ...range, categoryId, page: 1, pageSize: 1 });
      expect(first).toMatchObject({ items: [{ id: newest.id }], totalCount: 2, totalIncome: 0, totalExpenses: 0.3, net: -0.3 });
      expect(second.items.map(row => row.id)).toEqual([oldest.id]);
      const income = await getTransactionsPage({ ...range, type: 'income', minAmount: 0.3, sort: 'amount-desc' });
      expect(income).toMatchObject({ totalCount: 1, totalIncome: 0.4, totalExpenses: 0, net: 0.4 });

      await bulkUpdateTransactionCategory([oldest.id!], categoryId + 1);
      expect((await getTransactionsPage({ ...range, categoryId })).totalCount).toBe(1);

      const beforeRollback = getLedgerVersion();
      await expect(db.transaction('rw', db.transactions, async () => {
        await db.transactions.clear();
        throw new Error('rollback');
      })).rejects.toThrow('rollback');
      expect(getLedgerVersion()).toBe(beforeRollback);

      await bulkDeleteTransactions([oldest.id!, newest.id!]);
      expect((await getTransactionsPage({ ...range })).totalCount).toBe(1);
    } finally {
      await db.delete();
    }
  });
});
