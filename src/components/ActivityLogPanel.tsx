import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Search,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { ActivityLog, LogCategory } from '../types';

interface ActivityLogPanelProps {
  logs: ActivityLog[];
  onClearLogs: () => Promise<void>;
}

export const ActivityLogPanel: React.FC<ActivityLogPanelProps> = ({
  logs,
  onClearLogs,
}) => {
  const [categoryFilter, setCategoryFilter] = useState<'all' | LogCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const filteredLogs = logs.filter((log) => {
    const matchesCategory = categoryFilter === 'all' || log.category === categoryFilter;
    const matchesQuery =
      log.accountUsername.toLowerCase().includes(searchQuery.toLowerCase()) ||
      log.message.toLowerCase().includes(searchQuery.toLowerCase()) ||
      log.metadata.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesCategory && matchesQuery;
  });

  return (
    <div className="space-y-6">
      {/* Filter Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1">
          <div className="relative flex-1 max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              aria-label="Filter activity logs"
              placeholder="Search audit events, @handle, cipher..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
            {(
              [
                ['all', 'All Events'],
                ['auth', 'Auth'],
                ['meta_oauth', 'Meta OAuth & Graph'],
                ['webhook', 'Webhooks & Automation'],
                ['session_vault', 'Session Vault'],
                ['task_queue', 'Task Queue'],
                ['challenge', '2FA & Challenges'],
                ['rate_limit', 'Rate Limits'],
              ] as const
            ).map(([cat, label]) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  categoryFilter === cat
                    ? 'bg-white text-slate-900'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {logs.length > 0 && (
          <button
            type="button"
            onClick={onClearLogs}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-red-600 bg-[#F9FAFB] border border-slate-200 rounded-lg transition-colors shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Purge Audit History
          </button>
        )}
      </div>

      {/* Audit Log Stream Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F9FAFB] text-[11px] font-semibold text-slate-500">
                <th className="py-3 pl-4 pr-3">Severity & Subsystem</th>
                <th className="py-3 px-3">Account</th>
                <th className="py-3 px-3">Operation Event Description</th>
                <th className="py-3 pl-3 pr-4 text-right">Technical Metadata</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-12 text-center text-slate-500">
                    No activity log entries recorded yet.
                  </td>
                </tr>
              ) : (
                filteredLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 pl-4 pr-3 whitespace-nowrap">
                      <div className="flex items-center gap-1.5 font-medium">
                        {log.severity === 'success' && (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        )}
                        {log.severity === 'info' && (
                          <Info className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        )}
                        {log.severity === 'warning' && (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                        )}
                        {log.severity === 'error' && (
                          <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
                        )}
                        <span className="text-slate-900">{log.category}</span>
                      </div>
                    </td>
                    <td className="py-3 px-3 font-semibold text-slate-900 whitespace-nowrap">
                      @{log.accountUsername}
                    </td>
                    <td className="py-3 px-3 text-slate-700 leading-relaxed">
                      {log.message}
                    </td>
                    <td className="py-3 pl-3 pr-4 text-right font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {log.metadata}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
