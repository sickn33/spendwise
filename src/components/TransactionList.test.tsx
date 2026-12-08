import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TransactionList } from './TransactionList';
import { db, getTransactionsPage } from '../db/database';
import type { Category, Transaction } from '../types';
import { formatSignedAmount } from '../utils/money';

vi.mock('../db/database', async importOriginal => {
    const actual = await importOriginal<typeof import('../db/database')>();
    return { ...actual, getTransactionsPage: vi.fn(actual.getTransactionsPage) };
});

vi.mock('./TransactionForm', () => ({
    TransactionForm: ({ transaction, onSave }: { transaction?: Transaction; onSave: () => void }) => (
        <button onClick={onSave}>{transaction ? 'Save edit' : 'Save new transaction'}</button>
    ),
}));

const stamp = new Date(2026, 0, 1);
const categories: Category[] = [
    { id: 501, name: 'Food', icon: '🍔', color: '#000000', keywords: [], isDefault: false, isIncome: false },
    { id: 502, name: 'Travel', icon: '✈️', color: '#000000', keywords: [], isDefault: false, isIncome: false },
];
const transactions: Transaction[] = [
    { id: 1, date: new Date(2026, 0, 2, 15), amount: -50, description: 'Zebra market' },
    { id: 2, date: new Date(2026, 0, 1), amount: -30, description: 'Baker' },
    { id: 3, date: new Date(2026, 0, 2, 10), amount: -10, description: 'Corner shop' },
].map(transaction => ({
    ...transaction,
    categoryId: 501, details: 'Card purchase', currency: 'EUR', tags: ['card'], account: 'Checking',
    isRecurring: false, isContabilized: true, createdAt: stamp, updatedAt: stamp,
}));

describe('TransactionList', () => {
    beforeEach(async () => {
        vi.clearAllMocks();
        await db.transactions.clear();
        await db.categories.bulkPut(categories);
        await db.transactions.bulkPut(transactions);
    });

    it('renders signed expenses, totals, and date groups', async () => {
        render(<TransactionList />);
        const row = (await screen.findByText('Zebra market')).closest('.ledger-row')!;
        expect(within(row as HTMLElement).getByText(formatSignedAmount(-50))).toHaveClass('text-danger');
        expect(screen.getByText('3 Entries loaded')).toBeInTheDocument();
        expect(screen.getByText('TOTAL INCOME')).toBeInTheDocument();
        expect(screen.getByText('NET FLOW')).toBeInTheDocument();
        expect(screen.getAllByText(formatSignedAmount(-90))).toHaveLength(2);
        expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(2);
    });

    it('renders amount and description sorting in true order across dates', async () => {
        const { container } = render(<TransactionList />);
        await screen.findByText('Zebra market');
        const sort = screen.getByLabelText('Sort by');
        const order = () => [...container.querySelectorAll('.ledger-row .transaction-info > div:first-child')].map(row => row.textContent);

        fireEvent.change(sort, { target: { value: 'amount-desc' } });
        await waitFor(() => expect(order()).toEqual(['Zebra market', 'Baker', 'Corner shop']));
        expect(screen.queryAllByRole('heading', { level: 2 })).toHaveLength(0);

        fireEvent.change(sort, { target: { value: 'description-asc' } });
        await waitFor(() => expect(order()).toEqual(['Baker', 'Corner shop', 'Zebra market']));
        expect(screen.queryAllByRole('heading', { level: 2 })).toHaveLength(0);
    });

    it('keeps controls mounted during refresh and removes filters outside the disclosure', async () => {
        render(<TransactionList />);
        await screen.findByText('Zebra market');
        const search = screen.getByRole('searchbox', { name: 'Search' });
        const toggle = screen.getByRole('button', { name: 'Show filters' });

        fireEvent.click(toggle);
        expect(toggle).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByLabelText('Minimum amount (€)')).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'custom' } });
        expect(screen.getByLabelText('From date')).toBeInTheDocument();
        expect(screen.getByLabelText('To date')).toBeInTheDocument();
        fireEvent.click(toggle);
        fireEvent.click(screen.getByRole('button', { name: 'Remove filter: Custom' }));
        expect(toggle).toHaveAttribute('aria-expanded', 'false');

        let resolvePage: (page: Awaited<ReturnType<typeof getTransactionsPage>>) => void = () => {};
        await screen.findByText('Zebra market');
        vi.mocked(getTransactionsPage).mockImplementationOnce(() => new Promise(resolve => { resolvePage = resolve; }));
        search.focus();
        fireEvent.change(search, { target: { value: 'No match' } });

        await waitFor(() => expect(getTransactionsPage).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'No match', page: 0 })));
        expect(screen.getByRole('searchbox')).toBe(search);
        expect(search).toHaveFocus();
        expect(screen.queryByLabelText('Loading transactions')).toBeNull();

        await act(async () => resolvePage({ items: [], totalCount: 0, totalExpenses: 0, totalIncome: 0, net: 0 }));
        fireEvent.click(await screen.findByRole('button', { name: 'Clear filters' }));
        await screen.findByText('Zebra market');
        expect(search).toHaveValue('');
    });

    it('confirms single deletion and restores the original record on undo', async () => {
        const onDataChange = vi.fn();
        render(<TransactionList onDataChange={onDataChange} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Delete Zebra market' }));
        const dialog = screen.getByRole('dialog', { name: 'Delete transaction?' });
        expect(within(dialog).getByText(/Zebra market/)).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(await db.transactions.get(1)).toEqual(transactions[0]);

        fireEvent.click(screen.getByRole('button', { name: 'Delete Zebra market' }));
        const latestRecord = { ...transactions[0], details: 'Updated before confirmation' };
        await db.transactions.put(latestRecord);
        fireEvent.click(screen.getByRole('button', { name: 'Delete transaction', exact: true }));
        expect(await screen.findByRole('status')).toHaveTextContent('Deleted Zebra market.');
        await waitFor(() => expect(screen.queryByText('Zebra market')).toBeNull());
        expect(await db.transactions.get(1)).toBeUndefined();

        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        await screen.findByText('Zebra market');
        expect(await db.transactions.get(1)).toEqual(latestRecord);
        expect(onDataChange).toHaveBeenCalledTimes(2);
    });

    it('categorizes selected rows and confirms bulk deletion with the exact count', async () => {
        const onDataChange = vi.fn();
        render(<TransactionList onDataChange={onDataChange} />);
        fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Baker' }));
        expect(screen.getByRole('checkbox', { name: 'Select this page' })).toBePartiallyChecked();
        expect(screen.getByRole('status')).toHaveTextContent('1 selected');
        fireEvent.change(screen.getByRole('combobox', { name: 'Bulk category' }), { target: { value: '502' } });
        fireEvent.click(screen.getByRole('button', { name: 'Bulk Categorize' }));
        await waitFor(() => {
            const row = screen.getByText('Baker').closest('.ledger-row');
            expect(row).toHaveTextContent('✈️ Travel');
        });
        expect((await db.transactions.get(2))?.categoryId).toBe(502);
        expect((await db.transactions.get(1))?.categoryId).toBe(501);

        fireEvent.click(screen.getByRole('checkbox', { name: 'Select this page' }));
        expect(screen.getByRole('status')).toHaveTextContent('3 selected');
        fireEvent.click(screen.getByRole('button', { name: 'Bulk Delete' }));
        const dialog = screen.getByRole('dialog', { name: 'Bulk delete transactions?' });
        expect(within(dialog).getByText('Permanently delete 3 transactions?')).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Delete selected' }));
        expect(await screen.findByRole('button', { name: 'Add transaction' })).toBeInTheDocument();
        expect(await db.transactions.count()).toBe(0);
        expect(onDataChange).toHaveBeenCalledTimes(2);
    });

    it('notifies the caller when a new transaction or edit is saved', async () => {
        const onDataChange = vi.fn();
        render(<TransactionList onDataChange={onDataChange} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Edit Baker' }));
        fireEvent.click(screen.getByRole('button', { name: 'Save edit' }));
        expect(onDataChange).toHaveBeenCalledTimes(1);

        await db.transactions.clear();
        fireEvent.change(screen.getByRole('combobox', { name: 'Sort by' }), { target: { value: 'date-asc' } });
        fireEvent.click(await screen.findByRole('button', { name: 'Add transaction' }));
        fireEvent.click(screen.getByRole('button', { name: 'Save new transaction' }));
        expect(onDataChange).toHaveBeenCalledTimes(2);
        await screen.findByRole('button', { name: 'Add transaction' });
    });

    it('requests zero-based pages and renders no more than 200 rows per page', async () => {
        const pageWith = (firstId: number) => ({
            totalCount: 10_000, totalExpenses: 0, totalIncome: 0, net: 0,
            items: Array.from({ length: 200 }, (_, index) => ({ ...transactions[0], id: firstId + index })),
        });
        vi.mocked(getTransactionsPage).mockResolvedValueOnce(pageWith(1)).mockResolvedValueOnce(pageWith(201));
        const { container } = render(<TransactionList />);
        expect(await screen.findByText('Showing 1–200 of 10000')).toBeInTheDocument();
        expect(getTransactionsPage).toHaveBeenLastCalledWith(expect.objectContaining({ page: 0, pageSize: 200 }));
        expect(container.querySelectorAll('.ledger-row')).toHaveLength(200);
        fireEvent.click(screen.getByRole('checkbox', { name: 'Select this page' }));
        fireEvent.click(screen.getByRole('button', { name: 'Next transaction page' }));
        expect(await screen.findByText('Showing 201–400 of 10000')).toBeInTheDocument();
        expect(getTransactionsPage).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, pageSize: 200 }));
        expect(container.querySelectorAll('.ledger-row')).toHaveLength(200);
        expect(screen.getByRole('checkbox', { name: 'Select this page' })).not.toBeChecked();
    });
});
