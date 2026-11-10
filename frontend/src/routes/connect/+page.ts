import { error } from '@sveltejs/kit';
import { IS_INSTALLED_USERLAND_TARGET } from '$lib/runtime/frontend-target';
import type { PageLoad } from './$types';

export const load: PageLoad = () => {
	if (!IS_INSTALLED_USERLAND_TARGET) throw error(404, 'Not found');
	return {};
};
