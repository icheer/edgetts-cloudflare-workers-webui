// 同时打包到 Worker 和网页，按 UTF-16 长度计算请求上限。
const DEFAULT_CHUNK_SIZE = 300;
const MAX_CHUNKS = 40; // 免费版 50 次子请求，剩余 10 次留给鉴权和重试
const BREAK_TAG = /<break(?:\s{1,4}time=(["'])(\d{1,5}(?:\.\d{1,3})?)(ms|s)\1)?\s{0,4}\/>/gi;
const CLEANING = {
  remove_markdown: true,
  remove_emoji: true,
  remove_urls: true,
  remove_line_breaks: true,
  remove_citation_numbers: true,
  custom_keywords: ''
};

function cleanText(input, options = {}) {
  const o = { ...CLEANING, ...options };
  let text = input.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  if (o.remove_markdown) {
    // 先处理链接，防止 URL 规则吃掉右括号和后面的中文正文。
    text = text.replace(/(!?)\[([^\[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g,
      (_, image, title) => image ? '' : title)
      .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
      .replace(/^ *\x60{3}[^\n]*$/gm, '')
      .replace(/(\*{1,2}|__|\x60)([^\n]+?)\1/g, '$2')
      .replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1$2');
  }
  if (o.remove_urls) {
    text = text.replace(/https?:\/\/[^\s<>"'，。；！？、：）（【】《》“”‘’]+/gi, '');
  }
  if (o.custom_keywords) {
    for (const word of o.custom_keywords.split(/[,，]/).map(s => s.trim()).filter(Boolean)) {
      text = text.replaceAll(word, '');
    }
  }
  if (o.remove_emoji) {
    text = text.replace(/(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})[\uFE0F\p{Emoji_Modifier}]*(?:\u200d\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*)*/gu, '');
  }
  if (o.remove_citation_numbers) text = text.replace(/\[\d{1,3}\]|【\d{1,3}】/g, '');
  if (o.remove_line_breaks) {
    text = text.replace(/[ \t]+/g, ' ').replace(/ *\n */g, ' ');
  }
  return text.trim();
}

function smartChunkText(text, limit = DEFAULT_CHUNK_SIZE) {
  // 不拆开停顿、代理对和小数点。优先在后半段的句末或词界断开。
  const chunks = [];
  const tokens = new RegExp(BREAK_TAG.source + '|\\d{1,12}\\.\\d{1,12}|.', 'gisu');
  let start = 0, sentence = 0, word = 0;
  for (const { 0: token, index } of text.matchAll(tokens)) {
    if (index + token.length - start > limit) {
      const middle = start + limit / 2;
      const end = sentence >= middle ? sentence : word >= middle ? word : index;
      chunks.push(text.slice(start, end));
      start = end;
    }
    if (/[。！？!?；;\n]/.test(token) || (token === '.' && !/\d/.test(text[index + 1]))) {
      sentence = index + token.length;
    } else if (/^[\s，、,:：]$/.test(token)) word = index + token.length;
  }
  if (start < text.length) chunks.push(text.slice(start));
  return chunks;
}
