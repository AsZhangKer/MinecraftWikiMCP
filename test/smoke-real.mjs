// 对真实 Minecraft Wiki API 的联调冒烟脚本（需要网络，不参与 npm test）
// 用法：node test/smoke-real.mjs
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(__dirname, "..", "server.mjs");

function createClient(extraArgs = []) {
  const child = spawn(process.execPath, [SERVER, ...extraArgs], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let buffer = "";
  let stderr = "";
  let nextId = 1;
  const pending = new Map();
  child.stderr.on("data", (d) => (stderr += d));
  child.stdout.on("data", (d) => {
    buffer += d;
    let idx;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (pending.has(msg.id)) {
        const { resolve, timer } = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(timer);
        resolve(msg);
      }
    }
  });
  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`等待 ${method} 响应超时；stderr:\n${stderr}`));
      }, 60000);
      pending.set(id, { resolve, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  async function call(name, args) {
    const msg = await request("tools/call", { name, arguments: args ?? {} });
    assert.ok(!msg.error, `tools/call ${name} JSON-RPC 错误：${JSON.stringify(msg.error)}`);
    const text = msg.result.content[0].text;
    if (msg.result.isError) throw new Error(`${name} 返回错误：${text}`);
    return JSON.parse(text);
  }
  return {
    request,
    call,
    close: () => {
      child.stdin.end();
      return new Promise((resolve) => child.once("exit", (code) => resolve({ code, stderr })));
    },
  };
}

async function main() {
  const client = createClient([
    "--user-agent",
    "MinecraftWikiMCP-Smoke/1.0 (local test; contact: admin@example.com)",
    "--min-interval",
    "150",
  ]);
  const init = await client.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "smoke", version: "0.1" },
  });
  assert.equal(init.result.serverInfo.name, "minecraft-wiki-mcp");
  console.log("✓ initialize");

  const run = async (label, fn) => {
    const out = await fn();
    console.log(`✓ ${label}`);
    return out;
  };

  const s = await run("search_wiki(diamond)", () => client.call("search_wiki", { query: "diamond", limit: 2 }));
  assert.ok(s.results.length > 0 && s.results[0].title === "Diamond", JSON.stringify(s).slice(0, 300));
  assert.ok(!s.results[0].snippet.includes("<span"), "snippet 应去掉 HTML");
  assert.ok(s.total_hits > 100);
  console.log("   top:", s.results.map((r) => `${r.title}(${r.pageid})`).join(", "), "| next_offset:", s.next_offset);

  const s2 = await run("search_wiki(diamond, offset=next_offset)", () =>
    client.call("search_wiki", { query: "diamond", limit: 2, offset: s.next_offset }),
  );
  assert.equal(s2.results.length, 2);
  console.log("   top:", s2.results.map((r) => r.title).join(", "));

  const zh = await run("search_wiki(钻石, lang=zh)", () => client.call("search_wiki", { query: "钻石", limit: 2, lang: "zh" }));
  assert.ok(zh.results.length > 0 && zh.results[0].url.startsWith("https://zh.minecraft.wiki/w/"));
  console.log("   top:", zh.results[0].title, zh.results[0].url);

  const sg = await run("suggest_titles(diam)", () => client.call("suggest_titles", { query: "diam", limit: 3 }));
  assert.ok(sg.suggestions.length > 0);
  console.log("   ", sg.suggestions.map((x) => x.title).join(", "));

  const sm = await run("get_page_summary(Diamond)", () => client.call("get_page_summary", { title: "Diamond" }));
  assert.equal(sm.found, true);
  assert.ok(sm.summary.toLowerCase().includes("diamond"));
  console.log("   ", sm.summary.slice(0, 90).replace(/\n/g, " "), "… chars:", sm.chars, "thumb:", Boolean(sm.thumbnail));

  const sm1 = await run("get_page_summary(Diamond, sentences=1)", () =>
    client.call("get_page_summary", { title: "Diamond", sentences: 1 }),
  );
  assert.ok(sm1.summary.length > 0 && sm1.summary.length <= sm.summary.length);
  console.log("   ", sm1.summary.slice(0, 90), "… chars:", sm1.chars);

  const smZh = await run("get_page_summary(钻石, lang=zh)", () =>
    client.call("get_page_summary", { title: "钻石", lang: "zh" }),
  );
  assert.equal(smZh.found, true);
  assert.ok(smZh.summary.includes("钻石"));
  console.log("   ", smZh.summary.slice(0, 60), "…");

  const smRedir = await run("get_page_summary(Diamonds → 重定向)", () => client.call("get_page_summary", { title: "Diamonds" }));
  assert.equal(smRedir.found, true);
  assert.equal(smRedir.title, "Diamond");
  assert.ok(smRedir.redirects?.length >= 1);
  console.log("   resolved:", smRedir.title, "redirects:", JSON.stringify(smRedir.redirects));

  const smMiss = await run("get_page_summary(不存在的页面)", () =>
    client.call("get_page_summary", { title: "NoSuchPageZzz123" }),
  );
  assert.equal(smMiss.found, false);
  console.log("   ", smMiss.title, "→ found:false");

  const tx = await run("get_page_text(Diamond, max_chars=400)", () =>
    client.call("get_page_text", { title: "Diamond", max_chars: 400 }),
  );
  assert.equal(tx.found, true);
  assert.equal(tx.returned_chars, 400);
  assert.ok(tx.next_offset === 400 && tx.truncated === true);
  assert.ok(tx.total_chars > 400);
  console.log("   total_chars:", tx.total_chars, "next_offset:", tx.next_offset);

  const tx2 = await run("get_page_text(Diamond, offset=next_offset)", () =>
    client.call("get_page_text", { title: "Diamond", offset: tx.next_offset, max_chars: 400 }),
  );
  assert.equal(tx2.returned_chars, 400);
  assert.notEqual(tx2.text, tx.text);
  console.log("   ok, next_offset:", tx2.next_offset);

  const src = await run("get_page_source(Diamond)", () => client.call("get_page_source", { title: "Diamond" }));
  assert.equal(src.found, true);
  assert.ok(src.wikitext.includes("{{Infobox"));
  console.log("   total_chars:", src.total_chars, "head:", JSON.stringify(src.wikitext.slice(0, 40)));

  const secs = await run("list_sections(Diamond)", () => client.call("list_sections", { title: "Diamond" }));
  assert.ok(secs.count > 5 && secs.sections[0].index === 1);
  console.log("   count:", secs.count, "first:", JSON.stringify(secs.sections.slice(0, 3).map((x) => `${x.index}:${x.heading}`)));

  const sec1 = await run("get_page_source(Diamond, section=1)", () =>
    client.call("get_page_source", { title: "Diamond", section: 1 }),
  );
  assert.equal(sec1.section, 1);
  assert.ok(sec1.wikitext.startsWith("== Obtaining =="));
  assert.ok(sec1.total_chars < src.total_chars);
  console.log("   section 1 chars:", sec1.total_chars, "head:", JSON.stringify(sec1.wikitext.slice(0, 30)));

  const srcRedir = await run("get_page_source(Diamonds → 重定向)", () =>
    client.call("get_page_source", { title: "Diamonds" }),
  );
  assert.equal(srcRedir.found, true);
  assert.equal(srcRedir.title, "Diamond");
  console.log("   resolved:", srcRedir.title, "redirects:", JSON.stringify(srcRedir.redirects ?? null));

  const srcMiss = await run("get_page_source(不存在)", () => client.call("get_page_source", { title: "NoSuchPageZzz123" }));
  assert.equal(srcMiss.found, false);

  const info = await run("get_page_info(Diamond|Creeper|NoSuchPageZzz123)", () =>
    client.call("get_page_info", { titles: "Diamond|Creeper|NoSuchPageZzz123" }),
  );
  assert.equal(info.count, 3);
  assert.equal(info.found_count, 2);
  assert.ok(info.missing.includes("NoSuchPageZzz123"));
  const diamondInfo = info.pages.find((p) => p.title === "Diamond");
  assert.ok(diamondInfo.last_revision && diamondInfo.last_revision.revid > 0);
  console.log("   pages:", info.pages.map((p) => `${p.title}:${p.exists ? p.length : "missing"}`).join(", "));

  const cat = await run("list_category_members(Blocks)", () =>
    client.call("list_category_members", { category: "Blocks", limit: 5 }),
  );
  assert.ok(cat.count === 5 && cat.category === "Category:Blocks");
  console.log("   members:", cat.members.map((m) => m.title).join(", "), "| next:", Boolean(cat.next_continue));
  if (cat.next_continue) {
    const cat2 = await run("list_category_members(Blocks, 下一页)", () =>
      client.call("list_category_members", { category: "Blocks", limit: 5, continue_token: cat.next_continue }),
    );
    assert.equal(cat2.count, 5);
    assert.notEqual(cat2.members[0].title, cat.members[0].title);
    console.log("   page2 first:", cat2.members[0].title);
  }

  const rnd = await run("get_random_page(count=2)", () => client.call("get_random_page", { count: 2 }));
  assert.equal(rnd.count, 2);
  console.log("   ", rnd.pages.map((p) => p.title).join(" | "));

  const rc = await run("list_recent_changes(limit=3)", () => client.call("list_recent_changes", { limit: 3 }));
  assert.equal(rc.count, 3);
  assert.ok(rc.changes[0].timestamp >= rc.changes[1].timestamp);
  console.log("   latest:", rc.changes.map((c) => `${c.title} ${c.size_diff >= 0 ? "+" : ""}${c.size_diff}`).join(", "));

  const { code, stderr } = await client.close();
  assert.equal(code, 0, `服务退出码异常：${code}\n${stderr}`);
  console.log("\n真实 API 冒烟测试全部通过 ✅");
}

main().catch((err) => {
  console.error("\n❌ 冒烟测试失败：", err?.stack || err);
  process.exit(1);
});
