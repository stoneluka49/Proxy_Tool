/*
 * Loon 节点阻断查询（generic）
 * 原理：用 Globalping 分别从中国大陆和海外探针对节点的 地址:端口 做 TCP 拨测
 */
const API = "https://api.globalping.io/v1/measurements";
const params = (typeof $environment !== "undefined" && $environment.params) || {};
const info = params.nodeInfo || {};
const name = params.node || info.name || "未知节点";

const esc = s => String(s).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
// ---- 本机当前网络实测 ----
let localHtml = "";
// 与 Loon 配置 [General] 里的 proxy-test-url、test-timeout 保持一致，结果才可比
const TEST_URL = "http://www.gstatic.com/generate_204";
const TEST_TIMEOUT = 5000;
let ok = false, ms = 0, tries = 0;

function fetchVia(url, via, timeout) {
  return new Promise(resolve => $httpClient.get({ url, node: via, timeout: timeout || 8000 },
    (err, resp, data) => resolve(err ? null : { status: resp.status, body: String(data || "") })));
}

async function localTest() {
  const me = await fetchVia("http://myip.ipip.net", "DIRECT");
  const carrier = me && (me.body.match(/移动|联通|电信|广电|铁通/) || [])[0];
  while (!ok && tries < 2) {
    tries++;
    const start = Date.now();
    const r = await fetchVia(TEST_URL, name, TEST_TIMEOUT);
    ok = !!r && r.status === 204;
    ms = Date.now() - start;
  }

  // 节点可用时查出口信息；不可用时改为直连查询节点服务器地址的归属
  let d = null;
  const q = ok
    ? await fetchVia("http://ip-api.com/json?lang=zh-CN", name, TEST_TIMEOUT)
    : await fetchVia(`http://ip-api.com/json/${encodeURIComponent(info.address || "")}?lang=zh-CN`, "DIRECT", TEST_TIMEOUT);
  try { d = JSON.parse(q.body); } catch (e) {}
  if (d && d.status === "fail") d = null;

  const status = ok
    ? (tries === 1 ? `🟢 可用（${ms} ms）` : "🟡 不稳定（重试才成功）")
    : "🔴 不可用（两次均失败）";
  const net = me ? `✅ 正常${carrier ? "（" + carrier + "）" : ""}` : (ok ? "⚠️ 直连检测失败" : "❌ 可能异常");
  const show = v => esc(v || "未获取到");
  const note = !ok && d ? "（服务器）" : "";
  localHtml = `<b>本机实测</b><br>节点代理：${status}<br>节点 IP${note}：${show(d && d.query)}<br>节点位置：${show(d && [d.country, d.regionName, d.city].filter(Boolean).join(" "))}<br>ISP：${show(d && d.isp)}<br>本机网络：${net}<br><br>`;
}

const done = html => $done({ title: "节点阻断查询", htmlMessage:
  `<p style="text-align:center;font-family:-apple-system;font-size:15px"><br><b>${esc(name)}</b><br><br>${localHtml}${html}</p>` });

// API 只负责下发和读取拨测任务，走哪条线路不影响探针结果，所以依次尝试
const ROUTES = [["按分流规则", undefined], ["当前节点", name], ["直连", "DIRECT"]];
let route = null;

function send(method, url, body, via) {
  return new Promise((resolve, reject) => {
    const opt = { url, timeout: 8000, headers: { "Content-Type": "application/json" } };
    if (via) opt.node = via;
    if (body) opt.body = JSON.stringify(body);
    $httpClient[method](opt, (err, resp, data) => {
      if (err) return reject(new Error(String(err)));
      if (resp.status >= 300) return reject(new Error(`Globalping HTTP ${resp.status}：${String(data).slice(0, 150)}`));
      try { resolve(JSON.parse(data)); } catch (e) { reject(new Error("返回数据解析失败")); }
    });
  });
}

let picking = null;
async function pickRoute() {
  const errors = [];
  for (const [label, via] of ROUTES) {
    try {
      await send("get", "https://api.globalping.io/v1/limits", null, via);
      return (route = { via });
    } catch (e) {
      console.log(`${label}: ${e.message}`);
      errors.push(`${label}：${/timeout/i.test(e.message) ? "超时" : e.message.slice(0, 60)}`);
    }
  }
  throw new Error("三条线路都无法访问 Globalping（" + errors.join("；") + "）");
}

async function request(method, url, body) {
  if (!route) await (picking = picking || pickRoute());
  try { return await send(method, url, body, route.via); }
  catch (e) {
    if (method !== "get") throw e;
    return send(method, url, body, route.via);
  }
}

// 按 ASN / 网络名识别三大运营商
function carrierOf(p) {
  const n = String(p.network || "").toLowerCase();
  if ([4134, 4809, 4811, 4812, 23724].includes(p.asn) || /chinanet|telecom/.test(n)) return "电信";
  if ([4837, 9929, 4808, 17621, 17816].includes(p.asn) || /unicom/.test(n)) return "联通";
  if ([9808, 56040, 56041, 56042, 56044, 56046, 56047, 56048, 24400, 24444, 24445].includes(p.asn) || /mobile/.test(n)) return "移动";
  return null;
}

// 优先用家庭宽带探针，没有时退回任意大陆探针
async function probeCN() {
  try {
    const r = await probe([{ country: "CN", tags: ["eyeball-network"], limit: 12 }]);
    if (r.total) return r;
  } catch (e) { console.log(e.message); }
  return probe([{ country: "CN", limit: 12 }]);
}

function byCarrier(items) {
  return ["电信", "联通", "移动"].map(c => {
    const g = items.filter(x => x.carrier === c);
    const ok = g.filter(x => x.ok).length;
    return g.length ? `${ok ? "✅" : "❌"} ${c} ${ok}/${g.length}` : `⚪️ ${c} 无探针`;
  }).join("<br>");
}

// 节点的 SNI 与服务器地址不同且脚本取不到时，在这里手动填：{ "节点名": "sni.example.com" }
const SNI_OVERRIDE = {};
const sni = SNI_OVERRIDE[name] || info.sni || info.tlsName || info["tls-name"] || info.peer || info.host || info.address;

// 用同一批探针（复用 TCP 测量 ID）向节点端口发 HTTPS 请求
async function httpProbe(tcpId) {
  const { id } = await request("post", API, {
    type: "http", target: info.address, locations: tcpId,
    measurementOptions: { protocol: "HTTPS", port: Number(info.port), request: { method: "HEAD", path: "/", host: sni } }
  });
  let res;
  for (let i = 0; i < 12; i++) {
    await sleep(1500);
    res = await request("get", `${API}/${id}`);
    if (res.status !== "in-progress") break;
  }
  const list = (res.results || []).filter(x => x.result.status !== "in-progress" && x.result.status !== "offline");
  const good = x => x.result.status === "finished" && !!x.result.statusCode;
  return {
    total: list.length,
    ok: list.filter(good).length,
    lines: list.map(x => `${good(x) ? "✅" : "❌"} ${esc(x.probe.city)} AS${x.probe.asn}　${good(x)
      ? "HTTP " + x.result.statusCode
      : esc(String(x.result.rawOutput || "无响应").split("\n")[0].slice(0, 40))}`)
  };
}

async function probe(locations) {
  const { id } = await request("post", API, {
    type: "ping", target: info.address, locations,
    measurementOptions: { packets: 3, protocol: "TCP", port: Number(info.port) }
  });
  let res;
  for (let i = 0; i < 12; i++) {
    await sleep(1500);
    res = await request("get", `${API}/${id}`);
    if (res.status !== "in-progress") break;
  }
  const list = (res.results || []).filter(x => x.result.status === "finished" && x.result.stats && x.result.stats.total > 0);
  return {
    id,
    items: list.map(x => ({ carrier: carrierOf(x.probe), ok: x.result.stats.rcv > 0 })),
    total: list.length,
    ok: list.filter(x => x.result.stats.rcv > 0).length,
    lines: list.map(x => {
      const s = x.result.stats;
      return `${s.rcv > 0 ? "✅" : "❌"} ${esc(x.probe.city)} AS${x.probe.asn}　${s.rcv > 0 ? Math.round(s.avg) + " ms" : "超时"}`;
    })
  };
}

(async () => {
  if (!info.address || !info.port) return done("未取得节点地址/端口。<br>请在节点上长按运行，并更新 Loon。");
  await localTest();
  const udp = /hysteria|tuic|wireguard/i.test(String(info.type || ""));
  const show = (reason, detail) => done(`${reason ? reason + "<br><br>" : ""}${detail || ""}`);
  if (udp) return show("UDP 协议不做 TCP 拨测，只看代理实测");

  try {
    const [cn, abroad] = await Promise.all([
      probeCN(),
      probe([{ country: "JP", limit: 1 }, { country: "US", limit: 1 }, { country: "SG", limit: 1 }, { country: "DE", limit: 1 }])
    ]);
    // TLS 类节点再做 HTTPS 请求测试
    let web = null, webHtml = "";
    if (/trojan|vless|vmess|anytls|https|naive/i.test(String(info.type || ""))) {
      try {
        const [c, a] = await Promise.all([httpProbe(cn.id), httpProbe(abroad.id)]);
        web = { cn: c, abroad: a };
        webHtml = `<br><br>HTTPS 请求（SNI：${esc(sni)}）<br>大陆 ${c.ok}/${c.total}<br>${c.lines.join("<br>")}<br><br>海外 ${a.ok}/${a.total}<br>${a.lines.join("<br>")}`;
      } catch (e) {
        webHtml = `<br><br>HTTPS 请求测试失败：${esc(e.message)}`;
      }
    }
    // 代理实测决定能不能用；TCP 拨测只用来分析原因
    let reason = "";
    if (!cn.total || !abroad.total) reason = "探针数据不足，无法分析原因";
    else if (!ok) {
      if (!cn.ok && !abroad.ok) reason = "原因推测：服务器宕机、端口未开或防火墙拦截";
      else if (!cn.ok) reason = "原因推测：IP 或端口在大陆方向被阻断";
      else if (web && web.abroad.ok && web.cn.total && !web.cn.ok) reason = "原因推测：TCP 能通，但大陆的 HTTPS 请求全部失败，疑似 TLS / SNI 干扰";
      else reason = "端口能连上但代理不通：可能是协议被干扰、节点参数错误、证书过期或服务端异常";
    } else if (!cn.ok) reason = "大陆探针均超时，但你当前网络可用";
    show(reason, `TCP 端口拨测（不代表节点可用）<br>${byCarrier(cn.items)}<br><br>大陆 ${cn.ok}/${cn.total}<br>${cn.lines.join("<br>")}<br><br>海外 ${abroad.ok}/${abroad.total}<br>${abroad.lines.join("<br>")}${webHtml}`);
  } catch (e) {
    show(`TCP 拨测失败：${esc(e.message)}`);
  }
})();
