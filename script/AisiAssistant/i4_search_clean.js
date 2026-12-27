/*
 * 爱思助手去广告
 * getHotSearchList：清空热搜榜、热搜推荐、今日发现横幅，仅保留搜索
 * getAppList：只清除精选页顶部轮播广告，保留应用列表和功能入口
 * Loon HTTP Response Script
 */

var url = $request.url || "";
var keys = [];

if (url.indexOf("/getHotSearchList.xhtml") !== -1) {
  keys = ["list", "list2", "adli", "spappli"];
} else if (url.indexOf("/getAppList.xhtml") !== -1) {
  keys = ["ad", "adli"];
}

try {
  // 接口返回明文 JSON，必须原样以 JSON 写回
  var data = JSON.parse($response.body);
  keys.forEach(function (key) {
    if (Array.isArray(data[key])) data[key] = [];
  });
  $done({ body: JSON.stringify(data) });
} catch (e) {
  console.log("爱思助手去广告解析失败: " + e);
  $done({});
}
