/**
 * Map Online Controller LAN fields ↔ Onecta-shaped climateControl values
 * (same enums as MQTT / Home Assistant / Jeedom).
 */

import type { LanKeyValue } from './LocalHttpClient';

export type CloudOperationMode = 'auto' | 'dry' | 'cooling' | 'heating' | 'fanOnly';
export type CloudOnOff = 'on' | 'off';
export type CloudFanMode = 'auto' | 'quiet' | 'fixed';
export type CloudSwing = 'stop' | 'swing';

/** DOC mode codes → cloud operationMode */
const DOC_MODE_TO_CLOUD: Record<string, CloudOperationMode> = {
	'0': 'auto',
	'1': 'auto',
	'7': 'auto',
	'2': 'dry',
	'3': 'cooling',
	'4': 'heating',
	'6': 'fanOnly',
};

const CLOUD_MODE_TO_DOC: Record<CloudOperationMode, string> = {
	auto: '1',
	dry: '2',
	cooling: '3',
	heating: '4',
	fanOnly: '6',
};

export interface LanClimateState {
	onOffMode: CloudOnOff;
	operationMode: CloudOperationMode;
	targetTemperature: number | null;
	humiditySetpoint: number | null;
	fanMode: CloudFanMode;
	fanFixed: number | null;
	swingVertical: CloudSwing;
	swingHorizontal: CloudSwing;
	roomTemperature: number | null;
	outdoorTemperature: number | null;
	roomHumidity: number | null;
	powerfulMode: CloudOnOff;
	econoMode: CloudOnOff;
	streamerMode: CloudOnOff;
	/** Raw DOC control fields for set_control_info merge */
	rawControl: LanKeyValue;
}

/** `adv` codes of get_control_info, combinable with "/" (e.g. "2/13" = powerful + streamer). */
const ADV_CODES = { powerfulMode: '2', econoMode: '12', streamerMode: '13' } as const;
export type SpecialModeDataPoint = keyof typeof ADV_CODES;
const SPECIAL_MODES = Object.keys(ADV_CODES) as SpecialModeDataPoint[];

export function docAdvToCloud(adv: string | undefined): Record<SpecialModeDataPoint, CloudOnOff> {
	const active = new Set((adv ?? '').split('/'));
	return {
		powerfulMode: active.has(ADV_CODES.powerfulMode) ? 'on' : 'off',
		econoMode: active.has(ADV_CODES.econoMode) ? 'on' : 'off',
		streamerMode: active.has(ADV_CODES.streamerMode) ? 'on' : 'off',
	};
}

/**
 * Special modes the unit supports, from get_model_info `en_spmode`.
 * shortcut: bit meaning (1 powerful, 2 econo, 4 streamer) is inferred from field samples (0, 5, 7),
 * not documented; confirm with user captures. Absent/invalid → powerful only (previous behaviour).
 */
export function supportedSpecialModes(caps: LanKeyValue = {}): SpecialModeDataPoint[] {
	const mask = Number(caps.en_spmode);
	if (caps.en_spmode === undefined || caps.en_spmode === '' || !Number.isInteger(mask)) {
		return ['powerfulMode'];
	}
	return SPECIAL_MODES.filter((_, bit) => mask & (1 << bit));
}

/** Cloud special-mode write → /aircon/set_special_mode params, or null when not a special mode. */
export function cloudWriteToSpecialMode(write: { managementPoint: string; dataPoint: string; value: unknown }): LanKeyValue | null {
	if (write.managementPoint !== 'climateControl' || !SPECIAL_MODES.includes(write.dataPoint as SpecialModeDataPoint)) {
		return null;
	}
	const on = write.value === 'on' || write.value === true ? '1' : '0';
	if (write.dataPoint === 'streamerMode') {
		return { en_streamer: on };
	}
	return { spmode_kind: write.dataPoint === 'powerfulMode' ? '1' : '2', set_spmode: on };
}

/** get_demand_control `mode` → cloud demandControl currentMode (when en_demand=1). */
const DEMAND_MODE_TO_CLOUD: Record<string, string> = { '0': 'fixed', '1': 'scheduled', '2': 'auto' };

export function docDemandToCloud(raw: LanKeyValue): { currentMode: string; fixed: number | null } {
	return {
		currentMode: raw.en_demand === '1' ? DEMAND_MODE_TO_CLOUD[raw.mode] ?? 'fixed' : 'off',
		fixed: parseOptionalNumber(raw.max_pow),
	};
}

/** Module accepts max_pow 40–100 in steps of 5. */
function toMaxPow(n: number): string {
	return String(Math.min(100, Math.max(40, Math.round(n / 5) * 5)));
}

/**
 * Cloud demandControl write → /aircon/set_demand_control params (from fresh get_demand_control).
 * `scheduled` → null: it would rely on a schedule we do not map (AGENTS.md: no partial schedule mapping).
 */
export function cloudWriteToDemandControl(current: LanKeyValue, dataPointPath: string | undefined, value: unknown): LanKeyValue | null {
	const currentPow = parseOptionalNumber(current.max_pow) ?? 100;
	if (dataPointPath?.includes('modes/fixed')) {
		const n = typeof value === 'number' ? value : Number(value);
		return Number.isFinite(n) ? { en_demand: '1', type: '1', mode: '0', max_pow: toMaxPow(n) } : null;
	}
	if (dataPointPath?.includes('currentMode')) {
		if (value === 'off') {
			return { en_demand: '0' };
		}
		if (value === 'auto' || value === 'fixed') {
			return { en_demand: '1', type: '1', mode: value === 'auto' ? '2' : '0', max_pow: toMaxPow(currentPow) };
		}
	}
	return null;
}

export function applyDemandControlToManagementPoints(managementPoints: Record<string, any>, raw: LanKeyValue): void {
	const dc = managementPoints.climateControl?.demandControl;
	if (!dc) {
		return;
	}
	const { currentMode, fixed } = docDemandToCloud(raw);
	if (dc['/currentMode']) {
		dc['/currentMode'].value = currentMode;
	}
	if (dc['/modes/fixed'] && fixed !== null) {
		dc['/modes/fixed'].value = fixed;
	}
}

/** Raw responses of get_day_power_ex / get_week_power_ex / get_year_power_ex (any may be missing). */
export interface LanEnergyRaw {
	day?: LanKeyValue;
	week?: LanKeyValue;
	year?: LanKeyValue;
}

interface ConsumptionSeries {
	d?: number[];
	w?: number[];
	m?: number[];
}

export interface ElectricalConsumption {
	unit: 'kWh';
	heating: ConsumptionSeries;
	cooling: ConsumptionSeries;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

/** "1/0/12/…" in 0.1 kWh → kWh numbers, or null when absent/invalid. */
function tenthsKwh(list: string | undefined, expected: number): number[] | null {
	const values = (list ?? '').split('/').map(Number);
	if (values.length < expected || !values.every(Number.isFinite)) {
		return null;
	}
	return values.slice(0, expected).map((v) => round1(v / 10));
}

/** 24 hourly values → 12 two-hour slots (cloud `d` granularity). */
function twoHourSlots(hourly: number[]): number[] {
	return Array.from({ length: 12 }, (_, i) => round1(hourly[2 * i] + hourly[2 * i + 1]));
}

/**
 * week_*: 14 days, index 0 = today going back; s_dayw = today's weekday (0 = Sunday), per openHAB.
 * Cloud `w`: [last week Mon..Sun, this week Mon..Sun], future days 0.
 */
function weekToCloud(days: number[], sDayw: number): number[] {
	const today = (sDayw + 6) % 7; // Monday = 0
	const w = new Array<number>(14).fill(0);
	for (let k = 0; k <= today; k++) {
		w[7 + k] = days[today - k];
	}
	for (let k = 0; k < 7; k++) {
		w[k] = days[today + 7 - k];
	}
	return w;
}

/**
 * LAN energy counters (0.1 kWh) → Onecta `consumptionData/electrical` shape read by consumptionPack:
 * d = [yesterday, today] in 2 h slots, w = [last week, this week] by day, m = [last year, this year] by month.
 * A missing/failed source keeps the previous series.
 */
export function buildElectricalConsumption(raw: LanEnergyRaw, previous?: Partial<ElectricalConsumption>): ElectricalConsumption | null {
	const series = (kind: 'heat' | 'cool', prev?: ConsumptionSeries): ConsumptionSeries => {
		const out: ConsumptionSeries = { ...prev };
		const yesterday = tenthsKwh(raw.day?.[`prev_1day_${kind}`], 24);
		const today = tenthsKwh(raw.day?.[`curr_day_${kind}`], 24);
		if (yesterday && today) {
			out.d = [...twoHourSlots(yesterday), ...twoHourSlots(today)];
		}
		const week = tenthsKwh(raw.week?.[`week_${kind}`], 14);
		const sDayw = Number(raw.week?.s_dayw);
		if (week && Number.isInteger(sDayw) && sDayw >= 0 && sDayw <= 6) {
			out.w = weekToCloud(week, sDayw);
		}
		const lastYear = tenthsKwh(raw.year?.[`prev_year_${kind}`], 12);
		const thisYear = tenthsKwh(raw.year?.[`curr_year_${kind}`], 12);
		if (lastYear && thisYear) {
			out.m = [...lastYear, ...thisYear];
		}
		return out;
	};
	const heating = series('heat', previous?.heating);
	const cooling = series('cool', previous?.cooling);
	const empty = (s: ConsumptionSeries) => !s.d && !s.w && !s.m;
	return empty(heating) && empty(cooling) ? null : { unit: 'kWh', heating, cooling };
}

export function applyElectricalToManagementPoints(managementPoints: Record<string, any>, electrical: ElectricalConsumption): void {
	const cc = managementPoints.climateControl;
	if (cc) {
		cc.consumptionData = { ...(cc.consumptionData ?? {}), '/electrical': electrical };
	}
}

function parseOptionalNumber(raw: string | undefined): number | null {
	if (raw === undefined || raw === '' || raw === '-' || raw === '--' || raw === 'M') {
		return null;
	}
	const n = Number(raw);
	return Number.isFinite(n) ? n : null;
}

export function docModeToCloud(mode: string | undefined): CloudOperationMode {
	if (!mode) {
		return 'auto';
	}
	return DOC_MODE_TO_CLOUD[mode] ?? 'auto';
}

export function cloudModeToDoc(mode: CloudOperationMode): string {
	return CLOUD_MODE_TO_DOC[mode] ?? '1';
}

export function docPowToCloud(pow: string | undefined): CloudOnOff {
	return pow === '1' ? 'on' : 'off';
}

export function cloudOnOffToDoc(value: CloudOnOff): string {
	return value === 'on' ? '1' : '0';
}

/** f_rate: A=auto, B=quiet, 3–7 = speeds 1–5 */
export function docFanToCloud(fRate: string | undefined): { mode: CloudFanMode; fixed: number | null } {
	if (fRate === 'A' || fRate === undefined || fRate === '') {
		return { mode: 'auto', fixed: null };
	}
	if (fRate === 'B') {
		return { mode: 'quiet', fixed: null };
	}
	const speed = Number(fRate);
	if (Number.isFinite(speed) && speed >= 3 && speed <= 7) {
		return { mode: 'fixed', fixed: speed - 2 }; // 3→1 … 7→5
	}
	return { mode: 'auto', fixed: null };
}

export function cloudFanToDoc(mode: CloudFanMode, fixed: number | null): string {
	if (mode === 'quiet') {
		return 'B';
	}
	if (mode === 'fixed' && fixed !== null && fixed >= 1 && fixed <= 5) {
		return String(fixed + 2);
	}
	return 'A';
}

/** f_dir: 0 stop, 1 vertical, 2 horizontal, 3 both (3D) */
export function docDirToCloud(fDir: string | undefined): { vertical: CloudSwing; horizontal: CloudSwing } {
	switch (fDir) {
		case '1':
			return { vertical: 'swing', horizontal: 'stop' };
		case '2':
			return { vertical: 'stop', horizontal: 'swing' };
		case '3':
			return { vertical: 'swing', horizontal: 'swing' };
		default:
			return { vertical: 'stop', horizontal: 'stop' };
	}
}

export function cloudDirToDoc(vertical: CloudSwing, horizontal: CloudSwing): string {
	const v = vertical === 'swing';
	const h = horizontal === 'swing';
	if (v && h) {
		return '3';
	}
	if (v) {
		return '1';
	}
	if (h) {
		return '2';
	}
	return '0';
}

/**
 * Merge get_control_info + get_sensor_info into a cloud-semantic climate state.
 */
export function mapLanToClimateState(control: LanKeyValue, sensor: LanKeyValue = {}): LanClimateState {
	const fan = docFanToCloud(control.f_rate);
	const dir = docDirToCloud(control.f_dir);
	return {
		onOffMode: docPowToCloud(control.pow),
		operationMode: docModeToCloud(control.mode),
		targetTemperature: parseOptionalNumber(control.stemp),
		humiditySetpoint: parseOptionalNumber(control.shum),
		fanMode: fan.mode,
		fanFixed: fan.fixed,
		swingVertical: dir.vertical,
		swingHorizontal: dir.horizontal,
		roomTemperature: parseOptionalNumber(sensor.htemp),
		outdoorTemperature: parseOptionalNumber(sensor.otemp),
		roomHumidity: parseOptionalNumber(sensor.hhum),
		...docAdvToCloud(control.adv),
		rawControl: { ...control },
	};
}

const DEFAULT_FIXED_FAN_SPEED = 3;
const DEFAULT_STEMP = '22.0';
const DEFAULT_DRY_SHUM = '50';

/** `/operationModes/{mode}/...` → mode, or null when the path is not mode-scoped. */
function extractOperationMode(dataPointPath: string | undefined): CloudOperationMode | null {
	const match = /\/operationModes\/([^/]+)\//.exec(dataPointPath ?? '');
	if (!match) {
		return null;
	}
	const mode = match[1] as CloudOperationMode;
	return mode in CLOUD_MODE_TO_DOC ? mode : null;
}

function isUsableMemory(raw: string | undefined): raw is string {
	return raw !== undefined && raw !== '' && raw !== '-';
}

/**
 * Setpoints to send when switching mode: per-mode memory (dt{mode}/dh{mode}) from
 * get_control_info, else values valid for the target mode (DOC rejects "--" in heat/cool).
 */
function resolveModeSetpoints(
	current: LanKeyValue,
	docMode: string,
	next: LanKeyValue,
): { stemp: string; shum: string } {
	const memTemp = current[`dt${docMode}`];
	const memHum = current[`dh${docMode}`];
	const cloudMode = docModeToCloud(docMode);

	if (cloudMode === 'fanOnly') {
		return {
			stemp: isUsableMemory(memTemp) ? memTemp : '--',
			shum: isUsableMemory(memHum) ? memHum : '--',
		};
	}
	if (cloudMode === 'dry') {
		const shum = parseOptionalNumber(next.shum) !== null ? next.shum : DEFAULT_DRY_SHUM;
		return {
			stemp: isUsableMemory(memTemp) ? memTemp : 'M',
			shum: isUsableMemory(memHum) ? memHum : shum,
		};
	}

	const stemp =
		isUsableMemory(memTemp) && memTemp !== '--' && memTemp !== 'M'
			? memTemp
			: parseOptionalNumber(next.stemp) !== null
				? next.stemp
				: DEFAULT_STEMP;
	const shum =
		isUsableMemory(memHum) && memHum !== '--'
			? memHum
			: parseOptionalNumber(next.shum) !== null
				? next.shum
				: '0';
	return { stemp, shum };
}

/** Fixed fan speed (1–5) to use when switching from auto/quiet: dfr{mode} memory, else default. */
function rememberedFixedSpeed(current: LanKeyValue, docMode: string): number {
	const remembered = docFanToCloud(current[`dfr${docMode}`]);
	return remembered.fixed ?? DEFAULT_FIXED_FAN_SPEED;
}

/**
 * Apply a cloud-style write into a DOC control map (for set_control_info).
 * Starts from current LAN control info and overlays the change.
 */
export function applyCloudWriteToLanControl(
	current: LanKeyValue,
	write: {
		managementPoint: string;
		dataPoint: string;
		dataPointPath?: string;
		value: unknown;
	},
): LanKeyValue | null {
	if (write.managementPoint !== 'climateControl') {
		return null;
	}

	const next: LanKeyValue = {
		pow: current.pow ?? '0',
		mode: current.mode ?? '1',
		stemp: current.stemp ?? '20',
		shum: current.shum ?? '0',
		f_rate: current.f_rate ?? 'A',
		f_dir: current.f_dir ?? '0',
	};

	const { dataPoint, dataPointPath, value } = write;

	if (dataPoint === 'onOffMode') {
		next.pow = cloudOnOffToDoc(value === 'on' || value === true ? 'on' : 'off');
		return next;
	}

	if (dataPoint === 'operationMode' && typeof value === 'string') {
		const docMode = cloudModeToDoc(value as CloudOperationMode);
		if (docMode !== next.mode) {
			const setpoints = resolveModeSetpoints(current, docMode, next);
			next.stemp = setpoints.stemp;
			next.shum = setpoints.shum;
		}
		next.mode = docMode;
		return next;
	}

	if (dataPoint === 'temperatureControl' && dataPointPath?.includes('roomTemperature')) {
		const targetMode = extractOperationMode(dataPointPath);
		if (targetMode && targetMode !== docModeToCloud(next.mode)) {
			// stemp only holds the active mode's setpoint → let the cloud handle other modes
			return null;
		}
		const n = typeof value === 'number' ? value : Number(value);
		if (Number.isFinite(n)) {
			next.stemp = n.toFixed(1);
		}
		return next;
	}

	if (dataPoint === 'fanControl') {
		const fan = docFanToCloud(next.f_rate);
		const dir = docDirToCloud(next.f_dir);
		if (dataPointPath?.includes('fanSpeed/currentMode') && typeof value === 'string') {
			const fixed = value === 'fixed' && fan.fixed === null ? rememberedFixedSpeed(current, next.mode) : fan.fixed;
			next.f_rate = cloudFanToDoc(value as CloudFanMode, fixed);
			return next;
		}
		if (dataPointPath?.includes('fanSpeed/modes/fixed')) {
			const n = typeof value === 'number' ? value : Number(value);
			next.f_rate = cloudFanToDoc('fixed', Number.isFinite(n) ? n : 3);
			return next;
		}
		if (dataPointPath?.includes('fanDirection/vertical')) {
			next.f_dir = cloudDirToDoc(value === 'swing' ? 'swing' : 'stop', dir.horizontal);
			return next;
		}
		if (dataPointPath?.includes('fanDirection/horizontal')) {
			next.f_dir = cloudDirToDoc(dir.vertical, value === 'swing' ? 'swing' : 'stop');
			return next;
		}
	}

	// Unmappable cloud datapoint (powerful, schedule, …) → caller should use cloud
	return null;
}

function leaf(value: unknown, settable = false, extra: Record<string, unknown> = {}): Record<string, unknown> {
	return { value, settable, ...extra };
}

/** Only sensors the module actually reports ("-" → absent, never 0). */
function buildSensoryLeaves(climate: LanClimateState): Record<string, unknown> {
	const sensors: Record<string, unknown> = {};
	if (climate.roomTemperature !== null) {
		sensors.roomTemperature = leaf(climate.roomTemperature);
	}
	if (climate.outdoorTemperature !== null) {
		sensors.outdoorTemperature = leaf(climate.outdoorTemperature);
	}
	if (climate.roomHumidity !== null) {
		sensors.humidity = leaf(climate.roomHumidity);
	}
	return sensors;
}

const OPERATION_MODES = ['fanOnly', 'heating', 'cooling', 'auto', 'dry'];
const FAN_MODES = ['auto', 'quiet', 'fixed'];

/**
 * Build Onecta-like managementPoints array for setDescription / local-only devices.
 */
export function buildLanDeviceDescription(opts: {
	deviceId: string;
	name: string;
	modelInfo: string;
	macAddress?: string;
	ipAddress: string;
	firmwareVersion?: string;
	climate: LanClimateState;
	/** get_model_info: `s_fdir` swing directions (0 none, 1 vertical, 2 horizontal, 3 both; absent → both), `en_spmode` special modes */
	caps?: LanKeyValue;
	/** get_demand_control response, only when the unit advertises demand control (`dmnd=1`) */
	demand?: LanKeyValue;
	electrical?: ElectricalConsumption | null;
}): Record<string, unknown> {
	const mode = opts.climate.operationMode;
	const stemp = opts.climate.targetTemperature ?? 20;
	const fanMode = opts.climate.fanMode;
	const fanFixed = opts.climate.fanFixed ?? 3;
	const sFdir = Number(opts.caps?.s_fdir ?? '3');
	const swingMask = Number.isInteger(sFdir) && sFdir >= 0 && sFdir <= 3 ? sFdir : 3;
	const fanDirection: Record<string, unknown> = {};
	if (swingMask & 2) {
		fanDirection.horizontal = { currentMode: leaf(opts.climate.swingHorizontal, true, { values: ['stop', 'swing'] }) };
	}
	if (swingMask & 1) {
		fanDirection.vertical = { currentMode: leaf(opts.climate.swingVertical, true, { values: ['stop', 'swing'] }) };
	}

	const buildFanForMode = () => ({
		fanSpeed: {
			currentMode: leaf(fanMode, true, { values: FAN_MODES }),
			modes: {
				fixed: leaf(fanFixed, true, { minValue: 1, maxValue: 5, stepValue: 1 }),
			},
		},
		...(swingMask ? { fanDirection } : {}),
	});

	const fanOperationModes: Record<string, unknown> = {};
	const tempOperationModes: Record<string, unknown> = {};
	for (const m of OPERATION_MODES) {
		fanOperationModes[m] = buildFanForMode();
		if (m !== 'dry' && m !== 'fanOnly') {
			tempOperationModes[m] = {
				setpoints: {
					roomTemperature: leaf(stemp, true, { minValue: 18, maxValue: 32, stepValue: 0.5 }),
				},
			};
		}
	}

	return {
		id: opts.deviceId,
		name: opts.name,
		isCloudConnectionUp: { value: false },
		managementPoints: [
			{
				embeddedId: 'gateway',
				modelInfo: leaf(opts.modelInfo),
				macAddress: leaf(opts.macAddress ?? ''),
				ipAddress: leaf(opts.ipAddress),
				firmwareVersion: leaf(opts.firmwareVersion ?? ''),
				name: leaf(opts.name, true),
			},
			{
				embeddedId: 'climateControl',
				name: leaf(opts.name, true),
				operationMode: leaf(mode, true, { values: OPERATION_MODES }),
				onOffMode: leaf(opts.climate.onOffMode, true, { values: ['on', 'off'] }),
				isHolidayModeActive: leaf('off'),
				isInErrorState: leaf('off'),
				isInModeConflict: leaf('off'),
				isInWarningState: leaf('off'),
				isInCautionState: leaf('off'),
				...Object.fromEntries(
					supportedSpecialModes(opts.caps).map((dp) => [dp, leaf(opts.climate[dp], true)]),
				),
				...(supportedSpecialModes(opts.caps).includes('powerfulMode')
					? { isPowerfulModeActive: leaf(opts.climate.powerfulMode) }
					: {}),
				...(opts.demand
					? {
						demandControl: {
							value: {
								currentMode: leaf(docDemandToCloud(opts.demand).currentMode, true, { values: ['off', 'auto', 'fixed'] }),
								modes: {
									fixed: leaf(docDemandToCloud(opts.demand).fixed ?? 100, true, { minValue: 40, maxValue: 100, stepValue: 5 }),
								},
							},
						},
					}
					: {}),
				...(opts.electrical ? { consumptionData: { value: { electrical: opts.electrical } } } : {}),
				sensoryData: {
					value: buildSensoryLeaves(opts.climate),
				},
				temperatureControl: {
					value: {
						operationModes: tempOperationModes,
					},
				},
				fanControl: {
					value: {
						operationModes: fanOperationModes,
					},
				},
			},
		],
	};
}

/**
 * Patch traversed managementPoints on an existing cloud device after a LAN poll.
 */
export function applyClimateStateToManagementPoints(
	managementPoints: Record<string, any>,
	climate: LanClimateState,
): void {
	const cc = managementPoints.climateControl;
	if (!cc) {
		return;
	}

	if (cc.onOffMode) {
		cc.onOffMode.value = climate.onOffMode;
	}
	if (cc.operationMode) {
		cc.operationMode.value = climate.operationMode;
	}

	const mode = climate.operationMode;
	const stempPath = `/operationModes/${mode}/setpoints/roomTemperature`;
	if (cc.temperatureControl?.[stempPath] && climate.targetTemperature !== null) {
		cc.temperatureControl[stempPath].value = climate.targetTemperature;
	}

	const fanModePath = `/operationModes/${mode}/fanSpeed/currentMode`;
	if (cc.fanControl?.[fanModePath]) {
		cc.fanControl[fanModePath].value = climate.fanMode;
	}
	const fanFixedPath = `/operationModes/${mode}/fanSpeed/modes/fixed`;
	if (cc.fanControl?.[fanFixedPath] && climate.fanFixed !== null) {
		cc.fanControl[fanFixedPath].value = climate.fanFixed;
	}
	const vPath = `/operationModes/${mode}/fanDirection/vertical/currentMode`;
	if (cc.fanControl?.[vPath]) {
		cc.fanControl[vPath].value = climate.swingVertical;
	}
	const hPath = `/operationModes/${mode}/fanDirection/horizontal/currentMode`;
	if (cc.fanControl?.[hPath]) {
		cc.fanControl[hPath].value = climate.swingHorizontal;
	}

	for (const dp of SPECIAL_MODES) {
		if (cc[dp]) {
			cc[dp].value = climate[dp];
		}
	}
	if (cc.isPowerfulModeActive) {
		cc.isPowerfulModeActive.value = climate.powerfulMode;
	}

	if (cc.sensoryData) {
		if (cc.sensoryData['/roomTemperature'] && climate.roomTemperature !== null) {
			cc.sensoryData['/roomTemperature'].value = climate.roomTemperature;
		}
		if (cc.sensoryData['/outdoorTemperature'] && climate.outdoorTemperature !== null) {
			cc.sensoryData['/outdoorTemperature'].value = climate.outdoorTemperature;
		}
		if (cc.sensoryData['/humidity'] && climate.roomHumidity !== null) {
			cc.sensoryData['/humidity'].value = climate.roomHumidity;
		}
	}

	const gw = managementPoints.gateway;
	if (gw) {
		// keep existing model; IP/MAC updated by caller if needed
	}
}
