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
function fetchVia(url, via) {
  return new Promise(resolve => $httpClient.get({ url, node: via, timeout: 8000 },
    (err, resp, data) => resolve(err ? null : { status: resp.status, body: String(data || "") })));
}

async function localTest() {
  const me = await fetchVia("http://myip.ipip.net", "DIRECT");
  const carrier = me && (me.body.match(/移动|联通|电信|广电|铁通/) || [])[0];
  const isOk = r => !!r && r.status === 204;
  let ok = isOk(await fetchVia("http://www.gstatic.com/generate_204", name));
  if (!ok) ok = isOk(await fetchVia("http://cp.cloudflare.com/generate_204", name));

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
  const type = String(info.type || "");
  if (/hysteria|tuic|wireguard/i.test(type)) return done(`${esc(type)} 走 UDP，TCP 拨测无法判断是否阻断。`);
  try {
    const [cn, abroad] = await Promise.all([
      probe([{ country: "CN", limit: 6 }]),
      probe([{ country: "JP", limit: 1 }, { country: "US", limit: 1 }, { country: "SG", limit: 1 }, { country: "DE", limit: 1 }])
    ]);
    let verdict;
    if (!cn.total || !abroad.total) verdict = "⚪️ 探针数据不足，无法判断";
    else if (cn.ok === 0 && abroad.ok === 0) verdict = "⚫️ 国内外都不通：服务器宕机、端口未开或防火墙拦截";
    else if (cn.ok === 0) verdict = "🔴 疑似被阻断：海外可达，大陆全部超时";
    else if (abroad.ok > 0 && cn.ok / cn.total < 0.5) verdict = "🟡 部分地区/运营商不通";
    else if (abroad.ok === 0) verdict = "🟡 大陆可达、海外不通（可能限制了来源地区）";
    else verdict = "🟢 未发现 TCP 阻断";
    done(`<b>${verdict}</b><br><br>大陆 ${cn.ok}/${cn.total}<br>${cn.lines.join("<br>")}<br><br>海外 ${abroad.ok}/${abroad.total}<br>${abroad.lines.join("<br>")}`);
  } catch (e) {
    done(`查询失败：${esc(e.message)}`);
  }
})();
