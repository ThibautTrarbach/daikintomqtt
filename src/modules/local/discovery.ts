/**
 * UDP discovery of Online Controller modules: broadcast "DAIKIN_UDP/common/basic_info" to :30050,
 * modules answer a basic_info body (with `mac`) to the sender (same protocol as pydaikin / daikin-controller).
 */

import * as dgram from 'node:dgram';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { isLanResponseOk, parseLanResponse, type LanKeyValue } from './LocalHttpClient';

const DISCOVERY_MESSAGE = 'DAIKIN_UDP/common/basic_info';
/** Some firmwares only answer to source port 30000 (pydaikin binds it too). */
const DEFAULT_LISTEN_PORT = 30000;
const DEFAULT_TARGET_PORT = 30050;

export interface DiscoveredModule {
	ip: string;
	mac: string;
	info: LanKeyValue;
}

export interface DiscoveryOptions {
	timeoutMs?: number;
	/** default: directed broadcast of each non-internal IPv4 interface + 255.255.255.255 */
	broadcastAddresses?: string[];
	targetPort?: number;
	listenPort?: number;
}

/** Directed broadcast of each IPv4 interface (255.255.255.255 alone only leaves by the default route). */
export function localBroadcastAddresses(): string[] {
	const out = new Set<string>(['255.255.255.255']);
	for (const addrs of Object.values(networkInterfaces())) {
		for (const a of addrs ?? []) {
			if (a.family !== 'IPv4' || a.internal) {
				continue;
			}
			const ip = a.address.split('.').map(Number);
			const mask = a.netmask.split('.').map(Number);
			out.add(ip.map((b, i) => (b | (~mask[i] & 255))).join('.'));
		}
	}
	return Array.from(out);
}

/**
 * Broadcast and collect answers for timeoutMs. Never throws: a bind/send failure (port taken,
 * no broadcast in a Docker bridge network) logs a warning and returns what was found.
 * Onecta-generation adapters (`protocol=DGC`) answer too but have no classic HTTP API: skipped.
 */
export function discoverLanModules(options: DiscoveryOptions = {}): Promise<DiscoveredModule[]> {
	const timeoutMs = options.timeoutMs ?? 2000;
	const targetPort = options.targetPort ?? DEFAULT_TARGET_PORT;
	const found = new Map<string, DiscoveredModule>();

	return new Promise((resolve) => {
		const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
		let done = false;
		const finish = () => {
			if (done) {
				return;
			}
			done = true;
			clearTimeout(timer);
			socket.close();
			resolve(Array.from(found.values()));
		};
		const timer = setTimeout(finish, timeoutMs);

		socket.on('error', (err) => {
			logger.warn(`[discovery.ts] => LAN discovery failed: ${err.message}`);
			finish();
		});
		socket.on('message', (msg, rinfo) => {
			let info: LanKeyValue;
			try {
				info = parseLanResponse(msg.toString('utf8'));
			} catch {
				return;
			}
			if (!isLanResponseOk(info) || !info.mac || !isIPv4(rinfo.address) || info.protocol === 'DGC') {
				return;
			}
			found.set(info.mac, { ip: rinfo.address, mac: info.mac, info });
		});
		socket.bind(options.listenPort ?? DEFAULT_LISTEN_PORT, () => {
			socket.setBroadcast(true);
			const message = Buffer.from(DISCOVERY_MESSAGE);
			for (const address of options.broadcastAddresses ?? localBroadcastAddresses()) {
				socket.send(message, targetPort, address, (err) => {
					if (err) {
						logger.debug(`[discovery.ts] => Discovery send to ${address} failed: ${err.message}`);
					}
				});
			}
		});
	});
}
