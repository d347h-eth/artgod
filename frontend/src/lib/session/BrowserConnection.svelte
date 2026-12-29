<script lang="ts">
	import LoadingBladeBar from '$lib/components/LoadingBladeBar.svelte';
	import {
		BROWSER_SESSION_PHASE,
		browserPermissionLabel,
		WORKSPACE_SCOPE,
		type BrowserSessionController,
		type BrowserSessionState
	} from './browser-session-controller';

	let {
		state: view,
		controller,
		returnPath
	}: { state: BrowserSessionState; controller: BrowserSessionController; returnPath?: string } = $props();
	let copied = $state(false);
	let copyingFailed = $state(false);
	let checking = $state(false);
	const origin = $derived(view.status?.origin ?? view.pairing?.origin);

	async function copyCode() {
		if (!view.pairing) return;
		const code = view.pairing.challenge;
		try {
			await navigator.clipboard.writeText(code);
			if (view.pairing?.challenge === code) {
				copied = true;
				copyingFailed = false;
			}
		} catch {
			if (view.pairing?.challenge === code) copyingFailed = true;
		}
	}

	async function checkConnection() {
		checking = true;
		try {
			await controller.refresh();
		} finally {
			checking = false;
		}
	}
</script>

<section class="panel" aria-label="Browser connection">
	<div class="bootstrap-flow-panel">
		<h1 class="panel-title">Connect to ArtGod</h1>
		{#if origin}
			<div class="runtime-kv-grid">
				<div>
					<span class="runtime-k">workspace address</span>
					<span class="runtime-v mono">{origin}</span>
				</div>
			</div>
		{/if}
		{#if view.error}<p class="runtime-error" role="alert">{view.error}</p>{/if}
		{#if view.phase === BROWSER_SESSION_PHASE.Checking}
			<p class="muted bootstrap-inline-progress" role="status">
				Checking connection… <LoadingBladeBar ariaLabel="checking connection" barLength={2} />
			</p>
		{:else if view.phase === BROWSER_SESSION_PHASE.Active || view.phase === BROWSER_SESSION_PHASE.Restricted}
			<p class="runtime-pass" role="status">Browser connected.</p>
			<div class="runtime-kv-grid">
				<div>
					<span class="runtime-k">permissions</span>
					<span class="runtime-v">{view.status?.session?.scopes.map(browserPermissionLabel).join(', ')}</span>
				</div>
			</div>
			{#if view.phase === BROWSER_SESSION_PHASE.Restricted}
				<p class="runtime-warn">To open the workspace, disconnect and reconnect with “{browserPermissionLabel(WORKSPACE_SCOPE)}” selected in Admin.</p>
				<div class="runtime-controls">
					<button type="button" class="action-button-negative" disabled={view.busy}
						aria-busy={view.busy} onclick={() => void controller.logout()}>
						{view.busy ? 'disconnecting…' : 'disconnect'}
					</button>
				</div>
			{:else if returnPath}
				<div class="runtime-controls runtime-v"><a href={returnPath}>open workspace</a></div>
			{/if}
		{:else}
			{#if view.pairing}
				<p class="muted">Paste this code in ArtGod Admin under Browser. Keep this tab open for approval.</p>
				<label class="runtime-k" for="browser-connection-code">connection code</label>
				<textarea id="browser-connection-code" class="bootstrap-control-textarea admin-config-control admin-setting-value"
					rows="3" cols="32" readonly value={view.pairing.challenge} spellcheck="false"></textarea>
				<p class="muted" role="status">Code expires {new Date(view.pairing.expiresAt).toLocaleTimeString()}.</p>
				{#if copyingFailed}<p class="runtime-error" role="alert">Select and copy the code manually.</p>{/if}
			{:else if !view.error}
				<p class="muted">Connect this browser in ArtGod Admin to access your workspace.</p>
			{/if}
			<div class="runtime-controls">
				<button type="button" class="action-button-neutral" disabled={view.busy || checking}
					aria-busy={checking} onclick={() => void checkConnection()}>
					{checking ? 'checking…' : view.phase === BROWSER_SESSION_PHASE.Unavailable ? 'retry' : 'check connection'}
				</button>
				<button type="button" class={view.pairing ? 'action-button-neutral' : 'action-button-positive'}
					disabled={view.busy || checking} aria-busy={view.busy}
					onclick={() => { copied = false; copyingFailed = false; void controller.pair(); }}>
					{#if view.busy}
						<span class="bootstrap-inline-progress">
							creating… <LoadingBladeBar ariaLabel="creating code" barLength={2} />
						</span>
					{:else}
						{view.pairing ? 'new code' : 'create connection code'}
					{/if}
				</button>
				{#if view.pairing}
					<button type="button" class="action-button-positive" disabled={view.busy}
						onclick={() => void copyCode()}>{copied ? 'copied' : 'copy code'}</button>
				{/if}
			</div>
		{/if}
	</div>
</section>
