import { escapeHtml } from '$lib/html';
import { isAllowedTokenMediaUrl, type TokenMediaFrameSource } from '@artgod/shared/media/token-media-frame';

export type TokenMediaIframeSource = TokenMediaFrameSource;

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
		return {
			kind: 'srcdoc',
			value: buildImagePreviewDocument(imageUrl, title)
		};
	}
	return null;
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
	onRatio: (ratio: number) => void
): (() => void) | undefined {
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
