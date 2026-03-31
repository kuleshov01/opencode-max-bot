import { Bot } from "@maxhub/max-bot-api";
import { config } from "../config.js";
import { logger } from "../utils/logger.js";

let botInstance: Bot | null = null;
let chatIdInstance: string | null = null;
let commandsInitialized = false;

export function getMaxBot(): Bot | null {
  return botInstance;
}

export function getMaxBotInstance(): Bot | null {
  return botInstance;
}

export function getMaxChatId(): string | null {
  return chatIdInstance;
}

export function setMaxChatId(chatId: string | null): void {
  chatIdInstance = chatId;
}

export function isMaxCommandsInitialized(): boolean {
  return commandsInitialized;
}

export function setMaxCommandsInitialized(value: boolean): void {
  commandsInitialized = value;
}

export function getMaxBotToken(): string {
  return config.max.token;
}

export function getMaxAllowedUserId(): number | undefined {
  return config.max.allowedUserId;
}

export function createMaxBotInstance(): Bot {
  if (botInstance) {
    return botInstance;
  }

  // Используем platform-api.max.ru
  botInstance = new Bot(config.max.token, {
    client: {
      baseUrl: 'https://platform-api.max.ru'
    }
  } as any);

  botInstance.catch((err) => {
    logger.error("[MaxBot] Unhandled error:", err);
  });

  return botInstance;
}

export async function stopMaxBot(): Promise<void> {
  if (botInstance) {
    await botInstance.stop();
    botInstance = null;
    chatIdInstance = null;
  }
}
