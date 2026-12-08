import { useState, useEffect, useCallback, memo, useRef } from 'react';
import { getBudgets, addBudget, updateBudget, deleteBudget, getCategories } from '../db/database';
import type { Budget, Category } from '../types';
import { startOfMonth, endOfMonth, startOfWeek, endOfWeek, differenceInCalendarDays } from 'date-fns';
import { Plus, Edit2, Trash2, X, TrendingUp, AlertTriangle } from 'lucide-react';
import { Dialog } from './Dialog';
import { ConfirmDialog } from './ConfirmDialog';
import { getCategorySpendMap } from '../services/analytics';
import { formatCurrency, fromCents, toCents } from '../utils/money';

const emptyBudgetForm = { categoryId: 0, amount: '', period: 'monthly' as Budget['period'] };
const weekOptions = { weekStartsOn: 1 } as const;

async function loadPeriodSpend(period: Budget['period'], now: Date) {
    const start = period === 'weekly' ? startOfWeek(now, weekOptions) : startOfMonth(now);
    const end = period === 'weekly' ? endOfWeek(now, weekOptions) : endOfMonth(now);
    return {
        spend: await getCategorySpendMap(start, end),
        elapsedDays: differenceInCalendarDays(now, start) + 1,
        periodDays: differenceInCalendarDays(end, start) + 1,
    };
}

async function calculateProgress(budgets: Budget[], categories: Category[], now: Date) {
    const periods = [...new Set(budgets.map(budget => budget.period))];
    const spending = new Map(await Promise.all(
        periods.map(async period => [period, await loadPeriodSpend(period, now)] as const)
    ));
    const categoryMap = new Map(categories.map(category => [category.id, category]));

    return budgets.map(budget => {
        const { spend, elapsedDays, periodDays } = spending.get(budget.period)!;
        const spent = toCents(spend.get(budget.categoryId) ?? 0);
        const limit = toCents(budget.amount);
        const projected = Math.round(spent * periodDays / elapsedDays);

        return {
            budget,
            category: categoryMap.get(budget.categoryId),
            spent,
            limit,
            remaining: limit - spent,
            percentage: limit > 0 ? spent / limit * 100 : 0,
            isOverBudget: spent > limit,
            projected,
        };
    });
}

export const BudgetManager = memo(function BudgetManager({ refreshKey = 0 }: { refreshKey?: number }) {
    const [budgets, setBudgets] = useState<Budget[]>([]);
    const [categories, setCategories] = useState<Category[]>([]);
    const [budgetProgress, setBudgetProgress] = useState<Awaited<ReturnType<typeof calculateProgress>>>([]);
    const [loading, setLoading] = useState(true);
    const [showForm, setShowForm] = useState(false);
    const [editingBudget, setEditingBudget] = useState<Budget | null>(null);
    const [formData, setFormData] = useState(emptyBudgetForm);
    const [formError, setFormError] = useState('');
    const [deleteTarget, setDeleteTarget] = useState<number | null>(null);
    const [deleting, setDeleting] = useState(false);
    const requestSequence = useRef(0);
    const categoryRef = useRef<HTMLSelectElement>(null);
    const periodRef = useRef<HTMLSelectElement>(null);

    const loadData = useCallback(async () => {
        const requestId = ++requestSequence.current;
        setLoading(true);
        try {
            const [b, c] = await Promise.all([
                getBudgets(),
                getCategories()
            ]);
            const progress = await calculateProgress(b, c, new Date());
            if (requestId !== requestSequence.current) return;
            setBudgets(b);
            setCategories(c);
            setBudgetProgress(progress);
        } catch (error) {
            console.error('Error loading budgets:', error);
        } finally {
            if (requestId === requestSequence.current) setLoading(false);
        }
    }, []);

    useEffect(() => {
        loadData();
    }, [loadData, refreshKey]);

    const resetForm = useCallback(() => {
        setEditingBudget(null);
        setFormData(emptyBudgetForm);
        setFormError('');
        setShowForm(false);
    }, []);

    const handleSubmit = useCallback(async (e: React.FormEvent) => {
        e.preventDefault();
        const amount = fromCents(toCents(Number(formData.amount.replace(',', '.'))));
        if (!formData.categoryId || !Number.isFinite(amount) || amount <= 0) {
            setFormError('Choose a category and enter a budget greater than zero.');
            return;
        }

        const budgetData = {
            categoryId: formData.categoryId,
            amount,
            period: formData.period
        };

        if (editingBudget) {
            await updateBudget(editingBudget.id!, budgetData);
        } else {
            await addBudget(budgetData);
        }

        resetForm();
        loadData();
    }, [formData, editingBudget, resetForm, loadData]);

    const handleDelete = useCallback((id: number) => {
        setDeleteTarget(id);
    }, []);

    const confirmDelete = useCallback(async () => {
        if (deleteTarget === null) return;
        setDeleting(true);
        try {
            await deleteBudget(deleteTarget);
            setDeleteTarget(null);
            loadData();
        } finally {
            setDeleting(false);
        }
    }, [deleteTarget, loadData]);

    const handleEdit = useCallback((budget: Budget) => {
        setEditingBudget(budget);
        setFormData({
            categoryId: budget.categoryId,
            amount: budget.amount.toString(),
            period: budget.period
        });
        setShowForm(true);
    }, []);

    const categoriesWithoutBudget = categories.filter(
        c => !c.isIncome && !budgets.some(b => b.categoryId === c.id)
    );

    if (loading) {
        return (
            <div className="flex justify-center p-xl">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-ink"></div>
            </div>
        );
    }

    return (
        <div className="space-y-md">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div>
                    <h1 className="text-xl font-bold tracking-tight">BUDGET MANAGER</h1>
                    <p className="text-xs font-mono text-muted uppercase tracking-wider mt-1">
                        BUDGET CONTROL
                    </p>
                </div>
                <button 
                    className="btn btn-primary flex items-center gap-xs text-xs uppercase tracking-wider" 
                    onClick={() => setShowForm(true)}
                >
                    <Plus size={16} />
                    NEW BUDGET
                </button>
            </div>

            {/* Budget Grid */}
            {budgetProgress.length > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-md">
                    {budgetProgress.map(progress => (
                        <div
                            key={progress.budget.id}
                            className={`bg-paper structural-border p-md relative group hover:border-ink transition-colors ${progress.isOverBudget ? 'border-danger' : ''}`}
                        >
                            {/* Card Header */}
                            <div className="flex items-start justify-between mb-md">
                                <div className="flex items-center gap-sm">
                                    <span className="text-xl">{progress.category?.icon}</span>
                                    <div>
                                        <div className="font-bold tracking-tight">{progress.category?.name}</div>
                                        <div className="text-tiny font-mono uppercase text-muted">{progress.budget.period}</div>
                                    </div>
                                </div>
                                <div className="flex gap-px text-muted/50 group-hover:opacity-100 transition-opacity">
                                    <button
                                        className="p-xs hover:bg-concrete text-ink"
                                        onClick={() => handleEdit(progress.budget)}
                                        title="Edit"
                                    >
                                        <Edit2 size={14} />
                                    </button>
                                    <button
                                        className="p-xs hover:bg-concrete text-ink hover:text-danger"
                                        onClick={() => handleDelete(progress.budget.id!)}
                                        title="Delete"
                                    >
                                        <Trash2 size={14} />
                                    </button>
                                </div>
                            </div>

                            {/* Data Grid */}
                            <div className="grid grid-cols-2 gap-sm mb-md border-t border-b border-border py-sm border-dashed">
                                <div>
                                    <span className="text-tiny font-mono uppercase text-muted block mb-1"> SPENT</span>
                                    <div className={`text-lg font-mono font-bold ${progress.isOverBudget ? 'text-danger' : ''}`}>
                                        {formatCurrency(fromCents(progress.spent))}
                                    </div>
                                </div>
                                <div className="text-right">
                                    <span className="text-tiny font-mono uppercase text-muted block mb-1">BUDGET</span>
                                    <div className="text-lg font-mono font-bold">
                                        {formatCurrency(fromCents(progress.limit))}
                                    </div>
                                </div>
                            </div>

                            {/* Progress Bar */}
                            <div className="mb-sm">
                                <div className="h-1 w-full bg-border">
                                    <div
                                        className={`h-full transition-all duration-500 ${progress.isOverBudget ? 'bg-danger' : 'bg-ink'}`}
                                        style={{ width: `${Math.min(progress.percentage, 100)}%` }}
                                    />
                                </div>
                            </div>

                            {/* Footer Status */}
                            <div className="flex items-center justify-between text-xs font-mono">
                                {progress.isOverBudget ? (
                                    <div className="text-danger flex items-center gap-xs">
                                        <AlertTriangle size={14} />
                                        <span>OVER LIMIT {formatCurrency(fromCents(-progress.remaining))}</span>
                                    </div>
                                ) : (
                                    <div className="text-muted flex items-center gap-xs">
                                        <TrendingUp size={14} />
                                        <span>REMAINING {formatCurrency(fromCents(progress.remaining))}</span>
                                    </div>
                                )}
                                <div className="text-ink">{progress.percentage.toFixed(0)}%</div>
                            </div>
                            <p className="text-xs text-muted mt-sm">
                                {progress.projected > progress.limit ? 'Projected overrun' : 'On track'}
                                {' · '}Projected spend {formatCurrency(fromCents(progress.projected))}
                            </p>
                        </div>
                    ))}
                </div>
            ) : (
                <div className="flex flex-col items-center justify-center p-xl border border-dashed border-border text-center bg-paper structural-border">
                    <AlertTriangle size={32} className="text-muted mb-md text-muted/50" />
                    <h3 className="text-sm font-mono uppercase text-muted mb-xs">NO ACTIVE BUDGET</h3>
                    <p className="text-muted text-sm max-w-[20rem] mb-md">
                        Set spending limits by category to monitor your goals.
                    </p>
                    <button 
                        className="btn btn-primary text-xs uppercase tracking-wider" 
                        onClick={() => setShowForm(true)}
                    >
                        START SETUP
                    </button>
                </div>
            )}

            {/* Modal */}
            {showForm && (
                <Dialog titleId="budget-dialog-title" onClose={resetForm} initialFocusRef={editingBudget ? periodRef : categoryRef} className="max-w-[24rem] bg-paper structural-border shadow-none">
                        <div className="flex items-center justify-between p-md border-b border-border">
                            <h2 id="budget-dialog-title" className="text-sm font-mono uppercase tracking-wider">
                                {editingBudget ? 'EDIT BUDGET' : 'NEW BUDGET'}
                            </h2>
                            <button 
                                className="btn btn-ghost btn-icon structural-border border-0" 
                                onClick={resetForm}
                                aria-label="Close budget dialog"
                            >
                                <X size={20} />
                            </button>
                        </div>

                        <form onSubmit={handleSubmit} className="p-md space-y-md">
                            <div>
                                <label htmlFor="budget-category" className="text-tiny font-mono uppercase text-muted mb-xs block">CATEGORY</label>
                                <select
                                    id="budget-category"
                                    ref={categoryRef}
                                    className="w-full bg-paper border border-border p-sm font-mono text-sm focus:outline-none focus:border-ink appearance-none rounded-none"
                                    value={formData.categoryId}
                                    onChange={e => setFormData({ ...formData, categoryId: parseInt(e.target.value) })}
                                    disabled={!!editingBudget}
                                >
                                    <option value={0}>SELECT CATEGORY...</option>
                                    {(editingBudget ? categories : categoriesWithoutBudget)
                                        .filter(c => !c.isIncome)
                                        .map(c => (
                                            <option key={c.id} value={c.id}>{c.icon} {c.name}</option>
                                        ))
                                    }
                                </select>
                            </div>

                            <div>
                                <label htmlFor="budget-period" className="text-tiny font-mono uppercase text-muted mb-xs block">PERIOD</label>
                                <select
                                    id="budget-period"
                                    ref={periodRef}
                                    className="input"
                                    value={formData.period}
                                    onChange={e => setFormData({ ...formData, period: e.target.value as Budget['period'] })}
                                >
                                    <option value="monthly">Monthly</option>
                                    <option value="weekly">Weekly</option>
                                </select>
                            </div>
                            <div>
                                <label htmlFor="budget-amount" className="text-tiny font-mono uppercase text-muted mb-xs block">
                                    {formData.period.toUpperCase()} BUDGET (€)
                                </label>
                                <input
                                    id="budget-amount"
                                    type="number"
                                    className="w-full bg-paper border border-border p-sm font-mono text-sm focus:outline-none focus:border-ink"
                                    placeholder="0.00"
                                    step="0.01"
                                    min="0.01"
                                    value={formData.amount}
                                    onChange={e => setFormData({ ...formData, amount: e.target.value })}
                                />
                            </div>

                            {formError && <p role="alert" className="text-xs text-danger font-mono">{formError}</p>}

                            <div className="pt-md border-t border-border flex justify-end gap-sm">
                                <button type="button" className="btn btn-secondary text-xs uppercase tracking-wider" onClick={resetForm}>
                                    CANCEL
                                </button>
                                <button
                                    type="submit"
                                    className="btn btn-primary text-xs uppercase tracking-wider"
                                    disabled={!formData.categoryId || !formData.amount}
                                >
                                    {editingBudget ? 'SAVE CHANGES' : 'CREATE BUDGET'}
                                </button>
                            </div>
                        </form>
                </Dialog>
            )}
            <ConfirmDialog
                open={deleteTarget !== null}
                title="Delete budget?"
                description="This removes the selected budget limit. Transactions are not deleted."
                confirmLabel="Delete budget"
                danger
                busy={deleting}
                onCancel={() => setDeleteTarget(null)}
                onConfirm={() => void confirmDelete()}
            />
        </div>
    );
});
