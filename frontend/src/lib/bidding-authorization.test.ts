import { describe, expect, it } from 'vitest';
import {
	TRADING_BIDDING_AUTHORIZATION_STATUS,
	type TradingBiddingAuthorizationStatus
} from '@artgod/shared/types';
import type { ApiBiddingAuthorization } from '$lib/api-types';
import { biddingAuthorizationRecoveryMessage } from '$lib/bidding-authorization';

function authorization(status: TradingBiddingAuthorizationStatus): ApiBiddingAuthorization {
	return {
		status,
		maxUnitBidWei: null,
		maxUnitBidEth: null,
		maxQuantity: null
	};
}

describe('bidding authorization presentation', () => {
	it.each([
		[
			TRADING_BIDDING_AUTHORIZATION_STATUS.NotIncluded,
			'Save and enable a bidding job for milady in this connected workspace.'
		],
		[
			TRADING_BIDDING_AUTHORIZATION_STATUS.UpdateRequired,
			'Review and save the current bidding jobs for milady. Check the policy status for any offer awaiting a confirmed result.'
		],
		[
			TRADING_BIDDING_AUTHORIZATION_STATUS.Unavailable,
			'Refresh bidding policy in Admin. Resolve any pending offer results before starting again.'
		]
	])('provides the recovery action for %s', (status, message) => {
		expect(biddingAuthorizationRecoveryMessage(authorization(status), 'milady')).toBe(message);
	});

	it.each([
		TRADING_BIDDING_AUTHORIZATION_STATUS.Included,
		TRADING_BIDDING_AUTHORIZATION_STATUS.Inactive
	])('does not prescribe an authorization restart for %s', (status) => {
		expect(biddingAuthorizationRecoveryMessage(authorization(status), 'milady')).toBeNull();
	});
});
