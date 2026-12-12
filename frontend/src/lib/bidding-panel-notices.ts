import { formatEther, parseEther } from 'viem';
import {
	OPEN_SEA_ONCHAIN_CANCEL_WINDOW_MS,
	computeOpenSeaRepostCooldownBypassPricesWei
} from '@artgod/shared/trading/open-sea-offer-price';
import { TRADING_BIDDING_POLICY_DEFERRAL_REASON } from '@artgod/shared/types';
import type { ApiBiddingJob, ApiBiddingJobPolicyDeferral } from '$lib/api-types';

export type BiddingPanelNoticeSeverity = 'error' | 'warn' | 'info';

export type BiddingPanelNotice = {
	id: string;
	severity: BiddingPanelNoticeSeverity;
	label: string;
	message: string;
	detail?: string | null;
};

const ERROR_SUMMARY_MAX_LENGTH = 140;
const ERROR_SPLIT_MIN_INDEX = 28;
const ERROR_PREFIX_PATTERN = /^(?:(?:Server\s+Error|Error)\s*:\s*)+/i;

// Condenses raw runtime error strings into a concise lead line plus optional bounded detail.
export function formatBiddingPanelError(rawError: string): {
	message: string;
	detail: string | null;
} {
	const collapsed = rawError.replace(/\s+/g, ' ').trim();
	const cleaned = collapsed.replace(ERROR_PREFIX_PATTERN, '').trim() || collapsed;
	if (cleaned.length <= ERROR_SUMMARY_MAX_LENGTH) {
		return { message: cleaned, detail: null };
	}

	const splitIndex = findCleanSummarySplit(cleaned);
	if (splitIndex !== null) {
		const summary = cleaned.slice(0, splitIndex).trim();
		const remainder = cleaned
			.slice(splitIndex)
			.replace(/^[:;|\-.\s]+/, '')
			.trim();
		return {
			message: summary,
			detail: remainder.length > 0 ? remainder : null
		};
	}

	return {
		message: `${cleaned.slice(0, ERROR_SUMMARY_MAX_LENGTH - 1).trimEnd()}…`,
		detail: cleaned
	};
}

// Formats an active OpenSea policy deferral into a concise, product-language notice.
export function formatPolicyDeferralNotice(
	deferral: ApiBiddingJobPolicyDeferral | null | undefined,
	nowMs: number = Date.now()
): BiddingPanelNotice | null {
	if (!deferral) {
		return null;
	}
	const untilMs = Date.parse(deferral.until);
	if (!Number.isFinite(untilMs) || untilMs <= nowMs) {
		return null;
	}

	const untilLabel = formatNoticeTimestamp(untilMs, nowMs);

	if (deferral.reason === TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown) {
		const bypassAdvice = formatRepostCooldownBypassAdvice(deferral.blockedPriceEth);
		if (deferral.blockedPriceEth && bypassAdvice) {
			return {
				id: 'policy-deferral-repost-cooldown',
				severity: 'info',
				label: 'repost cooldown',
				message: `Item offer paused near ${deferral.blockedPriceEth} WETH until ${untilLabel} after recent cancel. ${bypassAdvice}`
			};
		}
		const priceScope = deferral.blockedPriceEth ? ` near ${deferral.blockedPriceEth} WETH` : '';
		return {
			id: 'policy-deferral-repost-cooldown',
			severity: 'info',
			label: 'repost cooldown',
			message: `Item offer paused${priceScope} until ${untilLabel} after recent cancel (resumes earlier if target moves > 1.1%).`
		};
	}

	if (deferral.reason === TRADING_BIDDING_POLICY_DEFERRAL_REASON.RateLimited) {
		return {
			id: 'policy-deferral-rate-limited',
			severity: 'warn',
			label: 'rate limit',
			message: `OpenSea wallet offer rate limit reached; retrying at ${untilLabel}.`
		};
	}

	if (deferral.reason === TRADING_BIDDING_POLICY_DEFERRAL_REASON.CreditsExhausted) {
		return {
			id: 'policy-deferral-credits-exhausted',
			severity: 'warn',
			label: 'offer credits',
			message: `OpenSea offer credits exhausted; retrying at ${untilLabel}.`
		};
	}

	if (deferral.reason === TRADING_BIDDING_POLICY_DEFERRAL_REASON.MaxActiveOrders) {
		return {
			id: 'policy-deferral-max-active-orders',
			severity: 'warn',
			label: 'active offer cap',
			message: `Wallet active offer limit reached; retrying at ${untilLabel}.`
		};
	}

	return null;
}

export type OnchainCancelWindowNotice = {
	message: string | null;
	expiresAtMs: number | null;
};

type OnchainCancelWindowJob = {
	runtime?: Pick<
		NonNullable<ApiBiddingJob['runtime']>,
		'activeOrderId' | 'activeOrderPlacedAt'
	> | null;
};

type OnchainCancelWindowOffer = {
	orderId: string;
	placedAt: string | null;
	nextRetryAt?: string | null;
};

// Computes a non-blocking notice when pause/archive falls inside OpenSea's 5-minute onchain-cancel window.
export function resolveOnchainCancelWindowNotice(input: {
	isBatchTokenDraft: boolean;
	currentJob: OnchainCancelWindowJob | null;
	canCancelCurrentJob: boolean;
	relatedCancelingOffers?: ReadonlyArray<OnchainCancelWindowOffer>;
	selectionJobs?: ReadonlyArray<OnchainCancelWindowJob>;
	canCancelSelectionJobs?: boolean;
	nowMs?: number;
}): OnchainCancelWindowNotice {
	const nowMs = input.nowMs ?? Date.now();
	if (input.isBatchTokenDraft) {
		if (!input.canCancelSelectionJobs || !input.selectionJobs?.length) {
			return { message: null, expiresAtMs: null };
		}
		let recentCount = 0;
		let earliestExpiryMs: number | null = null;
		let latestExpiryMs: number | null = null;
		for (const job of input.selectionJobs) {
			const expiresAtMs = activeOfferOnchainCancelWindowExpiresAtMs(job.runtime);
			if (expiresAtMs !== null && expiresAtMs > nowMs) {
				recentCount += 1;
				earliestExpiryMs =
					earliestExpiryMs === null ? expiresAtMs : Math.min(earliestExpiryMs, expiresAtMs);
				latestExpiryMs =
					latestExpiryMs === null ? expiresAtMs : Math.max(latestExpiryMs, expiresAtMs);
			}
		}
		if (recentCount === 0 || latestExpiryMs === null) {
			return { message: null, expiresAtMs: null };
		}
		const untilLabel = formatNoticeTimestamp(latestExpiryMs, nowMs, { showSeconds: true });
		if (recentCount === 1) {
			return {
				message: `1 selected offer under 5 min old (free offchain cancel at ${untilLabel}). Pause or archive cancels onchain now (network fee applies); modifying waits for free offchain cancel.`,
				expiresAtMs: earliestExpiryMs
			};
		}
		return {
			message: `${recentCount} selected offers under 5 min old (all free offchain by ${untilLabel}). Pause or archive cancels onchain now (network fee applies); modifying waits for free offchain cancel.`,
			expiresAtMs: earliestExpiryMs
		};
	}

	if (!input.canCancelCurrentJob || !input.currentJob) {
		return { message: null, expiresAtMs: null };
	}
	const recentExpiryByOrderId = new Map<string, number>();
	const activeOrderId = input.currentJob.runtime?.activeOrderId;
	const activeExpiresAtMs = activeOfferOnchainCancelWindowExpiresAtMs(input.currentJob.runtime);
	if (activeOrderId && activeExpiresAtMs !== null && activeExpiresAtMs > nowMs) {
		recentExpiryByOrderId.set(activeOrderId, activeExpiresAtMs);
	}
	for (const offer of input.relatedCancelingOffers ?? []) {
		if (!offer.orderId || recentExpiryByOrderId.has(offer.orderId)) {
			continue;
		}
		const offerExpiresAtMs = resolveOfferOnchainCancelWindowExpiresAtMs(offer);
		if (offerExpiresAtMs !== null && offerExpiresAtMs > nowMs) {
			recentExpiryByOrderId.set(offer.orderId, offerExpiresAtMs);
		}
	}
	if (recentExpiryByOrderId.size === 0) {
		return { message: null, expiresAtMs: null };
	}
	let earliestExpiryMs = Number.POSITIVE_INFINITY;
	let latestExpiryMs = 0;
	for (const expiresAtMs of recentExpiryByOrderId.values()) {
		if (expiresAtMs < earliestExpiryMs) earliestExpiryMs = expiresAtMs;
		if (expiresAtMs > latestExpiryMs) latestExpiryMs = expiresAtMs;
	}
	const untilLabel = formatNoticeTimestamp(latestExpiryMs, nowMs, { showSeconds: true });
	if (recentExpiryByOrderId.size === 1) {
		return {
			message: `Free offchain cancel opens at ${untilLabel}. Pause or archive cancels onchain now (network fee applies); modifying the job waits for free offchain cancel.`,
			expiresAtMs: earliestExpiryMs
		};
	}
	return {
		message: `${recentExpiryByOrderId.size} offers on this job are under 5 min old (all free offchain by ${untilLabel}). Pause or archive cancels each onchain now (network fees apply); modifying the job waits for free offchain cancel.`,
		expiresAtMs: earliestExpiryMs
	};
}

function resolveOfferOnchainCancelWindowExpiresAtMs(
	offer: OnchainCancelWindowOffer
): number | null {
	if (offer.placedAt) {
		const placedAtMs = Date.parse(offer.placedAt);
		if (Number.isFinite(placedAtMs)) {
			return placedAtMs + OPEN_SEA_ONCHAIN_CANCEL_WINDOW_MS;
		}
	}
	if (offer.nextRetryAt) {
		const retryAtMs = Date.parse(offer.nextRetryAt);
		if (Number.isFinite(retryAtMs)) {
			return retryAtMs;
		}
	}
	return null;
}

function activeOfferOnchainCancelWindowExpiresAtMs(
	runtime: OnchainCancelWindowJob['runtime']
): number | null {
	if (!runtime?.activeOrderId || !runtime.activeOrderPlacedAt) {
		return null;
	}
	const placedAtMs = Date.parse(runtime.activeOrderPlacedAt);
	if (!Number.isFinite(placedAtMs)) {
		return null;
	}
	return placedAtMs + OPEN_SEA_ONCHAIN_CANCEL_WINDOW_MS;
}

export function buildBiddingPanelNotices(input: {
	authorizationRecoveryMessage: string | null;
	runtimeLastError: string | null;
	policyDeferral: ApiBiddingJobPolicyDeferral | null | undefined;
	traitOfferTrustRequired: boolean;
	traitOfferTrustRequiredMessage: string;
	selectedDraftUnsupported: boolean;
	selectedDraftUnsupportedMessage: string;
	onchainCancelNoticeMessage?: string | null;
	nowMs?: number;
}): BiddingPanelNotice[] {
	const notices: BiddingPanelNotice[] = [];

	if (input.authorizationRecoveryMessage) {
		notices.push({
			id: 'authorization-recovery',
			severity: 'warn',
			label: 'authorization',
			message: input.authorizationRecoveryMessage
		});
	} else {
		if (input.runtimeLastError?.trim()) {
			const formatted = formatBiddingPanelError(input.runtimeLastError);
			notices.push({
				id: 'runtime-error',
				severity: 'error',
				label: 'error',
				message: formatted.message,
				detail: formatted.detail
			});
		}
		const deferralNotice = formatPolicyDeferralNotice(input.policyDeferral, input.nowMs);
		if (deferralNotice) {
			notices.push(deferralNotice);
		}
	}

	if (input.traitOfferTrustRequired) {
		notices.push({
			id: 'trait-trust-required',
			severity: 'warn',
			label: 'trait trust',
			message: input.traitOfferTrustRequiredMessage
		});
	}

	if (input.onchainCancelNoticeMessage?.trim()) {
		notices.push({
			id: 'onchain-cancel-window',
			severity: 'info',
			label: 'onchain cancel',
			message: input.onchainCancelNoticeMessage.trim()
		});
	}

	if (input.selectedDraftUnsupported) {
		notices.push({
			id: 'unsupported-draft',
			severity: 'error',
			label: 'unsupported',
			message: input.selectedDraftUnsupportedMessage
		});
	}

	return notices;
}

function findCleanSummarySplit(text: string): number | null {
	const slice = text.slice(0, ERROR_SUMMARY_MAX_LENGTH);
	for (const delimiter of ['. ', '; ', ' | ', ': ']) {
		const index = slice.lastIndexOf(delimiter);
		if (index >= ERROR_SPLIT_MIN_INDEX) {
			return delimiter === '. ' ? index + 1 : index;
		}
	}
	return null;
}

function formatRepostCooldownBypassAdvice(
	blockedPriceEth: string | null | undefined
): string | null {
	if (!blockedPriceEth) {
		return null;
	}
	try {
		const cancelledWei = parseEther(blockedPriceEth.trim());
		if (cancelledWei <= 0n) {
			return null;
		}
		const { minHigherWei, maxLowerWei } = computeOpenSeaRepostCooldownBypassPricesWei(cancelledWei);
		const minHigherEth = formatEther(minHigherWei);
		if (maxLowerWei !== null) {
			return `Bid >= ${minHigherEth} WETH (or <= ${formatEther(maxLowerWei)} WETH) to place immediately.`;
		}
		return `Bid >= ${minHigherEth} WETH to place immediately.`;
	} catch {
		return null;
	}
}

function formatNoticeTimestamp(
	untilMs: number,
	nowMs: number,
	options: { showSeconds?: boolean } = {}
): string {
	const date = new Date(untilMs);
	const hours = String(date.getUTCHours()).padStart(2, '0');
	const minutes = String(date.getUTCMinutes()).padStart(2, '0');
	const remainingMs = Math.max(0, untilMs - nowMs);
	if (options.showSeconds) {
		const seconds = String(date.getUTCSeconds()).padStart(2, '0');
		const totalSeconds = Math.max(1, Math.ceil(remainingMs / 1_000));
		const mins = Math.floor(totalSeconds / 60);
		const secs = totalSeconds % 60;
		const relative = mins > 0 ? (secs > 0 ? `${mins}m ${secs}s` : `${mins}m`) : `${secs}s`;
		return `${hours}:${minutes}:${seconds} UTC (in ${relative})`;
	}
	const remainingMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
	const relative =
		remainingMinutes >= 60
			? `${Math.floor(remainingMinutes / 60)}h ${remainingMinutes % 60}m`
			: `${remainingMinutes}m`;
	return `${hours}:${minutes} UTC (in ${relative})`;
}
