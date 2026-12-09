import { isBootstrapCollectionSlug } from "./bootstrap.js";
import type { SettingsDefaultKey } from "./generated-settings-defaults.js";
import { getSettingDefault } from "./generated-settings-defaults.js";
import { isSlugRef, normalizeSlugRef } from "../utils/ref-resolver.js";

export const PUBLIC_APP_DEPLOYMENT_ENV_KEY = {
    Mode: "PUBLIC_APP_DEPLOYMENT_MODE",
    ChainRef: "PUBLIC_APP_CHAIN_REF",
    CollectionRef: "PUBLIC_APP_COLLECTION_REF",
    Sites: "PUBLIC_APP_SITES",
} as const satisfies Record<string, SettingsDefaultKey>;

export const APP_DEPLOYMENT_MODE = {
    Standard: "standard",
    PublicSingleCollection: "public_single_collection",
    PublicReadOnly: "public_read_only",
} as const;

export type AppDeploymentMode =
    (typeof APP_DEPLOYMENT_MODE)[keyof typeof APP_DEPLOYMENT_MODE];

export type PublicCollectionScope = Readonly<{
    chainRef: string;
    collectionRef: string;
}>;

export type PublicSiteBinding = PublicCollectionScope &
    Readonly<{ hostname: string }>;

/** Nonsecret publication configuration; database presence never publishes a collection. */
export type AppDeploymentConfig = {
    mode: AppDeploymentMode;
    publicCollectionScope: PublicCollectionScope | null;
    publicSites?: readonly PublicSiteBinding[];
};

export function isAppDeploymentMode(value: string): value is AppDeploymentMode {
    return Object.values(APP_DEPLOYMENT_MODE).some((mode) => mode === value);
}

export function parseAppDeploymentMode(
    value: string | undefined,
): AppDeploymentMode {
    const mode =
        value?.trim() || getSettingDefault(PUBLIC_APP_DEPLOYMENT_ENV_KEY.Mode);
    if (!isAppDeploymentMode(mode)) {
        throw new Error(
            `Invalid ${PUBLIC_APP_DEPLOYMENT_ENV_KEY.Mode}: ${mode}`,
        );
    }
    return mode;
}

/** Capabilities depend on public permission, independently of the number of sites. */
export function isPublicDeployment(mode: AppDeploymentMode): boolean {
    return mode !== APP_DEPLOYMENT_MODE.Standard;
}

export function isPublicSingleCollectionDeployment(
    mode: AppDeploymentMode,
): boolean {
    return mode === APP_DEPLOYMENT_MODE.PublicSingleCollection;
}

/** Bindings contain DNS hostnames, without scheme, port, path, or wildcard. */
export function normalizePublicSiteHostname(value: string): string {
    const hostname = value.trim().toLowerCase().replace(/\.$/, "");
    if (
        hostname.length > 253 ||
        !hostname
            .split(".")
            .every((label) =>
                /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
            )
    ) {
        throw new Error("Invalid public site hostname");
    }
    return hostname;
}

export function parseAppDeploymentConfig(
    env: Record<string, string | undefined>,
): AppDeploymentConfig {
    const mode = parseAppDeploymentMode(
        env[PUBLIC_APP_DEPLOYMENT_ENV_KEY.Mode],
    );
    const rawSites = env[PUBLIC_APP_DEPLOYMENT_ENV_KEY.Sites]?.trim();
    if (mode === APP_DEPLOYMENT_MODE.PublicReadOnly) {
        let sites: unknown;
        try {
            sites = JSON.parse(rawSites || "null");
        } catch {
            throw new Error(
                `Invalid ${PUBLIC_APP_DEPLOYMENT_ENV_KEY.Sites}: expected a JSON array`,
            );
        }
        return {
            mode,
            publicCollectionScope: null,
            publicSites: parsePublicSiteBindings(sites),
        };
    }
    if (rawSites) {
        throw new Error(
            `${PUBLIC_APP_DEPLOYMENT_ENV_KEY.Sites} requires ${APP_DEPLOYMENT_MODE.PublicReadOnly}`,
        );
    }
    if (mode === APP_DEPLOYMENT_MODE.Standard) {
        return { mode, publicCollectionScope: null };
    }
    return {
        mode,
        publicCollectionScope: {
            chainRef: parsePublicRef(
                env[PUBLIC_APP_DEPLOYMENT_ENV_KEY.ChainRef],
                PUBLIC_APP_DEPLOYMENT_ENV_KEY.ChainRef,
                isSlugRef,
            ),
            collectionRef: parsePublicRef(
                env[PUBLIC_APP_DEPLOYMENT_ENV_KEY.CollectionRef],
                PUBLIC_APP_DEPLOYMENT_ENV_KEY.CollectionRef,
                isBootstrapCollectionSlug,
            ),
        },
    };
}

export function parsePublicSiteBindings(
    value: unknown,
): readonly PublicSiteBinding[] {
    if (!Array.isArray(value) || value.length === 0) {
        throw new Error(
            `${PUBLIC_APP_DEPLOYMENT_ENV_KEY.Sites} requires a nonempty array`,
        );
    }
    const hosts = new Set<string>();
    return Object.freeze(
        value.map((entry: unknown) => {
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
                throw new Error(
                    `Invalid ${PUBLIC_APP_DEPLOYMENT_ENV_KEY.Sites} binding`,
                );
            }
            const site = entry as Record<string, unknown>;
            if (
                typeof site.hostname !== "string" ||
                Object.keys(site).some(
                    (key) =>
                        !["hostname", "chainRef", "collectionRef"].includes(
                            key,
                        ),
                )
            ) {
                throw new Error(
                    `Invalid ${PUBLIC_APP_DEPLOYMENT_ENV_KEY.Sites} binding`,
                );
            }
            const hostname = normalizePublicSiteHostname(site.hostname);
            if (hosts.has(hostname))
                throw new Error(`Duplicate public site hostname: ${hostname}`);
            hosts.add(hostname);
            return Object.freeze({
                hostname,
                chainRef: parsePublicRef(site.chainRef, "chainRef", isSlugRef),
                collectionRef: parsePublicRef(
                    site.collectionRef,
                    "collectionRef",
                    isBootstrapCollectionSlug,
                ),
            });
        }),
    );
}

export function publicCollectionScopeKey(scope: PublicCollectionScope): string {
    return `${normalizeSlugRef(scope.chainRef)}:${normalizeSlugRef(scope.collectionRef)}`;
}

/** A finite set fixed at startup. Host aliases do not multiply cache ownership. */
export function getPublicCollectionScopes(
    config: AppDeploymentConfig,
): readonly PublicCollectionScope[] {
    if (config.mode === APP_DEPLOYMENT_MODE.Standard) return [];
    if (config.mode === APP_DEPLOYMENT_MODE.PublicSingleCollection) {
        if (!config.publicCollectionScope)
            throw new Error("Missing public collection scope");
        return [config.publicCollectionScope];
    }
    const sites = parsePublicSiteBindings(config.publicSites);
    return [
        ...new Map(
            sites.map((site) => [publicCollectionScopeKey(site), site]),
        ).values(),
    ];
}

export function matchesPublicCollectionScope(
    scope: PublicCollectionScope,
    chainRef: string,
    collectionRef: string,
): boolean {
    return (
        publicCollectionScopeKey(scope) ===
        publicCollectionScopeKey({ chainRef, collectionRef })
    );
}

/** Unknown hosts have no page context; never select the first configured site. */
export function resolvePublicSiteScope(
    config: AppDeploymentConfig,
    hostname: string,
): PublicCollectionScope | null {
    if (config.mode === APP_DEPLOYMENT_MODE.PublicSingleCollection)
        return config.publicCollectionScope;
    if (config.mode !== APP_DEPLOYMENT_MODE.PublicReadOnly) return null;
    const host = normalizePublicSiteHostname(hostname);
    const site = config.publicSites?.find(
        (binding) => binding.hostname === host,
    );
    return site
        ? { chainRef: site.chainRef, collectionRef: site.collectionRef }
        : null;
}

function parsePublicRef(
    value: unknown,
    key: string,
    isValid: (ref: string) => boolean,
): string {
    if (typeof value !== "string" || !value.trim())
        throw new Error(`Missing ${key}`);
    const ref = normalizeSlugRef(value);
    if (!isValid(ref)) throw new Error(`Invalid ${key}`);
    return ref;
}
