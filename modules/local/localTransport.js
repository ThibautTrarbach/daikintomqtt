"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getDeviceLocalMeta = getDeviceLocalMeta;
exports.setDeviceLocalMeta = setDeviceLocalMeta;
exports.hasLocalTransport = hasLocalTransport;
exports.mergeDeviceLists = mergeDeviceLists;
exports.shouldTryLan = shouldTryLan;
exports.createLocalOnlyDevice = createLocalOnlyDevice;
exports.updateDeviceFromLan = updateDeviceFromLan;
exports.refreshDevicePreferLan = refreshDevicePreferLan;
exports.attachLocalTransport = attachLocalTransport;
exports.attachLocalToCloudDevices = attachLocalToCloudDevices;
exports.runLanDiscoveryIfDue = runLanDiscoveryIfDue;
exports.loadLocalOnlyDevices = loadLocalOnlyDevices;
const daikin_cloud_1 = require("../../daikin-cloud");
const requestBudget_1 = require("../requestBudget");
const writeQueue_1 = require("../writeQueue");
const LanMapper_1 = require("./LanMapper");
const LocalHttpClient_1 = require("./LocalHttpClient");
const LanCompatibility_1 = require("./LanCompatibility");
const discovery_1 = require("./discovery");
const META_KEY = '__daikinLocalMeta';
const TRANSPORT_KEY = '__daikinLocalTransport';
const DEFAULT_PROBE_INTERVAL_MS = 5 * 60 * 1000;
const CLOUD_FALLBACK_REASON = 'lan_fallback';
const ENERGY_REFRESH_MS = 10 * 60 * 1000;
const LOCAL_ONLY_GATEWAY_MODEL = 'BRP069B4x';
function getDeviceLocalMeta(device) {
    return device[META_KEY];
}
function setDeviceLocalMeta(device, meta) {
    device[META_KEY] = meta;
}
function getTransport(device) {
    return device[TRANSPORT_KEY];
}
function hasLocalTransport(device) {
    return getTransport(device) !== undefined;
}
function isLocalOnlyDevice(device) {
    return getDeviceLocalMeta(device)?.localOnly === true || device.getId().startsWith('local-');
}
function mergeDeviceLists(...lists) {
    const byId = new Map();
    for (const list of lists) {
        for (const device of list) {
            if (!byId.has(device.getId())) {
                byId.set(device.getId(), device);
            }
        }
    }
    return Array.from(byId.values());
}
function formatMacForId(mac) {
    return mac.replace(/[^a-fA-F0-9]/g, '').toLowerCase();
}
function errorMessage(err) {
    return err instanceof Error ? err.message : String(err);
}
function isUnreachableError(err) {
    return !(err instanceof LocalHttpClient_1.LocalHttpError) || err.causeError !== undefined;
}
async function optional(read) {
    try {
        return await read();
    }
    catch {
        return undefined;
    }
}
async function readEnergy(client, ip, flags) {
    const read = async () => ({
        day: await optional(() => client.getDayPowerEx(ip)),
        week: await optional(() => client.getWeekPowerEx(ip)),
        year: await optional(() => client.getYearPowerEx(ip)),
    });
    const raw = await read();
    if (raw.day || raw.week || raw.year || flags.clockChecked) {
        return raw;
    }
    flags.clockChecked = true;
    if (await optional(() => client.syncClockIfUnset(ip))) {
        logger.info(`[localTransport.ts] => Module clock was not set @ ${ip}: set from host (needed for energy counters)`);
        return read();
    }
    return raw;
}
function recordProbe(state, ok) {
    state.binding.lastProbeOk = ok;
    state.binding.lastProbeAt = Date.now();
}
function shouldTryLan(device) {
    const state = getTransport(device);
    const meta = getDeviceLocalMeta(device);
    if (!state || !meta?.ip) {
        return false;
    }
    if (meta.localOnly || state.binding.lastProbeOk !== false) {
        return true;
    }
    return Date.now() - (state.binding.lastProbeAt ?? 0) >= state.probeIntervalMs;
}
async function createLocalOnlyDevice(ip, client, cloudStub) {
    const basic = await client.getBasicInfo(ip);
    const control = await client.getControlInfo(ip);
    let sensor = {};
    try {
        sensor = await client.getSensorInfo(ip);
    }
    catch {
    }
    const caps = (await optional(() => client.getModelInfo(ip))) ?? {};
    const demand = caps.dmnd === '1' ? await optional(() => client.getDemandControl(ip)) : undefined;
    const energyFlags = {};
    const electrical = caps.elec === '0' ? null : (0, LanMapper_1.buildElectricalConsumption)(await readEnergy(client, ip, energyFlags));
    const mac = formatMacForId(basic.mac ?? '');
    if (!mac) {
        throw new Error(`LAN device at ${ip} did not return a MAC address`);
    }
    const deviceId = `local-${mac}`;
    const name = basic.name ? decodeUriComponentSafe(basic.name) : `Daikin ${ip}`;
    const climate = (0, LanMapper_1.mapLanToClimateState)(control, sensor);
    const desc = (0, LanMapper_1.buildLanDeviceDescription)({
        deviceId,
        name,
        modelInfo: LOCAL_ONLY_GATEWAY_MODEL,
        macAddress: basic.mac,
        ipAddress: ip,
        firmwareVersion: basic.ver,
        climate,
        caps,
        demand,
        electrical,
    });
    const device = new daikin_cloud_1.DaikinCloudDevice(desc, cloudStub);
    setDeviceLocalMeta(device, {
        accessMode: 'local',
        controlPath: 'local',
        ip,
        lastControl: control,
        localOnly: true,
        caps,
        energyRefreshedAt: Date.now(),
        clockChecked: energyFlags.clockChecked,
    });
    const binding = {
        ip,
        deviceId,
        accessMode: 'local',
        controlPath: 'local',
        lastProbeOk: true,
        lastProbeAt: Date.now(),
    };
    attachLocalTransport(device, client, binding);
    return { device, binding };
}
function decodeUriComponentSafe(value) {
    try {
        return decodeURIComponent(value.replace(/\+/g, ' '));
    }
    catch {
        return value;
    }
}
async function updateDeviceFromLan(device) {
    const state = getTransport(device);
    const meta = getDeviceLocalMeta(device);
    if (!state || !meta?.ip) {
        throw new Error(`Device ${device.getId()} has no LAN transport`);
    }
    const ip = meta.ip;
    try {
        const control = await state.client.getControlInfo(ip);
        let sensor = {};
        try {
            sensor = await state.client.getSensorInfo(ip);
        }
        catch {
        }
        const climate = (0, LanMapper_1.mapLanToClimateState)(control, sensor);
        (0, LanMapper_1.applyClimateStateToManagementPoints)(device.managementPoints, climate);
        await refreshOptionalLanData(device, state.client, ip, meta);
        meta.lastControl = control;
        meta.controlPath = 'local';
        recordProbe(state, true);
        device.emit?.('updated');
    }
    catch (err) {
        recordProbe(state, false);
        meta.controlPath = meta.localOnly ? 'local' : 'degraded_cloud';
        throw err;
    }
}
async function refreshOptionalLanData(device, client, ip, meta) {
    if (meta.caps === undefined) {
        meta.caps = (await optional(() => client.getModelInfo(ip))) ?? {};
    }
    if (meta.caps.dmnd === '1') {
        const demand = await optional(() => client.getDemandControl(ip));
        if (demand) {
            (0, LanMapper_1.applyDemandControlToManagementPoints)(device.managementPoints, demand);
        }
    }
    if (meta.caps.elec !== '0' && Date.now() - (meta.energyRefreshedAt ?? 0) >= ENERGY_REFRESH_MS) {
        meta.energyRefreshedAt = Date.now();
        const previous = device.managementPoints.climateControl?.consumptionData?.['/electrical'];
        const electrical = (0, LanMapper_1.buildElectricalConsumption)(await readEnergy(client, ip, meta), previous);
        if (electrical) {
            (0, LanMapper_1.applyElectricalToManagementPoints)(device.managementPoints, electrical);
        }
    }
}
async function refreshDevicePreferLan(device, reason = CLOUD_FALLBACK_REASON) {
    const state = getTransport(device);
    if (!state) {
        return device.updateData();
    }
    const meta = getDeviceLocalMeta(device);
    if (meta?.localOnly) {
        await updateDeviceFromLan(device);
        return true;
    }
    if (shouldTryLan(device)) {
        try {
            await updateDeviceFromLan(device);
            return true;
        }
        catch (err) {
            logger.warn(`[localTransport.ts] => LAN update failed for ${device.getId()} @ ${meta?.ip}: ${errorMessage(err)}`);
        }
    }
    if (!(await (0, requestBudget_1.canRefresh)(reason))) {
        throw new Error(`LAN unavailable for ${device.getId()} and cloud refresh blocked by API budget (${reason})`);
    }
    if (meta) {
        meta.controlPath = meta.ip ? 'degraded_cloud' : 'cloud';
    }
    return state.cloudUpdateData();
}
function attachLocalTransport(device, client, binding, probeIntervalMs = DEFAULT_PROBE_INTERVAL_MS) {
    const localOnly = binding.accessMode === 'local' || device.getId().startsWith('local-');
    const meta = getDeviceLocalMeta(device) ?? {
        accessMode: binding.accessMode,
        controlPath: binding.controlPath,
        ip: binding.ip,
        localOnly,
    };
    meta.ip = binding.ip;
    meta.accessMode = binding.accessMode;
    meta.localOnly = localOnly;
    setDeviceLocalMeta(device, meta);
    const existing = getTransport(device);
    if (existing) {
        existing.client = client;
        existing.binding = binding;
        existing.probeIntervalMs = probeIntervalMs;
        return;
    }
    const state = {
        client,
        binding,
        probeIntervalMs,
        cloudUpdateData: device.updateData.bind(device),
        cloudSetData: device.setData.bind(device),
    };
    device[TRANSPORT_KEY] = state;
    device.updateData = () => refreshDevicePreferLan(device, CLOUD_FALLBACK_REASON);
    device.setData = async (managementPoint, dataPoint, dataPointPath, value, options = { ignoreWritableCheck: false, updateLocalData: false }) => {
        let path = dataPointPath;
        let val = value;
        let opts = options;
        if (typeof options === 'boolean') {
            opts = { ignoreWritableCheck: options, updateLocalData: false };
        }
        if (val === undefined) {
            val = path;
            path = undefined;
        }
        const current = getDeviceLocalMeta(device);
        const ip = current?.ip;
        const isLocalOnly = current?.localOnly === true;
        const cloudSet = () => state.cloudSetData(managementPoint, dataPoint, path, val, opts);
        if (!ip || !shouldTryLan(device)) {
            if (isLocalOnly) {
                throw new Error(`Local-only device ${device.getId()} has no reachable IP`);
            }
            return cloudSet();
        }
        let outcome;
        try {
            outcome = await (0, writeQueue_1.enqueueWriteForDevice)(device.getId(), async () => {
                const special = (0, LanMapper_1.cloudWriteToSpecialMode)({ managementPoint, dataPoint, value: val });
                if (special) {
                    const res = await state.client.setSpecialMode(ip, special);
                    if (res.adv !== undefined && current.lastControl) {
                        current.lastControl = { ...current.lastControl, adv: res.adv };
                    }
                    current.controlPath = 'local';
                    recordProbe(state, true);
                    return 'written';
                }
                if (managementPoint === 'climateControl' && dataPoint === 'demandControl') {
                    const demand = (0, LanMapper_1.cloudWriteToDemandControl)(await state.client.getDemandControl(ip), path, val);
                    if (!demand) {
                        return 'unmappable';
                    }
                    await state.client.setDemandControl(ip, demand);
                    current.controlPath = 'local';
                    recordProbe(state, true);
                    return 'written';
                }
                const control = await state.client.getControlInfo(ip);
                const next = (0, LanMapper_1.applyCloudWriteToLanControl)(control, {
                    managementPoint,
                    dataPoint,
                    dataPointPath: path,
                    value: val,
                });
                if (!next) {
                    current.lastControl = control;
                    return 'unmappable';
                }
                await state.client.setControlInfo(ip, next);
                current.lastControl = { ...control, ...next };
                current.controlPath = 'local';
                recordProbe(state, true);
                return 'written';
            });
        }
        catch (err) {
            logger.warn(`[localTransport.ts] => LAN setData failed for ${device.getId()} @ ${ip}: ${errorMessage(err)}`);
            if (isUnreachableError(err)) {
                recordProbe(state, false);
            }
            if (isLocalOnly) {
                throw err;
            }
            current.controlPath = 'degraded_cloud';
            return cloudSet();
        }
        if (outcome === 'unmappable') {
            if (isLocalOnly) {
                throw new Error(`Datapoint ${managementPoint}/${dataPoint} is not supported over LAN for ${device.getId()}`);
            }
            current.controlPath = 'degraded_cloud';
            return cloudSet();
        }
        try {
            const def = path
                ? device.managementPoints[managementPoint][dataPoint][path]
                : device.managementPoints[managementPoint][dataPoint];
            if (def && typeof def === 'object' && 'value' in def) {
                def.value = val;
            }
        }
        catch {
        }
        return true;
    };
}
async function attachLocalToCloudDevices(devices, registry) {
    if (!registry.enabled) {
        return;
    }
    for (const device of devices) {
        if (isLocalOnlyDevice(device)) {
            continue;
        }
        const id = device.getId();
        const model = device.getData('gateway', 'modelInfo', undefined)?.value ??
            device.getData('0', 'modelInfo', undefined)?.value;
        const cloudIp = device.getData('gateway', 'ipAddress', undefined)?.value ??
            device.getData('0', 'ipAddress', undefined)?.value;
        const gatewayMac = device.getData('gateway', 'macAddress', undefined)?.value ??
            device.getData('0', 'macAddress', undefined)?.value;
        const discoveredIp = registry.getDiscoveredIp(gatewayMac != null ? formatMacForId(String(gatewayMac)) : null);
        const hasOverride = registry.hasOverride(id);
        const modelOk = (0, LanCompatibility_1.isLanCompatibleModel)(model);
        if (!hasOverride && !modelOk) {
            setDeviceLocalMeta(device, {
                accessMode: 'cloud',
                controlPath: 'cloud',
                localOnly: false,
            });
            continue;
        }
        const ip = hasOverride
            ? registry.getHybridBinding(id).ip
            : discoveredIp ?? registry.resolveHybridIp(id, model, cloudIp != null ? String(cloudIp) : null);
        if (!ip) {
            setDeviceLocalMeta(device, {
                accessMode: 'cloud',
                controlPath: 'cloud',
                localOnly: false,
            });
            continue;
        }
        const binding = registry.ensureHybridBinding(id, ip, model != null ? String(model) : undefined);
        if (hasOverride) {
            binding.fromOverride = true;
        }
        const alreadyAttached = hasLocalTransport(device);
        attachLocalTransport(device, registry.client, binding, registry.probeIntervalMs);
        const meta = getDeviceLocalMeta(device);
        meta.accessMode = 'hybrid';
        if (alreadyAttached) {
            continue;
        }
        try {
            await registry.client.getBasicInfo(ip);
            await updateDeviceFromLan(device);
            registry.markProbe(id, true);
            meta.controlPath = 'local';
            logger.info(`[localTransport.ts] => Hybrid LAN OK for ${id} @ ${ip}`);
        }
        catch (err) {
            registry.markProbe(id, false);
            meta.controlPath = 'degraded_cloud';
            logger.warn(`[localTransport.ts] => Hybrid LAN probe failed for ${id} @ ${ip}: ${errorMessage(err)} — using cloud`);
        }
    }
}
async function runLanDiscoveryIfDue(registry, addUnknownModules, discover = () => (0, discovery_1.discoverLanModules)()) {
    if (!registry.takeDiscoveryTurn()) {
        return;
    }
    const found = await discover();
    logger.info(`[localTransport.ts] => LAN discovery: ${found.length} module(s) found`);
    for (const module of found) {
        const mac = formatMacForId(module.mac);
        if (!mac) {
            continue;
        }
        registry.setDiscoveredIp(mac, module.ip);
        const deviceId = `local-${mac}`;
        const device = registry.getLocalOnlyDeviceObjects().find((d) => d.getId() === deviceId);
        if (device) {
            const binding = registry.getBinding(deviceId);
            const meta = getDeviceLocalMeta(device);
            if (binding && binding.ip !== module.ip) {
                logger.info(`[localTransport.ts] => ${deviceId} moved ${binding.ip} → ${module.ip} (discovery)`);
                binding.ip = module.ip;
                if (meta) {
                    meta.ip = module.ip;
                }
            }
        }
        else if (addUnknownModules) {
            registry.addPendingLocalIp(module.ip);
        }
    }
}
async function loadLocalOnlyDevices(registry) {
    if (!registry.enabled) {
        return [];
    }
    const stub = {
        requestResource: async () => {
            throw new Error('Cloud API is not available for local-only devices');
        },
    };
    const result = [];
    for (const ip of registry.getDuePendingLocalIps()) {
        try {
            const { device, binding } = await createLocalOnlyDevice(ip, registry.client, stub);
            registry.registerLocalOnly(binding);
            registry.addLocalOnlyDevice(device);
            result.push(device);
            logger.info(`[localTransport.ts] => Local-only device ${device.getId()} @ ${ip}`);
        }
        catch (err) {
            registry.markPendingAttemptFailed(ip);
            logger.error(`[localTransport.ts] => Failed to add local device @ ${ip}: ${errorMessage(err)} — retrying in ${Math.round(registry.probeIntervalMs / 60000)} min`);
        }
    }
    return result;
}
//# sourceMappingURL=localTransport.js.map