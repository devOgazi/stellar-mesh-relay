# Security Policy

## Non-Custodial Threat Model

- **Sender Keys:** Private keys (`S...`) are generated and stored exclusively on the sender's device (optionally encrypted at rest with AES-256-GCM + PBKDF2). They are never transmitted over SMS, BLE, LoRa, or HTTP.
- **Relayer Untrusted by Design:** Relayers only receive already-signed Stellar XDR envelopes. Before wrapping in a `FeeBumpTransaction`, `inspectAndVerifyInnerTx` verifies the Ed25519 signature over `tx.hash()` and checks expiration. Any modification to destination, amount, tip, or memo invalidates the signature.
- **Transport Integrity:** Every SMS chunk and BLE/LoRa binary frame includes a CRC16-CCITT checksum to detect radio/carrier corruption before reassembly.

## Reporting a Vulnerability

Please do **not** open public GitHub issues for security vulnerabilities. Report them privately to the maintainers with reproduction steps and impact assessment.
