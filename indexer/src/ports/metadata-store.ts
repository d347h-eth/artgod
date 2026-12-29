import type { CollectionExtensionInstall } from "@artgod/shared/extensions";
import type { TraitFilter } from "@artgod/shared/types/browse";
import type { DomainSyncContext } from "./domain-handlers.js";
import type {
    TokenMetadata,
    MetadataUpdatedToken,
} from "../domain/metadata.js";
import type {
    MetadataAttempt,
    MetadataAttribution,
    MetadataFetchOptions,
    MetadataPendingReason,
    MetadataPendingSummary,
    MetadataReadinessDecision,
    MetadataTarget,
} from "../domain/metadata-pending.js";

export type MetadataCandidate = MetadataTarget & {
    attribution: MetadataAttribution;
};

export type MetadataPollScope = Pick<
    CollectionExtensionInstall,
    "chainId" | "collectionId" | "extensionKey"
> & {
    contract: string;
    trait: TraitFilter;
};

/** Read-only evidence captured before HTTP. Older observations can predate catalog membership. */
export type MetadataPollToken = {
    tokenId: string;
    revision: number | null;
    checkpoint: number;
    attribution: MetadataAttribution;
};

export interface MetadataPollStore {
    activePollCollection(
        scope: MetadataPollScope,
    ): (MetadataFetchOptions & { metadataUrlOverride: string | null }) | null;
    pollTokenIds(scope: MetadataPollScope): string[];
    pollToken(
        scope: MetadataPollScope,
        tokenId: string,
    ): MetadataPollToken | null;
    /** Recheck the observed version and eligibility in the same transaction as the write and follow-ups. */
    applyPolledMetadata(
        scope: MetadataPollScope,
        token: MetadataPollToken,
        metadata: TokenMetadata,
        afterWrite: (updated: MetadataUpdatedToken) => void,
    ): boolean;
}

/** Owns atomic token materialization and durable retry obligations, never broker delivery. */
export interface MetadataStorePort {
    candidates(context: DomainSyncContext): Iterable<MetadataCandidate>;
    target(
        chainId: number,
        collectionId: number,
        tokenId: string,
    ): MetadataTarget | null;
    hasMetadata(target: MetadataTarget): boolean;
    // Fresh requests rearm exhausted work; coalesced active requests retain their content clock.
    begin(
        target: MetadataTarget,
        options: MetadataFetchOptions,
        now: number,
        attribution?: MetadataAttribution,
        // Recheck a caller's claim in the admission transaction, before retaining any work.
        canBegin?: () => boolean,
    ): MetadataAttempt | null;
    // Exhausted obligations stay durable but are excluded from automatic claims.
    claimDue(chainId: number, now: number): MetadataAttempt | null;
    renew(attempt: MetadataAttempt, now: number): void;
    defer(
        attempt: MetadataAttempt,
        reason: MetadataPendingReason,
        now: number,
        delayMs?: number,
    ): void;
    // The synchronous callback must retain required follow-ups in the same transaction.
    complete(
        attempt: MetadataAttempt,
        metadata: TokenMetadata,
        readiness: MetadataReadinessDecision,
        now: number,
        afterWrite?: (updated: MetadataUpdatedToken) => void,
    ): MetadataUpdatedToken | null;
    pendingSummary(chainId: number, now: number): MetadataPendingSummary;
}
