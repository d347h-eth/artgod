import {
    getRuntimeBootstrap,
    runtimeClientTls,
    type RuntimeBootstrap,
} from "./runtime-bootstrap.js";

/** Unique response/delivery subjects keep one authenticated role out of another's inboxes. */
export function runtimeNatsInboxPrefix(
    bootstrap:
        | Pick<RuntimeBootstrap, "epoch" | "role">
        | undefined = getRuntimeBootstrap(),
    protocolScope?: string,
): string | undefined {
    if (!bootstrap) return undefined;
    if (protocolScope !== undefined && !/^[A-Za-z0-9_-]+$/.test(protocolScope))
        throw new Error(
            "NATS protocol scope must be one concrete subject token",
        );
    const rolePrefix = `_INBOX.${bootstrap.epoch}.${bootstrap.role}`;
    return protocolScope ? `${rolePrefix}.${protocolScope}` : rolePrefix;
}

/** In installed mode environment NATS_URL is never a trust or endpoint override. */
export function resolveNatsConnectionOptions(
    natsUrl: string,
    bootstrap: RuntimeBootstrap | undefined = getRuntimeBootstrap(),
    protocolScope?: string,
) {
    if (!bootstrap) return { servers: natsUrl };
    return {
        servers: bootstrap.nats.url,
        name: `${bootstrap.role}@${bootstrap.epoch}`,
        inboxPrefix: runtimeNatsInboxPrefix(bootstrap, protocolScope),
        ignoreClusterUpdates: true,
        tls: {
            ...runtimeClientTls(bootstrap, bootstrap.nats.serverName),
            ca: bootstrap.tls.caPem,
            cert: bootstrap.tls.client.certificatePem,
            key: bootstrap.tls.client.privateKeyPem,
            handshakeFirst: true,
        },
    };
}
