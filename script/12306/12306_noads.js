
/**
 * 12306 去广告脚本
 * 适用于 Loon
 * 开屏广告：首页广告
 */

(function () {
  const noAd = {
    code: "00",
    message: "无广告返回",
    materialsList: [],
    advertParam: {}
  };

  try {
    const body = $request.body;

    if (!body) {
      $done({
        body: JSON.stringify(noAd)
      });
      return;
    }

    const data = JSON.parse(body);
    const placementNo = String(data.placementNo || "");

    // 0007：开屏广告
    // G0054：首页广告
    // 0075：其他首页广告位

    if (
      placementNo === "0007" ||
      placementNo === "G0054" ||
      placementNo === "0075"
    ) {
      $done({
        body: JSON.stringify(noAd)
      });
      return;
    }

    // 其他广告请求同样返回空广告
    $done({
      body: JSON.stringify(noAd)
    });

  } catch (e) {
    // 发生异常时不修改原始响应
    $done({});
  }
})();

