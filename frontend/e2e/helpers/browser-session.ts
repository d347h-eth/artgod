import type { Page } from 'playwright/test';
import { TOKEN_MEDIA_FRAME } from '@artgod/shared/media/token-media-frame';
import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
import {
	TOKEN_MEDIA_CONTENT_SECURITY_POLICY,
	tokenMediaFrameDocument
} from '../../../backend/src/http/common/userland-content-security';
import { fixtureBrowserSession } from '../../src/lib/e2e/browser-session-fixtures';

/** Stand in for the gateway on fixture-only Vite servers, using the actual isolated renderer. */
export async function installBrowserSessionMock(
	page: Page,
	scopes: string[] = [
		RUNTIME_SECURITY.scopes.catalogRead,
		RUNTIME_SECURITY.scopes.biddingRead,
		RUNTIME_SECURITY.scopes.biddingConfigure
	]
) {
	const { routes } = RUNTIME_SECURITY;
	for (const path of [routes.session, routes.activity]) {
		await page.route(`**${path}`, (route) => {
			const status = fixtureBrowserSession(true);
			status.session!.scopes = scopes;
			return route.fulfill({ json: status });
		});
	}
	await page.route(`**${TOKEN_MEDIA_FRAME.path}`, (route) =>
		route.fulfill({
			contentType: 'text/html',
			headers: { 'content-security-policy': TOKEN_MEDIA_CONTENT_SECURITY_POLICY },
			body: tokenMediaFrameDocument()
		})
	);
}
