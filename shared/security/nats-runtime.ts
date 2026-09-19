import {
    getRuntimeBootstrap,
    runtimeClientTls,
    type RuntimeBootstrap,
} from "./runtime-bootstrap.js";

/** Unique response/delivery subjects keep one authenticated role out of another's inboxes. */
export function runtimeNatsInboxPrefix(
    bootstrap = getRuntimeBootstrap(),
): string | undefined {
    return bootstrap
        ? `_INBOX.${bootstrap.epoch}.${bootstrap.role}`
        : undefined;
}

/** In installed mode environment NATS_URL is never a trust or endpoint override. */
export function resolveNatsConnectionOptions(
    natsUrl: string,
    bootstrap: RuntimeBootstrap | undefined = getRuntimeBootstrap(),
) {
    if (!bootstrap) return { servers: natsUrl };
    return {
        servers: bootstrap.nats.url,
        name: `${bootstrap.role}@${bootstrap.epoch}`,
        inboxPrefix: runtimeNatsInboxPrefix(bootstrap),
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
