"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const test = require("node:test");
const { runFanout } = require("../src/jobs/light/fanout");
const { lightPlugin } = require("../src/jobs/light/plugin");
const { runPluginJob } = require("../src/lib/runner");
const { createMemoryLogger, createTempDir, createTextResponse } = require("./helpers");

test("fan-out saves a bounded POE response when a 200 page cannot be parsed", async () => {
  const dir = await createTempDir();
  const subscriptionsFile = path.join(dir, "subscriptions.json");
  const html = `<html><body>Service unavailable</body></html>${"x".repeat(300_000)}`;
  await fs.writeFile(subscriptionsFile, JSON.stringify({ queues: { "1.1": { enabled: true, chatIds: ["chat"] } } }));
  const logger = createMemoryLogger();
  const env = {
    TG_BOT_TOKEN: "token", LIGHT_SUBSCRIPTIONS_FILE: subscriptionsFile,
    LIGHT_STATE_FILE_PATH: path.join(dir, "state.json"), LIGHT_LOCK_FILE_PATH: path.join(dir, "light.lock")
  };

  await assert.rejects(runFanout(env, { cwd: dir, logger, fetchImpl: async () => createTextResponse(200, html) }),
    /POE schedule row 1\.1 is missing or invalid/);

  const snapshotPath = path.join(dir, ".light-poe-parse-failure.html");
  const snapshot = await fs.readFile(snapshotPath);
  assert.equal(snapshot.length, 256 * 1024);
  assert.equal(snapshot.toString("utf8", 0, 45), html.slice(0, 45));
  assert.equal((await fs.stat(snapshotPath)).mode & 0o777, 0o600);
  const event = logger.entries.find(entry => entry.message === "POE parse failure response saved");
  assert.equal(event.level, "warn");
  assert.equal(event.meta.queue, "1.1");
  assert.equal(event.meta.responseStatus, 200);
  assert.equal(event.meta.responseBytes, Buffer.byteLength(html));
  assert.equal(event.meta.savedBytes, 256 * 1024);
  assert.equal(event.meta.sha256, createHash("sha256").update(html).digest("hex"));
  assert.equal(event.meta.snapshotPath, snapshotPath);
  assert.equal(JSON.stringify(logger.entries).includes("Service unavailable"), false);
});

test("single-queue polling saves the same diagnostic snapshot", async () => {
  const dir = await createTempDir();
  const html = "<html><body>Temporary POE page</body></html>";
  const logger = createMemoryLogger();
  const env = {
    TG_BOT_TOKEN: "token", LIGHT_TG_CHAT_ID: "chat", LIGHT_QUEUE: "1", LIGHT_SUB_QUEUE: "1",
    LIGHT_STATE_FILE_PATH: path.join(dir, "state.json"), LIGHT_LOCK_FILE_PATH: path.join(dir, "light.lock")
  };

  await assert.rejects(runPluginJob(lightPlugin, env, {
    cwd: dir, logger, fetchImpl: async () => createTextResponse(200, html)
  }), /POE schedule row 1\.1 is missing or invalid/);

  assert.equal(await fs.readFile(path.join(dir, ".light-poe-parse-failure.html"), "utf8"), html);
  assert.equal(logger.entries.filter(entry => entry.message === "POE parse failure response saved").length, 1);
});
