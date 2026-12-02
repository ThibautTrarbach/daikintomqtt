"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ConfigValidationError = void 0;
exports.validateConfig = validateConfig;
exports.validateDaikinConfig = validateDaikinConfig;
const zod_1 = require("zod");
class ConfigValidationError extends Error {
    errors;
    constructor(errors) {
        const messages = errors.map(e => `  - ${e.field}: ${e.message}${e.value !== undefined ? ` (value: ${JSON.stringify(e.value)})` : ''}`).join('\n');
        super(`Configuration validation errors:\n${messages}`);
        this.errors = errors;
        this.name = 'ConfigValidationError';
    }
}
exports.ConfigValidationError = ConfigValidationError;
const rule = (...checks) => zod_1.z.unknown().superRefine((value, ctx) => {
    const failed = checks.find(([ok]) => !ok(value));
    if (failed) {
        ctx.addIssue({ code: 'custom', message: failed[1], input: value });
    }
});
const optional = (...checks) => rule(...checks).optional();
const secret = (message) => zod_1.z.unknown().superRefine((value, ctx) => {
    if (!filled(value)) {
        ctx.addIssue({ code: 'custom', message, input: value ? '***' : value });
    }
});
const given = (value) => value !== undefined && value !== null;
const filled = (value) => typeof value === 'string' && value.trim().length > 0;
const isBool = (value) => typeof value === 'boolean';
const isNumber = (value) => typeof value === 'number';
const within = (min, max) => (value) => value >= min && value <= max;
const bool = (message) => optional([isBool, message]);
const section = (schema) => zod_1.z.preprocess((value) => value ? Object.assign({}, value) : undefined, schema);
const LOG_LEVELS = ['error', 'warn', 'info', 'debug', 'verbose'];
const REFRESH_STRATEGIES = ['timer', 'merge_with_poll', 'disabled'];
const AUTH_MODES = ['developer_portal', 'mobile_app', 'local'];
const IPV4_REGEX = /^(\d{1,3}\.){3}\d{1,3}$/;
const HOSTNAME_REGEX = /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$|^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const IPV6_REGEX = /^([0-9a-fA-F]{0,4}:){7}[0-9a-fA-F]{0,4}$|^::1$|^localhost$/;
const MQTT_HOST_REGEX = /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$|^(\d{1,3}\.){3}\d{1,3}$|^localhost$|^\[([0-9a-fA-F]{0,4}:){7}[0-9a-fA-F]{0,4}\]$/;
const TIME_REGEX = /^(\d{1,2}):(\d{2})$/;
function isLanIp(value) {
    return typeof value === 'string' && IPV4_REGEX.test(value.trim()) && value.trim().split('.').every((part) => Number(part) <= 255);
}
function isClientUrl(value) {
    const url = value.trim();
    try {
        const { protocol } = new URL(url);
        return protocol === 'http:' || protocol === 'https:';
    }
    catch {
        return IPV4_REGEX.test(url) || HOSTNAME_REGEX.test(url) || IPV6_REGEX.test(url);
    }
}
function isValidTime(value) {
    const [hour, minute] = value.trim().split(':').map(Number);
    return hour <= 23 && minute <= 59;
}
const pollingSchema = zod_1.z.object({
    dayInterval: rule([given, 'Day polling interval is required'], [(v) => isNumber(v) && v > 0, 'Day polling interval must be a positive number (in minutes)'], [within(1, 1440), 'Day polling interval must be between 1 and 1440 minutes (24h)']),
    nightInterval: rule([given, 'Night polling interval is required'], [(v) => isNumber(v) && v > 0, 'Night polling interval must be a positive number (in minutes)'], [within(1, 1440), 'Night polling interval must be between 1 and 1440 minutes (24h)']),
    nightStart: rule([given, 'Night period start hour is required'], [Number.isInteger, 'Night period start hour must be an integer'], [within(0, 23), 'Night period start hour must be between 0 and 23']),
    nightEnd: rule([given, 'Night period end hour is required'], [Number.isInteger, 'Night period end hour must be an integer'], [within(0, 23), 'Night period end hour must be between 0 and 23']),
});
const systemSchema = zod_1.z.object({
    logLevel: rule([(v) => !!v, 'Log level is required'], [(v) => LOG_LEVELS.includes(String(v).toLowerCase()), `Log level must be one of: ${LOG_LEVELS.join(', ')}`]),
    polling: section(pollingSchema.optional()),
    actionRefreshMode: optional([Number.isInteger, 'Action refresh mode must be an integer (1, 2 or 3)'], [(v) => [1, 2, 3].includes(v), 'Action refresh mode must be 1, 2 or 3']),
    actionRefreshDelaySeconds: optional([isNumber, 'actionRefreshDelaySeconds must be a number (seconds)'], [(v) => v > 0, 'actionRefreshDelaySeconds must be greater than 0 seconds']),
    actionRefreshStrategy: optional([(v) => REFRESH_STRATEGIES.includes(v), `Action refresh strategy must be one of: ${REFRESH_STRATEGIES.join(', ')}`]),
    mergeWithPollWindowMinutes: optional([(v) => isNumber(v) && v > 0, 'mergeWithPollWindowMinutes must be a positive number (minutes)']),
    commandCoalesceMs: optional([(v) => isNumber(v) && v >= 0, 'commandCoalesceMs must be a non-negative number (milliseconds)']),
    energyStatsRefreshTime: optional([(v) => TIME_REGEX.test(String(v).trim()), 'energyStatsRefreshTime must be in HH:MM format (e.g. 23:58)'], [(v) => isValidTime(String(v)), 'energyStatsRefreshTime hour must be 0-23 and minute 0-59']),
    dynamicFallback: bool('dynamicFallback must be a boolean'),
    exposeReadOnly: bool('exposeReadOnly must be a boolean'),
    publishOnDelta: bool('publishOnDelta must be a boolean'),
}, { error: 'System section is required' });
const localSchema = zod_1.z.object({
    enabled: bool('Must be a boolean'),
    timeoutMs: optional([Number.isInteger, 'Must be an integer (milliseconds)'], [within(500, 30000), 'Must be between 500 and 30000 milliseconds']),
    probeIntervalMinutes: optional([Number.isInteger, 'Must be an integer (minutes)'], [within(1, 60), 'Must be between 1 and 60 minutes']),
    pollIntervalSeconds: optional([Number.isInteger, 'Must be an integer (seconds)'], [within(5, 300), 'Must be between 5 and 300 seconds']),
    discovery: bool('Must be a boolean'),
    devices: zod_1.z.unknown().superRefine((devices, ctx) => {
        if (!Array.isArray(devices)) {
            ctx.addIssue({ code: 'custom', message: 'Must be an array of { ip: string }', input: devices });
            return;
        }
        devices.forEach((entry, index) => {
            if (!entry || typeof entry !== 'object') {
                ctx.addIssue({ code: 'custom', message: 'Must be an object with ip', path: [index], input: entry });
            }
            else if (!isLanIp(entry.ip)) {
                ctx.addIssue({ code: 'custom', message: 'Must be a valid IPv4 address', path: [index, 'ip'], input: entry.ip });
            }
        });
    }).optional(),
    overrides: zod_1.z.unknown().superRefine((overrides, ctx) => {
        if (Array.isArray(overrides)) {
            if (overrides.length > 0) {
                ctx.addIssue({ code: 'custom', message: 'Must be an object mapping cloud UUID to IPv4 address (empty array is allowed)', input: overrides });
            }
            return;
        }
        if (typeof overrides !== 'object' || overrides === null) {
            ctx.addIssue({ code: 'custom', message: 'Must be an object mapping cloud UUID to IPv4 address', input: overrides });
            return;
        }
        for (const [uuid, ip] of Object.entries(overrides)) {
            if (uuid.trim().length === 0) {
                ctx.addIssue({ code: 'custom', message: 'Keys must be non-empty cloud device UUIDs', input: uuid });
            }
            if (!isLanIp(ip)) {
                ctx.addIssue({ code: 'custom', message: 'Must be a valid IPv4 address', path: [uuid], input: ip });
            }
        }
    }).optional(),
});
const daikinCommon = {
    httpTransport: optional([(v) => v === 'node' || v === 'curl', 'httpTransport must be node or curl']),
    enableWebSocket: bool('enableWebSocket must be a boolean'),
    useMock: bool('useMock must be a boolean'),
    mockId: optional([(v) => v === null || typeof v === 'string', 'mockId must be a string or null']),
    local: section(localSchema.optional()),
};
const daikinSchema = zod_1.z.object({
    authMode: optional([(v) => v === null || AUTH_MODES.includes(v), 'authMode must be developer_portal, mobile_app, or local']),
}, { error: 'Daikin section is required' }).loose()
    .transform((daikin) => ({ ...daikin, authMode: (daikin.authMode ?? 'developer_portal') }))
    .pipe(zod_1.z.discriminatedUnion('authMode', [
    zod_1.z.object({ authMode: zod_1.z.literal('local'), ...daikinCommon }).superRefine((daikin, ctx) => {
        const devices = daikin.local?.devices;
        if ((!Array.isArray(devices) || devices.length === 0) && daikin.local?.discovery !== true) {
            ctx.addIssue({ code: 'custom', message: 'At least one local device IP (or discovery: true) is required when authMode is local', path: ['local', 'devices'], input: devices });
        }
    }),
    zod_1.z.object({
        authMode: zod_1.z.literal('mobile_app'),
        ...daikinCommon,
        email: rule([filled, 'Daikin email is required for mobile_app auth mode']),
        password: secret('Daikin password is required for mobile_app auth mode'),
    }),
    zod_1.z.object({
        authMode: zod_1.z.literal('developer_portal'),
        ...daikinCommon,
        clientID: rule([filled, 'Daikin clientID is required and cannot be empty']),
        clientSecret: secret('Daikin clientSecret is required and cannot be empty'),
        clientURL: rule([filled, 'Client URL is required and cannot be empty'], [isClientUrl, 'URL must be a valid IP address, hostname, or full URL (http:// or https://)']),
        authorizationTimeoutSeconds: optional([(v) => v === null || Number.isInteger(v), 'Authorization timeout must be an integer (seconds)'], [(v) => v === null || within(60, 3600)(v), 'Authorization timeout must be between 60 and 3600 seconds']),
        clientPort: rule([given, 'Client port is required'], [Number.isInteger, 'Client port must be an integer'], [within(1, 65535), 'Client port must be between 1 and 65535']),
    }),
]));
const mqttSchema = zod_1.z.object({}, { error: 'MQTT section is required' }).loose().pipe(zod_1.z.intersection(zod_1.z.object({
    host: rule([filled, 'MQTT broker IP address or hostname is required'], [(v) => MQTT_HOST_REGEX.test(v), 'IP address or hostname format is not valid']),
    port: rule([given, 'MQTT broker port is required'], [Number.isInteger, 'MQTT broker port must be an integer'], [within(1, 65535), 'MQTT broker port must be between 1 and 65535']),
    auth: rule([isBool, 'Auth value must be a boolean (true/false)']),
    username: zod_1.z.unknown().optional(),
    password: zod_1.z.unknown().optional(),
}).superRefine((mqtt, ctx) => {
    if (mqtt.auth !== true) {
        return;
    }
    if (!filled(mqtt.username)) {
        ctx.addIssue({ code: 'custom', message: 'MQTT username is required when auth is enabled', path: ['username'], input: mqtt.username });
    }
    if (!filled(mqtt.password)) {
        ctx.addIssue({ code: 'custom', message: 'MQTT password is required when auth is enabled', path: ['password'], input: mqtt.password ? '***' : mqtt.password });
    }
}), zod_1.z.object({
    connectTimeout: rule([given, 'Connection timeout is required'], [(v) => isNumber(v) && v > 0, 'Connection timeout must be a positive number (in milliseconds)'], [within(1000, 60000), 'Connection timeout must be between 1000 and 60000 milliseconds']),
    reconnectPeriod: rule([given, 'Reconnection period is required'], [(v) => isNumber(v) && v >= 0, 'Reconnection period must be a positive number or zero (in milliseconds)'], [(v) => v <= 300000, 'Reconnection period should not exceed 300000 milliseconds (5 minutes)']),
    topic: rule([filled, 'Base MQTT topic is required and cannot be empty'], [(v) => /^[^#+$]+$/.test(v), 'MQTT topic cannot contain characters #, + or $']),
})));
const integrationSchema = zod_1.z.object({
    jeedom: bool('Value must be a boolean (true/false)'),
    homeassistant: section(zod_1.z.object({
        enabled: rule([isBool, 'Enabled value must be a boolean (true/false)']),
        discoveryPrefix: optional([filled, 'Discovery prefix must be a non-empty string'], [(v) => /^[a-zA-Z0-9_-]+$/.test(v), 'Discovery prefix can only contain letters, numbers, dashes and underscores']),
    }).optional()),
});
const configSchema = zod_1.z.object({
    system: section(systemSchema),
    daikin: section(daikinSchema),
    mqtt: section(mqttSchema),
    integration: section(integrationSchema.optional()),
});
function formatPath(path) {
    return path.reduce((field, key) => typeof key === 'number' ? `${field}[${key}]` : field ? `${field}.${String(key)}` : String(key), '');
}
function collectErrors(schema, value, prefix = []) {
    const issues = schema.safeParse(value, { reportInput: true }).error?.issues ?? [];
    return issues.map((issue) => ({
        field: formatPath([...prefix, ...issue.path]),
        message: issue.message,
        value: issue.code === 'custom' ? issue.input : undefined,
    }));
}
function validateConfig(config) {
    if (!config) {
        throw new ConfigValidationError([{
                field: 'config',
                message: 'Configuration is empty or does not exist'
            }]);
    }
    const errors = collectErrors(configSchema, config);
    if (errors.length > 0) {
        throw new ConfigValidationError(errors);
    }
}
function validateDaikinConfig(daikin) {
    return collectErrors(section(daikinSchema), daikin, ['daikin']);
}
//# sourceMappingURL=configValidator.js.map