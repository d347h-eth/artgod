import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
import type {
	BrowserPairingChallenge,
	BrowserSessionStatus
} from '@artgod/shared/security/browser-session';
import type { BrowserSessionPort } from './browser-session-controller';

/** Uses only the verified page origin. No runtime URL discovery or bearer storage. */
export function createBrowserSessionHttpPort(fetchFn: typeof fetch = fetch): BrowserSessionPort {
	async function request(path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
		return fetchFn(path, {
			method: body === undefined ? 'GET' : 'POST',
			credentials: 'same-origin',
			cache: 'no-store',
			redirect: 'error',
			signal: signal
				? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
				: AbortSignal.timeout(10_000),
			...(body === undefined
				? {}
				: {
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify(body)
					})
		});
	}
	async function read<T>(response: Response): Promise<T> {
		if (!response.ok) throw new Error('Browser session request failed');
		return response.json() as Promise<T>;
	}
	return {
		status: async (signal) =>
			read<BrowserSessionStatus>(await request(RUNTIME_SECURITY.routes.session, undefined, signal)),
		pair: async () =>
			read<BrowserPairingChallenge>(await request(RUNTIME_SECURITY.routes.pairing, {})),
		async redeem(challenge, signal) {
			const response = await request(RUNTIME_SECURITY.routes.redeem, { challenge }, signal);
			if (response.status === 204) return null;
			if (response.status === 401) return undefined;
			return read<BrowserSessionStatus>(response);
		},
		async activity() {
			const response = await request(RUNTIME_SECURITY.routes.activity, {});
			return response.status === 401 ? null : read<BrowserSessionStatus>(response);
		},
		async logout() {
			if (!(await request(RUNTIME_SECURITY.routes.logout, {})).ok)
				throw new Error('Browser logout failed');
		}
	};
}
