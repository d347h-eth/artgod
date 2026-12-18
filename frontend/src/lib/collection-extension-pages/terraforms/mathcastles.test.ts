import { describe, expect, it } from 'vitest';
import { getContractAddress } from 'viem';
import { COLLECTION_MEDIA_QUERY_PARAMS } from '@artgod/shared/extensions';
import { TERRAFORMS_MAINNET_CONTRACT_ADDRESS } from '@artgod/shared/extensions/terraforms';
import { DEPLOYER_TRANSACTIONS, TERRAFORMS_DEPLOYER } from './mathcastles-transactions';
import {
	burstHref,
	MATHCASTLES_BURSTS,
	MATHCASTLES_BURST_PARAM,
	selectedBurst
} from './mathcastles';

describe('Mathcastles deployer history', () => {
	it('accounts for every sender nonce once, in chronological order, through the pinned block', () => {
		const records = MATHCASTLES_BURSTS.flatMap((burst) => burst.transactions);
		expect(records).toEqual(DEPLOYER_TRANSACTIONS);
		expect(records).toHaveLength(167);
		expect(new Set(records.map((record) => record.hash)).size).toBe(records.length);
		expect(records.filter((record) => record.contract)).toHaveLength(56);
		expect(records.some((record) => record.contract === TERRAFORMS_MAINNET_CONTRACT_ADDRESS)).toBe(
			true
		);
		for (const [i, record] of records.entries()) {
			expect(record.nonce).toBe(i);
			expect(record.hash).toMatch(/^0x[0-9a-f]{64}$/);
			expect(Date.parse(record.at)).toBeGreaterThanOrEqual(i ? Date.parse(records[i - 1].at) : 0);
			if (record.contract) {
				expect(record.contract).toBe(
					getContractAddress({ from: TERRAFORMS_DEPLOYER, nonce: BigInt(i) }).toLowerCase()
				);
			}
		}
	});

	it('opens the same airdrop entry from both original links and keeps both Ethereum records', () => {
		const url = new URL('https://artgod.test/extensions/terraforms/mathcastles');
		url.searchParams.set(MATHCASTLES_BURST_PARAM, '2024-04-10');
		const april = selectedBurst(url);
		url.searchParams.set(MATHCASTLES_BURST_PARAM, '2024-07-13');
		expect(selectedBurst(url)).toBe(april);
		expect(april.transactions.map((tx) => tx.nonce)).toEqual([151, 152]);
	});

	it('round trips every selection on the current route without dropping media preferences', () => {
		const current = new URL('https://artgod.test/extensions/terraforms/mathcastles');
		current.searchParams.set(COLLECTION_MEDIA_QUERY_PARAMS.MediaPreference, 'disabled');
		current.searchParams.set(MATHCASTLES_BURST_PARAM, 'unknown');
		expect(selectedBurst(current)).toBe(MATHCASTLES_BURSTS[0]);
		for (const burst of MATHCASTLES_BURSTS) {
			const next = new URL(burstHref(current, burst.date), current);
			expect(next.pathname).toBe(current.pathname);
			expect(next.searchParams.get(COLLECTION_MEDIA_QUERY_PARAMS.MediaPreference)).toBe('disabled');
			expect(selectedBurst(next)).toBe(burst);
		}
	});
});
