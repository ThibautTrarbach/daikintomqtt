/**
 * Unit tests for the OIDC callback host address resolution (replacement of `ip.address('public')`).
 * Run: npx ts-node test/unit/lanAddress.test.ts
 */

import * as assert from 'node:assert/strict';
import type { NetworkInterfaceInfo } from 'node:os';
import { resolveLanIPv4Address } from '../../src/daikin-cloud/onecta/lan-address';

function nic(address: string, family: 'IPv4' | 'IPv6' | number = 'IPv4', internal = false): NetworkInterfaceInfo {
	return { address, family, internal, netmask: '', mac: '', cidr: null } as unknown as NetworkInterfaceInfo;
}

// First private IPv4 (same as ip.address('public'), which filters with isPrivate)
assert.equal(
	resolveLanIPv4Address({
		lo: [nic('127.0.0.1', 'IPv4', true), nic('::1', 'IPv6', true)],
		eth0: [nic('fe80::1', 'IPv6'), nic('192.168.1.20')],
	}),
	'192.168.1.20',
	'picks the private LAN IPv4',
);

// Public addresses are skipped, 10/8 and 172.16/12 are private
assert.equal(
	resolveLanIPv4Address({ wan: [nic('82.64.1.2')], docker0: [nic('172.17.0.1')] }),
	'172.17.0.1',
	'skips public IPv4, accepts 172.16/12',
);
assert.equal(resolveLanIPv4Address({ eth0: [nic('10.0.0.5')] }), '10.0.0.5', 'accepts 10/8');
assert.equal(resolveLanIPv4Address({ eth0: [nic('172.32.0.1')] }), '127.0.0.1', '172.32 is not private');

// Numeric family (Node 18.0–18.3)
assert.equal(resolveLanIPv4Address({ eth0: [nic('192.168.0.9', 4)] }), '192.168.0.9', 'numeric family 4');

// Nothing usable → loopback
assert.equal(resolveLanIPv4Address({ lo: [nic('127.0.0.1', 'IPv4', true)] }), '127.0.0.1', 'fallback loopback');
assert.equal(resolveLanIPv4Address({}), '127.0.0.1', 'no interface → loopback');

console.log('lanAddress.test.ts: all tests passed');
