import {z} from "zod";

export interface ValidationError {
	field: string;
	message: string;
	value?: any;
}

export class ConfigValidationError extends Error {
	constructor(public errors: ValidationError[]) {
		const messages = errors.map(e => `  - ${e.field}: ${e.message}${e.value !== undefined ? ` (value: ${JSON.stringify(e.value)})` : ''}`).join('\n');
		super(`Configuration validation errors:\n${messages}`);
		this.name = 'ConfigValidationError';
	}
}

// Error texts are a documented contract (VALIDATION_ERRORS_DOCUMENTATION_{EN,FR}.md): keep them, and their order, unchanged.

type Check = [(value: any) => boolean, string];

/** One field: the first failing check is reported, with the raw value. */
const rule = (...checks: Check[]) => z.unknown().superRefine((value, ctx) => {
	const failed = checks.find(([ok]) => !ok(value));
	if (failed) {
		ctx.addIssue({code: 'custom', message: failed[1], input: value});
	}
});
/** Same as rule, but an absent (undefined) field is valid. */
const optional = (...checks: Check[]) => rule(...checks).optional();
/** Required non-empty string whose value is masked in the error. */
const secret = (message: string) => z.unknown().superRefine((value, ctx) => {
	if (!filled(value)) {
		ctx.addIssue({code: 'custom', message, input: value ? '***' : value});
	}
});

const given = (value: unknown): boolean => value !== undefined && value !== null;
const filled = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
const isBool = (value: unknown) => typeof value === 'boolean';
const isNumber = (value: unknown) => typeof value === 'number';
const within = (min: number, max: number) => (value: number) => value >= min && value <= max;
const bool = (message: string) => optional([isBool, message]);
// As before, a truthy section is read field by field whatever its type, and a falsy one counts as absent.
const section = <T extends z.ZodType>(schema: T) => z.preprocess((value) => value ? Object.assign({}, value) : undefined, schema);

const LOG_LEVELS = ['error', 'warn', 'info', 'debug', 'verbose'];
const REFRESH_STRATEGIES = ['timer', 'merge_with_poll', 'disabled'];
const AUTH_MODES = ['developer_portal', 'mobile_app', 'local'] as const;
const IPV4_REGEX = /^(\d{1,3}\.){3}\d{1,3}$/;
const HOSTNAME_REGEX = /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$|^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const IPV6_REGEX = /^([0-9a-fA-F]{0,4}:){7}[0-9a-fA-F]{0,4}$|^::1$|^localhost$/;
const MQTT_HOST_REGEX = /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$|^(\d{1,3}\.){3}\d{1,3}$|^localhost$|^\[([0-9a-fA-F]{0,4}:){7}[0-9a-fA-F]{0,4}\]$/;
const TIME_REGEX = /^(\d{1,2}):(\d{2})$/;

function isLanIp(value: unknown): boolean {
	return typeof value === 'string' && IPV4_REGEX.test(value.trim()) && value.trim().split('.').every((part) => Number(part) <= 255);
}

/** Full http(s) URL, or a bare IPv4 address / hostname / IPv6 address. */
function isClientUrl(value: string): boolean {
	const url = value.trim();
	try {
		const {protocol} = new URL(url);
		return protocol === 'http:' || protocol === 'https:';
	} catch {
		return IPV4_REGEX.test(url) || HOSTNAME_REGEX.test(url) || IPV6_REGEX.test(url);
	}
}

function isValidTime(value: string): boolean {
	const [hour, minute] = value.trim().split(':').map(Number);
	return hour <= 23 && minute <= 59;
}

const pollingSchema = z.object({
	dayInterval: rule(
		[given, 'Day polling interval is required'],
		[(v) => isNumber(v) && v > 0, 'Day polling interval must be a positive number (in minutes)'],
		[within(1, 1440), 'Day polling interval must be between 1 and 1440 minutes (24h)'],
	),
	nightInterval: rule(
		[given, 'Night polling interval is required'],
		[(v) => isNumber(v) && v > 0, 'Night polling interval must be a positive number (in minutes)'],
		[within(1, 1440), 'Night polling interval must be between 1 and 1440 minutes (24h)'],
	),
	nightStart: rule(
		[given, 'Night period start hour is required'],
		[Number.isInteger, 'Night period start hour must be an integer'],
		[within(0, 23), 'Night period start hour must be between 0 and 23'],
	),
	nightEnd: rule(
		[given, 'Night period end hour is required'],
		[Number.isInteger, 'Night period end hour must be an integer'],
		[within(0, 23), 'Night period end hour must be between 0 and 23'],
	),
});

const systemSchema = z.object({
	logLevel: rule(
		[(v) => !!v, 'Log level is required'],
		[(v) => LOG_LEVELS.includes(String(v).toLowerCase()), `Log level must be one of: ${LOG_LEVELS.join(', ')}`],
	),
	polling: section(pollingSchema.optional()),
	actionRefreshMode: optional(
		[Number.isInteger, 'Action refresh mode must be an integer (1, 2 or 3)'],
		[(v) => [1, 2, 3].includes(v), 'Action refresh mode must be 1, 2 or 3'],
	),
	actionRefreshDelaySeconds: optional(
		[isNumber, 'actionRefreshDelaySeconds must be a number (seconds)'],
		[(v) => v > 0, 'actionRefreshDelaySeconds must be greater than 0 seconds'],
	),
	actionRefreshStrategy: optional([(v) => REFRESH_STRATEGIES.includes(v), `Action refresh strategy must be one of: ${REFRESH_STRATEGIES.join(', ')}`]),
	mergeWithPollWindowMinutes: optional([(v) => isNumber(v) && v > 0, 'mergeWithPollWindowMinutes must be a positive number (minutes)']),
	commandCoalesceMs: optional([(v) => isNumber(v) && v >= 0, 'commandCoalesceMs must be a non-negative number (milliseconds)']),
	energyStatsRefreshTime: optional(
		[(v) => TIME_REGEX.test(String(v).trim()), 'energyStatsRefreshTime must be in HH:MM format (e.g. 23:58)'],
		[(v) => isValidTime(String(v)), 'energyStatsRefreshTime hour must be 0-23 and minute 0-59'],
	),
	dynamicFallback: bool('dynamicFallback must be a boolean'),
	exposeReadOnly: bool('exposeReadOnly must be a boolean'),
	publishOnDelta: bool('publishOnDelta must be a boolean'),
}, {error: 'System section is required'});

const localSchema = z.object({
	enabled: bool('Must be a boolean'),
	timeoutMs: optional(
		[Number.isInteger, 'Must be an integer (milliseconds)'],
		[within(500, 30000), 'Must be between 500 and 30000 milliseconds'],
	),
	probeIntervalMinutes: optional(
		[Number.isInteger, 'Must be an integer (minutes)'],
		[within(1, 60), 'Must be between 1 and 60 minutes'],
	),
	pollIntervalSeconds: optional(
		[Number.isInteger, 'Must be an integer (seconds)'],
		[within(5, 300), 'Must be between 5 and 300 seconds'],
	),
	discovery: bool('Must be a boolean'),
	devices: z.unknown().superRefine((devices, ctx) => {
		if (!Array.isArray(devices)) {
			ctx.addIssue({code: 'custom', message: 'Must be an array of { ip: string }', input: devices});
			return;
		}
		devices.forEach((entry, index) => {
			if (!entry || typeof entry !== 'object') {
				ctx.addIssue({code: 'custom', message: 'Must be an object with ip', path: [index], input: entry});
			} else if (!isLanIp(entry.ip)) {
				ctx.addIssue({code: 'custom', message: 'Must be a valid IPv4 address', path: [index, 'ip'], input: entry.ip});
			}
		});
	}).optional(),
	overrides: z.unknown().superRefine((overrides, ctx) => {
		// Empty PHP array is emitted as [] by yaml_emit — treat as empty map
		if (Array.isArray(overrides)) {
			if (overrides.length > 0) {
				ctx.addIssue({code: 'custom', message: 'Must be an object mapping cloud UUID to IPv4 address (empty array is allowed)', input: overrides});
			}
			return;
		}
		if (typeof overrides !== 'object' || overrides === null) {
			ctx.addIssue({code: 'custom', message: 'Must be an object mapping cloud UUID to IPv4 address', input: overrides});
			return;
		}
		for (const [uuid, ip] of Object.entries(overrides)) {
			if (uuid.trim().length === 0) {
				ctx.addIssue({code: 'custom', message: 'Keys must be non-empty cloud device UUIDs', input: uuid});
			}
			if (!isLanIp(ip)) {
				ctx.addIssue({code: 'custom', message: 'Must be a valid IPv4 address', path: [uuid], input: ip});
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

// An unknown authMode is the only daikin error reported: the pipe stops there.
const daikinSchema = z.object({
	authMode: optional([(v) => v === null || AUTH_MODES.includes(v), 'authMode must be developer_portal, mobile_app, or local']),
}, {error: 'Daikin section is required'}).loose()
	.transform((daikin) => ({...daikin, authMode: (daikin.authMode ?? 'developer_portal') as typeof AUTH_MODES[number]}))
	.pipe(z.discriminatedUnion('authMode', [
		z.object({authMode: z.literal('local'), ...daikinCommon}).superRefine((daikin, ctx) => {
			const devices = daikin.local?.devices;
			if ((!Array.isArray(devices) || devices.length === 0) && daikin.local?.discovery !== true) {
				ctx.addIssue({code: 'custom', message: 'At least one local device IP (or discovery: true) is required when authMode is local', path: ['local', 'devices'], input: devices});
			}
		}),
		z.object({
			authMode: z.literal('mobile_app'),
			...daikinCommon,
			email: rule([filled, 'Daikin email is required for mobile_app auth mode']),
			password: secret('Daikin password is required for mobile_app auth mode'),
		}),
		z.object({
			authMode: z.literal('developer_portal'),
			...daikinCommon,
			clientID: rule([filled, 'Daikin clientID is required and cannot be empty']),
			clientSecret: secret('Daikin clientSecret is required and cannot be empty'),
			clientURL: rule(
				[filled, 'Client URL is required and cannot be empty'],
				[isClientUrl, 'URL must be a valid IP address, hostname, or full URL (http:// or https://)'],
			),
			authorizationTimeoutSeconds: optional(
				[(v) => v === null || Number.isInteger(v), 'Authorization timeout must be an integer (seconds)'],
				[(v) => v === null || within(60, 3600)(v), 'Authorization timeout must be between 60 and 3600 seconds'],
			),
			clientPort: rule(
				[given, 'Client port is required'],
				[Number.isInteger, 'Client port must be an integer'],
				[within(1, 65535), 'Client port must be between 1 and 65535'],
			),
		}),
	]));

// username/password depend on auth and are reported right after it, so the section is split in two.
// The two halves must share no key, otherwise zod throws "Unmergable intersection".
const mqttSchema = z.object({}, {error: 'MQTT section is required'}).loose().pipe(z.intersection(
	z.object({
		host: rule(
			[filled, 'MQTT broker IP address or hostname is required'],
			[(v) => MQTT_HOST_REGEX.test(v), 'IP address or hostname format is not valid'],
		),
		port: rule(
			[given, 'MQTT broker port is required'],
			[Number.isInteger, 'MQTT broker port must be an integer'],
			[within(1, 65535), 'MQTT broker port must be between 1 and 65535'],
		),
		auth: rule([isBool, 'Auth value must be a boolean (true/false)']),
		username: z.unknown().optional(),
		password: z.unknown().optional(),
	}).superRefine((mqtt, ctx) => {
		if (mqtt.auth !== true) {
			return;
		}
		if (!filled(mqtt.username)) {
			ctx.addIssue({code: 'custom', message: 'MQTT username is required when auth is enabled', path: ['username'], input: mqtt.username});
		}
		if (!filled(mqtt.password)) {
			ctx.addIssue({code: 'custom', message: 'MQTT password is required when auth is enabled', path: ['password'], input: mqtt.password ? '***' : mqtt.password});
		}
	}),
	z.object({
		connectTimeout: rule(
			[given, 'Connection timeout is required'],
			[(v) => isNumber(v) && v > 0, 'Connection timeout must be a positive number (in milliseconds)'],
			[within(1000, 60000), 'Connection timeout must be between 1000 and 60000 milliseconds'],
		),
		reconnectPeriod: rule(
			[given, 'Reconnection period is required'],
			[(v) => isNumber(v) && v >= 0, 'Reconnection period must be a positive number or zero (in milliseconds)'],
			[(v) => v <= 300000, 'Reconnection period should not exceed 300000 milliseconds (5 minutes)'],
		),
		topic: rule(
			[filled, 'Base MQTT topic is required and cannot be empty'],
			[(v) => /^[^#+$]+$/.test(v), 'MQTT topic cannot contain characters #, + or $'],
		),
	}),
));

const integrationSchema = z.object({
	jeedom: bool('Value must be a boolean (true/false)'),
	homeassistant: section(z.object({
		enabled: rule([isBool, 'Enabled value must be a boolean (true/false)']),
		discoveryPrefix: optional(
			[filled, 'Discovery prefix must be a non-empty string'],
			[(v) => /^[a-zA-Z0-9_-]+$/.test(v), 'Discovery prefix can only contain letters, numbers, dashes and underscores'],
		),
	}).optional()),
});

const configSchema = z.object({
	system: section(systemSchema),
	daikin: section(daikinSchema),
	mqtt: section(mqttSchema),
	integration: section(integrationSchema.optional()),
});

function formatPath(path: PropertyKey[]): string {
	return path.reduce<string>((field, key) => typeof key === 'number' ? `${field}[${key}]` : field ? `${field}.${String(key)}` : String(key), '');
}

function collectErrors(schema: z.ZodType, value: unknown, prefix: PropertyKey[] = []): ValidationError[] {
	const issues = schema.safeParse(value, {reportInput: true}).error?.issues ?? [];
	return issues.map((issue) => ({
		field: formatPath([...prefix, ...issue.path]),
		message: issue.message,
		// Field rules raise custom issues; a missing section (invalid_type) has no value to show
		value: issue.code === 'custom' ? issue.input : undefined,
	}));
}

/**
 * Validates complete configuration at startup
 */
export function validateConfig(config: any): void {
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

export function validateDaikinConfig(daikin: unknown): ValidationError[] {
	return collectErrors(section(daikinSchema), daikin, ['daikin']);
}
