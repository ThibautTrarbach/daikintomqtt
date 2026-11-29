import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';

const PRIVATE_IPV4 = [
	/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/,
	/^192\.168\.\d{1,3}\.\d{1,3}$/,
	/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/,
	/^169\.254\.\d{1,3}\.\d{1,3}$/,
];

function isIPv4(info: NetworkInterfaceInfo): boolean {
	// Node 18.0–18.3 reported family as a number
	return info.family === 'IPv4' || (info.family as unknown) === 4;
}

/**
 * First private, non-loopback IPv4 of the host (first one per interface, interfaces in OS order),
 * or 127.0.0.1. Drop-in replacement for `ip.address('public')` from the abandoned `ip` package
 * (which, despite its name, filtered on private addresses).
 */
export function resolveLanIPv4Address(
	interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string {
	for (const infos of Object.values(interfaces)) {
		const match = (infos ?? []).find(
			(info) =>
				isIPv4(info) &&
				!info.address.startsWith('127.') &&
				PRIVATE_IPV4.some((re) => re.test(info.address)),
		);
		if (match) {
			return match.address;
		}
	}
	return '127.0.0.1';
}
