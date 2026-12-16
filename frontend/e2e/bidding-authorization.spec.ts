import { expect, test, type Page, type TestInfo } from 'playwright/test';
import {
	ADMIN_BOTS_AUTHORIZATION_SCENARIO,
	ADMIN_BOTS_AUTHORIZATION_SCENARIO_QUERY_PARAM,
	ADMIN_BOTS_INFRASTRUCTURE_OFFLINE_MESSAGE,
	type AdminBotsAuthorizationScenario
} from '../src/lib/e2e/admin-bots-authorization-fixtures';

const HARNESS_PATH = '/e2e-harness/admin/bots';

test('starts from the canonical Userland policy without duplicate limit entry', async ({
	page
}, testInfo) => {
	await openScenario(page, ADMIN_BOTS_AUTHORIZATION_SCENARIO.Stopped);
	await expect(page.getByRole('heading', { name: 'bidding settings' })).toBeVisible();
	await expect(page.getByText('13920 seconds (3 hours, 52 minutes)')).toHaveCount(2);
	await expect(page.getByRole('heading', { name: /Userland bidding policy/ })).toBeVisible();
	await expect(page.getByText('requested revision', { exact: true }).locator('..')).toContainText('4');
	await expect(page.getByText('applied revision', { exact: true }).locator('..')).toContainText('4');
	await expect(page.getByRole('checkbox')).toHaveCount(0);
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, ADMIN_BOTS_AUTHORIZATION_SCENARIO.Stopped);

	await expect(page.getByRole('button', { name: 'start' })).toBeEnabled();
	await page.getByRole('button', { name: 'start' }).click();
	await expect(page.getByText('starting', { exact: true })).toBeVisible();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, ADMIN_BOTS_AUTHORIZATION_SCENARIO.Draft);
});

test('shows existing jobs separately from the empty authorization history', async ({ page }, info) => {
	await openScenario(page, ADMIN_BOTS_AUTHORIZATION_SCENARIO.Legacy);
	const policy = page.getByRole('region', { name: 'Userland bidding policy' });
	await expect(policy.getByText('no saved revisions')).toBeVisible();
	await expect(policy.getByText(/Save 2 existing jobs again/)).toBeVisible();
	await expect(page.getByRole('button', { name: 'start' })).toBeDisabled();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, info, ADMIN_BOTS_AUTHORIZATION_SCENARIO.Legacy);
});

test('keeps stop available while awaiting native wallet unlock', async ({ page }, testInfo) => {
	await openScenario(page, ADMIN_BOTS_AUTHORIZATION_SCENARIO.AwaitingUnlock);
	await expect(page.getByText('waiting for wallet unlock', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'stop' })).toBeEnabled();
	await expect(page.getByRole('button', { name: 'start' })).toBeDisabled();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, ADMIN_BOTS_AUTHORIZATION_SCENARIO.AwaitingUnlock);
});

test('allows recovery with no enabled jobs and shows the unresolved order identity', async ({
	page
}, testInfo) => {
	await openScenario(page, ADMIN_BOTS_AUTHORIZATION_SCENARIO.RecoveryOnly);
	const policy = page.getByRole('region', { name: 'Userland bidding policy' });
	await expect(policy.getByText('requested revision').locator('..')).toContainText('5');
	await expect(policy.getByText('applied revision').locator('..')).toContainText('4');
	await expect(policy.getByText(/1 job needs review/)).toBeVisible();
	await expect(
		policy.getByText('No new offers are authorized. Start the bot to check the pending results.')
	).toBeVisible();
	await expect(policy.getByText(`0x${'b'.repeat(64)}`, { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'start' })).toBeEnabled();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, ADMIN_BOTS_AUTHORIZATION_SCENARIO.RecoveryOnly);
	await page.getByRole('button', { name: 'start' }).click();
	await expect(page.getByText('starting', { exact: true })).toBeVisible();
});

test('renders mandate-frozen policy during bootstrap', async ({ page }, testInfo) => {
	await openScenario(page, ADMIN_BOTS_AUTHORIZATION_SCENARIO.Bootstrapping);
	await expect(page.getByText('preparing bidding', { exact: true })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'next-start bidding settings' })).toBeVisible();
	await expect(page.getByRole('heading', { name: /active bidding authorization/ })).toBeVisible();
	await expect(page.getByRole('heading', { name: /Userland bidding policy/ })).toBeVisible();
	await expect(page.getByText('0.5 WETH for the OpenSea conduit')).toHaveCount(2);
	await assertActiveAuthorizationComesFirst(page);
	await expect(page.getByRole('button', { name: 'stop' })).toBeEnabled();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, ADMIN_BOTS_AUTHORIZATION_SCENARIO.Bootstrapping);
});

test('renders native global limits alongside the current Userland policy', async ({
	page
}, testInfo) => {
	await openScenario(page, ADMIN_BOTS_AUTHORIZATION_SCENARIO.Active);
	await expect(page.getByText('running', { exact: true })).toBeVisible();
	await expect(page.getByText('0.1 Gwei per gas')).toHaveCount(2);
	await expect(page.getByText('0.01 ETH per approval transaction')).toHaveCount(2);
	await expect(page.getByText('0.01 ETH per onchain cancel transaction')).toHaveCount(2);
	const policy = page.getByRole('region', { name: 'Userland bidding policy' });
	await expect(policy.getByText('max per NFT').locator('..')).toContainText('1.25 WETH');
	await expect(policy.getByText('max NFTs per offer').locator('..')).toContainText('1');
	await expect(policy.getByText('bid range per NFT').locator('..')).toContainText('0.1 WETH–1.25 WETH');
	await expect(policy.getByText('Token #42', { exact: true })).toBeVisible();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, ADMIN_BOTS_AUTHORIZATION_SCENARIO.Active);
});

test('keeps active authority frozen when Config changes', async ({ page }, testInfo) => {
	await openScenario(page, ADMIN_BOTS_AUTHORIZATION_SCENARIO.ConfigDrift);
	const activeAuthorization = page.getByRole('region', { name: 'Active bidding authorization' });
	const nextStartSettings = page.getByRole('region', { name: 'Bidding settings' });
	await expect(activeAuthorization.getByText('0.5 WETH for the OpenSea conduit')).toBeVisible();
	await expect(nextStartSettings.getByText('9 WETH for the OpenSea conduit')).toBeVisible();
	await expect(
		activeAuthorization.getByText("enabled · OpenSea's pinned SignedZone is trusted")
	).toBeVisible();
	await expect(nextStartSettings.getByText('disabled', { exact: true })).toBeVisible();
	await expect(activeAuthorization.getByText('0.1 Gwei per gas')).toBeVisible();
	await expect(nextStartSettings.getByText('1 Gwei per gas')).toBeVisible();
	await expect(activeAuthorization.getByText('10 Gwei per gas')).toBeVisible();
	await expect(nextStartSettings.getByText('20 Gwei per gas')).toBeVisible();
	await expect(activeAuthorization.getByText('0.01 ETH per approval transaction')).toBeVisible();
	await expect(nextStartSettings.getByText('0.2 ETH per approval transaction')).toBeVisible();
	await expect(
		activeAuthorization.getByText('0.01 ETH per onchain cancel transaction')
	).toBeVisible();
	await expect(
		nextStartSettings.getByText('disabled (waits 5 min for offchain cancel)')
	).toBeVisible();
	await expect(
		activeAuthorization.getByText('fail if the wallet already has pending transactions')
	).toBeVisible();
	await expect(
		nextStartSettings.getByText('fail if the wallet already has pending transactions')
	).toBeVisible();
	await assertActiveAuthorizationComesFirst(page);
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, ADMIN_BOTS_AUTHORIZATION_SCENARIO.ConfigDrift);
});

test('renders actionable validation recovery without hiding safe bot state', async ({
	page
}, testInfo) => {
	await openScenario(page, ADMIN_BOTS_AUTHORIZATION_SCENARIO.ValidationError);
	await expect(page.getByRole('alert')).toContainText(
		'Review Config, save the correction, then refresh Bots.'
	);
	await expect(page.getByText('stopped', { exact: true })).toBeVisible();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, ADMIN_BOTS_AUTHORIZATION_SCENARIO.ValidationError);
});

test('keeps wallet unassignment available while infrastructure is offline', async ({ page }) => {
	await openScenario(page, ADMIN_BOTS_AUTHORIZATION_SCENARIO.InfrastructureOffline);
	const botState = page.getByRole('region', { name: 'Bot state' });
	const authorization = page.getByRole('region', { name: 'Userland bidding policy' });
	const walletSelect = page.getByRole('combobox');

	await expect(botState.getByText('stopped', { exact: true })).toBeVisible();
	await expect(
		botState.getByText('Bidding wallet · 0x1111111111111111111111111111111111111111')
	).toBeVisible();
	await expect(walletSelect).toBeEnabled();
	await expect(page.getByRole('button', { name: 'apply wallet' })).toBeEnabled();
	await expect(authorization.getByRole('alert')).toHaveText(
		ADMIN_BOTS_INFRASTRUCTURE_OFFLINE_MESSAGE
	);
	await expect(page.getByRole('button', { name: 'start' })).toBeDisabled();

	await walletSelect.selectOption('');
	await page.getByRole('button', { name: 'apply wallet' }).click();

	await expect(botState.getByText('unassigned', { exact: true })).toBeVisible();
	await expect(walletSelect).toHaveValue('');
	await expect(authorization.getByRole('alert')).toHaveText(
		ADMIN_BOTS_INFRASTRUCTURE_OFFLINE_MESSAGE
	);
	await expect(page.getByRole('button', { name: 'start' })).toBeDisabled();
});

async function openScenario(page: Page, scenario: AdminBotsAuthorizationScenario): Promise<void> {
	await page.goto(`${HARNESS_PATH}?${ADMIN_BOTS_AUTHORIZATION_SCENARIO_QUERY_PARAM}=${scenario}`, {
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

async function assertActiveAuthorizationComesFirst(page: Page): Promise<void> {
	const headings = await page.getByRole('heading').allTextContents();
	const activeIndex = headings.findIndex((heading) =>
		heading.includes('active bidding authorization')
	);
	const nextStartIndex = headings.findIndex((heading) =>
		heading.includes('next-start bidding settings')
	);
	expect(activeIndex).toBeGreaterThanOrEqual(0);
	expect(nextStartIndex).toBeGreaterThan(activeIndex);
}

async function attachSurface(
	page: Page,
	testInfo: TestInfo,
	scenario: AdminBotsAuthorizationScenario
): Promise<void> {
	const screenshotPath = testInfo.outputPath(`${testInfo.project.name}-${scenario}.png`);
	await page.screenshot({ path: screenshotPath, fullPage: true });
	await testInfo.attach(`${testInfo.project.name}-${scenario}.png`, {
		path: screenshotPath,
		contentType: 'image/png'
	});
}
