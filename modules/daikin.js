"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.clearGatewayCache = exports.getModels = exports.updateSystemBridge = void 0;
exports.loadDaikinAPI = loadDaikinAPI;
exports.subscribeDevices = subscribeDevices;
exports.generateConfig = generateConfig;
exports.sendDevice = sendDevice;
exports.refreshLocalDevices = refreshLocalDevices;
exports.startDaikinAPI = startDaikinAPI;
exports.getDevices = getDevices;
exports.disableDaikinWebSocket = disableDaikinWebSocket;
exports.clearPendingCommands = clearPendingCommands;
const node_path_1 = require("node:path");
const gateway_1 = require("./gateway");
const converter_1 = require("./converter");
const mqtt_1 = require("./mqtt");
const daikin_cloud_1 = require("../daikin-cloud");
const fs_1 = __importDefault(require("fs"));
const instanceId_1 = require("./instanceId");
const requestBudget_1 = require("./requestBudget");
const constants_1 = require("../daikin-cloud/constants");
const tokenPaths_1 = require("./tokenPaths");
const constants_2 = require("./constants");
const mqtt_2 = require("./mqtt");
const shutdown_1 = require("./shutdown");
const gatewayFactory_1 = require("./gatewayFactory");
Object.defineProperty(exports, "clearGatewayCache", { enumerable: true, get: function () { return gatewayFactory_1.clearGatewayCache; } });
Object.defineProperty(exports, "getModels", { enumerable: true, get: function () { return gatewayFactory_1.getModels; } });
const systemBridgePublisher_1 = require("./systemBridgePublisher");
Object.defineProperty(exports, "updateSystemBridge", { enumerable: true, get: function () { return systemBridgePublisher_1.updateSystemBridge; } });
const authFailure_1 = require("./authFailure");
const local_1 = require("./local");
let deviceTopicsReady = false;
function getLocalOnlyDevices() {
    return (0, local_1.getLocalDeviceRegistry)()?.getLocalOnlyDeviceObjects() ?? [];
}
function withLocalOnlyDevices(devices) {
    return (0, local_1.mergeDeviceLists)(devices ?? [], getLocalOnlyDevices());
}
async function loadPendingLocalOnlyDevices(registry) {
    if (registry.getDuePendingLocalIps().length === 0) {
        return [];
    }
    const newly = await (0, local_1.loadLocalOnlyDevices)(registry);
    if (newly.length > 0 && deviceTopicsReady) {
        subscribeDeviceSetTopics(newly);
        await generateConfig(newly);
    }
    return newly;
}
const pendingCommands = new Map();
function clearPendingCommands() {
    for (const pending of pendingCommands.values()) {
        if (pending.timer) {
            clearTimeout(pending.timer);
        }
    }
    pendingCommands.clear();
}
function getCommandCoalesceMs() {
    return config.system?.commandCoalesceMs ?? 400;
}
function maskTokenSetForLog(set) {
    if (!set || typeof set !== 'object') {
        return String(set);
    }
    const masked = { ...set };
    for (const key of ['access_token', 'refresh_token', 'id_token']) {
        if (typeof masked[key] === 'string') {
            masked[key] = '[REDACTED]';
        }
    }
    return JSON.stringify(masked);
}
async function queueDeviceCommand(device, eventData) {
    const deviceId = device.getId();
    const existing = pendingCommands.get(deviceId);
    const merged = existing ? { ...existing.payload, ...eventData } : { ...eventData };
    if (existing?.timer) {
        clearTimeout(existing.timer);
    }
    const timer = setTimeout(async () => {
        pendingCommands.delete(deviceId);
        const gateway = (0, gatewayFactory_1.getModels)(device);
        try {
            await (0, gateway_1.applyGatewayEvents)(device, gateway, merged);
            logger.debug(`[daikin.ts] => Coalesced command processed for device: ${deviceId}`);
        }
        catch (eventError) {
            logger.error(`[daikin.ts] => Error processing coalesced event for device ${deviceId}: ${eventError instanceof Error ? eventError.message : String(eventError)}`);
        }
    }, getCommandCoalesceMs());
    pendingCommands.set(deviceId, { payload: merged, timer });
    logger.debug(`[daikin.ts] => Command queued for device ${deviceId} (${getCommandCoalesceMs()}ms coalesce)`);
}
async function loadDaikinAPI() {
    const authMode = config.daikin.authMode ?? 'developer_portal';
    if ((0, local_1.isLocalOnlyAuthMode)(authMode)) {
        logger.info('[daikin.ts] => Local-only mode: Onecta cloud client disabled');
        global.daikinClient = null;
        return;
    }
    if (authMode === constants_1.AUTH_MODE_MOBILE_APP) {
        if (!config.daikin.email || !config.daikin.password) {
            logger.error('[daikin.ts] => Please set daikin.email and daikin.password for mobile_app auth mode');
            await (0, shutdown_1.requestShutdown)(0, 'missing mobile_app credentials');
            return;
        }
    }
    else if (!config.daikin.clientID || !config.daikin.clientSecret) {
        logger.error('[daikin.ts] => Please set the clientID and clientSecret in the settings files');
        await (0, shutdown_1.requestShutdown)(0, 'missing developer_portal credentials');
        return;
    }
    const daikinClient = new daikin_cloud_1.DaikinCloudController({
        authMode: authMode,
        oidcClientId: config.daikin.clientID,
        oidcClientSecret: config.daikin.clientSecret,
        oidcCallbackServerBindAddr: '0.0.0.0',
        oidcCallbackServerPort: config.daikin.clientPort ?? 8765,
        oidcCallbackServerExternalAddress: config.daikin.clientURL,
        oidcTokenSetFilePath: (0, node_path_1.resolve)(datadir, 'daikin-controller-cloud-tokenset'),
        mobileEmail: config.daikin.email ?? undefined,
        mobilePassword: config.daikin.password ?? undefined,
        mobileTokenFilePath: (0, node_path_1.resolve)(datadir, 'daikin-mobile-tokenset'),
        enableWebSocket: config.daikin.enableWebSocket ?? true,
        httpTransport: config.daikin.httpTransport,
        oidcAuthorizationTimeoutS: config.daikin.authorizationTimeoutSeconds ?? 600,
        useMock: config.daikin.useMock ?? false,
        mockId: config.daikin.mockId ?? undefined,
    });
    daikinClient.on('log', (message) => {
        logger.info(`[daikin.ts] => ${message}`);
    });
    daikinClient.on('authorization_request', async (url) => {
        logger.info(`[daikin.ts] =>
			Please make sure that ${url} is set as "Redirect URL" in your Daikin Developer Portal account for the used Client!
			 
			Then please open the URL ${url} in your browser and accept the security warning for the self signed certificate (if you open this for the first time).
			 
			Afterwards you are redirected to Daikin to approve the access and then redirected back.`);
        logger.debug(`[daikin.ts] => Updating system bridge with authorization URL: ${url}`);
        try {
            await (0, systemBridgePublisher_1.updateSystemBridge)(null, [], {
                authorizationUrl: url,
                authorizationRequest: true,
                authorizationTimeout: false
            });
            logger.debug(`[daikin.ts] => System bridge updated with authorization URL`);
        }
        catch (error) {
            logger.error(`[daikin.ts] => Error updating system bridge with authorization URL: ${error instanceof Error ? error.message : String(error)}`);
        }
    });
    daikinClient.on('rate_limit_status', async (rateLimitStatus) => {
        logger.debug(`[daikin.ts] => EVENT - Daikin Rate Limit Status - START`);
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
        const { rateLimiter } = await Promise.resolve().then(() => __importStar(require("./rateLimiter")));
        rateLimiter.updateRateLimit(rateLimitStatus);
        await (0, systemBridgePublisher_1.updateSystemBridge)(rateLimitStatus, null, {
            authorizationRequest: false,
            authorizationTimeout: false
        });
        logger.debug(`[daikin.ts] => EVENT - Daikin Rate Limit Status - FINISH`);
    });
    daikinClient.on('token_update', async (set) => {
        logger.debug(`[daikin.ts] => EVENT - Token Update - Attempting to save a new token`);
        logger.debug(`[daikin.ts] => EVENT - Token Update - DATA: ${maskTokenSetForLog(set)}`);
    });
    daikinClient.on('websocket_connected', async () => {
        logger.info('[daikin.ts] => WebSocket connected - receiving real-time updates');
        await cache.set('ws/connected', true);
        if (!(0, shutdown_1.isShuttingDown)()) {
            await (0, systemBridgePublisher_1.updateSystemBridge)();
        }
    });
    daikinClient.on('websocket_disconnected', async (info) => {
        logger.info(`[daikin.ts] => WebSocket disconnected${info?.reconnecting ? ' (reconnecting)' : ''}`);
        await cache.set('ws/connected', false);
        if (!(0, shutdown_1.isShuttingDown)()) {
            await (0, systemBridgePublisher_1.updateSystemBridge)();
        }
    });
    daikinClient.on('websocket_device_update', async (update) => {
        try {
            const { handleWebSocketDeviceUpdate } = await Promise.resolve().then(() => __importStar(require('./wsUpdateMapper')));
            await handleWebSocketDeviceUpdate(update);
        }
        catch (error) {
            logger.error(`[daikin.ts] => WebSocket update handler error: ${error instanceof Error ? error.message : String(error)}`);
        }
    });
    daikinClient.on('error', async (error) => {
        logger.error(`[daikin.ts] => EVENT - Daikin client error: ${error instanceof Error ? error.message : String(error)}`);
        if (error instanceof Error && error.stack) {
            logger.debug(`[daikin.ts] => Stack trace: ${error.stack}`);
        }
        if (error instanceof Error && 'code' in error) {
            logger.debug(`[daikin.ts] => Error code: ${error.code}`);
        }
        const errorMessage = error instanceof Error ? error.message : String(error);
        const errorString = String(error);
        if (errorMessage.includes("Authorization time out") ||
            errorMessage.includes("authorization timeout") ||
            errorString.includes("Authorization time out") ||
            errorString.includes("authorization timeout")) {
            await (0, authFailure_1.handleAuthorizationTimeoutShutdown)('error handler');
        }
        else if (errorMessage.includes("invalid_grant") || errorString.includes("invalid_grant") || error?.error === "invalid_grant") {
            await (0, authFailure_1.handleInvalidGrantShutdown)('error handler');
        }
        else if ((0, authFailure_1.isAuthFailure)(error)) {
            logger.error(`[daikin.ts] => Daikin client authentication error: ${errorMessage}`);
            logger.error('[daikin.ts] => Shutting down daemon due to authentication failure.');
            await (0, shutdown_1.requestShutdown)(1, 'authentication failure');
        }
    });
    global.daikinClient = daikinClient;
}
async function startDaikinAPI() {
    let devices = null;
    try {
        logger.info("[daikin.ts] => Starting Daikin API");
        const { rateLimiter } = await Promise.resolve().then(() => __importStar(require("./rateLimiter")));
        await rateLimiter.loadRateLimitFromCache();
        logger.info("[daikin.ts] => Initializing system bridge");
        await (0, systemBridgePublisher_1.initializeSystemBridge)([]);
        const localConfig = (0, local_1.resolveLocalConfig)(config.daikin);
        (0, local_1.initLocalDeviceRegistry)(localConfig);
        if (localConfig.enabled) {
            logger.info("[daikin.ts] => Local LAN control enabled");
        }
        const authMode = config.daikin.authMode ?? 'developer_portal';
        if ((0, local_1.isLocalOnlyAuthMode)(authMode)) {
            logger.info("[daikin.ts] => Starting in local-only mode (no Onecta authentication)");
            try {
                devices = await getDevices(false, "startup_local_only");
                await subscribeDevices(devices ?? []);
                (0, mqtt_2.setMqttRepublishHandler)(async () => {
                    const cachedDevices = await cache.get('devices');
                    const list = withLocalOnlyDevices(cachedDevices);
                    if (list.length) {
                        await sendDevice(list, false, 'mqtt_reconnect_republish');
                    }
                    await (0, systemBridgePublisher_1.updateSystemBridge)();
                });
                if (!devices || devices.length === 0) {
                    logger.warn("[daikin.ts] => No local devices reachable yet — check daikin.local.devices IPs (retried every probeIntervalMinutes)");
                    await (0, systemBridgePublisher_1.updateSystemBridge)(null, []);
                    return;
                }
                logger.info(`[daikin.ts] => Found ${devices.length} local device(s)`);
                await generateConfig(devices);
                await sendDevice(devices, false, "startup_initial_send");
                await (0, systemBridgePublisher_1.updateSystemBridge)(null, devices);
                logger.info("[daikin.ts] => Local-only Daikin API started successfully");
            }
            catch (localError) {
                logger.error(`[daikin.ts] => Local-only startup error: ${localError instanceof Error ? localError.message : String(localError)}`);
                await (0, systemBridgePublisher_1.updateSystemBridge)(null, devices || []);
            }
            return;
        }
        const tokenPath = (0, tokenPaths_1.getTokenFilePath)();
        const tokenExists = fs_1.default.existsSync(tokenPath);
        if (authMode === constants_1.AUTH_MODE_MOBILE_APP) {
            if (!daikinClient.isAuthenticated()) {
                logger.info('[daikin.ts] => Mobile App auth: authenticating with Onecta credentials...');
                try {
                    await daikinClient.authenticateMobile();
                    logger.info('[daikin.ts] => Mobile App authentication successful');
                }
                catch (authError) {
                    (0, authFailure_1.failAuthStartup)(`[daikin.ts] => Mobile App authentication failed: ${authError instanceof Error ? authError.message : String(authError)}`);
                }
            }
        }
        else if (!tokenExists) {
            logger.info("[daikin.ts] => No token found, making initial request to trigger authorization");
            try {
                await getDevices(false, "authorization_initial_request");
            }
            catch (authError) {
                logger.debug(`[daikin.ts] => Initial request failed (expected if not authorized): ${authError instanceof Error ? authError.message : String(authError)}`);
                return;
            }
        }
        try {
            devices = await getDevices(false, "startup_devices_load");
            if (!devices || devices.length === 0) {
                logger.warn("[daikin.ts] => No devices found");
                await (0, systemBridgePublisher_1.updateSystemBridge)(null, []);
                return;
            }
            logger.info(`[daikin.ts] => Found ${devices.length} device(s)`);
            logger.info("[daikin.ts] => Subscribing to MQTT actions");
            await subscribeDevices(devices);
            logger.info("[daikin.ts] => Generating configuration files");
            await generateConfig(devices);
            logger.info("[daikin.ts] => Sending initial data values");
            await sendDevice(devices, false, "startup_initial_send");
            await (0, systemBridgePublisher_1.updateSystemBridge)(null, devices);
            if (authMode === constants_1.AUTH_MODE_MOBILE_APP && (config.daikin.enableWebSocket ?? true)) {
                try {
                    await daikinClient.enableWebSocket();
                }
                catch (wsError) {
                    logger.warn(`[daikin.ts] => WebSocket enable failed, falling back to polling: ${wsError instanceof Error ? wsError.message : String(wsError)}`);
                }
            }
            logger.info("[daikin.ts] => Daikin API started successfully");
            (0, mqtt_2.setMqttRepublishHandler)(async () => {
                const cachedDevices = await cache.get('devices');
                if (cachedDevices?.length) {
                    await sendDevice(cachedDevices, false, 'mqtt_reconnect_republish');
                }
                await (0, systemBridgePublisher_1.updateSystemBridge)();
            });
        }
        catch (apiError) {
            if ((0, authFailure_1.isAuthFailure)(apiError)) {
                (0, authFailure_1.failAuthStartup)(`[daikin.ts] => Authentication failed during API startup: ${apiError instanceof Error ? apiError.message : String(apiError)}`);
            }
            logger.error(`[daikin.ts] => Error during API operations: ${apiError instanceof Error ? apiError.message : String(apiError)}`);
            if (apiError instanceof Error && apiError.stack) {
                logger.debug(`[daikin.ts] => Stack trace: ${apiError.stack}`);
            }
            await (0, systemBridgePublisher_1.updateSystemBridge)(null, devices || []);
        }
    }
    catch (error) {
        if ((0, authFailure_1.isAuthFailure)(error)) {
            (0, authFailure_1.failAuthStartup)(`[daikin.ts] => Critical authentication error during API startup: ${error instanceof Error ? error.message : String(error)}`);
        }
        logger.error(`[daikin.ts] => Critical error during API startup: ${error instanceof Error ? error.message : String(error)}`);
        if (error instanceof Error && error.stack) {
            logger.debug(`[daikin.ts] => Stack trace: ${error.stack}`);
        }
        try {
            await (0, systemBridgePublisher_1.initializeSystemBridge)([]);
        }
        catch (bridgeError) {
            logger.error(`[daikin.ts] => Failed to initialize system bridge: ${bridgeError instanceof Error ? bridgeError.message : String(bridgeError)}`);
        }
    }
}
function subscribeDeviceSetTopics(devices) {
    for (const dev of devices) {
        const subscribeTopic = config.mqtt.topic + "/" + dev.getId() + "/set";
        mqttClient.subscribe(subscribeTopic, function (err) {
            if (!err)
                logger.info("[daikin.ts] => Subscribe to " + subscribeTopic);
        });
    }
}
async function subscribeDevices(devices) {
    subscribeDeviceSetTopics(devices);
    deviceTopicsReady = true;
    const systemBridgeSetTopic = config.mqtt.topic + "/" + instanceId_1.INSTANCE_ID + "/set";
    mqttClient.subscribe(systemBridgeSetTopic, function (err) {
        if (!err)
            logger.info("[daikin.ts] => Subscribe to " + systemBridgeSetTopic);
    });
    const refreshTopicPath = config.mqtt.topic + "/system/bridge/refresh/set";
    mqttClient.subscribe(refreshTopicPath, function (err) {
        if (!err)
            logger.info("[daikin.ts] => Subscribe to " + refreshTopicPath);
    });
    mqttClient.on('message', async function (topic, message) {
        try {
            const topicString = topic.toString();
            const messageString = message.toString();
            logger.debug(`[daikin.ts] => MQTT message received - Topic: ${topicString}, Size: ${messageString.length} bytes`);
            logger.debug(`[daikin.ts] => MQTT message content: ${messageString}`);
            const systemBridgeSetTopicPath = config.mqtt.topic + "/" + instanceId_1.INSTANCE_ID + "/set";
            if (topicString === systemBridgeSetTopicPath) {
                let data;
                try {
                    data = JSON.parse(messageString);
                }
                catch {
                    logger.error(`[daikin.ts] => JSON parsing error for system topic: ${topicString}. Message: ${messageString.substring(0, 100)}`);
                    return;
                }
                if (data.refreshAllDevices !== undefined || data._refreshAllDevices !== undefined) {
                    logger.info(`[daikin.ts] => Refresh all devices command received from system bridge`);
                    try {
                        await sendDevice(null, true, "system_bridge_refresh_all");
                        await (0, systemBridgePublisher_1.updateSystemBridge)();
                        logger.info(`[daikin.ts] => Refresh of all devices completed successfully`);
                    }
                    catch (refreshError) {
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
                    await (0, systemBridgePublisher_1.updateSystemBridge)();
                }
                catch (refreshError) {
                    logger.error(`[daikin.ts] => Error during legacy refresh: ${refreshError instanceof Error ? refreshError.message : String(refreshError)}`);
                }
                return;
            }
            const cachedDevices = await cache.get('devices');
            const devicesList = (cachedDevices !== undefined && cachedDevices !== null)
                ? withLocalOnlyDevices(cachedDevices)
                : await getDevices();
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
                }
                catch {
                    logger.error(`[daikin.ts] => JSON parsing error for device ${deviceId}, topic: ${topicString}. Message: ${messageString.substring(0, 100)}`);
                    break;
                }
                try {
                    await queueDeviceCommand(dev, eventData);
                }
                catch (eventError) {
                    logger.error(`[daikin.ts] => Error processing event for device ${deviceId}: ${eventError instanceof Error ? eventError.message : String(eventError)}`);
                    if (eventError instanceof Error && eventError.stack) {
                        logger.debug(`[daikin.ts] => Stack trace: ${eventError.stack}`);
                    }
                }
                break;
            }
        }
        catch (error) {
            logger.error(`[daikin.ts] => Unexpected error processing MQTT message: ${error instanceof Error ? error.message : String(error)}`);
            if (error instanceof Error && error.stack) {
                logger.debug(`[daikin.ts] => Stack trace: ${error.stack}`);
            }
        }
    });
}
function isLanRefreshTarget(device) {
    const meta = (0, local_1.getDeviceLocalMeta)(device);
    if (!meta?.ip) {
        return false;
    }
    return meta.accessMode === 'local' || meta.accessMode === 'hybrid';
}
async function refreshLocalDevices(reason = 'local_polling') {
    try {
        const registry = (0, local_1.getLocalDeviceRegistry)();
        if (registry?.enabled) {
            await loadPendingLocalOnlyDevices(registry);
        }
        const cloudOrMerged = (await cache.get('devices'));
        const allDevices = withLocalOnlyDevices(cloudOrMerged);
        const targets = allDevices.filter(isLanRefreshTarget);
        if (targets.length === 0) {
            logger.debug(`[daikin.ts] => refreshLocalDevices (${reason}): no LAN targets`);
            return;
        }
        logger.info(`[daikin.ts] => refreshLocalDevices (${reason}): ${targets.length} device(s)`);
        for (const device of targets) {
            const deviceId = device.getId();
            if (!(0, local_1.shouldTryLan)(device)) {
                logger.debug(`[daikin.ts] => LAN refresh skipped for ${deviceId}: last probe failed, waiting for reprobe interval`);
                continue;
            }
            try {
                await (0, local_1.updateDeviceFromLan)(device);
                await cache.set(`device_${deviceId}`, device, constants_2.DEVICE_CACHE_TTL_MS);
                const gateway = (0, gatewayFactory_1.getModels)(device);
                await (0, mqtt_1.publishToMQTT)(deviceId, JSON.stringify(gateway));
            }
            catch (deviceError) {
                logger.warn(`[daikin.ts] => LAN refresh failed for ${deviceId}: ${deviceError instanceof Error ? deviceError.message : String(deviceError)}`);
            }
        }
        await cache.set('devices', allDevices, constants_2.DEVICE_CACHE_TTL_MS);
        try {
            await (0, systemBridgePublisher_1.updateSystemBridge)(null, allDevices);
        }
        catch (bridgeError) {
            logger.debug(`[daikin.ts] => System bridge update after LAN refresh failed: ${bridgeError instanceof Error ? bridgeError.message : String(bridgeError)}`);
        }
    }
    catch (error) {
        logger.error(`[daikin.ts] => refreshLocalDevices failed (${reason}): ${error instanceof Error ? error.message : String(error)}`);
    }
}
async function refreshSingleDevice(deviceId, reason) {
    try {
        const devices = await cache.get('devices');
        const device = withLocalOnlyDevices(devices).find((dev) => dev.getId() === deviceId);
        if (!device) {
            return false;
        }
        const lanTarget = isLanRefreshTarget(device);
        if (!lanTarget && !(await (0, requestBudget_1.canRefresh)(reason))) {
            return false;
        }
        logger.info(`[daikin.ts] => Partial refresh for device ${deviceId} (reason: ${reason}${lanTarget ? ', LAN' : ''})`);
        if (lanTarget) {
            await (0, local_1.refreshDevicePreferLan)(device, reason);
        }
        else {
            await device.updateData();
        }
        if (devices?.length) {
            await cache.set('devices', devices, constants_2.DEVICE_CACHE_TTL_MS);
        }
        await cache.set(`device_${deviceId}`, device, 10800000);
        const gateway = (0, gatewayFactory_1.getModels)(device);
        await (0, mqtt_1.publishToMQTT)(deviceId, JSON.stringify(gateway));
        if (devices?.length) {
            await (0, systemBridgePublisher_1.updateSystemBridge)(null, devices);
        }
        return true;
    }
    catch (error) {
        logger.warn(`[daikin.ts] => Partial refresh failed for ${deviceId}, falling back to full refresh: ${error instanceof Error ? error.message : String(error)}`);
        return false;
    }
}
async function sendDevice(devices = null, cron = false, reason = "unspecified", onlyDeviceIds) {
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
                await cache.set(`device_${deviceId}`, dev, constants_2.DEVICE_CACHE_TTL_MS);
                const gateway = (0, gatewayFactory_1.getModels)(dev);
                const gatewayJson = JSON.stringify(gateway);
                await (0, mqtt_1.publishToMQTT)(deviceId, gatewayJson);
                logger.debug(`[daikin.ts] => Device ${deviceId} published successfully to MQTT`);
            }
            catch (deviceError) {
                logger.error(`[daikin.ts] => Error sending device ${deviceId}: ${deviceError instanceof Error ? deviceError.message : String(deviceError)}`);
                if (deviceError instanceof Error && deviceError.stack) {
                    logger.debug(`[daikin.ts] => Stack trace: ${deviceError.stack}`);
                }
            }
        }
        try {
            const periodicReasons = ["cron_polling", "cron_forced_23h58_stats", "system_bridge_refresh_all"];
            if (periodicReasons.includes(reason)) {
                const ts = Math.floor(Date.now() / 1000);
                await cache.set('lastPeriodicRefreshTs', ts);
                logger.debug(`[daikin.ts] => Recorded periodic refresh at ${new Date(ts * 1000).toISOString()} (reason=${reason})`);
            }
        }
        catch (periodicError) {
            logger.error(`[daikin.ts] => Error recording periodic refresh timestamp: ${periodicError instanceof Error ? periodicError.message : String(periodicError)}`);
        }
        try {
            await (0, systemBridgePublisher_1.updateSystemBridge)(null, devices);
        }
        catch (bridgeError) {
            logger.error(`[daikin.ts] => Error updating system bridge: ${bridgeError instanceof Error ? bridgeError.message : String(bridgeError)}`);
        }
    }
    catch (error) {
        logger.error(`[daikin.ts] => Critical error sending devices: ${error instanceof Error ? error.message : String(error)}`);
        if (error instanceof Error && error.stack) {
            logger.debug(`[daikin.ts] => Stack trace: ${error.stack}`);
        }
        throw error;
    }
}
async function generateConfig(devices) {
    try {
        if (!devices || devices.length === 0) {
            logger.warn(`[daikin.ts] => No devices provided for configuration generation`);
            return;
        }
        logger.debug(`[daikin.ts] => Generating configuration for ${devices.length} device(s)`);
        for (const device of devices) {
            const deviceId = device.getId();
            try {
                const module = (0, gatewayFactory_1.getModels)(device);
                if (module) {
                    await (0, converter_1.makeDefineFile)(module, device);
                    logger.debug(`[daikin.ts] => Configuration generated successfully for device ${deviceId}`);
                }
                else {
                    logger.warn(`[daikin.ts] => No module found for device ${deviceId}, configuration not generated`);
                }
            }
            catch (configError) {
                logger.error(`[daikin.ts] => Error generating configuration for device ${deviceId}: ${configError instanceof Error ? configError.message : String(configError)}`);
                if (configError instanceof Error && configError.stack) {
                    logger.debug(`[daikin.ts] => Stack trace: ${configError.stack}`);
                }
            }
        }
        logger.info(`[daikin.ts] => Configuration generation completed for ${devices.length} device(s)`);
    }
    catch (error) {
        logger.error(`[daikin.ts] => Critical error during configuration generation: ${error instanceof Error ? error.message : String(error)}`);
        if (error instanceof Error && error.stack) {
            logger.debug(`[daikin.ts] => Stack trace: ${error.stack}`);
        }
        throw error;
    }
}
async function mergeLocalDevices(devices) {
    const registry = (0, local_1.getLocalDeviceRegistry)() ?? (0, local_1.initLocalDeviceRegistry)((0, local_1.resolveLocalConfig)(config.daikin));
    if (!registry.enabled) {
        return devices;
    }
    await (0, local_1.attachLocalToCloudDevices)(devices, registry);
    await loadPendingLocalOnlyDevices(registry);
    const merged = withLocalOnlyDevices(devices);
    const extras = merged.length - devices.length;
    if (extras > 0) {
        logger.info(`[daikin.ts] => Merged ${extras} local-only device(s)`);
    }
    return merged;
}
async function getDevices(force = false, reason = "unspecified") {
    try {
        if ((0, local_1.isLocalOnlyAuthMode)(config.daikin?.authMode)) {
            logger.debug(`[daikin.ts] => getDevices (reason: ${reason}) — local-only mode, skipping cloud`);
            const locals = await mergeLocalDevices([]);
            await cache.set('devices', locals, constants_2.DEVICE_CACHE_TTL_MS);
            return locals;
        }
        const devices = await cache.get('devices');
        if (devices === undefined || force) {
            if (force && !(await (0, requestBudget_1.canRefresh)(reason))) {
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
                const { rateLimiter } = await Promise.resolve().then(() => __importStar(require("./rateLimiter")));
                const refreshReasons = [
                    "cron_polling",
                    "cron_forced_23h58_stats",
                    "system_bridge_refresh_all",
                    "post_action_refresh",
                    "system_bridge_auto_update"
                ];
                const isRefreshReason = refreshReasons.includes(reason);
                const freshDevices = await rateLimiter.executeWithRetry(async () => await daikinClient.getCloudDevices(), `getCloudDevices-${reason}`, isRefreshReason
                    ? {
                        maxRetries: 2,
                        refreshMode: true
                    }
                    : {
                        maxRetries: 3,
                        baseDelay: 2000,
                        maxDelay: 120000
                    });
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
                            const hasElectrical = Object.values(mp).some((point) => point && (point.consumptionData || point.electrical));
                            if (hasElectrical)
                                electricalCount++;
                        }
                        catch {
                        }
                    }
                    logger.info(`[daikin.ts] => Energy stats refresh: ${electricalCount}/${freshDevices.length} device(s) with electrical data`);
                }
                await cache.set('devices', freshDevices, constants_2.DEVICE_CACHE_TTL_MS);
                const localOnlyIds = new Set(getLocalOnlyDevices().map((d) => d.getId()));
                if (devices && devices.length) {
                    const previousCloud = devices.filter((dev) => !localOnlyIds.has(dev.getId()));
                    logger.debug(`[daikin.ts] => Invalidating cache for ${previousCloud.length} previous cloud device(s)`);
                    for (const dev of previousCloud) {
                        await cache.del(`device_${dev.getId()}`);
                        (0, gatewayFactory_1.deleteGatewayCacheEntry)(dev.getId());
                    }
                }
                (0, gatewayFactory_1.pruneGatewayCache)(new Set([...freshDevices.map((d) => d.getId()), ...localOnlyIds]));
                const merged = await mergeLocalDevices(freshDevices);
                await cache.set('devices', merged, constants_2.DEVICE_CACHE_TTL_MS);
                return merged;
            }
            catch (cloudError) {
                const errorMessage = cloudError instanceof Error ? cloudError.message : String(cloudError);
                const errorString = String(cloudError);
                if (errorMessage.includes("Authorization time out") ||
                    errorMessage.includes("authorization timeout") ||
                    errorString.includes("Authorization time out") ||
                    errorString.includes("authorization timeout")) {
                    await (0, authFailure_1.handleAuthorizationTimeoutShutdown)('getDevices');
                }
                else if (errorMessage.includes("invalid_grant") || errorString.includes("invalid_grant") || cloudError?.error === "invalid_grant") {
                    await (0, authFailure_1.handleInvalidGrantShutdown)('getDevices');
                }
                logger.error(`[daikin.ts] => Error retrieving devices from cloud: ${errorMessage}`);
                if (cloudError instanceof Error && cloudError.stack) {
                    logger.debug(`[daikin.ts] => Stack trace: ${cloudError.stack}`);
                }
                if (devices && devices.length > 0 && !force) {
                    logger.warn(`[daikin.ts] => Using cached devices due to cloud error`);
                    return mergeLocalDevices(devices);
                }
                const localFallback = await mergeLocalDevices([]);
                if (localFallback.length > 0) {
                    logger.warn(`[daikin.ts] => Cloud unavailable — continuing with ${localFallback.length} local device(s)`);
                    return localFallback;
                }
                throw cloudError;
            }
        }
        else {
            logger.debug(`[daikin.ts] => Using cache (${devices.length} device(s))`);
        }
        return mergeLocalDevices(devices || []);
    }
    catch (error) {
        logger.error(`[daikin.ts] => Critical error retrieving devices: ${error instanceof Error ? error.message : String(error)}`);
        if (error instanceof Error && error.stack) {
            logger.debug(`[daikin.ts] => Stack trace: ${error.stack}`);
        }
        throw error;
    }
}
async function disableDaikinWebSocket() {
    global.daikinClient?.disableWebSocket();
}
//# sourceMappingURL=daikin.js.map