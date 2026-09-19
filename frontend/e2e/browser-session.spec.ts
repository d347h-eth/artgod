import { expect, test } from 'playwright/test';
import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
import { SESSION_HARNESS } from '../src/lib/e2e/browser-session-fixtures';

test('shows pending policy effects and recovers from a status failure', async ({ page }, info) => {
	let phase: 'pending' | 'unavailable' | 'effective' = 'pending';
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
				requestedRevision: 4,
				effectiveRevision: phase === 'effective' ? 4 : 3,
				contentDigest: 'fixture',
				jobs: [],
				collections: [],
				legacyJobCount: 0,
				invalidatedJobCount: 0,
				unresolvedLeases:
					phase === 'effective' ? [] : [{ leaseId: 'pending', jobId: 'fixture-job' }]
			})
		});
	});
	await page.goto(
		`${SESSION_HARNESS.path}?${SESSION_HARNESS.surfaceParameter}=${SESSION_HARNESS.policySurface}`
	);
	await expect(page.getByText('Policy revision 4 · applying changes')).toBeVisible();
	await expect(page.getByRole('status')).toContainText('1 offer(s) await a confirmed result');
	await page.screenshot({ path: info.outputPath('policy-pending.png'), fullPage: true });
	phase = 'unavailable';
	await page.getByRole('button', { name: 'refresh policy' }).click();
	await expect(page.getByText('Policy status could not be refreshed.')).toBeVisible();
	phase = 'effective';
	await page.getByRole('button', { name: 'refresh policy' }).click();
	await expect(page.getByText('Policy revision 4 · effective')).toBeVisible();
	await expect(page.getByText(/await a confirmed result/)).toHaveCount(0);
});

test('reviews exact trust identity, permissions and admission duration', async ({ page }, info) => {
	await page.goto(
		`${SESSION_HARNESS.path}?${SESSION_HARNESS.surfaceParameter}=${SESSION_HARNESS.adminSurface}`
	);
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
	await page.screenshot({ path: info.outputPath('native-connected.png'), fullPage: true });
	await page.getByRole('button', { name: 'revoke connection', exact: true }).click();
	await expect(page.getByText('No browsers connected.')).toBeVisible();
	await page.setViewportSize({ width: 480, height: 1050 });
	await page.screenshot({ path: info.outputPath('native-narrow.png'), fullPage: true });
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
		true
	);
});

test('keeps unsaved forms while a revoked browser reconnects', async ({ page }, info) => {
	await page.goto(SESSION_HARNESS.path);
	const draft = page.getByLabel(SESSION_HARNESS.draftLabel);
	await draft.fill('Unsubmitted collection job');
	await page.getByRole('button', { name: SESSION_HARNESS.revokeLabel }).click();
	await expect(draft).toBeHidden();
	await expect(page.getByRole('heading', { name: 'Connect to ArtGod' })).toBeVisible();
	await page.getByRole('button', { name: 'create connection code' }).click();
	await expect(page.getByLabel('connection code')).toHaveValue(SESSION_HARNESS.challenge);
	await page.screenshot({ path: info.outputPath('browser-locked.png'), fullPage: true });
	await page.getByRole('button', { name: SESSION_HARNESS.revokeLabel }).click();
	await page.getByRole('button', { name: 'check connection' }).click();
	await expect(draft).toBeVisible();
	await expect(draft).toHaveValue('Unsubmitted collection job');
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
