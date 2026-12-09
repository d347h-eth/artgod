import { BOOTSTRAP_COLLECTION_SLUG_MAX_LENGTH } from "./bootstrap.js";
import { describe, expect, it } from "vitest";
import {
    APP_DEPLOYMENT_MODE as Mode,
    PUBLIC_APP_DEPLOYMENT_ENV_KEY as Env,
    getPublicCollectionScopes,
    isPublicDeployment,
    parseAppDeploymentConfig,
    resolvePublicSiteScope,
} from "./deployment.js";

const sites = [
    {
        hostname: " One.Example. ",
        chainRef: " Ethereum ",
        collectionRef: "Alpha",
    },
    { hostname: "two.example", chainRef: "ethereum", collectionRef: "beta" },
    { hostname: "alias.example", chainRef: "ethereum", collectionRef: "alpha" },
];
const multi = (value: unknown) =>
    parseAppDeploymentConfig({
        [Env.Mode]: Mode.PublicReadOnly,
        [Env.Sites]: JSON.stringify(value),
    });

describe("public deployment contract", () => {
    it("preserves standard and legacy singleton configuration", () => {
        expect(parseAppDeploymentConfig({})).toEqual({
            mode: Mode.Standard,
            publicCollectionScope: null,
        });
        const legacy = parseAppDeploymentConfig({
            [Env.Mode]: Mode.PublicSingleCollection,
            [Env.ChainRef]: " Ethereum ",
            [Env.CollectionRef]: " Alpha ",
        });
        expect(getPublicCollectionScopes(legacy)).toEqual([
            { chainRef: "ethereum", collectionRef: "alpha" },
        ]);
        expect(resolvePublicSiteScope(legacy, "any.example")).toEqual(
            legacy.publicCollectionScope,
        );
        expect(isPublicDeployment(legacy.mode)).toBe(true);
        expect(isPublicDeployment(Mode.PublicReadOnly)).toBe(true);
        expect(isPublicDeployment(Mode.Standard)).toBe(false);
    });

    it.each([
        "public--alpha",
        "-alpha",
        "alpha-",
        "x".repeat(BOOTSTRAP_COLLECTION_SLUG_MAX_LENGTH),
    ])(
        "publishes the stored bootstrap slug %s in both public modes",
        (slug) => {
            const collectionRef = ` ${slug.toUpperCase()} `;
            const host = "one.example";
            const expected = { chainRef: "ethereum", collectionRef: slug };
            const legacy = parseAppDeploymentConfig({
                [Env.Mode]: Mode.PublicSingleCollection,
                [Env.ChainRef]: expected.chainRef,
                [Env.CollectionRef]: collectionRef,
            });
            const configured = multi([
                { hostname: host, chainRef: expected.chainRef, collectionRef },
            ]);
            expect(resolvePublicSiteScope(legacy, host)).toEqual(expected);
            expect(resolvePublicSiteScope(configured, host)).toEqual(expected);
        },
    );

    it("normalizes bindings, deduplicates aliases, and rejects unknown hosts", () => {
        const deployment = multi(sites);
        expect(getPublicCollectionScopes(deployment)).toHaveLength(2);
        expect(resolvePublicSiteScope(deployment, "ONE.EXAMPLE.")).toEqual({
            chainRef: "ethereum",
            collectionRef: "alpha",
        });
        expect(resolvePublicSiteScope(deployment, "two.example")).toEqual({
            chainRef: "ethereum",
            collectionRef: "beta",
        });
        expect(
            resolvePublicSiteScope(deployment, "unknown.example"),
        ).toBeNull();
    });

    it.each(
        [
            null,
            [],
            {},
            [null],
            [{ ...sites[0], extra: true }],
            [{ ...sites[0], hostname: "https://one.example" }],
            [{ ...sites[0], hostname: "*.example" }],
            [{ ...sites[0], hostname: "one.example:443" }],
            [{ ...sites[0], hostname: "" }],
            [{ ...sites[0], chainRef: "../ethereum" }],
            [{ ...sites[0], chainRef: "test--chain" }],
            [{ ...sites[0], collectionRef: "public/alpha" }],
            [
                {
                    ...sites[0],
                    collectionRef: "x".repeat(
                        BOOTSTRAP_COLLECTION_SLUG_MAX_LENGTH + 1,
                    ),
                },
            ],
            [{ ...sites[0], collectionRef: "" }],
            [sites[0], { ...sites[1], hostname: "one.example" }],
        ].map((value) => ({ value })),
    )("rejects malformed or conflicting publication $value", ({ value }) => {
        expect(() => multi(value)).toThrow();
    });

    it("fails closed for invalid mode, malformed JSON, missing scope, or inactive bindings", () => {
        expect(() => parseAppDeploymentConfig({ [Env.Mode]: "typo" })).toThrow(
            Env.Mode,
        );
        expect(() =>
            parseAppDeploymentConfig({
                [Env.Mode]: Mode.PublicReadOnly,
                [Env.Sites]: "{",
            }),
        ).toThrow(Env.Sites);
        expect(() =>
            parseAppDeploymentConfig({
                [Env.Mode]: Mode.PublicSingleCollection,
            }),
        ).toThrow(Env.ChainRef);
        expect(() =>
            parseAppDeploymentConfig({ [Env.Sites]: JSON.stringify(sites) }),
        ).toThrow(Env.Sites);
    });
});
