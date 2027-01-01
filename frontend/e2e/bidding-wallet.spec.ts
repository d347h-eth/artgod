import { expect, test, type Page, type TestInfo } from 'playwright/test';
import {
	ADMIN_BOTS_SCENARIO,
	ADMIN_BOTS_SCENARIO_QUERY_PARAM,
	type AdminBotsScenario
} from '../src/lib/e2e/admin-bots-fixtures';

const HARNESS_PATH = '/e2e-harness/admin/bots';

test('starts from wallet limits alone without reading collections or enabled jobs', async ({
	page
}, testInfo) => {
	await openScenario(page, ADMIN_BOTS_SCENARIO.Stopped);
	await expect(page.getByRole('heading', { name: 'bidding settings' })).toBeVisible();
	await expect(page.getByText('13920 seconds (3 hours, 52 minutes)')).toHaveCount(2);
	await expect(page.getByRole('heading', { name: /Userland bidding policy/ })).toHaveCount(0);
	await expect(page.getByRole('checkbox')).toHaveCount(0);
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, ADMIN_BOTS_SCENARIO.Stopped);

	await expect(page.getByRole('button', { name: 'start' })).toBeEnabled();
	await page.getByRole('button', { name: 'start' }).click();
	await expect(page.getByText('starting', { exact: true })).toBeVisible();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, ADMIN_BOTS_SCENARIO.Starting);
});

test('keeps stop available while awaiting native wallet unlock', async ({ page }, testInfo) => {
	await openScenario(page, ADMIN_BOTS_SCENARIO.AwaitingUnlock);
	await expect(page.getByText('waiting for wallet unlock', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'stop' })).toBeEnabled();
	await expect(page.getByRole('button', { name: 'start' })).toBeDisabled();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, ADMIN_BOTS_SCENARIO.AwaitingUnlock);
});

test('renders frozen wallet limits during bootstrap', async ({ page }, testInfo) => {
	await openScenario(page, ADMIN_BOTS_SCENARIO.Bootstrapping);
	await expect(page.getByText('preparing bidding', { exact: true })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'next-start bidding settings' })).toBeVisible();
	await expect(page.getByRole('heading', { name: /active wallet limits/ })).toBeVisible();
	await expect(page.getByText('0.5 WETH for the OpenSea conduit')).toHaveCount(2);
	await assertActiveLimitsComeFirst(page);
	await expect(page.getByRole('button', { name: 'stop' })).toBeEnabled();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, ADMIN_BOTS_SCENARIO.Bootstrapping);
});

test('shows only active and next-start settings while running', async ({ page }, testInfo) => {
	await openScenario(page, ADMIN_BOTS_SCENARIO.Active);
	await expect(page.getByText('running', { exact: true })).toBeVisible();
	await expect(page.getByText('0.1 Gwei per gas')).toHaveCount(2);
	await expect(page.getByText('0.01 ETH per approval transaction')).toHaveCount(2);
	await expect(page.getByText('0.01 ETH per onchain cancel transaction')).toHaveCount(2);
	await expect(page.getByRole('heading', { name: 'active wallet limits' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'start', exact: true })).toBeDisabled();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, ADMIN_BOTS_SCENARIO.Active);
});

test('keeps active authority frozen when Config changes', async ({ page }, testInfo) => {
	await openScenario(page, ADMIN_BOTS_SCENARIO.ConfigDrift);
	const activeLimits = page.getByRole('region', { name: 'Active wallet limits' });
	const nextStartSettings = page.getByRole('region', { name: 'Bidding settings' });
	for (const settings of [activeLimits, nextStartSettings]) {
		await expect(
			settings.getByText(/SignedZone for trait and sub-collection offers/)
		).toBeVisible();
	}
	await expect(activeLimits.getByText('0.5 WETH for the OpenSea conduit')).toBeVisible();
	await expect(nextStartSettings.getByText('9 WETH for the OpenSea conduit')).toBeVisible();
	await expect(
		activeLimits.getByText("enabled · OpenSea's pinned SignedZone is trusted")
	).toBeVisible();
	await expect(nextStartSettings.getByText('disabled', { exact: true })).toBeVisible();
	await expect(activeLimits.getByText('0.1 Gwei per gas')).toBeVisible();
	await expect(nextStartSettings.getByText('1 Gwei per gas')).toBeVisible();
	await expect(activeLimits.getByText('10 Gwei per gas')).toBeVisible();
	await expect(nextStartSettings.getByText('20 Gwei per gas')).toBeVisible();
	await expect(activeLimits.getByText('0.01 ETH per approval transaction')).toBeVisible();
	await expect(nextStartSettings.getByText('0.2 ETH per approval transaction')).toBeVisible();
	await expect(activeLimits.getByText('0.01 ETH per onchain cancel transaction')).toBeVisible();
	await expect(
		nextStartSettings.getByText('disabled (waits 5 min for offchain cancel)')
	).toBeVisible();
	await expect(
		activeLimits.getByText('fail if the wallet already has pending transactions')
	).toBeVisible();
	await expect(
		nextStartSettings.getByText('fail if the wallet already has pending transactions')
	).toBeVisible();
	await assertActiveLimitsComeFirst(page);
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, ADMIN_BOTS_SCENARIO.ConfigDrift);
});

test('renders actionable validation recovery without hiding safe bot state', async ({
	page
}, testInfo) => {
	await openScenario(page, ADMIN_BOTS_SCENARIO.ValidationError);
	await expect(page.getByRole('alert')).toContainText(
		'Review Config, save the correction, then refresh Bots.'
	);
	await expect(page.getByText('stopped', { exact: true })).toBeVisible();
	await assertNoHorizontalOverflow(page);
	await expect(page.getByRole('button', { name: 'start', exact: true })).toBeDisabled();
	await attachSurface(page, testInfo, ADMIN_BOTS_SCENARIO.ValidationError);
});

test('keeps wallet unassignment available while infrastructure is offline', async ({
	page
}, testInfo) => {
	await openScenario(page, ADMIN_BOTS_SCENARIO.InfrastructureOffline);
	const botState = page.getByRole('region', { name: 'Bot state' });
	const message = botState.getByRole('status');
	const walletSelect = page.getByRole('combobox');

	await expect(botState.getByText('stopped', { exact: true })).toBeVisible();
	await expect(
		botState.getByText('Bidding wallet · 0x1111111111111111111111111111111111111111')
	).toBeVisible();
	await expect(walletSelect).toBeEnabled();
	await expect(page.getByRole('button', { name: 'apply wallet' })).toBeEnabled();
	await expect(message).toHaveText('Start infra to start the bidding bot.');
	await expect(page.getByRole('button', { name: 'start' })).toBeDisabled();

	await attachSurface(page, testInfo, ADMIN_BOTS_SCENARIO.InfrastructureOffline);
	await walletSelect.selectOption('');
	await page.getByRole('button', { name: 'apply wallet' }).click();

	await expect(botState.getByText('unassigned', { exact: true })).toBeVisible();
	await expect(walletSelect).toHaveValue('');
	await expect(message).toHaveText('Start infra to start the bidding bot.');
	await expect(page.getByRole('button', { name: 'start' })).toBeDisabled();
});

async function openScenario(page: Page, scenario: AdminBotsScenario): Promise<void> {
	await page.goto(`${HARNESS_PATH}?${ADMIN_BOTS_SCENARIO_QUERY_PARAM}=${scenario}`, {
		waitUntil: 'networkidle'
	});
	await expect(page.getByLabel('Configured bot runtimes')).toBeVisible();
	await page.waitForFunction(() => document.documentElement.dataset.artgodHydrated === '1');
}

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
	const dimensions = await page.evaluate(() => ({
		scrollWidth: document.documentElement.scrollWidth,
		clientWidth: document.documentElement.clientWidth
	}));
	expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);
}

async function assertActiveLimitsComeFirst(page: Page): Promise<void> {
	const headings = await page.getByRole('heading').allTextContents();
	const activeIndex = headings.findIndex((heading) => heading.includes('active wallet limits'));
	const nextStartIndex = headings.findIndex((heading) =>
		heading.includes('next-start bidding settings')
	);
	expect(activeIndex).toBeGreaterThanOrEqual(0);
	expect(nextStartIndex).toBeGreaterThan(activeIndex);
}

async function attachSurface(
	page: Page,
	testInfo: TestInfo,
	scenario: AdminBotsScenario
): Promise<void> {
	const screenshotPath = testInfo.outputPath(`${testInfo.project.name}-${scenario}.png`);
	await page.screenshot({ path: screenshotPath, fullPage: true });
	await testInfo.attach(`${testInfo.project.name}-${scenario}.png`, {
		path: screenshotPath,
		contentType: 'image/png'
	});
}
