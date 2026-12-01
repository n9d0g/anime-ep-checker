# Writing tests

Read this before adding or changing a test.

## How the tests work

- **Vitest through vite-plus.** Tests import `test`, `beforeEach` and friends from `vite-plus/test` and assert with `node:assert/strict`. `pnpm test` runs the checker's tests (`src/`, `shared/`, the root `vite.config.ts`), then the admin's (`admin/lib/`, `admin/vite.config.ts`, with the build plugins off).
- **Pure modules, faked edges.** Nothing touches the network, Discord, GitHub or the real `state.json`. A test that needs HTTP replaces `globalThis.fetch` (or `vi.spyOn(globalThis, 'fetch')`) and puts it back afterwards; the admin's GitHub writes go through `admin/lib/fake-github.ts`, an in-memory repo. So `pnpm test` is safe to run anywhere, unlike `pnpm episodes`.
- **Time is fixed** where it matters: pass a `now`, or freeze the clock with `vi.useFakeTimers({ toFake: ['Date'], now })` and restore it in `afterEach`. Schedule times are UTC; drop windows and Discord text are Eastern.
- **Snapshots of what goes out:** `src/__snapshots__/discord-payloads.json` (every Discord payload shape) and `google-calendar.json`. Regenerate one on purpose with `UPDATE_SNAPSHOTS=1 vp test run src/discord-payloads.test.ts` and review the diff in the PR.
- **Shared fixtures** live in `shared/fixtures/` (a saved MAL page). Formatting skips `state.json` and `shows.json`; tests build their own shows and state instead of reading them.

## Adding a test

1. **Test a rule once, at the deepest module that owns it** (`shared/` when both the checker and the admin use the rule). Search the `*.test.ts` files first; extend a test that already covers the rule instead of adding another.
2. **The checker's orchestration (`src/check.test.ts`) checks wiring:** that a decision made in `show-decision.ts`, `schedule.ts` and friends reaches Discord and `state.json`. The rules themselves are tested in their own modules.
3. **A regression test names its issue** (`… (#140)`).
4. **A new test earns its place when it fails without its rule.** Break the rule once, watch the test fail, then restore it. Say so in the PR.
