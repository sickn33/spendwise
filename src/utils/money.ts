export function toCents(amount: number): number {
    const absolute = Math.abs(amount);
    const scaled = absolute * 100;
    let cents = Math.round(scaled);
    // Inspect the decimal digits when binary multiplication is close to a half-cent.
    if (scaled < Number.MAX_SAFE_INTEGER &&
        Math.abs(scaled - Math.floor(scaled) - 0.5) <= scaled * Number.EPSILON) {
        const [whole, fraction = ''] = absolute.toString().split('.');
        cents = Number(whole) * 100 + Number(fraction.slice(0, 2).padEnd(2, '0'));
        if (Number(fraction[2]) >= 5) cents++;
    }
    return cents === 0 ? 0 : Math.sign(amount) * cents;
}

export function fromCents(cents: number): number {
    return cents / 100;
}

export function sumAmounts(values: Iterable<number>): number {
    let cents = 0;
    for (const amount of values) cents += toCents(amount);
    return fromCents(cents);
}

export function roundCurrency(amount: number): number {
    return fromCents(toCents(amount));
}

export function addAmounts(a: number, b: number): number {
    return fromCents(toCents(a) + toCents(b));
}

export function subtractAmounts(a: number, b: number): number {
    return fromCents(toCents(a) - toCents(b));
}

interface CurrencyFormatOptions {
    signed?: boolean;
    maximumFractionDigits?: number;
}

const formatters = new Map<string, Intl.NumberFormat>();

export function formatCurrency(amount: number, currency = 'EUR', options: CurrencyFormatOptions = {}): string {
    const { signed = false, maximumFractionDigits } = options;
    const currencyCode = currency.toUpperCase();
    const signDisplay = signed && amount > 0 ? 'always' : 'auto';
    const key = `${currencyCode}:${signDisplay}:${maximumFractionDigits ?? ''}`;
    let formatter = formatters.get(key);
    if (!formatter) {
        formatter = new Intl.NumberFormat(undefined, {
            style: 'currency',
            currency: currencyCode,
            signDisplay,
            maximumFractionDigits
        });
        formatters.set(key, formatter);
    }
    return formatter.format(amount);
}

export function formatSignedAmount(amount: number, currency = 'EUR'): string {
    return formatCurrency(amount, currency, { signed: true });
}
