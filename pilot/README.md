# Authenticated loopback pilot (experimental)

This standalone pilot reuses Vault Brain's 10 read-only MCP tools over stateless Streamable HTTP. It is not a production remote connector, OAuth server, or persistent deployment. It binds only to 127.0.0.1 and requires a locally generated bearer token. It accepts exactly one operator-selected disposable fixture named `marketplace-runtime-smoke`; do not use private or production data. The name check is a guardrail, not a data classification mechanism.

## Test on Mac or Linux

Use Node.js 22.22.1+ and the locked dependencies:

```sh
npm ci
node --import tsx pilot/test-http-pilot.ts
```

The test creates a synthetic disposable vault, starts a loopback service on an ephemeral port, and checks authenticated tool discovery, heading retrieval, graph traversal, rejection of unauthenticated requests, wrong token, cross-origin requests, unsupported methods and media types, oversized bodies, and write tool calls. It also checks host filesystem path redaction. The synthetic fixture is removed on test shutdown. An optional first argument points the test at a disposable source-linked research fixture with the expected IDs.

For a manually supervised temporary loopback server, set a locally generated token through a private terminal environment and pass the absolute path to a curated disposable vault. Never print the token, share it in chat, or commit it. The service must remain bound to loopback; do not change the host check or bind address to make a tunnel work.

## Deployment gates

- [ ] macOS runner smoke test and actual Mac-hosted execution.
- [ ] Confirm available Secure MCP Tunnel / connector capabilities for the target account and supported clients.
- [ ] Implement or integrate production OAuth/OIDC, audience and scope verification, token rotation and safe secret storage; no public bearer-token-only endpoint.
- [ ] Review request limits, concurrency, timeout, trusted forwarding and Host/Origin policy, sanitized errors and metadata-only logging.
- [ ] Validate the secure transport route and negative tests with no private vaults.
- [ ] Independently test ChatGPT, Dot, local Codex and Deep Research using actual invocation receipts.
- [ ] Document service lifecycle and rollback; obtain approval for further scope/permission changes.

The prior underlying engine audit was run against commit 8107821. The HTTP tests are supplemental, not part of the engine audit runner and not independent verification. No remote tunnel or connector is created by these files.

Related: #9, #25, #26, #24.