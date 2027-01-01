<script lang="ts">
	import type { BiddingPanelNotice } from '$lib/bidding-panel-notices';

	let { notices }: { notices: BiddingPanelNotice[] } = $props();
</script>

{#if notices.length > 0}
	<section class="token-bidding-notices" aria-label="Bidding notices">
		{#each notices as notice (notice.id)}
			<div
				class={`token-bidding-notice token-bidding-notice-${notice.severity}`}
				data-notice-id={notice.id}
				role={notice.severity === 'info' ? 'status' : 'alert'}
			>
				<span class="token-bidding-notice-label">{notice.label}</span>
				<p class="token-bidding-notice-message">{notice.message}</p>
				{#if notice.detail}
					<p class="token-bidding-notice-detail mono">{notice.detail}</p>
				{/if}
			</div>
		{/each}
	</section>
{/if}
