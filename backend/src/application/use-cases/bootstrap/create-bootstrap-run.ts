import { parseMetadataUrlOverride } from "@artgod/shared/media/metadata-url-override";
import {
    parseBootstrapScope,
    bootstrapScopeModel,
    BootstrapScopeValidationError,
    type BootstrapScope,
} from "@artgod/shared/bootstrap/scope";
import {
    DIRECT_MUTATION_UNIT,
    type MutationUnitOfWorkPort,
} from "../../security/mutation-unit-of-work.js";
import {
    BootstrapConflictError,
    BOOTSTRAP_NON_FAILED_RUN_CONFLICT_MESSAGE,
    BootstrapValidationError,
    type CreateBootstrapRunInput,
    type CreateBootstrapRunOutput,
} from "./types.js";
import {
    EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND,
    type CollectionExtensionKey,
    type EmbeddedCollectionExtensionScope,
    type EmbeddedCollectionExtensionScopeKind,
} from "@artgod/shared/extensions";
import {
    COLLECTION_STANDARD,
    COLLECTION_CUSTOMIZATION_SOURCE_KIND,
    COLLECTION_STATUS,
    type CollectionCustomizationSourceKind,
    type ImageCachePolicyFeatureState,
} from "@artgod/shared/types";
import type { OpenSeaIntegrationStatus } from "@artgod/shared/config/opensea-integration";
import type {
    BootstrapCommandQueuePort,
    BootstrapRunsWritePort,
    ChainRefResolverPort,
} from "./ports.js";
import { planBootstrapRunSteps } from "./bootstrap-pipeline-planner.js";
import {
    BOOTSTRAP_METADATA_MODE,
    BOOTSTRAP_ENUMERATION_MODE,
} from "@artgod/shared/bootstrap/pipeline";
import {
    IMAGE_CACHE_MODE,
    defaultImageCachePolicyConfig,
    normalizeImageCachePolicyConfig,
    type ImageCachePolicyConfig,
} from "@artgod/shared/media/token-image-cache";
import { normalizeTokenMetadataAnimationSourceField } from "@artgod/shared/media/token-metadata-animation-source";
import { normalizeTokenMetadataImageSourceField } from "@artgod/shared/media/token-metadata-image-source";
import { BOOTSTRAP_RUN_EVENT_CODE } from "@artgod/shared/bootstrap/run-events";
import {
    BOOTSTRAP_COLLECTION_SLUG_MAX_LENGTH,
    isBootstrapCollectionSlug,
} from "@artgod/shared/config/bootstrap";
import {
    BOOTSTRAP_OUTPUT_STEP as Step,
    BOOTSTRAP_OUTPUT_STATUS as Status,
    type BootstrapOutputReporter,
} from "@artgod/shared/bootstrap/operation-output";

export type EmbeddedCollectionExtensionResolveInput = {
    chainId: number;
    contractAddress: string;
    scope: EmbeddedCollectionExtensionScope;
};

export interface EmbeddedCollectionExtensionResolverPort {
    resolveExtensionKey(
        input: EmbeddedCollectionExtensionResolveInput,
    ): CollectionExtensionKey | null;
}

export class CreateBootstrapRunUseCase {
    constructor(
        private readonly defaultChainId: number,
        private readonly openseaIntegration: OpenSeaIntegrationStatus,
        private readonly chainRefResolverPort: ChainRefResolverPort,
        private readonly bootstrapRunsPort: BootstrapRunsWritePort,
        private readonly embeddedExtensionResolverPort: EmbeddedCollectionExtensionResolverPort,
        private readonly collectionCustomizationPort: {
            updateImageCachePolicyState(params: {
                chainId: number;
                collectionId: number;
                selectedSource: CollectionCustomizationSourceKind;
                userConfig: ImageCachePolicyConfig;
            }): ImageCachePolicyFeatureState;
        },
        private readonly bootstrapQueuePort: BootstrapCommandQueuePort,
        private readonly mutationUnit: MutationUnitOfWorkPort = DIRECT_MUTATION_UNIT,
    ) {}

    async createRun(
        input: CreateBootstrapRunInput,
        report?: BootstrapOutputReporter,
    ): Promise<CreateBootstrapRunOutput> {
        return this.mutationUnit.run(() => this.applyMutation(input, report));
    }

    private applyMutation(
        input: CreateBootstrapRunInput,
        report?: BootstrapOutputReporter,
    ): CreateBootstrapRunOutput {
        report?.({
            step: Step.Definition,
            status: Status.Started,
            message: `Validate collection ${input.slug} · ${input.address}`,
        });
        const chain = this.chainRefResolverPort.resolveChainRef(
            input.chainRef,
            this.defaultChainId,
        );

        const slug = normalizeSlug(input.slug);
        const address = normalizeAddress(input.address);
        const openseaSlug = normalizeOptionalSlug(input.openseaSlug);
        const override = parseMetadataUrlOverride(input.metadataUrlOverride);
        if (override.error) throw new BootstrapValidationError(override.error);
        const imageSourceField = normalizeRequiredImageSourceField(
            input.imageSourceField,
        );
        const animationSourceField = normalizeTokenMetadataAnimationSourceField(
            input.animationSourceField,
        );
        assertOpenSeaSlugIsAllowed(openseaSlug, this.openseaIntegration);
        const metadataMode = input.metadataMode;
        if (
            metadataMode !== BOOTSTRAP_METADATA_MODE.BestEffort &&
            metadataMode !== BOOTSTRAP_METADATA_MODE.Strict
        ) {
            throw new BootstrapValidationError("Invalid metadata mode");
        }
        if (input.standard !== COLLECTION_STANDARD.Erc721) {
            throw new BootstrapValidationError("Only ERC-721 is supported");
        }

        const enumeration = resolveEnumerationInput(input.scope);
        const requestImageCache = resolveImageCacheInput(input.imageCache);
        const requestExtensionKey = resolveRequestedExtensionKey(
            this.embeddedExtensionResolverPort,
            chain.publicChainId,
            address,
            enumeration,
        );

        // Conflict checks use the stored collection definition, never probe success.
        const existing = this.bootstrapRunsPort.findCollectionBySlug(
            chain.publicChainId,
            slug,
        );
        if (existing && existing.status === COLLECTION_STATUS.Live) {
            throw new BootstrapConflictError(
                "This collection has already been bootstrapped and is live, so a new bootstrap run cannot be created for it.",
            );
        }
        if (existing && existing.address !== address) {
            throw new BootstrapValidationError(
                "Slug already belongs to a different contract address",
            );
        }
        if (
            existing &&
            this.bootstrapRunsPort.hasNonFailedRun(
                chain.publicChainId,
                existing.collectionId,
            )
        ) {
            throw new BootstrapConflictError(
                BOOTSTRAP_NON_FAILED_RUN_CONFLICT_MESSAGE,
            );
        }

        const siblingCollections = this.bootstrapRunsPort
            .listCollectionsByAddress(chain.publicChainId, address)
            .filter(
                (collection) =>
                    collection.collectionId !== existing?.collectionId,
            );
        report?.({
            step: Step.Scope,
            status: Status.Started,
            message: `Check scope overlap · ${siblingCollections.length} other collection(s) on this contract`,
        });
        assertCollectionScopeDoesNotOverlap(
            chain.publicChainId,
            siblingCollections,
            enumeration,
            this.bootstrapRunsPort,
        );

        report?.({
            step: Step.Scope,
            status: Status.Succeeded,
            message: "No collection scope overlap",
        });
        const collection = this.bootstrapRunsPort.upsertCollectionForBootstrap({
            chainId: chain.publicChainId,
            slug,
            address,
            openseaSlug,
            standard: COLLECTION_STANDARD.Erc721,
            tokenScopeKind: enumeration.tokenScopeKind,
            scopeStartTokenId: enumeration.scopeStartTokenId,
            scopeTotalSupply: enumeration.scopeTotalSupply,
            metadataUrlOverride: override.value,
            explicitTokenIds: enumeration.explicitTokenIds,
            deploymentBlock: input.deploymentBlock ?? null,
        });

        assertImageCacheSourceMatchesExtension(
            requestImageCache.selectedSource,
            requestExtensionKey,
        );
        report?.({
            step: Step.Definition,
            status: Status.Succeeded,
            message: `Collection definition accepted · ${slug}`,
        });
        const plannedSteps = planBootstrapRunSteps({
            imageCache: requestImageCache.config,
            openseaSlug,
            openseaIntegration: this.openseaIntegration,
            requestExtensionKey,
            sharedContract: input.sharedContract,
        });
        if (
            requestImageCache.selectedSource ===
            COLLECTION_CUSTOMIZATION_SOURCE_KIND.User
        ) {
            this.collectionCustomizationPort.updateImageCachePolicyState({
                chainId: chain.publicChainId,
                collectionId: collection.collectionId,
                selectedSource: requestImageCache.selectedSource,
                userConfig: requestImageCache.config,
            });
        }

        const run = this.bootstrapRunsPort.createRun({
            chainId: chain.publicChainId,
            collectionId: collection.collectionId,
            requestSlug: slug,
            requestOpenseaSlug: openseaSlug,
            requestAddress: address,
            requestStandard: COLLECTION_STANDARD.Erc721,
            imageSourceField,
            animationSourceField,
            requestExtensionKey,
            metadataMode,
            enumerationMode: enumeration.mode,
            manualTokenIdsJson: enumeration.manualTokenIdsJson,
            manualRangeStartTokenId: enumeration.manualRangeStartTokenId,
            manualRangeTotalSupply: enumeration.manualRangeTotalSupply,
            imageCacheMode: requestImageCache.config.imageCacheMode,
            imageCacheMaxDimension: requestImageCache.config.maxDimension,
            deploymentBlock: input.deploymentBlock ?? null,
            steps: plannedSteps,
        });

        this.bootstrapRunsPort.appendRunEvent({
            runId: run.runId,
            chainId: run.chainId,
            collectionId: run.collectionId,
            eventCode: BOOTSTRAP_RUN_EVENT_CODE.RunRequested,
            eventLevel: "info",
            message: "Bootstrap run requested",
            payloadJson: null,
        });

        report?.({
            step: Step.Queue,
            status: Status.Started,
            message: `Queue bootstrap run #${run.runId}`,
        });
        this.bootstrapQueuePort.publishBootstrapStart({
            chainId: run.chainId,
            runId: run.runId,
            collectionId: run.collectionId,
        });

        // The indexer may have progressed or failed this run while publication was pending.
        this.bootstrapRunsPort.queueRequestedRun({
            runId: run.runId,
            chainId: run.chainId,
            collectionId: run.collectionId,
            queuedEvent: {
                eventCode: BOOTSTRAP_RUN_EVENT_CODE.RunQueued,
                eventLevel: "info",
                message: "Bootstrap run queued",
                payloadJson: null,
            },
        });

        const currentRun = this.bootstrapRunsPort.getRunById(
            run.chainId,
            run.runId,
        );
        const createdAt = currentRun?.createdAt ?? run.createdAt;
        const status = currentRun?.status ?? run.status;
        report?.({
            step: Step.Queue,
            status: Status.Succeeded,
            message: `Bootstrap run #${run.runId} queued · collection ${slug}`,
        });
        return {
            runId: run.runId,
            collectionId: run.collectionId,
            status,
            createdAt,
        };
    }
}

export type ResolvedBootstrapImageCache = {
    selectedSource: CollectionCustomizationSourceKind;
    config: ImageCachePolicyConfig;
};

// Normalizes request image-cache settings into the persisted bootstrap policy.
export function resolveImageCacheInput(
    input: CreateBootstrapRunInput["imageCache"],
): ResolvedBootstrapImageCache {
    if (!input) {
        return {
            selectedSource: COLLECTION_CUSTOMIZATION_SOURCE_KIND.User,
            config: defaultImageCachePolicyConfig(),
        };
    }
    if (
        input.imageCacheMode === IMAGE_CACHE_MODE.Off &&
        input.maxDimension !== null
    ) {
        return {
            selectedSource: input.selectedSource,
            config: {
                imageCacheMode: IMAGE_CACHE_MODE.Off,
                maxDimension: null,
            },
        };
    }
    const normalized = normalizeImageCachePolicyConfig(input);
    if (normalized.imageCacheMode !== input.imageCacheMode) {
        throw new BootstrapValidationError("Invalid image cache mode");
    }
    if (normalized.maxDimension !== input.maxDimension) {
        throw new BootstrapValidationError("Invalid image cache dimension");
    }
    return {
        selectedSource: input.selectedSource,
        config: normalized,
    };
}

function normalizeRequiredImageSourceField(raw: string): string {
    const value = normalizeTokenMetadataImageSourceField(raw);
    if (!value) {
        throw new BootstrapValidationError("Image source field is required");
    }
    return value;
}

// Guards extension-sourced image-cache policies against unmatched collections.
export function assertImageCacheSourceMatchesExtension(
    selectedSource: CollectionCustomizationSourceKind,
    requestExtensionKey: CollectionExtensionKey | null,
): void {
    if (
        selectedSource === COLLECTION_CUSTOMIZATION_SOURCE_KIND.Extension &&
        !requestExtensionKey
    ) {
        throw new BootstrapValidationError(
            "Image cache extension source requires an embedded extension match",
        );
    }
}

function assertOpenSeaSlugIsAllowed(
    openseaSlug: string | null,
    openseaIntegration: OpenSeaIntegrationStatus,
): void {
    if (!openseaSlug || openseaIntegration.enabled) {
        return;
    }

    throw new BootstrapValidationError(
        openseaIntegration.reason ?? "OpenSea integration is disabled",
    );
}

// Resolves the embedded extension key for the requested bootstrap token scope.
export function resolveRequestedExtensionKey(
    embeddedExtensionResolverPort: EmbeddedCollectionExtensionResolverPort,
    chainId: number,
    address: string,
    enumeration: {
        tokenScopeKind: EmbeddedCollectionExtensionScopeKind;
        scopeStartTokenId: string | null;
        scopeTotalSupply: number | null;
        explicitTokenIds: string[];
    },
): CollectionExtensionKey | null {
    return embeddedExtensionResolverPort.resolveExtensionKey({
        chainId,
        contractAddress: address,
        scope: toEmbeddedCollectionExtensionScope(enumeration),
    });
}

function toEmbeddedCollectionExtensionScope(input: {
    tokenScopeKind: EmbeddedCollectionExtensionScopeKind;
    scopeStartTokenId: string | null;
    scopeTotalSupply: number | null;
    explicitTokenIds: string[];
}): EmbeddedCollectionExtensionScope {
    switch (input.tokenScopeKind) {
        case EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.AllContractTokens:
            return {
                kind: EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.AllContractTokens,
            };
        case EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.TokenRange:
            if (
                input.scopeStartTokenId === null ||
                input.scopeTotalSupply === null
            ) {
                throw new BootstrapValidationError(
                    "Token-range scope requires start token and supply",
                );
            }
            return {
                kind: EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.TokenRange,
                startTokenId: input.scopeStartTokenId,
                totalSupply: input.scopeTotalSupply,
            };
        case EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.ExplicitTokenIds:
            return {
                kind: EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.ExplicitTokenIds,
                tokenIds: input.explicitTokenIds,
            };
    }

    throw new BootstrapValidationError(
        `Unsupported token scope kind: ${String(input.tokenScopeKind)}`,
    );
}

function normalizeSlug(raw: string): string {
    const value = raw.trim().toLowerCase();
    if (!value) {
        throw new BootstrapValidationError("Slug is required");
    }
    if (!isBootstrapCollectionSlug(value)) {
        throw new BootstrapValidationError(
            value.length > BOOTSTRAP_COLLECTION_SLUG_MAX_LENGTH
                ? "Slug is too long"
                : "Invalid slug",
        );
    }
    return value;
}

function normalizeOptionalSlug(raw: string | undefined): string | null {
    if (raw === undefined) return null;
    const value = raw.trim();
    if (!value) return null;
    return normalizeSlug(value);
}

function normalizeAddress(raw: string): string {
    const value = raw.trim().toLowerCase();
    if (!/^0x[a-f0-9]{40}$/.test(value)) {
        throw new BootstrapValidationError("Invalid address");
    }
    return value;
}

function resolveEnumerationInput(input: BootstrapScope): {
    mode: "enumerable" | "manual_token_ids" | "manual_range";
    tokenScopeKind: EmbeddedCollectionExtensionScopeKind;
    scopeStartTokenId: string | null;
    scopeTotalSupply: number | null;
    explicitTokenIds: string[];
    manualTokenIdsJson: string | null;
    manualRangeStartTokenId: string | null;
    manualRangeTotalSupply: number | null;
} {
    let scope: BootstrapScope;
    try {
        scope = parseBootstrapScope(input);
    } catch (error) {
        if (!(error instanceof BootstrapScopeValidationError)) throw error;
        throw new BootstrapValidationError(error.message);
    }
    return {
        mode: scope.mode,
        ...bootstrapScopeModel(scope).toPersistence(),
        explicitTokenIds:
            scope.mode === BOOTSTRAP_ENUMERATION_MODE.ManualTokenIds
                ? scope.tokenIds
                : [],
        manualTokenIdsJson:
            scope.mode === BOOTSTRAP_ENUMERATION_MODE.ManualTokenIds
                ? JSON.stringify(scope.tokenIds)
                : null,
        manualRangeStartTokenId:
            scope.mode === BOOTSTRAP_ENUMERATION_MODE.ManualRange
                ? scope.startTokenId
                : null,
        manualRangeTotalSupply:
            scope.mode === BOOTSTRAP_ENUMERATION_MODE.ManualRange
                ? scope.tokenCount
                : null,
    };
}

// Protects bootstrap collection scopes from overlapping existing collections.
export function assertCollectionScopeDoesNotOverlap(
    chainId: number,
    siblingCollections: Array<{
        collectionId: number;
        tokenScopeKind: EmbeddedCollectionExtensionScopeKind;
        scopeStartTokenId: string | null;
        scopeTotalSupply: number | null;
        slug: string;
    }>,
    nextScope: {
        tokenScopeKind: EmbeddedCollectionExtensionScopeKind;
        scopeStartTokenId: string | null;
        scopeTotalSupply: number | null;
        explicitTokenIds: string[];
    },
    bootstrapRunsPort: Pick<
        BootstrapRunsWritePort,
        "listCollectionScopeTokenIds"
    >,
): void {
    for (const sibling of siblingCollections) {
        if (
            scopesOverlap(nextScope, {
                tokenScopeKind: sibling.tokenScopeKind,
                scopeStartTokenId: sibling.scopeStartTokenId,
                scopeTotalSupply: sibling.scopeTotalSupply,
                explicitTokenIds:
                    sibling.tokenScopeKind ===
                    EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.ExplicitTokenIds
                        ? bootstrapRunsPort.listCollectionScopeTokenIds(
                              chainId,
                              sibling.collectionId,
                          )
                        : [],
            })
        ) {
            throw new BootstrapConflictError(
                `Collection scope overlaps with existing collection ${sibling.slug}`,
            );
        }
    }
}

function scopesOverlap(
    left: {
        tokenScopeKind: EmbeddedCollectionExtensionScopeKind;
        scopeStartTokenId: string | null;
        scopeTotalSupply: number | null;
        explicitTokenIds: string[];
    },
    right: {
        tokenScopeKind: EmbeddedCollectionExtensionScopeKind;
        scopeStartTokenId: string | null;
        scopeTotalSupply: number | null;
        explicitTokenIds: string[];
    },
): boolean {
    if (
        left.tokenScopeKind ===
            EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.AllContractTokens ||
        right.tokenScopeKind ===
            EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.AllContractTokens
    ) {
        return true;
    }

    if (
        left.tokenScopeKind ===
            EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.TokenRange &&
        right.tokenScopeKind ===
            EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.TokenRange
    ) {
        return rangeOverlapsRange(
            left.scopeStartTokenId,
            left.scopeTotalSupply,
            right.scopeStartTokenId,
            right.scopeTotalSupply,
        );
    }

    if (
        left.tokenScopeKind ===
            EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.TokenRange &&
        right.tokenScopeKind ===
            EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.ExplicitTokenIds
    ) {
        return tokenIdsOverlapRange(
            right.explicitTokenIds,
            left.scopeStartTokenId,
            left.scopeTotalSupply,
        );
    }

    if (
        left.tokenScopeKind ===
            EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.ExplicitTokenIds &&
        right.tokenScopeKind ===
            EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.TokenRange
    ) {
        return tokenIdsOverlapRange(
            left.explicitTokenIds,
            right.scopeStartTokenId,
            right.scopeTotalSupply,
        );
    }

    const rightIds = new Set(right.explicitTokenIds);
    return left.explicitTokenIds.some((tokenId) => rightIds.has(tokenId));
}

function rangeOverlapsRange(
    leftStartTokenId: string | null,
    leftTotalSupply: number | null,
    rightStartTokenId: string | null,
    rightTotalSupply: number | null,
): boolean {
    if (
        leftStartTokenId === null ||
        leftTotalSupply === null ||
        rightStartTokenId === null ||
        rightTotalSupply === null
    ) {
        return false;
    }
    const leftStart = BigInt(leftStartTokenId);
    const leftEnd = leftStart + BigInt(leftTotalSupply - 1);
    const rightStart = BigInt(rightStartTokenId);
    const rightEnd = rightStart + BigInt(rightTotalSupply - 1);
    return leftStart <= rightEnd && rightStart <= leftEnd;
}

function tokenIdsOverlapRange(
    tokenIds: string[],
    rangeStartTokenId: string | null,
    totalSupply: number | null,
): boolean {
    if (rangeStartTokenId === null || totalSupply === null) {
        return false;
    }
    const start = BigInt(rangeStartTokenId);
    const end = start + BigInt(totalSupply - 1);
    return tokenIds.some((tokenId) => {
        const value = BigInt(tokenId);
        return value >= start && value <= end;
    });
}
