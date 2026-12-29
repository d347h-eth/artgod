import { describe, expect, it, vi } from 'vitest';
import {
	buildBiddingPriceTiersPath,
	buildTokenBiddingBidBookPath,
	buildTokenBiddingJobPath
} from '@artgod/shared/http/trading-routes';
import { defaultBiddingCollectionSettings } from './bidding-collection-settings';
import { emptyBiddingBidBook } from './bidding-empty-state';
import { load as collection } from '../routes/[chain_ref]/[collection_ref]/+page';
import { load as holder } from '../routes/[chain_ref]/[collection_ref]/holders/[owner_ref]/+page';
import { load as token } from '../routes/[chain_ref]/[collection_ref]/[token_ref]/+page';
import { load as publicToken } from '../routes/[token_ref=numeric]/+page';

const deployment = vi.hoisted(() => ({ public: false }));
vi.mock('$lib/runtime/public-deployment', () => ({
	get IS_PUBLIC_DEPLOYMENT() {
		return deployment.public;
	}
}));
vi.mock('$lib/runtime/backend-origin', () => ({ resolveBackendOrigin: async () => '' }));

const scope = { chainRef: 'ethereum', collectionRef: 'fixture' };
const tiers = buildBiddingPriceTiersPath(scope.chainRef, scope.collectionRef);
const job = buildTokenBiddingJobPath(scope.chainRef, scope.collectionRef, '1');
const book = buildTokenBiddingBidBookPath(scope.chainRef, scope.collectionRef, '1');
const data = {
	chain: { slug: scope.chainRef },
	collection: { slug: scope.collectionRef },
	traits: { facets: [], selected: [], selectedRanges: [] },
	tokens: { items: [{ tokenId: '1' }] },
	token: { tokenId: '1' }
};

function event(status: (path: string) => number = () => 200) {
	const url = new URL('https://artgod.localhost/ethereum/fixture/1');
	return {
		parent: async () => ({ publicCollectionScope: scope }),
		params: {
			chain_ref: scope.chainRef,
			collection_ref: scope.collectionRef,
			token_ref: '1',
			owner_ref: '0x1111111111111111111111111111111111111111'
		},
		url,
		setHeaders: vi.fn(),
		fetch: async (input: string) => {
			const path = new URL(input, url).pathname;
			const payload =
				path === tiers
					? { tiers: [{ tierId: 'one' }], settings: {} }
					: path === job
						? { job: { jobId: 'one' } }
						: path === book
							? { bidBook: { bids: [{ id: 'one' }] } }
							: path === '/api/runtime/config'
								? { bidding: {} }
								: data;
			return Response.json(payload, { status: status(path) });
		}
	};
}

describe('catalog browsing without bidding access', () => {
	it.each([
		['collection', collection],
		['holder', holder]
	] as const)('loads the %s grid when price tiers are forbidden', async (_, load) => {
		const request = event((path) => (path === tiers ? 403 : 200));
		await expect(load(request as never)).resolves.toMatchObject({
			tokens: data.tokens,
			biddingSettings: defaultBiddingCollectionSettings(),
			priceTiers: [],
			biddingAvailable: false
		});
	});

	it.each([tiers, job, book])(
		'keeps token data and clears private data when denied %s',
		async (path) => {
			await expect(
				token(event((key) => (key === path ? 403 : 200)) as never)
			).resolves.toMatchObject({
				token: data.token,
				biddingSettings: defaultBiddingCollectionSettings(),
				priceTiers: [],
				tokenBiddingJob: null,
				tokenBiddingBidBook: emptyBiddingBidBook(),
				biddingAvailable: false
			});
		}
	);

	it('does not suppress authentication, catalog or unrelated bidding errors', async () => {
		for (const status of [401, 404]) {
			await expect(
				token(event((path) => (path === job ? status : 200)) as never)
			).rejects.toMatchObject({ status });
		}
		await expect(collection(event(() => 403) as never)).rejects.toMatchObject({ status: 403 });
		await expect(
			holder(event((path) => (path === '/api/runtime/config' ? 403 : 200)) as never)
		).rejects.toMatchObject({ status: 403 });
	});
});

describe.each([
	['desktop', token],
	['public', publicToken]
] as const)('%s token return path', (mode, load) => {
	it('rejects external, parser-normalized and control-character paths', async () => {
		deployment.public = mode === 'public';
		try {
			for (const path of [
				'//elsewhere.invalid',
				'/\\elsewhere.invalid',
				'/\t/elsewhere.invalid',
				'/a/..//elsewhere.invalid',
				'/x\u007f'
			]) {
				const request = event();
				request.url.searchParams.set('returnPath', path);
				await expect(load(request as never)).resolves.toMatchObject({ backPath: null });
			}
		} finally {
			deployment.public = false;
		}
	});
	it('keeps a valid local path, query or legacy cursor', async () => {
		deployment.public = mode === 'public';
		try {
			const request = event();
			request.url.searchParams.set('returnPath', '/ethereum/fixture');
			request.url.searchParams.set('returnCursor', 'abc');
			await expect(load(request as never)).resolves.toMatchObject({
				backPath: '/ethereum/fixture',
				backQuery: 'cursor=abc'
			});
			request.url.searchParams.set('returnQuery', 'mode=table');
			await expect(load(request as never)).resolves.toMatchObject({
				backPath: '/ethereum/fixture',
				backQuery: 'mode=table'
			});
		} finally {
			deployment.public = false;
		}
	});
});
