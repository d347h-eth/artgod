import { withQuery } from '$lib/route-paths';
import { DEPLOYER_TRANSACTIONS } from './mathcastles-transactions';

export const MATHCASTLES_BURST_PARAM = 'burst';

// The first nonce and the sequence of actions identify an inclusive run of transactions.
function step(label: string, first: number, actions = [label]) {
	return {
		label,
		actions,
		transactions: DEPLOYER_TRANSACTIONS.slice(first, first + actions.length)
	};
}

function pair(label: string, first: number) {
	return step(label, first, [label, label + ' proxy']);
}

function upgrade(label: string, first: number) {
	return step(label, first, [label, 'Upgrade proxy']);
}

function chunks(library: string, first: number, count: number) {
	return step(
		'Upload ' + library,
		first,
		Array.from({ length: count }, (_, i) => 'Chunk ' + (i + 1))
	);
}

const stories = [
	{
		name: 'Terraforms',
		title: 'Parcel #1 starts in a daydream',
		story:
			'Before anyone could draw on a parcel, the deployer put the terrain generator, color zones and character sets on Ethereum. Fourteen font uploads followed. The deployer then redeemed a mintpass for Terraforms #1, setting its mode to Origin Daydream. Two years later, the deployer would switch on its antenna.',
		steps: [
			step('Terrain, zones, characters and rendering', 0, [
				'Perlin noise',
				'Augmentations',
				'Zones',
				'Characters',
				'SVG renderer',
				'Parcel data'
			]),
			step('Terraforms', 6),
			step(
				'Upload fonts',
				7,
				Array.from({ length: 14 }, (_, i) => 'Font ' + i)
			),
			step('Assign mintpasses to 180 addresses', 21),
			step('Redeem mintpass for #1', 22),
			step('Send 0.01 ETH', 23),
			step('Transfer contract ownership', 24),
			step('Send ETH to the new owner', 25, ['Send 0.01 ETH', 'Send 0.1 ETH', 'Send 4.63 ETH'])
		]
	},
	{
		name: 'p5.js + three.js',
		title: 'Two libraries, 63 uploads',
		story:
			'To celebrate Ethereum’s Merge and the studio’s first anniversary, Mathcastles put two creative coding libraries in Ethereum’s storage. They uploaded p5.js in 37 chunks and three.js in 26. Other artists can retrieve either library by name and build it into their own work without relying on a web host.',
		posts: {
			author: '@mathcastles',
			links: [
				{
					label: 'Art supplies for Runtime Art',
					href: 'https://x.com/mathcastles/status/1570675435285151744'
				}
			]
		},
		steps: [
			step('LibraryStorage v1.0', 28),
			step('LibraryStorage proxy', 29),
			chunks('p5.js 1.4.2', 30, 37),
			chunks('three.js 0.144.0', 67, 26)
		]
	},
	{
		name: 'ZERO',
		title: 'A drawing no one can see',
		story:
			'With ZERO, an artist can use a zero-knowledge proof (zk-SNARK) to show that a line lies within a chosen area of a drawing while keeping the drawing private. In October 2023, Mathcastles exhibited “zero glimpse sunflower one (for unit)” in Unit London’s Uncomputer show. Its opening text lists three of these five contracts, including the one that minted the 13 Protoforms.',
		posts: {
			author: '@mathcastles',
			links: [
				{ label: 'Introducing ZERO', href: 'https://x.com/mathcastles/status/1600088927737503744' },
				{
					label: 'zero glimpse sunflower one',
					href: 'https://x.com/mathcastles/status/1709667913374777752'
				}
			]
		},
		steps: [
			step('Original token implementation', 93),
			step('Future ZERO proxy', 94),
			step('Second implementation and proxy', 95, ['Implementation', 'Proxy']),
			step('Third contract in the exhibition text', 97)
		]
	},
	{
		name: 'ZERO · mint',
		title: 'Thirteen Protoforms, one vault',
		story:
			'Twenty-five days after announcing ZERO, Mathcastles minted all 13 Protoforms to ZeroVault, one transaction at a time. Each token carried its own number in the metadata, yet all 13 displayed the same pre-reveal image.',
		steps: [
			step('ZeroVault', 98),
			step('Vault proxy', 99),
			step('Zero_V2', 100),
			step('Upgrade and name ZERO by Mathcastles', 101),
			step(
				'Mint Protoforms to the vault',
				102,
				Array.from({ length: 13 }, (_, i) => 'Protoform #' + (i + 1))
			)
		]
	},
	{
		name: 'Terraforms V1 + V2',
		title: 'An antenna for parcel #1',
		story:
			'Mathcastles deployed two new ways to render the original parcels. V2 added the Beacon, which lets a parcel receive changing broadcasts. The deployer switched on the antenna for #1 and, 72 seconds later, selected renderer 2 for that parcel. Its token number and collection stayed the same.',
		steps: [
			step('V1 helpers, SVG, metadata and data', 115, [
				'Helpers',
				'Helpers proxy',
				'SVG',
				'SVG proxy',
				'Metadata',
				'Metadata proxy',
				'Parcel data',
				'Parcel data proxy'
			]),
			step('Connect the V1 renderer', 123),
			step('V2 helpers and SVG', 124, ['Helpers', 'Helpers proxy', 'SVG', 'SVG proxy']),
			step('Beacon v2.0', 128),
			step('Beacon proxy', 129),
			step('V2 metadata and data', 130, [
				'Metadata',
				'Metadata proxy',
				'Parcel data',
				'Parcel data proxy'
			]),
			step('Connect the V2 renderer', 134),
			step('Turn on the antenna for #1', 135),
			step('Select renderer 2 for #1', 136)
		]
	},
	{
		name: 'Angelus',
		title: 'A price hidden in a painting',
		story:
			'Mathcastles encoded the price of Angelus, a one-of-one artwork, in a 32 × 32 image. A buyer can prove they know the price without revealing the image. Drawing a parallel with Monet’s paintings of Rouen Cathedral, 0x113d described this use of zero-knowledge proofs as a new form of abstraction in painting.',
		posts: {
			author: '@0x113d',
			links: [
				{ label: 'On painting', href: 'https://x.com/0x113d/status/1741307235052007610' },
				{ label: 'Deployment note', href: 'https://x.com/0x113d/status/1740955182949921081' }
			]
		},
		steps: [
			step('Price verifier', 137),
			step('Proxy administrator and price proxy', 138, [
				'Proxy administrator',
				'Price verifier proxy'
			]),
			pair('Purchase verifier', 140),
			pair('Image verifier', 142),
			pair('Reveal verifier', 144),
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
		name: 'OP airdrop',
		title: 'Optimism’s airdrop for creators',
		story:
			'The deployer sent the claimed OP to a second address, which swapped it for USDC on Optimism and bridged the proceeds to Ethereum.',
		steps: [step('Fund the deployer on Optimism', 151), step('Send ETH to the OP recipient', 152)]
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
			upgrade('V2.1 metadata renderer', 155),
			upgrade('V1.1 helpers', 157),
			upgrade('V1.1 SVG', 159),
			upgrade('V1.1 metadata renderer', 161),
			upgrade('V1.1 parcel data', 163),
			upgrade('V2.1 Beacon', 165)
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
	// Keep links to either event working when two entries are combined.
	return (
		MATHCASTLES_BURSTS.find((burst) => burst.date === date || burst.endDate === date) ??
		MATHCASTLES_BURSTS[0]
	);
}

export function burstHref(url: URL, date: string): string {
	const query = new URLSearchParams(url.searchParams);
	query.set(MATHCASTLES_BURST_PARAM, date);
	return withQuery(url.pathname, query);
}
