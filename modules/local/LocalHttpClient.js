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
exports.LocalHttpClient = exports.LocalHttpError = void 0;
exports.parseLanResponse = parseLanResponse;
exports.isLanResponseOk = isLanResponseOk;
exports.toLanQuery = toLanQuery;
const http = __importStar(require("node:http"));
const LAN_HEADERS = {
    'User-Agent': 'DaikinOnlineController/2.4.2 CFNetwork/978.0.7 Darwin/18.6.0',
    Accept: '*/*',
    'Accept-Language': 'de-de',
};
const MAX_LAN_BODY_BYTES = 64 * 1024;
function httpGet(url, signal) {
    return new Promise((resolve, reject) => {
        const req = http.get(url, { headers: LAN_HEADERS, agent: false, signal }, (res) => {
            const chunks = [];
            let size = 0;
            res.on('data', (chunk) => {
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
class LocalHttpError extends Error {
    ip;
    path;
    causeError;
    constructor(message, ip, path, causeError) {
        super(message);
        this.name = 'LocalHttpError';
        this.ip = ip;
        this.path = path;
        this.causeError = causeError;
    }
}
exports.LocalHttpError = LocalHttpError;
function parseLanResponse(body) {
    const trimmed = (body ?? '').trim();
    if (!trimmed) {
        throw new Error('Empty LAN response body');
    }
    const result = {};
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
function isLanResponseOk(parsed) {
    return parsed.ret === 'OK';
}
function toLanQuery(params) {
    const enc = (s) => encodeURIComponent(s).replace(/%2F/gi, '/').replace(/%3A/gi, ':');
    return Object.entries(params)
        .map(([k, v]) => `${enc(k)}=${enc(v)}`)
        .join('&');
}
class LocalHttpClient {
    timeoutMs;
    constructor(options = {}) {
        this.timeoutMs = options.timeoutMs ?? 5000;
    }
    async get(ip, path, query) {
        const normalizedIp = ip.trim();
        const normalizedPath = path.startsWith('/') ? path : `/${path}`;
        const qs = query && Object.keys(query).length > 0 ? `?${toLanQuery(query)}` : '';
        const url = `http://${normalizedIp}${normalizedPath}${qs}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
            const response = await httpGet(url, controller.signal);
            if (response.status < 200 || response.status >= 300) {
                throw new LocalHttpError(`HTTP ${response.status} from ${url}`, normalizedIp, normalizedPath);
            }
            const parsed = parseLanResponse(response.body);
            if (!isLanResponseOk(parsed)) {
                throw new LocalHttpError(`LAN module returned ret=${parsed.ret ?? 'missing'} for ${url}`, normalizedIp, normalizedPath);
            }
            return parsed;
        }
        catch (err) {
            if (err instanceof LocalHttpError) {
                throw err;
            }
            const message = err instanceof Error ? err.message : String(err);
            throw new LocalHttpError(`LAN request failed for ${url}: ${message}`, normalizedIp, normalizedPath, err);
        }
        finally {
            clearTimeout(timer);
        }
    }
    async getBasicInfo(ip) {
        return this.get(ip, '/common/basic_info');
    }
    async getControlInfo(ip) {
        return this.get(ip, '/aircon/get_control_info');
    }
    async getSensorInfo(ip) {
        return this.get(ip, '/aircon/get_sensor_info');
    }
    async getModelInfo(ip) {
        return this.get(ip, '/aircon/get_model_info');
    }
    async setSpecialMode(ip, params) {
        return this.get(ip, '/aircon/set_special_mode', params);
    }
    async getDemandControl(ip) {
        return this.get(ip, '/aircon/get_demand_control');
    }
    async setDemandControl(ip, params) {
        return this.get(ip, '/aircon/set_demand_control', params);
    }
    async getDayPowerEx(ip) {
        return this.get(ip, '/aircon/get_day_power_ex');
    }
    async getWeekPowerEx(ip) {
        return this.get(ip, '/aircon/get_week_power_ex');
    }
    async getYearPowerEx(ip) {
        return this.get(ip, '/aircon/get_year_power_ex');
    }
    async syncClockIfUnset(ip, now = new Date()) {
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
    async setControlInfo(ip, params) {
        const required = ['pow', 'mode', 'stemp', 'shum', 'f_rate', 'f_dir'];
        for (const key of required) {
            if (params[key] === undefined || params[key] === '') {
                throw new LocalHttpError(`set_control_info missing required field "${key}"`, ip.trim(), '/aircon/set_control_info');
            }
        }
        return this.get(ip, '/aircon/set_control_info', params);
    }
}
exports.LocalHttpClient = LocalHttpClient;
//# sourceMappingURL=LocalHttpClient.js.map