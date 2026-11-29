import { SystemBridge } from "./gateway";
import type { DaikinCloudDevice } from "../daikin-cloud";
declare function initializeSystemBridge(devices: DaikinCloudDevice[]): Promise<void>;
declare function updateSystemBridge(rateLimitStatus?: any, devices?: DaikinCloudDevice[] | null, authorizationInfo?: {
    authorizationUrl?: string;
    authorizationRequest?: boolean;
    authorizationTimeout?: boolean;
}, existingBridge?: SystemBridge): Promise<void>;
declare function publishSystemBridge(systemBridge: SystemBridge): Promise<void>;
export { initializeSystemBridge, publishSystemBridge, updateSystemBridge, };
