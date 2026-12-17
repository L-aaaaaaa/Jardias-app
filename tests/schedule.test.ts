import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import type { FireEvent } from "../src/shice/scheduler.ts";
import { characterBusyError, createScheduler, isCharacterBusy } from "../src/shice/scheduler.ts";

function tempFile(): string {
  return join(mkdtempSync(join(tmpdir(), "jardias3-schedule-")), "schedule.json");
}

test("时策：到点触发一次，重复 tick 不会重复触发", async () => {
  const events: FireEvent[] = [];
  const scheduler = createScheduler({
    filePath: tempFile(),
    clock: createSteppingClock("2026-12-08 09:00:00"),
    onFire: async (event) => {
      events.push(event);
    },
  });
  const task = scheduler.add({
    characterName: "A",
    label: "喝水",
    timestamps: ["2026-12-08 09:00:10", "2026-12-08 09:00:20"],
  });
  assert.match(task.id, /^[0-9a-f]{8}$/);

  assert.equal((await scheduler.tick("2026-12-08 09:00:05")).length, 0);
  const first = await scheduler.tick("2026-12-08 09:00:12");
  assert.equal(first.length, 1);
  assert.equal(first[0].index, 1);
  assert.equal(first[0].total, 2);
  assert.equal(first[0].delaySeconds, 2);
  assert.deepEqual(first[0].missed, []);
  assert.equal(first[0].remaining, 1);

  const second = await scheduler.tick("2026-12-08 09:00:13");
  assert.equal(second.length, 0);

  const third = await scheduler.tick("2026-12-08 09:00:25");
  assert.equal(third.length, 1);
  assert.equal(third[0].index, 2);
  assert.equal(third[0].delaySeconds, 5);
  assert.equal(third[0].remaining, 0);
});

test("时策：错过的时间点一律报成「第几项未补」，一次触发把更早的算错过", async () => {
  const events: FireEvent[] = [];
  const scheduler = createScheduler({
    filePath: tempFile(),
    clock: createSteppingClock("2026-12-08 09:00:00"),
    onFire: async (event) => {
      events.push(event);
    },
  });
  scheduler.add({ characterName: "A", label: "补报", timestamps: ["2026-12-08 09:00:00", "2026-12-08 09:00:10"] });
  await scheduler.tick("2026-12-08 09:00:30");
  assert.equal(events.length, 1);
  assert.equal(events[0].index, 2);
  assert.deepEqual(events[0].missed, [1]);
  assert.equal(events[0].delaySeconds, 20);
  assert.equal(events[0].remaining, 0);
});

test("时策：触发记录会落盘，重启后不重复触发", async () => {
  const filePath = tempFile();
  const first = createScheduler({
    filePath,
    clock: createSteppingClock("2026-12-08 09:00:00"),
    onFire: async () => undefined,
  });
  first.add({ characterName: "A", label: "落盘", timestamps: ["2026-12-08 09:00:10"] });
  await first.tick("2026-12-08 09:00:11");
  const persisted = JSON.parse(readFileSync(filePath, "utf8")) as Array<{ firedIndices: number[] }>;
  assert.deepEqual(persisted[0].firedIndices, [0]);

  const restarted = createScheduler({
    filePath,
    clock: createSteppingClock("2026-12-08 09:00:00"),
    onFire: async () => undefined,
  });
  const events = await restarted.tick("2026-12-08 09:00:12");
  assert.equal(events.length, 0);
});

test("时策：旧格式（按时间值记录 fired）也能读，且不会重复触发", async () => {
  const filePath = tempFile();
  const { writeFileSync } = await import("node:fs");
  writeFileSync(
    filePath,
    JSON.stringify([
      {
        id: "schedule-1",
        label: "旧任务",
        characterName: "A",
        timestamps: ["2026-12-08 09:00:10", "2026-12-08 09:00:20"],
        fired: ["2026-12-08 09:00:10"],
      },
    ]),
    "utf8",
  );
  const scheduler = createScheduler({
    filePath,
    clock: createSteppingClock("2026-12-08 09:00:00"),
    onFire: async () => undefined,
  });
  const events = await scheduler.tick("2026-12-08 09:00:25");
  assert.equal(events.length, 1);
  assert.equal(events[0].index, 2);
});

test("时策：取消任务后不再触发", async () => {
  const scheduler = createScheduler({
    filePath: tempFile(),
    clock: createSteppingClock("2026-12-08 09:00:00"),
    onFire: async () => undefined,
  });
  const task = scheduler.add({ characterName: "A", label: "取消", timestamps: ["2026-12-08 09:00:10"] });
  assert.equal(scheduler.cancel(task.id), true);
  assert.equal(scheduler.cancel(task.id), false);
  assert.equal((await scheduler.tick("2026-12-08 09:00:20")).length, 0);
});

test("时策：非法时间戳与空时间点都直接报错", () => {
  const scheduler = createScheduler({
    filePath: tempFile(),
    clock: createSteppingClock("2026-12-08 09:00:00"),
    onFire: async () => undefined,
  });
  assert.throws(() => scheduler.add({ characterName: "A", label: "空", timestamps: [] }), /至少要有一个时间点/);
  assert.throws(
    () => scheduler.add({ characterName: "A", label: "非法", timestamps: ["not-a-time"] }),
    /非法时间戳/,
  );
  assert.throws(() => scheduler.add({ characterName: "A", label: "  ", timestamps: ["2026-12-08 09:00:10"] }), /要做什么/);
});

test("时策：上一次触发还没结束时，新的 tick 直接跳过，不重复触发", async () => {
  const releases: Array<() => void> = [];
  const events: FireEvent[] = [];
  const scheduler = createScheduler({
    filePath: tempFile(),
    clock: createSteppingClock("2026-12-08 09:00:00"),
    onFire: async (event) => {
      events.push(event);
      await new Promise<void>((resolve) => releases.push(resolve));
    },
  });
  scheduler.add({ characterName: "A", label: "慢触发", timestamps: ["2026-12-08 09:00:10"] });
  const first = scheduler.tick("2026-12-08 09:00:11");
  const second = scheduler.tick("2026-12-08 09:00:12");
  assert.deepEqual(await second, []);
  releases.forEach((release) => release());
  await first;
  assert.equal(events.length, 1);
});

test("时策：角色忙时保留任务，下一次 tick 把错过的和本次一起报出来", async () => {
  const events: FireEvent[] = [];
  let busy = true;
  const scheduler = createScheduler({
    filePath: tempFile(),
    clock: createSteppingClock("2026-12-08 10:00:00"),
    onFire: async (event) => {
      if (busy) throw characterBusyError();
      events.push(event);
    },
  });
  const task = scheduler.add({
    characterName: "忙碌角色",
    label: "说糖果名",
    timestamps: ["2026-12-08 10:00:02", "2026-12-08 10:00:04", "2026-12-08 10:00:06"],
  });

  // 忙的时候三次到点都不算触发
  assert.deepEqual(await scheduler.tick("2026-12-08 10:00:02"), []);
  assert.deepEqual(await scheduler.tick("2026-12-08 10:00:04"), []);
  assert.deepEqual(await scheduler.tick("2026-12-08 10:00:06"), []);
  assert.deepEqual(task.firedIndices, []);
  assert.deepEqual(events, []);

  // 空闲后一次报出：本次第 3 项，前两项算错过，延迟 1 秒，剩余 0
  busy = false;
  const fired = await scheduler.tick("2026-12-08 10:00:07");
  assert.equal(fired.length, 1);
  assert.equal(fired[0].index, 3);
  assert.equal(fired[0].total, 3);
  assert.deepEqual(fired[0].missed, [1, 2]);
  assert.equal(fired[0].delaySeconds, 1);
  assert.equal(fired[0].remaining, 0);
  assert.deepEqual(task.firedIndices, [0, 1, 2]);
  assert.ok(isCharacterBusy(characterBusyError()));
});

