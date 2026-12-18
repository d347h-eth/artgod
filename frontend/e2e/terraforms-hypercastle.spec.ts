import { TERRAFORMS_EXTENSION_PAGE_LABELS } from '../src/lib/collection-extension-pages/terraforms/constants';
import {
	MATHCASTLES_BURSTS,
	MATHCASTLES_BURST_PARAM
} from '../src/lib/collection-extension-pages/terraforms/mathcastles';
import {
	blockExplorerTransactionHref,
	blockExplorerAddressHref
} from '../src/lib/marketplace-links';
import { writeFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page, type TestInfo } from 'playwright/test';
import { PAGINATION_QUERY_PARAMS } from '@artgod/shared/config/pagination';
import { COLLECTION_MEDIA_QUERY_PARAMS } from '@artgod/shared/extensions';
import {
	TERRAFORMS_BIOME_ATTRIBUTE_KEY,
	TERRAFORMS_EXTENSION_KEY,
	TERRAFORMS_EXTENSION_PAGE_REFS,
	TERRAFORMS_HYPERCASTLE_LEVELS,
	TERRAFORMS_LEVEL_ATTRIBUTE_KEY,
	TERRAFORMS_MODE_ATTRIBUTE_KEY,
	TERRAFORMS_MODE_ATTRIBUTE_VALUES,
	TERRAFORMS_SEED_CLASS_ATTRIBUTE_KEY,
	TERRAFORMS_SEED_CLASS_ATTRIBUTE_VALUES,
	TERRAFORMS_ZONE_ATTRIBUTE_KEY
} from '@artgod/shared/extensions/terraforms';
import { TRAIT_CATALOG_QUERY_PARAMS, TRAIT_FILTER_QUERY_PARAMS } from '@artgod/shared/types';
import type {
	ApiCollectionMediaState,
	ApiTokenAttribute,
	ApiTokenCard,
	CollectionDetailApiResponse,
	TokenPreviewApiResponse
} from '../src/lib/api-types';
import {
	applyTerraformsBiomeTokenCounts,
	buildTerraformsBiomeRows,
	buildTerraformsBiomeTokenHref,
	defaultTerraformsBiomeSortColumn,
	defaultTerraformsBiomeSortDirection,
	formatTerraformsBiomeSupplyTokenCount,
	formatTerraformsBiomeSortLabel,
	formatTerraformsBiomeTokenLabel,
	sortTerraformsBiomeRows,
	TERRAFORMS_BIOME_FONT_FAMILY_NAME,
	TERRAFORMS_BIOME_TABLE_COLUMNS,
	TERRAFORMS_BIOME_TABLE_DOM,
	TERRAFORMS_BIOME_TABLE_LABELS
} from '../src/lib/collection-extension-pages/terraforms/biomes';
import {
	formatTerraformsHypercastleOverviewLevelGuideLabel,
	resolveTerraformsHypercastleOverviewFaceClassName,
	resolveTerraformsHypercastleOverviewLayerElementId,
	resolveTerraformsHypercastleOverviewLevelGuideElementId,
	TERRAFORMS_HYPERCASTLE_OVERVIEW_BROWSER_VALUES,
	TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM,
	TERRAFORMS_HYPERCASTLE_OVERVIEW_FACE_KINDS
} from '../src/lib/collection-extension-pages/terraforms/hypercastle-overview';
import {
	TERRAFORMS_HYPERCASTLE_SECTION_DOM,
	TERRAFORMS_HYPERCASTLE_SECTION_LABELS,
	TERRAFORMS_HYPERCASTLE_SECTION_QUERY_PARAMS,
	TERRAFORMS_HYPERCASTLE_SECTIONS,
	type TerraformsHypercastleSection
} from '../src/lib/collection-extension-pages/terraforms/hypercastle-sections';
import {
	buildTerraformsHypercastleTokenHref,
	buildTerraformsOriginTokenHref,
	buildTerraformsSeedClassTokenHref,
	TERRAFORMS_HYPERCASTLE_GODMODE_TOKENS,
	TERRAFORMS_HYPERCASTLE_SEED_CLASS_DOM,
	TERRAFORMS_HYPERCASTLE_SEED_CLASS_LABELS,
	TERRAFORMS_HYPERCASTLE_SEED_CLASS_ROWS
} from '../src/lib/collection-extension-pages/terraforms/hypercastle-seed-classes';
import {
	buildTerraformsAllLevelZoneRows,
	buildTerraformsLevelZoneRows,
	buildTerraformsZoneTokenHref,
	defaultTerraformsLevelZoneSortColumn,
	defaultTerraformsLevelZoneSortDirection,
	defaultTerraformsSelectedLevelZoneSortColumn,
	defaultTerraformsSelectedLevelZoneSortDirection,
	formatTerraformsLevelZoneSortLabel,
	formatTerraformsZoneSupplyTokenCount,
	formatTerraformsZonePaletteCopyLabel,
	formatTerraformsZonePaletteCopyValue,
	formatTerraformsZoneTokenFilterLabel,
	sortTerraformsLevelZoneRows,
	TERRAFORMS_LEVEL_ZONE_PALETTE_COPY_STATES,
	TERRAFORMS_LEVEL_ZONE_SECTION_LABELS,
	TERRAFORMS_LEVEL_ZONE_SORT_DIRECTIONS,
	TERRAFORMS_LEVEL_ZONE_TABLE_COLUMNS,
	TERRAFORMS_LEVEL_ZONE_TABLE_DOM,
	type TerraformsLevelZoneRow
} from '../src/lib/collection-extension-pages/terraforms/level-zones';
import {
	formatTerraformsHypercastleSelectionQueryValue,
	formatTerraformsLevelTitle,
	TERRAFORMS_HYPERCASTLE_SELECTION_LABELS,
	TERRAFORMS_HYPERCASTLE_SELECTION_QUERY_PARAMS,
	TERRAFORMS_HYPERCASTLE_SELECTION_SCOPES,
	type TerraformsHypercastleSelection
} from '../src/lib/collection-extension-pages/terraforms/hypercastle-selection';
import {
	resolveTerraformsHypercastleSurfaceTextureGridSize,
	TERRAFORMS_HYPERCASTLE_SURFACE_TEXTURE_DOM,
	TERRAFORMS_HYPERCASTLE_SURFACE_TEXTURE_LABELS
} from '../src/lib/collection-extension-pages/terraforms/hypercastle-surface-texture';
import {
	TERRAFORMS_TRAIT_TABLE_DOM,
	TERRAFORMS_TRAIT_TABLE_SORT_DIRECTIONS
} from '../src/lib/collection-extension-pages/terraforms/trait-table';
import {
	TERRAFORMS_BIOME_CHARACTER_BAND_DOM,
	TERRAFORMS_ZONE_PALETTE_BAND_DOM
} from '../src/lib/collection-extension-pages/terraforms/trait-previews';
import { COLLECTION_PAGE_TOP_ACTIONS_DOM } from '../src/lib/components/collection-page-layout-dom';
import { buildTerraformsExtensionPageE2eData } from '../src/lib/e2e/terraforms-extension-page-fixtures';
import { TEST_IDS } from '../src/lib/test-ids';
import {
	attachDiagnosticsForTestFailure,
	captureDiagnosticsForTest,
	type PageDiagnosticsRegistry
} from './attached-app';

type ReachableLayerPoint = {
	x: number;
	y: number;
	targetClass: string;
	layerId: string;
};

type HypercastleOverviewMetrics = {
	svg: {
		width: string | null;
		height: string | null;
		levelCount: string | null;
	} | null;
	layerCount: number;
	faceCount: number;
	verticalFaceCount: number;
	topFaceCount: number;
	layerOrder: string[];
	topFillOpacity: string[];
	topStrokeOpacity: string[];
	sampleLevelTopFillColor: string[];
	sampleLevelSurfaceZoneIndex: string | null;
	sampleLevelSurfaceSeed: string | null;
	sampleLevelSurfaceBackgroundColor: string | null;
	sampleLevelSurfaceTextureGridSize: string | null;
	surfaceTextureCellCount: number;
	sampleLevelSurfaceTextureCellCount: number;
	sampleLevelSurfaceTextureCellFillColors: string[];
	surfaceKey: string | null;
	topPointerEvents: string[];
	level12SurfaceBackgroundColor: string | null;
	levelGuideCount: number;
	levelGuideLeaderCount: number;
	levelGuideLabelCount: number;
	levelGuideLeaderStrokeDashArray: string[];
	levelGuideLeaderStrokeOpacity: string[];
	levelGuideLeaderStrokeWidth: string[];
	levelGuideCutoffXs: string[];
	levelGuideLabels: string[];
	allLevelsGuideCount: number;
	allLevelsGuideLabel: string | null;
	level12ReachableTopPoint: ReachableLayerPoint | null;
};

type HypercastleLevelDetailMetrics = {
	selectedLayerAriaPressed: string | null;
	selectedGuideAriaPressed: string | null;
	selectedLayerClass: string | null;
	selectedGuideClass: string | null;
	heading: string | null;
	rowCount: number;
	rowNames: string[];
	paletteSwatchCount: number;
	paletteCopyButtonCount: number;
};

type HypercastleSampleRequest = {
	traitSummary: string;
	selectedTraits: ApiTokenAttribute[];
	tokenIds: readonly string[];
};

type HypercastleTokenFilterScope = {
	levelNumber: number | null;
	zoneName?: string | null;
};

const ACCESSIBLE_ROLES = {
	button: 'button',
	heading: 'heading',
	link: 'link'
} as const;
const BROWSER_EVENTS = {
	console: 'console',
	pageError: 'pageerror'
} as const;
const CONSOLE_MESSAGE_TYPES = {
	error: 'error'
} as const;
const DOCUMENT_READY_STATES = {
	domContentLoaded: 'domcontentloaded'
} as const;
const HYDRATION_DATASET_KEY = 'artgodHydrated';
const HYDRATION_DATASET_READY_VALUE = '1';
const CLIPBOARD_PROBE_WINDOW_KEY = '__artgodTerraformsHypercastleClipboardText';
const COLLECTION_NAV_CLASS_NAMES = {
	activeTab: 'runtime-tab-active'
} as const;
const SVG_ATTRIBUTE_NAMES = {
	class: 'class',
	fill: 'fill',
	href: 'href',
	height: 'height',
	stroke: 'stroke',
	strokeDashArray: 'stroke-dasharray',
	strokeLinecap: 'stroke-linecap',
	strokeOpacity: 'stroke-opacity',
	strokeWidth: 'stroke-width',
	title: 'title',
	width: 'width',
	fillOpacity: 'fill-opacity',
	x2: 'x2'
} as const;
const ARIA_ATTRIBUTE_NAMES = {
	label: 'aria-label',
	pressed: 'aria-pressed'
} as const;
const ARIA_ATTRIBUTE_VALUES = {
	true: 'true'
} as const;
const CSS_PROPERTY_NAMES = {
	backgroundColor: 'background-color',
	borderTopColor: 'border-top-color',
	borderTopWidth: 'border-top-width',
	color: 'color',
	opacity: 'opacity',
	pointerEvents: 'pointer-events'
} as const;
const CSS_LENGTH_VALUES = {
	ZeroPx: '0px'
} as const;
const CSS_OPACITY_VALUES = {
	Disabled: '0.45',
	Visible: '1'
} as const;
const CSS_VARIABLE_NAMES = {
	Ice: '--c-ice',
	Pink: '--c-pink'
} as const;
const TABLE_SELECTORS = {
	bodyRows: 'tbody tr',
	cells: 'td'
} as const;
const TAG_NAMES = {
	anchor: 'a',
	span: 'span',
	svg: 'svg'
} as const;
const DATA_ATTRIBUTE_NAMES = {
	testId: 'testid'
} as const;
const SCROLL_INTO_VIEW_POSITIONS = {
	center: 'center'
} as const;
const HYPERCASTLE_PREVIEW_SCALE_CONSTRAINTS = {
	maxWidthDeltaPx: 4,
	minBiomeCharacterSizePx: 30,
	minBiomeBandVerticalPaddingPx: 6,
	maxLayoutShiftPx: 1
} as const;
const TEST_ARTIFACTS = {
	pageScreenshot: {
		name: 'terraforms-hypercastle-page.png',
		contentType: 'image/png'
	},
	hoverScreenshot: {
		name: 'terraforms-hypercastle-hover-page.png',
		contentType: 'image/png'
	},
	selectedScreenshot: {
		name: 'terraforms-hypercastle-selected-level-page.png',
		contentType: 'image/png'
	},
	allLevelsScreenshot: {
		name: 'terraforms-hypercastle-all-levels-page.png',
		contentType: 'image/png'
	},
	surfaceScreenshot: {
		name: 'terraforms-hypercastle-surface-page.png',
		contentType: 'image/png'
	},
	seedClassesScreenshot: {
		name: 'terraforms-hypercastle-seed-classes-page.png',
		contentType: 'image/png'
	},
	biomeResetScreenshot: {
		name: 'terraforms-hypercastle-biome-reset-page.png',
		contentType: 'image/png'
	},
	probe: {
		name: 'terraforms-hypercastle-probe.json',
		contentType: 'application/json'
	}
} as const;
const EMPTY_ATTRIBUTE_VALUE = '';
const HYPERCASTLE_E2E_PAGE_DATA = buildTerraformsExtensionPageE2eData();
const HYPERCASTLE_E2E_COLLECTION_BASE_PATH = HYPERCASTLE_E2E_PAGE_DATA.basePath;
const HYPERCASTLE_E2E_MEDIA_MODE = HYPERCASTLE_E2E_PAGE_DATA.media.selectedMode;
const HYPERCASTLE_E2E_API_BASE_PATH = `/api/${encodeURIComponent(
	HYPERCASTLE_E2E_PAGE_DATA.chain.slug
)}/${encodeURIComponent(HYPERCASTLE_E2E_PAGE_DATA.collection.slug)}`;
const HYPERCASTLE_EXPECTED_LEVEL_COUNT = TERRAFORMS_HYPERCASTLE_LEVELS.length;
const HYPERCASTLE_EXPECTED_FACE_COUNT = HYPERCASTLE_EXPECTED_LEVEL_COUNT * 3;
const HYPERCASTLE_EXPECTED_VERTICAL_FACE_COUNT = HYPERCASTLE_EXPECTED_LEVEL_COUNT * 2;
const HYPERCASTLE_E2E_TRAIT_CATALOG_ROUTE_PATTERN = '**/api/*/*/traits/catalog*';
const HYPERCASTLE_E2E_COLLECTION_DETAIL_ROUTE_PATTERN = new RegExp(
	`${escapeRegExp(HYPERCASTLE_E2E_API_BASE_PATH)}(?:\\?.*)?$`
);
const HYPERCASTLE_E2E_TOKEN_PREVIEW_ROUTE_PATTERN = new RegExp(
	`${escapeRegExp(HYPERCASTLE_E2E_API_BASE_PATH)}/[^/]+/preview(?:\\?.*)?$`
);
const HYPERCASTLE_E2E_TRAIT_SCOPE_SEPARATOR = ':';
const HYPERCASTLE_E2E_ALL_LEVEL_SUPPLY_COUNT = 0;
const HYPERCASTLE_E2E_SELECTED_BIOME_COUNTS = {
	22: 8,
	23: 13
} as const;
const HYPERCASTLE_E2E_ORIGIN_SAMPLE_TOKEN_IDS = ['8', '83', '124', '1955', '2112'] as const;
const HYPERCASTLE_E2E_SEED_CLASS_SAMPLE_TOKEN_IDS = {
	[TERRAFORMS_SEED_CLASS_ATTRIBUTE_VALUES.XSeed]: ['9011', '9042', '9314', '9971', '9999'],
	[TERRAFORMS_SEED_CLASS_ATTRIBUTE_VALUES.YSeed]: ['9951', '9958', '9962', '9967', '9970'],
	[TERRAFORMS_SEED_CLASS_ATTRIBUTE_VALUES.Godmode]: TERRAFORMS_HYPERCASTLE_GODMODE_TOKENS.map(
		(token) => token.tokenId
	)
} as const;
const HYPERCASTLE_REACHABILITY_LEVEL_NUMBER = 12;
const HYPERCASTLE_GODMODE_PROBE_TOKEN = TERRAFORMS_HYPERCASTLE_GODMODE_TOKENS[1]!;
const HYPERCASTLE_DETAIL_LEVEL = TERRAFORMS_HYPERCASTLE_LEVELS.find(
	(level) => level.levelNumber === HYPERCASTLE_REACHABILITY_LEVEL_NUMBER
)!;
const HYPERCASTLE_TEXTURE_LEVEL_NUMBER = 14;
const HYPERCASTLE_TEXTURE_LEVEL = TERRAFORMS_HYPERCASTLE_LEVELS.find(
	(level) => level.levelNumber === HYPERCASTLE_TEXTURE_LEVEL_NUMBER
)!;
const HYPERCASTLE_MAX_SURFACE_TEXTURE_CELL_COUNT = TERRAFORMS_HYPERCASTLE_LEVELS.reduce(
	(sum, level) => sum + resolveTerraformsHypercastleSurfaceTextureGridSize(level.dimension) ** 2,
	0
);
const HYPERCASTLE_TEXTURE_LEVEL_SURFACE_TEXTURE_GRID_SIZE =
	resolveTerraformsHypercastleSurfaceTextureGridSize(HYPERCASTLE_TEXTURE_LEVEL.dimension);
const HYPERCASTLE_TEXTURE_LEVEL_MAX_SURFACE_TEXTURE_CELL_COUNT =
	HYPERCASTLE_TEXTURE_LEVEL_SURFACE_TEXTURE_GRID_SIZE ** 2;
const HYPERCASTLE_PATH = `${HYPERCASTLE_E2E_COLLECTION_BASE_PATH}/extensions/${TERRAFORMS_EXTENSION_KEY}/${TERRAFORMS_EXTENSION_PAGE_REFS.Hypercastle}`;
const HYPERCASTLE_PROBE_CONTRACT = {
	browserValues: TERRAFORMS_HYPERCASTLE_OVERVIEW_BROWSER_VALUES,
	cssProperties: CSS_PROPERTY_NAMES,
	dom: TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM,
	emptyAttributeValue: EMPTY_ATTRIBUTE_VALUE,
	faceKinds: TERRAFORMS_HYPERCASTLE_OVERVIEW_FACE_KINDS,
	reachabilityLevelNumber: String(HYPERCASTLE_REACHABILITY_LEVEL_NUMBER),
	scrollIntoViewPosition: SCROLL_INTO_VIEW_POSITIONS.center,
	faceClasses: {
		front: resolveTerraformsHypercastleOverviewFaceClassName(
			TERRAFORMS_HYPERCASTLE_OVERVIEW_FACE_KINDS.Front
		),
		side: resolveTerraformsHypercastleOverviewFaceClassName(
			TERRAFORMS_HYPERCASTLE_OVERVIEW_FACE_KINDS.Side
		),
		top: resolveTerraformsHypercastleOverviewFaceClassName(
			TERRAFORMS_HYPERCASTLE_OVERVIEW_FACE_KINDS.Top
		)
	},
	selectors: {
		overview: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.testId
		),
		svg: `${TAG_NAMES.svg}${classSelector(TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.classes.svg)}`,
		layer: classSelector(TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.classes.layer),
		face: classSelector(TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.classes.face),
		guide: classSelector(TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.classes.guide),
		guideLeader: classSelector(TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.classes.guideLeader),
		guideLabel: classSelector(TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.classes.guideLabel),
		allLevelsGuide: idSelector(TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.ids.allLevelsGuide),
		allLevelsGuideLabel: classSelector(
			TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.classes.allLevelsGuideLabel
		),
		levelDetail: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_LEVEL_ZONE_TABLE_DOM.testIds.detailPanel
		),
		levelZoneTable: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_LEVEL_ZONE_TABLE_DOM.testIds.zoneTable
		),
		biomeTable: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_BIOME_TABLE_DOM.testIds.table
		),
		biomePanel: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_BIOME_TABLE_DOM.testIds.panel
		),
		biomeCharacter: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_BIOME_CHARACTER_BAND_DOM.testIds.character
		),
		biomeColorResetButton: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_BIOME_TABLE_DOM.testIds.colorResetButton
		),
		paletteSwatch: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_ZONE_PALETTE_BAND_DOM.testIds.swatch
		),
		paletteCopyButton: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_LEVEL_ZONE_TABLE_DOM.testIds.paletteCopyButton
		),
		tableSortButton: classSelector(TERRAFORMS_TRAIT_TABLE_DOM.classes.sortButton),
		reachableLevelLayer: idSelector(
			resolveTerraformsHypercastleOverviewLayerElementId(HYPERCASTLE_REACHABILITY_LEVEL_NUMBER)
		),
		reachableLevelGuide: idSelector(
			resolveTerraformsHypercastleOverviewLevelGuideElementId(HYPERCASTLE_REACHABILITY_LEVEL_NUMBER)
		),
		surfaceTextureCell: classSelector(TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.classes.textureCell),
		surfaceRerollButton: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_HYPERCASTLE_SURFACE_TEXTURE_DOM.testIds.rerollButton
		),
		sectionTabs: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_HYPERCASTLE_SECTION_DOM.testIds.tabs
		),
		seedClasses: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_HYPERCASTLE_SEED_CLASS_DOM.testIds.root
		),
		seedClassList: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_HYPERCASTLE_SEED_CLASS_DOM.testIds.seedClassList
		),
		seedClassBlock: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_HYPERCASTLE_SEED_CLASS_DOM.testIds.seedClassBlock
		),
		seedClassCharacterSets: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_HYPERCASTLE_SEED_CLASS_DOM.testIds.characterSets
		),
		seedClassSampleGrid: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_HYPERCASTLE_SEED_CLASS_DOM.testIds.sampleGrid
		),
		seedClassRerollButton: dataAttributeSelector(
			DATA_ATTRIBUTE_NAMES.testId,
			TERRAFORMS_HYPERCASTLE_SEED_CLASS_DOM.testIds.rerollButton
		),
		tokenCard: dataAttributeSelector(DATA_ATTRIBUTE_NAMES.testId, TEST_IDS.TokenCard),
		tokenPreviewTrigger: 'button[aria-label^="preview token "]',
		tokenPreviewOverlay: classSelector('token-preview-overlay'),
		tokenPreviewFrame: classSelector('token-preview-frame'),
		texturedLevelLayer: idSelector(
			resolveTerraformsHypercastleOverviewLayerElementId(HYPERCASTLE_TEXTURE_LEVEL_NUMBER)
		),
		texturedLevelGuide: idSelector(
			resolveTerraformsHypercastleOverviewLevelGuideElementId(HYPERCASTLE_TEXTURE_LEVEL_NUMBER)
		),
		texturedTopFace: `${idSelector(
			resolveTerraformsHypercastleOverviewLayerElementId(HYPERCASTLE_TEXTURE_LEVEL_NUMBER)
		)} ${classSelector(
			resolveTerraformsHypercastleOverviewFaceClassName(
				TERRAFORMS_HYPERCASTLE_OVERVIEW_FACE_KINDS.Top
			)
		)}`,
		texturedSurfaceTextureCells: `${idSelector(
			resolveTerraformsHypercastleOverviewLayerElementId(HYPERCASTLE_TEXTURE_LEVEL_NUMBER)
		)} ${classSelector(TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.classes.textureCell)}`,
		reachableTopFace: `${idSelector(
			resolveTerraformsHypercastleOverviewLayerElementId(HYPERCASTLE_REACHABILITY_LEVEL_NUMBER)
		)} ${classSelector(
			resolveTerraformsHypercastleOverviewFaceClassName(
				TERRAFORMS_HYPERCASTLE_OVERVIEW_FACE_KINDS.Top
			)
		)}`
	},
	levelZoneTableDom: TERRAFORMS_LEVEL_ZONE_TABLE_DOM,
	ariaAttributes: ARIA_ATTRIBUTE_NAMES,
	ariaAttributeValues: ARIA_ATTRIBUTE_VALUES,
	tableSelectors: TABLE_SELECTORS,
	svgAttributes: SVG_ATTRIBUTE_NAMES
} as const;
const diagnosticsByTest: PageDiagnosticsRegistry = new Map();

test.beforeEach(async ({ page }, testInfo) => {
	captureDiagnosticsForTest(diagnosticsByTest, page, testInfo);
	await installTraitCatalogApiProbe(page);
	await installHypercastleSampleApiProbe(page);
	await installTokenPreviewApiProbe(page);
});

test.afterEach(async ({}, testInfo) => {
	await attachDiagnosticsForTestFailure(diagnosticsByTest, testInfo);
});

test('Mathcastles timeline links each burst to its onchain evidence', async ({
	page
}, testInfo) => {
	const errors = captureBrowserErrors(page);
	await page.goto(HYPERCASTLE_PATH);
	await page
		.getByRole('link', { name: TERRAFORMS_EXTENSION_PAGE_LABELS.Mathcastles, exact: true })
		.click();
	const article = page.getByRole('article');
	const timeline = page.getByRole('navigation', { name: 'Deployer timeline' });
	const [first, libraries] = MATHCASTLES_BURSTS;
	await expect(article).toHaveAccessibleName(first.title);
	await expect(timeline.getByRole('link').filter({ has: page.locator('time') })).toHaveCount(
		MATHCASTLES_BURSTS.length - 1
	);
	await expect(
		page.getByLabel('Collection sections').getByRole('link', {
			name: TERRAFORMS_EXTENSION_PAGE_LABELS.Mathcastles,
			exact: true
		})
	).toHaveCount(0);
	await page.screenshot({
		path: testInfo.outputPath('mathcastles.png'),
		fullPage: true,
		scale: 'css'
	});
	for (const burst of MATHCASTLES_BURSTS.slice(1)) {
		await timeline.getByRole('link').filter({ hasText: burst.name }).first().click();
		await expect(article).toHaveAccessibleName(burst.title);
		await expect(article.getByRole('heading', { name: burst.title })).toBeInViewport();
		expect(new URL(page.url()).searchParams.get(MATHCASTLES_BURST_PARAM)).toBe(burst.date);
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
			true
		);
		if (burst.date.slice(0, 7) !== burst.endDate.slice(0, 7)) {
			const dates = timeline.locator('[aria-current="date"] time');
			await expect(dates).toHaveCount(2);
			const [start, end] = await dates.evaluateAll((nodes) =>
				nodes.map((node) => node.getBoundingClientRect().top)
			);
			expect(end).toBe(start);
			await page.screenshot({
				path: testInfo.outputPath('month-range.png'),
				fullPage: true,
				scale: 'css'
			});
		}
		if (burst === libraries) {
			await article.getByText(libraries.steps[2].label, { exact: false }).click();
			const tx = libraries.steps[2].transactions[0];
			await expect(article.locator('a', { hasText: tx.at.slice(11, 19) })).toHaveAttribute(
				'href',
				blockExplorerTransactionHref(tx.hash)!
			);
			await expect(
				article.getByRole('link', { name: libraries.steps[0].label, exact: true })
			).toHaveAttribute('href', blockExplorerAddressHref(libraries.transactions[0].contract!)!);
			await page.screenshot({
				path: testInfo.outputPath('uploads.png'),
				fullPage: true,
				scale: 'css'
			});
		}
	}
	await page.reload();
	await expect(article).toHaveAccessibleName(MATHCASTLES_BURSTS.at(-1)!.title);
	await page.screenshot({
		path: testInfo.outputPath('upgrades.png'),
		fullPage: true,
		scale: 'css'
	});
	await page.goBack();
	await expect(article).toHaveAccessibleName(MATHCASTLES_BURSTS.at(-2)!.title);
	await page.goForward();
	await expect(article).toHaveAccessibleName(MATHCASTLES_BURSTS.at(-1)!.title);
	await page
		.getByRole('link', { name: TERRAFORMS_EXTENSION_PAGE_LABELS.Hypercastle, exact: true })
		.click();
	await expect(timeline).toHaveCount(0);
	expect(errors.pageErrors).toEqual([]);
});

test.describe('Terraforms Hypercastle overview', () => {
	test('renders the page shell and selectable overview slabs', async ({ page }, testInfo) => {
		const browserErrors = captureBrowserErrors(page);
		await installClipboardProbe(page);

		await page.goto(HYPERCASTLE_PATH, { waitUntil: DOCUMENT_READY_STATES.domContentLoaded });
		await page.waitForFunction(
			({ datasetKey, readyValue }) => document.documentElement.dataset[datasetKey] === readyValue,
			{
				datasetKey: HYDRATION_DATASET_KEY,
				readyValue: HYDRATION_DATASET_READY_VALUE
			}
		);
		await expect(
			page.getByRole(ACCESSIBLE_ROLES.link, { name: TERRAFORMS_EXTENSION_KEY })
		).toBeVisible();
		await expect(
			page.locator(classSelector(COLLECTION_NAV_CLASS_NAMES.activeTab), {
				hasText: TERRAFORMS_EXTENSION_PAGE_REFS.Hypercastle
			})
		).toBeVisible();
		await expect(page.getByPlaceholder('jump to token #/owner/.eth')).toBeVisible();
		await expect(
			page.getByRole(ACCESSIBLE_ROLES.button, { name: 'keyboard shortcuts' })
		).toBeVisible();
		const topActionsPanel = page.locator(
			classSelector(COLLECTION_PAGE_TOP_ACTIONS_DOM.classes.root)
		);
		await expect(topActionsPanel).toHaveClass(
			new RegExp(`\\b${COLLECTION_PAGE_TOP_ACTIONS_DOM.classes.stack}\\b`)
		);
		const topActionRows = topActionsPanel.locator(
			classSelector(COLLECTION_PAGE_TOP_ACTIONS_DOM.classes.row)
		);
		await expect(topActionRows).toHaveCount(2);
		const sectionActionRow = topActionRows.first();
		const rerollActionRow = topActionRows.nth(1);
		await expect(
			sectionActionRow.getByText(TERRAFORMS_HYPERCASTLE_SECTION_LABELS.Control, {
				exact: true
			})
		).toBeVisible();
		const sectionTabs = sectionActionRow.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.sectionTabs);
		await expect(sectionTabs).toHaveAttribute(
			ARIA_ATTRIBUTE_NAMES.label,
			TERRAFORMS_HYPERCASTLE_SECTION_LABELS.AriaLabel
		);
		await expect(
			sectionTabs.getByRole(ACCESSIBLE_ROLES.button, {
				name: TERRAFORMS_HYPERCASTLE_SECTION_LABELS.Structure
			})
		).toBeDisabled();
		const surfaceRerollButton = rerollActionRow.locator(
			HYPERCASTLE_PROBE_CONTRACT.selectors.surfaceRerollButton
		);
		await expect(
			sectionActionRow.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.surfaceRerollButton)
		).toHaveCount(0);
		await expect(surfaceRerollButton).toHaveAttribute(
			SVG_ATTRIBUTE_NAMES.title,
			TERRAFORMS_HYPERCASTLE_SURFACE_TEXTURE_LABELS.RerollSurfaces
		);
		await expect(surfaceRerollButton).toBeVisible();

		await sectionTabs
			.getByRole(ACCESSIBLE_ROLES.link, {
				name: TERRAFORMS_HYPERCASTLE_SECTION_LABELS.OriginsSeedClasses
			})
			.click();
		await expectHypercastleSection(page, TERRAFORMS_HYPERCASTLE_SECTIONS.OriginsSeedClasses);
		const seedClassesSection = page.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.seedClasses);
		await expect(
			seedClassesSection.getByRole(ACCESSIBLE_ROLES.heading, {
				name: TERRAFORMS_HYPERCASTLE_SEED_CLASS_LABELS.Heading
			})
		).toBeVisible();
		await expect(
			seedClassesSection.locator(
				classSelector(TERRAFORMS_HYPERCASTLE_SEED_CLASS_DOM.classes.subheading)
			)
		).toHaveText([
			TERRAFORMS_HYPERCASTLE_SEED_CLASS_LABELS.OriginsHeading,
			TERRAFORMS_HYPERCASTLE_SEED_CLASS_LABELS.SeedTraitsHeading,
			...TERRAFORMS_HYPERCASTLE_SEED_CLASS_ROWS.map((row) => row.heading)
		]);
		await expect(
			seedClassesSection.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.seedClassCharacterSets)
		).toHaveCount(2);
		await expect(
			seedClassesSection.getByRole(ACCESSIBLE_ROLES.link, {
				name: TERRAFORMS_HYPERCASTLE_SEED_CLASS_LABELS.OriginsCopyLink
			})
		).toHaveAttribute(
			SVG_ATTRIBUTE_NAMES.href,
			buildTerraformsOriginTokenHref({
				basePath: HYPERCASTLE_E2E_COLLECTION_BASE_PATH,
				mediaMode: HYPERCASTLE_E2E_MEDIA_MODE
			})
		);
		const originHref = buildTerraformsOriginTokenHref({
			basePath: HYPERCASTLE_E2E_COLLECTION_BASE_PATH,
			mediaMode: HYPERCASTLE_E2E_MEDIA_MODE
		});
		const originQuery = new URL(originHref, page.url()).searchParams;
		await expect(originQuery.getAll(TRAIT_FILTER_QUERY_PARAMS.Traits)).toEqual([
			`${TERRAFORMS_MODE_ATTRIBUTE_KEY}:${TERRAFORMS_MODE_ATTRIBUTE_VALUES.OriginDaydream}`,
			`${TERRAFORMS_MODE_ATTRIBUTE_KEY}:${TERRAFORMS_MODE_ATTRIBUTE_VALUES.OriginTerraform}`
		]);
		const originSampleGrid = seedClassesSection
			.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.seedClassSampleGrid)
			.first();
		await expect(
			originSampleGrid.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.tokenCard)
		).toHaveCount(3);
		const originRerollButton = seedClassesSection
			.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.seedClassRerollButton)
			.first();
		await expect(originRerollButton).toBeEnabled();
		await originRerollButton.click();
		await expect(
			originSampleGrid.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.tokenCard)
		).toHaveCount(3);
		const seedClassList = page.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.seedClassList);
		await expect(seedClassList).toBeVisible();
		const seedClassBlocks = seedClassList.locator(
			HYPERCASTLE_PROBE_CONTRACT.selectors.seedClassBlock
		);
		await expect(seedClassBlocks).toHaveCount(TERRAFORMS_HYPERCASTLE_SEED_CLASS_ROWS.length);
		for (const [index, row] of TERRAFORMS_HYPERCASTLE_SEED_CLASS_ROWS.entries()) {
			await expect(
				seedClassBlocks.nth(index).getByRole(ACCESSIBLE_ROLES.link, {
					name: row.summary.linkLabel
				})
			).toHaveAttribute(
				SVG_ATTRIBUTE_NAMES.href,
				buildTerraformsSeedClassTokenHref({
					basePath: HYPERCASTLE_E2E_COLLECTION_BASE_PATH,
					mediaMode: HYPERCASTLE_E2E_MEDIA_MODE,
					seedClass: row.traitValue
				})
			);
		}
		await expect(
			seedClassList.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.seedClassSampleGrid)
		).toHaveCount(TERRAFORMS_HYPERCASTLE_SEED_CLASS_ROWS.length);
		await expect(seedClassList.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.tokenCard)).toHaveCount(
			TERRAFORMS_HYPERCASTLE_SEED_CLASS_ROWS.length * 3
		);
		await expect(
			seedClassList.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.seedClassRerollButton)
		).toHaveCount(2);
		const xSeedBlock = seedClassBlocks.first();
		const xSeedRerollButton = xSeedBlock.locator(
			HYPERCASTLE_PROBE_CONTRACT.selectors.seedClassRerollButton
		);
		await expect(xSeedRerollButton).toBeEnabled();
		await xSeedRerollButton.click();
		await expect(xSeedBlock.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.tokenCard)).toHaveCount(3);
		const godmodeBlock = seedClassBlocks.nth(TERRAFORMS_HYPERCASTLE_SEED_CLASS_ROWS.length - 1);
		await expect(godmodeBlock).toContainText(
			`Only ${TERRAFORMS_HYPERCASTLE_GODMODE_TOKENS.length} parcels are Godmode, shown below`
		);
		await expect(
			godmodeBlock.getByRole(ACCESSIBLE_ROLES.link, {
				name: TERRAFORMS_SEED_CLASS_ATTRIBUTE_VALUES.Godmode
			})
		).toHaveAttribute(
			SVG_ATTRIBUTE_NAMES.href,
			buildTerraformsSeedClassTokenHref({
				basePath: HYPERCASTLE_E2E_COLLECTION_BASE_PATH,
				mediaMode: HYPERCASTLE_E2E_MEDIA_MODE,
				seedClass: TERRAFORMS_SEED_CLASS_ATTRIBUTE_VALUES.Godmode
			})
		);
		await expect(godmodeBlock.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.tokenCard)).toHaveCount(
			TERRAFORMS_HYPERCASTLE_GODMODE_TOKENS.length
		);
		await expect(
			godmodeBlock.getByRole(ACCESSIBLE_ROLES.link, {
				name: HYPERCASTLE_GODMODE_PROBE_TOKEN.tokenId
			})
		).toHaveAttribute(
			SVG_ATTRIBUTE_NAMES.href,
			buildTerraformsHypercastleTokenHref({
				basePath: HYPERCASTLE_E2E_COLLECTION_BASE_PATH,
				tokenId: HYPERCASTLE_GODMODE_PROBE_TOKEN.tokenId,
				mediaMode: HYPERCASTLE_E2E_MEDIA_MODE
			})
		);
		await godmodeBlock
			.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.tokenPreviewTrigger)
			.first()
			.click();
		await expect(
			page.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.tokenPreviewOverlay)
		).toBeVisible();
		await expect(
			page.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.tokenPreviewFrame)
		).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(
			page.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.tokenPreviewOverlay)
		).toHaveCount(0);
		await expect(surfaceRerollButton).toHaveCount(0);
		await expect(topActionRows).toHaveCount(1);
		await expect(page.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.overview)).toHaveCount(0);
		await attachPageScreenshot(page, testInfo, TEST_ARTIFACTS.seedClassesScreenshot);
		await sectionTabs
			.getByRole(ACCESSIBLE_ROLES.link, {
				name: TERRAFORMS_HYPERCASTLE_SECTION_LABELS.Structure
			})
			.click();
		await expectHypercastleSection(page, TERRAFORMS_HYPERCASTLE_SECTIONS.Structure);
		await expect(
			sectionTabs.getByRole(ACCESSIBLE_ROLES.button, {
				name: TERRAFORMS_HYPERCASTLE_SECTION_LABELS.Structure
			})
		).toBeDisabled();
		await expect(topActionRows).toHaveCount(2);
		await expect(surfaceRerollButton).toBeVisible();

		const overview = page.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.overview);
		await expect(overview.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.svg)).toBeVisible();

		const metrics = await collectHypercastleOverviewMetrics(page);
		await attachPageScreenshot(page, testInfo, TEST_ARTIFACTS.pageScreenshot);

		expect(metrics.svg?.levelCount).toBe(String(HYPERCASTLE_EXPECTED_LEVEL_COUNT));
		expect(metrics.layerCount).toBe(HYPERCASTLE_EXPECTED_LEVEL_COUNT);
		expect(metrics.faceCount).toBe(HYPERCASTLE_EXPECTED_FACE_COUNT);
		expect(metrics.verticalFaceCount).toBe(HYPERCASTLE_EXPECTED_VERTICAL_FACE_COUNT);
		expect(metrics.topFaceCount).toBe(HYPERCASTLE_EXPECTED_LEVEL_COUNT);
		expect(metrics.layerOrder).toEqual(
			TERRAFORMS_HYPERCASTLE_LEVELS.map((level) => String(level.levelNumber))
		);
		expect(metrics.topFillOpacity).toEqual([
			TERRAFORMS_HYPERCASTLE_OVERVIEW_BROWSER_VALUES.fillTransparent
		]);
		expect(metrics.topStrokeOpacity).toEqual([
			TERRAFORMS_HYPERCASTLE_OVERVIEW_BROWSER_VALUES.fillTransparent
		]);
		expect(metrics.sampleLevelTopFillColor).toEqual([
			TERRAFORMS_HYPERCASTLE_OVERVIEW_BROWSER_VALUES.fillColorTransparent
		]);
		expect(metrics.sampleLevelSurfaceZoneIndex).not.toBeNull();
		expect(metrics.sampleLevelSurfaceSeed).not.toBeNull();
		expect(metrics.sampleLevelSurfaceBackgroundColor).not.toBeNull();
		expect(metrics.sampleLevelSurfaceTextureGridSize).toBe(
			String(HYPERCASTLE_TEXTURE_LEVEL_SURFACE_TEXTURE_GRID_SIZE)
		);
		expect(metrics.surfaceTextureCellCount).toBeGreaterThan(0);
		expect(metrics.surfaceTextureCellCount).toBeLessThanOrEqual(
			HYPERCASTLE_MAX_SURFACE_TEXTURE_CELL_COUNT
		);
		expect(metrics.sampleLevelSurfaceTextureCellCount).toBeGreaterThan(0);
		expect(metrics.sampleLevelSurfaceTextureCellCount).toBeLessThanOrEqual(
			HYPERCASTLE_TEXTURE_LEVEL_MAX_SURFACE_TEXTURE_CELL_COUNT
		);
		expect(metrics.sampleLevelSurfaceTextureCellFillColors.length).toBeGreaterThan(1);
		expect(metrics.surfaceKey).toContain(String(HYPERCASTLE_TEXTURE_LEVEL_NUMBER));
		expect(metrics.topPointerEvents).toEqual([
			TERRAFORMS_HYPERCASTLE_OVERVIEW_BROWSER_VALUES.pointerEventsAll
		]);
		expect(metrics.level12SurfaceBackgroundColor).not.toBeNull();
		expect(metrics.levelGuideCount).toBe(HYPERCASTLE_EXPECTED_LEVEL_COUNT);
		expect(metrics.levelGuideLeaderCount).toBe(HYPERCASTLE_EXPECTED_LEVEL_COUNT);
		expect(metrics.levelGuideLabelCount).toBe(HYPERCASTLE_EXPECTED_LEVEL_COUNT);
		expect(metrics.levelGuideLeaderStrokeDashArray).toEqual([
			TERRAFORMS_HYPERCASTLE_OVERVIEW_BROWSER_VALUES.strokeDashArrayDashed
		]);
		expect(metrics.levelGuideLeaderStrokeOpacity).toEqual([
			TERRAFORMS_HYPERCASTLE_OVERVIEW_BROWSER_VALUES.strokeOpacityHidden
		]);
		expect(metrics.levelGuideLeaderStrokeWidth).toEqual([
			TERRAFORMS_HYPERCASTLE_OVERVIEW_BROWSER_VALUES.strokeWidthSingle
		]);
		expect(metrics.levelGuideCutoffXs).toHaveLength(1);
		expect(metrics.levelGuideLabels).toContain(
			formatTerraformsHypercastleOverviewLevelGuideLabel(HYPERCASTLE_REACHABILITY_LEVEL_NUMBER)
		);
		expect(metrics.allLevelsGuideCount).toBe(1);
		expect(metrics.allLevelsGuideLabel).toBe(TERRAFORMS_HYPERCASTLE_SELECTION_LABELS.AllLevels);
		expect(browserErrors.consoleErrors).toEqual([]);
		expect(browserErrors.pageErrors).toEqual([]);
		const surfaceKeyBeforeInitialReroll = await page
			.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.svg)
			.getAttribute(TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.attributes.surfaceKey);
		await surfaceRerollButton.click();
		await expect(page.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.svg)).not.toHaveAttribute(
			TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.attributes.surfaceKey,
			surfaceKeyBeforeInitialReroll ?? EMPTY_ATTRIBUTE_VALUE
		);

		const hoveredClassPattern = new RegExp(
			`\\b${TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.classes.layerHovered}\\b`
		);
		const guideHoveredClassPattern = new RegExp(
			`\\b${TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.classes.guideHovered}\\b`
		);
		const reachableLevelGuide = page.locator(
			HYPERCASTLE_PROBE_CONTRACT.selectors.reachableLevelGuide
		);
		const allLevelsGuide = page.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.allLevelsGuide);
		const reachableLevelLayer = page.locator(
			idSelector(
				resolveTerraformsHypercastleOverviewLayerElementId(HYPERCASTLE_REACHABILITY_LEVEL_NUMBER)
			)
		);
		const detailPanel = page.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.levelDetail);
		const zoneTable = detailPanel.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.levelZoneTable);
		const biomePanel = page.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.biomePanel);
		const biomeTable = page.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.biomeTable);

		await expect(detailPanel).toBeEmpty();
		await expect(biomePanel).toHaveCount(0);
		await allLevelsGuide.click();
		await expectHypercastleRouteSelection(page, TERRAFORMS_HYPERCASTLE_SELECTION_SCOPES.AllLevels);
		await expect(
			detailPanel.getByRole(ACCESSIBLE_ROLES.heading, {
				name: TERRAFORMS_LEVEL_ZONE_SECTION_LABELS.Zones
			})
		).toBeVisible();
		await expect(biomePanel).toBeVisible();
		await expect(
			biomePanel.getByRole(ACCESSIBLE_ROLES.heading, {
				name: TERRAFORMS_BIOME_TABLE_LABELS.Heading
			})
		).toBeVisible();
		await assertZoneTableRows(zoneTable, expectedAllLevelZoneRows(), null);
		await assertBiomeTableRows(biomeTable, expectedAllLevelBiomeRows(), {
			levelNumber: null
		});
		await assertTraitPreviewScale(zoneTable, biomeTable);
		const surfaceKeyBeforeAllLevelsReroll = await page
			.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.svg)
			.getAttribute(TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.attributes.surfaceKey);
		await expect(surfaceRerollButton).toBeVisible();
		await surfaceRerollButton.click();
		await expect(page.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.svg)).not.toHaveAttribute(
			TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.attributes.surfaceKey,
			surfaceKeyBeforeAllLevelsReroll ?? EMPTY_ATTRIBUTE_VALUE
		);
		await expectCanonicalLayerOrder(page);
		await attachPageScreenshot(page, testInfo, TEST_ARTIFACTS.allLevelsScreenshot);

		await reachableLevelGuide.hover();
		await expect(reachableLevelLayer).toHaveClass(hoveredClassPattern);
		await expect(reachableLevelGuide).toHaveClass(guideHoveredClassPattern);
		await expectCanonicalLayerOrder(page);
		await attachPageScreenshot(page, testInfo, TEST_ARTIFACTS.hoverScreenshot);

		await reachableLevelGuide.click();
		await expectHypercastleRouteSelection(page, HYPERCASTLE_REACHABILITY_LEVEL_NUMBER);
		await expectTopRenderedLayer(page, HYPERCASTLE_REACHABILITY_LEVEL_NUMBER);
		await expect(reachableLevelLayer).toHaveClass(
			new RegExp(`\\b${TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.classes.layerSelected}\\b`)
		);
		await expect(reachableLevelGuide).toHaveClass(
			new RegExp(`\\b${TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.classes.guideSelected}\\b`)
		);
		await expect(
			detailPanel.getByRole(ACCESSIBLE_ROLES.heading, {
				name: formatTerraformsLevelTitle(HYPERCASTLE_REACHABILITY_LEVEL_NUMBER)
			})
		).toBeVisible();
		await expect(zoneTable).toBeVisible();
		await expect(biomePanel).toBeVisible();
		await expect(
			detailPanel.getByRole(ACCESSIBLE_ROLES.heading, {
				name: TERRAFORMS_LEVEL_ZONE_SECTION_LABELS.Zones
			})
		).toBeVisible();
		const biomeColorResetButton = biomePanel.locator(
			HYPERCASTLE_PROBE_CONTRACT.selectors.biomeColorResetButton
		);
		await expect(biomeColorResetButton).toBeVisible();
		await expect(biomeColorResetButton).toBeDisabled();
		await assertBiomeResetButtonChrome(page, biomeColorResetButton, true);
		await assertBiomeResetButtonPlacement(biomeColorResetButton, biomeTable);
		await assertZoneTableRows(
			zoneTable,
			expectedDefaultLevelZoneRows(),
			HYPERCASTLE_REACHABILITY_LEVEL_NUMBER
		);
		await assertBiomeTableRows(biomeTable, expectedSelectedLevelBiomeRows(), {
			levelNumber: HYPERCASTLE_REACHABILITY_LEVEL_NUMBER
		});
		await assertTraitTableHeaderChrome(page, zoneTable);
		await assertTraitTableHeaderChrome(page, biomeTable);
		await biomeTable
			.getByRole(ACCESSIBLE_ROLES.button, {
				name: formatTerraformsBiomeSortLabel(TERRAFORMS_BIOME_TABLE_COLUMNS.Supply)
			})
			.click();
		await assertBiomeTableRows(
			biomeTable,
			sortTerraformsBiomeRows(
				expectedUnsortedSelectedLevelBiomeRows(),
				TERRAFORMS_BIOME_TABLE_COLUMNS.Supply,
				TERRAFORMS_TRAIT_TABLE_SORT_DIRECTIONS.Descending
			),
			{ levelNumber: HYPERCASTLE_REACHABILITY_LEVEL_NUMBER }
		);
		await biomeTable
			.getByRole(ACCESSIBLE_ROLES.button, {
				name: formatTerraformsBiomeSortLabel(TERRAFORMS_BIOME_TABLE_COLUMNS.Number)
			})
			.click();
		await assertBiomeTableRows(biomeTable, expectedSelectedLevelBiomeRows(), {
			levelNumber: HYPERCASTLE_REACHABILITY_LEVEL_NUMBER
		});
		const selectedLevelHrefBeforeTokenNavigation = page.url();
		await zoneTable
			.locator(TABLE_SELECTORS.bodyRows)
			.first()
			.locator(TAG_NAMES.anchor)
			.first()
			.click();
		await page.waitForURL((url) => url.pathname === HYPERCASTLE_E2E_COLLECTION_BASE_PATH);
		await page.goBack({ waitUntil: DOCUMENT_READY_STATES.domContentLoaded });
		await expect(page).toHaveURL(selectedLevelHrefBeforeTokenNavigation);
		await expectHypercastleRouteSelection(page, HYPERCASTLE_REACHABILITY_LEVEL_NUMBER);
		await expect(
			detailPanel.getByRole(ACCESSIBLE_ROLES.heading, {
				name: formatTerraformsLevelTitle(HYPERCASTLE_REACHABILITY_LEVEL_NUMBER)
			})
		).toBeVisible();
		const firstDefaultRow = expectedDefaultLevelZoneRows()[0]!;
		const firstCopyButton = zoneTable
			.locator(TABLE_SELECTORS.bodyRows)
			.first()
			.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.paletteCopyButton);
		await firstCopyButton.click();
		await expect(firstCopyButton).toHaveAttribute(
			SVG_ATTRIBUTE_NAMES.title,
			formatTerraformsZonePaletteCopyLabel(TERRAFORMS_LEVEL_ZONE_PALETTE_COPY_STATES.Copied)
		);
		expect(await readClipboardProbe(page)).toBe(
			formatTerraformsZonePaletteCopyValue(firstDefaultRow)
		);
		await expect(surfaceRerollButton).toBeVisible();
		await attachPageScreenshot(page, testInfo, TEST_ARTIFACTS.selectedScreenshot);

		const supplySort = zoneTable.getByRole(ACCESSIBLE_ROLES.button, {
			name: formatTerraformsLevelZoneSortLabel(TERRAFORMS_LEVEL_ZONE_TABLE_COLUMNS.Supply)
		});
		await supplySort.click();
		await assertZoneTableRows(
			zoneTable,
			sortTerraformsLevelZoneRows(
				expectedUnsortedLevelZoneRows(HYPERCASTLE_DETAIL_LEVEL),
				TERRAFORMS_LEVEL_ZONE_TABLE_COLUMNS.Supply,
				TERRAFORMS_LEVEL_ZONE_SORT_DIRECTIONS.Descending
			),
			HYPERCASTLE_REACHABILITY_LEVEL_NUMBER
		);
		await zoneTable
			.getByRole(ACCESSIBLE_ROLES.button, {
				name: formatTerraformsLevelZoneSortLabel(TERRAFORMS_LEVEL_ZONE_TABLE_COLUMNS.Name)
			})
			.click();
		await assertZoneTableRows(
			zoneTable,
			sortTerraformsLevelZoneRows(
				expectedUnsortedLevelZoneRows(HYPERCASTLE_DETAIL_LEVEL),
				TERRAFORMS_LEVEL_ZONE_TABLE_COLUMNS.Name,
				TERRAFORMS_LEVEL_ZONE_SORT_DIRECTIONS.Ascending
			),
			HYPERCASTLE_REACHABILITY_LEVEL_NUMBER
		);
		await reachableLevelGuide.click();
		await assertZoneTableRows(
			zoneTable,
			expectedDefaultLevelZoneRows(),
			HYPERCASTLE_REACHABILITY_LEVEL_NUMBER
		);

		const detailMetrics = await collectHypercastleLevelDetailMetrics(page);
		const defaultRows = expectedDefaultLevelZoneRows();
		expect(detailMetrics.selectedLayerAriaPressed).toBe(ARIA_ATTRIBUTE_VALUES.true);
		expect(detailMetrics.selectedGuideAriaPressed).toBe(ARIA_ATTRIBUTE_VALUES.true);
		expect(detailMetrics.selectedLayerClass).toContain(
			TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.classes.layerSelected
		);
		expect(detailMetrics.selectedGuideClass).toContain(
			TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.classes.guideSelected
		);
		expect(detailMetrics.heading).toBe(
			formatTerraformsLevelTitle(HYPERCASTLE_REACHABILITY_LEVEL_NUMBER)
		);
		expect(detailMetrics.rowCount).toBe(defaultRows.length);
		expect(detailMetrics.rowNames).toEqual(defaultRows.map((row) => row.name));
		expect(detailMetrics.paletteSwatchCount).toBe(
			defaultRows.reduce((sum, row) => sum + row.palette.length, 0)
		);
		expect(detailMetrics.paletteCopyButtonCount).toBe(defaultRows.length);

		const texturedLevelGuide = page.locator(
			HYPERCASTLE_PROBE_CONTRACT.selectors.texturedLevelGuide
		);
		await texturedLevelGuide.click();
		await expectTopRenderedLayer(page, HYPERCASTLE_TEXTURE_LEVEL_NUMBER);
		await expect(
			detailPanel.getByRole(ACCESSIBLE_ROLES.heading, {
				name: formatTerraformsLevelTitle(HYPERCASTLE_TEXTURE_LEVEL_NUMBER)
			})
		).toBeVisible();
		await assertZoneTableRows(
			zoneTable,
			sortTerraformsLevelZoneRows(
				expectedUnsortedLevelZoneRows(HYPERCASTLE_TEXTURE_LEVEL),
				defaultTerraformsSelectedLevelZoneSortColumn(),
				defaultTerraformsSelectedLevelZoneSortDirection()
			),
			HYPERCASTLE_TEXTURE_LEVEL_NUMBER
		);
		await expect(surfaceRerollButton).toBeVisible();
		const texturedLevelLayer = page.locator(
			HYPERCASTLE_PROBE_CONTRACT.selectors.texturedLevelLayer
		);
		const surfaceKeyBeforePaletteClick = await page
			.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.svg)
			.getAttribute(TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.attributes.surfaceKey);
		const currentZoneIndex = await texturedLevelLayer.getAttribute(
			TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.attributes.surfaceZoneIndex
		);
		const textureLevelRows = sortTerraformsLevelZoneRows(
			expectedUnsortedLevelZoneRows(HYPERCASTLE_TEXTURE_LEVEL),
			defaultTerraformsSelectedLevelZoneSortColumn(),
			defaultTerraformsSelectedLevelZoneSortDirection()
		);
		const targetRowIndex = Math.max(
			textureLevelRows.findIndex((row) => String(row.zoneIndex) !== currentZoneIndex),
			0
		);
		const targetRow = textureLevelRows[targetRowIndex]!;
		const biomeTableTopBeforePalettePreview = await resolveLocatorDocumentTop(page, biomeTable);
		await zoneTable
			.locator(TABLE_SELECTORS.bodyRows)
			.nth(targetRowIndex)
			.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.paletteSwatch)
			.first()
			.click();
		await expect(texturedLevelLayer).toHaveAttribute(
			TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.attributes.surfaceZoneIndex,
			String(targetRow.zoneIndex)
		);
		await expect(texturedLevelLayer).toHaveAttribute(
			TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.attributes.surfaceBackgroundColor,
			targetRow.palette[targetRow.palette.length - 1]!
		);
		await expect(page.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.svg)).not.toHaveAttribute(
			TERRAFORMS_HYPERCASTLE_OVERVIEW_DOM.attributes.surfaceKey,
			surfaceKeyBeforePaletteClick ?? EMPTY_ATTRIBUTE_VALUE
		);
		await expect(
			page.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.texturedTopFace)
		).toHaveAttribute(
			SVG_ATTRIBUTE_NAMES.fill,
			TERRAFORMS_HYPERCASTLE_OVERVIEW_BROWSER_VALUES.fillColorTransparent
		);
		const textureCellCount = await page
			.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.texturedSurfaceTextureCells)
			.count();
		expect(textureCellCount).toBeGreaterThan(0);
		expect(textureCellCount).toBeLessThanOrEqual(
			HYPERCASTLE_TEXTURE_LEVEL_MAX_SURFACE_TEXTURE_CELL_COUNT
		);
		const textureFillColors = await collectUniqueAttributeValues(
			page,
			HYPERCASTLE_PROBE_CONTRACT.selectors.texturedSurfaceTextureCells,
			SVG_ATTRIBUTE_NAMES.fill
		);
		expect(textureFillColors.length).toBeGreaterThan(0);
		expect(textureFillColors.every((color) => targetRow.palette.includes(color))).toBe(true);
		await assertBiomePalettePreview(page, biomeTable, targetRow.palette);
		await assertBiomeTableRows(biomeTable, expectedSelectedLevelBiomeRows(), {
			levelNumber: HYPERCASTLE_TEXTURE_LEVEL_NUMBER,
			zoneName: targetRow.name
		});
		await expect(biomeColorResetButton).toBeVisible();
		await expect(biomeColorResetButton).toBeEnabled();
		await assertBiomeResetButtonChrome(page, biomeColorResetButton, false);
		await assertBiomeResetButtonPlacement(biomeColorResetButton, biomeTable);
		await assertLocatorDocumentTopUnchanged(page, biomeTable, biomeTableTopBeforePalettePreview);
		await attachPageScreenshot(page, testInfo, TEST_ARTIFACTS.biomeResetScreenshot);
		await biomeColorResetButton.click();
		await expect(biomeColorResetButton).toBeVisible();
		await expect(biomeColorResetButton).toBeDisabled();
		await assertBiomeResetButtonChrome(page, biomeColorResetButton, true);
		await assertBiomePalettePreviewReset(page, biomeTable);
		await assertBiomeTableRows(biomeTable, expectedSelectedLevelBiomeRows(), {
			levelNumber: HYPERCASTLE_TEXTURE_LEVEL_NUMBER
		});
		await attachPageScreenshot(page, testInfo, TEST_ARTIFACTS.surfaceScreenshot);
		expect(browserErrors.consoleErrors).toEqual([]);
		expect(browserErrors.pageErrors).toEqual([]);
		await attachProbeResult(testInfo, { metrics, detailMetrics, browserErrors });
	});
});

function captureBrowserErrors(page: Page): { consoleErrors: string[]; pageErrors: string[] } {
	const consoleErrors: string[] = [];
	const pageErrors: string[] = [];
	page.on(BROWSER_EVENTS.console, (message) => {
		if (message.type() === CONSOLE_MESSAGE_TYPES.error) {
			consoleErrors.push(message.text());
		}
	});
	page.on(BROWSER_EVENTS.pageError, (error) => {
		pageErrors.push(error.stack || error.message);
	});
	return { consoleErrors, pageErrors };
}

async function attachPageScreenshot(
	page: Page,
	testInfo: TestInfo,
	artifact: { name: string; contentType: string }
): Promise<void> {
	const screenshotPath = testInfo.outputPath(artifact.name);
	await page.screenshot({ path: screenshotPath, fullPage: true });
	await testInfo.attach(artifact.name, {
		path: screenshotPath,
		contentType: artifact.contentType
	});
}

async function attachProbeResult(
	testInfo: TestInfo,
	result: {
		metrics: HypercastleOverviewMetrics;
		detailMetrics: HypercastleLevelDetailMetrics;
		browserErrors: { consoleErrors: string[]; pageErrors: string[] };
	}
): Promise<void> {
	const probePath = testInfo.outputPath(TEST_ARTIFACTS.probe.name);
	await writeFile(probePath, JSON.stringify(result, null, 2));
	await testInfo.attach(TEST_ARTIFACTS.probe.name, {
		path: probePath,
		contentType: TEST_ARTIFACTS.probe.contentType
	});
}

async function installClipboardProbe(page: Page): Promise<void> {
	await page.addInitScript((clipboardKey) => {
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: {
				writeText: async (value: string): Promise<void> => {
					(window as unknown as Record<string, string>)[clipboardKey] = value;
				}
			}
		});
	}, CLIPBOARD_PROBE_WINDOW_KEY);
}

async function readClipboardProbe(page: Page): Promise<string | undefined> {
	return page.evaluate(
		(clipboardKey) => (window as unknown as Record<string, string | undefined>)[clipboardKey],
		CLIPBOARD_PROBE_WINDOW_KEY
	);
}

async function expectHypercastleRouteSelection(
	page: Page,
	selection: TerraformsHypercastleSelection
): Promise<void> {
	await expect
		.poll(() =>
			new URL(page.url()).searchParams.get(TERRAFORMS_HYPERCASTLE_SELECTION_QUERY_PARAMS.Level)
		)
		.toBe(formatTerraformsHypercastleSelectionQueryValue(selection));
}

async function expectHypercastleSection(
	page: Page,
	section: TerraformsHypercastleSection
): Promise<void> {
	const expectedQueryValue = section === TERRAFORMS_HYPERCASTLE_SECTIONS.Structure ? null : section;
	await expect
		.poll(() =>
			new URL(page.url()).searchParams.get(TERRAFORMS_HYPERCASTLE_SECTION_QUERY_PARAMS.Section)
		)
		.toBe(expectedQueryValue);
}

async function collectHypercastleOverviewMetrics(page: Page): Promise<HypercastleOverviewMetrics> {
	return page.evaluate((contract) => {
		const uniqueAttribute = (items: Element[], name: string): string[] =>
			Array.from(
				new Set(items.map((item) => item.getAttribute(name) ?? contract.emptyAttributeValue))
			);
		const uniqueStyle = (items: Element[], name: string): string[] =>
			Array.from(new Set(items.map((item) => getComputedStyle(item).getPropertyValue(name))));
		const findReachableLayerPoint = (
			selector: string,
			levelNumber: string
		): ReachableLayerPoint | null => {
			const face = document.querySelector(selector);
			if (!(face instanceof SVGGraphicsElement)) return null;
			face.scrollIntoView({
				block: contract.scrollIntoViewPosition,
				inline: contract.scrollIntoViewPosition
			});
			const box = face.getBoundingClientRect();
			const columns = 9;
			const rows = 5;
			for (let row = 1; row < rows; row += 1) {
				for (let column = 1; column < columns; column += 1) {
					const x = box.left + (box.width * column) / columns;
					const y = box.top + (box.height * row) / rows;
					const target = document.elementFromPoint(x, y);
					const layer = target?.closest?.(contract.selectors.layer);
					if (layer?.getAttribute(contract.dom.attributes.levelNumber) === levelNumber) {
						return {
							x,
							y,
							targetClass:
								target?.getAttribute(contract.svgAttributes.class) ?? contract.emptyAttributeValue,
							layerId: layer.id
						};
					}
				}
			}
			return null;
		};
		const overview = document.querySelector(contract.selectors.overview);
		const svg = overview?.querySelector(contract.selectors.svg);
		const layers = Array.from(document.querySelectorAll(contract.selectors.layer));
		const faces = Array.from(document.querySelectorAll(contract.selectors.face));
		const guides = Array.from(document.querySelectorAll(contract.selectors.guide));
		const guideLeaders = Array.from(document.querySelectorAll(contract.selectors.guideLeader));
		const guideLabels = Array.from(document.querySelectorAll(contract.selectors.guideLabel));
		const allLevelsGuide = document.querySelector(contract.selectors.allLevelsGuide);
		const allLevelsGuideLabel = document.querySelector(contract.selectors.allLevelsGuideLabel);
		const surfaceTextureCells = Array.from(
			document.querySelectorAll(contract.selectors.surfaceTextureCell)
		);
		const verticalFaces = faces.filter(
			(face) =>
				face.classList.contains(contract.faceClasses.front) ||
				face.classList.contains(contract.faceClasses.side)
		);
		const topFaces = faces.filter((face) => face.classList.contains(contract.faceClasses.top));
		const levelTwelveLayer = document.querySelector(contract.selectors.reachableLevelLayer);
		const sampleLevelLayer = document.querySelector(contract.selectors.texturedLevelLayer);
		const levelFourteenTopFaces = Array.from(
			document.querySelectorAll(contract.selectors.texturedTopFace)
		);
		const levelFourteenTextureCells = Array.from(
			document.querySelectorAll(contract.selectors.texturedSurfaceTextureCells)
		);

		return {
			svg: svg
				? {
						width: svg.getAttribute(contract.svgAttributes.width),
						height: svg.getAttribute(contract.svgAttributes.height),
						levelCount: svg.getAttribute(contract.dom.attributes.levelCount)
					}
				: null,
			layerCount: layers.length,
			faceCount: faces.length,
			verticalFaceCount: verticalFaces.length,
			topFaceCount: topFaces.length,
			layerOrder: layers.map(
				(layer) =>
					layer.getAttribute(contract.dom.attributes.levelNumber) ?? contract.emptyAttributeValue
			),
			topFillOpacity: uniqueAttribute(topFaces, contract.svgAttributes.fillOpacity),
			topStrokeOpacity: uniqueAttribute(topFaces, contract.svgAttributes.strokeOpacity),
			sampleLevelTopFillColor: uniqueAttribute(levelFourteenTopFaces, contract.svgAttributes.fill),
			sampleLevelSurfaceZoneIndex:
				sampleLevelLayer?.getAttribute(contract.dom.attributes.surfaceZoneIndex) ?? null,
			sampleLevelSurfaceSeed:
				sampleLevelLayer?.getAttribute(contract.dom.attributes.surfaceSeed) ?? null,
			sampleLevelSurfaceBackgroundColor:
				sampleLevelLayer?.getAttribute(contract.dom.attributes.surfaceBackgroundColor) ?? null,
			sampleLevelSurfaceTextureGridSize:
				sampleLevelLayer?.getAttribute(contract.dom.attributes.surfaceTextureGridSize) ?? null,
			surfaceTextureCellCount: surfaceTextureCells.length,
			sampleLevelSurfaceTextureCellCount: levelFourteenTextureCells.length,
			sampleLevelSurfaceTextureCellFillColors: uniqueAttribute(
				levelFourteenTextureCells,
				contract.svgAttributes.fill
			),
			surfaceKey: svg?.getAttribute(contract.dom.attributes.surfaceKey) ?? null,
			topPointerEvents: uniqueStyle(topFaces, contract.cssProperties.pointerEvents),
			level12SurfaceBackgroundColor:
				levelTwelveLayer?.getAttribute(contract.dom.attributes.surfaceBackgroundColor) ?? null,
			levelGuideCount: guides.length,
			levelGuideLeaderCount: guideLeaders.length,
			levelGuideLabelCount: guideLabels.length,
			levelGuideLeaderStrokeDashArray: uniqueAttribute(
				guideLeaders,
				contract.svgAttributes.strokeDashArray
			),
			levelGuideLeaderStrokeOpacity: uniqueAttribute(
				guideLeaders,
				contract.svgAttributes.strokeOpacity
			),
			levelGuideLeaderStrokeWidth: uniqueAttribute(
				guideLeaders,
				contract.svgAttributes.strokeWidth
			),
			levelGuideCutoffXs: Array.from(
				new Set(
					guideLeaders.map(
						(leader) =>
							leader.getAttribute(contract.svgAttributes.x2) ?? contract.emptyAttributeValue
					)
				)
			),
			levelGuideLabels: guideLabels.map(
				(label) => label.textContent ?? contract.emptyAttributeValue
			),
			allLevelsGuideCount: allLevelsGuide ? 1 : 0,
			allLevelsGuideLabel: allLevelsGuideLabel?.textContent ?? null,
			level12ReachableTopPoint: findReachableLayerPoint(
				contract.selectors.reachableTopFace,
				contract.reachabilityLevelNumber
			)
		};
	}, HYPERCASTLE_PROBE_CONTRACT);
}

async function collectHypercastleLevelDetailMetrics(
	page: Page
): Promise<HypercastleLevelDetailMetrics> {
	return page.evaluate((contract) => {
		const classSelector = (className: string): string => `.${className}`;
		const selectedLayer = document.querySelector(contract.selectors.reachableLevelLayer);
		const selectedGuide = document.querySelector(contract.selectors.reachableLevelGuide);
		const panel = document.querySelector(contract.selectors.levelDetail);
		const table = panel?.querySelector(contract.selectors.levelZoneTable);
		const heading = panel?.querySelector(
			classSelector(contract.levelZoneTableDom.classes.detailHeading)
		);
		const rows = Array.from(table?.querySelectorAll(contract.tableSelectors.bodyRows) ?? []);
		const rowCells = rows.map((row) =>
			Array.from(row.querySelectorAll(contract.tableSelectors.cells))
		);

		return {
			selectedLayerAriaPressed:
				selectedLayer?.getAttribute(contract.ariaAttributes.pressed) ?? null,
			selectedGuideAriaPressed:
				selectedGuide?.getAttribute(contract.ariaAttributes.pressed) ?? null,
			selectedLayerClass: selectedLayer?.getAttribute(contract.svgAttributes.class) ?? null,
			selectedGuideClass: selectedGuide?.getAttribute(contract.svgAttributes.class) ?? null,
			heading: heading?.textContent ?? null,
			rowCount: rows.length,
			rowNames: rowCells.map((cells) => cells[0]?.textContent ?? contract.emptyAttributeValue),
			paletteSwatchCount: table?.querySelectorAll(contract.selectors.paletteSwatch).length ?? 0,
			paletteCopyButtonCount:
				table?.querySelectorAll(contract.selectors.paletteCopyButton).length ?? 0
		};
	}, HYPERCASTLE_PROBE_CONTRACT);
}

async function assertZoneTableRows(
	zoneTable: Locator,
	expectedRows: readonly TerraformsLevelZoneRow[],
	levelNumber: number | null
): Promise<void> {
	const rows = zoneTable.locator(TABLE_SELECTORS.bodyRows);
	await expect(rows).toHaveCount(expectedRows.length);
	for (const [index, row] of expectedRows.entries()) {
		const cells = rows.nth(index).locator(TABLE_SELECTORS.cells);
		await expect(cells.nth(0)).toHaveText(row.name);
		await expect(cells.nth(0).locator(TAG_NAMES.anchor)).toHaveAttribute(
			SVG_ATTRIBUTE_NAMES.href,
			buildTerraformsZoneTokenHref({
				basePath: HYPERCASTLE_E2E_COLLECTION_BASE_PATH,
				mediaMode: HYPERCASTLE_E2E_MEDIA_MODE,
				levelNumber,
				zoneName: row.name
			})
		);
		await expect(cells.nth(0).locator(TAG_NAMES.anchor)).toHaveAttribute(
			SVG_ATTRIBUTE_NAMES.title,
			formatTerraformsZoneTokenFilterLabel({ levelNumber, zoneName: row.name })
		);
		await expect(
			cells.nth(1).locator(HYPERCASTLE_PROBE_CONTRACT.selectors.paletteSwatch)
		).toHaveCount(row.palette.length);
		await expect(
			cells.nth(1).locator(HYPERCASTLE_PROBE_CONTRACT.selectors.paletteCopyButton)
		).toHaveCount(1);
		await expect(cells).toHaveCount(3);
		await expect(cells.nth(2)).toHaveText(formatTerraformsZoneSupplyTokenCount(row));
	}
}

async function assertBiomeTableRows(
	biomeTable: Locator,
	expectedRows: ReturnType<typeof buildTerraformsBiomeRows>,
	filterScope: HypercastleTokenFilterScope
): Promise<void> {
	const rows = biomeTable.locator(TABLE_SELECTORS.bodyRows);
	await expect(rows).toHaveCount(expectedRows.length);
	await expect(biomeTable.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.biomeCharacter)).toHaveCount(
		expectedRows.reduce((sum, row) => sum + row.displayCharacters.length, 0)
	);
	await assertBiomeCharacterFontLoaded(biomeTable);
	for (const index of [0, expectedRows.length - 1]) {
		const row = expectedRows[index]!;
		const cells = rows.nth(index).locator(TABLE_SELECTORS.cells);
		await expect(cells.nth(0)).toHaveText(String(row.biomeIndex));
		await expect(cells.nth(0).locator(TAG_NAMES.anchor)).toHaveAttribute(
			SVG_ATTRIBUTE_NAMES.href,
			buildTerraformsBiomeTokenHref({
				basePath: HYPERCASTLE_E2E_COLLECTION_BASE_PATH,
				mediaMode: HYPERCASTLE_E2E_MEDIA_MODE,
				levelNumber: filterScope.levelNumber,
				zoneName: filterScope.zoneName,
				biomeIndex: row.biomeIndex
			})
		);
		await expect(cells.nth(0).locator(TAG_NAMES.anchor)).toHaveAttribute(
			SVG_ATTRIBUTE_NAMES.title,
			formatTerraformsBiomeTokenLabel({
				levelNumber: filterScope.levelNumber,
				zoneName: filterScope.zoneName,
				biomeIndex: row.biomeIndex
			})
		);
		await expect(
			cells.nth(1).locator(HYPERCASTLE_PROBE_CONTRACT.selectors.biomeCharacter)
		).toHaveCount(row.displayCharacters.length);
		await expect(cells.nth(2)).toHaveText(formatTerraformsBiomeSupplyTokenCount(row));
	}
	if (expectedRows.length === buildTerraformsBiomeRows().length) {
		await assertBiomeDisplayCharacters(rows, expectedRows, 22);
		await assertBiomeDisplayCharacters(rows, expectedRows, 23);
		await assertBiomeDisplayCharacters(rows, expectedRows, 54);
	}
}

async function assertBiomePalettePreview(
	page: Page,
	biomeTable: Locator,
	palette: readonly string[]
): Promise<void> {
	const expectedBackgroundColor = await resolveBrowserCssColor(page, palette.at(-1)!);
	const characterSet = biomeTable
		.locator(classSelector(TERRAFORMS_BIOME_CHARACTER_BAND_DOM.classes.root))
		.first();
	await expect(characterSet).toHaveCSS(CSS_PROPERTY_NAMES.backgroundColor, expectedBackgroundColor);
	await assertBiomeCharacterBandPadding(characterSet);

	const characters = characterSet.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.biomeCharacter);
	for (const [index, color] of palette.slice(0, 9).entries()) {
		await expect(characters.nth(index)).toHaveCSS(
			CSS_PROPERTY_NAMES.color,
			await resolveBrowserCssColor(page, color)
		);
	}
}

async function assertBiomePalettePreviewReset(page: Page, biomeTable: Locator): Promise<void> {
	const expectedBackgroundColor = await resolveTransparentBackgroundColor(page);
	const expectedCharacterColor = await resolveRootCssVariableColor(page, CSS_VARIABLE_NAMES.Ice);
	const characterSet = biomeTable
		.locator(classSelector(TERRAFORMS_BIOME_CHARACTER_BAND_DOM.classes.root))
		.first();
	await expect(characterSet).toHaveCSS(CSS_PROPERTY_NAMES.backgroundColor, expectedBackgroundColor);

	const characters = characterSet.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.biomeCharacter);
	for (const character of await characters.all()) {
		await expect(character).toHaveCSS(CSS_PROPERTY_NAMES.color, expectedCharacterColor);
	}
}

async function assertTraitTableHeaderChrome(page: Page, table: Locator): Promise<void> {
	const expectedBackgroundColor = await resolveTransparentBackgroundColor(page);
	const sortButtons = table.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.tableSortButton);
	await expect(sortButtons.first()).toBeVisible();
	for (const sortButton of await sortButtons.all()) {
		await expect(sortButton).toHaveCSS(CSS_PROPERTY_NAMES.borderTopWidth, CSS_LENGTH_VALUES.ZeroPx);
		await expect(sortButton).toHaveCSS(CSS_PROPERTY_NAMES.backgroundColor, expectedBackgroundColor);
	}
}

async function assertTraitPreviewScale(zoneTable: Locator, biomeTable: Locator): Promise<void> {
	const zonePalette = zoneTable
		.locator(classSelector(TERRAFORMS_ZONE_PALETTE_BAND_DOM.classes.root))
		.first();
	const biomeCharacterSet = biomeTable
		.locator(classSelector(TERRAFORMS_BIOME_CHARACTER_BAND_DOM.classes.root))
		.first();
	const biomeCharacter = biomeCharacterSet
		.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.biomeCharacter)
		.first();
	await expect(zonePalette).toBeVisible();
	await expect(biomeCharacterSet).toBeVisible();
	await expect(biomeCharacter).toBeVisible();

	const zonePaletteBox = await zonePalette.boundingBox();
	const biomeCharacterSetBox = await biomeCharacterSet.boundingBox();
	const biomeCharacterBox = await biomeCharacter.boundingBox();
	expect(zonePaletteBox).not.toBeNull();
	expect(biomeCharacterSetBox).not.toBeNull();
	expect(biomeCharacterBox).not.toBeNull();
	expect(Math.abs(zonePaletteBox!.width - biomeCharacterSetBox!.width)).toBeLessThanOrEqual(
		HYPERCASTLE_PREVIEW_SCALE_CONSTRAINTS.maxWidthDeltaPx
	);
	expect(biomeCharacterBox!.width).toBeGreaterThanOrEqual(
		HYPERCASTLE_PREVIEW_SCALE_CONSTRAINTS.minBiomeCharacterSizePx
	);
	expect(biomeCharacterBox!.height).toBeGreaterThanOrEqual(
		HYPERCASTLE_PREVIEW_SCALE_CONSTRAINTS.minBiomeCharacterSizePx
	);
}

async function assertBiomeCharacterBandPadding(characterSet: Locator): Promise<void> {
	const character = characterSet
		.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.biomeCharacter)
		.first();
	const characterSetBox = await characterSet.boundingBox();
	const characterBox = await character.boundingBox();
	expect(characterSetBox).not.toBeNull();
	expect(characterBox).not.toBeNull();
	const topPadding = characterBox!.y - characterSetBox!.y;
	const bottomPadding =
		characterSetBox!.y + characterSetBox!.height - characterBox!.y - characterBox!.height;
	expect(topPadding).toBeGreaterThanOrEqual(
		HYPERCASTLE_PREVIEW_SCALE_CONSTRAINTS.minBiomeBandVerticalPaddingPx
	);
	expect(bottomPadding).toBeGreaterThanOrEqual(
		HYPERCASTLE_PREVIEW_SCALE_CONSTRAINTS.minBiomeBandVerticalPaddingPx
	);
}

async function assertBiomeResetButtonChrome(
	page: Page,
	button: Locator,
	disabled: boolean
): Promise<void> {
	const expectedResetColor = await resolveRootCssVariableColor(page, CSS_VARIABLE_NAMES.Pink);
	await expect(button).toHaveCSS(CSS_PROPERTY_NAMES.color, expectedResetColor);
	await expect(button).toHaveCSS(CSS_PROPERTY_NAMES.borderTopColor, expectedResetColor);
	await expect(button).toHaveCSS(
		CSS_PROPERTY_NAMES.opacity,
		disabled ? CSS_OPACITY_VALUES.Disabled : CSS_OPACITY_VALUES.Visible
	);
}

async function assertBiomeResetButtonPlacement(button: Locator, table: Locator): Promise<void> {
	const buttonBox = await button.boundingBox();
	const tableBox = await table.boundingBox();
	expect(buttonBox).not.toBeNull();
	expect(tableBox).not.toBeNull();
	expect(buttonBox!.y).toBeLessThan(tableBox!.y);
}

async function resolveLocatorDocumentTop(page: Page, locator: Locator): Promise<number> {
	const box = await locator.boundingBox();
	expect(box).not.toBeNull();
	const scrollTop = await page.evaluate(() => window.scrollY);
	return box!.y + scrollTop;
}

async function assertLocatorDocumentTopUnchanged(
	page: Page,
	locator: Locator,
	expectedTop: number
): Promise<void> {
	const currentTop = await resolveLocatorDocumentTop(page, locator);
	expect(Math.abs(currentTop - expectedTop)).toBeLessThanOrEqual(
		HYPERCASTLE_PREVIEW_SCALE_CONSTRAINTS.maxLayoutShiftPx
	);
}

async function resolveBrowserCssColor(page: Page, color: string): Promise<string> {
	return page.evaluate(
		({ color, colorProperty, tagName }) => {
			const probe = document.createElement(tagName);
			probe.style.setProperty(colorProperty, color);
			document.body.append(probe);
			const resolvedColor = getComputedStyle(probe).getPropertyValue(colorProperty);
			probe.remove();
			return resolvedColor;
		},
		{ color, colorProperty: CSS_PROPERTY_NAMES.color, tagName: TAG_NAMES.span }
	);
}

async function resolveRootCssVariableColor(page: Page, variableName: string): Promise<string> {
	const color = await page.evaluate(
		(variableName) =>
			getComputedStyle(document.documentElement).getPropertyValue(variableName).trim(),
		variableName
	);
	return resolveBrowserCssColor(page, color);
}

async function resolveTransparentBackgroundColor(page: Page): Promise<string> {
	return page.evaluate(
		({ backgroundColorProperty, tagName }) => {
			const probe = document.createElement(tagName);
			document.body.append(probe);
			const resolvedColor = getComputedStyle(probe).getPropertyValue(backgroundColorProperty);
			probe.remove();
			return resolvedColor;
		},
		{ backgroundColorProperty: CSS_PROPERTY_NAMES.backgroundColor, tagName: TAG_NAMES.span }
	);
}

async function installTraitCatalogApiProbe(page: Page): Promise<void> {
	await page.route(HYPERCASTLE_E2E_TRAIT_CATALOG_ROUTE_PATTERN, async (route) => {
		const requestUrl = new URL(route.request().url());
		const scopeValues = [
			...requestUrl.searchParams.getAll(TRAIT_CATALOG_QUERY_PARAMS.ScopeTraits),
			...requestUrl.searchParams.getAll(TRAIT_CATALOG_QUERY_PARAMS.ScopeTrait)
		];
		const scope = scopeValues.map(formatTraitCatalogScopeValue);

		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				chain: {},
				collection: {},
				traitCatalog: {
					scope,
					facets: buildTraitCatalogProbeFacets(scope)
				}
			})
		});
	});
}

async function installHypercastleSampleApiProbe(page: Page): Promise<void> {
	await page.route(HYPERCASTLE_E2E_COLLECTION_DETAIL_ROUTE_PATTERN, async (route) => {
		const requestUrl = new URL(route.request().url());
		if (
			requestUrl.searchParams.get(COLLECTION_MEDIA_QUERY_PARAMS.MediaMode) !==
			HYPERCASTLE_E2E_MEDIA_MODE
		) {
			await route.fulfill({ status: 400, contentType: 'application/json', body: '{}' });
			return;
		}
		const sampleRequest = resolveHypercastleSampleRequest(requestUrl);
		if (!sampleRequest) {
			await route.fulfill({ status: 400, contentType: 'application/json', body: '{}' });
			return;
		}

		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify(buildHypercastleSampleResponse(sampleRequest, requestUrl))
		});
	});
}

async function installTokenPreviewApiProbe(page: Page): Promise<void> {
	await page.route(HYPERCASTLE_E2E_TOKEN_PREVIEW_ROUTE_PATTERN, async (route) => {
		const requestUrl = new URL(route.request().url());
		const tokenId = decodeURIComponent(
			requestUrl.pathname
				.slice(HYPERCASTLE_E2E_API_BASE_PATH.length + 1)
				.replace(/\/preview$/, EMPTY_ATTRIBUTE_VALUE)
		);
		const mediaMode =
			requestUrl.searchParams.get(COLLECTION_MEDIA_QUERY_PARAMS.MediaMode) ??
			HYPERCASTLE_E2E_MEDIA_MODE;
		if (mediaMode !== HYPERCASTLE_E2E_MEDIA_MODE) {
			await route.fulfill({ status: 400, contentType: 'application/json', body: '{}' });
			return;
		}

		const response: TokenPreviewApiResponse = {
			media: resolveE2eMediaState(mediaMode),
			token: {
				tokenId,
				image: buildSeedClassSampleImage(tokenId),
				animationUrl: buildSeedClassSampleArtifact(tokenId)
			}
		};
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify(response)
		});
	});
}

function resolveHypercastleSampleRequest(url: URL): HypercastleSampleRequest | null {
	const selectedTraits = resolveSampleRequestTraits(url);
	if (matchesOriginSampleRequest(selectedTraits)) {
		return {
			traitSummary: TERRAFORMS_HYPERCASTLE_SEED_CLASS_LABELS.OriginsHeading,
			selectedTraits,
			tokenIds: HYPERCASTLE_E2E_ORIGIN_SAMPLE_TOKEN_IDS
		};
	}

	for (const trait of selectedTraits) {
		if (
			trait.key === TERRAFORMS_SEED_CLASS_ATTRIBUTE_KEY &&
			trait.value in HYPERCASTLE_E2E_SEED_CLASS_SAMPLE_TOKEN_IDS
		) {
			return {
				traitSummary: trait.value,
				selectedTraits: [trait],
				tokenIds:
					HYPERCASTLE_E2E_SEED_CLASS_SAMPLE_TOKEN_IDS[
						trait.value as keyof typeof HYPERCASTLE_E2E_SEED_CLASS_SAMPLE_TOKEN_IDS
					]
			};
		}
	}

	return null;
}

function resolveSampleRequestTraits(url: URL): ApiTokenAttribute[] {
	const traitValues = [
		...url.searchParams.getAll(TRAIT_FILTER_QUERY_PARAMS.Traits),
		...url.searchParams.getAll(TRAIT_FILTER_QUERY_PARAMS.Trait)
	];
	return traitValues.flatMap((value) =>
		value
			.split(',')
			.map((segment) => formatTraitCatalogScopeValue(segment.trim()))
			.filter((trait) => trait.key.length > 0 && trait.value.length > 0)
	);
}

function matchesOriginSampleRequest(selectedTraits: readonly ApiTokenAttribute[]): boolean {
	const modeValues = selectedTraits
		.filter((trait) => trait.key === TERRAFORMS_MODE_ATTRIBUTE_KEY)
		.map((trait) => trait.value);
	return (
		modeValues.includes(TERRAFORMS_MODE_ATTRIBUTE_VALUES.OriginDaydream) &&
		modeValues.includes(TERRAFORMS_MODE_ATTRIBUTE_VALUES.OriginTerraform)
	);
}

function buildHypercastleSampleResponse(
	sampleRequest: HypercastleSampleRequest,
	url: URL
): CollectionDetailApiResponse {
	const tokens = sampleRequest.tokenIds.map((tokenId) =>
		buildHypercastleSampleTokenCard(sampleRequest, tokenId)
	);
	const limit = Number(url.searchParams.get(PAGINATION_QUERY_PARAMS.Limit)) || tokens.length;

	return {
		chain: HYPERCASTLE_E2E_PAGE_DATA.chain,
		collection: HYPERCASTLE_E2E_PAGE_DATA.collection,
		media: resolveE2eMediaState(
			url.searchParams.get(COLLECTION_MEDIA_QUERY_PARAMS.MediaMode) ?? HYPERCASTLE_E2E_MEDIA_MODE
		),
		traits: {
			selected: [...sampleRequest.selectedTraits],
			selectedRanges: [],
			facets: []
		},
		tokens: {
			items: tokens,
			prevCursor: null,
			nextCursor: null,
			limit,
			totalItems: tokens.length,
			rangeStart: tokens.length > 0 ? 1 : 0,
			rangeEnd: tokens.length,
			currentPage: 1,
			totalPages: 1
		}
	};
}

function buildHypercastleSampleTokenCard(
	sampleRequest: HypercastleSampleRequest,
	tokenId: string
): ApiTokenCard {
	return {
		tokenId,
		name: `Terraforms #${tokenId}`,
		image: buildSeedClassSampleImage(tokenId),
		traitSummary: sampleRequest.traitSummary,
		listingPrice: null,
		listingCurrency: null,
		attributes: [...sampleRequest.selectedTraits],
		hasMetadata: true,
		metadataUpdatedAt: null
	};
}

function resolveE2eMediaState(selectedMode: string): ApiCollectionMediaState {
	return {
		...HYPERCASTLE_E2E_PAGE_DATA.media,
		selectedMode
	};
}

function buildSeedClassSampleImage(tokenId: string): string {
	return `data:image/svg+xml,${encodeURIComponent(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120"><rect width="160" height="120" opacity=".01"/><text x="18" y="68" font-family="monospace" font-size="28">${tokenId}</text></svg>`
	)}`;
}

function buildSeedClassSampleArtifact(tokenId: string): string {
	return `data:text/html,${encodeURIComponent(
		`<!doctype html><html lang="en"><body>Terraforms ${tokenId}</body></html>`
	)}`;
}

function buildTraitCatalogProbeFacets(scope: Array<{ key: string; value: string }>) {
	const level = resolveTraitCatalogProbeLevel(scope);
	if (level === null) {
		return [
			{ key: TERRAFORMS_BIOME_ATTRIBUTE_KEY, values: [] },
			{ key: TERRAFORMS_ZONE_ATTRIBUTE_KEY, values: [] }
		];
	}

	return [
		{
			key: TERRAFORMS_BIOME_ATTRIBUTE_KEY,
			values: Object.entries(HYPERCASTLE_E2E_SELECTED_BIOME_COUNTS).map(([value, tokenCount]) => ({
				value,
				tokenCount
			}))
		},
		{
			key: TERRAFORMS_ZONE_ATTRIBUTE_KEY,
			values: level.zones.map((zone, index) => ({
				value: zone.name,
				tokenCount: index + 1
			}))
		}
	];
}

function resolveTraitCatalogProbeLevel(scope: Array<{ key: string; value: string }>) {
	const levelScope = scope.find((filter) => filter.key === TERRAFORMS_LEVEL_ATTRIBUTE_KEY);
	const levelNumber = Number(levelScope?.value);
	return TERRAFORMS_HYPERCASTLE_LEVELS.find((level) => level.levelNumber === levelNumber) ?? null;
}

function formatTraitCatalogScopeValue(value: string): { key: string; value: string } {
	const [key, ...rest] = value.split(HYPERCASTLE_E2E_TRAIT_SCOPE_SEPARATOR);
	return {
		key: key ?? EMPTY_ATTRIBUTE_VALUE,
		value: rest.join(HYPERCASTLE_E2E_TRAIT_SCOPE_SEPARATOR)
	};
}

async function assertBiomeDisplayCharacters(
	rows: Locator,
	expectedRows: ReturnType<typeof buildTerraformsBiomeRows>,
	biomeIndex: number
): Promise<void> {
	const row = expectedRows[biomeIndex]!;
	const characterCells = rows
		.nth(biomeIndex)
		.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.biomeCharacter);

	expect(await characterCells.allTextContents()).toEqual(row.displayCharacters);
	expect(row.displayCharacters).not.toContain('?');
}

async function assertBiomeCharacterFontLoaded(biomeTable: Locator): Promise<void> {
	const firstCharacter = biomeTable
		.locator(HYPERCASTLE_PROBE_CONTRACT.selectors.biomeCharacter)
		.first();
	const fontProbe = await firstCharacter.evaluate(async (element) => {
		await document.fonts.ready;
		const computedStyle = window.getComputedStyle(element);

		return {
			fontFamily: computedStyle.fontFamily,
			mathcastlesLoaded: document.fonts.check(computedStyle.font, element.textContent ?? '')
		};
	});

	expect(fontProbe.fontFamily).toContain(TERRAFORMS_BIOME_FONT_FAMILY_NAME);
	expect(fontProbe.mathcastlesLoaded).toBe(true);
}

async function expectCanonicalLayerOrder(page: Page): Promise<void> {
	const order = await collectLayerOrder(page);
	expect(order).toEqual(TERRAFORMS_HYPERCASTLE_LEVELS.map((level) => String(level.levelNumber)));
}

async function expectTopRenderedLayer(page: Page, levelNumber: number): Promise<void> {
	const order = await collectLayerOrder(page);
	expect(order.at(-1)).toBe(String(levelNumber));
}

async function collectLayerOrder(page: Page): Promise<string[]> {
	return page.evaluate((contract) => {
		return Array.from(document.querySelectorAll(contract.selectors.layer)).map(
			(layer) =>
				layer.getAttribute(contract.dom.attributes.levelNumber) ?? contract.emptyAttributeValue
		);
	}, HYPERCASTLE_PROBE_CONTRACT);
}

async function collectUniqueAttributeValues(
	page: Page,
	selector: string,
	attributeName: string
): Promise<string[]> {
	return page.evaluate(
		({ selector, attributeName, emptyAttributeValue }) =>
			Array.from(
				new Set(
					Array.from(document.querySelectorAll(selector)).map(
						(element) => element.getAttribute(attributeName) ?? emptyAttributeValue
					)
				)
			),
		{ selector, attributeName, emptyAttributeValue: EMPTY_ATTRIBUTE_VALUE }
	);
}

function expectedAllLevelZoneRows(): TerraformsLevelZoneRow[] {
	return sortTerraformsLevelZoneRows(
		buildTerraformsAllLevelZoneRows().map((row) => ({
			...row,
			supplyTokenCount: HYPERCASTLE_E2E_ALL_LEVEL_SUPPLY_COUNT
		})),
		defaultTerraformsLevelZoneSortColumn(),
		defaultTerraformsLevelZoneSortDirection()
	);
}

function expectedDefaultLevelZoneRows(): TerraformsLevelZoneRow[] {
	return sortTerraformsLevelZoneRows(
		expectedUnsortedLevelZoneRows(HYPERCASTLE_DETAIL_LEVEL),
		defaultTerraformsSelectedLevelZoneSortColumn(),
		defaultTerraformsSelectedLevelZoneSortDirection()
	);
}

function expectedUnsortedLevelZoneRows(
	level: (typeof TERRAFORMS_HYPERCASTLE_LEVELS)[number]
): TerraformsLevelZoneRow[] {
	return buildTerraformsLevelZoneRows(level).map((row, index) => ({
		...row,
		supplyTokenCount: index + 1
	}));
}

function expectedAllLevelBiomeRows(): ReturnType<typeof buildTerraformsBiomeRows> {
	return sortTerraformsBiomeRows(
		applyTerraformsBiomeTokenCounts(buildTerraformsBiomeRows(), {}, true),
		defaultTerraformsBiomeSortColumn(),
		defaultTerraformsBiomeSortDirection()
	);
}

function expectedSelectedLevelBiomeRows(): ReturnType<typeof buildTerraformsBiomeRows> {
	return sortTerraformsBiomeRows(
		expectedUnsortedSelectedLevelBiomeRows(),
		defaultTerraformsBiomeSortColumn(),
		defaultTerraformsBiomeSortDirection()
	);
}

function expectedUnsortedSelectedLevelBiomeRows(): ReturnType<typeof buildTerraformsBiomeRows> {
	return applyTerraformsBiomeTokenCounts(
		buildTerraformsBiomeRows(),
		HYPERCASTLE_E2E_SELECTED_BIOME_COUNTS,
		true,
		{ nonzeroSupplyOnly: true }
	);
}

function classSelector(className: string): string {
	return `.${className}`;
}

function dataAttributeSelector(attributeName: string, value: string): string {
	return `[data-${attributeName}="${value}"]`;
}

function idSelector(id: string): string {
	return `#${id}`;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
