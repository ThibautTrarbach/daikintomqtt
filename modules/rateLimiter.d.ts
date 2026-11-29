interface RateLimitInfo {
    limitMinute?: number;
    remainingMinute?: number;
    limitDay?: number;
    remainingDay?: number;
    lastUpdate: number;
}
interface RateLimitSnapshot {
    limitMinute?: number;
    remainingMinute?: number;
    limitDay?: number;
    remainingDay?: number;
}
interface RetryConfig {
    maxRetries?: number;
    baseDelay?: number;
    maxDelay?: number;
    backoffMultiplier?: number;
    maxTotalDurationMs?: number;
    refreshMode?: boolean;
}
declare class RateLimiter {
    private rateLimitInfo;
    private lastKnown;
    private defaultConfig;
    updateRateLimit(rateLimitStatus: any): void;
    private formatLimit;
    getCurrentStatus(nowMs?: number): RateLimitSnapshot;
    getLastKnownStatus(): RateLimitSnapshot;
    private isMinuteLimitBlocking;
    private isDayLimitBlocking;
    canMakeRequest(): boolean;
    getWaitTime(): number;
    isRateLimitError(error: any): boolean;
    private isConnectivityError;
    executeWithRetry<T>(operation: () => Promise<T>, operationId: string, config?: RetryConfig): Promise<T>;
    private wait;
    reset(): void;
}
declare const rateLimiter: RateLimiter;
export { rateLimiter, RateLimiter, RateLimitInfo, RateLimitSnapshot, RetryConfig };
