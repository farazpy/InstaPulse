import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Play,
  PlusCircle,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  AccountTask,
  InstagramAccount,
  TaskOperationType,
} from '../types';
import {
  computeRateLimitBackoffSeconds,
  formatOperationLabel,
  resolveAccountCapabilities,
} from '../utils/accountEngine';

interface TaskQueuePanelProps {
  accounts: InstagramAccount[];
  tasks: AccountTask[];
  isWorkerActive: boolean;
  onToggleWorker: () => void;
  onEnqueueTask: (
    accountIds: string[],
    operationType: TaskOperationType,
    targetHandle: string
  ) => Promise<void>;
  onStepWorkerNow: () => Promise<void>;
  onRetryFailedTask: (task: AccountTask) => Promise<void>;
  onDeleteTask: (taskId: string) => Promise<void>;
}

const OFFICIAL_META_OPERATIONS: Array<{
  value: TaskOperationType;
  label: string;
  endpointHint: string;
}> = [
  {
    value: 'sync_profile',
    label: 'Sync Official Profile & Metrics',
    endpointHint: 'GET /me',
  },
  {
    value: 'validate_session',
    label: 'Validate Official OAuth 2.0 Token',
    endpointHint: 'AES-256-GCM + GET /me',
  },
  {
    value: 'refresh_token',
    label: 'Refresh 60-Day Long-Lived OAuth Token',
    endpointHint: 'GET /refresh_access_token',
  },
  {
    value: 'fetch_insights',
    label: 'Fetch Account Insights & Reach Analytics',
    endpointHint: 'GET /{id}/insights',
  },
  {
    value: 'publish_media',
    label: 'Publish Feed / Reel Media Container',
    endpointHint: 'POST /{id}/media_publish',
  },
  {
    value: 'reply_comment',
    label: 'Reply to Comment ({comment_id}|message)',
    endpointHint: 'POST /{comment_id}/replies',
  },
  {
    value: 'send_dm',
    label: 'Send Direct Message ({recipient_id}|message)',
    endpointHint: 'POST /{id}/messages',
  },
];

export const TaskQueuePanel: React.FC<TaskQueuePanelProps> = ({
  accounts,
  tasks,
  isWorkerActive,
  onToggleWorker,
  onEnqueueTask,
  onStepWorkerNow,
  onRetryFailedTask,
  onDeleteTask,
}) => {
  const [selectedAccountId, setSelectedAccountId] =
    useState<string>('ALL_AUTHORIZED');
  const [operationType, setOperationType] =
    useState<TaskOperationType>('sync_profile');
  const [targetHandle, setTargetHandle] = useState('');
  const [isDispatching, setIsDispatching] = useState(false);

  const authorizedAccounts = accounts.filter((a) => a.status === 'authorized');
  const selectedAccount =
    selectedAccountId === 'ALL_AUTHORIZED'
      ? null
      : accounts.find((a) => a.id === selectedAccountId) || null;

  const selectedCapabilities = selectedAccount
    ? resolveAccountCapabilities(selectedAccount)
    : null;

  const availableOperations = selectedCapabilities
    ? OFFICIAL_META_OPERATIONS.filter((op) =>
        selectedCapabilities.supportedTaskOperations.includes(op.value)
      )
    : OFFICIAL_META_OPERATIONS;

  const handleDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetIds =
      selectedAccountId === 'ALL_AUTHORIZED'
        ? authorizedAccounts.map((a) => a.id)
        : [selectedAccountId];
    if (targetIds.length === 0) return;

    setIsDispatching(true);
    try {
      await onEnqueueTask(
        targetIds,
        operationType,
        targetHandle.trim() || 'default_payload'
      );
    } finally {
      setIsDispatching(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Task Scheduler Header & Form */}
      <form
        onSubmit={handleDispatch}
        className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Official Meta Graph API Async Task Queue & Concurrency Scheduler
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Executes Official Meta Instagram Graph API operations with per-account asyncio.Semaphore concurrency limits and automatic rate-limit backoff.
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onStepWorkerNow}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors"
            >
              <Play className="w-3.5 h-3.5" />
              Advance Queue Tick
            </button>

            <button
              type="button"
              onClick={onToggleWorker}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                isWorkerActive
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-slate-100 text-slate-700 border-slate-200'
              }`}
            >
              <span>Async Loop: {isWorkerActive ? 'Running' : 'Paused'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
          <div>
            <label
              htmlFor="queue-account-select"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Target Account Scope
            </label>
            <select
              id="queue-account-select"
              value={selectedAccountId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedAccountId(nextId);
                if (nextId !== 'ALL_AUTHORIZED') {
                  const acc = accounts.find((a) => a.id === nextId);
                  if (acc) {
                    const caps = resolveAccountCapabilities(acc);
                    if (!caps.supportedTaskOperations.includes(operationType)) {
                      setOperationType(
                        caps.supportedTaskOperations[0] || 'sync_profile'
                      );
                    }
                  }
                }
              }}
              className="w-full px-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
            >
              <option value="ALL_AUTHORIZED">
                All Authorized Official Accounts ({authorizedAccounts.length})
              </option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  @{acc.username} (Official Meta API · {acc.status} · max{' '}
                  {acc.concurrencyLimit}x)
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="queue-op-select"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Official Meta Graph API Operation
            </label>
            <select
              id="queue-op-select"
              value={operationType}
              onChange={(e) =>
                setOperationType(e.target.value as TaskOperationType)
              }
              className="w-full px-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
            >
              {availableOperations.map((op) => (
                <option key={op.value} value={op.value}>
                  {op.label} [{op.endpointHint}]
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="queue-target-input"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Target Parameter / Payload
            </label>
            <input
              id="queue-target-input"
              type="text"
              required
              value={targetHandle}
              onChange={(e) => setTargetHandle(e.target.value)}
              placeholder="URL|caption, comment_id|reply, or recipient_id|text..."
              className="w-full px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
            />
          </div>

          <div>
            <button
              type="submit"
              disabled={isDispatching || accounts.length === 0}
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              Enqueue Operation
            </button>
          </div>
        </div>
      </form>

      {/* Active & Historical Task Queue Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F9FAFB] text-[11px] font-semibold text-slate-500">
                <th className="py-3 pl-4 pr-3">Official Account</th>
                <th className="py-3 px-3">Graph API Operation</th>
                <th className="py-3 px-3">Target Payload</th>
                <th className="py-3 px-3">Queue State</th>
                <th className="py-3 px-3 w-48">Real-Time Progress</th>
                <th className="py-3 px-3 text-right">Retries / Backoff</th>
                <th className="py-3 pl-3 pr-4 text-right">Controls</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {tasks.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="py-12 text-center text-slate-500"
                  >
                    No Graph API tasks currently queued. Use the scheduler above
                    to dispatch individual or bulk Official Meta API operations.
                  </td>
                </tr>
              ) : (
                tasks.map((task) => {
                  const backoffSec = computeRateLimitBackoffSeconds(
                    task.retryCount
                  );

                  return (
                    <tr
                      key={task.id}
                      className="hover:bg-slate-50/80 transition-colors"
                    >
                      <td className="py-3 pl-4 pr-3">
                        <div className="font-semibold text-slate-900">
                          @{task.accountUsername}
                        </div>
                        <div className="text-[11px] font-medium text-blue-700 mt-0.5">
                          Official Meta API
                        </div>
                      </td>
                      <td className="py-3 px-3 text-slate-800">
                        {formatOperationLabel(task.operationType)}
                      </td>
                      <td className="py-3 px-3 font-mono text-slate-600 truncate max-w-[180px]">
                        {task.targetHandle}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-1.5 font-medium">
                          {task.status === 'completed' && (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          )}
                          {task.status === 'running' && (
                            <Play className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                          )}
                          {task.status === 'queued' && (
                            <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          )}
                          {(task.status === 'rate_limited_backoff' ||
                            task.status === 'failed') && (
                            <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          )}
                          <span
                            className={
                              task.status === 'completed'
                                ? 'text-emerald-700'
                                : task.status === 'running'
                                ? 'text-blue-700'
                                : task.status === 'queued'
                                ? 'text-slate-700'
                                : 'text-amber-700'
                            }
                          >
                            {task.status === 'rate_limited_backoff'
                              ? `Backoff (${backoffSec}s)`
                              : task.status}
                          </span>
                        </div>
                        {task.errorMessage && (
                          <div className="text-[11px] text-amber-700 mt-0.5 truncate max-w-[210px]">
                            {task.errorMessage}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2.5">
                          <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className={`h-full transition-all duration-200 ${
                                task.status === 'completed'
                                  ? 'bg-emerald-600'
                                  : task.status === 'rate_limited_backoff'
                                  ? 'bg-amber-500'
                                  : 'bg-blue-600'
                              }`}
                              style={{ width: `${task.progress}%` }}
                            />
                          </div>
                          <span className="font-mono text-[11px] text-slate-700 tabular-nums w-9 text-right">
                            {task.progress}%
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600">
                        {task.retryCount} / {task.maxRetries}
                      </td>
                      <td className="py-3 pl-3 pr-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {(task.status === 'failed' ||
                            task.status === 'rate_limited_backoff') && (
                            <button
                              type="button"
                              aria-label={`Retry task for @${task.accountUsername}`}
                              onClick={() => onRetryFailedTask(task)}
                              className="p-1.5 text-slate-600 hover:text-blue-600 hover:bg-blue-50 rounded-md"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label={`Delete task for @${task.accountUsername}`}
                            onClick={() => onDeleteTask(task.id)}
                            className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-md"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
