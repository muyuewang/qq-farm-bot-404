/**
 * QQ 餐厅日常自动化（基于官方 restaurantpb / taskpb / itempb 协议）。
 * 默认关闭；开启后按 restaurant_check_minutes（默认 30 分钟）一轮，走全局 automation-lock。
 * 日志降噪原则：只有「实际发生动作」或「首次出现异常」才写单步日志；
 * 无可领奖励的通知轮次完全静默，避免任务通知把日志刷屏。
 */

import { currentRound, withRound, checkpoint } from './restaurant/round';
import { hirePlan, wageIds } from './restaurant/policy';
import { RESTAURANT_DEFAULTS, normalizeRestaurantNumber } from '../config/restaurant-automation';

let revision = 0;
let queued = false;
let nextFull = Infinity;
let nextClaim = Infinity;
let retryAt = 0;
let failureCount = 0;
let lastRun = 0;
let wake: () => void = () => {};
let ready: () => boolean = () => true;
let checkPriority: () => boolean = () => true;
let friendCursor = 0;

function resetSchedule() {
    revision++;
    nextFull = nextClaim = Infinity;
    retryAt = failureCount = 0;
    if (claimDebounceTimer) clearTimeout(claimDebounceTimer);
    claimDebounceTimer = null;
}
function nextRunAt() {
    return queued ? Infinity : Math.max(retryAt, Math.min(nextClaim, nextFull));
}
function getStatus() {
    const at = nextRunAt();
    return { lastRun, nextRunAt: Number.isFinite(at) ? at : null, running: queued };
}

function expectedPrice(product: any) {
    return { free: product.isFree, currency: product.price.itemId, unit: product.price.count, name: product.name };
}

async function runRestaurantAutomation(automation?: any, options: { manual?: boolean; claimOnly?: boolean } = {}) {
    const { getAutomation } = require('../models/store');
    const { runExclusiveAutomationTask } = require('./automation-lock');
    const { isRestaurantUnlocked, inRestaurantScene } = require('./restaurant');
    const manual = options.manual === true;
    if (manual && (!automation || typeof automation !== 'object' || Array.isArray(automation)))
        throw new Error('缺少餐厅自动化配置');
    if (queued) return { skipped: 'busy' };
    const whenQueued = revision;
    queued = true;
    try {
        return await runExclusiveAutomationTask('restaurant_automation', async () => {
            const auto = { ...(automation ?? getAutomation()) };
            if (!isEnabled(auto) || revision !== whenQueued || !ready()) return { skipped: 'disabled' };
            if (!isRestaurantUnlocked()) return { skipped: 'locked' };
            if (!checkPriority()) return { skipped: 'yield' };
            for (const key of Object.keys(RESTAURANT_DEFAULTS))
                auto[key] = normalizeRestaurantNumber(key, auto[key]);
            if (manual) {
                // 缺失开关不能从已保存配置继承，避免旧面板误启动购买。
                for (const key of ['restaurant_auto_mall_daily_welfare', 'restaurant_auto_mall_opening_share'])
                    auto[key] = auto[key] === true;
            }
            const round = { auto, deadline: Date.now() + auto.restaurant_max_seconds * 1000,
                valid: () => revision === whenQueued && ready() && checkPriority(),
                writes: 0, prices: new Map<string, number>(), balances: new Map<number, number>(), reason: '' };
            const result = await inRestaurantScene(() => withRound(round, async () => {
                checkpoint();
                const first = await require('./restaurant').getRestaurantState('overview');
                if (!first?.exists) return { skipped: 'not_created' };
                if (options.claimOnly) return runRestaurantClaimPass(auto);
                return executeSteps(auto, first);
            }));
            lastRun = Date.now();
            if (result?.sceneRestored === false) throw new Error('餐厅巡查后场景未恢复');
            if (round.reason) {
                logEvent('restaurant_auto', '本轮提前结束：' + round.reason, 'skip');
                return { ...result, interrupted: round.reason };
            }
            return result;
        }, { detached: !manual, coalesce: !manual, deadline: Date.now() + (manual ? 20000 : 10000) });
    } finally {
        queued = false;
        wake();
    }
}

async function runRestaurantTick() {
    const now = Date.now();
    if (!ready() || now < nextRunAt()) return;
    const version = revision;
    const claimOnly = now < nextFull;
    if (!claimOnly) nextFull = now + scheduledIntervalMs;
    nextClaim = Infinity;
    lastClaimPassAt = now;
    try {
        const result = await runRestaurantAutomation(undefined, { claimOnly });
        if (version !== revision) return;
        if (result?.skipped === 'yield' || result?.interrupted) {
            if (claimOnly) nextClaim = Date.now() + 30000;
            else nextFull = Math.min(nextFull, Date.now() + 30000);
        }
        if (result?.ok === false) throw new Error(result.error || '部分动作未完成');
        failureCount = retryAt = 0;
    } catch (cause: any) {
        if (version !== revision) return;
        retryAt = Date.now() + Math.min(1800000, 30000 * 2 ** Math.min(6, failureCount++));
        if (claimOnly) nextClaim = retryAt;
        else nextFull = retryAt;
        logErrorOnce('round:' + errorSignature(cause), 'restaurant_auto', '餐厅巡查退避：' + cause.message);
    } finally { wake(); }
}

function startRestaurantTimer(scheduler: any, isReady: () => boolean, notify = () => {}, canRun = () => true, changed = false) {
    installRestaurantClaimNotifier();
    ready = isReady;
    wake = notify;
    checkPriority = canRun;
    const auto = require('../models/store').getAutomation();
    const interval = normalizeRestaurantCheckMinutes(auto.restaurant_check_minutes) * 60000;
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
    logEvent('restaurant_auto', `餐厅自动化已接入统一调度，间隔 ${interval / 60000} 分钟`);
    wake();
}


const { normalizeRestaurantCheckMinutes } = require('../config/restaurant-automation');

const INITIAL_DELAY_MS = 30_000;
const CLAIM_PASS_MIN_INTERVAL_MS = 60_000;
const RESEARCH_PER_ROUND = 2;
const STUDY_ATTEMPT_COOLDOWN_MS = 30 * 60_000;
// 每位好友要进出一次餐厅场景，一轮最多试这么多位，避免长时间占住场景。
const STUDY_FRIEND_LIMIT = 6;
let lastStudyAttemptAt = 0;
// 放置互动道具回 1000020（请求参数错误）的日期：换好友或下一轮都不会好转，当天不再请求。
let placeItemBlockedDay = '';
let lastSkipDay = '';
let lastSkipReason = '';
let claimDebounceTimer: any = null;
let notifyHooksInstalled = false;
let lastClaimPassAt = 0;
// 当前挂载的周期；只有间隔真的变了才替换周期任务，普通配置同步不重置节奏。
let scheduledIntervalMs = 0;
const errorLogDays = new Map<string, string>();

interface StepOutcome { detail: string, changed: boolean }
const keep = (detail: string): StepOutcome => ({ detail, changed: true });
const quiet = (detail: string): StepOutcome => ({ detail, changed: false });

function isEnabled(automation: any): boolean {
    return automation?.restaurant_auto_enabled === true;
}

function todayKey(): string {
    const { getServerTimeSec } = require('../utils/utils');
    return new Date((getServerTimeSec() + 8 * 3600) * 1000).toISOString().slice(0, 10);
}

function logEvent(event: string, message: string, result: 'ok' | 'skip' | 'error' = 'ok', extra: Record<string, any> = {}): void {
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
    logEvent('restaurant_auto', message, 'skip', { reason });
}

/** 同一异常签名当天只记录一次，避免已知协议限制每 30 分钟重复报错。 */
function logErrorOnce(signature: string, event: string, message: string): void {
    const day = todayKey();
    if (errorLogDays.get(signature) === day) return;
    errorLogDays.set(signature, day);
    logEvent(event, message, 'error', { signature });
}

/** GatewayError 自带数字 code；其它来源（如测试或包装过的错误）退回解析消息里的 code=。 */
function errorCode(cause: any): number {
    const direct = Number(cause?.code);
    if (Number.isSafeInteger(direct) && direct > 0) return direct;
    const match = String(cause?.message || cause || '').match(/code=(\d+)/);
    return match ? Number(match[1]) : 0;
}

function errorSignature(cause: any): string {
    const code = errorCode(cause);
    return code ? `code=${code}` : String(cause?.message || cause || '执行失败').slice(0, 80);
}

// 好友餐厅进不去：未创建餐厅 / 非双方同玩好友。
const FRIEND_UNREACHABLE_CODES = new Set([1054003, 1005030]);
// 店主接待位已满 / 上次已在该好友处偷师：对方条件不满足，换下一位。
const STUDY_HOST_UNAVAILABLE_CODES = new Set([1054106, 1054108]);
const STUDY_ALREADY_DISPATCHED_CODE = 1054105;
const ITEM_USE_BAD_REQUEST_CODE = 1000020;

function isFriendUnreachable(cause: any): boolean {
    const msg = String(cause?.message || cause || '');
    return FRIEND_UNREACHABLE_CODES.has(errorCode(cause)) || msg.includes('餐厅未创建') || msg.includes('非双方同玩好友');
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
    const { getRestaurantState: getState, operateRestaurant } = require('./restaurant');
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
        } catch { /* 旧版可只尝试餐厅固定商城页签 */ }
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
                logErrorOnce(`mall-list:${slotType}:${errorSignature(cause)}`, 'restaurant_auto_mall_free',
                    `餐厅商城「${profile.name || slotType}」读取失败：${cause?.message || cause}`);
                continue;
            }
            const products = model.mapMallList(reply, slotType).products || [];
            for (const product of products) {
                if (!product.isFree) continue;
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
            const r = await operateRestaurant('buyMallGoods', { goodsId: product.productId, slotType, expected: expectedPrice(product) });
            if (Number(r?.completed || 0) > 0) {
                done += 1;
                names.push(product.name);
            }
        } catch (cause: any) {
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

/** 厨神券（点券）买小份外卖、钻石买中份/大份外卖；拆分独立开关与份数，默认关闭、每类 1 份。 */
function takeoutBuyOptions(auto: any): { voucher: boolean; diamond: boolean; voucherCount: number; diamondCount: number } {
    // 旧版合并开关不能代替单独的付费授权。
    const legacy = false;
    const fallbackCount = Math.max(1, Math.min(20, Math.floor(Number(auto.restaurant_auto_buy_takeout_count) || 1)));
    return {
        voucher: auto.restaurant_auto_buy_takeout_voucher !== undefined
            ? auto.restaurant_auto_buy_takeout_voucher === true : legacy,
        diamond: auto.restaurant_auto_buy_takeout_diamond !== undefined
            ? auto.restaurant_auto_buy_takeout_diamond === true : legacy,
        voucherCount: Math.max(1, Math.min(20, Math.floor(Number(auto.restaurant_auto_buy_takeout_voucher_count ?? fallbackCount) || 1))),
        diamondCount: Math.max(1, Math.min(20, Math.floor(Number(auto.restaurant_auto_buy_takeout_diamond_count ?? fallbackCount) || 1))),
    };
}

async function autoBuyTakeout(auto: any): Promise<StepOutcome> {
    const opts = takeoutBuyOptions(auto);
    if (!opts.voucher && !opts.diamond) return quiet('自动购买外卖未开启');
    const { rpc, inScene } = require('./restaurant/transport');
    const model = require('./restaurant/model');
    const { operateRestaurant } = require('./restaurant');
    const targets = await inScene(async () => {
        const reply = await rpc('mallList', { slot_type: 8, is_manual_open: true, global_scene_id: 3 });
        const products = model.mapMallList(reply, 8).products || [];
        const list: Array<{ product: any; count: number }> = [];
        if (opts.voucher) {
            const p = products.find((p: any) => Number(p.price?.itemId) === 1036 && /小份外卖/.test(p.name || ''));
            if (p) list.push({ product: p, count: opts.voucherCount });
        }
        if (opts.diamond) {
            for (const name of ['中份外卖', '大份外卖']) {
                const p = products.find((p: any) => Number(p.price?.itemId) === 1004 && new RegExp(name).test(p.name || ''));
                if (p) list.push({ product: p, count: opts.diamondCount });
            }
        }
        return list;
    });
    const bought: string[] = [];
    for (const { product, count } of targets) {
        for (let i = 0; i < count; i++) {
            try {
                const r = await operateRestaurant('buyMallGoods', { goodsId: product.productId, slotType: 8, count: 1, expected: expectedPrice(product) });
                if (Number(r?.completed || 0) <= 0) break;
                bought.push(`${product.name}×1`);
                logEvent('restaurant_auto_buy_takeout', `自动购买外卖：${product.name} ×1（消耗 ${product.price?.name || '货币'} ${product.price?.count || 0}）`, 'ok');
            } catch (cause: any) {
                const msg = String(cause?.message || cause || '');
                if (msg.includes('RESTAURANT_MALL_UNAVAILABLE') || msg.includes('RESTAURANT_MALL_LIMIT')) break;
                logErrorOnce(`buy-takeout:${product.productId}:${errorSignature(cause)}`, 'restaurant_auto_buy_takeout',
                    `自动购买外卖「${product.name}」失败：${msg}`);
                break;
            }
        }
    }
    return bought.length ? keep(`自动购买外卖 ${bought.length} 笔：${bought.join('、')}`) : quiet('外卖当前均不可购买或余额不足');
}

/** 仓库有外卖道具时自动使用（默认关闭，按大份→中份→小份）。 */
async function autoUseTakeoutItems(snapshot: any): Promise<StepOutcome> {
    const { operateRestaurant } = require('./restaurant');
    const items = (snapshot.bag?.allItems || [])
        .filter((it: any) => [80043, 80042, 80041].includes(it.itemId) && it.canUse && Number(it.realCount ?? it.count) > 0);
    if (!items.length) return quiet('仓库没有可使用外卖道具');
    const used: string[] = [];
    for (const item of items.slice(0, 3)) {
        try {
            const r = await operateRestaurant('useItem', { itemId: item.itemId, count: 1, uid: item.uid });
            if (Number(r?.completed || 0) > 0) used.push(item.name);
        } catch (cause: any) {
            logErrorOnce(`use-takeout:${item.itemId}:${errorSignature(cause)}`, 'restaurant_auto_use_items',
                `自动使用外卖道具「${item.name}」失败：${cause?.message || cause}`);
            break;
        }
    }
    return used.length ? keep(`自动使用外卖道具：${used.join('、')}`) : quiet('外卖道具暂未使用成功');
}

/** 仅领取当下可领奖励的轻量轮次：由餐厅场景任务/活动变更通知与策略保存触发，不必等 30 分钟定时。 */
async function runRestaurantClaimPass(auto: any): Promise<any> {
    if (auto.restaurant_auto_task !== true
        && auto.restaurant_auto_activity_claim !== true
        && !mallFreeSwitch(auto, 'restaurant_auto_mall_daily_welfare')
        && !mallFreeSwitch(auto, 'restaurant_auto_mall_opening_share')) {
        return { skipped: 'claim_disabled' };
    }
    lastClaimPassAt = Date.now();
    {
        const details: string[] = [];
        let claimed = 0;
        const execute = async (label: string, event: string, enabled: boolean, fn: () => Promise<{ detail: string, count: number }>) => {
            if (!enabled) return;
            try {
                const result = await fn();
                if (result.count > 0) {
                    claimed += result.count;
                    details.push(result.detail);
                }
            } catch (cause: any) {
                logErrorOnce(`claim:${errorSignature(cause)}`, event, `餐厅自动领取「${label}」失败：${cause?.message || cause}`);
            }
        };
        await execute('每日礼包与任务 / 成长任务', 'restaurant_auto_task', auto.restaurant_auto_task === true, claimTasksAndActives);
        await execute('餐厅活动已完成内容', 'restaurant_auto_activity', auto.restaurant_auto_activity_claim === true, claimActivityRewards);
        await execute('商城每日福利 / 开业分享', 'restaurant_auto_mall_free',
            mallFreeSwitch(auto, 'restaurant_auto_mall_daily_welfare') || mallFreeSwitch(auto, 'restaurant_auto_mall_opening_share'),
            () => claimMallFreeBenefits(auto));
        // 无可领奖励时完全不写日志，避免任务通知每几十秒刷屏。
        if (claimed > 0) {
            logEvent('restaurant_auto_task', `餐厅自动领取完成：${details.join('；')}`, 'ok', { claimed });
        }
        return { ok: true, claimed, fetchedAt: Date.now() };
    }
}

function scheduleRestaurantClaimPass(delayMs = 1200): void {
    if (!ready() || !scheduledIntervalMs || queued) return;
    const a = require('../models/store').getAutomation();
    if (!(a.restaurant_auto_task || a.restaurant_auto_activity_claim || a.restaurant_auto_mall_daily_welfare || a.restaurant_auto_mall_opening_share)) return;
    nextClaim = Math.min(nextClaim, Math.max(lastClaimPassAt + CLAIM_PASS_MIN_INTERVAL_MS, Date.now() + delayMs));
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

/** 自动试配 + 金币提示 + 研发：新菜优先、等级高优先、熟练度进度高优先。 */
async function autoResearchRecipes(snapshot: any): Promise<StepOutcome> {
    const { operateRestaurant } = require('./restaurant');
    // 优先级：① 能直接研发的新菜（status=1）② 等级高的新菜 ③ 熟练度进度高→低（unmastered 的 0~3/4）。
    const sorted = (snapshot.recipes || [])
        .filter((r: any) => !r.isSide && Number(r.status) !== 2 && Number(r.status) !== 4)
        .sort((a: any, b: any) => {
            const ra = a.canResearch ? 0 : 1;
            const rb = b.canResearch ? 0 : 1;
            if (ra !== rb) return ra - rb;
            const levelDiff = Number(b.level || 0) - Number(a.level || 0);
            if (levelDiff) return levelDiff;
            const profDiff = Number(b.proficiency || 0) - Number(a.proficiency || 0);
            if (profDiff) return profDiff;
            return Number(a.recipeId || 0) - Number(b.recipeId || 0);
        });
    const candidates = sorted.filter((r: any) => r.canResearch).slice(0, RESEARCH_PER_ROUND);
    if (!candidates.length) {
        const pending = sorted.filter((r: any) => Number(r.proficiency || 0) > 0).slice(0, 3);
        return quiet(pending.length
            ? `新菜待积累熟练度（按进度高→低）：${pending.map((r: any) => `${r.name}(Lv.${r.level} ${r.proficiency}/${r.proficiencyMax || 4})`).join('、')}`
            : '暂无可研发菜谱');
    }
    const researchBusy = (snapshot.recipes || []).some((r: any) =>
        Number(r.status) === 4 || Number(r.researchRemainingSec || 0) > 0);
    const doneNames: string[] = [];
    const trialReady: string[] = [];
    let hintsUsed = 0;
    for (const recipe of candidates) {
        try {
            let ingredientIds = (recipe.trialProgress?.ingredientIds || []).map(Number).filter((id: number) => id > 0);
            // 提示接口未提供事前报价，自动巡查仅处理已有食材组合。
            if (!ingredientIds.length) continue;
            const trial = await operateRestaurant('trial', { recipeId: recipe.recipeId, ingredientIds });
            if (!trial?.trialResult?.matched) continue;
            if (researchBusy) {
                trialReady.push(recipe.name);
                continue;
            }
            await operateRestaurant('research', { recipeId: recipe.recipeId });
            doneNames.push(`${recipe.name}(Lv.${recipe.level})`);
        } catch (cause: any) {
            logErrorOnce(`research:${recipe.recipeId}:${errorSignature(cause)}`, 'restaurant_auto_research',
                `菜谱「${recipe.name}」自动研发失败：${cause?.message || cause}`);
        }
    }
    if (doneNames.length) {
        return keep(`研发 ${doneNames.length} 道菜谱：${doneNames.join('、')}${hintsUsed ? `（金币提示 ${hintsUsed} 次）` : ''}`);
    }
    if (trialReady.length) return quiet(`已有菜品研发中，已完成试配准备：${trialReady.join('、')}`);
    return quiet('可研发菜谱暂未试配成功');
}

/** 自动更换主菜/配餐槽位为当前等级最高的已掌握菜品（幂等，同一菜品不重复上架）。 */
async function autoSelectBestDishes(snapshot: any): Promise<StepOutcome> {
    const { operateRestaurant } = require('./restaurant');
    const model = require('./restaurant/model');
    const restaurantLevel = Number(snapshot.info?.level || 0);
    const recipes = snapshot.recipes || [];
    const recipeById = new Map<number, any>(recipes.map((r: any) => [r.recipeId, r]));
    const mastered = recipes
        .filter((r: any) => r.mastered && Number(r.level || 0) > 0 && Number(r.level || 0) <= restaurantLevel)
        .sort((a: any, b: any) => Number(b.level || 0) - Number(a.level || 0));
    const activeSlots = (snapshot.slots || []).filter((s: any) => s.active);
    const changes: string[] = [];
    for (const kind of [1, 2]) {
        const slotsOfKind = activeSlots.filter((s: any) => s.kind === kind);
        const pool = mastered.filter((r: any) => (kind === 1 ? !r.isSide : !!r.isSide));
        // 官方 ReplaceDish 只允许替换同槽类型中售价最低（同价取经验最低）的菜，每类每轮最多换一处。
        const target = slotsOfKind.slice().sort((a: any, b: any) => {
            const da = model.dishInfo(a.dishId);
            const db = model.dishInfo(b.dishId);
            return (Number(da.price || 0) - Number(db.price || 0))
                || (Number(da.exp || 0) - Number(db.exp || 0))
                || (Number(a.slotId || 0) - Number(b.slotId || 0));
        })[0];
        if (!target || !pool.length) continue;
        const current = recipeById.get(target.dishId);
        const currentLevel = current ? Number(current.level || 0) : -1;
        const assigned = new Set<number>(slotsOfKind.map((s: any) => s.dishId).filter((id: number) => id > 0));
        const best = pool.find((r: any) => !assigned.has(r.recipeId));
        if (!best || (target.dishId > 0 && currentLevel >= Number(best.level || 0))) continue;
        await operateRestaurant('replaceDish', { slotId: target.slotId, dishId: best.recipeId });
        changes.push(`槽位${target.slotId}:${target.dishName || '空'}→${best.name}(Lv.${best.level})`);
    }
    return changes.length ? keep(`换上最高等级菜品 ${changes.length} 处：${changes.join('、')}`) : quiet('各槽位已是当前最高等级菜品');
}

/** 好友餐厅巡查与互动：清理垃圾、放置互动道具，均基于官方 EnterScene / CleanTrash / UseItem。 */
async function autoPatrolFriends(snapshot: any, auto: any): Promise<StepOutcome> {
    const { operateRestaurant } = require('./restaurant');
    const list = snapshot.friends || [];
    const friends = list.length ? [...list.slice(friendCursor), ...list.slice(0, friendCursor)].slice(0, 3) : [];
    if (list.length) friendCursor = (friendCursor + friends.length) % list.length;
    if (!friends.length) return quiet('暂无可巡查好友');
    const bagItems = snapshot.bag?.allItems || [];
    // 快照里的背包条目已带 uid，直接传给 useItem，免得每次放置前再读一遍背包。
    const trashItem = bagItems.find((it: any) => it.itemId === 390001 && Number(it.realCount ?? it.count) > 0);
    let canPlaceTrash = auto.restaurant_auto_place_items === true
        && placeItemBlockedDay !== todayKey()
        && !!trashItem;
    let visited = 0;
    let interactions = 0;
    let unreachable = 0;
    for (const friend of friends) {
        const gid = String(friend.gid || '');
        if (!/^\d{1,20}$/.test(gid)) continue;
        let canClean = false;
        try {
            const visitedShop = await operateRestaurant('visitFriend', { gid });
            canClean = !!visitedShop?.visit?.social?.canCleanTrash && !!visitedShop?.visit?.social?.trashes?.length;
        } catch (cause: any) {
            const msg = String(cause?.message || cause || '');
            if (isFriendUnreachable(cause)) {
                unreachable += 1;
                continue;
            }
            logErrorOnce(`visit:${errorSignature(cause)}`, 'restaurant_auto_patrol',
                `巡查好友 ${friend.name || gid} 失败：${msg}`);
            continue;
        }
        visited += 1;
        if (auto.restaurant_auto_friend_clean === true && canClean) {
            try {
                const r = await operateRestaurant('cleanTrash', { gid });
                if (r?.completed > 0) interactions += 1;
            } catch (cause: any) {
                logErrorOnce(`visit-clean:${errorSignature(cause)}`, 'restaurant_auto_patrol',
                    `好友 ${friend.name || gid} 餐厅清理失败：${cause?.message || cause}`);
            }
        }
        if (canPlaceTrash) {
            try {
                await operateRestaurant('useItem', { itemId: 390001, uid: trashItem?.uid, hostGid: gid, count: 1 });
                interactions += 1;
            } catch (cause: any) {
                if (errorCode(cause) === ITEM_USE_BAD_REQUEST_CODE) {
                    placeItemBlockedDay = todayKey();
                    canPlaceTrash = false;
                }
                logErrorOnce(`visit-place:${errorSignature(cause)}`, 'restaurant_auto_patrol',
                    `好友 ${friend.name || gid} 餐厅放置互动道具失败：${cause?.message || cause}`);
            }
        }
    }
    if (visited > 0) return keep(`巡查 ${visited} 位好友餐厅，完成 ${interactions} 次互动`);
    if (unreachable > 0) return quiet(`好友餐厅暂不可进入（${unreachable} 位）`);
    return quiet('巡查未成功访问任何好友');
}

async function executeSteps(auto: any, snapshot: any): Promise<any> {
        const { operateRestaurant } = require('./restaurant');
        const { rpc, inScene } = require('./restaurant/transport');
        const model = require('./restaurant/model');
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
            if (!enabled || currentRound()?.reason) {
                skippedSteps += 1;
                return;
            }
            try {
                const raw = await fn();
                const outcome: StepOutcome = typeof raw === 'string' ? keep(raw) : raw;
                if (!outcome || !outcome.detail) return;
                if (outcome.changed) {
                    changedSteps += 1;
                    logEvent(event, `餐厅自动化「${label}」完成：${outcome.detail}`, 'ok');
                } else {
                    quietSteps += 1;
                }
            } catch (cause: any) {
                failedSteps += 1;
                const detail = String(cause?.message || cause || '执行失败');
                logErrorOnce(`step:${event}:${errorSignature(cause)}`, event, `餐厅自动化「${label}」失败：${detail}`);
            }
        };

        await runStep('自动领取每日礼包与任务 / 成长任务', 'restaurant_auto_task', auto.restaurant_auto_task === true, async () => {
            const r = await claimTasksAndActives();
            return r.count > 0 ? keep(r.detail) : quiet(r.detail);
        });

        await runStep('自动领取餐厅活动已完成内容', 'restaurant_auto_activity', auto.restaurant_auto_activity_claim === true, async () => {
            const r = await claimActivityRewards();
            return r.count > 0 ? keep(r.detail) : quiet(r.detail);
        });

        await runStep('自动领取商城每日福利 / 开业分享', 'restaurant_auto_mall_free',
            mallFreeSwitch(auto, 'restaurant_auto_mall_daily_welfare') || mallFreeSwitch(auto, 'restaurant_auto_mall_opening_share'),
            async () => {
                const r = await claimMallFreeBenefits(auto);
                return r.count > 0 ? keep(r.detail) : quiet(r.detail);
            });

        const buyOpts = takeoutBuyOptions(auto);
        await runStep('自动购买厨神券 / 钻石外卖', 'restaurant_auto_buy_takeout', buyOpts.voucher || buyOpts.diamond,
            () => autoBuyTakeout(auto));

        await runStep('低库存自动补货', 'restaurant_auto_restock', auto.restaurant_auto_restock === true, async () => {
            const threshold = auto.restaurant_restock_threshold;
            const target = auto.restaurant_restock_target;
            if (target <= threshold) return quiet('补货目标不能低于或等于触发值');
            const low = (snapshot.slots || []).filter((s: any) => s.active && s.dishId > 0 && s.maxStock > 0
                && s.stock >= 0 && s.stock * 100 <= s.maxStock * threshold);
            if (!low.length) return quiet('所有菜品库存充足');
            let done = 0;
            let lastError;
            for (const slot of low) {
                checkpoint();
                const count = Math.ceil(slot.maxStock * target / 100) - slot.stock;
                try {
                    await operateRestaurant('restock', { slotId: slot.slotId, dishId: slot.dishId, count });
                    done++;
                } catch (err: any) {
                    lastError = err;
                    logErrorOnce('stock:' + slot.dishId + ':' + err.message, 'restaurant_auto_restock', err.message);
                }
            }
            if (!done && lastError) throw lastError;
            return keep(`逐槽位补货 ${done} 个槽位`);
        });

        await runStep('自动打扫餐厅垃圾', 'restaurant_auto_clean_trash', auto.restaurant_auto_clean_trash === true, async () => {
            const trashes = snapshot.social?.trashes || [];
            if (!trashes.length) return quiet('自家没有待清理垃圾');
            // 有垃圾但服务端不允许清理（can_clean_trash=false）时请求必然失败，不必每轮去撞。
            if (snapshot.social?.canCleanTrash !== true) return quiet('服务端暂不允许清理自家垃圾');
            const r = await operateRestaurant('cleanTrash', { gid: '' });
            return r?.completed > 0 ? keep(`清理 ${r.completed} 处垃圾`) : quiet('没有清理到垃圾');
        });

        await runStep('自动清理好友社交物品', 'restaurant_auto_clean_social', auto.restaurant_auto_clean_social_items === true, async () => {
            const items = snapshot.social?.socialItems || [];
            if (!items.length) return quiet('没有待清理的社交物品');
            const r = await operateRestaurant('cleanSocialItems', {});
            return r?.completed > 0 ? keep(`清理 ${r.completed} 件社交物品`) : quiet('没有清理到社交物品');
        });

        await runStep('仓库有外卖道具时自动使用', 'restaurant_auto_use_items', auto.restaurant_auto_use_items === true,
            () => autoUseTakeoutItems(snapshot));

        await runStep('菜谱自动试配与研发（金币提示）', 'restaurant_auto_research', auto.restaurant_auto_research_recipe === true,
            () => autoResearchRecipes(snapshot));

        await runStep('自动更换最高等级可上菜菜品', 'restaurant_auto_select_dish', auto.restaurant_auto_select_dish === true,
            () => autoSelectBestDishes(snapshot));

        await runStep('偷师学完自动召回', 'restaurant_auto_recall_study', auto.restaurant_auto_recall_study === true, async () => {
            // 只召回「已完成(2)」且尚未结算的派驻；status=3 已结算不能再召回，避免每轮重复空转。
            const finished = (snapshot.studyDispatches || []).filter((d: any) => Number(d.status) === 2);
            if (!finished.length) return quiet('暂无已完成待召回偷师');
            let done = 0;
            for (const d of finished.slice(0, 3)) {
                await operateRestaurant('recallStudy', { dispatchId: d.dispatchId });
                done += 1;
            }
            return keep(`召回 ${done} 个偷师任务`);
        });

        // 只按进行中/已完成的派驻数判断是否还有偷师空位，历史已结算记录不占位。
        // 服务端同一时间只允许在一家偷师（否则回 1054105），有派驻未结算就不再派。
        const activeStudy = (snapshot.studyDispatches || []).filter((d: any) => [1, 2].includes(Number(d.status)));
        await runStep('偷师等级最高的菜品', 'restaurant_auto_study',
            auto.restaurant_auto_study === true && activeStudy.length === 0 && Date.now() - lastStudyAttemptAt >= STUDY_ATTEMPT_COOLDOWN_MS,
            async () => {
                lastStudyAttemptAt = Date.now();
                // 服务端不允许连续两次在同一位好友处偷师（1054108），按最近一次派驻的店主提前跳过。
                const lastHost = (snapshot.studyDispatches || []).slice()
                    .sort((a: any, b: any) => Number(b.startMs || 0) - Number(a.startMs || 0))[0]?.hostGid;
                const friends = (snapshot.friends || [])
                    .filter((f: any) => !lastHost || String(f.gid) !== String(lastHost)).slice(0, STUDY_FRIEND_LIMIT);
                let unreachable = 0;
                let unavailable = 0;
                for (const friend of friends) {
                    const gid = String(friend.gid || '');
                    if (!/^\d{1,20}$/.test(gid)) continue;
                    try {
                        const best = await inScene(async () => {
                            await rpc('enterFriend', { host_gid: gid, global_scene_id: 3, reason: 2 }, true);
                            try {
                                const candidates = model.mapStudyCandidates(await rpc('studyCandidates', { host_gid: gid }));
                                const sorted = (candidates || []).slice().sort((a: any, b: any) =>
                                    Number(b.level || 0) - Number(a.level || 0) || Number(b.totalProficiency || 0) - Number(a.totalProficiency || 0));
                                const chosen = sorted[0];
                                if (!chosen) return null;
                                // 派驻偷师需在对方餐厅场景内完成。
                                if (chosen.cost?.itemId === 1034)
                                    currentRound()?.prices.set('study:' + gid + ':' + chosen.recipeId, chosen.cost.amount);
                                await operateRestaurant('dispatchStudy', { gid, recipeId: chosen.recipeId });
                                return chosen;
                            } finally {
                                try { await rpc('leaveFriend', { host_gid: gid, global_scene_id: 3 }, true); } catch { /* 忽略离开失败 */ }
                            }
                        });
                        if (best) return keep(`已在 ${friend.name || gid} 餐厅偷师「${best.dish?.name || model.dishName(best.recipeId)}」(Lv.${best.level || 0})`);
                    } catch (cause: any) {
                        const msg = String(cause?.message || cause || '');
                        // 快照可能滞后于刚发生的派驻；占位是账号级的，换好友也一样，直接收手。
                        if (errorCode(cause) === STUDY_ALREADY_DISPATCHED_CODE)
                            return quiet('已在其他好友餐厅偷师，等本次结束后再派');
                        if (STUDY_HOST_UNAVAILABLE_CODES.has(errorCode(cause))) {
                            unavailable += 1;
                            continue;
                        }
                        if (isFriendUnreachable(cause)) {
                            unreachable += 1;
                            continue;
                        }
                        logErrorOnce(`study:${errorSignature(cause)}`, 'restaurant_auto_study',
                            `在 ${friend.name || gid} 餐厅偷师失败：${msg}`);
                    }
                }
                if (unavailable) return quiet(`好友餐厅接待位已满或刚偷过（${unavailable} 位），稍后再试`);
                return quiet(unreachable ? `好友餐厅暂不可进入（${unreachable} 位）` : '没有可偷师的候选菜品');
            });

        await runStep('自动领取工资', 'restaurant_auto_wage', auto.restaurant_auto_claim_reward === true, async () => {
            const employmentIds = wageIds(snapshot.employ?.records || []);
            if (!employmentIds.length) return quiet('暂无可结算工资');
            const result = await operateRestaurant('claimWage', { employmentIds });
            return keep(result.notice);
        });
        await runStep('自动雇佣员工', 'restaurant_auto_hire', auto.restaurant_auto_hire === true, async () => {
            if (snapshot.candidateError) throw new Error(snapshot.candidateError);
            const plan = hirePlan(snapshot);
            if (!plan) return quiet('没有空岗或合适的雇佣档位');
            const r = await operateRestaurant('hire', plan);
            return keep(r.notice);
        });

        await runStep('好友餐厅巡查 / 互动 / 放置互动道具', 'restaurant_auto_patrol',
            auto.restaurant_auto_patrol === true || auto.restaurant_auto_friend_clean === true || auto.restaurant_auto_place_items === true,
            () => autoPatrolFriends(snapshot, auto));

        const summary = `餐厅自动化本轮结束：执行 ${changedSteps} 项，无变化 ${quietSteps} 项，失败 ${failedSteps} 项，跳过 ${skippedSteps} 项`;
        logEvent('restaurant_auto', summary, failedSteps ? 'error' : 'ok',
            { completed: changedSteps, quiet: quietSteps, failed: failedSteps, skipped: skippedSteps });
        return { ok: failedSteps === 0, completed: changedSteps, quiet: quietSteps, failed: failedSteps, skipped: skippedSteps, fetchedAt: Date.now() };
}

module.exports = {
    nextRunAt, getStatus, resetSchedule,
    isEnabled,
    runRestaurantAutomation,
    scheduleRestaurantClaimPass,
    runRestaurantTick,
    startRestaurantTimer,
};
