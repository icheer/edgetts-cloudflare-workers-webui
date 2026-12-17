import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Script } from 'node:vm';

const origin = 'https://unit.test';
const env = { API_KEY: 'local-test' };

async function setup(t, respond = () => new Response('audio')) {
  const worker = (await import('../../workers.js?test=' + encodeURIComponent(t.name))).default;
  const calls = { auth: 0, audio: [] };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.redirect, 'manual');
    if (url.includes('translator.com')) {
      calls.auth++;
      const jwt = btoa(JSON.stringify({ exp: Date.now() / 1000 + 3600 }));
      return Response.json({ r: 'mock', t: 'test.' + jwt + '.mock' });
    }
    calls.audio.push(init);
    return respond(init, calls.audio.length);
  });
  const send = (body, options = {}) => worker.fetch(new Request(origin + '/v1/audio/speech', {
    method: 'POST', headers: { authorization: 'Bearer local-test' },
    body: typeof body === 'string' ? body : JSON.stringify(body), ...options
  }), env);
  return { worker, calls, send };
}

test('未配置时默认关闭 API，显式允许匿名，密钥优先', async t => {
  const { worker } = await setup(t);
  const get = (bindings, options) => worker.fetch(new Request(origin + '/v1/models', options), bindings);
  assert.equal((await get({})).status, 503);
  assert.equal((await get(env)).status, 401);
  assert.equal((await get({ ...env, ALLOW_ANONYMOUS: 'true' })).status, 401);
  const models = await (await get({ ALLOW_ANONYMOUS: 'true' })).json();
  assert.equal(models.data.length, 15);
  assert.equal((await get(env, { method: 'OPTIONS' })).status, 204);
  assert.equal((await get(env, { method: 'POST' })).status, 405);
});

test('单文件内嵌网页，脚本完整、无外部库、密钥不出现在网页中', async t => {
  const { worker } = await setup(t);
  const html = await (await worker.fetch(new Request(origin), env)).text();
  assert.match(html, /data-access="protected"/);
  assert.match(html, /id="language"/);
  assert.doesNotMatch(html, /local-test|@include|<script src/);
  new Script(html.match(/<script>([\s\S]*)<\/script>/)[1]);
});

test('无效参数或空内容返回 400，不消耗上游额度', async t => {
  const { send, calls } = await setup(t);
  for (const bad of [
    { input: 42 }, { input: '😃' }, { input: ' ' }, { input: '<break time="30s"/>' },
    { speed: 0 }, { pitch: null }, { style_degree: 3 }, { voice: 'invalid"' },
    { concurrency: 0 }, { concurrency: 1.5 }, { chunk_size: -1 }, { stream: 'yes' },
    { cleaning_options: { remove_urls: 1 } }, { response_format: 'aac' },
    { response_format: 'flac' }, { stream: true, response_format: 'wav' },
    { input: 'a'.repeat(301), response_format: 'opus' }, { stream_format: 'sse' }
  ]) {
    const res = await send({ input: '文章', ...bad });
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.ok((await res.json()).error.param);
  }
  assert.equal((await send('{')).status, 400);
  assert.equal(calls.auth, 0);
});

test('清理保留价格、小数与链接后的正文，原文模式跳过清理', async t => {
  const { send, calls } = await setup(t);
  const input = '总价 50，数量 2。评分 9.5。见[官网](https://example.org)，然后继续[1]【2】。打开 https://example.org。后文';
  await send({ input });
  assert.ok(calls.audio[0].body.includes('总价 50，数量 2。评分 9.5。见官网，然后继续。打开 。后文'));
  await send({ input, raw: true });
  assert.ok(calls.audio[1].body.includes(input));
});

test('别名与角色、强度、语速及转义后的停顿', async t => {
  const { send, calls } = await setup(t);
  await send({ input: 'A & B <abc><break time="0.5s"/>尾', model: 'tts-1-nova',
    voice: 'ash', style: 'cheerful', role: 'Boy', styleDegree: 1.25, speed: 1.2 });
  const xml = calls.audio[0].body;
  assert.match(xml, /zh-CN-YunxiNeural/);
  assert.match(xml, /style="cheerful" styledegree="1.25" role="Boy"/);
  assert.match(xml, /rate="20%"/);
  assert.match(xml, /A &amp; B &lt;abc&gt;<break time="500ms"\/>尾/);
});

test('硬分块保留代理对与停顿，首次并发只获取一次令牌', async t => {
  const { send, calls } = await setup(t);
  const input = '字'.repeat(63) + '🦊' + '文'.repeat(58) + '<break time="0.5s"/>' + '后'.repeat(1000);
  const res = await send({ input, raw: true, chunk_size: 64 });
  assert.equal(res.status, 200);
  assert.equal(calls.auth, 1);
  const parts = calls.audio.map(r => r.body.match(/<prosody[^>]*>(.*?)<\/prosody>/)[1]);
  assert.ok(parts.every(p => p.replace('500ms', '0.5s').length <= 64 && p.isWellFormed()));
  assert.equal(parts.join(''), input.replace('0.5s', '500ms'));
});

test('超出单次预算时提前拒绝', async t => {
  const { send, calls } = await setup(t);
  const res = await send({ input: '字'.repeat(12001), stream: true });
  assert.equal(res.status, 413);
  assert.equal(calls.auth, 0);
});

test('第二段被阻塞时首包仍然可读，后续按原序返回', { timeout: 3000 }, async t => {
  const gate = Promise.withResolvers();
  const { send } = await setup(t, async (_, id) => {
    if (id === 2) await gate.promise;
    return new Response(String(id));
  });
  const reader = (await send({ input: '字'.repeat(192), chunk_size: 64, stream: true })).body.getReader();
  const next = async () => new TextDecoder().decode((await reader.read()).value);
  assert.equal(await next(), '1');
  gate.resolve();
  assert.equal(await next(), '2');
  assert.equal(await next(), '3');
  assert.ok((await reader.read()).done);
});

test('读取取消后终止预取', async t => {
  const { send, calls } = await setup(t);
  const res = await send({ input: '字'.repeat(3000), stream: true });
  const reader = res.body.getReader();
  await reader.read();
  await reader.cancel();
  await delay(0);
  assert.ok(calls.audio.length < 10 && calls.audio.every(c => c.signal.aborted));
});

test('首段临时错误只重试一次，空响应不会伪装成成功', async t => {
  const { send, calls } = await setup(t, (_, i) => i === 2 ? new Response('ok') : new Response(null, { status: i === 1 ? 503 : 200 }));
  assert.equal(await (await send({ input: '第一段' })).text(), 'ok');
  assert.equal((await send({ input: '空响应', stream: true })).status, 502);
  assert.equal(calls.audio.length, 4);
});

test('两段各一秒 PCM 合为单头、两秒 WAV', async t => {
  const { send, calls } = await setup(t, () => new Response(new Uint8Array(48000)));
  const res = await send({ input: '字'.repeat(600), response_format: 'wav' });
  assert.equal(res.headers.get('Content-Type'), 'audio/wav');
  assert.equal(calls.audio[0].headers['X-Microsoft-OutputFormat'], 'raw-24khz-16bit-mono-pcm');
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.equal(bytes.length, 96044);
  assert.equal(bytes.readUInt32LE(4) + 8, bytes.length);
  assert.equal(bytes.readUInt32LE(40) / bytes.readUInt32LE(28), 2);
});

test('上游输出一部分后出错会中断流，不重复请求已播放的分段', async t => {
  const { send, calls } = await setup(t, () => {
    let first = true;
    return new Response(new ReadableStream({
      pull(controller) {
        if (first) {
          first = false;
          controller.enqueue(Uint8Array.of(7));
        } else controller.error(new Error('disconnected'));
      }
    }));
  });
  const res = await send({ input: '你好', stream: true });
  const reader = res.body.getReader();
  assert.deepEqual((await reader.read()).value, Uint8Array.of(7));
  await assert.rejects(reader.read(), /连接中断/);
  assert.equal(calls.audio.length, 1);
});

test('接近预算上限时重试也不能超过 50 次外部请求', async t => {
  const attempts = new Map();
  const { send, calls } = await setup(t, req => {
    const n = attempts.get(req.body) || 0;
    attempts.set(req.body, n + 1);
    if (!n && attempts.size <= 10) return new Response(null, { status: 502 });
    return new Response('ok');
  });
  const input = Array.from({ length: 40 }, (_, i) => String(i).padEnd(300, '文')).join('');
  const res = await send({ input, concurrency: 6 });
  assert.equal(res.status, 502);
  assert.equal([...attempts.values()].filter(n => n === 2).length, 9);
  assert.ok(calls.auth + calls.audio.length <= 50);
});

test('音色目录与模型接口共享鉴权，支持预检且不请求微软', async t => {
  const { worker, calls } = await setup(t);
  const get = (bindings, init) => worker.fetch(new Request(origin + '/v1/voices', init), bindings);
  assert.equal((await get({})).status, 503);
  assert.equal((await get(env)).status, 401);
  assert.equal((await get({ ...env, ALLOW_ANONYMOUS: 'true' })).status, 401);
  assert.equal((await get(env, { method: 'OPTIONS' })).status, 204);
  assert.equal((await get(env, { method: 'POST' })).status, 405);
  const anon = await get({ ALLOW_ANONYMOUS: 'true' });
  assert.equal(anon.status, 200);
  assert.equal(anon.headers.get('Access-Control-Allow-Origin'), '*');
  const auth = await get(env, { headers: { Authorization: 'Bearer local-test' } });
  assert.equal(auth.status, 200);
  assert.deepEqual(await auth.json(), await anon.json());
  assert.deepEqual(calls, { auth: 0, audio: [] });
});

test('网页与 API 共享 58 个音色，保留全部模型别名与角色能力', async t => {
  const { worker, calls, send } = await setup(t);
  const get = path => worker.fetch(new Request(origin + path), { ALLOW_ANONYMOUS: 'true' });
  const { data, object } = await (await get('/v1/voices')).json();
  assert.equal(object, 'list');
  assert.equal(data.length, 58);
  const byId = new Map(data.map(v => [v.id, v]));
  assert.equal(byId.size, data.length);
  const html = await (await get('/')).text();
  const browserSource = html.match(/<script>([\s\S]*)<\/script>/)[1];
  const directory = new Script(browserSource.slice(0, browserSource.indexOf('const OPENAI_VOICE_MAP')) +
    '\nJSON.stringify(catalog)').runInNewContext();
  assert.deepEqual(JSON.parse(directory), data);
  for (const v of data) {
    assert.ok(v.name && v.id.startsWith(v.locale + '-'));
    assert.ok(['Female', 'Male'].includes(v.gender));
    for (const list of [v.aliases, v.styles, v.roles]) assert.equal(new Set(list).size, list.length);
  }
  assert.ok(byId.get('zh-CN-XiaoxiaoNeural').styles.includes('cheerful'));
  assert.ok(byId.get('zh-CN-YunxiNeural').roles.includes('Boy'));
  assert.deepEqual(byId.get('zh-CN-sichuan-YunxiNeural').roles, []);
  assert.ok(byId.get('en-US-JennyNeural').styles.includes('friendly'));
  assert.deepEqual(byId.get('zh-CN-XiaoxuanNeural').aliases, ['sage']);
  const aliases = data.flatMap(v => v.aliases.map(alias => [alias, v.id]));
  const models = await (await get('/v1/models')).json();
  assert.deepEqual(aliases.map(([alias]) => 'tts-1-' + alias).sort(), models.data.slice(2).map(m => m.id));
  for (const [voice, id] of aliases) {
    assert.equal((await send({ input: 'test', voice })).status, 200);
    assert.ok(calls.audio.at(-1).body.includes('<voice name="' + id + '">'));
  }
});
