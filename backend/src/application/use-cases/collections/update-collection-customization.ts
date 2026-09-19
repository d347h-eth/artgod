import type { TraitReadContext } from "@artgod/shared/types/trait-catalog";
import {
    type CatalogRequest,
    type CatalogScopeReadPort,
    resolveTraitScope,
} from "./collection-views.js";
import {
    DIRECT_MUTATION_UNIT,
    type MutationUnitOfWorkPort,
} from "../../security/mutation-unit-of-work.js";
import type {
    ChainRecord,
    CollectionCustomization,
    CollectionCustomizationSourceKind,
    ImageCachePolicyConfig,
    CollectionListItem,
    MediaPurposePolicyConfig,
    TraitFacet,
    TraitFilterPresentationConfig,
    TraitSummaryTemplateConfig,
} from "@artgod/shared/types";
import {
    IMAGE_CACHE_MODE,
    isImageCachePolicyActive,
} from "@artgod/shared/media/token-image-cache";
import { TOKEN_IMAGE_CACHE_REFRESH_REASON } from "@artgod/shared/media/token-image-cache-jobs";

export type UpdateCollectionCustomizationInput = CatalogRequest & {
    chainRef: string;
    collectionRef: string;
    traitFilterPresentation: {
        selectedSource: CollectionCustomizationSourceKind;
        userConfig: TraitFilterPresentationConfig;
    };
    tokenCardTraitSummaryTemplate: {
        selectedSource: CollectionCustomizationSourceKind;
        userConfig: TraitSummaryTemplateConfig;
    };
    activityRowTraitSummaryTemplate: {
        selectedSource: CollectionCustomizationSourceKind;
        userConfig: TraitSummaryTemplateConfig;
    };
    imageCachePolicy: {
        selectedSource: CollectionCustomizationSourceKind;
        userConfig: ImageCachePolicyConfig;
    };
    mediaPurposePolicy: {
        selectedSource: CollectionCustomizationSourceKind;
        userConfig: MediaPurposePolicyConfig;
    };
};

export type UpdateCollectionCustomizationOutput = {
    chain: ChainRecord;
    collection: CollectionListItem;
    customization: CollectionCustomization;
};

export class UpdateCollectionCustomizationUseCase {
    constructor(
        readonly defaultChainId: number,
        readonly chainRefResolverPort: {
            resolveChainRef(
                chainRef: string | undefined,
                defaultPublicChainId: number,
            ): ChainRecord;
        },
        readonly collectionReadPort: CatalogScopeReadPort & {
            resolveCollectionRef(
                chainId: number,
                collectionRef: string,
            ): CollectionListItem;
            listCollectionTraitFacets(
                chainId: number,
                collectionId: number,
                owner?: string,
                options?: {
                    traitContext?: TraitReadContext;
                    keys?: readonly string[];
                },
            ): TraitFacet[];
        },
        readonly customizationWritePort: {
            updateTraitFilterPresentationState(params: {
                traitContext?: TraitReadContext;
                chainId: number;
                collectionId: number;
                selectedSource: CollectionCustomizationSourceKind;
                userConfig: TraitFilterPresentationConfig;
                availableTraitKeys?: string[];
            }): CollectionCustomization["traitFilterPresentation"];
            updateTokenCardTraitSummaryTemplateState(params: {
                traitContext?: TraitReadContext;
                chainId: number;
                collectionId: number;
                selectedSource: CollectionCustomizationSourceKind;
                userConfig: TraitSummaryTemplateConfig;
            }): CollectionCustomization["tokenCardTraitSummaryTemplate"];
            updateActivityRowTraitSummaryTemplateState(params: {
                traitContext?: TraitReadContext;
                chainId: number;
                collectionId: number;
                selectedSource: CollectionCustomizationSourceKind;
                userConfig: TraitSummaryTemplateConfig;
            }): CollectionCustomization["activityRowTraitSummaryTemplate"];
            getImageCachePolicyState(params: {
                chainId: number;
                collectionId: number;
            }): CollectionCustomization["imageCachePolicy"];
            updateImageCachePolicyState(params: {
                chainId: number;
                collectionId: number;
                selectedSource: CollectionCustomizationSourceKind;
                userConfig: ImageCachePolicyConfig;
            }): CollectionCustomization["imageCachePolicy"];
            updateMediaPurposePolicyState(params: {
                chainId: number;
                collectionId: number;
                selectedSource: CollectionCustomizationSourceKind;
                userConfig: MediaPurposePolicyConfig;
            }): CollectionCustomization["mediaPurposePolicy"];
        },
        readonly imageCachePolicyTransitionPort: {
            deleteCollectionImageCache(input: {
                chainId: number;
                collectionId: number;
            }): void;
            publishCollectionImageCacheRefresh(input: {
                chainId: number;
                collectionId: number;
                requestedMaxDimension: number | null;
                imageCacheMode: ImageCachePolicyConfig["imageCacheMode"];
                reason: typeof TOKEN_IMAGE_CACHE_REFRESH_REASON.PolicyRefresh;
            }): void;
        },
        private readonly mutationUnit: MutationUnitOfWorkPort = DIRECT_MUTATION_UNIT,
    ) {}

    async updateCollectionCustomization(
        input: UpdateCollectionCustomizationInput,
    ): Promise<UpdateCollectionCustomizationOutput> {
        return this.mutationUnit.run(() => this.applyMutation(input));
    }

    private applyMutation(
        input: UpdateCollectionCustomizationInput,
    ): UpdateCollectionCustomizationOutput {
        const chain = this.chainRefResolverPort.resolveChainRef(
            input.chainRef,
            this.defaultChainId,
        );
        const collection = this.collectionReadPort.resolveCollectionRef(
            chain.publicChainId,
            input.collectionRef,
        );
        const { traitContext, aggregateFacetKeys } = resolveTraitScope(
            this.collectionReadPort,
            collection,
            input,
        );
        const traitKeys = this.collectionReadPort
            .listCollectionTraitFacets(
                chain.publicChainId,
                collection.collectionId,
                undefined,
                { traitContext, keys: aggregateFacetKeys },
            )
            .map((facet) => facet.key);
        const previousImageCachePolicy =
            this.customizationWritePort.getImageCachePolicyState({
                chainId: chain.publicChainId,
                collectionId: collection.collectionId,
            });
        const traitFilterPresentation =
            this.customizationWritePort.updateTraitFilterPresentationState({
                traitContext,
                chainId: chain.publicChainId,
                collectionId: collection.collectionId,
                selectedSource: input.traitFilterPresentation.selectedSource,
                userConfig: input.traitFilterPresentation.userConfig,
                availableTraitKeys: traitKeys,
            });
        const tokenCardTraitSummaryTemplate =
            this.customizationWritePort.updateTokenCardTraitSummaryTemplateState(
                {
                    traitContext,
                    chainId: chain.publicChainId,
                    collectionId: collection.collectionId,
                    selectedSource:
                        input.tokenCardTraitSummaryTemplate.selectedSource,
                    userConfig: input.tokenCardTraitSummaryTemplate.userConfig,
                },
            );
        const activityRowTraitSummaryTemplate =
            this.customizationWritePort.updateActivityRowTraitSummaryTemplateState(
                {
                    traitContext,
                    chainId: chain.publicChainId,
                    collectionId: collection.collectionId,
                    selectedSource:
                        input.activityRowTraitSummaryTemplate.selectedSource,
                    userConfig:
                        input.activityRowTraitSummaryTemplate.userConfig,
                },
            );
        const imageCachePolicy =
            this.customizationWritePort.updateImageCachePolicyState({
                chainId: chain.publicChainId,
                collectionId: collection.collectionId,
                selectedSource: input.imageCachePolicy.selectedSource,
                userConfig: input.imageCachePolicy.userConfig,
            });
        const mediaPurposePolicy =
            this.customizationWritePort.updateMediaPurposePolicyState({
                chainId: chain.publicChainId,
                collectionId: collection.collectionId,
                selectedSource: input.mediaPurposePolicy.selectedSource,
                userConfig: input.mediaPurposePolicy.userConfig,
            });

        this.applyImageCachePolicyTransition({
            chainId: chain.publicChainId,
            collectionId: collection.collectionId,
            previous: previousImageCachePolicy.effectiveConfig,
            next: imageCachePolicy.effectiveConfig,
        });

        return {
            chain,
            collection,
            customization: {
                traitFilterPresentation,
                tokenCardTraitSummaryTemplate,
                activityRowTraitSummaryTemplate,
                imageCachePolicy,
                mediaPurposePolicy,
            },
        };
    }

    private applyImageCachePolicyTransition(input: {
        chainId: number;
        collectionId: number;
        previous: ImageCachePolicyConfig;
        next: ImageCachePolicyConfig;
    }): void {
        if (input.next.imageCacheMode === IMAGE_CACHE_MODE.Off) {
            if (isImageCachePolicyActive(input.previous)) {
                this.imageCachePolicyTransitionPort.deleteCollectionImageCache(
                    input,
                );
            }
            return;
        }

        if (!sameImageCachePolicy(input.previous, input.next)) {
            this.imageCachePolicyTransitionPort.publishCollectionImageCacheRefresh(
                {
                    chainId: input.chainId,
                    collectionId: input.collectionId,
                    requestedMaxDimension: input.next.maxDimension,
                    imageCacheMode: input.next.imageCacheMode,
                    reason: TOKEN_IMAGE_CACHE_REFRESH_REASON.PolicyRefresh,
                },
            );
        }
    }
}

function sameImageCachePolicy(
    left: ImageCachePolicyConfig,
    right: ImageCachePolicyConfig,
): boolean {
    return (
        left.imageCacheMode === right.imageCacheMode &&
        left.maxDimension === right.maxDimension
    );
}
