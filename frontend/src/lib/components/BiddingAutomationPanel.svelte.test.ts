import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import {
	COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE,
	TRADING_BIDDING_AUTHORIZATION_STATUS,
	TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE,
	TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND,
	TRADING_BIDDING_BID_BOOK_SOURCE,
	TRADING_BIDDING_BID_SCOPE_KIND,
	TRADING_BIDDING_JOB_RUNTIME_BID_POSITION,
	TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT,
	TRADING_BIDDING_JOB_PRICING_SOURCE_KIND,
	TRADING_BIDDING_POLICY_DEFERRAL_REASON,
	TRADING_BIDDING_TIER_SELECTION_MODE,
	TRADING_BOT_LIFECYCLE_STATUS,
	TRADING_JOB_TARGET_KIND,
	TRADING_JOB_STATUS
} from '@artgod/shared/types';
import {
	BIDDING_AUTOMATION_DRAFT_TARGET_TYPE,
	BIDDING_AUTOMATION_FILTER_SELECTION_STATE,
	BIDDING_AUTOMATION_FILTER_TARGET_INTENT,
	BIDDING_AUTOMATION_PRICING_MODE,
	BIDDING_AUTOMATION_SELECTION_SOURCE_TYPE,
	BIDDING_AUTOMATION_TOKEN_FILTER_SOURCE,
	buildBiddingAutomationDraftFromBid,
	buildBiddingAutomationDraftFromSelection,
	type BiddingAutomationDraft
} from '$lib/bidding-automation';
import { BIDDING_TRAIT_OFFER_TRUST_REQUIRED_MESSAGE } from '$lib/bidding-trait-offer-policy';
import {
	TERRAFORMS_SEED_CLASS_ATTRIBUTE_KEY,
	TERRAFORMS_SEED_CLASS_ATTRIBUTE_VALUES
} from '@artgod/shared/extensions/terraforms';
import type { ApiBiddingBidBookRow, ApiBiddingJob } from '$lib/api-types';
import { TEST_IDS } from '$lib/test-ids';
import BiddingAutomationPanel from './BiddingAutomationPanel.svelte';

function exactPrice(wei: string, eth: string): ApiBiddingBidBookRow['price'] {
	return {
		kind: 'exact',
		wei,
		eth
	};
}

describe('BiddingAutomationPanel', () => {
	it('renders token job state and editable scalar fields when open', () => {
		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: {
					id: 1,
					type: 'evm',
					publicChainId: 1,
					slug: 'ethereum',
					name: 'Ethereum'
				},
				collection: {
					chainId: 1,
					collectionId: 1,
					slug: 'milady',
					address: '0x1111111111111111111111111111111111111111',
					standard: 'erc721',
					status: 'live',
					deploymentBlock: 1,
					bootstrapAnchorBlock: null,
					createdAt: '2026-01-01T00:00:00Z',
					updatedAt: '2026-01-01T00:00:00Z'
				},
				token: {
					tokenId: '1',
					marketplaceBiddingSupported: true,
					name: 'Milady #1',
					image: 'https://example.com/1.png',
					animationUrl: null,
					listingPrice: null,
					listingCurrency: null,
					currentHolder: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
					attributes: [],
					hasMetadata: true,
					metadataUpdatedAt: '2026-01-01T00:00:00Z'
				},
				job: {
					jobId: 'job-token-1',
					status: 'enabled',
					revision: 2,
					createdAt: '2026-01-01T00:00:00Z',
					updatedAt: '2026-01-01T12:00:00Z',
					archivedAt: null,
					target: {
						type: 'token',
						tokenId: '1'
					},
					config: {
						floorEth: '0.1',
						ceilingEth: '0.2',
						deltaEth: '0.01',
						pricingSource: null
					},
					runtime: {
						currentPriceEth: '0.15',
						activeOrderId: '0xabc123',
						activeProtocolAddress: '0xdef456',
						activeOrderPlacedAt: '2026-01-01T12:00:00Z',
						activeOrderVerifiedAt: '2026-01-01T12:00:02Z',
						activeExpirationTimeMs: 1760000000000,
						bidPosition: null,
						bidConstraints: [],
						competitorPriceEth: null,
						lastRunAt: '2026-01-01T13:00:00Z',
						lastError: null,
						updatedAt: '2026-01-01T13:00:30Z'
					}
				},
				bidBook: {
					state: {
						source: 'orders',
						updatedAt: null,
						snapshotRefreshedAtMs: null,
						projectedAt: null,
						rowCount: 0,
						durationMs: null,
						lastError: null
					},
					biddingBotStatus: TRADING_BOT_LIFECYCLE_STATUS.Inactive,
					biddingAuthorization: null,
					ownMakerAddress: null,
					bids: []
				},
				onClose: () => {},
				onJobChange: () => {}
			}
		});

		expect(body).toContain('role="dialog"');
		expect(body).toContain('>bidding<');
		expect(body).toContain('>state<');
		expect(body).toContain('>queued</span>');
		expect(body).not.toContain('>current price<');
		expect(body).not.toContain('>active order<');
		expect(body).toContain('value="0.1"');
		expect(body).toContain('value="0.2"');
		expect(body).toContain('value="0.01"');
		expect(body).not.toContain('>revision<');
		expect(body).not.toContain('>modified<');
		expect(body).not.toContain('>refreshed<');
		expect(body).not.toContain('bidding-automation-status');
		expect(body).toContain('>modify<');
		expect(body).toContain('>pause<');
		expect(body).toContain('>archive<');
	});

	it('renders backend-owned market bid state for the current job', () => {
		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: testToken(),
				job: testTokenJob(TRADING_JOB_STATUS.Enabled),
				bidBook: {
					state: {
						source: TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot,
						updatedAt: null,
						snapshotRefreshedAtMs: null,
						projectedAt: null,
						rowCount: 1,
						durationMs: null,
						lastError: null
					},
					biddingBotStatus: TRADING_BOT_LIFECYCLE_STATUS.Active,
					biddingAuthorization: null,
					ownMakerAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
					bids: [
						{
							orderId: '0xown-token',
							source: TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot,
							materialization: {
								kind: TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND.MarketBid,
								jobId: null,
								status: null,
								phase: null
							},
							scope: {
								kind: TRADING_BIDDING_BID_SCOPE_KIND.Token,
								label: '#1',
								tokenId: '1',
								traits: []
							},
							maker: {
								address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
								label: 'You',
								isOwn: true
							},
							price: exactPrice('200000000000000000', '0.2'),
							bidLimits: null,
							quantity: '1',
							currencyAddress: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
							currencySymbol: 'WETH',
							protocolAddress: null,
							validUntil: 1_900_000_000,
							placedAt: '2026-01-02T00:00:00Z',
							snapshotRefreshedAtMs: null,
							seenAt: '2026-01-02T00:00:00Z',
							ownStatus: {
								position: 'winning',
								constraints: ['ceiling'],
								job: {
									jobId: 'job-token-1',
									revision: 2,
									status: TRADING_JOB_STATUS.Enabled
								}
							}
						}
					]
				},
				onClose: () => {},
				onJobChange: () => {}
			}
		});

		expect(body).toContain('>state<');
		expect(body).toContain('>winning</span>');
		expect(body).toContain('>hit ceiling</span>');
		expect(body).not.toContain('>queued</span>');
	});

	it('replaces queued state and internal errors with actionable authorization recovery', () => {
		const job = testTokenJob(TRADING_JOB_STATUS.Enabled);
		if (job.runtime) {
			job.runtime.lastError = 'native bidding mandate rejected offer';
		}
		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: testToken(),
				job,
				bidBook: {
					state: {
						source: TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot,
						updatedAt: null,
						snapshotRefreshedAtMs: null,
						projectedAt: null,
						rowCount: 0,
						durationMs: null,
						lastError: null
					},
					biddingBotStatus: TRADING_BOT_LIFECYCLE_STATUS.Active,
					biddingAuthorization: {
						status: TRADING_BIDDING_AUTHORIZATION_STATUS.NotIncluded,
						maxUnitBidWei: null,
						maxUnitBidEth: null,
						maxQuantity: null
					},
					ownMakerAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
					bids: []
				},
				onClose: () => {},
				onJobChange: () => {}
			}
		});

		expect(body).toContain('>authorization required</span>');
		expect(body).not.toContain('>queued</span>');
		expect(body).toContain(
			'Stop and start the bidding bot in Admin, then include milady in the new bidding authorization.'
		);
		expect(body).not.toContain('native bidding mandate rejected offer');
	});

	it('uses bid-book row state over stale panel job lifecycle badges', () => {
		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: testToken(),
				job: testTokenJob(TRADING_JOB_STATUS.Paused),
				bidBook: {
					state: {
						source: TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot,
						updatedAt: null,
						snapshotRefreshedAtMs: null,
						projectedAt: null,
						rowCount: 1,
						durationMs: null,
						lastError: null
					},
					biddingBotStatus: TRADING_BOT_LIFECYCLE_STATUS.Active,
					biddingAuthorization: null,
					ownMakerAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
					bids: [
						{
							orderId: '0xown-token',
							source: TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot,
							materialization: {
								kind: TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND.MarketBid,
								jobId: null,
								status: null,
								phase: null
							},
							scope: {
								kind: TRADING_BIDDING_BID_SCOPE_KIND.Token,
								label: '#1',
								tokenId: '1',
								traits: []
							},
							maker: {
								address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
								label: 'You',
								isOwn: true
							},
							price: exactPrice('200000000000000000', '0.2'),
							bidLimits: null,
							quantity: '1',
							currencyAddress: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
							currencySymbol: 'WETH',
							protocolAddress: null,
							validUntil: 1_900_000_000,
							placedAt: '2026-01-02T00:00:00Z',
							snapshotRefreshedAtMs: null,
							seenAt: '2026-01-02T00:00:00Z',
							ownStatus: {
								position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing,
								constraints: [TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling],
								job: {
									jobId: 'job-token-1',
									revision: 3,
									status: TRADING_JOB_STATUS.Enabled
								}
							}
						}
					]
				},
				onClose: () => {},
				onJobChange: () => {}
			}
		});

		expect(body).toContain('>losing</span>');
		expect(body).toContain('>hit ceiling</span>');
		expect(body).not.toContain('>paused</span>');
		expect(body).not.toContain('>queued</span>');
	});

	it('uses bid-book cancellation intent state for archived jobs still visible in the bid book', () => {
		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: testToken(),
				job: testTokenJob(TRADING_JOB_STATUS.Archived),
				bidBook: {
					state: {
						source: TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot,
						updatedAt: null,
						snapshotRefreshedAtMs: null,
						projectedAt: null,
						rowCount: 1,
						durationMs: null,
						lastError: null
					},
					biddingBotStatus: TRADING_BOT_LIFECYCLE_STATUS.Active,
					biddingAuthorization: null,
					ownMakerAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
					bids: [
						{
							orderId: '0xown-token-canceling',
							source: TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot,
							materialization: {
								kind: TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND.OwnJobIntent,
								jobId: 'job-token-1',
								status: TRADING_JOB_STATUS.Archived,
								phase: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Canceling
							},
							scope: {
								kind: TRADING_BIDDING_BID_SCOPE_KIND.Token,
								label: '#1',
								tokenId: '1',
								traits: []
							},
							maker: {
								address: null,
								label: 'You',
								isOwn: true
							},
							price: exactPrice('200000000000000000', '0.2'),
							bidLimits: null,
							quantity: '1',
							currencyAddress: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
							currencySymbol: 'WETH',
							protocolAddress: null,
							validUntil: 1_900_000_000,
							placedAt: '2026-01-02T00:00:00Z',
							snapshotRefreshedAtMs: null,
							seenAt: '2026-01-02T00:00:00Z',
							ownStatus: null
						}
					]
				},
				onClose: () => {},
				onJobChange: () => {}
			}
		});

		expect(body).toContain('>canceling</span>');
		expect(body).not.toContain('>queued</span>');
		expect(body).not.toContain('>paused</span>');
	});

	it('uses the collection default delta for empty manual drafts', () => {
		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: testToken(),
				job: null,
				biddingSettings: {
					tierSelectionMode: TRADING_BIDDING_TIER_SELECTION_MODE.Buttons,
					defaultDeltaEth: '0.004',
					updatedAt: null
				}
			}
		});

		expect(body).toContain('value="0.004"');
	});

	it('renders selected trait bid drafts as submittable collection-scope jobs', () => {
		const draft = buildBiddingAutomationDraftFromBid({
			orderId: '0xtrait-bid',
			source: 'orders',
			materialization: {
				kind: 'market_bid',
				jobId: null,
				status: null,
				phase: null
			},
			scope: {
				kind: 'trait',
				label: 'Biome=42 + Mode=Terrain',
				tokenId: null,
				traits: [
					{ type: 'Biome', value: '42' },
					{ type: 'Mode', value: 'Terrain' }
				]
			},
			maker: {
				address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
				label: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
				isOwn: false
			},
			price: exactPrice('300000000000000000', '0.3'),
			bidLimits: null,
			quantity: '1',
			currencyAddress: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
			currencySymbol: 'WETH',
			protocolAddress: null,
			validUntil: 1_900_000_000,
			placedAt: '2026-01-02T00:00:00Z',
			snapshotRefreshedAtMs: null,
			seenAt: '2026-01-02T00:00:00Z',
			ownStatus: null
		});

		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: {
					id: 1,
					type: 'evm',
					publicChainId: 1,
					slug: 'ethereum',
					name: 'Ethereum'
				},
				collection: {
					chainId: 1,
					collectionId: 1,
					slug: 'milady',
					address: '0x1111111111111111111111111111111111111111',
					standard: 'erc721',
					status: 'live',
					deploymentBlock: 1,
					bootstrapAnchorBlock: null,
					createdAt: '2026-01-01T00:00:00Z',
					updatedAt: '2026-01-01T00:00:00Z'
				},
				token: null,
				job: null,
				draft,
				trustOpenSeaSignedZoneTraitOffers: true,
				onClose: () => {}
			}
		});

		expect(body).toContain('Biome=42 + Mode=Terrain');
		expect(body).not.toContain('not available');
		expect(body).toContain('value="0.301"');
		expect(body).toContain('value="0.001"');
		expect(body).toContain('>create<');
		expect(body).toContain('disabled="">pause<');
		expect(body).toContain('disabled="">archive<');
	});

	it('replaces a new trait job form with the SignedZone acknowledgement requirement', () => {
		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: null,
				job: null,
				draft: testTraitDraft(),
				onClose: () => {}
			}
		});

		expect(body).toContain(BIDDING_TRAIT_OFFER_TRUST_REQUIRED_MESSAGE);
		expect(body).toContain('Biome=42');
		expect(body).not.toContain('id="bidding-automation-pricing-select"');
		expect(body).not.toContain(`data-testid="${TEST_IDS.BiddingPanelCreate}"`);
		expect(body).not.toContain(`data-testid="${TEST_IDS.BiddingPanelPause}"`);
		expect(body).not.toContain(`data-testid="${TEST_IDS.BiddingPanelArchive}"`);
	});

	it('keeps an enabled trait job readable with only pause and archive actions', () => {
		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: null,
				job: null,
				draft: testTraitDraft(testTraitJob(TRADING_JOB_STATUS.Enabled)),
				onClose: () => {}
			}
		});

		expect(body).toContain(BIDDING_TRAIT_OFFER_TRUST_REQUIRED_MESSAGE);
		expect(body).toMatch(/id="bidding-automation-floor"[^>]*value="0\.2"[^>]*disabled=""/);
		expect(body).toMatch(/id="bidding-automation-ceiling"[^>]*value="0\.4"[^>]*disabled=""/);
		expect(body).toMatch(/id="bidding-automation-delta"[^>]*value="0\.01"[^>]*disabled=""/);
		expect(body).toMatch(new RegExp(`data-testid="${TEST_IDS.BiddingPanelPause}"[^>]*>\\s*pause`));
		expect(body).not.toMatch(
			new RegExp(`data-testid="${TEST_IDS.BiddingPanelPause}"[^>]*disabled`)
		);
		expect(body).toMatch(
			new RegExp(`data-testid="${TEST_IDS.BiddingPanelArchive}"[^>]*>\\s*archive`)
		);
		expect(body).not.toMatch(
			new RegExp(`data-testid="${TEST_IDS.BiddingPanelArchive}"[^>]*disabled`)
		);
		expect(body).not.toContain(`data-testid="${TEST_IDS.BiddingPanelModify}"`);
		expect(body).not.toContain(`data-testid="${TEST_IDS.BiddingPanelActivate}"`);
		expect(body).not.toContain(`data-testid="${TEST_IDS.BiddingPanelCreate}"`);
		expect(body).not.toContain('>reset<');
	});

	it('does not expose activate for a paused trait job while trust is disabled', () => {
		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: null,
				job: null,
				draft: testTraitDraft(testTraitJob(TRADING_JOB_STATUS.Paused)),
				onClose: () => {}
			}
		});

		expect(body).toContain(BIDDING_TRAIT_OFFER_TRUST_REQUIRED_MESSAGE);
		expect(body).toContain(`data-testid="${TEST_IDS.BiddingPanelArchive}"`);
		expect(body).not.toContain(`data-testid="${TEST_IDS.BiddingPanelPause}"`);
		expect(body).not.toContain(`data-testid="${TEST_IDS.BiddingPanelActivate}"`);
		expect(body).not.toContain(`data-testid="${TEST_IDS.BiddingPanelModify}"`);
	});

	it('renders unsupported trait drafts without form controls or actions', () => {
		const draft = {
			source: {
				type: BIDDING_AUTOMATION_SELECTION_SOURCE_TYPE.FilteredTokens,
				targetIntent: BIDDING_AUTOMATION_FILTER_TARGET_INTENT.TraitJob,
				filter: {
					source: BIDDING_AUTOMATION_TOKEN_FILTER_SOURCE.TokenBrowser,
					selectedTraits: [
						{
							key: TERRAFORMS_SEED_CLASS_ATTRIBUTE_KEY,
							value: TERRAFORMS_SEED_CLASS_ATTRIBUTE_VALUES.XSeed,
							marketplaceBiddingSupported: false
						}
					],
					selectedTraitRanges: [],
					traitJoinMode: 'and' as const,
					tokenStatus: null,
					makerAddress: null
				},
				tokenCount: 1,
				state: {
					kind: BIDDING_AUTOMATION_FILTER_SELECTION_STATE.Clean
				}
			},
			target: {
				type: BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.UnsupportedTraitJob,
				traits: [
					{
						key: TERRAFORMS_SEED_CLASS_ATTRIBUTE_KEY,
						value: TERRAFORMS_SEED_CLASS_ATTRIBUTE_VALUES.XSeed,
						marketplaceBiddingSupported: false
					}
				],
				traitJoinMode: 'and' as const
			},
			pricing: {
				mode: BIDDING_AUTOMATION_PRICING_MODE.Manual,
				floorEth: '',
				ceilingEth: '',
				deltaEth: ''
			}
		};

		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: null,
				job: null,
				draft,
				trustOpenSeaSignedZoneTraitOffers: true,
				onClose: () => {}
			}
		});

		expect(body).toContain('selected trait target is not available for marketplace bidding');
		expect(body).not.toContain('id="bidding-automation-pricing-select"');
		expect(body).not.toContain(`data-testid="${TEST_IDS.BiddingPanelCreate}"`);
	});

	it('renders unsupported exact token targets without form controls or actions', () => {
		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: {
					...testToken(),
					tokenId: 'unminted-tile-921',
					marketplaceBiddingSupported: false
				},
				job: null,
				draft: null,
				onClose: () => {}
			}
		});

		expect(body).toContain('selected token target is not available for marketplace bidding');
		expect(body).not.toContain('id="bidding-automation-pricing-select"');
		expect(body).not.toContain(`data-testid="${TEST_IDS.BiddingPanelCreate}"`);
	});

	it('renders multi-token drafts as batch apply actions', () => {
		const draft = buildBiddingAutomationDraftFromSelection({
			type: BIDDING_AUTOMATION_SELECTION_SOURCE_TYPE.ExplicitTokens,
			tokenIds: ['101', '102']
		});

		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: null,
				job: null,
				draft,
				biddingSettings: {
					tierSelectionMode: TRADING_BIDDING_TIER_SELECTION_MODE.Buttons,
					defaultDeltaEth: '0.004',
					updatedAt: null
				},
				onClose: () => {}
			}
		});

		expect(body).toContain('2 tokens');
		expect(body).toContain(`data-testid="${TEST_IDS.BiddingPanelCreate}"`);
		expect(body).toContain('>apply<');
		expect(body).not.toContain('>create<');
		expect(body).not.toContain('>pause<');
		expect(body).not.toContain('>archive<');
		expect(body).toContain('value="0.004"');
	});

	it('prefers an existing trait job config over selected-bid draft pricing', () => {
		const existingTraitJob: ApiBiddingJob = {
			jobId: 'job-trait-1',
			status: TRADING_JOB_STATUS.Enabled,
			revision: 2,
			createdAt: '2026-01-01T00:00:00Z',
			updatedAt: '2026-01-01T12:00:00Z',
			archivedAt: null,
			target: {
				type: TRADING_JOB_TARGET_KIND.Collection,
				quantity: 1,
				targetTraits: [{ type: 'Biome', value: '42' }]
			},
			config: {
				floorEth: '0.2',
				ceilingEth: '0.4',
				deltaEth: '0.01',
				pricingSource: null
			},
			runtime: null
		};
		const draft = buildBiddingAutomationDraftFromBid(
			{
				orderId: '0xtrait-bid',
				source: 'orders',
				materialization: {
					kind: TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND.MarketBid,
					jobId: null,
					status: null,
					phase: null
				},
				scope: {
					kind: TRADING_BIDDING_BID_SCOPE_KIND.Trait,
					label: 'Biome=42',
					tokenId: null,
					traits: [{ type: 'Biome', value: '42' }]
				},
				maker: {
					address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
					label: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
					isOwn: false
				},
				price: exactPrice('300000000000000000', '0.3'),
				bidLimits: null,
				quantity: '1',
				currencyAddress: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
				currencySymbol: 'WETH',
				protocolAddress: null,
				validUntil: 1_900_000_000,
				placedAt: '2026-01-02T00:00:00Z',
				snapshotRefreshedAtMs: null,
				seenAt: '2026-01-02T00:00:00Z',
				ownStatus: null
			},
			existingTraitJob
		);

		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: null,
				job: null,
				draft,
				trustOpenSeaSignedZoneTraitOffers: true,
				onClose: () => {}
			}
		});

		expect(body).toContain('value="0.2"');
		expect(body).toContain('value="0.4"');
		expect(body).toContain('value="0.01"');
		expect(body).not.toContain('value="0.301"');
		expect(body).toContain('disabled="">modify<');
	});

	it('does not apply the page token job to a selected trait bid draft', () => {
		const draft = buildBiddingAutomationDraftFromBid({
			orderId: '0xtrait-bid',
			source: 'orders',
			materialization: {
				kind: TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND.MarketBid,
				jobId: null,
				status: null,
				phase: null
			},
			scope: {
				kind: TRADING_BIDDING_BID_SCOPE_KIND.Trait,
				label: 'Biome=42',
				tokenId: null,
				traits: [{ type: 'Biome', value: '42' }]
			},
			maker: {
				address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
				label: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
				isOwn: false
			},
			price: exactPrice('300000000000000000', '0.3'),
			bidLimits: null,
			quantity: '1',
			currencyAddress: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
			currencySymbol: 'WETH',
			protocolAddress: null,
			validUntil: 1_900_000_000,
			placedAt: '2026-01-02T00:00:00Z',
			snapshotRefreshedAtMs: null,
			seenAt: '2026-01-02T00:00:00Z',
			ownStatus: null
		});

		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: testToken(),
				job: testTokenJob(TRADING_JOB_STATUS.Enabled),
				draft,
				trustOpenSeaSignedZoneTraitOffers: true,
				onClose: () => {}
			}
		});

		expect(body).toContain('Biome=42');
		expect(body).toContain('value="0.301"');
		expect(body).not.toContain('value="0.1"');
		expect(body).not.toContain('value="0.2"');
		expect(body).toContain('>create<');
	});

	it('renders paused token jobs with activate and archive actions', () => {
		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: testToken(),
				job: testTokenJob(TRADING_JOB_STATUS.Paused),
				onClose: () => {},
				onJobChange: () => {}
			}
		});

		expect(body).toContain('>modify<');
		expect(body).toContain('>paused</span>');
		expect(body).toContain('>activate<');
		expect(body).toContain('>archive<');
		expect(body).not.toContain('>pause<');
		expect(body).toContain('disabled="">modify<');
		expect(body).not.toContain('disabled="">activate<');
		expect(body).not.toContain('disabled="">archive<');
	});

	it('renders selected collection bid drafts as explicit collection jobs', () => {
		const draft = buildBiddingAutomationDraftFromBid({
			orderId: '0xcollection-bid',
			source: 'orders',
			materialization: {
				kind: 'market_bid',
				jobId: null,
				status: null,
				phase: null
			},
			scope: {
				kind: 'collection',
				label: 'collection',
				tokenId: null,
				traits: []
			},
			maker: {
				address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
				label: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
				isOwn: false
			},
			price: exactPrice('300000000000000000', '0.3'),
			bidLimits: null,
			quantity: '2',
			currencyAddress: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
			currencySymbol: 'WETH',
			protocolAddress: null,
			validUntil: 1_900_000_000,
			placedAt: '2026-01-02T00:00:00Z',
			snapshotRefreshedAtMs: null,
			seenAt: '2026-01-02T00:00:00Z',
			ownStatus: null
		});

		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: {
					id: 1,
					type: 'evm',
					publicChainId: 1,
					slug: 'ethereum',
					name: 'Ethereum'
				},
				collection: {
					chainId: 1,
					collectionId: 1,
					slug: 'milady',
					address: '0x1111111111111111111111111111111111111111',
					standard: 'erc721',
					status: 'live',
					deploymentBlock: 1,
					bootstrapAnchorBlock: null,
					createdAt: '2026-01-01T00:00:00Z',
					updatedAt: '2026-01-01T00:00:00Z'
				},
				token: null,
				job: null,
				draft,
				onClose: () => {}
			}
		});

		expect(body).toContain('collection');
		expect(body).toContain('value="0.301"');
		expect(body).toContain('value="0.001"');
		expect(body).toContain('>create<');
		expect(body).not.toContain('not available');
	});

	it('renders tier-backed pricing as resolved floor and ceiling preview', () => {
		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: {
					id: 1,
					type: 'evm',
					publicChainId: 1,
					slug: 'ethereum',
					name: 'Ethereum'
				},
				collection: {
					chainId: 1,
					collectionId: 1,
					slug: 'milady',
					address: '0x1111111111111111111111111111111111111111',
					standard: 'erc721',
					status: 'live',
					deploymentBlock: 1,
					bootstrapAnchorBlock: null,
					createdAt: '2026-01-01T00:00:00Z',
					updatedAt: '2026-01-01T00:00:00Z'
				},
				token: {
					tokenId: '1',
					marketplaceBiddingSupported: true,
					name: 'Milady #1',
					image: 'https://example.com/1.png',
					animationUrl: null,
					listingPrice: null,
					listingCurrency: null,
					currentHolder: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
					attributes: [],
					hasMetadata: true,
					metadataUpdatedAt: '2026-01-01T00:00:00Z'
				},
				job: {
					jobId: 'job-token-1',
					status: 'enabled',
					revision: 2,
					createdAt: '2026-01-01T00:00:00Z',
					updatedAt: '2026-01-01T12:00:00Z',
					archivedAt: null,
					target: {
						type: 'token',
						tokenId: '1'
					},
					config: {
						floorEth: '0.1',
						ceilingEth: '0.2',
						deltaEth: '0.01',
						pricingSource: {
							kind: TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.PriceTier,
							tierId: 'tier-base',
							tierName: 'base',
							resolvedAt: '2026-01-01T00:00:00Z',
							resolvedFloorWei: '100000000000000000',
							resolvedCeilingWei: '200000000000000000',
							deltaWei: '10000000000000000'
						}
					},
					runtime: null
				},
				priceTiers: [
					{
						tierId: 'tier-base',
						name: 'base',
						status: 'enabled',
						sortOrder: 0,
						parentTierId: null,
						floorConfig: {
							kind: 'fixed',
							valueEth: '0.12'
						},
						ceilingConfig: {
							kind: 'floor_delta',
							deltaKind: 'absolute',
							deltaEth: '0.03'
						},
						deltaEth: '0.01',
						resolvedFloorEth: '0.12',
						resolvedCeilingEth: '0.15',
						resolvedAt: '2026-01-02T00:00:00Z',
						lastError: null,
						revision: 2,
						createdAt: '2026-01-01T00:00:00Z',
						updatedAt: '2026-01-02T00:00:00Z',
						archivedAt: null
					}
				],
				onClose: () => {}
			}
		});

		expect(body).toContain('bidding-automation-pricing-select');
		expect(body).toContain('>manual<');
		expect(body).toContain('>base<');
		expect(body).toContain('value="0.12"');
		expect(body).toContain('value="0.15"');
		expect(body).toContain('value="0.01"');
	});

	it('renders uniform policy deferral and condensed error notices in the bidding panel feedback region', () => {
		const job = testTokenJob(TRADING_JOB_STATUS.Enabled);
		if (job.runtime) {
			job.runtime.lastError =
				'Server Error: OpenSea orderbook rejected placement after validation checks failed. ' +
				'Extended diagnostic payload that should stay separated from the primary lead line so the panel remains readable.';
			job.runtime.policyDeferral = {
				reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
				until: new Date(Date.now() + 45 * 60 * 1000).toISOString(),
				blockedPriceEth: '0.15'
			};
		}

		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: testToken(),
				job,
				onClose: () => {},
				onJobChange: () => {}
			}
		});

		expect(body).toContain('token-bidding-notices');
		expect(body).toContain('data-notice-id="runtime-error"');
		expect(body).toContain('OpenSea orderbook rejected placement after validation checks failed.');
		expect(body).toContain('token-bidding-notice-detail');
		expect(body).toContain('data-notice-id="policy-deferral-repost-cooldown"');
		expect(body).toContain('repost cooldown');
		expect(body).toContain('0.15 WETH');
		expect(body).toContain('Bid >= 0.152 WETH (or &lt;= 0.148 WETH) to place immediately.');
		// Notices must sit between the form inputs and the action buttons footer.
		const deltaInputIndex = body.indexOf('id="bidding-automation-delta"');
		const noticesIndex = body.indexOf('class="token-bidding-notices"');
		const footerIndex = body.indexOf('token-bidding-form-footer');
		expect(deltaInputIndex).toBeGreaterThan(-1);
		expect(noticesIndex).toBeGreaterThan(deltaInputIndex);
		expect(footerIndex).toBeGreaterThan(noticesIndex);
	});

	it('shows a non-blocking onchain cancel notice while an active offer is under 5 minutes old', () => {
		const job = testTokenJob(TRADING_JOB_STATUS.Enabled);
		if (job.runtime) {
			job.runtime.activeOrderPlacedAt = new Date(Date.now() - 60_000).toISOString();
		}

		const { body } = render(BiddingAutomationPanel, {
			props: {
				open: true,
				chain: testChain(),
				collection: testCollection(),
				token: testToken(),
				job,
				onClose: () => {},
				onJobChange: () => {}
			}
		});

		expect(body).toContain('data-notice-id="onchain-cancel-window"');
		expect(body).toContain('onchain cancel');
		expect(body).toContain('Free offchain cancel opens at');
		expect(body).toContain('modifying the job waits for free offchain cancel');
		// Pause and archive controls remain non-blocking and enabled.
		expect(body).not.toMatch(
			new RegExp(`data-testid="${TEST_IDS.BiddingPanelPause}"[^>]*disabled`)
		);
		expect(body).not.toMatch(
			new RegExp(`data-testid="${TEST_IDS.BiddingPanelArchive}"[^>]*disabled`)
		);
	});
});

function testChain() {
	return {
		id: 1,
		type: 'evm' as const,
		publicChainId: 1,
		slug: 'ethereum',
		name: 'Ethereum'
	};
}

function testCollection() {
	return {
		chainId: 1,
		collectionId: 1,
		slug: 'milady',
		address: '0x1111111111111111111111111111111111111111',
		standard: 'erc721' as const,
		status: 'live' as const,
		deploymentBlock: 1,
		bootstrapAnchorBlock: null,
		createdAt: '2026-01-01T00:00:00Z',
		updatedAt: '2026-01-01T00:00:00Z'
	};
}

function testToken() {
	return {
		tokenId: '1',
		marketplaceBiddingSupported: true,
		name: 'Milady #1',
		image: 'https://example.com/1.png',
		animationUrl: null,
		listingPrice: null,
		listingCurrency: null,
		currentHolder: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
		attributes: [],
		hasMetadata: true,
		metadataUpdatedAt: '2026-01-01T00:00:00Z'
	};
}

function testTraitDraft(existingJob: ApiBiddingJob | null = null): BiddingAutomationDraft {
	return {
		source: {
			type: BIDDING_AUTOMATION_SELECTION_SOURCE_TYPE.FilteredTokens,
			targetIntent: BIDDING_AUTOMATION_FILTER_TARGET_INTENT.TraitJob,
			filter: {
				source: BIDDING_AUTOMATION_TOKEN_FILTER_SOURCE.TokenBrowser,
				selectedTraits: [{ key: 'Biome', value: '42', marketplaceBiddingSupported: true }],
				selectedTraitRanges: [],
				traitJoinMode: COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE.And,
				tokenStatus: null,
				makerAddress: null
			},
			tokenCount: 1,
			state: {
				kind: BIDDING_AUTOMATION_FILTER_SELECTION_STATE.Clean
			}
		},
		target: {
			type: BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.TraitJob,
			traits: [{ key: 'Biome', value: '42' }],
			traitJoinMode: COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE.And
		},
		pricing: {
			mode: BIDDING_AUTOMATION_PRICING_MODE.Manual,
			floorEth: '',
			ceilingEth: '',
			deltaEth: ''
		},
		existingJob
	};
}

function testTraitJob(
	status: typeof TRADING_JOB_STATUS.Enabled | typeof TRADING_JOB_STATUS.Paused
): ApiBiddingJob {
	return {
		jobId: 'job-trait-1',
		status,
		revision: 2,
		createdAt: '2026-01-01T00:00:00Z',
		updatedAt: '2026-01-01T12:00:00Z',
		archivedAt: null,
		target: {
			type: TRADING_JOB_TARGET_KIND.Collection,
			quantity: 1,
			targetTraits: [{ type: 'Biome', value: '42' }]
		},
		config: {
			floorEth: '0.2',
			ceilingEth: '0.4',
			deltaEth: '0.01',
			pricingSource: null
		},
		runtime: null
	};
}

function testTokenJob(
	status:
		| typeof TRADING_JOB_STATUS.Enabled
		| typeof TRADING_JOB_STATUS.Paused
		| typeof TRADING_JOB_STATUS.Archived
): ApiBiddingJob {
	return {
		jobId: 'job-token-1',
		status,
		revision: 2,
		createdAt: '2026-01-01T00:00:00Z',
		updatedAt: '2026-01-01T12:00:00Z',
		archivedAt: status === TRADING_JOB_STATUS.Archived ? '2026-01-01T12:30:00Z' : null,
		target: {
			type: 'token' as const,
			tokenId: '1'
		},
		config: {
			floorEth: '0.1',
			ceilingEth: '0.2',
			deltaEth: '0.01',
			pricingSource: null
		},
		runtime: {
			currentPriceEth: '0.15',
			activeOrderId: '0xabc123',
			activeProtocolAddress: '0xdef456',
			activeOrderPlacedAt: '2026-01-01T12:00:00Z',
			activeOrderVerifiedAt: '2026-01-01T12:00:02Z',
			activeExpirationTimeMs: 1760000000000,
			bidPosition: null,
			bidConstraints: [],
			competitorPriceEth: null,
			lastRunAt: '2026-01-01T13:00:00Z',
			lastError: null,
			updatedAt: '2026-01-01T13:00:30Z'
		}
	};
}
