/**
 * Prefer LAN HTTP for read/write when a device is LAN-compatible and reachable.
 * Falls back to the original cloud updateData/setData on failure (hybrid only),
 * and only when the Onecta API budget allows it.
 */

import { DaikinCloudDevice } from '../../daikin-cloud';
import type { DeviceAccessMode, DeviceControlPath } from '../../types';
import { canRefresh } from '../requestBudget';
import { enqueueWriteForDevice } from '../writeQueue';
import {
	applyClimateStateToManagementPoints,
	applyCloudWriteToLanControl,
	buildLanDeviceDescription,
	mapLanToClimateState,
} from './LanMapper';
import type { LocalBinding, LocalDeviceRegistry } from './LocalDeviceRegistry';
import { LocalHttpClient, LocalHttpError, type LanKeyValue } from './LocalHttpClient';
import { isLanCompatibleModel } from './LanCompatibility';

const META_KEY = '__daikinLocalMeta';
const TRANSPORT_KEY = '__daikinLocalTransport';
const DEFAULT_PROBE_INTERVAL_MS = 5 * 60 * 1000;
const CLOUD_FALLBACK_REASON = 'lan_fallback';

export interface DeviceLocalMeta {
	accessMode: DeviceAccessMode;
	controlPath: DeviceControlPath;
	ip?: string;
	/** raw control snapshot from the last LAN read/write */
	lastControl?: LanKeyValue;
	localOnly: boolean;
}

type LanTransportClient = Pick<LocalHttpClient, 'getControlInfo' | 'getSensorInfo' | 'setControlInfo'>;

/** Per-device LAN transport state; originals are the true cloud methods (never a previous wrapper). */
interface LocalTransportState {
	client: LanTransportClient;
	binding: LocalBinding;
	probeIntervalMs: number;
	cloudUpdateData: () => Promise<boolean>;
	cloudSetData: (...args: any[]) => Promise<any>;
}

export function getDeviceLocalMeta(device: DaikinCloudDevice): DeviceLocalMeta | undefined {
	return (device as any)[META_KEY] as DeviceLocalMeta | undefined;
}

export function setDeviceLocalMeta(device: DaikinCloudDevice, meta: DeviceLocalMeta): void {
	(device as any)[META_KEY] = meta;
}

function getTransport(device: DaikinCloudDevice): LocalTransportState | undefined {
	return (device as any)[TRANSPORT_KEY] as LocalTransportState | undefined;
}

export function hasLocalTransport(device: DaikinCloudDevice): boolean {
	return getTransport(device) !== undefined;
}

function isLocalOnlyDevice(device: DaikinCloudDevice): boolean {
	return getDeviceLocalMeta(device)?.localOnly === true || device.getId().startsWith('local-');
}

/** Merge device lists by id (first occurrence wins). */
export function mergeDeviceLists(...lists: DaikinCloudDevice[][]): DaikinCloudDevice[] {
	const byId = new Map<string, DaikinCloudDevice>();
	for (const list of lists) {
		for (const device of list) {
			if (!byId.has(device.getId())) {
				byId.set(device.getId(), device);
			}
		}
	}
	return Array.from(byId.values());
}

function formatMacForId(mac: string): string {
	return mac.replace(/[^a-fA-F0-9]/g, '').toLowerCase();
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** Network/timeout failure (module unreachable), as opposed to a module-side rejection (ret≠OK). */
function isUnreachableError(err: unknown): boolean {
	return !(err instanceof LocalHttpError) || err.causeError !== undefined;
}

function recordProbe(state: LocalTransportState, ok: boolean): void {
	state.binding.lastProbeOk = ok;
	state.binding.lastProbeAt = Date.now();
}

/**
 * True when a LAN call should be attempted now: local-only devices always,
 * hybrid devices unless the last probe failed less than probeIntervalMs ago.
 */
export function shouldTryLan(device: DaikinCloudDevice): boolean {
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

/**
 * Probe IP, build a local-only DaikinCloudDevice (stub client), attach LAN transport.
 */
export async function createLocalOnlyDevice(
	ip: string,
	client: LocalHttpClient,
	cloudStub: { requestResource: (...args: any[]) => Promise<any> },
): Promise<{ device: DaikinCloudDevice; binding: LocalBinding }> {
	const basic = await client.getBasicInfo(ip);
	const control = await client.getControlInfo(ip);
	let sensor: LanKeyValue = {};
	try {
		sensor = await client.getSensorInfo(ip);
	} catch {
		// optional
	}

	const mac = formatMacForId(basic.mac ?? '');
	if (!mac) {
		throw new Error(`LAN device at ${ip} did not return a MAC address`);
	}
	const deviceId = `local-${mac}`;
	const modelInfo = basic.model ?? basic.ver ?? 'BRP069A42';
	const name = basic.name ? decodeUriComponentSafe(basic.name) : `Daikin ${ip}`;
	const climate = mapLanToClimateState(control, sensor);
	const desc = buildLanDeviceDescription({
		deviceId,
		name,
		modelInfo: isLanCompatibleModel(modelInfo) ? modelInfo : 'BRP069A42',
		macAddress: basic.mac,
		ipAddress: ip,
		firmwareVersion: basic.ver,
		climate,
	});

	const device = new DaikinCloudDevice(desc, cloudStub as any);
	setDeviceLocalMeta(device, {
		accessMode: 'local',
		controlPath: 'local',
		ip,
		lastControl: control,
		localOnly: true,
	});
	const binding: LocalBinding = {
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

function decodeUriComponentSafe(value: string): string {
	try {
		return decodeURIComponent(value.replace(/\+/g, ' '));
	} catch {
		return value;
	}
}

/**
 * Read state over LAN only (never falls back to the cloud).
 * Throws when the module is unreachable; marks hybrid devices degraded_cloud.
 */
export async function updateDeviceFromLan(device: DaikinCloudDevice): Promise<void> {
	const state = getTransport(device);
	const meta = getDeviceLocalMeta(device);
	if (!state || !meta?.ip) {
		throw new Error(`Device ${device.getId()} has no LAN transport`);
	}
	const ip = meta.ip;
	try {
		const control = await state.client.getControlInfo(ip);
		let sensor: LanKeyValue = {};
		try {
			sensor = await state.client.getSensorInfo(ip);
		} catch {
			// optional
		}
		const climate = mapLanToClimateState(control, sensor);
		applyClimateStateToManagementPoints(device.managementPoints, climate);
		meta.lastControl = control;
		meta.controlPath = 'local';
		recordProbe(state, true);
		(device as any).emit?.('updated');
	} catch (err) {
		recordProbe(state, false);
		meta.controlPath = meta.localOnly ? 'local' : 'degraded_cloud';
		throw err;
	}
}

/**
 * Refresh one device preferring LAN; for hybrid devices, fall back to a cloud GET
 * only when the API budget allows it for `reason`.
 */
export async function refreshDevicePreferLan(
	device: DaikinCloudDevice,
	reason: string = CLOUD_FALLBACK_REASON,
): Promise<boolean> {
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
		} catch (err) {
			logger.warn(`[localTransport.ts] => LAN update failed for ${device.getId()} @ ${meta?.ip}: ${errorMessage(err)}`);
		}
	}

	if (!(await canRefresh(reason))) {
		throw new Error(`LAN unavailable for ${device.getId()} and cloud refresh blocked by API budget (${reason})`);
	}
	if (meta) {
		meta.controlPath = meta.ip ? 'degraded_cloud' : 'cloud';
	}
	return state.cloudUpdateData();
}

/**
 * Attach local-preference overrides on updateData / setData for a cloud or local device.
 * Idempotent: re-attaching only refreshes the binding/meta, it never stacks wrappers.
 */
export function attachLocalTransport(
	device: DaikinCloudDevice,
	client: LanTransportClient,
	binding: LocalBinding,
	probeIntervalMs: number = DEFAULT_PROBE_INTERVAL_MS,
): void {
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

	const state: LocalTransportState = {
		client,
		binding,
		probeIntervalMs,
		cloudUpdateData: device.updateData.bind(device),
		cloudSetData: device.setData.bind(device),
	};
	(device as any)[TRANSPORT_KEY] = state;

	device.updateData = (): Promise<boolean> => refreshDevicePreferLan(device, CLOUD_FALLBACK_REASON);

	device.setData = async (
		managementPoint: any,
		dataPoint: any,
		dataPointPath: any,
		value: any,
		options: any = { ignoreWritableCheck: false, updateLocalData: false },
	): Promise<any> => {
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

		let outcome: 'written' | 'unmappable';
		try {
			// Serialized with other writes of this device; read-modify-write on fresh control info
			outcome = await enqueueWriteForDevice(device.getId(), async () => {
				const control = await state.client.getControlInfo(ip);
				const next = applyCloudWriteToLanControl(control, {
					managementPoint,
					dataPoint,
					dataPointPath: path,
					value: val,
				});
				if (!next) {
					current!.lastControl = control;
					return 'unmappable' as const;
				}
				await state.client.setControlInfo(ip, next);
				current!.lastControl = { ...control, ...next };
				current!.controlPath = 'local';
				recordProbe(state, true);
				return 'written' as const;
			});
		} catch (err) {
			logger.warn(`[localTransport.ts] => LAN setData failed for ${device.getId()} @ ${ip}: ${errorMessage(err)}`);
			if (isUnreachableError(err)) {
				recordProbe(state, false);
			}
			if (isLocalOnly) {
				throw err;
			}
			current!.controlPath = 'degraded_cloud';
			return cloudSet();
		}

		if (outcome === 'unmappable') {
			if (isLocalOnly) {
				throw new Error(
					`Datapoint ${managementPoint}/${dataPoint} is not supported over LAN for ${device.getId()}`,
				);
			}
			current!.controlPath = 'degraded_cloud';
			return cloudSet();
		}

		// Optimistic local cache update (same as updateLocalData)
		try {
			const def = path
				? device.managementPoints[managementPoint][dataPoint][path]
				: device.managementPoints[managementPoint][dataPoint];
			if (def && typeof def === 'object' && 'value' in def) {
				def.value = val;
			}
		} catch {
			// ignore cache patch errors
		}
		return true;
	};
}

/**
 * After cloud devices are loaded, resolve LAN IPs and attach transport when compatible.
 * Local-only devices are skipped; already-attached devices are not re-probed
 * (the LAN poller keeps them fresh).
 */
export async function attachLocalToCloudDevices(
	devices: DaikinCloudDevice[],
	registry: LocalDeviceRegistry,
): Promise<void> {
	if (!registry.enabled) {
		return;
	}

	for (const device of devices) {
		if (isLocalOnlyDevice(device)) {
			continue;
		}
		const id = device.getId();
		const model =
			device.getData('gateway', 'modelInfo', undefined)?.value ??
			device.getData('0', 'modelInfo', undefined)?.value;
		const cloudIp =
			device.getData('gateway', 'ipAddress', undefined)?.value ??
			device.getData('0', 'ipAddress', undefined)?.value;

		const hasOverride = registry.hasOverride(id);
		const modelOk = isLanCompatibleModel(model);
		// Auto LAN only for whitelisted models; overrides always try LAN
		if (!hasOverride && !modelOk) {
			setDeviceLocalMeta(device, {
				accessMode: 'cloud',
				controlPath: 'cloud',
				localOnly: false,
			});
			continue;
		}

		const ip = hasOverride
			? registry.getHybridBinding(id)!.ip
			: registry.resolveHybridIp(id, model, cloudIp != null ? String(cloudIp) : null);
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
		const meta = getDeviceLocalMeta(device)!;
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
		} catch (err) {
			registry.markProbe(id, false);
			meta.controlPath = 'degraded_cloud';
			logger.warn(`[localTransport.ts] => Hybrid LAN probe failed for ${id} @ ${ip}: ${errorMessage(err)} — using cloud`);
		}
	}
}

/**
 * Create devices for configured local-only IPs that are due for an attempt.
 * Unreachable IPs stay pending and are retried after probeIntervalMs.
 */
export async function loadLocalOnlyDevices(registry: LocalDeviceRegistry): Promise<DaikinCloudDevice[]> {
	if (!registry.enabled) {
		return [];
	}

	const stub = {
		requestResource: async () => {
			throw new Error('Cloud API is not available for local-only devices');
		},
	};

	const result: DaikinCloudDevice[] = [];
	for (const ip of registry.getDuePendingLocalIps()) {
		try {
			const { device, binding } = await createLocalOnlyDevice(ip, registry.client, stub);
			registry.registerLocalOnly(binding);
			registry.addLocalOnlyDevice(device);
			result.push(device);
			logger.info(`[localTransport.ts] => Local-only device ${device.getId()} @ ${ip}`);
		} catch (err) {
			registry.markPendingAttemptFailed(ip);
			logger.error(
				`[localTransport.ts] => Failed to add local device @ ${ip}: ${errorMessage(err)} — retrying in ${Math.round(registry.probeIntervalMs / 60000)} min`,
			);
		}
	}
	return result;
}
