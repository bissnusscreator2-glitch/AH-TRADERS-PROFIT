export type SupportControllerState =
  | 'AI_CONTROLLED'
  | 'HUMAN_REQUESTED'
  | 'ADMIN_CONTROLLED'
  | 'AI_RESUMED'
  | 'RESOLVED';

export type SupportSenderRole = 'USER' | 'AI' | 'ADMIN' | 'SYSTEM';

export interface SupportAttachment {
  id: string;
  filename: string;
  originalName: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  sizeBytes: number;
  url: string;
  uploadedBy: SupportSenderRole;
  uploadedAt: string;
}

export interface SupportMessage {
  id: string;
  conversationId: string;
  senderRole: SupportSenderRole;
  senderId: string;
  senderName: string;
  text: string;
  attachment?: SupportAttachment;
  aiMode?: 'LIVE_AI' | 'LOCAL_FALLBACK';
  aiModel?: string;
  deliveredAt: string;
  readByUserAt?: string | null;
  readByAdminAt?: string | null;
  createdAt: string;
}

export interface SupportHumanRequest {
  id: string;
  conversationId: string;
  userId: string;
  userName: string;
  reason?: string;
  status: 'PENDING' | 'ACCEPTED' | 'CLOSED';
  createdAt: string;
  handledBy?: string;
  handledAt?: string;
}

export interface SupportAdminActionLog {
  id: string;
  conversationId: string;
  adminId: string;
  adminName: string;
  action: 'TAKEOVER' | 'RETURN_TO_AI' | 'REPLY' | 'RESOLVE' | 'REOPEN' | 'AUTO_RELEASE';
  note?: string;
  createdAt: string;
}

export interface SupportConversation {
  id: string;
  userId: string;
  ahUid?: string;
  userName: string;
  userEmail?: string;
  controller: SupportControllerState;
  status: 'OPEN' | 'PENDING_HUMAN' | 'ADMIN_ACTIVE' | 'RESOLVED';
  assignedAdminId?: string | null;
  assignedAdminName?: string | null;
  adminJoinedAt?: string | null;
  adminLastHeartbeatAt?: string | null;
  userOnline: boolean;
  userLastSeenAt?: string | null;
  unreadByAdmin: number;
  unreadByUser: number;
  lastMessagePreview: string;
  lastMessageAt: string;
  lastMessageSender: SupportSenderRole;
  humanRequestedAt?: string | null;
  resolvedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SupportNotification {
  id: string;
  eventKey: string;
  type: 'NEW_CONVERSATION' | 'HUMAN_REQUESTED' | 'NEW_MESSAGE' | 'PENDING_MESSAGE' | 'IMAGE_UPLOADED';
  conversationId: string;
  userId: string;
  userName: string;
  preview: string;
  read: boolean;
  createdAt: string;
}

export interface SupportPresenceSnapshot {
  adminOnline: boolean;
  adminCount: number;
  admins: Array<{ adminId: string; adminName: string; lastSeenAt: string }>;
  disconnectTimeoutSec: number;
}
