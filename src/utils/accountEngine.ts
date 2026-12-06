import {
  AccountStatus,
  AccountTask,
  AuthProvider,
  AutomationRule,
  BulkImportParsedEntry,
  InstagramAccount,
  OfficialInstagramScope,
  TaskOperationType,
} from '../types';

export const ANDROID_DEVICE_PROFILES = [
  'OnePlus 9 Pro (Android 13; 480dpi)',
  'Google Pixel 8 Pro (Android 14; 560dpi)',
  'Samsung Galaxy S23 Ultra (Android 14; 600dpi)',
  'Xiaomi 13 Pro (Android 13; 520dpi)',
  'Samsung Galaxy S22 (Android 13; 450dpi)',
];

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

/**
 * Determines whether an account is connected via the Official Meta Instagram Graph API
 * or the Private API (aiograpi), remaining 100% backward-compatible with older records.
 */
export function getAccountAuthProvider(account: Partial<InstagramAccount>): AuthProvider {
  if (account.authProvider === 'official_meta') {
    return 'official_meta';
  }
  if (
    typeof account.deviceModel === 'string' &&
    account.deviceModel.toLowerCase().includes('official meta')
  ) {
    return 'official_meta';
  }
  return 'aiograpi';
}

/**
 * Parses comma-separated granted OAuth scopes from an InstagramAccount.
 */
export function parseGrantedScopes(account: Partial<InstagramAccount>): string[] {
  const raw = account.grantedScopes || '';
  if (!raw.trim()) {
    if (getAccountAuthProvider(account) === 'official_meta') {
      return OFFICIAL_INSTAGRAM_SCOPES.map((s) => s.scope);
    }
    return [];
  }
  return raw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Automatically determines available features and permitted operations for an account
 * based on its authentication method ('official_meta' vs 'aiograpi') and granted permissions.
 * Prioritizes Official Meta API for supported operations.
 */
export function resolveAccountCapabilities(account: InstagramAccount): {
  provider: AuthProvider;
  providerLabel: string;
  canReadProfileAndMedia: boolean;
  canPublishContent: boolean;
  canManageComments: boolean;
  canManageMessages: boolean;
  canFetchInsights: boolean;
  canRefreshOAuthToken: boolean;
  canRunPrivateFollowOrBioEdit: boolean;
  supportedTaskOperations: TaskOperationType[];
} {
  const provider = getAccountAuthProvider(account);
  if (provider === 'official_meta') {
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
      providerLabel: 'Official Meta API',
      canReadProfileAndMedia: hasBasic,
      canPublishContent: hasPublish,
      canManageComments: hasComments,
      canManageMessages: hasMessages,
      canFetchInsights: hasInsights,
      canRefreshOAuthToken: true,
      canRunPrivateFollowOrBioEdit: false,
      supportedTaskOperations: ops,
    };
  }

  return {
    provider: 'aiograpi',
    providerLabel: 'Private API (aiograpi)',
    canReadProfileAndMedia: true,
    canPublishContent: true,
    canManageComments: false,
    canManageMessages: false,
    canFetchInsights: true,
    canRefreshOAuthToken: false,
    canRunPrivateFollowOrBioEdit: true,
    supportedTaskOperations: [
      'sync_profile',
      'validate_session',
      'warm_session',
      'fetch_insights',
      'update_bio',
      'publish_media',
      'follow_target',
    ],
  };
}

/**
 * Evaluates keyword-based Comment & DM automation rules against incoming text.
 */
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

/**
 * Validates an Instagram username according to platform constraints & blueprint regex.
 */
export function isValidInstagramUsername(username: string): boolean {
  const clean = username.trim().replace(/^@/, '');
  return clean.length >= 1 && clean.length <= 64 && /^[a-zA-Z0-9._]+$/.test(clean);
}

/**
 * Generates a deterministic crisp SVG data URI avatar for an Instagram handle.
 */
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

/**
 * Parses bulk account import lines supporting:
 * 1) JSON array of account objects
 * 2) Delimited lines: username:password:proxyUrl:deviceModel or CSV username,password,proxyUrl,deviceModel
 */
export function parseBulkAccountsInput(rawText: string): {
  entries: BulkImportParsedEntry[];
  errors: string[];
} {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { entries: [], errors: ['Input is empty. Provide account lines or JSON array.'] };
  }

  const entries: BulkImportParsedEntry[] = [];
  const errors: string[] = [];

  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) {
        return { entries: [], errors: ['Root JSON value must be an array of account objects.'] };
      }
      parsed.forEach((item, idx) => {
        const username = String(item?.username || '').trim().replace(/^@/, '').toLowerCase();
        const password = String(item?.password || item?.sessionid || 'session_token_auth').trim();
        const proxyUrl = String(item?.proxyUrl || item?.proxy || '').trim();
        const deviceModel =
          String(item?.deviceModel || '').trim() ||
          ANDROID_DEVICE_PROFILES[idx % ANDROID_DEVICE_PROFILES.length];

        if (!isValidInstagramUsername(username)) {
          errors.push(`Item #${idx + 1}: Invalid Instagram handle "${username}".`);
          return;
        }
        entries.push({
          username,
          password: password.length >= 4 ? password : 'session_token_auth',
          proxyUrl: proxyUrl.slice(0, 256),
          deviceModel: deviceModel.slice(0, 120),
          rawSession:
            item?.encryptedSession || item?.session
              ? JSON.stringify(item.session || item.encryptedSession)
              : undefined,
        });
      });
      return { entries, errors };
    } catch (e: unknown) {
      return {
        entries: [],
        errors: [`Invalid JSON syntax: ${e instanceof Error ? e.message : 'Parse failure'}`],
      };
    }
  }

  const lines = trimmed.split(/\r?\n/);
  lines.forEach((line, idx) => {
    const cleanLine = line.trim();
    if (!cleanLine || cleanLine.startsWith('#')) return;

    let parts: string[];
    if (cleanLine.includes('|')) {
      parts = cleanLine.split('|').map((s) => s.trim());
    } else if (cleanLine.includes(',')) {
      parts = cleanLine.split(',').map((s) => s.trim());
    } else {
      const firstColon = cleanLine.indexOf(':');
      if (firstColon === -1) {
        errors.push(`Line ${idx + 1}: Missing password delimiter (expected username:password[:proxy]).`);
        return;
      }
      const userPart = cleanLine.slice(0, firstColon).trim();
      const rest = cleanLine.slice(firstColon + 1).trim();
      const secondColon = rest.indexOf(':');
      if (secondColon === -1) {
        parts = [userPart, rest];
      } else {
        const passPart = rest.slice(0, secondColon).trim();
        const afterPass = rest.slice(secondColon + 1).trim();
        const proxyMatch = afterPass.match(/^((?:https?|socks5):\/\/[^:]+:\d+)(?::(.*))?$/i);
        if (proxyMatch) {
          parts = [userPart, passPart, proxyMatch[1].trim(), (proxyMatch[2] || '').trim()];
        } else {
          parts = [userPart, passPart, afterPass];
        }
      }
    }

    const username = (parts[0] || '').replace(/^@/, '').toLowerCase();
    const password = parts[1] || '';
    const proxyUrl = parts[2] || '';
    const deviceModel = parts[3] || ANDROID_DEVICE_PROFILES[idx % ANDROID_DEVICE_PROFILES.length];

    if (!isValidInstagramUsername(username)) {
      errors.push(`Line ${idx + 1}: Invalid username "${parts[0] || ''}".`);
      return;
    }
    if (password.length < 4) {
      errors.push(`Line ${idx + 1}: Password or token for @${username} must be at least 4 characters.`);
      return;
    }

    entries.push({
      username,
      password,
      proxyUrl: proxyUrl.slice(0, 256),
      deviceModel: deviceModel.slice(0, 120),
    });
  });

  return { entries, errors };
}

/**
 * Evaluates whether a stored session or OAuth token timestamp is expired or expiring within 7 days / 48 hours.
 */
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

/**
 * Computes exponential backoff delay in seconds for rate-limited requests.
 */
export function computeRateLimitBackoffSeconds(retryCount: number, baseSeconds: number = 15): number {
  const clampedRetry = Math.max(0, Math.min(8, retryCount));
  return baseSeconds * Math.pow(2, clampedRetry);
}

/**
 * Determines which queued tasks can be promoted to 'running' while strictly respecting
 * each account's concurrencyLimit, rateLimitRemaining budget, and 'authorized' session state.
 */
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

/**
 * Formats operation type into human-readable iOS dashboard label.
 */
export function formatOperationLabel(op: TaskOperationType): string {
  switch (op) {
    case 'validate_session':
      return 'Validate Token / Session';
    case 'sync_profile':
      return 'Sync Profile & Metrics';
    case 'update_bio':
      return 'Update Biography / Link';
    case 'publish_media':
      return 'Publish Feed / Reel / Carousel';
    case 'fetch_insights':
      return 'Fetch Account & Media Insights';
    case 'warm_session':
      return 'Timeline Session Keep-Alive';
    case 'follow_target':
      return 'Authorized Target Follow';
    case 'refresh_token':
      return 'Refresh Long-Lived OAuth Token';
    case 'reply_comment':
      return 'Official Comment / Private Reply';
    case 'send_dm':
      return 'Send Official Direct Message';
  }
}

/**
 * Formats account status into explicit text label and semantic color token.
 */
export function getAccountStatusMeta(status: AccountStatus): {
  label: string;
  tone: 'emerald' | 'amber' | 'crimson' | 'slate';
} {
  switch (status) {
    case 'authorized':
      return { label: 'Authorized', tone: 'emerald' };
    case 'two_factor_required':
      return { label: '2FA TOTP Required', tone: 'amber' };
    case 'challenge_required':
      return { label: 'Checkpoint Challenge', tone: 'amber' };
    case 'session_expired':
      return { label: 'Token / Session Expired', tone: 'crimson' };
    case 'rate_limited':
      return { label: 'Rate Limit Backoff', tone: 'crimson' };
  }
}
