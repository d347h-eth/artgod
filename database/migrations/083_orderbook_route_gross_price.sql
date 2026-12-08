-- Keep the maker's original price and the venue's effective price on the same settled route.
DROP VIEW orderbook_routes;
CREATE VIEW orderbook_routes AS
SELECT p.rowid AS route_id, o.id, m.chain_id, p.collection_id, m.venue,
    CASE WHEN m.venue='opensea' THEN bound.opensea_slug ELSE m.slug END AS slug,
    m.contract, p.market_id, p.collection_id AS route_collection_id, p.target_token,
    p.target_seller, p.price_norm, p.native_id, p.price, p.restricted,
    MAX(p.confirmed_at, CASE WHEN p.position<=m.cutoff THEN m.confirmed_at ELSE 0 END) AS confirmed_at,
    o.maker, o.taker, o.token_id, o.side, o.source_scope_kind, o.source_encoded_token_ids,
    o.source_schema_json, o.source_criteria_root, o.currency, o.quantity, o.valid_from,
    o.valid_until, o.source_status, o.fillability_status, o.protocol_address,
    o.seaport_data_json, o.created_at, o.updated_at, o.price AS gross_price
FROM orderbook_placements p
CROSS JOIN orderbook_markets m USING(market_id)
CROSS JOIN orders o ON o.id=p.order_id AND o.collection_id=m.collection_id AND o.chain_id=m.chain_id
CROSS JOIN collections bound ON bound.collection_id=m.collection_id AND bound.chain_id=m.chain_id
    AND lower(bound.address)=m.contract AND (m.venue<>'opensea' OR m.slug=COALESCE(bound.opensea_slug,bound.slug))
WHERE p.present=1 AND p.price IS NOT NULL;
