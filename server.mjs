#!/usr/bin/env node
// minecraft-wiki-mcp — Minecraft Wiki（MediaWiki API）MCP Server（stdio，零第三方依赖）
//
// 协议：MCP over stdio（JSON-RPC 2.0，每行一条消息）
// 上游：Minecraft Wiki 的 MediaWiki API
//   - 英文站：https://minecraft.wiki/api.php
//   - 其它语言（如中文）：https://<lang>.minecraft.wiki/api.php
//   - 全文搜索   action=query&list=search
//   - 标题补全   action=opensearch
//   - 摘要/全文  action=query&prop=extracts（TextExtracts 扩展，纯文本）
//   - 页面元数据 action=query&prop=info|revisions|pageimages
//   - 目录       action=parse&prop=tocdata
//   - wikitext   action=parse&prop=wikitext（可指定 section）
//   - 分类成员   action=query&list=categorymembers
//   - 随机页面   action=query&list=random
//   - 最近更改   action=query&list=recentchanges
//
// 注意：站点位于 Cloudflare 之后，默认 UA 可能被拦截（403）。MediaWiki 要求请求带上
// 描述性的 User-Agent，默认已设为 MinecraftWikiMCP/<版本>；可用 --user-agent 换成带联系方式的。

const VERSION = "1.0.0";
const SERVER_NAME = "minecraft-wiki-mcp";
const DEFAULT_LANG = "en";
const DEFAULT_TIMEOUT_SEC = 30;
const DEFAULT_CACHE_TTL_SEC = 120;
const DEFAULT_MIN_INTERVAL_MS = 200;
const DEFAULT_USER_AGENT = `MinecraftWikiMCP/${VERSION} (MCP stdio server; set --user-agent with your contact)`;
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];
const MAX_TITLES_PER_CALL = 20;
const CACHE_MAX_ENTRIES = 200;

const INSTRUCTIONS = [
  "这个服务器通过 MediaWiki API 查询 Minecraft Wiki（minecraft.wiki；支持 en 英文站与 zh 中文站等语言版本）。",
  "推荐流程：1) 不确定页面标题时先调用 search_wiki（全文搜索）或 suggest_titles（标题补全）；",
  "2) get_page_summary 看开头摘要，get_page_text 读全文纯文本（分页返回，用 next_offset 续读）；",
  "3) 需要信息框、合成表等原始数据时用 get_page_source 取 wikitext；长页面先用 list_sections 看目录，再传 section 只取某一节；",
  "4) get_page_info 看页面元数据与最近修订；list_category_members 枚举分类；get_random_page 随机浏览；list_recent_changes 看最近更改。",
  "所有工具都接受可选的 lang 参数（默认 en；中文内容传 zh）。请求会自动携带合规 User-Agent 并限速。",
].join("");

// ---------------------------------------------------------------------------
// 命令行参数
// ---------------------------------------------------------------------------

class UsageError extends Error {}

const LANG_DESC = "语言版本代码：en=英文站（默认），zh=中文站（zh.minecraft.wiki），也支持 ja、de、fr、ru、ko、pt 等";

function parseArgv(argv) {
  const out = { _: [] };
  const aliases = {
    "--lang": "lang",
    "-l": "lang",
    "--base-url": "baseUrl",
    "--user-agent": "userAgent",
    "--ua": "userAgent",
    "--timeout": "timeout",
    "--min-interval": "minInterval",
    "--cache-ttl": "cacheTtl",
    "--verbose": "verbose",
    "--help": "help",
    "-h": "help",
    "--version": "version",
    "-v": "version",
  };
  for (let i = 0; i < argv.length; i++) {
    let raw = argv[i];
    let inlineValue;
    const eq = raw.startsWith("--") ? raw.indexOf("=") : -1;
    if (eq > 0) {
      inlineValue = raw.slice(eq + 1);
      raw = raw.slice(0, eq);
    }
    const key = aliases[raw];
    if (!key) {
      out._.push(raw);
      continue;
    }
    if (key === "help" || key === "version" || key === "verbose") {
      out[key] = true;
      continue;
    }
    let value = inlineValue;
    if (value === undefined) {
      value = argv[++i];
      if (value === undefined) throw new UsageError(`参数 ${raw} 缺少取值`);
    }
    out[key] = value;
  }
  return out;
}

function buildHelpText() {
  return `${SERVER_NAME} v${VERSION} — Minecraft Wiki（MediaWiki API）MCP Server（stdio）

用法:
  node server.mjs [选项]

不需要任何密钥或账号；每个工具都接受可选的 lang 参数指定语言版本。

选项:
  --lang, -l <代码>            默认语言版本（默认 en；zh=中文站 zh.minecraft.wiki；也支持 ja、de、fr 等）
                               也可用环境变量 MINECRAFT_WIKI_LANG
  --user-agent, --ua <字符串>  请求时使用的 User-Agent。建议按 MediaWiki 政策带上联系方式，
                               例如 "MyBot/1.0 (you@example.com)"。默认 MinecraftWikiMCP/${VERSION}。
                               也可用环境变量 MINECRAFT_WIKI_USER_AGENT
  --timeout <秒>               单次上游请求超时（默认 ${DEFAULT_TIMEOUT_SEC}）；也可用环境变量 MINECRAFT_WIKI_TIMEOUT
  --min-interval <毫秒>        两次上游请求之间的最小间隔（默认 ${DEFAULT_MIN_INTERVAL_MS}，0=不限）
  --cache-ttl <秒>             上游 GET 响应在内存中的缓存时间（默认 ${DEFAULT_CACHE_TTL_SEC}，0=不缓存）
  --base-url <url>             覆盖上游地址（仅测试/镜像用；支持 {lang} 占位符）
  --verbose                    把调试日志写到 stderr
  -h, --help                   显示本帮助
  -v, --version                显示版本号

MCP 工具:
  search_wiki            全文搜索页面
  suggest_titles         标题自动补全（opensearch）
  get_page_summary       页面开头摘要
  get_page_text          页面全文纯文本（分页）
  get_page_source        页面 wikitext 源码（可按节）
  get_page_info          页面元数据与最近修订
  list_sections          页面目录（章节索引）
  list_category_members  分类下的页面列表
  get_random_page        随机页面
  list_recent_changes    最近更改`;
}

function validateLang(raw, Ctor = Error) {
  const lang = String(raw ?? "").trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]{0,9}$/.test(lang)) {
    throw new Ctor(`lang 不合法：${JSON.stringify(raw)}（应为语言代码，如 en、zh、ja、de、fr）`);
  }
  return lang;
}

function numberOption(raw, { name, min, max }) {
  const n = Number(raw);
  if (raw === "" || raw === undefined || raw === null || !Number.isFinite(n) || n < min || n > max) {
    throw new UsageError(`${name} 必须是 ${min}~${max} 之间的数字，收到：${JSON.stringify(raw)}`);
  }
  return n;
}

function loadConfig(argv) {
  const args = parseArgv(argv);
  if (args.help) return { help: true };
  if (args.version) return { version: true };

  const lang = validateLang(args.lang ?? process.env.MINECRAFT_WIKI_LANG ?? DEFAULT_LANG, UsageError);

  let baseUrl = String(args.baseUrl ?? process.env.MINECRAFT_WIKI_BASE_URL ?? "").trim();
  baseUrl = baseUrl.replace(/\/+$/, "");
  if (baseUrl) {
    let u;
    try {
      u = new URL(baseUrl.replaceAll("{lang}", "en"));
    } catch {
      throw new UsageError(`--base-url 不是合法的 URL：${baseUrl}`);
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      throw new UsageError(`--base-url 只支持 http/https：${baseUrl}`);
    }
  }

  const userAgent = String(args.userAgent ?? process.env.MINECRAFT_WIKI_USER_AGENT ?? "").trim() || DEFAULT_USER_AGENT;
  if (/[\r\n]/.test(userAgent)) throw new UsageError("--user-agent 不能包含换行符");

  const timeoutSec = numberOption(args.timeout ?? process.env.MINECRAFT_WIKI_TIMEOUT ?? DEFAULT_TIMEOUT_SEC, {
    name: "--timeout",
    min: 1,
    max: 600,
  });
  const minIntervalMs = numberOption(args.minInterval ?? DEFAULT_MIN_INTERVAL_MS, { name: "--min-interval", min: 0, max: 60000 });
  const cacheTtlSec = numberOption(args.cacheTtl ?? DEFAULT_CACHE_TTL_SEC, { name: "--cache-ttl", min: 0, max: 86400 });

  return {
    lang,
    baseUrl,
    userAgent,
    timeoutMs: Math.round(timeoutSec * 1000),
    minIntervalMs: Math.round(minIntervalMs),
    cacheTtlMs: Math.round(cacheTtlSec * 1000),
    verbose: args.verbose === true,
  };
}

let config = null;

function log(message) {
  if (config?.verbose) process.stderr.write(`[${SERVER_NAME}] ${message}\n`);
}

// ---------------------------------------------------------------------------
// 上游地址与 HTTP 层
// ---------------------------------------------------------------------------

function officialOrigin(lang) {
  return lang === "en" ? "https://minecraft.wiki" : `https://${lang}.minecraft.wiki`;
}

function originFor(lang) {
  if (config.baseUrl) {
    return config.baseUrl.includes("{lang}") ? config.baseUrl.replaceAll("{lang}", lang) : config.baseUrl;
  }
  return officialOrigin(lang);
}

function pageUrl(lang, title) {
  return `${officialOrigin(lang)}/w/${encodeURIComponent(String(title).trim().replace(/ /g, "_"))}`;
}

function buildApiUrl(lang, params, { formatversion = true } = {}) {
  const sp = new URLSearchParams();
  sp.set("format", "json");
  if (formatversion) sp.set("formatversion", "2");
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    sp.set(k, String(v));
  }
  return `${originFor(lang)}/api.php?${sp.toString()}`;
}

class UpstreamError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let lastRequestAt = 0;
async function throttle() {
  if (config.minIntervalMs <= 0) return;
  const wait = config.minIntervalMs - (Date.now() - lastRequestAt);
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

const responseCache = new Map(); // url -> { expires, data }

function getCached(url) {
  if (config.cacheTtlMs <= 0) return null;
  const hit = responseCache.get(url);
  if (!hit) return null;
  if (hit.expires < Date.now()) {
    responseCache.delete(url);
    return null;
  }
  return hit.data;
}

function setCached(url, data) {
  if (config.cacheTtlMs <= 0) return;
  responseCache.delete(url);
  responseCache.set(url, { expires: Date.now() + config.cacheTtlMs, data });
  while (responseCache.size > CACHE_MAX_ENTRIES) {
    const oldest = responseCache.keys().next().value;
    responseCache.delete(oldest);
  }
}

function parseRetryAfter(raw) {
  if (!raw) return 1000;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, 15000);
  const t = Date.parse(raw);
  if (Number.isFinite(t)) return Math.min(Math.max(t - Date.now(), 0), 15000);
  return 1000;
}

async function fetchJson(url) {
  const cached = getCached(url);
  if (cached) {
    log(`缓存命中：${url}`);
    return cached;
  }

  let attempt = 0;
  for (;;) {
    attempt++;
    await throttle();
    log(`GET ${url}`);

    let res;
    try {
      res = await fetch(url, {
        method: "GET",
        headers: { "User-Agent": config.userAgent, Accept: "application/json" },
        redirect: "follow",
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch (err) {
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      if (isTimeout) {
        throw new Error(`请求 Minecraft Wiki 超时（超过 ${Math.round(config.timeoutMs / 1000)} 秒）：${url}`);
      }
      const cause = err?.cause?.code || err?.cause?.message || err?.message || String(err);
      throw new Error(`请求 Minecraft Wiki 失败（${cause}）。请检查网络连接后重试。`);
    }

    const status = res.status;
    if ((status === 429 || status === 502 || status === 503 || status === 504) && attempt === 1) {
      const waitMs = parseRetryAfter(res.headers.get("retry-after"));
      log(`上游返回 HTTP ${status}，${waitMs}ms 后重试一次：${url}`);
      try {
        await res.body?.cancel();
      } catch {
        /* 忽略取消响应体的错误 */
      }
      await sleep(waitMs);
      continue;
    }

    const contentType = res.headers.get("content-type") || "";
    const text = await res.text();

    if (!res.ok) {
      let detail = "";
      try {
        const j = JSON.parse(text);
        detail = j?.error?.info || j?.error?.message || j?.message || "";
      } catch {
        /* 不是 JSON，下面用文本兜底 */
      }
      if (!detail) {
        detail = text
          .replace(/<[^>]*>/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 200);
      }
      if (status === 403) {
        throw new UpstreamError(
          `Minecraft Wiki 返回 HTTP 403（可能被 Cloudflare 拦截${detail ? `：${detail}` : ""}）。` +
            `请用 --user-agent 或环境变量 MINECRAFT_WIKI_USER_AGENT 设置带联系方式的 User-Agent（例如 "MyBot/1.0 (you@example.com)"）。`,
          { status },
        );
      }
      throw new UpstreamError(`Minecraft Wiki 返回 HTTP ${status}${detail ? `：${detail}` : ""}`, { status });
    }

    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new UpstreamError(
        `Minecraft Wiki 返回了非 JSON 内容（HTTP ${status}，Content-Type: ${contentType || "未知"}）：${text.slice(0, 160)}`,
        { status },
      );
    }
    setCached(url, json);
    return json;
  }
}

async function mwQuery(lang, params) {
  const json = await fetchJson(buildApiUrl(lang, params));
  if (json && json.error) {
    const e = json.error;
    throw new UpstreamError(`MediaWiki API 错误（${e.code || "unknown"}）：${e.info || e.message || "未知错误"}`, { code: e.code });
  }
  return json;
}

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

function toolJson(payload) {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
}

function toolLang(args) {
  if (args.lang === undefined || args.lang === null || args.lang === "") return config.lang;
  return validateLang(args.lang);
}

function requireStringArg(args, name, { maxLen = 500 } = {}) {
  const v = args[name];
  if (typeof v !== "string" || !v.trim()) throw new Error(`${name} 必填，且必须是非空字符串`);
  const trimmed = v.trim();
  if (trimmed.length > maxLen) throw new Error(`${name} 过长（最多 ${maxLen} 字符）`);
  return trimmed;
}

function intArg(args, name, { min, max, def }) {
  const raw = args[name];
  if (raw === undefined || raw === null || raw === "") {
    if (def !== undefined) return def;
    throw new Error(`${name} 必填，且必须是 ${min}~${max} 的整数`);
  }
  if (typeof raw !== "number" && typeof raw !== "string") {
    throw new Error(`${name} 必须是 ${min}~${max} 的整数，收到：${JSON.stringify(raw)}`);
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} 必须是 ${min}~${max} 的整数，收到：${JSON.stringify(raw)}`);
  }
  return n;
}

function splitFragment(raw) {
  const i = raw.indexOf("#");
  if (i === -1) return { title: raw.trim(), fragment: null };
  return { title: raw.slice(0, i).trim(), fragment: raw.slice(i + 1).trim() || null };
}

function titleArg(args, name = "title") {
  const raw = requireStringArg(args, name, { maxLen: 300 });
  const { title, fragment } = splitFragment(raw);
  if (!title) throw new Error(`${name} 缺少页面标题`);
  return { title, fragment, raw };
}

function fragmentNote(fragment) {
  if (!fragment) return undefined;
  return `标题中的 #${fragment} 已忽略：本工具按整页标题查询；需要具体章节请先用 list_sections 查 index，再调用 get_page_source(section=index)。`;
}

function parseTitlesArg(raw, { max = MAX_TITLES_PER_CALL, name = "titles" } = {}) {
  let list;
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === "string") list = raw.split("|");
  else if (raw === undefined || raw === null) list = [];
  else throw new Error(`${name} 必须是字符串（多个标题用 | 分隔）或字符串数组`);

  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item !== "string") throw new Error(`${name} 的每一项都必须是字符串`);
    const t = item.trim();
    if (!t) continue;
    if (/[\r\n]/.test(t)) throw new Error("标题不能包含换行符");
    if (t.includes("|")) throw new Error(`标题不能包含 |：${t}`);
    if (t.length > 255) throw new Error(`标题过长（最多 255 字符）：${t.slice(0, 40)}…`);
    if (!seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  if (out.length === 0) throw new Error(`${name} 必填，且不能为空`);
  if (out.length > max) throw new Error(`一次最多查询 ${max} 个标题（收到 ${out.length} 个）`);
  return out;
}

function stripHtml(input) {
  const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return String(input ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code) => {
      if (code[0] === "#") {
        const cp = code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
          try {
            return String.fromCodePoint(cp);
          } catch {
            return m;
          }
        }
        return m;
      }
      const v = entities[code.toLowerCase()];
      return v !== undefined ? v : m;
    })
    .replace(/\s+/g, " ")
    .trim();
}

function sliceText(full, offset, maxChars) {
  const total = full.length;
  if (offset >= total) {
    return { total_chars: total, offset, returned_chars: 0, next_offset: null, text: "" };
  }
  const text = full.slice(offset, offset + maxChars);
  const end = offset + text.length;
  return { total_chars: total, offset, returned_chars: text.length, next_offset: end < total ? end : null, text };
}

// formatversion=2 下 query.pages 是数组；这里对对象形式也做兼容
function extractPages(q) {
  if (Array.isArray(q?.pages)) return q.pages;
  if (q?.pages && typeof q.pages === "object") return Object.values(q.pages);
  return [];
}

function firstPage(q) {
  return extractPages(q)[0] || null;
}

function redirectsOf(q) {
  const list = Array.isArray(q?.redirects) ? q.redirects : [];
  return list
    .filter((r) => r && typeof r.from === "string" && typeof r.to === "string")
    .map((r) => ({ from: r.from, to: r.to }));
}

// 按 normalized / redirects 链把请求标题解析为最终标题
function resolveTitle(requested, normalized, redirects) {
  let cur = requested;
  const norm = Array.isArray(normalized) ? normalized : [];
  const reds = Array.isArray(redirects) ? redirects : [];
  for (let i = 0; i < 6; i++) {
    const n = norm.find((x) => x && x.from === cur);
    if (n) {
      cur = n.to;
      continue;
    }
    const r = reds.find((x) => x && x.from === cur);
    if (r) {
      cur = r.to;
      continue;
    }
    break;
  }
  return cur;
}

function assertObjectArgs(args) {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("arguments 必须是对象");
  }
}

// ---------------------------------------------------------------------------
// 工具 1：search_wiki（全文搜索）
// ---------------------------------------------------------------------------

async function toolSearchWiki(args) {
  assertObjectArgs(args);
  const lang = toolLang(args);
  const query = requireStringArg(args, "query", { maxLen: 300 });
  const limit = intArg(args, "limit", { min: 1, max: 50, def: 10 });
  const offset = intArg(args, "offset", { min: 0, max: 100000, def: 0 });
  const namespace = intArg(args, "namespace", { min: 0, max: 100000, def: 0 });

  const json = await mwQuery(lang, {
    action: "query",
    list: "search",
    srsearch: query,
    srlimit: limit,
    sroffset: offset,
    srnamespace: namespace,
    srprop: "snippet|timestamp|size|wordcount",
    srinfo: "totalhits|suggestion",
  });
  const q = json.query || {};
  const search = Array.isArray(q.search) ? q.search : [];
  const info = q.searchinfo || {};
  const results = search.map((r) => ({
    title: r.title,
    pageid: r.pageid ?? null,
    size: r.size ?? null,
    word_count: r.wordcount ?? null,
    timestamp: r.timestamp ?? null,
    snippet: stripHtml(r.snippet),
    url: pageUrl(lang, r.title),
  }));
  const nextOffset = json.continue && json.continue.sroffset !== undefined ? Number(json.continue.sroffset) : null;

  const payload = {
    lang,
    query,
    namespace,
    total_hits: info.totalhits ?? null,
    count: results.length,
    offset,
    next_offset: results.length > 0 && Number.isInteger(nextOffset) ? nextOffset : null,
    results,
  };
  if (info.suggestion) payload.suggestion = info.suggestion;
  if (results.length === 0) {
    payload.hint =
      "没有搜到结果：换更短或更常见的关键词，或用 suggest_titles 看标题补全；中文内容请传 lang=\"zh\"。offset 过大时也可以把 offset 归零重试。";
  } else if (payload.next_offset !== null) {
    payload.hint = "snippet 已去掉 HTML 高亮标签；读正文用 get_page_summary 或 get_page_text；下一页把 offset 设为 next_offset。";
  } else {
    payload.hint = "读正文用 get_page_summary（摘要）或 get_page_text（全文）；需要信息框等原始数据用 get_page_source。";
  }
  return toolJson(payload);
}

// ---------------------------------------------------------------------------
// 工具 2：suggest_titles（opensearch 标题补全）
// ---------------------------------------------------------------------------

async function toolSuggestTitles(args) {
  assertObjectArgs(args);
  const lang = toolLang(args);
  const query = requireStringArg(args, "query", { maxLen: 200 });
  const limit = intArg(args, "limit", { min: 1, max: 50, def: 10 });

  const url = buildApiUrl(
    lang,
    { action: "opensearch", search: query, limit, namespace: 0, redirects: "resolve" },
    { formatversion: false },
  );
  const arr = await fetchJson(url);
  if (!Array.isArray(arr)) throw new UpstreamError("opensearch 响应格式异常（预期数组）");
  const titles = Array.isArray(arr[1]) ? arr[1] : [];
  const descs = Array.isArray(arr[2]) ? arr[2] : [];
  const urls = Array.isArray(arr[3]) ? arr[3] : [];
  const suggestions = titles.map((t, i) => ({
    title: t,
    description: descs[i] ?? "",
    url: urls[i] || pageUrl(lang, t),
  }));

  return toolJson({
    lang,
    query,
    count: suggestions.length,
    suggestions,
    hint:
      suggestions.length > 0
        ? "拿到准确标题后，用 get_page_summary 看摘要，或 get_page_text 读全文。"
        : "没有匹配的标题补全：换个开头再试，或改用 search_wiki 全文搜索。",
  });
}

// ---------------------------------------------------------------------------
// 工具 3：get_page_summary（开头摘要）
// ---------------------------------------------------------------------------

async function toolGetPageSummary(args) {
  assertObjectArgs(args);
  const lang = toolLang(args);
  const { title, fragment, raw } = titleArg(args);
  const sentences = intArg(args, "sentences", { min: 1, max: 10, def: null });
  const maxChars = intArg(args, "max_chars", { min: 50, max: 20000, def: 4000 });

  const params = {
    action: "query",
    titles: title,
    prop: "extracts|pageimages",
    exintro: 1,
    explaintext: 1,
    exlimit: 1,
    redirects: 1,
    piprop: "thumbnail|name",
    pithumbsize: 240,
  };
  if (sentences !== null) params.exsentences = sentences;

  const json = await mwQuery(lang, params);
  const q = json.query || {};
  const page = firstPage(q);
  if (!page) throw new UpstreamError("query 响应里没有 pages");
  const redirects = redirectsOf(q);

  if (page.missing) {
    const payload = {
      lang,
      found: false,
      title: page.title || title,
      hint: "页面不存在。请先用 search_wiki 或 suggest_titles 找准确标题；中文内容请传 lang=\"zh\"。",
    };
    if (redirects.length) payload.redirects = redirects;
    const fn = fragmentNote(fragment);
    if (fn) payload.fragment_note = fn;
    return toolJson(payload);
  }

  const fullSummary = typeof page.extract === "string" ? page.extract.trim() : "";
  const truncated = fullSummary.length > maxChars;
  const summary = truncated ? fullSummary.slice(0, maxChars) : fullSummary;

  const payload = {
    lang,
    found: true,
    title: page.title,
    pageid: page.pageid ?? null,
    url: pageUrl(lang, page.title),
    summary,
    chars: summary.length,
    truncated,
  };
  if (summary.length < fullSummary.length) payload.total_chars = fullSummary.length;
  if (raw !== page.title) payload.requested_title = raw;
  if (redirects.length) payload.redirects = redirects;
  if (page.thumbnail?.source) payload.thumbnail = page.thumbnail.source;
  if (page.pageimage) payload.pageimage = page.pageimage;
  const fn = fragmentNote(fragment);
  if (fn) payload.fragment_note = fn;

  if (!fullSummary) {
    payload.hint = "该页没有纯文本摘要（可能是消歧义页、重定向，或主要由模板/表格构成）；可改用 get_page_source 读取 wikitext，或 list_sections 查看目录。";
  } else if (truncated) {
    payload.hint = "摘要被 max_chars 截断：调大 max_chars，或用 get_page_text 分页读取全文。";
  } else {
    payload.hint = "需要完整正文用 get_page_text（分页返回）；需要信息框/合成表等原始数据用 get_page_source。";
  }
  return toolJson(payload);
}

// ---------------------------------------------------------------------------
// 工具 4：get_page_text（全文纯文本，分页）
// ---------------------------------------------------------------------------

async function toolGetPageText(args) {
  assertObjectArgs(args);
  const lang = toolLang(args);
  const { title, fragment, raw } = titleArg(args);
  const offset = intArg(args, "offset", { min: 0, max: 10000000, def: 0 });
  const maxChars = intArg(args, "max_chars", { min: 100, max: 50000, def: 8000 });

  const json = await mwQuery(lang, {
    action: "query",
    titles: title,
    prop: "extracts",
    explaintext: 1,
    exlimit: 1,
    redirects: 1,
  });
  const q = json.query || {};
  const page = firstPage(q);
  if (!page) throw new UpstreamError("query 响应里没有 pages");
  const redirects = redirectsOf(q);

  if (page.missing) {
    const payload = {
      lang,
      found: false,
      title: page.title || title,
      hint: "页面不存在。请先用 search_wiki 或 suggest_titles 找准确标题；中文内容请传 lang=\"zh\"。",
    };
    if (redirects.length) payload.redirects = redirects;
    const fn = fragmentNote(fragment);
    if (fn) payload.fragment_note = fn;
    return toolJson(payload);
  }

  const full = typeof page.extract === "string" ? page.extract : "";
  const slice = sliceText(full, offset, maxChars);

  const payload = {
    lang,
    found: true,
    title: page.title,
    pageid: page.pageid ?? null,
    url: pageUrl(lang, page.title),
    total_chars: slice.total_chars,
    offset: slice.offset,
    returned_chars: slice.returned_chars,
    next_offset: slice.next_offset,
    truncated: slice.next_offset !== null,
    text: slice.text,
  };
  if (raw !== page.title) payload.requested_title = raw;
  if (redirects.length) payload.redirects = redirects;
  const fn = fragmentNote(fragment);
  if (fn) payload.fragment_note = fn;

  if (!full) {
    payload.hint = "该页的纯文本提取为空（页面可能主要由模板、表格或重定向构成）；可改用 get_page_source 读取 wikitext，或用 list_sections 查看目录。";
  } else if (slice.next_offset !== null) {
    payload.hint = `正文还有后续：把 offset 设为 next_offset（${slice.next_offset}）继续读取；每次最多 max_chars 字符（当前 ${maxChars}）。`;
  } else if (slice.offset >= slice.total_chars && slice.offset > 0) {
    payload.hint = "offset 已超出正文长度（total_chars），本次没有内容；请把 offset 调回 0~total_chars 之间。";
  } else if (slice.offset > 0) {
    payload.hint = "已读到正文末尾。";
  } else {
    payload.hint = "全文已完整返回；需要原始 wikitext（信息框、合成表模板等）可用 get_page_source。";
  }
  return toolJson(payload);
}

// ---------------------------------------------------------------------------
// 工具 5：get_page_source（wikitext 源码，可按节/分页）
// ---------------------------------------------------------------------------

async function toolGetPageSource(args) {
  assertObjectArgs(args);
  const lang = toolLang(args);
  const { title, fragment, raw } = titleArg(args);
  const section = intArg(args, "section", { min: 0, max: 100000, def: null });
  const offset = intArg(args, "offset", { min: 0, max: 10000000, def: 0 });
  const maxChars = intArg(args, "max_chars", { min: 100, max: 50000, def: 8000 });

  const params = { action: "parse", page: title, prop: "wikitext", redirects: 1 };
  if (section !== null) params.section = section;

  let json;
  try {
    json = await mwQuery(lang, params);
  } catch (err) {
    if (err instanceof UpstreamError && err.code === "missingtitle") {
      const payload = {
        lang,
        found: false,
        title,
        hint: "页面不存在。请先用 search_wiki 或 suggest_titles 找准确标题；中文内容请传 lang=\"zh\"。",
      };
      const fn = fragmentNote(fragment);
      if (fn) payload.fragment_note = fn;
      return toolJson(payload);
    }
    throw err;
  }

  const p = json.parse;
  if (!p || typeof p !== "object") throw new UpstreamError("parse 响应格式异常（缺少 parse 字段）");
  const wikitext = typeof p.wikitext === "string" ? p.wikitext : "";
  const slice = sliceText(wikitext, offset, maxChars);
  const pageTitle = p.title || title;

  const payload = {
    lang,
    found: true,
    title: pageTitle,
    pageid: p.pageid ?? null,
    url: pageUrl(lang, pageTitle),
  };
  if (section !== null) payload.section = section;
  if (raw !== pageTitle) payload.requested_title = raw;
  if (Array.isArray(p.redirects) && p.redirects.length) {
    const reds = p.redirects
      .filter((r) => r && typeof r.from === "string" && typeof r.to === "string")
      .map((r) => ({ from: r.from, to: r.to }));
    if (reds.length) payload.redirects = reds;
  }
  Object.assign(payload, {
    total_chars: slice.total_chars,
    offset: slice.offset,
    returned_chars: slice.returned_chars,
    next_offset: slice.next_offset,
    truncated: slice.next_offset !== null,
    wikitext: slice.text,
  });
  const fn = fragmentNote(fragment);
  if (fn) payload.fragment_note = fn;

  if (section !== null && section > 0 && !wikitext) {
    payload.hint = `第 ${section} 节没有内容或 section 编号不存在；先用 list_sections 查看可用的 index。`;
  } else if (slice.next_offset !== null) {
    payload.hint = `wikitext 还有后续：把 offset 设为 next_offset（${slice.next_offset}）继续读取；每次最多 max_chars 字符（当前 ${maxChars}）。`;
  } else if (section !== null) {
    payload.hint = "已返回该节的 wikitext；整页源码请去掉 section 参数重新调用。";
  } else {
    payload.hint = "这是整页 wikitext；长页面可先用 list_sections 查目录，再用 section=<index> 只取某一节。";
  }
  return toolJson(payload);
}

// ---------------------------------------------------------------------------
// 工具 6：get_page_info（页面元数据与最近修订）
// ---------------------------------------------------------------------------

function mapPageInfo(page, requested, lang) {
  const item = {
    title: page.title,
    pageid: page.pageid ?? null,
    ns: page.ns ?? null,
    exists: page.missing !== true,
    url: page.missing === true ? null : pageUrl(lang, page.title),
  };
  if (requested && requested !== page.title) item.requested = requested;
  if (page.missing === true) return item;

  item.content_model = page.contentmodel ?? null;
  item.language = page.pagelanguage ?? null;
  item.length = page.length ?? null;
  item.touched = page.touched ?? null;
  item.pageimage = page.pageimage ?? null;
  if (page.thumbnail?.source) item.thumbnail = page.thumbnail.source;

  const rev = Array.isArray(page.revisions) ? page.revisions[0] : null;
  if (rev) {
    item.last_revision = {
      revid: rev.revid ?? null,
      parentid: rev.parentid ?? null,
      user: rev.user ?? null,
      timestamp: rev.timestamp ?? null,
      size: rev.size ?? null,
      comment: rev.comment ?? null,
    };
  }
  return item;
}

async function toolGetPageInfo(args) {
  assertObjectArgs(args);
  const lang = toolLang(args);
  const rawTitles = parseTitlesArg(args.titles ?? args.title, { max: MAX_TITLES_PER_CALL, name: "titles" });

  const json = await mwQuery(lang, {
    action: "query",
    titles: rawTitles.join("|"),
    prop: "info|revisions|pageimages",
    rvprop: "ids|timestamp|user|comment|size",
    piprop: "thumbnail|name",
    pithumbsize: 240,
    redirects: 1,
  });
  const q = json.query || {};
  const pages = extractPages(q);
  const byTitle = new Map(pages.map((p) => [p.title, p]));
  const redirects = redirectsOf(q);
  const normalized = Array.isArray(q.normalized) ? q.normalized : [];

  const items = [];
  const used = new Set();
  for (const req of rawTitles) {
    const resolved = resolveTitle(req, normalized, redirects);
    const page = byTitle.get(resolved) || byTitle.get(req);
    if (page && !used.has(page)) {
      used.add(page);
      items.push(mapPageInfo(page, req, lang));
    }
  }
  for (const page of pages) {
    if (!used.has(page)) items.push(mapPageInfo(page, null, lang));
  }

  const payload = {
    lang,
    requested: rawTitles,
    count: items.length,
    found_count: items.filter((x) => x.exists).length,
    pages: items,
  };
  if (redirects.length) payload.redirects = redirects;

  const missing = items.filter((x) => !x.exists).map((x) => x.title);
  if (missing.length) {
    payload.missing = missing;
    payload.hint = `以下页面不存在：${missing.join("、")}。请先用 search_wiki 或 suggest_titles 确认标题。`;
  } else {
    payload.hint = "这是页面元数据与最近 1 次修订；读正文用 get_page_summary 或 get_page_text，原始源码用 get_page_source。";
  }
  return toolJson(payload);
}

// ---------------------------------------------------------------------------
// 工具 7：list_sections（页面目录 / 章节索引）
// ---------------------------------------------------------------------------

async function toolListSections(args) {
  assertObjectArgs(args);
  const lang = toolLang(args);
  const { title, fragment, raw } = titleArg(args);

  let json;
  try {
    json = await mwQuery(lang, { action: "parse", page: title, prop: "tocdata", redirects: 1 });
  } catch (err) {
    if (err instanceof UpstreamError && err.code === "missingtitle") {
      const payload = {
        lang,
        found: false,
        title,
        hint: "页面不存在。请先用 search_wiki 或 suggest_titles 找准确标题；中文内容请传 lang=\"zh\"。",
      };
      const fn = fragmentNote(fragment);
      if (fn) payload.fragment_note = fn;
      return toolJson(payload);
    }
    throw err;
  }

  const p = json.parse || {};
  const pageTitle = p.title || title;
  const rawSections = Array.isArray(p.tocdata?.sections) ? p.tocdata.sections : [];
  const sections = rawSections.map((s) => {
    const idx = Number(s.index);
    return {
      index: Number.isFinite(idx) ? idx : s.index,
      number: s.number ?? "",
      level: s.tocLevel ?? s.hLevel ?? 1,
      heading: s.line ?? "",
      anchor: s.anchor ?? null,
    };
  });

  const payload = {
    lang,
    found: true,
    title: pageTitle,
    pageid: p.pageid ?? null,
    url: pageUrl(lang, pageTitle),
    count: sections.length,
    sections,
  };
  if (raw !== pageTitle) payload.requested_title = raw;
  const fn = fragmentNote(fragment);
  if (fn) payload.fragment_note = fn;
  payload.hint =
    sections.length > 0
      ? "把某节的 index 传给 get_page_source(section=index) 可只取该节的 wikitext；level=1 对应 == 标题，level=2 对应 ===。"
      : "该页没有目录（没有章节标题）。直接用 get_page_text 或 get_page_source 取全文。";
  return toolJson(payload);
}

// ---------------------------------------------------------------------------
// 工具 8：list_category_members（分类成员）
// ---------------------------------------------------------------------------

async function toolListCategoryMembers(args) {
  assertObjectArgs(args);
  const lang = toolLang(args);
  let category = requireStringArg(args, "category", { maxLen: 255 });
  if (!category.includes(":")) category = `Category:${category}`;
  const limit = intArg(args, "limit", { min: 1, max: 200, def: 20 });
  const namespace = intArg(args, "namespace", { min: 0, max: 100000, def: 0 });
  const token =
    args.continue_token === undefined || args.continue_token === null || args.continue_token === ""
      ? null
      : String(args.continue_token).slice(0, 500);

  const params = {
    action: "query",
    list: "categorymembers",
    cmtitle: category,
    cmlimit: limit,
    cmnamespace: namespace,
    cmprop: "ids|title|type",
  };
  if (token) params.cmcontinue = token;

  const json = await mwQuery(lang, params);
  const members = Array.isArray(json.query?.categorymembers) ? json.query.categorymembers : [];
  const out = members.map((m) => ({
    title: m.title,
    pageid: m.pageid ?? null,
    ns: m.ns ?? null,
    type: m.type ?? null,
    url: pageUrl(lang, m.title),
  }));
  const next = json.continue?.cmcontinue ?? null;

  const payload = {
    lang,
    category,
    namespace,
    count: out.length,
    members: out,
    next_continue: next,
  };
  if (next) {
    payload.hint = "还有下一页：把 next_continue 作为 continue_token 传入继续读取。";
  } else if (out.length === 0) {
    payload.hint =
      "分类下没有成员：确认分类名（英文站常见如 Blocks、Items、Mobs、Biomes、Entities）以及 lang；子分类需要 namespace=14。";
  } else {
    payload.hint = "已到最后一页。可以用 get_page_summary / get_page_text 读取其中某个页面。";
  }
  return toolJson(payload);
}

// ---------------------------------------------------------------------------
// 工具 9：get_random_page（随机页面）
// ---------------------------------------------------------------------------

async function toolGetRandomPage(args) {
  assertObjectArgs(args);
  const lang = toolLang(args);
  const count = intArg(args, "count", { min: 1, max: 10, def: 1 });
  const namespace = intArg(args, "namespace", { min: 0, max: 100000, def: 0 });

  const json = await mwQuery(lang, {
    action: "query",
    list: "random",
    rnnamespace: namespace,
    rnlimit: count,
  });
  const items = Array.isArray(json.query?.random) ? json.query.random : [];
  const pages = items.map((r) => ({
    title: r.title,
    pageid: r.id ?? r.pageid ?? null,
    ns: r.ns ?? null,
    url: pageUrl(lang, r.title),
  }));

  return toolJson({
    lang,
    count: pages.length,
    pages,
    hint: pages.length > 0 ? "拿到随机页面后可用 get_page_summary 或 get_page_text 读取。" : "没有返回随机页面，请稍后再试。",
  });
}

// ---------------------------------------------------------------------------
// 工具 10：list_recent_changes（最近更改）
// ---------------------------------------------------------------------------

const RECENT_CHANGE_TYPES = new Set(["edit", "new", "log", "external"]);

async function toolListRecentChanges(args) {
  assertObjectArgs(args);
  const lang = toolLang(args);
  const limit = intArg(args, "limit", { min: 1, max: 50, def: 10 });
  const namespace = intArg(args, "namespace", { min: 0, max: 100000, def: 0 });
  const typeRaw =
    args.type === undefined || args.type === null || args.type === "" ? "edit|new" : String(args.type);
  const types = typeRaw
    .split(/[|,]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (types.length === 0 || types.some((t) => !RECENT_CHANGE_TYPES.has(t))) {
    throw new Error(`type 只能取 ${[...RECENT_CHANGE_TYPES].join("、")}（多个用 | 或逗号分隔，默认 edit|new），收到：${JSON.stringify(typeRaw)}`);
  }
  const token =
    args.continue_token === undefined || args.continue_token === null || args.continue_token === ""
      ? null
      : String(args.continue_token).slice(0, 500);

  const params = {
    action: "query",
    list: "recentchanges",
    rcnamespace: namespace,
    rclimit: limit,
    rctype: [...new Set(types)].join("|"),
    rcprop: "title|timestamp|ids|sizes|user|comment",
  };
  if (args.start !== undefined && args.start !== null && args.start !== "") params.rcstart = String(args.start);
  if (args.end !== undefined && args.end !== null && args.end !== "") params.rcend = String(args.end);
  if (token) params.rccontinue = token;

  const json = await mwQuery(lang, params);
  const list = Array.isArray(json.query?.recentchanges) ? json.query.recentchanges : [];
  const changes = list.map((c) => {
    const oldlen = c.oldlen ?? null;
    const newlen = c.newlen ?? null;
    const title = c.title;
    return {
      type: c.type ?? null,
      title,
      pageid: c.pageid ?? null,
      revid: c.revid ?? null,
      old_revid: c.old_revid ?? null,
      user: c.user ?? null,
      timestamp: c.timestamp ?? null,
      old_size: oldlen,
      new_size: newlen,
      size_diff: oldlen !== null && newlen !== null ? newlen - oldlen : null,
      comment: c.comment ?? "",
      url: title && !String(title).includes(":") ? pageUrl(lang, title) : null,
    };
  });
  const next = json.continue?.rccontinue ?? null;

  const payload = { lang, namespace, types: [...new Set(types)], count: changes.length, changes, next_continue: next };
  if (next) {
    payload.hint = "还有下一页：把 next_continue 作为 continue_token 传入继续读取。";
  } else if (changes.length === 0) {
    payload.hint = "这个时间范围内没有更改；可以放宽 start/end（ISO 时间，如 2026-12-26T00:00:00Z）或稍后再试。";
  } else {
    payload.hint = "按时间倒序（最新在前）；可以用 get_page_info 看某页详情，或 get_page_source 看源码。";
  }
  return toolJson(payload);
}

// ---------------------------------------------------------------------------
// 工具定义（tools/list）
// ---------------------------------------------------------------------------

const LANG_SCHEMA = { type: "string", description: LANG_DESC };

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const TOOL_DEFINITIONS = [
  {
    name: "search_wiki",
    title: "搜索 Minecraft Wiki",
    description:
      "全文搜索 Minecraft Wiki 页面（MediaWiki API：action=query&list=search）。" +
      "返回标题、pageid、字数、时间戳和去掉 HTML 标签的 snippet（匹配片段），并给出 total_hits 与下一页 offset。" +
      "不确定页面标题时优先用本工具；标题补全可用 suggest_titles。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜索关键词（必填），中文/英文均可" },
        lang: LANG_SCHEMA,
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10, description: "每页条数 1~50（默认 10）" },
        offset: { type: "integer", minimum: 0, default: 0, description: "结果偏移（默认 0）；下一页把上次返回的 next_offset 填到这里" },
        namespace: { type: "integer", minimum: 0, default: 0, description: "命名空间编号（默认 0=主条目；10=Template，14=Category）" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { title: "搜索 Minecraft Wiki", ...READ_ONLY_ANNOTATIONS },
  },
  {
    name: "suggest_titles",
    title: "标题自动补全",
    description:
      "按输入前缀返回 Minecraft Wiki 的候选页面标题（opensearch），适合把用户口语或半截名字补成准确标题，再调用 get_page_summary / get_page_text。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "标题开头或关键词（必填）" },
        lang: LANG_SCHEMA,
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10, description: "最多返回几个候选（默认 10）" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { title: "标题自动补全", ...READ_ONLY_ANNOTATIONS },
  },
  {
    name: "get_page_summary",
    title: "读取页面摘要",
    description:
      "读取 Minecraft Wiki 页面的开头摘要（TextExtracts：exintro + explaintext 纯文本），并附带页面缩略图、pageid 和链接。" +
      "标题自动处理重定向（redirects=1）；页面不存在时返回 found:false。" +
      "可用 sentences 限制句数、max_chars 限制长度；要整页正文请用 get_page_text。",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "页面标题（必填），如 Diamond、钻石；可带 #片段（会被忽略并提示）" },
        lang: LANG_SCHEMA,
        sentences: { type: "integer", minimum: 1, maximum: 10, description: "只返回开头几句（可选，1~10）" },
        max_chars: { type: "integer", minimum: 50, maximum: 20000, default: 4000, description: "摘要最多返回的字符数（默认 4000）" },
      },
      required: ["title"],
      additionalProperties: false,
    },
    annotations: { title: "读取页面摘要", ...READ_ONLY_ANNOTATIONS },
  },
  {
    name: "get_page_text",
    title: "读取页面全文（纯文本）",
    description:
      "读取 Minecraft Wiki 页面的纯文本正文（TextExtracts：explaintext，含 == 章节标题 == 行）。" +
      "长页面分页返回：响应里有 total_chars、next_offset、truncated，把 offset 设为 next_offset 可继续读下一页。" +
      "标题自动处理重定向；页面不存在时返回 found:false。",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "页面标题（必填）" },
        lang: LANG_SCHEMA,
        offset: { type: "integer", minimum: 0, default: 0, description: "从第几个字符开始读（默认 0；续读时填上次的 next_offset）" },
        max_chars: { type: "integer", minimum: 100, maximum: 50000, default: 8000, description: "本次最多返回的字符数（默认 8000）" },
      },
      required: ["title"],
      additionalProperties: false,
    },
    annotations: { title: "读取页面全文（纯文本）", ...READ_ONLY_ANNOTATIONS },
  },
  {
    name: "get_page_source",
    title: "读取页面 wikitext 源码",
    description:
      "读取 Minecraft Wiki 页面的原始 wikitext（MediaWiki action=parse&prop=wikitext），包含信息框、合成表等模板数据。" +
      "可传 section（来自 list_sections 的 index）只取某一节；长源码用 offset + next_offset 分页。" +
      "页面不存在时返回 found:false。",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "页面标题（必填）" },
        lang: LANG_SCHEMA,
        section: { type: "integer", minimum: 0, description: "只取某一节（list_sections 返回的 index；0 表示前言/整页首段）" },
        offset: { type: "integer", minimum: 0, default: 0, description: "从第几个字符开始读（默认 0）" },
        max_chars: { type: "integer", minimum: 100, maximum: 50000, default: 8000, description: "本次最多返回的字符数（默认 8000）" },
      },
      required: ["title"],
      additionalProperties: false,
    },
    annotations: { title: "读取页面 wikitext 源码", ...READ_ONLY_ANNOTATIONS },
  },
  {
    name: "get_page_info",
    title: "读取页面元数据",
    description:
      "查询一个或多个页面的元数据（action=query&prop=info|revisions|pageimages）：pageid、字节长度、最后修订（revid、作者、时间、编辑摘要）、" +
      "缩略图、页面语言等；支持用 | 或数组一次查最多 20 个标题，并返回重定向与缺失情况。",
    inputSchema: {
      type: "object",
      properties: {
        titles: {
          type: "string",
          description: "页面标题（必填或提供 title）：字符串可用 | 分隔多个（最多 20 个），也可直接传字符串数组",
        },
        title: { type: "string", description: "titles 的别名（只查单个页面时可代替 titles）" },
        lang: LANG_SCHEMA,
      },
      required: [],
      additionalProperties: false,
    },
    annotations: { title: "读取页面元数据", ...READ_ONLY_ANNOTATIONS },
  },
  {
    name: "list_sections",
    title: "读取页面目录（章节索引）",
    description:
      "读取 Minecraft Wiki 页面的目录结构（action=parse&prop=tocdata）：每节返回 index（编号）、number（如 1.2）、level（1 对应 == 标题）、heading（标题文字）和 anchor。" +
      "配合 get_page_source(section=index) 只读某一节，适合长页面。",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "页面标题（必填）" },
        lang: LANG_SCHEMA,
      },
      required: ["title"],
      additionalProperties: false,
    },
    annotations: { title: "读取页面目录（章节索引）", ...READ_ONLY_ANNOTATIONS },
  },
  {
    name: "list_category_members",
    title: "列出分类成员",
    description:
      "列出 Minecraft Wiki 某个分类下的页面（action=query&list=categorymembers），如 Blocks、Items、Mobs、Biomes、Entities。" +
      "category 可传 \"Blocks\"（自动补 Category: 前缀）或 \"Category:Blocks\"。分页用 next_continue → continue_token。",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", description: "分类名（必填），如 Blocks 或 Category:Blocks" },
        lang: LANG_SCHEMA,
        limit: { type: "integer", minimum: 1, maximum: 200, default: 20, description: "每页条数 1~200（默认 20）" },
        namespace: { type: "integer", minimum: 0, default: 0, description: "成员所在命名空间（默认 0=主条目；14=子分类；6=文件）" },
        continue_token: { type: "string", description: "上一页返回的 next_continue，原样传入读取下一页" },
      },
      required: ["category"],
      additionalProperties: false,
    },
    annotations: { title: "列出分类成员", ...READ_ONLY_ANNOTATIONS },
  },
  {
    name: "get_random_page",
    title: "随机页面",
    description: "随机取 1~10 个 Minecraft Wiki 页面标题（action=query&list=random），可用于随机探索或抽题。",
    inputSchema: {
      type: "object",
      properties: {
        lang: LANG_SCHEMA,
        count: { type: "integer", minimum: 1, maximum: 10, default: 1, description: "返回几个随机页面（1~10，默认 1）" },
        namespace: { type: "integer", minimum: 0, default: 0, description: "命名空间（默认 0=主条目）" },
      },
      required: [],
      additionalProperties: false,
    },
    annotations: { title: "随机页面", ...READ_ONLY_ANNOTATIONS, idempotentHint: false },
  },
  {
    name: "list_recent_changes",
    title: "最近更改",
    description:
      "列出 Minecraft Wiki 的最近更改（action=query&list=recentchanges），按时间倒序；返回标题、修订号、用户、时间、字节增减和编辑摘要。" +
      "支持 namespace、type（edit|new|log|external，默认 edit|new）和时间范围 start/end（ISO 时间）；分页用 next_continue → continue_token。",
    inputSchema: {
      type: "object",
      properties: {
        lang: LANG_SCHEMA,
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10, description: "条数 1~50（默认 10）" },
        namespace: { type: "integer", minimum: 0, default: 0, description: "命名空间（默认 0=主条目）" },
        type: { type: "string", description: "更改类型：edit、new、log、external 中的一个或多个（| 或逗号分隔），默认 edit|new" },
        start: { type: "string", description: "起始时间（可选，ISO 如 2026-12-26T00:00:00Z，对应 rcstart）" },
        end: { type: "string", description: "结束时间（可选，ISO 如 2026-12-26T12:00:00Z，对应 rcend）" },
        continue_token: { type: "string", description: "上一页返回的 next_continue，原样传入读取下一页" },
      },
      required: [],
      additionalProperties: false,
    },
    annotations: { title: "最近更改", ...READ_ONLY_ANNOTATIONS },
  },
];

const TOOL_HANDLERS = {
  search_wiki: toolSearchWiki,
  suggest_titles: toolSuggestTitles,
  get_page_summary: toolGetPageSummary,
  get_page_text: toolGetPageText,
  get_page_source: toolGetPageSource,
  get_page_info: toolGetPageInfo,
  list_sections: toolListSections,
  list_category_members: toolListCategoryMembers,
  get_random_page: toolGetRandomPage,
  list_recent_changes: toolListRecentChanges,
};

// ---------------------------------------------------------------------------
// MCP / JSON-RPC 2.0 协议层（stdio，按行分隔 JSON）
// ---------------------------------------------------------------------------

function writeMessage(message) {
  if (process.stdout.destroyed || process.stdout.writableEnded) return;
  try {
    process.stdout.write(JSON.stringify(message) + "\n");
  } catch (err) {
    log(`写入 stdout 失败：${err?.message || err}`);
  }
}

function ok(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function errResponse(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

async function handleToolsCall(id, params) {
  const name = params?.name;
  const rawArgs = params?.arguments;
  const args = rawArgs === undefined || rawArgs === null ? {} : rawArgs;
  if (typeof name !== "string" || !Object.prototype.hasOwnProperty.call(TOOL_HANDLERS, name)) {
    return errResponse(id, -32602, `未知的工具：${name}`);
  }
  if (typeof args !== "object" || Array.isArray(args)) {
    return errResponse(id, -32602, "tools/call 的 arguments 必须是对象");
  }
  try {
    const result = await TOOL_HANDLERS[name](args);
    return ok(id, result);
  } catch (err) {
    const message = err?.message || String(err);
    log(`工具 ${name} 执行失败：${message}`);
    return ok(id, {
      content: [{ type: "text", text: `工具 ${name} 执行失败：${message}` }],
      isError: true,
    });
  }
}

async function handleSingleMessage(msg) {
  if (msg === null || typeof msg !== "object" || Array.isArray(msg)) {
    return errResponse(null, -32600, "Invalid Request");
  }
  const { id, method } = msg;
  const isNotification = id === undefined || id === null;

  if (typeof method !== "string" || method === "") {
    if (isNotification && !("error" in msg) && !("result" in msg)) return null;
    if ("result" in msg || "error" in msg) return null; // 客户端对服务器请求的响应（本服务器不发起请求）
    return errResponse(null, -32600, "Invalid Request：缺少 method");
  }

  // 通知（没有 id）无需响应：notifications/initialized、notifications/cancelled 等
  if (isNotification) return null;

  try {
    switch (method) {
      case "initialize": {
        const requested = msg.params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL_VERSION;
        return ok(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: VERSION },
          instructions: INSTRUCTIONS,
        });
      }
      case "ping":
        return ok(id, {});
      case "tools/list":
        return ok(id, { tools: TOOL_DEFINITIONS });
      case "tools/call":
        return await handleToolsCall(id, msg.params);
      case "resources/list":
        return ok(id, { resources: [] });
      case "resources/templates/list":
        return ok(id, { resourceTemplates: [] });
      case "prompts/list":
        return ok(id, { prompts: [] });
      case "logging/setLevel":
        return ok(id, {});
      default:
        return errResponse(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    log(`处理 ${method} 时出现内部错误：${err?.stack || err}`);
    return errResponse(id, -32603, `Internal error: ${err?.message || String(err)}`);
  }
}

async function handleLine(line) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    writeMessage(errResponse(null, -32700, "Parse error"));
    return;
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      writeMessage(errResponse(null, -32600, "Invalid Request"));
      return;
    }
    const responses = (await Promise.all(parsed.map((m) => handleSingleMessage(m)))).filter(Boolean);
    if (responses.length > 0) writeMessage(responses);
    return;
  }

  const response = await handleSingleMessage(parsed);
  if (response) writeMessage(response);
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------

function startStdioLoop() {
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, idx).replace(/\r$/, "").trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      handleLine(line).catch((err) => {
        log(`处理消息时出错：${err?.stack || err}`);
      });
    }
  });
  // stdin 关闭后不强制退出：等在途请求处理完、响应写完后事件循环自然清空退出
  process.stdin.on("end", () => {
    const rest = buffer.trim();
    buffer = "";
    if (rest) {
      handleLine(rest).catch((err) => log(`处理消息时出错：${err?.stack || err}`));
    }
  });
  process.stdin.on("error", (err) => {
    log(`stdin 出错：${err?.message || err}`);
  });
  process.stdout.on("error", (err) => {
    if (err?.code === "EPIPE") process.exit(0);
    log(`stdout 出错：${err?.message || err}`);
  });
  process.on("SIGINT", () => process.exit(0));
  process.on("SIGTERM", () => process.exit(0));
  process.on("uncaughtException", (err) => {
    log(`未捕获异常：${err?.stack || err}`);
  });
  process.on("unhandledRejection", (err) => {
    log(`未处理的 Promise 拒绝：${err?.stack || err}`);
  });
}

function main() {
  let resolved;
  try {
    resolved = loadConfig(process.argv.slice(2));
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`[${SERVER_NAME}] 错误：${err.message}\n\n${buildHelpText()}\n`);
      process.exit(2);
    }
    throw err;
  }

  if (resolved.help) {
    process.stdout.write(buildHelpText() + "\n");
    process.exit(0);
  }
  if (resolved.version) {
    process.stdout.write(`${SERVER_NAME} ${VERSION}\n`);
    process.exit(0);
  }

  config = resolved;
  log(
    `启动 v${VERSION}：lang=${config.lang}，baseUrl=${config.baseUrl || "(官方站点)"}，timeout=${config.timeoutMs}ms，` +
      `minInterval=${config.minIntervalMs}ms，cacheTtl=${config.cacheTtlMs}ms，userAgent=${config.userAgent}`,
  );
  startStdioLoop();
}

main();
