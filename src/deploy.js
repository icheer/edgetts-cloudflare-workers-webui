const fs = require('node:fs');
const path = require('node:path');

const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const inline = source => source.replace(/\/\/ @include ([\w.-]+)/g, (_, name) => read(name));
const html = inline(read('index.html'));
const output = inline(read('worker.js')).replace('__HTML_CONTENT__', () => JSON.stringify(html));
const file = path.join(__dirname, process.argv.includes('--cloudflare') ? '.wrangler/generated/worker.mjs' : '../workers.js');

if (process.argv.includes('--check')) {
  if (fs.readFileSync(file, 'utf8') !== output) throw new Error('请运行 node src/deploy.js 更新 workers.js');
} else {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, output);
  console.log('Built ' + file);
}
