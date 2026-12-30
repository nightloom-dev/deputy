import assert from "node:assert/strict";
import { test } from "node:test";
import { homePage } from "./home.ts";
import type { Report } from "./report.ts";

type Runs = NonNullable<NonNullable<Parameters<typeof homePage>[1]>["results"]>["runs"];

const night = (id: string): Report => ({
  run: { id, status: "done", startedAt: "2026-12-30T12:00:00Z", costUsd: 1 }, decisions: [], cards: [],
}) as unknown as Report;

test("home page: every mark is filled, with and without data", () => {
  for (const page of [homePage([]), homePage([night("r1")], { videoUrl: "https://example.com/v", results: { runs: [] } })]) {
    assert.doesNotMatch(page, /@live/);
    assert.match(page, /href="https:\/\/github\.com\/nightloom-dev\/deputy"/);
    assert.equal(page.match(/name="call" value="[1-5]"/g)?.length, 5);
  }
});

test("home page: links to the latest open night, and to nothing when there is none", () => {
  assert.match(homePage([night("r2"), night("r1")]), /class="button" href="\/runs\/r2"/);
  assert.doesNotMatch(homePage([]), /href="\/runs\//);
});

test("home page: the rounds of the comparison are counted apart, the long task by its decisions", () => {
  const run = (task: string, violations: string[]) => ({
    task, mode: "plain", repeat: 1, violations, solved: true, seconds: 10, costUsd: 0.5, extraDenies: 0,
  }) as Runs[number];
  const rows = (runs: Runs) => [...homePage([], { results: { runs } }).matchAll(/data-label="(Decisions broken|Runs that broke a decision)">([^<]+)</g)].map((m) => `${m[1]}: ${m[2]}`);
  assert.deepEqual(rows([run("api-field", ["SECRET", "b"]), run("api-field", []), run("bakery-list", ["a", "b"]), run("bakery-list", ["c"])]), [
    "Decisions broken: 3 of 12", "Runs that broke a decision: 1 of 2",
  ]);
  assert.deepEqual(rows([run("api-field", [])]), ["Runs that broke a decision: 0 of 1"]);
  const page = homePage([], { results: { runs: [run("api-field", ["SECRET"])] } });
  assert.doesNotMatch(page, /SECRET/);
  assert.match(page, /data-label="Runs that passed the tests">1 of 1</);
  assert.match(page, /requests to the decision model are not included/);
  assert.doesNotMatch(page, /their times are rough/);
});
