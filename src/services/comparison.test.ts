import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getTransactions: vi.fn(),
  getCategories: vi.fn(),
  getSettings: vi.fn()
}));

vi.mock('../db/database', () => mocks);

import { generateMonthlyInsights, generatePrediction, getMonthlyComparison } from './comparison';
import { invalidateQueryCache } from './queryCache';

const category = { id: 1, name: 'Food', icon: 'F', color: '#123', keywords: [], isDefault: true, isIncome: false };

describe('comparison analytics', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 0, 15, 12));
    invalidateQueryCache();
    mocks.getCategories.mockResolvedValue([category]);
    mocks.getSettings.mockResolvedValue({ monthlyBudget: 1000 });
    mocks.getTransactions.mockResolvedValue([]);
  });

  afterEach(() => vi.useRealTimers());

  it('assembles comparison, metrics and prediction from one indexed range read', async () => {
    mocks.getTransactions.mockResolvedValue([
      { amount: -300, categoryId: 1, date: new Date(2026, 0, 16) },
      { amount: 1000, categoryId: 1, date: new Date(2026, 0, 10) },
      { amount: -200, categoryId: 1, date: new Date(2025, 11, 10) },
      { amount: 900, categoryId: 1, date: new Date(2025, 11, 10) }
    ]);

    const date = new Date(2026, 0, 15);
    const [result] = await Promise.all([getMonthlyComparison(date), getMonthlyComparison(date)]);

    expect(mocks.getTransactions).toHaveBeenCalledTimes(1);
    expect(mocks.getCategories).toHaveBeenCalledTimes(1);
    expect(result.deltas.expenses.amount).toBe(100);
    expect(result.categoryComparison[0].category.name).toBe('Food');
    expect(result.categoryComparison[0].trend).toBe('increased');
    expect(result.metrics.spendingVelocity.projectedTotal).toBe(0);
    expect(result.metrics.biggestExpenseDay.current?.amount).toBe(300);
    expect(result.prediction?.predictedExpenses).toBe(66.67);
    expect(result.insights.length).toBeGreaterThan(0);
  });

  it.each([
    [-100, -80, 20, 'up'],
    [-80, -100, -25, 'down'],
    [-100, 25, 125, 'up'],
    [100, -25, -125, 'down'],
    [0, -25, 0, 'down'],
    [0, 25, 0, 'up']
  ])('compares net balances from %s to %s', async (previous, current, percentage, trend) => {
    mocks.getTransactions.mockResolvedValue([
      { amount: current, categoryId: 1, date: new Date(2026, 0, 10) },
      { amount: previous, categoryId: 1, date: new Date(2025, 11, 10) }
    ]);
    const result = await getMonthlyComparison(new Date(2026, 0, 15));
    expect(result.deltas.netChange).toEqual({ amount: current - previous, percentage, trend });
  });

  it('keeps expense totals, averages and prediction cent-accurate', async () => {
    mocks.getTransactions.mockResolvedValue([
      { amount: -0.1, categoryId: 1, date: new Date(2026, 0, 10) },
      { amount: -0.2, categoryId: 1, date: new Date(2026, 0, 10) },
      { amount: -0.1, categoryId: 1, date: new Date(2025, 11, 10) },
      { amount: -0.2, categoryId: 1, date: new Date(2025, 11, 10) }
    ]);
    const result = await getMonthlyComparison(new Date(2026, 0, 15));
    expect(result.currentMonth.totalExpenses).toBe(0.3);
    expect(result.deltas.expenses).toEqual({ amount: 0, percentage: 0, trend: 'stable' });
    expect(result.categoryComparison[0].current.averageTransaction).toBe(0.15);
    expect(result.metrics.biggestExpenseDay.current?.amount).toBe(0.3);
    expect(result.metrics.spendingVelocity.projectedTotal).toBe(0.62);
    expect((await generatePrediction(6)).predictedExpenses).toBe(0.1);
    expect(mocks.getTransactions).toHaveBeenCalledTimes(1);
  });

  it('reads prediction history and a disjoint comparison period separately', async () => {
    await getMonthlyComparison(new Date(2020, 0, 1));
    expect(mocks.getTransactions).toHaveBeenCalledTimes(2);
  });

  it('covers positive, warning, new-category, and velocity insight branches', async () => {
    const base = { month: '2026-01', totalIncome: 1000, totalExpenses: 100, categoryBreakdown: { 1: 100 }, transactionCount: 2 };
    const previous = { ...base, month: '2025-12', totalExpenses: 250 };
    const categoryComparison = [{
      category,
      current: { amount: 100, transactionCount: 2, percentage: 100, averageTransaction: 50 },
      previous: { amount: 250, transactionCount: 3, percentage: 100, averageTransaction: 83.33 },
      delta: { amount: -150, percentage: -60, transactionCountDelta: -1 },
      trend: 'decreased' as const,
      rank: { current: 1, previous: 1, change: 0 },
    }];

    const insights = await generateMonthlyInsights(base, previous, categoryComparison, {
      currentPace: 5,
      previousPace: 8,
      projectedTotal: 150,
      comparedToPrevious: -40,
      daysRemaining: 10,
      daysElapsed: 20,
      isOnTrack: true,
    });

    expect(insights.map(item => item.type)).toContain('achievement');
    expect(insights.map(item => item.type)).toContain('positive');
    expect(insights.map(item => item.type)).toContain('neutral');
  });

  it('rejects an invalid prediction window', async () => {
    await expect(generatePrediction(0)).rejects.toThrow('positive integer');
  });
});
