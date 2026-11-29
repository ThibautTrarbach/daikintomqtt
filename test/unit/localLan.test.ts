/**
 * Unit tests for LAN HTTP parse / compatibility / mapper / poll config.
 * Run: npx ts-node test/unit/localLan.test.ts
 */

import {
	parseLanResponse,
	isLanResponseOk,
	toLanQuery,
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
} from '../../src/modules/local/LanMapper';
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

if (failed > 0) {
	console.error(`\n${failed} assertion(s) failed`);
	process.exit(1);
}
console.log('\nAll local LAN unit tests passed');
