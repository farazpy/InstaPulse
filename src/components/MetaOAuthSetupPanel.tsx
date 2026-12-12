import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  ShieldCheck,
} from 'lucide-react';
import { MetaApiConfig, OAuthFlow } from '../types';
import {
  OFFICIAL_FACEBOOK_SCOPES,
  OFFICIAL_INSTAGRAM_SCOPES,
} from '../utils/accountEngine';

interface MetaOAuthSetupPanelProps {
  onConnectWithOAuth: (flow: OAuthFlow) => Promise<void>;
  onConnectWithOfficialToken: (params: {
    accessToken: string;
    oauthFlow?: OAuthFlow;
    grantedScopes: string[];
  }) => Promise<void>;
}

const RUNTIME_DEV_ORIGIN =
  'https://ais-dev-6yslau4ekgbw2ht2qhniej-384474894487.asia-east1.run.app';
const RUNTIME_SHARED_ORIGIN =
  'https://ais-pre-6yslau4ekgbw2ht2qhniej-384474894487.asia-east1.run.app';

export const MetaOAuthSetupPanel: React.FC<MetaOAuthSetupPanelProps> = ({
  onConnectWithOAuth,
  onConnectWithOfficialToken,
}) => {
  const [config, setConfig] = useState<MetaApiConfig>({
    appId: '',
    hasAppSecret: false,
    appSecretMasked: '',
    fbAppId: '',
    hasFbAppSecret: false,
    fbAppSecretMasked: '',
    redirectUri: `${RUNTIME_DEV_ORIGIN}/auth/instagram/callback`,
    fbRedirectUri: `${RUNTIME_DEV_ORIGIN}/auth/facebook/callback`,
    webhookCallbackUrl: `${RUNTIME_DEV_ORIGIN}/api/webhooks/instagram`,
    webhookVerifyToken: 'instapulse_meta_verify_2026',
    apiVersion: 'v22.0',
    appMode: 'development',
    oauthHost: 'instagram_login',
    scopes: OFFICIAL_INSTAGRAM_SCOPES.map((s) => s.scope),
    fbScopes: OFFICIAL_FACEBOOK_SCOPES.map((s) => s.scope),
  });

  const [appSecretInput, setAppSecretInput] = useState('');
  const [fbAppSecretInput, setFbAppSecretInput] = useState('');
  const [testerTokenInput, setTesterTokenInput] = useState('');
  const [testerFlow, setTesterFlow] = useState<OAuthFlow>('instagram_login');
  const [scopeTab, setScopeTab] = useState<OAuthFlow>('instagram_login');

  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [testChecks, setTestChecks] = useState<
    Array<{ name: string; passed: boolean; detail: string }>
  >([]);
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [isConnectingToken, setIsConnectingToken] = useState(false);
  const [copiedField, setCopiedField] = useState('');

  const fetchBackendConfig = useCallback(async () => {
    try {
      const resp = await fetch('/api/meta/config');
      if (resp.ok) {
        const data = await resp.json();
        setConfig((prev) => ({ ...prev, ...data }));
      }
    } catch {
      // ignore initial load error
    }
  }, []);

  useEffect(() => {
    fetchBackendConfig();
  }, [fetchBackendConfig]);

  const handleCopy = (key: string, value: string) => {
    navigator.clipboard.writeText(value);
    setCopiedField(key);
    setTimeout(() => setCopiedField(''), 1800);
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setStatusMsg('');
    setErrorMsg('');
    try {
      const resp = await fetch('/api/meta/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: config.appId,
          appSecret: appSecretInput,
          fbAppId: config.fbAppId,
          fbAppSecret: fbAppSecretInput,
          redirectUri: config.redirectUri,
          fbRedirectUri: config.fbRedirectUri,
          webhookCallbackUrl: config.webhookCallbackUrl,
          webhookVerifyToken: config.webhookVerifyToken,
          apiVersion: config.apiVersion,
          appMode: config.appMode,
          oauthHost: config.oauthHost,
          scopes: config.scopes,
          fbScopes: config.fbScopes,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Failed to save Meta OAuth configuration');
      }
      setConfig((prev) => ({ ...prev, ...data.config }));
      setAppSecretInput('');
      setFbAppSecretInput('');
      setStatusMsg(
        data.message || 'Official Meta OAuth configuration encrypted and saved.'
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setIsSaving(false);
    }
  };

  const handleTestConfig = async () => {
    setIsTesting(true);
    setErrorMsg('');
    try {
      const resp = await fetch('/api/meta/config/test', { method: 'POST' });
      const data = await resp.json();
      setTestChecks(data.checks || []);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Diagnostics check failed');
    } finally {
      setIsTesting(false);
    }
  };

  const handleConnectTesterToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testerTokenInput.trim()) return;
    setIsConnectingToken(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      await onConnectWithOfficialToken({
        accessToken: testerTokenInput.trim(),
        oauthFlow: testerFlow,
        grantedScopes:
          testerFlow === 'facebook_login' ? config.fbScopes : config.scopes,
      });
      setTesterTokenInput('');
      setStatusMsg(
        'Verified access token with Meta Graph API and stored 60-day sealed token.'
      );
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Access token connection failed'
      );
    } finally {
      setIsConnectingToken(false);
    }
  };

  const toggleIgScope = (scope: string) => {
    setConfig((prev) => {
      const exists = prev.scopes.includes(scope);
      const next = exists
        ? prev.scopes.filter((s) => s !== scope)
        : [...prev.scopes, scope];
      return { ...prev, scopes: next.length > 0 ? next : [scope] };
    });
  };

  const toggleFbScope = (scope: string) => {
    setConfig((prev) => {
      const exists = prev.fbScopes.includes(scope);
      const next = exists
        ? prev.fbScopes.filter((s) => s !== scope)
        : [...prev.fbScopes, scope];
      return { ...prev, fbScopes: next.length > 0 ? next : [scope] };
    });
  };

  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : RUNTIME_DEV_ORIGIN;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left: Dual OAuth App Configuration */}
      <form
        onSubmit={handleSaveConfig}
        className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-6 space-y-6"
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-slate-200 pb-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Dual Official Meta OAuth 2.0 & Webhooks Configuration
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Supports both direct Instagram Login and Facebook Login with Page discovery. Secrets are sealed on the backend with AES-256-GCM.
            </p>
          </div>
          <div className="text-xs font-medium text-slate-600 whitespace-nowrap shrink-0">
            {config.appMode === 'development' ? 'Development Mode' : 'Production Mode'} ·{' '}
            <span className="font-mono">{config.apiVersion}</span>
          </div>
        </div>

        {statusMsg && (
          <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{statusMsg}</span>
          </div>
        )}

        {errorMsg && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {errorMsg}
          </div>
        )}

        {/* Instagram Login App Credentials */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-900">
              01. Instagram API with Instagram Login
            </h3>
            <button
              type="button"
              onClick={() => onConnectWithOAuth('instagram_login')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Test Instagram Login OAuth
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="meta-ig-app-id"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Instagram App ID
              </label>
              <input
                id="meta-ig-app-id"
                type="text"
                placeholder="e.g. 1199907285695574"
                value={config.appId}
                onChange={(e) => setConfig({ ...config, appId: e.target.value })}
                className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="meta-ig-app-secret"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Instagram App Secret{' '}
                {config.hasAppSecret && (
                  <span className="text-emerald-700 font-mono">
                    ({config.appSecretMasked})
                  </span>
                )}
              </label>
              <input
                id="meta-ig-app-secret"
                type="password"
                placeholder={
                  config.hasAppSecret
                    ? 'Leave blank to keep stored secret'
                    : 'Enter Instagram App Secret'
                }
                value={appSecretInput}
                onChange={(e) => setAppSecretInput(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
              />
            </div>

            <div className="md:col-span-2">
              <label
                htmlFor="meta-ig-redirect"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Instagram Valid OAuth Redirect URI
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="meta-ig-redirect"
                  type="text"
                  value={config.redirectUri}
                  onChange={(e) => setConfig({ ...config, redirectUri: e.target.value })}
                  className="flex-1 px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
                />
                <button
                  type="button"
                  onClick={() => handleCopy('ig_redirect', config.redirectUri)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 whitespace-nowrap shrink-0"
                >
                  {copiedField === 'ig_redirect' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  Copy
                </button>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-slate-500">
                <button
                  type="button"
                  onClick={() =>
                    handleCopy('ig_origin', `${currentOrigin}/auth/instagram/callback`)
                  }
                  className="hover:text-slate-900 underline"
                >
                  Origin: {currentOrigin}/auth/instagram/callback
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy('ig_dev', `${RUNTIME_DEV_ORIGIN}/auth/instagram/callback`)
                  }
                  className="hover:text-slate-900 underline"
                >
                  Copy Dev URI
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy('ig_shared', `${RUNTIME_SHARED_ORIGIN}/auth/instagram/callback`)
                  }
                  className="hover:text-slate-900 underline"
                >
                  Copy Shared URI
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Facebook Login App Credentials */}
        <div className="space-y-3 pt-4 border-t border-slate-200">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-900">
              02. Instagram API with Facebook Login (Facebook Page & Business Discovery)
            </h3>
            <button
              type="button"
              onClick={() => onConnectWithOAuth('facebook_login')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Test Facebook Login OAuth
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="meta-fb-app-id"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Meta / Facebook App ID
              </label>
              <input
                id="meta-fb-app-id"
                type="text"
                placeholder="Defaults to App ID above if same Meta App"
                value={config.fbAppId}
                onChange={(e) => setConfig({ ...config, fbAppId: e.target.value })}
                className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="meta-fb-app-secret"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Meta / Facebook App Secret{' '}
                {config.hasFbAppSecret && (
                  <span className="text-emerald-700 font-mono">
                    ({config.fbAppSecretMasked})
                  </span>
                )}
              </label>
              <input
                id="meta-fb-app-secret"
                type="password"
                placeholder={
                  config.hasFbAppSecret
                    ? 'Leave blank to keep stored secret'
                    : 'Enter Facebook App Secret'
                }
                value={fbAppSecretInput}
                onChange={(e) => setFbAppSecretInput(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
              />
            </div>

            <div className="md:col-span-2">
              <label
                htmlFor="meta-fb-redirect"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Facebook Login Valid OAuth Redirect URI
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="meta-fb-redirect"
                  type="text"
                  value={config.fbRedirectUri}
                  onChange={(e) => setConfig({ ...config, fbRedirectUri: e.target.value })}
                  className="flex-1 px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
                />
                <button
                  type="button"
                  onClick={() => handleCopy('fb_redirect', config.fbRedirectUri)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 whitespace-nowrap shrink-0"
                >
                  {copiedField === 'fb_redirect' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  Copy
                </button>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-slate-500">
                <button
                  type="button"
                  onClick={() =>
                    handleCopy('fb_origin', `${currentOrigin}/auth/facebook/callback`)
                  }
                  className="hover:text-slate-900 underline"
                >
                  Origin: {currentOrigin}/auth/facebook/callback
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy('fb_dev', `${RUNTIME_DEV_ORIGIN}/auth/facebook/callback`)
                  }
                  className="hover:text-slate-900 underline"
                >
                  Copy Dev URI
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy('fb_shared', `${RUNTIME_SHARED_ORIGIN}/auth/facebook/callback`)
                  }
                  className="hover:text-slate-900 underline"
                >
                  Copy Shared URI
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Webhooks & Compliance Endpoints */}
        <div className="space-y-3 pt-4 border-t border-slate-200">
          <h3 className="text-xs font-semibold text-slate-900">
            03. Graph API Version, Webhooks & Compliance Endpoints
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="meta-api-ver"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Meta Graph API Version
              </label>
              <select
                id="meta-api-ver"
                value={config.apiVersion}
                onChange={(e) => setConfig({ ...config, apiVersion: e.target.value })}
                className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
              >
                <option value="v22.0">v22.0 (Latest Official Graph API)</option>
                <option value="v21.0">v21.0</option>
                <option value="v20.0">v20.0</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="meta-mode-sel"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                App Environment Mode
              </label>
              <select
                id="meta-mode-sel"
                value={config.appMode}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    appMode: e.target.value as 'development' | 'production',
                  })
                }
                className="w-full px-3 py-2 text-xs bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
              >
                <option value="development">Development Mode (Tester Accounts)</option>
                <option value="production">Production Mode (Live Approved)</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="meta-webhook-cb"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Webhook Callback URL
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="meta-webhook-cb"
                  type="text"
                  value={config.webhookCallbackUrl}
                  onChange={(e) =>
                    setConfig({ ...config, webhookCallbackUrl: e.target.value })
                  }
                  className="flex-1 px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
                />
                <button
                  type="button"
                  onClick={() => handleCopy('wh', config.webhookCallbackUrl)}
                  className="p-2 text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 shrink-0"
                >
                  {copiedField === 'wh' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="meta-verify-tok"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Webhook Verify Token (hub.verify_token)
              </label>
              <input
                id="meta-verify-tok"
                type="text"
                value={config.webhookVerifyToken}
                onChange={(e) =>
                  setConfig({ ...config, webhookVerifyToken: e.target.value })
                }
                className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="meta-deauth"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Deauthorize Callback URL
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="meta-deauth"
                  type="text"
                  readOnly
                  value={`${currentOrigin}/api/webhooks/instagram/deauthorize`}
                  className="flex-1 px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-600"
                />
                <button
                  type="button"
                  onClick={() =>
                    handleCopy('deauth', `${currentOrigin}/api/webhooks/instagram/deauthorize`)
                  }
                  className="p-2 text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 shrink-0"
                >
                  {copiedField === 'deauth' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="meta-deletion"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Data Deletion Request URL
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="meta-deletion"
                  type="text"
                  readOnly
                  value={`${currentOrigin}/api/webhooks/instagram/data-deletion`}
                  className="flex-1 px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-600"
                />
                <button
                  type="button"
                  onClick={() =>
                    handleCopy(
                      'deletion',
                      `${currentOrigin}/api/webhooks/instagram/data-deletion`
                    )
                  }
                  className="p-2 text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 shrink-0"
                >
                  {copiedField === 'deletion' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Dual Scopes Selector */}
        <div className="space-y-3 pt-4 border-t border-slate-200">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-900">
              04. OAuth Permission Scopes
            </h3>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
              <button
                type="button"
                onClick={() => setScopeTab('instagram_login')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  scopeTab === 'instagram_login'
                    ? 'bg-white text-slate-900'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Instagram Login ({config.scopes.length})
              </button>
              <button
                type="button"
                onClick={() => setScopeTab('facebook_login')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  scopeTab === 'facebook_login'
                    ? 'bg-white text-slate-900'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Facebook Login ({config.fbScopes.length})
              </button>
            </div>
          </div>

          {scopeTab === 'instagram_login' ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {OFFICIAL_INSTAGRAM_SCOPES.map((item) => {
                const checked = config.scopes.includes(item.scope);
                return (
                  <label
                    key={item.scope}
                    className={`flex items-start gap-2.5 p-3 rounded-lg border text-xs cursor-pointer transition-colors ${
                      checked
                        ? 'bg-blue-50/40 border-blue-200 text-slate-900'
                        : 'bg-[#F8FAFC] border-slate-200 text-slate-600'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleIgScope(item.scope)}
                      className="mt-0.5 rounded border-slate-300 text-blue-600"
                    />
                    <div className="min-w-0">
                      <div className="font-mono font-semibold text-[11px] text-slate-900">
                        {item.scope}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {item.capability}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {OFFICIAL_FACEBOOK_SCOPES.map((item) => {
                const checked = config.fbScopes.includes(item.scope);
                return (
                  <label
                    key={item.scope}
                    className={`flex items-start gap-2.5 p-3 rounded-lg border text-xs cursor-pointer transition-colors ${
                      checked
                        ? 'bg-blue-50/40 border-blue-200 text-slate-900'
                        : 'bg-[#F8FAFC] border-slate-200 text-slate-600'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleFbScope(item.scope)}
                      className="mt-0.5 rounded border-slate-300 text-blue-600"
                    />
                    <div className="min-w-0">
                      <div className="font-mono font-semibold text-[11px] text-slate-900">
                        {item.scope}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {item.capability}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200">
          <button
            type="button"
            disabled={isTesting}
            onClick={handleTestConfig}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap"
          >
            <Activity className="w-3.5 h-3.5 text-blue-600" />
            {isTesting ? 'Checking Graph Hosts...' : 'Run Diagnostics'}
          </button>

          <button
            type="submit"
            disabled={isSaving}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            {isSaving ? 'Encrypting & Saving...' : 'Save OAuth Configuration'}
          </button>
        </div>

        {testChecks.length > 0 && (
          <div className="pt-4 border-t border-slate-200 space-y-2">
            <div className="text-xs font-semibold text-slate-900">
              Connectivity & OAuth Readiness
            </div>
            {testChecks.map((chk, idx) => (
              <div
                key={idx}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs py-1.5 border-b border-slate-100 last:border-0"
              >
                <span className="font-medium text-slate-800">{chk.name}</span>
                <span
                  className={`font-mono text-[11px] ${
                    chk.passed ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {chk.passed ? 'PASS' : 'PENDING'} — {chk.detail}
                </span>
              </div>
            ))}
          </div>
        )}
      </form>

      {/* Right: Direct Tester Access Token + Setup Guide */}
      <div className="lg:col-span-4 space-y-6">
        <form
          onSubmit={handleConnectTesterToken}
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <div>
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <KeyRound className="w-4 h-4 text-blue-600 shrink-0" />
              <span>Connect via Tester Access Token</span>
            </h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              In Meta Development Mode, paste an Instagram Tester token (<code className="font-mono">IGAA...</code>) or Facebook Page-linked user token (<code className="font-mono">EAAG...</code>).
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Token OAuth Flow
            </label>
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setTesterFlow('instagram_login')}
                className={`py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  testerFlow === 'instagram_login'
                    ? 'bg-white text-slate-900'
                    : 'text-slate-600'
                }`}
              >
                Instagram (IGAA)
              </button>
              <button
                type="button"
                onClick={() => setTesterFlow('facebook_login')}
                className={`py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  testerFlow === 'facebook_login'
                    ? 'bg-white text-slate-900'
                    : 'text-slate-600'
                }`}
              >
                Facebook (EAAG)
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="setup-tester-token"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Official Access Token
            </label>
            <input
              id="setup-tester-token"
              type="password"
              required
              placeholder={
                testerFlow === 'facebook_login'
                  ? 'Paste Facebook Token (EAAG...)'
                  : 'Paste Instagram Token (IGAA...)'
              }
              value={testerTokenInput}
              onChange={(e) => setTesterTokenInput(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900"
            />
          </div>

          <button
            type="submit"
            disabled={isConnectingToken}
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            {isConnectingToken ? 'Verifying with Meta...' : 'Verify & Save Account'}
          </button>
        </form>

        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
          <h3 className="text-xs font-semibold text-slate-900">
            Meta Developer Console Checklist
          </h3>
          <ol className="text-xs text-slate-600 space-y-2.5 list-decimal pl-4 leading-relaxed">
            <li>
              For <strong>Instagram Login</strong>, add your{' '}
              <code className="font-mono text-[11px]">/auth/instagram/callback</code>{' '}
              URI under <em>Instagram &rarr; API setup with Instagram login &rarr; Business login settings</em>.
            </li>
            <li>
              For <strong>Facebook Login</strong>, add your{' '}
              <code className="font-mono text-[11px]">/auth/facebook/callback</code>{' '}
              URI under <em>Facebook Login for Business &rarr; Valid OAuth Redirect URIs</em>.
            </li>
            <li>
              Subscribe to <code className="font-mono text-[11px]">comments</code> and{' '}
              <code className="font-mono text-[11px]">messages</code> webhooks using your Verify Token above.
            </li>
            <li>
              In Development Mode, invite your Instagram account under{' '}
              <em>App Roles &rarr; Roles &rarr; Instagram Testers</em> and accept under Instagram Web Settings.
            </li>
          </ol>
        </div>
      </div>
    </div>
  );
};
