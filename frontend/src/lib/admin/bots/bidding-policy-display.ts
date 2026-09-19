import type { AdminBiddingChainIdentity } from './ports';

export function formatBiddingChainIdentity(
	chain: AdminBiddingChainIdentity,
	activeChainId = chain.chainId
): string {
	return chain.chainId === activeChainId
		? `${chain.name} · chain ID #${activeChainId}`
		: `chain ID #${activeChainId}`;
}

export function formatBiddingMandateWeiAsEth(wei: string): string {
	if (!/^[0-9]+$/.test(wei)) return `${wei} wei`;
	const padded = wei.padStart(19, '0');
	const whole = padded.slice(0, -18).replace(/^0+(?=[0-9])/, '');
	const fraction = padded.slice(-18).replace(/0+$/, '');
	return fraction ? `${whole}.${fraction} WETH` : `${whole} WETH`;
}
