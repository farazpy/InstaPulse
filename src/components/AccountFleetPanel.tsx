import React, { useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  AccountStatus,
  AuthProvider,
  BulkImportParsedEntry,
  InstagramAccount,
  TaskOperationType,
} from '../types';
import {
  ANDROID_DEVICE_PROFILES,
  buildAccountAvatarDataUri,
  evaluateSessionExpiration,
  formatOperationLabel,
  getAccountAuthProvider,
  getAccountStatusMeta,
  isValidInstagramUsername,
  OFFICIAL_INSTAGRAM_SCOPES,
  parseBulkAccountsInput,
  parseGrantedScopes,
} from '../utils/accountEngine';

interface AccountFleetPanelProps {
  accounts: InstagramAccount[];
  selectedIds: string[];
  onToggleSelect: (id: string) => void;
  onSelectAll: (ids: string[]) => void;
  onAddAccount: (params: {
    username: string;
    password: string;
    proxyUrl: string;
    deviceModel: string;
    concurrencyLimit: number;
    authMethod: 'password' | 'sessionid' | 'session_json';
    twoFactorCode: string;
  }) => Promise<void>;
  onConnectWithInstagramOAuth: () => Promise<void>;
  onConnectWithOfficialToken: (params: {
    accessToken: string;
    grantedScopes: string[];
  }) => Promise<void>;
  onOpenMetaStudio: (section?: 'config' | 'media_publish' | 'comments_dms' | 'automation_webhooks') => void;
  onBulkImport: (entries: BulkImportParsedEntry[]) => Promise<void>;
  onOpenChallengeModal: (account: InstagramAccount) => void;
  onInspectSession: (account: InstagramAccount) => void;
  onDispatchOperation: (
    accountIds: string[],
    operationType: TaskOperationType,
    targetHandle: string
  ) => Promise<void>;
  onUpdateAccountConfig: (
    account: InstagramAccount,
    updates: { proxyUrl: string; deviceModel: string; concurrencyLimit: number }
  ) => Promise<void>;
  onDeleteAccount: (account: InstagramAccount) => Promise<void>;
}

export const AccountFleetPanel: React.FC<AccountFleetPanelProps> = ({
  accounts,
  selectedIds,
  onToggleSelect,
  onSelectAll,
  onAddAccount,
  onConnectWithInstagramOAuth,
  onConnectWithOfficialToken,
  onOpenMetaStudio,
  onBulkImport,
  onOpenChallengeModal,
  onInspectSession,
  onDispatchOperation,
  onUpdateAccountConfig,
  onDeleteAccount,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | AccountStatus>('all');
  const [providerFilter, setProviderFilter] = useState<'all' | AuthProvider>('all');
  const [activeDrawer, setActiveDrawer] = useState<
    'none' | 'official_oauth' | 'single_add' | 'bulk_import' | 'edit_config'
  >('none');
  const [editingAccount, setEditingAccount] = useState<InstagramAccount | null>(null);

  // Official Instagram OAuth / Tester Token state
  const [officialAccessToken, setOfficialAccessToken] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<string[]>(
    OFFICIAL_INSTAGRAM_SCOPES.map((s) => s.scope)
  );
  const [officialError, setOfficialError] = useState('');

  // Single add form state (Private API aiograpi)
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [proxyUrl, setProxyUrl] = useState('');
  const [deviceModel, setDeviceModel] = useState(ANDROID_DEVICE_PROFILES[1]);
  const [concurrencyLimit, setConcurrencyLimit] = useState(2);
  const [authMethod, setAuthMethod] = useState<'password' | 'sessionid' | 'session_json'>('password');
  const [formError, setFormError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Bulk import state
  const [bulkText, setBulkText] = useState('');
  const [bulkErrors, setBulkErrors] = useState<string[]>([]);

  // Bulk operation bar state
  const [bulkOperation, setBulkOperation] = useState<TaskOperationType>('sync_profile');
  const [bulkTargetHandle, setBulkTargetHandle] = useState('');

  const filteredAccounts = accounts.filter((acc) => {
    const provider = getAccountAuthProvider(acc);
    const matchesSearch =
      acc.username.toLowerCase().includes(searchQuery.toLowerCase()) ||
      acc.fullName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      acc.deviceModel.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesStatus = statusFilter === 'all' || acc.status === statusFilter;
    const matchesProvider = providerFilter === 'all' || provider === providerFilter;
    return matchesSearch && matchesStatus && matchesProvider;
  });

  const handleLaunchOAuthPopup = async () => {
    setOfficialError('');
    setIsSubmitting(true);
    try {
      await onConnectWithInstagramOAuth();
      setActiveDrawer('none');
    } catch (err: unknown) {
      setOfficialError(
        err instanceof Error ? err.message : 'Could not launch Instagram OAuth popup'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOfficialTokenSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setOfficialError('');
    if (officialAccessToken.trim().length < 15) {
      setOfficialError('Paste a valid Official Meta Instagram User Access Token.');
      return;
    }
    setIsSubmitting(true);
    try {
      await onConnectWithOfficialToken({
        accessToken: officialAccessToken.trim(),
        grantedScopes: selectedScopes,
      });
      setOfficialAccessToken('');
      setActiveDrawer('none');
    } catch (err: unknown) {
      setOfficialError(
        err instanceof Error ? err.message : 'Failed to verify Official Meta token.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSingleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    const cleanUser = username.trim().replace(/^@/, '').toLowerCase();
    if (!isValidInstagramUsername(cleanUser)) {
      setFormError('Enter a valid Instagram username (letters, digits, periods, underscores).');
      return;
    }
    if (password.trim().length < 4) {
      setFormError('Instagram password, sessionid cookie, or session JSON is required.');
      return;
    }
    setIsSubmitting(true);
    try {
      await onAddAccount({
        username: cleanUser,
        password: password.trim(),
        proxyUrl: proxyUrl.trim(),
        deviceModel,
        concurrencyLimit,
        authMethod,
        twoFactorCode: twoFactorCode.trim(),
      });
      setUsername('');
      setPassword('');
      setTwoFactorCode('');
      setActiveDrawer('none');
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Failed to authenticate account via aiograpi.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleBulkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBulkErrors([]);
    const parsed = parseBulkAccountsInput(bulkText);
    if (parsed.errors.length > 0) {
      setBulkErrors(parsed.errors);
      return;
    }
    if (parsed.entries.length === 0) {
      setBulkErrors(['No valid account entries found in input.']);
      return;
    }
    setIsSubmitting(true);
    try {
      await onBulkImport(parsed.entries);
      setActiveDrawer('none');
    } catch (err: unknown) {
      setBulkErrors([err instanceof Error ? err.message : 'Bulk import failed']);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAccount) return;
    setIsSubmitting(true);
    try {
      await onUpdateAccountConfig(editingAccount, {
        proxyUrl: proxyUrl.trim(),
        deviceModel,
        concurrencyLimit,
      });
      setEditingAccount(null);
      setActiveDrawer('none');
    } finally {
      setIsSubmitting(false);
    }
  };

  const allFilteredIds = filteredAccounts.map((a) => a.id);
  const allSelected =
    allFilteredIds.length > 0 && allFilteredIds.every((id) => selectedIds.includes(id));

  return (
    <div className="space-y-6">
      {/* Toolbar: Search, Dual Auth Provider Filter, Status Filter, and Dual Auth Actions */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1 flex-wrap">
          <div className="relative flex-1 min-w-[210px] max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              aria-label="Search Instagram accounts"
              placeholder="Search @username, provider, device..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
            />
          </div>

          {/* Dual Authentication Provider Filter */}
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
            {(
              [
                ['all', 'All Providers'],
                ['official_meta', 'Official Meta API'],
                ['aiograpi', 'Private API (aiograpi)'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setProviderFilter(val)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  providerFilter === val
                    ? 'bg-white text-slate-900 font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* iOS Segmented Status Filter */}
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
            {(
              [
                ['all', 'All States'],
                ['authorized', 'Authorized'],
                ['two_factor_required', '2FA Required'],
                ['challenge_required', 'Checkpoint'],
                ['session_expired', 'Expired'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setStatusFilter(val)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === val
                    ? 'bg-white text-slate-900'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Dual Authentication Action Buttons */}
        <div className="flex items-center gap-2.5 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={() => {
              setOfficialError('');
              setActiveDrawer(
                activeDrawer === 'official_oauth' ? 'none' : 'official_oauth'
              );
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Connect with Instagram
          </button>

          <button
            type="button"
            onClick={() => {
              setBulkErrors([]);
              setActiveDrawer(activeDrawer === 'bulk_import' ? 'none' : 'bulk_import');
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            Bulk Import
          </button>

          <button
            type="button"
            onClick={() => {
              setFormError('');
              setActiveDrawer(activeDrawer === 'single_add' ? 'none' : 'single_add');
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Account (aiograpi)
          </button>
        </div>
      </div>

      {/* Conditional Panel: Official Meta Instagram API OAuth & Development Mode Tester Connection */}
      {activeDrawer === 'official_oauth' && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-blue-600" />
                Connect with Instagram — Official Meta Graph API &amp; OAuth 2.0
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Connects Instagram Business or Creator accounts via Official Meta OAuth 2.0 or Development Mode Tester Access Token. Completely independent from Private API (<code className="font-mono">aiograpi</code>) sessions.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveDrawer('none')}
              className="text-xs text-slate-500 hover:text-slate-900 px-2 py-1"
            >
              Cancel
            </button>
          </div>

          {officialError && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between gap-3">
              <span>{officialError}</span>
              <button
                type="button"
                onClick={() => onOpenMetaStudio('config')}
                className="font-semibold underline shrink-0"
              >
                Open Meta API Configuration
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Option A: Official Instagram OAuth 2.0 Popup */}
            <div className="p-4 rounded-xl bg-[#F9FAFB] border border-slate-200 flex flex-col justify-between space-y-4">
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-900">
                  1. Official Instagram OAuth 2.0 Popup Flow
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Opens <code className="font-mono">instagram.com/oauth/authorize</code> directly in a secure popup, exchanges the authorization code for a 60-day long-lived OAuth token, and encrypts it with AES-256-GCM.
                </p>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {OFFICIAL_INSTAGRAM_SCOPES.map((s) => (
                    <span
                      key={s.scope}
                      className="text-[10px] font-mono bg-white border border-slate-200 text-slate-700 px-2 py-0.5 rounded"
                    >
                      {s.scope}
                    </span>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleLaunchOAuthPopup}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Launch Instagram OAuth Popup
                </button>
                <button
                  type="button"
                  onClick={() => onOpenMetaStudio('config')}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  Configure App ID &amp; Redirect URI
                </button>
              </div>
            </div>

            {/* Option B: Meta Development Mode Tester Access Token */}
            <form
              onSubmit={handleOfficialTokenSubmit}
              className="p-4 rounded-xl bg-[#F9FAFB] border border-slate-200 flex flex-col justify-between space-y-3"
            >
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-900">
                  2. Meta Development Mode — Instagram Tester Access Token
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Testing in Development Mode without production App Review? Paste an official User Access Token generated for an authorized Instagram Tester account in your Meta App Dashboard.
                </p>
                <div>
                  <label
                    htmlFor="fleet-official-token"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Official Instagram User Access Token
                  </label>
                  <input
                    id="fleet-official-token"
                    type="password"
                    required
                    placeholder="IGAA... or EAAG..."
                    value={officialAccessToken}
                    onChange={(e) => setOfficialAccessToken(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {isSubmitting
                    ? 'Exchanging for Long-Lived Token...'
                    : 'Connect Official Tester Token'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Conditional Panel: Single Account Add via Real aiograpi */}
      {activeDrawer === 'single_add' && (
        <form
          onSubmit={handleSingleSubmit}
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Authenticate Instagram Account via Private API (aiograpi)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Executes real asynchronous <code className="font-mono text-slate-700">aiograpi.Client</code> authentication, fetches live profile metrics, and seals <code className="font-mono text-slate-700">cl.get_settings()</code> with AES-256-GCM.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveDrawer('none')}
              className="text-xs text-slate-500 hover:text-slate-900 px-2 py-1"
            >
              Cancel
            </button>
          </div>

          {formError && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="ig-username" className="block text-xs font-medium text-slate-700 mb-1.5">
                Instagram Username
              </label>
              <input
                id="ig-username"
                type="text"
                required
                placeholder="Instagram handle (without @)"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="ig-auth-mode" className="block text-xs font-medium text-slate-700 mb-1.5">
                aiograpi Method
              </label>
              <select
                id="ig-auth-mode"
                value={authMethod}
                onChange={(e) =>
                  setAuthMethod(
                    e.target.value as 'password' | 'sessionid' | 'session_json'
                  )
                }
                className="w-full px-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value="password">cl.login(username, password)</option>
                <option value="sessionid">cl.login_by_sessionid(sessionid)</option>
                <option value="session_json">cl.set_settings(session_json)</option>
              </select>
            </div>

            <div>
              <label htmlFor="ig-password" className="block text-xs font-medium text-slate-700 mb-1.5">
                {authMethod === 'password'
                  ? 'Instagram Password'
                  : authMethod === 'sessionid'
                  ? 'Instagram sessionid Cookie'
                  : 'aiograpi Session JSON / Envelope'}
              </label>
              <input
                id="ig-password"
                type="password"
                required
                placeholder={
                  authMethod === 'password'
                    ? 'Account password'
                    : authMethod === 'sessionid'
                    ? '123456789%3AAbcDef...'
                    : '{"uuids": ..., "authorization_data": ...}'
                }
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="ig-2fa-code" className="block text-xs font-medium text-slate-700 mb-1.5">
                2FA Verification Code (Optional)
              </label>
              <input
                id="ig-2fa-code"
                type="text"
                maxLength={8}
                placeholder="6-digit TOTP or leave blank"
                value={twoFactorCode}
                onChange={(e) => setTwoFactorCode(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="ig-proxy" className="block text-xs font-medium text-slate-700 mb-1.5">
                Dedicated Client Proxy (HTTP / SOCKS5)
              </label>
              <input
                id="ig-proxy"
                type="text"
                placeholder="http://user:pass@host:port (optional)"
                value={proxyUrl}
                onChange={(e) => setProxyUrl(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label htmlFor="ig-device" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Android Hardware Profile
                </label>
                <select
                  id="ig-device"
                  value={deviceModel}
                  onChange={(e) => setDeviceModel(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                >
                  {ANDROID_DEVICE_PROFILES.map((prof) => (
                    <option key={prof} value={prof}>
                      {prof}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="ig-concurrency" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Concurrency
                </label>
                <input
                  id="ig-concurrency"
                  type="number"
                  min={1}
                  max={10}
                  value={concurrencyLimit}
                  onChange={(e) => setConcurrencyLimit(Number(e.target.value) || 1)}
                  className="w-full px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setActiveDrawer('none')}
              className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors"
            >
              {isSubmitting ? 'Running aiograpi Login...' : 'Authenticate & Encrypt Session'}
            </button>
          </div>
        </form>
      )}

      {/* Conditional Panel: Bulk Account Import */}
      {activeDrawer === 'bulk_import' && (
        <form
          onSubmit={handleBulkSubmit}
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Bulk Account &amp; Proxy Fleet Import
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Paste delimited lines (username:password_or_sessionid:proxyUrl:deviceModel) or a JSON array of account objects.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveDrawer('none')}
              className="text-xs text-slate-500 hover:text-slate-900 px-2 py-1"
            >
              Cancel
            </button>
          </div>

          {bulkErrors.length > 0 && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 space-y-1">
              {bulkErrors.map((err, i) => (
                <div key={i}>{err}</div>
              ))}
            </div>
          )}

          <div>
            <label htmlFor="bulk-accounts-textarea" className="block text-xs font-medium text-slate-700 mb-1.5">
              Account Batch Payload
            </label>
            <textarea
              id="bulk-accounts-textarea"
              rows={5}
              placeholder="username:password:http://proxy:port:DeviceModel"
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              className="w-full p-3 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-xs text-slate-500">
              Each imported account authenticates through an isolated aiograpi.Client instance and stores an AES-256-GCM session envelope.
            </span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setActiveDrawer('none')}
                className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors"
              >
                {isSubmitting ? 'Authenticating Fleet...' : 'Execute Bulk Import'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Conditional Panel: Edit Client Isolation Config */}
      {activeDrawer === 'edit_config' && editingAccount && (
        <form
          onSubmit={handleSaveConfig}
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Isolated Client Settings — @{editingAccount.username}
              </h3>
              <p className="text-xs text-slate-500">
                Configure dedicated proxy binding, device fingerprint, and per-account concurrency semaphore.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setEditingAccount(null);
                setActiveDrawer('none');
              }}
              className="text-xs text-slate-500 hover:text-slate-900"
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="edit-proxy" className="block text-xs font-medium text-slate-700 mb-1.5">
                Dedicated Proxy Endpoint
              </label>
              <input
                id="edit-proxy"
                type="text"
                value={proxyUrl}
                onChange={(e) => setProxyUrl(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="edit-device" className="block text-xs font-medium text-slate-700 mb-1.5">
                Client Profile
              </label>
              <select
                id="edit-device"
                value={deviceModel}
                onChange={(e) => setDeviceModel(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
              >
                {ANDROID_DEVICE_PROFILES.map((prof) => (
                  <option key={prof} value={prof}>
                    {prof}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="edit-concurrency" className="block text-xs font-medium text-slate-700 mb-1.5">
                Max Concurrent Tasks (1–10)
              </label>
              <input
                id="edit-concurrency"
                type="number"
                min={1}
                max={10}
                value={concurrencyLimit}
                onChange={(e) => setConcurrencyLimit(Number(e.target.value) || 1)}
                className="w-full px-3 py-2 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
              />
            </div>
          </div>

          <div className="flex justify-end gap-3">
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800"
            >
              Save Client Configuration
            </button>
          </div>
        </form>
      )}

      {/* Bulk Operation Action Bar when accounts are selected */}
      {selectedIds.length > 0 && (
        <div className="bg-white border border-blue-200 rounded-xl p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="flex items-center gap-3">
            <Layers className="w-4 h-4 text-blue-600 shrink-0" />
            <div className="text-xs text-slate-900">
              <span className="font-semibold tabular-nums">{selectedIds.length}</span> accounts selected for unified
              async execution (Official Meta Graph API prioritized where connected)
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Select bulk operation type"
              value={bulkOperation}
              onChange={(e) => setBulkOperation(e.target.value as TaskOperationType)}
              className="px-3 py-1.5 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900"
            >
              <option value="sync_profile">Sync Profile &amp; Metrics</option>
              <option value="validate_session">Validate Token / Session</option>
              <option value="refresh_token">Refresh Long-Lived OAuth Token (Official API)</option>
              <option value="fetch_insights">Fetch Account &amp; Content Insights</option>
              <option value="publish_media">Publish Feed / Reel Media</option>
              <option value="reply_comment">Official Comment Reply (comment_id|text)</option>
              <option value="send_dm">Send Official Direct Message (igsid|text)</option>
              <option value="warm_session">Timeline Session Keep-Alive (aiograpi)</option>
              <option value="update_bio">Update Biography / Link (aiograpi)</option>
              <option value="follow_target">Authorized Target Follow (aiograpi)</option>
            </select>

            <input
              type="text"
              aria-label="Bulk operation parameter or target handle"
              placeholder="Target handle or payload..."
              value={bulkTargetHandle}
              onChange={(e) => setBulkTargetHandle(e.target.value)}
              className="px-3 py-1.5 text-xs font-mono bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900 w-48"
            />

            <button
              type="button"
              onClick={() => onDispatchOperation(selectedIds, bulkOperation, bulkTargetHandle)}
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
            >
              Queue Bulk Task ({selectedIds.length})
            </button>

            <button
              type="button"
              onClick={() => onSelectAll([])}
              className="px-2.5 py-1.5 text-xs text-slate-500 hover:text-slate-900"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {/* High-Density iOS White Data Grid */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F9FAFB] text-[11px] font-semibold text-slate-500">
                <th className="py-3 pl-4 pr-2 w-9">
                  <input
                    type="checkbox"
                    aria-label="Select all visible Instagram accounts"
                    checked={allSelected}
                    onChange={() =>
                      onSelectAll(allSelected ? [] : allFilteredIds)
                    }
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                </th>
                <th className="py-3 px-3">Account &amp; Profile</th>
                <th className="py-3 px-3">Auth Provider</th>
                <th className="py-3 px-3">Token / Session State</th>
                <th className="py-3 px-3 text-right">Followers</th>
                <th className="py-3 px-3 text-right">Following</th>
                <th className="py-3 px-3 text-right">Posts</th>
                <th className="py-3 px-3">Permissions / Isolated Client</th>
                <th className="py-3 px-3 text-right">Rate Budget</th>
                <th className="py-3 pl-3 pr-4 text-right">Operations</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {filteredAccounts.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 text-center text-slate-500">
                    No Instagram accounts match the current filter. Click &ldquo;Connect with Instagram&rdquo; for Official Meta OAuth 2.0 or &ldquo;Add Account (aiograpi)&rdquo; for Private API sessions.
                  </td>
                </tr>
              ) : (
                filteredAccounts.map((acc) => {
                  const provider = getAccountAuthProvider(acc);
                  const isOfficial = provider === 'official_meta';
                  const scopes = parseGrantedScopes(acc);
                  const statusMeta = getAccountStatusMeta(acc.status);
                  const expMeta = evaluateSessionExpiration(acc.sessionValidUntil);
                  const isSelected = selectedIds.includes(acc.id);

                  return (
                    <tr
                      key={acc.id}
                      className={`transition-colors ${
                        isSelected ? 'bg-blue-50/40' : 'hover:bg-slate-50/80'
                      }`}
                    >
                      <td className="py-3 pl-4 pr-2 align-middle">
                        <input
                          type="checkbox"
                          aria-label={`Select @${acc.username}`}
                          checked={isSelected}
                          onChange={() => onToggleSelect(acc.id)}
                          className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                        />
                      </td>

                      {/* Account & Profile Picture */}
                      <td className="py-3 px-3 align-middle">
                        <div className="flex items-center gap-3">
                          <img
                            src={acc.avatarUrl || buildAccountAvatarDataUri(acc.username)}
                            alt={`@${acc.username} avatar`}
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              const fallback = buildAccountAvatarDataUri(acc.username);
                              if (e.currentTarget.src !== fallback) {
                                e.currentTarget.src = fallback;
                              }
                            }}
                            className="w-9 h-9 rounded-lg object-cover border border-slate-200 shrink-0 bg-slate-100"
                          />
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 truncate">
                              @{acc.username}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">
                              {acc.fullName}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Explicit Auth Provider Label (Official API vs Private API) */}
                      <td className="py-3 px-3 align-middle">
                        {isOfficial ? (
                          <div className="space-y-0.5">
                            <div className="inline-flex items-center gap-1.5 font-semibold text-blue-700">
                              <ShieldCheck className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                              <span>Official Meta API</span>
                            </div>
                            <div className="text-[11px] text-slate-500 font-mono">
                              OAuth 2.0 · {acc.accountType || 'BUSINESS'}
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-0.5">
                            <div className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
                              <Terminal className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                              <span>Private API (aiograpi)</span>
                            </div>
                            <div className="text-[11px] text-slate-500 font-mono">
                              Isolated Android Client
                            </div>
                          </div>
                        )}
                      </td>

                      {/* Unboxed Metadata Status + Expiration */}
                      <td className="py-3 px-3 align-middle">
                        <div className="flex items-center gap-1.5 font-medium">
                          {statusMeta.tone === 'emerald' && (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          )}
                          {statusMeta.tone === 'amber' && (
                            <KeyRound className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          )}
                          {statusMeta.tone === 'crimson' && (
                            <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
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
                        <div className="text-[11px] text-slate-500 mt-0.5 font-mono tabular-nums">
                          <span>{isOfficial ? 'Long-Lived OAuth' : 'AES-256-GCM'}</span>
                          <span aria-hidden="true"> · </span>
                          <span className={expMeta.isExpired ? 'text-red-600 font-semibold' : ''}>
                            {expMeta.label}
                          </span>
                        </div>
                      </td>

                      {/* Followers / Following / Posts */}
                      <td className="py-3 px-3 align-middle text-right font-mono tabular-nums text-slate-900">
                        {acc.followers.toLocaleString()}
                      </td>
                      <td className="py-3 px-3 align-middle text-right font-mono tabular-nums text-slate-600">
                        {acc.following.toLocaleString()}
                      </td>
                      <td className="py-3 px-3 align-middle text-right font-mono tabular-nums text-slate-600">
                        {acc.postsCount.toLocaleString()}
                      </td>

                      {/* Granted Official Permissions OR Isolated Client & Proxy */}
                      <td className="py-3 px-3 align-middle">
                        {isOfficial ? (
                          <div>
                            <div className="text-slate-800 font-medium">
                              {scopes.length} Official Permissions Granted
                            </div>
                            <div
                              className="text-[11px] text-slate-500 font-mono truncate max-w-[230px]"
                              title={scopes.join(', ')}
                            >
                              {scopes.join(', ')}
                            </div>
                          </div>
                        ) : (
                          <div>
                            <div className="text-slate-800 truncate max-w-[230px]" title={acc.deviceModel}>
                              {acc.deviceModel}
                            </div>
                            <div className="text-[11px] text-slate-500 font-mono truncate max-w-[230px]">
                              <span>{acc.proxyUrl || 'Direct / No Proxy'}</span>
                              <span aria-hidden="true"> · </span>
                              <span>Max {acc.concurrencyLimit}x</span>
                            </div>
                          </div>
                        )}
                      </td>

                      {/* Rate Limit Budget */}
                      <td className="py-3 px-3 align-middle text-right">
                        <div className="font-mono tabular-nums font-medium text-slate-900">
                          {acc.rateLimitRemaining} / 200 req/hr
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Synced {new Date(acc.lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </div>
                      </td>

                      {/* Row Actions */}
                      <td className="py-3 pl-3 pr-4 align-middle text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {!isOfficial &&
                            (acc.status === 'two_factor_required' ||
                              acc.status === 'challenge_required' ||
                              acc.status === 'session_expired') && (
                              <button
                                type="button"
                                onClick={() => onOpenChallengeModal(acc)}
                                className="px-2.5 py-1 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-md hover:bg-amber-100 transition-colors whitespace-nowrap"
                              >
                                Resolve {acc.status === 'two_factor_required' ? '2FA' : 'Auth'}
                              </button>
                            )}

                          {isOfficial && (
                            <button
                              type="button"
                              onClick={() => onOpenMetaStudio('media_publish')}
                              className="px-2.5 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors whitespace-nowrap"
                            >
                              Meta Studio
                            </button>
                          )}

                          <button
                            type="button"
                            aria-label={`Sync @${acc.username}`}
                            title={formatOperationLabel('sync_profile')}
                            onClick={() => onDispatchOperation([acc.id], 'sync_profile', `@${acc.username}`)}
                            className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            aria-label={`Session Vault for @${acc.username}`}
                            title="Inspect Encrypted Token / Session"
                            onClick={() => onInspectSession(acc)}
                            className="p-1.5 text-slate-600 hover:text-blue-600 hover:bg-blue-50 rounded-md transition-colors"
                          >
                            <Lock className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            aria-label={`Configure client for @${acc.username}`}
                            title="Configure Isolated Proxy & Concurrency"
                            onClick={() => {
                              setEditingAccount(acc);
                              setProxyUrl(acc.proxyUrl);
                              setDeviceModel(acc.deviceModel);
                              setConcurrencyLimit(acc.concurrencyLimit);
                              setActiveDrawer('edit_config');
                            }}
                            className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
                          >
                            <Sliders className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            aria-label={`Delete @${acc.username}`}
                            title="Delete Account & Session"
                            onClick={() => onDeleteAccount(acc)}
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
    </div>
  );
};
