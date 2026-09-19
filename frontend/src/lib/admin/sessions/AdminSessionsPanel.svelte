<script lang="ts">
	import { onMount } from 'svelte';
	import type { NativeBrowserSessionStatus } from '@artgod/shared/security/browser-session';
	import AdminSectionFrame from '../components/AdminSectionFrame.svelte';
	import type { AdminSessionPort } from './ports';
	import { createTauriAdminSessionPort } from './tauri-admin-session-port';
	let { port = createTauriAdminSessionPort() }: { port?: AdminSessionPort } = $props();
	let status = $state<NativeBrowserSessionStatus | null>(null);
	let challenge = $state('');
	let scopes = $state<string[]>([]);
	let busy = $state(false);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let notice = $state<string | null>(null);
	const validChallenge = $derived(/^[a-f0-9]{64}$/.test(challenge.trim()));
	onMount(() => { void refresh(); });
	async function refresh() {
		if (busy) return;
		busy = true; error = null;
		try {
			const next = await port.status();
			if (!status) scopes = next.availableScopes.map((scope) => scope.id);
			status = next;
			scopes = scopes.filter((scope) => next.availableScopes.some((available) => available.id === scope));
		} catch {
			error = 'Browser connections could not be loaded. Start infra, then refresh.';
		} finally { busy = false; loading = false; }
	}
	async function action(work: () => Promise<unknown>, success: string, recovery: string) {
		if (busy) return;
		busy = true; error = null; notice = null;
		try {
			await work();
			notice = success;
			status = await port.status();
		} catch { error = recovery; }
		finally { busy = false; }
	}
	async function admit() {
		if (!validChallenge || scopes.length === 0) return;
		const input = { challenge: challenge.trim(), scopes: [...scopes] };
		await action(() => port.admit(input),
			'Connection opened in your browser. Use the browser profile that created the code.',
			'The browser could not be connected. Create a new connection code, then retry.');
		if (!error) challenge = '';
	}
	function scopeLabel(id: string): string {
		return status?.availableScopes.find((scope) => scope.id === id)?.label ?? id;
	}
</script>

<AdminSectionFrame>
	<div class="session-panel">
		<div class="runtime-controls"><button type="button" disabled={busy} onclick={() => void refresh()}>refresh</button></div>
		{#if error}<p class="runtime-error" role="alert">{error}</p>{/if}
		{#if notice}<p class="runtime-pass" role="status">{notice}</p>{/if}
		{#if loading}<p class="muted">Loading browser connections…</p>{/if}
		{#if status}
			{#if status.runtimeError}<p class="runtime-error" role="alert">{status.runtimeError}</p>{/if}
			<section class="runtime-section" aria-label="Browser trust">
				<h2>browser trust</h2>
				<dl class="identity">
					<dt>workspace address</dt><dd class="mono">{status.origin}</dd>
					<dt>certificate fingerprint</dt><dd class="mono">{status.trust.fingerprint}</dd>
					<dt>certificate expires</dt><dd>{new Date(status.trust.expiresAt * 1000).toLocaleString()}</dd>
				</dl>
				{#each status.trust.targets as target (target.id)}
					<div class="trust-target">
						<p><strong>{target.label}</strong> · {target.enrolled ? 'installed' : 'not installed'}</p>
						{#if target.message}<p class="muted">{target.message}</p>{/if}
						<div class="runtime-controls">
							{#if target.enrolled}
								<button type="button" disabled={busy || !target.available} onclick={() => {
									const fingerprint = status!.trust.fingerprint;
									void action(() => port.repairTrust(target.id, fingerprint), 'Browser trust repaired.', 'Trust repair did not finish. Refresh and retry.');
								}}>repair {target.label}</button>
								<button type="button" class="action-button-negative" disabled={busy || !target.available} onclick={() => {
									const fingerprint = status!.trust.fingerprint;
									void action(() => port.removeTrust(target.id, fingerprint), 'Browser trust removed.', 'Trust removal did not finish. Refresh and retry.');
								}}>remove {target.label}</button>
							{:else}
								<button type="button" disabled={busy || !target.available} onclick={() => {
									const fingerprint = status!.trust.fingerprint;
									void action(() => port.enrollTrust(target.id, fingerprint), 'Browser trust installed.', 'Trust installation did not finish. Accept the operating system prompt, then refresh and retry.');
								}}>install for {target.label}</button>
							{/if}
						</div>
					</div>
				{/each}
				{#if !status.trust.targets.some((target) => target.enrolled)}
					<div class="runtime-controls"><button type="button" class="action-button-negative" disabled={busy}
						onclick={() => { const fingerprint = status!.trust.fingerprint;
							void action(() => port.replaceIdentity(fingerprint), 'New browser identity created. Install browser trust, then reconnect.', 'The identity could not be replaced. Remove its browser trust entries, then retry.');
						}}>replace certificate identity</button></div>
				{/if}
			</section>
			<section class="runtime-section" aria-label="Connect a browser">
				<h2>connect a browser</h2>
				<p>Paste the connection code shown at the workspace address above.</p>
				<label for="native-browser-challenge">connection code</label>
				<textarea id="native-browser-challenge" class="bootstrap-control-textarea mono" rows="3" bind:value={challenge}
					disabled={busy} autocomplete="off" spellcheck="false"></textarea>
				<div class="scope-list" role="group" aria-label="Browser permissions">
					{#each status.availableScopes as scope (scope.id)}
						<label><input type="checkbox" class="bootstrap-checkbox" bind:group={scopes} value={scope.id} disabled={busy} /> {scope.label}</label>
					{/each}
				</div>
				<p class="muted">Expires after {status.absoluteLifetimeSeconds / 3600} hours, or {status.idleTimeoutSeconds / 60} minutes without interaction.</p>
				<div class="runtime-controls"><button type="button" class="action-button-positive" disabled={busy || !validChallenge || scopes.length === 0}
					onclick={() => void admit()}>connect browser</button></div>
			</section>
			<section class="runtime-section" aria-label="Connected browsers">
				<h2>connected browsers</h2>
				{#if status.sessions.length === 0}<p class="muted">No browsers connected.</p>{/if}
				{#each status.sessions as session (session.id)}
					<article class="connected-browser">
						<p class="mono">{session.id}</p>
						<p>{session.scopes.map(scopeLabel).join(', ')}</p>
						<p class="muted">Expires {new Date(session.expiresAt).toLocaleString()} · idle deadline {new Date(session.idleExpiresAt).toLocaleTimeString()}</p>
						<div class="runtime-controls"><button type="button" class="action-button-negative" disabled={busy}
							onclick={() => void action(() => port.revoke(session.id), 'Browser connection revoked.', 'Revocation could not be confirmed. Retry.')}>revoke connection</button></div>
					</article>
				{/each}
				<p class="muted">Revoking a browser stops new commands. Running bots and accepted work continue; use stop controls to stop automation.</p>
				<div class="runtime-controls"><button type="button" class="action-button-negative" disabled={busy}
					onclick={() => void action(() => port.revokeAll(), 'All browser connections and pending admissions revoked.', 'Revocation could not be confirmed. Retry.')}>revoke all connections</button></div>
			</section>
		{/if}
	</div>
</AdminSectionFrame>

<style>
	.session-panel { width: min(100%, 38rem); margin: 0 auto; display: grid; gap: 1rem; }
	.session-panel h2 { font-size: 1rem; margin: 0 0 .7rem; }
	.session-panel textarea { width: 100%; resize: vertical; }
	.session-panel p { margin: .5rem 0; }
	.identity { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: .4rem .8rem; }
	.identity dt { color: var(--c-sand); }
	.identity dd { margin: 0; overflow-wrap: anywhere; }
	.scope-list { display: grid; gap: .35rem; margin: .75rem 0; }
	.scope-list label { display: flex; align-items: center; gap: .4rem; }
	.trust-target, .connected-browser { padding: .6rem 0; border-top: 1px solid var(--c-blue); overflow-wrap: anywhere; }
	@media (max-width: 560px) { .identity { grid-template-columns: minmax(0, 1fr); } }
</style>
