# Recheck the indexing example in ethereum.org PR 20349

The [article snapshot](indexing-and-querying.md) comes from [161183fe](https://github.com/jiguanding/ethereum-org-website/blob/161183fe49cdf0a507278d3e2a4cfb6eeacc9679/public/content/developers/docs/data-and-analytics/indexing-and-querying/index.md). The original [PR](https://github.com/ethereum/ethereum-org-website/pull/20349) changes four website files. All test material here stays outside that change.

## Offline review

To get this review branch alone, run the following commands.

```sh
git clone --depth 1 --single-branch --branch review/indexing-replay https://github.com/jiguanding/ethereum-org-website.git indexing-review
cd indexing-review
```

Run from this directory with Node 22.13+ and built-in SQLite. Tested on 22.23.5 and 24.19.0. No wallet, package installation or RPC access is needed.

```sh
node --no-warnings replay.cjs
```

The replay checks the SHA-256 values of the snapshot and [recording](recording.json), then evaluates the page's two code blocks. The mock provider filters captured Deposit logs only. SQLite executes the original SQL. The recording contains three Deposit logs from the first block at height 2, one from its replacement and four reduced headers. Log positions refer to the full block. Other event types were removed from this recording.

* The sender filter finds zero deposits for the owner. The owner filter finds two, at block-wide indices 2 and 5. Their transaction hash, topics and data agree.
* Replaying the original block leaves two rows. The replacement block has a different hash at the same height. A consumer waiting for block 3 still shows two old deposits.
* Roll back to block 1 and apply the replacement. The owner's SQL result is empty. The other owner's row remains in the database.

The two competing headers are recorded on a local chain. This replay does not simulate consensus or prove the reliability of a remote node.

## Live local run

Apple silicon macOS only for the pinned Anvil binary. Node 24.19.0, npm, loopback and npm registry access are needed. Inspect the fixture before running. This starts an ephemeral node and uses disposable accounts. Run in a disposable copy.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node --no-warnings check-example.cjs > live.json
diff -u same-height.json live.json
```

The live test obtains the replacement block's hash and checks the owner's empty result using that hash before mining block 3. The actual database rollback in the live harness occurs after mining block 3. The offline script demonstrates earlier reconciliation. Fresh random accounts change raw hashes, so compare the normalized JSON. The optional capture flag rewrites the recording and would require a new digest for the offline reader.

The article is from ethereum.org under the included MIT license. Third-party packages retain their own licenses. The recording is from an isolated Anvil chain. This companion is maintained separately from the website PR.
