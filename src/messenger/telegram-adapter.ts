/* eslint-disable @typescript-eslint/no-explicit-any */
import { Bot, Context } from "grammy";
import { config } from "../config.js";
import {
  type MessengerAdapter,
  type SendTextOptions,
  type EditMessageOptions,
  type SentMessage,
  type IncomingMessage,
  type BotCommand,
} from "./adapter.js";
import { logger } from "../utils/logger.js";

export class TelegramAdapter implements MessengerAdapter {
  readonly platformName = "Telegram";
  private bot: Bot<Context> | null = null;
  private messageHandler: ((message: IncomingMessage) => void) | null = null;
  private callbackHandler: ((data: string, message: IncomingMessage) => void) | null = null;

  async start(): Promise<void> {
    this.bot = new Bot(config.telegram.token);

    this.bot.on("callback_query:data", (ctx) => {
      if (this.callbackHandler && ctx.callbackQuery?.data) {
        const message = this.buildIncomingMessage(ctx);
        this.callbackHandler(ctx.callbackQuery.data, message);
      }
      ctx.answerCallbackQuery().catch(() => {});
    });

    this.bot.on("message:text", (ctx) => {
      if (this.messageHandler && ctx.message?.text) {
        const message = this.buildIncomingMessage(ctx);
        this.messageHandler(message);
      }
    });

    this.bot.on("message:voice", (ctx) => {
      if (this.messageHandler && ctx.message) {
        const message = this.buildIncomingMessage(ctx);
        message.text = "[voice]";
        this.messageHandler(message);
      }
    });

    this.bot.on("message:audio", (ctx) => {
      if (this.messageHandler && ctx.message) {
        const message = this.buildIncomingMessage(ctx);
        message.text = "[audio]";
        this.messageHandler(message);
      }
    });

    this.bot.on("message:photo", (ctx) => {
      if (this.messageHandler && ctx.message) {
        const message = this.buildIncomingMessage(ctx);
        message.text = "[photo]";
        this.messageHandler(message);
      }
    });

    this.bot.on("message:document", (ctx) => {
      if (this.messageHandler && ctx.message) {
        const message = this.buildIncomingMessage(ctx);
        message.text = "[document]";
        this.messageHandler(message);
      }
    });

    this.bot.catch((err) => {
      logger.error("[TelegramAdapter] Unhandled error:", err);
    });

    await this.bot.start({
      onStart: (botInfo) => {
        logger.info(`[TelegramAdapter] Bot @${botInfo.username} started`);
      },
    });
  }

  async stop(): Promise<void> {
    if (this.bot) {
      await this.bot.stop();
      this.bot = null;
    }
  }

  async sendText(
    chatId: string | number,
    text: string,
    options?: SendTextOptions,
  ): Promise<SentMessage> {
    if (!this.bot) {
      throw new Error("Telegram bot not initialized");
    }

    const replyMarkup = options?.replyMarkup;
    const isInlineKeyboard = replyMarkup && "inlineKeyboard" in replyMarkup;

    const message = await this.bot.api.sendMessage(chatId, text, {
      disable_notification: options?.disableNotification,
      reply_markup: replyMarkup as any,
      parse_mode: isInlineKeyboard ? undefined : "Markdown",
    });

    return { messageId: message.message_id };
  }

  async editMessage(
    chatId: string | number,
    messageId: number | string,
    options: EditMessageOptions,
  ): Promise<void> {
    if (!this.bot) {
      throw new Error("Telegram bot not initialized");
    }

    await this.bot.api.editMessageText(chatId, Number(messageId), options.text, {
      parse_mode: options.format === "markdown" ? "Markdown" : undefined,
      reply_markup: options.replyMarkup as any,
    });
  }

  async deleteMessage(chatId: string | number, messageId: number | string): Promise<void> {
    if (!this.bot) {
      throw new Error("Telegram bot not initialized");
    }

    await this.bot.api.deleteMessage(chatId, Number(messageId));
  }

  async answerCallback(callbackData: string, text?: string): Promise<void> {
    if (this.bot) {
      await this.bot.api.answerCallbackQuery(callbackData, { text }).catch(() => {});
    }
  }

  onMessage(handler: (message: IncomingMessage) => void): void {
    this.messageHandler = handler;
  }

  onCallback(handler: (data: string, message: IncomingMessage) => void): void {
    this.callbackHandler = handler;
  }

  async setCommands(commands: BotCommand[]): Promise<void> {
    if (!this.bot) {
      throw new Error("Telegram bot not initialized");
    }

    const telegramCommands = commands.map((cmd) => ({
      command: cmd.name,
      description: cmd.description,
    }));

    await this.bot.api.setMyCommands(telegramCommands);
  }

  private buildIncomingMessage(ctx: Context): IncomingMessage {
    const text = ctx.message?.text || "";
    const isCommand = text.startsWith("/");

    let command = "";
    let args = "";

    if (isCommand) {
      const parts = text.slice(1).split(" ");
      command = parts[0] || "";
      args = parts.slice(1).join(" ");
    }

    return {
      messageId: ctx.message?.message_id || 0,
      text: isCommand ? undefined : text,
      chatId: ctx.chat?.id || 0,
      fromId: ctx.from?.id || 0,
      isCommand,
      command,
      args,
      hasCallbackQuery: !!ctx.callbackQuery,
      callbackData: ctx.callbackQuery?.data,
    };
  }
}
