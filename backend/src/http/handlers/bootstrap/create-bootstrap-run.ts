import {
    parseBootstrapScope,
    BootstrapScopeValidationError,
} from "@artgod/shared/bootstrap/scope";
import type { FastifyRequest, FastifyReply } from "fastify";
import {
    BOOTSTRAP_OPERATION,
    type BootstrapOutputReporter,
} from "@artgod/shared/bootstrap/operation-output";
import { bootstrapOperationResponse } from "./operation-response.js";
import { ReadModelBadRequestError } from "@artgod/shared/read-models/errors";
import type {
    CreateBootstrapRunInput,
    CreateBootstrapRunOutput,
} from "../../../application/use-cases/bootstrap/types.js";
import {
    BOOTSTRAP_IMAGE_CACHE_MAX_DIMENSION,
    BOOTSTRAP_IMAGE_CACHE_MIN_DIMENSION,
} from "@artgod/shared/config/bootstrap";
import {
    IMAGE_CACHE_MODE,
    type ImageCacheMode,
} from "@artgod/shared/media/token-image-cache";
import {
    COLLECTION_CUSTOMIZATION_SOURCE_KIND,
    type CollectionCustomizationSourceKind,
} from "@artgod/shared/types";

export type CreateBootstrapRunRoute = {
    Params: {
        chain_ref: string;
    };
    Body: {
        slug?: string;
        address?: string;
        openseaSlug?: string;
        metadataUrlOverride?: string | null;
        imageSourceField?: string;
        animationSourceField?: string | null;
        standard?: string;
        metadataMode?: string;
        scope?: unknown;
        sharedContract?: boolean;
        imageCache?: {
            selectedSource?: unknown;
            imageCacheMode?: unknown;
            maxDimension?: unknown;
        };
        deploymentBlock?: number;
    };
};

type MaybePromise<T> = T | Promise<T>;

export class CreateBootstrapRunHttpAdapter {
    constructor(
        private readonly createBootstrapRunPort: {
            createRun(
                input: CreateBootstrapRunInput,
                report?: BootstrapOutputReporter,
            ): MaybePromise<CreateBootstrapRunOutput>;
        },
    ) {}

    readonly handle = async (
        request: FastifyRequest<CreateBootstrapRunRoute>,
        reply: FastifyReply,
    ) => {
        const input = this.mapRequestToInput(request);
        return bootstrapOperationResponse(
            request,
            reply,
            BOOTSTRAP_OPERATION.Queue,
            async (report) =>
                this.mapOutputToResponse(
                    await this.createBootstrapRunPort.createRun(input, report),
                ),
        );
    };

    private mapRequestToInput(
        request: FastifyRequest<CreateBootstrapRunRoute>,
    ): CreateBootstrapRunInput {
        const body = request.body ?? {};
        const slug = mustString(body.slug, "slug");
        const address = mustString(body.address, "address");
        const openseaSlug = optionalString(body.openseaSlug);
        const imageSourceField = mustString(
            body.imageSourceField,
            "imageSourceField",
        );
        const animationSourceField = optionalString(body.animationSourceField);
        const standard = mustString(body.standard, "standard");
        const metadataMode = mustString(body.metadataMode, "metadataMode");
        let scope;
        try {
            scope = parseBootstrapScope(body.scope);
        } catch (error) {
            if (error instanceof BootstrapScopeValidationError)
                throw new ReadModelBadRequestError(error.message);
            throw error;
        }
        const imageCache = parseImageCacheInput(body.imageCache);
        if (
            body.sharedContract !== undefined &&
            typeof body.sharedContract !== "boolean"
        ) {
            throw new ReadModelBadRequestError(
                "sharedContract must be a boolean",
            );
        }
        const deploymentBlock = parseOptionalPositiveInteger(
            body.deploymentBlock,
            "deploymentBlock",
        );

        return {
            chainRef: request.params.chain_ref,
            slug,
            address,
            openseaSlug: openseaSlug ?? undefined,
            metadataUrlOverride: body.metadataUrlOverride,
            imageSourceField,
            animationSourceField,
            standard: standard as "erc721",
            metadataMode: metadataMode as "strict" | "best_effort",
            scope,
            sharedContract: body.sharedContract,
            imageCache,
            deploymentBlock: deploymentBlock ?? undefined,
        };
    }

    private mapOutputToResponse(
        output: CreateBootstrapRunOutput,
    ): CreateBootstrapRunOutput {
        return output;
    }
}

function mustString(value: unknown, field: string): string {
    if (typeof value !== "string" || !value.trim()) {
        throw new ReadModelBadRequestError(`${field} is required`);
    }
    return value.trim();
}

function optionalString(value: unknown): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") {
        throw new ReadModelBadRequestError("Expected string");
    }
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
}

function parseOptionalPositiveInteger(
    value: unknown,
    field: string,
): number | null {
    if (value === undefined || value === null) return null;
    if (!Number.isInteger(value) || Number(value) <= 0) {
        throw new ReadModelBadRequestError(
            `${field} must be a positive integer`,
        );
    }
    return Number(value);
}

function parseImageCacheInput(
    value: unknown,
): CreateBootstrapRunInput["imageCache"] {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (!value || typeof value !== "object") {
        throw new ReadModelBadRequestError("imageCache must be an object");
    }
    const source = value as {
        selectedSource?: unknown;
        imageCacheMode?: unknown;
        maxDimension?: unknown;
    };
    const selectedSource = parseImageCacheSelectedSource(source.selectedSource);
    const imageCacheMode = parseImageCacheMode(source.imageCacheMode);
    if (imageCacheMode === IMAGE_CACHE_MODE.Off) {
        if (source.maxDimension !== undefined && source.maxDimension !== null) {
            throw new ReadModelBadRequestError(
                "imageCache.maxDimension must be null when image cache mode is off",
            );
        }
        return {
            selectedSource,
            imageCacheMode,
            maxDimension: null,
        };
    }
    if (source.maxDimension === null) {
        return {
            selectedSource,
            imageCacheMode,
            maxDimension: null,
        };
    }
    if (
        !Number.isInteger(source.maxDimension) ||
        Number(source.maxDimension) < BOOTSTRAP_IMAGE_CACHE_MIN_DIMENSION ||
        Number(source.maxDimension) > BOOTSTRAP_IMAGE_CACHE_MAX_DIMENSION
    ) {
        throw new ReadModelBadRequestError(
            "imageCache.maxDimension is invalid",
        );
    }
    return {
        selectedSource,
        imageCacheMode,
        maxDimension: Number(source.maxDimension),
    };
}

function parseImageCacheSelectedSource(
    value: unknown,
): CollectionCustomizationSourceKind {
    if (value === undefined || value === null) {
        return COLLECTION_CUSTOMIZATION_SOURCE_KIND.User;
    }
    if (
        value === COLLECTION_CUSTOMIZATION_SOURCE_KIND.User ||
        value === COLLECTION_CUSTOMIZATION_SOURCE_KIND.Extension
    ) {
        return value;
    }
    throw new ReadModelBadRequestError("imageCache.selectedSource is invalid");
}

function parseImageCacheMode(value: unknown): ImageCacheMode {
    if (
        value === IMAGE_CACHE_MODE.Off ||
        value === IMAGE_CACHE_MODE.CacheOnce ||
        value === IMAGE_CACHE_MODE.RefreshOnMetadata
    ) {
        return value;
    }
    throw new ReadModelBadRequestError("imageCache.imageCacheMode is invalid");
}
