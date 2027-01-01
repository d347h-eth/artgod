import { defineConfig } from 'playwright/test';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SESSION_HARNESS } from './src/lib/e2e/browser-session-fixtures';

const baseURL = SESSION_HARNESS.baseUrl;
mkdirSync(new URL('../tmp/', import.meta.url), { recursive: true });
export default defineConfig({
	testDir: './e2e',
	testMatch: 'browser-session.spec.ts',
	outputDir: mkdtempSync(fileURLToPath(new URL('../tmp/browser-session-ui-', import.meta.url))),
	timeout: 45_000,
	fullyParallel: false,
	workers: 1,
	webServer: {
		command: `yarn vite dev --host 127.0.0.1 --port ${new URL(baseURL).port} --strictPort`,
		// Exercise the shipped browser session and command policy, including /connect.
		env: { FRONTEND_BUILD_TARGET: 'userland', VITE_FRONTEND_BUILD_TARGET: 'userland' },
		url: `${baseURL}${SESSION_HARNESS.path}`,
		reuseExistingServer: false
	},
	use: { baseURL, viewport: { width: 900, height: 1100 }, trace: 'retain-on-failure' }
});
