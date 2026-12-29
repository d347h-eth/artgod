<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { RUNTIME_STATUS_STATES } from '$lib/runtime/lifecycle/ports';
	import AdminShell from '$lib/admin/components/AdminShell.svelte';
	import { createRuntimeRecoveryFixture } from '$lib/e2e/runtime-recovery-fixture';
	import type { AdminSessionPort } from '$lib/admin/sessions/ports';
	import { fixtureBrowserSession, fixtureNativeSession, SESSION_HARNESS } from '$lib/e2e/browser-session-fixtures';
	const native = fixtureNativeSession(page.url.searchParams.has(SESSION_HARNESS.trustProfileParameter));
	const hold = page.url.searchParams.get(SESSION_HARNESS.admissionParameter) === SESSION_HARNESS.heldAdmission;
	const approval = Promise.withResolvers<boolean>();
	let statusCalls = $state(0);
	const fixture = createRuntimeRecoveryFixture();
	onMount(() => { window.runtimeRecoveryFixture = fixture; });
	let launches = $state(0);
	const openUserland = fixture.store.openUserlandUi;
	fixture.store.openUserlandUi = async () => { launches++; await openUserland(); };
	fixture.running();
	let lastAction = $state('');
	let draft = $state('');
	function sessionStatus() {
		if (fixture.status().state === RUNTIME_STATUS_STATES.stopped) {
			native.epoch = '';
			native.sessions = [];
		}
		return structuredClone(native);
	}
	const adminPort: AdminSessionPort = {
		status: async () => { statusCalls++; return sessionStatus(); },
		admit: async (input) => {
			lastAction = JSON.stringify(input);
			if (hold && !(await approval.promise)) throw new Error('Fixture admission rejected');
			native.sessions = [{ ...fixtureBrowserSession(true).session!, scopes: input.scopes }];
			return structuredClone(native.sessions);
		},
		revoke: async () => { native.sessions = []; return sessionStatus(); },
		revokeAll: async () => { native.sessions = []; return sessionStatus(); },
		enrollTrust: async (target, expectedFingerprint) => {
			lastAction = JSON.stringify({ target, expectedFingerprint });
			native.trust.targets[0].enrolled = true;
			return structuredClone(native.trust);
		},
		repairTrust: async () => structuredClone(native.trust),
		removeTrust: async () => { native.trust.targets[0].enrolled = false; return structuredClone(native.trust); },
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
	{#if hold}
		<button type="button" onclick={() => approval.resolve(false)}>reject test approval</button>
	{/if}
{:else}
	<label>{SESSION_HARNESS.draftLabel}<input bind:value={draft} /></label>
{/if}
