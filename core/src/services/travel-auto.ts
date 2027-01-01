/**
 * 宠物旅行自动化：自动领初始道具 + 自动领奖 + 自动出游。
 *
 * 设计约束（与项目里其它自动任务一致）：
 *   - 一轮串行、步间隔 800ms，整轮挂进 automation-lock 的同一把全局锁。
 *   - 初始道具（见面礼）没有「待领」状态字段，ClaimInitialItem 空请求且服务端幂等，
 *     进程内成功领一次后置位，后续轮次不再重复请求。
 *   - 只在服务端明确给出的状态上发写请求：status=1 才领结算、有 state=1 的信才领信、
 *     战令有可领档才领、没有任何狗在旅行（status=2 / dog.state=2）才出发。
 *   - 每次写完重读一次旅行状态，绝不用旧快照继续判断下一笔。
 *   - 单轮写入有上限、失败只记日志不重试同一笔；跳过原因按天去重，避免 10 分钟一轮刷满日志。
 *
 * 狗的「旅行加点」= TravelPetDog.speed（界面显示的「旅行加快 +X%」= speed/100），
 * 按降序依次选：遇到空闲狗直接出游，遇到守护中的狗先收回再让它出游，
 * 休息 / 旅行 / 疲劳的狗跳过继续看下一只。出发成功后守护位空着时，
 * 从剩下的空闲狗里按加点降序挑一只点看护。
 * 休息中的狗（state=3 或 restRemainingSec>0，界面有倒计时）一律不能出游。
 */
export {};

const { TRAVEL_ACTIVITY_BEGIN_SEC, TRAVEL_ACTIVITY_END_SEC, isTravelActivityActive } = require('../config/travel-activity-window');
const { normalizeTravelDogPriority } = require('../config/travel-dog-priority');
const { normalizeTravelFoodCount, normalizeTravelToyCount } = require('../config/travel-carry');
const { isTravelFeatureNotOpenError } = require('./activity-center/travel');
const {
    TRAVEL_FEATURE_LOCK_COOLDOWN_MS,
    travelLockDayKey,
    normalizeTravelFeatureLockState,
    hasTravelFeatureLock,
    hydrateRuntimeTravelFeatureLock,
    getRuntimeTravelFeatureLock,
    saveRuntimeTravelFeatureLock,
    clearRuntimeTravelFeatureLock,
} = require('./travel-lock-state');
const { runWithLedgerSource, runWithRequestClass } = require('../utils/request-context');
const { isGatewayHealthyForBusiness } = require('../utils/low-priority-gate');

const TRAVEL_CHECK_INTERVAL_MS = 10 * 60 * 1000;
/** 与节令 19 / 神秘商人 37 / 稀有商店 7 分钟的相位错开。 */
const TRAVEL_CHECK_PHASE_MS = 3 * 60 * 1000;
/** 首跑避开登录后 150s 的节令/密友首跑。 */
const TRAVEL_INITIAL_DELAY_MS = 170_000;
const STEP_SPACER_MS = 800;
const MAX_LETTER_CLAIMS_PER_TICK = 5;
/** 收件箱一轮最多收几件赠卡：收一件重读一次，收满就留到下一轮。 */
const MAX_CARD_CLAIMS_PER_TICK = 5;
/** 一轮最多主动邀请几个好友同游：避免一次把整个白名单打一遍撞网关限流。 */
const MAX_INVITES_PER_TICK = 3;
/**
 * 读同游名单前先静默 1.5s。
 * 自动化一轮里 GetTravelInfo / 领奖 / refresh 连发，名单紧跟其后必撞 1000032；
 * 让网关窗口先过去再串行读两个列表。
 */
const INVITE_READ_QUIET_MS = 1500;
/** 一轮最多领几个图鉴进度档位（档位一共 5 个，留有余量但不失控）。 */
const MAX_BOOK_PROGRESS_CLAIMS_PER_TICK = 5;
/** 一轮最多激活几件文创藏品（只做 0→1 激活，不做升星）。 */
const MAX_COLLECTION_ACTIVATIONS_PER_TICK = 6;
/** 一轮最多处理几档藏品评分奖励（一次领取打包所有达标档，这里只限制判断数量）。 */
const MAX_SCORE_REWARD_CLAIMS_PER_TICK = 10;
/**
 * 图鉴进度 / 藏品激活是「有就领一次、之后靠 claimed/star 去重」的低频动作，
 * 但读取快照本身要发 GetCardBook / GetCollections。避免每 10 分钟都打这两个接口，
 * 用进程内节流：距上次检查不足这个间隔就整块跳过（worker 传进程级对象）。
 */
const COLLECT_CHECK_INTERVAL_MS = 30 * 60 * 1000;
/** 宠物旅行功能未开启（code=1000026）后的冷却时间：同等级同日内不再每 10 分钟重复探测。 */
const FEATURE_LOCKED_COOLDOWN_MS = TRAVEL_FEATURE_LOCK_COOLDOWN_MS;

/** 食物商店货币 → 允许自动购买的开关。1001 金币 / 1002 点券 / 1004 钻石（ItemInfo 实测）。 */
const CURRENCY_SWITCH: Record<string, string> = {
    '1001': 'travel_auto_buy_allow_gold',
    '1002': 'travel_auto_buy_allow_coupon',
    '1004': 'travel_auto_buy_allow_diamond',
};
const CURRENCY_NAME_SWITCH: Record<string, string> = {
    '金币': 'travel_auto_buy_allow_gold',
    '点券': 'travel_auto_buy_allow_coupon',
    '钻石': 'travel_auto_buy_allow_diamond',
};

const TRAVEL_AUTOMATION_KEYS = [
    'travel_auto_claim_initial',
    'travel_auto_claim_letter',
    'travel_auto_claim_settle',
    'travel_auto_claim_pass',
    'travel_auto_claim_card',
    'travel_auto_claim_book_progress',
    'travel_auto_activate_collection',
] as const;

/**
 * 同游白名单：只认合法 uid，去重；传了 selfGid 时再剔除自己的 gid。
 *
 * 自己不可能邀请/接受自己：历史配置里可能残留自己的 gid（例如把自己勾进了白名单），
 * 剔除后空列表仍然按「谁都不处理」处理，不会被当成「全部好友」。
 *
 * **空列表一律当「谁都不处理」**，绝不能解释成「全部好友」——
 * 这两条一旦把空列表当全部，自动邀请就会给所有好友群发，属于不可挽回的操作。
 */
export function travelWhiteList(value: any, selfGid?: any): string[] {
    if (!Array.isArray(value)) return [];
    const self = selfGid == null ? '' : String(selfGid).trim();
    const out: string[] = [];
    for (const item of value) {
        const uid = String(item ?? '').trim();
        if (!/^[1-9]\d{4,19}$/.test(uid) || out.includes(uid)) continue;
        if (self && self !== '0' && uid === self) continue;
        out.push(uid);
    }
    return out;
}

/**
 * 当前账号自己的 gid：worker 通过 deps.getSelfGid 注入（登录后的网络层 userState.gid）。
 * 读不到（未登录 / 测试环境）返回空串，此时白名单不做「剔除自己」处理。
 */
function resolveSelfGid(deps: any): string {
    try {
        const gid = String(deps?.getSelfGid?.() ?? '').trim();
        return gid === '0' ? '' : gid;
    } catch {
        return '';
    }
}

/** 当前账号农场等级：用于功能未开启冷却期间检测账号是否升级，升级后立即恢复探测。 */
function resolveUserLevel(deps: any): number {
    try {
        const level = number(deps?.getUserLevel?.());
        return level > 0 ? level : 0;
    } catch {
        return 0;
    }
}

/**
 * 从「收到的同游邀请」里挑一封可接受的：白名单命中、行程序号有效（state > 0 的安全整数）、
 * 邀请码非空、且服务端给了有效时长（durationSec / durationMin 任一 > 0）。
 *
 * 关键：`TravelReceivedInvite.state`（field 1）**不是**「1=待处理」的枚举，而是邀请方的
 * 行程序号（实测 106，正好等于邀请方 TravelData.status）。它必须原样回填到
 * `PlaceItem.companion_flag`（field 5）—— 固定发 1 只对第 1 趟行程的邀请碰巧成立，
 * 其它行程服务端一律回 `1049018 当前邀请已失效`（2026-12-27 实网对照：邀请方
 * trip.status=106、收到的邀请 state=106，发 1 被拒）。参考 Phantom-MacArthur/qq-farm-bot-sl：
 * `number(row.state) > 0` 才选中，`companionTripNumber: number(companion.state)` 透传。
 *
 * 列表里还会残留已处理 / 已失效的邀请，或半截回包缺邀请码 / 时长；这些一律跳过。
 * 白名单为空一律返回 null（谁都不接）；uid 非法或不在白名单的行直接忽略。
 */
export function pickCompanionInvite(received: any, allow: any, selfGid?: any): { uid: string; inviteCode: string; nickname: string; companionTripNumber: number } | null {
    const allowed = travelWhiteList(allow, selfGid);
    if (!allowed.length || !Array.isArray(received)) return null;
    for (const row of received) {
        if (!row || typeof row !== 'object') continue;
        const uid = String((row as any).uid ?? '').trim();
        if (!/^[1-9]\d{4,19}$/.test(uid) || !allowed.includes(uid)) continue;
        const companionTripNumber = number((row as any).state);
        if (!Number.isSafeInteger(companionTripNumber) || companionTripNumber < 1) continue;
        const inviteCode = String((row as any).inviteCode ?? '').trim();
        if (!inviteCode) continue;
        const durationSec = number((row as any).durationSec);
        const durationMin = number((row as any).durationMin);
        if (!(durationSec > 0 || durationMin > 0)) continue;
        return {
            uid,
            inviteCode,
            nickname: String((row as any).nickname || uid),
            companionTripNumber,
        };
    }
    return null;
}

/**
 * 川蜀纪行窗口：未开始或已结束都不排程任何旅行写动作；开启总开关即运行整条流程。
 * 总开关只管「排程」；流程里的自动出发另由 travel_auto_start_trip 控制（默认开，关闭后只接受白名单同游邀请）。
 */
function isTravelAutomationEnabled(automation: any = {}, nowSec = Date.now() / 1000): boolean {
    if (!isTravelActivityActive(nowSec)) return false;
    return automation?.travel_auto_enabled === true;
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function number(value: any): number {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

/**
 * 是否已有旅行中：狗状态 state=2 是权威判据，行程剩余时间做兜底。
 * 不能用 trip.status 判——它是行程序号（第 1 次=1、第 2 次=2，领完结算=0），
 * 归家待结算时仍保留上一次的序号。settlePending 由服务层按结算单算好下发。
 */
function isTraveling(state: any): boolean {
    return (state?.dogs || []).some((dog: any) => dog?.busy === true || number(dog?.state) === 2)
        || number(state?.trip?.remainingSec) > 0;
}

/**
 * 宠物犬排序：先按用户配置的出行优先顺序（travel_auto_dog_priority，越靠前越优先），
 * 未列入或未配置时保持默认规则：旅行加点降序（同分按 id 降序，与配置表里越靠后的狗越高级一致）。
 */
export function rankTravelDogs(dogs: any[], priority: unknown = []): any[] {
    const order = normalizeTravelDogPriority(priority);
    const ranks = new Map(order.map((id, index) => [id, index]));
    const rankOf = (dog: any) => ranks.has(String(dog?.id)) ? ranks.get(String(dog?.id))! : order.length;
    return (Array.isArray(dogs) ? dogs : [])
        .filter(dog => dog && dog.unlocked === true)
        .slice()
        .sort((a: any, b: any) =>
            rankOf(a) - rankOf(b)
            || number(b.speedBonus) - number(a.speedBonus)
            || number(b.speed) - number(a.speed)
            || number(b.id) - number(a.id));
}

/**
 * 能出游的狗：已解锁、状态空闲、不在休息倒计时、不疲劳、不在守护。
 * 休息判定同时看 state 与 restRemainingSec：服务端休息结束时间戳是权威值，
 * state 有可能先归 0 而倒计时还没走完（或反过来），两处任一命中都不出游。
 */
export function canTravel(dog: any): boolean {
    if (!dog || dog.unlocked !== true) return false;
    if (dog.busy === true || number(dog.state) === 2) return false;
    if (dog.resting === true || number(dog.state) === 3 || number(dog.restRemainingSec) > 0) return false;
    if (dog.fatigued === true || number(dog.state) === 4) return false;
    if (dog.guarding === true) return false;
    return number(dog.state) === 0;
}

/**
 * 能挑起看护位的狗：除出游狗之外、已解锁且不在守护/旅行/疲劳中。
 *
 * 休息中的狗**也算**：实网验证，休息剩余 182 分钟的狗发 DeployDog 服务端直接受理。
 * 「不能出游」不等于「不能看家」，早先把它排除会让「一只出游 + 一只休息」的号白丢守护位。
 */
export function canGuard(dog: any, tripDogId: string): boolean {
    if (!dog || dog.unlocked !== true || String(dog.id) === String(tripDogId)) return false;
    if (dog.guarding === true) return false;
    if (dog.busy === true || number(dog.state) === 2) return false;
    if (dog.fatigued === true || number(dog.state) === 4) return false;
    return true;
}

/**
 * 按旅行加点降序选出游狗：空闲的直接用；守护中但其余状态正常的先收回再出游；
 * 休息 / 旅行 / 疲劳的跳过继续往下找。
 *
 * 只看 ranked[0] 是否守护是不够的：高加点狗旅行回来在休息、次高加点狗在看护时，
 * 整轮会判「没有可出游的宠物犬」而一直不出发。
 */
export function pickTripDog(dogs: any[], allowGuardSwap = false, priority: unknown = []): { dog: any; needWithdraw: boolean } | null {
    for (const dog of rankTravelDogs(dogs, priority)) {
        if (canTravel(dog)) return { dog, needWithdraw: false };
        if (allowGuardSwap && dog.guarding === true && canTravel({ ...dog, guarding: false }))
            return { dog, needWithdraw: true };
    }
    return null;
}

/** 当前守护位上的狗 id：优先读服务层下发的 guardDogId，再用狗卡片上的 guarding 兜底。 */
export function guardDogIdOf(state: any): string {
    const id = String(state?.guardDogId ?? '');
    if (id && id !== '0') return id;
    const row = rankTravelDogs(state?.dogs).find((dog: any) => dog.guarding === true);
    return row ? String(row.id) : '';
}

/**
 * 实际携带的食物份数：用户配置 1~9 份，同时不能超过该食物自身的可携带上限（placeMax，缺省 9）。
 * 配置份数大于 placeMax 时按 placeMax 截断，避免发出服务端必拒的请求。
 */
export function travelFoodCountFor(food: any, automation: any = null): number {
    const configured = normalizeTravelFoodCount(automation?.travel_auto_food_count);
    const placeMax = Math.max(1, number(food?.placeMax) || number(food?.place_max) || 9);
    return Math.max(1, Math.min(placeMax, configured));
}

/**
 * 已解锁的高等级食物优先；库存足够配置份数时直接作为候选，
 * 库存不足时只在允许该货币购买、可补足差额时作为候选。
 */
export function pickTravelFood(state: any, automation: any): any | null {
    const foods = (state?.foods || [])
        .filter((food: any) => food && food.unlocked === true)
        .slice()
        .sort((a: any, b: any) =>
            number(b.level) - number(a.level)
            || number(b.unlockLevel) - number(a.unlockLevel)
            || number(b.rarity) - number(a.rarity)
            || number(b.id) - number(a.id));
    for (const food of foods) {
        const targetCount = travelFoodCountFor(food, automation);
        if (number(food.owned) >= targetCount) return { ...food, tripFoodCount: targetCount };
        if (automation?.travel_auto_buy_food !== true) continue;
        if (!food.shop?.goodsId) continue;
        const switchKey = CURRENCY_SWITCH[String(food.shop?.currency_id || '')]
            || CURRENCY_NAME_SWITCH[String(food.currency || '')];
        if (switchKey && automation[switchKey] === true) return { ...food, tripFoodCount: targetCount };
    }
    return null;
}

/**
 * 玩具只从有库存的里挑，优先稀有度高的；全没库存、或用户配置不带玩具（0 份）时返回 null。
 * 实际携带份数不超过食物份数（服务端规则）与玩具库存；优先选择库存足够目标份数的最高稀有度玩具，
 * 都不够时选库存最多的玩具（同库存按稀有度降序），尽量带满目标份数。
 */
export function pickTravelToy(state: any, automation: any = null, foodCount?: number): any | null {
    const want = normalizeTravelToyCount(automation?.travel_auto_toy_count);
    if (want <= 0) return null;
    const eligible = (state?.toys || [])
        .filter((toy: any) => toy && number(toy.count) > 0)
        .slice()
        .sort((a: any, b: any) => number(b.rarity) - number(a.rarity) || number(b.id) - number(a.id));
    if (!eligible.length) return null;
    const maxByFood = Math.max(1, number(foodCount) || normalizeTravelFoodCount(automation?.travel_auto_food_count));
    const target = Math.min(want, maxByFood);
    const enough = eligible.find((toy: any) => number(toy.count) >= target);
    const chosen = enough || eligible.slice().sort((a: any, b: any) =>
        number(b.count) - number(a.count) || number(b.rarity) - number(a.rarity) || number(b.id) - number(a.id))[0];
    const tripToyCount = Math.min(target, number(chosen.count));
    return tripToyCount > 0 ? { ...chosen, tripToyCount } : null;
}

/** 一轮自动化；依赖全部注入，便于单测且不直接绑定 worker。 */
async function runTravelAutomation(automation: any, deps: any): Promise<any> {
    const {
        getTravelActivity,
        getTravelPass,
        claimTravelInitialItem,
        claimTravelLetter,
        claimTravelSettle,
        claimTravelPass,
        buyTravelFood,
        placeTravelItem,
        withdrawTravelDog,
        deployTravelDog,
        getTravelCardInbox,
        claimTravelCardGift,
        getBookProgress,
        claimBookProgressReward,
        getCollectionActivationCandidates,
        activateCollection,
        getScoreRewardCandidates,
        claimCollectionRewards,
        // 图鉴/藏品低频检查的进程级时间戳对象（worker 传），失败/无变化时也按间隔推进。
        collectCheckState,
        getTravelInvites,
        sendTravelInvite,
        getServerTimeSec,
        log,
        // 初始道具幂等且无「待领」状态字段，用一个跨轮持有的标记只在进程内成功领一次，
        // 避免每 10 分钟多发一个空请求；失败不置位，下一轮重试。worker 传进程级对象。
        initialClaimState,
        // 功能未开启（code=1000026）的进程级冷却与按天去重日志状态。
        featureLockedState,
        // 可选持久化存储（load/save/clear），用于跨进程重启与手工刷新同步锁定态。
        featureLockStore,
        sleep: pause = sleep,
    } = deps;

    const currentNowMs = () => {
        const sec = number(getServerTimeSec?.());
        return sec > 0 ? sec * 1000 : Date.now();
    };
    const todayKey = () => travelLockDayKey(currentNowMs());
    const skipLogged = new Map<string, string>();
    // 自己的 gid：白名单里若残留自己（历史勾选 / 别的账号的配置），邀请与接受都一律忽略。
    const selfGid = resolveSelfGid(deps);
    const tlog = (message: string, result: string, meta: any = {}) => {
        log('活动', message, { module: 'activity', event: '宠物旅行自动', result, ...meta });
    };
    const skip = (key: string, message: string, meta: any = {}) => {
        const day = todayKey();
        if (skipLogged.get(key) === day) return;
        skipLogged.set(key, day);
        tlog(message, 'skip', { action: key, ...meta });
    };
    const summary: any = {
        initial: 0, letters: 0, settle: 0, pass: 0, cards: 0, accepted: 0, invited: 0,
        bought: 0, trip: 0, guard: 0, bookProgress: 0, collections: 0, collectionScore: 0, errors: 0,
    };
    const run = async (title: string, action: string, fn: () => Promise<any>) => {
        try {
            return await fn();
        } catch (error: any) {
            summary.errors++;
            tlog(`${title}失败: ${error?.message || error}`, 'error', { action });
            return null;
        }
    };

    if (!isTravelAutomationEnabled(automation)) {
        skip('disabled', '宠物旅行自动化开关未开启，跳过本轮');
        return { ...summary, skipped: true, reason: 'disabled' };
    }

    const syncLockToMemory = (next: { loggedDay: string; lockedUntilMs: number; lockedLevel: number }) => {
        if (!featureLockedState) return;
        featureLockedState.loggedDay = next.loggedDay;
        featureLockedState.lockedUntilMs = next.lockedUntilMs;
        featureLockedState.lockedLevel = next.lockedLevel;
    };
    let loadedLock: { loggedDay: string; lockedUntilMs: number; lockedLevel: number } | null = null;
    if (typeof featureLockStore?.load === 'function') {
        try {
            loadedLock = normalizeTravelFeatureLockState(featureLockStore.load());
            syncLockToMemory(loadedLock);
        } catch {
            loadedLock = null;
        }
    }
    const activeLock = loadedLock || (featureLockedState ? normalizeTravelFeatureLockState(featureLockedState) : null);

    const nowMs = currentNowMs();
    const day = todayKey();
    const currentLevel = resolveUserLevel(deps);
    if (activeLock && number(activeLock.lockedUntilMs) > nowMs) {
        const lockedDay = String(activeLock.loggedDay || '');
        const lockedLevel = number(activeLock.lockedLevel);
        const levelIncreased = currentLevel > 0 && lockedLevel > 0 && currentLevel > lockedLevel;
        if (!levelIncreased && (!lockedDay || lockedDay === day)) {
            return { ...summary, skipped: true, reason: 'feature-locked' };
        }
    }

    // 提前快照探测前的 loggedDay，避免 getTravelActivity 内部先写入持久化导致首次命中吞掉 skip 日志。
    const prevLoggedDay = String(activeLock?.loggedDay || featureLockedState?.loggedDay || '');
    let state: any;
    try {
        state = await getTravelActivity();
    } catch (error: any) {
        if (isTravelFeatureNotOpenError(error)) {
            const alreadyLoggedToday = prevLoggedDay === day;
            const nextLock = {
                loggedDay: day,
                lockedUntilMs: nowMs + FEATURE_LOCKED_COOLDOWN_MS,
                lockedLevel: currentLevel,
            };
            syncLockToMemory(nextLock);
            if (typeof featureLockStore?.save === 'function') {
                try { featureLockStore.save(nextLock); } catch { /* ignore */ }
            }
            if (!alreadyLoggedToday) {
                tlog('宠物旅行功能未开启（code=1000026），跳过本轮自动化（今日不再重复提示，升级或冷却后自动重检）', 'skip', {
                    action: 'feature-locked',
                    code: 1000026,
                    ...(currentLevel > 0 ? { level: currentLevel } : {}),
                });
            }
            return { ...summary, skipped: true, reason: 'feature-locked' };
        }
        tlog(`旅行状态读取失败: ${error?.message || error}`, 'error', { action: 'read-state' });
        return { skipped: true, reason: 'read-failed', ...summary, errors: 1 };
    }
    if ((activeLock && hasTravelFeatureLock(activeLock))
        || (featureLockedState && (featureLockedState.lockedUntilMs || featureLockedState.loggedDay))) {
        syncLockToMemory({ loggedDay: '', lockedUntilMs: 0, lockedLevel: 0 });
        if (typeof featureLockStore?.clear === 'function') {
            try { featureLockStore.clear(); } catch { /* ignore */ }
        }
    }
    const refresh = async () => {
        state = await getTravelActivity();
        return state;
    };

    /**
     * 邀请窗口期内，把「读同游名单」提到本轮最前面。
     *
     * 原来这个读名单排在领信 / 结算 / 战令 / 赠卡 / 多次 refresh 之后，
     * 网关对同一账号的紧邻请求限流（1000032），名单几乎必读降级，
     * 于是 degraded=true → 本轮不邀请。现在只要在窗口内，刚读到状态就先静默
     * 1.5s 再串行读两个列表，后面步骤复用这份快照，不再重复打名单接口。
     * 还没出发（没有窗口）的号不预读，避免每轮白 send 两个 RPC。
     */
    const inviteAllowedUids = automation.travel_auto_invite === true && getTravelInvites && sendTravelInvite
        ? travelWhiteList(automation.travel_auto_invite_uids, selfGid)
        : [];
    const readInvitesWithQuiet = async (label: string) => {
        await pause(INVITE_READ_QUIET_MS);
        return await run(label, 'read-invites', () => getTravelInvites());
    };
    let earlyInvites: any = null;
    let earlyInvitesRead = false;
    if (inviteAllowedUids.length && isTraveling(state) && state?.invites?.inviteOpen === true) {
        earlyInvitesRead = true;
        earlyInvites = await readInvitesWithQuiet('读取同游名单（窗口期内提前）');
    }

    // 0) 领出行初始道具（见面礼）：ClaimInitialItem 空请求、服务端幂等。
    //    服务端若在 TravelData.field 10 下发了 pending 标记就以它为准（true=待领）；
    //    没有这一层（老回包 / 已领过整段不下发）时回退到「本进程成功领一次」的标记。
    if (automation.travel_auto_claim_initial === true && claimTravelInitialItem) {
        const starterPending = state?.trip?.starterPending === true || state?.starterPending === true;
        const starterKnown = state?.trip?.starterKnown === true || state?.starterKnown === true;
        if (starterKnown && !starterPending) {
            skip('initial-claimed', '服务端已标记初始行囊领取完毕，跳过');
        } else if (!starterKnown && initialClaimState?.done === true) {
            skip('initial-done', '出行初始道具本进程已领取，跳过');
        } else {
            const result = await run('领取初始道具', 'claim-initial', () => claimTravelInitialItem());
            if (result) {
                // 1049017「已领取」也是终态：服务层转成 alreadyClaimed 返回，
                // 同样置位进程标记，下一轮不再发这个幂等空请求（日志里曾每轮重复上百次）。
                if (initialClaimState) initialClaimState.done = true;
                if (result.alreadyClaimed === true) {
                    skip('initial-already-claimed', '出行初始道具服务端已领取，跳过');
                } else {
                    summary.initial++;
                    tlog('已领取出行初始道具（见面礼）', 'success', { action: 'claim-initial' });
                    await pause(STEP_SPACER_MS);
                    try { await refresh(); }
                    catch (error: any) {
                        summary.errors++;
                        tlog(`领取初始道具后刷新状态失败: ${error?.message || error}`, 'error', { action: 'refresh' });
                    }
                }
            }
        }
    }

    // 1) 领宠物寄回的信：ClaimLetter 请求固定 {letter_state:1}，一封一领，领完重读。
    if (automation.travel_auto_claim_letter === true) {
        for (let i = 0; i < MAX_LETTER_CLAIMS_PER_TICK; i++) {
            const pending = (state?.letters || []).filter((letter: any) => number(letter?.state) === 1);
            if (!pending.length) {
                if (i === 0) skip('no-letter', '当前没有待领取的宠物来信');
                break;
            }
            const result = await run('领取信件奖励', 'claim-letter', () => claimTravelLetter());
            if (!result) break;
            const rewards = (result.rewards || []).map((item: any) => `${item.id}×${item.count}`).join('、');
            summary.letters++;
            tlog(`已领取宠物来信${rewards ? `，获得 ${rewards}` : ''}`, 'success', { action: 'claim-letter' });
            await pause(STEP_SPACER_MS);
            try { await refresh(); }
            catch (error: any) {
                summary.errors++;
                tlog(`领信后刷新状态失败: ${error?.message || error}，本轮剩余领取留到下一轮`, 'error', { action: 'refresh' });
                return { skipped: true, reason: 'refresh-failed', ...summary };
            }
        }
    }

    // 本轮已经处理过结算（领成功 / 服务端说已领过），后面不再用同一份状态把出发卡死。
    let settleClearedThisTick = false;

    // 2) 领游历结算（游历日记那次旅行的奖励）：服务端按结算单算出 settlePending。
    //    本次旅行还在路上时 settle 是空的，绝不会误发 ClaimSettle。
    if (automation.travel_auto_claim_settle === true) {
        if (state?.settlePending === true || state?.trip?.settlePending === true) {
            const result = await run('领取游历结算', 'claim-settle', () => claimTravelSettle());
            if (result) {
                if (result.alreadyClaimed === true) {
                    tlog('游历结算服务端已领取，刷新状态后继续出发', 'skip', { action: 'settle-already-claimed' });
                } else {
                    summary.settle++;
                    tlog('已领取游历结算（基础 / 随机 / 事件 / 剩余道具奖励）', 'success', { action: 'claim-settle' });
                }
                settleClearedThisTick = true;
                await pause(STEP_SPACER_MS);
                try { await refresh(); }
                catch (error: any) {
                    summary.errors++;
                    tlog(`结算后刷新状态失败: ${error?.message || error}，本轮不再出发`, 'error', { action: 'refresh' });
                    return { skipped: true, reason: 'refresh-failed', ...summary };
                }
            }
        } else {
            skip('no-settle', '当前没有待领取的游历结算');
        }
    }

    // 3) 领川蜀纪行战令：一次 Operate 76 领掉所有可领档位。
    if (automation.travel_auto_claim_pass === true) {
        const pass = await run('读取川蜀纪行战令', 'read-pass', () => getTravelPass());
        if (pass?.claimable?.length) {
            const result = await run('领取川蜀纪行战令', 'claim-pass', () => claimTravelPass());
            if (result) {
                summary.pass++;
                const count = (result.claimed || []).length || (result.rewards || []).length;
                tlog(`已领取川蜀纪行奖励（${count} 份）`, 'success', { action: 'claim-pass' });
                await pause(STEP_SPACER_MS);
            }
        } else if (pass) {
            skip('no-pass', '川蜀纪行当前没有可领取的战令档位');
        }
    }

    // 4) 收好友赠来的明信片：收件箱 kind=1 是赠卡（kind=2 是求卡，要手工决定送不送）。
    //    一件一收、收完重读，重复卡由服务端折成碎片（道具 1010）一并进背包。
    if (automation.travel_auto_claim_card === true && getTravelCardInbox && claimTravelCardGift) {
        for (let i = 0; i < MAX_CARD_CLAIMS_PER_TICK; i++) {
            const read = await run('读取明信片收件箱', 'read-card-inbox', () => getTravelCardInbox());
            const inbox = Array.isArray(read) ? read : (read?.messages || []);
            const gifts = inbox.filter((row: any) => number(row?.kind) === 1 && String(row?.message || ''));
            if (!gifts.length) {
                if (i === 0) skip('no-card-gift', '明信片收件箱没有待收取的赠卡');
                break;
            }
            const target = gifts[0];
            const result = await run('收取好友赠卡', 'claim-card-gift', () => claimTravelCardGift(target.message));
            if (!result) break;
            summary.cards++;
            tlog(`已收取「${target.nickname || target.uid}」赠送的明信片${result.name ? `「${result.name}」` : ''}${result.fragments ? '（重复卡已折成碎片）' : ''}`, 'success', {
                action: 'claim-card-gift', uid: String(target.uid || ''), cardId: String(result.cardId || target.cardId || ''),
            });
            await pause(STEP_SPACER_MS);
        }
    }

    // 4.5) 图鉴进度自动领取 + 文创藏品自动激活 + 藏品评分奖励自动领取（低频区块，共用一次节流）。
    //      这三类都是「有就做一次、之后靠服务端 claimed/star 去重」的动作，
    //      但读快照本身要发 GetCardBook / GetCollections，故按进程级时间戳节流，
    //      避免每 10 分钟都打这两个只读接口（网关限流主因）。
    const wantBookClaim = automation.travel_auto_claim_book_progress === true && getBookProgress && claimBookProgressReward;
    const wantCollectionActivate = automation.travel_auto_activate_collection === true && getCollectionActivationCandidates && activateCollection;
    const wantScoreReward = automation.travel_auto_claim_collection_score === true && getScoreRewardCandidates && claimCollectionRewards;
    if (wantBookClaim || wantCollectionActivate || wantScoreReward) {
        const nowMs = Date.now();
        const lastCheck = number(collectCheckState?.lastAt);
        if (collectCheckState && nowMs - lastCheck < COLLECT_CHECK_INTERVAL_MS) {
            skip('collect-throttled', '图鉴进度/藏品激活/评分奖励距上次检查不足 30 分钟，跳过本轮');
        } else {
            // 推进时间戳：即便本轮读失败也按间隔前进，避免异常时每轮都重试打接口。
            if (collectCheckState) collectCheckState.lastAt = nowMs;

            if (wantBookClaim) {
                const progress = await run('读取图鉴进度', 'read-book-progress', () => getBookProgress());
                const claimable = (progress?.claimable || [])
                    .map((target: any) => Number(target))
                    .filter((target: number) => Number.isFinite(target) && target > 0)
                    .slice(0, MAX_BOOK_PROGRESS_CLAIMS_PER_TICK);
                if (!claimable.length) {
                    skip('no-book-progress', `图鉴进度已收集 ${number(progress?.owned)} 种，暂无达标未领的档位`);
                } else {
                    for (const target of claimable) {
                        const result = await run(`领取图鉴进度档位 ${target}`, 'claim-book-progress', () => claimBookProgressReward(target));
                        if (!result) break;
                        summary.bookProgress++;
                        const rewardText = (result.items || []).map((item: any) => `${item.name || item.id}×${item.count}`).join('、');
                        tlog(`已领取图鉴进度档位 ${target}${rewardText ? `（${rewardText}）` : ''}${result.alreadyClaimed ? '（服务端已领）' : ''}`, 'success', {
                            action: 'claim-book-progress', target,
                        });
                        await pause(STEP_SPACER_MS);
                    }
                }
            }

            if (wantCollectionActivate) {
                const candidates = await run('读取文创藏品激活候选', 'read-collection-candidates', () => getCollectionActivationCandidates());
                const list = (candidates || []).slice(0, MAX_COLLECTION_ACTIVATIONS_PER_TICK);
                if (!list.length) {
                    skip('no-collection-activate', '文创藏品暂无收集到且未激活的');
                } else {
                    for (const item of list) {
                        const result = await run(`激活文创藏品「${item.name || item.id}」`, 'activate-collection', () => activateCollection({
                            collectionId: item.id,
                            expectedStarLevel: 0,
                            expectedCosts: item.expectedCosts,
                        }));
                        if (!result) break;
                        summary.collections++;
                        tlog(`已激活文创藏品「${item.name || item.id}」`, 'success', {
                            action: 'activate-collection', collectionId: String(item.id),
                        });
                        await pause(STEP_SPACER_MS);
                    }
                }
            }

            if (wantScoreReward) {
                // 放在藏品激活之后读候选：激活会提升总评分，这里能拿到最新快照（getCollectionsSnapshot 每次重新读）。
                const candidates = await run('读取藏品评分奖励候选', 'read-score-reward', () => getScoreRewardCandidates());
                const list = (candidates || []).slice(0, MAX_SCORE_REWARD_CLAIMS_PER_TICK);
                if (!list.length) {
                    skip('no-score-reward', '藏品评分奖励暂无达标未领的档位');
                } else {
                    const scores = list.map((row: any) => number(row.score)).join('/');
                    const result = await run('领取藏品评分奖励', 'claim-score-reward', () => claimCollectionRewards());
                    if (!result || result.skipped) {
                        // 服务端回读发现没有可领的（并发/已领），视为本轮无事，不报错。
                        if (result?.skipped) skip('score-reward-skipped', '藏品评分奖励领取时服务端已无可领档位');
                    } else {
                        summary.collectionScore++;
                        const rewardText = (result.rewards || []).map((item: any) => `${item.name || item.id}×${item.count}`).join('、');
                        tlog(`已领取藏品评分奖励（达标档位 ${scores} 分）${rewardText ? `：${rewardText}` : ''}`, 'success', {
                            action: 'claim-score-reward', scores,
                        });
                        await pause(STEP_SPACER_MS);
                    }
                }
            }
        }
    }

    // 5) 自动接受同游邀请：只接受白名单里的好友。
    //    游戏没有独立的「接受」接口（TravelService.AcceptInvite 回 1020002 服务或方法不存在）：
    //    2026-12-11 抓包实证，接受方点接受后真正让同游成立的是 PlaceItem 携带
    //    {companion_uid, companion_flag=1, invite_code} 出发。所以这里只负责挑选邀请、
    //    把 uid + 邀请码交给出发步骤；真正「接受成功」以带同游参数的 PlaceItem 被受理为准。
    let companionInvite: { uid: string; inviteCode: string; nickname: string; companionTripNumber: number } | null = null;
    if (automation.travel_auto_accept_invite === true) {
        const allow = travelWhiteList(automation.travel_auto_accept_uids, selfGid);
        if (!allow.length) {
            skip('accept-no-list', '已开启自动接受同游邀请，但白名单为空（不会接受任何人）');
        } else if (isTraveling(state)) {
            skip('accept-traveling', '已有宠物犬在旅行中，不接受同游邀请');
        } else {
            const received = Array.isArray(state?.invites?.received) ? state.invites.received : [];
            const hit = pickCompanionInvite(received, allow, selfGid);
            if (!hit) {
                const mine = received.filter((row: any) => allow.includes(String(row?.uid ?? '').trim()));
                const noCode = mine.find((row: any) => number(row?.state) > 0 && !String(row?.inviteCode ?? '').trim());
                if (!mine.length) {
                    skip('accept-no-hit', '收到的邀请里没有白名单好友');
                } else if (noCode) {
                    skip('accept-no-code', `「${noCode.nickname || noCode.uid}」的同游邀请缺少邀请码，无法结伴出发`);
                } else {
                    skip('accept-invalid', '白名单好友的同游邀请状态异常（无有效行程序号 / 无有效时长），本轮不接受');
                }
            } else {
                companionInvite = {
                    uid: hit.uid,
                    inviteCode: hit.inviteCode,
                    nickname: hit.nickname,
                    companionTripNumber: hit.companionTripNumber,
                };
                tlog(`收到「${companionInvite.nickname}」的同游邀请，出发时携带邀请码结伴同行`, 'info', {
                    action: 'accept-invite', uid: companionInvite.uid, companionTripNumber: companionInvite.companionTripNumber,
                });
            }
        }
    }

    // 6) 自动出游：总开关控制整条流程是否排程；travel_auto_start_trip 控制是否「自己带行囊出发」（默认开）。
    //    关闭后不主动自己出游，只保留第 5 步选中的白名单同游邀请——companionInvite 存在时仍由
    //    startTrip 的同游分支带着邀请码出发；没有邀请就跳过（不选狗、不收回守护狗、不买食物）。
    //    「已在旅行中就跳过」是这里固有的业务逻辑。
    const traveling = isTraveling(state);
    const autoStartEnabled = automation.travel_auto_start_trip !== false;
    if (traveling) {
        const left = number(state?.trip?.remainingSec);
        skip('traveling', `已有宠物犬在旅行中${left > 0 ? `（剩余 ${Math.ceil(left / 60)} 分钟）` : ''}，跳过本次出发`);
    } else if (!settleClearedThisTick && (state?.settlePending === true || state?.trip?.settlePending === true)) {
        skip('settle-pending', '游历结算待领取，先结算再出发');
    } else if (!autoStartEnabled && !companionInvite) {
        skip('auto-start-off', '已关闭自动出发，只接受白名单同游邀请（本轮没有可接受的邀请）');
    } else {
        // 出发前不再单独 refresh：本轮开始已读过 state，中间的战令/赠卡/邀请检查都是只读，
        // 不会改变旅行状态；真正会改状态的写操作（领信/结算/接受邀请）后面各自刷新过了。
        // startTrip 里收回守护狗、买食物后仍会刷新确认，安全性不靠这次多余的全量读。
        if (isTraveling(state)) {
            skip('traveling', '已有宠物犬在旅行中，跳过本次出发');
        } else if (!settleClearedThisTick && (state?.settlePending === true || state?.trip?.settlePending === true)) {
            skip('settle-pending', '游历结算待领取，先结算再出发');
        } else if (state) {
            await startTrip(automation, deps, state, { summary, tlog, skip, run, pause, refresh: async () => {
                state = await refresh();
                return state;
            }, getState: () => state, companionInvite });
        }
    }

    // 7) 自动邀请同游：只邀请白名单里的好友，且只在出发后 60 分钟窗口内（TravelBase.invite_minutes）。
    //    以服务端邀请列表为准：state=1 才可邀请，pending=true 表示已发过、在等对方响应，不能重复发。
    if (automation.travel_auto_invite === true && sendTravelInvite) {
        const allow = inviteAllowedUids;
        if (!allow.length) {
            skip('invite-no-list', '已开启自动邀请同游，但白名单为空（不会邀请任何人）');
        } else if (!isTraveling(state)) {
            skip('invite-not-traveling', '当前没有宠物犬在旅行，暂无同游邀请窗口');
        } else if (companionInvite || number(state?.invites?.companionCount) > 0) {
            // 已有同行者：本轮刚接受别人的邀请，或本趟行程服务端已下发 companionCount > 0。
            // 只看本轮临时变量不够——上一轮结伴出发的人这轮会漏判，
            // 于是继续去读名单、撞网关限流，白报一条「本轮不邀请」。以服务端下发为准。
            skip('invite-joined', '本趟行程已有同行者，不再邀请其他人');
        } else if (state?.invites?.inviteOpen !== true) {
            skip('invite-closed', '同游邀请窗口未开启（出发已超过 60 分钟或已归来）');
        } else {
            const fresh = earlyInvitesRead ? earlyInvites : await readInvitesWithQuiet('读取同游名单');
            // 名单没读到 / 读取降级（网关 1000032）时一律不邀请：看不到 pending 就可能重复发。
            if (!fresh) {
                skip('invite-read-failed', '同游名单读取失败，本轮不邀请');
            } else if (fresh?.degraded === true) {
                skip('invite-degraded', '同游名单读取被网关限流，本轮不邀请以免重复发送');
            } else {
                const sent = fresh?.sent || [];
                const targets = allow
                    .map(uid => sent.find((row: any) => String(row?.uid || '') === uid))
                    .filter((row: any) => row
                        && number(row.state) === 1
                        && row.pending !== true
                        && String(row.uid || ''));
                if (!targets.length) {
                    skip('invite-no-candidate', '白名单好友当前都不可邀请（已同行 / 旅行中 / 疲劳中 / 已发过邀请等待响应）');
                } else {
                    for (const row of targets.slice(0, MAX_INVITES_PER_TICK)) {
                        const result = await run(`邀请「${row.nickname || row.uid}」同游`, 'send-invite', () => sendTravelInvite(row.uid));
                        if (!result) break;
                        summary.invited++;
                        tlog(`已邀请「${row.nickname || row.uid}」同游${result.note ? `（${result.note}）` : ''}`, 'success', {
                            action: 'send-invite', uid: String(row.uid || ''),
                        });
                        await pause(STEP_SPACER_MS);
                    }
                }
            }
        }
    }

    tlog(`宠物旅行自动化本轮结束：初始道具 ${summary.initial}、领信 ${summary.letters}、结算 ${summary.settle}、战令 ${summary.pass}、赠卡 ${summary.cards}、图鉴档位 ${summary.bookProgress}、藏品激活 ${summary.collections}、接受邀请 ${summary.accepted}、邀请同游 ${summary.invited}、购买 ${summary.bought}、出发 ${summary.trip}、换岗 ${summary.guard}、异常 ${summary.errors}`,
        summary.errors ? 'error' : 'ok', summary);
    return { skipped: false, ...summary };
}

/**
 * 出发这一步：按加点降序选狗（遇到守护中的狗先收回）→ 选高等级食物（缺货则按货币开关买）
 * → 选有库存的玩具 → PlaceItem → 守护位空着时补一只空闲狗看护。
 * 任何一步读不到确认状态就停，不拿旧快照继续发写请求。
 */
async function startTrip(automation: any, deps: any, initialState: any, ctx: any): Promise<void> {
    const { summary, tlog, skip, run, pause, refresh, getState, companionInvite } = ctx;
    // 「自动出发」（自己带行囊出游）由 travel_auto_start_trip 控制（默认开，只有显式 false 才关闭）。
    // 关闭后只保留对白名单同游邀请的接受：companionInvite 存在时照常走下面的同游分支；
    // 没有邀请就直接返回——不选狗、不收回守护狗、不买食物、不补看护。
    if (!companionInvite && automation?.travel_auto_start_trip === false) {
        skip('auto-start-off', '已关闭自动出发，只接受白名单同游邀请（本轮没有可接受的邀请）');
        return;
    }
    let state = initialState;
    const allowGuardSwap = automation.travel_auto_guard_swap === true;
    const dogPriority = normalizeTravelDogPriority(automation.travel_auto_dog_priority);
    /** WithdrawDog 回包已确认收回、但状态快照仍带着守护标记的狗 id。 */
    let clearedGuardId = '';
    const effectiveDogs = (s: any): any[] => {
        const dogs = Array.isArray(s?.dogs) ? s.dogs : [];
        return clearedGuardId
            ? dogs.map((row: any) => String(row.id) === clearedGuardId ? { ...row, guarding: false } : row)
            : dogs;
    };
    const guardPresent = (s: any): boolean => {
        const id = guardDogIdOf(s);
        return Boolean(id && id !== clearedGuardId);
    };
    /** 本轮真正收回过的守护犬 id（空 = 没动守护位） */
    let withdrawnDogId = '';

    /** 不可出游原因（休息 + 守护会同时成立，日志要并列显示，便于定位「一直没出游」）。 */
    const describeDog = (row: any): string => {
        const name = row?.name || row?.id;
        const guardTag = row?.guarding === true ? '（在看守）' : '';
        if (row?.busy === true || number(row?.state) === 2) return `${name} 旅行中`;
        if (row?.resting === true || number(row?.state) === 3 || number(row?.restRemainingSec) > 0)
            return `${name} 休息剩余 ${Math.ceil(number(row?.restRemainingSec) / 60)} 分钟${guardTag}`;
        if (row?.fatigued === true || number(row?.state) === 4) return `${name} 疲劳中`;
        if (row?.guarding === true) return `${name} 守护中`;
        return `${name} 状态 ${number(row?.state)}`;
    };

    let pick = pickTripDog(effectiveDogs(state), allowGuardSwap, dogPriority);
    if (pick?.needWithdraw) {
        const target = pick.dog;
        const result = await run('收回守护中的宠物犬', 'withdraw-guard', () => deps.withdrawTravelDog());
        if (!result) return;
        tlog(`已收回守护中的「${target.name || target.id}」，按旅行加点重新选狗`, 'success', { action: 'withdraw-guard', dogId: target.id });
        await pause(STEP_SPACER_MS);
        try { state = await refresh(); }
        catch (error: any) {
            summary.errors++;
            tlog(`收回后刷新状态失败: ${error?.message || error}，本轮不出发`, 'error', { action: 'refresh' });
            return;
        }
        // 守护位走独立接口，偶尔仍带回刚收回的那只：以 WithdrawDog 回包为准清掉本地守护标记，
        // 避免「收回成功却整轮判成没有可出游的狗」。
        const withdrawnId = String(result.dogId || target.id);
        withdrawnDogId = withdrawnId;
        if (guardDogIdOf(state) === withdrawnId) clearedGuardId = withdrawnId;
        // 收回只解除守护占用，不动休息倒计时：必须用收回后的新快照整轮重扫。
        pick = pickTripDog(effectiveDogs(state), false, dogPriority);
    }
    if (!pick) {
        // 收回过守护狗却没能出发：不能因为这次换岗就把农场的看守位弄空。
        if (withdrawnDogId && !guardPresent(state)) {
            const row = rankTravelDogs(effectiveDogs(state)).find((item: any) => String(item.id) === String(withdrawnDogId));
            const restored = await run('恢复守护位', 'restore-guard', () => deps.deployTravelDog(withdrawnDogId));
            if (restored)
                tlog(`本轮没找到能出游的狗，已让「${row?.name || withdrawnDogId}」恢复看护`, 'info', {
                    action: 'restore-guard', dogId: withdrawnDogId,
                });
        }
        const ranked = rankTravelDogs(effectiveDogs(state));
        const guarding = ranked.filter((row: any) => row?.guarding === true);
        let reason = ranked.length
            ? `没有可出游的宠物犬（${ranked.map(describeDog).join('、')}）`
            : '没有可出游的宠物犬（都在旅行、守护或未解锁）';
        if (guarding.length && !allowGuardSwap)
            reason += `；${guarding.map((row: any) => row.name || row.id).join('、')} 在守护中，开启「看护换岗」后可召回出游`;
        skip('no-dog', reason);
        return;
    }
    const dog = pick.dog;

    /** 出发成功后只要守护位空着就补看护：不再要求「本轮召回过」，也不重复覆盖已有守护狗。 */
    const deployGuardAfterTrip = async () => {
        if (!allowGuardSwap) return;
        await pause(STEP_SPACER_MS);
        try { state = await refresh(); }
        catch (error: any) {
            summary.errors++;
            tlog(`出发后刷新状态失败: ${error?.message || error}，本轮不换岗`, 'error', { action: 'refresh' });
            return;
        }
        const after = getState() || state;
        if (guardPresent(after)) {
            skip('guard-exists', '出发后已有宠物犬在看护，无需换岗');
            return;
        }
        const guard = rankTravelDogs(effectiveDogs(after), dogPriority)
            .find((row: any) => canGuard(row, dog.id));
        if (!guard) {
            skip('no-guard', '出发后没有可看护的宠物犬（其它狗都在旅行或疲劳中，或只有这一只）');
            return;
        }
        const deployed = await run('启用另一条宠物犬看护', 'deploy-guard', () => deps.deployTravelDog(guard.id));
        if (!deployed) return;
        summary.guard++;
        tlog(`已让「${guard.name || guard.id}」接替看护`, 'success', { action: 'deploy-guard', dogId: guard.id });
    };

    // 同游邀请的「接受」就是带着邀请人 uid + 行程序号 + 邀请码出发（PlaceItem field 4/5/6）。
    // field 5 必须是收到的邀请里的 state（邀请方行程序号，如实测 106），不是固定 1；单人恒 0。
    // 被邀请方不需要选食物和玩具：行囊由邀请方提供，只选狗；请求里也不发 food/toy。
    const companionUid = companionInvite?.uid || '';
    const inviteCode = companionInvite?.inviteCode || '';
    if (companionUid) {
        const placeAction = 'accept-invite';
        const trip = await run(`接受「${companionInvite.nickname}」的同游邀请并出发`, placeAction, () => deps.placeTravelItem({
            foodId: '',
            toyId: '',
            dogId: dog.id,
            foodCount: 0,
            toyCount: 0,
            companionUid,
            inviteCode,
            companionTripNumber: companionInvite.companionTripNumber,
        }));
        if (!trip) return;
        summary.trip++;
        // 只有回包 companions 里确实出现邀请人 uid 才算「接受并结伴成功」；
        // 宠物已出发但回包没确认同行（companionConfirmed !== true）时只记出发，不计 accepted。
        const companionConfirmed = trip.companionConfirmed === true;
        if (companionConfirmed) summary.accepted++;
        // autoSettled：出发撞 1049003 时服务层已自动补领上一趟结算并重发成功。
        if (trip.autoSettled)
            tlog('出发前发现上一趟游历结算未领，已自动领取并重新出发', 'success', { action: 'auto-settle', dogId: dog.id });
        const carry = `「${dog.name || dog.id}」（不带行囊，食物与玩具由「${companionInvite.nickname}」提供）`;
        if (companionConfirmed) {
            tlog(`已接受「${companionInvite.nickname}」的同游邀请并结伴出发：${carry}`, 'success', {
                action: 'accept-invite', uid: companionInvite.uid, dogId: dog.id,
            });
        } else {
            tlog(`宠物已出发，但服务端回包未确认与「${companionInvite.nickname}」同行，本次不计为接受成功：${carry}`, 'skip', {
                action: 'accept-invite', uid: companionInvite.uid, dogId: dog.id,
            });
        }
        await deployGuardAfterTrip();
        return;
    }

    // 食物：已解锁的高等级优先；份数取用户配置（默认 1 份，不超过该食物 placeMax）。
    // 库存不足目标份数时按允许货币补足差额，买完重读确认到账。
    let food = pickTravelFood(state, automation);
    if (!food) {
        skip('no-food', '没有已解锁且可购买（货币开关允许）的行囊食物，跳过出发');
        return;
    }
    const foodCount = number(food.tripFoodCount) || travelFoodCountFor(food, automation);
    if (number(food.owned) < foodCount) {
        if (automation.travel_auto_buy_food !== true || !food.shop?.goodsId) {
            skip('no-food', '高等级食物库存不足目标份数且不允许自动购买，跳过出发');
            return;
        }
        const missing = foodCount - number(food.owned);
        const bought = await run(`购买「${food.name || food.id}」`, 'buy-food', () => deps.buyTravelFood(food.shop.goodsId, missing));
        if (!bought) return;
        summary.bought++;
        tlog(`已购买「${food.name || food.id}」×${missing}（${food.currency || food.shop?.currency_id || ''} ${number(food.price) * missing}）`, 'success', { action: 'buy-food', goodsId: food.shop.goodsId, count: missing });
        await pause(STEP_SPACER_MS);
        try { state = await refresh(); }
        catch (error: any) {
            summary.errors++;
            tlog(`购买后刷新状态失败: ${error?.message || error}，本轮不出发`, 'error', { action: 'refresh' });
            return;
        }
        const fresh = (state?.foods || []).find((row: any) => String(row.id) === String(food.id));
        if (!fresh || number(fresh.owned) < foodCount) {
            summary.errors++;
            tlog(`购买后「${food.name || food.id}」库存未达到 ${foodCount} 份，本轮不出发`, 'error', { action: 'buy-food' });
            return;
        }
        food = fresh;
        // 买完可能同时改了狗/玩具状态（服务端回包是全量状态），重新按加点确认出游狗。
        if (!rankTravelDogs(effectiveDogs(state), dogPriority).some((row: any) => String(row.id) === String(dog.id) && canTravel(row))) {
            skip('dog-state-changed', '购买后宠物犬状态变化，本轮不出发，下一轮重新选狗');
            return;
        }
    }

    // 玩具：用户配置份数（默认 1 份，0 表示不带），实际不超过食物份数与库存。
    const toy = pickTravelToy(state, automation, foodCount);
    const toyCount = toy ? number(toy.tripToyCount) || 1 : 0;
    const placeAction = 'place-item';
    const trip = await run('自动出发', placeAction, () => deps.placeTravelItem({
        foodId: food.id,
        // 玩具没库存就不带：服务层会把空 toyId 变成省略的 toy 子消息。
        toyId: toy ? toy.id : '',
        dogId: dog.id,
        foodCount,
        toyCount,
    }));
    if (!trip) return;
    summary.trip++;
    // autoSettled：出发撞 1049003 时服务层已自动补领上一趟结算并重发成功。
    if (trip.autoSettled)
        tlog('出发前发现上一趟游历结算未领，已自动领取并重新出发', 'success', { action: 'auto-settle', dogId: dog.id });
    const toyNote = toy ? ` + 「${toy.name || toy.id}」×${toyCount}` : '（不带玩具）';
    tlog(`已出发：「${dog.name || dog.id}」带「${food.name || food.id}」×${foodCount}${toyNote}`, 'success', {
        action: 'place-item', dogId: dog.id, foodId: food.id, toyId: toy ? toy.id : '', foodCount, toyCount,
    });
    await deployGuardAfterTrip();
}

let travelAutomation: any = null;
let lastIntervalMs = 0;
/** 进程级初始道具领取标记：成功一次后本进程不再重复请求（服务端本身幂等）。 */
const initialClaimState = { done: false };
/** 图鉴进度/藏品激活低频检查的进程级时间戳，避免每轮都打 GetCardBook / GetCollections。 */
const collectCheckState = { lastAt: 0 };
/** 功能未开启（code=1000026）的进程级冷却与按天去重状态。 */
const featureLockedState = { loggedDay: '', lockedUntilMs: 0, lockedLevel: 0 };

function resolveCurrentTravelLockIdentity(): { accountId: string; gid: any } {
    let gid: any = '';
    try {
        gid = require('../utils/network').getUserState?.()?.gid;
    } catch {
        gid = '';
    }
    return {
        accountId: process.env.FARM_ACCOUNT_ID || '',
        gid,
    };
}

/** 登录后按当前账号从本地恢复功能未开启冷却态，避免重启/重登后首轮重复探测。 */
function hydrateTravelFeatureLockState(identity?: any, options?: { filePath?: string }): { loggedDay: string; lockedUntilMs: number; lockedLevel: number } {
    const loaded = hydrateRuntimeTravelFeatureLock(identity ?? resolveCurrentTravelLockIdentity(), options);
    featureLockedState.loggedDay = loaded.loggedDay;
    featureLockedState.lockedUntilMs = loaded.lockedUntilMs;
    featureLockedState.lockedLevel = loaded.lockedLevel;
    return loaded;
}

/** 单轮定时器回调：注入 worker 进程内的旅行服务（连接上下文由 sendMsgAsync 持有）。 */
async function runTravelTick(scheduler: any, isReady: () => boolean): Promise<void> {
    const { log } = require('../utils/utils');
    const { getGatewayLoad } = require('../utils/network');
    if (!isReady()) return;
    if (!isGatewayHealthyForBusiness(getGatewayLoad())) return;
    const { getAutomation } = require('../models/store');
    const { runExclusiveAutomationTask } = require('./automation-lock');
    const automation = getAutomation() || {};
    if (!isTravelAutomationEnabled(automation)) {
        if (scheduler) {
            scheduler.clear('travel_initial');
            scheduler.clear('travel_interval');
            lastIntervalMs = 0;
        }
        return;
    }
    if (!travelAutomation) {
        const service = require('./activity-center');
        const { getServerTimeSec } = require('../utils/utils');
        const featureLockStore = {
            load: () => getRuntimeTravelFeatureLock(resolveCurrentTravelLockIdentity()),
            save: (next: any) => saveRuntimeTravelFeatureLock(next, resolveCurrentTravelLockIdentity()),
            clear: () => clearRuntimeTravelFeatureLock(resolveCurrentTravelLockIdentity()),
        };
        travelAutomation = (config: any) => runTravelAutomation(config, {
            // 自动化只读 trip 分区：全量 all 会并发发 7 个只读 RPC（含日记/地图/卡册），
            // 自动化一轮要读 9 次，等于每 10 分钟多打几十个用不到的接口，是网关限流的主因。
            // trip 分区已包含 trip/letters/settlePending/dogs/foods/toys/invites/guardDogId/starter 等全部自动化字段。
            getTravelActivity: () => service.getTravelTrip(),
            getTravelPass: () => service.getTravelPass(),
            claimTravelInitialItem: () => service.claimTravelInitialItem(),
            initialClaimState,
            featureLockedState,
            featureLockStore,
            claimTravelLetter: () => service.claimTravelLetter(),
            claimTravelSettle: () => service.claimTravelSettle(),
            claimTravelPass: () => service.claimTravelPass(),
            buyTravelFood: (goodsId: unknown, count: unknown) => service.buyTravelFood(undefined, goodsId, count),
            placeTravelItem: (input: any) => service.placeTravelItem(undefined, input),
            withdrawTravelDog: () => service.withdrawTravelDog(),
            deployTravelDog: (dogId: unknown) => service.deployTravelDog(undefined, dogId),
            getTravelCardInbox: () => service.getTravelCardInbox(),
            claimTravelCardGift: (message: unknown) => service.claimTravelCardGift(undefined, message),
            getBookProgress: () => service.getBookProgress(),
            claimBookProgressReward: (target: unknown) => service.claimBookProgressReward(undefined, target),
            getCollectionActivationCandidates: () => {
                const collections = require('./collections');
                return collections.getActivationCandidates();
            },
            activateCollection: (input: any) => {
                const collections = require('./collections');
                return collections.operateCollections('upgrade', input);
            },
            getScoreRewardCandidates: () => {
                const collections = require('./collections');
                return collections.getScoreRewardCandidates();
            },
            claimCollectionRewards: () => {
                const collections = require('./collections');
                return collections.operateCollections('claim');
            },
            collectCheckState,
            getTravelInvites: () => service.getTravelInvites(),
            sendTravelInvite: (uid: unknown) => service.sendTravelInvite(undefined, uid),
            // 自己的 gid：白名单里残留自己时（历史配置）要能剔掉，不能邀请/接受自己。
            getSelfGid: () => require('../utils/network').getUserState().gid,
            getUserLevel: () => require('../utils/network').getUserState().level,
            getServerTimeSec,
            log,
        });
    }
    await runExclusiveAutomationTask('travel', async () => {
        if (!isReady() || !isGatewayHealthyForBusiness(getGatewayLoad())) return;
        try {
            // 本次自动化发出的购买/领奖请求带上来源前缀，货币流水归因显示「宠物旅行自动」。
            await runWithRequestClass('farm', () => runWithLedgerSource('宠物旅行自动', () => travelAutomation(getAutomation() || {})));
        } catch (error: any) {
            log('活动', `宠物旅行自动化本轮异常: ${error?.message || error}`, {
                module: 'activity', event: '宠物旅行自动', result: 'error',
            });
        }
    });
}

function startTravelTimer(scheduler: any, isReady: () => boolean): void {
    if (!isReady()) return;
    hydrateTravelFeatureLockState();
    const { getAutomation } = require('../models/store');
    if (!isTravelAutomationEnabled(getAutomation())) {
        scheduler.clear('travel_initial');
        scheduler.clear('travel_interval');
        lastIntervalMs = 0;
        return;
    }
    if (typeof scheduler.has === 'function' && scheduler.has('travel_interval') && lastIntervalMs === TRAVEL_CHECK_INTERVAL_MS) return;
    scheduler.clear('travel_initial');
    scheduler.clear('travel_interval');
    lastIntervalMs = TRAVEL_CHECK_INTERVAL_MS;
    scheduler.setTimeoutTask('travel_initial', TRAVEL_INITIAL_DELAY_MS, () => {
        runTravelTick(scheduler, isReady).catch(() => null);
    });
    scheduler.setIntervalTask('travel_interval', TRAVEL_CHECK_INTERVAL_MS, () => {
        runTravelTick(scheduler, isReady).catch(() => null);
    }, { phaseMs: TRAVEL_CHECK_PHASE_MS });
}

module.exports = {
    runTravelAutomation,
    startTravelTimer,
    hydrateTravelFeatureLockState,
    isTravelAutomationEnabled,
    rankTravelDogs,
    canTravel,
    canGuard,
    pickTripDog,
    guardDogIdOf,
    travelWhiteList,
    pickCompanionInvite,
    pickTravelFood,
    pickTravelToy,
    travelFoodCountFor,
    isTraveling,
    TRAVEL_AUTOMATION_KEYS,
    TRAVEL_CHECK_INTERVAL_MS,
    TRAVEL_CHECK_PHASE_MS,
    TRAVEL_INITIAL_DELAY_MS,
    FEATURE_LOCKED_COOLDOWN_MS,
    TRAVEL_ACTIVITY_BEGIN_SEC,
    TRAVEL_ACTIVITY_END_SEC,
    CURRENCY_SWITCH,
};
