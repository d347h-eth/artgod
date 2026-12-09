/** Generic prepared collections shared by HTTP, SSR, and browser verification. */
export const PUBLIC_WEB_FIXTURE = {
    port: 42709,
    chainRef: "ethereum",
    tokenRef: "101",
    sites: [
        {
            hostname: "alpha.localhost",
            chainRef: "ethereum",
            // Existing bootstrap slugs may contain consecutive hyphens.
            collectionRef: "public--alpha",
        },
        {
            hostname: "beta.localhost",
            chainRef: "ethereum",
            collectionRef: "public-beta",
        },
    ],
    unpublishedRef: "public-unpublished",
    missingRef: "public-missing",
} as const;
