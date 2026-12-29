import { describe, expect, it } from 'vitest';
import { LOCAL_STORAGE_KEYS } from '$lib/local-storage-keys';
import { BrowserOperationRecovery } from './browser-operation-recovery';

describe('uncertain browser commands', () => {
	it('reuses a stored ID for reordered keys even when Unicode collation treats them as equal', async () => {
		const recovery = new BrowserOperationRecovery();
		const a = await recovery.begin('POST', '/fixture', { é: 1, 'e\u0301': 2 });
		const b = await recovery.begin('POST', '/fixture', { 'e\u0301': 2, é: 1 });
		expect(b.id).toBe(a.id);
	});
	it('reuses identity across input key order and browser reload without storing the body', async () => {
		let stored: string | null = null;
		const storage = {
			getItem: () => stored,
			setItem: (_key: string, value: string) => {
				stored = value;
			}
		};
		const first = await new BrowserOperationRecovery(storage).begin('POST', '/fixture', {
			ceiling: '1',
			label: 'private draft'
		});
		expect(first.id).toMatch(/^\d{13}_[a-f0-9-]{36}$/);
		expect(stored).not.toContain('private draft');
		expect(stored).not.toContain('ceiling');
		const reopened = new BrowserOperationRecovery(storage);
		const retry = await reopened.begin('POST', '/fixture', {
			label: 'private draft',
			ceiling: '1'
		});
		expect(retry.id).toBe(first.id);
		const changed = await reopened.begin('POST', '/fixture', {
			label: 'private draft',
			ceiling: '2'
		});
		expect(changed.id).not.toBe(first.id);
		retry.complete();
		expect(
			(await reopened.begin('POST', '/fixture', { ceiling: '1', label: 'private draft' })).id
		).not.toBe(first.id);
	});
	it('preserves old IDs from a saturated tab without blocking fresh changes', async () => {
		let stored: string | null = null;
		const storage = {
			getItem: () => stored,
			setItem: (key: string, value: string) => {
				expect(key).toBe(LOCAL_STORAGE_KEYS.pendingBrowserOperations);
				stored = value;
			}
		};
		const legacy = new BrowserOperationRecovery(storage);
		const prior = await legacy.begin('POST', '/fixture', { i: 0 });
		for (let i = 1; i < 128; i++) await legacy.begin('POST', '/fixture', { i });
		const oldEntries = JSON.parse(stored!) as Array<{ id: string; digest: string }>;
		stored = JSON.stringify(oldEntries.map(({ id, digest }) => ({ id, digest })));
		const upgraded = new BrowserOperationRecovery(storage);
		const fresh = await upgraded.begin('POST', '/fixture', { i: 128 });
		expect(fresh.retry).toBe(false);
		const reopened = new BrowserOperationRecovery(storage);
		const recovered = await reopened.begin('POST', '/fixture', { i: 0 });
		expect(recovered.id).toBe(prior.id);
		expect(recovered.retry).toBe(true);
		recovered.complete();
		expect(
			(await new BrowserOperationRecovery(storage).begin('POST', '/fixture', { i: 128 })).id
		).toBe(fresh.id);
	});

	it('keeps an undated operation created with the previous key ordering across an upgrade', async () => {
		const id = crypto.randomUUID();
		const body = { a: 1, Z: 2 };
		const input = new TextEncoder().encode(JSON.stringify(['POST', '/fixture', body]));
		const digest = Array.from(
			new Uint8Array(await crypto.subtle.digest('SHA-256', input)),
			(byte) => byte.toString(16).padStart(2, '0')
		).join('');
		const recovery = new BrowserOperationRecovery({
			getItem: () => JSON.stringify([{ id, digest, version: 2 }]),
			setItem: () => {}
		});
		expect(await recovery.begin('POST', '/fixture', body)).toMatchObject({ id, retry: true });
	});

	it('never evicts an unresolved current command to admit another', async () => {
		const recovery = new BrowserOperationRecovery();
		const first = await recovery.begin('PUT', '/fixture', { value: 'first' });
		for (let i = 1; i < 128; i++) await recovery.begin('PUT', '/fixture', { i });
		await expect(recovery.begin('PUT', '/fixture', { value: 'next' })).rejects.toThrow(
			'unconfirmed'
		);
		const retry = await recovery.begin('PUT', '/fixture', { value: 'first' });
		expect(retry.id).toBe(first.id);
		retry.complete();
		expect((await recovery.begin('PUT', '/fixture', { value: 'next' })).retry).toBe(false);
	});

	it('retains in-memory recovery when storage access fails', async () => {
		const recovery = new BrowserOperationRecovery({
			getItem() {
				throw new Error('blocked');
			},
			setItem() {
				throw new Error('blocked');
			}
		});
		expect((await recovery.begin('POST', '/fixture', {})).id).toBe(
			(await recovery.begin('POST', '/fixture', {})).id
		);
	});
});
