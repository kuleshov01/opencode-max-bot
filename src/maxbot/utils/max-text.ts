import { Bot } from "@maxhub/max-bot-api";
import { logger } from "../../utils/logger.js";

export interface SendMaxTextOptions {
  bot: Bot;
  chatId: string | number;
  text: string;
  format?: "markdown" | "raw" | "html";
}

export async function sendMaxText(options: SendMaxTextOptions): Promise<void> {
  const { bot, chatId, text, format } = options;

  try {
    await bot.api.sendMessageToChat(Number(chatId), text, {
      format: format === "markdown" ? "markdown" : format === "html" ? "html" : undefined,
    });
  } catch (error) {
    logger.error("[MaxText] Failed to send message:", error);
    throw error;
  }
}
