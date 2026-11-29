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
Object.defineProperty(exports, "__esModule", { value: true });
exports.initializeSystemBridge = initializeSystemBridge;
exports.publishSystemBridge = publishSystemBridge;
exports.updateSystemBridge = updateSystemBridge;
const gateway_1 = require("./gateway");
const converter_1 = require("./converter");
const mqtt_1 = require("./mqtt");
const instanceId_1 = require("./instanceId");
const requestBudget_1 = require("./requestBudget");
const shutdown_1 = require("./shutdown");
const gatewayFactory_1 = require("./gatewayFactory");
async function initializeSystemBridge(devices) {
    const systemBridge = new gateway_1.SystemBridge();
    systemBridge.device.id = instanceId_1.INSTANCE_ID;
    systemBridge.device.serialNumber = instanceId_1.INSTANCE_ID;
    await updateSystemBridge(null, devices, undefined, systemBridge);
}
async function updateSystemBridge(rateLimitStatus, devices, authorizationInfo, existingBridge) {
    const systemBridge = existingBridge || new gateway_1.SystemBridge();
    if (!existingBridge) {
        systemBridge.device.id = instanceId_1.INSTANCE_ID;
        systemBridge.device.serialNumber = instanceId_1.INSTANCE_ID;
    }
    if (rateLimitStatus) {
        systemBridge.rateLimitMinute = rateLimitStatus.limitMinute;
        systemBridge.rateRemainingMinute = rateLimitStatus.remainingMinute;
        systemBridge.rateLimitDay = rateLimitStatus.limitDay;
        systemBridge.rateRemainingDay = rateLimitStatus.remainingDay;
    }
    else {
        const [limitMinute, remainingMinute, limitDay, remainingDay] = await Promise.all([
            cache.get('rate/limitMinute'),
            cache.get('rate/remainingMinute'),
            cache.get('rate/limitDay'),
            cache.get('rate/remainingDay')
        ]);
        if (limitMinute !== undefined)
            systemBridge.rateLimitMinute = Number(limitMinute);
        if (remainingMinute !== undefined)
            systemBridge.rateRemainingMinute = Number(remainingMinute);
        if (limitDay !== undefined)
            systemBridge.rateLimitDay = Number(limitDay);
        if (remainingDay !== undefined)
            systemBridge.rateRemainingDay = Number(remainingDay);
    }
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
    }
    else {
        const [authUrl, authRequest, authTimeout] = await Promise.all([
            cache.get('authorizationUrl'),
            cache.get('authorizationRequest'),
            cache.get('authorizationTimeout')
        ]);
        if (authUrl !== undefined)
            systemBridge.authorizationUrl = String(authUrl);
        if (authRequest !== undefined)
            systemBridge.authorizationRequest = Boolean(authRequest);
        if (authTimeout !== undefined)
            systemBridge.authorizationTimeout = Boolean(authTimeout);
    }
    const authPending = authorizationInfo?.authorizationRequest === true
        || authorizationInfo?.authorizationTimeout === true;
    const cachedAuthRequest = authPending ? true : Boolean(await cache.get('authorizationRequest'));
    const skipDeviceFetch = authPending || cachedAuthRequest;
    if (devices === null || devices === undefined) {
        if (skipDeviceFetch) {
            devices = [];
        }
        else {
            try {
                const cachedDevices = await cache.get('devices');
                if (cachedDevices && Array.isArray(cachedDevices) && cachedDevices.length > 0) {
                    devices = cachedDevices;
                }
                else {
                    if (global.daikinClient) {
                        try {
                            const { getDevices } = await Promise.resolve().then(() => __importStar(require("./daikin")));
                            devices = await getDevices(false, "system_bridge_auto_update");
                        }
                        catch (getDevicesError) {
                            logger.debug(`[systemBridgePublisher.ts] => Could not retrieve devices for system bridge update: ${getDevicesError instanceof Error ? getDevicesError.message : String(getDevicesError)}`);
                            devices = [];
                        }
                    }
                    else {
                        devices = [];
                    }
                }
            }
            catch (error) {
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
                    const gateway = (0, gatewayFactory_1.getModels)(dev);
                    const deviceInfo = gateway._device;
                    return {
                        id: dev.getId(),
                        model: modelInfo,
                        name: dev.getData('climateControl', 'name', null)?.value || dev.getId(),
                        supportStatus: deviceInfo?.supportStatus ?? 'unknown',
                        configCoverage: deviceInfo?.configCoverage ?? 'unknown',
                    };
                }
                catch (devError) {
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
        }
        catch (mapError) {
            logger.debug(`[systemBridgePublisher.ts] => Error mapping devices info: ${mapError instanceof Error ? mapError.message : String(mapError)}`);
            systemBridge.modulesCount = 0;
            systemBridge.modulesList = "[]";
        }
    }
    else {
        systemBridge.modulesCount = 0;
        systemBridge.modulesList = "[]";
    }
    systemBridge.unsupportedModulesCount = 0;
    systemBridge.unsupportedModulesList = '[]';
    systemBridge.apiBudgetStatus = await (0, requestBudget_1.getBudgetStatus)();
    systemBridge.skippedRefreshCount = await (0, requestBudget_1.getSkippedRefreshCount)();
    systemBridge.authMode = (0, requestBudget_1.getConfiguredAuthMode)();
    systemBridge.dailyQuotaLimit = (0, requestBudget_1.getDefaultDailyQuotaLimit)();
    systemBridge.webSocketConnected = global.daikinClient?.isWebSocketConnected?.() ?? Boolean(await cache.get('ws/connected'));
    const { getNextPollingAt } = await Promise.resolve().then(() => __importStar(require('./cron')));
    systemBridge.nextPollingAt = getNextPollingAt();
    await publishSystemBridge(systemBridge);
}
async function publishSystemBridge(systemBridge) {
    try {
        if (config.integration?.jeedom) {
            await (0, converter_1.makeDefineFile)(systemBridge, null);
        }
        await (0, mqtt_1.publishToMQTT)(instanceId_1.INSTANCE_ID, JSON.stringify(systemBridge));
    }
    catch (error) {
        if ((0, shutdown_1.isShuttingDown)()) {
            logger.debug(`[systemBridgePublisher.ts] => Skipping system bridge publish during shutdown`);
            return;
        }
        throw error;
    }
}
//# sourceMappingURL=systemBridgePublisher.js.map