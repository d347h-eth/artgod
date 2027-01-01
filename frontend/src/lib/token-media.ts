import { escapeHtml } from '$lib/html';
import { IS_INSTALLED_USERLAND_TARGET } from '$lib/runtime/frontend-target';
import { notifyBrowserSessionRejected } from '$lib/session/browser-session-rejection';
import {
	isAllowedTokenMediaUrl,
	TOKEN_MEDIA_FRAME,
	type TokenMediaFrameSource
} from '@artgod/shared/media/token-media-frame';
import {
	isTokenImageCachePublicPath,
	tokenImageCachePathScope,
	TOKEN_IMAGE_CACHE_PUBLIC_PATH_PREFIX
} from '@artgod/shared/media/token-image-cache-paths';

export type TokenMediaIframeSource =
	| TokenMediaFrameSource
	| { kind: typeof TOKEN_MEDIA_FRAME.cachedImage; value: string; title: string };

export function tokenMediaTitle(tokenId: string): string {
	return `token ${tokenId}`;
}

export function resolveTokenMediaIframeSource(
	animationUrl: string | null,
	imageUrl: string | null,
	title: string
): TokenMediaIframeSource | null {
	if (animationUrl && isAllowedTokenMediaUrl(animationUrl)) {
		return {
			kind: 'src',
			value: animationUrl
		};
	}
	if (imageUrl) {
		if (isTokenImageCachePublicPath(imageUrl) && IS_INSTALLED_USERLAND_TARGET)
			return { kind: TOKEN_MEDIA_FRAME.cachedImage, value: imageUrl, title };
		return {
			kind: 'srcdoc',
			value: buildImagePreviewDocument(imageUrl, title)
		};
	}
	return null;
}

/** Opaque frames have no session. Only fetch a canonical cache entry here and
 * send its bounded image bytes, never an authenticated URL or credentials. */
export async function loadCachedTokenImage(path: string, signal: AbortSignal): Promise<Blob> {
	const relative = path.slice(TOKEN_IMAGE_CACHE_PUBLIC_PATH_PREFIX.length + 1);
	if (
		!isTokenImageCachePublicPath(path) ||
		new URL(path, location.origin).pathname !== path ||
		!tokenImageCachePathScope(decodeURIComponent(relative))
	) {
		throw new Error('Invalid cached token image path');
	}
	const response = await fetch(path, {
		mode: 'same-origin',
		credentials: 'same-origin',
		redirect: 'error',
		cache: 'no-store',
		signal
	});
	if (response.status === 401) notifyBrowserSessionRejected();
	const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
	const original = path.endsWith('.bin') && type === TOKEN_MEDIA_FRAME.binaryImageType;
	if (!response.ok || !type || (!type.startsWith('image/') && !original) || !response.body) {
		throw new Error('Cached token image unavailable');
	}
	// Count decoded bytes even if Content-Length is absent or describes compressed data.
	let bytes = 0;
	const limited = response.body.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				bytes += chunk.byteLength;
				if (bytes > TOKEN_MEDIA_FRAME.maxImageBytes)
					throw new Error('Cached token image too large');
				controller.enqueue(chunk);
			}
		})
	);
	return new Response(limited, { headers: { 'content-type': type } }).blob();
}

export function resolveTokenMediaAspectRatio(
	value: number | null | undefined,
	fallback: number | null
): number | null {
	if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
		return value;
	}
	if (typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0) {
		return fallback;
	}
	return null;
}

// Measure the token image outside the opaque media iframe. Callers keep their
// existing fallback when an image is absent or cannot be decoded.
export function observeTokenImageAspectRatio(
	imageUrl: string | null | undefined,
	onRatio: (ratio: number) => void,
	frameSource?: TokenMediaIframeSource | null
): (() => void) | undefined {
	// The isolated renderer already decodes this exact cached image. Reading
	// its URL again here would duplicate an authenticated, no-store download.
	if (frameSource?.kind === TOKEN_MEDIA_FRAME.cachedImage) return;
	const url = imageUrl?.trim();
	if (!url || typeof Image === 'undefined') return;
	const probe = new Image();
	probe.referrerPolicy = 'no-referrer';
	probe.onload = () => {
		if (probe.naturalWidth > 0 && probe.naturalHeight > 0) {
			onRatio(probe.naturalWidth / probe.naturalHeight);
		}
	};
	probe.src = url;
	return () => {
		probe.onload = null;
	};
}

function buildImagePreviewDocument(imageUrl: string, title: string): string {
	const escapedUrl = escapeHtml(imageUrl);
	const escapedTitle = escapeHtml(title);
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapedTitle}</title>
<style>
	html, body {
		margin: 0;
		width: 100%;
		height: 100%;
		background: #111;
	}
	body {
		display: grid;
		grid-template: minmax(0, 1fr) / minmax(0, 1fr);
		place-items: center;
		overflow: hidden;
	}
	img {
		display: block;
		max-width: 100%;
		max-height: 100%;
		width: auto;
		height: auto;
		object-fit: contain;
	}
</style>
</head>
<body>
<img src="${escapedUrl}" alt="${escapedTitle}" referrerpolicy="no-referrer" />
</body>
</html>`;
}
