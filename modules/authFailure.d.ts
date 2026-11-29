declare function isInvalidGrant(error: unknown): boolean;
declare function isAuthorizationTimeout(error: unknown): boolean;
declare function isAuthFailure(error: unknown): boolean;
declare function failAuthStartup(message: string): never;
declare function handleAuthorizationTimeoutShutdown(context: string, delayMs?: number): Promise<never>;
declare function handleInvalidGrantShutdown(context: string): Promise<never>;
export { failAuthStartup, handleAuthorizationTimeoutShutdown, handleInvalidGrantShutdown, isAuthFailure, isAuthorizationTimeout, isInvalidGrant, };
