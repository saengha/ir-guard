# Vendored dependency: software-control-ir

This directory is a **read-only copy of the source of an open-source library**, not part of this
project's own code.

| | |
| --- | --- |
| Upstream | https://github.com/saengha/software-control-ir |
| Commit | `9284ae10db967b0a206f69967f08ec60d4b06fe2` (2026-11-25) |
| License | AGPL-3.0 (`LICENSE` in this folder) |
| Copied | `src/`, `schema/`, `package.json`, `README.md`, `LICENSE` |
| Not copied | benchmark results, examples, fixtures, demo assets, tests, editor config |

## Why vendored instead of installed

The package is not published to npm and has no build output or `exports` map: it ships TypeScript
sources that import each other with `.js` specifiers. Installing it from git would leave nothing
importable. Copying the source tree is the same thing a git submodule would give us, with one
difference: it is visible in the diff, which is what we want for license compliance.

## How it is used

Imported through the alias `@scir/*` (see `tsconfig.json` and `vite.config.ts`):

```ts
import { Session } from "@scir/runtime/session";
import { validateAction } from "@scir/ir/validate";
import { diffStates } from "@scir/ir/diff";
import { coreOperations } from "@scir/ir/core-ops";
import type { Operation, ScirObject, State, Json } from "@scir/ir/types";
```

Everything else in this repository — the DXF parser wrapper, the drawing adapter, the operation
catalog, the policy engine, the injection/provenance scanner, the report, the UI, the CLI and the
server — is original code.

## Updating

```bash
scripts/sync-vendor.sh <commit>
```

The script clones upstream at the given commit and replaces `src/`, `schema/`, `package.json`,
`README.md` and `LICENSE` here. Re-run `npm test` and `npm run typecheck` afterwards; the guard depends
on the exported surface listed above.
