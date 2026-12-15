import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeBootstrap } from "@artgod/shared/security/runtime-bootstrap";
import { BiddingPolicyConflictError } from "@artgod/shared/security/bidding-policy";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { TRADING_JOB_STATUS } from "@artgod/shared/types";
import { MtlsBiddingSigningPolicy } from "./mtls-bidding-signing-policy.js";

const respond = vi.fn<(url: URL) => { status?: number; body?: unknown }>();
// Substitute only the transport to exercise partial, stale and invalid wire responses.
vi.mock("node:https", () => ({
    request: (
        url: URL,
        _options: unknown,
        receive: (stream: Readable) => void,
    ) =>
        Object.assign(new EventEmitter(), {
            end() {
                const { status = 200, body } = respond(url);
                const stream = Readable.from([
                    Buffer.from(JSON.stringify(body ?? null)),
                ]);
                receive(Object.assign(stream, { statusCode: status }));
            },
        }),
}));

const bootstrap = {
    role: RUNTIME_SECURITY.roles.tradingBidding,
    backend: {
        url: "https://127.0.0.1:1",
        serverName: "backend.artgod.internal",
    },
    tls: {
        caPem: "ca",
        client: { certificatePem: "client", privateKeyPem: "key" },
    },
} as RuntimeBootstrap;
const summary = {
    chain: { chainId: 1, name: "Ethereum" },
    requestedRevision: 7,
    effectiveRevision: 6,
    contentDigest: "a".repeat(64),
    enabledJobCount: 2,
    unresolvedLeaseCount: 0,
    legacyJobCount: 0,
    invalidatedJobCount: 0,
    collectionCount: 1,
};
const job = (jobId: string) => ({
    jobId,
    revision: 3,
    status: TRADING_JOB_STATUS.Enabled,
    acceptedOperationId: "receipt",
    collectionId: 1,
    contractAddress: `0x${"11".repeat(20)}`,
    openseaSlug: "collection",
});
const firstPage = { ...summary, items: [job("a")], nextCursor: "a" };

beforeEach(() => {
    respond.mockReset();
});

describe("private bidding policy reads", () => {
    it("discards partial pages on conflict and refreshes the pin before reusing a verified workload", async () => {
        const client = new MtlsBiddingSigningPolicy(bootstrap);
        const changed = { ...summary, contentDigest: "b".repeat(64) };
        respond
            .mockReturnValueOnce({ body: summary })
            .mockReturnValueOnce({ body: firstPage })
            .mockReturnValueOnce({ status: 409 })
            .mockReturnValueOnce({ body: changed })
            .mockReturnValueOnce({
                body: {
                    ...changed,
                    items: [job("b"), job("c")],
                    nextCursor: null,
                },
            })
            .mockReturnValueOnce({ body: changed });
        const current = await client.readWorkload();
        expect([...current.jobs.keys()]).toEqual(["b", "c"]);
        const firstContinuation = respond.mock.calls[2][0].searchParams;
        expect(
            firstContinuation.get(RUNTIME_SECURITY.biddingPolicyQuery.cursor),
        ).toBe("a");
        expect(
            firstContinuation.get(
                RUNTIME_SECURITY.biddingPolicyQuery.contentDigest,
            ),
        ).toBe(summary.contentDigest);
        expect(await client.readWorkload()).toBe(current);
        expect(respond).toHaveBeenCalledTimes(6);
        expect(respond.mock.calls.at(-1)?.[0].pathname).toBe(
            RUNTIME_SECURITY.routes.biddingPolicy,
        );
    });

    it.each([
        { name: "duplicate", items: [job("a")], nextCursor: null },
        { name: "skipped cursor", items: [job("b")], nextCursor: "c" },
        { name: "truncated", items: [], nextCursor: null },
        { name: "nonterminal empty", items: [], nextCursor: "a" },
        { name: "overcount", items: [job("b"), job("c")], nextCursor: null },
        {
            name: "unadmitted",
            items: [{ ...job("b"), acceptedOperationId: "" }],
            nextCursor: null,
        },
        {
            name: "paused",
            items: [{ ...job("b"), status: TRADING_JOB_STATUS.Paused }],
            nextCursor: null,
        },
    ])(
        "rejects a $name page before publishing its identity index",
        async (page) => {
            const client = new MtlsBiddingSigningPolicy(bootstrap);
            respond
                .mockReturnValueOnce({ body: firstPage })
                .mockReturnValueOnce({ body: { ...summary, ...page } });
            await expect(client.readWorkload(summary)).rejects.toThrow(
                /Bidding|Invalid/,
            );
        },
    );

    it("requires the pinned digest on every page, including when the revision is unchanged", async () => {
        respond.mockReturnValueOnce({ body: firstPage }).mockReturnValueOnce({
            body: {
                ...summary,
                contentDigest: "b".repeat(64),
                items: [job("b")],
                nextCursor: null,
            },
        });
        await expect(
            new MtlsBiddingSigningPolicy(bootstrap).readWorkload(summary),
        ).rejects.toBeInstanceOf(BiddingPolicyConflictError);
    });

    it("uses a fresh exact-job read even with a cached workload and rejects mismatched IDs", async () => {
        const client = new MtlsBiddingSigningPolicy(bootstrap);
        respond
            .mockReturnValueOnce({
                body: {
                    ...summary,
                    items: [job("a"), job("b")],
                    nextCursor: null,
                },
            })
            .mockReturnValueOnce({ body: { ...summary, job: null } })
            .mockReturnValueOnce({ body: { ...summary, job: job("b") } });
        await client.readWorkload(summary);
        expect((await client.readJob("a")).job).toBeNull();
        const url = respond.mock.calls[1][0];
        expect(url.pathname).toBe(RUNTIME_SECURITY.routes.biddingPolicyJob);
        expect(
            url.searchParams.get(RUNTIME_SECURITY.biddingPolicyQuery.jobId),
        ).toBe("a");
        await expect(client.readJob("a")).rejects.toThrow(/wrong job/);
    });

    it("rejects a single page over the private transport limit", async () => {
        respond.mockReturnValueOnce({
            body: "x".repeat(RUNTIME_SECURITY.limits.requestBodyBytes),
        });
        await expect(
            new MtlsBiddingSigningPolicy(bootstrap).readSummary(),
        ).rejects.toThrow(/exceeds limit/);
    });
});
