import assert from "node:assert/strict";
import { test } from "node:test";
import { decide } from "./decide.ts";

const call = (command: string) =>
  decide({ tool: "Bash", input: { command }, category: "dependency", projectType: "хакатон" });

test("заглушка запрещает Redis", async () => {
  assert.equal((await call("npm i ioREDIS")).verdict.kind, "deny");
});

test("заглушка разрешает остальное", async () => {
  assert.equal((await call("npm i pg")).verdict.kind, "allow");
});
