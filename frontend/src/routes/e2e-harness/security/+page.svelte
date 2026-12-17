<script lang="ts">
	import { page } from '$app/state';
	import AdminShell from '$lib/admin/components/AdminShell.svelte';
	import { createRuntimeRecoveryFixture } from '$lib/e2e/runtime-recovery-fixture';
	import BiddingPolicyStatus from '$lib/components/BiddingPolicyStatus.svelte';
	import type { AdminSessionPort } from '$lib/admin/sessions/ports';
	import { fixtureBrowserSession, fixtureNativeSession, SESSION_HARNESS } from '$lib/e2e/browser-session-fixtures';
	const native = fixtureNativeSession();
	const hold = page.url.searchParams.get(SESSION_HARNESS.admissionParameter) === SESSION_HARNESS.heldAdmission;
	const approval = Promise.withResolvers<boolean>();
	let statusCalls = $state(0);
	const fixture = createRuntimeRecoveryFixture();
	fixture.running();
	let lastAction = $state('');
	let draft = $state('');
	const adminPort: AdminSessionPort = {
		status: async () => { statusCalls++; return structuredClone(native); },
		admit: async (input) => {
			lastAction = JSON.stringify(input);
			if (hold && !(await approval.promise)) throw new Error('Fixture admission rejected');
			native.sessions = [{ ...fixtureBrowserSession(true).session!, scopes: input.scopes }];
			return structuredClone(native);
		},
		revoke: async () => { native.sessions = []; return structuredClone(native); },
		revokeAll: async () => { native.sessions = []; return structuredClone(native); },
		enrollTrust: async (target, expectedFingerprint) => {
			lastAction = JSON.stringify({ target, expectedFingerprint });
			native.trust.targets[0].enrolled = true;
			return structuredClone(native.trust);
		},
		repairTrust: async () => structuredClone(native.trust),
		removeTrust: async () => { native.trust.targets[0].enrolled = false; return structuredClone(native.trust); },
		replaceIdentity: async () => {
			fixture.stopped();
			native.epoch = '';
			native.sessions = [];
			return structuredClone(native);
		}
	};
</script>

{#if page.url.searchParams.get(SESSION_HARNESS.surfaceParameter) === SESSION_HARNESS.adminSurface}
	<AdminShell runtimeStore={fixture.store} configPort={fixture.configPort} sessionPort={adminPort} />
	<output hidden aria-label="Harness invocation">{lastAction}</output>
	<output hidden aria-label="Status calls">{statusCalls}</output>
	{#if hold}
		<button type="button" onclick={() => approval.resolve(false)}>reject test approval</button>
	{/if}
{:else if page.url.searchParams.get(SESSION_HARNESS.surfaceParameter) === SESSION_HARNESS.policySurface}
	<div class="runtime-section bidding-automation-panel">
		<div class="runtime-kv-grid token-bidding-runtime-grid">
			<BiddingPolicyStatus />
		</div>
	</div>
{:else}
	<label>{SESSION_HARNESS.draftLabel}<input bind:value={draft} /></label>
{/if}
