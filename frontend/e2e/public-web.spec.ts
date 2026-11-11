import { expect, test } from 'playwright/test';
import { PUBLIC_WEB_FIXTURE as Fixture } from '@artgod/shared/testing/public-web';
import { TEST_IDS } from '../src/lib/test-ids';
import { BID_BOOK_FILTER_LABEL } from '../src/lib/bid-book-view-models';
const origin = (hostname: string) => `http://${hostname}:${Fixture.port}`;

test('interleaved actual SSR requests preserve hostname scope and alias query state', async ({
	request
}) => {
	await Promise.all(
		Array.from({ length: 12 }, async (_, index) => {
			const site = Fixture.sites[index % 2]!;
			const response = await request.get(`${origin('127.0.0.1')}/?token_status=all`, {
				headers: { host: `${site.hostname}:${Fixture.port}` }
			});
			expect(response.status()).toBe(200);
			const body = await response.text();
			expect(body).toContain(`class="breadcrumbs-current">${site.collectionRef}</span>`);
			expect(body).not.toContain(
				`class="breadcrumbs-current">${Fixture.sites[(index + 1) % 2]!.collectionRef}</span>`
			);
		})
	);
	for (const site of Fixture.sites) {
		const alias = await request.get(
			`${origin(site.hostname)}/ethereum/${site.collectionRef}?mode=table&media_preference=disabled`,
			{ maxRedirects: 0 }
		);
		expect(alias.status()).toBe(307);
		expect(alias.headers().location).toBe('/?mode=table&media_preference=disabled');
		const other = Fixture.sites.find((value) => value !== site)!;
		expect(
			(
				await request.get(`${origin(site.hostname)}/ethereum/${other.collectionRef}`, {
					maxRedirects: 0
				})
			).status()
		).toBe(404);
		for (const path of [
			'/activity',
			'/bidding',
			'/holders',
			'/chart',
			'/blockspace',
			`/${Fixture.tokenRef}`
		]) {
			expect((await request.get(origin(site.hostname) + path)).status(), path).toBe(200);
		}
	}
	expect(
		(
			await request.get(origin('127.0.0.1') + '/', { headers: { host: 'unknown.localhost' } })
		).status()
	).toBe(404);
	expect((await request.get(origin('missing.localhost') + '/')).status()).toBe(404);
});

for (const site of Fixture.sites) {
	test(`${site.hostname} hydrates scoped browsing, media, navigation and public controls`, async ({
		page
	}, testInfo) => {
		const errors: string[] = [];
		page.on('pageerror', (error) => errors.push(error.message));
		await page.goto(`${origin(site.hostname)}/?token_status=all`);
		await page.waitForFunction(() => document.documentElement.dataset.artgodHydrated === '1');
		await expect(page.locator('.breadcrumbs-current').first()).toHaveText(site.collectionRef);
		const card = page.getByTestId(TEST_IDS.TokenCard);
		await expect(card).toHaveAttribute('data-token-id', Fixture.tokenRef);
		const image = card.locator('img').first();
		await expect(image).toBeVisible();
		const imageResponse = await page.request.get(
			new URL((await image.getAttribute('src'))!, page.url()).href
		);
		expect(await imageResponse.text()).toContain(site.collectionRef);
		expect(
			await image.evaluate(
				(element: HTMLImageElement) => element.complete && element.naturalWidth > 0
			)
		).toBe(true);
		await expect(page.getByRole('link', { name: 'customization', exact: true })).toHaveCount(0);
		await expect(page.getByTestId(TEST_IDS.BiddingPanel)).toHaveCount(0);
		await page.screenshot({
			path: testInfo.outputPath(`${site.collectionRef}-tokens.png`),
			fullPage: true
		});
		await page.getByRole('link', { name: 'offers', exact: true }).click();
		await expect(page.locator('.bid-book-meta')).toBeVisible();
		await page.screenshot({
			path: testInfo.outputPath(`${site.collectionRef}-offers.png`),
			fullPage: true
		});
		await expect(page.getByRole('group', { name: BID_BOOK_FILTER_LABEL.OwnState })).toHaveCount(0);
		await expect(page.getByTestId(TEST_IDS.BiddingPanel)).toHaveCount(0);
		expect(new URL(page.url()).hostname).toBe(site.hostname);
		await page.goto(`${origin(site.hostname)}/${Fixture.tokenRef}`);
		await expect(
			page.getByRole('heading', { name: `${site.collectionRef} #${Fixture.tokenRef}` })
		).toBeVisible();
		await expect(page.getByTestId(TEST_IDS.BiddingPanel)).toHaveCount(0);
		await page.screenshot({
			path: testInfo.outputPath(`${site.collectionRef}-token-detail.png`),
			fullPage: true
		});
		await page.locator('a[href^="/holders/"]').first().click();
		await expect(page.getByTestId(TEST_IDS.TokenCard)).toHaveAttribute(
			'data-token-id',
			Fixture.tokenRef
		);
		expect(new URL(page.url()).hostname).toBe(site.hostname);
		await page.screenshot({
			path: testInfo.outputPath(`${site.collectionRef}-owner.png`),
			fullPage: true
		});
		await page.goto(`${origin(site.hostname)}/blockspace`);
		await expect(page.locator('.breadcrumbs')).toContainText(site.collectionRef);
		await page.screenshot({
			path: testInfo.outputPath(`${site.collectionRef}-blockspace.png`),
			fullPage: true
		});
		for (const path of ['/', '/holders', '/activity?kind=transfers', '/chart']) {
			await page.goto(origin(site.hostname) + path);
			await page.waitForFunction(() => document.documentElement.dataset.artgodHydrated === '1');
			await expect(page.locator('.breadcrumbs')).toContainText(site.collectionRef);
			await page.screenshot({
				path: testInfo.outputPath(
					`${site.collectionRef}-${path.split('?')[0]!.replaceAll('/', '') || 'asks'}.png`
				),
				fullPage: true
			});
		}
		await page.goto(origin(site.hostname) + '/does-not-exist');
		await expect(page.getByRole('heading', { name: '404' })).toBeVisible();
		await page.screenshot({
			path: testInfo.outputPath(`${site.collectionRef}-missing.png`),
			fullPage: true
		});
		expect(errors).toEqual([]);
	});
}
