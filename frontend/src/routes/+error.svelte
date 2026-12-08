<script lang="ts">
	import { page } from '$app/state';
	import { isRetryableGridStatus, isTokenGridRoute } from '$lib/token-grid-navigation';
	import TokenGridRetry from '$lib/components/TokenGridRetry.svelte';

	const retryGrid = $derived(isRetryableGridStatus(page.status) &&
		isTokenGridRoute({ route: page.route, url: new URL(page.url.href) }));
</script>

{#if retryGrid}
	<section class="panel panel-content">
		<TokenGridRetry />
	</section>
{:else}
	<h1>{page.status}</h1>
	<p>{page.error?.message}</p>
{/if}
