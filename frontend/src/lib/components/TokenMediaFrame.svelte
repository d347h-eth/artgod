<script lang="ts">
	import type { TokenMediaIframeSource } from '$lib/token-media';
	import { TOKEN_MEDIA_FRAME } from '@artgod/shared/media/token-media-frame';
	import { getFrontendBuildTarget } from '$lib/runtime/frontend-target';

	let {
		iframeSource,
		title,
		className = '',
		hideScrollbars = false,
		allowScripts = true,
		onload
	}: {
		iframeSource: TokenMediaIframeSource;
		title: string;
		className?: string;
		hideScrollbars?: boolean;
		// Inert document inspection needs fewer permissions than generative artwork.
		allowScripts?: boolean;
		onload?: () => void;
	} = $props();

	// Legacy iframe scrolling control still applies before isolated documents load.
	const IFRAME_SCROLLING_DISABLED = 'no';
	const isolatedRenderer = getFrontendBuildTarget() === 'userland';
	let sentTo: HTMLIFrameElement | undefined;
	function renderMedia(event: Event) {
		const frame = event.currentTarget as HTMLIFrameElement;
		if (!isolatedRenderer) return onload?.();
		if (sentTo === frame) return;
		sentTo = frame;
		// The renderer has an opaque origin, so targetOrigin must be '*'. Only
		// artwork is sent; the receiver checks the exact parent origin and window.
		frame.contentWindow?.postMessage(
			{ type: TOKEN_MEDIA_FRAME.messageType, source: iframeSource, allowScripts },
			'*'
		);
	}
</script>

{#key iframeSource}
	<iframe
		class={className}
		src={isolatedRenderer
			? TOKEN_MEDIA_FRAME.path
			: iframeSource.kind === 'src' ? iframeSource.value : undefined}
		srcdoc={!isolatedRenderer && iframeSource.kind === 'srcdoc' ? iframeSource.value : undefined}
		onload={renderMedia}
		{title}
		sandbox={isolatedRenderer || allowScripts ? 'allow-scripts' : ''}
		referrerpolicy="no-referrer"
		scrolling={hideScrollbars ? IFRAME_SCROLLING_DISABLED : undefined}
	></iframe>
{/key}
