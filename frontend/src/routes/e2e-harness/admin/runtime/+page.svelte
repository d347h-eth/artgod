<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import AdminShell from '$lib/admin/components/AdminShell.svelte';
	import DesktopRuntimeDrawer from '$lib/components/DesktopRuntimeDrawer.svelte';
	import { provideAdminRuntimeStore } from '$lib/admin/runtime/store';
	import { createTauriAdminSessionPort } from '$lib/admin/sessions/tauri-admin-session-port';
	import { fixtureNativeSession } from '$lib/e2e/browser-session-fixtures';
	import { createRuntimeRecoveryFixture, RECOVERY_HARNESS_SCENARIOS } from '$lib/e2e/runtime-recovery-fixture';
	let { data } = $props();
	const fixture = createRuntimeRecoveryFixture(untrack(() => data.scenario));
	const sessionPort = {
		...createTauriAdminSessionPort(),
		async status() {
			const status = fixtureNativeSession();
			status.trust.targets[0].enrolled = true;
			return status;
		}
	};
	provideAdminRuntimeStore(fixture.store);
	onMount(() => { window.runtimeRecoveryFixture = fixture; });
</script>

{#if data.scenario === RECOVERY_HARNESS_SCENARIOS.drawer}
	<DesktopRuntimeDrawer />
{:else}
	<AdminShell runtimeStore={fixture.store} configPort={fixture.configPort} {sessionPort} />
{/if}
