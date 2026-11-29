/// <reference path="../../src/global.d.ts" />
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';

const published: Array<[string, string]> = [];
let nextError: Error | undefined;
const fake: any = new EventEmitter();
fake.connected = true;
fake.disconnecting = false;
fake.publish = (t: string, data: string, _o: unknown, cb: (e?: Error) => void) => {
	published.push([t, data]);
	const err = nextError;
	setImmediate(() => cb(err));
};

const g = global as any;
g.logger = {debug() {}, info() {}, warn() {}, error() {}};
g.cache = {get: async () => undefined, set: async () => undefined, del: async () => undefined};
g.config = {mqtt: {topic: 'daikin', host: 'x', port: 1, connectTimeout: 1000}, system: {}};

// Replace the mqtt library before loading src/modules/mqtt
require.cache[require.resolve('mqtt')] = {exports: {connect: () => fake}} as any;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const {loadMQTTClient, publishToMQTT, setMqttRepublishHandler} = require('../../src/modules/mqtt');

const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
const count = (topic: string, data?: string) =>
	published.filter(([t, d]) => t === topic && (data === undefined || d === data)).length;

(async () => {
	const p = loadMQTTClient();
	while (fake.listenerCount('connect') < 2) await delay(1); // 'on' + 'once' listeners are attached after an async getOptions()
	fake.emit('connect');
	await p;
	await delay(20);

	// deltaStillSkipsIdentical
	await publishToMQTT('dev1', '{"a":1}');
	await publishToMQTT('dev1', '{"a":1}');
	assert.equal(count('daikin/dev1'), 1);

	// republishesAvailabilityOnReconnect + republishHandlerRunsAfterClear
	setMqttRepublishHandler(async () => { await publishToMQTT('dev1', '{"a":1}'); });
	fake.emit('connect');
	await delay(20);
	assert.equal(count('daikin/system/bridge/availability', 'online'), 2);
	assert.equal(count('daikin/dev1'), 2);

	// failedPublishIsRetried
	nextError = new Error('socket closed');
	await assert.rejects(publishToMQTT('dev2', 'p'));
	nextError = undefined;
	await publishToMQTT('dev2', 'p');
	assert.equal(count('daikin/dev2'), 2);

	console.log('mqttPublish tests passed');
	process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
