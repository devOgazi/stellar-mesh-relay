# Changelog

All notable changes to this project will be documented in this file.

## [1.1.0] - 2026-12-21

### Added

- `@stellar-mesh/protocol`: Custom issued Stellar asset support (`assetCode` / `assetIssuer`) in `buildAndSignOfflinePayment`, `SM1:SYNC` request/reply SMS codec helpers, and strict out-of-range index/total validation in `parseBinaryFrame`.
- `@stellar-mesh/relay-server`: Idempotent in-flight and persisted `innerHash` deduplication (`tx_deduplicated` event + cached `SM1:OK` receipt), `POST /api/relay/inspect` dry-run inspection endpoint, and HTTP route integration tests (`routes.test.ts`).
- `@stellar-mesh/web`: Multi-asset (XLM & custom asset) offline signing, persistent local Offline Outbox, Offline SMS Sync & Receipt Decoder, and Pending Multi-Part Reassemblies monitor in the Relayer Console.

## [1.0.0] - 2026-12-10

### Added

- `@stellar-mesh/protocol`: Lossless `deflateRaw` XDR compression, 100% GSM-7 safe `SM1` SMS chunking (`<= 160` chars), BLE/LoRa binary framing with CRC16-CCITT, offline Ed25519 signing, `FeeBumpTransaction` wrapping, and AES-GCM key vaulting.
- `@stellar-mesh/relay-server`: Express + WebSocket relayer node with Testnet Friendbot auto-funding, multi-part chunk reassembly, Horizon submission, and Twilio / Africa's Talking SMS webhooks.
- `@stellar-mesh/web`: Offline-first React + Tailwind PWA with Service Worker, Split-Screen Simulator, Offline Signer & Wallet (`sms:` URI, QR, Web Bluetooth, Web Serial LoRa), Relayer Console, and Tamper Proof Lab.
- `relayer-registry`: Soroban smart contract for decentralized relayer discovery and deduplicated on-chain relay reputation.
