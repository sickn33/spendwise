import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QuickAddRefreshProvider, QuickAddWidget } from './QuickAddWidget';
import { addQuickAddPreset, deleteQuickAddPreset, getQuickAddPresets, getCategories, addTransaction } from '../db/database';

// Mock dependencies
vi.mock('../db/database', () => ({
    getQuickAddPresets: vi.fn(),
    getCategories: vi.fn(),
    addTransaction: vi.fn(),
    initializeQuickAddPresets: vi.fn().mockResolvedValue(undefined),
    addQuickAddPreset: vi.fn(),
    deleteQuickAddPreset: vi.fn(),
}));

const mockPresets = [
    { id: 1, name: 'Caffè', amount: 1.5, categoryId: 1, icon: '☕' },
];

const mockCategories = [
    { id: 1, name: 'Alimentari', icon: '🛒', isIncome: false, color: '#FF5733' },
];

describe('QuickAddWidget Component', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal('confirm', vi.fn(() => true));
        vi.mocked(getQuickAddPresets).mockResolvedValue(mockPresets);
        vi.mocked(getCategories).mockResolvedValue(mockCategories);
    });

    it('renders as a sidebar variant in closed state by default', async () => {
        render(<QuickAddWidget onTransactionAdded={() => {}} variant="sidebar" />);

        await waitFor(() => expect(getQuickAddPresets).toHaveBeenCalled());
        expect(screen.getByRole('button', { name: /quick add/i })).toBeInTheDocument();
        // Presets should NOT be visible initially in sidebar variant
        expect(screen.queryByText('Caffè')).not.toBeInTheDocument();
    });

    it('expands sidebar dropdown to show list of presets', async () => {
        render(<QuickAddWidget onTransactionAdded={() => {}} variant="sidebar" />);
        
        const header = screen.getByRole('button', { name: /quick add/i });
        fireEvent.click(header);
        
        await waitFor(() => {
            expect(screen.getByRole('button', { name: /add caffè expense/i })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: /create new preset/i })).toBeInTheDocument();
        });
    });

    it('reloads restored presets while keeping the open dropdown mounted', async () => {
        const widget = (refreshKey: number) => (
            <QuickAddRefreshProvider refreshKey={refreshKey}>
                <QuickAddWidget variant="sidebar" />
            </QuickAddRefreshProvider>
        );
        const { rerender } = render(widget(0));
        fireEvent.click(screen.getByRole('button', { name: /quick add/i }));
        await screen.findByRole('button', { name: /add caffè expense/i });

        vi.mocked(getQuickAddPresets).mockResolvedValue([{ ...mockPresets[0], name: 'Restored preset' }]);
        rerender(widget(1));

        expect(await screen.findByRole('button', { name: /add restored preset expense/i })).toBeVisible();
        expect(screen.queryByRole('button', { name: /add caffè expense/i })).not.toBeInTheDocument();
    });

    it('handles quick add interaction in sidebar dropdown', async () => {
        const onTransactionAdded = vi.fn();
        render(<QuickAddWidget onTransactionAdded={onTransactionAdded} variant="sidebar" />);
        
        const status = screen.getByRole('status');
        // Expand
        fireEvent.click(screen.getByRole('button', { name: /quick add/i }));
        
        // Click preset
        const preset = await screen.findByRole('button', { name: /add caffè expense/i });
        fireEvent.click(preset);
        
        await waitFor(() => {
            expect(addTransaction).toHaveBeenCalledWith(expect.objectContaining({
                description: 'Caffè',
                amount: -1.5
            }));
            expect(onTransactionAdded).toHaveBeenCalledOnce();
            expect(status).toHaveTextContent('Added Caffè expense, 1.50 euros.');
        });
    });

    it('announces a failed transaction in the existing live region', async () => {
        const writeError = new Error('Write failed');
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.mocked(addTransaction).mockRejectedValueOnce(writeError);
        const onTransactionAdded = vi.fn();
        render(<QuickAddWidget onTransactionAdded={onTransactionAdded} variant="sidebar" />);
        const status = screen.getByRole('status');
        fireEvent.click(screen.getByRole('button', { name: /quick add/i }));
        fireEvent.click(await screen.findByRole('button', { name: /add caffè expense/i }));

        await waitFor(() => expect(status).toHaveTextContent('Could not add Caffè expense.'));
        expect(onTransactionAdded).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith('Error adding transaction:', writeError);
        log.mockRestore();
    });

    it('creates and deletes presets through the sidebar editor', async () => {
        render(<QuickAddWidget onTransactionAdded={() => {}} variant="sidebar" />);
        fireEvent.click(screen.getByRole('button', { name: /quick add/i }));
        await screen.findByRole('button', { name: /add caffè expense/i });

        fireEvent.click(screen.getByRole('button', { name: /edit presets/i }));
        fireEvent.click(screen.getByRole('button', { name: /delete caffè preset/i }));
        fireEvent.click(screen.getByRole('button', { name: 'Delete preset' }));
        await waitFor(() => expect(deleteQuickAddPreset).toHaveBeenCalledWith(1));

        fireEvent.click(screen.getByRole('button', { name: /create new preset/i }));
        expect(screen.getByLabelText('NAME')).toHaveFocus();
        fireEvent.change(screen.getByLabelText('NAME'), { target: { value: 'Lunch' } });
        fireEvent.change(screen.getByLabelText('AMOUNT'), { target: { value: '12.50' } });
        fireEvent.change(screen.getByLabelText('CATEGORY'), { target: { value: '1' } });
        fireEvent.click(screen.getByRole('button', { name: 'SAVE' }));

        await waitFor(() => expect(addQuickAddPreset).toHaveBeenCalledWith({ name: 'Lunch', amount: 12.5, categoryId: 1, icon: '💰' }));
    });
});
