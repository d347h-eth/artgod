import assert from "node:assert/strict";

// This private database contains exactly one scenario. Count work directly,
// including orphaned rows which a parent join would silently discard.
const debt = [
    "metadata_pending",
    "trait_catalog_work",
    "trait_catalog_rebuilds",
    "queue_failure_archives",
    "bootstrap_enumeration_checkpoints",
    "bootstrap_enumeration_candidates",
    "bootstrap_metadata_snapshot_tasks",
    "bootstrap_ownership_snapshot_tasks",
    "bootstrap_image_cache_tasks",
    "bootstrap_collection_extension_artifact_tasks",
];
export function observeObligations(db) {
    const rows = (sql) => db.prepare(sql).all();
    return {
        debt: db
            .prepare(
                `SELECT ${debt.map((table) => `(SELECT count(*) FROM ${table}) AS ${table}`).join(",")}`,
            )
            .get(),
        members: rows(
            "SELECT token_id,collection_id,classification_error,retry_at,revision FROM trait_catalog_members ORDER BY token_id",
        ),
        projections:
            rows(`SELECT p.collection_id,p.token_id,p.revision,p.generation,v.active_generation FROM trait_catalog_projections p
            LEFT JOIN trait_catalog_views v USING(chain_id,collection_id,view_id) ORDER BY p.token_id`),
        generations: rows(
            "SELECT collection_id,generation,cleanup_pending FROM trait_catalog_generations ORDER BY generation",
        ),
        artifacts: rows(
            "SELECT token_id,extension_key FROM token_extension_artifacts ORDER BY token_id",
        ),
        retirements: rows(
            "SELECT order_id,reason,block_number,expires_at FROM market_order_retirements ORDER BY order_id",
        ),
    };
}
export function obligationsDrained(observed) {
    return (
        debt.every((table) => observed.debt[table] === 0) &&
        observed.members.every(
            (m) => m.retry_at === null && m.classification_error === null,
        ) &&
        observed.generations.every((g) => g.cleanup_pending === 0)
    );
}
export function assertObligations(snapshot, multiVenue) {
    const o = snapshot.obligations;
    assert.ok(obligationsDrained(o), JSON.stringify(o));
    // Both tokens are minted. 111K derives a catalog from metadata without
    // creating synthetic token artifacts. No order in this cut passed grace.
    assert.deepEqual(o.artifacts, []);
    assert.deepEqual(o.retirements, []);
    const ids = multiVenue ? ["1", "2"] : [];
    assert.deepEqual(
        o.members.map((m) => m.token_id),
        ids,
    );
    assert.deepEqual(
        o.projections.map((p) => p.token_id),
        ids,
    );
    assert.equal(o.generations.length, Number(multiVenue));
    for (const [index, member] of o.members.entries()) {
        const projection = o.projections[index];
        assert.equal(member.collection_id, snapshot.collectionId);
        assert.equal(projection.collection_id, member.collection_id);
        assert.equal(projection.revision, member.revision);
        assert.equal(projection.generation, projection.active_generation);
        assert.equal(projection.generation, o.generations[0].generation);
        assert.equal(o.generations[0].collection_id, snapshot.collectionId);
    }
}
