'use strict';
const $ = id => document.getElementById(id);
const input = $('inputText');
const player = $('player');
const mode = document.body.dataset.access;
let active, lastAudio, previewAudio, quickRecord;
let inBook = false;

function status(message, type = 'info') {
  $('status').hidden = false;
  $('status').className = 'status status-' + type;
  $('message').textContent = message;
}

const saved = preferences.load();
const settings = saved ?? {};
const savedIds = list => Array.isArray(list) ? list.filter(v => typeof v === 'string' && validVoice.test(v)) : [];
const favorites = new Set(savedIds(settings.favorites));
let recent = savedIds(settings.recent).slice(0, 5);
const fields = ['speed', 'pitch', 'voice', 'custom', 'style', 'role', 'degree', 'raw', ...Object.keys(CLEANING)];
function formValues(includeText) {
  const data = {};
  for (const name of fields) {
    if (name === 'custom_keywords' && !includeText) continue;
    const el = $(name);
    data[name] = el.type === 'checkbox' ? el.checked : el.value;
  }
  if (includeText) data.dictionary = $('dictionary').value;
  return data;
}
function save() {
  const data = { ...formValues($('rememberText').checked), favorites: [...favorites], recent, baseUrl: $('baseUrl').value };
  if ($('rememberKey').checked) data.apiKey = $('apiKey').value;
  if ($('rememberText').checked) data.text = input.value;
  try { preferences.write(data); }
  catch { $('accessHint').textContent = '浏览器无法保存设置，本次仍可使用。'; }
}

// 首次升级把旧草稿和密钥带入页面，持久保存需要再次主动选择。
const oldConfig = preferences.read('tts_config') ?? {};
const oldForm = preferences.read('tts_form') ?? {};
const previous = saved ? {} : oldConfig;
const previousForm = saved ? {} : oldForm;
$('legacy').hidden = !(oldConfig.apiKey || oldForm.inputText);
$('baseUrl').value = settings.baseUrl || previous.baseUrl || location.origin;
$('apiKey').value = settings.apiKey ?? previous.apiKey ?? '';
input.value = settings.text ?? previousForm.inputText ?? '';
$('rememberKey').checked = Object.hasOwn(settings, 'apiKey');
$('rememberText').checked = Object.hasOwn(settings, 'text');
$('settings').open = (!$('apiKey').value && mode !== 'anonymous') || !!previous.apiKey || !!previousForm.inputText;
function accessHint() {
  const local = $('baseUrl').value.replace(/\/(v1\/?)?$/, '') === location.origin;
  $('accessHint').textContent = !local ? '自定义服务地址，请确认可信后再输入密钥。' :
    mode === 'anonymous' ? '本服务已允许匿名使用，可留空密钥。' :
    mode === 'protected' ? '已连接当前域名，请填写部署时设置的 API Key。' :
    '尚未配置服务，请在 Worker 中添加 API_KEY 机密并重新部署。';
}
accessHint();
$('baseUrl').oninput = () => {
  $('apiKey').value = '';
  $('rememberKey').checked = false;
  accessHint();
};
$('forget').onclick = async () => {
  if (!confirm('将清除本机的密钥、草稿、收藏和本机历史（含音频），并重新加载页面。确定继续吗？')) return;
  try {
    preferences.clear();
    if (window.indexedDB) await library.clear();
    location.reload();
  } catch { status('无法访问浏览器存储', 'error'); }
};

const labels = {
  'chat-casual': '随性聊天', livecommercial: '直播带货', 'advertisement-upbeat': '活力广告',
  hopeful: '充满希望', shouting: '喊叫', terrified: '惊恐', unfriendly: '冷淡', empathetic: '共情',
  'newscast-formal': '正式播报', general: '自然', affectionate: '深情', angry: '生气', assistant: '助手', calm: '平静', chat: '聊天',
  cheerful: '愉快', customerservice: '客服', depressed: '低落', disgruntled: '不满', embarrassed: '尴尬',
  envious: '羡慕', excited: '兴奋', fearful: '害怕', friendly: '友好', gentle: '温柔', lyrical: '抒情',
  newscast: '新闻播报', 'poetry-reading': '诗歌朗诵', sad: '悲伤', serious: '严肃', sorry: '歉意',
  whispering: '耳语', 'narration-relaxed': '轻松旁白', 'narration-professional': '专业旁白',
  'newscast-casual': '轻松播报', 'sports-commentary': '体育解说', 'sports-commentary-excited': '激情解说',
  'documentary-narration': '纪录片旁白', '': '默认角色', Boy: '男孩', Girl: '女孩', Narrator: '旁白',
  YoungAdultMale: '青年男声', YoungAdultFemale: '青年女声', OlderAdultFemale: '成熟女声',
  OlderAdultMale: '成熟男声', SeniorFemale: '老年女声', SeniorMale: '老年男声'
};

function voiceId() {
  return $('voice').value === 'custom' ? $('custom').value.trim() : $('voice').value;
}

function styleList(id) {
  return ['general', ...(voiceInfo(id)?.styles || [])];
}

function updateVoice(reset = true) {
  const id = voiceId();
  $('custom').hidden = $('voice').value !== 'custom';
  $('favorite').disabled = !id;
  $('favorite').textContent = favorites.has(id) ? '★ 已收藏' : '☆ 收藏';
  $('favorite').setAttribute('aria-pressed', String(favorites.has(id)));
  if (!reset) return;
  const list = styleList(id);
  const roles = voiceInfo(id)?.roles || [];
  $('expression').hidden = list.length === 1;
  $('roleGroup').hidden = !roles.length;
  $('style').replaceChildren(...list.map(v => new Option(labels[v], v)));
  $('role').replaceChildren(...['', ...roles].map(v => new Option(labels[v], v)));
  updateStyle();
}

const voiceById = new Map(catalog.map(v => [v.id, v]));
const voiceInfo = id => voiceById.get(Object.hasOwn(OPENAI_VOICE_MAP, id) ? OPENAI_VOICE_MAP[id] : id);
const languages = {
  'zh-CN': '普通话', dialect: '地方方言', 'zh-TW': '台湾普通话', 'zh-HK': '粤语（香港）', 'en-US': '英文'
};
for (const select of [$('language'), $('partLanguage')]) {
  select.add(new Option('全部语言', ''));
  for (const [id, name] of Object.entries(languages)) select.add(new Option(name, id));
}

// 两种编辑器使用同一套语言、搜索与收藏规则。自定义 ID 始终可以手工输入。
function fillVoices(select, selected, language, query = '') {
  const groups = new Map();
  const ids = new Set([...favorites, ...recent, ...voiceById.keys()]);
  for (const id of ids) {
    const v = voiceInfo(id);
    const locale = v?.locale || id.slice(0, id.lastIndexOf('-'));
    const lang = locale.startsWith('zh-CN-') ? 'dialect' : locale;
    if (language && language !== lang) continue;
    const gender = v?.gender === 'Male' ? '男声' : '女声';
    const group = v ? languages[lang] + (['zh-CN', 'en-US'].includes(lang) ? ' · ' + gender : '') : '自定义';
    if (![v?.label, id, group, ...(v?.aliases || [])].join(' ').toLowerCase().includes(query)) continue;
    const name = favorites.has(id) ? '我的收藏' : recent.includes(id) ? '最近使用' : group;
    if (!groups.has(name)) {
      const opt = document.createElement('optgroup');
      opt.label = name;
      groups.set(name, opt);
    }
    const label = v?.id === id ? v.label : id;
    groups.get(name).append(new Option(label, id));
  }
  select.replaceChildren(...groups.values(), new Option('自定义音色 ID…', 'custom'));
  if ([...select.options].some(o => o.value === selected)) select.value = selected;
  return groups.size > 0;
}

function renderVoices(selected) {
  const found = fillVoices($('voice'), selected, $('language').value, $('search').value.toLowerCase().trim());
  $('voiceHint').textContent = found ? '选中文字可试听选段。检测仅发送固定短句，会消耗一次合成请求。' : '没有匹配项，可输入完整的音色 ID。';
  updateVoice($('voice').value !== selected);
}

// 每次任务只更新一次下拉框与偏好设置，避免长台本每切换角色就重写整份草稿。
function rememberVoices(ids) {
  if (!ids.length) return;
  const next = [...new Set([...ids.slice().reverse(), ...recent])].slice(0, 5);
  if (next.length === recent.length && next.every((id, i) => id === recent[i])) return;
  recent = next;
  renderVoices($('voice').value);
  save();
}

$('language').oninput = () => {
  $('search').value = '';
  renderVoices(voiceId());
};
$('search').oninput = () => renderVoices(voiceId());
$('voice').onchange = () => updateVoice();
$('custom').oninput = () => updateVoice();
$('favorite').onclick = () => {
  const id = voiceId();
  if (!validVoice.test(id)) return status('请输入有效音色 ID', 'error');
  if (favorites.has(id)) favorites.delete(id);
  else favorites.add(id);
  renderVoices($('voice').value);
  save();
};
function updateStyle() {
  $('degree').disabled = $('style').value === 'general';
  $('role').disabled = $('degree').disabled;
  $('degreeGroup').hidden = $('degree').disabled;
  if ($('degree').disabled) $('role').value = '';
}
$('style').onchange = updateStyle;
renderVoices(settings.voice || previousForm.voice || catalog[0].id);
$('custom').value = settings.custom || '';
updateVoice();
for (const name of fields) {
  const el = $(name);
  const value = settings[name] ?? previousForm[name];
  if (value === undefined || name === 'voice') continue;
  if (el.type === 'checkbox') el.checked = value;
  else if (el.tagName !== 'SELECT' || [...el.options].some(o => o.value === value)) el.value = value;
}
updateStyle();
$('dictionary').value = settings.dictionary || '';
function makeDraft() {
  if ($('raw').checked) return text => text.trim();
  const pronounce = pronunciationRules($('dictionary').value);
  const options = {};
  for (const key of Object.keys(CLEANING)) {
    options[key] = key === 'custom_keywords' ? $(key).value : $(key).checked;
  }
  return text => pronounce(cleanText(text, options));
}

function updateForm() {
  for (const el of document.querySelectorAll('output')) el.value = Number($(el.htmlFor[0]).value).toFixed(2);
  $('cleaning').disabled = $('raw').checked;
  $('count').textContent = input.value.length.toLocaleString() + ' 字符';
  $('dictionary').disabled = $('raw').checked;
  if (inBook) updateBook();
  if (!$('previewText').hidden) {
    try {
      $('previewText').textContent = (inBook ? bookPreview() : makeDraft()(input.value)) || '暂无可朗读的内容';
    } catch (err) { $('previewText').textContent = err.message; }
  }
}
updateForm();
$('editor').addEventListener('input', () => { updateForm(); save(); });
// 文本框失焦产生的 change 会在 click 前销毁刚按下的分段按钮。
$('editor').addEventListener('change', event => {
  if (event.target.tagName === 'SELECT') { updateForm(); save(); }
});
$('preview').onclick = () => {
  $('previewText').hidden = !$('previewText').hidden;
  $('preview').setAttribute('aria-expanded', String(!$('previewText').hidden));
  $('preview').textContent = $('previewText').hidden ? '预览朗读稿' : '收起预览';
  updateForm();
};
$('clear').onclick = () => { input.value = ''; updateForm(); save(); input.focus(); };
$('pause').onclick = () => {
  const seconds = $('seconds').valueAsNumber;
  if (!Number.isFinite(seconds) || !$('seconds').reportValidity()) return;
  input.setRangeText('<break time="' + seconds + 's"/>', input.selectionStart, input.selectionEnd, 'end');
  input.focus();
  updateForm();
  save();
};

function speechUrl() {
  const url = new URL($('baseUrl').value.trim() || location.origin);
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !local) ||
      url.username || url.password || url.search || url.hash) throw new Error('请使用 HTTPS 服务地址');
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1/audio/speech';
  return url;
}

function apiConfig() {
  const url = speechUrl();
  const headers = { 'Content-Type': 'application/json' };
  const key = $('apiKey').value.trim();
  if (key) headers.Authorization = 'Bearer ' + key;
  else if (url.origin === location.origin && mode !== 'anonymous') {
    $('settings').open = true;
    $('apiKey').focus();
    throw new Error(mode === 'protected' ? '请先填写 API Key' : '请先为 Worker 配置 API_KEY');
  }
  return { url, headers };
}

// 所有等待都有统一的取消和失败出口，避免事件回调抛错后界面停在加载中。
function waitFor(target, event, signal) {
  return new Promise((resolve, reject) => {
    const done = () => settle(resolve);
    const fail = () => settle(() => reject(new Error('播放器不可用')));
    const timer = setTimeout(fail, 6000);
    function settle(fn) {
      clearTimeout(timer);
      target.removeEventListener(event, done);
      target.removeEventListener('error', fail);
      signal.removeEventListener('abort', fail);
      fn();
    }
    target.addEventListener(event, done);
    target.addEventListener('error', fail);
    signal.addEventListener('abort', fail, { once: true });
    if (signal.aborted) fail();
  });
}

async function openPlayer(signal) {
  if (!window.MediaSource?.isTypeSupported?.('audio/mpeg')) return null;
  const source = new MediaSource();
  const url = URL.createObjectURL(source);
  const opened = waitFor(source, 'sourceopen', signal);
  player.src = url;
  player.hidden = false;
  player.play().catch(() => {});
  try {
    await opened;
    const buffer = source.addSourceBuffer('audio/mpeg');
    return {
      async append(bytes) {
        buffer.appendBuffer(bytes);
        await waitFor(buffer, 'updateend', signal);
      },
      end() { source.endOfStream(); }
    };
  } finally { URL.revokeObjectURL(url); }
}

function showPlayer(url, play = true) {
  player.pause();
  player.removeAttribute('src');
  player.hidden = !url;
  if (url) player.src = url;
  player.load();
  if (url && play) player.play().catch(() => {});
}

function batches(text) {
  const chunks = smartChunkText(text);
  const result = [];
  for (let i = 0; i < chunks.length; i += MAX_CHUNKS) {
    const batch = chunks.slice(i, i + MAX_CHUNKS).join('');
    if (batch.trim()) result.push(batch);
  }
  return result;
}

function rawSpeech() {
  // 本地已清理，旧版服务只认识 cleaning_options。
  return { raw: true, cleaning_options: Object.fromEntries(
    Object.keys(CLEANING).map(k => [k, k === 'custom_keywords' ? '' : false])) };
}

function speechParams() {
  const voice = voiceId();
  if (!voice) throw new Error('请输入音色 ID');
  return {
    voice, speed: Number($('speed').value), pitch: Number($('pitch').value),
    style: $('style').value, role: $('role').value, style_degree: Number($('degree').value),
    ...rawSpeech()
  };
}

async function requestSpeech({ url, headers }, params, text, stream, signal) {
  const res = await fetch(url, {
    method: 'POST', headers, signal, redirect: 'error',
    body: JSON.stringify({ ...params, input: text, stream })
  });
  if (!res.ok) {
    if (res.status === 401) $('settings').open = true;
    const data = await res.json().catch(() => null);
    throw new Error('HTTP ' + res.status + ' · ' + (data?.error?.message || '请求失败'));
  }
  return res;
}

async function generate(stream, preview = false) {
  if (active) return;
  const job = new AbortController();
  const { signal } = job;
  let timer, timedOut = false;
  const resetTimeout = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { timedOut = true; job.abort(); }, 105000);
  };
  try {
    const { url, headers } = apiConfig();
    const voice = voiceId();
    const selection = input.value.slice(input.selectionStart, input.selectionEnd);
    const sample = voice.startsWith('en-') ? 'Hello, this is a short preview of my voice.' : '你好，欢迎试听我的声音。今天的阳光很好，我们一起去散步吧。';
    const text = makeDraft()(preview ? selection || sample : input.value);
    if (!text) throw new Error('没有可朗读的内容，请检查输入和清理选项');
    const parts = batches(text);
    const params = speechParams();
    const snapshot = { source: input.value, form: formValues(true) };
    if (inBook) stopReading();
    active = job;
    busy(true);
    $('stop').hidden = false;
    $('progress').hidden = parts.length === 1;
    $('progress').max = parts.length;
    $('progress').value = 0;
    if (previewAudio) URL.revokeObjectURL(previewAudio);
    previewAudio = null;
    showPlayer(null);
    status('正在连接语音服务…');
    let live;
    if (stream) {
      try { live = await openPlayer(signal); }
      catch { showPlayer(null); }
    }
    const audio = [];
    for (const [i, part] of parts.entries()) {
      signal.throwIfAborted();
      const prefix = preview ? '正在试听' : live ? '正在流式生成' : stream ? '已切换为普通生成' : '正在生成';
      status(prefix + (parts.length > 1 ? ' · 第 ' + (i + 1) + ' / ' + parts.length + ' 批' : '') + '…');
      resetTimeout();
      const res = await requestSpeech({ url, headers }, params, part, !!live, signal);
      const reader = res.body.getReader();
      const before = audio.length;
      while (true) {
        resetTimeout();
        const { done, value } = await reader.read();
        if (done) break;
        if (!value.byteLength) continue;
        audio.push(value);
        if (live) {
          try { await live.append(value); }
          catch {
            signal.throwIfAborted();
            live = null;
            showPlayer(null);
            status('播放器无法继续流式播放，正在接收完整音频…');
          }
        }
      }
      if (audio.length === before) throw new Error('服务返回空音频，请检查音色或稍后重试');
      $('progress').value = i + 1;
    }
    signal.throwIfAborted();
    if (live) {
      try { live.end(); } catch { live = null; }
    }
    const blob = new Blob(audio, { type: 'audio/mpeg' });
    const blobUrl = URL.createObjectURL(blob);
    if (preview) previewAudio = blobUrl;
    else {
      quickRecord = { ...snapshot, blob };
      $('quickSave').hidden = false;
      if (lastAudio) URL.revokeObjectURL(lastAudio);
      lastAudio = blobUrl;
      $('download').href = blobUrl;
      $('download').download = 'tts-' + Date.now() + '.mp3';
      $('download').hidden = false;
    }
    rememberVoices([voice]);
    if (!live) showPlayer(blobUrl);
    $('download').textContent = preview ? '下载上次生成的 MP3' : '下载 MP3';
    status(preview ? '试听已就绪' : '合成完成，可播放或下载', 'success');
  } catch (err) {
    if (active) {
      showPlayer(lastAudio, false);
      if (lastAudio) $('download').textContent = '下载上次生成的 MP3';
    }
    const msg = timedOut ? '接收超时，请重试' : signal.aborted ? '已停止生成' : err.message;
    status(msg, signal.aborted && !timedOut ? 'info' : 'error');
  } finally {
    clearTimeout(timer);
    job.abort();
    active = null;
    busy(false);
    $('stop').hidden = $('progress').hidden = true;
  }
}

$('standard').onclick = () => generate(false);
$('stream').onclick = () => generate(true);
$('listen').onclick = () => generate(false, true);
$('stop').onclick = () => active?.abort();
document.addEventListener('selectionchange', () => {
  $('listen').textContent = input.selectionStart !== input.selectionEnd ? '试听选段' : '试听音色';
});
