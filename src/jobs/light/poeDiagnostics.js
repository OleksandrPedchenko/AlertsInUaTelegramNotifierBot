"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const MAX_SNAPSHOT_BYTES = 256 * 1024;

async function capturePoeParseFailure(response, config, queue, logger) {
  const body = Buffer.from(response.html, "utf8");
  const snapshotPath = path.join(path.dirname(config.job.stateFilePath), ".light-poe-parse-failure.html");
  try {
    await fs.mkdir(path.dirname(snapshotPath), { recursive: true });
    await fs.writeFile(snapshotPath, body.subarray(0, MAX_SNAPSHOT_BYTES), { mode: 0o600 });
    logger.warn("POE parse failure response saved", {
      jobName: "light", queue, responseStatus: response.getStatus,
      responseBytes: body.length, savedBytes: Math.min(body.length, MAX_SNAPSHOT_BYTES),
      sha256: createHash("sha256").update(body).digest("hex"), snapshotPath
    });
  } catch (error) {
    logger.warn("Could not save POE parse failure response", {
      jobName: "light", queue, reason: error.message
    });
  }
}

module.exports = { capturePoeParseFailure };
