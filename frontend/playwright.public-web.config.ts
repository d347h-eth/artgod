import { defineConfig } from 'playwright/test';
import { PUBLIC_WEB_FIXTURE } from '@artgod/shared/testing/public-web';
export default defineConfig({
	testDir: './e2e',
	testMatch: 'public-web.spec.ts',
	outputDir: '../tmp/public-web-playwright',
	timeout: 45000,
	fullyParallel: false,
	retries: 0,
	webServer: {
		command: 'yarn --cwd .. tsx scripts/deploy/public-web-test-server.ts',
		url: `http://127.0.0.1:${PUBLIC_WEB_FIXTURE.port}/api/runtime/config`,
		timeout: 60000,
		reuseExistingServer: false
	},
	use: {
		browserName: 'chromium',
		viewport: { width: 1440, height: 1000 },
		screenshot: 'only-on-failure',
		trace: 'retain-on-failure'
	}
});
