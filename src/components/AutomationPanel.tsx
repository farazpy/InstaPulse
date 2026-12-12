import React, { useCallback, useEffect, useState } from 'react';
import { Plus, RefreshCw, Sparkles, Trash2, Webhook } from 'lucide-react';
import { AutomationRule, InstagramAccount, WebhookEventRecord } from '../types';

interface AutomationPanelProps {
  activeAccount: InstagramAccount | null;
  allAccounts: InstagramAccount[];
  onLogEvent: (params: {
    accountId: string;
    accountUsername: string;
    category: 'meta_oauth' | 'webhook' | 'task_queue';
    severity: 'info' | 'success' | 'warning' | 'error';
    message: string;
    metadata: string;
  }) => Promise<void>;
}

export const AutomationPanel: React.FC<AutomationPanelProps> = ({
  activeAccount,
  allAccounts,
  onLogEvent,
}) => {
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
    'Thanks for commenting! We just sent the details directly to your DM inbox.'
  );
  const [testWebhookText, setTestWebhookText] = useState(
    'Hey! Can you send me the price and guide link?'
  );
  const [testWebhookType, setTestWebhookType] = useState<'comments' | 'messages'>('comments');
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const fetchAutomationAndWebhooks = useCallback(async () => {
    setIsLoading(true);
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
      // ignore network jitter
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAutomationAndWebhooks();
  }, [fetchAutomationAndWebhooks]);

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    const keywords = ruleKeywordsInput
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    if (keywords.length === 0 || !ruleReplyTemplate.trim()) {
      setErrorMsg('Enter at least one trigger keyword and a reply message template.');
      return;
    }

    const targetAcc = activeAccount || allAccounts[0];
    try {
      const resp = await fetch('/api/meta/automation/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountId: targetAcc?.id || 'ALL',
          accountUsername: targetAcc?.username || 'all_official_accounts',
          name: ruleName.trim() || `Keyword Rule (${keywords.slice(0, 2).join(', ')})`,
          triggerType: ruleTriggerType,
          keywords,
          actionType: ruleActionType,
          replyTemplate: ruleReplyTemplate.trim(),
          enabled: true,
          encryptedSession: targetAcc?.encryptedSession || '',
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Failed to save automation rule');
      }
      if (data.rule) {
        setAutomationRules((prev) => [data.rule, ...prev]);
        setRuleName('');
        setStatusMsg(`Saved automation rule "${data.rule.name}".`);
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create rule');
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
    setErrorMsg('');
    setStatusMsg('');
    const igAccountId = activeAccount?.igUserId || '17841400000000000';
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

    try {
      const resp = await fetch('/api/webhooks/instagram', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-InstaPulse-Webhook-Test': '1',
        },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Webhook simulation failed');

      await fetchAutomationAndWebhooks();
      const firstEvent = (data.events || [])[0];
      setStatusMsg(
        `Processed webhook (${testWebhookType}): ${
          firstEvent?.automationActionTaken || 'Logged'
        }`
      );
      await onLogEvent({
        accountId: activeAccount?.id || 'meta_webhook',
        accountUsername: activeAccount?.username || 'webhook_engine',
        category: 'webhook',
        severity: 'info',
        message: `Webhook [${testWebhookType}] "${testWebhookText.slice(0, 60)}" -> ${
          firstEvent?.automationActionTaken || 'Recorded'
        }`,
        metadata: `ig_user_id=${igAccountId}`,
      });
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Webhook test failed');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left: Rule Builder & Active Rules */}
      <div className="lg:col-span-6 space-y-6">
        <form
          onSubmit={handleCreateRule}
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <div className="border-b border-slate-200 pb-4">
            <h2 className="text-sm font-semibold text-slate-900">
              Auto-DM, Comment-to-DM & Keyword Triggers
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              {activeAccount
                ? `Scoped to @${activeAccount.username} · Automatically executes via Official Meta Graph API webhooks.`
                : 'Automatically responds to matching incoming comment or DM webhook events.'}
            </p>
          </div>

          {statusMsg && (
            <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
              {statusMsg}
            </div>
          )}
          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label
                htmlFor="auto-rule-name"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Rule Name
              </label>
              <input
                id="auto-rule-name"
                type="text"
                placeholder="e.g. Pricing Link Auto-DM"
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label
                htmlFor="auto-trigger-type"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Trigger Event
              </label>
              <select
                id="auto-trigger-type"
                value={ruleTriggerType}
                onChange={(e) =>
                  setRuleTriggerType(e.target.value as 'comment_keyword' | 'dm_keyword')
                }
                className="w-full px-3 py-2 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value="comment_keyword">Comment Contains Keyword</option>
                <option value="dm_keyword">Direct Message Contains Keyword</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="auto-keywords"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Keywords (comma-separated)
              </label>
              <input
                id="auto-keywords"
                type="text"
                required
                value={ruleKeywordsInput}
                onChange={(e) => setRuleKeywordsInput(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label
                htmlFor="auto-action-type"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Automated Action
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
                className="w-full px-3 py-2 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value="comment_to_dm_private_reply">
                  Comment-to-DM Private Reply
                </option>
                <option value="public_comment_reply">Public Comment Reply</option>
                <option value="dm_auto_reply">DM Auto-Reply (24h Window)</option>
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="auto-reply-template"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Automated Reply Message
            </label>
            <textarea
              id="auto-reply-template"
              rows={3}
              required
              value={ruleReplyTemplate}
              onChange={(e) => setRuleReplyTemplate(e.target.value)}
              className="w-full p-3 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>

          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Create Keyword Rule
          </button>
        </form>

        {/* Active Keyword Rules */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-900">
              Active Automation Rules
            </h3>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {automationRules.length} configured
            </span>
          </div>
          <div className="divide-y divide-slate-200">
            {automationRules.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No keyword rules created yet. Add a trigger rule above to automate replies.
              </div>
            ) : (
              automationRules.map((rule) => (
                <div
                  key={rule.id}
                  className="p-4 flex items-start justify-between gap-3 text-xs"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                      <span className="truncate">{rule.name}</span>
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                      <span>{rule.actionType}</span>
                      <span aria-hidden="true"> · </span>
                      <span>Keywords: {rule.keywords.join(', ')}</span>
                      <span aria-hidden="true"> · </span>
                      <span>{rule.triggeredCount} runs</span>
                    </div>
                    <p className="text-slate-700">&ldquo;{rule.replyTemplate}&rdquo;</p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Delete rule ${rule.name}`}
                    onClick={() => handleDeleteRule(rule.id)}
                    className="p-1.5 text-slate-400 hover:text-red-600 rounded-md shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Right: Webhook Simulator & Live Event Log */}
      <div className="lg:col-span-6 space-y-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="border-b border-slate-200 pb-4">
            <h2 className="text-sm font-semibold text-slate-900">
              Webhook Simulator & Verification
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Dispatch a structured Meta webhook event directly into{' '}
              <code className="font-mono">POST /api/webhooks/instagram</code> to verify keyword matching.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label
                htmlFor="wh-test-field"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Event Field
              </label>
              <select
                id="wh-test-field"
                value={testWebhookType}
                onChange={(e) =>
                  setTestWebhookType(e.target.value as 'comments' | 'messages')
                }
                className="w-full px-3 py-2 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
              >
                <option value="comments">Comment Event</option>
                <option value="messages">Direct Message Event</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="wh-test-text"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Incoming Event Text
              </label>
              <input
                id="wh-test-text"
                type="text"
                value={testWebhookText}
                onChange={(e) => setTestWebhookText(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={handleDispatchTestWebhook}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Webhook className="w-3.5 h-3.5" />
            Test Webhook Pipeline
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-900">
              Incoming Webhook Stream
            </h3>
            <button
              type="button"
              onClick={fetchAutomationAndWebhooks}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
            >
              <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          <div className="divide-y divide-slate-200 max-h-[380px] overflow-y-auto">
            {webhookEvents.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No webhook deliveries recorded yet. Test a comment or DM payload above, or connect Meta Webhooks to{' '}
                <code className="font-mono">/api/webhooks/instagram</code>.
              </div>
            ) : (
              webhookEvents.map((ev) => (
                <div key={ev.id} className="p-4 space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      {ev.field} · @{ev.senderUsername}
                    </span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-500">
                      {new Date(ev.receivedAt).toLocaleTimeString()}
                    </span>
                  </div>
                  <p className="text-slate-700">&ldquo;{ev.textPreview}&rdquo;</p>
                  <div className="text-[11px] font-mono text-emerald-700">
                    {ev.automationActionTaken || 'Recorded'}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
