import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { ApplicationAuthorizationError, type ApplicationAuthorityPort, type ApplicationSessionValidationPort } from "@artgod/shared/security/application-authority";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { TEXT_CHAT, textChatMessage, type TextChatMessage } from "../../../domain/text-chat.js";
import { TextChatApplication, type TextChatTransportPort } from "./text-chat.js";

afterEach(() => vi.useRealTimers());

function fixture() {
    let active = true;
    let receive: ((message: TextChatMessage) => void) | undefined;
    const authority: ApplicationAuthorityPort & ApplicationSessionValidationPort = {
        accept: vi.fn(async input => {
            if (!active) throw new ApplicationAuthorizationError();
            return {...input, principalId:"fixture", sessionHandle:"handle", epoch:"epoch", acceptedAt:new Date().toISOString()};
        }),
        validate: vi.fn(async input => {
            if (!active) throw new ApplicationAuthorizationError();
            return {sessionHandle:"handle", epoch:"epoch", action:input.action};
        }),
    };
    const unsubscribe = vi.fn();
    const transport: TextChatTransportPort = {
        send:vi.fn(async () => {}),
        subscribe:vi.fn((_peer, onText) => { receive = onText; return unsubscribe; }),
    };
    return {authority, transport, app:new TextChatApplication(authority, transport), unsubscribe,
        revoke:() => {active=false;}, receive:(message:TextChatMessage) => receive!(message)};
}

describe("shared-authority text chat", () => {
    it("admits immutable text only and never passes session credentials to the peer port", async () => {
        const {app, authority, transport} = fixture();
        const text = '{"command":"trade","sessionToken":"peer-authored-text"}';
        const message = textChatMessage(randomUUID(), text);
        await app.send({sessionToken:"private-browser-token"}, "alice", message);
        expect(authority.accept).toHaveBeenCalledWith(expect.objectContaining({action:RUNTIME_SECURITY.scopes.chatSend, sessionToken:"private-browser-token"}));
        expect(transport.send).toHaveBeenCalledWith("alice", message);
        expect(JSON.stringify(vi.mocked(transport.send).mock.calls)).not.toContain("private-browser-token");
        expect(Object.isFrozen(vi.mocked(transport.send).mock.calls[0]![1])).toBe(true);
    });

    it("closes an idle revoked subscription using pure validation with no effect admissions", async () => {
        vi.useFakeTimers();
        const {app, authority, revoke, unsubscribe} = fixture();
        const close = vi.fn();
        const subscription = await app.subscribe({sessionToken:"private"}, "alice", vi.fn(), close);
        revoke();
        await vi.advanceTimersByTimeAsync(RUNTIME_SECURITY.limits.sessionRecheckMillis);
        await subscription.closed;
        expect(authority.accept).not.toHaveBeenCalled();
        expect(authority.validate).toHaveBeenCalledTimes(2);
        expect(unsubscribe).toHaveBeenCalledOnce();
        expect(close).toHaveBeenCalledWith(expect.any(ApplicationAuthorizationError));
    });

    it("rechecks immediately before delivery and drops queued messages after revoke", async () => {
        const {app, receive, revoke} = fixture();
        const deliver = vi.fn();
        const subscription = await app.subscribe({sessionToken:"private"}, "alice", deliver, vi.fn());
        revoke();
        receive(textChatMessage(randomUUID(), "too late"));
        await subscription.closed;
        expect(deliver).not.toHaveBeenCalled();
    });

    it("bounds subscriber queues while an authority validation is outstanding", async () => {
        const {app, authority, receive, unsubscribe} = fixture();
        const deliver = vi.fn();
        const subscription = await app.subscribe({sessionToken:"private"}, "alice", deliver, vi.fn());
        let release!: () => void;
        vi.mocked(authority.validate).mockImplementation(async input => {
            await new Promise<void>(resolve => {release=resolve;});
            return {sessionHandle:"handle", epoch:"epoch", action:input.action};
        });
        for (let i=0; i<TEXT_CHAT.maxQueuedMessages+2; i++) receive(textChatMessage(randomUUID(), "bounded"));
        await subscription.closed;
        release();
        await Promise.resolve();
        expect(deliver).not.toHaveBeenCalled();
        expect(unsubscribe).toHaveBeenCalledOnce();
    });

    it("bounds text by UTF-8 bytes and rejects terminal control characters", () => {
        expect(() => textChatMessage(randomUUID(), "😀".repeat(TEXT_CHAT.maxTextBytes / 4 + 1))).toThrow();
        expect(() => textChatMessage(randomUUID(), "\u001b[31mcontrol")).toThrow();
        expect(() => textChatMessage(randomUUID(), "line one\nline two")).not.toThrow();
    });

    it("releases a transport that closes synchronously while a subscription is being attached", async () => {
        vi.useFakeTimers();
        const {app, transport, authority, unsubscribe} = fixture();
        vi.mocked(transport.subscribe).mockImplementation((_peer, _text, close) => {
            close(new Error("already disconnected"));
            return unsubscribe;
        });
        const subscription = await app.subscribe({sessionToken:"private"}, "alice", vi.fn(), vi.fn());
        await subscription.closed;
        await vi.advanceTimersByTimeAsync(1_000);
        expect(unsubscribe).toHaveBeenCalledOnce();
        expect(authority.validate).toHaveBeenCalledOnce();
    });
});
