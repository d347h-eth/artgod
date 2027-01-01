import { describe, expect, it } from 'vitest';
import { RPC_ENDPOINT_LIST_ENV_KEY } from '@artgod/shared/config/rpc-endpoints';
import { SETTINGS_VALIDATION_RULE } from '@artgod/shared/config/generated-settings-validation-rules';

import {
	ADMIN_ACTION_FLOW_LABELS,
	ADMIN_FLOW_STATES,
	browserSetup,
	resolveAdminActionFlow
} from './admin-action-flow';
import { fixtureNativeSession, SESSION_HARNESS } from '$lib/e2e/browser-session-fixtures';
import type { AdminConfigState } from '$lib/admin/configuration/ports';
import type { LifecyclePhase } from '$lib/runtime/lifecycle/core/types';
import type { RuntimeStatus } from '$lib/runtime/lifecycle/ports';

const REQUIRED_RPC_KEY = RPC_ENDPOINT_LIST_ENV_KEY;

function configState(
	configured: boolean,
	values: Record<string, string> = {
		[REQUIRED_RPC_KEY]: '[{"url":"https://rpc.example","weight":1}]'
	}
): AdminConfigState {
	return {
		configured,
		envFilePath: '/tmp/.env',
		envFileExists: configured,
		settingsFilePath: '/tmp/settings.json',
		settingsFileExists: configured,
		autoLaunchOnStartup: false,
		values,
		defaults: {},
		groups: [
			{
				id: 'chain-rpc',
				label: 'chain rpc',
				fields: [
					{
						key: REQUIRED_RPC_KEY,
						label: 'rpc endpoints',
						inputKind: 'weighted_endpoint_list',
						secret: false,
						options: [],
						help: '',
						requiredForLaunch: true,
						validation: SETTINGS_VALIDATION_RULE.RpcEndpointList,
						view: 'basic'
					}
				]
			}
		]
	};
}

function runtimeStatus(state: string): RuntimeStatus {
	return {
		state,
		operationId: 0,
		revision: 0,
		startup: null,
		recoveryFailure: null,
		restartCount: 0,
		lastError: null,
		runningProcesses: [],
		backendHttpBaseUrl: '',
		natsUrl: '',
		configPath: ''
	};
}

function flow(input: {
	config?: AdminConfigState | null;
	configLoading?: boolean;
	configBusyAction?: string | null;
	runtimeInitialized?: boolean;
	runtimeStatus?: RuntimeStatus | null;
	runtimeBusyAction?: string | null;
	lifecyclePhase?: LifecyclePhase;
	rpcAutoSourcingFailed?: boolean;
}) {
	return resolveAdminActionFlow({
		config: input.config ?? configState(true),
		configLoading: input.configLoading ?? false,
		configBusyAction: input.configBusyAction ?? null,
		runtimeInitialized: input.runtimeInitialized ?? true,
		runtimeStatus: input.runtimeStatus ?? runtimeStatus('stopped'),
		runtimeBusyAction: input.runtimeBusyAction ?? null,
		lifecyclePhase: input.lifecyclePhase ?? 'booting',
		rpcAutoSourcingFailed: input.rpcAutoSourcingFailed ?? false
	});
}

describe('browser setup', () => {
	it('shows native errors independently of enrollment and clears them after a healthy check', () => {
		const { trust } = fixtureNativeSession();
		expect(browserSetup({ ...trust, targets: [] }, SESSION_HARNESS.managerError)).toMatchObject({
			installed: false, warning: SESSION_HARNESS.managerError
		});
		trust.targets[0].enrolled = true;
		expect(browserSetup(trust, SESSION_HARNESS.renewalWarning)).toMatchObject({
			installed: true, warning: SESSION_HARNESS.renewalWarning
		});
		expect(browserSetup(trust, null).warning).toBeNull();
	});

	it('only suggests closing a browser when installation is needed and available', () => {
		const { trust } = fixtureNativeSession(true);
		expect(browserSetup(trust).offerInstall).toBe(false);
		trust.targets.pop();
		expect(browserSetup(trust).offerInstall).toBe(true);
		const [profile] = trust.targets;
		profile.available = false;
		expect(browserSetup(trust).offerInstall).toBe(false);
		profile.available = true;
		profile.message = 'Unavailable';
		expect(browserSetup(trust).offerInstall).toBe(false);
		profile.message = null;
		profile.conflicts = trust.targets[1].conflicts;
		expect(browserSetup(trust).offerInstall).toBe(false);
	});

	it('requires an enrolled profile even if the certificate is present', () => {
		const { trust } = fixtureNativeSession();
		trust.targets[0].certificatePresent = true;
		expect(browserSetup(trust).installed).toBe(false);
		expect(browserSetup(trust).warning).toContain('Install browser trust');
		trust.targets[0].enrolled = true;
		expect(browserSetup(trust)).toEqual({ installed: true, warning: null, offerInstall: false });
	});

	it('keeps entry available with a trusted profile while flagging another profile', () => {
		const { trust } = fixtureNativeSession(true);
		expect(browserSetup(trust).installed).toBe(true);
		expect(browserSetup(trust).warning).toContain('conflicting');
		trust.targets[0].message = 'Unavailable';
		expect(browserSetup(trust).warning).toContain('refresh');
		expect(browserSetup(trust).installed).toBe(true);
	});

	it('treats a failed check or an empty profile list as unconfirmed', () => {
		const { trust } = fixtureNativeSession();
		expect(browserSetup(null).installed).toBe(false);
		expect(browserSetup(null).warning).toContain('refresh');
		expect(browserSetup({ ...trust, targets: [] }).installed).toBe(false);
	});
});

describe('resolveAdminActionFlow', () => {
	it('boots with defaults when settings are missing', () => {
		const state = flow({ config: configState(false) });

		expect(state.state).toBe(ADMIN_FLOW_STATES.needsConfig);
		expect(state.boot.label).toBe(ADMIN_ACTION_FLOW_LABELS.bootWithDefaults);
		expect(state.boot.usesDefaults).toBe(true);
		expect(state.boot.disabled).toBe(false);
	});

	it('boots saved configuration when settings exist', () => {
		const state = flow({ config: configState(true) });

		expect(state.state).toBe(ADMIN_FLOW_STATES.readyToBoot);
		expect(state.boot.label).toBe(ADMIN_ACTION_FLOW_LABELS.boot);
		expect(state.boot.usesDefaults).toBe(false);
		expect(state.boot.disabled).toBe(false);
	});

	it('allows missing RPC endpoints before default boot because auto-sourcing can fill them', () => {
		const state = flow({
			config: configState(false, {
				[REQUIRED_RPC_KEY]: ''
			})
		});

		expect(state.state).toBe(ADMIN_FLOW_STATES.needsConfig);
		expect(state.boot.label).toBe(ADMIN_ACTION_FLOW_LABELS.bootWithDefaults);
		expect(state.boot.disabled).toBe(false);
		expect(state.boot.disabledReason).toBeNull();
		expect(state.boot.requiredConfigIssueKeys).toEqual([]);
	});

	it('warns after automated RPC sourcing fails on default boot', () => {
		const state = flow({
			config: configState(false, {
				[REQUIRED_RPC_KEY]: ''
			}),
			rpcAutoSourcingFailed: true
		});

		expect(state.boot.disabled).toBe(false);
		expect(state.boot.disabledReason).toBe(
			`Automated RPC sourcing failed: ${RPC_ENDPOINT_LIST_ENV_KEY}`
		);
	});

	it('requires a non-empty RPC URL before saved boot is available', () => {
		const state = flow({
			config: configState(true, {
				[REQUIRED_RPC_KEY]: '   '
			})
		});

		expect(state.state).toBe(ADMIN_FLOW_STATES.needsRequiredConfig);
		expect(state.boot.label).toBe(ADMIN_ACTION_FLOW_LABELS.boot);
		expect(state.boot.disabled).toBe(true);
		expect(state.boot.disabledReason).toBe(
			`Required configuration is missing: ${RPC_ENDPOINT_LIST_ENV_KEY}`
		);
	});

	it('explains invalid required launch configuration', () => {
		const state = flow({
			config: configState(true, {
				[REQUIRED_RPC_KEY]: 'not a url'
			})
		});

		expect(state.state).toBe(ADMIN_FLOW_STATES.needsRequiredConfig);
		expect(state.boot.disabled).toBe(true);
		expect(state.boot.disabledReason).toBe(
			`Required configuration is missing or invalid: ${RPC_ENDPOINT_LIST_ENV_KEY}`
		);
	});

	it('disables boot during transient runtime states', () => {
		const state = flow({ runtimeStatus: runtimeStatus('starting') });

		expect(state.state).toBe(ADMIN_FLOW_STATES.booting);
		expect(state.boot.disabled).toBe(true);
		expect(state.userland.disabled).toBe(true);
	});

	it('waits for runtime initialization before booting', () => {
		const state = flow({ runtimeInitialized: false });

		expect(state.state).toBe(ADMIN_FLOW_STATES.booting);
		expect(state.boot.disabled).toBe(true);
	});

	it('only enables userland after backend readiness', () => {
		const state = flow({
			runtimeStatus: runtimeStatus('running'),
			lifecyclePhase: 'ready'
		});

		expect(state.state).toBe(ADMIN_FLOW_STATES.ready);
		expect(state.boot.disabled).toBe(true);
		expect(state.userland.disabled).toBe(false);
	});
});

it('keeps Stop available throughout startup without enabling Userland', async () => {
	const { canStopRuntime } = await import('./admin-action-flow');
	for (const state of ['starting', 'restarting', 'running']) {
		expect(canStopRuntime(runtimeStatus(state), null)).toBe(true);
		expect(canStopRuntime(runtimeStatus(state), 'stop')).toBe(false);
		expect(canStopRuntime(runtimeStatus(state), 'shutdown')).toBe(false);
	}
	expect(canStopRuntime(runtimeStatus('stopped'), null)).toBe(false);
	expect(canStopRuntime(runtimeStatus('stopping'), null)).toBe(false);
});
