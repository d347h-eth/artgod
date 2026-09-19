import {
	TRADING_BIDDING_AUTHORIZATION_STATUS,
	type TradingBiddingAuthorizationStatus
} from '@artgod/shared/types';
import type { ApiBiddingAuthorization } from '$lib/api-types';

// Labels the collection-level authorization field shared by bid-book summaries.
export const BIDDING_AUTHORIZATION_META_LABEL = 'bidding authorization';

const BIDDING_AUTHORIZATION_STATUS_LABELS = {
	[TRADING_BIDDING_AUTHORIZATION_STATUS.Included]: 'included',
	[TRADING_BIDDING_AUTHORIZATION_STATUS.NotIncluded]: 'not included',
	[TRADING_BIDDING_AUTHORIZATION_STATUS.UpdateRequired]: 'update required',
	[TRADING_BIDDING_AUTHORIZATION_STATUS.Inactive]: 'inactive',
	[TRADING_BIDDING_AUTHORIZATION_STATUS.Unavailable]: 'unavailable'
} as const satisfies Record<TradingBiddingAuthorizationStatus, string>;

// Formats the backend-owned authorization state without exposing internal mandate terminology.
export function biddingAuthorizationLabel(authorization: ApiBiddingAuthorization): string {
	return BIDDING_AUTHORIZATION_STATUS_LABELS[authorization.status];
}

// Configuration authority belongs to saved Userland jobs; wallet startup stays in Admin.
export function biddingAuthorizationRecoveryMessage(
	authorization: ApiBiddingAuthorization | null,
	collectionName: string
): string | null {
	if (!authorization) {
		return null;
	}
	if (authorization.status === TRADING_BIDDING_AUTHORIZATION_STATUS.NotIncluded) {
		return `Save and enable a bidding job for ${collectionName} in this connected workspace.`;
	}
	if (authorization.status === TRADING_BIDDING_AUTHORIZATION_STATUS.UpdateRequired) {
		return `Review and save the current bidding jobs for ${collectionName}. Check the policy status for any offer awaiting a confirmed result.`;
	}
	if (authorization.status === TRADING_BIDDING_AUTHORIZATION_STATUS.Unavailable) {
		return 'Refresh bidding policy in Admin. Resolve any pending offer results before starting again.';
	}
	return null;
}
