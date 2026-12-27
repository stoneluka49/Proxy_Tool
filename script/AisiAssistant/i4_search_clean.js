/*
 * 爱思助手搜索页净化
 * 基于用户提供的 HAR：仅处理搜索页推荐/广告数据，不影响真实关键词搜索。
 * Loon HTTP Response Script
 */

function decodeBase64Utf8(input) {
  // HAR 中接口响应为 Base64(JSON)。兼容接口偶尔直接返回 JSON 的情况。
  if (!input) return null;
  var s = String(input).trim();
  if (s.charAt(0) === "{" || s.charAt(0) === "[") return JSON.parse(s);
  var binary = atob(s);
  var percent = "";
  for (var i = 0; i < binary.length; i++) {
    percent += "%" + ("0" + binary.charCodeAt(i).toString(16)).slice(-2);
  }
  return JSON.parse(decodeURIComponent(percent));
}

function encodeBase64Utf8(value) {
  var encoded = encodeURIComponent(JSON.stringify(value)).replace(
    /%([0-9A-F]{2})/g,
    function (_, hex) { return String.fromCharCode(parseInt(hex, 16)); }
  );
  return btoa(encoded);
}

var url = ($request && $request.url) ? $request.url : "";
var body = ($response && $response.body) ? $response.body : "";

try {
  var data = decodeBase64Utf8(body);
  if (!data || typeof data !== "object") {
    $done({});
  } else if (url.indexOf("/getHotSearchList.xhtml") !== -1) {
    // 搜索页热搜、横幅广告、推荐应用
    ["list", "list2", "adli", "spappli"].forEach(function (key) {
      if (Array.isArray(data[key])) data[key] = [];
    });
    $done({ body: encodeBase64Utf8(data) });
  } else if (url.indexOf("/getAppList.xhtml") !== -1) {
    // 推荐应用页数据、广告位及横幅入口
    ["app", "ad", "adli", "spappli", "bannerMenuItem"].forEach(function (key) {
      if (Array.isArray(data[key])) data[key] = [];
    });
    $done({ body: encodeBase64Utf8(data) });
  } else {
    $done({});
  }
} catch (e) {
  // 解析失败时不改动原响应，避免影响爱思助手正常使用。
  $done({});
}

