/*
 * Loon 节点阻断查询（generic）
 * 核心目标：以“当前本机网络 + 同运营商探针（样本门槛 ≥2）”为主，多地市/其他运营商/海外 TCP 拨测为对照，排查当前节点 VPS 是否被当前运营商阻断。
 */
const API = "https://api.globalping.io/v1/measurements";
const params = (typeof $environment !== "undefined" && $environment.params) || {};
const info = params.nodeInfo || {};
const name = params.node || info.name || "未知节点";

const TEST_URL = "http://www.gstatic.com/generate_204";
const TEST_TIMEOUT = 5000;
const DEADLINE = 75000; // 到时间必定输出结果，避免 Loon 因脚本超时报错
// 查询接口不经过被测节点，节点故障时不会牵连拨测
const ROUTES = [["按分流规则", undefined], ["直连", "DIRECT"]];

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"
}[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isIP = s => /^(?:\d{1,3}\.){3}\d{1,3}$/.test(String(s || "").trim()) || String(s || "").includes(":");

function normalizeCarrier(raw) {
  const s = String(raw || "");
  if (/电信|chinanet|china ?telecom|\bcn2\b/i.test(s)) return "电信";
  if (/联通|unicom/i.test(s)) return "联通";
  if (/移动|china ?mobile|\bcmcc\b|\bcmi\b|\bcmnet\b|铁通/i.test(s)) return "移动";
  if (/广电|广播电视|\bcbn\b|broadnet/i.test(s)) return "广电";
  return "";
}

function carrierOfProbe(p) {
  const asn = Number(p && p.asn);
  const net = String((p && p.network) || "").toLowerCase();
  if ([4134, 4809, 4811, 4812, 4813, 23724].includes(asn) || /chinanet|telecom/.test(net)) return "电信";
  if ([4837, 9929, 4808, 17621, 17816].includes(asn) || /unicom/.test(net)) return "联通";
  if ([9808, 56040, 56041, 56042, 56044, 56046, 56047, 56048, 58453, 58807, 24400, 24444, 24445].includes(asn) || /mobile/.test(net)) return "移动";
  return normalizeCarrier(net) || null;
}

function fetchVia(url, via, timeout = 8000) {
  return new Promise(resolve => {
    const opt = { url, timeout };
    if (via !== undefined) opt.node = via;
    $httpClient.get(opt, (err, resp, data) => {
      if (err || !resp) return resolve(null);
      resolve({ status: resp.status, body: String(data || "") });
    });
  });
}

function parseJsonSafe(str) {
  try { return JSON.parse(str); } catch (_) { return null; }
}

// ---- 本地大陆网络（IP + 地市 + 运营商） ----
async function getLocalCNInfo() {
  const [ipip, ipapi] = await Promise.all([
    fetchVia("http://myip.ipip.net", "DIRECT", 4000),
    fetchVia("http://ip-api.com/json?lang=zh-CN", "DIRECT", 4000)
  ]);
  const text = ipip && ipip.status === 200 ? ipip.body : "";
  const j = ipapi && ipapi.status === 200 ? parseJsonSafe(ipapi.body) : null;
  const d = j && j.status !== "fail" ? j : null;
  const ipMatch = text.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
  const from = (text.split("来自于：")[1] || "").trim();
  return {
    ip: (ipMatch && ipMatch[1]) || (d && d.query) || "未知",
    location: from.split(/\s+/).slice(0, 3).join(" ") || (d ? [d.country, d.regionName, d.city].filter(Boolean).join(" ") : "未知地市"),
    carrier: normalizeCarrier(from) || normalizeCarrier(d && (d.isp + " " + d.org + " " + d.as)) || "未知运营商"
  };
}

// ---- 本机实测 ----
let localHtml = "";
let proxyOk = false;
let proxyMs = 0;
let proxyTries = 0;
let localCN = null;

async function localTest() {
  localCN = await getLocalCNInfo();

  const attemptLog = [];
  while (!proxyOk && proxyTries < 2) {
    proxyTries++;
    const start = Date.now();
    const r = await fetchVia(TEST_URL, name, TEST_TIMEOUT);
    const elapsed = Date.now() - start;
    if (r && r.status === 204) {
      proxyOk = true;
      proxyMs = elapsed;
    } else {
      attemptLog.push(`${elapsed}ms`);
    }
  }

  const exitUrl = proxyOk
    ? "http://ip-api.com/json?lang=zh-CN"
    : `http://ip-api.com/json/${encodeURIComponent(info.address || "")}?lang=zh-CN`;
  const exitResp = await fetchVia(exitUrl, proxyOk ? name : "DIRECT", TEST_TIMEOUT);
  const d = exitResp && exitResp.status === 200 ? parseJsonSafe(exitResp.body) : null;
  const validD = d && d.status !== "fail" ? d : null;

  const statusText = proxyOk
    ? (proxyTries === 1 ? `🟢 可用（${proxyMs}ms）` : `🟡 不稳定（重试成功，${proxyMs}ms）`)
    : `🔴 不可用（2次均失败${attemptLog.length ? `：${attemptLog.join("/")}` : ""}）`;

  const localNetText = localCN && localCN.ip !== "未知"
    ? `✅ ${localCN.location.includes(localCN.carrier) ? localCN.location : localCN.location + " · " + localCN.carrier}`
    : (proxyOk ? "⚠️ 直连检测失败" : "❌ 可能异常");

  const note = !proxyOk && validD ? "（服务器）" : "";
  const exitLoc = validD ? [validD.country, validD.regionName, validD.city].filter(Boolean).join(" ") : "未获取到";

  localHtml = [
    "<b>本机实测</b>",
    `本机网络：${esc(localNetText)}`,
    `节点代理：${esc(statusText)}`,
    `节点 IP${note}：${esc((validD && validD.query) || (isIP(info.address) ? info.address : "未获取到"))}`,
    `节点位置：${esc(exitLoc)}`,
    `ISP：${esc((validD && validD.isp) || "未获取到")}`,
    ""
  ].join("<br>");
}

let finished = false;
const done = html => {
  if (finished) return;
  finished = true;
  $done({
    title: "节点阻断查询",
    htmlMessage: `<p style="text-align:center;font-family:-apple-system;font-size:15px;line-height:1.55"><br><b>${esc(name)}</b><br><br>${localHtml}${html}</p>`
  });
};

// ---- Globalping 路由与拨测 ----
let route = null;
let picking = null;

function send(method, url, body, via) {
  return new Promise((resolve, reject) => {
    const opt = { url, timeout: 8000, headers: { "Content-Type": "application/json" } };
    if (via !== undefined) opt.node = via;
    if (body) opt.body = JSON.stringify(body);
    $httpClient[method](opt, (err, resp, data) => {
      if (err) return reject(new Error(String(err)));
      if (!resp || resp.status >= 300) {
        return reject(new Error(`Globalping HTTP ${(resp && resp.status) || 0}：${String(data || "").slice(0, 120)}`));
      }
      const parsed = parseJsonSafe(data);
      if (!parsed) return reject(new Error("返回数据解析失败"));
      resolve(parsed);
    });
  });
}

async function pickRoute() {
  const errors = [];
  for (const [label, via] of ROUTES) {
    try {
      await send("get", "https://api.globalping.io/v1/limits", null, via);
      return (route = { via, label });
    } catch (e) {
      errors.push(`${label}：${/timeout/i.test(e.message) ? "超时" : e.message.slice(0, 50)}`);
    }
  }
  throw new Error("三条线路均无法访问 Globalping（" + errors.join("；") + "）");
}

async function request(method, url, body) {
  if (!route) await (picking = picking || pickRoute());
  try {
    return await send(method, url, body, route.via);
  } catch (e) {
    if (method.toLowerCase() !== "get") throw e;
    await sleep(600);
    return send(method, url, body, route.via);
  }
}

async function probe(locations, showAsnInLine) {
  const created = await request("post", API, {
    type: "ping",
    target: info.address,
    locations,
    measurementOptions: { packets: 3, protocol: "TCP", port: Number(info.port) }
  });
  let res = created;
  for (let i = 0; i < 16; i++) {
    await sleep(1500);
    res = await request("get", `${API}/${created.id}`);
    if (res.status !== "in-progress") break;
  }

  const list = (res.results || []).filter(
    x => x && x.result && x.result.status === "finished" && x.result.stats && x.result.stats.total > 0
  );

  const items = list.map(x => ({
    carrier: carrierOfProbe(x.probe),
    ok: x.result.stats.rcv > 0,
    city: (x.probe && x.probe.city) || "未知",
    asn: x.probe && x.probe.asn,
    avg: x.result.stats.avg,
    loss: x.result.stats.rcv < x.result.stats.total
  }));

  return {
    items,
    total: items.length,
    ok: items.filter(x => x.ok).length,
    lines: items.map(x => {
      const metric = x.ok ? `${Math.round(x.avg)}ms` : "超时";
      if (showAsnInLine) {
        return `${x.ok ? (x.loss ? "⚠️" : "✅") : "❌"} ${esc(x.city)} AS${esc(x.asn || "?")} ${metric}`;
      }
      const tag = x.carrier ? ` ${x.carrier}` : "";
      return `${x.ok ? (x.loss ? "⚠️" : "✅") : "❌"} ${esc(x.city)}${esc(tag)} ${metric}`;
    })
  };
}

// 按运营商 ASN 定向取探针，保证每家尽量有样本
async function probeCN() {
  const want = [[4134, 3], [4812, 1], [4837, 3], [4808, 1], [9808, 3], [56040, 1], [56041, 1]]
    .map(([asn, limit]) => ({ country: "CN", asn, limit }));
  try {
    const r = await probe(want, false);
    if (r.total >= 4) return r;
  } catch (e) {
    console.log("carrier probe fallback:", e.message);
  }
  return probe([{ country: "CN", limit: 12 }], false);
}

function summarizeCarriers(items, localCarrier) {
  return ["电信", "联通", "移动", "广电"].map(c => {
    const g = items.filter(x => x.carrier === c);
    if (!g.length) return c === "广电" ? null : `⚪️ ${c} 无探针`;
    const ok = g.filter(x => x.ok).length;
    const mark = c === localCarrier ? " [本机]" : "";
    return `${ok ? "✅" : "❌"} ${c}${mark} ${ok}/${g.length}`;
  }).filter(Boolean).join("<br>");
}

// ---- 同运营商加权 + 样本门槛归因 ----
function diagnose(cn, abroad) {
  const netDown = !localCN || localCN.ip === "未知";
  if (!proxyOk && netDown) return "本机直连检测失败，请先检查当前网络再重试";
  if (!cn.total || !abroad.total) return "探针样本不足，仅参考本机实测";

  const carrier = normalizeCarrier(localCN && localCN.carrier);
  const same = carrier ? cn.items.filter(x => x.carrier === carrier) : [];
  const sameOk = same.filter(x => x.ok).length;
  const reliable = same.length >= 2;
  const otherOk = cn.items.some(x => x.carrier !== carrier && x.ok);
  const lossy = cn.items.filter(x => x.loss).length;

  if (proxyOk) {
    if (cn.ok === 0) return "节点可用；大陆探针全超时，可能是探针偏差或域名解析差异";
    if (reliable && sameOk === 0) return `节点可用；${carrier}探针全超时，可能与你所在线路不同`;
    if (lossy > cn.total / 3) return "节点可用，但多个大陆探针丢包，线路可能不稳";
    return "✅ 节点正常，未发现阻断";
  }

  if (cn.ok === 0 && abroad.ok === 0) return "服务器离线、端口未开或防火墙拦截";
  if (abroad.ok === 0) return "大陆可连但海外全超时，服务器可能限制了来源地区";
  if (cn.ok === 0) return "疑似被墙：大陆全部超时，海外可达";
  if (reliable && sameOk === 0 && otherOk) return `疑似被${carrier}单独阻断：${carrier}全超时，其他运营商可达`;
  if (reliable && sameOk > 0) return "端口能连但代理失败：优先检查节点参数、证书和服务端，也可能是协议被干扰";
  return "本机代理不通，同运营商样本不足，换个网络复查";
}

async function main() {
  if (!info.address || !info.port) {
    return done("未取得节点地址/端口。<br>请在节点上长按运行，并更新 Loon。");
  }
  await localTest();

  const udp = /hysteria|tuic|wireguard/i.test(String(info.type || ""));
  if (udp) return done("UDP 协议不做 TCP 拨测，仅参考本机代理实测");

  try {
    const [cn, abroad] = await Promise.all([
      probeCN(),
      probe([
        { country: "JP", limit: 1 },
        { country: "US", limit: 1 },
        { country: "SG", limit: 1 },
        { country: "DE", limit: 1 }
      ], true)
    ]);

    const localCarrier = normalizeCarrier(localCN && localCN.carrier);
    const sameGroup = localCarrier ? cn.items.filter(x => x.carrier === localCarrier) : [];
    const sampleNote = localCarrier
      ? `同运营商样本：${localCarrier} ${sameGroup.filter(x => x.ok).length}/${sameGroup.length}${sameGroup.length < 2 ? "（样本<2，降级参考）" : ""}`
      : "同运营商样本：未识别本机运营商";

    const reason = diagnose(cn, abroad);
    const domainNote = isIP(info.address) ? "" : "（域名目标，需留意 DNS 差异）";
    const detail = [
      `<b>诊断：${esc(reason)}</b>`,
      `${esc(sampleNote)}`,
      `TCP 端口拨测${domainNote}`,
      summarizeCarriers(cn.items, localCarrier),
      `<br>大陆 ${cn.ok}/${cn.total}`,
      cn.lines.join("<br>"),
      `<br>海外 ${abroad.ok}/${abroad.total}`,
      abroad.lines.join("<br>")
    ].join("<br>");

    done(detail);
  } catch (e) {
    done(`TCP 拨测失败：${esc(e.message)}`);
  }
}

const watchdog = setTimeout(() => done("查询超时，仅显示已完成的部分，请稍后重试"), DEADLINE);
main()
  .catch(e => done(`脚本出错：${esc(e && e.message)}`))
  .then(() => clearTimeout(watchdog));
