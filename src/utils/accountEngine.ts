import {
  AccountStatus,
  AccountTask,
  AuthProvider,
  AutomationRule,
  InstagramAccount,
  OAuthFlow,
  OfficialFacebookScope,
  OfficialInstagramScope,
  TaskOperationType,
} from '../types';

export const OFFICIAL_INSTAGRAM_SCOPES: Array<{
  scope: OfficialInstagramScope;
  label: string;
  capability: string;
}> = [
  {
    scope: 'instagram_business_basic',
    label: 'Basic Profile & Media',
    capability: 'Read profile info, follower counts, posts, Reels, and media metadata',
  },
  {
    scope: 'instagram_business_content_publish',
    label: 'Content Publishing',
    capability: 'Publish single images, videos, Reels, and multi-item carousels (up to 100/24h)',
  },
  {
    scope: 'instagram_business_manage_comments',
    label: 'Comment Management',
    capability: 'Read, reply to, hide/unhide, delete comments, and send Comment-to-DM private replies',
  },
  {
    scope: 'instagram_business_manage_messages',
    label: 'Direct Messaging',
    capability: 'Read DM inbox conversations and send replies within Meta 24-hour messaging window',
  },
  {
    scope: 'instagram_business_manage_insights',
    label: 'Insights & Analytics',
    capability: 'Fetch account & content analytics (reach, views, interactions, saves, profile views)',
  },
];

export const OFFICIAL_FACEBOOK_SCOPES: Array<{
  scope: OfficialFacebookScope;
  label: string;
  capability: string;
}> = [
  {
    scope: 'instagram_basic',
    label: 'Instagram Profile & Media',
    capability: 'Read Instagram Business profile metadata, followers, and media feed via Facebook Graph',
  },
  {
    scope: 'instagram_content_publish',
    label: 'Content Publishing',
    capability: 'Publish Feed Images, Reels, Videos, and Carousels to linked Business accounts',
  },
  {
    scope: 'instagram_manage_comments',
    label: 'Comment Moderation & Private Reply',
    capability: 'Moderate comments and send Comment-to-DM private replies via Page tokens',
  },
  {
    scope: 'instagram_manage_messages',
    label: 'Direct Messaging Inbox',
    capability: 'Access Instagram Direct Inbox conversations and reply within the 24h window',
  },
  {
    scope: 'instagram_manage_insights',
    label: 'Business Insights',
    capability: 'Read account reach, views, impressions, and engagement metrics',
  },
  {
    scope: 'pages_show_list',
    label: 'Facebook Pages Discovery',
    capability: 'List Facebook Pages to discover all linked Instagram Business accounts',
  },
  {
    scope: 'pages_read_engagement',
    label: 'Page Engagement Access',
    capability: 'Read Page metadata and access Page-level tokens for linked Instagram accounts',
  },
  {
    scope: 'business_management',
    label: 'Business Portfolio Access',
    capability: 'Discover Instagram assets managed inside Meta Business Manager portfolios',
  },
];

export function getAccountAuthProvider(_account: Partial<InstagramAccount>): AuthProvider {
  return 'official_meta';
}

export function getAccountOAuthFlow(account: Partial<InstagramAccount>): OAuthFlow {
  if (account.oauthFlow === 'facebook_login' || account.fbPageId) {
    return 'facebook_login';
  }
  return 'instagram_login';
}

export function parseGrantedScopes(account: Partial<InstagramAccount>): string[] {
  const raw = account.grantedScopes || '';
  if (!raw.trim()) {
    return getAccountOAuthFlow(account) === 'facebook_login'
      ? OFFICIAL_FACEBOOK_SCOPES.map((s) => s.scope)
      : OFFICIAL_INSTAGRAM_SCOPES.map((s) => s.scope);
  }
  return raw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function resolveAccountCapabilities(account: InstagramAccount): {
  provider: AuthProvider;
  oauthFlow: OAuthFlow;
  providerLabel: string;
  canReadProfileAndMedia: boolean;
  canPublishContent: boolean;
  canManageComments: boolean;
  canManageMessages: boolean;
  canFetchInsights: boolean;
  canRefreshOAuthToken: boolean;
  supportedTaskOperations: TaskOperationType[];
} {
  const oauthFlow = getAccountOAuthFlow(account);
  const scopes = new Set(parseGrantedScopes(account));
  const hasBasic =
    scopes.has('instagram_business_basic') || scopes.has('instagram_basic') || scopes.size === 0;
  const hasPublish =
    scopes.has('instagram_business_content_publish') || scopes.has('instagram_content_publish');
  const hasComments =
    scopes.has('instagram_business_manage_comments') || scopes.has('instagram_manage_comments');
  const hasMessages =
    scopes.has('instagram_business_manage_messages') || scopes.has('instagram_manage_messages');
  const hasInsights =
    scopes.has('instagram_business_manage_insights') || scopes.has('instagram_manage_insights');

  const ops: TaskOperationType[] = ['validate_session', 'refresh_token'];
  if (hasBasic) ops.push('sync_profile');
  if (hasPublish) ops.push('publish_media');
  if (hasInsights) ops.push('fetch_insights');
  if (hasComments) ops.push('reply_comment');
  if (hasMessages) ops.push('send_dm');

  return {
    provider: 'official_meta',
    oauthFlow,
    providerLabel:
      oauthFlow === 'facebook_login'
        ? 'Official Meta (Facebook Login)'
        : 'Official Meta (Instagram Login)',
    canReadProfileAndMedia: hasBasic,
    canPublishContent: hasPublish,
    canManageComments: hasComments,
    canManageMessages: hasMessages,
    canFetchInsights: hasInsights,
    canRefreshOAuthToken: true,
    supportedTaskOperations: ops,
  };
}

export function matchKeywordAutomationRules(
  rules: AutomationRule[],
  triggerType: 'comment_keyword' | 'dm_keyword',
  accountId: string,
  incomingText: string
): AutomationRule[] {
  const normalizedText = incomingText.trim().toLowerCase();
  if (!normalizedText) return [];

  return rules.filter((rule) => {
    if (!rule.enabled) return false;
    if (rule.triggerType !== triggerType) return false;
    if (rule.accountId !== 'ALL' && rule.accountId !== accountId) return false;
    return rule.keywords.some((kw) => {
      const cleanKw = kw.trim().toLowerCase();
      return cleanKw.length > 0 && normalizedText.includes(cleanKw);
    });
  });
}

export function isValidInstagramUsername(username: string): boolean {
  const clean = username.trim().replace(/^@/, '');
  return clean.length >= 1 && clean.length <= 64 && /^[a-zA-Z0-9._]+$/.test(clean);
}

export function buildAccountAvatarDataUri(username: string): string {
  const clean = username.trim().toLowerCase().replace(/^@/, '') || 'ig';
  const initials = clean.slice(0, 2).toUpperCase();
  const palettes = [
    ['#0F172A', '#334155'],
    ['#1D4ED8', '#2563EB'],
    ['#0369A1', '#0284C7'],
    ['#047857', '#059669'],
    ['#4338CA', '#4F46E5'],
    ['#B45309', '#D97706'],
  ];
  let hash = 0;
  for (let i = 0; i < clean.length; i++) {
    hash = (hash * 31 + clean.charCodeAt(i)) % 100000;
  }
  const [c1, c2] = palettes[hash % palettes.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
    <defs>
      <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${c1}" />
        <stop offset="100%" stop-color="${c2}" />
      </linearGradient>
    </defs>
    <rect width="96" height="96" rx="22" fill="url(#g)" />
    <text x="50%" y="53%" dominant-baseline="middle" text-anchor="middle" fill="#FFFFFF" font-family="Plus Jakarta Sans, -apple-system, sans-serif" font-size="34" font-weight="600" letter-spacing="1">${initials}</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function evaluateSessionExpiration(
  sessionValidUntilIso: string,
  nowMs: number = Date.now()
): {
  isExpired: boolean;
  isExpiringSoon: boolean;
  hoursRemaining: number;
  label: string;
} {
  const targetMs = Date.parse(sessionValidUntilIso);
  if (Number.isNaN(targetMs)) {
    return {
      isExpired: true,
      isExpiringSoon: false,
      hoursRemaining: 0,
      label: 'Invalid Timestamp',
    };
  }
  const diffMs = targetMs - nowMs;
  const hoursRemaining = Math.round(diffMs / (1000 * 60 * 60));
  if (diffMs <= 0) {
    return {
      isExpired: true,
      isExpiringSoon: false,
      hoursRemaining: 0,
      label: 'Expired',
    };
  }
  const days = Math.floor(hoursRemaining / 24);
  return {
    isExpired: false,
    isExpiringSoon: hoursRemaining <= 48,
    hoursRemaining,
    label: days > 0 ? `${days}d ${hoursRemaining % 24}h left` : `${hoursRemaining}h left`,
  };
}

export function computeRateLimitBackoffSeconds(retryCount: number, baseSeconds: number = 15): number {
  const clampedRetry = Math.max(0, Math.min(8, retryCount));
  return baseSeconds * Math.pow(2, clampedRetry);
}

export function selectRunnableTasksForFleet(
  accounts: InstagramAccount[],
  tasks: AccountTask[]
): {
  runnableTaskIds: string[];
  rateLimitedTaskIds: string[];
  blockedByAuthTaskIds: string[];
} {
  const accountMap = new Map<string, InstagramAccount>();
  accounts.forEach((acc) => accountMap.set(acc.id, acc));

  const runningCountByAccount = new Map<string, number>();
  tasks.forEach((t) => {
    if (t.status === 'running') {
      runningCountByAccount.set(t.accountId, (runningCountByAccount.get(t.accountId) || 0) + 1);
    }
  });

  const runnableTaskIds: string[] = [];
  const rateLimitedTaskIds: string[] = [];
  const blockedByAuthTaskIds: string[] = [];

  const queuedTasks = tasks.filter(
    (t) => t.status === 'queued' || t.status === 'rate_limited_backoff'
  );

  for (const task of queuedTasks) {
    const account = accountMap.get(task.accountId);
    if (!account) continue;

    if (account.status !== 'authorized') {
      blockedByAuthTaskIds.push(task.id);
      continue;
    }

    if (account.rateLimitRemaining <= 0) {
      rateLimitedTaskIds.push(task.id);
      continue;
    }

    const currentRunning = runningCountByAccount.get(account.id) || 0;
    if (currentRunning < account.concurrencyLimit) {
      runnableTaskIds.push(task.id);
      runningCountByAccount.set(account.id, currentRunning + 1);
    }
  }

  return {
    runnableTaskIds,
    rateLimitedTaskIds,
    blockedByAuthTaskIds,
  };
}

export function formatOperationLabel(op: TaskOperationType): string {
  switch (op) {
    case 'validate_session':
      return 'Validate Official OAuth Token';
    case 'sync_profile':
      return 'Sync Official Profile & Metrics';
    case 'publish_media':
      return 'Publish Image / Reel / Carousel';
    case 'fetch_insights':
      return 'Fetch Account & Media Insights';
    case 'refresh_token':
      return 'Refresh 60-Day Long-Lived Token';
    case 'reply_comment':
      return 'Official Comment / Private Reply';
    case 'send_dm':
      return 'Send Official Direct Message';
  }
}

export function getAccountStatusMeta(status: AccountStatus): {
  label: string;
  tone: 'emerald' | 'amber' | 'crimson' | 'slate';
} {
  switch (status) {
    case 'authorized':
      return { label: 'Authorized', tone: 'emerald' };
    case 'session_expired':
      return { label: 'Token Expired', tone: 'crimson' };
    case 'rate_limited':
      return { label: 'Rate Limited', tone: 'amber' };
  }
}
