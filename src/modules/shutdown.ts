type ShutdownHandler = (code: number, reason: string) => Promise<void>;

let shuttingDown = false;
let shutdownHandler: ShutdownHandler | null = null;
let processExit: (code: number) => void = (code) => process.exit(code);
let inFlight: Promise<void> | null = null;

function isShuttingDown(): boolean {
	return shuttingDown;
}

function beginShutdown(): void {
	shuttingDown = true;
}

/** Registered by main.ts: stops timers, cron, WebSocket and disconnects MQTT cleanly. */
function setShutdownHandler(handler: ShutdownHandler): void {
	shutdownHandler = handler;
}

/** Override the final exit (tests). */
function setProcessExit(exit: (code: number) => void): void {
	processExit = exit;
}

/**
 * Single exit path for the daemon: runs the graceful handler (if registered) once,
 * then exits with `code`. Concurrent calls share the first request.
 */
function requestShutdown(code: number, reason: string): Promise<void> {
	if (inFlight) {
		return inFlight;
	}
	beginShutdown();
	const run = async (): Promise<void> => {
		try {
			if (shutdownHandler) {
				await shutdownHandler(code, reason);
			}
		} catch (err) {
			global.logger?.error(
				`[shutdown.ts] => Graceful shutdown failed (${reason}): ${err instanceof Error ? err.message : String(err)}`,
			);
		}
		processExit(code);
	};
	// .finally is always async, so inFlight is cleared only after it has been assigned
	const pending = run().finally(() => {
		inFlight = null;
	});
	inFlight = pending;
	return pending;
}

export {
	isShuttingDown,
	beginShutdown,
	requestShutdown,
	setShutdownHandler,
	setProcessExit,
};
