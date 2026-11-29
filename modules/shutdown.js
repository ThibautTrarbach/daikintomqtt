"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isShuttingDown = isShuttingDown;
exports.beginShutdown = beginShutdown;
exports.requestShutdown = requestShutdown;
exports.setShutdownHandler = setShutdownHandler;
exports.setProcessExit = setProcessExit;
let shuttingDown = false;
let shutdownHandler = null;
let processExit = (code) => process.exit(code);
let inFlight = null;
function isShuttingDown() {
    return shuttingDown;
}
function beginShutdown() {
    shuttingDown = true;
}
function setShutdownHandler(handler) {
    shutdownHandler = handler;
}
function setProcessExit(exit) {
    processExit = exit;
}
function requestShutdown(code, reason) {
    if (inFlight) {
        return inFlight;
    }
    beginShutdown();
    const run = async () => {
        try {
            if (shutdownHandler) {
                await shutdownHandler(code, reason);
            }
        }
        catch (err) {
            global.logger?.error(`[shutdown.ts] => Graceful shutdown failed (${reason}): ${err instanceof Error ? err.message : String(err)}`);
        }
        processExit(code);
    };
    const pending = run().finally(() => {
        inFlight = null;
    });
    inFlight = pending;
    return pending;
}
//# sourceMappingURL=shutdown.js.map