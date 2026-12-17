import { expect, it, vi } from "vitest";
import { resolveTokenResourceUri } from "./token-resource-uri.js";
import { EVM_TOKEN_ID_MAX } from "../evm/token-id.js";
import {
    overrideMetadataMedia,
    parseMetadataUrlOverride,
    resolveMetadataSource,
} from "./metadata-url-override.js";

it.each([null, undefined, "", "   "])(
    "keeps the default source for %s",
    async (input) => {
        const parsed = parseMetadataUrlOverride(input);
        expect(parsed).toEqual({ value: null, error: null });
        const source = "https://old.example/path/7";
        expect(
            await resolveMetadataSource(parsed.value, "7", async () => source),
        ).toEqual({ uri: source });
    },
);

it.each([
    123,
    "https://host.example/static/?key=fixed",
    "file:///tmp/{tokenId}",
    "https://{tokenId}.example",
    "https://user:pass@example.org",
    "https://host.example/?id={other}",
    "https://host.example/#{tokenId}",
    "https://host.example/{tokenId}/../fixed",
    "https://host.example/{tokenId}/{other}",
    "bad URL",
])("rejects ambiguous or unsafe input %s", (input) => {
    expect(parseMetadataUrlOverride(input).error).toBeTruthy();
});

it("replaces only the origin and cannot turn a path into a new authority", async () => {
    const { value } = parseMetadataUrlOverride(
        " https://MIRROR.example:8443/ ",
    );
    expect(value).toBe("https://mirror.example:8443");
    expect(
        await resolveMetadataSource(
            value,
            "1",
            async () =>
                "https://old.example//other.example/a%2Fb?x=1&x=2#ignored",
        ),
    ).toEqual({
        uri: "https://mirror.example:8443//other.example/a%2Fb?x=1&x=2",
        mediaOverride: { source: "https://old.example", destination: value },
    });
    expect(
        await resolveMetadataSource(value, "1", async () => null),
    ).toBeNull();
});

it.each([
    "https://mirror.example",
    "https://mirror.example/static",
    "https://mirror.example/ipfs",
])(
    "uses the exact collection base %s for independent IPFS CIDs",
    async (base) => {
        const source = await resolveMetadataSource(
            base,
            "1",
            async () => "ipfs://ipfs/QmMeta/folder 1/1?raw=1",
        );
        expect(source?.uri).toBe(base + "/QmMeta/folder%201/1?raw=1");
        expect(
            overrideMetadataMedia(
                {
                    image: "ipfs://QmImage/1.png",
                    animation_url: "ipfs://QmVideo/play%20here#start",
                    image_url: "https://other.example/image",
                    external_url: "ipfs://QmLink",
                },
                source?.mediaOverride,
            ),
        ).toEqual({
            image: base + "/QmImage/1.png",
            animation_url: base + "/QmVideo/play%20here#start",
            image_url: "https://other.example/image",
            external_url: "ipfs://QmLink",
        });
    },
);

it.each(["https://mirror.example/1", "data:application/json,%7B%7D"])(
    "keeps %s and routes embedded IPFS media to the collection base",
    async (uri) => {
        const source = await resolveMetadataSource(
            "https://mirror.example",
            "1",
            async () => uri,
        );
        expect(source?.uri).toBe(uri);
        expect(
            overrideMetadataMedia(
                { image: "ipfs://QmImage" },
                source?.mediaOverride,
            ),
        ).toEqual({ image: "https://mirror.example/QmImage" });
    },
);

it("keeps the Admin gateway for IPFS without a collection override", async () => {
    const source = await resolveMetadataSource(
        null,
        "1",
        async () => "ipfs://QmMeta/1",
    );
    expect(source).toEqual({ uri: "ipfs://QmMeta/1" });
    expect(
        resolveTokenResourceUri(source?.uri, {
            ipfsGatewayOrigin: "https://global.example",
        }),
    ).toBe("https://global.example/ipfs/QmMeta/1");
});

it.each(["/static/", "/static", "/old/v2/"])(
    "prepends the base path %s to metadata and matching media without requiring an ID template",
    async (path) => {
        const { value, error } = parseMetadataUrlOverride(
            "http://working.hostname.network" + path,
        );
        expect(error).toBeNull();
        const base = path.startsWith("/old")
            ? "http://working.hostname.network/old/v2"
            : "http://working.hostname.network/static";
        expect(value).toBe(base);
        const source = await resolveMetadataSource(
            value,
            "7",
            async () => "https://old.example/nft/a%2Fb.json?version=1",
        );
        expect(source?.uri).toBe(base + "/nft/a%2Fb.json?version=1");
        expect(
            overrideMetadataMedia(
                {
                    image: "https://old.example/art/7.jpg?size=l",
                    animation_url: "https://old.example/play/7#frame",
                    image_url: "https://other.example/7.jpg",
                },
                source?.mediaOverride,
            ),
        ).toEqual({
            image: base + "/art/7.jpg?size=l",
            animation_url: base + "/play/7#frame",
            image_url: "https://other.example/7.jpg",
        });
    },
);

it("uses exact decimal IDs in the path and query without an onchain read", async () => {
    const { value } = parseMetadataUrlOverride(
        "https://new.example/{tokenId}.json?id={tokenId}",
    );
    const id = EVM_TOKEN_ID_MAX.toString();
    const read = vi.fn(async () => null);
    expect(await resolveMetadataSource(value, id, read)).toEqual({
        uri: `https://new.example/${id}.json?id=${id}`,
    });
    expect(await resolveMetadataSource(value, "../other", read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
});
