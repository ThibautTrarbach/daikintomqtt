/**
 * Gateway factory: resolves the BRP069 model of a device and builds (and caches)
 * the matching static gateway, DynamicGateway or UnsupportedGateway instance.
 */

import {
	BRP069A4x,
	BRP069A61,
	BRP069A62,
	BRP069A78,
	BRP069B4x,
	BRP069C41,
	BRP069C4x,
	BRP069C8x,
	DynamicGateway,
	UnsupportedGateway,
	convertDaikinDevice,
	enrichDeviceSupport,
	resolveGatewayModel,
} from "./gateway";
import { makeDefineFile } from "./converter";
import type { DaikinCloudDevice } from "../daikin-cloud";
import type { Gateways, SupportStatus } from "../types";

const gatewayCache = new Map<string, {
	model: string;
	gateway: Gateways;
	supportStatus: SupportStatus;
	gatewayModelRaw?: string;
	gatewayModelResolved?: string | null;
}>();

function clearGatewayCache(): void {
	gatewayCache.clear();
}

function deleteGatewayCacheEntry(deviceId: string): void {
	gatewayCache.delete(deviceId);
}

/** Drop cached gateways of devices that are no longer known. */
function pruneGatewayCache(keepIds: Set<string>): void {
	for (const cachedId of gatewayCache.keys()) {
		if (!keepIds.has(cachedId)) {
			gatewayCache.delete(cachedId);
		}
	}
}

/**
 * Detects gateway model string from device data.
 */
function detectGatewayModel(devices: DaikinCloudDevice): string | undefined {
	try {
		const gatewayModelInfo = devices.getData('gateway', 'modelInfo', null);
		if (gatewayModelInfo !== null && gatewayModelInfo !== undefined) {
			return gatewayModelInfo.value as string;
		}
		const zeroModelInfo = devices.getData('0', 'modelInfo', null);
		if (zeroModelInfo !== null && zeroModelInfo !== undefined) {
			return zeroModelInfo.value as string;
		}
	} catch (error) {
		logger.warn(`[gatewayFactory.ts] => Error retrieving modelInfo: ${error instanceof Error ? error.message : String(error)}`);
	}
	return undefined;
}

function createStaticGatewayInstance(devices: DaikinCloudDevice, model: string): Gateways | undefined {
	switch (model) {
		case 'BRP069C4x':
			return new BRP069C4x(devices);
		case 'BRP069A62':
			return new BRP069A62(devices);
		case 'BRP069A78':
			return new BRP069A78(devices);
		case 'BRP069B4x':
			return new BRP069B4x(devices);
		case 'BRP069A4x':
			return new BRP069A4x(devices);
		case 'BRP069A61':
			return new BRP069A61(devices);
		case 'BRP069C41':
			return new BRP069C41(devices);
		case 'BRP069C8x':
			return new BRP069C8x(devices);
		default:
			return undefined;
	}
}

function instantiateGateway(devices: DaikinCloudDevice): { gateway: Gateways; supportStatus: SupportStatus; cacheKey: string; gatewayModelRaw?: string; gatewayModelResolved?: string | null } {
	const deviceId = devices.getId();
	const gatewayModelRaw = detectGatewayModel(devices);
	const gatewayModelResolved = gatewayModelRaw ? resolveGatewayModel(gatewayModelRaw) : null;

	if (gatewayModelResolved) {
		const staticGateway = createStaticGatewayInstance(devices, gatewayModelResolved);
		if (staticGateway) {
			return {
				gateway: staticGateway,
				supportStatus: 'full',
				cacheKey: gatewayModelResolved,
				gatewayModelRaw,
				gatewayModelResolved,
			};
		}
	}

	if (config.system?.dynamicFallback !== false) {
		const dynamicGateway = new DynamicGateway(devices);
		if (dynamicGateway.getCharacteristicDefs().length > 0) {
			logger.info(`[gatewayFactory.ts] => Using DynamicGateway for model: ${gatewayModelRaw ?? 'unknown'} (device ${deviceId})`);
			return {
				gateway: dynamicGateway,
				supportStatus: 'partial',
				cacheKey: 'DynamicGateway',
				gatewayModelRaw,
				gatewayModelResolved: null,
			};
		}
		logger.warn(`[gatewayFactory.ts] => DynamicGateway produced no characteristics for device ${deviceId}, using UnsupportedGateway`);
	}

	logger.warn(`[gatewayFactory.ts] => Unsupported model for device ${deviceId}: ${gatewayModelRaw ?? 'unknown'}`);
	return {
		gateway: new UnsupportedGateway(devices),
		supportStatus: 'unsupported',
		cacheKey: 'UnsupportedGateway',
		gatewayModelRaw,
		gatewayModelResolved: gatewayModelResolved,
	};
}

/**
 * Detects the gateway model for a given Daikin device and instantiates
 * the corresponding gateway class, or returns undefined if unsupported.
 */
function getModels(devices: DaikinCloudDevice): Gateways {
	try {
		if (!devices) {
			throw new Error('Device null or undefined in getModels');
		}

		const deviceId = devices.getId();
		const gatewayModelRaw = detectGatewayModel(devices);
		let cacheKey: string;

		if (!gatewayModelRaw) {
			if (config.system?.dynamicFallback === false) {
				logger.warn(`[gatewayFactory.ts] => No modelInfo found for device ${deviceId}`);
			}
			cacheKey = config.system?.dynamicFallback === false ? 'UnsupportedGateway' : 'DynamicGateway';
		} else {
			const resolved = resolveGatewayModel(gatewayModelRaw);
			cacheKey = resolved ?? (config.system?.dynamicFallback === false ? 'UnsupportedGateway' : 'DynamicGateway');
			logger.debug(`[gatewayFactory.ts] => Model detected: ${gatewayModelRaw} (resolved: ${resolved ?? 'dynamic'}) for device ${deviceId}`);
		}

		const cached = gatewayCache.get(deviceId);
		if (cached && cached.model === cacheKey) {
			convertDaikinDevice(devices, cached.gateway);
			const supportCommandsChanged = enrichDeviceSupport(devices, cached.gateway, {
				supportStatus: cached.supportStatus,
				gatewayModelRaw: cached.gatewayModelRaw,
				gatewayModelResolved: cached.gatewayModelResolved,
			});
			if (supportCommandsChanged && config.integration?.jeedom) {
				void makeDefineFile(cached.gateway, devices);
			}
			return cached.gateway;
		}

		const { gateway, supportStatus, cacheKey: instanceKey, gatewayModelResolved } = instantiateGateway(devices);
		const supportCommandsChanged = enrichDeviceSupport(devices, gateway, {
			supportStatus,
			gatewayModelRaw,
			gatewayModelResolved,
		});
		if (supportCommandsChanged && config.integration?.jeedom) {
			void makeDefineFile(gateway, devices);
		}

		gatewayCache.set(deviceId, {
			model: instanceKey,
			gateway,
			supportStatus,
			gatewayModelRaw,
			gatewayModelResolved,
		});
		return gateway;
	} catch (error) {
		logger.error(`[gatewayFactory.ts] => Critical error in getModels: ${error instanceof Error ? error.message : String(error)}`);
		if (error instanceof Error && error.stack) {
			logger.debug(`[gatewayFactory.ts] => Stack trace: ${error.stack}`);
		}
		if (devices) {
			const fallback = new UnsupportedGateway(devices);
			const supportCommandsChanged = enrichDeviceSupport(devices, fallback, { supportStatus: 'unsupported' });
			if (supportCommandsChanged && config.integration?.jeedom) {
				void makeDefineFile(fallback, devices);
			}
			return fallback;
		}
		throw error;
	}
}

export {
	clearGatewayCache,
	deleteGatewayCacheEntry,
	detectGatewayModel,
	getModels,
	pruneGatewayCache,
};
