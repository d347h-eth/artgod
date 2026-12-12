import { TRADING_BIDDING_POLICY_DEFERRAL_REASON } from '@artgod/shared/types';
import type { ApiBiddingJobPolicyDeferral } from '$lib/api-types';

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
		const priceScope = deferral.blockedPriceEth
			? ` near ${deferral.blockedPriceEth} WETH (resumes earlier if target moves > 1.1%)`
			: '';
		return {
			id: 'policy-deferral-repost-cooldown',
			severity: 'info',
			label: 'repost cooldown',
			message: `Item offer deferred until ${untilLabel} after recent cancel${priceScope}.`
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

function formatNoticeTimestamp(untilMs: number, nowMs: number): string {
	const date = new Date(untilMs);
	const hours = String(date.getUTCHours()).padStart(2, '0');
	const minutes = String(date.getUTCMinutes()).padStart(2, '0');
	const remainingMinutes = Math.max(1, Math.ceil((untilMs - nowMs) / 60_000));
	const relative =
		remainingMinutes >= 60
			? `${Math.floor(remainingMinutes / 60)}h ${remainingMinutes % 60}m`
			: `${remainingMinutes}m`;
	return `${hours}:${minutes} UTC (in ${relative})`;
}
