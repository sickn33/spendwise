import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Dashboard } from './Dashboard';
import { getDashboardBundle } from '../services/analytics';
import { formatCurrency } from '../utils/money';
import { format, subMonths } from 'date-fns';

vi.mock('../services/analytics', () => ({ getDashboardBundle: vi.fn() }));

vi.mock('react-chartjs-2', () => ({
    Doughnut: () => <div data-testid="mock-doughnut" />,
    Line: () => <div data-testid="mock-line" />,
}));

describe('Dashboard Component', () => {
    const mockMonthlyStats = {
        totalExpenses: 1250.50,
        totalIncome: 3000.00,
        transactionCount: 15,
        dailyAverage: 41.68
    };

    const mockCategoryBreakdown = [
        { label: 'CIBO', value: 450, color: '#0A1F3D' },
        { label: 'TRASPORTI', value: 120, color: '#D1D1D1' }
    ];

    const mockCategories = [
        { id: 1, name: 'CIBO', icon: '🍕', color: '#0A1F3D' },
        { id: 2, name: 'TRASPORTI', icon: '🚗', color: '#D1D1D1' }
    ];

    const mockTransactions = [
        { id: '1', description: 'Pranzo', amount: -25.50, date: new Date().toISOString(), categoryId: 1 }
    ];

    const now = new Date();
    const bundle = {
        summary: { ...mockMonthlyStats, month: format(now, 'yyyy-MM'), categoryBreakdown: {} },
        previousStats: { ...mockMonthlyStats, month: format(subMonths(now, 1), 'yyyy-MM'), categoryBreakdown: {} },
        categoryBreakdown: mockCategoryBreakdown,
        categories: mockCategories.map(category => ({ ...category, keywords: [], isDefault: false, isIncome: false })),
        transactions: mockTransactions.map(transaction => ({
            ...transaction,
            id: 1,
            date: now,
            details: '',
            currency: 'EUR',
            account: '',
            tags: [],
            isRecurring: false,
            isContabilized: false,
            createdAt: now,
            updatedAt: now
        })),
        dailyAverage: 41.68,
        monthlyTrend: [{ date: format(now, 'yyyy-MM'), value: 1250.50 }],
        dailyTrend: [],
        topExpenses: []
    };

    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(getDashboardBundle).mockResolvedValue(bundle);
    });

    it('renders the technical dashboard title', async () => {
        render(<Dashboard onAddTransaction={() => {}} />);
        expect(await screen.findByText(/CONTROL PANEL/i)).toBeInTheDocument();
    });

    it('displays monospaced stats correctly', async () => {
        render(<Dashboard onAddTransaction={() => {}} />);
        
        // Wait for stats to load
        await waitFor(() => {
            expect(screen.getByText(formatCurrency(1250.50), { selector: 'div' })).toBeInTheDocument();
            expect(screen.getByText(formatCurrency(3000))).toBeInTheDocument();
        });

        expect(screen.getByText(/MONTHLY EXPENSES/)).toBeInTheDocument();
        expect(screen.getByText(/MONTHLY INCOME/)).toBeInTheDocument();
    });

    it('uses one bundle per month and keeps the existing view mounted while switching', async () => {
        let finishLoad!: (value: typeof bundle) => void;
        vi.mocked(getDashboardBundle).mockResolvedValueOnce(bundle).mockImplementationOnce(() =>
            new Promise(resolve => { finishLoad = resolve; })
        );

        render(<Dashboard onAddTransaction={() => {}} />);
        const chart = await screen.findByTestId('mock-line');
        const prevButton = screen.getByRole('button', { name: 'Previous month' });
        fireEvent.click(prevButton);

        const previous = subMonths(now, 1);
        expect(getDashboardBundle).toHaveBeenNthCalledWith(1, now.getFullYear(), now.getMonth() + 1);
        expect(getDashboardBundle).toHaveBeenNthCalledWith(2, previous.getFullYear(), previous.getMonth() + 1);
        expect(screen.getByTestId('mock-line')).toBe(chart);
        expect(screen.getByRole('button', { name: 'Previous month' })).toBe(prevButton);
        finishLoad({ ...bundle, summary: { ...bundle.summary, month: format(previous, 'yyyy-MM') } });
        expect(await screen.findByText(/TRANSACTION ARCHIVE/)).toBeInTheDocument();
    });

    it('limits the transaction preview and exposes trend values and the full ledger', async () => {
        vi.mocked(getDashboardBundle).mockResolvedValue({
            ...bundle,
            transactions: Array.from({ length: 20 }, (_, id) => ({ ...bundle.transactions[0], id, description: `Row ${id + 1}` }))
        });
        render(<Dashboard onAddTransaction={() => {}} />);

        expect(await screen.findByText('Row 15')).toBeInTheDocument();
        expect(screen.queryByText('Row 16')).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'View all transactions' })).toHaveAttribute('href', expect.stringContaining('page=transactions'));
        const summary = screen.getByText('View trend data');
        summary.parentElement?.setAttribute('open', '');
        expect(screen.getByRole('table', { name: 'Monthly spending trend' })).toHaveTextContent(formatCurrency(1250.50));
    });

    it('renders the transaction ledger', async () => {
        render(<Dashboard onAddTransaction={() => {}} />);
        
        expect(await screen.findByText(/CURRENT TRANSACTION LOG/)).toBeInTheDocument();
        expect(screen.getByText('Pranzo')).toBeInTheDocument();
        // Matching across potential fragmentation and whitespace
        const amounts = screen.getAllByText(/€\s*25\.50/);
        expect(amounts.length).toBeGreaterThan(0);
    });

    it('renders category breakdown indicators in technical style', async () => {
        render(<Dashboard onAddTransaction={() => {}} />);
        
        expect(await screen.findByText(/CATEGORY DISTRIBUTION/)).toBeInTheDocument();
        const cats = screen.getAllByText(/CIBO/i);
        expect(cats.length).toBeGreaterThan(0);
        const totals = screen.getAllByText(/€\s*450\.00/);
        expect(totals.length).toBeGreaterThan(0);
    });

    it('shows a retryable error instead of empty financial data', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.mocked(getDashboardBundle).mockRejectedValueOnce(new Error('database unavailable'));
        render(<Dashboard onAddTransaction={() => {}} />);

        expect(await screen.findByRole('alert')).toHaveTextContent('Dashboard data could not be loaded');
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(await screen.findByTestId('mock-line')).toBeInTheDocument();
        consoleError.mockRestore();
    });
});
