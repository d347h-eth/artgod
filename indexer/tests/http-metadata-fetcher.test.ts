import cambriaMetadata from "./fixtures/cambria-charter-1997-metadata.json" with { type: "json" };
import { describe, expect, it, vi } from "vitest";
import {
    HTTP_REDIRECT_MODE,
    HTTP_REDIRECT_STATUS,
    HTTP_RETRY_AFTER_HEADER,
    HTTP_RETRYABLE_STATUS,
} from "@artgod/shared/network/http-fetch-resilience";
import { TOKEN_METADATA_ANIMATION_SOURCE_FIELD } from "@artgod/shared/media/token-metadata-animation-source";
import { TOKEN_METADATA_IMAGE_SOURCE_FIELD } from "@artgod/shared/media/token-metadata-image-source";
import { HttpMetadataFetcher } from "../src/infra/metadata/http-fetcher.js";
import { METADATA_PROBE_FAILURE as FAILURE } from "../src/ports/metadata.js";
import {
    TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD,
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD,
} from "../src/domain/metadata.js";

const TEST_HEURISTIC_ATTRIBUTE_CONTAINER_FIELD = "properties";
const TEST_EXPLICIT_TRAIT_CONTAINER_FIELD = "details";
const TEST_FEATURE_ATTRIBUTE_KEY_WITH_SPACE = "Brush Style";
const TEST_FEATURE_ATTRIBUTE_KEY_WITH_PIPE = "Diptych IDs";

describe("HttpMetadataFetcher", () => {
    it("reports throttling without spending a second request on retries or redirects", async () => {
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
            new Response("slow down", {
                status: HTTP_RETRYABLE_STATUS.TooManyRequests,
                headers: { [HTTP_RETRY_AFTER_HEADER]: "80" },
            }),
        );
        vi.stubGlobal("fetch", fetcher);
        try {
            const result = await new HttpMetadataFetcher().probeMetadata(
                "https://metadata.example/1",
                {},
                new AbortController().signal,
            );
            expect(result).toMatchObject({
                metadata: null,
                failure: FAILURE.HttpError,
                status: HTTP_RETRYABLE_STATUS.TooManyRequests,
                retryAfterMs: 80_000,
            });
            expect(fetcher).toHaveBeenCalledTimes(1);
            expect(fetcher.mock.calls[0]?.[1]?.redirect).toBe(
                HTTP_REDIRECT_MODE.Manual,
            );
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it.each(Object.values(HTTP_REDIRECT_STATUS))(
        "reports HTTP %i redirects without following or logging the location",
        async (status) => {
            const secret = "https://mirror.example/private?auth=secret";
            const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
                new Response(null, {
                    status,
                    headers: { location: secret },
                }),
            );
            vi.stubGlobal("fetch", fetcher);
            try {
                const result = await new HttpMetadataFetcher().probeMetadata(
                    "https://metadata.example/1",
                    {},
                    new AbortController().signal,
                );
                expect(result).toMatchObject({
                    metadata: null,
                    failure: FAILURE.Redirect,
                    status,
                });
                expect(fetcher).toHaveBeenCalledOnce();
                expect(JSON.stringify(result)).not.toContain(secret);
            } finally {
                vi.unstubAllGlobals();
            }
        },
    );

    it.each([
        ["<html>private upstream data</html>", FAILURE.InvalidJson],
        ["null", FAILURE.InvalidMetadata],
        ["[]", FAILURE.InvalidMetadata],
    ] as const)(
        "preserves HTTP 200 on unusable response %s",
        async (body, failure) => {
            vi.stubGlobal("fetch", async () => new Response(body));
            try {
                const result = await new HttpMetadataFetcher().probeMetadata(
                    "https://metadata.example/1",
                    {},
                    new AbortController().signal,
                );
                expect(result).toMatchObject({
                    metadata: null,
                    failure,
                    status: 200,
                });
                expect(JSON.stringify(result)).not.toContain(
                    "private upstream data",
                );
            } finally {
                vi.unstubAllGlobals();
            }
        },
    );

    it("keeps a safe transport code and drops URLs from exception messages", async () => {
        const secret = "https://mirror.example/private?auth=secret";
        const code = "ENOTFOUND";
        vi.stubGlobal("fetch", async () => {
            throw new TypeError(secret, { cause: { message: secret, code } });
        });
        try {
            const result = await new HttpMetadataFetcher().probeMetadata(
                secret,
                {},
                new AbortController().signal,
            );
            expect(result).toMatchObject({
                metadata: null,
                failure: FAILURE.Transport,
                detail: code,
            });
            expect(result.status).toBeUndefined();
            expect(JSON.stringify(result)).not.toContain(secret);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("aborts a stalled probe body after receiving headers", async () => {
        const aborted = vi.fn();
        vi.stubGlobal(
            "fetch",
            async (_input: unknown, init: RequestInit) =>
                new Response(
                    new ReadableStream({
                        start(controller) {
                            init.signal!.addEventListener("abort", () => {
                                aborted();
                                controller.error(init.signal!.reason);
                            });
                        },
                    }),
                ),
        );
        try {
            const result = await new HttpMetadataFetcher({
                timeoutMs: 40,
            }).probeMetadata(
                "https://metadata.example/1",
                {},
                new AbortController().signal,
            );
            expect(result).toMatchObject({
                metadata: null,
                status: 200,
                failure: FAILURE.Timeout,
            });
            expect(aborted).toHaveBeenCalledOnce();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("normalizes matching media after a headerless redirect without rewriting the debug payload or unrelated URLs", async () => {
        const original = {
            image: "https://old.example/image?a=1#v",
            animation_url: "https://old.example/video",
            image_url: "https://old.example.other.com/image",
            external_url: "https://old.example/site",
        };
        const fetcher = vi
            .fn()
            .mockImplementationOnce(async () =>
                Response.json(
                    { location: "//cdn.example/token" },
                    { status: HTTP_REDIRECT_STATUS.Found },
                ),
            )
            .mockImplementation(async () => Response.json(original));
        vi.stubGlobal("fetch", fetcher);
        try {
            const http = new HttpMetadataFetcher();
            const mediaOverride = {
                source: "https://old.example",
                destination: "https://new.example",
            };
            const url = "https://new.example/token";
            const metadata = await http.fetchMetadata(url, { mediaOverride });
            expect(metadata).toMatchObject({
                image: "https://new.example/image?a=1#v",
                animationUrl: "https://new.example/video",
                externalUrl: original.external_url,
                rawJson: JSON.stringify(original),
            });
            const other = await http.fetchMetadata(url, {
                mediaOverride,
                imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.ImageUrl,
                animationSourceField: null,
            });
            expect(other?.image).toBe(original.image_url);
            expect(other?.animationUrl).toBeUndefined();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("stores the mirror URLs of selected IPFS fields while preserving raw JSON", async () => {
        const data = {
            cover: "ipfs://QmImage/1.png",
            interactive: "ipfs://QmVideo/1",
        };
        const http = new HttpMetadataFetcher({
            ipfsGateway: "https://admin.example",
        });
        const result = await http.fetchMetadata(buildMetadataDataUri(data), {
            mediaOverride: {
                source: null,
                destination: "https://mirror.example/static",
            },
            imageSourceField: "cover",
            animationSourceField: "interactive",
        });
        expect(result).toMatchObject({
            image: "https://mirror.example/static/QmImage/1.png",
            animationUrl: "https://mirror.example/static/QmVideo/1",
            rawJson: JSON.stringify(data),
        });
    });

    it("preserves every attribute in captured Cambria metadata with multiple values for one key", async () => {
        // Public tokenURI metadata captured on 2026-10-17. Affinity is multivalued.
        const metadata = await new HttpMetadataFetcher().fetchMetadata(
            buildMetadataDataUri(cambriaMetadata),
        );
        expect(metadata?.attributes).toHaveLength(12);
        expect(
            metadata?.attributes
                .filter((attribute) => attribute.traitType === "Affinity")
                .map((attribute) => attribute.value),
        ).toEqual(["Pugilist", "Prospector", "Delver", "Forager"]);
        expect(metadata?.attributes).toContainEqual({
            traitType: "Affinities",
            displayType: undefined,
            value: "4",
        });
        expect(metadata?.attributes).toContainEqual({
            traitType: "Top Affinity Score",
            displayType: "number",
            value: 98,
        });
    });

    it("keeps multivalued explicit attributes ahead of fallback containers", async () => {
        const metadata = await new HttpMetadataFetcher().fetchMetadata(
            buildMetadataDataUri({
                [TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD.Attributes]:
                    cambriaMetadata.attributes,
                [TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD.Features]: {
                    Palette: "Blue",
                },
            }),
        );
        expect(metadata?.attributes).toHaveLength(
            cambriaMetadata.attributes.length,
        );
        expect(
            metadata?.attributes.some(
                (attribute) => attribute.traitType === "Palette",
            ),
        ).toBe(false);
    });

    it("uses multivalued traits when no usable features map is available", async () => {
        for (const features of [undefined, {}, { ignored: null }]) {
            const metadata = await new HttpMetadataFetcher().fetchMetadata(
                buildMetadataDataUri({
                    [TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD.Traits]:
                        cambriaMetadata.attributes,
                    [TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD.Features]:
                        features,
                }),
            );
            expect(metadata?.attributes).toHaveLength(
                cambriaMetadata.attributes.length,
            );
        }
    });

    it("still rejects repeated names in unrecognized heuristic containers", async () => {
        const metadata = await new HttpMetadataFetcher().fetchMetadata(
            buildMetadataDataUri({
                [TEST_EXPLICIT_TRAIT_CONTAINER_FIELD]:
                    cambriaMetadata.attributes,
            }),
        );
        expect(metadata?.attributes).toEqual([]);
    });

    it("uses generator_url as the animation fallback", async () => {
        const generatorUrl = "https://generator.example/token/1";
        const uri = buildMetadataDataUri({
            [TOKEN_METADATA_ANIMATION_SOURCE_FIELD.GeneratorUrl]: generatorUrl,
        });
        const fetcher = new HttpMetadataFetcher();

        const metadata = await fetcher.fetchMetadata(uri);

        expect(metadata?.animationUrl).toBe(generatorUrl);
    });

    it("uses requested bootstrap animation source field for canonical animation", async () => {
        const generatorUrl = "https://generator.example/token/1";
        const uri = buildMetadataDataUri({
            [TOKEN_METADATA_ANIMATION_SOURCE_FIELD.AnimationUrl]:
                "https://example.com/animation.html",
            [TOKEN_METADATA_ANIMATION_SOURCE_FIELD.GeneratorUrl]: generatorUrl,
        });
        const fetcher = new HttpMetadataFetcher();

        const metadata = await fetcher.fetchMetadata(uri, {
            animationSourceField:
                TOKEN_METADATA_ANIMATION_SOURCE_FIELD.GeneratorUrl,
        });

        expect(metadata?.animationUrl).toBe(generatorUrl);
    });

    it("omits animation_url when bootstrap animation source capture is disabled", async () => {
        const uri = buildMetadataDataUri({
            [TOKEN_METADATA_ANIMATION_SOURCE_FIELD.AnimationUrl]:
                "https://example.com/animation.html",
        });
        const fetcher = new HttpMetadataFetcher();

        const metadata = await fetcher.fetchMetadata(uri, {
            animationSourceField: null,
        });

        expect(metadata?.animationUrl).toBeUndefined();
    });

    it("uses requested bootstrap image source field for canonical image", async () => {
        const imageData = "data:image/svg+xml;base64,PHN2Zy8+";
        const uri = buildMetadataDataUri({
            [TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image]:
                "https://example.com/preview.png",
            [TOKEN_METADATA_IMAGE_SOURCE_FIELD.SvgImageData]: imageData,
        });
        const fetcher = new HttpMetadataFetcher();

        const metadata = await fetcher.fetchMetadata(uri, {
            imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.SvgImageData,
        });

        expect(metadata?.image).toBe(imageData);
    });

    it("uses traits as the explicit fallback attribute container", async () => {
        const uri = buildMetadataDataUri({
            [TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD.Traits]: [
                {
                    [TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.TraitType]:
                        "Metropolis",
                    [TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.Value]:
                        "Palette: Vermeer",
                },
            ],
        });
        const fetcher = new HttpMetadataFetcher();

        const metadata = await fetcher.fetchMetadata(uri);

        expect(metadata?.attributes).toEqual([
            {
                traitType: "Metropolis",
                displayType: undefined,
                value: "Palette: Vermeer",
            },
        ]);
    });

    it("uses features object traits when fallback traits repeat the same key", async () => {
        const uri = buildMetadataDataUri({
            [TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD.Traits]: [
                {
                    [TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.TraitType]:
                        "Metropolis",
                    [TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.Value]: "City: Berlin",
                },
                {
                    [TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.TraitType]:
                        "Metropolis",
                    [TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.Value]: "Paper: White",
                },
            ],
            [TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD.Features]: {
                City: "Berlin",
                Paper: "White",
                Signed: "No",
                Palette: "Mariposa",
                [TEST_FEATURE_ATTRIBUTE_KEY_WITH_SPACE]: "Oil",
                [TEST_FEATURE_ATTRIBUTE_KEY_WITH_PIPE]: "100 | 647",
            },
        });
        const fetcher = new HttpMetadataFetcher();

        const metadata = await fetcher.fetchMetadata(uri);

        expect(metadata?.attributes).toEqual([
            {
                traitType: "City",
                displayType: undefined,
                value: "Berlin",
            },
            {
                traitType: "Paper",
                displayType: undefined,
                value: "White",
            },
            {
                traitType: "Signed",
                displayType: undefined,
                value: "No",
            },
            {
                traitType: "Palette",
                displayType: undefined,
                value: "Mariposa",
            },
            {
                traitType: TEST_FEATURE_ATTRIBUTE_KEY_WITH_SPACE,
                displayType: undefined,
                value: "Oil",
            },
            {
                traitType: TEST_FEATURE_ATTRIBUTE_KEY_WITH_PIPE,
                displayType: undefined,
                value: "100 | 647",
            },
        ]);
    });

    it("uses a simple trait-like key/value container as the last-resort fallback", async () => {
        const uri = buildMetadataDataUri({
            [TEST_HEURISTIC_ATTRIBUTE_CONTAINER_FIELD]: [
                {
                    [TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.Key]: "Palette",
                    [TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.Value]: "Vermeer",
                },
            ],
        });
        const fetcher = new HttpMetadataFetcher();

        const metadata = await fetcher.fetchMetadata(uri);

        expect(metadata?.attributes).toEqual([
            {
                traitType: "Palette",
                displayType: undefined,
                value: "Vermeer",
            },
        ]);
    });

    it("uses explicit trait/value pairs from an arbitrary top-level container", async () => {
        const uri = buildMetadataDataUri({
            [TEST_EXPLICIT_TRAIT_CONTAINER_FIELD]: [
                {
                    [TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.Trait]: "Brush Style",
                    [TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.Value]: "Oil",
                },
            ],
        });
        const fetcher = new HttpMetadataFetcher();

        const metadata = await fetcher.fetchMetadata(uri);

        expect(metadata?.attributes).toEqual([
            {
                traitType: "Brush Style",
                displayType: undefined,
                value: "Oil",
            },
        ]);
    });
});

function buildMetadataDataUri(metadata: Record<string, unknown>): string {
    return `data:application/json,${encodeURIComponent(JSON.stringify(metadata))}`;
}
