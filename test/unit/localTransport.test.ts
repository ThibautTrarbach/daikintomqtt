/**
 * Unit tests for LAN transport: cloud fallback / quota, idempotent attach, write queue,
 * local-only device lifecycle (pending retry, in-memory registry).
 * Run: npx ts-node test/unit/localTransport.test.ts
 */

/// <reference path="../../src/global.d.ts" />

const cacheStore = new Map<string, unknown>();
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
(global as any).config = { daikin: { authMode: 'developer_portal' }, system: { commandCoalesceMs: 0 } };

import { DaikinCloudDevice } from '../../src/daikin-cloud';
import { rateLimiter } from '../../src/modules/rateLimiter';
import { buildLanDeviceDescription, mapLanToClimateState } from '../../src/modules/local/LanMapper';
import { LocalDeviceRegistry } from '../../src/modules/local/LocalDeviceRegistry';
import { LocalHttpError, type LanKeyValue } from '../../src/modules/local/LocalHttpClient';
import {
	attachLocalTransport,
	attachLocalToCloudDevices,
	getDeviceLocalMeta,
	loadLocalOnlyDevices,
	mergeDeviceLists,
	refreshDevicePreferLan,
	runLanDiscoveryIfDue,
	setDeviceLocalMeta,
	updateDeviceFromLan,
} from '../../src/modules/local/localTransport';

let failed = 0;

function assert(cond: boolean, msg: string): void {
	if (!cond) {
		failed++;
		console.error(`FAIL: ${msg}`);
	} else {
		console.log(`OK: ${msg}`);
	}
}

function assertEqual(actual: unknown, expected: unknown, msg: string): void {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	assert(ok, `${msg} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

class FakeLanClient {
	state: LanKeyValue = { pow: '0', mode: '3', stemp: '26.0', shum: '0', f_rate: 'A', f_dir: '0' };
	fail = false;
	calls = { basic: 0, control: 0, sensor: 0, set: 0 };

	private check(): void {
		if (this.fail) {
			throw new LocalHttpError('LAN request failed: timeout', '10.0.0.5', '/aircon/get_control_info', new Error('timeout'));
		}
	}
	async getBasicInfo(_ip: string): Promise<LanKeyValue> {
		this.calls.basic++;
		this.check();
		return { ret: 'OK', mac: 'AA:BB:CC:DD:EE:FF', ver: '1_2_51', name: 'Salon' };
	}
	async getControlInfo(_ip: string): Promise<LanKeyValue> {
		this.calls.control++;
		await delay(5);
		this.check();
		return { ret: 'OK', ...this.state };
	}
	async getSensorInfo(_ip: string): Promise<LanKeyValue> {
		this.calls.sensor++;
		this.check();
		return { ret: 'OK', htemp: '22.0', otemp: '12.0' };
	}
	async setControlInfo(_ip: string, params: LanKeyValue): Promise<LanKeyValue> {
		this.calls.set++;
		await delay(5);
		this.check();
		this.state = { ...this.state, ...params };
		return { ret: 'OK' };
	}
}

/** Module with every optional endpoint; energy refused (ret=NG) until its clock is set. */
class FullFakeLanClient extends FakeLanClient {
	caps: LanKeyValue = { ret: 'OK', dmnd: '1', elec: '1', s_fdir: '3', en_spmode: '7' };
	demand: LanKeyValue = { ret: 'OK', type: '1', en_demand: '1', mode: '0', max_pow: '70' };
	clockSet = false;
	clockSyncs = 0;
	specialCalls: LanKeyValue[] = [];
	demandCalls: LanKeyValue[] = [];
	specialFails = false;

	constructor() {
		super();
		this.state = { ...this.state, adv: '' };
	}
	private energy(body: LanKeyValue): LanKeyValue {
		if (!this.clockSet) {
			throw new LocalHttpError('LAN module returned ret=NG', '10.0.0.7', '/aircon/get_day_power_ex');
		}
		return { ret: 'OK', ...body };
	}
	async getModelInfo(_ip: string): Promise<LanKeyValue> {
		return this.caps;
	}
	async setSpecialMode(_ip: string, params: LanKeyValue): Promise<LanKeyValue> {
		if (this.specialFails) {
			throw new LocalHttpError('LAN module returned ret=NG', '10.0.0.5', '/aircon/set_special_mode');
		}
		this.specialCalls.push(params);
		this.state.adv = params.set_spmode === '1' && params.spmode_kind === '1' ? '2' : '';
		return { ret: 'OK', adv: this.state.adv };
	}
	async getDemandControl(_ip: string): Promise<LanKeyValue> {
		return this.demand;
	}
	async setDemandControl(_ip: string, params: LanKeyValue): Promise<LanKeyValue> {
		this.demandCalls.push(params);
		this.demand = { ...this.demand, ...params };
		return { ret: 'OK' };
	}
	async getDayPowerEx(_ip: string): Promise<LanKeyValue> {
		const h = new Array(24).fill('1').join('/');
		return this.energy({ curr_day_heat: h, prev_1day_heat: h, curr_day_cool: h, prev_1day_cool: h });
	}
	async getWeekPowerEx(_ip: string): Promise<LanKeyValue> {
		const w = new Array(14).fill('5').join('/');
		return this.energy({ s_dayw: '1', week_heat: w, week_cool: w });
	}
	async getYearPowerEx(_ip: string): Promise<LanKeyValue> {
		const m = new Array(12).fill('10').join('/');
		return this.energy({ curr_year_heat: m, prev_year_heat: m, curr_year_cool: m, prev_year_cool: m });
	}
	async syncClockIfUnset(_ip: string): Promise<boolean> {
		this.clockSyncs++;
		this.clockSet = true;
		return true;
	}
}

function makeCloudDevice(id: string): { device: DaikinCloudDevice; cloudCalls: string[] } {
	const desc = buildLanDeviceDescription({
		deviceId: id,
		name: 'Cloud AC',
		modelInfo: 'BRP069A42',
		ipAddress: '10.0.0.5',
		climate: mapLanToClimateState({ pow: '0', mode: '3', stemp: '24.0', shum: '0', f_rate: 'A', f_dir: '0' }),
	});
	const cloudCalls: string[] = [];
	const cloudClient = {
		requestResource: async (path: string) => {
			cloudCalls.push(path);
			return desc;
		},
	};
	return { device: new DaikinCloudDevice(desc, cloudClient as any), cloudCalls };
}

function hybridBinding(id: string) {
	return { ip: '10.0.0.5', deviceId: id, accessMode: 'hybrid' as const, controlPath: 'cloud' as const };
}

async function main(): Promise<void> {
	// --- #4 attach is idempotent: one LAN attempt per updateData even after re-attach ---
	{
		const { device, cloudCalls } = makeCloudDevice('uuid-attach');
		const client = new FakeLanClient();
		attachLocalTransport(device, client as any, hybridBinding('uuid-attach'));
		attachLocalTransport(device, client as any, hybridBinding('uuid-attach'));
		attachLocalTransport(device, client as any, hybridBinding('uuid-attach'));
		client.fail = true;
		rateLimiter.reset();
		await device.updateData().catch(() => undefined);
		assertEqual(client.calls.control, 1, 'triple attach → single LAN attempt per updateData');
		assertEqual(cloudCalls.length, 1, 'triple attach → single cloud fallback');
	}

	// --- #4 attachLocalToCloudDevices probes once and skips local-only devices ---
	{
		const registry = new LocalDeviceRegistry({ enabled: true });
		const client = new FakeLanClient();
		(registry as any).client = client;
		const { device } = makeCloudDevice('uuid-merge');
		await attachLocalToCloudDevices([device], registry);
		await attachLocalToCloudDevices([device], registry);
		assertEqual(client.calls.basic, 1, 'second merge does not re-probe an attached device');

		const { device: localDev } = makeCloudDevice('local-aabbccddeeff');
		setDeviceLocalMeta(localDev, { accessMode: 'local', controlPath: 'local', ip: '10.0.0.7', localOnly: true });
		await attachLocalToCloudDevices([localDev], registry);
		assertEqual(getDeviceLocalMeta(localDev)?.accessMode, 'local', 'local-only device is not turned into hybrid');
	}

	// --- #1 LAN-only refresh never touches the cloud ---
	{
		const { device, cloudCalls } = makeCloudDevice('uuid-lanonly');
		const client = new FakeLanClient();
		attachLocalTransport(device, client as any, hybridBinding('uuid-lanonly'));
		client.fail = true;
		let threw = false;
		try {
			await updateDeviceFromLan(device);
		} catch {
			threw = true;
		}
		assert(threw, 'updateDeviceFromLan throws when LAN is down');
		assertEqual(cloudCalls.length, 0, 'updateDeviceFromLan never falls back to cloud');
		assertEqual(getDeviceLocalMeta(device)?.controlPath, 'degraded_cloud', 'LAN failure marks degraded_cloud');
	}

	// --- #1 cloud fallback respects the API budget ---
	{
		const { device, cloudCalls } = makeCloudDevice('uuid-budget');
		const client = new FakeLanClient();
		attachLocalTransport(device, client as any, hybridBinding('uuid-budget'));
		client.fail = true;
		rateLimiter.updateRateLimit({ limitDay: 200, remainingDay: 0 });
		let threw = false;
		try {
			await device.updateData();
		} catch {
			threw = true;
		}
		assert(threw, 'updateData rejects when LAN down and quota exhausted');
		assertEqual(cloudCalls.length, 0, 'no cloud GET when quota exhausted');

		threw = false;
		try {
			await refreshDevicePreferLan(device, 'post_action_refresh');
		} catch {
			threw = true;
		}
		assert(threw, 'refreshDevicePreferLan rejects when LAN down and quota exhausted');
		assertEqual(cloudCalls.length, 0, 'refreshDevicePreferLan: no cloud GET when quota exhausted');
		rateLimiter.reset();
	}

	// --- #1 after a failed probe, LAN is not retried before probeInterval ---
	{
		const { device } = makeCloudDevice('uuid-reprobe');
		const client = new FakeLanClient();
		const binding = { ...hybridBinding('uuid-reprobe'), lastProbeOk: false, lastProbeAt: Date.now() };
		attachLocalTransport(device, client as any, binding, 5 * 60 * 1000);
		await device.updateData().catch(() => undefined);
		assertEqual(client.calls.control, 0, 'recently failed probe → no LAN attempt (no 5 s timeout)');
	}

	// --- #6 LAN writes are serialized and based on fresh control info ---
	{
		const { device } = makeCloudDevice('uuid-write');
		const client = new FakeLanClient();
		attachLocalTransport(device, client as any, hybridBinding('uuid-write'));
		const meta = getDeviceLocalMeta(device)!;
		meta.lastControl = { pow: '0', mode: '4', stemp: '21.0', shum: '0', f_rate: 'A', f_dir: '0' };
		setDeviceLocalMeta(device, meta);

		await Promise.all([
			device.setData('climateControl', 'onOffMode', undefined, 'on'),
			device.setData(
				'climateControl',
				'fanControl',
				'/operationModes/cooling/fanDirection/vertical/currentMode',
				'swing',
			),
		]);
		assertEqual(client.state.mode, '3', 'write keeps mode set outside daemon (not stale lastControl)');
		assertEqual(client.state.stemp, '26.0', 'write keeps setpoint set outside daemon');
		assertEqual(client.state.pow, '1', 'concurrent writes: first write (pow) not lost');
		assertEqual(client.state.f_dir, '1', 'concurrent writes: second write (f_dir) applied');
	}

	// --- #2 unreachable local-only IP stays pending and is retried after probeInterval ---
	{
		const registry = new LocalDeviceRegistry({ enabled: true, devices: [{ ip: '10.0.0.9' }], probeIntervalMinutes: 5 });
		const client = new FakeLanClient();
		client.fail = true;
		(registry as any).client = client;
		const first = await loadLocalOnlyDevices(registry);
		assertEqual(first.length, 0, 'unreachable local-only device not created');
		assert(registry.getPendingLocalIps().includes('10.0.0.9'), 'unreachable IP stays pending');
		assertEqual(registry.getDuePendingLocalIps().length, 0, 'not retried before probeInterval');
		assertEqual(
			registry.getDuePendingLocalIps(Date.now() + 6 * 60 * 1000),
			['10.0.0.9'],
			'retried after probeInterval',
		);
	}

	// --- #3 local-only devices kept in registry memory (no TTL cache) ---
	{
		const registry = new LocalDeviceRegistry({ enabled: true, devices: [{ ip: '10.0.0.7' }] });
		(registry as any).client = new FakeLanClient();
		const created = await loadLocalOnlyDevices(registry);
		assertEqual(created.length, 1, 'reachable local-only device created');
		assertEqual(
			registry.getLocalOnlyDeviceObjects().map((d) => d.getId()),
			['local-aabbccddeeff'],
			'local-only device stored in registry',
		);
		assertEqual(registry.getPendingLocalIps().length, 0, 'created device no longer pending');
	}

	// --- local-only device: special modes, demand control, energy (with clock sync) ---
	{
		const registry = new LocalDeviceRegistry({ enabled: true, devices: [{ ip: '10.0.0.7' }] });
		const client = new FullFakeLanClient();
		(registry as any).client = client;
		const [device] = await loadLocalOnlyDevices(registry);
		assertEqual(device.getData('gateway', 'modelInfo', undefined)?.value, 'BRP069B4x', 'local-only → superset B4x gateway');
		assertEqual(client.clockSyncs, 1, 'energy refused → clock set once');
		const electrical = device.getData('climateControl', 'consumptionData', '/electrical')?.heating;
		assertEqual(electrical?.d?.length, 24, 'consumptionData read after clock sync');
		assertEqual(device.getData('climateControl', 'demandControl', '/currentMode')?.value, 'fixed', 'demand mode read');
		assertEqual(device.getData('climateControl', 'demandControl', '/modes/fixed')?.value, 70, 'demand max_pow read');
		assertEqual(device.getData('climateControl', 'streamerMode', undefined)?.value, 'off', 'streamerMode exposed (en_spmode=7)');

		await device.setData('climateControl', 'powerfulMode', undefined, 'on');
		assertEqual(client.specialCalls, [{ spmode_kind: '1', set_spmode: '1' }], 'powerful → set_special_mode');
		assertEqual(device.getData('climateControl', 'powerfulMode', undefined)?.value, 'on', 'powerful optimistic cache');
		assertEqual(client.calls.set, 0, 'special mode does not touch set_control_info');

		await device.setData('climateControl', 'demandControl', '/modes/fixed', 57);
		assertEqual(client.demandCalls, [{ en_demand: '1', type: '1', mode: '0', max_pow: '55' }], 'demand fixed → set_demand_control');
		let threw = false;
		await device.setData('climateControl', 'demandControl', '/currentMode', 'scheduled').catch(() => {
			threw = true;
		});
		assert(threw, 'scheduled demand not writable over LAN (local-only → error)');

		client.state.adv = '12/13';
		client.demand = { ...client.demand, en_demand: '0' };
		await updateDeviceFromLan(device);
		assertEqual(device.getData('climateControl', 'econoMode', undefined)?.value, 'on', 'adv 12/13 → econo on');
		assertEqual(device.getData('climateControl', 'powerfulMode', undefined)?.value, 'off', 'adv 12/13 → powerful off');
		assertEqual(device.getData('climateControl', 'demandControl', '/currentMode')?.value, 'off', 'demand off after poll');
	}

	// --- hybrid: special mode refused by the module (issue #12 Emura) → cloud fallback ---
	{
		const { device } = makeCloudDevice('uuid-special');
		const cloudSets: unknown[][] = [];
		device.setData = async (...args: unknown[]) => {
			cloudSets.push(args);
			return true;
		};
		const client = new FullFakeLanClient();
		client.specialFails = true;
		attachLocalTransport(device, client as any, hybridBinding('uuid-special'));
		await device.setData('climateControl', 'powerfulMode', undefined, 'on');
		assertEqual(cloudSets.length, 1, 'refused set_special_mode → cloud write');
		assertEqual(getDeviceLocalMeta(device)?.controlPath, 'degraded_cloud', 'controlPath degraded_cloud');
	}

	// --- UDP discovery: queue unknown modules (local mode), follow IP changes, hybrid MAC match ---
	{
		const found = [{ ip: '10.0.0.8', mac: 'AA:BB:CC:00:11:22', info: {} }];
		let runs = 0;
		const discover = async () => {
			runs++;
			return found;
		};
		const local = new LocalDeviceRegistry({ enabled: true, discovery: true });
		await runLanDiscoveryIfDue(local, true, discover);
		await runLanDiscoveryIfDue(local, true, discover);
		assertEqual(runs, 1, 'discovery not repeated before probeInterval');
		assertEqual(local.getPendingLocalIps(), ['10.0.0.8'], 'local mode: unknown module queued');

		const off = new LocalDeviceRegistry({ enabled: true });
		await runLanDiscoveryIfDue(off, true, discover);
		assertEqual(runs, 1, 'discovery off → never runs');

		const hybrid = new LocalDeviceRegistry({ enabled: true, discovery: true });
		await runLanDiscoveryIfDue(hybrid, false, discover);
		assertEqual(hybrid.getPendingLocalIps(), [], 'hybrid: no local-only device from discovery');
		assertEqual(hybrid.getDiscoveredIp('aabbcc001122'), '10.0.0.8', 'hybrid: MAC → IP recorded');

		const desc = buildLanDeviceDescription({
			deviceId: 'uuid-disc', name: 'Cloud AC', modelInfo: 'BRP069A42', ipAddress: '10.0.0.5', macAddress: 'AA:BB:CC:00:11:22',
			climate: mapLanToClimateState({ pow: '0', mode: '3', stemp: '24.0', shum: '0', f_rate: 'A', f_dir: '0' }),
		});
		const cloudDev = new DaikinCloudDevice(desc, { requestResource: async () => desc } as any);
		(hybrid as any).client = new FakeLanClient();
		await attachLocalToCloudDevices([cloudDev], hybrid);
		assertEqual(getDeviceLocalMeta(cloudDev)?.ip, '10.0.0.8', 'hybrid: discovered IP beats cloud ipAddress');

		const moved = new LocalDeviceRegistry({ enabled: true, discovery: true, devices: [{ ip: '10.0.0.7' }] });
		(moved as any).client = new FakeLanClient();
		const [localDev] = await loadLocalOnlyDevices(moved);
		await runLanDiscoveryIfDue(moved, true, async () => [{ ip: '10.0.0.70', mac: 'AA:BB:CC:DD:EE:FF', info: {} }]);
		assertEqual(getDeviceLocalMeta(localDev)?.ip, '10.0.0.70', 'local-only device follows its new IP');
		assertEqual(moved.getBinding(localDev.getId())?.ip, '10.0.0.70', 'binding IP updated');
		assertEqual(moved.getPendingLocalIps(), [], 'known module not queued again');
	}

	// --- cloud-reported ipAddress must be a plain IPv4 (URL is built from it) ---
	{
		const registry = new LocalDeviceRegistry({ enabled: true });
		assertEqual(registry.resolveHybridIp('uuid-ip1', 'BRP069A42', ' 192.168.1.42 '), '192.168.1.42', 'valid cloud IPv4 accepted (trimmed)');
		assertEqual(registry.resolveHybridIp('uuid-ip2', 'BRP069A42', 'evil.example.com/x?'), null, 'hostname/path cloud ipAddress rejected');
		assertEqual(registry.resolveHybridIp('uuid-ip3', 'BRP069A42', '192.168.1.42:8080'), null, 'ip:port cloud ipAddress rejected');
		assertEqual(registry.resolveHybridIp('uuid-ip4', 'BRP069A42', 'fe80::1'), null, 'IPv6 cloud ipAddress rejected');
		assertEqual(registry.resolveHybridIp('uuid-ip5', 'BRP069A42', '999.1.1.1'), null, 'out-of-range IPv4 rejected');
		assert(registry.getHybridBinding('uuid-ip2') === undefined, 'rejected IP creates no hybrid binding');
	}

	// --- #5 merged device list (cloud cache + local-only) for MQTT routing ---
	{
		const { device: cloudDev } = makeCloudDevice('uuid-a');
		const { device: localDev } = makeCloudDevice('local-112233445566');
		const merged = mergeDeviceLists([cloudDev], [localDev, cloudDev]);
		assertEqual(
			merged.map((d) => d.getId()),
			['uuid-a', 'local-112233445566'],
			'mergeDeviceLists keeps cloud + local-only, deduplicated',
		);
	}

	if (failed > 0) {
		console.error(`\n${failed} assertion(s) failed`);
		process.exit(1);
	}
	console.log('\nAll local transport unit tests passed');
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
