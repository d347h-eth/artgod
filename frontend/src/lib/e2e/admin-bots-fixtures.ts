import { BIDDING_CONFIG_ENV_KEY } from '@artgod/shared/config/bidding';
import { EVM_PENDING_NONCE_POLICY } from '@artgod/shared/evm/transactions';
import { TRADING_BOT_KIND } from '@artgod/shared/types';
import type { AdminConfigField, AdminConfigState } from '$lib/admin/configuration/ports';
import {
	ADMIN_BOT_STATE,
	type AdminBiddingStartPolicy,
	type AdminBotKind,
	type AdminBotPort,
	type AdminBotRecord,
	type AdminBotState
} from '$lib/admin/bots/ports';
import type { AdminWalletPort, AdminWalletRecord } from '$lib/admin/wallets/ports';
import { DESKTOP_ADMIN_CONFIG_SCHEMA } from './generated-desktop-admin-config';

// Query key owned by the deterministic Admin wallet limits harness.
export const ADMIN_BOTS_SCENARIO_QUERY_PARAM = 'scenario';

// The guide sets the wallet allowance to the ceiling of its single example bid.
export const OPERATOR_GUIDE_BID = {
	floorEth: '0.75',
	ceilingEth: '0.79',
	deltaEth: '0.001'
} as const;

export const ADMIN_BOTS_SCENARIO = {
	ImportedWallet: 'imported_wallet',
	AssignWallet: 'assign_wallet',
	Stopped: 'stopped',
	Starting: 'starting',
	AwaitingUnlock: 'awaiting_unlock',
	Bootstrapping: 'bootstrapping',
	Active: 'active',
	ConfigDrift: 'config_drift',
	ValidationError: 'validation_error',
	InfrastructureOffline: 'infrastructure_offline'
} as const;

export type AdminBotsScenario = (typeof ADMIN_BOTS_SCENARIO)[keyof typeof ADMIN_BOTS_SCENARIO];

const WALLET: AdminWalletRecord = {
	walletId: '11111111-1111-4111-8111-111111111111',
	label: 'Bidding wallet',
	address: '0x1111111111111111111111111111111111111111',
	assignedBotKinds: [TRADING_BOT_KIND.Bidding],
	status: 'stored'
};

const ACTIVE_LIMITS: AdminBiddingStartPolicy = {
	wethAllowanceCapWei: '500000000000000000',
	trustOpenSeaSignedZoneTraitOffers: true,
	wethApproval: {
		minPriorityFeePerGasWei: '100000000',
		maxFeePerGasWei: '10000000000',
		maxTotalGasFeeWei: '10000000000000000',
		pendingNoncePolicy: EVM_PENDING_NONCE_POLICY.Fail
	},
	onchainCancelMaxGasFeeWei: '10000000000000000'
};

// Resolves and validates the requested deterministic harness state.
export function parseAdminBotsScenario(searchParams: URLSearchParams): AdminBotsScenario {
	const requested = searchParams.get(ADMIN_BOTS_SCENARIO_QUERY_PARAM);
	const scenarios = Object.values(ADMIN_BOTS_SCENARIO);
	return scenarios.includes(requested as AdminBotsScenario)
		? (requested as AdminBotsScenario)
		: ADMIN_BOTS_SCENARIO.Stopped;
}

// Builds faithful injected Admin ports and Config state for one rendered scenario.
export function createAdminBotsFixture(scenario: AdminBotsScenario): {
	config: AdminConfigState;
	infraRunning: boolean;
	botPort: AdminBotPort;
	walletPort: AdminWalletPort;
} {
	const assigning =
		scenario === ADMIN_BOTS_SCENARIO.AssignWallet ||
		scenario === ADMIN_BOTS_SCENARIO.ImportedWallet;
	const wallet = assigning ? { ...WALLET, label: 'Bidding', assignedBotKinds: [] } : WALLET;
	let record = botRecord(resolveState(scenario), hasActiveLimits(scenario) ? ACTIVE_LIMITS : null);
	if (assigning) record.assignedWallet = null;
	const botPort: AdminBotPort = {
		async listBots() {
			return [record];
		},
		async assignWallet(_botKind: AdminBotKind, walletId: string | null) {
			record = { ...record, assignedWallet: walletId ? assignedWallet(wallet) : null };
			return record;
		},
		async startBot() {
			record = { ...record, state: ADMIN_BOT_STATE.Starting, biddingStartPolicy: ACTIVE_LIMITS };
			return record;
		},
		async stopBot() {
			record = { ...record, state: ADMIN_BOT_STATE.Stopped, biddingStartPolicy: null };
			return record;
		},
		async onStateChanged() {
			return () => undefined;
		}
	};
	const walletPort: AdminWalletPort = {
		async getStatus() {
			return {
				configuredWalletCount: 1,
				supportedActions: ['import', 'export', 'remove'],
				custodyBoundary: 'native_prompt'
			};
		},
		async listWallets() {
			return [wallet];
		},
		async importWallet() {
			return { outcome: 'cancelled' };
		},
		async exportWallet() {
			return { outcome: 'cancelled' };
		},
		async removeWallet() {
			return { outcome: 'cancelled' };
		}
	};

	return {
		config: configState(scenario),
		infraRunning: scenario !== ADMIN_BOTS_SCENARIO.InfrastructureOffline,
		botPort,
		walletPort
	};
}

function resolveState(scenario: AdminBotsScenario): AdminBotState {
	if (scenario === ADMIN_BOTS_SCENARIO.Starting) return ADMIN_BOT_STATE.Starting;
	if (scenario === ADMIN_BOTS_SCENARIO.AwaitingUnlock) {
		return ADMIN_BOT_STATE.AwaitingUnlock;
	}
	if (scenario === ADMIN_BOTS_SCENARIO.Bootstrapping) {
		return ADMIN_BOT_STATE.Bootstrapping;
	}
	if (scenario === ADMIN_BOTS_SCENARIO.Active || scenario === ADMIN_BOTS_SCENARIO.ConfigDrift) {
		return ADMIN_BOT_STATE.Running;
	}
	return ADMIN_BOT_STATE.Stopped;
}

function hasActiveLimits(scenario: AdminBotsScenario): boolean {
	return (
		scenario === ADMIN_BOTS_SCENARIO.Starting ||
		scenario === ADMIN_BOTS_SCENARIO.Bootstrapping ||
		scenario === ADMIN_BOTS_SCENARIO.Active ||
		scenario === ADMIN_BOTS_SCENARIO.ConfigDrift
	);
}

function botRecord(
	state: AdminBotState,
	biddingStartPolicy: AdminBiddingStartPolicy | null
): AdminBotRecord {
	return {
		botKind: TRADING_BOT_KIND.Bidding,
		processName: 'trading-bidding-bot',
		state,
		lastError: null,
		disabledReason: null,
		criticalDependencies: [],
		assignedWallet: assignedWallet(),
		biddingStartPolicy
	};
}

function assignedWallet(wallet = WALLET) {
	return {
		walletId: wallet.walletId,
		label: wallet.label,
		address: wallet.address,
		status: wallet.status
	};
}

function configState(scenario: AdminBotsScenario): AdminConfigState {
	const values: Record<string, string> = {
		[BIDDING_CONFIG_ENV_KEY.TrustOpenSeaSignedZoneTraitOffers]: 'true',
		[BIDDING_CONFIG_ENV_KEY.WethAllowanceCapEth]: '0.5',
		[BIDDING_CONFIG_ENV_KEY.TxMinPriorityFeeGwei]: '0.1',
		[BIDDING_CONFIG_ENV_KEY.TxMaxFeeGwei]: '10',
		[BIDDING_CONFIG_ENV_KEY.WethApprovalMaxGasFeeEth]: '0.01',
		[BIDDING_CONFIG_ENV_KEY.OnchainCancelMaxGasFeeEth]: '0.01',
		[BIDDING_CONFIG_ENV_KEY.TxPendingNoncePolicy]: EVM_PENDING_NONCE_POLICY.Fail,
		[BIDDING_CONFIG_ENV_KEY.ItemOfferExpirationSeconds]: '13920',
		[BIDDING_CONFIG_ENV_KEY.CollectionTraitOfferExpirationSeconds]: '13920'
	};
	if (scenario === ADMIN_BOTS_SCENARIO.AssignWallet) {
		values[BIDDING_CONFIG_ENV_KEY.TrustOpenSeaSignedZoneTraitOffers] = 'false';
		values[BIDDING_CONFIG_ENV_KEY.WethAllowanceCapEth] = OPERATOR_GUIDE_BID.ceilingEth;
	}
	if (scenario === ADMIN_BOTS_SCENARIO.ConfigDrift) {
		Object.assign(values, {
			[BIDDING_CONFIG_ENV_KEY.TrustOpenSeaSignedZoneTraitOffers]: 'false',
			[BIDDING_CONFIG_ENV_KEY.WethAllowanceCapEth]: '9',
			[BIDDING_CONFIG_ENV_KEY.TxMinPriorityFeeGwei]: '1',
			[BIDDING_CONFIG_ENV_KEY.TxMaxFeeGwei]: '20',
			[BIDDING_CONFIG_ENV_KEY.WethApprovalMaxGasFeeEth]: '0.2',
			[BIDDING_CONFIG_ENV_KEY.OnchainCancelMaxGasFeeEth]: '0'
		});
	}
	if (scenario === ADMIN_BOTS_SCENARIO.ValidationError) {
		delete values[BIDDING_CONFIG_ENV_KEY.ItemOfferExpirationSeconds];
	}
	const fields = biddingSettingFields();
	return {
		configured: true,
		envFilePath: 'config/.env',
		envFileExists: true,
		settingsFilePath: 'config/settings.json',
		settingsFileExists: true,
		autoLaunchOnStartup: false,
		values,
		defaults: { ...values },
		groups: [{ id: 'bidding', label: 'Bidding', fields }]
	};
}

function biddingSettingFields(): AdminConfigField[] {
	const trust = DESKTOP_ADMIN_CONFIG_SCHEMA.groups
		.find((group) => group.id === 'bidding')
		?.fields.find(
			(setting) => setting.key === BIDDING_CONFIG_ENV_KEY.TrustOpenSeaSignedZoneTraitOffers
		);
	if (!trust) throw new Error('Missing SignedZone setting in the desktop schema');
	return [
		{ ...trust, options: [...trust.options] },
		field(
			BIDDING_CONFIG_ENV_KEY.WethAllowanceCapEth,
			'WETH allowance cap',
			'Exact OpenSea conduit allowance cap in WETH.'
		),
		field(
			BIDDING_CONFIG_ENV_KEY.TxMinPriorityFeeGwei,
			'minimum priority fee per gas',
			'Minimum EIP-1559 priority fee in Gwei per gas for the WETH approval transaction.'
		),
		field(
			BIDDING_CONFIG_ENV_KEY.TxMaxFeeGwei,
			'maximum fee per gas',
			'Maximum fee in Gwei per gas for the WETH approval transaction.'
		),
		field(
			BIDDING_CONFIG_ENV_KEY.WethApprovalMaxGasFeeEth,
			'maximum network fee for one WETH approval transaction',
			'Maximum worst-case network fee in ETH for one WETH approval transaction.'
		),
		field(
			BIDDING_CONFIG_ENV_KEY.OnchainCancelMaxGasFeeEth,
			'maximum network fee for one onchain cancel transaction',
			'Maximum worst-case network fee in ETH for one explicit onchain Seaport cancel transaction.'
		),
		field(
			BIDDING_CONFIG_ENV_KEY.TxPendingNoncePolicy,
			'pending transaction policy',
			'Fail the start before approval when the wallet already has pending transactions.'
		),
		field(
			BIDDING_CONFIG_ENV_KEY.ItemOfferExpirationSeconds,
			'item offer expiration seconds',
			'Lifetime in seconds for each newly created OpenSea token-scoped item offer.'
		),
		field(
			BIDDING_CONFIG_ENV_KEY.CollectionTraitOfferExpirationSeconds,
			'collection and trait offer expiration seconds',
			'Lifetime in seconds for each newly created OpenSea collection or trait offer.'
		)
	];
}

function field(key: string, label: string, help: string): AdminConfigField {
	return {
		key,
		label,
		inputKind: 'text',
		secret: false,
		options: [],
		help,
		requiredForLaunch: false,
		validation: null
	};
}
