import { writable, type Readable } from 'svelte/store';
import { sameOriginPath } from '$lib/route-paths';
import { isSessionScope, RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
import type {
	BrowserPairingChallenge,
	BrowserSessionStatus
} from '@artgod/shared/security/browser-session';

export const BROWSER_SESSION_PHASE = {
	Checking: 'checking',
	Locked: 'locked',
	Restricted: 'restricted',
	Active: 'active',
	Unavailable: 'unavailable'
} as const;

// The workspace starts with chain and collection discovery. An API grant
// can be valid without that permission and must never be expanded here.
export const WORKSPACE_SCOPE = RUNTIME_SECURITY.scopes.catalogRead;

export function canOpenWorkspace(scopes: readonly string[]): boolean {
	return scopes.includes(WORKSPACE_SCOPE);
}

export function browserPermissionLabel(scope: string): string {
	return isSessionScope(scope) ? RUNTIME_SECURITY.scopeLabels[scope] : scope;
}

export type BrowserSessionState = {
	phase: (typeof BROWSER_SESSION_PHASE)[keyof typeof BROWSER_SESSION_PHASE];
	status: BrowserSessionStatus | null;
	pairing: BrowserPairingChallenge | null;
	error: string | null;
	busy: boolean;
};

export interface BrowserSessionPort {
	status(signal: AbortSignal): Promise<BrowserSessionStatus>;
	pair(): Promise<BrowserPairingChallenge>;
	/** Pending approval returns null. A consumed or invalid code returns undefined. */
	redeem(challenge: string, signal: AbortSignal): Promise<BrowserSessionStatus | null | undefined>;
	/** A rejected session is different from a transport failure. */
	activity(): Promise<BrowserSessionStatus | null>;
	logout(): Promise<void>;
}

export interface BrowserSessionController {
	state: Readable<BrowserSessionState>;
	refresh(): Promise<void>;
	pair(): Promise<void>;
	watch(): () => void;
	activity(): Promise<void>;
	logout(): Promise<void>;
	lock(): void;
	dispose(): void;
}

/** Owns UI transitions; passive status reads never renew the native idle deadline. */
export function createBrowserSessionController(port: BrowserSessionPort): BrowserSessionController {
	let current: BrowserSessionState = {
		phase: BROWSER_SESSION_PHASE.Checking,
		status: null,
		pairing: null,
		error: null,
		busy: false
	};
	const store = writable(current);
	let revision = 0;
	let disposed = false;
	let pendingRefresh: Promise<void> | null = null;
	let refreshController: AbortController | null = null;
	function cancelRefresh() {
		revision++;
		refreshController?.abort();
		refreshController = null;
		pendingRefresh = null;
	}
	function update(patch: Partial<BrowserSessionState>): void {
		if (disposed) return;
		current = { ...current, ...patch };
		store.set(current);
	}
	function accept(status: BrowserSessionStatus): void {
		const session = status.authenticated ? status.session : null;
		update({
			status,
			phase: !session
				? BROWSER_SESSION_PHASE.Locked
				: canOpenWorkspace(session.scopes)
					? BROWSER_SESSION_PHASE.Active
					: BROWSER_SESSION_PHASE.Restricted,
			pairing: session ? null : current.pairing,
			error: session || current.phase === BROWSER_SESSION_PHASE.Unavailable ? null : current.error
		});
	}
	async function action<T>(
		work: () => Promise<T>,
		complete: (value: T) => void,
		recovery: string
	): Promise<void> {
		if (disposed || current.busy) return;
		cancelRefresh();
		const started = revision;
		update({ busy: true, error: null });
		try {
			const result = await work();
			if (started === revision) complete(result);
		} catch {
			// Transport and internal native errors must not masquerade as a known cause.
			if (started === revision)
				update({
					error: recovery,
					phase:
						current.phase === BROWSER_SESSION_PHASE.Checking
							? BROWSER_SESSION_PHASE.Locked
							: current.phase
				});
		} finally {
			if (started === revision) update({ busy: false });
		}
	}
	return {
		state: { subscribe: store.subscribe },
		watch() {
			// Both the entry page and a locked workspace use the same check.
			// Only the page displaying a code attempts to collect approval.
			const refresh = () => void this.refresh();
			let timer: number;
			let interval = 0;
			const unsubscribe = store.subscribe((state) => {
				const next = state.pairing ? 1_000 : 5_000;
				if (next === interval) return;
				interval = next;
				window.clearInterval(timer);
				timer = window.setInterval(refresh, interval);
			});
			window.addEventListener('focus', refresh);
			refresh();
			return () => {
				window.clearInterval(timer);
				window.removeEventListener('focus', refresh);
				unsubscribe();
				this.dispose();
			};
		},
		refresh() {
			if (disposed || current.busy) return Promise.resolve();
			if (pendingRefresh) return pendingRefresh;
			const started = revision;
			const attempt = new AbortController();
			refreshController = attempt;
			pendingRefresh = (async () => {
				try {
					const pairing = current.pairing;
					if (!pairing) {
						const status = await port.status(attempt.signal);
						if (started === revision) accept(status);
						return;
					}
					// A stale tab must present its original code even when another
					// tab has replaced their shared pairing cookie.
					if (Date.parse(pairing.expiresAt) > Date.now()) {
						const result = await port.redeem(pairing.challenge, attempt.signal);
						if (started !== revision) return;
						if (result === null) {
							update({ error: null, phase: BROWSER_SESSION_PHASE.Locked });
							return;
						}
						if (result?.authenticated) {
							accept(result);
							return;
						}
					}
					// A cookie may already have arrived before a lost response, or
					// another tab in this profile may have completed admission.
					const status = await port.status(attempt.signal);
					if (started !== revision) return;
					accept(status);
					if (!status.authenticated) {
						update({ pairing: null, error: 'This code is no longer valid. Create a new code.' });
					}
				} catch {
					if (started === revision) {
						update({
							phase: BROWSER_SESSION_PHASE.Unavailable,
							error: 'ArtGod could not be reached. Check that infra is running, then retry.'
						});
					}
				} finally {
					// A superseded status read can finish during a new redemption.
					if (refreshController === attempt) {
						refreshController = null;
						pendingRefresh = null;
					}
				}
			})();
			return pendingRefresh;
		},
		pair() {
			return action(
				() => port.pair(),
				(pairing) => {
					update({ pairing, phase: BROWSER_SESSION_PHASE.Locked });
				},
				'The connection code could not be created. Retry.'
			);
		},
		activity() {
			if (
				disposed ||
				current.phase !== BROWSER_SESSION_PHASE.Active ||
				current.busy ||
				!current.status?.session?.idleExpiresAt
			) {
				return Promise.resolve();
			}
			const started = revision;
			return port
				.activity()
				.then((status) => {
					if (started !== revision || current.phase !== BROWSER_SESSION_PHASE.Active) return;
					if (!status?.authenticated) this.lock();
					else accept(status);
				})
				.catch(() => {
					// A failed heartbeat is not evidence that native renewed the session.
					if (started === revision && current.phase === BROWSER_SESSION_PHASE.Active)
						update({
							phase: BROWSER_SESSION_PHASE.Unavailable,
							error: 'The connection could not be checked. Retry.'
						});
				});
		},
		logout() {
			return action(
				() => port.logout(),
				() => {
					update({ phase: BROWSER_SESSION_PHASE.Locked, status: null, pairing: null });
				},
				'The connection could not be ended. Retry or revoke it in ArtGod Admin.'
			);
		},
		lock() {
			// A mounted view can finish a rejected request while the user is
			// already reconnecting. That response belongs to the old session.
			if (
				disposed ||
				current.phase === BROWSER_SESSION_PHASE.Locked ||
				current.phase === BROWSER_SESSION_PHASE.Unavailable
			)
				return;
			cancelRefresh();
			update({ phase: BROWSER_SESSION_PHASE.Locked, status: null, error: null, busy: false });
		},
		dispose() {
			cancelRefresh();
			disposed = true;
		}
	};
}

/** Reject open redirects, protocol-relative URLs and parser-normalized backslashes. */
export function safeSessionReturnPath(value: string | null, origin: string): string {
	const url = sameOriginPath(value, origin);
	return url && url.pathname !== RUNTIME_SECURITY.browser.connectPath
		? `${url.pathname}${url.search}`
		: '/';
}
