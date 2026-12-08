import '../services/chartConfig';
import { useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore, memo } from 'react';
import { getDashboardBundle } from '../services/analytics';
import { hrefForPage } from '../hooks/usePageRoute';
import { formatCurrency, formatSignedAmount, subtractAmounts } from '../utils/money';
import type { TimeSeriesDataPoint } from '../types';
import { Doughnut, Line } from 'react-chartjs-2';
import { Chart as ChartJS, ArcElement, Tooltip, Legend, CategoryScale, LinearScale, PointElement, LineElement, Filler, type ChartOptions } from 'chart.js';
import { format, startOfMonth, subMonths, addMonths, isAfter, parseISO } from 'date-fns';
import { enUS } from 'date-fns/locale';
import { TrendingUp, TrendingDown, CreditCard, PiggyBank, ChevronLeft, ChevronRight } from 'lucide-react';

ChartJS.register(ArcElement, Tooltip, Legend, CategoryScale, LinearScale, PointElement, LineElement, Filler);

function subscribeToTheme(onChange: () => void) {
    const observer = new MutationObserver(onChange);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
}

// Share the chart theme with the other analytics views.
// eslint-disable-next-line react-refresh/only-export-components
export function useChartColors() {
    const theme = useSyncExternalStore(subscribeToTheme, () => document.documentElement.dataset.theme);
    return useMemo(() => {
        const styles = getComputedStyle(document.documentElement);
        return {
            ticks: styles.getPropertyValue('--text-muted').trim() || (theme === 'light' ? '#2c2c2c' : '#a0a0b0'),
            grid: styles.getPropertyValue('--border-structural').trim() || (theme === 'light' ? '#d1d1d1' : '#383842')
        };
    }, [theme]);
}

export function TrendDataTable({ points }: { points: TimeSeriesDataPoint[] }) {
    return (
        <details className="mt-md">
            <summary className="cursor-pointer">View trend data</summary>
            <table className="w-full">
                <caption className="sr-only">Monthly spending trend</caption>
                <thead>
                    <tr><th scope="col" className="text-left">Month</th><th scope="col" className="text-right">Expenses</th></tr>
                </thead>
                <tbody>
                    {points.map(point => (
                        <tr key={point.date}>
                            <th scope="row" className="text-left">{format(parseISO(point.date), 'MMMM yyyy', { locale: enUS })}</th>
                            <td className="text-right">{formatCurrency(point.value)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </details>
    );
}

const RECENT_LIMIT = 15;

interface DashboardProps {
    onAddTransaction: () => void;
    refreshTrigger?: number;
}

export const Dashboard = memo(function Dashboard({ onAddTransaction, refreshTrigger = 0 }: DashboardProps) {
    const [selectedMonth, setSelectedMonth] = useState<Date>(new Date());
    const [bundle, setBundle] = useState<Awaited<ReturnType<typeof getDashboardBundle>> | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    const requestSequence = useRef(0);

    const loadDashboardData = useCallback(async () => {
        const requestId = ++requestSequence.current;
        try {
            setLoading(true);
            setLoadError(null);
            const result = await getDashboardBundle(selectedMonth.getFullYear(), selectedMonth.getMonth() + 1);
            if (requestId === requestSequence.current) setBundle(result);
        } catch (error) {
            if (requestId !== requestSequence.current) return;
            console.error('Error loading dashboard:', error);
            setLoadError('Dashboard data could not be loaded.');
        } finally {
            if (requestId === requestSequence.current) setLoading(false);
        }
    }, [selectedMonth]);

    useEffect(() => {
        loadDashboardData();
    }, [loadDashboardData, refreshTrigger]);

    const goToPreviousMonth = useCallback(() => {
        setSelectedMonth(prev => subMonths(prev, 1));
    }, []);

    const goToNextMonth = useCallback(() => {
        setSelectedMonth(prev => {
            const next = addMonths(prev, 1);
            if (!isAfter(startOfMonth(next), startOfMonth(new Date()))) {
                return next;
            }
            return prev;
        });
    }, []);

    const goToCurrentMonth = useCallback(() => {
        setSelectedMonth(new Date());
    }, []);

    const isCurrentMonth = format(selectedMonth, 'yyyy-MM') === format(new Date(), 'yyyy-MM');

    const { ticks, grid } = useChartColors();
    const categoryMap = useMemo(
        () => new Map(bundle?.categories.map(category => [category.id, category])),
        [bundle]
    );

    const lineData = useMemo(() => ({
        labels: bundle?.monthlyTrend.map(point => format(parseISO(point.date), 'MMM', { locale: enUS })) ?? [],
        datasets: [{
            label: 'Expenses',
            data: bundle?.monthlyTrend.map(point => point.value) ?? [],
            borderColor: '#6366f1',
            backgroundColor: 'rgba(99, 102, 241, 0.1)',
            fill: true,
            tension: 0.4,
            pointRadius: 4
        }]
    }), [bundle]);

    const doughnutData = useMemo(() => ({
        labels: bundle?.categoryBreakdown.map(category => category.label) ?? [],
        datasets: [{
            data: bundle?.categoryBreakdown.map(category => category.value) ?? [],
            backgroundColor: bundle?.categoryBreakdown.map(category => category.color) ?? [],
            borderWidth: 0
        }]
    }), [bundle]);

    const doughnutOptions = useMemo<ChartOptions<'doughnut'>>(() => ({
        cutout: '70%',
        animation: false,
        plugins: {
            legend: { display: false },
            tooltip: { callbacks: { label: item => `${item.label}: ${formatCurrency(item.parsed)}` } }
        }
    }), []);

    const lineOptions = useMemo<ChartOptions<'line'>>(() => ({
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
            legend: { display: false },
            tooltip: { callbacks: { label: item => `${item.dataset.label}: ${formatCurrency(item.parsed.y ?? 0)}` } }
        },
        scales: {
            x: { grid: { display: false }, ticks: { color: ticks } },
            y: { grid: { color: grid }, ticks: { color: ticks, callback: value => formatCurrency(Number(value)) } }
        }
    }), [ticks, grid]);

    const monthlyStats = bundle?.summary;
    const lastMonthStats = bundle?.previousStats;
    const balance = monthlyStats ? subtractAmounts(monthlyStats.totalIncome, monthlyStats.totalExpenses) : 0;
    const expenseChange = lastMonthStats && monthlyStats && lastMonthStats.totalExpenses > 0
        ? (monthlyStats.totalExpenses - lastMonthStats.totalExpenses) / lastMonthStats.totalExpenses * 100
        : null;
    const incomeChange = lastMonthStats && monthlyStats && lastMonthStats.totalIncome > 0
        ? (monthlyStats.totalIncome - lastMonthStats.totalIncome) / lastMonthStats.totalIncome * 100
        : null;

    return (
        <div>
            <div className="page-header border-b pb-xl mb-2xl">
                <div>
                    <h1 className="font-display">CONTROL PANEL</h1>
                    {/* Month Navigator */}
                    <div className="month-nav mt-md">
                        <button
                            className="btn btn-ghost btn-icon"
                            onClick={goToPreviousMonth}
                            title="Previous month"
                            aria-label="Previous month"
                        >
                            <ChevronLeft size={18} strokeWidth={2.5} />
                        </button>
                        <span className="month-nav-label">
                            {format(selectedMonth, 'yyyy MMMM', { locale: enUS })}
                        </span>
                        <button
                            className="btn btn-ghost btn-icon"
                            onClick={goToNextMonth}
                            disabled={isCurrentMonth}
                            title="Next month"
                            aria-label="Next month"
                        >
                            <ChevronRight size={18} strokeWidth={2.5} />
                        </button>
                        {!isCurrentMonth && (
                            <button
                                className="btn btn-secondary system-reset-btn"
                                onClick={goToCurrentMonth}
                            >
                                Reset to current
                            </button>
                        )}
                    </div>
                </div>
                <button className="btn btn-primary" onClick={onAddTransaction}>
                    Add transaction
                </button>
            </div>

            <div role="status">{loading && bundle && 'Updating dashboard…'}</div>
            {loadError && <div role="alert" className="card text-danger">{loadError} <button className="btn btn-secondary" onClick={loadDashboardData}>Retry</button></div>}
            {loading && !bundle && (
                <div role="status">
                    <span className="sr-only">Loading dashboard…</span>
                    <div className="stats-grid" aria-hidden="true">
                        {Array.from({ length: 4 }, (_, index) => (
                            <div key={index} className="stat-card h-24 bg-concrete/30" />
                        ))}
                    </div>
                </div>
            )}
            {bundle && monthlyStats && (
                <div aria-busy={loading}>
            {/* Stats Grid -> Date Ledger Style */}
            <div className="stats-grid">
                <div className="stat-card">
                    <div className="stat-label">
                        <TrendingDown size={14} strokeWidth={2.5} /> MONTHLY EXPENSES
                    </div>
                    <div className="stat-value font-mono">
                        {formatCurrency(monthlyStats.totalExpenses)}
                    </div>
                    <div className={`stat-change font-mono ${expenseChange === null ? 'text-muted' : expenseChange > 0 ? 'text-danger' : 'text-success'}`}>
                        {expenseChange === null ? '—' : `${expenseChange > 0 ? '▲' : '▼'} ${Math.abs(expenseChange).toFixed(1)}% VS PREVIOUS`}
                    </div>
                </div>

                <div className="stat-card">
                    <div className="stat-label">
                        <TrendingUp size={14} strokeWidth={2.5} /> MONTHLY INCOME
                    </div>
                    <div className="stat-value font-mono">
                        {formatCurrency(monthlyStats.totalIncome)}
                    </div>
                    <div className={`stat-change font-mono ${incomeChange === null ? 'text-muted' : incomeChange >= 0 ? 'text-success' : 'text-danger'}`}>
                        {incomeChange === null ? '—' : `${incomeChange >= 0 ? '▲' : '▼'} ${Math.abs(incomeChange).toFixed(1)}% VS PREVIOUS`}
                    </div>
                </div>

                <div className="stat-card">
                    <div className="stat-label">
                        <PiggyBank size={14} strokeWidth={2.5} /> NET BALANCE
                    </div>
                    <div className={`stat-value font-mono ${balance >= 0 ? 'text-success' : 'text-danger'}`}>
                        {formatCurrency(balance)}
                    </div>
                    <div className="stat-change font-mono text-muted">
                        {monthlyStats.transactionCount} records found
                    </div>
                </div>

                <div className="stat-card border-none-right">
                    <div className="stat-label">
                        <CreditCard size={14} strokeWidth={2.5} /> DAILY AVERAGE
                    </div>
                    <div className="stat-value font-mono">
                        {formatCurrency(bundle.dailyAverage)}
                    </div>
                    <div className="stat-change font-mono text-muted">
                        PER DAY IN SELECTED MONTH
                    </div>
                </div>
            </div>

            {/* Charts Row */}
            <div className="grid-2">
                <div className="card">
                    <div className="card-header border-b pb-sm mb-xl">
                        <h2 className="font-display text-lg">CATEGORY DISTRIBUTION</h2>
                    </div>
                    <div className="chart-center-container">
                        {bundle.categoryBreakdown.length > 0 ? (
                            <Doughnut 
                                aria-label="Expense distribution by category"
                                data={doughnutData}
                                options={doughnutOptions}
                            />
                        ) : (
                            <div className="flex items-center justify-center h-full font-mono text-muted">NO DATA</div>
                        )}
                    </div>
                    {bundle.categoryBreakdown.length > 0 && (
                        <div className="mt-xl">
                            {bundle.categoryBreakdown.map((cat, i) => (
                                <div key={i} className="ledger-row font-mono">
                                    <div className="flex items-center gap-sm">
                                        <div className="color-indicator" style={{ background: cat.color }} />
                                        <span>{cat.label.toUpperCase()}</span>
                                    </div>
                                    <span>{formatCurrency(cat.value)}</span>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                {/* Trend Forecast Chart */}
                <div className="card">
                    <div className="card-header border-b pb-sm mb-xl">
                        <h2 className="font-display text-lg">6-MONTH TREND</h2>
                    </div>
                    <div className="chart-container" style={{ height: '260px' }}>
                        <Line aria-label="Six-month spending trend" data={lineData} options={lineOptions} />
                    </div>
                    <TrendDataTable points={bundle.monthlyTrend} />
                </div>
            </div>

            {/* Transaction Ledger */}
            <div className="card mt-2xl">
                <div className="card-header border-b pb-sm mb-xl">
                    <h2 className="font-display text-lg">
                        {monthlyStats.month === format(new Date(), 'yyyy-MM')
                            ? `CURRENT TRANSACTION LOG`
                            : `TRANSACTION ARCHIVE_${monthlyStats.month.replace('-', '_')}`}
                    </h2>
                    <span className="font-mono text-muted text-sm">
                        {bundle.transactions.length} records
                    </span>
                </div>
                <div className="transaction-list">
                    {bundle.transactions.length > 0 ? (
                        bundle.transactions.slice(0, RECENT_LIMIT).map(t => {
                            const category = categoryMap.get(t.categoryId);
                            return (
                                <div key={t.id} className="transaction-item">
                                    <div className="transaction-icon">
                                        {category?.icon || '📦'}
                                    </div>
                                    <div className="transaction-info">
                                        <div className="transaction-description">{t.description}</div>
                                        <div className="transaction-meta">
                                            {format(new Date(t.date), 'yyyy-MM-dd')} | {category?.name.toUpperCase()}
                                        </div>
                                    </div>
                                    <div className={`transaction-amount font-mono ${t.amount < 0 ? 'text-danger' : 'text-success'}`}>
                                        {formatSignedAmount(t.amount, /^[A-Z]{3}$/i.test(t.currency) ? t.currency : undefined)}
                                    </div>
                                </div>
                            );
                        })
                    ) : (
                        <div className="p-2xl text-center font-mono text-muted">
                            <p>No transactions this month.</p>
                            <button className="btn btn-secondary mt-md" onClick={onAddTransaction}>Add a transaction</button>
                        </div>
                    )}
                </div>
                {bundle.transactions.length > 0 && (
                    <a className="btn btn-secondary mt-md" href={hrefForPage('transactions')}>View all transactions</a>
                )}
            </div>
                </div>
            )}
        </div>
    );
});
