import {
	BIDDING_E2E_SCENARIO,
	BIDDING_E2E_SCENARIO_QUERY_PARAM,
	buildBiddingE2eCollectionDetailData,
	buildBiddingE2eTokenDetailData
} from '../src/lib/e2e/bidding-automation-fixtures';
import { expect, test, type Page } from 'playwright/test';
import { DEFAULT_BIDDING_BID_BOOK_LIVE_REFRESH_CONFIG } from '@artgod/shared/config/bidding';
import { PRICE_HISTORY_QUERY } from '@artgod/shared/http/collection-routes';
import type { ApiBiddingMarketBidBookRow } from '../src/lib/api-types';
import { emptyBiddingBidBook } from '../src/lib/bidding-empty-state';
import { BIDDING_SELECTION_ACTION_LABEL } from '../src/lib/bidding-selection-actions';
import { TEST_IDS } from '../src/lib/test-ids';
import { BID_BOOK_FILTER_LABEL } from '../src/lib/bid-book-view-models';
import {
	COLLECTION_BIDDING_BID_BOOK_OWN_STATE_FILTER,
	COLLECTION_BIDDING_BID_BOOK_OWNERSHIP_FILTER,
	COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS,
	COLLECTION_BIDDING_BID_SCOPE_FILTER,
	TRADING_BIDDING_BID_BOOK_PRICE_KIND
} from '@artgod/shared/types';
import { LOCAL_STORAGE_KEYS } from '../src/lib/local-storage-keys';
import {
	attachDiagnosticsForTestFailure,
	captureDiagnosticsForTest,
	type PageDiagnosticsRegistry
} from './attached-app';
import { installBiddingAutomationApiMock } from './helpers/bidding-automation-api';
import { TOKEN_GRID_FEEDBACK } from '../src/lib/components/token-grid-feedback';

const COLLECTION_PATH = '/e2e-harness/collection';
const BIDDING_PATH = `${COLLECTION_PATH}/bidding`;
const diagnosticsByTest: PageDiagnosticsRegistry = new Map();

test.beforeEach(async ({ page }, testInfo) => {
	captureDiagnosticsForTest(diagnosticsByTest, page, testInfo);
	await installBiddingAutomationApiMock(page);
});

test.afterEach(async ({}, testInfo) => {
	await attachDiagnosticsForTestFailure(diagnosticsByTest, testInfo);
});

test.describe('bidding automation public read-only guardrails', () => {
	test('hides private pricing filters when tier-attributed jobs exist', async ({ page }) => {
		for (const scope of [
			COLLECTION_BIDDING_BID_SCOPE_FILTER.Token,
			COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits
		]) {
			await openHarnessPage(
				page,
				`${BIDDING_PATH}?${COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.BidScope}=${scope}&${BIDDING_E2E_SCENARIO_QUERY_PARAM}=${BIDDING_E2E_SCENARIO.PriceTierFilters}`
			);
			await expect(page.locator('.bid-book-meta')).toBeVisible();
			await expect(page.getByRole('group', { name: BID_BOOK_FILTER_LABEL.PriceTier })).toHaveCount(
				0
			);
			await expect(page.getByRole('group', { name: BID_BOOK_FILTER_LABEL.OwnState })).toHaveCount(
				0
			);
			expect(
				new URL(page.url()).searchParams.has(COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.PriceTier)
			).toBe(false);
		}
	});

	test('opens an unfiltered direct Offers URL without private defaults', async ({ page }) => {
		await openHarnessPage(
			page,
			`${BIDDING_PATH}?${COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.BidScope}=${COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits}`
		);
		await expect(page.locator('.bid-book-meta')).toBeVisible();
		const query = new URL(page.url()).searchParams;
		expect(query.has(COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.Ownership)).toBe(false);
		expect(query.has(COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.OwnState)).toBe(false);
		await expect(page.getByRole('group', { name: BID_BOOK_FILTER_LABEL.OwnState })).toHaveCount(0);
		await expect(page.getByRole('button', { name: BID_BOOK_FILTER_LABEL.OwnBids })).toHaveCount(0);
	});

	test('opens fresh Offers navigation without private filters', async ({ page }, testInfo) => {
		await openHarnessPage(page, COLLECTION_PATH);
		await page.getByRole('link', { name: 'offers', exact: true }).click();
		await expect(page.locator('.bid-book-meta')).toBeVisible();
		const query = new URL(page.url()).searchParams;
		expect(query.has(COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.Ownership)).toBe(false);
		expect(query.has(COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.OwnState)).toBe(false);
		await expect(page.getByRole('group', { name: BID_BOOK_FILTER_LABEL.OwnState })).toHaveCount(0);
		await expect(page.getByRole('button', { name: BID_BOOK_FILTER_LABEL.OwnBids })).toHaveCount(0);
		await expect(page.getByRole('link', { name: BID_BOOK_FILTER_LABEL.OwnBids })).toHaveCount(0);
		await page.screenshot({
			path: testInfo.outputPath('public-offers-default.png'),
			fullPage: true
		});
	});

	test('preserves remembered trait scope without restoring private filters', async ({ page }) => {
		await page.addInitScript(
			({ storageKey, preference }) => localStorage.setItem(storageKey, JSON.stringify(preference)),
			{
				storageKey: LOCAL_STORAGE_KEYS.collectionBiddingNavigationPreferences,
				preference: {
					bidScope: COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits,
					ownershipFilter: COLLECTION_BIDDING_BID_BOOK_OWNERSHIP_FILTER.Own,
					ownStateFilter: COLLECTION_BIDDING_BID_BOOK_OWN_STATE_FILTER.Active
				}
			}
		);
		await openHarnessPage(page, COLLECTION_PATH);
		await page.getByRole('link', { name: 'offers', exact: true }).click();
		await expect(page.locator('.bid-book-meta')).toContainText('targets');
		const query = new URL(page.url()).searchParams;
		expect(query.get(COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.BidScope)).toBe(
			COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits
		);
		expect(query.has(COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.Ownership)).toBe(false);
		expect(query.has(COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.OwnState)).toBe(false);
		await expect(page.getByRole('group', { name: BID_BOOK_FILTER_LABEL.OwnState })).toHaveCount(0);
		for (const scope of [
			COLLECTION_BIDDING_BID_SCOPE_FILTER.Collection,
			COLLECTION_BIDDING_BID_SCOPE_FILTER.Token,
			COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits
		]) {
			await page.getByRole('link', { name: scope, exact: true }).click();
			await expect(page).toHaveURL(
				new RegExp(`${COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.BidScope}=${scope}`)
			);
			await expect(page.locator('.bid-book-meta')).toBeVisible();
			const scopeQuery = new URL(page.url()).searchParams;
			expect(scopeQuery.has(COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.Ownership)).toBe(false);
			expect(scopeQuery.has(COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.OwnState)).toBe(false);
			await expect(page.getByRole('group', { name: BID_BOOK_FILTER_LABEL.OwnState })).toHaveCount(
				0
			);
		}
	});

	test('renders offers bid books without local bidding write controls', async ({ page }) => {
		await openHarnessPage(page, `${BIDDING_PATH}?bid_scope=token`);

		await expect(page.locator('.bid-book-meta')).toBeVisible();
		await expect(
			page.locator(`[data-testid="${TEST_IDS.TokenCard}"][data-token-id="101"]`)
		).toBeVisible();
		await expect(
			page.getByRole('button', { name: BIDDING_SELECTION_ACTION_LABEL.BidOnAllTokens })
		).toHaveCount(0);
		await expect(
			page.getByRole('button', { name: BIDDING_SELECTION_ACTION_LABEL.Tiers })
		).toHaveCount(0);
		await expect(page.locator(`[data-testid="${TEST_IDS.BiddingPanel}"]`)).toHaveCount(0);
		await expect(page.getByRole('link', { name: BID_BOOK_FILTER_LABEL.OwnBids })).toHaveCount(0);
		await expect(page.getByRole('group', { name: BID_BOOK_FILTER_LABEL.OwnState })).toHaveCount(0);

		await openHarnessPage(page, `${BIDDING_PATH}?bid_scope=traits`);
		await expect(page.locator('.bid-book-meta')).toContainText('targets');
		await expect(
			page.getByRole('button', { name: BIDDING_SELECTION_ACTION_LABEL.Tiers })
		).toHaveCount(0);
		await expect(page.locator(`[data-testid="${TEST_IDS.BidBookTraitBucketBid}"]`)).toHaveCount(0);
		await expect(page.getByRole('group', { name: BID_BOOK_FILTER_LABEL.OwnState })).toHaveCount(0);
	});

	test('renders token detail bid book without local bidding write controls', async ({ page }) => {
		await openHarnessPage(page, `${COLLECTION_PATH}/101`);

		await expect(page.locator('.bid-book-meta')).toBeVisible();
		await expect(
			page.getByRole('button', { name: BIDDING_SELECTION_ACTION_LABEL.BidOnToken })
		).toHaveCount(0);
		await expect(page.getByRole('button', { name: /^place bid on / })).toHaveCount(0);
		await expect(page.locator(`[data-testid="${TEST_IDS.BidBookRowBid}"]`)).toHaveCount(0);
		await expect(page.locator(`[data-testid="${TEST_IDS.BiddingPanel}"]`)).toHaveCount(0);
	});
});

async function openHarnessPage(page: Page, path: string): Promise<void> {
	await page.goto(path, { waitUntil: 'domcontentloaded' });
	await page.waitForFunction(() => document.documentElement.dataset.artgodHydrated === '1');
}

test('public collection entry opens All and preserves read-only browsing in a selected view', async ({
	page
}, info) => {
	const path = '/api/ethereum/e2e-bidding';
	const tokenId = '101';
	const { TRAIT_CATALOG_QUERY } = await import('@artgod/shared/types/trait-catalog');
	const view = {
		id: 'egg',
		label: 'Eggs',
		parent: null,
		pinnedTraits: [{ key: 'type', value: 'egg' }],
		generation: 1,
		activeMapperVersion: 'test',
		availableMapperVersion: 'test',
		ready: 1,
		classified: 1
	};
	const reads: string[] = [];
	const selectedViewRead = Promise.withResolvers<void>();
	const identity = buildBiddingE2eCollectionDetailData(new URLSearchParams()).collection;
	const collection = { ...identity, extensions: [], activityEventFeeds: [] };
	await page.route('**/api/**', (route) =>
		route.fulfill({ status: 404, json: { message: 'Unexpected fixture request' } })
	);
	await page.route('**/collection-views*', (route) => {
		const query = new URL(route.request().url()).searchParams;
		const requestedToken = query.get(PRICE_HISTORY_QUERY.TokenId);
		const requestedView = query.get(TRAIT_CATALOG_QUERY.View);
		if (requestedToken && requestedToken !== tokenId) return route.fulfill({ status: 404 });
		if (requestedView && requestedView !== view.id) return route.fulfill({ status: 400 });
		return route.fulfill({
			json: {
				required: true,
				selectedViewId: requestedToken ? view.id : requestedView,
				collection,
				views: [view]
			}
		});
	});
	await page.route('**/api/runtime/config', (route) => route.fulfill({ json: {} }));
	await page.route(
		(url) => url.pathname === path,
		async (route) => {
			const query = new URL(route.request().url()).searchParams;
			const viewId = query.get(TRAIT_CATALOG_QUERY.View);
			reads.push(viewId ?? '');
			if (viewId) await selectedViewRead.promise;
			const fixture = buildBiddingE2eCollectionDetailData(query);
			return route.fulfill({
				json: {
					...fixture,
					collection,
					tokens: viewId
						? {
								...fixture.tokens,
								items: [],
								totalItems: 0,
								totalPages: 0,
								rangeStart: 0,
								rangeEnd: 0,
								prevCursor: null,
								nextCursor: null
							}
						: fixture.tokens,
					traits: { facets: [], selected: [], selectedRanges: [] }
				}
			});
		}
	);
	const detail = buildBiddingE2eTokenDetailData(tokenId, new URLSearchParams());
	const tokenPath = path + '/' + tokenId;
	await page.route(
		(url) => url.pathname === tokenPath,
		(route) => {
			const query = new URL(route.request().url()).searchParams;
			expect(query.get(TRAIT_CATALOG_QUERY.View)).toBe(view.id);
			expect(query.get(TRAIT_CATALOG_QUERY.Generation)).toBe(String(view.generation));
			return route.fulfill({
				json: {
					chain: detail.chain,
					collection,
					media: detail.media,
					token: {
						...detail.token,
						attributes: view.pinnedTraits.map((pair) => ({
							...pair,
							native: pair,
							tokenCount: 1,
							rarityPercent: 100,
							marketplaceBiddingSupported: true
						}))
					}
				}
			});
		}
	);
	const bidBook = emptyBiddingBidBook();
	let privateJobReads = 0;
	await page.route(
		(url) => url.pathname === tokenPath + '/bidding/job',
		(route) => {
			privateJobReads++;
			return route.fulfill({ status: 404 });
		}
	);
	await page.route(
		(url) => url.pathname === tokenPath + '/bidding/bids',
		(route) => {
			const query = new URL(route.request().url()).searchParams;
			expect(query.get(TRAIT_CATALOG_QUERY.View)).toBe(view.id);
			expect(query.get(TRAIT_CATALOG_QUERY.Generation)).toBe(String(view.generation));
			return route.fulfill({ json: { chain: detail.chain, collection, tokenId, bidBook } });
		}
	);
	await page.clock.install();
	await page.goto(COLLECTION_PATH);
	await expect(page.locator('html')).toHaveAttribute('data-artgod-hydrated', '1');
	await page.evaluate(() => {
		const link = document.createElement('a');
		link.href = '/';
		document.body.append(link);
		link.click();
		link.remove();
	});
	await expect(page.getByLabel('Token kind')).toBeVisible();
	const kinds = page.getByRole('group', { name: 'Token kind' });
	await expect(kinds.locator('[aria-current="true"]')).toHaveText('All');
	await expect.poll(() => reads).toContain('');
	await expect(page.getByRole('link', { name: 'offers', exact: true })).toBeVisible();
	await page.screenshot({ path: info.outputPath('public-all.png') });
	await kinds.getByRole('link', { name: 'Eggs' }).click();
	await expect(page.getByRole('img', { name: TOKEN_GRID_FEEDBACK.loading })).toBeVisible();
	await expect(page.getByTestId(TEST_IDS.TokenCard).first()).toBeHidden();
	await expect(page.getByText('no tokens match current filters')).toBeHidden();
	selectedViewRead.resolve();
	await expect(page.getByText('no tokens match current filters')).toBeVisible();
	await expect(kinds.locator('[aria-current="true"]')).toHaveText('Eggs');
	await expect(page).toHaveURL(
		(url) => url.pathname === '/' && url.searchParams.get(TRAIT_CATALOG_QUERY.View) === view.id
	);
	await expect(page.getByText('type = egg', { exact: true })).toHaveCount(0);
	await page.screenshot({ path: info.outputPath('public-eggs.png') });
	expect(new URL(page.url()).pathname).toBe('/');
	expect(reads.at(-1)).toBe(view.id);
	await expect(page.getByRole('link', { name: 'customization', exact: true })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Rebuild traits' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'bid on traits' })).toHaveCount(0);

	const jump = page.getByRole('textbox', { name: 'Jump to token, owner, or ENS name' });
	await jump.fill(tokenId);
	await jump.press('Enter');
	await expect(page).toHaveURL((url) => url.pathname === '/' + tokenId);
	await expect(page.getByRole('heading', { level: 1 })).toContainText(tokenId);
	await expect(page.locator('.token-detail-media-region')).toBeInViewport();
	await expect(page.getByLabel('Token kind')).toHaveCount(0);
	await expect(page.getByLabel('Collection block')).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'egg', exact: true })).toBeVisible();
	await expect(
		page.getByRole('button', { name: BIDDING_SELECTION_ACTION_LABEL.BidOnToken })
	).toHaveCount(0);
	await expect(page.getByText('no bids', { exact: true })).toBeVisible();
	const marketBid = detail.tokenBiddingBidBook.bids.find(
		(bid): bid is ApiBiddingMarketBidBookRow => !bid.maker.isOwn && bid.scope.tokenId === tokenId
	)!;
	// The token API returns the better seller payout first. The panel ranks the maker's bid.
	bidBook.bids = [
		{
			...marketBid,
			orderId: 'fee-free',
			price: {
				kind: TRADING_BIDDING_BID_BOOK_PRICE_KIND.Exact,
				wei: '184000000000000000',
				eth: '0.184'
			},
			sellerProceedsWei: '184000000000000000'
		},
		{
			...marketBid,
			price: {
				kind: TRADING_BIDDING_BID_BOOK_PRICE_KIND.Exact,
				wei: '185000000000000000',
				eth: '0.185'
			},
			sellerProceedsWei: '183150000000000000'
		}
	];
	bidBook.state.rowCount = bidBook.bids.length;
	await page.clock.fastForward(DEFAULT_BIDDING_BID_BOOK_LIVE_REFRESH_CONFIG.normalPollMs);
	await expect(page.locator('.bid-book-price-amount')).toHaveText(['0.185']);
	await page.getByRole('button', { name: 'expand 1', exact: true }).click();
	await expect(page.locator('.bid-book-price-amount')).toHaveText(['0.185', '0.184']);
	await expect(page.locator('a .bid-book-price-amount')).toHaveCount(0);
	expect(privateJobReads).toBe(0);
	await page.getByRole('heading', { level: 1 }).scrollIntoViewIfNeeded();
	await page.screenshot({
		path: info.outputPath('public-token-detail.png'),
		scale: 'css',
		fullPage: true
	});
	await page.getByRole('link', { name: 'back to collection' }).click();
	await expect(page).toHaveURL(
		(url) => url.pathname === '/' && url.searchParams.get(TRAIT_CATALOG_QUERY.View) === view.id
	);
	await expect(kinds.locator('[aria-current="true"]')).toHaveText('Eggs');
});
