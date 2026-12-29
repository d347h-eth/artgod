# ArtGod Operator Guide

First of all, thank you for trying ArtGod. You are part of the first public cohort: before the open-source alpha, the app had not been tested by outside users.

Please keep in mind that this is alpha software. That does not mean nothing should work, but you should expect rough edges, bugs, slow workflows, unsupported collections, and behavior that may change between releases.

The best way to use ArtGod right now is to start small and expand gradually. Bootstrap one collection, learn how its data behaves, and only then try bidding. For your first bid, use a very small amount and treat it as a real live OpenSea offer—not a simulated test order.

Use a dedicated bidding wallet funded only with the WETH and ETH you are prepared to expose to alpha software. Do not use a valuable main wallet.

ArtGod's bidding system is not just a UI for manually placing marketplace offers. It is a competitive bot that runs on your machine, continuously evaluates active jobs and observed offers, and reacts to relevant marketplace events to maintain leading positions within the limits you approve. The bot is free to use, with no subscription or ArtGod-imposed usage limits, and you retain local custody of the wallet keys.

## A Full Step-by-Step Guide

The screenshots illustrate the workflow and may show earlier labels or layout,
including a `v0.1.0-alpha.2` header badge. Use the filenames and version from
the release you downloaded; the verification transcripts below are examples.

1. Verify the downloaded ArtGod release using the instructions in the README.

    Start with the [Release Key section in the README](../../README.md#release-key),
    which contains the current key fingerprints and leads into the canonical
    verification commands. The following examples show successful verification
    runs. Before trusting the included release key, compare its primary and
    active release-signing-subkey fingerprints with separately published copies
    in more than one of these locations:
    - [ArtGod's X account](https://x.com/artgod_eth)
    - [ArtGod's official website](https://artgod.network)
    - [the `d347h-eth` GitHub profile](https://github.com/d347h-eth)
    - [the `artgod.eth` ENS text records](https://app.ens.domains/artgod.eth?tab=records)

    Filenames, versions, signature timestamps, and shell prompts can differ.
    `Good signature` confirms that the files were signed by the imported key;
    trust the key only after both displayed fingerprints exactly match the
    independently published ArtGod fingerprints. GPG's `[unknown]` trust label
    and uncertified-key warning are expected when the release key has not been
    personally certified in the local GPG trust database.

    Linux:

    ```text
    $ ls -1
    ArtGod_0.1.1-alpha.3_amd64.AppImage
    ArtGod_0.1.1-alpha.3_amd64.AppImage.asc
    ArtGod_0.1.1-alpha.3_amd64.deb
    ArtGod_0.1.1-alpha.3_amd64.deb.asc
    artgod-release-public.asc
    SHA256SUMS.txt
    SHA256SUMS.txt.asc
    $ gpg --show-keys --with-fingerprint --with-subkey-fingerprint artgod-release-public.asc
    pub   ed25519 2026-07-08 [C] [expires: 2028-07-07]
          2528 300C 396A FEDF 0626  1962 6E5E 8A9B C0EC D353
    uid                      ArtGod Release Primary (artgod.eth)
    sub   ed25519 2026-07-09 [S] [expires: 2027-07-09]
          6ED7 A348 14FF F8BB AB94  784A A4EE 961C BD9F 14AD

    $ gpg --import artgod-release-public.asc
    gpg: key 6E5E8A9BC0ECD353: public key "ArtGod Release Primary (artgod.eth)" imported
    gpg: Total number processed: 1
    gpg:               imported: 1
    $ gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
    gpg: Signature made Tue 14 Jul 2026 04:14:43 CEST
    gpg:                using EDDSA key 6ED7A34814FFF8BBAB94784AA4EE961CBD9F14AD
    gpg: Good signature from "ArtGod Release Primary (artgod.eth)" [unknown]
    gpg: WARNING: This key is not certified with a trusted signature!
    gpg:          There is no indication that the signature belongs to the owner.
    Primary key fingerprint: 2528 300C 396A FEDF 0626  1962 6E5E 8A9B C0EC D353
         Subkey fingerprint: 6ED7 A348 14FF F8BB AB94  784A A4EE 961C BD9F 14AD
    $ sha256sum --ignore-missing --check SHA256SUMS.txt
    ./ArtGod_0.1.1-alpha.3_amd64.AppImage: OK
    ./ArtGod_0.1.1-alpha.3_amd64.AppImage.asc: OK
    ./ArtGod_0.1.1-alpha.3_amd64.deb: OK
    ./ArtGod_0.1.1-alpha.3_amd64.deb.asc: OK
    ./artgod-release-public.asc: OK
    $ gpg --verify "ArtGod_0.1.1-alpha.3_amd64.AppImage.asc" "ArtGod_0.1.1-alpha.3_amd64.AppImage"
    gpg: Signature made Tue 14 Jul 2026 04:08:56 CEST
    gpg:                using EDDSA key 6ED7A34814FFF8BBAB94784AA4EE961CBD9F14AD
    gpg: Good signature from "ArtGod Release Primary (artgod.eth)" [unknown]
    gpg: WARNING: This key is not certified with a trusted signature!
    gpg:          There is no indication that the signature belongs to the owner.
    Primary key fingerprint: 2528 300C 396A FEDF 0626  1962 6E5E 8A9B C0EC D353
         Subkey fingerprint: 6ED7 A348 14FF F8BB AB94  784A A4EE 961C BD9F 14AD
    $ gpg --verify "ArtGod_0.1.1-alpha.3_amd64.deb.asc" "ArtGod_0.1.1-alpha.3_amd64.deb"
    gpg: Signature made Tue 14 Jul 2026 04:08:58 CEST
    gpg:                using EDDSA key 6ED7A34814FFF8BBAB94784AA4EE961CBD9F14AD
    gpg: Good signature from "ArtGod Release Primary (artgod.eth)" [unknown]
    gpg: WARNING: This key is not certified with a trusted signature!
    gpg:          There is no indication that the signature belongs to the owner.
    Primary key fingerprint: 2528 300C 396A FEDF 0626  1962 6E5E 8A9B C0EC D353
         Subkey fingerprint: 6ED7 A348 14FF F8BB AB94  784A A4EE 961C BD9F 14AD
    ```

    macOS:

    ```text
    % ls -1
    ArtGod_0.1.1-alpha.3_universal.dmg
    artgod-release-public.asc
    SHA256SUMS.txt
    SHA256SUMS.txt.asc
    % gpg --show-keys --with-fingerprint --with-subkey-fingerprint artgod-release-public.asc
    pub   ed25519 2026-07-08 [C] [expires: 2028-07-07]
          2528 300C 396A FEDF 0626  1962 6E5E 8A9B C0EC D353
    uid                      ArtGod Release Primary (artgod.eth)
    sub   ed25519 2026-07-09 [S] [expires: 2027-07-09]
          6ED7 A348 14FF F8BB AB94  784A A4EE 961C BD9F 14AD

    % gpg --import artgod-release-public.asc
    gpg: key 6E5E8A9BC0ECD353: public key "ArtGod Release Primary (artgod.eth)" imported
    gpg: Total number processed: 1
    gpg:               imported: 1
    % gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
    gpg: Signature made Tue Jul 14 04:14:43 2026 CEST
    gpg:                using EDDSA key 6ED7A34814FFF8BBAB94784AA4EE961CBD9F14AD
    gpg: Good signature from "ArtGod Release Primary (artgod.eth)" [unknown]
    gpg: WARNING: This key is not certified with a trusted signature!
    gpg:          There is no indication that the signature belongs to the owner.
    Primary key fingerprint: 2528 300C 396A FEDF 0626  1962 6E5E 8A9B C0EC D353
         Subkey fingerprint: 6ED7 A348 14FF F8BB AB94  784A A4EE 961C BD9F 14AD
    % shasum -a 256 --ignore-missing --check SHA256SUMS.txt
    ./ArtGod_0.1.1-alpha.3_universal.dmg: OK
    ./artgod-release-public.asc: OK
    ```

2. Open Admin Config and source and benchmark the RPC endpoints you want to use.

    Before RPC sourcing and benchmarking:

    ![Admin Config before RPC endpoint sourcing and benchmarking](../assets/operator-guide/artgod-guide-01-admin-rpc-config-benchmark.png)

    After RPC sourcing and benchmarking:

    ![Admin Config with successfully benchmarked RPC endpoints](../assets/operator-guide/artgod-guide-02-admin-rpc-config-benchmarked.png)

3. Add your OpenSea credentials, review the trading and bidding settings, and set **WETH allowance cap** to a non-zero value so bidding jobs can execute. Start with a small cap while trying the app, then save the configuration.

    ![Admin Config with OpenSea credentials and bidding settings](../assets/operator-guide/artgod-guide-03-admin-config-opensea.png)

4. Open **Browser** in Admin. Choose the browser profile or login Keychain
   you use and select **Install**. This lets the browser recognize your local
   ArtGod certificate. If the profile is missing, open the browser once, close
   it and refresh. After a clean reinstall, use **Replace trust** if an
   older ArtGod installation is still trusted. Check the selected profile
   and confirm the change. Start the infrastructure. **Enter the Userland** opens
   your default browser. For another browser or profile, open the workspace
   address shown in Admin there.

   Choose **Create connection code** and keep the tab open. Paste its code
   into **Browser** in Admin. Check that the codes match, review permissions
   and select **Connect browser**. Return to the original tab and choose
   **Open workspace**. If you see a certificate
   warning, stop and check the [browser trust setup](../desktop/07-local-runtime-trust.md#linux-and-macos-browser-qa).

    ![Admin showing healthy infrastructure and the Enter the Userland action](../assets/operator-guide/artgod-guide-04-admin-started-infra.png)

5. Bootstrap one collection. Confirm that its contract source is publicly verified, stage the sample and collection scope, then use **probe** and review the result before queueing. Follow [Adding a Collection](#adding-a-collection) for shared or partially minted contracts.

    ![First part of the collection bootstrap form](../assets/operator-guide/artgod-guide-05-bootstrap-milady-part1.png)

    ![Second part of the collection bootstrap form](../assets/operator-guide/artgod-guide-06-bootstrap-milady-part2.png)

6. While the collection bootstrap runs, import a dedicated bidding wallet in Admin.

    ![Dedicated bidding wallet imported in Admin](../assets/operator-guide/artgod-guide-07-admin-add-wallet.png)

7. Open Admin Bots, select the dedicated wallet, and use **Apply wallet** to assign it to the bot.

    ![Assigning the dedicated wallet to the bidding bot](../assets/operator-guide/artgod-guide-08-admin-bot-assign-wallet.png)

8. Before bidding, wait until the collection is `live` and its initial OpenSea snapshot is complete. Its image cache can continue after these are ready.

    ![Collection live with its initial OpenSea snapshot complete](../assets/operator-guide/artgod-guide-09-bootstrap-completed.png)

9. ArtGod includes keyboard shortcuts. Open the cheatsheet with the `?` button in the top-right corner or press `F1`.

    ![ArtGod keyboard shortcuts cheatsheet](../assets/operator-guide/artgod-guide-10-keybinds.png)

10. In Userland, select one NFT as the target for your first bid.

    ![One NFT selected as a bidding target](../assets/operator-guide/artgod-guide-11-select-for-bid.png)

11. Create the first bidding job with a small amount to see how bidding execution works. Keep its **Ceiling ETH** at or below the **WETH allowance cap** saved in Admin Config.

    ![Creating a small bidding job for one NFT](../assets/operator-guide/artgod-guide-12-create-bid.png)

12. Return to **Bots** in Admin, confirm the assigned wallet and check the bidding settings. Start the bot, review the wallet limits in the native prompt and enter the passphrase. All enabled jobs can run, including jobs you add or edit later.

13. Confirm that the offer appears as expected. While the bot is still active, pause or archive the job and confirm that the offer is cancelled.

Stopping the bot is not the same as cancelling its offers. Existing signed OpenSea orders and the onchain WETH allowance can remain after the bot stops. Always verify cancellation separately.

## Why Collections Behave Differently

Every NFT collection is different.

ArtGod supports whole-contract ERC721Enumerable scans and user-defined token
ranges or lists. Shared contracts and partially minted collections usually need
explicit scope; Enumerable support alone does not identify one project on a
shared contract. Unusual ownership or proxy behavior can still prevent setup.

Metadata can be stored inline, onchain, behind an IPFS gateway, or on an ordinary HTTP server. Any external source can be slow, rate-limited, malformed, temporarily unavailable, or gone for good. ArtGod uses bounded retries, but it cannot recover data that no longer exists.

A collection becoming `live` means its local ownership state and realtime onchain sync are ready. It does not necessarily mean that its OpenSea snapshot, image cache, or collection-specific artifacts have finished.

Bidding behavior also varies by collection. Some collections receive far more offers and marketplace events than others, and their complete offer books may be many times larger. ArtGod coalesces repeated events and applies backpressure so a busy collection cannot completely monopolize the bot, but large order books still take longer to snapshot, verify, and process.

Start with one collection bootstrap at a time. Multiple runs share the same RPC pool and bounded worker lanes, so starting more work usually increases total completion time instead of making everything finish in parallel.

## Adding a Collection

Confirm that you have verified the contract address to unlock the form. Its five
numbered sections show required and optional setup separately. Unchecking the
confirmation locks every control again while keeping the entered definition.
Typing or clearing a field sends no probe. Required setup can be completed
manually even when optional network checks fail.

1. **Contract:** enter the verified address. You may enter a
   **Sample token ID** for checks or leave it blank for **probe contract** to find one.
   Probing is optional; progress appears inside the button and errors stay nearby.
   The sample is one existing NFT, not necessarily the first token in the scope.
   If the metadata host fails, enter a trusted **Metadata URL override** and
   press **inspect token**. Enter a base URL such as `https://arweave.net`
   to keep the original path and query. A base such as `https://example.org/static/`
   adds `/static/` before the original path. For IPFS metadata and media, this
   base takes precedence over the Admin gateway. ArtGod appends each CID and
   path directly. Include `/ipfs/` in the base if needed. A template such as
   `https://example.org/{tokenId}.json` builds a URL from each decimal ID.
   Check the result before queueing. The override stays fixed for this
   collection, including retries and later refreshes. A base URL override also
   moves image and animation URLs from the original metadata origin. Other
   hosts keep serving their own media. Templates only set the metadata URL.
2. **Token scope:** choose a range or token ID list. For a range, set **First
   token ID** and **Token count**; the last ID is `first + count - 1`. First token
   ID starts empty; enter it or apply a suggestion. Choose **Entire contract
   (ERC721Enumerable)** only when you want every token on that contract, including
   all projects if the contract is shared. Unconfirmed support produces a warning.
   A detected contract supply can be applied to Token count explicitly; check
   that it describes your intended range before accepting it.
3. **Collection details:** set the local **Collection slug** and required **Image
   source field**. Animation is optional. Each available **apply "value"** button
   previews and accepts only that field's suggestion. You can also enter known
   fields manually. Changing media fields reuses the inspected metadata. Press
   **inspect token** to retry metadata checks for the sample.
4. **Image cache (optional):** choose whether to cache images locally and their
   maximum dimension. **estimate** checks one image and projects storage for the
   selected scope. An unavailable or failed estimate does not prevent queueing.
5. **OpenSea (optional):** resolve a slug using a sample inside the selected scope,
   or set it up later. A successful explicit sample probe also starts this lookup
   when scope is defined and OpenSea is enabled. If you apply an address-only
   sample afterward, press **resolve** yourself. A staged slug must match the
   sample's OpenSea collection.
   The resolve button shows progress, then changes to a cyan resolved badge.

On desktop, the tokenURI response appears to the right of the form after probing.
It shows formatted metadata as inert text; click a masked large key or value to
expand it. Changing the probe inputs clears that response until you probe again.

Once the required sections are complete, press **queue bootstrap**. The entered
scope and media fields are used even if metadata is rate-limited, missing, or
could not be checked. Worker chain checks still apply, and unavailable metadata
or images may remain missing. Optional checks do not promise a successful run.

If the metadata source is unavailable, choose **skip remaining metadata** on
the run's active or paused metadata step to continue to ownership. This keeps
successful downloads and stops automatic retries for the skipped IDs. You can
retry skipped and failed metadata together from the same page.

Once bootstrap verifies ownership, tokens with missing metadata appear by ID.
You can select them for item bids even without names or images. Trait filters
and trait-based offer matching need the missing traits. Retries use the same source.

For a partially minted collection, use the intended published range rather
than shortening it to the current minted count. For example, first ID `1`
and supply `999` describe `1..999`, even if the existing preview token is
`2`. Missing IDs inside the range are skipped only when the contract clearly
reports that they do not exist at the bootstrap anchor. Unknown RPC/contract
errors remain failures, and at least one token must exist at that anchor.
Future mint events within the retained scope can then be indexed.

Do not treat a resolved OpenSea badge as proof of the full token range: it
only confirms the sample-to-slug association. OpenSea is optional for onchain
setup. If it is unavailable or the slug is unresolved, you can still queue a
valid onchain bootstrap; the unresolved slug is omitted and bidding waits.

Once that collection is `live`, use **start opensea sync** on its collection
row, enter the slug, press **resolve**, and start the sync. This uses one
locally owned token, not the configured range endpoints. If setup status is
unavailable during app startup, close the modal and retry after startup
finishes; follow the configuration message if integration is disabled.
An ownership-sync message instead means no locally owned representative is
available yet. Bidding requires the initial OpenSea snapshot to finish.

See the [bootstrap reference](../indexer/14-collection-bootstrap.md#manual-first-probe-form)
for data sources and limitations.

## OpenSea API Key

ArtGod currently uses OpenSea for collection lookup, offchain listings and offers, marketplace event streams, and bidding.

Get an API key from [OpenSea Developer settings](https://opensea.io/settings/developer).

ArtGod has four OpenSea credential fields:

- `OPENSEA_API_KEY` for collection lookup and the main indexer's OpenSea snapshots, streams, and reconciliation
- `OPENSEA_STREAM_SECRET_KEY` for bidding-bot stream events
- `OPENSEA_BIDDING_SECRET_KEY` for the bot's OpenSea reads, offer placement, and cancellation
- `OPENSEA_SNAPSHOT_SECRET_KEY` for the bot's collection-offer snapshots

You can enter the same value in all four fields. All four fields must be filled before bidding can start, even if they contain the same key.
The entire composition can work with the same key or with keys from the same OpenSea account. But if your demand grows, you will eventually pass a threshold where a single key won't be enough.

Never include API keys in screenshots, logs, or feedback reports.

## Bidding Bot Operation

Once active, the bot continuously evaluates enabled jobs and observed offers. It works to keep each offer competitive within the approved price limits, while relevant OpenSea events trigger targeted reevaluation between full scans.

The bot performs several kinds of work:

- full scans over enabled bidding jobs
- immediate handling of committed Userland commands
- targeted refreshes triggered by relevant OpenSea events
- collection-offer snapshot polling and active-order verification

After a full job scan finishes, the bot waits 60 seconds by default before starting the next one (`BIDDING_SCAN_SLEEP_MS`). This is the delay between full passes, not a guaranteed reaction time for every job.

Relevant OpenSea events can wake the bot between full scans. ArtGod coalesces repeated event signals so a busy collection cannot monopolize processing. Userland commands receive priority over background OpenSea work, although operations for the same job still happen one at a time.

To start the bidding bot, ArtGod needs:

- healthy core infrastructure
- OpenSea integration and bidding enabled
- all required OpenSea credential fields filled
- an assigned bidding wallet

You can start the bot with no enabled jobs to process pending cancellations.
To enable a bid, the collection must be `live`, have an OpenSea slug and
have completed its initial OpenSea snapshot at least once.

### Wallet limits

Every bot start requires a fresh wallet review and unlock. Check the chain,
WETH allowance for the OpenSea conduit, transaction fee limits, pending
transaction behavior and whether to trust OpenSea SignedZone for trait and
sub-collection offers.
To change those limits, save your settings and restart the bot. A live start
can reduce or revoke the onchain allowance even if you have no enabled jobs.

Manage jobs and prices in Userland. Each job has a ceiling per NFT. There is
no combined budget across open offers. Editing a job cannot recall an offer
the wallet has already signed for OpenSea.

If you pause or archive while the bot is stopped, start it again to process
pending cancellations. Check that the offers are cancelled. Stopping the bot
leaves existing orders and the onchain allowance in place.

### Trait and sub-collection bidding

Live offers for traits or a sub-collection on a shared contract are disabled
by default. An offer for a specific token ID does not require this setting.

Enable `trust OpenSea SignedZone for trait and sub-collection offers` only if
you trust OpenSea to enforce the traits and the collection's token range or
ID list. The wallet signature alone may cover the whole contract. Save the
setting, restart infra and review that decision again when starting the bot.

### WETH Allowance Cap

`WETH allowance cap` limits how much WETH the OpenSea conduit may spend under an approval. It does not cap the sum of your open offers.

The default cap is `0`.

- With a zero cap, ArtGod revokes an existing approval at startup.
- With a nonzero cap, ArtGod reduces a higher allowance at startup.
- If the allowance is lower, ArtGod waits until a job needs to place a live offer before raising it to the cap. A job enabled after startup can trigger this transaction.

The wallet needs enough ETH to pay for any approval or revocation transaction. Keep the configured allowance and the wallet's WETH balance as small as is practical for what you are testing.

### Startup and Response Time

The bot starts in a `bootstrapping` phase. It checks the WETH allowance, refreshes collection snapshots and current prices for token jobs, and starts processing pending commands.

Startup time depends on the number and size of collection order books, the number of token jobs, OpenSea and RPC latency, rate limits, and retries. A large setup can take several minutes, but raw job count alone is not a useful estimate.

Once the bot is active, Userland changes should normally be picked up without waiting for the next full scan. ArtGod sends an immediate wake-up signal and also checks for missed commands. Earlier commands, work on the same job, rate limits, and network delays can still add latency.

## Choosing RPC Settings

On the first infrastructure launch with no RPC endpoints configured, ArtGod automatically benchmarks its internally embedded list of public Ethereum RPC endpoints and saves the endpoints that pass. This lets you get started without sourcing endpoints manually.

For a more gradual or refined setup, open the Config tab before that first launch. The `RPC endpoints sourcing` controls let you benchmark the embedded list or fetch a fresh list from Chainlist and benchmark it. The `auto RPC tracking policy` setting controls which tracking levels the automated sourcing may include.

ArtGod checks every configured RPC endpoint before starting. At least one must pass, but there is no magic endpoint count.

The benchmark assigns initial weights based on response time. During operation, ArtGod reduces an endpoint's effective weight after relevant failures and gradually restores it after successful requests.

A passing benchmark only confirms that the endpoint answered the basic recent block calls ArtGod tested. It does not prove that the endpoint is truthful, archival, independent, or suitable for sustained load. ArtGod treats every configured RPC endpoint as a trusted source of chain state.

### Public RPC Endpoints

- Prefer several successful endpoints from independent operators over a long list of URLs backed by the same provider.
- Start with the default RPC rate-limit values: 5 requests per second and a burst of 5.
- Do not raise those limits because an endpoint passed one benchmark. Public provider limits can change, and aggressive settings may cause throttling or temporary bans.
- Start one collection bootstrap at a time.
- `auto RPC tracking policy` only filters endpoints automatically selected from Chainlist. It does not anonymize your traffic, verify the provider's claims, or inspect endpoints you entered manually.

### Hosted Endpoints With an API Key or Free Tier

- Follow the provider's documented quota and start below it.
- Additional URLs only provide additional capacity when the provider actually gives them independent quotas.
- `RPC rate limit requests per second` controls sustained traffic.
- `RPC rate limit burst` controls how many requests may pass immediately before the limiter has to wait for refill.
- Keep `backfill worker count` at `1` for normal bootstrap use. Raising it does not speed up bootstrap's ordered catch-up phase.

### A Self-Hosted RPC Node

Even a personal node is not truly unlimited. CPU, memory, disk speed, database state, and RPC implementation all matter.

Leave throttling enabled until you have measured the node under ArtGod's real workload. Setting `RPC rate limit requests per second` to `0` disables ArtGod's RPC limiter. While it is disabled, the burst setting has no effect.

Only increase worker concurrency after checking ArtGod's logs and observability data.

## Metadata and Media Expectations

ArtGod currently supports HTTP(S), inline `data:` metadata, and `ipfs://` through the configured IPFS gateway. Raw `ar://` URIs are not supported yet, although `https://arweave.net/...` URLs work as ordinary HTTP.

Local image caching runs separately and may continue after the collection is already live. Individual image tasks can fail without invalidating the collection's canonical metadata or ownership state.

During current alpha testing, some public gateway URLs have been slow or rate-limited, and some collections have had much heavier media than metadata. Treat these as dated observations, not permanent rankings of storage platforms. Provider behavior can change at any time.

## Sending Feedback

Please write down anything unexpected, confusing, slow, or unsatisfying. You can [open an issue on GitHub](https://github.com/d347h-eth/artgod/issues) or [send ArtGod a direct message on X](https://x.com/artgod_eth). Feedback from the first public users is crucial and very much appreciated.

A useful report includes:

- ArtGod version and operating system
- collection name and contract address
- what you were trying to do
- what you expected to happen
- what actually happened
- approximate time of the problem
- visible collection or bot state
- relevant screenshots and logs

Never send a wallet private key, seed phrase, wallet passphrase, OpenSea API key, or another secret. Check screenshots and copied configuration before sharing them.

You may contact ArtGod by direct message, but ArtGod will never initiate a support DM or ask for private keys, seed phrases, wallet passphrases, API keys, payments, or remote access. Treat anyone who does as an impersonator.
