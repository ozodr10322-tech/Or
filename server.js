import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_RESOURCES_DIR = path.join(__dirname, 'resources');
const DEFAULT_GROQ_BASE = 'https://api.groq.com/openai/v1';
const DEFAULT_CF_BASE = 'https://api.cloudflare.com/client/v4';
const DEFAULT_HF_FLUX_URL =
  'https://router.huggingface.co/hf-inference/models/black-forest-labs/FLUX.1-schnell';

const ALLOWED_CHAT_ROLES = new Set(['system', 'user', 'assistant']);
const LANG_ISO_REGEX = /^[a-z]{2}(?:-[A-Z]{2})?$/;
const BASE64_REGEX = /^[A-Za-z0-9+/=\s]+$/;

const MAX_CHAT_MESSAGES = 40;
const MAX_CHAT_TOTAL_CHARS = 32_000;
const MAX_SINGLE_MESSAGE_CHARS = 16_000;
const MAX_TERM_CHARS = 120;
const MAX_PROMPT_CHARS = 1_000;
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const MAX_RATE_BUCKETS = 10_000;

export function loadDotEnv(envPath = path.join(__dirname, '.env')) {
  const out = {};
  if (!fs.existsSync(envPath)) return out;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function buildConfig(env = process.env, resourcesDir = DEFAULT_RESOURCES_DIR) {
  const fileEnv = loadDotEnv();
  const merged = { ...fileEnv, ...env };
  const allowedOrigins = String(merged.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  return {
    port: Number(merged.PORT || 8787),
    host: merged.HOST || '0.0.0.0',
    clientToken: (merged.BACKEND_CLIENT_TOKEN || '').trim(),
    allowedOrigins,
    trustProxy: String(merged.TRUST_PROXY || '').toLowerCase() === 'true',
    groqApiKey: (merged.GROQ_API_KEY || '').trim(),
    groqChatModel: (merged.GROQ_CHAT_MODEL || 'llama-3.3-70b-versatile').trim(),
    groqFastModel: (merged.GROQ_FAST_MODEL || 'llama-3.1-8b-instant').trim(),
    groqWhisperModel: (merged.GROQ_WHISPER_MODEL || 'whisper-large-v3-turbo').trim(),
    groqTtsModel: (merged.GROQ_TTS_MODEL || 'canopylabs/orpheus-v1-english').trim(),
    cloudflareAccountId: (merged.CLOUDFLARE_ACCOUNT_ID || '').trim(),
    cloudflareApiToken: (merged.CLOUDFLARE_API_TOKEN || '').trim(),
    hfToken: (merged.HF_TOKEN || '').trim(),
    rateLimitWindowMs: Math.max(1000, Number(merged.RATE_LIMIT_WINDOW_MS || 60000)),
    rateLimitMaxRequests: Math.max(5, Number(merged.RATE_LIMIT_MAX_REQUESTS || 40)),
    rateLimitChatMax: Math.max(3, Number(merged.RATE_LIMIT_CHAT_MAX || 25)),
    rateLimitHeavyMax: Math.max(2, Number(merged.RATE_LIMIT_HEAVY_MAX || 10)),
    upstreamTimeoutMs: Math.max(3000, Number(merged.UPSTREAM_TIMEOUT_MS || 55000)),
    resourcesDir: path.resolve(resourcesDir)
  };
}

const RESOURCE_CATALOG = [
  {
    id: 'image_studio_pack',
    title: 'FLUX.1 schnell Studiya Resurslari',
    description: "Rasm yaratish uslublari, o'zbekcha-inglizcha prompt shablonlari va FLUX parametrlari",
    filename: 'image_studio_pack.json',
    contentType: 'application/json; charset=utf-8',
    requiredFor: 'IMAGE_STUDIO'
  },
  {
    id: 'map_region_pack',
    title: 'OpenStreetMap Hudud va Qoidalar Paketi',
    description: "O'zbekiston shaharlari koordinatalari, tile manzillari va ODbL litsenziya ma'lumotlari",
    filename: 'map_region_pack.json',
    contentType: 'application/json; charset=utf-8',
    requiredFor: 'MAP'
  },
  {
    id: 'extended_knowledge_pack',
    title: "Kengaytirilgan 9,100+ Savol-Javob Bazasi",
    description: "9 ta yo'nalish bo'yicha to'liq siqilgan bilimlar to'plami (Lazy Download)",
    filename: 'extended_knowledge_pack.tsv.gz',
    contentType: 'application/gzip',
    requiredFor: 'KNOWLEDGE'
  }
];

function resolveSafeResourcePath(resourcesDir, filename) {
  const baseDir = path.resolve(resourcesDir);
  const resolved = path.resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

function buildManifest(resourcesDir) {
  const packs = [];
  for (const item of RESOURCE_CATALOG) {
    const filePath = resolveSafeResourcePath(resourcesDir, item.filename);
    if (!filePath || !fs.existsSync(filePath)) continue;
    const buf = fs.readFileSync(filePath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const etag = `"${sha256.slice(0, 16)}"`;
    packs.push({
      id: item.id,
      title: item.title,
      description: item.description,
      filename: item.filename,
      contentType: item.contentType,
      requiredFor: item.requiredFor,
      sizeBytes: buf.length,
      sha256,
      etag,
      version: '2026.12.1',
      urlPath: `/api/resources/${item.id}`
    });
  }
  return { version: '2026.12.1', packs };
}

function timingSafeEqualToken(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    crypto.timingSafeEqual(a, a);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function extractClientToken(req) {
  const headerToken = String(req.headers['x-maksing-client-token'] || '').trim();
  if (headerToken) return headerToken;
  const auth = String(req.headers.authorization || '').trim();
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return '';
}

function getClientIp(req, trustProxy) {
  if (trustProxy) {
    const xff = String(req.headers['x-forwarded-for'] || '').trim();
    if (xff) {
      const first = xff.split(',')[0].trim();
      if (first && first.length <= 64) return first;
    }
  }
  return String(req.socket?.remoteAddress || 'unknown');
}

function applySecurityHeaders(res, req, config) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Maksing-Client-Token, Range, If-None-Match');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');

  const origin = String(req.headers.origin || '').trim();
  if (config.allowedOrigins.length > 0) {
    if (origin && config.allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
  } else if (!config.clientToken) {
    // Allow wildcard CORS only when client-token auth is not active (local/public dev mode).
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
}

function jsonResponse(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('Payload too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const err = new Error('JSON object required');
      err.statusCode = 400;
      throw err;
    }
    return parsed;
  } catch (err) {
    if (err.statusCode) throw err;
    const parseErr = new Error('Invalid JSON body');
    parseErr.statusCode = 400;
    throw parseErr;
  }
}

function createRateLimiter(windowMs, maxRequests, maxBuckets = MAX_RATE_BUCKETS) {
  const buckets = new Map();
  let lastSweepAt = Date.now();

  function sweep(now) {
    if (now - lastSweepAt < windowMs && buckets.size < maxBuckets) return;
    lastSweepAt = now;
    for (const [key, entry] of buckets.entries()) {
      if (now > entry.resetAt) buckets.delete(key);
    }
    // Bound worst-case memory even during a distributed IP flood.
    while (buckets.size >= maxBuckets) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  }

  return function checkRateLimit(bucketKey) {
    const now = Date.now();
    sweep(now);
    const existing = buckets.get(bucketKey);
    if (!existing || now > existing.resetAt) {
      buckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
      return { allowed: true, remaining: maxRequests - 1 };
    }
    if (existing.count >= maxRequests) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)) };
    }
    existing.count += 1;
    return { allowed: true, remaining: maxRequests - existing.count };
  };
}

function validateChatMessages(rawMessages) {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return { ok: false, message: 'messages majburiy.' };
  }
  if (rawMessages.length > MAX_CHAT_MESSAGES) {
    return { ok: false, message: `Juda ko'p xabar (maksimum ${MAX_CHAT_MESSAGES}).` };
  }
  const sanitized = [];
  let totalChars = 0;
  for (const item of rawMessages) {
    if (!item || typeof item !== 'object') {
      return { ok: false, message: "messages elementlari noto'g'ri." };
    }
    const role = String(item.role || '').trim().toLowerCase();
    if (!ALLOWED_CHAT_ROLES.has(role)) {
      return { ok: false, message: `Ruxsat etilmagan rol: ${role}` };
    }
    if (typeof item.content !== 'string') {
      return { ok: false, message: 'content matn bo‘lishi shart.' };
    }
    const content = item.content.slice(0, MAX_SINGLE_MESSAGE_CHARS);
    totalChars += content.length;
    if (totalChars > MAX_CHAT_TOTAL_CHARS) {
      return { ok: false, message: `Umumiy matn hajmi juda katta (maksimum ${MAX_CHAT_TOTAL_CHARS} belgi).` };
    }
    sanitized.push({ role, content });
  }
  return { ok: true, messages: sanitized };
}

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function makeTimeoutSignal(timeoutMs) {
  return typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined;
}

export function createMaksingServer({
  config = buildConfig(),
  fetchImpl = globalThis.fetch
} = {}) {
  const checkGlobalLimit = createRateLimiter(config.rateLimitWindowMs, config.rateLimitMaxRequests);
  const checkChatLimit = createRateLimiter(config.rateLimitWindowMs, config.rateLimitChatMax);
  const checkHeavyLimit = createRateLimiter(config.rateLimitWindowMs, config.rateLimitHeavyMax);

  const allowedChatModels = new Set([config.groqChatModel, config.groqFastModel].filter(Boolean));

  const server = http.createServer(async (req, res) => {
    applySecurityHeaders(res, req, config);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    let urlObj;
    try {
      urlObj = new URL(req.url || '/', 'http://localhost');
    } catch {
      return jsonResponse(res, 400, { error: 'INVALID_URL', message: "So'rov manzili noto'g'ri." });
    }
    const pathname = urlObj.pathname;

    // Optional shared client token gate (timing-safe; disabled unless BACKEND_CLIENT_TOKEN is set)
    if (config.clientToken && pathname.startsWith('/api/')) {
      const provided = extractClientToken(req);
      if (!timingSafeEqualToken(provided, config.clientToken)) {
        return jsonResponse(res, 401, {
          error: 'UNAUTHORIZED_CLIENT',
          message: 'Noto‘g‘ri yoki kiritilmagan X-Maksing-Client-Token.'
        });
      }
    }

    const clientIp = getClientIp(req, config.trustProxy);
    const rate = checkGlobalLimit(clientIp);
    if (!rate.allowed) {
      return jsonResponse(res, 429, {
        error: 'BACKEND_RATE_LIMIT',
        message: `Backend so'rov limiti oshdi. ${rate.retryAfterSec} soniyadan keyin urinib ko'ring.`
      }, { 'Retry-After': String(rate.retryAfterSec) });
    }

    try {
      // 1. Health endpoint
      if (req.method === 'GET' && pathname === '/health') {
        return jsonResponse(res, 200, {
          ok: true,
          service: 'maksing-online-backend',
          version: '2.1.0',
          mode: 'online-only',
          authEnabled: Boolean(config.clientToken),
          time: new Date().toISOString()
        });
      }

      // 2. Honest Service & Free-Tier Capabilities Status
      if (req.method === 'GET' && pathname === '/api/services') {
        const hasGroq = Boolean(config.groqApiKey);
        const hasCloudflare = Boolean(config.cloudflareAccountId && config.cloudflareApiToken);
        const hasHf = Boolean(config.hfToken);
        const manifest = buildManifest(config.resourcesDir);

        return jsonResponse(res, 200, {
          ok: true,
          services: {
            groq: {
              configured: hasGroq,
              chatModel: config.groqChatModel,
              fastModel: config.groqFastModel,
              whisperModel: config.groqWhisperModel,
              ttsModel: config.groqTtsModel,
              freeTierDisclosure:
                "Groq bepul tarifi tashkilot darajasida RPM/RPD/TPM/TPD cheklovlariga ega; limit oshganda HTTP 429 qaytadi. GROQ_API_KEY talab qilinadi."
            },
            fluxSchnell: {
              configured: hasCloudflare || hasHf,
              primaryProvider: hasCloudflare
                ? 'Cloudflare Workers AI (@cf/black-forest-labs/flux-1-schnell)'
                : hasHf
                  ? 'Hugging Face Inference Providers (pullik/PRO kredit talab qiladi)'
                  : 'Sozlanmagan',
              cloudflareConfigured: hasCloudflare,
              huggingfaceConfigured: hasHf,
              freeTierDisclosure:
                "Cloudflare Workers AI kuniga 10,000 Neurons bepul beradi (~4.80/tile + ~9.60/step). Hugging Face Router bepul kredit bermaydi (kreditsiz HTTP 402 qaytadi)."
            },
            openStreetMap: {
              configured: true,
              requiresApiKey: false,
              attribution: '© OpenStreetMap contributors',
              freeTierDisclosure:
                "OpenStreetMap API kalitsiz bepul, lekin Nominatim uchun max 1 so'rov/soniya, noyob User-Agent, tile keshlash va ODbL mualliflik yozuvi majburiy."
            },
            longSpeakingV2: {
              exists: false,
              configured: false,
              honestNote:
                "Long Speaking V2 rasmiy ommaviy API yoki model sifatida mavjud emas. Ovozli muloqot Android SpeechRecognizer + Groq Whisper STT (server orqali) + Android TTS orqali ishlaydi."
            }
          },
          lazyResources: manifest
        });
      }

      // 3. Lazy Download Manifest & Partial-Range Resource Streaming
      if (req.method === 'GET' && pathname === '/api/resources/manifest') {
        return jsonResponse(res, 200, buildManifest(config.resourcesDir));
      }

      if (req.method === 'GET' && pathname.startsWith('/api/resources/')) {
        let id;
        try {
          id = decodeURIComponent(pathname.slice('/api/resources/'.length));
        } catch {
          return jsonResponse(res, 400, { error: 'INVALID_RESOURCE_ID', message: "Resurs ID noto'g'ri." });
        }
        const manifest = buildManifest(config.resourcesDir);
        const pack = manifest.packs.find((p) => p.id === id);
        if (!pack) {
          return jsonResponse(res, 404, { error: 'RESOURCE_NOT_FOUND', message: 'Resurs topilmadi.' });
        }

        const filePath = resolveSafeResourcePath(config.resourcesDir, pack.filename);
        if (!filePath || !fs.existsSync(filePath)) {
          return jsonResponse(res, 404, { error: 'RESOURCE_NOT_FOUND', message: 'Resurs fayli topilmadi.' });
        }

        const ifNoneMatch = String(req.headers['if-none-match'] || '').trim();
        if (ifNoneMatch && ifNoneMatch === pack.etag) {
          res.writeHead(304, {
            ETag: pack.etag,
            'Cache-Control': 'public, max-age=604800'
          });
          res.end();
          return;
        }

        const stat = fs.statSync(filePath);
        const total = stat.size;
        const rangeHeader = req.headers.range;

        if (rangeHeader && String(rangeHeader).startsWith('bytes=')) {
          const rangeSpec = String(rangeHeader).replace('bytes=', '').trim();
          const [rawStart, rawEnd] = rangeSpec.split('-');
          const start = rawStart === '' ? 0 : Number(rawStart);
          const end = rawEnd === '' ? total - 1 : Math.min(total - 1, Number(rawEnd));

          if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= total || end < start) {
            res.writeHead(416, { 'Content-Range': `bytes */${total}` });
            res.end();
            return;
          }

          const chunkSize = end - start + 1;
          res.writeHead(206, {
            'Content-Type': pack.contentType,
            'Content-Length': chunkSize,
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Accept-Ranges': 'bytes',
            ETag: pack.etag,
            'X-Resource-Version': pack.version,
            'Cache-Control': 'public, max-age=604800'
          });
          fs.createReadStream(filePath, { start, end }).pipe(res);
          return;
        }

        res.writeHead(200, {
          'Content-Type': pack.contentType,
          'Content-Length': total,
          'Accept-Ranges': 'bytes',
          ETag: pack.etag,
          'X-Resource-Version': pack.version,
          'Cache-Control': 'public, max-age=604800'
        });
        fs.createReadStream(filePath).pipe(res);
        return;
      }

      // 4. Groq Chat Completions Proxy (Streaming SSE or JSON)
      if (req.method === 'POST' && pathname === '/api/chat') {
        const chatRate = checkChatLimit(`chat:${clientIp}`);
        if (!chatRate.allowed) {
          return jsonResponse(res, 429, {
            error: 'CHAT_RATE_LIMIT',
            message: `Chat so'rov limiti oshdi. ${chatRate.retryAfterSec} soniyadan keyin urinib ko'ring.`
          }, { 'Retry-After': String(chatRate.retryAfterSec) });
        }
        if (!config.groqApiKey) {
          return jsonResponse(res, 503, {
            error: 'GROQ_API_KEY_NOT_CONFIGURED',
            message: 'Serverda GROQ_API_KEY sozlanmagan. backend/.env fayliga Groq API kalitini kiriting.'
          });
        }
        const body = await readJsonBody(req);
        const validation = validateChatMessages(body.messages);
        if (!validation.ok) {
          return jsonResponse(res, 400, { error: 'INVALID_REQUEST', message: validation.message });
        }

        const wantStream = body.stream !== false;
        const modelTier = typeof body.modelTier === 'string' ? body.modelTier.trim().toLowerCase() : '';
        let requestedModel = modelTier === 'fast' ? config.groqFastModel : config.groqChatModel;
        if (typeof body.model === 'string' && body.model.trim()) {
          const candidate = body.model.trim();
          if (!allowedChatModels.has(candidate)) {
            return jsonResponse(res, 400, {
              error: 'MODEL_NOT_ALLOWED',
              message: `Ruxsat etilmagan model: ${candidate.slice(0, 80)}`
            });
          }
          requestedModel = candidate;
        }

        const temperature = clampNumber(body.temperature, 0, 2, 0.65);
        const maxTokens = Math.round(clampNumber(body.max_tokens, 16, 4096, 1400));

        const callGroq = async (modelId) => fetchImpl(`${DEFAULT_GROQ_BASE}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.groqApiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: modelId,
            messages: validation.messages,
            temperature,
            max_completion_tokens: maxTokens,
            stream: wantStream
          }),
          signal: makeTimeoutSignal(config.upstreamTimeoutMs)
        });

        const upstreamStartMs = Date.now();
        let activeModel = requestedModel;
        let upstream = await callGroq(requestedModel);
        if ((upstream.status === 429 || upstream.status >= 500) && requestedModel !== config.groqFastModel) {
          activeModel = config.groqFastModel;
          upstream = await callGroq(config.groqFastModel);
        }
        const upstreamHeaderMs = Date.now() - upstreamStartMs;

        if (!upstream.ok) {
          const errText = await upstream.text();
          return jsonResponse(res, upstream.status, {
            error: upstream.status === 429 ? 'GROQ_RATE_LIMIT' : 'GROQ_UPSTREAM_ERROR',
            message: errText.slice(0, 300)
          });
        }

        if (wantStream && upstream.body) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-store',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
            'X-Maksing-Model': activeModel,
            'X-Maksing-Upstream-Ms': String(upstreamHeaderMs)
          });
          for await (const chunk of upstream.body) {
            if (res.writableEnded || res.destroyed) break;
            res.write(chunk);
          }
          if (!res.writableEnded) res.end();
          return;
        }

        const data = await upstream.json();
        return jsonResponse(res, 200, data, {
          'X-Maksing-Model': activeModel,
          'X-Maksing-Upstream-Ms': String(upstreamHeaderMs)
        });
      }

      // 5. Groq 6-Language Dictionary Lookup (JSON mode)
      if (req.method === 'POST' && pathname === '/api/dictionary/6lang') {
        if (!config.groqApiKey) {
          return jsonResponse(res, 503, {
            error: 'GROQ_API_KEY_NOT_CONFIGURED',
            message: 'Serverda GROQ_API_KEY sozlanmagan.'
          });
        }
        const body = await readJsonBody(req);
        const term = String(body.term || '').trim().slice(0, MAX_TERM_CHARS);
        if (!term) {
          return jsonResponse(res, 400, { error: 'INVALID_REQUEST', message: 'term majburiy.' });
        }

        const systemPrompt =
          'You are a precise 6-language lexicographer. Respond ONLY with a valid JSON object having exact keys: uzWord, pos, uzDefinition, uzExample, ru, en, zh, zhPinyin, de, fr.';
        const userPrompt =
          `Analyze "${term}" and return accurate Uzbek Latin (uzWord, pos, uzDefinition, uzExample) and translations in ru, en, zh (Simplified Hanzi), zhPinyin, de, fr.` +
          (body.existingHint ? ` Context: ${String(body.existingHint).slice(0, 240)}` : '');

        const upstream = await fetchImpl(`${DEFAULT_GROQ_BASE}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.groqApiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: config.groqFastModel,
            response_format: { type: 'json_object' },
            temperature: 0.2,
            max_completion_tokens: 512,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt }
            ]
          }),
          signal: makeTimeoutSignal(25_000)
        });

        if (!upstream.ok) {
          const errText = await upstream.text();
          return jsonResponse(res, upstream.status, { error: 'GROQ_UPSTREAM_ERROR', message: errText.slice(0, 300) });
        }
        const data = await upstream.json();
        const content = data?.choices?.[0]?.message?.content || '{}';
        try {
          const parsed = JSON.parse(content);
          return jsonResponse(res, 200, parsed);
        } catch {
          return jsonResponse(res, 502, { error: 'INVALID_LLM_JSON', message: 'Groq JSON formatida javob bermadi.' });
        }
      }

      // 6. Groq Image Prompt Translation (UZ -> vivid English for FLUX.1 schnell)
      if (req.method === 'POST' && pathname === '/api/image/translate-prompt') {
        if (!config.groqApiKey) {
          return jsonResponse(res, 503, {
            error: 'GROQ_API_KEY_NOT_CONFIGURED',
            message: 'Serverda GROQ_API_KEY sozlanmagan.'
          });
        }
        const body = await readJsonBody(req);
        const rawPrompt = String(body.prompt || '').trim().slice(0, 600);
        if (!rawPrompt) {
          return jsonResponse(res, 400, { error: 'INVALID_REQUEST', message: 'prompt majburiy.' });
        }
        const lighting = body.lightingModifier ? String(body.lightingModifier).slice(0, 180) : '';
        const style = body.styleModifier ? String(body.styleModifier).slice(0, 180) : '';

        const instruction = [
          'Translate this image description into a concise, hyper-accurate single-line English prompt for FLUX.1 schnell.',
          'Preserve every subject, clothing, color, count, action, and setting accurately.',
          lighting ? `Lighting: ${lighting}.` : '',
          style ? `Style: ${style}.` : '',
          body.enhancePrompt ? 'Slightly enrich photographic clarity.' : 'Translate strictly without extra buzzwords.',
          'Return ONLY the single-line English prompt.',
          `Input: "${rawPrompt}"`
        ].filter(Boolean).join('\n');

        const upstream = await fetchImpl(`${DEFAULT_GROQ_BASE}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.groqApiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: config.groqFastModel,
            temperature: 0.35,
            max_completion_tokens: 200,
            messages: [{ role: 'user', content: instruction }]
          }),
          signal: makeTimeoutSignal(25_000)
        });

        if (!upstream.ok) {
          const errText = await upstream.text();
          return jsonResponse(res, upstream.status, { error: 'GROQ_UPSTREAM_ERROR', message: errText.slice(0, 300) });
        }
        const data = await upstream.json();
        const englishPrompt = String(data?.choices?.[0]?.message?.content || '')
          .replace(/\s+/g, ' ')
          .trim();
        return jsonResponse(res, 200, { englishPrompt });
      }

      // 7. Groq Whisper Audio Transcription (STT)
      if (req.method === 'POST' && pathname === '/api/audio/transcriptions') {
        const heavyRate = checkHeavyLimit(`stt:${clientIp}`);
        if (!heavyRate.allowed) {
          return jsonResponse(res, 429, {
            error: 'STT_RATE_LIMIT',
            message: `Ovoz so'rov limiti oshdi. ${heavyRate.retryAfterSec} soniyadan keyin urinib ko'ring.`
          }, { 'Retry-After': String(heavyRate.retryAfterSec) });
        }
        if (!config.groqApiKey) {
          return jsonResponse(res, 503, {
            error: 'GROQ_API_KEY_NOT_CONFIGURED',
            message: 'Serverda GROQ_API_KEY sozlanmagan.'
          });
        }
        const body = await readJsonBody(req, 12 * 1024 * 1024);
        const audioBase64 = String(body.audioBase64 || '').trim();
        if (!audioBase64 || !BASE64_REGEX.test(audioBase64)) {
          return jsonResponse(res, 400, { error: 'INVALID_REQUEST', message: "audioBase64 noto'g'ri yoki bo'sh." });
        }
        const audioBuffer = Buffer.from(audioBase64, 'base64');
        if (audioBuffer.length === 0 || audioBuffer.length > MAX_AUDIO_BYTES) {
          return jsonResponse(res, 400, { error: 'INVALID_AUDIO_SIZE', message: "Audio hajmi 1 B — 8 MB oralig'ida bo'lishi kerak." });
        }
        const form = new FormData();
        form.append('file', new Blob([audioBuffer], { type: 'audio/wav' }), 'speech.wav');
        form.append('model', config.groqWhisperModel);
        if (body.language) {
          const langCode = String(body.language).trim();
          if (LANG_ISO_REGEX.test(langCode)) {
            form.append('language', langCode);
          }
        }

        const upstream = await fetchImpl(`${DEFAULT_GROQ_BASE}/audio/transcriptions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${config.groqApiKey}` },
          body: form,
          signal: makeTimeoutSignal(30_000)
        });
        if (!upstream.ok) {
          const errText = await upstream.text();
          return jsonResponse(res, upstream.status, { error: 'GROQ_STT_ERROR', message: errText.slice(0, 300) });
        }
        const data = await upstream.json();
        return jsonResponse(res, 200, data);
      }

      // 8. FLUX.1 schnell Image Generation (Cloudflare Workers AI primary + HF Router optional fallback)
      if (req.method === 'POST' && pathname === '/api/image/generate') {
        const heavyRate = checkHeavyLimit(`img:${clientIp}`);
        if (!heavyRate.allowed) {
          return jsonResponse(res, 429, {
            error: 'IMAGE_RATE_LIMIT',
            message: `Rasm yaratish limiti oshdi. ${heavyRate.retryAfterSec} soniyadan keyin urinib ko'ring.`
          }, { 'Retry-After': String(heavyRate.retryAfterSec) });
        }
        const hasCf = Boolean(config.cloudflareAccountId && config.cloudflareApiToken);
        const hasHf = Boolean(config.hfToken);
        if (!hasCf && !hasHf) {
          return jsonResponse(res, 503, {
            error: 'FLUX_NOT_CONFIGURED',
            message:
              'FLUX.1 schnell uchun serverda CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN (kuniga 10,000 Neurons bepul) yoki pullik HF_TOKEN sozlang.'
          });
        }

        const body = await readJsonBody(req);
        const prompt = String(body.prompt || '').trim().slice(0, MAX_PROMPT_CHARS);
        if (!prompt) {
          return jsonResponse(res, 400, { error: 'INVALID_REQUEST', message: 'prompt majburiy.' });
        }
        const steps = Math.round(clampNumber(body.steps, 1, 8, 4));

        if (hasCf) {
          const cfUrl = `${DEFAULT_CF_BASE}/accounts/${encodeURIComponent(config.cloudflareAccountId)}/ai/run/@cf/black-forest-labs/flux-1-schnell`;
          const cfResp = await fetchImpl(cfUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${config.cloudflareApiToken}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ prompt, steps }),
            signal: makeTimeoutSignal(45_000)
          });

          if (cfResp.ok) {
            const ct = String(cfResp.headers.get('content-type') || '').toLowerCase();
            if (ct.includes('application/json')) {
              const json = await cfResp.json();
              const b64 = json?.result?.image;
              if (b64) {
                const imgBuf = Buffer.from(b64, 'base64');
                res.writeHead(200, {
                  'Content-Type': 'image/png',
                  'Content-Length': imgBuf.length,
                  'Cache-Control': 'no-store',
                  'X-Flux-Provider': 'cloudflare-workers-ai'
                });
                res.end(imgBuf);
                return;
              }
            } else {
              const imgBuf = Buffer.from(await cfResp.arrayBuffer());
              res.writeHead(200, {
                'Content-Type': ct.startsWith('image/') ? ct : 'image/png',
                'Content-Length': imgBuf.length,
                'Cache-Control': 'no-store',
                'X-Flux-Provider': 'cloudflare-workers-ai'
              });
              res.end(imgBuf);
              return;
            }
          } else if (!hasHf) {
            const errText = await cfResp.text();
            return jsonResponse(res, cfResp.status, {
              error: cfResp.status === 429 ? 'CLOUDFLARE_NEURONS_LIMIT' : 'CLOUDFLARE_FLUX_ERROR',
              message: errText.slice(0, 300)
            });
          }
        }

        if (hasHf) {
          const hfResp = await fetchImpl(DEFAULT_HF_FLUX_URL, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${config.hfToken}`,
              'Content-Type': 'application/json',
              Accept: 'image/png'
            },
            body: JSON.stringify({
              inputs: prompt,
              parameters: {
                num_inference_steps: steps,
                guidance_scale: 0.0
              }
            }),
            signal: makeTimeoutSignal(45_000)
          });
          if (!hfResp.ok) {
            const errText = await hfResp.text();
            return jsonResponse(res, hfResp.status, {
              error: hfResp.status === 402 ? 'HF_PAYMENT_REQUIRED' : 'HF_FLUX_ERROR',
              message: errText.slice(0, 300)
            });
          }
          const imgBuf = Buffer.from(await hfResp.arrayBuffer());
          const ct = String(hfResp.headers.get('content-type') || 'image/png');
          res.writeHead(200, {
            'Content-Type': ct.startsWith('image/') ? ct : 'image/png',
            'Content-Length': imgBuf.length,
            'Cache-Control': 'no-store',
            'X-Flux-Provider': 'huggingface-router'
          });
          res.end(imgBuf);
          return;
        }
      }

      return jsonResponse(res, 404, { error: 'NOT_FOUND', message: "Noma'lum manzil." });
    } catch (err) {
      const status = err?.statusCode || (err?.name === 'TimeoutError' ? 504 : 500);
      if (status >= 500) {
        return jsonResponse(res, status, {
          error: status === 504 ? 'UPSTREAM_TIMEOUT' : 'SERVER_ERROR',
          message: status === 504 ? 'Tashqi server javobi kutish vaqti tugadi.' : 'Ichki server xatosi.'
        });
      }
      return jsonResponse(res, status, {
        error: 'REQUEST_ERROR',
        message: err?.message || "So'rov xatosi."
      });
    }
  });

  server.headersTimeout = 20_000;
  server.requestTimeout = 70_000;
  server.keepAliveTimeout = 10_000;
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const cfg = buildConfig();
  if (!cfg.clientToken) {
    console.warn('[MAKSING Backend] Warning: BACKEND_CLIENT_TOKEN is empty; /api/* routes are open to rate-limited callers.');
  }
  const server = createMaksingServer({ config: cfg });
  server.listen(cfg.port, cfg.host, () => {
    console.log(`[MAKSING Backend] Listening on http://${cfg.host}:${cfg.port} (online-only proxy v2.1.0)`);
  });
}
