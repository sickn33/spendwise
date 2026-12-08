// Comparison analytics service for SpendWise
// Month-vs-Month comparison with trends, insights, and ML predictions

import { getCategories, getSettings, getTransactions } from '../db/database';
import { fromCents, subtractAmounts, sumAmounts, toCents } from '../utils/money';
import { getOrLoad } from './queryCache';
import type {
    Category,
    UserSettings,
    MonthlyStats,
    MonthlyComparisonData,
    CategoryComparison,
    MonthlyInsight,
    SpendingVelocity,
    DayPeak,
    DeltaValue,
    TrendDirection,
    CategoryTrend,
    MonthlyPrediction
} from '../types';
import {
    startOfDay,
    startOfMonth,
    endOfMonth,
    subMonths,
    format,
    getDaysInMonth,
    getDate,
    getDay
} from 'date-fns';


// Day names in Italian and English
const DAY_NAMES = {
    it: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
};

interface MonthSummary {
    month: string;
    incomeCents: number;
    expenseCents: number;
    transactionCount: number;
    categories: Map<number, { cents: number; count: number }>;
    days: Map<number, { cents: number; count: number }>;
    weekdays: number[];
    todayExpenses: Array<{ time: number; cents: number }>;
}

function emptyMonth(month: string): MonthSummary {
    return {
        month,
        incomeCents: 0,
        expenseCents: 0,
        transactionCount: 0,
        categories: new Map(),
        days: new Map(),
        weekdays: Array<number>(7).fill(0),
        todayExpenses: []
    };
}

function readMonths(first: Date, last: Date, today: Date): Promise<Map<string, MonthSummary>> {
    const start = startOfMonth(first);
    const end = endOfMonth(last);
    const todayStart = +startOfDay(today);
    return getOrLoad(`comparison:months:${+start}:${+end}:${todayStart}`, async () => {
        const transactions = await getTransactions({ dateFrom: start, dateTo: end });
        const months = new Map<string, MonthSummary>();

        for (const transaction of transactions) {
            const key = format(transaction.date, 'yyyy-MM');
            const month = months.get(key) ?? emptyMonth(key);
            months.set(key, month);
            const { categories, days, weekdays } = month;
            const cents = toCents(transaction.amount);
            month.transactionCount++;
            if (transaction.amount >= 0) {
                month.incomeCents += cents;
                continue;
            }

            const expense = -cents;
            const categoryId = transaction.categoryId;
            month.expenseCents += expense;
            const category = categories.get(categoryId) ?? { cents: 0, count: 0 };
            category.cents += expense;
            category.count++;
            categories.set(categoryId, category);

            const day = +startOfDay(transaction.date);
            const daily = days.get(day) ?? { cents: 0, count: 0 };
            daily.cents += expense;
            daily.count++;
            days.set(day, daily);
            weekdays[getDay(transaction.date)] += expense;
            if (day === todayStart) month.todayExpenses.push({ time: +transaction.date, cents: expense });
        }

        return months;
    });
}

function monthSummary(months: Map<string, MonthSummary>, date: Date): MonthSummary {
    const key = format(date, 'yyyy-MM');
    return months.get(key) ?? emptyMonth(key);
}

function asMonthlyStats(summary: MonthSummary): MonthlyStats {
    return {
        month: summary.month,
        totalIncome: fromCents(summary.incomeCents),
        totalExpenses: fromCents(summary.expenseCents),
        categoryBreakdown: Object.fromEntries([...summary.categories].map(([id, { cents }]) => [id, fromCents(cents)])),
        transactionCount: summary.transactionCount
    };
}

function percentageChange(current: number, previous: number, zeroBaseline = 100): number {
    if (previous === 0) return current > 0 ? zeroBaseline : 0;
    return ((current - previous) * 100) / Math.abs(previous);
}

function getTrend(current: number, previous: number, threshold = 5): TrendDirection {
    if (previous === 0) return current > 0 ? 'up' : current < 0 ? 'down' : 'stable';
    const change = percentageChange(current, previous);
    if (change > threshold) return 'up';
    if (change < -threshold) return 'down';
    return 'stable';
}

function calculateDelta(current: number, previous: number, zeroBaseline = 100): DeltaValue {
    const currentCents = toCents(current);
    const previousCents = toCents(previous);
    return {
        amount: fromCents(currentCents - previousCents),
        percentage: percentageChange(currentCents, previousCents, zeroBaseline),
        trend: getTrend(currentCents, previousCents)
    };
}

function peakSpendingDay(month: MonthSummary): DayPeak | null {
    let peakDay: number | undefined;
    let peak = { cents: -1, count: 0 };
    for (const [day, expense] of month.days) {
        if (peakDay === undefined || expense.cents > peak.cents || (expense.cents === peak.cents && day < peakDay)) {
            peakDay = day;
            peak = expense;
        }
    }

    return peakDay === undefined ? null : {
        date: new Date(peakDay),
        amount: fromCents(peak.cents),
        transactions: peak.count
    };
}

function mostExpensiveWeekday({ weekdays }: MonthSummary): number {
    return weekdays.indexOf(Math.max(...weekdays));
}

function spendingVelocity(
    month: Date,
    current: MonthSummary,
    previous: MonthSummary,
    settings: UserSettings | undefined,
    today: Date
): SpendingVelocity {
    const daysInMonth = getDaysInMonth(month);
    const isCurrentMonth = current.month === format(today, 'yyyy-MM');
    const daysElapsed = isCurrentMonth ? getDate(today) : daysInMonth;
    const daysRemaining = daysInMonth - daysElapsed;
    const prevDaysInMonth = getDaysInMonth(subMonths(month, 1));
    const previousExpenses = previous.expenseCents;
    let currentExpenses = current.expenseCents;

    if (isCurrentMonth) {
        const todayStart = +startOfDay(today);
        currentExpenses = 0;
        for (const [day, expense] of current.days) {
            if (day < todayStart) currentExpenses += expense.cents;
        }
        for (const { time, cents } of current.todayExpenses) {
            if (time <= +today) currentExpenses += cents;
        }
    }

    const projectedTotal = Math.round(currentExpenses * daysInMonth / daysElapsed);
    const monthlyBudget = settings?.monthlyBudget;
    const budget = monthlyBudget ? toCents(monthlyBudget) : undefined;
    return {
        currentPace: fromCents(Math.round(currentExpenses / daysElapsed)),
        previousPace: fromCents(Math.round(previousExpenses / prevDaysInMonth)),
        projectedTotal: fromCents(projectedTotal),
        comparedToPrevious: percentageChange(projectedTotal, previousExpenses),
        daysRemaining,
        daysElapsed,
        budgetRemaining: budget === undefined ? undefined : fromCents(budget - currentExpenses),
        isOnTrack: projectedTotal <= (budget ?? previousExpenses)
    };
}

export async function getSpendingVelocity(month: Date): Promise<SpendingVelocity> {
    const today = new Date();
    const previous = subMonths(month, 1);
    const [months, settings] = await Promise.all([
        readMonths(previous, month, today),
        getOrLoad('comparison:settings', getSettings)
    ]);
    return spendingVelocity(month, monthSummary(months, month), monthSummary(months, previous), settings, today);
}

export async function getCategoryComparison(targetMonth: Date): Promise<CategoryComparison[]> {
    const previous = subMonths(targetMonth, 1);
    const [months, categories] = await Promise.all([
        readMonths(previous, targetMonth, new Date()),
        getOrLoad('comparison:categories', getCategories)
    ]);
    return compareCategories(monthSummary(months, targetMonth), monthSummary(months, previous), categories);
}

function compareCategories(
    current: MonthSummary,
    previous: MonthSummary,
    categories: Category[]
): CategoryComparison[] {
    const allCategoryIds = new Set([...current.categories.keys(), ...previous.categories.keys()]);
    const categoryMap = new Map(categories.map(category => [category.id, category]));
    const comparisons: CategoryComparison[] = [];

    for (const catId of [...allCategoryIds].sort((a, b) => a - b)) {
        const category = categoryMap.get(catId);
        if (!category || category.isIncome) continue;

        const { cents: currentCents, count: currentCount } = current.categories.get(catId) ?? { cents: 0, count: 0 };
        const { cents: previousCents, count: prevCount } = previous.categories.get(catId) ?? { cents: 0, count: 0 };
        const currentAmount = fromCents(currentCents);
        const previousAmount = fromCents(previousCents);
        const deltaPercent = percentageChange(currentCents, previousCents);

        // Determine trend
        let trend: CategoryTrend = 'stable';
        if (currentAmount > 0 && previousAmount === 0) trend = 'new';
        else if (currentAmount === 0 && previousAmount > 0) trend = 'removed';
        else {
            if (deltaPercent > 10) trend = 'increased';
            else if (deltaPercent < -10) trend = 'decreased';
        }

        const deltaAmount = fromCents(currentCents - previousCents);

        // Generate insight for this category
        let insight: { it: string; en: string } | undefined;
        if (trend === 'increased' && deltaAmount > 50) {
            insight = {
                it: `You spent €${deltaAmount.toFixed(0)} more than last month`,
                en: `You spent €${deltaAmount.toFixed(0)} more compared to last month`
            };
        } else if (trend === 'decreased' && Math.abs(deltaAmount) > 50) {
            insight = {
                it: `You saved €${Math.abs(deltaAmount).toFixed(0)} compared to last month`,
                en: `You saved €${Math.abs(deltaAmount).toFixed(0)} compared to last month`
            };
        } else if (trend === 'new') {
            insight = {
                it: `New category this month (€${currentAmount.toFixed(0)})`,
                en: `New category this month (€${currentAmount.toFixed(0)})`
            };
        }

        comparisons.push({
            category,
            current: {
                amount: currentAmount,
                transactionCount: currentCount,
                percentage: current.expenseCents > 0 ? (currentCents * 100) / current.expenseCents : 0,
                averageTransaction: currentCount > 0 ? fromCents(Math.round(currentCents / currentCount)) : 0
            },
            previous: {
                amount: previousAmount,
                transactionCount: prevCount,
                percentage: previous.expenseCents > 0 ? (previousCents * 100) / previous.expenseCents : 0,
                averageTransaction: prevCount > 0 ? fromCents(Math.round(previousCents / prevCount)) : 0
            },
            delta: {
                amount: deltaAmount,
                percentage: deltaPercent,
                transactionCountDelta: currentCount - prevCount
            },
            trend,
            rank: { current: 0, previous: 0, change: 0 }, // Will be filled later
            insight
        });
    }

    // Sort by current amount and assign ranks
    comparisons.sort((a, b) => b.current.amount - a.current.amount);
    comparisons.forEach((c, i) => c.rank.current = i + 1);

    // Sort by previous amount to get previous ranks
    const prevSorted = [...comparisons].sort((a, b) => b.previous.amount - a.previous.amount);
    prevSorted.forEach((c, i) => c.rank.previous = i + 1);

    // Calculate rank change
    comparisons.forEach(c => {
        c.rank.change = c.rank.previous - c.rank.current; // Positive = moved up
    });

    return comparisons;
}

// Generate monthly insights with i18n
export async function generateMonthlyInsights(
    current: MonthlyStats,
    previous: MonthlyStats,
    categoryComparison: CategoryComparison[],
    velocity: SpendingVelocity
): Promise<MonthlyInsight[]> {
    const insights: MonthlyInsight[] = [];

    // 1. Overall spending change
    const expensesDelta = calculateDelta(current.totalExpenses, previous.totalExpenses);

    if (expensesDelta.trend === 'down' && Math.abs(expensesDelta.percentage) >= 5) {
        insights.push({
            type: 'achievement',
            icon: '🏆',
            title: {
                it: 'Great job!',
                en: 'Great job!'
            },
            description: {
                it: `You reduced spending by ${Math.abs(expensesDelta.percentage).toFixed(1)}% compared to last month. Keep it up!`,
                en: `You reduced expenses by ${Math.abs(expensesDelta.percentage).toFixed(1)}% compared to last month. Keep it up!`
            },
            impact: 'high',
            value: Math.abs(expensesDelta.amount)
        });
    } else if (expensesDelta.trend === 'up' && expensesDelta.percentage >= 20) {
        insights.push({
            type: 'warning',
            icon: '⚠️',
            title: {
                it: 'Watch your spending',
                en: 'Watch your spending'
            },
            description: {
                it: `Spending increased by ${expensesDelta.percentage.toFixed(1)}% (+€${expensesDelta.amount.toFixed(0)}) compared to last month.`,
                en: `Expenses increased by ${expensesDelta.percentage.toFixed(1)}% (+€${expensesDelta.amount.toFixed(0)}) compared to last month.`
            },
            impact: 'high',
            value: expensesDelta.amount
        });
    }

    // 2. Category that increased most
    const increasedCategories = categoryComparison
        .filter(c => c.trend === 'increased' && c.delta.amount > 30)
        .sort((a, b) => b.delta.amount - a.delta.amount);

    if (increasedCategories.length > 0) {
        const topIncreased = increasedCategories[0];
        insights.push({
            type: 'warning',
            icon: '📈',
            title: {
                it: `${topIncreased.category.name} increased`,
                en: `${topIncreased.category.name} rising`
            },
            description: {
                it: `${topIncreased.category.name} spending increased by ${topIncreased.delta.percentage.toFixed(0)}% (+€${topIncreased.delta.amount.toFixed(0)}). ${topIncreased.current.transactionCount} transactions vs ${topIncreased.previous.transactionCount} last month.`,
                en: `Spending increased by ${topIncreased.delta.percentage.toFixed(0)}% (+€${topIncreased.delta.amount.toFixed(0)}). ${topIncreased.current.transactionCount} transactions vs ${topIncreased.previous.transactionCount} last month.`
            },
            impact: topIncreased.delta.amount > 100 ? 'high' : 'medium',
            category: topIncreased.category,
            value: topIncreased.delta.amount
        });
    }

    // 3. Category that decreased most (positive insight)
    const decreasedCategories = categoryComparison
        .filter(c => c.trend === 'decreased' && Math.abs(c.delta.amount) > 30)
        .sort((a, b) => a.delta.amount - b.delta.amount);

    if (decreasedCategories.length > 0) {
        const topDecreased = decreasedCategories[0];
        insights.push({
            type: 'positive',
            icon: '📉',
            title: {
                it: `${topDecreased.category.name} decreased`,
                en: `${topDecreased.category.name} down`
            },
            description: {
                it: `You saved €${Math.abs(topDecreased.delta.amount).toFixed(0)} (${Math.abs(topDecreased.delta.percentage).toFixed(0)}% less) on ${topDecreased.category.name}.`,
                en: `You saved €${Math.abs(topDecreased.delta.amount).toFixed(0)} (${Math.abs(topDecreased.delta.percentage).toFixed(0)}% less) on ${topDecreased.category.name}.`
            },
            impact: 'medium',
            category: topDecreased.category,
            value: Math.abs(topDecreased.delta.amount)
        });
    }

    // 4. Spending velocity projection
    if (velocity.daysRemaining > 0) {
        const projectionDiff = subtractAmounts(velocity.projectedTotal, previous.totalExpenses);
        if (velocity.isOnTrack) {
            insights.push({
                type: 'positive',
                icon: '🎯',
                title: {
                it: 'End of month projection',
                    en: 'End of month projection'
                },
                description: {
                it: `At this pace (€${velocity.currentPace.toFixed(0)}/day), you'll spend €${velocity.projectedTotal.toFixed(0)} by month end. ${projectionDiff < 0 ? `€${Math.abs(projectionDiff).toFixed(0)} less` : 'In line with'} last month.`,
                    en: `At this pace (€${velocity.currentPace.toFixed(0)}/day), you'll spend €${velocity.projectedTotal.toFixed(0)} by month end. ${projectionDiff < 0 ? `€${Math.abs(projectionDiff).toFixed(0)} less than` : 'In line with'} last month.`
                },
                impact: 'low',
                value: velocity.projectedTotal
            });
        } else {
            insights.push({
                type: 'warning',
                icon: '🚨',
                title: {
                it: 'Projection over budget',
                    en: 'Projection over budget'
                },
                description: {
                it: `At this pace you'll spend €${velocity.projectedTotal.toFixed(0)} by month end, €${projectionDiff.toFixed(0)} more than last month.`,
                    en: `At this pace you'll spend €${velocity.projectedTotal.toFixed(0)} by month end, €${projectionDiff.toFixed(0)} more than last month.`
                },
                impact: 'high',
                value: velocity.projectedTotal
            });
        }
    }

    // 5. New categories
    const newCategories = categoryComparison.filter(c => c.trend === 'new');
    if (newCategories.length > 0) {
        insights.push({
            type: 'neutral',
            icon: '🆕',
            title: {
                it: `${newCategories.length} new categories`,
                en: `${newCategories.length} new category`
            },
            description: {
                it: `New spending in: ${newCategories.map(c => c.category.name).join(', ')} (total €${sumAmounts(newCategories.map(c => c.current.amount)).toFixed(0)})`,
                en: `New spending in: ${newCategories.map(c => c.category.name).join(', ')} (total €${sumAmounts(newCategories.map(c => c.current.amount)).toFixed(0)})`
            },
            impact: 'low'
        });
    }

    // 6. Top category unchanged
    const topCurrent = categoryComparison[0];
    if (topCurrent && topCurrent.rank.current === topCurrent.rank.previous && topCurrent.rank.current === 1) {
        insights.push({
            type: 'neutral',
            icon: '📊',
            title: {
                it: 'Top category',
                en: 'Top category'
            },
            description: {
                it: `${topCurrent.category.name} ${topCurrent.category.icon} remains your #1 expense (€${topCurrent.current.amount.toFixed(0)}, ${topCurrent.current.percentage.toFixed(0)}% of total)`,
                en: `${topCurrent.category.name} ${topCurrent.category.icon} remains your #1 expense (€${topCurrent.current.amount.toFixed(0)}, ${topCurrent.current.percentage.toFixed(0)}% of total)`
            },
            impact: 'low',
            category: topCurrent.category,
            value: topCurrent.current.amount
        });
    }

    return insights;
}

export async function generatePrediction(monthsBack = 6): Promise<MonthlyPrediction> {
    if (!Number.isInteger(monthsBack) || monthsBack < 1) {
        throw new RangeError('monthsBack must be a positive integer');
    }

    const now = new Date();
    const [months, categories] = await Promise.all([
        readMonths(subMonths(now, monthsBack), now, now),
        getOrLoad('comparison:categories', getCategories)
    ]);
    return predictSpending(now, monthsBack, months, categories);
}

function predictSpending(now: Date, monthsBack: number, months: Map<string, MonthSummary>, categories: Category[]): MonthlyPrediction {
    const monthlyStats = Array.from({ length: monthsBack }, (_, index) =>
        monthSummary(months, subMonths(now, monthsBack - index))
    );
    const expenses = monthlyStats.map(month => month.expenseCents);
    const avgExpenses = expenses.reduce((sum, cents) => sum + cents, 0) / monthsBack;
    const avgIncome = monthlyStats.reduce((sum, month) => sum + month.incomeCents, 0) / monthsBack;
    const recentExpenses = expenses.slice(-3);
    const recentAvg = recentExpenses.reduce((sum, cents) => sum + cents, 0) / recentExpenses.length;
    const trendFactor = avgExpenses > 0 ? recentAvg / avgExpenses : 1;
    const predictedExpenses = fromCents(Math.round(recentAvg));
    const predictedIncome = fromCents(Math.round(avgIncome));

    // Calculate confidence (based on volatility)
    const variance = expenses.reduce((sum, e) => sum + Math.pow(e - avgExpenses, 2), 0) / expenses.length;
    const stdDev = Math.sqrt(variance);
    const coefficientOfVariation = avgExpenses > 0 ? stdDev / avgExpenses : 0;
    const confidence = Math.max(0.3, Math.min(0.95, 1 - coefficientOfVariation));

    // Category predictions
    const current = monthSummary(months, now);
    const categoryPredictions = categories.flatMap(category => {
        const cents = category.id === undefined ? 0 : current.categories.get(category.id)?.cents ?? 0;
        if (category.isIncome || cents === 0) return [];
        return [{
            category,
            predictedAmount: fromCents(Math.round(cents * trendFactor)),
            trend: getTrend(cents, avgExpenses * 0.1)
        }];
    })
        .sort((a, b) => b.predictedAmount - a.predictedAmount)
        .slice(0, 5);

    // Risk factors
    const riskFactors: Array<{ it: string; en: string }> = [];
    if (trendFactor > 1.1) {
        riskFactors.push({
                it: 'Spending trend has been increasing in recent months',
            en: 'Spending trend increasing in recent months'
        });
    }
    if (coefficientOfVariation > 0.3) {
        riskFactors.push({
                it: 'High variability in monthly spending',
            en: 'High variability in monthly expenses'
        });
    }

    return {
        predictedExpenses,
        predictedIncome,
        confidence,
        basedOnMonths: monthsBack,
        categoryPredictions,
        riskFactors
    };
}

// Main comparison function
export async function getMonthlyComparison(targetMonth: Date = new Date()): Promise<MonthlyComparisonData> {
    const today = new Date();
    const previous = subMonths(targetMonth, 1);
    const historyStart = subMonths(today, 6);
    const overlaps = startOfMonth(targetMonth) >= startOfMonth(historyStart) &&
        startOfMonth(previous) <= startOfMonth(today);
    const first = previous < historyStart ? previous : historyStart;
    const last = targetMonth > today ? targetMonth : today;
    const snapshots = overlaps
        ? Promise.all([readMonths(first, last, today)])
        : Promise.all([readMonths(previous, targetMonth, today), readMonths(historyStart, today, today)]);
    const [[comparisonMonths, predictionMonths = comparisonMonths], categories, settings] = await Promise.all([
        snapshots,
        getOrLoad('comparison:categories', getCategories),
        getOrLoad('comparison:settings', getSettings)
    ]);

    const current = monthSummary(comparisonMonths, targetMonth);
    const prior = monthSummary(comparisonMonths, previous);
    const currentMonth = asMonthlyStats(current);
    const previousMonth = asMonthlyStats(prior);

    // Calculate deltas
    const deltas = {
        income: calculateDelta(currentMonth.totalIncome, previousMonth.totalIncome),
        expenses: calculateDelta(currentMonth.totalExpenses, previousMonth.totalExpenses),
        netChange: calculateDelta(
            subtractAmounts(currentMonth.totalIncome, currentMonth.totalExpenses),
            subtractAmounts(previousMonth.totalIncome, previousMonth.totalExpenses),
            0
        ),
        transactionCount: {
            amount: currentMonth.transactionCount - previousMonth.transactionCount,
            percentage: percentageChange(currentMonth.transactionCount, previousMonth.transactionCount)
        }
    };

    const categoryComparison = compareCategories(current, prior, categories);
    const velocity = spendingVelocity(targetMonth, current, prior, settings, today);
    const insights = await generateMonthlyInsights(currentMonth, previousMonth, categoryComparison, velocity);
    const currentDailyAvg = fromCents(Math.round(current.expenseCents / getDaysInMonth(targetMonth)));
    const previousDailyAvg = fromCents(Math.round(prior.expenseCents / getDaysInMonth(previous)));

    return {
        currentMonth,
        previousMonth,
        deltas,
        categoryComparison,
        insights,
        metrics: {
            dailyAverageSpending: {
                current: currentDailyAvg,
                previous: previousDailyAvg,
                delta: subtractAmounts(currentDailyAvg, previousDailyAvg)
            },
            biggestExpenseDay: {
                current: peakSpendingDay(current),
                previous: peakSpendingDay(prior)
            },
            spendingVelocity: velocity,
            weekdayAnalysis: {
                currentMostExpensive: DAY_NAMES.it[mostExpensiveWeekday(current)],
                previousMostExpensive: DAY_NAMES.it[mostExpensiveWeekday(prior)]
            }
        },
        prediction: predictSpending(today, 6, predictionMonths, categories)
    };
}


// Aliases for callers using the comparison and prediction service terminology.
export const compareMonths = getMonthlyComparison;
export const getSpendingPrediction = generatePrediction;
