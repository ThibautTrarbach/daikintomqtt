export interface MemoryCache {
    get<T = unknown>(key: string): Promise<T | undefined>;
    set<T>(key: string, value: T, ttlMs?: number): Promise<T>;
    del(key: string): Promise<boolean>;
}
export declare function createMemoryCache(): MemoryCache;
