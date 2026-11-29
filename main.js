"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const modules_1 = require("./modules");
const cron_1 = require("./modules/cron");
const actionRefresh_1 = require("./modules/actionRefresh");
const cron_2 = require("./modules/cron");
const daikin_1 = require("./modules/daikin");
const mqttLifecycle_1 = require("./modules/mqttLifecycle");
const shutdown_1 = require("./modules/shutdown");
const authFailure_1 = require("./modules/authFailure");
const paths_1 = require("./modules/paths");
const memoryCache_1 = require("./modules/memoryCache");
(async () => {
    try {
        global.cache = (0, memoryCache_1.createMemoryCache)();
        global.datadir = process.env.STORE_DIR || process.cwd() + "/config";
        global.logger = (0, modules_1.loadLogger)();
        global.logger.debug("[main.ts] => Cache initialized");
        global.logger.debug(`[main.ts] => Data directory: ${global.datadir}`);
        (0, paths_1.cleanupLegacyNewConfigDir)();
        (0, shutdown_1.setShutdownHandler)(async (code, reason) => {
            global.logger.info(`[main.ts] => Shutting down (${reason}, exit code ${code})...`);
            (0, actionRefresh_1.clearPostActionTimer)();
            (0, modules_1.clearPendingCommands)();
            (0, modules_1.clearGatewayCache)();
            (0, cron_2.pausePolling)();
            (0, cron_1.stopCronTasks)();
            try {
                await (0, daikin_1.disableDaikinWebSocket)();
            }
            catch (e) {
                global.logger.debug(`[main.ts] => WebSocket shutdown: ${e instanceof Error ? e.message : String(e)}`);
            }
            try {
                await (0, mqttLifecycle_1.disconnectMqttClient)(true);
            }
            catch (e) {
                global.logger.debug(`[main.ts] => MQTT shutdown: ${e instanceof Error ? e.message : String(e)}`);
            }
        });
        process.on('SIGINT', () => { void (0, shutdown_1.requestShutdown)(0, 'SIGINT'); });
        process.on('SIGTERM', () => { void (0, shutdown_1.requestShutdown)(0, 'SIGTERM'); });
        process.on('unhandledRejection', (reason) => {
            const message = reason instanceof Error ? reason.message : String(reason);
            if ((0, shutdown_1.isShuttingDown)() && message.includes('client disconnecting')) {
                global.logger.debug(`[main.ts] => Ignored unhandled rejection during shutdown: ${message}`);
                return;
            }
            global.logger.error(`[main.ts] => Unhandled rejection: ${message}`);
            if (reason instanceof Error && reason.stack) {
                global.logger.debug(`[main.ts] => Stack trace: ${reason.stack}`);
            }
        });
        global.logger.info("[main.ts] => Starting DaikinToMQTT");
        global.logger.info("[main.ts] => Loading configuration");
        await (0, modules_1.loadGlobalConfig)();
        global.logger.info("[main.ts] => Connecting to MQTT broker");
        await (0, modules_1.loadMQTTClient)();
        global.logger.info("[main.ts] => Cleaning stale retained MQTT topics");
        await (0, modules_1.cleanStaleMqttTopics)();
        global.logger.info("[main.ts] => Connecting to Daikin API");
        await (0, modules_1.loadDaikinAPI)();
        global.logger.info("[main.ts] => Starting Daikin API");
        await (0, modules_1.startDaikinAPI)();
        global.logger.info("[main.ts] => Loading polling system");
        await (0, cron_1.loadCron)();
        global.logger.info("[main.ts] => DaikinToMQTT started successfully!");
    }
    catch (error) {
        if (!global.logger) {
            console.error(`[main.ts] => Critical error before logger initialization: ${error instanceof Error ? error.message : String(error)}`);
        }
        else {
            global.logger.error(`[main.ts] => Error during startup: ${error instanceof Error ? error.message : String(error)}`);
            if (error instanceof Error && error.stack) {
                global.logger.debug(`[main.ts] => Stack trace: ${error.stack}`);
            }
        }
        throw error;
    }
})().catch(async (error) => {
    const log = global.logger || {
        error: (msg) => console.error(msg),
        info: (msg) => console.log(msg),
        warn: (msg) => console.warn(msg),
        debug: (msg) => console.log(msg)
    };
    log.error(`[main.ts] => Unhandled error during startup: ${error instanceof Error ? error.message : String(error)}`);
    if (error instanceof Error && error.stack) {
        log.debug(`[main.ts] => Stack trace: ${error.stack}`);
    }
    if ((0, authFailure_1.isInvalidGrant)(error)) {
        await (0, authFailure_1.handleInvalidGrantShutdown)('startup').catch(() => { });
    }
    else if ((0, authFailure_1.isAuthorizationTimeout)(error)) {
        await (0, authFailure_1.handleAuthorizationTimeoutShutdown)('startup').catch(() => { });
    }
    else {
        log.error(`[main.ts] => Unhandled error: ${error instanceof Error ? error.message : String(error)}`);
        if (error && typeof error === 'object') {
            Object.keys(error).forEach(key => {
                if (key !== 'message' && key !== 'stack') {
                    log.debug(`[main.ts] => ${key}: ${JSON.stringify(error[key])}`);
                }
            });
        }
        await (0, shutdown_1.requestShutdown)(1, 'startup error');
    }
});
//# sourceMappingURL=main.js.map