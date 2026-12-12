import {
	COLLECTION_BIDDING_BID_BOOK_OWN_STATE_FILTER,
	COLLECTION_BIDDING_BID_BOOK_OWN_STATE_FILTERS,
	TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE,
	TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND,
	TRADING_BIDDING_BID_BOOK_OWN_STATE,
	TRADING_BIDDING_CANCELLATION_METHOD,
	TRADING_BIDDING_JOB_RUNTIME_BID_POSITION,
	TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT,
	resolveTradingBiddingAuthorizationJobPhase,
	TRADING_JOB_STATUS,
	TRADING_BIDDING_JOB_PRICING_SOURCE_KIND,
	type CollectionBiddingBidBookPriceTierFilter,
	type TradingBiddingBidBookOwnCancellation,
	type TradingBiddingBidBookPriceTierCounts,
	type CollectionBiddingBidBookOwnStateFilter,
	type TradingBiddingBidBookOwnState,
	type TradingBiddingBidBookOwnStateCounts
} from '@artgod/shared/types';
import {
	biddingBidBookOwnStates,
	isBiddingBidBookOrderLifecyclePhase,
	type BiddingBidBookOwnStateSignals
} from '@artgod/shared/trading/bid-book-own-state';
import type { BidBookFilterTab } from '$lib/bid-book-view-models';
import type { ApiBiddingBidBook, ApiBiddingBidBookRow, ApiBiddingJob } from '$lib/api-types';

export type BidBookOwnStatusBadge = {
	kind: TradingBiddingBidBookOwnState;
	label: string;
};

const OWN_JOB_INTENT_PHASE_LABELS = {
	[TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Cancelled]: 'cancelled',
	[TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.CancelFailed]: 'cancel failed',
	[TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Canceling]: 'canceling',
	[TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.AuthorizationRequired]: 'authorization required',
	[TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.AuthorizationUnavailable]: 'authorization unavailable',
	[TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Paused]: 'paused',
	[TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Queued]: 'queued',
	[TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.WaitingForBot]: 'waiting for bidding bot',
	[TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Verifying]: 'verifying',
	[TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Unconfirmed]: 'unconfirmed',
	[TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Replacing]: 'replacing'
} as const;

const OWN_BID_CONSTRAINT_LABELS = {
	[TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling]: 'hit ceiling',
	[TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Floor]: 'at floor'
} as const satisfies Record<
	NonNullable<ApiBiddingBidBookRow['ownStatus']>['constraints'][number],
	string
>;

const OWN_BID_STATE_LABELS = {
	...OWN_JOB_INTENT_PHASE_LABELS,
	...OWN_BID_CONSTRAINT_LABELS,
	[TRADING_BIDDING_BID_BOOK_OWN_STATE.Unknown]: 'unknown',
	[TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning]:
		TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning,
	[TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing]:
		TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing,
	[TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Draw]: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Draw
} as const satisfies Record<TradingBiddingBidBookOwnState, string>;

const OWN_BID_STATE_FILTER_LABELS = {
	...OWN_BID_STATE_LABELS,
	[COLLECTION_BIDDING_BID_BOOK_OWN_STATE_FILTER.Active]: 'active',
	[TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.WaitingForBot]: 'waiting for bot',
	[TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling]: 'at ceiling'
} as const satisfies Record<CollectionBiddingBidBookOwnStateFilter, string>;

const OWN_BID_STATE_FILTER_TAB_ORDER = [
	...COLLECTION_BIDDING_BID_BOOK_OWN_STATE_FILTERS.filter(
		(key) => key !== TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Paused
	),
	TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Paused
];

function ownJobIntentPhaseBadge(
	phase: NonNullable<ApiBiddingBidBookRow['materialization']['phase']>
): BidBookOwnStatusBadge {
	return {
		kind: phase,
		label: OWN_JOB_INTENT_PHASE_LABELS[phase]
	};
}

// Builds the compact own-bid badges shared by table rows and token offer cards.
export function ownBidStatusBadges(
	bid: ApiBiddingBidBookRow,
	nowMs: number = Date.now()
): BidBookOwnStatusBadge[] {
	return biddingBidBookOwnStates(bidBookOwnStateSignals(bid)).map((kind) => ({
		kind,
		label: ownBidStateLabel(kind, bid, nowMs)
	}));
}

// Map the API ownership envelope to the shared state contract at the frontend boundary.
export function bidBookOwnStateSignals(bid: ApiBiddingBidBookRow): BiddingBidBookOwnStateSignals {
	return {
		isOwn: bid.maker.isOwn,
		ownStatus: bid.ownStatus,
		ownJob: bid.ownJob,
		materialization: bid.materialization
	};
}

function ownBidStateLabel(
	kind: TradingBiddingBidBookOwnState,
	bid: ApiBiddingBidBookRow,
	nowMs: number
): string {
	if (
		kind === TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Canceling &&
		bid.materialization.kind === TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND.OwnJobIntent &&
		bid.materialization.cancellation
	) {
		return formatOwnBidCancelingLabel(bid.materialization.cancellation, nowMs);
	}
	return OWN_BID_STATE_LABELS[kind];
}

function formatOwnBidCancelingLabel(
	cancellation: TradingBiddingBidBookOwnCancellation,
	nowMs: number
): string {
	if (cancellation.method === TRADING_BIDDING_CANCELLATION_METHOD.Onchain) {
		return 'canceling now (onchain)';
	}
	if (cancellation.nextRetryAt) {
		const retryAtMs = Date.parse(cancellation.nextRetryAt);
		if (Number.isFinite(retryAtMs) && retryAtMs > nowMs) {
			return `canceling offchain (in ${formatCompactCancelCountdown(retryAtMs - nowMs)})`;
		}
	}
	return 'canceling offchain';
}

function formatCompactCancelCountdown(remainingMs: number): string {
	const totalSeconds = Math.max(1, Math.ceil(remainingMs / 1_000));
	if (totalSeconds < 60) {
		return `${totalSeconds}s`;
	}
	return `${Math.ceil(totalSeconds / 60)}m`;
}

// Compact filters include individual badge states and the non-paused aggregate.
export function ownBidStateFilterTabs(
	counts: TradingBiddingBidBookOwnStateCounts,
	activeState: CollectionBiddingBidBookOwnStateFilter | null
): BidBookFilterTab<CollectionBiddingBidBookOwnStateFilter>[] {
	return OWN_BID_STATE_FILTER_TAB_ORDER.filter(
		(key) => counts.states[key] > 0 || key === activeState
	).map((key) => ({
		key,
		label: OWN_BID_STATE_FILTER_LABELS[key],
		count: counts.states[key],
		active: key === activeState
	}));
}

// Resolves the user-facing state badges for the bidding panel from backend-owned bid-book signals.
export function ownBiddingJobStateBadges(
	job: ApiBiddingJob | null,
	bidBook: ApiBiddingBidBook | null,
	nowMs: number = Date.now()
): BidBookOwnStatusBadge[] {
	if (!job) {
		return [];
	}
	const authorizationPhase =
		job.status === TRADING_JOB_STATUS.Enabled && bidBook?.biddingAuthorization
			? resolveTradingBiddingAuthorizationJobPhase(bidBook.biddingAuthorization.status)
			: null;
	const marketBid = bidBook?.bids.find(
		(bid) => !authorizationPhase && bid.maker.isOwn && bid.ownStatus?.job?.jobId === job.jobId
	);
	if (marketBid) {
		return ownBidStatusBadges(marketBid, nowMs);
	}

	const ownIntentBids = bidBook?.bids.filter(
		(bid) =>
			bid.maker.isOwn &&
			bid.materialization.kind === TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND.OwnJobIntent &&
			bid.materialization.jobId === job.jobId
	);
	// A saved order or its cancellation belongs to the existing job, even when
	// an edited declaration sorts ahead of it or needs new boot authorization.
	const trackedOrderBid = ownIntentBids?.find((bid) =>
		isBiddingBidBookOrderLifecyclePhase(bid.materialization.phase)
	);
	if (trackedOrderBid) {
		return ownBidStatusBadges(trackedOrderBid, nowMs);
	}
	if (authorizationPhase) {
		return [ownJobIntentPhaseBadge(authorizationPhase)];
	}
	const ownIntentBid = ownIntentBids?.[0];
	if (ownIntentBid) {
		return ownBidStatusBadges(ownIntentBid, nowMs);
	}

	if (job.status === TRADING_JOB_STATUS.Archived) {
		return [];
	}

	if (job.status === TRADING_JOB_STATUS.Paused) {
		return [ownJobIntentPhaseBadge(TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Paused)];
	}

	return [ownJobIntentPhaseBadge(TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Queued)];
}

// Tier inventory is collection-wide so state changes do not remove choices.
export function ownBidPriceTierFilterTabs(
	counts: TradingBiddingBidBookPriceTierCounts,
	selected: CollectionBiddingBidBookPriceTierFilter | null
): BidBookFilterTab<string>[] {
	return [
		{
			key: TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.Manual,
			label: TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.Manual,
			count: counts.manual,
			active: selected === TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.Manual
		},
		...counts.tiers.map((tier) => ({
			key: tier.tierId,
			label: tier.status === TRADING_JOB_STATUS.Archived ? `${tier.name} (archived)` : tier.name,
			count: tier.count,
			active: selected === tier.tierId
		}))
	];
}
