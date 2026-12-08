import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TransactionForm } from './TransactionForm';
import { getCategories, addTransaction } from '../db/database';
import { classifyTransaction } from '../services/classifier';

// Mock dependencies
vi.mock('../db/database', () => ({
    getCategories: vi.fn(),
    addTransaction: vi.fn(),
    updateTransaction: vi.fn(),
}));

vi.mock('../services/classifier', () => ({
    classifyTransaction: vi.fn(),
    learnFromCorrection: vi.fn(),
}));

// Mock Data
const mockCategories = [
    { id: 1, name: 'Alimentari', icon: '🛒', isIncome: false, color: '#FF5733' },
    { id: 2, name: 'Stipendio', icon: '💰', isIncome: true, color: '#33FF57' },
    { id: 3, name: 'Transport', icon: '🚆', isIncome: false, color: '#304880' },
];

describe('TransactionForm Component', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getCategories).mockResolvedValue(mockCategories);
        vi.mocked(classifyTransaction).mockResolvedValue({ categoryId: 1, confidence: 0.8, method: 'keyword' });
    });

    it('renders the form as a data entry sheet', async () => {
        render(<TransactionForm onClose={() => {}} onSave={() => {}} />);
        
        await waitFor(() => {
            expect(screen.getByText('NEW TRANSACTION')).toBeInTheDocument();
        });

        // Check for technical labels
        expect(screen.getByLabelText('Amount')).toHaveFocus();
        expect(screen.getByText('Description')).toBeInTheDocument();
        expect(screen.getByText('Date')).toBeInTheDocument();
        
        // Check for structural styling
        const modal = screen.getByRole('dialog');
        expect(modal.querySelector('.app-dialog-panel')).toHaveClass('structural-border');
    });

    it('handles expense/income toggle with strict style', async () => {
        render(<TransactionForm onClose={() => {}} onSave={() => {}} />);
        
        await waitFor(() => {
            expect(screen.getByText('Expense')).toBeInTheDocument();
        });
        
        const incomeBtn = screen.getByText('Income');
        const expenseBtn = screen.getByText('Expense');
        
        fireEvent.click(incomeBtn);
        expect(incomeBtn).toHaveClass('bg-ink');
        expect(incomeBtn).toHaveClass('text-paper');
        expect(expenseBtn).not.toHaveClass('bg-ink');
    });

    it('submits data correctly', async () => {
        const onSave = vi.fn();
        render(<TransactionForm onClose={() => {}} onSave={onSave} />);
        
        await waitFor(() => screen.getByText('NEW TRANSACTION'));
        
        // Fill form
        fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '50.00' } });
        fireEvent.change(screen.getByPlaceholderText('e.g. Grocery shopping'), { target: { value: 'Grocery purchase' } });
        
        // Select category
        await screen.findByRole('option', { name: 'Alimentari' });
        fireEvent.change(screen.getByRole('combobox', { name: 'Category' }), { target: { value: '1' } });
        
        // Submit
        const saveBtn = screen.getByText('SAVE');
        fireEvent.click(saveBtn);
        
        await waitFor(() => {
            expect(addTransaction).toHaveBeenCalledWith(expect.objectContaining({
                amount: -50,
                description: 'Grocery purchase',
                categoryId: 1
            }));
            expect(onSave).toHaveBeenCalled();
        });
    });

    it('rejects invalid amounts with an accessible error', async () => {
        render(<TransactionForm onClose={() => {}} onSave={() => {}} />);
        await screen.findByText('NEW TRANSACTION');

        fireEvent.change(screen.getByLabelText('Amount'), { target: { value: 'abc' } });
        fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Invalid row' } });
        fireEvent.submit(screen.getByText('SAVE').closest('form') as HTMLFormElement);

        expect(screen.getByRole('alert')).toHaveTextContent('greater than zero');
        expect(screen.getByLabelText('Amount')).toHaveAttribute('aria-invalid', 'true');
        expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(/greater than zero/);
        expect(screen.getByLabelText('Description')).not.toHaveAttribute('aria-invalid');
        expect(addTransaction).not.toHaveBeenCalled();
    });

    it('associates missing-field errors with their corresponding controls', async () => {
        render(<TransactionForm onClose={() => {}} onSave={() => {}} />);
        await screen.findByRole('option', { name: 'Alimentari' });
        fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '5' } });
        const save = screen.getByRole('button', { name: 'SAVE' });

        fireEvent.click(save);
        const description = screen.getByLabelText('Description');
        expect(description).toHaveAccessibleDescription('Enter a description.');
        fireEvent.change(description, { target: { value: 'Lunch' } });

        const date = screen.getByLabelText('Date');
        const originalDate = (date as HTMLInputElement).value;
        fireEvent.change(date, { target: { value: '' } });
        fireEvent.click(save);
        expect(date).toHaveAccessibleDescription('Enter a valid transaction date.');
        fireEvent.change(date, { target: { value: originalDate } });

        fireEvent.click(save);
        expect(screen.getByRole('combobox', { name: 'Category' })).toHaveAccessibleDescription('Select a category.');
        expect(screen.getByLabelText('Amount')).not.toHaveAttribute('aria-invalid');
    });

    it('keeps a manual category when a slower suggestion arrives', async () => {
        let resolveSuggestion!: (result: Awaited<ReturnType<typeof classifyTransaction>>) => void;
        vi.mocked(classifyTransaction).mockReturnValueOnce(new Promise(resolve => { resolveSuggestion = resolve; }));
        render(<TransactionForm onClose={() => {}} onSave={() => {}} />);
        await screen.findByRole('option', { name: 'Transport' });

        const description = screen.getByLabelText('Description');
        fireEvent.change(description, { target: { value: 'Train' } });
        fireEvent.blur(description);
        const category = screen.getByRole('combobox', { name: 'Category' });
        fireEvent.change(category, { target: { value: '3' } });
        await act(async () => resolveSuggestion({ categoryId: 1, confidence: 0.9, method: 'keyword' }));

        expect(category).toHaveValue('3');
        fireEvent.blur(description);
        expect(classifyTransaction).toHaveBeenCalledTimes(1);
    });

    it('switches to a compatible income category and saves positive amounts', async () => {
        render(<TransactionForm onClose={() => {}} onSave={() => {}} />);
        await screen.findByText('NEW TRANSACTION');

        fireEvent.click(screen.getByText('Income'));
        fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '1200' } });
        fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Salary' } });
        fireEvent.submit(screen.getByText('SAVE').closest('form') as HTMLFormElement);

        await waitFor(() => expect(addTransaction).toHaveBeenCalledWith(expect.objectContaining({
            amount: 1200,
            categoryId: 2,
        })));
    });
});
