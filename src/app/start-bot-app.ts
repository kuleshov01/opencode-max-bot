import { readFile } from "node:fs/promises";

import { createBot } from "../bot/index.js";
import { config } from "../config.js";
import { loadSettings } from "../settings/manager.js";
import { processManager } from "../process/manager.js";
import { scheduledTaskRuntime } from "../scheduled-task/runtime.js";
import { warmupSessionDirectoryCache } from "../session/cache-manager.js";
import { reconcileStoredModelSelection } from "../model/manager.js";
import { getRuntimeMode } from "../runtime/mode.js";
import { getRuntimePaths } from "../runtime/paths.js";
import { logger } from "../utils/logger.js";
import { initializeMaxCommands, startMaxBot } from "../maxbot/index.js";

async function getBotVersion(): Promise<string> {
  try {
    const packageJsonPath = new URL("../../package.json", import.meta.url);
    const packageJsonContent = await readFile(packageJsonPath, "utf-8");
    const packageJson = JSON.parse(packageJsonContent) as { version?: string };

    return packageJson.version ?? "unknown";
  } catch (error) {
    logger.warn("[App] Failed to read bot version", error);
    return "unknown";
  }
}

async function startTelegramBot(): Promise<void> {
  logger.info("[App] Starting Telegram bot...");

  const bot = createBot();
  await scheduledTaskRuntime.initialize(bot);

  const webhookInfo = await bot.api.getWebhookInfo();
  if (webhookInfo.url) {
    logger.info(`[Bot] Webhook detected: ${webhookInfo.url}, removing...`);
    await bot.api.deleteWebhook();
    logger.info("[Bot] Webhook removed, switching to long polling");
  }

  await bot.start({
    onStart: (botInfo) => {
      logger.info(`Telegram Bot @${botInfo.username} started!`);
    },
  });
}

async function startMaxMessengerBot(): Promise<void> {
  logger.info("[App] Starting Max messenger bot...");
  logger.info("[MaxApp] Before initializeMaxCommands");
  
  await initializeMaxCommands();
  
  logger.info("[MaxApp] After initializeMaxCommands, before startMaxBot");
  await startMaxBot();
  logger.info("[MaxApp] After startMaxBot");
}

export async function startBotApp(): Promise<void> {
  const mode = getRuntimeMode();
  const runtimePaths = getRuntimePaths();
  const version = await getBotVersion();
  const { enableTelegram, enableMax } = config.messenger;

  const enabledMessengers = [];
  if (enableTelegram) enabledMessengers.push("Telegram");
  if (enableMax) enabledMessengers.push("Max");

  logger.info(`Starting OpenCode Bot v${version} (${enabledMessengers.join(" + ")})...`);
  logger.info(`Config loaded from ${runtimePaths.envFilePath}`);

  if (enableTelegram) {
    logger.info(`Telegram User ID: ${config.telegram.allowedUserId ?? "not configured"}`);
  }
  if (enableMax) {
    logger.info(`Max User ID: ${config.max.allowedUserId ?? "not configured"}`);
  }
  logger.debug(`[Runtime] Application start mode: ${mode}`);

  await loadSettings();
  await processManager.initialize();
  await reconcileStoredModelSelection();
  await warmupSessionDirectoryCache();

  try {
    const botPromises: Promise<void>[] = [];

    if (enableTelegram) {
      botPromises.push(
        (async () => {
          logger.info("[App] Starting Telegram bot...");
          await startTelegramBot();
        })()
      );
    }

    if (enableMax) {
      botPromises.push(
        (async () => {
          logger.info("[App] Starting Max messenger bot...");
          await startMaxMessengerBot();
        })()
      );
    }

    await Promise.all(botPromises);
  } catch (error) {
    logger.error("[App] Failed to start bot:", error);

    if (error instanceof Error) {
      if (error.message.includes("TELEGRAM_BOT_TOKEN")) {
        logger.error("[App] Please set TELEGRAM_BOT_TOKEN in your .env file");
      } else if (error.message.includes("MAX_BOT_TOKEN")) {
        logger.error("[App] Please set MAX_BOT_TOKEN in your .env file (get token from @masterbot)");
      }
    }

    throw error;
  }
}
