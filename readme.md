# Edge TTS WebUI · v4.0

在 Cloudflare Workers 上部署自己的语音合成网页和 OpenAI 兼容语音接口。一个 [workers.js](workers.js) 同时提供网页和 API，无需 KV、数据库或外部前端 CDN。

[Fork 本仓库](https://github.com/icheer/edgetts-cloudflare-workers-webui/fork) · [部署指南](#部署) · [配音台本示例](#配音台本)

- **先试听再生成**　搜索、收藏 57 个预置中英文音色，也可填写微软音色 ID。选中一小段文字试听，未选中时用统一示例句对比声音。
- **控制表达**　调节语速、音调、停顿，部分普通话音色还可选择风格、强度和角色。
- **先核对朗读稿**　预览清理后的正文，按需去掉 Markdown、网址、表情、引用和指定词，或开启原文模式。
- **分段朗读**　导入 TXT 或 Markdown，按章生成与下载 MP3，点击已生成的段落开始跟读。改一段只需重做那一段。
- **配音台本**　给不同角色分配声音，同一角色也能逐句改变情绪。单句试听、局部重录，导出整期 MP3、台词字幕和分句录音。
- **本机续做**　手动保存文稿和音频，再从浏览器历史中打开。长文合成遇到中断，可跳过已经完成的段落。
- **快速合成自动分批**　网页按顺序请求各批音频，可边合成边播放、停止生成、下载完整 MP3。

项目基于 [samni728 的原版](https://github.com/samni728/edgetts-cloudflare-workers-webui) 修改。语音合成依赖微软在线服务，音色、风格和可用性可能变化。合成时文稿会经过你指定的 Worker 和微软，请勿提交不适合发送给这些服务的内容。

## 部署

### 方式一 · Fork 后连接 GitHub

适合希望在更新代码后自动部署的用户。

1. 在 GitHub [Fork 本仓库](https://github.com/icheer/edgetts-cloudflare-workers-webui/fork)，确认自己的副本里有 `src/wrangler.jsonc`。已有副本的用户先同步最新代码。
2. 进入 [Cloudflare 控制台](https://dash.cloudflare.com/)，在 **Workers 和 Pages** 中创建 Worker，选择连接 GitHub 仓库。授权 Cloudflare 访问刚才的 Fork，然后选择**自己账号下的仓库**。列表里找不到时，检查 [GitHub 应用的仓库访问权限](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/#manage-access)。
3. 展开构建设置，按下表填写并部署。完整仓库的 [Wrangler 配置](src/wrangler.jsonc) 在 `src` 下，务必指定根目录。

| 设置 | 值 |
|---|---|
| 生产分支 | `master` |
| 根目录（Root directory） | `src` |
| Worker 名称 | `edgetts-webui`，与 Wrangler 配置中的 `name` 一致 |
| 构建命令（Build command） | 留空，Wrangler 部署时会自动构建 |
| 部署命令（Deploy command） | `npx wrangler deploy` |

以后将更新同步到自己仓库的生产分支，就会触发 [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/) 重新部署。

<details>
<summary>可选 · 用 Cloudflare 模板创建独立仓库</summary>

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/icheer/edgetts-cloudflare-workers-webui/tree/master/src)

这个按钮固定指向原仓库的 `src`，即使在 Fork 的 README 中点击，链接也不会自动改变。[Cloudflare 模板流程](https://developers.cloudflare.com/workers/platform/deploy-buttons/) 会将代码复制到新仓库，不会建立 GitHub Fork 关系。如果表单只让你选择已有仓库，请返回上面的 Fork 流程。若模板已将 `src` 的内容复制到新仓库根目录，保留默认根目录即可。

</details>

### 方式二 · 手动粘贴单文件

无需 GitHub 账号。进入 Cloudflare 控制台的 **Workers 和 Pages**，创建 Worker，打开代码编辑器。打开仓库根目录的 [workers.js](workers.js)，点击 **Raw**，将完整内容复制到编辑器，替换默认脚本并部署。`src/worker.js` 仍需构建，不能单独粘贴。

### 设置 API Key 并验证

1. 在 Worker 的 **设置 → 变量和机密** 中添加名为 `API_KEY` 的 **Secret**，填入自己生成的随机长字符串，保存并部署。已在部署表单中设置的可跳过此步。
2. 打开 Worker 域名，在“API 配置与隐私”中输入同一密钥，点击“试听音色”验证。

### 从旧版升级

替换部署脚本并保留原来的 `API_KEY`。若旧网页仍被浏览器缓存，请强制刷新。

| 配置 | 访问行为 |
|---|---|
| 已配置非空 `API_KEY` | API 必须提供对应的 Bearer 密钥，优先于匿名设置 |
| 无密钥，且文本变量 `ALLOW_ANONYMOUS` 设为 `true` | 任何能访问该地址的人都可以调用 API 并消耗你的额度 |
| 两者均未配置 | 首页可访问，API 返回 503 并提示配置 |

**旧版无密钥用户请留意**，从 v3 起默认关闭未配置的 API。推荐设置密钥，确需公开使用再显式开启匿名模式。

网页默认只在本机记忆常用设置与收藏。密钥和草稿可分别勾选保存，使用浏览器明文存储。更换服务地址会清空密钥输入框。

在同一浏览器、同一站点升级时，网页会把 `edge_tts_v3` 下的设置迁移到固定键 `edge_tts_settings`，写入成功后才删除旧键。本机历史和音频独立保存在 IndexedDB 中，不受这次迁移影响。“清除本地数据”会同时删除新旧设置、草稿和全部本机历史，请先备份重要作品。

## 使用网页

### 快速合成

- **试听**　选中文本后点“试听选段”。试听不会覆盖上一次完整合成的下载文件。
- **风格和角色**　选择“晓晓”可试用多种情绪。选择“云希”“晓墨”或“云野”，再选一种非自然风格，可调整角色。可选项参考[微软音色能力表](https://learn.microsoft.com/zh-cn/azure/ai-services/speech-service/language-support?tabs=tts)，当前服务实际支持范围可能更小。
- **停顿**　在光标位置插入 0.01 至 20 秒的停顿，例如 `<break time="0.5s"/>`。原文模式仍会解析合法的停顿标签。其他 XML 标签会作为普通文字转义。
- **流式播放**　检查“预览朗读稿”，再选“流式生成”。不支持 MP3 流式播放的浏览器会自动回退。生成期间请保持页面打开，点击“停止生成”会取消当前任务。网页在内存中保存音频，特长稿件建议分章处理。

### 长文朗读

1. 点击“导入文件”选择 UTF-8 编码的 TXT 或 Markdown 文件，也可以粘贴原稿后切到“长文朗读”。快速合成与长文朗读共用输入框和音色设置。
2. 网页按 Markdown 标题、“第一章”“第2节”或“Chapter 3”等标题分章。每个非空行单独朗读，较长的行会自动拆段。可以跳过 Markdown 围栏代码块。
3. 输入作品名称，点击“保存至本机”开启断点续做。在下方选择全文或某一章，点击生成。每段独立请求，遇到错误会停下，修正问题后点“继续生成”。同一页面内无需保存也能继续，但刷新会丢失未保存的进度。
4. 点击已完成的段落可从该处连续播放，当前段落会高亮。点击“编辑”定位到原稿中对应的整行，修改后点“继续生成”补齐缺失的音频。也可以点“重录”强制重新合成一段。更换音色、语速或表达参数后，需要重新合成对应的音频。
5. 单段完成即可下载。选定章节或全文全部完成后可下载合并的 MP3。作品名称用于文件名，章节文件名还包括章节序号和标题。

### 配音台本

点击“配音台本” → “填入示例”，即可试用双人对话。也可以粘贴台本，或在这个模式下导入 UTF-8 文本。三个模式共用输入框，长文和台本分别保存到本机历史。

```text
小夏：你听，雨停了。
阿远：那我们出发吧！
小夏：等等，我的伞呢？
```

1. **一行一句。** 用中文或英文冒号分隔说话人和台词。角色名以字母、汉字或下划线开头，最长 32 个字符。没有前缀的行归入旁白。合成时只读台词。首次把已有录音的长文切到台本时，可复用文本、参数和分段一致的普通旁白录音。
2. **设置声音。** 在“角色配音”中点击角色，设置音色、语速、音调、表达风格、强度和句后停顿。点击台词旁的“配音”只覆盖有改动的参数。例如，示例中的小夏先愉快、后害怕。点“跟随角色”可清除这句的单独设置。可用风格取决于音色。
3. **局部重录。** 点击已生成的台词可单独试听，点“连续播放”可听整段对话。点“编辑”只选中台词正文，保留角色名。点“继续生成”只补齐缺失或声音已变的句子，点“重录”可强制重做一句。停顿在本地拼接，调整间隔不消耗合成请求。需要跨刷新续做时先点“保存至本机”。
4. **导出。** 文字稿 TXT 保留输入原文。全部生成后可下载整期 MP3、SRT 或 VTT。字幕按台词标注角色和原文，去除停顿标签，保留词典替换前的写法。时间按 24 kHz 单声道 MP3 的实际帧数计算，句后停顿取最接近的 24 毫秒倍数，末句不加停顿。字幕精度为整句，不含逐词时间。

#### 与 [edge-tts-podcast](https://github.com/icheer/skills/tree/main/edge-tts-podcast) 交换文件

- **只传台本**　导出 UTF-8 的 `lines.csv`，列用制表符分隔。兼容 `done`、`voice_id`、`content`、`speed`、`pitch`，另附 `speaker`、`style`、`style_degree`、`pause_ms`。只导出 CSV 时没有配套音频，因此 `done` 全为 0。其他工具可能只应用前五列。
- **带上录音**　选“台本与录音 ZIP”，解压后得到 `lines.csv` 与已完成的 `voices/1.mp3`、`voices/2.mp3` 等文件。仅有录音的行标为 `done=1`。可以在合成途中导出。
- **导入**　点“导入播客文件夹”选择解压后的目录，或用“导入文件”同时选择 `lines.csv` 和编号 MP3。无角色名时按音色分配角色。标记完成的行还会核对文件编号和 MP3 帧格式，缺失或不兼容的录音会列为待生成。请自行确认音频确实对应该句台词。
- CSV 导入会开启原文模式。交换文件记录每行生效的配音参数，读音词典、清理选项和角色继承关系请用本机历史保留。

### 读音词典与本机历史

“读音词典”在三种模式中都可使用。每行填写一条 `原词=读法`，如 `API=诶 皮 艾`。相同位置优先匹配长词，区分大小写，替换结果不重复匹配。预览和合成使用替换后的朗读稿，编辑框保留原文。“原文模式”同时跳过词典和文本清理。

- 快速合成完成后可手动将当次文稿、设置和 MP3 保存到本机。之后可从“本机历史”打开、编辑或下载。
- 已保存的长文或配音台本在开始合成时更新原稿和设置，每完成一段单独保存音频，并记录播放位置。仅编辑未生成时，请点“更新存档”再离开。
- 本机历史使用当前浏览器、当前站点的 IndexedDB，包含文稿、读音词典、音色配置和音频，不包含 API Key。文件在浏览器中读取，合成时才向指定的服务发送朗读内容。不会跨设备或域名同步。
- “本机历史”中可以删除单个项目或清空历史。“清除本地数据”还会删除密钥、草稿和偏好。浏览器可能限制或回收站点存储，重要作品请保留原稿和下载的音频。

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

修改 [Worker 逻辑](src/worker.js)、[共享文本规则](src/text.js)、[页面](src/index.html)、[交互脚本](src/app.js)、[长文朗读](src/book.js)、[分段和导出](src/reading.js)、[台本与字幕](src/studio.js)、[角色面板](src/cast.js) 或 [本机存储](src/library.js) 后请重新构建。构建会把共享逻辑同时嵌入浏览器和 Worker。

使用 Wrangler 时，在 `src` 目录运行 `npx wrangler@4 deploy --dry-run` 检查构建。需本地调试时，可将 `.dev.vars.example` 复制成 `.dev.vars` 并设置测试密钥，再运行 `npx wrangler@4 dev`。本地调试实际合成仍会调用微软服务。
