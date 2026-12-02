import { test } from "node:test";
import assert from "node:assert/strict";
import { failureRefs, requestIdLine } from "./failure-refs.ts";

test("DR-PX-2026-12-02-022: a provider failure's refs split into Modbit's request id, the provider's, and the rest", () => {
  const f = failureRefs(["request:a2a2:1", "provider-request:req-abc_9", "obj:1234"]);
  assert.deepEqual(f, { request: "a2a2:1", providerRequest: "req-abc_9", other: ["obj:1234"] });
  assert.equal(requestIdLine(f), "Modbit request a2a2:1; provider request req-abc_9");
  assert.equal(requestIdLine(failureRefs(["request:a2a2:1"])), "Modbit request a2a2:1");
  assert.equal(requestIdLine(failureRefs(["obj:1234"])), "");
  assert.deepEqual(failureRefs([]), { request: "", providerRequest: "", other: [] });
});
