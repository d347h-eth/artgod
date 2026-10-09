import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import {
    ApplicationAuthorizationError,
    ApplicationOperationConflictError,
    type ApplicationAuthorityPort,
} from "@artgod/shared/security/application-authority";
import {
    authorizeApplicationPort,
    withApplicationCaller,
} from "../../application/security/authorized-application.js";
import {
    acceptedWriteTransaction,
    persistAcceptedOperation,
} from "./sqlite-accepted-operation.js";

const authority: ApplicationAuthorityPort = {
    accept: async ({ sessionToken, ...input }) => ({
        ...input,
        principalId: sessionToken,
        sessionHandle: sessionToken,
        epoch: "epoch",
        acceptedAt: new Date().toISOString(),
    }),
};

describe("accepted command transaction", () => {
    beforeEach(() => {
        vi.stubEnv(
            RUNTIME_SECURITY.env.runtimeMode,
            RUNTIME_SECURITY.modes.installed,
        );
        const root = path.resolve(
            import.meta.dirname,
            "../../../..",
            "tmp",
            "accepted-command-tests",
        );
        mkdirSync(root, { recursive: true });
        setDbPath(
            path.join(mkdtempSync(path.join(root, "run-")), "synthetic.sqlite"),
        );
        db.exec(
            "CREATE TABLE trading_job_commands (command_id INTEGER PRIMARY KEY, value TEXT)",
        );
        db.exec(
            readFileSync(
                new URL(
                    "../../../../database/migrations/068_runtime_accepted_operations.sql",
                    import.meta.url,
                ),
                "utf8",
            ),
        );
    });
    afterEach(() => {
        db.raw.close();
        vi.unstubAllEnvs();
    });

    function application() {
        const write = acceptedWriteTransaction((value: string) => {
            const operation = persistAcceptedOperation();
            const row = db
                .prepare<
                    [string, string | null]
                >("INSERT INTO trading_job_commands(value, accepted_operation_id) VALUES (?, ?)")
                .run(value, operation);
            if (value === "rollback")
                throw new Error("simulated persistence failure");
            return { commandId: Number(row.lastInsertRowid), value };
        });
        return {
            direct: write,
            port: authorizeApplicationPort(
                { write },
                RUNTIME_SECURITY.scopes.biddingConfigure,
                authority,
                "bidding",
            ),
        };
    }
    function count(table: string): number {
        return (
            db.prepare<[]>(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
                count: number;
            }
        ).count;
    }
    const operationId = "test-operation-identifier";

    it("denies a direct durable writer with no application receipt", () => {
        expect(() => application().direct("unauthorized")).toThrow(
            ApplicationAuthorizationError,
        );
        expect(count("trading_job_commands")).toBe(0);
    });

    it("commits receipt and result atomically and replays after a lost response", async () => {
        const { port } = application();
        const invoke = () =>
            withApplicationCaller(
                "alice",
                () => port.write("first"),
                operationId,
            );
        const [first, retry] = await Promise.all([invoke(), invoke()]);
        expect(first).toEqual(retry);
        expect(count("trading_job_commands")).toBe(1);
        expect(count("runtime_accepted_operations")).toBe(1);
        const row = db
            .prepare<
                []
            >("SELECT o.principal_id, o.result_json FROM trading_job_commands c JOIN runtime_accepted_operations o ON o.operation_id = c.accepted_operation_id")
            .get() as { principal_id: string; result_json: string };
        expect(row.principal_id).toBe("alice");
        expect(JSON.parse(row.result_json).result).toEqual(first);
        await expect(
            withApplicationCaller(
                "alice",
                () => port.write("changed"),
                operationId,
            ),
        ).rejects.toBeInstanceOf(ApplicationOperationConflictError);
        expect(count("trading_job_commands")).toBe(1);
    });

    it("scopes operation identifiers to the admitted principal", async () => {
        const { port } = application();
        await withApplicationCaller(
            "alice",
            () => port.write("one"),
            operationId,
        );
        await withApplicationCaller(
            "bob",
            () => port.write("two"),
            operationId,
        );
        expect(count("trading_job_commands")).toBe(2);
    });

    it("rolls back provenance with failed work", async () => {
        await expect(
            withApplicationCaller(
                "alice",
                () => application().port.write("rollback"),
                operationId,
            ),
        ).rejects.toThrow("simulated persistence failure");
        expect(count("trading_job_commands")).toBe(0);
        expect(count("runtime_accepted_operations")).toBe(0);
    });
});
