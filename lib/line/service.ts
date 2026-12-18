import {
  PendingActionType,
  PersonalLedgerPendingActionType,
  Prisma
} from "@prisma/client";

import {
  formatPaymentSummary,
  getBankAccountInvalidPrompt,
  getBankAccountPrompt,
  getOtherPaymentPrompt,
  getPaymentNotePrompt,
  getPaymentSelectionInvalidText,
  getPaymentSetupMenuText,
  parsePaymentSelectionInput
} from "@/lib/commands/payment";
import {
  looksLikeExpenseInput,
  parseExpenseBlock,
  splitExpenseBlocks,
  type ParsedExpenseBlock
} from "@/lib/commands/expense";
import {
  getRepaymentGuideText,
  parseRepaymentInput
} from "@/lib/commands/repayment";
import {
  getExpenseGuideText,
  getGroupGuideText,
  getPaymentSetupGuideText,
  getSettlementMenuText,
  getUsageGuideText,
  getWelcomeReply
} from "@/lib/commands/help";
import {
  clearMenuContext,
  getActiveMenuContext,
  getMenuContextExpiredPrompt,
  rememberMenuContext,
  resolveMenuModeFromContext
} from "@/lib/commands/menu-context";
import {
  clearPendingAction,
  createPendingAction,
  getPendingActionState
} from "@/lib/commands/pending";
import {
  resolvePersonalAccountingNumericCommand,
  resolvePersonalAccountingShortcut,
  resolveSettlementShortcut
} from "@/lib/commands/menu-shortcuts";
import { getMvpText, getSettlementSummaryText } from "@/lib/commands/settlement";
import { formatCents, parseAmountToCents } from "@/lib/currency";
import {
  formatLedgerListItem,
  getConfirmedParticipantCount
} from "@/lib/ledger-list";
import { db } from "@/lib/db";
import { isDatabaseError } from "@/lib/db-error";
import {
  createExpenseInGroup,
  createRepaymentInGroup,
  getActiveLedgerExpenseMvp,
  getConfirmedMemberIdsForActiveLedger,
  getMembersMissingPaymentMethod,
  getOrCreateGroupContext,
  getRecentExpenses,
  getRecentRepayments,
  getSettlementSnapshot
} from "@/lib/group-service";
import {
  addMembersToCollectingLedger,
  archiveLedger,
  closeActiveLedger,
  confirmCollectingLedger,
  createLedgerForGroup,
  getActiveLedger,
  getActiveLedgerParticipants,
  joinCollectingLedger,
  leaveCollectingLedger,
  listLedgers,
  listLedgersWithTotals,
  removeMemberFromCollectingLedger,
  switchActiveLedger
} from "@/lib/ledger-service";
import {
  defaultPaymentSetupDraft,
  getCurrentPaymentDraft,
  getOrCreateLineUserProfile,
  PAYMENT_SETUP_STEPS,
  type PaymentSetupDraft,
  type PaymentSetupStep,
  updateLineUserProfileDraft
} from "@/lib/line-user-profile";
import {
  formatCurrentPersonalLedger,
  formatPersonalExpenseDeleted,
  formatPersonalExpenseDetails,
  formatPersonalLedgerAlreadyActive,
  formatPersonalLedgerEnded,
  formatPersonalLedgerEndPrompt,
  formatPersonalLedgerHistory,
  formatPersonalLedgerStarted,
  formatPersonalExpenseRecorded,
  formatPersonalExpenseValidationError,
  getNoActivePersonalLedgerText,
  getNoPersonalExpenseToDeleteText,
  getPersonalAccountingMenuText,
  getPersonalExpenseSaveError,
  getPersonalLedgerNamePrompt
} from "@/lib/personal-ledger/formatter";
import { parsePersonalExpenseMessage } from "@/lib/personal-ledger/expense-parser";
import {
  clearPersonalLedgerPendingAction,
  getPersonalLedgerPendingAction,
  setPersonalLedgerPendingAction
} from "@/lib/personal-ledger/pending";
import { personalLedgerService } from "@/lib/personal-ledger/service";
import {
  shouldRoutePersonalExpense,
  shouldTreatAsPersonalLedgerNameInput
} from "@/lib/personal-ledger/routing";
import { parseLineCommand } from "@/lib/line/parser";
import { getLineDisplayName } from "@/lib/line/profile";
import type { LineTextReplyPayload } from "@/lib/line/client";
import type {
  LineEvent,
  LineJoinLikeEvent,
  LineMessageEvent,
  ParsedLineCommand
} from "@/lib/line/types";
import {
  getTravelTripRoster,
  getTravelPairingErrorMessage,
  parseTravelMemberLinkCommand,
  parseTravelPairingCommand,
  redeemTravelMemberLink,
  redeemTravelPairing,
  syncTravelExpenseVoidReliably,
  syncTravelExpenseReliably,
  syncTravelRepaymentReliably
} from "@/lib/travel-cloud";

type ChatContext = {
  chatId: string;
  chatType: "group" | "room" | "user";
  lineUserId?: string;
};

type ParticipantRef = Awaited<
  ReturnType<typeof getConfirmedMemberIdsForActiveLedger>
>["participants"][number];

type ResolvedMember =
  | {
      ok: true;
      member: ParticipantRef;
    }
  | {
      ok: false;
      reason: string;
    };

function getChatContext(source: LineEvent["source"]): ChatContext {
  if (source.type === "group" && source.groupId) {
    return {
      chatId: source.groupId,
      chatType: "group",
      lineUserId: source.userId
    };
  }

  if (source.type === "room" && source.roomId) {
    return {
      chatId: source.roomId,
      chatType: "room",
      lineUserId: source.userId
    };
  }

  return {
    chatId: source.userId ?? "user",
    chatType: "user",
    lineUserId: source.userId
  };
}

function normalizeName(value: string) {
  return value.trim().replace(/\s+/gu, "").toLowerCase();
}

function normalizeLedgerName(value: string) {
  return value.trim().replace(/\s+/gu, " ").toLowerCase();
}

function isUrlLikeText(text: string) {
  return /https?:\/\//iu.test(text);
}

function formatAmountForDisplay(cents: number) {
  return cents % 100 === 0 ? String(cents / 100) : formatCents(cents);
}

function formatMemberList(names: string[]) {
  return names.length > 0 ? names.join("、") : "目前尚未有成員";
}

function formatParticipantNames(participants: Array<{ displayName: string }>) {
  return participants.map((participant) => participant.displayName);
}

function getNoActiveLedgerText() {
  return "目前沒有進行中的活動。\n請先輸入：建立活動 活動名稱";
}

function buildSettlementText(lines: string[]) {
  return [
    "目前結算：",
    "",
    ...(lines.length > 0 ? lines : ["目前沒有需要互相轉帳的款項。"])
  ].join("\n");
}

function buildSettlementLines(snapshot: Awaited<ReturnType<typeof getSettlementSnapshot>>) {
  if (!snapshot?.activeLedger || snapshot.summary.settlement.length === 0) {
    return ["目前沒有需要互相轉帳的款項。"];
  }

  return snapshot.summary.settlement.map(
    (item) => `${item.fromName} → ${item.toName} ${item.amountDisplay}`
  );
}

async function resolveActorDisplayName(event: LineMessageEvent) {
  const displayName = await getLineDisplayName(event.source);
  return displayName?.trim() || "使用者";
}

async function getGroupIdOrReply(event: LineMessageEvent) {
  const binding = await getOrCreateGroupContext(event.source);

  if (!binding) {
    return {
      ok: false as const,
      reply: "小二暫時連線不穩，請稍後再試。"
    };
  }

  return {
    ok: true as const,
    groupId: binding.group.id
  };
}

async function showMenu(
  event: LineMessageEvent,
  mode: "xiaoer" | "settlement" | "personal-accounting"
) {
  const { chatId, chatType, lineUserId } = getChatContext(event.source);
  const binding = chatType === "user" ? null : await getOrCreateGroupContext(event.source);

  await rememberMenuContext({
    chatId,
    lineUserId,
    groupId: binding?.group.id ?? null,
    mode
  });

  if (mode === "xiaoer") {
    return getWelcomeReply(event.source);
  }

  if (mode === "settlement") {
    const guide = chatType === "user"
      ? "\n\n大人，以上多人結算功能請在活動群組輸入【算帳】後操作唷～"
      : "";
    return getSettlementMenuText() + guide;
  }

  return getPersonalAccountingMenuText();
}

async function resolveShortcutCommand(
  event: LineMessageEvent,
  number: number,
  payload?: string
): Promise<ParsedLineCommand> {
  const { chatId, lineUserId } = getChatContext(event.source);
  const context = await getActiveMenuContext(chatId, lineUserId);
  const menuMode = resolveMenuModeFromContext(context);
  const trimmedPayload = payload?.trim();

  if (!menuMode) {
    return { kind: "menu-context-required" };
  }

  if (menuMode === "xiaoer") {
    if (number === 1) {
      return trimmedPayload
        ? { kind: "create-ledger", name: trimmedPayload }
        : { kind: "create-ledger-help" };
    }

    if (number === 2) {
      return { kind: "member-management-help" };
    }

    if (number === 3) {
      return { kind: "confirm-members" };
    }

    if (number === 4) {
      return { kind: "start-payment-setup" };
    }

    if (number === 5) {
      return { kind: "expense-help" };
    }

    if (number === 6) {
      return { kind: "recent-expenses" };
    }

    if (number === 7) {
      return { kind: "delete-last-expense" };
    }

    if (number === 8) {
      return { kind: "correct-expense" };
    }

    if (number === 9) {
      return { kind: "correct-repayment" };
    }
  }

  if (menuMode === "settlement") {
    return resolveSettlementShortcut(number);
  }

  if (menuMode === "personal-accounting") {
    return resolvePersonalAccountingShortcut(number);
  }

  return { kind: "ignored" };
}

function isPersonalLedgerCommand(command: ParsedLineCommand) {
  return command.kind.startsWith("personal-ledger-");
}

async function refreshPersonalAccountingContext(event: LineMessageEvent) {
  const { chatId, lineUserId } = getChatContext(event.source);
  await rememberMenuContext({
    chatId,
    lineUserId,
    mode: "personal-accounting"
  });
}

async function resolveContextualPersonalCommand(
  event: LineMessageEvent,
  rawText: string,
  parsed: ParsedLineCommand
): Promise<ParsedLineCommand> {
  const { chatId, chatType, lineUserId } = getChatContext(event.source);
  if (
    chatType !== "user" ||
    !lineUserId ||
    (rawText !== "查看明細" && rawText !== "刪除上一筆")
  ) {
    return parsed;
  }

  const context = await getActiveMenuContext(chatId, lineUserId);
  if (resolveMenuModeFromContext(context) !== "personal-accounting") {
    return parsed;
  }

  return rawText === "查看明細"
    ? { kind: "personal-ledger-details" }
    : { kind: "personal-ledger-delete-last" };
}

async function handlePersonalLedgerDetails(event: LineMessageEvent) {
  const { lineUserId } = getChatContext(event.source);
  if (!lineUserId) {
    return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
  }

  await refreshPersonalAccountingContext(event);
  const result = await personalLedgerService.getDetails(lineUserId);
  return result.status === "found"
    ? formatPersonalExpenseDetails(result.details)
    : getNoActivePersonalLedgerText();
}

async function handlePersonalLedgerDeleteLatest(event: LineMessageEvent) {
  const { lineUserId } = getChatContext(event.source);
  if (!lineUserId) {
    return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
  }

  await refreshPersonalAccountingContext(event);
  const result = await personalLedgerService.deleteLatestExpense(lineUserId);
  if (result.status === "no-active") {
    return getNoActivePersonalLedgerText();
  }

  return result.status === "deleted"
    ? formatPersonalExpenseDeleted(result.result)
    : getNoPersonalExpenseToDeleteText();
}

async function handlePersonalLedgerStartPrompt(event: LineMessageEvent) {
  const { chatId, lineUserId } = getChatContext(event.source);

  if (!lineUserId) {
    return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
  }

  await refreshPersonalAccountingContext(event);

  const active = await personalLedgerService.getCurrent(lineUserId);
  if (active) {
    return formatPersonalLedgerAlreadyActive(active);
  }

  await setPersonalLedgerPendingAction({
    chatId,
    lineUserId,
    actionType: PersonalLedgerPendingActionType.awaiting_name
  });
  return getPersonalLedgerNamePrompt();
}

async function handlePersonalLedgerCurrent(event: LineMessageEvent) {
  const { lineUserId } = getChatContext(event.source);
  if (!lineUserId) {
    return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
  }

  await refreshPersonalAccountingContext(event);

  const active = await personalLedgerService.getCurrentSummary(lineUserId);
  return active
    ? formatCurrentPersonalLedger(active)
    : getNoActivePersonalLedgerText();
}

async function handlePersonalLedgerEndPrompt(event: LineMessageEvent) {
  const { chatId, lineUserId } = getChatContext(event.source);
  if (!lineUserId) {
    return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
  }

  await refreshPersonalAccountingContext(event);

  const active = await personalLedgerService.getCurrent(lineUserId);
  if (!active) {
    return getNoActivePersonalLedgerText();
  }

  await setPersonalLedgerPendingAction({
    chatId,
    lineUserId,
    actionType: PersonalLedgerPendingActionType.awaiting_end_confirmation,
    targetLedgerId: active.id
  });
  return formatPersonalLedgerEndPrompt(active);
}

async function handlePersonalLedgerHistory(event: LineMessageEvent) {
  const { lineUserId } = getChatContext(event.source);
  if (!lineUserId) {
    return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
  }

  await refreshPersonalAccountingContext(event);

  const ledgers = await personalLedgerService.listHistory(lineUserId);
  return formatPersonalLedgerHistory(ledgers);
}

async function handlePersonalLedgerCommand(
  event: LineMessageEvent,
  command: ParsedLineCommand
) {
  switch (command.kind) {
    case "personal-ledger-menu":
      return showMenu(event, "personal-accounting");
    case "personal-ledger-start":
      return handlePersonalLedgerStartPrompt(event);
    case "personal-ledger-current":
      return handlePersonalLedgerCurrent(event);
    case "personal-ledger-details":
      return handlePersonalLedgerDetails(event);
    case "personal-ledger-delete-last":
      return handlePersonalLedgerDeleteLatest(event);
    case "personal-ledger-end":
      return handlePersonalLedgerEndPrompt(event);
    case "personal-ledger-history":
      return handlePersonalLedgerHistory(event);
    default:
      return null;
  }
}

async function handlePersonalLedgerPendingResponse(
  event: LineMessageEvent,
  rawText: string,
  parsed: ParsedLineCommand
) {
  const { chatId, lineUserId } = getChatContext(event.source);
  if (!lineUserId) {
    return null;
  }

  const pending = await getPersonalLedgerPendingAction(chatId, lineUserId);
  if (!pending) {
    return null;
  }

  if (pending.actionType === PersonalLedgerPendingActionType.awaiting_name) {
    if (parsed.kind === "cancel") {
      await clearPersonalLedgerPendingAction(chatId, lineUserId);
      return "已取消開始記帳。";
    }

    if (!shouldTreatAsPersonalLedgerNameInput(parsed)) {
      await clearPersonalLedgerPendingAction(chatId, lineUserId);
      return null;
    }

    const result = await personalLedgerService.start(lineUserId, rawText);
    await clearPersonalLedgerPendingAction(chatId, lineUserId);
    await refreshPersonalAccountingContext(event);
    return result.status === "created"
      ? formatPersonalLedgerStarted(result.ledger)
      : formatPersonalLedgerAlreadyActive(result.ledger);
  }

  if (
    rawText === "2" ||
    rawText === "取消" ||
    parsed.kind === "cancel"
  ) {
    await clearPersonalLedgerPendingAction(chatId, lineUserId);
    return "已取消結束記帳。";
  }

  if (rawText !== "1" && rawText !== "確定結束" && rawText !== "確認") {
    return "若要結束記帳請輸入「1」或「確定結束」，放棄請輸入「2」或「取消」。";
  }

  const targetLedgerId = pending.targetLedgerId;
  await clearPersonalLedgerPendingAction(chatId, lineUserId);

  if (!targetLedgerId) {
    await clearMenuContext(chatId, lineUserId);
    return getNoActivePersonalLedgerText();
  }

  const ended = await personalLedgerService.end(lineUserId, targetLedgerId);
  await clearMenuContext(chatId, lineUserId);
  return ended ? formatPersonalLedgerEnded(ended) : getNoActivePersonalLedgerText();
}

async function handlePersonalExpenseInput(
  event: LineMessageEvent,
  rawText: string
) {
  const { chatId, chatType, lineUserId } = getChatContext(event.source);
  if (!lineUserId) {
    return null;
  }

  const context = await getActiveMenuContext(chatId, lineUserId);
  const menuMode = resolveMenuModeFromContext(context);
  if (menuMode !== "personal-accounting") {
    return null;
  }

  const activeLedger = await personalLedgerService.getCurrent(lineUserId);
  if (
    !shouldRoutePersonalExpense({
      chatType,
      menuMode,
      hasActiveLedger: Boolean(activeLedger)
    })
  ) {
    return null;
  }

  const parsed = parsePersonalExpenseMessage(rawText);
  if (!parsed.ok) {
    return formatPersonalExpenseValidationError(parsed.error);
  }

  try {
    const result = await personalLedgerService.addExpenses(
      lineUserId,
      parsed.expenses
    );
    if (!result) {
      return getNoActivePersonalLedgerText();
    }

    await refreshPersonalAccountingContext(event);
    return formatPersonalExpenseRecorded(result);
  } catch (error) {
    console.error("Failed to persist personal expenses", {
      lineUserId,
      expenseCount: parsed.expenses.length,
      error
    });
    return getPersonalExpenseSaveError();
  }
}

async function handleCreateLedgerPrompt(event: LineMessageEvent) {
  const { chatId, lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  if (!lineUserId) {
    return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
  }
  await createPendingAction({
    groupId: group.groupId,
    chatId,
    requesterLineUserId: lineUserId,
    actionType: PendingActionType.awaiting_activity_name,
    ttlMinutes: 3
  });

  return "請直接輸入活動名稱";
}

async function handleCreateLedger(event: LineMessageEvent, name: string) {
  const { chatId, lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  if (lineUserId) {
    await clearPendingAction({
      chatId,
      requesterLineUserId: lineUserId,
      actionType: PendingActionType.awaiting_activity_name
    });
  }

  const actorDisplayName = await resolveActorDisplayName(event);
  const result = await createLedgerForGroup(group.groupId, name, {
    lineUserId,
    displayName: actorDisplayName
  });
  const participants = await getActiveLedgerParticipants(group.groupId);
  const memberNames = formatParticipantNames(participants.participants);

  return [
    `已建立活動：${result.ledger.name}`,
    `${actorDisplayName}已加入該活動：${result.ledger.name}`,
    "",
    `目前成員：${formatMemberList(memberNames)}`,
    "",
    "其他人可輸入：",
    "+ 加入",
    "- 退出",
    "",
    "若要手動新增成員，請輸入：",
    "新增成員 小明 小華 小美",
    "",
    "全部確認後請輸入「確認成員」"
  ].join("\n");
}

async function handleJoinOrLeave(event: LineMessageEvent, action: "join" | "leave") {
  const { lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const displayName = await resolveActorDisplayName(event);
  const result =
    action === "join"
      ? await joinCollectingLedger({
          groupId: group.groupId,
          lineUserId,
          displayName
        })
      : await leaveCollectingLedger({
          groupId: group.groupId,
          lineUserId,
          displayName
        });

  if (result.status === "no-ledger") {
    return getNoActiveLedgerText();
  }

  if (result.status === "not-collecting") {
    return "本次活動成員已確認，不能再直接加入或退出。";
  }

  const memberNames = formatParticipantNames(result.participants);

  if (result.status === "already-joined") {
    return [
      "你已經在活動中了。",
      "",
      "目前成員：",
      formatMemberList(memberNames)
    ].join("\n");
  }

  if (result.status === "not-joined") {
    return [
      "你目前不在活動中。",
      "",
      "目前成員：",
      formatMemberList(memberNames)
    ].join("\n");
  }

  const verb = action === "join" ? "已加入" : "已退出";

  return [
    `${displayName}${verb}該活動：${result.ledgerName}`,
    "",
    "目前成員：",
    formatMemberList(memberNames)
  ].join("\n");
}

async function handleAddMembers(event: LineMessageEvent, names: string[]) {
  const { lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const result = await addMembersToCollectingLedger({
    groupId: group.groupId,
    requesterLineUserId: lineUserId,
    names
  });
  const memberNames = formatParticipantNames(result.participants);

  if (result.status === "no-ledger") {
    return getNoActiveLedgerText();
  }

  if (result.status === "forbidden") {
    return "只有活動建立者可以手動新增成員。";
  }

  if (result.status === "not-collecting") {
    return "本次活動成員已確認，不能再手動新增成員。";
  }

  if (result.status === "already-exists") {
    return [
      "這些成員已經在活動中了。",
      "",
      "目前成員：",
      formatMemberList(memberNames)
    ].join("\n");
  }

  return [
    `已新增成員：${result.addedNames.join("、")}`,
    "",
    "目前成員：",
    formatMemberList(memberNames)
  ].join("\n");
}

async function handleRemoveMember(event: LineMessageEvent, name: string) {
  const { lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const result = await removeMemberFromCollectingLedger({
    groupId: group.groupId,
    requesterLineUserId: lineUserId,
    name
  });
  const memberNames = formatParticipantNames(result.participants);

  if (result.status === "no-ledger") {
    return getNoActiveLedgerText();
  }

  if (result.status === "forbidden") {
    return "只有活動建立者可以刪除成員。";
  }

  if (result.status === "not-collecting") {
    return "本次活動成員已確認，不能再刪除成員。";
  }

  if (result.status === "not-found") {
    return `找不到成員：${name}`;
  }

  return [
    `已刪除成員：${result.removedName}`,
    "",
    "目前成員：",
    formatMemberList(memberNames)
  ].join("\n");
}

async function handleConfirmMembers(event: LineMessageEvent) {
  const { lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const activeLedger = await getActiveLedger(group.groupId);

  if (!activeLedger) {
    return getNoActiveLedgerText();
  }

  if (activeLedger.creatorLineUserId && activeLedger.creatorLineUserId !== lineUserId) {
    return "只有活動建立者可以確認成員";
  }

  const result = await confirmCollectingLedger(group.groupId);

  if (result.status === "no-participants") {
    return "目前尚未有活動成員，請先加入或新增成員。";
  }

  const participants = result.participants.map((participant) => participant.displayName);
  const missingPayment = result.ledger
    ? await getMembersMissingPaymentMethod(result.ledger.id)
    : [];

  const paymentLines =
    missingPayment.length > 0
      ? ["尚未設定收款方式：", missingPayment.join("、")]
      : ["所有成員都已設定收款方式"];

  return [
    `已確認活動：${result.ledger?.name ?? activeLedger.name}`,
    "",
    "目前成員：",
    formatMemberList(participants),
    "",
    ...paymentLines,
    "",
    "現在可以開始記帳。"
  ].join("\n");
}

function canManageLedger(
  ledger: { creatorLineUserId: string | null },
  lineUserId?: string
) {
  return !ledger.creatorLineUserId || ledger.creatorLineUserId === lineUserId;
}

function getLedgerStatusText(ledger: {
  status: "active" | "closed" | "archived";
  isActive: boolean;
  isCollectingMembers: boolean;
}) {
  if (ledger.status === "archived") {
    return "已封存";
  }

  if (ledger.isActive) {
    return ledger.isCollectingMembers ? "收集成員中" : "進行中";
  }

  return "已結束";
}

async function handleCurrentLedger(event: LineMessageEvent) {
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const active = await getActiveLedgerParticipants(group.groupId);

  if (!active.ledger) {
    return [
      "目前沒有進行中的活動。",
      "可輸入「查看帳本」查看歷史帳本，或輸入「建立活動 活動名稱」。"
    ].join("\n");
  }

  return [
    `目前活動：${active.ledger.name}`,
    `狀態：${getLedgerStatusText(active.ledger)}`,
    `成員：${formatMemberList(formatParticipantNames(active.participants))}`,
    `支出：${active.ledger.expenseCount} 筆`
  ].join("\n");
}

async function handleListLedgers(event: LineMessageEvent) {
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const ledgers = await listLedgersWithTotals(group.groupId);

  if (ledgers.length === 0) {
    return "目前尚未建立任何活動。\n請輸入：建立活動 活動名稱";
  }

  return [
    "帳本列表：",
    "",
    ...ledgers.map(
      (ledger, index) =>
        `${index + 1}. ${formatLedgerListItem({
          name: ledger.name,
          status: getLedgerStatusText(ledger),
          expenseCount: ledger.expenseCount,
          totalExpenseCents: ledger.totalExpenseCents,
          confirmedParticipantCount: getConfirmedParticipantCount(ledger)
        })}`
    ),
    "",
    "可輸入：切換活動 活動名稱",
    "封存帳本會保留資料，但無法從 LINE 恢復。"
  ].join("\n");
}

async function handleSwitchLedger(event: LineMessageEvent, name: string) {
  const { lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const ledgers = await listLedgers(group.groupId);
  const target = ledgers.find(
    (ledger) => normalizeLedgerName(ledger.name) === normalizeLedgerName(name)
  );

  if (!target) {
    return `找不到活動：${name}\n請輸入「查看帳本」確認活動名稱。`;
  }

  if (target.status === "archived") {
    return "這個帳本已封存，無法從 LINE 切換回來。";
  }

  if (target.isActive) {
    return `目前已在活動：${target.name}`;
  }

  const activeLedger = await getActiveLedger(group.groupId);

  if (
    (activeLedger && !canManageLedger(activeLedger, lineUserId)) ||
    !canManageLedger(target, lineUserId)
  ) {
    return "只有活動建立者可以切換帳本。";
  }

  const result = await switchActiveLedger(group.groupId, target.name);
  const reply = [`已切換活動：${result.ledger.name}`];

  if (result.previousActiveName) {
    reply.push(`原活動已結束：${result.previousActiveName}`);
  }

  return reply.join("\n");
}

async function handleCloseLedger(event: LineMessageEvent) {
  const { lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const activeLedger = await getActiveLedger(group.groupId);

  if (!activeLedger) {
    return getNoActiveLedgerText();
  }

  if (!canManageLedger(activeLedger, lineUserId)) {
    return "只有活動建立者可以結束活動。";
  }

  const closed = await closeActiveLedger(group.groupId);

  return [
    `已結束活動：${closed?.name ?? activeLedger.name}`,
    "帳本與支出資料都已保留，可用「切換活動 活動名稱」再次開啟。"
  ].join("\n");
}

async function handleArchiveLedgerPrompt(event: LineMessageEvent, name?: string) {
  const { chatId, lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  if (!lineUserId) {
    return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
  }

  const ledgers = await listLedgers(group.groupId);
  const target = name
    ? ledgers.find(
        (ledger) => normalizeLedgerName(ledger.name) === normalizeLedgerName(name)
      )
    : ledgers.find((ledger) => ledger.isActive);

  if (!target) {
    return name
      ? `找不到活動：${name}\n請輸入「查看帳本」確認活動名稱。`
      : "目前沒有進行中的活動。若要封存歷史帳本，請輸入：封存帳本 活動名稱";
  }

  if (target.status === "archived") {
    return `帳本「${target.name}」已經封存。`;
  }

  if (!canManageLedger(target, lineUserId)) {
    return "只有活動建立者可以封存帳本。";
  }

  await createPendingAction({
    groupId: group.groupId,
    chatId,
    requesterLineUserId: lineUserId,
    actionType: PendingActionType.archive_active_ledger,
    targetLedgerId: target.id
  });

  return [
    `準備封存帳本：${target.name}`,
    `支出紀錄：${target.expenseCount} 筆`,
    "",
    "封存後資料仍會保留，但無法從 LINE 切換回來。",
    "確定請輸入「確認」，放棄請輸入「取消」。"
  ].join("\n");
}

async function handleArchiveLedgerConfirmation(
  event: LineMessageEvent,
  targetLedgerId: string
) {
  const { chatId, lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const ledger = await db.ledger.findFirst({
    where: {
      id: targetLedgerId,
      groupId: group.groupId
    }
  });

  if (!ledger) {
    await clearPendingAction({
      chatId,
      requesterLineUserId: lineUserId,
      actionType: PendingActionType.archive_active_ledger
    });
    return "找不到要封存的帳本，請重新輸入「封存帳本」。";
  }

  if (!canManageLedger(ledger, lineUserId)) {
    return "只有活動建立者可以封存帳本。";
  }

  const archived = await archiveLedger(group.groupId, ledger.name);
  await clearPendingAction({
    chatId,
    requesterLineUserId: lineUserId,
    actionType: PendingActionType.archive_active_ledger
  });

  return [
    `已封存帳本：${archived.name}`,
    `共保留 ${archived.expenseCount} 筆支出紀錄。`,
    "可輸入「查看帳本」查看所有帳本。"
  ].join("\n");
}

function resolveMemberByName(
  participants: ParticipantRef[],
  input: string,
  options?: {
    lineUserId?: string;
    actorDisplayName?: string;
  }
): ResolvedMember {
  const normalized = normalizeName(input);

  if (input === "我") {
    const byUserId = options?.lineUserId
      ? participants.find((participant) => participant.lineUserId === options.lineUserId)
      : null;

    if (byUserId) {
      return {
        ok: true,
        member: byUserId
      };
    }

    if (options?.actorDisplayName) {
      return resolveMemberByName(participants, options.actorDisplayName);
    }

    return {
      ok: false,
      reason: "找不到你在活動中的成員資料"
    };
  }

  const exact = participants.find(
    (participant) =>
      normalizeName(participant.displayName) === normalized
  );

  if (exact) {
    return {
      ok: true,
      member: exact
    };
  }

  return {
    ok: false,
    reason: [
      `找不到成員：${input}`,
      `目前可用成員：${participants
        .map((participant) => participant.displayName)
        .join("、")}`
    ].join("\n")
  };
}

function uniqueMembers(members: ParticipantRef[]) {
  const seen = new Set<string>();
  const output: ParticipantRef[] = [];

  for (const member of members) {
    if (seen.has(member.memberId)) {
      continue;
    }

    seen.add(member.memberId);
    output.push(member);
  }

  return output;
}

async function resolveExpenseMembers(input: {
  groupId: string;
  event: LineMessageEvent;
  parsed: ParsedExpenseBlock;
}) {
  const { lineUserId } = getChatContext(input.event.source);
  const actorDisplayName = await resolveActorDisplayName(input.event);
  const active = await getConfirmedMemberIdsForActiveLedger(input.groupId);

  if (!active.ledger) {
    return {
      ok: false as const,
      reply: getNoActiveLedgerText()
    };
  }

  if (active.ledger.isCollectingMembers) {
    return {
      ok: false as const,
      reply: "成員尚未確認，請先由活動建立者輸入「確認成員」。"
    };
  }

  if (active.participants.length === 0) {
    return {
      ok: false as const,
      reply: "目前沒有活動成員，請先加入或新增成員。"
    };
  }

  const payer = resolveMemberByName(active.participants, input.parsed.payerName, {
    lineUserId,
    actorDisplayName
  });

  if (!payer.ok) {
    return {
      ok: false as const,
      reply: payer.reason
    };
  }

  return {
    ok: true as const,
    active,
    payer: payer.member,
    lineUserId,
    actorDisplayName
  };
}

async function createParsedExpense(input: {
  groupId: string;
  event: LineMessageEvent;
  parsed: ParsedExpenseBlock;
}) {
  const resolved = await resolveExpenseMembers(input);

  if (!resolved.ok) {
    return {
      ok: false as const,
      reply: resolved.reply
    };
  }

  const amountCents = parseAmountToCents(input.parsed.amount);
  let participantIds: string[] | undefined;
  let participantShares: Array<{ memberId: string; shareCents: number }> | undefined;
  let participantNames: string[] = [];
  let excludedNames: string[] = [];

  if (input.parsed.shares.length > 0) {
    const shares: Array<{ member: ParticipantRef; shareCents: number }> = [];
    let explicitShareTotal = 0;

    for (const share of input.parsed.shares) {
      const member = resolveMemberByName(resolved.active.participants, share.name, {
        lineUserId: resolved.lineUserId,
        actorDisplayName: resolved.actorDisplayName
      });

      if (!member.ok) {
        return {
          ok: false as const,
          reply: member.reason
        };
      }

      const shareCents = parseAmountToCents(share.amount);
      explicitShareTotal += shareCents;
      shares.push({
        member: member.member,
        shareCents
      });
    }

    const remaining = amountCents - explicitShareTotal;

    if (remaining < 0) {
      return {
        ok: false as const,
        reply: [
          "細項加總超過總金額，請確認金額。",
          "",
          `總金額：${formatAmountForDisplay(amountCents)}`,
          `細項加總：${formatAmountForDisplay(explicitShareTotal)}`,
          `差額：${formatAmountForDisplay(explicitShareTotal - amountCents)}`
        ].join("\n")
      };
    }

    const byMemberId = new Map<string, { member: ParticipantRef; shareCents: number }>();

    for (const share of shares) {
      const current = byMemberId.get(share.member.memberId);
      byMemberId.set(share.member.memberId, {
        member: share.member,
        shareCents: (current?.shareCents ?? 0) + share.shareCents
      });
    }

    if (remaining > 0) {
      const current = byMemberId.get(resolved.payer.memberId);
      byMemberId.set(resolved.payer.memberId, {
        member: resolved.payer,
        shareCents: (current?.shareCents ?? 0) + remaining
      });
    }

    const finalShares = [...byMemberId.values()];
    participantShares = finalShares.map((share) => ({
      memberId: share.member.memberId,
      shareCents: share.shareCents
    }));
    participantNames = finalShares.map((share) => share.member.displayName);
    excludedNames = resolved.active.participants
      .filter((participant) => !byMemberId.has(participant.memberId))
      .map((participant) => participant.displayName);
  } else if (input.parsed.participantNames && input.parsed.participantNames.length > 0) {
    const members: ParticipantRef[] = input.parsed.isBorrowing ? [] : [resolved.payer];

    for (const name of input.parsed.participantNames) {
      const member = resolveMemberByName(resolved.active.participants, name, {
        lineUserId: resolved.lineUserId,
        actorDisplayName: resolved.actorDisplayName
      });

      if (!member.ok) {
        return {
          ok: false as const,
          reply: member.reason
        };
      }

      members.push(member.member);
    }

    const unique = uniqueMembers(members);
    participantIds = unique.map((member) => member.memberId);
    participantNames = unique.map((member) => member.displayName);
    const included = new Set(participantIds);
    excludedNames = resolved.active.participants
      .filter((participant) => !included.has(participant.memberId))
      .map((participant) => participant.displayName);
  } else {
    participantIds = resolved.active.memberIds;
    participantNames = resolved.active.memberNames;
    excludedNames = [];
  }

  const created = await createExpenseInGroup({
    groupId: input.groupId,
    title: input.parsed.title,
    amount: input.parsed.amount,
    payerId: resolved.payer.memberId,
    participantIds,
    participantShares,
    notes: input.parsed.isBorrowing ? "借款" : undefined
  });

  let cloudSyncNotice: string | undefined;
  const { chatId } = getChatContext(input.event.source);
  const participantRefs = created.expense.participants.map((participant) =>
    resolved.active.participants.find(
      (candidate) => candidate.memberId === participant.member.id
    )
  );
  if (
    resolved.lineUserId &&
    participantRefs.every(
      (participant): participant is ParticipantRef =>
        Boolean(participant)
    )
  ) {
    const cloudResult = await syncTravelExpenseReliably({
      localEntryId: created.expense.id,
      chatId,
      actorLineUserId: resolved.lineUserId,
      title: created.expense.title,
      amountCents: created.expense.amountCents,
      occurredAt: created.expense.createdAt,
      payerName: resolved.payer.displayName,
      shares: created.expense.participants.map((participant, index) => ({
        memberName: participantRefs[index]!.displayName,
        shareCents: participant.shareCents
      })),
      borrowing: input.parsed.isBorrowing
        ? {
            borrowerName: participantRefs[0]!.displayName,
            lenderName: resolved.payer.displayName
          }
        : undefined
    });
    if (cloudResult.status === "warning") {
      cloudSyncNotice = cloudResult.message;
    }
  } else if (resolved.lineUserId) {
    cloudSyncNotice =
      "小二已記帳，但本機帳本成員與目前活動名單不一致，所以旅遊小本本尚未同步。";
  }

  return {
    ok: true as const,
    localEntryId: created.expense.id,
    title: created.expense.title,
    amountCents: created.expense.amountCents,
    payerName: resolved.payer.displayName,
    participantNames,
    excludedNames,
    cloudSyncNotice
  };
}

async function handleExpenseInput(event: LineMessageEvent, text: string) {
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const blocks = splitExpenseBlocks(text);

  if (blocks.length === 0) {
    return getExpenseGuideText();
  }

  const successes: Array<{
    title: string;
    amountCents: number;
    payerName: string;
    participantNames: string[];
    excludedNames: string[];
    cloudSyncNotice?: string;
  }> = [];
  const failures: Array<{ block: string; reason: string }> = [];

  for (const block of blocks) {
    const parsed = parseExpenseBlock(block);

    if ("reason" in parsed) {
      failures.push(parsed);
      continue;
    }

    const zeroShare = parsed.shares.find((share) => Number(share.amount) === 0);

    if (zeroShare) {
      failures.push({
        block,
        reason: `若要記錄中途還款，請輸入：${parsed.payerName}還款${parsed.amount}給${zeroShare.name}`
      });
      continue;
    }

    let result: Awaited<ReturnType<typeof createParsedExpense>>;

    try {
      result = await createParsedExpense({
        groupId: group.groupId,
        event,
        parsed
      });
    } catch (error) {
      if (isDatabaseError(error)) {
        throw error;
      }

      failures.push({
        block,
        reason: error instanceof Error ? error.message : "建立支出失敗。"
      });
      continue;
    }

    if (!result.ok) {
      failures.push({
        block,
        reason: result.reply
      });
      continue;
    }

    successes.push(result);
  }

  if (successes.length === 0) {
    return [
      "格式不正確，請重新輸入。",
      "",
      "例如：",
      "晚餐1000我付",
      "晚餐1000我付 小明 小華分",
      "晚餐1000我付400小明200小華",
      "小八玩偶14000小華付小明借款",
      "小明跟小華借14000",
      "",
      ...failures.map((failure) => `- ${failure.block}：${failure.reason}`)
    ].join("\n");
  }

  const snapshot = await getSettlementSnapshot(group.groupId);
  const replyLines = [
    `已新增 ${successes.length} 筆支出：`,
    "",
    ...successes.map(
      (expense, index) =>
        `${index + 1}. ${expense.title}${formatAmountForDisplay(expense.amountCents)}｜${expense.payerName}付`
    )
  ];

  if (successes.length === 1 && successes[0]) {
    replyLines.push(
      "",
      "分攤成員：",
      formatMemberList(successes[0].participantNames),
      "",
      "未分攤：",
      successes[0].excludedNames.length > 0
        ? successes[0].excludedNames.join("、")
        : "無"
    );
  }

  if (failures.length > 0) {
    replyLines.push(
      "",
      "以下項目未新增，請確認格式：",
      "",
      ...failures.map((failure) => `- ${failure.block}：${failure.reason}`)
    );
  }

  const cloudNotices = [
    ...new Set(
      successes
        .map((success) => success.cloudSyncNotice)
        .filter((notice): notice is string => Boolean(notice))
    )
  ];
  if (cloudNotices.length > 0) {
    replyLines.push("", "旅遊小本本同步提醒：", ...cloudNotices);
  }

  replyLines.push("", buildSettlementText(buildSettlementLines(snapshot)));

  return replyLines.join("\n");
}

async function handleRepaymentInput(event: LineMessageEvent, text: string) {
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const parsed = parseRepaymentInput(text);

  if ("reason" in parsed) {
    return [parsed.reason, "", getRepaymentGuideText()].join("\n");
  }

  const { lineUserId } = getChatContext(event.source);
  const actorDisplayName = await resolveActorDisplayName(event);
  const active = await getConfirmedMemberIdsForActiveLedger(group.groupId);

  if (!active.ledger) {
    return getNoActiveLedgerText();
  }

  if (active.ledger.isCollectingMembers) {
    return "成員尚未確認，請先由活動建立者輸入「確認成員」。";
  }

  const payer = resolveMemberByName(active.participants, parsed.payerName, {
    lineUserId,
    actorDisplayName
  });

  if (!payer.ok) {
    return payer.reason;
  }

  const receiver = resolveMemberByName(active.participants, parsed.receiverName, {
    lineUserId,
    actorDisplayName
  });

  if (!receiver.ok) {
    return receiver.reason;
  }

  if (payer.member.memberId === receiver.member.memberId) {
    return "還款人與收款人不能是同一人。";
  }

  const amountCents = parseAmountToCents(parsed.amount);
  const beforeSnapshot = await getSettlementSnapshot(group.groupId);
  const outstanding = beforeSnapshot?.summary.settlement.find(
    (item) =>
      item.fromMemberId === payer.member.memberId &&
      item.toMemberId === receiver.member.memberId
  );

  if (!outstanding) {
    return `目前結算中沒有「${payer.member.displayName} → ${receiver.member.displayName}」的待還款項。`;
  }

  if (amountCents > outstanding.amountCents) {
    return [
      "還款金額超過目前待還金額。",
      "",
      `目前待還：${outstanding.amountDisplay}`,
      `本次輸入：${formatCents(amountCents)}`
    ].join("\n");
  }

  const createdRepayment = await createRepaymentInGroup({
    groupId: group.groupId,
    amount: parsed.amount,
    payerId: payer.member.memberId,
    receiverId: receiver.member.memberId
  });

  let cloudSyncNotice: string | undefined;
  if (lineUserId) {
    const { chatId } = getChatContext(event.source);
    const cloudResult = await syncTravelRepaymentReliably({
      localEntryId: createdRepayment.repayment.id,
      chatId,
      actorLineUserId: lineUserId,
      payerName: payer.member.displayName,
      receiverName: receiver.member.displayName,
      amountCents: createdRepayment.repayment.amountCents,
      occurredAt: createdRepayment.repayment.createdAt.toISOString()
    });
    if (cloudResult.status === "warning") {
      cloudSyncNotice = cloudResult.message;
    }
  }

  const remainingCents = outstanding.amountCents - amountCents;
  const afterSnapshot = await getSettlementSnapshot(group.groupId);

  return [
    "已記錄還款：",
    `${payer.member.displayName} → ${receiver.member.displayName} ${formatCents(amountCents)}`,
    ...(cloudSyncNotice ? ["", "旅遊小本本同步提醒：", cloudSyncNotice] : []),
    "",
    `原待還：${outstanding.amountDisplay}`,
    remainingCents > 0 ? `剩餘：${formatCents(remainingCents)}` : "此筆已還清。",
    "",
    buildSettlementText(buildSettlementLines(afterSnapshot))
  ].join("\n");
}

async function handleCorrectRepaymentPrompt(event: LineMessageEvent) {
  const { chatId, lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);
  if (!group.ok) {
    return group.reply;
  }

  const recent = await getRecentRepayments(group.groupId, 50);
  if (!recent.activeLedger) {
    return getNoActiveLedgerText();
  }
  if (recent.repayments.length === 0) {
    return "目前沒有可更正的還款紀錄。";
  }
  if (!lineUserId) {
    return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
  }
  const active = await getConfirmedMemberIdsForActiveLedger(group.groupId);
  const displayNameByMemberId = new Map(
    active.participants.map((participant) => [
      participant.memberId,
      participant.displayName
    ])
  );

  await createPendingAction({
    groupId: group.groupId,
    chatId,
    requesterLineUserId: lineUserId,
    actionType: PendingActionType.awaiting_expense_details,
    targetLedgerId: recent.activeLedger.id,
    payload: { stage: "select-repayment-to-correct" }
  });

  return [
    "目前還款紀錄：",
    "",
    ...recent.repayments.map(
      (repayment, index) =>
        `${index + 1}. ${displayNameByMemberId.get(repayment.payerId) ?? repayment.payer.name} → ${displayNameByMemberId.get(repayment.receiverId) ?? repayment.receiver.name} ${formatCents(repayment.amountCents)}`
    ),
    "",
    "請輸入要更正的編號。",
    "如誤按可輸入「取消」，或直接輸入其他指令。"
  ].join("\n");
}

async function handleCorrectRepaymentSelection(
  event: LineMessageEvent,
  text: string,
  targetLedgerId: string
) {
  const { chatId, lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);
  if (!group.ok) {
    return group.reply;
  }
  if (!lineUserId) {
    return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
  }
  const selectedIndex = /^\d+$/u.test(text.trim())
    ? Number(text.trim()) - 1
    : -1;
  const repayments = await db.repayment.findMany({
    where: { groupId: group.groupId, ledgerId: targetLedgerId },
    include: { payer: true, receiver: true },
    orderBy: { createdAt: "desc" },
    take: 50
  });
  const repayment = selectedIndex >= 0 ? repayments[selectedIndex] : undefined;
  if (!repayment) {
    return "找不到這筆還款，請重新輸入清單中的編號。";
  }
  const active = await getConfirmedMemberIdsForActiveLedger(group.groupId);
  const payerDisplayName =
    active.participants.find(
      (participant) => participant.memberId === repayment.payerId
    )?.displayName ?? repayment.payer.name;
  const receiverDisplayName =
    active.participants.find(
      (participant) => participant.memberId === repayment.receiverId
    )?.displayName ?? repayment.receiver.name;

  await createPendingAction({
    groupId: group.groupId,
    chatId,
    requesterLineUserId: lineUserId,
    actionType: PendingActionType.awaiting_expense_details,
    targetExpenseId: repayment.id,
    targetLedgerId,
    payload: { stage: "enter-corrected-repayment" }
  });

  return [
    `準備更正：${payerDisplayName} → ${receiverDisplayName} ${formatCents(repayment.amountCents)}`,
    "",
    "請重新輸入完整的新還款內容。",
    `例如：${payerDisplayName}還款1000給${receiverDisplayName}`,
    "",
    "第一版只允許更正金額，不允許更換還款人或收款人。",
    "放棄請輸入「取消」。"
  ].join("\n");
}

async function handleCorrectRepaymentDetails(
  event: LineMessageEvent,
  text: string,
  targetLedgerId: string,
  targetRepaymentId: string
) {
  const { chatId, lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);
  if (!group.ok) {
    return group.reply;
  }
  if (!lineUserId) {
    return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
  }

  const oldRepayment = await db.repayment.findFirst({
    where: {
      id: targetRepaymentId,
      groupId: group.groupId,
      ledgerId: targetLedgerId
    },
    include: { payer: true, receiver: true }
  });
  if (!oldRepayment) {
    await clearPendingAction({
      chatId,
      requesterLineUserId: lineUserId,
      actionType: PendingActionType.awaiting_expense_details
    });
    return "原還款已不存在，更正操作已取消。";
  }

  const activeLedger = await getActiveLedger(group.groupId);
  if (!activeLedger || activeLedger.id !== targetLedgerId) {
    await clearPendingAction({
      chatId,
      requesterLineUserId: lineUserId,
      actionType: PendingActionType.awaiting_expense_details
    });
    return "目前活動已變更，為避免改錯帳本，本次更正已取消。";
  }

  const parsed = parseRepaymentInput(text);
  if ("reason" in parsed) {
    return `${parsed.reason}\n請重新輸入，或輸入「取消」。`;
  }

  const actorDisplayName = await resolveActorDisplayName(event);
  const active = await getConfirmedMemberIdsForActiveLedger(group.groupId);
  const payer = resolveMemberByName(active.participants, parsed.payerName, {
    lineUserId,
    actorDisplayName
  });
  const receiver = resolveMemberByName(active.participants, parsed.receiverName, {
    lineUserId,
    actorDisplayName
  });
  if (!payer.ok) {
    return `${payer.reason}\n請重新輸入，或輸入「取消」。`;
  }
  if (!receiver.ok) {
    return `${receiver.reason}\n請重新輸入，或輸入「取消」。`;
  }
  if (
    payer.member.memberId !== oldRepayment.payerId ||
    receiver.member.memberId !== oldRepayment.receiverId
  ) {
    return [
      "安全限制：更正還款只能修改金額，不能更換還款人或收款人。",
      `原紀錄：${payer.member.displayName} → ${receiver.member.displayName}`,
      "若人物輸入錯誤，請取消後另行處理。"
    ].join("\n");
  }

  const amountCents = parseAmountToCents(parsed.amount);
  const beforeSnapshot = await getSettlementSnapshot(group.groupId);
  const remaining =
    beforeSnapshot?.summary.settlement.find(
      (item) =>
        item.fromMemberId === oldRepayment.payerId &&
        item.toMemberId === oldRepayment.receiverId
    )?.amountCents ?? 0;
  const maximumCorrectedAmount = remaining + oldRepayment.amountCents;
  if (amountCents > maximumCorrectedAmount) {
    return [
      "更正後的還款金額超過這組成員原本可償還的金額。",
      `可更正上限：${formatCents(maximumCorrectedAmount)}`,
      `本次輸入：${formatCents(amountCents)}`
    ].join("\n");
  }

  const created = await createRepaymentInGroup({
    groupId: group.groupId,
    amount: parsed.amount,
    payerId: payer.member.memberId,
    receiverId: receiver.member.memberId
  });
  const newCloudResult = await syncTravelRepaymentReliably({
    localEntryId: created.repayment.id,
    chatId,
    actorLineUserId: lineUserId,
    payerName: payer.member.displayName,
    receiverName: receiver.member.displayName,
    amountCents: created.repayment.amountCents,
    occurredAt: created.repayment.createdAt.toISOString()
  });

  await db.repayment.delete({ where: { id: oldRepayment.id } });
  const voidResult = await syncTravelExpenseVoidReliably({
    localEntryId: oldRepayment.id,
    entryKind: "repayment",
    chatId,
    actorLineUserId: lineUserId,
    reason: `Corrected by LINE repayment ${created.repayment.id}`,
    waitForRepaymentLocalEntryId: created.repayment.id
  });
  await clearPendingAction({
    chatId,
    requesterLineUserId: lineUserId,
    actionType: PendingActionType.awaiting_expense_details
  });

  const notices = [
    newCloudResult.status === "warning" ? newCloudResult.message : undefined,
    voidResult.status === "warning" ? voidResult.message : undefined
  ].filter((notice): notice is string => Boolean(notice));
  const afterSnapshot = await getSettlementSnapshot(group.groupId);

  return [
    "已完成還款更正：",
    `原紀錄：${payer.member.displayName} → ${receiver.member.displayName} ${formatCents(oldRepayment.amountCents)}（已作廢）`,
    `新紀錄：${payer.member.displayName} → ${receiver.member.displayName} ${formatCents(amountCents)}`,
    ...(notices.length > 0
      ? ["", "旅遊小本本同步提醒：", ...new Set(notices)]
      : []),
    "",
    buildSettlementText(buildSettlementLines(afterSnapshot))
  ].join("\n");
}

async function handleRecentExpenses(event: LineMessageEvent) {
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const [recent, recentRepayments] = await Promise.all([
    getRecentExpenses(group.groupId, 50),
    getRecentRepayments(group.groupId, 50)
  ]);

  if (!recent.activeLedger) {
    return getNoActiveLedgerText();
  }

  const expenses = [...recent.expenses].reverse();
  const borrowingExpenses = expenses.filter((expense) => expense.notes === "借款");
  const regularExpenses = expenses.filter((expense) => expense.notes !== "借款");
  const expenseLines =
    regularExpenses.length > 0
      ? regularExpenses.map((expense) => `${expense.title}${formatAmountForDisplay(expense.amountCents)}`)
      : ["目前沒有支出。"];
  const borrowingLines = borrowingExpenses.map((expense) => {
    const borrower = expense.participants[0]?.member.name ?? "未知成員";
    return `${borrower} → 跟${expense.payer.name}借${formatAmountForDisplay(expense.amountCents)}`;
  });
  const repayments = [...recentRepayments.repayments].reverse();
  const repaymentLines = repayments.map(
    (repayment) =>
      `${repayment.payer.name} → ${repayment.receiver.name} ${formatCents(repayment.amountCents)}`
  );
  const snapshot = await getSettlementSnapshot(group.groupId);

  return [
    "目前支出：",
    "",
    ...expenseLines,
    ...(borrowingLines.length > 0 ? ["", "借款紀錄：", "", ...borrowingLines] : []),
    ...(repaymentLines.length > 0 ? ["", "還款紀錄：", "", ...repaymentLines] : []),
    "",
    buildSettlementText(buildSettlementLines(snapshot))
  ].join("\n");
}

async function handleDeleteExpensePrompt(event: LineMessageEvent) {
  const { chatId, lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const recent = await getRecentExpenses(group.groupId, 50);

  if (!recent.activeLedger) {
    return getNoActiveLedgerText();
  }

  if (recent.expenses.length === 0) {
    return "目前沒有可刪除的支出。";
  }

  if (!lineUserId) {
    return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
  }

  await createPendingAction({
    groupId: group.groupId,
    chatId,
    requesterLineUserId: lineUserId,
    actionType: PendingActionType.delete_recent_expense,
    targetLedgerId: recent.activeLedger.id
  });
  const expenses = [...recent.expenses].reverse();

  return [
    "目前支出：",
    "",
    ...expenses.map((expense) => `${expense.title}${formatAmountForDisplay(expense.amountCents)}`),
    "",
    "請輸入要刪除的項目名稱。",
    "如誤按可輸入「取消」，或直接輸入其他指令。"
  ].join("\n");
}

function findExpenseByInput<
  T extends { title: string; amountCents: number }
>(expenses: T[], input: string) {
  const target = normalizeName(input);
  return expenses.find((item) => {
    const label = `${item.title}${formatAmountForDisplay(item.amountCents)}`;
    return normalizeName(label) === target || normalizeName(item.title) === target;
  });
}

async function handleCorrectExpensePrompt(event: LineMessageEvent) {
  const { chatId, lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const recent = await getRecentExpenses(group.groupId, 50);
  if (!recent.activeLedger) {
    return getNoActiveLedgerText();
  }
  if (recent.expenses.length === 0) {
    return "目前沒有可更正的支出。";
  }
  if (!lineUserId) {
    return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
  }

  await createPendingAction({
    groupId: group.groupId,
    chatId,
    requesterLineUserId: lineUserId,
    actionType: PendingActionType.awaiting_expense_details,
    targetLedgerId: recent.activeLedger.id,
    payload: { stage: "select-expense-to-correct" }
  });

  return [
    "目前支出：",
    "",
    ...recent.expenses.map(
      (expense, index) =>
        `${index + 1}. ${expense.title}${formatAmountForDisplay(expense.amountCents)}`
    ),
    "",
    "請輸入要更正的編號或項目名稱。",
    "如誤按可輸入「取消」，或直接輸入其他指令。"
  ].join("\n");
}

async function handleCorrectExpenseSelection(
  event: LineMessageEvent,
  text: string,
  targetLedgerId: string
) {
  const { chatId, lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);
  if (!group.ok) {
    return group.reply;
  }
  if (!lineUserId) {
    return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
  }

  const expenses = await db.expense.findMany({
    where: { groupId: group.groupId, ledgerId: targetLedgerId },
    orderBy: { createdAt: "desc" },
    take: 50
  });
  const selectedIndex = /^\d+$/u.test(text.trim())
    ? Number(text.trim()) - 1
    : -1;
  const expense =
    selectedIndex >= 0
      ? expenses[selectedIndex]
      : findExpenseByInput(expenses, text);
  if (!expense) {
    return "找不到這筆支出，請重新輸入項目名稱。";
  }

  await createPendingAction({
    groupId: group.groupId,
    chatId,
    requesterLineUserId: lineUserId,
    actionType: PendingActionType.awaiting_expense_details,
    targetExpenseId: expense.id,
    targetLedgerId,
    payload: { stage: "enter-corrected-expense" }
  });

  return [
    `準備更正：${expense.title}${formatAmountForDisplay(expense.amountCents)}`,
    "",
    "請重新輸入完整的新支出內容。",
    "例如：晚餐1200濠濠付",
    "",
    "新內容成功建立後，舊紀錄才會作廢。",
    "放棄請輸入「取消」。"
  ].join("\n");
}

async function handleCorrectExpenseDetails(
  event: LineMessageEvent,
  text: string,
  targetLedgerId: string,
  targetExpenseId: string
) {
  const { chatId, lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);
  if (!group.ok) {
    return group.reply;
  }
  if (!lineUserId) {
    return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
  }

  const oldExpense = await db.expense.findFirst({
    where: {
      id: targetExpenseId,
      groupId: group.groupId,
      ledgerId: targetLedgerId
    }
  });
  if (!oldExpense) {
    await clearPendingAction({
      chatId,
      requesterLineUserId: lineUserId,
      actionType: PendingActionType.awaiting_expense_details
    });
    return "原支出已不存在，更正操作已取消。";
  }
  const activeLedger = await getActiveLedger(group.groupId);
  if (!activeLedger || activeLedger.id !== targetLedgerId) {
    await clearPendingAction({
      chatId,
      requesterLineUserId: lineUserId,
      actionType: PendingActionType.awaiting_expense_details
    });
    return "目前活動已變更，為避免改錯帳本，本次更正已取消。";
  }

  const blocks = splitExpenseBlocks(text);
  if (blocks.length !== 1 || !blocks[0]) {
    return "更正時一次只能輸入一筆完整支出，請重新輸入。";
  }
  const parsed = parseExpenseBlock(blocks[0]);
  if ("reason" in parsed) {
    return `無法讀取新的支出內容：${parsed.reason}\n請重新輸入，或輸入「取消」。`;
  }
  const zeroShare = parsed.shares.find((share) => Number(share.amount) === 0);
  if (zeroShare) {
    return `若要記錄還款，請另行輸入：${parsed.payerName}還款${parsed.amount}給${zeroShare.name}`;
  }

  const corrected = await createParsedExpense({
    groupId: group.groupId,
    event,
    parsed
  });
  if (!corrected.ok) {
    return `${corrected.reply}\n請重新輸入，或輸入「取消」。`;
  }

  await db.expense.delete({ where: { id: oldExpense.id } });
  const voidResult = await syncTravelExpenseVoidReliably({
    localEntryId: oldExpense.id,
    entryKind: oldExpense.notes === "借款" ? "borrowing" : "expense",
    chatId,
    actorLineUserId: lineUserId,
    reason: `Corrected by LINE entry ${corrected.localEntryId}`,
    waitForExpenseLocalEntryId: corrected.localEntryId
  });
  await clearPendingAction({
    chatId,
    requesterLineUserId: lineUserId,
    actionType: PendingActionType.awaiting_expense_details
  });

  const snapshot = await getSettlementSnapshot(group.groupId);
  const notices = [corrected.cloudSyncNotice, voidResult.status === "warning"
    ? voidResult.message
    : undefined].filter((notice): notice is string => Boolean(notice));

  return [
    "已完成支出更正：",
    `原紀錄：${oldExpense.title}${formatAmountForDisplay(oldExpense.amountCents)}（已作廢）`,
    `新紀錄：${corrected.title}${formatAmountForDisplay(corrected.amountCents)}｜${corrected.payerName}付`,
    ...(notices.length > 0
      ? ["", "旅遊小本本同步提醒：", ...new Set(notices)]
      : []),
    "",
    buildSettlementText(buildSettlementLines(snapshot))
  ].join("\n");
}

async function handleDeleteExpenseByName(
  event: LineMessageEvent,
  text: string,
  targetLedgerId: string
) {
  const { chatId, lineUserId } = getChatContext(event.source);
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const expenses = await db.expense.findMany({
    where: {
      groupId: group.groupId,
      ledgerId: targetLedgerId
    },
    orderBy: {
      createdAt: "desc"
    },
    take: 50
  });
  const expense = findExpenseByInput(expenses, text);

  if (!expense) {
    return "找不到這筆支出，請重新輸入項目名稱。";
  }

  await db.expense.delete({
    where: {
      id: expense.id
    }
  });
  const cloudResult = lineUserId
    ? await syncTravelExpenseVoidReliably({
        localEntryId: expense.id,
        entryKind: expense.notes === "借款" ? "borrowing" : "expense",
        chatId,
        actorLineUserId: lineUserId
      })
    : { status: "not_bound" as const };
  await clearPendingAction({
    chatId,
    requesterLineUserId: lineUserId,
    actionType: PendingActionType.delete_recent_expense
  });

  const snapshot = await getSettlementSnapshot(group.groupId);

  const replyLines = [
    `已刪除支出：${expense.title}${formatAmountForDisplay(expense.amountCents)}`,
    ""
  ];
  if (cloudResult.status === "warning") {
    replyLines.push("旅遊小本本同步提醒：", cloudResult.message, "");
  }
  replyLines.push(buildSettlementText(buildSettlementLines(snapshot)));
  return replyLines.join("\n");
}

async function handleSettlement(event: LineMessageEvent) {
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const snapshot = await getSettlementSnapshot(group.groupId);

  if (!snapshot?.activeLedger) {
    return getNoActiveLedgerText();
  }

  return buildSettlementText(buildSettlementLines(snapshot));
}

async function handleLedgerSettlement(event: LineMessageEvent) {
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const snapshot = await getSettlementSnapshot(group.groupId);

  if (!snapshot?.activeLedger) {
    return getNoActiveLedgerText();
  }

  return getSettlementSummaryText({
    activityName: snapshot.activeLedger.name,
    totalExpenseDisplay: snapshot.summary.totalExpenseDisplay,
    transfers: snapshot.summary.settlement
  });
}

async function handleMvp(event: LineMessageEvent) {
  const group = await getGroupIdOrReply(event);

  if (!group.ok) {
    return group.reply;
  }

  const snapshot = await getActiveLedgerExpenseMvp(group.groupId);

  if (!snapshot?.activeLedger) {
    return getNoActiveLedgerText();
  }

  if (!snapshot.winner) {
    return `目前活動：${snapshot.activeLedger.name}\n目前還沒有支出資料，無法選出代墊 MVP。`;
  }

  return getMvpText({
    activityName: snapshot.activeLedger.name,
    memberName: snapshot.winner.memberName,
    advanceCount: snapshot.winner.advanceCount,
    totalPaidCents: snapshot.winner.totalPaidCents
  });
}

async function continuePaymentSetup(lineUserId: string, draft: PaymentSetupDraft) {
  const [nextSelection, ...remainingSelections] = draft.pendingSelections;
  const nextDraft = defaultPaymentSetupDraft({
    ...draft,
    pendingSelections: remainingSelections
  });

  if (nextSelection === 1) {
    await updateLineUserProfileDraft(lineUserId, PAYMENT_SETUP_STEPS.awaitingBankInfo, nextDraft);
    return getBankAccountPrompt();
  }

  if (nextSelection === 4) {
    await updateLineUserProfileDraft(lineUserId, PAYMENT_SETUP_STEPS.awaitingOtherMethod, nextDraft);
    return getOtherPaymentPrompt();
  }

  if (nextSelection === 5) {
    await updateLineUserProfileDraft(lineUserId, PAYMENT_SETUP_STEPS.awaitingNote, nextDraft);
    return getPaymentNotePrompt();
  }

  await db.lineUserProfile.update({
    where: {
      lineUserId
    },
    data: {
      memberName: draft.memberName,
      acceptBankTransfer: draft.acceptBankTransfer,
      bankName: draft.bankName,
      bankAccount: draft.bankAccount,
      acceptLinePay: draft.acceptLinePay,
      acceptCash: draft.acceptCash,
      paymentNote: draft.paymentNote,
      setupState: null,
      setupDraft: Prisma.JsonNull
    }
  });

  return formatPaymentSummary(draft);
}

async function handlePaymentSetupResponse(lineUserId: string, text: string) {
  const profile = await getOrCreateLineUserProfile(lineUserId);
  const step = profile.setupState as PaymentSetupStep | null;

  if (!step) {
    return null;
  }

  const normalized = text.trim();
  const draft = getCurrentPaymentDraft(profile);

  if (normalized === "取消") {
    await updateLineUserProfileDraft(lineUserId, null, null);
    return "已取消設定。";
  }

  if (step === PAYMENT_SETUP_STEPS.awaitingMethodChoice) {
    const selection = parsePaymentSelectionInput(normalized);

    if (!selection.ok) {
      return getPaymentSelectionInvalidText();
    }

    const nextDraft = defaultPaymentSetupDraft({
      ...draft,
      acceptLinePay: draft.acceptLinePay || selection.selections.includes(2),
      acceptCash: draft.acceptCash || selection.selections.includes(3),
      pendingSelections: selection.selections.filter(
        (value) => value === 1 || value === 4 || value === 5
      )
    });

    return continuePaymentSetup(lineUserId, nextDraft);
  }

  if (step === PAYMENT_SETUP_STEPS.awaitingBankInfo) {
    if (!normalized.includes("/")) {
      return getBankAccountInvalidPrompt();
    }

    return continuePaymentSetup(
      lineUserId,
      defaultPaymentSetupDraft({
        ...draft,
        acceptBankTransfer: true,
        bankName: "銀行帳戶",
        bankAccount: normalized
      })
    );
  }

  if (step === PAYMENT_SETUP_STEPS.awaitingOtherMethod) {
    return continuePaymentSetup(
      lineUserId,
      defaultPaymentSetupDraft({
        ...draft,
        acceptBankTransfer: true,
        bankName: "其他",
        bankAccount: normalized
      })
    );
  }

  if (step === PAYMENT_SETUP_STEPS.awaitingNote) {
    return continuePaymentSetup(
      lineUserId,
      defaultPaymentSetupDraft({
        ...draft,
        paymentNote: normalized
      })
    );
  }

  return null;
}

async function startPaymentSetup(lineUserId: string) {
  const profile = await getOrCreateLineUserProfile(lineUserId);
  const draft = defaultPaymentSetupDraft({
    memberName: profile.memberName,
    acceptBankTransfer: profile.acceptBankTransfer,
    bankName: profile.bankName,
    bankAccount: profile.bankAccount,
    acceptLinePay: profile.acceptLinePay,
    acceptCash: profile.acceptCash,
    paymentNote: profile.paymentNote
  });

  await updateLineUserProfileDraft(lineUserId, PAYMENT_SETUP_STEPS.awaitingMethodChoice, draft);
  return getPaymentSetupMenuText();
}

async function handleMessageEvent(event: LineMessageEvent): Promise<LineTextReplyPayload | null> {
  const { chatId, chatType, lineUserId } = getChatContext(event.source);
  const rawText = event.message.text.trim();

  console.log("LINE text received", {
    chatId,
    chatType,
    lineUserId,
    text: rawText
  });

  if (!rawText || (chatType !== "user" && isUrlLikeText(rawText))) {
    return null;
  }

  if (chatType === "user") {
    if (!lineUserId) {
      return "小二找不到你的 LINE 使用者資訊，請稍後再試。";
    }

    let parsed = parseLineCommand(rawText);
    const personalPendingReply = await handlePersonalLedgerPendingResponse(
      event,
      rawText,
      parsed
    );
    if (personalPendingReply) {
      return personalPendingReply;
    }

    parsed = await resolveContextualPersonalCommand(event, rawText, parsed);

    if (parsed.kind === "shortcut") {
      const context = await getActiveMenuContext(chatId, lineUserId);
      const personalNumericCommand = resolvePersonalAccountingNumericCommand({
        chatType,
        menuMode: resolveMenuModeFromContext(context),
        command: parsed,
        hasPersonalPendingAction: false
      });

      if (personalNumericCommand) {
        parsed = personalNumericCommand;
      }
    }

    if (isPersonalLedgerCommand(parsed)) {
      return handlePersonalLedgerCommand(event, parsed);
    }

    // Explicit menu actions must not be saved as free-form payment notes.
    if (parsed.kind === "usage-help") {
      return getUsageGuideText();
    }
    if (parsed.kind === "group-help") {
      return getGroupGuideText();
    }
    if (parsed.kind === "xiaoer-help") {
      return showMenu(event, "xiaoer");
    }
    if (parsed.kind === "settlement-help") {
      return showMenu(event, "settlement");
    }

    const paymentReply = await handlePaymentSetupResponse(lineUserId, rawText);
    if (paymentReply) {
      return paymentReply;
    }

    if (parsed.kind === "ignored") {
      const personalExpenseReply = await handlePersonalExpenseInput(event, rawText);
      if (personalExpenseReply) {
        return personalExpenseReply;
      }
    }

    if (parsed.kind === "shortcut") {
      parsed = await resolveShortcutCommand(event, parsed.number, parsed.payload);
    }

    if (isPersonalLedgerCommand(parsed)) {
      return handlePersonalLedgerCommand(event, parsed);
    }

    if (parsed.kind === "start-payment-setup") {
      return startPaymentSetup(lineUserId);
    }

    if (parsed.kind === "view-payment-settings") {
      const profile = await getOrCreateLineUserProfile(lineUserId);
      return formatPaymentSummary(profile);
    }

    if (parsed.kind === "menu-context-required") {
      return getMenuContextExpiredPrompt();
    }

    if (parsed.kind !== "ignored") {
      return "這個功能請在 LINE 群組中使用。";
    }

    return null;
  }

  if (rawText === "設定") {
    return null;
  }

  const travelPairingCode = parseTravelPairingCommand(rawText);
  if (travelPairingCode) {
    try {
      await redeemTravelPairing({
        pairingCode: travelPairingCode,
        chatId,
        chatType
      });
      const roster = await getTravelTripRoster(chatId);
      const group = await getGroupIdOrReply(event);

      if (!roster || !group.ok) {
        return [
          "已完成旅遊小本本連動。",
          "目前無法讀取行程成員；小二既有帳本不受影響，請稍後再同步。"
        ].join("\n");
      }

      if (!lineUserId) {
        return [
          `已完成旅遊小本本連動：${roster.tripTitle}`,
          "",
          `已讀取成員：${formatMemberList(roster.members)}`,
          "",
          "LINE 未提供操作者身分，因此尚未建立小二活動。"
        ].join("\n");
      }

      const existingLedger = await getActiveLedger(group.groupId);
      if (existingLedger) {
        return [
          `已完成旅遊小本本連動：${roster.tripTitle}`,
          "",
          `已讀取成員：${formatMemberList(roster.members)}`,
          "",
          `目前已有進行中的活動「${existingLedger.name}」，為避免覆蓋既有帳目，尚未自動替換。`
        ].join("\n");
      }

      await createLedgerForGroup(group.groupId, roster.tripTitle, {
        lineUserId,
        displayName: roster.members[0]!
      });
      if (roster.members.length > 1) {
        await addMembersToCollectingLedger({
          groupId: group.groupId,
          requesterLineUserId: lineUserId,
          names: roster.members.slice(1)
        });
      }

      return [
        `已完成旅遊小本本連動：${roster.tripTitle}`,
        "",
        "已從旅遊小本本帶入成員：",
        formatMemberList(roster.members),
        "",
        "請確認名單；正確請輸入「確認成員」。",
        "這些成員不必先註冊或綁定 LINE。"
      ].join("\n");
    } catch (error) {
      console.error("Travel journal pairing failed", { chatType, error });
      return getTravelPairingErrorMessage(error);
    }
  }

  const travelMemberLinkCode = parseTravelMemberLinkCommand(rawText);
  if (travelMemberLinkCode) {
    if (!lineUserId) {
      return "LINE 沒有提供你的使用者識別，暫時無法連結旅程成員。";
    }
    try {
      await redeemTravelMemberLink({
        pairingCode: travelMemberLinkCode,
        chatId,
        lineUserId
      });
      return "已完成你的 LINE 身分與旅遊小本本成員連結。";
    } catch (error) {
      console.error("Travel journal member linking failed", { chatType, error });
      return getTravelPairingErrorMessage(error);
    }
  }

  let parsed = parseLineCommand(rawText);
  const correctionPendingState = lineUserId
    ? await getPendingActionState({
        chatId,
        requesterLineUserId: lineUserId,
        actionType: PendingActionType.awaiting_expense_details
      })
    : null;

  if (correctionPendingState?.pending) {
    if (parsed.kind === "cancel") {
      await clearPendingAction({
        chatId,
        requesterLineUserId: lineUserId,
        actionType: PendingActionType.awaiting_expense_details
      });
      return "已取消更正操作。";
    }

    const payload =
      correctionPendingState.pending.payload &&
      typeof correctionPendingState.pending.payload === "object" &&
      !Array.isArray(correctionPendingState.pending.payload)
        ? correctionPendingState.pending.payload
        : null;
    const stage =
      payload && "stage" in payload && typeof payload.stage === "string"
        ? payload.stage
        : null;

    if (
      stage === "select-expense-to-correct" &&
      correctionPendingState.pending.targetLedgerId &&
      (parsed.kind === "ignored" || /^\d+$/u.test(rawText))
    ) {
      return handleCorrectExpenseSelection(
        event,
        rawText,
        correctionPendingState.pending.targetLedgerId
      );
    }

    if (
      stage === "select-repayment-to-correct" &&
      correctionPendingState.pending.targetLedgerId &&
      /^\d+$/u.test(rawText)
    ) {
      return handleCorrectRepaymentSelection(
        event,
        rawText,
        correctionPendingState.pending.targetLedgerId
      );
    }

    if (
      stage === "enter-corrected-repayment" &&
      correctionPendingState.pending.targetLedgerId &&
      correctionPendingState.pending.targetExpenseId &&
      (parsed.kind === "repayment" || parsed.kind === "ignored")
    ) {
      return handleCorrectRepaymentDetails(
        event,
        rawText,
        correctionPendingState.pending.targetLedgerId,
        correctionPendingState.pending.targetExpenseId
      );
    }

    if (parsed.kind !== "ignored") {
      await clearPendingAction({
        chatId,
        requesterLineUserId: lineUserId,
        actionType: PendingActionType.awaiting_expense_details
      });
    } else if (
      stage === "enter-corrected-expense" &&
      correctionPendingState.pending.targetLedgerId &&
      correctionPendingState.pending.targetExpenseId
    ) {
      return handleCorrectExpenseDetails(
        event,
        rawText,
        correctionPendingState.pending.targetLedgerId,
        correctionPendingState.pending.targetExpenseId
      );
    } else {
      await clearPendingAction({
        chatId,
        requesterLineUserId: lineUserId,
        actionType: PendingActionType.awaiting_expense_details
      });
      return "更正操作已失效，請重新輸入「更正支出」或「更正還款」。";
    }
  }

  const deletePendingState = lineUserId
    ? await getPendingActionState({
        chatId,
        requesterLineUserId: lineUserId,
        actionType: PendingActionType.delete_recent_expense
      })
    : null;

  if (deletePendingState?.pending) {
    if (rawText === "取消") {
      await clearPendingAction({
        chatId,
        requesterLineUserId: lineUserId,
        actionType: PendingActionType.delete_recent_expense
      });
      return "已取消刪除支出。";
    }

    if (parsed.kind !== "ignored" || looksLikeExpenseInput(rawText)) {
      await clearPendingAction({
        chatId,
        requesterLineUserId: lineUserId,
        actionType: PendingActionType.delete_recent_expense
      });
    } else {
      if (!deletePendingState.pending.targetLedgerId) {
        await clearPendingAction({
          chatId,
          requesterLineUserId: lineUserId,
          actionType: PendingActionType.delete_recent_expense
        });
        return "刪除操作已失效，請重新輸入「刪除支出」。";
      }

      return handleDeleteExpenseByName(
        event,
        rawText,
        deletePendingState.pending.targetLedgerId
      );
    }
  }

  const archivePendingState = lineUserId
    ? await getPendingActionState({
        chatId,
        requesterLineUserId: lineUserId,
        actionType: PendingActionType.archive_active_ledger
      })
    : null;

  if (archivePendingState?.pending) {
    if (rawText === "取消") {
      await clearPendingAction({
        chatId,
        requesterLineUserId: lineUserId,
        actionType: PendingActionType.archive_active_ledger
      });
      return "已取消封存帳本。";
    }

    if (rawText !== "確認") {
      return "若要封存請輸入「確認」，放棄請輸入「取消」。";
    }

    if (!archivePendingState.pending.targetLedgerId) {
      await clearPendingAction({
        chatId,
        requesterLineUserId: lineUserId,
        actionType: PendingActionType.archive_active_ledger
      });
      return "封存操作已失效，請重新輸入「封存帳本」。";
    }

    return handleArchiveLedgerConfirmation(
      event,
      archivePendingState.pending.targetLedgerId
    );
  }

  const activityNamePendingState = lineUserId
    ? await getPendingActionState({
        chatId,
        requesterLineUserId: lineUserId,
        actionType: PendingActionType.awaiting_activity_name
      })
    : null;

  if (activityNamePendingState?.pending) {
    if (parsed.kind === "cancel") {
      await clearPendingAction({
        chatId,
        requesterLineUserId: lineUserId,
        actionType: PendingActionType.awaiting_activity_name
      });
      return "已取消建立活動。";
    }

    if (parsed.kind === "xiaoer-help" || parsed.kind === "settlement-help") {
      await clearPendingAction({
        chatId,
        requesterLineUserId: lineUserId,
        actionType: PendingActionType.awaiting_activity_name
      });
    } else if (parsed.kind === "ignored") {
      return handleCreateLedger(event, rawText);
    }
  }

  if (parsed.kind === "shortcut") {
    parsed = await resolveShortcutCommand(event, parsed.number, parsed.payload);
  }

  switch (parsed.kind) {
    case "menu-context-required":
      return getMenuContextExpiredPrompt();

    case "xiaoer-help":
      return showMenu(event, "xiaoer");

    case "usage-help":
      return getUsageGuideText();

    case "group-help":
      return getGroupGuideText();

    case "settlement-help":
      return showMenu(event, "settlement");

    case "personal-ledger-menu":
    case "personal-ledger-start":
    case "personal-ledger-current":
    case "personal-ledger-details":
    case "personal-ledger-delete-last":
    case "personal-ledger-end":
    case "personal-ledger-history":
      return "大人，個人記帳請私訊小二輸入【記帳】，不需建立活動，也不會影響群組分帳唷～";

    case "current-settlement":
      return handleSettlement(event);

    case "ledger-settlement":
      return handleLedgerSettlement(event);

    case "mvp":
      return handleMvp(event);

    case "member-management-help":
      return [
        "加入活動請輸入：+",
        "退出活動請輸入：-",
        "手動新增成員：新增成員 小明 小華",
        "手動刪除成員：刪除成員 小明"
      ].join("\n");

    case "current-ledger":
      return handleCurrentLedger(event);

    case "list-ledgers":
      return handleListLedgers(event);

    case "switch-ledger-help":
      return "請輸入：切換活動 活動名稱\n可先輸入「查看帳本」確認名稱。";

    case "switch-ledger":
      return handleSwitchLedger(event, parsed.name);

    case "close-ledger":
      return handleCloseLedger(event);

    case "archive-ledger":
      return handleArchiveLedgerPrompt(event, parsed.name);

    case "create-ledger-help":
      return handleCreateLedgerPrompt(event);

    case "create-ledger":
      return parsed.name ? handleCreateLedger(event, parsed.name) : "請輸入：建立活動 活動名稱";

    case "join-activity":
      return handleJoinOrLeave(event, "join");

    case "leave-activity":
      return handleJoinOrLeave(event, "leave");

    case "add-members":
      return handleAddMembers(event, parsed.names);

    case "remove-member":
      return handleRemoveMember(event, parsed.name);

    case "confirm-members":
      return handleConfirmMembers(event);

    case "start-payment-setup":
      return getPaymentSetupGuideText();

    case "expense-help": {
      const inlineExpense = rawText.startsWith("新增支出")
        ? rawText.replace(/^新增支出\s*/u, "").trim()
        : "";

      if (inlineExpense) {
        return handleExpenseInput(event, inlineExpense);
      }

      return getExpenseGuideText();
    }

    case "repayment-help":
      return getRepaymentGuideText();

    case "repayment":
      return handleRepaymentInput(event, parsed.text);

    case "recent-expenses":
      return handleRecentExpenses(event);

    case "delete-last-expense":
      return handleDeleteExpensePrompt(event);

    case "correct-expense":
      return handleCorrectExpensePrompt(event);

    case "correct-repayment":
      return handleCorrectRepaymentPrompt(event);

    case "ignored":
      if (looksLikeExpenseInput(rawText)) {
        return handleExpenseInput(event, rawText);
      }

      return null;

    default:
      return null;
  }
}

async function handleJoinLikeEvent(event: LineJoinLikeEvent) {
  if (event.source.type === "group" || event.source.type === "room") {
    const binding = await getOrCreateGroupContext(event.source);
    const lineGroupId = event.source.type === "group" ? event.source.groupId : event.source.roomId;

    console.log("LINE bot joined chat", {
      lineGroupId,
      groupId: binding?.group.id
    });
  }

  return getWelcomeReply(event.source, true);
}

export async function handleLineEvent(
  event: LineEvent,
  _appBaseUrl: string
): Promise<LineTextReplyPayload | null> {
  if (event.type === "message" && event.message.type === "text") {
    return handleMessageEvent(event);
  }

  if (event.type === "join" || event.type === "follow") {
    return handleJoinLikeEvent(event);
  }

  return null;
}
