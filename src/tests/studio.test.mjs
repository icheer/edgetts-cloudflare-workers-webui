import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const { newScript, scriptPlan, partChanges, parseLines, writeLines, inspectClip, renderScript, podcastZip } =
  runInNewContext(['text', 'reading', 'studio'].map(name =>
    readFileSync(new URL('../' + name + '.js', import.meta.url), 'utf8')
  ).join('\n') + '\n({newScript, scriptPlan, partChanges, parseLines, writeLines, inspectClip, renderScript, podcastZip})',
  { Blob, TextEncoder });

const styles = id => id.startsWith('zh-') ? ['general', 'sad', 'cheerful'] : ['general'];
const lines = (script, text) => scriptPlan(script, text, s => s.replaceAll('重庆', '虫庆'), styles).segments;
const source = '小夏：去重庆？\n阿远: 好！\n小夏：好！';

test('角色与单句独立设置，旁白、网址、空行和原文偏移', () => {
  const script = newScript();
  const text = source + '\n\n  普通旁白\nhttps://example.com';
  const first = lines(script, text);
  assert.equal(first[0].text, '去虫庆？');
  assert.equal(first[0].content, '去重庆？');
  assert.equal(first[4].speaker, '旁白');
  assert.equal(first[4].text, 'https://example.com');
  assert.equal(text.slice(first[3].start, first[3].end), '  普通旁白');
  assert.notEqual(first[0].params.voice, first[1].params.voice);
  assert.notEqual(first[1].key, first[2].key);
  const base = script.cast.get('小夏');
  script.rows[2].changes = partChanges(base, { ...base, style: 'sad', style_degree: 1.25 });
  const changed = lines(script, text);
  assert.deepEqual([...changed].map((s, i) => s.key !== first[i].key), [false, false, true, false, false]);
  base.gap = 800;
  assert.equal(lines(script, text)[2].key, changed[2].key);
  base.speed = 1.2;
  const updated = lines(script, text);
  assert.equal(updated[2].params.speed, 1.2);
  assert.equal(updated[2].params.style, 'sad');
  assert.equal(updated[1].key, first[1].key);
  base.voice = 'en-US-TestNeural';
  assert.equal(lines(script, text)[2].params.style, 'general');
});

test('插行、改字、换人、移动与归档，局部设置不串行', () => {
  const script = newScript();
  lines(script, source);
  script.rows[1].changes = { pitch: .88 };
  const before = lines(script, source);
  const added = '旁白：开始\n' + source;
  const after = lines(script, added);
  assert.ok(before.every((s, i) => s.key === after[i + 1].key));
  const edit = added.replace('好！', '好呀！');
  const edited = lines(script, edit);
  assert.equal(edited[2].params.pitch, .88);
  assert.notEqual(edited[2].key, before[1].key);
  const moved = lines(structuredClone(script), edit.split('\n').reverse().join('\n'));
  assert.equal(moved[1].key, edited[2].key);
  assert.equal(lines(script, edit.replace('阿远', '小夏'))[2].params.pitch, 1);
});

test('lines.csv 与五列及三列表头兼容，保留引号、原文、音色、风格及完成标记', () => {
  const script = newScript();
  const text = source + '\n阿远："再见"\t明天见';
  lines(script, text);
  script.rows[2].changes = { speed: 1.07, style: 'cheerful', style_degree: 1.2, gap: 410 };
  const segments = lines(script, text);
  const csv = writeLines(segments, s => s.index === 1);
  const parsed = parseLines(csv, styles);
  assert.deepEqual([...parsed.done], [false, true, false, false]);
  assert.equal(writeLines(lines(parsed.script, parsed.source), s => s.index === 1), csv);
  const legacy = parseLines('\uFEFFdone\tvoice_id\tcontent\tspeed\tpitch\r\n1\tv1\t话\t1.01\t0.87\r\n0\tv1\t另', styles);
  assert.equal(legacy.script.cast.size, 1);
  assert.equal(lines(legacy.script, legacy.source)[1].params.pitch, 1);
  assert.equal(parseLines('done\tvoice_id\tcontent\n0\tv2\t你好', styles).done.length, 1);
  assert.throws(() => parseLines('done,voice_id,content', styles), /制表符/);
  assert.throws(() => parseLines('done\tvoice_id\tcontent\tspeed\n0\tt\t台词\t2.1', styles), /第 2 行/);
});

function mp3(count) {
  const frame = new Uint8Array(144);
  frame.set([255, 243, 100, 192]);
  return new Blob(Array(count).fill(frame));
}

test('拒绝截断帧、错误采样率和空文件', async () => {
  await assert.rejects(inspectClip(mp3(0)), /有效音频/);
  await assert.rejects(inspectClip(mp3(2).slice(0, -1)), /完整/);
  await assert.rejects(inspectClip(new Blob([Uint8Array.of(255, 243, 96, 192)])), /24 kHz/);
});

test('按帧累计超过一小时，末尾不加停顿，字幕保留原文且省略停顿标签', async () => {
  const segments = lines(newScript(), '小夏：重庆<break time="1s"/>\n阿远：晚安');
  const clip = mp3(32);
  const clips = new Map([...segments].map(s => [s.key, clip]));
  const parts = Array.from({ length: 4000 }, (_, i) => ({ ...segments[i % 2], gap: 250 }));
  const srt = await (await renderScript(parts, clips, 'srt')).text();
  assert.match(srt, /00:00:00,000 --> 00:00:00,768\n小夏：重庆\n/);
  assert.doesNotMatch(srt, /虫庆|break/);
  assert.match(srt, /01:07:10,992 --> 01:07:11,760\n阿远：晚安/);
  const vtt = await (await renderScript(parts, clips, 'vtt')).text();
  assert.match(vtt, /^WEBVTT\n\n00:00:00\.000/);
  assert.match(vtt, /01:07:11\.760/);
  const merged = await renderScript(parts.slice(0, 10), clips, 'mp3');
  assert.equal((await inspectClip(merged)).duration, 10 * 768 + 9 * 240);
});

test('播客 ZIP 只包含已完成的编号音频，台本与文件一致', async () => {
  const segments = lines(newScript(), source);
  const zip = await podcastZip(segments, new Map([[segments[1].key, mp3(3)]]));
  const data = Buffer.from(await zip.arrayBuffer());
  assert.equal(data.readUInt32LE(), 0x04034b50);
  assert.ok(data.includes(Buffer.from('voices/2.mp3')));
  assert.ok(!data.includes(Buffer.from('voices/1.mp3')));
  assert.ok(data.includes(Buffer.from(writeLines(segments, s => s.index === 1))));
  assert.equal(data.readUInt32LE(data.length - 22), 0x06054b50);
  assert.equal(data.readUInt16LE(data.length - 12), 2);
});
