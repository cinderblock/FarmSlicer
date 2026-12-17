# Replace ESLint with oxlint, gate CI on lint, land TypeScript 7

## Goal

Merge Renovate's TypeScript 7 PR (#22). typescript-eslint 8.x peers
`typescript <6.1.0` and crashes on TS 7, so ESLint goes; oxlint replaces it
with the same rules, and CI runs lint so it can't silently break again.

## Decisions already made

- oxlint, not Biome (Biome also formats: a bigger change).
- Same rule coverage as the old `eslint.config.js` (js recommended,
  typescript-eslint recommended, react-hooks 7 recommended incl. the React
  Compiler rules, react-refresh vite). Generated with `@oxlint/migrate`.
  No type-aware rules: the ESLint config had none.
- Lint is clean before it gates CI: the pre-existing errors (ISSUES.md
  "Frontend lint errors") get fixed in this branch.

## Steps

1. [x] Port config (`web/.oxlintrc.json`), drop ESLint deps
2. [x] Fix the existing findings
3. [x] CI lint step, docs (web/README.md, CLAUDE.md, ISSUES.md)
4. [x] PR #36, CI green, squash-merged as `75c6f4f`
5. [x] #22: master merged into its branch (Renovate's daily run was over and
       removing ESLint conflicted); lint, `tsc -b`, build, unit tests and
       notices pass on TS 7.0.2; merge once its CI is green
6. [ ] After #22 merges: `gh api -X DELETE notifications/threads/27057806400`
       (expect 204); only that thread, nothing else

## Findings

- oxlint 1.98 has every rule natively (react/set-state-in-effect, purity,
  immutability, refs, only-export-components, ...). Migrate skips
  `no-useless-assignment` (nursery in oxlint) and `react-hooks/config`,
  `gating` (compiler options; not configurable in oxlint).
- Master: ESLint 14 errors; oxlint 14 (13 shared + `react/purity` on
  `Integrations.tsx` `new Date()` in render).
- Fixes: effects that reset state now derive it (SearchSelect highlight,
  ProfileEditor JSON draft and category, Slice lists/resolved config shown
  only while there is a machine/profile); Profiles loads through `useJson`;
  `main.tsx` → `App.tsx`, `auth.tsx` → `auth.ts` + `AuthProvider.tsx`
  (react-refresh).
- Browser check (headless Chromium, stub server with the fixture profiles):
  sign-in status offline and back, Profiles (lists, editor, JSON tab, save
  and delete), Integrations' dates, the Slice page switching machines: all
  as on master. Also fixed by it: on master a late `/api/profiles/resolve`
  answer for the machine chosen before overwrote the current one's.
- `components/SearchSelect.tsx` is used by no page (before this too), so
  its change is only typechecked.
- `--deny-warnings` in `bun run lint`: exhaustive-deps is a warning.
- #36's first CI run hung 6 h at the end of `tests/equipment-e2e.mjs`
  ("The job has exceeded the maximum execution time of 6h0m0s"), as a
  Renovate run did on 2026-12-14 (49202203209): not this branch's doing.
  The fakes' `close()` awaited `server.close()`, which never returns while a
  WebSocket is mid-handshake or its client doesn't hang up (both reproduced;
  which one CI hit is unknown). `closer()` in `tests/fake-lib.mjs` destroys
  what is left after 1 s; the `check` job times out after 30 min.
- TS 7.0.2 on this branch, tried in a scratch checkout: lint, `tsc -b`,
  build and unit tests pass.
