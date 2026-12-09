import { afterEach, expect, it, vi } from 'vitest';
import {
	APP_DEPLOYMENT_MODE,
	PUBLIC_APP_DEPLOYMENT_ENV_KEY
} from '@artgod/shared/config/deployment';
afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetModules();
});
it('fails closed on an unknown compiled deployment mode', async () => {
	vi.stubEnv(PUBLIC_APP_DEPLOYMENT_ENV_KEY.Mode, 'public-typo');
	await expect(import('./public-deployment')).rejects.toThrow(PUBLIC_APP_DEPLOYMENT_ENV_KEY.Mode);
});
it('requires the legacy compiled scope instead of falling back to local mode', async () => {
	vi.stubEnv(PUBLIC_APP_DEPLOYMENT_ENV_KEY.Mode, APP_DEPLOYMENT_MODE.PublicSingleCollection);
	vi.stubEnv(PUBLIC_APP_DEPLOYMENT_ENV_KEY.ChainRef, '');
	vi.stubEnv(PUBLIC_APP_DEPLOYMENT_ENV_KEY.CollectionRef, '');
	await expect(import('./public-deployment')).rejects.toThrow(
		PUBLIC_APP_DEPLOYMENT_ENV_KEY.ChainRef
	);
});
it('selects public capabilities without a process-global multi-site scope', async () => {
	vi.stubEnv(PUBLIC_APP_DEPLOYMENT_ENV_KEY.Mode, APP_DEPLOYMENT_MODE.PublicReadOnly);
	const deployment = await import('./public-deployment');
	expect(deployment.IS_PUBLIC_DEPLOYMENT).toBe(true);
	expect(deployment.LEGACY_PUBLIC_COLLECTION_SCOPE).toBeNull();
});
