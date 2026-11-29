export interface MemoryCache {
	get<T = unknown>(key: string): Promise<T | undefined>;
	set<T>(key: string, value: T, ttlMs?: number): Promise<T>;
	del(key: string): Promise<boolean>;
}

/** In-process async key/value store with optional TTL (ms); expired entries are dropped on read. */
export function createMemoryCache(): MemoryCache {
	const store = new Map<string, { value: unknown; expiresAt?: number }>();
	return {
		async get<T = unknown>(key: string): Promise<T | undefined> {
			const entry = store.get(key);
			if (!entry) return undefined;
			if (entry.expiresAt !== undefined && Date.now() >= entry.expiresAt) {
				store.delete(key);
				return undefined;
			}
			return entry.value as T;
		},
		async set<T>(key: string, value: T, ttlMs?: number): Promise<T> {
			store.set(key, {value, expiresAt: ttlMs !== undefined ? Date.now() + ttlMs : undefined});
			return value;
		},
		async del(key: string): Promise<boolean> {
			return store.delete(key);
		},
	};
}
