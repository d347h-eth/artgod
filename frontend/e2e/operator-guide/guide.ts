import { fileURLToPath } from 'node:url';
import { test as base, type Locator, type Page } from 'playwright/test';
import { BOOTSTRAP_CONTRACT_CASES } from '@artgod/shared/testing/bootstrap-probe';
import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
import { FRONTEND_DEV_PROXY_PATH } from '../../src/lib/dev-server-proxy';
import { installBrowserSessionMock } from '../helpers/browser-session';

export { expect } from 'playwright/test';

const collection = BOOTSTRAP_CONTRACT_CASES.find(({ name }) => name === 'milady');
if (!collection) throw new Error('Missing Milady bootstrap fixture');
export const milady = {
	address: collection.address,
	slug: collection.name,
	count: collection.count,
	ids: [0, 1, 2],
	target: 1,
	image: (id: number) => `/guide-media/${id}.webp`,
	source: (id: number) => `https://www.miladymaker.net/milady/${id}.png`
};

/** Allow the fixture server and explicit mock responses only, including in the second tab. */
export const test = base.extend({
	page: async ({ page, context, baseURL }, use) => {
		await context.route('**/*', (route) => {
			const { origin, pathname } = new URL(route.request().url());
			if (
				origin !== baseURL ||
				Object.values(FRONTEND_DEV_PROXY_PATH).some((prefix) => pathname.startsWith(prefix))
			)
				return route.abort();
			return route.continue();
		});
		for (const id of milady.ids) {
			const path = fileURLToPath(new URL(`./milady/${id}.webp`, import.meta.url));
			for (const url of [milady.image(id), milady.source(id)]) {
				await page.route(url, (route) => route.fulfill({ path, contentType: 'image/webp' }));
			}
		}
		await installBrowserSessionMock(
			page,
			RUNTIME_SECURITY.installedScopeKeys.map((key) => RUNTIME_SECURITY.scopes[key])
		);
		await use(page);
	}
});

export async function capture(
	surface: Page | Locator,
	name: string,
	clip?: { x: number; y: number; width: number; height: number }
) {
	const path = fileURLToPath(
		new URL(`../../../docs/assets/operator-guide/${name}.png`, import.meta.url)
	);
	await surface.screenshot({ path, animations: 'disabled', scale: 'css', clip });
}
