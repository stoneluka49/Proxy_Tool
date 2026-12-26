//ADguard 高级权限 --author=@chxm1023
var ddm = JSON.parse($response.body);

ddm = {"products":[{"premium_status":"ACTIVE","product_id":"com.adguard.lifetimePurchase"}]};

$done({body : JSON.stringify(ddm)});
