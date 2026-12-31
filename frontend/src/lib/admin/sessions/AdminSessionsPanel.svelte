<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import type {
		BrowserSession,
		BrowserTrustConflict,
		BrowserTrustResolution,
		BrowserTrustStatus,
		BrowserTrustTarget,
		NativeBrowserSessionStatus
	} from '@artgod/shared/security/browser-session';
	import LoadingBladeBar from '$lib/components/LoadingBladeBar.svelte';
	import { canOpenWorkspace, WORKSPACE_SCOPE } from '$lib/session/browser-session-controller';
	import AdminSectionFrame from '../components/AdminSectionFrame.svelte';
	import { formatDuration } from '../duration';
	import type { AdminSessionPort } from './ports';
	import { browserSetup, canInstallTrust, INSTALL_TRUST_MESSAGE } from '../control-flow/admin-action-flow';
	import { installsTrust, type AdminBrowserTrust } from './admin-browser-trust';

	let { port, browserTrust, infraRunning, infraStopped }: {
		port: AdminSessionPort;
		browserTrust: AdminBrowserTrust;
		infraRunning: boolean;
		infraStopped: boolean;
	} = $props();
	const trust = $derived($browserTrust.status?.trust);
	const runtimeError = $derived($browserTrust.status?.runtimeError);
	let status = $state<NativeBrowserSessionStatus | null>(null);
	let copied = $state<boolean | null>(null);
	let challenge = $state('');
	let scopes = $state<string[]>([]);
	let pending = $state<keyof AdminSessionPort | null>(null);
	let actionRevision = 0;
	let targetId = $state<string>();
	let details = $state<string>();
	let review = $state<BrowserTrustResolution>();
	let feedback = $state<{ section: string; message: string; failed: boolean; installed?: boolean } | null>(null);
	const validChallenge = $derived(/^[a-f0-9]{64}$/.test(challenge.trim()));
	const busy = $derived(pending !== null);
	const installationConfirmed = $derived(
		feedback?.installed && trust?.targets.some((target) =>
			target.id === feedback?.section && target.enrolled
		)
	);

	onMount(() => { void refresh(); });

	// Enter may recover a failed panel inspection without a manual refresh.
	$effect(() => {
		const next = $browserTrust.status;
		if (!next || busy) return;
		if (!status) applyStatus(next);
		if (feedback?.section === 'status') feedback = null;
	});

	// If startup finishes during a trust operation, wait for its result. Try once
	// per transition and leave manual refresh available if the epoch is still absent.
	let awaitingStart = $state(false);
	$effect(() => {
		if (!infraRunning) {
			awaitingStart = true;
		} else if (awaitingStart && !busy) {
			awaitingStart = false;
			if (!status?.epoch) untrack(() => void refresh(true));
		}
	});

	// Stop invalidates codes and grants even when the Browser tab stays open.
	$effect(() => {
		if (!infraRunning && status?.epoch) {
			// Native trust and identity operations outlive the runtime epoch.
			if (pending === 'admit' || pending === 'revoke' || pending === 'revokeAll') {
				actionRevision++;
				pending = null;
			}
			if (feedback?.section === 'connect' || feedback?.section === 'sessions') feedback = null;
			status.epoch = '';
			status.sessions = [];
			challenge = '';
		}
	});

	function applyStatus(next: NativeBrowserSessionStatus) {
		if (status?.epoch !== next.epoch) challenge = '';
		if (status?.origin !== next.origin) copied = null;
		const available = next.availableScopes.map((scope) => scope.id);
		scopes = status ? scopes.filter((scope) => available.includes(scope)) : available;
		status = next;
	}

	async function copyAddress(origin: string) {
		try {
			await navigator.clipboard.writeText(origin);
			if (status?.origin === origin) copied = true;
		} catch {
			if (status?.origin === origin) copied = false;
		}
	}

	// Revoke all can interrupt pending approval. Ignore the earlier result
	// if the operator revoked all sessions or stopped infra while waiting.
	async function action(
		name: keyof AdminSessionPort,
		section: string,
		work: () => Promise<NativeBrowserSessionStatus | BrowserTrustStatus | BrowserSession[] | null | undefined>,
		success: string,
		recovery: string,
		id?: string,
		keepFeedback = false
	) {
		if (busy && !(pending === 'admit' && name === 'revokeAll')) return;
		const installed = installsTrust(name, review?.installCurrent);
		if (name !== 'resolveTrustConflict') review = undefined;
		details = undefined;
		const revision = ++actionRevision;
		pending = name;
		targetId = id;
		copied = null;
		if (!keepFeedback || feedback?.section === 'status') feedback = null;
		try {
			const next = await work();
			if (revision !== actionRevision || next === undefined) return;
			if (!next) {
				if (!feedback) feedback = { section, message: recovery, failed: true };
				return;
			}
			if (Array.isArray(next)) {
				if (status) status.sessions = next;
			} else if ('trust' in next) applyStatus(next);
			if (name === 'admit' || name === 'revokeAll') challenge = '';
			if (success) feedback = { section, message: success, failed: false, installed };
		} catch {
			if (name === 'resolveTrustConflict' && review && revision === actionRevision) {
				const requested = review;
				const fresh = await browserTrust.read();
				if (revision !== actionRevision) return;
				if (fresh) applyStatus(fresh);
				else status = null;
				const target = fresh?.trust.targets.find((item) => item.id === requested.target);
				if (!target) section = 'status';
				// Removal and installation are two OS operations. Only offer
				// installation if the refreshed store is clear and readable.
				if (!fresh) recovery = 'Trust could not be verified. Close the browser and refresh.';
				else if (target?.available && !target.conflicts.length && !target.enrolled &&
					fresh.trust.fingerprint === requested.expectedFingerprint && requested.installCurrent)
					recovery = 'Previous trust removed. Close the browser and select install to finish.';
			}
			if (revision === actionRevision) {
				if (name === 'admit') challenge = '';
				feedback = { section, message: recovery, failed: true };
			}
		} finally {
			if (revision === actionRevision) {
				review = undefined;
				pending = null;
				targetId = undefined;
			}
		}
	}

	function reviewTrust(target: BrowserTrustTarget, previous: BrowserTrustConflict, installCurrent: boolean) {
		if (!trust || busy) return;
		feedback = null;
		review = {
			target: target.id,
			expectedFingerprint: trust.fingerprint,
			previousFingerprint: previous.fingerprint,
			installCurrent
		};
	}

	function confirmTrust() {
		if (!review || busy) return;
		const input = { ...review };
		return action('resolveTrustConflict', input.target, () => browserTrust.mutate(() => port.resolveTrustConflict(input)),
			input.installCurrent ? 'Browser trust replaced.' : 'Previous trust removed.',
			'Trust change could not be confirmed. Close the browser, refresh and check the certificates.',
			input.target);
	}

	function refresh(keepFeedback = false) {
		return action('status', 'status', browserTrust.read, '',
			'Browser settings could not be loaded. Refresh to retry.', undefined, keepFeedback);
	}

	function admit() {
		if (!validChallenge || scopes.length === 0) return;
		const input = { challenge: challenge.trim(), scopes: [...scopes] };
		return action('admit', 'connect', () => port.admit(input),
			'Browser connected.',
			'Connection could not be confirmed. Create a new code, then connect again.');
	}

	function scopeLabel(id: string): string {
		return status?.availableScopes.find((scope) => scope.id === id)?.label ?? id;
	}
</script>

{#snippet actionLabel(action: keyof AdminSessionPort, label: string, progress: string, id?: string)}
	{#if pending === action && targetId === id}
		<span class="bootstrap-inline-progress">
			<span>{progress}…</span>
			<LoadingBladeBar ariaLabel={progress} barLength={2} />
		</span>
	{:else}
		{label}
	{/if}
{/snippet}

{#snippet removeCurrent(target: BrowserTrustTarget, fingerprint: string)}
	<button type="button" class="action-button-negative" disabled={busy || !target.available}
		aria-label={`remove ${target.label}`}
		onclick={() => void action('removeTrust', target.id,
			() => browserTrust.mutate(() => port.removeTrust(target.id, fingerprint)),
			'Browser trust removed.', 'Trust removal failed. Refresh and retry.', target.id)}>
		{@render actionLabel('removeTrust', target.conflicts.length ? 'remove current trust' : 'remove', 'removing', target.id)}
	</button>
{/snippet}

{#snippet certificateDetails(label: string, fingerprint: string, expiresAt: number)}
	<div class="admin-setting-row group-start">
		<span class="admin-setting-label-cell">{label} CA fingerprint</span>
		<span class="admin-setting-value">{fingerprint}</span>
	</div>
	<div class="admin-setting-row">
		<span class="admin-setting-label-cell">{label} CA expires</span>
		<span class="admin-setting-value">{new Date(expiresAt * 1000).toLocaleString()}</span>
	</div>
{/snippet}

{#snippet result(section: string)}
	{#if feedback?.section === section}
		<p class={feedback.failed ? 'runtime-error' : 'runtime-pass'} role={feedback.failed ? 'alert' : 'status'}>
			{feedback.message}
			{#if installationConfirmed && (infraStopped || (infraRunning && status?.epoch))}
				{infraStopped ? 'Start infra, then reopen the browser.' : 'Reopen the browser to continue.'}
			{/if}
		</p>
	{/if}
{/snippet}

<AdminSectionFrame>
	<div class="admin-panel-body">
		<div class="admin-panel-inlay">
			<section class="runtime-section">
				<div class="runtime-controls">
					<button type="button" disabled={busy} onclick={() => void refresh()}>
						{@render actionLabel('status', 'refresh', status ? 'refreshing' : 'loading')}
					</button>
				</div>
				{@render result('status')}
				{#if $browserTrust.status === null && !busy && feedback?.section !== 'status'}
					<p class="runtime-error" role="alert">Browser trust could not be checked. Refresh to retry.</p>
				{/if}
				{#if runtimeError}<p class="runtime-error" role="alert">{runtimeError}</p>{/if}
			</section>
			{#if status && trust}
				{@const fingerprint = trust.fingerprint}
				{@const origin = status.origin}
				<section class="runtime-section admin-config-group" aria-label="Browser trust">
					<h3>browser trust</h3>
					<div class="admin-setting-row">
						<span class="admin-setting-label-cell">workspace address</span>
						<div class="runtime-controls">
							<span class="admin-setting-value">{origin}</span>
							<button type="button" class="action-button-neutral" onclick={() => void copyAddress(origin)}>copy address</button>
							{#if copied !== null}
								<span class={copied ? 'runtime-pass' : 'runtime-error'} role="status">
									{copied ? 'Address copied.' : 'Select and copy the address manually.'}
								</span>
							{/if}
						</div>
					</div>
					<div class="admin-setting-row">
						<span class="admin-setting-label-cell">CA certificate fingerprint</span>
						<span class="admin-setting-value">{fingerprint}</span>
					</div>
					<div class="admin-setting-row">
						<span class="admin-setting-label-cell">CA certificate expires</span>
						<span class="admin-setting-value">{new Date(trust.expiresAt * 1000).toLocaleString()}</span>
					</div>
					{#if !trust.targets.length && !runtimeError}
						<p class="runtime-warn" role="status">No browser profiles found. Open your browser once, close it, then refresh.</p>
					{:else if browserSetup(trust, runtimeError).offerInstall}
						{#if infraRunning && !runtimeError}
							<p class="runtime-warn" role="status">{INSTALL_TRUST_MESSAGE}</p>
						{/if}
						<p class="muted">Close the browser, then install trust for the profile you use with ArtGod.</p>
					{/if}
					{#each trust.targets as target (target.id)}
						{@const previous = target.conflicts.find((item) => review?.target === target.id && review.previousFingerprint === item.fingerprint)}
						{@const currentPresent = target.enrolled || target.certificatePresent}
						<div class="admin-setting-row group-start">
							<span class="admin-setting-label-cell">browser profile</span>
							<div class="admin-setting-value">
								{target.label}
								{#if target.message}
									<p class="runtime-warn">{target.message}</p>
								{:else if target.conflicts.length}
									{#if target.enrolled}<p class="runtime-pass">installed</p>{/if}
									{#if !previous}
										<p class="runtime-warn">
											{#if target.conflicts.length > 1}
												Multiple ArtGod certificates cover {target.conflicts[0].hostname}. Open details to review each one.
											{:else}
												Another ArtGod certificate covers {target.conflicts[0].hostname}.
											{/if}
										</p>
									{/if}
								{:else if target.certificatePresent && !target.enrolled}
									<p class="runtime-warn">Certificate present. Browser trust unconfirmed.</p>
								{:else}
									<p class={target.enrolled ? 'runtime-pass' : 'muted'}>
										{target.enrolled ? 'installed' : 'not installed'}
									</p>
								{/if}
							</div>
						</div>
						{#if previous && review}
							<p class="runtime-warn">
								{#if review.installCurrent}
									Trust this installation for {previous.hostname} instead?
								{:else}
									Remove the previous certificate for {previous.hostname} without installing a new one?
								{/if}
								This store will no longer trust the previous installation.
							</p>
							{@render certificateDetails('previous', previous.fingerprint, previous.expiresAt)}
							{#if review.installCurrent}
								{@render certificateDetails('current', fingerprint, trust.expiresAt)}
							{/if}
							<div class="runtime-controls">
								<button type="button" class="action-button-negative" disabled={busy}
									onclick={() => { review = undefined; }}>cancel</button>
								<button type="button" class="action-button-positive" disabled={busy}
									aria-busy={pending === 'resolveTrustConflict'} onclick={() => void confirmTrust()}>
									{@render actionLabel('resolveTrustConflict', review.installCurrent ? 'replace trust' : 'remove previous trust',
										review.installCurrent ? 'replacing' : 'removing', target.id)}
								</button>
							</div>
						{:else if target.conflicts.length}
							<div class="runtime-controls">
								{#if currentPresent}
									{@render removeCurrent(target, fingerprint)}
								{:else if target.canReplace}
									<button type="button" class="action-button-positive" disabled={busy}
										aria-label={`replace trust for ${target.label}`}
										onclick={() => reviewTrust(target, target.conflicts[0], true)}>replace trust</button>
								{/if}
								<button type="button" class="action-button-neutral" disabled={busy}
									aria-expanded={details === target.id} aria-label={`trust details for ${target.label}`}
									onclick={() => { review = undefined; details = details === target.id ? undefined : target.id; }}>
									{details === target.id ? 'hide details' : 'details'}
								</button>
							</div>
							{#if details === target.id}
								{@render certificateDetails('current', fingerprint, trust.expiresAt)}
								{#each target.conflicts as other (other.fingerprint)}
									{@render certificateDetails('previous', other.fingerprint, other.expiresAt)}
									<div class="runtime-controls">
										<button type="button" class="action-button-negative" disabled={busy}
											aria-label={`remove previous trust for ${target.label} ${other.fingerprint}`}
											onclick={() => reviewTrust(target, other, false)}>remove previous trust</button>
									</div>
								{/each}
							{/if}
						{:else}
							<div class="runtime-controls">
								{#if currentPresent}
									{@render removeCurrent(target, fingerprint)}
								{/if}
								{#if target.enrolled}
									<button type="button" class="action-button-positive" disabled={busy || !target.available || !!target.message}
										aria-label={`repair ${target.label}`}
										onclick={() => void action('repairTrust', target.id,
											() => browserTrust.mutate(() => port.repairTrust(target.id, fingerprint)),
											'Browser trust repaired.', 'Trust repair failed. Refresh and retry.', target.id)}>
										{@render actionLabel('repairTrust', 'repair', 'repairing', target.id)}
									</button>
								{:else}
									<button type="button" class="action-button-positive" disabled={busy || !canInstallTrust(target)}
										aria-label={`install for ${target.label}`}
										onclick={() => void action('enrollTrust', target.id,
											() => browserTrust.mutate(() => port.enrollTrust(target.id, fingerprint)),
											'Browser trust installed.', 'Trust installation failed. Refresh, check the browser profile and retry.', target.id)}>
										{@render actionLabel('enrollTrust', 'install', 'installing', target.id)}
									</button>
								{/if}
							</div>
						{/if}
						{@render result(target.id)}
					{/each}
					{#if trust.targets.length > 0 && trust.targets.every((target) => target.available && !target.enrolled && !target.certificatePresent && !target.conflicts.length && !target.message)}
						{#if feedback?.section !== 'trust'}
							<p class="muted group-start">
								{infraStopped
									? 'Replacement creates a new CA certificate. Install browser trust again afterward.'
									: 'Stop infra before replacing the certificate identity.'}
							</p>
						{/if}
						<div class="runtime-controls">
							<button type="button" class="action-button-negative" disabled={busy || !infraStopped}
								onclick={() => void action('replaceIdentity', 'trust', () => browserTrust.mutate(() => port.replaceIdentity(fingerprint)),
									'New certificate created. Install browser trust, then start infra.',
									'Replacement failed. Refresh, check that infra is stopped and remove any remaining trust entries.')}>
								{@render actionLabel('replaceIdentity', 'replace certificate identity', 'replacing certificate')}
							</button>
						</div>
					{/if}
					{@render result('trust')}
				</section>

				{#if !infraRunning || !status.epoch}
					{#if infraRunning || (feedback?.section !== 'trust' && !(installationConfirmed && infraStopped))}
						<p class="runtime-warn" role="status">
							{infraRunning ? 'Refresh to connect a browser.' : infraStopped ? 'Start infra to connect a browser.' : 'Waiting for infra status…'}
						</p>
					{/if}
				{:else}
					{@const lifetime = formatDuration(status.absoluteLifetimeSeconds)}
					<section class="runtime-section admin-config-group" aria-label="Connect a browser">
						<h3>connect a browser</h3>
						<label class="admin-setting-row admin-config-textarea-row">
							<span class="admin-setting-label-cell">connection code</span>
							<textarea class="bootstrap-control-textarea admin-config-control admin-config-textarea admin-setting-value"
								rows="4" bind:value={challenge} disabled={busy} autocomplete="off" spellcheck="false"
								oninput={() => { if (feedback?.section === 'connect') feedback = null; }}
								placeholder="Paste the code from your ArtGod tab"></textarea>
						</label>
						{#if validChallenge && pending !== 'admit'}
							<p class="runtime-warn">Check that the code matches the one in your ArtGod tab. Never use a code someone sent you.</p>
						{:else if challenge.trim() && !validChallenge}
							<p class="runtime-error" role="alert">Paste the complete connection code from your browser.</p>
						{/if}
						<div class="runtime-kv-grid group-start" role="group" aria-label="Browser permissions">
							{#each status.availableScopes as scope (scope.id)}
								<label class="admin-setting-row">
									<span class="admin-setting-label-cell">{scope.label}</span>
									<input type="checkbox" class="bootstrap-checkbox" bind:group={scopes} value={scope.id} disabled={busy} />
								</label>
							{/each}
						</div>
						{#if !scopes.length}
							<p class="runtime-warn">Select at least one permission.</p>
						{:else if !canOpenWorkspace(scopes)}
							<p class="runtime-warn" role="status">This browser can use the selected permissions through the API. Select “{scopeLabel(WORKSPACE_SCOPE)}” to open the workspace.</p>
						{/if}
						<p class="muted">{status.idleTimeoutSeconds
							? `Expires after ${lifetime}, or ${formatDuration(status.idleTimeoutSeconds)} without interaction.`
							: `Expires after ${lifetime}. Idle timeout disabled.`}</p>
						<div class="admin-setting-list group-start">
							{#if pending === 'admit'}
								<p class="muted" role="status">Waiting for the original tab. Keep it open.</p>
							{/if}
							{@render result('connect')}
							<div class="runtime-controls">
								<button type="button" class="action-button-positive" disabled={busy || !validChallenge || !scopes.length}
									aria-busy={pending === 'admit'} onclick={() => void admit()}>
									{@render actionLabel('admit', 'connect browser', 'connecting')}
								</button>
							</div>
						</div>
					</section>

					<section class="runtime-section admin-config-group" aria-label="Connected browsers">
						<h3>connected browsers</h3>
						{#if status.sessions.length === 0 && pending !== 'admit'}<p class="muted">No browsers connected.</p>{/if}
						{#each status.sessions as session, index (session.id)}
							<article class="runtime-kv-grid" class:group-start={index > 0}>
								<div><span class="runtime-k">session ID</span><span class="runtime-v mono">{session.id}</span></div>
								<div><span class="runtime-k">permissions</span><span class="runtime-v">{session.scopes.map(scopeLabel).join(', ')}</span></div>
								<div><span class="runtime-k">expires</span><span class="runtime-v">{new Date(session.expiresAt).toLocaleString()}</span></div>
								{#if session.idleExpiresAt}
									<div><span class="runtime-k">idle timeout</span><span class="runtime-v">{new Date(session.idleExpiresAt).toLocaleString()}</span></div>
								{/if}
							</article>
							<div class="runtime-controls">
								<button type="button" class="action-button-negative" disabled={busy}
									onclick={() => void action('revoke', 'sessions', () => browserTrust.mutate(() => port.revoke(session.id)),
										'Connection revoked.', 'Revocation could not be confirmed. Retry.', session.id)}>
									{@render actionLabel('revoke', 'revoke connection', 'revoking', session.id)}
								</button>
							</div>
						{/each}
						<p class="muted group-start">Revoking access stops new commands. Running bots and accepted work continue.</p>
						<div class="runtime-controls">
							<button type="button" class="action-button-negative" disabled={busy && pending !== 'admit'}
								onclick={() => void action('revokeAll', 'sessions', () => browserTrust.mutate(() => port.revokeAll()),
									'All connections and pending approvals revoked.', 'Revocation could not be confirmed. Retry.')}>
								{@render actionLabel('revokeAll', 'revoke all connections', 'revoking all')}
							</button>
						</div>
						{@render result('sessions')}
					</section>
				{/if}
			{/if}
		</div>
	</div>
</AdminSectionFrame>

<style>
	.admin-panel-inlay {
		row-gap: 1.35rem;
		padding-bottom: 1rem;
	}

	.runtime-section.admin-config-group {
		row-gap: 0.72rem;
	}

	.group-start {
		margin-block-start: var(--panel-content-padding);
	}
</style>
