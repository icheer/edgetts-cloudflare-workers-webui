import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../library.js', import.meta.url), 'utf8');
const oldKey = 'edge_tts_v3';
const key = 'edge_tts_settings';
const draft = { text: '草稿', apiKey: 'test-only', favorites: ['zh-CN-YunxiNeural'], speed: '1.2' };

function setup(entries) {
  const data = new Map(Object.entries(entries));
  const localStorage = {
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: k => data.delete(k)
  };
  const prefs = runInNewContext(source + '\npreferences', { localStorage });
  return { data, localStorage, prefs };
}

test('旧设置完整搬迁，刷新后继续从固定键读取', () => {
  const raw = JSON.stringify(draft);
  const { data, prefs } = setup({ [oldKey]: raw });
  assert.equal(JSON.stringify(prefs.load()), raw);
  assert.equal(data.has(oldKey), false);
  assert.equal(data.get(key), raw);
  prefs.write({ speed: '1.1' });
  assert.equal(JSON.stringify(prefs.load()), '{"speed":"1.1"}');
});

test('新键优先，清空后不恢复旧密钥和草稿，不影响站点其他数据', () => {
  const { data, prefs } = setup({
    [key]: '{}', [oldKey]: JSON.stringify(draft), tts_form: '{}', tts_config: '{}', unrelated: 'keep'
  });
  assert.equal(JSON.stringify(prefs.load()), '{}');
  prefs.clear();
  assert.equal(prefs.load(), null);
  assert.deepEqual([...data], [['unrelated', 'keep']]);
});

test('写入失败时保留旧键，恢复写入后可以重试', () => {
  const raw = JSON.stringify(draft);
  const { data, prefs, localStorage } = setup({ [oldKey]: raw });
  const write = localStorage.setItem;
  localStorage.setItem = () => { throw new Error('quota'); };
  assert.equal(JSON.stringify(prefs.load()), raw);
  assert.equal(data.get(oldKey), raw);
  assert.equal(data.has(key), false);
  localStorage.setItem = write;
  prefs.write({ speed: '1.25' });
  assert.equal(data.has(oldKey), false);
  assert.equal(data.get(key), '{"speed":"1.25"}');
});

test('损坏数据及禁用本机存储时仍可初始化', () => {
  const { prefs, localStorage } = setup({ [key]: 'not JSON', [oldKey]: '[]' });
  assert.equal(prefs.load(), null);
  localStorage.getItem = () => { throw new Error('disabled'); };
  assert.equal(prefs.load(), null);
});
