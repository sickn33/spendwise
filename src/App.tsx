import Dexie from 'dexie';
import { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import {
    db, initializeDatabase,
    updateSettings
} from './db/database';
import { buildMerchantCacheFromHistory } from './services/classifier';
import { useLocalBackup } from './hooks/useLocalBackup';
import { TransactionForm } from './components/TransactionForm';
import { Plus, Wallet, Keyboard } from 'lucide-react';
import './index.css';
import { Sidebar, type Page } from './components/Sidebar';
import { QuickAddRefreshProvider } from './components/QuickAddWidget';
import { Dialog } from './components/Dialog';
import { PAGES, PAGE_LABELS, usePageRoute } from './hooks/usePageRoute';
import { createBackupSnapshot } from './services/backup';

const Dashboard = lazy(() => import('./components/Dashboard').then(m => ({ default: m.Dashboard })));
const TransactionList = lazy(() => import('./components/TransactionList').then(m => ({ default: m.TransactionList })));
const CategoryManager = lazy(() => import('./components/CategoryManager').then(m => ({ default: m.CategoryManager })));
const BudgetManager = lazy(() => import('./components/BudgetManager').then(m => ({ default: m.BudgetManager })));
const SavingsGoals = lazy(() => import('./components/SavingsGoals').then(m => ({ default: m.SavingsGoals })));
const Reports = lazy(() => import('./components/Reports').then(m => ({ default: m.Reports })));
const MonthComparison = lazy(() => import('./components/MonthComparison').then(m => ({ default: m.MonthComparison })));
const Settings = lazy(() => import('./components/Settings').then(m => ({ default: m.Settings })));

const SINGLE_KEY_PREFERENCE = 'spendwise-single-key-shortcuts';
const SEARCH_SELECTOR = '#ledger-search-input, input[placeholder^="Search by description"]';

function App() {
    const { currentPage, navigate: navigatePage, hrefFor } = usePageRoute();
    const [showTransactionForm, setShowTransactionForm] = useState(false);
    const [refreshTrigger, setRefreshTrigger] = useState(0);
    const [loading, setLoading] = useState(true);
    const [initError, setInitError] = useState<string | null>(null);
    const [theme, setTheme] = useState<'dark' | 'light'>('dark');
    const [showShortcutsHelp, setShowShortcutsHelp] = useState(false);
    const [singleKeyShortcuts, setSingleKeyShortcuts] = useState(() => localStorage.getItem(SINGLE_KEY_PREFERENCE) === 'true');
    const [searchFocusRequested, setSearchFocusRequested] = useState(false);
    const [announcement, setAnnouncement] = useState('');

    const localBackup = useLocalBackup();
    const { fileHandle, permissionStatus, saveToBackup } = localBackup;

    const initializeApp = useCallback(async () => {
        setLoading(true);
        setInitError(null);
        try {
            await initializeDatabase();
        } catch (error) {
            console.error('Error initializing database:', error);
            setInitError('SpendWise could not open its local database.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void initializeApp();

        // Load saved theme
        const savedTheme = localStorage.getItem('spendwise-theme') as 'dark' | 'light' | null;
        if (savedTheme) {
            setTheme(savedTheme);
            document.documentElement.setAttribute('data-theme', savedTheme);
        } else {
            // Default to dark if no saved theme
            document.documentElement.setAttribute('data-theme', 'dark');
        }
    }, [initializeApp]);

    const closeTransactionForm = useCallback(() => setShowTransactionForm(false), []);
    const onAddTransaction = useCallback(() => setShowTransactionForm(true), []);
    const triggerRefresh = useCallback(() => setRefreshTrigger(previous => previous + 1), []);
    const navigate = useCallback((page: Page) => {
        setSearchFocusRequested(false);
        navigatePage(page);
    }, [navigatePage]);

    useEffect(() => {
        if (loading || initError) return;
        // Observe committed writes from every data manager through the shared database.
        const databasePrefix = `idb://${db.name}/`;
        const handleMutation = (parts: Record<string, unknown>) => {
            if (Object.keys(parts).some(key => key.startsWith(databasePrefix) && !key.startsWith(`${databasePrefix}fileHandles/`))) {
                triggerRefresh();
            }
        };
        Dexie.on('storagemutated', handleMutation);
        return () => Dexie.on('storagemutated').unsubscribe(handleMutation);
    }, [loading, initError, triggerRefresh]);

    useEffect(() => {
        if (loading || initError || !fileHandle || permissionStatus !== 'granted') return;
        void saveToBackup(() => createBackupSnapshot());
    }, [loading, initError, refreshTrigger, fileHandle, permissionStatus, saveToBackup]);

    function handleThemeToggle() {
        const newTheme = theme === 'dark' ? 'light' : 'dark';
        setTheme(newTheme);
        localStorage.setItem('spendwise-theme', newTheme);
        document.documentElement.setAttribute('data-theme', newTheme);
        void updateSettings({ theme: newTheme }).catch(error => console.error('Could not persist theme:', error));
        announce(`Theme changed to ${newTheme === 'dark' ? 'dark' : 'light'}`);
    }

    function handleBackupRestored(snapshot: Awaited<ReturnType<typeof createBackupSnapshot>>) {
        const restoredPreference = snapshot.settings?.theme;
        const restoredTheme: 'dark' | 'light' = restoredPreference === 'auto'
            ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
            : restoredPreference ?? 'dark';
        setTheme(restoredTheme);
        localStorage.setItem('spendwise-theme', restoredTheme);
        document.documentElement.setAttribute('data-theme', restoredTheme);
        void buildMerchantCacheFromHistory().catch(error => console.error('Could not reload merchant history:', error));
    }

    // Screen reader announcement helper
    const announce = useCallback((message: string) => {
        setAnnouncement(message);
        setTimeout(() => setAnnouncement(''), 1000);
    }, []);

    useEffect(() => {
        if (loading || initError) return;
        function handleKeyDown(e: KeyboardEvent) {
            if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.repeat) return;
            const target = e.target;
            if (target instanceof HTMLElement) {
                const editable = target.closest('[contenteditable]');
                if (target.closest('input, textarea, select') || target.isContentEditable
                    || (editable && editable.getAttribute('contenteditable')?.toLowerCase() !== 'false')) return;
            }

            const key = e.key.toLowerCase();
            const singleKey = singleKeyShortcuts && !e.altKey;
            const modifier = e.altKey && !e.shiftKey;
            const openDialog = document.querySelector('dialog[open]');
            if (singleKey && key === '?' && (!openDialog || openDialog.getAttribute('aria-labelledby') === 'shortcuts-title')) {
                e.preventDefault();
                setShowShortcutsHelp(previous => !previous);
                return;
            }
            if (openDialog) return;

            if ((modifier && (key === 'n' || e.code === 'KeyN')) || (singleKey && key === 'n')) {
                e.preventDefault();
                onAddTransaction();
            } else if ((modifier && (key === '/' || e.code === 'Slash')) || (singleKey && key === '/')) {
                e.preventDefault();
                setSearchFocusRequested(true);
                if (currentPage !== 'transactions') navigatePage('transactions');
            } else if (modifier) {
                const digit = /^[1-8]$/.test(key) ? key : /^Digit[1-8]$/.test(e.code) ? e.code.slice(-1) : '';
                const page = PAGES[Number(digit) - 1];
                if (page) {
                    e.preventDefault();
                    navigate(page);
                }
            }
        }

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [currentPage, initError, loading, navigate, navigatePage, onAddTransaction, singleKeyShortcuts]);

    useEffect(() => {
        if (!searchFocusRequested) return;
        const main = document.getElementById('main-content');
        if (currentPage !== 'transactions' || !main) return;

        function focusSearch() {
            const search = main?.querySelector<HTMLInputElement>(SEARCH_SELECTOR);
            if (!search) return false;
            if (!document.querySelector('dialog[open]')) search.focus();
            setSearchFocusRequested(false);
            return true;
        }

        if (focusSearch()) return;
        const observer = new MutationObserver(() => {
            if (focusSearch()) observer.disconnect();
        });
        observer.observe(main, { childList: true, subtree: true });
        return () => observer.disconnect();
    }, [currentPage, searchFocusRequested]);

    if (loading) {
        return (
            <div className="loading-screen bg-paper">
                <div className="logo logo-large">
                    <div className="logo-icon">
                        <Wallet size={32} strokeWidth={2.5} />
                    </div>
                    <span>SpendWise</span>
                </div>
                <div className="spinner"></div>
                <p className="system-status">INITIALIZING_SYSTEM...</p>
            </div>
        );
    }


    if (initError) {
        return (
            <div className="loading-screen bg-paper" role="alert">
                <div className="logo logo-large"><Wallet size={32} /><span>SpendWise</span></div>
                <p>{initError}</p>
                <button className="btn btn-primary" onClick={initializeApp}>Retry initialization</button>
            </div>
        );
    }

    const pageFallback = (
        <div className="page-skeleton" role="status">
            <span className="sr-only">Loading page…</span>
            <div className="skeleton skeleton-heading" aria-hidden="true" />
            <div className="skeleton skeleton-panel" aria-hidden="true" />
        </div>
    );

    const renderPage = () => {
        const page = (() => {
            switch (currentPage) {
                case 'dashboard':
                    return <Dashboard onAddTransaction={onAddTransaction} refreshTrigger={refreshTrigger} />;
                case 'transactions':
                    return <TransactionList refreshTrigger={refreshTrigger} />;
                case 'categories':
                    return <CategoryManager />;
                case 'budgets':
                    return <BudgetManager refreshKey={refreshTrigger} />;
                case 'savings':
                    return <SavingsGoals />;
                case 'reports':
                    return <Reports refreshKey={refreshTrigger} />;
                case 'comparison':
                    return <MonthComparison refreshKey={refreshTrigger} />;
                case 'settings':
                    return (
                        <Settings
                            onBackupRestored={handleBackupRestored}
                            backupController={localBackup}
                        />
                    );
                default:
                    return <Dashboard onAddTransaction={onAddTransaction} refreshTrigger={refreshTrigger} />;
            }
        })();
        return <Suspense fallback={pageFallback}>{page}</Suspense>;
    };

    return (
        <div className="app">
            {/* Skip Link for keyboard navigation */}
            <a href="#main-content" className="skip-link">
                Skip to main content
            </a>

            {/* ARIA Live Region for screen reader announcements */}
            <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className="sr-only"
            >
                {announcement}
            </div>

            {/* Sidebar */}
            <QuickAddRefreshProvider refreshKey={refreshTrigger}>
                <Sidebar
                    currentPage={currentPage}
                    onNavigate={navigate}
                    hrefFor={hrefFor}
                    theme={theme}
                    onThemeToggle={handleThemeToggle}
                    onShowShortcuts={() => setShowShortcutsHelp(true)}
                />
            </QuickAddRefreshProvider>

            {/* Main Content */}
            <main id="main-content" className="main-content" tabIndex={-1}>
                {renderPage()}
            </main>

            {/* FAB - Add Transaction */}
            <button
                className="fab"
                onClick={onAddTransaction}
                aria-keyshortcuts={singleKeyShortcuts ? 'Alt+N N' : 'Alt+N'}
                aria-label="Add transaction"
            >
                <Plus size={24} />
            </button>


            {/* Transaction Form Modal */}
            {showTransactionForm && (
                <TransactionForm
                    onClose={closeTransactionForm}
                />
            )}

            {/* Keyboard Shortcuts Help */}
            {showShortcutsHelp && (
                <Dialog titleId="shortcuts-title" onClose={() => setShowShortcutsHelp(false)} className="shortcuts-help">
                    <div className="shortcuts-help-title">
                        <Keyboard size={18} aria-hidden="true" />
                        <h2 id="shortcuts-title">Keyboard shortcuts</h2>
                        <button className="btn btn-ghost btn-icon" onClick={() => setShowShortcutsHelp(false)} aria-label="Close shortcuts">×</button>
                    </div>
                    <div className="shortcuts-list">
                        <div className="shortcut-item">
                            <span>New transaction</span>
                            <kbd className="shortcut-key">Alt+N{singleKeyShortcuts && ' / N'}</kbd>
                        </div>
                        <div className="shortcut-item">
                            <span>Focus transaction search</span>
                            <kbd className="shortcut-key">Alt+/{singleKeyShortcuts && ' or /'}</kbd>
                        </div>
                        {PAGES.map((page, index) => (
                            <div className="shortcut-item" key={page}>
                                <span>{PAGE_LABELS[page]}</span>
                                <kbd className="shortcut-key">Alt+{index + 1}</kbd>
                            </div>
                        ))}
                        {singleKeyShortcuts && (
                            <div className="shortcut-item">
                                <span>Show or hide help</span>
                                <kbd className="shortcut-key">?</kbd>
                            </div>
                        )}
                        <div className="shortcut-item">
                            <span>Close / Cancel</span>
                            <kbd className="shortcut-key">Esc</kbd>
                        </div>
                        <label className="shortcut-item">
                            <span>Enable single-key shortcuts (N, /, ?)</span>
                            <input type="checkbox" checked={singleKeyShortcuts} onChange={event => {
                                const enabled = event.target.checked;
                                localStorage.setItem(SINGLE_KEY_PREFERENCE, String(enabled));
                                setSingleKeyShortcuts(enabled);
                            }} />
                        </label>
                    </div>
                </Dialog>
            )}
        </div>
    );
}

export default App;
