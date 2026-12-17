import assert from "node:assert/strict";
import test from "node:test";
import { createTrajectoryStore } from "../src/server/trajectory-store.ts";

test("轨迹存储按角色保留最近几轮", () => {
  const store = createTrajectoryStore(3);
  const base = {
    userText: "hi",
    reply: "hello",
    reasoning: "",
    requestMessages: [{ role: "user" as const, content: "hi" }],
    toolRounds: [],
    usage: { inputIcp: 1, reasoningIcp: 0, answerIcp: 1, totalIcp: 2 },
    timing: { startedAt: new Date().toISOString(), durationMilliseconds: 10 },
  };
  store.record({ ...base, id: "1", characterName: "甲", at: "2026-12-08T00:00:00.000Z" });
  store.record({ ...base, id: "2", characterName: "乙", at: "2026-12-08T00:00:01.000Z" });
  store.record({ ...base, id: "3", characterName: "甲", at: "2026-12-08T00:00:02.000Z" });
  assert.deepEqual(store.list("甲").map((trace) => trace.id), ["3", "1"]);
  assert.equal(store.latest("乙")?.id, "2");
  assert.equal(store.list("甲", 1).length, 1);
});
