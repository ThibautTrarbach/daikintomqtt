import { type LanKeyValue } from './LocalHttpClient';
export interface DiscoveredModule {
    ip: string;
    mac: string;
    info: LanKeyValue;
}
export interface DiscoveryOptions {
    timeoutMs?: number;
    broadcastAddresses?: string[];
    targetPort?: number;
    listenPort?: number;
}
export declare function localBroadcastAddresses(): string[];
export declare function discoverLanModules(options?: DiscoveryOptions): Promise<DiscoveredModule[]>;
