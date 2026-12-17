// 本地朗读稿处理。项目中保留原文，词典只作用于要合成的文字。
function pronunciationRules(source) {
  const entries = new Map();
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const split = line.indexOf('=');
    const word = line.slice(0, split).trim();
    const reading = line.slice(split + 1).trim();
    if (split < 1 || !word || !reading) throw new Error('读音词典第 ' + (index + 1) + ' 行请填写「原词=读法」');
    entries.set(word, reading);
  }
  if (!entries.size) return text => text;
  const words = [...entries.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(words.map(s => s.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')).join('|'), 'gu');
  // 保护停顿标签，替换结果不再参与下一次匹配。
  return text => {
    let out = '', start = 0;
    const replace = value => value.replace(pattern, key => entries.get(key));
    for (const tag of text.matchAll(BREAK_TAG)) {
      out += replace(text.slice(start, tag.index)) + tag[0];
      start = tag.index + tag[0].length;
    }
    return out + replace(text.slice(start));
  };
}

function readingPlan(text, render, skipCode) {
  const chapters = [];
  const segments = [];
  let title = '正文', fence = '', offset = 0;
  for (const line of text.split('\n')) {
    const start = offset;
    offset += line.length + 1;
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (skipCode) {
      const marker = trimmed.match(/^(?:\x60{3,}|~{3,})/)?.[0];
      if (fence) {
        if (marker === trimmed && marker.startsWith(fence)) fence = '';
        continue;
      }
      if (marker) {
        fence = marker;
        continue;
      }
    }
    if (/^(?:#{1,6}\s+|第[零〇一二三四五六七八九十百千万两\d]+[章节卷回部]|chapter\s+\d+\b)/i.test(trimmed)) {
      title = trimmed.replace(/^#{1,6}\s+/, '').replace(/\s+#+$/, '');
    }
    const spoken = render(trimmed);
    if (!spoken) continue;
    if (title) {
      chapters.push(title);
      title = '';
    }
    // 长行二次切分，保留原始行的编辑位置。单段独立请求，允许单独重录。
    for (const chunk of smartChunkText(spoken, 900)) {
      if (chunk.trim()) segments.push({
        chapter: chapters.length - 1, text: chunk.trim(), start, end: start + line.length
      });
    }
  }
  return { chapters, segments };
}

function mp3Name(title) {
  const safe = title.replace(/[\x00-\x1f\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim();
  return (Array.from(safe).slice(0, 96).join('') || '朗读稿') + '.mp3';
}

// 同文案多次出现时允许分别重录，前面插入其他句子不会改变后续段落的键。
function identifySegments(segments, params) {
  const settingsKey = JSON.stringify(params);
  const occurrences = new Map();
  segments.forEach((segment, index) => {
    const n = occurrences.get(segment.text) || 0;
    occurrences.set(segment.text, n + 1);
    segment.index = index;
    segment.key = settingsKey + '\n' + n + '\n' + segment.text;
  });
}

// Worker 的 MP3 为 24 kHz 单声道、MPEG-2 Layer III。合并时只保留音频帧，
// 避免第一段的 Info/Xing 元数据被当成整本书的时长。
const mp3Rates = [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
function mp3FrameBytes(bytes, i) {
  const b = bytes[i + 2];
  if (bytes[i] !== 255 || (bytes[i + 1] & 254) !== 242 ||
      (b & 12) !== 4 || (bytes[i + 3] & 192) !== 192) return 0;
  const rate = mp3Rates[b >> 4];
  return rate ? rate * 3 + ((b >> 1) & 1) : 0;
}

async function mp3Frames(blob) {
  const header = async offset => new Uint8Array(await blob.slice(offset, offset + 20).arrayBuffer());
  let start = 0, end = blob.size;
  let bytes = await header(0);
  if (bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 51) {
    const size = bytes.slice(6, 10).reduce((n, byte) => n * 128 + (byte & 127), 0);
    start = 10 + size + (bytes[3] === 4 && (bytes[5] & 16) ? 10 : 0);
    bytes = await header(start);
  }
  const tag = String.fromCharCode(...bytes.slice(13, 17));
  if (tag === 'Info' || tag === 'Xing') start += mp3FrameBytes(bytes, 0);
  if (end >= 128 && await blob.slice(end - 128, end - 125).text() === 'TAG') end -= 128;
  if (start >= end) throw new Error('片段缺少有效音频，请重新生成。');
  return blob.slice(start, end, 'audio/mpeg');
}

async function joinMp3(blobs) {
  if (blobs.length === 1) return blobs[0];
  const parts = [];
  for (let i = 0; i < blobs.length; i += 16) {
    parts.push(...await Promise.all(blobs.slice(i, i + 16).map(mp3Frames)));
  }
  return new Blob(parts, { type: 'audio/mpeg' });
}
