import React, { useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileJson,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import { InstagramAccount } from '../types';
import {
  evaluateSessionExpiration,
  getAccountAuthProvider,
  getAccountStatusMeta,
  OFFICIAL_INSTAGRAM_SCOPES,
  parseGrantedScopes,
} from '../utils/accountEngine';

interface SessionVaultPanelProps {
  accounts: InstagramAccount[];
  focusedAccount: InstagramAccount | null;
  onSelectAccount: (account: InstagramAccount) => void;
  onValidateSession: (account: InstagramAccount) => Promise<{
    valid: boolean;
    provider?: string;
    dsUserId?: string;
    androidDeviceId?: string;
    userAgent?: string;
    decryptedPreview?: unknown;
    error?: string;
  }>;
  onRefreshOfficialToken: (account: InstagramAccount) => Promise<void>;
  onReconnectOfficialOAuth: () => Promise<void>;
  onImportSessionJson: (account: InstagramAccount, rawJson: string) => Promise<void>;
  onExportSessionJson: (account: InstagramAccount) => Promise<string>;
  onPurgeSession: (account: InstagramAccount) => Promise<void>;
}

export const SessionVaultPanel: React.FC<SessionVaultPanelProps> = ({
  accounts,
  focusedAccount,
  onSelectAccount,
  onValidateSession,
  onRefreshOfficialToken,
  onReconnectOfficialOAuth,
  onImportSessionJson,
  onExportSessionJson,
  onPurgeSession,
}) => {
  const activeAccount = focusedAccount || accounts[0] || null;
  const [validationResult, setValidationResult] = useState<{
    valid: boolean;
    provider?: string;
    dsUserId?: string;
    androidDeviceId?: string;
    userAgent?: string;
    decryptedPreview?: unknown;
    error?: string;
  } | null>(null);
  const [exportedJson, setExportedJson] = useState('');
  const [importJsonInput, setImportJsonInput] = useState('');
  const [showImportForm, setShowImportForm] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  const handleRunValidation = async (acc: InstagramAccount) => {
    setIsBusy(true);
    setStatusMessage('');
    try {
      const res = await onValidateSession(acc);
      setValidationResult(res);
      setStatusMessage(
        res.valid
          ? `Cryptographic integrity verified for @${acc.username} (${
              res.provider === 'official_meta' ? 'Official Meta OAuth Token' : 'aiograpi Session'
            } · ID: ${res.dsUserId}).`
          : `Validation failed: ${res.error}`
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleRunRefreshOAuth = async (acc: InstagramAccount) => {
    setIsBusy(true);
    setStatusMessage('');
    try {
      await onRefreshOfficialToken(acc);
      setStatusMessage(
        `Refreshed 60-day long-lived Official Meta OAuth token for @${acc.username} and re-encrypted in vault.`
      );
    } catch (err: unknown) {
      setStatusMessage(
        err instanceof Error ? err.message : 'OAuth token refresh failed.'
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleRunExport = async (acc: InstagramAccount) => {
    setIsBusy(true);
    setStatusMessage('');
    try {
      const jsonStr = await onExportSessionJson(acc);
      setExportedJson(jsonStr);
      setStatusMessage(`Decrypted JSON payload ready for @${acc.username}.`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleDownloadExport = (acc: InstagramAccount, content: string) => {
    const blob = new Blob([content], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${acc.username}_instapulse_session.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleRunImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAccount || !importJsonInput.trim()) return;
    setIsBusy(true);
    setStatusMessage('');
    try {
      await onImportSessionJson(activeAccount, importJsonInput.trim());
      setImportJsonInput('');
      setShowImportForm(false);
      setStatusMessage(`Imported and re-encrypted session/token for @${activeAccount.username}.`);
    } catch (err: unknown) {
      setStatusMessage(err instanceof Error ? err.message : 'Session import failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const isOfficialActive = activeAccount
    ? getAccountAuthProvider(activeAccount) === 'official_meta'
    : false;
  const activeScopes = activeAccount ? parseGrantedScopes(activeAccount) : [];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
      {/* Left Account Selector List */}
      <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
        <div className="p-4 border-b border-slate-200 bg-[#F9FAFB]">
          <h3 className="text-sm font-semibold text-slate-900">
            Encrypted Token &amp; Session Vault
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Select an account to inspect, refresh, import, export, or revoke its AES-256-GCM OAuth token or aiograpi session.
          </p>
        </div>

        <div className="divide-y divide-slate-200 overflow-y-auto max-h-[540px]">
          {accounts.length === 0 ? (
            <div className="p-6 text-xs text-slate-500 text-center">
              No accounts in vault.
            </div>
          ) : (
            accounts.map((acc) => {
              const isSelected = activeAccount?.id === acc.id;
              const exp = evaluateSessionExpiration(acc.sessionValidUntil);
              const meta = getAccountStatusMeta(acc.status);
              const provider = getAccountAuthProvider(acc);

              return (
                <button
                  key={acc.id}
                  type="button"
                  onClick={() => {
                    onSelectAccount(acc);
                    setValidationResult(null);
                    setExportedJson('');
                    setStatusMessage('');
                  }}
                  className={`w-full text-left p-4 transition-colors flex items-center justify-between gap-3 ${
                    isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <img
                      src={acc.avatarUrl}
                      alt={`@${acc.username}`}
                      referrerPolicy="no-referrer"
                      className="w-8 h-8 rounded-lg border border-slate-200 shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-slate-900 truncate">
                          @{acc.username}
                        </span>
                        <span className="text-[10px] font-mono text-slate-500">
                          [{provider === 'official_meta' ? 'Official API' : 'aiograpi'}]
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        <span>{meta.label}</span>
                        <span aria-hidden="true"> · </span>
                        <span className="font-mono tabular-nums">{exp.label}</span>
                      </div>
                    </div>
                  </div>
                  <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Session Cryptographic Inspector & Controls */}
      <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between space-y-6">
        {!activeAccount ? (
          <div className="py-16 text-center text-xs text-slate-500">
            Select an Instagram account from the left panel to manage its encrypted token or session.
          </div>
        ) : (
          <>
            <div className="space-y-5">
              {/* Header & Action Controls */}
              <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4 border-b border-slate-200 pb-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base font-semibold text-slate-900 whitespace-nowrap">
                      @{activeAccount.username}
                    </h3>
                    <span className="text-xs text-slate-400" aria-hidden="true">
                      ·
                    </span>
                    {isOfficialActive ? (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700">
                        <ShieldCheck className="w-3.5 h-3.5" />
                        Official Meta OAuth 2.0 ({activeAccount.accountType || 'BUSINESS'})
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs font-mono text-slate-600 truncate">
                        <Terminal className="w-3.5 h-3.5" />
                        {activeAccount.deviceModel}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                    Expires: {new Date(activeAccount.sessionValidUntil).toUTCString()}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleRunValidation(activeAccount)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Validate {isOfficialActive ? 'OAuth Token' : 'Session'}
                  </button>

                  {isOfficialActive && (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleRunRefreshOAuth(activeAccount)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                      >
                        <RefreshCw className="w-3.5 h-3.5 text-blue-600" />
                        Refresh 60d Token
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={onReconnectOfficialOAuth}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                      >
                        Reconnect OAuth
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => setShowImportForm(!showImportForm)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Import
                  </button>

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleRunExport(activeAccount)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export JSON
                  </button>

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onPurgeSession(activeAccount)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Revoke
                  </button>
                </div>
              </div>

              {statusMessage && (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-800 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0" />
                  <span>{statusMessage}</span>
                </div>
              )}

              {/* Granted Official Permissions Inspector (for Official Meta API accounts) */}
              {isOfficialActive && (
                <div className="p-4 rounded-xl bg-[#F9FAFB] border border-slate-200 space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-900">
                      Granted Official Meta Instagram Permissions ({activeScopes.length})
                    </span>
                    <span className="font-mono text-[11px] text-emerald-700">
                      IG User ID: {activeAccount.igUserId || 'Authorized'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {OFFICIAL_INSTAGRAM_SCOPES.map((s) => {
                      const hasScope = activeScopes.includes(s.scope);
                      return (
                        <div
                          key={s.scope}
                          className={`p-2.5 rounded-lg border text-xs flex items-center justify-between ${
                            hasScope
                              ? 'bg-white border-emerald-200 text-slate-900'
                              : 'bg-slate-100 border-slate-200 text-slate-400'
                          }`}
                        >
                          <span className="font-mono text-[11px] truncate">{s.scope}</span>
                          <span
                            className={`text-[10px] font-semibold ${
                              hasScope ? 'text-emerald-700' : 'text-slate-400'
                            }`}
                          >
                            {hasScope ? 'GRANTED' : 'NOT GRANTED'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Session Import Drawer */}
              {showImportForm && (
                <form
                  onSubmit={handleRunImport}
                  className="p-4 rounded-xl bg-[#F9FAFB] border border-slate-200 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="session-json-import"
                      className="text-xs font-semibold text-slate-900"
                    >
                      Paste aiograpi cl.get_settings() JSON, Official OAuth JSON, or v1:aes256gcm Envelope
                    </label>
                  </div>
                  <textarea
                    id="session-json-import"
                    rows={5}
                    required
                    placeholder='{"uuids": {...}, "authorization_data": {"ds_user_id": "...", "sessionid": "..."}}'
                    value={importJsonInput}
                    onChange={(e) => setImportJsonInput(e.target.value)}
                    className="w-full p-3 text-xs font-mono bg-white border border-slate-200 rounded-lg text-slate-900"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowImportForm(false)}
                      className="px-3 py-1.5 text-xs text-slate-600"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={isBusy}
                      className="px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800"
                    >
                      Encrypt &amp; Save to Vault
                    </button>
                  </div>
                </form>
              )}

              {/* Stored AES-256-GCM Ciphertext Envelope */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-slate-500" />
                    Persisted AES-256-GCM Ciphertext Envelope (At-Rest in Database)
                  </span>
                  <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                    {activeAccount.encryptedSession.length} bytes
                  </span>
                </div>
                <div className="p-3 bg-[#F9FAFB] border border-slate-200 rounded-lg font-mono text-[11px] text-slate-700 break-all max-h-28 overflow-y-auto">
                  {activeAccount.encryptedSession}
                </div>
              </div>

              {/* Validation Output Preview */}
              {validationResult && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                    <RefreshCw className="w-3.5 h-3.5 text-emerald-600" />
                    Verified Decrypted Metadata &amp; Fingerprint
                  </div>
                  <pre className="p-3 bg-[#F9FAFB] border border-slate-200 rounded-lg font-mono text-[11px] text-slate-800 overflow-x-auto max-h-48">
                    {JSON.stringify(validationResult.decryptedPreview, null, 2)}
                  </pre>
                </div>
              )}

              {/* Exported Portable JSON */}
              {exportedJson && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                      <FileJson className="w-3.5 h-3.5 text-blue-600" />
                      Portable Decrypted JSON Payload
                    </span>
                    <button
                      type="button"
                      onClick={() => handleDownloadExport(activeAccount, exportedJson)}
                      className="text-xs font-medium text-blue-600 hover:underline"
                    >
                      Download .json File
                    </button>
                  </div>
                  <pre className="p-3 bg-[#F9FAFB] border border-slate-200 rounded-lg font-mono text-[11px] text-slate-800 overflow-x-auto max-h-48">
                    {exportedJson}
                  </pre>
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-slate-200 flex items-center justify-between text-[11px] text-slate-500">
              <span>Cipher: AES-256-GCM · AAD: instapulse-aiograpi-v1</span>
              <span>Zero plaintext tokens or session cookies stored in browser storage</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
