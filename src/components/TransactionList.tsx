import { useState, useEffect, useMemo, useDeferredValue, memo, useRef } from 'react';
import { bulkDeleteTransactions, bulkUpdateTransactionCategory, db, deleteTransaction, getCategories, getTransactionsPage } from '../db/database';
import type { TransactionsPage, TransactionsPageOptions } from '../db/database';
import type { Transaction, Category } from '../types';
import { endOfDay, endOfMonth, endOfYear, format, startOfMonth, startOfYear, subMonths, parseISO } from 'date-fns';
import { Filter, Trash2, Edit2, X } from 'lucide-react';
import { formatCurrency, formatSignedAmount } from '../utils/money';
import { TransactionForm } from './TransactionForm';
import { ConfirmDialog } from './ConfirmDialog';

interface TransactionListProps {
    refreshTrigger?: number;
    onDataChange?: () => void;
}

const periods = {
    all: 'All dates',
    month: 'This month',
    '3months': 'Last 3 months',
    year: 'This year',
    custom: 'Custom',
};

function getDateRange(period: keyof typeof periods, from: string, to: string) {
    const now = new Date();
    switch (period) {
        case 'month':
            return { dateFrom: startOfMonth(now), dateTo: endOfMonth(now) };
        case '3months':
            return { dateFrom: subMonths(now, 3), dateTo: endOfDay(now) };
        case 'year':
            return { dateFrom: startOfYear(now), dateTo: endOfYear(now) };
        case 'custom':
            return { dateFrom: from ? parseISO(from) : undefined, dateTo: to ? endOfDay(parseISO(to)) : undefined };
        default:
            return {};
    }
}

type DeleteTarget = { id: number; description: string } | { ids: number[] };

export const TRANSACTIONS_PER_PAGE = 200;

export const TransactionList = memo(function TransactionList({ refreshTrigger, onDataChange }: TransactionListProps) {
    const [categories, setCategories] = useState<Category[]>([]);
    const [results, setResults] = useState<TransactionsPage | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [actionError, setActionError] = useState('');
    const [revision, setRevision] = useState(0);
    const [searchQuery, setSearchQuery] = useState('');
    const [categoryId, setCategoryId] = useState('');
    const [period, setPeriod] = useState<keyof typeof periods>('all');
    const [customDateFrom, setCustomDateFrom] = useState('');
    const [customDateTo, setCustomDateTo] = useState('');
    const [type, setType] = useState<NonNullable<TransactionsPageOptions['type']>>('all');
    const [minAmount, setMinAmount] = useState('');
    const [maxAmount, setMaxAmount] = useState('');
    const [sort, setSort] = useState<NonNullable<TransactionsPageOptions['sort']>>('date-desc');
    const [showFilters, setShowFilters] = useState(false);
    const [editor, setEditor] = useState<{ transaction?: Transaction } | null>(null);
    const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
    const [deletedTransaction, setDeletedTransaction] = useState<Transaction | null>(null);
    const [currentPage, setCurrentPage] = useState(0);
    const [selectedIds, setSelectedIds] = useState<number[]>([]);
    const [bulkCategoryId, setBulkCategoryId] = useState('');
    const [busy, setBusy] = useState(false);
    const listRegionRef = useRef<HTMLDivElement>(null);
    const selectPageRef = useRef<HTMLInputElement>(null);
    const search = useDeferredValue(searchQuery).trim();

    useEffect(() => {
        let active = true;
        getCategories().then(items => {
            if (active) setCategories(items);
        }).catch(error => console.error('Error loading categories:', error));
        return () => { active = false; };
    }, [refreshTrigger]);

    useEffect(() => {
        let active = true;
        setLoading(true);
        setLoadError(false);
        getTransactionsPage({
            ...getDateRange(period, customDateFrom, customDateTo),
            categoryId: categoryId ? Number(categoryId) : undefined,
            minAmount: minAmount === '' ? undefined : Number(minAmount),
            maxAmount: maxAmount === '' ? undefined : Number(maxAmount),
            type,
            search,
            sort,
            page: currentPage,
            pageSize: TRANSACTIONS_PER_PAGE,
        }).then(page => {
            if (!active) return;
            const lastPage = Math.max(0, Math.ceil(page.totalCount / TRANSACTIONS_PER_PAGE) - 1);
            if (currentPage > lastPage) {
                setCurrentPage(lastPage);
                return;
            }
            setResults(page);
            setLoading(false);
        }).catch(error => {
            if (!active) return;
            console.error('Error loading transactions:', error);
            setLoadError(true);
            setLoading(false);
        });
        return () => { active = false; };
    }, [period, customDateFrom, customDateTo, categoryId, minAmount, maxAmount, type, search, sort, currentPage, refreshTrigger, revision]);

    const categoryMap = useMemo(() => new Map(categories.map(category => [category.id, category])), [categories]);
    const items = results?.items ?? [];
    const pageIds = items.flatMap(transaction => transaction.id === undefined ? [] : [transaction.id]);
    const selection = pageIds.filter(id => selectedIds.includes(id));
    const allSelected = pageIds.length > 0 && selection.length === pageIds.length;
    const partlySelected = selection.length > 0 && !allSelected;

    useEffect(() => {
        if (selectPageRef.current) selectPageRef.current.indeterminate = partlySelected;
    }, [partlySelected, loading]);

    function resetPage() {
        setCurrentPage(0);
        setSelectedIds([]);
    }

    function clearFilters() {
        resetPage();
        setSearchQuery('');
        setCategoryId('');
        setPeriod('all');
        setCustomDateFrom('');
        setCustomDateTo('');
        setType('all');
        setMinAmount('');
        setMaxAmount('');
    }

    function dataChanged() {
        setRevision(value => value + 1);
        onDataChange?.();
    }

    async function runAction(action: () => Promise<void>, errorMessage: string) {
        setBusy(true);
        setActionError('');
        try {
            await action();
            dataChanged();
        } catch (error) {
            console.error(errorMessage, error);
            setActionError(errorMessage);
        } finally {
            setBusy(false);
        }
    }

    function confirmDelete() {
        if (!deleteTarget) return;
        void runAction(async () => {
            if ('id' in deleteTarget) {
                const { id } = deleteTarget;
                const deleted = await db.transaction('rw', db.transactions, async () => {
                    const record = await db.transactions.get(id);
                    if (record) await deleteTransaction(id);
                    return record;
                });
                if (deleted) setDeletedTransaction(deleted);
                setSelectedIds(ids => ids.filter(selected => selected !== id));
            } else {
                await bulkDeleteTransactions(deleteTarget.ids);
                setSelectedIds([]);
            }
        }, 'Could not delete the selected transactions.').finally(() => setDeleteTarget(null));
    }

    function undoDelete() {
        if (!deletedTransaction) return;
        void runAction(async () => {
            await db.transactions.add(deletedTransaction);
            setDeletedTransaction(null);
        }, 'Could not restore the transaction.');
    }

    function categorizeSelection() {
        if (!bulkCategoryId || selection.length === 0) return;
        void runAction(async () => {
            await bulkUpdateTransactionCategory(selection, Number(bulkCategoryId));
            setSelectedIds([]);
            setBulkCategoryId('');
        }, 'Could not update the selected categories.');
    }

    const chips = [
        searchQuery.trim() && { label: `Search: ${searchQuery.trim()}`, clear: () => setSearchQuery('') },
        type !== 'all' && { label: type === 'expense' ? 'Expenses only' : 'Income only', clear: () => setType('all') },
        period !== 'all' && {
            label: period === 'custom' && (customDateFrom || customDateTo)
                ? `${customDateFrom || 'Any date'} – ${customDateTo || 'Any date'}` : periods[period],
            clear: () => { setPeriod('all'); setCustomDateFrom(''); setCustomDateTo(''); },
        },
        categoryId && { label: categoryMap.get(Number(categoryId))?.name ?? 'Category', clear: () => setCategoryId('') },
        minAmount && { label: `Minimum ${formatCurrency(Number(minAmount))}`, clear: () => setMinAmount('') },
        maxAmount && { label: `Maximum ${formatCurrency(Number(maxAmount))}`, clear: () => setMaxAmount('') },
    ].filter(chip => typeof chip === 'object');

    const groupByDate = sort === 'date-desc' || sort === 'date-asc';
    const totalCount = results?.totalCount ?? 0;

    function changePage(page: number) {
        setSelectedIds([]);
        setCurrentPage(page);
        listRegionRef.current?.focus();
    }

    return (
        <div>
            <div className="page-header">
                <div>
                    <h1 className="page-title">TRANSACTIONS LOG</h1>
                    {results && <p className="text-tiny font-mono text-muted">{totalCount} Entries loaded</p>}
                </div>
                <button className={`btn ${showFilters ? 'btn-primary' : 'btn-secondary'}`}
                    aria-label="Show filters" aria-expanded={showFilters} aria-controls="ledger-filters"
                    onClick={() => setShowFilters(open => !open)}>
                    <Filter size={16} /> Filters
                </button>
            </div>

            {results && (
                <div className="grid-3 gap-md mb-lg">
                    {[
                        { label: 'TOTAL EXPENSES', amount: -results.totalExpenses, color: 'text-danger' },
                        { label: 'TOTAL INCOME', amount: results.totalIncome, color: 'text-success' },
                        { label: 'NET FLOW', amount: results.net, color: results.net < 0 ? 'text-danger' : 'text-success' },
                    ].map(({ label, amount, color }) => (
                        <div key={label} className="structural-border p-md">
                            <div className="text-tiny font-mono uppercase text-muted mb-xs">{label}</div>
                            <div className={`font-mono text-lg ${color}`}>{formatSignedAmount(amount || 0)}</div>
                        </div>
                    ))}
                </div>
            )}

            <div className="mb-lg">
                <div className="flex flex-wrap gap-sm items-end">
                    <div className="flex-1" style={{ minWidth: 'min(100%, 16rem)' }}>
                        <label className="form-label" htmlFor="ledger-search-input">Search</label>
                        <input id="ledger-search-input" type="search" className="input"
                            placeholder="Search by description, details, or category..."
                            value={searchQuery} onChange={event => { resetPage(); setSearchQuery(event.target.value); }} />
                    </div>
                    <div>
                        <label className="form-label" htmlFor="ledger-sort">Sort by</label>
                        <select id="ledger-sort" className="input" value={sort}
                            onChange={event => { resetPage(); setSort(event.target.value as typeof sort); }}>
                            <option value="date-desc">Date: newest first</option>
                            <option value="date-asc">Date: oldest first</option>
                            <option value="amount-desc">Amount: largest first</option>
                            <option value="amount-asc">Amount: smallest first</option>
                            <option value="description-asc">Description: A–Z</option>
                        </select>
                    </div>
                </div>

                <div id="ledger-filters" hidden={!showFilters}>
                    {showFilters && (
                        <div className="card mt-md" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 'var(--space-md)' }}>
                            <label className="form-label">Type
                                <select className="input" value={type} onChange={event => { resetPage(); setType(event.target.value as typeof type); }}>
                                    <option value="all">All</option>
                                    <option value="expense">Expenses only</option>
                                    <option value="income">Income only</option>
                                </select>
                            </label>
                            <label className="form-label">Period
                                <select className="input" value={period} onChange={event => { resetPage(); setPeriod(event.target.value as typeof period); }}>
                                    {Object.entries(periods).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
                                </select>
                            </label>
                            <label className="form-label">Category
                                <select className="input" value={categoryId} onChange={event => { resetPage(); setCategoryId(event.target.value); }}>
                                    <option value="">All categories</option>
                                    {categories.map(category => <option key={category.id} value={category.id}>{category.icon} {category.name}</option>)}
                                </select>
                            </label>
                            <label className="form-label">Minimum amount (€)
                                <input className="input" type="number" min="0" step="0.01" value={minAmount}
                                    onChange={event => { resetPage(); setMinAmount(event.target.value); }} />
                            </label>
                            <label className="form-label">Maximum amount (€)
                                <input className="input" type="number" min="0" step="0.01" value={maxAmount}
                                    onChange={event => { resetPage(); setMaxAmount(event.target.value); }} />
                            </label>
                            {period === 'custom' && <>
                                <label className="form-label">From date
                                    <input className="input" type="date" value={customDateFrom}
                                        onChange={event => { resetPage(); setCustomDateFrom(event.target.value); }} />
                                </label>
                                <label className="form-label">To date
                                    <input className="input" type="date" value={customDateTo}
                                        onChange={event => { resetPage(); setCustomDateTo(event.target.value); }} />
                                </label>
                            </>}
                        </div>
                    )}
                </div>

                {chips.length > 0 && (
                    <div className="flex flex-wrap gap-xs mt-sm" aria-label="Active filters">
                        {chips.map(({ label, clear }, index) => (
                            <button key={index} className="btn btn-secondary" aria-label={`Remove filter: ${label}`}
                                onClick={() => { resetPage(); clear(); }}>
                                {label} <X size={14} />
                            </button>
                        ))}
                        <button className="btn btn-ghost" onClick={clearFilters}>Clear all</button>
                    </div>
                )}
            </div>

            {actionError && <p role="alert" className="text-danger mb-sm">{actionError}</p>}
            {deletedTransaction && (
                <div className="flex items-center gap-sm structural-border p-sm mb-sm">
                    <span role="status">Deleted {deletedTransaction.description}.</span>
                    <button className="btn btn-secondary" disabled={busy} onClick={undoDelete}>Undo</button>
                    <button className="btn btn-ghost btn-icon" aria-label="Dismiss undo" disabled={busy}
                        onClick={() => setDeletedTransaction(null)}><X size={16} /></button>
                </div>
            )}

            <div ref={listRegionRef} tabIndex={-1} role="region" aria-label="Transaction results" aria-busy={loading}>
                {loading ? (
                    results ? <p className="text-muted p-md">Updating transactions…</p> : (
                        <div className="card p-md" aria-label="Loading transactions">
                            {[0, 1, 2].map(row => <div key={row} aria-hidden="true" className="bg-border mb-sm" style={{ height: '2rem' }} />)}
                        </div>
                    )
                ) : loadError ? (
                    <div className="card p-md">
                        <p role="alert">Could not load transactions.</p>
                        <button className="btn btn-secondary" onClick={() => setRevision(value => value + 1)}>Retry</button>
                    </div>
                ) : items.length === 0 ? (
                    <div className="card p-lg text-center">
                        <p className="mb-sm">{chips.length ? 'No transactions match your filters.' : 'No transactions yet.'}</p>
                        {chips.length
                            ? <button className="btn btn-secondary" onClick={clearFilters}>Clear filters</button>
                            : <button className="btn btn-primary" onClick={() => setEditor({})}>Add transaction</button>}
                    </div>
                ) : (
                    <div className="card" style={{ padding: 0 }}>
                        {pageIds.length > 0 && (
                            <div className="flex items-center flex-wrap gap-sm p-sm">
                                <label className="flex items-center gap-xs">
                                    <input ref={selectPageRef} type="checkbox" checked={allSelected} disabled={busy}
                                        onChange={event => setSelectedIds(event.target.checked ? pageIds : [])} />
                                    Select this page
                                </label>
                                {selection.length > 0 && <>
                                    <span className="badge badge-success" role="status">{selection.length} selected</span>
                                    <select className="input" style={{ width: 'auto' }} aria-label="Bulk category" value={bulkCategoryId} disabled={busy}
                                        onChange={event => setBulkCategoryId(event.target.value)}>
                                        <option value="">Choose category</option>
                                        {categories.map(category => <option key={category.id} value={category.id}>{category.icon} {category.name}</option>)}
                                    </select>
                                    <button className="btn btn-secondary" disabled={busy || !bulkCategoryId} onClick={categorizeSelection}>Bulk Categorize</button>
                                    <button className="btn btn-danger" disabled={busy}
                                        onClick={() => setDeleteTarget({ ids: selection })}>Bulk Delete</button>
                                </>}
                            </div>
                        )}
                        <div className="transaction-list">
                            {items.map((transaction, index) => {
                                const { id, description, amount } = transaction;
                                const category = categoryMap.get(transaction.categoryId);
                                const date = format(new Date(transaction.date), 'yyyy-MM-dd');
                                const previous = items[index - 1];
                                const startsGroup = groupByDate && (!previous || date !== format(new Date(previous.date), 'yyyy-MM-dd'));
                                return (
                                    <div key={id ?? index}>
                                        {startsGroup && (
                                            <h2 className="p-sm text-sm text-muted" style={{ background: 'var(--bg-glass)' }}>
                                                {format(parseISO(date), 'EEEE d MMMM yyyy')}
                                            </h2>
                                        )}
                                        <div className="ledger-row" style={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr) auto auto', gap: 'var(--space-sm)', padding: 'var(--space-sm) var(--space-md)', borderBottom: '1px solid var(--border-color)', alignItems: 'center' }}>
                                            <input type="checkbox" aria-label={`Select ${description}`} disabled={busy || id === undefined}
                                                checked={id !== undefined && selection.includes(id)}
                                                onChange={event => {
                                                    if (id === undefined) return;
                                                    const checked = event.target.checked;
                                                    setSelectedIds(ids => checked ? [...ids, id] : ids.filter(value => value !== id));
                                                }} />
                                            <div className="transaction-info">
                                                <div className="font-mono text-sm break-words">{description}</div>
                                                <div className="text-tiny font-mono text-muted uppercase">
                                                    {category?.icon} {category?.name}
                                                    {transaction.isRecurring && ' [R]'}
                                                    {!groupByDate && <> · <time dateTime={date}>{format(parseISO(date), 'd MMM yyyy')}</time></>}
                                                </div>
                                            </div>
                                            <div className={`font-mono ${amount < 0 ? 'text-danger' : 'text-success'}`}>
                                                {formatSignedAmount(amount, transaction.currency || 'EUR')}
                                            </div>
                                            <div className="flex gap-xs">
                                                <button className="btn btn-ghost btn-icon" aria-label={`Edit ${description}`} disabled={busy || id === undefined}
                                                    onClick={() => setEditor({ transaction })}><Edit2 size={14} /></button>
                                                <button className="btn btn-ghost btn-icon" aria-label={`Delete ${description}`} disabled={busy || id === undefined}
                                                    onClick={() => { if (id !== undefined) setDeleteTarget({ id, description }); }}>
                                                    <Trash2 size={14} />
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>

            {!loading && !loadError && totalCount > TRANSACTIONS_PER_PAGE && (
                <div className="flex items-center justify-between gap-sm mt-md">
                    <span className="text-tiny text-muted">
                        Showing {currentPage * TRANSACTIONS_PER_PAGE + 1}–{Math.min((currentPage + 1) * TRANSACTIONS_PER_PAGE, totalCount)} of {totalCount}
                    </span>
                    <div className="flex gap-xs">
                        <button className="btn btn-secondary" aria-label="Previous transaction page" disabled={currentPage === 0 || busy}
                            onClick={() => changePage(currentPage - 1)}>Previous</button>
                        <button className="btn btn-secondary" aria-label="Next transaction page" disabled={(currentPage + 1) * TRANSACTIONS_PER_PAGE >= totalCount || busy}
                            onClick={() => changePage(currentPage + 1)}>Next</button>
                    </div>
                </div>
            )}

            {editor && (
                <TransactionForm transaction={editor.transaction} onClose={() => setEditor(null)}
                    onSave={() => { setEditor(null); dataChanged(); }} />
            )}
            {deleteTarget && (
                <ConfirmDialog open title={'id' in deleteTarget ? 'Delete transaction?' : 'Bulk delete transactions?'}
                    description={'id' in deleteTarget
                        ? `Delete “${deleteTarget.description}”?`
                        : `Permanently delete ${deleteTarget.ids.length} ${deleteTarget.ids.length === 1 ? 'transaction' : 'transactions'}?`}
                    confirmLabel={'id' in deleteTarget ? 'Delete transaction' : 'Delete selected'}
                    busy={busy} danger onCancel={() => setDeleteTarget(null)} onConfirm={confirmDelete} />
            )}
        </div>
    );
});
