import '../services/chartConfig';
import { useState, useEffect, useMemo, useCallback, useRef, memo } from 'react';
import { getReportsBundle } from '../services/analytics';
import { formatCurrency, formatSignedAmount } from '../utils/money';
import { TrendDataTable, useChartColors } from './Dashboard';
import { Doughnut, Bar } from 'react-chartjs-2';
import { Chart as ChartJS, ArcElement, BarElement, CategoryScale, LinearScale, Tooltip, Legend, type ChartOptions } from 'chart.js';
import { startOfMonth, endOfMonth, subMonths, format } from 'date-fns';
import { enUS } from 'date-fns/locale';
import { Download, TrendingUp, TrendingDown, DollarSign } from 'lucide-react';

ChartJS.register(ArcElement, BarElement, CategoryScale, LinearScale, Tooltip, Legend);

export const Reports = memo(function Reports({ refreshKey = 0 }: { refreshKey?: number }) {
    const [reportData, setReportData] = useState<Awaited<ReturnType<typeof getReportsBundle>> | null>(null);
    const [loading, setLoading] = useState(true);
    const [dateRange, setDateRange] = useState<'month' | '3months' | 'year'>('month');
    const [generating, setGenerating] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    const requestSequence = useRef(0);

    const loadReport = useCallback(async () => {
        const requestId = ++requestSequence.current;
        setLoading(true);
        setLoadError(null);
        try {
            const now = new Date();
            let startDate: Date;

            switch (dateRange) {
                case 'month':
                    startDate = startOfMonth(now);
                    break;
                case '3months':
                    startDate = startOfMonth(subMonths(now, 2));
                    break;
                case 'year':
                    startDate = new Date(now.getFullYear(), 0, 1);
                    break;
            }

            const report = await getReportsBundle(startDate, endOfMonth(now));
            if (requestId === requestSequence.current) setReportData(report);
        } catch (error) {
            if (requestId !== requestSequence.current) return;
            console.error('Error loading report:', error);
            setLoadError('Report data could not be loaded.');
        } finally {
            if (requestId === requestSequence.current) setLoading(false);
        }
    }, [dateRange]);

    useEffect(() => {
        loadReport();
    }, [loadReport, refreshKey]);

    const generatePDF = useCallback(async () => {
        if (!reportData) return;

        setGenerating(true);
        try {
            const jsPDF = (await import('jspdf')).default;
            const pdf = new jsPDF();
            const margin = 20;
            let y = margin;

            // Title
            pdf.setFontSize(24);
            pdf.setTextColor(99, 102, 241);
            pdf.text('SpendWise Reports', margin, y);
            y += 15;

            // Date range
            pdf.setFontSize(12);
            pdf.setTextColor(100, 100, 100);
            pdf.text(
                `${format(reportData.dateRange.from, 'd MMM yyyy', { locale: enUS })} - ${format(reportData.dateRange.to, 'd MMM yyyy', { locale: enUS })}`,
                margin, y
            );
            y += 20;

            // Summary
            pdf.setFontSize(16);
            pdf.setTextColor(30, 30, 30);
            pdf.text('Summary', margin, y);
            y += 10;

            pdf.setFontSize(12);
            pdf.setTextColor(60, 60, 60);
            pdf.text(`Total Income: ${formatCurrency(reportData.totalIncome)}`, margin, y);
            y += 8;
            pdf.text(`Total Expenses: ${formatCurrency(reportData.totalExpenses)}`, margin, y);
            y += 8;
            pdf.text(`Net Cash Flow: ${formatCurrency(reportData.netChange)}`, margin, y);
            y += 20;

            const right = pdf.internal.pageSize.getWidth() - margin;
            const bottom = pdf.internal.pageSize.getHeight() - 25;
            const lineHeight = 5;

            function drawTable(title: string, textHeading: string) {
                if (y + 22 > bottom) {
                    pdf.addPage();
                    y = margin;
                }
                pdf.setFontSize(16);
                pdf.setTextColor(30, 30, 30);
                pdf.text(title, margin, y);
                y += 8;
                pdf.setFontSize(10);
                pdf.text(textHeading, margin, y);
                pdf.text('Amount', right, y, { align: 'right' });
                pdf.line(margin, y + 2, right, y + 2);
                y += 8;
            }

            function drawRow(text: string, amount: string, repeatHeader: () => void) {
                const lines: string[] = pdf.splitTextToSize(text, right - margin - 42);
                for (const [index, line] of lines.entries()) {
                    if (y + lineHeight > bottom) {
                        pdf.addPage();
                        y = margin;
                        repeatHeader();
                    }
                    pdf.text(line, margin, y);
                    if (index === 0) pdf.text(amount, right, y, { align: 'right' });
                    y += lineHeight;
                }
                y += 2;
            }

            const categoryHeader = () => drawTable('Expenses by Category', 'Category');
            categoryHeader();
            for (const item of reportData.categoryBreakdown.slice(0, 10)) {
                drawRow(
                    `${item.category.name} (${item.percentage.toFixed(1)}%)`,
                    formatCurrency(item.amount),
                    categoryHeader
                );
            }

            y += 10;
            const expensesHeader = () => drawTable('Top 10 Expenses', 'Date / Description');
            expensesHeader();
            for (const transaction of reportData.topExpenses.slice(0, 10)) {
                drawRow(
                    `${format(new Date(transaction.date), 'dd/MM/yyyy')}  ${transaction.description}`,
                    formatCurrency(Math.abs(transaction.amount), /^[A-Z]{3}$/i.test(transaction.currency) ? transaction.currency : undefined),
                    expensesHeader
                );
            }

            // Footer
            pdf.setFontSize(8);
            pdf.setTextColor(150, 150, 150);
            for (let page = 1; page <= pdf.getNumberOfPages(); page++) {
                pdf.setPage(page);
                pdf.text(`Generated on ${format(new Date(), 'dd/MM/yyyy HH:mm')}`, margin, bottom + 15);
            }

            // Save
            pdf.save(`spendwise_report_${format(new Date(), 'yyyy-MM-dd')}.pdf`);
        } catch (error) {
            console.error('Error generating PDF:', error);
        } finally {
            setGenerating(false);
        }
    }, [reportData]);

    const categoryMap = useMemo(
        () => new Map(reportData?.categoryBreakdown.map(({ category }) => [category.id, category])),
        [reportData]
    );

    const doughnutData = useMemo(() => ({
        labels: reportData?.categoryBreakdown.slice(0, 6).map(c => c.category.name) ?? [],
        datasets: [{
            data: reportData?.categoryBreakdown.slice(0, 6).map(c => c.amount) ?? [],
            backgroundColor: reportData?.categoryBreakdown.slice(0, 6).map(c => c.category.color) ?? [],
            borderColor: 'transparent',
            borderWidth: 0
        }]
    }), [reportData]);

    const barData = useMemo(() => ({
        labels: reportData?.monthlyTrend.map(d => d.date) ?? [],
        datasets: [{
            label: 'Expenses',
            data: reportData?.monthlyTrend.map(d => d.value) ?? [],
            backgroundColor: 'rgba(99, 102, 241, 0.8)',
            borderRadius: 8
        }]
    }), [reportData]);

    const { ticks, grid } = useChartColors();
    const barOptions = useMemo<ChartOptions<'bar'>>(() => ({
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

    const doughnutOptions = useMemo<ChartOptions<'doughnut'>>(() => ({
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
            legend: { display: false },
            tooltip: { callbacks: { label: item => `${item.label}: ${formatCurrency(item.parsed)}` } }
        }
    }), []);

    const handleDateRangeChange = useCallback((e: React.ChangeEvent<HTMLSelectElement>) => {
        setDateRange(e.target.value as typeof dateRange);
    }, []);

    return (
        <div className="space-y-lg">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div>
                    <h1 className="text-xl font-bold tracking-tight">MONTHLY REPORT</h1>
                    <p className="text-xs font-mono text-muted uppercase tracking-wider mt-1">
                        FINANCIAL ANALYSIS
                    </p>
                </div>
                <div className="flex items-center gap-sm">
                    <select
                        className="bg-paper text-ink border border-border p-xs font-mono text-xs uppercase focus:outline-none focus:border-ink appearance-none pl-2 pr-8"
                        style={{ backgroundImage: 'none' }}
                        value={dateRange}
                        onChange={handleDateRangeChange}
                        aria-label="Select period"
                    >
                        <option value="month">Current month</option>
                        <option value="3months">Last 3 months</option>
                        <option value="year">Current year</option>
                    </select>
                    <button
                        className="btn btn-primary flex items-center gap-xs text-xs uppercase tracking-wider"
                        onClick={generatePDF}
                        disabled={generating || loading || !!loadError || !reportData}
                    >
                        <Download size={14} />
                        {generating ? 'Generating...' : 'Export PDF'}
                    </button>
                </div>
            </div>

            <div role="status">{loading && (reportData ? 'Updating report…' : 'Loading report…')}</div>
            {loadError && <div role="alert" className="card text-danger">{loadError} <button className="btn btn-secondary" onClick={loadReport}>Retry</button></div>}
            {reportData && (
                <div className="space-y-lg" aria-busy={loading}>
                    <p className="text-sm text-muted">
                        {format(reportData.dateRange.from, 'd MMM yyyy')} – {format(reportData.dateRange.to, 'd MMM yyyy')}
                    </p>
            {/* Financial Summary */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-md">
                <div className="bg-paper structural-border p-md">
                    <div className="flex items-center gap-xs text-tiny font-mono uppercase text-muted mb-xs">
                        <TrendingUp size={14} />
                        INCOME
                    </div>
                    <div className="text-2xl font-mono font-bold tracking-tight text-success">
                        {formatCurrency(reportData.totalIncome)}
                    </div>
                </div>

                <div className="bg-paper structural-border p-md">
                    <div className="flex items-center gap-xs text-tiny font-mono uppercase text-muted mb-xs">
                        <TrendingDown size={14} />
                        EXPENSES
                    </div>
                    <div className="text-2xl font-mono font-bold tracking-tight text-danger">
                        {formatCurrency(reportData.totalExpenses)}
                    </div>
                </div>

                <div className="bg-paper structural-border p-md">
                    <div className="flex items-center gap-xs text-tiny font-mono uppercase text-muted mb-xs">
                        <DollarSign size={14} />
                        NET
                    </div>
                    <div className={`text-2xl font-mono font-bold tracking-tight ${reportData.netChange >= 0 ? 'text-success' : 'text-danger'}`}>
                        {formatSignedAmount(reportData.netChange)}
                    </div>
                </div>
            </div>

            {/* Charts Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-md">
                <div className="bg-paper structural-border p-md">
                    <h3 className="text-xs font-mono uppercase text-muted mb-md tracking-wider">EXPENSES BY CATEGORY</h3>
                    <div className="h-[280px] w-full">
                        <Doughnut
                            aria-label="Report expenses by category"
                            data={doughnutData}
                            options={doughnutOptions}
                        />
                    </div>
                </div>

                <div className="bg-paper structural-border p-md">
                    <h3 className="text-xs font-mono uppercase text-muted mb-md tracking-wider">MONTHLY TREND</h3>
                    <div className="h-[280px] w-full">
                        <Bar aria-label="Report monthly trend" data={barData} options={barOptions} />
                    </div>
                    <TrendDataTable points={reportData.monthlyTrend} />
                </div>
            </div>

            {/* Category Breakdown Table */}
                <div className="bg-paper structural-border overflow-hidden">
                <div className="p-md border-b border-border">
                    <h3 className="text-xs font-mono uppercase text-muted tracking-wider">CATEGORY DETAILS</h3>
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full">
                        <thead className="bg-concrete/20">
                            <tr>
                                <th className="text-left p-sm text-tiny font-mono uppercase text-muted font-normal">CATEGORY</th>
                                <th className="text-right p-sm text-tiny font-mono uppercase text-muted font-normal">AMOUNT</th>
                                <th className="text-right p-sm text-tiny font-mono uppercase text-muted font-normal">%</th>
                                <th className="text-right p-sm text-tiny font-mono uppercase text-muted font-normal">TX</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                            {reportData.categoryBreakdown.map((item, i) => (
                                <tr key={i} className="hover:bg-concrete/10 transition-colors">
                                    <td className="p-sm">
                                        <div className="flex items-center gap-sm">
                                            <span>{item.category.icon}</span>
                                            <span className="font-medium text-sm">{item.category.name}</span>
                                        </div>
                                    </td>
                                    <td className="text-right p-sm font-mono text-sm font-bold">
                                        {formatCurrency(item.amount)}
                                    </td>
                                    <td className="text-right p-sm font-mono text-sm text-muted">
                                        {item.percentage.toFixed(1)}%
                                    </td>
                                    <td className="text-right p-sm font-mono text-sm text-muted">
                                        {item.transactionCount}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Top Expenses */}
            <div className="bg-paper structural-border overflow-hidden">
                <div className="p-md border-b border-border">
                    <h3 className="text-xs font-mono uppercase text-muted tracking-wider">TOP 10 EXPENSES</h3>
                </div>
                <div className="divide-y divide-border">
                    {reportData.topExpenses.map((t, i) => {
                        const category = categoryMap.get(t.categoryId);
                        return (
                            <div key={i} className="flex items-center justify-between p-sm hover:bg-concrete/10 transition-colors">
                                <div className="flex items-center gap-md">
                                    <span className="font-mono text-xs text-muted w-6">#{i + 1}</span>
                                    <div className="flex flex-col">
                                        <span className="font-medium text-sm">{t.description}</span>
                                        <span className="text-xs text-muted">
                                            {format(new Date(t.date), 'd MMM', { locale: enUS })} • {category?.name}
                                        </span>
                                    </div>
                                </div>
                                <div className="font-mono text-sm font-bold text-danger">
                                    {formatCurrency(t.amount, /^[A-Z]{3}$/i.test(t.currency) ? t.currency : undefined)}
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>
                </div>
            )}
        </div>
    );
});
