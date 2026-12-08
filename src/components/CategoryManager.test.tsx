import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CategoryManager } from './CategoryManager';
import * as db from '../db/database';
import { invalidateClassifierCache } from '../services/classifier';

vi.mock('../services/classifier', () => ({ invalidateClassifierCache: vi.fn() }));

// Mock dependencies
vi.mock('../db/database', () => ({
    getCategories: vi.fn(),
    addCategory: vi.fn(),
    updateCategory: vi.fn(),
    deleteCategory: vi.fn()
}));

const mockCategories = [
    { id: 1, name: 'Spesa', icon: '🛒', color: '#4CAF50', isIncome: false, keywords: ['supermercato'], isDefault: true },
    { id: 2, name: 'Stipendio', icon: '💰', color: '#2196F3', isIncome: true, keywords: ['bonifico'], isDefault: true },
    { id: 3, name: 'Custom', icon: '📦', color: '#999999', isIncome: false, keywords: [], isDefault: false }
];

describe('CategoryManager Component', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(db.getCategories).mockResolvedValue(mockCategories);
    });

    it('renders categories with control panel styling', async () => {
        render(<CategoryManager />);
        
        await waitFor(() => {
            expect(screen.getByText('CATEGORY MANAGEMENT')).toBeInTheDocument();
        });

        expect(screen.getByText('EXPENSE CATEGORIES')).toBeInTheDocument();
        expect(screen.getByText('INCOME CATEGORIES')).toBeInTheDocument();
        
        // stylistic checks
        expect(screen.getByText('Spesa')).toBeInTheDocument();
        expect(screen.getByText('Stipendio')).toBeInTheDocument();
    });

    it('opens new category modal', async () => {
        render(<CategoryManager />);
        
        await waitFor(() => {
            expect(screen.getByText('CATEGORY MANAGEMENT')).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText(/NEW CATEGORY/i));
        
        // Modal header should be NEW CATEGORY when adding
        expect(screen.getByRole('heading', { name: 'NEW CATEGORY' })).toBeInTheDocument();
        expect(screen.getByPlaceholderText('CATEGORY NAME')).toBeInTheDocument();
    });

    it('creates, edits, and deletes custom categories', async () => {
        render(<CategoryManager />);
        await screen.findByText('CATEGORY MANAGEMENT');

        fireEvent.click(screen.getByText(/NEW CATEGORY/i));
        fireEvent.change(screen.getByPlaceholderText('CATEGORY NAME'), { target: { value: 'Subscriptions' } });
        fireEvent.change(screen.getByPlaceholderText('E.g. BOOKSTORE, STREAMING, MARKET'), { target: { value: 'streaming, music' } });
        fireEvent.click(screen.getByText('IS INCOME CATEGORY'));
        fireEvent.click(screen.getByText('SAVE CATEGORY'));
        await waitFor(() => expect(invalidateClassifierCache).toHaveBeenCalledTimes(1));
        expect(db.addCategory).toHaveBeenCalledWith(expect.objectContaining({ keywords: ['streaming', 'music'] }));

        const customRow = screen.getByText('Custom').closest('.group') as HTMLElement;
        fireEvent.click(customRow.querySelector('button[title="Edit"]') as HTMLButtonElement);
        fireEvent.change(screen.getByPlaceholderText('CATEGORY NAME'), { target: { value: 'Updated custom' } });
        fireEvent.click(screen.getByText('SAVE CATEGORY'));
        await waitFor(() => expect(invalidateClassifierCache).toHaveBeenCalledTimes(2));
        expect(db.updateCategory).toHaveBeenCalledWith(3, expect.objectContaining({ name: 'Updated custom' }));

        fireEvent.click(await screen.findByRole('button', { name: 'Delete Custom' }));
        const dialog = screen.getByRole('dialog', { name: 'Delete category?' });
        expect(within(dialog).getByText(/Custom/)).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(db.deleteCategory).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Delete Custom' }));
        fireEvent.click(screen.getByRole('button', { name: 'Delete category', exact: true }));
        await waitFor(() => expect(invalidateClassifierCache).toHaveBeenCalledTimes(3));
        expect(db.deleteCategory).toHaveBeenCalledWith(3);
    });

    it('shows referenced-category deletion errors outside the editor', async () => {
        vi.mocked(db.deleteCategory).mockRejectedValueOnce(new Error('Cannot delete a category that is still in use'));
        render(<CategoryManager />);
        fireEvent.click(await screen.findByRole('button', { name: 'Delete Custom' }));
        fireEvent.click(screen.getByRole('button', { name: 'Delete category', exact: true }));

        expect(await screen.findByRole('alert')).toHaveTextContent('Custom: Cannot delete a category that is still in use');
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByText('Custom')).toBeInTheDocument();
        expect(invalidateClassifierCache).not.toHaveBeenCalled();
    });
});
