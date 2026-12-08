import Dexie from 'dexie';
import { createBackupSnapshot } from './services/backup';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import App from './App';
import { initializeDatabase } from './db/database';
import { buildMerchantCacheFromHistory } from './services/classifier';

const { saveToBackup } = vi.hoisted(() => ({ saveToBackup: vi.fn().mockResolvedValue(undefined) }));

vi.mock('./hooks/useLocalBackup', () => ({
    useLocalBackup: () => ({ fileHandle: 'test-handle', permissionStatus: 'granted', saveToBackup }),
}));

vi.mock('./services/backup', () => ({ createBackupSnapshot: vi.fn().mockResolvedValue({}) }));

// Mock child components
vi.mock('./components/Dashboard', () => ({
    Dashboard: ({ refreshTrigger }: { refreshTrigger: number }) => <div data-testid="dashboard-page">{refreshTrigger}</div>
}));

vi.mock('./components/TransactionList', () => ({
    TransactionList: () => <label>Search <input id="ledger-search-input" type="search" /></label>
}));

vi.mock('./components/Reports', () => ({
    Reports: () => <div data-testid="reports-page">REPORTS_CONTENT</div>
}));

vi.mock('./components/CategoryManager', () => ({
    CategoryManager: () => <div data-testid="categories-page">CATEGORIES_CONTENT</div>
}));

vi.mock('./components/Settings', () => ({
    Settings: () => <div data-testid="settings-page">SETTINGS_CONTENT</div>
}));

vi.mock('./db/database', () => ({
    db: { name: 'SpendWiseAppTest' },
    initializeDatabase: vi.fn(),
    getTransactions: vi.fn().mockResolvedValue([]),
    getCategories: vi.fn().mockResolvedValue([]),
    getBudgets: vi.fn().mockResolvedValue([]),
    getSavingsGoals: vi.fn().mockResolvedValue([]),
    getSettings: vi.fn().mockResolvedValue(undefined),
    getQuickAddPresets: vi.fn().mockResolvedValue([]),
    updateSettings: vi.fn().mockResolvedValue(undefined),
    initializeQuickAddPresets: vi.fn().mockResolvedValue(undefined),
    addQuickAddPreset: vi.fn(),
    deleteQuickAddPreset: vi.fn(),
    addTransaction: vi.fn(),
    getFileHandle: vi.fn().mockResolvedValue(undefined),
    saveFileHandle: vi.fn(),
    deleteFileHandle: vi.fn(),
}));

vi.mock('./services/classifier', () => ({
    buildMerchantCacheFromHistory: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./components/Sidebar', () => ({
    Sidebar: ({ theme, onThemeToggle, onShowShortcuts }: { theme: string; onThemeToggle: () => void; onShowShortcuts: () => void }) => (
        <div data-testid="sidebar-mock">
            <span data-testid="current-theme">{theme}</span>
            <button data-testid="theme-toggle-btn" onClick={onThemeToggle}>Toggle Theme</button>
            <button onClick={onShowShortcuts}>Keyboard shortcuts</button>
        </div>
    )
}));

describe('App Integration', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        window.history.replaceState({}, '', '/');
        vi.mocked(initializeDatabase).mockResolvedValue(undefined);
    });

    it('toggles theme correctly', async () => {
        render(<App />);
        
        // Wait for app to load
        await screen.findByTestId('sidebar-mock');
        
        // Initial theme should be 'dark' (as per App.tsx state default)
        expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
        expect(screen.getByTestId('current-theme').textContent).toBe('dark');
        
        // Click toggle
        const toggleBtn = screen.getByTestId('theme-toggle-btn');
        fireEvent.click(toggleBtn);
        
        // Should toggle to 'light'
        expect(document.documentElement.getAttribute('data-theme')).toBe('light');
        expect(screen.getByTestId('current-theme').textContent).toBe('light');
        
        // Click toggle again
        fireEvent.click(toggleBtn);
        
        // Should toggle back to 'dark'
        expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
        expect(screen.getByTestId('current-theme').textContent).toBe('dark');
    });

    it('starts without building merchant history', async () => {
        render(<App />);
        await screen.findByTestId('dashboard-page');
        expect(buildMerchantCacheFromHistory).not.toHaveBeenCalled();
    });

    it('requires modifiers by default and ignores editable targets and composition', async () => {
        render(<App />);
        await screen.findByTestId('dashboard-page');
        fireEvent.keyDown(document.body, { key: 'n' });
        fireEvent.keyDown(document.body, { key: '?' });
        fireEvent.keyDown(document.body, { altKey: true, key: 'n', isComposing: true });
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

        const editable = document.createElement('div');
        editable.setAttribute('contenteditable', 'plaintext-only');
        const child = document.createElement('span');
        editable.append(child);
        document.body.append(editable);
        try {
            fireEvent.keyDown(child, { altKey: true, key: 'n' });
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        } finally {
            editable.remove();
        }

        await act(async () => { fireEvent.keyDown(document.body, { altKey: true, key: 'Dead', code: 'KeyN' }); });
        expect(screen.getByRole('dialog', { name: 'NEW TRANSACTION' })).toBeInTheDocument();
    });

    it('persists single-key opt-in and focuses search across lazy navigation', async () => {
        const { unmount } = render(<App />);
        await screen.findByTestId('dashboard-page');
        fireEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
        const checkbox = screen.getByRole('checkbox', { name: /enable single-key shortcuts/i });
        expect(checkbox).not.toBeChecked();
        fireEvent.click(checkbox);
        expect(localStorage.getItem('spendwise-single-key-shortcuts')).toBe('true');
        unmount();

        render(<App />);
        await screen.findByTestId('dashboard-page');
        fireEvent.keyDown(document.body, { key: '?' });
        expect(screen.getByRole('checkbox')).toBeChecked();
        fireEvent.keyDown(screen.getByRole('button', { name: 'Close shortcuts' }), { key: '?' });
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

        fireEvent.keyDown(document.body, { key: '/' });
        const search = await screen.findByRole('searchbox', { name: 'Search' });
        await waitFor(() => expect(search).toHaveFocus());
        fireEvent.keyDown(search, { key: 'n', altKey: true });
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('uses the sidebar order for Alt+1–8 and can focus search with Alt+/', async () => {
        render(<App />);
        await screen.findByTestId('dashboard-page');
        fireEvent.keyDown(document.body, { key: '•', code: 'Digit8', altKey: true });
        await screen.findByTestId('settings-page');
        fireEvent.keyDown(document.body, { key: '÷', code: 'Slash', altKey: true });
        const search = await screen.findByRole('searchbox', { name: 'Search' });
        await waitFor(() => expect(search).toHaveFocus());
    });

    it('refreshes and backs up committed manager data changes', async () => {
        const tables = ['transactions', 'categories', 'budgets', 'savingsGoals'];
        const testDb = new Dexie('SpendWiseAppTest');
        testDb.version(1).stores(Object.fromEntries(tables.map(table => [table, '++id'])));

        await testDb.open();
        const { unmount } = render(<App />);
        try {
            const dashboard = await screen.findByTestId('dashboard-page');
            await waitFor(() => expect(saveToBackup).toHaveBeenCalledOnce());
            expect(saveToBackup).toHaveBeenCalledWith(expect.any(Function));
            expect(createBackupSnapshot).not.toHaveBeenCalled();

            for (const [index, table] of tables.entries()) {
                await act(async () => { await testDb.table(table).add({ amount: 10 }); });
                await waitFor(() => {
                    expect(dashboard).toHaveTextContent(String(index + 1));
                    expect(saveToBackup).toHaveBeenCalledTimes(index + 2);
                });
            }
        } finally {
            unmount();
            await testDb.delete();
        }
    });
});
