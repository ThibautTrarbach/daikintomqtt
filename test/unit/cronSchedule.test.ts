/**
 * Unit tests for cloud polling alignment (regular gaps for any interval).
 * Run: npx ts-node test/unit/cronSchedule.test.ts
 */

/// <reference path="../../src/global.d.ts" />

import * as assert from 'node:assert/strict';

Object.assign(global, {
	logger: { info() {}, warn() {}, error() {}, debug() {} },
	cache: { get: async () => undefined },
	config: { daikin: {}, system: {} },
});

import { msUntilNextPoll } from '../../src/modules/cron';

function main(): void {
	// Interval not dividing 60: consecutive polls must all be 45 min apart (no 45/15 alternation)
	let now = Date.UTC(2026, 10, 29, 0, 50);
	now += msUntilNextPoll(45, now);
	const gaps: number[] = [];
	for (let i = 0; i < 8; i++) {
		const gap = msUntilNextPoll(45, now);
		gaps.push(gap / 60_000);
		now += gap;
	}
	assert.deepEqual(gaps, Array(8).fill(45), 'regular 45 min gaps');

	// Interval dividing 60: aligned on the epoch grid, never 0
	assert.equal(msUntilNextPoll(15, Date.UTC(2026, 10, 29, 10, 7)), 8 * 60_000, 'next 15 min slot');
	assert.equal(msUntilNextPoll(15, Date.UTC(2026, 10, 29, 10, 15)), 15 * 60_000, 'on a slot, waits a full interval');

	console.log('cronSchedule.test.ts: all tests passed');
}

main();
