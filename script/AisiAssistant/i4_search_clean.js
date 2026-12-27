/*
 * 爱思助手去广告
 * getHotSearchList：清空热搜榜、热搜推荐、今日发现横幅，仅保留搜索
 * getAppList：删除精选页顶部轮播广告字段，保留应用列表和功能入口
 * Loon HTTP Response Script
 */

var url = $request.url || "";
var keys = [];

if (url.indexOf("/getHotSearchList.xhtml") !== -1) {
  keys = ["list", "list2", "adli", "spappli"];
} else if (url.indexOf("/getAppList.xhtml") !== -1) {
  keys = ["adli"];
}

try {
  // 接口返回明文 JSON，必须原样以 JSON 写回
  var data = JSON.parse($response.body);
  // 轮播图整个字段删除（只清空数组时，App 仍保留灰色占位）
  if (url.indexOf("/getAppList.xhtml") !== -1) delete data.ad;
  keys.forEach(function (key) {
    if (Array.isArray(data[key])) data[key] = [];
  });
  $done({ body: JSON.stringify(data) });
} catch (e) {
  console.log("爱思助手去广告解析失败: " + e);
  $done({});
}
