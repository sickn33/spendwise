import '../services/chartConfig';
import { useState, useEffect, useCallback, useMemo, useRef, memo } from 'react';
import { useChartColors } from './Dashboard';
import { formatCurrency, formatSignedAmount, subtractAmounts } from '../utils/money';
import { getMonthlyComparison } from '../services/comparison';
import type { MonthlyComparisonData, CategoryComparison } from '../types';
import { Bar } from 'react-chartjs-2';
import {
    Chart as ChartJS,
    BarElement,
    CategoryScale,
    LinearScale,
    Tooltip,
    Legend,
    type ChartOptions
} from 'chart.js';
import { format, subMonths, addMonths, isSameMonth, parseISO } from 'date-fns';
import { enUS } from 'date-fns/locale';
import {
    ChevronLeft,
    ChevronRight,
    TrendingUp,
    TrendingDown,
    Minus,
    Download,
    Zap,
    Target,
    ArrowUp,
    ArrowDown,
    Sparkles,
    Calendar
} from 'lucide-react';

ChartJS.register(BarElement, CategoryScale, LinearScale, Tooltip, Legend);

export const MonthComparison = memo(function MonthComparison({ refreshKey = 0 }: { refreshKey?: number }) {
    const [data, setData] = useState<MonthlyComparisonData | null>(null);
    const [loading, setLoading] = useState(true);
    const [selectedMonth, setSelectedMonth] = useState(new Date());
    const [generating, setGenerating] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    const requestSequence = useRef(0);

    const loadComparison = useCallback(async () => {
        const requestId = ++requestSequence.current;
        setLoading(true);
        setLoadError(null);
        try {
            const comparison = await getMonthlyComparison(selectedMonth);
            if (requestId !== requestSequence.current) return;
            setData(comparison);
        } catch (error) {
            if (requestId !== requestSequence.current) return;
            console.error('Error loading comparison:', error);
            setLoadError('Comparison data could not be loaded.');
        } finally {
            if (requestId === requestSequence.current) setLoading(false);
        }
    }, [selectedMonth]);

    useEffect(() => {
        loadComparison();
    }, [loadComparison, refreshKey]);

    const goToPreviousMonth = useCallback(() => {
        setSelectedMonth(prev => subMonths(prev, 1));
    }, []);

    const goToNextMonth = useCallback(() => {
        setSelectedMonth(prev => {
            const next = addMonths(prev, 1);
            return next <= new Date() ? next : prev;
        });
    }, []);

    const goToCurrentMonth = useCallback(() => {
        setSelectedMonth(new Date());
    }, []);

    function getTrendIcon(trend: 'up' | 'down' | 'stable', isExpense: boolean = false) {
        if (trend === 'up') {
            return <TrendingUp size={16} className={isExpense ? 'text-danger' : 'text-success'} />;
        } else if (trend === 'down') {
            return <TrendingDown size={16} className={isExpense ? 'text-success' : 'text-danger'} />;
        }
        return <Minus size={16} className="text-muted" />;
    }

    function getTrendClass(trend: 'up' | 'down' | 'stable', isExpense: boolean = false): string {
        if (trend === 'up') {
            return isExpense ? 'negative' : 'positive';
        } else if (trend === 'down') {
            return isExpense ? 'positive' : 'negative';
        }
        return 'neutral';
    }

    function formatPercent(value: number, baseline: number): string {
        if (baseline === 0 || !Number.isFinite(baseline) || !Number.isFinite(value)) return '—';
        const sign = value > 0 ? '+' : '';
        return `${sign}${value.toFixed(1)}%`;
    }

    function getCategoryTrendBadge(cat: CategoryComparison) {
        const badges: Record<string, { label: string; class: string }> = {
            increased: { label: '📈', class: 'badge-warning' },
            decreased: { label: '📉', class: 'badge-success' },
            new: { label: '🆕', class: 'badge-info' },
            removed: { label: '❌', class: 'badge-muted' },
            stable: { label: '→', class: 'badge-neutral' }
        };
        return badges[cat.trend] || badges.stable;
    }

    const previousBalance = data ? subtractAmounts(data.previousMonth.totalIncome, data.previousMonth.totalExpenses) : 0;
    const displayedMonth = data ? parseISO(data.currentMonth.month) : selectedMonth;
    const displayedPreviousMonth = data ? parseISO(data.previousMonth.month) : subMonths(selectedMonth, 1);

    const generatePDF = useCallback(async () => {
        if (!data) return;
        setGenerating(true);

        try {
            const jsPDF = (await import('jspdf')).default;
            const pdf = new jsPDF();
            const margin = 20;
            let y = margin;

            // Title
            pdf.setFontSize(20);
            pdf.setTextColor(99, 102, 241);
            pdf.text('SpendWise - Monthly Comparison', margin, y);
            y += 12;

            // Months
            pdf.setFontSize(12);
            pdf.setTextColor(100, 100, 100);
            pdf.text(
                `${format(parseISO(data.previousMonth.month), 'MMMM yyyy', { locale: enUS })} vs ${format(parseISO(data.currentMonth.month), 'MMMM yyyy', { locale: enUS })}`,
                margin, y
            );
            y += 20;

            // Summary
            pdf.setFontSize(14);
            pdf.setTextColor(30, 30, 30);
            pdf.text('Change summary', margin, y);
            y += 10;

            pdf.setFontSize(10);
            pdf.setTextColor(60, 60, 60);

            const deltas = [
                { label: 'Income', value: data.deltas.income, baseline: data.previousMonth.totalIncome },
                { label: 'Expenses', value: data.deltas.expenses, baseline: data.previousMonth.totalExpenses },
                { label: 'Net Cash Flow', value: data.deltas.netChange, baseline: previousBalance }
            ];

            for (const d of deltas) {
                pdf.text(
                    `${d.label}: ${formatSignedAmount(d.value.amount)} (${formatPercent(d.value.percentage, d.baseline)})`,
                    margin, y
                );
                y += 7;
            }
            y += 10;

            // Category comparison
            pdf.setFontSize(14);
            pdf.setTextColor(30, 30, 30);
            pdf.text('Category comparison', margin, y);
            y += 10;

            pdf.setFontSize(9);
            for (const cat of data.categoryComparison.slice(0, 15)) {
                pdf.text(
                    `${cat.category.name}: ${formatCurrency(cat.current.amount)} (${formatSignedAmount(cat.delta.amount)}, ${formatPercent(cat.delta.percentage, cat.previous.amount)})`,
                    margin, y
                );
                y += 6;
                if (y > 270) {
                    pdf.addPage();
                    y = margin;
                }
            }

            // Footer
            pdf.setFontSize(8);
            pdf.setTextColor(150, 150, 150);
            pdf.text(`Generated on ${format(new Date(), 'dd/MM/yyyy HH:mm')}`, margin, 290);

            pdf.save(`spendwise_comparison_${data.currentMonth.month}.pdf`);
        } catch (error) {
            console.error('Error generating PDF:', error);
        } finally {
            setGenerating(false);
        }
    }, [data, previousBalance]);

    // Prepare chart data for dual bar comparison
    const chartData = useMemo(() => ({
        labels: data?.categoryComparison.slice(0, 8).map(c => c.category.name) ?? [],
        datasets: [
            {
                label: data ? format(parseISO(data.previousMonth.month), 'MMM', { locale: enUS }) : '',
                data: data?.categoryComparison.slice(0, 8).map(c => c.previous.amount) ?? [],
                backgroundColor: 'rgba(158, 158, 158, 0.5)',
                borderColor: 'rgba(158, 158, 158, 1)',
                borderWidth: 1,
                borderRadius: 4
            },
            {
                label: data ? format(parseISO(data.currentMonth.month), 'MMM', { locale: enUS }) : '',
                data: data?.categoryComparison.slice(0, 8).map(c => c.current.amount) ?? [],
                backgroundColor: 'rgba(99, 102, 241, 0.7)',
                borderColor: 'rgba(99, 102, 241, 1)',
                borderWidth: 1,
                borderRadius: 4
            }
        ]
    }), [data]);

    const { ticks, grid } = useChartColors();
    const chartOptions = useMemo<ChartOptions<'bar'>>(() => ({
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        indexAxis: 'y',
        plugins: {
            legend: { position: 'top', labels: { color: ticks } },
            tooltip: { callbacks: { label: item => `${item.dataset.label}: ${formatCurrency(item.parsed.x ?? 0)}` } }
        },
        scales: {
            x: { grid: { color: grid }, ticks: { color: ticks, callback: value => formatCurrency(Number(value)) } },
            y: { grid: { display: false }, ticks: { color: ticks } }
        }
    }), [ticks, grid]);

    const isCurrentMonth = isSameMonth(selectedMonth, new Date());
    const currentMonthName = format(selectedMonth, 'MMMM yyyy', { locale: enUS });
    const balance = data ? subtractAmounts(data.currentMonth.totalIncome, data.currentMonth.totalExpenses) : 0;

    return (
        <div>
            {/* Header */}
            <div className="page-header">
                <div>
                    <h1 className="page-title">Monthly Comparison</h1>
                    <p className="page-subtitle">
                        {format(displayedPreviousMonth, 'MMMM', { locale: enUS })} vs {format(displayedMonth, 'MMMM', { locale: enUS })}
                    </p>
                </div>
                <div className="header-controls">
                    {/* Month navigation */}
                    <div className="month-nav">
                        <button className="btn btn-ghost" onClick={goToPreviousMonth} aria-label="Previous month" title="Previous month">
                            <ChevronLeft size={20} />
                        </button>
                        <button
                            className="btn btn-ghost month-selector-btn"
                            onClick={goToCurrentMonth}
                        >
                            <Calendar size={16} />
                            {currentMonthName}
                        </button>
                        <button
                            className="btn btn-ghost"
                            onClick={goToNextMonth}
                            disabled={isCurrentMonth}
                            aria-label="Next month"
                            title="Next month"
                        >
                            <ChevronRight size={20} />
                        </button>
                    </div>

                    <button
                        className="btn btn-primary"
                        onClick={generatePDF}
                        disabled={generating || loading || !!loadError || !data}
                    >
                        <Download size={16} />
                        {generating ? 'Generating...' : 'PDF'}
                    </button>
                </div>
            </div>

            <div role="status">{loading && (data ? 'Updating comparison…' : 'Loading comparison…')}</div>
            {loadError && <div role="alert" className="card text-danger">{loadError} <button className="btn btn-secondary" onClick={loadComparison}>Retry</button></div>}
            {data && (
                <div aria-busy={loading}>
                    {/* Summary Cards */}
                    <div className="stats-grid">
                        {/* Income Delta */}
                        <div className="card stat-card">
                            <div className="stat-label">
                                <TrendingUp size={16} />
                                Income
                            </div>
                            <div className="stat-value text-success">
                                {formatCurrency(data.currentMonth.totalIncome)}
                            </div>
                            <div className={`stat-trend ${getTrendClass(data.deltas.income.trend)}`}>
                                {getTrendIcon(data.deltas.income.trend)}
                                <span>{formatPercent(data.deltas.income.percentage, data.previousMonth.totalIncome)}</span>
                                <span className="text-muted">
                                    ({formatSignedAmount(data.deltas.income.amount)})
                                </span>
                            </div>
                        </div>

                        {/* Expenses Delta */}
                        <div className="card stat-card">
                            <div className="stat-label">
                                <TrendingDown size={16} />
                                Expenses
                            </div>
                            <div className="stat-value text-danger">
                                {formatCurrency(data.currentMonth.totalExpenses)}
                            </div>
                            <div className={`stat-trend ${getTrendClass(data.deltas.expenses.trend, true)}`}>
                                {getTrendIcon(data.deltas.expenses.trend, true)}
                                <span>{formatPercent(data.deltas.expenses.percentage, data.previousMonth.totalExpenses)}</span>
                                <span className="text-muted">
                                    ({formatSignedAmount(data.deltas.expenses.amount)})
                                </span>
                            </div>
                        </div>

                        {/* Net Change */}
                        <div className="card stat-card">
                            <div className="stat-label">
                                <Target size={16} />
                                Balance
                            </div>
                            <div className={`stat-value ${balance >= 0 ? 'text-success' : 'text-danger'}`}>
                                {formatSignedAmount(balance)}
                            </div>
                            <div className={`stat-trend ${getTrendClass(data.deltas.netChange.trend)}`}>
                                {getTrendIcon(data.deltas.netChange.trend)}
                                <span>{formatPercent(data.deltas.netChange.percentage, previousBalance)}</span>
                            </div>
                        </div>

                        {/* Spending Velocity */}
                        <div className="card stat-card">
                            <div className="stat-label">
                                <Zap size={16} />
                                Velocity
                            </div>
                            <div className="stat-value">
                                {formatCurrency(data.metrics.spendingVelocity.currentPace, 'EUR', { maximumFractionDigits: 0 })}<span className="stat-unit">/day</span>
                            </div>
                            <div className={`stat-trend ${data.metrics.spendingVelocity.currentPace <= data.metrics.spendingVelocity.previousPace ? 'positive' : 'negative'}`}>
                                {data.metrics.spendingVelocity.currentPace <= data.metrics.spendingVelocity.previousPace
                                    ? <ArrowDown size={14} />
                                    : <ArrowUp size={14} />
                                }
                                <span>vs {formatCurrency(data.metrics.spendingVelocity.previousPace, 'EUR', { maximumFractionDigits: 0 })}/day prev.</span>
                            </div>
                        </div>
                    </div>

                    {/* Insights Section */}
                    {data.insights.length > 0 && (
                        <div className="card mt-lg">
                            <div className="card-header">
                            <h3 className="card-title card-title-with-icon">
                                    <Sparkles size={18} />
                                    Insights
                            </h3>
                        </div>
                        <div className="insights-grid">
                            {data.insights.map((insight, i) => (
                                <div key={i} className={`insight-card ${insight.type}`}>
                                    <span className="insight-icon">{insight.icon}</span>
                                    <div className="insight-content">
                                        <div className="insight-title">
                                            {insight.title.en}
                                        </div>
                                        <div className="insight-description">
                                            {insight.description.en}
                                        </div>
                                        </div>
                                        <span className={`impact-badge ${insight.impact}`}>
                                            {insight.impact.toUpperCase()}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Charts */}
                    <div className="card mt-lg">
                        <div className="card-header">
                            <h3 className="card-title">
                                Category Comparison Chart
                            </h3>
                        </div>
                        <div className="chart-container chart-container-lg">
                            <Bar aria-label="Category spending comparison" data={chartData} options={chartOptions} />
                        </div>
                    </div>

                    {/* Category Comparison Table */}
                    <div className="card mt-lg">
                        <div className="card-header">
                            <h3 className="card-title">
                                Category Comparison Table
                            </h3>
                        </div>
                        <div className="overflow-x-auto">
                            <table className="comparison-table">
                                <thead>
                                    <tr>
                                        <th className="text-left">#</th>
                                        <th className="text-left">
                                            Category
                                        </th>
                                        <th className="text-right">
                                            {format(displayedMonth, 'MMM', { locale: enUS })}
                                        </th>
                                        <th className="text-right">
                                            {format(displayedPreviousMonth, 'MMM', { locale: enUS })}
                                        </th>
                                        <th className="text-right">Δ</th>
                                        <th className="text-center">Trend</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {data.categoryComparison.map((cat, i) => {
                                        const badge = getCategoryTrendBadge(cat);
                                        const rankChange = cat.rank.change;
                                        const deltaColorClass = cat.delta.amount > 0 ? 'text-danger' : cat.delta.amount < 0 ? 'text-success' : 'text-muted';
                                        return (
                                            <tr key={i}>
                                                <td>
                                                    <div className="rank-display">
                                                        <span className="font-semibold">{cat.rank.current}</span>
                                                        {rankChange > 0 && <ArrowUp size={12} className="text-success" />}
                                                        {rankChange < 0 && <ArrowDown size={12} className="text-danger" />}
                                                    </div>
                                                </td>
                                                <td>
                                                    <div className="category-cell">
                                                        <span className="category-icon">{cat.category.icon}</span>
                                                        <span>{cat.category.name}</span>
                                                    </div>
                                                </td>
                                                <td className="text-right table-cell-numeric font-semibold">
                                                    {formatCurrency(cat.current.amount)}
                                                </td>
                                                <td className="text-right table-cell-numeric text-muted">
                                                    {formatCurrency(cat.previous.amount)}
                                                </td>
                                                <td className={`text-right table-cell-numeric font-medium ${deltaColorClass}`}>
                                                    {formatSignedAmount(cat.delta.amount)}
                                                    <br />
                                                    <span className="delta-percentage">
                                                        {formatPercent(cat.delta.percentage, cat.previous.amount)}
                                                    </span>
                                                </td>
                                                <td className="text-center">
                                                    <span className="trend-badge">{badge.label}</span>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    {/* ML Prediction Card */}
                    {data.prediction && (
                        <div className="card prediction-card">
                            <div className="card-header">
                                <h3 className="card-title card-title-with-icon">
                                    🔮 Next Month Prediction
                                    <span className="ml-badge">ML</span>
                                </h3>
                            </div>
                            <div className="prediction-grid">
                                <div>
                                    <div className="prediction-label">
                                        Predicted Expenses
                                    </div>
                                    <div className="prediction-value">
                                        {formatCurrency(data.prediction.predictedExpenses)}
                                    </div>
                                </div>
                                <div>
                                    <div className="prediction-label">
                                        Predicted Income
                                    </div>
                                    <div className="prediction-value text-success">
                                        {formatCurrency(data.prediction.predictedIncome)}
                                    </div>
                                </div>
                                <div>
                                    <div className="prediction-label">
                                        Confidence
                                    </div>
                                    <div className={`prediction-value ${data.prediction.confidence > 0.7 ? 'text-success' : data.prediction.confidence > 0.5 ? 'text-warning' : 'text-danger'}`}>
                                        {(data.prediction.confidence * 100).toFixed(0)}%
                                    </div>
                                </div>
                            </div>
                            {data.prediction.riskFactors.length > 0 && (
                                <div className="risk-factors">
                                    <div className="risk-factors-label">
                                        Risk factors:
                                    </div>
                                    <ul className="risk-factors-list">
                                        {data.prediction.riskFactors.map((rf, i) => (
                                            <li key={i}>{rf.en}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Peak Day Info */}
                    <div className="grid-2 mt-lg">
                        <div className="card">
                            <div className="card-header">
                                <h3 className="card-title">
                                    📅 Peak Day - {format(displayedMonth, 'MMM', { locale: enUS })}
                                </h3>
                            </div>
                            <div className="peak-day-content">
                                {data.metrics.biggestExpenseDay.current ? (
                                    <>
                                        <div className="peak-day-date">
                                            {format(new Date(data.metrics.biggestExpenseDay.current.date), 'd MMMM', { locale: enUS })}
                                        </div>
                                        <div className="peak-day-amount">
                                            {formatCurrency(data.metrics.biggestExpenseDay.current.amount)}
                                        </div>
                                        <div className="peak-day-transactions">
                                            {data.metrics.biggestExpenseDay.current.transactions} transactions
                                        </div>
                                    </>
                                ) : (
                                    <div className="text-muted">
                                        No data
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="card">
                            <div className="card-header">
                                <h3 className="card-title">
                                    📅 Peak Day - {format(displayedPreviousMonth, 'MMM', { locale: enUS })}
                                </h3>
                            </div>
                            <div className="peak-day-content">
                                {data.metrics.biggestExpenseDay.previous ? (
                                    <>
                                        <div className="peak-day-date">
                                            {format(new Date(data.metrics.biggestExpenseDay.previous.date), 'd MMMM', { locale: enUS })}
                                        </div>
                                        <div className="peak-day-amount">
                                            {formatCurrency(data.metrics.biggestExpenseDay.previous.amount)}
                                        </div>
                                        <div className="peak-day-transactions">
                                            {data.metrics.biggestExpenseDay.previous.transactions} transactions
                                        </div>
                                    </>
                                ) : (
                                    <div className="text-muted">
                                        No data
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
});
