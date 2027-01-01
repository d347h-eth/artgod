import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
import { OPERATOR_GUIDE_BID } from '../../src/lib/e2e/admin-bots-fixtures';
import { fixtureBrowserSession, SESSION_HARNESS } from '../../src/lib/e2e/browser-session-fixtures';
import { test, expect, capture } from './guide';
import type { Locator } from 'playwright/test';

// Keep unrelated settings out of the picture, with bounds taken from the rendered controls.
async function captureSettings(first: Locator, last: Locator, name: string) {
	const top = await first.boundingBox();
	const bottom = await last.boundingBox();
	if (!top || !bottom) throw new Error(`Missing settings for ${name}`);
	await capture(first.page(), name, {
		x: top.x,
		y: top.y,
		width: top.width,
		height: Math.ceil(bottom.y + bottom.height - top.y) + 4
	});
}

test('install browser trust, start infra and connect the original browser tab', async ({
	page
}) => {
	await page.setViewportSize({ width: 768, height: 1024 });
	const params = new URLSearchParams({
		[SESSION_HARNESS.surfaceParameter]: SESSION_HARNESS.adminSurface,
		[SESSION_HARNESS.trustProfileParameter]: SESSION_HARNESS.guideLaunch
	});
	await page.goto(`${SESSION_HARNESS.path}?${params}`);
	const launch = page.getByLabel('Admin launch sequence');
	const browser = launch.getByRole('button', { name: 'browser', exact: true });
	await browser.click();
	const trust = page.getByRole('region', { name: 'Browser trust' });
	const install = trust.getByRole('button', { name: /^install for / });
	await expect(install).toBeEnabled();
	await capture(trust, 'install-trust');
	await install.click();
	await expect(trust.getByText(/Browser trust installed/)).toBeVisible();
	await launch.getByRole('button', { name: 'config', exact: true }).click();
	const form = page.locator('.admin-config-form');
	// Fit the complete, scrollable form before capturing just the groups used in the guide.
	await page.setViewportSize({
		width: 768,
		height: 1024 + (await form.evaluate((node) => node.scrollHeight))
	});
	const save = form.getByRole('button', { name: 'save', exact: true });
	await expect(save).toBeDisabled();
	await page.mouse.move(0, 0);
	const group = (name: string) =>
		form.locator('.admin-config-group').filter({
			has: page.getByRole('heading', { name, exact: true })
		});
	const rpc = group('Chain and RPC');
	const sourcing = form.locator('.admin-config-sourcing-row');
	const endpoint = form.getByLabel('RPC endpoint 1 URL', { exact: true });
	await expect(endpoint).toHaveValue('');
	await captureSettings(rpc, sourcing, 'rpc-before-benchmark');
	await form.getByRole('button', { name: 'benchmark embedded list' }).click();
	await expect(endpoint).toHaveValue(/rpc\.example/);
	await page.mouse.move(0, 0);
	await captureSettings(rpc, sourcing, 'rpc-config');
	await expect(form.getByLabel('opensea integration mode')).toHaveValue('auto');
	const keys = form.locator('input[type="password"]');
	await expect(keys).toHaveCount(4);
	for (const key of await keys.all()) await key.fill('example-opensea-key');
	const cap = form.getByLabel('WETH allowance cap');
	await cap.fill(OPERATOR_GUIDE_BID.ceilingEth);
	await cap.blur();
	await expect(form.getByLabel(/trust OpenSea SignedZone/)).not.toBeChecked();
	await expect(save).toBeEnabled();
	await captureSettings(group('OpenSea'), cap, 'opensea-config');
	await save.click();
	await page.setViewportSize({ width: 768, height: 1024 });
	await launch.getByRole('button', { name: 'start infra', exact: true }).click();
	await page.waitForFunction(() => window.runtimeRecoveryFixture.calls.includes('start'));
	await page.evaluate(() => window.runtimeRecoveryFixture.running());
	const enter = launch.getByRole('button', { name: 'enter the userland', exact: true });
	await expect(enter).toBeEnabled();
	await capture(launch, 'start-infra');
	await enter.click();
	await expect(page.getByLabel('Userland launches')).toHaveText('1');

	// The native launcher is stubbed. Keep the original browser tab open during approval.
	const tab = await page.context().newPage();
	await tab.setViewportSize({ width: 768, height: 640 });
	const { routes, lifetimes } = RUNTIME_SECURITY;
	const challenge = '27b5fbe93d0146809cf107654d23b98620ea867f3d9b40a718c2570b56d189ae';
	const issuedAt = Date.UTC(2027, 0, 1, 11);
	await tab.clock.setFixedTime(issuedAt);
	await tab.route('**/api/**', (route) => route.abort());
	let approved = false;
	await tab.route(`**${routes.session}`, (route) =>
		route.fulfill({ json: fixtureBrowserSession(approved) })
	);
	await tab.route(`**${routes.pairing}`, (route) =>
		route.fulfill({
			json: {
				challenge,
				epoch: SESSION_HARNESS.epoch,
				origin: SESSION_HARNESS.origin,
				installationId: SESSION_HARNESS.installationId,
				expiresAt: new Date(issuedAt + lifetimes.pairingSeconds * 1000).toISOString()
			}
		})
	);
	await tab.route(`**${routes.redeem}`, (route) =>
		route.fulfill(approved ? { json: fixtureBrowserSession(true) } : { status: 204 })
	);
	await tab.goto(RUNTIME_SECURITY.browser.connectPath);
	const connection = tab.getByRole('region', { name: 'Browser connection' });
	await connection.getByRole('button', { name: 'create connection code' }).click();
	const code = connection.getByLabel('connection code', { exact: true });
	await expect(code).toHaveValue(challenge);
	await capture(connection, 'connection-code');

	await page.bringToFront();
	await browser.click();
	const approve = page.getByRole('region', { name: 'Connect a browser' });
	await approve.getByLabel('connection code', { exact: true }).fill(await code.inputValue());
	const connect = approve.getByRole('button', { name: 'connect browser', exact: true });
	await expect(connect).toBeEnabled();
	await capture(approve, 'connect-browser');
	await connect.click();
	await expect(approve.getByText('Browser connected.')).toBeVisible();
	approved = true;
	await tab.bringToFront();
	await expect(connection.getByRole('link', { name: 'open workspace' })).toBeVisible();
});
