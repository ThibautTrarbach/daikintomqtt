/**
 * Characterization of config validation errors: field, message and value of every rule, in order.
 * These texts are a documented contract (VALIDATION_ERRORS_DOCUMENTATION_{EN,FR}.md).
 * Run: npx ts-node test/unit/configValidator.test.ts
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as yaml from 'js-yaml';
import { validateConfig, ConfigValidationError, ValidationError } from '../../src/modules/configValidator';

const base: any = yaml.load(fs.readFileSync(path.join(__dirname, '../../config/settings-default.yml'), 'utf8'));
Object.assign(base.daikin, { clientID: 'client-id', clientSecret: 'client-secret', clientURL: 'https://daikin.example.com' });

function errorsOf(config: any): ValidationError[] {
	try {
		validateConfig(config);
		return [];
	} catch (e) {
		if (!(e instanceof ConfigValidationError)) {
			throw e;
		}
		return e.errors;
	}
}

const norm = (list: ValidationError[]) => list.map((e) => ({ field: e.field, message: e.message, value: e.value }));

const cases: Array<[string, (c: any) => any, ValidationError[]]> = [
	['base config is valid', (c) => { return c; }, []],
	['config null', (c) => { c = null; return c; }, [
		{ field: 'config', message: 'Configuration is empty or does not exist' },
	]],
	['system missing', (c) => { delete c.system; return c; }, [
		{ field: 'system', message: 'System section is required' },
	]],
	['daikin missing', (c) => { delete c.daikin; return c; }, [
		{ field: 'daikin', message: 'Daikin section is required' },
	]],
	['mqtt missing', (c) => { delete c.mqtt; return c; }, [
		{ field: 'mqtt', message: 'MQTT section is required' },
	]],
	['system.logLevel missing', (c) => { delete c.system.logLevel; return c; }, [
		{ field: 'system.logLevel', message: 'Log level is required' },
	]],
	['system.logLevel invalid', (c) => { c.system.logLevel = 'loud'; return c; }, [
		{ field: 'system.logLevel', message: 'Log level must be one of: error, warn, info, debug, verbose', value: 'loud' },
	]],
	['system.actionRefreshMode not integer', (c) => { c.system.actionRefreshMode = 1.5; return c; }, [
		{ field: 'system.actionRefreshMode', message: 'Action refresh mode must be an integer (1, 2 or 3)', value: 1.5 },
	]],
	['system.actionRefreshMode out of set', (c) => { c.system.actionRefreshMode = 4; return c; }, [
		{ field: 'system.actionRefreshMode', message: 'Action refresh mode must be 1, 2 or 3', value: 4 },
	]],
	['system.actionRefreshDelaySeconds not number', (c) => { c.system.actionRefreshDelaySeconds = '60'; return c; }, [
		{ field: 'system.actionRefreshDelaySeconds', message: 'actionRefreshDelaySeconds must be a number (seconds)', value: '60' },
	]],
	['system.actionRefreshDelaySeconds zero', (c) => { c.system.actionRefreshDelaySeconds = 0; return c; }, [
		{ field: 'system.actionRefreshDelaySeconds', message: 'actionRefreshDelaySeconds must be greater than 0 seconds', value: 0 },
	]],
	['system.actionRefreshStrategy invalid', (c) => { c.system.actionRefreshStrategy = 'later'; return c; }, [
		{ field: 'system.actionRefreshStrategy', message: 'Action refresh strategy must be one of: timer, merge_with_poll, disabled', value: 'later' },
	]],
	['system.mergeWithPollWindowMinutes zero', (c) => { c.system.mergeWithPollWindowMinutes = 0; return c; }, [
		{ field: 'system.mergeWithPollWindowMinutes', message: 'mergeWithPollWindowMinutes must be a positive number (minutes)', value: 0 },
	]],
	['system.commandCoalesceMs negative', (c) => { c.system.commandCoalesceMs = -1; return c; }, [
		{ field: 'system.commandCoalesceMs', message: 'commandCoalesceMs must be a non-negative number (milliseconds)', value: -1 },
	]],
	['system.energyStatsRefreshTime bad format', (c) => { c.system.energyStatsRefreshTime = '2358'; return c; }, [
		{ field: 'system.energyStatsRefreshTime', message: 'energyStatsRefreshTime must be in HH:MM format (e.g. 23:58)', value: '2358' },
	]],
	['system.energyStatsRefreshTime out of range', (c) => { c.system.energyStatsRefreshTime = '24:00'; return c; }, [
		{ field: 'system.energyStatsRefreshTime', message: 'energyStatsRefreshTime hour must be 0-23 and minute 0-59', value: '24:00' },
	]],
	['system.dynamicFallback not boolean', (c) => { c.system.dynamicFallback = 'yes'; return c; }, [
		{ field: 'system.dynamicFallback', message: 'dynamicFallback must be a boolean', value: 'yes' },
	]],
	['system.exposeReadOnly not boolean', (c) => { c.system.exposeReadOnly = 'yes'; return c; }, [
		{ field: 'system.exposeReadOnly', message: 'exposeReadOnly must be a boolean', value: 'yes' },
	]],
	['system.publishOnDelta not boolean', (c) => { c.system.publishOnDelta = 'yes'; return c; }, [
		{ field: 'system.publishOnDelta', message: 'publishOnDelta must be a boolean', value: 'yes' },
	]],
	['polling.dayInterval missing', (c) => { delete c.system.polling.dayInterval; return c; }, [
		{ field: 'system.polling.dayInterval', message: 'Day polling interval is required' },
	]],
	['polling.dayInterval zero', (c) => { c.system.polling.dayInterval = 0; return c; }, [
		{ field: 'system.polling.dayInterval', message: 'Day polling interval must be a positive number (in minutes)', value: 0 },
	]],
	['polling.dayInterval too large', (c) => { c.system.polling.dayInterval = 2000; return c; }, [
		{ field: 'system.polling.dayInterval', message: 'Day polling interval must be between 1 and 1440 minutes (24h)', value: 2000 },
	]],
	['polling.nightInterval missing', (c) => { delete c.system.polling.nightInterval; return c; }, [
		{ field: 'system.polling.nightInterval', message: 'Night polling interval is required' },
	]],
	['polling.nightInterval zero', (c) => { c.system.polling.nightInterval = 0; return c; }, [
		{ field: 'system.polling.nightInterval', message: 'Night polling interval must be a positive number (in minutes)', value: 0 },
	]],
	['polling.nightInterval too large', (c) => { c.system.polling.nightInterval = 2000; return c; }, [
		{ field: 'system.polling.nightInterval', message: 'Night polling interval must be between 1 and 1440 minutes (24h)', value: 2000 },
	]],
	['polling.nightStart null', (c) => { c.system.polling.nightStart = null; return c; }, [
		{ field: 'system.polling.nightStart', message: 'Night period start hour is required', value: null },
	]],
	['polling.nightStart not integer', (c) => { c.system.polling.nightStart = 1.5; return c; }, [
		{ field: 'system.polling.nightStart', message: 'Night period start hour must be an integer', value: 1.5 },
	]],
	['polling.nightStart out of range', (c) => { c.system.polling.nightStart = 24; return c; }, [
		{ field: 'system.polling.nightStart', message: 'Night period start hour must be between 0 and 23', value: 24 },
	]],
	['polling.nightEnd null', (c) => { c.system.polling.nightEnd = null; return c; }, [
		{ field: 'system.polling.nightEnd', message: 'Night period end hour is required', value: null },
	]],
	['polling.nightEnd not integer', (c) => { c.system.polling.nightEnd = 1.5; return c; }, [
		{ field: 'system.polling.nightEnd', message: 'Night period end hour must be an integer', value: 1.5 },
	]],
	['polling.nightEnd out of range', (c) => { c.system.polling.nightEnd = 24; return c; }, [
		{ field: 'system.polling.nightEnd', message: 'Night period end hour must be between 0 and 23', value: 24 },
	]],
	['daikin.authMode invalid (stops daikin checks)', (c) => { c.daikin.authMode = 'cloud'; c.daikin.clientPort = 0; return c; }, [
		{ field: 'daikin.authMode', message: 'authMode must be developer_portal, mobile_app, or local', value: 'cloud' },
	]],
	['daikin.httpTransport invalid', (c) => { c.daikin.httpTransport = 'wget'; return c; }, [
		{ field: 'daikin.httpTransport', message: 'httpTransport must be node or curl', value: 'wget' },
	]],
	['daikin.enableWebSocket not boolean', (c) => { c.daikin.enableWebSocket = 'yes'; return c; }, [
		{ field: 'daikin.enableWebSocket', message: 'enableWebSocket must be a boolean', value: 'yes' },
	]],
	['daikin.useMock not boolean', (c) => { c.daikin.useMock = 'yes'; return c; }, [
		{ field: 'daikin.useMock', message: 'useMock must be a boolean', value: 'yes' },
	]],
	['daikin.mockId not string', (c) => { c.daikin.mockId = 5; return c; }, [
		{ field: 'daikin.mockId', message: 'mockId must be a string or null', value: 5 },
	]],
	['daikin.local.devices empty in local mode', (c) => { c.daikin.authMode = 'local'; return c; }, [
		{ field: 'daikin.local.devices', message: 'At least one local device IP (or discovery: true) is required when authMode is local', value: [] },
	]],
	['localModeOrder', (c) => { c.daikin.authMode = 'local'; c.daikin.httpTransport = 'wget'; c.daikin.local.devices = []; return c; }, [
		{ field: 'daikin.httpTransport', message: 'httpTransport must be node or curl', value: 'wget' },
		{ field: 'daikin.local.devices', message: 'At least one local device IP (or discovery: true) is required when authMode is local', value: [] },
	]],
	['local mode with discovery only', (c) => { c.daikin.authMode = 'local'; c.daikin.local.discovery = true; return c; }, []],
	['daikin.local.discovery not boolean', (c) => { c.daikin.local.discovery = 'yes'; return c; }, [
		{ field: 'daikin.local.discovery', message: 'Must be a boolean', value: 'yes' },
	]],
	['local mode skips cloud checks', (c) => { c.daikin.authMode = 'local'; c.daikin.local.devices = [{ ip: '192.168.1.50' }]; delete c.daikin.clientID; c.daikin.clientPort = 0; return c; }, []],
	['daikin.email missing (mobile_app)', (c) => { c.daikin.authMode = 'mobile_app'; c.daikin.password = 'pw'; return c; }, [
		{ field: 'daikin.email', message: 'Daikin email is required for mobile_app auth mode', value: null },
	]],
	['daikin.password blank (mobile_app, masked)', (c) => { c.daikin.authMode = 'mobile_app'; c.daikin.email = 'a@b.c'; c.daikin.password = '   '; return c; }, [
		{ field: 'daikin.password', message: 'Daikin password is required for mobile_app auth mode', value: '***' },
	]],
	['daikin.password missing (mobile_app)', (c) => { c.daikin.authMode = 'mobile_app'; c.daikin.email = 'a@b.c'; return c; }, [
		{ field: 'daikin.password', message: 'Daikin password is required for mobile_app auth mode', value: null },
	]],
	['daikin.clientID missing', (c) => { c.daikin.clientID = null; return c; }, [
		{ field: 'daikin.clientID', message: 'Daikin clientID is required and cannot be empty', value: null },
	]],
	['daikin.clientSecret blank (masked)', (c) => { c.daikin.clientSecret = '  '; return c; }, [
		{ field: 'daikin.clientSecret', message: 'Daikin clientSecret is required and cannot be empty', value: '***' },
	]],
	['daikin.clientSecret missing', (c) => { c.daikin.clientSecret = null; return c; }, [
		{ field: 'daikin.clientSecret', message: 'Daikin clientSecret is required and cannot be empty', value: null },
	]],
	['daikin.clientURL empty', (c) => { c.daikin.clientURL = ''; return c; }, [
		{ field: 'daikin.clientURL', message: 'Client URL is required and cannot be empty', value: '' },
	]],
	['daikin.clientURL invalid', (c) => { c.daikin.clientURL = 'not a url!'; return c; }, [
		{ field: 'daikin.clientURL', message: 'URL must be a valid IP address, hostname, or full URL (http:// or https://)', value: 'not a url!' },
	]],
	['daikin.clientURL hostname accepted', (c) => { c.daikin.clientURL = 'my-host.local'; return c; }, []],
	['daikin.authorizationTimeoutSeconds not integer', (c) => { c.daikin.authorizationTimeoutSeconds = 90.5; return c; }, [
		{ field: 'daikin.authorizationTimeoutSeconds', message: 'Authorization timeout must be an integer (seconds)', value: 90.5 },
	]],
	['daikin.authorizationTimeoutSeconds out of range', (c) => { c.daikin.authorizationTimeoutSeconds = 30; return c; }, [
		{ field: 'daikin.authorizationTimeoutSeconds', message: 'Authorization timeout must be between 60 and 3600 seconds', value: 30 },
	]],
	['daikin.clientPort missing', (c) => { delete c.daikin.clientPort; return c; }, [
		{ field: 'daikin.clientPort', message: 'Client port is required' },
	]],
	['daikin.clientPort not integer', (c) => { c.daikin.clientPort = '8765'; return c; }, [
		{ field: 'daikin.clientPort', message: 'Client port must be an integer', value: '8765' },
	]],
	['daikin.clientPort out of range', (c) => { c.daikin.clientPort = 70000; return c; }, [
		{ field: 'daikin.clientPort', message: 'Client port must be between 1 and 65535', value: 70000 },
	]],
	['daikin.local.enabled not boolean', (c) => { c.daikin.local.enabled = 'yes'; return c; }, [
		{ field: 'daikin.local.enabled', message: 'Must be a boolean', value: 'yes' },
	]],
	['daikin.local.timeoutMs not integer', (c) => { c.daikin.local.timeoutMs = 1000.5; return c; }, [
		{ field: 'daikin.local.timeoutMs', message: 'Must be an integer (milliseconds)', value: 1000.5 },
	]],
	['daikin.local.timeoutMs out of range', (c) => { c.daikin.local.timeoutMs = 100; return c; }, [
		{ field: 'daikin.local.timeoutMs', message: 'Must be between 500 and 30000 milliseconds', value: 100 },
	]],
	['daikin.local.probeIntervalMinutes not integer', (c) => { c.daikin.local.probeIntervalMinutes = '5'; return c; }, [
		{ field: 'daikin.local.probeIntervalMinutes', message: 'Must be an integer (minutes)', value: '5' },
	]],
	['daikin.local.probeIntervalMinutes out of range', (c) => { c.daikin.local.probeIntervalMinutes = 0; return c; }, [
		{ field: 'daikin.local.probeIntervalMinutes', message: 'Must be between 1 and 60 minutes', value: 0 },
	]],
	['daikin.local.pollIntervalSeconds not integer', (c) => { c.daikin.local.pollIntervalSeconds = 60.5; return c; }, [
		{ field: 'daikin.local.pollIntervalSeconds', message: 'Must be an integer (seconds)', value: 60.5 },
	]],
	['daikin.local.pollIntervalSeconds out of range', (c) => { c.daikin.local.pollIntervalSeconds = 4; return c; }, [
		{ field: 'daikin.local.pollIntervalSeconds', message: 'Must be between 5 and 300 seconds', value: 4 },
	]],
	['daikin.local.devices not array', (c) => { c.daikin.local.devices = '192.168.1.50'; return c; }, [
		{ field: 'daikin.local.devices', message: 'Must be an array of { ip: string }', value: '192.168.1.50' },
	]],
	['daikin.local.devices entry not object', (c) => { c.daikin.local.devices = [{ ip: '192.168.1.50' }, null]; return c; }, [
		{ field: 'daikin.local.devices[1]', message: 'Must be an object with ip', value: null },
	]],
	['daikin.local.devices entry bad ip', (c) => { c.daikin.local.devices = [{ ip: '192.168.1.256' }, { ip: 42 }]; return c; }, [
		{ field: 'daikin.local.devices[0].ip', message: 'Must be a valid IPv4 address', value: '192.168.1.256' },
		{ field: 'daikin.local.devices[1].ip', message: 'Must be a valid IPv4 address', value: 42 },
	]],
	['daikin.local.overrides non-empty array', (c) => { c.daikin.local.overrides = ['192.168.1.51']; return c; }, [
		{ field: 'daikin.local.overrides', message: 'Must be an object mapping cloud UUID to IPv4 address (empty array is allowed)', value: ["192.168.1.51"] },
	]],
	['daikin.local.overrides empty array accepted', (c) => { c.daikin.local.overrides = []; return c; }, []],
	['daikin.local.overrides not object', (c) => { c.daikin.local.overrides = 'x'; return c; }, [
		{ field: 'daikin.local.overrides', message: 'Must be an object mapping cloud UUID to IPv4 address', value: 'x' },
	]],
	['daikin.local.overrides empty key', (c) => { c.daikin.local.overrides = { ' ': '192.168.1.51' }; return c; }, [
		{ field: 'daikin.local.overrides', message: 'Keys must be non-empty cloud device UUIDs', value: ' ' },
	]],
	['daikin.local.overrides bad ip', (c) => { c.daikin.local.overrides = { 'uuid-1': '192.168.1', 'uuid-2': '10.0.0.2' }; return c; }, [
		{ field: 'daikin.local.overrides.uuid-1', message: 'Must be a valid IPv4 address', value: '192.168.1' },
	]],
	['mqtt.host missing', (c) => { c.mqtt.host = null; return c; }, [
		{ field: 'mqtt.host', message: 'MQTT broker IP address or hostname is required', value: null },
	]],
	['mqtt.host invalid', (c) => { c.mqtt.host = 'bad host!'; return c; }, [
		{ field: 'mqtt.host', message: 'IP address or hostname format is not valid', value: 'bad host!' },
	]],
	['mqtt.port missing', (c) => { delete c.mqtt.port; return c; }, [
		{ field: 'mqtt.port', message: 'MQTT broker port is required' },
	]],
	['mqtt.port not integer', (c) => { c.mqtt.port = 1883.5; return c; }, [
		{ field: 'mqtt.port', message: 'MQTT broker port must be an integer', value: 1883.5 },
	]],
	['mqtt.port out of range', (c) => { c.mqtt.port = 0; return c; }, [
		{ field: 'mqtt.port', message: 'MQTT broker port must be between 1 and 65535', value: 0 },
	]],
	['mqtt.auth not boolean', (c) => { c.mqtt.auth = 'no'; return c; }, [
		{ field: 'mqtt.auth', message: 'Auth value must be a boolean (true/false)', value: 'no' },
	]],
	['mqtt.username missing (auth)', (c) => { c.mqtt.auth = true; c.mqtt.password = 'pw'; return c; }, [
		{ field: 'mqtt.username', message: 'MQTT username is required when auth is enabled', value: null },
	]],
	['mqtt.password blank (auth, masked)', (c) => { c.mqtt.auth = true; c.mqtt.username = 'u'; c.mqtt.password = ' '; return c; }, [
		{ field: 'mqtt.password', message: 'MQTT password is required when auth is enabled', value: '***' },
	]],
	['mqtt.password missing (auth)', (c) => { c.mqtt.auth = true; c.mqtt.username = 'u'; return c; }, [
		{ field: 'mqtt.password', message: 'MQTT password is required when auth is enabled', value: null },
	]],
	['mqtt.connectTimeout missing', (c) => { c.mqtt.connectTimeout = null; return c; }, [
		{ field: 'mqtt.connectTimeout', message: 'Connection timeout is required', value: null },
	]],
	['mqtt.connectTimeout negative', (c) => { c.mqtt.connectTimeout = -1; return c; }, [
		{ field: 'mqtt.connectTimeout', message: 'Connection timeout must be a positive number (in milliseconds)', value: -1 },
	]],
	['mqtt.connectTimeout out of range', (c) => { c.mqtt.connectTimeout = 500; return c; }, [
		{ field: 'mqtt.connectTimeout', message: 'Connection timeout must be between 1000 and 60000 milliseconds', value: 500 },
	]],
	['mqtt.reconnectPeriod missing', (c) => { delete c.mqtt.reconnectPeriod; return c; }, [
		{ field: 'mqtt.reconnectPeriod', message: 'Reconnection period is required' },
	]],
	['mqtt.reconnectPeriod negative', (c) => { c.mqtt.reconnectPeriod = -1; return c; }, [
		{ field: 'mqtt.reconnectPeriod', message: 'Reconnection period must be a positive number or zero (in milliseconds)', value: -1 },
	]],
	['mqtt.reconnectPeriod too large', (c) => { c.mqtt.reconnectPeriod = 400000; return c; }, [
		{ field: 'mqtt.reconnectPeriod', message: 'Reconnection period should not exceed 300000 milliseconds (5 minutes)', value: 400000 },
	]],
	['mqtt.topic empty', (c) => { c.mqtt.topic = '  '; return c; }, [
		{ field: 'mqtt.topic', message: 'Base MQTT topic is required and cannot be empty', value: '  ' },
	]],
	['mqtt.topic invalid chars', (c) => { c.mqtt.topic = 'daikin/#'; return c; }, [
		{ field: 'mqtt.topic', message: 'MQTT topic cannot contain characters #, + or $', value: 'daikin/#' },
	]],
	['integration.jeedom not boolean', (c) => { c.integration.jeedom = 'yes'; return c; }, [
		{ field: 'integration.jeedom', message: 'Value must be a boolean (true/false)', value: 'yes' },
	]],
	['integration.homeassistant.enabled not boolean', (c) => { c.integration.homeassistant.enabled = 'yes'; return c; }, [
		{ field: 'integration.homeassistant.enabled', message: 'Enabled value must be a boolean (true/false)', value: 'yes' },
	]],
	['integration.homeassistant.discoveryPrefix empty', (c) => { c.integration.homeassistant.discoveryPrefix = ''; return c; }, [
		{ field: 'integration.homeassistant.discoveryPrefix', message: 'Discovery prefix must be a non-empty string', value: '' },
	]],
	['integration.homeassistant.discoveryPrefix invalid chars', (c) => { c.integration.homeassistant.discoveryPrefix = 'home assistant'; return c; }, [
		{ field: 'integration.homeassistant.discoveryPrefix', message: 'Discovery prefix can only contain letters, numbers, dashes and underscores', value: 'home assistant' },
	]],
	['integration absent accepted', (c) => { delete c.integration; return c; }, []],
	['optional keys absent accepted', (c) => { for (const k of ['actionRefreshMode', 'actionRefreshDelaySeconds', 'actionRefreshStrategy', 'mergeWithPollWindowMinutes', 'commandCoalesceMs', 'energyStatsRefreshTime', 'dynamicFallback', 'exposeReadOnly', 'publishOnDelta', 'polling']) delete c.system[k]; for (const k of ['authMode', 'httpTransport', 'enableWebSocket', 'useMock', 'mockId', 'authorizationTimeoutSeconds']) delete c.daikin[k]; c.daikin.local = {}; delete c.integration.homeassistant.discoveryPrefix; return c; }, []],
	['empty PHP arrays as sections accepted', (c) => { c.daikin.local = []; c.integration = []; return c; }, []],
	['several sections, errors in code order', (c) => { c.integration.jeedom = 1; c.mqtt.topic = '+'; c.mqtt.port = 'x'; c.daikin.clientPort = -1; c.daikin.local.timeoutMs = 1; c.system.publishOnDelta = 0; c.system.polling.nightEnd = -1; c.system.logLevel = 'trace'; return c; }, [
		{ field: 'system.logLevel', message: 'Log level must be one of: error, warn, info, debug, verbose', value: 'trace' },
		{ field: 'system.polling.nightEnd', message: 'Night period end hour must be between 0 and 23', value: -1 },
		{ field: 'system.publishOnDelta', message: 'publishOnDelta must be a boolean', value: 0 },
		{ field: 'daikin.local.timeoutMs', message: 'Must be between 500 and 30000 milliseconds', value: 1 },
		{ field: 'daikin.clientPort', message: 'Client port must be between 1 and 65535', value: -1 },
		{ field: 'mqtt.port', message: 'MQTT broker port must be an integer', value: 'x' },
		{ field: 'mqtt.topic', message: 'MQTT topic cannot contain characters #, + or $', value: '+' },
		{ field: 'integration.jeedom', message: 'Value must be a boolean (true/false)', value: 1 },
	]],
];

let failed = 0;
for (const [name, mutate, expected] of cases) {
	try {
		assert.deepEqual(norm(errorsOf(mutate(structuredClone(base)))), norm(expected));
		console.log(`  ok  ${name}`);
	} catch (e) {
		failed++;
		console.error(`  FAIL ${name}\n${(e as Error).message}`);
	}
}

// Error message layout (logged at startup)
try {
	validateConfig({ ...structuredClone(base), mqtt: { ...base.mqtt, port: 0, password: 'secret', auth: true, username: null } });
	assert.fail('expected ConfigValidationError');
} catch (e) {
	assert.ok(e instanceof ConfigValidationError);
	assert.equal(e.name, 'ConfigValidationError');
	assert.equal(e.message, [
		'Configuration validation errors:',
		'  - mqtt.port: MQTT broker port must be between 1 and 65535 (value: 0)',
		'  - mqtt.username: MQTT username is required when auth is enabled (value: null)',
	].join('\n'));
}

if (failed > 0) {
	console.error(`\n${failed} case(s) failed`);
	process.exit(1);
}
console.log(`\nAll ${cases.length} config validation cases passed`);
