/*
 * Loon 节点解锁查询（generic）
 * 所有请求都通过长按选中的节点发出；结果为未登录状态下的网页可用性判断
 */
const params = (typeof $environment !== "undefined" && $environment.params) || {};
const node = params.node || (params.nodeInfo && params.nodeInfo.name);
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const esc = s => String(s).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const pick = (s, re) => { const m = String(s || "").match(re); return m ? m[1] : ""; };

const START = Date.now();

function once(url, extra) {
  return new Promise((resolve, reject) => {
    const opt = Object.assign({ url, node, timeout: 10000, "auto-cookie": false,
      headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9" } }, extra || {});
    $httpClient.get(opt, (err, resp, data) =>
      err ? reject(new Error(String(err))) : resolve({ status: resp.status, headers: resp.headers || {}, body: String(data || "") }));
  });
}

// 失败后重试一次；总耗时超过 45 秒就不再重试，保证能弹出结果
async function get(url, extra) {
  try { return await once(url, extra); }
  catch (e) {
    console.log(`${url} -> ${e.message}`);
    if (Date.now() - START > 45000) throw e;
    return once(url, extra);
  }
}

const reason = m => /timeout|timed out/i.test(m) ? "超时" : (pick(m, /NSLocalizedDescription=([^,}]+)/) || m).slice(0, 60);
const yes = r => "✅ 可用" + (r ? `（${r}）` : "");
const no = t => "❌ " + (t || "不可用");
const unknown = t => "⚠️ 无法判断" + (t ? `（${t}）` : "");

async function exit() {
  const r = await get("https://www.cloudflare.com/cdn-cgi/trace");
  return `${pick(r.body, /ip=(.+)/)}（${pick(r.body, /loc=(\w+)/)}）`;
}

// 对比普通出口与 AI 域名看到的来源 IP，识别服务端分流 / WARP / DNS 解锁
async function trace(host) {
  const r = await get(`https://${host}/cdn-cgi/trace`);
  const t = { ip: pick(r.body, /^ip=(.+)$/m), loc: pick(r.body, /^loc=(\w+)/m), warp: pick(r.body, /^warp=(\w+)/m) };
  if (!t.ip) throw new Error("trace 无数据");
  return t;
}

async function aiRoute() {
  const base = await trace("www.cloudflare.com");
  const lines = [];
  for (const [label, host] of [["ChatGPT", "chatgpt.com"], ["Claude", "claude.ai"]]) {
    try {
      const t = await trace(host);
      const isWarp = /^(on|plus)$/.test(t.warp) || /^(104\.28\.|2a09:bac)/i.test(t.ip);
      let kind;
      if (isWarp) kind = "WARP";
      else if (t.ip === base.ip) kind = "与默认出口相同";
      else if (t.ip.includes(":") !== base.ip.includes(":")) kind = "IPv4/IPv6 不同，无法确定是否分流";
      else kind = "分流 / DNS 解锁";
      lines.push(`${label}：${kind}（${t.loc}）${kind === "与默认出口相同" ? "" : " " + t.ip}`);
    } catch (e) {
      lines.push(`${label}：未测出`);
    }
  }
  return "\n" + lines.join("\n");
}

async function netflix() {
  const [a, b] = await Promise.all(["81280792", "70143836"].map(id => get(`https://www.netflix.com/title/${id}`)));
  const region = pick(a.body + b.body, /"id":"([A-Z]{2})","countryName"/);
  if (a.status === 200 || b.status === 200) return yes(region);
  if (a.status === 404 && b.status === 404) return "🟡 仅自制剧";
  if (a.status === 403 || b.status === 403) return no();
  return unknown("HTTP " + a.status);
}

async function youtube() {
  const r = await get("https://www.youtube.com/premium", { headers: { "User-Agent": UA, "Accept-Language": "en", "Cookie": "SOCS=CAI" } });
  if (r.status !== 200) return unknown("HTTP " + r.status);
  const region = pick(r.body, /"INNERTUBE_CONTEXT_GL":"([A-Z]{2})"/) || pick(r.body, /"countryCode":"([A-Z]{2})"/);
  if (region === "CN" || /Premium is not available in your country/i.test(r.body)) return no("Premium 不可用");
  return /ad-free/i.test(r.body) ? yes(region) : unknown(region);
}

// 三个地址分别请求，某一个连不上不影响其余结果
// ChatGPT / Claude 官方不支持的常见地区（按 AI 域名实际看到的地区判断）
const AI_BLOCKED = ["CN", "HK", "MO", "RU", "IR", "KP"];

async function chatgpt() {
  const safe = (url, extra) => get(url, extra).catch(() => null);
  const trace = await safe("https://chatgpt.com/cdn-cgi/trace");
  const web = await safe("https://api.openai.com/compliance/cookie_requirements", { headers: { "User-Agent": UA, "Authorization": "Bearer null" } });
  const app = await safe("https://ios.chat.openai.com/");
  if (!trace && !web && !app) throw new Error("Request timeout");

  const region = trace ? pick(trace.body, /loc=(\w+)/) : "";
  const tail = region ? `（${region}）` : "";
  const webOk = web ? !/unsupported_country/i.test(web.body) : null;
  const appOk = app ? !/VPN|unsupported_country/i.test(app.body) : null;
  if (AI_BLOCKED.includes(region)) return no(`地区不支持 ${region}`);
  if (webOk === false && appOk === false) return no();
  if (webOk && appOk) return yes(region);
  if (webOk) return appOk === false ? "🟡 仅网页" + tail : "✅ 网页可用" + tail + "，App 未测出";
  if (appOk) return webOk === false ? "🟡 仅 App" + tail : "✅ App 可用" + tail + "，网页未测出";
  if (webOk === false) return "❌ 网页不可用，App 未测出";
  if (appOk === false) return "❌ App 不可用，网页未测出";
  return unknown(region);
}

async function claude() {
  const r = await get("https://claude.ai/", { "auto-redirect": false });
  const to = r.headers.Location || r.headers.location || "";
  if (/unavailable-in-region/.test(to + r.body)) return no("地区不支持");
  const t = await get("https://claude.ai/cdn-cgi/trace");
  const region = pick(t.body, /loc=(\w+)/);
  if (AI_BLOCKED.includes(region)) return no(`地区不支持 ${region}`);
  if (r.status === 200 || (r.status >= 300 && r.status < 400)) return yes(region);
  return unknown("HTTP " + r.status);
}

// 按 Gemini 识别到的国家/地区判断（不代表账号一定可用）
async function gemini() {
  const r = await get("https://gemini.google.com/");
  const code = pick(r.body, /,2,1,200,"([A-Z]{3})"/);
  if (!code) return unknown("未识别到地区");
  const short = { USA: "US", HKG: "HK", TWN: "TW", JPN: "JP", SGP: "SG", KOR: "KR", GBR: "GB", DEU: "DE", FRA: "FR", NLD: "NL", CAN: "CA", AUS: "AU", CHN: "CN", RUS: "RU", IRN: "IR", PRK: "KP" };
  const region = short[code] || code;
  return ["CHN", "RUS", "IRN", "PRK"].includes(code) ? no(`地区不支持 ${region}`) : `✅ 地区支持（${region}）`;
}

async function tiktok() {
  const r = await get("https://www.tiktok.com/");
  const region = pick(r.body, /"region":"([A-Z]{2})"/);
  return region ? "🌐 识别地区 " + region : unknown("HTTP " + r.status);
}

(async () => {
  if (!node) return $done({ title: "节点解锁查询", htmlMessage: "<p>请在节点上长按运行本脚本</p>" });
  const items = [["出口 IP", exit], ["AI 线路", aiRoute], ["Netflix", netflix], ["YouTube", youtube], ["ChatGPT", chatgpt], ["Claude", claude], ["Gemini", gemini], ["TikTok", tiktok]];
  // 最多同时检测 2 项，避免大量并发握手导致超时
  const rows = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      const [label, fn] = items[i];
      try { rows[i] = `<b>${label}</b>：${esc(await fn()).replace(/\n/g, "<br>")}`; }
      catch (e) { rows[i] = `<b>${label}</b>：⚠️ 请求失败（${esc(reason(e.message))}）`; }
    }
  };
  await Promise.all([worker(), worker()]);
  $done({ title: "节点解锁查询", htmlMessage:
    `<p style="text-align:center;font-family:-apple-system;font-size:15px"><br><b>${esc(node)}</b><br><br>${rows.join("<br><br>")}</p>` });
})();
