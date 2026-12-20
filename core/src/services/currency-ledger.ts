export {};
const path = require('node:path');
const { readJsonFile, writeJsonFileAtomic } = require('./json-db');
const ledgerStore = require('./ledger-store');

/**
 * 货币流水：金币、点券、钻石、金豆的逐笔变化。
 *
 * 服务端推送（ItemNotify / BasicNotify / RechargeInfoNotify）不带变动原因，同一笔变化还可能被
 * 多条推送重复报告。因此这里按「余额观测」记账：每次拿到权威余额就与上次已知余额比较，差值非零
 * 才记一笔，重复推送自然得到差值 0。原因由调用方按推送到达时正在处理的请求推断后传入。
 *
 * 写入发生在账号 worker 内，读取发生在主进程 API 内，两边只通过磁盘文件交互：
 * data/currency-ledger/<账号>/<YYYY-MM-DD>.ndjson 逐行追加，state.json 保存各货币最后余额。
 */

export type LedgerCurrency = 'gold' | 'coupon' | 'diamond' | 'goldBean';

export interface LedgerAttribution {
    key: string;
    label: string;
    /** 汇总里按「动作 + 商品」分行时展示的组名；缺省回退到 label。 */
    summary?: string;
    method?: string;
    candidates?: string[];
}

export interface LedgerEntry {
    id: string;
    ts: number;
    currency: LedgerCurrency;
    delta: number;
    balanceBefore: number;
    balanceAfter: number;
    reasonKey: string;
    reason: string;
    /** 汇总行的原因文案（不带单笔数量/价格，避免整组显示成第一笔的明细）。 */
    summaryLabel?: string;
    method?: string;
    candidates?: string[];
}

export interface RequestTrace {
    serviceName: string;
    methodName: string;
    at: number;
    /** 业务动作显式声明的归因，优先级高于按方法名推断。 */
    ledgerAttribution?: LedgerAttribution;
}

const CURRENCIES: LedgerCurrency[] = ['gold', 'coupon', 'diamond', 'goldBean'];
const NAMESPACE = 'currency-ledger';
const RETENTION_DAYS = 30;
const RECENT_WINDOW_MS = 2000;
const MAX_QUERY_LIMIT = 500;
/**
 * 不可能引起货币变化的方法：只读查询、心跳、上报、标记已读、设置与清除标记。
 * `AntiData` 是 ACE 心跳，`Mark*` / `Set*` / `Clear*` / `Report*` 都是纯状态写入，
 * 都不能拿来解释余额变化——把它们当变动原因只会让流水页出现与实际无关的条目。
 *
 * 不能再用 `Refresh*` 这种通配前缀：`ShopService.RefreshShopBuy` 是真的花钱购买，
 * 被扫进只读名单后会从归因候选里消失，流水只能显示「服务端推送」或错记到别的请求。
 * 真正只读的 `RefreshShopInfo` / `RefreshVipInfo` 逐个登记；新方法默认按写请求参与归因。
 */
const READ_ONLY_METHOD = /^(Get|All|Query|List|Fetch|Load|Check|Heartbeat|Sync|Ping|Bag|ShopInfo|TaskInfo|CareerInfoGet|AntiData|Mark|Set|Clear|Report|ClientReport|Request)/;
const NON_MONETARY_REFRESH_METHODS = new Set(['RefreshShopInfo', 'RefreshVipInfo']);

const ATTRIBUTION_LOGIN_SYNC: LedgerAttribution = { key: 'login_sync', label: '登录校准（离线期间的变化）' };
const ATTRIBUTION_BALANCE_REFRESH: LedgerAttribution = { key: 'balance_refresh', label: '余额刷新（未收到推送的变化）' };
const ATTRIBUTION_SERVER_PUSH: LedgerAttribution = { key: 'server_push', label: '服务端推送（无对应请求）' };
/** 只读方法的旧兜底文案；正常不会进入流水，保留用于读取历史条目与兼容旧测试。 */
const ATTRIBUTION_READ_ONLY_FALLBACK: LedgerAttribution = { key: 'read_only_fallback', label: '其他变动（未匹配到对应请求）' };
/** 兜底：连服务名都没有中文映射，只能说明这是一笔未登记的写操作。 */
const ATTRIBUTION_UNKNOWN_METHOD: LedgerAttribution = { key: 'unknown_method', label: '其他变动（未登记的请求）' };

/** 服务名到中文，用于未登记写方法的兜底文案，避免把 `XxxService.Method` 直接露给用户。 */
const SERVICE_LABELS: Record<string, string> = {
    ItemService: '道具',
    PlantService: '种植',
    ShopService: '商店',
    CardBookService: '明信片',
    MysteryShopService: '神秘商人',
    TravelService: '宠物旅行',
    MallService: '商城',
    TaskService: '任务',
    EmailService: '邮件',
    ShareService: '分享',
    ActivityService: '活动',
    DogService: '狗狗',
    VisitService: '好友农场',
    RanchService: '牧场',
    AnimalService: '牧场动物',
    HomesteadService: '牧场建筑',
    FeedMachineService: '牧场饲料机',
    IllustratedService: '图鉴',
    CollectionService: '藏品',
    CloseFriendService: '密友',
    FriendService: '好友',
    GiftCodeService: '兑换码',
    GuideService: '引导',
    QQVipService: 'QQ 会员',
    SeasonService: '赛季',
    SolarTermsService: '节气',
    CareerService: '生涯',
    InteractService: '互动',
    WeatherService: '天气',
    UserService: '账号设置',
    GlobalSceneService: '场景',
    RandomDropService: '随机掉落',
    AceService: 'ACE 防护',
};

const METHOD_LABELS: Record<string, string> = {
    'ShopService.BuyGoods': '商店购买',
    'MallService.Purchase': '商城购买',
    'MallService.ClaimMonthCardReward': '月卡奖励',
    'ItemService.Sell': '出售',
    'ItemService.Use': '使用道具',
    'ItemService.BatchUse': '批量使用道具',
    'PlantService.Plant': '种植',
    'PlantService.Harvest': '收获',
    'PlantService.Fertilize': '施肥',
    'PlantService.Farming': '一键务农',
    'PlantService.WaterLand': '浇水',
    'PlantService.RemovePlant': '铲除',
    'PlantService.PutSocialItem': '放置互动道具',
    'PlantService.UnlockLand': '解锁土地',
    'PlantService.UpgradeLand': '升级土地',
    'TaskService.ClaimTaskReward': '任务奖励',
    'TaskService.ClaimDailyReward': '活跃奖励',
    'EmailService.ClaimEmail': '邮件领取',
    'EmailService.BatchClaimEmail': '邮件批量领取',
    'ShareService.ClaimShareReward': '分享奖励',
    'QQVipService.ClaimQQVipRewards': 'QQ 会员礼包',
    'SeasonService.ClaimBattlePassRewards': '赛季通行证奖励',
    'SolarTermsService.ClaimSolarTerms': '节气奖励',
    'GuideService.ClaimWeakGuideReward': '引导奖励',
    'ActivityService.Operate': '活动操作',
    'DogService.AddFood': '狗粮投喂',
    'DogService.ActivateDog': '激活狗狗',
    'DogService.ClaimSkillGifts': '狗狗技能礼物',
    'VisitService.Enter': '访问好友农场',
    'VisitService.Leave': '离开好友农场',
    'VisitService.EnterHomestead': '访问好友牧场',
    'VisitService.LeaveHomestead': '离开好友牧场',
    // 牧场：建筑、动物、清洁。放牧类操作会消耗饲料或产出物品，必须能单独归因。
    'HomesteadService.UpgradeBuilding': '升级牧场建筑',
    'HomesteadService.ActivateFacility': '激活牧场设施',
    'HomesteadService.SpeedUpBuildingUpgrade': '沙漏加速建筑',
    'HomesteadService.CompleteBuildingUpgrade': '完成建筑升级',
    'FeedMachineService.AddFeed': '饲料机加料',
    'AnimalService.PlaceAnimal': '放置动物',
    'AnimalService.FeedAnimal': '喂养动物',
    'AnimalService.TriggerProduce': '牧场催产',
    'AnimalService.HarvestRanch': '收获牧场产出',
    'AnimalService.StealProduce': '偷取好友产出',
    'AnimalService.DonateAnimal': '放生动物',
    'RanchService.CleanAllRanch': '清理牧场',
    'RanchService.StrokeAnimal': '抚摸动物',
    'RanchService.PutHazard': '放置蚊虫',
    // 图鉴与藏品
    'IllustratedService.ClaimAllRewardsV2': '图鉴奖励',
    'IllustratedService.ClaimRanchWeightScoreRewardV2': '牧场重量奖励',
    'CollectionService.UpgradeCollection': '藏品升星',
    'CollectionService.ClaimCollectionReward': '藏品奖励',
    'CollectionService.SwitchSceneDisplay': '更换展台藏品',
    // 商店
    'ShopService.RotationBuyGoods': '集市购买',
    'ShopService.RefreshShopBuy': '稀有商店购买',
    // 宠物旅行：静态文案作为未显式标注请求与历史条目的通用兜底
    'TravelService.BuyGoods': '购买行囊食物',
    'TravelService.ClaimLetter': '领取宠物来信',
    'TravelService.ClaimSettle': '领取游历结算',
    'TravelService.ClaimInitialItem': '领取出行初始道具',
    'TravelService.PlaceItem': '宠物出发',
    'TravelService.SendInvite': '邀请同游',
    'CardBookService.UnlockCardByFragment': '碎片解锁明信片',
    'CardBookService.ClaimCardGift': '收取好友赠卡',
    'CardBookService.AgreeCardRequest': '同意好友求卡',
    'CardBookService.RejectCardRequest': '谢绝好友求卡',
    'CardBookService.ClearNewCards': '新明信片标为已读',
    'CardBookService.ClaimBookProgressReward': '领取明信片图鉴奖励',
    'CardBookService.GiftCard': '赠送明信片',
    'CardBookService.RequestCard': '向好友索要明信片',
    // 神秘商人：真实写请求走 sendMsgNoReply，同样需要显式归因
    'MysteryShopService.Buy': '神秘商人购买',
    // 任务
    'TaskService.BatchClaimTaskReward': '批量任务奖励',
    // 道具与邮件
    'ItemService.LockItems': '锁定道具',
    'ItemService.UnlockItems': '解锁道具',
    'EmailService.BatchDeleteEmail': '批量删除邮件',
    // 好友与密友
    'FriendService.AcceptFriends': '通过好友申请',
    'FriendService.RejectFriends': '拒绝好友申请',
    'FriendService.DelFriend': '删除好友',
    'CloseFriendService.ApplyCloseFriend': '申请密友',
    'CloseFriendService.AcceptCloseFriend': '通过密友申请',
    'CloseFriendService.RejectCloseFriend': '拒绝密友申请',
    'CloseFriendService.DissolveCloseFriend': '解除密友关系',
    'CloseFriendService.ClaimCloseFriendReward': '密友奖励',
    'DogService.WithdrawDog': '收回看护犬',
    'DogService.DeployDog': '派驻看护犬',
    // 其他
    'GiftCodeService.RedeemGiftCode': '兑换码',
};

// ============ 公共工具 ============

const { accountKey, dateKeyOf } = ledgerStore;

function isCurrency(value: unknown): value is LedgerCurrency {
    return CURRENCIES.includes(value as LedgerCurrency);
}

/** 服务全名取最后一段：`gamepb.shoppb.ShopService` → `ShopService`。 */
function serviceShortName(serviceName: unknown): string {
    return String(serviceName || '').split('.').pop() || '';
}

/** 是否为不可能引起货币变化的方法（只读查询、心跳、上报、标记已读等）。 */
function isNonMonetaryMethod(methodName: string, serviceName = ''): boolean {
    const name = String(methodName || '');
    if (!name) return false;
    const svc = serviceShortName(serviceName);
    // 已登记为写操作的方法永远不按前缀当只读（RefreshShopBuy 不能再看方法名被误杀）
    if (svc && Object.hasOwn(METHOD_LABELS, `${svc}.${name}`)) return false;
    return NON_MONETARY_REFRESH_METHODS.has(name) || READ_ONLY_METHOD.test(name);
}

/**
 * 方法名转中文归因。未登记的方法不再把 `XxxService.Method` 露给用户：
 * 真写操作按服务名给「XX操作」兜底；连服务名都不认识的给「未登记的请求」。
 */
function describeMethod(serviceName: string, methodName: string): LedgerAttribution {
    const svc = serviceShortName(serviceName);
    const method = `${svc}.${methodName || ''}`;
    const known = METHOD_LABELS[method];
    if (known) return { key: method, label: known, method };
    if (isNonMonetaryMethod(methodName, serviceName)) return { ...ATTRIBUTION_READ_ONLY_FALLBACK, method };
    const service = SERVICE_LABELS[svc];
    return { key: method, label: service ? `${service}操作` : ATTRIBUTION_UNKNOWN_METHOD.label, method };
}

/** 请求显式归因规范化；缺方法名时用实际发送的请求补上，便于悬停排查。 */
function explicitAttributionOf(trace: RequestTrace): LedgerAttribution | null {
    const hint = trace?.ledgerAttribution;
    if (!hint) return null;
    const key = String(hint.key || '').trim();
    const label = String(hint.label || '').trim();
    if (!key || !label) return null;
    const method = String(hint.method || '').trim()
        || (trace.methodName ? `${serviceShortName(trace.serviceName)}.${trace.methodName}` : '');
    const out: LedgerAttribution = { key, label };
    if (hint.summary) out.summary = String(hint.summary);
    if (method) out.method = method;
    return out;
}

function newestFirst(a: RequestTrace, b: RequestTrace): number {
    return (Number(b.at) || 0) - (Number(a.at) || 0);
}

function withCandidates(primary: LedgerAttribution, chosen: RequestTrace, all: RequestTrace[]): LedgerAttribution {
    const candidates = all
        .filter(item => item !== chosen)
        .filter(item => explicitAttributionOf(item) || !isNonMonetaryMethod(item.methodName, item.serviceName || ''))
        .map(item => explicitAttributionOf(item)?.method || describeMethod(item.serviceName, item.methodName).method)
        .filter(Boolean)
        .slice(0, 3);
    return candidates.length > 0 ? { ...primary, candidates } : primary;
}

/**
 * 推送不带原因，只能看它到达时网关上在处理哪些请求：服务端通常先推送物品变化再回包，
 * 所以优先取仍在等待回包的请求，其次取 2 秒内刚完成的请求。
 *
 * 优先级：在途显式归因 > 最近显式归因 > 写请求（在途优先于刚完成）> 服务端推送。
 * 显式归因是业务动作在发请求时直接声明的，不受方法名前缀判定影响。
 * 后台巡检（AllLands / AllCells / GetIllustratedListV2 / AntiData）与心跳仍被排除，
 * 避免刚完成的收获、出售、领奖被误记成「查询土地」。
 */
function pickAttribution(pending: RequestTrace[], recent: RequestTrace[], now: number): LedgerAttribution {
    const pendingTraces = (Array.isArray(pending) ? pending : []).filter(item => item && item.methodName);
    const recentTraces = (Array.isArray(recent) ? recent : [])
        .filter(item => item && item.methodName && now - (Number(item.at) || 0) <= RECENT_WINDOW_MS);

    const pendingExplicit = pendingTraces.filter(item => explicitAttributionOf(item)).sort(newestFirst);
    if (pendingExplicit.length > 0) {
        return withCandidates(explicitAttributionOf(pendingExplicit[0])!, pendingExplicit[0], pendingTraces);
    }
    const recentExplicit = recentTraces.filter(item => explicitAttributionOf(item)).sort(newestFirst);
    if (recentExplicit.length > 0) {
        return withCandidates(explicitAttributionOf(recentExplicit[0])!, recentExplicit[0], recentTraces);
    }

    const rank = (list: RequestTrace[]) => list
        .slice()
        .sort((a, b) => {
            const readA = isNonMonetaryMethod(a.methodName, a.serviceName || '') ? 1 : 0;
            const readB = isNonMonetaryMethod(b.methodName, b.serviceName || '') ? 1 : 0;
            return readA - readB || b.at - a.at;
        });
    const writesOf = (list: RequestTrace[]) => rank(list)
        .filter(item => !isNonMonetaryMethod(item.methodName, item.serviceName || ''));
    const pendingWrites = writesOf(pendingTraces);
    const recentWrites = writesOf(recentTraces);
    const chosen = pendingWrites.length > 0 ? pendingWrites : recentWrites;
    if (chosen.length === 0) return { ...ATTRIBUTION_SERVER_PUSH };
    const primary = describeMethod(chosen[0].serviceName, chosen[0].methodName);
    const candidates = chosen.slice(1, 4).map(item => describeMethod(item.serviceName, item.methodName).method!);
    return candidates.length > 0 ? { ...primary, candidates } : primary;
}

// ============ 写入（账号 worker 内） ============

interface WriterState {
    balances: Partial<Record<LedgerCurrency, number>>;
    seen: Set<LedgerCurrency>;
}

const writers: Map<string, WriterState> = new Map();
let sequence = 0;

function statePath(accountId: string): string {
    return path.join(ledgerStore.namespaceDir(NAMESPACE, accountId), 'state.json');
}

function writerFor(accountId: string): WriterState {
    let state = writers.get(accountId);
    if (!state) {
        const saved = readJsonFile(statePath(accountId), () => ({}));
        const balances: Partial<Record<LedgerCurrency, number>> = {};
        for (const currency of CURRENCIES) {
            const value = Number(saved?.balances?.[currency]);
            if (Number.isFinite(value) && value >= 0) balances[currency] = value;
        }
        state = { balances, seen: new Set() };
        writers.set(accountId, state);
    }
    return state;
}

function saveState(accountId: string, state: WriterState, now: number): void {
    writeJsonFileAtomic(statePath(accountId), { balances: state.balances, updatedAt: now }, 0);
}

/**
 * 记录一次权威余额。与上次已知余额不同时追加一笔流水并返回它，否则返回 null。
 * 本次进程内首次观测到某货币时，差值来自离线期间（手机上操作等），统一标为登录校准。
 */
function observeBalance(accountId: string, currency: LedgerCurrency, balance: number, attribution?: LedgerAttribution | null, now: number = Date.now()): LedgerEntry | null {
    try {
        const nextBalance = Number(balance);
        if (!accountId || !isCurrency(currency) || !Number.isFinite(nextBalance) || nextBalance < 0) return null;
        const state = writerFor(accountId);
        const previous = state.balances[currency];
        const firstInSession = !state.seen.has(currency);
        state.seen.add(currency);
        state.balances[currency] = nextBalance;
        if (previous === undefined) {
            saveState(accountId, state, now);
            return null;
        }
        const delta = nextBalance - previous;
        if (delta === 0) return null;
        const reason = firstInSession ? ATTRIBUTION_LOGIN_SYNC : (attribution || ATTRIBUTION_SERVER_PUSH);
        const entry: LedgerEntry = {
            id: `${now}-${process.pid}-${++sequence}`,
            ts: now,
            currency,
            delta,
            balanceBefore: previous,
            balanceAfter: nextBalance,
            reasonKey: reason.key,
            reason: reason.label,
        };
        if (reason.method) entry.method = reason.method;
        if (reason.summary) entry.summaryLabel = reason.summary;
        if (reason.candidates && reason.candidates.length > 0) entry.candidates = reason.candidates;
        ledgerStore.pruneBefore(NAMESPACE, accountId, now, RETENTION_DAYS);
        ledgerStore.appendEntry(NAMESPACE, accountId, now, entry);
        saveState(accountId, state, now);
        return entry;
    } catch {
        // 流水只是旁路记录，任何磁盘错误都不能影响推送处理
        return null;
    }
}

/**
 * 只有增量的推送：仅在本次进程已建立可信余额后才换算成余额记账；
 * 登录后背包尚未初始化时 userState 里的点券/金豆还是 0，不能拿来当基线。
 */
function observeDelta(accountId: string, currency: LedgerCurrency, delta: number, attribution?: LedgerAttribution | null, now: number = Date.now()): LedgerEntry | null {
    const change = Number(delta);
    if (!accountId || !isCurrency(currency) || !Number.isFinite(change) || change === 0) return null;
    const state = writerFor(accountId);
    const previous = state.balances[currency];
    if (previous === undefined || !state.seen.has(currency)) return null;
    return observeBalance(accountId, currency, Math.max(0, previous + change), attribution, now);
}

function resetLedgerWritersForTest(): void {
    writers.clear();
    ledgerStore.resetPrunedStateForTest();
}

// ============ 读取（主进程 API） ============

export interface LedgerQuery {
    days?: number;
    currency?: string;
    limit?: number;
    before?: string;
    now?: number;
}

interface ReasonSummary {
    reasonKey: string;
    reason: string;
    income: number;
    expense: number;
    count: number;
}

interface CurrencySummary {
    income: number;
    expense: number;
    net: number;
    count: number;
    reasons: ReasonSummary[];
}

function summarize(entries: LedgerEntry[]): Record<string, CurrencySummary> {
    const summary: Record<string, CurrencySummary> = {};
    const reasonMaps: Record<string, Map<string, ReasonSummary>> = {};
    for (const entry of entries) {
        const bucket = summary[entry.currency] || (summary[entry.currency] = { income: 0, expense: 0, net: 0, count: 0, reasons: [] });
        const reasons = reasonMaps[entry.currency] || (reasonMaps[entry.currency] = new Map());
        const reason = reasons.get(entry.reasonKey) || {
            reasonKey: entry.reasonKey,
            reason: entry.summaryLabel || entry.reason,
            income: 0,
            expense: 0,
            count: 0,
        };
        if (entry.delta > 0) {
            bucket.income += entry.delta;
            reason.income += entry.delta;
        } else {
            bucket.expense += -entry.delta;
            reason.expense += -entry.delta;
        }
        bucket.count += 1;
        reason.count += 1;
        reasons.set(entry.reasonKey, reason);
    }
    for (const currency of Object.keys(summary)) {
        summary[currency].net = summary[currency].income - summary[currency].expense;
        summary[currency].reasons = Array.from(reasonMaps[currency].values())
            .sort((a, b) => (b.expense + b.income) - (a.expense + a.income));
    }
    return summary;
}

/**
 * 历史流水兼容：
 * - 旧兜底逻辑可能直接写裸英文方法名（label = method），读取时按当前映射重新解析；
 * - 旧版本把 TravelService 写操作记成「其他变动（未匹配到对应请求）」，只对这类
 *   带 `TravelService.*` 方法的条目按新映射重解析为通用中文文案；没有商品/价格信息，
 *   不做更细的猜测，也不动其他服务的旧兜底条目。
 */
function friendlyReason(entry: LedgerEntry): LedgerEntry {
    const label = String(entry.reason || '');
    if (!label) return entry;
    if (!/[\u4e00-\u9fa5]/.test(label)) {
        const match = /^([A-Za-z0-9]+Service)\.([A-Za-z0-9_]+)$/.exec(label);
        if (!match) return entry;
        const resolved = describeMethod(match[1], match[2]);
        if (resolved.label === label) return entry;
        return { ...entry, reasonKey: resolved.key, reason: resolved.label };
    }
    if (label === ATTRIBUTION_READ_ONLY_FALLBACK.label) {
        const method = /^TravelService\.([A-Za-z0-9_]+)$/.exec(String(entry.method || ''));
        if (method) {
            const resolved = describeMethod('TravelService', method[1]);
            if (resolved.label !== label || resolved.key !== entry.reasonKey) {
                return { ...entry, reasonKey: resolved.key, reason: resolved.label };
            }
        }
    }
    return entry;
}

function readLedger(accountId: string, query: LedgerQuery = {}) {
    const now = Number.isFinite(Number(query.now)) ? Number(query.now) : Date.now();
    const days = ledgerStore.clampInt(query.days, 1, RETENTION_DAYS, 1);
    const limit = ledgerStore.clampInt(query.limit, 1, MAX_QUERY_LIMIT, 100);
    const currency = isCurrency(query.currency) ? query.currency : '';
    const startKey = dateKeyOf(now - (days - 1) * ledgerStore.DAY_MS);

    let entries: LedgerEntry[] = ledgerStore.readEntries(NAMESPACE, accountId, startKey, (entry: any) => isCurrency(entry.currency));
    if (currency) entries = entries.filter(entry => entry.currency === currency);
    entries = entries.map(friendlyReason);
    entries.sort((a, b) => (b.ts - a.ts) || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0));

    // 游标失效（超出保留期被清理、筛选范围变化等）时返回空页并标记 cursorInvalid，
    // 调用方据此重新从首页拉取，而不是把它当成「确实没有更多数据」。
    const page = ledgerStore.paginate(entries, limit, query.before);
    return {
        days,
        startDate: startKey,
        currency,
        entries: page.entries,
        hasMore: page.hasMore,
        cursorInvalid: page.cursorInvalid,
        nextCursor: page.nextCursor,
        summary: summarize(entries),
    };
}

module.exports = {
    ATTRIBUTION_BALANCE_REFRESH,
    ATTRIBUTION_LOGIN_SYNC,
    ATTRIBUTION_UNKNOWN_METHOD,
    CURRENCIES,
    RETENTION_DAYS,
    accountKey,
    dateKeyOf,
    describeMethod,
    friendlyReason,
    isNonMonetaryMethod,
    observeBalance,
    observeDelta,
    pickAttribution,
    readLedger,
    resetLedgerWritersForTest,
};
