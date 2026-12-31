import { expect, test, type Page } from 'playwright/test';
import { fileURLToPath } from 'node:url';
import { API_CSRF_ROUTE_PATH } from '@artgod/shared/http/api-security';
import { buildCollectionViewsPath } from '@artgod/shared/http/collection-routes';
import { buildTokenImageCachePublicPath } from '@artgod/shared/media/token-image-cache-paths';
import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
import { TRADING_JOB_STATUS } from '@artgod/shared/types';
import { fixtureBrowserSession, SESSION_HARNESS } from '../src/lib/e2e/browser-session-fixtures';
import {
	BIDDING_AUTOMATION_E2E_COLLECTION_BASE_PATH,
	BIDDING_E2E_CHAIN,
	BIDDING_E2E_COLLECTION,
	BIDDING_E2E_HOLDER_ADDRESS,
	buildBiddingE2eCollectionDetailData,
	buildBiddingE2eTokenDetailData,
	resolveBiddingE2eTokenMedia
} from '../src/lib/e2e/bidding-automation-fixtures';
import { LOCAL_STORAGE_KEYS } from '../src/lib/local-storage-keys';
import { TEST_IDS } from '../src/lib/test-ids';
import { installBiddingAutomationApiMock } from './helpers/bidding-automation-api';
import { installBrowserSessionMock } from './helpers/browser-session';
import { BLOCKSPACE_E2E, buildBlockspaceE2EState } from './blockspace-fixtures';

const { routes, headers, operationOutcomes, operationRecovery } = RUNTIME_SECURITY;

test.beforeEach(async ({ page }) => {
	// Keep unmapped calls away from the development proxy and any local application.
	await page.route('**/api/**', (route) => route.abort());
	await installBrowserSessionMock(page);
});

test('shows cached artwork until the next opaque document finishes loading', async ({
	page
}, info) => {
	const api = `/api/${BIDDING_E2E_CHAIN.slug}/${BIDDING_E2E_COLLECTION.slug}`;
	const cache = buildTokenImageCachePublicPath('1/1/101/fixture.bin');
	const nextArtwork = 'https://artwork.invalid/next.html';
	const pending = Promise.withResolvers<void>();
	const permit = Promise.withResolvers<void>();
	const image = fileURLToPath(new URL('../static/favicon.png', import.meta.url));
	let failCache = true;
	let cacheRequests = 0;
	await page.route(`**${cache}`, (route) => {
		cacheRequests++;
		// The installed gateway refuses opaque-frame requests for private media.
		if (route.request().frame() !== page.mainFrame()) return route.fulfill({ status: 403 });
		if (failCache) return route.fulfill({ status: 404 });
		return route.fulfill({ contentType: 'application/octet-stream', path: image });
	});
	await page.route(nextArtwork, async (route) => {
		pending.resolve();
		await permit.promise;
		return route.fulfill({ contentType: 'text/html', body: '<strong>Next artwork</strong>' });
	});
	await page.route(`**${api}/*/preview?*`, (route) => {
		const url = new URL(route.request().url());
		const tokenId = url.pathname.split('/').at(-2);
		return route.fulfill({
			json: {
				media: resolveBiddingE2eTokenMedia(url.searchParams),
				token: {
					tokenId,
					image: tokenId === '101' ? cache : null,
					animationUrl: tokenId === '101' ? null : nextArtwork,
					attributes: [],
					traitSummary: null
				}
			}
		});
	});
	await page.goto(BIDDING_AUTOMATION_E2E_COLLECTION_BASE_PATH);
	await page.getByRole('button', { name: 'preview token 101', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Token Preview' });
	await expect(dialog.getByText('Unable to load preview')).toBeVisible();
	failCache = false;
	await dialog.getByRole('button', { name: 'retry' }).click();
	const first = dialog.getByTitle('token 101', { exact: true });
	await expect(first).toBeVisible();
	await expect(first.contentFrame().getByRole('img')).toHaveJSProperty('naturalWidth', 32);
	expect(cacheRequests).toBe(2); // One failure, one retry, no duplicate aspect-ratio probe.
	await page.keyboard.press('ArrowRight');
	try {
		await pending.promise;
		await expect(first).toBeVisible();
		await expect(dialog.getByTitle('token 102', { exact: true })).toBeHidden();
		await page.screenshot({ path: info.outputPath('previous-artwork.png') });
	} finally {
		permit.resolve();
	}
	const next = dialog.getByTitle('token 102', { exact: true });
	await expect(next).toBeVisible();
	await expect(next.contentFrame().frameLocator('iframe').getByText('Next artwork')).toBeVisible();
	await expect(first).toHaveCount(0);
});

test('retries collection discovery when the session expired after the document loaded', async ({
	page
}) => {
	const data = buildBiddingE2eCollectionDetailData(new URLSearchParams());
	const path = '/' + data.chain.slug + '/' + data.collection.slug;
	const views = buildCollectionViewsPath(data.chain.slug, data.collection.slug);
	let active = false;
	const checked = Promise.withResolvers<void>();
	await installBiddingAutomationApiMock(page);
	await page.route(`**${routes.session}`, async (route) => {
		await checked.promise;
		await route.fulfill({ json: fixtureBrowserSession(active) });
	});
	await page.route(
		(url) => url.pathname === views,
		(route) =>
			active
				? route.fulfill({
						json: { required: true, collection: data.collection, selectedViewId: null, views: [] }
					})
				: route.fulfill({ status: 401, json: {} })
	);
	await page.route('**/api/runtime/config', (route) =>
		route.fulfill({ json: { bidding: { trustOpenSeaSignedZoneTraitOffers: true } } })
	);
	await page.route(
		(url) => url.pathname === '/api' + path,
		(route) =>
			active
				? route.fulfill({
						json: { ...data, traits: { facets: data.facets, selected: [], selectedRanges: [] } }
					})
				: route.fulfill({ status: 401, json: {} })
	);
	await page.goto(path);
	const connecting = page.getByRole('heading', { name: 'Connect to ArtGod' });
	const kinds = page.getByRole('group', { name: 'Token kind' });
	await expect(connecting).toBeVisible();
	try {
		// The route loader already observed a 401 before this boundary mounted.
		await expect(page.getByText('Checking connection…')).toBeVisible();
	} finally {
		checked.resolve();
	}
	await expect(page.getByRole('button', { name: 'check connection', exact: true })).toBeEnabled();
	await expect(kinds).toHaveCount(0);
	active = true;
	await page.getByRole('button', { name: 'check connection', exact: true }).click();
	await expect(kinds).toBeVisible();
	await expect(connecting).toHaveCount(0);
	await expect(page).toHaveURL((url) => url.pathname === path);
});

const tokenId = '101';
const tokenJobPath = `**/${tokenId}/bidding/job`;

test('catalog-only browsers can open a collection, holder and token without bidding requests after load', async ({
	page
}, info) => {
	await installBiddingAutomationApiMock(page);
	await installBrowserSessionMock(page, [RUNTIME_SECURITY.scopes.catalogRead]);
	const grid = buildBiddingE2eCollectionDetailData(new URLSearchParams());
	const detail = buildBiddingE2eTokenDetailData(tokenId, new URLSearchParams());
	const path = '/' + grid.chain.slug + '/' + grid.collection.slug;
	await page.route('**/api/runtime/config', (route) =>
		route.fulfill({
			json: { bidding: { bidBookLiveRefresh: { normalPollMs: 100, competitivePollMs: 100 } } }
		})
	);
	await page.route(
		(url) => url.pathname === '/api' + path,
		(route) =>
			route.fulfill({
				json: { ...grid, traits: { facets: grid.facets, selected: [], selectedRanges: [] } }
			})
	);
	await page.route(
		(url) => url.pathname === '/api' + path + '/' + tokenId,
		(route) => route.fulfill({ json: detail })
	);
	const denied: string[] = [];
	await page.route('**/api/**/bidding/**', (route) => {
		const request = route.request();
		expect(request.method()).toBe('GET');
		denied.push(new URL(request.url()).pathname);
		return route.fulfill({ status: 403, json: {} });
	});
	await page.clock.install();
	for (const [label, href] of [
		['collection', path],
		['holder', path + '/holders/' + BIDDING_E2E_HOLDER_ADDRESS],
		['token', path + '/' + tokenId + '?returnPath=%2F%2Felsewhere.invalid']
	]) {
		await page.goto(href);
		if (label === 'token') {
			await expect(page.getByRole('link', { name: 'back to collection' })).toHaveAttribute(
				'href',
				new RegExp('^' + path + '(?:\\?|$)')
			);
			await expect(page.getByText('bid-book feed', { exact: true })).toHaveCount(0);
		} else {
			await expect(page.getByTestId(TEST_IDS.TokenCard).first()).toBeVisible();
			await expect(page.getByRole('link', { name: 'offers', exact: true })).toHaveCount(0);
		}
		await expect(page.getByTestId(TEST_IDS.TokenCardBiddingToggle)).toHaveCount(0);
		await expect(page.getByRole('button', { name: /^(bid on|tiers$)/i })).toHaveCount(0);
		await expect(page.getByTestId(TEST_IDS.BiddingPanel)).toHaveCount(0);
		const initialReads = denied.length;
		await page.clock.fastForward(1_000);
		await page.screenshot({ path: info.outputPath(`catalog-${label}.png`), fullPage: true });
		expect(denied.length).toBe(initialReads);
	}
});

test('rechecks bidding controls when a browser reconnects to an open token', async ({
	page
}, info) => {
	const { catalogRead, biddingRead, biddingConfigure } = RUNTIME_SECURITY.scopes;
	const grant: string[] = [catalogRead, biddingRead, biddingConfigure];
	let active = true;
	for (const path of [routes.session, routes.activity]) {
		await page.route(`**${path}`, (route) => {
			const status = fixtureBrowserSession(active);
			if (status.session) status.session.scopes = grant;
			return route.fulfill({ json: status });
		});
	}
	await page.clock.install();
	const { panel } = await openBiddingJob(page);
	const floor = panel.locator('#bidding-automation-floor');
	await floor.fill('0.17');
	const connection = page.getByRole('heading', { name: 'Connect to ArtGod' });
	async function reconnect() {
		active = false;
		await page.clock.fastForward(5_000);
		await expect(connection).toBeVisible();
		active = true;
		await page.getByRole('button', { name: 'check connection', exact: true }).click();
		await expect(connection).toBeHidden();
	}
	await reconnect();
	await expect(floor).toBeVisible();
	await expect(floor).toHaveValue('0.17');
	grant.pop();
	await reconnect();
	await expect(page.getByText('bid-book feed', { exact: true })).toBeVisible();
	await expect(panel).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'bid on token' })).toHaveCount(0);
	await page.screenshot({ path: info.outputPath('bidding-read.png'), fullPage: true });
	grant.pop();
	await reconnect();
	await expect(page.getByText('bid-book feed', { exact: true })).toHaveCount(0);
	await expect(panel).toHaveCount(0);
});

async function openBiddingJob(page: Page) {
	const data = buildBiddingE2eTokenDetailData(tokenId, new URLSearchParams());
	const job = data.tokenBiddingJob!;
	const result = {
		chain: data.chain,
		collection: data.collection,
		tokenId,
		job: { ...job, revision: job.revision + 1 }
	};
	let committed = false;
	await installBiddingAutomationApiMock(page);
	// A successful save refreshes the panel from its parent and the token route.
	// Only the simulated database commit changes subsequent reads.
	await page.route(tokenJobPath, (route) =>
		committed && route.request().method() === 'GET'
			? route.fulfill({ json: result })
			: route.fallback()
	);
	await page.route(`**${API_CSRF_ROUTE_PATH}`, async (route) => {
		expect(route.request().headers()[headers.operationRecovery]).toBe(operationRecovery.lookup);
		await route.fulfill({
			headers: { [headers.operationRecovery]: operationRecovery.lookup },
			json: { token: 'fixture-csrf' }
		});
	});
	await page.goto(`/e2e-harness/collection/${tokenId}`);
	await page.getByRole('button', { name: 'bid on token' }).click();
	const panel = page.getByTestId(TEST_IDS.BiddingPanel);
	await expect(panel).toContainText(job.jobId);
	return {
		panel,
		commit: () => {
			committed = true;
		},
		result
	};
}

function pendingIds(page: Page) {
	return page.evaluate((key) => {
		const entries: { id: string }[] = JSON.parse(sessionStorage.getItem(key) ?? '[]');
		return entries.map((entry) => entry.id);
	}, LOCAL_STORAGE_KEYS.pendingBrowserOperations);
}

for (const loseResponse of [false, true]) {
	test(`rejects a draft, then confirms an edit ${loseResponse ? 'after losing its response' : 'on the first reply'}`, async ({
		page
	}, info) => {
		const { panel, result, commit } = await openBiddingJob(page);
		const floor = panel.locator('#bidding-automation-floor');
		const modify = panel.getByTestId(TEST_IDS.BiddingPanelModify);
		const rejection = 'This price is unavailable. Choose another floor.';
		const requests: { id: string; recovery: string | undefined; body: string | null }[] = [];
		let release!: () => void;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		await page.route(tokenJobPath, async (route) => {
			const request = route.request();
			if (request.method() !== 'PUT') return route.fallback();
			const id = request.headers()[headers.operationId];
			const recovery = request.headers()[headers.operationRecovery];
			requests.push({ id, recovery, body: request.postData() });
			if (requests.length === 1) {
				return route.fulfill({
					status: 422,
					headers: { [headers.operationOutcome]: operationOutcomes.rejected },
					json: { message: rejection }
				});
			}
			if (!recovery) {
				await held;
				result.job.config = { ...result.job.config, floorEth: request.postDataJSON().floorEth };
				commit();
				if (loseResponse) return route.abort('connectionreset');
			}
			return route.fulfill({
				headers: { [headers.operationOutcome]: operationOutcomes.committed },
				json: result
			});
		});
		await floor.fill('0.704');
		await modify.dblclick();
		await expect(panel.getByRole('alert')).toHaveText(rejection);
		expect(await pendingIds(page)).toEqual([]);
		await page.screenshot({ path: info.outputPath('job-rejected.png'), fullPage: true });
		await floor.fill('0.705');
		await modify.dblclick();
		try {
			await expect(modify).toBeDisabled();
			await expect(panel.getByTestId(TEST_IDS.BiddingPanelPause)).toBeDisabled();
			await expect(panel.getByTestId(TEST_IDS.BiddingPanelArchive)).toBeDisabled();
			await expect.poll(() => requests.length).toBe(2);
			await page.screenshot({ path: info.outputPath('job-saving.png'), fullPage: true });
		} finally {
			release();
		}
		await expect(panel.getByTestId(TEST_IDS.BiddingPanelPause)).toBeEnabled();
		await expect(floor).toHaveValue('0.705');
		await expect(modify).toBeDisabled();
		expect(requests).toHaveLength(loseResponse ? 3 : 2);
		expect(requests[1].id).toBeTruthy();
		expect(requests[1].id).not.toBe(requests[0].id);
		expect(requests[1].recovery).toBeUndefined();
		if (loseResponse)
			expect(requests[2]).toEqual({ ...requests[1], recovery: operationRecovery.lookup });
		expect(await pendingIds(page)).toEqual([]);
		await expect(panel.getByText('modified', { exact: true })).toBeVisible();
		await page.screenshot({
			path: info.outputPath(loseResponse ? 'job-recovered.png' : 'job-modified.png'),
			fullPage: true
		});
	});
}

test('preserves an unconfirmed pause for a safe manual retry', async ({ page }, info) => {
	const { panel, result, commit } = await openBiddingJob(page);
	const pause = panel.getByTestId(TEST_IDS.BiddingPanelPause);
	const ids: string[] = [];
	await page.route(tokenJobPath, async (route) => {
		const request = route.request();
		if (request.method() !== 'PUT') return route.fallback();
		expect(request.postDataJSON().status).toBe(TRADING_JOB_STATUS.Paused);
		ids.push(request.headers()[headers.operationId]);
		if (ids.length === 1) return route.abort('connectionreset');
		if (ids.length === 2) {
			expect(request.headers()[headers.operationRecovery]).toBe(operationRecovery.lookup);
			return route.fulfill({
				status: 409,
				headers: { [headers.operationOutcome]: operationOutcomes.unknown },
				json: {}
			});
		}
		result.job.status = TRADING_JOB_STATUS.Paused;
		commit();
		return route.fulfill({
			headers: { [headers.operationOutcome]: operationOutcomes.committed },
			json: result
		});
	});
	await pause.dblclick();
	await expect(panel.getByRole('alert')).toContainText('Check its status before retrying');
	await expect(pause).toBeEnabled();
	expect(ids).toEqual([ids[0], ids[0]]);
	expect(await pendingIds(page)).toEqual([ids[0]]);
	await page.screenshot({ path: info.outputPath('job-unconfirmed.png'), fullPage: true });
	await pause.dblclick();
	await expect(panel.getByTestId(TEST_IDS.BiddingPanelActivate)).toBeEnabled();
	await expect(panel.getByText('paused', { exact: true }).last()).toBeVisible();
	expect(ids).toEqual([ids[0], ids[0], ids[0]]);
	expect(await pendingIds(page)).toEqual([]);
	await page.screenshot({ path: info.outputPath('job-paused.png'), fullPage: true });
});

async function openAdmin(page: Page, scenario: string) {
	const query = new URLSearchParams({
		[SESSION_HARNESS.surfaceParameter]: SESSION_HARNESS.adminSurface,
		[SESSION_HARNESS.trustProfileParameter]: scenario
	});
	await page.goto(`${SESSION_HARNESS.path}?${query}`);
	return {
		browser: page.getByRole('button', { name: 'browser', exact: true }),
		enter: page.getByRole('button', { name: 'enter the userland', exact: true }),
		warning: page.getByRole('button', { name: 'Warning details' }),
		trust: page.getByRole('region', { name: 'Browser trust' }),
		launches: page.getByLabel('Userland launches')
	};
}

test('first launch can install trust before starting and copy the workspace address', async ({ page }, info) => {
	await page.setViewportSize({ width: 768, height: 1024 });
	const { browser, enter, warning, trust } = await openAdmin(page, SESSION_HARNESS.firstLaunch);
	const launch = page.getByLabel('Admin launch sequence');
	await expect(launch.locator('button')).toHaveText([
		'browser', 'start infra with defaults', /enter the userland\s*↗/, 'config', 'stop infra', 'shutdown'
	]);
	await expect(page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button'))
		.toHaveText(['runtime', 'wallets', 'bots']);
	await expect(enter).toBeDisabled();
	for (const width of [480, 650, 768]) {
		await page.setViewportSize({ width, height: 1024 });
		expect(await launch.locator('button').evaluateAll((buttons) =>
			buttons.every((button) => button.scrollWidth <= button.clientWidth + 1)
		)).toBe(true);
		await page.screenshot({ path: info.outputPath(`setup-defaults-${width}.png`) });
	}
	await warning.focus();
	await expect(warning.getByRole('tooltip')).toContainText('Install browser trust');
	await page.screenshot({ path: info.outputPath('setup-first-launch.png') });
	await browser.click();
	await expect(trust.getByText(/Close the browser/)).toBeVisible();
	const copy = trust.getByRole('button', { name: 'copy address' });
	await page.evaluate(() => {
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: { writeText: async (value: string) => { document.body.dataset.copied = value; } }
		});
	});
	await copy.click();
	await expect(page.locator('body')).toHaveAttribute('data-copied', SESSION_HARNESS.origin);
	await expect(trust.getByText('Address copied.')).toBeVisible();
	await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { value: undefined }); });
	await copy.click();
	await expect(trust.getByText('Select and copy the address manually.')).toBeVisible();
	await page.screenshot({ path: info.outputPath('setup-copy-fallback.png') });
	await trust.getByRole('button', { name: 'install for Test browser profile' }).click();
	await expect(trust.getByText(/Browser trust installed\. Start infra/)).toBeVisible();
	await expect(warning).toHaveCount(0);
	await expect(enter).toBeDisabled();
	await page.screenshot({ path: info.outputPath('setup-installed-stopped.png') });
	await launch.getByRole('button', { name: 'start infra with defaults' }).click();
	await page.waitForFunction(() => window.runtimeRecoveryFixture.calls.includes('start'));
	await page.evaluate(() => window.runtimeRecoveryFixture.running());
	await enter.click();
	await expect(page.getByLabel('Userland launches')).toHaveText('1');
});

test('installing during startup keeps confirmation and shows the connection form when ready', async ({ page }, info) => {
	const { browser, trust } = await openAdmin(page, SESSION_HARNESS.firstLaunch);
	await page.getByRole('button', { name: 'start infra with defaults' }).click();
	await page.waitForFunction(() => window.runtimeRecoveryFixture.calls.includes('start'));
	await browser.click();
	await trust.getByRole('button', { name: 'install for Test browser profile' }).click();
	const confirmation = trust.getByText(/Browser trust installed/);
	await expect(confirmation).toBeVisible();
	await expect(confirmation).not.toContainText(/reopen|start infra/i);
	await page.screenshot({ path: info.outputPath('installed-while-starting.png') });
	await page.evaluate(() => window.runtimeRecoveryFixture.running());
	await expect(page.getByLabel('connection code', { exact: true })).toBeEnabled();
	await expect(confirmation).toContainText('Reopen the browser');
	await page.screenshot({ path: info.outputPath('installed-after-start.png') });
});

test('Enter guides an untrusted profile to Browser, then follows install and removal', async ({ page }, info) => {
	await page.goto(`${SESSION_HARNESS.path}?${SESSION_HARNESS.surfaceParameter}=${SESSION_HARNESS.adminSurface}`);
	const enter = page.getByRole('button', { name: 'enter the userland', exact: true });
	const trust = page.getByRole('region', { name: 'Browser trust' });
	const launches = page.getByLabel('Userland launches');
	await enter.click();
	await expect(launches).toHaveText('0');
	await expect(trust.getByText(/Install browser trust before opening Userland/)).toBeVisible();
	await page.screenshot({ path: info.outputPath('setup-before-entry.png') });
	await trust.getByRole('button', { name: 'install for Test browser profile' }).click();
	await expect(trust.getByText(/Browser trust installed\. Reopen/)).toBeVisible();
	await expect(launches).toHaveText('0');
	await enter.click();
	await expect(launches).toHaveText('1');
	await trust.getByRole('button', { name: 'remove Test browser profile' }).click();
	await page.getByRole('button', { name: 'runtime', exact: true }).click();
	await enter.click();
	await expect(trust).toBeVisible();
	await expect(launches).toHaveText('1');
});

test('Enter rechecks external removal and installation on the open Browser panel', async ({ page }) => {
	const { browser, enter, launches } = await openAdmin(page, SESSION_HARNESS.externalRemoval);
	await browser.click();
	await expect(page.getByText('installed', { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'remove trust externally' }).click();
	await enter.click();
	await expect(page.getByRole('button', { name: 'install for Test browser profile' })).toBeVisible();
	await expect(launches).toHaveText('0');
	await page.getByRole('button', { name: 'install trust externally' }).click();
	await enter.click();
	await expect(launches).toHaveText('1');
});

test('Enter waits for the initial trust check without redirecting a trusted user', async ({ page }, info) => {
	const { enter, launches, trust } = await openAdmin(page, SESSION_HARNESS.heldStartup);
	await enter.click();
	await expect(page.getByRole('button', { name: /checking trust/i })).toBeDisabled();
	await expect(launches).toHaveText('0');
	await expect(page.getByLabel('Status calls')).toHaveText('1');
	await page.screenshot({ path: info.outputPath('entry-check.png') });
	await page.getByRole('button', { name: 'finish trust check' }).click();
	await expect(launches).toHaveText('1');
	await expect(trust).toHaveCount(0);
});

test('a late entry check cannot restore removed trust or open Userland', async ({ page }) => {
	const { browser, enter, launches, trust } = await openAdmin(page, SESSION_HARNESS.heldRemoval);
	await browser.click();
	const remove = trust.getByRole('button', { name: 'remove Test browser profile' });
	await expect(remove).toBeEnabled();
	await enter.click();
	await expect(page.getByRole('button', { name: /checking trust/i })).toBeDisabled();
	await remove.click();
	await page.getByRole('button', { name: 'finish trust removal' }).click();
	const install = trust.getByRole('button', { name: 'install for Test browser profile' });
	await expect(install).toBeEnabled();
	await page.getByRole('button', { name: 'finish trust check' }).click();
	await expect(enter).toBeEnabled();
	await expect(install).toBeEnabled();
	await expect(launches).toHaveText('0');
});

test('Enter stays disabled throughout a native trust removal, including after switching tabs', async ({ page }) => {
	const { browser, enter, trust } = await openAdmin(page, SESSION_HARNESS.heldRemoval);
	await browser.click();
	await trust.getByRole('button', { name: 'remove Test browser profile' }).click();
	await expect(enter).toBeDisabled();
	await page.getByRole('button', { name: 'runtime', exact: true }).click();
	await expect(enter).toBeDisabled();
	await page.getByRole('button', { name: 'finish trust removal' }).click();
	await expect(enter).toBeEnabled();
});

test('native inspection failure with empty profiles is distinct from missing trust', async ({ page }, info) => {
	const { warning, enter, launches } = await openAdmin(page, SESSION_HARNESS.managerFailure);
	await warning.focus();
	await expect(warning.getByRole('tooltip')).toBeVisible();
	await expect(warning.getByRole('tooltip')).not.toContainText('Install browser trust');
	await warning.press('Escape');
	await enter.click();
	await expect(page.getByRole('alert')).toHaveText(SESSION_HARNESS.managerError);
	await expect(launches).toHaveText('0');
	await page.screenshot({ path: info.outputPath('manager-failure.png') });
});

test('profiles needing repair or conflict resolution do not prompt installation', async ({ page }, info) => {
	const { browser, trust } = await openAdmin(page, SESSION_HARNESS.unavailable);
	await browser.click();
	await expect(trust.getByRole('button', { name: 'install for Test browser profile' })).toBeDisabled();
	await expect(trust.getByRole('button', { name: /replace trust for/ })).toBeEnabled();
	await expect(trust.getByText(/Close the browser, then install/)).toHaveCount(0);
	await page.screenshot({ path: info.outputPath('unavailable-stores.png') });
});

test('a failed trust check warns and leaves entry available for recovery', async ({ page }) => {
	const query = new URLSearchParams({
		[SESSION_HARNESS.surfaceParameter]: SESSION_HARNESS.adminSurface,
		[SESSION_HARNESS.trustProfileParameter]: SESSION_HARNESS.inspectionFailure
	});
	await page.goto(`${SESSION_HARNESS.path}?${query}`);
	const warning = page.getByRole('button', { name: 'Warning details' });
	await warning.focus();
	await expect(warning.getByRole('tooltip')).toContainText('could not be checked');
	const enter = page.getByRole('button', { name: 'enter the userland', exact: true });
	await enter.click();
	await expect(page.getByRole('alert')).toContainText('Browser settings could not be loaded');
	await enter.click();
	await expect(page.getByLabel('Userland launches')).toHaveText('0');
	await expect(page.getByRole('button', { name: 'install for Test browser profile' })).toBeVisible();
	await expect(page.getByRole('alert')).toHaveCount(0);
});

test('allows removal of an untrusted Keychain certificate before replacing the identity', async ({
	page
}, info) => {
	const query = new URLSearchParams({
		[SESSION_HARNESS.surfaceParameter]: SESSION_HARNESS.adminSurface,
		[SESSION_HARNESS.trustProfileParameter]: SESSION_HARNESS.partialKeychain
	});
	await page.goto(`${SESSION_HARNESS.path}?${query}`);
	await page.getByRole('button', { name: 'browser', exact: true }).click();
	const trust = page.getByRole('region', { name: 'Browser trust' });
	const remove = trust.getByRole('button', { name: 'remove Test browser profile' });
	const replace = trust.getByRole('button', { name: 'replace certificate identity' });
	await expect(remove).toBeEnabled();
	await expect(replace).toHaveCount(0);
	await expect(trust.getByText('installed', { exact: true })).toHaveCount(0);
	await expect(
		trust.getByRole('button', { name: 'install for Test browser profile' })
	).toBeEnabled();
	await page.screenshot({ path: info.outputPath('partial-keychain.png') });
	await remove.click();
	await expect(remove).toHaveCount(0);
	await expect(replace).toBeVisible();
	await page.screenshot({ path: info.outputPath('keychain-removed.png') });
});

async function openTrustConflict(page: Page, scenario = '') {
	const { browser, trust } = await openAdmin(page, scenario);
	await browser.click();
	const name = SESSION_HARNESS.conflictLabel;
	const replace = trust.getByRole('button', { name: `replace trust for ${name}` });
	const details = trust.getByRole('button', { name: `trust details for ${name}` });
	await expect(details).toBeEnabled();
	return { trust, replace, details, name };
}

test('replaces only the reviewed browser trust after inline confirmation', async ({
	page
}, info) => {
	const { trust, replace, details, name } = await openTrustConflict(
		page,
		SESSION_HARNESS.holdInstall
	);
	const invocation = page.getByLabel('Harness invocation');
	const old = trust.getByText(SESSION_HARNESS.previousFingerprint, { exact: true });
	await expect(old).toHaveCount(0);
	await expect(trust.getByRole('button', { name: `install for ${name}` })).toHaveCount(0);
	await expect(
		trust.getByRole('button', { name: 'install for Test browser profile' })
	).toBeEnabled();
	await expect(trust.getByRole('button', { name: 'remove Chromium (Flatpak)' })).toBeEnabled();
	await expect(trust.getByText(/Close the browser, then install/)).toHaveCount(0);
	for (const width of [768, 480]) {
		await page.setViewportSize({ width, height: 1024 });
		await replace.scrollIntoViewIfNeeded();
		// Each action row should read as part of the profile above it.
		const profiles = await trust.getByText('browser profile', { exact: true }).evaluateAll((labels) =>
			labels.map((label) => label.closest('.admin-setting-row')!.getBoundingClientRect())
		);
		const actions = await replace.evaluate((button) => button.closest('.runtime-controls')!.getBoundingClientRect());
		expect(profiles[2].top - actions.bottom).toBeGreaterThan(actions.top - profiles[1].bottom);
		await page.screenshot({ path: info.outputPath(`trust-profiles-${width}.png`) });
		await replace.click();
		await expect(old).toBeVisible();
		const confirm = trust.getByRole('button', { name: 'replace trust', exact: true });
		await confirm.scrollIntoViewIfNeeded();
		await expect(trust.getByText('current CA expires')).toBeVisible();
		await expect(trust.getByText('previous CA expires')).toBeVisible();
		await expect
			.poll(() => trust.evaluate((panel) => panel.scrollWidth - panel.clientWidth))
			.toBeLessThanOrEqual(1);
		await page.screenshot({ path: info.outputPath(`replace-confirm-${width}.png`) });
		await trust.getByRole('button', { name: 'cancel' }).click();
		await expect(invocation).toBeEmpty();
		await expect(details).toBeVisible();
	}
	await replace.click();
	await trust.getByRole('button', { name: 'replace trust', exact: true }).click();
	await expect(invocation).toHaveText(
		JSON.stringify({
			target: SESSION_HARNESS.conflictTarget,
			expectedFingerprint: SESSION_HARNESS.currentFingerprint,
			previousFingerprint: SESSION_HARNESS.previousFingerprint,
			installCurrent: true
		})
	);
	await expect(trust.getByRole('button', { name: /replacing/ })).toBeDisabled();
	await expect(trust.getByRole('button', { name: 'cancel' })).toBeDisabled();
	await page.screenshot({ path: info.outputPath('trust-progress.png') });
	await page.getByRole('button', { name: 'finish test install' }).click();
	await expect(trust.getByRole('button', { name: `repair ${name}` })).toBeEnabled();
	await expect(trust.getByRole('button', { name: `remove ${name}` })).toBeEnabled();
	await expect(
		trust.getByRole('button', { name: 'install for Test browser profile' })
	).toBeEnabled();
	await expect(trust.getByRole('button', { name: 'remove Chromium (Flatpak)' })).toBeEnabled();
	await expect(page.getByRole('button', { name: 'stop infra' })).toBeEnabled();
	await expect(page.getByLabel('Userland launches')).toHaveText('0');
	await expect(page.getByText(/Browser trust replaced/)).toBeVisible();
	await page.screenshot({ path: info.outputPath('trust-replaced.png') });
});

test('keeps a native trust operation pending when infra stops', async ({ page }, info) => {
	const { trust, replace, name } = await openTrustConflict(page, SESSION_HARNESS.holdInstall);
	await replace.click();
	await trust.getByRole('button', { name: 'replace trust', exact: true }).click();
	const replacing = trust.getByRole('button', { name: /replacing/ });
	await expect(replacing).toBeDisabled();
	await page.evaluate(() => window.runtimeRecoveryFixture.stopped());
	await expect(page.getByText('Start infra to connect a browser.')).toBeVisible();
	await expect(replacing).toBeDisabled();
	await expect(page.getByRole('button', { name: 'refresh', exact: true })).toBeDisabled();
	await page.screenshot({ path: info.outputPath('trust-stopped-pending.png'), fullPage: true });
	await page.getByRole('button', { name: 'finish test install' }).click();
	await expect(trust.getByRole('button', { name: `repair ${name}` })).toBeEnabled();
	await expect(trust.getByText(/Browser trust replaced/)).toBeVisible();
	await page.screenshot({ path: info.outputPath('trust-stopped-done.png'), fullPage: true });
});

test('a running transition waits for trust replacement and refreshes the epoch once', async ({ page }) => {
	const { trust, replace } = await openTrustConflict(page, SESSION_HARNESS.holdInstall);
	await replace.click();
	await trust.getByRole('button', { name: 'replace trust', exact: true }).click();
	await page.evaluate(() => window.runtimeRecoveryFixture.stopped());
	await expect(page.getByText('Start infra to connect a browser.')).toBeVisible();
	await page.evaluate(() => window.runtimeRecoveryFixture.running());
	await expect(page.getByRole('button', { name: /replacing/ })).toBeDisabled();
	await expect(page.getByLabel('Status calls')).toHaveText('2');
	await page.getByRole('button', { name: 'finish test install' }).click();
	await expect(page.getByLabel('connection code', { exact: true })).toBeEnabled();
	await expect(trust.getByText(/Browser trust replaced\. Reopen/)).toBeVisible();
	await expect(page.getByLabel('Status calls')).toHaveText('3');
});

test('removing only the previous trust preserves current enrollment without reopening instructions', async ({ page }) => {
	const { trust, details, name } = await openTrustConflict(page, SESSION_HARNESS.currentAndPrevious);
	await details.click();
	await trust.getByRole('button', { name: /remove previous trust for/ }).click();
	await trust.getByRole('button', { name: 'remove previous trust', exact: true }).click();
	await expect(trust.getByRole('button', { name: `repair ${name}` })).toBeEnabled();
	await expect(trust.getByText('Previous trust removed.', { exact: true })).toBeVisible();
});

test('details allow removing the previous trust without installing the current CA', async ({
	page
}, info) => {
	const { trust, details, name } = await openTrustConflict(page);
	await details.click();
	await expect(details).toHaveAttribute('aria-expanded', 'true');
	await expect(trust.getByText(SESSION_HARNESS.previousFingerprint, { exact: true })).toBeVisible();
	await expect(trust.getByText(SESSION_HARNESS.currentFingerprint, { exact: true })).toHaveCount(2);
	const remove = trust.getByRole('button', { name: /remove previous trust for/ });
	await remove.scrollIntoViewIfNeeded();
	await page.screenshot({ path: info.outputPath('trust-details.png') });
	await remove.click();
	await expect(page.getByLabel('Harness invocation')).toBeEmpty();
	await expect(trust.getByText(/without installing/)).toBeVisible();
	const confirm = trust.getByRole('button', { name: 'remove previous trust', exact: true });
	await confirm.scrollIntoViewIfNeeded();
	await page.screenshot({ path: info.outputPath('remove-confirm.png') });
	await confirm.click();
	await expect(trust.getByRole('button', { name: `install for ${name}` })).toBeEnabled();
	await expect(page.getByLabel('Harness invocation')).toHaveText(
		JSON.stringify({
			target: SESSION_HARNESS.conflictTarget,
			expectedFingerprint: SESSION_HARNESS.currentFingerprint,
			previousFingerprint: SESSION_HARNESS.previousFingerprint,
			installCurrent: false
		})
	);
});

test('multiple old certificates require a separate decision for each one', async ({
	page
}, info) => {
	const { trust, details, replace } = await openTrustConflict(
		page,
		SESSION_HARNESS.multipleIssuers
	);
	await expect(replace).toHaveCount(0);
	await details.click();
	const choices = trust.getByRole('button', { name: /remove previous trust for/ });
	await expect(choices).toHaveCount(2);
	await choices.last().scrollIntoViewIfNeeded();
	await page.screenshot({ path: info.outputPath('trust-multiple.png') });
	await choices.last().click();
	await trust.getByRole('button', { name: 'remove previous trust', exact: true }).click();
	await expect(replace).toBeEnabled();
	await details.click();
	await expect(trust.getByText(SESSION_HARNESS.previousFingerprint, { exact: true })).toBeVisible();
	await expect(choices).toHaveCount(1);
});

test('an interrupted replacement refreshes trust and offers install for the same store', async ({
	page
}, info) => {
	const { trust, replace, name } = await openTrustConflict(
		page,
		SESSION_HARNESS.interruptedInstall
	);
	await replace.click();
	await trust.getByRole('button', { name: 'replace trust', exact: true }).click();
	await expect(trust.getByRole('alert')).toContainText('select install');
	await expect(replace).toHaveCount(0);
	await expect(page.getByLabel('Status calls')).toHaveText('3');
	const retry = trust.getByRole('button', { name: `install for ${name}` });
	await retry.scrollIntoViewIfNeeded();
	await page.screenshot({ path: info.outputPath('trust-retry.png') });
	await retry.click();
	await expect(trust.getByRole('button', { name: `repair ${name}` })).toBeEnabled();
});

test('reviews exact trust identity, permissions and admission duration', async ({ page }, info) => {
	await page.goto(
		`${SESSION_HARNESS.path}?${SESSION_HARNESS.surfaceParameter}=${SESSION_HARNESS.adminSurface}`
	);
	await page.getByRole('button', { name: 'browser', exact: true }).click();
	await expect(page.getByText(SESSION_HARNESS.origin, { exact: true })).toBeVisible();
	await expect(page.getByText('ab'.repeat(32), { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'install for Test browser profile' }).click();
	await expect(page.getByLabel('Harness invocation')).toHaveText(
		JSON.stringify({
			target: 'browser-fixture',
			expectedFingerprint: 'ab'.repeat(32)
		})
	);
	await expect(page.getByRole('button', { name: 'repair Test browser profile' })).toBeVisible();
	await page.getByLabel('connection code', { exact: true }).fill(SESSION_HARNESS.challenge);
	await page
		.getByLabel(RUNTIME_SECURITY.scopeLabels[RUNTIME_SECURITY.scopes.catalogConfigure], {
			exact: true
		})
		.uncheck();
	await page
		.getByLabel(RUNTIME_SECURITY.scopeLabels[RUNTIME_SECURITY.scopes.biddingConfigure], {
			exact: true
		})
		.uncheck();
	await expect(
		page.getByLabel(RUNTIME_SECURITY.scopeLabels[RUNTIME_SECURITY.scopes.chatSend], { exact: true })
	).toHaveCount(0);
	await expect(page.getByText('Expires after 365 days. Idle timeout disabled.')).toBeVisible();
	await page.screenshot({ path: info.outputPath('native-review.png'), fullPage: true });
	await page.getByRole('button', { name: 'connect browser', exact: true }).click();
	await expect(page.getByLabel('Harness invocation')).toHaveText(
		JSON.stringify({
			challenge: SESSION_HARNESS.challenge,
			scopes: [
				RUNTIME_SECURITY.scopes.catalogRead,
				RUNTIME_SECURITY.scopes.biddingRead,
				RUNTIME_SECURITY.scopes.runtimeInspect
			]
		})
	);
	await expect(page.getByText('browser-1', { exact: true })).toBeVisible();
	await expect(page.getByText('idle timeout', { exact: true })).toHaveCount(0);
	await expect(page.getByText('Browser connected.', { exact: true })).toBeVisible();
	await expect(page.getByLabel('Userland launches')).toHaveText('0');
	await expect(page.getByLabel('Status calls')).toHaveText('2');
	await expect(page.getByLabel('connection code', { exact: true })).toHaveValue('');
	await page
		.getByRole('button', { name: 'revoke connection', exact: true })
		.scrollIntoViewIfNeeded();
	await page.screenshot({ path: info.outputPath('native-connected.png'), fullPage: true });
	await page.getByRole('button', { name: 'revoke connection', exact: true }).click();
	await expect(page.getByText('No browsers connected.')).toBeVisible();
	await expect(page.getByLabel('Userland launches')).toHaveText('0');
	await page.getByRole('button', { name: 'enter the userland', exact: true }).click();
	await expect(page.getByLabel('Userland launches')).toHaveText('1');
	await page.setViewportSize({ width: 480, height: 1050 });
	await page.screenshot({ path: info.outputPath('native-narrow.png'), fullPage: true });
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
		true
	);
});

test('reviews a custom browser lifetime and keeps revocation available during certificate renewal errors', async ({
	page
}, info) => {
	const query = new URLSearchParams({
		[SESSION_HARNESS.surfaceParameter]: SESSION_HARNESS.adminSurface,
		[SESSION_HARNESS.sessionPolicyParameter]: SESSION_HARNESS.customPolicy
	});
	await page.goto(`${SESSION_HARNESS.path}?${query}`);
	await page.getByRole('button', { name: 'browser', exact: true }).click();
	await expect(
		page.getByText('Expires after 1 day, or 1 hour 30 minutes without interaction.')
	).toBeVisible();
	await page.getByLabel('connection code', { exact: true }).fill(SESSION_HARNESS.challenge);
	await page.getByRole('button', { name: 'connect browser', exact: true }).click();
	const card = page.getByRole('article').filter({ hasText: 'browser-1' });
	await expect(card.getByText('idle timeout', { exact: true })).toBeVisible();
	await expect(card).not.toContainText('Invalid Date');
	await card.scrollIntoViewIfNeeded();
	await page.screenshot({ path: info.outputPath('custom-lifetime.png'), fullPage: true });
	const refresh = page.getByRole('button', { name: 'refresh', exact: true });
	const warning = page.getByRole('button', { name: 'Warning details' });
	await expect(warning).toHaveCount(0);
	await refresh.click();
	await expect(page.getByRole('alert')).toHaveText(SESSION_HARNESS.renewalWarning);
	await expect(warning).toBeVisible();
	await page.screenshot({ path: info.outputPath('renewal-warning.png'), fullPage: true });
	await page.getByRole('button', { name: 'enter the userland', exact: true }).click();
	await expect(page.getByLabel('Userland launches')).toHaveText('1');
	await expect(warning).toBeVisible();
	await page.getByRole('button', { name: 'revoke connection', exact: true }).click();
	await expect(page.getByText('No browsers connected.')).toBeVisible();
	await expect(warning).toHaveCount(0);
	await refresh.click();
	await expect(page.getByRole('alert')).toHaveCount(0);
	await expect(warning).toHaveCount(0);
});

test('requires a completed explicit Stop before certificate replacement', async ({
	page
}, info) => {
	await page.goto(
		`${SESSION_HARNESS.path}?${SESSION_HARNESS.surfaceParameter}=${SESSION_HARNESS.adminSurface}`
	);
	const browser = page.getByRole('button', { name: 'browser', exact: true });
	const replace = page.getByRole('button', { name: 'replace certificate identity' });
	await browser.click();
	await expect(replace).toBeDisabled();
	await expect(page.getByText(/Stop infra before replacing/)).toBeVisible();
	await expect(page.getByLabel('Harness invocation')).toBeEmpty();
	await page.screenshot({ path: info.outputPath('replacement-running.png') });
	await page.getByRole('button', { name: 'stop infra', exact: true }).click();
	await expect(page.locator('.desktop-lifecycle-current-action')).toHaveText('Shutting down local runtime processes...');
	await browser.click();
	await expect(replace).toBeDisabled();
	await page.evaluate(() => window.runtimeRecoveryFixture.finishStop());
	await expect(page.getByRole('button', { name: 'start infra', exact: true })).toBeEnabled();
	await expect(replace).toBeEnabled();
	await page.screenshot({ path: info.outputPath('replacement-ready.png') });
	await replace.click();
	await expect(page.getByLabel('Harness invocation')).toHaveText('ab'.repeat(32));
	await expect(page.getByText('ef'.repeat(32), { exact: true })).toBeVisible();
	await expect(page.getByText(/New certificate created/)).toBeVisible();
	expect(
		await page.evaluate(() => window.runtimeRecoveryFixture.calls.filter((call) => call === 'stop'))
	).toHaveLength(1);
	await page.screenshot({ path: info.outputPath('replacement-complete.png') });
	await page.getByRole('button', { name: 'refresh', exact: true }).click();
	await expect(page.getByLabel('Status calls')).toHaveText('4');
	await expect(page.getByText(SESSION_HARNESS.origin, { exact: true })).toBeVisible();
	await expect(
		page.getByRole('button', { name: 'install for Test browser profile' })
	).toBeEnabled();
	await expect(page.getByRole('button', { name: 'connect browser' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'revoke all connections' })).toHaveCount(0);
	await page.screenshot({ path: info.outputPath('native-stopped.png'), fullPage: true });
});

test('warns before granting API access alone and sends only the selected permission', async ({
	page
}, info) => {
	await page.setViewportSize({ width: 480, height: 1050 });
	await page.goto(
		`${SESSION_HARNESS.path}?${SESSION_HARNESS.surfaceParameter}=${SESSION_HARNESS.adminSurface}`
	);
	await page.getByRole('button', { name: 'browser', exact: true }).click();
	await page.getByLabel('connection code', { exact: true }).fill(SESSION_HARNESS.challenge);
	const { scopes, scopeLabels } = RUNTIME_SECURITY;
	for (const key of RUNTIME_SECURITY.installedScopeKeys) {
		const id = scopes[key];
		if (id !== scopes.biddingRead)
			await page.getByLabel(scopeLabels[id], { exact: true }).uncheck();
	}
	await expect(page.getByText(/through the API/)).toContainText(scopeLabels[scopes.catalogRead]);
	const connect = page.getByRole('button', { name: 'connect browser', exact: true });
	await connect.scrollIntoViewIfNeeded();
	await page.screenshot({ path: info.outputPath('native-restricted.png') });
	await connect.click();
	await expect(page.getByLabel('Harness invocation')).toHaveText(
		JSON.stringify({ challenge: SESSION_HARNESS.challenge, scopes: [scopes.biddingRead] })
	);
	await expect(page.getByRole('article')).toContainText(scopeLabels[scopes.biddingRead]);
});

test('keeps browser approval progress and recovery beside the action', async ({ page }, info) => {
	await page.setViewportSize({ width: 480, height: 1024 });
	const query = new URLSearchParams({
		[SESSION_HARNESS.surfaceParameter]: SESSION_HARNESS.adminSurface,
		[SESSION_HARNESS.admissionParameter]: SESSION_HARNESS.heldAdmission
	});
	await page.goto(`${SESSION_HARNESS.path}?${query}`);
	const nav = page.getByRole('navigation', { name: 'Admin sections' });
	await page.getByRole('button', { name: 'browser', exact: true }).click();
	const tabTops = await nav
		.getByRole('button')
		.evaluateAll((tabs) => tabs.map((tab) => tab.getBoundingClientRect().top));
	expect(new Set(tabTops).size).toBe(1);
	const code = page.getByLabel('connection code', { exact: true });
	const connect = page.getByRole('button', { name: 'connect browser', exact: true });
	await code.fill('bad');
	await expect(connect).toBeDisabled();
	await expect(page.getByRole('alert')).toContainText('complete connection code');
	await code.fill(SESSION_HARNESS.challenge);
	await connect.click();
	const pending = page.getByRole('button', { name: /connecting/ });
	await expect(pending).toBeDisabled();
	await expect(page.getByText(/Waiting for the original tab/)).toBeVisible();
	await expect(page.getByRole('button', { name: 'revoke all connections' })).toBeEnabled();
	await expect(pending).toHaveAttribute('aria-busy', 'true');
	await expect(code).toBeDisabled();
	await expect(page.getByRole('button', { name: 'refresh', exact: true })).toBeDisabled();
	expect(await code.evaluate((field) => field.scrollHeight <= field.clientHeight)).toBe(true);
	await pending.scrollIntoViewIfNeeded();
	await page.screenshot({ path: info.outputPath('connecting.png') });
	await page.getByRole('button', { name: 'reject test approval' }).click();
	await expect(page.getByRole('alert')).toContainText('Create a new code');
	await expect(connect).toBeDisabled();
	await expect(code).toHaveValue('');
	await expect(code).toBeEnabled();
	await expect(page.getByLabel('Status calls')).toHaveText('2');
	await connect.scrollIntoViewIfNeeded();
	await page.screenshot({ path: info.outputPath('admission-failed.png') });
});

test('revoking all while waiting clears the code and ignores late completion', async ({ page }) => {
	const query = new URLSearchParams({
		[SESSION_HARNESS.surfaceParameter]: SESSION_HARNESS.adminSurface,
		[SESSION_HARNESS.admissionParameter]: SESSION_HARNESS.heldAdmission
	});
	await page.goto(`${SESSION_HARNESS.path}?${query}`);
	await page.getByRole('button', { name: 'browser', exact: true }).click();
	const code = page.getByLabel('connection code', { exact: true });
	await code.fill(SESSION_HARNESS.challenge);
	await page.getByRole('button', { name: 'connect browser', exact: true }).click();
	await page.getByRole('button', { name: 'revoke all connections' }).click();
	await expect(code).toHaveValue('');
	await page.getByRole('button', { name: 'reject test approval' }).click();
	await expect(page.getByText('All connections and pending approvals revoked.')).toBeVisible();
	await expect(page.getByRole('alert')).toHaveCount(0);
	await expect(page.getByLabel('Userland launches')).toHaveText('0');
});

test('default session sends no activity requests while the user types or clicks', async ({
	page
}) => {
	let activities = 0;
	let checks = 0;
	await page.route(`**${routes.session}`, (route) => {
		checks++;
		return route.fulfill({ json: fixtureBrowserSession(true) });
	});
	await page.route(`**${routes.activity}`, (route) => {
		activities++;
		return route.fulfill({ json: fixtureBrowserSession(true) });
	});
	await page.clock.install();
	await page.goto(SESSION_HARNESS.path);
	const draft = page.getByLabel(SESSION_HARNESS.draftLabel);
	await draft.click();
	await draft.press('a');
	const before = checks;
	await page.clock.fastForward(65_000);
	await expect.poll(() => checks).toBeGreaterThan(before);
	await draft.press('b');
	await page.waitForLoadState('networkidle');
	expect(activities).toBe(0);
	await expect(draft).toHaveValue('ab');
});

test('renews a one-minute idle session on interaction before its deadline', async ({ page }) => {
	const session = fixtureBrowserSession(true, {
		absoluteLifetimeSeconds: 86400,
		idleTimeoutSeconds: 60
	});
	await page.route(`**${routes.session}`, (route) => route.fulfill({ json: session }));
	let activities = 0;
	await page.route(`**${routes.activity}`, (route) => {
		activities++;
		return route.fulfill({ json: session });
	});
	await page.clock.install();
	await page.goto(SESSION_HARNESS.path);
	const draft = page.getByLabel(SESSION_HARNESS.draftLabel);
	await draft.click();
	await expect.poll(() => activities).toBe(1);
	await draft.press('a');
	await page.clock.fastForward(35_000);
	expect(activities).toBe(1);
	await draft.press('b');
	await expect.poll(() => activities).toBe(2);
});

test('pauses blockspace refresh during pairing and resumes it after approval', async ({
	page
}, info) => {
	let active = true;
	const timing = { absoluteLifetimeSeconds: 86400, idleTimeoutSeconds: 1800 };
	let reads = 0;
	await page.route(BLOCKSPACE_E2E.apiPattern, async (route) => {
		reads++;
		if (!active) return route.fulfill({ status: 401, json: {} });
		await route.fulfill({
			json: await buildBlockspaceE2EState(new URL(route.request().url()).searchParams)
		});
	});
	await page.route(`**${routes.activity}`, (route) => route.fulfill({ status: 401, json: {} }));
	await page.route(`**${routes.session}`, (route) =>
		route.fulfill({ json: fixtureBrowserSession(active, timing) })
	);
	await page.route(`**${routes.pairing}`, (route) =>
		route.fulfill({
			json: {
				...fixtureBrowserSession(false),
				challenge: SESSION_HARNESS.challenge,
				expiresAt: new Date(Date.now() + 300_000).toISOString()
			}
		})
	);
	let claims = 0;
	await page.route(`**${routes.redeem}`, (route) => {
		claims++;
		return route.fulfill(active ? { json: fixtureBrowserSession(true, timing) } : { status: 204 });
	});
	await page.clock.install();
	await page.goto(BLOCKSPACE_E2E.path);
	const workspace = page.getByRole('combobox', { name: 'context', exact: true });
	await expect(workspace).toBeVisible();
	active = false;
	await page.keyboard.press('Tab');
	await expect(workspace).toBeHidden();
	await expect(page.getByRole('alert')).toHaveCount(0);
	await page.getByRole('button', { name: 'create connection code' }).click();
	const code = page.getByLabel('connection code', { exact: true });
	await expect(code).toHaveValue(SESSION_HARNESS.challenge);
	const locked = reads;
	await page.clock.fastForward(6_000);
	await expect.poll(() => claims).toBeGreaterThan(0);
	await expect(code).toHaveValue(SESSION_HARNESS.challenge);
	expect(reads).toBe(locked);
	await page.screenshot({ path: info.outputPath('reconnect-while-paused.png') });
	active = true;
	await page.getByRole('button', { name: 'check connection', exact: true }).click();
	await expect(workspace).toBeVisible();
	await expect.poll(() => reads).toBeGreaterThan(locked);
	const resumed = reads;
	await page.clock.fastForward(5_000);
	await expect.poll(() => reads).toBeGreaterThan(resumed);
	await page.screenshot({ path: info.outputPath('reconnect-resumed.png') });
});

test('keeps unsaved forms while a revoked browser reconnects', async ({ page }, info) => {
	let active = true;
	await page.route(`**${routes.session}`, (route) =>
		route.fulfill({ json: fixtureBrowserSession(active) })
	);
	await page.route(`**${routes.pairing}`, (route) =>
		route.fulfill({
			json: {
				challenge: SESSION_HARNESS.challenge,
				origin: SESSION_HARNESS.origin,
				installationId: SESSION_HARNESS.installationId,
				expiresAt: new Date(Date.now() + 300_000).toISOString()
			}
		})
	);
	await page.route(`**${routes.redeem}`, (route) =>
		route.fulfill(active ? { json: fixtureBrowserSession(true) } : { status: 204 })
	);
	await page.clock.install();
	await page.goto(SESSION_HARNESS.path);
	const draft = page.getByLabel(SESSION_HARNESS.draftLabel);
	await draft.fill('Unsubmitted collection job');
	active = false;
	await page.clock.fastForward(5_000);
	await expect(draft).toBeHidden();
	await expect(page.getByRole('heading', { name: 'Connect to ArtGod' })).toBeVisible();
	await page.getByRole('button', { name: 'create connection code' }).click();
	await expect(page.getByLabel('connection code')).toHaveValue(SESSION_HARNESS.challenge);
	await page.setViewportSize({ width: 390, height: 844 });
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
		true
	);
	await page.screenshot({ path: info.outputPath('browser-locked.png'), fullPage: true });
	active = true;
	await page.getByRole('button', { name: 'check connection' }).click();
	await expect(draft).toBeVisible();
	await expect(draft).toHaveValue('Unsubmitted collection job');
});

test('keeps a restricted browser out of the workspace and offers reconnection', async ({
	page
}, info) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const { scopes, scopeLabels } = RUNTIME_SECURITY;
	const restricted = fixtureBrowserSession(true);
	restricted.session!.scopes = [scopes.biddingRead];
	let status = restricted;
	for (const routePath of [routes.session, routes.activity]) {
		await page.route(`**${routePath}`, (route) => route.fulfill({ json: status }));
	}
	await page.route(`**${routes.logout}`, (route) => {
		status = fixtureBrowserSession(false);
		return route.fulfill({ json: status });
	});
	await page.clock.install();
	await page.goto(RUNTIME_SECURITY.browser.connectPath);
	await expect(page.getByText(scopeLabels[scopes.biddingRead], { exact: true })).toBeVisible();
	await expect(page.getByText(/To open the workspace/)).toContainText(
		scopeLabels[scopes.catalogRead]
	);
	await expect(page.getByRole('link', { name: 'open workspace' })).toHaveCount(0);
	await page.screenshot({ path: info.outputPath('browser-restricted.png') });
	await page.getByRole('button', { name: 'disconnect', exact: true }).click();
	await expect(page.getByRole('button', { name: 'create connection code' })).toBeEnabled();
	await page.screenshot({ path: info.outputPath('browser-disconnected.png') });

	// Direct navigation and a changed grant in another tab use the same prerequisite.
	status = restricted;
	await page.goto(SESSION_HARNESS.path);
	const draft = page.getByLabel(SESSION_HARNESS.draftLabel);
	const disconnect = page.getByRole('button', { name: 'disconnect', exact: true });
	await expect(disconnect).toBeVisible();
	await expect(draft).toHaveCount(0);
	status = fixtureBrowserSession(true);
	await page.clock.fastForward(5_000);
	await draft.fill('Preserved draft');
	status = restricted;
	await page.clock.fastForward(5_000);
	await expect(disconnect).toBeVisible();
	await expect(draft).toBeHidden();
	status = fixtureBrowserSession(true);
	await page.clock.fastForward(5_000);
	await expect(draft).toBeVisible();
	await expect(draft).toHaveValue('Preserved draft');
});

test('shows the workspace link only after the browser is connected', async ({ page }, info) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const gate = Promise.withResolvers<void>();
	await page.route(`**${routes.session}`, async (route) => {
		await gate.promise;
		await route.fulfill({ json: fixtureBrowserSession(true) });
	});
	await page.goto(RUNTIME_SECURITY.browser.connectPath);
	await expect(page.getByText('Checking connection…')).toBeVisible();
	await expect(page.getByRole('link', { name: 'open workspace' })).toHaveCount(0);
	await page.screenshot({ path: info.outputPath('checking.png') });
	gate.resolve();
	await expect(page.getByRole('link', { name: 'open workspace' })).toHaveAttribute('href', '/');
	await expect(page.getByText('Browser connected.')).toBeVisible();
	await expect(
		page.getByText(RUNTIME_SECURITY.scopeLabels[RUNTIME_SECURITY.scopes.catalogRead], {
			exact: true
		})
	).toBeVisible();
	await page.screenshot({ path: info.outputPath('connected.png') });
});

test('collects approval on the original page and recovers when a code is replaced', async ({
	page
}, info) => {
	let valid = false;
	let attempts = 0;
	await page.route(`**${routes.session}`, (route) =>
		route.fulfill({ json: fixtureBrowserSession(false) })
	);
	await page.route(`**${routes.pairing}`, (route) =>
		route.fulfill({
			json: {
				challenge: SESSION_HARNESS.challenge,
				epoch: SESSION_HARNESS.epoch,
				origin: SESSION_HARNESS.origin,
				installationId: SESSION_HARNESS.installationId,
				expiresAt: new Date(Date.now() + 300_000).toISOString()
			}
		})
	);
	await page.route(`**${routes.redeem}`, (route) => {
		expect(route.request().postDataJSON()).toEqual({ challenge: SESSION_HARNESS.challenge });
		attempts++;
		return route.fulfill(valid ? { json: fixtureBrowserSession(true) } : { status: 401 });
	});
	const path =
		RUNTIME_SECURITY.browser.connectPath +
		'?' +
		new URLSearchParams({ [RUNTIME_SECURITY.browser.returnParameter]: '/ethereum' });
	await page.goto(path);
	const initial = page.url();
	const create = page.getByRole('button', { name: 'create connection code' });
	await create.click();
	await expect(page.getByRole('alert')).toContainText('Create a new code');
	await expect(page.getByLabel('connection code', { exact: true })).toHaveCount(0);
	await page.screenshot({ path: info.outputPath('browser-recovery.png'), fullPage: true });
	valid = true;
	await create.click();
	await expect(page.getByRole('link', { name: 'open workspace' })).toHaveAttribute(
		'href',
		'/ethereum'
	);
	expect(page.url()).toBe(initial);
	expect(attempts).toBe(2);
});
