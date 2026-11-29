"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveLanIPv4Address = resolveLanIPv4Address;
const node_os_1 = require("node:os");
const PRIVATE_IPV4 = [
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/,
    /^192\.168\.\d{1,3}\.\d{1,3}$/,
    /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/,
    /^169\.254\.\d{1,3}\.\d{1,3}$/,
];
function isIPv4(info) {
    return info.family === 'IPv4' || info.family === 4;
}
function resolveLanIPv4Address(interfaces = (0, node_os_1.networkInterfaces)()) {
    for (const infos of Object.values(interfaces)) {
        const match = (infos ?? []).find((info) => isIPv4(info) &&
            !info.address.startsWith('127.') &&
            PRIVATE_IPV4.some((re) => re.test(info.address)));
        if (match) {
            return match.address;
        }
    }
    return '127.0.0.1';
}
//# sourceMappingURL=lan-address.js.map