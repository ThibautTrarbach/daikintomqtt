/**
 * Shared write-path harness: MQTT /set payload -> eventValue -> cloud PATCH.
 * Run: npx ts-node test/unit/writePath.test.ts
 */

/// <reference path="../../src/global.d.ts" />

import assert from 'node:assert/strict';

const cacheStore = new Map<string, unknown>();
const published: Array<[string, unknown]> = [];
(global as any).logger = { info() {}, warn() {}, error() {}, debug() {} };
(global as any).cache = {
	get: async (k: string) => cacheStore.get(k),
	set: async (k: string, v: unknown) => {
		cacheStore.set(k, v);
	},
	del: async (k: string) => {
		cacheStore.delete(k);
	},
};
(global as any).config = {
	daikin: { authMode: 'developer_portal' },
	system: { commandCoalesceMs: 0, actionRefreshMode: 2 },
	mqtt: { topic: 'daikin' },
	integration: {},
};
(global as any).mqttClient = {
	connected: true,
	disconnecting: false,
	publish(t: string, d: unknown, _o: unknown, cb: () => void) {
		published.push([t, d]);
		cb();
	},
};

import { DaikinCloudDevice } from '../../src/daikin-cloud';
import { buildLanDeviceDescription, mapLanToClimateState } from '../../src/modules/local/LanMapper';
import { getModels } from '../../src/modules/gatewayFactory';
import { eventValue } from '../../src/modules/gateway/BaseModules';

const calls: Array<{ path: string; options: any }> = [];

const client: any = {
	requestResource: async (path: string, options: any) => {
		calls.push({ path, options });
		return {};
	},
};

function makeDevice(): DaikinCloudDevice {
	return new DaikinCloudDevice(
		buildLanDeviceDescription({
			deviceId: 'dev-1',
			name: 'AC',
			modelInfo: 'BRP069A42',
			ipAddress: '192.168.0.10',
			climate: mapLanToClimateState({ pow: '0', mode: '3', stemp: '24.0', shum: '0', f_rate: 'A', f_dir: '0' }),
		}) as any,
		client,
	);
}

function reset(): void {
	cacheStore.clear();
	calls.length = 0;
	published.length = 0;
}

const ON_OFF_PATH = '/v1/gateway-devices/dev-1/management-points/climateControl/characteristics/onOffMode';

async function commandSentWhenDeviceNotCached(): Promise<void> {
	reset();
	const device = makeDevice();
	const gateway = getModels(device);
	await eventValue(device, gateway, { _onOffMode: 'on' });
	assert.equal(calls.length, 1, 'one PATCH expected even with an empty cache');
	assert.equal(calls[0].path, ON_OFF_PATH);
	assert.equal(JSON.parse(calls[0].options.body).value, 'on');
}

async function unknownKeysIgnored(): Promise<void> {
	reset();
	const device = makeDevice();
	const gateway = getModels(device);
	await eventValue(device, gateway, { toJSON: 1, _device: 'x', constructor: 'y', _onOffMode: 'on' });
	assert.doesNotThrow(() => JSON.stringify(gateway));
	assert.notEqual((gateway as any)._device, 'x');
	assert.equal(calls.length, 1, 'only the on/off PATCH expected');
}

async function temperatureWriteUsesPath(): Promise<void> {
	reset();
	const device = makeDevice();
	const gateway = getModels(device);
	await eventValue(device, gateway, { _temperatureControl: 26 });
	const call = calls.find((c) => c.path.endsWith('/characteristics/temperatureControl'));
	assert.ok(call, 'temperatureControl PATCH expected');
	assert.deepEqual(JSON.parse(call.options.body), { value: 26, path: '/operationModes/cooling/setpoints/roomTemperature' });
}

async function identicalValueSkipped(): Promise<void> {
	reset();
	const device = makeDevice();
	const gateway = getModels(device);
	await eventValue(device, gateway, { _onOffMode: 'off' });
	assert.equal(calls.length, 0, 'identical value must not be sent');
}

async function aboveMaxIsClamped(): Promise<void> {
	reset();
	const device = makeDevice();
	const gateway = getModels(device);
	const max = device.getData('climateControl', 'temperatureControl', '/operationModes/cooling/setpoints/roomTemperature').maxValue;
	await eventValue(device, gateway, { _temperatureControl: max + 10 });
	const call = calls.find((c) => c.path.endsWith('/characteristics/temperatureControl'));
	assert.ok(call, 'temperatureControl PATCH expected');
	assert.equal(JSON.parse(call.options.body).value, max);
}

async function main(): Promise<void> {
	await commandSentWhenDeviceNotCached();
	await unknownKeysIgnored();
	await temperatureWriteUsesPath();
	await identicalValueSkipped();
	await aboveMaxIsClamped();
	console.log('writePath.test.ts: all tests passed');
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
