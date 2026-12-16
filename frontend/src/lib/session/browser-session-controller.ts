import { writable, type Readable } from 'svelte/store';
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
	status(): Promise<BrowserSessionStatus>;
	pair(): Promise<BrowserPairingChallenge>;
	redeem(ticket: string): Promise<BrowserSessionStatus>;
	activity(): Promise<BrowserSessionStatus>;
	logout(): Promise<void>;
}

export interface BrowserSessionController {
	state: Readable<BrowserSessionState>;
	refresh(): Promise<void>;
	pair(): Promise<void>;
	redeem(ticket: string): Promise<void>;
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
		const started = ++revision;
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
		refresh() {
			if (disposed || current.busy) return Promise.resolve();
			if (pendingRefresh) return pendingRefresh;
			const started = revision;
			pendingRefresh = (async () => {
				try {
					const status = await port.status();
					if (started === revision) accept(status);
				} catch {
					if (started === revision) {
						update({
							phase: BROWSER_SESSION_PHASE.Unavailable,
							error: 'ArtGod could not be reached. Check that infra is running, then retry.'
						});
					}
				} finally {
					pendingRefresh = null;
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
		redeem(ticket) {
			return action(
				() => port.redeem(ticket),
				accept,
				'This connection could not be accepted. Create a new code and connect again in ArtGod Admin.'
			);
		},
		activity() {
			if (disposed || current.phase !== BROWSER_SESSION_PHASE.Active || current.busy) {
				return Promise.resolve();
			}
			const started = revision;
			return port
				.activity()
				.then((status) => {
					if (started === revision) accept(status);
				})
				.catch(() => {
					// A failed heartbeat is not evidence that native renewed the session.
					if (started === revision)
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
			revision += 1;
			update({ phase: BROWSER_SESSION_PHASE.Locked, pairing: null, busy: false });
		},
		dispose() {
			disposed = true;
			revision += 1;
		}
	};
}

/** Erase the bootstrap fragment before any asynchronous work or network request. */
export function consumeBrowserAdmissionTicket(
	location: Pick<Location, 'hash' | 'pathname' | 'search'>,
	history: Pick<History, 'replaceState'>
): string | null {
	if (!location.hash) return null;
	const fragment = location.hash.slice(1);
	history.replaceState(null, '', `${location.pathname}${location.search}`);
	const params = new URLSearchParams(fragment);
	const tickets = params.getAll(RUNTIME_SECURITY.browser.ticketParameter);
	if (tickets.length !== 1 || !/^[A-Za-z0-9_-]{43,128}$/.test(tickets[0])) return null;
	return tickets[0];
}

/** Reject open redirects, protocol-relative URLs and parser-normalized backslashes. */
export function safeSessionReturnPath(value: string | null, origin: string): string {
	if (
		!value ||
		!value.startsWith('/') ||
		value.startsWith('//') ||
		/[\\\u0000-\u001f]/.test(value)
	) {
		return '/';
	}
	try {
		const url = new URL(value, origin);
		return url.origin === origin && url.pathname !== RUNTIME_SECURITY.browser.connectPath
			? `${url.pathname}${url.search}`
			: '/';
	} catch {
		return '/';
	}
}
