import React, { useState } from 'react';
import {
  Check,
  Copy,
  Database,
  KeyRound,
  Server,
  ShieldCheck,
  Webhook,
} from 'lucide-react';

export const PythonArchitecturePanel: React.FC = () => {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const mysqlSchemaCode = `-- backend/schema.sql (MySQL 8.0+ Schema — Dual Official Meta OAuth 2.0)
CREATE TABLE IF NOT EXISTS instagram_accounts (
    id VARCHAR(128) PRIMARY KEY,
    owner_id VARCHAR(128) NOT NULL,
    username VARCHAR(64) NOT NULL,
    full_name VARCHAR(120) NOT NULL DEFAULT '',
    avatar_url VARCHAR(512) NOT NULL DEFAULT '',
    followers INT UNSIGNED NOT NULL DEFAULT 0,
    following INT UNSIGNED NOT NULL DEFAULT 0,
    posts_count INT UNSIGNED NOT NULL DEFAULT 0,
    status ENUM('authorized','session_expired','rate_limited') NOT NULL DEFAULT 'authorized',
    auth_provider VARCHAR(32) NOT NULL DEFAULT 'official_meta',
    oauth_flow ENUM('instagram_login','facebook_login') NOT NULL DEFAULT 'instagram_login',
    ig_user_id VARCHAR(128) NOT NULL DEFAULT '',
    fb_page_id VARCHAR(128) NOT NULL DEFAULT '',
    account_type VARCHAR(64) NOT NULL DEFAULT 'BUSINESS',
    granted_scopes VARCHAR(1024) NOT NULL DEFAULT '',
    encrypted_session TEXT NOT NULL,
    session_valid_until DATETIME NOT NULL,
    concurrency_limit TINYINT UNSIGNED NOT NULL DEFAULT 4,
    rate_limit_remaining SMALLINT UNSIGNED NOT NULL DEFAULT 200,
    last_sync_at DATETIME NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_owner_username (owner_id, username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`;

  const fastapiEngineCode = `# backend/main.py (FastAPI + Dual Meta Graph API Hosts: graph.instagram.com & graph.facebook.com)
import httpx
from fastapi import FastAPI

app = FastAPI(title="InstaPulse Official Meta Instagram Graph API & Dual OAuth Engine")

def _graph_base_for_payload(payload: dict, api_version: str = "v22.0") -> str:
    if payload.get("oauth_flow") == "facebook_login":
        return f"https://graph.facebook.com/{api_version}"
    return f"https://graph.instagram.com/{api_version}"

async def exchange_for_long_lived_meta_token(short_token: str, app_secret: str) -> dict:
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.get(
            "https://graph.instagram.com/access_token",
            params={"grant_type": "ig_exchange_token", "client_secret": app_secret, "access_token": short_token},
        )
        return resp.json()

async def exchange_for_long_lived_fb_token(short_token: str, fb_app_id: str, fb_app_secret: str) -> dict:
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.get(
            "https://graph.facebook.com/v22.0/oauth/access_token",
            params={"grant_type": "fb_exchange_token", "client_id": fb_app_id, "client_secret": fb_app_secret, "fb_exchange_token": short_token},
        )
        return resp.json()`;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
            <ShieldCheck className="w-4 h-4 text-blue-600" />
            <span>Dual Meta OAuth 2.0</span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Supports both Instagram Login (<code className="font-mono">graph.instagram.com</code>) and Facebook Login Page discovery (<code className="font-mono">graph.facebook.com</code>) with CSRF state and nonce cookies.
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
            <KeyRound className="w-4 h-4 text-emerald-600" />
            <span>AES-256-GCM Token Vault</span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            60-day OAuth access tokens and Meta App Secrets are encrypted at rest using 96-bit IVs and 128-bit GCM authentication tags.
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
            <Webhook className="w-4 h-4 text-indigo-600" />
            <span>HMAC-Verified Webhooks</span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Verifies <code className="font-mono">hub.challenge</code> and <code className="font-mono">X-Hub-Signature-256</code> signatures to trigger Comment-to-DM and keyword replies.
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
            <Database className="w-4 h-4 text-slate-700" />
            <span>MySQL 8.0+ & FastAPI</span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Asynchronous Python FastAPI backend paired with MySQL 8.0+ schema and per-account <code className="font-mono">asyncio.Semaphore</code> rate control.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-200 bg-[#F8FAFC] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-blue-600" />
              <span className="text-xs font-semibold text-slate-900 font-mono">
                backend/main.py — Dual Graph Routing
              </span>
            </div>
            <button
              type="button"
              onClick={() => handleCopy('fastapi', fastapiEngineCode)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
            >
              {copiedId === 'fastapi' ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              Copy
            </button>
          </div>
          <pre className="p-4 bg-slate-900 text-slate-100 font-mono text-[11px] overflow-x-auto leading-relaxed flex-1">
            {fastapiEngineCode}
          </pre>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-200 bg-[#F8FAFC] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-emerald-600" />
              <span className="text-xs font-semibold text-slate-900 font-mono">
                backend/schema.sql — MySQL 8.0+ Schema
              </span>
            </div>
            <button
              type="button"
              onClick={() => handleCopy('mysql', mysqlSchemaCode)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
            >
              {copiedId === 'mysql' ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              Copy
            </button>
          </div>
          <pre className="p-4 bg-slate-900 text-slate-100 font-mono text-[11px] overflow-x-auto leading-relaxed flex-1">
            {mysqlSchemaCode}
          </pre>
        </div>
      </div>
    </div>
  );
};
