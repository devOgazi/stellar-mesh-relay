# Changelog

All notable changes to this project will be documented in this file.

## [1.0.0] - 2026-12-10

### Added

- `@stellar-mesh/protocol`: Lossless `deflateRaw` XDR compression, 100% GSM-7 safe `SM1` SMS chunking (`<= 160` chars), BLE/LoRa binary framing with CRC16-CCITT, offline Ed25519 signing, `FeeBumpTransaction` wrapping, and AES-GCM key vaulting.
- `@stellar-mesh/relay-server`: Express + WebSocket relayer node with Testnet Friendbot auto-funding, multi-part chunk reassembly, Horizon submission, and Twilio / Africa's Talking SMS webhooks.
- `@stellar-mesh/web`: Offline-first React + Tailwind PWA with Service Worker, Split-Screen Simulator, Offline Signer & Wallet (`sms:` URI, QR, Web Bluetooth, Web Serial LoRa), Relayer Console, and Tamper Proof Lab.
- `relayer-registry`: Soroban smart contract for decentralized relayer discovery and deduplicated on-chain relay reputation.
