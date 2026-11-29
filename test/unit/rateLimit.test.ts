/**
 * Unit tests: API quota state expires by window (minute / local day).
 * Run: npx ts-node test/unit/rateLimit.test.ts
 */

/// <reference path="../../src/global.d.ts" />

import assert from 'node:assert/strict';

(global as any).logger = { info() {}, warn() {}, error() {}, debug() {} };
const cacheStore = new Map<string, unknown>();
(global as any).cache = {
	get: async (k: string) => cacheStore.get(k),
	set: async (k: string, v: unknown) => {
		cacheStore.set(k, v);
	},
	del: async (k: string) => {
		cacheStore.delete(k);
	},
};
(global as any).config = { daikin: { authMode: 'developer_portal' } };

let now = 0;
Date.now = () => now;

import { rateLimiter } from '../../src/modules/rateLimiter';
import { canRefresh } from '../../src/modules/requestBudget';

const DAY1_23H = new Date(2026, 10, 29, 23, 0).getTime();
const DAY2_00H01 = new Date(2026, 10, 30, 0, 1).getTime();

async function main() {
	// dayResetAfterMidnight
	rateLimiter.reset();
	now = DAY1_23H;
	rateLimiter.updateRateLimit({ limitDay: 200, remainingDay: 0 });
	assert.equal(await canRefresh('cron_polling'), false);
	now = DAY2_00H01;
	assert.equal(rateLimiter.getCurrentStatus().remainingDay, undefined);
	assert.equal(rateLimiter.getCurrentStatus().limitDay, 200);
	assert.equal(await canRefresh('cron_polling'), true);

	// lowBudgetResetsNextDay
	rateLimiter.reset();
	now = DAY1_23H;
	rateLimiter.updateRateLimit({ limitDay: 200, remainingDay: 45 });
	assert.equal(await canRefresh('cron_polling'), false);
	now = DAY2_00H01;
	assert.equal(await canRefresh('cron_polling'), true);

	// minuteWindowExpires
	rateLimiter.reset();
	now = DAY2_00H01;
	rateLimiter.updateRateLimit({ limitMinute: 20, remainingMinute: 0 });
	now += 59_000;
	assert.equal(rateLimiter.canMakeRequest(), false);
	now += 1_000;
	assert.equal(rateLimiter.canMakeRequest(), true);

	// executeWithRetryNoWaitWhenStale
	rateLimiter.reset();
	now = DAY1_23H;
	rateLimiter.updateRateLimit({ limitDay: 200, remainingDay: 0, limitMinute: 20, remainingMinute: 0 });
	now = DAY2_00H01;
	let calls = 0;
	const t0 = performance.now();
	assert.equal(await rateLimiter.executeWithRetry(async () => { calls++; return 'ok'; }, 'stale'), 'ok');
	assert.equal(calls, 1);
	assert.ok(performance.now() - t0 < 1000);

	// lastKnownSurvivesExpiry
	rateLimiter.reset();
	now = DAY2_00H01;
	rateLimiter.updateRateLimit({ limitMinute: 20, remainingMinute: 7 });
	now += 120_000;
	assert.equal(rateLimiter.getCurrentStatus().remainingMinute, undefined);
	assert.equal(rateLimiter.getLastKnownStatus().remainingMinute, 7);

	// dayStatusStillFreshAfter30min
	rateLimiter.reset();
	now = DAY2_00H01;
	rateLimiter.updateRateLimit({ limitDay: 200, remainingDay: 0 });
	now += 30 * 60_000;
	assert.equal(await canRefresh('cron_polling'), false);
	now += 30 * 60_000;
	assert.equal(await canRefresh('cron_polling'), true);

	// dayLimitFailsFast
	rateLimiter.reset();
	now = DAY2_00H01;
	rateLimiter.updateRateLimit({ limitDay: 200, remainingDay: 0 });
	let opCalls = 0;
	const t1 = performance.now();
	await assert.rejects(rateLimiter.executeWithRetry(async () => { opCalls++; return 'x'; }, 'x'), /Daily rate limit reached/);
	assert.equal(opCalls, 0);
	assert.ok(performance.now() - t1 < 1000);

	// partialUpdateDoesNotRefreshStaleMinute
	rateLimiter.reset();
	now = DAY2_00H01;
	rateLimiter.updateRateLimit({ limitMinute: 20, remainingMinute: 0 });
	now += 61_000;
	rateLimiter.updateRateLimit({ limitDay: 200, remainingDay: 150 });
	assert.equal(rateLimiter.canMakeRequest(), true);

	console.log('rateLimit.test: OK');
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
