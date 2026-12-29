<script lang="ts">
	import {
		loadCachedTokenImage,
		resolveTokenMediaAspectRatio,
		type TokenMediaIframeSource
	} from '$lib/token-media';
	import { TOKEN_MEDIA_FRAME } from '@artgod/shared/media/token-media-frame';
	import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
	import { IS_INSTALLED_USERLAND_TARGET as isolatedRenderer } from '$lib/runtime/frontend-target';

	let {
		iframeSource,
		title,
		className = '',
		hideScrollbars = false,
		allowScripts = true,
		onload,
		onerror
	}: {
		iframeSource: TokenMediaIframeSource;
		title: string;
		className?: string;
		hideScrollbars?: boolean;
		// Inert document inspection needs fewer permissions than generative artwork.
		allowScripts?: boolean;
		onload?: (ratio?: number) => void;
		onerror?: () => void;
	} = $props();

	// Only remote or data URL artwork can be interactive. The app generates
	// srcdoc for static images and metadata, and cached blobs are passive.
	const scriptsEnabled = $derived(allowScripts && iframeSource.kind === 'src');

	// Legacy iframe scrolling control still applies before isolated documents load.
	const IFRAME_SCROLLING_DISABLED = 'no';
	function renderMedia(frame: HTMLIFrameElement) {
		if (!isolatedRenderer) return;
		const source = iframeSource;
		const abort = new AbortController();
		const { port1, port2 } = new MessageChannel();
		const timeout = setTimeout(() => settle(false), RUNTIME_SECURITY.limits.streamIdleSeconds * 1000);
		function destroy() {
			clearTimeout(timeout);
			abort.abort();
			port1.close();
		}
		function settle(loaded: boolean, ratio?: number) {
			if (abort.signal.aborted) return;
			destroy();
			if (loaded) onload?.(ratio);
			else onerror?.();
		}
		// A preview swaps only when its nested document or image finishes. Never
		// listen to global window messages from the artwork or other frames.
		port1.onmessage = (event) => {
			if (source.kind !== TOKEN_MEDIA_FRAME.cachedImage) return settle(event.data === true);
			const ratio = resolveTokenMediaAspectRatio(event.data, null);
			settle(ratio !== null, ratio ?? undefined);
		};
		async function send() {
			try {
				if (source.value.length > TOKEN_MEDIA_FRAME.maxSourceCharacters) return settle(false);
				const media =
					source.kind === TOKEN_MEDIA_FRAME.cachedImage
						? { ...source, value: await loadCachedTokenImage(source.value, abort.signal) }
						: { ...source };
				if (abort.signal.aborted) return;
				// The renderer's origin is opaque. Only artwork and the one-shot
				// completion port cross this boundary.
				frame.contentWindow?.postMessage(
					{ type: TOKEN_MEDIA_FRAME.messageType, source: media, allowScripts: scriptsEnabled },
					'*',
					[port2]
				);
			} catch {
				settle(false);
			}
		}
		frame.addEventListener('load', send, { once: true, signal: abort.signal });
		return { destroy };
	}
</script>

{#key iframeSource}
	<iframe
		class={className}
		src={isolatedRenderer
			? TOKEN_MEDIA_FRAME.path
			: iframeSource.kind === 'src' ? iframeSource.value : undefined}
		srcdoc={!isolatedRenderer && iframeSource.kind === 'srcdoc' ? iframeSource.value : undefined}
		use:renderMedia
		onload={isolatedRenderer ? undefined : () => onload?.()}
		{title}
		sandbox={isolatedRenderer || scriptsEnabled ? 'allow-scripts' : ''}
		referrerpolicy="no-referrer"
		scrolling={hideScrollbars ? IFRAME_SCROLLING_DISABLED : undefined}
	></iframe>
{/key}
