<script lang="ts">
	import { prefersReducedMotion } from 'svelte/motion';
	import {
		buildLoadingBladeRail,
		DEFAULT_LOADING_BLADE_BAR_LENGTH,
		DEFAULT_LOADING_BLADE_BAR_TICK_MS,
		pickRandomLoadingBlade,
		renderLoadingBladeBarFrame
	} from '$lib/components/loading-blade-bar';

	let {
		ariaLabel = 'loading',
		barLength = DEFAULT_LOADING_BLADE_BAR_LENGTH,
		tickMs = DEFAULT_LOADING_BLADE_BAR_TICK_MS,
		blade = pickRandomLoadingBlade()
	}: {
		ariaLabel?: string;
		barLength?: number;
		tickMs?: number;
		blade?: string;
	} = $props();

	const rail = $derived(buildLoadingBladeRail(blade, barLength));
	const firstGlyph = $derived(Math.max(0, rail.findIndex((glyph) => glyph.trim())));
	let offset = $state(0);
	let frame = $derived(
		renderLoadingBladeBarFrame({
			rail,
			barLength,
			offset: prefersReducedMotion.current ? firstGlyph : offset
		})
	);

	$effect(() => {
		const length = rail.length;
		offset = firstGlyph;
		if (prefersReducedMotion.current || !length) return;
		const intervalId = window.setInterval(() => {
			offset = (offset + 1) % length;
		}, Math.max(1, Math.floor(tickMs)));

		return () => {
			window.clearInterval(intervalId);
		};
	});
</script>

<span
	class="loading-blade-bar"
	style={`--loading-blade-bar-length:${Math.max(1, Math.floor(barLength))};`}
	role="img"
	aria-label={ariaLabel}
>
	<span class="loading-blade-bar-frame">{frame}</span>
</span>

<style>
	.loading-blade-bar {
		--loading-blade-bar-length: 10;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: calc(var(--loading-blade-bar-length) * 1ch);
		color: var(--c-cyan);
		text-transform: none;
		letter-spacing: 0;
		line-height: 1;
		font-size: clamp(1rem, 1.8vw, 1.25rem);
	}

	.loading-blade-bar-frame {
		display: inline-block;
		min-width: calc(var(--loading-blade-bar-length) * 1ch);
		white-space: pre;
		font-variant-ligatures: none;
	}
</style>
