/** Text is data only; this domain has no command, markup, attachment or dispatch variant. */
export const TEXT_CHAT = Object.freeze({
    version: 1,
    messageKind: "text",
    acknowledgmentKind: "received",
    maxTextBytes: 16 * 1024,
    maxQueuedMessages: 32,
});

export type TextChatMessage = Readonly<{ id: string; text: string }>;
export type ReceivedTextChatMessage = Readonly<{ peerId: string; message: TextChatMessage }>;

export function textChatMessage(id: string, text: string): TextChatMessage {
    if (typeof id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id)) {
        throw new Error("Text message identity must be a UUID");
    }
    if (typeof text !== "string" || !text.trim() || new TextEncoder().encode(text).length > TEXT_CHAT.maxTextBytes || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
        throw new Error("Text message is empty, too long or contains control characters");
    }
    return Object.freeze({ id, text });
}

export function textChatPeerId(value: string): string {
    if (typeof value !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(value)) throw new Error("Invalid text peer identity");
    return value;
}
