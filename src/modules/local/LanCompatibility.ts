/**
 * Whitelist of Online Controller gateway models that speak the classic LAN HTTP API
 * (adapter list of daikin-controller / DaikinOnlineCtrl). Onecta reports some as a family (`BRP069A4x`).
 */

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

/** Normalize model strings from cloud/LAN (spaces, case). */
export function normalizeGatewayModel(raw: string | null | undefined): string {
	if (!raw || typeof raw !== 'string') {
		return '';
	}
	return raw.trim().toUpperCase().replace(/\s+/g, '');
}

/**
 * True only for models known to expose /aircon/get_control_info over plain HTTP.
 * Never returns true for C*, A61/A62, A78, BRP072C (HTTPS + key) or unknown models.
 */
export function isLanCompatibleModel(rawModel: string | null | undefined): boolean {
	// "BRP084A42-1" → hardware revision suffix
	return EXACT_LAN_MODELS.has(normalizeGatewayModel(rawModel).replace(/-\d+$/, ''));
}

export function listLanCompatibleModels(): string[] {
	return Array.from(EXACT_LAN_MODELS).sort();
}
