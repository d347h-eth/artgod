import { describe, expect, it } from "vitest";
import {
    ApplicationAuthorizationError,
    ApplicationOperationConflictError,
    type ApplicationAuthorityPort,
} from "@artgod/shared/security/application-authority";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import {
    authorizeApplicationPort,
    currentAcceptedOperation,
    currentOperationOutcome,
    digestApplicationInput,
    withApplicationCaller,
} from "./authorized-application.js";

describe("application authority boundary", () => {
    it("orders even collation-equivalent keys by code unit", () => {
        const a = { nested: { "\u00e9": 1, "e\u0301": 2 } };
        const b = { nested: { "e\u0301": 2, "\u00e9": 1 } };
        expect(digestApplicationInput(a)).toBe(digestApplicationInput(b));
    });

    it("distinguishes domain bigint values from user-supplied objects and strings", () => {
        const digests = [
            42n,
            { bigint: "42" },
            "42",
            "42n",
            42,
            { value: 42n },
            "\0n42",
            "\0\0n42",
        ].map((value) => digestApplicationInput([{ value }]));
        expect(new Set(digests).size).toBe(digests.length);
    });

    it("denies receipt lookup on a read-only or unregistered application port before dispatch", async () => {
        let reads = 0;
        const lookup = authorizeApplicationPort(
            { read: () => ++reads },
            RUNTIME_SECURITY.scopes.biddingRead,
            {
                accept: async ({ sessionToken, ...input }) => ({
                    ...input,
                    principalId: "operator",
                    sessionHandle: sessionToken,
                    epoch: "epoch",
                    acceptedAt: new Date().toISOString(),
                }),
            },
            "read-only",
        );
        await withApplicationCaller(
            "browser",
            async () => {
                await expect(lookup.read()).rejects.toBeInstanceOf(
                    ApplicationOperationConflictError,
                );
                expect(currentOperationOutcome()).toBe(
                    RUNTIME_SECURITY.operationOutcomes.unknown,
                );
            },
            "lookup",
            true,
        );
        expect(reads).toBe(0);
    });
    it("keeps optional output reporters callable but outside the accepted command digest", async () => {
        const digests: string[] = [];
        const reports: number[] = [];
        const authority: ApplicationAuthorityPort = {
            accept: async ({ sessionToken, ...input }) => {
                digests.push(input.payloadDigest);
                return {
                    ...input,
                    principalId: sessionToken,
                    sessionHandle: sessionToken,
                    epoch: "epoch",
                    acceptedAt: new Date().toISOString(),
                };
            },
        };
        const port = authorizeApplicationPort(
            {
                execute: (
                    input: { value: number },
                    report?: (value: number) => void,
                ) => {
                    report?.(input.value);
                    return input.value;
                },
            },
            RUNTIME_SECURITY.scopes.catalogConfigure,
            authority,
            "streamed-command",
        );
        expect(
            await withApplicationCaller("operator", () =>
                port.execute({ value: 1 }),
            ),
        ).toBe(1);
        expect(
            await withApplicationCaller("operator", () =>
                port.execute({ value: 1 }, (value) => reports.push(value)),
            ),
        ).toBe(1);
        expect(
            await withApplicationCaller("operator", () =>
                port.execute({ value: 1 }, (value) => reports.push(value + 1)),
            ),
        ).toBe(1);
        expect(new Set(digests).size).toBe(1);
        expect(reports).toEqual([1, 2]);
    });
    it("executes the same input snapshot whose digest was admitted", async () => {
        let admit!: () => void;
        const barrier = new Promise<void>((resolve) => {
            admit = resolve;
        });
        const authority: ApplicationAuthorityPort = {
            accept: async ({ sessionToken, ...input }) => {
                await barrier;
                return {
                    ...input,
                    principalId: sessionToken,
                    sessionHandle: sessionToken,
                    epoch: "epoch",
                    acceptedAt: new Date().toISOString(),
                };
            },
        };
        const port = authorizeApplicationPort(
            {
                write: (input: { nested: { value: number } }) =>
                    input.nested.value,
            },
            RUNTIME_SECURITY.scopes.catalogConfigure,
            authority,
            "catalog",
        );
        const input = { nested: { value: 1 } };
        const pending = withApplicationCaller("operator", () =>
            port.write(input),
        );
        input.nested.value = 999;
        admit();
        expect(await pending).toBe(1);
    });
    it("rejects direct invocation with no admitted caller before any read", async () => {
        let reads = 0;
        let accepts = 0;
        const authority: ApplicationAuthorityPort = {
            accept: async () => {
                accepts++;
                throw new Error("must not accept absent caller");
            },
        };
        const port = authorizeApplicationPort(
            { read: () => ++reads },
            RUNTIME_SECURITY.scopes.catalogRead,
            authority,
            "catalog",
        );
        await expect(port.read()).rejects.toBeInstanceOf(
            ApplicationAuthorizationError,
        );
        expect([reads, accepts]).toEqual([0, 0]);
    });

    it("keeps permission failure ahead of application state", async () => {
        let writes = 0;
        const authority: ApplicationAuthorityPort = {
            accept: async () => {
                throw new ApplicationAuthorizationError(403);
            },
        };
        const port = authorizeApplicationPort(
            { write: () => ++writes },
            RUNTIME_SECURITY.scopes.biddingConfigure,
            authority,
            "bidding",
        );
        await expect(
            withApplicationCaller("read-only", () => port.write()),
        ).rejects.toMatchObject({ statusCode: 403 });
        expect(writes).toBe(0);
    });

    it("isolates concurrent callers and retains accepted work across later revocation", async () => {
        let revoked = false;
        const authority: ApplicationAuthorityPort = {
            accept: async (input) => {
                if (revoked) throw new ApplicationAuthorizationError();
                return {
                    ...input,
                    principalId: input.sessionToken,
                    sessionHandle: input.sessionToken,
                    epoch: "epoch",
                    acceptedAt: new Date().toISOString(),
                };
            },
        };
        let release!: () => void;
        const barrier = new Promise<void>((resolve) => {
            release = resolve;
        });
        const port = authorizeApplicationPort(
            {
                read: async () => {
                    await barrier;
                    return currentAcceptedOperation()?.principalId;
                },
            },
            RUNTIME_SECURITY.scopes.catalogRead,
            authority,
            "catalog",
        );
        const first = withApplicationCaller("first", () => port.read());
        const second = withApplicationCaller("second", () => port.read());
        await Promise.resolve();
        revoked = true;
        release();
        expect(await Promise.all([first, second])).toEqual(["first", "second"]);
        await expect(
            withApplicationCaller("first", () => port.read()),
        ).rejects.toBeInstanceOf(ApplicationAuthorizationError);
        expect(currentAcceptedOperation()).toBeUndefined();
    });
});
