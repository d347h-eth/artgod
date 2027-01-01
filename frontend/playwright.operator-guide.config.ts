import { defineConfig } from 'playwright/test';
import browserSession from './playwright.browser-session.config';

// Use the installed Userland target and the same isolated Vite server as session tests.
export default defineConfig({
	...browserSession,
	testDir: './e2e/operator-guide',
	testMatch: '*.guide.ts',
	use: { ...browserSession.use, timezoneId: 'UTC', locale: 'en-US', serviceWorkers: 'block' }
});
