type ShutdownHandler = (code: number, reason: string) => Promise<void>;
declare function isShuttingDown(): boolean;
declare function beginShutdown(): void;
declare function setShutdownHandler(handler: ShutdownHandler): void;
declare function setProcessExit(exit: (code: number) => void): void;
declare function requestShutdown(code: number, reason: string): Promise<void>;
export { isShuttingDown, beginShutdown, requestShutdown, setShutdownHandler, setProcessExit, };
