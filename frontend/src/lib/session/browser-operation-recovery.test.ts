import { describe, expect, it } from 'vitest';
import { BrowserOperationRecovery } from './browser-operation-recovery';

describe('uncertain browser commands', () => {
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
