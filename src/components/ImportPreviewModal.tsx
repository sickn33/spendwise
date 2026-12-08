import { useState } from 'react';
import { X } from 'lucide-react';
import { format } from 'date-fns';
import type { ImportPreviewResult, ImportPreviewItem } from '../services/importer';
import type { Transaction } from '../types';
import { formatCurrency, formatSignedAmount } from '../utils/money';
import { Dialog } from './Dialog';

interface ImportPreviewModalProps {
    preview: ImportPreviewResult;
    existingTransactions?: ReadonlyMap<number, Transaction>;
    onConfirm: (updateExisting: boolean) => void;
    onCancel: () => void;
    importing: boolean;
}

const PAGE_SIZE = 50;
const statusLabels = { new: 'New', modified: 'Will update', duplicate: 'Duplicate' };
const statusClasses = { new: 'bg-success-light', modified: 'bg-warning-light', duplicate: 'bg-glass' };
type Filter = 'all' | ImportPreviewItem['status'];

function formatImportAmount(amount: number, currency: string, signed = false) {
    if (!/^[A-Z]{3}$/i.test(currency)) return `${amount.toFixed(2)} ${currency}`;
    return signed ? formatSignedAmount(amount, currency) : formatCurrency(amount, currency);
}

function TransactionDiff({ item, existing }: { item: ImportPreviewItem; existing?: Transaction }) {
    if (!existing) return <p className="text-xs text-muted">Previous transaction unavailable.</p>;
    const changes = [
        { field: 'Amount', before: formatImportAmount(existing.amount, existing.currency), after: formatImportAmount(item.amount, item.currency) },
        { field: 'Date', before: format(existing.date, 'yyyy-MM-dd'), after: format(item.date, 'yyyy-MM-dd') },
        { field: 'Description', before: existing.description, after: item.description },
        { field: 'Details', before: existing.details ?? '', after: item.details },
        { field: 'Account', before: existing.account ?? '', after: item.account },
        { field: 'Currency', before: existing.currency, after: item.currency },
        { field: 'Category ID', before: String(existing.categoryId), after: String(item.categoryId) }
    ].filter(change => change.before !== change.after);

    return (
        <details className="mt-xs text-xs">
            <summary className="cursor-pointer">View changes</summary>
            <dl className="mt-xs">
                {changes.map(({ field, before, after }) => (
                    <div key={field} className="break-words">
                        <dt className="font-semibold">{field}</dt>
                        <dd>Before: {before || '—'}</dd>
                        <dd>After: {after || '—'}</dd>
                    </div>
                ))}
            </dl>
        </details>
    );
}

export function ImportPreviewModal({ preview, existingTransactions, onConfirm, onCancel, importing }: ImportPreviewModalProps) {
    const [updateExisting, setUpdateExisting] = useState(false);
    const [filter, setFilter] = useState<Filter>('all');
    const [page, setPage] = useState(0);
    const filters = [
        { value: 'all', label: 'All', count: preview.items.length },
        { value: 'new', label: statusLabels.new, count: preview.newCount },
        { value: 'modified', label: statusLabels.modified, count: preview.modifiedCount },
        { value: 'duplicate', label: statusLabels.duplicate, count: preview.duplicateCount }
    ] as const;
    const items = filter === 'all' ? preview.items : preview.items.filter(item => item.status === filter);
    const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
    const currentPage = Math.min(page, pageCount - 1);
    const offset = currentPage * PAGE_SIZE;
    const actionParts = [
        preview.newCount > 0 ? `Import ${preview.newCount} new` : '',
        updateExisting && preview.modifiedCount > 0 ? `Update ${preview.modifiedCount} existing` : ''
    ].filter(Boolean);
    const actionLabel = actionParts.join(' and ') ||
        (preview.modifiedCount ? `Enable update for ${preview.modifiedCount} existing` : 'Import transactions');

    return (
        <Dialog
            titleId="import-preview-title"
            onClose={onCancel}
            busy={importing}
            className="modal max-w-700"
        >
            <div className="flex flex-col" style={{ maxHeight: 'min(calc(90vh - 4px), calc(100dvh - 2.5rem))' }}>
                <div className="modal-header shrink-0">
                    <h2 id="import-preview-title" className="modal-title">Import Preview</h2>
                    <button className="btn-icon" onClick={onCancel} aria-label="Close" disabled={importing}>
                        <X size={20} />
                    </button>
                </div>

                <div className="min-h-0 overflow-y-auto p-md">
                    <div role="group" aria-label="Filter by import status" className="flex flex-wrap gap-xs mb-md">
                        {filters.map(({ value, label, count }) => (
                            <button
                                key={value}
                                type="button"
                                className={`btn ${filter === value ? 'btn-primary' : 'btn-secondary'}`}
                                aria-pressed={filter === value}
                                onClick={() => { setFilter(value); setPage(0); }}
                            >
                                {label} ({count})
                            </button>
                        ))}
                    </div>

                    {preview.modifiedCount > 0 && (
                        <label className="flex items-center gap-sm p-md bg-warning-light mb-md">
                            <input
                                type="checkbox"
                                className="checkbox-lg"
                                checked={updateExisting}
                                disabled={importing}
                                onChange={event => setUpdateExisting(event.target.checked)}
                            />
                            <span>Update modified transactions ({preview.modifiedCount})</span>
                        </label>
                    )}

                    {preview.errors.length > 0 && (
                        <ul className="text-warning mb-md">
                            {preview.errors.map((error, index) => <li key={index}>{error}</li>)}
                        </ul>
                    )}

                    {pageCount > 1 && (
                        <nav aria-label="Import preview pages" className="flex items-center justify-between flex-wrap gap-xs mb-md">
                            <button className="btn btn-secondary" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous page</button>
                            <span role="status">Page {currentPage + 1} of {pageCount}</span>
                            <button className="btn btn-secondary" disabled={currentPage === pageCount - 1} onClick={() => setPage(currentPage + 1)}>Next page</button>
                        </nav>
                    )}

                    <div className="overflow-x-auto">
                        <table className="w-full border-collapse">
                            <thead>
                                <tr className="border-b">
                                    <th scope="col" className="p-sm text-left">Status</th>
                                    <th scope="col" className="p-sm text-left">Date</th>
                                    <th scope="col" className="p-sm text-left">Description</th>
                                    <th scope="col" className="p-sm text-right">Amount</th>
                                </tr>
                            </thead>
                            <tbody>
                                {items.slice(offset, offset + PAGE_SIZE).map((item, index) => (
                                    <tr key={offset + index} className={`border-b ${item.status === 'duplicate' ? 'text-muted' : ''}`}>
                                        <td className="p-sm align-top">
                                            <span className={`inline-block px-sm py-xs text-xs ${statusClasses[item.status]}`}>
                                                {statusLabels[item.status]}
                                            </span>
                                        </td>
                                        <td className="p-sm align-top whitespace-nowrap">{item.date.toLocaleDateString('en-US')}</td>
                                        <td className="p-sm align-top break-words max-w-[200px]">
                                            {item.description}
                                            {item.status === 'modified' && (
                                                <TransactionDiff item={item} existing={item.existingId === undefined ? undefined : existingTransactions?.get(item.existingId)} />
                                            )}
                                        </td>
                                        <td className={`p-sm text-right align-top whitespace-nowrap ${item.amount > 0 ? 'text-success' : 'text-danger'}`}>
                                            {formatImportAmount(item.amount, item.currency, true)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {items.length === 0 && <p className="p-md text-muted">No transactions match this filter.</p>}
                </div>

                <div className="modal-footer sticky bottom-0 shrink-0 flex-wrap">
                    <button className="btn btn-secondary" onClick={onCancel} disabled={importing}>
                        Cancel
                    </button>
                    <button
                        className="btn btn-primary"
                        onClick={() => onConfirm(updateExisting)}
                        disabled={importing || actionParts.length === 0}
                    >
                        {importing ? 'Importing...' : actionLabel}
                    </button>
                </div>
            </div>
        </Dialog>
    );
}
