import { tokenReturnState } from '$lib/token-browser-query';
import { optionalBiddingRead } from '$lib/catalog-bidding';
import { copyCatalogScope } from '$lib/collection-view';
import { publicCollectionScopeForLoad } from '$lib/runtime/public-site-context';
import { error, redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';
import { COLLECTION_MEDIA_MODE_OPTIONS, COLLECTION_MEDIA_MODES } from '@artgod/shared/extensions';
import {
	BackendApiError,
	getCollectionBiddingPriceTiers,
	getRuntimeConfig,
	getTokenBiddingBidBook,
	getTokenBiddingJob,
	getTokenDetail
} from '$lib/backend-api';
import { defaultBiddingCollectionSettings } from '$lib/bidding-collection-settings';
import { emptyBiddingBidBook } from '$lib/bidding-empty-state';
import { parseShowMutedBidBook } from '$lib/bidding-query';
import {
	MEDIA_MODE_QUERY_PARAM,
	MEDIA_PREFERENCE_QUERY_PARAM,
	MEDIA_VARIANT_QUERY_PARAM,
	buildTokenMediaQuery,
	normalizeMediaMode,
	normalizeMediaPreferenceValue
} from '$lib/media-mode';
import { withQuery } from '$lib/route-paths';
import { defaultTraitFilterPresentationState } from '$lib/trait-filter-presentation';
import {
	IS_PUBLIC_DEPLOYMENT,
	matchesPublicCollectionRoute,
	publicCollectionTokenDetailPath
} from '$lib/runtime/public-deployment';
import { IS_ADMIN_FRONTEND_TARGET } from '$lib/runtime/frontend-target';

export const load: PageLoad = async ({ parent, fetch, params, url }) => {
	const layout = await parent();
	if (IS_PUBLIC_DEPLOYMENT) {
		const publicScope = publicCollectionScopeForLoad(layout);
		if (!matchesPublicCollectionRoute(publicScope, params.chain_ref, params.collection_ref)) {
			throw error(404, 'Not found');
		}
		throw redirect(
			307,
			withQuery(publicCollectionTokenDetailPath(params.token_ref), url.searchParams)
		);
	}

	const { backPath, backQuery } = tokenReturnState(url);
	const mediaMode = normalizeMediaMode(url.searchParams.get(MEDIA_MODE_QUERY_PARAM));
	const mediaPreference = normalizeMediaPreferenceValue(
		url.searchParams.get(MEDIA_PREFERENCE_QUERY_PARAM)
	);
	const mediaVariant = normalizeMediaMode(url.searchParams.get(MEDIA_VARIANT_QUERY_PARAM));

	if (IS_ADMIN_FRONTEND_TARGET) {
		return {
			chain: null,
			collection: null,
			media: {
				selectedMode: COLLECTION_MEDIA_MODES.Snapshot,
				defaultMode: COLLECTION_MEDIA_MODES.Snapshot,
				availableModes: [COLLECTION_MEDIA_MODE_OPTIONS.Snapshot],
				preference: null,
				selectedVariant: null,
				defaultVariant: null,
				availableVariants: []
			},
			token: null,
			biddingSettings: defaultBiddingCollectionSettings(),
			priceTiers: [],
			traitFilterPresentation: defaultTraitFilterPresentationState(),
			tokenBiddingBidBook: emptyBiddingBidBook(),
			showMuted: parseShowMutedBidBook(url.searchParams),
			backPath,
			backQuery
		};
	}

	try {
		// Load the token detail and its token-scoped bidding job together for the page shell.
		const [
			response,
			biddingJobResponse,
			biddingBidBookResponse,
			priceTiersResponse,
			runtimeConfigResponse
		] = await Promise.all([
			getTokenDetail(
				fetch,
				params.chain_ref,
				params.collection_ref,
				params.token_ref,
				copyCatalogScope(
					buildTokenMediaQuery({ mediaMode, mediaPreference, mediaVariant }),
					url.searchParams
				)
			),
			optionalBiddingRead(
				getTokenBiddingJob(fetch, params.chain_ref, params.collection_ref, params.token_ref)
			),
			optionalBiddingRead(
				getTokenBiddingBidBook(
					fetch,
					params.chain_ref,
					params.collection_ref,
					params.token_ref,
					copyCatalogScope(new URLSearchParams(), url.searchParams)
				)
			),
			optionalBiddingRead(
				getCollectionBiddingPriceTiers(fetch, params.chain_ref, params.collection_ref)
			),
			getRuntimeConfig(fetch)
		]);
		const biddingAvailable = !!(biddingJobResponse && biddingBidBookResponse && priceTiersResponse);
		return {
			chain: response.chain,
			collection: response.collection,
			media: response.media,
			token: response.token,
			biddingAvailable,
			biddingSettings: biddingAvailable
				? priceTiersResponse.settings
				: defaultBiddingCollectionSettings(),
			priceTiers: biddingAvailable ? priceTiersResponse.tiers : [],
			trustOpenSeaSignedZoneTraitOffers:
				runtimeConfigResponse.bidding.trustOpenSeaSignedZoneTraitOffers,
			traitFilterPresentation: response.traitFilterPresentation,
			tokenBiddingJob: biddingAvailable ? biddingJobResponse.job : null,
			tokenBiddingBidBook: biddingAvailable
				? biddingBidBookResponse.bidBook
				: emptyBiddingBidBook(),
			bidBookLiveRefreshConfig: runtimeConfigResponse.bidding.bidBookLiveRefresh,
			showMuted: parseShowMutedBidBook(url.searchParams),
			backPath,
			backQuery
		};
	} catch (cause) {
		toKitError(cause);
	}
};

function toKitError(cause: unknown): never {
	if (cause instanceof BackendApiError) {
		throw error(cause.status, cause.message);
	}
	throw error(500, 'Backend request failed');
}
