"use strict";

const dotenv = require("dotenv");
const { ConfigError } = require("../../lib/config");
const { HttpRequestError } = require("../../lib/httpClient");
const { createLoggerFromEnv } = require("../../lib/logger");
const { createPerformance } = require("../../lib/performance");
const { NotificationError } = require("../../lib/telegramNotifier");
const { runPluginJob } = require("../../lib/runner");
const { createEnvReader } = require("../../lib/config");
const { runFanout } = require("./fanout");
const { lightPlugin } = require("./plugin");

dotenv.config({ quiet: true });

async function runLightJob(config, options = {}) {
  if (!createEnvReader(process.env).readBoolean("LIGHT_ENABLED", true)) {
    return { jobName: lightPlugin.name, skipped: true };
  }
  const selectedConfig = config || options.config || lightPlugin.loadConfig(process.env, createEnvReader(process.env));
  if (selectedConfig.job.subscriptionsFilePath) {
    return runFanout(process.env, { ...options, config: selectedConfig });
  }
  return runPluginJob(lightPlugin, process.env, {
    ...options,
    config: selectedConfig
  });
}

async function main(options = {}) {
  const logger = options.logger || createLoggerFromEnv(process.env);
  const performance = createPerformance("light", logger);
  let status = "failure";

  try {
    if (!createEnvReader(process.env).readBoolean("LIGHT_ENABLED", true)) {
      status = "skipped";
      return;
    }
    const result = await runLightJob(undefined, {
      ...options,
      logger,
      performance
    });
    status = result.skipped ? "skipped" : "success";
  } catch (error) {
    if (error.alreadyLogged) {
      process.exitCode = 1;
      return;
    }
    if (error instanceof ConfigError) {
      logger.error("Configuration error", { jobName: "light", error });
      process.exitCode = 1;
      return;
    }

    if (error instanceof HttpRequestError) {
      logger.error("HTTP request failed", {
        jobName: "light", error,
        status: error.status,
        body: error.body
      });
      process.exitCode = 1;
      return;
    }

    if (error instanceof NotificationError) {
      logger.error("Notification failed", {
        jobName: "light", error,
        status: error.status,
        body: error.body
      });
      process.exitCode = 1;
      return;
    }

    logger.error("Unexpected job failure", { jobName: "light", error });
    process.exitCode = 1;
  } finally {
    performance.finish(status);
    await logger.flush?.();
  }
}

if (require.main === module) {
  process.on("unhandledRejection", async (reason) => {
    const logger = createLoggerFromEnv(process.env);
    logger.error("Unhandled promise rejection", {
      jobName: "light",
      reason: reason instanceof Error ? reason : new Error(String(reason))
    });
    await logger.flush?.();
    process.exitCode = 1;
  });

  process.on("uncaughtException", async (error) => {
    const logger = createLoggerFromEnv(process.env);
    logger.error("Uncaught exception", { jobName: "light", error });
    await logger.flush?.();
    process.exit(1);
  });

  main();
}

module.exports = {
  lightPlugin,
  main,
  runLightJob
};
