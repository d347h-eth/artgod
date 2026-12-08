import { getContext, setContext } from 'svelte';
import { SvelteSet } from 'svelte/reactivity';

const key = Symbol('token grid media');

export const TOKEN_GRID_FEEDBACK = {
	loading: 'loading tokens',
	failed: 'Unable to load tokens.'
} as const;

/** One viewport observer per Userland document. Only mounted, unresolved grid images participate. */
export class TokenGridMedia {
	private observer?: IntersectionObserver;
	private pending = new Set<HTMLImageElement>();
	private visible = new SvelteSet<HTMLImageElement>();

	get loading() {
		return this.visible.size > 0;
	}

	observe = (image: HTMLImageElement) => {
		if (image.complete) return;
		this.observer ??= new IntersectionObserver((entries) => {
			for (const entry of entries) {
				const image = entry.target as HTMLImageElement;
				if (entry.isIntersecting && this.pending.has(image)) this.visible.add(image);
				else this.visible.delete(image);
			}
		});
		this.pending.add(image);
		// Account for newly mounted cards before the first observer delivery, including the
		// handoff from route loading to image loading. Subsequent scrolling uses the observer.
		const rect = image.getBoundingClientRect();
		if (
			rect.bottom > 0 &&
			rect.top < window.innerHeight &&
			rect.right > 0 &&
			rect.left < window.innerWidth
		)
			this.visible.add(image);
		this.observer.observe(image);

		const settle = () => {
			this.pending.delete(image);
			this.visible.delete(image);
			this.observer?.unobserve(image);
			image.removeEventListener('load', settle);
			image.removeEventListener('error', settle);
			if (!this.pending.size) {
				this.observer?.disconnect();
				this.observer = undefined;
			}
		};
		image.addEventListener('load', settle);
		image.addEventListener('error', settle);
		return { destroy: settle };
	};
}

export function provideTokenGridMedia() {
	return setContext(key, new TokenGridMedia());
}

export function useTokenGridMedia() {
	return getContext<TokenGridMedia | undefined>(key);
}
