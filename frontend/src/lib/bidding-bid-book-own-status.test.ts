import { describe, expect, it } from 'vitest';
import {
	COLLECTION_BIDDING_BID_BOOK_OWN_STATE_FILTER as FILTER,
	TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE as PHASE,
	TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND as MATERIALIZATION,
	TRADING_BIDDING_BID_BOOK_OWN_STATE as STATE,
	TRADING_BIDDING_CANCELLATION_METHOD as CANCEL_METHOD,
	TRADING_BIDDING_JOB_RUNTIME_BID_POSITION as POSITION,
	TRADING_BOT_LIFECYCLE_STATUS as BOT,
	TRADING_JOB_STATUS as STATUS
} from '@artgod/shared/types';
import { countBiddingBidBookOwnStates } from '@artgod/shared/trading/bid-book-own-state';
import type { ApiBiddingOwnJobIntentRow } from './api-types';
import {
	ownBidPriceTierFilterTabs,
	ownBidStateFilterTabs,
	ownBidStatusBadges,
	ownBiddingJobStateBadges
} from './bidding-bid-book-own-status';
import {
	BIDDING_E2E_SCENARIO,
	BIDDING_E2E_SCENARIO_QUERY_PARAM,
	BIDDING_E2E_UNCONFIRMED_BID,
	buildBiddingE2eTokenDetailData
} from './e2e/bidding-automation-fixtures';

describe('saved order and cancellation states in the job panel', () => {
	it.each([
		[BOT.Inactive, PHASE.WaitingForBot],
		[BOT.Starting, PHASE.WaitingForBot],
		[BOT.Active, PHASE.Queued]
	] as const)('uses the %s heartbeat when a saved job has no visible bid row', (status, phase) => {
		const data = buildBiddingE2eTokenDetailData(
			BIDDING_E2E_UNCONFIRMED_BID.TokenId,
			new URLSearchParams({
				[BIDDING_E2E_SCENARIO_QUERY_PARAM]: BIDDING_E2E_SCENARIO.UnconfirmedBid
			})
		);
		const book = { ...data.tokenBiddingBidBook!, biddingBotStatus: status, bids: [] };
		expect(ownBiddingJobStateBadges(data.tokenBiddingJob, book)[0].kind).toBe(phase);
	});

	it('keeps a saved order unconfirmed while the bot is stopped after a spec edit', () => {
		const data = buildBiddingE2eTokenDetailData(
			BIDDING_E2E_UNCONFIRMED_BID.TokenId,
			new URLSearchParams({
				[BIDDING_E2E_SCENARIO_QUERY_PARAM]: BIDDING_E2E_SCENARIO.UnconfirmedBid
			})
		);
		const bidBook = data.tokenBiddingBidBook!;
		expect(data.tokenBiddingJob?.runtime).toBeNull();
		expect(bidBook.bids[0].materialization.phase).toBe(PHASE.WaitingForBot);
		expect(ownBiddingJobStateBadges(data.tokenBiddingJob, bidBook)).toEqual([
			{ kind: PHASE.Unconfirmed, label: 'unconfirmed' }
		]);
		bidBook.bids.reverse();
		expect(ownBiddingJobStateBadges(data.tokenBiddingJob, bidBook)[0].kind).toBe(PHASE.Unconfirmed);
	});

	it.each([
		{ scenario: BIDDING_E2E_SCENARIO.UnconfirmedBidCanceling, phase: PHASE.Canceling },
		{ scenario: BIDDING_E2E_SCENARIO.UnconfirmedBidCancelFailed, phase: PHASE.CancelFailed },
		{ scenario: BIDDING_E2E_SCENARIO.UnconfirmedBidCancelled, phase: PHASE.Cancelled }
	])('keeps the existing job cancellation phase $phase after a job edit', ({ scenario, phase }) => {
		const data = buildBiddingE2eTokenDetailData(
			BIDDING_E2E_UNCONFIRMED_BID.TokenId,
			new URLSearchParams({ [BIDDING_E2E_SCENARIO_QUERY_PARAM]: scenario })
		);
		// An enabled job must not replace explicit cancellation evidence with a queue status.
		const job = { ...data.tokenBiddingJob!, status: STATUS.Enabled };
		expect(
			ownBiddingJobStateBadges(job, data.tokenBiddingBidBook).map((badge) => badge.kind)
		).toContain(phase);
	});

	it('renders deferred offchain countdowns and active onchain labels on canceling badges', () => {
		const data = buildBiddingE2eTokenDetailData(
			BIDDING_E2E_UNCONFIRMED_BID.TokenId,
			new URLSearchParams({
				[BIDDING_E2E_SCENARIO_QUERY_PARAM]: BIDDING_E2E_SCENARIO.UnconfirmedBidCanceling
			})
		);
		const cancelingRow = data.tokenBiddingBidBook!.bids.find(
			(bid): bid is ApiBiddingOwnJobIntentRow =>
				bid.materialization.kind === MATERIALIZATION.OwnJobIntent &&
				bid.materialization.phase === PHASE.Canceling
		)!;
		const nowMs = Date.parse('2026-12-12T20:02:00Z');

		expect(
			ownBidStatusBadges(
				{
					...cancelingRow,
					materialization: {
						...cancelingRow.materialization,
						kind: MATERIALIZATION.OwnJobIntent,
						jobId: cancelingRow.materialization.jobId!,
						status: STATUS.Enabled,
						phase: PHASE.Canceling,
						cancellation: {
							method: CANCEL_METHOD.Offchain,
							nextRetryAt: '2026-12-12T20:05:00Z'
						}
					}
				},
				nowMs
			)
		).toEqual([{ kind: PHASE.Canceling, label: 'canceling offchain (in 3m)' }]);

		expect(
			ownBidStatusBadges(
				{
					...cancelingRow,
					materialization: {
						...cancelingRow.materialization,
						kind: MATERIALIZATION.OwnJobIntent,
						jobId: cancelingRow.materialization.jobId!,
						status: STATUS.Enabled,
						phase: PHASE.Canceling,
						cancellation: {
							method: CANCEL_METHOD.Offchain,
							nextRetryAt: '2026-12-12T20:02:45Z'
						}
					}
				},
				nowMs
			)
		).toEqual([{ kind: PHASE.Canceling, label: 'canceling offchain (in 45s)' }]);

		expect(
			ownBidStatusBadges(
				{
					...cancelingRow,
					materialization: {
						...cancelingRow.materialization,
						kind: MATERIALIZATION.OwnJobIntent,
						jobId: cancelingRow.materialization.jobId!,
						status: STATUS.Enabled,
						phase: PHASE.Canceling,
						cancellation: {
							method: CANCEL_METHOD.Offchain,
							nextRetryAt: '2026-12-12T20:01:59Z'
						}
					}
				},
				nowMs
			)
		).toEqual([{ kind: PHASE.Canceling, label: 'canceling offchain' }]);

		expect(
			ownBidStatusBadges(
				{
					...cancelingRow,
					materialization: {
						...cancelingRow.materialization,
						kind: MATERIALIZATION.OwnJobIntent,
						jobId: cancelingRow.materialization.jobId!,
						status: STATUS.Archived,
						phase: PHASE.Canceling,
						cancellation: {
							method: CANCEL_METHOD.Onchain,
							nextRetryAt: null
						}
					}
				},
				nowMs
			)
		).toEqual([{ kind: PHASE.Canceling, label: 'canceling now (onchain)' }]);
	});
});

describe('own bid state tabs', () => {
	it('shows every matching category including pause during cancellation and unknown market state', () => {
		const counts = countBiddingBidBookOwnStates([
			{
				isOwn: true,
				ownStatus: null,
				materialization: {
					kind: MATERIALIZATION.OwnJobIntent,
					phase: PHASE.CancelFailed,
					status: STATUS.Paused
				}
			},
			{
				isOwn: true,
				ownStatus: null,
				materialization: { kind: MATERIALIZATION.MarketBid, phase: null, status: null }
			}
		]);
		const tabs = ownBidStateFilterTabs(counts, PHASE.Paused);
		expect(tabs.map(({ key, count }) => ({ key, count }))).toEqual([
			{ key: FILTER.Active, count: 1 },
			{ key: PHASE.CancelFailed, count: 1 },
			{ key: STATE.Unknown, count: 1 },
			{ key: PHASE.Paused, count: 1 }
		]);
		expect(tabs.find((tab) => tab.active)?.key).toBe(PHASE.Paused);
		// Keep the selected category visible even when it has no matching rows.
		const emptySelection = ownBidStateFilterTabs(counts, POSITION.Winning);
		expect(emptySelection.find((tab) => tab.active)).toMatchObject({
			key: POSITION.Winning,
			count: 0
		});
		expect(emptySelection.filter((tab) => !tab.active).every((tab) => tab.count > 0)).toBe(true);
	});

	it('keeps empty active selected when every own row is paused, hiding it otherwise', () => {
		const counts = countBiddingBidBookOwnStates([
			{
				isOwn: true,
				ownStatus: null,
				materialization: {
					kind: MATERIALIZATION.OwnJobIntent,
					phase: PHASE.Canceling,
					status: STATUS.Paused
				}
			}
		]);
		const tabs = ownBidStateFilterTabs(counts, FILTER.Active);
		expect(tabs.map(({ key }) => key)).toEqual([FILTER.Active, PHASE.Canceling, PHASE.Paused]);
		expect(tabs.find((tab) => tab.active)).toMatchObject({ key: FILTER.Active, count: 0 });
		expect(ownBidStateFilterTabs(counts, null).map(({ key }) => key)).toEqual([
			PHASE.Canceling,
			PHASE.Paused
		]);
	});

	it('keeps only the selected tab when there are no own rows', () => {
		const counts = countBiddingBidBookOwnStates([]);
		expect(ownBidStateFilterTabs(counts, PHASE.Paused)).toMatchObject([
			{ key: PHASE.Paused, count: 0, active: true }
		]);
		expect(ownBidStateFilterTabs(counts, null)).toEqual([]);
	});
});

it('places manual first and retains an archived selected pricing tier at zero', () => {
	expect(
		ownBidPriceTierFilterTabs(
			{
				manual: 2,
				tiers: [
					{ tierId: 'tier-a', name: 'Base', status: STATUS.Enabled, sortOrder: 1, count: 1 },
					{ tierId: 'tier-old', name: 'Previous', status: STATUS.Archived, sortOrder: 2, count: 0 }
				]
			},
			'tier-old'
		)
	).toEqual([
		{ key: 'manual', label: 'manual', count: 2, active: false },
		{ key: 'tier-a', label: 'Base', count: 1, active: false },
		{ key: 'tier-old', label: 'Previous (archived)', count: 0, active: true }
	]);
});
