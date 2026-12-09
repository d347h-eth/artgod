import {
	APP_DEPLOYMENT_MODE,
	PUBLIC_APP_DEPLOYMENT_ENV_KEY,
	parseAppDeploymentMode,
	parseAppDeploymentConfig,
	isPublicDeployment,
	matchesPublicCollectionScope,
	type AppDeploymentMode,
	type PublicCollectionScope
} from '@artgod/shared/config/deployment';

export type { PublicCollectionScope } from '@artgod/shared/config/deployment';
export type FrontendDeploymentMode = AppDeploymentMode;

const FRONTEND_DEPLOYMENT_MODE = parseAppDeploymentMode(
	readPublicDeploymentEnv(PUBLIC_APP_DEPLOYMENT_ENV_KEY.Mode)
);
export const IS_PUBLIC_DEPLOYMENT = isPublicDeployment(FRONTEND_DEPLOYMENT_MODE);

/** Legacy compiled singleton only. Multi-site scope always comes from request loader data. */
export const LEGACY_PUBLIC_COLLECTION_SCOPE: PublicCollectionScope | null =
	FRONTEND_DEPLOYMENT_MODE === APP_DEPLOYMENT_MODE.PublicSingleCollection
		? parseAppDeploymentConfig({
				[PUBLIC_APP_DEPLOYMENT_ENV_KEY.Mode]: FRONTEND_DEPLOYMENT_MODE,
				[PUBLIC_APP_DEPLOYMENT_ENV_KEY.ChainRef]: readPublicDeploymentEnv(
					PUBLIC_APP_DEPLOYMENT_ENV_KEY.ChainRef
				),
				[PUBLIC_APP_DEPLOYMENT_ENV_KEY.CollectionRef]: readPublicDeploymentEnv(
					PUBLIC_APP_DEPLOYMENT_ENV_KEY.CollectionRef
				)
			}).publicCollectionScope
		: null;

export function getFrontendDeploymentMode(): FrontendDeploymentMode {
	return FRONTEND_DEPLOYMENT_MODE;
}

export const matchesPublicCollectionRoute = matchesPublicCollectionScope;

export function publicCollectionTokensPath(): string {
	return '/';
}

export function publicCollectionActivityPath(): string {
	return '/activity';
}

export function publicCollectionBiddingPath(): string {
	return '/bidding';
}

export function publicCollectionHoldersPath(): string {
	return '/holders';
}

export function publicCollectionBlockspacePath(): string {
	return '/blockspace';
}

export function publicCollectionExtensionPagePath(extensionKey: string, pageRef: string): string {
	return `/extensions/${encodeURIComponent(extensionKey)}/${encodeURIComponent(pageRef)}`;
}

export function publicCollectionOwnerTokensPath(ownerRef: string): string {
	return `/holders/${encodeURIComponent(ownerRef)}`;
}

export function publicCollectionTokenDetailPath(tokenRef: string): string {
	return `/${encodeURIComponent(tokenRef)}`;
}

export function collectionBiddingNavigationVisibilityForDeployment(): {
	showOffers: boolean;
} {
	return {
		showOffers: true
	};
}

function readPublicDeploymentEnv(key: string): string {
	return ((import.meta.env as Record<string, string | undefined>)[key] ?? '').trim();
}
