import {
	biddingTraitsMatchToken,
	biddingTraitScopeMatchesFilters
} from '@artgod/shared/trading/offer-trait-criteria';
import { formatTradingBiddingBidScopeLabel } from '@artgod/shared/types';
import {
	NFT111K_EXTENSION_KEY,
	NFT111K_MAINNET_CONTRACT_ADDRESS
} from '@artgod/shared/extensions/111k';
import { ORDERBOOK_VENUE } from '@artgod/shared/market-data/orders';
import { passiveMarketRoute } from '@artgod/shared/market-data/route';
import { LISTING_HISTORY_HARNESS } from './listing-history-contract';
import {
	TERRAFORMS_BIOME_ATTRIBUTE_KEY,
	TERRAFORMS_LEVEL_ATTRIBUTE_KEY,
	TERRAFORMS_EXTENSION_KEY,
	TERRAFORMS_MEDIA_MODE_OPTIONS,
	TERRAFORMS_MEDIA_MODES,
	TERRAFORMS_MEDIA_PREFERENCE_DEFAULT_ENABLED,
	TERRAFORMS_MEDIA_PREFERENCE_LABEL,
	TERRAFORMS_MEDIA_VARIANT_OPTIONS,
	TERRAFORMS_MEDIA_VARIANTS,
	TERRAFORMS_MODE_ATTRIBUTE_KEY,
	TERRAFORMS_MODE_ATTRIBUTE_VALUES,
	TERRAFORMS_SEED_CLASS_ATTRIBUTE_KEY,
	TERRAFORMS_SEED_CLASS_ATTRIBUTE_VALUES,
	TERRAFORMS_ZONE_ATTRIBUTE_KEY
} from '@artgod/shared/extensions/terraforms';
import {
	COLLECTION_MEDIA_MODE_OPTIONS,
	COLLECTION_MEDIA_MODES,
	COLLECTION_MEDIA_PREFERENCE_VALUES
} from '@artgod/shared/extensions';
import {
	COLLECTION_BIDDING_BID_SCOPE_FILTER,
	COLLECTION_BIDDING_BID_BOOK_OWNERSHIP_FILTER,
	COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE,
	TRADING_BIDDING_AUTHORIZATION_STATUS,
	TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE,
	TRADING_BIDDING_BID_BOOK_PRICE_KIND,
	TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND,
	TRADING_BIDDING_BID_BOOK_SOURCE,
	TRADING_BIDDING_BID_SCOPE_KIND,
	TRADING_BIDDING_JOB_RUNTIME_BID_POSITION,
	TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT,
	TRADING_BOT_LIFECYCLE_STATUS,
	TRADING_BIDDING_PRICE_TIER_CEILING_CONFIG_KIND,
	TRADING_BIDDING_PRICE_TIER_FLOOR_CONFIG_KIND,
	TRADING_BIDDING_TIER_SELECTION_MODE,
	TRADING_JOB_STATUS,
	TRADING_JOB_TARGET_KIND,
	isTradingNumericTraitRange
} from '@artgod/shared/types';
import {
	countBiddingBidBookOwnFilters,
	filterBiddingBidBookRowsByOwnFilters
} from '@artgod/shared/trading/bid-book-own-state';
import { biddingBidBookGroupKey } from '@artgod/shared/trading/bid-book-groups';
import { bidBookOwnStateSignals } from '$lib/bidding-bid-book-own-status';
import type {
	ApiBiddingBidBook,
	ApiBiddingBidBookRow,
	ApiBiddingMarketBidBookRow,
	ApiBiddingOwnJobIntentRow,
	ApiBiddingCollectionSettings,
	ApiBiddingJob,
	ApiBiddingPriceTier,
	ApiBiddingTokenOfferCard,
	ApiBiddingTokenOfferCardsPage,
	ApiChain,
	ApiCollection,
	ApiCollectionBiddingBidBookOwnershipFilter,
	ApiCollectionBiddingBidScopeFilter,
	ApiCollectionBiddingTraitFilterJoinMode,
	ApiCollectionMediaState,
	ApiTokenAttribute,
	ApiTokenCard,
	ApiTokenDetail,
	ApiTokenMediaState,
	ApiTraitFacet,
	ApiTraitFilterPresentationFeatureState,
	ApiTraitRangeFilter,
	ApiTokensPage
} from '$lib/api-types';
import {
	parseBidBookMakerFilter,
	parseBidBookOwnershipFilter,
	parseBidBookOwnStateFilter,
	parseBidBookPriceTierFilter,
	parseCollectionBiddingBidScopeFilter,
	parseCollectionBiddingTraitFilterJoinMode,
	parseShowMutedBidBook
} from '$lib/bidding-query';
import { defaultBiddingCollectionSettings } from '$lib/bidding-collection-settings';
import { defaultTraitFilterPresentationState } from '$lib/trait-filter-presentation';
import {
	MEDIA_MODE_QUERY_PARAM,
	MEDIA_PREFERENCE_QUERY_PARAM,
	MEDIA_VARIANT_QUERY_PARAM,
	normalizeMediaMode,
	normalizeMediaPreferenceValue
} from '$lib/media-mode';
import { parseCollectionTokenStatus, parseDisplayMode } from '$lib/token-browser-query';
import { parseSelectedTraitRanges, parseSelectedTraits } from '$lib/trait-filters';

const COLLECTION_BASE_PATH = '/e2e-harness/collection';
const WETH_ADDRESS = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const ETH_ADDRESS = '0x0000000000000000000000000000000000000000';
const OWN_ADDRESS = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const MARKET_ADDRESS_A = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const MARKET_ADDRESS_B = '0xcccccccccccccccccccccccccccccccccccccccc';
const MARKET_ADDRESS_C = '0xdddddddddddddddddddddddddddddddddddddddd';
const FIXTURE_NOW = '2026-05-01T12:00:00Z';
const TOKEN_MEDIA_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';

// Enables the trait-placement paths exercised by the deterministic bidding harness.
const BIDDING_E2E_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS = true;

// Stable test-only route root used by deterministic Playwright harness pages.
export const BIDDING_AUTOMATION_E2E_COLLECTION_BASE_PATH = COLLECTION_BASE_PATH;
export const BIDDING_E2E_HOLDER_ADDRESS = MARKET_ADDRESS_A;

// Opt-in harness query key for deterministic bidding lifecycle scenarios.
export const BIDDING_E2E_SCENARIO_QUERY_PARAM = 'e2e_bidding_scenario';

// Test-owned scenarios that keep the default harness fixture stable.
export const BIDDING_E2E_SCENARIO = {
	IncompatibleTierDelta: 'incompatible_tier_delta',
	NumericTraitRanges: 'numeric_trait_ranges',
	NumericOnlyTraitRanges: 'numeric_only_trait_ranges',
	RepeatedNumericTraitRanges: 'repeated_numeric_trait_ranges',
	TraitValueComma: 'trait_value_comma',
	TraitKeyComma: 'trait_key_comma',
	TraitKeyColon: 'trait_key_colon',
	NumericTraitKeyComma: 'numeric_trait_key_comma',
	NumericTraitKeyColon: 'numeric_trait_key_colon',
	SafeTraitPunctuation: 'safe_trait_punctuation',
	CancellationPhases: 'cancellation_phases',
	AuthorizationRequired: 'authorization_required',
	UnconfirmedBid: 'unconfirmed_bid',
	UnconfirmedBidCanceling: 'unconfirmed_bid_canceling',
	UnconfirmedBidCancelFailed: 'unconfirmed_bid_cancel_failed',
	UnconfirmedBidCancelled: 'unconfirmed_bid_cancelled',
	FirstRunIntent: 'first_run_intent',
	OwnBidStates: 'own_bid_states',
	PriceTierFilters: 'price_tier_filters',
	PriceTierFiltersUpdated: 'price_tier_filters_updated',
	PriceTierLongNames: 'price_tier_long_names',
	OwnBidStatesUpdated: 'own_bid_states_updated',
	OwnBidStatesPaused: 'own_bid_states_paused',
	OwnBidStatesOnlyPaused: 'own_bid_states_only_paused',
	OwnBidStatesWithoutOwn: 'own_bid_states_without_own',
	TraitCompetitionReadOnly: 'trait_competition_read_only'
} as const;

export type BiddingE2eScenario = (typeof BIDDING_E2E_SCENARIO)[keyof typeof BIDDING_E2E_SCENARIO];

export const BIDDING_E2E_LONG_TIER_NAME =
	'CollectionPricingTierWithAnUnbrokenNameThatMustFitInsideTheFilterRow';
function isPricingFilterScenario(scenario: string | null): boolean {
	return (
		scenario === BIDDING_E2E_SCENARIO.PriceTierFilters ||
		scenario === BIDDING_E2E_SCENARIO.PriceTierFiltersUpdated ||
		scenario === BIDDING_E2E_SCENARIO.PriceTierLongNames
	);
}

// One owner for punctuation scopes used by fixture rows, token metadata and UI tests.
export const BIDDING_E2E_TRAIT_TEXT_SCOPES: ReadonlyArray<{
	scenario: BiddingE2eScenario;
	traits: ApiBiddingBidBookRow['scope']['traits'];
	navigable: boolean;
}> = [
	{
		scenario: BIDDING_E2E_SCENARIO.TraitValueComma,
		traits: [
			{ type: 'Palette', value: 'Red,Blue' },
			{ type: 'Level', min: 1, max: 2 }
		],
		navigable: false
	},
	{
		scenario: BIDDING_E2E_SCENARIO.TraitKeyComma,
		traits: [
			{ type: 'Trait,Kind', value: 'Rare' },
			{ type: 'Level', min: 1, max: 2 }
		],
		navigable: false
	},
	{
		scenario: BIDDING_E2E_SCENARIO.TraitKeyColon,
		traits: [
			{ type: 'Trait:Kind', value: 'Rare' },
			{ type: 'Level', min: 1, max: 2 }
		],
		navigable: false
	},
	{
		scenario: BIDDING_E2E_SCENARIO.NumericTraitKeyComma,
		traits: [{ type: 'Level,Height', min: 1, max: 2 }],
		navigable: false
	},
	{
		scenario: BIDDING_E2E_SCENARIO.NumericTraitKeyColon,
		traits: [{ type: 'Level:Height', min: 1, max: 2 }],
		navigable: false
	},
	{
		scenario: BIDDING_E2E_SCENARIO.SafeTraitPunctuation,
		traits: [
			{ type: 'Palette & Édition/%+?#', value: 'Red:Blue + 50% & /?# 🟦' },
			{ type: 'Level & Édition/%+?#', min: 1, max: 2 }
		],
		navigable: true
	}
];

// One saved order persists across the unauthorized-job cancellation journey.
export const BIDDING_E2E_UNCONFIRMED_BID = {
	JobId: 'job-token-101',
	TokenId: '101',
	OrderId: '0xtoken-101-own',
	PriceEth: '0.710'
} as const;

const UNCONFIRMED_BID_PHASE_BY_SCENARIO = {
	[BIDDING_E2E_SCENARIO.UnconfirmedBid]: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Unconfirmed,
	[BIDDING_E2E_SCENARIO.UnconfirmedBidCanceling]: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Canceling,
	[BIDDING_E2E_SCENARIO.UnconfirmedBidCancelFailed]:
		TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.CancelFailed,
	[BIDDING_E2E_SCENARIO.UnconfirmedBidCancelled]: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Cancelled
} as const;

function unconfirmedBidPhase(scenario: BiddingE2eScenario | null) {
	return scenario && scenario in UNCONFIRMED_BID_PHASE_BY_SCENARIO
		? UNCONFIRMED_BID_PHASE_BY_SCENARIO[scenario as keyof typeof UNCONFIRMED_BID_PHASE_BY_SCENARIO]
		: null;
}

function unconfirmedBidJobStatus(scenario: BiddingE2eScenario | null): ApiBiddingJob['status'] {
	const phase = unconfirmedBidPhase(scenario);
	return phase === TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Unconfirmed
		? TRADING_JOB_STATUS.Enabled
		: TRADING_JOB_STATUS.Paused;
}

// Opponent identities shared by state-selection fixtures and rendered assertions.
export const BIDDING_E2E_OWN_STATE_OPPONENT_ORDER_IDS = {
	[COLLECTION_BIDDING_BID_SCOPE_FILTER.Token]: {
		Matching: 'own-state-token-opponent-matched',
		Other: 'own-state-token-opponent-other'
	},
	[COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits]: {
		Matching: 'own-state-trait-opponent-matched',
		Other: 'own-state-trait-opponent-other'
	}
} as const;

// Owns the first-run declared-job identity shared by the fixture and Playwright assertions.
export const BIDDING_E2E_FIRST_RUN_INTENT = {
	JobId: 'job-first-run-mode-daydream',
	TraitType: TERRAFORMS_MODE_ATTRIBUTE_KEY,
	TraitValue: TERRAFORMS_MODE_ATTRIBUTE_VALUES.Daydream
} as const;

// Shared deterministic chain fixture for all bidding automation harness pages.
export const BIDDING_E2E_CHAIN: ApiChain = {
	id: 1,
	type: 'evm',
	publicChainId: 1,
	slug: 'ethereum',
	name: 'Ethereum'
};

// Shared deterministic collection fixture for all bidding automation harness pages.
export const BIDDING_E2E_COLLECTION: ApiCollection = {
	chainId: 1,
	collectionId: 1,
	slug: 'e2e-bidding',
	address: '0x1111111111111111111111111111111111111111',
	standard: 'erc721',
	status: 'live',
	deploymentBlock: 1,
	bootstrapAnchorBlock: null,
	createdAt: FIXTURE_NOW,
	updatedAt: FIXTURE_NOW,
	extensions: [{ key: TERRAFORMS_EXTENSION_KEY }]
};

// Shared deterministic media fixture for token-card and token-detail rendering.
export const BIDDING_E2E_MEDIA: ApiCollectionMediaState = {
	selectedMode: COLLECTION_MEDIA_MODES.Snapshot,
	defaultMode: COLLECTION_MEDIA_MODES.Snapshot,
	availableModes: [COLLECTION_MEDIA_MODE_OPTIONS.Snapshot, TERRAFORMS_MEDIA_MODE_OPTIONS.Live],
	preference: {
		label: TERRAFORMS_MEDIA_PREFERENCE_LABEL,
		enabled: TERRAFORMS_MEDIA_PREFERENCE_DEFAULT_ENABLED,
		defaultEnabled: TERRAFORMS_MEDIA_PREFERENCE_DEFAULT_ENABLED
	}
};

// Token-detail harness media adds token-local version capability state.
export const BIDDING_E2E_TOKEN_MEDIA: ApiTokenMediaState = {
	...BIDDING_E2E_MEDIA,
	selectedVariant: TERRAFORMS_MEDIA_VARIANTS.V2Artifact,
	defaultVariant: TERRAFORMS_MEDIA_VARIANTS.V2Artifact,
	availableVariants: [
		TERRAFORMS_MEDIA_VARIANT_OPTIONS.V2Artifact,
		TERRAFORMS_MEDIA_VARIANT_OPTIONS.V2LostTerrain,
		TERRAFORMS_MEDIA_VARIANT_OPTIONS.V2
	]
};

// Shared deterministic collection settings fixture used by bidding forms and tiers.
export const BIDDING_E2E_SETTINGS: ApiBiddingCollectionSettings = {
	...defaultBiddingCollectionSettings(),
	tierSelectionMode: TRADING_BIDDING_TIER_SELECTION_MODE.Buttons,
	defaultDeltaEth: '0.004',
	updatedAt: FIXTURE_NOW
};

// Shared deterministic trait facets for exercising token and offer filters.
export const BIDDING_E2E_FACETS: ApiTraitFacet[] = [
	{
		key: 'Zone',
		displayKind: 'set',
		minValue: null,
		maxValue: null,
		values: [
			biddingE2eFacetValue('Shahra', 2),
			biddingE2eFacetValue('Tetsu', 1),
			biddingE2eFacetValue('Xleph', 1)
		]
	},
	{
		key: 'Biome',
		displayKind: 'set',
		minValue: null,
		maxValue: null,
		values: [
			biddingE2eFacetValue('42', 2),
			biddingE2eFacetValue('7', 1),
			biddingE2eFacetValue('9', 1)
		]
	},
	{
		key: 'Mode',
		displayKind: 'set',
		minValue: null,
		maxValue: null,
		values: [biddingE2eFacetValue('Terrain', 3), biddingE2eFacetValue('Daydream', 1)]
	},
	{
		key: TERRAFORMS_SEED_CLASS_ATTRIBUTE_KEY,
		displayKind: 'set',
		minValue: null,
		maxValue: null,
		values: [biddingE2eFacetValue(TERRAFORMS_SEED_CLASS_ATTRIBUTE_VALUES.XSeed, 1, false)]
	}
];

const TOKEN_CARDS: ApiTokenCard[] = [
	tokenCard('101', 'Zone=Shahra / Biome=42 / Mode=Terrain', '0.90', ETH_ADDRESS, [
		{ key: 'Zone', value: 'Shahra' },
		{ key: 'Biome', value: '42' },
		{ key: 'Mode', value: 'Terrain' }
	]),
	tokenCard('102', 'Zone=Shahra / Biome=7 / Mode=Terrain', '0.85', ETH_ADDRESS, [
		{ key: 'Zone', value: 'Shahra' },
		{ key: 'Biome', value: '7' },
		{ key: 'Mode', value: 'Terrain' }
	]),
	tokenCard('103', 'Zone=Tetsu / Biome=42 / Mode=Daydream', null, null, [
		{ key: 'Zone', value: 'Tetsu' },
		{ key: 'Biome', value: '42' },
		{ key: 'Mode', value: 'Daydream' }
	]),
	tokenCard('104', 'Zone=Xleph / Biome=9 / Mode=Terrain', '0.72', ETH_ADDRESS, [
		{ key: 'Zone', value: 'Xleph' },
		{ key: 'Biome', value: '9' },
		{ key: 'Mode', value: 'Terrain' }
	])
];

const BASE_BID_ROWS: ApiBiddingBidBookRow[] = [
	bidRow({
		orderId: '0xcollection-top',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Collection,
		quantity: '3',
		priceEth: '0.300',
		maker: MARKET_ADDRESS_A,
		validUntil: 1_900_000_000
	}),
	bidRow({
		orderId: '0xcollection-own-intent',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Collection,
		priceEth: '0.350',
		ceilingEth: '0.500',
		jobId: 'job-collection',
		phase: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Queued,
		status: TRADING_JOB_STATUS.Paused
	}),
	bidRow({
		orderId: '0xtrait-shahra-terrain',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Trait,
		priceEth: '0.420',
		maker: MARKET_ADDRESS_A,
		traits: [
			{ type: 'Mode', value: 'Terrain' },
			{ type: 'Zone', value: 'Shahra' }
		],
		validUntil: 1_900_000_000
	}),
	bidRow({
		orderId: '0xtrait-zone-shahra',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Trait,
		priceEth: '0.310',
		maker: MARKET_ADDRESS_B,
		traits: [{ type: 'Zone', value: 'Shahra' }],
		validUntil: 1_900_000_000
	}),
	bidRow({
		orderId: '0xtrait-zone-biome-shahra-42',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Trait,
		priceEth: '0.360',
		maker: MARKET_ADDRESS_B,
		traits: [
			{ type: TERRAFORMS_ZONE_ATTRIBUTE_KEY, value: 'Shahra' },
			{ type: TERRAFORMS_BIOME_ATTRIBUTE_KEY, value: '42' }
		],
		validUntil: 1_900_000_000
	}),
	bidRow({
		orderId: '0xtrait-zone-tetsu',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Trait,
		priceEth: '0.280',
		maker: MARKET_ADDRESS_C,
		traits: [{ type: 'Zone', value: 'Tetsu' }],
		validUntil: 1_900_000_000
	}),
	bidRow({
		orderId: '0xtrait-own-biome-42',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Trait,
		priceEth: '0.350',
		ceilingEth: '0.400',
		jobId: 'job-trait-biome-42',
		phase: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Queued,
		status: TRADING_JOB_STATUS.Enabled,
		traits: [{ type: 'Biome', value: '42' }],
		ownStatus: {
			position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing,
			constraints: [],
			job: {
				jobId: 'job-trait-biome-42',
				revision: 3,
				status: TRADING_JOB_STATUS.Enabled
			}
		}
	}),
	bidRow({
		orderId: '0xtoken-101-top',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Token,
		tokenId: '101',
		priceEth: '0.800',
		maker: MARKET_ADDRESS_A,
		validUntil: 1_900_000_000
	}),
	bidRow({
		orderId: '0xtoken-101-own',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Token,
		tokenId: '101',
		priceEth: '0.710',
		jobId: 'job-token-101',
		phase: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Queued,
		status: TRADING_JOB_STATUS.Enabled,
		ownStatus: {
			position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing,
			constraints: [TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling],
			job: {
				jobId: 'job-token-101',
				revision: 2,
				status: TRADING_JOB_STATUS.Enabled
			}
		}
	}),
	bidRow({
		orderId: '0xtoken-102-market',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Token,
		tokenId: '102',
		priceEth: '0.260',
		maker: MARKET_ADDRESS_B,
		validUntil: 1_900_000_000
	}),
	bidRow({
		orderId: '0xtoken-102-own-low',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Token,
		tokenId: '102',
		priceEth: '0.020',
		jobId: 'job-token-102-low',
		phase: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Queued,
		status: TRADING_JOB_STATUS.Enabled,
		ownStatus: {
			position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing,
			constraints: [TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Floor],
			job: {
				jobId: 'job-token-102-low',
				revision: 1,
				status: TRADING_JOB_STATUS.Enabled
			}
		}
	}),
	bidRow({
		orderId: '0xtoken-103-market',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Token,
		tokenId: '103',
		priceEth: '0.240',
		maker: MARKET_ADDRESS_C,
		validUntil: 1_900_000_000
	})
];

const CANCELLATION_PHASE_BID_ROWS: ApiBiddingBidBookRow[] = [
	bidRow({
		orderId: '0xtoken-103-canceling',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Token,
		tokenId: '103',
		priceEth: '0.245',
		jobId: 'job-token-103-canceling',
		phase: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Canceling,
		status: TRADING_JOB_STATUS.Archived,
		validUntil: 1_900_000_000,
		placedAt: FIXTURE_NOW
	}),
	bidRow({
		orderId: '0xtoken-104-cancel-failed',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Token,
		tokenId: '104',
		priceEth: '0.255',
		jobId: 'job-token-104-cancel-failed',
		phase: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.CancelFailed,
		status: TRADING_JOB_STATUS.Archived,
		validUntil: 1_900_000_000,
		placedAt: FIXTURE_NOW
	}),
	bidRow({
		orderId: '0xtrait-biome-7-canceling',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Trait,
		priceEth: '0.275',
		jobId: 'job-trait-biome-7-canceling',
		phase: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Canceling,
		status: TRADING_JOB_STATUS.Archived,
		traits: [{ type: TERRAFORMS_BIOME_ATTRIBUTE_KEY, value: '7' }],
		validUntil: 1_900_000_000,
		placedAt: FIXTURE_NOW
	}),
	bidRow({
		orderId: '0xtrait-zone-xleph-cancel-failed',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Trait,
		priceEth: '0.265',
		jobId: 'job-trait-zone-xleph-cancel-failed',
		phase: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.CancelFailed,
		status: TRADING_JOB_STATUS.Archived,
		traits: [{ type: TERRAFORMS_ZONE_ATTRIBUTE_KEY, value: 'Xleph' }],
		validUntil: 1_900_000_000,
		placedAt: FIXTURE_NOW
	})
];

const FIRST_RUN_INTENT_BID_ROWS: ApiBiddingBidBookRow[] = [
	bidRow({
		orderId: '0xfirst-run-market-mode-terrain',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Trait,
		priceEth: '0.300',
		maker: MARKET_ADDRESS_A,
		traits: [
			{
				type: TERRAFORMS_MODE_ATTRIBUTE_KEY,
				value: TERRAFORMS_MODE_ATTRIBUTE_VALUES.Terrain
			}
		],
		validUntil: 1_900_000_000
	}),
	bidRow({
		orderId: 'job-intent:first-run-mode-daydream:1',
		scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Trait,
		priceEth: '0.325',
		ceilingEth: '0.375',
		jobId: BIDDING_E2E_FIRST_RUN_INTENT.JobId,
		phase: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.WaitingForBot,
		status: TRADING_JOB_STATUS.Enabled,
		traits: [
			{
				type: BIDDING_E2E_FIRST_RUN_INTENT.TraitType,
				value: BIDDING_E2E_FIRST_RUN_INTENT.TraitValue
			}
		]
	})
];

// Shared deterministic price tiers used by harness pages and mocked API responses.
export const BIDDING_E2E_PRICE_TIERS: ApiBiddingPriceTier[] = [
	priceTier({
		tierId: 'tier-base',
		name: 'Base',
		sortOrder: 1,
		floorEth: '0.300',
		ceilingEth: '0.400',
		deltaEth: '0.004'
	}),
	priceTier({
		tierId: 'tier-zone',
		name: 'Zone Boost',
		sortOrder: 2,
		parentTierId: 'tier-base',
		floorEth: '0.340',
		ceilingEth: '0.450',
		deltaEth: '0.006'
	})
];

export const BIDDING_E2E_COMPETITION_PRESET_ID = {
	Biome: 'competition-biome',
	Created: 'competition-created'
} as const;
export function biddingCompetitionPresetFixture(
	presetId: string,
	targetTraits: import('@artgod/shared/types').TradingTraitCompetitionSelector[],
	extraCompetitionTraits: import('@artgod/shared/types').TradingTraitCompetitionSelector[],
	revision = 1
): import('@artgod/shared/types').TradingCompetitionPreset {
	return {
		presetId,
		versionId: `${presetId}:v${revision}`,
		revision,
		targetTraits,
		extraCompetitionTraits,
		archivedAt: null
	};
}
export const BIDDING_E2E_COMPETITION_PRESETS = [
	biddingCompetitionPresetFixture(
		BIDDING_E2E_COMPETITION_PRESET_ID.Biome,
		[{ type: 'Biome', value: '42' }],
		[{ type: 'Mode', value: 'Terrain' }]
	)
];

const JOBS: ApiBiddingJob[] = [
	biddingJob({
		jobId: 'job-token-101',
		status: TRADING_JOB_STATUS.Enabled,
		target: {
			type: TRADING_JOB_TARGET_KIND.Token,
			tokenId: '101'
		},
		floorEth: '0.700',
		ceilingEth: '0.720',
		deltaEth: '0.010',
		revision: 2
	}),
	biddingJob({
		jobId: 'job-token-102-low',
		status: TRADING_JOB_STATUS.Enabled,
		target: {
			type: TRADING_JOB_TARGET_KIND.Token,
			tokenId: '102'
		},
		floorEth: '0.020',
		ceilingEth: '0.030',
		deltaEth: '0.004',
		revision: 1
	}),
	biddingJob({
		jobId: 'job-token-103-canceling',
		status: TRADING_JOB_STATUS.Archived,
		target: {
			type: TRADING_JOB_TARGET_KIND.Token,
			tokenId: '103'
		},
		floorEth: '0.240',
		ceilingEth: '0.250',
		deltaEth: '0.004',
		revision: 6,
		archivedAt: FIXTURE_NOW
	}),
	biddingJob({
		jobId: 'job-token-104-cancel-failed',
		status: TRADING_JOB_STATUS.Archived,
		target: {
			type: TRADING_JOB_TARGET_KIND.Token,
			tokenId: '104'
		},
		floorEth: '0.250',
		ceilingEth: '0.260',
		deltaEth: '0.004',
		revision: 7,
		archivedAt: FIXTURE_NOW
	}),
	biddingJob({
		jobId: 'job-trait-biome-42',
		status: TRADING_JOB_STATUS.Enabled,
		competitionPreset: BIDDING_E2E_COMPETITION_PRESETS[0],
		target: {
			type: TRADING_JOB_TARGET_KIND.Collection,
			quantity: 1,
			targetTraits: [{ type: 'Biome', value: '42' }]
		},
		floorEth: '0.350',
		ceilingEth: '0.400',
		deltaEth: '0.004',
		revision: 3
	}),
	biddingJob({
		jobId: 'job-trait-biome-7-canceling',
		status: TRADING_JOB_STATUS.Archived,
		target: {
			type: TRADING_JOB_TARGET_KIND.Collection,
			quantity: 1,
			targetTraits: [{ type: TERRAFORMS_BIOME_ATTRIBUTE_KEY, value: '7' }]
		},
		floorEth: '0.270',
		ceilingEth: '0.280',
		deltaEth: '0.004',
		revision: 8,
		archivedAt: FIXTURE_NOW
	}),
	biddingJob({
		jobId: 'job-trait-zone-xleph-cancel-failed',
		status: TRADING_JOB_STATUS.Archived,
		target: {
			type: TRADING_JOB_TARGET_KIND.Collection,
			quantity: 1,
			targetTraits: [{ type: TERRAFORMS_ZONE_ATTRIBUTE_KEY, value: 'Xleph' }]
		},
		floorEth: '0.260',
		ceilingEth: '0.270',
		deltaEth: '0.004',
		revision: 9,
		archivedAt: FIXTURE_NOW
	}),
	biddingJob({
		jobId: 'job-collection',
		status: TRADING_JOB_STATUS.Paused,
		target: {
			type: TRADING_JOB_TARGET_KIND.Collection,
			quantity: 1,
			targetTraits: []
		},
		floorEth: '0.350',
		ceilingEth: '0.500',
		deltaEth: '0.004',
		revision: 4
	}),
	biddingJob({
		jobId: BIDDING_E2E_FIRST_RUN_INTENT.JobId,
		status: TRADING_JOB_STATUS.Enabled,
		target: {
			type: TRADING_JOB_TARGET_KIND.Collection,
			quantity: 1,
			targetTraits: [
				{
					type: BIDDING_E2E_FIRST_RUN_INTENT.TraitType,
					value: BIDDING_E2E_FIRST_RUN_INTENT.TraitValue
				}
			]
		},
		floorEth: '0.325',
		ceilingEth: '0.375',
		deltaEth: '0.004',
		revision: 1
	})
];

export const BIDDING_E2E_REAPPLY_JOB_ID = {
	Enabled: 'job-trait-biome-42',
	Paused: 'job-extra-target-paused',
	Current: 'job-extra-target-current',
	Ineligible: 'job-extra-target-ineligible',
	Archived: 'job-extra-target-archived'
} as const;

// Mixed declarations let both viewport projects exercise selection, unchanged
// and unavailable rows without altering the normal bidding fixtures.
export function buildBiddingE2eCompetitionReapplyFixture() {
	const v1 = biddingCompetitionPresetFixture(
		BIDDING_E2E_COMPETITION_PRESET_ID.Biome,
		[{ type: 'Biome' }],
		[{ type: 'Mode', value: 'Terrain' }]
	);
	const v2 = biddingCompetitionPresetFixture(
		v1.presetId,
		v1.targetTraits,
		[{ type: 'Mode', value: 'Daydream' }],
		2
	);
	const jobs = [
		{
			jobId: BIDDING_E2E_REAPPLY_JOB_ID.Enabled,
			value: '42',
			quantity: 1,
			status: TRADING_JOB_STATUS.Enabled,
			competitionPreset: v1
		},
		{
			jobId: BIDDING_E2E_REAPPLY_JOB_ID.Paused,
			value: '7',
			quantity: 2,
			status: TRADING_JOB_STATUS.Paused,
			competitionPreset: v1
		},
		{
			jobId: BIDDING_E2E_REAPPLY_JOB_ID.Current,
			value: '42',
			quantity: 3,
			status: TRADING_JOB_STATUS.Enabled,
			competitionPreset: v2
		},
		{
			jobId: BIDDING_E2E_REAPPLY_JOB_ID.Ineligible,
			value: 'removed',
			quantity: 1,
			status: TRADING_JOB_STATUS.Enabled,
			competitionPreset: v1
		},
		{
			jobId: BIDDING_E2E_REAPPLY_JOB_ID.Archived,
			value: '7',
			quantity: 4,
			status: TRADING_JOB_STATUS.Archived,
			competitionPreset: v1
		}
	].map((row) =>
		biddingJob({
			...row,
			target: {
				type: TRADING_JOB_TARGET_KIND.Collection,
				quantity: row.quantity,
				targetTraits: [{ type: 'Biome', value: row.value }]
			},
			revision: 3,
			floorEth: '0.350',
			ceilingEth: '0.400',
			deltaEth: '0.004',
			archivedAt: row.status === TRADING_JOB_STATUS.Archived ? FIXTURE_NOW : null
		})
	);
	return { presets: [v2], versions: [v1, v2], jobs };
}

// Archived job fixture keeps panel/status tests able to opt into archived-state coverage.
export const BIDDING_E2E_ARCHIVED_JOB: ApiBiddingJob = biddingJob({
	jobId: 'job-token-104-archived',
	status: TRADING_JOB_STATUS.Archived,
	target: {
		type: TRADING_JOB_TARGET_KIND.Token,
		tokenId: '104'
	},
	floorEth: '0.100',
	ceilingEth: '0.120',
	deltaEth: '0.004',
	revision: 5,
	archivedAt: FIXTURE_NOW
});

// Builds fixture data for the collection token browser harness route.
function withFixtureMarket<T extends { tokenId: string }>(token: T, query: URLSearchParams): T {
	const venue = query.get(LISTING_HISTORY_HARNESS.venueKey);
	if (
		token.tokenId !== LISTING_HISTORY_HARNESS.soldTokenId ||
		(venue !== ORDERBOOK_VENUE.OpenSea && venue !== ORDERBOOK_VENUE.Vvv)
	)
		return token;
	const vvv = venue === ORDERBOOK_VENUE.Vvv;
	return {
		...token,
		listingPrice: query.has(LISTING_HISTORY_HARNESS.longAskKey)
			? ((1n << 256n) - 1n).toString()
			: vvv
				? '950000000000000000'
				: '1000000000000000000',
		listingCurrency: vvv ? WETH_ADDRESS : ETH_ADDRESS,
		listingRoute: passiveMarketRoute({
			venue,
			slug: vvv ? NFT111K_EXTENSION_KEY : BIDDING_E2E_COLLECTION.slug,
			chainId: BIDDING_E2E_CHAIN.publicChainId,
			chainSlug: BIDDING_E2E_CHAIN.slug,
			contract: vvv ? NFT111K_MAINNET_CONTRACT_ADDRESS : BIDDING_E2E_COLLECTION.address,
			tokenId: token.tokenId,
			confirmedAt: 1796436000000
		})
	};
}
export function buildBiddingE2eCollectionDetailData(searchParams: URLSearchParams) {
	const selectedTraits = parseSelectedTraits(searchParams);
	const selectedTraitRanges = parseSelectedTraitRanges(searchParams);
	const tokenStatus = parseCollectionTokenStatus(searchParams.get('token_status'));
	const displayMode = parseDisplayMode(searchParams.get('mode'));
	const media = resolveBiddingE2eCollectionMedia(searchParams);
	const tokens = buildTokensPage({
		selectedTraits,
		selectedTraitRanges,
		tokenStatus,
		sold: searchParams.has(LISTING_HISTORY_HARNESS.soldKey),
		cursor: searchParams.get('cursor')
	});

	return {
		chain: BIDDING_E2E_CHAIN,
		collection: BIDDING_E2E_COLLECTION,
		tokens: searchParams.has(LISTING_HISTORY_HARNESS.venueKey)
			? {
					...tokens,
					items: tokens.items
						.map((token) => withFixtureMarket(token, searchParams))
						.sort((a, b) => {
							const ap = BigInt(a.listingPrice ?? 0),
								bp = BigInt(b.listingPrice ?? 0);
							return ap < bp ? -1 : ap > bp ? 1 : 0;
						})
				}
			: tokens,
		facets: BIDDING_E2E_FACETS,
		selectedTraits,
		selectedTraitRanges,
		media,
		basePath: COLLECTION_BASE_PATH,
		requestCursor: searchParams.get('cursor'),
		tokenStatus,
		displayMode,
		biddingSettings: BIDDING_E2E_SETTINGS,
		trustOpenSeaSignedZoneTraitOffers: traitTrustForScenario(searchParams),
		priceTiers: BIDDING_E2E_PRICE_TIERS
	};
}

// Reuses the token-browser fixture for the production holder bidding entry point.
export function buildBiddingE2eHolderTokensData(searchParams: URLSearchParams, owner: string) {
	const data = buildBiddingE2eCollectionDetailData(searchParams);
	const holdersBasePath = `${data.basePath}/holders`;
	return {
		...data,
		collectionBasePath: data.basePath,
		holdersBasePath,
		browserBasePath: `${holdersBasePath}/${owner}`,
		owner
	};
}

// Builds fixture data for the collection bidding/offers harness route.
export function buildBiddingE2eCollectionBiddingData(searchParams: URLSearchParams) {
	const selectedTraits = parseSelectedTraits(searchParams);
	const selectedTraitRanges = parseSelectedTraitRanges(searchParams);
	const bidScope = parseCollectionBiddingBidScopeFilter(searchParams);
	const traitJoinMode = parseCollectionBiddingTraitFilterJoinMode(searchParams);
	const makerFilter = parseBidBookMakerFilter(searchParams);
	const ownershipFilter = parseBidBookOwnershipFilter(searchParams);
	const ownStateFilter = parseBidBookOwnStateFilter(searchParams);
	const priceTierFilter = parseBidBookPriceTierFilter(searchParams);
	const scenario = parseBiddingE2eScenario(searchParams);
	const media = resolveBiddingE2eCollectionMedia(searchParams);
	const bidBook = buildBidBook({
		bidScope,
		traitJoinMode,
		selectedTraits,
		selectedTraitRanges,
		makerFilter,
		ownershipFilter,
		scenario
	});
	const tokenOfferCardsBeforeState = buildTokenOfferCards({
		selectedTraits,
		selectedTraitRanges,
		makerFilter,
		ownershipFilter,
		scenario
	});
	const allRows =
		bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Token
			? tokenOfferCardsBeforeState.flatMap((card) => card.offers)
			: bidBook.bids;
	const filters = { ownStateFilter, priceTierFilter };
	const tierScenario = isPricingFilterScenario(scenario);
	const tiers = tierScenario
		? BIDDING_E2E_PRICE_TIERS.map((tier) =>
				tier.parentTierId
					? { ...tier, status: TRADING_JOB_STATUS.Archived }
					: scenario === BIDDING_E2E_SCENARIO.PriceTierLongNames
						? { ...tier, name: BIDDING_E2E_LONG_TIER_NAME }
						: tier
			)
		: [];
	const { ownBidStateCounts, ownPriceTierCounts } = countBiddingBidBookOwnFilters(
		allRows.map(bidBookOwnStateSignals),
		filters,
		tiers
	);
	const selectState = (bids: ApiBiddingBidBookRow[]) =>
		filterBiddingBidBookRowsByOwnFilters(
			bids.map((bid) => ({ ...bidBookOwnStateSignals(bid), bid })),
			filters,
			({ bid }) => biddingBidBookGroupKey(bid.scope)
		).map(({ bid }) => bid);
	const tokenOfferCards = paginateTokenOfferCards(
		tokenOfferCardsBeforeState
			.map((card) => ({ ...card, offers: selectState(card.offers) }))
			.filter((card) => card.offers.length > 0),
		searchParams.get('cursor')
	);
	bidBook.bids =
		bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Token
			? tokenOfferCards.items.flatMap((card) => card.offers)
			: selectState(bidBook.bids);
	if (bidScope !== COLLECTION_BIDDING_BID_SCOPE_FILTER.Token) {
		bidBook.state.rowCount = bidBook.bids.length;
	}

	return {
		chain: BIDDING_E2E_CHAIN,
		collection: BIDDING_E2E_COLLECTION,
		biddingSettings: BIDDING_E2E_SETTINGS,
		trustOpenSeaSignedZoneTraitOffers: traitTrustForScenario(searchParams),
		priceTiers: biddingE2ePriceTiersForScenario(scenario),
		bidBook,
		tokenOfferCards,
		facets: BIDDING_E2E_FACETS,
		media,
		basePath: COLLECTION_BASE_PATH,
		selectedTraits,
		selectedTraitRanges,
		bidScope,
		traitJoinMode,
		showMuted: parseShowMutedBidBook(searchParams),
		makerFilter,
		ownershipFilter,
		ownStateFilter,
		priceTierFilter,
		ownPriceTierCounts,
		ownBidStateCounts,
		mediaMode: media.selectedMode,
		requestCursor: searchParams.get('cursor')
	};
}

// Builds fixture data for the token-detail bidding harness route.
export function buildBiddingE2eTokenDetailData(tokenRef: string, searchParams: URLSearchParams) {
	const scenario = parseBiddingE2eScenario(searchParams);
	const token = withFixtureMarket(tokenDetail(tokenRef, scenario), searchParams);
	return {
		chain: BIDDING_E2E_CHAIN,
		collection: BIDDING_E2E_COLLECTION,
		media: resolveBiddingE2eTokenMedia(searchParams),
		token,
		biddingSettings: BIDDING_E2E_SETTINGS,
		trustOpenSeaSignedZoneTraitOffers: traitTrustForScenario(searchParams),
		priceTiers: biddingE2ePriceTiersForScenario(scenario),
		traitFilterPresentation: traitFilterPresentation(),
		tokenBiddingJob:
			unconfirmedBidPhase(scenario) && tokenRef === BIDDING_E2E_UNCONFIRMED_BID.TokenId
				? { ...JOBS[0], revision: 3, status: unconfirmedBidJobStatus(scenario) }
				: (JOBS.find(
						(job) =>
							job.target.type === TRADING_JOB_TARGET_KIND.Token && job.target.tokenId === tokenRef
					) ?? null),
		tokenBiddingBidBook: buildTokenDetailBidBook(tokenRef, scenario),
		showMuted: parseShowMutedBidBook(searchParams),
		backPath: COLLECTION_BASE_PATH,
		backQuery: null
	};
}

// Includes legacy tier data that must be corrected before creating another tier-backed job.
export function biddingE2ePriceTiersForScenario(scenario: string | null): ApiBiddingPriceTier[] {
	if (isPricingFilterScenario(scenario))
		return BIDDING_E2E_PRICE_TIERS.filter((tier) => tier.parentTierId === null);
	if (scenario !== BIDDING_E2E_SCENARIO.IncompatibleTierDelta) return BIDDING_E2E_PRICE_TIERS;
	return BIDDING_E2E_PRICE_TIERS.map((tier) =>
		tier.parentTierId === null
			? {
					...tier,
					floorConfig: {
						kind: TRADING_BIDDING_PRICE_TIER_FLOOR_CONFIG_KIND.Fixed,
						valueEth: '1.3'
					},
					ceilingConfig: {
						kind: TRADING_BIDDING_PRICE_TIER_CEILING_CONFIG_KIND.Fixed,
						valueEth: '1.4'
					},
					resolvedFloorEth: '1.3',
					resolvedCeilingEth: '1.4',
					deltaEth: '0.001'
				}
			: tier
	);
}

// Resolves collection media controls from the same URL contract used by production pages.
export function resolveBiddingE2eCollectionMedia(
	searchParams: URLSearchParams
): ApiCollectionMediaState {
	const requestedMode = normalizeMediaMode(searchParams.get(MEDIA_MODE_QUERY_PARAM));
	const selectedMode =
		requestedMode === TERRAFORMS_MEDIA_MODES.Live
			? TERRAFORMS_MEDIA_MODES.Live
			: COLLECTION_MEDIA_MODES.Snapshot;
	const requestedPreference = normalizeMediaPreferenceValue(
		searchParams.get(MEDIA_PREFERENCE_QUERY_PARAM)
	);
	const preferenceEnabled = resolveBiddingE2eMediaPreference(requestedPreference);

	return {
		selectedMode,
		defaultMode: COLLECTION_MEDIA_MODES.Snapshot,
		availableModes: [COLLECTION_MEDIA_MODE_OPTIONS.Snapshot, TERRAFORMS_MEDIA_MODE_OPTIONS.Live],
		preference: {
			label: TERRAFORMS_MEDIA_PREFERENCE_LABEL,
			enabled: preferenceEnabled,
			defaultEnabled: TERRAFORMS_MEDIA_PREFERENCE_DEFAULT_ENABLED
		}
	};
}

// Resolves token-local variants so rendered tests exercise both source-specific version rows.
export function resolveBiddingE2eTokenMedia(searchParams: URLSearchParams): ApiTokenMediaState {
	const collectionMedia = resolveBiddingE2eCollectionMedia(searchParams);
	const preferenceEnabled =
		collectionMedia.preference?.enabled ?? TERRAFORMS_MEDIA_PREFERENCE_DEFAULT_ENABLED;
	const isLive = collectionMedia.selectedMode === TERRAFORMS_MEDIA_MODES.Live;
	const availableVariants = isLive
		? [
				TERRAFORMS_MEDIA_VARIANT_OPTIONS.V2,
				TERRAFORMS_MEDIA_VARIANT_OPTIONS.V1,
				TERRAFORMS_MEDIA_VARIANT_OPTIONS.V0
			]
		: [
				TERRAFORMS_MEDIA_VARIANT_OPTIONS.V2Artifact,
				TERRAFORMS_MEDIA_VARIANT_OPTIONS.V2LostTerrain,
				TERRAFORMS_MEDIA_VARIANT_OPTIONS.V2
			];
	const defaultVariant = isLive
		? preferenceEnabled
			? TERRAFORMS_MEDIA_VARIANTS.V2
			: TERRAFORMS_MEDIA_VARIANTS.V0
		: preferenceEnabled
			? TERRAFORMS_MEDIA_VARIANTS.V2Artifact
			: TERRAFORMS_MEDIA_VARIANTS.V2;
	const requestedVariant = normalizeMediaMode(searchParams.get(MEDIA_VARIANT_QUERY_PARAM));
	const selectedVariant = availableVariants.some((variant) => variant.key === requestedVariant)
		? requestedVariant
		: defaultVariant;

	return {
		...collectionMedia,
		selectedVariant,
		defaultVariant,
		availableVariants
	};
}

function resolveBiddingE2eMediaPreference(
	requestedPreference: ReturnType<typeof normalizeMediaPreferenceValue>
): boolean {
	if (requestedPreference === COLLECTION_MEDIA_PREFERENCE_VALUES.Enabled) return true;
	if (requestedPreference === COLLECTION_MEDIA_PREFERENCE_VALUES.Disabled) return false;
	return TERRAFORMS_MEDIA_PREFERENCE_DEFAULT_ENABLED;
}

// Resolves fixture lookup responses for existing bidding automation jobs.
export function findBiddingE2eJobForTarget(body: unknown): ApiBiddingJob | null {
	if (!isLookupBody(body)) {
		return null;
	}
	const { target } = body;
	if (target.type === TRADING_JOB_TARGET_KIND.Token) {
		return (
			JOBS.find(
				(job) =>
					job.target.type === TRADING_JOB_TARGET_KIND.Token && job.target.tokenId === target.tokenId
			) ?? null
		);
	}
	if (target.type === TRADING_BIDDING_BID_SCOPE_KIND.Trait) {
		return (
			JOBS.find(
				(job) =>
					job.target.type === TRADING_JOB_TARGET_KIND.Collection &&
					job.target.quantity === (target.quantity ?? 1) &&
					traitsSignature(job.target.targetTraits) === traitsSignature(target.targetTraits)
			) ?? null
		);
	}
	if (target.type === TRADING_JOB_TARGET_KIND.Collection) {
		return (
			JOBS.find(
				(job) =>
					job.target.type === TRADING_JOB_TARGET_KIND.Collection &&
					job.target.quantity === (target.quantity ?? 1) &&
					job.target.targetTraits.length === 0
			) ?? null
		);
	}
	return null;
}

// Builds a deterministic API mutation response for captured Playwright requests.
export function buildBiddingE2eMutationJob(body: unknown, fallbackJobId: string): ApiBiddingJob {
	if (isJobMutationBody(body)) {
		return biddingJob({
			jobId: fallbackJobId,
			status: body.status,
			target: {
				type: TRADING_JOB_TARGET_KIND.Token,
				tokenId: '999'
			},
			floorEth: body.floorEth ?? '0.100',
			ceilingEth: body.ceilingEth ?? '0.200',
			deltaEth: body.deltaEth,
			revision: 1
		});
	}
	return biddingJob({
		jobId: fallbackJobId,
		status: TRADING_JOB_STATUS.Enabled,
		target: {
			type: TRADING_JOB_TARGET_KIND.Token,
			tokenId: '999'
		},
		floorEth: '0.100',
		ceilingEth: '0.200',
		deltaEth: BIDDING_E2E_SETTINGS.defaultDeltaEth,
		revision: 1
	});
}

function traitTrustForScenario(searchParams: URLSearchParams): boolean {
	return (
		parseBiddingE2eScenario(searchParams) !== BIDDING_E2E_SCENARIO.TraitCompetitionReadOnly &&
		BIDDING_E2E_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS
	);
}

export function parseBiddingE2eScenario(searchParams: URLSearchParams): BiddingE2eScenario | null {
	const value = searchParams.get(BIDDING_E2E_SCENARIO_QUERY_PARAM);
	return Object.values(BIDDING_E2E_SCENARIO).find((scenario) => scenario === value) ?? null;
}

function bidRowsForScenario(scenario: BiddingE2eScenario | null): ApiBiddingBidBookRow[] {
	if (isPricingFilterScenario(scenario)) {
		return [TRADING_BIDDING_BID_SCOPE_KIND.Token, TRADING_BIDDING_BID_SCOPE_KIND.Trait].flatMap(
			(scopeKind) => {
				const own = (
					index: number,
					tierId: string | null,
					position:
						| typeof TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing
						| typeof TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning
						| null
				) => {
					const jobId = `pricing-${scopeKind}-${index}`;
					return {
						...bidRow({
							orderId: jobId,
							jobId,
							scopeKind,
							tokenId:
								scopeKind === TRADING_BIDDING_BID_SCOPE_KIND.Token
									? TOKEN_CARDS[index % TOKEN_CARDS.length].tokenId
									: undefined,
							traits:
								scopeKind === TRADING_BIDDING_BID_SCOPE_KIND.Trait
									? [{ type: 'Mode', value: 'Terrain' }]
									: [],
							priceEth: '0.300',
							phase: position
								? TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Queued
								: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Paused,
							status: position ? TRADING_JOB_STATUS.Enabled : TRADING_JOB_STATUS.Paused,
							ownStatus: position
								? {
										position,
										constraints: [],
										job: { jobId, revision: 1, status: TRADING_JOB_STATUS.Enabled }
									}
								: null
						}),
						ownJob: { jobId, priceTierId: tierId }
					};
				};
				return [
					own(
						0,
						scenario === BIDDING_E2E_SCENARIO.PriceTierFiltersUpdated
							? null
							: BIDDING_E2E_PRICE_TIERS[0].tierId,
						TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing
					),
					own(
						1,
						BIDDING_E2E_PRICE_TIERS[0].tierId,
						TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning
					),
					own(
						2,
						BIDDING_E2E_PRICE_TIERS[1].tierId,
						TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing
					),
					own(3, null, TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing),
					own(4, BIDDING_E2E_PRICE_TIERS[0].tierId, null),
					bidRow({
						orderId: `pricing-opponent-${scopeKind}`,
						scopeKind,
						tokenId:
							scopeKind === TRADING_BIDDING_BID_SCOPE_KIND.Token
								? TOKEN_CARDS[0].tokenId
								: undefined,
						traits:
							scopeKind === TRADING_BIDDING_BID_SCOPE_KIND.Trait
								? [{ type: 'Mode', value: 'Terrain' }]
								: [],
						priceEth: '0.350',
						maker: MARKET_ADDRESS_A
					})
				];
			}
		);
	}
	const traitTextScope = BIDDING_E2E_TRAIT_TEXT_SCOPES.find((scope) => scope.scenario === scenario);
	if (traitTextScope) {
		return [
			bidRow({
				orderId: traitTextScope.scenario,
				scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Trait,
				maker: MARKET_ADDRESS_A,
				priceEth: '0.3',
				traits: traitTextScope.traits
			})
		];
	}
	if (scenario === BIDDING_E2E_SCENARIO.RepeatedNumericTraitRanges) {
		return [
			bidRow({
				orderId: 'repeated-range',
				scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Trait,
				maker: MARKET_ADDRESS_A,
				priceEth: '0.3',
				traits: [
					{ type: TERRAFORMS_MODE_ATTRIBUTE_KEY, value: TERRAFORMS_MODE_ATTRIBUTE_VALUES.Terrain },
					{ type: TERRAFORMS_LEVEL_ATTRIBUTE_KEY, min: 1, max: 10 },
					{ type: TERRAFORMS_LEVEL_ATTRIBUTE_KEY, min: 2, max: 3 }
				]
			})
		];
	}
	if (
		scenario === BIDDING_E2E_SCENARIO.NumericTraitRanges ||
		scenario === BIDDING_E2E_SCENARIO.NumericOnlyTraitRanges
	) {
		return [
			[1, 2],
			[19, 20]
		].map(([min, max]) =>
			bidRow({
				orderId: `range-${min}`,
				scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Trait,
				maker: MARKET_ADDRESS_A,
				priceEth: '0.3',
				traits: [
					...(scenario === BIDDING_E2E_SCENARIO.NumericOnlyTraitRanges
						? []
						: [
								{
									type: TERRAFORMS_MODE_ATTRIBUTE_KEY,
									value: TERRAFORMS_MODE_ATTRIBUTE_VALUES.Terrain
								}
							]),
					{ type: TERRAFORMS_LEVEL_ATTRIBUTE_KEY, min, max }
				]
			})
		);
	}
	const savedOrderPhase = unconfirmedBidPhase(scenario);
	if (savedOrderPhase) {
		const savedOrder = bidRow({
			orderId: BIDDING_E2E_UNCONFIRMED_BID.OrderId,
			jobId: BIDDING_E2E_UNCONFIRMED_BID.JobId,
			tokenId: BIDDING_E2E_UNCONFIRMED_BID.TokenId,
			scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Token,
			priceEth: BIDDING_E2E_UNCONFIRMED_BID.PriceEth,
			phase: savedOrderPhase,
			status: unconfirmedBidJobStatus(scenario),
			placedAt: FIXTURE_NOW,
			validUntil: 1_900_000_000
		});
		return savedOrderPhase === TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Unconfirmed
			? [
					bidRow({
						orderId: 'intent-edited-token-101',
						jobId: BIDDING_E2E_UNCONFIRMED_BID.JobId,
						tokenId: BIDDING_E2E_UNCONFIRMED_BID.TokenId,
						scopeKind: TRADING_BIDDING_BID_SCOPE_KIND.Token,
						priceEth: JOBS[0].config.floorEth,
						ceilingEth: JOBS[0].config.ceilingEth,
						phase: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.AuthorizationRequired
					}),
					savedOrder
				]
			: [savedOrder];
	}
	if (scenario === BIDDING_E2E_SCENARIO.OwnBidStatesOnlyPaused) {
		return [TRADING_BIDDING_BID_SCOPE_KIND.Token, TRADING_BIDDING_BID_SCOPE_KIND.Trait].flatMap(
			(scopeKind) =>
				TOKEN_CARDS.slice(0, 3).map((token, index) =>
					bidRow({
						orderId: `paused-state-${scopeKind}-${index}`,
						jobId: `job-paused-state-${scopeKind}-${index}`,
						scopeKind,
						tokenId: scopeKind === TRADING_BIDDING_BID_SCOPE_KIND.Token ? token.tokenId : undefined,
						traits:
							scopeKind === TRADING_BIDDING_BID_SCOPE_KIND.Trait
								? [{ type: TERRAFORMS_BIOME_ATTRIBUTE_KEY, value: String(41 + index) }]
								: [],
						status: TRADING_JOB_STATUS.Paused,
						phase: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Paused,
						priceEth: '0.300'
					})
				)
		);
	}
	if (scenario === BIDDING_E2E_SCENARIO.OwnBidStatesPaused) {
		// Current jobs are paused after archived and unmatched market orders disappear.
		return ownStateBidRows(false)
			.filter(
				(bid): bid is ApiBiddingOwnJobIntentRow =>
					bid.materialization.kind ===
						TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND.OwnJobIntent &&
					bid.materialization.status !== TRADING_JOB_STATUS.Archived
			)
			.map((bid) => {
				return {
					...bid,
					materialization: { ...bid.materialization, status: TRADING_JOB_STATUS.Paused },
					ownStatus: bid.ownStatus
						? {
								...bid.ownStatus,
								job: bid.ownStatus.job
									? { ...bid.ownStatus.job, status: TRADING_JOB_STATUS.Paused }
									: null
							}
						: null
				};
			});
	}
	if (scenario === BIDDING_E2E_SCENARIO.OwnBidStatesWithoutOwn) {
		return ownStateBidRows(false).filter((bid) => !bid.maker.isOwn);
	}
	if (
		scenario === BIDDING_E2E_SCENARIO.OwnBidStates ||
		scenario === BIDDING_E2E_SCENARIO.OwnBidStatesUpdated
	) {
		return ownStateBidRows(scenario === BIDDING_E2E_SCENARIO.OwnBidStatesUpdated);
	}
	if (scenario === BIDDING_E2E_SCENARIO.FirstRunIntent) {
		return FIRST_RUN_INTENT_BID_ROWS;
	}
	if (scenario === BIDDING_E2E_SCENARIO.CancellationPhases) {
		return [...BASE_BID_ROWS, ...CANCELLATION_PHASE_BID_ROWS];
	}
	return BASE_BID_ROWS;
}

// Cover every lifecycle phase, declared pause during cancellation, overlapping
// strategy limits, and own market rows without a current decision.
function ownStateBidRows(updated: boolean): ApiBiddingBidBookRow[] {
	return [TRADING_BIDDING_BID_SCOPE_KIND.Token, TRADING_BIDDING_BID_SCOPE_KIND.Trait].flatMap(
		(scopeKind) => {
			const phases = Object.values(TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE);
			const positions = Object.values(TRADING_BIDDING_JOB_RUNTIME_BID_POSITION);
			const opponentIds =
				BIDDING_E2E_OWN_STATE_OPPONENT_ORDER_IDS[
					scopeKind === TRADING_BIDDING_BID_SCOPE_KIND.Token
						? COLLECTION_BIDDING_BID_SCOPE_FILTER.Token
						: COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits
				];
			const common = (index: number): BidRowCommonParams => ({
				orderId: `own-state-${scopeKind}-${index}`,
				scopeKind,
				tokenId:
					scopeKind === TRADING_BIDDING_BID_SCOPE_KIND.Token
						? TOKEN_CARDS[index % TOKEN_CARDS.length].tokenId
						: undefined,
				traits:
					scopeKind === TRADING_BIDDING_BID_SCOPE_KIND.Trait
						? [{ type: 'Mode', value: 'Terrain' }]
						: [],
				priceEth: '0.300'
			});
			return [
				// API token offers arrive in descending price order.
				bidRow({
					...common(phases.length),
					orderId: opponentIds.Other,
					traits:
						scopeKind === TRADING_BIDDING_BID_SCOPE_KIND.Trait
							? [{ type: 'Mode', value: 'Origin' }]
							: [],
					maker: MARKET_ADDRESS_B,
					priceEth: '0.400'
				}),
				bidRow({
					...common(
						phases.length + positions.indexOf(TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing)
					),
					orderId: opponentIds.Matching,
					maker: MARKET_ADDRESS_A,
					priceEth: '0.350'
				}),
				...phases.map((phase, index) =>
					bidRow({
						...common(index),
						jobId: `job-own-state-${scopeKind}-${phase}`,
						status:
							phase === TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Paused ||
							phase === TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Canceling ||
							phase === TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.CancelFailed
								? TRADING_JOB_STATUS.Paused
								: phase === TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Cancelled
									? TRADING_JOB_STATUS.Archived
									: TRADING_JOB_STATUS.Enabled,
						phase:
							updated && phase === TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.WaitingForBot
								? TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Verifying
								: phase
					})
				),
				...positions.map((position, index) => {
					const jobId = `job-own-state-${scopeKind}-${position}`;
					return bidRow({
						...common(phases.length + index),
						jobId,
						ownStatus: {
							position:
								updated && position === TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning
									? TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing
									: position,
							constraints:
								position === TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning
									? [TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Floor]
									: position === TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing
										? [TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling]
										: [],
							job: { jobId, revision: 1, status: TRADING_JOB_STATUS.Enabled }
						}
					});
				}),
				bidRow({
					...common(phases.length + positions.length),
					maker: OWN_ADDRESS,
					isOwn: true
				})
			];
		}
	);
}

function buildTokensPage(params: {
	selectedTraits: ApiTokenAttribute[];
	selectedTraitRanges: ApiTraitRangeFilter[];
	tokenStatus: 'listed' | 'all' | 'listed_then_unlisted';
	sold: boolean;
	cursor: string | null;
}): ApiTokensPage {
	const filtered = TOKEN_CARDS.map((token) =>
		params.sold && token.tokenId === LISTING_HISTORY_HARNESS.soldTokenId
			? { ...token, listingPrice: null, listingCurrency: null }
			: token
	).filter((token) => {
		if (params.tokenStatus === 'listed' && !token.listingPrice) {
			return false;
		}
		return tokenMatchesAllTraits(token.attributes, params.selectedTraits);
	});
	const page = paginate(filtered, params.cursor, 2);
	return {
		items: page.items,
		prevCursor: page.prevCursor,
		nextCursor: page.nextCursor,
		limit: page.limit,
		totalItems: filtered.length,
		marketplaceBiddingSupportedTotalItems: filtered.filter(
			(token) => token.marketplaceBiddingSupported
		).length,
		rangeStart: page.rangeStart,
		rangeEnd: page.rangeEnd,
		currentPage: page.currentPage,
		totalPages: page.totalPages
	};
}

function buildTokenOfferCards(params: {
	selectedTraits: ApiTokenAttribute[];
	selectedTraitRanges: ApiTraitRangeFilter[];
	makerFilter: string | null;
	ownershipFilter: ApiCollectionBiddingBidBookOwnershipFilter | null;
	scenario: BiddingE2eScenario | null;
}): ApiBiddingTokenOfferCard[] {
	const bidRows = bidRowsForScenario(params.scenario);
	const cards = TOKEN_CARDS.map((token) => {
		const offers = bidRows.filter(
			(row) =>
				row.scope.kind === TRADING_BIDDING_BID_SCOPE_KIND.Token &&
				row.scope.tokenId === token.tokenId &&
				bidMatchesBidderFilter(row, params.makerFilter, params.ownershipFilter)
		);
		return offers.length > 0 ? { ...token, offers } : null;
	}).filter((card): card is ApiBiddingTokenOfferCard => !!card);
	return cards.filter((card) =>
		tokenMatchesTraits(
			card.attributes,
			params.selectedTraits,
			COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE.And
		)
	);
}

function paginateTokenOfferCards(
	filtered: ApiBiddingTokenOfferCard[],
	cursor: string | null
): ApiBiddingTokenOfferCardsPage {
	const page = paginate(filtered, cursor, 2);
	return {
		items: page.items,
		prevCursor: page.prevCursor,
		nextCursor: page.nextCursor,
		limit: page.limit,
		totalItems: filtered.length,
		marketplaceBiddingSupportedTotalItems: filtered.filter(
			(card) => card.marketplaceBiddingSupported
		).length,
		totalOffers: filtered.reduce((sum, card) => sum + card.offers.length, 0),
		rangeStart: page.rangeStart,
		rangeEnd: page.rangeEnd,
		currentPage: page.currentPage,
		totalPages: page.totalPages
	};
}

function buildBidBook(params: {
	bidScope: ApiCollectionBiddingBidScopeFilter;
	traitJoinMode: ApiCollectionBiddingTraitFilterJoinMode;
	selectedTraits: ApiTokenAttribute[];
	selectedTraitRanges: ApiTraitRangeFilter[];
	makerFilter: string | null;
	ownershipFilter: ApiCollectionBiddingBidBookOwnershipFilter | null;
	scenario: BiddingE2eScenario | null;
}): ApiBiddingBidBook {
	const runtime = biddingRuntimeForScenario(params.scenario);
	const bids = bidRowsForScenario(params.scenario).filter((row) => {
		if (params.bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Token) {
			if (row.scope.kind !== TRADING_BIDDING_BID_SCOPE_KIND.Token) {
				return false;
			}
		}
		if (params.bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits) {
			if (row.scope.kind !== TRADING_BIDDING_BID_SCOPE_KIND.Trait) {
				return false;
			}
			if (
				!biddingTraitScopeMatchesFilters(
					row.scope.traits,
					params.selectedTraits,
					params.selectedTraitRanges,
					params.traitJoinMode
				)
			)
				return false;
		}
		if (params.bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Collection) {
			if (row.scope.kind !== TRADING_BIDDING_BID_SCOPE_KIND.Collection) {
				return false;
			}
		}
		return bidMatchesBidderFilter(row, params.makerFilter, params.ownershipFilter);
	});

	return {
		state: {
			source: runtime.source,
			updatedAt: FIXTURE_NOW,
			snapshotRefreshedAtMs: null,
			projectedAt: null,
			rowCount: bids.length,
			durationMs: null,
			lastError: null
		},
		biddingBotStatus: runtime.biddingBotStatus,
		biddingAuthorization: runtime.biddingAuthorization,
		ownMakerAddress: runtime.ownMakerAddress,
		bids
	};
}

function buildTokenDetailBidBook(
	tokenId: string,
	scenario: BiddingE2eScenario | null
): ApiBiddingBidBook {
	const runtime = biddingRuntimeForScenario(scenario);
	const token = tokenCardById(tokenId, scenario);
	const bids = bidRowsForScenario(scenario).filter((row) => {
		if (row.scope.kind === TRADING_BIDDING_BID_SCOPE_KIND.Collection) {
			return true;
		}
		if (row.scope.kind === TRADING_BIDDING_BID_SCOPE_KIND.Token) {
			return row.scope.tokenId === tokenId;
		}
		if (row.scope.kind === TRADING_BIDDING_BID_SCOPE_KIND.Trait) {
			return biddingTraitsMatchToken(
				row.scope.traits,
				token.attributes.map((attribute) => ({ type: attribute.key, value: attribute.value }))
			);
		}
		return false;
	});
	return {
		state: {
			source: runtime.source,
			updatedAt: FIXTURE_NOW,
			snapshotRefreshedAtMs: null,
			projectedAt: null,
			rowCount: bids.length,
			durationMs: null,
			lastError: null
		},
		biddingBotStatus: runtime.biddingBotStatus,
		biddingAuthorization: runtime.biddingAuthorization,
		ownMakerAddress: runtime.ownMakerAddress,
		bids
	};
}

// Models feed and boot authorization separately, including saved-order evidence.
function biddingRuntimeForScenario(scenario: BiddingE2eScenario | null): Pick<
	ApiBiddingBidBook,
	'biddingBotStatus' | 'biddingAuthorization' | 'ownMakerAddress'
> & {
	source: ApiBiddingBidBook['state']['source'];
} {
	if (unconfirmedBidPhase(scenario)) {
		return {
			source: TRADING_BIDDING_BID_BOOK_SOURCE.Orders,
			biddingBotStatus: TRADING_BOT_LIFECYCLE_STATUS.Active,
			biddingAuthorization: {
				status: TRADING_BIDDING_AUTHORIZATION_STATUS.NotIncluded,
				maxUnitBidWei: null,
				maxUnitBidEth: null,
				maxQuantity: null
			},
			ownMakerAddress: OWN_ADDRESS
		};
	}
	if (scenario === BIDDING_E2E_SCENARIO.FirstRunIntent) {
		return {
			source: TRADING_BIDDING_BID_BOOK_SOURCE.Orders,
			biddingBotStatus: TRADING_BOT_LIFECYCLE_STATUS.Inactive,
			biddingAuthorization: {
				status: TRADING_BIDDING_AUTHORIZATION_STATUS.Inactive,
				maxUnitBidWei: null,
				maxUnitBidEth: null,
				maxQuantity: null
			},
			ownMakerAddress: null
		};
	}
	if (scenario === BIDDING_E2E_SCENARIO.AuthorizationRequired) {
		return {
			source: TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot,
			biddingBotStatus: TRADING_BOT_LIFECYCLE_STATUS.Active,
			biddingAuthorization: {
				status: TRADING_BIDDING_AUTHORIZATION_STATUS.NotIncluded,
				maxUnitBidWei: null,
				maxUnitBidEth: null,
				maxQuantity: null
			},
			ownMakerAddress: OWN_ADDRESS
		};
	}
	return {
		source: TRADING_BIDDING_BID_BOOK_SOURCE.Orders,
		biddingBotStatus: TRADING_BOT_LIFECYCLE_STATUS.Inactive,
		biddingAuthorization: null,
		ownMakerAddress: OWN_ADDRESS
	};
}

function bidMatchesBidderFilter(
	row: ApiBiddingBidBookRow,
	makerFilter: string | null,
	ownershipFilter: ApiCollectionBiddingBidBookOwnershipFilter | null
): boolean {
	if (ownershipFilter === COLLECTION_BIDDING_BID_BOOK_OWNERSHIP_FILTER.Own) {
		return row.maker.isOwn;
	}
	if (!makerFilter) {
		return true;
	}
	return row.maker.address?.toLowerCase() === makerFilter.toLowerCase();
}

function traitFilterPresentation(): ApiTraitFilterPresentationFeatureState {
	return {
		...defaultTraitFilterPresentationState(),
		availableTraitKeys: BIDDING_E2E_FACETS.map((facet) => facet.key)
	};
}

function tokenCard(
	tokenId: string,
	traitSummary: string,
	listingPriceEth: string | null,
	listingCurrency: string | null,
	attributes: ApiTokenAttribute[]
): ApiTokenCard {
	return {
		tokenId,
		marketplaceBiddingSupported: true,
		name: `E2E Token #${tokenId}`,
		image: TOKEN_MEDIA_PIXEL,
		animationUrl: null,
		traitSummary,
		listingPrice: listingPriceEth ? ethToWei(listingPriceEth) : null,
		listingCurrency,
		attributes,
		hasMetadata: true,
		metadataUpdatedAt: FIXTURE_NOW
	};
}

function tokenCardById(tokenId: string, scenario: BiddingE2eScenario | null = null): ApiTokenCard {
	const token = TOKEN_CARDS.find((token) => token.tokenId === tokenId) ?? TOKEN_CARDS[0];
	const traitTextScope = BIDDING_E2E_TRAIT_TEXT_SCOPES.find((scope) => scope.scenario === scenario);
	if (traitTextScope) {
		return {
			...token,
			attributes: [
				...token.attributes,
				...traitTextScope.traits.map((criterion) => ({
					key: criterion.type,
					value: isTradingNumericTraitRange(criterion) ? String(criterion.min) : criterion.value
				}))
			]
		};
	}
	if (
		scenario === BIDDING_E2E_SCENARIO.NumericTraitRanges ||
		scenario === BIDDING_E2E_SCENARIO.NumericOnlyTraitRanges ||
		scenario === BIDDING_E2E_SCENARIO.RepeatedNumericTraitRanges
	) {
		return {
			...token,
			attributes: [
				...token.attributes,
				{
					key: TERRAFORMS_LEVEL_ATTRIBUTE_KEY,
					value: scenario === BIDDING_E2E_SCENARIO.RepeatedNumericTraitRanges ? '2' : '1'
				}
			]
		};
	}
	return token;
}

export const BIDDING_E2E_TOKEN_SOURCES: Record<string, ApiTokenDetail['sources']> = {
	'101': {
		metadata: 'https://sources.example/101.json',
		image: 'https://sources.example/101.png',
		animation: 'https://sources.example/101.html'
	},
	'102': { metadata: null, image: 'https://sources.example/102.png', animation: null },
	'103': { metadata: null, image: null, animation: null }
};

function tokenDetail(tokenId: string, scenario: BiddingE2eScenario | null = null): ApiTokenDetail {
	const token = tokenCardById(tokenId, scenario);
	return {
		tokenId: token.tokenId,
		marketplaceBiddingSupported: token.marketplaceBiddingSupported,
		name: token.name,
		image: token.image,
		animationUrl: null,
		listingPrice: token.listingPrice,
		listingCurrency: token.listingCurrency,
		sources: BIDDING_E2E_TOKEN_SOURCES[tokenId],
		currentHolder: MARKET_ADDRESS_A,
		attributes: token.attributes.map((attribute) => ({
			key: attribute.key,
			value: attribute.value,
			tokenCount:
				BIDDING_E2E_FACETS.find((facet) => facet.key === attribute.key)?.values.find(
					(item) => item.value === attribute.value
				)?.tokenCount ?? null,
			rarityPercent: 25,
			marketplaceBiddingSupported:
				BIDDING_E2E_FACETS.find((facet) => facet.key === attribute.key)?.values.find(
					(item) => item.value === attribute.value
				)?.marketplaceBiddingSupported ?? true
		})),
		hasMetadata: token.hasMetadata,
		metadataUpdatedAt: token.metadataUpdatedAt
	};
}

function biddingE2eFacetValue(
	value: string,
	tokenCount: number,
	marketplaceBiddingSupported = true
): ApiTraitFacet['values'][number] {
	return {
		value,
		tokenCount,
		marketplaceBiddingSupported
	};
}

type BidRowCommonParams = {
	orderId: string;
	scopeKind: ApiBiddingBidBookRow['scope']['kind'];
	quantity?: string;
	priceEth: string;
	ceilingEth?: string;
	tokenId?: string;
	traits?: ApiBiddingBidBookRow['scope']['traits'];
	validUntil?: number | null;
	placedAt?: string | null;
	ownStatus?: ApiBiddingBidBookRow['ownStatus'];
};

type MarketBidRowParams = BidRowCommonParams & {
	maker: string;
	isOwn?: boolean;
	jobId?: never;
	phase?: never;
	status?: never;
};

type OwnJobIntentRowParams = BidRowCommonParams & {
	jobId: string;
	phase?: ApiBiddingOwnJobIntentRow['materialization']['phase'];
	status?: ApiBiddingJob['status'];
	maker?: never;
	isOwn?: never;
};

function bidRow(params: MarketBidRowParams | OwnJobIntentRowParams): ApiBiddingBidBookRow {
	const traits = params.traits ?? [];
	const hasRange = !!params.ceilingEth;
	const row = {
		orderId: params.orderId,
		source: TRADING_BIDDING_BID_BOOK_SOURCE.Orders,
		scope: {
			kind: params.scopeKind,
			label: scopeLabel(params.scopeKind, params.tokenId ?? null, traits),
			tokenId: params.tokenId ?? null,
			traits
		},
		price: hasRange
			? {
					kind: TRADING_BIDDING_BID_BOOK_PRICE_KIND.Range,
					floorWei: ethToWei(params.priceEth),
					floorEth: params.priceEth,
					ceilingWei: ethToWei(params.ceilingEth ?? params.priceEth),
					ceilingEth: params.ceilingEth ?? params.priceEth
				}
			: {
					kind: TRADING_BIDDING_BID_BOOK_PRICE_KIND.Exact,
					wei: ethToWei(params.priceEth),
					eth: params.priceEth
				},
		bidLimits: hasRange
			? {
					floorWei: ethToWei(params.priceEth),
					floorEth: params.priceEth,
					ceilingWei: ethToWei(params.ceilingEth ?? params.priceEth),
					ceilingEth: params.ceilingEth ?? params.priceEth
				}
			: null,
		quantity: params.quantity ?? '1',
		currencyAddress: WETH_ADDRESS,
		currencySymbol: 'WETH',
		protocolAddress: null,
		validUntil: params.validUntil ?? null,
		placedAt: params.placedAt ?? (params.jobId !== undefined ? null : FIXTURE_NOW),
		snapshotRefreshedAtMs: null,
		seenAt: FIXTURE_NOW,
		ownStatus: params.ownStatus ?? null
	};
	if (params.jobId !== undefined) {
		return {
			...row,
			ownJob: { jobId: params.jobId, priceTierId: null },
			materialization: {
				kind: TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND.OwnJobIntent,
				jobId: params.jobId,
				status: params.status ?? TRADING_JOB_STATUS.Enabled,
				phase: params.phase ?? TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Queued
			},
			maker: {
				address: null,
				label: 'You',
				isOwn: true
			}
		} satisfies ApiBiddingOwnJobIntentRow;
	}
	return {
		...row,
		materialization: {
			kind: TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND.MarketBid,
			jobId: null,
			status: null,
			phase: null
		},
		maker: {
			address: params.maker,
			label: params.isOwn ? 'You' : params.maker,
			isOwn: params.isOwn ?? false
		}
	} satisfies ApiBiddingMarketBidBookRow;
}

function scopeLabel(
	kind: ApiBiddingBidBookRow['scope']['kind'],
	tokenId: string | null,
	traits: ApiBiddingBidBookRow['scope']['traits']
): string {
	return formatTradingBiddingBidScopeLabel({ kind, tokenId, traits });
}

function biddingJob(params: {
	jobId: string;
	status: ApiBiddingJob['status'];
	target: ApiBiddingJob['target'];
	floorEth: string;
	ceilingEth: string;
	deltaEth: string;
	revision: number;
	archivedAt?: string | null;
	competitionPreset?: ApiBiddingJob['config']['competitionPreset'];
}): ApiBiddingJob {
	return {
		jobId: params.jobId,
		status: params.status,
		revision: params.revision,
		createdAt: FIXTURE_NOW,
		updatedAt: FIXTURE_NOW,
		archivedAt: params.archivedAt ?? null,
		target: params.target,
		config: {
			floorEth: params.floorEth,
			ceilingEth: params.ceilingEth,
			deltaEth: params.deltaEth,
			pricingSource: null,
			...(params.competitionPreset ? { competitionPreset: params.competitionPreset } : {})
		},
		runtime: null
	};
}

function priceTier(params: {
	tierId: string;
	name: string;
	sortOrder: number;
	parentTierId?: string | null;
	floorEth: string;
	ceilingEth: string;
	deltaEth: string;
}): ApiBiddingPriceTier {
	return {
		tierId: params.tierId,
		name: params.name,
		status: TRADING_JOB_STATUS.Enabled,
		sortOrder: params.sortOrder,
		parentTierId: params.parentTierId ?? null,
		floorConfig: {
			kind: TRADING_BIDDING_PRICE_TIER_FLOOR_CONFIG_KIND.Fixed,
			valueEth: params.floorEth
		},
		ceilingConfig: {
			kind: TRADING_BIDDING_PRICE_TIER_CEILING_CONFIG_KIND.Fixed,
			valueEth: params.ceilingEth
		},
		deltaEth: params.deltaEth,
		resolvedFloorEth: params.floorEth,
		resolvedCeilingEth: params.ceilingEth,
		resolvedAt: FIXTURE_NOW,
		lastError: null,
		revision: 1,
		createdAt: FIXTURE_NOW,
		updatedAt: FIXTURE_NOW,
		archivedAt: null
	};
}

function tokenMatchesAllTraits(
	attributes: ApiTokenAttribute[],
	selectedTraits: ApiTokenAttribute[]
): boolean {
	return selectedTraits.every((trait) =>
		attributes.some((attribute) => attribute.key === trait.key && attribute.value === trait.value)
	);
}

function tokenMatchesTraits(
	attributes: ApiTokenAttribute[],
	selectedTraits: ApiTokenAttribute[],
	joinMode: ApiCollectionBiddingTraitFilterJoinMode
): boolean {
	if (selectedTraits.length === 0) {
		return true;
	}
	const matches = (trait: ApiTokenAttribute) =>
		attributes.some((attribute) => attribute.key === trait.key && attribute.value === trait.value);
	return joinMode === COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE.And
		? selectedTraits.every(matches)
		: selectedTraits.some(matches);
}

function traitsSignature(traits: { type: string; value: string }[]): string {
	return traits
		.map((trait) => `${trait.type}=${trait.value}`)
		.sort((left, right) => left.localeCompare(right))
		.join('\u0000');
}

function paginate<T>(
	items: T[],
	cursor: string | null,
	limit: number
): {
	items: T[];
	prevCursor: string | null;
	nextCursor: string | null;
	limit: number;
	rangeStart: number;
	rangeEnd: number;
	currentPage: number;
	totalPages: number;
} {
	const pageIndex = cursor === 'page-2' ? 1 : 0;
	const start = pageIndex * limit;
	const pageItems = items.slice(start, start + limit);
	const totalPages = Math.max(Math.ceil(items.length / limit), 1);
	return {
		items: pageItems,
		prevCursor: pageIndex > 0 ? 'page-1' : null,
		nextCursor: start + limit < items.length ? 'page-2' : null,
		limit,
		rangeStart: pageItems.length === 0 ? 0 : start + 1,
		rangeEnd: start + pageItems.length,
		currentPage: pageIndex + 1,
		totalPages
	};
}

function ethToWei(eth: string): string {
	const [wholeRaw, fractionRaw = ''] = eth.split('.');
	const whole = BigInt(wholeRaw || '0') * 1_000_000_000_000_000_000n;
	const fraction = BigInt(fractionRaw.padEnd(18, '0').slice(0, 18) || '0');
	return String(whole + fraction);
}

function isLookupBody(value: unknown): value is {
	target:
		| { type: typeof TRADING_JOB_TARGET_KIND.Token; tokenId: string }
		| { type: typeof TRADING_JOB_TARGET_KIND.Collection; quantity?: number }
		| {
				type: typeof TRADING_BIDDING_BID_SCOPE_KIND.Trait;
				quantity?: number;
				targetTraits: { type: string; value: string }[];
		  };
} {
	if (!value || typeof value !== 'object') {
		return false;
	}
	const target = (value as { target?: unknown }).target;
	return (
		!!target &&
		typeof target === 'object' &&
		typeof (target as { type?: unknown }).type === 'string'
	);
}

function isJobMutationBody(value: unknown): value is {
	status: ApiBiddingJob['status'];
	floorEth?: string;
	ceilingEth?: string;
	deltaEth: string;
} {
	if (!value || typeof value !== 'object') {
		return false;
	}
	return typeof (value as { deltaEth?: unknown }).deltaEth === 'string';
}
