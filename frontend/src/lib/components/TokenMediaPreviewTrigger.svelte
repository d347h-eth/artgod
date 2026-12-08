<script lang="ts">
	import type { ApiCollectionMediaMode, ApiCollectionMediaPreference } from '$lib/api-types';
	import type { TokenGridMedia } from './token-grid-feedback';
	import type {
		TokenPreviewAdjacentResolver,
		TokenPreviewContext,
		TokenPreviewLinksResolver,
		TokenPreviewController
	} from '$lib/components/token-preview-controller';

	let {
		chainRef,
		collectionRef,
		tokenId,
		image,
		selectedMediaMode,
		availableMediaModes,
		mediaPreference = null,
		tokenPreview,
		resolveLinks,
		previewContext = null,
		adjacentTokenResolver = null,
		mode = 'grid',
		containerClass,
		imageClass,
		emptyClass,
		observeImage,
		mediaPending = false
	}: {
		chainRef: string | null;
		collectionRef: string | null;
		tokenId: string | null;
		image: string | null;
		selectedMediaMode: string;
		availableMediaModes: ApiCollectionMediaMode[];
		mediaPreference?: ApiCollectionMediaPreference | null;
		tokenPreview: TokenPreviewController;
		resolveLinks: TokenPreviewLinksResolver;
		previewContext?: TokenPreviewContext | null;
		adjacentTokenResolver?: TokenPreviewAdjacentResolver | null;
		mode?: 'grid' | 'inline';
		containerClass?: string;
		imageClass: string;
		emptyClass: string;
		observeImage?: TokenGridMedia['observe'];
		mediaPending?: boolean;
	} = $props();

	let measured = $state<{ image: string; ratio: number } | null>(null);
	let failedImage = $state<string | null>(null);
	const tokenAspectRatio = $derived(measured && measured.image === image ? measured.ratio : null);

	function trackImage(node: HTMLImageElement) {
		failedImage = null;
		// The browser can finish a cached image before hydration installs our handlers.
		if (node.complete) settleImage(node);
		else node.style.visibility = 'hidden';
		return observeImage?.(node);
	}

	async function onOpenTokenPreview(): Promise<void> {
		if (!chainRef || !collectionRef || !tokenId) return;
		await tokenPreview.openTokenPreview({
			chainRef,
			collectionRef,
			tokenId,
			selectedMediaMode,
			availableMediaModes,
			mediaPreference,
			resolveLinks,
			previewContext,
			previewAspectRatio: tokenAspectRatio,
			adjacentTokenResolver
		});
	}

	function settleImage(node: Element): void {
		if (!(node instanceof HTMLImageElement) || !image || node.getAttribute('src') !== image) return;
		if (!node.naturalWidth || !node.naturalHeight) {
			failedImage = image;
			return;
		}
		node.style.visibility = '';
		measured = { image, ratio: node.naturalWidth / node.naturalHeight };
	}

	function previewTriggerClass(): string {
		return `token-preview-trigger ${mode === 'grid' ? 'token-preview-trigger-grid' : 'token-preview-trigger-inline'}`;
	}

	function previewTriggerStyle(): string | undefined {
		if (mode !== 'grid') return undefined;
		if (!Number.isFinite(tokenAspectRatio) || tokenAspectRatio === null || tokenAspectRatio <= 0) {
			return undefined;
		}
		return `--token-grid-media-ar:${tokenAspectRatio};`;
	}
</script>

<div class={containerClass} class:token-grid-stale={mediaPending} inert={mediaPending}>
	{#if tokenId && image}
		<button
			type="button"
			class={previewTriggerClass()}
			style={previewTriggerStyle()}
			aria-label={tokenPreview.tokenPreviewAriaLabel(tokenId)}
			onclick={() => void onOpenTokenPreview()}
		>
			{#key image}
				<img
					use:trackImage
					class={imageClass}
					style:display={failedImage === image ? 'none' : undefined}
					src={image}
					alt={`token ${tokenId}`}
					loading="lazy"
					decoding="async"
					referrerpolicy="no-referrer"
					onload={(event) => settleImage(event.currentTarget)}
					onerror={(event) => settleImage(event.currentTarget)}
				/>
			{/key}
			{#if failedImage === image}<span class={emptyClass} aria-hidden="true">-</span>{/if}
		</button>
	{:else}
		<div class={emptyClass}>-</div>
	{/if}
</div>
