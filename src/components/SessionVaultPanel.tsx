import React, { useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileJson,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { InstagramAccount, OAuthFlow } from '../types';
import {
  evaluateSessionExpiration,
  getAccountOAuthFlow,
  getAccountStatusMeta,
  OFFICIAL_FACEBOOK_SCOPES,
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
  onReconnectOfficialOAuth: (flow: OAuthFlow) => Promise<void>;
  onImportSessionJson: (
    account: InstagramAccount,
    rawJson: string
  ) => Promise<void>;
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
          ? `AES-256-GCM authentication tag verified for @${acc.username}.`
          : `Token validation failed: ${res.error}`
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleRefreshLongLivedToken = async (acc: InstagramAccount) => {
    setIsBusy(true);
    setStatusMessage('');
    try {
      await onRefreshOfficialToken(acc);
      setStatusMessage(
        `Refreshed 60-day long-lived Official Meta OAuth token for @${acc.username}.`
      );
    } catch (err: unknown) {
      setStatusMessage(
        err instanceof Error ? err.message : 'Official token refresh failed.'
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleExport = async (acc: InstagramAccount) => {
    setIsBusy(true);
    setStatusMessage('');
    try {
      const json = await onExportSessionJson(acc);
      setExportedJson(json);
      setStatusMessage(
        `Decrypted Official Meta OAuth token payload for @${acc.username}.`
      );
    } catch (err: unknown) {
      setStatusMessage(
        err instanceof Error ? err.message : 'Failed to export token JSON.'
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAccount || !importJsonInput.trim()) return;
    setIsBusy(true);
    setStatusMessage('');
    try {
      await onImportSessionJson(activeAccount, importJsonInput);
      setImportJsonInput('');
      setShowImportForm(false);
      setStatusMessage(
        `Imported and re-encrypted Official Meta OAuth token JSON for @${activeAccount.username}.`
      );
    } catch (err: unknown) {
      setStatusMessage(
        err instanceof Error ? err.message : 'Invalid token JSON format.'
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleDownloadJsonFile = () => {
    if (!activeAccount || !exportedJson) return;
    const blob = new Blob([exportedJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${activeAccount.username}_meta_oauth_token.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const grantedScopes = activeAccount ? parseGrantedScopes(activeAccount) : [];
  const activeFlow = activeAccount ? getAccountOAuthFlow(activeAccount) : 'instagram_login';
  const scopeDefinitions =
    activeFlow === 'facebook_login'
      ? OFFICIAL_FACEBOOK_SCOPES
      : OFFICIAL_INSTAGRAM_SCOPES;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left Column: Account Token Selector */}
      <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
        <div className="px-4 py-3.5 border-b border-slate-200 bg-[#F8FAFC] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-slate-700" />
            <h3 className="text-xs font-semibold text-slate-900">
              Encrypted Token Vault
            </h3>
          </div>
          <span className="text-[11px] font-mono text-slate-500">
            AES-256-GCM
          </span>
        </div>

        <div className="divide-y divide-slate-200 max-h-[540px] overflow-y-auto">
          {accounts.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No encrypted Official Meta OAuth tokens stored yet.
            </div>
          ) : (
            accounts.map((acc) => {
              const exp = evaluateSessionExpiration(acc.sessionValidUntil);
              const isSelected = activeAccount?.id === acc.id;
              const flow = getAccountOAuthFlow(acc);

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
                  className={`w-full text-left px-4 py-3.5 transition-colors flex items-center justify-between gap-3 ${
                    isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 truncate">
                      @{acc.username}{' '}
                      <span className="font-normal text-slate-500">
                        · {flow === 'facebook_login' ? 'FB Login' : 'IG Login'}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                      {acc.encryptedSession.slice(0, 28)}...
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div
                      className={`text-[11px] font-mono font-medium ${
                        exp.isExpired
                          ? 'text-red-600'
                          : exp.isExpiringSoon
                          ? 'text-amber-600'
                          : 'text-emerald-700'
                      }`}
                    >
                      {exp.label}
                    </div>
                    <div className="text-[10px] text-slate-400">{acc.status}</div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Column: Inspector */}
      <div className="lg:col-span-8 space-y-6">
        {!activeAccount ? (
          <div className="bg-white border border-slate-200 rounded-xl p-12 text-center text-xs text-slate-500">
            Select an account from the vault list to inspect, refresh, export, or rotate its AES-256-GCM encrypted OAuth 2.0 token.
          </div>
        ) : (
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900 font-display">
                  @{activeAccount.username}
                </h3>
                <div className="text-xs text-slate-500 mt-1">
                  <span>
                    {activeFlow === 'facebook_login'
                      ? 'Facebook Login OAuth 2.0'
                      : 'Instagram Login OAuth 2.0'}
                  </span>
                  <span aria-hidden="true"> · </span>
                  <span>{activeAccount.accountType || 'BUSINESS'}</span>
                  <span aria-hidden="true"> · </span>
                  <span>{getAccountStatusMeta(activeAccount.status).label}</span>
                  {activeAccount.fbPageId && (
                    <>
                      <span aria-hidden="true"> · </span>
                      <span className="font-mono">Page {activeAccount.fbPageId}</span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleRunValidation(activeAccount)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 whitespace-nowrap"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                  Verify GCM Tag
                </button>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleRefreshLongLivedToken(activeAccount)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Refresh 60-Day Token
                </button>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onReconnectOfficialOAuth(activeFlow)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 whitespace-nowrap"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  Reconnect OAuth
                </button>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleExport(activeAccount)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 whitespace-nowrap"
                >
                  <FileJson className="w-3.5 h-3.5 text-blue-600" />
                  Export JSON
                </button>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setShowImportForm(!showImportForm)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Import JSON
                </button>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onPurgeSession(activeAccount)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Invalidate
                </button>
              </div>
            </div>

            {statusMessage && (
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-800 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0" />
                <span>{statusMessage}</span>
              </div>
            )}

            {/* Permissions List */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-slate-900">
                  Granted Meta OAuth Scopes
                </h4>
                <span className="text-[11px] font-mono text-slate-500">
                  IG ID {activeAccount.igUserId || 'Linked'}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {scopeDefinitions.map((item) => {
                  const isGranted = grantedScopes.includes(item.scope);
                  return (
                    <div
                      key={item.scope}
                      className={`p-2.5 rounded-lg border text-xs flex items-start justify-between gap-2 ${
                        isGranted
                          ? 'bg-[#F8FAFC] border-emerald-200 text-slate-900'
                          : 'bg-slate-50 border-slate-200 text-slate-400'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-[11px] font-semibold truncate">
                          {item.scope}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {item.label}
                        </div>
                      </div>
                      <span
                        className={`text-[10px] font-mono font-semibold shrink-0 ${
                          isGranted ? 'text-emerald-700' : 'text-slate-400'
                        }`}
                      >
                        {isGranted ? 'Granted' : 'Missing'}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Envelope Details */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-200">
              <div>
                <div className="text-[11px] text-slate-500 font-medium">Cipher Suite</div>
                <div className="text-xs font-mono font-semibold text-slate-900 mt-1">
                  AES-256-GCM (96-bit IV)
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 font-medium">Token Expiry</div>
                <div className="text-xs font-mono font-semibold text-slate-900 mt-1">
                  {activeAccount.sessionValidUntil.slice(0, 19).replace('T', ' ')} UTC
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 font-medium">Graph Endpoint</div>
                <div className="text-xs font-mono font-semibold text-slate-900 mt-1 truncate">
                  {activeAccount.deviceModel}
                </div>
              </div>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-700 mb-1.5">
                Stored Encrypted Ciphertext Envelope
              </div>
              <div className="p-3 rounded-lg bg-slate-900 text-slate-100 font-mono text-[11px] break-all leading-relaxed">
                {activeAccount.encryptedSession}
              </div>
            </div>

            {validationResult && (
              <div className="pt-4 border-t border-slate-200 space-y-2">
                <div className="text-xs font-semibold text-slate-900">
                  Cryptographic Verification Result
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono">
                  <div>
                    <span className="text-slate-500">Auth Tag:</span>{' '}
                    <span
                      className={
                        validationResult.valid
                          ? 'text-emerald-700 font-semibold'
                          : 'text-red-600 font-semibold'
                      }
                    >
                      {validationResult.valid ? 'VERIFIED' : 'FAILED'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">IG User ID:</span>{' '}
                    <span className="text-slate-900">
                      {validationResult.dsUserId || 'N/A'}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {showImportForm && (
              <form
                onSubmit={handleImportSubmit}
                className="pt-4 border-t border-slate-200 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="vault-import-json"
                    className="text-xs font-semibold text-slate-900"
                  >
                    Import Official Meta OAuth Token JSON Payload
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowImportForm(false)}
                    className="text-xs text-slate-500 hover:text-slate-800"
                  >
                    Cancel
                  </button>
                </div>
                <textarea
                  id="vault-import-json"
                  rows={5}
                  required
                  value={importJsonInput}
                  onChange={(e) => setImportJsonInput(e.target.value)}
                  placeholder='{"provider": "official_meta", "oauth_flow": "instagram_login", "access_token": "IGAA...", "ig_user_id": "178414..."}'
                  className="w-full p-3 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
                />
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={isBusy}
                    className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700"
                  >
                    Encrypt & Save
                  </button>
                </div>
              </form>
            )}

            {exportedJson && (
              <div className="space-y-2 pt-2 border-t border-slate-200">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">
                    Decrypted OAuth Token Payload
                  </span>
                  <button
                    type="button"
                    onClick={handleDownloadJsonFile}
                    className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download .json
                  </button>
                </div>
                <pre className="p-4 rounded-xl bg-slate-900 text-emerald-300 font-mono text-[11px] overflow-x-auto max-h-72">
                  {exportedJson}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
