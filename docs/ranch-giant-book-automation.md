# 自动点亮巨大图鉴补栏策略

## 目标

牧场自动购买开启且养殖策略选择 `giant_book` 时，按巨大图鉴的官方顺序寻找尚未点亮“巨无霸”的动物：

- 窝、棚分别维护自己的目标队列；
- 先放养背包中当前目标的同种普通幼崽或巨大幼崽；
- 空位未满时，通过牧场商店 5 购买当前目标动物并自动放养；
- 后续巡查持续追同一目标，直到服务端图鉴确认其为“巨无霸”，再切换到下一个；
- 没有当前可购买的未点亮目标时，使用 `ranch_giant_book_fallback` 指定的 `level` 或 `preferred` 回退。

策略只补空位，不自动出售、放生或替换已有动物。`ranch_buy` 关闭时策略不生效。

## 官方客户端判定依据

在最新完整 QQ 农场客户端中静态核对：

- 巨大图鉴页签由 `MCIllustratedUI.ts` 打开，使用 `MCIllustratedListWeightUI`；
- 列表只展示配置了巨大产物的动物；
- `MCIllustratedEntryModel.ts` 从 `GetIllustratedListV2Reply.list[].giant` 构造展示模型：

```text
giantUnlocked = giant != null && giant.unlocked === true
giantTier     = giantUnlocked ? max(0, Number(giant.tier) || 0) : 0
giantTierName = getTierName(giantTier)
```

- `MCRanchWeightTierHelper.ts` 中档位 `4` 对应“巨无霸”；
- `MCIllustratedListWeightItem.ts` 只用 `giantUnlocked` 判断是否上锁，并用 `giantTierName` 显示档位；
- `MCItemTipsWeight.ts` 的档位箭头也使用 `giantUnlocked ? giantTier : 0`。

因此与官方页面一致的“巨无霸”完成判据为：

```text
giant.unlocked === true && giant.tier === 4
```

`giant.tier_reached_mask` 在当前官方客户端中只出现在 protobuf 编解码与默认值代码中，没有业务或 UI 消费方，不能用它代替 `giant.unlocked` 与 `giant.tier` 的判定。

## 读取与选择流程

1. 只读调用一次 `GetIllustratedListV2 { type: 101 }`，不为每个栏舍重复请求，也不调用领奖或重量积分接口。
2. 将普通产物 `fruit_id` 关联到配置中的巨大图鉴动物，并按 `Illustrated.json.sort` 排序。
3. 筛选未完成动物，再关联牧场商店 5 的当前商品目录：
   - 商品 `available === true`；
   - 动物配置 `enable_flag === true`；
   - 栏舍类型匹配；
   - 价格为金券 `1007` 且数量大于 0。
4. 为窝、棚各选择排序最靠前的可购买未完成动物。
5. 放养背包中该动物对应的普通/巨大幼崽，剩余空位再购买并自动放养。
6. 全部动作仍走现有 `prepareAction -> operate`、金券校验、限购校验、待核对预留和结果未知保护。

图鉴响应类型错误、列表为空、结构无效或没有任何可识别巨大图鉴条目时，视为读取失败：本轮跳过自动补栏，不触发回退购买，避免按不完整信息消耗金券。

当前没有可购买目标时（例如全部已达成、剩余目标受等级或商品状态限制），才使用回退策略。改变策略或回退设置会使读取中的旧目标失效，旧目标不会继续放养或下单。

## 配置字段

```text
ranch_strategy: 'level' | 'preferred' | 'bag_priority' | 'giant_book'
ranch_giant_book_fallback: 'level' | 'preferred'
```

`ranch_giant_book_fallback` 默认 `level`，不复用只表示“背包缺货时回退”的 `ranch_bag_fallback`。

设置页在“设置 → 账号设置 → 牧场 → 补栏策略”增加“自动点亮巨大图鉴”和对应回退项；回退为指定动物时显示窝、棚指定动物选择。

## 自动验证

- 官方判据单元测试覆盖缺失 `giant`、未解锁、档位 1~4 与 `tier_reached_mask` 不影响结果；
- 目标选择测试覆盖官方排序、金券/可用性/栏舍过滤、完成后推进和空目标；
- 轻量图鉴读取测试断言只请求一次 `book` 且缺失 `giant` 按未完成处理；
- 自动化测试覆盖目标背包幼崽优先、只消耗目标物种、无目标回退、读取失败不回退、无空位不读图鉴及设置变更中止旧目标；
- 前端配置一致性测试断言策略枚举、回退选项、默认值和批量设置字段同步，并完成类型检查与生产构建。