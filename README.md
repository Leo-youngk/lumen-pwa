# Lumen

本地优先的私人问答与交互学习 PWA，保留已有 EPUB 书架。每次回答可以只是文字，也可以在段落间嵌入可操作的思想实验、图解或参数模型。基础后端是 Cloudflare Worker，另有可选的独占 Antigravity ACP 服务。

- **首页 / 对话 / 历史 / 设置 / 用量** 五个界面，移动优先，宽屏展开侧栏
- **EPUB 本机导入** 后转为 Markdown，可按章提问，文件大小上限为 64 MB
- **流式渲染**，思考过程可折叠，未完成的回答可继续生成，Token 用量按设备统计
- **四套配色**（浅色 / 深色 / 单色 / 米色），全部由 `@theme` 令牌驱动
- **多模型服务**：每个服务单独保存地址与 Key，请求头按当前服务切换
- **Living Answers**：模型用 `lumen-ui` 围栏块生成 12 种声明式组件，严格校验、失败回退文本
- **Context Lens 与手动 Compact**：容量分段估算、可预览可撤销的历史压缩
- **阅读笔记持久缓存**：按内容/范围/模型/问题哈希缓存 7 天，相同批次不重复付费
- **对话分支**：从任意消息分叉，分支有独立历史，父会话不被覆盖
- 对话与设置存在本地，可选与 Worker 的 KV 同步

### 本次升级怎样使用
- 在自动表达模式问一个具体问题。模型可在文字间用 `iui` 围栏组合本地状态、派生计算、SVG、时间轴等，不是按题目挑预制 Demo。滑动不调用模型；把结果作为追问、打开外链或复制内容均需明确操作。历史交互保留在本机，未声称跨设备同步。
- 历史页能查对话内的用户和助手消息。点中结果定位原句；切换会话保留阅读位置。设置里可选择“记忆与学习”相应入口；本地记录默认不回传，可查看来源和删除。跨会话提供给模型前需对该接收方、该模型单独授权。
- 输入框的「资料与引用」可按你**明确输入的公开关键词**查 Crossref。选择结果只插入草稿；它是题名与 DOI 等书目信息，不等于原文已核验。不会自动提交私人对话或触发额外推理。
- 默认模式保持既有服务配置，断网不能承诺服务器继续生成。启用 [独占 ACP 服务](server/agy/README.md) 后，浏览器中断只断开观察；回到页面按同一个任务号续读，不会自动重问。运行时不会静默换用付费 API。上线前请查看[发布验收门槛](docs/release-gates.md)。

## 接入模型服务

在「设置 → 模型服务」中添加服务。自动识别会保留现有的 OpenCode Go 配置；自定义网关可显式选择 API 协议，并填入网关的 HTTPS 基础地址。选择原生协议并将地址留空时使用相应的官方接口。

| 协议 | 默认地址 |
| --- | --- |
| 自动识别 / OpenCode Go | Worker 配置的 OpenCode Go |
| OpenAI Chat Completions | `https://api.openai.com/v1` |
| OpenAI Responses | `https://api.openai.com/v1` |
| Anthropic Messages | `https://api.anthropic.com/v1` |
| Gemini 原生 GenerateContent | `https://generativelanguage.googleapis.com/v1beta` |

模型列表加载完成后，在顶部选择所用模型。Lumen 会按服务记住所选模型。没有模型发现接口时，可以填入单个模型 ID。测试回复也需先选择模型，会发送短消息并可能计入供应商用量。应用的用量页按完成、失败、取消和未完成记录实际结果；展开失败记录可查看错误代码和请求编号。部署示例启用不含正文和密钥的应用日志，便于按请求编号对照上游状态和首字延迟。

## 目录

```
src/
  components/     Sheet、Composer、消息渲染、Context Lens、生成式组件
  screens/        首页、对话、历史、设置、用量、登录、模型/服务/范围/分支弹层
  state/          LumenContext：会话、模型服务、流式、用量、索引
  lib/            API 客户端、本地存储、供应商档案、用量、缓存、搜索、大纲
  styles/         Tailwind 主题与设计令牌
lab/              组件实验室（仅 dev，不进生产 bundle）
worker/           Cloudflare Worker：API、EPUB 解析、模型供应商适配
  index.mjs       当前维护的 API 入口
  provider.mjs    三协议适配、模型目录、用量归一化
base/             原生产版本的恢复快照，仅供历史参考
mock/             本地 mock API，供前端独立开发
tools/build.mjs   产出 built/（Worker bundle + 静态资源）
public/           PWA 图标、manifest、service worker
```

## 本地开发

```bash
npm install
node mock/server.mjs &   # mock API，监听 8787
npm run dev              # http://localhost:4173
npm run ui:lab           # 组件实验室（Lab 只在 dev 里出现）
npm run markdown         # Markdown 排版回归（16 个用例，含流式回放）
npm run bench            # 流式渲染基准（4× CPU 节流）
```

登录令牌是 `local-test-only`（见 `mock/server.mjs` 顶部的 `MOCK_TOKEN`）。`vite.config.ts` 把 `/api` 代理到 8787。

## 类型与构建

```bash
npm run typecheck        # tsc --noEmit
npm test                 # 对话流、供应商协议、EPUB、存储、用量归一化、生成式 UI、工作区
npm run test:live        # 真实模型检查（读 .dev.vars，会消耗真实 Token，不在 npm test 内）
npm run build            # 前端 → dist/
node tools/build.mjs     # 完整产物 → built/worker.mjs + built/public/
npm run smoke            # 无头 Chrome 走一遍真实交互，收集 console 错误
```

`npm run test:live` 默认关闭：没有 `OPENCODE_GO_API_KEY` 时整组跳过，不会伪造通过。

## 部署到 Cloudflare

```bash
node tools/build.mjs
cp wrangler.example.jsonc wrangler.jsonc   # 填入 Worker 名称与 KV namespace ID
npx wrangler secret put APP_ACCESS_TOKEN
npx wrangler secret put OPENCODE_GO_API_KEY
npx wrangler deploy
```

`worker/index.mjs` 已纳入版本管理，直接构建即可。`tools/patch-worker.py` 是历史恢复工具，重新运行会覆盖当前 API 修复，不用于日常部署。

示例配置启用了 `enable_request_signal`，使停止生成与客户端断开能够取消上游请求；部署时请保留该兼容标志。

## 设计约定

- **设计令牌全部在 `src/styles/app.css` 的 `@theme` 里**。组件不写死颜色，深色模式靠覆盖令牌而不是 `dark:` 变体。
- **应用背景贴齐视口边缘**。页框高度取自 `--app-height`（视觉视口），键盘弹出时页框只收缩一次。阅读内容在宽屏上保持适合阅读的行宽。
- **玻璃层用 `--glass-*`**。导航栏是 `absolute` 覆盖在滚动区之上——如果用 `sticky` 作为 flex 兄弟节点，滚动区会从它下方开始，`backdrop-filter` 就没有内容可模糊。
- **安全区只在 `.app-frame` 上计算一次**，面板内部不再叠加。
- **弹层**基于原生 `<dialog>` + `showModal()`，焦点陷阱、ESC、遮罩交给浏览器。
- **本地存储的键名是兼容契约**（见 `src/lib/store.ts` 顶部注释），改动会导致历史对话丢失。

## 渲染与性能约定

这些是实现约束，改动时不要绕过：

| 项 | 约定 |
| --- | --- |
| 流式文本 | 存在 `state/streamStore.ts` 的外部 store，**不进 conversations 状态**。一个 chunk 只通知订阅它的那一条消息 |
| 提交时机 | 请求结束时把最终文本一次写回 conversations，中间不写 |
| 刷新节流 | 可见更新合并到 90ms 一次，不按帧刷（一条增长中的回答重渲染远超过一帧） |
| Markdown | 一条消息一棵树。`lumen-ui` 块由 `MarkdownCode` 就地渲染，不切分、不重建第二个 Markdown 实例 |
| 数学预处理 | `prepareMath` 单遍字符串扫描，每帧构建 mdast 树是曾经的性能坑 |
| 加载占位 | 用骨架而不是原文；回显原文会让 `**bold**` 闪一下 |
| 长会话 | 首屏只挂 60 条，更早的按需加载 |

基准（`npm run bench`，4× CPU 节流，400 条消息）：

| 场景 | p50 | p95 |
| --- | --- | --- |
| 1 条消息 · 400 字 | 16.7ms | 17.5ms |
| 400 条消息 · 400 字 | 16.6ms | 18.6ms |
| 400 条消息 · 1600 字 | 16.4ms | 18.6ms |

16.5ms 是 rAF 的基线（等下一帧），也就是一次可见更新没有超出帧预算。消息数量对成本的影响是 0.99×。改造前同口径为 p50 59ms / p95 206ms。

## 数据与真实性约定

这些是实现上的硬约束，不是建议：

| 项 | 约定 |
| --- | --- |
| 用量 | 供应商没上报就是 `未知`，不补 0；输入总量按协议语义归一化（OpenAI 的 cached 已含在 prompt 里，Anthropic 的缓存读写要相加） |
| 缓存 | Prompt 缓存与本地阅读笔记分别统计，命中率只算同时有分子分母的请求 |
| 上下文 | 单一 planner 同时驱动圆环与真实请求；模型上限未知时不显示百分比 |
| Compact | 只移动指针，不删改历史；原文摘要变了快照即失效 |
| 分支 | 新会话 + 新消息 ID，只继承分叉点之前的消息 |
| 生成式 UI | 模型只输出声明式 JSON；禁止 HTML/JS/CSS/URL/`__proto__`，失败回退文本，单块 32 KiB、单答 8 块 |
| 搜索 | 本地索引，异步分片构建，不调用模型 |

新增的存储键：`lumen.providers.v1`、`lumen.provider.active.v1`、`lumen.metrics.v1`。`lumen-reading-v2` 升到 v2，新增 `notes` 与 `compacts` 两个 store；升级只新增 store，书籍与章节原样保留。

上下文容量不再显示在顶栏。入口在对话的 `···` 菜单 → 上下文管理，以及设置里的同名项。

## 截图

`node tools/shoot.mjs /tmp/shots` 用本机 Chrome 通过 CDP 截取各界面，需要 `CHROME` 环境变量指向 Chrome 可执行文件。
