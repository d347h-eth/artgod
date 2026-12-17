import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { BOOTSTRAP_PROBE_CONTRACTS } from './helpers/bootstrap-probe-api';
import { db, setDbPath } from '@artgod/shared/database';
import { createMigrationRunner } from '@artgod/shared/migrations';
import { COLLECTION_STANDARD } from '@artgod/shared/types';
import { COLLECTION_TOKEN_SCOPE_KIND } from '@artgod/shared/collections/token-scope';
import { SqliteBootstrapRunsRepository } from '../../backend/src/infra/bootstrap/sqlite-bootstrap-runs';
import { MetadataDomain } from '../../indexer/src/application/metadata/domain';
import { METADATA_REFRESH_REASON } from '../../indexer/src/domain/domain-jobs';
import { SqliteMetadataStore } from '../../indexer/src/infra/metadata/sqlite-metadata-store';
import { ViemTokenUriResolver } from '../../indexer/src/infra/metadata/viem-token-uri';
import { HttpMetadataFetcher } from '../../indexer/src/infra/metadata/http-fetcher';
import { expect, test } from 'playwright/test';
import {
	parseRpcEndpointConfigList,
	RPC_ENDPOINT_LIST_ENV_KEY
} from '@artgod/shared/config/rpc-endpoints';
import { API_CSRF_ROUTE_PATH } from '@artgod/shared/http/api-security';
import { buildInspectBootstrapSamplePath } from '@artgod/shared/http/bootstrap-routes';
import { BOOTSTRAP_ACTION_LABEL } from '@artgod/shared/bootstrap/operation-output';
import { readBootstrapStream } from '@artgod/shared/bootstrap/operation-stream';
import type { BootstrapSampleInspectionResponse } from '@artgod/shared/bootstrap/probe';
import { DEFAULT_IPFS_GATEWAY_ORIGIN } from '@artgod/shared/media/token-resource-uri';
import { TOKEN_METADATA_IMAGE_SOURCE_FIELD } from '@artgod/shared/media/token-metadata-image-source';
import { TOKEN_METADATA_ANIMATION_SOURCE_FIELD } from '@artgod/shared/media/token-metadata-animation-source';
import { createBootstrapLiveHttp } from '../../backend/src/testing/bootstrap-live-http';
import { BOOTSTRAP_CONTRACT_ADDRESS_SAFETY_ACKNOWLEDGEMENT } from '../src/lib/bootstrap-contract-probe';
import {
	BOOTSTRAP_PROBE_E2E_ROUTE_PATH,
	BOOTSTRAP_PROBE_E2E_CHAIN
} from '../src/lib/e2e/bootstrap-probe-fixtures';

const tokenId = '1';
const aeonMetadata = 'bafybeie63jlvjy46pnltbkkytjsi5r6fsmimvlmdmtxhyntprjhsjdrqvi/1';
const aeonImage = 'bafybeie7t5ehlwnhs5jh3r5pbqx7q2gvjpvzgm3zsftxxwrupzsaiemlpq/1.png';
const fixtureAnimation = 'QmAnimation/1.html';

// Real AEON tokenURI, with a local HTTP mirror fixture for unavailable content.
// Serve only the exact CID paths so fallback or an extra /ipfs/ cannot pass.
async function startMirror() {
	const png = await readFile(new URL('../static/favicon.png', import.meta.url));
	const mirror = createServer((req, res) => {
		switch (req.url) {
			case '/static/' + aeonMetadata:
				return res.writeHead(200, { 'Content-Type': 'application/json' }).end(
					JSON.stringify({
						image: 'ipfs://' + aeonImage,
						animation_url: 'ipfs://' + fixtureAnimation
					})
				);
			case '/static/' + aeonImage:
				return res.writeHead(200, { 'Content-Type': 'image/png' }).end(png);
			case '/static/' + fixtureAnimation:
				return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<p>Mirror fixture</p>');
			default:
				return res.writeHead(404).end();
		}
	});
	mirror.listen(0, '127.0.0.1');
	await once(mirror, 'listening');
	const bound = mirror.address();
	if (!bound || typeof bound === 'string') throw new Error('Expected a loopback port');
	return { base: 'http://127.0.0.1:' + bound.port + '/static', close: () => mirror.close() };
}

for (const gateway of [
	'https://arweave.net',
	'https://ardrive.net',
	'https://ardrive.net/raw/',
	null
]) {
	const title = gateway ? 'Amazônia #1 with ' + gateway : 'AEON #1 with a collection IPFS mirror';
	test(title, async ({ page }, info) => {
		test.setTimeout(180_000);
		const [endpoint] = parseRpcEndpointConfigList(process.env[RPC_ENDPOINT_LIST_ENV_KEY]);
		const app = await createBootstrapLiveHttp({
			rpcUrl: endpoint.url,
			ipfsGatewayOrigin: DEFAULT_IPFS_GATEWAY_ORIGIN
		});
		const mirror = gateway ? null : await startMirror();
		const address = mirror
			? BOOTSTRAP_PROBE_CONTRACTS.Aeon
			: '0xf1f036cebb4b64f138e4f57754edbceb64fb80fc';
		const slug = mirror ? 'aeon' : 'amazonia';
		const override = mirror ? mirror.base + '/' : gateway!;
		const base = override.replace(/\/$/, '');
		const { origin, hostname } = new URL(override);
		const image = base + '/' + (mirror ? aeonImage : 'J_DOWB2v2mTdcJ8O32OIvBiR-wxi0iJSbL_HXhNuyAA');
		const animation =
			base + '/' + (mirror ? fixtureAnimation : 'mAWv8hy7lbznxCVhL_xu5L7VnuXob4a8o8q-Lxwm_FU');
		try {
			await page.route('**/api/**', async (route) => {
				const req = route.request();
				const url = new URL(req.url());
				if (url.pathname === API_CSRF_ROUTE_PATH)
					return route.fulfill({ json: { token: 'local-form-test' } });
				const response = await app.inject({
					method: req.method() === 'GET' ? 'GET' : 'POST',
					url: url.pathname + url.search,
					headers: { accept: req.headers().accept, 'content-type': 'application/json' },
					payload: req.postData() ?? undefined
				});
				await route.fulfill({
					status: response.statusCode,
					contentType: String(response.headers['content-type']),
					body: response.body
				});
			});
			page.on('response', (r) => {
				if (mirror ? r.url().startsWith(base + '/') : new URL(r.url()).hostname.endsWith(hostname))
					console.log('media', r.status(), r.url(), r.headers()['content-type']);
			});
			page.on('requestfailed', (req) => {
				if (
					mirror ? req.url().startsWith(base + '/') : new URL(req.url()).hostname.endsWith(hostname)
				)
					console.log('media failure', req.url(), req.failure()?.errorText);
			});
			await page.goto(BOOTSTRAP_PROBE_E2E_ROUTE_PATH + '?opensea=disabled');
			await page
				.getByRole('checkbox', { name: BOOTSTRAP_CONTRACT_ADDRESS_SAFETY_ACKNOWLEDGEMENT })
				.check();
			await page.locator('#bootstrap-address').fill(address);
			await page.locator('#bootstrap-slug').fill(slug);
			await page.locator('#bootstrap-metadata-url').fill(override);
			await page.locator('#bootstrap-sample').fill(tokenId);
			await page.locator('#bootstrap-range-start').fill(tokenId);
			await page.locator('#bootstrap-range-count').fill('1');
			await page.locator('#bootstrap-image-field').fill(TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image);
			await page
				.locator('#bootstrap-animation-field')
				.fill(TOKEN_METADATA_ANIMATION_SOURCE_FIELD.AnimationUrl);
			const waitForInspection = () =>
				page.waitForResponse(
					(r) =>
						new URL(r.url()).pathname ===
						buildInspectBootstrapSamplePath(BOOTSTRAP_PROBE_E2E_CHAIN.slug),
					{ timeout: 120_000 }
				);
			const probe = page.getByRole('button', { name: BOOTSTRAP_ACTION_LABEL.Probe, exact: true });
			if (mirror) {
				// This mirror does not serve /ipfs/. Changing the base must allow a
				// fresh inspection without changing the Admin gateway or restarting.
				await page.locator('#bootstrap-metadata-url').fill(origin + '/ipfs/');
				const failed = waitForInspection();
				await probe.click();
				await failed;
				await expect(page.locator('#bootstrap-sample-help')).toContainText('HTTP 404');
				await page.screenshot({ path: info.outputPath('mirror-recovery.png') });
				await page.locator('#bootstrap-metadata-url').fill(override);
			}
			const inspection = waitForInspection();
			if (mirror)
				await page
					.getByRole('button', { name: BOOTSTRAP_ACTION_LABEL.Inspect, exact: true })
					.click();
			else await probe.click();
			const response = await inspection;
			const result = await readBootstrapStream<BootstrapSampleInspectionResponse>(
				new Response(await response.text()),
				(record) => console.log(record.step, record.message, record.url ?? '')
			);
			expect(result.sample.ownership?.exists).toBe(true);
			if (mirror) expect(result.sample.tokenUri).toBe('ipfs://' + aeonMetadata);
			expect(result.sample.tokenUriPayloadError).toBeNull();
			expect(JSON.parse(result.sample.tokenUriPayload!)).toMatchObject({
				image,
				animation_url: animation
			});
			const preview = page.getByLabel('Token image preview');
			await expect(preview.locator('img')).toHaveAttribute('src', image);
			await preview.scrollIntoViewIfNeeded();
			// Exercise the real worker fetch, independently of the form response.
			setDbPath(info.outputPath('worker.sqlite'));
			await createMigrationRunner().runMigrations();
			const { chainId, collectionId } =
				new SqliteBootstrapRunsRepository().upsertCollectionForBootstrap({
					chainId: result.chain.publicChainId,
					slug,
					address,
					standard: COLLECTION_STANDARD.Erc721,
					openseaSlug: null,
					tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.ExplicitTokenIds,
					explicitTokenIds: [tokenId],
					scopeStartTokenId: null,
					scopeTotalSupply: null,
					deploymentBlock: null,
					metadataUrlOverride: response.request().postDataJSON().metadataUrlOverride
				});
			const worker = new MetadataDomain({
				resolver: new ViemTokenUriResolver({ endpoints: [endpoint] }),
				store: new SqliteMetadataStore({ persistRawDebugPayloads: false }),
				fetcher: new HttpMetadataFetcher(),
				readiness: { isReady: () => true }
			});
			await worker.handleMetadataRefresh({
				chainId,
				collectionId,
				tokenId,
				reason: METADATA_REFRESH_REASON.BootstrapSnapshot,
				blockNumber: result.observation.blockNumber,
				blockHash: result.observation.blockHash,
				imageSourceField: await page.locator('#bootstrap-image-field').inputValue(),
				animationSourceField: await page.locator('#bootstrap-animation-field').inputValue()
			});
			const saved = db
				.prepare(
					'SELECT image, animation_url FROM token_metadata WHERE collection_id=? AND token_id=?'
				)
				.get(collectionId, tokenId);
			expect(saved).toEqual({ image, animation_url: animation });
			console.log('worker saved', saved);
			db.raw.close();
			await expect
				.poll(() => preview.locator('img').evaluate((el: HTMLImageElement) => el.naturalWidth), {
					timeout: 60000
				})
				.toBeGreaterThan(0);
			await page.getByRole('button', { name: 'estimate', exact: true }).click();
			await expect(page.getByLabel('Cached token image preview').locator('img')).toBeVisible({
				timeout: 60000
			});
			await page.screenshot({
				path: info.outputPath('metadata.png'),
				fullPage: true,
				timeout: 30000
			});
			// The primary gateway sometimes has no copy of this video. Verify the
			// requested URL at both gateways and the MP4 response at the mirror.
			const mediaRequest = page.waitForResponse((r) => r.url() === animation);
			const video =
				origin === 'https://ardrive.net'
					? page.waitForResponse(
							(r) =>
								new URL(r.url()).pathname === new URL(animation).pathname && r.status() !== 302,
							{ timeout: 60000 }
						)
					: null;
			await page.getByRole('button', { name: 'animation', exact: true }).click();
			await expect(preview.locator('iframe')).toHaveAttribute('src', animation);
			if (mirror) expect((await mediaRequest).status()).toBe(200);
			else expect([200, 206, 302]).toContain((await mediaRequest).status());
			if (video) {
				const response = await video;
				expect(response.ok()).toBe(true);
				expect(response.headers()['content-type']).toContain('video/mp4');
			}
		} finally {
			mirror?.close();
			await app.close();
		}
	});
}
