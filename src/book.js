// 长文编辑与播放。原稿以编辑框为准，音频按实际朗读内容和发声参数复用。
const bookPlayer = $('bookPlayer');
const pageSize = 30;
let projectId = null, clips = new Map(), reading = null, bookJob = null;
// 存档中已有的 Blob 引用保持不变时，不在每次重录前复制整本书。
let stored = new Map();
// 两个工作区共用文稿，存档分别管理。切换模式后生成不会覆盖原作品。
let projectIsScript = false, otherProject = null;
function switchProject(studio) {
  if (projectIsScript === studio) return;
  const previous = { projectId, stored, position };
  projectId = otherProject?.projectId || null;
  stored = otherProject?.stored || new Map();
  position = otherProject?.position || { index: 0, seconds: 0 };
  otherProject = previous;
  projectIsScript = studio;
  plan = { chapters: [], segments: [] };
}
let plan = { chapters: [], segments: [] }, visible = [], page = 0;
let position = { index: 0, seconds: 0 };
let planError = '', failed = -1, saving = false;

function busy(value) {
  for (const id of ['quickMode', 'bookMode', 'studioMode', 'importFile', 'historyOpen', 'curlOpen', 'quickSave', 'editor', 'chapter']) {
    $(id).disabled = value;
  }
  $('bookStop').hidden = !bookJob;
  $('bookRun').hidden = !!bookJob;
  $('standard').disabled = $('stream').disabled = value;
  if (inBook) renderBook();
}

function setMode(long, studio = false) {
  if (active || bookJob || saving) return;
  stopReading();
  player.pause();
  if (long) switchProject(studio);
  inBook = long;
  setStudio(studio);
  $('quickMode').setAttribute('aria-pressed', String(!long));
  $('bookMode').setAttribute('aria-pressed', String(long && !studio));
  $('bookInfo').hidden = $('bookPanel').hidden = !long;
  $('quickActions').hidden = $('quickDownloads').hidden = long;
  $('status').hidden = true;
  player.hidden = long || !player.getAttribute('src');
  updateForm();
}

function note(message, error = false) {
  $('bookNote').textContent = message;
  $('bookNote').toggleAttribute('data-error', error);
}

function bookPreview() {
  if (planError) throw new Error(planError);
  return plan.segments.map(s => s.text).join('\n');
}

function updateBook() {
  const chapter = $('chapter').value;
  const old = plan.segments[position.index];
  planError = '';
  try {
    if (inStudio) {
      const previous = script.nextId;
      plan = scriptPlan(script, input.value, makeDraft(), styleList);
      if (previous === 1 && clips.size) reuseNarration();
      renderCast();
    } else {
      plan = readingPlan(input.value, makeDraft(), $('skipCode').checked);
      identifySegments(plan.segments, speechParams());
    }
  } catch (err) {
    planError = err.message;
    plan = { chapters: [], segments: [] };
  }
  if (reading?.single && reading.key !== plan.segments[reading.index]?.key) stopReading();
  if (old?.key !== plan.segments[position.index]?.key) {
    stopReading();
    const moved = old && plan.segments.find(s => s.key === old.key);
    position = moved ? { index: moved.index, seconds: position.seconds } : { index: 0, seconds: 0 };
  }
  const select = $('chapter');
  select.replaceChildren(new Option('全文 · ' + plan.chapters.length + ' 章', 'all'));
  plan.chapters.forEach((title, i) => select.add(new Option((i + 1) + ' · ' + title, String(i))));
  if (!inStudio && chapter && Number(chapter) < plan.chapters.length) select.value = chapter;
  failed = -1;
  selectScope(document.activeElement === input);
}

function selectScope(keepPage = false) {
  const chapter = $('chapter').value;
  visible = plan.segments.filter(s => chapter === 'all' || s.chapter === Number(chapter));
  page = keepPage ? Math.min(page, Math.max(0, Math.ceil(visible.length / pageSize) - 1)) :
    Math.max(0, Math.floor(visible.findIndex(s => s.index === position.index) / pageSize));
  renderBook();
}

function action(label, fn, disabled = false) {
  const btn = document.createElement('button');
  btn.className = 'book-action';
  btn.textContent = label;
  btn.onclick = fn;
  btn.disabled = disabled;
  return btn;
}

// 选区 API 不保证滚动。按文本框的实际排版测量行首，中文软换行和空行也计入高度。
function editSegment({ start, end }) {
  input.focus({ preventScroll: true });
  input.setSelectionRange(start, end);
  input.scrollIntoView({ block: 'center' });
  requestAnimationFrame(() => {
    if (input.selectionStart !== start || input.selectionEnd !== end) return;
    const style = getComputedStyle(input);
    const mirror = document.createElement('div');
    mirror.style.cssText = 'position:fixed;top:0;left:0;visibility:hidden;box-sizing:border-box';
    mirror.style.width = input.clientWidth + 'px';
    for (const prop of ['font', 'lineHeight', 'padding', 'letterSpacing', 'wordSpacing',
      'whiteSpace', 'overflowWrap', 'wordBreak', 'tabSize', 'textIndent']) {
      mirror.style[prop] = style[prop];
    }
    const marker = document.createElement('span');
    marker.textContent = 'M';
    mirror.append(input.value.slice(0, start), marker);
    document.body.append(mirror);
    input.scrollTop = marker.offsetTop - (input.clientHeight - marker.offsetHeight) / 2;
    mirror.remove();
  });
}

function renderBook() {
  const chapter = $('chapter').value !== 'all';
  const ready = visible.filter(s => clips.has(s.key)).length;
  const total = visible.length;
  const locked = !!(active || bookJob || saving);
  const full = ready === total;
  $('saveHint').textContent = projectId ?
    '已启用本机续做。生成时自动保存，修改后可点“更新存档”。' :
    inStudio ? '保存后可从本机历史恢复台本、角色设置和录音。' :
    '按行分段，识别章节标题。保存后可从本机历史恢复文稿和已生成的音频。';
  $('saveBook').disabled = !plan.segments.length;
  $('saveBook').textContent = projectId ? '更新存档' : '保存至本机';
  $('bookProgress').max = total || 1;
  $('bookProgress').value = ready;
  $('bookRun').disabled = locked || !total || full;
  $('bookRun').textContent = full && total ? '已全部生成' : ready ? '继续生成' : chapter ? '生成本章' : '生成全文';
  $('bookExport').disabled = locked || !total || !full;
  $('bookExport').textContent = chapter ? '下载本章' : '下载全文';
  if (inStudio) {
    if (!ready) $('bookRun').textContent = '生成台本';
    $('bookExport').textContent = '下载整期 MP3';
    $('exportTxt').disabled = locked || !input.value.trim();
    $('exportCsv').disabled = $('exportZip').disabled = locked || !total;
    $('exportSrt').disabled = $('exportVtt').disabled = locked || !total || !full;
  }
  $('bookPlay').disabled = locked || !ready;
  const canResume = visible.some(s => s.index === position.index && clips.has(s.key));
  $('bookPlay').textContent = canResume && (position.seconds || position.index > visible[0].index) ? '继续朗读' : '连续播放';
  note(planError || (total ? '已完成 ' + ready + ' / ' + total +
    (inStudio ? ' 句 · 点击已生成的文字可单独试听' : ' 段 · 点击已生成的文字可从该段朗读') :
    inStudio ? '输入台词或导入 lines.csv，可同时选择编号 MP3。' : '导入 TXT、Markdown 或输入文字后将显示分段。'), !!planError);

  const start = page * pageSize;
  const rows = visible.slice(start, start + pageSize).map(s => {
    const row = document.createElement('div');
    row.className = 'passage';
    const blob = clips.get(s.key);
    const line = action('', () => playFrom(s.index, 0, inStudio), locked || !blob);
    line.className = 'line-text';
    const state = document.createElement('small');
    state.textContent = '第 ' + (s.index + 1) + (inStudio ? ' 句 · ' : ' 段 · ') +
      (failed === s.index ? '生成失败' : blob ? '可播放' : '待生成');
    state.toggleAttribute('data-error', failed === s.index);
    if (inStudio) {
      state.textContent = s.speaker + ' · ' + partSummary({ ...s.params, gap: s.gap }) +
        (Object.keys(s.changes).length ? ' · 单独设置' : '') + ' · ' + state.textContent;
    }
    line.append(state, inStudio ? s.content : s.text);
    if (reading?.index === s.index) row.setAttribute('aria-current', 'true');
    row.append(line, action('编辑', () => {
      // 台本只选中正文，改写时保留说话人前缀。
      const start = inStudio ? s.start + input.value.slice(s.start, s.end).lastIndexOf(s.content) : s.start;
      editSegment({ start, end: inStudio ? start + s.content.length : s.end });
    }, locked));
    if (inStudio) row.append(action('配音', () => editPart(s.speaker, s), locked));
    row.append(action(blob ? '重录' : '生成', () => runBook(s), locked),
      action('下载', () => downloadParts([s], '第' + (s.index + 1) + '段'), !blob || locked));
    return row;
  });
  $('segments').replaceChildren(...rows);
  $('pager').hidden = total <= pageSize;
  $('prevPage').disabled = !page;
  $('nextPage').disabled = start + pageSize >= total;
  $('pageNumber').textContent = (page + 1) + ' / ' + Math.ceil(total / pageSize);
}

function turnPage(delta) {
  page += delta;
  renderBook();
  $('segments').scrollTop = 0;
}

function stopReading() {
  if (!reading) return;
  if (!bookPlayer.ended) bookmark(bookPlayer.currentTime);
  clearTimeout(reading.timer);
  bookPlayer.pause();
  URL.revokeObjectURL(reading.url);
  reading = null;
  bookPlayer.removeAttribute('src');
  bookPlayer.load();
  bookPlayer.hidden = true;
}

function bookmark(seconds) {
  if (!reading || reading.single) return;
  position = { index: reading.index, seconds };
  if (projectId) library.bookmark(projectId, position).catch(() => note('播放位置未能保存', true));
}

function playFrom(index, seconds = 0, single = false) {
  const segment = plan.segments[index];
  const blob = clips.get(segment?.key);
  if (!blob) return note('请先生成第 ' + (index + 1) + ' 段', true);
  stopReading();
  player.pause();
  const url = URL.createObjectURL(blob);
  reading = { index, url, single, key: segment.key };
  bookPlayer.hidden = false;
  bookPlayer.src = url;
  if (seconds) bookPlayer.currentTime = seconds;
  bookmark(seconds);
  page = Math.floor(visible.findIndex(s => s.index === index) / pageSize);
  renderBook();
  const row = $('segments').querySelector('[aria-current]');
  if (row) {
    const list = $('segments');
    const y = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (y < 0 || y + row.offsetHeight > list.clientHeight) list.scrollTop += y;
  }
  bookPlayer.play().catch(() => {
    if (reading?.url === url) note('请在播放器中点击播放，或重录本段。', true);
  });
}
bookPlayer.ontimeupdate = () => {
  if (reading && Math.abs(bookPlayer.currentTime - position.seconds) >= 5) bookmark(bookPlayer.currentTime);
};
bookPlayer.onpause = () => {
  if (reading && !bookPlayer.ended) bookmark(bookPlayer.currentTime);
};
bookPlayer.onplay = () => { if (reading) clearTimeout(reading.timer); };
bookPlayer.onended = () => {
  if (!reading) return;
  if (reading.single) {
    stopReading();
    renderBook();
    return;
  }
  const next = reading.index + 1;
  if (next <= visible.at(-1)?.index && clips.has(plan.segments[next].key)) {
    const gap = plan.segments[reading.index].gap;
    if (!gap) return playFrom(next);
    reading.timer = setTimeout(() => playFrom(next), gapFrames(gap) * frameMs);
    return;
  }
  const incomplete = next <= visible.at(-1)?.index;
  stopReading();
  position = { index: incomplete ? next : visible[0].index, seconds: 0 };
  if (projectId) library.bookmark(projectId, position).catch(() => note('播放位置未能保存', true));
  renderBook();
  note(incomplete ? '下一段尚未生成，请继续合成。' : '已播放完毕');
};
$('bookPlay').onclick = () => {
  const resume = visible.find(s => s.index === position.index && clips.has(s.key));
  const start = resume || visible.find(s => clips.has(s.key));
  if (start) playFrom(start.index, resume ? position.seconds : 0);
};

function titleFor(source) {
  return source.trim().split('\n', 1)[0].replace(/^#+\s*/, '').slice(0, 32) || '未命名作品';
}

function downloadFile(blob, name) {
  const link = document.createElement('a');
  link.download = name;
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

async function downloadParts(parts, suffix) {
  const title = $('bookTitle').value.trim() || titleFor(input.value);
  const name = inStudio ? (parts[0].index + 1) + '.mp3' : mp3Name(title + (suffix ? ' - ' + suffix : ''));
  try { downloadFile(await joinMp3(parts.map(s => clips.get(s.key))), name); }
  catch (err) { note('导出失败，' + err.message, true); }
}

$('bookExport').onclick = () => {
  if (inStudio) return exportScript('mp3');
  const chapter = $('chapter').value;
  const suffix = chapter === 'all' ? '' : (Number(chapter) + 1) + ' ' + plan.chapters[chapter];
  downloadParts(visible, suffix);
};

async function persistBook() {
  if (!plan.segments.length) throw new Error(planError || '请先输入可朗读的文本');
  const project = {
    id: projectId || crypto.randomUUID(), kind: 'book', updated: Date.now(),
    title: $('bookTitle').value.trim() || titleFor(input.value), source: input.value,
    script: inStudio ? { ...script, cast: new Map(script.rows.map(row => [row.speaker, script.cast.get(row.speaker)])) } : null,
    form: formValues(true), skipCode: $('skipCode').checked
  };
  const current = new Map();
  for (const { key } of plan.segments) if (clips.has(key)) current.set(key, clips.get(key));
  const changed = new Map([...current].filter(([key, blob]) => stored.get(key) !== blob));
  const obsolete = [...stored.keys()].filter(key => !current.has(key));
  await library.save(project, changed, position, obsolete);
  stored = current;
  projectId = project.id;
}

function segmentParams(segment) {
  return { ...(inStudio ? rawSpeech() : speechParams()), chunk_size: 1000, ...segment.params };
}

async function runBook(one) {
  if (active || bookJob || saving) return;
  const job = new AbortController();
  const usedVoices = [];
  let current;
  let message, error = false;
  try {
    const api = apiConfig();
    player.pause();
    stopReading();
    bookJob = job;
    failed = -1;
    busy(true);
    if (projectId) await persistBook();
    for (const s of one ? [one] : visible) {
      job.signal.throwIfAborted();
      if (!one && clips.has(s.key)) continue;
      current = s;
      note('正在生成第 ' + (s.index + 1) + ' 段…');
      const signal = AbortSignal.any([job.signal, AbortSignal.timeout(105000)]);
      const params = segmentParams(s);
      const response = await requestSpeech(api, params, s.text, false, signal);
      const blob = await response.blob();
      if (!blob.size) throw new Error('收到空音频');
      if (inStudio) await inspectClip(blob);
      job.signal.throwIfAborted();
      clips.set(s.key, blob);
      usedVoices.push(params.voice);
      if (projectId) {
        try {
          await library.append(projectId, s.key, blob);
          stored.set(s.key, blob);
        }
        catch (err) {
          current = null;
          throw new Error('本段已生成但未保存，请手动更新存档。' + storageMessage(err));
        }
      }
      renderBook();
    }
    message = one ? '第 ' + (one.index + 1) + ' 段已生成' : '当前范围已生成完毕，可连续播放或下载。';
  } catch (err) {
    if (job.signal.aborted) message = '已停止，完成的段落已保留。';
    else {
      error = true;
      failed = current?.index ?? -1;
      message = (current ? '第 ' + (current.index + 1) + ' 段 · ' : '') + err.message;
    }
  } finally {
    bookJob = null;
    rememberVoices(usedVoices);
    busy(false);
    note(message, error);
  }
}
$('bookRun').onclick = () => runBook();
$('bookStop').onclick = () => bookJob?.abort();
$('chapter').onchange = () => { stopReading(); selectScope(); };
$('prevPage').onclick = () => turnPage(-1);
$('nextPage').onclick = () => turnPage(1);
$('bookMode').onclick = () => setMode(true);
$('quickMode').onclick = () => setMode(false);

function replaceDraft() {
  return !input.value.trim() || confirm('将替换当前文稿，未保存的修改和分段音频将丢失。继续吗？');
}

function resetBook(source, title, cast = null) {
  stopReading();
  otherProject = null;
  projectIsScript = !!cast;
  projectId = null;
  stored.clear();
  position = { index: 0, seconds: 0 };
  clips.clear();
  input.value = source;
  $('bookTitle').value = title;
  $('chapter').value = 'all';
  $('skipCode').checked = true;
  script = cast || newScript();
  setMode(true, !!cast);
  save();
}

$('newBook').onclick = () => {
  if (replaceDraft()) resetBook('', '', inStudio ? newScript() : null);
};
$('importFile').onclick = () => $('fileInput').click();
$('fileInput').onchange = async () => {
  const files = [...$('fileInput').files];
  $('fileInput').value = '';
  if (!files.length || active || bookJob || saving) return;
  try {
    const sources = files.filter(f => /\.(txt|md|markdown|csv|tsv)$/i.test(f.name));
    if (sources.length !== 1) throw new Error('请选择一份 TXT、Markdown 或 lines.csv 文件');
    const file = sources[0];
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    if (!text.trim()) throw new Error('文件内容为空');
    if (/\.(csv|tsv)$/i.test(file.name)) return await importScript(text, files);
    if (!active && !bookJob && !saving && replaceDraft()) {
      resetBook(text, file.name.replace(/\.[^.]+$/, ''), inStudio ? newScript() : null);
    }
  } catch (err) {
    status(err instanceof TypeError ? '无法读取，请使用 UTF-8 编码的文本文件' : err.message, 'error');
  }
};

function storageMessage(err) {
  return err.name === 'QuotaExceededError' ? '本机存储空间不足，请清理历史后重试。' :
    '本机存储操作失败。' + err.message;
}

async function saveRecord(quick) {
  if (active || bookJob || saving) return;
  saving = true;
  busy(true);
  let error;
  try {
    if (quick) {
      const record = {
        id: crypto.randomUUID(), kind: 'quick', updated: Date.now(),
        source: quickRecord.source, title: titleFor(quickRecord.source), form: quickRecord.form
      };
      await library.save(record, new Map([['quick', quickRecord.blob]]), {});
    } else await persistBook();
  } catch (err) { error = storageMessage(err); }
  finally {
    saving = false;
    busy(false);
    if (quick) status(error || '已保存到本机历史', error ? 'error' : 'success');
    else note(error || '文稿与已生成的音频已保存到本机。', !!error);
  }
}
$('quickSave').onclick = () => saveRecord(true);
$('saveBook').onclick = () => saveRecord(false);

function restoreForm(form) {
  $('search').value = $('language').value = '';
  $('custom').value = form.custom || '';
  renderVoices(form.voice);
  if ($('voice').value !== form.voice) {
    $('voice').value = 'custom';
    $('custom').value = form.voice;
  }
  updateVoice();
  for (const key of [...fields, 'dictionary']) {
    if (key === 'voice' || key === 'custom') continue;
    const control = $(key);
    if (control.type === 'checkbox') control.checked = form[key];
    else control.value = form[key] ?? '';
  }
  updateStyle();
}

async function openProject(id) {
  if (!replaceDraft()) return;
  const result = await library.read(id);
  const { project, audio } = result;
  if (!project) throw new Error('找不到此记录，请刷新历史列表');
  stopReading();
  showPlayer(null);
  if (lastAudio) URL.revokeObjectURL(lastAudio);
  if (previewAudio) URL.revokeObjectURL(previewAudio);
  lastAudio = previewAudio = quickRecord = null;
  $('download').hidden = $('quickSave').hidden = true;
  $('download').removeAttribute('href');
  restoreForm(project.form);
  input.value = project.source;
  $('bookTitle').value = project.title;
  $('chapter').value = 'all';
  plan = { chapters: [], segments: [] };
  projectId = null;
  stored.clear();
  clips = new Map();
  position = { index: 0, seconds: 0 };
  otherProject = null;
  projectIsScript = !!project.script;
  script = project.script || newScript();
  if (project.kind === 'book') {
    projectId = id;
    clips = audio;
    stored = new Map(audio);
    $('skipCode').checked = project.skipCode;
    setMode(true, !!project.script);
    if (plan.segments[result.position?.index]) position = result.position;
    selectScope();
  } else {
    setMode(false);
    const blob = audio.get('quick');
    if (blob) {
      lastAudio = URL.createObjectURL(blob);
      $('download').href = lastAudio;
      $('download').download = mp3Name(project.title);
      $('download').textContent = '下载 MP3';
      $('download').hidden = false;
      showPlayer(lastAudio, false);
      status('已打开本机录音，可播放或下载。', 'success');
    }
  }
  save();
  $('historyDialog').close();
}

async function historyAction(operation) {
  const message = $('historyNote');
  try {
    message.removeAttribute('data-error');
    await operation();
  } catch (err) {
    message.setAttribute('data-error', '');
    message.textContent = storageMessage(err);
  }
}

async function showHistory() {
  const records = await library.list();
  $('historyClear').disabled = !records.length;
  $('historyNote').textContent = records.length ? records.length + ' 条记录 · 仅保存在此浏览器，点击标题打开。' :
    '还没有记录。生成后点击“保存至本机”，或在长文模式中保存项目。';
  $('historyList').replaceChildren(...records.map(record => {
    const row = document.createElement('div');
    row.className = 'history-item';
    const open = action('', () => historyAction(() => openProject(record.id)));
    open.className = 'line-text';
    const label = document.createElement('small');
    label.textContent = (record.kind === 'quick' ? '快速合成' : record.script ? '配音台本' : '长文') + ' · ' + new Date(record.updated).toLocaleString();
    open.append(record.title, label);
    const remove = action('删除', () => historyAction(async () => {
      if (!confirm('删除本机记录和音频「' + record.title + '」？')) return;
      await library.remove(record.id);
      if (record.id === otherProject?.projectId) otherProject = null;
      if (record.id === projectId) {
        projectId = null;
        stored.clear();
        renderBook();
      }
      await showHistory();
    }));
    row.append(open, remove);
    return row;
  }));
}
$('historyOpen').onclick = () => {
  $('historyDialog').showModal();
  historyAction(showHistory);
};
$('historyClose').onclick = () => $('historyDialog').close();
$('historyClear').onclick = () => historyAction(async () => {
  if (!confirm('删除此浏览器内的全部历史文稿和音频？')) return;
  await library.clear();
  otherProject = null;
  projectId = null;
  stored.clear();
  renderBook();
  await showHistory();
});
