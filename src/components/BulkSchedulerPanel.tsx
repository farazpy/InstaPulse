import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CalendarClock,
  Check,
  Image as ImageIcon,
  Link2,
  Pause,
  Play,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
  deleteDoc,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  BulkUploadDraftItem,
  InstagramAccount,
  ScheduledFeedPost,
} from '../types';
import { resolveAccountCapabilities } from '../utils/accountEngine';
import {
  assignBulkScheduleSlots,
  buildDefaultDailyTimeSlots,
  COMMON_TIMEZONES,
  detectBrowserTimezone,
  getTodayYmdInTimezone,
} from '../utils/scheduleEngine';

interface BulkSchedulerPanelProps {
  activeAccount: InstagramAccount;
  ownerUid: string | null;
  onLogEvent: (params: {
    accountId: string;
    accountUsername: string;
    category: 'meta_oauth' | 'webhook' | 'task_queue';
    severity: 'info' | 'success' | 'warning' | 'error';
    message: string;
    metadata: string;
  }) => Promise<void>;
}

const TONE_PRESETS = [
  'Authentic Editorial',
  'Warm Storytelling',
  'Crisp Educational',
  'Minimalist Luxury',
  'Playful & Engaging',
  'Direct Promotional',
];

export const BulkSchedulerPanel: React.FC<BulkSchedulerPanelProps> = ({
  activeAccount,
  ownerUid,
  onLogEvent,
}) => {
  const [subView, setSubView] = useState<'composer' | 'queue'>('composer');
  const [draftItems, setDraftItems] = useState<BulkUploadDraftItem[]>([]);
  const [scheduledPosts, setScheduledPosts] = useState<ScheduledFeedPost[]>([]);

  // Intake UI state
  const [isDragOver, setIsDragOver] = useState(false);
  const [showUrlModal, setShowUrlModal] = useState(false);
  const [bulkUrlsText, setBulkUrlsText] = useState('');
  const [uploadProgress, setUploadProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);

  // AI Caption Studio state
  const [brandTone, setBrandTone] = useState('Authentic Editorial');
  const [topicContext, setTopicContext] = useState('');
  const [hashtagCount, setHashtagCount] = useState(6);
  const [includeEmojis, setIncludeEmojis] = useState(true);
  const [includeCta, setIncludeCta] = useState(true);
  const [isBatchGenerating, setIsBatchGenerating] = useState(false);
  const [captionBatchProgress, setCaptionBatchProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const cancelBatchAiRef = useRef(false);

  // Daily Schedule state
  const detectedTz = useMemo(() => detectBrowserTimezone(), []);
  const [timezone, setTimezone] = useState(detectedTz);
  const [postsPerDay, setPostsPerDay] = useState(2);
  const [dailyTimeSlots, setDailyTimeSlots] = useState<string[]>(() =>
    buildDefaultDailyTimeSlots(2)
  );
  const [startDateYmd, setStartDateYmd] = useState(() =>
    getTodayYmdInTimezone(detectedTz)
  );
  const [skipPastTodaySlots, setSkipPastTodaySlots] = useState(true);

  // Queue & feedback state
  const [isScheduling, setIsScheduling] = useState(false);
  const [isLoadingQueue, setIsLoadingQueue] = useState(false);
  const [busyPostId, setBusyPostId] = useState<string | null>(null);
  const [editingQueuePostId, setEditingQueuePostId] = useState<string | null>(null);
  const [editQueueCaption, setEditQueueCaption] = useState('');
  const [editQueueHashtags, setEditQueueHashtags] = useState('');
  const [actionMsg, setActionMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeCaps = resolveAccountCapabilities(activeAccount);

  const timezoneOptions = useMemo(() => {
    return Array.from(new Set([timezone, detectedTz, ...COMMON_TIMEZONES]));
  }, [timezone, detectedTz]);

  const computedSlots = useMemo(() => {
    return assignBulkScheduleSlots({
      itemsCount: draftItems.length,
      startDateYmd,
      dailyTimeSlots,
      timezone,
      skipPastSlots: skipPastTodaySlots,
    });
  }, [
    draftItems.length,
    startDateYmd,
    dailyTimeSlots,
    timezone,
    skipPastTodaySlots,
  ]);

  const fetchScheduledQueue = useCallback(
    async (silent = false) => {
      if (!silent) setIsLoadingQueue(true);
      try {
        const resp = await fetch(
          `/api/meta/schedule/list?account_id=${encodeURIComponent(activeAccount.id)}`
        );
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || 'Failed to load scheduled queue');
        setScheduledPosts(data.posts || []);
      } catch (err: unknown) {
        if (!silent) {
          setErrorMsg(
            err instanceof Error ? err.message : 'Failed to load scheduled queue'
          );
        }
      } finally {
        if (!silent) setIsLoadingQueue(false);
      }
    },
    [activeAccount.id]
  );

  useEffect(() => {
    void fetchScheduledQueue(true);
  }, [fetchScheduledQueue]);

  useEffect(() => {
    if (subView !== 'queue') return;
    const timer = setInterval(() => {
      void fetchScheduledQueue(true);
    }, 15000);
    return () => clearInterval(timer);
  }, [subView, fetchScheduledQueue]);

  const handlePostsPerDayChange = (nextCount: number) => {
    const clamped = Math.max(1, Math.min(10, nextCount));
    setPostsPerDay(clamped);
    setDailyTimeSlots((prev) => buildDefaultDailyTimeSlots(clamped, prev));
  };

  const handleSlotTimeChange = (index: number, value: string) => {
    setDailyTimeSlots((prev) => {
      const copy = [...prev];
      copy[index] = value;
      return copy;
    });
  };

  // Upload multiple image files sequentially/2-concurrent to TeleCloud via server proxy
  const handleFilesSelected = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
    if (files.length === 0) {
      setErrorMsg('Select image files (JPG, PNG, or WebP) to upload.');
      return;
    }

    setErrorMsg('');
    setActionMsg('');
    setUploadProgress({ done: 0, total: files.length });

    const uploadedDrafts: BulkUploadDraftItem[] = [];
    const errors: string[] = [];
    let completedCount = 0;

    // Upload 2 files at a time for speed without saturating upstream
    for (let i = 0; i < files.length; i += 2) {
      const chunk = files.slice(i, i + 2);
      const results = await Promise.all(
        chunk.map(async (file) => {
          try {
            const fd = new FormData();
            fd.append('file', file);
            fd.append('caption', `InstaPulse upload for @${activeAccount.username}`);
            const resp = await fetch('/api/storage/upload', {
              method: 'POST',
              body: fd,
            });
            const data = await resp.json();
            if (!resp.ok || !data.directLink) {
              throw new Error(data.error || `Upload failed for ${file.name}`);
            }
            const item: BulkUploadDraftItem = {
              id: `draft_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              fileName: String(data.fileName || file.name),
              mediaUrl: String(data.directLink),
              storageMessageId: String(data.messageId || ''),
              fileSize: Number(data.fileSize || file.size),
              caption: '',
              hashtags: '',
              brandTone,
              captionStatus: 'idle',
            };
            return { ok: true as const, item };
          } catch (err: unknown) {
            return {
              ok: false as const,
              err: `${file.name}: ${
                err instanceof Error ? err.message : 'Upload failed'
              }`,
            };
          } finally {
            completedCount += 1;
            setUploadProgress({ done: completedCount, total: files.length });
          }
        })
      );

      for (const r of results) {
        if (r.ok) uploadedDrafts.push(r.item);
        else errors.push(r.err);
      }
    }

    if (uploadedDrafts.length > 0) {
      setDraftItems((prev) => [...prev, ...uploadedDrafts]);
      setActionMsg(
        `Uploaded ${uploadedDrafts.length} image${
          uploadedDrafts.length === 1 ? '' : 's'
        } to TeleCloud storage.`
      );
    }
    if (errors.length > 0) {
      setErrorMsg(errors.slice(0, 3).join(' · '));
    }
    setUploadProgress(null);
  };

  const handleAddBulkUrls = (e: React.FormEvent) => {
    e.preventDefault();
    const lines = bulkUrlsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.startsWith('https://') || s.startsWith('http://'));
    if (lines.length === 0) {
      setErrorMsg('Enter one or more valid HTTPS image URLs (one per line).');
      return;
    }

    const newItems: BulkUploadDraftItem[] = lines.map((url, idx) => {
      const cleanName = url.split('/').pop()?.split('?')[0] || `image_${idx + 1}.jpg`;
      return {
        id: `draft_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        fileName: cleanName.slice(0, 80),
        mediaUrl: url,
        storageMessageId: '',
        fileSize: 0,
        caption: '',
        hashtags: '',
        brandTone,
        captionStatus: 'idle',
      };
    });

    setDraftItems((prev) => [...prev, ...newItems]);
    setBulkUrlsText('');
    setShowUrlModal(false);
    setErrorMsg('');
    setActionMsg(`Added ${newItems.length} HTTPS image URL${newItems.length === 1 ? '' : 's'} to batch.`);
  };

  const generateCaptionForDraft = async (item: BulkUploadDraftItem): Promise<void> => {
    setDraftItems((prev) =>
      prev.map((d) =>
        d.id === item.id ? { ...d, captionStatus: 'generating', captionError: '' } : d
      )
    );

    try {
      const resp = await fetch('/api/ai/caption-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageUrl: item.mediaUrl,
          brandTone,
          topicContext,
          hashtagCount,
          includeEmojis,
          includeCta,
          filenameHint: item.fileName,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.caption) {
        throw new Error(data.error || 'AI caption generation failed');
      }

      setDraftItems((prev) =>
        prev.map((d) =>
          d.id === item.id
            ? {
                ...d,
                caption: String(data.caption).trim(),
                hashtags: String(data.hashtagsText || '').trim(),
                brandTone,
                captionStatus: 'ready',
                captionError: '',
              }
            : d
        )
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Caption failed';
      setDraftItems((prev) =>
        prev.map((d) =>
          d.id === item.id
            ? { ...d, captionStatus: 'error', captionError: msg }
            : d
        )
      );
    }
  };

  const handleGenerateAllCaptions = async (onlyMissing: boolean) => {
    const targets = onlyMissing
      ? draftItems.filter((d) => !d.caption.trim())
      : draftItems;

    if (targets.length === 0) {
      setActionMsg('All queued posts already have captions.');
      return;
    }

    setErrorMsg('');
    setActionMsg('');
    cancelBatchAiRef.current = false;
    setIsBatchGenerating(true);
    setCaptionBatchProgress({ done: 0, total: targets.length });

    let done = 0;
    for (const item of targets) {
      if (cancelBatchAiRef.current) break;
      await generateCaptionForDraft(item);
      done += 1;
      setCaptionBatchProgress({ done, total: targets.length });
    }

    setIsBatchGenerating(false);
    setCaptionBatchProgress(null);
    if (cancelBatchAiRef.current) {
      setActionMsg(`Stopped AI caption generation after ${done} of ${targets.length} posts.`);
    } else {
      setActionMsg(`Generated AI captions for ${targets.length} post${targets.length === 1 ? '' : 's'}.`);
    }
  };

  const handleMoveDraft = (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= draftItems.length) return;
    setDraftItems((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(targetIndex, 0, moved);
      return copy;
    });
  };

  const handleScheduleBatch = async () => {
    if (draftItems.length === 0) return;
    if (computedSlots.length < draftItems.length) {
      setErrorMsg('Unable to assign time slots for all queued posts. Check start date and time slots.');
      return;
    }

    setIsScheduling(true);
    setErrorMsg('');
    setActionMsg('');

    try {
      const payloadItems = draftItems.map((item, idx) => {
        const slot = computedSlots[idx];
        return {
          id: `sched_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
          mediaUrl: item.mediaUrl,
          storageMessageId: item.storageMessageId,
          caption: item.caption.trim().slice(0, 2200),
          hashtags: item.hashtags.trim().slice(0, 1000),
          brandTone: (item.brandTone || brandTone).slice(0, 256),
          scheduledForUtc: slot.utcIso,
          localSlotLabel: slot.localSlotLabel,
          timezone,
          slotIndex: slot.slotIndex,
          postsPerDay,
        };
      });

      const resp = await fetch('/api/meta/schedule/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerId: ownerUid || 'local_preview',
          accountId: activeAccount.id,
          accountUsername: activeAccount.username,
          encryptedSession: activeAccount.encryptedSession,
          items: payloadItems,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to schedule batch');

      const created: ScheduledFeedPost[] = data.scheduled || [];

      // Mirror scheduled posts cleanly into Firestore when authenticated
      if (ownerUid) {
        for (const p of created) {
          try {
            await setDoc(doc(db, 'scheduledPosts', p.id), {
              ownerId: ownerUid,
              accountId: p.accountId,
              accountUsername: p.accountUsername,
              mediaUrl: p.mediaUrl,
              storageMessageId: p.storageMessageId || '',
              caption: p.caption,
              hashtags: p.hashtags || '',
              brandTone: p.brandTone || '',
              scheduledForUtc: p.scheduledForUtc,
              localSlotLabel: p.localSlotLabel,
              timezone: p.timezone,
              slotIndex: p.slotIndex,
              postsPerDay: p.postsPerDay,
              status: p.status,
              publishedMediaId: '',
              errorMessage: '',
              retryCount: 0,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } catch (err) {
            handleFirestoreError(err, OperationType.CREATE, `scheduledPosts/${p.id}`);
          }
        }
      }

      await onLogEvent({
        accountId: activeAccount.id,
        accountUsername: activeAccount.username,
        category: 'task_queue',
        severity: 'success',
        message: `Scheduled ${created.length} bulk feed posts (${postsPerDay}/day in ${timezone}).`,
        metadata: `First slot: ${created[0]?.localSlotLabel || 'queued'}`,
      });

      setDraftItems([]);
      await fetchScheduledQueue(true);
      setActionMsg(
        `Activated auto-posting for ${created.length} feed posts (${postsPerDay} posts/day · ${timezone}).`
      );
      setSubView('queue');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Batch scheduling failed');
    } finally {
      setIsScheduling(false);
    }
  };

  const handleQueueTogglePause = async (post: ScheduledFeedPost) => {
    const nextStatus = post.status === 'paused' ? 'scheduled' : 'paused';
    setBusyPostId(post.id);
    setErrorMsg('');
    try {
      const resp = await fetch(`/api/meta/schedule/${post.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to update scheduled post');
      if (ownerUid) {
        try {
          await updateDoc(doc(db, 'scheduledPosts', post.id), {
            status: nextStatus,
            errorMessage: '',
            updatedAt: serverTimestamp(),
          });
        } catch {
          // ignore if doc wasn't synced earlier
        }
      }
      await fetchScheduledQueue(true);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setBusyPostId(null);
    }
  };

  const handlePublishNow = async (post: ScheduledFeedPost) => {
    setBusyPostId(post.id);
    setErrorMsg('');
    setActionMsg('');
    try {
      const resp = await fetch(`/api/meta/schedule/${post.id}/publish-now`, {
        method: 'POST',
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Publish now failed');
      const updated: ScheduledFeedPost = data.post;

      if (ownerUid && updated) {
        try {
          await updateDoc(doc(db, 'scheduledPosts', post.id), {
            status: updated.status,
            publishedMediaId: updated.publishedMediaId || '',
            errorMessage: updated.errorMessage || '',
            retryCount: updated.retryCount || 0,
            updatedAt: serverTimestamp(),
          });
        } catch {
          // ignore
        }
      }

      await fetchScheduledQueue(true);
      if (updated?.status === 'published') {
        setActionMsg(`Published scheduled post to @${activeAccount.username} (media_id=${updated.publishedMediaId}).`);
      } else if (updated?.errorMessage) {
        setErrorMsg(updated.errorMessage);
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Publish failed');
    } finally {
      setBusyPostId(null);
    }
  };

  const handleSaveQueueEdit = async (post: ScheduledFeedPost) => {
    setBusyPostId(post.id);
    setErrorMsg('');
    try {
      const resp = await fetch(`/api/meta/schedule/${post.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          caption: editQueueCaption,
          hashtags: editQueueHashtags,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to save post edits');

      if (ownerUid) {
        try {
          await updateDoc(doc(db, 'scheduledPosts', post.id), {
            caption: editQueueCaption.trim().slice(0, 2200),
            hashtags: editQueueHashtags.trim().slice(0, 1000),
            updatedAt: serverTimestamp(),
          });
        } catch {
          // ignore
        }
      }
      setEditingQueuePostId(null);
      await fetchScheduledQueue(true);
      setActionMsg('Updated scheduled post caption.');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setBusyPostId(null);
    }
  };

  const handleDeleteScheduled = async (postId: string) => {
    setBusyPostId(postId);
    try {
      await fetch(`/api/meta/schedule/${postId}`, { method: 'DELETE' });
      if (ownerUid) {
        try {
          await deleteDoc(doc(db, 'scheduledPosts', postId));
        } catch {
          // ignore
        }
      }
      await fetchScheduledQueue(true);
    } finally {
      setBusyPostId(null);
    }
  };

  const handleBulkQueueAction = async (
    action: 'pause_all' | 'resume_all' | 'clear_published'
  ) => {
    setErrorMsg('');
    try {
      const resp = await fetch('/api/meta/schedule/bulk-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, accountId: activeAccount.id }),
      });
      if (!resp.ok) throw new Error('Bulk queue action failed');
      await fetchScheduledQueue(true);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Bulk action failed');
    }
  };

  const activeQueuedCount = scheduledPosts.filter(
    (p) => p.status === 'scheduled' || p.status === 'publishing'
  ).length;

  return (
    <div className="space-y-6">
      {/* Sub-navigation & Account Context Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Bulk Feed Auto-Scheduler & AI Caption Studio
          </h2>
          <div className="text-xs text-slate-500 mt-0.5">
            <span>@{activeAccount.username}</span>
            <span aria-hidden="true"> · </span>
            <span>TeleCloud Storage + GenAI Vision</span>
            <span aria-hidden="true"> · </span>
            <span className="font-mono tabular-nums">
              {postsPerDay} posts/day ({timezone})
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg shrink-0">
          <button
            type="button"
            onClick={() => setSubView('composer')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subView === 'composer'
                ? 'bg-white text-slate-900'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Draft Batch ({draftItems.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setSubView('queue');
              void fetchScheduledQueue(false);
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subView === 'queue'
                ? 'bg-white text-slate-900'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Auto-Post Queue ({scheduledPosts.length})
          </button>
        </div>
      </div>

      {!activeCaps.canPublishContent && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">
          This token does not include publishing permission (
          <code className="font-mono">instagram_business_content_publish</code> or{' '}
          <code className="font-mono">instagram_content_publish</code>). Reconnect OAuth with publishing scope enabled before scheduling live posts.
        </div>
      )}

      {actionMsg && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center justify-between gap-3">
          <span>{actionMsg}</span>
          <button
            type="button"
            onClick={() => setActionMsg('')}
            className="font-semibold underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg('')}
            className="font-semibold underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {subView === 'composer' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column: Bulk Upload, AI Caption Settings, Daily Cadence Config */}
          <div className="lg:col-span-5 space-y-6">
            {/* Step 1: Bulk Image Intake */}
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    1. Bulk Upload Feed Images
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Images upload to TeleCloud storage with automatic JPEG formatting.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowUrlModal((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  Paste URLs
                </button>
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragOver(true);
                }}
                onDragLeave={() => setIsDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragOver(false);
                  if (e.dataTransfer.files.length > 0) {
                    void handleFilesSelected(e.dataTransfer.files);
                  }
                }}
                className={`border border-dashed rounded-xl p-6 text-center transition-colors ${
                  isDragOver
                    ? 'border-blue-600 bg-blue-50/50'
                    : 'border-slate-300 bg-[#F8FAFC]'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files && e.target.files.length > 0) {
                      void handleFilesSelected(e.target.files);
                      e.target.value = '';
                    }
                  }}
                />
                <Upload className="w-5 h-5 text-slate-500 mx-auto" />
                <div className="mt-2 text-xs font-medium text-slate-900">
                  Drag and drop multiple images here
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  JPG, PNG, or WebP up to 20 MB each
                </p>
                <button
                  type="button"
                  disabled={Boolean(uploadProgress)}
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {uploadProgress
                    ? `Uploading ${uploadProgress.done} / ${uploadProgress.total}...`
                    : 'Select Images'}
                </button>
              </div>

              {showUrlModal && (
                <form
                  onSubmit={handleAddBulkUrls}
                  className="pt-3 border-t border-slate-200 space-y-2.5"
                >
                  <label
                    htmlFor="bulk-https-urls"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Public HTTPS Image URLs (one URL per line)
                  </label>
                  <textarea
                    id="bulk-https-urls"
                    rows={4}
                    placeholder={
                      'https://s3.htknetwork.in/api/download/123/post1.jpg\nhttps://example.com/feed-photo.jpg'
                    }
                    value={bulkUrlsText}
                    onChange={(e) => setBulkUrlsText(e.target.value)}
                    className="w-full p-2.5 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowUrlModal(false)}
                      className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
                    >
                      Add URLs to Batch
                    </button>
                  </div>
                </form>
              )}
            </section>

            {/* Step 2: AI Vision Caption Studio */}
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  2. AI Vision Caption Settings
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  AI inspects each uploaded photo and writes clean captions matching your voice.
                </p>
              </div>

              <div className="space-y-3">
                <div>
                  <label
                    htmlFor="ai-brand-tone"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Brand Tone / Voice
                  </label>
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {TONE_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setBrandTone(preset)}
                        className={`px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap ${
                          brandTone === preset
                            ? 'bg-blue-50 border-blue-200 text-blue-700'
                            : 'bg-[#F8FAFC] border-slate-200 text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                  <input
                    id="ai-brand-tone"
                    type="text"
                    value={brandTone}
                    onChange={(e) => setBrandTone(e.target.value)}
                    placeholder="e.g., Warm luxury founder story"
                    className="w-full px-3 py-2 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div>
                  <label
                    htmlFor="ai-topic-context"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Brand / Campaign Context (optional)
                  </label>
                  <input
                    id="ai-topic-context"
                    type="text"
                    value={topicContext}
                    onChange={(e) => setTopicContext(e.target.value)}
                    placeholder="e.g., Minimalist streetwear brand drop, sustainable cotton"
                    className="w-full px-3 py-2 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div className="grid grid-cols-3 gap-3 items-end">
                  <div>
                    <label
                      htmlFor="ai-hashtag-count"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Hashtags
                    </label>
                    <select
                      id="ai-hashtag-count"
                      value={hashtagCount}
                      onChange={(e) => setHashtagCount(Number(e.target.value))}
                      className="w-full px-2.5 py-2 text-xs font-mono tabular-nums bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
                    >
                      {[0, 3, 5, 6, 8, 10, 15].map((n) => (
                        <option key={n} value={n}>
                          {n} tags
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="flex items-center gap-2 text-xs text-slate-700 py-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeEmojis}
                      onChange={(e) => setIncludeEmojis(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    Emojis
                  </label>

                  <label className="flex items-center gap-2 text-xs text-slate-700 py-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeCta}
                      onChange={(e) => setIncludeCta(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    Add CTA
                  </label>
                </div>

                <div className="pt-1 flex flex-wrap gap-2">
                  {isBatchGenerating ? (
                    <button
                      type="button"
                      onClick={() => {
                        cancelBatchAiRef.current = true;
                      }}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 whitespace-nowrap"
                    >
                      <Square className="w-3.5 h-3.5" />
                      Stop ({captionBatchProgress?.done || 0} / {captionBatchProgress?.total || 0})
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={draftItems.length === 0}
                        onClick={() => void handleGenerateAllCaptions(false)}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        Generate AI Captions ({draftItems.length})
                      </button>
                      {draftItems.some((d) => !d.caption.trim()) &&
                        draftItems.some((d) => d.caption.trim()) && (
                          <button
                            type="button"
                            onClick={() => void handleGenerateAllCaptions(true)}
                            className="px-3 py-2 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 whitespace-nowrap"
                          >
                            Fill Empty Only
                          </button>
                        )}
                    </>
                  )}
                </div>
              </div>
            </section>

            {/* Step 3: Daily Posts & Exact Time Slots */}
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  3. Daily Posts & Time Slots
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Choose how many posts publish each day and set the exact clock time for every slot.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor="sched-posts-per-day"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Posts / Day
                  </label>
                  <select
                    id="sched-posts-per-day"
                    value={postsPerDay}
                    onChange={(e) => handlePostsPerDayChange(Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
                  >
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((num) => (
                      <option key={num} value={num}>
                        {num} post{num === 1 ? '' : 's'} / day
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="sched-start-date"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Start Date
                  </label>
                  <input
                    id="sched-start-date"
                    type="date"
                    value={startDateYmd}
                    onChange={(e) => setStartDateYmd(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs font-mono tabular-nums bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>

                <div>
                  <label
                    htmlFor="sched-timezone"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Timezone
                  </label>
                  <select
                    id="sched-timezone"
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
                  >
                    {timezoneOptions.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-700">
                    Daily Posting Times ({dailyTimeSlots.length} slot
                    {dailyTimeSlots.length === 1 ? '' : 's'})
                  </span>
                  <label className="flex items-center gap-1.5 text-[11px] text-slate-500 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={skipPastTodaySlots}
                      onChange={(e) => setSkipPastTodaySlots(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    Skip passed slots today
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  {dailyTimeSlots.map((timeVal, idx) => (
                    <div key={idx} className="space-y-1">
                      <label
                        htmlFor={`daily-slot-${idx}`}
                        className="block text-[11px] font-medium text-slate-600"
                      >
                        Daily Post {idx + 1}
                      </label>
                      <input
                        id={`daily-slot-${idx}`}
                        type="time"
                        value={timeVal}
                        onChange={(e) => handleSlotTimeChange(idx, e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200">
                <button
                  type="button"
                  disabled={
                    draftItems.length === 0 ||
                    isScheduling ||
                    isBatchGenerating ||
                    !activeCaps.canPublishContent
                  }
                  onClick={() => void handleScheduleBatch()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  <CalendarClock className="w-3.5 h-3.5" />
                  {isScheduling
                    ? 'Activating Auto-Post Queue...'
                    : `Activate Auto-Posting (${draftItems.length} Posts)`}
                </button>
              </div>
            </section>
          </div>

          {/* Right Column: Ordered Draft Batch & Schedule Assignment Preview */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Batch Queue & Schedule Preview
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {draftItems.length === 0
                    ? 'Upload images or paste URLs on the left to build your batch.'
                    : `${draftItems.length} post${
                        draftItems.length === 1 ? '' : 's'
                      } spanning ${
                        Math.ceil(draftItems.length / postsPerDay)
                      } day${
                        Math.ceil(draftItems.length / postsPerDay) === 1 ? '' : 's'
                      } at ${postsPerDay}/day.`}
                </p>
              </div>

              {draftItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => setDraftItems([])}
                  className="text-xs font-medium text-slate-500 hover:text-red-600 whitespace-nowrap"
                >
                  Clear Drafts
                </button>
              )}
            </div>

            {draftItems.length === 0 ? (
              <div className="p-12 text-center space-y-3">
                <div className="w-10 h-10 rounded-lg bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
                  <ImageIcon className="w-5 h-5" />
                </div>
                <div className="text-xs font-medium text-slate-900">
                  Your bulk feed batch is empty
                </div>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">
                  Drop feed photos to upload to TeleCloud storage, generate captions for every image, and assign daily auto-posting slots.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200 max-h-[820px] overflow-y-auto">
                {draftItems.map((item, idx) => {
                  const slot = computedSlots[idx];
                  const combinedLen =
                    item.caption.length +
                    (item.hashtags ? item.hashtags.length + 2 : 0);

                  return (
                    <div key={item.id} className="p-5 space-y-3">
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex items-center gap-3 min-w-0">
                          <img
                            src={item.mediaUrl}
                            alt={item.fileName}
                            referrerPolicy="no-referrer"
                            className="w-16 h-16 rounded-lg object-cover border border-slate-200 shrink-0 bg-slate-100"
                          />
                          <div className="min-w-0 space-y-1">
                            <div className="text-xs font-semibold text-slate-900 truncate">
                              #{idx + 1} · {item.fileName}
                            </div>
                            <div className="text-xs text-blue-700 font-mono tabular-nums">
                              {slot
                                ? `Slot ${slot.slotIndex} · ${slot.localSlotLabel}`
                                : 'Unscheduled'}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate max-w-sm font-mono">
                              {item.mediaUrl}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            title="Move earlier"
                            disabled={idx === 0}
                            onClick={() => handleMoveDraft(idx, -1)}
                            className="p-1.5 text-slate-500 hover:text-slate-900 disabled:opacity-30 border border-slate-200 rounded-md"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Move later"
                            disabled={idx === draftItems.length - 1}
                            onClick={() => handleMoveDraft(idx, 1)}
                            className="p-1.5 text-slate-500 hover:text-slate-900 disabled:opacity-30 border border-slate-200 rounded-md"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Generate AI caption for this photo"
                            disabled={item.captionStatus === 'generating'}
                            onClick={() => void generateCaptionForDraft(item)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-md hover:bg-slate-100 whitespace-nowrap"
                          >
                            <Sparkles className="w-3 h-3" />
                            {item.captionStatus === 'generating'
                              ? 'Writing...'
                              : 'AI Caption'}
                          </button>
                          <button
                            type="button"
                            title="Remove post"
                            onClick={() =>
                              setDraftItems((prev) =>
                                prev.filter((d) => d.id !== item.id)
                              )
                            }
                            className="p-1.5 text-slate-400 hover:text-red-600 border border-slate-200 rounded-md"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {item.captionError && (
                        <div className="text-xs text-red-600">
                          AI Error: {item.captionError}
                        </div>
                      )}

                      <div className="space-y-2">
                        <textarea
                          rows={3}
                          value={item.caption}
                          onChange={(e) =>
                            setDraftItems((prev) =>
                              prev.map((d) =>
                                d.id === item.id
                                  ? { ...d, caption: e.target.value }
                                  : d
                              )
                            )
                          }
                          placeholder="Write caption or click AI Caption..."
                          className="w-full p-2.5 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                        />
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                          <input
                            type="text"
                            value={item.hashtags}
                            onChange={(e) =>
                              setDraftItems((prev) =>
                                prev.map((d) =>
                                  d.id === item.id
                                    ? { ...d, hashtags: e.target.value }
                                    : d
                                )
                              )
                            }
                            placeholder="#hashtags"
                            className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:border-blue-600"
                          />
                          <span className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
                            {combinedLen} / 2,200
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Auto-Post Queue Tab */
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Scheduled Auto-Post Queue
              </h3>
              <div className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                <span>{activeQueuedCount} pending</span>
                <span aria-hidden="true"> · </span>
                <span>
                  {scheduledPosts.filter((p) => p.status === 'published').length}{' '}
                  published
                </span>
                <span aria-hidden="true"> · </span>
                <span>
                  {scheduledPosts.filter((p) => p.status === 'failed').length}{' '}
                  failed
                </span>
                <span aria-hidden="true"> · </span>
                <span>Auto-worker checks every 20s</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleBulkQueueAction('pause_all')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 whitespace-nowrap"
              >
                <Pause className="w-3.5 h-3.5" />
                Pause All
              </button>
              <button
                type="button"
                onClick={() => void handleBulkQueueAction('resume_all')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                Resume All
              </button>
              <button
                type="button"
                onClick={() => void handleBulkQueueAction('clear_published')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 whitespace-nowrap"
              >
                Clear Published
              </button>
              <button
                type="button"
                disabled={isLoadingQueue}
                onClick={() => void fetchScheduledQueue(false)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 whitespace-nowrap"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isLoadingQueue ? 'animate-spin' : ''}`}
                />
                Refresh
              </button>
            </div>
          </div>

          {scheduledPosts.length === 0 ? (
            <div className="p-12 text-center space-y-3">
              <p className="text-xs text-slate-500">
                No scheduled feed posts yet for @{activeAccount.username}.
              </p>
              <button
                type="button"
                onClick={() => setSubView('composer')}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 whitespace-nowrap"
              >
                Create Bulk Batch
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {scheduledPosts.map((post) => {
                const isEditing = editingQueuePostId === post.id;
                const isBusy = busyPostId === post.id;
                const statusClass =
                  post.status === 'published'
                    ? 'text-emerald-700'
                    : post.status === 'failed'
                    ? 'text-red-700'
                    : post.status === 'paused'
                    ? 'text-amber-700'
                    : post.status === 'publishing'
                    ? 'text-blue-700'
                    : 'text-slate-700';

                return (
                  <div key={post.id} className="p-5 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                      <div className="flex items-start gap-3.5 min-w-0">
                        <img
                          src={post.mediaUrl}
                          alt="Scheduled feed post"
                          referrerPolicy="no-referrer"
                          className="w-16 h-16 rounded-lg object-cover border border-slate-200 shrink-0 bg-slate-100"
                        />
                        <div className="min-w-0 space-y-1">
                          <div className="text-xs font-mono tabular-nums text-slate-600">
                            <span className={`font-semibold capitalize ${statusClass}`}>
                              {post.status}
                            </span>
                            <span aria-hidden="true"> · </span>
                            <span>Slot {post.slotIndex}</span>
                            <span aria-hidden="true"> · </span>
                            <span>{post.localSlotLabel}</span>
                          </div>
                          {!isEditing && (
                            <p className="text-xs text-slate-800 whitespace-pre-line break-words max-w-2xl">
                              {post.caption || 'No caption'}
                              {post.hashtags ? `\n${post.hashtags}` : ''}
                            </p>
                          )}
                          {post.publishedMediaId && (
                            <div className="text-[11px] font-mono text-emerald-700">
                              Published IG Media ID: {post.publishedMediaId}
                            </div>
                          )}
                          {post.errorMessage && (
                            <div className="text-[11px] text-red-600">
                              {post.errorMessage}
                            </div>
                          )}
                        </div>
                      </div>

                      {post.status !== 'published' && (
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={isBusy || post.status === 'publishing'}
                            onClick={() => void handlePublishNow(post)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-white bg-blue-600 rounded-md hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
                          >
                            <Send className="w-3 h-3" />
                            Publish Now
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleQueueTogglePause(post)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-md hover:bg-slate-100 whitespace-nowrap"
                          >
                            {post.status === 'paused' ? (
                              <>
                                <Play className="w-3 h-3" />
                                Resume
                              </>
                            ) : (
                              <>
                                <Pause className="w-3 h-3" />
                                Pause
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditing) {
                                setEditingQueuePostId(null);
                              } else {
                                setEditingQueuePostId(post.id);
                                setEditQueueCaption(post.caption);
                                setEditQueueHashtags(post.hashtags);
                              }
                            }}
                            className="px-2.5 py-1.5 text-[11px] font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-md hover:bg-slate-100 whitespace-nowrap"
                          >
                            {isEditing ? 'Cancel' : 'Edit'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDeleteScheduled(post.id)}
                            className="p-1.5 text-slate-400 hover:text-red-600 border border-slate-200 rounded-md"
                            title="Delete scheduled post"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    {isEditing && (
                      <div className="pt-2 border-t border-slate-200 space-y-2">
                        <textarea
                          rows={3}
                          value={editQueueCaption}
                          onChange={(e) => setEditQueueCaption(e.target.value)}
                          className="w-full p-2.5 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
                        />
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={editQueueHashtags}
                            onChange={(e) => setEditQueueHashtags(e.target.value)}
                            placeholder="#hashtags"
                            className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-700"
                          />
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleSaveQueueEdit(post)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Save Changes
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
