"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.failAuthStartup = failAuthStartup;
exports.handleAuthorizationTimeoutShutdown = handleAuthorizationTimeoutShutdown;
exports.handleInvalidGrantShutdown = handleInvalidGrantShutdown;
exports.isAuthFailure = isAuthFailure;
exports.isAuthorizationTimeout = isAuthorizationTimeout;
exports.isInvalidGrant = isInvalidGrant;
const fs_1 = __importDefault(require("fs"));
const tokenPaths_1 = require("./tokenPaths");
const errorHandler_1 = require("./errorHandler");
const shutdown_1 = require("./shutdown");
const systemBridgePublisher_1 = require("./systemBridgePublisher");
const promises_1 = require("timers/promises");
function errorTexts(error) {
    return [error instanceof Error ? error.message : String(error), String(error)];
}
function isInvalidGrant(error) {
    return error?.error === 'invalid_grant' || errorTexts(error).some((t) => t.includes('invalid_grant'));
}
function isAuthorizationTimeout(error) {
    return errorTexts(error).some((t) => t.includes('Authorization time out') || t.includes('authorization timeout'));
}
function isAuthFailure(error) {
    if (error instanceof errorHandler_1.AuthenticationError) {
        return true;
    }
    const message = error instanceof Error ? error.message : String(error);
    return /invalid_grant|not authenticated|unauthorized \(401\)|login failed|token refresh failed|token expired|authentication failed|registration completion failed|failed to get authorization code|failed to get oidc context|authorization error/i.test(message);
}
function failAuthStartup(message) {
    logger.error(message);
    logger.error('[authFailure.ts] => Shutting down daemon due to authentication failure.');
    throw new errorHandler_1.AuthenticationError(message);
}
async function handleAuthorizationTimeoutShutdown(context, delayMs = 5000) {
    logger.error(`[authFailure.ts] => Authorization timeout detected in ${context}. Shutting down daemon.`);
    try {
        await (0, systemBridgePublisher_1.updateSystemBridge)(null, [], {
            authorizationTimeout: true
        });
        logger.info('[authFailure.ts] => System bridge updated with timeout state');
    }
    catch (bridgeError) {
        logger.debug(`[authFailure.ts] => Error updating system bridge: ${bridgeError instanceof Error ? bridgeError.message : String(bridgeError)}`);
    }
    (0, shutdown_1.beginShutdown)();
    logger.error('[authFailure.ts] => Please restart DaikinToMQTT and try again.');
    await (0, promises_1.setTimeout)(delayMs);
    await (0, shutdown_1.requestShutdown)(1, `authorization timeout (${context})`);
    throw new errorHandler_1.AuthenticationError('Authorization timeout');
}
async function handleInvalidGrantShutdown(context) {
    try {
        logger.error(`[authFailure.ts] => Invalid token detected (invalid_grant) in ${context}, deleting old token and shutting down`);
        const tokenPath = (0, tokenPaths_1.getTokenFilePath)();
        if (fs_1.default.existsSync(tokenPath)) {
            fs_1.default.unlinkSync(tokenPath);
            logger.info(`[authFailure.ts] => Token file deleted: ${tokenPath}`);
        }
        else {
            logger.warn(`[authFailure.ts] => Token file does not exist: ${tokenPath}`);
        }
        try {
            await (0, systemBridgePublisher_1.updateSystemBridge)(null, [], {
                authorizationRequest: true,
                authorizationTimeout: false
            });
        }
        catch (bridgeError) {
            logger.debug(`[authFailure.ts] => Error updating system bridge: ${bridgeError instanceof Error ? bridgeError.message : String(bridgeError)}`);
        }
        logger.error('[authFailure.ts] => Token deleted. Shutting down daemon. Please restart the application to trigger a new authorization request.');
    }
    catch (deleteError) {
        logger.error(`[authFailure.ts] => Error deleting token: ${deleteError instanceof Error ? deleteError.message : String(deleteError)}`);
        logger.error(`[authFailure.ts] => Please manually delete the file: ${(0, tokenPaths_1.getTokenFilePath)()}`);
    }
    await (0, shutdown_1.requestShutdown)(1, `invalid_grant (${context})`);
    throw new errorHandler_1.AuthenticationError('invalid_grant');
}
//# sourceMappingURL=authFailure.js.map