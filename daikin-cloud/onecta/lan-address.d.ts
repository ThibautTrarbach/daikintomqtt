import { type NetworkInterfaceInfo } from 'node:os';
export declare function resolveLanIPv4Address(interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]>): string;
