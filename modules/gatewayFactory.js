"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.clearGatewayCache = clearGatewayCache;
exports.deleteGatewayCacheEntry = deleteGatewayCacheEntry;
exports.detectGatewayModel = detectGatewayModel;
exports.getModels = getModels;
exports.pruneGatewayCache = pruneGatewayCache;
const gateway_1 = require("./gateway");
const converter_1 = require("./converter");
const gatewayCache = new Map();
function clearGatewayCache() {
    gatewayCache.clear();
}
function deleteGatewayCacheEntry(deviceId) {
    gatewayCache.delete(deviceId);
}
function pruneGatewayCache(keepIds) {
    for (const cachedId of gatewayCache.keys()) {
        if (!keepIds.has(cachedId)) {
            gatewayCache.delete(cachedId);
        }
    }
}
function detectGatewayModel(devices) {
    try {
        const gatewayModelInfo = devices.getData('gateway', 'modelInfo', null);
        if (gatewayModelInfo !== null && gatewayModelInfo !== undefined) {
            return gatewayModelInfo.value;
        }
        const zeroModelInfo = devices.getData('0', 'modelInfo', null);
        if (zeroModelInfo !== null && zeroModelInfo !== undefined) {
            return zeroModelInfo.value;
        }
    }
    catch (error) {
        logger.warn(`[gatewayFactory.ts] => Error retrieving modelInfo: ${error instanceof Error ? error.message : String(error)}`);
    }
    return undefined;
}
function createStaticGatewayInstance(devices, model) {
    switch (model) {
        case 'BRP069C4x':
            return new gateway_1.BRP069C4x(devices);
        case 'BRP069A62':
            return new gateway_1.BRP069A62(devices);
        case 'BRP069A78':
            return new gateway_1.BRP069A78(devices);
        case 'BRP069B4x':
            return new gateway_1.BRP069B4x(devices);
        case 'BRP069A4x':
            return new gateway_1.BRP069A4x(devices);
        case 'BRP069A61':
            return new gateway_1.BRP069A61(devices);
        case 'BRP069C41':
            return new gateway_1.BRP069C41(devices);
        case 'BRP069C8x':
            return new gateway_1.BRP069C8x(devices);
        default:
            return undefined;
    }
}
function instantiateGateway(devices) {
    const deviceId = devices.getId();
    const gatewayModelRaw = detectGatewayModel(devices);
    const gatewayModelResolved = gatewayModelRaw ? (0, gateway_1.resolveGatewayModel)(gatewayModelRaw) : null;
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
        const dynamicGateway = new gateway_1.DynamicGateway(devices);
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
        gateway: new gateway_1.UnsupportedGateway(devices),
        supportStatus: 'unsupported',
        cacheKey: 'UnsupportedGateway',
        gatewayModelRaw,
        gatewayModelResolved: gatewayModelResolved,
    };
}
function getModels(devices) {
    try {
        if (!devices) {
            throw new Error('Device null or undefined in getModels');
        }
        const deviceId = devices.getId();
        const gatewayModelRaw = detectGatewayModel(devices);
        let cacheKey;
        if (!gatewayModelRaw) {
            if (config.system?.dynamicFallback === false) {
                logger.warn(`[gatewayFactory.ts] => No modelInfo found for device ${deviceId}`);
            }
            cacheKey = config.system?.dynamicFallback === false ? 'UnsupportedGateway' : 'DynamicGateway';
        }
        else {
            const resolved = (0, gateway_1.resolveGatewayModel)(gatewayModelRaw);
            cacheKey = resolved ?? (config.system?.dynamicFallback === false ? 'UnsupportedGateway' : 'DynamicGateway');
            logger.debug(`[gatewayFactory.ts] => Model detected: ${gatewayModelRaw} (resolved: ${resolved ?? 'dynamic'}) for device ${deviceId}`);
        }
        const cached = gatewayCache.get(deviceId);
        if (cached && cached.model === cacheKey) {
            (0, gateway_1.convertDaikinDevice)(devices, cached.gateway);
            const supportCommandsChanged = (0, gateway_1.enrichDeviceSupport)(devices, cached.gateway, {
                supportStatus: cached.supportStatus,
                gatewayModelRaw: cached.gatewayModelRaw,
                gatewayModelResolved: cached.gatewayModelResolved,
            });
            if (supportCommandsChanged && config.integration?.jeedom) {
                void (0, converter_1.makeDefineFile)(cached.gateway, devices);
            }
            return cached.gateway;
        }
        const { gateway, supportStatus, cacheKey: instanceKey, gatewayModelResolved } = instantiateGateway(devices);
        const supportCommandsChanged = (0, gateway_1.enrichDeviceSupport)(devices, gateway, {
            supportStatus,
            gatewayModelRaw,
            gatewayModelResolved,
        });
        if (supportCommandsChanged && config.integration?.jeedom) {
            void (0, converter_1.makeDefineFile)(gateway, devices);
        }
        gatewayCache.set(deviceId, {
            model: instanceKey,
            gateway,
            supportStatus,
            gatewayModelRaw,
            gatewayModelResolved,
        });
        return gateway;
    }
    catch (error) {
        logger.error(`[gatewayFactory.ts] => Critical error in getModels: ${error instanceof Error ? error.message : String(error)}`);
        if (error instanceof Error && error.stack) {
            logger.debug(`[gatewayFactory.ts] => Stack trace: ${error.stack}`);
        }
        if (devices) {
            const fallback = new gateway_1.UnsupportedGateway(devices);
            const supportCommandsChanged = (0, gateway_1.enrichDeviceSupport)(devices, fallback, { supportStatus: 'unsupported' });
            if (supportCommandsChanged && config.integration?.jeedom) {
                void (0, converter_1.makeDefineFile)(fallback, devices);
            }
            return fallback;
        }
        throw error;
    }
}
//# sourceMappingURL=gatewayFactory.js.map