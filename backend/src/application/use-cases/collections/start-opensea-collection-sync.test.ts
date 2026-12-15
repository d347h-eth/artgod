import { describe, expect, it, vi } from "vitest";
import {
    OpenSeaCollectionIdentityVerifier,
    OpenSeaCollectionVerificationTimeoutError,
} from "../../open-sea/open-sea-collection-identity-verifier.js";
import { OpenSeaCollectionSlugProbeAdapter } from "../../../infra/bootstrap/opensea-collection-slug-probe.js";
import {
    OPENSEA_COLLECTION_SLUG_PROBE_ERROR,
    OPENSEA_COLLECTION_SLUG_PROBE_STATUS,
} from "@artgod/shared/opensea/collection-slug-probe";
import {
    OPENSEA_API_KEY_ENV,
    type OpenSeaIntegrationStatus,
} from "@artgod/shared/config/opensea-integration";
import {
    COLLECTION_STATUS,
    OPENSEA_COLLECTION_STATUS,
} from "@artgod/shared/types";
import {
    StartOpenSeaCollectionSyncUseCase,
    type OpenSeaCollectionSyncSlugProbePort,
    type OpenSeaCollectionSyncState,
} from "./start-opensea-collection-sync.js";
import {
    DIRECT_MUTATION_UNIT,
    type MutationUnitOfWorkPort,
} from "../../security/mutation-unit-of-work.js";

const CHAIN = {
    id: 1,
    type: "evm",
    publicChainId: 1,
    slug: "ethereum",
    name: "Ethereum",
};
const COLLECTION_SLUG = "gumbo";
const OPENSEA_SLUG = "gumbo-by-mathias-isaksen";
const CONTRACT_ADDRESS = "0x1111111111111111111111111111111111111111";
const SAMPLE_TOKEN_ID = "462000001";
const ENABLED_OPENSEA_INTEGRATION: OpenSeaIntegrationStatus = {
    enabled: true,
    mode: "auto",
    reason: null,
    missingKeys: [],
    requiredKeys: [OPENSEA_API_KEY_ENV],
};
const COLLECTION: OpenSeaCollectionSyncState = {
    chainId: 1,
    collectionId: 16,
    slug: COLLECTION_SLUG,
    address: CONTRACT_ADDRESS,
    status: COLLECTION_STATUS.Live,
    openseaSlug: null,
    openseaStatus: OPENSEA_COLLECTION_STATUS.Failed,
    openseaLastError: "previous failure",
    sampleTokenId: SAMPLE_TOKEN_ID,
};

describe("StartOpenSeaCollectionSyncUseCase", () => {
    it("a late identity result cannot start sync after its verification deadline", async () => {
        vi.useFakeTimers();
        try {
            let finish!: (value: { slug: string }) => void;
            const delayed = new Promise<{ slug: string }>((resolve) => {
                finish = resolve;
            });
            let signal: AbortSignal | undefined;
            const verifier = new OpenSeaCollectionIdentityVerifier(
                new OpenSeaCollectionSlugProbeAdapter(
                    {
                        resolveCollectionByToken: async (input) => {
                            signal = input.signal;
                            return delayed;
                        },
                    },
                    50,
                ),
            );
            const fixture = makeUseCase(verifier);
            const failure = expect(
                fixture.useCase.startSync({
                    chainRef: CHAIN.slug,
                    collectionRef: COLLECTION_SLUG,
                    openseaSlug: OPENSEA_SLUG,
                }),
            ).rejects.toBeInstanceOf(OpenSeaCollectionVerificationTimeoutError);
            await vi.advanceTimersByTimeAsync(51);
            await failure;
            expect(signal?.aborted).toBe(true);
            finish({ slug: OPENSEA_SLUG });
            await vi.advanceTimersByTimeAsync(1);
            expect(fixture.markPendingInputs).toEqual([]);
            expect(fixture.queueInputs).toEqual([]);
        } finally {
            vi.useRealTimers();
        }
    });
    it("rechecks slug ownership in the commit after verification", async () => {
        let claimed = false;
        const fixture = makeUseCase(
            { resolveVerifiedSlug: async () => OPENSEA_SLUG },
            COLLECTION,
            {
                run: (operation) => {
                    claimed = true;
                    return operation();
                },
            },
            () => (claimed ? { collectionId: 999 } : null),
        );
        await expect(
            fixture.useCase.startSync({
                chainRef: CHAIN.slug,
                collectionRef: COLLECTION_SLUG,
                openseaSlug: OPENSEA_SLUG,
            }),
        ).rejects.toThrow("claimed during verification");
        expect(fixture.markPendingInputs).toEqual([]);
        expect(fixture.queueInputs).toEqual([]);
    });
    it("rejects a collection replaced during verification even with the same contract", async () => {
        const collection = { ...COLLECTION };
        const fixture = makeUseCase(
            { resolveVerifiedSlug: async () => OPENSEA_SLUG },
            collection,
            {
                run: (operation) => {
                    collection.collectionId++;
                    return operation();
                },
            },
        );
        await expect(
            fixture.useCase.startSync({
                chainRef: CHAIN.slug,
                collectionRef: COLLECTION_SLUG,
                openseaSlug: OPENSEA_SLUG,
            }),
        ).rejects.toThrow("identity changed");
        expect(fixture.markPendingInputs).toEqual([]);
    });
    it("probes a live collection through its locally owned sample", async () => {
        const verificationInputs: unknown[] = [];
        const fixture = makeUseCase({
            async resolveVerifiedSlug(input) {
                verificationInputs.push(input);
                return OPENSEA_SLUG;
            },
        });

        const output = await fixture.useCase.probeSlug({
            chainRef: CHAIN.slug,
            collectionRef: COLLECTION_SLUG,
        });

        expect(output).toEqual({
            chain: CHAIN,
            address: CONTRACT_ADDRESS,
            requestedSlug: null,
            status: OPENSEA_COLLECTION_SLUG_PROBE_STATUS.Found,
            slug: OPENSEA_SLUG,
            reason: null,
        });
        expect(verificationInputs).toEqual([
            {
                address: CONTRACT_ADDRESS,
                requestedSlug: null,
                sampleTokenId: SAMPLE_TOKEN_ID,
            },
        ]);
        expect(fixture.markPendingInputs).toEqual([]);
        expect(fixture.queueInputs).toEqual([]);
    });

    it("re-verifies the entered slug before storing it and starting sync", async () => {
        const verificationInputs: unknown[] = [];
        const fixture = makeUseCase({
            async resolveVerifiedSlug(input) {
                verificationInputs.push(input);
                return OPENSEA_SLUG;
            },
        });

        const output = await fixture.useCase.startSync({
            chainRef: CHAIN.slug,
            collectionRef: COLLECTION_SLUG,
            openseaSlug: OPENSEA_SLUG,
        });

        expect(output.openseaStatus).toBe(OPENSEA_COLLECTION_STATUS.Pending);
        expect(verificationInputs).toEqual([
            {
                address: CONTRACT_ADDRESS,
                requestedSlug: OPENSEA_SLUG,
                sampleTokenId: SAMPLE_TOKEN_ID,
            },
        ]);
        expect(fixture.markPendingInputs).toEqual([
            {
                chainId: COLLECTION.chainId,
                collectionId: COLLECTION.collectionId,
                openseaSlug: OPENSEA_SLUG,
            },
        ]);
        expect(fixture.queueInputs).toEqual([
            {
                chainId: COLLECTION.chainId,
                collectionId: COLLECTION.collectionId,
            },
        ]);
    });

    it("requires a local owned sample without querying OpenSea or mutating state", async () => {
        let calls = 0;
        const fixture = makeUseCase(
            {
                async resolveVerifiedSlug() {
                    calls += 1;
                    return OPENSEA_SLUG;
                },
            },
            { ...COLLECTION, sampleTokenId: null },
        );
        await expect(
            fixture.useCase.probeSlug({
                chainRef: CHAIN.slug,
                collectionRef: COLLECTION_SLUG,
            }),
        ).rejects.toThrow(
            OPENSEA_COLLECTION_SLUG_PROBE_ERROR.LocalSampleUnavailable,
        );
        expect(calls).toBe(0);
        expect(fixture.markPendingInputs).toEqual([]);
        expect(fixture.queueInputs).toEqual([]);
    });

    it("does not mutate collection state when identity verification fails", async () => {
        const fixture = makeUseCase({
            async resolveVerifiedSlug() {
                return null;
            },
        });

        await expect(
            fixture.useCase.startSync({
                chainRef: CHAIN.slug,
                collectionRef: COLLECTION_SLUG,
                openseaSlug: "sibling-collection",
            }),
        ).rejects.toThrow(
            "OpenSea could not verify this collection slug; resolve it again",
        );
        expect(fixture.markPendingInputs).toEqual([]);
        expect(fixture.queueInputs).toEqual([]);
    });
});

function makeUseCase(
    slugProbePort: OpenSeaCollectionSyncSlugProbePort,
    collection: OpenSeaCollectionSyncState = COLLECTION,
    mutationUnit: MutationUnitOfWorkPort = DIRECT_MUTATION_UNIT,
    resolveOwner: () => { collectionId: number } | null = () => null,
) {
    const markPendingInputs: unknown[] = [];
    const queueInputs: unknown[] = [];
    const useCase = new StartOpenSeaCollectionSyncUseCase(
        CHAIN.publicChainId,
        ENABLED_OPENSEA_INTEGRATION,
        {
            resolveChainRef() {
                return CHAIN;
            },
        },
        {
            resolveCollectionRef() {
                return { ...collection };
            },
            resolveOpenSeaSlugOwner() {
                return resolveOwner();
            },
            markOpenSeaPending(input) {
                markPendingInputs.push(input);
                return {
                    ...COLLECTION,
                    openseaSlug: input.openseaSlug,
                    openseaStatus: OPENSEA_COLLECTION_STATUS.Pending,
                    openseaLastError: null,
                };
            },
            restoreOpenSeaState() {
                return COLLECTION;
            },
        },
        {
            publishOpenSeaBootstrap(input) {
                queueInputs.push(input);
            },
        },
        slugProbePort,
        mutationUnit,
    );
    return { useCase, markPendingInputs, queueInputs };
}
