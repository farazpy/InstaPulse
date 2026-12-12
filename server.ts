import express from 'express';
import type { Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import crypto from 'node:crypto';
import { execSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
app.set('trust proxy', 1);
app.use(cookieParser());
app.use(express.json({ limit: '4mb' }));

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 20 * 1024 * 1024,
    files: 20,
  },
});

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
    execSync('python3 -c "import fastapi, uvicorn, cryptography, httpx, pydantic, aiomysql, pymysql"', {
      stdio: 'ignore',
    });
  } catch {
    console.log(
      '[meta-engine-bootstrap] Installing FastAPI, cryptography & MySQL drivers into system python3...'
    );
    execSync(
      ' (test -x /root/.local/bin/uv || curl -LsSf https://astral.sh/uv/install.sh | sh) && /root/.local/bin/uv pip install --system --break-system-packages "fastapi<0.120" uvicorn cryptography pydantic httpx pillow aiomysql pymysql',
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

// ============================================================================
// TeleCloud S3-Compatible Bulk Media Upload & GenAI Vision Captions (No Reasoning)
// ============================================================================
function sanitizeGenAiCaptionOutput(raw: string): {
  caption: string;
  hashtags: string[];
} {
  let cleaned = (raw || '').trim();
  // Strip any closed or unclosed reasoning/thinking tags
  cleaned = cleaned
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, '')
    .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
    .trim();

  // Handle unclosed leading <think> if JSON appears afterwards
  if (/^<(think|thinking|reasoning|thought)>/i.test(cleaned)) {
    const jsonStart = cleaned.indexOf('{');
    if (jsonStart !== -1) {
      cleaned = cleaned.slice(jsonStart).trim();
    } else {
      cleaned = cleaned
        .replace(/^<(think|thinking|reasoning|thought)>[\s\S]*/i, '')
        .trim();
    }
  }

  // Strip markdown code fences
  cleaned = cleaned
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  // Attempt strict JSON extraction
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const maybeJson = cleaned.slice(firstBrace, lastBrace + 1);
    try {
      const parsed = JSON.parse(maybeJson) as {
        caption?: unknown;
        hashtags?: unknown;
      };
      if (typeof parsed.caption === 'string' && parsed.caption.trim()) {
        const rawTags = Array.isArray(parsed.hashtags)
          ? parsed.hashtags
              .map((t) => String(t || '').trim())
              .filter(Boolean)
          : typeof parsed.hashtags === 'string'
          ? parsed.hashtags.split(/\s+/).filter(Boolean)
          : [];
        const normalizedTags = rawTags.map((t) =>
          t.startsWith('#') ? t : `#${t.replace(/[^a-zA-Z0-9_]/g, '')}`
        );
        return {
          caption: parsed.caption.trim().slice(0, 2000),
          hashtags: normalizedTags.filter((t) => t.length > 1).slice(0, 30),
        };
      }
    } catch {
      // Fall through to clean plain-text parser
    }
  }

  // Fallback plain-text parser: remove accidental "Caption:" prefixes
  cleaned = cleaned.replace(/^(caption|post caption)\s*:\s*/i, '').trim();
  const lines = cleaned.split(/\r?\n/);
  const extractedTags: string[] = [];
  const bodyLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const words = trimmed.split(/\s+/).filter(Boolean);
    if (words.length > 0 && words.every((w) => w.startsWith('#'))) {
      extractedTags.push(...words);
    } else {
      bodyLines.push(line);
    }
  }

  return {
    caption: bodyLines.join('\n').trim().slice(0, 2000),
    hashtags: Array.from(new Set(extractedTags)).slice(0, 30),
  };
}

app.post(
  '/api/storage/upload',
  uploadMiddleware.single('file'),
  async (req: Request, res: Response) => {
    try {
      const uploadedFile = req.file;
      if (!uploadedFile) {
        res.status(400).json({ error: 'No image file provided in upload.' });
        return;
      }

      if (!uploadedFile.mimetype.startsWith('image/')) {
        res.status(400).json({
          error: `Unsupported file type (${uploadedFile.mimetype}). Upload JPEG, PNG, or WebP images for Instagram feed posts.`,
        });
        return;
      }

      const apiKey = (process.env.TELECLOUD_API_KEY || '').trim();
      const uploadUrl = (
        process.env.TELECLOUD_UPLOAD_URL || 'https://s3.htknetwork.in/api/v1/upload'
      ).trim();
      const workspaceId = (process.env.TELECLOUD_WORKSPACE_ID || '42').trim();

      if (!apiKey) {
        res.status(500).json({
          error:
            'TELECLOUD_API_KEY is not configured in server Secrets / .env.',
        });
        return;
      }

      let finalBuffer = uploadedFile.buffer;
      let finalFileName = uploadedFile.originalname || `post_${Date.now()}.jpg`;
      let imageWidth = 0;
      let imageHeight = 0;

      // Convert non-JPEG images (or verify JPEG) via Pillow for Instagram Graph API feed compatibility
      try {
        await ensurePythonMetaEngine();
        const normResp = await fetch(
          `${PYTHON_ENGINE_BASE_URL}/api/meta/media/normalize-jpeg`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              filename: finalFileName,
              dataBase64: uploadedFile.buffer.toString('base64'),
              convertAlways: uploadedFile.mimetype !== 'image/jpeg',
            }),
          }
        );
        if (normResp.ok) {
          const normData = (await normResp.json()) as {
            dataBase64?: string;
            filename?: string;
            width?: number;
            height?: number;
          };
          if (normData.dataBase64) {
            finalBuffer = Buffer.from(normData.dataBase64, 'base64');
          }
          if (normData.filename) {
            finalFileName = normData.filename;
          }
          imageWidth = Number(normData.width || 0);
          imageHeight = Number(normData.height || 0);
        }
      } catch {
        // Proceed with original buffer if normalization helper unavailable
      }

      const captionText =
        typeof req.body?.caption === 'string' && req.body.caption.trim()
          ? req.body.caption.trim()
          : 'Uploaded via InstaPulse';

      const form = new FormData();
      form.append(
        'file',
        new Blob([new Uint8Array(finalBuffer)], { type: 'image/jpeg' }),
        finalFileName
      );
      form.append('workspace_id', workspaceId);
      form.append('caption', captionText);
      form.append('file_name', finalFileName);

      const upstream = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'x-workspace-id': workspaceId,
        },
        body: form,
      });

      const rawText = await upstream.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        res.status(502).json({
          error: `TeleCloud upload returned invalid response (HTTP ${upstream.status}): ${rawText.slice(0, 200)}`,
        });
        return;
      }

      const directLink = String(parsed.direct_link || parsed.file_url || '').trim();
      if (!upstream.ok || !parsed.success || !directLink) {
        res.status(upstream.status >= 400 ? upstream.status : 502).json({
          error:
            String(parsed.error || parsed.message || '') ||
            `TeleCloud storage upload failed (HTTP ${upstream.status}).`,
        });
        return;
      }

      res.status(200).json({
        success: true,
        directLink,
        fileUrl: String(parsed.file_url || directLink),
        messageId: String(parsed.message_id || ''),
        fileName: String(parsed.file_name || finalFileName),
        originalName: String(parsed.original_name || uploadedFile.originalname),
        fileSize: Number(parsed.file_size || finalBuffer.length),
        mimeType: String(parsed.mime_type || 'image/jpeg'),
        checksumSha256: String(parsed.checksum_sha256 || ''),
        workspaceId: String(parsed.workspace_id || workspaceId),
        workspaceName: String(parsed.workspace_name || ''),
        width: imageWidth,
        height: imageHeight,
      });
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : 'TeleCloud storage upload error';
      res.status(500).json({ error: msg });
    }
  }
);

app.post('/api/ai/caption-image', async (req: Request, res: Response) => {
  try {
    const genaiUrl = (
      process.env.GENAI_API_URL || 'https://genai.htknetwork.in/v1/chat/completions'
    ).trim();
    const genaiKey = (process.env.GENAI_API_KEY || '').trim();
    const genaiModel = (process.env.GENAI_MODEL || 'auto:fast').trim();

    if (!genaiKey) {
      res.status(500).json({
        error: 'GENAI_API_KEY is not configured in server Secrets / .env.',
      });
      return;
    }

    const imageUrl =
      typeof req.body?.imageUrl === 'string' ? req.body.imageUrl.trim() : '';
    if (!imageUrl || !imageUrl.startsWith('http')) {
      res.status(400).json({
        error: 'A valid public HTTPS imageUrl is required for AI captioning.',
      });
      return;
    }

    const brandTone =
      typeof req.body?.brandTone === 'string' && req.body.brandTone.trim()
        ? req.body.brandTone.trim()
        : 'authentic editorial';
    const topicContext =
      typeof req.body?.topicContext === 'string'
        ? req.body.topicContext.trim()
        : '';
    const hashtagCount = Math.max(
      0,
      Math.min(20, Number(req.body?.hashtagCount ?? 6))
    );
    const includeEmojis = req.body?.includeEmojis !== false;
    const includeCta = req.body?.includeCta !== false;
    const filenameHint =
      typeof req.body?.filenameHint === 'string'
        ? req.body.filenameHint.trim()
        : '';

    const systemPrompt = [
      'You are an expert Instagram social media copywriter.',
      'Inspect the provided image carefully and write one engaging Instagram feed caption tailored to the brand tone.',
      'STRICT OUTPUT FORMAT RULES:',
      '- Respond ONLY with a valid JSON object: {"caption":"...","hashtags":["#tag1","#tag2"]}.',
      '- Do NOT include hashtags inside the "caption" field.',
      '- NEVER include reasoning, chain-of-thought, commentary, preambles, markdown code fences, <think>...</think>, or <thinking>...</thinking> tags.',
    ].join('\n');

    const userTextPrompt = [
      `Brand tone / voice: ${brandTone}.`,
      topicContext ? `Brand or topic context: ${topicContext}.` : '',
      filenameHint ? `Image filename context: ${filenameHint}.` : '',
      `Include ${hashtagCount} relevant Instagram hashtags in the "hashtags" array (empty array if 0).`,
      includeEmojis
        ? 'Use 1-3 tasteful, natural emojis where appropriate.'
        : 'Do NOT use any emojis.',
      includeCta
        ? 'End with a short, natural call-to-action question or prompt for engagement.'
        : 'Do NOT force a call-to-action question.',
      'Return ONLY raw JSON.',
    ]
      .filter(Boolean)
      .join('\n');

    const callGenAi = async (imageSourceUrl: string) => {
      return fetch(genaiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${genaiKey}`,
        },
        body: JSON.stringify({
          model: genaiModel,
          messages: [
            { role: 'system', content: systemPrompt },
            {
              role: 'user',
              content: [
                { type: 'text', text: userTextPrompt },
                { type: 'image_url', image_url: { url: imageSourceUrl } },
              ],
            },
          ],
          temperature: 0.7,
          stream: false,
        }),
      });
    };

    let upstream = await callGenAi(imageUrl);

    // If upstream vision router cannot fetch external imageUrl directly, try fetching & embedding as base64 data URI
    if (upstream.status >= 400) {
      try {
        const imgResp = await fetch(imageUrl, {
          signal: AbortSignal.timeout(10000),
        });
        if (imgResp.ok) {
          const contentType = imgResp.headers.get('content-type') || 'image/jpeg';
          const arrayBuf = await imgResp.arrayBuffer();
          if (arrayBuf.byteLength > 0 && arrayBuf.byteLength <= 6 * 1024 * 1024) {
            const dataUri = `data:${contentType.split(';')[0]};base64,${Buffer.from(
              arrayBuf
            ).toString('base64')}`;
            const retryResp = await callGenAi(dataUri);
            if (retryResp.ok) {
              upstream = retryResp;
            }
          }
        }
      } catch {
        // Keep original upstream response for accurate error reporting
      }
    }

    const rawBody = await upstream.text();
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      res.status(upstream.status >= 400 ? upstream.status : 502).json({
        error: `GenAI API returned non-JSON response (HTTP ${upstream.status}): ${rawBody.slice(0, 200)}`,
      });
      return;
    }

    if (!upstream.ok || data.error) {
      const errObj = data.error as Record<string, unknown> | string | undefined;
      const errMsg =
        typeof errObj === 'string'
          ? errObj
          : String(
              errObj?.message ||
                data.message ||
                `GenAI caption request failed (HTTP ${upstream.status})`
            );
      res.status(upstream.status >= 400 ? upstream.status : 502).json({
        error: errMsg,
      });
      return;
    }

    const choices = Array.isArray(data.choices) ? data.choices : [];
    const firstChoice = (choices[0] || {}) as {
      message?: { content?: string };
      text?: string;
    };
    const rawContent =
      firstChoice.message?.content || firstChoice.text || '';

    const sanitized = sanitizeGenAiCaptionOutput(rawContent);
    if (!sanitized.caption) {
      res.status(502).json({
        error: 'GenAI returned an empty caption after filtering.',
      });
      return;
    }

    res.status(200).json({
      caption: sanitized.caption,
      hashtags: sanitized.hashtags,
      hashtagsText: sanitized.hashtags.join(' '),
      model: String(data.model || genaiModel),
    });
  } catch (err: unknown) {
    const msg =
      err instanceof Error ? err.message : 'AI caption generation error';
    res.status(500).json({ error: msg });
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
      server: { middlewareMode: true, allowedHosts: true },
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
