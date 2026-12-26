# minecraft-wiki-mcp

一个 **stdio 方式的 MCP Server**：让模型查询 **Minecraft Wiki**（[minecraft.wiki](https://minecraft.wiki) 及中文站 `zh.minecraft.wiki` 等语言版本）。
底层走 MediaWiki API，提供 10 个只读工具：搜索、标题补全、摘要、全文、wikitext 源码、页面元数据、目录、分类成员、随机页面、最近更改。

- **零第三方依赖**：只用 Node.js 内置模块（全局 `fetch`），不需要 `npm install`。
- **不需要任何密钥 / 账号**：开箱即用。
- **自动带上合规 User-Agent**：Minecraft Wiki 位于 Cloudflare 之后，默认 UA 容易被拦截；服务默认发送 `MinecraftWikiMCP/1.0.0 (...)`，不按要求带 UA 会得到 403。
- **内置礼貌限速与缓存**：请求间默认间隔 200ms；GET 响应默认缓存 120s（同页续读不重复请求上游）；429/502/503/504 自动按 `Retry-After` 重试一次。
- **分页友好**：全文/wikitext 分页返回 `next_offset`；分类/最近更改返回 `next_continue`。

## 文件结构

```
MinecraftWikiMCP/
├─ server.mjs           # MCP Server 主程序（stdio JSON-RPC 2.0 + MediaWiki API 调用）
├─ package.json
├─ test/
│  ├─ test.mjs          # 本地 mock 上游的集成测试（68 项，不联网）
│  └─ smoke-real.mjs    # 真实 API 联调冒烟脚本（需要网络）
└─ README.md
```

## 环境要求

- Node.js ≥ 18.17（当前机器是 v26，直接 `node` 即可；全局 `fetch` 与 `AbortSignal.timeout` 需要该版本）
- 可以访问 `minecraft.wiki` / `zh.minecraft.wiki` 的网络

## 启动方式

```bash
node server.mjs
```

不需要任何必填参数。所有选项都是可选的：

| 参数 | 说明 |
| --- | --- |
| `--lang, -l <代码>` | 默认语言版本，默认 `en`。`zh` = 中文站 `zh.minecraft.wiki`；也支持 `ja`、`de`、`fr`、`ru`、`ko`、`pt` 等子域名语言站。也可用环境变量 `MINECRAFT_WIKI_LANG` |
| `--user-agent, --ua <字符串>` | 请求时发送的 User-Agent。**建议按 MediaWiki 政策带上联系方式**，如 `"MyBot/1.0 (you@example.com)"`。默认 `MinecraftWikiMCP/1.0.0 (MCP stdio server; set --user-agent with your contact)`。也可用环境变量 `MINECRAFT_WIKI_USER_AGENT` |
| `--timeout <秒>` | 单次上游请求超时，默认 `30`。也可用环境变量 `MINECRAFT_WIKI_TIMEOUT` |
| `--min-interval <毫秒>` | 两次上游请求之间的最小间隔，默认 `200`（0 = 不限） |
| `--cache-ttl <秒>` | 上游 GET 响应在内存中的缓存时间，默认 `120`（0 = 不缓存，最多缓存 200 条） |
| `--base-url <url>` | 覆盖上游地址（仅测试/镜像用，支持 `{lang}` 占位符）。默认 `https://minecraft.wiki` / `https://<lang>.minecraft.wiki` |
| `--verbose` | 把调试日志写到 stderr（stdout 只走 MCP 协议） |
| `-h, --help` / `-v, --version` | 帮助 / 版本号 |

参数非法时打印用法并以退出码 2 退出；stdin 关闭后进程正常退出（退出码 0）。

## 提供的工具

每个工具都接受可选的 `lang`（语言代码，如 `en`、`zh`、`ja`、`de`、`fr`），不传则用启动时的 `--lang`（默认 `en`）。
所有工具都是只读的，返回 JSON 文本（`content[0].text`）。

| 工具 | 作用 | 对应上游 |
| --- | --- | --- |
| `search_wiki` | 全文搜索页面 | `action=query&list=search` |
| `suggest_titles` | 标题自动补全（前缀） | `action=opensearch` |
| `get_page_summary` | 页面开头摘要（纯文本）+ 缩略图 | `prop=extracts&exintro=1&explaintext=1` |
| `get_page_text` | 页面全文纯文本（分页） | `prop=extracts&explaintext=1` |
| `get_page_source` | 页面 wikitext 源码（可按节、可分页） | `action=parse&prop=wikitext` |
| `get_page_info` | 页面元数据 + 最近 1 次修订 | `prop=info\|revisions\|pageimages` |
| `list_sections` | 页面目录（章节索引） | `action=parse&prop=tocdata` |
| `list_category_members` | 分类下的页面列表 | `list=categorymembers` |
| `get_random_page` | 随机页面 | `list=random` |
| `list_recent_changes` | 最近更改 | `list=recentchanges` |

### 1. `search_wiki` —— 全文搜索

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `query` | string | **必填**，搜索关键词（中英文均可） |
| `limit` | integer | 每页条数 1~50，默认 10 |
| `offset` | integer | 结果偏移，默认 0；下一页填上次返回的 `next_offset` |
| `namespace` | integer | 命名空间，默认 0（主条目）；10=Template，14=Category |
| `lang` | string | 语言版本 |

返回示例（节选）：

```json
{
  "lang": "en",
  "query": "diamond",
  "namespace": 0,
  "total_hits": 1697,
  "count": 2,
  "offset": 0,
  "next_offset": 2,
  "suggestion": "diamonds",
  "results": [
    {
      "title": "Diamond",
      "pageid": 31051,
      "size": 17751,
      "word_count": 491,
      "timestamp": "2026-11-28T18:57:05Z",
      "snippet": "Diamond Helmet Diamond Chestplate ...",
      "url": "https://minecraft.wiki/w/Diamond"
    }
  ],
  "hint": "…下一页把 offset 设为 next_offset。"
}
```

> `snippet` 里的 `<span class="searchmatch">` 等 HTML 标签和 HTML 实体已清除/解码，可直接阅读。

### 2. `suggest_titles` —— 标题补全

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `query` | string | **必填**，标题开头或关键词 |
| `limit` | integer | 最多返回几个候选，1~50，默认 10 |
| `lang` | string | 语言版本 |

返回 `{ lang, query, count, suggestions: [{ title, description, url }], hint }`。

### 3. `get_page_summary` —— 开头摘要

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `title` | string | **必填**，页面标题（如 `Diamond`、`钻石`）。自动处理重定向；可带 `#片段`（会被忽略并给出 `fragment_note`） |
| `sentences` | integer | 只返回开头几句，1~10（透传 `exsentences`） |
| `max_chars` | integer | 摘要最多返回的字符数，50~20000，默认 4000 |
| `lang` | string | 语言版本 |

返回 `{ lang, found, title, pageid, url, summary, chars, truncated, thumbnail?, pageimage?, requested_title?, redirects?, fragment_note?, hint }`。
页面不存在时 `found: false`（不是工具错误），并提示先用 `search_wiki` / `suggest_titles`。

### 4. `get_page_text` —— 页面全文（纯文本，分页）

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `title` | string | **必填** |
| `offset` | integer | 从第几个字符开始读，默认 0；续读时填上次的 `next_offset` |
| `max_chars` | integer | 本次最多返回的字符数，100~50000，默认 8000 |
| `lang` | string | 语言版本 |

返回 `{ lang, found, title, pageid, url, total_chars, offset, returned_chars, next_offset, truncated, text, … }`。
`next_offset` 不为 `null` 表示还有后续；全文读取各页时同一上游响应会被缓存（默认 120s），不会重复请求。

### 5. `get_page_source` —— wikitext 源码

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `title` | string | **必填** |
| `section` | integer | 只取某一节（`list_sections` 返回的 `index`；0 表示前言/首段）。不传则取整页 |
| `offset` | integer | 字符偏移，默认 0 |
| `max_chars` | integer | 本次最多返回的字符数，100~50000，默认 8000 |
| `lang` | string | 语言版本 |

返回 `{ lang, found, title, pageid, url, section?, total_chars, offset, returned_chars, next_offset, truncated, wikitext, … }`。
wikitext 里有信息框（`{{Infobox ...}}`）、合成表等模板数据。页面不存在（`missingtitle`）返回 `found: false`。

### 6. `get_page_info` —— 页面元数据

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `titles` | string \| string[] | **必填**（或用别名 `title`）：多个标题用 `\|` 分隔或直接传数组，一次最多 20 个 |
| `lang` | string | 语言版本 |

返回 `{ lang, requested, count, found_count, pages: [...], redirects?, missing?, hint }`。
`pages` 按请求顺序排列，每项包含 `title、pageid、ns、exists、url、content_model、language、length、touched、pageimage、thumbnail、last_revision{revid,parentid,user,timestamp,size,comment}`（不存在的页面只有 `exists:false`）。

### 7. `list_sections` —— 目录 / 章节索引

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `title` | string | **必填** |
| `lang` | string | 语言版本 |

返回 `{ lang, found, title, pageid, url, count, sections: [{ index, number, level, heading, anchor }], hint }`。
把 `index` 传给 `get_page_source(section=index)` 即可只取该节的 wikitext。`level=1` 对应 `== 标题`，`level=2` 对应 `===`。

### 8. `list_category_members` —— 分类成员

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `category` | string | **必填**，如 `Blocks`（自动补 `Category:` 前缀）或 `Category:Blocks` |
| `limit` | integer | 每页条数 1~200，默认 20 |
| `namespace` | integer | 成员所在命名空间，默认 0（主条目）；14=子分类；6=文件 |
| `continue_token` | string | 上一页返回的 `next_continue`，原样传入读下一页 |
| `lang` | string | 语言版本 |

返回 `{ lang, category, namespace, count, members: [{ title, pageid, ns, type, url }], next_continue, hint }`。

### 9. `get_random_page` —— 随机页面

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `count` | integer | 返回几个随机页面，1~10，默认 1 |
| `namespace` | integer | 命名空间，默认 0 |
| `lang` | string | 语言版本 |

返回 `{ lang, count, pages: [{ title, pageid, ns, url }], hint }`。

### 10. `list_recent_changes` —— 最近更改

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `limit` | integer | 条数 1~50，默认 10 |
| `namespace` | integer | 命名空间，默认 0 |
| `type` | string | `edit`、`new`、`log`、`external` 中的一个或多个（`\|` 或逗号分隔），默认 `edit\|new` |
| `start` / `end` | string | 时间范围（ISO，对应 `rcstart` / `rcend`） |
| `continue_token` | string | 上一页返回的 `next_continue` |
| `lang` | string | 语言版本 |

返回 `{ lang, namespace, types, count, changes: [{ type, title, pageid, revid, old_revid, user, timestamp, old_size, new_size, size_diff, comment, url }], next_continue, hint }`，按时间倒序。

### 通用约定

- **页面不存在**：`get_page_summary / get_page_text / get_page_source / list_sections` 返回 `found: false`；`get_page_info` 在 `pages[]` 里给 `exists: false` 并在顶层列出 `missing`。
- **参数错误 / 网络错误 / 上游错误**：返回 MCP 工具错误（`isError: true`），文本里写清原因（例如 `limit 必须是 1~50`、`HTTP 403…请设置 User-Agent`）。
- **分页**：搜索/全文/wikitext 用 `offset` / `next_offset`；分类/最近更改用 `continue_token` / `next_continue`。
- **`hint` 字段**：每个结果都带一句下一步建议，模型可以直接照着走。

## 接入 MCP 客户端

通用 JSON 配置（Claude Desktop、Cursor、Cline、KHarness 等通用 `mcpServers` 格式；Windows 建议用 `node.exe` 绝对路径）：

```json
{
  "mcpServers": {
    "minecraft-wiki": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": [
        "C:\\Users\\Administrator\\Files\\Project\\MCP_Gen\\MinecraftWikiMCP\\server.mjs",
        "--user-agent", "MinecraftWikiMCP/1.0.0 (your@email.com)"
      ]
    }
  }
}
```

在 KHarness 里登记（设置 → MCP，或直接告诉我由我来加）：

- 名称：`minecraft-wiki`
- 方式：`stdio`
- command：`C:\Program Files\nodejs\node.exe`
- args：`["C:\\Users\\Administrator\\Files\\Project\\MCP_Gen\\MinecraftWikiMCP\\server.mjs"]`

等价于调用 `mcp_manage`：

```
mcp_manage(action="add", name="minecraft-wiki",
  command="C:\\Program Files\\nodejs\\node.exe",
  args=["C:\\Users\\Administrator\\Files\\Project\\MCP_Gen\\MinecraftWikiMCP\\server.mjs"],
  transport="stdio")
```

如需默认中文站，在 args 里追加 `"--lang", "zh"`；如需带联系方式的 UA，追加 `"--user-agent", "MinecraftWikiMCP/1.0.0 (you@example.com)"`。

## 典型流程

1. 不确定标题 → `search_wiki` 或 `suggest_titles`（中文内容记得 `lang: "zh"`）。
2. 想看大概 → `get_page_summary`；想读完整正文 → `get_page_text`（按 `next_offset` 翻页）。
3. 要信息框/合成表数据 → `list_sections` 看目录，再 `get_page_source(section=index)` 取对应 wikitext。
4. 枚举某分类 → `list_category_members`（`next_continue` → `continue_token` 翻页）。
5. 看更新动态 → `list_recent_changes`；随便逛逛 → `get_random_page`。

## 测试

```bash
# 本地 mock 上游的集成测试（不联网，68 项）
node test/test.mjs

# 真实 Minecraft Wiki API 冒烟测试（需要网络）
node test/smoke-real.mjs
```

`test/test.mjs` 会启动一个本地 mock MediaWiki 上游，再通过真实 stdio 驱动 `server.mjs`，覆盖：
参数/帮助/版本、协议握手与版本回退、ping、tools/list（10 个工具）、未知方法/工具、非法 JSON、批量请求、
10 个工具的成功路径与错误路径、HTML 清洗、重定向、缺失页面、分页与缓存、多语言路由、UA 透传、
429 重试、502 重试、500 透传、非 JSON 响应、403（Cloudflare）提示、超时、`--cache-ttl 0`、`--lang zh` 默认语言等。

`test/smoke-real.mjs` 对真实站点验证同一套工具（含中文站、重定向、分页、目录/按节取源码、分类分页、最近更改）。

## 注意事项

- **User-Agent**：Minecraft Wiki 在 Cloudflare 后面，且 MediaWiki 的 UA 政策要求描述性 UA。服务默认发送 `MinecraftWikiMCP/1.0.0 (...)`；如果遇到 403，请用 `--user-agent` 或环境变量 `MINECRAFT_WIKI_USER_AGENT` 写一个带联系方式的 UA。
- **限速**：内置 200ms 最小请求间隔与 120s 缓存，正常使用不必担心；请勿把 `--min-interval` 调成 0 后高频批量请求。
- **`--base-url`** 仅用于测试/镜像：传了它之后所有语言共用该地址（含 `{lang}` 占位符时会按语言替换）；返回结果里的 `url` 仍指向官方 `minecraft.wiki` / `<lang>.minecraft.wiki` 的文章地址。
- 内容版权归 Minecraft Wiki 所有（CC BY-NC-SA 3.0），引用时请注明来源。
- 该服务只读，不提供任何编辑/登录功能。
