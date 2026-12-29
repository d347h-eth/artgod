import type { AdminConfigField, AdminConfigState } from '$lib/admin/configuration/ports';
import {
	parseRpcEndpointConfigList,
	parseRpcWebSocketEndpointConfigList
} from '@artgod/shared/config/rpc-endpoints';
import {
	isBlockExplorerValidationRule,
	parseBlockExplorerConfigValueByValidationRule
} from '@artgod/shared/config/block-explorer';
import { TCP_PORT_RANGE, isTcpPort } from '@artgod/shared/config/tcp-port';
import { SETTINGS_VALIDATION_RULE } from '@artgod/shared/config/generated-settings-validation-rules';
import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
import { isPositiveInteger, isPositiveNumber } from '@artgod/shared/utils/env';

export const ADMIN_CONFIG_VALIDATION_RULES = {
	url: SETTINGS_VALIDATION_RULE.Url,
	positiveInteger: SETTINGS_VALIDATION_RULE.PositiveInteger,
	desktopLifetimeDays: SETTINGS_VALIDATION_RULE.DesktopLifetimeDays,
	desktopIdleMinutes: SETTINGS_VALIDATION_RULE.DesktopIdleMinutes,
	positiveNumber: SETTINGS_VALIDATION_RULE.PositiveNumber,
	tcpPort: SETTINGS_VALIDATION_RULE.TcpPort,
	rpcEndpointList: SETTINGS_VALIDATION_RULE.RpcEndpointList,
	websocketEndpointList: SETTINGS_VALIDATION_RULE.WebSocketEndpointList
} as const;

export const ADMIN_CONFIG_VALIDATION_ISSUE_KINDS = {
	required: 'required',
	url: 'url',
	integer: 'integer',
	number: 'number'
} as const;

export type AdminConfigValidationIssueKind =
	(typeof ADMIN_CONFIG_VALIDATION_ISSUE_KINDS)[keyof typeof ADMIN_CONFIG_VALIDATION_ISSUE_KINDS];

export type AdminConfigValidationIssue = {
	key: string;
	label: string;
	kind: AdminConfigValidationIssueKind;
	message: string;
	requiredForLaunch: boolean;
};

const SUPPORTED_URL_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);
const EXPLICIT_URL_SCHEME_PATTERN = /^(https?|wss?):\/\//;

// Validates every manifest-backed setting against lightweight frontend rules.
export function resolveAdminConfigValidationIssues(
	config: AdminConfigState | null,
	values: Record<string, string>
): AdminConfigValidationIssue[] {
	if (!config) {
		return [];
	}
	return flattenConfigFields(config)
		.map((field) => validateAdminConfigField(field, values[field.key] ?? ''))
		.filter((issue): issue is AdminConfigValidationIssue => issue !== null);
}

// Returns launch-blocking configuration issues in manifest order.
export function resolveAdminLaunchConfigIssues(
	config: AdminConfigState | null,
	values: Record<string, string> | null = null
): AdminConfigValidationIssue[] {
	if (!config) {
		return [];
	}
	const effectiveValues = values ?? config.values;
	return flattenConfigFields(config)
		.filter((field) => field.requiredForLaunch)
		.map((field) => validateAdminConfigField(field, effectiveValues[field.key] ?? ''))
		.filter((issue): issue is AdminConfigValidationIssue => issue !== null);
}

export function formatLaunchConfigIssueSummary(
	issues: AdminConfigValidationIssue[]
): string | null {
	if (issues.length === 0) {
		return null;
	}
	const keys = issues.map((issue) => issue.key).join(', ');
	const hasInvalidValue = issues.some(
		(issue) => issue.kind !== ADMIN_CONFIG_VALIDATION_ISSUE_KINDS.required
	);
	return hasInvalidValue
		? `Required configuration is missing or invalid: ${keys}`
		: `Required configuration is missing: ${keys}`;
}

export function validateAdminConfigField(
	field: AdminConfigField,
	value: string
): AdminConfigValidationIssue | null {
	const trimmed = value.trim();
	if (isBlockExplorerValidationRule(field.validation)) {
		try {
			parseBlockExplorerConfigValueByValidationRule(field.validation, value);
		} catch (error) {
			return buildValidationIssue(
				field,
				ADMIN_CONFIG_VALIDATION_ISSUE_KINDS.url,
				error instanceof Error
					? error.message
					: `${field.key} must be a valid block explorer config value.`
			);
		}
		return null;
	}
	if (field.requiredForLaunch && trimmed.length === 0) {
		return buildValidationIssue(
			field,
			ADMIN_CONFIG_VALIDATION_ISSUE_KINDS.required,
			`${field.key} is required for app launch.`
		);
	}
	const idle = field.validation === ADMIN_CONFIG_VALIDATION_RULES.desktopIdleMinutes;
	if (idle || field.validation === ADMIN_CONFIG_VALIDATION_RULES.desktopLifetimeDays) {
		const days = RUNTIME_SECURITY.limits.desktopLifetimeDays;
		const maximum = idle ? days * 24 * 60 : days;
		if (idle && trimmed === '0') return null;
		if (!isPositiveInteger(trimmed) || Number(trimmed) > maximum) {
			return buildValidationIssue(
				field,
				ADMIN_CONFIG_VALIDATION_ISSUE_KINDS.integer,
				`${field.label} must be a whole number from ${idle ? 0 : 1} to ${maximum}.`
			);
		}
		return null;
	}
	if (field.validation === ADMIN_CONFIG_VALIDATION_RULES.tcpPort && trimmed.length === 0) {
		return buildValidationIssue(
			field,
			ADMIN_CONFIG_VALIDATION_ISSUE_KINDS.integer,
			`${field.label} must be a whole number from ${TCP_PORT_RANGE.Minimum} to ${TCP_PORT_RANGE.Maximum}.`
		);
	}
	if (trimmed.length === 0) {
		return null;
	}
	if (field.validation === ADMIN_CONFIG_VALIDATION_RULES.url && !isSupportedUrl(trimmed)) {
		return buildValidationIssue(
			field,
			ADMIN_CONFIG_VALIDATION_ISSUE_KINDS.url,
			`${field.key} must be a valid URL.`
		);
	}
	if (
		field.validation === ADMIN_CONFIG_VALIDATION_RULES.positiveInteger &&
		!isPositiveInteger(trimmed)
	) {
		return buildValidationIssue(
			field,
			ADMIN_CONFIG_VALIDATION_ISSUE_KINDS.integer,
			`${field.key} must be a positive whole number.`
		);
	}
	if (field.validation === ADMIN_CONFIG_VALIDATION_RULES.tcpPort && !isTcpPort(trimmed)) {
		return buildValidationIssue(
			field,
			ADMIN_CONFIG_VALIDATION_ISSUE_KINDS.integer,
			`${field.label} must be a whole number from ${TCP_PORT_RANGE.Minimum} to ${TCP_PORT_RANGE.Maximum}.`
		);
	}
	if (
		field.validation === ADMIN_CONFIG_VALIDATION_RULES.positiveNumber &&
		!isPositiveNumber(trimmed)
	) {
		return buildValidationIssue(
			field,
			ADMIN_CONFIG_VALIDATION_ISSUE_KINDS.number,
			`${field.label} must be a positive number.`
		);
	}
	if (field.validation === ADMIN_CONFIG_VALIDATION_RULES.rpcEndpointList) {
		try {
			parseRpcEndpointConfigList(trimmed, field.key);
		} catch (error) {
			return buildValidationIssue(
				field,
				ADMIN_CONFIG_VALIDATION_ISSUE_KINDS.url,
				error instanceof Error ? error.message : `${field.key} must be valid RPC endpoints.`
			);
		}
	}
	if (field.validation === ADMIN_CONFIG_VALIDATION_RULES.websocketEndpointList) {
		try {
			parseRpcWebSocketEndpointConfigList(trimmed, field.key);
		} catch (error) {
			return buildValidationIssue(
				field,
				ADMIN_CONFIG_VALIDATION_ISSUE_KINDS.url,
				error instanceof Error ? error.message : `${field.key} must be valid WebSocket endpoints.`
			);
		}
	}
	return null;
}

function flattenConfigFields(config: AdminConfigState): AdminConfigField[] {
	return config.groups.flatMap((group) => group.fields);
}

function buildValidationIssue(
	field: AdminConfigField,
	kind: AdminConfigValidationIssueKind,
	message: string
): AdminConfigValidationIssue {
	return {
		key: field.key,
		label: field.label,
		kind,
		message,
		requiredForLaunch: field.requiredForLaunch
	};
}

function isSupportedUrl(value: string): boolean {
	if (!EXPLICIT_URL_SCHEME_PATTERN.test(value)) {
		return false;
	}
	try {
		const url = new URL(value);
		return SUPPORTED_URL_PROTOCOLS.has(url.protocol) && url.hostname.trim().length > 0;
	} catch {
		return false;
	}
}
