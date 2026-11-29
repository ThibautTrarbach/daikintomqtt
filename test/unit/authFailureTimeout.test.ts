/**
 * The authorization timeout flag must reach the broker before the shutdown flag mutes publishing.
 * Separate file from authFailure.test.ts: the shutdown flag is module state that cannot be reset.
 * Run: npx ts-node test/unit/authFailureTimeout.test.ts
 */

/// <reference path="../../src/global.d.ts" />

import * as assert from 'node:assert/strict';

(global as any).logger = { info() {}, warn() {}, error() {}, debug() {} };
(global as any).cache = { get: async () => undefined, set: async () => undefined, del: async () => undefined };
(global as any).config = { daikin: { authMode: 'developer_portal' }, mqtt: { topic: 'daikin' }, system: {}, integration: {} };
const published: Array<[string, string]> = [];
(global as any).mqttClient = {
	connected: true,
	publish(t: string, d: string, _o: unknown, cb?: (e?: Error) => void) {
		published.push([t, String(d)]);
		if (typeof _o === 'function') { (_o as () => void)(); } else if (cb) { cb(); }
	},
};

import { handleAuthorizationTimeoutShutdown } from '../../src/modules/authFailure';
import { setProcessExit } from '../../src/modules/shutdown';

async function main(): Promise<void> {
	const exits: number[] = [];
	setProcessExit((code) => { exits.push(code); });
	// timeoutFlagsBridge
	await handleAuthorizationTimeoutShutdown('test', 0).catch(() => {});
	assert.deepEqual(exits, [1]);
	assert.ok(published.some(([, d]) => d.includes('"_authorizationTimeout":true')));
	console.log('authFailureTimeout.test.ts: OK');
}

main().catch((e) => { console.error(e); process.exit(1); });
