/**
 * Builds and publishes the SystemBridge (daemon status for Jeedom / Home Assistant):
 * rate limits, authorization state, module list, API budget, WebSocket and polling info.
 */

import { SystemBridge } from "./gateway";
import { makeDefineFile } from "./converter";
import { publishToMQTT } from "./mqtt";
import type { DaikinCloudDevice } from "../daikin-cloud";
import { INSTANCE_ID } from "./instanceId";
import { getBudgetStatus, getSkippedRefreshCount, getDefaultDailyQuotaLimit, getConfiguredAuthMode } from "./requestBudget";
import { isShuttingDown } from "./shutdown";
import { getModels } from "./gatewayFactory";

/**
 * Creates and publishes the initial SystemBridge object with the current instance id
 * and the list of devices (if available).
 */
async function initializeSystemBridge(devices: DaikinCloudDevice[]) {
	const systemBridge = new SystemBridge();
	systemBridge.device.id = INSTANCE_ID;
	systemBridge.device.serialNumber = INSTANCE_ID;
	await updateSystemBridge(null, devices, undefined, systemBridge);
}

/**
 * Updates and publishes the SystemBridge object using:
 *  - latest rate limit information
 *  - current devices (from argument, cache or cloud)
 *  - authorization state (URL, request flag, timeout flag).
 */
async function updateSystemBridge(rateLimitStatus?: any, devices?: DaikinCloudDevice[] | null, authorizationInfo?: {authorizationUrl?: string, authorizationRequest?: boolean, authorizationTimeout?: boolean}, existingBridge?: SystemBridge) {
	const systemBridge = existingBridge || new SystemBridge();
	
	if (!existingBridge) {
		systemBridge.device.id = INSTANCE_ID;
		systemBridge.device.serialNumber = INSTANCE_ID;
	}
	
	// Update rate limit information
	if (rateLimitStatus) {
		systemBridge.rateLimitMinute = rateLimitStatus.limitMinute;
		systemBridge.rateRemainingMinute = rateLimitStatus.remainingMinute;
		systemBridge.rateLimitDay = rateLimitStatus.limitDay;
		systemBridge.rateRemainingDay = rateLimitStatus.remainingDay;
	} else {
		const [limitMinute, remainingMinute, limitDay, remainingDay] = await Promise.all([
			cache.get('rate/limitMinute'),
			cache.get('rate/remainingMinute'),
			cache.get('rate/limitDay'),
			cache.get('rate/remainingDay')
		]);
		if (limitMinute !== undefined) systemBridge.rateLimitMinute = Number(limitMinute);
		if (remainingMinute !== undefined) systemBridge.rateRemainingMinute = Number(remainingMinute);
		if (limitDay !== undefined) systemBridge.rateLimitDay = Number(limitDay);
		if (remainingDay !== undefined) systemBridge.rateRemainingDay = Number(remainingDay);
	}

	// Update authorization information
	if (authorizationInfo) {
		if (authorizationInfo.authorizationUrl !== undefined) {
			systemBridge.authorizationUrl = authorizationInfo.authorizationUrl;
			await cache.set('authorizationUrl', authorizationInfo.authorizationUrl);
		}
		if (authorizationInfo.authorizationRequest !== undefined) {
			systemBridge.authorizationRequest = authorizationInfo.authorizationRequest;
			await cache.set('authorizationRequest', authorizationInfo.authorizationRequest);
		}
		if (authorizationInfo.authorizationTimeout !== undefined) {
			systemBridge.authorizationTimeout = authorizationInfo.authorizationTimeout;
			await cache.set('authorizationTimeout', authorizationInfo.authorizationTimeout);
		}
	} else {
		const [authUrl, authRequest, authTimeout] = await Promise.all([
			cache.get('authorizationUrl'),
			cache.get('authorizationRequest'),
			cache.get('authorizationTimeout')
		]);
		if (authUrl !== undefined) systemBridge.authorizationUrl = String(authUrl);
		if (authRequest !== undefined) systemBridge.authorizationRequest = Boolean(authRequest);
		if (authTimeout !== undefined) systemBridge.authorizationTimeout = Boolean(authTimeout);
	}

	// Update module information
	// Only try to get devices if not provided and API is available, otherwise use empty array
	const authPending = authorizationInfo?.authorizationRequest === true
		|| authorizationInfo?.authorizationTimeout === true;
	const cachedAuthRequest = authPending ? true : Boolean(await cache.get('authorizationRequest'));
	const skipDeviceFetch = authPending || cachedAuthRequest;

	if (devices === null || devices === undefined) {
		if (skipDeviceFetch) {
			devices = [];
		} else {
		try {
			// Try to get from cache first without forcing API call
			const cachedDevices = await cache.get('devices') as DaikinCloudDevice[] | undefined;
			if (cachedDevices && Array.isArray(cachedDevices) && cachedDevices.length > 0) {
				devices = cachedDevices;
			} else {
				// If no cache and API client exists, try to get devices (but don't block)
				if (global.daikinClient) {
					try {
						// Lazy import: daikin.ts depends on this module
						const { getDevices } = await import("./daikin");
						devices = await getDevices(false, "system_bridge_auto_update"); // Use cache if available, don't force
					} catch (getDevicesError) {
						logger.debug(`[systemBridgePublisher.ts] => Could not retrieve devices for system bridge update: ${getDevicesError instanceof Error ? getDevicesError.message : String(getDevicesError)}`);
						devices = [];
					}
				} else {
					devices = [];
				}
			}
		} catch (error) {
			logger.debug(`[systemBridgePublisher.ts] => Error retrieving devices for system bridge: ${error instanceof Error ? error.message : String(error)}`);
			devices = [];
		}
		}
	}
	
	if (devices && devices.length) {
		try {
			const modulesInfo = devices.map(dev => {
				try {
					const modelInfo = dev.getData('gateway', 'modelInfo', null)?.value || dev.getData('0', 'modelInfo', null)?.value || 'Unknown';
					const gateway = getModels(dev);
					const deviceInfo = (gateway as { _device?: { supportStatus?: string; configCoverage?: string } })._device;
					return {
						id: dev.getId(),
						model: modelInfo,
						name: dev.getData('climateControl', 'name', null)?.value || dev.getId(),
						supportStatus: deviceInfo?.supportStatus ?? 'unknown',
						configCoverage: deviceInfo?.configCoverage ?? 'unknown',
					};
				} catch (devError) {
					logger.debug(`[systemBridgePublisher.ts] => Error getting device info: ${devError instanceof Error ? devError.message : String(devError)}`);
					return {
						id: dev.getId ? dev.getId() : 'unknown',
						model: 'Unknown',
						name: dev.getId ? dev.getId() : 'unknown'
					};
				}
			});
			
			systemBridge.modulesCount = modulesInfo.length;
			systemBridge.modulesList = JSON.stringify(modulesInfo);
		} catch (mapError) {
			logger.debug(`[systemBridgePublisher.ts] => Error mapping devices info: ${mapError instanceof Error ? mapError.message : String(mapError)}`);
			systemBridge.modulesCount = 0;
			systemBridge.modulesList = "[]";
		}
	} else {
		systemBridge.modulesCount = 0;
		systemBridge.modulesList = "[]";
	}

	// Legacy newConfig dumps removed — unsupported modules are reported via MQTT support metadata
	systemBridge.unsupportedModulesCount = 0;
	systemBridge.unsupportedModulesList = '[]';

	systemBridge.apiBudgetStatus = await getBudgetStatus();
	systemBridge.skippedRefreshCount = await getSkippedRefreshCount();
	systemBridge.authMode = getConfiguredAuthMode();
	systemBridge.dailyQuotaLimit = getDefaultDailyQuotaLimit();
	systemBridge.webSocketConnected = global.daikinClient?.isWebSocketConnected?.() ?? Boolean(await cache.get('ws/connected'));
	const { getNextPollingAt } = await import('./cron');
	systemBridge.nextPollingAt = getNextPollingAt();

	// Publish system module
	await publishSystemBridge(systemBridge);
}

async function publishSystemBridge(systemBridge: SystemBridge) {
	try {
		if (config.integration?.jeedom) {
			await makeDefineFile(systemBridge, null);
		}

		// Publish complete object like other devices (includes device)
		await publishToMQTT(INSTANCE_ID, JSON.stringify(systemBridge));
	} catch (error) {
		if (isShuttingDown()) {
			logger.debug(`[systemBridgePublisher.ts] => Skipping system bridge publish during shutdown`);
			return;
		}
		throw error;
	}
}

export {
	initializeSystemBridge,
	publishSystemBridge,
	updateSystemBridge,
};
