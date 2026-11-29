import type { DaikinCloudDevice } from "../daikin-cloud";
import type { Gateways } from "../types";
declare function clearGatewayCache(): void;
declare function deleteGatewayCacheEntry(deviceId: string): void;
declare function pruneGatewayCache(keepIds: Set<string>): void;
declare function detectGatewayModel(devices: DaikinCloudDevice): string | undefined;
declare function getModels(devices: DaikinCloudDevice): Gateways;
export { clearGatewayCache, deleteGatewayCacheEntry, detectGatewayModel, getModels, pruneGatewayCache, };
