<script lang="ts">
	import type { BrowserSessionController, BrowserSessionState } from './browser-session-controller';
	import { BROWSER_SESSION_PHASE } from './browser-session-controller';
	let { state: view, controller }: { state: BrowserSessionState; controller: BrowserSessionController } = $props();
	let copied = $state(false);
	async function copyCode() {
		if (!view.pairing) return;
		try {
			await navigator.clipboard.writeText(view.pairing.challenge);
			copied = true;
		} catch { copied = false; }
	}
</script>

<section class="connection runtime-section" aria-label="Browser connection">
	<h1>Connect to ArtGod</h1>
	{#if view.status?.origin || view.pairing?.origin}
		<p class="connection-origin mono">{view.status?.origin ?? view.pairing?.origin}</p>
	{/if}
	{#if view.error}<p class="runtime-error" role="alert">{view.error}</p>{/if}
	{#if view.phase === BROWSER_SESSION_PHASE.Checking}
		<p class="muted">Checking connection…</p>
	{:else if view.phase === BROWSER_SESSION_PHASE.Active}
		<p role="status">Browser connected.</p>
	{:else if view.pairing}
		<p>In ArtGod Admin, open <strong>browser</strong> and paste this connection code.</p>
		<label for="browser-connection-code">connection code</label>
		<textarea id="browser-connection-code" class="bootstrap-control-textarea mono" rows="3" readonly
			value={view.pairing.challenge} spellcheck="false"></textarea>
		<p class="muted">Code expires {new Date(view.pairing.expiresAt).toLocaleTimeString()}.</p>
		<div class="runtime-controls">
			<button type="button" onclick={() => void copyCode()}>{copied ? 'copied' : 'copy code'}</button>
			<button type="button" disabled={view.busy} onclick={() => { copied = false; void controller.pair(); }}>new code</button>
			<button type="button" disabled={view.busy} onclick={() => void controller.refresh()}>check connection</button>
		</div>
	{:else}
		<p>Connect this browser in ArtGod Admin to access your workspace.</p>
		<div class="runtime-controls">
			<button type="button" class="action-button-positive" disabled={view.busy} onclick={() => void controller.pair()}>create connection code</button>
			<button type="button" disabled={view.busy} onclick={() => void controller.refresh()}>retry</button>
		</div>
	{/if}
</section>

<style>
	.connection { width: min(100%, 34rem); margin: 2rem auto; padding: 1.25rem; display: grid; gap: .8rem; }
	.connection h1 { font-size: 1.2rem; }
	.connection-origin { overflow-wrap: anywhere; color: var(--c-sand); }
	.connection textarea { width: 100%; resize: none; }
	.connection p { margin: 0; }
</style>
