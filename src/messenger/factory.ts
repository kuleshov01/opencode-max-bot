import { config } from "../config.js";
import { type MessengerAdapter, type MessengerType } from "./adapter.js";
import { TelegramAdapter } from "./telegram-adapter.js";
import { MaxAdapter } from "./max-adapter.js";
import { logger } from "../utils/logger.js";

export async function createMessengerAdapter(type?: MessengerType): Promise<MessengerAdapter> {
  const messengerType = type || config.messenger.type;

  switch (messengerType) {
    case "telegram":
      logger.info("[MessengerFactory] Creating Telegram adapter");
      return new TelegramAdapter();

    case "max":
      logger.info("[MessengerFactory] Creating Max adapter");
      return new MaxAdapter(config.max.token, config.max.allowedUserId);

    default:
      throw new Error(`Unsupported messenger type: ${messengerType}`);
  }
}

export function getMessengerType(): MessengerType {
  return config.messenger.type;
}
