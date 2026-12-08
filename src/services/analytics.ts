import { getTransactions, getCategories } from '../db/database';
import type { Category, Transaction, MonthlyStats, ReportData, ChartDataPoint, TimeSeriesDataPoint } from '../types';
import { endOfMonth, eachMonthOfInterval, format, getDaysInMonth, startOfMonth, subMonths } from 'date-fns';
import { formatSignedAmount, fromCents, toCents } from '../utils/money';
import { getOrLoad } from './queryCache';

interface Totals {
    income: number;
    expenses: number;
    count: number;
}

interface CategorySpend {
    cents: number;
    count: number;
}

function emptyTotals(): Totals {
    return { income: 0, expenses: 0, count: 0 };
}

function addTransaction(totals: Totals, cents: number): void {
    if (cents > 0) totals.income += cents;
    else totals.expenses -= cents;
    totals.count++;
}

function addCategorySpend(categories: Map<number, CategorySpend>, categoryId: number, cents: number): void {
    const spend = categories.get(categoryId) ?? { cents: 0, count: 0 };
    spend.cents += cents;
    spend.count++;
    categories.set(categoryId, spend);
}

function asSpendMap(categories: Map<number, CategorySpend>): Map<number, number> {
    return new Map([...categories].map(([id, spend]) => [id, fromCents(spend.cents)]));
}

function asMonthlyStats(month: string, totals: Totals, categories: Map<number, CategorySpend>): MonthlyStats {
    return {
        month,
        totalIncome: fromCents(totals.income),
        totalExpenses: fromCents(totals.expenses),
        categoryBreakdown: Object.fromEntries(asSpendMap(categories)),
        transactionCount: totals.count
    };
}

function readRange(dateFrom: Date, dateTo: Date): Promise<Transaction[]> {
    return getOrLoad(`analytics:transactions:${+dateFrom}:${+dateTo}`, () => getTransactions({ dateFrom, dateTo }));
}

function readCategories(): Promise<Category[]> {
    return getOrLoad('analytics:categories', getCategories);
}

function summarizeRange(
    transactions: Transaction[],
    startDate: Date,
    endDate: Date,
    options: { months?: Date[]; previousMonth?: Date; topLimit?: number; includeTransactions?: boolean } = {}
) {
    const { months = [], previousMonth, topLimit, includeTransactions } = options;
    const totals = emptyTotals();
    const previousTotals = emptyTotals();
    const monthlySpending = new Map<string, number>();
    const dailySpending = new Map<string, number>();
    const expenseCategories = new Map<number, CategorySpend>();
    const previousCategories = new Map<number, CategorySpend>();
    const allCategories = new Map<number, CategorySpend>();
    const expenses: Transaction[] = [];
    const selectedTransactions: Transaction[] = [];
    const monthKeys = months.map(month => format(month, 'yyyy-MM'));
    const previousKey = previousMonth && format(previousMonth, 'yyyy-MM');
    for (const month of monthKeys) monthlySpending.set(month, 0);

    for (const transaction of transactions) {
        const cents = toCents(transaction.amount);
        const expense = transaction.amount < 0;
        const month = monthKeys.length || previousKey ? format(transaction.date, 'yyyy-MM') : '';
        const monthSpending = monthlySpending.get(month);
        if (expense && monthSpending !== undefined) monthlySpending.set(month, monthSpending - cents);

        if (month === previousKey) {
            addTransaction(previousTotals, cents);
            if (expense) addCategorySpend(previousCategories, transaction.categoryId, -cents);
        }

        if (transaction.date < startDate || transaction.date > endDate) continue;
        if (includeTransactions) selectedTransactions.push(transaction);
        addTransaction(totals, cents);
        addCategorySpend(allCategories, transaction.categoryId, Math.abs(cents));
        if (expense) {
            addCategorySpend(expenseCategories, transaction.categoryId, -cents);
            if (monthKeys.length) {
                const day = format(transaction.date, 'yyyy-MM-dd');
                dailySpending.set(day, (dailySpending.get(day) ?? 0) - cents);
            }
            if (topLimit === undefined) {
                expenses.push(transaction);
            } else if (topLimit > 0 && (expenses.length < topLimit || transaction.amount < expenses[expenses.length - 1].amount)) {
                const index = expenses.findIndex(item => transaction.amount < item.amount);
                expenses.splice(index < 0 ? expenses.length : index, 0, transaction);
                if (expenses.length > topLimit) expenses.pop();
            }
        }
    }

    return {
        totals,
        previousTotals,
        previousCategories,
        allCategories,
        expenseCategories,
        selectedTransactions,
        expenses,
        monthlyTrend: [...monthlySpending].map(([date, cents]) => ({ date, value: fromCents(cents) })),
        dailyTrend: [...dailySpending].sort(([a], [b]) => a.localeCompare(b))
            .map(([date, cents]) => ({ date, value: fromCents(cents) }))
    };
}

function getRangeSummary(startDate: Date, endDate: Date) {
    return getOrLoad(`analytics:summary:${+startDate}:${+endDate}`, async () => {
        const transactions = await readRange(startDate, endDate);
        return summarizeRange(transactions, startDate, endDate);
    });
}

function asChartBreakdown(spend: Map<number, CategorySpend>, categories: Category[]): ChartDataPoint[] {
    const categoryMap = new Map(categories.map(category => [category.id, category]));
    return [...spend].sort(([a, first], [b, second]) => second.cents - first.cents || a - b)
        .map(([id, { cents }]) => ({
            label: categoryMap.get(id)?.name || 'Unknown',
            value: fromCents(cents),
            color: categoryMap.get(id)?.color || '#757575'
        }));
}

function topExpenses(expenses: Transaction[], limit: number): Transaction[] {
    return [...expenses].sort((a, b) => a.amount - b.amount).slice(0, limit);
}

function getMonths(end: Date, count: number): Date[] {
    return eachMonthOfInterval({ start: subMonths(end, count - 1), end });
}

export async function getMonthlyStats(month: Date): Promise<MonthlyStats> {
    const { totals, expenseCategories } = await getRangeSummary(startOfMonth(month), endOfMonth(month));
    return asMonthlyStats(format(month, 'yyyy-MM'), totals, expenseCategories);
}

export async function getSpendingTrend(months = 6): Promise<TimeSeriesDataPoint[]> {
    if (!Number.isInteger(months) || months < 1) {
        throw new RangeError('months must be a positive integer');
    }

    const monthDates = getMonths(new Date(), months);
    const start = monthDates[0];
    const end = endOfMonth(monthDates[months - 1]);
    return getOrLoad(`analytics:trend:${+start}:${+end}`, async () => {
        const transactions = await readRange(start, end);
        const totals = new Map(monthDates.map(month => [format(month, 'yyyy-MM'), 0]));
        for (const transaction of transactions) {
            if (transaction.amount >= 0) continue;
            const key = format(transaction.date, 'yyyy-MM');
            const total = totals.get(key);
            if (total !== undefined) totals.set(key, total - toCents(transaction.amount));
        }
        return [...totals].map(([date, cents]) => ({ date, value: fromCents(cents) }));
    });
}

export async function getCategorySpendMap(startDate: Date, endDate: Date): Promise<Map<number, number>> {
    const { expenseCategories } = await getRangeSummary(startDate, endDate);
    return asSpendMap(expenseCategories);
}

export async function getCategoryBreakdown(startDate: Date, endDate: Date, onlyExpenses = true): Promise<ChartDataPoint[]> {
    const [range, categories] = await Promise.all([getRangeSummary(startDate, endDate), readCategories()]);
    return asChartBreakdown(onlyExpenses ? range.expenseCategories : range.allCategories, categories);
}

export async function getTopExpenses(startDate: Date, endDate: Date, limit = 10): Promise<Transaction[]> {
    const { expenses } = await getRangeSummary(startDate, endDate);
    return topExpenses(expenses, limit);
}

/** Load the selected calendar month and the preceding five months. Month is one-based. */
export function getDashboardBundle(year: number, month: number) {
    const selected = new Date(year, month - 1, 1);
    const endDate = endOfMonth(selected);
    const previous = subMonths(selected, 1);
    const months = getMonths(selected, 6);
    return getOrLoad(`analytics:dashboard:${+selected}`, async () => {
        const [transactions, categories] = await Promise.all([readRange(months[0], endDate), readCategories()]);
        const range = summarizeRange(transactions, selected, endDate, { months, previousMonth: previous, topLimit: 10, includeTransactions: true });
        return {
            summary: asMonthlyStats(format(selected, 'yyyy-MM'), range.totals, range.expenseCategories),
            previousStats: asMonthlyStats(format(previous, 'yyyy-MM'), range.previousTotals, range.previousCategories),
            categoryBreakdown: asChartBreakdown(range.expenseCategories, categories),
            categories,
            transactions: range.selectedTransactions,
            dailyAverage: fromCents(Math.round(range.totals.expenses / getDaysInMonth(selected))),
            monthlyTrend: range.monthlyTrend,
            dailyTrend: range.dailyTrend,
            topExpenses: range.expenses
        };
    });
}

interface ReportsBundle extends ReportData {
    dailyTrend: TimeSeriesDataPoint[];
}

function getReportSummary(startDate: Date, endDate: Date) {
    const today = new Date();
    const months = getMonths(today, 6);
    const trendStart = months[0];
    const trendEnd = endOfMonth(today);
    return getOrLoad(`analytics:reports:${+startDate}:${+endDate}:${+trendEnd}`, async () => {
        const overlaps = startDate <= trendEnd && endDate >= trendStart;
        const transactionsPromise = overlaps
            ? readRange(startDate < trendStart ? startDate : trendStart, endDate > trendEnd ? endDate : trendEnd)
            : Promise.all([readRange(startDate, endDate), readRange(trendStart, trendEnd)])
                .then(([selected, trend]) => selected.concat(trend));
        const [transactions, categories] = await Promise.all([transactionsPromise, readCategories()]);
        const { totals, expenseCategories, expenses, monthlyTrend, dailyTrend } =
            summarizeRange(transactions, startDate, endDate, { months, topLimit: 10 });
        const categoryMap = new Map(categories.map(category => [category.id, category]));
        const categoryBreakdown = [...expenseCategories]
            .sort(([a, first], [b, second]) => second.cents - first.cents || a - b)
            .map(([id, { cents, count }]) => ({
                category: categoryMap.get(id) ?? { id, name: 'Unknown', icon: '❓', color: '#757575', keywords: [], isDefault: false, isIncome: false },
                amount: fromCents(cents),
                percentage: totals.expenses > 0 ? (cents * 100) / totals.expenses : 0,
                transactionCount: count
            }));

        const report: ReportData = {
            dateRange: { from: startDate, to: endDate },
            totalIncome: fromCents(totals.income),
            totalExpenses: fromCents(totals.expenses),
            netChange: fromCents(totals.income - totals.expenses),
            categoryBreakdown,
            topExpenses: expenses,
            monthlyTrend
        };
        return { report, dailyTrend };
    });
}

export async function getReportsBundle(startDate: Date, endDate: Date): Promise<ReportsBundle> {
    const { report, dailyTrend } = await getReportSummary(startDate, endDate);
    return { ...report, dailyTrend };
}

export async function generateReportData(startDate: Date, endDate: Date): Promise<ReportData> {
    return (await getReportSummary(startDate, endDate)).report;
}

export async function getDailyAverageSpending(days = 30): Promise<number> {
    if (!Number.isInteger(days) || days < 1) {
        throw new RangeError('days must be a positive integer');
    }
    const endDate = new Date();
    const startDate = new Date(endDate);
    startDate.setDate(startDate.getDate() - days);
    const transactions = await getTransactions({ dateFrom: startDate, dateTo: endDate });
    let cents = 0;
    for (const transaction of transactions) {
        if (transaction.amount < 0) cents -= toCents(transaction.amount);
    }
    return fromCents(Math.round(cents / days));
}

export async function generateInsights(): Promise<string[]> {
    const now = new Date();
    const previous = subMonths(now, 1);
    const start = startOfMonth(now);
    const end = endOfMonth(now);
    const [transactions, categories] = await Promise.all([readRange(startOfMonth(previous), end), readCategories()]);
    const { totals, previousTotals, expenseCategories } = summarizeRange(transactions, start, end, { previousMonth: previous, topLimit: 0 });
    const insights: string[] = [];
    const previousExpenses = previousTotals.expenses;
    const spendingChange = totals.expenses - previousExpenses;
    const percent = previousExpenses > 0 ? (spendingChange * 100) / previousExpenses : 0;

    if (spendingChange > 0) {
        insights.push(`📈 Your spending increased by ${percent.toFixed(1)}% compared to last month.`);
    } else if (spendingChange < 0) {
        insights.push(`📉 Your spending decreased by ${Math.abs(Number(percent.toFixed(1)))}% compared to last month.`);
    }

    let biggestCategoryId: number | undefined;
    let biggestAmount = 0;
    for (const [id, { cents }] of expenseCategories) {
        if (cents > biggestAmount || (cents === biggestAmount && id < (biggestCategoryId ?? Infinity))) {
            biggestAmount = cents;
            biggestCategoryId = id;
        }
    }
    const category = categories.find(item => biggestCategoryId !== undefined && item.id === biggestCategoryId);
    if (category) {
        insights.push(`💰 ${category.name} is your highest spending category this month (€${fromCents(biggestAmount).toFixed(2)}).`);
    }

    const netChange = totals.income - totals.expenses;
    if (netChange > 0) {
        insights.push(`✅ Positive balance this month: ${formatSignedAmount(fromCents(netChange))}.`);
    } else if (netChange < 0) {
        insights.push(`⚠️ You're spending more than you earn this month: ${formatSignedAmount(fromCents(netChange))}.`);
    }
    return insights;
}
