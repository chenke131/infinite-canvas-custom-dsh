import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createTaskStore } from "../src/tasks.js";

async function fixture(t) {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "gateway-tasks-test-"));
  const store = createTaskStore({ dataDir, publicBaseUrl: "http://127.0.0.1:8190" });
  // 落盘是异步排队的（create/markRetryable 内部不等写盘），删除临时目录前先等队列清空，
  // 否则 Windows 上目录删除会与正在创建的临时文件撞车报 ENOTEMPTY。
  t.after(async () => {
    await store.persistNow();
    await fsp.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  });
  return { dataDir, store };
}

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("timed out waiting for task state");
}

async function waitForPersistedStatus(dataDir, id, status, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const persisted = JSON.parse(await fsp.readFile(path.join(dataDir, "tasks.json"), "utf8"));
      if (persisted.tasks.find((task) => task.id === id)?.status === status) return;
    } catch {
      // The previous atomic snapshot may not include the terminal state yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for persisted status ${status}`);
}

function cancelledError() {
  return Object.assign(new Error("aborted"), { code: "cancelled" });
}

test("cancelling a queued task releases its run handles and persists immediately", async (t) => {
  const { dataDir, store } = await fixture(t);
  const blocker = store.create({ model: "test" });
  let releaseBlocker;
  store.enqueue(blocker, () => new Promise((resolve) => {
    releaseBlocker = resolve;
  }));
  const queued = store.create({ model: "test" });
  let queuedRuns = 0;
  store.enqueue(queued, async () => {
    queuedRuns += 1;
  });
  assert.equal(typeof queued._run, "function");

  const result = await store.cancel(queued.id);
  assert.equal(result.status, "cancelled");
  assert.equal(queued._run, undefined);
  assert.equal(queued._controller, undefined);
  assert.equal(queuedRuns, 0);
  const persisted = JSON.parse(await fsp.readFile(path.join(dataDir, "tasks.json"), "utf8"));
  assert.equal(persisted.tasks.find((task) => task.id === queued.id).status, "cancelled");

  releaseBlocker({ buffer: Buffer.from("video"), ext: "mp4" });
  await waitFor(() => blocker.status === "completed");
});

test("cancelling a running task exposes cancelling until the run settles", async (t) => {
  const { dataDir, store } = await fixture(t);
  const task = store.create({ model: "test" });
  store.enqueue(task, (current, onProgress, signal) => {
    onProgress({ promptId: "prompt-running" });
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(cancelledError()), { once: true });
    });
  });
  let releaseCancel;
  const pending = store.cancel(task.id, {
    cancel: () => new Promise((resolve) => {
      releaseCancel = resolve;
    }),
  });
  assert.equal(task.status, "cancelling");
  releaseCancel();
  await pending;
  await waitFor(() => task.status === "cancelled");
  await waitForPersistedStatus(dataDir, task.id, "cancelled");
  assert.equal(task.error, "aborted");
});

test("a downstream cancellation failure becomes failed instead of false cancelled", async (t) => {
  const { dataDir, store } = await fixture(t);
  const task = store.create({ model: "test" });
  store.enqueue(task, (current, onProgress, signal) => {
    onProgress({ promptId: "prompt-failure" });
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(cancelledError()), { once: true });
    });
  });

  await assert.rejects(
    store.cancel(task.id, {
      cancel: async () => {
        throw new Error("injected downstream failure");
      },
    }),
    /injected downstream failure/,
  );
  await waitForPersistedStatus(dataDir, task.id, "failed");
  assert.equal(task.status, "failed");
  assert.match(task.error, /任务取消失败.*injected downstream failure/);
  const persisted = JSON.parse(await fsp.readFile(path.join(dataDir, "tasks.json"), "utf8"));
  assert.equal(persisted.tasks.find((item) => item.id === task.id).status, "failed");
});

test("interrupted tasks are marked retryable with their request snapshot preserved", async (t) => {
  const { dataDir, store } = await fixture(t);
  const request = { prompt: "a vendor at the stall", seconds: 10, images: ["ref.png"] };
  const task = store.create({ model: "h3", request });
  store.enqueue(task, () => new Promise(() => {})); // never resolves: simulate a task cut short by restart
  await waitForPersistedStatus(dataDir, task.id, "running", 2000);
  assert.equal(task.status, "running");

  // Simulate a gateway restart: a fresh store reads the persisted tasks.json.
  const reopened = createTaskStore({ dataDir, publicBaseUrl: "http://127.0.0.1:8190" });
  await reopened.load();
  const loaded = reopened.get(task.id);
  assert.equal(loaded.status, "failed");
  assert.equal(loaded.error, "网关在任务完成前重启");
  assert.equal(loaded.request.prompt, "a vendor at the stall");
  assert.equal(loaded.retryInfo.needReupload, true);
  const publicLoaded = reopened.list().find((item) => item.id === task.id);
  assert.equal(publicLoaded.retryable, true);
  assert.equal(reopened.retryableTasks().length, 1);
  assert.equal(reopened.retryInfoOf(task.id).request.images[0], "ref.png");
});

test("markRetryable only works on failed/cancelled tasks and records the request snapshot", async (t) => {
  const { store } = await fixture(t);
  const request = { prompt: "close-up", seconds: 5 };
  const task = store.create({ model: "h3", request });
  assert.equal(store.markRetryable(task.id, { reason: "not finished" }), null); // queued is not retryable

  const blocked = store.create({ model: "h3", request });
  let release;
  store.enqueue(blocked, () => new Promise((resolve) => { release = resolve; }));
  await store.cancel(blocked.id);
  release?.();
  await waitFor(() => blocked.status === "cancelled");
  await store.persistNow();
  const marked = store.markRetryable(blocked.id, { reason: "用户取消后可重来" });
  assert.equal(marked.status, "cancelled");
  assert.equal(store.list().find((item) => item.id === blocked.id).retryable, true);
  assert.equal(marked.retryInfo.reason, "用户取消后可重来");
  assert.equal(marked.retryInfo.needReupload, false);
  assert.equal(marked.retryInfo.request.prompt, "close-up");
  await store.persistNow(); // markRetryable 只排写盘不等完成，这里等到落盘结束再让 teardown 删目录
});
