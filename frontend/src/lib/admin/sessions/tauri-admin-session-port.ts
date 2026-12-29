import { browser } from '$app/env';
import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
import type { AdminSessionPort } from './ports';

export function createTauriAdminSessionPort(): AdminSessionPort {
	async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
		if (!browser || !(window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
			throw new Error('Browser connections are available in ArtGod Admin.');
		}
		const bridge = await import('@tauri-apps/api/core');
		return bridge.invoke<T>(command, args);
	}
	const commands = RUNTIME_SECURITY.commands;
	return {
		status: () => invoke(commands.status),
		admit: (input) => invoke(commands.admit, { input }),
		revoke: (sessionId) => invoke(commands.revoke, { sessionId }),
		revokeAll: () => invoke(commands.revokeAll),
		enrollTrust: (target, expectedFingerprint) =>
			invoke(commands.enrollTrust, { target, expectedFingerprint }),
		repairTrust: (target, expectedFingerprint) =>
			invoke(commands.repairTrust, { target, expectedFingerprint }),
		removeTrust: (target, expectedFingerprint) =>
			invoke(commands.removeTrust, { target, expectedFingerprint }),
		resolveTrustConflict: (input) => invoke(commands.resolveTrustConflict, input),
		replaceIdentity: (expectedFingerprint) =>
			invoke(commands.replaceIdentity, { expectedFingerprint })
	};
}
