/**
 * Unit tests for authFailure predicates and invalid_grant handling.
 * Run: npx ts-node test/unit/authFailure.test.ts
 */

/// <reference path="../../src/global.d.ts" />

import * as assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

(global as any).logger = { info() {}, warn() {}, error() {}, debug() {} };
(global as any).cache = { get: async () => undefined, set: async () => undefined, del: async () => undefined };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'authfailure-'));
(global as any).datadir = dir;
(global as any).config = { daikin: { authMode: 'developer_portal' }, mqtt: { topic: 'daikin' }, system: {}, integration: {} };
const published: Array<[string, string]> = [];
(global as any).mqttClient = {
	connected: true,
	publish(t: string, d: string, _o: unknown, cb?: (e?: Error) => void) {
		published.push([t, String(d)]);
		if (typeof _o === 'function') { (_o as () => void)(); } else if (cb) { cb(); }
	},
};

import { isInvalidGrant, isAuthorizationTimeout, handleInvalidGrantShutdown } from '../../src/modules/authFailure';
import { setProcessExit } from '../../src/modules/shutdown';
import { getTokenFilePath } from '../../src/modules/tokenPaths';

async function main(): Promise<void> {
	assert.equal(isInvalidGrant(new Error('OPError: invalid_grant (Token expired)')), true);
	assert.equal(isInvalidGrant({ error: 'invalid_grant' }), true);
	assert.equal(isInvalidGrant(new Error('timeout')), false);
	assert.equal(isAuthorizationTimeout(new Error('Authorization time out')), true);
	assert.equal(isAuthorizationTimeout('Error: authorization timeout after 600s'), true);
	assert.equal(isAuthorizationTimeout(new Error('invalid_grant')), false);

	const exits: number[] = [];
	setProcessExit((code) => { exits.push(code); });
	const tokenPath = getTokenFilePath();
	fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
	fs.writeFileSync(tokenPath, '{}');
	await handleInvalidGrantShutdown('test').catch(() => {});
	assert.equal(fs.existsSync(tokenPath), false);
	assert.deepEqual(exits, [1]);
	assert.ok(published.some(([, d]) => d.includes('"_authorizationRequest":true')));

	fs.rmSync(dir, { recursive: true, force: true });
	console.log('authFailure.test.ts: OK');
}

main().catch((e) => { console.error(e); process.exit(1); });
