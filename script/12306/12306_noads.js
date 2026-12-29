/**
 * 12306 去广告脚本（Loon，请求阶段，本地直接返回）
 * 0007：开屏广告
 * G0054：首页顶部广告
 * 0075 及其他：返回无广告
 */
(function () {
  let placementNo = "";
  try {
    placementNo = String(JSON.parse($request.body).placementNo || "");
  } catch (e) {
    $done({}); // 请求体无法解析时放行
    return;
  }

  let result;
  if (placementNo === "0007") {
    // 给一条无法加载的占位物料，并把倒计时压到 1 秒
    result = {
      code: "00",
      materialsList: [{ billMaterialsId: "6491", filePath: "noad", creativeType: 1 }],
      advertParam: { skipTime: 1 }
    };
  } else if (placementNo === "G0054") {
    // 必须是 [{}] 而不是 []：用空物料顶掉首页头图广告
    result = { code: "00", materialsList: [{}] };
  } else {
    result = { code: "00", message: "无广告返回" };
  }

  $done({
    response: {
      status: 200,
      headers: { "Content-Type": "application/json;charset=UTF-8" },
      body: JSON.stringify(result)
    }
  });
})();
