import { describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
import type { BrowserSessionStatus } from '@artgod/shared/security/browser-session';
import { createBrowserSessionHttpPort } from './browser-session-http';
import {
	BROWSER_SESSION_PHASE,
	createBrowserSessionController,
	safeSessionReturnPath,
	type BrowserSessionPort
} from './browser-session-controller';

const origin = 'https://fixture.localhost:42710';
function status(authenticated = true): BrowserSessionStatus {
	return {
		authenticated,
		origin,
		installationId: 'fixture',
		epoch: 'epoch',
		session: authenticated
			? {
					id: 'non-secret-handle',
					scopes: [RUNTIME_SECURITY.scopes.catalogRead],
					expiresAt: '2026-09-19T18:00:00Z',
					idleExpiresAt: '2026-09-19T10:30:00Z'
				}
			: null
	};
}
function port(): BrowserSessionPort {
	return {
		status: vi.fn(async () => status()),
		pair: vi.fn(async () => ({
			challenge: 'a'.repeat(64),
			expiresAt: new Date(Date.now() + 300_000).toISOString(),
			origin,
			installationId: 'fixture',
			epoch: 'epoch'
		})),
		redeem: vi.fn(async () => status()),
		activity: vi.fn(async () => status()),
		logout: vi.fn(async () => {})
	};
}

describe('browser session lifecycle', () => {
	it('keeps a session active without sending activity when idle expiry is disabled', async () => {
		const api = port();
		const session = status();
		session.session!.idleExpiresAt = null;
		api.status = vi.fn(async () => session);
		const controller = createBrowserSessionController(api);
		await controller.refresh();
		await controller.activity();
		expect(api.activity).not.toHaveBeenCalled();
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Active);
	});
	it('does not refresh idle time during passive status polling', async () => {
		const api = port();
		const controller = createBrowserSessionController(api);
		await controller.refresh();
		await controller.refresh();
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Active);
		expect(api.activity).not.toHaveBeenCalled();
		await controller.activity();
		expect(api.activity).toHaveBeenCalledOnce();
	});
	it('ignores a stale successful status response after an API rejection', async () => {
		let resolve!: (value: BrowserSessionStatus) => void;
		const api = port();
		api.status = () =>
			new Promise((done) => {
				resolve = done;
			});
		const controller = createBrowserSessionController(api);
		const pending = controller.refresh();
		controller.lock();
		resolve(status());
		await pending;
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Locked);
	});
	it('ignores a late redemption after unmount', async () => {
		let resolve!: (value: BrowserSessionStatus) => void;
		const api = port();
		api.redeem = () =>
			new Promise((done) => {
				resolve = done;
			});
		const controller = createBrowserSessionController(api);
		await controller.pair();
		const pending = controller.refresh();
		controller.dispose();
		resolve(status());
		await pending;
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Locked);
		expect(get(controller.state).busy).toBe(false);
	});
	it('keeps code creation and redemption alive through repeated workspace rejections', async () => {
		const api = port();
		const controller = createBrowserSessionController(api);
		controller.lock();
		const create = controller.pair();
		controller.lock();
		await create;
		const code = get(controller.state).pairing?.challenge;
		expect(code).toBe('a'.repeat(64));
		const pending = controller.refresh();
		controller.lock();
		expect(get(controller.state).pairing?.challenge).toBe(code);
		expect(vi.mocked(api.redeem).mock.calls[0][1].aborted).toBe(false);
		await pending;
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Active);
	});
	it('keeps a code and transport error available across unrelated rejections', async () => {
		const api = port();
		api.redeem = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(status());
		const controller = createBrowserSessionController(api);
		await controller.pair();
		await controller.refresh();
		controller.lock();
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Unavailable);
		expect(get(controller.state).pairing?.challenge).toBe('a'.repeat(64));
		await controller.refresh();
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Active);
	});
	it('an expired click locks immediately and invalidates a pending status read', async () => {
		const stale = Promise.withResolvers<Response>();
		const fetchFn = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(Response.json(status()))
			.mockReturnValueOnce(stale.promise)
			.mockResolvedValueOnce(new Response(null, { status: 401 }));
		const controller = createBrowserSessionController(createBrowserSessionHttpPort(fetchFn));
		await controller.refresh();
		const pending = controller.refresh();
		await controller.activity();
		expect(get(controller.state)).toMatchObject({
			phase: BROWSER_SESSION_PHASE.Locked,
			error: null
		});
		stale.resolve(Response.json(status()));
		await pending;
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Locked);
	});
	it('allows immediate redemption while a superseded status read unwinds', async () => {
		const stale = Promise.withResolvers<BrowserSessionStatus>();
		const redeem = Promise.withResolvers<BrowserSessionStatus>();
		const api = port();
		api.status = vi.fn(() => stale.promise);
		api.redeem = vi.fn(() => redeem.promise);
		const controller = createBrowserSessionController(api);
		controller.lock();
		const initial = controller.refresh();
		await controller.pair();
		const attempt = controller.refresh();
		expect(api.redeem).toHaveBeenCalledOnce();
		expect(vi.mocked(api.status).mock.calls[0][0].aborted).toBe(true);
		stale.resolve(status());
		await initial;
		expect(controller.refresh()).toBe(attempt);
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Locked);
		redeem.resolve(status());
		await attempt;
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Active);
	});
	it('retains an honest recovery action after logout failure', async () => {
		const api = port();
		api.logout = vi.fn(async () => {
			throw new Error('internal diagnostic');
		});
		const controller = createBrowserSessionController(api);
		await controller.refresh();
		await controller.logout();
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Active);
		expect(get(controller.state).error).toContain('revoke it in ArtGod Admin');
		expect(get(controller.state).error).not.toContain('internal diagnostic');
	});
	it('does not claim that an unreachable authority renewed a session', async () => {
		const api = port();
		api.activity = vi.fn(async () => {
			throw new Error('offline');
		});
		const controller = createBrowserSessionController(api);
		await controller.refresh();
		await controller.activity();
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Unavailable);
	});
});

describe('browser handoff', () => {
	it('keeps waiting only for its own code and stops redeeming on connection', async () => {
		const api = port();
		api.redeem = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(status());
		const controller = createBrowserSessionController(api);
		await controller.pair();
		await controller.refresh();
		expect(get(controller.state).pairing?.challenge).toBe('a'.repeat(64));
		await controller.refresh();
		await controller.refresh();
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Active);
		expect(api.redeem).toHaveBeenCalledTimes(2);
		expect(api.redeem).toHaveBeenCalledWith('a'.repeat(64), expect.any(AbortSignal));
		expect(api.activity).not.toHaveBeenCalled();
	});
	it('checks the session after a lost reply instead of minting a second grant', async () => {
		const api = port();
		api.redeem = vi.fn().mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(undefined);
		const controller = createBrowserSessionController(api);
		await controller.pair();
		await controller.refresh();
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Unavailable);
		await controller.refresh();
		expect(api.status).toHaveBeenCalledOnce();
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Active);
	});
	it('stops trying to collect a superseded code and offers a new one', async () => {
		const api = port();
		api.status = vi.fn(async () => status(false));
		api.redeem = vi.fn(async () => undefined);
		const controller = createBrowserSessionController(api);
		await controller.pair();
		await controller.refresh();
		await controller.refresh();
		expect(api.redeem).toHaveBeenCalledOnce();
		expect(get(controller.state).error).toContain('Create a new code');
		expect(get(controller.state).pairing).toBeNull();
	});
	it.each([
		'https://evil.example/',
		'//evil.example/',
		'/\\evil.example/',
		'/\nevil',
		'/connect?next=/'
	])('rejects unsafe or recursive return path %s', (value) => {
		expect(safeSessionReturnPath(value, origin)).toBe('/');
	});
	it('preserves ordinary same-origin navigation without a fragment', () => {
		expect(safeSessionReturnPath('/ethereum/collection?view=bidding#secret', origin)).toBe(
			'/ethereum/collection?view=bidding'
		);
	});
});
