import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRateLimitBackoffSeconds,
  evaluateSessionExpiration,
  getAccountAuthProvider,
  isValidInstagramUsername,
  matchKeywordAutomationRules,
  parseBulkAccountsInput,
  parseGrantedScopes,
  resolveAccountCapabilities,
  selectRunnableTasksForFleet,
} from './accountEngine';
import { AccountTask, AutomationRule, InstagramAccount } from '../types';

test('getAccountAuthProvider distinguishes Official Meta API vs Private API (aiograpi)', () => {
  assert.equal(getAccountAuthProvider({ authProvider: 'official_meta' }), 'official_meta');
  assert.equal(
    getAccountAuthProvider({ deviceModel: 'Official Meta Graph API (v22.0)' }),
    'official_meta'
  );
  assert.equal(
    getAccountAuthProvider({ deviceModel: 'Google Pixel 8 Pro (Android 14; 560dpi)' }),
    'aiograpi'
  );
  assert.equal(getAccountAuthProvider({}), 'aiograpi');
});

test('resolveAccountCapabilities enforces official OAuth scopes and prioritizes Official Meta API', () => {
  const officialAccount: InstagramAccount = {
    id: 'acc_official_1',
    ownerId: 'u1',
    username: 'brand_official',
    fullName: 'Brand Official',
    avatarUrl: '',
    followers: 12000,
    following: 150,
    postsCount: 84,
    status: 'authorized',
    proxyUrl: '',
    deviceModel: 'Official Meta Graph API (v22.0)',
    encryptedSession: 'v1:aes256gcm:...',
    sessionValidUntil: new Date(Date.now() + 86400 * 1000 * 60).toISOString(),
    concurrencyLimit: 3,
    rateLimitRemaining: 200,
    challengeType: 'none',
    lastSyncAt: new Date().toISOString(),
    authProvider: 'official_meta',
    grantedScopes:
      'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments',
  };

  const caps = resolveAccountCapabilities(officialAccount);
  assert.equal(caps.provider, 'official_meta');
  assert.equal(caps.canReadProfileAndMedia, true);
  assert.equal(caps.canPublishContent, true);
  assert.equal(caps.canManageComments, true);
  assert.equal(caps.canManageMessages, false);
  assert.equal(caps.canFetchInsights, false);
  assert.equal(caps.canRefreshOAuthToken, true);
  assert.equal(caps.supportedTaskOperations.includes('reply_comment'), true);
  assert.equal(caps.supportedTaskOperations.includes('send_dm'), false);

  const privateAccount: InstagramAccount = {
    ...officialAccount,
    id: 'acc_priv_1',
    authProvider: 'aiograpi',
    deviceModel: 'Google Pixel 8 Pro (Android 14; 560dpi)',
    grantedScopes: '',
  };
  const privCaps = resolveAccountCapabilities(privateAccount);
  assert.equal(privCaps.provider, 'aiograpi');
  assert.equal(privCaps.canRunPrivateFollowOrBioEdit, true);
  assert.equal(privCaps.supportedTaskOperations.includes('follow_target'), true);
  assert.equal(privCaps.supportedTaskOperations.includes('update_bio'), true);
});

test('matchKeywordAutomationRules matches case-insensitive comment & DM keywords', () => {
  const rules: AutomationRule[] = [
    {
      id: 'r1',
      accountId: 'acc_1',
      accountUsername: 'brand_official',
      name: 'Pricing Comment-to-DM',
      triggerType: 'comment_keyword',
      keywords: ['price', 'guide', 'link'],
      actionType: 'comment_to_dm_private_reply',
      replyTemplate: 'Sent you the link via DM!',
      enabled: true,
      triggeredCount: 0,
    },
    {
      id: 'r2',
      accountId: 'acc_1',
      accountUsername: 'brand_official',
      name: 'Disabled Rule',
      triggerType: 'comment_keyword',
      keywords: ['price'],
      actionType: 'public_comment_reply',
      replyTemplate: 'Disabled',
      enabled: false,
      triggeredCount: 0,
    },
  ];

  const matched = matchKeywordAutomationRules(
    rules,
    'comment_keyword',
    'acc_1',
    'Can you send me the PRICE guide please?'
  );
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, 'r1');

  const noMatch = matchKeywordAutomationRules(
    rules,
    'dm_keyword',
    'acc_1',
    'Can you send me the PRICE guide please?'
  );
  assert.equal(noMatch.length, 0);
});

test('parseBulkAccountsInput and selectRunnableTasksForFleet work accurately', () => {
  assert.equal(isValidInstagramUsername('faraz_py'), true);
  const parsed = parseBulkAccountsInput('creator_one:secret1234:http://127.0.0.1:8080');
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.entries[0].username, 'creator_one');

  const now = Date.now();
  const exp = evaluateSessionExpiration(new Date(now + 60 * 24 * 3600 * 1000).toISOString(), now);
  assert.equal(exp.isExpired, false);
  assert.equal(computeRateLimitBackoffSeconds(2, 15), 60);

  const accounts: InstagramAccount[] = [
    {
      id: 'a1',
      ownerId: 'u1',
      username: 'acc1',
      fullName: 'Acc 1',
      avatarUrl: '',
      followers: 10,
      following: 5,
      postsCount: 1,
      status: 'authorized',
      proxyUrl: '',
      deviceModel: 'Official Meta Graph API (v22.0)',
      encryptedSession: 'v1:aes256gcm:...',
      sessionValidUntil: new Date(now + 86400000).toISOString(),
      concurrencyLimit: 1,
      rateLimitRemaining: 100,
      challengeType: 'none',
      lastSyncAt: new Date(now).toISOString(),
    },
  ];
  const tasks: AccountTask[] = [
    {
      id: 't1',
      ownerId: 'u1',
      accountId: 'a1',
      accountUsername: 'acc1',
      operationType: 'sync_profile',
      targetHandle: '@acc1',
      status: 'queued',
      progress: 0,
      retryCount: 0,
      maxRetries: 3,
      errorMessage: '',
    },
  ];
  const sched = selectRunnableTasksForFleet(accounts, tasks);
  assert.deepEqual(sched.runnableTaskIds, ['t1']);
  assert.equal(parseGrantedScopes({ authProvider: 'official_meta' }).length, 5);
});
