<script lang="ts">
	import { provideCollectionView } from '$lib/collection-view-context';
	import { appendCatalogScope, selectedCollectionScope } from '$lib/collection-view';
	import { onMount } from 'svelte';
	import '../app.css';
	import { installBuiltInCollectionExtensions } from '$lib/collection-extension-built-ins';
	import AdminShell from '$lib/admin/components/AdminShell.svelte';
	import { installPointerFocusRelease } from '$lib/components/pointer-focus-release';
	import TokenPreviewOverlay from '$lib/components/TokenPreviewOverlay.svelte';
	import TokenGridProgress from '$lib/components/TokenGridProgress.svelte';
	import { provideTokenGridMedia } from '$lib/components/token-grid-feedback';
	import {
		createTokenPreviewController,
		setTokenPreviewControllerContext
	} from '$lib/components/token-preview-controller';
	import { IS_ADMIN_FRONTEND_TARGET } from '$lib/runtime/frontend-target';
	import { getFrontendBuildTarget } from '$lib/runtime/frontend-target';
	import { page } from '$app/state';
	import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
	import BrowserSessionBoundary from '$lib/session/BrowserSessionBoundary.svelte';

	let { children, data } = $props();

	// Register bundled collection extensions before route components resolve extension views.
	installBuiltInCollectionExtensions();

	provideCollectionView(() => data.collectionViewPage);
	const gridMedia = provideTokenGridMedia();
	const selected = $derived(selectedCollectionScope(data.collectionViewPage));
	const scopeKey = $derived(
		JSON.stringify([
			data.collectionViewPage?.basePath,
			appendCatalogScope(new URLSearchParams(), selected).toString()
		])
	);
	const preview = !IS_ADMIN_FRONTEND_TARGET
		? setTokenPreviewControllerContext(createTokenPreviewController(() => selected))
		: null;
	$effect(() => {
		scopeKey;
		preview?.closeTokenPreview();
	});

	onMount(() => {
		document.documentElement.dataset.artgodHydrated = '1';
		const uninstallPointerFocusRelease = installPointerFocusRelease();

		return () => {
			delete document.documentElement.dataset.artgodHydrated;
			uninstallPointerFocusRelease();
		};
	});
</script>

{#if IS_ADMIN_FRONTEND_TARGET}
	<AdminShell />
{:else}
	{#if getFrontendBuildTarget() === 'userland' && page.url.pathname !== RUNTIME_SECURITY.browser.connectPath}
		<BrowserSessionBoundary>
			{#key scopeKey}{@render children()}{/key}
			<TokenGridProgress media={gridMedia} />
			<TokenPreviewOverlay />
		</BrowserSessionBoundary>
	{:else}
		{#key scopeKey}{@render children()}{/key}
		<TokenGridProgress media={gridMedia} />
		<TokenPreviewOverlay />
	{/if}
{/if}
