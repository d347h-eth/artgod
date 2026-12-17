import { describe, expect, it } from "vitest";
import type { RuntimeBootstrap } from "./runtime-bootstrap.js";
import {
    resolveNatsConnectionOptions,
    runtimeNatsInboxPrefix,
} from "./nats-runtime.js";
import { RUNTIME_SECURITY } from "./runtime-contract.js";
import { NATS_RPC_BUDGET } from "../queue/nats-rpc-budget.js";

const bootstrap = {
    epoch: "fixture-epoch",
    role: RUNTIME_SECURITY.roles.indexerSync,
    nats: { url: "tls://127.0.0.1:1", serverName: "fixture.artgod.internal" },
    tls: {
        caPem: "fixture-ca",
        client: {
            certificatePem: "fixture-cert",
            privateKeyPem: "fixture-key",
        },
    },
} as RuntimeBootstrap;

describe("native NATS connection boundary", () => {
    it("adds a protocol inbox without changing the authenticated endpoint or TLS checks", () => {
        const base = resolveNatsConnectionOptions(
            "nats://untrusted.invalid:1",
            bootstrap,
        );
        const scoped = resolveNatsConnectionOptions(
            "nats://untrusted.invalid:1",
            bootstrap,
            NATS_RPC_BUDGET.scope,
        );
        expect(scoped).toMatchObject({
            servers: bootstrap.nats.url,
            inboxPrefix: `${base.inboxPrefix}.${NATS_RPC_BUDGET.scope}`,
            ignoreClusterUpdates: true,
            tls: {
                rejectUnauthorized: true,
                minVersion: "TLSv1.3",
                handshakeFirst: true,
            },
        });
        expect(scoped.tls?.checkServerIdentity).toBeTypeOf("function");
        expect(base.inboxPrefix).toBe(
            `_INBOX.${bootstrap.epoch}.${bootstrap.role}`,
        );
    });

    it.each(["", "with.dot", "*", ">", "with space"])(
        "rejects nonconcrete protocol scope %j",
        (scope) => {
            expect(() => runtimeNatsInboxPrefix(bootstrap, scope)).toThrow(
                "protocol scope",
            );
        },
    );

    it("preserves source/public endpoint selection without native bootstrap", () => {
        expect(
            resolveNatsConnectionOptions(
                "nats://source.invalid:1",
                undefined,
                NATS_RPC_BUDGET.scope,
            ),
        ).toEqual({ servers: "nats://source.invalid:1" });
        expect(
            runtimeNatsInboxPrefix(undefined, NATS_RPC_BUDGET.scope),
        ).toBeUndefined();
    });
});
