import { LOCAL_STORAGE_KEYS } from '$lib/local-storage-keys';
import {
	canonicalCommandInput,
	legacyCommandInput,
	isStoredOperationId,
	newOperationId,
	operationIssuedAt
} from '@artgod/shared/security/application-authority';

const MAX_PENDING_OPERATIONS = 128;
const CURRENT_VERSION = 2;
type StoredOperation = {
	digest: string;
	id: string;
	version?: typeof CURRENT_VERSION;
	resourceDigest?: string;
};
/** Omit keys when a filtered batch's exact targets can only be resolved by Backend. */
export type BrowserCommandTarget = { scope: string; keys?: readonly string[] };
export type BrowserWriteIntent = { target: BrowserCommandTarget; base?: [string, number] };
const DIGEST = /^[0-9a-f]{64}$/;

/** Retains only input hashes and non-secret IDs, never payloads, cookies or tickets. */
export class BrowserOperationRecovery {
	private readonly pending = new Map<string, StoredOperation>();
	private readonly activeTargets = new Map<string, Set<string> | null>();
	private readonly legacy = new Set<string>();
	constructor(private readonly storage?: Pick<Storage, 'getItem' | 'setItem'>) {
		try {
			const stored: unknown = JSON.parse(
				storage?.getItem(LOCAL_STORAGE_KEYS.pendingBrowserOperations) ?? '[]'
			);
			// Older tabs retained even definite rejections. Their digests don't tell us
			// which requests committed, so preserve those IDs in a separate bounded budget.
			if (!Array.isArray(stored) || stored.length > 2 * MAX_PENDING_OPERATIONS) return;
			for (const entry of stored as StoredOperation[]) {
				if (
					entry &&
					(entry.version === undefined || entry.version === CURRENT_VERSION) &&
					typeof entry.digest === 'string' &&
					DIGEST.test(entry.digest) &&
					typeof entry.id === 'string' &&
					isStoredOperationId(entry.id)
				) {
					const legacy = entry.version === undefined;
					const size = legacy ? this.legacy.size : this.pending.size - this.legacy.size;
					if (size >= MAX_PENDING_OPERATIONS || this.pending.has(entry.digest)) continue;
					if (legacy) this.legacy.add(entry.digest);
					this.pending.set(entry.digest, {
						digest: entry.digest,
						id: entry.id,
						version: entry.version,
						resourceDigest:
							typeof entry.resourceDigest === 'string' && DIGEST.test(entry.resourceDigest)
								? entry.resourceDigest
								: undefined
					});
				}
			}
		} catch {
			/* In-memory recovery still works if browser storage is unavailable. */
		}
	}

	/** Hold conflicting controls through CSRF preparation, submission and receipt recovery. */
	async whilePending<T>(
		{ scope, keys }: BrowserCommandTarget,
		request: () => Promise<T>
	): Promise<T> {
		const held = this.activeTargets.get(scope);
		if (held === null || (held && (!keys?.length || keys.some((key) => held.has(key))))) {
			throw new Error('A change is already in progress. Wait for it to finish.');
		}
		const active = held ?? new Set<string>();
		for (const key of keys ?? []) active.add(key);
		this.activeTargets.set(scope, active.size ? active : null);
		try {
			return await request();
		} finally {
			for (const key of keys ?? []) active.delete(key);
			if (!active.size) this.activeTargets.delete(scope);
		}
	}

	async begin(
		method: string,
		path: string,
		body: unknown,
		intent?: BrowserWriteIntent
	): Promise<{ id: string; retry: boolean; complete: (supersede?: boolean) => void }> {
		const input = [method, path, canonicalCommandInput(body)];
		const legacyDigest = await hash(input);
		// The same pause after a later activation is a new intent. Earlier builds
		// knew only the body hash, so an exact legacy retry still needs its old ID.
		let digest =
			intent?.base && !this.legacy.has(legacyDigest)
				? await hash([...input, intent.base])
				: legacyDigest;
		// Reuse any outstanding undated ID even if the ordering of mixed-case
		// keys changed. A new ID would turn a retry into a second command.
		if (
			!this.pending.has(digest) &&
			Array.from(this.pending.values()).some((entry) => operationIssuedAt(entry.id) === null)
		) {
			const oldInput = [method, path, legacyCommandInput(body)];
			const oldDigest = await hash(oldInput);
			const key =
				intent?.base && !this.legacy.has(oldDigest)
					? await hash([...oldInput, intent.base])
					: oldDigest;
			const old = this.pending.get(key);
			if (old && operationIssuedAt(old.id) === null) digest = key;
		}
		const resourceDigest = intent
			? await hash([intent.target.scope, intent.target.keys])
			: undefined;
		const previous = this.pending.get(digest);
		const id = previous?.id ?? newOperationId();
		if (!previous) {
			// Never evict an uncertain operation and silently risk issuing it twice.
			if (this.pending.size - this.legacy.size >= MAX_PENDING_OPERATIONS) {
				throw new Error(
					'Too many commands have unconfirmed results. Retry those commands before submitting new ones.'
				);
			}
			this.pending.set(digest, { digest, id, version: CURRENT_VERSION, resourceDigest });
			this.persist();
		}
		return {
			id,
			retry: previous !== undefined,
			complete: (supersede = false) => {
				if (this.pending.get(digest)?.id === id) {
					this.pending.delete(digest);
					this.legacy.delete(digest);
					// A new confirmed state-setting write supersedes older uncertain
					// edits to that exact resource. Replayed receipts can be older.
					if (supersede && !previous && resourceDigest) {
						for (const [key, entry] of this.pending) {
							if (entry.resourceDigest === resourceDigest) this.pending.delete(key);
						}
					}
					this.persist();
				}
			}
		};
	}

	private persist(): void {
		try {
			this.storage?.setItem(
				LOCAL_STORAGE_KEYS.pendingBrowserOperations,
				JSON.stringify(Array.from(this.pending.values()))
			);
		} catch {
			/* Storage policy does not change the in-memory operation identity. */
		}
	}
}

async function hash(value: unknown): Promise<string> {
	const input = new TextEncoder().encode(JSON.stringify(value));
	return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', input)), (byte) =>
		byte.toString(16).padStart(2, '0')
	).join('');
}

/** Compare submitted settings independent of the key order in a stored receipt. */
export function sameCommandInput(left: unknown, right: unknown): boolean {
	return (
		JSON.stringify(canonicalCommandInput(left)) === JSON.stringify(canonicalCommandInput(right))
	);
}
