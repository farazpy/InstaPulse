import React, { useState } from 'react';
import { Check, Code2, Copy, Database, Terminal } from 'lucide-react';

export const PythonArchitecturePanel: React.FC = () => {
  const [copiedBlock, setCopiedBlock] = useState<string>('');

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedBlock(id);
    setTimeout(() => setCopiedBlock(''), 1800);
  };

  const mysqlDdlSnippet = `-- backend/schema.sql (MySQL 8.0+ Production Schema)
CREATE TABLE IF NOT EXISTS instagram_accounts (
    id VARCHAR(128) PRIMARY KEY,
    owner_id VARCHAR(128) NOT NULL,
    username VARCHAR(64) NOT NULL,
    full_name VARCHAR(120) NOT NULL DEFAULT '',
    followers INT UNSIGNED NOT NULL DEFAULT 0,
    following INT UNSIGNED NOT NULL DEFAULT 0,
    posts_count INT UNSIGNED NOT NULL DEFAULT 0,
    status ENUM('authorized','two_factor_required','challenge_required','session_expired','rate_limited') NOT NULL,
    proxy_url VARCHAR(256) NOT NULL DEFAULT '',
    device_model VARCHAR(120) NOT NULL,
    encrypted_session TEXT NOT NULL COMMENT 'AES-256-GCM envelope of aiograpi cl.get_settings()',
    session_valid_until DATETIME NOT NULL,
    concurrency_limit TINYINT UNSIGNED NOT NULL DEFAULT 2,
    rate_limit_remaining SMALLINT UNSIGNED NOT NULL DEFAULT 180,
    UNIQUE KEY uq_owner_username (owner_id, username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`;

  const aiograpiWorkerSnippet = `# backend/main.py — Isolated aiograpi Client & AES-256-GCM Session Restore
from aiograpi import Client
from aiograpi.exceptions import TwoFactorRequired, ChallengeRequired, PleaseWaitFewMinutes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

class IsolatedAccountWorker:
    def __init__(self, account_id: str, username: str, proxy_url: str, concurrency_limit: int = 2):
        self.account_id = account_id
        self.username = username
        self.semaphore = asyncio.Semaphore(concurrency_limit)
        self.queue: asyncio.Queue = asyncio.Queue()
        self.client = Client()
        if proxy_url:
            self.client.set_proxy(proxy_url)

    async def authenticate_or_restore(self, cipher: SessionVaultCipher, encrypted_blob: str | None, password: str):
        if encrypted_blob:
            settings = cipher.decrypt_session(encrypted_blob)
            self.client.set_settings(settings)
            await self.client.get_timeline_feed()  # Validates session without full relogin
        else:
            await self.client.login(self.username, password)
        return cipher.encrypt_session(self.client.get_settings())`;

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-slate-200 pb-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Python FastAPI, aiograpi & MySQL Production Blueprint
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Source files generated in <span className="font-mono">/backend/main.py</span>,{' '}
              <span className="font-mono">/backend/schema.sql</span>, and{' '}
              <span className="font-mono">/backend/requirements.txt</span>.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500">
            Python 3.11+ · FastAPI · aiograpi · MySQL 8.0
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div className="p-4 rounded-xl bg-[#F9FAFB] border border-slate-200 space-y-1.5">
            <div className="font-semibold text-slate-900 flex items-center gap-2">
              <Terminal className="w-4 h-4 text-blue-600" />
              Isolated aiograpi Clients
            </div>
            <p className="text-slate-600 leading-relaxed">
              Each Instagram account runs inside its own <span className="font-mono">IsolatedAccountWorker</span> with dedicated Android UUIDs, HTTP/SOCKS5 proxy, and <span className="font-mono">asyncio.Semaphore</span> concurrency guard.
            </p>
          </div>

          <div className="p-4 rounded-xl bg-[#F9FAFB] border border-slate-200 space-y-1.5">
            <div className="font-semibold text-slate-900 flex items-center gap-2">
              <Database className="w-4 h-4 text-emerald-600" />
              MySQL AES-256-GCM Session Vault
            </div>
            <p className="text-slate-600 leading-relaxed">
              Session cookies (<span className="font-mono">sessionid</span>, <span className="font-mono">ds_user_id</span>, <span className="font-mono">mid</span>, and <span className="font-mono">uuids</span>) are encrypted with 96-bit IV and 128-bit GCM authentication tag prior to database persistence.
            </p>
          </div>

          <div className="p-4 rounded-xl bg-[#F9FAFB] border border-slate-200 space-y-1.5">
            <div className="font-semibold text-slate-900 flex items-center gap-2">
              <Code2 className="w-4 h-4 text-amber-600" />
              Compliant Rate-Limit Backoff
            </div>
            <p className="text-slate-600 leading-relaxed">
              Captures <span className="font-mono">PleaseWaitFewMinutes</span>, <span className="font-mono">TwoFactorRequired</span>, and <span className="font-mono">ChallengeRequired</span> exceptions without bypassing platform security gates.
            </p>
          </div>
        </div>
      </div>

      {/* Code Block 1: aiograpi Async Worker */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 bg-[#F9FAFB] flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-900 font-mono">
            /backend/main.py — IsolatedAccountWorker & SessionVaultCipher
          </span>
          <button
            type="button"
            onClick={() => handleCopy('worker', aiograpiWorkerSnippet)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
          >
            {copiedBlock === 'worker' ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copy Python
              </>
            )}
          </button>
        </div>
        <pre className="p-4 text-xs font-mono text-slate-800 overflow-x-auto leading-relaxed bg-white">
          {aiograpiWorkerSnippet}
        </pre>
      </div>

      {/* Code Block 2: MySQL DDL */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 bg-[#F9FAFB] flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-900 font-mono">
            /backend/schema.sql — MySQL 8.0+ Encrypted Account & Queue Tables
          </span>
          <button
            type="button"
            onClick={() => handleCopy('sql', mysqlDdlSnippet)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
          >
            {copiedBlock === 'sql' ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copy SQL
              </>
            )}
          </button>
        </div>
        <pre className="p-4 text-xs font-mono text-slate-800 overflow-x-auto leading-relaxed bg-white">
          {mysqlDdlSnippet}
        </pre>
      </div>
    </div>
  );
};
