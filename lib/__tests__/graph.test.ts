import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchAll } from "../graph.ts";

/** A table of `total` rows behind a server that returns at most `cap` per request. */
function cappedTable(total: number, cap: number) {
  const rows = Array.from({ length: total }, (_, i) => i);
  let requests = 0;
  const page = (from: number, to: number) => {
    requests++;
    const end = Math.min(to + 1, from + cap);
    return Promise.resolve({ data: rows.slice(from, end), error: null, count: total });
  };
  return { page, requests: () => requests };
}

test("paging reads every row past the server's row cap", async () => {
  const table = cappedTable(2345, 1000);
  const rows = await fetchAll(table.page);
  assert.equal(rows.length, 2345);
  assert.equal(new Set(rows).size, 2345);
  assert.equal(table.requests(), 3);
});

test("paging is not fooled by a cap smaller than the page size", async () => {
  // Every page comes back short; stopping on a short page would return 300.
  const rows = await fetchAll(cappedTable(1000, 300).page);
  assert.equal(rows.length, 1000);
});

test("paging an empty table takes one request", async () => {
  const table = cappedTable(0, 1000);
  assert.deepEqual(await fetchAll(table.page), []);
  assert.equal(table.requests(), 1);
});

test("paging surfaces a query error instead of returning a partial list", async () => {
  await assert.rejects(
    fetchAll(() => Promise.resolve({ data: null, error: { message: "boom" }, count: null })),
    /boom/,
  );
});
