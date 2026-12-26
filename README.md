# StellarMesh — Zero-Internet Non-Custodial Stellar Relay

> **Send and verify real Stellar payments with zero internet connection** — your phone signs and compresses a tiny transaction into 2–3 GSM-7 SMS messages or Bluetooth/LoRa frames, and any nearby internet-connected relayer broadcasts it for a micro-tip via native Stellar Fee-Bump Transactions without ever holding your keys.

## Architecture

```mermaid
flowchart LR
  A["Offline Sender Phone<br/>(Airplane Mode / 0 Bars)"] -->|"Ed25519 Sign + deflateRaw"| B["SM1 Wire Encoder<br/>(<=160c GSM-7 SMS / BLE / LoRa)"]
  B -->|"2-3 SMS or Radio Hops"| C["Online Relayer Node<br/>(Express + WS + Twilio/AT)"]
  C -->|"Verify Ed25519 + Wrap FeeBump"| D["Stellar Horizon<br/>(Testnet / Mainnet)"]
  C -.->|"Optional Reputation"| E["Soroban Relayer Registry<br/>(relayer-registry)"]
```

## Why It's Non-Custodial & Trustless

- **Your private key never leaves your device.** Transactions are built and signed offline using Ed25519 over a cached Stellar sequence number.
- **Relayers cannot steal or alter funds.** Before wrapping an incoming transaction in a `FeeBumpTransaction`, `inspectAndVerifyInnerTx` verifies the inner Ed25519 signature over `tx.hash()`. Modifying the recipient, amount, or tip invalidates the signature and is rejected by both the relayer and Stellar Horizon.
- **Native Stellar Fee-Bump Transactions.** A stranger's online node pays the network gas (`fee_source = relayer`) while an optional inner payment operation tips the relayer automatically. Supports native XLM, issued Stellar assets (e.g., USDC), and `createAccount` onboarding for unactivated recipients.
- **Horizon Pre-Flight Griefing Protection.** Before wrapping an inner transaction in a `FeeBumpTransaction`, the relayer checks source account existence, exact sequence number, and XLM/custom-asset trustline & balance (`NO_ACCOUNT`, `BAD_SEQ`, `LOW_BAL`, `NO_TRUST`, `LOW_ASSET`) so invalid or stale offline transactions never drain relayer gas.
- **Idempotent Relay Deduplication.** Duplicate SMS or LoRa deliveries for an already-submitted inner transaction hash return the cached `SM1:OK:...` receipt without double-submitting to Horizon.

## Wire Protocol (`SM1`)

### 1. Lossless XDR Compression

`@stellar-mesh/protocol` compresses raw Stellar XDR bytes with `pako.deflateRaw` (level 9) and automatically picks compressed (`Z`) vs raw (`R`), whichever is smaller.

### 2. 100% GSM-7 Safe SMS Chunking (`<= 160 chars/SMS`)

```
SM1:<txId4>:<idx>/<total>:<Z|R>:<crc4>:<b64url>
```

- Uses Base64url (`A-Za-z0-9-_`) + ASCII delimiters (`:`, `/`) so mobile carriers never downgrade to 70-char UCS-2 encoding.
- Every segment includes a **CRC16-CCITT** checksum over `<txId>:<idx>/<total>:<flag>:<payload>`.
- SMS Receipts:
  - Success: `SM1:OK:<txHash12>:<ledger>:<feeStroops>`
  - Error: `SM1:ERR:<code>`
- Offline Account Sync over SMS:
  - Query: `SM1:SYNC:<G...>`
  - Reply: `SM1:SYNC:<exists:0|1>:<sequence>:<xlmBalance>`

### 3. Compact Binary Framing (BLE GATT & LoRa Radio)

```
[0..1]   Magic 0x534D ('SM')
[2]      Version (0x01)
[3]      Flags (bit 0 = deflateRaw compressed)
[4..5]   txId (CRC16 of payload)
[6]      Index (1-based)
[7]      Total frames
[8..N-3] Payload bytes
[N-2..N-1] CRC16-CCITT over [0..N-3]
```

## Project Structure

- `packages/protocol` (`@stellar-mesh/protocol`) — Isomorphic XDR compression, GSM-7 SMS chunking, binary BLE/LoRa framing, `SM1FWD` store-and-forward hop deduplication, offline signing (including `createAccount` & sequential batching), Ed25519 verification, `FeeBumpTransaction` wrapping, and AES-GCM key vaulting.
- `apps/relay-server` (`@stellar-mesh/relay-server`) — Node.js + Express + WebSocket relayer node with auto-funded Testnet keypair, chunk reassembler, Horizon pre-flight griefing protection & submission, SQLite/JSON persistence, mainnet security startup checks, and Twilio / Africa's Talking SMS webhooks.
- `apps/web` (`@stellar-mesh/web`) — Offline-first React + Vite + Tailwind PWA with Service Worker, Split-Screen Zero-Internet Simulator, Offline Signer & Wallet (XLM, `createAccount`, custom assets, persistent offline outbox, SMS sync/receipt decoder, `sms:` URI, QR, Web Bluetooth, Web Serial LoRa), Relayer Console (with pending multi-part monitor & verified relay counts), and Tamper Proof Lab.
- `contracts/relayer-registry` — Soroban smart contract for paginated decentralized relayer discovery, deduplicated on-chain relay recording, third-party `confirm_relay` attestations, and typed `#[contractevent]` emissions.
- `hardware/esp32-lora-ble` — ESP32 BLE GATT + `SX127x` LoRa + USB-Serial bridge firmware (`esp32-lora-ble.ino`) with CRC16 validation and ring-buffer deduplication.
- `scripts/` — Live Testnet E2E smoke test (`e2e-smoke.mjs`) and LoRa/BLE hardware receiver bridge (`hardware-bridge.mjs`).

## Relay Server API & Webhooks

| Endpoint                   | Method | Description                                                                                       |
| :------------------------- | :----- | :------------------------------------------------------------------------------------------------ |
| `/health`                  | `GET`  | Healthcheck & relayer public key                                                                  |
| `/api/relay/info`          | `GET`  | Network, relayer balance, tip policy, pending chunks, Soroban config                              |
| `/api/relay/history`       | `GET`  | Recent Fee-Bump submissions & pending chunks (persisted across restarts)                          |
| `/api/relay/registry`      | `GET`  | On-chain Soroban Relayer Registry entries (`SOROBAN_CONTRACT_ID`)                                 |
| `/api/relay/sync-account`  | `POST` | Fetch Horizon sequence & XLM balance for `publicKey`                                              |
| `/api/relay/fund-testnet`  | `POST` | Fund a Testnet account via Friendbot                                                              |
| `/api/relay/chunk`         | `POST` | Submit a single `SM1:...` SMS chunk                                                               |
| `/api/relay/binary-frames` | `POST` | Submit base64-encoded BLE/LoRa binary frames                                                      |
| `/api/relay/inspect`       | `POST` | Decode & verify an inner XDR without submitting (returns tip policy & deduplication status)       |
| `/api/relay/xdr`           | `POST` | Submit raw inner XDR (used by Tamper Proof Lab)                                                   |
| `/api/sms/twilio`          | `POST` | Twilio SMS webhook (returns TwiML `<Response><Message>`)                                          |
| `/api/sms/africastalking`  | `POST` | Africa's Talking SMS webhook (returns JSON receipt)                                               |
| `/ws`                      | `WS`   | Live telemetry (`chunk_received`, `tx_verified`, `tx_submitted`, `tx_failed`, `soroban_recorded`) |

## Environment Variables

Copy `.env.example` to `.env` in `apps/relay-server/` or `apps/web/` as needed:

| Variable                       | App            | Default                               | Description                                          |
| :----------------------------- | :------------- | :------------------------------------ | :--------------------------------------------------- |
| `PORT`                         | `relay-server` | `4000`                                | HTTP & WebSocket port                                |
| `STELLAR_NETWORK`              | `relay-server` | `testnet`                             | `testnet` or `public`                                |
| `HORIZON_URL`                  | `relay-server` | Testnet Horizon                       | Horizon RPC endpoint                                 |
| `RELAYER_SECRET`               | `relay-server` | Auto-generated                        | Relayer `S...` secret key                            |
| `MIN_TIP_XLM`                  | `relay-server` | `0`                                   | Minimum XLM tip required to relay                    |
| `FEE_BUMP_MAX_FEE`             | `relay-server` | `10000`                               | Max outer Fee-Bump fee in stroops                    |
| `RELAY_DATA_FILE`              | `relay-server` | `.relay-state.json`                   | Persistent `.db`/`.sqlite` (SQLite) or `.json` store |
| `CORS_ORIGIN`                  | `relay-server` | `*`                                   | Allowed CORS origins (`*` or comma-separated list)   |
| `RATE_LIMIT_WINDOW_MS`         | `relay-server` | `60000`                               | Rate-limit window in milliseconds                    |
| `RATE_LIMIT_MAX_REQUESTS`      | `relay-server` | `120`                                 | Max `/api` requests per IP per window                |
| `TWILIO_AUTH_TOKEN`            | `relay-server` | Empty (disabled)                      | Verifies `X-Twilio-Signature` on `/api/sms/twilio`   |
| `AFRICASTALKING_WEBHOOK_TOKEN` | `relay-server` | Empty (disabled)                      | Verifies `x-webhook-token` / `?token=` on AT hook    |
| `PUBLIC_BASE_URL`              | `relay-server` | Derived from request                  | Public URL used for Twilio signature verification    |
| `SOROBAN_CONTRACT_ID`          | `relay-server` | Empty (disabled)                      | Deployed `relayer-registry` Soroban contract ID      |
| `SOROBAN_RPC_URL`              | `relay-server` | `https://soroban-testnet.stellar.org` | Soroban RPC endpoint                                 |
| `VITE_RELAY_URL`               | `web`          | `http://localhost:4000`               | Relay server URL for PWA                             |

## Quickstart

**Prerequisites:** Node.js 20+ (and optional Rust/Cargo for building and testing `contracts/relayer-registry`).

```bash
# 1. Install dependencies & build protocol
npm install
npm run build -w packages/protocol

# 2. Start both Relay Server (port 4000) & Offline-First PWA (port 5173)
npm run dev
```

### Hardware Receiver Bridge (ESP32 / LoRa / BLE)

Flash [`hardware/esp32-lora-ble/esp32-lora-ble.ino`](hardware/esp32-lora-ble/esp32-lora-ble.ino) to an ESP32 (with optional `SX127x` LoRa module) to bridge Web Bluetooth GATT and LoRa packets over USB serial, then forward newline-delimited `SM1:` or `SM1BIN:<base64>` packets directly to the relay server:

```bash
npm run bridge -- --serial /dev/ttyUSB0 --channel lora --relay http://localhost:4000
```

### Docker Compose

```bash
docker compose up --build
```

### Quality & Test Commands

```bash
npm run format:check
npm run lint
npm run typecheck
npm run build
npm test

# Live Testnet E2E smoke test (with relay-server running)
npm run smoke:e2e

# Soroban contract
cd contracts/relayer-registry
cargo fmt --check
cargo test
```

## Contributing, Security & License

- [Contributing Guide](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)
- [Changelog](CHANGELOG.md)
- [MIT License](LICENSE)
