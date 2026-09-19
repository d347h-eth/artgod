import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
import type {
	BrowserPairingChallenge,
	BrowserSessionStatus
} from '@artgod/shared/security/browser-session';
import type { BrowserSessionPort } from './browser-session-controller';

/** Uses only the verified page origin. No runtime URL discovery or bearer storage. */
export function createBrowserSessionHttpPort(fetchFn: typeof fetch = fetch): BrowserSessionPort {
	async function request<T>(path: string, body?: unknown): Promise<T> {
		const response = await fetchFn(path, {
			method: body === undefined ? 'GET' : 'POST',
			credentials: 'same-origin',
			cache: 'no-store',
			redirect: 'error',
			...(body === undefined
				? {}
				: {
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify(body)
					})
		});
		if (!response.ok) throw new Error('Browser session request failed');
		return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
	}
	return {
		status: () => request<BrowserSessionStatus>(RUNTIME_SECURITY.routes.session),
		pair: () => request<BrowserPairingChallenge>(RUNTIME_SECURITY.routes.pairing, {}),
		redeem: (ticket) => request<BrowserSessionStatus>(RUNTIME_SECURITY.routes.redeem, { ticket }),
		activity: () => request<BrowserSessionStatus>(RUNTIME_SECURITY.routes.activity, {}),
		logout: () => request<void>(RUNTIME_SECURITY.routes.logout, {})
	};
}
