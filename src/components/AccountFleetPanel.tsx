import React, { useState } from 'react';
import {
  CheckCircle2,
  Edit2,
  ExternalLink,
  KeyRound,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  AccountStatus,
  InstagramAccount,
  OAuthFlow,
  TaskOperationType,
} from '../types';
import {
  buildAccountAvatarDataUri,
  evaluateSessionExpiration,
  getAccountOAuthFlow,
  getAccountStatusMeta,
  OFFICIAL_FACEBOOK_SCOPES,
  OFFICIAL_INSTAGRAM_SCOPES,
  parseGrantedScopes,
} from '../utils/accountEngine';
import { DashboardSection } from './SidebarNav';

interface AccountFleetPanelProps {
  accounts: InstagramAccount[];
  selectedIds: string[];
  onToggleSelect: (id: string) => void;
  onSelectAll: (ids: string[]) => void;
  onConnectWithOAuth: (flow: OAuthFlow) => Promise<void>;
  onConnectWithOfficialToken: (params: {
    accessToken: string;
    oauthFlow?: OAuthFlow;
    grantedScopes: string[];
  }) => Promise<void>;
  onRefreshOfficialToken: (account: InstagramAccount) => Promise<void>;
  onNavigateSection: (section: DashboardSection, account?: InstagramAccount) => void;
  onInspectSession: (account: InstagramAccount) => void;
  onDispatchOperation: (
    accountIds: string[],
    operationType: TaskOperationType,
    targetHandle: string
  ) => Promise<void>;
  onSyncProfile: (account: InstagramAccount) => Promise<void>;
  onUpdateAccount: (
    account: InstagramAccount,
    fields: {
      username: string;
      fullName: string;
      avatarUrl?: string;
      followers?: number;
      following?: number;
      postsCount?: number;
    }
  ) => Promise<void>;
  onDeleteAccount: (account: InstagramAccount) => Promise<void>;
}

export const AccountFleetPanel: React.FC<AccountFleetPanelProps> = ({
  accounts,
  selectedIds,
  onToggleSelect,
  onSelectAll,
  onConnectWithOAuth,
  onConnectWithOfficialToken,
  onRefreshOfficialToken,
  onNavigateSection,
  onInspectSession,
  onDispatchOperation,
  onSyncProfile,
  onUpdateAccount,
  onDeleteAccount,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | AccountStatus>('all');
  const [showConnectDrawer, setShowConnectDrawer] = useState(false);

  const [tokenFlow, setTokenFlow] = useState<OAuthFlow>('instagram_login');
  const [officialAccessTokenInput, setOfficialAccessTokenInput] = useState('');
  const [selectedOfficialScopes, setSelectedOfficialScopes] = useState<string[]>(
    OFFICIAL_INSTAGRAM_SCOPES.map((s) => s.scope)
  );
  const [isConnectingOfficial, setIsConnectingOfficial] = useState(false);
  const [officialFormError, setOfficialFormError] = useState('');

  const [bulkOperation, setBulkOperation] =
    useState<TaskOperationType>('sync_profile');
  const [bulkTargetHandle, setBulkTargetHandle] = useState('');
  const [isDispatchingBulk, setIsDispatchingBulk] = useState(false);

  const [editingAccount, setEditingAccount] = useState<InstagramAccount | null>(null);
  const [editUsername, setEditUsername] = useState('');
  const [editFullName, setEditFullName] = useState('');
  const [editAvatarUrl, setEditAvatarUrl] = useState('');
  const [editFollowers, setEditFollowers] = useState<number>(0);
  const [editFollowing, setEditFollowing] = useState<number>(0);
  const [editPostsCount, setEditPostsCount] = useState<number>(0);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [editError, setEditError] = useState('');

  const [syncingAccountId, setSyncingAccountId] = useState<string | null>(null);
  const [fleetNotification, setFleetNotification] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const handleOpenEditModal = (acc: InstagramAccount) => {
    setEditingAccount(acc);
    setEditUsername(acc.username.startsWith('ig_') ? '' : acc.username);
    setEditFullName(
      acc.fullName.startsWith('Instagram Account (') ? '' : acc.fullName
    );
    setEditAvatarUrl(acc.avatarUrl || '');
    setEditFollowers(acc.followers || 0);
    setEditFollowing(acc.following || 0);
    setEditPostsCount(acc.postsCount || 0);
    setEditError('');
  };

  const handleSaveEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAccount) return;
    const cleanUname = editUsername.trim().replace(/^@/, '').toLowerCase();
    if (!cleanUname) {
      setEditError('Enter a valid Instagram username handle (without @).');
      return;
    }
    setIsSavingEdit(true);
    setEditError('');
    try {
      await onUpdateAccount(editingAccount, {
        username: cleanUname,
        fullName: editFullName.trim() || `@${cleanUname}`,
        avatarUrl: editAvatarUrl.trim(),
        followers: editFollowers,
        following: editFollowing,
        postsCount: editPostsCount,
      });
      setFleetNotification({
        type: 'success',
        message: `Updated account details for @${cleanUname}.`,
      });
      setTimeout(() => setFleetNotification(null), 4000);
      setEditingAccount(null);
    } catch (err: unknown) {
      setEditError(
        err instanceof Error ? err.message : 'Failed to save account details'
      );
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleQuickSync = async (acc: InstagramAccount) => {
    setSyncingAccountId(acc.id);
    try {
      await onSyncProfile(acc);
      setFleetNotification({
        type: 'success',
        message: `Synced @${acc.username} with Meta Graph API.`,
      });
      setTimeout(() => setFleetNotification(null), 4000);
    } catch (err: unknown) {
      setFleetNotification({
        type: 'error',
        message: err instanceof Error ? err.message : 'Profile sync failed',
      });
      setTimeout(() => setFleetNotification(null), 5000);
    } finally {
      setSyncingAccountId(null);
    }
  };

  const filteredAccounts = accounts.filter((acc) => {
    const matchesSearch =
      acc.username.toLowerCase().includes(searchQuery.toLowerCase()) ||
      acc.fullName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (acc.igUserId || '').toLowerCase().includes(searchQuery.toLowerCase());
    const matchesStatus =
      statusFilter === 'all' || acc.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  const allVisibleSelected =
    filteredAccounts.length > 0 &&
    filteredAccounts.every((acc) => selectedIds.includes(acc.id));

  const handleToggleAllVisible = () => {
    if (allVisibleSelected) {
      onSelectAll(
        selectedIds.filter(
          (id) => !filteredAccounts.some((a) => a.id === id)
        )
      );
    } else {
      const merged = Array.from(
        new Set([...selectedIds, ...filteredAccounts.map((a) => a.id)])
      );
      onSelectAll(merged);
    }
  };

  const handleSwitchTokenFlow = (flow: OAuthFlow) => {
    setTokenFlow(flow);
    setSelectedOfficialScopes(
      flow === 'facebook_login'
        ? OFFICIAL_FACEBOOK_SCOPES.map((s) => s.scope)
        : OFFICIAL_INSTAGRAM_SCOPES.map((s) => s.scope)
    );
  };

  const handleConnectOfficialTokenSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setOfficialFormError('');
    if (!officialAccessTokenInput.trim()) {
      setOfficialFormError('Paste a valid Official Meta User Access Token.');
      return;
    }
    setIsConnectingOfficial(true);
    try {
      await onConnectWithOfficialToken({
        accessToken: officialAccessTokenInput.trim(),
        oauthFlow: tokenFlow,
        grantedScopes: selectedOfficialScopes,
      });
      setOfficialAccessTokenInput('');
      setShowConnectDrawer(false);
    } catch (err: unknown) {
      setOfficialFormError(
        err instanceof Error
          ? err.message
          : 'Failed to connect Official Meta Access Token'
      );
    } finally {
      setIsConnectingOfficial(false);
    }
  };

  const handleRunBulkOperation = async () => {
    if (selectedIds.length === 0) return;
    setIsDispatchingBulk(true);
    try {
      await onDispatchOperation(
        selectedIds,
        bulkOperation,
        bulkTargetHandle.trim() || 'bulk_official_meta_sync'
      );
      setBulkTargetHandle('');
    } finally {
      setIsDispatchingBulk(false);
    }
  };

  const activeScopePool =
    tokenFlow === 'facebook_login'
      ? OFFICIAL_FACEBOOK_SCOPES
      : OFFICIAL_INSTAGRAM_SCOPES;

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1 flex-wrap">
          <div className="relative flex-1 min-w-[220px] max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              aria-label="Search connected accounts"
              placeholder="Search @username, IG ID..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:bg-white transition-colors"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
            {(
              [
                ['all', 'All'],
                ['authorized', 'Authorized'],
                ['session_expired', 'Expired'],
                ['rate_limited', 'Rate Limited'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === key
                    ? 'bg-white text-slate-900'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigateSection('oauth_setup')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
          >
            <Sliders className="w-3.5 h-3.5" />
            OAuth Settings
          </button>

          <button
            type="button"
            onClick={() => setShowConnectDrawer(!showConnectDrawer)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
          >
            <KeyRound className="w-3.5 h-3.5" />
            Tester Token
          </button>

          <button
            type="button"
            onClick={() => onConnectWithOAuth('facebook_login')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors whitespace-nowrap shrink-0"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Facebook Login
          </button>

          <button
            type="button"
            onClick={() => onConnectWithOAuth('instagram_login')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Instagram Login
          </button>
        </div>
      </div>

      {/* Dual OAuth & Tester Token Connect Drawer */}
      {showConnectDrawer && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-200 pb-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Connect Account via Official OAuth 2.0 or Tester Token
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Launch Instagram Login or Facebook Login OAuth popups, or paste an official access token directly.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowConnectDrawer(false)}
              className="text-xs font-medium text-slate-500 hover:text-slate-900 self-start sm:self-center"
            >
              Close
            </button>
          </div>

          {officialFormError && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {officialFormError}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Dual OAuth Popups */}
            <div className="lg:col-span-5 bg-[#F8FAFC] border border-slate-200 rounded-xl p-5 flex flex-col justify-between space-y-4">
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-900">
                  Official Meta OAuth 2.0 Flows
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Use <strong>Instagram Login</strong> for direct IG Business/Creator authorization, or <strong>Facebook Login</strong> to discover Instagram accounts linked to your Facebook Pages.
                </p>
              </div>
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => onConnectWithOAuth('instagram_login')}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Connect with Instagram Login
                </button>
                <button
                  type="button"
                  onClick={() => onConnectWithOAuth('facebook_login')}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors whitespace-nowrap"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Connect with Facebook Login
                </button>
              </div>
            </div>

            {/* Development Mode Tester Token */}
            <form
              onSubmit={handleConnectOfficialTokenSubmit}
              className="lg:col-span-7 space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <label
                  htmlFor="fleet-official-token"
                  className="text-xs font-semibold text-slate-900"
                >
                  Development Mode Tester Access Token
                </label>
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
                  <button
                    type="button"
                    onClick={() => handleSwitchTokenFlow('instagram_login')}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                      tokenFlow === 'instagram_login'
                        ? 'bg-white text-slate-900'
                        : 'text-slate-600'
                    }`}
                  >
                    Instagram (IGAA)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchTokenFlow('facebook_login')}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                      tokenFlow === 'facebook_login'
                        ? 'bg-white text-slate-900'
                        : 'text-slate-600'
                    }`}
                  >
                    Facebook (EAAG)
                  </button>
                </div>
              </div>

              <input
                id="fleet-official-token"
                type="password"
                required
                placeholder={
                  tokenFlow === 'facebook_login'
                    ? 'Paste Facebook User Access Token (EAAG...)'
                    : 'Paste Instagram User Access Token (IGAA...)'
                }
                value={officialAccessTokenInput}
                onChange={(e) => setOfficialAccessTokenInput(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
              />

              <div className="flex flex-wrap gap-1.5">
                {activeScopePool.map((item) => {
                  const checked = selectedOfficialScopes.includes(item.scope);
                  return (
                    <button
                      key={item.scope}
                      type="button"
                      onClick={() => {
                        const next = checked
                          ? selectedOfficialScopes.filter((s) => s !== item.scope)
                          : [...selectedOfficialScopes, item.scope];
                        if (next.length > 0) setSelectedOfficialScopes(next);
                      }}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-mono border transition-colors ${
                        checked
                          ? 'bg-blue-50 border-blue-200 text-blue-800 font-medium'
                          : 'bg-[#F8FAFC] border-slate-200 text-slate-500'
                      }`}
                    >
                      {item.scope}
                    </button>
                  );
                })}
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={isConnectingOfficial}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  {isConnectingOfficial
                    ? 'Verifying with Meta Graph API...'
                    : 'Verify & Save Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk Operations Bar */}
      {selectedIds.length > 0 && (
        <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="text-xs font-medium text-blue-950 font-mono tabular-nums">
            {selectedIds.length} account{selectedIds.length > 1 ? 's' : ''} selected
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Select bulk operation"
              value={bulkOperation}
              onChange={(e) =>
                setBulkOperation(e.target.value as TaskOperationType)
              }
              className="px-3 py-1.5 text-xs bg-white border border-blue-200 rounded-lg text-slate-900 font-medium"
            >
              <option value="sync_profile">Sync Profile & Metrics</option>
              <option value="validate_session">Validate OAuth Token</option>
              <option value="refresh_token">Refresh 60-Day Token</option>
              <option value="fetch_insights">Fetch Account Insights</option>
              <option value="publish_media">Publish Feed / Reel (URL|Caption)</option>
            </select>

            <input
              type="text"
              aria-label="Target parameter or media URL"
              placeholder="Media URL|caption or payload..."
              value={bulkTargetHandle}
              onChange={(e) => setBulkTargetHandle(e.target.value)}
              className="px-3 py-1.5 text-xs bg-white border border-blue-200 rounded-lg text-slate-900 placeholder:text-slate-400 w-52"
            />

            <button
              type="button"
              disabled={isDispatchingBulk}
              onClick={handleRunBulkOperation}
              className="px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              {isDispatchingBulk ? 'Enqueuing...' : 'Dispatch to Queue'}
            </button>
          </div>
        </div>
      )}

      {/* Accounts Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F8FAFC] text-[11px] font-semibold text-slate-500">
                <th className="py-3 pl-4 pr-2 w-10">
                  <input
                    type="checkbox"
                    aria-label="Select all visible Instagram accounts"
                    checked={allVisibleSelected}
                    onChange={handleToggleAllVisible}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                </th>
                <th className="py-3 px-3">Account</th>
                <th className="py-3 px-3">OAuth Flow & ID</th>
                <th className="py-3 px-3">Token State</th>
                <th className="py-3 px-3 text-right">Followers</th>
                <th className="py-3 px-3 text-right">Following</th>
                <th className="py-3 px-3 text-right">Posts</th>
                <th className="py-3 px-3">Scopes</th>
                <th className="py-3 px-3 text-right">Graph Budget</th>
                <th className="py-3 pl-3 pr-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {filteredAccounts.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-14 px-6 text-center space-y-3">
                    <div className="text-sm font-semibold text-slate-900">
                      No Official Meta Instagram Accounts Connected
                    </div>
                    <p className="text-xs text-slate-500 max-w-md mx-auto">
                      Authorize an account using <strong>Instagram Login</strong> or <strong>Facebook Login</strong> OAuth 2.0, or link a Development Mode Tester Access Token.
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => onConnectWithOAuth('instagram_login')}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
                      >
                        Instagram Login
                      </button>
                      <button
                        type="button"
                        onClick={() => onConnectWithOAuth('facebook_login')}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 whitespace-nowrap"
                      >
                        Facebook Login
                      </button>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredAccounts.map((acc) => {
                  const statusMeta = getAccountStatusMeta(acc.status);
                  const sessionExp = evaluateSessionExpiration(acc.sessionValidUntil);
                  const isSelected = selectedIds.includes(acc.id);
                  const grantedList = parseGrantedScopes(acc);
                  const flow = getAccountOAuthFlow(acc);
                  const totalScopePoolCount =
                    flow === 'facebook_login'
                      ? OFFICIAL_FACEBOOK_SCOPES.length
                      : OFFICIAL_INSTAGRAM_SCOPES.length;

                  return (
                    <tr
                      key={acc.id}
                      className={`hover:bg-slate-50/80 transition-colors ${
                        isSelected ? 'bg-blue-50/30' : ''
                      }`}
                    >
                      <td className="py-3.5 pl-4 pr-2">
                        <input
                          type="checkbox"
                          aria-label={`Select @${acc.username}`}
                          checked={isSelected}
                          onChange={() => onToggleSelect(acc.id)}
                          className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                        />
                      </td>

                      {/* Account */}
                      <td className="py-3.5 px-3">
                        <div className="flex items-center gap-3">
                          <img
                            src={
                              acc.avatarUrl ||
                              buildAccountAvatarDataUri(acc.username)
                            }
                            alt={`@${acc.username}`}
                            referrerPolicy="no-referrer"
                            className="w-9 h-9 rounded-lg object-cover border border-slate-200 shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-slate-900 truncate">
                                @{acc.username}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleOpenEditModal(acc)}
                                className="text-slate-400 hover:text-slate-700 p-0.5 rounded transition-colors shrink-0"
                                title="Edit handle and profile details"
                              >
                                <Edit2 className="w-3 h-3" />
                              </button>
                            </div>
                            <div className="text-slate-500 text-[11px] truncate max-w-[180px]">
                              {acc.fullName}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* OAuth Flow & ID */}
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <div className="font-medium text-slate-900">
                          {flow === 'facebook_login'
                            ? 'Facebook Login'
                            : 'Instagram Login'}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                          <span>{acc.accountType || 'BUSINESS'}</span>
                          {acc.igUserId ? ` · IG ${acc.igUserId}` : ''}
                          {acc.fbPageId ? ` · Page ${acc.fbPageId}` : ''}
                        </div>
                      </td>

                      {/* Token State */}
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5 font-medium">
                          {statusMeta.tone === 'emerald' && (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          )}
                          {(statusMeta.tone === 'amber' ||
                            statusMeta.tone === 'crimson') && (
                            <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          )}
                          <span
                            className={
                              statusMeta.tone === 'emerald'
                                ? 'text-emerald-700'
                                : statusMeta.tone === 'amber'
                                ? 'text-amber-700'
                                : 'text-red-700'
                            }
                          >
                            {statusMeta.label}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                          {sessionExp.label}
                        </div>
                      </td>

                      {/* Counts */}
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-900 font-medium">
                        {acc.followers.toLocaleString()}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-600">
                        {acc.following.toLocaleString()}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-600">
                        {acc.postsCount.toLocaleString()}
                      </td>

                      {/* Scopes */}
                      <td className="py-3.5 px-3">
                        <div className="text-slate-800 font-medium font-mono tabular-nums">
                          {grantedList.length} / {totalScopePoolCount} scopes
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 truncate max-w-[180px]">
                          {grantedList.join(', ')}
                        </div>
                      </td>

                      {/* Budget */}
                      <td className="py-3.5 px-3 text-right">
                        <div className="font-mono tabular-nums text-slate-900 font-medium">
                          {acc.rateLimitRemaining} / 200
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {acc.concurrencyLimit}x async
                        </div>
                      </td>

                      {/* Actions */}
                      <td className="py-3.5 pl-3 pr-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => onNavigateSection('publishing', acc)}
                            className="px-2.5 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors"
                          >
                            Publish
                          </button>

                          <button
                            type="button"
                            aria-label={`Refresh 60-day OAuth token for @${acc.username}`}
                            onClick={() => onRefreshOfficialToken(acc)}
                            title="Refresh 60-Day OAuth Token"
                            className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-md transition-colors"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            aria-label={`Inspect encrypted OAuth token for @${acc.username}`}
                            onClick={() => onInspectSession(acc)}
                            title="Inspect AES-256-GCM Token Vault"
                            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
                          >
                            <Lock className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            aria-label={`Sync Graph API profile for @${acc.username}`}
                            onClick={() => handleQuickSync(acc)}
                            disabled={syncingAccountId === acc.id}
                            title="Sync Profile with Meta Graph API"
                            className="p-1.5 text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded-md transition-colors disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${
                                syncingAccountId === acc.id
                                  ? 'animate-spin text-blue-600'
                                  : ''
                              }`}
                            />
                          </button>

                          <button
                            type="button"
                            aria-label={`Delete @${acc.username}`}
                            onClick={() => onDeleteAccount(acc)}
                            title="Remove Account"
                            className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-md transition-colors"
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

      {/* Toast Notification */}
      {fleetNotification && (
        <div
          className={`fixed bottom-6 right-6 z-50 px-4 py-2.5 rounded-lg border shadow-lg text-xs font-medium flex items-center gap-2 ${
            fleetNotification.type === 'success'
              ? 'bg-emerald-900 text-white border-emerald-700'
              : 'bg-red-900 text-white border-red-700'
          }`}
        >
          {fleetNotification.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <ShieldAlert className="w-4 h-4 text-red-400 shrink-0" />
          )}
          <span>{fleetNotification.message}</span>
        </div>
      )}

      {/* Edit Account Modal */}
      {editingAccount && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-[#F8FAFC]">
              <div>
                <h3 className="font-semibold text-slate-900 text-sm">
                  Edit Account Details
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 font-mono">
                  IG ID: {editingAccount.igUserId || editingAccount.id}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingAccount(null)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleSaveEditSubmit}
              className="p-6 space-y-4 overflow-y-auto"
            >
              {editingAccount.username.startsWith('ig_') && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800 leading-relaxed">
                  <div className="font-semibold flex items-center gap-1.5 mb-1">
                    <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                    <span>Personalize Fallback Handle</span>
                  </div>
                  Meta returned a fallback ID while in Development mode. Set your display handle and profile details below.
                </div>
              )}

              {editError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
                  {editError}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Instagram Handle
                </label>
                <div className="relative">
                  <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-slate-400 font-mono text-xs">
                    @
                  </span>
                  <input
                    type="text"
                    required
                    value={editUsername}
                    onChange={(e) =>
                      setEditUsername(
                        e.target.value.replace(/[^a-zA-Z0-9_.]/g, '')
                      )
                    }
                    placeholder="your_handle"
                    className="w-full pl-7 pr-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Full Display Name
                </label>
                <input
                  type="text"
                  value={editFullName}
                  onChange={(e) => setEditFullName(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Profile Picture URL
                </label>
                <input
                  type="url"
                  value={editAvatarUrl}
                  onChange={(e) => setEditAvatarUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full px-3 py-2 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Followers
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={editFollowers}
                    onChange={(e) =>
                      setEditFollowers(Math.max(0, parseInt(e.target.value) || 0))
                    }
                    className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Following
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={editFollowing}
                    onChange={(e) =>
                      setEditFollowing(Math.max(0, parseInt(e.target.value) || 0))
                    }
                    className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Posts
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={editPostsCount}
                    onChange={(e) =>
                      setEditPostsCount(Math.max(0, parseInt(e.target.value) || 0))
                    }
                    className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-4 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => handleQuickSync(editingAccount)}
                  disabled={syncingAccountId === editingAccount.id}
                  className="text-xs text-blue-700 hover:text-blue-800 font-medium inline-flex items-center gap-1.5"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      syncingAccountId === editingAccount.id ? 'animate-spin' : ''
                    }`}
                  />
                  Re-query Meta API
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingAccount(null)}
                    className="px-3.5 py-2 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingEdit}
                    className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50"
                  >
                    {isSavingEdit ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
