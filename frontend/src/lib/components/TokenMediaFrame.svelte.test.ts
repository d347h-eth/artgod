import { describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import { TOKEN_MEDIA_FRAME } from '@artgod/shared/media/token-media-frame';

vi.mock('$lib/runtime/frontend-target', () => ({ IS_INSTALLED_USERLAND_TARGET: true }));
import TokenMediaFrame from './TokenMediaFrame.svelte';

describe('production token media frame', () => {
	it('keeps untrusted documents out of the application response and denies origin sharing', () => {
		const { body } = render(TokenMediaFrame, {
			props: {
				iframeSource: { kind: 'srcdoc', value: '<script>hostileArtwork()</script>' },
				title: 'token 101'
			}
		});
		expect(body).toContain(`src="${TOKEN_MEDIA_FRAME.path}"`);
		expect(body).toContain('sandbox="allow-scripts"');
		expect(body).toContain('referrerpolicy="no-referrer"');
		expect(body).not.toContain('hostileArtwork');
		expect(body).not.toContain('srcdoc=');
		expect(body).not.toContain('allow-same-origin');
	});
});
