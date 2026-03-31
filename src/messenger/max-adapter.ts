/* eslint-disable @typescript-eslint/no-explicit-any */
import { Bot } from "@maxhub/max-bot-api";
import {
  type MessengerAdapter,
  type SendTextOptions,
  type EditMessageOptions,
  type SentMessage,
  type IncomingMessage,
  type BotCommand,
} from "./adapter.js";
import { logger } from "../utils/logger.js";

interface MaxMessageContext {
  message: {
    id: string;
    body: {
      text?: string;
      parts?: Array<{ type: string; text?: string }>;
    };
    chat: {
      chatId: number;
      type: string;
    };
    from?: {
      userId?: string;
      peerId?: string;
    };
  };
}

interface MaxCallbackContext {
  callbackQuery: {
    id: string;
    data?: string;
    message?: {
      id: string;
      chat: {
        chatId: number;
      };
    };
    from?: {
      userId?: string;
      peerId?: string;
    };
  };
}

export class MaxAdapter implements MessengerAdapter {
  readonly platformName = "Max";
  private bot: Bot | null = null;
  private messageHandler: ((message: IncomingMessage) => void) | null = null;
  private callbackHandler: ((data: string, message: IncomingMessage) => void) | null = null;
  private token: string;
  private allowedUserId?: string;

  constructor(token: string, allowedUserId?: number) {
    this.token = token;
    this.allowedUserId = allowedUserId?.toString();
  }

  async start(): Promise<void> {
    this.bot = new Bot(this.token);

    this.bot.on("message_created", (ctx: any) => {
      if (this.messageHandler) {
        const incoming = this.buildIncomingMessage(ctx as MaxMessageContext);
        if (this.allowedUserId && incoming.fromId.toString() !== this.allowedUserId) {
          logger.debug(`[MaxAdapter] Ignoring message from unauthorized user: ${incoming.fromId}`);
          return;
        }
        this.messageHandler(incoming);
      }
    });

    this.bot.on("message_callback", (ctx: any) => {
      const callbackCtx = ctx as MaxCallbackContext;
      if (this.callbackHandler && callbackCtx.callbackQuery?.data) {
        const incoming = this.buildCallbackMessage(callbackCtx);
        this.callbackHandler(callbackCtx.callbackQuery.data, incoming);
      }
    });

    this.bot.catch((err) => {
      logger.error("[MaxAdapter] Unhandled error:", err);
    });

    await this.bot.start();
    logger.info("[MaxAdapter] Bot started");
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
      throw new Error("Max bot not initialized");
    }

    const extra: any = {
      disable_link_preview: options?.disableNotification,
    };

    const sentMessage = await this.bot.api.sendMessageToChat(Number(chatId), text, extra);

    return { messageId: sentMessage.body?.mid || Date.now().toString() };
  }

  async editMessage(
    chatId: string | number,
    messageId: number | string,
    options: EditMessageOptions,
  ): Promise<void> {
    if (!this.bot) {
      throw new Error("Max bot not initialized");
    }

    await this.bot.api.editMessage(messageId.toString(), {
      text: options.text,
      format: options.format === "markdown" ? "markdown" : undefined,
    });
  }

  async deleteMessage(chatId: string | number, messageId: number | string): Promise<void> {
    if (!this.bot) {
      throw new Error("Max bot not initialized");
    }

    await this.bot.api.deleteMessage(messageId.toString());
  }

  async answerCallback(callbackData: string, text?: string): Promise<void> {
    if (this.bot) {
      await this.bot.api.answerOnCallback(callbackData, {
        message: { text },
      });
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
      throw new Error("Max bot not initialized");
    }

    await this.bot.api.setMyCommands(
      commands.map((cmd) => ({
        name: cmd.name,
        description: cmd.description,
      })),
    );
  }

  private buildIncomingMessage(ctx: MaxMessageContext): IncomingMessage {
    const text = ctx.message.body.text || "";
    const isCommand = text.startsWith("/");

    let command = "";
    let args = "";

    if (isCommand) {
      const parts = text.slice(1).split(" ");
      command = parts[0] || "";
      args = parts.slice(1).join(" ");
    }

    const fromId = ctx.message.from?.userId || ctx.message.from?.peerId || "0";

    return {
      messageId: ctx.message.id,
      text: isCommand ? undefined : text,
      chatId: ctx.message.chat.chatId,
      fromId,
      isCommand,
      command,
      args,
      hasCallbackQuery: false,
    };
  }

  private buildCallbackMessage(ctx: MaxCallbackContext): IncomingMessage {
    const fromId = ctx.callbackQuery.from?.userId || ctx.callbackQuery.from?.peerId || "0";
    const chatId = ctx.callbackQuery.message?.chat?.chatId || 0;

    return {
      messageId: ctx.callbackQuery.message?.id || "0",
      chatId,
      fromId,
      hasCallbackQuery: true,
    };
  }
}
