import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BudgetManager } from './BudgetManager';
import { addBudget, deleteBudget, getBudgets, getCategories, updateBudget } from '../db/database';

import { getCategorySpendMap } from '../services/analytics';
import { formatCurrency } from '../utils/money';
import type { Budget, Category } from '../types';

vi.mock('../services/analytics', () => ({ getCategorySpendMap: vi.fn() }));
vi.mock('../db/database', () => ({
    getBudgets: vi.fn(),
    getCategories: vi.fn(),
    addBudget: vi.fn(),
    updateBudget: vi.fn(),
    deleteBudget: vi.fn(),
}));

const stamp = new Date(2026, 0, 1);
const mockBudgets: Budget[] = [
    { id: 1, categoryId: 1, amount: 200, period: 'monthly', createdAt: stamp, updatedAt: stamp }
];

const mockCategories: Category[] = [
    { id: 1, name: 'Alimentari', icon: '🛒', isIncome: false, color: '#FF5733', keywords: [], isDefault: false },
];

describe('BudgetManager Component', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getBudgets).mockResolvedValue(mockBudgets);
        vi.mocked(getCategories).mockResolvedValue(mockCategories);
        vi.mocked(getCategorySpendMap).mockResolvedValue(new Map([[1, 50]]));
    });

    afterEach(() => vi.useRealTimers());

    it('renders budget cards with spec sheet styling', async () => {
        render(<BudgetManager />);
        
        await waitFor(() => {
            expect(screen.getByText('Alimentari')).toBeInTheDocument();
        });

        // Check for structural border class on card
        const card = screen.getByText('Alimentari').closest('.structural-border');
        expect(card).toBeInTheDocument();
        
        // Check for technical labels
        expect(screen.getByText('SPENT')).toBeInTheDocument();
        expect(screen.getByText('BUDGET')).toBeInTheDocument();
    });

    it('displays correct progress calculation', async () => {
        render(<BudgetManager />);
        
        await waitFor(() => {
            expect(screen.getByText(formatCurrency(50))).toBeInTheDocument(); // Spent
            expect(screen.getByText(formatCurrency(200))).toBeInTheDocument(); // Budget
        });
    });

    it('shares each period read and projects from calendar days across a month boundary', async () => {
        vi.setSystemTime(new Date(2026, 0, 2, 13));
        vi.mocked(getBudgets).mockResolvedValue([
            { ...mockBudgets[0], amount: 0.3 },
            { ...mockBudgets[0], id: 2, categoryId: 2, amount: 100, period: 'weekly' },
            { ...mockBudgets[0], id: 3, categoryId: 3, amount: 100, period: 'weekly' },
        ]);
        vi.mocked(getCategories).mockResolvedValue([
            ...mockCategories,
            { ...mockCategories[0], id: 2, name: 'Travel' },
            { ...mockCategories[0], id: 3, name: 'Bills' },
        ]);
        vi.mocked(getCategorySpendMap)
            .mockResolvedValueOnce(new Map([[1, 0.1 + 0.2]]))
            .mockResolvedValueOnce(new Map([[2, 80], [3, 10]]));

        render(<BudgetManager />);
        const travel = (await screen.findByText('Travel')).closest('.structural-border') as HTMLElement;
        expect(within(travel).getByText('weekly')).toBeInTheDocument();
        expect(within(travel).getByText('REMAINING ' + formatCurrency(20))).toBeInTheDocument();
        expect(within(travel).getByText(/Projected overrun/)).toHaveTextContent(formatCurrency(112));
        const groceries = screen.getByText('Alimentari').closest('.structural-border') as HTMLElement;
        expect(within(groceries).getByText('REMAINING ' + formatCurrency(0))).toBeInTheDocument();
        expect(screen.getByText(/On track/)).toHaveTextContent(formatCurrency(14));
        expect(getCategorySpendMap).toHaveBeenCalledTimes(2);
        expect(getCategorySpendMap).toHaveBeenCalledWith(new Date(2026, 0, 1), new Date(2026, 0, 31, 23, 59, 59, 999));
        expect(getCategorySpendMap).toHaveBeenCalledWith(new Date(2025, 11, 29), new Date(2026, 0, 4, 23, 59, 59, 999));
    });

    it('shows specific empty state when no budgets', async () => {
        vi.mocked(getBudgets).mockResolvedValue([]);
        render(<BudgetManager />);
        
        await waitFor(() => {
            expect(screen.getByText('NO ACTIVE BUDGET')).toBeInTheDocument();
        });
    });

    it('creates a positive budget from the empty state', async () => {
        vi.mocked(getBudgets).mockResolvedValue([]);
        render(<BudgetManager />);
        await screen.findByText('NO ACTIVE BUDGET');

        fireEvent.click(screen.getByText('START SETUP'));
        expect(screen.getByLabelText('CATEGORY')).toHaveFocus();
        fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: '1' } });
        fireEvent.change(screen.getByLabelText('MONTHLY BUDGET (€)'), { target: { value: '250.50' } });
        fireEvent.submit(screen.getByText('CREATE BUDGET').closest('form') as HTMLFormElement);

        await waitFor(() => expect(addBudget).toHaveBeenCalledWith({ categoryId: 1, amount: 250.5, period: 'monthly' }));
    });

    it('edits and deletes an existing budget', async () => {
        render(<BudgetManager />);
        await screen.findByText('Alimentari');

        fireEvent.click(screen.getByTitle('Edit'));
        expect(screen.getByLabelText('PERIOD')).toHaveFocus();
        fireEvent.change(screen.getByLabelText('PERIOD'), { target: { value: 'weekly' } });
        fireEvent.change(screen.getByLabelText('WEEKLY BUDGET (€)'), { target: { value: '300' } });
        fireEvent.submit(screen.getByText('SAVE CHANGES').closest('form') as HTMLFormElement);
        await waitFor(() => expect(updateBudget).toHaveBeenCalledWith(1, { categoryId: 1, amount: 300, period: 'weekly' }));

        fireEvent.click(screen.getByTitle('Delete'));
        fireEvent.click(screen.getByRole('button', { name: 'Delete budget' }));
        await waitFor(() => expect(deleteBudget).toHaveBeenCalledWith(1));
    });
});
