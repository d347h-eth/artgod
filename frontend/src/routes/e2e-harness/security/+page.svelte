<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { RUNTIME_STATUS_STATES } from '$lib/runtime/lifecycle/ports';
	import AdminShell from '$lib/admin/components/AdminShell.svelte';
	import { createRuntimeRecoveryFixture } from '$lib/e2e/runtime-recovery-fixture';
	import type { AdminSessionPort } from '$lib/admin/sessions/ports';
	import { fixtureBrowserSession, fixtureNativeSession, SESSION_HARNESS } from '$lib/e2e/browser-session-fixtures';
	const native = fixtureNativeSession(page.url.searchParams.has(SESSION_HARNESS.trustProfileParameter));
	const customPolicy = page.url.searchParams.get(SESSION_HARNESS.sessionPolicyParameter) === SESSION_HARNESS.customPolicy;
	if (customPolicy) {
		native.absoluteLifetimeSeconds = 86400;
		native.idleTimeoutSeconds = 90 * 60;
	}
	const hold = page.url.searchParams.get(SESSION_HARNESS.admissionParameter) === SESSION_HARNESS.heldAdmission;
	const approval = Promise.withResolvers<boolean>();
	const trustScenario = page.url.searchParams.get(SESSION_HARNESS.trustProfileParameter);
	const firstLaunch = trustScenario === SESSION_HARNESS.firstLaunch;
	if (firstLaunch || trustScenario === SESSION_HARNESS.inspectionFailure || trustScenario === SESSION_HARNESS.externalRemoval) {
		native.trust.targets = native.trust.targets.slice(0, 1);
		native.trust.targets[0].enrolled = trustScenario === SESSION_HARNESS.externalRemoval;
	}
	const install = Promise.withResolvers<void>();
	function store(id: string) {
		const target = native.trust.targets.find((item) => item.id === id);
		if (!target) throw new Error('Unknown fixture profile');
		return target;
	}
	if (trustScenario === SESSION_HARNESS.partialKeychain) {
		const target = native.trust.targets[0];
		target.certificatePresent = true;
		native.trust.targets = [target];
	}
	if (trustScenario === SESSION_HARNESS.multipleIssuers) {
		const target = store(SESSION_HARNESS.conflictTarget);
		target.conflicts.push({ ...target.conflicts[0], fingerprint: '12'.repeat(32) });
		target.canReplace = false;
	}
	let statusCalls = $state(0);
	const fixture = createRuntimeRecoveryFixture();
	if (firstLaunch) {
		const getConfig = fixture.configPort.getConfig;
		fixture.configPort.getConfig = async () => ({ ...await getConfig(), configured: false });
	}
	onMount(() => { window.runtimeRecoveryFixture = fixture; });
	let launches = $state(0);
	const openUserland = fixture.store.openUserlandUi;
	fixture.store.openUserlandUi = async () => { launches++; await openUserland(); };
	if (!firstLaunch) fixture.running();
	let lastAction = $state('');
	let draft = $state('');
	function sessionStatus() {
		if (fixture.status().state === RUNTIME_STATUS_STATES.stopped) {
			native.epoch = '';
			native.sessions = [];
		} else if (fixture.status().state === RUNTIME_STATUS_STATES.running) {
			native.epoch = SESSION_HARNESS.epoch;
		}
		return structuredClone(native);
	}
	const adminPort: AdminSessionPort = {
		status: async () => {
			statusCalls++;
			if (trustScenario === SESSION_HARNESS.inspectionFailure && statusCalls === 1)
				throw new Error('Trust check failed');
			// The header and the Browser page each read status before the first manual refresh.
			if (customPolicy) native.runtimeError = statusCalls === 3 ? SESSION_HARNESS.renewalWarning : null;
			return sessionStatus();
		},
		admit: async (input) => {
			lastAction = JSON.stringify(input);
			if (hold && !(await approval.promise)) throw new Error('Fixture admission rejected');
			native.sessions = [{ ...fixtureBrowserSession(true, native).session!, scopes: input.scopes }];
			return structuredClone(native.sessions);
		},
		revoke: async () => { native.sessions = []; return sessionStatus(); },
		revokeAll: async () => { native.sessions = []; return sessionStatus(); },
		enrollTrust: async (target, expectedFingerprint) => {
			lastAction = JSON.stringify({ target, expectedFingerprint });
			store(target).enrolled = true;
			return structuredClone(native.trust);
		},
		repairTrust: async () => structuredClone(native.trust),
		removeTrust: async (target) => {
			store(target).enrolled = false;
			store(target).certificatePresent = false;
			return structuredClone(native.trust);
		},
		resolveTrustConflict: async (input) => {
			lastAction = JSON.stringify(input);
			const target = store(input.target);
			if (native.trust.fingerprint !== input.expectedFingerprint ||
				!target.conflicts.some((other) => other.fingerprint === input.previousFingerprint))
				throw new Error('Stale confirmation');
			if (trustScenario === SESSION_HARNESS.holdInstall) await install.promise;
			target.conflicts = target.conflicts.filter((other) => other.fingerprint !== input.previousFingerprint);
			target.available = !target.conflicts.length;
			target.canReplace = target.conflicts.length === 1;
			if (input.installCurrent && trustScenario === SESSION_HARNESS.interruptedInstall)
				throw new Error('Fixture installation failed after removal');
			target.enrolled = input.installCurrent;
			return structuredClone(native.trust);
		},
		replaceIdentity: async (fingerprint) => {
			lastAction = fingerprint;
			if (fixture.status().state !== RUNTIME_STATUS_STATES.stopped || fingerprint !== native.trust.fingerprint)
				throw new Error('Replacement requires stopped infra and the displayed fingerprint');
			native.trust.fingerprint = 'ef'.repeat(32);
			return sessionStatus();
		}
	};
</script>

{#if page.url.searchParams.get(SESSION_HARNESS.surfaceParameter) === SESSION_HARNESS.adminSurface}
	<AdminShell runtimeStore={fixture.store} configPort={fixture.configPort} sessionPort={adminPort} />
	<output hidden aria-label="Harness invocation">{lastAction}</output>
	<output hidden aria-label="Userland launches">{launches}</output>
	<output hidden aria-label="Status calls">{statusCalls}</output>
	{#if trustScenario === SESSION_HARNESS.externalRemoval}
		<button type="button" onclick={() => native.trust.targets[0].enrolled = false}>remove trust externally</button>
	{/if}
	{#if trustScenario === SESSION_HARNESS.holdInstall}
		<button type="button" onclick={() => install.resolve()}>finish test install</button>
	{/if}
	{#if hold}
		<button type="button" onclick={() => approval.resolve(false)}>reject test approval</button>
	{/if}
{:else}
	<label>{SESSION_HARNESS.draftLabel}<input bind:value={draft} /></label>
{/if}
