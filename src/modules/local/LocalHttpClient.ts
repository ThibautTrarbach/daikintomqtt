/**
 * HTTP client for Daikin Online Controller LAN API (plain HTTP :80).
 * Protocol reference: DaikinOnlineCtrl (get_control_info / set_control_info, …).
 */

import * as http from 'node:http';

/**
 * Same headers as daikin-controller (official Daikin app). Not fetch(): its forced
 * `user-agent: node` / `sec-fetch-mode: cors` / `accept-language: *` get HTTP 403 from some modules (BRP069A42).
 */
const LAN_HEADERS = {
	'User-Agent': 'DaikinOnlineController/2.4.2 CFNetwork/978.0.7 Darwin/18.6.0',
	Accept: '*/*',
	'Accept-Language': 'de-de',
};

/** Real module answers are < 1 KB; cap protects memory from a rogue host at the module IP. */
const MAX_LAN_BODY_BYTES = 64 * 1024;

function httpGet(url: string, signal: AbortSignal): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		// agent: false → fresh socket + Connection: close (embedded lwIP servers handle one request per socket)
		const req = http.get(url, { headers: LAN_HEADERS, agent: false, signal }, (res) => {
			const chunks: Buffer[] = [];
			let size = 0;
			res.on('data', (chunk: Buffer) => {
				size += chunk.length;
				if (size > MAX_LAN_BODY_BYTES) {
					req.destroy(new Error(`LAN response larger than ${MAX_LAN_BODY_BYTES} bytes`));
					return;
				}
				chunks.push(chunk);
			});
			res.on('error', reject);
			res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
		});
		req.on('error', reject);
	});
}

export type LanKeyValue = Record<string, string>;

export class LocalHttpError extends Error {
	readonly ip: string;
	readonly path: string;
	readonly causeError?: unknown;

	constructor(message: string, ip: string, path: string, causeError?: unknown) {
		super(message);
		this.name = 'LocalHttpError';
		this.ip = ip;
		this.path = path;
		this.causeError = causeError;
	}
}

/**
 * Parse `ret=OK,pow=1,mode=3,...` bodies used by Online Controller modules.
 */
export function parseLanResponse(body: string): LanKeyValue {
	const trimmed = (body ?? '').trim();
	if (!trimmed) {
		throw new Error('Empty LAN response body');
	}
	const result: LanKeyValue = {};
	for (const part of trimmed.split(',')) {
		const eq = part.indexOf('=');
		if (eq <= 0) {
			continue;
		}
		const key = part.slice(0, eq).trim();
		const value = part.slice(eq + 1).trim();
		if (key) {
			result[key] = value;
		}
	}
	return result;
}

export function isLanResponseOk(parsed: LanKeyValue): boolean {
	return parsed.ret === 'OK';
}

/**
 * Build query string for set_control_info (and similar) from key/value map.
 */
export function toLanQuery(params: LanKeyValue): string {
	// "/" and ":" stay literal (valid in a query, RFC 3986): notify_date_time sends date=2026/12/02&time=12:00:00
	const enc = (s: string) => encodeURIComponent(s).replace(/%2F/gi, '/').replace(/%3A/gi, ':');
	return Object.entries(params)
		.map(([k, v]) => `${enc(k)}=${enc(v)}`)
		.join('&');
}

export interface LocalHttpClientOptions {
	timeoutMs?: number;
}

export class LocalHttpClient {
	readonly timeoutMs: number;

	constructor(options: LocalHttpClientOptions = {}) {
		this.timeoutMs = options.timeoutMs ?? 5000;
	}

	/**
	 * GET http://{ip}{path}[?query] and return parsed key/value map.
	 * Throws LocalHttpError on network failure or ret≠OK.
	 */
	async get(ip: string, path: string, query?: LanKeyValue): Promise<LanKeyValue> {
		const normalizedIp = ip.trim();
		const normalizedPath = path.startsWith('/') ? path : `/${path}`;
		const qs = query && Object.keys(query).length > 0 ? `?${toLanQuery(query)}` : '';
		const url = `http://${normalizedIp}${normalizedPath}${qs}`;

		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), this.timeoutMs);

		try {
			const response = await httpGet(url, controller.signal);
			if (response.status < 200 || response.status >= 300) {
				throw new LocalHttpError(
					`HTTP ${response.status} from ${url}`,
					normalizedIp,
					normalizedPath,
				);
			}
			const parsed = parseLanResponse(response.body);
			if (!isLanResponseOk(parsed)) {
				throw new LocalHttpError(
					`LAN module returned ret=${parsed.ret ?? 'missing'} for ${url}`,
					normalizedIp,
					normalizedPath,
				);
			}
			return parsed;
		} catch (err) {
			if (err instanceof LocalHttpError) {
				throw err;
			}
			const message = err instanceof Error ? err.message : String(err);
			throw new LocalHttpError(
				`LAN request failed for ${url}: ${message}`,
				normalizedIp,
				normalizedPath,
				err,
			);
		} finally {
			clearTimeout(timer);
		}
	}

	async getBasicInfo(ip: string): Promise<LanKeyValue> {
		return this.get(ip, '/common/basic_info');
	}

	async getControlInfo(ip: string): Promise<LanKeyValue> {
		return this.get(ip, '/aircon/get_control_info');
	}

	async getSensorInfo(ip: string): Promise<LanKeyValue> {
		return this.get(ip, '/aircon/get_sensor_info');
	}

	/** Unit capabilities (`s_fdir`: supported swing directions, same codes as `f_dir`). */
	async getModelInfo(ip: string): Promise<LanKeyValue> {
		return this.get(ip, '/aircon/get_model_info');
	}

	/** Powerful / econo (`spmode_kind` + `set_spmode`) or streamer (`en_streamer`); the answer carries the new `adv`. */
	async setSpecialMode(ip: string, params: LanKeyValue): Promise<LanKeyValue> {
		return this.get(ip, '/aircon/set_special_mode', params);
	}

	async getDemandControl(ip: string): Promise<LanKeyValue> {
		return this.get(ip, '/aircon/get_demand_control');
	}

	async setDemandControl(ip: string, params: LanKeyValue): Promise<LanKeyValue> {
		return this.get(ip, '/aircon/set_demand_control', params);
	}

	/** Energy counters in 0.1 kWh; each fails with ret=NG while the module clock is not set. */
	async getDayPowerEx(ip: string): Promise<LanKeyValue> {
		return this.get(ip, '/aircon/get_day_power_ex');
	}

	async getWeekPowerEx(ip: string): Promise<LanKeyValue> {
		return this.get(ip, '/aircon/get_week_power_ex');
	}

	async getYearPowerEx(ip: string): Promise<LanKeyValue> {
		return this.get(ip, '/aircon/get_year_power_ex');
	}

	/**
	 * Modules not linked to the Daikin cloud (`method=home only`) never learn the time (`sta=0`)
	 * and refuse energy counters; push the host UTC time then (as pydaikin does). True when set.
	 */
	async syncClockIfUnset(ip: string, now: Date = new Date()): Promise<boolean> {
		const status = await this.get(ip, '/common/get_datetime', { cur: '' });
		if (status.sta !== '0') {
			return false;
		}
		const iso = now.toISOString();
		await this.get(ip, '/common/notify_date_time', {
			date: iso.slice(0, 10).replace(/-/g, '/'),
			zone: 'GMT',
			time: iso.slice(11, 19),
		});
		return true;
	}

	/**
	 * Write control state. All mandatory fields (pow, mode, stemp, shum, f_rate, f_dir) must be present.
	 */
	async setControlInfo(ip: string, params: LanKeyValue): Promise<LanKeyValue> {
		const required = ['pow', 'mode', 'stemp', 'shum', 'f_rate', 'f_dir'];
		for (const key of required) {
			if (params[key] === undefined || params[key] === '') {
				throw new LocalHttpError(
					`set_control_info missing required field "${key}"`,
					ip.trim(),
					'/aircon/set_control_info',
				);
			}
		}
		return this.get(ip, '/aircon/set_control_info', params);
	}
}
