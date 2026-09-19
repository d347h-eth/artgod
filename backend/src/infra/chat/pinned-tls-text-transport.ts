import { checkServerIdentity, connect, createServer, type Server, type TLSSocket } from "node:tls";
import { X509Certificate } from "node:crypto";
import { isIP, type Socket } from "node:net";
import type { TextChatTransportPort } from "../../application/use-cases/chat/text-chat.js";
import { TEXT_CHAT, textChatMessage, textChatPeerId, type TextChatMessage } from "../../domain/text-chat.js";

/** This adapter has its own peer credentials; RuntimeBootstrap is intentionally not accepted. */
export type TextPeerCredential = Readonly<{ certificatePem: string; privateKeyPem: string }>;
export type TrustedTextPeer = Readonly<{
    id: string; host: string; port: number; serverName: string;
    caPem: string; serverCertificateSha256: string; clientCertificateSha256: string;
}>;
export type TextTransportIdentity = Readonly<{
    serverName: string; server: TextPeerCredential; client: TextPeerCredential;
}>;

export const TEXT_TRANSPORT_LIMITS = Object.freeze({
    maxPeers: 16, maxFrameBytes: 128 * 1024, maxPendingMessages: 32,
    handshakeMillis: 5_000, acknowledgmentMillis: 5_000, idleMillis: 60_000,
    maxFramesPerSecond: 128,
});

type Listener = { text(message: TextChatMessage): void; close(error: Error): void };
type Pending = { resolve(): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };
type Channel = { peerId: string; socket: TLSSocket; pending: Map<string, Pending> };

/** Fixed, bounded JSON frames carry text or transport acknowledgments only. */
export class PinnedTlsTextTransport implements TextChatTransportPort {
    private readonly peers: Map<string, TrustedTextPeer>;
    private readonly listeners = new Map<string, Set<Listener>>();
    private readonly channels = new Set<Channel>();
    private readonly sockets = new Set<Socket>();
    private readonly outbound = new Map<string, Promise<Channel>>();
    private readonly server: Server;
    private readonly identity: TextTransportIdentity;
    private stopped = false;

    constructor(identity: TextTransportIdentity, peers: readonly TrustedTextPeer[]) {
        this.identity = Object.freeze({serverName:identity.serverName, server:Object.freeze({...identity.server}), client:Object.freeze({...identity.client})});
        if (!peers.length || peers.length > TEXT_TRANSPORT_LIMITS.maxPeers) throw new Error("Text peer count exceeds limit");
        const clientPins = new Set<string>();
        this.peers = new Map(peers.map(peer => {
            textChatPeerId(peer.id);
            if (!isIP(peer.host) || !Number.isInteger(peer.port) || peer.port < 1 || peer.port > 65535 || !peer.serverName) throw new Error("Invalid text peer endpoint");
            for (const pin of [peer.serverCertificateSha256, peer.clientCertificateSha256]) {
                if (!/^[a-f0-9]{64}$/.test(pin)) throw new Error("Text peer pin must be an exact SHA-256 fingerprint");
            }
            if (clientPins.has(peer.clientCertificateSha256)) throw new Error("Text peer certificate cannot identify multiple peers");
            clientPins.add(peer.clientCertificateSha256);
            return [peer.id, Object.freeze({ ...peer })];
        }));
        if (this.peers.size !== peers.length) throw new Error("Duplicate text peer identity");
        this.server = createServer({
            cert: identity.server.certificatePem, key: identity.server.privateKeyPem,
            ca: peers.map(peer => peer.caPem), requestCert: true, rejectUnauthorized: true,
            minVersion: "TLSv1.3", maxVersion: "TLSv1.3", handshakeTimeout: TEXT_TRANSPORT_LIMITS.handshakeMillis,
        }, socket => {
            const pin = socket.getPeerCertificate().raw;
            const peer = pin && [...this.peers.values()].find(value => value.clientCertificateSha256 === certificateSha256(pin));
            if (!socket.authorized || !peer || socket.servername !== this.identity.serverName || this.stopped) { socket.destroy(); return; }
            this.attach(peer.id, socket);
        });
        // At most sixteen inbound handshakes plus sixteen outbound peer channels.
        this.server.maxConnections = TEXT_TRANSPORT_LIMITS.maxPeers;
        this.server.on("connection", socket => {
            this.sockets.add(socket);
            socket.once("close", () => this.sockets.delete(socket));
        });
        this.server.on("tlsClientError", () => {});
    }

    async listen(host: string, port: number): Promise<number> {
        if (!isIP(host) || !Number.isInteger(port) || port < 0 || port > 65535 || this.stopped) throw new Error("Invalid text listener");
        await new Promise<void>((resolve, reject) => {
            const fail = (error: Error) => { this.server.off("listening", ready); reject(error); };
            const ready = () => { this.server.off("error", fail); resolve(); };
            this.server.once("error", fail).once("listening", ready).listen(port, host);
        });
        return (this.server.address() as { port: number }).port;
    }

    async send(peerId: string, message: TextChatMessage): Promise<void> {
        const immutable = textChatMessage(message.id, message.text);
        const channel = await this.connection(peerId);
        if (channel.pending.size >= TEXT_TRANSPORT_LIMITS.maxPendingMessages || channel.pending.has(immutable.id)) throw new Error("Text send queue is full or message is pending");
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
                channel.pending.delete(immutable.id);
                reject(new Error("Text delivery is uncertain: peer acknowledgment timed out"));
                channel.socket.destroy();
            }, TEXT_TRANSPORT_LIMITS.acknowledgmentMillis);
            channel.pending.set(immutable.id, {resolve, reject, timer});
            this.write(channel.socket, {version:TEXT_CHAT.version, kind:TEXT_CHAT.messageKind, ...immutable});
        });
    }

    subscribe(peerId: string, onText: (message: TextChatMessage) => void, onClose: (error: Error) => void): () => void {
        if (!this.peers.has(peerId) || this.stopped) throw new Error("Text peer is not configured");
        const listener = {text:onText, close:onClose};
        let listeners = this.listeners.get(peerId);
        if (!listeners) { listeners = new Set(); this.listeners.set(peerId, listeners); }
        if (listeners.size >= TEXT_CHAT.maxQueuedMessages) throw new Error("Text subscription limit reached");
        listeners.add(listener);
        return () => { listeners.delete(listener); if (!listeners.size) this.listeners.delete(peerId); };
    }

    async close(): Promise<void> {
        if (this.stopped) return;
        this.stopped = true;
        for (const socket of this.sockets) socket.destroy();
        for (const channel of this.channels) channel.socket.destroy();
        for (const listeners of this.listeners.values()) for (const listener of listeners) listener.close(new Error("Text transport closed"));
        this.listeners.clear();
        await new Promise<void>(resolve => { this.server.close(() => resolve()); });
    }

    private connection(peerId: string): Promise<Channel> {
        const peer = this.peers.get(peerId);
        if (!peer || this.stopped) return Promise.reject(new Error("Text peer is not configured"));
        const current = this.outbound.get(peerId);
        if (current) return current;
        const connecting = new Promise<Channel>((resolve, reject) => {
            const socket = connect({
                host: peer.host, port: peer.port, servername: peer.serverName,
                cert: this.identity.client.certificatePem, key: this.identity.client.privateKeyPem,
                ca: peer.caPem, rejectUnauthorized: true, minVersion:"TLSv1.3", maxVersion:"TLSv1.3",
                checkServerIdentity: (hostname, certificate) => checkServerIdentity(hostname, certificate)
                    ?? (certificateSha256(certificate.raw) === peer.serverCertificateSha256 ? undefined : new Error("Text peer pin mismatch")),
            });
            this.sockets.add(socket);
            socket.once("close", () => this.sockets.delete(socket));
            const timer = setTimeout(() => socket.destroy(new Error("Text peer handshake timed out")), TEXT_TRANSPORT_LIMITS.handshakeMillis);
            socket.once("error", reject);
            socket.once("close", () => { clearTimeout(timer); this.outbound.delete(peerId); reject(new Error("Text peer closed during handshake")); });
            socket.once("secureConnect", () => {
                clearTimeout(timer);
                if (!socket.authorized || this.stopped) { socket.destroy(); reject(new Error("Text peer is unauthorized")); return; }
                resolve(this.attach(peerId, socket));
            });
        });
        this.outbound.set(peerId, connecting);
        return connecting;
    }

    private attach(peerId: string, socket: TLSSocket): Channel {
        const channel: Channel = {peerId, socket, pending:new Map()};
        this.channels.add(channel);
        let buffered = Buffer.alloc(0);
        let windowStarted = Date.now();
        let frameCount = 0;
        socket.setTimeout(TEXT_TRANSPORT_LIMITS.idleMillis, () => socket.destroy());
        socket.on("error", () => {});
        socket.once("close", () => {
            this.channels.delete(channel);
            for (const pending of channel.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error("Text delivery is uncertain: peer connection closed")); }
            channel.pending.clear();
            for (const listener of this.listeners.get(peerId) ?? []) listener.close(new Error("Text peer disconnected"));
        });
        socket.on("data", (chunk: Buffer) => {
            try {
                if (buffered.length + chunk.length > TEXT_TRANSPORT_LIMITS.maxFrameBytes + 4) throw new Error("Text frame exceeds buffer limit");
                buffered = Buffer.concat([buffered, chunk]);
                while (buffered.length >= 4) {
                    const length = buffered.readUInt32BE(0);
                    if (!length || length > TEXT_TRANSPORT_LIMITS.maxFrameBytes) throw new Error("Invalid text frame size");
                    if (buffered.length < length + 4) return;
                    if (Date.now() - windowStarted >= 1_000) { windowStarted = Date.now(); frameCount = 0; }
                    if (++frameCount > TEXT_TRANSPORT_LIMITS.maxFramesPerSecond) throw new Error("Text frame rate exceeds limit");
                    const frame: unknown = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(buffered.subarray(4, length + 4)));
                    buffered = buffered.subarray(length + 4);
                    this.receive(channel, frame);
                }
            } catch { socket.destroy(); }
        });
        return channel;
    }

    private receive(channel: Channel, frame: unknown): void {
        if (!frame || typeof frame !== "object" || Array.isArray(frame)) throw new Error("Invalid text frame");
        const value = frame as Record<string, unknown>;
        if (value.version !== TEXT_CHAT.version) throw new Error("Unsupported text protocol");
        if (value.kind === TEXT_CHAT.acknowledgmentKind && Object.keys(value).sort().join() === "id,kind,version" && typeof value.id === "string") {
            const pending = channel.pending.get(value.id);
            if (!pending) throw new Error("Unexpected text acknowledgment");
            channel.pending.delete(value.id); clearTimeout(pending.timer); pending.resolve();
            return;
        }
        if (value.kind !== TEXT_CHAT.messageKind || Object.keys(value).sort().join() !== "id,kind,text,version") throw new Error("Text frame has unknown fields or type");
        const message = textChatMessage(value.id as string, value.text as string);
        for (const listener of this.listeners.get(channel.peerId) ?? []) listener.text(message);
        this.write(channel.socket, {version:TEXT_CHAT.version, kind:TEXT_CHAT.acknowledgmentKind, id:message.id});
    }

    private write(socket: TLSSocket, value: object): void {
        const bytes = Buffer.from(JSON.stringify(value));
        const length = Buffer.alloc(4); length.writeUInt32BE(bytes.length);
        if (socket.destroyed || socket.writableLength > TEXT_TRANSPORT_LIMITS.maxFrameBytes) { socket.destroy(); return; }
        socket.write(Buffer.concat([length, bytes]));
    }
}

export function certificateSha256(pem: string | Buffer): string {
    return new X509Certificate(pem).fingerprint256.replaceAll(":", "").toLowerCase();
}
