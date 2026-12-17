// 配音台本复用长文的分段队列、播放器和存档。
let script = newScript(), inStudio = false;
const regularPlaceholder = input.placeholder;
$('studioMode').onclick = () => setMode(true, true);
$('sampleScript').onclick = () => {
  if (!replaceDraft()) return;
  const example = newScript();
  const source = '小夏：你听，雨停了。\n阿远：那我们出发吧！\n小夏：等等，我的伞呢？';
  syncScript(example, source);
  example.rows[0].changes.style = 'cheerful';
  example.rows[2].changes.style = 'fearful';
  resetBook(source, '雨后', example);
};

function setStudio(enabled) {
  inStudio = enabled;
  $('studioMode').setAttribute('aria-pressed', String(enabled));
  $('globalSpeech').hidden = $('skipCode').parentElement.hidden = $('chapter').hidden = enabled;
  $('castPanel').hidden = $('scriptGuide').hidden = $('scriptExports').hidden = !enabled;
  input.placeholder = enabled ? '小夏：早上好！\n阿远：今天去哪儿？' : regularPlaceholder;
}

function partSummary(part) {
  const name = voiceInfo(part.voice)?.name || part.voice;
  return name + ' · ' + labels[part.style] + ' · ' + part.gap + ' ms';
}

function renderCast() {
  const speakers = new Set(script.rows.map(row => row.speaker));
  const buttons = [...speakers].map(name => {
    const button = action(name, () => editPart(name));
    const info = document.createElement('small');
    info.textContent = partSummary(script.cast.get(name));
    button.append(info);
    return button;
  });
  $('castList').replaceChildren(...buttons);
}

const partVoice = () => $('partVoice').value === 'custom' ? $('partCustom').value.trim() : $('partVoice').value;
function partExpression() {
  $('partDegreeLabel').hidden = $('partDegree').disabled = $('partStyle').value === 'general';
}
function partOptions() {
  $('partCustom').hidden = $('partVoice').value !== 'custom';
  $('partCustom').setCustomValidity('');
  const list = styleList(partVoice());
  $('partStyle').replaceChildren(...list.map(key => new Option(labels[key], key)));
  $('partStyle').disabled = list.length === 1;
  partExpression();
}
$('partLanguage').oninput = () => {
  const id = partVoice();
  fillVoices($('partVoice'), id, $('partLanguage').value);
  if (id !== partVoice()) partOptions();
};
$('partVoice').onchange = $('partCustom').oninput = partOptions;
$('partStyle').onchange = partExpression;
$('partCancel').onclick = () => $('partDialog').close();

function partParams() {
  return {
    voice: partVoice(), speed: $('partSpeed').valueAsNumber, pitch: $('partPitch').valueAsNumber,
    style: $('partStyle').value, style_degree: $('partDegree').disabled ? 1 : $('partDegree').valueAsNumber
  };
}

function editPart(name, line) {
  const base = script.cast.get(name);
  const part = line ? { ...line.params, gap: line.gap } : base;
  $('partHeading').textContent = line ? name + ' · 第 ' + (line.index + 1) + ' 句' : name + ' · 角色设置';
  $('partHint').textContent = line ? '只修改这句，其余设置继续跟随角色。' + line.content.slice(0, 80) :
    '应用到该角色的台词。已单独调整的参数会保留。';
  $('partLanguage').value = '';
  fillVoices($('partVoice'), part.voice, '');
  const custom = $('partVoice').value !== part.voice;
  if (custom) $('partVoice').value = 'custom';
  $('partCustom').value = custom ? part.voice : '';
  partOptions();
  $('partStyle').value = part.style;
  $('partSpeed').value = part.speed;
  $('partPitch').value = part.pitch;
  $('partDegree').value = part.style_degree;
  $('partGap').value = part.gap;
  partExpression();

  function apply(value) {
    if (line) {
      script.rows.find(row => row.id === line.id).changes = partChanges(base, value);
    } else script.cast.set(name, value);
    $('partDialog').close();
    const previousPage = page;
    const top = $('segments').scrollTop;
    updateForm();
    if (line) {
      page = previousPage;
      renderBook();
      $('segments').scrollTop = top;
    }
  }
  $('partReset').hidden = !line;
  $('partReset').onclick = () => apply(base);
  $('partForm').onsubmit = event => {
    event.preventDefault();
    if (!validVoice.test(partVoice())) {
      $('partCustom').setCustomValidity('请输入有效的音色 ID');
      return $('partCustom').reportValidity();
    }
    apply({ ...partParams(), gap: $('partGap').valueAsNumber });
  };
  $('partDialog').showModal();
}

async function importScript(source, files) {
  const data = parseLines(source, styleList);
  const audio = new Map();
  for (const file of files) {
    if (!/^\d+\.mp3$/i.test(file.name)) continue;
    const index = parseInt(file.name, 10) - 1;
    if (!data.done[index]) continue;
    if (audio.has(index)) throw new Error('发现重名音频，请检查 ' + file.name);
    try { await inspectClip(file); audio.set(index, file); }
    catch { /* 无效的文件保留为待生成 */ }
  }
  if (active || bookJob || saving || !replaceDraft()) return;
  // 外部台词按原文与编号音频配对，避免套用上一个项目的词典。
  $('raw').checked = true;
  resetBook(data.source, 'lines', data.script);
  for (const [index, blob] of audio) clips.set(plan.segments[index].key, blob);
  renderBook();
  const missing = data.done.filter(Boolean).length - audio.size;
  note('已导入 ' + data.done.length + ' 句，匹配 ' + audio.size + ' 条录音。' +
    (missing ? missing + ' 条录音缺失或格式无效，已标为待生成。' : '') + ' 已开启原文模式。');
}

async function exportScript(format) {
  try {
    const title = mp3Name($('bookTitle').value.trim() || titleFor(input.value)).slice(0, -4);
    if (format === 'txt') return downloadFile(new Blob([input.value], { type: 'text/plain' }), title + '.txt');
    if (format === 'csv') {
      const lines = writeLines(plan.segments, () => false);
      return downloadFile(new Blob([lines], { type: 'text/tab-separated-values' }), 'lines.csv');
    }
    const snapshot = new Map(clips);
    const blob = format === 'zip' ? await podcastZip(plan.segments, snapshot) :
      await renderScript(plan.segments, snapshot, format);
    downloadFile(blob, title + '.' + format);
  } catch (err) { note('导出失败，' + err.message, true); }
}
for (const ext of ['Txt', 'Csv', 'Zip', 'Srt', 'Vtt']) {
  $('export' + ext).onclick = () => exportScript(ext.toLowerCase());
}

$('importFolder').hidden = !('webkitdirectory' in $('folderInput'));
$('importFolder').onclick = () => $('folderInput').click();
$('folderInput').onchange = async () => {
  const files = [...$('folderInput').files];
  $('folderInput').value = '';
  if (!files.length || active || bookJob || saving) return;
  const csv = files.filter(file => file.name === 'lines.csv');
  if (csv.length !== 1) return note('请选择包含一份 lines.csv 和 voices 子目录的播客文件夹。', true);
  const root = csv[0].webkitRelativePath.slice(0, -'lines.csv'.length);
  try {
    const source = new TextDecoder('utf-8', { fatal: true }).decode(await csv[0].arrayBuffer());
    await importScript(source, files.filter(f => f.webkitRelativePath === root + 'voices/' + f.name));
  } catch (err) { note('导入失败，' + err.message, true); }
};

// 首次把长文切换为台本时，沿用旁白音色，并按原分段键匹配相同的录音。
function reuseNarration() {
  if (!voiceId() || $('role').value || !script.cast.has('旁白')) return;
  const params = speechParams();
  const { voice, speed, pitch, style, style_degree } = params;
  script.cast.set('旁白', { voice, speed, pitch, style, style_degree, gap: 240 });
  const render = makeDraft();
  plan = scriptPlan(script, input.value, render, styleList);
  const book = readingPlan(input.value, render, $('skipCode').checked);
  identifySegments(book.segments, params);
  const byStart = new Map(book.segments.map(s => [s.start, s]));
  for (const line of plan.segments) {
    const old = byStart.get(line.start);
    if (line.speaker === '旁白' && old?.text === line.text && clips.has(old.key)) {
      clips.set(line.key, clips.get(old.key));
    }
  }
}
