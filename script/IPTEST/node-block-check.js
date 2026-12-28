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

  // 按节点记录各运营商最近一次结果，换网络后再跑即可对比
  const key = `block-check:${info.address}:${info.port}`;
  let history = {};
  try { history = JSON.parse($persistentStore.read(key) || "{}"); } catch (e) {}
  if (carrier) {
    history[carrier] = { ok, time: Date.now() };
    $persistentStore.write(JSON.stringify(history), key);
  }
  const rows = Object.keys(history).map(c => {
    const h = history[c], t = new Date(h.time);
    return `${h.ok ? "✅" : "❌"} ${c}　${t.getMonth() + 1}/${t.getDate()} ${t.getHours()}:${String(t.getMinutes()).padStart(2, "0")}`;
  });
  const good = Object.keys(history).filter(c => history[c].ok);
  let hint = "";
  if (!carrier) hint = "未识别出运营商（Wi‑Fi/流量是否为国内网络？），本次不记录";
  else if (ok) hint = `${carrier}网络下节点可用`;
  else if (good.length) hint = `${good.join("、")}可用而${carrier}不通：问题很可能在${carrier}到服务器的线路上`;
  else hint = `${carrier}下不通；换另一个运营商再查一次才能对比`;
  localHtml = `<b>本机实测：${hint}</b><br>${rows.join("<br>")}<br><br>`;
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
  const proxy = ok
    ? (tries === 1 ? `🟢 节点可用（${ms} ms）` : "🟡 节点不稳定：第一次超时，重试才成功")
    : "🔴 节点不可用：代理实测两次均失败";
  let exit = "";
  if (ok) {
    const r = await fetchVia("http://ip-api.com/json?lang=zh-CN", name, TEST_TIMEOUT);
    try {
      const d = JSON.parse(r.body);
      exit = `出口：${esc(d.query)}　${esc(d.country)} ${esc(d.city)}<br>${esc(d.isp)}<br>`;
    } catch (e) {}
  }
  const show = (reason, detail) => done(`<b>${proxy}</b><br>${exit}${reason ? "<br>" + reason : ""}<br><br>${detail || ""}`);
  if (udp) return show("UDP 协议不做 TCP 拨测，只看代理实测");

  try {
    const [cn, abroad] = await Promise.all([
      probeCN(),
      probe([{ country: "JP", limit: 1 }, { country: "US", limit: 1 }, { country: "SG", limit: 1 }, { country: "DE", limit: 1 }])
    ]);
    // 代理实测决定能不能用；TCP 拨测只用来分析原因
    let reason = "";
    if (!cn.total || !abroad.total) reason = "探针数据不足，无法分析原因";
    else if (!ok) {
      if (!cn.ok && !abroad.ok) reason = "原因推测：服务器宕机、端口未开或防火墙拦截";
      else if (!cn.ok) reason = "原因推测：IP 或端口在大陆方向被阻断";
      else reason = "端口能连上但代理不通：可能是协议被干扰、节点参数错误、证书过期或服务端异常";
    } else if (!cn.ok) reason = "大陆探针均超时，但你当前网络可用";
    show(reason, `TCP 端口拨测（不代表节点可用）<br>${byCarrier(cn.items)}<br><br>大陆 ${cn.ok}/${cn.total}<br>${cn.lines.join("<br>")}<br><br>海外 ${abroad.ok}/${abroad.total}<br>${abroad.lines.join("<br>")}`);
  } catch (e) {
    show(`TCP 拨测失败：${esc(e.message)}`);
  }
})();
