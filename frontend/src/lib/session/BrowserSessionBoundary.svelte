<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { get } from 'svelte/store';
	import { invalidateAll } from '$app/navigation';
	import type { Snippet } from 'svelte';
	import { BROWSER_SESSION_PHASE, createBrowserSessionController, type BrowserSessionPort } from './browser-session-controller';
	import { createBrowserSessionHttpPort } from './browser-session-http';
	import { browserSessionRejections } from './browser-session-rejection';
	import { provideBrowserSession } from './browser-session-context';
	import BrowserConnection from './BrowserConnection.svelte';
	let { children, port = createBrowserSessionHttpPort() }: { children: Snippet; port?: BrowserSessionPort } = $props();
	const controller = createBrowserSessionController(untrack(() => port));
	const sessionState = controller.state;
	let workspaceScopes = $state.raw<readonly string[]>();
	const active = $derived($sessionState.phase === BROWSER_SESSION_PHASE.Active);
	provideBrowserSession({ active: () => active, scopes: () => workspaceScopes ?? [] });
	onMount(() => {
		let previousPhase: typeof $sessionState.phase = BROWSER_SESSION_PHASE.Checking;
		let lastActivity = 0;
		let lastRejection = get(browserSessionRejections);
		const stopState = sessionState.subscribe((next) => {
			if (next.phase === BROWSER_SESSION_PHASE.Active && next.status?.session) {
				const scopes = next.status.session.scopes;
				if (workspaceScopes?.length !== scopes.length ||
					scopes.some((scope, index) => workspaceScopes?.[index] !== scope)) workspaceScopes = scopes;
				// Initial loaders already ran. Retry them when access returns.
				if (previousPhase !== BROWSER_SESSION_PHASE.Checking &&
					previousPhase !== BROWSER_SESSION_PHASE.Active) void invalidateAll();
			}
			previousPhase = next.phase;
		});
		const stopRejections = browserSessionRejections.subscribe((count) => {
			if (count > lastRejection) controller.lock();
			lastRejection = count;
		});
		const activity = (event: Event) => {
			if (!active || !event.isTrusted || document.visibilityState !== 'visible') return;
			if (Date.now() - lastActivity < 60_000) return;
			lastActivity = Date.now();
			void controller.activity();
		};
		window.addEventListener('pointerdown', activity, { passive: true });
		window.addEventListener('keydown', activity, { passive: true });
		const stopWatching = controller.watch();
		return () => {
			stopWatching();
			window.removeEventListener('pointerdown', activity);
			window.removeEventListener('keydown', activity);
			stopRejections(); stopState();
		};
	});
</script>

{#if !active}
	<BrowserConnection state={$sessionState} {controller} />
{/if}
{#if workspaceScopes}
	<!-- Keep drafts mounted across expiry while making the workspace inaccessible. -->
	<div hidden={!active} inert={!active}>
		{@render children()}
	</div>
{/if}
