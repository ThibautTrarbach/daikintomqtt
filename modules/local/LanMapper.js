"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.docAdvToCloud = docAdvToCloud;
exports.supportedSpecialModes = supportedSpecialModes;
exports.cloudWriteToSpecialMode = cloudWriteToSpecialMode;
exports.docDemandToCloud = docDemandToCloud;
exports.cloudWriteToDemandControl = cloudWriteToDemandControl;
exports.applyDemandControlToManagementPoints = applyDemandControlToManagementPoints;
exports.buildElectricalConsumption = buildElectricalConsumption;
exports.applyElectricalToManagementPoints = applyElectricalToManagementPoints;
exports.docModeToCloud = docModeToCloud;
exports.cloudModeToDoc = cloudModeToDoc;
exports.docPowToCloud = docPowToCloud;
exports.cloudOnOffToDoc = cloudOnOffToDoc;
exports.docFanToCloud = docFanToCloud;
exports.cloudFanToDoc = cloudFanToDoc;
exports.docDirToCloud = docDirToCloud;
exports.cloudDirToDoc = cloudDirToDoc;
exports.mapLanToClimateState = mapLanToClimateState;
exports.applyCloudWriteToLanControl = applyCloudWriteToLanControl;
exports.buildLanDeviceDescription = buildLanDeviceDescription;
exports.applyClimateStateToManagementPoints = applyClimateStateToManagementPoints;
const DOC_MODE_TO_CLOUD = {
    '0': 'auto',
    '1': 'auto',
    '7': 'auto',
    '2': 'dry',
    '3': 'cooling',
    '4': 'heating',
    '6': 'fanOnly',
};
const CLOUD_MODE_TO_DOC = {
    auto: '1',
    dry: '2',
    cooling: '3',
    heating: '4',
    fanOnly: '6',
};
const ADV_CODES = { powerfulMode: '2', econoMode: '12', streamerMode: '13' };
const SPECIAL_MODES = Object.keys(ADV_CODES);
function docAdvToCloud(adv) {
    const active = new Set((adv ?? '').split('/'));
    return {
        powerfulMode: active.has(ADV_CODES.powerfulMode) ? 'on' : 'off',
        econoMode: active.has(ADV_CODES.econoMode) ? 'on' : 'off',
        streamerMode: active.has(ADV_CODES.streamerMode) ? 'on' : 'off',
    };
}
function supportedSpecialModes(caps = {}) {
    const mask = Number(caps.en_spmode);
    if (caps.en_spmode === undefined || caps.en_spmode === '' || !Number.isInteger(mask)) {
        return ['powerfulMode'];
    }
    return SPECIAL_MODES.filter((_, bit) => mask & (1 << bit));
}
function cloudWriteToSpecialMode(write) {
    if (write.managementPoint !== 'climateControl' || !SPECIAL_MODES.includes(write.dataPoint)) {
        return null;
    }
    const on = write.value === 'on' || write.value === true ? '1' : '0';
    if (write.dataPoint === 'streamerMode') {
        return { en_streamer: on };
    }
    return { spmode_kind: write.dataPoint === 'powerfulMode' ? '1' : '2', set_spmode: on };
}
const DEMAND_MODE_TO_CLOUD = { '0': 'fixed', '1': 'scheduled', '2': 'auto' };
function docDemandToCloud(raw) {
    return {
        currentMode: raw.en_demand === '1' ? DEMAND_MODE_TO_CLOUD[raw.mode] ?? 'fixed' : 'off',
        fixed: parseOptionalNumber(raw.max_pow),
    };
}
function toMaxPow(n) {
    return String(Math.min(100, Math.max(40, Math.round(n / 5) * 5)));
}
function cloudWriteToDemandControl(current, dataPointPath, value) {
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
function applyDemandControlToManagementPoints(managementPoints, raw) {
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
const round1 = (n) => Math.round(n * 10) / 10;
function tenthsKwh(list, expected) {
    const values = (list ?? '').split('/').map(Number);
    if (values.length < expected || !values.every(Number.isFinite)) {
        return null;
    }
    return values.slice(0, expected).map((v) => round1(v / 10));
}
function twoHourSlots(hourly) {
    return Array.from({ length: 12 }, (_, i) => round1(hourly[2 * i] + hourly[2 * i + 1]));
}
function weekToCloud(days, sDayw) {
    const today = (sDayw + 6) % 7;
    const w = new Array(14).fill(0);
    for (let k = 0; k <= today; k++) {
        w[7 + k] = days[today - k];
    }
    for (let k = 0; k < 7; k++) {
        w[k] = days[today + 7 - k];
    }
    return w;
}
function buildElectricalConsumption(raw, previous) {
    const series = (kind, prev) => {
        const out = { ...prev };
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
    const empty = (s) => !s.d && !s.w && !s.m;
    return empty(heating) && empty(cooling) ? null : { unit: 'kWh', heating, cooling };
}
function applyElectricalToManagementPoints(managementPoints, electrical) {
    const cc = managementPoints.climateControl;
    if (cc) {
        cc.consumptionData = { ...(cc.consumptionData ?? {}), '/electrical': electrical };
    }
}
function parseOptionalNumber(raw) {
    if (raw === undefined || raw === '' || raw === '-' || raw === '--' || raw === 'M') {
        return null;
    }
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
}
function docModeToCloud(mode) {
    if (!mode) {
        return 'auto';
    }
    return DOC_MODE_TO_CLOUD[mode] ?? 'auto';
}
function cloudModeToDoc(mode) {
    return CLOUD_MODE_TO_DOC[mode] ?? '1';
}
function docPowToCloud(pow) {
    return pow === '1' ? 'on' : 'off';
}
function cloudOnOffToDoc(value) {
    return value === 'on' ? '1' : '0';
}
function docFanToCloud(fRate) {
    if (fRate === 'A' || fRate === undefined || fRate === '') {
        return { mode: 'auto', fixed: null };
    }
    if (fRate === 'B') {
        return { mode: 'quiet', fixed: null };
    }
    const speed = Number(fRate);
    if (Number.isFinite(speed) && speed >= 3 && speed <= 7) {
        return { mode: 'fixed', fixed: speed - 2 };
    }
    return { mode: 'auto', fixed: null };
}
function cloudFanToDoc(mode, fixed) {
    if (mode === 'quiet') {
        return 'B';
    }
    if (mode === 'fixed' && fixed !== null && fixed >= 1 && fixed <= 5) {
        return String(fixed + 2);
    }
    return 'A';
}
function docDirToCloud(fDir) {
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
function cloudDirToDoc(vertical, horizontal) {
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
function mapLanToClimateState(control, sensor = {}) {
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
function extractOperationMode(dataPointPath) {
    const match = /\/operationModes\/([^/]+)\//.exec(dataPointPath ?? '');
    if (!match) {
        return null;
    }
    const mode = match[1];
    return mode in CLOUD_MODE_TO_DOC ? mode : null;
}
function isUsableMemory(raw) {
    return raw !== undefined && raw !== '' && raw !== '-';
}
function resolveModeSetpoints(current, docMode, next) {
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
    const stemp = isUsableMemory(memTemp) && memTemp !== '--' && memTemp !== 'M'
        ? memTemp
        : parseOptionalNumber(next.stemp) !== null
            ? next.stemp
            : DEFAULT_STEMP;
    const shum = isUsableMemory(memHum) && memHum !== '--'
        ? memHum
        : parseOptionalNumber(next.shum) !== null
            ? next.shum
            : '0';
    return { stemp, shum };
}
function rememberedFixedSpeed(current, docMode) {
    const remembered = docFanToCloud(current[`dfr${docMode}`]);
    return remembered.fixed ?? DEFAULT_FIXED_FAN_SPEED;
}
function applyCloudWriteToLanControl(current, write) {
    if (write.managementPoint !== 'climateControl') {
        return null;
    }
    const next = {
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
        const docMode = cloudModeToDoc(value);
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
            next.f_rate = cloudFanToDoc(value, fixed);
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
    return null;
}
function leaf(value, settable = false, extra = {}) {
    return { value, settable, ...extra };
}
function buildSensoryLeaves(climate) {
    const sensors = {};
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
function buildLanDeviceDescription(opts) {
    const mode = opts.climate.operationMode;
    const stemp = opts.climate.targetTemperature ?? 20;
    const fanMode = opts.climate.fanMode;
    const fanFixed = opts.climate.fanFixed ?? 3;
    const sFdir = Number(opts.caps?.s_fdir ?? '3');
    const swingMask = Number.isInteger(sFdir) && sFdir >= 0 && sFdir <= 3 ? sFdir : 3;
    const fanDirection = {};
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
    const fanOperationModes = {};
    const tempOperationModes = {};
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
                ...Object.fromEntries(supportedSpecialModes(opts.caps).map((dp) => [dp, leaf(opts.climate[dp], true)])),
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
function applyClimateStateToManagementPoints(managementPoints, climate) {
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
    }
}
//# sourceMappingURL=LanMapper.js.map