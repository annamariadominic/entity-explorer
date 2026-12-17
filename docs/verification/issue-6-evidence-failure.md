# Verification: evidence panel and failure states (issue #6)

Date: 2026-12-18. Branch `issue-6-evidence-and-failure-states`.

## Environment at the time of verification

Two upstreams were unavailable for the whole session, and that shapes what
could be verified live:

- **Hosted Supabase**: the project hostname in `.env.local` returns NXDOMAIN
  from public resolvers (Cloudflare and Google DoH), so no request reaches it.
  The project looks paused or removed. Every database-backed check, including
  the pre-existing `npm run test:db` suite, fails with
  `Could not reach Supabase at <host> (UND_ERR_CONNECT_TIMEOUT)`.
- **Parallel**: `POST /v1/tasks/runs` answers `402 Insufficient credit`. No live
  research run was possible, including the authorised nonsense-seed run.

The UI states were therefore verified in two ways: against the real dev server
where the real failure was what needed checking (an unreachable database), and
with browser-level route mocks (Playwright `page.route`) feeding the real page
the response shapes each route returns. The mocks exercise every line of page
and canvas logic; they do not prove the server routes produce those bodies
against a live database.

## Criteria

| Criterion | Result | Evidence |
| --- | --- | --- |
| Clicking an edge states the relationship in plain language | Pass (mocked) | Panel reads "Stripe was founded by Patrick Collison." `describeRelationship` covers every predicate; `relationship-text.test.ts` checks each reads as a sentence and that a canonicalised edge reads in the fact's direction. Found and fixed: the panel looked endpoint names up by `edge.source`, which react-force-graph had rewritten into a node object, so names came out blank. |
| The supporting excerpt is shown | Pass (mocked) | Each excerpt rendered in its own card. |
| The source URL is a working link in a new tab | Pass (mocked) | `target="_blank" rel="noopener noreferrer"`; clicking opened a popup at the source URL while the graph page stayed put. |
| Every piece of evidence listed, count shown | Pass (mocked + unit) | Three evidence rows → three cards, header "Evidence · 3 sources". `loadEvidence` pages past the row cap (unit-tested via `fetchAll`). |
| Better-supported relationship more prominent | Pass (code + mocked) | `linkWidth = min(1 + 0.6 × evidenceCount, 4)`; the canvas received counts 3 and 1 for the two edges. |
| Counts scoped to the exploration, not truncatable | Pass (unit); DB test written, **not run** | Counts are embedded PostgREST counts (`relationship_evidence(count)`, `entity_aliases(count)`) on rows already filtered by `exploration_id`; lists are paged with an exact count. `graph.test.ts` (unit) proves paging past a 1000 cap and a cap smaller than the page. `db/graph.test.ts` builds 1,051 entities, 1,050 relationships and 1,100 evidence rows on one edge plus a second exploration, and asserts exact counts — it could not run (database unreachable). |
| Empty leaf reads as empty leaf, not failure | Pass (mocked) | Normal colour, label "no relationships found", panel "Empty leaf: … a result, not an error." Holds with no client run state (expanded node with no edges, derived from the payload). The run route now calls a run empty when it drew no edge, not when it returned zero rows. |
| Failed entity visibly failed, retry works | Pass (mocked) | Red node labelled "research failed · click to retry", reason and Retry in the panel. Failed **seed**: auto-selected, Retry → new run → completed graph. Failed **expansion** (timeout reason): Retry → new run → completed. `/api/expand` allows a new run when the last run failed and `expanded_at` is null, and re-attaches to a still-pending run instead of starting a second. |
| Time ceiling resolves as failed | Code path only | The 5-minute check runs before polling upstream and closes the run with "Research timed out after 5 minutes."; the page renders that as failed with Retry (mocked). The planned live check — backdating a pending run's `created_at` — needs the database. |
| Nonsense seed: empty result with explanation | Pass (mocked); live run **not done** | Header: 'Research on "asdkjqwe zzxq" finished but found no relationships it could cite. Check the spelling and the entity type, or try a better-known name.' It stays up (not auto-cleared) and the node is an empty leaf, not red. Whether Parallel returns zero rows for such input is unverified (402). |
| Credential and upstream errors in the interface | Pass (live + mocked) | Live: seeding against the unreachable database shows "Could not start research: … Could not reach Supabase at <host> (UND_ERR_CONNECT_TIMEOUT)." in the header. Mocked: a run poll answering a non-JSON 500 settles the node as failed with the status in the message; evidence-load and graph-refresh failures show their reason (evidence with Retry). Server: `/api/runs/:id` now answers JSON `{status:"failed", error}` even when client creation or the database fails. |

## Tests

- `npm test` — 15 pass (adds paging and relationship-text tests).
- `npx tsc --noEmit` — clean.
- `npm run build` — succeeds.
- `npm run lint` — 6 `no-explicit-any` errors in `components/GraphCanvas.tsx`,
  all present on `main` before this branch (the force-graph callbacks).
- `npm run test:db` — all tests fail: database unreachable (see above). This
  includes the pre-existing ingest tests, so the failure is environmental.
- Playwright walk — 22/22 checks pass, run twice.

## Known gaps

- Nothing database-backed was verified live this session: the new
  `db/graph.test.ts`, the embedded-count query against hosted PostgREST, the
  ceiling via a backdated run, and the full live seed → edge → evidence path.
  All need the Supabase project restored; then run `npm run test:db`.
- No live Parallel run (402, insufficient credit). Whether a nonsense seed
  yields zero rows or invented ones is unknown; if Parallel invents cited rows,
  the app shows them as a normal graph.
- An empty leaf is derived from the payload as "expanded with no edges" when
  the page has no record of the run. A node whose own research found nothing
  but which gained edges from another node's expansion reads as expanded after
  the page loses its state.
- When the database is down, the run poll waits on two connection timeouts
  (about a minute) before it settles as failed.
- Pre-existing lint errors (above) are outside this ticket.
