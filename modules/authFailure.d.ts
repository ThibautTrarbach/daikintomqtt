declare function isAuthFailure(error: unknown): boolean;
declare function failAuthStartup(message: string): never;
declare function handleAuthorizationTimeoutShutdown(context: string): Promise<never>;
declare function handleInvalidGrantShutdown(context: string): Promise<never>;
export { failAuthStartup, handleAuthorizationTimeoutShutdown, handleInvalidGrantShutdown, isAuthFailure, };
