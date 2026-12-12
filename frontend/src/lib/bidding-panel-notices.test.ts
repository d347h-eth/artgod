import { describe, expect, it } from 'vitest';
import { TRADING_BIDDING_POLICY_DEFERRAL_REASON } from '@artgod/shared/types';
import {
	buildBiddingPanelNotices,
	formatBiddingPanelError,
	formatPolicyDeferralNotice,
	resolveOnchainCancelWindowNotice
} from './bidding-panel-notices';

describe('formatBiddingPanelError', () => {
	it('keeps concise errors intact while stripping redundant Server Error prefixes', () => {
		expect(formatBiddingPanelError('Server Error: Error: insufficient WETH balance')).toEqual({
			message: 'insufficient WETH balance',
			detail: null
		});
		expect(formatBiddingPanelError('native bidding mandate rejected offer')).toEqual({
			message: 'native bidding mandate rejected offer',
			detail: null
		});
	});

	it('splits long raw error slabs into a clean summary line and bounded secondary detail', () => {
		const raw =
			'Server Error: OpenSea rejected offer placement after validation checks failed. ' +
			'Raw diagnostics payload with repeated upstream trace fields and extended metadata that would otherwise flood the compact bidding panel.';
		const formatted = formatBiddingPanelError(raw);
		expect(formatted.message).toBe(
			'OpenSea rejected offer placement after validation checks failed.'
		);
		expect(formatted.detail).toContain('Raw diagnostics payload');
	});
});

describe('formatPolicyDeferralNotice', () => {
	const nowMs = Date.parse('2026-12-12T10:00:00.000Z');

	it('formats active repost cooldown with concrete bypass WETH prices and hides expired deferrals', () => {
		const active = formatPolicyDeferralNotice(
			{
				reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
				until: '2026-12-12T11:30:00.000Z',
				blockedPriceEth: '1.25'
			},
			nowMs
		);
		expect(active).toEqual({
			id: 'policy-deferral-repost-cooldown',
			severity: 'info',
			label: 'repost cooldown',
			message:
				'Item offer paused near 1.25 WETH until 11:30 UTC (in 1h 30m) after recent cancel. Bid >= 1.27 WETH (or <= 1.23 WETH) to place immediately.'
		});

		const smallPrice = formatPolicyDeferralNotice(
			{
				reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
				until: '2026-12-12T11:55:00.000Z',
				blockedPriceEth: '0.0007'
			},
			nowMs
		);
		expect(smallPrice?.message).toBe(
			'Item offer paused near 0.0007 WETH until 11:55 UTC (in 1h 55m) after recent cancel. Bid >= 0.0008 WETH (or <= 0.0006 WETH) to place immediately.'
		);

		const minStepPrice = formatPolicyDeferralNotice(
			{
				reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
				until: '2026-12-12T11:30:00.000Z',
				blockedPriceEth: '0.0001'
			},
			nowMs
		);
		expect(minStepPrice?.message).toBe(
			'Item offer paused near 0.0001 WETH until 11:30 UTC (in 1h 30m) after recent cancel. Bid >= 0.0002 WETH to place immediately.'
		);

		const expired = formatPolicyDeferralNotice(
			{
				reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
				until: '2026-12-12T09:59:00.000Z',
				blockedPriceEth: '1.25'
			},
			nowMs
		);
		expect(expired).toBeNull();
	});

	it('formats rate limit, offer credits, and active offer cap deferrals distinctly', () => {
		expect(
			formatPolicyDeferralNotice(
				{
					reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RateLimited,
					until: '2026-12-12T10:15:00.000Z',
					blockedPriceEth: null
				},
				nowMs
			)
		).toMatchObject({
			severity: 'warn',
			label: 'rate limit',
			message: 'OpenSea wallet offer rate limit reached; retrying at 10:15 UTC (in 15m).'
		});

		expect(
			formatPolicyDeferralNotice(
				{
					reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.CreditsExhausted,
					until: '2026-12-12T10:08:00.000Z',
					blockedPriceEth: null
				},
				nowMs
			)
		).toMatchObject({
			severity: 'warn',
			label: 'offer credits',
			message: 'OpenSea offer credits exhausted; retrying at 10:08 UTC (in 8m).'
		});

		expect(
			formatPolicyDeferralNotice(
				{
					reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.MaxActiveOrders,
					until: '2026-12-12T10:05:00.000Z',
					blockedPriceEth: null
				},
				nowMs
			)
		).toMatchObject({
			severity: 'warn',
			label: 'active offer cap',
			message: 'Wallet active offer limit reached; retrying at 10:05 UTC (in 5m).'
		});
	});
});

describe('buildBiddingPanelNotices', () => {
	it('prioritizes authorization recovery over raw runtime errors and renders uniform info/error stacks', () => {
		const authNotices = buildBiddingPanelNotices({
			authorizationRecoveryMessage: 'Authorize collection in Admin Bots.',
			runtimeLastError: 'native bidding mandate rejected offer',
			policyDeferral: {
				reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RateLimited,
				until: '2026-12-12T10:15:00.000Z',
				blockedPriceEth: null
			},
			traitOfferTrustRequired: false,
			traitOfferTrustRequiredMessage: 'Trust trait offers in Admin Config.',
			selectedDraftUnsupported: false,
			selectedDraftUnsupportedMessage: 'Unsupported target.',
			nowMs: Date.parse('2026-12-12T10:00:00.000Z')
		});
		expect(authNotices.map((n) => n.id)).toEqual(['authorization-recovery']);

		const combined = buildBiddingPanelNotices({
			authorizationRecoveryMessage: null,
			runtimeLastError: 'Server Error: transient orderbook error',
			policyDeferral: {
				reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
				until: '2026-12-12T11:00:00.000Z',
				blockedPriceEth: '1.1'
			},
			traitOfferTrustRequired: false,
			traitOfferTrustRequiredMessage: 'Trust trait offers in Admin Config.',
			selectedDraftUnsupported: false,
			selectedDraftUnsupportedMessage: 'Unsupported target.',
			onchainCancelNoticeMessage: 'Offer placed under 5m ago; pause/archive cancels onchain.',
			nowMs: Date.parse('2026-12-12T10:00:00.000Z')
		});
		expect(combined.map((n) => ({ id: n.id, severity: n.severity }))).toEqual([
			{ id: 'runtime-error', severity: 'error' },
			{ id: 'policy-deferral-repost-cooldown', severity: 'info' },
			{ id: 'onchain-cancel-window', severity: 'info' }
		]);
	});
});

describe('resolveOnchainCancelWindowNotice', () => {
	const nowMs = Date.parse('2026-12-12T10:02:00.000Z');

	it('warns on a single active offer placed under 5 minutes ago and auto-clears after 5 minutes', () => {
		const active = resolveOnchainCancelWindowNotice({
			isBatchTokenDraft: false,
			currentJob: {
				runtime: {
					activeOrderId: '0xorder',
					activeOrderPlacedAt: '2026-12-12T10:00:00.000Z'
				}
			},
			canCancelCurrentJob: true,
			nowMs
		});
		expect(active).toEqual({
			message:
				'Free offchain cancel opens at 10:05:00 UTC (in 3m). Pause or archive cancels onchain now (network fee applies); modifying the job waits for free offchain cancel.',
			expiresAtMs: Date.parse('2026-12-12T10:05:00.000Z')
		});

		const withSeconds = resolveOnchainCancelWindowNotice({
			isBatchTokenDraft: false,
			currentJob: {
				runtime: {
					activeOrderId: '0xorder',
					activeOrderPlacedAt: '2026-12-12T10:00:15.000Z'
				}
			},
			canCancelCurrentJob: true,
			nowMs: Date.parse('2026-12-12T10:02:00.000Z')
		});
		expect(withSeconds.message).toContain('10:05:15 UTC (in 3m 15s)');

		const expired = resolveOnchainCancelWindowNotice({
			isBatchTokenDraft: false,
			currentJob: {
				runtime: {
					activeOrderId: '0xorder',
					activeOrderPlacedAt: '2026-12-12T09:56:00.000Z'
				}
			},
			canCancelCurrentJob: true,
			nowMs
		});
		expect(expired).toEqual({ message: null, expiresAtMs: null });
	});

	it('counts recent active offers across multi-target selections and returns the earliest expiry', () => {
		const batch = resolveOnchainCancelWindowNotice({
			isBatchTokenDraft: true,
			currentJob: null,
			canCancelCurrentJob: false,
			canCancelSelectionJobs: true,
			selectionJobs: [
				{
					runtime: {
						activeOrderId: '0xrecent-1',
						activeOrderPlacedAt: '2026-12-12T09:58:00.000Z'
					}
				},
				{
					runtime: {
						activeOrderId: '0xrecent-2',
						activeOrderPlacedAt: '2026-12-12T10:01:00.000Z'
					}
				},
				{
					runtime: {
						activeOrderId: '0xold',
						activeOrderPlacedAt: '2026-12-12T09:50:00.000Z'
					}
				}
			],
			nowMs
		});
		expect(batch).toEqual({
			message:
				'2 selected offers under 5 min old (all free offchain by 10:06:00 UTC (in 4m)). Pause or archive cancels onchain now (network fee applies); modifying waits for free offchain cancel.',
			expiresAtMs: Date.parse('2026-12-12T10:03:00.000Z')
		});
	});

	it('counts stacked <5m offers on one job, deduplicates matching order IDs, and keeps warning while a deferred cancel is <5m old', () => {
		const stacked = resolveOnchainCancelWindowNotice({
			isBatchTokenDraft: false,
			currentJob: {
				runtime: {
					activeOrderId: '0x0009',
					activeOrderPlacedAt: '2026-12-12T10:01:00.000Z'
				}
			},
			relatedCancelingOffers: [
				{ orderId: '0x0009', placedAt: '2026-12-12T10:01:00.000Z' },
				{ orderId: '0x0007', placedAt: '2026-12-12T09:59:00.000Z' },
				{ orderId: '0xexpired', placedAt: '2026-12-12T09:50:00.000Z' }
			],
			canCancelCurrentJob: true,
			nowMs
		});
		expect(stacked).toEqual({
			message:
				'2 offers on this job are under 5 min old (all free offchain by 10:06:00 UTC (in 4m)). Pause or archive cancels each onchain now (network fees apply); modifying the job waits for free offchain cancel.',
			expiresAtMs: Date.parse('2026-12-12T10:04:00.000Z')
		});

		const onlyCancelingRecent = resolveOnchainCancelWindowNotice({
			isBatchTokenDraft: false,
			currentJob: {
				runtime: {
					activeOrderId: '0xolder-active',
					activeOrderPlacedAt: '2026-12-12T09:50:00.000Z'
				}
			},
			relatedCancelingOffers: [
				{ orderId: '0x0011-deferred', placedAt: '2026-12-12T10:00:00.000Z' }
			],
			canCancelCurrentJob: true,
			nowMs
		});
		expect(onlyCancelingRecent).toEqual({
			message:
				'Free offchain cancel opens at 10:05:00 UTC (in 3m). Pause or archive cancels onchain now (network fee applies); modifying the job waits for free offchain cancel.',
			expiresAtMs: Date.parse('2026-12-12T10:05:00.000Z')
		});
	});
});
