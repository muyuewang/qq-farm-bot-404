/**
 * QQ 餐厅日常自动化（基于官方 restaurantpb / taskpb / itempb 协议）。
 * 默认关闭；开启后默认每 30 分钟一轮（可调 1–60 分钟），走全局 automation-lock。
 * 日志降噪原则：只有「实际发生动作」或「首次出现异常」才写单步日志；
 * 无可领奖励的通知轮次完全静默，避免任务通知把日志刷屏。
 */

export {};

const { normalizeRestaurantCheckMinutes, normalizeRestaurantNumber, RESTAURANT_DEFAULTS } = require('../config/restaurant-automation');
const { currentRound, stopOnGatewayYield } = require('./restaurant/round');
const INITIAL_DELAY_MS = 30_000;
let revision = 0;
let queued = false;
let nextFull = Infinity;
let nextClaim = Infinity;
let nextStudyWake = Infinity;
let nextStaffWake = Infinity;
let retryAt = 0;
let failureCount = 0;
let lastRun = 0;
let wake: () => void = () => {};
let ready: () => boolean = () => true;
let checkPriority: () => boolean = () => true;
let scheduledIntervalMs = 0;
let pushNotifier: ((candidates: any[]) => void) | null = null;

function setRestaurantPushNotifier(fn: ((candidates: any[]) => void) | null): void {
    pushNotifier = typeof fn === 'function' ? fn : null;
}

function emitRestaurantNotifications(candidates: any[]): void {
    if (!pushNotifier || !Array.isArray(candidates) || !candidates.length) return;
    try { pushNotifier(candidates); } catch { /* 推送通知失败不影响自动化 */ }
}

function resetSchedule() {
    revision++;
    nextFull = nextClaim = nextStudyWake = nextStaffWake = Infinity;
    retryAt = failureCount = 0;
    lastClaimPassAt = null;
    lastRecallBlockMsg = '';
    lastHireSkipMsg = '';
    lastUpgradeSkipMsg = '';
    try { require('./restaurant/auto-social').clearStudyTuitionBlock?.(); } catch { /* ignore */ }
    try { require('./restaurant/auto-staff').clearStaffCountdownWatches?.(); } catch { /* ignore */ }
    try { require('./restaurant/auto-staff').clearStaffAutoStatus?.(); } catch { /* ignore */ }
    try { require('./restaurant/auto-upgrade').resetUpgradeGate?.(); } catch { /* ignore */ }
}
function nextRunAt() {
    return queued ? Infinity : Math.max(retryAt, Math.min(nextClaim, nextFull, nextStudyWake, nextStaffWake));
}
const CLAIM_PASS_MIN_INTERVAL_MS = 60_000;
const STUDY_ATTEMPT_COOLDOWN_MS = 30 * 60_000;
const STUDY_FAST_COOLDOWN_MS = 5 * 60_000;
const STUDY_WAKE_BUFFER_MS = 5_000;
const STAFF_WAKE_BUFFER_MS = 5_000;
let lastStudyAttemptAt = 0;
let lastSkipDay = '';
let lastSkipReason = '';
let lastStudySkipMsg = '';
let lastHireSkipMsg = '';
let lastUpgradeSkipMsg = '';
let lastRecallBlockMsg = '';
let notifyHooksInstalled = false;
let lastClaimPassAt: number | null = null;
const errorLogDays = new Map<string, string>();

interface StepOutcome { detail: string, changed: boolean, notify?: boolean, studyEndAtMs?: number, retryAfterMs?: number, nextStaffWakeAtMs?: number, incomplete?: boolean, blocked?: boolean, consumedByItemId?: Record<number, number> }
const keep = (detail: string): StepOutcome => ({ detail, changed: true });
const quiet = (detail: string): StepOutcome => ({ detail, changed: false });

function scheduleStudyWake(endAtMs: number): void {
    if (!Number.isFinite(endAtMs) || endAtMs <= 0 || !Number.isFinite(nextFull)) return;
    const target = Math.max(Date.now() + 2_000, endAtMs + STUDY_WAKE_BUFFER_MS);
    if (target < nextStudyWake) {
        nextStudyWake = target;
        wake();
    }
}

function scheduleStaffWake(endAtMs: number): void {
    if (!Number.isFinite(endAtMs) || endAtMs <= 0 || !Number.isFinite(nextFull)) return;
    const srvSec = Number(require('../utils/utils').getServerTimeSec());
    const serverNowMs = Number.isFinite(srvSec) && srvSec > 0 ? srvSec * 1000 : Date.now();
    const delayMs = Math.max(2_000, (endAtMs + STAFF_WAKE_BUFFER_MS) - serverNowMs);
    const target = Date.now() + delayMs;
    if (target < nextStaffWake) {
        nextStaffWake = target;
        wake();
    }
}

function scheduleStudyRetry(delayMs: number): void {
    if (!Number.isFinite(delayMs) || delayMs <= 0 || !Number.isFinite(nextFull)) return;
    const target = Date.now() + Math.max(2_000, delayMs);
    if (target < nextStudyWake) {
        nextStudyWake = target;
        wake();
    }
}

function notifyStudyDispatched(durationSec: number): void {
    const auto = require('../models/store').getAutomation() || {};
    if (auto.restaurant_auto_study_fast !== true || !Number.isFinite(durationSec) || durationSec <= 0) return;
    scheduleStudyWake(Date.now() + durationSec * 1000);
}

function notifyStudyRecalled(): void {
    const auto = require('../models/store').getAutomation() || {};
    if (auto.restaurant_auto_study_fast !== true) return;
    lastStudyAttemptAt = 0;
    if (!Number.isFinite(nextFull)) return;
    nextStudyWake = Math.min(nextStudyWake, Date.now() + 2_000);
    wake();
}

function isEnabled(automation: any): boolean {
    return automation?.restaurant_auto_enabled === true;
}

function todayKey(): string {
    return require('../utils/utils').getSystemDateKey(Date.now());
}

function logEvent(event: string, message: string, result: 'ok' | 'skipped' | 'error' = 'ok', extra: Record<string, any> = {}): void {
    try {
        const { log } = require('../utils/utils');
        log('餐厅', message, { module: 'restaurant', event, result, ...extra });
    } catch { /* 日志失败不影响自动化 */ }
}

function skipOnce(reason: string, message: string): void {
    const day = todayKey();
    if (day === lastSkipDay && reason === lastSkipReason) return;
    lastSkipDay = day;
    lastSkipReason = reason;
    logEvent('restaurant_auto', message, 'skipped', { reason });
}

/** 同一异常签名当天只记录一次，避免已知协议限制每 30 分钟重复报错。 */
function logErrorOnce(signature: string, event: string, message: string): void {
    const day = todayKey();
    if (errorLogDays.get(signature) === day) return;
    errorLogDays.set(signature, day);
    logEvent(event, message, 'error', { signature });
}

function errorSignature(cause: any): string {
    const text = String(cause?.message || cause || '执行失败');
    const code = text.match(/code=(\d+)/);
    return code ? `code=${code[1]}` : text.slice(0, 80);
}

function failedStepBrief(label: string, cause: any): string {
    const text = String(cause?.message || cause || '').replace(/\s+/g, ' ').trim();
    const code = text.match(/code=(\d+)/);
    if (code) return `${label} code=${code[1]}`;
    if (!text) return label;
    return `${label}：${text.length > 24 ? `${text.slice(0, 24)}…` : text}`;
}

/** 领取每日任务 / 成长任务 / 活跃度每日礼包（官方 TaskService.TaskInfo 的 actives 也在此列）。 */
async function claimTasksAndActives(): Promise<{ detail: string, count: number }> {
    const { operateRestaurant } = require('./restaurant');
    const { getRestaurantTasksLive } = require('./restaurant/state');
    const live = await getRestaurantTasksLive();
    const claimable = [
        ...(live.dailyTasks || []),
        ...(live.growthTasks || []),
    ].filter((t: any) => t.canClaim).slice(0, 30);
    let done = 0;
    for (const task of claimable) {
        const result = await operateRestaurant('claimTask', { taskId: task.id });
        if (result?.completed > 0) done += 1;
    }
    let activeDone = 0;
    for (const active of live.actives || []) {
        const pointIds = (active.rewards || [])
            .filter((r: any) => Number(r.status) === 2)
            .map((r: any) => Number(r.pointId))
            .filter((id: number) => Number.isSafeInteger(id) && id > 0);
        if (!pointIds.length) continue;
        const result = await operateRestaurant('claimDailyReward', { type: Number(active.type), pointIds });
        if (result?.completed > 0) activeDone += pointIds.length;
    }
    const count = done + activeDone;
    return {
        count,
        detail: count ? `领取 ${done} 项任务奖励、${activeDone} 档每日礼包` : '暂无可领取的任务与每日礼包',
    };
}

/** 领取开业大吉 / 爆单计划当前可领的活动奖励。 */
async function claimActivityRewards(): Promise<{ detail: string, count: number }> {
    const { getRestaurantState: getState, operateRestaurant, inRestaurantScene } = require('./restaurant');
    const activityState = await getState('opening');
    let done = 0;
    if (activityState.opening?.claimableTaskCount || activityState.opening?.claimableTierCount) {
        const r = await operateRestaurant('claimOpeningAll', {});
        done += Number(r?.completed || 0);
    }
    if (activityState.battlePass?.claimableCount) {
        const r = await operateRestaurant('claimBattlePassAll', {});
        done += Number(r?.completed || 0);
    }
    return {
        count: done,
        detail: done ? `领取 ${done} 项活动奖励` : '暂无可领取的活动奖励',
    };
}

function mallFreeSwitch(auto: any, key: 'restaurant_auto_mall_daily_welfare' | 'restaurant_auto_mall_opening_share'): boolean {
    return auto[key] !== undefined ? auto[key] === true : auto.restaurant_auto_mall_free !== false;
}

/** 自动领取商城「每日福利」「开业分享」：开业分享在服务端置为可领取（share_status=2）后立即 Purchase。 */
async function claimMallFreeBenefits(auto: any): Promise<{ detail: string, count: number }> {
    const { rpc, inScene } = require('./restaurant/transport');
    const model = require('./restaurant/model');
    const { operateRestaurant } = require('./restaurant');
    const dailyEnabled = mallFreeSwitch(auto, 'restaurant_auto_mall_daily_welfare');
    const shareEnabled = mallFreeSwitch(auto, 'restaurant_auto_mall_opening_share');
    if (!dailyEnabled && !shareEnabled) return { count: 0, detail: '商城每日福利与开业分享自动领取均已关闭' };
    const targets = await inScene(async () => {
        let profilesReply: any = null;
        try {
            profilesReply = await rpc('mallProfiles', { global_scene_id: 3 });
        } catch (cause) {
            if (stopOnGatewayYield(cause)) throw cause;
            // 旧版可只尝试餐厅固定商城页签。
        }
        const profiles = model.mapMallProfiles(profilesReply);
        const seen = new Set<number>();
        const list: Array<{ product: any, slotType: number }> = [];
        for (const profile of profiles) {
            const slotType = Number(profile.slotType || 0);
            if (!slotType || seen.has(slotType)) continue;
            seen.add(slotType);
            let reply: any;
            try {
                reply = await rpc('mallList', {
                    slot_type: slotType, is_manual_open: true, global_scene_id: 3,
                });
            } catch (cause: any) {
                if (stopOnGatewayYield(cause)) throw cause;
                logErrorOnce(`mall-list:${slotType}:${errorSignature(cause)}`, 'restaurant_auto_mall_free',
                    `餐厅商城「${profile.name || slotType}」读取失败：${cause?.message || cause}`);
                continue;
            }
            const products = model.mapMallList(reply, slotType).products || [];
            for (const product of products) {
                if (!product.isFree || product.adOnly || product.price?.count !== 0 || product.price.unitPrice !== 0 ||
                    product.discountPrice !== 0 || (product.share?.shareOnly && !product.share?.canReceive)) continue;
                const isDaily = product.productId === 4001 || /每日福利/.test(product.name || '');
                const isShare = product.productId === 4002 || /开业分享/.test(product.name || '');
                if (!isDaily && !isShare) continue;
                if (product.canBuy && ((isDaily && dailyEnabled) || (isShare && shareEnabled))) {
                    list.push({ product, slotType });
                    continue;
                }
                // 官方 ShareFreeCountNotify 带 invitee_gid：开业分享须真实分享并被好友打开后，
                // 服务端才会把 share_status 从 1(待分享) 置为 2(可领取)。不伪造上报，进入待领取状态即可。
                if (isShare && shareEnabled && product.share?.shareOnly && Number(product.share.status) === 1) {
                    skipOnce('mall-share-wait-real', '开业分享需真实分享并被好友打开后才会变为可领取，自动化将在可领取时立即领取');
                }
            }
        }
        return list;
    });
    let done = 0;
    const names: string[] = [];
    for (const { product, slotType } of targets) {
        try {
            const r = await operateRestaurant('buyMallGoods', { goodsId: product.productId, slotType, freeOnly: true });
            if (Number(r?.completed || 0) > 0) {
                done += 1;
                names.push(product.name);
            }
        } catch (cause: any) {
            if (stopOnGatewayYield(cause)) throw cause;
            logErrorOnce(`mall-buy:${product.productId}:${errorSignature(cause)}`, 'restaurant_auto_mall_free',
                `领取商城免费福利「${product.name}」失败：${cause?.message || cause}`);
        }
    }
    if (done) logEvent('restaurant_auto_mall_free', `自动领取商城免费福利 ${done} 项：${names.join('、')}`, 'ok');
    return {
        count: done,
        detail: done ? `领取商城免费福利 ${done} 项：${names.join('、')}` : '商城暂无可领取的免费福利',
    };
}

/** 餐厅商城分类：8=礼包商店、9=限时商店。服务端会轮换同一 slot 的上架内容，因此按 slot 分别配置。 */
const TAKEOUT_MALL_SLOTS = { gift: 8, limited: 9 } as const;
/** 外卖购买所用货币：厨神券（点券）与钻石。 */
const TAKEOUT_CURRENCY_VOUCHER = 1036;
const TAKEOUT_CURRENCY_DIAMOND = 1004;
/** 外卖道具：80041 小份 / 80042 中份 / 80043 大份。 */
const TAKEOUT_ITEM_IDS = [80041, 80042, 80043];
/** 限时商店里厨神券能买到的商品是大麦（6021），并不是外卖。 */
const BARLEY_ITEM_ID = 6021;
/** 餐厅摆花类装饰道具：大麦 / 满堂红 / 彩蝶迎宾。 */
const RESTAURANT_DECOR_ITEM_IDS = [6021, 6022, 6023];
/**
 * 服务端给出的预期状态：商品当前不可购买 / 已达限购 / 已下架，属于正常跳过，不记错误日志。
 * 价格变化（RESTAURANT_PRICE_CHANGED）不在此列：它说明列表与下单之间价格或奖励变了，需要留痕核对。
 */
const MALL_EXPECTED_CODES = [
    'RESTAURANT_MALL_UNAVAILABLE',
    'RESTAURANT_MALL_LIMIT',
    'RESTAURANT_MALL_PRODUCT_NOT_FOUND',
];
/** 服务端预期状态的友好文案：这些失败不是错误，只是本次买不到。 */
const MALL_EXPECTED_TEXT: Record<string, string> = {
    RESTAURANT_MALL_UNAVAILABLE: '服务端暂不可购买',
    RESTAURANT_MALL_LIMIT: '已达限购',
    RESTAURANT_MALL_PRODUCT_NOT_FOUND: '商品已下架',
};

/** 一路外卖购买目标：商城 + 货币 + 目标奖励道具。 */
interface TakeoutBuyTarget {
    /** 额度键：同一路的份数按天累计，与其它路互不占用。 */
    quota: string;
    slotType: number;
    currency: number;
    count: number;
    /** 目标奖励道具 ID；商品奖励里命中其一才算这一路要买的商品。 */
    itemIds: number[];
    /** 日志里这一路的名称。 */
    label: string;
    /** true 时忽略份数设置，按商品限购上限买满（如大麦每日限购 2 个）。 */
    buyToLimit?: boolean;
}

function clampTakeoutCount(value: unknown): number {
    return Math.max(1, Math.min(20, Math.floor(Number(value)) || 1));
}

/**
 * 生成外卖自动购买目标：礼包商店 / 限时商店各自区分厨神券与钻石。
 *   礼包商店 · 厨神券 → 小份外卖
 *   礼包商店 · 钻石   → 小 / 中 / 大份外卖
 *   限时商店 · 厨神券 → 大麦（6021），限时商店的厨神券买不到外卖
 *   限时商店 · 钻石   → 包装外卖
 * 目标按「价格货币 + 奖励道具」判定，不依赖商品名，避免误买。
 * 旧版单一开关 restaurant_auto_buy_takeout 仍在时沿用其授权。
 */
function takeoutBuyOptions(auto: any): TakeoutBuyTarget[] {
    const legacy = auto.restaurant_auto_buy_takeout === true;
    const fallbackCount = clampTakeoutCount(auto.restaurant_auto_buy_takeout_count);
    const targets: TakeoutBuyTarget[] = [];
    const push = (
        quota: string,
        slotType: number,
        currency: number,
        enabledKey: string,
        countKey: string,
        itemIds: number[],
        label: string,
        buyToLimit = false,
    ) => {
        const enabled = auto[enabledKey] !== undefined ? auto[enabledKey] === true : legacy;
        if (!enabled) return;
        targets.push({
            quota,
            slotType,
            currency,
            // buyToLimit 的目标按限购上限买满，份数设置不生效。
            count: buyToLimit ? 1 : clampTakeoutCount(auto[countKey] ?? fallbackCount),
            itemIds,
            label,
            buyToLimit,
        });
    };
    push('voucher', TAKEOUT_MALL_SLOTS.gift, TAKEOUT_CURRENCY_VOUCHER,
        'restaurant_auto_buy_takeout_voucher', 'restaurant_auto_buy_takeout_voucher_count', [80041], '礼包商店厨神券外卖');
    push('diamond', TAKEOUT_MALL_SLOTS.gift, TAKEOUT_CURRENCY_DIAMOND,
        'restaurant_auto_buy_takeout_diamond', 'restaurant_auto_buy_takeout_diamond_count', TAKEOUT_ITEM_IDS, '礼包商店钻石外卖');
    push('limited_voucher', TAKEOUT_MALL_SLOTS.limited, TAKEOUT_CURRENCY_VOUCHER,
        'restaurant_auto_buy_takeout_limited_voucher', '', [BARLEY_ITEM_ID], '限时商店厨神券大麦', true);
    push('limited_diamond', TAKEOUT_MALL_SLOTS.limited, TAKEOUT_CURRENCY_DIAMOND,
        'restaurant_auto_buy_takeout_limited_diamond', 'restaurant_auto_buy_takeout_limited_diamond_count', TAKEOUT_ITEM_IDS, '限时商店钻石外卖');
    return targets;
}

function takeoutSlotName(slotType: number): string {
    return slotType === TAKEOUT_MALL_SLOTS.limited ? '限时商店' : '礼包商店';
}

function takeoutCurrencyName(currency: number): string {
    return currency === TAKEOUT_CURRENCY_VOUCHER ? '厨神券' : '钻石';
}

async function autoBuyTakeout(auto: any, guard: any, snapshot?: any): Promise<StepOutcome> {
    const targets = takeoutBuyOptions(auto);
    if (!targets.length) return quiet('外卖购买未启用');
    const { rpc, inScene } = require('./restaurant/transport');
    const { operateRestaurant } = require('./restaurant');
    const { mapMallList } = require('./restaurant/model');
    // 货币余额快照：余额不足的商品直接跳过，不发起注定失败的请求。
    const balances = new Map<number, number>();
    for (const item of snapshot?.bag?.allItems || []) {
        const id = Number(item?.itemId || 0);
        if (id > 0 && !balances.has(id)) balances.set(id, Number(item?.count || 0));
    }
    if (targets.some(t => t.currency === TAKEOUT_CURRENCY_DIAMOND)) {
        try {
            const info = await require('./pay').getRechargeInfo();
            const live = Number(info?.recharge_infos?.[0]?.balance);
            if (Number.isSafeInteger(live) && live >= 0) balances.set(TAKEOUT_CURRENCY_DIAMOND, live);
        } catch (cause) {
            if (stopOnGatewayYield(cause)) throw cause;
            // 余额未确认时保持未知，仅购买免费或余额充足的商品。
        }
    }
    const bySlot = new Map<number, TakeoutBuyTarget[]>();
    for (const target of targets) {
        const group = bySlot.get(target.slotType) || [];
        group.push(target);
        bySlot.set(target.slotType, group);
    }
    const bought: string[] = [];
    const skipped: string[] = [];
    for (const [slotType, group] of bySlot) {
        let products: any[] = [];
        try {
            products = await inScene(async () => {
                const reply = await rpc('mallList', { slot_type: slotType, is_manual_open: false, global_scene_id: 3 });
                return mapMallList(reply, slotType, balances).products || [];
            });
        } catch (cause: any) {
            if (stopOnGatewayYield(cause)) throw cause;
            skipped.push(`${takeoutSlotName(slotType)}读取失败：${cause?.message || cause}`);
            continue;
        }
        for (const target of group) {
            const { quota, currency, itemIds, label, buyToLimit } = target;
            // 按「价格货币 + 奖励道具」筛目标商品；商品奖励份数可能是 10 份 / 20 份装，不按 amount === 1 过滤。
            // 同一路内按目标道具优先级排序（面板文案顺序：小份 → 中份 → 大份），同道具保持商城列表顺序。
            const rankOf = (p: any) => {
                const r = (p.rewards || []).find((x: any) => itemIds.includes(Number(x.itemId)));
                return itemIds.indexOf(Number(r?.itemId));
            };
            const candidates = products.filter((p: any) => Number(p.price?.itemId) === currency
                && (p.rewards || []).some((r: any) => itemIds.includes(Number(r.itemId))))
                .sort((a: any, b: any) => rankOf(a) - rankOf(b));
            if (!candidates.length) {
                skipped.push(`${label}：${takeoutSlotName(slotType)}暂无${takeoutCurrencyName(currency)}可买商品`);
                continue;
            }
            for (const product of candidates) {
                if (!product.canBuy || product.isFree || product.share?.shareOnly || product.adOnly) {
                    skipped.push(`${product.name}：${product.unavailableReason || '不可购买'}`);
                    continue;
                }
                if (!Number.isSafeInteger(product.price?.count) || product.price.count <= 0) {
                    skipped.push(`${product.name}：价格异常`);
                    continue;
                }
                const reward = (product.rewards || []).find((r: any) => itemIds.includes(Number(r.itemId)));
                // 买满限购（如大麦每日限购 2 个）时按服务端限购上限买，忽略份数设置。
                const serverRemaining = Number.isSafeInteger(product.remaining) ? product.remaining : null;
                const cap = buyToLimit
                    ? (product.limitMax > 0 ? product.limitMax : (serverRemaining ?? target.count))
                    : undefined;
                const left = guard.takeoutLeft(currency, quota, cap);
                if (left <= 0) {
                    skipped.push(`${product.name}：今日额度已用完`);
                    continue;
                }
                const times = buyToLimit
                    ? Math.min(left, serverRemaining ?? left)
                    : Math.min(left, target.count, serverRemaining ?? 20);
                for (let i = 0; i < times; i++) {
                    let result: any = null;
                    try {
                        result = await guard.perform({
                            key: `takeout:${quota}:${product.productId}`, label: '购买' + product.name,
                            amount: product.price.count, currency, quota, cap,
                        }, () => operateRestaurant('buyMallGoods', {
                            goodsId: product.productId, slotType, count: 1,
                            // matchAnyAmount：允许「10 份小份外卖」这类多份装，价格仍按列表实时复核。
                            expectedPrice: { id: currency, count: product.price.count, item: Number(reward.itemId), matchAnyAmount: true },
                        }));
                    } catch (cause: any) {
                        const code = String(cause?.code || '');
                        const msg = String(cause?.message || cause || '');
                        // 「暂不可购买 / 已达限购 / 已下架」是服务端给出的预期状态，静默跳过。
                        if (MALL_EXPECTED_CODES.includes(code)) {
                            skipped.push(`${product.name}：${MALL_EXPECTED_TEXT[code] || msg}`);
                            break;
                        }
                        // 真正的异常继续上抛，由巡查流程统一记为失败并留痕。
                        throw cause;
                    }
                    if (!result) break;
                    bought.push(product.name);
                }
            }
        }
    }
    if (bought.length) {
        const extra = skipped.length ? `（跳过 ${skipped.length} 项：${skipped.join('；')}）` : '';
        return keep(`购买${bought.length}笔：${bought.join('、')}${extra}`);
    }
    return quiet(skipped.length ? `未购买：${skipped.join('；')}` : '没有符合条件的商品');
}

/** 仓库有外卖道具时自动使用（默认关闭，按大份→中份→小份）。 */
async function autoUseTakeoutItems(snapshot: any): Promise<StepOutcome> {
    const { operateRestaurant } = require('./restaurant');
    const items = (snapshot.bag?.allItems || [])
        .filter((it: any) => [80043, 80042, 80041].includes(it.itemId) && it.canUse && !it.locked && Number(it.realCount ?? it.count) > 0);
    if (!items.length) return quiet('仓库没有可使用外卖道具');
    const used: string[] = [];
    for (const item of items.sort((a: any, b: any) => b.itemId - a.itemId).slice(0, 3)) {
        try {
            const r = await operateRestaurant('useItem', { itemId: item.itemId, count: 1, uid: item.uid });
            if (Number(r?.completed || 0) > 0) used.push(item.name);
        } catch (cause: any) {
            if (stopOnGatewayYield(cause)) throw cause;
            logErrorOnce(`use-takeout:${item.itemId}:${errorSignature(cause)}`, 'restaurant_auto_use_items',
                `自动使用外卖道具「${item.name}」失败：${cause?.message || cause}`);
            break;
        }
    }
    return used.length ? keep(`自动使用外卖道具：${used.join('、')}`) : quiet('外卖道具暂未使用成功');
}

function collectRemainingDecorStacks(
    snapshot: any,
    consumedByItemId: Record<number, number> = {},
): Array<{ itemId: number; name: string; uid: any; left: number }> {
    const remainingDeduction = new Map<number, number>();
    for (const [key, value] of Object.entries(consumedByItemId || {})) {
        const id = Number(key);
        const count = Math.floor(Number(value));
        if (Number.isSafeInteger(id) && id > 0 && Number.isSafeInteger(count) && count > 0) {
            remainingDeduction.set(id, count);
        }
    }
    const rawItems = (snapshot?.bag?.allItems || [])
        .filter((it: any) => RESTAURANT_DECOR_ITEM_IDS.includes(it.itemId) && it.canUse && !it.locked && Number(it.realCount ?? it.count) > 0);
    const stacks: Array<{ itemId: number; name: string; uid: any; left: number }> = [];
    for (const it of rawItems) {
        const rawCount = Number(it.realCount ?? it.count);
        const toDeduct = remainingDeduction.get(it.itemId) || 0;
        const deducted = Math.min(rawCount, toDeduct);
        if (deducted > 0) remainingDeduction.set(it.itemId, toDeduct - deducted);
        const left = rawCount - deducted;
        if (left > 0) {
            stacks.push({ itemId: it.itemId, name: it.name, uid: it.uid, left });
        }
    }
    return stacks;
}

/**
 * 仓库有餐厅摆花类装饰道具时自动使用（默认关闭）。
 * 大麦 6021 / 满堂红 6022 / 彩蝶迎宾 6023：摆在自己或好友餐厅可提升亲密度。
 * 与外卖道具分开控制，避免误用充值类道具。
 */
async function autoUseDecorItems(snapshot: any, consumedByItemId: Record<number, number> = {}): Promise<StepOutcome> {
    const { operateRestaurant } = require('./restaurant');
    const items = collectRemainingDecorStacks(snapshot, consumedByItemId);
    if (!items.length) return { ...quiet('仓库没有可使用的餐厅装饰道具'), consumedByItemId: {} };
    const used: string[] = [];
    const usedByItemId: Record<number, number> = {};
    for (const item of items.slice(0, 3)) {
        try {
            const r = await operateRestaurant('useItem', { itemId: item.itemId, count: 1, uid: item.uid });
            if (Number(r?.completed || 0) > 0) {
                used.push(item.name);
                usedByItemId[item.itemId] = (usedByItemId[item.itemId] || 0) + 1;
            }
        } catch (cause: any) {
            if (stopOnGatewayYield(cause)) throw cause;
            // 道具不足 / 摆放次数用尽 / 位置已满 / 参数组合不匹配属于预期状态，不刷错误日志。
            const code = String(cause?.code || '');
            const msg = String(cause?.message || cause || '');
            const expected = code === 'RESTAURANT_ITEM_USE_UNCONFIRMED'
                || code === '1000019'
                || /1000019|1000020|1020001/.test(msg)
                || /不足|摆放|次数|位置|已满/.test(msg);
            if (expected) {
                logEvent('restaurant_auto_use_decor', `自动摆放「${item.name}」未成功：${msg}`, 'skipped');
                break;
            }
            logErrorOnce(`use-decor:${item.itemId}:${errorSignature(cause)}`, 'restaurant_auto_use_decor',
                `自动摆放装饰道具「${item.name}」失败：${msg}`);
            break;
        }
    }
    return used.length
        ? { ...keep(`自动摆放餐厅装饰：${used.join('、')}`), consumedByItemId: usedByItemId }
        : { ...quiet('餐厅装饰暂未摆放成功'), consumedByItemId: usedByItemId };
}

/**
 * 自动将仓库中的餐厅鲜花类装饰（大麦 6021 / 满堂红 6022 / 彩蝶迎宾 6023）送给指定好友餐厅。
 * 仅对显式配置的 restaurant_decor_gift_gids 生效，跳过自身与黑名单，绝不遍历全部好友；
 * 每次送花前查询密友每周亲密度余量，亲密度已满（remaining <= 0）或无法确认可加亲密时跳过不送。
 */
async function autoGiftDecorToFriends(
    snapshot: any,
    auto: any,
    deps: { fetchWeeklyIntimacy?: (gid: string, itemId: number) => Promise<any>; consumedByItemId?: Record<number, number> } = {},
    consumedByItemId: Record<number, number> = {},
): Promise<StepOutcome> {
    const { operateRestaurant } = require('./restaurant');
    const { getUserState } = require('../utils/network');
    const fetchWeeklyIntimacy = deps.fetchWeeklyIntimacy || require('./close-friend').fetchWeeklyIntimacy;
    const selfGid = String(getUserState()?.gid || '').trim();
    const blocked = new Set((Array.isArray(auto?.restaurant_friend_blacklist) ? auto.restaurant_friend_blacklist : [])
        .map((id: any) => String(id ?? '').trim()));
    if (selfGid) blocked.add(selfGid);
    const targets = [...new Set<string>(
        (Array.isArray(auto?.restaurant_decor_gift_gids) ? auto.restaurant_decor_gift_gids : [])
            .map((id: any) => String(id ?? '').trim())
            .filter((id: string) => /^[1-9]\d{0,18}$/.test(id) && !blocked.has(id)),
    )];
    if (!targets.length) return { ...quiet('未配置餐厅送花目标好友'), consumedByItemId: {} };

    const priorConsumed = Object.keys(consumedByItemId || {}).length
        ? consumedByItemId
        : (deps?.consumedByItemId || {});
    const stacks = collectRemainingDecorStacks(snapshot, priorConsumed);
    if (!stacks.length) return { ...quiet('仓库没有可送给好友的餐厅鲜花'), consumedByItemId: {} };

    const sent: string[] = [];
    const giftedByItemId: Record<number, number> = {};
    let skippedIntimacyFull = 0;
    const maxGiftsPerRound = 3;
    for (const hostGid of targets) {
        if (sent.length >= maxGiftsPerRound) break;
        let hostDone = false;
        for (const stack of stacks) {
            while (stack.left > 0 && sent.length < maxGiftsPerRound && !hostDone) {
                // 每次送花前复核本周亲密度余量：满额或非密友无法加亲密就不浪费鲜花。
                try {
                    const weekly = await fetchWeeklyIntimacy(hostGid, stack.itemId);
                    if (!(Number(weekly?.remaining) > 0)) {
                        skippedIntimacyFull += 1;
                        logEvent('restaurant_auto_gift_decor', `好友 ${hostGid} 本周亲密度已满，跳过送花「${stack.name}」`, 'skipped');
                        hostDone = true;
                        break;
                    }
                } catch (cause: any) {
                    if (stopOnGatewayYield(cause)) throw cause;
                    skippedIntimacyFull += 1;
                    logEvent('restaurant_auto_gift_decor', `好友 ${hostGid} 无法确认亲密度余量（${cause?.message || cause}），跳过送花`, 'skipped');
                    hostDone = true;
                    break;
                }

                try {
                    const r = await operateRestaurant('useItem', {
                        itemId: stack.itemId,
                        count: 1,
                        uid: stack.uid,
                        hostGid,
                    });
                    if (Number(r?.completed || 0) > 0) {
                        stack.left -= 1;
                        giftedByItemId[stack.itemId] = (giftedByItemId[stack.itemId] || 0) + 1;
                        sent.push(`${stack.name}→好友 ${hostGid}`);
                    } else {
                        break;
                    }
                } catch (cause: any) {
                    if (stopOnGatewayYield(cause)) throw cause;
                    const code = String(cause?.code || '');
                    const msg = String(cause?.message || cause || '');
                    const expected = code === 'RESTAURANT_ITEM_USE_UNCONFIRMED'
                        || /1000020|1020001|1054003|1005030/.test(msg)
                        || /摆放|次数|位置|已满|上限|餐厅未创建|非双方同玩好友/.test(msg);
                    if (expected) {
                        logEvent('restaurant_auto_gift_decor', `自动送花「${stack.name}」到好友 ${hostGid} 未成功：${msg}`, 'skipped');
                        if (/位置|已满|上限|餐厅未创建|非双方同玩好友|1054003|1005030/.test(msg)) hostDone = true;
                        break;
                    }
                    logErrorOnce(`gift-decor:${hostGid}:${stack.itemId}:${errorSignature(cause)}`, 'restaurant_auto_gift_decor',
                        `自动送花「${stack.name}」到好友 ${hostGid} 失败：${msg}`);
                    hostDone = true;
                    break;
                }
            }
        }
    }
    if (sent.length) return { ...keep(`自动给好友送花：${sent.join('、')}`), consumedByItemId: giftedByItemId };
    if (skippedIntimacyFull > 0) return { ...quiet('目标好友亲密度已满或无法确认可加亲密，跳过送花'), consumedByItemId: giftedByItemId };
    return { ...quiet('本轮暂未向好友送出餐厅鲜花'), consumedByItemId: giftedByItemId };
}

/** 通知只触发免费领取，与完整巡查共享账号锁、场景、动作上限和发送前校验。 */
async function runRestaurantClaimPass(): Promise<any> {
    return require('../utils/request-context').runWithRequestClass('background', () =>
        runRestaurantAutomation(undefined, { claimsOnly: true }));
}

function scheduleRestaurantClaimPass(delayMs = 1200): void {
    if (!ready() || !Number.isFinite(nextFull) || Number.isFinite(nextClaim)) return;
    const now = Date.now();
    nextClaim = Math.max(now + delayMs, lastClaimPassAt === null ? 0 : lastClaimPassAt + CLAIM_PASS_MIN_INTERVAL_MS);
    wake();
}

function hasClaimableTaskNotify(taskInfo: any): boolean {
    const info = taskInfo?.task_info || taskInfo;
    if (!info) return false;
    const entries = [
        ...(info.growth_tasks || []),
        ...(info.daily_tasks || []),
        ...(info.tasks || []),
    ];
    if (entries.some((e: any) => {
        const target = Number(e.total_progress ?? e.target);
        return !!e.is_unlocked && !e.is_claimed && target > 0 && Number(e.progress) >= target;
    })) return true;
    return (info.actives || []).some((a: any) => (a.rewards || []).some((r: any) => Number(r.status) === 2));
}

/** 监听餐厅场景的任务/活动变更通知，出现可领取奖励时立即触发自动领取（有最小间隔保护）。 */
function installRestaurantClaimNotifier(): void {
    if (notifyHooksInstalled) return;
    notifyHooksInstalled = true;
    const { networkEvents } = require('../utils/network');
    const { getAutomation } = require('../models/store');
    networkEvents.on('taskInfoNotify', (taskInfo: any, context?: { globalSceneId?: number }) => {
        if (context?.globalSceneId !== 3) return;
        if (!isEnabled(getAutomation() || {})) return;
        if (!hasClaimableTaskNotify(taskInfo)) return;
        scheduleRestaurantClaimPass(1000);
    });
    networkEvents.on('activitiesChanged', () => {
        if (!isEnabled(getAutomation() || {})) return;
        scheduleRestaurantClaimPass(1500);
    });
}


interface RunOptions { manual?: boolean; claimsOnly?: boolean; studyHandoffOnly?: boolean; staffWakeOnly?: boolean }

async function runRestaurantAutomation(automation?: any, options: RunOptions = {}): Promise<any> {
    if (queued) return { skipped: 'busy' };
    queued = true;
    try {
        return await runRestaurantAutomationInner(automation, options);
    } finally {
        queued = false;
        wake();
    }
}

async function runRestaurantAutomationInner(automation: any, options: RunOptions): Promise<any> {
    const { getAutomation } = require('../models/store');
    const { runExclusiveAutomationTask } = require('./automation-lock');
    const provided = automation && typeof automation === 'object' ? automation : null;
    if (options.manual && !provided) throw new Error('缺少餐厅自动化配置');
    const initial = provided || getAutomation() || {};
    if (!isEnabled(initial) && !options.manual) {
        skipOnce('disabled', '餐厅自动化开关未开启，跳过本轮');
        return { skipped: 'disabled' };
    }

    const revisionAtStart = revision;
    return runExclusiveAutomationTask('restaurant_automation', async () => {
        if (revisionAtStart !== revision || !ready() || !checkPriority()) return { skipped: 'yield' };
        const { getRestaurantState: getState, operateRestaurant, inRestaurantScene, isRestaurantUnlocked } = require('./restaurant');
        const auto = { ...(provided || getAutomation() || {}) };
        if (!isEnabled(auto)) return { skipped: 'disabled' };
        if (typeof isRestaurantUnlocked === 'function' && !isRestaurantUnlocked()) return { skipped: 'locked' };
        const mallEnabled = mallFreeSwitch(auto, 'restaurant_auto_mall_daily_welfare') || mallFreeSwitch(auto, 'restaurant_auto_mall_opening_share');
        if (options.claimsOnly && !auto.restaurant_auto_task && !auto.restaurant_auto_activity_claim && !mallEnabled)
            return { skipped: 'claim_disabled' };
        const { runStudy, runRecall, runFriendPatrol, extractActiveStudyEndMs } = require('./restaurant/auto-social');
        const { autoClaimWage, autoHire } = require('./restaurant/auto-staff');
        const { runKitchen } = require('./restaurant/auto-dishes');
        const { makeGuard } = require('./restaurant/auto-budget');
        const { getWs, getUserState } = require('../utils/network');
        const { withRound } = require('./restaurant/round');
        const socket = getWs(), gid = String(getUserState().gid), day = todayKey();
        const rawAuto = { ...auto };
        const configKeys = Object.keys(rawAuto).filter(key => key.startsWith('restaurant_'));
        const current = () => {
            if (halted || day !== todayKey() || socket !== getWs() || String(getUserState().gid) !== gid) return false;
            if (revision !== revisionAtStart || !ready() || !checkPriority()) return false;
            if (provided) return true;
            const actual = getAutomation();
            return configKeys.every(key => JSON.stringify(rawAuto[key]) === JSON.stringify(actual[key]));
        };
        let halted = false;
        const problems: string[] = [];
        const failedDetails: string[] = [];
        let changedSteps = 0;
        let quietSteps = 0;
        let failedSteps = 0;
        let skippedSteps = 0;
        const runStep = async (
            label: string,
            event: string,
            enabled: boolean,
            fn: () => Promise<StepOutcome | string>,
        ) => {
            if (!enabled || currentRound()?.reason || !current()) {
                skippedSteps += 1;
                return;
            }
            try {
                const { runWithSendContext } = require('./ranch/context');
                const raw = await runWithSendContext({
                    check: () => current() ? null : Error('餐厅配置或连接已变化，请重新巡查'),
                    onSent: () => {},
                }, fn);
                const outcome: StepOutcome = typeof raw === 'string' ? keep(raw) : raw;
                if (!outcome || !outcome.detail) return;
                if (outcome.changed) {
                    changedSteps += 1;
                    if (event === 'restaurant_auto_study') lastStudySkipMsg = '';
                    if (event === 'restaurant_auto_hire') lastHireSkipMsg = '';
                    if (event === 'restaurant_auto_upgrade_facilities') lastUpgradeSkipMsg = '';
                    if (event === 'restaurant_auto_recall_study' && !outcome.blocked) lastRecallBlockMsg = '';
                    logEvent(event, `餐厅自动化「${label}」完成：${outcome.detail}`, 'ok');
                } else {
                    quietSteps += 1;
                    if (event === 'restaurant_auto_research') problems.push(`${label}：${outcome.detail}`);
                    if (event === 'restaurant_auto_recall_study' && outcome.blocked) {
                        problems.push(`${label}：${outcome.detail}`);
                        if (outcome.detail !== lastRecallBlockMsg) {
                            lastRecallBlockMsg = outcome.detail;
                            logEvent(event, `餐厅自动化「${label}」暂停等待处理：${outcome.detail}`, 'error');
                        }
                    }
                    if (event === 'restaurant_auto_study'
                        && !outcome.detail.startsWith('已有偷师进行中')
                        && outcome.detail !== lastStudySkipMsg) {
                        lastStudySkipMsg = outcome.detail;
                        logEvent(event, `餐厅自动化「${label}」暂未派出：${outcome.detail}`, 'skipped');
                    }
                    if (event === 'restaurant_auto_hire'
                        && outcome.detail !== lastHireSkipMsg) {
                        lastHireSkipMsg = outcome.detail;
                        logEvent(event, `餐厅自动化「${label}」暂未雇佣：${outcome.detail}`, 'skipped');
                    }
                    if (event === 'restaurant_auto_upgrade_facilities'
                        && outcome.notify === true
                        && outcome.detail !== lastUpgradeSkipMsg) {
                        lastUpgradeSkipMsg = outcome.detail;
                        logEvent(event, `餐厅自动化「${label}」：${outcome.detail}`, 'skipped');
                    }
                }
            } catch (cause: any) {
                if (Array.isArray(cause?.staffNotifications) && cause.staffNotifications.length) {
                    emitRestaurantNotifications(cause.staffNotifications);
                }
                if (cause?.outcomeUnknown || cause?.code === 'RESTAURANT_FRIEND_LEAVE_UNCONFIRMED') halted = true;
                if (stopOnGatewayYield(cause)) return;
                failedSteps += 1;
                const detail = String(cause?.message || cause || '执行失败');
                problems.push(label + '：' + detail);
                failedDetails.push(failedStepBrief(label, cause));
                logErrorOnce(`step:${event}:${errorSignature(cause)}`, event, `餐厅自动化「${label}」失败：${detail}`);
            }
        };

        for (const key of Object.keys(RESTAURANT_DEFAULTS))
            auto[key] = normalizeRestaurantNumber(key, auto[key]);
        const round: import('./restaurant/round').Round = {
            auto,
            deadline: Date.now() + normalizeRestaurantNumber('restaurant_max_seconds', auto.restaurant_max_seconds) * 1000,
            valid: () => current(),
            writes: 0,
            prices: new Map<string, number>(),
            balances: new Map<number, number>(),
            reason: '',
        };
        const runBody = async () => {
        let snapshot: any;
        if (!options.claimsOnly) {
            try {
                snapshot = await getState('overview');
            } catch (cause: any) {
                if (stopOnGatewayYield(cause)) return { skipped: 'yield', failed: 0 };
                const detail = String(cause?.message || cause || '读取失败');
                logErrorOnce(`snapshot:${errorSignature(cause)}`, 'restaurant_auto', `餐厅自动化读取快照失败：${detail}`);
                return { ok: false, error: detail, failed: 1, changedSteps, quietSteps, failedSteps: 1 };
            }
            if (!snapshot?.exists) {
                skipOnce('not_created', '餐厅尚未创建，餐厅自动化跳过本轮');
                return { skipped: 'not_created', changedSteps, quietSteps, failedSteps, skippedSteps };
            }
        }

        let claimed = 0;
        const studyHandoffOnly = options.studyHandoffOnly === true;
        const staffWakeOnly = options.staffWakeOnly === true;
        const claim = (fn: () => Promise<{ count: number, detail: string }>) => async () => {
            const r = await fn();
            claimed += r.count;
            return r.count > 0 ? keep(r.detail) : quiet(r.detail);
        };
        if (!studyHandoffOnly && !staffWakeOnly) {
            await runStep('自动领取每日礼包与任务 / 成长任务', 'restaurant_auto_task',
                auto.restaurant_auto_task === true, claim(claimTasksAndActives));
            await runStep('自动领取餐厅活动已完成内容', 'restaurant_auto_activity',
                auto.restaurant_auto_activity_claim === true, claim(claimActivityRewards));
            await runStep('自动领取商城每日福利 / 开业分享', 'restaurant_auto_mall_free',
                mallEnabled, claim(() => claimMallFreeBenefits(auto)));
            if (options.claimsOnly)
                return { ok: !failedSteps, claimed, failed: failedSteps, fetchedAt: Date.now() };
        }

        const guard = makeGuard(auto, snapshot);
        let nextStaffWakeAtMs = 0;
        if (!studyHandoffOnly && !staffWakeOnly) {
            const buyTargets = takeoutBuyOptions(auto);
            await runStep('自动购买商城外卖与限时商品', 'restaurant_auto_buy_takeout', buyTargets.length > 0,
                () => autoBuyTakeout(auto, guard, snapshot));

            await runStep('选菜与补货', 'restaurant_auto_restock', auto.restaurant_auto_select_dish === true || auto.restaurant_auto_restock === true,
                () => runKitchen(snapshot, auto, guard));

            await runStep('自动打扫餐厅垃圾', 'restaurant_auto_clean_trash', auto.restaurant_auto_clean_trash === true, async () => {
                const trashes = snapshot.social?.trashes || [];
                if (!trashes.length) return quiet('自家没有待清理垃圾');
                // 有垃圾但服务端不允许清理（can_clean_trash=false）时请求必然失败，不必每轮去撞。
                if (snapshot.social?.canCleanTrash !== true) return quiet('服务端暂不允许清理自家垃圾');
                const r = await operateRestaurant('cleanTrash', { gid: '' });
                return keep(`清理 ${r?.completed || trashes.length} 处垃圾`);
            });

            await runStep('自动清理好友社交物品', 'restaurant_auto_clean_social', auto.restaurant_auto_clean_social_items === true, async () => {
                const items = snapshot.social?.socialItems || [];
                if (!items.length) return quiet('没有待清理的社交物品');
                const r = await operateRestaurant('cleanSocialItems', {});
                return keep(`清理 ${r?.completed || items.length} 件社交物品`);
            });

            await runStep('仓库有外卖道具时自动使用', 'restaurant_auto_use_items', auto.restaurant_auto_use_items === true,
                () => autoUseTakeoutItems(snapshot));

            let usedDecorConsumed: Record<number, number> = {};
            await runStep('仓库有餐厅装饰道具时自动摆放', 'restaurant_auto_use_decor', auto.restaurant_auto_use_decor === true,
                async () => {
                    const res = await autoUseDecorItems(snapshot);
                    if (res?.consumedByItemId) usedDecorConsumed = res.consumedByItemId;
                    return res;
                });

            await runStep('仓库有餐厅装饰道具时自动送给指定好友', 'restaurant_auto_gift_decor', auto.restaurant_auto_gift_decor === true,
                () => autoGiftDecorToFriends(snapshot, auto, {}, usedDecorConsumed));

            await runStep('菜谱试配和研发', 'restaurant_auto_research', auto.restaurant_auto_research_recipe === true,
                () => require('./restaurant/auto-recipes').autoResearchRecipes(snapshot, auto, guard, operateRestaurant));
            await runStep('领取兼职工资', 'restaurant_auto_claim_reward', auto.restaurant_auto_claim_reward === true,
                () => autoClaimWage(guard));
            await runStep('自动升级餐厅设施', 'restaurant_auto_upgrade_facilities', auto.restaurant_auto_upgrade_facilities === true,
                () => require('./restaurant/auto-upgrade').autoUpgradeFacilities(snapshot, auto, guard));
        }
        if (!studyHandoffOnly) {
            await runStep('按空岗雇佣员工', 'restaurant_auto_hire', auto.restaurant_auto_hire === true,
                async () => {
                    const res = await autoHire(auto, guard);
                    if (res?.nextStaffWakeAtMs) nextStaffWakeAtMs = res.nextStaffWakeAtMs;
                    if (Array.isArray(res?.notifications) && res.notifications.length) {
                        emitRestaurantNotifications(res.notifications);
                    }
                    return res;
                });
        }
        if (!staffWakeOnly) {
            let recalled = false;
            let recallBlocked = false;
            const fastStudy = auto.restaurant_auto_study_fast === true;
            await runStep('召回已完成偷师', 'restaurant_auto_recall_study', auto.restaurant_auto_recall_study === true, async () => {
                const result = await runRecall(snapshot, auto, guard);
                recalled = result.changed;
                recallBlocked = Boolean(result.blocked);
                // 刚召回空出偷师位就立刻清掉冷却，让下面的派遣步骤无缝开下一道。
                if (recalled) lastStudyAttemptAt = 0;
                return result;
            });
            if (!studyHandoffOnly) {
                await runStep('好友餐厅巡查与蹭饭', 'restaurant_auto_patrol',
                    auto.restaurant_auto_patrol === true || auto.restaurant_auto_mooch === true || auto.restaurant_auto_mooch_dish === true || auto.restaurant_auto_place_items === true,
                    () => runFriendPatrol(snapshot, auto, guard));
            }
            let nextStudyEndAtMs = 0;
            let studyRetryAfterMs = 0;
            let latestStudyDispatches = snapshot.studyDispatches;
            const studyCooldownMs = fastStudy ? STUDY_FAST_COOLDOWN_MS : STUDY_ATTEMPT_COOLDOWN_MS;
            const studyCooldownReady = recalled || studyHandoffOnly
                || Date.now() - lastStudyAttemptAt >= studyCooldownMs;
            await runStep('派遣偷师', 'restaurant_auto_study',
                auto.restaurant_auto_study === true && studyCooldownReady,
                async () => {
                    // Recall changes both available seats and recipe proficiency.
                    const studyState = recalled ? await getState('recipes') : snapshot;
                    if (!studyState?.exists) return quiet('偷师进度未确认');
                    latestStudyDispatches = studyState.studyDispatches;
                    const res = await runStudy(studyState, auto, guard, () => { lastStudyAttemptAt = Date.now(); });
                    if (res?.studyEndAtMs) nextStudyEndAtMs = res.studyEndAtMs;
                    if (res?.retryAfterMs) studyRetryAfterMs = res.retryAfterMs;
                    return res;
                });
            // 按当前进行中/新派遣的偷师结束时间安排准点唤醒；若因待缴学费受阻且无进行中任务，不再高频空转唤醒。
            if (!options.manual) {
                const wakeEndMs = recallBlocked && !recalled
                    ? 0
                    : (nextStudyEndAtMs || extractActiveStudyEndMs(latestStudyDispatches));
                if (wakeEndMs > 0 && fastStudy && (auto.restaurant_auto_recall_study === true || auto.restaurant_auto_study === true)) {
                    scheduleStudyWake(wakeEndMs);
                } else if (wakeEndMs === 0 && !recallBlocked && studyRetryAfterMs > 0 && auto.restaurant_auto_study === true) {
                    scheduleStudyRetry(studyRetryAfterMs);
                }
            }
        }
        // 人才市场存在高阶倒计时候选人或在岗员工即将到期时，按最早可用时间安排准点唤醒；关闭时清理残留唤醒。
        if (!options.manual && !studyHandoffOnly) {
            if (auto.restaurant_auto_hire === true && auto.restaurant_staff_wake_enabled !== false && nextStaffWakeAtMs > 0) {
                scheduleStaffWake(nextStaffWakeAtMs);
            } else if (auto.restaurant_auto_hire !== true || auto.restaurant_staff_wake_enabled === false) {
                nextStaffWake = Infinity;
                if (auto.restaurant_auto_hire !== true) {
                    try { require('./restaurant/auto-staff').clearStaffCountdownWatches?.(); } catch { /* ignore */ }
                    try { require('./restaurant/auto-staff').clearStaffAutoStatus?.(); } catch { /* ignore */ }
                }
            }
        }

        const failSuffix = failedDetails.length ? `（${failedDetails.join('、')}）` : '';
        const summary = `餐厅自动化本轮结束：执行 ${changedSteps} 项，无变化 ${quietSteps} 项，失败 ${failedSteps} 项${failSuffix}，跳过 ${skippedSteps} 项`;
        guard.finish([summary, ...problems].join('；'));
        logEvent('restaurant_auto', summary, failedSteps ? 'error' : 'ok', {
            completed: changedSteps,
            quiet: quietSteps,
            failed: failedSteps,
            skipped: skippedSteps,
            ...(failedDetails.length ? { failedStepsDetail: failedDetails } : {}),
        });
        return { ok: failedSteps === 0, completed: changedSteps, quiet: quietSteps, failed: failedSteps, skipped: skippedSteps, fetchedAt: Date.now() };
        };
        let result: any;
        try {
            result = await inRestaurantScene(() => withRound(round, runBody));
        } catch (cause: any) {
            if (stopOnGatewayYield(cause)) return { skipped: 'yield', failed: 0 };
            throw cause;
        }
        lastRun = Date.now();
        if (round.reason) return { ...result, interrupted: round.reason, limitReached: !!round.limitReached };
        return result;
    });
}

async function runRestaurantTick(_scheduler?: any, _isReady?: any): Promise<void> {
    const now = Date.now();
    if (!ready() || now < nextRunAt()) return;
    const version = revision;
    const full = now >= nextFull;
    const studyDue = !full && now >= nextStudyWake;
    const staffDue = !full && !studyDue && now >= nextStaffWake;
    if (full) {
        nextFull = now + scheduledIntervalMs;
        nextStudyWake = Infinity;
        nextStaffWake = Infinity;
    } else if (studyDue) {
        nextStudyWake = Infinity;
    } else if (staffDue) {
        nextStaffWake = Infinity;
    }
    if (!studyDue && !staffDue) {
        nextClaim = Infinity;
        lastClaimPassAt = now;
    }
    try {
        const result = await (full
            ? runRestaurantAutomation()
            : studyDue
                ? runRestaurantAutomation(undefined, { studyHandoffOnly: true })
                : staffDue
                    ? runRestaurantAutomation(undefined, { staffWakeOnly: true })
                    : runRestaurantClaimPass());
        if (version !== revision) return;
        if (result?.ok === false) throw new Error(result.error || '部分动作未完成');
        // 达到用户设置的单轮上限后等下次正常调度，不按网关拥堵每 30 秒再跑一次。
        if (result?.skipped === 'yield' || result?.skipped === 'busy' || (result?.interrupted && !result.limitReached)) {
            if (full) nextFull = Math.min(nextFull, Date.now() + 30000);
            else if (studyDue) nextStudyWake = Math.min(nextStudyWake, Date.now() + 30000);
            else if (staffDue) nextStaffWake = Math.min(nextStaffWake, Date.now() + 30000);
            else scheduleRestaurantClaimPass(0);
        }
        if (full || studyDue || staffDue) failureCount = retryAt = 0;
    } catch (cause: any) {
        if (version !== revision) return;
        if (!full && !studyDue && !staffDue) {
            logErrorOnce('pass:' + errorSignature(cause), 'restaurant_auto', '餐厅自动领取异常：' + (cause?.message || cause));
            return;
        }
        retryAt = Date.now() + Math.min(1800000, 30000 * 2 ** Math.min(6, failureCount++));
        if (full) nextFull = retryAt;
        else if (studyDue) nextStudyWake = retryAt;
        else nextStaffWake = retryAt;
        logErrorOnce('round:' + errorSignature(cause), 'restaurant_auto', '餐厅巡查退避：' + (cause?.message || cause));
    } finally {
        wake();
    }
}

function startRestaurantTimer(
    _scheduler: any,
    isReady: () => boolean,
    notify: () => void = () => {},
    canRun: () => boolean = () => true,
    changed = false,
): void {
    installRestaurantClaimNotifier();
    ready = isReady;
    wake = notify;
    checkPriority = canRun;
    const auto = require('../models/store').getAutomation() || {};
    const minutes = normalizeRestaurantCheckMinutes(auto.restaurant_interval_minutes ?? auto.restaurant_check_minutes);
    const interval = minutes * 60000;
    if (!isReady() || !isEnabled(auto)) {
        resetSchedule();
        scheduledIntervalMs = 0;
        return;
    }
    if (!changed && scheduledIntervalMs === interval && Number.isFinite(nextFull)) return;
    const previous = scheduledIntervalMs;
    resetSchedule();
    scheduledIntervalMs = interval;
    nextFull = Date.now() + (previous && interval !== previous ? interval : changed ? 2000 : INITIAL_DELAY_MS);
    logEvent('restaurant_auto', `餐厅自动化已接入统一调度，间隔 ${minutes} 分钟`);
    wake();
}

module.exports = {
    isEnabled,
    runRestaurantAutomation,
    runRestaurantClaimPass,
    scheduleRestaurantClaimPass,
    scheduleStaffWake,
    setRestaurantPushNotifier,
    notifyStudyDispatched,
    notifyStudyRecalled,
    runRestaurantTick,
    startRestaurantTimer,
    nextRunAt,
    resetSchedule,
    takeoutBuyOptions,
    autoBuyTakeout,
    autoUseDecorItems,
    autoGiftDecorToFriends,
};
