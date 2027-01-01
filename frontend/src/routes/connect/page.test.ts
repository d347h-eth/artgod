import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetModules();
});

describe('/connect load', () => {
	it('allows the installed Userland pairing journey', async () => {
		vi.stubEnv('VITE_FRONTEND_BUILD_TARGET', 'userland');
		const { load } = await import('./+page');
		expect(load({} as never)).toEqual({});
	});

	it.each(['web', 'admin', 'desktop', 'unknown', '', undefined])(
		'rejects the unavailable pairing route for target %s',
		async (target) => {
			vi.stubEnv('VITE_FRONTEND_BUILD_TARGET', target);
			const { load } = await import('./+page');
			expect(() => load({} as never)).toThrow(expect.objectContaining({ status: 404 }));
		}
	);
});
