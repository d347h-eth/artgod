<script lang="ts">
	import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
	import AdminBotsPanel from '$lib/admin/bots/AdminBotsPanel.svelte';
	import AdminWalletsPanel from '$lib/admin/wallets/AdminWalletsPanel.svelte';
	import { ADMIN_BOTS_SCENARIO, createAdminBotsFixture } from '$lib/e2e/admin-bots-fixtures';

	let { data } = $props();
	let fixture = $derived(createAdminBotsFixture(data.scenario));
	const wallets = $derived(data.scenario === ADMIN_BOTS_SCENARIO.ImportedWallet);

	// Wallets creates its own Tauri adapter. Only its metadata read is available here.
	$effect.pre(() => {
		if (!wallets) return;
		mockIPC((command) => {
			if (command === 'wallet_list') return fixture.walletPort.listWallets();
			throw new Error('Native wallet actions are unavailable in this fixture.');
		});
		return clearMocks;
	});
</script>

<main class="admin-bots-e2e-harness">
	{#if wallets}
		<AdminWalletsPanel />
	{:else}
		<AdminBotsPanel
			config={fixture.config}
			infraRunning={fixture.infraRunning}
			botPort={fixture.botPort}
			walletPort={fixture.walletPort}
		/>
	{/if}
</main>

<style>
	.admin-bots-e2e-harness {
		min-height: 100vh;
		padding: 1rem;
	}
</style>
