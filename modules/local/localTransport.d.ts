import { DaikinCloudDevice } from '../../daikin-cloud';
import type { DeviceAccessMode, DeviceControlPath } from '../../types';
import type { LocalBinding, LocalDeviceRegistry } from './LocalDeviceRegistry';
import { LocalHttpClient, type LanKeyValue } from './LocalHttpClient';
import { type DiscoveredModule } from './discovery';
export interface DeviceLocalMeta {
    accessMode: DeviceAccessMode;
    controlPath: DeviceControlPath;
    ip?: string;
    lastControl?: LanKeyValue;
    localOnly: boolean;
    caps?: LanKeyValue;
    energyRefreshedAt?: number;
    clockChecked?: boolean;
}
type LanTransportClient = Pick<LocalHttpClient, 'getControlInfo' | 'getSensorInfo' | 'setControlInfo' | 'getModelInfo' | 'setSpecialMode' | 'getDemandControl' | 'setDemandControl' | 'getDayPowerEx' | 'getWeekPowerEx' | 'getYearPowerEx' | 'syncClockIfUnset'>;
export declare function getDeviceLocalMeta(device: DaikinCloudDevice): DeviceLocalMeta | undefined;
export declare function setDeviceLocalMeta(device: DaikinCloudDevice, meta: DeviceLocalMeta): void;
export declare function hasLocalTransport(device: DaikinCloudDevice): boolean;
export declare function mergeDeviceLists(...lists: DaikinCloudDevice[][]): DaikinCloudDevice[];
export declare function shouldTryLan(device: DaikinCloudDevice): boolean;
export declare function createLocalOnlyDevice(ip: string, client: LocalHttpClient, cloudStub: {
    requestResource: (...args: any[]) => Promise<any>;
}): Promise<{
    device: DaikinCloudDevice;
    binding: LocalBinding;
}>;
export declare function updateDeviceFromLan(device: DaikinCloudDevice): Promise<void>;
export declare function refreshDevicePreferLan(device: DaikinCloudDevice, reason?: string): Promise<boolean>;
export declare function attachLocalTransport(device: DaikinCloudDevice, client: LanTransportClient, binding: LocalBinding, probeIntervalMs?: number): void;
export declare function attachLocalToCloudDevices(devices: DaikinCloudDevice[], registry: LocalDeviceRegistry): Promise<void>;
export declare function runLanDiscoveryIfDue(registry: LocalDeviceRegistry, addUnknownModules: boolean, discover?: () => Promise<DiscoveredModule[]>): Promise<void>;
export declare function loadLocalOnlyDevices(registry: LocalDeviceRegistry): Promise<DaikinCloudDevice[]>;
export {};
