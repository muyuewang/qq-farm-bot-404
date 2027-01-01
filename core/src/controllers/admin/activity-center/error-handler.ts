import type { Response } from 'express';

const ACTIVITY_ERROR_MESSAGES: Record<string, string> = {
    '1034014': '今日黑布林种子已经领取，无需重复领取',
    '1034091': '当前爱心不足，无法捐赠',
    '1034087': '该公益进度奖励档位已经领取',
    '1034088': '今天还没有收获小红花，暂时无法领取公益礼包',
    '1034092': '今天还没有收获小红花，暂时无法领取公益礼包',
    '1034038': '当前没有可点亮或可领取的星宿奖励，可能已经领取过，请稍后或明天再来看看',
    '1034001': '当前活动暂不可操作，请稍后再试',
    '1034002': '活动尚未开放或已经结束',
    INVALID_EXCHANGE_COUNT: '兑换数量必须是正十进制整数',
    INVALID_SHOP_GOODS_ID: '商品信息无效，请刷新商店后重试',
    SHOP_GOODS_NOT_FOUND: '该商品已不在当前商店目录中，请刷新后重试',
    SHOP_GOODS_UNAVAILABLE: '该商品当前不可兑换，请刷新商店后重试',
    SHOP_BALANCE_UNAVAILABLE: '暂时无法确认星砂余额，请稍后重试',
    INSUFFICIENT_STAR_SAND: '星砂余额不足，无法完成本次兑换',
    SHOP_RESPONSE_INVALID: '商店数据已经变化，请刷新页面后重试',
    SHOP_UNAVAILABLE: '星砂商店暂未开放，请稍后再来看看',
    QIXI_UNAVAILABLE: '鹊桥寄情活动暂未开放或已经结束',
    QIXI_BRIDGE_UNAVAILABLE: '当前没有可领取的鹊桥奖励',
    QIXI_GIFT_UNAVAILABLE: '当前无法赠送鹊羽香囊',
    INSUFFICIENT_QIXI_SACHET: '鹊羽香囊数量不足',
    INVALID_QIXI_FRIEND_GID: '好友 GID 必须是正十进制整数',
    INVALID_QIXI_MESSAGE_TEXT_ID: '祝福文案信息无效，请刷新活动后重试',
    QIXI_RESPONSE_INVALID: '鹊桥活动数据已经变化，请刷新页面后重试',
    QIXI_GIFT_FAILED: '鹊羽香囊赠送失败，请刷新后重试',
    CHARITY_RED_FLOWER_UNAVAILABLE: '公益小红花活动暂未开放或已经结束',
    CHARITY_RED_FLOWER_RESPONSE_INVALID: '公益小红花活动数据已经变化，请刷新页面后重试',
    CHARITY_SEEDS_UNAVAILABLE: '当前没有可领取的小红花种子',
    INSUFFICIENT_CHARITY_LOVE: '当前没有可捐赠的爱心',
    CHARITY_PROGRESS_REWARD_UNAVAILABLE: '当前没有可领取的公益进度奖励',
    CHARITY_PROGRESS_REWARD_ALREADY_CLAIMED: '该公益进度奖励档位已经领取',
    CHARITY_DAILY_GIFT_UNAVAILABLE: '今日公益礼包已经领取或暂不可领取',
    CHARITY_DAILY_GIFT_NOT_HARVESTED: '今天还没有收获小红花，暂时无法领取公益礼包',
    CHARITY_AGREEMENT_REQUIRED: '请先同意公益活动规则',
    INVALID_WEATHER_BOTTLE_COUNT: '天气瓶购买数量必须是正十进制整数',
    INVALID_WEATHER_NODE: '研究节点信息无效，请刷新活动后重试',
    INVALID_WEATHER_TARGET_GID: '好友 GID 必须是正十进制整数',
    WEATHER_BOTTLE_UNAVAILABLE: '背包中没有可用的雷雨召唤瓶',
    WEATHER_COLLECTION_BOTTLE_UNAVAILABLE: '背包中没有可用的天气采集瓶',
    INSUFFICIENT_WEATHER_BADGE: '雷电徽章不足，无法推进研究',
    WEATHER_STATE_UNAVAILABLE: '当前已有特殊天气，暂时无法召唤降雨',
    WEATHER_RESPONSE_INVALID: '天气活动数据已经变化，请刷新页面后重试',
    WEATHER_UNAVAILABLE: '雨落成诗活动暂未开放或已经结束',
    WEATHER_ACTIVITY_UNAVAILABLE: '雨落成诗活动尚未开放或已经结束',
    WEATHER_SHOP_UNAVAILABLE: '天气采集瓶商店当前不可用',
    WEATHER_SHOP_ALREADY_EXCHANGED: '今日已经兑换过天气采集瓶',
    WEATHER_SCAN_BATCH_TOO_LARGE: '单次最多检查 5 位好友，请分批发起',
    INVALID_WEATHER_FRIEND_GID: '好友信息无效，请刷新活动后重新选择',
    WEATHER_COLLECTOR_UNAVAILABLE: '背包中没有可用的天气采集瓶',
    WEATHER_FRIEND_NOT_THUNDERSTORM: '该好友农场当前不是雷雨天气',
    WEATHER_ALREADY_COLLECTED: '当前这轮雷雨已经采过，下轮雷雨可再次采集',
    WEATHER_SUMMON_UNAVAILABLE: '背包中没有可用的雷雨召唤瓶',
    WEATHER_ALREADY_ACTIVE: '自己的农场当前已有特殊天气',
    WEATHER_FROG_UNAVAILABLE: '背包中没有可用的青蛙使坏瓶',
    WEATHER_CLOUD_UNAVAILABLE: '背包中没有可用的乌云使坏瓶',
    INVALID_WEATHER_LAND_ID: '地块信息无效，请刷新好友天气后重试',
    WEATHER_CLOUD_TARGET_UNAVAILABLE: '好友当前没有可使用乌云使坏瓶的作物',
    WEATHER_ACCOUNT_UNAVAILABLE: '当前账号尚未就绪，请稍后重试',
    INVALID_WEATHER_RESEARCH_NODE: '气象研究节点信息无效，请刷新后重试',
    WEATHER_RESEARCH_UNAVAILABLE: '气象研究数据暂不可用，请刷新后重试',
    WEATHER_RESEARCH_ALREADY_COMPLETED: '该气象研究节点已经完成',
    WEATHER_RESEARCH_LOCKED: '请先完成前置气象研究节点',
    INSUFFICIENT_LIGHTNING_BADGES: '雷电徽章不足',
    '1000026': '该功能未开启，请先在游戏内满足等级或前置解锁条件后再试',
    TRAVEL_FEATURE_LOCKED: '宠物旅行功能未开启，请先在游戏内满足等级或前置解锁条件后再试',
    '1034007': '活动天气瓶已达到限购次数',
    '1033014': '当前已有特殊天气，暂时无法召唤降雨',
    '1000019': '雷电徽章不足，无法推进研究',
    '1034018': '天气采集瓶不足，无法采集',
    '1034040': '当前这轮雷雨已经采过，下轮雷雨可再次采集',
    '1034177': '今日红薯种子已经领取，无需重复领取',
    YSHF_INACTIVE: '以薯换福活动暂不可操作，请稍后再试',
    YSHF_UNAVAILABLE: '以薯换福活动数据暂不可用，请稍后再试',
    YSHF_RESPONSE_INVALID: '以薯换福回包校验失败，请刷新后重试',
    YSHF_SEED_ALREADY_CLAIMED: '今日红薯种子已经领取',
    YSHF_SHARE_ALREADY_DONE: '今天已经分享过铺子了',
    YSHF_SHOP_CLOSED: '这个铺子当前不收蜜薯，请换一家',
    YSHF_SHOP_UNKNOWN: '铺子信息查不到，请刷新后重试',
    YSHF_SHOP_QUOTA_INSUFFICIENT: '这个铺子今日额度不足，请换一家',
    YSHF_QUOTE_NOT_READY: '铺子行情尚未就绪，请稍后刷新重试',
    YSHF_BALANCE_UNKNOWN: '背包余额读取失败，请稍后重试',
    YSHF_NO_COMMISSION: '当前没有可领取的收购提成',
    YSHF_RESULT_UNKNOWN: '操作结果未能确认，请刷新核对，勿重复提交',
    INSUFFICIENT_YSHF_SWEET_POTATO: '背包蜜薯数量不足',
    INSUFFICIENT_YSHF_LUCK_COIN: '福气币不足，无法兑换',
    INVALID_YSHF_SELL_COUNT: '出售数量必须是正整数',
    INVALID_YSHF_FRIEND_GID: '铺子主人 GID 无效',
    INVALID_YSHF_CATALOG_INDEX: '兑换档位无效',
    INVALID_YSHF_EXCHANGE_COUNT: '兑换数量必须是正整数',
    YSHF_CATALOG_ENTRY_NOT_FOUND: '该兑换档位不存在，请刷新目录',
    YSHF_EXCEED_LIMIT: '该档位已达限购数量',
    YSHF_GID_UNKNOWN: '尚未获取到本人 GID，请稍后重试',
    YSHF_OWN_GID_UNKNOWN: '尚未获取到本人 GID，请稍后重试',
};

export function activityErrorResponse(error: any): { code: string; message: string } {
    const rawMessage = String(error?.message || error || '活动操作失败');
    const protocolCode = String(error?.code || rawMessage.match(/\bcode=(\d+)\b/)?.[1] || '');
    const friendlyMessage = ACTIVITY_ERROR_MESSAGES[protocolCode];
    if (friendlyMessage) return { code: protocolCode, message: friendlyMessage };

    if (rawMessage.includes('当前没有可领取的游记奖励')) return { code: 'NO_PASS_REWARD', message: '当前没有可领取的游记奖励，请完成新的游记等级后再试' };
    if (rawMessage.includes('指定节令当前不可领取')) return { code: 'SOLAR_TERM_UNAVAILABLE', message: '当前节令奖励暂不可领取，请在开放后再试' };
    if (rawMessage.includes('服务端未发现星座活动')) return { code: 'CONSTELLATION_UNAVAILABLE', message: '观星礼录活动暂未开放或已经结束' };
    if (rawMessage.includes('服务端未发现可用游记')) return { code: 'PASS_UNAVAILABLE', message: '千星游记活动暂未开放或已经结束' };
    if (rawMessage.includes('服务端未发现指定节令')) return { code: 'SOLAR_TERM_NOT_FOUND', message: '未找到该节令活动，请刷新页面后再试' };
    if (rawMessage.includes('当前赛季未发现活动商店')) return { code: 'SHOP_UNAVAILABLE', message: '星砂商店暂未开放，请稍后再来看看' };
    if (rawMessage.includes('当前赛季数据为空')) return { code: 'SEASON_UNAVAILABLE', message: '当前活动数据暂未开放，请稍后刷新重试' };
    if (rawMessage.includes('termId 必须')) return { code: 'INVALID_SOLAR_TERM', message: '节令信息已失效，请刷新页面后重试' };
    if (rawMessage === '账号未运行' || rawMessage === '账号已离线') return { code: 'ACCOUNT_OFFLINE', message: '当前账号尚未运行，请先启动账号后再试' };
    if (rawMessage === 'API Timeout' || rawMessage.includes('请求超时')) return { code: 'ACTIVITY_TIMEOUT', message: '活动服务响应超时，请稍后重试' };
    if (rawMessage.includes('连接未打开') || rawMessage.includes('账号尚未登录')) return { code: 'GAME_OFFLINE', message: '游戏连接尚未就绪，请稍后重试' };
    if (rawMessage.includes('请求队列已满')) return { code: 'ACTIVITY_BUSY', message: '活动操作过于频繁，请稍后再试' };
    if (rawMessage.includes('发送失败') || rawMessage.includes('请求被中断')) return { code: 'ACTIVITY_REQUEST_INTERRUPTED', message: '活动请求未能完成，请稍后重试' };
    if (rawMessage.includes('不匹配的活动 ID') || rawMessage.includes('未知操作类型') || rawMessage.includes('回包缺少动态状态')) {
        return { code: 'ACTIVITY_DATA_CHANGED', message: '活动数据已经更新，请刷新页面后再试' };
    }
    // 业务错误自带可读中文原因（如碎片不足、宠物犬不存在），原样给到界面，
    // 否则用户只看到一句「活动操作失败」，无从判断。
    if (/[\u4e00-\u9fa5]/.test(rawMessage) && rawMessage !== '活动操作失败') {
        return { code: protocolCode || 'ACTIVITY_OPERATION_FAILED', message: rawMessage };
    }
    return { code: protocolCode || 'ACTIVITY_OPERATION_FAILED', message: '活动操作失败，请刷新页面后重试' };
}

export function handleActivityApiError(res: Response, error: any): Response {
    const result = activityErrorResponse(error);
    return res.json({ ok: false, error: result.message, errorCode: result.code });
}
