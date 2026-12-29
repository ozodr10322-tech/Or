# MAKSING AI Secure Online Backend Proxy (`v2.1.0`)

Bu server **MAKSING AI (Online-Only + Lazy Download)** Android ilovasi uchun barcha maxfiy API kalitlarini APK tashqarisida — server tomonida xavfsiz saqlash va so‘rovlarni himoyalash uchun mo‘ljallangan (hech qanday tashqi npm kutubxonasiz, faqat Node.js >= 20 standart modullari).

## Xavfsizlik va barqarorlik choralari

- **Timing-safe autentifikatsiya:** `BACKEND_CLIENT_TOKEN` sozlanganda barcha `/api/*` endpointlar `X-Maksing-Client-Token` yoki `Authorization: Bearer <token>` ni `crypto.timingSafeEqual` bilan tekshiradi.
- **CORS nazorati:** `ALLOWED_ORIGINS` berilganda faqat ro‘yxatdagi manzillarga ruxsat beriladi; tokenli rejimda wildcard `*` yuborilmaydi.
- **Xavfsizlik sarlavhalari:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, JSON javoblarda `Cache-Control: no-store`.
- **Cheklangan va yo‘nalishli rate limiting:** Xotiradan oqmaydigan (`sweep` + max bucket chegarasi) IP limiter — umumiy (`RATE_LIMIT_MAX_REQUESTS`), chat (`RATE_LIMIT_CHAT_MAX`) va og‘ir STT/FLUX (`RATE_LIMIT_HEAVY_MAX`) limitlari alohida ishlaydi.
- **Kiritilgan ma'lumotlarni tekshirish:** `messages` rollari/uzunligi, model allowlist (`GROQ_CHAT_MODEL`, `GROQ_FAST_MODEL`), base64 va audio hajm chegarasi (8 MB), til ISO formati, `steps` (1–8), `temperature` (0–2), `max_tokens` (16–4096).
- **Fayl yo‘lini himoyalash:** `/api/resources/:id` yo‘li `path.resolve` + `baseDir + path.sep` chegarasi bilan tekshiriladi; `decodeURIComponent` xatolari 400 bilan qaytariladi.
- **Tashqi so‘rov taymautlari:** `AbortSignal.timeout(...)` va server socket timeoutlari (`headersTimeout`, `requestTimeout`, `keepAliveTimeout`).
- **Ichki xatolarni yashirish:** 500/504 javoblarida stack trace yoki ichki tizim tafsilotlari mijozga chiqarilmaydi.

## Ulangan xizmatlar va bepul tarif cheklovlari

1. **Groq AI** (`https://api.groq.com/openai/v1/...`)
   - **Suhbat (JSON va SSE streaming):** `llama-3.3-70b-versatile` (Advanced) va `llama-3.1-8b-instant` (Fast / fallback)
   - **STT (Ovoz -> matn):** `whisper-large-v3-turbo`
   - **Eslatma:** `GROQ_API_KEY` serverda majburiy; limit tugaganda **HTTP 429** qaytadi.
2. **FLUX.1 schnell (Rasm yaratish)**
   - **Asosiy bepul:** Cloudflare Workers AI (`@cf/black-forest-labs/flux-1-schnell`, kuniga 10,000 Neurons).
   - **Zaxira (pullik):** Hugging Face Router (`HF_TOKEN`, kreditsiz **HTTP 402**).
3. **OpenStreetMap** — API kalitisiz, `© OpenStreetMap contributors` ODbL yozuvi majburiy.
4. **Long Speaking V2** — rasmiy ommaviy API mavjud emas; ovoz Android `SpeechRecognizer` + Groq Whisper STT + Android TTS orqali ishlaydi.
5. **Lazy Download (`/api/resources/:id`)** — `Range: bytes=...` (**HTTP 206**) va `ETag` / `If-None-Match` (**HTTP 304**).

## Ishga tushirish

```bash
cd backend
cp .env.example .env
# .env ichiga GROQ_API_KEY, CLOUDFLARE_ACCOUNT_ID/TOKEN va BACKEND_CLIENT_TOKEN kiriting
npm test
npm start
```

Android Emulyatorda Sozlamalar -> Onlayn Server manziliga `http://10.0.2.2:8787` kiriting (real qurilmada esa HTTPS server URL ini yozing).
