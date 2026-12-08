import { describe, expect, it } from 'vitest';
import { addAmounts, formatCurrency, formatSignedAmount, fromCents, roundCurrency, subtractAmounts, sumAmounts, toCents } from './money';

describe('money utilities', () => {
    it('sums and subtracts decimal amounts in cents', () => {
        expect(sumAmounts(new Set([0.1, 0.2]))).toBe(0.3);
        expect(sumAmounts([0.1, 0.2, -0.3])).toBe(0);
        expect(addAmounts(0.1, 0.2)).toBe(0.3);
        expect(subtractAmounts(0.3, 0.1)).toBe(0.2);
        expect(fromCents(-1250)).toBe(-12.5);
    });

    it('rounds decimal ties away from zero without advancing smaller amounts', () => {
        expect(toCents(1.005)).toBe(101);
        expect(toCents(-10.075)).toBe(-1008);
        expect(toCents(1.0049999999999997)).toBe(100);
        expect(toCents(-0.001)).toBe(0);
        expect(roundCurrency(12.344)).toBe(12.34);
    });

    it('uses the locale currency format with explicit signs', () => {
        const formatter = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'EUR', signDisplay: 'always' });
        expect(formatCurrency(-12.5)).toBe(formatter.format(-12.5));
        expect(formatSignedAmount(-12.5)).toBe(formatter.format(-12.5));
        expect(formatSignedAmount(12.5)).toBe(formatter.format(12.5));
        expect(formatSignedAmount(0)).toBe(formatCurrency(0));
        expect(formatCurrency(12.5, 'USD', { maximumFractionDigits: 0 }))
            .toBe(new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(12.5));
    });
});
