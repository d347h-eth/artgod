<script lang="ts">
	import { page } from '$app/state';
	import AdminSessionsPanel from '$lib/admin/sessions/AdminSessionsPanel.svelte';
	import BiddingPolicyStatus from '$lib/components/BiddingPolicyStatus.svelte';
	import type { AdminSessionPort } from '$lib/admin/sessions/ports';
	import { fixtureBrowserSession, fixtureNativeSession, SESSION_HARNESS } from '$lib/e2e/browser-session-fixtures';
	const native = fixtureNativeSession();
	let lastAction = $state('');
	let draft = $state('');
	const adminPort: AdminSessionPort = {
		status: async () => structuredClone(native),
		admit: async (input) => {
			lastAction = JSON.stringify(input);
			native.sessions = [fixtureBrowserSession(true).session!];
			return structuredClone(native);
		},
		revoke: async () => { native.sessions = []; },
		revokeAll: async () => { native.sessions = []; },
		enrollTrust: async (target, expectedFingerprint) => {
			lastAction = JSON.stringify({ target, expectedFingerprint });
			native.trust.targets[0].enrolled = true;
		},
		repairTrust: async () => {},
		removeTrust: async () => { native.trust.targets[0].enrolled = false; },
		replaceIdentity: async () => {}
	};
</script>

{#if page.url.searchParams.get(SESSION_HARNESS.surfaceParameter) === SESSION_HARNESS.adminSurface}
	<AdminSessionsPanel port={adminPort} />
	<output aria-label="Harness invocation">{lastAction}</output>
{:else if page.url.searchParams.get(SESSION_HARNESS.surfaceParameter) === SESSION_HARNESS.policySurface}
	<BiddingPolicyStatus />
{:else}
	<label>{SESSION_HARNESS.draftLabel}<input bind:value={draft} /></label>
{/if}

<style>output { display: block; max-width: 100%; overflow-wrap: anywhere; }</style>
