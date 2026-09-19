import { LOCAL_STORAGE_KEYS } from '$lib/local-storage-keys';

type StoredOperation = { digest: string; id: string };
const MAX_PENDING_OPERATIONS = 128;
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Retains only input hashes and non-secret IDs, never payloads, cookies or tickets. */
export class BrowserOperationRecovery {
	private readonly pending = new Map<string, string>();
	constructor(private readonly storage?: Pick<Storage, 'getItem' | 'setItem'>) {
		try {
			const stored: unknown = JSON.parse(
				storage?.getItem(LOCAL_STORAGE_KEYS.pendingBrowserOperations) ?? '[]'
			);
			if (!Array.isArray(stored) || stored.length > MAX_PENDING_OPERATIONS) return;
			for (const entry of stored as StoredOperation[]) {
				if (
					entry &&
					typeof entry.digest === 'string' &&
					/^[0-9a-f]{64}$/.test(entry.digest) &&
					typeof entry.id === 'string' &&
					OPERATION_ID.test(entry.id)
				) {
					this.pending.set(entry.digest, entry.id);
				}
			}
		} catch {
			/* In-memory recovery still works if browser storage is unavailable. */
		}
	}

	async begin(
		method: string,
		path: string,
		body: unknown
	): Promise<{ id: string; complete: () => void }> {
		const input = new TextEncoder().encode(JSON.stringify([method, path, canonical(body)]));
		const digest = Array.from(
			new Uint8Array(await crypto.subtle.digest('SHA-256', input)),
			(value) => value.toString(16).padStart(2, '0')
		).join('');
		let id = this.pending.get(digest);
		if (!id) {
			// Never evict an uncertain operation and silently risk issuing it twice.
			if (this.pending.size >= MAX_PENDING_OPERATIONS) {
				throw new Error(
					'Too many commands have unconfirmed results. Retry those commands before submitting new ones.'
				);
			}
			id = crypto.randomUUID();
			this.pending.set(digest, id);
			this.persist();
		}
		return {
			id,
			complete: () => {
				if (this.pending.get(digest) === id) {
					this.pending.delete(digest);
					this.persist();
				}
			}
		};
	}

	private persist(): void {
		try {
			this.storage?.setItem(
				LOCAL_STORAGE_KEYS.pendingBrowserOperations,
				JSON.stringify(Array.from(this.pending, ([digest, id]) => ({ digest, id })))
			);
		} catch {
			/* Storage policy does not change the in-memory operation identity. */
		}
	}
}

function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (value && typeof value === 'object') {
		return Object.fromEntries(
			Object.entries(value)
				.sort(([left], [right]) => left.localeCompare(right))
				.map(([key, item]) => [key, canonical(item)])
		);
	}
	return value;
}
