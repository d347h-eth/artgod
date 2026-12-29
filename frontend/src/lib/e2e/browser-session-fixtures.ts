import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
import type {
	BrowserSessionStatus,
	NativeBrowserSessionStatus
} from '@artgod/shared/security/browser-session';

export const SESSION_HARNESS = {
	baseUrl: 'http://127.0.0.1:42711',
	path: '/e2e-harness/security',
	surfaceParameter: 'surface',
	adminSurface: 'admin',
	admissionParameter: 'admission',
	heldAdmission: 'hold',
	workspaceSurface: 'workspace',
	challenge: 'a'.repeat(64),
	origin: 'https://artgod.localhost:42710',
	trustProfileParameter: 'trust_profiles',
	interruptedInstall: 'interrupted',
	partialKeychain: 'partial-keychain',
	holdInstall: 'hold',
	multipleIssuers: 'multiple',
	conflictTarget: 'snap-firefox',
	previousFingerprint: 'cd'.repeat(32),
	currentFingerprint: 'ab'.repeat(32),
	conflictLabel: 'Firefox (Snap) — Personal',
	installationId: 'fixture-installation',
	epoch: 'fixture-epoch',
	draftLabel: 'unsaved job name'
} as const;

export function fixtureBrowserSession(active: boolean): BrowserSessionStatus {
	return {
		authenticated: active,
		origin: SESSION_HARNESS.origin,
		installationId: SESSION_HARNESS.installationId,
		epoch: SESSION_HARNESS.epoch,
		session: active
			? {
					id: 'browser-1',
					scopes: [RUNTIME_SECURITY.scopes.catalogRead],
					expiresAt: new Date(Date.now() + 8 * 3600_000).toISOString(),
					idleExpiresAt: new Date(Date.now() + 30 * 60_000).toISOString()
				}
			: null
	};
}

export function fixtureNativeSession(showPackagedProfiles = false): NativeBrowserSessionStatus {
	return {
		origin: SESSION_HARNESS.origin,
		installationId: SESSION_HARNESS.installationId,
		epoch: SESSION_HARNESS.epoch,
		trust: {
			fingerprint: SESSION_HARNESS.currentFingerprint,
			expiresAt: Math.floor(Date.now() / 1000) + 365 * 86400,
			targets: [
				{
					id: 'browser-fixture',
					label: 'Test browser profile',
					available: true,
					enrolled: false,
					canReplace: false,
					conflicts: [],
					message: null
				},
				...(showPackagedProfiles
					? [
							{
								id: SESSION_HARNESS.conflictTarget,
								label: SESSION_HARNESS.conflictLabel,
								available: false,
								enrolled: false,
								message: null,
								canReplace: true,
								conflicts: [
									{
										hostname: new URL(SESSION_HARNESS.origin).hostname,
										fingerprint: SESSION_HARNESS.previousFingerprint,
										expiresAt: Math.floor(Date.now() / 1000) + 60 * 86400
									}
								]
							},
							{
								id: 'flatpak-chromium',
								label: 'Chromium (Flatpak)',
								available: true,
								enrolled: true,
								canReplace: false,
								conflicts: [],
								message: null
							}
						]
					: [])
			]
		},
		availableScopes: RUNTIME_SECURITY.installedScopeKeys.map((key) => {
			const id = RUNTIME_SECURITY.scopes[key];
			return { id, label: RUNTIME_SECURITY.scopeLabels[id] };
		}),
		absoluteLifetimeSeconds: RUNTIME_SECURITY.lifetimes.absoluteSeconds,
		idleTimeoutSeconds: RUNTIME_SECURITY.lifetimes.idleSeconds,
		sessions: []
	};
}
