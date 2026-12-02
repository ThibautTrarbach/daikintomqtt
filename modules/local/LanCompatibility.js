"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeGatewayModel = normalizeGatewayModel;
exports.isLanCompatibleModel = isLanCompatibleModel;
exports.listLanCompatibleModels = listLanCompatibleModels;
const EXACT_LAN_MODELS = new Set([
    'BRP069A41',
    'BRP069A42',
    'BRP069A43',
    'BRP069A44',
    'BRP069A4X',
    'BRP069B41',
    'BRP069B42',
    'BRP069B45',
    'BRP069B4X',
    'BRP084A42',
]);
function normalizeGatewayModel(raw) {
    if (!raw || typeof raw !== 'string') {
        return '';
    }
    return raw.trim().toUpperCase().replace(/\s+/g, '');
}
function isLanCompatibleModel(rawModel) {
    return EXACT_LAN_MODELS.has(normalizeGatewayModel(rawModel).replace(/-\d+$/, ''));
}
function listLanCompatibleModels() {
    return Array.from(EXACT_LAN_MODELS).sort();
}
//# sourceMappingURL=LanCompatibility.js.map