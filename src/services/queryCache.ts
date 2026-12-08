const MAX_CACHED_QUERIES = 64;
const results = new Map<string, unknown>();
const pending = new Map<string, Promise<unknown>>();
let ledgerVersion = 0;

export function getOrLoad<T>(key: string, loader: () => Promise<T>): Promise<T> {
    if (results.has(key)) {
        const value = results.get(key) as T;
        results.delete(key);
        results.set(key, value);
        return Promise.resolve(value);
    }

    const existing = pending.get(key);
    if (existing) return existing as Promise<T>;

    const request: Promise<T> = Promise.resolve().then(loader).then(value => {
        // Invalidation may have removed or replaced this request while it was loading.
        if (pending.get(key) === request) {
            pending.delete(key);
            results.set(key, value);
            if (results.size > MAX_CACHED_QUERIES) {
                results.delete(results.keys().next().value!);
            }
        }
        return value;
    }, (error: unknown) => {
        if (pending.get(key) === request) pending.delete(key);
        throw error;
    });

    pending.set(key, request);
    return request;
}

export function invalidateQueryCache(prefix?: string): void {
    if (prefix === undefined) {
        results.clear();
        pending.clear();
        return;
    }
    for (const key of results.keys()) {
        if (key.startsWith(prefix)) results.delete(key);
    }
    for (const key of pending.keys()) {
        if (key.startsWith(prefix)) pending.delete(key);
    }
}

export function getLedgerVersion(): number {
    return ledgerVersion;
}

export function bumpLedgerVersion(): void {
    ledgerVersion++;
}
