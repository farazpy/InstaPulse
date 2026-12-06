import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Image,
  KeyRound,
  MessageSquare,
  Plus,
  RefreshCw,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  Webhook,
} from 'lucide-react';
import {
  AutomationRule,
  InstagramAccount,
  MetaApiConfig,
  OfficialCommentItem,
  OfficialConversationItem,
  OfficialMediaItem,
  WebhookEventRecord,
} from '../types';
import {
  getAccountAuthProvider,
  OFFICIAL_INSTAGRAM_SCOPES,
  resolveAccountCapabilities,
} from '../utils/accountEngine';

interface MetaApiStudioPanelProps {
  accounts: InstagramAccount[];
  onConnectWithInstagramOAuth: () => Promise<void>;
  onConnectWithOfficialToken: (params: {
    accessToken: string;
    grantedScopes: string[];
  }) => Promise<void>;
  onLogEvent: (params: {
    accountId: string;
    accountUsername: string;
    category: 'meta_oauth' | 'webhook' | 'task_queue';
    severity: 'info' | 'success' | 'warning' | 'error';
    message: string;
    metadata: string;
  }) => Promise<void>;
  initialSection?: 'config' | 'media_publish' | 'comments_dms' | 'automation_webhooks';
}

const RUNTIME_DEV_ORIGIN =
  'https://ais-dev-6yslau4ekgbw2ht2qhniej-384474894487.asia-east1.run.app';
const RUNTIME_SHARED_ORIGIN =
  'https://ais-pre-6yslau4ekgbw2ht2qhniej-384474894487.asia-east1.run.app';

export const MetaApiStudioPanel: React.FC<MetaApiStudioPanelProps> = ({
  accounts,
  onConnectWithInstagramOAuth,
  onConnectWithOfficialToken,
  onLogEvent,
  initialSection = 'config',
}) => {
  const [activeSection, setActiveSection] = useState<
    'config' | 'media_publish' | 'comments_dms' | 'automation_webhooks'
  >(initialSection);

  const officialAccounts = accounts.filter(
    (a) => getAccountAuthProvider(a) === 'official_meta'
  );
  const [selectedAccountId, setSelectedAccountId] = useState<string>(
    officialAccounts[0]?.id || ''
  );

  useEffect(() => {
    if (!selectedAccountId && officialAccounts.length > 0) {
      setSelectedAccountId(officialAccounts[0].id);
    }
  }, [officialAccounts, selectedAccountId]);

  const activeOfficialAccount =
    officialAccounts.find((a) => a.id === selectedAccountId) ||
    officialAccounts[0] ||
    null;

  // ==========================================================================
  // Section 1: Meta API Configuration State
  // ==========================================================================
  const [config, setConfig] = useState<MetaApiConfig>({
    appId: '',
    hasAppSecret: false,
    appSecretMasked: '',
    redirectUri: `${RUNTIME_DEV_ORIGIN}/auth/instagram/callback`,
    webhookCallbackUrl: `${RUNTIME_DEV_ORIGIN}/api/webhooks/instagram`,
    webhookVerifyToken: 'instapulse_meta_verify_2026',
    apiVersion: 'v22.0',
    appMode: 'development',
    oauthHost: 'instagram_login',
    scopes: OFFICIAL_INSTAGRAM_SCOPES.map((s) => s.scope),
  });
  const [appSecretInput, setAppSecretInput] = useState('');
  const [configStatusMsg, setConfigStatusMsg] = useState('');
  const [configErrorMsg, setConfigErrorMsg] = useState('');
  const [testChecks, setTestChecks] = useState<
    Array<{ name: string; passed: boolean; detail: string }>
  >([]);
  const [isSavingConfig, setIsSavingConfig] = useState(false);
  const [isTestingConfig, setIsTestingConfig] = useState(false);
  const [copiedField, setCopiedField] = useState('');

  // Direct Tester Token Connection State
  const [testerTokenInput, setTesterTokenInput] = useState('');
  const [isConnectingToken, setIsConnectingToken] = useState(false);

  // ==========================================================================
  // Section 2: Media, Publishing & Insights State
  // ==========================================================================
  const [mediaType, setMediaType] = useState<'IMAGE' | 'REELS' | 'VIDEO' | 'CAROUSEL'>('IMAGE');
  const [mediaUrlInput, setMediaUrlInput] = useState('');
  const [carouselUrlsText, setCarouselUrlsText] = useState('');
  const [captionInput, setCaptionInput] = useState('');
  const [mediaList, setMediaList] = useState<OfficialMediaItem[]>([]);
  const [insightsData, setInsightsData] = useState<Array<Record<string, unknown>>>([]);
  const [mediaActionMsg, setMediaActionMsg] = useState('');
  const [mediaErrorMsg, setMediaErrorMsg] = useState('');
  const [isMediaBusy, setIsMediaBusy] = useState(false);

  // ==========================================================================
  // Section 3: Comments & DM Inbox State
  // ==========================================================================
  const [targetMediaIdForComments, setTargetMediaIdForComments] = useState('');
  const [commentsList, setCommentsList] = useState<OfficialCommentItem[]>([]);
  const [selectedCommentId, setSelectedCommentId] = useState('');
  const [commentReplyText, setCommentReplyText] = useState('');
  const [conversationsList, setConversationsList] = useState<OfficialConversationItem[]>([]);
  const [dmRecipientId, setDmRecipientId] = useState('');
  const [dmMessageText, setDmMessageText] = useState('');
  const [commStatusMsg, setCommStatusMsg] = useState('');
  const [commErrorMsg, setCommErrorMsg] = useState('');
  const [isCommBusy, setIsCommBusy] = useState(false);

  // ==========================================================================
  // Section 4: Keyword Automation & Webhooks State
  // ==========================================================================
  const [automationRules, setAutomationRules] = useState<AutomationRule[]>([]);
  const [webhookEvents, setWebhookEvents] = useState<WebhookEventRecord[]>([]);
  const [ruleName, setRuleName] = useState('');
  const [ruleTriggerType, setRuleTriggerType] = useState<'comment_keyword' | 'dm_keyword'>(
    'comment_keyword'
  );
  const [ruleKeywordsInput, setRuleKeywordsInput] = useState('price, link, guide');
  const [ruleActionType, setRuleActionType] = useState<
    'comment_to_dm_private_reply' | 'public_comment_reply' | 'dm_auto_reply'
  >('comment_to_dm_private_reply');
  const [ruleReplyTemplate, setRuleReplyTemplate] = useState(
    'Thanks for your comment! We just sent the details straight to your DM inbox.'
  );
  const [testWebhookText, setTestWebhookText] = useState(
    'Hey! Can you send me the price and guide link?'
  );
  const [testWebhookType, setTestWebhookType] = useState<'comments' | 'messages'>('comments');
  const [autoStatusMsg, setAutoStatusMsg] = useState('');

  const fetchBackendMetaConfig = useCallback(async () => {
    try {
      const resp = await fetch('/api/meta/config');
      if (resp.ok) {
        const data = await resp.json();
        setConfig(data);
      }
    } catch {
      // ignore initial fetch error
    }
  }, []);

  const fetchAutomationAndWebhooks = useCallback(async () => {
    try {
      const [rulesResp, eventsResp] = await Promise.all([
        fetch('/api/meta/automation/rules'),
        fetch('/api/meta/webhooks/events'),
      ]);
      if (rulesResp.ok) {
        const rData = await rulesResp.json();
        setAutomationRules(rData.rules || []);
      }
      if (eventsResp.ok) {
        const eData = await eventsResp.json();
        setWebhookEvents(eData.events || []);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    fetchBackendMetaConfig();
    fetchAutomationAndWebhooks();
  }, [fetchBackendMetaConfig, fetchAutomationAndWebhooks]);

  const handleCopy = (key: string, value: string) => {
    navigator.clipboard.writeText(value);
    setCopiedField(key);
    setTimeout(() => setCopiedField(''), 1800);
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingConfig(true);
    setConfigStatusMsg('');
    setConfigErrorMsg('');
    try {
      const resp = await fetch('/api/meta/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: config.appId,
          appSecret: appSecretInput,
          redirectUri: config.redirectUri,
          webhookCallbackUrl: config.webhookCallbackUrl,
          webhookVerifyToken: config.webhookVerifyToken,
          apiVersion: config.apiVersion,
          appMode: config.appMode,
          oauthHost: config.oauthHost,
          scopes: config.scopes,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Failed to save Meta configuration');
      }
      setConfig(data.config);
      setAppSecretInput('');
      setConfigStatusMsg(data.message || 'Meta configuration saved and encrypted on backend.');
    } catch (err: unknown) {
      setConfigErrorMsg(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setIsSavingConfig(false);
    }
  };

  const handleTestConfig = async () => {
    setIsTestingConfig(true);
    setConfigErrorMsg('');
    try {
      const resp = await fetch('/api/meta/config/test', { method: 'POST' });
      const data = await resp.json();
      setTestChecks(data.checks || []);
    } catch (err: unknown) {
      setConfigErrorMsg(err instanceof Error ? err.message : 'Connection test failed');
    } finally {
      setIsTestingConfig(false);
    }
  };

  const handleConnectTesterToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testerTokenInput.trim()) return;
    setIsConnectingToken(true);
    setConfigErrorMsg('');
    setConfigStatusMsg('');
    try {
      await onConnectWithOfficialToken({
        accessToken: testerTokenInput.trim(),
        grantedScopes: config.scopes,
      });
      setTesterTokenInput('');
      setConfigStatusMsg(
        'Connected Official Instagram account via Access Token and sealed long-lived token in AES-256-GCM vault.'
      );
    } catch (err: unknown) {
      setConfigErrorMsg(
        err instanceof Error ? err.message : 'Failed to connect Official Access Token'
      );
    } finally {
      setIsConnectingToken(false);
    }
  };

  const toggleScope = (scope: string) => {
    setConfig((prev) => {
      const exists = prev.scopes.includes(scope);
      const next = exists
        ? prev.scopes.filter((s) => s !== scope)
        : [...prev.scopes, scope];
      return { ...prev, scopes: next.length > 0 ? next : [scope] };
    });
  };

  // ==========================================================================
  // Section 2 Handlers: Media & Insights
  // ==========================================================================
  const handleFetchMedia = async () => {
    if (!activeOfficialAccount) return;
    setIsMediaBusy(true);
    setMediaErrorMsg('');
    setMediaActionMsg('');
    try {
      const resp = await fetch('/api/meta/media/list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeOfficialAccount.encryptedSession,
          limit: 20,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to fetch media');
      setMediaList(data.media || []);
      setMediaActionMsg(
        `Loaded ${(data.media || []).length} posts/Reels from Official Meta Graph API for @${activeOfficialAccount.username}.`
      );
    } catch (err: unknown) {
      setMediaErrorMsg(err instanceof Error ? err.message : 'Failed to fetch media');
    } finally {
      setIsMediaBusy(false);
    }
  };

  const handleFetchInsights = async () => {
    if (!activeOfficialAccount) return;
    setIsMediaBusy(true);
    setMediaErrorMsg('');
    setMediaActionMsg('');
    try {
      const resp = await fetch('/api/meta/insights', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeOfficialAccount.encryptedSession,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to fetch insights');
      setInsightsData(data.insights || []);
      setMediaActionMsg(
        `Fetched ${(data.insights || []).length} official insights metrics for @${activeOfficialAccount.username}.`
      );
    } catch (err: unknown) {
      setMediaErrorMsg(err instanceof Error ? err.message : 'Failed to fetch insights');
    } finally {
      setIsMediaBusy(false);
    }
  };

  const handlePublishMedia = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOfficialAccount) return;
    setIsMediaBusy(true);
    setMediaErrorMsg('');
    setMediaActionMsg('');
    try {
      const carouselUrls =
        mediaType === 'CAROUSEL'
          ? carouselUrlsText
              .split(/\r?\n|,/)
              .map((u) => u.trim())
              .filter(Boolean)
          : undefined;

      const resp = await fetch('/api/meta/media/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeOfficialAccount.encryptedSession,
          mediaType,
          mediaUrl: mediaUrlInput.trim(),
          carouselUrls,
          caption: captionInput.trim(),
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Media publishing failed');

      setMediaActionMsg(data.message);
      setMediaUrlInput('');
      setCarouselUrlsText('');
      setCaptionInput('');
      await onLogEvent({
        accountId: activeOfficialAccount.id,
        accountUsername: activeOfficialAccount.username,
        category: 'meta_oauth',
        severity: 'success',
        message: data.message,
        metadata: `media_id=${data.mediaId}`,
      });
    } catch (err: unknown) {
      setMediaErrorMsg(err instanceof Error ? err.message : 'Failed to publish media');
    } finally {
      setIsMediaBusy(false);
    }
  };

  // ==========================================================================
  // Section 3 Handlers: Comments & Direct Messages
  // ==========================================================================
  const handleLoadComments = async (mediaIdToLoad?: string) => {
    const mId = (mediaIdToLoad || targetMediaIdForComments).trim();
    if (!activeOfficialAccount || !mId) return;
    setIsCommBusy(true);
    setCommErrorMsg('');
    setCommStatusMsg('');
    try {
      const resp = await fetch('/api/meta/comments/list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeOfficialAccount.encryptedSession,
          mediaId: mId,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to load comments');
      setCommentsList(data.comments || []);
      setCommStatusMsg(`Loaded ${(data.comments || []).length} comments for media ${mId}.`);
    } catch (err: unknown) {
      setCommErrorMsg(err instanceof Error ? err.message : 'Failed to load comments');
    } finally {
      setIsCommBusy(false);
    }
  };

  const handlePublicCommentReply = async () => {
    if (!activeOfficialAccount || !selectedCommentId.trim() || !commentReplyText.trim()) return;
    setIsCommBusy(true);
    setCommErrorMsg('');
    setCommStatusMsg('');
    try {
      const resp = await fetch('/api/meta/comments/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeOfficialAccount.encryptedSession,
          commentId: selectedCommentId.trim(),
          message: commentReplyText.trim(),
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to reply to comment');
      setCommStatusMsg(data.message);
      setCommentReplyText('');
    } catch (err: unknown) {
      setCommErrorMsg(err instanceof Error ? err.message : 'Comment reply failed');
    } finally {
      setIsCommBusy(false);
    }
  };

  const handleCommentToDmPrivateReply = async () => {
    if (!activeOfficialAccount || !selectedCommentId.trim() || !commentReplyText.trim()) return;
    setIsCommBusy(true);
    setCommErrorMsg('');
    setCommStatusMsg('');
    try {
      const resp = await fetch('/api/meta/comments/private-reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeOfficialAccount.encryptedSession,
          commentId: selectedCommentId.trim(),
          message: commentReplyText.trim(),
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Comment-to-DM private reply failed');
      setCommStatusMsg(data.message);
      setCommentReplyText('');
      await onLogEvent({
        accountId: activeOfficialAccount.id,
        accountUsername: activeOfficialAccount.username,
        category: 'meta_oauth',
        severity: 'success',
        message: data.message,
        metadata: `comment_id=${selectedCommentId.trim()}`,
      });
    } catch (err: unknown) {
      setCommErrorMsg(err instanceof Error ? err.message : 'Private reply failed');
    } finally {
      setIsCommBusy(false);
    }
  };

  const handleHideComment = async (commentId: string, hide: boolean) => {
    if (!activeOfficialAccount) return;
    setIsCommBusy(true);
    setCommErrorMsg('');
    try {
      const resp = await fetch('/api/meta/comments/hide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeOfficialAccount.encryptedSession,
          commentId,
          hide,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Hide/unhide comment failed');
      setCommStatusMsg(data.message);
      setCommentsList((prev) =>
        prev.map((c) => (c.id === commentId ? { ...c, hidden: hide } : c))
      );
    } catch (err: unknown) {
      setCommErrorMsg(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setIsCommBusy(false);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (!activeOfficialAccount) return;
    setIsCommBusy(true);
    setCommErrorMsg('');
    try {
      const resp = await fetch('/api/meta/comments/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeOfficialAccount.encryptedSession,
          commentId,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Delete comment failed');
      setCommStatusMsg(data.message);
      setCommentsList((prev) => prev.filter((c) => c.id !== commentId));
    } catch (err: unknown) {
      setCommErrorMsg(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setIsCommBusy(false);
    }
  };

  const handleLoadConversations = async () => {
    if (!activeOfficialAccount) return;
    setIsCommBusy(true);
    setCommErrorMsg('');
    setCommStatusMsg('');
    try {
      const resp = await fetch('/api/meta/messages/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeOfficialAccount.encryptedSession,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to load DM inbox');
      setConversationsList(data.conversations || []);
      setCommStatusMsg(
        `Loaded ${(data.conversations || []).length} DM conversations for @${activeOfficialAccount.username}.`
      );
    } catch (err: unknown) {
      setCommErrorMsg(err instanceof Error ? err.message : 'Failed to load conversations');
    } finally {
      setIsCommBusy(false);
    }
  };

  const handleSendDirectMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOfficialAccount || !dmRecipientId.trim() || !dmMessageText.trim()) return;
    setIsCommBusy(true);
    setCommErrorMsg('');
    setCommStatusMsg('');
    try {
      const resp = await fetch('/api/meta/messages/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeOfficialAccount.encryptedSession,
          recipientId: dmRecipientId.trim(),
          message: dmMessageText.trim(),
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to send DM');
      setCommStatusMsg(data.message);
      setDmMessageText('');
    } catch (err: unknown) {
      setCommErrorMsg(err instanceof Error ? err.message : 'DM send failed');
    } finally {
      setIsCommBusy(false);
    }
  };

  // ==========================================================================
  // Section 4 Handlers: Keyword Automation & Real-Time Webhooks
  // ==========================================================================
  const handleCreateAutomationRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const keywords = ruleKeywordsInput
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    if (keywords.length === 0 || !ruleReplyTemplate.trim()) return;

    const targetAcc = activeOfficialAccount || accounts[0];
    const resp = await fetch('/api/meta/automation/rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: targetAcc?.id || 'ALL',
        accountUsername: targetAcc?.username || 'all_official_accounts',
        name: ruleName.trim() || `Keyword Trigger (${keywords.slice(0, 2).join(', ')})`,
        triggerType: ruleTriggerType,
        keywords,
        actionType: ruleActionType,
        replyTemplate: ruleReplyTemplate.trim(),
        enabled: true,
        encryptedSession: targetAcc?.encryptedSession || '',
      }),
    });
    const data = await resp.json();
    if (resp.ok && data.rule) {
      setAutomationRules((prev) => [data.rule, ...prev]);
      setRuleName('');
      setAutoStatusMsg(`Created keyword automation rule "${data.rule.name}".`);
    }
  };

  const handleDeleteRule = async (ruleId: string) => {
    const resp = await fetch(`/api/meta/automation/rules/${ruleId}`, {
      method: 'DELETE',
    });
    if (resp.ok) {
      setAutomationRules((prev) => prev.filter((r) => r.id !== ruleId));
    }
  };

  const handleDispatchTestWebhook = async () => {
    const igAccountId = activeOfficialAccount?.igUserId || '17841400000000000';
    const payload =
      testWebhookType === 'comments'
        ? {
            object: 'instagram',
            entry: [
              {
                id: igAccountId,
                time: Math.floor(Date.now() / 1000),
                changes: [
                  {
                    field: 'comments',
                    value: {
                      id: `1800${Date.now().toString().slice(-8)}`,
                      text: testWebhookText,
                      from: {
                        id: '9988776655',
                        username: 'customer_inquiry',
                      },
                      media: {
                        id: '179922334455',
                        media_product_type: 'FEED',
                      },
                    },
                  },
                ],
              },
            ],
          }
        : {
            object: 'instagram',
            entry: [
              {
                id: igAccountId,
                time: Math.floor(Date.now() / 1000),
                messaging: [
                  {
                    sender: { id: '9988776655' },
                    recipient: { id: igAccountId },
                    timestamp: Date.now(),
                    message: {
                      mid: `m_${Date.now()}`,
                      text: testWebhookText,
                    },
                  },
                ],
              },
            ],
          };

    const resp = await fetch('/api/webhooks/instagram', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-InstaPulse-Webhook-Test': '1',
      },
      body: JSON.stringify(payload),
    });
    const data = await resp.json();
    if (resp.ok) {
      await fetchAutomationAndWebhooks();
      const firstEvent = (data.events || [])[0];
      setAutoStatusMsg(
        `Processed real-time webhook event (${testWebhookType}): ${
          firstEvent?.automationActionTaken || 'Logged'
        }`
      );
      await onLogEvent({
        accountId: activeOfficialAccount?.id || 'meta_webhook',
        accountUsername: activeOfficialAccount?.username || 'webhook_engine',
        category: 'webhook',
        severity: 'info',
        message: `Webhook event [${testWebhookType}] "${testWebhookText.slice(0, 60)}" -> ${
          firstEvent?.automationActionTaken || 'Recorded'
        }`,
        metadata: `ig_user_id=${igAccountId}`,
      });
    }
  };

  const activeCaps = activeOfficialAccount
    ? resolveAccountCapabilities(activeOfficialAccount)
    : null;

  return (
    <div className="space-y-6">
      {/* Sub-Navigation Bar & Connect with Instagram OAuth Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
          {(
            [
              ['config', 'Meta API Configuration', Settings],
              ['media_publish', 'Publishing, Media & Insights', Image],
              ['comments_dms', 'Comments & Direct Messaging', MessageSquare],
              ['automation_webhooks', 'Keyword Automation & Webhooks', Webhook],
            ] as const
          ).map(([secKey, label, Icon]) => (
            <button
              key={secKey}
              type="button"
              onClick={() => setActiveSection(secKey)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeSection === secKey
                  ? 'bg-white text-slate-900 font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {officialAccounts.length > 0 && (
            <select
              aria-label="Select active Official Meta Instagram account"
              value={activeOfficialAccount?.id || ''}
              onChange={(e) => setSelectedAccountId(e.target.value)}
              className="px-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900 font-medium"
            >
              {officialAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  @{acc.username} (Official Meta API · {acc.accountType || 'BUSINESS'})
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={onConnectWithInstagramOAuth}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Connect with Instagram
          </button>
        </div>
      </div>

      {/* ====================================================================
          SECTION 1: META API CONFIGURATION & DEVELOPMENT MODE TESTER CONNECT
         ==================================================================== */}
      {activeSection === 'config' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleSaveConfig}
            className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-6 space-y-5"
          >
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Official Meta Instagram API & OAuth 2.0 Configuration
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Sensitive credentials (Meta App Secret) are encrypted with AES-256-GCM and stored exclusively on the backend.
                </p>
              </div>
              <span className="text-[11px] font-mono text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-md shrink-0">
                {config.appMode === 'development'
                  ? 'Meta Development Mode Active'
                  : 'Production Mode Active'}
              </span>
            </div>

            {configStatusMsg && (
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{configStatusMsg}</span>
              </div>
            )}

            {configErrorMsg && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                {configErrorMsg}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="meta-app-id"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Meta App ID (Instagram App ID)
                </label>
                <input
                  id="meta-app-id"
                  type="text"
                  placeholder="e.g. 123456789012345"
                  value={config.appId}
                  onChange={(e) => setConfig({ ...config, appId: e.target.value })}
                  className="w-full px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                />
              </div>

              <div>
                <label
                  htmlFor="meta-app-secret"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Meta App Secret{' '}
                  {config.hasAppSecret && (
                    <span className="text-emerald-700 font-mono">
                      (Saved: {config.appSecretMasked})
                    </span>
                  )}
                </label>
                <input
                  id="meta-app-secret"
                  type="password"
                  placeholder={
                    config.hasAppSecret
                      ? 'Leave blank to keep stored secret or enter new secret'
                      : 'Enter Meta App Secret (encrypted on backend)'
                  }
                  value={appSecretInput}
                  onChange={(e) => setAppSecretInput(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                />
              </div>

              <div>
                <label
                  htmlFor="meta-api-version"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Meta Graph API Version
                </label>
                <select
                  id="meta-api-version"
                  value={config.apiVersion}
                  onChange={(e) => setConfig({ ...config, apiVersion: e.target.value })}
                  className="w-full px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                >
                  <option value="v22.0">v22.0 (Latest Official Meta Graph API)</option>
                  <option value="v21.0">v21.0</option>
                  <option value="v20.0">v20.0</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="meta-app-mode"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Meta App Environment Mode
                </label>
                <select
                  id="meta-app-mode"
                  value={config.appMode}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      appMode: e.target.value as 'development' | 'production',
                    })
                  }
                  className="w-full px-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                >
                  <option value="development">
                    Development Mode (Instagram Tester Accounts — No App Review Required)
                  </option>
                  <option value="production">
                    Production Mode (Live Approved Permissions)
                  </option>
                </select>
              </div>

              <div className="md:col-span-2">
                <label
                  htmlFor="meta-redirect-uri"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  OAuth Redirect URI (Add this in Meta Dashboard under <strong>&ldquo;API setup with Instagram login&rdquo;</strong>)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="meta-redirect-uri"
                    type="text"
                    value={config.redirectUri}
                    onChange={(e) => setConfig({ ...config, redirectUri: e.target.value })}
                    className="flex-1 px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                  />
                  <button
                    type="button"
                    onClick={() => handleCopy('redirect', config.redirectUri)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100 shrink-0"
                  >
                    {copiedField === 'redirect' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    Copy URI
                  </button>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] text-slate-500 font-mono">
                  <span>
                    Dev Callback: {RUNTIME_DEV_ORIGIN}/auth/instagram/callback
                  </span>
                  <span>·</span>
                  <span>
                    Shared Callback: {RUNTIME_SHARED_ORIGIN}/auth/instagram/callback
                  </span>
                </div>
              </div>

              <div>
                <label
                  htmlFor="meta-webhook-url"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Webhook Callback URL
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="meta-webhook-url"
                    type="text"
                    value={config.webhookCallbackUrl}
                    onChange={(e) =>
                      setConfig({ ...config, webhookCallbackUrl: e.target.value })
                    }
                    className="flex-1 px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                  />
                  <button
                    type="button"
                    onClick={() => handleCopy('webhook', config.webhookCallbackUrl)}
                    className="inline-flex items-center gap-1 px-2.5 py-2 text-xs text-slate-700 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100 shrink-0"
                  >
                    {copiedField === 'webhook' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="meta-verify-token"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Webhook Verify Token (`hub.verify_token`)
                </label>
                <input
                  id="meta-verify-token"
                  type="text"
                  value={config.webhookVerifyToken}
                  onChange={(e) =>
                    setConfig({ ...config, webhookVerifyToken: e.target.value })
                  }
                  className="w-full px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                />
              </div>

              <div>
                <label
                  htmlFor="meta-deauth-url"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Deauthorize Callback URL (Required in Business Login Settings)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="meta-deauth-url"
                    type="text"
                    readOnly
                    value={`${window.location.origin}/api/webhooks/instagram/deauthorize`}
                    className="flex-1 px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-700"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(
                        'deauth',
                        `${window.location.origin}/api/webhooks/instagram/deauthorize`
                      )
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-2 text-xs text-slate-700 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100 shrink-0"
                  >
                    {copiedField === 'deauth' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="meta-deletion-url"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Data Deletion Request URL
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="meta-deletion-url"
                    type="text"
                    readOnly
                    value={`${window.location.origin}/api/webhooks/instagram/data-deletion`}
                    className="flex-1 px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-700"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(
                        'deletion',
                        `${window.location.origin}/api/webhooks/instagram/data-deletion`
                      )
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-2 text-xs text-slate-700 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100 shrink-0"
                  >
                    {copiedField === 'deletion' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* Official Instagram Permissions Scope Matrix */}
            <div className="pt-2 space-y-2.5">
              <div className="text-xs font-semibold text-slate-800">
                Official Instagram OAuth Scopes (Instagram API with Instagram Login)
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {OFFICIAL_INSTAGRAM_SCOPES.map((item) => {
                  const checked = config.scopes.includes(item.scope);
                  return (
                    <label
                      key={item.scope}
                      className={`flex items-start gap-2.5 p-3 rounded-lg border text-xs cursor-pointer transition-colors ${
                        checked
                          ? 'bg-blue-50/40 border-blue-200 text-slate-900'
                          : 'bg-[#F9FAFB] border-slate-200 text-slate-600'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleScope(item.scope)}
                        className="mt-0.5 rounded border-slate-300 text-blue-600"
                      />
                      <div className="min-w-0">
                        <div className="font-mono font-semibold text-[11px] text-slate-900">
                          {item.scope}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {item.capability}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
              <button
                type="button"
                disabled={isTestingConfig}
                onClick={handleTestConfig}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors"
              >
                <Activity className="w-3.5 h-3.5 text-blue-600" />
                {isTestingConfig ? 'Testing Graph API...' : 'Test Connection & Configuration'}
              </button>

              <button
                type="submit"
                disabled={isSavingConfig}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors"
              >
                {isSavingConfig ? 'Encrypting & Saving...' : 'Save Meta Configuration'}
              </button>
            </div>

            {testChecks.length > 0 && (
              <div className="p-4 rounded-xl bg-[#F9FAFB] border border-slate-200 space-y-2">
                <div className="text-xs font-semibold text-slate-900">
                  Configuration & Connectivity Diagnostics
                </div>
                {testChecks.map((chk, idx) => (
                  <div
                    key={idx}
                    className="flex items-start justify-between gap-3 text-xs py-1 border-b border-slate-100 last:border-0"
                  >
                    <span className="font-medium text-slate-800">{chk.name}</span>
                    <span
                      className={`font-mono text-[11px] ${
                        chk.passed ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {chk.passed ? 'PASS' : 'INFO'} — {chk.detail}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </form>

          {/* Right Column: Development Mode Tester Token Connect & OAuth Guide */}
          <div className="lg:col-span-4 space-y-6">
            <form
              onSubmit={handleConnectTesterToken}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
            >
              <div>
                <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                  <KeyRound className="w-4 h-4 text-blue-600" />
                  Development Mode Tester Token
                </h3>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                  In Meta Development Mode, you can connect authorized Instagram Tester accounts immediately using an official User Access Token generated in your Meta App Dashboard (without waiting for App Review).
                </p>
              </div>

              <div>
                <label
                  htmlFor="tester-access-token"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Official Instagram User Access Token (`IGAA...` or `EAAG...`)
                </label>
                <input
                  id="tester-access-token"
                  type="password"
                  required
                  placeholder="Paste Instagram Access Token..."
                  value={testerTokenInput}
                  onChange={(e) => setTesterTokenInput(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                />
              </div>

              <button
                type="submit"
                disabled={isConnectingToken}
                className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                {isConnectingToken
                  ? 'Verifying with graph.instagram.com...'
                  : 'Exchange & Connect Official Account'}
              </button>
            </form>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
              <div className="font-semibold text-slate-900">
                Meta App Dashboard Setup Checklist
              </div>
              <ol className="list-decimal list-inside space-y-2 text-slate-600 leading-relaxed">
                <li>
                  Under <strong>Use cases</strong>, click <strong>Customise</strong> on <strong>&ldquo;Manage messaging &amp; content on Instagram&rdquo;</strong>.
                </li>
                <li>
                  Under <strong>Permissions</strong>, ensure these are added: <span className="font-mono text-[11px]">instagram_business_basic</span>, <span className="font-mono text-[11px]">instagram_business_content_publish</span>, <span className="font-mono text-[11px]">instagram_business_manage_comments</span>, <span className="font-mono text-[11px]">instagram_business_manage_messages</span>, and <span className="font-mono text-[11px]">instagram_business_manage_insights</span>.
                </li>
                <li>
                  In <strong>Settings &rarr; Instagram business login</strong>, paste the <strong>OAuth Redirect URI</strong> shown on the left.
                </li>
                <li>
                  Under <strong>Webhooks</strong>, paste the <strong>Webhook Callback URL</strong> and <strong>Verify Token</strong> and subscribe to <span className="font-mono text-[11px]">comments</span> and <span className="font-mono text-[11px]">messages</span>.
                </li>
                <li>
                  Under <strong>App Roles &rarr; Roles</strong>, add your Instagram account as an <strong>Instagram Tester</strong> and accept in Instagram Web (<span className="font-mono text-[11px]">Settings &rarr; Apps and Websites &rarr; Tester Invites</span>).
                </li>
                <li>
                  Click <strong>Connect with Instagram</strong> to launch the official OAuth popup or paste a generated Tester Access Token above.
                </li>
              </ol>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          SECTION 2: CONTENT PUBLISHING, MEDIA & ACCOUNT INSIGHTS
         ==================================================================== */}
      {activeSection === 'media_publish' && (
        <div className="space-y-6">
          {!activeOfficialAccount ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
              <div className="text-sm font-semibold text-slate-900">
                No Official Meta API Account Connected Yet
              </div>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Click &ldquo;Connect with Instagram&rdquo; in the top right or paste a Meta Development Mode Tester Access Token in the Configuration tab to unlock Official Content Publishing, Media, and Insights.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Official Content Publisher Form */}
              <form
                onSubmit={handlePublishMedia}
                className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4"
              >
                <div className="border-b border-slate-100 pb-3">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Official Content Publishing — @{activeOfficialAccount.username}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Creates official Graph API media containers (<code className="font-mono">POST /{activeOfficialAccount.igUserId || 'me'}/media</code>) and publishes via <code className="font-mono">/media_publish</code>.
                  </p>
                </div>

                {!activeCaps?.canPublishContent && (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
                    Permission <code className="font-mono">instagram_business_content_publish</code> is required for publishing.
                  </div>
                )}

                {mediaActionMsg && (
                  <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
                    {mediaActionMsg}
                  </div>
                )}

                {mediaErrorMsg && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                    {mediaErrorMsg}
                  </div>
                )}

                <div>
                  <label
                    htmlFor="meta-media-type"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Content Format
                  </label>
                  <select
                    id="meta-media-type"
                    value={mediaType}
                    onChange={(e) =>
                      setMediaType(
                        e.target.value as 'IMAGE' | 'REELS' | 'VIDEO' | 'CAROUSEL'
                      )
                    }
                    className="w-full px-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                  >
                    <option value="IMAGE">Single Feed Image (IMAGE)</option>
                    <option value="REELS">Instagram Reel (REELS)</option>
                    <option value="VIDEO">Video Post (VIDEO)</option>
                    <option value="CAROUSEL">Multi-Item Carousel Album (CAROUSEL · 2–10 items)</option>
                  </select>
                </div>

                {mediaType === 'CAROUSEL' ? (
                  <div>
                    <label
                      htmlFor="meta-carousel-urls"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Carousel Item Public HTTPS URLs (One URL per line, 2 to 10 items)
                    </label>
                    <textarea
                      id="meta-carousel-urls"
                      rows={4}
                      required
                      placeholder={'https://example.com/slide1.jpg\nhttps://example.com/slide2.jpg'}
                      value={carouselUrlsText}
                      onChange={(e) => setCarouselUrlsText(e.target.value)}
                      className="w-full p-3 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                    />
                  </div>
                ) : (
                  <div>
                    <label
                      htmlFor="meta-media-url"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Public HTTPS {mediaType === 'IMAGE' ? 'Image (JPEG)' : 'Video (MP4/MOV)'} URL
                    </label>
                    <input
                      id="meta-media-url"
                      type="url"
                      required
                      placeholder="https://example.com/media-asset.jpg"
                      value={mediaUrlInput}
                      onChange={(e) => setMediaUrlInput(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                    />
                  </div>
                )}

                <div>
                  <label
                    htmlFor="meta-caption"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Caption & Hashtags
                  </label>
                  <textarea
                    id="meta-caption"
                    rows={3}
                    placeholder="Write caption (up to 2,200 characters)..."
                    value={captionInput}
                    onChange={(e) => setCaptionInput(e.target.value)}
                    className="w-full p-3 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isMediaBusy || !activeCaps?.canPublishContent}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors"
                >
                  <Send className="w-3.5 h-3.5" />
                  {isMediaBusy ? 'Publishing Container...' : `Publish ${mediaType} via Official API`}
                </button>
              </form>

              {/* Right Column: Live Media Feed & Account Insights */}
              <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-100 pb-4">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Published Posts, Reels & Account Analytics
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Live media objects and <code className="font-mono">instagram_business_manage_insights</code> metrics.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isMediaBusy}
                      onClick={handleFetchMedia}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Fetch Posts & Reels
                    </button>
                    <button
                      type="button"
                      disabled={isMediaBusy}
                      onClick={handleFetchInsights}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100"
                    >
                      <BarChart3 className="w-3.5 h-3.5 text-blue-600" />
                      Fetch Insights
                    </button>
                  </div>
                </div>

                {insightsData.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {insightsData.map((metric, idx) => {
                      const totalVal =
                        (metric.total_value as { value?: number } | undefined)?.value ??
                        ((metric.values as Array<{ value?: number }> | undefined)?.[0]?.value ?? 0);
                      return (
                        <div
                          key={idx}
                          className="p-3 rounded-lg bg-[#F9FAFB] border border-slate-200"
                        >
                          <div className="text-[11px] font-medium text-slate-500">
                            {String(metric.title || metric.name || 'Metric')}
                          </div>
                          <div className="text-lg font-bold font-mono text-slate-900 mt-1">
                            {Number(totalVal).toLocaleString()}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {mediaList.length === 0 ? (
                  <div className="py-12 text-center text-xs text-slate-500">
                    Click &ldquo;Fetch Posts &amp; Reels&rdquo; above to retrieve live media items from the Official Meta Graph API.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200 max-h-[420px] overflow-y-auto">
                    {mediaList.map((item) => (
                      <div
                        key={item.id}
                        className="py-3 flex items-center justify-between gap-4 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-semibold text-slate-900">
                              {item.media_product_type || item.media_type}
                            </span>
                            <span className="font-mono text-[11px] text-slate-500">
                              ID: {item.id}
                            </span>
                          </div>
                          <p className="text-slate-600 truncate max-w-md mt-0.5">
                            {item.caption || '(No caption)'}
                          </p>
                          <div className="text-[11px] text-slate-500 font-mono mt-1">
                            Likes: {item.like_count ?? 0} · Comments: {item.comments_count ?? 0}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            setTargetMediaIdForComments(item.id);
                            setActiveSection('comments_dms');
                            handleLoadComments(item.id);
                          }}
                          className="px-3 py-1.5 text-xs font-medium text-blue-600 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 shrink-0"
                        >
                          Manage Comments
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          SECTION 3: COMMENT MANAGEMENT, COMMENT-TO-DM & DIRECT MESSAGING
         ==================================================================== */}
      {activeSection === 'comments_dms' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Comment Moderation & Comment-to-DM Private Replies */}
          <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="border-b border-slate-100 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">
                Official Comment Management & Comment-to-DM Private Reply
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Read, reply, hide/unhide, delete comments, or dispatch a single Private Reply via DM within 7 days of the comment.
              </p>
            </div>

            {commStatusMsg && (
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
                {commStatusMsg}
              </div>
            )}
            {commErrorMsg && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                {commErrorMsg}
              </div>
            )}

            <div className="flex items-center gap-2">
              <input
                type="text"
                aria-label="Target Media ID for comments"
                placeholder="Enter Instagram Media ID..."
                value={targetMediaIdForComments}
                onChange={(e) => setTargetMediaIdForComments(e.target.value)}
                className="flex-1 px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
              />
              <button
                type="button"
                disabled={isCommBusy || !activeOfficialAccount}
                onClick={() => handleLoadComments()}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100 shrink-0"
              >
                Load Comments
              </button>
            </div>

            {commentsList.length > 0 && (
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg max-h-56 overflow-y-auto">
                {commentsList.map((c) => (
                  <div
                    key={c.id}
                    className="p-3 flex items-start justify-between gap-3 text-xs hover:bg-slate-50"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900">
                        @{c.username}{' '}
                        <span className="font-mono text-[11px] text-slate-400">
                          ({c.id})
                        </span>
                      </div>
                      <p className="text-slate-700 mt-0.5">{c.text}</p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setSelectedCommentId(c.id)}
                        className="px-2 py-1 text-[11px] font-medium text-blue-600 bg-blue-50 rounded"
                      >
                        Select
                      </button>
                      <button
                        type="button"
                        title={c.hidden ? 'Unhide comment' : 'Hide comment'}
                        onClick={() => handleHideComment(c.id, !c.hidden)}
                        className="p-1 text-slate-500 hover:text-slate-900"
                      >
                        {c.hidden ? (
                          <Eye className="w-3.5 h-3.5" />
                        ) : (
                          <EyeOff className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        title="Delete comment"
                        onClick={() => handleDeleteComment(c.id)}
                        className="p-1 text-slate-500 hover:text-red-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="pt-2 space-y-3 border-t border-slate-100">
              <div>
                <label
                  htmlFor="target-comment-id"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Target Comment ID
                </label>
                <input
                  id="target-comment-id"
                  type="text"
                  placeholder="Comment ID (e.g. 1800543210987)"
                  value={selectedCommentId}
                  onChange={(e) => setSelectedCommentId(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                />
              </div>
              <div>
                <label
                  htmlFor="comment-reply-message"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Reply Message (Public Reply or Comment-to-DM Private Reply)
                </label>
                <textarea
                  id="comment-reply-message"
                  rows={2}
                  placeholder="Write reply message..."
                  value={commentReplyText}
                  onChange={(e) => setCommentReplyText(e.target.value)}
                  className="w-full p-2.5 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={isCommBusy || !activeOfficialAccount}
                  onClick={handlePublicCommentReply}
                  className="px-3.5 py-2 text-xs font-medium text-slate-800 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100"
                >
                  Post Public Comment Reply
                </button>
                <button
                  type="button"
                  disabled={isCommBusy || !activeOfficialAccount}
                  onClick={handleCommentToDmPrivateReply}
                  className="px-3.5 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700"
                >
                  Send Comment-to-DM Private Reply
                </button>
              </div>
            </div>
          </div>

          {/* Direct Messaging Inbox & 24h Window Reply */}
          <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Direct Messaging Inbox (`instagram_business_manage_messages`)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Manage conversations and send permitted message replies within Meta&apos;s 24-hour standard messaging window.
                </p>
              </div>
              <button
                type="button"
                disabled={isCommBusy || !activeOfficialAccount}
                onClick={handleLoadConversations}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100 shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Load DM Inbox
              </button>
            </div>

            {conversationsList.length > 0 && (
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg max-h-56 overflow-y-auto">
                {conversationsList.map((conv) => {
                  const firstParticipant = conv.participants?.data?.[0];
                  const latestMsg = conv.messages?.data?.[0];
                  return (
                    <div
                      key={conv.id}
                      className="p-3 flex items-start justify-between gap-3 text-xs hover:bg-slate-50"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900">
                          {firstParticipant?.username
                            ? `@${firstParticipant.username}`
                            : `Thread ${conv.id.slice(0, 12)}`}
                        </div>
                        <p className="text-slate-600 truncate max-w-sm mt-0.5">
                          {latestMsg?.message || '(Conversation thread)'}
                        </p>
                      </div>
                      {firstParticipant?.id && (
                        <button
                          type="button"
                          onClick={() => setDmRecipientId(firstParticipant.id)}
                          className="px-2.5 py-1 text-[11px] font-medium text-blue-600 bg-blue-50 rounded shrink-0"
                        >
                          Reply IGSID
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <form onSubmit={handleSendDirectMessage} className="space-y-3 pt-2">
              <div>
                <label
                  htmlFor="dm-recipient-igsid"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Recipient Instagram-Scoped ID (IGSID)
                </label>
                <input
                  id="dm-recipient-igsid"
                  type="text"
                  required
                  placeholder="Recipient IGSID (e.g. 9988776655)"
                  value={dmRecipientId}
                  onChange={(e) => setDmRecipientId(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                />
              </div>

              <div>
                <label
                  htmlFor="dm-reply-text"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Direct Message Text (Up to 1,000 characters · 24-hour window)
                </label>
                <textarea
                  id="dm-reply-text"
                  rows={3}
                  required
                  placeholder="Write direct message reply..."
                  value={dmMessageText}
                  onChange={(e) => setDmMessageText(e.target.value)}
                  className="w-full p-2.5 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                />
              </div>

              <button
                type="submit"
                disabled={isCommBusy || !activeOfficialAccount}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                Send Official Direct Message
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ====================================================================
          SECTION 4: KEYWORD COMMENT/DM AUTOMATION & REAL-TIME WEBHOOKS
         ==================================================================== */}
      {activeSection === 'automation_webhooks' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Keyword Automation Rule Builder & Active Rules */}
          <div className="lg:col-span-6 space-y-6">
            <form
              onSubmit={handleCreateAutomationRule}
              className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
            >
              <div className="border-b border-slate-100 pb-3">
                <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-blue-600" />
                  Keyword-Based Comment, Comment-to-DM & DM Automation
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Automatically replies to incoming webhook comments or DMs containing specified keywords within Meta&apos;s rate and messaging window restrictions.
                </p>
              </div>

              {autoStatusMsg && (
                <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
                  {autoStatusMsg}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="auto-rule-name"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Automation Rule Name
                  </label>
                  <input
                    id="auto-rule-name"
                    type="text"
                    placeholder="e.g. Pricing Guide Auto-DM"
                    value={ruleName}
                    onChange={(e) => setRuleName(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>

                <div>
                  <label
                    htmlFor="auto-trigger-type"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Webhook Trigger Event
                  </label>
                  <select
                    id="auto-trigger-type"
                    value={ruleTriggerType}
                    onChange={(e) =>
                      setRuleTriggerType(
                        e.target.value as 'comment_keyword' | 'dm_keyword'
                      )
                    }
                    className="w-full px-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                  >
                    <option value="comment_keyword">Incoming Comment Contains Keyword</option>
                    <option value="dm_keyword">Incoming Direct Message Contains Keyword</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="auto-keywords"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Trigger Keywords (comma-separated)
                  </label>
                  <input
                    id="auto-keywords"
                    type="text"
                    required
                    value={ruleKeywordsInput}
                    onChange={(e) => setRuleKeywordsInput(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>

                <div>
                  <label
                    htmlFor="auto-action-type"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Official Meta API Action
                  </label>
                  <select
                    id="auto-action-type"
                    value={ruleActionType}
                    onChange={(e) =>
                      setRuleActionType(
                        e.target.value as
                          | 'comment_to_dm_private_reply'
                          | 'public_comment_reply'
                          | 'dm_auto_reply'
                      )
                    }
                    className="w-full px-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                  >
                    <option value="comment_to_dm_private_reply">
                      Comment-to-DM Private Reply (recipient.comment_id)
                    </option>
                    <option value="public_comment_reply">
                      Public Comment Reply (POST /&#123;comment_id&#125;/replies)
                    </option>
                    <option value="dm_auto_reply">
                      Direct Message Auto-Reply (24h Window)
                    </option>
                  </select>
                </div>
              </div>

              <div>
                <label
                  htmlFor="auto-reply-template"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Automated Reply Message Template
                </label>
                <textarea
                  id="auto-reply-template"
                  rows={2}
                  required
                  value={ruleReplyTemplate}
                  onChange={(e) => setRuleReplyTemplate(e.target.value)}
                  className="w-full p-2.5 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                />
              </div>

              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700"
              >
                <Plus className="w-3.5 h-3.5" />
                Save Keyword Automation Rule
              </button>
            </form>

            {/* Active Automation Rules List */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 bg-[#F9FAFB] text-xs font-semibold text-slate-900">
                Active Keyword Automation Rules ({automationRules.length})
              </div>
              <div className="divide-y divide-slate-200">
                {automationRules.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    No automation rules configured yet. Create a keyword trigger above.
                  </div>
                ) : (
                  automationRules.map((rule) => (
                    <div
                      key={rule.id}
                      className="p-4 flex items-start justify-between gap-3 text-xs"
                    >
                      <div className="space-y-1">
                        <div className="font-semibold text-slate-900">
                          {rule.name}{' '}
                          <span className="font-mono text-[11px] text-blue-600">
                            [{rule.actionType}]
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          Keywords: {rule.keywords.join(', ')} · Triggered:{' '}
                          {rule.triggeredCount}x
                        </div>
                        <div className="text-slate-700">
                          &ldquo;{rule.replyTemplate}&rdquo;
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label={`Delete rule ${rule.name}`}
                        onClick={() => handleDeleteRule(rule.id)}
                        className="p-1.5 text-slate-400 hover:text-red-600 rounded"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Right: Real-Time Webhook Event Stream & Test Dispatcher */}
          <div className="lg:col-span-6 space-y-6">
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div className="border-b border-slate-100 pb-3">
                <h3 className="text-sm font-semibold text-slate-900">
                  Real-Time Meta Webhook Event Tester (`POST /api/webhooks/instagram`)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Send a real Meta-structured webhook event payload through the backend webhook processor to test your keyword rules end-to-end.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor="wh-test-field"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Webhook Event Type
                  </label>
                  <select
                    id="wh-test-field"
                    value={testWebhookType}
                    onChange={(e) =>
                      setTestWebhookType(e.target.value as 'comments' | 'messages')
                    }
                    className="w-full px-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                  >
                    <option value="comments">Comment Event (changes.comments)</option>
                    <option value="messages">Direct Message Event (messaging)</option>
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="wh-test-text"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Incoming Event Text Payload
                  </label>
                  <input
                    id="wh-test-text"
                    type="text"
                    value={testWebhookText}
                    onChange={(e) => setTestWebhookText(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={handleDispatchTestWebhook}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800"
              >
                <Webhook className="w-3.5 h-3.5" />
                Dispatch Webhook Event to Backend
              </button>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 bg-[#F9FAFB] flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-900">
                  Real-Time Webhook Event Stream ({webhookEvents.length})
                </span>
                <button
                  type="button"
                  onClick={fetchAutomationAndWebhooks}
                  className="text-xs text-blue-600 hover:underline"
                >
                  Refresh Stream
                </button>
              </div>
              <div className="divide-y divide-slate-200 max-h-80 overflow-y-auto">
                {webhookEvents.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    No webhook events received yet. Dispatch a test webhook event above or subscribe your Meta App to <code className="font-mono">/api/webhooks/instagram</code>.
                  </div>
                ) : (
                  webhookEvents.map((ev) => (
                    <div key={ev.id} className="p-4 space-y-1 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-900">
                          [{ev.field}] @{ev.senderUsername}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          {new Date(ev.receivedAt).toLocaleTimeString()}
                        </span>
                      </div>
                      <p className="text-slate-700">&ldquo;{ev.textPreview}&rdquo;</p>
                      <div className="text-[11px] font-mono text-emerald-700">
                        Action: {ev.automationActionTaken || 'Logged'}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
