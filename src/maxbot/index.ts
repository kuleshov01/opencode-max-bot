import { Bot } from "@maxhub/max-bot-api";
import { config } from "../config.js";
import { logger } from "../utils/logger.js";
import { subscribeToEvents } from "../opencode/events.js";
import { summaryAggregator } from "../summary/aggregator.js";
import { getCurrentSession, setCurrentSession, clearSession } from "../session/manager.js";
import { processManager } from "../process/manager.js";
import { t } from "../i18n/index.js";
import { opencodeClient } from "../opencode/client.js";
import { ingestSessionInfoForCache } from "../session/cache-manager.js";
import { getCurrentProject, setCurrentProject } from "../settings/manager.js";
import { getStoredAgent, selectAgent, getAvailableAgents } from "../agent/manager.js";
import { getAgentDisplayName, getAgentEmoji } from "../agent/types.js";
import { getStoredModel, selectModel, getModelSelectionLists } from "../model/manager.js";
import { pinnedMessageManager } from "../pinned/manager.js";
import { keyboardManager } from "../keyboard/manager.js";
import { formatVariantForButton, getAvailableVariants, setCurrentVariant } from "../variant/manager.js";
import { foregroundSessionState } from "../scheduled-task/foreground-state.js";
import { clearAllInteractionState } from "../interaction/cleanup.js";
import { safeBackgroundTask } from "../utils/safe-background-task.js";
import { formatSummary, formatSummaryWithMode, formatToolInfo } from "../summary/formatter.js";
import { renderSubagentCards } from "../summary/subagent-formatter.js";
import { ToolMessageBatcher } from "../summary/tool-message-batcher.js";
import { questionManager } from "../question/manager.js";
import { scheduledTaskRuntime } from "../scheduled-task/runtime.js";
import { listScheduledTasks, addScheduledTask, removeScheduledTask } from "../scheduled-task/store.js";
import { parseTaskSchedule } from "../scheduled-task/schedule-parser.js";
import { stopEventListening } from "../opencode/events.js";
import type { FilePartInput, TextPartInput } from "@opencode-ai/sdk/v2";
import type { ModelInfo } from "../model/types.js";
import type { ScheduledTask, ScheduledCronTask, ScheduledOnceTask } from "../scheduled-task/types.js";
import { createScheduledTaskModel } from "../scheduled-task/types.js";

class MaxApiAdapter {
  constructor(private bot: Bot) {}

  async sendMessage(chatId: number, text: string, options?: any): Promise<{ message_id: string | number }> {
    const msg = await this.bot.api.sendMessageToChat(chatId, text, {
      attachments: options?.reply_markup ? [options.reply_markup] : undefined,
    });
    return { message_id: msg?.body?.mid || "" };
  }

  async editMessageText(chatId: number, messageId: string | number, text: string, options?: any): Promise<void> {
    await this.bot.api.editMessage(String(messageId), {
      text,
      attachments: options?.reply_markup ? [options.reply_markup] : undefined,
    });
  }

  async deleteMessage(chatId: number, messageId: string | number): Promise<void> {
    await this.bot.api.deleteMessage(String(messageId));
  }

  async pinChatMessage(chatId: number, messageId: string | number): Promise<void> {}
  async unpinAllChatMessages(chatId: number): Promise<void> {}
  async unpinChatMessage(chatId: number, messageId: string | number): Promise<void> {}
}

const RESPONSE_STREAM_TEXT_LIMIT = 3800;
const RESPONSE_STREAM_THROTTLE_MS = 200;
const SESSION_RETRY_PREFIX = "\u{1F504}";

let statusPanelMessageId: string | null = null;

function formatTokenCount(count: number): string {
  if (count >= 1000000) return `${(count / 1000000).toFixed(1)}M`;
  if (count >= 1000) return `${Math.round(count / 1000)}K`;
  return count.toString();
}

function buildStatusPanel(): { text: string; keyboard: ReturnType<typeof buildInlineKeyboard> } {
  const agent = getStoredAgent();
  const model = getStoredModel();
  const agentDisplay = getAgentDisplayName(agent);
  const modelDisplay = `${model.providerID}/${model.modelID}`;
  const variantDisplay = formatVariantForButton(model.variant || "default");
  const contextLimit = pinnedMessageManager.getContextLimit();
  const contextInfo = pinnedMessageManager.getContextInfo();
  const contextDisplay = contextInfo
    ? `${formatTokenCount(contextInfo.tokensUsed)}/${formatTokenCount(contextInfo.tokensLimit)} (${Math.round((contextInfo.tokensUsed / contextInfo.tokensLimit) * 100)}%)`
    : contextLimit > 0 ? `0/${formatTokenCount(contextLimit)}` : "—";

  const text = `${agentDisplay} | ${modelDisplay}\n${variantDisplay} | Context: ${contextDisplay}`;

  const keyboard = buildInlineKeyboard([
    [cb(agentDisplay, "panel:agent"), cb(`📊 ${contextDisplay}`, "noop")],
    [cb(`🤖 ${modelDisplay}`, "panel:model"), cb(variantDisplay, "panel:variant")],
  ]);

  return { text, keyboard };
}

async function sendStatusPanel(): Promise<void> {
  try {
    logger.debug("[MaxBot] sendStatusPanel: building panel");
    const { text, keyboard } = buildStatusPanel();
    logger.debug(`[MaxBot] sendStatusPanel: text="${text}"`);
    if (statusPanelMessageId) {
      logger.debug(`[MaxBot] sendStatusPanel: deleting old panel ${statusPanelMessageId}`);
      await deleteMessage(statusPanelMessageId).catch(() => {});
      statusPanelMessageId = null;
    }
    const mid = await sendText(text, keyboard);
    logger.info(`[MaxBot] sendStatusPanel: sent, mid=${mid}`);
    if (mid) statusPanelMessageId = mid;
  } catch (err) {
    logger.error("[MaxBot] Failed to send status panel:", err);
    await sendText("❌ Failed to show panel.").catch(() => {});
  }
}


let botInstance: Bot | null = null;
let chatIdInstance: number | null = null;
let maxApiAdapter: MaxApiAdapter | null = null;

export function getMaxBot(): Bot | null {
  return botInstance;
}

export function getMaxChatId(): number | null {
  return chatIdInstance;
}

export function setMaxChatId(chatId: number | null): void {
  chatIdInstance = chatId;
}

export function getMaxBotToken(): string {
  return config.max.token;
}

export function getMaxAllowedUserId(): number | undefined {
  return config.max.allowedUserId;
}

function cb(text: string, payload: string) {
  return { type: "callback" as const, text, payload };
}

function buildInlineKeyboard(buttons: Array<Array<ReturnType<typeof cb>>>) {
  return {
    type: "inline_keyboard" as const,
    payload: { buttons },
  };
}

function stripMarkdownV2(text: string): string {
  return text.replace(/\\([.!#(|{})\-=+>.])/g, "$1");
}

async function sendText(text: string, keyboard?: ReturnType<typeof buildInlineKeyboard>): Promise<string | null> {
  if (!botInstance || !chatIdInstance) {
    throw new Error("Max bot or chat ID not initialized");
  }
  try {
    const cleanText = stripMarkdownV2(text);
    const msg = await botInstance.api.sendMessageToChat(chatIdInstance, cleanText, {
      attachments: keyboard ? [keyboard] : undefined,
    });
    logger.debug(`[MaxBot] Message sent, mid: ${msg?.body?.mid}`);
    return msg?.body?.mid || null;
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    logger.error(`[MaxBot] Failed to send message: ${errorMsg}`);
    throw err;
  }
}

async function editText(messageId: string, text: string, keyboard?: ReturnType<typeof buildInlineKeyboard>): Promise<void> {
  if (!botInstance) return;
  try {
    await botInstance.api.editMessage(messageId, {
      text: stripMarkdownV2(text),
      attachments: keyboard ? [keyboard] : undefined,
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    if (!errorMsg.includes("not modified")) {
      throw err;
    }
  }
}

async function deleteMessage(messageId: string): Promise<void> {
  if (!botInstance) return;
  await botInstance.api.deleteMessage(messageId).catch(() => {});
}

async function answerCallback(callbackId: string, text?: string): Promise<void> {
  if (!botInstance) return;
  try {
    await botInstance.api.answerOnCallback(callbackId, {
      notification: text,
    });
  } catch (err) {
    logger.debug("[MaxBot] answerCallback error:", err);
  }
}

let renameState: { active: boolean } = { active: false };
let taskCreationState: { step: "idle" | "schedule" | "prompt"; schedule?: string } = { step: "idle" };
let commandExecutionState: { active: boolean; commandName?: string; commandIndex?: number } = { active: false };

async function checkOpenCodeStatus(): Promise<string> {
  try {
    await opencodeClient.global.health();
    const pid = processManager.getPID();
    const uptime = processManager.getUptime();
    const storedModel = getStoredModel();
    const storedAgent = getStoredAgent();
    const currentProject = getCurrentProject();
    const currentSession = getCurrentSession();

    let status = "✅ OpenCode server is running";
    if (pid) status += `\n📍 PID: ${pid}`;
    if (uptime) status += `\n⏱ Uptime: ${Math.floor(uptime / 60000)}min`;
    status += `\n🤖 Agent: ${storedAgent}`;
    status += `\n🧠 Model: ${storedModel.providerID}/${storedModel.modelID}`;
    if (storedModel.variant) status += ` (${storedModel.variant})`;
    if (currentProject) status += `\n📂 Project: ${currentProject.name || currentProject.worktree}`;
    if (currentSession) status += `\n💬 Session: ${currentSession.title || currentSession.id}`;
    return status;
  } catch {
    if (processManager.isRunning()) {
      return "⚠️ OpenCode server is starting...";
    }
    return "❌ OpenCode server is not running. Use /opencode_start to start it.";
  }
}

async function handleProjectsCommand(): Promise<void> {
  try {
    const { getProjects } = await import("../project/manager.js");
    const { syncSessionDirectoryCache } = await import("../session/cache-manager.js");
    await syncSessionDirectoryCache();
    const projects = await getProjects();

    if (projects.length === 0) {
      await sendText(t("projects.empty"));
      return;
    }

    const currentProject = getCurrentProject();
    const buttons: Array<Array<ReturnType<typeof cb>>> = projects.map((p, i) => {
      const isActive = currentProject && (p.id === currentProject.id || p.worktree === currentProject.worktree);
      const folderName = p.worktree.replace(/[\\/]+$/g, "").split(/[\\/]/).filter(Boolean).at(-1) || p.worktree;
      const label = `${i + 1}. ${folderName} [${p.worktree}]`;
      const truncated = label.length > 60 ? `${label.slice(0, 57)}...` : label;
      return [cb(`${isActive ? "✅ " : ""}${truncated}`, `project:${p.id}`)];
    });

    const currentName = currentProject?.name || currentProject?.worktree || null;
    const menuText = currentName
      ? t("projects.select_with_current", { project: currentName })
      : t("projects.select");

    await sendText(menuText, buildInlineKeyboard(buttons));
  } catch (error) {
    logger.error("[MaxBot] Error listing projects:", error);
    await sendText(t("projects.fetch_error"));
  }
}

async function handleSessionsCommand(): Promise<void> {
  try {
    const { data: sessions, error } = await opencodeClient.session.list({ limit: 10 });
    if (error || !sessions || sessions.length === 0) {
      await sendText("No sessions found. Use /new to create one.");
      return;
    }

    const currentSession = getCurrentSession();
    const buttons: Array<Array<ReturnType<typeof cb>>> = sessions.map((s: any, i: number) => {
      const isActive = currentSession && currentSession.id === s.id;
      const status = s.status === "completed" ? "✅" : s.status === "error" ? "❌" : "🔄";
      return [cb(`${isActive ? "👉 " : ""}${status} ${i + 1}. ${s.title || "Untitled"}`, `session:${s.id}:${s.directory || ""}`)];
    });

    await sendText("💬 Select a session:", buildInlineKeyboard(buttons));
  } catch (error) {
    logger.error("[MaxBot] Error listing sessions:", error);
    await sendText("Failed to list sessions.");
  }
}

async function handleNewCommand(title: string): Promise<void> {
  const currentProject = getCurrentProject();
  if (!currentProject) {
    await sendText("❌ No project selected. Use /projects first.");
    return;
  }

  try {
    const { data: session, error } = await opencodeClient.session.create({
      title: title || "Untitled",
      directory: currentProject.worktree,
    });

    if (error || !session) {
      await sendText("❌ Failed to create session.");
      return;
    }

    const sessionInfo = { id: session.id, title: session.title, directory: currentProject.worktree };
    setCurrentSession(sessionInfo);
    await ingestSessionInfoForCache(session);
    summaryAggregator.setSession(session.id);

    if (botInstance && chatIdInstance) {
      if (!maxApiAdapter) maxApiAdapter = new MaxApiAdapter(botInstance);
      pinnedMessageManager.initialize(maxApiAdapter as any, chatIdInstance);
      keyboardManager.initialize(maxApiAdapter as any, chatIdInstance);
    }

    try {
      await pinnedMessageManager.onSessionChange(session.id, session.title || "Untitled");
    } catch (err) {
      logger.debug("[MaxBot] Error creating pinned message:", err);
    }

    const currentAgent = getStoredAgent();
    const currentModel = getStoredModel();
    const contextLimit = pinnedMessageManager.getContextLimit();
    keyboardManager.updateContext(0, contextLimit);
    const variantName = formatVariantForButton(currentModel.variant || "default");

    await sendText(`✅ New session: ${session.title || "Untitled"}`);
  } catch (err) {
    logger.error("[MaxBot] Error creating session:", err);
    await sendText("❌ Failed to create session.");
  }
}

async function handleAbortCommand(): Promise<void> {
  const currentSession = getCurrentSession();
  if (!currentSession) {
    await sendText("No active session to abort.");
    return;
  }

  try {
    const { error } = await opencodeClient.session.abort({ sessionID: currentSession.id });
    if (error) {
      await sendText("❌ Failed to abort session.");
      return;
    }
    foregroundSessionState.markIdle(currentSession.id);
    await sendText("✅ Session aborted.");
  } catch (err) {
    logger.error("[MaxBot] Error aborting session:", err);
    await sendText("❌ Failed to abort session.");
  }
}

async function doRename(title: string): Promise<void> {
  const currentSession = getCurrentSession();
  if (!currentSession) {
    await sendText("No active session.");
    return;
  }

  try {
    await opencodeClient.session.update({
      sessionID: currentSession.id,
      title,
    });
    setCurrentSession({ ...currentSession, title });
    await sendText(`✅ Session renamed to: ${title}`);
  } catch (err) {
    logger.error("[MaxBot] Error renaming session:", err);
    await sendText("❌ Failed to rename session.");
  }
  renameState = { active: false };
}

async function handleTaskCommand(): Promise<void> {
  taskCreationState = { step: "schedule" };
  await sendText(
    "⏰ Create a scheduled task.\n\nEnter schedule (e.g., 'every day at 9am', 'every 30 min'):",
    buildInlineKeyboard([[cb("❌ Cancel", "task:cancel")]]),
  );
}

async function handleTaskListCommand(): Promise<void> {
  try {
    const tasks = listScheduledTasks();
    if (!tasks || tasks.length === 0) {
      await sendText("📋 No scheduled tasks. Use /task to create one.");
      return;
    }

    const buttons: Array<Array<ReturnType<typeof cb>>> = tasks.map((task: any) => [
      cb(`📌 ${(task.prompt || "Task").slice(0, 40)}`, `tasklist:open:${task.id}`),
    ]);

    await sendText("📋 Scheduled tasks:", buildInlineKeyboard(buttons));
  } catch (err) {
    logger.error("[MaxBot] Error listing tasks:", err);
    await sendText("❌ Failed to list tasks.");
  }
}

async function handleAgentMenu(): Promise<void> {
  try {
    const agents = await getAvailableAgents();
    if (agents.length === 0) {
      await sendText("No agents available.");
      return;
    }

    const storedAgent = getStoredAgent();
    const buttons: Array<Array<ReturnType<typeof cb>>> = agents.map((a) => {
      const emoji = getAgentEmoji(a.name);
      const isActive = a.name === storedAgent;
      const label = isActive
        ? `✅ ${emoji} ${a.name.toUpperCase()}`
        : `${emoji} ${a.name.charAt(0).toUpperCase() + a.name.slice(1)}`;
      return [cb(label, `agent:${a.name}`)];
    });

    const displayName = getAgentDisplayName(storedAgent);
    await sendText(`🛠 Select agent:\nCurrent: ${displayName}`, buildInlineKeyboard(buttons));
  } catch (err) {
    logger.error("[MaxBot] Error loading agents:", err);
    await sendText("❌ Failed to load agents.");
  }
}

async function handleModelMenu(): Promise<void> {
  try {
    const storedModel = getStoredModel();
    const modelLists = await getModelSelectionLists();
    const buttons: Array<Array<ReturnType<typeof cb>>> = [];

    for (const model of modelLists.favorites) {
      const isActive = storedModel.providerID === model.providerID && storedModel.modelID === model.modelID;
      buttons.push([cb(`${isActive ? "✅ " : ""}⭐ ${model.providerID}/${model.modelID}`, `model:${model.providerID}:${model.modelID}`)]);
    }

    for (const model of modelLists.recent) {
      const isActive = storedModel.providerID === model.providerID && storedModel.modelID === model.modelID;
      buttons.push([cb(`${isActive ? "✅ " : ""}🕘 ${model.providerID}/${model.modelID}`, `model:${model.providerID}:${model.modelID}`)]);
    }

    if (buttons.length === 0) {
      await sendText("No models available.");
      return;
    }

    await sendText("🤖 Select model:", buildInlineKeyboard(buttons));
  } catch (err) {
    logger.error("[MaxBot] Error loading models:", err);
    await sendText("❌ Failed to load models.");
  }
}

async function handleVariantMenu(): Promise<void> {
  try {
    const storedModel = getStoredModel();
    const variants = await getAvailableVariants(storedModel.providerID, storedModel.modelID);
    const buttons: Array<Array<ReturnType<typeof cb>>> = variants.map((v: any) => {
      const isActive = storedModel.variant === v.id;
      return [cb(`${isActive ? "✅ " : ""}${formatVariantForButton(v.id)}`, `variant:${v.id}`)];
    });

    if (buttons.length === 0) {
      await sendText("No variants available.");
      return;
    }

    await sendText("💡 Select variant:", buildInlineKeyboard(buttons));
  } catch (err) {
    logger.error("[MaxBot] Error loading variants:", err);
    await sendText("❌ Failed to load variants.");
  }
}

async function handleCommandsCommand(): Promise<void> {
  const currentProject = getCurrentProject();
  if (!currentProject) {
    await sendText("❌ No project selected.");
    return;
  }

  try {
    const { data: commands, error } = await opencodeClient.command.list({
      directory: currentProject.worktree,
    });
    if (error || !commands || commands.length === 0) {
      await sendText("No commands found in this project.");
      return;
    }

    const buttons: Array<Array<ReturnType<typeof cb>>> = commands.map((c: any, i: number) => {
      return [cb(`⚡ ${c.name || `Command ${i + 1}`}`, `commands:select:${i}`)];
    });

    await sendText("🔧 Project commands:", buildInlineKeyboard(buttons));
  } catch (err) {
    logger.error("[MaxBot] Error listing commands:", err);
    await sendText("❌ Failed to list commands.");
  }
}

async function processUserPrompt(text: string, fileParts: FilePartInput[] = []): Promise<boolean> {
  const currentProject = getCurrentProject();
  if (!currentProject) {
    await sendText(t("bot.project_not_selected"));
    return false;
  }

  let currentSession = getCurrentSession();

  if (currentSession && currentSession.directory !== currentProject.worktree) {
    logger.warn("[MaxBot] Session/project mismatch.");
    stopEventListening();
    summaryAggregator.clear();
    foregroundSessionState.clearAll("session_mismatch_reset");
    clearAllInteractionState("session_mismatch_reset");
    clearSession();
    await sendText(t("bot.session_reset_project_mismatch"));
    return false;
  }

  if (!currentSession) {
    await sendText(t("bot.creating_session"));
    const { data: session, error } = await opencodeClient.session.create({
      directory: currentProject.worktree,
    });
    if (error || !session) {
      await sendText(t("bot.create_session_error"));
      return false;
    }
    currentSession = { id: session.id, title: session.title, directory: currentProject.worktree };
    setCurrentSession(currentSession);
    await ingestSessionInfoForCache(session);
    await sendText(`✅ Session created: ${session.title || "Untitled"}`);
  }

  await ensureEventSubscription(currentSession.directory);
  summaryAggregator.setSession(currentSession.id);

  try {
    const parts: Array<TextPartInput | FilePartInput> = [];
    if (text.trim().length > 0) parts.push({ type: "text", text });
    parts.push(...fileParts);
    if (parts.length === 0) return false;

    const promptOptions: any = {
      sessionID: currentSession.id,
      directory: currentSession.directory,
      parts,
      agent: getStoredAgent(),
    };
    const storedModel = getStoredModel();
    if (storedModel.providerID && storedModel.modelID) {
      promptOptions.model = { providerID: storedModel.providerID, modelID: storedModel.modelID };
      if (storedModel.variant) promptOptions.variant = storedModel.variant;
    }

    const sessionId = currentSession.id;
    foregroundSessionState.markBusy(sessionId);
    safeBackgroundTask({
      taskName: "max.session.prompt",
      task: () => opencodeClient.session.prompt(promptOptions),
      onSuccess: ({ error }) => {
        if (error) {
          foregroundSessionState.markIdle(sessionId);
          logger.error("[MaxBot] session.prompt error:", error);
          void sendText(t("bot.prompt_send_error")).catch(() => {});
        }
      },
      onError: (error) => {
        foregroundSessionState.markIdle(sessionId);
        logger.error("[MaxBot] session.prompt failed:", error);
        void sendText(t("bot.prompt_send_error")).catch(() => {});
      },
    });
    return true;
  } catch (err) {
    foregroundSessionState.markIdle(currentSession.id);
    logger.error("[MaxBot] Error in prompt handler:", err);
    await sendText(t("error.generic"));
    return false;
  }
}

async function handleCallback(callbackData: string, callbackId: string, menuMessageId?: string): Promise<void> {
  logger.info(`[MaxBot] Handling callback: ${callbackData}`);

  if (callbackData === "noop") {
    await answerCallback(callbackId);
    return;
  }

  if (callbackData.startsWith("project:")) {
    const projectId = callbackData.slice("project:".length);
    try {
      const { getProjectById } = await import("../project/manager.js");
      const project = await getProjectById(projectId);
      setCurrentProject(project);
      clearSession();
      summaryAggregator.clear();
      clearAllInteractionState("project_switched");
      if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});
      await sendText(t("projects.selected", { project: project.name || project.worktree }));
    } catch (err) {
      logger.error("[MaxBot] Error selecting project:", err);
      await sendText(t("projects.select_error"));
    }
    await answerCallback(callbackId);
    return;
  }

  if (callbackData.startsWith("session:")) {
    const parts = callbackData.slice("session:".length).split(":");
    const sessionId = parts[0];
    const directory = parts.slice(1).join(":") || "";
    const dir = directory || getCurrentProject()?.worktree || "";

    try {
      let sessionTitle = "Untitled";
      if (dir) {
        try {
          const { data: sessions } = await opencodeClient.session.list({ limit: 50 });
          const found = (sessions || []).find((s: any) => s.id === sessionId);
          if (found?.title) sessionTitle = found.title;
        } catch {}
      }

      setCurrentSession({
        id: sessionId,
        title: sessionTitle,
        directory: dir,
      });

      if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});

      const loadingMessageId = await sendText(t("sessions.loading_context"));

      if (botInstance && chatIdInstance) {
        if (!maxApiAdapter) maxApiAdapter = new MaxApiAdapter(botInstance);
        pinnedMessageManager.initialize(maxApiAdapter as any, chatIdInstance);
        keyboardManager.initialize(maxApiAdapter as any, chatIdInstance);
      }

      try {
        await pinnedMessageManager.onSessionChange(sessionId, sessionTitle);
        await pinnedMessageManager.loadContextFromHistory(sessionId, dir);
      } catch (err) {
        logger.debug("[MaxBot] Pinned init error:", err);
      }

      if (loadingMessageId) {
        await deleteMessage(loadingMessageId).catch(() => {});
      }

      const currentAgent = getStoredAgent();
      const currentModel = getStoredModel();
      const contextLimit = pinnedMessageManager.getContextLimit();
      keyboardManager.updateContext(0, contextLimit);

      await sendText(
        t("sessions.selected", { title: sessionTitle }),
      );

      safeBackgroundTask({
        taskName: "max.sessionPreview",
        task: async () => {
          if (!dir) return;
          try {
            const { data: messages } = await opencodeClient.session.messages({
              sessionID: sessionId,
              directory: dir,
              limit: 6,
            });
            if (!messages || messages.length === 0) return;
            const lines: string[] = [t("sessions.preview.title")];
            for (const m of messages) {
              const role = (m as any).info?.role;
              if (role !== "user" && role !== "assistant") continue;
              if (role === "assistant" && (m as any).info?.summary) continue;
              const textParts = ((m as any).parts || [])
                .filter((p: any) => p.type === "text" && p.text)
                .map((p: any) => p.text as string);
              const text = textParts.join("").trim();
              if (!text) continue;
              const label = role === "user" ? t("sessions.preview.you") : t("sessions.preview.agent");
              const truncated = text.length > 420 ? `${text.slice(0, 417)}...` : text;
              lines.push(`${label} ${truncated}`);
            }
            if (lines.length > 1) {
              await sendText(lines.join("\n\n").slice(0, 4000));
            }
          } catch (err) {
            logger.debug("[MaxBot] Preview error:", err);
          }
        },
      });

      if (dir) {
        await ensureEventSubscription(dir);
        summaryAggregator.setSession(sessionId);
      }
    } catch (err) {
      logger.error("[MaxBot] Error selecting session:", err);
      await sendText(t("sessions.select_error"));
    }
    await answerCallback(callbackId);
    return;
  }

  if (callbackData.startsWith("agent:")) {
    const agentName = callbackData.slice("agent:".length);
    selectAgent(agentName);
    if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});
    await sendText(`✅ Agent: ${getAgentDisplayName(agentName)}`);
    await sendStatusPanel();
    await answerCallback(callbackId);
    return;
  }

  if (callbackData === "panel:agent") {
    await handleAgentMenu();
    await answerCallback(callbackId);
    return;
  }

  if (callbackData === "panel:model") {
    await handleModelMenu();
    await answerCallback(callbackId);
    return;
  }

  if (callbackData === "panel:variant") {
    await handleVariantMenu();
    await answerCallback(callbackId);
    return;
  }

  if (callbackData.startsWith("model:")) {
    const modelParts = callbackData.slice("model:".length).split(":");
    const providerID = modelParts[0];
    const modelID = modelParts.slice(1).join(":");
    const modelInfo: ModelInfo = { providerID, modelID };
    selectModel(modelInfo);
    if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});
    await sendText(`✅ Model: ${providerID}/${modelID}`);
    await sendStatusPanel();
    await answerCallback(callbackId);
    return;
  }

  if (callbackData.startsWith("variant:")) {
    const variantId = callbackData.slice("variant:".length);
    setCurrentVariant(variantId);
    if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});
    await sendText(`✅ Variant: ${formatVariantForButton(variantId)}`);
    await sendStatusPanel();
    await answerCallback(callbackId);
    return;
  }

  if (callbackData.startsWith("rename:")) {
    const action = callbackData.slice("rename:".length);
    if (action === "cancel") {
      renameState = { active: false };
      if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});
      await sendText("❌ Rename cancelled.");
    }
    await answerCallback(callbackId);
    return;
  }

  if (callbackData.startsWith("task:")) {
    const action = callbackData.slice("task:".length);
    if (action === "cancel") {
      taskCreationState = { step: "idle" };
      if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});
      await sendText("❌ Task creation cancelled.");
    }
    await answerCallback(callbackId);
    return;
  }

  if (callbackData.startsWith("tasklist:")) {
    const action = callbackData.slice("tasklist:".length);
    if (action.startsWith("open:")) {
      const taskId = action.slice("open:".length);
      const tasks = listScheduledTasks();
      const task = tasks.find((t: any) => t.id === taskId);
      if (task) {
        if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});
        await sendText(
          `📌 Task details:\n\nPrompt: ${task.prompt}\nNext run: ${task.nextRunAt ? new Date(task.nextRunAt).toISOString() : "N/A"}`,
          buildInlineKeyboard([
            [cb("🗑 Delete", `tasklist:delete:${taskId}`)],
            [cb("❌ Close", "tasklist:cancel")],
          ]),
        );
      }
    } else if (action.startsWith("delete:")) {
      const taskId = action.slice("delete:".length);
      await removeScheduledTask(taskId);
      scheduledTaskRuntime.removeTask(taskId);
      if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});
      await sendText("✅ Task deleted.");
    } else if (action === "cancel") {
      if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});
    }
    await answerCallback(callbackId);
    return;
  }

  if (callbackData.startsWith("commands:")) {
    const action = callbackData.slice("commands:".length);
    if (action.startsWith("select:")) {
      const index = parseInt(action.slice("select:".length), 10);
      commandExecutionState = { active: true, commandIndex: index };

      const currentProject = getCurrentProject();
      if (!currentProject) {
        await sendText("❌ No project selected.");
        await answerCallback(callbackId);
        return;
      }

      const { data: commands } = await opencodeClient.command.list({
        directory: currentProject.worktree,
      });
      const cmds = commands || [];
      const cmd = cmds[index];
      if (cmd) {
        commandExecutionState.commandName = cmd.name;
        if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});
        await sendText(
          `⚡ ${cmd.name}\n\nExecute this command?`,
          buildInlineKeyboard([
            [cb("▶️ Execute", "commands:execute")],
            [cb("❌ Cancel", "commands:cancel")],
          ]),
        );
      }
    } else if (action === "execute") {
      const currentProject = getCurrentProject();
      const currentSession = getCurrentSession();
      if (currentProject && currentSession && commandExecutionState.commandName) {
        try {
          foregroundSessionState.markBusy(currentSession.id);
          await opencodeClient.session.command({
            sessionID: currentSession.id,
            directory: currentProject.worktree,
            command: commandExecutionState.commandName,
          });
          if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});
          await sendText(`▶️ Executing: ${commandExecutionState.commandName}`);
        } catch (err) {
          logger.error("[MaxBot] Error executing command:", err);
          await sendText("❌ Failed to execute command.");
        }
      }
      commandExecutionState = { active: false };
    } else if (action === "cancel") {
      commandExecutionState = { active: false };
      if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});
    }
    await answerCallback(callbackId);
    return;
  }

  if (callbackData.startsWith("permission:")) {
    const action = callbackData.slice("permission:".length);
    if (pendingPermissionRequest) {
      try {
        const reply = action === "once" ? "once" as const : action === "always" ? "always" as const : "reject" as const;
        await opencodeClient.permission.reply({
          requestID: pendingPermissionRequest.id,
          reply,
        });
        if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});
        await sendText(action === "reject" ? "❌ Permission denied." : "✅ Permission granted.");
      } catch (err) {
        logger.error("[MaxBot] Error replying to permission:", err);
      }
      clearAllInteractionState("permission_resolved");
    }
    await answerCallback(callbackId);
    return;
  }

  if (callbackData.startsWith("question:")) {
    const action = callbackData.slice("question:".length);
    if (action.startsWith("select:")) {
      const [, qIdx, oIdx] = action.split(":").map(Number);
      questionManager.selectOption(qIdx, oIdx);
    } else if (action.startsWith("submit:")) {
      const qIdx = parseInt(action.split(":")[1], 10);
      const selectedOpts = questionManager.getSelectedOptions(qIdx);
      const currentQuestion = questionManager.getCurrentQuestion();
      const allAnswers: string[][] = [];
      if (currentQuestion) {
        const options = currentQuestion.options || [];
        const answerLabels = Array.from(selectedOpts).map((oi: number) => options[oi]?.label || "");
        allAnswers.push(answerLabels);
      }
      const reqId = questionManager.getRequestID();
      if (reqId) {
        await opencodeClient.question.reply({
          requestID: reqId,
          answers: allAnswers,
        });
      }
      clearAllInteractionState("question_submitted");
      if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});
      await sendText("✅ Answer submitted.");
    } else if (action.startsWith("cancel:")) {
      const reqId = questionManager.getRequestID();
      if (reqId) {
        await opencodeClient.question.reject({ requestID: reqId });
      }
      clearAllInteractionState("question_cancelled");
      if (menuMessageId) await deleteMessage(menuMessageId).catch(() => {});
      await sendText("❌ Question cancelled.");
    }
    await answerCallback(callbackId);
    return;
  }

  await answerCallback(callbackId, "Unknown action");
}

const toolMessageBatcher = new ToolMessageBatcher({
  sendText: async (sessionId, text) => {
    if (!botInstance || !chatIdInstance) return;
    const currentSession = getCurrentSession();
    if (!currentSession || currentSession.id !== sessionId) return;
    await botInstance.api.sendMessageToChat(chatIdInstance, stripMarkdownV2(text));
  },
  sendFile: async (sessionId, fileData) => {
    if (!botInstance || !chatIdInstance) return;
    const currentSession = getCurrentSession();
    if (!currentSession || currentSession.id !== sessionId) return;
    const content = fileData.buffer.toString("utf-8");
    const truncated = content.length > 3500 ? `${content.slice(0, 3497)}...` : content;
    await botInstance.api.sendMessageToChat(chatIdInstance, stripMarkdownV2(`📄 ${fileData.filename}\n\`\`\`\n${truncated}\n\`\`\``));
  },
});

function prepareStreamingPayload(messageText: string) {
  const parts = formatSummaryWithMode(
    messageText,
    config.bot.messageFormatMode,
    RESPONSE_STREAM_TEXT_LIMIT,
  );
  if (parts.length === 0) return null;
  return { parts };
}

let streamingMessageIds: Map<string, string[]> = new Map();
let streamingTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
let streamingBuffers: Map<string, { text: string; messageIds: string[] }> = new Map();
let toolCallMessageIds: Map<string, string[]> = new Map();

async function streamSendText(sessionId: string, text: string): Promise<string | null> {
  if (!botInstance || !chatIdInstance) return null;
  const msg = await botInstance.api.sendMessageToChat(chatIdInstance, stripMarkdownV2(text));
  const mid = msg?.body?.mid;
  if (mid) {
    const ids = streamingMessageIds.get(sessionId) || [];
    ids.push(mid);
    streamingMessageIds.set(sessionId, ids);
  }
  return mid;
}

async function streamEditText(messageId: string, text: string): Promise<void> {
  if (!botInstance) return;
  await botInstance.api.editMessage(messageId, { text: stripMarkdownV2(text) }).catch(() => {});
}

function enqueueStream(sessionId: string, messageId: string, payload: ReturnType<typeof prepareStreamingPayload>) {
  if (!payload || !botInstance || !chatIdInstance) return;
  const currentSession = getCurrentSession();
  if (!currentSession || currentSession.id !== sessionId) return;

  const key = `${sessionId}:${messageId}`;
  const newText = payload.parts.map((p: any) => p.text).join("\n");
  const existing = streamingBuffers.get(key);

  if (!existing) {
    streamingBuffers.set(key, { text: newText, messageIds: [] });
  } else {
    existing.text = newText;
  }

  if (streamingTimers.has(key)) return;

  const timer = setTimeout(async () => {
    streamingTimers.delete(key);
    const buf = streamingBuffers.get(key);
    if (!buf) return;

    try {
      if (buf.messageIds.length === 0) {
        const mid = await streamSendText(sessionId, buf.text);
        if (mid) buf.messageIds.push(mid);
      } else {
        await streamEditText(buf.messageIds[0], buf.text);
      }
    } catch (err) {
      logger.debug("[MaxBot] Stream update error:", err);
    }
  }, RESPONSE_STREAM_THROTTLE_MS);

  streamingTimers.set(key, timer);
}

async function enqueueToolCall(sessionId: string, text: string) {
  if (!botInstance || !chatIdInstance) return;
  const currentSession = getCurrentSession();
  if (!currentSession || currentSession.id !== sessionId) return;

  const ids = toolCallMessageIds.get(sessionId) || [];
  if (ids.length === 0) {
    const mid = await streamSendText(sessionId, text);
    if (mid) {
      ids.push(mid);
      toolCallMessageIds.set(sessionId, ids);
    }
  } else {
    await streamEditText(ids[0], text).catch(() => {});
  }
}

let pendingPermissionRequest: any = null;

async function ensureEventSubscription(directory: string): Promise<void> {
  if (!directory) return;

  summaryAggregator.setOnPartial((sessionId, messageId, messageText) => {
    if (!botInstance || !chatIdInstance) return;
    const currentSession = getCurrentSession();
    if (!currentSession || currentSession.id !== sessionId) return;
    const payload = prepareStreamingPayload(messageText);
    if (payload) enqueueStream(sessionId, messageId, payload);
  });

  summaryAggregator.setOnComplete(async (sessionId, messageId, messageText) => {
    if (!botInstance || !chatIdInstance) {
      foregroundSessionState.markIdle(sessionId);
      return;
    }
    const currentSession = getCurrentSession();
    if (!currentSession || currentSession.id !== sessionId) {
      foregroundSessionState.markIdle(sessionId);
      return;
    }

    try {
      const streamKey = `${sessionId}:${messageId}`;
      const timer = streamingTimers.get(streamKey);
      if (timer) { clearTimeout(timer); streamingTimers.delete(streamKey); }
      streamingBuffers.delete(streamKey);

      for (const mid of streamingMessageIds.get(sessionId) || []) {
        await deleteMessage(mid);
      }
      streamingMessageIds.delete(sessionId);

      for (const mid of toolCallMessageIds.get(sessionId) || []) {
        await deleteMessage(mid);
      }
      toolCallMessageIds.delete(sessionId);

      await toolMessageBatcher.flushSession(sessionId, "completed");

      const formatted = formatSummary(messageText);
      for (const part of formatted) {
        if (part) await sendText(part);
      }
    } catch (err) {
      logger.error("[MaxBot] onComplete error:", err);
    } finally {
      foregroundSessionState.markIdle(sessionId);
      await sendStatusPanel().catch(() => {});
    }
  });

  summaryAggregator.setOnTool(async (toolInfo) => {
    if (!botInstance || !chatIdInstance) return;
    const currentSession = getCurrentSession();
    if (!currentSession || currentSession.id !== toolInfo.sessionId) return;
    if (config.bot.hideToolCallMessages || toolInfo.hasFileAttachment || toolInfo.tool === "task") return;
    const message = formatToolInfo(toolInfo);
    if (message) await enqueueToolCall(toolInfo.sessionId, message);
  });

  summaryAggregator.setOnSubagent(async (sessionId, subagents) => {
    if (!botInstance || !chatIdInstance) return;
    if (config.bot.hideToolCallMessages) return;
    const currentSession = getCurrentSession();
    if (!currentSession || currentSession.id !== sessionId) return;
    const rendered = await renderSubagentCards(subagents);
    if (rendered) await enqueueToolCall(sessionId, rendered);
  });

  summaryAggregator.setOnToolFile(async (fileInfo) => {
    if (!botInstance || !chatIdInstance) return;
    const currentSession = getCurrentSession();
    if (!currentSession || currentSession.id !== fileInfo.sessionId) return;
    toolMessageBatcher.enqueueFile(fileInfo.sessionId, fileInfo.fileData);
  });

  summaryAggregator.setOnQuestion(async (questions, requestID) => {
    if (!botInstance || !chatIdInstance) return;
    if (questionManager.isActive()) clearAllInteractionState("question_replaced");

    questionManager.startQuestions(questions, requestID);
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const buttons: Array<Array<ReturnType<typeof cb>>> = (q.options || []).map(
        (opt: any, oi: number) => [cb(opt.label || opt.description || `Option ${oi + 1}`, `question:select:${i}:${oi}`)],
      );
      buttons.push([cb("✅ Submit", `question:submit:${i}`)]);
      buttons.push([cb("❌ Cancel", `question:cancel:${i}`)]);
      await sendText(`❓ ${q.question || q.header}`, buildInlineKeyboard(buttons));
    }
  });

  summaryAggregator.setOnPermission(async (request) => {
    if (!botInstance || !chatIdInstance) return;
    pendingPermissionRequest = request;
    const permText = `🔐 Permission: ${request.permission}${request.patterns?.length ? `\n${request.patterns.join(", ")}` : ""}`;
    await sendText(permText, buildInlineKeyboard([
      [cb("✅ Allow", "permission:once"), cb("✅ Always", "permission:always")],
      [cb("❌ Reject", "permission:reject")],
    ]));
  });

  summaryAggregator.setOnThinking(async (sessionId) => {
    if (!botInstance || !chatIdInstance) return;
    const currentSession = getCurrentSession();
    if (!currentSession || currentSession.id !== sessionId) return;
    if (!config.bot.hideThinkingMessages) await sendText("🤔 Thinking...");
  });

  summaryAggregator.setOnSessionError(async (sessionId, message) => {
    if (!botInstance || !chatIdInstance) { foregroundSessionState.markIdle(sessionId); return; }
    const currentSession = getCurrentSession();
    if (!currentSession || currentSession.id !== sessionId) { foregroundSessionState.markIdle(sessionId); return; }

    streamingMessageIds.delete(sessionId);
    toolCallMessageIds.delete(sessionId);
    await toolMessageBatcher.flushSession(sessionId, "error");

    const msg = message.trim() || t("common.unknown_error");
    await sendText(t("bot.session_error", { message: msg.length > 3500 ? `${msg.slice(0, 3497)}...` : msg }));
    foregroundSessionState.markIdle(sessionId);
  });

  summaryAggregator.setOnSessionRetry(async ({ sessionId, message }) => {
    if (!botInstance || !chatIdInstance) return;
    const currentSession = getCurrentSession();
    if (!currentSession || currentSession.id !== sessionId) return;
    const msg = message.trim() || t("common.unknown_error");
    await enqueueToolCall(sessionId, `${SESSION_RETRY_PREFIX} ${msg}`);
  });

  summaryAggregator.setTypingIndicatorEnabled(true);

  subscribeToEvents(directory, (event) => {
    summaryAggregator.processEvent(event);
  }).catch((err) => {
    logger.error("[MaxBot] Event subscription failed:", err);
  });
}

export function createMaxBotInstance(): Bot {
  if (botInstance) return botInstance;

  botInstance = new Bot(config.max.token, {
    clientOptions: { baseUrl: "https://platform-api.max.ru" },
  });

  botInstance.catch((err, ctx) => {
    logger.error("[MaxBot] Unhandled error:", err);
  });

  botInstance.on("message_created", async (ctx: any) => {
    try {
      const update = ctx.update;
      const msg = update?.message || ctx.message;
      if (!msg) {
        logger.debug("[MaxBot] message_created: no msg, skipping");
        return;
      }

      const text = msg.body?.text || "";
      const sender = msg.sender;
      const userId = sender?.user_id;
      const chatId = msg.recipient?.chat_id;

      if (!chatId) {
        logger.debug("[MaxBot] message_created: no chatId, skipping");
        return;
      }
      setMaxChatId(chatId);

      if (botInstance && !maxApiAdapter) {
        maxApiAdapter = new MaxApiAdapter(botInstance);
      }
      if (maxApiAdapter) {
        pinnedMessageManager.initialize(maxApiAdapter as any, chatId);
        keyboardManager.initialize(maxApiAdapter as any, chatId);
      }

      if (!text) {
        logger.debug("[MaxBot] message_created: no text, skipping");
        return;
      }

      if (config.max.allowedUserId && Number(userId) !== config.max.allowedUserId) {
        logger.debug(`[MaxBot] message_created: userId ${userId} not allowed`);
        return;
      }

      logger.info(`[MaxBot] chat=${chatId} user=${userId} text="${text.slice(0, 80)}"`);

      if (!text.startsWith("/")) {
        if (renameState.active) {
          renameState = { active: false };
          await doRename(text);
          return;
        }

        if (taskCreationState.step === "schedule") {
          const parsed = await parseTaskSchedule(text, getCurrentProject()?.worktree || "");
          if (!parsed) {
            await sendText("❌ Could not parse schedule.", buildInlineKeyboard([[cb("❌ Cancel", "task:cancel")]]));
            return;
          }
          taskCreationState = { step: "prompt", schedule: text };
          await sendText("📝 Enter the task prompt:", buildInlineKeyboard([[cb("❌ Cancel", "task:cancel")]]));
          return;
        }

        if (taskCreationState.step === "prompt") {
          const schedule = taskCreationState.schedule || "";
          taskCreationState = { step: "schedule" };

          try {
            const parsed = await parseTaskSchedule(schedule, getCurrentProject()?.worktree || "");
            const storedModel = getStoredModel();
            const currentProject = getCurrentProject();
            const now = new Date().toISOString();
            const baseTask = {
              id: `task_${Date.now()}`,
              projectId: currentProject?.id || "",
              projectWorktree: currentProject?.worktree || "",
              model: createScheduledTaskModel(storedModel),
              scheduleText: schedule,
              scheduleSummary: parsed.summary,
              timezone: parsed.timezone,
              prompt: text,
              createdAt: now,
              nextRunAt: parsed.nextRunAt,
              lastRunAt: null as string | null,
              runCount: 0,
              lastStatus: "idle" as const,
              lastError: null as string | null,
            };

            let task: ScheduledTask;
            if (parsed.kind === "cron") {
              task = { ...baseTask, kind: "cron" as const, cron: parsed.cron };
            } else {
              task = { ...baseTask, kind: "once" as const, runAt: parsed.runAt };
            }

            await addScheduledTask(task);
            scheduledTaskRuntime.registerTask(task);
            await sendText(`✅ Task created!\nPrompt: ${text}\nSchedule: ${schedule}`);
          } catch (err) {
            logger.error("[MaxBot] Error creating task:", err);
            await sendText("❌ Failed to create task.");
          }
          return;
        }

        await processUserPrompt(text);
        return;
      }

      const parts = text.slice(1).split(" ");
      const command = parts[0]?.toLowerCase() || "";
      const args = parts.slice(1).join(" ");

      logger.info(`[MaxBot] Parsed command="${command}" args="${args.slice(0, 40)}"`);

      switch (command) {
        case "start":
          await sendText(
            "👋 Welcome to OpenCode Bot!\n\n" +
            "/help - Show help\n/status - Check status\n/projects - Select project\n" +
            "/sessions - Switch session\n/new [title] - New session\n/abort - Abort session\n" +
            "/rename [name] - Rename session\n/task - Scheduled task\n/tasklist - List tasks\n" +
            "/commands - Project commands\n/agent - Select agent\n/model - Select model\n" +
            "/variant - Select variant\n/opencode_start - Start server\n/opencode_stop - Stop server",
          );
          break;
        case "help":
          await sendText(
            "📖 Commands:\n\n" +
            "/status /projects /sessions /new /abort /rename /task /tasklist\n" +
            "/commands /agent /model /variant /opencode_start /opencode_stop\n\n" +
            "Just send any message to chat with OpenCode!",
          );
          break;
        case "status": await sendText(await checkOpenCodeStatus()); break;
        case "projects": await handleProjectsCommand(); break;
        case "sessions": await handleSessionsCommand(); break;
        case "new": await handleNewCommand(args); break;
        case "abort": await handleAbortCommand(); break;
        case "rename":
          if (!args) {
            renameState = { active: true };
            await sendText("📝 Enter new session name:", buildInlineKeyboard([[cb("❌ Cancel", "rename:cancel")]]));
          } else {
            await doRename(args);
          }
          break;
        case "task": await handleTaskCommand(); break;
        case "tasklist": await handleTaskListCommand(); break;
        case "commands": await handleCommandsCommand(); break;
        case "agent": await handleAgentMenu(); break;
        case "model": await handleModelMenu(); break;
        case "variant": await handleVariantMenu(); break;
        case "panel":
          logger.info("[MaxBot] /panel command received");
          await sendStatusPanel();
          break;
        case "opencode_start":
          if (processManager.isRunning()) { await sendText("⚠️ Already running."); break; }
          await sendText("🚀 Starting...");
          try {
            await processManager.start();
            await sendText("✅ OpenCode server started!");
          } catch (err) {
            logger.error("[MaxBot] Start error:", err);
            await sendText("❌ Failed to start.");
          }
          break;
        case "opencode_stop":
          if (!processManager.isRunning()) { await sendText("⚠️ Not running."); break; }
          await sendText("🛑 Stopping...");
          try {
            await processManager.stop();
            await sendText("✅ Stopped!");
          } catch (err) {
            logger.error("[MaxBot] Stop error:", err);
            await sendText("❌ Failed to stop.");
          }
          break;
        default:
          await sendText(`❓ Unknown: /${command}\nUse /help`);
      }
    } catch (err) {
      logger.error("[MaxBot] Message handler error:", err);
    }
  });

  botInstance.on("message_callback", async (ctx: any) => {
    try {
      const update = ctx.update;
      const callback = update?.callback;
      if (!callback) return;

      const callbackData = callback.payload;
      const callbackId = callback.callback_id;
      const userId = callback.user?.user_id;
      const menuMessageId = update?.message?.body?.mid;

      if (!callbackData) return;
      if (config.max.allowedUserId && Number(userId) !== config.max.allowedUserId) {
        await answerCallback(callbackId);
        return;
      }

      const chatId = ctx.chatId;
      if (chatId) {
        setMaxChatId(chatId);
        if (botInstance && !maxApiAdapter) maxApiAdapter = new MaxApiAdapter(botInstance);
        if (maxApiAdapter) {
          pinnedMessageManager.initialize(maxApiAdapter as any, chatId);
          keyboardManager.initialize(maxApiAdapter as any, chatId);
        }
      }

      await handleCallback(callbackData, callbackId, menuMessageId);
    } catch (err) {
      logger.error("[MaxBot] Callback handler error:", err);
    }
  });

  return botInstance;
}

export async function initializeMaxCommands(): Promise<void> {
  const bot = createMaxBotInstance();
  try {
    await bot.api.setMyCommands([
      { name: "start", description: "Start the bot" },
      { name: "help", description: "Show help" },
      { name: "status", description: "Check status" },
      { name: "projects", description: "Select project" },
      { name: "sessions", description: "Switch session" },
      { name: "new", description: "New session" },
      { name: "abort", description: "Abort session" },
      { name: "rename", description: "Rename session" },
      { name: "task", description: "Scheduled task" },
      { name: "tasklist", description: "List tasks" },
      { name: "commands", description: "Project commands" },
      { name: "agent", description: "Select agent" },
      { name: "model", description: "Select model" },
      { name: "variant", description: "Select variant" },
      { name: "panel", description: "Status panel" },
      { name: "opencode_start", description: "Start server" },
      { name: "opencode_stop", description: "Stop server" },
    ]);
    logger.info("[MaxBot] Commands initialized");
  } catch (err) {
    logger.error("[MaxBot] Failed to set commands:", err);
  }
}

export async function startMaxBot(): Promise<void> {
  const bot = createMaxBotInstance();
  maxApiAdapter = new MaxApiAdapter(bot);
  pinnedMessageManager.initialize(maxApiAdapter as any, 0);
  keyboardManager.initialize(maxApiAdapter as any, 0);
  logger.info("[MaxBot] Calling bot.start()...");
  try {
    await bot.start();
    logger.info("[MaxBot] Bot started successfully");
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    logger.error(`[MaxBot] Failed to start bot: ${errorMsg}`);
  }
}

export async function stopMaxBot(): Promise<void> {
  if (botInstance) {
    botInstance.stop();
    botInstance = null;
    chatIdInstance = null;
  }
}
