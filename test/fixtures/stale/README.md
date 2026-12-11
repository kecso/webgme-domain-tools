# Stale reference fixture (F50)

| File | Role |
|------|------|
| `HostWithStaleRefs.webgmex` | StateMachine host with library `StaleLib`, after a library update removed `Cont` |
| `make-fixture.mjs` | Regenerates the file (`npm run build` first) |

The host references `StaleLib/Cont` from its global META set, and `StaleLib/Cont/toRemove` from
the `items` set and the `ref` pointer of `StaleHolder`. Library v2 deletes `Cont`, and
`updateLibrary` in webgme-engine 2.32.0 leaves all three references behind. That is how such
entries appear in real projects; ALC's BlueROV seed has 742 of them in its global META set.

Relids are generated, so tests match on names and kinds, not on paths. With a webgme-engine that
cleans these references up, `make-fixture.mjs` stops with an error; the committed file stays valid.

```bash
webdot check --webgmex test/fixtures/stale/HostWithStaleRefs.webgmex
webdot check --webgmex test/fixtures/stale/HostWithStaleRefs.webgmex --fix --out /tmp/clean.webgmex
```
