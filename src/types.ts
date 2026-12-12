export type AuthProvider = 'official_meta';

export type OAuthFlow = 'instagram_login' | 'facebook_login';

export type AccountStatus =
  | 'authorized'
  | 'session_expired'
  | 'rate_limited';

export type TaskOperationType =
  | 'validate_session'
  | 'sync_profile'
  | 'publish_media'
  | 'fetch_insights'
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

export type OfficialFacebookScope =
  | 'instagram_basic'
  | 'instagram_content_publish'
  | 'instagram_manage_comments'
  | 'instagram_manage_messages'
  | 'instagram_manage_insights'
  | 'pages_show_list'
  | 'pages_read_engagement'
  | 'business_management';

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
  authProvider?: AuthProvider;
  oauthFlow?: OAuthFlow;
  igUserId?: string;
  fbPageId?: string;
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

export interface MetaApiConfig {
  appId: string;
  hasAppSecret: boolean;
  appSecretMasked: string;
  fbAppId: string;
  hasFbAppSecret: boolean;
  fbAppSecretMasked: string;
  redirectUri: string;
  fbRedirectUri: string;
  webhookCallbackUrl: string;
  webhookVerifyToken: string;
  apiVersion: string;
  appMode: 'development' | 'production';
  oauthHost: OAuthFlow;
  scopes: string[];
  fbScopes: string[];
  updatedAt?: string;
}

export interface OfficialMediaItem {
  id: string;
  caption?: string;
  media_type?: 'IMAGE' | 'VIDEO' | 'CAROUSEL_ALBUM' | 'REELS';
  mediaType?: 'IMAGE' | 'VIDEO' | 'CAROUSEL_ALBUM' | 'REELS';
  media_product_type?: string;
  mediaProductType?: string;
  media_url?: string;
  mediaUrl?: string;
  thumbnail_url?: string;
  thumbnailUrl?: string;
  permalink?: string;
  timestamp?: string;
  like_count?: number;
  likeCount?: number;
  comments_count?: number;
  commentsCount?: number;
}

export interface OfficialCommentItem {
  id: string;
  text: string;
  username: string;
  timestamp: string;
  hidden?: boolean;
  like_count?: number;
  likeCount?: number;
}

export interface OfficialConversationItem {
  id: string;
  updatedTime?: string;
  updated_time?: string;
  participants?: {
    data?: Array<{ id: string; username?: string; name?: string }>;
  };
  messages?: {
    data?: Array<{
      id: string;
      text?: string;
      message?: string;
      from?: { id?: string; username?: string; name?: string };
      fromUsername?: string;
      fromId?: string;
      created_time?: string;
      createdTime?: string;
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

export type ScheduledPostStatus =
  | 'scheduled'
  | 'publishing'
  | 'published'
  | 'failed'
  | 'paused';

export interface ScheduledFeedPost {
  id: string;
  ownerId: string;
  accountId: string;
  accountUsername: string;
  mediaUrl: string;
  storageMessageId: string;
  caption: string;
  hashtags: string;
  brandTone: string;
  scheduledForUtc: string;
  localSlotLabel: string;
  timezone: string;
  slotIndex: number;
  postsPerDay: number;
  status: ScheduledPostStatus;
  publishedMediaId: string;
  errorMessage: string;
  retryCount: number;
  createdAt?: string;
  updatedAt?: string;
  publishedAt?: string;
}

export interface BulkUploadDraftItem {
  id: string;
  fileName: string;
  mediaUrl: string;
  storageMessageId: string;
  fileSize: number;
  caption: string;
  hashtags: string;
  brandTone: string;
  captionStatus: 'idle' | 'generating' | 'ready' | 'error';
  captionError?: string;
}

