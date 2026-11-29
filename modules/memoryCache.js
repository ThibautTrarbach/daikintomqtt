"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createMemoryCache = createMemoryCache;
function createMemoryCache() {
    const store = new Map();
    return {
        async get(key) {
            const entry = store.get(key);
            if (!entry)
                return undefined;
            if (entry.expiresAt !== undefined && Date.now() >= entry.expiresAt) {
                store.delete(key);
                return undefined;
            }
            return entry.value;
        },
        async set(key, value, ttlMs) {
            store.set(key, { value, expiresAt: ttlMs !== undefined ? Date.now() + ttlMs : undefined });
            return value;
        },
        async del(key) {
            return store.delete(key);
        },
    };
}
//# sourceMappingURL=memoryCache.js.map