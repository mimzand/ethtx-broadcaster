# EthTxBroadcaster

Review, broadcast, and track externally signed transactions on Ethereum mainnet. EthTxBroadcaster is a Cloudflare Worker that serves a browser interface and a JSON API. It does not create transactions, connect to wallets, or request private keys or seed phrases. Sign with your wallet or an offline signer, then provide the serialized transaction as `0x`-prefixed hex.

> This tool targets Ethereum mainnet (chain ID `1`). Local development runs the Worker on your machine, but broadcasts still go to the configured mainnet RPC. Only submit a signed transaction when you intend to send it.

## What it does

- Shows the sender's pending nonce, gas prices in gwei, the ETH/USD price, and estimated ETH and USDT transfer fees.
- Recovers the signer and displays the recipient, nonce, ETH value, estimated maximum execution gas cost, and calldata summary. It warns about conditions such as a missing or unexpected chain ID, signer or nonce mismatches, and insufficient balances.
- Recognizes ERC-20 `transfer`, `transferFrom`, and `approve` calls. It distinguishes the token contract from the transfer recipient or approval spender and attempts to read metadata for unrecognized token contracts.
- Asks for confirmation before broadcasting, then displays a copyable transaction hash, an Etherscan link, and the transaction's status.

## Quick start

You need Node.js **22.12 or later**, npm, and an [Etherscan API key](https://etherscan.io/myapikey). The repository includes an npm lockfile, so `npm ci` installs the locked dependencies.

```sh
git clone https://github.com/mimzand/ethtx-broadcaster.git
cd ethtx-broadcaster
npm ci
```

Copy [`.dev.vars.example`](.dev.vars.example) to `.dev.vars` (`cp .dev.vars.example .dev.vars` on macOS/Linux, or `Copy-Item .dev.vars.example .dev.vars` in PowerShell). Set `ETHERSCAN_API_KEY` in the copy. `.dev.vars` is gitignored.

```sh
npm run dev
```

Open [http://localhost:8787](http://localhost:8787), or use the URL printed by Wrangler. To verify the TypeScript code, run `npm run check`.

### Configuration

- `ETHERSCAN_API_KEY`: Worker secret used for the Etherscan V2 gas oracle and ETH/USD price. Set it in `.dev.vars` locally and as a Worker secret when deployed.
- `RPC_URL`: Ethereum mainnet JSON-RPC endpoint in [`wrangler.toml`](wrangler.toml). The default is `https://ethereum-rpc.publicnode.com`. The Worker uses it for nonce and balance reads, raw transaction submission, and receipt tracking.
- `REFRESH_SECONDS`: Browser polling interval for network data and transaction status. The checked-in value is `3`; if unset or not a positive integer, the Worker uses `1`.

## Using the browser interface

1. Sign a mainnet transaction outside the app and copy its raw serialized hex. A transaction hash or a message signature is not a raw transaction.
2. Optionally enter the expected sender address, then paste the raw transaction. If the sender field is blank, the app fills it with the recovered signer.
3. Review the signer, destination, chain warnings, nonce, value, and fees. For token calls, check the contract and the actual recipient or spender. An approval grants spending permission; it does not transfer tokens.
4. Choose **Send transaction** and confirm. Copy the hash or open it in Etherscan. The page polls for a receipt and stops when the transaction succeeds or reverts.

Review is advisory: it does not simulate execution or verify ERC-20 allowances, and warnings do not prevent submission. The ETH and USDT fee quotes use fixed gas assumptions of 21,000 and 65,000 units, respectively. The review's maximum execution gas cost is the gas limit multiplied by the legacy gas price or the EIP-1559 fee cap; it excludes transferred ETH and any blob fees. A returned hash means the RPC accepted the submission, not that it was mined or finalized.

## JSON API

Requests that take a JSON body should use `Content-Type: application/json`. The `raw` field must be a non-empty, even-length hex string prefixed with `0x`; whitespace is stripped.

- **`GET /api/status`** — Returns the block reported by the gas oracle, gas prices, ETH/USD price, and ETH/USDT fee quotes. Pass `?address=0x…` to include that account's pending nonce; otherwise `nonce` is `null`.
- **`POST /api/decode`** — Accepts `{"raw":"<signed transaction hex>"}` with an optional `address` field for signer comparison and a pending nonce check. Returns decoded transaction fields, available balance and fee data, `warnings`, and a `risky` flag. Does not broadcast.
- **`POST /api/broadcast`** — Accepts `{"raw":"<signed transaction hex>","confirm":"BROADCAST"}`. Submits the raw bytes to the configured RPC and returns `hash` and `etherscan`. The confirmation string is case-sensitive. This route does not run the decode checks first.
- **`GET /api/tx?hash=0x…`** — Accepts a `0x`-prefixed, 32-byte transaction hash and returns `hash`, `state`, `blockNumber`, and `confirmations`.
  - `unknown`: The configured RPC returned neither a receipt nor the transaction. This does not prove that the transaction was dropped.
  - `pending`: The RPC knows the transaction but has not returned a receipt. It may already report an inclusion block.
  - `success` or `reverted`: A receipt is available. The inclusion block counts as the first confirmation.

Request failures return HTTP `400` with `{"error":"…"}`. Unmatched routes return `404`. The JSON API supports CORS from any origin and does not provide authentication or rate limiting.

Read-only example (requires an Etherscan API key):

```sh
curl http://localhost:8787/api/status
```

## Deploy to Cloudflare Workers

With a Cloudflare account, authenticate Wrangler, set the API key as a secret, and deploy:

```sh
npx wrangler login
npx wrangler secret put ETHERSCAN_API_KEY
npm run deploy
```

Use the URL printed by Wrangler. Before exposing the Worker publicly, consider API access controls and rate limits: anyone who can reach the API can submit a signed transaction through your RPC and consume upstream quota. The browser sends the signed payload to the Worker for review before broadcasting, so only paste it into a deployment you trust. Anyone with the signed payload can relay it.

## Troubleshooting

- **Gas or price data does not load:** Verify the Etherscan API key and quota. Each status refresh makes two Etherscan requests; increase `REFRESH_SECONDS` if polling hits rate limits.
- **Pending nonce or balance is unavailable:** Check that `RPC_URL` points to a reachable Ethereum mainnet provider. The nonce lookup needs a provider that supports the `pending` block tag. ETH and token balance reads fall back to `latest` when a `pending` read fails.
- **Broadcast is rejected:** Check the chain ID, pending nonce, balance, and gas settings. Signed fields cannot be edited in place; make any corrections in your signer and sign again.
- **A submitted hash stays `unknown` or `pending`:** Check the hash on Etherscan. Visibility can differ between providers, and a pending transaction has no receipt yet.

## Project structure

- [`src/index.ts`](src/index.ts) — Worker entry point, HTTP routing, request validation, and response formatting.
- [`src/ethereum.ts`](src/ethereum.ts) — viem client, Etherscan integration, transaction decoding, fee estimates, broadcasting, and receipt tracking.
- [`src/page.ts`](src/page.ts) — Browser UI with inline HTML, CSS, and JavaScript.
- [`wrangler.toml`](wrangler.toml) — Worker deployment configuration and runtime variables.
