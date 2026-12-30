<script lang="ts">
	let { label }: { label: string } = $props();
</script>

{label}<span aria-hidden="true">↗</span>

<style>
	span {
		margin-inline-start: var(--control-button-gap);
	}
</style>
