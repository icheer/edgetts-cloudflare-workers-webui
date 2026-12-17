// 命令不访问密钥输入框。用带引号的 here-document 传递 JSON，正文里的换行、
// 引号与 shell 表达式均为字面值，不能改变命令的结构。
function curlCommand(url, params, text, auth) {
  const lines = [
    "curl --fail-with-body --globoff '" + url.href.replaceAll("'", "'\\''") + "'",
    "  -H 'Content-Type: application/json'"
  ];
  if (auth) lines.push('  -H "Authorization: Bearer $TTS_API_KEY"');
  lines.push("  --output speech.mp3 --data-binary @- <<'TTS_BODY'");
  const body = { ...params, input: text, stream: false };
  return lines.join(' \\\n') + '\n' + JSON.stringify(body, null, 2) + '\nTTS_BODY';
}

function setupCurl() {
  const dialog = $('curlDialog'), picker = $('curlPart'), output = $('curlText'), message = $('curlNote');
  async function copy() {
    const value = output.value;
    try {
      await navigator.clipboard.writeText(value);
      if (value === output.value) message.textContent = '已复制，执行后音频将保存为 speech.mp3。';
    } catch {
      if (!dialog.open || value !== output.value) return;
      output.focus();
      output.select();
      message.textContent = '剪贴板不可用，请手动复制已选内容。';
    }
  }
  $('curlOpen').onclick = () => {
    try {
      const url = speechUrl();
      const auth = (url.origin === location.origin && mode !== 'anonymous') || !!$('apiKey').value.trim();
      const parts = inBook ? visible : batches(makeDraft()(input.value)).map(text => ({ text }));
      if (!parts.length) throw new Error((inBook && planError) || '请先输入可朗读的文字。');
      picker.hidden = parts.length === 1;
      picker.replaceChildren(...parts.map((s, i) => new Option(
        '第 ' + ((s.index ?? i) + 1) + (inBook ? ' 段' : ' 批') + ' · ' +
        (s.speaker ? s.speaker + '：' : '') + s.text.slice(0, 32), i
      )));
      if (inBook) picker.selectedIndex = Math.max(0, parts.findIndex(s => s.index === position.index));
      picker.onchange = () => {
        const part = parts[picker.selectedIndex];
        output.value = curlCommand(url, inBook ? segmentParams(part) : speechParams(), part.text, auth);
        message.textContent = parts.length > 1 ? '每条命令仅合成所选的一段。' : '';
      };
      picker.onchange();
      dialog.showModal();
      if (picker.hidden) copy();
    } catch (err) {
      status(err.message, 'error');
      $('status').scrollIntoView({ block: 'nearest' });
    }
  };
  $('curlCopy').onclick = copy;
  $('curlClose').onclick = () => dialog.close();
  dialog.onclose = () => {
    picker.onchange = null;
    picker.replaceChildren();
    output.value = '';
  };
}

// 检测结果仅针对本次请求。固定短句绕过选择区、词典和清理逻辑，不改变播放器或作品。
function setupVoiceCheck(part) {
  const button = $(part ? 'partCheck' : 'voiceCheck');
  const note = $(button.id + 'Note');
  const hint = note.textContent;
  let job;
  function reset() {
    job?.abort();
    job = null;
    button.textContent = '检测音色';
    note.textContent = hint;
    delete note.dataset.state;
  }
  if (part) {
    $('partDialog').addEventListener('close', reset);
    $('partForm').addEventListener('input', reset);
  } else {
    for (const id of ['globalSpeech', 'apiKey', 'baseUrl']) $(id).addEventListener('input', reset);
    for (const id of ['quickMode', 'bookMode', 'studioMode', 'historyOpen']) $(id).addEventListener('click', reset);
  }
  button.onclick = async () => {
    if (job) return reset();
    if (part && !$('partForm').reportValidity()) return;
    const controller = new AbortController();
    job = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    try {
      const params = part ? { ...partParams(), ...rawSpeech() } : speechParams();
      if (!validVoice.test(params.voice)) throw new Error('请输入有效音色 ID');
      const api = apiConfig();
      const id = voiceInfo(params.voice)?.id || params.voice;
      const text = id.startsWith('en-') ? 'Voice check.' : '音色检测。';
      button.textContent = '取消检测';
      note.dataset.state = 'pending';
      note.textContent = '正在检测 ' + id + '…';
      const start = performance.now();
      const response = await requestSpeech(api, params, text, false, signal);
      const blob = await response.blob();
      await inspectClip(blob);
      signal.throwIfAborted();
      note.dataset.state = 'ok';
      note.textContent = id + ' · 收到有效 MP3，用时 ' + Math.round(performance.now() - start) + ' 毫秒。';
    } catch (err) {
      if (controller.signal.aborted) return;
      note.dataset.state = 'error';
      note.textContent = signal.aborted ? '检测超时，请稍后重试。' : '检测未通过 · ' + err.message;
    } finally {
      if (job === controller) {
        job = null;
        button.textContent = '检测音色';
      }
    }
  };
}
