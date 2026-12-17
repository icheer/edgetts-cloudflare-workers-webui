// Edge TTS · v3.0.0 · Cloudflare Module Worker
// @include text.js
// OpenAI 语音映射到 Microsoft 语音（13 个官方 voice 全覆盖）
const OPENAI_VOICE_MAP = {
  alloy: 'zh-CN-YunyangNeural', // 中性流畅   -> 云扬（专业新闻男声）
  ash: 'zh-CN-YunxiNeural', // 清晰专业   -> 云希（阳光清晰男声）
  ballad: 'zh-CN-XiaohanNeural', // 柔和抒情   -> 晓涵（柔美知性女声）
  cedar: 'zh-CN-XiaoqiuNeural', // 沉稳自然   -> 晓秋（成熟沉稳女声）
  coral: 'zh-CN-XiaoxiaoNeural', // 温暖亲切   -> 晓晓（温柔亲切女声）
  echo: 'zh-CN-liaoning-XiaobeiNeural', // 磁性深沉   -> 晓北（磁性东北女声）
  fable: 'zh-CN-YunjianNeural', // 表现力强   -> 云健（激情演讲男声）
  marin: 'zh-CN-XiaoyanNeural', // 清新明亮   -> 晓颜（清新活泼女声）
  nova: 'zh-CN-XiaoyiNeural', // 活泼年轻   -> 晓伊（活泼年轻女声）
  onyx: 'zh-CN-YunzeNeural', // 低沉有力   -> 云泽（低沉厚重男声）
  sage: 'zh-CN-XiaoxuanNeural', // 冷静理性   -> 晓萱（冷静理性女声）
  shimmer: 'zh-CN-XiaoruiNeural', // 轻柔细腻   -> 晓睿（轻柔细腻女声）
  verse: 'zh-CN-XiaomoNeural' // 多变表现力 -> 晓墨（多变富表现力女声）
};

const FORMATS = {
  mp3: ['audio-24khz-48kbitrate-mono-mp3', 'audio/mpeg'],
  opus: ['webm-24khz-16bit-mono-opus', 'audio/webm'],
  pcm: ['raw-24khz-16bit-mono-pcm', 'audio/pcm'],
  // 各块统一请求裸 PCM，合并后再写一次 WAV 头。
  wav: ['raw-24khz-16bit-mono-pcm', 'audio/wav']
};
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
  'Cache-Control': 'no-store'
};

class ApiError extends Error {
  constructor(status, message, param = null, code = 'invalid_request_error') {
    super(message);
    Object.assign(this, { status, param, code });
  }
}

function check(valid, param, message) {
  if (!valid) throw new ApiError(400, message, param);
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseOptions(body) {
  check(object(body), null, '请求体必须是 JSON 对象');
  const {
    model = 'tts-1', input, voice = null, response_format: format = 'mp3',
    speed = 1, pitch = 1, style = 'general', role = '', stream = false,
    style_degree: degree = body.styleDegree ?? 1, chunk_size: size = DEFAULT_CHUNK_SIZE,
    concurrency = 4, cleaning_options: cleaning = {}, raw = false
  } = body;

  check(typeof input === 'string' && input.trim(), 'input', '请输入合成文本');
  check(typeof model === 'string', 'model', 'model 必须是字符串');
  check(typeof stream === 'boolean', 'stream', 'stream 必须是布尔值');
  check(typeof raw === 'boolean', 'raw', 'raw 必须是布尔值');
  check(body.stream_format === undefined || body.stream_format === 'audio', 'stream_format', '仅支持 audio');
  check(typeof format === 'string' && Object.hasOwn(FORMATS, format), 'response_format', '仅支持 mp3、opus、wav、pcm');
  check(!stream || format !== 'wav', 'stream', 'WAV 请使用非流式合成');
  for (const [name, value, min, max] of [
    ['speed', speed, 0.25, 2], ['pitch', pitch, 0.5, 1.5], ['style_degree', degree, 0.01, 2]
  ]) check(Number.isFinite(value) && value >= min && value <= max, name, name + ' 范围为 ' + min + '–' + max);
  check(Number.isInteger(size) && size >= 64 && size <= 2000, 'chunk_size', '分块大小应为 64–2000 的整数');
  check(Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 10, 'concurrency', '并发数应为 1–10 的整数');
  check(voice === null || (typeof voice === 'string' && /^[a-zA-Z0-9][\w.:-]{0,127}$/.test(voice)), 'voice', '音色 ID 无效');
  check(typeof style === 'string' && /^[a-z][\w-]{0,63}$/i.test(style), 'style', '风格无效');
  check(typeof role === 'string' && /^[a-z]{0,40}$/i.test(role), 'role', '角色无效');
  check(object(cleaning), 'cleaning_options', '清理参数必须是对象');
  for (const [key, value] of Object.entries(cleaning)) {
    if (Object.hasOwn(CLEANING, key)) {
      const valid = key === 'custom_keywords' ? typeof value === 'string' && value.length <= 500 : typeof value === 'boolean';
      check(valid, 'cleaning_options.' + key, '清理参数无效或关键词超过 500 字符');
    }
  }
  const alias = model.replace(/^tts-1-?/, '');
  const mapped = id => Object.hasOwn(OPENAI_VOICE_MAP, id) ? OPENAI_VOICE_MAP[id] : null;
  const name = mapped(voice) || mapped(alias) || voice || 'zh-CN-XiaoxiaoNeural';
  if (input.length > MAX_CHUNKS * size && raw) {
    throw new ApiError(413, '原文过长，请拆分请求或使用网页自动分批', 'input', 'too_many_chunks');
  }
  const text = raw ? input.trim() : cleanText(input, cleaning);
  check(text && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text), 'input', '清理后无有效文本或含有非法控制字符');
  const chunks = smartChunkText(text, size).filter(chunk => chunk.trim());
  if (chunks.length > MAX_CHUNKS) {
    throw new ApiError(413, '单次最多合成 ' + MAX_CHUNKS + ' 段，请拆分请求或使用网页自动分批', 'input', 'too_many_chunks');
  }
  check(format !== 'opus' || chunks.length === 1, 'response_format', 'WebM/Opus 仅支持单段，请缩短文本或使用 MP3');
  // 全部验证通过后才允许向上游发请求。
  const documents = chunks.map(chunk => ssml(chunk, name, speed, pitch, style, degree, role));
  return { documents, format, stream, concurrency: Math.min(concurrency, 6) };
}

function ssml(text, name, speed, pitch, style, degree, role) {
  const escape = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  let start = 0, content = '';
  for (const match of text.matchAll(BREAK_TAG)) {
    content += escape(text.slice(start, match.index));
    if (match[2]) {
      const ms = Math.round(Number(match[2]) * (match[3].toLowerCase() === 's' ? 1000 : 1));
      check(ms > 0 && ms <= 20000, 'input', '单次停顿必须大于 0 且不超过 20 秒');
      content += '<break time="' + ms + 'ms"/>';
    } else content += '<break/>';
    start = match.index + match[0].length;
  }
  const percent = n => Math.round((n - 1) * 100) + '%';
  content = '<prosody rate="' + percent(speed) + '" pitch="' + percent(pitch) + '">' +
    content + escape(text.slice(start)) + '</prosody>';
  if (style !== 'general' || role) {
    const attr = role ? ' role="' + role + '"' : '';
    content = '<mstts:express-as style="' + style + '" styledegree="' + degree + '"' + attr + '>' +
      content + '</mstts:express-as>';
  }
  const lang = name.match(/^[a-z]{2,3}-[A-Z]{2}(?=-)/)?.[0] || 'zh-CN';
  return '<speak xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" version="1.0" xml:lang="' +
    lang + '"><voice name="' + name + '">' + content + '</voice></speak>';
}

async function readBody(request) {
  const maxBytes = 512 * 1024;
  const tooLarge = new ApiError(413, '请求体超过 512 KiB，请分批合成', 'input', 'request_too_large');
  if (Number(request.headers.get('Content-Length')) > maxBytes) throw tooLarge;
  const decoder = new TextDecoder();
  let text = '', bytes = 0;
  if (request.body) {
    for await (const part of request.body) {
      bytes += part.byteLength;
      if (bytes > maxBytes) throw tooLarge;
      text += decoder.decode(part, { stream: true });
    }
  }
  try { return JSON.parse(text + decoder.decode()); }
  catch { throw new ApiError(400, '请求体不是有效的 JSON'); }
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const key = env.API_KEY || '';
    const anonymous = !key && env.ALLOW_ANONYMOUS === 'true';
    if (request.method === 'OPTIONS') {
      const requested = request.headers.get('Access-Control-Request-Headers');
      return new Response(null, { status: 204, headers: requested ?
        { ...CORS, 'Access-Control-Allow-Headers': requested, Vary: 'Access-Control-Request-Headers' } : CORS });
    }
    try {
      if (path === '/' || path === '/index.html') {
        const mode = key ? 'protected' : anonymous ? 'anonymous' : 'unconfigured';
        return new Response(getHtmlContent().replace('__ACCESS_MODE__', mode), {
          headers: { 'Content-Type': 'text/html;charset=UTF-8', 'Cache-Control': 'no-cache', 'Referrer-Policy': 'no-referrer' }
        });
      }
      const methods = { '/v1/models': 'GET', '/v1/audio/speech': 'POST' };
      if (!methods[path]) throw new ApiError(404, '未找到接口', null, 'not_found');
      if (request.method !== methods[path]) throw new ApiError(405, '请求方法错误', null, 'method_not_allowed');
      if (!key && !anonymous) throw new ApiError(503, '服务尚未配置 API_KEY', null, 'not_configured');
      if (key && request.headers.get('Authorization') !== 'Bearer ' + key) {
        throw new ApiError(401, '请检查 API Key', null, 'invalid_api_key');
      }
      if (path === '/v1/models') {
        const ids = ['tts-1', 'tts-1-hd', ...Object.keys(OPENAI_VOICE_MAP).map(id => 'tts-1-' + id)];
        const data = ids.map(id => ({ id, object: 'model', created: 1706745600, owned_by: 'openai' }));
        return Response.json({ object: 'list', data }, { headers: CORS });
      }
      return await synthesize(parseOptions(await readBody(request)), request.signal);
    } catch (err) {
      const e = err instanceof ApiError ? err : new ApiError(500, '合成失败，请稍后重试', null, 'internal_server_error');
      const type = e.status >= 500 ? 'api_error' : 'invalid_request_error';
      return Response.json({ error: { message: e.message, type, param: e.param, code: e.code } },
        { status: e.status, headers: CORS });
    }
  }
};

// 只跨请求缓存可复用的值。网络 Promise 和 AbortController 属于本次调用。
let cachedEndpoint;
const upstreamError = (message, status = 502) => new ApiError(status, message, null, 'upstream_error');

async function timed(operation, controller) {
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    return await operation();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (controller.signal.aborted) throw upstreamError('语音服务超时或已取消', 504);
    throw upstreamError('语音服务连接中断');
  } finally { clearTimeout(timer); }
}

async function getEndpoint(signal) {
  signal.throwIfAborted();
  if (cachedEndpoint && cachedEndpoint.exp > Date.now() / 1000 + 300) return cachedEndpoint;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel);
  try {
    return await timed(async () => {
      const endpointUrl =
        'https://dev.microsofttranslator.com/apps/endpoint?api-version=1.0';
      const clientId = crypto.randomUUID().replace(/-/g, '');
      const response = await fetch(endpointUrl, {
        method: 'POST', signal: controller.signal, redirect: 'manual',
        headers: {
          'Accept-Language': 'zh-Hans',
          'X-ClientVersion': '4.0.530a 5fe1dc6c',
          'X-UserId': '0f04d16a175c411e',
          'X-HomeGeographicRegion': 'zh-Hans-CN',
          'X-ClientTraceId': clientId,
          'X-MT-Signature': await sign(endpointUrl),
          'User-Agent': 'okhttp/4.5.0',
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': '0',
          'Accept-Encoding': 'gzip'
        }
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw upstreamError('语音服务鉴权失败，请稍后重试');
      }
      const { t, r } = await response.json();
      if (!r || !/^[a-z0-9-]+$/i.test(r) || !t) throw upstreamError('语音服务返回无效的端点');
      const jwt = t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const { exp } = JSON.parse(atob(jwt));
      cachedEndpoint = { t, r, exp };
      return cachedEndpoint;
    }, controller);
  } finally { signal.removeEventListener('abort', cancel); }
}

function wavHeader(size) {
  const buffer = new ArrayBuffer(44);
  const view = new DataView(buffer);
  const label = (pos, value) => new Uint8Array(buffer, pos, 4).set(new TextEncoder().encode(value));
  label(0, 'RIFF');
  view.setUint32(4, size + 36, true);
  label(8, 'WAVE');
  label(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // 单声道
  view.setUint32(24, 24000, true);
  view.setUint32(28, 48000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  label(36, 'data');
  view.setUint32(40, size, true);
  return buffer;
}

// 保持一个有界的预取窗口。每段先读取首包，已经发出音频后不再重试该段。
async function* audioPackets(options, signal) {
  const { documents, concurrency, format } = options;
  let retries = 50 - documents.length - 1;
  const endpoint = await getEndpoint(signal);
  const queue = [];
  async function open(document) {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal.addEventListener('abort', cancel);
      const release = () => {
        signal.removeEventListener('abort', cancel);
        cancel();
      };
      try {
        return await timed(async () => {
          const res = await fetch('https://' + endpoint.r + '.tts.speech.microsoft.com/cognitiveservices/v1', {
            method: 'POST', signal: controller.signal, redirect: 'manual',
            headers: {
              Authorization: endpoint.t, 'Content-Type': 'application/ssml+xml',
              'User-Agent': 'okhttp/4.5.0', 'X-Microsoft-OutputFormat': FORMATS[format][0]
            },
            body: document
          });
          if (!res.ok) {
            await res.body?.cancel();
            if (res.status === 401 && cachedEndpoint === endpoint) cachedEndpoint = undefined;
            if (res.status === 400) throw upstreamError('请检查音色、风格和文本', 400);
            if (res.status === 429) throw upstreamError('语音服务繁忙，请稍后重试', 429);
            throw upstreamError('语音服务暂不可用', res.status >= 500 ? 502 : 503);
          }
          if (!res.body) throw upstreamError('语音服务返回了空音频');
          const reader = res.body.getReader();
          const first = await reader.read();
          if (!first.value?.byteLength) throw upstreamError('语音服务返回了空音频');
          return { reader, first, controller, release };
        }, controller);
      } catch (err) {
        release();
        if (signal.aborted || attempt || retries <= 0 || ![502, 504].includes(err.status)) throw err;
        retries--;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
  }
  let next = 0;
  while (next < documents.length || queue.length) {
    while (next < documents.length && queue.length < concurrency) {
      queue.push(open(documents[next++]).catch(error => ({ error })));
    }
    const current = await queue.shift();
    if (current.error) throw current.error;
    const { reader, first, controller, release } = current;
    try {
      let packet = first;
      while (!packet.done) {
        signal.throwIfAborted();
        yield packet.value;
        packet = await timed(() => reader.read(), controller);
      }
    } finally { release(); }
  }
}

async function synthesize(options, requestSignal) {
  const { format, stream } = options;
  const headers = { ...CORS, 'Content-Type': FORMATS[format][1] };
  const job = new AbortController();
  const cancel = () => job.abort();
  if (requestSignal?.aborted) cancel();
  requestSignal?.addEventListener('abort', cancel, { once: true });
  const finish = () => {
    requestSignal?.removeEventListener('abort', cancel);
    cancel();
  };
  const packets = audioPackets(options, job.signal);
  try {
    if (stream) {
      // 先等首包，鉴权和首段错误仍能返回 JSON 与准确的 HTTP 状态。
      let first = await packets.next();
      const body = new ReadableStream({
        async pull(controller) {
          try {
            const packet = first || await packets.next();
            first = null;
            if (packet.done) {
              finish();
              controller.close();
            } else controller.enqueue(packet.value);
          } catch (err) {
            finish();
            controller.error(err);
          }
        },
        cancel() {
          finish();
          return packets.return();
        }
      });
      return new Response(body, { headers });
    }
    const parts = [];
    let size = 0;
    for await (const packet of packets) {
      size += packet.byteLength;
      if (size > 32 * 1024 * 1024) throw new ApiError(413, '音频超过 32 MiB，请拆分或改用流式 MP3', 'input');
      parts.push(packet);
    }
    if (format === 'wav') parts.unshift(wavHeader(size));
    finish();
    return new Response(new Blob(parts), { headers });
  } catch (err) {
    finish();
    throw err;
  }
}

/**
 * 生成 Microsoft Translator 签名
 * @param {string} urlStr - 要签名的 URL
 * @returns {Promise<string>} 签名字符串
 */
async function sign(urlStr) {
  const url = urlStr.split('://')[1];
  const encodedUrl = encodeURIComponent(url);
  const uuidStr = crypto.randomUUID().replace(/-/g, '');
  const formattedDate =
    new Date().toUTCString().replace(/GMT/, '').trim() + ' GMT';

  // 构建待签名字符串
  const bytesToSign =
    `MSTranslatorAndroidApp${encodedUrl}${formattedDate}${uuidStr}`.toLowerCase();

  // 解码密钥并生成 HMAC 签名
  const decode = base64ToBytes(
    'oik6PdDdMnOXemTbwvMn9de/h9lFnfBaCWbGMMZqqoSaQaqUOqjVGm5NqsmjcBI1x+sS9ugjB55HEJWRiFXYFw=='
  );
  const signData = await hmacSha256(decode, bytesToSign);
  const signBase64 = bytesToBase64(signData);

  return `MSTranslatorAndroidApp::${signBase64}::${formattedDate}::${uuidStr}`;
}

/**
 * HMAC-SHA256 签名
 * @param {Uint8Array} key - 密钥
 * @param {string} data - 待签名数据
 * @returns {Promise<Uint8Array>} 签名结果
 */
async function hmacSha256(key, data) {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    key,
    { name: 'HMAC', hash: { name: 'SHA-256' } },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    cryptoKey,
    new TextEncoder().encode(data)
  );
  return new Uint8Array(signature);
}

/**
 * Base64 字符串转字节数组
 */
function base64ToBytes(base64) {
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

/**
 * 字节数组转 Base64 字符串
 */
function bytesToBase64(bytes) {
  return btoa(String.fromCharCode.apply(null, bytes));
}

function getHtmlContent() {
  return __HTML_CONTENT__;
}
