import { writable } from 'svelte/store';
import type {
	BrowserTrustStatus,
	NativeBrowserSessionStatus
} from '@artgod/shared/security/browser-session';
import type { AdminSessionPort } from './ports';

type StatusResult = NativeBrowserSessionStatus | null | undefined;
type TrustState = { status: StatusResult; mutating: boolean };

// Native changes can outlive the Browser tab. The shell and panel share one inspection.
export function createAdminBrowserTrust(port: Pick<AdminSessionPort, 'status'>) {
	const state = writable<TrustState>({ status: undefined, mutating: false });
	let revision = 0;
	let pending: Promise<StatusResult> | undefined;
	let mutation: Promise<BrowserTrustStatus | NativeBrowserSessionStatus> | undefined;

	function publish(status: NativeBrowserSessionStatus | null) {
		state.update((current) => ({ ...current, status }));
	}

	// A superseded response (undefined) must neither clear trust nor authorize entry.
	function read(): Promise<StatusResult> {
		if (mutation) return mutation.then(read, read);
		const started = revision;
		pending ??= port.status()
			.then((next) => {
				if (revision !== started) return;
				publish(next);
				return next;
			})
			.catch(() => {
				if (revision !== started) return;
				publish(null);
				return null;
			})
			.finally(() => {
				if (revision === started) pending = undefined;
			});
		return pending;
	}

	function mutate(work: () => Promise<BrowserTrustStatus | NativeBrowserSessionStatus>) {
		if (mutation) throw new Error('Browser trust change already in progress.');
		revision++;
		pending = undefined;
		mutation = Promise.resolve()
			.then(work)
			.then((next) => {
				if ('trust' in next) publish(next);
				else state.update((current) => ({
					...current,
					status: current.status && { ...current.status, trust: next }
				}));
				return next;
			})
			.finally(() => {
				mutation = undefined;
				state.update((current) => ({ ...current, mutating: false }));
			});
		state.update((current) => ({ ...current, mutating: true }));
		return mutation;
	}

	return { subscribe: state.subscribe, read, mutate };
}

export type AdminBrowserTrust = ReturnType<typeof createAdminBrowserTrust>;

export function installsTrust(action: keyof AdminSessionPort, installCurrent?: boolean) {
	return (
		action === 'enrollTrust' ||
		action === 'repairTrust' ||
		(action === 'resolveTrustConflict' && installCurrent === true)
	);
}
