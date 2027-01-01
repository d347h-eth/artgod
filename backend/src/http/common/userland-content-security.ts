import { createHash } from "node:crypto";
import {
    TOKEN_MEDIA_FRAME,
    isAllowedTokenMediaUrl,
} from "@artgod/shared/media/token-media-frame";

/** Original cached images stay passive even when opened as top-level documents. */
export const TOKEN_IMAGE_CACHE_CONTENT_SECURITY_POLICY = [
    "sandbox",
    "script-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
].join("; ");

/** Hash the trusted build's bootstrap scripts; arbitrary inline scripts stay blocked. */
export function userlandContentSecurityPolicy(html: string): string {
    const hashes = [
        ...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi),
    ]
        .filter(
            ([, attributes, body]) =>
                !/\bsrc\s*=/i.test(attributes!) && body!.trim(),
        )
        .map(
            ([, , body]) =>
                `'sha256-${createHash("sha256").update(body!).digest("base64")}'`,
        );
    return [
        "default-src 'none'",
        `script-src 'self' ${[...new Set(hashes)].join(" ")}`.trim(),
        "script-src-attr 'none'",
        // Svelte's dynamic styles/transitions and existing image previews require inline CSS.
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' https: data: blob:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "frame-src 'self'",
        "worker-src 'none'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
    ].join("; ");
}

/** This policy belongs only to the isolated renderer, never to the application. */
export const TOKEN_MEDIA_CONTENT_SECURITY_POLICY = [
    "sandbox allow-scripts",
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval' https: data: blob:",
    "style-src 'unsafe-inline' https: data:",
    "img-src https: data: blob:",
    "media-src https: data: blob:",
    "font-src https: data:",
    "connect-src https:",
    "frame-src https: data: blob:",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
].join("; ");

/**
 * A network document starts a separate CSP policy context. Its nested sandboxed
 * frame inherits this renderer policy for data:/srcdoc artwork, not the application's
 * strict script policy. Neither document has the application's origin or authority.
 */
export function tokenMediaFrameDocument(): string {
    return `<!doctype html><html><head><meta charset="utf-8"><title>Token media</title><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block;overflow:hidden}</style></head><body><script>
const contract = ${JSON.stringify(TOKEN_MEDIA_FRAME)};
const allowedUrl = ${isAllowedTokenMediaUrl.toString()};
const parentOrigin = new URL(location.href).origin;
addEventListener('message', function render(event) {
    if (parent === window || event.source !== parent || event.origin !== parentOrigin) return;
    const message = event.data;
    // This private reply port belongs only to the current frame. No messages
    // from the artwork reach it. Only passive image loads supply a ratio.
    const [reply] = event.ports;
    function finish(loaded) {
        reply?.postMessage(loaded);
        reply?.close();
    }
    if (!message || message.type !== contract.messageType || !message.source) return finish(false);
    const source = message.source;
    if (source.kind === contract.cachedImage) {
        // Never navigate to cached originals. A direct SVG navigation could
        // run scripts, while an image element decodes it as passive media.
        if (!(source.value instanceof Blob) ||
            !(source.value.type.startsWith('image/') || source.value.type === contract.binaryImageType) ||
            source.value.size > contract.maxImageBytes || typeof source.title !== 'string') return finish(false);
        removeEventListener('message', render);
        const image = document.createElement('img');
        image.alt = source.title;
        document.body.style.cssText = 'display:grid;grid-template:minmax(0,1fr)/minmax(0,1fr);place-items:center';
        image.style.cssText = 'display:block;max-width:100%;max-height:100%;object-fit:contain';
        const url = URL.createObjectURL(source.value);
        image.onload = () => { URL.revokeObjectURL(url); finish(image.naturalWidth / image.naturalHeight); };
        image.onerror = () => { URL.revokeObjectURL(url); finish(false); };
        image.src = url;
        document.body.append(image);
        return;
    }
    if (typeof source.value !== 'string' || source.value.length > contract.maxSourceCharacters) return finish(false);
    if (source.kind !== 'srcdoc' && (source.kind !== 'src' || !allowedUrl(source.value))) return finish(false);
    removeEventListener('message', render);
    const artwork = document.createElement('iframe');
    artwork.title = 'Token artwork';
    // The relay needs scripts; inert metadata previews must keep their child inert.
    artwork.sandbox = message.allowScripts === false ? '' : 'allow-scripts';
    artwork.referrerPolicy = 'no-referrer';
    artwork.addEventListener('load', () => finish(true), { once: true });
    if (source.kind === 'srcdoc') artwork.srcdoc = source.value;
    else artwork.src = source.value;
    document.body.append(artwork);
});
</script></body></html>`;
}
