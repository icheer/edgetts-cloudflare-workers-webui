# Edge TTS WebUI · v3.0

在 Cloudflare Workers 上部署自己的语音合成网页和 OpenAI 兼容语音接口。一个 [workers.js](workers.js) 同时提供网页和 API，无需 KV、数据库或外部前端 CDN。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/icheer/edgetts-cloudflare-workers-webui/tree/master/src)

- **先试听再生成**　搜索、收藏 57 个预置中英文音色，也可填写微软音色 ID。选中一小段文字试听，未选中时用统一示例句对比声音。
- **控制表达**　调节语速、音调、停顿，部分普通话音色还可选择风格、强度和角色。
- **先核对朗读稿**　预览清理后的正文，按需去掉 Markdown、网址、表情、引用和指定词，或开启原文模式。
- **长文自动分批**　网页按顺序请求各批音频，可边合成边播放、停止生成、下载完整 MP3。

项目基于 [samni728 的原版](https://github.com/samni728/edgetts-cloudflare-workers-webui) 修改。语音合成依赖微软在线服务，音色、风格和可用性可能变化。合成时文稿会经过你指定的 Worker 和微软，请勿提交不适合发送给这些服务的内容。

## 部署

### 方式一 · 一键部署

按钮已指定本仓库的 [src](src) 子目录，无需提前 Fork 或手动选择目录。按 [Cloudflare 的部署流程](https://developers.cloudflare.com/workers/platform/deploy-buttons/)，Cloudflare 会将这个子目录的内容复制到你 GitHub 账号下的新仓库，作为新仓库的根目录。

1. 点上方 **Deploy to Cloudflare**，登录 Cloudflare，按提示授权 GitHub 并确认新仓库名称。
2. 将 `API_KEY` 设为自己生成的随机长字符串，然后部署。若页面未提示填写，请在部署后进入 Worker 的“设置 → 变量和机密”，添加同名 Secret 并重新部署。
3. 打开生成的 Worker 域名，在“API 配置与隐私”里输入同一密钥，点击“试听音色”验证。

如果想保留完整仓库并跟进上游更新，可以先 Fork，再在 Cloudflare 控制台连接自己的 Fork，将构建根目录设为 `src`。不想关联 GitHub 可直接使用方式二。

### 方式二 · 手动粘贴单文件

1. 在 Cloudflare 控制台打开 **Workers 和 Pages**，创建一个 Worker。
2. 打开编辑器，用 [workers.js 原始内容](https://raw.githubusercontent.com/icheer/edgetts-cloudflare-workers-webui/master/workers.js) 完整替换默认脚本。不要单独粘贴 `src/worker.js`。
3. 在 Worker 的设置中找到 **变量和机密**，新增类型为 **Secret** 的 `API_KEY`，保存并部署。
4. 访问 Worker 首页。输入密钥，选择音色，点击“试听音色”检查能否正常合成。

### 从旧版升级

替换部署脚本并保留原来的 `API_KEY`。若旧网页仍被浏览器缓存，请强制刷新。

| 配置 | 访问行为 |
|---|---|
| 已配置非空 `API_KEY` | API 必须提供对应的 Bearer 密钥，优先于匿名设置 |
| 无密钥，且文本变量 `ALLOW_ANONYMOUS` 设为 `true` | 任何能访问该地址的人都可以调用 API 并消耗你的额度 |
| 两者均未配置 | 首页可访问，API 返回 503 并提示配置 |

**旧版无密钥用户请留意**，v3 默认关闭未配置的 API。推荐设置密钥，确需公开使用再显式开启匿名模式。

网页默认只在本机记忆常用设置与收藏。密钥和草稿可分别勾选保存，使用浏览器明文存储。旧版已保存的数据不会自动删除，升级后建议先备份草稿，再点“清除本地数据”移除新旧记录。更换服务地址会清空密钥输入框。

## 使用网页

- **试听**　选中文本后点“试听选段”。试听不会覆盖上一次完整合成的下载文件。
- **风格和角色**　选择“晓晓”可试用多种情绪。选择“云希”“晓墨”或“云野”，再选一种非自然风格，可调整角色。可选项参考[微软音色能力表](https://learn.microsoft.com/zh-cn/azure/ai-services/speech-service/language-support?tabs=tts)，当前服务实际支持范围可能更小。
- **停顿**　在光标位置插入 0.01 至 20 秒的停顿，例如 `<break time="0.5s"/>`。原文模式仍会解析合法的停顿标签。其他 XML 标签会作为普通文字转义。
- **长文**　检查“预览朗读稿”，再选“流式生成”。不支持 MP3 流式播放的浏览器会自动回退。生成期间请保持页面打开，点击“停止生成”会取消当前任务。网页在内存中保存音频，特长稿件建议分章处理。

## API

网页的服务地址可以填 Worker 域名或带 `/v1` 的地址。使用 OpenAI SDK 时，将 `base_url` 设为 `https://你的域名/v1`。已有工具若会自行拼接 `/v1/audio/speech`，只填域名即可。

| 方法和路径 | 用途 |
|---|---|
| `GET /v1/models` | 返回兼容模型名称和别名，不调用微软 |
| `POST /v1/audio/speech` | 提交 JSON，成功时返回音频二进制 |

以下示例假设已在本地环境变量中设置 `TTS_API_KEY`，请将服务地址换成自己的域名。

```bash
TTS_BASE_URL='https://your-worker.example.com'
curl --fail-with-body "$TTS_BASE_URL/v1/models" \
  -H "Authorization: Bearer $TTS_API_KEY"

curl --fail-with-body "$TTS_BASE_URL/v1/audio/speech" \
  -H "Authorization: Bearer $TTS_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "tts-1",
    "voice": "zh-CN-XiaoxiaoNeural",
    "input": "你好。<break time=\"500ms\"/>今天过得怎么样？",
    "style": "cheerful",
    "style_degree": 1.2,
    "speed": 1.05,
    "stream": true
  }' --output speech.mp3
```

### 请求参数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `input` | 必填 | 非空字符串，清理后仍须有内容 |
| `model` | `tts-1` | 兼容 `tts-1-hd` 与 `tts-1-音色别名`，模型名不决定音质 |
| `voice` | `zh-CN-XiaoxiaoNeural` | 微软音色 ID 或下表别名 |
| `speed` / `pitch` | `1` / `1` | 语速 0.25–2，音调 0.5–1.5 |
| `style` / `role` | `general` / 空 | 风格与角色，例如云希的 `cheerful` 和 `Boy` |
| `style_degree` | `1` | 风格强度 0.01–2，也接受 `styleDegree` |
| `response_format` | `mp3` | 支持组合见下表 |
| `stream` | `false` | 项目扩展。设为 `true` 时按序输出音频字节 |
| `chunk_size` | `300` | 每段 64–2000 个 UTF-16 代码单元，优先在标点和词界切分 |
| `concurrency` | `4` | 接受 1–10 的整数，实际最多同时预取 6 段 |
| `raw` | `false` | 设为 `true` 跳过文本清理，仍去除首尾空白 |
| `cleaning_options` | 见下文 | 可只覆盖个别选项 |

清理选项 `remove_markdown`、`remove_emoji`、`remove_urls`、`remove_line_breaks` 和 `remove_citation_numbers` 默认均为 `true`。引用清理匹配 `[1]`、`【2】` 等标记，普通数值会保留。可用 `custom_keywords` 指定要移除的词，用中英文逗号分隔，最多 500 字符。Markdown 和网址清理基于常见格式，重要文稿请核对预览。

### 音色别名

保持本分支原有映射。优先级依次为 `voice` 中的别名、`model` 中的别名、`voice` 中的微软 ID、默认音色。直接指定微软 ID 时建议用 `model: "tts-1"`。

| 别名 | 语音 | 别名 | 语音 | 别名 | 语音 |
|---|---|---|---|---|---|
| alloy | 云扬 | ash | 云希 | ballad | 晓涵 |
| cedar | 晓秋 | coral | 晓晓 | echo | 晓北（辽宁） |
| fable | 云健 | marin | 晓颜 | nova | 晓伊 |
| onyx | 云泽 | sage | 晓萱 | shimmer | 晓睿 |
| verse | 晓墨 | | | | |

### 格式和限制

| 格式 | Content-Type | 多段 | 流式 |
|---|---|---|---|
| mp3 | audio/mpeg | 支持 | 支持 |
| pcm | audio/pcm | 支持 | 支持 |
| wav | audio/wav | 支持 | 请用普通模式 |
| opus | audio/webm | 仅单段 | 支持单段 |

PCM 和 WAV 使用 24 kHz、16 位、小端、单声道。Opus 使用 WebM 容器。接口兼容 [OpenAI 语音合成](https://developers.openai.com/api/reference/resources/audio/subresources/speech/methods/create/) 的常用调用方式，声音由微软提供。暂不支持 AAC、FLAC 和 SSE，传入这些格式会返回 400。`stream_format` 只接受 `audio`。

- 单次请求体最多 512 KiB，清理后最多 40 段。按 [Workers 免费版额度](https://developers.cloudflare.com/workers/platform/limits/#subrequests) 为鉴权与重试留出余量。实际字数依断句而变，API 调用方收到 413 时请拆分，网页会自动分批。
- 普通模式单次音频上限为 32 MiB。长文建议用流式 MP3。网络中断时已发出的数据无法撤回，客户端需要处理读流失败。
- 错误以 `error.message`、`error.code`、`error.param` 返回。400 请检查参数和音色，401 检查密钥，429 稍后重试。503 请先看错误消息确认是否已配置服务。上游暂时不可用时可改用晓晓和自然风格测试。

## 开发与验证

使用 Node.js 22.12+ 或 24，无需安装项目依赖。从仓库根目录执行以下命令。

```bash
node src/deploy.js          # 生成根目录 workers.js，不会发布
node src/deploy.js --check  # 确认产物与源码一致
node --test src/tests/*.mjs # 使用模拟上游运行回归测试
```

修改 [Worker 逻辑](src/worker.js)、[共享文本规则](src/text.js)、[页面](src/index.html) 或 [交互脚本](src/app.js) 后请重新构建。构建会把共享逻辑同时嵌入浏览器和 Worker。

使用 Wrangler 时，在 `src` 目录运行 `npx wrangler@4 deploy --dry-run` 检查构建。需本地调试时，可将 `.dev.vars.example` 复制成 `.dev.vars` 并设置测试密钥，再运行 `npx wrangler@4 dev`。本地调试实际合成仍会调用微软服务。
