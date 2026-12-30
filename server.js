const express = require('express');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const crypto = require('crypto');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const OPENROUTER_URL = 'https://openrouter.ai/api/v1';
const APP_URL = `http://localhost:${PORT}`;
const GENERATED_DIR = path.join(__dirname, 'generated');

fs.mkdirSync(GENERATED_DIR, { recursive: true });

app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/generated', express.static(GENERATED_DIR, {
  setHeaders(res, filePath) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (filePath.toLowerCase().endsWith('.svg')) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    }
  },
}));

function upstreamErrorMessage(body, fallback) {
  try {
    const parsed = JSON.parse(body);
    if (typeof parsed.error === 'string') return parsed.error;
    if (parsed.error && typeof parsed.error.message === 'string') return parsed.error.message;
  } catch { /* body is not JSON */ }
  return fallback;
}

function openRouterHeaders(apiKey, json = true) {
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'HTTP-Referer': APP_URL,
    'X-Title': 'OpenRouter Chat',
  };
  if (json) headers['Content-Type'] = 'application/json';
  return headers;
}

function pickFields(source, fields) {
  const out = {};
  for (const field of fields) {
    const value = source[field];
    if (value !== undefined && value !== null && value !== '') out[field] = value;
  }
  return out;
}

const IMAGE_MIME_EXT = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/avif': 'avif',
};
const AUDIO_MIME_EXT = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav',
  'audio/ogg': 'ogg', 'audio/opus': 'ogg', 'audio/flac': 'flac', 'audio/x-flac': 'flac',
  'audio/aac': 'aac', 'audio/mp4': 'm4a', 'audio/pcm': 'pcm', 'audio/x-pcm': 'pcm', 'audio/l16': 'pcm',
};
const VIDEO_MIME_EXT = {
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-matroska': 'mkv', 'video/mpeg': 'mpg',
};

function mimeTypeOf(contentType) {
  return String(contentType || '').split(';')[0].trim().toLowerCase();
}

function sniffImageExt(buffer) {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length >= 6 && buffer.subarray(0, 4).toString('ascii') === 'GIF8') return 'gif';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  const head = buffer.subarray(0, 512).toString('utf8').trimStart();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'svg';
  return 'png';
}

function imageExt(mediaType, buffer) {
  return IMAGE_MIME_EXT[mimeTypeOf(mediaType)] || sniffImageExt(buffer);
}

function audioExt(mediaType, buffer) {
  const mime = mimeTypeOf(mediaType);
  if (AUDIO_MIME_EXT[mime]) return AUDIO_MIME_EXT[mime];
  if (buffer.length >= 3 && buffer.subarray(0, 3).toString('ascii') === 'ID3') return 'mp3';
  if (buffer.length >= 4 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) return 'mp3';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WAVE') return 'wav';
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'OggS') return 'ogg';
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'fLaC') return 'flac';
  return 'mp3';
}

function videoExt(mediaType, buffer) {
  const mime = mimeTypeOf(mediaType);
  if (VIDEO_MIME_EXT[mime]) return VIDEO_MIME_EXT[mime];
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    return buffer.subarray(8, 12).toString('ascii') === 'qt  ' ? 'mov' : 'mp4';
  }
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('hex') === '1a45dfa3') return 'webm';
  return 'mp4';
}

async function saveGenerated(buffer, ext) {
  const cleanExt = String(ext || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'bin';
  const filename = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}.${cleanExt}`;
  await fsp.writeFile(path.join(GENERATED_DIR, filename), buffer);
  return `/generated/${filename}`;
}

function wrapPcmAsWav(pcm, sampleRate) {
  const channels = 1;
  const bitsPerSample = 16;
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(channels * (bitsPerSample / 8), 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

// Proxy: fetch available models from OpenRouter
app.get('/api/models', async (req, res) => {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) return res.status(400).json({ error: 'API key required' });

  try {
    const response = await fetch(`${OPENROUTER_URL}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    if (!response.ok) {
      const body = await response.text();
      return res.status(response.status).json({
        error: upstreamErrorMessage(body, `Failed to fetch models (HTTP ${response.status})`),
      });
    }

    const data = await response.json();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: 'Failed to connect to OpenRouter' });
  }
});

// Proxy: stream chat completions from OpenRouter
app.post('/api/chat', async (req, res) => {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) return res.status(400).json({ error: 'API key required' });

  const { model, messages } = req.body || {};
  if (!model || !Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'model and messages are required' });
  }

  // Cancel the upstream request when the browser disconnects (e.g. "Stop generating").
  let clientGone = false;
  const upstreamAbort = new AbortController();
  res.once('close', () => {
    if (!res.writableEnded) {
      clientGone = true;
      upstreamAbort.abort();
    }
  });

  try {
    const response = await fetch(`${OPENROUTER_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': APP_URL,
        'X-Title': 'OpenRouter Chat',
      },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
      }),
      signal: upstreamAbort.signal,
    });

    if (!response.ok) {
      const body = await response.text();
      return res.status(response.status).json({
        error: upstreamErrorMessage(body, `OpenRouter request failed (HTTP ${response.status})`),
      });
    }

    if (!response.body) {
      return res.status(502).json({ error: 'OpenRouter returned an empty response' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const reader = response.body.getReader();
    const decoder = new TextDecoder();

    while (!clientGone) {
      const { done, value } = await reader.read();
      if (done) {
        if (!clientGone) res.write('data: [DONE]\n\n');
        break;
      }
      res.write(decoder.decode(value, { stream: true }));
    }

    if (!clientGone) res.end();
  } catch (err) {
    if (clientGone) return;
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to connect to OpenRouter' });
    } else {
      res.end();
    }
  }
});

// ----- Media generation: model catalogs -----

async function proxyCatalog(req, res, upstreamPath, label) {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) return res.status(400).json({ error: 'API key required' });

  try {
    const response = await fetch(`${OPENROUTER_URL}${upstreamPath}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!response.ok) {
      const body = await response.text();
      return res.status(response.status).json({
        error: upstreamErrorMessage(body, `Failed to load ${label} (HTTP ${response.status})`),
      });
    }
    const data = await response.json();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: 'Failed to connect to OpenRouter' });
  }
}

app.get('/api/images/models', (req, res) => proxyCatalog(req, res, '/images/models', 'image models'));
app.get('/api/tts/models', (req, res) => proxyCatalog(req, res, '/audio/speech/models', 'speech models'));
app.get('/api/videos/models', (req, res) => proxyCatalog(req, res, '/videos/models', 'video models'));

// ----- Image generation: POST /api/images/generate -----

const IMAGE_REQUEST_FIELDS = [
  'model', 'prompt', 'aspect_ratio', 'resolution', 'size', 'quality', 'output_format',
  'background', 'output_compression', 'n', 'seed', 'input_references',
];

app.post('/api/images/generate', async (req, res) => {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) return res.status(400).json({ error: 'API key required' });

  const body = req.body || {};
  if (typeof body.model !== 'string' || !body.model.trim()) {
    return res.status(400).json({ error: 'model is required' });
  }
  if (typeof body.prompt !== 'string' || !body.prompt.trim()) {
    return res.status(400).json({ error: 'prompt is required' });
  }

  // Always ask for inline base64 so the image can be saved locally (signed URLs expire).
  const payload = { ...pickFields(body, IMAGE_REQUEST_FIELDS), response_format: 'b64_json' };

  try {
    const response = await fetch(`${OPENROUTER_URL}/images`, {
      method: 'POST',
      headers: openRouterHeaders(apiKey),
      body: JSON.stringify(payload),
    });
    const raw = await response.text();
    if (!response.ok) {
      return res.status(response.status).json({
        error: upstreamErrorMessage(raw, `Image generation failed (HTTP ${response.status})`),
      });
    }

    let data;
    try { data = JSON.parse(raw); } catch { return res.status(502).json({ error: 'Invalid response from OpenRouter' }); }

    const images = [];
    for (const item of Array.isArray(data.data) ? data.data : []) {
      if (item && item.b64_json) {
        const buffer = Buffer.from(item.b64_json, 'base64');
        if (buffer.length === 0) continue;
        const ext = imageExt(item.media_type, buffer);
        images.push({ url: await saveGenerated(buffer, ext), media_type: item.media_type || 'image/png' });
      } else if (item && typeof item.url === 'string') {
        images.push({ url: item.url, media_type: item.media_type || 'image/png' });
      }
    }

    if (images.length === 0) {
      return res.status(502).json({ error: 'OpenRouter returned no image data' });
    }
    res.json({ images, usage: data.usage || null });
  } catch (err) {
    res.status(500).json({ error: 'Failed to connect to OpenRouter' });
  }
});

// ----- Text-to-speech: POST /api/tts -----

const TTS_REQUEST_FIELDS = ['model', 'input', 'voice', 'instructions', 'response_format', 'speed'];

app.post('/api/tts', async (req, res) => {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) return res.status(400).json({ error: 'API key required' });

  const body = req.body || {};
  if (typeof body.model !== 'string' || !body.model.trim()) {
    return res.status(400).json({ error: 'model is required' });
  }
  const hasInput = (typeof body.input === 'string' && body.input.trim()) || (Array.isArray(body.input) && body.input.length > 0);
  if (!hasInput) {
    return res.status(400).json({ error: 'input is required' });
  }

  // OpenRouter defaults to raw PCM, which browsers cannot play, so request MP3 unless told otherwise.
  const payload = { ...pickFields(body, TTS_REQUEST_FIELDS), response_format: body.response_format || 'mp3' };

  try {
    const response = await fetch(`${OPENROUTER_URL}/audio/speech`, {
      method: 'POST',
      headers: openRouterHeaders(apiKey),
      body: JSON.stringify(payload),
    });

    const contentType = mimeTypeOf(response.headers.get('content-type'));
    if (!response.ok) {
      const raw = await response.text();
      return res.status(response.status).json({
        error: upstreamErrorMessage(raw, `Speech generation failed (HTTP ${response.status})`),
      });
    }

    if (contentType === 'application/json') {
      const data = await response.json().catch(() => null);
      if (data && typeof data.url === 'string') {
        const audioRes = await fetch(data.url);
        if (audioRes.ok) {
          const buffer = Buffer.from(await audioRes.arrayBuffer());
          const ext = audioExt(data.media_type || audioRes.headers.get('content-type'), buffer);
          return res.json({ url: await saveGenerated(buffer, ext), format: ext });
        }
      }
      return res.status(502).json({
        error: upstreamErrorMessage(JSON.stringify(data || {}), 'Speech generation returned no audio'),
      });
    }

    let buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length === 0) return res.status(502).json({ error: 'OpenRouter returned empty audio' });

    let ext = audioExt(contentType, buffer);
    let mediaType = contentType || 'audio/mpeg';
    if (ext === 'pcm') {
      // Wrap raw PCM in a WAV container so the browser can play it.
      const sampleRate = String(payload.model).startsWith('heygen/') ? 44100 : 24000;
      buffer = wrapPcmAsWav(buffer, sampleRate);
      ext = 'wav';
      mediaType = 'audio/wav';
    }

    res.json({ url: await saveGenerated(buffer, ext), format: ext, media_type: mediaType });
  } catch (err) {
    res.status(500).json({ error: 'Failed to connect to OpenRouter' });
  }
});

// ----- Video generation: POST /api/videos/generate, GET /api/videos/:id -----

const VIDEO_REQUEST_FIELDS = [
  'model', 'prompt', 'duration', 'resolution', 'aspect_ratio', 'size', 'generate_audio', 'seed',
  'frame_images', 'input_references', 'task', 'upscale_factor', 'callback_url', 'previous_job_id',
];
const videoDownloads = new Map();

async function downloadVideoJob(job, apiKey) {
  const sourceUrl = Array.isArray(job.unsigned_urls) ? job.unsigned_urls[0] : null;
  let parsedUrl;
  try { parsedUrl = new URL(sourceUrl); } catch { throw new Error('OpenRouter did not return a video URL'); }
  const host = parsedUrl.hostname.toLowerCase();
  if (parsedUrl.protocol !== 'https:' || !(host === 'openrouter.ai' || host.endsWith('.openrouter.ai'))) {
    throw new Error('OpenRouter returned an unexpected video URL');
  }

  const videoRes = await fetch(sourceUrl, { headers: { Authorization: `Bearer ${apiKey}` } });
  if (!videoRes.ok) throw new Error(`Video download failed (HTTP ${videoRes.status})`);
  const buffer = Buffer.from(await videoRes.arrayBuffer());
  if (buffer.length === 0) throw new Error('Downloaded video was empty');

  const rawType = mimeTypeOf(videoRes.headers.get('content-type'));
  const mediaType = rawType.startsWith('video/') ? rawType : 'video/mp4';
  return { url: await saveGenerated(buffer, videoExt(mediaType, buffer)), media_type: mediaType };
}

app.post('/api/videos/generate', async (req, res) => {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) return res.status(400).json({ error: 'API key required' });

  const body = req.body || {};
  if (typeof body.model !== 'string' || !body.model.trim()) {
    return res.status(400).json({ error: 'model is required' });
  }
  const hasPrompt = typeof body.prompt === 'string' && body.prompt.trim();
  const hasReferences = Array.isArray(body.input_references) && body.input_references.length > 0;
  if (!hasPrompt && !hasReferences) {
    return res.status(400).json({ error: 'prompt is required' });
  }

  try {
    const response = await fetch(`${OPENROUTER_URL}/videos`, {
      method: 'POST',
      headers: openRouterHeaders(apiKey),
      body: JSON.stringify(pickFields(body, VIDEO_REQUEST_FIELDS)),
    });
    const raw = await response.text();
    if (!response.ok) {
      return res.status(response.status).json({
        error: upstreamErrorMessage(raw, `Video generation request failed (HTTP ${response.status})`),
      });
    }

    let job;
    try { job = JSON.parse(raw); } catch { return res.status(502).json({ error: 'Invalid response from OpenRouter' }); }
    if (!job || typeof job.id !== 'string') {
      return res.status(502).json({ error: 'OpenRouter did not return a video job id' });
    }
    res.json({ id: job.id, status: job.status || 'pending' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to connect to OpenRouter' });
  }
});

app.get('/api/videos/:id', async (req, res) => {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) return res.status(400).json({ error: 'API key required' });

  const id = String(req.params.id || '');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    return res.status(400).json({ error: 'Invalid video job id' });
  }

  try {
    const response = await fetch(`${OPENROUTER_URL}/videos/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const raw = await response.text();
    if (!response.ok) {
      return res.status(response.status).json({
        error: upstreamErrorMessage(raw, `Failed to check video job (HTTP ${response.status})`),
      });
    }

    let job;
    try { job = JSON.parse(raw); } catch { return res.status(502).json({ error: 'Invalid response from OpenRouter' }); }

    const status = job.status;
    if (status === 'completed') {
      let pending = videoDownloads.get(id);
      if (!pending) {
        pending = downloadVideoJob(job, apiKey).catch((err) => {
          videoDownloads.delete(id);
          throw err;
        });
        videoDownloads.set(id, pending);
      }
      try {
        const saved = await pending;
        return res.json({ id, status: 'completed', url: saved.url, media_type: saved.media_type });
      } catch (err) {
        return res.status(502).json({ error: `Failed to download the generated video: ${err.message}` });
      }
    }

    if (status === 'failed' || status === 'cancelled' || status === 'expired') {
      return res.json({ id, status, error: job.error || `Video generation ${status}` });
    }

    const progress = Number.isFinite(Number(job.progress)) ? Number(job.progress) : null;
    res.json({ id, status: status || 'pending', progress });
  } catch (err) {
    res.status(500).json({ error: 'Failed to connect to OpenRouter' });
  }
});

// Return JSON (instead of an HTML error page) for bad or oversized request bodies.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request is too large. Remove some attachments or start a new chat.' });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  res.status(500).json({ error: 'Unexpected server error' });
});

const server = app.listen(PORT, () => {
  console.log(`\n  OpenRouter Chat is running at http://localhost:${PORT}\n`);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  Port ${PORT} is already in use. If OpenRouter Chat is already running, open http://localhost:${PORT} in your browser.\n`);
  } else {
    console.error(`\n  Failed to start OpenRouter Chat: ${err.message}\n`);
  }
  process.exit(1);
});
