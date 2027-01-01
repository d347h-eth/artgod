import { X509Certificate } from "node:crypto";
import type { Readable } from "node:stream";
import { checkServerIdentity, type ConnectionOptions } from "node:tls";
import { PACKAGED_RUNTIME } from "@artgod/shared/security/runtime-build-policy";
import { RUNTIME_SECURITY } from "./runtime-contract.js";

export type RuntimeEndpoint = Readonly<{ url: string; serverName: string }>;
export type RuntimeCertificate = Readonly<{
    certificatePem: string;
    privateKeyPem: string;
}>;
export type RuntimeBootstrap = Readonly<{
    version: number;
    epoch: string;
    role: string;
    userlandOrigin: string;
    authority: RuntimeEndpoint;
    backend: RuntimeEndpoint;
    nats: RuntimeEndpoint;
    tls: Readonly<{
        caPem: string;
        client: RuntimeCertificate & Readonly<{ principal: string }>;
        server?: RuntimeCertificate & Readonly<{ serverName: string }>;
    }>;
    readinessNonce: string;
}>;

let runtimeBootstrap: RuntimeBootstrap | undefined;
let initialization: Promise<RuntimeBootstrap | undefined> | undefined;

/** Development/public are explicit launch modes; installed bundles always fail closed. */
export function runtimeSecurityRequired(
    env: NodeJS.ProcessEnv = process.env,
): boolean {
    return (
        PACKAGED_RUNTIME ||
        env[RUNTIME_SECURITY.env.runtimeMode] ===
            RUNTIME_SECURITY.modes.installed
    );
}

export function getRuntimeBootstrap(): RuntimeBootstrap | undefined {
    if (runtimeSecurityRequired() && !runtimeBootstrap) {
        throw new Error(
            "Installed runtime requires native bootstrap before accessing services",
        );
    }
    return runtimeBootstrap;
}

/** Used by the existing trading secret-envelope reader, which owns stdin and EOF. */
export function installRuntimeBootstrap(
    value: unknown,
    expectedRole?: string,
): RuntimeBootstrap {
    const parsed = parseRuntimeBootstrap(value, expectedRole);
    if (runtimeBootstrap)
        throw new Error(
            "Runtime bootstrap cannot be replaced in a running process",
        );
    runtimeBootstrap = parsed;
    return parsed;
}

export function initializeRuntimeSecurity(
    expectedRole?: string,
): Promise<RuntimeBootstrap | undefined> {
    initialization ??= (async () => {
        if (!runtimeSecurityRequired()) {
            const mode = process.env[RUNTIME_SECURITY.env.runtimeMode];
            if (
                mode !== RUNTIME_SECURITY.modes.development &&
                mode !== RUNTIME_SECURITY.modes.public
            ) {
                throw new Error(
                    "Choose an explicit runtime mode before starting a service",
                );
            }
            return undefined;
        }
        const value = await readRuntimeBootstrapFrame(process.stdin, () =>
            process.exit(1),
        );
        return installRuntimeBootstrap(value, expectedRole);
    })();
    return initialization;
}

/** Keep parent death observable through cleanup, then let a finished child exit
 * while the supervisor is still waiting with its end of the pipe open. */
export function releaseRuntimeParentChannel(): void {
    if (runtimeSecurityRequired()) process.stdin.pause();
}

/** One bounded frame; EOF remains a lifetime fence after successful handoff. */
export function readRuntimeBootstrapFrame(
    input: Readable,
    onParentClosed: () => void,
    timeoutMs = 10_000,
): Promise<unknown> {
    return new Promise((resolve, reject) => {
        let bytes = Buffer.alloc(0);
        let completed = false;
        const timer = setTimeout(
            () => fail(new Error("Native runtime bootstrap timed out")),
            timeoutMs,
        );
        const fail = (error: Error) => {
            clearTimeout(timer);
            input.off("data", onData);
            reject(error);
        };
        // Streams may close without EOF, or emit close after end/error.
        let closed = false;
        const close = (reason: string) => {
            if (closed) return;
            closed = true;
            if (!completed) fail(new Error(reason));
            input.off("data", onData);
            onParentClosed();
        };
        const onData = (chunk: Buffer | string) => {
            if (completed) {
                close("Unexpected data after native runtime handoff");
                return;
            }
            bytes = Buffer.concat([
                bytes,
                Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk),
            ]);
            if (bytes.length < 4) return;
            const length = bytes.readUInt32BE(0);
            if (
                length === 0 ||
                length > RUNTIME_SECURITY.bootstrap.maxFrameBytes ||
                bytes.length > length + 4
            ) {
                fail(new Error("Invalid native runtime bootstrap frame size"));
                return;
            }
            if (bytes.length !== length + 4) return;
            try {
                const value: unknown = JSON.parse(
                    bytes.subarray(4).toString("utf8"),
                );
                completed = true;
                bytes.fill(0);
                bytes = Buffer.alloc(0);
                clearTimeout(timer);
                resolve(value);
            } catch {
                fail(new Error("Invalid native runtime bootstrap JSON"));
            }
        };
        input.on("data", onData);
        const onEnd = () =>
            close("Native runtime bootstrap ended before handoff");
        input.once("end", onEnd);
        input.once("close", onEnd);
        input.once("error", () =>
            close("Native runtime bootstrap channel failed"),
        );
        input.resume();
    });
}

export function parseRuntimeBootstrap(
    value: unknown,
    expectedRole?: string,
): RuntimeBootstrap {
    const record = object(value);
    if (record.version !== RUNTIME_SECURITY.version)
        throw new Error("Unsupported runtime bootstrap version");
    const epoch = text(record.epoch);
    if (!/^[a-f0-9]{32}$/.test(epoch))
        throw new Error("Invalid runtime generation");
    const role = text(record.role);
    if (
        !/^[a-z][a-z0-9-]{0,63}$/.test(role) ||
        (expectedRole && role !== expectedRole)
    ) {
        throw new Error(
            "Runtime bootstrap role does not match the launched service",
        );
    }
    const tls = object(record.tls);
    const userlandOrigin = new URL(text(record.userlandOrigin));
    if (
        userlandOrigin.protocol !== "https:" ||
        userlandOrigin.origin !== record.userlandOrigin
    )
        throw new Error("Invalid Userland origin in native bootstrap");
    const client = object(tls.client);
    const principal = text(client.principal);
    const caPem = text(tls.caPem);
    const certificatePem = text(client.certificatePem);
    // Reject alternative SAN/CN identity interpretations at the shared boundary.
    const certificate = new X509Certificate(certificatePem);
    const ca = new X509Certificate(caPem);
    if (
        principal !== runtimePrincipal(role, epoch) ||
        certificate.subjectAltName !== `DNS:${principal}` ||
        !certificate.checkIssued(ca) ||
        !certificate.verify(ca.publicKey)
    ) {
        throw new Error(
            "Runtime client identity is not issued by this generation",
        );
    }
    const server = tls.server === undefined ? undefined : object(tls.server);
    return Object.freeze({
        version: RUNTIME_SECURITY.version,
        epoch,
        role,
        userlandOrigin: userlandOrigin.origin,
        authority: endpoint(record.authority, "https:"),
        backend: endpoint(record.backend, "https:"),
        nats: endpoint(record.nats, "tls:"),
        tls: Object.freeze({
            caPem,
            client: Object.freeze({
                certificatePem,
                privateKeyPem: text(client.privateKeyPem),
                principal,
            }),
            ...(server
                ? {
                      server: Object.freeze({
                          certificatePem: text(server.certificatePem),
                          privateKeyPem: text(server.privateKeyPem),
                          serverName: text(server.serverName),
                      }),
                  }
                : {}),
        }),
        readinessNonce: text(record.readinessNonce),
    });
}

export function runtimePrincipal(role: string, epoch: string): string {
    return `${role}.${epoch}.${RUNTIME_SECURITY.tls.principalSuffix}`;
}

export function runtimeClientTls(
    bootstrap: RuntimeBootstrap,
    serverName: string,
): ConnectionOptions {
    return {
        ca: bootstrap.tls.caPem,
        cert: bootstrap.tls.client.certificatePem,
        key: bootstrap.tls.client.privateKeyPem,
        servername: serverName,
        rejectUnauthorized: true,
        minVersion: "TLSv1.3",
        checkServerIdentity: (_host, certificate) =>
            checkServerIdentity(serverName, certificate),
    };
}

function endpoint(value: unknown, protocol: string): RuntimeEndpoint {
    const record = object(value);
    const url = new URL(text(record.url));
    if (
        url.protocol !== protocol ||
        url.hostname !== "127.0.0.1" ||
        !url.port ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (url.pathname && url.pathname !== "/")
    ) {
        throw new Error(
            "Runtime service endpoint must be an authenticated numeric loopback origin",
        );
    }
    return Object.freeze({
        url: url.toString(),
        serverName: text(record.serverName),
    });
}

function object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Invalid runtime bootstrap object");
    return value as Record<string, unknown>;
}

function text(value: unknown): string {
    if (
        typeof value !== "string" ||
        value.length === 0 ||
        value.length > RUNTIME_SECURITY.bootstrap.maxFrameBytes
    ) {
        throw new Error("Invalid runtime bootstrap field");
    }
    return value;
}
