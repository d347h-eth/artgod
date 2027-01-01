# ArtGod Operator Guide

First of all, thank you for trying ArtGod. You are part of the first public cohort: before the open-source alpha, the app had not been tested by outside users.

Please keep in mind that this is alpha software. That does not mean nothing should work, but you should expect rough edges, bugs, slow workflows, unsupported collections, and behavior that may change between releases.

The best way to use ArtGod right now is to start small and expand gradually. Bootstrap one collection, learn how its data behaves, and only then try bidding. For your first bid, use a very small amount and treat it as a real live OpenSea offer—not a simulated test order.

Use a dedicated bidding wallet funded only with the WETH and ETH you are prepared to expose to alpha software. Do not use a valuable main wallet.

ArtGod's bidding system is not just a UI for manually placing marketplace offers. It is a competitive bot that runs on your machine, continuously evaluates active jobs and observed offers, and reacts to relevant marketplace events to maintain leading positions within the limits you approve. The bot is free to use, with no subscription or ArtGod-imposed usage limits, and you retain local custody of the wallet keys.

## A Full Step-by-Step Guide

This walkthrough takes you from a fresh desktop installation to your first
OpenSea offer. You'll add the full **Milady Maker** collection, start the
bidding bot and create a job for one NFT, **Milady #1**.

**Admin** is the desktop window where you manage browser access, settings and
wallets. **Userland** is the workspace in your browser where you explore
collections and manage bids.

**Bids are live by default.** The screenshots use example settings and simulated
orders. Choose your own limits and keep enough ETH for network fees.

### 1. Download and verify ArtGod

Download the package for your system from [ArtGod's GitHub Releases](https://github.com/d347h-eth/artgod/releases).
Save it alongside `artgod-release-public.asc`, `SHA256SUMS.txt` and
`SHA256SUMS.txt.asc` from the same release. For Linux, also download the
matching `.asc` file for your AppImage or `.deb`.

Use the filenames and version you downloaded. The transcripts below show
an earlier release. The Linux example covers both packages, so run the
bundle verification command for the one you chose.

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

#### Linux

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

#### macOS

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

**Stop if either fingerprint differs, a signature fails, or your package
doesn't appear with `OK` in the checksum output.** Resolve the discrepancy
before installing or opening ArtGod.

### 2. Install ArtGod and set up browser trust

After verification, launch ArtGod using the package you downloaded.

- **AppImage** — Make the file executable in its properties, then double-click it.
- **Debian package** — Install the `.deb` and open ArtGod.
- **macOS** — Open the DMG and app normally so Gatekeeper can check them.

Open the browser profile you plan to use at least once and close the browser.

In **Admin → Browser**, find that profile and choose **Install**. On macOS,
choose the login Keychain and confirm the system prompt. This lets your
browser recognize the HTTPS address of your local installation.

![Browser trust for a Firefox profile with the Install button](../assets/operator-guide/install-trust.png)

If your profile is missing, choose **Refresh**. After a clean reinstall,
**Replace trust** lets you review and replace a previous ArtGod certificate.

### 3. Configure Ethereum and OpenSea

Open **Config** in Admin and stay in **Basic**. Under **Chain and RPC**,
choose **Benchmark embedded list** or [use your own endpoints](#choosing-rpc-settings).

![Admin Config before sourcing and benchmarking RPC endpoints](../assets/operator-guide/rpc-before-benchmark.png)

Wait for at least one endpoint to pass. ArtGod uses these endpoints to read
Ethereum data.

![RPC endpoints after a successful benchmark of the embedded list](../assets/operator-guide/rpc-config.png)

Scroll to **OpenSea**. Leave the integration mode on **auto** and fill in the
API key plus the three **Trading OpenSea** keys. You can use the same
[OpenSea API key](#opensea-api-key) in all four fields.

Under **Bidding**, start with a small, nonzero
[WETH allowance cap](#weth-allowance-cap). The screenshots use `0.79` WETH
to match the example bid ceiling. Choose your own limit. Leave SignedZone
trust off for this single NFT.

![Four OpenSea keys filled in and the example WETH allowance cap set to 0.79](../assets/operator-guide/opensea-config.png)

Review the fee limits. Cancelling a recent offer can cost ETH. To wait for
free cancellation instead, set **Maximum network fee for one onchain cancel
transaction** to `0`. Choose **Save**.

### 4. Connect your browser

Choose **Start infra**. When **Enter the Userland** becomes available, click
it to open your default browser. For another browser or profile, use
**Browser → Copy address** and paste the address into that profile.

![Admin launch controls with Enter the Userland available](../assets/operator-guide/start-infra.png)

If the browser shows a certificate warning, stop and check the profile you
selected in **Admin → Browser**. See the [browser trust setup](../desktop/07-local-runtime-trust.md#linux-and-macos-browser-qa).
Once the ArtGod page opens, choose
**Create connection code**, then **Copy code**. Leave this tab open.

![The ArtGod tab showing a sample connection code and Copy code](../assets/operator-guide/connection-code.png)

In **Admin → Browser**, paste the code from your own tab and check that it
matches. For this walkthrough, keep **View collections**, **Manage collections**,
**View bidding** and **Manage bidding** selected. Choose **Connect browser**.
If the code expires, create a new one in the same tab and repeat this step.

![Admin ready to approve the same connection code](../assets/operator-guide/connect-browser.png)

Return to the original tab and choose **Open workspace**. After restarting
infrastructure, connect again with a fresh code. Browser trust stays installed.

To disconnect a browser, open **Admin → Browser** and choose
**Revoke connection** under **Connected browsers**.

### 5. Add Milady Maker

In Userland, open **Bootstrapping** on Ethereum. If you've already added the
full Milady Maker collection, skip to [wallet setup](#6-assign-a-wallet-and-start-the-bot).

1. Verify the Milady Maker contract address independently and confirm that
   its source code is publicly verified. Check the confirmation box.
   Paste `0x5af0d9827e0c53e4799bb226655a1de152a425a5`
   into **Contract address or NFT URL** and choose **Probe contract**.
2. Under **Token scope**, click **Apply "entire contract"**. Check that
   **Entire contract** is selected and the form shows **10,000 tokens in total**.
3. Under **Collection details**, apply `milady` as the collection slug and
   `image` as the image source field. Leave the animation field blank.
   Check the preview of Milady #0 and keep the default image cache settings.
4. Under **OpenSea**, choose **Resolve #0** if needed. Check that the slug
   `milady` shows **Resolved**, then choose **Queue bootstrap**.

![Milady Maker bootstrap form with Entire contract selected, 10,000 tokens in total and the OpenSea slug resolved](../assets/operator-guide/bootstrap.png)

For shared or partially minted contracts, see [Adding a Collection](#adding-a-collection).

### 6. Assign a wallet and start the bot

You can do this while ArtGod loads the collection. **You can start the bot
with no bidding jobs.** On an existing installation, review enabled jobs first.
Starting the bot also resumes pending cancellations.

In **Admin → Wallets**, choose **Import wallet**. In the native prompt,
enter a label, the dedicated wallet's private key and a new passphrase.
Confirm the passphrase. Check the wallet address in Admin. **Locked** is
the expected status after import.

![A locked wallet labeled Bidding before assignment](../assets/operator-guide/wallet.png)

In **Bots**, select that wallet and choose **Apply wallet**. Check the
address, WETH allowance cap and fee limits.

When you start the bot in live mode, it checks how much WETH you've
authorized OpenSea to spend. If that amount exceeds your cap, the bot sends
a transaction to lower the limit. **Your wallet pays the gas fee for that
transaction in ETH**, even if you have no enabled jobs.

Choose **Start**. Review the wallet limits in the native prompt and unlock
with your passphrase.

![Bidding wallet assigned and Start available without any bidding jobs](../assets/operator-guide/start-bot.png)

In **Bots**, wait for **Preparing bidding** to change to **Running**. The bot
picks up new and edited jobs directly from Userland.

### 7. Place your first bid

Refresh **Collections** until `milady` shows **live** and a time in the
**OpenSea snapshot** column. Image caching can continue in the background.

Open **milady → Tokens**. To see the keyboard shortcuts, click **?** in the
top-right corner or press **F1**. Press **Esc** to close the cheatsheet.

![ArtGod keyboard shortcuts for navigation, token selection and bidding](../assets/operator-guide/keyboard-shortcuts.png)

Hold **Ctrl** and click the artwork on Milady #1,
or middle-click it. The selected card gets an orange outline and the
**Bidding** panel opens. Check that the target is **#1**.

![Milady 1 selected between Milady 0 and Milady 2](../assets/operator-guide/select-token.png)

Choose **Manual** pricing. **Floor ETH** is your preferred minimum bid.
If the wallet holds less WETH than that, the bot can bid below the floor.
**Ceiling ETH** is your maximum. Keep it within your WETH allowance cap.
**Delta ETH** is your preferred increment. This example uses `0.001` ETH,
the smallest step for this bid range. If OpenSea requires a larger increase
to beat another offer on this NFT, the bot adjusts automatically within your ceiling.

![Manual bid for Milady 1 with a floor of 0.75, a ceiling of 0.79 and a delta of 0.001](../assets/operator-guide/create-bid.png)

**Check the target and price limits before confirming.** Click **Create**
once, then again to confirm. The running bot can now place and update a real
offer in WETH. Raising the WETH allowance can also incur a network fee.

When **Create** changes to **Modify**, the job is saved. **Queued** means
the bot still has to process it.

![Saved job for Milady 1 with the Queued status and Pause button](../assets/operator-guide/pause-bid.png)

In **Offers**, select **My bids** and **Token**. Check Milady #1 on OpenSea
for an offer from your wallet at the expected WETH amount. A saved job alone
doesn't confirm a live offer. If competition exceeds your ceiling, the bot
may be unable to place a competitive bid.

To stop bidding, return to **Tokens** and open the **Bidding** panel for #1.
Choose **Pause** or **Archive** and click again to confirm. Leave the bot
running until you've verified cancellation on OpenSea. **Stopping the bot
leaves existing offers live** and can leave the onchain WETH allowance in place.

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
2. **Token scope** determines which NFTs ArtGod indexes. Choose **Entire
   contract** for a collection like Milady Maker that covers the whole
   contract. On a shared contract, this includes every project. ArtGod warns
   you if it cannot confirm ERC721Enumerable support. To add just one project,
   use its **Token range** or **Token ID list**. For a range, **First token ID**
   starts empty. Enter it or apply a suggestion, then set **Token count**.
   You can apply the detected contract supply as the count if it matches the
   intended range. Check the last ID, `first + count - 1`, before queueing.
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

After probing, look for **tokenURI response** beside the form or below it on
narrow screens. It shows formatted metadata as plain text. Click a masked
key or value to expand it.

Changing the sample token clears the preview but keeps earlier responses in
the log. Choose **Inspect token** and check the latest response. Changing the
contract address clears the log.

Once the required sections are complete, press **queue bootstrap**. The entered
scope and media fields are used even if metadata is rate-limited, missing, or
could not be checked. Worker chain checks still apply, and unavailable metadata
or images may remain missing. Optional checks do not promise a successful run.

If the metadata source is unavailable, choose **skip remaining metadata** on
the run's active or paused metadata step to continue to ownership. This keeps
successful downloads and stops automatic retries for the skipped IDs. You can
retry skipped and failed metadata together on the latest run's page. If image
caching is enabled, retry becomes available once caching finishes or fails.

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

Once the collection is `live`, choose **Start OpenSea sync** on its row in
**Collections**. Enter the slug, choose **Resolve**, then **Start sync**.
Wait for the first OpenSea snapshot to finish before bidding.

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

To change those limits, save your settings and restart the bot. In live mode,
the bot can reduce or revoke the [WETH allowance](#weth-allowance-cap) at
startup even with no enabled jobs. Your wallet pays the network fee in ETH
for that transaction.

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

**Admin → Bots** shows **Preparing bidding** while the bot checks the WETH
allowance, refreshes collection snapshots and token prices, and starts
processing pending commands. The status changes to **Running** when ready.

Startup time depends on the number and size of collection order books, the number of token jobs, OpenSea and RPC latency, rate limits, and retries. A large setup can take several minutes, but raw job count alone is not a useful estimate.

Once the bot is active, Userland changes should normally be picked up without waiting for the next full scan. ArtGod sends an immediate wake-up signal and also checks for missed commands. Earlier commands, work on the same job, rate limits, and network delays can still add latency.

## Choosing RPC Settings

On a fresh installation, **Start infra with defaults** automatically benchmarks the embedded list of public Ethereum RPC endpoints and saves those that pass. If you open **Config** first to set up bidding, choose **Benchmark embedded list** or enter your own endpoints before saving.

For a more gradual or refined setup, open the Config tab before that first launch. The `RPC endpoints sourcing` controls let you benchmark the embedded list or fetch a fresh list from Chainlist and benchmark it. The `auto RPC tracking policy` setting controls which tracking levels the automated sourcing may include.

ArtGod checks every configured RPC endpoint before starting. At least one must pass, but there is no magic endpoint count.

When **RPC rate limit mode** and **Automatic gap filling mode** are both
**Limited**, keep the gap filling rate below the overall RPC rate or the
indexer won't start. The defaults are 1.5 requests per second for background
repairs and 5 overall, per endpoint.

The benchmark assigns initial weights based on response time. During operation, ArtGod reduces an endpoint's effective weight after relevant failures and gradually restores it after successful requests.

A passing benchmark only confirms that the endpoint answered the basic recent block calls ArtGod tested. It does not prove that the endpoint is truthful, archival, independent, or suitable for sustained load. ArtGod treats every configured RPC endpoint as a trusted source of chain state.

### Public RPC Endpoints

- Prefer several successful endpoints from independent operators over a long list of URLs backed by the same provider.
- Start with the defaults of 5 requests per second and a burst of 5 per endpoint.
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

Leave throttling enabled until you have measured the node under ArtGod's real
workload. To remove the overall limit, set **RPC rate limit mode** to
**Unlimited**. Keep the rate and burst values positive even in this mode.
**Automatic gap filling mode** controls background repairs separately.
Save your changes and restart infrastructure to apply them.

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
