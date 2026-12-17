import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const { readingPlan, pronunciationRules, identifySegments, mp3Name, joinMp3 } =
  runInNewContext(['text', 'reading'].map(name =>
    readFileSync(new URL('../' + name + '.js', import.meta.url), 'utf8')
  ).join('\n') + '\n({readingPlan, pronunciationRules, identifySegments, mp3Name, joinMp3})', { Blob });

test('目录、代码围栏和原文定位，保留没有标题的开头', () => {
  const text = '序言\n# 第一章\n你好。\n~~~md\n## 这不是章节\n~~~\n第二章 新的开始\n结束。';
  const plan = readingPlan(text, s => s, true);
  assert.deepEqual([...plan.chapters], ['正文', '第一章', '第二章 新的开始']);
  assert.equal(plan.segments.length, 5);
  for (const s of plan.segments) assert.equal(text.slice(s.start, s.end), s.text);
  assert.equal(readingPlan(text, s => s, false).segments.length, 8);
});

test('词典按较长的词优先匹配，按字面替换一次，保护停顿标签', () => {
  const pronounce = pronunciationRules('重=虫\n重庆=崇庆\n崇庆=测试\nC++=西加加\ns=秒');
  assert.equal(pronounce('重庆 C++ <break time="1s"/> 重'), '崇庆 西加加 <break time="1s"/> 虫');
  assert.throws(() => pronunciationRules('你好=你好\n有误'), /第 2 行/);
});

test('20 段修改第 8 段后只合成一段，插入其他段不影响后续命中', () => {
  const lines = Array.from({ length: 20 }, (_, i) => '段落' + (i + 1));
  const plan = (speed = 1) => {
    const { segments } = readingPlan(lines.join('\n'), s => s, false);
    identifySegments(segments, { voice: 'test', speed });
    return segments;
  };
  const existing = new Set(plan().map(s => s.key));
  const missing = () => plan().filter(s => !existing.has(s.key));
  lines[7] = '更新内容';
  assert.equal(missing().length, 1);
  assert.equal(missing()[0].index, 7);
  lines.unshift('新开头');
  assert.equal(missing().length, 2);
  assert.equal(plan(1.2).filter(s => existing.has(s.key)).length, 0);
});

test('同一内容可独立重录，长行切分后不丢字', () => {
  const text = '甲'.repeat(899) + '🦊' + '乙'.repeat(800);
  const { segments } = readingPlan('重复\n重复\n' + text, s => s, false);
  identifySegments(segments, {});
  assert.notEqual(segments[0].key, segments[1].key);
  assert.equal(segments.slice(2).map(s => s.text).join(''), text);
  assert.ok(segments.every(s => s.text.length <= 900 && s.text.isWellFormed()));
});

test('文件名不含路径，拼接去除独立时长帧、ID3v2 和 ID3v1 标签', async () => {
  assert.equal(mp3Name('故事 / 第1章 : 初见'), '故事 第1章 初见.mp3');
  const info = new Uint8Array(192);
  info.set([0xff, 0xf3, 0x84, 0xc0]);
  info.set(Buffer.from('Info'), 13);
  const piece = new Blob(['ID3', Uint8Array.of(4,0,0,0,0,0,2), 'ab', info, 'data', 'TAG', new Uint8Array(125)]);
  assert.equal(await joinMp3([piece]), piece);
  assert.equal(await (await joinMp3([piece, piece])).text(), 'datadata');
});
