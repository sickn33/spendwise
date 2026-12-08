import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Reports } from './Reports';
import { getReportsBundle } from '../services/analytics';

const pdf = vi.hoisted(() => ({
    page: 1,
    entries: [] as Array<{ page: number; text: string }>,
    splitTextToSize: vi.fn(),
    save: vi.fn(),
}));

vi.mock('jspdf', () => ({
    default: class {
        internal = { pageSize: { getWidth: () => 210, getHeight: () => 180 } };
        setFontSize() {}
        setTextColor() {}
        line() {}
        addPage() { pdf.page++; }
        getNumberOfPages() { return pdf.page; }
        setPage(page: number) { pdf.page = page; }
        text(text: string) { pdf.entries.push({ page: pdf.page, text }); }
        splitTextToSize(text: string, width: number) { return pdf.splitTextToSize(text, width); }
        save(filename: string) { pdf.save(filename); }
    }
}));

vi.mock('../services/analytics', () => ({ getReportsBundle: vi.fn() }));

vi.mock('react-chartjs-2', () => ({
    Bar: () => <div data-testid="bar-chart">Bar Chart</div>,
    Doughnut: () => <div data-testid="doughnut-chart">Doughnut Chart</div>,
    Line: () => <div data-testid="line-chart">Line Chart</div>,
}));

const report = {
    dateRange: { from: new Date(2026, 0, 1), to: new Date(2026, 0, 31) },
    totalIncome: 150,
    totalExpenses: 50,
    netChange: 100,
    categoryBreakdown: [{
        category: { id: 1, name: 'Alimentari', icon: '🛒', isIncome: false, color: '#FF5733', keywords: [], isDefault: false },
        amount: 50,
        percentage: 100,
        transactionCount: 1
    }],
    topExpenses: [],
    monthlyTrend: [{ date: '2026-01', value: 50 }],
    dailyTrend: []
};

describe('Reports Component', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(getReportsBundle).mockResolvedValue(report);
    });

    it('renders reports with structural layout', async () => {
        render(<Reports />);
        
        await waitFor(() => {
            expect(screen.getByText('MONTHLY REPORT')).toBeInTheDocument();
        });

        // Check for structural grid layout
        expect(await screen.findByTestId('doughnut-chart')).toBeInTheDocument();
        // Check for new technical labels
        expect(screen.getByText('EXPENSES BY CATEGORY')).toBeInTheDocument();
    });

    it('renders date filters with utility style', async () => {
        render(<Reports />);
        
        await waitFor(() => {
            expect(screen.getByText('MONTHLY REPORT')).toBeInTheDocument();
            // Check for select element
            expect(screen.getByRole('combobox')).toBeInTheDocument();
            expect(screen.getByText('Current month')).toBeInTheDocument();
        });
    });

    it('keeps the period selector and chart mounted while updating', async () => {
        let finishLoad!: (value: typeof report) => void;
        vi.mocked(getReportsBundle).mockResolvedValueOnce(report).mockImplementationOnce(() =>
            new Promise(resolve => { finishLoad = resolve; })
        );
        render(<Reports />);
        const chart = await screen.findByTestId('bar-chart');
        const period = screen.getByRole('combobox', { name: 'Select period' });
        fireEvent.change(period, { target: { value: '3months' } });
        expect(screen.getByRole('combobox', { name: 'Select period' })).toBe(period);
        expect(screen.getByTestId('bar-chart')).toBe(chart);
        expect(screen.getByRole('status')).toHaveTextContent('Updating report');
        finishLoad({ ...report, monthlyTrend: [{ date: '2026-02', value: 75 }] });
        await waitFor(() => expect(screen.getByRole('status')).toBeEmptyDOMElement());
        const summary = screen.getByText('View trend data');
        summary.parentElement?.setAttribute('open', '');
        expect(screen.getByRole('table', { name: 'Monthly spending trend' })).toHaveTextContent('February 2026');
    });

    it('wraps PDF descriptions and repeats headers on continuation pages', async () => {
        pdf.page = 1;
        pdf.entries.length = 0;
        const lines = Array.from({ length: 50 }, (_, index) => `Description line ${index + 1}`);
        const description = lines.join(' ');
        pdf.splitTextToSize.mockImplementation((text: string) => text.includes(description) ? lines : [text]);
        const date = new Date(2026, 0, 5);
        vi.mocked(getReportsBundle).mockResolvedValue({
            ...report,
            topExpenses: [{
                id: 1, date, description, details: '', amount: -50, currency: 'EUR', categoryId: 1,
                tags: [], isRecurring: false, account: '', isContabilized: false, createdAt: date, updatedAt: date
            }]
        });

        render(<Reports />);
        await screen.findByTestId('bar-chart');
        fireEvent.click(screen.getByRole('button', { name: 'Export PDF' }));
        await waitFor(() => expect(pdf.save).toHaveBeenCalledTimes(1));

        expect(pdf.splitTextToSize).toHaveBeenCalledWith(expect.stringContaining(description), expect.any(Number));
        expect(pdf.entries.some(({ text }) => text.startsWith('Net Cash Flow:'))).toBe(true);
        const first = pdf.entries.findIndex(({ text }) => text === lines[0]);
        const last = pdf.entries.findIndex(({ text }) => text === lines[lines.length - 1]);
        expect(last).toBeGreaterThan(first);
        expect(pdf.entries[last].page).toBeGreaterThan(pdf.entries[first].page);
        for (let page = pdf.entries[first].page; page <= pdf.entries[last].page; page++) {
            expect(pdf.entries).toContainEqual({ page, text: 'Date / Description' });
            expect(pdf.entries).toContainEqual({ page, text: 'Amount' });
        }
    });

    it('shows a retryable error when report data cannot be read', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.mocked(getReportsBundle).mockRejectedValueOnce(new Error('database unavailable'));
        render(<Reports />);

        expect(await screen.findByRole('alert')).toHaveTextContent('Report data could not be loaded');
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(await screen.findByTestId('bar-chart')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(getReportsBundle).toHaveBeenCalledTimes(2);
        consoleError.mockRestore();
    });
});
