"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.localBroadcastAddresses = localBroadcastAddresses;
exports.discoverLanModules = discoverLanModules;
const dgram = __importStar(require("node:dgram"));
const node_net_1 = require("node:net");
const node_os_1 = require("node:os");
const LocalHttpClient_1 = require("./LocalHttpClient");
const DISCOVERY_MESSAGE = 'DAIKIN_UDP/common/basic_info';
const DEFAULT_LISTEN_PORT = 30000;
const DEFAULT_TARGET_PORT = 30050;
function localBroadcastAddresses() {
    const out = new Set(['255.255.255.255']);
    for (const addrs of Object.values((0, node_os_1.networkInterfaces)())) {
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
function discoverLanModules(options = {}) {
    const timeoutMs = options.timeoutMs ?? 2000;
    const targetPort = options.targetPort ?? DEFAULT_TARGET_PORT;
    const found = new Map();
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
            let info;
            try {
                info = (0, LocalHttpClient_1.parseLanResponse)(msg.toString('utf8'));
            }
            catch {
                return;
            }
            if (!(0, LocalHttpClient_1.isLanResponseOk)(info) || !info.mac || !(0, node_net_1.isIPv4)(rinfo.address) || info.protocol === 'DGC') {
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
//# sourceMappingURL=discovery.js.map