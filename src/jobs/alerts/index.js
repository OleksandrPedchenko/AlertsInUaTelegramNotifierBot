"use strict";

const dotenv = require("dotenv");
const { ConfigError, createEnvReader } = require("../../lib/config");
const { HttpRequestError } = require("../../lib/httpClient");
const { createLoggerFromEnv } = require("../../lib/logger");
const { createPerformance } = require("../../lib/performance");
const { NotificationError } = require("../../lib/telegramNotifier");
const { runPluginJob } = require("../../lib/runner");
const { alertsPlugin } = require("./plugin");

dotenv.config({ quiet: true });

async function runAlertsJob(config, options = {}) {
  if (!createEnvReader(process.env).readBoolean("ALERTS_ENABLED", true)) {
    return { jobName: alertsPlugin.name, skipped: true };
  }
  return runPluginJob(alertsPlugin, process.env, {
    ...options,
    config
  });
}

async function main(options = {}) {
  const logger = options.logger || createLoggerFromEnv(process.env);
  const performance = createPerformance("alerts", logger);
  let status = "failure";

  try {
    if (!createEnvReader(process.env).readBoolean("ALERTS_ENABLED", true)) {
      status = "skipped";
      return;
    }
    const result = await runPluginJob(alertsPlugin, process.env, {
      ...options,
      logger,
      performance
    });
    status = result.skipped ? "skipped" : "success";
  } catch (error) {
    if (error instanceof ConfigError) {
      logger.error("Configuration error", { jobName: "alerts", error });
      process.exitCode = 1;
      return;
    }

    if (error instanceof HttpRequestError) {
      logger.error("HTTP request failed", {
        jobName: "alerts", error,
        status: error.status,
        body: error.body
      });
      process.exitCode = 1;
      return;
    }

    if (error instanceof NotificationError) {
      logger.error("Notification failed", {
        jobName: "alerts", error,
        status: error.status,
        body: error.body
      });
      process.exitCode = 1;
      return;
    }

    logger.error("Unexpected job failure", { jobName: "alerts", error });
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
      jobName: "alerts",
      reason: reason instanceof Error ? reason : new Error(String(reason))
    });
    await logger.flush?.();
    process.exitCode = 1;
  });

  process.on("uncaughtException", async (error) => {
    const logger = createLoggerFromEnv(process.env);
    logger.error("Uncaught exception", { jobName: "alerts", error });
    await logger.flush?.();
    process.exit(1);
  });

  main();
}

module.exports = {
  alertsPlugin,
  main,
  runAlertsJob
};
