import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  Eye,
  EyeOff,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  InstagramAccount,
  OfficialCommentItem,
  OfficialConversationItem,
} from '../types';

interface InboxInsightsPanelProps {
  activeAccount: InstagramAccount | null;
  initialMediaId?: string;
  onLogEvent: (params: {
    accountId: string;
    accountUsername: string;
    category: 'meta_oauth' | 'webhook' | 'task_queue';
    severity: 'info' | 'success' | 'warning' | 'error';
    message: string;
    metadata: string;
  }) => Promise<void>;
  onConnectOAuth: () => void;
}

export const InboxInsightsPanel: React.FC<InboxInsightsPanelProps> = ({
  activeAccount,
  initialMediaId = '',
  onLogEvent,
  onConnectOAuth,
}) => {
  const [targetMediaId, setTargetMediaId] = useState(initialMediaId);
  const [commentsList, setCommentsList] = useState<OfficialCommentItem[]>([]);
  const [selectedCommentId, setSelectedCommentId] = useState('');
  const [commentReplyText, setCommentReplyText] = useState('');

  const [conversationsList, setConversationsList] = useState<OfficialConversationItem[]>([]);
  const [dmRecipientId, setDmRecipientId] = useState('');
  const [dmMessageText, setDmMessageText] = useState('');

  const [insightsData, setInsightsData] = useState<Array<Record<string, unknown>>>([]);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  const handleLoadComments = async (mediaIdOverride?: string) => {
    const mId = (mediaIdOverride ?? targetMediaId).trim();
    if (!activeAccount || !mId) return;
    setIsBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const resp = await fetch('/api/meta/comments/list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeAccount.encryptedSession,
          mediaId: mId,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to load comments');
      setCommentsList(data.comments || []);
      setStatusMsg(`Loaded ${(data.comments || []).length} comments for media ${mId}.`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load comments');
    } finally {
      setIsBusy(false);
    }
  };

  useEffect(() => {
    if (initialMediaId && activeAccount) {
      setTargetMediaId(initialMediaId);
      void handleLoadComments(initialMediaId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialMediaId, activeAccount?.id]);

  const handlePublicReply = async () => {
    if (!activeAccount || !selectedCommentId.trim() || !commentReplyText.trim()) return;
    setIsBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const resp = await fetch('/api/meta/comments/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeAccount.encryptedSession,
          commentId: selectedCommentId.trim(),
          message: commentReplyText.trim(),
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Comment reply failed');
      setStatusMsg(data.message || 'Posted public comment reply.');
      setCommentReplyText('');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Reply failed');
    } finally {
      setIsBusy(false);
    }
  };

  const handlePrivateReply = async () => {
    if (!activeAccount || !selectedCommentId.trim() || !commentReplyText.trim()) return;
    setIsBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const resp = await fetch('/api/meta/comments/private-reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeAccount.encryptedSession,
          commentId: selectedCommentId.trim(),
          message: commentReplyText.trim(),
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Comment-to-DM private reply failed');
      setStatusMsg(data.message || 'Sent Comment-to-DM private reply.');
      setCommentReplyText('');
      await onLogEvent({
        accountId: activeAccount.id,
        accountUsername: activeAccount.username,
        category: 'meta_oauth',
        severity: 'success',
        message: data.message || 'Sent Comment-to-DM private reply.',
        metadata: `comment_id=${selectedCommentId.trim()}`,
      });
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Private reply failed');
    } finally {
      setIsBusy(false);
    }
  };

  const handleHideComment = async (commentId: string, hide: boolean) => {
    if (!activeAccount) return;
    setIsBusy(true);
    setErrorMsg('');
    try {
      const resp = await fetch('/api/meta/comments/hide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeAccount.encryptedSession,
          commentId,
          hide,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Comment visibility update failed');
      setStatusMsg(data.message);
      setCommentsList((prev) =>
        prev.map((c) => (c.id === commentId ? { ...c, hidden: hide } : c))
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setIsBusy(false);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (!activeAccount) return;
    setIsBusy(true);
    setErrorMsg('');
    try {
      const resp = await fetch('/api/meta/comments/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeAccount.encryptedSession,
          commentId,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Delete comment failed');
      setStatusMsg(data.message);
      setCommentsList((prev) => prev.filter((c) => c.id !== commentId));
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setIsBusy(false);
    }
  };

  const handleLoadConversations = async () => {
    if (!activeAccount) return;
    setIsBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const resp = await fetch('/api/meta/messages/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeAccount.encryptedSession,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to load DM inbox');
      setConversationsList(data.conversations || []);
      setStatusMsg(
        `Loaded ${(data.conversations || []).length} DM threads for @${activeAccount.username}.`
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load inbox');
    } finally {
      setIsBusy(false);
    }
  };

  const handleSendDm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAccount || !dmRecipientId.trim() || !dmMessageText.trim()) return;
    setIsBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const resp = await fetch('/api/meta/messages/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeAccount.encryptedSession,
          recipientId: dmRecipientId.trim(),
          message: dmMessageText.trim(),
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to send direct message');
      setStatusMsg(data.message || 'Direct message sent.');
      setDmMessageText('');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'DM send failed');
    } finally {
      setIsBusy(false);
    }
  };

  const handleFetchInsights = async () => {
    if (!activeAccount) return;
    setIsBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const resp = await fetch('/api/meta/insights', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeAccount.encryptedSession,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to fetch insights');
      setInsightsData(data.insights || []);
      setStatusMsg(
        `Loaded ${(data.insights || []).length} account insights metrics for @${activeAccount.username}.`
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to fetch insights');
    } finally {
      setIsBusy(false);
    }
  };

  if (!activeAccount) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-4">
        <div className="w-10 h-10 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center mx-auto">
          <MessageSquare className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-slate-900">
            Connect an Account to Access Inbox & Insights
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Moderate comments, dispatch Comment-to-DM private replies, manage 24-hour DM threads, and inspect official reach insights once an account is connected.
          </p>
        </div>
        <button
          type="button"
          onClick={onConnectOAuth}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors whitespace-nowrap"
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          Connect Account
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {(statusMsg || errorMsg) && (
        <div
          className={`p-3.5 rounded-xl border text-xs ${
            errorMsg
              ? 'bg-red-50 border-red-200 text-red-700'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          {errorMsg || statusMsg}
        </div>
      )}

      {/* Account Insights Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Account Insights · @{activeAccount.username}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Reach, views, engaged accounts, and interaction metrics from Meta Graph API.
            </p>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={handleFetchInsights}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
          >
            <BarChart3 className="w-3.5 h-3.5 text-blue-600" />
            Fetch Account Insights
          </button>
        </div>

        {insightsData.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-200">
            {insightsData.map((metric, idx) => {
              const totalVal =
                (metric.total_value as { value?: number } | undefined)?.value ??
                ((metric.values as Array<{ value?: number }> | undefined)?.[0]?.value ?? 0);
              return (
                <div key={idx} className="py-2">
                  <div className="text-[11px] font-medium text-slate-500">
                    {String(metric.title || metric.name || 'Metric')}
                  </div>
                  <div className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                    {Number(totalVal).toLocaleString()}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Split Workspace: Comment Moderation + Live DM Inbox */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Comment Moderation */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="border-b border-slate-200 pb-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Comment Moderation & Private Reply
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Load comments by Media ID, post public replies, hide/delete, or send a single Comment-to-DM private reply.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              aria-label="Instagram Media ID"
              placeholder="Enter Media ID (e.g. from Posts & Reels)..."
              value={targetMediaId}
              onChange={(e) => setTargetMediaId(e.target.value)}
              className="flex-1 px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
            />
            <button
              type="button"
              disabled={isBusy || !targetMediaId.trim()}
              onClick={() => handleLoadComments()}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0"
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
                      <span className="font-mono text-[11px] font-normal text-slate-400">
                        · {c.id}
                      </span>
                    </div>
                    <p className="text-slate-700 mt-0.5">{c.text}</p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setSelectedCommentId(c.id)}
                      className="px-2 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 rounded hover:bg-blue-100 whitespace-nowrap"
                    >
                      Reply
                    </button>
                    <button
                      type="button"
                      title={c.hidden ? 'Unhide comment' : 'Hide comment'}
                      onClick={() => handleHideComment(c.id, !c.hidden)}
                      className="p-1.5 text-slate-500 hover:text-slate-900"
                    >
                      {c.hidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      title="Delete comment"
                      onClick={() => handleDeleteComment(c.id)}
                      className="p-1.5 text-slate-500 hover:text-red-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="pt-3 border-t border-slate-200 space-y-3">
            <div>
              <label
                htmlFor="inbox-comment-id"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Target Comment ID
              </label>
              <input
                id="inbox-comment-id"
                type="text"
                placeholder="Comment ID..."
                value={selectedCommentId}
                onChange={(e) => setSelectedCommentId(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="inbox-comment-reply"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Reply Message
              </label>
              <textarea
                id="inbox-comment-reply"
                rows={2}
                placeholder="Write reply or Comment-to-DM message..."
                value={commentReplyText}
                onChange={(e) => setCommentReplyText(e.target.value)}
                className="w-full p-2.5 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={handlePublicReply}
                className="px-3.5 py-2 text-xs font-medium text-slate-800 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 whitespace-nowrap"
              >
                Post Public Reply
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={handlePrivateReply}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 whitespace-nowrap"
              >
                Send Comment-to-DM
              </button>
            </div>
          </div>
        </div>

        {/* Live DM Inbox */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-200 pb-4 gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Direct Messaging Inbox
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Sync Instagram Direct conversations and send replies within Meta&apos;s 24-hour messaging window.
              </p>
            </div>
            <button
              type="button"
              disabled={isBusy}
              onClick={handleLoadConversations}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
              Load Inbox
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
                        {latestMsg?.message || latestMsg?.text || 'Conversation thread'}
                      </p>
                    </div>
                    {firstParticipant?.id && (
                      <button
                        type="button"
                        onClick={() => setDmRecipientId(firstParticipant.id)}
                        className="px-2.5 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 rounded hover:bg-blue-100 whitespace-nowrap shrink-0"
                      >
                        Select User
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <form onSubmit={handleSendDm} className="space-y-3 pt-1">
            <div>
              <label
                htmlFor="inbox-dm-igsid"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Recipient Instagram-Scoped ID (IGSID)
              </label>
              <input
                id="inbox-dm-igsid"
                type="text"
                required
                placeholder="Recipient IGSID..."
                value={dmRecipientId}
                onChange={(e) => setDmRecipientId(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="inbox-dm-text"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Direct Message Text (24-hour window)
              </label>
              <textarea
                id="inbox-dm-text"
                rows={3}
                required
                placeholder="Write direct message..."
                value={dmMessageText}
                onChange={(e) => setDmMessageText(e.target.value)}
                className="w-full p-2.5 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              Send Direct Message
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
