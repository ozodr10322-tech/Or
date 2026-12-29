import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildConfig, createMaksingServer } from './server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const RESOURCES_DIR = path.join(__dirname, 'resources');

async function startTestServer(envOverrides = {}, fetchImpl) {
  const config = buildConfig({ PORT: '0', ...envOverrides }, RESOURCES_DIR);
  const server = createMaksingServer({ config, fetchImpl });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return { server, baseUrl };
}

describe('MAKSING AI Secure Online Backend Proxy', () => {
  it('reports honest service status including unconfigured keys and non-existent Long Speaking V2', async () => {
    const { server, baseUrl } = await startTestServer({
      GROQ_API_KEY: '',
      CLOUDFLARE_ACCOUNT_ID: '',
      CLOUDFLARE_API_TOKEN: '',
      HF_TOKEN: ''
    });

    try {
      const healthResp = await fetch(`${baseUrl}/health`);
      assert.equal(healthResp.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(healthResp.headers.get('x-frame-options'), 'DENY');
      const health = await healthResp.json();
      assert.equal(health.ok, true);
      assert.equal(health.mode, 'online-only');

      const servicesResp = await fetch(`${baseUrl}/api/services`).then((r) => r.json());
      assert.equal(servicesResp.services.groq.configured, false);
      assert.equal(servicesResp.services.fluxSchnell.configured, false);
      assert.equal(servicesResp.services.openStreetMap.requiresApiKey, false);
      assert.equal(servicesResp.services.longSpeakingV2.exists, false);
      assert.ok(servicesResp.lazyResources.packs.length >= 3);

      // Chat and FLUX must return honest 503 when server API keys are not configured
      const chat503 = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'Salom' }], stream: false })
      });
      assert.equal(chat503.status, 503);

      const flux503 = await fetch(`${baseUrl}/api/image/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'Samarkand' })
      });
      assert.equal(flux503.status, 503);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('supports HTTP 206 Partial Content Resume and ETag 304 caching on Lazy Resources', async () => {
    const { server, baseUrl } = await startTestServer({});
    try {
      const manifest = await fetch(`${baseUrl}/api/resources/manifest`).then((r) => r.json());
      const pack = manifest.packs.find((p) => p.id === 'extended_knowledge_pack');
      assert.ok(pack && pack.sizeBytes > 10000);

      // Fetch first 500 bytes
      const part1 = await fetch(`${baseUrl}/api/resources/extended_knowledge_pack`, {
        headers: { Range: 'bytes=0-499' }
      });
      assert.equal(part1.status, 206);
      assert.equal(part1.headers.get('content-range'), `bytes 0-499/${pack.sizeBytes}`);
      const buf1 = Buffer.from(await part1.arrayBuffer());
      assert.equal(buf1.length, 500);

      // Resume from byte 500 to end
      const part2 = await fetch(`${baseUrl}/api/resources/extended_knowledge_pack`, {
        headers: { Range: `bytes=500-${pack.sizeBytes - 1}` }
      });
      assert.equal(part2.status, 206);
      const buf2 = Buffer.from(await part2.arrayBuffer());
      const combined = Buffer.concat([buf1, buf2]);
      const original = fs.readFileSync(path.join(RESOURCES_DIR, pack.filename));
      assert.equal(Buffer.compare(combined, original), 0);

      // ETag 304 Not Modified check
      const notMod = await fetch(`${baseUrl}/api/resources/extended_knowledge_pack`, {
        headers: { 'If-None-Match': pack.etag }
      });
      assert.equal(notMod.status, 304);

      // Traversal / malformed resource ID must be rejected
      const traversal = await fetch(`${baseUrl}/api/resources/..%2Fserver.js`);
      assert.equal(traversal.status, 404);
      const badEncoding = await fetch(`${baseUrl}/api/resources/%E0%A4%A`);
      assert.equal(badEncoding.status, 400);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('proxies Groq chat (JSON + SSE stream), 6-language dictionary, Whisper STT, and Cloudflare FLUX.1 schnell', async () => {
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const mockFetch = async (url, opts) => {
      if (String(url).includes('/chat/completions')) {
        const body = JSON.parse(opts.body);
        if (body.stream === true) {
          const encoder = new TextEncoder();
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Salom "}}]}\n\n'));
              controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"streaming!"}}]}\n\n'));
              controller.enqueue(encoder.encode('data: [DONE]\n\n'));
              controller.close();
            }
          });
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' }
          });
        }
        if (body.response_format?.type === 'json_object') {
          return new Response(JSON.stringify({
            choices: [{
              message: {
                content: JSON.stringify({
                  uzWord: 'matonat',
                  pos: 'ot',
                  uzDefinition: "Qiyinchilikka qaramay qat'iy intilish.",
                  uzExample: 'Matonat muvaffaqiyat kaliti.',
                  ru: 'настойчивость',
                  en: 'perseverance',
                  zh: '毅力',
                  zhPinyin: 'yìlì',
                  de: 'Ausdauer',
                  fr: 'persévérance'
                })
              }
            }]
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'Salom! Groq orqali tayyor javob.' } }]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      if (String(url).includes('/audio/transcriptions')) {
        return new Response(JSON.stringify({ text: 'Toshkent haqida aytib ber' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      if (String(url).includes('@cf/black-forest-labs/flux-1-schnell')) {
        return new Response(JSON.stringify({
          success: true,
          result: { image: fakePng.toString('base64') }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      return new Response('not found', { status: 404 });
    };

    const { server, baseUrl } = await startTestServer({
      GROQ_API_KEY: 'test_groq_key',
      CLOUDFLARE_ACCOUNT_ID: 'cf_acc',
      CLOUDFLARE_API_TOKEN: 'cf_tok'
    }, mockFetch);

    try {
      const chatResp = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'Salom' }], modelTier: 'fast', stream: false })
      });
      assert.equal(chatResp.headers.get('x-maksing-model'), 'llama-3.1-8b-instant');
      assert.ok(chatResp.headers.get('x-maksing-upstream-ms') !== null);
      const chatRes = await chatResp.json();
      assert.equal(chatRes.choices[0].message.content, 'Salom! Groq orqali tayyor javob.');

      // SSE streaming verification
      const sseResp = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'Salom' }], stream: true })
      });
      assert.equal(sseResp.status, 200);
      assert.ok((sseResp.headers.get('content-type') || '').includes('text/event-stream'));
      const sseText = await sseResp.text();
      assert.ok(sseText.includes('"Salom "'));
      assert.ok(sseText.includes('"streaming!"'));
      assert.ok(sseText.includes('[DONE]'));

      // Unapproved model ID must be rejected
      const badModel = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'Hi' }], model: 'unauthorized-expensive-model', stream: false })
      });
      assert.equal(badModel.status, 400);

      const dictRes = await fetch(`${baseUrl}/api/dictionary/6lang`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ term: 'perseverance' })
      }).then((r) => r.json());
      assert.equal(dictRes.uzWord, 'matonat');
      assert.equal(dictRes.zh, '毅力');

      const sttRes = await fetch(`${baseUrl}/api/audio/transcriptions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioBase64: Buffer.from('RIFFtest').toString('base64'), language: 'uz' })
      }).then((r) => r.json());
      assert.equal(sttRes.text, 'Toshkent haqida aytib ber');

      const imgResp = await fetch(`${baseUrl}/api/image/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'Samarkand dome', steps: 4 })
      });
      assert.equal(imgResp.status, 200);
      assert.equal(imgResp.headers.get('x-flux-provider'), 'cloudflare-workers-ai');
      const imgBuf = Buffer.from(await imgResp.arrayBuffer());
      assert.equal(Buffer.compare(imgBuf, fakePng), 0);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('enforces timing-safe client token auth, CORS allowlist, input validation, and per-route rate limiting', async () => {
    const { server, baseUrl } = await startTestServer({
      BACKEND_CLIENT_TOKEN: 'maksing_secret_tok_12345',
      ALLOWED_ORIGINS: 'https://maksing.example',
      RATE_LIMIT_MAX_REQUESTS: '20',
      RATE_LIMIT_CHAT_MAX: '3',
      GROQ_API_KEY: 'test_groq_key'
    }, async () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    }));

    try {
      // Missing token -> 401 and no wildcard CORS
      const unauth = await fetch(`${baseUrl}/api/services`, {
        headers: { Origin: 'https://evil.example' }
      });
      assert.equal(unauth.status, 401);
      assert.equal(unauth.headers.get('access-control-allow-origin'), null);

      // Wrong token -> 401
      const wrong = await fetch(`${baseUrl}/api/services`, {
        headers: { 'X-Maksing-Client-Token': 'wrong' }
      });
      assert.equal(wrong.status, 401);

      // Valid token + allowed origin -> 200
      const ok = await fetch(`${baseUrl}/api/services`, {
        headers: {
          'X-Maksing-Client-Token': 'maksing_secret_tok_12345',
          Origin: 'https://maksing.example'
        }
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.headers.get('access-control-allow-origin'), 'https://maksing.example');

      // Bearer token works too + invalid role rejected
      const badRole = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer maksing_secret_tok_12345',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ messages: [{ role: 'admin', content: 'hack' }], stream: false })
      });
      assert.equal(badRole.status, 400);

      // Per-route chat rate limit trips at 4th call (limit = 3)
      const sendChat = () => fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: {
          'X-Maksing-Client-Token': 'maksing_secret_tok_12345',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'salom' }], stream: false })
      });
      assert.equal((await sendChat()).status, 200);
      assert.equal((await sendChat()).status, 200);
      const limited = await sendChat();
      assert.equal(limited.status, 429);
      assert.ok(limited.headers.get('retry-after'));
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
