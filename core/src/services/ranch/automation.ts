import type { RanchAutomationConfig, RanchFeedStage } from '../../config/ranch-automation';
import type { RanchFriend } from './friend-roster';
import type { FriendPatrolProgress } from './friends';
import { getRanchFriendList, refreshRanchFriendStatus } from './friend-roster';
import { postToMaster } from '../friend/gid-manager';
export {};

const { RANCH_SWITCH_KEYS, RANCH_OWN_ACTION_KEYS, RANCH_MARKET_SWITCH_KEYS, RANCH_MARKET_SWITCH_BY_CURRENCY, RANCH_MARKET_DISCOUNT_PINECONE_KEY, RANCH_MARKET_ALL_KEYS, RANCH_NEAR_HARVEST_MS, RANCH_UPGRADE_SWITCH_BY_MODULE_TYPE, isRanchMarketEnabled, isRanchUpgradeEnabled, isRanchUpgradeFacilityEnabled, isRanchActionActive } = require('../../config/ranch-automation');
// 牧场黑名单的落盘改由主进程负责（子进程通过 postToMaster 请求），这里不再直接写库。
const { getAutomation, getRanchFriendBlacklist } = require('../../models/store');
const { inScene, isUnlocked } = require('./transport');
const { loadRaw, loadBag, isPendingShed, shedAwaitingActivation, snapshot, inventory, catalog, market, readMarketRotation, balance } = require('./state');
const { cubMap, canMap, itemMap, quantity } = require('./model');
const { prepareAction, operate } = require('./actions');
const { getGiantBookEntries } = require('./book');
const { selectGiantBookTarget, resolveRanchAnimalStrategy } = require('./giant-book-target');
const { getServerTimeSec, log, randomDelay, formatSystemDateTime24 } = require('../../utils/utils');
const { getShopGoodsById } = require('../../config/gameConfig');
const reservations = require('./operation-state');
const { getAmbientSendContext, runWithSendContext } = require('./context');
const daily = require('./daily');
const interactions = require('./friends');
const labAutoState = require('./lab-auto-state');

let nextCheckAt = 0;
// 上一轮巡查结束时间，用于 SCENE_REENTRY_MS 之外再给图鉴/一级棚留出快速复查窗口。
let lastCycleEndAt = 0;
// 失败后到 retryAt 之前不再被通知唤醒，避免服务端报错时被反复拉起。
let retryAt = 0;
let nextFriendIndex = 0;
let friendVisits = 0;
let pendingFriend: { gid: string; progress: FriendPatrolProgress } | null = null;
// 本次巡查用的牧场场景名单。首次同步可能跨多批，让路后复用它继续巡查。
let patrolFriends: RanchFriend[] | null = null;
// 好友状态批量刷新：attempted 记录本轮已核对的 GID，rejected 表示服务端拒绝后本轮不再尝试。
let patrolStatusRefresh = { attempted: new Set<number>(), lastAt: 0, rejected: false };
// 好友拜访顺序所属的游戏日（北京时间）。每日抚摸次数有限，新一天必须重新从牧场等级最高的好友摸起，
// 不能沿用昨天的轮询下标，否则当天第一批次数会落在低等级好友身上。
const DAY_SECONDS = 86_400;
const SHANGHAI_OFFSET_SECONDS = 8 * 3600;
let friendOrderDay = 0;

/** 换日时重置好友拜访顺序与昨日断点；同一游戏日内保留当天的轮询进度。 */
function syncFriendOrderDay(): void {
    const day = Math.floor((getServerTimeSec() + SHANGHAI_OFFSET_SECONDS) / DAY_SECONDS);
    if (day === friendOrderDay) return;
    friendOrderDay = day;
    nextFriendIndex = 0;
    friendVisits = 0;
    pendingFriend = null;
    patrolFriends = null;
    patrolStatusRefresh = { attempted: new Set<number>(), lastAt: 0, rejected: false };
}
// 进不去的好友按下一次可重试时间退避，避免每轮都为同一个 GID 白跑一次进场景。
const friendRetryAt = new Map<number, number>();
let cycleStartedAt = 0;
let cycleChanged = false;
// 本轮是否已经为「收获/产出」重新打开过一次阶段标记，避免无限复查。
let ownRecheckUsed = false;
const completedPhases = new Set<string>();
const completedSteps = new Set<string>();
// 本轮收获过成熟动物后待补领的图鉴种类；让路时保留，下个切片继续。
const pendingBookKinds = new Set<'normal' | 'giant' | 'shiny'>();
// 巨大图鉴没有可靠的奖励通知，按五分钟重新报价，兼顾登录前就可领的档位。
const BOOK_CHECK_INTERVAL_MS = 5 * 60_000;
let nextBookCheckAt = 0;
// 自动放养闪耀幼崽的「栏舍已满」提示去重，避免每次巡查重复刷同一条日志。
let lastShineStockNoRoomLogged = false;
// 一级棚待激活标记：服务端下发 state=3 后置真，激活成功才清掉。
let shedCheckPending = true;
// 设施通知版本号：用来区分「本轮收到了新通知」和「过期标记」。
let shedNotifyRevision = 0;
const PATROL_SLICE_MS = 5000;
const SCENE_REENTRY_MS = 20_000;
/** 闪耀礼包（牧场背包道具，开箱得闪耀幼崽/动物）。 */
const SHINY_GIFT_PACK_ID = 300001;
// 好友状态数据超过这个时间就认为需要重新核对，避免用陈旧状态决定要不要进门。
const FRIEND_STATUS_FRESH_MS = 10_000;
// 进不去的好友半小时后才重试。
const FRIEND_ENTRY_RETRY_MS = 30 * 60_000;
// 仓鼠集市的两种货币各由独立开关控制：
// - 7002 便便（ranch_market_organic_poop）：兑 4 小时(80012) 优先，其次 1 小时(80011)，余额 3 起；
// - 1008 松果（ranch_market_organic_pinecone）：兑 8 小时(80013) 优先，其次 80012、80011，余额 1 起。
const MARKET_EXCHANGES = [
    { currencyId: 7002, rewardPriority: [80012, 80011], minBalance: 3n },
    { currencyId: 1008, rewardPriority: [80013, 80012, 80011], minBalance: 1n },
].map(exchange => ({ ...exchange, key: RANCH_MARKET_SWITCH_BY_CURRENCY[exchange.currencyId], discountedOnly: false }));
/**
 * 松果换化肥里「只买折扣」的有奖目标：农场精选货架的 1 / 4 / 8 小时有机化肥（80011 / 80012 / 80013）。
 * 只兑松果（1008）计价、且后端 market() 判定折扣生效（折后价严格低于原价、在有效期内）的商品。
 * 便便特惠、金券好物不在目标里；没有折扣的商品在这条开关下永远不买。
 */
const DISCOUNT_PINECONE_EXCHANGE = { key: RANCH_MARKET_DISCOUNT_PINECONE_KEY, currencyId: 1008, rewardPriority: [80013, 80012, 80011], minBalance: 1n, discountedOnly: true as const };
type MarketRotation = { periodDay: string; roundIndex: number; startsAt: number; endsAt: number; present: boolean };
// 有事可查而非仅定时轮询：到访通知/货币到账都会把它置 true。
let marketCheckPending = true;
let marketRunId = 0;
let lastMarketRotation: MarketRotation | null = null;
const lastMarketBalances = new Map<number, bigint>();
/** 最近一次确认过集市（含折扣）状态的时间戳（毫秒）。仅折扣松果开关开启时用于安排下一次重查。 */
let marketDiscountCheckedAt = 0;
// 罐头容器已满冷却（按账号 + 容器类型 7003 普通 / 7004 有机 独立隔离）：
// 容器满时暂停自动补充 45 分钟，期间不重复发 RPC；若喂养消耗导致桶内时长下降或冷却到期，立即解除。
const CAN_BUCKET_FULL_COOLDOWN_MS = 45 * 60_000;
type CanBucketCooldown = { untilMs: number; bucketSecondsAtFull: bigint };
const canBucketCooldowns = new Map<string, CanBucketCooldown>();
const canBucketKey = (bucketId: number) => `${process.env.FARM_ACCOUNT_ID || 'default'}:${bucketId}`;
const canBucketName = (bucketId: number) => (bucketId === 7004 ? '有机罐头桶' : '普通罐头桶');

function formatBucketHours(seconds: bigint): string {
    const hours = Number(seconds) / 3600;
    return Number.isFinite(hours) ? `${Math.floor(hours)} 小时` : `${seconds} 秒`;
}

function isCanBucketCoolingDown(bucketId: number, currentBucketSecs: bigint, now = Date.now()): boolean {
    const key = canBucketKey(bucketId);
    const entry = canBucketCooldowns.get(key);
    if (!entry) return false;
    if (currentBucketSecs < entry.bucketSecondsAtFull || now >= entry.untilMs) {
        canBucketCooldowns.delete(key);
        return false;
    }
    return true;
}

function markCanBucketFull(bucketId: number, currentBucketSecs: bigint, now = Date.now()): void {
    const key = canBucketKey(bucketId);
    const existing = canBucketCooldowns.get(key);
    const alreadyCooling = !!existing && now < existing.untilMs && currentBucketSecs >= existing.bucketSecondsAtFull;
    canBucketCooldowns.set(key, {
        untilMs: now + CAN_BUCKET_FULL_COOLDOWN_MS,
        bucketSecondsAtFull: currentBucketSecs,
    });
    if (!alreadyCooling) {
        const minutes = Math.round(CAN_BUCKET_FULL_COOLDOWN_MS / 60_000);
        log('牧场', `${canBucketName(bucketId)}已达上限（当前约 ${formatBucketHours(currentBucketSecs)}），暂停自动补充 ${minutes} 分钟，待喂养消耗后再试`, {
            module: 'ranch', event: 'ranch_useCan', result: 'skipped', bucketId,
        });
    }
}

function resetCycle(keepFriendProgress = false): void {
    completedPhases.clear();
    completedSteps.clear();
    // 图鉴待补领状态跨轮次保留：让路时清掉会让已经探到的奖励永远等不到下一次。
    if (!keepFriendProgress) {
        friendVisits = 0;
        pendingFriend = null;
        patrolFriends = null;
        patrolStatusRefresh = { attempted: new Set<number>(), lastAt: 0, rejected: false };
    }
    cycleStartedAt = 0;
    cycleChanged = false;
    ownRecheckUsed = false;
}
const FRIEND_CONTROLS: Record<string, string> = {
    stroke: 'ranch_stroke', steal: 'ranch_friend_steal', produceFriend: 'ranch_friend_produce',
    cleanFriend: 'ranch_friend_clean', putMosquito: 'ranch_friend_mosquito',
};
const FRIEND_ACTION_KEYS = Object.values(FRIEND_CONTROLS);
/** 牧场总开关与三组分组总开关都只门控动作；关闭后保留子动作配置，重新打开即可恢复。 */
const friendMasterOn = (auto = getAutomation()) => auto.ranch_enabled === true && auto.ranch_friend_enabled === true;
const ownMasterOn = (auto = getAutomation()) => auto.ranch_enabled === true && auto.ranch_own_enabled === true;
const rewardMasterOn = (auto = getAutomation()) => auto.ranch_enabled === true && auto.ranch_reward_enabled === true;
const enabled = (key: string, auto = getAutomation()) => isRanchActionActive(auto, key);
/** 罐头相关日志统一带事件名，方便在运行日志里区分普通罐头与有机罐头。 */
function logCanFeed(canLabel: string, message: string, result: 'skipped' | 'ok'): void {
    log('牧场', `${canLabel}：${message}`, {
        module: 'ranch', event: 'ranch_feed', result, accountId: process.env.FARM_ACCOUNT_ID,
    });
}
// 次数已用完的动作当天不再排队，等次日重置时间。
const canInteract = (action: string) => friendMasterOn() && enabled(FRIEND_CONTROLS[action]) && !interactions.getInteractionQuotaResetAt(action);

/** 通知类唤醒：只在对应开关打开、当前没有正在跑的轮次、且不在退避期时才提前排期。 */
function wakeRanchCheck(key: string): void {
    if (enabled(key) && !cycleStartedAt && Date.now() >= retryAt) {
        nextCheckAt = Math.min(nextCheckAt, lastCycleEndAt + SCENE_REENTRY_MS);
    }
}

/** 设施变更通知：关心「待激活的一级棚」与「动物培育所变为已激活」，重复通知不重复排队。 */
function noteRanchFacilities(facilities: any[]): boolean {
    let woke = false;
    if (facilities.some(isPendingShed)) {
        shedNotifyRevision++;
        if (!shedCheckPending) {
            shedCheckPending = true;
            wakeRanchCheck('ranch_activate_shed');
            woke = true;
        }
    }
    const labActive = facilities.some((f: any) => Number(f?.module_type) === 10 && Number(f?.facility_id) === 8001001 && Number(f?.state) === 1);
    if (labActive && labAutoState.readLabAutoState()?.status === 'inactive') {
        labAutoState.clearLabAutoState();
        wakeRanchCheck('ranch_lab_auto');
        woke = true;
    }
    return woke;
}

/** 图鉴红点通知：记录待补领种类，返回是否真的改变了状态。 */
function noteBookReward(kind: 'normal' | 'giant' | 'shiny', available: boolean): boolean {
    if (pendingBookKinds.has(kind) === available) return false;
    if (available) {
        pendingBookKinds.add(kind);
        wakeRanchCheck('ranch_illustrated');
    } else pendingBookKinds.delete(kind);
    return true;
}

function marketRotation(raw: any): MarketRotation {
    return { periodDay: quantity(raw.period_day), roundIndex: raw.round_index, startsAt: Number(raw.shop_start_time),
        endsAt: Number(raw.shop_end_time), present: raw.present };
}

function sameMarketRound(a: Pick<MarketRotation, 'periodDay' | 'roundIndex'>, b: MarketRotation): boolean {
    return a.periodDay === b.periodDay && a.roundIndex === b.roundIndex;
}

function marketIsOpen(rotation: MarketRotation | null): rotation is MarketRotation {
    const now = getServerTimeSec();
    return !!rotation?.present && rotation.startsAt <= now && now < rotation.endsAt;
}

function requestMarketCheck(): void {
    marketCheckPending = true;
    marketRunId++;
    completedPhases.delete('market-organic');
}

/** 收到集市到访通知：同一轮次重复推送不重复排队，返回是否真正唤醒了例程。 */
function noteMarketVisit(raw: any): boolean {
    const rotation = marketRotation(raw);
    const previous = lastMarketRotation;
    if (previous && sameMarketRound(previous, rotation) && previous.present === rotation.present
        && previous.startsAt === rotation.startsAt && previous.endsAt === rotation.endsAt) return false;
    lastMarketRotation = rotation;
    if (!marketIsOpen(rotation)) {
        marketRunId++;
        return false;
    }
    requestMarketCheck();
    return true;
}
const due = (state: any) => !state.doneToday && Date.now() >= (state.nextCheckAt || 0);

function getRoutineState(): any {
    // 未解锁时不再返回 nextCheckAt=0，避免外层每一轮都尝试切场景。
    if (!isUnlocked()) return { doneToday: true, nextCheckAt: Infinity };
    const auto = getAutomation();
    const friendOn = friendMasterOn(auto);
    const strokeReset = friendOn && auto.ranch_stroke ? interactions.getInteractionQuotaResetAt('stroke') : 0;
    const mosquitoReset = friendOn && auto.ranch_friend_mosquito ? interactions.getInteractionQuotaResetAt('putMosquito') : 0;
    // 总开关关闭时，子动作即使仍为 true 也不能被当作「有活要干」排入巡查。
    const friendWork = friendOn && (
        auto.ranch_stroke && !strokeReset
        || auto.ranch_friend_mosquito && !mosquitoReset
        || auto.ranch_friend_steal || auto.ranch_friend_produce || auto.ranch_friend_clean
    );
    const ownOn = ownMasterOn(auto);
    const rewardOn = rewardMasterOn(auto);
    const labAutoConfigured = ownOn && auto.ranch_lab_auto === true;
    const labPause = labAutoConfigured
        ? labAutoState.getLabAutoPauseInfo(auto, { nowMs: Date.now(), catalogIds: require('./lab').labCatalogIds() })
        : { paused: false, pausedUntilMs: null };
    const labWork = labAutoConfigured && !labPause.paused;
    // 互动次数用完后仍要保留一个未来的唤醒时间（次日重置），否则当天再也不巡查。
    const ownWork = ownOn && (RANCH_OWN_ACTION_KEYS.some((key: string) => ![
        'ranch_grass_buy', 'ranch_activate_shed', 'ranch_lab_auto', ...RANCH_MARKET_ALL_KEYS,
    ].includes(key) && auto[key]) || isRanchUpgradeEnabled(auto) || labWork);
    const work = friendWork || ownWork;
    // 图鉴待补领与一级棚待激活都是「有事要办」的信号，不能因为其余开关都关着就判定无事可做。
    const routineDue = work || ownOn && auto.ranch_activate_shed && shedCheckPending
        || rewardOn && (
            auto.ranch_illustrated && (pendingBookKinds.size > 0 || Date.now() >= nextBookCheckAt)
            || auto.ranch_task && due(daily.getTaskRoutineState())
            || auto.ranch_share && due(daily.getShareRoutineState())
            || auto.ranch_daily_benefit && due(daily.getBenefitRoutineState())
        );
    // 折扣松果开关：普通 ownWork 不含它，所以单独给出「到期重查」的排期。
    // 只在它开着、而且门控（牧场总开关 + 自家总开关）都开着时才算待办。
    const discountMarketDue = isRanchMarketEnabled(auto) && auto[RANCH_MARKET_DISCOUNT_PINECONE_KEY] === true
        && Date.now() - marketDiscountCheckedAt >= Math.max(1, Number(auto.ranch_check_minutes) || 5) * 60_000;
    const pending = routineDue || isRanchMarketEnabled(auto) && (marketCheckPending || discountMarketDue);
    // 培育次数/目标暂停后仍给调度器一个未来的唤醒点（目标已完成/休眠时为 Infinity），
    // 暂停期间不算自家牧场待办；只有其它牧场任务开启时才进入牧场。
    const labWakeAt = labPause.paused && labPause.pausedUntilMs ? Number(labPause.pausedUntilMs) : Infinity;
    return {
        doneToday: !pending,
        nextCheckAt: pending ? nextCheckAt : Math.min(strokeReset || Infinity, mosquitoReset || Infinity, rewardOn && auto.ranch_illustrated ? nextBookCheckAt : Infinity,
            isRanchMarketEnabled(auto) && auto[RANCH_MARKET_DISCOUNT_PINECONE_KEY] === true ? marketDiscountCheckedAt + Math.max(1, Number(auto.ranch_check_minutes) || 5) * 60_000 : Infinity,
            labWakeAt),
    };
}

function selectAnimal(goods: any[], settings: RanchAutomationConfig, kind: number): any {
    const strategy = resolveRanchAnimalStrategy(settings);
    const preferred = kind === 1 ? settings.ranch_coop_animal : settings.ranch_shed_animal;
    const candidates = goods.filter(good => good.available && good.animal?.enable_flag
        && good.animal.husbandry_type === (kind === 1 ? '窝' : '棚') && good.price.id === 1007 && BigInt(good.price.count) > 0n);
    if (strategy === 'preferred') return candidates.find(good => good.animal.id === preferred);
    const level = (good: any) => Number(getShopGoodsById(Number(good.id))?.conds?.match(/:(\d+)$/)?.[1] || good.requiredLevel || 0);
    return candidates.sort((a, b) => level(b) - level(a) || b.animal.id - a.animal.id)[0];
}

async function run(options: { farmDeadline?: () => number; canContinue?: () => boolean } = {}): Promise<void> {
    if (getRoutineState().doneToday) return;
    const auto: RanchAutomationConfig = getAutomation();
    if (!cycleStartedAt) cycleStartedAt = Date.now();
    nextCheckAt = cycleStartedAt + auto.ranch_check_minutes * 60_000;
    // 记下进门时的通知版本，用来区分「本轮中途收到新通知」与「上一轮留下的旧标记」。
    const shedNotifyAtStart = shedNotifyRevision;
    try {
        // 名单改为进牧场场景后按 global_scene_id=2 单独同步：牧场好友资格以牧场回包为准，
        // 农场名单里的好友不一定开了牧场。名单同步在 friends 阶段内做，避免带着农场名单切场景。
        if (options.canContinue?.() === false || Date.now() >= (options.farmDeadline?.() ?? Infinity)) {
            nextCheckAt = Date.now() + SCENE_REENTRY_MS;
            return;
        }
        await inScene(async (cells: any) => {
            const startedAt = Date.now();
            let steps = 0;
            const markStep = (action?: string) => {
                steps++;
                // 收获/产出之外的写操作都可能让自家地块又有新产出，放开复查额度。
                if (action !== 'harvest' && action !== 'produce') ownRecheckUsed = false;
            };
            const shouldYield = (friendActed = false) => options.canContinue?.() === false
                || Date.now() >= (options.farmDeadline?.() ?? Infinity)
                || (steps > 0 || friendActed) && Date.now() >= startedAt + PATROL_SLICE_MS;
            const checkpoint = (checkDeadline = false) => {
                if (shouldYield(checkDeadline)) {
                    throw Object.assign(new Error('牧场巡查让路'), { code: 'RANCH_PATROL_YIELD' });
                }
            };
            async function phase(name: string, work: () => Promise<any>): Promise<void> {
                if (completedPhases.has(name)) return;
                await work();
                completedPhases.add(name);
            }
            checkpoint();
            let raw = await loadRaw(cells);
            let nextActionAt = Infinity;
            const available = (id: number) => {
                const funds = balance(raw.bag, id);
                return BigInt(funds.total) - BigInt(funds.locked) - BigInt(reservations.forCurrentAccount().reserved(`item:${id}`));
            };
            const bucketSeconds = (bucketId: number) => BigInt(balance(raw.bag, bucketId).total);
            const fullCanBuckets = new Set<number>();
            const updateDeadline = (reopenOwn = false) => {
                const state = snapshot(raw);
                const ownOn = auto.ranch_enabled === true && auto.ranch_own_enabled === true;
                const harvestOn = ownOn && auto.ranch_harvest;
                const produceOn = ownOn && auto.ranch_produce;
                // 罐头有量、开关开着、时机不是「随时」，就说明喂养本身需要等到点，要参与唤醒计算。
                const normalStage = ownOn && auto.ranch_feed_normal && available(7003) > 0n && auto.ranch_feed_normal_stage;
                const organicStage = ownOn && auto.ranch_feed_organic && available(7004) > 0n && auto.ranch_feed_organic_stage;
                const timedFeed = normalStage && normalStage !== 'any' || organicStage && organicStage !== 'any';
                const upcoming = state.facilities.flatMap((f: any) => [
                    // 收获还要盯产物真正上架的时点：deliveringUntilMs 晚于 nextAtMs。
                    ...(harvestOn || produceOn || timedFeed ? (f.ranch?.animals || []).flatMap((a: any) =>
                        [a.nextAtMs, harvestOn ? a.deliveringUntilMs : 0]) : []),
                    // 升级结束唤醒只认对应设施类型已开启的升级开关，关掉一类开关后不能被它提前叫醒。
                    isRanchUpgradeFacilityEnabled(auto, f.moduleType) && f.upgradeState
                        ? (f.upgradeEndTime < 100_000_000_000 ? f.upgradeEndTime * 1000 : f.upgradeEndTime) : 0,
                ]);
                // 「快收获时再喂」只在收获窗口内才有意义，所以单独把窗口起点排进唤醒时间，
                // 否则巡查会按动物原定收获时间跑，等到点已经来不及喂了。
                if (normalStage === 'near_harvest' || organicStage === 'near_harvest') {
                    for (const facility of raw.cells.facilities) {
                        for (const animal of facility.ranch?.animals || []) {
                            if (animal.stage !== 4 || !animal.can_feed || (organicStage !== 'near_harvest' && animal.limited_can_used)) continue;
                            const harvestAt = Number(animal.mature_ready_at_ms);
                            if (harvestAt > state.serverTime) upcoming.push(Math.max(state.serverTime + 1000, harvestAt - RANCH_NEAR_HARVEST_MS));
                        }
                    }
                }
                const future = upcoming.filter((at: any) => at > state.serverTime);
                nextActionAt = future.length ? Date.now() + Math.min(...future) - state.serverTime : Infinity;
                // 续跑期间出现新成熟动物时，先处理自家产出，再接着原来的进度。
                // reopenOwn 只允许用一次，否则每轮都重开会把长巡查拖住。
                for (const [action, flag] of [['harvest', 'can_harvest'], ['produce', 'can_deliver']]) {
                    const ready = raw.cells.facilities.some((f: any) => f.ranch?.animals.some((a: any) => a[flag])
                        || action === 'harvest' && f.ranch?.shelves.some((s: any) => s.can_collect));
                    if (ready && enabled(action === 'harvest' ? 'ranch_harvest' : 'ranch_produce')) {
                        if (reopenOwn && completedPhases.delete(action)) {
                            completedSteps.delete(`${action}:{"all":true}`);
                            ownRecheckUsed = true;
                        }
                        nextActionAt = Math.min(nextActionAt, Date.now());
                    }
                }
            };
            // 已完成的产出可以提前复查，随后先给本轮其他待办一次执行机会。
            updateDeadline(!ownRecheckUsed);
            const affordable = (good: any, wanted: number) => {
                const money = available(good.price.id);
                const count = money > 0n ? money / BigInt(good.price.count) : 0n;
                return Number(count < BigInt(wanted) ? count : BigInt(wanted));
            };
            async function act(key: string, action: string, input: any = {}, currency?: number, progress?: string, expectedRewardId?: number, stillValid?: () => boolean): Promise<boolean> {
                // 桶类型决定读哪个时机配置：普通罐头与有机罐头各有一套。
                const feedStageKey = action === 'feed'
                    ? input.bucketType === 2 ? 'ranch_feed_normal_stage' : 'ranch_feed_organic_stage'
                    : undefined;
                const feedStage: RanchFeedStage | undefined = feedStageKey ? getAutomation()[feedStageKey] : undefined;
                // 喂养的日志要能看出用的是哪种罐头、按什么时机筛的目标。
                const canLabel = key === 'ranch_feed_organic' ? '有机罐头'
                    : key === 'ranch_feed_normal' ? (feedStage === 'longest' ? '普通罐头（仅最长阶段）' : '普通罐头') : '';
                // 时机配置在请求过程中可能被改掉，那就让本次写入直接放弃，而不是按旧策略落库。
                const isEnabled = () => enabled(key) && (key !== 'ranch_grass_buy' || enabled('ranch_grass'))
                    && (!feedStageKey || getAutomation()[feedStageKey] === feedStage)
                    && (!stillValid || stillValid());
                if (!isEnabled()) return false;
                const step = `${action}:${JSON.stringify(input)}${progress === undefined ? '' : `:${progress}`}`;
                if (completedSteps.has(step)) return false;
                checkpoint(action === 'exchange');
                let label = action;
                try {
                    const quote = await prepareAction(action, input, feedStage);
                    label = quote.label;
                    // 兑换要同时校验货币与奖励条目：集市有同名商品但货币不同，只看货币会兑错货。
                    if (quote.skipped || currency && quote.costItems.some((cost: any) => cost.id !== currency)
                        || expectedRewardId !== undefined && (quote.rewards.length !== 1 || Number(quote.rewards[0].id) !== expectedRewardId)) {
                        // 罐头没喂成时把原因写清楚，否则界面上只看到「本轮没喂」不知道为什么。
                        if (canLabel) logCanFeed(canLabel, quote.message || '本轮未找到喂养目标', 'skipped');
                        completedSteps.add(step);
                        markStep(action);
                        return false;
                    }
                    if (!isEnabled()) return false;
                    checkpoint(action === 'exchange');
                    const parent = getAmbientSendContext();
                    const result = await runWithSendContext({
                        check: (service: string, method: string) => parent?.check(service, method) || (isEnabled() ? null
                            : Object.assign(new Error('牧场操作设置已变化'), { code: 'RANCH_AUTOMATION_DISABLED' })),
                        onSent: (service: string, method: string) => parent?.onSent(service, method),
                    }, () => operate(action, { ...input, expected: quote.expected }, feedStage));
                    completedSteps.add(step);
                    markStep(action);
                    if (result.status === 'skipped') {
                        if (canLabel) logCanFeed(canLabel, result.notice || '动物状态已变化，本轮未喂养', 'skipped');
                        return false;
                    }
                    cycleChanged = true;
                    // 喂养成功时给出目标数、消耗时长与桶内余量，方便判断还能喂多久。
                    if (canLabel) {
                        const used = result.costs?.[0]?.count ?? 0;
                        logCanFeed(canLabel, `喂养完成，目标 ${quote.count} 只，消耗 ${used} 秒，桶内剩余 ${result.bucketRemainingSeconds} 秒`, 'ok');
                    } else {
                        log('牧场', `${quote.label}${result.notice ? `：${result.notice}` : '完成'}`, { module: 'ranch', event: `ranch_${action}`, result: 'ok' });
                    }
                    raw = await loadRaw();
                    updateDeadline();
                    return true;
                } catch (error: any) {
                    // 状态或余额变化交给下一次巡查重新报价；已发出但结果未知的写入由持久账本保护。
                    // 罐头容器已满不是失败：记录本轮同桶短路与跨轮冷却，只输出一条去重友好提示。
                    const canBucketFull = action === 'useCan' && error.code === 1003002
                        && /罐头容器已(?:达到上限|满)/.test(error.errorMessage ?? error.message);
                    if (canBucketFull) {
                        const matchedItem = raw.bag.physical_items?.find((entry: any) => quantity(entry.uid) === String(input.uid));
                        const matchedConfig = matchedItem ? canMap?.get(Number(matchedItem.id)) : null;
                        const bucketId = matchedConfig
                            ? (matchedConfig.feed_type === '有机罐头' ? 7004 : 7003)
                            : (/有机罐头容器/.test(error.errorMessage ?? error.message) ? 7004 : 7003);
                        fullCanBuckets.add(bucketId);
                        markCanBucketFull(bucketId, bucketSeconds(bucketId));
                        completedSteps.add(step);
                        markStep(action);
                        return false;
                    }
                    if (['INSUFFICIENT_BALANCE', 'RESERVE_PROTECTED', 'PENDING_CONFIRMATION', 'RANCH_OFFER_CHANGED', 'RANCH_EXCHANGE_UNAVAILABLE', 'GOODS_UNAVAILABLE', 'RANCH_STATE_CHANGED'].includes(error.code)) {
                        // 图鉴报价失效说明确实还有可领奖励，留到下个切片再核对，不要就此丢掉待补领标记。
                        if (action === 'claimIllustrated' && error.code === 'RANCH_OFFER_CHANGED') pendingBookKinds.add(input.kind);
                        completedSteps.add(step);
                        markStep(action);
                        if (canLabel) logCanFeed(canLabel, `暂未执行：${error.message}`, 'skipped');
                        else log('牧场', `${label} 暂未执行：${error.message}`, { module: 'ranch', event: `ranch_${action}`, result: 'skipped' });
                        return false;
                    }
                    throw error;
                }
            }

            // 收获后空位会变多，清掉补栏阶段的完成标记，让本轮的补栏重新按最新空位计算。
            await phase('harvest', async () => {
                if (await act('ranch_harvest', 'harvest', { all: true })) completedPhases.delete('buy');
            });
            await phase('produce', () => act('ranch_produce', 'produce', { all: true }));
            await phase('clean', () => act('ranch_clean', 'clean'));
            await phase('sell', () => act('ranch_sell', 'sell', { all: true }));

            // 集市有到访通知（RotationShopNotify）会把 marketCheckPending 置真；
            // 同时保留「货币到账就唤醒」的兜底，避免通知漏发时错过一轮。
            if (isRanchMarketEnabled(auto) && marketCheckPending) completedPhases.delete('market-organic');
            await phase('market-organic', async () => {
                if (!isRanchMarketEnabled(getAutomation())) return;
                // stockReady 只认普通兑换开关（折扣开关由 marketCheckPending / 定时巡查驱动，
                // 它的「余额比上次多」并不代表有折扣可买）。普通开关的 stockReady 判定保持原样。
                const stockReady = MARKET_EXCHANGES.some(({ key, currencyId, minBalance }) => {
                    const stock = available(currencyId);
                    return enabled(key) && stock >= minBalance && stock > (lastMarketBalances.get(currencyId) ?? 0n);
                });
                // 折扣松果开关：到访通知会置 marketCheckPending；平常也按巡查间隔重看一次，
                // 这样折扣开始/到期都能在下一轮被感知（到期后 discounted 变 false 自动停手）。
                const discountMarketOn = enabled(RANCH_MARKET_DISCOUNT_PINECONE_KEY);
                if (!marketCheckPending && !stockReady && !discountMarketOn && marketIsOpen(lastMarketRotation)) return;
                // 兑换前重新核对一次截止时间：真正花钱的动作不该在被叫停后还继续发。
                checkpoint(true);
                const runId = marketRunId;
                const rawRotation = await readMarketRotation();
                let rotation = rawRotation ? marketRotation(rawRotation) : null;
                let current = null;
                if (marketIsOpen(rotation)) {
                    checkpoint(true);
                    current = await market(raw);
                }
                // 场次必须与 ShopProfiles 读到的一致，否则报价可能已被换货。
                if (current && marketIsOpen(rotation) && current.opened && current.present && sameMarketRound(current, rotation)) {
                    // 普通两档（便便 / 松果原价也买）与「只买折扣松果」三档各走一遍；
                    // 同一件商品若被两个开关同时选中，靠 act 的 completedSteps 去重，不会重复兑换。
                    for (const { key, currencyId, rewardPriority, discountedOnly } of [...MARKET_EXCHANGES, DISCOUNT_PINECONE_EXCHANGE]) {
                        if (!enabled(key)) continue;
                        // 只买折扣：必须后端 market() 明确判定 discounted（折后价严格低于原价且在有效期内）。
                        // 旧后端 / 未打折 / 折扣已过期的一律不选，绝不按原价买。
                        const goods = current.goods.filter((entry: any) => entry.available && Number(entry.price.id) === currencyId
                            && BigInt(entry.price.count) > 0n && rewardPriority.includes(Number(entry.reward.id))
                            && (!discountedOnly || entry.discounted === true));
                        goods.sort((a: any, b: any) => rewardPriority.indexOf(Number(a.reward.id)) - rewardPriority.indexOf(Number(b.reward.id)));
                        for (const good of goods) {
                            // 循环里重新判开关：运行中关掉某一项后要立刻停手，不能把剩余额度兑完。
                            while (enabled(key) && good.remaining !== 0 && marketIsOpen(rotation)) {
                                // 折扣可能在兑换过程中失效（到期）：每买一次都重新确认折扣仍生效，失效就不再买。
                                if (discountedOnly && good.discounted !== true) break;
                                const stock = available(currencyId);
                                const count = affordable(good, Math.min(good.remaining ?? 2147483647, 2147483647));
                                if (count < 1) break;
                                const exchanged = await act(key, 'exchange', { goodsId: good.id, count, marketRotation: rotation },
                                    currencyId, `${runId}:${good.id}:${stock}`, Number(good.reward.id));
                                if (!exchanged) break;
                                if (good.remaining !== null) good.remaining = Math.max(0, good.remaining - count);
                            }
                        }
                    }
                } else if (current) rotation = null;
                for (const { currencyId } of MARKET_EXCHANGES) lastMarketBalances.set(currencyId, available(currencyId));
                // 折扣松果开关开着、也确认过集市状态：记一笔「最近查过折扣」的时间戳给调度层，
                // 让「只开这一个开关、又没有其它自家动作」时也能按巡查间隔回来重查折扣是否开始/到期。
                // 旧一轮结束时保留执行期间收到的到访或到账待办。
                if (runId === marketRunId) {
                    lastMarketRotation = rotation;
                    marketCheckPending = false;
                    marketDiscountCheckedAt = Date.now();
                }
            });

            // 21 级开放的棚不是「升级」出来的：服务端下发 state=3 的待激活实例，
            // 必须单独发 ActivateFacility 才会变成可用设施，所以放在 upgrade 阶段之前单独处理。
            // 一级棚激活免费但会改动账号状态，因此受独立开关 ranch_activate_shed 控制。
            if (enabled('ranch_activate_shed')) {
                const shed = shedAwaitingActivation(raw);
                if (shed) {
                    shedCheckPending = true;
                    if (await act('ranch_activate_shed', 'activateShed', { facilityId: quantity(shed.instance_id) })) shedCheckPending = false;
                } else if (shedNotifyAtStart === shedNotifyRevision) {
                    // 进门时没有待激活实例，且本轮也没有收到新通知，说明标记已经过期。
                    shedCheckPending = false;
                }
            }

            await phase('upgrade', async () => {
                for (const facility of snapshot(raw).facilities) {
                    // 窝棚(6/7)与牧草机(8)各用独立开关：执行中关掉某一项要立即停手。
                    const key = RANCH_UPGRADE_SWITCH_BY_MODULE_TYPE[facility.moduleType as 6 | 7 | 8];
                    if (!key || !enabled(key)) continue;
                    const end = facility.upgradeEndTime < 100_000_000_000 ? facility.upgradeEndTime * 1000 : facility.upgradeEndTime;
                    if (facility.active && facility.upgradeState && (facility.upgradeState === 2 || end <= getServerTimeSec() * 1000)) {
                        await act(key, 'completeUpgrade', { facilityId: facility.id });
                    } else if (facility.next?.available) {
                        await act(key, 'upgrade', { facilityId: facility.id }, 1007);
                    }
                }
            });

            await phase('lab', async () => {
                if (!enabled('ranch_lab_auto')) return;
                const lab = require('./lab');
                const catalogIds = lab.labCatalogIds();
                let autoNow: any = getAutomation();
                const pauseNow = labAutoState.getLabAutoPauseInfo(autoNow, { nowMs: Date.now(), catalogIds });
                if (pauseNow.paused) return;
                const usableCount = (info: any, settings: any) => lab.usableLabCount(
                    info, settings.ranch_lab_allow_coupon === true, settings.ranch_lab_coupon_limit);
                const pauseLab = (status: 'exhausted' | 'goal_complete' | 'inactive', resetTimeMs = 0) => {
                    const state = labAutoState.buildLabPauseState({
                        auto: getAutomation(),
                        catalogIds,
                        status,
                        nowMs: Date.now(),
                        serverNowMs: getServerTimeSec() * 1000,
                        resetTimeMs,
                    });
                    labAutoState.writeLabAutoState(state);
                    return state;
                };
                const pauseForInactive = () => {
                    const state = pauseLab('inactive');
                    log('牧场', `自动培育已暂停查询：动物培育所未解锁或未激活（牧场 26 级开放，激活后或修改配置会自动恢复），下次检查 ${formatSystemDateTime24(Number(state.pausedUntilMs))}`, {
                        module: 'ranch', event: 'ranch_lab_inactive', result: 'skipped', status: 'inactive',
                        pausedUntilMs: state.pausedUntilMs, jitterMs: state.jitterMs,
                    });
                };
                const logGoalComplete = () => log('牧场',
                    '自动培育目标已完成，进入「目标已完成/休眠」：已选闪耀动物五色全部极曜，不再查询闪耀图鉴与培育所；修改方案、参与动物或点券设置后会立即重新评估', {
                        module: 'ranch', event: 'ranch_lab_goal_complete', result: 'skipped', status: 'goal_complete',
                    });
                const pauseForQuota = (info: any, settings: any) => {
                    const state = pauseLab('exhausted', info.resetTimeMs);
                    const limit = Number(settings.ranch_lab_coupon_limit ?? 3);
                    const reason = settings.ranch_lab_allow_coupon !== true
                        ? '只使用松果培育，松果培育次数已用完（未允许点券）'
                        : limit <= 0 ? '每周点券培育次数上限为 0，松果培育次数已用完'
                        : Number(info.paidUsed || 0) >= limit ? `本周点券培育次数已达上限（${limit} 次）`
                        : '本周可用培育次数已用完';
                    const quotaText = `本周松果 ${Number(info.freeUsed || 0)}/${Number(info.freeTotal || 0)}、点券 ${Number(info.paidUsed || 0)}/${Number(info.paidTotal || 0)}（自动点券上限 ${settings.ranch_lab_allow_coupon === true ? limit : 0}）`;
                    log('牧场', `自动培育已暂停查询：${reason}；${quotaText}；下次检查 ${formatSystemDateTime24(Number(state.pausedUntilMs))}（含每账号随机延迟）`, {
                        module: 'ranch', event: 'ranch_lab_paused', result: 'skipped', reason,
                        pausedUntilMs: state.pausedUntilMs, resetAtMs: state.resetAtMs, jitterMs: state.jitterMs,
                    });
                };
                const readBook = async (settings: any) => {
                    if (settings.ranch_lab_plan === 'fixed') return null as any;
                    try {
                        return await require('./book').getShinyBook();
                    } catch (cause: any) {
                        log('牧场', `闪耀图鉴读取失败，本轮跳过自动培育：${cause.message}`, {
                            module: 'ranch', event: 'ranch_lab_book_read', result: 'error',
                        });
                        return null;
                    }
                };
                let info = await lab.getLabInfo(raw);
                if (!info.active) {
                    pauseForInactive();
                    return;
                }
                autoNow = getAutomation();
                let book: any = null;
                if (autoNow.ranch_lab_plan !== 'fixed') {
                    book = await readBook(autoNow);
                    if (!book) return;
                    if (lab.isLabBookTargetComplete(autoNow, book, catalogIds)) {
                        pauseLab('goal_complete');
                        logGoalComplete();
                        return;
                    }
                }
                if (usableCount(info, autoNow) <= 0) {
                    pauseForQuota(info, autoNow);
                    return;
                }
                while (true) {
                    checkpoint();
                    autoNow = getAutomation();
                    if (autoNow.ranch_lab_plan !== 'fixed') {
                        if (!book) {
                            book = await readBook(autoNow);
                            if (!book) return;
                        }
                        if (lab.isLabBookTargetComplete(autoNow, book, catalogIds)) {
                            pauseLab('goal_complete');
                            logGoalComplete();
                            return;
                        }
                    }
                    if (usableCount(info, autoNow) <= 0) {
                        pauseForQuota(info, autoNow);
                        return;
                    }
                    const choice = lab.selectLabAutoAnimal(autoNow, info.animals, book);
                    if (!choice.target) {
                        log('牧场', `自动培育暂无可执行目标：${choice.reason || '未知原因'}`, {
                            module: 'ranch', event: 'ranch_lab_skipped', result: 'skipped', reason: choice.reason || '',
                        });
                        return;
                    }
                    const target = choice.target;
                    const used = Number(info.freeUsed || 0) + Number(info.paidUsed || 0);
                    if (book) {
                        const need = lab.describeLabAnimalNeed(Number(target.id), book);
                        log('牧场', `自动培育：第 ${used + 1} 次选择 ${target.name || `动物${target.id}`}（最低成色 ${need.minTierName}，距极曜 ${need.tierGap} 档，已极曜 ${need.maxedColors}/${need.colors} 格）`, {
                            module: 'ranch', event: 'ranch_lab_target', result: 'ok', animalId: Number(target.id),
                        });
                    } else {
                        log('牧场', `自动培育：第 ${used + 1} 次固定培育 ${target.name || `动物${target.id}`}`, {
                            module: 'ranch', event: 'ranch_lab_target', result: 'ok', animalId: Number(target.id),
                        });
                    }
                    const allowCoupon = autoNow.ranch_lab_allow_coupon === true;
                    const couponLimit = Number(autoNow.ranch_lab_coupon_limit ?? 3);
                    const plan = String(autoNow.ranch_lab_plan || 'illustrated');
                    const animalId = Number(autoNow.ranch_lab_animal || 0);
                    const animalsKey = JSON.stringify(Array.isArray(autoNow.ranch_lab_animals) ? autoNow.ranch_lab_animals : []);
                    const stillValid = () => {
                        const current = getAutomation();
                        return current.ranch_enabled === true && current.ranch_own_enabled === true
                            && current.ranch_lab_auto === true
                            && String(current.ranch_lab_plan || 'illustrated') === plan
                            && (current.ranch_lab_allow_coupon === true) === allowCoupon
                            && Number(current.ranch_lab_coupon_limit ?? 3) === couponLimit
                            && Number(current.ranch_lab_animal || 0) === animalId
                            && JSON.stringify(Array.isArray(current.ranch_lab_animals) ? current.ranch_lab_animals : []) === animalsKey;
                    };
                    const progressed = await act('ranch_lab_auto', 'research', { animalId: target.id, allowCoupon, couponLimit }, undefined,
                        `lab:${info.resetTimeMs || 0}:${used}`, Number(target.shineItemId), stillValid);
                    if (!progressed) return;
                    // 培育成功后重新读取培育所：使用服务端已用次数/剩余次数和重置时间决定下一目标或暂停。
                    // 培育只产出幼崽进背包，不会立即改写闪耀图鉴，本轮复用已读闪耀图鉴即可。
                    info = await lab.getLabInfo(raw);
                    autoNow = getAutomation();
                    if (!info.active) {
                        pauseForInactive();
                        return;
                    }
                    const autoCouponLimit = autoNow.ranch_lab_allow_coupon === true ? Number(autoNow.ranch_lab_coupon_limit ?? 3) : 0;
                    log('牧场', `自动培育进度：已培育 ${target.name || `动物${target.id}`}，本周松果 ${Number(info.freeUsed || 0)}/${Number(info.freeTotal || 0)}、点券 ${Number(info.paidUsed || 0)}/${Number(info.paidTotal || 0)}（自动点券上限 ${autoCouponLimit}），剩余可用 ${usableCount(info, autoNow)} 次`, {
                        module: 'ranch', event: 'ranch_lab_progress', result: 'ok', animalId: Number(target.id),
                    });
                }
            });

            // 自动放养闪耀幼崽：只占空栏位，不替换已有动物。放在补栏之前，优先于普通幼崽占位。
            await phase('shine-stock', async () => {
                if (!enabled('ranch_shine_stock')) return;
                const lab = require('./lab');
                const initial = inventory(raw).filter((item: any) => item.shineCub && !item.locked
                    && item.animalId && BigInt(item.count) > 0n);
                if (!initial.length) {
                    lastShineStockNoRoomLogged = false;
                    return;
                }
                const hasRoom = raw.cells.facilities.some((facility: any) => facility.state === 1 && facility.ranch
                    && Number(facility.ranch.animal_count) < Number(facility.ranch.capacity)
                    && initial.some((item: any) => (item.husbandryType === '窝' ? 1 : 2) === Number(facility.ranch.husbandry_type)));
                if (!hasRoom) {
                    if (!lastShineStockNoRoomLogged) {
                        lastShineStockNoRoomLogged = true;
                        log('牧场', '自动放养闪耀幼崽：背包里有闪耀幼崽，但栏舍没有空位，暂不放养', {
                            module: 'ranch', event: 'ranch_shine_stock', result: 'skipped',
                        });
                    }
                    return;
                }
                lastShineStockNoRoomLogged = false;
                let book: any = null;
                try {
                    book = await require('./book').getShinyBook();
                } catch (cause: any) {
                    log('牧场', `闪耀图鉴读取失败，自动放养改按品阶与等级顺序：${cause.message}`, {
                        module: 'ranch', event: 'ranch_shine_stock_book', result: 'error',
                    });
                }
                while (true) {
                    checkpoint();
                    const stock = inventory(raw).filter((item: any) => item.shineCub && !item.locked
                        && item.animalId && BigInt(item.count) > 0n);
                    if (!stock.length) return;
                    const animalIds = [...new Set<number>(stock.map((item: any) => Number(item.animalId)).filter((id: number) => Number.isFinite(id) && id > 0))];
                    const ordered = lab.rankLabAnimalIdsByBook(animalIds, book);
                    let acted = false;
                    for (const animalId of ordered) {
                        const sample = stock.find((item: any) => Number(item.animalId) === animalId && available(Number(item.id)) > 0n);
                        if (!sample) continue;
                        const itemId = Number(sample.id);
                        const usable = available(itemId);
                        if (usable <= 0n) continue;
                        const housing = sample.husbandryType === '窝' ? 1 : 2;
                        const pen = raw.cells.facilities.find((facility: any) => facility.state === 1 && facility.ranch
                            && Number(facility.ranch.husbandry_type) === housing
                            && Number(facility.ranch.animal_count) < Number(facility.ranch.capacity));
                        if (!pen) continue;
                        const room = Number(pen.ranch.capacity) - Number(pen.ranch.animal_count);
                        const count = Number(usable < BigInt(room) ? usable : BigInt(room));
                        if (count <= 0) continue;
                        const cubName = cubMap.get(itemId)?.name ? `闪耀${cubMap.get(itemId).name}幼崽` : (sample.name || `闪耀幼崽#${itemId}`);
                        log('牧场', `自动放养闪耀幼崽：按${book ? '图鉴需求' : '品阶/等级'}顺序放养 ${cubName} ×${count}（空位 ${room}，库存 ${usable}）`, {
                            module: 'ranch', event: 'ranch_shine_stock', result: 'ok', animalId, itemId,
                        });
                        const progressed = await act('ranch_shine_stock', 'place', {
                            ranchId: quantity(pen.instance_id), itemId, count,
                        }, undefined, `${usable}:${room}`);
                        if (!progressed) return;
                        acted = true;
                        break;
                    }
                    if (!acted) return;
                }
            });

            await phase('decor-place', async () => {
                if (!enabled('ranch_decor_place')) return;
                const decor = require('./decor');
                const panel = await decor.getRanchDecorPanel(raw);
                let remaining = panel.limit - panel.placedCount;
                if (remaining <= 0 || !panel.available.length) return;
                for (const candidate of decor.sortPlaceCandidates(panel.available)) {
                    if (remaining <= 0) break;
                    if (await act('ranch_decor_place', 'placeDecor', { uid: candidate.uid })) remaining--;
                }
            });

            await phase('decor-gift', async () => {
                if (!enabled('ranch_decor_gift')) return;
                const decor = require('./decor');
                const panel = await decor.getRanchDecorPanel(raw);
                for (const entry of panel.placed.filter((row: any) => row.pendingGifts > 0)) {
                    await act('ranch_decor_gift', 'claimDecorReward', { slot: entry.slot });
                }
            });

            await phase('open-shiny-gift', async () => {
                if (!enabled('ranch_open_shiny_gift')) return;
                // 闪耀礼包在牧场背包（scene 2），不能读农场背包；逐堆走既有 useItem 链路开箱。
                const bag = await loadBag();
                const gifts = (bag.physical_items || []).filter((row: any) =>
                    Number(quantity(row.id)) === SHINY_GIFT_PACK_ID && !row.is_locked && Number(quantity(row.count)) > 0);
                for (const gift of gifts) {
                    await act('ranch_open_shiny_gift', 'useItem', {
                        uid: quantity(gift.uid),
                        count: Number(quantity(gift.count)),
                    });
                }
            });

            // 成熟动物腾栏后可能达成新的图鉴等级，在补栏前核对一次；
            // 让路时尚未核对的种类保留在 pendingBookKinds 里，下个切片继续。
            if (enabled('ranch_illustrated') && Date.now() >= nextBookCheckAt) {
                nextBookCheckAt = Date.now() + BOOK_CHECK_INTERVAL_MS;
                pendingBookKinds.add('normal');
                pendingBookKinds.add('giant');
                pendingBookKinds.add('shiny');
            }
            for (const kind of ['normal', 'giant', 'shiny'] as const) {
                if (!enabled('ranch_illustrated') || !pendingBookKinds.delete(kind)) continue;
                completedSteps.delete(`claimIllustrated:${JSON.stringify({ kind })}`);
                try {
                    await act('ranch_illustrated', 'claimIllustrated', { kind });
                } catch (cause: any) {
                    // 结果未知时不再重试，避免重复领取；其余错误保留标记下轮再来。
                    if (cause.outcomeUnknown || cause.code === 'RANCH_RESULT_UNKNOWN') pendingBookKinds.delete(kind);
                    else pendingBookKinds.add(kind);
                    throw cause;
                }
            }

            // 补栏：背包优先策略先清背包库存；巨大图鉴策略按窝/棚分别追当前未点亮“巨无霸”的目标，
            // 再放养同种背包幼崽，空位不足时才购买。其它策略沿用等级或指定动物选品。
            // 放养不放在 phase 内：收获后空位会变多，即使本轮 buy 已跑过也要能重新补栏。
            if (enabled('ranch_buy')) {
                const bagFirst = auto.ranch_strategy === 'bag_priority';
                const buyStrategy = auto.ranch_strategy;
                const giantBookFallback = auto.ranch_giant_book_fallback;
                const stillGiantBookBuy = () => {
                    const current = getAutomation();
                    return current.ranch_enabled === true && current.ranch_own_enabled === true && current.ranch_buy === true && current.ranch_strategy === 'giant_book'
                        && current.ranch_giant_book_fallback === giantBookFallback;
                };
                const pens: any[] = raw.cells.facilities.filter((f: any) => f.state === 1 && f.ranch?.animal_count < f.ranch?.capacity);
                const vacancies = (id: string) => {
                    const ranch = raw.cells.facilities.find((f: any) => quantity(f.instance_id) === id)?.ranch;
                    return ranch ? Math.max(0, ranch.capacity - ranch.animal_count) : 0;
                };
                async function placeCubs(pen: any, animalId?: number, stillValid?: () => boolean): Promise<boolean> {
                    const ranchId = quantity(pen.instance_id);
                    const isCoop = pen.ranch.husbandry_type === 1;
                    // 开启专用闪耀幼崽放养时，闪耀幼崽已由前面的 shine-stock 阶段按图鉴需求优先处理，
                    // 这里不再把背包里剩余的闪耀幼崽混入普通/巨大图鉴补栏，避免两套排序互相抢占空位。
                    const shinyHandledSeparately = getAutomation().ranch_shine_stock === true;
                    // 旧配置可能没有这两个键，缺省按空顺序处理（退化为等级从高到低）。
                    const ordered: number[] = (isCoop ? auto.ranch_coop_cub_priority : auto.ranch_shed_cub_priority) ?? [];
                    const ranks = new Map(ordered.map((id, index) => [id, index]));
                    const stock = inventory(raw).filter((item: any) => !item.locked && item.animalId && BigInt(item.count) > 0n
                        && cubMap.get(item.id).husbandry_type === (isCoop ? '窝' : '棚') && (bagFirst || item.animalId === animalId)
                        && (!item.shineCub || !shinyHandledSeparately));
                    // 背包优先时按配置顺序，未配置的排在后面再按等级从高到低；指定动物时只比等级。
                    stock.sort((a: any, b: any) => (bagFirst ? (ranks.get(a.id) ?? ordered.length) - (ranks.get(b.id) ?? ordered.length) : 0)
                        || b.animalId - a.animalId || a.id - b.id);
                    for (const item of stock) {
                        const room = BigInt(vacancies(ranchId));
                        if (room === 0n) break;
                        const usable = available(item.id);
                        const count = Number(room < usable ? room : usable);
                        // 库存和空位都重新确认后才续放；已有未决操作时不转去购买同一栏位。
                        if (count > 0 && !await act('ranch_buy', 'place', { ranchId, itemId: item.id, count }, undefined, `${usable}:${room}`, undefined, stillValid)) return false;
                    }
                    return true;
                }

                // 续跑也按最新空位放养：先处理窝和棚的背包库存，之后才读取购买备选。
                const purchasePens: any[] = [];
                for (const pen of pens) {
                    if ((!bagFirst || await placeCubs(pen)) && vacancies(quantity(pen.instance_id)) > 0) purchasePens.push(pen);
                }
                if (purchasePens.length) {
                    await phase('buy', async () => {
                        checkpoint();
                        const shop = await catalog(raw, 5);
                        let giantBookEntries: any[] | null = null;
                        if (buyStrategy === 'giant_book') {
                            if (!stillGiantBookBuy()) {
                                log('牧场', '自动点亮巨大图鉴设置已变化，放弃本轮补栏目标', { module: 'ranch', event: 'ranch_giant_book_target', result: 'skipped' });
                                return;
                            }
                            try {
                                giantBookEntries = await getGiantBookEntries();
                            } catch (cause: any) {
                                // 图鉴读取或结构校验失败时不得回退购买，避免按不完整信息消耗金券。
                                log('牧场', `自动点亮巨大图鉴读取失败，本轮跳过补栏：${cause.message}`, { module: 'ranch', event: 'ranch_giant_book_read', result: 'error' });
                                return;
                            }
                            checkpoint();
                            if (!stillGiantBookBuy()) {
                                log('牧场', '自动点亮巨大图鉴设置已变化，放弃本轮补栏目标', { module: 'ranch', event: 'ranch_giant_book_target', result: 'skipped' });
                                return;
                            }
                        }
                        const targetsByKind = new Map<number, any>();
                        const loggedKinds = new Set<number>();
                        for (const pen of purchasePens) {
                            const kind = Number(pen.ranch.husbandry_type);
                            const stillValid = buyStrategy === 'giant_book' ? stillGiantBookBuy : undefined;
                            if (stillValid && !stillValid()) return;
                            let selected: any;
                            if (giantBookEntries) {
                                if (!targetsByKind.has(kind)) targetsByKind.set(kind, selectGiantBookTarget(giantBookEntries, shop.goods, kind));
                                const target = targetsByKind.get(kind);
                                selected = target ? target.good : selectAnimal(shop.goods, auto, kind);
                                if (!loggedKinds.has(kind)) {
                                    loggedKinds.add(kind);
                                    const kindName = kind === 1 ? '窝' : '棚';
                                    if (target) {
                                        const targetName = target.good.animal?.name || target.entry?.name || target.good.reward?.name || '目标动物';
                                        log('牧场', `自动点亮巨大图鉴：${kindName}补栏目标为${targetName}`, { module: 'ranch', event: 'ranch_giant_book_target', result: 'ok' });
                                    } else {
                                        const fallbackName = giantBookFallback === 'preferred' ? '按指定动物' : '按等级优先';
                                        log('牧场', `自动点亮巨大图鉴：${kindName}没有当前可购买的未点亮目标，回退为${fallbackName}`, { module: 'ranch', event: 'ranch_giant_book_target', result: 'skipped' });
                                    }
                                }
                            } else {
                                selected = selectAnimal(shop.goods, auto, kind);
                            }
                            if (!selected || (!bagFirst && !await placeCubs(pen, selected.animal.id, stillValid))) {
                                if (stillValid && !stillValid()) return;
                                continue;
                            }
                            const id = quantity(pen.instance_id);
                            const count = affordable(selected, Math.min(vacancies(id), selected.maxCount, selected.remaining ?? Infinity));
                            if (count > 0) {
                                const acted = await act('ranch_buy', 'buy', { shopId: 5, goodsId: selected.id, count, autoPlace: true }, 1007, `${id}:${available(1007)}`, undefined, stillValid);
                                if (stillValid && !acted && !stillValid()) return;
                            }
                        }
                    });
                }
            }

            await phase('grass', async () => {
                if (enabled('ranch_grass')) {
                    for (const original of raw.cells.facilities.filter((f: any) => f.state === 1 && f.feed_machine)) {
                        const id = quantity(original.instance_id);
                        let room = original.capacity - original.feed_machine.feed_count;
                        if (room <= 0 || original.feed_machine.feed_count * 100 > original.capacity * auto.ranch_grass_threshold_percent) continue;
                        let stock = Math.max(0, Number(available(7001)));
                        if (stock < room && enabled('ranch_grass_buy')) {
                            const shop = await catalog(raw, 6);
                            const good = shop.goods.find((g: any) => g.available && g.reward.id === 7001 && g.reward.count === '1' && g.price.id === 1007 && BigInt(g.price.count) > 0n);
                            if (good) {
                                while (stock < room) {
                                    const count = affordable(good, Math.min(room - stock, good.maxCount, good.remaining ?? Infinity));
                                    // 按已到账库存区分限购批次，续跑时重新读取缺额，沿用农场到期让路。
                                    if (count <= 0 || !await act('ranch_grass_buy', 'buy', { shopId: 6, goodsId: good.id, count }, 1007, `${id}:${stock}`)) break;
                                    if (good.remaining !== null) good.remaining -= count;
                                    const current = raw.cells.facilities.find((f: any) => quantity(f.instance_id) === id);
                                    room = current.capacity - current.feed_machine.feed_count;
                                    stock = Math.max(0, Number(available(7001)));
                                }
                            }
                        }
                        const count = Math.min(room, Number(available(7001)));
                        if (count > 0) await act('ranch_grass', 'addGrass', { facilityId: id, count });
                    }
                }
            });

            await phase('cans', async () => {
                if (!enabled('ranch_fill_cans')) return;
                const cans = inventory(raw).filter((item: any) => item.can && !item.locked);
                if (!cans.length) return;
                // 按容器类型（7003 普通 / 7004 有机）分组：两桶独立冷却与短路，互不影响。
                const byBucket = new Map<number, Array<{ item: any; config: any }>>();
                for (const item of cans) {
                    const config = canMap?.get(Number(item.id));
                    const bucketId = config?.feed_type === '有机罐头' ? 7004 : 7003;
                    const list = byBucket.get(bucketId) || [];
                    list.push({ item, config });
                    byBucket.set(bucketId, list);
                }
                for (const [bucketId, entries] of byBucket.entries()) {
                    if (fullCanBuckets.has(bucketId)) continue;
                    if (isCanBucketCoolingDown(bucketId, bucketSeconds(bucketId))) continue;
                    const maxSecs = BigInt(itemMap?.get(bucketId)?.max_count || 0);
                    let anyFits = false;
                    let skippedByPrecheck = false;
                    for (const { item, config } of entries) {
                        if (fullCanBuckets.has(bucketId)) break;
                        const liveBucketSecs = bucketSeconds(bucketId);
                        if (isCanBucketCoolingDown(bucketId, liveBucketSecs)) break;
                        let count = Number(BigInt(item.count) < available(item.id) ? BigInt(item.count) : available(item.id));
                        if (count <= 0) continue;
                        const canSecs = BigInt(config?.speed_up_secs || 0);
                        if (maxSecs > 0n && canSecs > 0n) {
                            const room = maxSecs > liveBucketSecs ? maxSecs - liveBucketSecs : 0n;
                            if (room < canSecs) {
                                skippedByPrecheck = true;
                                continue;
                            }
                            const maxFit = room / canSecs;
                            if (BigInt(count) > maxFit) count = Number(maxFit);
                        }
                        anyFits = true;
                        if (count > 0) await act('ranch_fill_cans', 'useCan', { uid: item.uid, count });
                    }
                    if (!anyFits && skippedByPrecheck && !fullCanBuckets.has(bucketId)) {
                        fullCanBuckets.add(bucketId);
                        markCanBucketFull(bucketId, bucketSeconds(bucketId));
                    }
                }
            });

            await phase('feed-normal', async () => {
                if (!enabled('ranch_feed_normal')) return;
                // 普通罐头的使用时机由设置决定，act() 会按桶类型自己读取对应配置。
                const normalStage = getAutomation().ranch_feed_normal_stage;
                if (available(7003) <= 0n) {
                    logCanFeed(normalStage === 'longest' ? '普通罐头（仅最长阶段）' : '普通罐头', '罐头桶没有可用时长，本轮未喂养', 'skipped');
                    return;
                }
                await act('ranch_feed_normal', 'feed', { all: true, bucketType: 2 });
            });
            await phase('feed-organic', async () => {
                if (!enabled('ranch_feed_organic')) return;
                if (available(7004) <= 0n) {
                    logCanFeed('有机罐头', '罐头桶没有可用时长，本轮未喂养', 'skipped');
                    return;
                }
                await act('ranch_feed_organic', 'feed', { all: true, bucketType: 1 });
            });

            async function claimDailyRewards(): Promise<void> {
                if (cycleChanged && !completedPhases.has('tasks')) daily.markTasksChanged();
                await phase('tasks', async () => { if (enabled('ranch_task') && due(daily.getTaskRoutineState())) { checkpoint(); await daily.claimTasks(); markStep(); } });
                await phase('share', async () => { if (enabled('ranch_share') && due(daily.getShareRoutineState())) { checkpoint(); await daily.claimShare(); markStep(); } });
                await phase('benefit', async () => { if (enabled('ranch_daily_benefit') && due(daily.getBenefitRoutineState())) { checkpoint(); await daily.claimBenefit(); markStep(); } });
            }
            // 大名单会跨多个切片，到期的每日奖励在继续巡查前先执行，避免拖到最后被让路截断。
            if (pendingFriend || friendVisits > 0) await claimDailyRewards();
            await phase('friends', async () => {
                if (Object.keys(FRIEND_CONTROLS).some(canInteract)) {
                    syncFriendOrderDay();
                    checkpoint();
                    // 牧场名单按 global_scene_id=2 单独同步：回包带 big_farm_status 的才算牧场好友。
                    // 首次同步可能跨多批，每完成一批都记一步并让路一次。
                    patrolFriends ??= await getRanchFriendList((completedBatch: boolean) => {
                        if (completedBatch) markStep();
                        checkpoint();
                    });
                    // 牧场黑名单与农场好友黑名单分开：牧场好友名单本身是单独同步的。
                    const blacklist = new Set(getRanchFriendBlacklist(process.env.FARM_ACCOUNT_ID));
                    // 每日抚摸从牧场等级最高的好友开始；这位没有可摸的动物（或已摸完）就顺着等级往下。
                    // sort 是稳定排序：同等级（或回包没带等级的旧数据）保持名单原本的昵称顺序。
                    const friends = patrolFriends.filter(friend => !blacklist.has(friend.gid))
                        .sort((a, b) => (Number(b.bigFarmLevel) || 0) - (Number(a.bigFarmLevel) || 0));
                    if (!friends.length) return;
                    // 偷取/帮忙生产/清理不消耗互动次数，不必先查次数；只有摸头/放蚊才需要。
                    const hasBulkWork = canInteract('steal') || canInteract('produceFriend') || canInteract('cleanFriend');
                    const times = hasBulkWork ? {} : await interactions.getInteractionTimes();
                    const wanted = (action: string) => canInteract(action) && times[action] !== 0;
                    // 摸头和放蚊都用完次数时，只能靠好友状态名单决定还要不要进门。
                    const statusDecides = () => !wanted('stroke') && !wanted('putMosquito');
                    if (Object.keys(FRIEND_CONTROLS).some(wanted)) {
                        // 沿用本轮巡查，每轮最多拜访三位，避免长期占用农牧场共用连接。
                        // scanned 与 friendVisits 分开：跳过的好友不计入拜访名额。
                        for (let scanned = 0; scanned < friends.length && friendVisits < Math.min(3, friends.length)
                            && Object.keys(FRIEND_CONTROLS).some(wanted); scanned++, nextFriendIndex++) {
                            checkpoint();
                            const friend = (pendingFriend && friends.find(row => String(row.gid) === pendingFriend?.gid))
                                || friends[nextFriendIndex % friends.length];
                            const gid = String(friend.gid);
                            // 黑名单可能在巡查过程中被主进程更新，每次进门前重新读一次。
                            const canVisit = () => !getRanchFriendBlacklist(process.env.FARM_ACCOUNT_ID).includes(friend.gid);
                            if (!canVisit() || (friendRetryAt.get(friend.gid) ?? 0) > Date.now()) {
                                pendingFriend = null;
                                continue;
                            }
                            if (pendingFriend?.gid !== gid && statusDecides() && !patrolStatusRefresh.rejected
                                && !patrolStatusRefresh.attempted.has(friend.gid) && Date.now() - friend.statusAtMs > FRIEND_STATUS_FRESH_MS) {
                                // 批量刷新状态有频率限制，两次之间至少隔一秒。
                                if (Date.now() - patrolStatusRefresh.lastAt < 1000) await randomDelay(500, 1000);
                                checkpoint(true);
                                try {
                                    const queried = await refreshRanchFriendStatus(friends, nextFriendIndex % friends.length);
                                    for (const id of queried) patrolStatusRefresh.attempted.add(id);
                                } catch (error: any) {
                                    // 服务端不支持该接口时本轮改为直接进门核对，不当作失败。
                                    if (error.name !== 'GatewayError') throw error;
                                    patrolStatusRefresh.rejected = true;
                                    log('牧场', `好友状态刷新失败，本轮进门核对：${error.message}`, { module: 'ranch', event: 'ranch_friend', result: 'skipped' });
                                }
                                patrolStatusRefresh.lastAt = Date.now();
                                markStep();
                                checkpoint();
                            }
                            // 状态足够新时直接用状态判断：没得偷也没得帮就不进门。
                            if (!canVisit() || (pendingFriend?.gid !== gid && statusDecides() && Date.now() - friend.statusAtMs <= FRIEND_STATUS_FRESH_MS
                                && !(wanted('steal') && friend.canSteal) && !(wanted('produceFriend') && friend.canMidwife)
                                && !(wanted('cleanFriend') && friend.canHelp))) {
                                pendingFriend = null;
                                continue;
                            }
                            if (pendingFriend?.gid !== gid) pendingFriend = { gid, progress: {} };
                            try {
                                // 昵称以牧场回包为准，回包里没有时才退回名单上的名字。
                                // 动作开关与黑名单在每次小动作前都重新判断，运行中被关掉就停手。
                                const result = await interactions.automateFriend(friend.gid, (action: string) => wanted(action) && canVisit(), shouldYield, (outcome: any, nickname: string) => {
                                    const confirmed = outcome.status === 'confirmed';
                                    if (confirmed) daily.markTasksChanged();
                                    ownRecheckUsed = false;
                                    log('牧场', `${nickname || friend.name}：${outcome.notice}`, {
                                        module: 'ranch', event: `ranch_${outcome.action}`, result: confirmed ? 'ok' : 'skipped',
                                    });
                                }, pendingFriend.progress);
                                Object.assign(times, result.times);
                                if (result.yielded) {
                                    // 保留 pendingFriend，下次进牧场从这位好友的断点续跑。
                                    throw Object.assign(new Error('牧场好友巡查让路'), { code: 'RANCH_PATROL_YIELD' });
                                }
                                friendRetryAt.delete(friend.gid);
                                markStep();
                            } catch (error: any) {
                                if (error.name !== 'GatewayError' || error.serviceName !== 'gamepb.visitpb.VisitService'
                                    || error.methodName !== 'EnterHomestead') throw error;
                                markStep();
                                // 进不去的好友先退避半小时，避免每轮都为同一个 GID 白跑一次进场景请求。
                                friendRetryAt.set(friend.gid, Date.now() + FRIEND_ENTRY_RETRY_MS);
                                // 只有服务端明确说是「非好友」时才请求主进程写黑名单，其他失败只跳过。
                                const nonFriend = error.code === 1002002
                                    && /不是(?:你的)?好友|非好友|(?:没有|不存在)好友关系|\bnot (?:a |your )?friend\b/i.test(error.errorMessage);
                                if (!nonFriend || !postToMaster({ type: 'ranch_friend_blacklist_add', gid: friend.gid, friendName: friend.name })) {
                                    log('牧场', `暂不能拜访 ${friend.name}：${error.message}`, { module: 'ranch', event: 'ranch_friend', result: 'skipped' });
                                }
                            }
                            pendingFriend = null;
                            friendVisits++;
                        }
                    }
                }
            });

            await claimDailyRewards();
            lastCycleEndAt = Date.now();
            // 图鉴待补领与一级棚待激活不等到下个常规间隔，本轮结束就立刻再排一次。
            const bookDue = enabled('ranch_illustrated') && pendingBookKinds.size > 0;
            const shedDue = enabled('ranch_activate_shed') && shedCheckPending && shedNotifyAtStart !== shedNotifyRevision;
            const nextRoutine = Math.min(nextCheckAt, nextActionAt, enabled('ranch_illustrated') ? nextBookCheckAt : Infinity, cycleChanged ? lastCycleEndAt + 30_000 : Infinity);
            nextCheckAt = Math.max(lastCycleEndAt + SCENE_REENTRY_MS, bookDue || shedDue ? lastCycleEndAt : nextRoutine);
            retryAt = 0;
            resetCycle();
        });
    } catch (error: any) {
        if (error.code === 'RANCH_PATROL_YIELD') {
            nextCheckAt = Date.now() + SCENE_REENTRY_MS;
            return;
        }
        // 好友巡查没跑完时保留进度，切场景异常不再让整轮从头开始。
        resetCycle(pendingFriend !== null);
        if (error.code === 'RANCH_AUTOMATION_DISABLED') return;
        nextCheckAt = Date.now() + Math.max(auto.ranch_check_minutes, 10) * 60_000;
        // 失败后进入退避，通知类唤醒在此期间不再提前排期。
        retryAt = nextCheckAt;
        log('牧场', `日常牧场巡查失败：${error.message}`, { module: 'ranch', event: 'ranch_automation', result: 'error' });
    }
}

module.exports = {
    run, getRoutineState, selectAnimal, requestMarketCheck, noteMarketVisit, noteBookReward, noteRanchFacilities,
    resetSchedule: () => {
        requestMarketCheck();
        nextCheckAt = 0;
        lastMarketRotation = null;
        lastMarketBalances.clear();
        marketDiscountCheckedAt = 0;
        friendRetryAt.clear();
        canBucketCooldowns.clear();
        shedCheckPending = true;
        nextBookCheckAt = 0;
        shedNotifyRevision++;
        retryAt = 0;
        resetCycle();
    },
};
