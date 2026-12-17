// 台本状态仅包含原稿行、局部改动与角色配置，可以直接存入 IndexedDB。
const castVoices = ['Xiaoxiao', 'Yunxi', 'Xiaoyi', 'Yunjian', 'Xiaohan', 'Yunye'];
const speakerPattern = /^([\p{L}_][\p{L}\p{N}_·. -]{0,31})[：:](?!\/\/)/u;
const validVoice = /^[a-zA-Z0-9][\w.:-]{0,127}$/;

function newScript() {
  return { cast: new Map(), rows: [], nextId: 1 };
}

function defaultPart(voice) {
  return { voice, speed: 1, pitch: 1, style: 'general', style_degree: 1, gap: 240 };
}

// 优先匹配未改动的首尾和移动过的原行。局部改字时，保留这一句的配音设置。
function syncScript(script, source) {
  let offset = 0;
  const rows = [];
  for (const line of source.split('\n')) {
    const start = offset;
    offset += line.length + 1;
    const raw = line.trim();
    const prefix = speakerPattern.exec(raw);
    const speaker = prefix ? prefix[1].trim() : '旁白';
    const content = raw.slice(prefix?.[0].length || 0).trim();
    if (!content && !prefix) continue;
    if (!script.cast.has(speaker)) {
      const name = castVoices[script.cast.size % castVoices.length];
      script.cast.set(speaker, defaultPart('zh-CN-' + name + 'Neural'));
    }
    rows.push({ raw, speaker, content, start, end: start + line.length });
  }
  const old = script.rows;
  function inherit(row, prior) {
    row.id = prior?.id ?? script.nextId++;
    row.changes = prior?.speaker === row.speaker ? prior.changes : {};
  }
  let left = 0, right = rows.length, end = old.length;
  while (left < Math.min(end, right) && rows[left].raw === old[left].raw) {
    inherit(rows[left], old[left]);
    left++;
  }
  while (left < Math.min(end, right) && rows[right - 1].raw === old[end - 1].raw) {
    inherit(rows[--right], old[--end]);
  }
  const matches = new Map();
  for (let i = end - 1; i >= left; i--) {
    if (!matches.has(old[i].raw)) matches.set(old[i].raw, []);
    matches.get(old[i].raw).push(old[i]);
  }
  const used = new Set();
  for (let i = left; i < right; i++) {
    const prior = matches.get(rows[i].raw)?.pop();
    if (prior) {
      used.add(prior);
      inherit(rows[i], prior);
    }
  }
  for (let i = left; i < right; i++) {
    if (!rows[i].id) inherit(rows[i], end === right && !used.has(old[i]) ? old[i] : null);
  }
  script.rows = rows;
}

function partChanges(base, part) {
  const changes = {};
  for (const key of ['voice', 'speed', 'pitch', 'style', 'style_degree', 'gap']) {
    if (base[key] !== part[key]) changes[key] = part[key];
  }
  return changes;
}

function scriptPlan(script, source, render, styleList) {
  syncScript(script, source);
  const segments = [];
  for (const row of script.rows) {
    if (!row.content) continue;
    const text = render(row.content);
    if (!text) continue;
    const { gap, ...params } = { ...script.cast.get(row.speaker), ...row.changes };
    if (!styleList(params.voice).includes(params.style)) params.style = 'general';
    if (params.style === 'general') params.style_degree = 1;
    // 行尾停顿在本地拼接，调整间隔和段落位置均无需再次合成。
    const key = 'script\n' + row.id + '\n' + JSON.stringify(params) + '\n' + text;
    segments.push({ ...row, text, params, gap, index: segments.length, key, chapter: 0 });
  }
  return { chapters: ['台本'], segments };
}

// 与 edge-tts-podcast 的 csv.DictReader(delimiter="\t") 交换，支持引号转义。
function tabFields(line) {
  const fields = [];
  let field = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (line[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '\t') { fields.push(field); field = ''; }
    else if (c === '"' && !field) quoted = true;
    else field += c;
  }
  if (quoted) throw new Error('引号未闭合。每句台词请写在同一行。');
  return [...fields, field];
}

function parseLines(source, styleList) {
  const lines = source.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  const header = tabFields(lines.shift());
  const required = ['done', 'voice_id', 'content'];
  if (!required.every(key => header.includes(key)) || new Set(header).size !== header.length) {
    throw new Error('请使用制表符分隔的 lines.csv，表头需包含 done、voice_id、content。');
  }
  const script = newScript(), voices = new Map(), parts = [], done = [], text = [];
  for (const [i, line] of lines.entries()) {
    if (!line) continue;
    const fields = tabFields(line);
    const get = key => fields[header.indexOf(key)]?.trim() || '';
    function invalid(key) { throw new Error('lines.csv 第 ' + (i + 2) + ' 行的 ' + key + ' 无效'); }
    function number(key, min, max, fallback) {
      const n = get(key) ? Number(get(key)) : fallback;
      if (!Number.isFinite(n) || n < min || n > max) invalid(key);
      return n;
    }
    if (fields.length > header.length || required.some(k => fields[header.indexOf(k)] == null)) invalid('列数');
    const voice = get('voice_id'), content = get('content');
    if (!validVoice.test(voice)) invalid('voice_id');
    if (!content) invalid('content');
    if (!voices.has(voice)) voices.set(voice, '角色' + (voices.size + 1));
    const speaker = get('speaker') || voices.get(voice);
    if (speakerPattern.exec(speaker + '：')?.[1] !== speaker) invalid('speaker');
    const style = get('style') || 'general';
    if (!styleList(voice).includes(style)) invalid('style');
    const part = {
      voice, speed: number('speed', .25, 2, 1), pitch: number('pitch', .5, 1.5, 1),
      style, style_degree: number('style_degree', .01, 2, 1), gap: number('pause_ms', 0, 20000, 240)
    };
    if (!Number.isInteger(part.gap)) invalid('pause_ms');
    if (!script.cast.has(speaker)) script.cast.set(speaker, part);
    parts.push(part);
    done.push(get('done') === '1');
    text.push(speaker + '：' + content);
  }
  if (!text.length) throw new Error('lines.csv 没有台词。');
  const sourceText = text.join('\n');
  syncScript(script, sourceText);
  script.rows.forEach((row, i) => { row.changes = partChanges(script.cast.get(row.speaker), parts[i]); });
  return { script, source: sourceText, done };
}

function writeLines(segments, hasAudio) {
  const lines = ['done\tvoice_id\tcontent\tspeed\tpitch\tspeaker\tstyle\tstyle_degree\tpause_ms'];
  const quote = value => /["\t]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
  for (const s of segments) {
    const p = s.params;
    lines.push([hasAudio(s) ? 1 : 0, p.voice, quote(s.content), p.speed, p.pitch,
      s.speaker, p.style, p.style_degree, s.gap].join('\t'));
  }
  return lines.join('\n') + '\n';
}

// 24 kHz MPEG-2 Layer III 每帧 576 个采样点。静音和字幕统一按完整帧计算。
const frameMs = 24;
const gapFrames = ms => Math.round(ms / frameMs);
const audioInfo = new WeakMap();

async function inspectClip(blob) {
  if (audioInfo.has(blob)) return audioInfo.get(blob);
  const frames = await mp3Frames(blob);
  const bytes = new Uint8Array(await frames.arrayBuffer());
  let count = 0, offset = 0;
  while (offset < bytes.length) {
    const size = mp3FrameBytes(bytes, offset);
    if (!size || offset + size > bytes.length) throw new Error('需要完整的 24 kHz 单声道 MP3，请重新生成。');
    offset += size;
    count++;
  }
  const info = { frames, duration: count * frameMs, rate: bytes[2] & 240 };
  audioInfo.set(blob, info);
  return info;
}

function silentFrames(count, rate) {
  const header = [255, 243, rate | 4, 192];
  const size = mp3FrameBytes(header, 0);
  const bytes = new Uint8Array(size * count);
  for (let i = 0; i < count; i++) bytes.set(header, i * size);
  return bytes;
}

function timecode(ms, vtt) {
  const pad = (n, digits = 2) => String(Math.floor(n)).padStart(digits, '0');
  return pad(ms / 3600000) + ':' + pad(ms / 60000 % 60) + ':' + pad(ms / 1000 % 60) +
    (vtt ? '.' : ',') + pad(ms % 1000, 3);
}

async function renderScript(segments, clips, format) {
  const parts = [], vtt = format === 'vtt';
  if (vtt) parts.push('WEBVTT\n\n');
  let ms = 0;
  for (const [i, s] of segments.entries()) {
    const { frames, duration, rate } = await inspectClip(clips.get(s.key));
    const gap = i + 1 < segments.length ? gapFrames(s.gap) : 0;
    if (format === 'mp3') {
      parts.push(frames);
      if (gap) parts.push(silentFrames(gap, rate));
    } else {
      const caption = s.content.replace(BREAK_TAG, '').trim();
      if (caption) {
        const plain = s.speaker + '：' + caption;
        const escaped = plain.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
        parts.push((vtt ? '' : (i + 1) + '\n') + timecode(ms, vtt) + ' --> ' +
          timecode(ms + duration, vtt) + '\n' + escaped + '\n\n');
      }
    }
    ms += duration + gap * frameMs;
  }
  return new Blob(parts, { type: format === 'mp3' ? 'audio/mpeg' : vtt ? 'text/vtt' : 'application/x-subrip' });
}

// 标准 ZIP 的存储模式。音频已经压缩，只写入固定的 ASCII 文件名和原始 Blob。
async function podcastZip(segments, clips) {
  const files = [['lines.csv', new Blob([writeLines(segments, s => clips.has(s.key))])]];
  for (const [i, s] of segments.entries()) {
    if (clips.has(s.key)) files.push(['voices/' + (i + 1) + '.mp3', clips.get(s.key)]);
  }
  const table = Uint32Array.from({ length: 256 }, (_, byte) => {
    let n = byte;
    for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
    return n;
  });
  const local = [], directory = [];
  let offset = 0, size = 0;
  for (const [path, file] of files) {
    const name = new TextEncoder().encode(path);
    if (files.length >= 65535 || offset + size + file.size + 128 >= 0xffffffff) {
      throw new Error('超出标准 ZIP 容量，请分期导出。');
    }
    let crc = -1;
    for (const byte of new Uint8Array(await file.arrayBuffer())) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8);
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(12, 33, true); // 1980-01-01
    header.setUint32(14, ~crc, true);
    header.setUint32(18, file.size, true);
    header.setUint32(22, file.size, true);
    header.setUint16(26, name.length, true);
    local.push(header, name, file);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    new Uint8Array(entry.buffer).set(new Uint8Array(header.buffer, 4), 6);
    entry.setUint32(42, offset, true);
    directory.push(entry, name);
    offset += 30 + name.length + file.size;
    size += 46 + name.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...local, ...directory, end], { type: 'application/zip' });
}
