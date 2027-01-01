# Changelog

Notable changes for ArtGod users, following
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/).
Earlier releases are available in
[GitHub Releases](https://github.com/d347h-eth/artgod/releases).

## Unreleased

## 0.2.0-alpha - 2027-01-01

### Release summary

- Stronger protection against unauthorized access across the desktop app.
- Your local workspace now uses HTTPS and requires browser approval in
  **Admin → Browser**.

### Security

- ArtGod's local services verify each other's identities and encrypt the data
  they exchange.
- Each service has tighter limits on the commands it can send and the
  credentials it receives.

### Changed

- Manage bidding jobs in Userland without approving each collection in Admin.

## 0.1.4-alpha - 2026-12-29

### Release summary

- ArtGod continuously tracks 111K egg hatches. Detection can take 3–4 hours.

## 0.1.3-alpha - 2026-12-17

### Release summary

- The bidding bot complies with the latest OpenSea bidding rules (as of Dec 12, 2026).
- Native 111K support lets you browse by token type or artwork block, filter by
  each block's traits, and see listings and offers from VVV and OpenSea together.
- ArtGod now compares multiple orderbooks for a collection and shows which
  marketplace has the lowest ask for each NFT.
- Easier collection setup with metadata previews and Art Blocks token ranges.
- Extra target presets for trait-scoped bidding.
- Explore collection sale prices with interactive charts and trait filters.
- Collections automatically recover missing history and refresh all collection data
  after app shutdown and relaunch.
- More reliable market data, bidding, and desktop startup.
- Fixed the eMudhra certificate trust issue and other security vulnerabilities
  reported in October 2026.
- Host multiple collections with one public web deployment.

### Upgrade notes

**Desktop users do not need to run cleanup manually.** The app handles cleanup
automatically when it starts.

- **Existing listing history, bid/cancellation activity history and sales history
  are permanently deleted.**
  Daily listing history starts afresh. Resync sales history through normal
  backfill. Transfers, artwork, metadata, ownership, settings, wallets, and bidding
  state are kept.
- Large databases may take longer to start. Use Stop to interrupt cleanup or
  `retry start` to resume it after a failure.
- **Custom or standalone hosted installations need manual cleanup.** Follow the
  [hosted upgrade steps](https://github.com/d347h-eth/artgod/blob/main/docs/deploy/01-web-hosted-read-only.md#sqlite-storage-upgrade).

### Added

- The built-in 111K extension indexes existing NFTs and tracks new mints.
  Browse VVV and OpenSea listings and offers across all artwork blocks, or
  choose a block to filter artworks and bid on supported traits. Token pages
  organize raw traits by character and scene in Plane of Existence and pair
  painting titles with their artists in Backrooms 2.
- Multi-orderbook support lets you compare listings and offers across a
  collection's marketplaces. Each NFT's lowest ask includes required fees and
  links to the marketplace offering that price.
- Explore collection sale prices on an interactive chart with trait filters,
  token previews, bundle averages, and NFT quantity and ETH volume.
- Preview token metadata and estimate image storage before adding a collection.
- Suggested token ranges for recognized Art Blocks projects.
- Extra targets presets let trait-scoped bidding jobs consider competing offers
  for additional traits.
- The public web build can serve multiple read-only collection sites, each on
  its own hostname.

### Changed

- Listing history keeps one daily entry per NFT and seller, including its last
  recorded price after cancellation or sale.

### Fixed

- Collections automatically fill missing history and keep all collection data up
  to date after app shutdown and relaunch.
- Collection sale history captures older OpenSea sales, more Seaport sales, and
  sales made through marketplace routers, with the correct NFT buyer.
- Listings and bids update more reliably after sales, cancellations, and restarts.
- Collection setup shows progress more often while finding NFTs.
- Bidding authorization opens in a shorter, resizable window with visible Next
