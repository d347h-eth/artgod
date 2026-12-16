import { describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
import type { BrowserSessionStatus } from '@artgod/shared/security/browser-session';
import {
	BROWSER_SESSION_PHASE,
	consumeBrowserAdmissionTicket,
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
			expiresAt: '2026-09-19T10:05:00Z',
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
	it('ignores a late redemption after session invalidation', async () => {
		let resolve!: (value: BrowserSessionStatus) => void;
		const api = port();
		api.redeem = () =>
			new Promise((done) => {
				resolve = done;
			});
		const controller = createBrowserSessionController(api);
		const pending = controller.redeem('fixture');
		controller.lock();
		resolve(status());
		await pending;
		expect(get(controller.state).phase).toBe(BROWSER_SESSION_PHASE.Locked);
		expect(get(controller.state).busy).toBe(false);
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
	it('erases the ticket fragment synchronously and keeps only a valid single ticket', () => {
		const replaceState = vi.fn();
		const ticket = 'a'.repeat(64);
		expect(
			consumeBrowserAdmissionTicket(
				{ hash: `#ticket=${ticket}`, pathname: '/connect', search: '' },
				{ replaceState }
			)
		).toBe(ticket);
		expect(replaceState).toHaveBeenCalledWith(null, '', '/connect');
		expect(
			consumeBrowserAdmissionTicket(
				{ hash: `#ticket=${ticket}&ticket=${ticket}`, pathname: '/connect', search: '' },
				{ replaceState }
			)
		).toBeNull();
		expect(replaceState).toHaveBeenCalledTimes(2);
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
