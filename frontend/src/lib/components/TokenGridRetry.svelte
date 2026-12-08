<script lang="ts">
	import { goto } from '$app/navigation';
	import { navigating, page } from '$app/state';
	import { TOKEN_GRID_FEEDBACK } from './token-grid-feedback';
</script>

<div class="token-grid-retry">
	<span class="runtime-error" role="alert">{TOKEN_GRID_FEEDBACK.failed}</span>
	<button
		type="button"
		class="facet-panel-action-button"
		disabled={!!navigating.to}
		onclick={() => goto(page.url.href, { refreshAll: true, replace: true, reset: false })}
	>retry</button>
</div>
