import { resolve } from 'node:path';
import { applyGatewayEvents } from "./gateway";
import {makeDefineFile} from "./converter";
import {publishToMQTT} from "./mqtt";
import {DaikinCloudController, DaikinCloudDevice} from "../daikin-cloud";
import fs from "fs";
import {INSTANCE_ID} from "./instanceId";
import {canRefresh} from "./requestBudget";
import { AUTH_MODE_MOBILE_APP } from "../daikin-cloud/constants";
import { getTokenFilePath } from "./tokenPaths";
import { DEVICE_CACHE_TTL_MS } from "./constants";
import { setMqttRepublishHandler } from "./mqtt";
import { isShuttingDown, requestShutdown } from "./shutdown";
import { clearGatewayCache, deleteGatewayCacheEntry, getModels, pruneGatewayCache } from "./gatewayFactory";
import { initializeSystemBridge, updateSystemBridge } from "./systemBridgePublisher";
import {
	failAuthStartup,
	handleAuthorizationTimeoutShutdown,
	handleInvalidGrantShutdown,
	isAuthFailure,
} from "./authFailure";
import {
	attachLocalToCloudDevices,
	getDeviceLocalMeta,
	getLocalDeviceRegistry,
	initLocalDeviceRegistry,
	isLocalOnlyAuthMode,
	loadLocalOnlyDevices,
	mergeDeviceLists,
	refreshDevicePreferLan,
	resolveLocalConfig,
	shouldTryLan,
	updateDeviceFromLan,
	type LocalDeviceRegistry,
} from "./local";

/** Set once per-device /set topics and the MQTT message handler are in place. */
let deviceTopicsReady = false;

/** Local-only devices live in the registry for the daemon lifetime (no cache TTL). */
function getLocalOnlyDevices(): DaikinCloudDevice[] {
	return getLocalDeviceRegistry()?.getLocalOnlyDeviceObjects() ?? [];
}

/** Cached cloud/merged list + local-only devices, deduplicated by id. */
function withLocalOnlyDevices(devices: DaikinCloudDevice[] | undefined | null): DaikinCloudDevice[] {
	return mergeDeviceLists(devices ?? [], getLocalOnlyDevices());
}

/**
 * Create configured local-only devices that are due for a (re)try.
 * Devices found after startup are subscribed and get their integration config generated.
 */
async function loadPendingLocalOnlyDevices(registry: LocalDeviceRegistry): Promise<DaikinCloudDevice[]> {
	if (registry.getDuePendingLocalIps().length === 0) {
		return [];
	}
	const newly = await loadLocalOnlyDevices(registry);
	if (newly.length > 0 && deviceTopicsReady) {
		subscribeDeviceSetTopics(newly);
		await generateConfig(newly);
	}
	return newly;
}

interface PendingCommand {
	payload: Record<string, unknown>;
	timer: NodeJS.Timeout;
}

const pendingCommands = new Map<string, PendingCommand>();

function clearPendingCommands(): void {
	for (const pending of pendingCommands.values()) {
		if (pending.timer) {
			clearTimeout(pending.timer);
		}
	}
	pendingCommands.clear();
}

function getCommandCoalesceMs(): number {
	return config.system?.commandCoalesceMs ?? 400;
}

function maskTokenSetForLog(set: unknown): string {
	if (!set || typeof set !== 'object') {
		return String(set);
	}
	const masked = { ...(set as Record<string, unknown>) };
	for (const key of ['access_token', 'refresh_token', 'id_token']) {
		if (typeof masked[key] === 'string') {
			masked[key] = '[REDACTED]';
		}
	}
	return JSON.stringify(masked);
}

async function queueDeviceCommand(device: DaikinCloudDevice, eventData: Record<string, unknown>): Promise<void> {
	const deviceId = device.getId();
	const existing = pendingCommands.get(deviceId);
	const merged = existing ? { ...existing.payload, ...eventData } : { ...eventData };

	if (existing?.timer) {
		clearTimeout(existing.timer);
	}

	const timer = setTimeout(async () => {
		pendingCommands.delete(deviceId);
		const gateway = getModels(device);
		try {
			await applyGatewayEvents(device, gateway, merged);
			logger.debug(`[daikin.ts] => Coalesced command processed for device: ${deviceId}`);
		} catch (eventError) {
			logger.error(`[daikin.ts] => Error processing coalesced event for device ${deviceId}: ${eventError instanceof Error ? eventError.message : String(eventError)}`);
		}
	}, getCommandCoalesceMs());

	pendingCommands.set(deviceId, { payload: merged, timer });
	logger.debug(`[daikin.ts] => Command queued for device ${deviceId} (${getCommandCoalesceMs()}ms coalesce)`);
}

/**
 * Initializes the Daikin Cloud client (OIDC) and registers core event handlers
 * for authorization, rate limiting, token updates and errors.
 */
async function loadDaikinAPI() {
	const authMode = config.daikin.authMode ?? 'developer_portal';

	if (isLocalOnlyAuthMode(authMode)) {
		logger.info('[daikin.ts] => Local-only mode: Onecta cloud client disabled');
		global.daikinClient = null as unknown as DaikinCloudController;
		return;
	}

	if (authMode === AUTH_MODE_MOBILE_APP) {
		if (!config.daikin.email || !config.daikin.password) {
			logger.error('[daikin.ts] => Please set daikin.email and daikin.password for mobile_app auth mode');
			await requestShutdown(0, 'missing mobile_app credentials');
			return;
		}
	} else if (!config.daikin.clientID || !config.daikin.clientSecret) {
		logger.error('[daikin.ts] => Please set the clientID and clientSecret in the settings files');
		await requestShutdown(0, 'missing developer_portal credentials');
		return;
	}

	/** Start Daikin Client **/
	const daikinClient = new DaikinCloudController({
		authMode: authMode as 'developer_portal' | 'mobile_app',
		oidcClientId: config.daikin.clientID,
		oidcClientSecret: config.daikin.clientSecret,
		oidcCallbackServerBindAddr: '0.0.0.0',
		oidcCallbackServerPort: config.daikin.clientPort ?? 8765,
		oidcCallbackServerExternalAddress: config.daikin.clientURL,
		oidcTokenSetFilePath: resolve(datadir, 'daikin-controller-cloud-tokenset'),
		mobileEmail: config.daikin.email ?? undefined,
		mobilePassword: config.daikin.password ?? undefined,
		mobileTokenFilePath: resolve(datadir, 'daikin-mobile-tokenset'),
		enableWebSocket: config.daikin.enableWebSocket ?? true,
		httpTransport: config.daikin.httpTransport,
		oidcAuthorizationTimeoutS: config.daikin.authorizationTimeoutSeconds ?? 600,
		useMock: config.daikin.useMock ?? false,
		mockId: config.daikin.mockId ?? undefined,
	});

	(daikinClient as unknown as { on(event: 'log', listener: (message: string) => void): void }).on('log', (message: string) => {
		logger.info(`[daikin.ts] => ${message}`);
	});

	daikinClient.on('authorization_request', async (url) => {
		logger.info(`[daikin.ts] =>
			Please make sure that ${url} is set as "Redirect URL" in your Daikin Developer Portal account for the used Client!
			 
			Then please open the URL ${url} in your browser and accept the security warning for the self signed certificate (if you open this for the first time).
			 
			Afterwards you are redirected to Daikin to approve the access and then redirected back.`);

		// Update system module with authorization information
		logger.debug(`[daikin.ts] => Updating system bridge with authorization URL: ${url}`);
		try {
			await updateSystemBridge(null, [], {
				authorizationUrl: url,
				authorizationRequest: true,
				authorizationTimeout: false
			});
			logger.debug(`[daikin.ts] => System bridge updated with authorization URL`);
		} catch (error) {
			logger.error(`[daikin.ts] => Error updating system bridge with authorization URL: ${error instanceof Error ? error.message : String(error)}`);
		}
	});

	daikinClient.on('rate_limit_status', async (rateLimitStatus) => {
		logger.debug(`[daikin.ts] => EVENT - Daikin Rate Limit Status - START`)
		// Merge partial header updates (common when WebSocket is active: some HTTP responses omit minute headers)
		if (rateLimitStatus.limitMinute !== undefined) {
			await cache.set('rate/limitMinute', rateLimitStatus.limitMinute);
		}
		if (rateLimitStatus.remainingMinute !== undefined) {
			await cache.set('rate/remainingMinute', rateLimitStatus.remainingMinute);
		}
		if (rateLimitStatus.limitDay !== undefined) {
			await cache.set('rate/limitDay', rateLimitStatus.limitDay);
		}
		if (rateLimitStatus.remainingDay !== undefined) {
			await cache.set('rate/remainingDay', rateLimitStatus.remainingDay);
		}

		// Update the rate limiter
		const {rateLimiter} = await import("./rateLimiter");
		rateLimiter.updateRateLimit(rateLimitStatus);
		
		// Update system module with rate limit and authorization information
		await updateSystemBridge(rateLimitStatus, null, {
			authorizationRequest: false,
			authorizationTimeout: false
		})
		logger.debug(`[daikin.ts] => EVENT - Daikin Rate Limit Status - FINISH`)
	});

	daikinClient.on('token_update', async (set) => {
		logger.debug(`[daikin.ts] => EVENT - Token Update - Attempting to save a new token`)
		logger.debug(`[daikin.ts] => EVENT - Token Update - DATA: ${maskTokenSetForLog(set)}`)
	});

	daikinClient.on('websocket_connected', async () => {
		logger.info('[daikin.ts] => WebSocket connected - receiving real-time updates');
		await cache.set('ws/connected', true);
		if (!isShuttingDown()) {
			await updateSystemBridge();
		}
	});

	daikinClient.on('websocket_disconnected', async (info) => {
		logger.info(`[daikin.ts] => WebSocket disconnected${info?.reconnecting ? ' (reconnecting)' : ''}`);
		await cache.set('ws/connected', false);
		if (!isShuttingDown()) {
			await updateSystemBridge();
		}
	});

	daikinClient.on('websocket_device_update', async (update) => {
		try {
			const { handleWebSocketDeviceUpdate } = await import('./wsUpdateMapper');
			await handleWebSocketDeviceUpdate(update);
		} catch (error) {
			logger.error(`[daikin.ts] => WebSocket update handler error: ${error instanceof Error ? error.message : String(error)}`);
		}
	});

	daikinClient.on('error', async (error) => {
		logger.error(`[daikin.ts] => EVENT - Daikin client error: ${error instanceof Error ? error.message : String(error)}`);
		if (error instanceof Error && error.stack) {
			logger.debug(`[daikin.ts] => Stack trace: ${error.stack}`);
		}
		// Log additional details if available
		if (error instanceof Error && 'code' in error) {
			logger.debug(`[daikin.ts] => Error code: ${(error as any).code}`);
		}

		const errorMessage = error instanceof Error ? error.message : String(error);
		const errorString = String(error);
		
		// Handle authorization timeout - exit daemon immediately
		if (errorMessage.includes("Authorization time out") || 
		    errorMessage.includes("authorization timeout") ||
		    errorString.includes("Authorization time out") ||
		    errorString.includes("authorization timeout")) {
			await handleAuthorizationTimeoutShutdown('error handler');
		}
		// Handle invalid_grant error (invalid token) - delete token and exit
		else if (errorMessage.includes("invalid_grant") || errorString.includes("invalid_grant") || (error as any)?.error === "invalid_grant") {
			await handleInvalidGrantShutdown('error handler');
		} else if (isAuthFailure(error)) {
			logger.error(`[daikin.ts] => Daikin client authentication error: ${errorMessage}`);
			logger.error('[daikin.ts] => Shutting down daemon due to authentication failure.');
			await requestShutdown(1, 'authentication failure');
		}
	});

	global.daikinClient = daikinClient;
}

/**
 * Starts the Daikin integration:
 *  - loads rate limit info
 *  - initializes the system bridge
 *  - triggers authorization if no token is present
 *  - loads devices, subscribes to MQTT, generates configs and publishes initial state.
 */
async function startDaikinAPI() {
	let devices: DaikinCloudDevice[] | null = null;
	
	try {
		logger.info("[daikin.ts] => Starting Daikin API");
		
		// Load rate limiting information from cache on startup
		const {rateLimiter} = await import("./rateLimiter");
		await rateLimiter.loadRateLimitFromCache();
		
		// Always initialize system bridge first, even if API is not connected
		logger.info("[daikin.ts] => Initializing system bridge");
		await initializeSystemBridge([]);

		const localConfig = resolveLocalConfig(config.daikin);
		initLocalDeviceRegistry(localConfig);
		if (localConfig.enabled) {
			logger.info("[daikin.ts] => Local LAN control enabled");
		}

		const authMode = config.daikin.authMode ?? 'developer_portal';

		if (isLocalOnlyAuthMode(authMode)) {
			logger.info("[daikin.ts] => Starting in local-only mode (no Onecta authentication)");
			try {
				devices = await getDevices(false, "startup_local_only");
				// Subscribe even with no device yet: unreachable modules are retried by the LAN poller
				await subscribeDevices(devices ?? []);
				setMqttRepublishHandler(async () => {
					const cachedDevices = await cache.get('devices') as DaikinCloudDevice[] | undefined;
					const list = withLocalOnlyDevices(cachedDevices);
					if (list.length) {
						await sendDevice(list, false, 'mqtt_reconnect_republish');
					}
					await updateSystemBridge();
				});
				if (!devices || devices.length === 0) {
					logger.warn("[daikin.ts] => No local devices reachable yet — check daikin.local.devices IPs (retried every probeIntervalMinutes)");
					await updateSystemBridge(null, []);
					return;
				}
				logger.info(`[daikin.ts] => Found ${devices.length} local device(s)`);
				await generateConfig(devices);
				await sendDevice(devices, false, "startup_initial_send");
				await updateSystemBridge(null, devices);
				logger.info("[daikin.ts] => Local-only Daikin API started successfully");
			} catch (localError) {
				logger.error(`[daikin.ts] => Local-only startup error: ${localError instanceof Error ? localError.message : String(localError)}`);
				await updateSystemBridge(null, devices || []);
			}
			return;
		}
		
		// Check if token exists / authenticate mobile app
		const tokenPath = getTokenFilePath();
		const tokenExists = fs.existsSync(tokenPath);

		if (authMode === AUTH_MODE_MOBILE_APP) {
			if (!daikinClient.isAuthenticated()) {
				logger.info('[daikin.ts] => Mobile App auth: authenticating with Onecta credentials...');
				try {
					await daikinClient.authenticateMobile();
					logger.info('[daikin.ts] => Mobile App authentication successful');
				} catch (authError) {
					failAuthStartup(
						`[daikin.ts] => Mobile App authentication failed: ${authError instanceof Error ? authError.message : String(authError)}`,
					);
				}
			}
		} else if (!tokenExists) {
			logger.info("[daikin.ts] => No token found, making initial request to trigger authorization");
			// Make a first request to trigger the authorization_request event
			// This will cause the API to request authorization and emit the authorization_request event
			try {
				await getDevices(false, "authorization_initial_request");
			} catch (authError) {
				// Expected error when not authorized - the authorization_request event will be triggered
				logger.debug(`[daikin.ts] => Initial request failed (expected if not authorized): ${authError instanceof Error ? authError.message : String(authError)}`);
				// The authorization_request event will update the system bridge with the URL
				return;
			}
		}
		
		try {
			devices = await getDevices(false, "startup_devices_load");
			if (!devices || devices.length === 0) {
				logger.warn("[daikin.ts] => No devices found");
				// Update system bridge with empty devices list
				await updateSystemBridge(null, []);
				return;
			}
			
			logger.info(`[daikin.ts] => Found ${devices.length} device(s)`);
			
			logger.info("[daikin.ts] => Subscribing to MQTT actions");
			await subscribeDevices(devices);
			
			logger.info("[daikin.ts] => Generating configuration files");
			await generateConfig(devices);
			
			logger.info("[daikin.ts] => Sending initial data values");
			await sendDevice(devices, false, "startup_initial_send");
			
			// Update system bridge with devices
			await updateSystemBridge(null, devices);

			if (authMode === AUTH_MODE_MOBILE_APP && (config.daikin.enableWebSocket ?? true)) {
				try {
					await daikinClient.enableWebSocket();
				} catch (wsError) {
					logger.warn(`[daikin.ts] => WebSocket enable failed, falling back to polling: ${wsError instanceof Error ? wsError.message : String(wsError)}`);
				}
			}
			
			logger.info("[daikin.ts] => Daikin API started successfully");

			setMqttRepublishHandler(async () => {
				const cachedDevices = await cache.get('devices') as DaikinCloudDevice[] | undefined;
				if (cachedDevices?.length) {
					await sendDevice(cachedDevices, false, 'mqtt_reconnect_republish');
				}
				await updateSystemBridge();
			});
		} catch (apiError) {
			if (isAuthFailure(apiError)) {
				failAuthStartup(
					`[daikin.ts] => Authentication failed during API startup: ${apiError instanceof Error ? apiError.message : String(apiError)}`,
				);
			}
			logger.error(`[daikin.ts] => Error during API operations: ${apiError instanceof Error ? apiError.message : String(apiError)}`);
			if (apiError instanceof Error && apiError.stack) {
				logger.debug(`[daikin.ts] => Stack trace: ${apiError.stack}`);
			}
			// Update system bridge even on error
			await updateSystemBridge(null, devices || []);
			// Don't throw, allow system to continue with system bridge initialized
		}
	} catch (error) {
		if (isAuthFailure(error)) {
			failAuthStartup(
				`[daikin.ts] => Critical authentication error during API startup: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		logger.error(`[daikin.ts] => Critical error during API startup: ${error instanceof Error ? error.message : String(error)}`);
		if (error instanceof Error && error.stack) {
			logger.debug(`[daikin.ts] => Stack trace: ${error.stack}`);
		}
		// Try to initialize system bridge even on critical error
		try {
			await initializeSystemBridge([]);
		} catch (bridgeError) {
			logger.error(`[daikin.ts] => Failed to initialize system bridge: ${bridgeError instanceof Error ? bridgeError.message : String(bridgeError)}`);
		}
		// Don't throw to allow system to continue
	}
}

/**
 * Subscribes to MQTT topics for each Daikin device and for the system bridge,
 * and routes incoming MQTT messages to the appropriate handlers.
 */
function subscribeDeviceSetTopics(devices: DaikinCloudDevice[]) {
	for (const dev of devices) {
		const subscribeTopic = config.mqtt.topic + "/" + dev.getId() + "/set"
		mqttClient.subscribe(subscribeTopic, function (err) {
			if (!err) logger.info("[daikin.ts] => Subscribe to " + subscribeTopic)
		})
	}
}

async function subscribeDevices(devices: DaikinCloudDevice[]) {
	subscribeDeviceSetTopics(devices);
	deviceTopicsReady = true;

	// Subscribe to Daikin2MQTT bridge set topic
	const systemBridgeSetTopic = config.mqtt.topic + "/" + INSTANCE_ID + "/set"
	mqttClient.subscribe(systemBridgeSetTopic, function (err) {
		if (!err) logger.info("[daikin.ts] => Subscribe to " + systemBridgeSetTopic)
	})

	const refreshTopicPath = config.mqtt.topic + "/system/bridge/refresh/set";
	mqttClient.subscribe(refreshTopicPath, function (err) {
		if (!err) logger.info("[daikin.ts] => Subscribe to " + refreshTopicPath)
	})

	mqttClient.on('message', async function (topic, message) {
		try {
			const topicString = topic.toString();
			const messageString = message.toString();
			
			logger.debug(`[daikin.ts] => MQTT message received - Topic: ${topicString}, Size: ${messageString.length} bytes`);
			logger.debug(`[daikin.ts] => MQTT message content: ${messageString}`);

			const systemBridgeSetTopicPath = config.mqtt.topic + "/" + INSTANCE_ID + "/set";

			// Handle system bridge actions
			if (topicString === systemBridgeSetTopicPath) {
				let data;
				try {
					data = JSON.parse(messageString);
				} catch {
					logger.error(`[daikin.ts] => JSON parsing error for system topic: ${topicString}. Message: ${messageString.substring(0, 100)}`);
					return;
				}

				if (data.refreshAllDevices !== undefined || data._refreshAllDevices !== undefined) {
					logger.info(`[daikin.ts] => Refresh all devices command received from system bridge`);
					try {
						await sendDevice(null, true, "system_bridge_refresh_all"); // Force refresh from cloud
						await updateSystemBridge(); // Update system module after refresh
						logger.info(`[daikin.ts] => Refresh of all devices completed successfully`);
					} catch (refreshError) {
						logger.error(`[daikin.ts] => Error during device refresh: ${refreshError instanceof Error ? refreshError.message : String(refreshError)}`);
						if (refreshError instanceof Error && refreshError.stack) {
							logger.debug(`[daikin.ts] => Stack trace: ${refreshError.stack}`);
						}
					}
				}
				return;
			}

			if (topicString === refreshTopicPath) {
				logger.info("[daikin.ts] => Refresh command received, updating all devices");
				try {
					await sendDevice(null, true, "mqtt_refresh_legacy");
					await updateSystemBridge();
				} catch (refreshError) {
					logger.error(`[daikin.ts] => Error during legacy refresh: ${refreshError instanceof Error ? refreshError.message : String(refreshError)}`);
				}
				return;
			}

			const cachedDevices = await cache.get('devices') as DaikinCloudDevice[] | undefined;
			const devicesList = (cachedDevices !== undefined && cachedDevices !== null)
				? withLocalOnlyDevices(cachedDevices)
				: await getDevices();

			// Process messages for devices (exact topic match)
			for (const dev of devicesList) {
				const deviceId = dev.getId();
				const deviceSetTopic = `${config.mqtt.topic}/${deviceId}/set`;
				if (topicString !== deviceSetTopic) {
					continue;
				}
				
				logger.debug(`[daikin.ts] => Processing message for device: ${deviceId}`);

				let eventData;
				try {
					eventData = JSON.parse(messageString);
				} catch {
					logger.error(`[daikin.ts] => JSON parsing error for device ${deviceId}, topic: ${topicString}. Message: ${messageString.substring(0, 100)}`);
					break;
				}

				try {
					await queueDeviceCommand(dev, eventData);
				} catch (eventError) {
					logger.error(`[daikin.ts] => Error processing event for device ${deviceId}: ${eventError instanceof Error ? eventError.message : String(eventError)}`);
					if (eventError instanceof Error && eventError.stack) {
						logger.debug(`[daikin.ts] => Stack trace: ${eventError.stack}`);
					}
				}
				break;
			}
		} catch (error) {
			logger.error(`[daikin.ts] => Unexpected error processing MQTT message: ${error instanceof Error ? error.message : String(error)}`);
			if (error instanceof Error && error.stack) {
				logger.debug(`[daikin.ts] => Stack trace: ${error.stack}`);
			}
		}
	})
}

function isLanRefreshTarget(device: DaikinCloudDevice): boolean {
	const meta = getDeviceLocalMeta(device);
	if (!meta?.ip) {
		return false;
	}
	return meta.accessMode === 'local' || meta.accessMode === 'hybrid';
}

/**
 * Refresh LAN-capable devices (local / hybrid with IP) over LAN only + MQTT publish.
 * Never falls back to the cloud, so it does not consume Onecta API quota.
 * Also retries configured local-only modules that were unreachable so far.
 */
async function refreshLocalDevices(reason: string = 'local_polling'): Promise<void> {
	try {
		const registry = getLocalDeviceRegistry();
		if (registry?.enabled) {
			await loadPendingLocalOnlyDevices(registry);
		}

		const cloudOrMerged = (await cache.get('devices')) as DaikinCloudDevice[] | undefined;
		const allDevices = withLocalOnlyDevices(cloudOrMerged);

		const targets = allDevices.filter(isLanRefreshTarget);
		if (targets.length === 0) {
			logger.debug(`[daikin.ts] => refreshLocalDevices (${reason}): no LAN targets`);
			return;
		}

		logger.info(`[daikin.ts] => refreshLocalDevices (${reason}): ${targets.length} device(s)`);
		for (const device of targets) {
			const deviceId = device.getId();
			if (!shouldTryLan(device)) {
				logger.debug(`[daikin.ts] => LAN refresh skipped for ${deviceId}: last probe failed, waiting for reprobe interval`);
				continue;
			}
			try {
				await updateDeviceFromLan(device);
				await cache.set(`device_${deviceId}`, device, DEVICE_CACHE_TTL_MS);
				const gateway = getModels(device);
				await publishToMQTT(deviceId, JSON.stringify(gateway));
			} catch (deviceError) {
				logger.warn(
					`[daikin.ts] => LAN refresh failed for ${deviceId}: ${deviceError instanceof Error ? deviceError.message : String(deviceError)}`,
				);
			}
		}

		await cache.set('devices', allDevices, DEVICE_CACHE_TTL_MS);
		try {
			await updateSystemBridge(null, allDevices);
		} catch (bridgeError) {
			logger.debug(
				`[daikin.ts] => System bridge update after LAN refresh failed: ${bridgeError instanceof Error ? bridgeError.message : String(bridgeError)}`,
			);
		}
	} catch (error) {
		logger.error(
			`[daikin.ts] => refreshLocalDevices failed (${reason}): ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

/**
 * Refreshes a single device and publishes MQTT state.
 * LAN-capable devices skip canRefresh; cloud-only still respects API budget.
 */
async function refreshSingleDevice(deviceId: string, reason: string): Promise<boolean> {
	try {
		const devices = await cache.get('devices') as DaikinCloudDevice[] | undefined;
		const device = withLocalOnlyDevices(devices).find((dev) => dev.getId() === deviceId);
		if (!device) {
			return false;
		}

		const lanTarget = isLanRefreshTarget(device);
		if (!lanTarget && !(await canRefresh(reason))) {
			return false;
		}

		logger.info(`[daikin.ts] => Partial refresh for device ${deviceId} (reason: ${reason}${lanTarget ? ', LAN' : ''})`);
		if (lanTarget) {
			// LAN first; cloud fallback only if the budget allows it for this reason
			await refreshDevicePreferLan(device, reason);
		} else {
			await device.updateData();
		}
		if (devices?.length) {
			await cache.set('devices', devices, DEVICE_CACHE_TTL_MS);
		}
		await cache.set(`device_${deviceId}`, device, 10800000);

		const gateway = getModels(device);
		await publishToMQTT(deviceId, JSON.stringify(gateway));
		if (devices?.length) {
			await updateSystemBridge(null, devices);
		}
		return true;
	} catch (error) {
		logger.warn(`[daikin.ts] => Partial refresh failed for ${deviceId}, falling back to full refresh: ${error instanceof Error ? error.message : String(error)}`);
		return false;
	}
}

/**
 * Publishes the full state of all devices to MQTT.
 * If devices are not provided, they are retrieved via getDevices (cache or cloud).
 * Also records periodic refresh timestamps and updates the system bridge.
 */
async function sendDevice(
	devices: DaikinCloudDevice[] | null = null,
	cron: boolean = false,
	reason: string = "unspecified",
	onlyDeviceIds?: string[]
) {
	try {
		if (reason === 'post_action_refresh' && onlyDeviceIds?.length === 1) {
			const partialOk = await refreshSingleDevice(onlyDeviceIds[0], reason);
			if (partialOk) {
				return;
			}
		}

		if (devices == null) {
			logger.debug(`[daikin.ts] => Retrieving devices${cron ? ' (forced from cloud)' : ' (from cache if available)'} for sendDevice (reason: ${reason})`);
			devices = await getDevices(cron, reason);
		}

		if (!devices || devices.length === 0) {
			logger.warn(`[daikin.ts] => No devices found for sending`);
			return;
		}

		const devicesToPublish = onlyDeviceIds?.length
			? devices.filter((dev) => onlyDeviceIds.includes(dev.getId()))
			: devices;

		logger.debug(`[daikin.ts] => Sending ${devicesToPublish.length} device(s) to MQTT (reason: ${reason})`);
		
		for (const dev of devicesToPublish) {
			const deviceId = dev.getId();
			try {
				// Use cache.set() instead of direct indexing
				// TTL of 3 hours to match the device list cache
				await cache.set(`device_${deviceId}`, dev, DEVICE_CACHE_TTL_MS);
				
				const gateway = getModels(dev);
				const gatewayJson = JSON.stringify(gateway);
				await publishToMQTT(deviceId, gatewayJson);
				logger.debug(`[daikin.ts] => Device ${deviceId} published successfully to MQTT`);
			} catch (deviceError) {
				logger.error(`[daikin.ts] => Error sending device ${deviceId}: ${deviceError instanceof Error ? deviceError.message : String(deviceError)}`);
				if (deviceError instanceof Error && deviceError.stack) {
					logger.debug(`[daikin.ts] => Stack trace: ${deviceError.stack}`);
				}
				// Continue with other devices even on error
			}
		}
		
		// Mark last periodic refresh (to avoid an unnecessary post-action refresh)
		try {
			const periodicReasons = ["cron_polling", "cron_forced_23h58_stats", "system_bridge_refresh_all"];
			if (periodicReasons.includes(reason)) {
				const ts = Math.floor(Date.now() / 1000);
				await cache.set('lastPeriodicRefreshTs', ts);
				logger.debug(`[daikin.ts] => Recorded periodic refresh at ${new Date(ts * 1000).toISOString()} (reason=${reason})`);
			}
		} catch (periodicError) {
			logger.error(`[daikin.ts] => Error recording periodic refresh timestamp: ${periodicError instanceof Error ? periodicError.message : String(periodicError)}`);
		}
		
		// Update system module after sending devices
		try {
			await updateSystemBridge(null, devices);
		} catch (bridgeError) {
			logger.error(`[daikin.ts] => Error updating system bridge: ${bridgeError instanceof Error ? bridgeError.message : String(bridgeError)}`);
		}
	} catch (error) {
		logger.error(`[daikin.ts] => Critical error sending devices: ${error instanceof Error ? error.message : String(error)}`);
		if (error instanceof Error && error.stack) {
			logger.debug(`[daikin.ts] => Stack trace: ${error.stack}`);
		}
		throw error;
	}
}

/**
 * Generates integration configuration files (e.g. Jeedom / Home Assistant)
 * for the provided list of devices.
 */
async function generateConfig(devices: DaikinCloudDevice[]) {
	try {
		if (!devices || devices.length === 0) {
			logger.warn(`[daikin.ts] => No devices provided for configuration generation`);
			return;
		}

		logger.debug(`[daikin.ts] => Generating configuration for ${devices.length} device(s)`);
		
		for (const device of devices) {
			const deviceId = device.getId();
			try {
				const module = getModels(device);
				if (module) {
					await makeDefineFile(module, device);
					logger.debug(`[daikin.ts] => Configuration generated successfully for device ${deviceId}`);
				} else {
					logger.warn(`[daikin.ts] => No module found for device ${deviceId}, configuration not generated`);
				}
			} catch (configError) {
				logger.error(`[daikin.ts] => Error generating configuration for device ${deviceId}: ${configError instanceof Error ? configError.message : String(configError)}`);
				if (configError instanceof Error && configError.stack) {
					logger.debug(`[daikin.ts] => Stack trace: ${configError.stack}`);
				}
				// Continue with other devices even on error
			}
		}
		
		logger.info(`[daikin.ts] => Configuration generation completed for ${devices.length} device(s)`);
	} catch (error) {
		logger.error(`[daikin.ts] => Critical error during configuration generation: ${error instanceof Error ? error.message : String(error)}`);
		if (error instanceof Error && error.stack) {
			logger.debug(`[daikin.ts] => Stack trace: ${error.stack}`);
		}
		throw error;
	}
}

/**
 * Attach LAN transport to compatible cloud devices and merge local-only modules.
 */
async function mergeLocalDevices(devices: DaikinCloudDevice[]): Promise<DaikinCloudDevice[]> {
	const registry = getLocalDeviceRegistry() ?? initLocalDeviceRegistry(resolveLocalConfig(config.daikin));
	if (!registry.enabled) {
		return devices;
	}

	await attachLocalToCloudDevices(devices, registry);
	await loadPendingLocalOnlyDevices(registry);

	const merged = withLocalOnlyDevices(devices);
	const extras = merged.length - devices.length;
	if (extras > 0) {
		logger.info(`[daikin.ts] => Merged ${extras} local-only device(s)`);
	}
	return merged;
}

/**
 * Returns the list of Daikin cloud devices, using the cache when possible.
 * When force=true or the cache is missing, it calls the Daikin cloud API
 * and updates the cache, with rate-limit aware retry logic.
 */
async function getDevices(force: boolean = false, reason: string = "unspecified"): Promise<DaikinCloudDevice[]> {
	try {
		if (isLocalOnlyAuthMode(config.daikin?.authMode)) {
			logger.debug(`[daikin.ts] => getDevices (reason: ${reason}) — local-only mode, skipping cloud`);
			const locals = await mergeLocalDevices([]);
			await cache.set('devices', locals, DEVICE_CACHE_TTL_MS);
			return locals;
		}

		const devices = await cache.get('devices') as DaikinCloudDevice[] | undefined;
		
		if (devices === undefined || force) {
			if (force && !(await canRefresh(reason))) {
				if (devices && devices.length > 0) {
					logger.warn(`[daikin.ts] => Refresh blocked by API budget (${reason}), using cache (${devices.length} device(s))`);
					return mergeLocalDevices(devices);
				}
				throw new Error(`API refresh blocked by budget (${reason})`);
			}

			logger.info(`[daikin.ts] => API CALL - getDevices (reason: ${reason}) - ${force ? 'forced retrieval' : 'cache invalid or empty'}, retrieving information from Daikin cloud`);
			
			if (!global.daikinClient) {
				logger.error(`[daikin.ts] => Daikin client is not initialized`);
				throw new Error("Daikin client is not initialized");
			}
			
			try {
				logger.debug(`[daikin.ts] => API CALL - getDevices (reason: ${reason}) - sending request to Daikin cloud to retrieve devices`);
				
				// Use rate limiter to handle automatic retries
				const {rateLimiter} = await import("./rateLimiter");
				
				// "Refresh" reasons have a special behavior:
				// - 3 attempts maximum spaced by 60s
				// - retry only on connectivity issues or minute rate limit
				// - no retry when daily rate limit is reached
				const refreshReasons = [
					"cron_polling",
					"cron_forced_23h58_stats",
					"system_bridge_refresh_all",
					"post_action_refresh",
					"system_bridge_auto_update"
				];
				const isRefreshReason = refreshReasons.includes(reason);
				
				const freshDevices = await rateLimiter.executeWithRetry(
					async () => await daikinClient.getCloudDevices(),
					`getCloudDevices-${reason}`,
					isRefreshReason
						? {
							// Refresh mode: 3 attempts (0 + 2 retries), every 60s,
							// only for connectivity errors / minute rate limit (handled in rateLimiter.refreshMode)
							maxRetries: 2,
							refreshMode: true
						}
						: {
							// Structural calls (startup, auth, etc.): keep reasonable retries,
							// but limited in total duration by rateLimiter (1h maxTotalDurationMs).
							maxRetries: 3,
							baseDelay: 2000, // 2 seconds base
							maxDelay: 120000 // 2 minutes maximum
						}
				);
				
				if (!Array.isArray(freshDevices)) {
					logger.error(`[daikin.ts] => Daikin cloud response is not an array: ${typeof freshDevices}`);
					throw new Error("Invalid response from Daikin cloud");
				}
				
				logger.info(`[daikin.ts] => ${freshDevices.length} device(s) retrieved from cloud`);

				if (reason === 'cron_forced_23h58_stats') {
					let electricalCount = 0;
					for (const dev of freshDevices) {
						try {
							const mp = dev.managementPoints;
							const hasElectrical = Object.values(mp).some((point: any) =>
								point && (point.consumptionData || point.electrical)
							);
							if (hasElectrical) electricalCount++;
						} catch {
							// ignore per-device parse errors
						}
					}
					logger.info(`[daikin.ts] => Energy stats refresh: ${electricalCount}/${freshDevices.length} device(s) with electrical data`);
				}
				
				// Cache with TTL of 3 hours (10800000 milliseconds)
				await cache.set('devices', freshDevices, DEVICE_CACHE_TTL_MS);
				
				// Invalidate individual device caches to ensure consistency.
				// Local-only devices are persistent objects (not returned by the cloud): keep their gateways.
				const localOnlyIds = new Set(getLocalOnlyDevices().map((d) => d.getId()));
				if (devices && devices.length) {
					const previousCloud = devices.filter((dev) => !localOnlyIds.has(dev.getId()));
					logger.debug(`[daikin.ts] => Invalidating cache for ${previousCloud.length} previous cloud device(s)`);
					for (const dev of previousCloud) {
						await cache.del(`device_${dev.getId()}`);
						deleteGatewayCacheEntry(dev.getId());
					}
				}

				pruneGatewayCache(new Set([...freshDevices.map((d) => d.getId()), ...localOnlyIds]));
				
				// Cache the merged list so MQTT routing also finds local-only devices
				const merged = await mergeLocalDevices(freshDevices);
				await cache.set('devices', merged, DEVICE_CACHE_TTL_MS);
				return merged;
			} catch (cloudError) {
				const errorMessage = cloudError instanceof Error ? cloudError.message : String(cloudError);
				const errorString = String(cloudError);
				
				// Handle authorization timeout - exit daemon immediately
				if (errorMessage.includes("Authorization time out") || 
				    errorMessage.includes("authorization timeout") ||
				    errorString.includes("Authorization time out") ||
				    errorString.includes("authorization timeout")) {
					await handleAuthorizationTimeoutShutdown('getDevices');
				}
				// Handle invalid_grant error (invalid token) - delete token and exit
				else if (errorMessage.includes("invalid_grant") || errorString.includes("invalid_grant") || (cloudError as any)?.error === "invalid_grant") {
					await handleInvalidGrantShutdown('getDevices');
				}
				
				logger.error(`[daikin.ts] => Error retrieving devices from cloud: ${errorMessage}`);
				if (cloudError instanceof Error && cloudError.stack) {
					logger.debug(`[daikin.ts] => Stack trace: ${cloudError.stack}`);
				}
				// If we have cached devices and it's not a forced refresh, return cache
				if (devices && devices.length > 0 && !force) {
					logger.warn(`[daikin.ts] => Using cached devices due to cloud error`);
					return mergeLocalDevices(devices);
				}
				// Cloud failed: still try local-only devices
				const localFallback = await mergeLocalDevices([]);
				if (localFallback.length > 0) {
					logger.warn(`[daikin.ts] => Cloud unavailable — continuing with ${localFallback.length} local device(s)`);
					return localFallback;
				}
				throw cloudError;
			}
		} else {
			logger.debug(`[daikin.ts] => Using cache (${devices.length} device(s))`);
		}
		
		return mergeLocalDevices(devices || []);
	} catch (error) {
		logger.error(`[daikin.ts] => Critical error retrieving devices: ${error instanceof Error ? error.message : String(error)}`);
		if (error instanceof Error && error.stack) {
			logger.debug(`[daikin.ts] => Stack trace: ${error.stack}`);
		}
		throw error;
	}
}

export {
	loadDaikinAPI,
	subscribeDevices,
	generateConfig,
	sendDevice,
	refreshLocalDevices,
	startDaikinAPI,
	getDevices,
	updateSystemBridge,
	getModels,
	disableDaikinWebSocket,
	clearPendingCommands,
	clearGatewayCache,
}

async function disableDaikinWebSocket(): Promise<void> {
	global.daikinClient?.disableWebSocket();
}

