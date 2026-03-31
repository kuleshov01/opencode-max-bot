export type MessageFormat = "markdown" | "raw";

export interface SendTextOptions {
  disableNotification?: boolean;
  replyMarkup?: InlineKeyboard | ReplyKeyboard;
}

export interface InlineKeyboardButton {
  text: string;
  callbackData?: string;
  url?: string;
}

export interface InlineKeyboard {
  inlineKeyboard: InlineKeyboardButton[][];
}

export interface ReplyKeyboardButton {
  text: string;
}

export interface ReplyKeyboard {
  keyboard: ReplyKeyboardButton[][];
  resizeKeyboard?: boolean;
  oneTimeKeyboard?: boolean;
}

export interface EditMessageOptions {
  text: string;
  format?: MessageFormat;
  replyMarkup?: InlineKeyboard;
}

export interface SentMessage {
  messageId: number | string;
}

export interface IncomingMessage {
  messageId: number | string;
  text?: string;
  chatId: string | number;
  fromId: string | number;
  isCommand?: boolean;
  command?: string;
  args?: string;
  callbackData?: string;
  hasCallbackQuery?: boolean;
}

export interface MessengerAdapter {
  readonly platformName: string;

  start(): Promise<void>;
  stop(): Promise<void>;

  sendText(
    chatId: string | number,
    text: string,
    options?: SendTextOptions,
  ): Promise<SentMessage>;

  editMessage(
    chatId: string | number,
    messageId: number | string,
    options: EditMessageOptions,
  ): Promise<void>;

  deleteMessage(chatId: string | number, messageId: number | string): Promise<void>;

  answerCallback(callbackData: string, text?: string): Promise<void>;

  onMessage(handler: (message: IncomingMessage) => void): void;
  onCallback(handler: (data: string, message: IncomingMessage) => void): void;

  setCommands(commands: BotCommand[]): Promise<void>;
}

export interface BotCommand {
  name: string;
  description: string;
}

export type MessengerType = "telegram" | "max";

export interface MessengerConfig {
  type: MessengerType;
  token: string;
  allowedUserId?: number;
  proxyUrl?: string;
}
