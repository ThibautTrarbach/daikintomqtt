"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RateLimiter = exports.rateLimiter = void 0;
const MINUTE_WINDOW_MS = 60_000;
const DAY_STATUS_STALE_MS = 60 * 60_000;
class RateLimiter {
    rateLimitInfo = null;
    lastKnown = {};
    defaultConfig = {
        maxRetries: 5,
        baseDelay: 1000,
        maxDelay: 60000,
        backoffMultiplier: 2,
        maxTotalDurationMs: 60 * 60 * 1000,
        refreshMode: false
    };
    updateRateLimit(rateLimitStatus) {
        const previous = this.getCurrentStatus();
        this.lastKnown = {
            limitMinute: rateLimitStatus.limitMinute ?? this.lastKnown.limitMinute,
            remainingMinute: rateLimitStatus.remainingMinute ?? this.lastKnown.remainingMinute,
            limitDay: rateLimitStatus.limitDay ?? this.lastKnown.limitDay,
            remainingDay: rateLimitStatus.remainingDay ?? this.lastKnown.remainingDay,
        };
        this.rateLimitInfo = {
            limitMinute: rateLimitStatus.limitMinute !== undefined
                ? rateLimitStatus.limitMinute
                : previous?.limitMinute,
            remainingMinute: rateLimitStatus.remainingMinute !== undefined
                ? rateLimitStatus.remainingMinute
                : previous?.remainingMinute,
            limitDay: rateLimitStatus.limitDay !== undefined
                ? rateLimitStatus.limitDay
                : previous?.limitDay,
            remainingDay: rateLimitStatus.remainingDay !== undefined
                ? rateLimitStatus.remainingDay
                : previous?.remainingDay,
            lastUpdate: Date.now(),
        };
        logger.debug(`[rateLimiter.ts] => Rate limit updated - Minute: ${this.formatLimit(this.rateLimitInfo.remainingMinute, this.rateLimitInfo.limitMinute)}, Day: ${this.formatLimit(this.rateLimitInfo.remainingDay, this.rateLimitInfo.limitDay)}`);
    }
    formatLimit(remaining, limit) {
        if (limit == null || limit <= 0) {
            return 'n/a';
        }
        return `${remaining ?? '?'}/${limit}`;
    }
    getCurrentStatus(nowMs = Date.now()) {
        const info = this.rateLimitInfo;
        if (!info) {
            return {};
        }
        return {
            limitMinute: info.limitMinute,
            remainingMinute: nowMs - info.lastUpdate >= MINUTE_WINDOW_MS ? undefined : info.remainingMinute,
            limitDay: info.limitDay,
            remainingDay: nowMs - info.lastUpdate >= DAY_STATUS_STALE_MS ? undefined : info.remainingDay,
        };
    }
    getLastKnownStatus() {
        return { ...this.lastKnown };
    }
    isMinuteLimitBlocking() {
        const { limitMinute, remainingMinute } = this.getCurrentStatus();
        return limitMinute != null && limitMinute > 0 && remainingMinute !== undefined && remainingMinute <= 0;
    }
    isDayLimitBlocking() {
        const { limitDay, remainingDay } = this.getCurrentStatus();
        return limitDay != null && limitDay > 0 && remainingDay !== undefined && remainingDay <= 0;
    }
    canMakeRequest() {
        if (!this.rateLimitInfo) {
            return true;
        }
        if (this.isDayLimitBlocking()) {
            const st = this.getCurrentStatus();
            logger.warn(`[rateLimiter.ts] => Daily rate limit reached - Day: ${this.formatLimit(st.remainingDay, st.limitDay)}`);
            return false;
        }
        if (this.isMinuteLimitBlocking()) {
            const st = this.getCurrentStatus();
            logger.warn(`[rateLimiter.ts] => Minute rate limit reached - Minute: ${this.formatLimit(st.remainingMinute, st.limitMinute)}`);
            return false;
        }
        return true;
    }
    getWaitTime() {
        if (!this.rateLimitInfo) {
            return 0;
        }
        if (!this.isMinuteLimitBlocking() && !this.isDayLimitBlocking()) {
            return 0;
        }
        return this.isMinuteLimitBlocking() ? MINUTE_WINDOW_MS : 0;
    }
    isRateLimitError(error) {
        if (!error)
            return false;
        const errorMessage = error instanceof Error ? error.message : String(error);
        const errorString = String(error).toLowerCase();
        const rateLimitPatterns = [
            'rate limit',
            'rate_limit',
            '429',
            'too many requests',
            'quota exceeded',
            'request limit',
            'throttle'
        ];
        return rateLimitPatterns.some(pattern => errorMessage.toLowerCase().includes(pattern) ||
            errorString.includes(pattern));
    }
    isConnectivityError(error) {
        if (!error)
            return false;
        const err = error;
        const code = (err.code || '').toString().toUpperCase();
        const message = (err.message || String(error)).toLowerCase();
        const connectivityCodes = [
            'ECONNRESET',
            'ECONNREFUSED',
            'ETIMEDOUT',
            'ENETUNREACH',
            'EHOSTUNREACH',
            'EAI_AGAIN'
        ];
        if (connectivityCodes.includes(code)) {
            return true;
        }
        const connectivityPatterns = [
            'network error',
            'network unreachable',
            'connect timeout',
            'timeout',
            'socket hang up',
            'connection refused',
            'failed to fetch',
            'dns',
        ];
        return connectivityPatterns.some(pattern => message.includes(pattern));
    }
    async executeWithRetry(operation, operationId, config = {}) {
        const finalConfig = { ...this.defaultConfig, ...config };
        const startTime = Date.now();
        let lastError;
        let attempt = 0;
        while (attempt <= finalConfig.maxRetries) {
            const blocked = !this.canMakeRequest();
            if (blocked && this.isDayLimitBlocking()) {
                throw new Error(`Daily rate limit reached for ${operationId}`);
            }
            try {
                if (blocked) {
                    const waitTime = this.getWaitTime();
                    if (waitTime > 0) {
                        logger.info(`[rateLimiter.ts] => Rate limit reached for ${operationId}, waiting ${Math.round(waitTime / 1000)}s`);
                        await this.wait(waitTime);
                        continue;
                    }
                }
                const result = await operation();
                if (attempt > 0) {
                    logger.info(`[rateLimiter.ts] => Operation ${operationId} succeeded after ${attempt} attempt(s)`);
                }
                return result;
            }
            catch (error) {
                lastError = error instanceof Error ? error : new Error(String(error));
                const elapsed = Date.now() - startTime;
                if (elapsed > finalConfig.maxTotalDurationMs) {
                    logger.error(`[rateLimiter.ts] => Maximum total duration (${Math.round(finalConfig.maxTotalDurationMs / 1000)}s) exceeded for ${operationId}, aborting`);
                    break;
                }
                attempt++;
                if (finalConfig.refreshMode && this.isConnectivityError(error)) {
                    logger.warn(`[rateLimiter.ts] => Connectivity error detected for refresh operation ${operationId} (attempt ${attempt}/${finalConfig.maxRetries + 1})`);
                    if (attempt > finalConfig.maxRetries) {
                        logger.error(`[rateLimiter.ts] => Maximum number of attempts reached for refresh operation ${operationId}`);
                        break;
                    }
                    const delay = 60000;
                    logger.info(`[rateLimiter.ts] => Waiting ${Math.round(delay / 1000)}s before retry for refresh operation ${operationId} (connectivity issue)`);
                    await this.wait(delay);
                    continue;
                }
                if (this.isRateLimitError(error)) {
                    logger.warn(`[rateLimiter.ts] => Rate limit detected for ${operationId} (attempt ${attempt}/${finalConfig.maxRetries + 1})`);
                    if (finalConfig.refreshMode) {
                        if (this.isDayLimitBlocking()) {
                            logger.error(`[rateLimiter.ts] => Daily rate limit reached for refresh operation ${operationId}, aborting without further retries`);
                            break;
                        }
                        if (attempt > finalConfig.maxRetries) {
                            logger.error(`[rateLimiter.ts] => Maximum number of attempts reached for refresh operation ${operationId}`);
                            break;
                        }
                        const delay = 60000;
                        logger.info(`[rateLimiter.ts] => Waiting ${Math.round(delay / 1000)}s before retry for refresh operation ${operationId} (minute rate limit or unknown)`);
                        await this.wait(delay);
                        continue;
                    }
                    if (attempt > finalConfig.maxRetries) {
                        logger.error(`[rateLimiter.ts] => Maximum number of attempts reached for ${operationId}`);
                        break;
                    }
                    const delay = Math.min(finalConfig.baseDelay * Math.pow(finalConfig.backoffMultiplier, attempt - 1), finalConfig.maxDelay);
                    const waitTime = this.getWaitTime();
                    const totalDelay = Math.max(delay, waitTime);
                    logger.info(`[rateLimiter.ts] => Waiting ${Math.round(totalDelay / 1000)}s before retry for ${operationId}`);
                    await this.wait(totalDelay);
                    continue;
                }
                if (this.isConnectivityError(error)) {
                    logger.warn(`[rateLimiter.ts] => Connectivity error detected for ${operationId} (attempt ${attempt}/${finalConfig.maxRetries + 1}): ${lastError.message}`);
                    if (attempt > finalConfig.maxRetries) {
                        logger.error(`[rateLimiter.ts] => Maximum number of attempts reached for ${operationId} (connectivity issue)`);
                        break;
                    }
                    const delay = Math.min(finalConfig.baseDelay * Math.pow(finalConfig.backoffMultiplier, attempt - 1), finalConfig.maxDelay);
                    logger.info(`[rateLimiter.ts] => Waiting ${Math.round(delay / 1000)}s before retry for ${operationId} (connectivity issue)`);
                    await this.wait(delay);
                    continue;
                }
                logger.error(`[rateLimiter.ts] => Error not related to rate limit or connectivity for ${operationId}: ${lastError.message}`);
                throw lastError;
            }
        }
        logger.error(`[rateLimiter.ts] => Final failure for ${operationId} after ${attempt} attempt(s)`);
        throw lastError || new Error(`Operation ${operationId} failed after ${finalConfig.maxRetries + 1} attempts`);
    }
    wait(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
    reset() {
        this.rateLimitInfo = null;
        this.lastKnown = {};
        logger.debug(`[rateLimiter.ts] => Rate limiter reset`);
    }
}
exports.RateLimiter = RateLimiter;
const rateLimiter = new RateLimiter();
exports.rateLimiter = rateLimiter;
//# sourceMappingURL=rateLimiter.js.map