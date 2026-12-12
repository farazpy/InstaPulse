import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateSessionExpiration,
  getAccountAuthProvider,
  getAccountOAuthFlow,
  matchKeywordAutomationRules,
  resolveAccountCapabilities,
  selectRunnableTasksForFleet,
} from './accountEngine';
import { AccountTask, AutomationRule, InstagramAccount } from '../types';

const baseMetaAccount: InstagramAccount = {
  id: 'acc_meta_1',
  ownerId: 'user_1',
  username: 'brand_official',
  fullName: 'Brand Official',
  avatarUrl: '',
  followers: 12500,
  following: 340,
  postsCount: 84,
  status: 'authorized',
  proxyUrl: '',
  deviceModel: 'Official Meta Graph API (v22.0 · Instagram Login)',
  encryptedSession: 'v1:aes256gcm:abc:def:123',
  sessionValidUntil: new Date(Date.now() + 30 * 86400 * 1000).toISOString(),
  concurrencyLimit: 4,
  rateLimitRemaining: 190,
  challengeType: 'none',
  lastSyncAt: new Date().toISOString(),
  authProvider: 'official_meta',
  oauthFlow: 'instagram_login',
  igUserId: '17841400000123',
  accountType: 'BUSINESS',
  grantedScopes:
    'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments,instagram_business_manage_messages,instagram_business_manage_insights',
};

test('getAccountAuthProvider and getAccountOAuthFlow detect official_meta flows', () => {
  assert.equal(getAccountAuthProvider(baseMetaAccount), 'official_meta');
  assert.equal(getAccountOAuthFlow(baseMetaAccount), 'instagram_login');
  assert.equal(
    getAccountOAuthFlow({ ...baseMetaAccount, oauthFlow: 'facebook_login', fbPageId: '101999' }),
    'facebook_login'
  );
});

test('resolveAccountCapabilities enforces official OAuth scopes for both Instagram and Facebook Login', () => {
  const fullCaps = resolveAccountCapabilities(baseMetaAccount);
  assert.equal(fullCaps.provider, 'official_meta');
  assert.equal(fullCaps.oauthFlow, 'instagram_login');
  assert.equal(fullCaps.canPublishContent, true);
  assert.equal(fullCaps.canManageComments, true);
  assert.equal(fullCaps.canManageMessages, true);
  assert.equal(fullCaps.canFetchInsights, true);
  assert.equal(fullCaps.canRefreshOAuthToken, true);

  const fbAccount: InstagramAccount = {
    ...baseMetaAccount,
    oauthFlow: 'facebook_login',
    fbPageId: '100222333',
    grantedScopes: 'instagram_basic,instagram_content_publish,pages_show_list',
  };
  const fbCaps = resolveAccountCapabilities(fbAccount);
  assert.equal(fbCaps.oauthFlow, 'facebook_login');
  assert.equal(fbCaps.canReadProfileAndMedia, true);
  assert.equal(fbCaps.canPublishContent, true);
  assert.equal(fbCaps.canManageComments, false);
});

test('matchKeywordAutomationRules matches case-insensitive comment & DM keywords', () => {
  const rules: AutomationRule[] = [
    {
      id: 'rule_1',
      accountId: 'acc_meta_1',
      accountUsername: 'brand_official',
      name: 'Send Guide on GUIDE keyword',
      triggerType: 'comment_keyword',
      keywords: ['guide', 'blueprint'],
      actionType: 'comment_to_dm_private_reply',
      replyTemplate: 'Just sent you the link in your DMs!',
      enabled: true,
      triggeredCount: 0,
    },
  ];

  const matched = matchKeywordAutomationRules(
    rules,
    'comment_keyword',
    'acc_meta_1',
    'Can you send me the BLUEPRINT please?'
  );
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, 'rule_1');
});

test('selectRunnableTasksForFleet and evaluateSessionExpiration work accurately', () => {
  const exp = evaluateSessionExpiration(
    new Date(Date.now() + 10 * 86400 * 1000).toISOString()
  );
  assert.equal(exp.isExpired, false);

  const tasks: AccountTask[] = [
    {
      id: 't1',
      ownerId: 'u1',
      accountId: 'acc_meta_1',
      accountUsername: 'brand_official',
      operationType: 'sync_profile',
      targetHandle: 'default',
      status: 'queued',
      progress: 0,
      retryCount: 0,
      maxRetries: 3,
      errorMessage: '',
    },
  ];
  const schedule = selectRunnableTasksForFleet([baseMetaAccount], tasks);
  assert.deepEqual(schedule.runnableTaskIds, ['t1']);
});
