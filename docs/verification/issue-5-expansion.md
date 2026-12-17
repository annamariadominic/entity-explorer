# Verification record: expansion, deduplication and convergence (#5)

**Date:** 2026-12-17 · **Status:** code and offline checks done; database and
live checks **not run**: the hosted Supabase project could not be reached (see
below).

## Blocker: the Supabase project does not resolve

`NEXT_PUBLIC_SUPABASE_URL` in `.env.local` names a hosted project whose hostname
returns NXDOMAIN from Cloudflare (1.1.1.1 over DoH) and Google (dns.google). It
was re-checked four times over about ten minutes. Parallel's API was reachable
(it answered 401 to an unauthenticated request), so this is not a general
network failure. The last recorded activity against the project was on
2026-09-18. The most likely cause is that the project was paused for
inactivity. Until it is restored, `npm run test:db`, the dev server's data
routes and `scripts/verify-expansion.ts` cannot run. No Parallel runs were
spent.

To finish this record once the project is restored:

```sh
npm run test:db
npx next dev -p 3005   # in another shell
BASE_URL=http://localhost:3005 node --env-file=.env.local --experimental-strip-types \
  scripts/verify-expansion.ts Stripe company
```

Paste the script output under "Live run" and note which resolution outcome
(`matched_by_name`, `matched_by_alias`, `matched_by_identifier` or
`matched_by_race`) produced the variant-name merge. If "Stripe" re-surfaces
entities only under their canonical names, try another short-form company name
that sources usually write with a legal suffix (the script header explains why).

## Offline checks (run 2026-12-17)

| Check | Result |
| --- | --- |
| `npm test` (normalization and edge canonicalisation) | 9/9 pass |
| `npm run test:db` (ingest seam) | 8/8 fail with `fetch failed`, because the database is unreachable |
| `npm run build` | passes |
| `npx tsc --noEmit` | passes after `next build`. Before that it fails on `LayoutProps`, which is a type Next generates during the build, so this is not a defect |
| `npm run lint` | passes after this branch. On `main` it fails with six `no-explicit-any` errors in `components/GraphCanvas.tsx` |

## Criterion to evidence

"Test" means an ingest-seam test in `lib/__tests__/db/ingest.test.ts`, unless a
different file is named. "Script" means a check in `scripts/verify-expansion.ts`.
Tests and script checks marked *pending* exist but have not been executed
against the database for the reason above.

| Criterion | Code | Automated evidence |
| --- | --- | --- |
| Clicking an unexpanded node begins research | `onNodeClick` → `expand` in `app/page.tsx`; `POST /api/expand` creates a run | Script: "clicking unexpanded … begins research" (pending) |
| An expanded node is visually distinct | Dashed outer ring on `!expanded` in `components/GraphCanvas.tsx`; `expanded` comes from `entities.expanded_at` via `/api/graph` | Script: "the seed is marked expanded…" and "its neighbours are marked unexpanded" (pending) |
| Clicking an already-expanded node selects it | The client fast path in `onNodeClick`. The server refusal is `alreadyExpanded` in `app/api/expand/route.ts` | Script: refusal returns `alreadyExpanded`, no `runId`, no new run row (pending) |
| Several expansions run at once and attach out of order | One poll interval runs every pending run in parallel, with a guard that stops ticks overlapping (`app/page.tsx`) | Script: two expansions started together, both pending at once, both attach (pending) |
| A node expanding into its own results resolves onto itself | `entityId === subjectId` skips the edge in `lib/ingest.ts` | Test: "a row naming the subject itself…" (pending) |
| A variant name across two expansions resolves to one entity | `resolve_entity` checks name, then alias (`supabase/migrations/0002_resolve.sql`) | Test: "a variant name discovered in a second expansion…" (pending). Script: variant check (pending) |
| The merge is confirmed in the alias row, the reported outcome and the node's alias count | `/api/runs/:id` returns `resolutions`. `/api/graph` counts `entity_aliases` rows | Test: asserts the outcome and the alias row (pending). Script: asserts all three, and that every node's count equals its stored rows (pending) |
| Selecting such a node states that it was deduplicated | Side-panel notice in `app/page.tsx`. This branch makes it read the current payload rather than the copy taken at click time | Script: "at least one node reports itself as deduplicated" (pending). The browser check has not been done |
| Two concurrent expansions produce one entity row | Unique index `entities_name_key`. The losing insert re-reads and reports `matched_by_race` | Test: "two concurrent expansions … converge on one row" (pending) |
| Distinct entities are not wrongly merged | Aliases are skipped when they would collide with another entity's name | Test: "genuinely distinct entities stay distinct" (pending). `npm test`: "distinct entities stay distinct" (pass). Script: no alias hijacks another entity's key (pending) |
| The same relationship from two sources has two evidence rows | `upsert_relationship` (0003) and `relationship_evidence_key` | Test: "the same relationship from two sources…" (pending) |
| Expanding the far end of a type-directed edge collapses onto it | `canonicalizeEdge` in `lib/predicates.ts` | Test: "expanding the far end of a type-directed edge…" (pending). `npm test`: founder and `works_at` flips (pass) |
| The ingest-seam tests cover the six listed cases | All six are present in `ingest.test.ts`: variant name, self-row with no edge, evidence across sources, identical row twice, concurrent convergence, distinct entities | Present by inspection. Execution is pending |

## Live run

Not run. See "Blocker" above.

## Known gaps (by design or out of scope)

- For `acquired`, `invested_in` and `subsidiary_of`, both endpoints are
  companies, so the entity types cannot fix the edge direction. Expanding both
  ends can produce opposing edges. This is documented in `lib/predicates.ts`
  and is out of scope for v1.
- If the subject re-appears in its own results under a name that does not
  normalize to its key, it creates a second entity rather than resolving onto
  itself. This is the accepted cost of ignoring a neighbour URL that equals
  the subject's (`neighbourUrl` in `lib/ingest.ts`): a missed merge is
  preferred to a wrong one.
- Deduplication is deterministic. Variants that a person would see as the same
  thing but that do not normalize to one key stay separate. This is
  intentional (#1, #5).
