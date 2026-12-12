import React, { useState } from 'react';
import {
  ExternalLink,
  Image as ImageIcon,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
} from 'lucide-react';
import { InstagramAccount, OfficialMediaItem } from '../types';
import { resolveAccountCapabilities } from '../utils/accountEngine';
import { BulkSchedulerPanel } from './BulkSchedulerPanel';

interface PublishingPanelProps {
  activeAccount: InstagramAccount | null;
  ownerUid: string | null;
  onLogEvent: (params: {
    accountId: string;
    accountUsername: string;
    category: 'meta_oauth' | 'webhook' | 'task_queue';
    severity: 'info' | 'success' | 'warning' | 'error';
    message: string;
    metadata: string;
  }) => Promise<void>;
  onConnectOAuth: () => void;
  onOpenCommentsForMedia: (mediaId: string) => void;
}

export const PublishingPanel: React.FC<PublishingPanelProps> = ({
  activeAccount,
  ownerUid,
  onLogEvent,
  onConnectOAuth,
  onOpenCommentsForMedia,
}) => {
  const [studioMode, setStudioMode] = useState<'single' | 'bulk'>('bulk');
  const [mediaType, setMediaType] = useState<'IMAGE' | 'REELS' | 'VIDEO' | 'CAROUSEL'>('IMAGE');
  const [mediaUrlInput, setMediaUrlInput] = useState('');
  const [carouselUrlsText, setCarouselUrlsText] = useState('');
  const [captionInput, setCaptionInput] = useState('');
  const [mediaList, setMediaList] = useState<OfficialMediaItem[]>([]);
  const [actionMsg, setActionMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  const activeCaps = activeAccount ? resolveAccountCapabilities(activeAccount) : null;

  const handleFetchMedia = async () => {
    if (!activeAccount) return;
    setIsBusy(true);
    setErrorMsg('');
    setActionMsg('');
    try {
      const resp = await fetch('/api/meta/media/list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encryptedSession: activeAccount.encryptedSession,
          limit: 24,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to fetch media feed');
      const items: OfficialMediaItem[] = data.media || [];
      setMediaList(items);
      setActionMsg(
        `Loaded ${items.length} posts & Reels via Official Meta Graph API for @${activeAccount.username}.`
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load media feed');
    } finally {
      setIsBusy(false);
    }
  };

  const handlePublishMedia = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAccount) return;
    setIsBusy(true);
    setErrorMsg('');
    setActionMsg('');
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
          ownerId: ownerUid || 'default',
          accountId: activeAccount.id,
          accountUsername: activeAccount.username,
          encryptedSession: activeAccount.encryptedSession,
          mediaType,
          mediaUrl: mediaUrlInput.trim(),
          carouselUrls,
          caption: captionInput.trim(),
          source: 'immediate',
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Media publishing failed');

      setActionMsg(data.message || `Published ${mediaType} successfully.`);
      setMediaUrlInput('');
      setCarouselUrlsText('');
      setCaptionInput('');

      await onLogEvent({
        accountId: activeAccount.id,
        accountUsername: activeAccount.username,
        category: 'meta_oauth',
        severity: 'success',
        message: data.message || `Published ${mediaType} via Official Meta API.`,
        metadata: `media_id=${data.mediaId || 'created'}`,
      });
      await handleFetchMedia();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Publishing failed');
    } finally {
      setIsBusy(false);
    }
  };

  if (!activeAccount) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-4">
        <div className="w-10 h-10 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center mx-auto">
          <ImageIcon className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-slate-900">
            No Official Instagram Account Selected
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Connect an account via Official Instagram Login or Facebook Login OAuth to publish feed posts, Reels, and carousels or browse your media library.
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
      {/* Publishing Workspace Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setStudioMode('bulk')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              studioMode === 'bulk'
                ? 'bg-white text-slate-900'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Bulk AI Auto-Scheduler
          </button>
          <button
            type="button"
            onClick={() => setStudioMode('single')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              studioMode === 'single'
                ? 'bg-white text-slate-900'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Single Post & Media Library
          </button>
        </div>
      </div>

      {studioMode === 'bulk' ? (
        <BulkSchedulerPanel
          activeAccount={activeAccount}
          ownerUid={ownerUid}
          onLogEvent={onLogEvent}
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Publish Media Container Composer */}
          <form
            onSubmit={handlePublishMedia}
            className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4 h-fit"
          >
        <div className="border-b border-slate-200 pb-4">
          <h2 className="text-sm font-semibold text-slate-900">
            Publish Post or Reel
          </h2>
          <div className="text-xs text-slate-500 mt-1">
            <span>@{activeAccount.username}</span>
            <span aria-hidden="true"> · </span>
            <span>{activeCaps?.providerLabel}</span>
            <span aria-hidden="true"> · </span>
            <span className="font-mono">POST /media_publish</span>
          </div>
        </div>

        {!activeCaps?.canPublishContent && (
          <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
            This token does not include publishing scope (
            <code className="font-mono">instagram_business_content_publish</code> or{' '}
            <code className="font-mono">instagram_content_publish</code>). Reconnect OAuth with publishing permission enabled.
          </div>
        )}

        {actionMsg && (
          <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
            {actionMsg}
          </div>
        )}

        {errorMsg && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {errorMsg}
          </div>
        )}

        <div>
          <label
            htmlFor="pub-media-type"
            className="block text-xs font-medium text-slate-700 mb-1.5"
          >
            Content Format
          </label>
          <div className="grid grid-cols-4 gap-1 p-1 bg-slate-100 rounded-lg">
            {(['IMAGE', 'REELS', 'VIDEO', 'CAROUSEL'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => setMediaType(fmt)}
                className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  mediaType === fmt
                    ? 'bg-white text-slate-900'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {fmt}
              </button>
            ))}
          </div>
        </div>

        {mediaType === 'CAROUSEL' ? (
          <div>
            <label
              htmlFor="pub-carousel-urls"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Carousel Public HTTPS URLs (2 to 10 items, one per line)
            </label>
            <textarea
              id="pub-carousel-urls"
              rows={4}
              required
              placeholder={'https://example.com/slide1.jpg\nhttps://example.com/slide2.jpg'}
              value={carouselUrlsText}
              onChange={(e) => setCarouselUrlsText(e.target.value)}
              className="w-full p-3 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>
        ) : (
          <div>
            <label
              htmlFor="pub-media-url"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Public HTTPS {mediaType === 'IMAGE' ? 'Image (JPEG)' : 'Video (MP4/MOV)'} URL
            </label>
            <input
              id="pub-media-url"
              type="url"
              required
              placeholder="https://example.com/media-asset.jpg"
              value={mediaUrlInput}
              onChange={(e) => setMediaUrlInput(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>
        )}

        <div>
          <label
            htmlFor="pub-caption"
            className="block text-xs font-medium text-slate-700 mb-1.5"
          >
            Caption & Hashtags
          </label>
          <textarea
            id="pub-caption"
            rows={4}
            placeholder="Write caption (up to 2,200 characters)..."
            value={captionInput}
            onChange={(e) => setCaptionInput(e.target.value)}
            className="w-full p-3 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
          />
          <div className="mt-1 text-[11px] text-slate-400 text-right font-mono tabular-nums">
            {captionInput.length} / 2,200
          </div>
        </div>

        <button
          type="submit"
          disabled={isBusy || !activeCaps?.canPublishContent}
          className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap"
        >
          <Send className="w-3.5 h-3.5" />
          {isBusy ? 'Publishing Container...' : `Publish ${mediaType}`}
        </button>
      </form>

      {/* Right: Content Library Feed */}
      <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Published Media Library
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Retrieve live posts, Reels, and engagement totals from Meta Graph API.
            </p>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={handleFetchMedia}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
            Load Posts & Reels
          </button>
        </div>

        {mediaList.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <p className="text-xs text-slate-500">
              No media items loaded yet for @{activeAccount.username}.
            </p>
            <button
              type="button"
              disabled={isBusy}
              onClick={handleFetchMedia}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Fetch Live Media Feed
            </button>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 max-h-[560px] overflow-y-auto">
            {mediaList.map((item) => {
              const thumb = item.thumbnail_url || item.thumbnailUrl || item.media_url || item.mediaUrl;
              const likes = item.like_count ?? item.likeCount ?? 0;
              const comments = item.comments_count ?? item.commentsCount ?? 0;
              const mediaKind = item.media_product_type || item.mediaProductType || item.media_type || item.mediaType || 'MEDIA';
              return (
                <div
                  key={item.id}
                  className="p-4 flex items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    {thumb ? (
                      <img
                        src={thumb}
                        alt={item.caption || 'Instagram media'}
                        referrerPolicy="no-referrer"
                        className="w-14 h-14 rounded-lg object-cover border border-slate-200 shrink-0 bg-slate-100"
                      />
                    ) : (
                      <div className="w-14 h-14 rounded-lg border border-slate-200 bg-slate-100 flex items-center justify-center text-slate-400 shrink-0">
                        <ImageIcon className="w-5 h-5" />
                      </div>
                    )}
                    <div className="min-w-0 space-y-1">
                      <div className="text-xs text-slate-500 font-mono">
                        <span className="font-semibold text-slate-900">{mediaKind}</span>
                        <span aria-hidden="true"> · </span>
                        <span>ID {item.id}</span>
                        {item.timestamp && (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span>{item.timestamp.slice(0, 10)}</span>
                          </>
                        )}
                      </div>
                      <p className="text-xs text-slate-700 truncate max-w-md">
                        {item.caption || 'No caption'}
                      </p>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        <span>{likes.toLocaleString()} likes</span>
                        <span aria-hidden="true"> · </span>
                        <span>{comments.toLocaleString()} comments</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {item.permalink && (
                      <a
                        href={item.permalink}
                        target="_blank"
                        rel="noreferrer"
                        title="Open on Instagram"
                        className="p-2 text-slate-500 hover:text-slate-900 bg-[#F8FAFC] border border-slate-200 rounded-lg"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenCommentsForMedia(item.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors whitespace-nowrap"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      Comments
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
      )}
    </div>
  );
};
