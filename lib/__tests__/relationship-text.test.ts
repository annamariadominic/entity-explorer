import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalizeEdge, describeRelationship, PREDICATES } from "../predicates.ts";

test("every predicate reads as a sentence, without underscores", () => {
  for (const p of PREDICATES) {
    const sentence = describeRelationship("A", p, "B");
    assert.match(sentence, /^A [a-z ]+ B$/, sentence);
  }
});

test("a canonicalised edge reads in the direction of the fact", () => {
  // Expanding the founder yields the inverse reading; after canonicalisation
  // the sentence must still put the company first.
  const edge = canonicalizeEdge(
    { id: "person", type: "person" },
    { id: "company", type: "company" },
    "founded_by",
  );
  const names: Record<string, string> = { person: "Patrick Collison", company: "Stripe" };
  assert.equal(
    describeRelationship(names[edge.sourceId], edge.predicate, names[edge.targetId]),
    "Stripe was founded by Patrick Collison",
  );

  const works = canonicalizeEdge(
    { id: "company", type: "company" },
    { id: "person", type: "person" },
    "works_at",
  );
  names.company = "Anthropic";
  names.person = "Dario Amodei";
  assert.equal(
    describeRelationship(names[works.sourceId], works.predicate, names[works.targetId]),
    "Dario Amodei works at Anthropic",
  );
});
