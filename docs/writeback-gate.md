# Write-back expansion gate

Run from an installed checkout:

```sh
node scripts/validate-writeback.mjs
```

The script runs the shipped CLI and MCP stdio server against a disposable vault built in the OS temporary directory and explicitly enables writes with `--allow-writes`. It never accepts a real vault path. It checks that an invalid taxonomy type and an OS-denied write leave both notes and search unchanged, an authorized fixture write reaches disk and the SQLite index, a duplicate title does not silently replace an existing note, and an operator can restore the previous bytes and search results.

The rollback tested here is manual recovery: stop the server, restore the previous bytes from a trusted snapshot, remove the newly created file, rebuild or refresh the index, restart, then verify both the recovered note and search results. It is not a server capability, an audit receipt, or a substitute for transactional rollback.

The report records each observed control. Exit 1 means broader write-back stays blocked; current stdio uses the host identity, not per-caller write authorization, and the gate does not yet verify a review/audit receipt or transactional rollback. Exit 2 means the test could not finish. A POSIX OS-denial check must run without root privileges and cannot be counted if omitted.

Before enabling broader write-back, require an explicit authorization and destination policy, duplicate/collision protection, a protocol-level denial, and review, audit, and recovery evidence. Keep private vault permissions unchanged while developing these protections.
