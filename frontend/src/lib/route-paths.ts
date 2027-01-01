/** Check both the submitted path and the URL parser's result. Dot segments
 * can turn an ordinary-looking path into a protocol-relative link. */
export function sameOriginPath(value: string | null, origin: string): URL | null {
	if (
		!value?.startsWith('/') ||
		value.startsWith('//') ||
		/[\\\u0000-\u001f\u007f-\u009f]/.test(value)
	)
		return null;
	try {
		const url = new URL(value, origin);
		return url.origin === origin && !url.pathname.startsWith('//') ? url : null;
	} catch {
		return null;
	}
}

export function normalizeBasePath(basePath: string): string {
	const trimmed = basePath.trim();
	if (!trimmed || trimmed === '/') {
		return '/';
	}
	return trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed;
}

export function joinPath(basePath: string, segment: string): string {
	const normalizedBase = normalizeBasePath(basePath);
	const normalizedSegment = segment.replace(/^\/+/, '');
	if (normalizedBase === '/') {
		return `/${normalizedSegment}`;
	}
	return `${normalizedBase}/${normalizedSegment}`;
}

export function withQuery(path: string, query: URLSearchParams | string): string {
	const queryText = typeof query === 'string' ? query : query.toString();
	return queryText ? `${path}?${queryText}` : path;
}
