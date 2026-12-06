import { describe, expect, it, vi } from "vitest";
import {
    BOOTSTRAP_ENUMERATION_MODE,
    BOOTSTRAP_METADATA_MODE,
    BOOTSTRAP_RUN_STATUS,
    BOOTSTRAP_STEP_KEY,
} from "@artgod/shared/bootstrap/pipeline";
import { BOOTSTRAP_RUN_EVENT_CODE } from "@artgod/shared/bootstrap/run-events";
import { IMAGE_CACHE_MODE } from "@artgod/shared/media/token-image-cache";
import { TOKEN_METADATA_IMAGE_SOURCE_FIELD } from "@artgod/shared/media/token-metadata-image-source";
import {
    BootstrapEnumerationExecutor,
    BOOTSTRAP_ENUMERATION_EXECUTOR_OUTCOME,
    type BootstrapEnumerationResolverPort,
    type BootstrapEnumerationStepsPort,
    type BootstrapEnumerationRunsPort,
} from "../src/application/bootstrap-enumeration-executor.js";
import type { BootstrapInventoryStore } from "../src/application/bootstrap-inventory.js";
import { MemoryInventoryPages } from "./helpers/bootstrap-inventory.js";
import { COLLECTION_STANDARD } from "../src/domain/collections.js";
import type { BootstrapRunDefinition } from "../src/ports/bootstrap-runs.js";

const TEST_CONTRACT_ADDRESS = "0x0000000000000000000000000000000000000001";
const TEST_ANCHOR = {
    anchorBlock: 100,
    anchorHash:
        "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    anchorTimestamp: 1726000000,
} as const;

function fixture(enumerate: BootstrapEnumerationResolverPort["enumerate"]) {
    const memory = new MemoryInventoryPages();
    const inventory: BootstrapInventoryStore = {
        open: () => ({ ...memory.position }),
        saveTokens: (_claim, _previous, page) => {
            memory.saveTokens(page);
            return { ...memory.position };
        },
        saveCandidates: vi.fn(),
        listCandidates: vi.fn(),
        candidateCount: vi.fn(),
        discard: vi.fn(),
        verifyComplete: vi.fn(),
    };
    const steps = {
        ownsSnapshotLease: vi.fn(() => true),
        writeSnapshotStep: vi.fn((_claim, _key, write) => {
            write();
            return true;
        }),
        completeEnumeration: vi.fn(() => true),
        markStepFailedTerminal: vi.fn(),
        updateStepProgress: vi.fn(),
        updateStepResult: vi.fn(),
    } satisfies BootstrapEnumerationStepsPort;
    const runs = {
        updateRunStatus: vi.fn(),
        appendRunEvent: vi.fn(),
    } satisfies BootstrapEnumerationRunsPort;
    const run = buildRun();
    const executor = new BootstrapEnumerationExecutor(
        { enumerate },
        inventory,
        runs,
        steps,
        1000,
    );
    return {
        memory,
        steps,
        runs,
        inventory,
        execute: () =>
            executor.execute({
                run,
                anchor: TEST_ANCHOR,
                leaseOwner: "test",
                metadataBatchSize: 2,
                traceId: "test",
            }),
    };
}
describe("enumeration metadata handoff", () => {
    it("publishes the first present token in source order and the seeded count", async () => {
        const f = fixture(async ({ pages }) => {
            pages.saveTokens({
                checked: 2,
                total: 3,
                tokens: [{ tokenId: "200" }],
            });
            pages.saveTokens({
                checked: 3,
                total: 3,
                tokens: [{ tokenId: "0" }],
            });
        });
        expect(await f.execute()).toMatchObject({
            outcome: BOOTSTRAP_ENUMERATION_EXECUTOR_OUTCOME.MetadataQueued,
            tokenCount: 2,
        });
        expect(f.steps.completeEnumeration).toHaveBeenCalledWith(
            expect.objectContaining({ firstTokenId: "200", tokenCount: 2 }),
        );
        expect(f.inventory.verifyComplete).toHaveBeenCalledOnce();
        expect(
            f.runs.appendRunEvent.mock.calls.map(([event]) => event.eventCode),
        ).toContain(BOOTSTRAP_RUN_EVENT_CODE.MetadataTasksSeeded);
    });
    it("writes fine progress and only records intermediate thousand-token events", async () => {
        const f = fixture(async ({ pages }) => {
            for (const checked of [100, 1050, 1100])
                pages.saveTokens({
                    checked,
                    total: 1100,
                    tokens: [{ tokenId: String(checked) }],
                });
        });
        await f.execute();
        expect(f.steps.updateStepProgress).toHaveBeenCalledWith(
            41,
            BOOTSTRAP_STEP_KEY.Enumeration,
            { completed: 100, total: 1100 },
        );
        const events = f.runs.appendRunEvent.mock.calls
            .map(([event]) => event)
            .filter(
                (event) =>
                    event.eventCode ===
                    BOOTSTRAP_RUN_EVENT_CODE.MetadataEnumerationProgress,
            );
        expect(events).toHaveLength(1);
        expect(JSON.parse(events[0].payloadJson)).toEqual({
            resolved: 1000,
            total: 1100,
        });
    });
    it.each(["empty", "RPC", "seed"])(
        "keeps metadata blocked on %s failure",
        async (kind) => {
            const f = fixture(async ({ pages }) => {
                if (kind === "RPC") throw new Error("history unavailable");
                if (kind === "seed")
                    pages.saveTokens({
                        checked: 1,
                        total: 1,
                        tokens: [{ tokenId: "1" }],
                    });
            });
            if (kind === "seed")
                vi.spyOn(f.inventory, "saveTokens").mockImplementation(() => {
                    throw new Error("seed failed");
                });
            await expect(f.execute()).rejects.toThrow();
            expect(f.steps.completeEnumeration).not.toHaveBeenCalled();
            expect(f.steps.markStepFailedTerminal).toHaveBeenCalledWith(
                expect.objectContaining({
                    stepKey: BOOTSTRAP_STEP_KEY.Enumeration,
                }),
            );
            expect(f.runs.updateRunStatus).toHaveBeenCalledWith(
                41,
                BOOTSTRAP_RUN_STATUS.Failed,
                expect.anything(),
            );
        },
    );
});

function buildRun(): BootstrapRunDefinition {
    return {
        runId: 41,
        chainId: 1,
        collectionId: 7,
        requestSlug: "milady-by-remilia-corporation",
        requestAddress: TEST_CONTRACT_ADDRESS,
        requestStandard: COLLECTION_STANDARD.Erc721,
        imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
        animationSourceField: null,
        requestExtensionKey: null,
        metadataMode: BOOTSTRAP_METADATA_MODE.BestEffort,
        enumerationMode: BOOTSTRAP_ENUMERATION_MODE.Enumerable,
        manualTokenIdsJson: null,
        manualRangeStartTokenId: null,
        manualRangeTotalSupply: null,
        imageCacheMode: IMAGE_CACHE_MODE.CacheOnce,
        imageCacheMaxDimension: 1024,
        deploymentBlock: null,
        status: BOOTSTRAP_RUN_STATUS.Metadata,
        anchorBlock: TEST_ANCHOR.anchorBlock,
        anchorBlockHash: TEST_ANCHOR.anchorHash,
        anchorBlockTimestamp: TEST_ANCHOR.anchorTimestamp,
    };
}
