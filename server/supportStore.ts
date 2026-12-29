import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  SupportAdminActionLog,
  SupportAttachment,
  SupportConversation,
  SupportControllerState,
  SupportHumanRequest,
  SupportMessage,
  SupportNotification,
  SupportPresenceSnapshot,
  SupportSenderRole,
} from '../src/types/support.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const SUPPORT_STORE_PATH = path.join(DATA_DIR, 'support_store.json');

interface SupportStoreState {
  conversations: SupportConversation[];
  messages: SupportMessage[];
  humanRequests: SupportHumanRequest[];
  notifications: SupportNotification[];
  adminActions: SupportAdminActionLog[];
  disconnectTimeoutSec: number;
}

const DEFAULT_STATE: SupportStoreState = {
  conversations: [],
  messages: [],
  humanRequests: [],
  notifications: [],
  adminActions: [],
  disconnectTimeoutSec: 90,
};

let state: SupportStoreState = loadState();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const onlineAdmins = new Map<string, { adminId: string; adminName: string; lastSeenAt: number }>();
const onlineUsers = new Map<string, number>();

type SupportBroadcastHook = (event: { type: string; payload: unknown; targetUserId?: string; adminOnly?: boolean }) => void;
let broadcastHook: SupportBroadcastHook | null = null;

export function setSupportBroadcastHook(hook: SupportBroadcastHook | null): void {
  broadcastHook = hook;
}

function loadState(): SupportStoreState {
  try {
    if (!fs.existsSync(SUPPORT_STORE_PATH)) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(fs.readFileSync(SUPPORT_STORE_PATH, 'utf8')) as Partial<SupportStoreState>;
    return {
      conversations: Array.isArray(parsed.conversations) ? parsed.conversations : [],
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      humanRequests: Array.isArray(parsed.humanRequests) ? parsed.humanRequests : [],
      notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
      adminActions: Array.isArray(parsed.adminActions) ? parsed.adminActions : [],
      disconnectTimeoutSec:
        typeof parsed.disconnectTimeoutSec === 'number' && parsed.disconnectTimeoutSec >= 15
          ? parsed.disconnectTimeoutSec
          : 90,
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export function flushSupportStoreSync(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${SUPPORT_STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, SUPPORT_STORE_PATH);
  } catch {
    // Non-fatal disk write error
  }
}

function scheduleSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flushSupportStoreSync();
  }, 400);
}

function emit(type: string, payload: unknown, opts?: { targetUserId?: string; adminOnly?: boolean }): void {
  broadcastHook?.({ type, payload, targetUserId: opts?.targetUserId, adminOnly: opts?.adminOnly });
}

function addNotification(
  type: SupportNotification['type'],
  conv: SupportConversation,
  preview: string,
  eventKey: string
): SupportNotification | null {
  if (state.notifications.some((n) => n.eventKey === eventKey)) return null;
  const note: SupportNotification = {
    id: `SN-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    eventKey,
    type,
    conversationId: conv.id,
    userId: conv.userId,
    userName: conv.userName,
    preview: preview.slice(0, 140),
    read: false,
    createdAt: new Date().toISOString(),
  };
  state.notifications.unshift(note);
  if (state.notifications.length > 200) state.notifications.length = 200;
  emit('support:notification', note, { adminOnly: true });
  return note;
}

export function recordAdminPresence(adminId: string, adminName: string, online: boolean): SupportPresenceSnapshot {
  if (online) {
    onlineAdmins.set(adminId, { adminId, adminName, lastSeenAt: Date.now() });
    // Refresh heartbeat on any conversations assigned to this admin
    for (const c of state.conversations) {
      if (c.controller === 'ADMIN_CONTROLLED' && c.assignedAdminId === adminId) {
        c.adminLastHeartbeatAt = new Date().toISOString();
      }
    }
  } else {
    onlineAdmins.delete(adminId);
  }
  const snap = getAdminPresenceSnapshot();
  emit('support:presence', snap);
  return snap;
}

export function recordUserPresence(userId: string, online: boolean): void {
  if (online) onlineUsers.set(userId, Date.now());
  else onlineUsers.delete(userId);
  const conv = state.conversations.find((c) => c.userId === userId);
  if (conv) {
    conv.userOnline = online;
    conv.userLastSeenAt = new Date().toISOString();
    emit('support:conversation-updated', conv, { adminOnly: true });
  }
}

export function getAdminPresenceSnapshot(): SupportPresenceSnapshot {
  const now = Date.now();
  const activeAdmins = Array.from(onlineAdmins.values()).filter((a) => now - a.lastSeenAt < 120_000);
  return {
    adminOnline: activeAdmins.length > 0,
    adminCount: activeAdmins.length,
    admins: activeAdmins.map((a) => ({
      adminId: a.adminId,
      adminName: a.adminName,
      lastSeenAt: new Date(a.lastSeenAt).toISOString(),
    })),
    disconnectTimeoutSec: state.disconnectTimeoutSec,
  };
}

export function sweepDisconnectedAdminConversations(): number {
  const now = Date.now();
  const timeoutMs = Math.max(15, state.disconnectTimeoutSec) * 1000;
  let released = 0;

  for (const conv of state.conversations) {
    if (conv.controller !== 'ADMIN_CONTROLLED' || !conv.assignedAdminId) continue;
    const lastSeen = conv.adminLastHeartbeatAt ? Date.parse(conv.adminLastHeartbeatAt) : 0;
    const adminActive = onlineAdmins.has(conv.assignedAdminId) && now - (onlineAdmins.get(conv.assignedAdminId)?.lastSeenAt || 0) < timeoutMs;
    if (!adminActive && now - lastSeen > timeoutMs) {
      const prevAdmin = conv.assignedAdminName || conv.assignedAdminId;
      conv.controller = 'AI_RESUMED';
      conv.status = 'OPEN';
      conv.assignedAdminId = null;
      conv.assignedAdminName = null;
      conv.updatedAt = new Date().toISOString();

      state.adminActions.unshift({
        id: `SAA-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        conversationId: conv.id,
        adminId: 'SYSTEM',
        adminName: 'System Watchdog',
        action: 'AUTO_RELEASE',
        note: `Admin ${prevAdmin} disconnected past ${state.disconnectTimeoutSec}s timeout; AI support resumed.`,
        createdAt: conv.updatedAt,
      });

      const sysMsg = appendSupportMessage({
        conversationId: conv.id,
        senderRole: 'SYSTEM',
        senderId: 'SYSTEM',
        senderName: 'AH Support System',
        text: 'Administrator disconnected. AI Support has automatically resumed to keep helping you with your full chat history preserved.',
      });
      emit('support:conversation-updated', conv, { targetUserId: conv.userId });
      emit('support:conversation-updated', conv, { adminOnly: true });
      emit('support:message', sysMsg, { targetUserId: conv.userId });
      emit('support:message', sysMsg, { adminOnly: true });
      released += 1;
    }
  }
  if (released > 0) scheduleSave();
  return released;
}

export function getOrCreateConversationForUser(user: {
  userId: string;
  ahUid?: string;
  userName: string;
  userEmail?: string;
}): SupportConversation {
  let conv = state.conversations.find((c) => c.userId === user.userId);
  if (conv) {
    let changed = false;
    if (user.userName && conv.userName !== user.userName) {
      conv.userName = user.userName;
      changed = true;
    }
    if (user.userEmail && conv.userEmail !== user.userEmail) {
      conv.userEmail = user.userEmail;
      changed = true;
    }
    if (user.ahUid && conv.ahUid !== user.ahUid) {
      conv.ahUid = user.ahUid;
      changed = true;
    }
    conv.userOnline = onlineUsers.has(user.userId);
    if (changed) scheduleSave();
    return { ...conv };
  }

  const now = new Date().toISOString();
  conv = {
    id: `SUP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    userId: user.userId,
    ahUid: user.ahUid,
    userName: user.userName || 'Trader',
    userEmail: user.userEmail,
    controller: 'AI_CONTROLLED',
    status: 'OPEN',
    assignedAdminId: null,
    assignedAdminName: null,
    userOnline: onlineUsers.has(user.userId),
    userLastSeenAt: now,
    unreadByAdmin: 0,
    unreadByUser: 0,
    lastMessagePreview: 'Conversation started',
    lastMessageAt: now,
    lastMessageSender: 'SYSTEM',
    createdAt: now,
    updatedAt: now,
  };
  state.conversations.unshift(conv);

  // Initial welcome message from AI Support
  const welcome: SupportMessage = {
    id: `MSG-${crypto.randomUUID().slice(0, 10).toUpperCase()}`,
    conversationId: conv.id,
    senderRole: 'AI',
    senderId: 'AH_SUPPORT_AI',
    senderName: 'AH AI Support',
    text: 'Assalam-o-Alaikum! Welcome to AH TRADING Customer Support. Main aapki AI Analysis, Charts, Indicators, ICT/SMC, RRR Tool, Candle Lock, Economic Calendar, Sentiment, ya account issues mein Urdu, Roman Urdu, ya English mein madad kar sakta hoon. Agar aapko real administrator se baat karni ho to "REQUEST HUMAN SUPPORT" button dabayein.',
    aiMode: 'LIVE_AI',
    deliveredAt: now,
    readByUserAt: now,
    createdAt: now,
  };
  state.messages.push(welcome);
  conv.lastMessagePreview = welcome.text.slice(0, 120);
  conv.lastMessageSender = 'AI';

  addNotification('NEW_CONVERSATION', conv, `${conv.userName} opened a new support conversation.`, `new_conv:${conv.id}`);
  scheduleSave();
  emit('support:conversation-updated', conv, { adminOnly: true });
  return { ...conv };
}

export function getConversationById(id: string): SupportConversation | null {
  const c = state.conversations.find((x) => x.id === id);
  return c ? { ...c } : null;
}

export function getConversationMessages(conversationId: string): SupportMessage[] {
  return state.messages.filter((m) => m.conversationId === conversationId);
}

export function listSupportConversations(filter?: {
  tab?: string;
  q?: string;
}): SupportConversation[] {
  const q = (filter?.q || '').trim().toLowerCase();
  const tab = (filter?.tab || 'ALL').toUpperCase();

  return state.conversations
    .filter((c) => {
      if (tab === 'ACTIVE' && c.status === 'RESOLVED') return false;
      if (tab === 'PENDING' && c.controller !== 'HUMAN_REQUESTED' && c.status !== 'PENDING_HUMAN') return false;
      if (tab === 'UNREAD' && c.unreadByAdmin <= 0) return false;
      if (tab === 'AI' && c.controller !== 'AI_CONTROLLED' && c.controller !== 'AI_RESUMED') return false;
      if (tab === 'ADMIN' && c.controller !== 'ADMIN_CONTROLLED') return false;
      if (tab === 'RESOLVED' && c.status !== 'RESOLVED' && c.controller !== 'RESOLVED') return false;
      if (!q) return true;
      return `${c.id} ${c.userName} ${c.userId} ${c.ahUid || ''} ${c.userEmail || ''} ${c.lastMessagePreview}`
        .toLowerCase()
        .includes(q);
    })
    .sort((a, b) => Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt))
    .map((c) => ({ ...c, userOnline: onlineUsers.has(c.userId) }));
}

export function listSupportNotifications(): SupportNotification[] {
  return [...state.notifications];
}

export function markAllSupportNotificationsRead(): number {
  let count = 0;
  for (const n of state.notifications) {
    if (!n.read) {
      n.read = true;
      count += 1;
    }
  }
  if (count > 0) scheduleSave();
  return count;
}

export function listHumanRequests(conversationId?: string): SupportHumanRequest[] {
  return state.humanRequests.filter((r) => !conversationId || r.conversationId === conversationId);
}

export function listAdminSupportActions(conversationId?: string): SupportAdminActionLog[] {
  return state.adminActions.filter((a) => !conversationId || a.conversationId === conversationId);
}

export function findAttachmentByFilename(filename: string): { attachment: SupportAttachment; conversation: SupportConversation } | null {
  const clean = path.basename(filename);
  for (const msg of state.messages) {
    if (msg.attachment && msg.attachment.filename === clean) {
      const conv = state.conversations.find((c) => c.id === msg.conversationId);
      if (conv) return { attachment: msg.attachment, conversation: conv };
    }
  }
  return null;
}

export function appendSupportMessage(params: {
  conversationId: string;
  senderRole: SupportSenderRole;
  senderId: string;
  senderName: string;
  text: string;
  attachment?: SupportAttachment;
  aiMode?: 'LIVE_AI' | 'LOCAL_FALLBACK';
  aiModel?: string;
}): SupportMessage {
  const conv = state.conversations.find((c) => c.id === params.conversationId);
  if (!conv) throw new Error('Support conversation not found.');
  const now = new Date().toISOString();
  const msg: SupportMessage = {
    id: `MSG-${crypto.randomUUID().slice(0, 10).toUpperCase()}`,
    conversationId: conv.id,
    senderRole: params.senderRole,
    senderId: params.senderId,
    senderName: params.senderName,
    text: params.text.trim(),
    attachment: params.attachment,
    aiMode: params.aiMode,
    aiModel: params.aiModel,
    deliveredAt: now,
    readByUserAt: params.senderRole === 'USER' ? now : null,
    readByAdminAt: params.senderRole === 'ADMIN' ? now : null,
    createdAt: now,
  };
  state.messages.push(msg);
  if (state.messages.length > 5000) {
    state.messages.splice(0, state.messages.length - 5000);
  }

  conv.lastMessagePreview = msg.text
    ? msg.text.slice(0, 120)
    : msg.attachment
    ? `[Image] ${msg.attachment.originalName}`
    : '';
  conv.lastMessageAt = now;
  conv.lastMessageSender = params.senderRole;
  conv.updatedAt = now;

  if (params.senderRole === 'USER') {
    conv.unreadByAdmin += 1;
    if (conv.controller === 'RESOLVED' || conv.status === 'RESOLVED') {
      conv.controller = 'AI_RESUMED';
      conv.status = 'OPEN';
      conv.resolvedAt = null;
    }
    const noteType: SupportNotification['type'] = msg.attachment
      ? 'IMAGE_UPLOADED'
      : conv.controller === 'HUMAN_REQUESTED'
      ? 'PENDING_MESSAGE'
      : 'NEW_MESSAGE';
    addNotification(noteType, conv, conv.lastMessagePreview, `msg:${msg.id}`);
  } else if (params.senderRole === 'ADMIN' || params.senderRole === 'AI') {
    conv.unreadByUser += 1;
  }

  scheduleSave();
  emit('support:message', msg, { targetUserId: conv.userId });
  emit('support:message', msg, { adminOnly: true });
  emit('support:conversation-updated', conv, { targetUserId: conv.userId });
  emit('support:conversation-updated', conv, { adminOnly: true });
  return msg;
}

export function requestHumanSupport(conversationId: string, reason?: string): {
  conversation: SupportConversation;
  request: SupportHumanRequest;
} {
  const conv = state.conversations.find((c) => c.id === conversationId);
  if (!conv) throw new Error('Support conversation not found.');
  const now = new Date().toISOString();
  conv.controller = 'HUMAN_REQUESTED';
  conv.status = 'PENDING_HUMAN';
  conv.humanRequestedAt = now;
  conv.updatedAt = now;

  const existingOpen = state.humanRequests.find(
    (r) => r.conversationId === conv.id && r.status === 'PENDING'
  );
  const reqRecord: SupportHumanRequest =
    existingOpen || {
      id: `HR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      conversationId: conv.id,
      userId: conv.userId,
      userName: conv.userName,
      reason: reason?.trim().slice(0, 300),
      status: 'PENDING',
      createdAt: now,
    };
  if (!existingOpen) {
    state.humanRequests.unshift(reqRecord);
    addNotification(
      'HUMAN_REQUESTED',
      conv,
      `${conv.userName} requested human support${reason ? `: ${reason.slice(0, 80)}` : '.'}`,
      `human_req:${reqRecord.id}`
    );
  }
  appendSupportMessage({
    conversationId: conv.id,
    senderRole: 'SYSTEM',
    senderId: 'SYSTEM',
    senderName: 'AH Support System',
    text: 'Your request for human support has been received. AI Support will continue helping you until an administrator joins.',
  });
  scheduleSave();
  return { conversation: { ...conv }, request: reqRecord };
}

export function takeoverConversation(
  conversationId: string,
  adminId: string,
  adminName: string
): SupportConversation {
  const conv = state.conversations.find((c) => c.id === conversationId);
  if (!conv) throw new Error('Support conversation not found.');
  const now = new Date().toISOString();
  conv.controller = 'ADMIN_CONTROLLED';
  conv.status = 'ADMIN_ACTIVE';
  conv.assignedAdminId = adminId;
  conv.assignedAdminName = adminName;
  conv.adminJoinedAt = now;
  conv.adminLastHeartbeatAt = now;
  conv.updatedAt = now;

  for (const r of state.humanRequests) {
    if (r.conversationId === conv.id && r.status === 'PENDING') {
      r.status = 'ACCEPTED';
      r.handledBy = adminName;
      r.handledAt = now;
    }
  }
  state.adminActions.unshift({
    id: `SAA-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    conversationId: conv.id,
    adminId,
    adminName,
    action: 'TAKEOVER',
    note: 'Admin took over conversation from AI.',
    createdAt: now,
  });
  appendSupportMessage({
    conversationId: conv.id,
    senderRole: 'SYSTEM',
    senderId: 'SYSTEM',
    senderName: 'AH Support System',
    text: `Admin Support (${adminName}) has joined the chat. Automatic AI replies are now paused.`,
  });
  scheduleSave();
  return { ...conv };
}

export function returnConversationToAi(
  conversationId: string,
  adminId: string,
  adminName: string
): SupportConversation {
  const conv = state.conversations.find((c) => c.id === conversationId);
  if (!conv) throw new Error('Support conversation not found.');
  const now = new Date().toISOString();
  conv.controller = 'AI_RESUMED';
  conv.status = 'OPEN';
  conv.assignedAdminId = null;
  conv.assignedAdminName = null;
  conv.updatedAt = now;

  state.adminActions.unshift({
    id: `SAA-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    conversationId: conv.id,
    adminId,
    adminName,
    action: 'RETURN_TO_AI',
    note: 'Admin returned conversation to AI Support with full history preserved.',
    createdAt: now,
  });
  appendSupportMessage({
    conversationId: conv.id,
    senderRole: 'SYSTEM',
    senderId: 'SYSTEM',
    senderName: 'AH Support System',
    text: 'AI Support has resumed this conversation with full context from your previous messages.',
  });
  scheduleSave();
  return { ...conv };
}

export function setConversationResolvedStatus(
  conversationId: string,
  resolved: boolean,
  adminId: string,
  adminName: string
): SupportConversation {
  const conv = state.conversations.find((c) => c.id === conversationId);
  if (!conv) throw new Error('Support conversation not found.');
  const now = new Date().toISOString();
  conv.controller = resolved ? 'RESOLVED' : 'AI_RESUMED';
  conv.status = resolved ? 'RESOLVED' : 'OPEN';
  conv.resolvedAt = resolved ? now : null;
  if (resolved) {
    conv.assignedAdminId = null;
    conv.assignedAdminName = null;
    for (const r of state.humanRequests) {
      if (r.conversationId === conv.id && r.status !== 'CLOSED') {
        r.status = 'CLOSED';
        r.handledBy = adminName;
        r.handledAt = now;
      }
    }
  }
  conv.updatedAt = now;
  state.adminActions.unshift({
    id: `SAA-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    conversationId: conv.id,
    adminId,
    adminName,
    action: resolved ? 'RESOLVE' : 'REOPEN',
    createdAt: now,
  });
  appendSupportMessage({
    conversationId: conv.id,
    senderRole: 'SYSTEM',
    senderId: 'SYSTEM',
    senderName: 'AH Support System',
    text: resolved
      ? 'This conversation has been marked RESOLVED. History is preserved — send a message anytime to reopen.'
      : 'This conversation has been reopened by Admin Support.',
  });
  scheduleSave();
  return { ...conv };
}

export function markConversationRead(conversationId: string, reader: 'USER' | 'ADMIN'): SupportConversation | null {
  const conv = state.conversations.find((c) => c.id === conversationId);
  if (!conv) return null;
  const now = new Date().toISOString();
  if (reader === 'USER') {
    conv.unreadByUser = 0;
    for (const m of state.messages) {
      if (m.conversationId === conv.id && !m.readByUserAt) m.readByUserAt = now;
    }
  } else {
    conv.unreadByAdmin = 0;
    for (const m of state.messages) {
      if (m.conversationId === conv.id && !m.readByAdminAt) m.readByAdminAt = now;
    }
  }
  conv.updatedAt = now;
  scheduleSave();
  emit('support:conversation-updated', conv, { targetUserId: conv.userId });
  emit('support:conversation-updated', conv, { adminOnly: true });
  return { ...conv };
}

export function emitSupportTyping(conversationId: string, actor: SupportSenderRole, actorName: string, typing: boolean): void {
  const conv = state.conversations.find((c) => c.id === conversationId);
  if (!conv) return;
  const payload = { conversationId, actor, actorName, typing, at: new Date().toISOString() };
  if (actor === 'USER') emit('support:typing', payload, { adminOnly: true });
  else emit('support:typing', payload, { targetUserId: conv.userId });
}

export function getControllerSummary(): Record<SupportControllerState, number> {
  const counts: Record<SupportControllerState, number> = {
    AI_CONTROLLED: 0,
    HUMAN_REQUESTED: 0,
    ADMIN_CONTROLLED: 0,
    AI_RESUMED: 0,
    RESOLVED: 0,
  };
  for (const c of state.conversations) {
    counts[c.controller] = (counts[c.controller] || 0) + 1;
  }
  return counts;
}
