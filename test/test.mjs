// minecraft-wiki-mcp 集成测试：本地 mock 上游 + 真实 stdio 驱动 server.mjs
// 运行：node test/test.mjs
import http from "node:http";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(__dirname, "..", "server.mjs");

// ---------------------------------------------------------------------------
// 测试数据与 mock 上游（模拟 MediaWiki API，formatversion=2）
// ---------------------------------------------------------------------------

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const FULL_TEXT_PAGE = Array.from({ length: 250 }, (_, i) => ALPHABET[i % 26]).join("");
const DIAMOND_WIKITEXT = "{{Infobox item\n| name = Diamond\n}}\n" + "== Obtaining ==\nDiamond ore can be mined. ".repeat(16);
const DEFAULT_UA = "MinecraftWikiMCP/1.0.0 (MCP stdio server; set --user-agent with your contact)";

const requests = [];
const counters = new Map();

function bump(key) {
  const n = (counters.get(key) || 0) + 1;
  counters.set(key, n);
  return n;
}

function sendJson(res, status, obj, headers = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body), ...headers });
  res.end(body);
}

function sendText(res, status, text, contentType = "text/html; charset=utf-8") {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, { "Content-Type": contentType, "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

function extractPage(extract) {
  return {
    pageid: 31051,
    ns: 0,
    title: "Diamond",
    extract,
    pageimage: "Diamond_JE3_BE3.png",
    thumbnail: {
      source: "https://minecraft.wiki/images/thumb/Diamond_JE3_BE3.png/240px-Diamond_JE3_BE3.png",
      width: 240,
      height: 240,
    },
  };
}

function makeInfoPage(title) {
  if (title === "Creeper") {
    return {
      pageid: 628,
      ns: 0,
      title: "Creeper",
      contentmodel: "wikitext",
      pagelanguage: "en",
      touched: "2026-12-23T13:56:45Z",
      lastrevid: 3937781,
      length: 40723,
      pageimage: "Creeper_JE3_BE1.png",
      thumbnail: { source: "https://minecraft.wiki/images/thumb/Creeper.png/240px-Creeper.png", width: 240, height: 490 },
      revisions: [
        {
          revid: 3937781,
          parentid: 3933898,
          user: "LowerDecks",
          timestamp: "2026-12-10T11:17:21Z",
          size: 40723,
          comment: "Improved readability",
        },
      ],
    };
  }
  return {
    pageid: 31051,
    ns: 0,
    title: "Diamond",
    contentmodel: "wikitext",
    pagelanguage: "en",
    touched: "2026-12-24T17:02:19Z",
    lastrevid: 3918090,
    length: 17751,
    pageimage: "Diamond_JE3_BE3.png",
    thumbnail: {
      source: "https://minecraft.wiki/images/thumb/Diamond_JE3_BE3.png/240px-Diamond_JE3_BE3.png",
      width: 240,
      height: 240,
    },
    revisions: [
      {
        revid: 3918090,
        parentid: 3918061,
        user: "Illusioner2520",
        timestamp: "2026-11-28T18:57:05Z",
        size: 17751,
        comment: "Undo revision",
      },
    ],
  };
}

const BLOCKS = [
  { pageid: 54229, ns: 0, title: "Acacia Leaves", type: "page" },
  { pageid: 359822, ns: 0, title: "Acacia Sapling", type: "page" },
  { pageid: 36917, ns: 0, title: "Activator Rail", type: "page" },
  { pageid: 414952, ns: 0, title: "Air", type: "page" },
  { pageid: 999001, ns: 0, title: "Allium", type: "page" },
];

const RECENT_CHANGES = [
  {
    type: "edit",
    ns: 0,
    title: "Elder Guardian",
    pageid: 57149,
    revid: 3960310,
    old_revid: 3935032,
    rcid: 2841614,
    user: "TempUser",
    oldlen: 25923,
    newlen: 25925,
    timestamp: "2026-12-26T02:00:46Z",
    comment: "Quick grammar rework.",
  },
  {
    type: "new",
    ns: 0,
    title: "Snowball Showdown",
    pageid: 451869,
    revid: 3960308,
    old_revid: 0,
    rcid: 2841612,
    user: "YoshiRulz",
    oldlen: 0,
    newlen: 18221,
    timestamp: "2026-12-26T01:59:37Z",
    comment: "Created page",
  },
];

function searchResponseFor(term, q, lang) {
  if (term === "nothing") {
    return { batchcomplete: true, query: { searchinfo: { totalhits: 0, suggestion: "something" }, search: [] } };
  }
  if (term === "钻石" && lang === "zh") {
    return {
      batchcomplete: true,
      query: {
        searchinfo: { totalhits: 1147 },
        search: [
          {
            ns: 0,
            title: "钻石",
            pageid: 10487,
            size: 16009,
            wordcount: 407,
            timestamp: "2026-10-18T02:58:44Z",
            snippet: '<span class="searchmatch">钻石</span>头盔、钻石胸甲',
          },
        ],
      },
    };
  }
  if (term === "retry429") {
    return {
      batchcomplete: true,
      query: {
        searchinfo: { totalhits: 1 },
        search: [{ ns: 0, title: "Retried Page", pageid: 4242, size: 100, wordcount: 10, timestamp: "2026-12-26T00:00:00Z", snippet: "ok" }],
      },
    };
  }
  if (Number(q.sroffset || 0) > 0) {
    return {
      batchcomplete: true,
      query: {
        searchinfo: { totalhits: 1697 },
        search: [{ ns: 0, title: "Armor", pageid: 691, size: 126286, wordcount: 5449, timestamp: "2026-12-23T15:15:50Z", snippet: 'Armor <span class="searchmatch">Diamond</span> Armor' }],
      },
    };
  }
  return {
    batchcomplete: true,
    continue: { sroffset: Number(q.sroffset || 0) + Number(q.srlimit || 10), continue: "-||" },
    query: {
      searchinfo: { totalhits: 1697, suggestion: "diamonds" },
      search: [
        {
          ns: 0,
          title: "Diamond",
          pageid: 31051,
          size: 17751,
          wordcount: 491,
          timestamp: "2026-11-28T18:57:05Z",
          snippet: '<span class="searchmatch">Diamond</span> &amp; &quot;ore&quot; <b>bold</b>',
        },
        {
          ns: 0,
          title: "Diamond Ore",
          pageid: 1219,
          size: 18849,
          wordcount: 400,
          timestamp: "2026-11-28T18:57:05Z",
          snippet: 'ore <span class="searchmatch">diamond</span>',
        },
      ],
    },
  };
}

const upstream = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const rec = {
    method: req.method,
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
    ua: req.headers["user-agent"] || "",
  };
  requests.push(rec);

  const seg = url.pathname.split("/").filter(Boolean); // ["<lang>", "api.php"]
  if (seg.length !== 2 || seg[1] !== "api.php") {
    return sendText(res, 404, "not found", "text/plain");
  }
  const lang = seg[0];
  const q = rec.query;

  // ---- 通用触发：UA 检查 ----
  if (!rec.ua) return sendText(res, 403, "<html><title>403</title><body>no user agent</body></html>");
  if (rec.ua.includes("BadUA")) return sendText(res, 403, "<html><title>403 Forbidden</title><body>Please wait... Cloudflare</body></html>");

  // ---- search 特殊触发 ----
  if (q.action === "query" && q.list === "search") {
    const term = q.srsearch || "";
    if (term === "retry429") {
      if (bump("retry429") === 1) {
        return sendJson(res, 429, { error: { code: "ratelimited", info: "Too many requests" } }, { "Retry-After": "0" });
      }
      return sendJson(res, 200, searchResponseFor(term, q, lang));
    }
    if (term === "always502") return sendText(res, 502, "<html>bad gateway</html>");
    if (term === "boom500") return sendJson(res, 500, { error: { info: "boom" } });
    if (term === "badjson") return sendText(res, 200, "<html>oops</html>");
    if (term === "slow") {
      const t = setTimeout(() => sendJson(res, 200, searchResponseFor("diamond", q, lang)), 2500);
      t.unref();
      return;
    }
    return sendJson(res, 200, searchResponseFor(term, q, lang));
  }

  // ---- opensearch ----
  if (q.action === "opensearch") {
    if (q.search === "none") return sendJson(res, 200, ["none", [], [], []]);
    return sendJson(res, 200, [
      q.search,
      ["Diamond", "Diamond Ore", "Diamond Chicken"],
      ["", "", ""],
      ["https://minecraft.wiki/w/Diamond", "https://minecraft.wiki/w/Diamond_Ore", "https://minecraft.wiki/w/Diamond_Chicken"],
    ]);
  }

  // ---- extracts（摘要 / 全文）----
  if (q.action === "query" && (q.prop || "").includes("extracts")) {
    const title = q.titles || "";
    const isIntro = q.exintro === "1";
    if (title === "Diamonds") {
      return sendJson(res, 200, {
        batchcomplete: true,
        query: { redirects: [{ from: "Diamonds", to: "Diamond" }], pages: [extractPage(isIntro ? "A diamond is a mineral. It is shiny and hard." : FULL_TEXT_PAGE)] },
      });
    }
    let page;
    if (title === "Diamond") page = extractPage(isIntro ? "A diamond is a mineral. It is shiny and hard." : FULL_TEXT_PAGE);
    else if (title === "钻石") page = { pageid: 10487, ns: 0, title: "钻石", extract: "钻石是一种稀有物品。" };
    else if (title === "LongSummary") page = { pageid: 77, ns: 0, title: "LongSummary", extract: isIntro ? "S".repeat(120) : "L".repeat(300) };
    else if (title === "EmptyPage") page = { pageid: 7, ns: 0, title: "EmptyPage", extract: "" };
    else page = { ns: 0, title, missing: true };
    return sendJson(res, 200, { batchcomplete: true, query: { pages: [page] } });
  }

  // ---- 页面元数据 ----
  if (q.action === "query" && (q.prop || "").includes("info")) {
    const titles = (q.titles || "").split("|").filter(Boolean);
    const pages = [];
    const redirects = [];
    for (const t of titles) {
      if (t === "Diamonds") {
        redirects.push({ from: "Diamonds", to: "Diamond" });
        pages.push(makeInfoPage("Diamond"));
      } else if (t === "Diamond" || t === "Creeper") pages.push(makeInfoPage(t));
      else pages.push({ ns: 0, title: t, missing: true });
    }
    pages.reverse(); // 故意打乱顺序，验证服务器按请求顺序整理
    const query = { pages };
    if (redirects.length) query.redirects = redirects;
    return sendJson(res, 200, { batchcomplete: true, query });
  }

  // ---- categorymembers ----
  if (q.action === "query" && q.list === "categorymembers") {
    if (q.cmtitle === "Category:Blocks") {
      if (q.cmcontinue === "page|414952|329") return sendJson(res, 200, { batchcomplete: true, query: { categorymembers: BLOCKS.slice(3) } });
      return sendJson(res, 200, { continue: { cmcontinue: "page|414952|329", continue: "-||" }, query: { categorymembers: BLOCKS.slice(0, 3) } });
    }
    return sendJson(res, 200, { batchcomplete: true, query: { categorymembers: [] } });
  }

  // ---- random ----
  if (q.action === "query" && q.list === "random") {
    const all = [
      { id: 353667, ns: 0, title: "Milk Arrow" },
      { id: 292565, ns: 0, title: "Terra Swoop Force" },
    ];
    return sendJson(res, 200, { batchcomplete: true, query: { random: all.slice(0, Number(q.rnlimit || 1)) } });
  }

  // ---- recentchanges ----
  if (q.action === "query" && q.list === "recentchanges") {
    if (q.rccontinue) {
      return sendJson(res, 200, {
        batchcomplete: true,
        query: { recentchanges: [{ ...RECENT_CHANGES[0], title: "Older Change", rcid: 2841600, timestamp: "2026-12-26T01:00:00Z" }] },
      });
    }
    return sendJson(res, 200, {
      continue: { rccontinue: "20261226015437|2841594", continue: "-||" },
      query: { recentchanges: RECENT_CHANGES.slice(0, Number(q.rclimit || 10)) },
    });
  }

  // ---- parse（tocdata / wikitext）----
  if (q.action === "parse") {
    const page = q.page || "";
    if (page === "NoSuchPageZzz") {
      return sendJson(res, 200, { error: { code: "missingtitle", info: "The page you specified doesn't exist." } });
    }
    const resolved = page === "Diamonds" ? "Diamond" : page;
    const redirects = page === "Diamonds" ? [{ from: "Diamonds", to: "Diamond" }] : undefined;
    const base = { title: resolved, pageid: resolved === "Diamond" ? 31051 : 9 };
    if (redirects) base.redirects = redirects;

    if (q.prop === "tocdata") {
      const sections =
        resolved === "Diamond"
          ? [
              { tocLevel: 1, hLevel: 2, line: "Obtaining", number: "1", index: "1", fromTitle: "Diamond", codepointOffset: 481, anchor: "Obtaining" },
              { tocLevel: 2, hLevel: 3, line: "Mining", number: "1.1", index: "2", fromTitle: "Diamond", codepointOffset: 536, anchor: "Mining" },
              { tocLevel: 1, hLevel: 2, line: "Usage", number: "2", index: "6", fromTitle: "Diamond", codepointOffset: 1593, anchor: "Usage" },
            ]
          : [];
      return sendJson(res, 200, { parse: { ...base, tocdata: { sections } } });
    }

    let wikitext;
    if (resolved === "Diamond" && q.section === "1") wikitext = "== Obtaining ==\nDiamond ore can be mined with an iron pickaxe.";
    else if (resolved === "Diamond" && q.section === "99") wikitext = "";
    else if (resolved === "Diamond") wikitext = DIAMOND_WIKITEXT;
    else if (resolved === "EmptyWiki") wikitext = "";
    else wikitext = `== ${resolved} ==\ncontent`;
    return sendJson(res, 200, { parse: { ...base, wikitext } });
  }

  return sendText(res, 404, "unknown route", "text/plain");
});

// ---------------------------------------------------------------------------
// 测试用 MCP stdio 客户端
// ---------------------------------------------------------------------------

function waitExit(child) {
  if (child.exitCode !== null) return child.exitCode;
  return new Promise((resolve) => child.once("exit", (code) => resolve(code)));
}

function runServerProcess(args, { input } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER, ...args], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("exit", (code) => resolve({ code, stdout, stderr }));
    if (input !== undefined) {
      child.stdin.write(input);
      child.stdin.end();
    } else {
      child.stdin.end();
    }
  });
}

function createClient({ baseUrl, extraArgs = [] } = {}) {
  const args = ["--base-url", baseUrl, "--min-interval", "0", ...extraArgs];
  const child = spawn(process.execPath, [SERVER, ...args], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let buffer = "";
  let stderr = "";
  let nextId = 1;
  const pending = new Map();
  const events = [];
  const parseErrors = [];

  child.stderr.on("data", (d) => (stderr += d));
  child.stdout.on("data", (d) => {
    buffer += d;
    let idx;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        parseErrors.push(line);
        continue;
      }
      if (msg && typeof msg === "object" && !Array.isArray(msg) && msg.id !== null && msg.id !== undefined && pending.has(msg.id)) {
        const { resolve, timer } = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(timer);
        resolve(msg);
      } else {
        events.push(msg);
      }
    }
  });

  function sendRaw(line) {
    child.stdin.write(line.endsWith("\n") ? line : line + "\n");
  }

  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`等待 ${method} 响应超时（id=${id}）\nstderr:\n${stderr}`));
      }, 20000);
      pending.set(id, { resolve, timer });
      const payload = { jsonrpc: "2.0", id, method };
      if (params !== undefined) payload.params = params;
      sendRaw(JSON.stringify(payload));
    });
  }

  function notify(method, params) {
    const payload = { jsonrpc: "2.0", method };
    if (params !== undefined) payload.params = params;
    sendRaw(JSON.stringify(payload));
  }

  async function callTool(name, args) {
    const msg = await request("tools/call", { name, arguments: args ?? {} });
    assert.ok(!msg.error, `tools/call ${name} 返回了 JSON-RPC 错误：${JSON.stringify(msg.error)}`);
    return msg.result;
  }

  return {
    child,
    events,
    parseErrors,
    get stderr() {
      return stderr;
    },
    request,
    notify,
    sendRaw,
    callTool,
    async close() {
      child.stdin.end();
      const code = await waitExit(child);
      return { code, stderr, parseErrors };
    },
  };
}

function parseToolText(result) {
  assert.ok(Array.isArray(result.content) && result.content.length >= 1, "工具结果缺少 content");
  assert.equal(result.content[0].type, "text");
  return JSON.parse(result.content[0].text);
}

function toolErrorText(result) {
  assert.equal(result.isError, true, `预期是 isError 结果，实际：${JSON.stringify(result).slice(0, 300)}`);
  return result.content[0].text;
}

async function waitFor(predicate, timeoutMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return predicate();
}

// ---------------------------------------------------------------------------
// 测试主体
// ---------------------------------------------------------------------------

let passed = 0;
async function step(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

async function main() {
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = upstream.address().port;
  const baseUrl = `http://127.0.0.1:${port}/{lang}`;

  const client = createClient({ baseUrl });
  let clientClosed = false;
  let clientCloseResult = null;

  const reqCount = (pred) => requests.filter(pred).length;

  try {
    console.log("启动类行为:");

    await step("--help 正常退出并列出用法与工具", async () => {
      const { code, stdout, stderr } = await runServerProcess(["--help"]);
      assert.equal(code, 0);
      assert.equal(stderr, "");
      assert.match(stdout, /用法:/);
      assert.match(stdout, /--user-agent/);
      assert.match(stdout, /search_wiki/);
      assert.match(stdout, /list_recent_changes/);
    });

    await step("--version 输出版本号", async () => {
      const { code, stdout } = await runServerProcess(["--version"]);
      assert.equal(code, 0);
      assert.match(stdout, /minecraft-wiki-mcp 1\.0\.0/);
    });

    await step("非法 --lang 退出码 2 并给出提示", async () => {
      const { code, stderr, stdout } = await runServerProcess(["--lang", "zh_CN!"]);
      assert.equal(code, 2);
      assert.match(stderr, /lang 不合法/);
      assert.equal(stdout, "");
    });

    await step("非法 --timeout 退出码 2", async () => {
      const { code, stderr } = await runServerProcess(["--timeout", "abc"]);
      assert.equal(code, 2);
      assert.match(stderr, /--timeout 必须是/);
    });

    console.log("MCP 协议层:");

    await step("initialize 协商协议版本并声明 tools 能力", async () => {
      const msg = await client.request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      });
      const r = msg.result;
      assert.equal(r.protocolVersion, "2025-06-18");
      assert.equal(r.serverInfo.name, "minecraft-wiki-mcp");
      assert.equal(r.serverInfo.version, "1.0.0");
      assert.ok(r.capabilities.tools);
      assert.equal(typeof r.instructions, "string");
      assert.match(r.instructions, /get_page_summary/);
      client.notify("notifications/initialized");
    });

    await step("不支持的协议版本回退到服务器最新版本", async () => {
      const msg = await client.request("initialize", { protocolVersion: "1999-01-01", capabilities: {} });
      assert.equal(msg.result.protocolVersion, "2025-06-18");
    });

    await step("ping 返回空对象", async () => {
      const msg = await client.request("ping");
      assert.deepEqual(msg.result, {});
    });

    await step("tools/list 返回 10 个工具且 schema 合法", async () => {
      const msg = await client.request("tools/list");
      const tools = msg.result.tools;
      assert.deepEqual(
        tools.map((t) => t.name).sort(),
        [
          "get_page_info",
          "get_page_source",
          "get_page_summary",
          "get_page_text",
          "get_random_page",
          "list_category_members",
          "list_recent_changes",
          "list_sections",
          "search_wiki",
          "suggest_titles",
        ].sort(),
      );
      for (const t of tools) {
        assert.equal(t.inputSchema.type, "object", `${t.name} schema 类型`);
        assert.ok(t.description && t.description.length > 10, `${t.name} 缺少描述`);
        assert.equal(t.annotations?.readOnlyHint, true, `${t.name} 应为只读`);
        assert.ok(t.inputSchema.properties && t.inputSchema.properties.lang, `${t.name} 应支持 lang`);
      }
      const names = new Set(tools.map((t) => t.name));
      for (const expected of ["search_wiki", "suggest_titles", "get_page_summary", "get_page_text", "get_page_source", "list_sections", "list_category_members", "get_random_page", "list_recent_changes"]) {
        assert.ok(names.has(expected));
      }
      const search = tools.find((t) => t.name === "search_wiki");
      assert.deepEqual(search.inputSchema.required, ["query"]);
      const info = tools.find((t) => t.name === "get_page_info");
      assert.deepEqual(info.inputSchema.required, []);
    });

    await step("未知方法返回 -32601", async () => {
      const msg = await client.request("foo/bar");
      assert.equal(msg.error.code, -32601);
    });

    await step("tools/call 未知工具返回 -32602", async () => {
      const msg = await client.request("tools/call", { name: "no_such_tool", arguments: {} });
      assert.equal(msg.error.code, -32602);
    });

    await step("tools/call 的 arguments 不是对象时返回 -32602", async () => {
      const msg = await client.request("tools/call", { name: "search_wiki", arguments: [] });
      assert.equal(msg.error.code, -32602);
    });

    await step("非法 JSON 行返回 -32700 Parse error", async () => {
      client.sendRaw("{not valid json");
      const found = await waitFor(() => client.events.some((e) => e && e.error && e.error.code === -32700));
      assert.ok(found, `未收到 Parse error；events=${JSON.stringify(client.events)}`);
      assert.equal(client.events.find((e) => e?.error?.code === -32700).id, null);
    });

    await step("批量请求（JSON 数组）返回数组响应", async () => {
      const before = client.events.length;
      client.sendRaw(
        JSON.stringify([
          { jsonrpc: "2.0", id: "b1", method: "ping" },
          { jsonrpc: "2.0", id: "b2", method: "ping" },
        ]),
      );
      const found = await waitFor(() => client.events.slice(before).some((e) => Array.isArray(e)));
      assert.ok(found);
      const batch = client.events.slice(before).find((e) => Array.isArray(e));
      assert.equal(batch.length, 2);
      assert.deepEqual(batch.map((r) => r.id), ["b1", "b2"]);
    });

    await step("resources/list 与 prompts/list 返回空列表", async () => {
      const r = await client.request("resources/list");
      assert.deepEqual(r.result, { resources: [] });
      const p = await client.request("prompts/list");
      assert.deepEqual(p.result, { prompts: [] });
    });

    console.log("search_wiki:");

    await step("英文全文搜索：返回结果、去掉 HTML 的 snippet、total_hits 与 next_offset", async () => {
      const result = await client.callTool("search_wiki", { query: "diamond", limit: 2 });
      assert.ok(!result.isError, JSON.stringify(result));
      const data = parseToolText(result);
      assert.equal(data.lang, "en");
      assert.equal(data.query, "diamond");
      assert.equal(data.total_hits, 1697);
      assert.equal(data.count, 2);
      assert.equal(data.offset, 0);
      assert.equal(data.next_offset, 2);
      assert.equal(data.suggestion, "diamonds");
      assert.equal(data.results[0].title, "Diamond");
      assert.equal(data.results[0].pageid, 31051);
      assert.equal(data.results[0].snippet, 'Diamond & "ore" bold');
      assert.equal(data.results[0].url, "https://minecraft.wiki/w/Diamond");
      assert.equal(data.results[1].title, "Diamond Ore");
      assert.equal(data.results[1].snippet, "ore diamond");

      const req = requests[requests.length - 1];
      assert.equal(req.path, "/en/api.php");
      assert.equal(req.query.action, "query");
      assert.equal(req.query.list, "search");
      assert.equal(req.query.srsearch, "diamond");
      assert.equal(req.query.srlimit, "2");
      assert.equal(req.query.sroffset, "0");
      assert.equal(req.query.srnamespace, "0");
      assert.equal(req.query.format, "json");
      assert.equal(req.query.formatversion, "2");
      assert.equal(req.query.srprop, "snippet|timestamp|size|wordcount");
      assert.equal(req.ua, DEFAULT_UA);
    });

    await step("offset 翻页：透传 sroffset，末页 next_offset 为 null", async () => {
      const result = await client.callTool("search_wiki", { query: "diamond", limit: 2, offset: 2 });
      const data = parseToolText(result);
      assert.equal(data.count, 1);
      assert.equal(data.results[0].title, "Armor");
      assert.equal(data.next_offset, null);
      assert.equal(requests[requests.length - 1].query.sroffset, "2");
    });

    await step("无结果：count=0、next_offset=null 且提示改写关键词", async () => {
      const result = await client.callTool("search_wiki", { query: "nothing" });
      const data = parseToolText(result);
      assert.equal(data.count, 0);
      assert.equal(data.next_offset, null);
      assert.equal(data.suggestion, "something");
      assert.match(data.hint, /没有搜到结果/);
    });

    await step("lang=zh 路由到 zh.minecraft.wiki 并返回中文结果与中文站链接", async () => {
      const result = await client.callTool("search_wiki", { query: "钻石", lang: "zh", limit: 2 });
      const data = parseToolText(result);
      assert.equal(data.lang, "zh");
      assert.equal(data.results[0].title, "钻石");
      assert.equal(data.results[0].url, "https://zh.minecraft.wiki/w/%E9%92%BB%E7%9F%B3");
      const req = requests[requests.length - 1];
      assert.equal(req.path, "/zh/api.php");
      assert.equal(req.query.srsearch, "钻石");
    });

    await step("缺少 query 返回工具错误", async () => {
      const text = toolErrorText(await client.callTool("search_wiki", {}));
      assert.match(text, /query 必填/);
    });

    await step("limit 超范围返回工具错误（不发起上游请求）", async () => {
      const before = requests.length;
      const text = toolErrorText(await client.callTool("search_wiki", { query: "diamond", limit: 999 }));
      assert.match(text, /limit 必须是 1~50/);
      assert.equal(requests.length, before);
    });

    await step("非法 lang 返回工具错误", async () => {
      const text = toolErrorText(await client.callTool("search_wiki", { query: "x", lang: "zh_CN!" }));
      assert.match(text, /lang 不合法/);
    });

    console.log("suggest_titles:");

    await step("opensearch 标题补全（不带 formatversion）", async () => {
      const result = await client.callTool("suggest_titles", { query: "diam", limit: 3 });
      const data = parseToolText(result);
      assert.equal(data.count, 3);
      assert.equal(data.suggestions[0].title, "Diamond");
      assert.equal(data.suggestions[0].url, "https://minecraft.wiki/w/Diamond");
      assert.equal(data.suggestions[2].title, "Diamond Chicken");
      const req = requests[requests.length - 1];
      assert.equal(req.query.action, "opensearch");
      assert.equal(req.query.search, "diam");
      assert.equal(req.query.limit, "3");
      assert.equal(req.query.namespace, "0");
      assert.equal(req.query.redirects, "resolve");
      assert.equal(req.query.format, "json");
      assert.equal(req.query.formatversion, undefined);
    });

    await step("opensearch 无匹配时返回空列表与提示", async () => {
      const result = await client.callTool("suggest_titles", { query: "none" });
      const data = parseToolText(result);
      assert.equal(data.count, 0);
      assert.match(data.hint, /没有匹配/);
    });

    console.log("get_page_summary:");

    await step("读取英文摘要：exintro + explaintext + 缩略图", async () => {
      const result = await client.callTool("get_page_summary", { title: "Diamond" });
      const data = parseToolText(result);
      assert.equal(data.found, true);
      assert.equal(data.title, "Diamond");
      assert.equal(data.pageid, 31051);
      assert.equal(data.summary, "A diamond is a mineral. It is shiny and hard.");
      assert.equal(data.chars, 45);
      assert.equal(data.truncated, false);
      assert.equal(data.thumbnail, "https://minecraft.wiki/images/thumb/Diamond_JE3_BE3.png/240px-Diamond_JE3_BE3.png");
      assert.equal(data.pageimage, "Diamond_JE3_BE3.png");
      assert.equal(data.url, "https://minecraft.wiki/w/Diamond");
      const req = requests[requests.length - 1];
      assert.equal(req.query.action, "query");
      assert.equal(req.query.titles, "Diamond");
      assert.equal(req.query.prop, "extracts|pageimages");
      assert.equal(req.query.exintro, "1");
      assert.equal(req.query.explaintext, "1");
      assert.equal(req.query.redirects, "1");
      assert.equal(req.query.formatversion, "2");
    });

    await step("sentences 透传为 exsentences", async () => {
      const result = await client.callTool("get_page_summary", { title: "Diamond", sentences: 1 });
      assert.ok(!result.isError);
      assert.equal(requests[requests.length - 1].query.exsentences, "1");
    });

    await step("重定向：返回最终标题、requested_title 和 redirects", async () => {
      const result = await client.callTool("get_page_summary", { title: "Diamonds" });
      const data = parseToolText(result);
      assert.equal(data.found, true);
      assert.equal(data.title, "Diamond");
      assert.equal(data.requested_title, "Diamonds");
      assert.deepEqual(data.redirects, [{ from: "Diamonds", to: "Diamond" }]);
    });

    await step("页面不存在：found=false 并提示先用搜索", async () => {
      const result = await client.callTool("get_page_summary", { title: "NoSuchPageZzz" });
      assert.ok(!result.isError);
      const data = parseToolText(result);
      assert.equal(data.found, false);
      assert.equal(data.title, "NoSuchPageZzz");
      assert.match(data.hint, /页面不存在/);
    });

    await step("max_chars 截断摘要并返回 total_chars 与提示", async () => {
      const result = await client.callTool("get_page_summary", { title: "LongSummary", max_chars: 50 });
      const data = parseToolText(result);
      assert.equal(data.summary.length, 50);
      assert.equal(data.truncated, true);
      assert.equal(data.total_chars, 120);
      assert.match(data.hint, /截断/);
    });

    await step("标题带 #片段 时忽略片段并给出 fragment_note", async () => {
      const result = await client.callTool("get_page_summary", { title: "Diamond#Obtaining" });
      const data = parseToolText(result);
      assert.equal(data.found, true);
      assert.equal(data.title, "Diamond");
      assert.match(data.fragment_note, /#Obtaining/);
    });

    await step("空摘要页面：found=true 且提示改用源码", async () => {
      const result = await client.callTool("get_page_summary", { title: "EmptyPage" });
      const data = parseToolText(result);
      assert.equal(data.found, true);
      assert.equal(data.summary, "");
      assert.equal(data.chars, 0);
      assert.match(data.hint, /没有纯文本摘要/);
    });

    console.log("get_page_text:");

    await step("全文第 1 页：返回 total_chars / next_offset / truncated", async () => {
      const before = reqCount((r) => r.query.titles === "Diamond" && r.query.prop === "extracts" && !r.query.exintro);
      const result = await client.callTool("get_page_text", { title: "Diamond", max_chars: 100 });
      const data = parseToolText(result);
      assert.equal(data.found, true);
      assert.equal(data.total_chars, 250);
      assert.equal(data.returned_chars, 100);
      assert.equal(data.offset, 0);
      assert.equal(data.next_offset, 100);
      assert.equal(data.truncated, true);
      assert.equal(data.text, ALPHABET.repeat(3) + ALPHABET.slice(0, 22));
      assert.match(data.hint, /next_offset/);
      const after = reqCount((r) => r.query.titles === "Diamond" && r.query.prop === "extracts" && !r.query.exintro);
      assert.equal(after - before, 1, "第一次应只发 1 次上游请求");
      const req = requests[requests.length - 1];
      assert.equal(req.query.action, "query");
      assert.equal(req.query.explaintext, "1");
      assert.equal(req.query.exintro, undefined);
      assert.equal(req.query.redirects, "1");
      assert.equal(req.query.exlimit, "1");
    });

    await step("全文第 2 页：offset 续读且命中缓存（不再请求上游）", async () => {
      const before = reqCount((r) => r.query.titles === "Diamond" && r.query.prop === "extracts" && !r.query.exintro);
      const result = await client.callTool("get_page_text", { title: "Diamond", offset: 100, max_chars: 100 });
      const data = parseToolText(result);
      assert.equal(data.offset, 100);
      assert.equal(data.returned_chars, 100);
      assert.equal(data.next_offset, 200);
      assert.equal(data.truncated, true);
      assert.equal(data.text, FULL_TEXT_PAGE.slice(100, 200));
      assert.notEqual(data.text, ALPHABET.repeat(3) + ALPHABET.slice(0, 22));
      const after = reqCount((r) => r.query.titles === "Diamond" && r.query.prop === "extracts" && !r.query.exintro);
      assert.equal(after - before, 0, "同一 URL 第二次应命中缓存");
    });

    await step("全文末页：next_offset=null、truncated=false", async () => {
      const result = await client.callTool("get_page_text", { title: "Diamond", offset: 200, max_chars: 100 });
      const data = parseToolText(result);
      assert.equal(data.offset, 200);
      assert.equal(data.returned_chars, 50);
      assert.equal(data.next_offset, null);
      assert.equal(data.truncated, false);
      assert.equal(data.text, FULL_TEXT_PAGE.slice(200));
      assert.match(data.hint, /已读到正文末尾/);
    });

    await step("offset 超出正文长度：返回空文本与纠正提示", async () => {
      const result = await client.callTool("get_page_text", { title: "Diamond", offset: 999 });
      const data = parseToolText(result);
      assert.equal(data.returned_chars, 0);
      assert.equal(data.text, "");
      assert.equal(data.next_offset, null);
      assert.match(data.hint, /offset 已超出/);
    });

    await step("重定向与页面不存在的处理", async () => {
      const redir = parseToolText(await client.callTool("get_page_text", { title: "Diamonds" }));
      assert.equal(redir.title, "Diamond");
      assert.equal(redir.requested_title, "Diamonds");
      assert.deepEqual(redir.redirects, [{ from: "Diamonds", to: "Diamond" }]);
      const miss = parseToolText(await client.callTool("get_page_text", { title: "NoSuchPageZzz" }));
      assert.equal(miss.found, false);
    });

    await step("空文本页面：found=true、total_chars=0 且提示", async () => {
      const data = parseToolText(await client.callTool("get_page_text", { title: "EmptyPage" }));
      assert.equal(data.found, true);
      assert.equal(data.total_chars, 0);
      assert.equal(data.text, "");
      assert.match(data.hint, /纯文本提取为空/);
    });

    console.log("get_page_source:");

    await step("读取整页 wikitext", async () => {
      const result = await client.callTool("get_page_source", { title: "Diamond" });
      const data = parseToolText(result);
      assert.equal(data.found, true);
      assert.equal(data.title, "Diamond");
      assert.equal(data.pageid, 31051);
      assert.equal(data.total_chars, DIAMOND_WIKITEXT.length);
      assert.equal(data.wikitext, DIAMOND_WIKITEXT);
      assert.equal(data.truncated, false);
      assert.equal(data.url, "https://minecraft.wiki/w/Diamond");
      assert.match(data.hint, /list_sections/);
      const req = requests[requests.length - 1];
      assert.equal(req.query.action, "parse");
      assert.equal(req.query.page, "Diamond");
      assert.equal(req.query.prop, "wikitext");
      assert.equal(req.query.redirects, "1");
      assert.equal(req.query.formatversion, "2");
      assert.equal(req.query.section, undefined);
    });

    await step("wikitext 分页：max_chars 截断并给出 next_offset", async () => {
      const result = await client.callTool("get_page_source", { title: "Diamond", max_chars: 100 });
      const data = parseToolText(result);
      assert.equal(data.returned_chars, 100);
      assert.equal(data.next_offset, 100);
      assert.equal(data.truncated, true);
      assert.equal(data.wikitext, DIAMOND_WIKITEXT.slice(0, 100));
      assert.match(data.hint, /next_offset/);
    });

    await step("section=1 只取该节", async () => {
      const result = await client.callTool("get_page_source", { title: "Diamond", section: 1 });
      const data = parseToolText(result);
      assert.equal(data.section, 1);
      assert.ok(data.wikitext.startsWith("== Obtaining =="));
      assert.ok(data.total_chars < DIAMOND_WIKITEXT.length);
      assert.match(data.hint, /该节/);
      assert.equal(requests[requests.length - 1].query.section, "1");
    });

    await step("空节：提示先用 list_sections 查 index", async () => {
      const result = await client.callTool("get_page_source", { title: "Diamond", section: 99 });
      const data = parseToolText(result);
      assert.equal(data.wikitext, "");
      assert.match(data.hint, /list_sections/);
    });

    await step("重定向：parse 返回 redirects 与最终标题", async () => {
      const data = parseToolText(await client.callTool("get_page_source", { title: "Diamonds" }));
      assert.equal(data.found, true);
      assert.equal(data.title, "Diamond");
      assert.equal(data.requested_title, "Diamonds");
      assert.deepEqual(data.redirects, [{ from: "Diamonds", to: "Diamond" }]);
    });

    await step("页面不存在（missingtitle）→ found=false 而非工具错误", async () => {
      const result = await client.callTool("get_page_source", { title: "NoSuchPageZzz" });
      assert.ok(!result.isError);
      const data = parseToolText(result);
      assert.equal(data.found, false);
      assert.match(data.hint, /页面不存在/);
    });

    await step("section 非法值返回工具错误", async () => {
      const text = toolErrorText(await client.callTool("get_page_source", { title: "Diamond", section: "abc" }));
      assert.match(text, /section 必须是/);
    });

    console.log("get_page_info:");

    await step("多标题查询：按请求顺序整理、识别重定向与缺失", async () => {
      const result = await client.callTool("get_page_info", { titles: "Diamonds|Creeper|NoSuchPageZzz" });
      const data = parseToolText(result);
      assert.equal(data.count, 3);
      assert.equal(data.found_count, 2);
      assert.deepEqual(data.redirects, [{ from: "Diamonds", to: "Diamond" }]);
      assert.deepEqual(data.missing, ["NoSuchPageZzz"]);
      assert.deepEqual(data.pages.map((p) => p.title), ["Diamond", "Creeper", "NoSuchPageZzz"]);
      const diamond = data.pages[0];
      assert.equal(diamond.exists, true);
      assert.equal(diamond.requested, "Diamonds");
      assert.equal(diamond.pageid, 31051);
      assert.equal(diamond.length, 17751);
      assert.equal(diamond.pageimage, "Diamond_JE3_BE3.png");
      assert.equal(diamond.last_revision.revid, 3918090);
      assert.equal(diamond.last_revision.user, "Illusioner2520");
      assert.equal(diamond.last_revision.size, 17751);
      assert.equal(diamond.url, "https://minecraft.wiki/w/Diamond");
      const missing = data.pages[2];
      assert.equal(missing.exists, false);
      assert.equal(missing.url, null);
      assert.match(data.hint, /以下页面不存在/);
      const req = requests[requests.length - 1];
      assert.equal(req.query.action, "query");
      assert.equal(req.query.titles, "Diamonds|Creeper|NoSuchPageZzz");
      assert.equal(req.query.prop, "info|revisions|pageimages");
      assert.equal(req.query.rvprop, "ids|timestamp|user|comment|size");
      assert.equal(req.query.redirects, "1");
    });

    await step("title 别名与数组形式的 titles 都可用", async () => {
      const single = parseToolText(await client.callTool("get_page_info", { title: "Diamond" }));
      assert.equal(single.pages[0].title, "Diamond");
      assert.equal(requests[requests.length - 1].query.titles, "Diamond");
      const arr = parseToolText(await client.callTool("get_page_info", { titles: ["Diamond", "Creeper"] }));
      assert.deepEqual(arr.pages.map((p) => p.title).sort(), ["Creeper", "Diamond"]);
      assert.equal(requests[requests.length - 1].query.titles, "Diamond|Creeper");
    });

    await step("缺少 titles、超过 20 个标题都返回工具错误", async () => {
      assert.match(toolErrorText(await client.callTool("get_page_info", {})), /titles 必填/);
      const many = Array.from({ length: 21 }, (_, i) => `Page${i}`).join("|");
      assert.match(toolErrorText(await client.callTool("get_page_info", { titles: many })), /最多查询 20 个标题/);
    });

    console.log("list_sections:");

    await step("读取目录并映射字段", async () => {
      const result = await client.callTool("list_sections", { title: "Diamond" });
      const data = parseToolText(result);
      assert.equal(data.found, true);
      assert.equal(data.title, "Diamond");
      assert.equal(data.count, 3);
      assert.deepEqual(data.sections[0], { index: 1, number: "1", level: 1, heading: "Obtaining", anchor: "Obtaining" });
      assert.equal(data.sections[1].index, 2);
      assert.equal(data.sections[1].number, "1.1");
      assert.equal(data.sections[1].level, 2);
      assert.equal(data.sections[1].heading, "Mining");
      assert.equal(data.sections[2].index, 6);
      assert.match(data.hint, /get_page_source\(section=index\)/);
      const req = requests[requests.length - 1];
      assert.equal(req.query.action, "parse");
      assert.equal(req.query.page, "Diamond");
      assert.equal(req.query.prop, "tocdata");
      assert.equal(req.query.redirects, "1");
    });

    await step("重定向页面返回最终标题与 requested_title", async () => {
      const data = parseToolText(await client.callTool("list_sections", { title: "Diamonds" }));
      assert.equal(data.title, "Diamond");
      assert.equal(data.requested_title, "Diamonds");
    });

    await step("无章节页面返回空目录与提示", async () => {
      const data = parseToolText(await client.callTool("list_sections", { title: "NoSections" }));
      assert.equal(data.found, true);
      assert.equal(data.count, 0);
      assert.deepEqual(data.sections, []);
      assert.match(data.hint, /没有目录/);
    });

    await step("页面不存在返回 found=false", async () => {
      const data = parseToolText(await client.callTool("list_sections", { title: "NoSuchPageZzz" }));
      assert.equal(data.found, false);
      assert.match(data.hint, /页面不存在/);
    });

    console.log("list_category_members:");

    await step("自动补 Category: 前缀并返回第一页与 next_continue", async () => {
      const result = await client.callTool("list_category_members", { category: "Blocks", limit: 3 });
      const data = parseToolText(result);
      assert.equal(data.category, "Category:Blocks");
      assert.equal(data.count, 3);
      assert.equal(data.members[0].title, "Acacia Leaves");
      assert.equal(data.members[0].type, "page");
      assert.equal(data.members[0].url, "https://minecraft.wiki/w/Acacia_Leaves");
      assert.equal(data.next_continue, "page|414952|329");
      assert.match(data.hint, /下一页/);
      const req = requests[requests.length - 1];
      assert.equal(req.query.action, "query");
      assert.equal(req.query.list, "categorymembers");
      assert.equal(req.query.cmtitle, "Category:Blocks");
      assert.equal(req.query.cmlimit, "3");
      assert.equal(req.query.cmnamespace, "0");
      assert.equal(req.query.cmprop, "ids|title|type");
    });

    await step("continue_token 读取下一页，末页 next_continue=null", async () => {
      const result = await client.callTool("list_category_members", {
        category: "Blocks",
        limit: 3,
        continue_token: "page|414952|329",
      });
      const data = parseToolText(result);
      assert.equal(data.count, 2);
      assert.deepEqual(data.members.map((m) => m.title), ["Air", "Allium"]);
      assert.equal(data.next_continue, null);
      assert.match(data.hint, /最后一页/);
      assert.equal(requests[requests.length - 1].query.cmcontinue, "page|414952|329");
    });

    await step("空分类返回提示", async () => {
      const data = parseToolText(await client.callTool("list_category_members", { category: "EmptyCat" }));
      assert.equal(data.count, 0);
      assert.match(data.hint, /没有成员/);
      assert.equal(requests[requests.length - 1].query.cmtitle, "Category:EmptyCat");
    });

    console.log("get_random_page:");

    await step("返回随机页面并把 id 映射为 pageid", async () => {
      const result = await client.callTool("get_random_page", { count: 2 });
      const data = parseToolText(result);
      assert.equal(data.count, 2);
      assert.equal(data.pages[0].title, "Milk Arrow");
      assert.equal(data.pages[0].pageid, 353667);
      assert.equal(data.pages[1].title, "Terra Swoop Force");
      assert.equal(data.pages[1].url, "https://minecraft.wiki/w/Terra_Swoop_Force");
      const req = requests[requests.length - 1];
      assert.equal(req.query.list, "random");
      assert.equal(req.query.rnlimit, "2");
      assert.equal(req.query.rnnamespace, "0");
    });

    await step("count 超范围返回工具错误", async () => {
      assert.match(toolErrorText(await client.callTool("get_random_page", { count: 11 })), /count 必须是/);
    });

    console.log("list_recent_changes:");

    await step("返回最近更改并计算 size_diff", async () => {
      const result = await client.callTool("list_recent_changes", {});
      const data = parseToolText(result);
      assert.equal(data.count, 2);
      assert.deepEqual(data.types, ["edit", "new"]);
      assert.equal(data.changes[0].title, "Elder Guardian");
      assert.equal(data.changes[0].size_diff, 2);
      assert.equal(data.changes[0].user, "TempUser");
      assert.equal(data.changes[0].url, "https://minecraft.wiki/w/Elder_Guardian");
      assert.equal(data.changes[1].title, "Snowball Showdown");
      assert.equal(data.changes[1].size_diff, 18221);
      assert.equal(data.next_continue, "20261226015437|2841594");
      const req = requests[requests.length - 1];
      assert.equal(req.query.list, "recentchanges");
      assert.equal(req.query.rctype, "edit|new");
      assert.equal(req.query.rcnamespace, "0");
      assert.equal(req.query.rcprop, "title|timestamp|ids|sizes|user|comment");
    });

    await step("continue_token / type / start / end 透传到上游", async () => {
      const result = await client.callTool("list_recent_changes", {
        limit: 10,
        type: "edit,new",
        start: "2026-12-25T00:00:00Z",
        end: "2026-12-26T03:00:00Z",
        continue_token: "20261226015437|2841594",
      });
      const data = parseToolText(result);
      assert.equal(data.count, 1);
      assert.equal(data.changes[0].title, "Older Change");
      assert.equal(data.next_continue, null);
      const req = requests[requests.length - 1];
      assert.equal(req.query.rctype, "edit|new");
      assert.equal(req.query.rcstart, "2026-12-25T00:00:00Z");
      assert.equal(req.query.rcend, "2026-12-26T03:00:00Z");
      assert.equal(req.query.rccontinue, "20261226015437|2841594");
    });

    await step("非法 type 返回工具错误", async () => {
      assert.match(toolErrorText(await client.callTool("list_recent_changes", { type: "bogus" })), /type 只能取/);
    });

    console.log("上游错误、重试与限流:");

    await step("HTTP 429：按 Retry-After 重试一次后成功", async () => {
      const before = reqCount((r) => r.query.srsearch === "retry429");
      const result = await client.callTool("search_wiki", { query: "retry429", limit: 1 });
      assert.ok(!result.isError, JSON.stringify(result));
      const data = parseToolText(result);
      assert.equal(data.results[0].title, "Retried Page");
      assert.equal(reqCount((r) => r.query.srsearch === "retry429") - before, 2, "应正好请求两次（429 后重试一次）");
    });

    await step("HTTP 502：重试一次后仍失败，返回带状态码的工具错误", async () => {
      const before = reqCount((r) => r.query.srsearch === "always502");
      const text = toolErrorText(await client.callTool("search_wiki", { query: "always502" }));
      assert.match(text, /HTTP 502/);
      assert.equal(reqCount((r) => r.query.srsearch === "always502") - before, 2, "502 应重试一次（共两次上游请求）");
    });

    await step("HTTP 500：不重试，透传 JSON 错误信息", async () => {
      const before = reqCount((r) => r.query.srsearch === "boom500");
      const text = toolErrorText(await client.callTool("search_wiki", { query: "boom500" }));
      assert.match(text, /HTTP 500/);
      assert.match(text, /boom/);
      assert.equal(reqCount((r) => r.query.srsearch === "boom500") - before, 1);
    });

    await step("上游返回非 JSON：给出明确错误", async () => {
      const text = toolErrorText(await client.callTool("search_wiki", { query: "badjson" }));
      assert.match(text, /非 JSON/);
    });

    await step("缓存关闭（--cache-ttl 0）时两次相同调用发出两次上游请求", async () => {
      const noCache = createClient({ baseUrl, extraArgs: ["--cache-ttl", "0"] });
      try {
        await noCache.request("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
        const before = reqCount((r) => r.query.titles === "Diamond" && r.query.prop === "extracts" && !r.query.exintro);
        const a = parseToolText(await noCache.callTool("get_page_text", { title: "Diamond", max_chars: 100 }));
        const b = parseToolText(await noCache.callTool("get_page_text", { title: "Diamond", max_chars: 100 }));
        assert.equal(a.text, b.text);
        const after = reqCount((r) => r.query.titles === "Diamond" && r.query.prop === "extracts" && !r.query.exintro);
        assert.equal(after - before, 2, "关闭缓存后两次调用应各自请求上游一次");
      } finally {
        const r = await noCache.close();
        assert.equal(r.code, 0);
      }
    });

    await step("--user-agent 自定义 UA 生效并随请求发送", async () => {
      const uaClient = createClient({ baseUrl, extraArgs: ["--user-agent", "MyBot/1.0 (me@example.com)"] });
      try {
        await uaClient.request("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
        const result = await uaClient.callTool("search_wiki", { query: "diamond", limit: 1 });
        assert.ok(!result.isError);
        assert.equal(requests[requests.length - 1].ua, "MyBot/1.0 (me@example.com)");
      } finally {
        const r = await uaClient.close();
        assert.equal(r.code, 0);
      }
    });

    await step("HTTP 403（Cloudflare 拦截）：提示检查 User-Agent", async () => {
      const badClient = createClient({ baseUrl, extraArgs: ["--user-agent", "BadUA/1.0"] });
      try {
        await badClient.request("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
        const text = toolErrorText(await badClient.callTool("search_wiki", { query: "diamond" }));
        assert.match(text, /HTTP 403/);
        assert.match(text, /User-Agent/);
        assert.match(text, /Cloudflare/);
        assert.equal(requests[requests.length - 1].ua, "BadUA/1.0");
      } finally {
        const r = await badClient.close();
        assert.equal(r.code, 0);
      }
    });

    await step("--timeout 1：上游过慢时返回超时错误", async () => {
      const slowClient = createClient({ baseUrl, extraArgs: ["--timeout", "1"] });
      try {
        await slowClient.request("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
        const text = toolErrorText(await slowClient.callTool("search_wiki", { query: "slow" }));
        assert.match(text, /超时/);
        assert.match(text, /1 秒/);
      } finally {
        const r = await slowClient.close();
        assert.equal(r.code, 0);
      }
    });

    await step("--lang zh：默认语言为中文站，不传 lang 也走 /zh/api.php", async () => {
      const zhClient = createClient({ baseUrl, extraArgs: ["--lang", "zh"] });
      try {
        await zhClient.request("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
        const data = parseToolText(await zhClient.callTool("get_page_summary", { title: "钻石" }));
        assert.equal(data.found, true);
        assert.equal(data.lang, "zh");
        assert.equal(data.title, "钻石");
        assert.equal(requests[requests.length - 1].path, "/zh/api.php");
      } finally {
        const r = await zhClient.close();
        assert.equal(r.code, 0);
      }
    });

    console.log("退出:");

    clientCloseResult = await client.close();
    clientClosed = true;
    await step("stdin 关闭后服务正常退出（退出码 0，stdout 无杂讯）", async () => {
      assert.equal(clientCloseResult.code, 0, `stderr:\n${clientCloseResult.stderr}`);
      assert.equal(clientCloseResult.parseErrors.length, 0, `stdout 存在无法解析的行：${clientCloseResult.parseErrors.join(" | ")}`);
    });

    console.log(`\n全部通过：${passed} 项 ✅`);
  } finally {
    if (!clientClosed) {
      try {
        await client.close();
      } catch {
        /* 忽略清理错误 */
      }
    }
    upstream.closeAllConnections?.();
    await new Promise((resolve) => upstream.close(() => resolve()));
  }
}

main().catch((err) => {
  console.error("\n❌ 测试失败：", err?.stack || err);
  process.exitCode = 1;
  upstream.closeAllConnections?.();
  upstream.close();
});
