<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import type { Snippet } from 'svelte';
	import { BROWSER_SESSION_PHASE, createBrowserSessionController, type BrowserSessionPort } from './browser-session-controller';
	import { createBrowserSessionHttpPort } from './browser-session-http';
	import { browserSessionRejections } from './browser-session-rejection';
	import BrowserConnection from './BrowserConnection.svelte';
	let { children, port = createBrowserSessionHttpPort() }: { children: Snippet; port?: BrowserSessionPort } = $props();
	const controller = createBrowserSessionController(untrack(() => port));
	const sessionState = controller.state;
	let everConnected = $state(false);
	const active = $derived($sessionState.phase === BROWSER_SESSION_PHASE.Active);
	onMount(() => {
		let previousPhase: typeof $sessionState.phase = BROWSER_SESSION_PHASE.Checking;
		let lastActivity = 0;
		let lastRejection = 0;
		const stopState = sessionState.subscribe((next) => {
			if (next.phase === BROWSER_SESSION_PHASE.Active) {
				everConnected = true;
				// The initial route already loaded under the active session. Reload
				// only after a lock (including a loader's 401) or connection loss.
				if (
					previousPhase === BROWSER_SESSION_PHASE.Locked ||
					previousPhase === BROWSER_SESSION_PHASE.Unavailable
				) void invalidateAll();
			}
			previousPhase = next.phase;
		});
		const stopRejections = browserSessionRejections.subscribe((count) => {
			if (count > lastRejection) controller.lock();
			lastRejection = count;
		});
		const activity = (event: Event) => {
			if (!event.isTrusted || document.visibilityState !== 'visible') return;
			if (Date.now() - lastActivity < 60_000) return;
			lastActivity = Date.now();
			void controller.activity();
		};
		window.addEventListener('pointerdown', activity, { passive: true });
		window.addEventListener('keydown', activity, { passive: true });
		const timer = window.setInterval(() => void controller.refresh(), 5_000);
		void controller.refresh();
		return () => {
			window.clearInterval(timer);
			window.removeEventListener('pointerdown', activity);
			window.removeEventListener('keydown', activity);
			stopRejections(); stopState(); controller.dispose();
		};
	});
</script>

{#if !active}
	<BrowserConnection state={$sessionState} {controller} />
{/if}
{#if everConnected}
	<!-- Keep drafts mounted across expiry while making the workspace inaccessible. -->
	<div hidden={!active} inert={!active}>
		{@render children()}
	</div>
{/if}
