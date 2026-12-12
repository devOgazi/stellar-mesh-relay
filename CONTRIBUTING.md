# Contributing to StellarMesh

Thank you for contributing to StellarMesh!

## Development Setup

```bash
npm install
npm run build -w packages/protocol
npm run dev
```

## Quality Checklist

Before opening a pull request, please ensure all checks pass:

```bash
npm run format:check
npm run lint
npm run typecheck
npm run build
npm test
```

For Soroban contract changes:

```bash
cd contracts/relayer-registry
cargo fmt --check
cargo test
```

## Guidelines

- Keep `@stellar-mesh/protocol` isomorphic (no Node-only globals such as `Buffer` or `fs`) so it runs identically in browsers and Node.js.
- Never log or persist user secret keys (`S...`) on the relayer server.
- Add unit tests for any new wire-protocol framing or verification rules.
