import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { spawnSync } from 'node:child_process';

const { curlCommand } = runInNewContext(
  readFileSync(new URL('../tools.js', import.meta.url), 'utf8') + '\n({curlCommand})'
);

test('cURL 在 Bash 中保留中文、引号、换行、变量和完整参数，密钥仅在执行时读取',
  { skip: process.platform === 'win32' }, () => {
    const url = new URL("https://test.local/a'b/$USER/[1]/v1/audio/speech");
    const params = { voice: 'zh-CN-YunxiNeural', raw: true, speed: 1.25, style: 'angry', role: 'Boy' };
    const input = '价格 $3，"Nice!" It\'s $USER $(echo test)\nTTS_BODY\n<break time="1s"/>';
    const command = curlCommand(url, params, input, true);
    assert.match(command, /\$TTS_API_KEY/);
    assert.ok(!command.includes('test-only'));
    // 本地函数拦截 curl 参数和标准输入，不发网络请求。
    const stub = 'curl() { printf "%s\\0" "$@"; cat; }\n';
    const proc = spawnSync('bash', ['-c', stub + command], {
      env: { TTS_API_KEY: 'test-only', PATH: process.env.PATH }, encoding: 'utf8'
    });
    assert.equal(proc.status, 0, proc.stderr);
    const args = proc.stdout.split('\0');
    assert.ok(args.includes(url.href));
    assert.ok(args.includes('Authorization: Bearer test-only'));
    assert.deepEqual(JSON.parse(args.at(-1)), { ...params, input, stream: false });
    assert.doesNotMatch(curlCommand(url, params, input, false), /Authorization/);
  });

test('n8n 模板默认关闭且不带凭据，请求保留文本，响应写入二进制 audio', () => {
  const workflow = JSON.parse(readFileSync(new URL('../examples/n8n-speech.json', import.meta.url)));
  assert.equal(workflow.active, false);
  const [, input, request] = workflow.nodes;
  assert.equal(request.credentials, undefined);
  const params = request.parameters;
  assert.equal(params.method, 'POST');
  assert.equal(params.genericAuthType, 'httpHeaderAuth');
  const item = JSON.parse(input.parameters.jsonOutput);
  item.input = '他回答 "你好"\n下一行';
  const payload = runInNewContext(params.jsonBody.slice(3, -2), { $json: item });
  assert.deepEqual(JSON.parse(payload), item);
  assert.deepEqual(params.options.response.response, { responseFormat: 'file', outputPropertyName: 'audio' });
});
