<script lang="ts">
	import { onMount } from 'svelte';
	import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';
	import { createBrowserSessionController, consumeBrowserAdmissionTicket, safeSessionReturnPath,
		BROWSER_SESSION_PHASE } from '$lib/session/browser-session-controller';
	import { createBrowserSessionHttpPort } from '$lib/session/browser-session-http';
	import BrowserConnection from '$lib/session/BrowserConnection.svelte';
	const controller = createBrowserSessionController(createBrowserSessionHttpPort());
	const sessionState = controller.state;
	let returnPath = $state('/');
	onMount(() => {
		function redeemFragment(): boolean {
			const ticket = consumeBrowserAdmissionTicket(window.location, {
				// Erase before any asynchronous work; retain SvelteKit's history state.
				replaceState: (_data, unused, url) => History.prototype.replaceState.call(window.history, window.history.state, unused, url)
			});
			if (ticket) void controller.redeem(ticket);
			return ticket !== null;
		}
		returnPath = safeSessionReturnPath(new URLSearchParams(window.location.search)
			.get(RUNTIME_SECURITY.browser.returnParameter), window.location.origin);
		if (!redeemFragment()) void controller.refresh();
		// Pasting a ticket into this already-open tab is a same-document navigation.
		const onHashChange = () => { redeemFragment(); };
		window.addEventListener('hashchange', onHashChange, { capture: true });
		const timer = window.setInterval(() => void controller.refresh(), 5_000);
		return () => {
			window.removeEventListener('hashchange', onHashChange, { capture: true });
			window.clearInterval(timer);
			controller.dispose();
		};
	});
</script>

<svelte:head><title>Connect to ArtGod</title><meta name="referrer" content="no-referrer" /></svelte:head>
<BrowserConnection state={$sessionState} {controller} />
{#if $sessionState.phase === BROWSER_SESSION_PHASE.Active}
	<div class="connection-actions"><a href={returnPath}>open workspace</a></div>
{/if}
<style>.connection-actions { width: fit-content; margin: 1rem auto; }</style>
