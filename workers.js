// Edge TTS · v3.0.0 · Cloudflare Module Worker
// 同时打包到 Worker 和网页，按 UTF-16 长度计算请求上限。
const DEFAULT_CHUNK_SIZE = 300;
const MAX_CHUNKS = 40; // 免费版 50 次子请求，剩余 10 次留给鉴权和重试
const BREAK_TAG = /<break(?:\s{1,4}time=(["'])(\d{1,5}(?:\.\d{1,3})?)(ms|s)\1)?\s{0,4}\/>/gi;
const CLEANING = {
  remove_markdown: true,
  remove_emoji: true,
  remove_urls: true,
  remove_line_breaks: true,
  remove_citation_numbers: true,
  custom_keywords: ''
};

function cleanText(input, options = {}) {
  const o = { ...CLEANING, ...options };
  let text = input.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  if (o.remove_markdown) {
    // 先处理链接，防止 URL 规则吃掉右括号和后面的中文正文。
    text = text.replace(/(!?)\[([^\[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g,
      (_, image, title) => image ? '' : title)
      .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
      .replace(/^ *\x60{3}[^\n]*$/gm, '')
      .replace(/(\*{1,2}|__|\x60)([^\n]+?)\1/g, '$2')
      .replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1$2');
  }
  if (o.remove_urls) {
    text = text.replace(/https?:\/\/[^\s<>"'，。；！？、：）（【】《》“”‘’]+/gi, '');
  }
  if (o.custom_keywords) {
    for (const word of o.custom_keywords.split(/[,，]/).map(s => s.trim()).filter(Boolean)) {
      text = text.replaceAll(word, '');
    }
  }
  if (o.remove_emoji) {
    text = text.replace(/(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})[\uFE0F\p{Emoji_Modifier}]*(?:\u200d\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*)*/gu, '');
  }
  if (o.remove_citation_numbers) text = text.replace(/\[\d{1,3}\]|【\d{1,3}】/g, '');
  if (o.remove_line_breaks) {
    text = text.replace(/[ \t]+/g, ' ').replace(/ *\n */g, ' ');
  }
  return text.trim();
}

function smartChunkText(text, limit = DEFAULT_CHUNK_SIZE) {
  // 不拆开停顿、代理对和小数点。优先在后半段的句末或词界断开。
  const chunks = [];
  const tokens = new RegExp(BREAK_TAG.source + '|\\d{1,12}\\.\\d{1,12}|.', 'gisu');
  let start = 0, sentence = 0, word = 0;
  for (const { 0: token, index } of text.matchAll(tokens)) {
    if (index + token.length - start > limit) {
      const middle = start + limit / 2;
      const end = sentence >= middle ? sentence : word >= middle ? word : index;
      chunks.push(text.slice(start, end));
      start = end;
    }
    if (/[。！？!?；;\n]/.test(token) || (token === '.' && !/\d/.test(text[index + 1]))) {
      sentence = index + token.length;
    } else if (/^[\s，、,:：]$/.test(token)) word = index + token.length;
  }
  if (start < text.length) chunks.push(text.slice(start));
  return chunks;
}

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
  return "<!DOCTYPE html>\n<html lang=\"zh-Hans\">\n\n<head>\n  <meta charset=\"UTF-8\" />\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no\" />\n  <title>🎙️ TTS 语音合成</title>\n  <style>\n    /* =====================================================================\n       Design Tokens — Light Mode Only\n       ===================================================================== */\n    :root {\n      /* 背景 & 表面 */\n      --bg:             #f5ede0;\n      --bg-gradient:    linear-gradient(160deg, #fdefd8 0%, #f8e8d8 45%, #f0e8f5 100%);\n      --surface:        #ffffff;\n      --surface-hover:  #fdf8f3;\n      --surface-inset:  #faf5ee;\n      --header-bg:      linear-gradient(160deg, #fff8f0 0%, #ffffff 100%);\n\n      /* 主色 — 赤陶橙（降饱和，不刺眼） */\n      --primary:        #c25c18;\n      --primary-light:  #fdf0e6;\n      --primary-shadow: rgba(194, 92, 24, 0.18);\n\n      /* 语义色 */\n      --success:        #2d9e6b;\n      --success-light:  #edfaf3;\n      --error:          #c84040;\n      --error-light:    #fdf0f0;\n      --info:           #3b7dd8;\n      --info-light:     #edf4ff;\n      --warning:        #b96b1a;\n      --warning-light:  #fff8ed;\n\n      /* 文字 */\n      --text:           #1c1917;\n      --text-muted:     #78716c;\n      --text-subtle:    #a8a29e;\n\n      /* 边框 & 阴影（带暖色调） */\n      --border:         #e8dfd4;\n      --border-focus:   #e8620c;\n      --shadow-sm:      0 1px 3px rgba(180,100,40,.08), 0 1px 2px rgba(0,0,0,.04);\n      --shadow-md:      0 4px 12px rgba(180,100,40,.10), 0 2px 4px rgba(0,0,0,.05);\n      --shadow-lg:      0 20px 50px rgba(180,100,40,.13), 0 6px 16px rgba(0,0,0,.06);\n\n      /* 圆角 */\n      --radius-sm:  8px;\n      --radius-md:  12px;\n      --radius-lg:  20px;\n      --radius-xl:  24px;\n\n      /* 字体 */\n      --font: \"Plus Jakarta Sans\", -apple-system, BlinkMacSystemFont, \"PingFang SC\",\n              \"Hiragino Sans GB\", \"Microsoft YaHei\", sans-serif;\n    }\n\n    /* =====================================================================\n       Reset & Base\n       ===================================================================== */\n    *, *::before, *::after { box-sizing: border-box; }\n    html, body { margin: 0; padding: 0; }\n\n    body {\n      font-family: var(--font);\n      background: var(--bg-gradient);\n      background-attachment: fixed;\n      min-height: 100vh;\n      color: var(--text);\n      line-height: 1.6;\n      font-size: 15px;\n    }\n\n    [hidden] { display: none !important; }\n\n    /* =====================================================================\n       Layout\n       ===================================================================== */\n    .app-container {\n      display: flex;\n      justify-content: center;\n      align-items: flex-start;\n      min-height: 100vh;\n      padding: 2.5rem 1rem 3rem;\n    }\n\n    .container {\n      max-width: 820px;\n      width: 100%;\n      background: var(--surface);\n      border-radius: var(--radius-xl);\n      box-shadow: var(--shadow-lg);\n      border: 1px solid var(--border);\n      overflow: hidden;\n    }\n\n    /* =====================================================================\n       Header\n       ===================================================================== */\n    .page-header {\n      padding: 2.2rem 2.5rem 1.8rem;\n      border-bottom: 1px solid var(--border);\n      display: flex;\n      align-items: center;\n      gap: 1rem;\n      background: var(--header-bg);\n    }\n\n    .header-icon {\n      width: 44px;\n      height: 44px;\n      background: var(--primary-light);\n      border-radius: var(--radius-md);\n      display: flex;\n      align-items: center;\n      justify-content: center;\n      flex-shrink: 0;\n      color: var(--primary);\n    }\n\n    .header-text h1 {\n      margin: 0;\n      font-size: 1.35rem;\n      font-weight: 700;\n      color: var(--text);\n      line-height: 1.3;\n    }\n\n    .header-text p {\n      margin: 0.2rem 0 0;\n      font-size: 0.82rem;\n      color: var(--text-muted);\n    }\n\n    /* =====================================================================\n       Main content area\n       ===================================================================== */\n    .page-body {\n      padding: 2rem 2.5rem 2.5rem;\n    }\n\n    /* =====================================================================\n       Section cards (replaces <details>)\n       ===================================================================== */\n    .section-card {\n      border: 1px solid var(--border);\n      border-radius: var(--radius-md);\n      margin-bottom: 1.5rem;\n      background: var(--surface);\n      overflow: hidden;\n    }\n\n    .section-card summary {\n      display: flex;\n      align-items: center;\n      gap: 0.6rem;\n      padding: 0.9rem 1.1rem;\n      font-weight: 600;\n      font-size: 0.88rem;\n      color: var(--text-muted);\n      cursor: pointer;\n      list-style: none;\n      user-select: none;\n      transition: background 0.15s, color 0.15s;\n      letter-spacing: 0.02em;\n      text-transform: uppercase;\n    }\n\n    .section-card summary::-webkit-details-marker { display: none !important; }\n\n    .section-card summary:hover {\n      background: var(--surface-hover);\n      color: var(--text);\n    }\n\n    .section-card[open] summary {\n      color: var(--primary);\n      border-bottom: 1px solid var(--border);\n    }\n\n    .section-card summary .chevron {\n      margin-left: auto;\n      width: 16px;\n      height: 16px;\n      color: var(--text-subtle);\n      transition: transform 0.2s;\n    }\n\n    .section-card[open] summary .chevron {\n      transform: rotate(180deg);\n    }\n\n    .section-body {\n      padding: 1.2rem 1.1rem;\n      background: var(--surface-inset);\n    }\n\n    /* =====================================================================\n       Form elements\n       ===================================================================== */\n    .form-group {\n      margin-bottom: 1.25rem;\n    }\n    .form-group:last-child { margin-bottom: 0; }\n\n    label {\n      display: block;\n      font-weight: 600;\n      font-size: 0.85rem;\n      margin-bottom: 0.45rem;\n      color: var(--text);\n      letter-spacing: 0.01em;\n    }\n\n    input[type=\"text\"],\n    input[type=\"password\"],\n    input[type=\"number\"],\n    select,\n    textarea {\n      width: 100%;\n      padding: 0.7rem 0.9rem;\n      border: 1.5px solid var(--border);\n      border-radius: var(--radius-sm);\n      font-size: 0.95rem;\n      font-family: var(--font);\n      background: var(--surface);\n      color: var(--text);\n      transition: border-color 0.18s, box-shadow 0.18s;\n      -webkit-appearance: none;\n      appearance: none;\n    }\n\n    input[type=\"text\"]:focus,\n    input[type=\"password\"]:focus,\n    input[type=\"number\"]:focus,\n    select:focus,\n    textarea:focus {\n      outline: none;\n      border-color: var(--border-focus);\n      box-shadow: 0 0 0 3px var(--primary-shadow);\n    }\n\n    input::placeholder,\n    textarea::placeholder { color: var(--text-subtle); }\n\n    textarea {\n      resize: vertical;\n      min-height: 164px;\n      line-height: 1.65;\n    }\n\n    select {\n      cursor: pointer;\n      background-image: url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath d='M1 1l5 5 5-5' stroke='%2378716c' stroke-width='1.5' fill='none' stroke-linecap='round'/%3E%3C/svg%3E\");\n      background-repeat: no-repeat;\n      background-position: right 0.8rem center;\n      padding-right: 2.2rem;\n    }\n\n    /* =====================================================================\n       Textarea toolbar\n       ===================================================================== */\n    .label-with-controls {\n      display: flex;\n      justify-content: space-between;\n      align-items: center;\n      margin-bottom: 0.45rem;\n    }\n\n    .pause-controls {\n      display: flex;\n      align-items: center;\n      gap: 0.5rem;\n    }\n\n    input.pause-input[type=\"number\"] {\n      width: 7em;\n      padding: 0.35rem 0.6rem;\n      border: 1.5px solid var(--border);\n      border-radius: 6px;\n      font-size: 0.85rem;\n      text-align: center;\n      font-family: var(--font);\n      background: var(--surface);\n      color: var(--text);\n    }\n\n    .pause-input:focus {\n      outline: none;\n      border-color: var(--border-focus);\n      box-shadow: 0 0 0 2px var(--primary-shadow);\n    }\n\n    .btn-insert-pause {\n      background: var(--primary-light);\n      color: var(--primary);\n      padding: 0.35rem 0.75rem;\n      border: 1.5px solid transparent;\n      border-radius: 6px;\n      font-size: 0.82rem;\n      font-weight: 600;\n      font-family: var(--font);\n      cursor: pointer;\n      transition: all 0.15s;\n      white-space: nowrap;\n    }\n\n    .btn-insert-pause:hover {\n      background: var(--primary);\n      color: #fff;\n    }\n\n    .btn-insert-pause:active { transform: scale(0.96); }\n\n    /* =====================================================================\n       Textarea footer (char count + clear)\n       ===================================================================== */\n    .textarea-footer {\n      margin-top: 0.5rem;\n      display: flex;\n      justify-content: space-between;\n      align-items: center;\n      gap: 1.25rem;\n    }\n\n    .char-counter {\n      flex: 1;\n      display: flex;\n      flex-direction: column;\n      gap: 0.25rem;\n    }\n\n    .clear-btn {\n      background: none;\n      border: none;\n      color: var(--text-subtle);\n      font-size: 0.8rem;\n      font-family: var(--font);\n      cursor: pointer;\n      padding: 0.2rem 0.5rem;\n      border-radius: 4px;\n      transition: color 0.15s, background 0.15s;\n      flex-shrink: 0;\n    }\n\n    .clear-btn:hover { background: var(--error-light); color: var(--error); }\n\n    /* =====================================================================\n       Grid layout (voice / speed / pitch)\n       ===================================================================== */\n    .grid-layout {\n      display: grid;\n      grid-template-columns: repeat(auto-fit, minmax(172px, 1fr));\n      gap: .6rem 1.25rem;\n    }\n\n    /* =====================================================================\n       Sliders\n       ===================================================================== */\n    .slider-group {\n      display: flex;\n      align-items: center;\n      gap: 0.75rem;\n      margin-top: 0.2rem;\n    }\n\n    .slider-group input[type=\"range\"] {\n      flex: 1;\n      height: 4px;\n      border-radius: 2px;\n      background: var(--border);\n      outline: none;\n      -webkit-appearance: none;\n      appearance: none;\n      cursor: pointer;\n    }\n\n    .slider-group input[type=\"range\"]::-webkit-slider-thumb {\n      -webkit-appearance: none;\n      width: 18px;\n      height: 18px;\n      border-radius: 50%;\n      background: var(--primary);\n      cursor: pointer;\n      box-shadow: 0 1px 4px var(--primary-shadow);\n      transition: transform 0.15s;\n    }\n\n    .slider-group input[type=\"range\"]::-webkit-slider-thumb:hover {\n      transform: scale(1.15);\n    }\n\n    .slider-group input[type=\"range\"]::-moz-range-thumb {\n      width: 18px;\n      height: 18px;\n      border-radius: 50%;\n      background: var(--primary);\n      cursor: pointer;\n      border: none;\n      box-shadow: 0 1px 4px var(--primary-shadow);\n    }\n\n    .slider-value {\n      font-weight: 600;\n      min-width: 46px;\n      text-align: right;\n      color: var(--primary);\n      font-size: 0.88rem;\n      font-variant-numeric: tabular-nums;\n    }\n\n    /* =====================================================================\n       Checkbox grid\n       ===================================================================== */\n    .checkbox-grid {\n      display: grid;\n      grid-template-columns: repeat(auto-fill, minmax(165px, 1fr));\n      gap: 0.6rem;\n    }\n\n    .checkbox-item {\n      display: flex;\n      align-items: center;\n      gap: 0.5rem;\n      padding: 0.5rem 0.65rem;\n      border-radius: var(--radius-sm);\n      border: 1.5px solid var(--border);\n      background: var(--surface);\n      cursor: pointer;\n      transition: border-color 0.15s, background 0.15s;\n      font-size: 0.88rem;\n      color: var(--text);\n      user-select: none;\n    }\n\n    .checkbox-item:hover {\n      border-color: var(--primary);\n      background: var(--primary-light);\n    }\n\n    .checkbox-item input[type=\"checkbox\"] {\n      width: 15px;\n      height: 15px;\n      margin: 0;\n      flex-shrink: 0;\n      accent-color: var(--primary);\n      cursor: pointer;\n    }\n\n    /* =====================================================================\n       Action buttons\n       ===================================================================== */\n    .button-group {\n      display: grid;\n      grid-template-columns: 1fr 1fr;\n      gap: 0.85rem;\n      margin-top: 1.75rem;\n    }\n\n    .btn {\n      display: inline-flex;\n      align-items: center;\n      justify-content: center;\n      gap: 0.55rem;\n      padding: 0.85rem 1rem;\n      border: none;\n      border-radius: var(--radius-sm);\n      font-size: 0.95rem;\n      font-weight: 600;\n      font-family: var(--font);\n      cursor: pointer;\n      transition: all 0.18s;\n      line-height: 1;\n    }\n\n    .btn:active { transform: scale(0.97); }\n\n    .btn:disabled {\n      opacity: 0.55;\n      cursor: not-allowed;\n      transform: none;\n    }\n\n    /* 标准模式 — outline 次要按钮 */\n    .btn-generate {\n      background: var(--surface);\n      color: var(--text);\n      border: 1.5px solid var(--border);\n      box-shadow: var(--shadow-sm);\n    }\n\n    .btn-generate:hover:not(:disabled) {\n      border-color: var(--primary);\n      color: var(--primary);\n      background: var(--primary-light);\n      box-shadow: var(--shadow-md);\n    }\n\n    /* 流式模式 — 填充主按钮 */\n    .btn-stream {\n      background: var(--primary);\n      color: #fff;\n      box-shadow: 0 3px 10px var(--primary-shadow);\n    }\n\n    .btn-stream:hover:not(:disabled) {\n      filter: brightness(1.08);\n      box-shadow: 0 5px 16px var(--primary-shadow);\n      transform: translateY(-1px);\n    }\n\n    /* 下载按钮 */\n    .btn-download {\n      background: var(--surface);\n      color: var(--primary);\n      border: 1.5px solid var(--primary);\n      padding: 0.7rem 1.4rem;\n      font-size: 0.9rem;\n    }\n\n    .btn-download:hover:not(:disabled) {\n      background: var(--primary);\n      color: #fff;\n      box-shadow: 0 4px 12px var(--primary-shadow);\n    }\n\n    /* =====================================================================\n       Status banner\n       ===================================================================== */\n    .status {\n      margin-top: 1.25rem;\n      padding: 0.8rem 1rem;\n      border-radius: var(--radius-sm);\n      font-size: 0.9rem;\n      font-weight: 500;\n      display: flex;\n      overflow-wrap: anywhere;\n      align-items: center;\n      gap: 0.6rem;\n      border: 1px solid transparent;\n    }\n\n\n    .status-info    { background: var(--info-light);    color: var(--info);    border-color: rgba(59,125,216,.2);  }\n    .status-success { background: var(--success-light); color: var(--success); border-color: rgba(45,158,107,.2);  }\n    .status-error   { background: var(--error-light);   color: var(--error);   border-color: rgba(200,64,64,.2);   }\n\n    /* =====================================================================\n       Audio player\n       ===================================================================== */\n    audio {\n      width: 100%;\n      margin-top: 1.25rem;\n      border-radius: var(--radius-sm);\n      height: 44px;\n    }\n\n    .download-section {\n      margin-top: 0.85rem;\n      display: flex;\n      justify-content: center;\n    }\n\n    /* =====================================================================\n       Responsive\n       ===================================================================== */\n    @media (max-width: 720px) {\n      body { background: var(--surface); }\n      .app-container { padding: 0; }\n\n      .container {\n        border-radius: 0;\n        border: none;\n        box-shadow: none;\n        min-height: 100vh;\n      }\n\n      .page-header { padding: 1.5rem 1.25rem 1.25rem; }\n      .page-body { padding: 1.25rem 1.25rem calc(2rem + env(safe-area-inset-bottom, 0px)); }\n\n      .slider-control {\n        display: grid;\n        grid-template-columns: 1fr auto;\n        align-items: center;\n      }\n      .slider-control label { margin: 0; }\n      .slider-control .slider-group { display: contents; }\n      .slider-control .slider-value { grid-area: 1 / 2; }\n      .slider-control input[type=\"range\"] {\n        grid-column: 1 / -1;\n        width: 100%;\n        height: 44px;\n        margin: 0;\n        /* 扩大触控区域，保留 4px 的可见轨道。 */\n        background: linear-gradient(var(--border), var(--border)) center / 100% 4px no-repeat;\n      }\n      .slider-control input[type=\"range\"]::-webkit-slider-thumb { width: 22px; height: 22px; }\n      .slider-control input[type=\"range\"]::-moz-range-thumb { width: 22px; height: 22px; }\n\n      .checkbox-grid { grid-template-columns: 1fr 1fr; }\n\n      .label-with-controls { flex-wrap: wrap; gap: 0.5rem; }\n      .pause-controls { margin-left: auto; }\n    }\n\n    @media (max-width: 480px) {\n      .page-header { gap: 0.75rem; }\n      .header-icon { width: 38px; height: 38px; }\n      .header-text h1 { font-size: 1.15rem; }\n\n      input[type=\"text\"],\n      input[type=\"password\"],\n      select,\n      textarea { font-size: 16px; }\n\n      .checkbox-grid { grid-template-columns: 1fr; }\n    }\n    .version { margin-left: auto; font-size: .8rem; color: var(--text-muted); }\n    .row { display: flex; gap: .55rem; align-items: center; flex-wrap: wrap; }\n    .row > input, .row > select { flex: 1 1 140px; min-width: 0; }\n    .row > label { margin: 0; }\n    .row > button, .row > a { min-height: 40px; }\n    .form-group, .slider-group input { min-width: 0; }\n    .hint { color: var(--text-muted); font-size: .82rem; margin: .5rem 0; }\n    .hint:empty { display: none; }\n    .voice-row { display: grid; grid-template-columns: 1fr 1.5fr auto auto; gap: .55rem; }\n    .voice-row > * { min-width: 0; }\n    .voice-row .btn { padding: .7rem .9rem; }\n    .grid-layout > div { min-width: 0; }\n    .page-body { padding-top: 1.4rem; }\n    .page-header { padding-block: 1.4rem; }\n    .section-card { margin-bottom: 1rem; }\n    .form-group { margin-bottom: 1rem; }\n    .button-group { margin-top: 1rem; }\n    .clear-btn { color: var(--text-muted); }\n    input[type=\"range\"]:disabled { opacity: .5; cursor: default; }\n    .slider-group { min-height: 40px; margin: 0; }\n    .slider-group input:focus-visible { outline: 2px solid var(--primary); outline-offset: 5px; }\n    .divider { margin: 1.1rem 0; border: none; border-top: 1px solid var(--border); }\n    .btn, .clear-btn, .btn-insert-pause, .checkbox-item { min-height: 38px; }\n    .btn[aria-pressed=\"true\"] { color: var(--primary); background: var(--primary-light); border-color: var(--primary); }\n    #previewText { white-space: pre-wrap; max-height: 14rem; overflow: auto; word-break: break-word;\n      padding: .8rem; border-radius: var(--radius-sm); border: 1px solid var(--border); background: var(--surface-inset); }\n    #download { text-decoration: none; }\n    #progress { width: 100%; accent-color: var(--primary); margin-top: .75rem; }\n    .status span { flex: 1; }\n    fieldset { margin: 0; border: 0; padding: 0; min-width: 0; }\n    fieldset:disabled { opacity: .55; }\n    .small-toggle { display: inline-flex; gap: .35rem; align-items: center; color: var(--text-muted); font-weight: 500; }\n    input[type=\"checkbox\"] { accent-color: var(--primary); }\n    @media (max-width: 640px) {\n      .voice-row { grid-template-columns: repeat(2,minmax(0,1fr)); }\n      .grid-layout { grid-template-columns: repeat(2,minmax(0,1fr)); }\n      #expression > :last-child { grid-column: 1 / -1; }\n      #expression:has(#roleGroup[hidden]) > :first-child { grid-column: 1 / -1; }\n      .voice-row input, .voice-row select { grid-column: span 2; }\n      .version { display: none; }\n      .btn { padding: .85rem .6rem; }\n    }\n    @media (max-width: 480px) {\n      .grid-layout > .slider-control { grid-column: 1 / -1; }\n    }\n  </style>\n</head>\n<body data-access=\"__ACCESS_MODE__\">\n  <div class=\"app-container\">\n    <main class=\"container\">\n      <header class=\"page-header\">\n        <div class=\"header-icon\">\n          <svg width=\"22\" height=\"22\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\">\n            <path d=\"M12 2a3 3 0 0 1 3 3v7a3 3 0 0 1-6 0V5a3 3 0 0 1 3-3z\"/>\n            <path d=\"M19 10v2a7 7 0 0 1-14 0v-2\"/>\n            <line x1=\"12\" y1=\"19\" x2=\"12\" y2=\"23\"/>\n            <line x1=\"8\" y1=\"23\" x2=\"16\" y2=\"23\"/>\n          </svg>\n        </div>\n        <div class=\"header-text\">\n          <h1>TTS 语音合成</h1>\n          <p>基于 Microsoft Edge TTS · 兼容 OpenAI 格式</p>\n        </div>\n        <span class=\"version\">v3.0</span>\n      </header>\n      <div class=\"page-body\">\n        <details class=\"section-card\" id=\"settings\">\n          <summary>API 配置与隐私 <span class=\"chevron\">⌄</span></summary>\n          <div class=\"section-body\">\n            <label for=\"baseUrl\">服务地址</label>\n            <input type=\"text\" id=\"baseUrl\" autocomplete=\"off\" spellcheck=\"false\">\n            <p class=\"hint\" id=\"accessHint\"></p>\n            <p class=\"hint\" id=\"legacy\" hidden>检测到旧版保存的数据。请先备份需要的草稿，再点“清除本地数据”移除旧记录。</p>\n            <label for=\"apiKey\">API Key</label>\n            <input type=\"password\" id=\"apiKey\" autocomplete=\"off\" placeholder=\"部署时设置的密钥\">\n            <p class=\"hint\">合成时文本会发送到指定服务及微软。记住的密钥和草稿以明文保存在这台设备上。</p>\n            <div class=\"row\">\n              <label class=\"small-toggle\"><input type=\"checkbox\" id=\"rememberKey\">记住密钥</label>\n              <label class=\"small-toggle\"><input type=\"checkbox\" id=\"rememberText\">保存草稿</label>\n              <button class=\"clear-btn\" id=\"forget\">清除本地数据</button>\n            </div>\n          </div>\n        </details>\n        <div class=\"form-group\">\n          <div class=\"label-with-controls\">\n            <label for=\"inputText\">输入文本</label>\n            <div class=\"pause-controls\">\n              <input type=\"number\" id=\"seconds\" aria-label=\"停顿秒数\" min=\"0.01\" max=\"20\" step=\".01\" value=\"1\" class=\"pause-input\">\n              <button id=\"pause\" class=\"btn-insert-pause\">插入停顿（秒）</button>\n            </div>\n          </div>\n          <textarea id=\"inputText\" placeholder=\"粘贴文章，或选中一段文字试听…\" autocomplete=\"off\"></textarea>\n          <div class=\"textarea-footer\">\n            <span class=\"char-counter hint\" id=\"count\"></span>\n            <button class=\"clear-btn\" id=\"preview\" aria-expanded=\"false\" aria-controls=\"previewText\">预览朗读稿</button>\n            <button class=\"clear-btn\" id=\"clear\">清空</button>\n          </div>\n          <div id=\"previewText\" hidden></div>\n        </div>\n        <div class=\"form-group\">\n          <label for=\"voice\">音色</label>\n          <div class=\"voice-row\">\n            <input id=\"search\" aria-label=\"搜索音色\" placeholder=\"搜索名称或语言\" type=\"text\">\n            <select id=\"voice\">\n              <!-- 普通话女声 · 按热门程度排序 -->\n              <optgroup label=\"普通话 · 女声\">\n                <option value=\"zh-CN-XiaoxiaoNeural\">晓晓（多风格 · 最热门）</option>\n                <option value=\"zh-CN-XiaoyiNeural\">晓伊（活泼）</option>\n                <option value=\"zh-CN-XiaochenNeural\">晓辰（开朗）</option>\n                <option value=\"zh-CN-XiaohanNeural\">晓涵（轻松）</option>\n                <option value=\"zh-CN-XiaorouNeural\">晓柔（温柔）</option>\n                <option value=\"zh-CN-XiaoyanNeural\">晓颜（专业）</option>\n                <option value=\"zh-CN-XiaoqiuNeural\">晓秋（沉稳）</option>\n                <option value=\"zh-CN-XiaozhenNeural\">晓甄（激情）</option>\n                <option value=\"zh-CN-XiaomengNeural\">晓梦（甜美清新）</option>\n                <option value=\"zh-CN-XiaomoNeural\">晓墨（多变表现力）</option>\n                <option value=\"zh-CN-XiaoruiNeural\">晓睿（年长）</option>\n                <option value=\"zh-CN-XiaoshuangNeural\">晓双（儿童）</option>\n                <option value=\"zh-CN-XiaoyouNeural\">晓悠（儿童）</option>\n              </optgroup>\n              <!-- 普通话男声 · 按热门程度排序 -->\n              <optgroup label=\"普通话 · 男声\">\n                <option value=\"zh-CN-YunyangNeural\">云扬（专业 · 最热门）</option>\n                <option value=\"zh-CN-YunxiNeural\">云希（阳光）</option>\n                <option value=\"zh-CN-YunjianNeural\">云健（激情）</option>\n                <option value=\"zh-CN-YunjieNeural\">云杰（自然随性）</option>\n                <option value=\"zh-CN-YunfengNeural\">云枫（沉稳磁性）</option>\n                <option value=\"zh-CN-YunhaoNeural\">云皓（阳光活力）</option>\n                <option value=\"zh-CN-YunzeNeural\">云泽（浑厚）</option>\n                <option value=\"zh-CN-YunyeNeural\">云野（豪迈粗犷）</option>\n                <option value=\"zh-CN-YunxiaNeural\">云夏（儿童）</option>\n              </optgroup>\n              <!-- 地方方言 -->\n              <optgroup label=\"地方方言\">\n                <option value=\"zh-CN-liaoning-XiaobeiNeural\">晓北（辽宁 · 女）</option>\n                <option value=\"zh-CN-liaoning-YunbiaoNeural\">云彪（辽宁 · 男）</option>\n                <option value=\"zh-CN-shaanxi-XiaoniNeural\">晓妮（陕西 · 女）</option>\n                <option value=\"zh-CN-henan-YundengNeural\">云登（河南 · 男）</option>\n                <option value=\"zh-CN-shandong-YunxiangNeural\">云翔（山东 · 男）</option>\n                <option value=\"zh-CN-sichuan-YunxiNeural\">云希（四川 · 男）</option>\n                <option value=\"zh-CN-guangxi-YunqiNeural\">云琦（广西 · 男）</option>\n              </optgroup>\n              <!-- 台湾普通话 -->\n              <optgroup label=\"台湾普通话\">\n                <option value=\"zh-TW-HsiaoChenNeural\">曉臻（女）</option>\n                <option value=\"zh-TW-HsiaoYuNeural\">曉雨（女）</option>\n                <option value=\"zh-TW-YunJheNeural\">雲哲（男）</option>\n              </optgroup>\n              <!-- 粤语 -->\n              <optgroup label=\"粤语（香港）\">\n                <option value=\"zh-HK-HiuMaanNeural\">曉曼（女）</option>\n                <option value=\"zh-HK-HiuGaaiNeural\">曉佳（女）</option>\n                <option value=\"zh-HK-WanLungNeural\">雲龍（男）</option>\n              </optgroup>\n              <!-- 英文女声 -->\n              <optgroup label=\"英文 · 女声 (en-US)\">\n                <option value=\"en-US-JennyNeural\">Jenny（最热门）</option>\n                <option value=\"en-US-AriaNeural\">Aria</option>\n                <option value=\"en-US-MichelleNeural\">Michelle</option>\n                <option value=\"en-US-MonicaNeural\">Monica</option>\n                <option value=\"en-US-NancyNeural\">Nancy</option>\n                <option value=\"en-US-SaraNeural\">Sara</option>\n                <option value=\"en-US-AmberNeural\">Amber</option>\n                <option value=\"en-US-AshleyNeural\">Ashley</option>\n                <option value=\"en-US-CoraNeural\">Cora</option>\n                <option value=\"en-US-ElizabethNeural\">Elizabeth</option>\n                <option value=\"en-US-JaneNeural\">Jane</option>\n                <option value=\"en-US-AnaNeural\">Ana（儿童）</option>\n              </optgroup>\n              <!-- 英文男声 -->\n              <optgroup label=\"英文 · 男声 (en-US)\">\n                <option value=\"en-US-GuyNeural\">Guy（最热门）</option>\n                <option value=\"en-US-DavisNeural\">Davis</option>\n                <option value=\"en-US-ChristopherNeural\">Christopher</option>\n                <option value=\"en-US-EricNeural\">Eric</option>\n                <option value=\"en-US-RogerNeural\">Roger</option>\n                <option value=\"en-US-SteffanNeural\">Steffan</option>\n                <option value=\"en-US-BrandonNeural\">Brandon</option>\n                <option value=\"en-US-JasonNeural\">Jason</option>\n                <option value=\"en-US-TonyNeural\">Tony</option>\n                <option value=\"en-US-JacobNeural\">Jacob</option>\n              </optgroup>\n            </select>\n            <button class=\"btn btn-generate\" id=\"favorite\" aria-pressed=\"false\">☆ 收藏</button>\n            <button class=\"btn btn-download\" id=\"listen\">试听音色</button>\n          </div>\n          <p class=\"hint\" id=\"voiceHint\"></p>\n          <input id=\"custom\" type=\"text\" placeholder=\"输入微软音色 ID，例如 ja-JP-NanamiNeural\" aria-label=\"自定义音色 ID\" hidden>\n        </div>\n        <div class=\"grid-layout\">\n          <div class=\"slider-control\">\n            <label for=\"speed\">语速</label>\n            <div class=\"slider-group\"><input type=\"range\" id=\"speed\" min=\".25\" max=\"2\" step=\".05\" value=\"1\"><output class=\"slider-value\" for=\"speed\"></output></div>\n          </div>\n          <div class=\"slider-control\">\n            <label for=\"pitch\">音调</label>\n            <div class=\"slider-group\"><input type=\"range\" id=\"pitch\" min=\".5\" max=\"1.5\" step=\".05\" value=\"1\"><output class=\"slider-value\" for=\"pitch\"></output></div>\n          </div>\n        </div>\n        <hr class=\"divider\">\n        <div class=\"grid-layout form-group\" id=\"expression\">\n          <div><label for=\"style\">表达风格</label><select id=\"style\"></select></div>\n          <div id=\"roleGroup\"><label for=\"role\">角色</label><select id=\"role\"></select></div>\n          <div id=\"degreeGroup\" class=\"slider-control\">\n            <label for=\"degree\">风格强度</label>\n            <div class=\"slider-group\"><input type=\"range\" id=\"degree\" min=\".01\" max=\"2\" step=\".01\" value=\"1\"><output class=\"slider-value\" for=\"degree\"></output></div>\n          </div>\n        </div>\n        <details class=\"section-card\">\n          <summary>文本清理 <span class=\"chevron\">⌄</span></summary>\n          <div class=\"section-body\">\n            <label class=\"small-toggle\"><input id=\"raw\" type=\"checkbox\">原文模式，跳过全部清理</label>\n            <fieldset id=\"cleaning\">\n              <div class=\"checkbox-grid\">\n                <label class=\"checkbox-item\"><input type=\"checkbox\" id=\"remove_markdown\" checked>移除 Markdown</label>\n                <label class=\"checkbox-item\"><input type=\"checkbox\" id=\"remove_emoji\" checked>移除表情</label>\n                <label class=\"checkbox-item\"><input type=\"checkbox\" id=\"remove_urls\" checked>移除 URL</label>\n                <label class=\"checkbox-item\"><input type=\"checkbox\" id=\"remove_line_breaks\" checked>合并空白与换行</label>\n                <label class=\"checkbox-item\"><input type=\"checkbox\" id=\"remove_citation_numbers\" checked>移除引用 [1]、【2】</label>\n              </div>\n              <label for=\"custom_keywords\">移除关键词（逗号分隔）</label>\n              <input type=\"text\" id=\"custom_keywords\" maxlength=\"500\" placeholder=\"广告词，品牌名\">\n            </fieldset>\n          </div>\n        </details>\n        <div class=\"button-group\">\n          <button class=\"btn btn-generate\" id=\"standard\">生成语音</button>\n          <button class=\"btn btn-stream\" id=\"stream\">流式生成</button>\n        </div>\n        <div class=\"status\" id=\"status\" role=\"status\" hidden>\n          <span id=\"message\"></span><button class=\"btn btn-generate\" id=\"stop\" hidden>停止生成</button>\n        </div>\n        <progress id=\"progress\" hidden aria-label=\"合成批次\"></progress>\n        <audio id=\"player\" controls hidden></audio>\n        <div class=\"download-section\"><a class=\"btn btn-download\" id=\"download\" hidden>下载 MP3</a></div>\n      </div>\n    </main>\n  </div>\n  <script>\n    // 同时打包到 Worker 和网页，按 UTF-16 长度计算请求上限。\nconst DEFAULT_CHUNK_SIZE = 300;\nconst MAX_CHUNKS = 40; // 免费版 50 次子请求，剩余 10 次留给鉴权和重试\nconst BREAK_TAG = /<break(?:\\s{1,4}time=([\"'])(\\d{1,5}(?:\\.\\d{1,3})?)(ms|s)\\1)?\\s{0,4}\\/>/gi;\nconst CLEANING = {\n  remove_markdown: true,\n  remove_emoji: true,\n  remove_urls: true,\n  remove_line_breaks: true,\n  remove_citation_numbers: true,\n  custom_keywords: ''\n};\n\nfunction cleanText(input, options = {}) {\n  const o = { ...CLEANING, ...options };\n  let text = input.replace(/\\r\\n?/g, '\\n').replace(/[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f]/g, '');\n  if (o.remove_markdown) {\n    // 先处理链接，防止 URL 规则吃掉右括号和后面的中文正文。\n    text = text.replace(/(!?)\\[([^\\[\\]\\n]*)\\]\\((?:[^()\\n]|\\([^()\\n]*\\))*\\)/g,\n      (_, image, title) => image ? '' : title)\n      .replace(/^[ \\t]{0,3}#{1,6}[ \\t]+/gm, '')\n      .replace(/^ *\\x60{3}[^\\n]*$/gm, '')\n      .replace(/(\\*{1,2}|__|\\x60)([^\\n]+?)\\1/g, '$2')\n      .replace(/(^|[^\\w])_([^_\\n]+)_(?!\\w)/g, '$1$2');\n  }\n  if (o.remove_urls) {\n    text = text.replace(/https?:\\/\\/[^\\s<>\"'，。；！？、：）（【】《》“”‘’]+/gi, '');\n  }\n  if (o.custom_keywords) {\n    for (const word of o.custom_keywords.split(/[,，]/).map(s => s.trim()).filter(Boolean)) {\n      text = text.replaceAll(word, '');\n    }\n  }\n  if (o.remove_emoji) {\n    text = text.replace(/(?:\\p{Extended_Pictographic}|\\p{Emoji_Presentation})[\\uFE0F\\p{Emoji_Modifier}]*(?:\\u200d\\p{Extended_Pictographic}[\\uFE0F\\p{Emoji_Modifier}]*)*/gu, '');\n  }\n  if (o.remove_citation_numbers) text = text.replace(/\\[\\d{1,3}\\]|【\\d{1,3}】/g, '');\n  if (o.remove_line_breaks) {\n    text = text.replace(/[ \\t]+/g, ' ').replace(/ *\\n */g, ' ');\n  }\n  return text.trim();\n}\n\nfunction smartChunkText(text, limit = DEFAULT_CHUNK_SIZE) {\n  // 不拆开停顿、代理对和小数点。优先在后半段的句末或词界断开。\n  const chunks = [];\n  const tokens = new RegExp(BREAK_TAG.source + '|\\\\d{1,12}\\\\.\\\\d{1,12}|.', 'gisu');\n  let start = 0, sentence = 0, word = 0;\n  for (const { 0: token, index } of text.matchAll(tokens)) {\n    if (index + token.length - start > limit) {\n      const middle = start + limit / 2;\n      const end = sentence >= middle ? sentence : word >= middle ? word : index;\n      chunks.push(text.slice(start, end));\n      start = end;\n    }\n    if (/[。！？!?；;\\n]/.test(token) || (token === '.' && !/\\d/.test(text[index + 1]))) {\n      sentence = index + token.length;\n    } else if (/^[\\s，、,:：]$/.test(token)) word = index + token.length;\n  }\n  if (start < text.length) chunks.push(text.slice(start));\n  return chunks;\n}\n\n    'use strict';\nconst $ = id => document.getElementById(id);\nconst input = $('inputText');\nconst player = $('player');\nconst mode = document.body.dataset.access;\nconst storageKey = 'edge_tts_v3';\nlet active, lastAudio, previewAudio;\n\nfunction status(message, type = 'info') {\n  $('status').hidden = false;\n  $('status').className = 'status status-' + type;\n  $('message').textContent = message;\n}\n\nfunction load(key) {\n  try { return JSON.parse(localStorage.getItem(key)) || {}; }\n  catch { return {}; }\n}\n\nconst settings = load(storageKey);\nconst favorites = new Set(Array.isArray(settings.favorites) ? settings.favorites : []);\nconst fields = ['speed', 'pitch', 'voice', 'custom', 'style', 'role', 'degree', 'raw', ...Object.keys(CLEANING)];\nfunction save() {\n  const data = { favorites: [...favorites], baseUrl: $('baseUrl').value };\n  for (const name of fields) {\n    if (name === 'custom_keywords' && !$('rememberText').checked) continue;\n    const el = $(name);\n    data[name] = el.type === 'checkbox' ? el.checked : el.value;\n  }\n  if ($('rememberKey').checked) data.apiKey = $('apiKey').value;\n  if ($('rememberText').checked) data.text = input.value;\n  try { localStorage.setItem(storageKey, JSON.stringify(data)); }\n  catch { $('accessHint').textContent = '浏览器无法保存设置，本次仍可使用。'; }\n}\n\n// 首次升级把旧草稿和密钥带入页面，持久保存需要再次主动选择。\nconst hasLegacy = !!(load('tts_config').apiKey || load('tts_form').inputText);\nconst previous = Object.keys(settings).length ? {} : load('tts_config');\nconst previousForm = Object.keys(settings).length ? {} : load('tts_form');\n$('legacy').hidden = !hasLegacy;\n$('baseUrl').value = settings.baseUrl || previous.baseUrl || location.origin;\n$('apiKey').value = settings.apiKey ?? previous.apiKey ?? '';\ninput.value = settings.text ?? previousForm.inputText ?? '';\n$('rememberKey').checked = Object.hasOwn(settings, 'apiKey');\n$('rememberText').checked = Object.hasOwn(settings, 'text');\n$('settings').open = (!$('apiKey').value && mode !== 'anonymous') || !!previous.apiKey || !!previousForm.inputText;\nfunction accessHint() {\n  const local = $('baseUrl').value.replace(/\\/(v1\\/?)?$/, '') === location.origin;\n  $('accessHint').textContent = !local ? '自定义服务地址，请确认可信后再输入密钥。' :\n    mode === 'anonymous' ? '本服务已允许匿名使用，可留空密钥。' :\n    mode === 'protected' ? '已连接当前域名，请填写部署时设置的 API Key。' :\n    '尚未配置服务，请在 Worker 中添加 API_KEY 机密并重新部署。';\n}\naccessHint();\n$('baseUrl').oninput = () => {\n  $('apiKey').value = '';\n  $('rememberKey').checked = false;\n  accessHint();\n};\n$('forget').onclick = () => {\n  if (!confirm('将清除本机的密钥、草稿和收藏，并重新加载页面。确定继续吗？')) return;\n  try {\n    for (const key of [storageKey, 'tts_config', 'tts_form']) localStorage.removeItem(key);\n    location.reload();\n  } catch { status('无法访问浏览器存储', 'error'); }\n};\n\nconst catalog = [...$('voice').options].map(o => ({\n  id: o.value, name: o.text, group: o.parentNode.label\n}));\nconst styles = {\n  Xiaoxiao: 'affectionate angry assistant calm chat cheerful customerservice excited fearful friendly gentle lyrical newscast poetry-reading sad serious sorry whispering',\n  Xiaoyi: 'affectionate angry cheerful disgruntled embarrassed fearful gentle sad serious',\n  Xiaohan: 'affectionate angry calm cheerful disgruntled embarrassed fearful gentle sad serious',\n  Xiaomo: 'affectionate angry calm cheerful depressed disgruntled embarrassed envious fearful gentle sad serious',\n  Xiaomeng: 'chat', Xiaorui: 'angry calm fearful sad', Xiaoshuang: 'chat',\n  Xiaozhen: 'angry cheerful disgruntled fearful sad serious',\n  Yunxi: 'angry assistant chat cheerful depressed disgruntled embarrassed fearful narration-relaxed newscast sad serious',\n  Yunyang: 'customerservice narration-professional newscast-casual',\n  Yunjian: 'angry cheerful depressed disgruntled documentary-narration narration-relaxed sad serious sports-commentary sports-commentary-excited',\n  Yunfeng: 'angry cheerful depressed disgruntled fearful sad serious',\n  Yunxia: 'angry calm cheerful fearful sad',\n  Yunye: 'angry calm cheerful disgruntled embarrassed fearful sad serious'\n};\nconst labels = {\n  general: '自然', affectionate: '深情', angry: '生气', assistant: '助手', calm: '平静', chat: '聊天',\n  cheerful: '愉快', customerservice: '客服', depressed: '低落', disgruntled: '不满', embarrassed: '尴尬',\n  envious: '羡慕', excited: '兴奋', fearful: '害怕', friendly: '友好', gentle: '温柔', lyrical: '抒情',\n  newscast: '新闻播报', 'poetry-reading': '诗歌朗诵', sad: '悲伤', serious: '严肃', sorry: '歉意',\n  whispering: '耳语', 'narration-relaxed': '轻松旁白', 'narration-professional': '专业旁白',\n  'newscast-casual': '轻松播报', 'sports-commentary': '体育解说', 'sports-commentary-excited': '激情解说',\n  'documentary-narration': '纪录片旁白', '': '默认角色', Boy: '男孩', Girl: '女孩', Narrator: '旁白',\n  YoungAdultMale: '青年男声', YoungAdultFemale: '青年女声', OlderAdultFemale: '成熟女声',\n  OlderAdultMale: '成熟男声', SeniorFemale: '老年女声', SeniorMale: '老年男声'\n};\n\nfunction voiceId() {\n  return $('voice').value === 'custom' ? $('custom').value.trim() : $('voice').value;\n}\n\nfunction updateVoice(reset = true) {\n  const id = voiceId();\n  $('custom').hidden = $('voice').value !== 'custom';\n  $('favorite').disabled = !id;\n  $('favorite').textContent = favorites.has(id) ? '★ 已收藏' : '☆ 收藏';\n  $('favorite').setAttribute('aria-pressed', String(favorites.has(id)));\n  if (!reset) return;\n  const name = /^zh-CN-(\\w+)Neural$/.exec(id)?.[1];\n  const list = Object.hasOwn(styles, name) ? styles[name] : '';\n  const roles = name === 'Yunxi' ? ['Boy', 'Narrator', 'YoungAdultMale'] :\n    ['Xiaomo', 'Yunye'].includes(name) ? Object.keys(labels).filter(k => /^[A-Z]/.test(k) && k !== 'Narrator') : [];\n  $('expression').hidden = !list;\n  $('roleGroup').hidden = !roles.length;\n  $('style').replaceChildren(...['general', ...list.split(' ').filter(Boolean)].map(v => new Option(labels[v], v)));\n  $('role').replaceChildren(...['', ...roles].map(v => new Option(labels[v], v)));\n  updateStyle();\n}\n\nfunction renderVoices(selected) {\n  const query = $('search').value.toLowerCase().trim();\n  const all = [...catalog];\n  for (const id of favorites) {\n    if (!catalog.some(v => v.id === id)) all.push({ id, name: id, group: '自定义' });\n  }\n  const groups = new Map();\n  for (const v of all) {\n    if (![v.name, v.id, v.group].join(' ').toLowerCase().includes(query)) continue;\n    const name = favorites.has(v.id) ? '我的收藏' : v.group;\n    if (!groups.has(name)) {\n      const group = document.createElement('optgroup');\n      group.label = name;\n      groups.set(name, group);\n    }\n    groups.get(name).append(new Option(v.name, v.id));\n  }\n  const select = $('voice');\n  select.replaceChildren(...groups.values());\n  if (groups.has('我的收藏')) select.prepend(groups.get('我的收藏'));\n  $('voiceHint').textContent = groups.size ? '选中输入框中的文字可试听选段，未选中时使用示例句。' : '没有匹配项，可输入完整的音色 ID。';\n  select.append(new Option('自定义音色 ID…', 'custom'));\n  if ([...select.options].some(o => o.value === selected)) select.value = selected;\n  updateVoice(select.value !== selected);\n}\n\n$('search').oninput = () => renderVoices($('voice').value);\n$('voice').onchange = () => updateVoice();\n$('custom').oninput = () => updateVoice();\n$('favorite').onclick = () => {\n  const id = voiceId();\n  if (!/^[a-zA-Z0-9][\\w.:-]{0,127}$/.test(id)) return status('请输入有效音色 ID', 'error');\n  if (favorites.has(id)) favorites.delete(id);\n  else favorites.add(id);\n  renderVoices($('voice').value);\n  save();\n};\nfunction updateStyle() {\n  $('degree').disabled = $('style').value === 'general';\n  $('role').disabled = $('degree').disabled;\n  $('degreeGroup').hidden = $('degree').disabled;\n  if ($('degree').disabled) $('role').value = '';\n}\n$('style').onchange = updateStyle;\nrenderVoices(settings.voice || previousForm.voice || catalog[0].id);\n$('custom').value = settings.custom || '';\nupdateVoice();\nfor (const name of fields) {\n  const el = $(name);\n  const value = settings[name] ?? previousForm[name];\n  if (value === undefined || name === 'voice') continue;\n  if (el.type === 'checkbox') el.checked = value;\n  else if (el.tagName !== 'SELECT' || [...el.options].some(o => o.value === value)) el.value = value;\n}\nupdateStyle();\nfunction draft(text) {\n  if ($('raw').checked) return text.trim();\n  const options = {};\n  for (const key of Object.keys(CLEANING)) {\n    options[key] = key === 'custom_keywords' ? $(key).value : $(key).checked;\n  }\n  return cleanText(text, options);\n}\n\nfunction updateForm() {\n  for (const el of document.querySelectorAll('output')) el.value = Number($(el.htmlFor[0]).value).toFixed(2);\n  $('cleaning').disabled = $('raw').checked;\n  $('count').textContent = input.value.length.toLocaleString() + ' 字符';\n  if (!$('previewText').hidden) $('previewText').textContent = draft(input.value) || '暂无可朗读的内容';\n}\nupdateForm();\ndocument.addEventListener('input', () => { updateForm(); save(); });\ndocument.addEventListener('change', save);\n$('preview').onclick = () => {\n  $('previewText').hidden = !$('previewText').hidden;\n  $('preview').setAttribute('aria-expanded', String(!$('previewText').hidden));\n  $('preview').textContent = $('previewText').hidden ? '预览朗读稿' : '收起预览';\n  updateForm();\n};\n$('clear').onclick = () => { input.value = ''; updateForm(); save(); input.focus(); };\n$('pause').onclick = () => {\n  const seconds = $('seconds').valueAsNumber;\n  if (!Number.isFinite(seconds) || !$('seconds').reportValidity()) return;\n  input.setRangeText('<break time=\"' + seconds + 's\"/>', input.selectionStart, input.selectionEnd, 'end');\n  input.focus();\n  updateForm();\n  save();\n};\n\nfunction apiConfig() {\n  const url = new URL($('baseUrl').value.trim() || location.origin);\n  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);\n  if ((url.protocol !== 'https:' && !local) ||\n      url.username || url.password || url.search || url.hash) throw new Error('请使用 HTTPS 服务地址');\n  url.pathname = url.pathname.replace(/\\/+$/, '').replace(/\\/v1$/, '') + '/v1/audio/speech';\n  const headers = { 'Content-Type': 'application/json' };\n  const key = $('apiKey').value.trim();\n  if (key) headers.Authorization = 'Bearer ' + key;\n  else if (url.origin === location.origin && mode !== 'anonymous') {\n    $('settings').open = true;\n    $('apiKey').focus();\n    throw new Error(mode === 'protected' ? '请先填写 API Key' : '请先为 Worker 配置 API_KEY');\n  }\n  return { url, headers };\n}\n\n// 所有等待都有统一的取消和失败出口，避免事件回调抛错后界面停在加载中。\nfunction waitFor(target, event, signal) {\n  return new Promise((resolve, reject) => {\n    const done = () => settle(resolve);\n    const fail = () => settle(() => reject(new Error('播放器不可用')));\n    const timer = setTimeout(fail, 6000);\n    function settle(fn) {\n      clearTimeout(timer);\n      target.removeEventListener(event, done);\n      target.removeEventListener('error', fail);\n      signal.removeEventListener('abort', fail);\n      fn();\n    }\n    target.addEventListener(event, done);\n    target.addEventListener('error', fail);\n    signal.addEventListener('abort', fail, { once: true });\n    if (signal.aborted) fail();\n  });\n}\n\nasync function openPlayer(signal) {\n  if (!window.MediaSource?.isTypeSupported?.('audio/mpeg')) return null;\n  const source = new MediaSource();\n  const url = URL.createObjectURL(source);\n  const opened = waitFor(source, 'sourceopen', signal);\n  player.src = url;\n  player.hidden = false;\n  player.play().catch(() => {});\n  try {\n    await opened;\n    const buffer = source.addSourceBuffer('audio/mpeg');\n    return {\n      async append(bytes) {\n        buffer.appendBuffer(bytes);\n        await waitFor(buffer, 'updateend', signal);\n      },\n      end() { source.endOfStream(); }\n    };\n  } finally { URL.revokeObjectURL(url); }\n}\n\nfunction showPlayer(url, play = true) {\n  player.pause();\n  player.removeAttribute('src');\n  player.hidden = !url;\n  if (url) player.src = url;\n  player.load();\n  if (url && play) player.play().catch(() => {});\n}\n\nfunction batches(text) {\n  const chunks = smartChunkText(text);\n  const result = [];\n  for (let i = 0; i < chunks.length; i += MAX_CHUNKS) {\n    const batch = chunks.slice(i, i + MAX_CHUNKS).join('');\n    if (batch.trim()) result.push(batch);\n  }\n  return result;\n}\n\nasync function generate(stream, preview = false) {\n  if (active) return;\n  const job = new AbortController();\n  const { signal } = job;\n  let timer, timedOut = false;\n  const resetTimeout = () => {\n    clearTimeout(timer);\n    timer = setTimeout(() => { timedOut = true; job.abort(); }, 105000);\n  };\n  const buttons = [$('standard'), $('stream'), $('listen')];\n  try {\n    const { url, headers } = apiConfig();\n    const voice = voiceId();\n    if (!voice) throw new Error('请输入音色 ID');\n    const selection = input.value.slice(input.selectionStart, input.selectionEnd);\n    const sample = voice.startsWith('en-') ? 'Hello, this is a short preview of my voice.' : '你好，欢迎试听我的声音。今天的阳光很好，我们一起去散步吧。';\n    const text = draft(preview ? selection || sample : input.value);\n    if (!text) throw new Error('没有可朗读的内容，请检查输入和清理选项');\n    const parts = batches(text);\n    const params = {\n      voice, speed: Number($('speed').value), pitch: Number($('pitch').value),\n      style: $('style').value, role: $('role').value, style_degree: Number($('degree').value),\n      // 本地已清理，旧版服务只认识 cleaning_options。\n      raw: true,\n      cleaning_options: Object.fromEntries(Object.keys(CLEANING).map(k => [k, k === 'custom_keywords' ? '' : false]))\n    };\n    active = job;\n    buttons.forEach(b => b.disabled = true);\n    $('stop').hidden = false;\n    $('progress').hidden = parts.length === 1;\n    $('progress').max = parts.length;\n    $('progress').value = 0;\n    if (previewAudio) URL.revokeObjectURL(previewAudio);\n    previewAudio = null;\n    showPlayer(null);\n    status('正在连接语音服务…');\n    let live;\n    if (stream) {\n      try { live = await openPlayer(signal); }\n      catch { showPlayer(null); }\n    }\n    const audio = [];\n    for (const [i, part] of parts.entries()) {\n      signal.throwIfAborted();\n      const prefix = preview ? '正在试听' : live ? '正在流式生成' : stream ? '已切换为普通生成' : '正在生成';\n      status(prefix + (parts.length > 1 ? ' · 第 ' + (i + 1) + ' / ' + parts.length + ' 批' : '') + '…');\n      resetTimeout();\n      const res = await fetch(url, {\n        method: 'POST', headers, signal, redirect: 'error',\n        body: JSON.stringify({ ...params, input: part, stream: !!live })\n      });\n      if (!res.ok) {\n        if (res.status === 401) $('settings').open = true;\n        const data = await res.json().catch(() => null);\n        throw new Error(data?.error?.message || '请求失败，HTTP ' + res.status);\n      }\n      const reader = res.body.getReader();\n      const before = audio.length;\n      while (true) {\n        resetTimeout();\n        const { done, value } = await reader.read();\n        if (done) break;\n        if (!value.byteLength) continue;\n        audio.push(value);\n        if (live) {\n          try { await live.append(value); }\n          catch {\n            signal.throwIfAborted();\n            live = null;\n            showPlayer(null);\n            status('播放器无法继续流式播放，正在接收完整音频…');\n          }\n        }\n      }\n      if (audio.length === before) throw new Error('服务返回空音频，请检查音色或稍后重试');\n      $('progress').value = i + 1;\n    }\n    signal.throwIfAborted();\n    if (live) {\n      try { live.end(); } catch { live = null; }\n    }\n    const blobUrl = URL.createObjectURL(new Blob(audio, { type: 'audio/mpeg' }));\n    if (preview) previewAudio = blobUrl;\n    else {\n      if (lastAudio) URL.revokeObjectURL(lastAudio);\n      lastAudio = blobUrl;\n      $('download').href = blobUrl;\n      $('download').download = 'tts-' + Date.now() + '.mp3';\n      $('download').hidden = false;\n    }\n    if (!live) showPlayer(blobUrl);\n    $('download').textContent = preview ? '下载上次生成的 MP3' : '下载 MP3';\n    status(preview ? '试听已就绪' : '合成完成，可播放或下载', 'success');\n  } catch (err) {\n    if (active) {\n      showPlayer(lastAudio, false);\n      if (lastAudio) $('download').textContent = '下载上次生成的 MP3';\n    }\n    const msg = timedOut ? '接收超时，请重试' : signal.aborted ? '已停止生成' : err.message;\n    status(msg, signal.aborted && !timedOut ? 'info' : 'error');\n  } finally {\n    clearTimeout(timer);\n    job.abort();\n    active = null;\n    buttons.forEach(b => b.disabled = false);\n    $('stop').hidden = $('progress').hidden = true;\n  }\n}\n\n$('standard').onclick = () => generate(false);\n$('stream').onclick = () => generate(true);\n$('listen').onclick = () => generate(false, true);\n$('stop').onclick = () => active?.abort();\ndocument.addEventListener('selectionchange', () => {\n  $('listen').textContent = input.selectionStart !== input.selectionEnd ? '试听选段' : '试听音色';\n});\n\n  </script>\n</body>\n</html>\n";
}
