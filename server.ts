import express from 'express';
import type { Request, Response } from 'express';
import { execSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
app.use(express.json({ limit: '2mb' }));

const RAW_VAULT_SECRET =
  process.env.SESSION_VAULT_KEY || 'instapulse-production-vault-key-2026';

const PYTHON_ENGINE_PORT = Number(process.env.AIOGRAPI_PORT) || 8765;
const PYTHON_ENGINE_BASE_URL = `http://127.0.0.1:${PYTHON_ENGINE_PORT}`;

let pythonWorkerProcess: ChildProcess | null = null;
let pythonWorkerReady = false;
let bootstrapPromise: Promise<void> | null = null;

function ensureSystemPythonPackages(): void {
  try {
    execSync('python3 -c "import fastapi, uvicorn, cryptography, httpx, pydantic"', {
      stdio: 'ignore',
    });
  } catch {
    console.log('[meta-engine-bootstrap] Installing FastAPI & cryptography into system python3...');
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
          AIOGRAPI_PORT: String(PYTHON_ENGINE_PORT),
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

app.all('/api/meta/*', (req: Request, res: Response) =>
  proxyToPythonBackend(req, res)
);
app.all('/api/aiograpi/*', (req: Request, res: Response) =>
  proxyToPythonBackend(req, res)
);
app.all('/api/webhooks/instagram*', (req: Request, res: Response) =>
  proxyToPythonBackend(req, res)
);

// ============================================================================
// Official Instagram OAuth 2.0 Popup Callback Handler
// ============================================================================
const oauthCallbackHandler = async (req: Request, res: Response) => {
  await ensurePythonMetaEngine();
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const error =
    typeof req.query.error_description === 'string'
      ? req.query.error_description
      : typeof req.query.error === 'string'
      ? req.query.error
      : '';

  if (error || !code) {
    const safeError = JSON.stringify(
      error || 'Missing authorization code from Instagram OAuth.'
    );
    res.status(200).type('text/html').send(`<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Instagram OAuth</title></head>
  <body style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 32px; text-align: center; color: #0f172a;">
    <script>
      if (window.opener) {
        window.opener.postMessage({ type: 'INSTAGRAM_OAUTH_ERROR', error: ${safeError} }, '*');
        window.close();
      }
    </script>
    <h3 style="margin-bottom: 8px;">Instagram Authorization Not Completed</h3>
    <p style="font-size: 13px; color: #64748b;">${error || 'No authorization code received.'}</p>
  </body>
</html>`);
    return;
  }

  const state = typeof req.query.state === 'string' ? req.query.state : '';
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
  const appUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  const callbackRedirectUri =
    appUrl && appUrl !== 'MY_APP_URL'
      ? `${appUrl}/auth/instagram/callback`
      : `${proto}://${host}/auth/instagram/callback`;

  try {
    const upstream = await fetch(
      `${PYTHON_ENGINE_BASE_URL}/api/meta/oauth/exchange`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          state,
          redirectUri: callbackRedirectUri,
        }),
      }
    );
    const data = await upstream.json();

    if (!upstream.ok || data.error) {
      const safeErr = JSON.stringify(
        data.error || 'OAuth token exchange failed'
      );
      res.status(200).type('text/html').send(`<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Instagram OAuth Error</title></head>
  <body style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 32px; text-align: center; color: #0f172a;">
    <script>
      if (window.opener) {
        window.opener.postMessage({ type: 'INSTAGRAM_OAUTH_ERROR', error: ${safeErr} }, '*');
      }
    </script>
    <h3 style="margin-bottom: 8px; color: #dc2626;">OAuth Token Exchange Failed</h3>
    <p style="font-size: 13px; color: #475569;">${data.error || 'Check Instagram App ID, App Secret, and Redirect URI.'}</p>
  </body>
</html>`);
      return;
    }

    const safePayload = JSON.stringify(data);
    res.status(200).type('text/html').send(`<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Instagram Connected</title></head>
  <body style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 32px; text-align: center; color: #0f172a;">
    <script>
      if (window.opener) {
        window.opener.postMessage({ type: 'INSTAGRAM_OAUTH_SUCCESS', account: ${safePayload} }, '*');
        window.close();
      } else {
        window.location.href = '/';
      }
    </script>
    <h3 style="margin-bottom: 8px; color: #059669;">Official Instagram Account Connected</h3>
    <p style="font-size: 13px; color: #64748b;">This window will close automatically.</p>
  </body>
</html>`);
  } catch (err: unknown) {
    const safeErr = JSON.stringify(
      err instanceof Error ? err.message : 'Unexpected OAuth callback error'
    );
    res.status(200).type('text/html').send(`<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Instagram OAuth Error</title></head>
  <body style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 32px; text-align: center; color: #0f172a;">
    <script>
      if (window.opener) {
        window.opener.postMessage({ type: 'INSTAGRAM_OAUTH_ERROR', error: ${safeErr} }, '*');
      }
    </script>
  </body>
</html>`);
  }
};

app.get(
  ['/auth/instagram/callback', '/auth/instagram/callback/'],
  oauthCallbackHandler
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
