/**
 * Unit tests for the centralized daemon shutdown (graceful handler registration).
 * Run: npx ts-node test/unit/shutdown.test.ts
 */

/// <reference path="../../src/global.d.ts" />

import * as assert from 'node:assert/strict';

(global as any).logger = { info() {}, warn() {}, error() {}, debug() {} };

import { isShuttingDown, requestShutdown, setShutdownHandler, setProcessExit } from '../../src/modules/shutdown';

async function main(): Promise<void> {
	const exits: number[] = [];
	setProcessExit((code) => {
		exits.push(code);
	});

	// No handler registered → direct exit with the requested code
	await requestShutdown(1, 'early failure');
	assert.deepEqual(exits, [1], 'without handler, exits directly with code');
	assert.equal(isShuttingDown(), true, 'shutdown flag set');

	// Registered graceful handler receives code + reason and runs once
	const calls: Array<[number, string]> = [];
	setShutdownHandler(async (code, reason) => {
		calls.push([code, reason]);
	});
	await Promise.all([requestShutdown(1, 'invalid_grant'), requestShutdown(0, 'SIGTERM')]);
	assert.deepEqual(calls, [[1, 'invalid_grant']], 'graceful handler called once with first code/reason');

	// Handler failure still exits
	setShutdownHandler(async () => {
		throw new Error('boom');
	});
	exits.length = 0;
	await requestShutdown(1, 'auth failure');
	assert.deepEqual(exits, [1], 'handler error → still exits with code');

	console.log('shutdown.test.ts: all tests passed');
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
