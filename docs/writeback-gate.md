# Write-back expansion gate

Run from an installed checkout:

```sh
node scripts/validate-writeback.mjs
```

**Current containment:** MCP note writes are disabled. The gate checks that `write_note` is absent from tool discovery, that an attempted call is rejected and that note bytes and search results remain unchanged. It reports the remaining authorized-write controls as blocked (exit 1), not passed. The legacy write-enabled checks remain in the script for a future explicitly authorized fixture path.

The script runs the shipped CLI and MCP stdio server against a disposable vault built in the OS temporary directory. It never accepts a real vault path. It checks that an invalid taxonomy type and an OS-denied write leave both notes and search unchanged, an authorized fixture write reaches disk and the SQLite index, a duplicate title does not silently replace an existing note, and an operator can restore the previous bytes and search results.

The rollback tested here is manual recovery: stop the server, restore the previous bytes from a trusted snapshot, remove the newly created file, rebuild or refresh the index, restart, then verify both the recovered note and search results. It is not a server capability, an audit receipt, or a substitute for transactional rollback.

The report records each observed control. Exit 1 means broader write-back stays blocked; current stdio uses the host identity, not per-caller write authorization, and the gate does not yet verify a review/audit receipt or transactional rollback. Exit 2 means the test could not finish. A POSIX OS-denial check must run without root privileges and cannot be counted if omitted.

Before enabling broader write-back, require an explicit authorization and destination policy, duplicate/collision protection, a protocol-level denial, and review, audit, and recovery evidence. Keep private vault permissions unchanged while developing these protections.
