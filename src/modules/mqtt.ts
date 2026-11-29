import {connect} from "mqtt";
import {IClientOptions} from "mqtt/types/lib/client";
import {setMqttRepublishHandler, triggerMqttRepublish} from "./mqttLifecycle";
import {isShuttingDown} from "./shutdown";

async function getOptions() {
	const clientId = `mqtt_${Math.random().toString(16).slice(3)}`
	const baseTopic = config.mqtt.topic;

	const option: IClientOptions = {
		clientId,
		clean: true,
		connectTimeout: config.mqtt.connectTimeout,
		username: (config.mqtt.auth === true && config.mqtt.username != null) ? config.mqtt.username : undefined,
		password: (config.mqtt.auth === true && config.mqtt.password != null) ? config.mqtt.password : undefined,
		reconnectPeriod: config.mqtt.reconnectPeriod,
		will: {
			topic: `${baseTopic}/system/bridge/availability`,
			payload: 'offline',
			qos: 0,
			retain: true,
		},
	};

	return option;
}

async function loadMQTTClient() {
	try {
		if (!config.mqtt) {
			throw new Error("MQTT configuration not found");
		}

		const options: IClientOptions = await getOptions();
		const mqttHost = `mqtt://${config.mqtt.host}:${config.mqtt.port}`;
		
		logger.info(`[mqtt.ts] => Connecting to MQTT broker: ${config.mqtt.host}:${config.mqtt.port}`);
		logger.debug(`[mqtt.ts] => Connection options: clientId=${options.clientId}, clean=${options.clean}, timeout=${options.connectTimeout}ms`);
		
		global.mqttClient = connect(mqttHost, options);

		// Handle MQTT events
		mqttClient.on('connect', () => {
			logger.info(`[mqtt.ts] => Connected to MQTT broker: ${mqttHost}`);
			// The broker may have lost retained state: forget what was sent so everything is republished
			lastPublished.clear();
			void (async () => {
				await publishConfig('availability', 'online');
				await triggerMqttRepublish();
			})().catch((error) => {
				logger.error(`[mqtt.ts] => Republish after connect failed: ${error instanceof Error ? error.message : String(error)}`);
			});
		});

		mqttClient.on('error', (error) => {
			logger.error(`[mqtt.ts] => MQTT connection error: ${error.message}`);
			if (error.stack) {
				logger.debug(`[mqtt.ts] => Stack trace: ${error.stack}`);
			}
		});

		mqttClient.on('close', () => {
			logger.warn(`[mqtt.ts] => MQTT connection closed`);
		});

		mqttClient.on('reconnect', () => {
			logger.info(`[mqtt.ts] => Reconnecting to MQTT broker...`);
		});

		mqttClient.on('offline', () => {
			logger.warn(`[mqtt.ts] => MQTT client offline`);
		});

		// Wait for connection before continuing
		return new Promise<void>((resolve, reject) => {
			const timeout = setTimeout(() => {
				reject(new Error(`MQTT connection timeout after ${config.mqtt.connectTimeout}ms`));
			}, config.mqtt.connectTimeout);

			mqttClient.once('connect', () => {
				clearTimeout(timeout);
				logger.info(`[mqtt.ts] => MQTT connection established successfully`);
				resolve();
			});

			mqttClient.once('error', (error) => {
				clearTimeout(timeout);
				reject(error);
			});
		});
	} catch (error) {
		logger.error(`[mqtt.ts] => Error initializing MQTT client: ${error instanceof Error ? error.message : String(error)}`);
		if (error instanceof Error && error.stack) {
			logger.debug(`[mqtt.ts] => Stack trace: ${error.stack}`);
		}
		throw error;
	}
}

// Last payload successfully published per relative topic (local to this connection, not the shared cache)
const lastPublished = new Map<string, string>();

async function publishToMQTT(topic: string, data: string): Promise<void> {
	try {
		if (isShuttingDown()) {
			logger.debug(`[mqtt.ts] => Skipping publish to ${topic} during shutdown`);
			return;
		}

		if (!global.mqttClient) {
			throw new Error("MQTT client not initialized");
		}

		if (mqttClient.disconnecting) {
			logger.debug(`[mqtt.ts] => Skipping publish to ${topic}, MQTT client is disconnecting`);
			return;
		}

		if (!mqttClient.connected) {
			logger.warn(`[mqtt.ts] => MQTT client not connected, attempting to publish to topic: ${topic}`);
		}

		if (config.system?.publishOnDelta !== false && lastPublished.get(topic) === data) {
			logger.debug(`[mqtt.ts] => Identical data already published for ${topic}, publication skipped`);
			return;
		}

		const fullTopic = config.mqtt.topic + "/" + topic;
		const dataSize = Buffer.byteLength(data, 'utf8');
		
		logger.debug(`[mqtt.ts] => Publishing to ${fullTopic} (${dataSize} bytes)`);

		return new Promise<void>((resolve, reject) => {
			const publishTimeout = setTimeout(() => {
				reject(new Error(`Timeout publishing to ${fullTopic}`));
			}, 5000); // 5 second timeout

			mqttClient.publish(fullTopic, data, {qos: 0, retain: true}, (error) => {
				clearTimeout(publishTimeout);
				
				if (error) {
					logger.error(`[mqtt.ts] => Error publishing to ${fullTopic}: ${error.message}`);
					if (error.stack) {
						logger.debug(`[mqtt.ts] => Stack trace: ${error.stack}`);
					}
					reject(error);
				} else {
					lastPublished.set(topic, data);
					logger.debug(`[mqtt.ts] => Data published successfully to ${fullTopic}`);
					resolve();
				}
			});
		});
	} catch (error) {
		logger.error(`[mqtt.ts] => Error in publishToMQTT for topic ${topic}: ${error instanceof Error ? error.message : String(error)}`);
		if (error instanceof Error && error.stack) {
			logger.debug(`[mqtt.ts] => Stack trace: ${error.stack}`);
		}
		throw error;
	}
}

async function publishConfig(key: string, value: string | boolean) {
	await publishToMQTT('system/bridge/'+key, String(value))
}

const STALE_RETAINED_TOPICS = [
	'system/bridge/availability',
];

const LEGACY_RETAINED_TOPICS = [
	'system/bridge/authorization_timeout',
];

async function clearRetainedTopic(relativeTopic: string): Promise<void> {
	if (!global.mqttClient) {
		throw new Error("MQTT client not initialized");
	}

	const fullTopic = config.mqtt.topic + '/' + relativeTopic;
	logger.debug(`[mqtt.ts] => Clearing retained message on ${fullTopic}`);

	lastPublished.delete(relativeTopic);

	return new Promise<void>((resolve, reject) => {
		const publishTimeout = setTimeout(() => {
			reject(new Error(`Timeout clearing retained message on ${fullTopic}`));
		}, 5000);

		mqttClient.publish(fullTopic, '', {qos: 0, retain: true}, (error) => {
			clearTimeout(publishTimeout);

			if (error) {
				logger.error(`[mqtt.ts] => Error clearing retained message on ${fullTopic}: ${error.message}`);
				reject(error);
				return;
			}

			logger.debug(`[mqtt.ts] => Retained message cleared on ${fullTopic}`);
			resolve();
		});
	});
}

async function cleanStaleMqttTopics(): Promise<void> {
	logger.info('[mqtt.ts] => Cleaning stale retained MQTT topics');
	const topicsToClear = [...STALE_RETAINED_TOPICS, ...LEGACY_RETAINED_TOPICS];
	for (const topic of topicsToClear) {
		try {
			await clearRetainedTopic(topic);
		} catch (error) {
			logger.warn(`[mqtt.ts] => Could not clear retained topic ${topic}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
}

export {
	loadMQTTClient,
	publishToMQTT,
	publishConfig,
	cleanStaleMqttTopics,
	setMqttRepublishHandler,
}
