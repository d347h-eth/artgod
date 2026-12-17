import { withQuery } from '$lib/route-paths';
import { DEPLOYER_TRANSACTIONS } from './mathcastles-transactions';

export const MATHCASTLES_BURST_PARAM = 'burst';

// Group repeated calls without hiding the individual transactions or counting a proxy
// and its implementation as separate projects. Ranges are inclusive sender nonces.
function step(label: string, first: number, last = first) {
	return { label, transactions: DEPLOYER_TRANSACTIONS.slice(first, last + 1) };
}

const stories = [
	{
		name: 'Terraforms',
		title: 'Parcel #1 starts in a daydream',
		story:
			'Before anyone could draw on a parcel, the deployer put the terrain generator, color zones and character sets on Ethereum. Fourteen font uploads followed. The deployer then redeemed a mintpass for Terraforms #1, setting its mode to Origin Daydream. Two years later, the deployer would switch on its antenna.',
		steps: [
			step('Terrain, zones, characters and rendering', 0, 5),
			step('Terraforms', 6),
			step('Upload fonts 0–13', 7, 20),
			step('Assign mintpasses to 180 addresses', 21),
			step('Redeem mintpass for #1', 22),
			step('Send 0.01 ETH', 23),
			step('Transfer contract ownership', 24),
			step('Send ETH to the new owner', 25, 27)
		]
	},
	{
		name: 'p5.js + three.js',
		title: 'Two libraries, 63 uploads',
		story:
			'The busiest stretch belongs to a pair of creative coding tools. Mathcastles split p5.js and three.js into strings small enough to store in separate transactions. Another contract can ask for a library by name and read the chunks back in order, without a web host.',
		steps: [
			step('LibraryStorage v1.0', 28),
			step('LibraryStorage proxy', 29),
			step('Upload p5.js 1.4.2', 30, 66),
			step('Upload three.js 0.144.0', 67, 92)
		]
	},
	{
		name: 'ZERO',
		title: 'The address that became ZERO',
		story:
			'Five contracts appeared in under two minutes. The second one is the link to ZERO. It is a proxy, an address that can keep its tokens while the code behind it changes. On New Year’s Eve the deployer pointed it at Zero_V2. The other three deployments have no confirmed project attribution here.',
		steps: [
			step('Original token implementation', 93),
			step('Future ZERO proxy', 94),
			step('Second implementation and proxy', 95, 96),
			step('Unidentified contract', 97)
		]
	},
	{
		name: 'ZERO · mint',
		title: 'Thirteen Protoforms, one vault',
		story:
			'ZERO’s first thirteen tokens went to a single contract, ZeroVault. Each mint took a separate transaction. The new renderer called the tokens Protoforms and gave them all the same pre-reveal image, with their numbers in the metadata.',
		steps: [
			step('ZeroVault', 98),
			step('Vault proxy', 99),
			step('Zero_V2', 100),
			step('Upgrade and name ZERO by Mathcastles', 101),
			step('Mint Protoforms #1–13 to the vault', 102, 114)
		]
	},
	{
		name: 'Terraforms V1 + V2',
		title: 'An antenna for parcel #1',
		story:
			'Mathcastles deployed two new ways to render the original parcels. V2 added the Beacon, which lets a parcel receive changing broadcasts. The deployer switched on the antenna for #1 and, 72 seconds later, selected renderer 2 for that parcel. Its token number and collection stayed the same.',
		steps: [
			step('V1 helpers, SVG, metadata and data', 115, 122),
			step('Connect the V1 renderer', 123),
			step('V2 helpers and SVG', 124, 127),
			step('Beacon v2.0', 128),
			step('Beacon proxy', 129),
			step('V2 metadata and data', 130, 133),
			step('Connect the V2 renderer', 134),
			step('Turn on the antenna for #1', 135),
			step('Select renderer 2 for #1', 136)
		]
	},
	{
		name: 'Angelus',
		title: 'A price hidden in an image',
		story:
			'In Angelus, the price of the artwork is encoded in a 32 × 32 image. A buyer can prove they know the price without publicly revealing the image. Four separate verifiers check proofs about the price, purchase, image and reveal. The deployer also stored the contract’s interface onchain.',
		steps: [
			step('Price verifier', 137),
			step('Proxy administrator and price proxy', 138, 139),
			step('Purchase verifier and proxy', 140, 141),
			step('Image verifier and proxy', 142, 143),
			step('Reveal verifier and proxy', 144, 145),
			step('Angelus', 146),
			step('Angelus proxy', 147),
			step('Store the interface definition', 148)
		]
	},
	{
		name: 'Linked contracts',
		title: 'Two contracts, one minute apart',
		story:
			'The second deployment includes the first contract’s address as a constructor argument. Neither has verified source on Etherscan. The link between them is visible, but their project name remains unknown.',
		steps: [step('First contract', 149), step('Second contract', 150)]
	},
	{
		name: 'Optimism bridge',
		title: 'A deposit to Optimism',
		story:
			'The deployer sent 0.02 ETH through the Optimism bridge. The deposit names the same address on the other side. This timeline follows only the Ethereum side of the trip.',
		steps: [step('Deposit 0.02 ETH', 151)]
	},
	{
		name: 'ETH transfer',
		title: 'The last send for two years',
		story:
			'A transfer of 0.1 ETH with no message was the last outgoing transaction until July 2026. The transfer alone gives no indication of its purpose.',
		steps: [step('Send 0.1 ETH', 152)]
	},
	{
		name: 'TD(R)unes',
		title: 'A shared alphabet of parts',
		story:
			'The source credits tDR × Mathcastles. A rune is assembled from up to three pieces of text, a header, a body and a footer. Two glyphs can share the same frame and swap just the middle. These two transactions deployed the storage system. Neither uploaded a glyph.',
		steps: [step('TD(R)unes', 153), step('Rune storage proxy', 154)]
	},
	{
		name: 'Terraforms V1.1 + V2.1',
		title: 'Two clocks for the Hypercastle',
		story:
			'Six upgrades landed the day before the fifth anniversary. The four V1.1 contracts set a December 2031 deadline for further upgrades. Both new metadata renderers share a longer clock. From 16:58:10 UTC on December 17, 2071 they return the image and animation directly from Ethereum, even if a web address is still set.',
		steps: [
			step('V2.1 metadata renderer and upgrade', 155, 156),
			step('V1.1 helpers and upgrade', 157, 158),
			step('V1.1 SVG and upgrade', 159, 160),
			step('V1.1 metadata renderer and upgrade', 161, 162),
			step('V1.1 parcel data and upgrade', 163, 164),
			step('V2.1 Beacon and upgrade', 165, 166)
		]
	}
];

export const MATHCASTLES_BURSTS = stories.map((story) => {
	const transactions = story.steps.flatMap((step) => step.transactions);
	return {
		...story,
		transactions,
		date: transactions[0].at.slice(0, 10),
		endDate: transactions[transactions.length - 1].at.slice(0, 10),
		deployments: transactions.filter((tx) => tx.contract).length
	};
});

export function selectedBurst(url: URL) {
	const date = url.searchParams.get(MATHCASTLES_BURST_PARAM);
	return MATHCASTLES_BURSTS.find((burst) => burst.date === date) ?? MATHCASTLES_BURSTS[0];
}

export function burstHref(url: URL, date: string): string {
	const query = new URLSearchParams(url.searchParams);
	query.set(MATHCASTLES_BURST_PARAM, date);
	return withQuery(url.pathname, query);
}
