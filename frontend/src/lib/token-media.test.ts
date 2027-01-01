import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTokenImageCachePublicPath } from '@artgod/shared/media/token-image-cache-paths';
import { TOKEN_MEDIA_FRAME } from '@artgod/shared/media/token-media-frame';
import { loadCachedTokenImage } from './token-media';

const path = buildTokenImageCachePublicPath('1/2/42/image.webp');

describe('installed cached-image handoff', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('only reads normalized cache paths with the current session and no redirects', async () => {
		vi.stubGlobal('location', { origin: 'https://fixture.localhost' });
		const fetch = vi.fn(
			async () => new Response('image', { headers: { 'content-type': 'image/webp' } })
		);
		vi.stubGlobal('fetch', fetch);
		const signal = new AbortController().signal;
		for (const unsafe of [
			'/api/runtime/config',
			'https://other.invalid' + path,
			path + '/../../../../../api/runtime/config',
			path + '/%2e%2e',
			path + '?view=other'
		]) {
			await expect(loadCachedTokenImage(unsafe, signal)).rejects.toThrow();
		}
		expect(fetch).not.toHaveBeenCalled();
		const image = await loadCachedTokenImage(path, signal);
		expect(image.type).toBe('image/webp');
		expect(fetch).toHaveBeenCalledWith(
			path,
			expect.objectContaining({
				mode: 'same-origin',
				credentials: 'same-origin',
				redirect: 'error',
				signal
			})
		);
	});

	it('fails closed on a non-image response and an oversized stream without a length', async () => {
		vi.stubGlobal('location', { origin: 'https://fixture.localhost' });
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(new Response('<html/>', { headers: { 'content-type': 'text/html' } }))
			.mockResolvedValueOnce(
				new Response(new Uint8Array(TOKEN_MEDIA_FRAME.maxImageBytes + 1), {
					headers: { 'content-type': 'image/webp' }
				})
			);
		vi.stubGlobal('fetch', fetch);
		const signal = new AbortController().signal;
		await expect(loadCachedTokenImage(path, signal)).rejects.toThrow('unavailable');
		await expect(loadCachedTokenImage(path, signal)).rejects.toThrow('too large');
	});
});
