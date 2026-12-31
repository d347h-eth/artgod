import { get } from 'svelte/store';
import { describe, expect, it, vi } from 'vitest';
import { fixtureNativeSession, SESSION_HARNESS } from '$lib/e2e/browser-session-fixtures';
import { createAdminBrowserTrust, installsTrust } from './admin-browser-trust';

describe('Admin browser trust', () => {
	it('shares the initial inspection and keeps the warning until a full status clears it', async () => {
		const initial = fixtureNativeSession();
		initial.runtimeError = SESSION_HARNESS.renewalWarning;
		const status = vi.fn(async () => initial);
		const browser = createAdminBrowserTrust({ status });
		await Promise.all([browser.read(), browser.read()]);
		expect(status).toHaveBeenCalledOnce();
		const { trust } = fixtureNativeSession();
		trust.targets[0].enrolled = true;
		await browser.mutate(async () => trust);
		expect(get(browser).status).toMatchObject({ trust, runtimeError: initial.runtimeError });
		const replacement = fixtureNativeSession();
		await browser.mutate(async () => replacement);
		expect(get(browser).status).toEqual(replacement);
	});

	it.each(['success', 'failure'])('ignores a stale %s after removal without losing the next read', async (outcome) => {
		const old = Promise.withResolvers<ReturnType<typeof fixtureNativeSession>>();
		const fresh = Promise.withResolvers<ReturnType<typeof fixtureNativeSession>>();
		const outdated = fixtureNativeSession();
		outdated.trust.targets[0].enrolled = true;
		const status = vi.fn().mockResolvedValueOnce(outdated).mockReturnValueOnce(old.promise)
			.mockReturnValueOnce(fresh.promise);
		const browser = createAdminBrowserTrust({ status });
		await browser.read();
		const before = browser.read();
		const removed = fixtureNativeSession();
		await browser.mutate(async () => removed.trust);
		const after = browser.read();
		if (outcome === 'success') old.resolve(outdated);
		else old.reject(new Error('Outdated check failed'));
		expect(await before).toBeUndefined();
		expect(get(browser).status?.trust).toEqual(removed.trust);
		expect(browser.read()).toBe(after);
		fresh.resolve(removed);
		expect(await after).toEqual(removed);
	});

	it('waits for a failed trust change before rechecking the store', async () => {
		const status = vi.fn(async () => fixtureNativeSession());
		const browser = createAdminBrowserTrust({ status });
		const change = browser.mutate(async () => { throw new Error('Interrupted'); });
		const refresh = browser.read();
		expect(get(browser).mutating).toBe(true);
		expect(status).not.toHaveBeenCalled();
		await expect(change).rejects.toThrow('Interrupted');
		await refresh;
		expect(status).toHaveBeenCalledOnce();
		expect(get(browser).mutating).toBe(false);
	});

	it('only offers reopening after installation, repair or an installing replacement', () => {
		expect(installsTrust('enrollTrust')).toBe(true);
		expect(installsTrust('repairTrust')).toBe(true);
		expect(installsTrust('resolveTrustConflict', true)).toBe(true);
		expect(installsTrust('resolveTrustConflict', false)).toBe(false);
		expect(installsTrust('removeTrust')).toBe(false);
		expect(installsTrust('replaceIdentity')).toBe(false);
	});
});
