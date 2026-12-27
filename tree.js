// Cloudflare Pages Function：GET /api/tree
// Token 从环境变量 GITHUB_TOKEN 读取，不要写进代码
const API = "https://api.github.com/repos/stoneluka49/Proxy_Tool/git/trees/main?recursive=1";
const FRESH = 300; // 缓存 5 分钟

export async function onRequestGet({ request, env, waitUntil }) {
  const cache = caches.default;
  const key = new Request(new URL("/api/tree", request.url)); // 忽略查询参数
  const hit = await cache.match(key);
  if (hit) return hit;

  const headers = {
    "Accept": "application/vnd.github+json",
    "User-Agent": "Proxy_Tool-pages",
    "X-GitHub-Api-Version": "2022-11-28"
  };
  if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;

  try {
    const res = await fetch(API, { headers });
    if (!res.ok) throw new Error(`GitHub ${res.status}`);
    const data = await res.json();
    // 只返回页面需要的文件，几千张图片不下发
    const tree = data.tree
      .filter(x => x.type === "blob" && /\.(json|lpx|ipx|plugin|conf|txt|list|lsr|rule)$/i.test(x.path))
      .map(x => ({ path: x.path, type: "blob" }));
    const out = Response.json({ tree, truncated: data.truncated }, {
      headers: { "Cache-Control": `public, max-age=60, s-maxage=${FRESH}` }
    });
    waitUntil(cache.put(key, out.clone()));
    return out;
  } catch (e) {
    return Response.json({ error: e.message }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}

