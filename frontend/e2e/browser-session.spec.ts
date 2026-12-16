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
	buildBiddingE2eCollectionDetailData,
	buildBiddingE2eTokenDetailData,
	resolveBiddingE2eTokenMedia
} from '../src/lib/e2e/bidding-automation-fixtures';
import { LOCAL_STORAGE_KEYS } from '../src/lib/local-storage-keys';
import { TEST_IDS } from '../src/lib/test-ids';
import { installBiddingAutomationApiMock } from './helpers/bidding-automation-api';
import { installBrowserSessionMock } from './helpers/browser-session';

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
	await installBiddingAutomationApiMock(page);
	await page.route(`**${routes.session}`, (route) =>
		route.fulfill({ json: fixtureBrowserSession(active) })
	);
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
	await expect(kinds).toHaveCount(0);
	active = true;
	await page.getByRole('button', { name: 'retry', exact: true }).click();
	await expect(kinds).toBeVisible();
	await expect(connecting).toHaveCount(0);
	await expect(page).toHaveURL((url) => url.pathname === path);
});

test('shows pending policy effects and recovers from a status failure', async ({ page }, info) => {
	let phase: 'empty' | 'pending' | 'unavailable' | 'effective' = 'empty';
	await page.route(`**${RUNTIME_SECURITY.routes.biddingPolicyStatus}`, async (route) => {
		if (phase === 'unavailable')
			return route.fulfill({
				status: 403,
				contentType: 'application/json',
				body: JSON.stringify({ message: 'Unavailable' })
			});
		return route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				chain: { chainId: 1, name: 'Ethereum' },
				requestedRevision: phase === 'empty' ? 0 : 4,
				effectiveRevision: phase === 'empty' ? null : phase === 'effective' ? 4 : 3,
				contentDigest: 'fixture',
				enabledJobCount: phase === 'empty' ? 0 : 1,
				collectionCount: phase === 'empty' ? 0 : 1,
				legacyJobCount: 0,
				invalidatedJobCount: phase === 'pending' ? 1 : 0,
				unresolvedLeaseCount: phase === 'pending' ? 1 : 0
			})
		});
	});
	await page.goto(
		`${SESSION_HARNESS.path}?${SESSION_HARNESS.surfaceParameter}=${SESSION_HARNESS.policySurface}`
	);
	await expect(page.getByText('no saved revisions')).toBeVisible();
	await page.screenshot({ path: info.outputPath('policy-empty.png') });
	phase = 'pending';
	await page.getByRole('button', { name: 'refresh policy' }).click();
	await expect(page.getByText('revision 4 · pending')).toBeVisible();
	const notices = page.getByRole('region', { name: 'Bidding notices' });
	await expect(notices).toContainText('1 offer awaits confirmation');
	await expect(notices).toContainText('1 job is excluded from bidding');
	const [first, second] = await notices
		.getByRole('alert')
		.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().toJSON()));
	expect(second.top).toBeGreaterThanOrEqual(first.bottom);
	await page.screenshot({ path: info.outputPath('policy-pending.png'), fullPage: true });
	phase = 'unavailable';
	await page.getByRole('button', { name: 'refresh policy' }).click();
	await expect(page.getByText('Status unavailable')).toBeVisible();
	await page.screenshot({ path: info.outputPath('policy-unavailable.png'), fullPage: true });
	phase = 'effective';
	await page.getByRole('button', { name: 'refresh policy' }).click();
	await expect(page.getByText('revision 4 · applied')).toBeVisible();
	await expect(page.getByText(/awaits confirmation/)).toHaveCount(0);
	await page.screenshot({ path: info.outputPath('policy-recovered.png'), fullPage: true });
});

const tokenId = '101';
const tokenJobPath = `**/${tokenId}/bidding/job`;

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
	await page.route(`**${routes.biddingPolicyStatus}*`, async (route) => {
		const query = new URL(route.request().url()).searchParams;
		expect(query.get(RUNTIME_SECURITY.biddingPolicyQuery.jobId)).toBe(job.jobId);
		const revision = committed ? result.job.revision : job.revision;
		await route.fulfill({
			json: {
				chain: { chainId: 1, name: 'Ethereum' },
				requestedRevision: revision,
				effectiveRevision: revision,
				enabledJobCount: 1,
				collectionCount: 1,
				contentDigest: 'a'.repeat(64),
				unresolvedLeaseCount: 0,
				legacyJobCount: 0,
				invalidatedJobCount: 0
			}
		});
	});
	await page.goto(`/e2e-harness/collection/${tokenId}`);
	await page.getByRole('button', { name: 'bid on token' }).click();
	const panel = page.getByTestId(TEST_IDS.BiddingPanel);
	await expect(panel).toContainText(job.jobId);
	await expect(panel).toContainText('applied');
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
		await panel.getByRole('button', { name: 'refresh policy' }).click();
		await expect(panel).toContainText(`revision ${result.job.revision} · applied`);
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
	await panel.getByRole('button', { name: 'refresh policy' }).click();
	await expect(panel).toContainText(`revision ${result.job.revision} · applied`);
	expect(ids).toEqual([ids[0], ids[0], ids[0]]);
	expect(await pendingIds(page)).toEqual([]);
	await page.screenshot({ path: info.outputPath('job-paused.png'), fullPage: true });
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
	await expect(
		page.getByText('Expires after 8 hours, or 30 minutes without interaction.')
	).toBeVisible();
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
	await expect(page.getByLabel('Status calls')).toHaveText('1');
	await expect(page.getByLabel('connection code', { exact: true })).toHaveValue('');
	await page
		.getByRole('button', { name: 'revoke connection', exact: true })
		.scrollIntoViewIfNeeded();
	await page.screenshot({ path: info.outputPath('native-connected.png'), fullPage: true });
	await page.getByRole('button', { name: 'revoke connection', exact: true }).click();
	await expect(page.getByText('No browsers connected.')).toBeVisible();
	await page.setViewportSize({ width: 480, height: 1050 });
	await page.screenshot({ path: info.outputPath('native-narrow.png'), fullPage: true });
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
		true
	);
});

test('keeps trust controls available after identity replacement stops infra', async ({
	page
}, info) => {
	await page.goto(
		`${SESSION_HARNESS.path}?${SESSION_HARNESS.surfaceParameter}=${SESSION_HARNESS.adminSurface}`
	);
	await page.getByRole('button', { name: 'browser', exact: true }).click();
	await page.getByLabel('connection code', { exact: true }).fill(SESSION_HARNESS.challenge);
	await page.getByRole('button', { name: 'replace certificate identity' }).click();
	await expect(page.getByText('Start infra, then refresh to connect a browser.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'start infra', exact: true })).toBeEnabled();
	await page.getByRole('button', { name: 'refresh', exact: true }).click();
	await expect(page.getByLabel('Status calls')).toHaveText('2');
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
	await nav.getByRole('button', { name: 'browser' }).click();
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
	await expect(pending).toHaveAttribute('aria-busy', 'true');
	await expect(code).toBeDisabled();
	await expect(page.getByRole('button', { name: 'refresh', exact: true })).toBeDisabled();
	expect(await code.evaluate((field) => field.scrollHeight <= field.clientHeight)).toBe(true);
	await page.screenshot({ path: info.outputPath('connecting.png') });
	await page.getByRole('button', { name: 'reject test approval' }).click();
	await expect(page.getByRole('alert')).toContainText('Create a new code');
	await expect(connect).toBeEnabled();
	await expect(code).toHaveValue(SESSION_HARNESS.challenge);
	await expect(page.getByLabel('Status calls')).toHaveText('1');
	await connect.scrollIntoViewIfNeeded();
	await page.screenshot({ path: info.outputPath('admission-failed.png') });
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

test('removes an admission ticket before redeeming and rejects reuse recovery honestly', async ({
	page
}, info) => {
	const ticket = 'c'.repeat(64);
	let redeemed = 0;
	await page.route(`**${RUNTIME_SECURITY.routes.redeem}`, async (route) => {
		expect(page.url()).not.toContain(ticket);
		expect(route.request().postDataJSON()).toEqual({ ticket });
		redeemed += 1;
		await route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
	});
	await page.route(`**${RUNTIME_SECURITY.routes.session}`, (route) =>
		route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				authenticated: false,
				origin: SESSION_HARNESS.origin,
				installationId: SESSION_HARNESS.installationId,
				epoch: SESSION_HARNESS.epoch,
				session: null
			})
		})
	);
	await page.goto(
		`${RUNTIME_SECURITY.browser.connectPath}#${RUNTIME_SECURITY.browser.ticketParameter}=${ticket}`
	);
	await expect(page.getByRole('alert')).toContainText('Create a new code');
	expect(redeemed).toBe(1);
	// The native opener can target an already-open /connect tab. A hash-only
	// navigation must consume the new fragment even though the page stays mounted.
	await page.goto(
		`${RUNTIME_SECURITY.browser.connectPath}#${RUNTIME_SECURITY.browser.ticketParameter}=${ticket}`
	);
	await expect.poll(() => redeemed).toBe(2);
	expect(new URL(page.url()).hash).toBe('');
	await expect(page.getByRole('alert')).toContainText('Create a new code');
	await page.screenshot({ path: info.outputPath('browser-recovery.png'), fullPage: true });
});
