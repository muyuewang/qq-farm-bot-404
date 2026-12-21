# 宠物页购买宠物卡：金币 / 金豆豆

本文说明宠物页（`web/src/views/Pet.vue`）为尚未获得的宠物增加购买按钮的实现边界、数据来源、接口与验证结果。适用读者为宠物页、宠物商店和 Worker 接口维护者。

## 结论与范围

- 只支持 **宠物商店（`shop_id = 3`）** 中、以 **金币（`1001`）** 或 **金豆豆（`1005`）** 定价的犬只商品。
- 按钮只出现在同时满足以下条件的宠物卡片上：`owned === false`、`activatable === false`，且商店实时返回中存在该宠物的报价。
- 点击购买只购买 **宠物卡**（道具），不会自动激活；购买成功后仍由用户点击现有「激活宠物」按钮，走 `DogService.ActivateDog`。
- 不改变「派出守护」「正在守护」「激活宠物」的原有行为，也不接入任何自动购买。

按当前官方 `Goods.json`（`shop_id = 3`）配置，可购买宠物只有三只：

| 宠物 | 宠物 / 物品 ID | 商品 ID | 价格 | 币种 | 限购 | 解锁条件 |
| --- | ---: | ---: | ---: | --- | ---: | --- |
| 牧羊犬 | 90002 | 13 | 500,000 | 金币 | 1 | 最低等级 12 |
| 斑点狗 | 90003 | 14 | 1,000,000 | 金币 | 1 | 最低等级 20 |
| 柯基 | 90011 | 90011 | 4,800 | 金豆豆 | 1 | 最低等级 8 |

田园犬（90001）、护主犬（90021）、比熊犬（90031）不在宠物商店的这三个商品中，不显示购买按钮。以截图账号为例，牧羊犬与斑点狗已拥有，因此只有柯基会从「尚未获得」变成购买按钮。

> 说明：上述价格来自仓库同步的官方 `core/src/gameConfig/Goods.json`；运行时按钮状态以 `ShopInfo(3)` 实时回包和 `Goods.price_id` 为准，不读取 `DogInfo.price`，也不在前端写死价格。

## 数据来源与协议

### 只读数据

`GET /api/pets/shop`（`core/src/controllers/admin/farm-routes.ts`）调用 `getPetPurchaseOffers()`：

- `ShopInfo(3)`：复用 `core/src/services/skin-shop.ts` 的 `getPetShop()`，取 `dogs`（`ItemInfo.type = 8`）。
- `Goods.price_id`：`petGoodsDto()` 按商品 ID 从官方配置解析币种，只保留 `1001` / `1005` 的商品。
- `GetDogInfo` + 背包：宠物页的 `/api/pets` 用 `owned` 与 `activatable` 判断宠物状态；`getPetPurchaseOffers()` 另外读取背包计算金币、金豆豆余额。
- 余额读取失败时返回 `balanceKnown: false`、`balance: null`，前端不会把它当成 0，也不会因此误禁用购买按钮；最终仍由服务端校验。

响应结构：

```json
{
  "ok": true,
  "data": {
    "shopId": 3,
    "offers": [
      {
        "goodsId": 90011,
        "dogId": 90011,
        "name": "柯基",
        "image": "…",
        "priceId": 1005,
        "price": 4800,
        "originalPrice": 0,
        "currency": { "id": 1005, "name": "金豆豆", "image": "…" },
        "unlocked": true,
        "limitCount": 1,
        "bought": 0,
        "itemCount": 1
      }
    ],
    "currencies": [
      { "id": 1001, "name": "金币", "image": "…", "balance": 600000, "balanceKnown": true },
      { "id": 1005, "name": "金豆豆", "image": "…", "balance": 5000, "balanceKnown": true }
    ]
  }
}
```

### 购买

`POST /api/pets/purchase` 请求体：

```json
{ "dogId": 90011, "goodsId": 90011, "expectedPrice": 4800 }
```

`core/src/services/pets.ts` 的 `purchasePet()` 按以下顺序在 Worker 内重新读取并校验，全部通过后才调用 `skin-shop.buyShopGoods()`：

1. 校验 `dogId`、`goodsId`、`expectedPrice` 存在且价格是有限数值。
2. 重新读取 `GetDogInfo` 与背包：宠物必须在图鉴中、未拥有（`owned = false`）、不可激活（背包没有该宠物卡）。
3. 重新读取 `ShopInfo(3)`：商品必须存在、`itemId` 等于 `dogId`、`priceId` 为 `1001` 或 `1005`、`unlocked = true`。
4. 校验限购：`limitCount > 0` 时 `bought < limitCount`。
5. 校验实时价格与前端传入的 `expectedPrice` 一致。
6. 调用 `buyShopGoods(3, goodsId, expectedPrice, 1)`；该函数会再次读取商店、复核解锁 / 限购 / 价格，并发送 `ShopService.BuyGoods({ goods_id, num: 1, price, auto_add: true })`。
7. 购买成功后尽力刷新一次图鉴快照；刷新失败不会把已成功的购买结果报成失败，前端还会再拉取 `/api/pets` 与 `/api/pets/shop`。

返回数据在通用购买结果（`goodsId`、`count`、`getItems`、`costItems`）基础上增加 `dogId` 与刷新后的 `pet`。该接口不会调用 `ActivateDog`。

Worker 接线位置：

- `core/src/core/worker-api.ts`：`getPetPurchaseOffers` 加入只读面板方法表；`getPetPurchaseOffers` / `purchasePet` 分发分支。
- `core/src/runtime/data-provider.ts`：`getPetPurchaseOffers` / `purchasePet` 转发。
- `core/src/controllers/admin/farm-routes.ts`：`GET /api/pets/shop` 与 `POST /api/pets/purchase`。

### 获取条件文案

`PET_OBTAIN_CONDITIONS` 已按官方 `Goods.json` 修正，避免后续页面误用旧的「点券」文案：

- `90002`：宠物商店购买：500000 金币
- `90003`：宠物商店购买：1000000 金币
- `90011`：宠物商店购买：4800 金豆豆

## 前端状态与交互

按钮状态由 `web/src/utils/pet-shop.ts` 的 `getPetPurchaseInfo()` 统一计算；`Pet.vue` 只负责展示与触发动作。

| 宠物状态 | 按钮 | 说明 |
| --- | --- | --- |
| 正在守护 | 正在守护 | 原有逻辑，不可点击 |
| 已拥有 | 派出守护 | 原有逻辑 |
| 未拥有但可激活（背包有宠物卡） | 激活宠物 | 原有逻辑，不显示购买 |
| 未拥有、不可激活、有报价且可买 | 购买 | 按钮上方显示实时价格 |
| 未拥有、有报价但未解锁 | 未解锁（置灰） | 仍显示价格 |
| 未拥有、有报价但已达限购 | 已达限购（置灰） | 仍显示价格 |
| 未拥有、有报价但余额不足 | 金币不足 / 金豆豆不足（置灰） | 余额已知且小于价格时 |
| 未拥有、有报价但价格异常 | 价格未确认（置灰） | 防御性状态 |
| 未拥有且没有商店报价 | 尚未获得 | 例如护主犬、田园犬 |

交互流程：

1. 进入「宠物管理」页签时并行读取 `/api/pets` 与 `/api/pets/shop`；商店读取失败会在卡片区域显示错误提示，不影响已有宠物列表。
2. 点击可购买的「购买」按钮，打开确认框，展示宠物名、价格、当前余额（未知时显示「未确认」），并明确说明购买后还需点击「激活宠物」。
3. 确认后调用 `petStore.purchasePet()`；目标按钮显示「购买中」，宠物卡片按钮与刷新按钮在购买期间禁用，避免重复点击。
4. 成功后提示「已购买『柯基』宠物卡，请点击『激活宠物』」，并刷新宠物概览与商店报价；卡片按钮变为现有「激活宠物」。
5. 切换账号时关闭确认框并清空上一账号的商店报价；商店报价请求带 `x-account-id`，并使用请求序号防止旧账号回包覆盖新账号。

前端改动位置：

- `web/src/utils/pet-shop.ts`：报价 / 币种类型与按钮状态纯函数。
- `web/src/stores/pet.ts`：`fetchPetShop()`、`purchasePet()`、`buyingDogId`、账号隔离与刷新。
- `web/src/views/Pet.vue`：价格行、按钮状态、置灰原因、确认框、错误提示与账号切换清理。

## 验证与未验证项

已完成（2026-12-21）：

| 检查 | 结果 |
| --- | --- |
| Core 新增 `core/tests/pet-purchase.test.js` | 6/6 通过 |
| Core 原有宠物相关测试（pet-activate / pet-diary / pet-treasure / friend-pet-cache） | 43/43 通过 |
| Web 新增 `web/tests/pet-shop-purchase.test.mjs` | 7/7 通过 |
| Web 全量测试 | 270/270 通过 |
| Web 类型检查（`vue-tsc --noEmit`） | 通过 |
| Core TypeScript 构建（`pnpm -C core build:ts`） | 通过 |
| Web 生产构建（`vite build`） | 通过 |

未验证：

- 未使用真实账号点击购买，未做真实页面视觉 / 移动端人工验收。
- 「购买宠物卡 → 背包出现卡片 → 再激活」的完整链路基于既有 `BuyGoods(auto_add=true)`、`ActivateDog` 代码与协议，尚未由本次真实扣款验证。

## 维护注意

- 若官方新增可购买宠物，只需同步 `Goods.json` 与 `ItemInfo.json`；前端按 `ShopInfo(3)` + `Goods.price_id` 动态展示，不维护白名单。
- 若以后支持其它币种，需要同时修改后端 `PET_PURCHASE_CURRENCIES`（`core/src/services/pets.ts`）、前端 `PURCHASE_CURRENCY_IDS` 与 `CURRENCY_NAMES`（`web/src/utils/pet-shop.ts`）及对应测试，当前不支持点券 / 钻石。
- 不要将购买与 `ActivateDog` 合并成一个自动动作；用户已明确要求只购买宠物卡。
