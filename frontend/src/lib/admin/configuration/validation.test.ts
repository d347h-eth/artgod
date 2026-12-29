import { describe, expect, it } from 'vitest';
import {
	RPC_ENDPOINT_LIST_ENV_KEY,
	RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY
} from '@artgod/shared/config/rpc-endpoints';
import {
	BLOCK_EXPLORER_ADDRESS_PATH_TEMPLATE_ENV_KEY,
	BLOCK_EXPLORER_ADDRESS_PLACEHOLDER,
	BLOCK_EXPLORER_BASE_URL_ENV_KEY,
	BLOCK_EXPLORER_BLOCK_NUMBER_PLACEHOLDER,
	BLOCK_EXPLORER_BLOCK_PATH_TEMPLATE_ENV_KEY,
	BLOCK_EXPLORER_TX_HASH_PLACEHOLDER,
	BLOCK_EXPLORER_TX_PATH_TEMPLATE_ENV_KEY,
	BLOCK_EXPLORER_VALIDATION_RULES
} from '@artgod/shared/config/block-explorer';
import { TCP_PORT_RANGE } from '@artgod/shared/config/tcp-port';
import {
	parseRpcEndpointResilienceConfig,
	RPC_RESILIENCE_ENV_KEY
} from '@artgod/shared/config/rpc-resilience';
import {
	getSettingDefaultNumber,
	SETTINGS_KEY
} from '@artgod/shared/config/generated-settings-defaults';
import { createAdminConfigObservabilityFixture } from '$lib/e2e/admin-config-observability-fixtures';
import {
	ADMIN_CONFIG_VALIDATION_RULES,
	formatLaunchConfigIssueSummary,
	resolveAdminConfigValidationIssues,
	resolveAdminLaunchConfigIssues
} from './validation';
import type { AdminConfigField, AdminConfigState } from './ports';

const RPC_URL_FIELD: AdminConfigField = {
	key: RPC_ENDPOINT_LIST_ENV_KEY,
	label: 'rpc endpoints',
	inputKind: 'weighted_endpoint_list',
	secret: false,
	options: [],
	help: '',
	requiredForLaunch: true,
	validation: ADMIN_CONFIG_VALIDATION_RULES.rpcEndpointList,
	view: 'basic'
};

describe('RPC numeric limits', () => {
	const rateField: AdminConfigField = {
		...RPC_URL_FIELD,
		key: RPC_RESILIENCE_ENV_KEY.RateLimitRequestsPerSecond,
		label: 'rpc requests/sec per endpoint',
		inputKind: 'text',
		requiredForLaunch: false,
		validation: ADMIN_CONFIG_VALIDATION_RULES.positiveNumber
	};
	const config: AdminConfigState = {
		configured: true,
		envFilePath: '',
		envFileExists: false,
		settingsFilePath: '',
		settingsFileExists: false,
		autoLaunchOnStartup: false,
		values: {},
		defaults: {},
		groups: [{ id: 'test', label: 'test', fields: [rateField] }]
	};
	it.each(['1.5', '0.05', '5'])(
		'accepts the same positive decimal %s as runtime config',
		(value) => {
			expect(resolveAdminConfigValidationIssues(config, { [rateField.key]: value })).toEqual([]);
			expect(
				parseRpcEndpointResilienceConfig({ [rateField.key]: value }).rateLimiter
			).toMatchObject({ requestsPerSecond: Number(value) });
		}
	);
	it.each(['0', '-1', 'Infinity', 'NaN', 'unlimited'])(
		'rejects invalid numeric value %s',
		(value) => {
			expect(resolveAdminConfigValidationIssues(config, { [rateField.key]: value })).toHaveLength(
				1
			);
			expect(() => parseRpcEndpointResilienceConfig({ [rateField.key]: value })).toThrow(
				rateField.key
			);
		}
	);
});

const RPC_WS_URL_FIELD: AdminConfigField = {
	key: RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY,
	label: 'rpc ws endpoints',
	inputKind: 'weighted_endpoint_list',
	secret: false,
	options: [],
	help: '',
	requiredForLaunch: false,
	validation: ADMIN_CONFIG_VALIDATION_RULES.websocketEndpointList,
	view: 'basic'
};

const DESKTOP_LOG_RETENTION_HOURS_FIELD: AdminConfigField = {
	key: 'DESKTOP_LOG_RETENTION_HOURS',
	label: 'desktop log retention hours',
	inputKind: 'text',
	secret: false,
	options: [],
	help: '',
	requiredForLaunch: false,
	validation: ADMIN_CONFIG_VALIDATION_RULES.positiveInteger,
	view: 'basic'
};

const METRICS_PORT_FIELD: AdminConfigField = {
	key: 'TEST_METRICS_PORT',
	label: 'metrics TCP port',
	inputKind: 'text',
	secret: false,
	options: [],
	help: '',
	requiredForLaunch: false,
	validation: ADMIN_CONFIG_VALIDATION_RULES.tcpPort,
	view: 'advanced'
};

const BLOCK_EXPLORER_BASE_FIELD: AdminConfigField = {
	key: BLOCK_EXPLORER_BASE_URL_ENV_KEY,
	label: 'block explorer URL base',
	inputKind: 'text',
	secret: false,
	options: [],
	help: '',
	requiredForLaunch: false,
	validation: BLOCK_EXPLORER_VALIDATION_RULES.BaseUrl,
	view: 'basic'
};

const BLOCK_EXPLORER_TX_PATH_FIELD: AdminConfigField = {
	key: BLOCK_EXPLORER_TX_PATH_TEMPLATE_ENV_KEY,
	label: 'transaction lookup path',
	inputKind: 'text',
	secret: false,
	options: [],
	help: '',
	requiredForLaunch: false,
	validation: BLOCK_EXPLORER_VALIDATION_RULES.TransactionPathTemplate,
	view: 'basic'
};

const BLOCK_EXPLORER_ADDRESS_PATH_FIELD: AdminConfigField = {
	key: BLOCK_EXPLORER_ADDRESS_PATH_TEMPLATE_ENV_KEY,
	label: 'address lookup path',
	inputKind: 'text',
	secret: false,
	options: [],
	help: '',
	requiredForLaunch: false,
	validation: BLOCK_EXPLORER_VALIDATION_RULES.AddressPathTemplate,
	view: 'basic'
};

const BLOCK_EXPLORER_BLOCK_PATH_FIELD: AdminConfigField = {
	key: BLOCK_EXPLORER_BLOCK_PATH_TEMPLATE_ENV_KEY,
	label: 'block lookup path',
	inputKind: 'text',
	secret: false,
	options: [],
	help: '',
	requiredForLaunch: false,
	validation: BLOCK_EXPLORER_VALIDATION_RULES.BlockPathTemplate,
	view: 'basic'
};

function config(
	values: Record<string, string>,
	fields: AdminConfigField[] = [RPC_URL_FIELD]
): AdminConfigState {
	return {
		configured: false,
		envFilePath: '/tmp/.env',
		envFileExists: false,
		settingsFilePath: '/tmp/settings.json',
		settingsFileExists: false,
		autoLaunchOnStartup: false,
		values,
		defaults: {},
		groups: [
			{
				id: 'chain-rpc',
				label: 'chain rpc',
				fields
			}
		]
	};
}

describe('admin config validation', () => {
	it('reports missing launch-required values', () => {
		const issues = resolveAdminLaunchConfigIssues(config({ [RPC_ENDPOINT_LIST_ENV_KEY]: '' }));

		expect(issues.map((issue) => issue.key)).toEqual([RPC_ENDPOINT_LIST_ENV_KEY]);
		expect(formatLaunchConfigIssueSummary(issues)).toBe(
			`Required configuration is missing: ${RPC_ENDPOINT_LIST_ENV_KEY}`
		);
	});

	it('reports invalid launch-required URLs', () => {
		const issues = resolveAdminConfigValidationIssues(
			config({ [RPC_ENDPOINT_LIST_ENV_KEY]: 'not a url' }),
			{
				[RPC_ENDPOINT_LIST_ENV_KEY]: 'not a url'
			}
		);

		expect(issues.map((issue) => issue.kind)).toEqual(['url']);
		expect(formatLaunchConfigIssueSummary(issues)).toBe(
			`Required configuration is missing or invalid: ${RPC_ENDPOINT_LIST_ENV_KEY}`
		);
	});

	it('accepts supported RPC endpoint config values', () => {
		expect(
			resolveAdminLaunchConfigIssues(
				config({
					[RPC_ENDPOINT_LIST_ENV_KEY]:
						'[{"url":"https://rpc-a.example","weight":2},{"url":"https://rpc-b.example","weight":1}]'
				})
			)
		).toEqual([]);
	});

	it('rejects plain URL RPC endpoint values', () => {
		const issues = resolveAdminLaunchConfigIssues(
			config({ [RPC_ENDPOINT_LIST_ENV_KEY]: 'https://rpc.example' })
		);

		expect(issues.map((issue) => issue.kind)).toEqual(['url']);
		expect(issues.map((issue) => issue.message)).toEqual([
			`Invalid ${RPC_ENDPOINT_LIST_ENV_KEY}: endpoint list must be a JSON array`
		]);
	});

	it('rejects websocket RPC endpoints for the HTTP JSON-RPC pool', () => {
		const issues = resolveAdminLaunchConfigIssues(
			config({ [RPC_ENDPOINT_LIST_ENV_KEY]: '[{"url":"wss://rpc.example","weight":1}]' })
		);

		expect(issues.map((issue) => issue.kind)).toEqual(['url']);
	});

	it('rejects URLs without an explicit scheme separator', () => {
		const issues = resolveAdminLaunchConfigIssues(
			config({ [RPC_ENDPOINT_LIST_ENV_KEY]: '[{"url":"https:localhost:8545","weight":1}]' })
		);

		expect(issues.map((issue) => issue.kind)).toEqual(['url']);
	});

	it('accepts supported websocket endpoint config values', () => {
		expect(
			resolveAdminConfigValidationIssues(
				config(
					{
						[RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY]:
							'[{"url":"wss://ws-a.example","weight":2},{"url":"ws://127.0.0.1:8546"}]'
					},
					[RPC_WS_URL_FIELD]
				),
				{
					[RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY]:
						'[{"url":"wss://ws-a.example","weight":2},{"url":"ws://127.0.0.1:8546"}]'
				}
			)
		).toEqual([]);
	});

	it('rejects plain websocket URL endpoint values', () => {
		const issues = resolveAdminConfigValidationIssues(
			config({ [RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY]: 'wss://ws.example' }, [RPC_WS_URL_FIELD]),
			{
				[RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY]: 'wss://ws.example'
			}
		);

		expect(issues.map((issue) => issue.kind)).toEqual(['url']);
		expect(issues.map((issue) => issue.message)).toEqual([
			`Invalid ${RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY}: endpoint list must be a JSON array`
		]);
	});

	it('rejects non-websocket schemes for websocket endpoint pools', () => {
		const issues = resolveAdminConfigValidationIssues(
			config(
				{ [RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY]: '[{"url":"https://rpc.example","weight":1}]' },
				[RPC_WS_URL_FIELD]
			),
			{
				[RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY]: '[{"url":"https://rpc.example","weight":1}]'
			}
		);

		expect(issues.map((issue) => issue.kind)).toEqual(['url']);
		expect(issues.map((issue) => issue.message)).toEqual([
			`Invalid ${RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY}: endpoint 1 URL is invalid`
		]);
	});

	it('validates positive integer fields', () => {
		expect(
			resolveAdminConfigValidationIssues(
				config({ DESKTOP_LOG_RETENTION_HOURS: '48' }, [DESKTOP_LOG_RETENTION_HOURS_FIELD]),
				{
					DESKTOP_LOG_RETENTION_HOURS: '48'
				}
			)
		).toEqual([]);

		const issues = resolveAdminConfigValidationIssues(
			config({ DESKTOP_LOG_RETENTION_HOURS: '0' }, [DESKTOP_LOG_RETENTION_HOURS_FIELD]),
			{
				DESKTOP_LOG_RETENTION_HOURS: '0'
			}
		);

		expect(issues.map((issue) => issue.kind)).toEqual(['integer']);
		expect(issues.map((issue) => issue.message)).toEqual([
			'DESKTOP_LOG_RETENTION_HOURS must be a positive whole number.'
		]);
	});

	it.each([
		[SETTINGS_KEY.DESKTOP_RUNTIME_IDENTITY_LIFETIME_DAYS, 1, 3650],
		[SETTINGS_KEY.DESKTOP_BROWSER_SESSION_LIFETIME_DAYS, 1, 3650],
		[SETTINGS_KEY.DESKTOP_BROWSER_SESSION_IDLE_TIMEOUT_MINUTES, 0, 5256000]
	] as const)('checks the saved and launch-time range for %s', (key, min, max) => {
		const desktop = createAdminConfigObservabilityFixture();
		const field = desktop.groups
			.flatMap((group) => group.fields)
			.find((candidate) => candidate.key === key);
		if (!field) throw new Error(`Missing native setting: ${key}`);
		const entry = config({}, [field]);
		for (const value of [String(min), ' 30 ', String(max), desktop.defaults[key]]) {
			expect(resolveAdminConfigValidationIssues(entry, { [key]: value })).toEqual([]);
		}
		for (const value of [
			'',
			' ',
			String(min - 1),
			String(max + 1),
			'+1',
			'01',
			'1.5',
			'0x10',
			'1e2'
		]) {
			const values = { [key]: value };
			expect(resolveAdminConfigValidationIssues(entry, values)).toHaveLength(1);
			expect(resolveAdminLaunchConfigIssues(entry, values)).toHaveLength(1);
		}
	});

	it.each([
		'',
		' ',
		'1',
		'10485760',
		' 25 ',
		String(Number.MAX_SAFE_INTEGER),
		'9007199254740992',
		'9007199254740993',
		'1e7',
		'0x100000',
		'01',
		'+1',
		'1.0',
		'0',
		'-1'
	])('agrees with runtime response-limit validation for %j', (value) => {
		const key = RPC_RESILIENCE_ENV_KEY.HttpMaxResponseBodySizeBytes;
		const field: AdminConfigField = {
			...DESKTOP_LOG_RETENTION_HOURS_FIELD,
			key,
			label: 'rpc http response limit (bytes)',
			view: 'advanced'
		};
		const issues = resolveAdminConfigValidationIssues(config({ [key]: value }, [field]), {
			[key]: value
		});
		if (issues.length > 0) {
			expect(() => parseRpcEndpointResilienceConfig({ [key]: value })).toThrow(`Invalid ${key}`);
		} else {
			expect(parseRpcEndpointResilienceConfig({ [key]: value }).maxResponseBodySizeBytes).toBe(
				value.trim() ? Number(value) : getSettingDefaultNumber(key)
			);
		}
	});

	it('validates the operating-system TCP port range', () => {
		expect(
			resolveAdminConfigValidationIssues(
				config({ TEST_METRICS_PORT: String(TCP_PORT_RANGE.Maximum) }, [METRICS_PORT_FIELD]),
				{ TEST_METRICS_PORT: String(TCP_PORT_RANGE.Maximum) }
			)
		).toEqual([]);

		const issues = resolveAdminConfigValidationIssues(
			config({ TEST_METRICS_PORT: String(TCP_PORT_RANGE.Maximum + 1) }, [METRICS_PORT_FIELD]),
			{ TEST_METRICS_PORT: String(TCP_PORT_RANGE.Maximum + 1) }
		);

		expect(issues).toHaveLength(1);
		expect(issues[0]?.message).toBe(
			`${METRICS_PORT_FIELD.label} must be a whole number from ${TCP_PORT_RANGE.Minimum} to ${TCP_PORT_RANGE.Maximum}.`
		);

		const blankIssues = resolveAdminConfigValidationIssues(
			config({ TEST_METRICS_PORT: '' }, [METRICS_PORT_FIELD]),
			{ TEST_METRICS_PORT: '' }
		);
		expect(blankIssues).toHaveLength(1);
		expect(blankIssues[0]?.message).toBe(
			`${METRICS_PORT_FIELD.label} must be a whole number from ${TCP_PORT_RANGE.Minimum} to ${TCP_PORT_RANGE.Maximum}.`
		);
	});

	it('requires block explorer lookup templates to include their placeholders', () => {
		const issues = resolveAdminConfigValidationIssues(
			config(
				{
					[BLOCK_EXPLORER_TX_PATH_TEMPLATE_ENV_KEY]: '/tx/',
					[BLOCK_EXPLORER_ADDRESS_PATH_TEMPLATE_ENV_KEY]: '/address/',
					[BLOCK_EXPLORER_BLOCK_PATH_TEMPLATE_ENV_KEY]: '/block/'
				},
				[
					BLOCK_EXPLORER_TX_PATH_FIELD,
					BLOCK_EXPLORER_ADDRESS_PATH_FIELD,
					BLOCK_EXPLORER_BLOCK_PATH_FIELD
				]
			),
			{
				[BLOCK_EXPLORER_TX_PATH_TEMPLATE_ENV_KEY]: '/tx/',
				[BLOCK_EXPLORER_ADDRESS_PATH_TEMPLATE_ENV_KEY]: '/address/',
				[BLOCK_EXPLORER_BLOCK_PATH_TEMPLATE_ENV_KEY]: '/block/'
			}
		);

		expect(issues.map((issue) => issue.kind)).toEqual(['url', 'url', 'url']);
		expect(issues.map((issue) => issue.message)).toEqual([
			`${BLOCK_EXPLORER_TX_PATH_TEMPLATE_ENV_KEY} must include ${BLOCK_EXPLORER_TX_HASH_PLACEHOLDER}.`,
			`${BLOCK_EXPLORER_ADDRESS_PATH_TEMPLATE_ENV_KEY} must include ${BLOCK_EXPLORER_ADDRESS_PLACEHOLDER}.`,
			`${BLOCK_EXPLORER_BLOCK_PATH_TEMPLATE_ENV_KEY} must include ${BLOCK_EXPLORER_BLOCK_NUMBER_PLACEHOLDER}.`
		]);
	});

	it('requires block explorer lookup templates to be path/query fragments', () => {
		const issues = resolveAdminConfigValidationIssues(
			config(
				{
					[BLOCK_EXPLORER_TX_PATH_TEMPLATE_ENV_KEY]: `https://explorer.example/tx/${BLOCK_EXPLORER_TX_HASH_PLACEHOLDER}`
				},
				[BLOCK_EXPLORER_TX_PATH_FIELD]
			),
			{
				[BLOCK_EXPLORER_TX_PATH_TEMPLATE_ENV_KEY]: `https://explorer.example/tx/${BLOCK_EXPLORER_TX_HASH_PLACEHOLDER}`
			}
		);

		expect(issues.map((issue) => issue.kind)).toEqual(['url']);
		expect(issues.map((issue) => issue.message)).toEqual([
			`${BLOCK_EXPLORER_TX_PATH_TEMPLATE_ENV_KEY} must start with / or ?.`
		]);
	});

	it('accepts block explorer base URLs and lookup templates', () => {
		expect(
			resolveAdminConfigValidationIssues(
				config(
					{
						[BLOCK_EXPLORER_BASE_URL_ENV_KEY]: 'https://explorer.example',
						[BLOCK_EXPLORER_TX_PATH_TEMPLATE_ENV_KEY]: `/tx/${BLOCK_EXPLORER_TX_HASH_PLACEHOLDER}`,
						[BLOCK_EXPLORER_ADDRESS_PATH_TEMPLATE_ENV_KEY]: `/address/${BLOCK_EXPLORER_ADDRESS_PLACEHOLDER}`,
						[BLOCK_EXPLORER_BLOCK_PATH_TEMPLATE_ENV_KEY]: `/block/${BLOCK_EXPLORER_BLOCK_NUMBER_PLACEHOLDER}`
					},
					[
						BLOCK_EXPLORER_BASE_FIELD,
						BLOCK_EXPLORER_TX_PATH_FIELD,
						BLOCK_EXPLORER_ADDRESS_PATH_FIELD,
						BLOCK_EXPLORER_BLOCK_PATH_FIELD
					]
				),
				{
					[BLOCK_EXPLORER_BASE_URL_ENV_KEY]: 'https://explorer.example',
					[BLOCK_EXPLORER_TX_PATH_TEMPLATE_ENV_KEY]: `/tx/${BLOCK_EXPLORER_TX_HASH_PLACEHOLDER}`,
					[BLOCK_EXPLORER_ADDRESS_PATH_TEMPLATE_ENV_KEY]: `/address/${BLOCK_EXPLORER_ADDRESS_PLACEHOLDER}`,
					[BLOCK_EXPLORER_BLOCK_PATH_TEMPLATE_ENV_KEY]: `/block/${BLOCK_EXPLORER_BLOCK_NUMBER_PLACEHOLDER}`
				}
			)
		).toEqual([]);
	});
});
