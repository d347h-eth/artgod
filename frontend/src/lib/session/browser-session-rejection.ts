import { writable } from 'svelte/store';

const rejections = writable(0);
export const browserSessionRejections = { subscribe: rejections.subscribe };

/** Notifies the mounted session boundary without navigating away from unsaved forms. */
export function notifyBrowserSessionRejected(): void {
	rejections.update((count) => count + 1);
}
