/**
 * Rate limiting management module with sophisticated retry logic
 */

interface RateLimitInfo {
	limitMinute?: number;
	remainingMinute?: number;
	limitDay?: number;
	remainingDay?: number;
	lastUpdate: number; // Timestamp of last update
}

interface RateLimitSnapshot {
	limitMinute?: number;
	remainingMinute?: number;
	limitDay?: number;
	remainingDay?: number;
}

const MINUTE_WINDOW_MS = 60_000;

// Daikin's day window may be calendar or rolling: re-reading the header at most once an hour covers both.
const DAY_STATUS_STALE_MS = 60 * 60_000;

interface RetryConfig {
	maxRetries?: number;
	baseDelay?: number; // Base delay in ms
	maxDelay?: number; // Maximum delay in ms
	backoffMultiplier?: number; // Multiplier for exponential backoff
	maxTotalDurationMs?: number; // Maximum total duration for retries
	refreshMode?: boolean; // Special mode for refresh operations (3 tries every minute, no retry on daily limit)
}

class RateLimiter {
	private rateLimitInfo: RateLimitInfo | null = null;
	/** Raw merge of every value ever received, for display only (never used for decisions). */
	private lastKnown: RateLimitSnapshot = {};
	private defaultConfig: Required<RetryConfig> = {
		maxRetries: 5,
		baseDelay: 1000, // 1 second
		maxDelay: 60000, // 60 seconds
		backoffMultiplier: 2,
		// By default, an action is valid for at most 1 hour
		maxTotalDurationMs: 60 * 60 * 1000,
		refreshMode: false
	};

	/**
	 * Updates rate limiting information (merges partial HTTP header updates).
	 */
	updateRateLimit(rateLimitStatus: any): void {
		// Merge from non-stale values so a partial update never refreshes an expired counter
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

	private formatLimit(remaining?: number, limit?: number): string {
		if (limit == null || limit <= 0) {
			return 'n/a';
		}
		return `${remaining ?? '?'}/${limit}`;
	}

	/**
	 * Current quota values; remaining counters expire with their window
	 * (minute: 60 s, day: 1 h), limits are always returned.
	 */
	getCurrentStatus(nowMs: number = Date.now()): RateLimitSnapshot {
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

	/** Last values received, even if their window has expired (display only). */
	getLastKnownStatus(): RateLimitSnapshot {
		return { ...this.lastKnown };
	}

	private isMinuteLimitBlocking(): boolean {
		const { limitMinute, remainingMinute } = this.getCurrentStatus();
		return limitMinute != null && limitMinute > 0 && remainingMinute !== undefined && remainingMinute <= 0;
	}

	private isDayLimitBlocking(): boolean {
		const { limitDay, remainingDay } = this.getCurrentStatus();
		return limitDay != null && limitDay > 0 && remainingDay !== undefined && remainingDay <= 0;
	}

	/**
	 * Checks if a request can be made now
	 */
	canMakeRequest(): boolean {
		if (!this.rateLimitInfo) {
			// If we don't have info, allow (first request)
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

	/**
	 * Calculates wait time needed before making a new request
	 */
	getWaitTime(): number {
		if (!this.rateLimitInfo) {
			return 0;
		}

		if (!this.isMinuteLimitBlocking() && !this.isDayLimitBlocking()) {
			return 0;
		}

		// Day limit never waits (callers fail fast); only the minute window does
		return this.isMinuteLimitBlocking() ? MINUTE_WINDOW_MS : 0;
	}

	/**
	 * Detects if an error is related to rate limiting
	 */
	isRateLimitError(error: any): boolean {
		if (!error) return false;

		const errorMessage = error instanceof Error ? error.message : String(error);
		const errorString = String(error).toLowerCase();

		// Rate limiting error patterns
		const rateLimitPatterns = [
			'rate limit',
			'rate_limit',
			'429',
			'too many requests',
			'quota exceeded',
			'request limit',
			'throttle'
		];

		return rateLimitPatterns.some(pattern => 
			errorMessage.toLowerCase().includes(pattern) || 
			errorString.includes(pattern)
		);
	}

	/**
	 * Detects if an error is related to connectivity / network issues
	 */
	private isConnectivityError(error: any): boolean {
		if (!error) return false;

		const err: any = error;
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

	/**
	 * Executes an operation with automatic retry on rate limiting
	 */
	async executeWithRetry<T>(
		operation: () => Promise<T>,
		operationId: string,
		config: RetryConfig = {}
	): Promise<T> {
		const finalConfig = { ...this.defaultConfig, ...config };
		const startTime = Date.now();
		let lastError: Error | undefined;
		let attempt = 0;

		while (attempt <= finalConfig.maxRetries) {
			// Outside the try: the catch below would treat this "rate limit" error as retryable
			const blocked = !this.canMakeRequest();
			if (blocked && this.isDayLimitBlocking()) {
				throw new Error(`Daily rate limit reached for ${operationId}`);
			}
			try {
				// Check if we can make the request
				if (blocked) {
					const waitTime = this.getWaitTime();
					if (waitTime > 0) {
						logger.info(`[rateLimiter.ts] => Rate limit reached for ${operationId}, waiting ${Math.round(waitTime / 1000)}s`);
						await this.wait(waitTime);
						continue;
					}
				}

				// Execute operation
				const result = await operation();
				
				// If success and it wasn't the first attempt, log
				if (attempt > 0) {
					logger.info(`[rateLimiter.ts] => Operation ${operationId} succeeded after ${attempt} attempt(s)`);
				}

				return result;
			} catch (error) {
				lastError = error instanceof Error ? error : new Error(String(error));
				
				// Check total duration for this operation
				const elapsed = Date.now() - startTime;
				if (elapsed > finalConfig.maxTotalDurationMs) {
					logger.error(`[rateLimiter.ts] => Maximum total duration (${Math.round(finalConfig.maxTotalDurationMs / 1000)}s) exceeded for ${operationId}, aborting`);
					break;
				}
				attempt++;

				// Special handling for refresh operations
				if (finalConfig.refreshMode && this.isConnectivityError(error)) {
					logger.warn(`[rateLimiter.ts] => Connectivity error detected for refresh operation ${operationId} (attempt ${attempt}/${finalConfig.maxRetries + 1})`);

					if (attempt > finalConfig.maxRetries) {
						logger.error(`[rateLimiter.ts] => Maximum number of attempts reached for refresh operation ${operationId}`);
						break;
					}

					const delay = 60000; // 60 seconds between tries for refresh
					logger.info(`[rateLimiter.ts] => Waiting ${Math.round(delay / 1000)}s before retry for refresh operation ${operationId} (connectivity issue)`);
					await this.wait(delay);
					continue;
				}

				// Check if it's a rate limiting error
				if (this.isRateLimitError(error)) {
					logger.warn(`[rateLimiter.ts] => Rate limit detected for ${operationId} (attempt ${attempt}/${finalConfig.maxRetries + 1})`);

					// Special rules for refresh operations:
					// - If daily limit is reached, do not retry (abort)
					// - If minute limit is reached (or unknown), retry up to maxRetries, every 60s
					if (finalConfig.refreshMode) {
						if (this.isDayLimitBlocking()) {
							logger.error(`[rateLimiter.ts] => Daily rate limit reached for refresh operation ${operationId}, aborting without further retries`);
							break;
						}

						if (attempt > finalConfig.maxRetries) {
							logger.error(`[rateLimiter.ts] => Maximum number of attempts reached for refresh operation ${operationId}`);
							break;
						}

						const delay = 60000; // 60 seconds between tries for refresh
						logger.info(`[rateLimiter.ts] => Waiting ${Math.round(delay / 1000)}s before retry for refresh operation ${operationId} (minute rate limit or unknown)`);
						await this.wait(delay);
						continue;
					}

					if (attempt > finalConfig.maxRetries) {
						logger.error(`[rateLimiter.ts] => Maximum number of attempts reached for ${operationId}`);
						break;
					}

					// Calculate delay with exponential backoff
					const delay = Math.min(
						finalConfig.baseDelay * Math.pow(finalConfig.backoffMultiplier, attempt - 1),
						finalConfig.maxDelay
					);

					// Add rate limit wait time if necessary
					const waitTime = this.getWaitTime();
					const totalDelay = Math.max(delay, waitTime);

					logger.info(`[rateLimiter.ts] => Waiting ${Math.round(totalDelay / 1000)}s before retry for ${operationId}`);
					await this.wait(totalDelay);

					continue;
				}

				// Check if it's a connectivity error (timeout, network issues, etc.)
				if (this.isConnectivityError(error)) {
					logger.warn(`[rateLimiter.ts] => Connectivity error detected for ${operationId} (attempt ${attempt}/${finalConfig.maxRetries + 1}): ${lastError.message}`);
					
					if (attempt > finalConfig.maxRetries) {
						logger.error(`[rateLimiter.ts] => Maximum number of attempts reached for ${operationId} (connectivity issue)`);
						break;
					}
					
					// Calculate delay with exponential backoff for connectivity errors
					const delay = Math.min(
						finalConfig.baseDelay * Math.pow(finalConfig.backoffMultiplier, attempt - 1),
						finalConfig.maxDelay
					);
					
					logger.info(`[rateLimiter.ts] => Waiting ${Math.round(delay / 1000)}s before retry for ${operationId} (connectivity issue)`);
					await this.wait(delay);
					continue;
				}
				
				// If it's not a rate limiting or connectivity error, propagate the error
				logger.error(`[rateLimiter.ts] => Error not related to rate limit or connectivity for ${operationId}: ${lastError.message}`);
				throw lastError;
			}
		}

		// If we get here, all attempts failed
		logger.error(`[rateLimiter.ts] => Final failure for ${operationId} after ${attempt} attempt(s)`);
		throw lastError || new Error(`Operation ${operationId} failed after ${finalConfig.maxRetries + 1} attempts`);
	}

	/**
	 * Waits for a certain amount of time
	 */
	private wait(ms: number): Promise<void> {
		return new Promise(resolve => setTimeout(resolve, ms));
	}

	/**
	 * Resets the rate limiter
	 */
	reset(): void {
		this.rateLimitInfo = null;
		this.lastKnown = {};
		logger.debug(`[rateLimiter.ts] => Rate limiter reset`);
	}
}

// Singleton instance
const rateLimiter = new RateLimiter();

export {
	rateLimiter,
	RateLimiter,
	RateLimitInfo,
	RateLimitSnapshot,
	RetryConfig
};

