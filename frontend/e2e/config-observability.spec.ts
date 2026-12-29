import { expect, test, type Locator, type Page, type TestInfo } from 'playwright/test';
import { COMMON_MEDIA_ENV_KEY } from '@artgod/shared/config/common-media';
import { DEFAULT_IPFS_GATEWAY_ORIGIN } from '@artgod/shared/media/token-resource-uri';
import { TCP_PORT_RANGE } from '@artgod/shared/config/tcp-port';
import { GAP_FILL_MODE } from '@artgod/shared/evm/rpc-budget';
import { RPC_RATE_LIMIT_MODE } from '@artgod/shared/evm/rpc-resilience';
import { getSettingDefault } from '@artgod/shared/config/generated-settings-defaults';
import { SETTINGS_KEY } from '@artgod/shared/config/generated-settings-defaults';
import {
	ADMIN_CONFIG_OBSERVABILITY_FIELD,
	ADMIN_CONFIG_OBSERVABILITY_TEST_ID,
	ADMIN_CONFIG_RPC_QUERY,
	LOCAL_DESKTOP_OBSERVABILITY_QUERY,
	createAdminConfigObservabilityFixture
} from '../src/lib/e2e/admin-config-observability-fixtures';
import { CONFIG_OBSERVABILITY_HARNESS } from './config-observability-harness.mjs';
import { validateAdminConfigField } from '../src/lib/admin/configuration/validation';

test('Advanced desktop lifetimes validate days and save a disabled or custom idle timeout', async ({
	page
}, testInfo) => {
	const fields = createAdminConfigObservabilityFixture().groups.flatMap((group) => group.fields);
	const controls = [
		[SETTINGS_KEY.DESKTOP_RUNTIME_IDENTITY_LIFETIME_DAYS, '0', '720'],
		[SETTINGS_KEY.DESKTOP_BROWSER_SESSION_LIFETIME_DAYS, '3651', '20'],
		[SETTINGS_KEY.DESKTOP_BROWSER_SESSION_IDLE_TIMEOUT_MINUTES, '-1', '45']
	] as const;
	await page.goto(CONFIG_OBSERVABILITY_HARNESS.routePath, { waitUntil: 'networkidle' });
	await page.getByRole('button', { name: 'advanced' }).click();
	const save = page.getByRole('button', { name: 'save' });
	const saved = async () => {
		await save.click();
		return JSON.parse(
			(await page.getByTestId(ADMIN_CONFIG_OBSERVABILITY_TEST_ID.SavedConfig).textContent()) ?? ''
		).values;
	};
	const defaults = await saved();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, 'lifetime-defaults');
	for (const [key, bad, valid] of controls) {
		const field = fields.find((candidate) => candidate.key === key);
		if (!field) throw new Error(`Missing desktop setting ${key}`);
		const control = page.getByLabel(field.label);
		expect(defaults[key]).toBe(getSettingDefault(key));
		await expect(control).toHaveValue(getSettingDefault(key));
		await control.fill(bad);
		await expect(control).toHaveAttribute('aria-invalid', 'true');
		await expect(save).toBeDisabled();
		if (key === SETTINGS_KEY.DESKTOP_BROWSER_SESSION_IDLE_TIMEOUT_MINUTES) {
			await page
				.locator('label')
				.filter({ has: control })
				.getByRole('button', { name: 'Warning details' })
				.hover();
			await assertNoHorizontalOverflow(page);
			await attachSurface(page, testInfo, 'lifetime-invalid');
		}
		await control.fill(valid);
		await expect(control).toHaveAttribute('aria-invalid', 'false');
	}
	const custom = await saved();
	for (const [key, , value] of controls) expect(custom[key]).toBe(value);
	await attachSurface(page, testInfo, 'lifetime-custom');
});

test('RPC modes keep positive numeric settings and save explicit unlimited or disabled policies', async ({
	page
}, testInfo) => {
	const metadata = createAdminConfigObservabilityFixture(false, true).groups.flatMap(
		(group) => group.fields
	);
	const field = (key: string) => {
		const entry = metadata.find((candidate) => candidate.key === key);
		if (!entry) throw new Error(`Missing RPC policy field: ${key}`);
		return page.getByLabel(entry.label);
	};
	await page.goto(`${CONFIG_OBSERVABILITY_HARNESS.routePath}?${ADMIN_CONFIG_RPC_QUERY}`, {
		waitUntil: 'networkidle'
	});
	const rpcMode = field(SETTINGS_KEY.RPC_RATE_LIMIT_MODE);
	const gapMode = field(SETTINGS_KEY.GAP_FILL_MODE);
	const rpcRate = field(SETTINGS_KEY.RPC_RATE_LIMIT_REQUESTS_PER_SECOND);
	const gapRate = field(SETTINGS_KEY.GAP_FILL_RPC_REQUESTS_PER_SECOND);
	const gapInFlight = field(SETTINGS_KEY.GAP_FILL_RPC_MAX_IN_FLIGHT);
	const save = page.getByRole('button', { name: 'save' });
	await expect(rpcMode).toHaveValue(RPC_RATE_LIMIT_MODE.Limited);
	await expect(gapMode).toHaveValue(GAP_FILL_MODE.Limited);
	await expect(rpcRate).toHaveValue(
		getSettingDefault(SETTINGS_KEY.RPC_RATE_LIMIT_REQUESTS_PER_SECOND)
	);
	await expect(gapRate).toHaveValue(
		getSettingDefault(SETTINGS_KEY.GAP_FILL_RPC_REQUESTS_PER_SECOND)
	);
	await expect(gapInFlight).toHaveValue(getSettingDefault(SETTINGS_KEY.GAP_FILL_RPC_MAX_IN_FLIGHT));
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, 'rpc-policy-defaults');

	await gapMode.selectOption(GAP_FILL_MODE.Disabled);
	await save.click();
	const disabled = JSON.parse(
		(await page.getByTestId(ADMIN_CONFIG_OBSERVABILITY_TEST_ID.SavedConfig).textContent()) ?? ''
	);
	expect(disabled.values[SETTINGS_KEY.GAP_FILL_MODE]).toBe(GAP_FILL_MODE.Disabled);
	await attachSurface(page, testInfo, 'rpc-policy-disabled');

	await rpcMode.selectOption(RPC_RATE_LIMIT_MODE.Unlimited);
	await gapMode.selectOption(GAP_FILL_MODE.Unlimited);
	for (const control of [rpcRate, gapRate, gapInFlight]) {
		const value = await control.inputValue();
		for (const invalid of ['0', '-1']) {
			await control.fill(invalid);
			await expect(control).toHaveAttribute('aria-invalid', 'true');
			await expect(save).toBeDisabled();
			if (control === gapRate && invalid === '0') {
				await assertNoHorizontalOverflow(page);
				await attachSurface(page, testInfo, 'rpc-policy-invalid');
			}
		}
		await control.fill(value);
	}
	await save.click();
	const unlimited = JSON.parse(
		(await page.getByTestId(ADMIN_CONFIG_OBSERVABILITY_TEST_ID.SavedConfig).textContent()) ?? ''
	);
	expect(unlimited.values).toMatchObject({
		[SETTINGS_KEY.RPC_RATE_LIMIT_MODE]: RPC_RATE_LIMIT_MODE.Unlimited,
		[SETTINGS_KEY.GAP_FILL_MODE]: GAP_FILL_MODE.Unlimited,
		[SETTINGS_KEY.GAP_FILL_RPC_REQUESTS_PER_SECOND]: getSettingDefault(
			SETTINGS_KEY.GAP_FILL_RPC_REQUESTS_PER_SECOND
		),
		[SETTINGS_KEY.GAP_FILL_RPC_MAX_IN_FLIGHT]: getSettingDefault(
			SETTINGS_KEY.GAP_FILL_RPC_MAX_IN_FLIGHT
		)
	});
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, 'rpc-policy-unlimited');
});

test('Advanced IPFS gateway help shows how the default origin expands into a path', async ({
	page
}, testInfo) => {
	const field = createAdminConfigObservabilityFixture(false, true)
		.groups.flatMap((group) => group.fields)
		.find((entry) => entry.key === COMMON_MEDIA_ENV_KEY.IpfsGatewayOrigin);
	if (!field) throw new Error('Missing IPFS gateway field');
	await page.goto(`${CONFIG_OBSERVABILITY_HARNESS.routePath}?${ADMIN_CONFIG_RPC_QUERY}`, {
		waitUntil: 'networkidle'
	});
	await page.getByRole('button', { name: 'advanced' }).click();
	const control = page.getByLabel(field.label);
	await expect(control).toHaveValue(DEFAULT_IPFS_GATEWAY_ORIGIN);
	await control.evaluate((input) => input.scrollIntoView({ block: 'center' }));
	const row = page.locator('label').filter({ has: control });
	await row.getByRole('button', { name: 'Help' }).press('Enter');
	const tip = row.getByRole('tooltip');
	await expect(tip).toContainText(DEFAULT_IPFS_GATEWAY_ORIGIN + '/ipfs/{CID}/1.png');
	await expect(tip).toBeInViewport({ ratio: 1 });
	await assertNoHorizontalOverflow(page);
	await page.screenshot({ path: testInfo.outputPath('ipfs-gateway.png') });
	await page.keyboard.press('Escape');
	await expect(tip).toBeHidden();
});

test('Advanced ownership read limits validate and save independent bootstrap and rollback widths', async ({
	page
}, testInfo) => {
	const widths = [
		[SETTINGS_KEY.BOOTSTRAP_OWNERSHIP_CONCURRENCY, '4'],
		[SETTINGS_KEY.REORG_OWNERSHIP_CONCURRENCY, '2']
	] as const;
	const fields = createAdminConfigObservabilityFixture(false, true).groups.flatMap(
		(group) => group.fields
	);
	await page.goto(`${CONFIG_OBSERVABILITY_HARNESS.routePath}?${ADMIN_CONFIG_RPC_QUERY}`, {
		waitUntil: 'networkidle'
	});
	await page.getByRole('button', { name: 'advanced' }).click();
	const save = page.getByRole('button', { name: 'save' });
	for (const [key, width] of widths) {
		const field = fields.find((entry) => entry.key === key);
		if (!field) throw new Error(`Missing ownership setting ${key}`);
		const control = page.getByLabel(field.label);
		await expect(control).toHaveValue(getSettingDefault(key));
		await control.fill('0');
		await expect(save).toBeDisabled();
		await expect(control).toHaveAttribute('aria-invalid', 'true');
		await control.fill(width);
		await expect(save).toBeEnabled();
		await assertNoHorizontalOverflow(page);
		await control.evaluate((input) => input.scrollIntoView({ block: 'center' }));
		await page.screenshot({ path: testInfo.outputPath(`${key}.png`) });
	}
	await save.click();
	const saved = JSON.parse(
		(await page.getByTestId(ADMIN_CONFIG_OBSERVABILITY_TEST_ID.SavedConfig).textContent()) ?? ''
	);
	for (const [key, width] of widths) expect(saved.values[key]).toBe(width);
});

test('Advanced RPC response limit validates byte counts and saves an override', async ({
	page
}, testInfo) => {
	const key = SETTINGS_KEY.RPC_HTTP_MAX_RESPONSE_BODY_SIZE_BYTES;
	const rpcGroup = createAdminConfigObservabilityFixture(false, true).groups.find((group) =>
		group.fields.some((field) => field.key === key)
	);
	const metadata = rpcGroup?.fields.find((field) => field.key === key);
	if (!metadata || !rpcGroup)
		throw new Error('RPC response limit is missing from the Admin schema');
	await page.goto(`${CONFIG_OBSERVABILITY_HARNESS.routePath}?${ADMIN_CONFIG_RPC_QUERY}`, {
		waitUntil: 'networkidle'
	});
	const limit = page.getByLabel(metadata.label);
	await expect(limit).toHaveCount(0);
	await page.getByRole('button', { name: 'advanced' }).click();
	await expect(limit).toHaveValue(getSettingDefault(key));
	await expect(
		page.getByText('Saved changes apply after the affected ArtGod process restarts.')
	).toBeVisible();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, 'rpc-default');

	const save = page.getByRole('button', { name: 'save' });
	await limit.fill(String(Number.MAX_SAFE_INTEGER));
	await expect(limit).toHaveAttribute('aria-invalid', 'false');
	await expect(save).toBeEnabled();
	for (const value of [
		'0',
		'-1',
		'1.5',
		'false',
		'1e7',
		'0x100000',
		'01',
		'9007199254740992',
		'9007199254740993'
	]) {
		await limit.fill(value);
		await expect(limit).toHaveAttribute('aria-invalid', 'true');
		await expect(save).toBeDisabled();
	}
	const issue = validateAdminConfigField(metadata, await limit.inputValue());
	if (!issue) throw new Error('Invalid response size must produce a validation issue');
	await page.getByRole('button', { name: 'Warning details' }).hover();
	await expect(page.getByRole('tooltip').filter({ hasText: issue.message })).toBeVisible();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, 'rpc-invalid');
	await page.mouse.move(1, 1);
	const configuredLimit = String(Number(getSettingDefault(key)) * 2);
	await limit.fill(configuredLimit);
	await expect(limit).toHaveAttribute('aria-invalid', 'false');
	await expect(save).toBeEnabled();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, 'rpc-configured');
	await save.click();
	const payload = JSON.parse(
		(await page.getByTestId(ADMIN_CONFIG_OBSERVABILITY_TEST_ID.SavedConfig).textContent()) ?? ''
	);
	expect(payload.values[key]).toBe(configuredLimit);
});

test('local desktop exposes existing metrics and APM controls and saves their values', async ({
	page
}, testInfo) => {
	const fixture = createAdminConfigObservabilityFixture(true);
	const field = (key: string) => {
		const metadata = fixture.groups
			.flatMap((group) => group.fields)
			.find((entry) => entry.key === key);
		if (!metadata) throw new Error(`Missing local desktop field: ${key}`);
		return page.getByLabel(new RegExp(`^${metadata.label}(?:\\s|$)`));
	};
	await page.goto(
		`${CONFIG_OBSERVABILITY_HARNESS.routePath}?${LOCAL_DESKTOP_OBSERVABILITY_QUERY}`,
		{ waitUntil: 'networkidle' }
	);
	await page.getByRole('button', { name: 'advanced' }).click();
	for (const key of [
		SETTINGS_KEY.BACKEND_METRICS_ENABLED,
		SETTINGS_KEY.BACKEND_APM_ENABLED,
		SETTINGS_KEY.INDEXER_METRICS_ENABLED,
		SETTINGS_KEY.INDEXER_APM_ENABLED
	]) {
		await expect(field(key)).not.toBeChecked();
	}
	await expect(field(SETTINGS_KEY.OBSERVABILITY_OTLP_HTTP_URL)).toHaveValue(
		getSettingDefault(SETTINGS_KEY.OBSERVABILITY_OTLP_HTTP_URL)
	);
	await expect(page.getByText('backend metrics host', { exact: true })).toHaveCount(0);
	await expect(page.getByText('indexer metrics host', { exact: true })).toHaveCount(0);
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, 'local-disabled');
	await field(SETTINGS_KEY.BACKEND_METRICS_ENABLED).check();
	await field(SETTINGS_KEY.BACKEND_APM_ENABLED).check();
	await field(SETTINGS_KEY.INDEXER_METRICS_ENABLED).check();
	await field(SETTINGS_KEY.INDEXER_APM_ENABLED).check();
	const endpoint = field(SETTINGS_KEY.OBSERVABILITY_OTLP_HTTP_URL);
	await endpoint.fill('invalid-url');
	await expect(endpoint).toHaveAttribute('aria-invalid', 'true');
	await expect(page.getByRole('button', { name: 'save' })).toBeDisabled();
	await endpoint.fill(getSettingDefault(SETTINGS_KEY.OBSERVABILITY_OTLP_HTTP_URL));
	await expect(endpoint).toHaveAttribute('aria-invalid', 'false');
	await page.getByRole('button', { name: 'save' }).click();
	const payload = JSON.parse(
		(await page.getByTestId(ADMIN_CONFIG_OBSERVABILITY_TEST_ID.SavedConfig).textContent()) ?? ''
	);
	expect(payload.values).toMatchObject({
		[SETTINGS_KEY.BACKEND_METRICS_ENABLED]: 'true',
		[SETTINGS_KEY.BACKEND_APM_ENABLED]: 'true',
		[SETTINGS_KEY.INDEXER_METRICS_ENABLED]: 'true',
		[SETTINGS_KEY.INDEXER_APM_ENABLED]: 'true'
	});
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, 'local-enabled');
	await page.goto(CONFIG_OBSERVABILITY_HARNESS.routePath, { waitUntil: 'networkidle' });
	await page.getByRole('button', { name: 'advanced' }).click();
	await expect(page.getByRole('heading', { name: 'Backend Observability' })).toHaveCount(0);
	await expect(page.getByRole('heading', { name: 'Indexer Observability' })).toHaveCount(0);
});

test('renders the disabled default and validates the opt-in metrics port', async ({
	page
}, testInfo) => {
	await page.goto(CONFIG_OBSERVABILITY_HARNESS.routePath, { waitUntil: 'networkidle' });
	await page.getByRole('button', { name: 'advanced' }).click();

	const groupHeading = page.getByRole('heading', { name: 'Trading Observability' });
	const group = groupHeading.locator('..');
	const enabled = group.getByRole('checkbox');
	const port = group.getByRole('textbox');
	const save = page.getByRole('button', { name: 'save' });

	await expect(enabled).not.toBeChecked();
	await expect(port).toHaveValue(getSettingDefault(ADMIN_CONFIG_OBSERVABILITY_FIELD.Port));
	await expect(
		page.getByText('Saved changes apply after the affected ArtGod process restarts.')
	).toBeVisible();
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, 'disabled-default');

	await enabled.check();
	await port.fill('');
	await expect(port).toHaveAttribute('aria-invalid', 'true');
	await expect(save).toBeDisabled();

	await port.fill('0');
	await expect(port).toHaveAttribute('aria-invalid', 'true');
	await expect(save).toBeDisabled();
	await group.getByRole('button', { name: 'Warning details' }).hover();
	const portField = createAdminConfigObservabilityFixture()
		.groups.flatMap((group) => group.fields)
		.find((field) => field.key === ADMIN_CONFIG_OBSERVABILITY_FIELD.Port);
	if (!portField) throw new Error('Metrics port is missing from the Admin schema');
	const warning = group.locator('[role="tooltip"]').filter({
		hasText: `${portField.label} must be a whole number from ${TCP_PORT_RANGE.Minimum} to ${TCP_PORT_RANGE.Maximum}.`
	});
	await expect(warning).toBeVisible();
	await assertElementsDoNotOverlap(warning, page.getByRole('button', { name: 'cancel' }));
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, 'invalid-port');

	await port.fill(getSettingDefault(ADMIN_CONFIG_OBSERVABILITY_FIELD.Port));
	await expect(port).toHaveAttribute('aria-invalid', 'false');
	await expect(save).toBeEnabled();
	await page.mouse.move(1, 1);
	await assertNoHorizontalOverflow(page);
	await attachSurface(page, testInfo, 'enabled-valid');

	await save.click();
	const savedPayload = JSON.parse(
		(await page.getByTestId(ADMIN_CONFIG_OBSERVABILITY_TEST_ID.SavedConfig).textContent()) ?? ''
	) as { values: Record<string, string>; autoLaunchOnStartup: boolean };
	expect(savedPayload.values).toMatchObject({
		[ADMIN_CONFIG_OBSERVABILITY_FIELD.Enabled]: 'true',
		[ADMIN_CONFIG_OBSERVABILITY_FIELD.Port]: getSettingDefault(
			ADMIN_CONFIG_OBSERVABILITY_FIELD.Port
		)
	});
	expect(savedPayload.autoLaunchOnStartup).toBe(false);
});

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
	const dimensions = await page.evaluate(() => {
		const clientWidth = document.documentElement.clientWidth;
		const clippedControls = Array.from(
			document.querySelectorAll<HTMLElement>('button, input, select, textarea')
		)
			.filter((element) => element.offsetParent !== null)
			.map((element) => ({
				label: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? element.tagName,
				rect: element.getBoundingClientRect()
			}))
			.filter(({ rect }) => rect.left < 0 || rect.right > clientWidth)
			.map(({ label, rect }) => ({ label, left: rect.left, right: rect.right }));

		return {
			scrollWidth: document.documentElement.scrollWidth,
			clientWidth,
			clippedControls
		};
	});
	expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);
	expect(dimensions.clippedControls).toEqual([]);
}

async function assertElementsDoNotOverlap(first: Locator, second: Locator): Promise<void> {
	const firstBox = await first.boundingBox();
	const secondBox = await second.boundingBox();
	expect(firstBox).not.toBeNull();
	expect(secondBox).not.toBeNull();
	if (!firstBox || !secondBox) return;

	const overlaps =
		firstBox.x < secondBox.x + secondBox.width &&
		firstBox.x + firstBox.width > secondBox.x &&
		firstBox.y < secondBox.y + secondBox.height &&
		firstBox.y + firstBox.height > secondBox.y;
	expect(overlaps).toBe(false);
}

async function attachSurface(page: Page, testInfo: TestInfo, state: string): Promise<void> {
	const screenshotPath = testInfo.outputPath(`${testInfo.project.name}-${state}.png`);
	await page.screenshot({ path: screenshotPath, fullPage: true });
	await testInfo.attach(`${testInfo.project.name}-${state}.png`, {
		path: screenshotPath,
		contentType: 'image/png'
	});
}
