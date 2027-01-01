<script lang="ts">
	import { onMount } from 'svelte';
	import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
	import { createBrowserSessionController, safeSessionReturnPath } from '$lib/session/browser-session-controller';
	import { createBrowserSessionHttpPort } from '$lib/session/browser-session-http';
	import BrowserConnection from '$lib/session/BrowserConnection.svelte';
	const controller = createBrowserSessionController(createBrowserSessionHttpPort());
	const sessionState = controller.state;
	let returnPath = $state('/');
	onMount(() => {
		returnPath = safeSessionReturnPath(new URLSearchParams(window.location.search)
			.get(RUNTIME_SECURITY.browser.returnParameter), window.location.origin);
		return controller.watch();
	});
</script>

<svelte:head><title>Connect to ArtGod</title><meta name="referrer" content="no-referrer" /></svelte:head>
<BrowserConnection state={$sessionState} {controller} {returnPath} />
