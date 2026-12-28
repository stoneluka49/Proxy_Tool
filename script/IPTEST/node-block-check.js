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
const ROUTES = [
  ["按分流规则", undefined],
  ["当前节点", name],
  ["直连", "DIRECT"]
];

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"
}[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isIP = s => /^(?:\d{1,3}\.){3}\d{1,3}$/.test(String(s || "").trim()) || String(s || "").includes(":");

function normalizeCarrier(raw) {
  const s = String(raw || "");
  if (/电信|chinanet|ct|163|cn2/i.test(s)) return "电信";
  if (/联通|unicom|cu|169|9929/i.test(s)) return "联通";
  if (/移动|mobile|cmcc|cmi/i.test(s)) return "移动";
  if (/广电|cbn|广播电视/i.test(s)) return "广电";
  if (/铁通|crc/i.test(s)) return "铁通";
  return "";
}

function carrierOfProbe(p) {
  const asn = Number(p && p.asn);
  const net = String((p && p.network) || "").toLowerCase();
  if ([4134, 4809, 4811, 4812, 4813, 23724].includes(asn) || /chinanet|telecom/.test(net)) return "电信";
  if ([4837, 9929, 4808, 17621, 17816].includes(asn) || /unicom/.test(net)) return "联通";
  if ([9808, 56040, 56041, 56042, 56044, 56046, 56047, 56048, 24400, 24444, 24445].includes(asn) || /mobile/.test(net)) return "移动";
  if ([58807].includes(asn) || /广播|cbn/.test(net)) return "广电";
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
  const pcon = await fetchVia("http://whois.pconline.com.cn/ipJson.jsp?json=true", "DIRECT", 4000);
  if (pcon && pcon.status === 200) {
    const j = parseJsonSafe(pcon.body);
    if (j && j.ip) {
      const addr = String(j.addr || "").trim();
      const parts = addr.split(/\s+/);
      const carrier = normalizeCarrier(parts[1] || addr);
      const region = [j.pro, j.city].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(" ");
      return {
        ip: j.ip,
        location: region || parts[0] || "未知地市",
        carrier: carrier || (parts[1] || "未知运营商")
      };
    }
  }

  const [ipip, ipapi] = await Promise.all([
    fetchVia("http://myip.ipip.net", "DIRECT", 4000),
    fetchVia("http://ip-api.com/json?lang=zh-CN", "DIRECT", 4000)
  ]);
  const j = ipapi && ipapi.status === 200 ? parseJsonSafe(ipapi.body) : null;
  const ipMatch = ipip && ipip.body.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
  const carrier =
    normalizeCarrier(ipip && ipip.body) ||
    normalizeCarrier(j && (j.isp || j.org)) ||
    (j && j.isp) ||
    "未知运营商";
  const location = j && j.status !== "fail"
    ? [j.country, j.regionName, j.city].filter(Boolean).join(" ")
    : "未知地市";
  return {
    ip: (j && j.query) || (ipMatch && ipMatch[1]) || "未知",
    location,
    carrier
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
    ? `✅ ${localCN.location} · ${localCN.carrier}`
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

const done = html => $done({
  title: "节点阻断查询",
  htmlMessage: `<p style="text-align:center;font-family:-apple-system;font-size:15px;line-height:1.55"><br><b>${esc(name)}</b><br><br>${localHtml}${html}</p>`
});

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
    avg: x.result.stats.avg
  }));

  return {
    items,
    total: items.length,
    ok: items.filter(x => x.ok).length,
    lines: items.map(x => {
      const metric = x.ok ? `${Math.round(x.avg)}ms` : "超时";
      if (showAsnInLine) {
        return `${x.ok ? "✅" : "❌"} ${esc(x.city)} AS${esc(x.asn || "?")} ${metric}`;
      }
      const tag = x.carrier ? ` ${x.carrier}` : "";
      return `${x.ok ? "✅" : "❌"} ${esc(x.city)}${esc(tag)} ${metric}`;
    })
  };
}

async function probeCN() {
  try {
    const r = await probe([{ country: "CN", tags: ["eyeball-network"], limit: 12 }], false);
    if (r.total >= 2) return r;
  } catch (e) {
    console.log("eyeball probe fallback:", e.message);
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
  if (!cn.total || !abroad.total) return "探针样本不足，仅参考本机实测";

  const localCarrier = normalizeCarrier(localCN && localCN.carrier);
  const sameGroup = localCarrier ? cn.items.filter(x => x.carrier === localCarrier) : [];
  const otherGroup = localCarrier ? cn.items.filter(x => x.carrier && x.carrier !== localCarrier) : cn.items;

  const sameCount = sameGroup.length;
  const sameOk = sameGroup.filter(x => x.ok).length;
  const sameReliable = sameCount >= 2;
  const sameAllFail = sameReliable && sameOk === 0;
  const otherAnyOk = otherGroup.some(x => x.ok);

  if (!proxyOk) {
    if (cn.ok === 0 && abroad.ok === 0) {
      return "服务器离线、端口未监听或入站防火墙拦截";
    }
    if (sameAllFail && otherAnyOk && abroad.ok > 0) {
      return `高概率被当前运营商（${localCarrier}）单线阻断`;
    }
    if (cn.ok === 0 && abroad.ok > 0) {
      return sameReliable
        ? `大概率被墙（${localCarrier} 及大陆方向均阻断，海外可达）`
        : `大概率被墙（大陆方向阻断，但${localCarrier || "本机运营商"}探针仅 ${sameCount} 个）`;
    }
    if (sameReliable && sameOk > 0 && abroad.ok > 0) {
      return `端口通但代理失败（疑似协议识别/TLS 干扰/节点过载，非单纯 ${localCarrier} 封锁）`;
    }
    if (!sameReliable && localCarrier) {
      return `本机不通（${localCarrier} 探针仅 ${sameCount} 个样本不足，需结合其他线路复核）`;
    }
    return "本机到节点链路异常或疑似局部阻断";
  }

  if (sameAllFail && abroad.ok > 0) {
    return `⚠️ ${localCarrier} 探针全超时但本机可用（疑似本地特殊路由/免阻断或探针抽样偏差）`;
  }
  if (cn.ok === 0 && abroad.ok > 0) {
    return "⚠️ 大陆探针全超时但本机可用（可能为域名解析差异或探针覆盖盲区）";
  }
  if (sameCount >= 2 && sameOk < sameCount) {
    return `⚠️ ${localCarrier} 探针存在丢包（${sameOk}/${sameCount}），建议观察晚高峰`;
  }
  return "✅ 综合正常（本机可用且拨测有连通样本）";
}

(async () => {
  if (!info.address || !info.port) {
    return done("未取得节点地址/端口。<br>请在节点上长按运行，并更新 Loon。");
  }
  await localTest();

  const udp = /hysteria|tuic|wireguard/i.test(String(info.type || ""));
  if (udp) return done("UDP 协议不做 TCP 拨测，仅参考本机代理实测");

  try {
    const cn = await probeCN();
    const abroad = await probe([
      { country: "JP", limit: 1 },
      { country: "US", limit: 1 },
      { country: "SG", limit: 1 },
      { country: "DE", limit: 1 }
    ], true);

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
})();
