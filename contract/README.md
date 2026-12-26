# The appkit contract

What the Go module and the TypeScript package (`ts/`) agree on. `cases.json` holds examples that both test suites run, so a change to one side fails until the other follows.

Database tables are not part of it: each side keeps its own.

- **Keys.** A secret is the app's marker followed by 32 random bytes in lower-case hex. Only its SHA-256, in hex, is stored. The prefix is the marker and the next eight characters.
- **Errors.** `{"error": {"code", "message", "hint"?, "details"?}}`. Codes are lower case with underscores. An unexpected error says only `internal`.
- **Request hash.** SHA-256, in hex, of the method, path, raw query and body, joined by a zero byte.
- **Safe repeats.** A write that carries an `Idempotency-Key` runs once. A repeat with the same hash gets the first status and body back. The same key with another hash is refused with 409 `idempotency_mismatch`. A write that fails is not remembered.
