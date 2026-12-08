<script lang="ts">
	import { navigating, page } from '$app/state';
	import { isTokenGridRoute } from '$lib/token-grid-navigation';
	import LoadingBladeBar from './LoadingBladeBar.svelte';
	import { TOKEN_GRID_FEEDBACK, type TokenGridMedia } from './token-grid-feedback';

	let { media }: { media: TokenGridMedia } = $props();
	const REVEAL_DELAY_MS = 120;
	const busy = $derived(
		!!(navigating.to && isTokenGridRoute(navigating.to)) ||
			(page.data.tokenGridLastSuccessfulQuery === undefined && media.loading)
	);
	let visible = $state(false);

	$effect(() => {
		if (!busy) {
			visible = false;
			return;
		}
		const timer = window.setTimeout(() => {
			visible = true;
		}, REVEAL_DELAY_MS);
		return () => window.clearTimeout(timer);
	});
</script>

{#if visible}
	<div class="token-grid-progress mono">
		<LoadingBladeBar ariaLabel={TOKEN_GRID_FEEDBACK.loading} barLength={1} />
	</div>
{/if}
