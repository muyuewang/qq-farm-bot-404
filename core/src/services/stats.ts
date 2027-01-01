export {};
const path = require('node:path');
const fs = require('node:fs');
const { getSystemDateKey } = require('../utils/utils');
function getStatsFilePath(accountId: string): string {
    const dataDir: string = process.env.FARM_DATA_DIR || path.join(__dirname, '../../data');
    return path.join(dataDir, 'stats', `${accountId}.json`);
}

function getTodayKey(): string {
    return getSystemDateKey();
}

function loadPersistedStats(accountId: string): any {
    try {
        const filePath: string = getStatsFilePath(accountId);
        if (!fs.existsSync(filePath)) return null;
        const raw: string = fs.readFileSync(filePath, 'utf8');
        if (!raw || !raw.trim()) return null;
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

function savePersistedStats(accountId: string, data: any): void {
    try {
        const filePath: string = getStatsFilePath(accountId);
        const dir: string = path.dirname(filePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        const tmpPath: string = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
        fs.renameSync(tmpPath, filePath);
    } catch {
        // ignore
    }
}

interface OperationsMap {
    [key: string]: number;
    harvest: number;
    farming: number;
    fertilize: number;
    plant: number;
    steal: number;
    helpFarming: number;
    taskClaim: number;
    sell: number;
    upgrade: number;
    levelUp: number;
}

const operations: OperationsMap = {
    harvest: 0,
    farming: 0,
    fertilize: 0,
    plant: 0,
    steal: 0,
    helpFarming: 0,
    taskClaim: 0,
    sell: 0,
    upgrade: 0,
    levelUp: 0,
};

let currentDateKey: string | null = null;

/** 牧场操作单独计数：农场侧的 harvest/steal 是农作物，混在一起会让统计失去意义。 */
const ranchOperations: Record<string, number> = {
    harvest: 0,
    produce: 0,
    helpFarming: 0,
    steal: 0,
};

function restoreOperationCounts(target: Record<string, number>, saved: Record<string, number> = {}): void {
    for (const key of Object.keys(target)) target[key] = Number(saved?.[key]) || 0;
}

interface LastState {
    gold: number;
    exp: number;
    coupon: number;
}

const lastState: LastState = {
    gold: -1,
    exp: -1,
    coupon: -1,
};

interface InitialState {
    gold: number | null;
    exp: number | null;
    coupon: number | null;
}

const initialState: InitialState = {
    gold: null,
    exp: null,
    coupon: null,
};

interface SessionData {
    goldGained: number;
    expGained: number;
    couponGained: number;
    lastExpGain: number;
    lastGoldGain: number;
    lastExpTime?: number;
}

const session: SessionData = {
    goldGained: 0,
    expGained: 0,
    couponGained: 0,
    lastExpGain: 0,
    lastGoldGain: 0,
};

let currentAccountId: string | null = null;
let sessionStartedAt = Date.now();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

// 餐厅“本次运行”口径：首次观测值作为基线，之后与基线比较得出净变动。
const restaurantSession = {
    expBaseline: null as number | null,
    expCurrent: 0,
    coinBaseline: null as number | null,
    coinCurrent: 0,
    couponBaseline: null as number | null,
    couponCurrent: 0,
};

function resetRestaurantSession(): void {
    restaurantSession.expBaseline = null;
    restaurantSession.expCurrent = 0;
    restaurantSession.coinBaseline = null;
    restaurantSession.coinCurrent = 0;
    restaurantSession.couponBaseline = null;
    restaurantSession.couponCurrent = 0;
}

function observeRestaurantProfile(expValue: unknown): void {
    const exp = Number(expValue);
    if (!Number.isFinite(exp) || exp < 0) return;
    if (restaurantSession.expBaseline === null) restaurantSession.expBaseline = exp;
    restaurantSession.expCurrent = exp;
}

function observeRestaurantCurrency(currency: string, value: unknown): void {
    const balance = Number(value);
    if (!Number.isFinite(balance) || balance < 0) return;
    if (currency === 'restaurantCoin') {
        if (restaurantSession.coinBaseline === null) restaurantSession.coinBaseline = balance;
        restaurantSession.coinCurrent = balance;
    } else if (currency === 'restaurantCoupon') {
        if (restaurantSession.couponBaseline === null) restaurantSession.couponBaseline = balance;
        restaurantSession.couponCurrent = balance;
    }
}

function getRestaurantSessionGains(): { exp: number; coin: number; coupon: number } {
    return {
        exp: restaurantSession.expBaseline === null ? 0 : restaurantSession.expCurrent - restaurantSession.expBaseline,
        coin: restaurantSession.coinBaseline === null ? 0 : restaurantSession.coinCurrent - restaurantSession.coinBaseline,
        coupon: restaurantSession.couponBaseline === null ? 0 : restaurantSession.couponCurrent - restaurantSession.couponBaseline,
    };
}

function recordOperation(type: string, count: number = 1, scene: 'farm' | 'ranch' = 'farm'): void {
    checkAndResetDailyStats();
    const target = scene === 'ranch' ? ranchOperations : operations;
    if (target[type] !== undefined) {
        target[type] += count;
        scheduleSave();
    }
}

function checkAndResetDailyStats(): void {
    if (!currentAccountId) return;
    const todayKey: string = getTodayKey();
    if (currentDateKey && currentDateKey !== todayKey) {
        console.warn(`[统计] 检测到跨天，重置每日统计 (${currentDateKey} -> ${todayKey})`);
        restoreOperationCounts(operations);
        restoreOperationCounts(ranchOperations);
    }
    currentDateKey = todayKey;
}

function scheduleSave(): void {
    if (!currentAccountId) return;
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        doSave();
    }, 2000);
}

function doSave(): void {
    if (!currentAccountId) return;
    const data: any = {
        // 跨天临界点可能还没触发重置，沿用已确定的日期键，避免把昨天的计数写成今天的。
        date: currentDateKey ?? getTodayKey(),
        operations: { ...operations },
        ranchOperations: { ...ranchOperations },
        initialState: { ...initialState },
        savedAt: Date.now(),
    };
    savePersistedStats(currentAccountId, data);
}

function initStats(gold: number, exp: number, coupon: number = 0): void {
    sessionStartedAt = Date.now();
    resetRestaurantSession();
    const g: number = Number.isFinite(Number(gold)) ? Number(gold) : 0;
    const e: number = Number.isFinite(Number(exp)) ? Number(exp) : 0;
    const c: number = Number.isFinite(Number(coupon)) ? Number(coupon) : 0;
    lastState.gold = g;
    lastState.exp = e;
    lastState.coupon = c;
    initialState.gold = g;
    initialState.exp = e;
    initialState.coupon = c;
}

function initStatsWithPersistence(accountId: string, gold: number, exp: number, coupon: number = 0): void {
    currentAccountId = accountId;
    const todayKey: string = getTodayKey();
    currentDateKey = todayKey;
    const saved: any = loadPersistedStats(accountId);

    const isToday = saved?.date === todayKey;
    restoreOperationCounts(operations, isToday ? saved.operations : undefined);
    restoreOperationCounts(ranchOperations, isToday ? saved.ranchOperations : undefined);
    if (isToday) {
        console.warn(`[统计] 已恢复今日统计数据: ${JSON.stringify(saved.operations)}`);
    } else if (saved) {
        console.warn(`[统计] 日期已变更，重置统计 (${saved.date} -> ${todayKey})`);
    }

    initStats(gold, exp, coupon);
}

function updateStats(currentGold: number, currentExp: number): void {
    if (lastState.gold === -1) lastState.gold = currentGold;
    if (lastState.exp === -1) lastState.exp = currentExp;

    if (currentGold > lastState.gold) {
        const delta: number = currentGold - lastState.gold;
        session.lastGoldGain = delta;
    } else if (currentGold < lastState.gold) {
        session.lastGoldGain = 0;
    }
    lastState.gold = currentGold;

    if (currentExp > lastState.exp) {
        const delta: number = currentExp - lastState.exp;
        const now: number = Date.now();
        if (delta === session.lastExpGain && (now - (session.lastExpTime || 0) < 1000)) {
            // console.warn(`[系统] 忽略重复经验增量 +${delta}`);
        } else {
            session.lastExpGain = delta;
            session.lastExpTime = now;
            // console.warn(`[系统] 经验 +${delta} (总计: ${currentExp})`);
        }
    } else {
        session.lastExpGain = 0;
    }
    lastState.exp = currentExp;
}

function recordGoldExp(gold: number, exp: number): void {
    updateStats(gold, exp);
}

function setInitialValues(gold: number, exp: number, coupon: number = 0): void {
    initStats(gold, exp, coupon);
}

function resetSessionGains(): void {
    session.goldGained = 0;
    session.expGained = 0;
    session.couponGained = 0;
    session.lastGoldGain = 0;
    session.lastExpGain = 0;
    session.lastExpTime = 0;
}

function recomputeSessionTotals(currentGold: number, currentExp: number, currentCoupon: number): void {
    if (initialState.gold === null || initialState.exp === null || initialState.coupon === null) {
        initialState.gold = currentGold;
        initialState.exp = currentExp;
        initialState.coupon = currentCoupon;
    }
    session.goldGained = currentGold - (initialState.gold as number);
    session.expGained = currentExp - (initialState.exp as number);
    session.couponGained = currentCoupon - (initialState.coupon as number);
}

function getStats(statusData: any, userState: any, connected: boolean, limits: any): any {
    checkAndResetDailyStats();
    const statusObj: any = (statusData && typeof statusData === 'object') ? statusData : {};
    const userObj: any = (userState && typeof userState === 'object') ? userState : {};

    const rawGold: any = userObj.gold ?? statusObj.gold;
    const rawExp: any = userObj.exp ?? statusObj.exp;
    const rawCoupon: any = userObj.coupon ?? statusObj.coupon;
    const rawGoldBean: any = userObj.goldBean ?? statusObj.goldBean;
    const currentGold: number = Number.isFinite(Number(rawGold)) ? Number(rawGold) : 0;
    const currentExp: number = Number.isFinite(Number(rawExp)) ? Number(rawExp) : 0;
    const currentCoupon: number = Number.isFinite(Number(rawCoupon)) ? Number(rawCoupon) : 0;
    const currentGoldBean: number = Number.isFinite(Number(rawGoldBean)) ? Number(rawGoldBean) : 0;

    if (connected) {
        updateStats(currentGold, currentExp);
        recomputeSessionTotals(currentGold, currentExp, currentCoupon);
    }

    const operationsSnapshot: OperationsMap = { ...operations };
    const restaurantGains = getRestaurantSessionGains();
    return {
        connection: { connected },
        status: {
            name: userObj.name || statusObj.name,
            // 登录后的自身 gid（数字）：面板用它识别「白名单里误填的自己」，也便于对照好友列表。
            gid: Number(userObj.gid ?? statusObj.gid) || 0,
            level: statusObj.level || userObj.level || 0,
            gold: currentGold,
            coupon: Number.isFinite(Number(userObj.coupon)) ? Number(userObj.coupon) : 0,
            goldBean: currentGoldBean,
            exp: currentExp,
            platform: statusObj.platform || userObj.platform || 'qq',
            avatarUrl: String(userObj.avatarUrl || statusObj.avatarUrl || '').trim(),
        },
        uptime: process.uptime(),
        sessionElapsedSeconds: Math.max(0, (Date.now() - sessionStartedAt) / 1000),
        operations: operationsSnapshot,
        ranchOperations: { ...ranchOperations },
        sessionExpGained: session.expGained,
        sessionGoldGained: session.goldGained,
        sessionCouponGained: session.couponGained,
        sessionRestaurantExpGained: restaurantGains.exp,
        sessionRestaurantCoinGained: restaurantGains.coin,
        sessionRestaurantCouponGained: restaurantGains.coupon,
        lastExpGain: session.lastExpGain,
        lastGoldGain: session.lastGoldGain,
        limits,
    };
}

function saveStats(): void {
    doSave();
}

/** 供运行日报生成使用：只读取内存里的当天操作计数与本次运行增量。 */
function getRoutineReportStats(): any {
    checkAndResetDailyStats();
    return {
        operations: { ...operations },
        ranchOperations: { ...ranchOperations },
        sessionExpGained: session.expGained,
        sessionGoldGained: session.goldGained,
        ...Object.fromEntries(Object.entries(getRestaurantSessionGains()).map(([key, value]) => [
            key === 'exp' ? 'sessionRestaurantExpGained' : key === 'coin' ? 'sessionRestaurantCoinGained' : 'sessionRestaurantCouponGained',
            value,
        ])),
    };
}

module.exports = {
    recordOperation,
    initStats,
    initStatsWithPersistence,
    updateStats,
    setInitialValues,
    recordGoldExp,
    resetSessionGains,
    getStats,
    saveStats,
    getRoutineReportStats,
    observeRestaurantProfile,
    observeRestaurantCurrency,
    getRestaurantSessionGains,
    getTodayKey,
    loadPersistedStats,
    checkAndResetDailyStats,
};
