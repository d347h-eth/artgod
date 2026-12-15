import { createHash } from "node:crypto";
import { db } from "@artgod/shared/database";
import { mapCollectionTokenScope } from "@artgod/shared/read-models/collections";
import {
    BIDDING_COMPETITION_PRESET_SQL,
    mapBiddingCompetitionPresetRow,
    type BiddingCompetitionPresetRow,
} from "@artgod/shared/database/bidding-competition-presets";
import {
    TRADING_BOT_KIND,
    TRADING_JOB_STATUS,
    type TradingJobStatus,
    type TradingJobTargetKind,
    type TradingTraitCriterion,
} from "@artgod/shared/types";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import {
    BiddingPolicyConflictError,
    type BiddingPolicySummary,
    type BiddingPolicyVersion,
    type BiddingPolicyPage,
    type CanonicalBiddingJob,
    type CanonicalBiddingCollection,
} from "@artgod/shared/security/bidding-policy";
import { COLLECTION_TOKEN_SCOPE_KIND } from "@artgod/shared/collections/token-scope";
import { TradingValidationError } from "../../application/use-cases/trading/types.js";

// Leave room for either the exact-job envelope (chain, revision and digest)
// or the page envelope and cursor. The same job's OpenSea slug also appears
// in the collection descriptor beside two bounded ArtGod slugs and token scope.
function encodedJobFits(job: CanonicalBiddingJob): boolean {
    const envelopeReserveBytes = 2048;
    return (
        Buffer.byteLength(JSON.stringify(job)) + envelopeReserveBytes <=
        RUNTIME_SECURITY.limits.requestBodyBytes
    );
}

type JobRow = BiddingCompetitionPresetRow & {
    job_id: string;
    revision: number;
    status: TradingJobStatus;
    collection_id: number;
    collection_chain_id: number;
    address: string;
    slug: string;
    opensea_slug: string | null;
    token_scope_kind: string;
    scope_start_token_id: string | null;
    scope_total_supply: number | null;
    target_kind: TradingJobTargetKind;
    token_id: string | null;
    quantity: number | null;
    target_traits_json: string | null;
    competitor_traits_json: string | null;
    floor_wei: string;
    ceiling_wei: string;
    delta_wei: string;
    accepted_operation_id: string | null;
    accepted_contract_address: string | null;
    accepted_opensea_slug: string | null;
};

const CANONICAL_JOBS_SELECT =
    "SELECT " +
    BIDDING_COMPETITION_PRESET_SQL.fields +
    "j.job_id,j.revision,j.status,j.collection_id,j.target_kind,j.token_id," +
    "c.chain_id AS collection_chain_id,c.address,c.slug,c.opensea_slug,c.token_scope_kind,c.scope_start_token_id,c.scope_total_supply," +
    "s.quantity,s.target_traits_json,s.competitor_traits_json,s.floor_wei,s.ceiling_wei,s.delta_wei," +
    "a.accepted_operation_id,a.contract_address AS accepted_contract_address,a.opensea_slug AS accepted_opensea_slug " +
    "FROM trading_jobs j JOIN trading_bidding_job_specs s ON s.job_id=j.job_id " +
    BIDDING_COMPETITION_PRESET_SQL.joins +
    "JOIN collections c ON c.collection_id=j.collection_id " +
    "LEFT JOIN bidding_job_authorizations a ON a.job_id=j.job_id AND a.job_revision=j.revision " +
    "WHERE j.chain_id=? AND j.bot_kind=?";

export type PolicyDeclaration = Omit<
    BiddingPolicySummary,
    "effectiveRevision" | "unresolvedLeaseCount"
>;

// The database handle can change when the runtime reopens its store. Only the
// immutable declaration is cached. Current epoch acknowledgements and pending
// leases always come from the caller's SQLite transaction.
const declarations = new WeakMap<
    typeof db.raw,
    { stamp: string; declaration: PolicyDeclaration }
>();

/** All reads, including cache validation, use the same SQLite snapshot as their consumer. */
export function biddingDeclaration(
    chainId: number,
    pin?: BiddingPolicyVersion,
): PolicyDeclaration {
    if (!db.raw.inTransaction)
        throw new Error(
            "Bidding policy reads require a consistent SQLite snapshot",
        );
    const source = db
        .prepare<
            [number]
        >("SELECT name,hex(stamp) AS stamp, " + "(SELECT COALESCE(MAX(revision),0) FROM bidding_policy_revisions) AS requested_revision " + "FROM chains CROSS JOIN bidding_policy_generation WHERE type='evm' AND public_chain_id=? AND singleton=1")
        .get(chainId) as
        | { name: string; stamp: string; requested_revision: number }
        | undefined;
    if (!source)
        throw new BiddingPolicyConflictError(
            "Configured bidding chain is unavailable",
        );
    let cached = declarations.get(db.raw);
    if (
        !cached ||
        cached.stamp !== source.stamp ||
        cached.declaration.chain.chainId !== chainId ||
        cached.declaration.chain.name !== source.name ||
        cached.declaration.requestedRevision !== source.requested_revision
    ) {
        cached = {
            stamp: source.stamp,
            declaration: readDeclaration(
                { chainId, name: source.name },
                source.requested_revision,
            ),
        };
        declarations.set(db.raw, cached);
    }
    const { declaration } = cached;
    if (
        pin &&
        (pin.requestedRevision !== declaration.requestedRevision ||
            pin.contentDigest !== declaration.contentDigest)
    )
        throw new BiddingPolicyConflictError(
            "Bidding policy changed during pagination",
        );
    return declaration;
}

/** Preserve the existing canonical JSON digest, including paused/archived jobs,
 * without constructing a history-sized JS object or string. */
function readDeclaration(
    chain: BiddingPolicySummary["chain"],
    requestedRevision: number,
): PolicyDeclaration {
    let collectionCount = 0;
    let enabledJobCount = 0;
    let legacyJobCount = 0;
    let invalidatedJobCount = 0;
    const digest = createHash("sha256");
    digest
        .update('{"chain":')
        .update(JSON.stringify(chain))
        .update(',"requestedRevision":')
        .update(JSON.stringify(requestedRevision))
        .update(',"collections":[');
    for (const collection of readEnabledCollections(chain.chainId, 0)) {
        if (collectionCount) digest.update(",");
        digest.update(JSON.stringify(collection));
        collectionCount++;
    }
    digest.update('],"jobs":[');
    const rows = db
        .prepare<[number, string]>(CANONICAL_JOBS_SELECT + " ORDER BY j.job_id")
        .iterate(
            chain.chainId,
            TRADING_BOT_KIND.Bidding,
        ) as IterableIterator<JobRow>;
    let first = true;
    for (const row of rows) {
        const job = mapJob(row, chain.chainId);
        if (!job) {
            if (row.status === TRADING_JOB_STATUS.Enabled) {
                if (!row.accepted_operation_id) legacyJobCount++;
                else invalidatedJobCount++;
            }
            continue;
        }
        if (!first) digest.update(",");
        first = false;
        digest.update(JSON.stringify(job));
        if (job.status === TRADING_JOB_STATUS.Enabled) enabledJobCount++;
    }
    digest
        .update('],"legacyJobCount":')
        .update(JSON.stringify(legacyJobCount))
        .update(',"invalidatedJobCount":')
        .update(JSON.stringify(invalidatedJobCount))
        .update("}");
    return {
        chain,
        requestedRevision,
        contentDigest: digest.digest("hex"),
        enabledJobCount,
        collectionCount,
        legacyJobCount,
        invalidatedJobCount,
    };
}

export function readCanonicalJob(
    chainId: number,
    jobId: string,
    validateNewJob = false,
): CanonicalBiddingJob | null {
    const row = db
        .prepare<
            [number, string, string]
        >(CANONICAL_JOBS_SELECT + " AND j.job_id=?")
        .get(chainId, TRADING_BOT_KIND.Bidding, jobId) as JobRow | undefined;
    if (!row) return null;
    const job = mapJob(row, chainId, validateNewJob);
    // A historical oversized inactive job is still part of the digest but
    // cannot be used as an exact signing lookup.
    return job &&
        job.status !== TRADING_JOB_STATUS.Enabled &&
        !encodedJobFits(job)
        ? null
        : job;
}

export function* readEnabledJobs(
    chainId: number,
    after = "",
): Generator<CanonicalBiddingJob> {
    const rows = db
        .prepare<
            [number, string, string, string]
        >(CANONICAL_JOBS_SELECT + " AND j.status=? AND j.job_id>? ORDER BY j.job_id")
        .iterate(
            chainId,
            TRADING_BOT_KIND.Bidding,
            TRADING_JOB_STATUS.Enabled,
            after,
        ) as IterableIterator<JobRow>;
    for (const row of rows) {
        const job = mapJob(row, chainId);
        if (job) yield job;
    }
}

function hasAcceptedIdentity(
    row: JobRow,
): row is JobRow & { accepted_operation_id: string; opensea_slug: string } {
    if (
        !row.accepted_operation_id ||
        row.accepted_contract_address !== row.address.toLowerCase() ||
        row.accepted_opensea_slug !== row.opensea_slug
    )
        return false;
    if (!row.opensea_slug || !/^0x[a-fA-F0-9]{40}$/.test(row.address))
        throw new BiddingPolicyConflictError(
            "Accepted bidding job has incomplete canonical collection identity",
        );
    return true;
}

function mapJob(
    row: JobRow,
    chainId: number,
    validateNewJob = false,
): CanonicalBiddingJob | null {
    if (!hasAcceptedIdentity(row)) return null;
    const targetTraits = parseTraits(row.target_traits_json);
    const job: CanonicalBiddingJob = {
        jobId: row.job_id,
        revision: row.revision,
        acceptedOperationId: row.accepted_operation_id,
        status: row.status,
        collectionId: row.collection_id,
        contractAddress: row.address.toLowerCase(),
        openseaSlug: row.opensea_slug,
        competitionPreset: mapBiddingCompetitionPresetRow(
            row,
            { chainId, collectionId: row.collection_id },
            targetTraits,
        ),
        target: {
            targetKind: row.target_kind,
            tokenId: row.token_id,
            quantity: row.quantity ?? 1,
            targetTraits,
            competitorTraits: parseTraits(row.competitor_traits_json),
        },
        config: {
            floorWei: row.floor_wei,
            ceilingWei: row.ceiling_wei,
            deltaWei: row.delta_wei,
        },
    };
    // A preset is supplied by ID at save time, but signing sees the entire
    // immutable version. Check the expanded size before admitting new work.
    // Historical oversized enabled jobs are individually invalidated; pause
    // and archive remain available and stay in the canonical history digest.
    if (job.status === TRADING_JOB_STATUS.Enabled && !encodedJobFits(job)) {
        if (validateNewJob)
            throw new TradingValidationError(
                "This bidding job is too large. Reduce its trait selections.",
            );
        return null;
    }
    return job;
}

function parseTraits(value: string | null): TradingTraitCriterion[] {
    return value ? (JSON.parse(value) as TradingTraitCriterion[]) : [];
}

/** A collection's native startup limits aggregate all of its enabled accepted
 * jobs. Read the explicit token count once per collection, never per job. */
export function* readEnabledCollections(
    chainId: number,
    after: number,
    through?: number,
): Generator<CanonicalBiddingCollection> {
    const rows = db
        .prepare<
            [number, string, string, number, ...number[]]
        >(CANONICAL_JOBS_SELECT + " AND j.status=? AND j.collection_id>?" + (through === undefined ? "" : " AND j.collection_id<=?") + " ORDER BY j.collection_id,j.job_id")
        .iterate(
            chainId,
            TRADING_BOT_KIND.Bidding,
            TRADING_JOB_STATUS.Enabled,
            after,
            ...(through === undefined ? [] : [through]),
        ) as IterableIterator<JobRow>;
    let current: CanonicalBiddingCollection | undefined;
    for (const row of rows) {
        const job = mapJob(row, chainId);
        if (!job) continue;
        if (current?.collectionId === row.collection_id) {
            if (BigInt(row.ceiling_wei) > BigInt(current.maxUnitBidWei))
                current.maxUnitBidWei = row.ceiling_wei;
            current.maxQuantity = Math.max(
                current.maxQuantity,
                row.quantity ?? 1,
            );
            continue;
        }
        if (current) yield current;
        const scopeCount =
            row.token_scope_kind ===
            COLLECTION_TOKEN_SCOPE_KIND.ExplicitTokenIds
                ? (
                      db
                          .prepare<
                              [number, number]
                          >("SELECT COUNT(*) AS n FROM collection_scope_tokens WHERE chain_id=? AND collection_id=?")
                          .get(row.collection_chain_id, row.collection_id) as {
                          n: number;
                      }
                  ).n
                : null;
        current = {
            collectionId: row.collection_id,
            name: row.slug,
            slug: row.slug,
            contractAddress: row.address.toLowerCase(),
            openseaSlug: job.openseaSlug,
            tokenScope: mapCollectionTokenScope({
                ...row,
                scope_token_count: scopeCount,
            }),
            maxUnitBidWei: row.ceiling_wei,
            maxQuantity: row.quantity ?? 1,
        };
    }
    if (current) yield current;
}

export function checkPolicyResponseSize<T>(response: T): T {
    if (
        Buffer.byteLength(JSON.stringify(response)) >
        RUNTIME_SECURITY.limits.requestBodyBytes
    )
        throw new BiddingPolicyConflictError(
            "Bidding policy item exceeds the response limit",
        );
    return response;
}

/** Include JSON syntax and the actual cursor in the byte budget. Verify that
 * one more matching row exists before returning a continuation. */
export function boundedPage<T>(
    { requestedRevision, contentDigest }: BiddingPolicyVersion,
    rows: Iterable<T>,
    cursor: (item: T) => string,
    maxItems: number = RUNTIME_SECURITY.limits.biddingPageItems,
): BiddingPolicyPage<T> {
    const page: BiddingPolicyPage<T> = {
        requestedRevision,
        contentDigest,
        items: [],
        nextCursor: null,
    };
    const envelopeBytes =
        Buffer.byteLength(JSON.stringify(page)) - Buffer.byteLength("null");
    let itemsBytes = 0;
    for (const item of rows) {
        const newBytes =
            itemsBytes +
            (page.items.length ? 1 : 0) +
            Buffer.byteLength(JSON.stringify(item));
        const nextBytes = Buffer.byteLength(JSON.stringify(cursor(item)));
        if (
            page.items.length === maxItems ||
            envelopeBytes + newBytes + Math.max(4, nextBytes) >
                RUNTIME_SECURITY.limits.requestBodyBytes
        ) {
            if (!page.items.length)
                throw new BiddingPolicyConflictError(
                    "Bidding policy item exceeds the response limit",
                );
            page.nextCursor = cursor(page.items[page.items.length - 1]);
            break;
        }
        page.items.push(item);
        itemsBytes = newBytes;
    }
    return page;
}
