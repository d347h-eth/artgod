import { COLLECTION_MEDIA_MODE_OPTIONS } from '@artgod/shared/extensions';
import { getOpenSeaBidDeltaStepWei } from '@artgod/shared/trading/open-sea-offer-price';
import { parseEther } from 'viem';
import { buildCollectionViewsPath } from '@artgod/shared/http/collection-routes';
import {
	buildBiddingPriceTiersPath,
	buildTokenBiddingBidBookPath,
	buildTokenBiddingJobPath
} from '@artgod/shared/http/trading-routes';
import { TRADING_BOT_LIFECYCLE_STATUS, TRADING_JOB_STATUS } from '@artgod/shared/types';
import { TOKEN_BROWSER_STATUS } from '@artgod/shared/types/browse';
import { defaultBiddingCollectionSettings } from '../../src/lib/bidding-collection-settings';
import { emptyBiddingBidBook } from '../../src/lib/bidding-empty-state';
import { OPERATOR_GUIDE_BID as prices } from '../../src/lib/e2e/admin-bots-fixtures';
import { buildBiddingE2eCollectionDetailData } from '../../src/lib/e2e/bidding-automation-fixtures';
import { TEST_IDS } from '../../src/lib/test-ids';
import { installBiddingAutomationApiMock } from '../helpers/bidding-automation-api';
import { test, expect, capture, milady } from './guide';

test('select one Milady and create its first bidding job', async ({ page }) => {
	// Fit one full row above the floating bidding panel.
	await page.setViewportSize({ width: 1110, height: 1280 });
	const query = new URLSearchParams({ token_status: TOKEN_BROWSER_STATUS.All });
	const { chain, collection: base, media, tokens } = buildBiddingE2eCollectionDetailData(query);
	const collection = { ...base, slug: milady.slug, address: milady.address, extensions: [] };
	const path = `/${chain.slug}/${collection.slug}`;
	const tokenId = String(milady.target);
	const items = milady.ids.map((id) => ({
		...tokens.items[0],
		tokenId: String(id),
		name: `Milady ${id}`,
		image: milady.image(id),
		traitSummary: null,
		attributes: [],
		listingPrice: null,
		listingCurrency: null
	}));
	const api = await installBiddingAutomationApiMock(page);
	const views = buildCollectionViewsPath(chain.slug, collection.slug);
	const tiers = buildBiddingPriceTiersPath(chain.slug, collection.slug);
	const bids = buildTokenBiddingBidBookPath(chain.slug, collection.slug, tokenId);
	await page.route('**/api/runtime/config', (route) =>
		route.fulfill({ json: { bidding: { trustOpenSeaSignedZoneTraitOffers: false } } })
	);
	await page.route(
		(url) => url.pathname === views,
		(route) =>
			route.fulfill({ json: { collection, required: false, selectedViewId: null, views: [] } })
	);
	await page.route(
		(url) => url.pathname === tiers,
		(route) =>
			route.fulfill({
				json: { chain, collection, tiers: [], settings: defaultBiddingCollectionSettings() }
			})
	);
	await page.route(
		(url) => url.pathname === bids,
		(route) =>
			route.fulfill({
				json: {
					chain,
					collection,
					tokenId,
					bidBook: {
						...emptyBiddingBidBook(),
						biddingBotStatus: TRADING_BOT_LIFECYCLE_STATUS.Active
					}
				}
			})
	);
	await page.route(
		(url) => url.pathname === '/api' + path,
		(route) =>
			route.fulfill({
				json: {
					chain,
					collection,
					media: {
						...media,
						availableModes: [COLLECTION_MEDIA_MODE_OPTIONS.Snapshot],
						preference: null
					},
					traits: { facets: [], selected: [], selectedRanges: [] },
					tokens: {
						...tokens,
						items,
						limit: items.length,
						rangeEnd: items.length,
						totalItems: milady.count,
						marketplaceBiddingSupportedTotalItems: milady.count,
						totalPages: Math.ceil(milady.count / items.length)
					}
				}
			})
	);

	await page.goto(`${path}?${query}`);
	const grid = page.locator('.token-grid-wrap');
	const cards = grid.getByTestId(TEST_IDS.TokenCard);
	await expect(cards).toHaveCount(items.length);
	const images = cards.locator('img');
	await expect(images).toHaveCount(items.length);
	await images.evaluateAll((nodes) =>
		Promise.all(nodes.map((node) => (node as HTMLImageElement).decode()))
	);
	await page.keyboard.press('F1');
	const help = page.getByRole('dialog');
	const shortcuts = help.getByLabel('keyboard shortcuts', { exact: true });
	await expect(shortcuts.getByRole('heading', { name: 'Bidding' })).toBeVisible();
	await capture(shortcuts, 'keyboard-shortcuts');
	await page.keyboard.press('Escape');
	await expect(help).toBeHidden();
	const target = cards.filter({ has: page.getByAltText(`token ${tokenId}`, { exact: true }) });
	await target.click({ modifiers: ['Control'] });
	await expect(target).toHaveAttribute('data-selected', 'true');
	await expect(grid.getByTestId(TEST_IDS.TokenCardBiddingToggle)).toHaveCount(1);
	const panel = page.getByTestId(TEST_IDS.BiddingPanel);
	await expect(panel.getByText(`#${tokenId}`, { exact: true })).toBeVisible();
	await page.mouse.move(0, 0);
	await capture(grid, 'select-token');

	// Show one price step for this range. The bot applies item outbid rules at placement.
	expect(parseEther(prices.deltaEth)).toBe(
		getOpenSeaBidDeltaStepWei(parseEther(prices.floorEth), parseEther(prices.ceilingEth))
	);
	await panel.locator('#bidding-automation-floor').fill(prices.floorEth);
	await panel.locator('#bidding-automation-ceiling').fill(prices.ceilingEth);
	await panel.locator('#bidding-automation-delta').fill(prices.deltaEth);
	await panel.locator('#bidding-automation-delta').blur();
	const create = panel.getByTestId(TEST_IDS.BiddingPanelCreate);
	await expect(create).toBeEnabled();
	await capture(panel, 'create-bid');

	await create.click();
	await expect(create).toHaveClass(/token-bidding-action-armed/);
	await create.click();
	expect(await api.nextMutation()).toMatchObject({
		method: 'PUT',
		path: buildTokenBiddingJobPath(chain.slug, collection.slug, tokenId),
		body: { status: TRADING_JOB_STATUS.Enabled, priceTierId: null, ...prices }
	});
	await expect(panel.getByTestId(TEST_IDS.BiddingPanelModify)).toBeVisible();
	const pause = panel.getByTestId(TEST_IDS.BiddingPanelPause);
	await expect(pause).toBeEnabled();
	await expect(panel.getByText('queued', { exact: true })).toBeVisible();
	await page.mouse.move(0, 0);
	await capture(panel, 'pause-bid');
	await pause.click();
	await expect(pause).toHaveClass(/token-bidding-action-armed/);
	await pause.click();
	expect(await api.nextMutation()).toMatchObject({
		path: buildTokenBiddingJobPath(chain.slug, collection.slug, tokenId),
		body: { status: TRADING_JOB_STATUS.Paused }
	});
	await expect(panel.getByTestId(TEST_IDS.BiddingPanelActivate)).toBeEnabled();
});
