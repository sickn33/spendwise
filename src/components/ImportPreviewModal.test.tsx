import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ImportPreviewModal } from './ImportPreviewModal';
import { formatCurrency, formatSignedAmount } from '../utils/money';

describe('ImportPreviewModal', () => {
  it('confirms whether modified rows should be updated', () => {
    const onConfirm = vi.fn();
    render(
      <ImportPreviewModal
        importing={false}
        onCancel={() => {}}
        onConfirm={onConfirm}
        preview={{
          success: true,
          newCount: 1,
          duplicateCount: 1,
          modifiedCount: 1,
          errors: [],
          items: [
            { date: new Date(2026, 0, 1), description: 'New row', details: '', amount: -10, currency: 'EUR', account: '', categoryId: 1, status: 'new' },
            { date: new Date(2026, 0, 2), description: 'Changed row', details: '', amount: -20, currency: 'EUR', account: '', categoryId: 1, status: 'modified', existingId: 7 },
          ],
        }}
      />
    );

    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('dialog', { name: 'Import Preview' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /import 1 new and update 1 existing/i }));

    expect(onConfirm).toHaveBeenCalledWith(true);
    expect(screen.getByText('Changed row')).toBeInTheDocument();
  });

  it('disables modified-only imports until updates are explicitly enabled', () => {
    const onConfirm = vi.fn();
    render(
      <ImportPreviewModal
        importing={false}
        onCancel={() => {}}
        onConfirm={onConfirm}
        preview={{
          success: true,
          newCount: 0,
          duplicateCount: 0,
          modifiedCount: 1,
          errors: [],
          items: [
            { date: new Date(2026, 0, 2), description: 'Changed row', details: '', amount: 20, currency: 'EUR', account: '', categoryId: 1, status: 'modified', existingId: 7 },
          ],
        }}
      />
    );

    const button = screen.getByRole('button', { name: /enable update for 1 existing/i });
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    const enabledButton = screen.getByRole('button', { name: /update 1 existing/i });
    expect(enabledButton).toBeEnabled();
    fireEvent.click(enabledButton);
    expect(onConfirm).toHaveBeenCalledWith(true);
    expect(screen.getByText(formatSignedAmount(20))).toBeInTheDocument();
  });
  it('filters statuses, paginates all rows, and displays before and after values for updates', () => {
    const date = new Date(2026, 0, 2);
    const item = { date, description: 'Imported coffee', details: '', amount: -20, currency: 'EUR', account: '', categoryId: 1 };
    const existing = {
      ...item, id: 7, amount: -15, details: 'Old note', createdAt: date, updatedAt: date,
      tags: [], isRecurring: false, isContabilized: false
    };
    render(<ImportPreviewModal
      importing={false}
      onCancel={() => {}}
      onConfirm={() => {}}
      existingTransactions={new Map([[7, existing]])}
      preview={{
        success: true, newCount: 50, modifiedCount: 1, duplicateCount: 1, errors: [],
        items: [
          ...Array.from({ length: 50 }, (_, index) => ({ ...item, status: 'new' as const, description: `New row ${index + 1}` })),
          { ...item, status: 'modified', existingId: 7 },
          { ...item, status: 'duplicate', description: 'Duplicate coffee' }
        ]
      }}
    />);

    expect(screen.getByText('New row 50')).toBeInTheDocument();
    expect(screen.queryByText('Imported coffee')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.getByRole('status')).toHaveTextContent('Page 2 of 2');
    expect(screen.getByText('Duplicate coffee')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Will update (1)' }));
    expect(screen.getByRole('button', { name: 'Will update (1)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Duplicate coffee')).not.toBeInTheDocument();
    const summary = screen.getByText('View changes');
    summary.parentElement?.setAttribute('open', '');
    expect(screen.getByText(`Before: ${formatCurrency(-15)}`)).toBeVisible();
    expect(screen.getByText(`After: ${formatCurrency(-20)}`)).toBeVisible();
    expect(screen.getByText('Before: Old note')).toBeVisible();
  });

});
