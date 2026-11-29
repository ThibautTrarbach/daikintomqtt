/**
 * Fatal Onecta authentication errors: detection, token cleanup, system bridge flags
 * and graceful daemon shutdown.
 */

import fs from "fs";
import { getTokenFilePath } from "./tokenPaths";
import { AuthenticationError } from "./errorHandler";
import { beginShutdown, requestShutdown } from "./shutdown";
import { updateSystemBridge } from "./systemBridgePublisher";
import { setTimeout as sleep } from "timers/promises";

function errorTexts(error: unknown): string[] {
	return [error instanceof Error ? error.message : String(error), String(error)];
}

function isInvalidGrant(error: unknown): boolean {
	return (error as { error?: unknown })?.error === 'invalid_grant' || errorTexts(error).some((t) => t.includes('invalid_grant'));
}

function isAuthorizationTimeout(error: unknown): boolean {
	return errorTexts(error).some((t) => t.includes('Authorization time out') || t.includes('authorization timeout'));
}

function isAuthFailure(error: unknown): boolean {
	if (error instanceof AuthenticationError) {
		return true;
	}
	const message = error instanceof Error ? error.message : String(error);
	return /invalid_grant|not authenticated|unauthorized \(401\)|login failed|token refresh failed|token expired|authentication failed|registration completion failed|failed to get authorization code|failed to get oidc context|authorization error/i.test(message);
}

function failAuthStartup(message: string): never {
	logger.error(message);
	logger.error('[authFailure.ts] => Shutting down daemon due to authentication failure.');
	throw new AuthenticationError(message);
}

async function handleAuthorizationTimeoutShutdown(context: string, delayMs = 5000): Promise<never> {
	logger.error(`[authFailure.ts] => Authorization timeout detected in ${context}. Shutting down daemon.`);

	try {
		await updateSystemBridge(null, [], {
			authorizationTimeout: true
		});
		logger.info('[authFailure.ts] => System bridge updated with timeout state');
	} catch (bridgeError) {
		logger.debug(`[authFailure.ts] => Error updating system bridge: ${bridgeError instanceof Error ? bridgeError.message : String(bridgeError)}`);
	}

	// Shutting down earlier would make the bridge publish above a no-op
	beginShutdown();
	logger.error('[authFailure.ts] => Please restart DaikinToMQTT and try again.');
	// Let the retained system bridge state reach the broker before disconnecting
	await sleep(delayMs);
	await requestShutdown(1, `authorization timeout (${context})`);
	throw new AuthenticationError('Authorization timeout');
}

/**
 * Invalid refresh token: delete the token file, flag the system bridge so Jeedom
 * asks for a new authorization, then stop the daemon gracefully.
 */
async function handleInvalidGrantShutdown(context: string): Promise<never> {
	try {
		logger.error(`[authFailure.ts] => Invalid token detected (invalid_grant) in ${context}, deleting old token and shutting down`);
		const tokenPath = getTokenFilePath();

		if (fs.existsSync(tokenPath)) {
			fs.unlinkSync(tokenPath);
			logger.info(`[authFailure.ts] => Token file deleted: ${tokenPath}`);
		} else {
			logger.warn(`[authFailure.ts] => Token file does not exist: ${tokenPath}`);
		}

		try {
			await updateSystemBridge(null, [], {
				authorizationRequest: true,
				authorizationTimeout: false
			});
		} catch (bridgeError) {
			logger.debug(`[authFailure.ts] => Error updating system bridge: ${bridgeError instanceof Error ? bridgeError.message : String(bridgeError)}`);
		}

		logger.error('[authFailure.ts] => Token deleted. Shutting down daemon. Please restart the application to trigger a new authorization request.');
	} catch (deleteError) {
		logger.error(`[authFailure.ts] => Error deleting token: ${deleteError instanceof Error ? deleteError.message : String(deleteError)}`);
		logger.error(`[authFailure.ts] => Please manually delete the file: ${getTokenFilePath()}`);
	}

	await requestShutdown(1, `invalid_grant (${context})`);
	throw new AuthenticationError('invalid_grant');
}

export {
	failAuthStartup,
	handleAuthorizationTimeoutShutdown,
	handleInvalidGrantShutdown,
	isAuthFailure,
	isAuthorizationTimeout,
	isInvalidGrant,
};
