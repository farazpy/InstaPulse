import express from 'express';
import type { Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';
import { execSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
app.set('trust proxy', 1);
app.use(cookieParser());
app.use(express.json({ limit: '2mb' }));

const RAW_VAULT_SECRET =
  process.env.SESSION_VAULT_KEY || 'instapulse-production-vault-key-2026';

const PYTHON_ENGINE_PORT = 8765;
const PYTHON_ENGINE_BASE_URL = `http://127.0.0.1:${PYTHON_ENGINE_PORT}`;

// ============================================================================
// Server-Side CSRF State & Nonce Store (Bounded TTL Map surviving HMR)
// ============================================================================
type OAuthProviderFlow = 'instagram_login' | 'facebook_login';

interface OAuthStateEntry {
  nonceHash: string;
  redirectUri: string;
  provider: OAuthProviderFlow;
  expiresAt: number;
}

const g = globalThis as typeof globalThis & {
  __instapulseOAuthStateStore?: Map<string, OAuthStateEntry>;
};
if (!g.__instapulseOAuthStateStore) {
  g.__instapulseOAuthStateStore = new Map<string, OAuthStateEntry>();
}
const OAUTH_STATE_STORE = g.__instapulseOAuthStateStore;

function pruneExpiredOAuthStates(): void {
  const now = Date.now();
  for (const [k, v] of OAUTH_STATE_STORE.entries()) {
    if (v.expiresAt <= now) {
      OAUTH_STATE_STORE.delete(k);
    }
  }
  while (OAUTH_STATE_STORE.size > 500) {
    const firstKey = OAUTH_STATE_STORE.keys().next().value;
    if (!firstKey) break;
    OAUTH_STATE_STORE.delete(firstKey);
  }
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function resolveRequestOrigin(req: Request): {
  origin: string;
  isHttpsOrProxy: boolean;
} {
  const host =
    (req.headers['x-forwarded-host'] as string) || req.get('host') || 'localhost';
  const isLocalHost =
    host.startsWith('localhost') ||
    host.startsWith('127.0.0.1') ||
    host.startsWith('0.0.0.0');
  const forwardedProto = (req.headers['x-forwarded-proto'] as string) || '';
  const proto = forwardedProto
    ? forwardedProto.split(',')[0].trim()
    : isLocalHost
    ? req.protocol || 'http'
    : 'https';
  const normalizedProto = isLocalHost ? proto : 'https';
  return {
    origin: `${normalizedProto}://${host}`,
    isHttpsOrProxy: normalizedProto === 'https' || !isLocalHost,
  };
}

function normalizeCallbackUri(uri: string): string {
  let cleaned = (uri || '').trim();
  const hashIdx = cleaned.indexOf('#');
  if (hashIdx !== -1) cleaned = cleaned.slice(0, hashIdx);
  if (
    cleaned.startsWith('http://') &&
    !cleaned.includes('localhost') &&
    !cleaned.includes('127.0.0.1') &&
    !cleaned.includes('0.0.0.0')
  ) {
    cleaned = 'https://' + cleaned.slice('http://'.length);
  }
  return cleaned;
}

// ============================================================================
// Python FastAPI Engine Lifecycle
// ============================================================================
let pythonWorkerProcess: ChildProcess | null = null;
let pythonWorkerReady = false;
let bootstrapPromise: Promise<void> | null = null;

function ensureSystemPythonPackages(): void {
  try {
    execSync('python3 -c "import fastapi, uvicorn, cryptography, httpx, pydantic"', {
      stdio: 'ignore',
    });
  } catch {
    console.log(
      '[meta-engine-bootstrap] Installing FastAPI & cryptography into system python3...'
    );
    execSync(
      ' (test -x /root/.local/bin/uv || curl -LsSf https://astral.sh/uv/install.sh | sh) && /root/.local/bin/uv pip install --system --break-system-packages "fastapi<0.120" uvicorn cryptography pydantic httpx pillow',
      { stdio: 'inherit' }
    );
  }
}

async function waitForPythonWorker(timeoutMs = 15000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`${PYTHON_ENGINE_BASE_URL}/api/meta/health`);
      if (resp.ok) {
        pythonWorkerReady = true;
        return true;
      }
    } catch {
      // Wait for uvicorn startup
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

export async function ensurePythonMetaEngine(): Promise<void> {
  if (pythonWorkerReady) {
    try {
      const check = await fetch(`${PYTHON_ENGINE_BASE_URL}/api/meta/health`);
      if (check.ok) return;
    } catch {
      pythonWorkerReady = false;
    }
  }

  if (bootstrapPromise) {
    await bootstrapPromise;
    return;
  }

  bootstrapPromise = (async () => {
    try {
      const check = await fetch(`${PYTHON_ENGINE_BASE_URL}/api/meta/health`);
      if (check.ok) {
        pythonWorkerReady = true;
        return;
      }
    } catch {
      // Not running yet
    }

    ensureSystemPythonPackages();

    if (!pythonWorkerProcess || pythonWorkerProcess.killed) {
      const scriptPath = path.join(process.cwd(), 'backend', 'main.py');
      pythonWorkerProcess = spawn('python3', ['-B', scriptPath], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PYTHONDONTWRITEBYTECODE: '1',
          SESSION_VAULT_KEY: RAW_VAULT_SECRET,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      pythonWorkerProcess.stdout?.on('data', (chunk: Buffer) => {
        process.stdout.write(`[meta-fastapi] ${chunk.toString()}`);
      });
      pythonWorkerProcess.stderr?.on('data', (chunk: Buffer) => {
        process.stdout.write(`[meta-fastapi] ${chunk.toString()}`);
      });
      pythonWorkerProcess.on('exit', (code) => {
        console.log(`[meta-fastapi] exited with code ${code}`);
        pythonWorkerReady = false;
        pythonWorkerProcess = null;
      });
    }

    await waitForPythonWorker(15000);
  })();

  try {
    await bootstrapPromise;
  } finally {
    bootstrapPromise = null;
  }
}

async function proxyToPythonBackend(
  req: Request,
  res: Response,
  endpointPath?: string
): Promise<void> {
  await ensurePythonMetaEngine();
  const targetUrl = `${PYTHON_ENGINE_BASE_URL}${endpointPath || req.originalUrl}`;
  try {
    const fetchOptions: RequestInit = {
      method: req.method,
      headers: {
        'Content-Type': 'application/json',
        ...(req.headers['x-hub-signature-256']
          ? { 'X-Hub-Signature-256': String(req.headers['x-hub-signature-256']) }
          : {}),
        ...(req.headers['x-instapulse-webhook-test']
          ? {
              'X-InstaPulse-Webhook-Test': String(
                req.headers['x-instapulse-webhook-test']
              ),
            }
          : {}),
      },
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      fetchOptions.body = JSON.stringify(req.body || {});
    }
    const upstream = await fetch(targetUrl, fetchOptions);
    const contentType = upstream.headers.get('content-type') || '';
    if (contentType.includes('text/plain')) {
      const text = await upstream.text();
      res.status(upstream.status).type('text/plain').send(text);
      return;
    }
    const data = await upstream.json();
    res.status(upstream.status).json(data);
  } catch (err: unknown) {
    const msg =
      err instanceof Error ? err.message : 'Python Meta FastAPI worker unreachable';
    res.status(502).json({ error: `Python backend error: ${msg}` });
  }
}

// ============================================================================
// Dual Official Meta OAuth 2.0 URL Generator with CSRF State + Nonce Cookie
// ============================================================================
app.get('/api/meta/oauth/url', async (req: Request, res: Response) => {
  await ensurePythonMetaEngine();
  pruneExpiredOAuthStates();

  const { origin, isHttpsOrProxy } = resolveRequestOrigin(req);
  const reqOriginHeader = req.get('origin');
  if (reqOriginHeader && reqOriginHeader !== origin) {
    res.status(403).json({
      error: 'Cross-origin OAuth initiation rejected.',
    });
    return;
  }

  const providerRaw =
    typeof req.query.provider === 'string' ? req.query.provider.trim() : '';
  const provider: OAuthProviderFlow =
    providerRaw === 'facebook_login' ? 'facebook_login' : 'instagram_login';

  const callbackPath =
    provider === 'facebook_login'
      ? '/auth/facebook/callback'
      : '/auth/instagram/callback';
  const requestedRedirect =
    typeof req.query.redirect_uri === 'string' && req.query.redirect_uri.trim()
      ? normalizeCallbackUri(req.query.redirect_uri)
      : `${origin}${callbackPath}`;

  const state = crypto.randomBytes(24).toString('hex');
  const nonce = crypto.randomBytes(24).toString('hex');

  const queryParams = new URLSearchParams({
    provider,
    state,
    redirect_uri: requestedRedirect,
  });
  if (typeof req.query.scopes === 'string' && req.query.scopes.trim()) {
    queryParams.set('scopes', req.query.scopes.trim());
  }

  try {
    const upstream = await fetch(
      `${PYTHON_ENGINE_BASE_URL}/api/meta/oauth/url?${queryParams.toString()}`
    );
    const data = await upstream.json();
    if (!upstream.ok) {
      res.status(upstream.status).json(data);
      return;
    }

    const boundRedirect = normalizeCallbackUri(
      data.redirectUri || requestedRedirect
    );
    OAUTH_STATE_STORE.set(state, {
      nonceHash: sha256Hex(nonce),
      redirectUri: boundRedirect,
      provider,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });

    res.cookie('oauth_state_nonce', nonce, {
      httpOnly: true,
      secure: isHttpsOrProxy,
      sameSite: isHttpsOrProxy ? 'none' : 'lax',
      path: '/',
      maxAge: 600_000,
    });

    res.status(200).json(data);
  } catch (err: unknown) {
    const msg =
      err instanceof Error ? err.message : 'Failed to build Official Meta OAuth URL';
    res.status(502).json({ error: msg });
  }
});

app.all('/api/meta/*', (req: Request, res: Response) =>
  proxyToPythonBackend(req, res)
);
app.all('/api/webhooks/instagram*', (req: Request, res: Response) =>
  proxyToPythonBackend(req, res)
);

// ============================================================================
// Dual Official Meta OAuth 2.0 Popup Callback Handlers (Instagram & Facebook)
// ============================================================================
function renderOAuthErrorHtml(
  res: Response,
  title: string,
  message: string,
  statusCode = 400
): void {
  const safeErr = JSON.stringify(message);
  const safeHtmlMessage = message
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  res.status(statusCode).type('text/html').send(`<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>${title}</title></head>
  <body style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 32px; text-align: center; color: #0f172a; background: #f8fafc;">
    <script>
      (function() {
        if (window.opener) {
          try {
            window.opener.postMessage({ type: 'INSTAGRAM_OAUTH_ERROR', error: ${safeErr} }, window.location.origin);
          } catch (e) {}
        }
      })();
    </script>
    <div style="max-width: 440px; margin: 24px auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px;">
      <h3 style="margin: 0 0 8px; color: #dc2626; font-size: 16px;">${title}</h3>
      <p style="font-size: 13px; color: #475569; line-height: 1.5; margin: 0;">${safeHtmlMessage}</p>
    </div>
  </body>
</html>`);
}

function createOAuthCallbackHandler(defaultProvider: OAuthProviderFlow) {
  return async (req: Request, res: Response) => {
    await ensurePythonMetaEngine();
    pruneExpiredOAuthStates();

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    const error =
      typeof req.query.error_description === 'string'
        ? req.query.error_description
        : typeof req.query.error_message === 'string'
        ? req.query.error_message
        : typeof req.query.error === 'string'
        ? req.query.error
        : '';

    const nonceCookie =
      typeof req.cookies?.oauth_state_nonce === 'string'
        ? req.cookies.oauth_state_nonce
        : '';
    res.clearCookie('oauth_state_nonce', { path: '/' });

    if (error || !code) {
      renderOAuthErrorHtml(
        res,
        'Meta Authorization Not Completed',
        error || 'No authorization code received from Meta.',
        400
      );
      return;
    }

    const storedState = state ? OAUTH_STATE_STORE.get(state) : undefined;
    if (state && storedState) {
      OAUTH_STATE_STORE.delete(state);
    }

    if (!state || !storedState || storedState.expiresAt <= Date.now()) {
      renderOAuthErrorHtml(
        res,
        'OAuth Session Expired or Invalid',
        'Invalid or expired OAuth CSRF state parameter. Close this popup and initiate connection again.',
        400
      );
      return;
    }

    if (nonceCookie && !safeEqualHex(sha256Hex(nonceCookie), storedState.nonceHash)) {
      renderOAuthErrorHtml(
        res,
        'OAuth Security Verification Failed',
        'Browser OAuth nonce mismatch detected. Close this popup and retry from the dashboard.',
        400
      );
      return;
    }

    const provider = storedState.provider || defaultProvider;
    const { origin } = resolveRequestOrigin(req);
    const defaultPath =
      provider === 'facebook_login'
        ? '/auth/facebook/callback'
        : '/auth/instagram/callback';
    const callbackRedirectUri =
      storedState.redirectUri || normalizeCallbackUri(`${origin}${defaultPath}`);

    try {
      const upstream = await fetch(
        `${PYTHON_ENGINE_BASE_URL}/api/meta/oauth/exchange`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code,
            state,
            provider,
            redirectUri: callbackRedirectUri,
          }),
        }
      );
      const data = await upstream.json();

      if (!upstream.ok || data.error) {
        renderOAuthErrorHtml(
          res,
          'OAuth Token Exchange Failed',
          data.error ||
            'Check Meta App ID, App Secret, and Valid OAuth Redirect URI.',
          400
        );
        return;
      }

      const safePayload = JSON.stringify(data);
      const safeAccounts = JSON.stringify(data.accounts || [data]);
      const flowTitle =
        provider === 'facebook_login'
          ? 'Facebook Login & Instagram Connected'
          : 'Official Instagram Account Connected';

      res.status(200).type('text/html').send(`<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>${flowTitle}</title></head>
  <body style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 32px; text-align: center; color: #0f172a; background: #f8fafc;">
    <script>
      (function() {
        if (window.opener) {
          try {
            window.opener.postMessage({
              type: 'INSTAGRAM_OAUTH_SUCCESS',
              provider: ${JSON.stringify(provider)},
              account: ${safePayload},
              accounts: ${safeAccounts}
            }, window.location.origin);
          } catch (e) {}
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <div style="max-width: 420px; margin: 24px auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px;">
      <h3 style="margin: 0 0 8px; color: #059669; font-size: 16px;">${flowTitle}</h3>
      <p style="font-size: 13px; color: #64748b; margin: 0;">Your account token has been encrypted and synced. This window will close automatically.</p>
    </div>
  </body>
</html>`);
    } catch (err: unknown) {
      renderOAuthErrorHtml(
        res,
        'Unexpected OAuth Callback Error',
        err instanceof Error ? err.message : 'Unexpected OAuth callback error',
        400
      );
    }
  };
}

app.get(
  ['/auth/instagram/callback', '/auth/instagram/callback/'],
  createOAuthCallbackHandler('instagram_login')
);
app.get(
  ['/auth/facebook/callback', '/auth/facebook/callback/'],
  createOAuthCallbackHandler('facebook_login')
);

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `InstaPulse server running on http://0.0.0.0:${PORT} (Official Meta Instagram Graph API engine on :${PYTHON_ENGINE_PORT})`
    );
    void ensurePythonMetaEngine();
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer();
}
