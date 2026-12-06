import express from 'express';
import type { Request, Response } from 'express';
import { execSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
app.use(express.json({ limit: '2mb' }));

// Shared deterministic vault key between Node and Python SessionVaultCipher
const RAW_VAULT_SECRET =
  process.env.SESSION_VAULT_KEY || 'instapulse-production-vault-key-2026';
const VAULT_KEY = crypto
  .createHash('sha256')
  .update(RAW_VAULT_SECRET, 'utf8')
  .digest();
const AAD = Buffer.from('instapulse-aiograpi-v1', 'utf8');

const AIOGRAPI_PORT = Number(process.env.AIOGRAPI_PORT) || 8765;
const AIOGRAPI_BASE_URL = `http://127.0.0.1:${AIOGRAPI_PORT}`;

let pythonWorkerProcess: ChildProcess | null = null;
let pythonWorkerReady = false;
let bootstrapPromise: Promise<void> | null = null;

function ensureSystemPythonPackages(): void {
  try {
    execSync('python3 -c "import aiograpi, fastapi, uvicorn, cryptography, curl_cffi, httpx"', {
      stdio: 'ignore',
    });
  } catch {
    console.log('[aiograpi-bootstrap] Installing aiograpi into system python3...');
    execSync(
      ' (test -x /root/.local/bin/uv || curl -LsSf https://astral.sh/uv/install.sh | sh) && /root/.local/bin/uv pip install --system --break-system-packages aiograpi "fastapi<0.120" uvicorn cryptography pydantic httpx pillow curl-cffi',
      { stdio: 'inherit' }
    );
  }
}

async function waitForPythonWorker(timeoutMs = 15000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`${AIOGRAPI_BASE_URL}/api/aiograpi/health`);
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

export async function ensurePythonAiograpiWorker(): Promise<void> {
  if (pythonWorkerReady) {
    try {
      const check = await fetch(`${AIOGRAPI_BASE_URL}/api/aiograpi/health`);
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
      const check = await fetch(`${AIOGRAPI_BASE_URL}/api/aiograpi/health`);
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
          AIOGRAPI_PORT: String(AIOGRAPI_PORT),
          SESSION_VAULT_KEY: RAW_VAULT_SECRET,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      pythonWorkerProcess.stdout?.on('data', (chunk: Buffer) => {
        process.stdout.write(`[aiograpi-fastapi] ${chunk.toString()}`);
      });
      pythonWorkerProcess.stderr?.on('data', (chunk: Buffer) => {
        process.stdout.write(`[aiograpi-fastapi] ${chunk.toString()}`);
      });
      pythonWorkerProcess.on('exit', (code) => {
        console.log(`[aiograpi-fastapi] exited with code ${code}`);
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

export interface AiograpiSessionSettings {
  uuids: {
    phone_id: string;
    uuid: string;
    client_session_id: string;
    advertising_id: string;
    android_device_id: string;
    request_id: string;
    tray_session_id: string;
  };
  mid: string | null;
  ig_u_rur: string | null;
  ig_www_claim: string | null;
  authorization_data: {
    ds_user_id?: string;
    sessionid?: string;
    should_use_header_over_cookies?: boolean;
  };
  cookies: Record<string, string>;
  last_login: number | null;
  device_settings: {
    app_version: string;
    android_version: number;
    android_release: string;
    dpi: string;
    resolution: string;
    manufacturer: string;
    device: string;
    model: string;
    cpu: string;
    version_code: string;
    bloks_versioning_id?: string;
  };
  user_agent: string;
  country: string;
  country_code: number;
  locale: string;
  timezone_offset: number;
}

export function encryptAiograpiSession(settings: AiograpiSessionSettings): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', VAULT_KEY, iv);
  cipher.setAAD(AAD);
  const plaintext = Buffer.from(JSON.stringify(settings), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:aes256gcm:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptAiograpiSession(envelope: string): AiograpiSessionSettings {
  const parts = envelope.trim().split(':');
  if (parts.length !== 5 || parts[0] !== 'v1' || parts[1] !== 'aes256gcm') {
    throw new Error('Invalid AES-256-GCM session envelope format');
  }
  const iv = Buffer.from(parts[2], 'hex');
  const authTag = Buffer.from(parts[3], 'hex');
  const ciphertext = Buffer.from(parts[4], 'hex');

  const decipher = crypto.createDecipheriv('aes-256-gcm', VAULT_KEY, iv);
  decipher.setAAD(AAD);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8')) as AiograpiSessionSettings;
}

async function proxyToPythonBackend(req: Request, res: Response, endpointPath?: string) {
  try {
    await ensurePythonAiograpiWorker();
    const targetUrl = new URL(endpointPath || req.originalUrl, AIOGRAPI_BASE_URL);
    if (!endpointPath || !endpointPath.includes('?')) {
      const qIndex = req.originalUrl.indexOf('?');
      if (qIndex !== -1) {
        targetUrl.search = req.originalUrl.slice(qIndex);
      }
    }

    const forwardHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (typeof req.headers['x-hub-signature-256'] === 'string') {
      forwardHeaders['X-Hub-Signature-256'] = req.headers['x-hub-signature-256'];
    }
    if (typeof req.headers['x-instapulse-webhook-test'] === 'string') {
      forwardHeaders['X-InstaPulse-Webhook-Test'] = req.headers['x-instapulse-webhook-test'];
    }

    const upstream = await fetch(targetUrl.toString(), {
      method: req.method,
      headers: forwardHeaders,
      body:
        req.method === 'GET' || req.method === 'DELETE'
          ? undefined
          : JSON.stringify(req.body || {}),
    });

    const contentType = upstream.headers.get('content-type') || '';
    const text = await upstream.text();
    if (contentType.includes('text/plain')) {
      res.status(upstream.status).type('text/plain').send(text);
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text || 'Invalid response from Python engine' };
    }
    res.status(upstream.status).json(parsed);
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Failed to communicate with Python engine';
    res.status(502).json({ error: message });
  }
}

// ============================================================================
// Private API (aiograpi) Routes
// ============================================================================
app.get('/api/aiograpi/health', (req: Request, res: Response) =>
  proxyToPythonBackend(req, res, '/api/aiograpi/health')
);
app.post('/api/aiograpi/authenticate', (req: Request, res: Response) =>
  proxyToPythonBackend(req, res, '/api/aiograpi/authenticate')
);
app.post('/api/aiograpi/resolve-challenge', (req: Request, res: Response) =>
  proxyToPythonBackend(req, res, '/api/aiograpi/resolve-challenge')
);
app.post('/api/aiograpi/session/validate', (req: Request, res: Response) =>
  proxyToPythonBackend(req, res, '/api/aiograpi/session/validate')
);
app.post('/api/aiograpi/session/import', (req: Request, res: Response) =>
  proxyToPythonBackend(req, res, '/api/aiograpi/session/import')
);
app.post('/api/aiograpi/session/export', (req: Request, res: Response) =>
  proxyToPythonBackend(req, res, '/api/aiograpi/session/export')
);
app.post('/api/aiograpi/execute-task', (req: Request, res: Response) =>
  proxyToPythonBackend(req, res, '/api/aiograpi/execute-task')
);

// ============================================================================
// Official Meta Instagram Graph API & Webhook Routes
// ============================================================================
app.all('/api/meta/*', (req: Request, res: Response) => proxyToPythonBackend(req, res));
app.get(['/api/webhooks/instagram', '/api/webhooks/instagram/'], (req: Request, res: Response) =>
  proxyToPythonBackend(req, res, '/api/webhooks/instagram')
);
app.post(['/api/webhooks/instagram', '/api/webhooks/instagram/'], (req: Request, res: Response) =>
  proxyToPythonBackend(req, res, '/api/webhooks/instagram')
);

// ============================================================================
// Official Instagram OAuth 2.0 Popup Callback Handler
// ============================================================================
const oauthCallbackHandler = async (req: Request, res: Response) => {
  await ensurePythonAiograpiWorker();
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const error =
    typeof req.query.error_description === 'string'
      ? req.query.error_description
      : typeof req.query.error === 'string'
      ? req.query.error
      : '';

  if (error || !code) {
    const safeError = JSON.stringify(error || 'Missing authorization code from Instagram OAuth.');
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

  try {
    const upstream = await fetch(`${AIOGRAPI_BASE_URL}/api/meta/oauth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    const data = await upstream.json();

    if (!upstream.ok || data.error) {
      const safeErr = JSON.stringify(data.error || 'OAuth token exchange failed');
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
    <p style="font-size: 13px; color: #475569;">${data.error || 'Check Meta App ID, App Secret, and Redirect URI.'}</p>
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
  <body>
    <script>
      if (window.opener) {
        window.opener.postMessage({ type: 'INSTAGRAM_OAUTH_ERROR', error: ${safeErr} }, '*');
      }
    </script>
  </body>
</html>`);
  }
};

app.get(['/auth/instagram/callback', '/auth/instagram/callback/'], oauthCallbackHandler);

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
      `InstaPulse server running on http://0.0.0.0:${PORT} (bridging to Python Official Meta + aiograpi engine on :${AIOGRAPI_PORT})`
    );
    void ensurePythonAiograpiWorker();
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer();
}
