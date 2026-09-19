import { randomUUID } from "node:crypto";
import type { ApplicationAuthorityPort, ApplicationSessionValidationPort } from "@artgod/shared/security/application-authority";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { TEXT_CHAT, textChatMessage, textChatPeerId, type TextChatMessage } from "../../../domain/text-chat.js";
import { digestApplicationInput } from "../../security/authorized-application.js";

/** Peer adapters receive text only, never the caller's browser or runtime credentials. */
export interface TextChatTransportPort {
    send(peerId: string, message: TextChatMessage): Promise<void>;
    subscribe(peerId: string, onText: (message: TextChatMessage) => void, onClose: (reason: Error) => void): () => void;
}

export type TextChatCaller = Readonly<{ sessionToken: string }>;
export type TextChatSubscription = Readonly<{ close(): void; closed: Promise<void> }>;

export class TextChatApplication {
    constructor(
        private readonly authority: ApplicationAuthorityPort & ApplicationSessionValidationPort,
        private readonly transport: TextChatTransportPort,
    ) {}

    /** Accepted sends may finish after revoke; each new send must be admitted separately. */
    async send(caller: TextChatCaller, peerId: string, message: TextChatMessage): Promise<void> {
        const peer = textChatPeerId(peerId);
        const immutable = textChatMessage(message.id, message.text);
        await this.authority.accept({
            sessionToken: caller.sessionToken,
            action: RUNTIME_SECURITY.scopes.chatSend,
            operationId: randomUUID(),
            resource: `chat.peer.${peer}`,
            payloadDigest: digestApplicationInput(immutable),
        });
        await this.transport.send(peer, immutable);
    }

    /** Validation admits delivery; a message already admitted can finish across revocation. */
    async subscribe(
        caller: TextChatCaller,
        peerId: string,
        onText: (message: TextChatMessage) => void,
        onClose: (reason?: Error) => void,
    ): Promise<TextChatSubscription> {
        const peer = textChatPeerId(peerId);
        // Snapshot the credential before the first await; callers cannot switch it mid-stream.
        const sessionToken = caller.sessionToken;
        const validate = () => this.authority.validate({ sessionToken, action: RUNTIME_SECURITY.scopes.chatRead });
        await validate();
        let ended = false;
        let checking = false;
        let draining = false;
        let unsubscribe = () => {};
        let timer: ReturnType<typeof setInterval> | undefined;
        let finish!: () => void;
        const closed = new Promise<void>(resolve => { finish = resolve; });
        const queue: TextChatMessage[] = [];
        const close = (reason?: Error) => {
            if (ended) return;
            ended = true;
            clearInterval(timer);
            queue.length = 0;
            unsubscribe();
            finish();
            onClose(reason);
        };
        const drain = async () => {
            if (draining) return;
            draining = true;
            try {
                while (!ended && queue.length) {
                    const message = queue.shift()!;
                    await validate();
                    if (!ended) onText(message);
                }
            } catch (error) { close(error instanceof Error ? error : new Error("Text subscription closed")); }
            finally { draining = false; }
        };
        unsubscribe = this.transport.subscribe(peer, message => {
            if (ended) return;
            if (queue.length >= TEXT_CHAT.maxQueuedMessages) { close(new Error("Text subscription exceeded its queue limit")); return; }
            queue.push(textChatMessage(message.id, message.text));
            void drain();
        }, close);
        // A transport may report an already-closed peer while attaching its listener.
        if (ended) { unsubscribe(); return Object.freeze({close, closed}); }
        timer = setInterval(() => {
            if (ended || checking) return;
            checking = true;
            void validate().catch(error => close(error instanceof Error ? error : new Error("Text subscription closed")))
                .finally(() => { checking = false; });
        }, RUNTIME_SECURITY.limits.sessionRecheckMillis);
        timer.unref();
        return Object.freeze({ close, closed });
    }
}
