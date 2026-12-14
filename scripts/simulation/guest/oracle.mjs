import { ACTIVITY_KIND } from "../../../shared/types/activity-feed.ts";
import assert from "node:assert/strict";
import { decodeEventLog, encodeEventTopics } from "viem";
import { COLLECTION_STANDARD } from "../../../shared/types/browse.ts";
import { TRANSFER_ABI } from "../world/wire.mjs";
import { assertSimulationProperty as property } from "./oracle-assertions.mjs";
import { assertCanonicalFillFacts } from "./fill-oracle.mjs";
import {
    ORDERBOOK_VENUE,
    ORDER_STATUS,
    ORDER_SOURCE_STATUS,
    ORDER_SIDE,
} from "../../../shared/market-data/orders.ts";

export const SIMULATION_PROPERTY = Object.freeze({
    CollectionCoverage: "canonical-collection-coverage",
    CanonicalHeaders: "canonical-stored-headers",
    CanonicalOwnership: "canonical-erc721-ownership",
    CanonicalTransfers: "canonical-transfer-facts",
    SellValidation: "current-sell-validation",
    BuyValidation: "current-buy-validation",
    RetainedUnattributedCancellation: "retained-unattributed-cancellation",
});

const TRANSFER_TOPIC = encodeEventTopics({
    abi: TRANSFER_ABI,
    eventName: "Transfer",
})[0];

const ownerOrder = (left, right) =>
    left.token_id.localeCompare(right.token_id) ||
    left.owner.localeCompare(right.owner);
const transferOrder = (left, right) =>
    left.block_number - right.block_number ||
    left.log_index - right.log_index ||
    left.token_id.localeCompare(right.token_id) ||
    left.tx_hash.localeCompare(right.tx_hash);

// Decode independent external wire facts, without invoking the production event
// decoder, ownership reducer, rollback implementation or persistence adapter.
function canonicalTransferFacts(ledger, branch, head) {
    const facts = [];
    for (let number = ledger.anchorBlock + 1; number <= head; number++) {
        const block = ledger.blockAt(branch, number);
        for (const log of block.logs) {
            if (
                log.address.toLowerCase() !==
                    ledger.addresses.nft.toLowerCase() ||
                log.topics[0] !== TRANSFER_TOPIC
            )
                continue;
            const { args } = decodeEventLog({
                abi: TRANSFER_ABI,
                data: log.data,
                topics: log.topics,
                strict: true,
            });
            facts.push({
                chain_id: ledger.chainId,
                contract_address: log.address.toLowerCase(),
                from_address: args.from.toLowerCase(),
                to_address: args.to.toLowerCase(),
                token_id: args.tokenId.toString(),
                amount: "1",
                block_number: block.number,
                block_hash: block.hash,
                block_timestamp: block.timestamp,
                tx_hash: log.transactionHash,
                log_index: Number(BigInt(log.logIndex)),
                kind: COLLECTION_STANDARD.Erc721,
            });
        }
    }
    return facts.sort(transferOrder);
}

/** Expected coverage and headers come from the independent external chain ledger. */
export function assertCanonicalAcquisition({
    snapshot,
    ledger,
    branch,
    head,
    rolledBack = false,
}) {
    const heights = Array.from(
        { length: head - ledger.anchorBlock },
        (_, index) => ledger.anchorBlock + index + 1,
    );
    property(SIMULATION_PROPERTY.CollectionCoverage, () => {
        assert.deepEqual(
            snapshot.coverage
                .map((row) => row.block_number)
                .filter((number) => number > ledger.anchorBlock),
            heights,
            "The tested collection must cover every post-anchor block through its winning head exactly once",
        );
    });
    property(SIMULATION_PROPERTY.CanonicalHeaders, () => {
        const actual = snapshot.headers.filter(
            (row) => row.block_number > ledger.anchorBlock,
        );
        assert.deepEqual(
            actual.map((row) => row.block_number),
            heights,
            "Stored post-anchor headers must cover the declared final head",
        );
        for (const row of actual) {
            const expected = ledger.blockAt(branch, row.block_number);
            assert.equal(
                row.block_hash,
                expected.hash,
                `Canonical hash at block ${row.block_number}`,
            );
            assert.equal(
                row.parent_hash,
                expected.parentHash,
                `Canonical parent at block ${row.block_number}`,
            );
        }
    });
    property(SIMULATION_PROPERTY.CanonicalOwnership, () => {
        const expected = [...ledger.stateAt(branch, head).owners].map(
            ([tokenId, owner]) => ({
                token_id: tokenId,
                owner: owner.toLowerCase(),
                amount: "1",
                // Bootstrap writes ownership at its snapshot anchor. Only the
                // token moved on the orphan branch gets a rollback checkpoint.
                last_block_number: Math.max(
                    ledger.anchorBlock,
                    ledger.firstBlock + 100 + Number(tokenId),
                    tokenId === "1" &&
                        branch === "A" &&
                        head >= ledger.firstBlock + 104
                        ? ledger.firstBlock + 104
                        : 0,
                    tokenId === "1" && rolledBack ? ledger.forkBlock : 0,
                ),
            }),
        );
        assert.deepEqual(
            snapshot.owners
                .map(({ token_id, owner, amount, last_block_number }) => ({
                    last_block_number,
                    token_id,
                    owner,
                    amount,
                }))
                .sort(ownerOrder),
            expected.sort(ownerOrder),
            "Every simulated ERC721 must have exactly its canonical owner and one unit, without collateral or orphan balances",
        );
    });
    property(SIMULATION_PROPERTY.CanonicalTransfers, () => {
        const expected = canonicalTransferFacts(ledger, branch, head);
        // Bootstrap ownership snapshots do not guarantee stored pre-anchor
        // transfer history. Require exact facts for the range acquired here.
        assert.deepEqual(
            snapshot.transfers
                .filter((row) => row.block_number > ledger.anchorBlock)
                .map((row) =>
                    Object.fromEntries(
                        [
                            "chain_id",
                            "contract_address",
                            "from_address",
                            "to_address",
                            "token_id",
                            "amount",
                            "block_number",
                            "block_hash",
                            "block_timestamp",
                            "tx_hash",
                            "log_index",
                            "kind",
                        ].map((key) => [key, row[key]]),
                    ),
                )
                .sort(transferOrder),
            expected,
            "Stored post-anchor transfer facts must equal the canonical external logs exactly, with no missing, duplicate or orphan facts",
        );
    });
    assertCanonicalFillFacts({ snapshot, ledger, branch, head });
}

function assertObservedRevision(snapshot, name) {
    assert.ok(
        Number.isSafeInteger(snapshot?.revision) && snapshot.revision >= 0,
        `Cancellation endpoint requires a valid ${name} chain revision`,
    );
}

function observedBid(snapshot, orderId, name, status) {
    const order = snapshot.orders?.find((row) => row.id === orderId);
    assert.ok(order, `Cancellation endpoint requires the ${name} order`);
    assert.equal(order.side, ORDER_SIDE.Buy);
    assert.equal(order.source_status, ORDER_SOURCE_STATUS.Active);
    assert.equal(order.fillability_status, status);
    assert.equal(
        order.block_number,
        null,
        `Cancellation endpoint requires explicit unattributed ${name} evidence`,
    );
    return order;
}

function bidDiagnostics(snapshot, order) {
    return {
        revision: snapshot.revision,
        order,
        proof:
            snapshot.validationProofs?.find(
                (row) => row.order_id === order.id,
            ) ?? null,
    };
}

/** The caller admits this before snapshot only after witnessing the completed
 * A105 bidder-counter read and actual status commit before branch switch.
 * Terminal metadata/proof cleanup does not revoke that business-state witness. */
function retainedCancellation({ before, snapshot, orderId }) {
    assertObservedRevision(before, "before");
    assertObservedRevision(snapshot, "current");
    assert.ok(
        snapshot.revision > before.revision,
        "Retained cancellation must be observed after committed rollback",
    );
    const previous = observedBid(
        before,
        orderId,
        "before",
        ORDER_STATUS.Cancelled,
    );
    const current = observedBid(
        snapshot,
        orderId,
        "current",
        ORDER_STATUS.Cancelled,
    );
    assert.ok(
        Number.isSafeInteger(previous.validated_at) &&
            previous.validated_at > 0,
        "The pre-rollback cancellation must have actually been validated",
    );
    return {
        property: SIMULATION_PROPERTY.RetainedUnattributedCancellation,
        orderId,
        before: bidDiagnostics(before, previous),
        current: bidDiagnostics(snapshot, current),
    };
}

/** Assert the fixture's declared market endpoints and executable proof coverage.
 * Optimistic intermediate visibility has its own production contract.
 * Non-active source evidence remains independent of protocol fillability.
 * Stored coverage may predate a rollback without having been reused. A
 * fixture-witnessed new request is checked separately by its freshness owner.
 * A retained cancellation requires its actual committed pre-rollback witness;
 * it earns a separate terminal endpoint, not executable-order proof coverage.
 */
export function assertMarketConvergence({
    snapshot,
    ledger,
    expectedSourceStatuses = {},
    expectedListingFillability = ORDER_STATUS.Fillable,
    retainedCancellationWitnesses = [],
    signedOrders = new Set([ledger.orders.listing.orderHash]),
    proofFloors = {},
    readmittedListing = false,
}) {
    property(SIMULATION_PROPERTY.SellValidation, () => {
        assert.ok(
            [ORDER_STATUS.Fillable, ORDER_STATUS.NoBalance].includes(
                expectedListingFillability,
            ),
            "The listing expectation supports only executable or recoverable ownership-loss fixtures",
        );
        if (expectedListingFillability === ORDER_STATUS.NoBalance)
            assert.equal(
                expectedSourceStatuses[ledger.orders.listing.orderHash] ??
                    ORDER_SOURCE_STATUS.Active,
                ORDER_SOURCE_STATUS.Active,
                "A recoverable listing expectation requires current active source evidence",
            );
    });
    const retainedCancellations = [];
    property(SIMULATION_PROPERTY.RetainedUnattributedCancellation, () => {
        assert.ok(
            Array.isArray(retainedCancellationWitnesses) &&
                retainedCancellationWitnesses.length <= 1 &&
                Array.from(retainedCancellationWitnesses).every(
                    (witness) =>
                        witness &&
                        witness.orderId === ledger.orders.bid.orderHash &&
                        witness.before &&
                        (expectedSourceStatuses[witness.orderId] ??
                            ORDER_SOURCE_STATUS.Active) ===
                            ORDER_SOURCE_STATUS.Active,
                ),
            "Only the fixture bid's actual committed cancellation witness is supported",
        );
        for (const witness of retainedCancellationWitnesses)
            retainedCancellations.push(
                retainedCancellation({ ...witness, snapshot }),
            );
    });
    for (const [name, order] of Object.entries(ledger.orders)) {
        const retained = retainedCancellations.some(
            (entry) => entry.orderId === order.orderHash,
        );
        property(
            name === "bid"
                ? SIMULATION_PROPERTY.BuyValidation
                : SIMULATION_PROPERTY.SellValidation,
            () => {
                const actual = snapshot.orders.find(
                    (row) => row.id === order.orderHash,
                );
                assert.ok(
                    actual,
                    `Current ${name} observation must be admitted`,
                );
                assert.equal(actual.source, ORDERBOOK_VENUE.OpenSea);
                assert.equal(actual.side, order.side);
                assert.equal(
                    actual.price,
                    String(
                        (name === "bid"
                            ? order.components.offer
                            : order.components.consideration)[0].startAmount,
                    ),
                );
                assert.equal(actual.currency, ledger.addresses.weth);
                assert.equal(
                    actual.execution_hash,
                    signedOrders.has(order.orderHash) ? order.orderHash : null,
                );
                assert.equal(actual.block_number, null);
                const expectedSource =
                    expectedSourceStatuses[order.orderHash] ??
                    ORDER_SOURCE_STATUS.Active;
                assert.equal(
                    actual.source_status,
                    expectedSource,
                    `Current ${name} must retain the declared source evidence`,
                );
                // Source cancellation makes an order non-actionable without
                // changing its independent onchain fillability or requiring a
                // new RPC proof for that cancelled source observation.

                assert.equal(
                    actual.fillability_status,
                    retained
                        ? ORDER_STATUS.Cancelled
                        : name === "listing"
                          ? expectedListingFillability
                          : ORDER_STATUS.Fillable,
                    `Current ${name} must match the independently declared protocol state`,
                );
                assert.ok(
                    actual.validated_at > 0,
                    `Current ${name} needs a full validation checkpoint`,
                );
                const proof = snapshot.validationProofs.find(
                    (row) => row.order_id === order.orderHash,
                );
                assert.ok(
                    proof,
                    `Current ${name} must retain validation evidence`,
                );
                assert.equal(
                    proof.pending,
                    0,
                    `Current ${name} demand must be settled`,
                );
                assert.equal(proof.lease_owner, null);
                assert.equal(proof.lease_until, 0);
                assert.equal(proof.failures, 0);
                assert.equal(proof.last_error, null);
                if (expectedSource !== ORDER_SOURCE_STATUS.Active) return;
                const floor = proofFloors[order.orderHash];
                if (floor) {
                    assert.ok(proof.proof_block >= floor.block);
                    assert.ok(proof.proof_at >= floor.time);
                }
                if (name === "listing" && readmittedListing)
                    assert.equal(proof.proof_chain_revision, snapshot.revision);
                // These are deliberately read-only SQLite boundary fields.
                // Missing requirements are unknown evidence, not zero/null
                // defaults. The owning contract combines source identity,
                // chain identity and the retained observation/trigger floors.
                // Compare requirements independently of the production demand
                // predicate, so a regression in that predicate cannot bless its
                // own persisted result. Zero is a real canonical-event time;
                // null alone means that no event-height floor was requested.
                assert.ok(
                    Number.isSafeInteger(proof.required_at) &&
                        proof.required_at >= 0,
                    `Current ${name} requires an explicit source-time floor`,
                );
                assert.ok(
                    proof.minimum_block === null ||
                        (Number.isSafeInteger(proof.minimum_block) &&
                            proof.minimum_block >= 0),
                    `Current ${name} requires an explicit null or valid event-height floor`,
                );
                for (const [field, value] of [
                    ["canonical order revision", actual.state_revision],
                    ["canonical chain revision", snapshot.revision],
                    ["proof revision", proof.proof_revision],
                    ["proof chain revision", proof.proof_chain_revision],
                    ["proof observation time", proof.proof_at],
                    ["proof block", proof.proof_block],
                ])
                    assert.ok(
                        Number.isSafeInteger(value) && value >= 0,
                        `Current ${name} requires an explicit valid ${field}`,
                    );
                assert.equal(
                    proof.proof_revision,
                    actual.state_revision,
                    `Current ${name} proof must cover its canonical order revision`,
                );
                assert.ok(
                    proof.proof_chain_revision <= snapshot.revision,
                    `Current ${name} cannot retain proof from a future chain revision`,
                );
                assert.ok(
                    proof.proof_at >= proof.required_at,
                    `Current ${name} proof must cover its retained source-time requirement`,
                );
                assert.ok(
                    proof.minimum_block === null ||
                        proof.proof_block >= proof.minimum_block,
                    `Current ${name} proof must cover its retained event-height requirement`,
                );
            },
        );
    }
    return { retainedCancellations };
}

export function assertStoredHistory(snapshot, ledger, branch, head) {
    const transfers = canonicalTransferFacts(ledger, branch, head);
    const activity = (row) => [row.block_number, row.token_id];
    const expected = transfers.map(activity);
    const observed = snapshot.activities
        .filter(
            (row) =>
                row.kind === ACTIVITY_KIND.Transfer &&
                row.block_number > ledger.anchorBlock,
        )
        .map(activity);
    assert.deepEqual(
        observed.sort(),
        expected.sort(),
        "Transfer activities must match canonical transfers",
    );
    if (branch === "B")
        assert.ok(
            !snapshot.activities.some((row) => row.kind === ACTIVITY_KIND.Sale),
            "Orphan sale remained in SQLite",
        );
    for (const tx of snapshot.transactions) {
        const block = ledger.blockAt(branch, tx.block_number);
        assert.ok(
            tx.block_number <= head &&
                tx.block_hash === block.hash &&
                block.transactions.includes(tx.tx_hash),
            "Orphan or fabricated transaction",
        );
    }
    for (const item of transfers)
        assert.ok(
            snapshot.transactions.some((tx) => tx.tx_hash === item.tx_hash),
            "Missing transaction",
        );
}
