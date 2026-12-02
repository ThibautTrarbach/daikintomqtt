/**
 * Unit tests for LAN HTTP parse / compatibility / mapper / poll config.
 * Run: npx ts-node test/unit/localLan.test.ts
 */

/// <reference path="../../src/global.d.ts" />
(global as any).logger = { info() {}, warn() {}, error() {}, debug() {} };

import * as dgram from 'node:dgram';
import * as net from 'node:net';
import {
	parseLanResponse,
	isLanResponseOk,
	toLanQuery,
	LocalHttpClient,
	LocalHttpError,
} from '../../src/modules/local/LocalHttpClient';
import { isLanCompatibleModel, listLanCompatibleModels } from '../../src/modules/local/LanCompatibility';
import {
	mapLanToClimateState,
	applyCloudWriteToLanControl,
	docModeToCloud,
	cloudModeToDoc,
	docFanToCloud,
	cloudFanToDoc,
	buildLanDeviceDescription,
	docAdvToCloud,
	supportedSpecialModes,
	cloudWriteToSpecialMode,
	docDemandToCloud,
	cloudWriteToDemandControl,
	buildElectricalConsumption,
} from '../../src/modules/local/LanMapper';
import { discoverLanModules } from '../../src/modules/local/discovery';
import { validateDaikinConfig } from '../../src/modules/configValidator';
import { resolveLocalConfig } from '../../src/modules/local/localMode';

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

// --- parse ---
{
	const parsed = parseLanResponse('ret=OK,pow=1,mode=3,stemp=24.0,shum=0,f_rate=A,f_dir=0');
	assert(isLanResponseOk(parsed), 'ret=OK is success');
	assertEqual(parsed.pow, '1', 'pow parsed');
	assertEqual(parsed.mode, '3', 'mode parsed');
	assertEqual(toLanQuery({ pow: '1', mode: '3' }), 'pow=1&mode=3', 'query string');
}

{
	const bad = parseLanResponse('ret=PARAM NG,msg=error');
	assert(!isLanResponseOk(bad), 'ret≠OK is failure');
}

// --- compatibility ---
{
	assert(isLanCompatibleModel('BRP069A42'), 'A42 compatible');
	assert(isLanCompatibleModel('brp069a43'), 'A43 case-insensitive');
	assert(isLanCompatibleModel('BRP069B41'), 'B41 compatible');
	for (const model of ['BRP069A41', 'BRP069A44', 'BRP069B42', 'BRP069B45', 'BRP084A42', 'BRP084A42-1']) {
		assert(isLanCompatibleModel(model), `${model} compatible (daikin-controller list)`);
	}
	assert(isLanCompatibleModel('BRP069A4x'), 'Onecta family name BRP069A4x compatible');
	assert(isLanCompatibleModel('BRP069B4x'), 'Onecta family name BRP069B4x compatible');
	assert(!isLanCompatibleModel('BRP069C4x'), 'C4x (cloud-only) not compatible');
	assert(!isLanCompatibleModel('BRP072C42'), 'BRP072C42 (HTTPS + key) not compatible');
	assert(!isLanCompatibleModel('BRP069C41'), 'C41 not compatible');
	assert(!isLanCompatibleModel('BRP069A61'), 'A61 not compatible');
	assert(!isLanCompatibleModel(''), 'empty not compatible');
	assert(listLanCompatibleModels().includes('BRP069A42'), 'list includes A42');
}

// --- mapper modes / fan ---
{
	assertEqual(docModeToCloud('3'), 'cooling', 'mode 3 → cooling');
	assertEqual(docModeToCloud('4'), 'heating', 'mode 4 → heating');
	assertEqual(cloudModeToDoc('fanOnly'), '6', 'fanOnly → 6');
	assertEqual(docFanToCloud('A').mode, 'auto', 'f_rate A → auto');
	assertEqual(docFanToCloud('B').mode, 'quiet', 'f_rate B → quiet');
	assertEqual(docFanToCloud('5').fixed, 3, 'f_rate 5 → fixed 3');
	assertEqual(cloudFanToDoc('fixed', 2), '4', 'fixed 2 → f_rate 4');
}

{
	const climate = mapLanToClimateState(
		{ ret: 'OK', pow: '1', mode: '3', stemp: '22.0', shum: '0', f_rate: 'A', f_dir: '1' },
		{ ret: 'OK', htemp: '21.5', otemp: '10', hhum: '45' },
	);
	assertEqual(climate.onOffMode, 'on', 'pow→on');
	assertEqual(climate.operationMode, 'cooling', 'mode→cooling');
	assertEqual(climate.targetTemperature, 22, 'stemp');
	assertEqual(climate.swingVertical, 'swing', 'f_dir 1 vertical');
	assertEqual(climate.roomTemperature, 21.5, 'htemp');
}

{
	const current = { pow: '1', mode: '3', stemp: '22.0', shum: '0', f_rate: 'A', f_dir: '0' };
	const next = applyCloudWriteToLanControl(current, {
		managementPoint: 'climateControl',
		dataPoint: 'onOffMode',
		value: 'off',
	});
	assert(next !== null, 'onOffMode mappable');
	assertEqual(next!.pow, '0', 'write off → pow 0');

	const unmapped = applyCloudWriteToLanControl(current, {
		managementPoint: 'climateControl',
		dataPoint: 'powerfulMode',
		value: 'on',
	});
	assert(unmapped === null, 'powerfulMode not on LAN → null (cloud fallback)');
}

// --- mode change restores per-mode setpoint memory (dt{mode}/dh{mode}) ---
{
	const fanOnlyControl = {
		pow: '1', mode: '6', stemp: '--', shum: '--', f_rate: 'A', f_dir: '0',
		dt1: '25.0', dt2: 'M', dt3: '26.0', dt4: '21.0', dh1: 'AUTO', dh2: '50', dh3: '0', dh4: '0',
	};
	const toCooling = applyCloudWriteToLanControl(fanOnlyControl, {
		managementPoint: 'climateControl',
		dataPoint: 'operationMode',
		value: 'cooling',
	});
	assertEqual(toCooling?.mode, '3', 'fanOnly → cooling sets mode 3');
	assertEqual(toCooling?.stemp, '26.0', 'fanOnly → cooling uses dt3 setpoint (not "--")');
	assertEqual(toCooling?.shum, '0', 'fanOnly → cooling uses dh3 humidity');

	const toDry = applyCloudWriteToLanControl(fanOnlyControl, {
		managementPoint: 'climateControl',
		dataPoint: 'operationMode',
		value: 'dry',
	});
	assertEqual(toDry?.stemp, 'M', 'fanOnly → dry uses dt2');
	assertEqual(toDry?.shum, '50', 'fanOnly → dry uses dh2');

	const noMemory = applyCloudWriteToLanControl(
		{ pow: '1', mode: '6', stemp: '--', shum: '--', f_rate: 'A', f_dir: '0' },
		{ managementPoint: 'climateControl', dataPoint: 'operationMode', value: 'heating' },
	);
	assert(
		noMemory !== null && Number.isFinite(Number(noMemory.stemp)),
		`fanOnly → heating without dt4 falls back to a numeric stemp (got ${noMemory?.stemp})`,
	);
	assert(
		noMemory !== null && noMemory.shum !== '--',
		`fanOnly → heating without dh4 does not send shum "--" (got ${noMemory?.shum})`,
	);

	const coolingToFan = applyCloudWriteToLanControl(
		{ pow: '1', mode: '3', stemp: '24.0', shum: '0', f_rate: 'A', f_dir: '0' },
		{ managementPoint: 'climateControl', dataPoint: 'operationMode', value: 'fanOnly' },
	);
	assertEqual(coolingToFan?.stemp, '--', 'cooling → fanOnly without dt6 sends stemp "--"');
	assertEqual(coolingToFan?.shum, '--', 'cooling → fanOnly without dh6 sends shum "--"');
}

// --- fan currentMode "fixed" from auto/quiet must pick a real speed ---
{
	const autoFan = { pow: '1', mode: '3', stemp: '24.0', shum: '0', f_rate: 'A', f_dir: '0' };
	const fixed = applyCloudWriteToLanControl(autoFan, {
		managementPoint: 'climateControl',
		dataPoint: 'fanControl',
		dataPointPath: '/operationModes/cooling/fanSpeed/currentMode',
		value: 'fixed',
	});
	assert(fixed !== null && fixed.f_rate !== 'A' && fixed.f_rate !== 'B', `auto → fixed changes f_rate (got ${fixed?.f_rate})`);
	assertEqual(docFanToCloud(fixed?.f_rate).mode, 'fixed', 'auto → fixed decodes as fixed');

	const withMemory = applyCloudWriteToLanControl(
		{ ...autoFan, f_rate: 'B', dfr3: '6' },
		{
			managementPoint: 'climateControl',
			dataPoint: 'fanControl',
			dataPointPath: '/operationModes/cooling/fanSpeed/currentMode',
			value: 'fixed',
		},
	);
	assertEqual(withMemory?.f_rate, '6', 'quiet → fixed reuses dfr{mode} memory when numeric');
}

// --- setpoint write for another mode must not overwrite current stemp ---
{
	const heating = { pow: '1', mode: '4', stemp: '21.0', shum: '0', f_rate: 'A', f_dir: '0' };
	const otherMode = applyCloudWriteToLanControl(heating, {
		managementPoint: 'climateControl',
		dataPoint: 'temperatureControl',
		dataPointPath: '/operationModes/cooling/setpoints/roomTemperature',
		value: 26,
	});
	assert(otherMode === null || otherMode.stemp === '21.0', `cooling setpoint while heating keeps stemp 21.0 (got ${otherMode?.stemp})`);

	const sameMode = applyCloudWriteToLanControl(heating, {
		managementPoint: 'climateControl',
		dataPoint: 'temperatureControl',
		dataPointPath: '/operationModes/heating/setpoints/roomTemperature',
		value: 22.5,
	});
	assertEqual(sameMode?.stemp, '22.5', 'heating setpoint while heating writes stemp');
}

// --- missing LAN sensors are not published as 0 ---
{
	const climate = mapLanToClimateState(
		{ pow: '1', mode: '3', stemp: '24.0', shum: '0', f_rate: 'A', f_dir: '0' },
		{ htemp: '22.0', otemp: '-', hhum: '-' },
	);
	const desc = buildLanDeviceDescription({
		deviceId: 'local-aabbccddeeff',
		name: 'Test',
		modelInfo: 'BRP069A42',
		ipAddress: '192.168.1.50',
		climate,
	}) as any;
	const cc = desc.managementPoints.find((mp: any) => mp.embeddedId === 'climateControl');
	const sensors = cc.sensoryData.value;
	assertEqual(sensors.roomTemperature?.value, 22, 'roomTemperature published when present');
	assert(sensors.outdoorTemperature === undefined, 'missing otemp not published as 0');
	assert(sensors.humidity === undefined, 'missing hhum not published as 0');
}

// --- swing directions follow get_model_info s_fdir ---
{
	const climate = mapLanToClimateState({ pow: '1', mode: '3', stemp: '24.0', shum: '0', f_rate: 'A', f_dir: '1' });
	const fanDir = (s_fdir?: string) => {
		const desc = buildLanDeviceDescription({
			deviceId: 'local-aabbccddeeff', name: 'Test', modelInfo: 'BRP069A42', ipAddress: '192.168.1.50', climate,
			caps: s_fdir === undefined ? {} : { s_fdir },
		}) as any;
		const cc = desc.managementPoints.find((mp: any) => mp.embeddedId === 'climateControl');
		return cc.fanControl.value.operationModes.cooling.fanDirection;
	};
	assertEqual(Object.keys(fanDir(undefined) ?? {}).sort(), ['horizontal', 'vertical'], 's_fdir absent → both swings');
	assertEqual(Object.keys(fanDir('1') ?? {}), ['vertical'], 's_fdir=1 → vertical only');
	assertEqual(Object.keys(fanDir('2') ?? {}), ['horizontal'], 's_fdir=2 → horizontal only');
	assert(fanDir('0') === undefined, 's_fdir=0 → no swing');
	assertEqual(Object.keys(fanDir('x') ?? {}).sort(), ['horizontal', 'vertical'], 'invalid s_fdir → both swings');
}

// --- special modes: adv read, en_spmode capabilities, set_special_mode params ---
{
	assertEqual(docAdvToCloud(''), { powerfulMode: 'off', econoMode: 'off', streamerMode: 'off' }, 'adv "" → all off');
	assertEqual(docAdvToCloud('2'), { powerfulMode: 'on', econoMode: 'off', streamerMode: 'off' }, 'adv 2 → powerful');
	assertEqual(docAdvToCloud('12/13'), { powerfulMode: 'off', econoMode: 'on', streamerMode: 'on' }, 'adv 12/13 → econo + streamer');
	assertEqual(docAdvToCloud(undefined), { powerfulMode: 'off', econoMode: 'off', streamerMode: 'off' }, 'adv absent → all off');
	assertEqual(supportedSpecialModes({}), ['powerfulMode'], 'en_spmode absent → powerful only');
	assertEqual(supportedSpecialModes({ en_spmode: '7' }), ['powerfulMode', 'econoMode', 'streamerMode'], 'en_spmode 7 → all');
	assertEqual(supportedSpecialModes({ en_spmode: '5' }), ['powerfulMode', 'streamerMode'], 'en_spmode 5 → powerful + streamer');
	assertEqual(supportedSpecialModes({ en_spmode: '0' }), [], 'en_spmode 0 → none');
	const w = (dataPoint: string, value: unknown) => cloudWriteToSpecialMode({ managementPoint: 'climateControl', dataPoint, value });
	assertEqual(w('powerfulMode', 'on'), { spmode_kind: '1', set_spmode: '1' }, 'powerful on');
	assertEqual(w('econoMode', 'off'), { spmode_kind: '2', set_spmode: '0' }, 'econo off');
	assertEqual(w('streamerMode', 'on'), { en_streamer: '1' }, 'streamer on');
	assert(w('onOffMode', 'on') === null, 'other datapoint → not a special mode');

	const climate = mapLanToClimateState({ pow: '1', mode: '3', stemp: '24.0', shum: '0', f_rate: 'A', f_dir: '0', adv: '2' });
	const cc = (caps: Record<string, string>) => (buildLanDeviceDescription({
		deviceId: 'local-aabbccddeeff', name: 'Test', modelInfo: 'BRP069B4x', ipAddress: '192.168.1.50', climate, caps,
	}) as any).managementPoints.find((mp: any) => mp.embeddedId === 'climateControl');
	assertEqual(cc({}).powerfulMode?.value, 'on', 'description: powerfulMode from adv');
	assert(cc({}).econoMode === undefined, 'description: no econoMode without en_spmode');
	assertEqual(cc({ en_spmode: '7' }).streamerMode?.value, 'off', 'description: streamerMode when en_spmode=7');
	assert(cc({ en_spmode: '0' }).powerfulMode === undefined, 'description: no powerfulMode when en_spmode=0');
}

// --- demand control mapping ---
{
	assertEqual(docDemandToCloud({ en_demand: '0', mode: '0', max_pow: '70' }), { currentMode: 'off', fixed: 70 }, 'en_demand=0 → off');
	assertEqual(docDemandToCloud({ en_demand: '1', mode: '2', max_pow: '55' }), { currentMode: 'auto', fixed: 55 }, 'mode 2 → auto');
	assertEqual(docDemandToCloud({ en_demand: '1', mode: '1', max_pow: '55' }).currentMode, 'scheduled', 'mode 1 → scheduled');
	const current = { en_demand: '1', mode: '0', max_pow: '70' };
	assertEqual(cloudWriteToDemandControl(current, '/modes/fixed', 57), { en_demand: '1', type: '1', mode: '0', max_pow: '55' }, 'fixed 57 → 55');
	assertEqual(cloudWriteToDemandControl(current, '/modes/fixed', 20)?.max_pow, '40', 'fixed clamped to 40');
	assertEqual(cloudWriteToDemandControl(current, '/currentMode', 'off'), { en_demand: '0' }, 'off');
	assertEqual(cloudWriteToDemandControl(current, '/currentMode', 'auto'), { en_demand: '1', type: '1', mode: '2', max_pow: '70' }, 'auto keeps max_pow');
	assert(cloudWriteToDemandControl(current, '/currentMode', 'scheduled') === null, 'scheduled not mapped');
}

// --- energy counters → cloud consumptionData shape ---
{
	const hourly = new Array(24).fill('1').join('/');
	const week = Array.from({ length: 14 }, (_, i) => String(i + 1)).join('/'); // index 0 = today
	const months = new Array(12).fill('10').join('/');
	const e = buildElectricalConsumption({
		day: { curr_day_heat: hourly, prev_1day_heat: hourly, curr_day_cool: hourly, prev_1day_cool: hourly },
		week: { s_dayw: '3', week_heat: week, week_cool: week }, // Wednesday
		year: { curr_year_heat: months, prev_year_heat: months, curr_year_cool: months, prev_year_cool: months },
	})!;
	assertEqual(e.heating.d?.length, 24, 'd: 24 two-hour slots');
	assertEqual(e.heating.d?.[12], 0.2, 'd: 2 hours × 0.1 kWh');
	assertEqual(e.heating.w?.[7 + 2], 0.1, 'w: today (Wed) = index 0');
	assertEqual(e.heating.w?.[7], 0.3, 'w: this Monday = 2 days ago');
	assertEqual(e.heating.w?.[13], 0, 'w: future Sunday = 0');
	assertEqual(e.heating.w?.[6], 0.4, 'w: last Sunday = 3 days ago');
	assertEqual(e.heating.w?.[0], 1, 'w: last Monday = 9 days ago');
	assertEqual(e.cooling.m?.length, 24, 'm: 24 months');
	assertEqual(e.cooling.m?.[23], 1, 'm: 10 × 0.1 kWh');
	const partial = buildElectricalConsumption({ year: { curr_year_heat: months, prev_year_heat: months } }, e);
	assertEqual(partial?.heating.d, e.heating.d, 'missing day source keeps previous series');
	assert(buildElectricalConsumption({}) === null, 'nothing read → null');
	assert(buildElectricalConsumption({ day: { curr_day_heat: '1/2' } }) === null, 'short series ignored');
}

// --- query keeps / and : literal (notify_date_time) ---
assertEqual(toLanQuery({ date: '2026/12/02', time: '12:00:00', name: 'a b&c' }), 'date=2026/12/02&time=12:00:00&name=a%20b%26c', 'toLanQuery keeps / and :');

// --- pollIntervalSeconds default / bounds ---
{
	const resolved = resolveLocalConfig({
		authMode: 'developer_portal',
		local: { enabled: true },
	});
	assertEqual(resolved.pollIntervalSeconds, undefined, 'omit → undefined (runtime default 60)');
	assertEqual(resolved.enabled, true, 'local.enabled respected in hybrid');
}

{
	const baseLocal = {
		authMode: 'local' as const,
		local: {
			enabled: true,
			devices: [{ ip: '192.168.1.50' }],
			pollIntervalSeconds: 60,
		},
	};
	const ok = validateDaikinConfig(baseLocal);
	assert(ok.length === 0, 'pollIntervalSeconds 60 accepted (default)');

	const low = validateDaikinConfig({
		...baseLocal,
		local: { ...baseLocal.local, pollIntervalSeconds: 4 },
	});
	assert(
		low.some((e) => e.field === 'daikin.local.pollIntervalSeconds' && e.message.includes('5 and 300')),
		'pollIntervalSeconds < 5 rejected',
	);

	const high = validateDaikinConfig({
		...baseLocal,
		local: { ...baseLocal.local, pollIntervalSeconds: 301 },
	});
	assert(
		high.some((e) => e.field === 'daikin.local.pollIntervalSeconds' && e.message.includes('5 and 300')),
		'pollIntervalSeconds > 300 rejected',
	);

	const edges = validateDaikinConfig({
		...baseLocal,
		local: { ...baseLocal.local, pollIntervalSeconds: 5 },
	});
	assert(edges.length === 0, 'pollIntervalSeconds 5 accepted');
	const edgeHigh = validateDaikinConfig({
		...baseLocal,
		local: { ...baseLocal.local, pollIntervalSeconds: 300 },
	});
	assert(edgeHigh.length === 0, 'pollIntervalSeconds 300 accepted');
}

// --- HTTP transport: request shape a fetch()-hostile module accepts (403 on BRP069A42 with fetch) ---
/** Fake module: replies per `handler(rawRequest)`, or never when it returns null. */
function fakeModule(handler: (raw: string) => string | null): Promise<{ ip: string; port: number; requests: string[]; close: () => void }> {
	const requests: string[] = [];
	const server = net.createServer((socket) => {
		socket.on('error', () => { /* client aborts (timeout / size cap) reset the socket */ });
		socket.once('data', (data) => {
			const raw = data.toString();
			requests.push(raw);
			const reply = handler(raw);
			if (reply !== null) {
				socket.end(reply);
			}
		});
	});
	return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
		ip: '127.0.0.1',
		port: (server.address() as net.AddressInfo).port,
		requests,
		close: () => server.close(),
	})));
}

async function httpTransportTests(): Promise<void> {
	// Rejects like the reported BRP069A42 does for fetch()
	const strict = await fakeModule((raw) => /sec-fetch-mode|user-agent: node/i.test(raw)
		? 'HTTP/1.0 403 Forbidden\r\n\r\n'
		: 'HTTP/1.0 200 OK\r\nContent-Type: text/plain\r\n\r\nret=OK,pow=1,mode=3,stemp=24.0,shum=0,f_rate=A,f_dir=0');
	try {
		const client = new LocalHttpClient({ timeoutMs: 2000 });
		const ctrl = await client.get(`${strict.ip}:${strict.port}`, '/aircon/get_control_info');
		assertEqual(ctrl.mode, '3', 'GET accepted by fetch-hostile module and parsed');
		const raw = strict.requests[0] ?? '';
		assert(raw.startsWith('GET /aircon/get_control_info HTTP/1.1\r\n'), 'plain GET request line');
		assert(/user-agent: DaikinOnlineController\//i.test(raw), 'Daikin app User-Agent sent');
		assert(!/sec-fetch-mode/i.test(raw), 'no sec-fetch-mode header');
		assert(/connection: close/i.test(raw), 'Connection: close (no keep-alive)');
		await client.setControlInfo(`${strict.ip}:${strict.port}`, { pow: '1', mode: '3', stemp: '22.0', shum: '0', f_rate: 'A', f_dir: '0' });
		assert((strict.requests[1] ?? '').startsWith('GET /aircon/set_control_info?pow=1&mode=3&stemp=22.0&shum=0&f_rate=A&f_dir=0 HTTP/1.1'), 'set_control_info sent as GET query');
	} finally {
		strict.close();
	}

	// HTTP error = module-side rejection (no causeError → not "unreachable")
	const forbidden = await fakeModule(() => 'HTTP/1.0 403 Forbidden\r\n\r\n');
	try {
		await new LocalHttpClient({ timeoutMs: 2000 }).get(`${forbidden.ip}:${forbidden.port}`, '/common/basic_info');
		assert(false, '403 must throw');
	} catch (err) {
		assert(err instanceof LocalHttpError && /HTTP 403/.test(err.message), '403 → LocalHttpError "HTTP 403"');
		assert(err instanceof LocalHttpError && err.causeError === undefined, '403 has no causeError');
	} finally {
		forbidden.close();
	}

	// Silent module → timeout with causeError (unreachable)
	const silent = await fakeModule(() => null);
	try {
		await new LocalHttpClient({ timeoutMs: 300 }).get(`${silent.ip}:${silent.port}`, '/common/basic_info');
		assert(false, 'timeout must throw');
	} catch (err) {
		assert(err instanceof LocalHttpError && err.causeError !== undefined, 'timeout → LocalHttpError with causeError');
	} finally {
		silent.close();
	}

	// Oversized body (rogue host at the module IP) → aborted before buffering it all
	const huge = await fakeModule(() => 'HTTP/1.0 200 OK\r\n\r\nret=OK,' + 'x'.repeat(200 * 1024));
	try {
		await new LocalHttpClient({ timeoutMs: 2000 }).get(`${huge.ip}:${huge.port}`, '/common/basic_info');
		assert(false, 'oversized body must throw');
	} catch (err) {
		assert(err instanceof LocalHttpError && /larger than/.test(err.message), `oversized body → LocalHttpError (${err instanceof Error ? err.message : err})`);
		assert(err instanceof LocalHttpError && err.causeError !== undefined, 'oversized body has causeError');
	} finally {
		huge.close();
	}

	// Clock not set (home-only module) → notify_date_time with host UTC time
	const clock = await fakeModule((raw) => 'HTTP/1.0 200 OK\r\n\r\n' + (raw.includes('get_datetime') ? 'ret=OK,sta=0,cur=-' : 'ret=OK'));
	try {
		const synced = await new LocalHttpClient({ timeoutMs: 2000 }).syncClockIfUnset(`${clock.ip}:${clock.port}`, new Date('2026-12-02T08:05:09Z'));
		assert(synced, 'syncClockIfUnset → true when sta=0');
		assert(clock.requests[1]?.startsWith('GET /common/notify_date_time?date=2026/12/02&zone=GMT&time=08:05:09 '), 'notify_date_time request line');
	} finally {
		clock.close();
	}

	// Headers sent, body never finished → still times out
	const stalled = await fakeModule(() => 'HTTP/1.0 200 OK\r\nContent-Length: 100\r\n\r\nret=OK');
	try {
		await new LocalHttpClient({ timeoutMs: 300 }).get(`${stalled.ip}:${stalled.port}`, '/common/basic_info');
		assert(false, 'stalled body must throw');
	} catch (err) {
		assert(err instanceof LocalHttpError, `stalled body → LocalHttpError (${err instanceof Error ? err.message : err})`);
	} finally {
		stalled.close();
	}
}

async function discoveryTests(): Promise<void> {
	const responder = dgram.createSocket('udp4');
	const received: string[] = [];
	responder.on('message', (msg, rinfo) => {
		received.push(msg.toString());
		for (const reply of [
			'ret=OK,type=aircon,mac=AABBCCDDEEFF,name=%53alon',
			'ret=OK,type=aircon,mac=112233445566,protocol=DGC,ver=2_6_0', // Onecta adapter without classic API
			'garbage',
			'ret=NG,mac=999999999999',
		]) {
			responder.send(reply, rinfo.port, rinfo.address);
		}
	});
	await new Promise<void>((r) => responder.bind(0, '127.0.0.1', () => r()));
	try {
		const found = await discoverLanModules({
			broadcastAddresses: ['127.0.0.1'],
			targetPort: (responder.address() as net.AddressInfo).port,
			listenPort: 0,
			timeoutMs: 300,
		});
		assertEqual(received, ['DAIKIN_UDP/common/basic_info'], 'discovery message');
		assertEqual(found.map((m) => [m.ip, m.mac]), [['127.0.0.1', 'AABBCCDDEEFF']], 'only valid classic modules kept');
	} finally {
		responder.close();
	}
}

httpTransportTests().then(discoveryTests).then(() => {
	if (failed > 0) {
		console.error(`\n${failed} assertion(s) failed`);
		process.exit(1);
	}
	console.log('\nAll local LAN unit tests passed');
	process.exit(0);
}, (err) => {
	console.error('FAIL: http transport tests crashed', err);
	process.exit(1);
});
