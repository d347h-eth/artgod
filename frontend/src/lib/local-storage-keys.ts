// Central registry for frontend localStorage keys; keep key literals searchable here only.
export const LOCAL_STORAGE_KEYS = {
	// Non-secret pending mutation IDs allow safe retry after a lost HTTP response.
	pendingBrowserOperations: 'artgod.pendingBrowserOperations.v1',
	// Remembers the last selected bidding scope, ownership and own-state filters globally.
	collectionBiddingNavigationPreferences: 'artgod.collectionBidding.navigationPreferences.v1',
	// Remembers whether the reusable trait facet panel is collapsed.
	traitFacetPanelCollapsed: 'artgod.traitFacetPanel.collapsed',
	// Remembers the token preview modal zoom/scale percentage.
	tokenPreviewScalePercent: 'artgod.tokenBrowser.previewScalePercent',
	// Remembers summary, an exact trait page, or hidden output across token previews.
	tokenPreviewTraitDisplay: 'artgod.tokenPreview.traitDisplay.v1',
	// Remembers that the mobile preview swipe hint has been dismissed.
	tokenPreviewSwipeHintDismissed: 'artgod.tokenPreview.swipeHintDismissed'
} as const;

// Serialized booleans shared by compact localStorage-backed UI preferences.
export const LOCAL_STORAGE_BOOLEAN_VALUES = {
	False: '0',
	True: '1'
} as const;
