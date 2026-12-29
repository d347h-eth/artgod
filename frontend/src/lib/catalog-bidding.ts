import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
import { BackendApiError } from '$lib/backend-api';
import { IS_PUBLIC_DEPLOYMENT } from '$lib/runtime/public-deployment';
import { useWorkspaceScopes } from '$lib/session/browser-session-context';

// Route loaders run before the browser session boundary mounts. A forbidden
// optional read must not turn a permitted catalog request into an error page.
export function optionalBiddingRead<T>(request: Promise<T>): Promise<T | null> {
	return request.catch((cause) => {
		if (cause instanceof BackendApiError && cause.status === 403) return null;
		throw cause;
	});
}

/** Keep controls in sync with the active grant even across in-place reconnects. */
export function useCatalogBidding(available: () => boolean) {
	const scopes = useWorkspaceScopes();
	const canRead = () =>
		available() && (scopes()?.includes(RUNTIME_SECURITY.scopes.biddingRead) ?? true);
	const canManage = () =>
		!IS_PUBLIC_DEPLOYMENT &&
		canRead() &&
		(scopes()?.includes(RUNTIME_SECURITY.scopes.biddingConfigure) ?? true);
	return { canRead, canManage };
}
