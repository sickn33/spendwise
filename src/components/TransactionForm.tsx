import { useState, useEffect, useCallback, memo, useRef } from 'react';
import { getCategories, addTransaction, updateTransaction } from '../db/database';
import { classifyTransaction, learnFromCorrection } from '../services/classifier';
import type { Category, Transaction } from '../types';
import { X } from 'lucide-react';
import { format, isValid, parseISO } from 'date-fns';
import { Dialog } from './Dialog';

interface TransactionFormProps {
    transaction?: Transaction;
    onClose: () => void;
    onSave?: () => void;
}

export const TransactionForm = memo(function TransactionForm({ transaction, onClose, onSave }: TransactionFormProps) {
    const [categories, setCategories] = useState<Category[]>([]);
    const [amount, setAmount] = useState('');
    const [description, setDescription] = useState('');
    const [details, setDetails] = useState('');
    const [date, setDate] = useState(format(new Date(), 'yyyy-MM-dd'));
    const [categoryId, setCategoryId] = useState<number | null>(null);
    const [isRecurring, setIsRecurring] = useState(false);
    const [isExpense, setIsExpense] = useState(true);
    const [saving, setSaving] = useState(false);
    const [fieldError, setFieldError] = useState<{ field: 'amount' | 'description' | 'date' | 'category'; message: string } | null>(null);
    const [saveError, setSaveError] = useState('');
    const manualCategory = useRef(false);
    const suggestionRevision = useRef(0);
    const amountInputRef = useRef<HTMLInputElement>(null);

    const loadCategories = useCallback(async () => {
        const cats = await getCategories();
        setCategories(cats);

        // Set default category if not editing
        if (!transaction) {
            const defaultCat = cats.find(c => c.name === 'Other expenses');
            const defaultId = defaultCat?.id;
            if (defaultId && !manualCategory.current) setCategoryId(current => current ?? defaultId);
        }
    }, [transaction]);

    useEffect(() => {
        manualCategory.current = false;
        void loadCategories().catch(error => {
            console.error('Error loading categories:', error);
            setSaveError('Categories could not be loaded.');
        });
        if (transaction) {
            setAmount(Math.abs(transaction.amount).toString());
            setDescription(transaction.description);
            setDetails(transaction.details);
            setDate(format(new Date(transaction.date), 'yyyy-MM-dd'));
            setCategoryId(transaction.categoryId);
            setIsRecurring(transaction.isRecurring);
            setIsExpense(transaction.amount < 0);
        }
        return () => { suggestionRevision.current += 1; };
    }, [transaction, loadCategories]);

    async function handleDescriptionBlur() {
        if (!description.trim() || transaction || manualCategory.current) return;
        const revision = ++suggestionRevision.current;
        try {
            const classification = await classifyTransaction(description, details, isExpense ? -1 : 1);
            if (revision !== suggestionRevision.current || manualCategory.current) return;
            if (classification.confidence > 0.5 && categories.some(
                category => category.id === classification.categoryId && category.isIncome === !isExpense
            )) {
                setCategoryId(classification.categoryId);
            }
        } catch (error) {
            console.error('Error suggesting a category:', error);
        }
    }

    function handleTypeChange(expense: boolean) {
        if (expense === isExpense) return;
        suggestionRevision.current += 1;
        setIsExpense(expense);
        const selectedIsCompatible = categories.some(
            category => category.id === categoryId && category.isIncome === !expense
        );
        if (!selectedIsCompatible) {
            const fallback = categories.find(category => category.isIncome === !expense);
            setCategoryId(fallback?.id ?? null);
        }
    }

    async function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        if (saving) return;
        setSaveError('');
        const normalizedAmount = amount.trim().replace(',', '.');
        const parsedAmount = Number(normalizedAmount);
        const parsedDate = parseISO(date);
        if (!/^\d+(?:\.\d{1,2})?$/.test(normalizedAmount) || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
            setFieldError({ field: 'amount', message: 'Enter an amount greater than zero with at most two decimal places.' });
            return;
        }
        if (!description.trim()) {
            setFieldError({ field: 'description', message: 'Enter a description.' });
            return;
        }
        if (!isValid(parsedDate)) {
            setFieldError({ field: 'date', message: 'Enter a valid transaction date.' });
            return;
        }

        if (!categoryId || !availableCategories.some(category => category.id === categoryId)) {
            setFieldError({ field: 'category', message: 'Select a category.' });
            return;
        }

        setSaving(true);
        setFieldError(null);
        try {
            const finalAmount = isExpense ? -Math.abs(parsedAmount) : Math.abs(parsedAmount);

            if (transaction?.id) {
                await updateTransaction(transaction.id, {
                    amount: finalAmount,
                    description: description.trim(),
                    details,
                    date: parsedDate,
                    categoryId,
                    isRecurring
                });
                // Learn from correction if category changed
                if (transaction.categoryId !== categoryId) {
                    learnFromCorrection(description, categoryId);
                }
            } else {
                await addTransaction({
                    amount: finalAmount,
                    description: description.trim(),
                    details,
                    date: parsedDate,
                    categoryId,
                    currency: 'EUR',
                    account: '',
                    isContabilized: true,
                    isRecurring,
                    tags: []
                });
                learnFromCorrection(description.trim(), categoryId);
            }

            onSave?.();
            onClose();
        } catch (error) {
            console.error('Error saving transaction:', error);
            setSaveError('The transaction could not be saved. Please try again.');
        } finally {
            setSaving(false);
        }
    }

    const availableCategories = categories.filter(category =>
        category.isIncome === !isExpense
        || (transaction && category.id === transaction.categoryId && isExpense === (transaction.amount < 0))
    );
    const fieldAttributes = (field: NonNullable<typeof fieldError>['field']) => ({
        'aria-invalid': fieldError?.field === field || undefined,
        'aria-describedby': fieldError?.field === field ? 'transaction-form-error' : undefined,
    });

    return (
        <Dialog titleId="transaction-dialog-title" onClose={onClose} busy={saving} initialFocusRef={amountInputRef} className="max-w-[28rem] bg-paper structural-border shadow-none">
                {/* Header */}
                <div className="flex items-center justify-between p-md border-b border-border">
                    <h2 id="transaction-dialog-title" className="text-sm font-mono uppercase tracking-wider">
                        {transaction ? 'EDIT TRANSACTION' : 'NEW TRANSACTION'}
                    </h2>
                    <button 
                        className="btn btn-ghost btn-icon structural-border border-0" 
                        onClick={onClose}
                        disabled={saving}
                        title="Close"
                        aria-label="Close"
                    >
                        <X size={20} />
                    </button>
                </div>

                <form onSubmit={handleSubmit} noValidate>
                    <div className="p-md space-y-md">
                        {/* Transaction Type Toggle */}
                        <div className="transaction-type-toggle grid grid-cols-2 gap-px border">
                            <button
                                type="button"
                                className={`p-sm text-center font-mono uppercase text-xs tracking-wider transition-colors ${isExpense ? 'bg-ink text-paper' : 'bg-paper text-text hover:bg-concrete'}`}
                                onClick={() => handleTypeChange(true)}
                                aria-pressed={isExpense}
                            >
                                Expense
                            </button>
                            <button
                                type="button"
                                className={`p-sm text-center font-mono uppercase text-xs tracking-wider transition-colors ${!isExpense ? 'bg-ink text-paper' : 'bg-paper text-text hover:bg-concrete'}`}
                                onClick={() => handleTypeChange(false)}
                                aria-pressed={!isExpense}
                            >
                                Income
                            </button>
                        </div>

                        {/* Amount */}
                        <div>
                            <label htmlFor="transaction-amount" className="text-tiny font-mono uppercase text-muted mb-xs block">
                                Amount
                            </label>
                            <div className="relative">
                                <span className="absolute left-sm top-1/2 -translate-y-1/2 font-mono text-lg text-muted">€</span>
                                <input
                                    ref={amountInputRef}
                                    type="text"
                                    id="transaction-amount"
                                    inputMode="decimal"
                                    className="w-full bg-paper text-ink border border-border p-sm pl-8 font-mono text-xl focus:outline-none focus:border-ink focus:ring-1 focus:ring-ink placeholder:text-muted"
                                    placeholder="0.00"
                                    value={amount}
                                    onChange={e => setAmount(e.target.value)}
                                    required
                                    {...fieldAttributes('amount')}
                                />
                            </div>
                        </div>

                        {/* Description */}
                        <div>
                            <label htmlFor="transaction-description" className="text-tiny font-mono uppercase text-muted mb-xs block">
                                Description
                            </label>
                            <input
                                type="text"
                                id="transaction-description"
                                className="w-full bg-paper text-ink border border-border p-sm font-mono text-sm focus:outline-none focus:border-ink focus:ring-1 focus:ring-ink placeholder:text-muted"
                                placeholder="e.g. Grocery shopping"
                                value={description}
                                onChange={e => {
                                    suggestionRevision.current += 1;
                                    setDescription(e.target.value);
                                }}
                                onBlur={handleDescriptionBlur}
                                required
                                {...fieldAttributes('description')}
                            />
                        </div>

                        {/* Date */}
                        <div>
                            <label htmlFor="transaction-date" className="text-tiny font-mono uppercase text-muted mb-xs block">
                                Date
                            </label>
                            <input
                                type="date"
                                id="transaction-date"
                                className="w-full bg-paper text-ink border border-border p-sm font-mono text-sm focus:outline-none focus:border-ink focus:ring-1 focus:ring-ink uppercase"
                                value={date}
                                onChange={e => setDate(e.target.value)}
                                required
                                {...fieldAttributes('date')}
                            />
                        </div>

                        {/* Category */}
                        <div>
                            <label htmlFor="transaction-category" className="text-tiny font-mono uppercase text-muted mb-xs block">
                                Category
                            </label>
                            <select
                                id="transaction-category"
                                className="w-full bg-paper text-ink border border-border p-sm font-mono text-sm focus:outline-none focus:border-ink focus:ring-1 focus:ring-ink"
                                value={categoryId ?? ''}
                                onChange={event => {
                                    manualCategory.current = true;
                                    suggestionRevision.current += 1;
                                    setCategoryId(Number(event.target.value) || null);
                                }}
                                required
                                {...fieldAttributes('category')}
                            >
                                <option value="" disabled>Select category</option>
                                {availableCategories.map(category => (
                                    <option key={category.id} value={category.id}>{category.name}</option>
                                ))}
                            </select>
                        </div>

                        {/* Details (optional) */}
                        <div>
                            <label htmlFor="transaction-notes" className="text-tiny font-mono uppercase text-muted mb-xs block">
                                NOTES (OPTIONAL)
                            </label>
                            <input
                                type="text"
                                id="transaction-notes"
                                className="w-full bg-paper text-ink border border-border p-sm font-mono text-sm focus:outline-none focus:border-ink focus:ring-1 focus:ring-ink placeholder:text-muted"
                                placeholder="..."
                                value={details}
                                onChange={e => {
                                    suggestionRevision.current += 1;
                                    setDetails(e.target.value);
                                }}
                            />
                        </div>

                        {/* Recurring */}
                        <div className="flex items-center gap-sm pt-xs">
                            <input
                                type="checkbox"
                                id="recurring"
                                checked={isRecurring}
                                onChange={e => setIsRecurring(e.target.checked)}
                                className="w-6 h-6 border-2 border-border text-ink focus:ring-ink rounded-none"
                            />
                            <label htmlFor="recurring" className="font-mono text-xs uppercase cursor-pointer select-none">
                                RECURRING
                            </label>
                        </div>

                        {fieldError && (
                            <p id="transaction-form-error" role="alert" className="text-xs text-danger font-mono">
                                {fieldError.message}
                            </p>
                        )}
                        {saveError && <p role="alert" className="text-xs text-danger font-mono">{saveError}</p>}
                    </div>

                    <div className="p-md border-t border-border flex justify-end gap-sm bg-concrete/20">
                        <button 
                            type="button" 
                            className="btn btn-secondary text-xs uppercase tracking-wider" 
                            onClick={onClose}
                            disabled={saving}
                        >
                            Cancel
                        </button>
                        <button 
                            type="submit" 
                            className="btn btn-primary text-xs uppercase tracking-wider" 
                            disabled={saving}
                        >
                            {saving ? 'Processing...' : (transaction ? 'UPDATE' : 'SAVE')}
                        </button>
                    </div>
                </form>
        </Dialog>
    );
});
