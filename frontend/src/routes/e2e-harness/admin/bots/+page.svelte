<script lang="ts">
	import AdminBotsPanel from '$lib/admin/bots/AdminBotsPanel.svelte';
	import { createAdminBotsFixture } from '$lib/e2e/admin-bots-fixtures';

	let { data } = $props();
	let fixture = $derived(createAdminBotsFixture(data.scenario));
</script>

<main class="admin-bots-e2e-harness">
	<AdminBotsPanel
		config={fixture.config}
		infraRunning={fixture.infraRunning}
		botPort={fixture.botPort}
		walletPort={fixture.walletPort}
	/>
</main>

<style>
	.admin-bots-e2e-harness {
		min-height: 100vh;
		padding: 1rem;
	}
</style>
