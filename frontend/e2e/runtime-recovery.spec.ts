import { test, expect, type Page, type TestInfo } from 'playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import {
	APP_DEPLOYMENT_MODE,
	PUBLIC_APP_DEPLOYMENT_ENV_KEY
} from '@artgod/shared/config/deployment';
import {
	RECOVERY_HARNESS_PATH,
	RECOVERY_HARNESS_SCENARIOS,
	RECOVERY_HARNESS_SCENARIO_KEY,
	type RecoveryHarnessScenario
} from '../src/lib/e2e/runtime-recovery-contract';
import { RECOVERY_FAILURE_REASONS } from '../src/lib/runtime/lifecycle/ports';
import { LIFECYCLE_API_EVENT_CODES } from '../src/lib/runtime/lifecycle/orchestrator';
import { BACKEND_PROBE_STAGES } from '../src/lib/runtime/lifecycle/ports';
import {
	captureDiagnosticsForTest,
	attachDiagnosticsForTestFailure,
	type PageDiagnosticsRegistry
} from './attached-app';

const diagnostics: PageDiagnosticsRegistry = new Map();
// Deliberately asserts the public HTTP wire route through interception and saved request context.
const DEFAULT_CHAIN_WIRE_PATH = '/api/chains/default';
const expectedDeploymentMode =
	process.env[PUBLIC_APP_DEPLOYMENT_ENV_KEY.Mode]?.trim() || APP_DEPLOYMENT_MODE.Standard;

test.beforeEach(async ({ page }, info) => {
	captureDiagnosticsForTest(diagnostics, page, info);
	await page.clock.install();
});
test.afterEach(async ({ page }, info) => {
	if (info.status !== info.expectedStatus) await surface(page, info, 'failure-surface');
	await attachDiagnosticsForTestFailure(diagnostics, info);
});

async function open(
	page: Page,
	scenario: RecoveryHarnessScenario = RECOVERY_HARNESS_SCENARIOS.manual
) {
	await page.goto(`${RECOVERY_HARNESS_PATH}?${RECOVERY_HARNESS_SCENARIO_KEY}=${scenario}`);
	await page.waitForFunction(() => Boolean(window.runtimeRecoveryFixture));
}

async function surface(page: Page, info: TestInfo, name: string) {
	const runtime = page.getByRole('tabpanel', { name: 'Runtime', exact: true });
	await expect(runtime.getByRole('heading')).toHaveCount(0);
	const path = info.outputPath(`${name}.png`);
	await page.screenshot({ path, fullPage: true });
	await info.attach(name, { path, contentType: 'image/png' });
	// Hidden overflow can make document scrollWidth pass while clipping controls.
	for (const button of await page.getByRole('button').all()) {
		if (!(await button.isVisible())) continue;
		const box = await button.boundingBox();
		expect(box?.x).toBeGreaterThanOrEqual(0);
		expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(page.viewportSize()!.width);
	}
	for (const text of await page.locator('.desktop-lifecycle-title-row > *').all()) {
		const box = await text.boundingBox();
		expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(page.viewportSize()!.width);
	}
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
		true
	);
}

test('opening Runtime before startup shows the stopped status without a heading', async ({ page }, info) => {
	await open(page);
	await page.getByRole('button', { name: 'runtime', exact: true }).click();
	const runtime = page.getByRole('tabpanel', { name: 'Runtime' });
	await expect(runtime.getByText('Runtime stopped. Waiting for start command...', { exact: true })).toBeVisible();
	await expect(runtime.getByRole('button', { name: 'logs', exact: true })).toBeEnabled();
	await surface(page, info, 'initial-stopped');
});

test('manual start, extended checking, services and confirmed Userland readiness', async ({
	page
}, info) => {
	await open(page);
	await page.waitForFunction(() => window.runtimeRecoveryFixture.diagnostics.length > 0);
	const build = await page.evaluate(() => window.runtimeRecoveryFixture.diagnostics[0].meta);
	expect(build.frontendCommit).toMatch(/^[a-f0-9]{40}$/);
	expect(build.frontendDeploymentMode).toBe(expectedDeploymentMode);
	await expect(page.locator('.admin-shell-eyebrow')).toHaveText(
		`${build.frontendVersion} (${String(build.frontendCommit).slice(0, 7)})`
	);
	await expect(page.getByRole('button', { name: 'start infra', exact: true })).toBeEnabled();
	await expect(page.getByRole('button', { name: 'stop infra', exact: true })).toBeDisabled();
	const logs = page.getByRole('button', { name: 'logs', exact: true });
	await expect(logs).toHaveCount(0);
	await surface(page, info, 'before-start');
	await page.getByRole('button', { name: 'start infra', exact: true }).click();
	await expect(page.getByText('Checking queued work…', { exact: true }).first()).toBeVisible();
	await expect(page.getByRole('button', { name: 'stop infra', exact: true })).toBeEnabled();
	await expect(page.getByRole('button', { name: 'enter the userland' })).toBeDisabled();
	await surface(page, info, 'checking');
	await page.clock.fastForward(45_000);
	await expect(page.locator('.desktop-lifecycle-current-action')).toHaveText('Checking queued work…');
	expect(await page.evaluate(() => window.runtimeRecoveryFixture.calls.includes('probe'))).toBe(
		false
	);
	await surface(page, info, 'extended-checking');
	await expect(logs).toContainText('↗');
	await logs.click();
	expect(await page.evaluate(() => window.runtimeRecoveryFixture.calls)).toContain('openLogs');
	await page.getByRole('button', { name: 'config', exact: true }).click();
	await expect(logs).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'stop infra', exact: true })).toBeEnabled();
	await surface(page, info, 'config-during-checking');
	await page.getByRole('button', { name: 'runtime', exact: true }).click();
	await page.evaluate(() => window.runtimeRecoveryFixture.services());
	await page.clock.fastForward(60_000);
	await expect(page.getByText('Starting local services…', { exact: true }).first()).toBeVisible();
	await surface(page, info, 'services');
	await page.evaluate(() => window.runtimeRecoveryFixture.running(true));
	await expect
		.poll(() => page.evaluate(() => window.runtimeRecoveryFixture.calls.includes('probe')))
		.toBe(true);
	await expect(page.getByRole('button', { name: 'enter the userland' })).toBeDisabled();
	await surface(page, info, 'api-wait');
	await page.evaluate(() => window.runtimeRecoveryFixture.finishProbe());
	await expect(page.getByRole('button', { name: 'enter the userland' })).toBeEnabled();
	const runtime = page.getByRole('tabpanel', { name: 'Runtime' });
	await expect(runtime.getByText('Runtime ready', { exact: true }).first()).toBeVisible();
	await expect(runtime.getByRole('button', { name: 'logs', exact: true })).toBeEnabled();
	await surface(page, info, 'ready');
	await page.getByRole('button', { name: 'enter the userland' }).click();
	await expect
		.poll(() => page.evaluate(() => window.runtimeRecoveryFixture.calls))
		.toContain('openUserland');
});

test('browser fetch failure saves diagnostic context through failure, Stop and retry', async ({
	page
}, info) => {
	const requestPattern = `**${DEFAULT_CHAIN_WIRE_PATH}`;
	await page.route(requestPattern, (route) => route.abort('failed'));
	await open(page);
	await page.evaluate(() => window.runtimeRecoveryFixture.useBrowserProbe());
	await page.getByRole('button', { name: 'start infra', exact: true }).click();
	await page.evaluate(() => window.runtimeRecoveryFixture.running());
	await expect
		.poll(() =>
			page.evaluate(
				(code) => window.runtimeRecoveryFixture.diagnostics.some((record) => record.code === code),
				LIFECYCLE_API_EVENT_CODES.retry
			)
		)
		.toBe(true);
	await page.clock.fastForward(12_100);
	await expect(page.locator('.desktop-lifecycle-current-action')).toContainText('Local services are not responding.');
	const failure = await page.evaluate(
		(code) => window.runtimeRecoveryFixture.diagnostics.findLast((record) => record.code === code),
		LIFECYCLE_API_EVENT_CODES.failure
	);
	expect(failure?.meta).toMatchObject({
		frontendOrigin: new URL(page.url()).origin,
		// The browser harness renders Admin with injected ports under the web build target.
		frontendBuildTarget: 'web',
		frontendDeploymentMode: expectedDeploymentMode,
		probeStage: BACKEND_PROBE_STAGES.fetch,
		requestPath: DEFAULT_CHAIN_WIRE_PATH,
		observedRuntimeState: 'running',
		observedOperationId: 1,
		remainingMs: 0
	});
	const retry = await page.evaluate(
		(code) => window.runtimeRecoveryFixture.diagnostics.find((record) => record.code === code),
		LIFECYCLE_API_EVENT_CODES.retry
	);
	expect(retry?.meta.causeName).toBe('TypeError');
	expect(failure?.meta.previousCauseName).toBe('TypeError');
	const diagnosticPath = info.outputPath('readiness-diagnostics.json');
	await mkdir(info.outputDir, { recursive: true });
	await writeFile(
		diagnosticPath,
		JSON.stringify(await page.evaluate(() => window.runtimeRecoveryFixture.diagnostics), null, 2)
	);
	await info.attach('readiness-diagnostics.json', {
		path: diagnosticPath,
		contentType: 'application/json'
	});
	await surface(page, info, 'browser-fetch-failure');
	await expect(page.getByRole('button', { name: 'enter the userland' })).toBeDisabled();
	await page.getByRole('button', { name: 'stop infra', exact: true }).click();
	await page.evaluate(() => window.runtimeRecoveryFixture.finishStop());
	await expect(page.getByRole('button', { name: 'start infra', exact: true })).toBeEnabled();
	await page.unroute(requestPattern);
	await page.route(requestPattern, (route) =>
		route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
	);
	await page.getByRole('button', { name: 'start infra', exact: true }).click();
	await page.evaluate(() => window.runtimeRecoveryFixture.running());
	await expect(page.getByRole('button', { name: 'enter the userland' })).toBeEnabled();
	const success = await page.evaluate(
		(code) => window.runtimeRecoveryFixture.diagnostics.findLast((record) => record.code === code),
		LIFECYCLE_API_EVENT_CODES.success
	);
	expect(success?.sessionId).toBe(failure?.sessionId);
	expect(success?.meta.httpStatus).toBe(200);
	expect(success?.meta.observedOperationId).toBe(2);
});

for (const reason of Object.values(RECOVERY_FAILURE_REASONS)) {
	test(`${reason} exposes cleanup, failure and a working manual retry`, async ({ page }, info) => {
		await open(page, RECOVERY_HARNESS_SCENARIOS.attached);
		await page.getByRole('button', { name: 'runtime', exact: true }).click();
		await page.evaluate(() => window.runtimeRecoveryFixture.cleanup());
		await expect(
			page.getByText('Cleaning up startup processes…', { exact: true }).first()
		).toBeVisible();
		await expect(page.getByRole('button', { name: 'start infra', exact: true })).toBeDisabled();
		await surface(page, info, 'cleanup');
		await page.evaluate((reason) => window.runtimeRecoveryFixture.fail(reason), reason);
		await expect(page.locator('.desktop-lifecycle-current-action')).toContainText('Open logs for details, then retry start.');
		await expect(page.getByRole('button', { name: /^(open )?logs$/ })).toHaveCount(1);
		await expect(page.getByRole('button', { name: 'open config', exact: true })).toContainText('↗');
		await expect(page.getByRole('button', { name: 'retry start', exact: true })).toBeEnabled();
		await surface(page, info, reason);
		const oldId = await page.evaluate(() => window.runtimeRecoveryFixture.status().operationId);
		await page.getByRole('button', { name: 'retry start', exact: true }).click();
		await expect(page.locator('.desktop-lifecycle-current-action')).toHaveText('Checking queued work…');
		expect(
			await page.evaluate(() => window.runtimeRecoveryFixture.status().operationId)
		).toBeGreaterThan(oldId);
		await surface(page, info, 'retry');
		await page.evaluate(() => window.runtimeRecoveryFixture.running());
		await expect(page.getByRole('button', { name: 'enter the userland' })).toBeEnabled();
	});
}

test('Stop cancels recovery, waits for cleanup and ignores late success', async ({
	page
}, info) => {
	await open(page, RECOVERY_HARNESS_SCENARIOS.autoStart);
	await expect(page.getByRole('button', { name: 'stop infra', exact: true })).toBeEnabled();
	await page.getByRole('button', { name: 'stop infra', exact: true }).click();
	await expect(page.locator('.desktop-lifecycle-current-action')).toHaveText('Shutting down local runtime processes...');
	await expect(page.getByRole('button', { name: 'start infra', exact: true })).toBeDisabled();
	await surface(page, info, 'stopping');
	await page.evaluate(() => window.runtimeRecoveryFixture.finishStop());
	await expect(page.getByRole('button', { name: 'start infra', exact: true })).toBeEnabled();
	await page.evaluate(() => window.runtimeRecoveryFixture.lateRunning());
	await expect(page.getByRole('button', { name: 'enter the userland' })).toBeDisabled();
	await surface(page, info, 'stopped');
	await page.getByRole('button', { name: 'start infra', exact: true }).click();
	await expect(page.locator('.desktop-lifecycle-current-action')).toHaveText('Checking queued work…');
});

test('standalone lifecycle drawer offers Stop during preparation', async ({ page }, info) => {
	await open(page, RECOVERY_HARNESS_SCENARIOS.drawer);
	await expect(page.getByRole('heading', { name: 'Preparing Runtime' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'open logs', exact: true })).toContainText('↗');
	await expect(page.getByRole('button', { name: 'logs', exact: true })).not.toContainText('↗');
	await expect(page.getByRole('button', { name: 'stop infra', exact: true })).toBeEnabled();
	await surface(page, info, 'standalone-drawer');
	await page.getByRole('button', { name: 'status', exact: true }).click();
	await expect(page.getByRole('button', { name: 'start', exact: true })).toBeDisabled();
	await expect(page.getByRole('button', { name: 'restart', exact: true })).toBeDisabled();
	await expect(page.getByRole('button', { name: 'stop', exact: true })).toBeEnabled();
	await surface(page, info, 'standalone-status');
	await page.getByRole('button', { name: 'lifecycle', exact: true }).click();
	await page.getByRole('button', { name: 'stop infra', exact: true }).click();
	await page.evaluate(() => window.runtimeRecoveryFixture.finishStop());
	await expect(
		page.getByText('Runtime stopped. Waiting for start command...', { exact: true })
	).toBeVisible();
});

for (const scenario of [RECOVERY_HARNESS_SCENARIOS.attached, RECOVERY_HARNESS_SCENARIOS.drawer]) {
	test(`SQLite preparation keeps Stop and manual recovery available: ${scenario}`, async ({
		page
	}, info) => {
		await open(page, scenario);
		if (scenario === RECOVERY_HARNESS_SCENARIOS.attached)
			await page.getByRole('button', { name: 'runtime', exact: true }).click();
		await page.evaluate(() => window.runtimeRecoveryFixture.sqlite());
		await expect(page.getByText('Checking market data…', { exact: true }).first()).toBeVisible();
		await expect(page.getByRole('button', { name: 'stop infra', exact: true })).toBeEnabled();
		await page.clock.fastForward(60_000);
		await surface(page, info, 'sqlite-checking');
		await page.evaluate(
			(reason) => window.runtimeRecoveryFixture.fail(reason),
			RECOVERY_FAILURE_REASONS.timedOut
		);
		await expect(page.getByRole('button', { name: 'retry start', exact: true })).toBeEnabled();
		await surface(page, info, 'sqlite-timeout');
		await page.getByRole('button', { name: 'retry start', exact: true }).click();
		await page.evaluate(() => window.runtimeRecoveryFixture.sqlite());
		await expect(page.getByText('Checking market data…', { exact: true }).first()).toBeVisible();
		await page.evaluate(() => window.runtimeRecoveryFixture.compact());
		await expect(page.getByText('Reclaiming storage…', { exact: true }).first()).toBeVisible();
		await surface(page, info, 'sqlite-compaction');
		await page.getByRole('button', { name: 'stop infra', exact: true }).click();
		await page.evaluate(() => window.runtimeRecoveryFixture.finishStop());
		if (scenario === RECOVERY_HARNESS_SCENARIOS.drawer)
			await expect(
				page.getByText('Runtime stopped. Waiting for start command...', { exact: true })
			).toBeVisible();
		else await expect(page.getByRole('button', { name: 'start infra', exact: true })).toBeEnabled();
	});
}
