export type AuthProvider = 'official_meta' | 'aiograpi';

export type AccountStatus =
  | 'authorized'
  | 'two_factor_required'
  | 'challenge_required'
  | 'session_expired'
  | 'rate_limited';

export type TaskOperationType =
  | 'validate_session'
  | 'sync_profile'
  | 'update_bio'
  | 'publish_media'
  | 'fetch_insights'
  | 'warm_session'
  | 'follow_target'
  | 'refresh_token'
  | 'reply_comment'
  | 'send_dm';

export type TaskStatus =
  | 'queued'
  | 'running'
  | 'rate_limited_backoff'
  | 'completed'
  | 'failed';

export type LogCategory =
  | 'auth'
  | 'session_vault'
  | 'task_queue'
  | 'challenge'
  | 'rate_limit'
  | 'meta_oauth'
  | 'webhook';

export type LogSeverity = 'info' | 'success' | 'warning' | 'error';

export type OfficialInstagramScope =
  | 'instagram_business_basic'
  | 'instagram_business_content_publish'
  | 'instagram_business_manage_comments'
  | 'instagram_business_manage_messages'
  | 'instagram_business_manage_insights';

export interface InstagramAccount {
  id: string;
  ownerId: string;
  username: string;
  fullName: string;
  avatarUrl: string;
  followers: number;
  following: number;
  postsCount: number;
  status: AccountStatus;
  proxyUrl: string;
  deviceModel: string;
  encryptedSession: string;
  sessionValidUntil: string;
  concurrencyLimit: number;
  rateLimitRemaining: number;
  challengeType: string;
  lastSyncAt: string;
  // Dual authentication & Official Meta API fields (backward-compatible)
  authProvider?: AuthProvider;
  igUserId?: string;
  accountType?: string;
  grantedScopes?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AccountTask {
  id: string;
  ownerId: string;
  accountId: string;
  accountUsername: string;
  operationType: TaskOperationType;
  targetHandle: string;
  status: TaskStatus;
  progress: number;
  retryCount: number;
  maxRetries: number;
  errorMessage: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ActivityLog {
  id: string;
  ownerId: string;
  accountId: string;
  accountUsername: string;
  category: LogCategory;
  severity: LogSeverity;
  message: string;
  metadata: string;
  createdAt?: unknown;
}

export interface BulkImportParsedEntry {
  username: string;
  password: string;
  proxyUrl: string;
  deviceModel: string;
  rawSession?: string;
}

export interface MetaApiConfig {
  appId: string;
  hasAppSecret: boolean;
  appSecretMasked: string;
  redirectUri: string;
  webhookCallbackUrl: string;
  webhookVerifyToken: string;
  apiVersion: string;
  appMode: 'development' | 'production';
  oauthHost: 'instagram_login' | 'facebook_login';
  scopes: string[];
  updatedAt?: string;
}

export interface OfficialMediaItem {
  id: string;
  caption?: string;
  media_type: 'IMAGE' | 'VIDEO' | 'CAROUSEL_ALBUM' | 'REELS';
  media_product_type?: string;
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
  timestamp?: string;
  like_count?: number;
  comments_count?: number;
}

export interface OfficialCommentItem {
  id: string;
  text: string;
  username: string;
  timestamp: string;
  hidden?: boolean;
  like_count?: number;
}

export interface OfficialConversationItem {
  id: string;
  updated_time: string;
  participants?: {
    data: Array<{ id: string; username?: string; name?: string }>;
  };
  messages?: {
    data: Array<{
      id: string;
      message: string;
      from?: { id: string; username?: string; name?: string };
      created_time: string;
    }>;
  };
}

export interface AutomationRule {
  id: string;
  accountId: string;
  accountUsername: string;
  name: string;
  triggerType: 'comment_keyword' | 'dm_keyword';
  keywords: string[];
  actionType: 'public_comment_reply' | 'comment_to_dm_private_reply' | 'dm_auto_reply';
  replyTemplate: string;
  enabled: boolean;
  triggeredCount: number;
  lastTriggeredAt?: string;
}

export interface WebhookEventRecord {
  id: string;
  receivedAt: string;
  objectType: string;
  igAccountId: string;
  field: string;
  senderUsername: string;
  senderId: string;
  textPreview: string;
  commentId?: string;
  mediaId?: string;
  automationActionTaken?: string;
  rawPayload: Record<string, unknown>;
}
