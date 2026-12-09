import { APP_COMMIT, APP_VERSION } from './app-version';
import { getFrontendBuildTarget } from './frontend-target';
import { getFrontendDeploymentMode, LEGACY_PUBLIC_COLLECTION_SCOPE } from './public-deployment';
import type { LifecycleEventMeta } from './lifecycle/core/types';

/** Selected compiled frontend settings, rather than the machine's current .env. */
export function appBuildContext(): LifecycleEventMeta {
	return {
		frontendVersion: APP_VERSION,
		frontendCommit: APP_COMMIT,
		frontendBuildTarget: getFrontendBuildTarget(),
		frontendDeploymentMode: getFrontendDeploymentMode(),
		compiledPublicChainRef: LEGACY_PUBLIC_COLLECTION_SCOPE?.chainRef ?? '',
		compiledPublicCollectionRef: LEGACY_PUBLIC_COLLECTION_SCOPE?.collectionRef ?? ''
	};
}
