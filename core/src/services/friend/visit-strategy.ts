/**
 * 拜访好友策略 - 访问逻辑、好友分析、错误处理、安静时段
 */

const crypto = require('node:crypto');
const { PlantPhase } = require('../../config/config');
const { getDataFile } = require('../../config/runtime-paths');
const { readJsonFile, writeJsonFileAtomic } = require('../json-db');
const { getPlantName, getPlantById } = require('../../config/gameConfig');
const {
    isAutomationOn,
    getAutomation,
    getFriendQuietHours,
    getFriendBlacklist,
    getStealBlacklist,
    getPlantBlacklist,
    getFriendsListCacheTtlSec,
    getBagSeedPriority,
} = require('../../models/store');
const { getUserState } = require('../../utils/network');
const { isGatewayYieldError } = require('../../utils/low-priority-gate');
const { toNum, getServerTimeSec, getSystemClockMinutes, log, logWarn, sleep, randomDelay } = require('../../utils/utils');

const {
    getCurrentPhase,
    buildLandMap,
    buildLandDetail,
    getPlantStatusFlags,
    isOccupiedSlaveLand,
} = require('../farm');
const { getCareerInfoOrNull } = require('../career');
const { recordOperation } = require('../stats');
const { sellAllFruits } = require('../warehouse');
const {
    getAllFriends,
    delFriend,
    enterFriendFarm,
    leaveFriendFarm,
    helpFarming,
    stealHarvest,
    checkCanHelp,
    helpHarvest,
    helpPlant,
    putInsects,
    putWeeds,
    putInsectsDetailed,
    putWeedsDetailed,
} = require('./api');
const {
    extractReplyFriends,
    postToMaster,
    removeKnownFriendGid,
} = require('./gid-manager');
const { PROTECT_DOG_ID, getFriendDogState, getFriendDogId } = require('./pet-cache');
const { filterCoolingStealLands, markStealLandGone } = require('./steal-gone-cache');
const {
    reconcileServerStealNum,
    recordVerifiedFriendSteal,
    removeFriendStealGuard,
} = require('./steal-summary-guard');
const { getItemById, getItemImageById } = require('../../config/gameConfig');

// 延迟引用 scheduler 模块，避免循环依赖
let _scheduler: any = null;
function schedulerRef(): any {
    if (!_scheduler) _scheduler = require('./scheduler');
    return _scheduler;
}

// ============ 内部状态 ============
let friendsListCache: any[] | null = null;
let friendsListCacheTime: number = 0;
const FRIENDS_LIST_DISK_CACHE_VERSION: number = 1;
let persistedFriendsCache: any[] | null = null;
let persistedFriendsCacheAccountId: string = '';

function getFriendsListDiskCacheFile(): string {
    const accountId: string = String(process.env.FARM_ACCOUNT_ID || '').trim();
    if (!accountId) return '';
    const token: string = crypto.createHash('sha256').update(accountId, 'utf8').digest('hex');
    return getDataFile(`friends-list-cache-${token}.json`);
}

function normalizePersistedFriendEntry(f: any): any | null {
    const gid: number = toNum(f && f.gid);
    if (gid <= 0) return null;
    const name: string = String((f && f.name) || '').trim() || `GID:${gid}`;
    return {
        gid,
        name,
        avatarUrl: String((f && f.avatarUrl) || '').trim(),
        level: toNum(f && f.level),
        gold: 0,
        intimacy: 0,
        plant: null,
        weather: null,
    };
}

function loadPersistedFriendsCache(): any[] {
    const accountId: string = String(process.env.FARM_ACCOUNT_ID || '').trim();
    if (!accountId) return [];
    if (persistedFriendsCache && persistedFriendsCacheAccountId === accountId) {
        return persistedFriendsCache;
    }
    const file: string = getFriendsListDiskCacheFile();
    if (!file) return [];
    try {
        const raw: any = readJsonFile(file, () => null);
        if (Number(raw?.version) === FRIENDS_LIST_DISK_CACHE_VERSION && Array.isArray(raw.friends)) {
            const entries: any[] = raw.friends.map(normalizePersistedFriendEntry).filter(Boolean);
            persistedFriendsCache = entries;
            persistedFriendsCacheAccountId = accountId;
            return entries;
        }
    } catch {
        // 读盘失败按空缓存处理，不影响主流程
    }
    persistedFriendsCache = [];
    persistedFriendsCacheAccountId = accountId;
    return [];
}

function savePersistedFriendsCache(list: any[]): void {
    const accountId: string = String(process.env.FARM_ACCOUNT_ID || '').trim();
    const file: string = getFriendsListDiskCacheFile();
    if (!accountId || !file || !Array.isArray(list)) return;
    const entries = list
        .map((f: any) => ({
            gid: toNum(f && f.gid),
            name: String((f && f.name) || '').trim(),
            avatarUrl: String((f && f.avatarUrl) || '').trim(),
            level: toNum(f && f.level),
        }))
        .filter((f: any) => f.gid > 0);
    persistedFriendsCache = entries.map(normalizePersistedFriendEntry).filter(Boolean);
    persistedFriendsCacheAccountId = accountId;
    try {
        writeJsonFileAtomic(file, {
            version: FRIENDS_LIST_DISK_CACHE_VERSION,
            updatedAt: Date.now(),
            friends: entries,
        });
    } catch {
        // 持久化缓存仅为冷启动兜底，写盘失败不影响主流程
    }
}

function isProtectDog(dogInfo: any): boolean {
    return toNum(dogInfo && (dogInfo.dog_id ?? dogInfo.dogId)) === PROTECT_DOG_ID;
}

function canBypassHelpExpLimitForProtectDog(enterReply: any): boolean {
    return !!isAutomationOn('friend_help_protect_dog_ignore_exp_limit')
        && isProtectDog(enterReply && (enterReply.brief_dog_info ?? enterReply.briefDogInfo));
}

interface FarmingOutcome {
    effect: 'confirmed' | 'noop' | 'uncertain';
    operationCount: number;
    landCount: number;
    landIds: number[];
    operationLimits: any[];
    dogSkillGiftCount: number;
    code?: number;
}

interface RecentHelpEntry {
    state: 'in_flight' | 'confirmed' | 'noop';
    snapshotKey: string;
    expiresAt: number;
}

const recentHelp = new Map<string, RecentHelpEntry>();
const HELP_IN_FLIGHT_TTL_MS = 15000;
const HELP_RESULT_TTL_MS = 30000;
const HELP_CACHE_MAX = 2048;

function getHelpKey(hostGid: number, landId: number): string {
    return `${hostGid}:${landId}`;
}

function pruneRecentHelp(now: number = Date.now()): void {
    for (const [key, entry] of recentHelp) {
        if (entry.expiresAt <= now) recentHelp.delete(key);
    }
    while (recentHelp.size > HELP_CACHE_MAX) {
        const oldestKey = recentHelp.keys().next().value;
        if (!oldestKey) break;
        recentHelp.delete(oldestKey);
    }
}

function getHelpSnapshotKey(lands: any[]): string {
    return (Array.isArray(lands) ? lands : []).map((land: any) => {
        const plant: any = land && land.plant;
        const phase: any = plant && Array.isArray(plant.phases) ? getCurrentPhase(plant.phases, false, '', toNum(plant && plant.id)) : null;
        const weeds: string = (plant && Array.isArray(plant.weed_owners) ? plant.weed_owners : []).map(toNum).join(',');
        const insects: string = (plant && Array.isArray(plant.insect_owners) ? plant.insect_owners : []).map(toNum).join(',');
        return [
            toNum(land && land.id),
            toNum(plant && plant.id),
            toNum(phase && phase.phase),
            toNum(plant && plant.dry_num),
            weeds,
            insects,
        ].join(':');
    }).join('|');
}

function filterRecentHelp(hostGid: number, landIds: number[], snapshotKey: string): number[] {
    const now = Date.now();
    pruneRecentHelp(now);
    return [...new Set<number>(landIds.map((id: any) => toNum(id)).filter((id: number) => id > 0))].filter((landId: number) => {
        const key = getHelpKey(hostGid, landId);
        const entry = recentHelp.get(key);
        if (!entry || entry.expiresAt <= now) return true;
        if (entry.snapshotKey !== snapshotKey) {
            recentHelp.delete(key);
            return true;
        }
        return false;
    });
}

function markRecentHelp(hostGid: number, landIds: number[], state: RecentHelpEntry['state'], ttlMs: number, snapshotKey: string): void {
    const expiresAt = Date.now() + ttlMs;
    for (const landId of landIds) recentHelp.set(getHelpKey(hostGid, landId), { state, snapshotKey, expiresAt });
    pruneRecentHelp();
}

function releaseRecentHelp(hostGid: number, landIds: number[]): void {
    for (const landId of landIds) recentHelp.delete(getHelpKey(hostGid, landId));
}

function getFriendsListCacheTtlMs(): number {
    const sec: number = Number(getFriendsListCacheTtlSec ? getFriendsListCacheTtlSec() : 0);
    if (!Number.isFinite(sec) || sec <= 0) return 60 * 1000;
    return Math.max(10 * 1000, sec * 1000);
}

// ============ 错误处理 ============

function isEnterFarmBannedError(error: any): boolean {
    const message: string = String((error && error.message) || error || '');
    if (!message) return false;
    return message.includes('1002003');
}

function parseRpcErrorCode(error: any): number {
    const message: string = String((error && error.message) || error || '');
    const match: RegExpMatchArray | null = message.match(/code=(\d+)/i);
    return match ? (Number.parseInt(match[1], 10) || 0) : 0;
}

function isTransientNetworkError(error: any): boolean {
    const message: string = String((error && error.message) || error || '');
    if (!message) return false;
    return [
        '连接未打开',
        '请求超时',
        '请求已中断',
        '连接关闭',
        '连接已在加密途中关闭',
        'worker exited',
    ].some(keyword => message.includes(keyword));
}

function isInvalidFriendAccessError(error: any): boolean {
    const message: string = String((error && error.message) || error || '');
    if (!message || isEnterFarmBannedError(error) || isTransientNetworkError(error)) {
        return false;
    }

    const lowerMessage: string = message.toLowerCase();
    const hasInvalidKeyword: boolean = [
        '无效',
        '不存在',
        '删除',
        '关系',
        'not found',
        'invalid',
        'not friend',
        'friend',
    ].some(keyword => lowerMessage.includes(keyword.toLowerCase()));

    return hasInvalidKeyword && parseRpcErrorCode(error) > 0;
}

function addFriendToBlacklist(friendGid: any, friendName: string, reason: string = ''): boolean {
    const gid: number = toNum(friendGid);
    if (!gid) return false;
    const accountId: string = process.env.FARM_ACCOUNT_ID || '';
    const currentList: any = getFriendBlacklist(accountId);
    const current: number[] = Array.isArray(currentList) ? currentList : [];
    if (current.includes(gid)) return false;

    const sent: boolean = postToMaster({
        type: 'friend_blacklist_add',
        gid,
        friendName: friendName || `GID:${gid}`,
        reason: String(reason || ''),
    });
    if (!sent) return false;

    logWarn('好友', `检测到封禁好友，已自动加入黑名单: ${friendName || `GID:${gid}`}`, {
        module: 'friend',
        event: '加黑名单',
        result: 'auto_blocked',
        friendName: friendName || `GID:${gid}`,
        friendGid: gid,
        reason: String(reason || ''),
    });
    return true;
}

export function handleFriendEnterError(friendGid: any, friendName: string, error: any): { handled: boolean; kind: string } {
    const gid: number = toNum(friendGid);
    const displayName: string = String(friendName || '').trim() || `GID:${gid}`;
    const reason: string = String((error && error.message) || error || '');
    if (isEnterFarmBannedError(error)) {
        addFriendToBlacklist(gid, displayName, reason);
        return { handled: true, kind: 'blacklist' };
    }
    if (isInvalidFriendAccessError(error)) {
        removeKnownFriendGid(gid, displayName, reason);
        return { handled: true, kind: 'invalid_removed' };
    }
    return { handled: false, kind: 'error' };
}

// ============ 安静时段 ============

export function parseTimeToMinutes(timeStr: string): number | null {
    const m: RegExpMatchArray | null = String(timeStr || '').match(/^(\d{1,2}):(\d{1,2})$/);
    if (!m) return null;
    const h: number = Number.parseInt(m[1], 10);
    const min: number = Number.parseInt(m[2], 10);
    if (Number.isNaN(h) || Number.isNaN(min) || h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
}

export function inFriendQuietHours(now?: Date): boolean {
    const cfg: any = getFriendQuietHours();
    if (!cfg || !cfg.enabled) return false;

    const start: number | null = parseTimeToMinutes(cfg.start);
    const end: number | null = parseTimeToMinutes(cfg.end);
    if (start === null || end === null) return false;

    const cur: number = now instanceof Date
        ? getSystemClockMinutes(now.getTime())
        : getSystemClockMinutes();
    if (start === end) return true; // 起止相同视为全天静默
    if (start < end) return cur >= start && cur < end;
    return cur >= start || cur < end; // 跨天时段
}

export function inFarmQuietHours(now?: Date): boolean {
    if (!inFriendQuietHours(now)) return false;
    const cfg: any = getFriendQuietHours();
    return cfg.continueFarm === false;
}

// ============ 好友土地分析 ============

interface AnalyzeResult {
    stealable: number[];
    stealableInfo: any[];
    needWater: number[];
    needWeed: number[];
    needBug: number[];
    canPutWeed: number[];
    canPutBug: number[];
}

interface AnalyzeOptions {
    plantBlacklist?: number[] | null;
}

export function analyzeFriendLands(lands: any[], myGid: number, friendName: string = '', options: AnalyzeOptions = {}): AnalyzeResult {
    const { plantBlacklist = null } = options;
    const result: AnalyzeResult = {
        stealable: [],   // 可偷
        stealableInfo: [],  // 可偷植物信息 { landId, plantId, name }
        needWater: [],   // 需要浇水
        needWeed: [],    // 需要除草
        needBug: [],     // 需要除虫
        canPutWeed: [],  // 可以放草
        canPutBug: [],   // 可以放虫
    };
    const landsMap: any = buildLandMap(lands);

    for (const land of lands) {
        const id: number = toNum(land.id);
        if (isOccupiedSlaveLand(land, landsMap)) {
            continue;
        }
        const plant: any = land.plant;

        if (!plant || !plant.phases || plant.phases.length === 0) {
            continue;
        }

        const currentPhase: any = getCurrentPhase(plant.phases, false, `[${friendName}]土地#${id}`, toNum(plant.id));
        if (!currentPhase) {
            continue;
        }
        const phaseVal: number = currentPhase.phase;

        if (phaseVal === PlantPhase.MATURE) {
            if (plant.stealable) {
                const plantId: number = toNum(plant.id);
                const plantName: string = getPlantName(plantId) || plant.name || '未知';

                // 获取种子ID用于黑名单检查（前端黑名单使用seedId）
                const plantCfg: any = getPlantById(plantId);
                const seedId: number = plantCfg ? toNum(plantCfg.seed_id) : 0;

                // 蔬菜黑名单过滤 - 使用seedId检查
                if (plantBlacklist && seedId > 0 && plantBlacklist.includes(seedId)) {
                    // log('好友', `${friendName} 土地#${id}: ${plantName}(${plantId},种子${seedId}) 被蔬菜黑名单过滤跳过`,
                    //     {
                    //     module: 'friend', event: '蔬菜黑名单跳过', friendName, landId: id, plantId, seedId, plantName
                    // });
                    continue;
                }
                result.stealable.push(id);
                result.stealableInfo.push({ landId: id, plantId, name: plantName });
            }
            continue;
        }

        if (phaseVal === PlantPhase.DEAD) continue;

        // 帮助操作
        const statusFlags = getPlantStatusFlags(plant, currentPhase);
        if (statusFlags.needWater) result.needWater.push(id);
        if (statusFlags.needWeed) result.needWeed.push(id);
        if (statusFlags.needBug) result.needBug.push(id);

        // 捣乱操作: 检查是否可以放草/放虫
        // 条件: 植物未成熟 + 没有草/虫且我没放过 + 每块地最多2个草/虫
        if (phaseVal !== PlantPhase.MATURE) {
            const weedOwners: number[] = plant.weed_owners || [];
            const insectOwners: number[] = plant.insect_owners || [];
            const iAlreadyPutWeed: boolean = weedOwners.some((gid: number) => toNum(gid) === myGid);
            const iAlreadyPutBug: boolean = insectOwners.some((gid: number) => toNum(gid) === myGid);

            // 每块地最多2个草/虫，且我没放过
            if (weedOwners.length < 2 && !iAlreadyPutWeed) {
                result.canPutWeed.push(id);
            }
            if (insectOwners.length < 2 && !iAlreadyPutBug) {
                result.canPutBug.push(id);
            }
        }
    }
    return result;
}

// ============ 好友列表与土地详情 ============

export type FriendPetState = 'protect' | 'other' | 'none' | 'unknown';

/**
 * 好友上场宠物的展示信息，数据全部来自按天缓存（进好友农场时顺手写入 + 每日同步补齐），
 * 为了展示不会额外发任何 RPC；当天还没确认过的好友是 unknown，交由每日同步补齐。
 */
export function buildFriendPetView(friendGid: any): { petState: FriendPetState; pet: any } {
    if (getFriendDogState(friendGid) === 'unknown') return { petState: 'unknown', pet: null };
    const dogId: number = getFriendDogId(friendGid);
    // 当天确认过但没有上场狗，同样是有效结论
    if (dogId <= 0) return { petState: 'none', pet: null };
    const metadata: any = getItemById(dogId);
    return {
        petState: dogId === PROTECT_DOG_ID ? 'protect' : 'other',
        pet: {
            id: String(dogId),
            name: String(metadata?.name || `宠物 ${dogId}`),
            image: getItemImageById(dogId) || '',
        },
    };
}

// 延迟引用密友服务，避免和好友列表工具循环依赖
let _closeFriendService: any = null;
function closeFriendRef(): any {
    if (!_closeFriendService) _closeFriendService = require('../close-friend');
    return _closeFriendService;
}

// 宠物结论随时会被 Enter 回包刷新，所以不写进好友列表缓存，只在返回前附加
function withFriendPetView(list: any[]): any[] {
    return (Array.isArray(list) ? list : []).map((friend: any) => ({ ...friend, ...buildFriendPetView(friend.gid) }));
}

/** 好友列表附带密友等级与帮收/帮种权限（来自最近一次 GetCloseFriends，不额外发请求）。 */
function withCloseFriendView(list: any[]): any[] {
    const map: Map<number, any> = closeFriendRef().getCachedCloseFriendMap();
    return (Array.isArray(list) ? list : []).map((friend: any) => {
        const info: any = map.get(toNum(friend && friend.gid));
        if (!info) {
            return {
                ...friend,
                closeFriend: null,
                closeFriendLevel: 0,
                closeFriendType: 0,
                closeFriendTypeName: '',
                closeFriendRemark: '',
                closeFriendPrivilegeSetting: null,
                closeFriendCanHelpHarvest: false,
                closeFriendCanHelpPlant: false,
            };
        }
        return {
            ...friend,
            closeFriend: {
                relationType: toNum(info.relationType),
                relationTypeName: String(info.relationTypeName || ''),
                relationLevel: toNum(info.relationLevel),
                remark: String(info.remark || ''),
                privilegeSetting: info.privilegeSetting || null,
            },
            closeFriendLevel: toNum(info.relationLevel),
            closeFriendType: toNum(info.relationType),
            closeFriendTypeName: String(info.relationTypeName || ''),
            closeFriendRemark: String(info.remark || ''),
            closeFriendPrivilegeSetting: info.privilegeSetting || null,
            closeFriendCanHelpHarvest: !!info.canHelpHarvest,
            closeFriendCanHelpPlant: !!info.canHelpPlant,
        };
    });
}

/**
 * 获取好友列表 (供面板)
 *
 * 只按 GID 排除自己，不按昵称过滤：微信侧没设昵称的好友会被游戏自动赋名「小小农夫」，
 * 按名字剔掉会把这类真实好友整批丢掉（面板看不到、也不会去偷菜/帮忙）。
 * 排除自己本来就靠 GID，昵称那一刀是多余的，而且牧场好友列表从来没有这条判断。
 */
export function cacheFriendsListFromReply(reply: any): any[] {
    const state: any = getUserState();
    const accountId: string = String(state?.accountId || process.env.FARM_ACCOUNT_ID || '').trim();
    const plantBlacklist: number[] = getPlantBlacklist(accountId);
    const result: any[] = extractReplyFriends(reply)
        .filter((f: any) => toNum(f.gid) !== state.gid)
        .map((f: any) => {
            const gid: number = toNum(f.gid);
            return {
                gid,
                name: f.remark || f.name || `GID:${gid}`,
                avatarUrl: String(f.avatar_url || '').trim(),
                level: toNum(f.level),
                gold: toNum(f.gold),
                // GetAll 回包 GameFriend.intimacy.value（field 29 / 内层 field 3），无该字段时为 0。
                intimacy: toNum(f.intimacy?.value),
                plant: f.plant ? {
                    stealNum: reconcileServerStealNum(
                        accountId,
                        gid,
                        toNum(f.plant.steal_plant_num),
                        toNum(f.plant.ripe_fruit_id),
                        plantBlacklist,
                    ),
                    dryNum: toNum(f.plant.dry_num),
                    weedNum: toNum(f.plant.weed_num),
                    insectNum: toNum(f.plant.insect_num),
                } : null,
                weather: f.weather ? {
                    type: toNum(f.weather.weather_type),
                    status: toNum(f.weather.status),
                    beginTime: toNum(f.weather.begin_time),
                    endTime: toNum(f.weather.end_time),
                    source: toNum(f.weather.source),
                    field8: toNum(f.weather.field_8),
                    friendMarker: toNum(f.weather.field_9),
                } : null,
            };
        })
        .sort((a: any, b: any) => {
            // 固定顺序：先按名称，再按 GID，避免刷新时顺序抖动
            const an: string = String(a.name || '');
            const bn: string = String(b.name || '');
            const byName: number = an.localeCompare(bn, 'zh-CN');
            if (byName !== 0) return byName;
            return Number(a.gid || 0) - Number(b.gid || 0);
        });

    friendsListCache = result;
    friendsListCacheTime = Date.now();
    if (result.length > 0) savePersistedFriendsCache(result);
    return result;
}

export async function getFriendsList(forceSync: boolean = false, priority: 'low' | 'normal' = 'normal', propagateErrors: boolean = false): Promise<any[]> {
    try {
        try {
            await closeFriendRef().ensureCloseFriendViewMap(forceSync);
        } catch { /* 密友读取失败不影响好友列表 */ }
        // 检查缓存
        const now: number = Date.now();
        if (!forceSync && friendsListCache && (now - friendsListCacheTime) < getFriendsListCacheTtlMs()) {
            return withCloseFriendView(withFriendPetView(friendsListCache));
        }

        log('好友', '开始获取好友列表', {
            module: 'friend',
            event: '获取好友列表',
        });
        const reply: any = await getAllFriends(forceSync, priority);
        const result: any[] = cacheFriendsListFromReply(reply);

        log('好友', `获取好友列表成功，共 ${result.length} 位好友`, {
            module: 'friend',
            event: '获取好友列表',
            result: 'ok',
            count: result.length,
        });
        return withCloseFriendView(withFriendPetView(result));
    } catch (e: any) {
        log('好友', `获取好友列表失败: ${e.message}`, {
            module: 'friend',
            event: '获取好友列表',
            result: 'error',
            error: e.message,
        });
        if (propagateErrors) throw e;
        return [];
    }
}

export function getFriendsListCacheOnly(): any[] {
    const base: any[] = Array.isArray(friendsListCache) ? friendsListCache : loadPersistedFriendsCache();
    if (!Array.isArray(base) || base.length === 0) return [];
    return withCloseFriendView(withFriendPetView(base));
}

function patchCachedFriendPlant(
    friendGid: number,
    patch: Partial<{ stealNum: number; dryNum: number; weedNum: number; insectNum: number }>,
): void {
    const gid: number = toNum(friendGid);
    if (!gid || !Array.isArray(friendsListCache) || friendsListCache.length === 0) return;
    const idx: number = friendsListCache.findIndex((item: any) => toNum(item?.gid) === gid);
    if (idx < 0) return;
    const prev = friendsListCache[idx];
    const prevPlant = prev?.plant || { stealNum: 0, dryNum: 0, weedNum: 0, insectNum: 0 };
    friendsListCache[idx] = {
        ...prev,
        plant: {
            stealNum: patch.stealNum !== undefined ? Math.max(0, toNum(patch.stealNum)) : toNum(prevPlant.stealNum),
            dryNum: patch.dryNum !== undefined ? Math.max(0, toNum(patch.dryNum)) : toNum(prevPlant.dryNum),
            weedNum: patch.weedNum !== undefined ? Math.max(0, toNum(patch.weedNum)) : toNum(prevPlant.weedNum),
            insectNum: patch.insectNum !== undefined ? Math.max(0, toNum(patch.insectNum)) : toNum(prevPlant.insectNum),
        },
    };
}

/**
 * 获取指定好友的农田详情 (进入-获取-离开)
 */
export async function getFriendLandsDetail(friendGid: number, propagateErrors: boolean = false): Promise<any> {
    let entered = false;
    try {
        const enterReply: any = await enterFriendFarm(friendGid);
        entered = true;
        const lands: any[] = enterReply.lands || [];
        const state: any = getUserState();
        const accountId: string = String(state?.accountId || process.env.FARM_ACCOUNT_ID || '').trim();
        const plantBlacklist: number[] = getPlantBlacklist(accountId);
        const analyzed: AnalyzeResult = analyzeFriendLands(lands, state.gid, '', { plantBlacklist });
        const plantIdByLand: Map<number, number> = new Map<number, number>(
            analyzed.stealableInfo.map((info: any) => [toNum(info.landId), toNum(info.plantId)]),
        );
        const activeStealable: number[] = filterCoolingStealLands(friendGid, analyzed.stealable, plantIdByLand);
        const activeStealableSet: Set<number> = new Set<number>(activeStealable);
        const effectiveAnalyzed: AnalyzeResult = {
            ...analyzed,
            stealable: activeStealable,
            stealableInfo: analyzed.stealableInfo.filter((info: any) => activeStealableSet.has(toNum(info.landId))),
        };
        patchCachedFriendPlant(friendGid, {
            stealNum: activeStealable.length,
            dryNum: effectiveAnalyzed.needWater.length,
            weedNum: effectiveAnalyzed.needWeed.length,
            insectNum: effectiveAnalyzed.needBug.length,
        });
        recordVerifiedFriendSteal(accountId, friendGid, activeStealable.length, { plantBlacklist });

        const nowSec: number = getServerTimeSec();
        const landsMap: any = buildLandMap(lands);
        const landsList: any[] = lands.map((land: any) => buildLandDetail(land, {
            friendMode: true,
            landsMap,
            nowSec,
            stealableLandIds: activeStealableSet,
        }));

        return {
            lands: landsList,
            summary: effectiveAnalyzed,
            career: await getCareerInfoOrNull(friendGid, propagateErrors),
        };
    } finally {
        if (entered) await leaveFriendFarm(friendGid);
    }
}

// ============ 批量操作与面板操作 ============

export interface StealRunResult {
    /** 实际摘到的地块数。 */
    ok: number;
    /** 实际摘到的地块 ID。 */
    okLandIds: number[];
    /** 被服务端判定「已被摘走」(1001040) 的地块数。 */
    gone: number;
}

/**
 * 偷菜执行：批量优先，失败再降级逐块。
 *
 * 关键差别是它能认出 `1001040`（果实已被摘走）——那不是异常，而是正常竞态，
 * 不再原样重试：命中的地块记进短冷却，下一轮巡查连请求都不发，
 * 避免快照仍写 `stealable = true` 时每 12~15 秒重发一次注定失败的 Harvest。
 */
export async function runStealWithFallback(
    friendGid: number,
    landIds: number[],
    plantIdByLand: Map<number, number> | null = null,
    propagateErrors: boolean = false,
): Promise<StealRunResult> {
    const target: number[] = [...new Set((Array.isArray(landIds) ? landIds : []).map((id: any) => toNum(id)).filter((id: number) => id > 0))];
    if (target.length === 0) return { ok: 0, okLandIds: [], gone: 0 };

    const plantIdOf = (landId: number): number => (plantIdByLand ? Number(plantIdByLand.get(landId) || 0) : 0);
    const markGone = (landId: number): void => markStealLandGone(friendGid, landId, plantIdOf(landId));

    const runSingle = async (landId: number): Promise<'ok' | 'gone' | 'failed'> => {
        try {
            const outcome = await stealHarvest(friendGid, [landId]);
            if (outcome.effect === 'confirmed') return 'ok';
            markGone(landId);
            return 'gone';
        } catch (error) {
            if (propagateErrors) throw error;
            return 'failed';
        }
    };

    let batch: any;
    try {
        batch = await stealHarvest(friendGid, target);
    } catch (error) {
        if (propagateErrors) throw error;
        // 连接异常或未知错误：沿用原有行为，逐块重试一次。
        let ok: number = 0;
        let gone: number = 0;
        const okLandIds: number[] = [];
        for (const landId of target) {
            const result = await runSingle(landId);
            if (result === 'ok') { ok++; okLandIds.push(landId); }
            else if (result === 'gone') gone++;
            await sleep(100);
        }
        return { ok, okLandIds, gone };
    }

    if (batch.effect === 'confirmed') {
        const confirmed: number[] = Array.isArray(batch.landIds) ? batch.landIds : [];
        return { ok: confirmed.length, okLandIds: confirmed, gone: 0 };
    }

    // 整批都是「已被摘走」：服务端只回一个错误码、不说是哪块地，逐块确认一次拿到准确清单。
    // 这一步每块地只会跑一次，之后进冷却，不会像原实现那样每轮都翻倍发请求。
    let ok: number = 0;
    let gone: number = 0;
    const okLandIds: number[] = [];
    for (const landId of target) {
        const result = await runSingle(landId);
        if (result === 'ok') { ok++; okLandIds.push(landId); }
        else if (result === 'gone') gone++;
        await sleep(100);
    }
    return { ok, okLandIds, gone };
}

// ============ 批量操作与面板操作 ============

export async function runBatchWithFallback(
    ids: number[],
    batchFn: (ids: number[]) => Promise<any>,
    singleFn: (ids: number[]) => Promise<any>,
    propagateErrors: boolean = false,
): Promise<number> {
    const target: number[] = Array.isArray(ids) ? ids.filter(Boolean) : [];
    if (target.length === 0) return 0;
    try {
        await batchFn(target);
        return target.length;
    } catch (error) {
        if (propagateErrors || isInvalidFriendAccessError(error)) throw error;
        let ok: number = 0;
        for (const landId of target) {
            try {
                await singleFn([landId]);
                ok++;
            } catch (error) {
                if (propagateErrors || isInvalidFriendAccessError(error)) throw error;
                /* ignore */
            }
            await sleep(100);
        }
        return ok;
    }
}

function emptyFarmingOutcome(effect: FarmingOutcome['effect'] = 'noop'): FarmingOutcome {
    return { effect, operationCount: 0, landCount: 0, landIds: [], operationLimits: [], dogSkillGiftCount: 0 };
}

function mergeFarmingOutcomes(outcomes: FarmingOutcome[]): FarmingOutcome {
    const confirmed = outcomes.filter((outcome: FarmingOutcome) => outcome.effect === 'confirmed');
    const landIds = [...new Set(confirmed.flatMap((outcome: FarmingOutcome) => outcome.landIds || []))];
    const operationLimits = confirmed.flatMap((outcome: FarmingOutcome) => outcome.operationLimits || []);
    return {
        effect: confirmed.length > 0 ? 'confirmed' : (outcomes.some((outcome: FarmingOutcome) => outcome.effect === 'uncertain') ? 'uncertain' : 'noop'),
        operationCount: confirmed.reduce((sum: number, outcome: FarmingOutcome) => sum + (Number(outcome.operationCount) || 0), 0),
        landCount: landIds.length,
        landIds,
        operationLimits,
        dogSkillGiftCount: outcomes.reduce((sum: number, outcome: FarmingOutcome) => sum + (Number(outcome.dogSkillGiftCount) || 0), 0),
    };
}

async function runFarmingWithFallback(
    hostGid: number,
    ids: number[],
    stopWhenExpLimit: boolean = false,
    snapshotKey: string = '',
    propagateErrors: boolean = false,
): Promise<FarmingOutcome> {
    const target: number[] = filterRecentHelp(hostGid, Array.isArray(ids) ? ids : [], snapshotKey);
    if (target.length === 0) return emptyFarmingOutcome();
    markRecentHelp(hostGid, target, 'in_flight', HELP_IN_FLIGHT_TTL_MS, snapshotKey);
    try {
        const batch: FarmingOutcome = await helpFarming(hostGid, target, stopWhenExpLimit);
        if (batch.effect === 'noop') {
            markRecentHelp(hostGid, target, 'noop', HELP_RESULT_TTL_MS, snapshotKey);
            return batch;
        }
        if (batch.effect === 'confirmed') {
            markRecentHelp(hostGid, batch.landIds, 'confirmed', HELP_RESULT_TTL_MS, snapshotKey);
        }
        const unconfirmed = target.filter((landId: number) => !batch.landIds.includes(landId));
        releaseRecentHelp(hostGid, unconfirmed);
        return batch;
    } catch (error) {
        if (propagateErrors) throw error;
        releaseRecentHelp(hostGid, target);
        const outcomes: FarmingOutcome[] = [];
        for (const landId of target) {
            markRecentHelp(hostGid, [landId], 'in_flight', HELP_IN_FLIGHT_TTL_MS, snapshotKey);
            try {
                const outcome: FarmingOutcome = await helpFarming(hostGid, [landId], stopWhenExpLimit);
                outcomes.push(outcome);
                if (outcome.effect === 'noop') markRecentHelp(hostGid, [landId], 'noop', HELP_RESULT_TTL_MS, snapshotKey);
                else if (outcome.effect === 'confirmed') markRecentHelp(hostGid, outcome.landIds, 'confirmed', HELP_RESULT_TTL_MS, snapshotKey);
                else releaseRecentHelp(hostGid, [landId]);
            } catch (error) {
                if (propagateErrors) throw error;
                releaseRecentHelp(hostGid, [landId]);
            }
            await sleep(100);
        }
        return mergeFarmingOutcomes(outcomes);
    }
}

/**
 * 面板手动好友操作（单个好友）
 * opType: 'steal' | 'water' | 'weed' | 'bug' | 'bad'
 */
export async function doFriendOperation(friendGid: any, opType: string, propagateErrors: boolean = false): Promise<any> {
    const gid: number = toNum(friendGid);
    if (!gid) return { ok: false, message: '无效好友ID', opType };
    if (opType === 'bad' && schedulerRef().isBadOperationLimitReached()) {
        return {
            ok: true,
            opType,
            count: 0,
            bugCount: 0,
            weedCount: 0,
            message: '今日放虫/放草次数已达上限',
        };
    }

    let enterReply: any;
    try {
        enterReply = await enterFriendFarm(gid);
    } catch (e: any) {
        const handled: { handled: boolean; kind: string } = handleFriendEnterError(gid, `GID:${gid}`, e);
        if (handled.handled && handled.kind === 'blacklist') {
            return { ok: true, opType, count: 0, message: '好友已自动加入黑名单' };
        }
        if (handled.handled && handled.kind === 'invalid_removed') {
            return { ok: true, opType, count: 0, message: '好友 GID 已失效，已自动移出已知列表' };
        }
        if (propagateErrors) throw e;
        return { ok: false, message: `进入好友农场失败: ${e.message}`, opType };
    }

    try {
        const lands: any[] = enterReply.lands || [];
        const state: any = getUserState();
        const accountId: string = String(state?.accountId || process.env.FARM_ACCOUNT_ID || '').trim();
        const plantBlacklist: number[] = getPlantBlacklist(accountId);
        const status: AnalyzeResult = analyzeFriendLands(lands, state.gid, '', { plantBlacklist });
        let count: number = 0;

        if (opType === 'steal') {
            const remainingPlant = {
                stealNum: 0,
                dryNum: status.needWater.length,
                weedNum: status.needWeed.length,
                insectNum: status.needBug.length,
            };
            if (!status.stealable.length) {
                patchCachedFriendPlant(gid, remainingPlant);
                recordVerifiedFriendSteal(accountId, gid, 0, { plantBlacklist });
                return { ok: true, opType, count: 0, message: '没有可偷取土地', remainingPlant };
            }
            const target: number[] = status.stealable;
            const plantIdByLand: Map<number, number> = new Map<number, number>(
                status.stealableInfo.map((info: any) => [toNum(info.landId), toNum(info.plantId)]),
            );
            // 手动点击不受短冷却限制：用户明确要试一次，就真的发一次请求。
            const outcome: StealRunResult = await runStealWithFallback(gid, target, plantIdByLand, propagateErrors);
            count = outcome.ok;
            const remainingStealable: number = Math.max(0, target.length - outcome.ok - outcome.gone);
            remainingPlant.stealNum = remainingStealable;
            patchCachedFriendPlant(gid, remainingPlant);
            recordVerifiedFriendSteal(accountId, gid, remainingStealable, { plantBlacklist });
            if (count > 0) {
                recordOperation('steal', count);
                // 手动偷取成功后立即尝试出售一次果实
                try {
                    await sellAllFruits();
                } catch (e: any) {
                    logWarn('仓库', `手动偷取后自动出售失败: ${e.message}`, {
                        module: 'warehouse',
                        event: '偷菜后出售',
                        result: 'error',
                        mode: 'manual',
                    });
                }
            }
            const message: string = count > 0
                ? `偷取完成 ${count} 块`
                : (outcome.gone > 0 ? '去晚了，果实已被摘走' : '没有偷到果实');
            return { ok: true, opType, count, message, remainingPlant };
        }

        if (opType === 'farming' || opType === 'water' || opType === 'weed' || opType === 'bug') {
            const remainingPlant = {
                stealNum: status.stealable.length,
                dryNum: (opType === 'water' || opType === 'farming') ? 0 : status.needWater.length,
                weedNum: (opType === 'weed' || opType === 'farming') ? 0 : status.needWeed.length,
                insectNum: (opType === 'bug' || opType === 'farming') ? 0 : status.needBug.length,
            };
            patchCachedFriendPlant(gid, remainingPlant);
            const landIds: number[] = opType === 'farming'
                ? [...new Set([...status.needWeed, ...status.needBug, ...status.needWater])]
                : opType === 'water' ? status.needWater
                : opType === 'weed' ? status.needWeed
                : status.needBug;
            if (!landIds.length) return { ok: true, opType, count: 0, message: '没有需要照顾的土地', remainingPlant };
            const outcome: FarmingOutcome = await runFarmingWithFallback(gid, landIds, false, getHelpSnapshotKey(lands), propagateErrors);
            count = outcome.landCount;
            if (outcome.operationCount > 0) recordOperation('helpFarming', outcome.operationCount);
            return {
                ok: true,
                opType,
                count,
                landCount: outcome.landCount,
                operationCount: outcome.operationCount,
                dogSkillGiftCount: outcome.dogSkillGiftCount,
                remainingPlant,
                message: `一键务农完成 ${outcome.landCount} 块 / ${outcome.operationCount} 项操作${outcome.dogSkillGiftCount > 0 ? `，自动获得同气连枝礼包 x${outcome.dogSkillGiftCount}` : ''}`,
            };
        }

        if (opType === 'helpHarvest' || opType === 'helpPlant') {
            let canHelp: { canHelpPlant: boolean; canHelpHarvest: boolean };
            try {
                canHelp = await checkCanHelp(gid);
            } catch (e: any) {
                if (propagateErrors || isInvalidFriendAccessError(e)) throw e;
                return { ok: false, opType, count: 0, message: `查询帮收/帮种资格失败: ${e.message}` };
            }
            if (opType === 'helpHarvest') {
                if (!canHelp.canHelpHarvest) {
                    return { ok: true, opType, count: 0, message: '密友等级未达到4级，或对方已关闭帮收权限' };
                }
                const target: number[] = collectHelpHarvestLandIds(lands);
                if (target.length === 0) return { ok: true, opType, count: 0, message: '没有可帮收的成熟作物' };
                count = await runBatchWithFallback(
                    target,
                    (ids: number[]) => helpHarvest(gid, ids),
                    (ids: number[]) => helpHarvest(gid, ids),
                    propagateErrors,
                );
                return { ok: true, opType, count, message: `帮收完成 ${count} 块` };
            }
            if (!canHelp.canHelpPlant) {
                return { ok: true, opType, count: 0, message: '密友等级未达到4级，或对方已关闭帮种权限' };
            }
            const emptyIds: number[] = collectHelpPlantLandIds(lands);
            if (emptyIds.length === 0) return { ok: true, opType, count: 0, message: '没有可帮种空地' };
            const plantPlans: Array<{ seedId: number; landIds: number[] }> = await buildHelpPlantLayouts(emptyIds);
            if (plantPlans.length === 0) return { ok: true, opType, count: 0, message: '背包没有可用种子' };
            for (const plan of plantPlans) {
                await helpPlant(gid, plan.seedId, plan.landIds);
                count += plan.landIds.length;
                if (count < MAX_CLOSE_HELP_PLANT_LAYOUTS) await randomDelay(220, 380);
            }
            return { ok: true, opType, count, message: `帮种完成 ${count} 块` };
        }

        if (opType === 'bad') {
            let bugCount: number = 0;
            let weedCount: number = 0;
            if (!status.canPutBug.length && !status.canPutWeed.length) {
                return { ok: true, opType, count: 0, bugCount: 0, weedCount: 0, message: '没有可捣乱土地' };
            }

            // 手动捣乱不依赖预检查，逐块执行（与 terminal-farm-main 保持一致）
            let failDetails: string[] = [];
            if (status.canPutWeed.length) {
                const weedRet: { ok: number; failed: any[]; limitReached?: boolean } = await putWeedsDetailed(gid, status.canPutWeed, propagateErrors);
                weedCount = weedRet.ok;
                failDetails = failDetails.concat((weedRet.failed || []).map((f: any) => `放草#${f.landId}:${f.reason}`));
                if (weedCount > 0) recordOperation('weed', weedCount);
            }
            if (!schedulerRef().isBadOperationLimitReached() && status.canPutBug.length) {
                const bugRet: { ok: number; failed: any[]; limitReached?: boolean } = await putInsectsDetailed(gid, status.canPutBug, propagateErrors);
                bugCount = bugRet.ok;
                failDetails = failDetails.concat((bugRet.failed || []).map((f: any) => `放虫#${f.landId}:${f.reason}`));
                if (bugCount > 0) recordOperation('bug', bugCount);
            }
            count = bugCount + weedCount;
            if (schedulerRef().isBadOperationLimitReached()) {
                return {
                    ok: true,
                    opType,
                    count,
                    bugCount,
                    weedCount,
                    message: '今日放虫/放草次数已达上限',
                };
            }
            if (count <= 0) {
                const reasonPreview: string = failDetails.slice(0, 2).join(' | ');
                return {
                    ok: true,
                    opType,
                    count: 0,
                    bugCount,
                    weedCount,
                    message: reasonPreview ? `捣乱失败: ${reasonPreview}` : '捣乱失败或今日次数已用完'
                };
            }
            return { ok: true, opType, count, bugCount, weedCount, message: `捣乱完成 虫${bugCount}/草${weedCount}` };
        }

        return { ok: false, opType, count: 0, message: '未知操作类型' };
    } catch (e: any) {
        if (propagateErrors) throw e;
        return { ok: false, opType, count: 0, message: e.message || '操作失败' };
    } finally {
        try { await leaveFriendFarm(gid); } catch { /* ignore */ }
    }
}

// ============ 密友 4 级帮收 / 帮种 ============

const MAX_CLOSE_HELP_PLANT_LAYOUTS = 12;

/** 密友帮收：好友农场里所有已成熟、非副产占地的作物都可帮收（不只限可偷的）。 */
function collectHelpHarvestLandIds(lands: any[]): number[] {
    const landMap: any = buildLandMap(lands);
    const ids: number[] = [];
    for (const land of Array.isArray(lands) ? lands : []) {
        const id: number = toNum(land && land.id);
        if (id <= 0 || !land.unlocked || isOccupiedSlaveLand(land, landMap)) continue;
        const plant: any = land.plant;
        if (!plant || !Array.isArray(plant.phases) || plant.phases.length === 0) continue;
        const phase: any = getCurrentPhase(plant.phases, false, '', toNum(plant.id));
        if (!phase || toNum(phase.phase) !== toNum(PlantPhase.MATURE)) continue;
        ids.push(id);
    }
    return [...new Set<number>(ids)];
}

/** 密友帮种：只挑已解锁、没有作物、也不是多格作物副产占地的空地。 */
function collectHelpPlantLandIds(lands: any[]): number[] {
    const landMap: any = buildLandMap(lands);
    const ids: number[] = [];
    for (const land of Array.isArray(lands) ? lands : []) {
        const id: number = toNum(land && land.id);
        if (id <= 0 || !land.unlocked || land.is_shared || isOccupiedSlaveLand(land, landMap)) continue;
        if (land.plant && toNum(land.plant.id) > 0) continue;
        ids.push(id);
    }
    return [...new Set<number>(ids)].sort((a, b) => a - b);
}

/**
 * 帮种使用自己背包里的种子：优先按「背包种子优先顺序」选，其次等级降序。
 * 多格作物复用自有农田的落位算法，尽量把空地排满。
 */
async function buildHelpPlantLayouts(emptyLandIds: number[]): Promise<Array<{ seedId: number; landIds: number[] }>> {
    if (!Array.isArray(emptyLandIds) || emptyLandIds.length === 0) return [];
    try {
        const { getBagSeeds } = require('../warehouse');
        const { sortBagSeedsForPlanting } = require('../farm/planting');
        const { buildPlantingLayouts, selectNonOverlappingLayouts } = require('../farm/land-analysis');
        const bagSeeds: any[] = await getBagSeeds();
        const sortedSeeds: any[] = sortBagSeedsForPlanting(
            (Array.isArray(bagSeeds) ? bagSeeds : []).filter((seed: any) => toNum(seed && seed.count) > 0),
            getBagSeedPriority ? getBagSeedPriority() : [],
        );
        const remaining: number[] = [...new Set<number>(emptyLandIds)];
        const plans: Array<{ seedId: number; landIds: number[] }> = [];
        for (const seed of sortedSeeds) {
            if (remaining.length === 0 || plans.length >= MAX_CLOSE_HELP_PLANT_LAYOUTS) break;
            const seedId: number = toNum(seed && seed.seedId);
            const count: number = toNum(seed && seed.count);
            if (seedId <= 0 || count <= 0) continue;
            const plantSize: number = Math.max(1, toNum(seed && seed.plantSize) || 1);
            const layouts: any[] = selectNonOverlappingLayouts(
                buildPlantingLayouts(remaining, plantSize),
                Math.min(count, MAX_CLOSE_HELP_PLANT_LAYOUTS - plans.length),
            );
            for (const layout of layouts) {
                const landIds: number[] = (layout.landIds || []).map((id: any) => toNum(id)).filter((id: number) => id > 0);
                if (landIds.length === 0) continue;
                plans.push({ seedId, landIds });
                const used: Set<number> = new Set(landIds);
                for (let index = remaining.length - 1; index >= 0; index--) {
                    if (used.has(remaining[index])) remaining.splice(index, 1);
                }
            }
        }
        return plans;
    } catch (e: any) {
        logWarn('密友', `读取背包种子准备帮种失败: ${e && e.message ? e.message : e}`, {
            module: 'close-friend', event: '帮种读取种子', result: 'error',
        });
        return [];
    }
}

// ============ 拜访好友 ============

interface VisitResult {
    acted: boolean;
    entered: boolean;
    status?: 'helped' | 'skipped_exp_limit' | 'protect_dog_bypass' | 'no_action' | 'enter_failed';
    protectDogBypass?: boolean;
}

/** 单次访问要做哪几件事；默认全做，保持老调用方的行为不变。 */
export interface VisitFriendOptions {
    allowSteal?: boolean;
    allowHelp?: boolean;
    allowBad?: boolean;
    ignoreExpLimit?: boolean;
    allowCloseHelpHarvest?: boolean;
    allowCloseHelpPlant?: boolean;
}

/**
 * 进一次好友农场，把 帮助（除草/除虫/浇水）+ 偷菜 + 捣乱（放草/放虫）一次做完。
 * 三件事都不需要做时连 Enter 都不发——省下的就是以前那一屏 Enter/Leave 超时日志。
 */
export async function visitFriend(
    friend: any,
    totalActions: any,
    myGid: number,
    accountId: string,
    options: VisitFriendOptions = {},
): Promise<VisitResult> {
    const { gid, name } = friend;
    const allowSteal: boolean = options.allowSteal !== false;
    const allowBad: boolean = options.allowBad !== false;
    const ignoreExpLimit: boolean = !!options.ignoreExpLimit;

    const stealEnabled: boolean = allowSteal && !!isAutomationOn('friend_steal');
    const badEnabled: boolean = allowBad && !!isAutomationOn('friend_bad');
    const stopWhenExpLimit: boolean = !!isAutomationOn('friend_help_exp_limit') && !ignoreExpLimit;
    if (!stopWhenExpLimit) schedulerRef().setCanGetHelpExp(true);
    const protectDogBypassEnabled: boolean = !!isAutomationOn('friend_help_protect_dog_ignore_exp_limit');
    const expLimitReachedBeforeVisit: boolean = stopWhenExpLimit && !schedulerRef().getCanGetHelpExp();
    // 经验满之后唯一还值得帮忙的对象是挂着护主犬的好友（同气连枝礼包）。
    // 护主犬只能从 Enter 回包读到，所以这里只查当天缓存，不再逐个进农场试探；
    // 缓存还没结论的好友交给 pet-sync 的每日同步补齐。
    const helpBlockedByExpLimit: boolean = expLimitReachedBeforeVisit
        && (!protectDogBypassEnabled || getFriendDogState(gid) !== 'protect');
    const helpEnabled: boolean = options.allowHelp !== false
        && !!isAutomationOn('friend_help')
        && !helpBlockedByExpLimit;
    const closeHelpHarvestEnabled: boolean = !!options.allowCloseHelpHarvest
        && !!isAutomationOn('friend_close_help_harvest');
    const closeHelpPlantEnabled: boolean = !!options.allowCloseHelpPlant
        && !!isAutomationOn('friend_close_help_plant');

    if (!stealEnabled && !badEnabled && !helpEnabled && !closeHelpHarvestEnabled && !closeHelpPlantEnabled) {
        // 这一轮对这位好友无事可做：一个请求都不发
        return {
            acted: false,
            entered: false,
            status: helpBlockedByExpLimit ? 'skipped_exp_limit' : 'no_action',
        };
    }

    let enterReply: any;
    try {
        enterReply = await enterFriendFarm(gid);
    } catch (e: any) {
        // 连接异常交给整轮巡查处理，不能当作单个好友失败后继续扫名单。
        if (isGatewayYieldError(e) || String(e.message).includes('stage=pending')) throw e;
        const handled: { handled: boolean; kind: string } = handleFriendEnterError(gid, name, e);
        if (handled.handled && handled.kind === 'blacklist') {
            return { acted: false, entered: false };
        }
        if (handled.handled && handled.kind === 'invalid_removed') {
            return { acted: false, entered: false };
        }
        logWarn('好友', `进入 ${name} 农场失败: ${e.message}`, {
            module: 'friend', event: '进入农场', result: 'error', friendName: name, friendGid: gid
        });
        return { acted: false, entered: false };
    }

    const lands: any[] = enterReply.lands || [];
    if (lands.length === 0) {
        await leaveFriendFarm(gid);
        return { acted: false, entered: true };
    }

    const plantBlacklist: number[] = getPlantBlacklist(accountId);
    const status: AnalyzeResult = analyzeFriendLands(lands, myGid, name, { plantBlacklist });

    // 执行操作
    const actions: string[] = [];

    // 1. 帮助操作 (除草/除虫/浇水)
    const protectDogBypass: boolean = protectDogBypassEnabled && canBypassHelpExpLimitForProtectDog(enterReply);
    const effectiveStopWhenExpLimit: boolean = stopWhenExpLimit && !protectDogBypass;
    if (!helpEnabled) {
        // 自动帮忙关闭，直接跳过帮助操作
    } else if (effectiveStopWhenExpLimit && !schedulerRef().getCanGetHelpExp()) {
        // 今日已达到经验上限后停止帮忙
    } else {
        const allHelpLandIds: number[] = [...new Set([...status.needWeed, ...status.needBug, ...status.needWater])];
        const allExpIds: number[] = [10005, 10006, 10007];
        const allowByExp: boolean = (!effectiveStopWhenExpLimit) || (schedulerRef().canGetExpByCandidates(allExpIds) && schedulerRef().getCanGetHelpExp());
        if (allHelpLandIds.length > 0 && allowByExp) {
            const outcome: FarmingOutcome = await runFarmingWithFallback(gid, allHelpLandIds, stopWhenExpLimit, getHelpSnapshotKey(lands));
            if (outcome.landCount > 0) {
                const parts: string[] = [];
                if (status.needWeed.length) parts.push(`草${status.needWeed.length}`);
                if (status.needBug.length) parts.push(`虫${status.needBug.length}`);
                if (status.needWater.length) parts.push(`水${status.needWater.length}`);
                actions.push(`一键务农${outcome.landCount}块/${outcome.operationCount}项(${parts.join('/')})`);
                if (outcome.dogSkillGiftCount > 0) actions.push(`同气连枝礼包x${outcome.dogSkillGiftCount}(自动获得)`);
                totalActions.farming += outcome.landCount;
                recordOperation('helpFarming', outcome.operationCount);
            }
        }
    }

    // 1.5 密友 4 级特权：进入好友农场后先确认服务端资格，再帮收 / 帮种。
        let closeHelpPermission: { canHelpPlant: boolean; canHelpHarvest: boolean } | null = null;
        if (closeHelpHarvestEnabled || closeHelpPlantEnabled) {
            try {
                closeHelpPermission = await checkCanHelp(gid);
            } catch (error: any) {
                if (isGatewayYieldError(error) || String(error.message).includes('stage=pending')) throw error;
                if (isInvalidFriendAccessError(error)) throw error;
                logWarn('密友', `查询帮收/帮种资格失败: ${name}: ${error && error.message ? error.message : error}`, {
                    module: 'close-friend', event: '查询帮收帮种资格', result: 'error', friendName: name, friendGid: gid,
                });
            }
        }

        if (closeHelpHarvestEnabled && closeHelpPermission?.canHelpHarvest) {
            const harvestLandIds: number[] = collectHelpHarvestLandIds(lands);
            if (harvestLandIds.length > 0) {
                const harvestedIds: number[] = [];
                try {
                    await helpHarvest(gid, harvestLandIds);
                    harvestedIds.push(...harvestLandIds);
                } catch (error: any) {
                    if (isGatewayYieldError(error) || String(error.message).includes('stage=pending')) throw error;
                    if (isInvalidFriendAccessError(error)) throw error;
                    // 批量失败时逐块降级，避免某一块状态变化导致整批都收不到
                    for (const landId of harvestLandIds) {
                        try {
                            await helpHarvest(gid, [landId]);
                            harvestedIds.push(landId);
                        } catch (singleError: any) {
                            if (isGatewayYieldError(singleError) || String(singleError.message).includes('stage=pending')) throw singleError;
                            if (isInvalidFriendAccessError(singleError)) throw singleError;
                        }
                        await randomDelay(150, 260);
                    }
                }
                if (harvestedIds.length > 0) {
                    const done: Set<number> = new Set(harvestedIds);
                    status.stealable = status.stealable.filter((id: number) => !done.has(id));
                    status.stealableInfo = status.stealableInfo.filter((item: any) => !done.has(toNum(item && item.landId)));
                    actions.push(`帮收${harvestedIds.length}块`);
                    totalActions.closeHarvest += harvestedIds.length;
                    await randomDelay(200, 350);
                }
            }
        }

        // 2. 偷菜操作
        // 名单新鲜度复核（复核点二）：进农场之后还 await 过一次帮忙，worker 可能已同步新配置，
    // 而 stealEnabled 是进农场前捕获的局部量、不会跟着变。命中即不偷，帮忙与捣乱照旧。
    // 只查一次：批量失败后的逐地重试在同一个分支里，入口一次即覆盖整段。读配置异常按命中处理。
    let stealAllowedNow = stealEnabled;
    if (stealAllowedNow) {
        try {
            if (getStealBlacklist(accountId).includes(gid)) stealAllowedNow = false;
        } catch {
            stealAllowedNow = false;
        }
    }
    const plantIdByLand: Map<number, number> = new Map<number, number>(
        status.stealableInfo.map((info: any) => [toNum(info.landId), toNum(info.plantId)]),
    );
    // 刚被 1001040 判过「已被摘走」的地块先剔掉：农场快照仍写着可偷，重发只会再失败一次。
    // 这里不打日志——判定当时那条「去晚了」已经写过，冷却期内的跳过属于预期行为。
    const activeStealableLands: number[] = filterCoolingStealLands(gid, status.stealable, plantIdByLand);
    let remainingStealableCount: number = activeStealableLands.length;
    if (stealAllowedNow && activeStealableLands.length > 0) {
        const outcome: StealRunResult = await runStealWithFallback(gid, activeStealableLands, plantIdByLand);
        remainingStealableCount = Math.max(0, activeStealableLands.length - outcome.ok - outcome.gone);
        if (outcome.ok > 0) {
            const stolenPlants: string[] = outcome.okLandIds.map((id: number) => {
                const info: any = status.stealableInfo.find((x: any) => x.landId === id);
                return info ? info.name : '';
            }).filter(Boolean);
            const plantNames: string = [...new Set(stolenPlants)].join('/');
            actions.push(`偷${outcome.ok}${plantNames ? `(${  plantNames  })` : ''}`);
            totalActions.steal += outcome.ok;
            recordOperation('steal', outcome.ok);
            await randomDelay(200, 350);
        } else if (outcome.gone > 0) {
            // 用「去晚了」而不是原始协议错误，避免和自家农场被偷混淆。
            // 这些地块已进短冷却，后续巡查不会再对它们发请求，所以这行最多每个冷却周期出现一次。
            log('好友', `${name}: 去晚了，果实已被摘走 ${outcome.gone} 块`, {
                module: 'friend',
                event: '偷菜失败',
                result: 'skip',
                reason: 'steal_gone',
                friendName: name,
                friendGid: gid,
                count: outcome.gone,
            });
        }
    }
    patchCachedFriendPlant(gid, { stealNum: remainingStealableCount });
    recordVerifiedFriendSteal(accountId, gid, remainingStealableCount, {
        plantBlacklist,
        fallbackServerStealNum: toNum(friend?.stealNum),
    });

    // 2.5 密友帮种：用自己背包里的种子给密友的空地播种
    if (closeHelpPlantEnabled && closeHelpPermission?.canHelpPlant) {
        const emptyLandIds: number[] = collectHelpPlantLandIds(lands);
        const plantPlans: Array<{ seedId: number; landIds: number[] }> = await buildHelpPlantLayouts(emptyLandIds);
        let plantedLandCount: number = 0;
        for (const plan of plantPlans) {
            if (plantedLandCount >= MAX_CLOSE_HELP_PLANT_LAYOUTS) break;
            try {
                await helpPlant(gid, plan.seedId, plan.landIds);
                plantedLandCount += plan.landIds.length;
            } catch (error: any) {
                if (isGatewayYieldError(error) || String(error.message).includes('stage=pending')) throw error;
                if (isInvalidFriendAccessError(error)) throw error;
                logWarn('密友', `帮种失败: ${name}: ${error && error.message ? error.message : error}`, {
                    module: 'close-friend', event: '帮种', result: 'error', friendName: name, friendGid: gid,
                });
                break;
            }
            await randomDelay(220, 380);
        }
        if (plantedLandCount > 0) {
            actions.push(`帮种${plantedLandCount}块`);
            totalActions.closePlant += plantedLandCount;
        }
    }

    // 3. 捣乱操作 (放虫/放草)
    if (badEnabled && !schedulerRef().isBadOperationLimitReached()) {
        if (status.canPutWeed.length > 0) {
            const remaining: number = schedulerRef().getRemainingBadOperationTimes();
            const toProcess: number[] = status.canPutWeed.slice(0, remaining);
            const ok: number = await putWeeds(gid, toProcess);
            if (ok > 0) { actions.push(`放草${ok}`); totalActions.putWeed += ok; }
            if (!schedulerRef().isBadOperationLimitReached()) await randomDelay(500, 800);
        }

        if (!schedulerRef().isBadOperationLimitReached() && status.canPutBug.length > 0) {
            const remaining: number = schedulerRef().getRemainingBadOperationTimes();
            let toProcess: number[] = status.canPutBug.slice(0, remaining);

            // 黄金虫优先。它是背包里的地块级道具（UseRequest），不是普通虫那套 PutInsects，
            // 收到 friend_bad 主开关 + 背包保留数量 + 单轮上限三重约束；背包数量读不到就不放。
            if (toProcess.length > 0 && isAutomationOn('friend_golden_bug')) {
                const { resolveGoldenBugTargets, placeGoldenBugs } = require('./golden-bug');
                const automation: any = getAutomation();
                const goldenTargets: number[] = await resolveGoldenBugTargets(
                    toProcess,
                    toNum(automation?.goldenBugKeepCount),
                    toNum(automation?.goldenBugRoundLimit),
                );
                if (goldenTargets.length > 0) {
                    try {
                        const placed: { applied: number[] } = await placeGoldenBugs(gid, lands, goldenTargets);
                        if (placed.applied.length > 0) {
                            actions.push(`黄金虫${placed.applied.length}`);
                            totalActions.putBug += placed.applied.length;
                            const done = new Set<number>(placed.applied);
                            // 已经放了黄金虫的地块不再叠普通虫：同一块地两种虫只会互相覆盖收益。
                            toProcess = toProcess.filter((id: number) => !done.has(id));
                        }
                    }
                    catch (e: any) {
                        // 道具不可用、目标失效都退回普通虫，不能因为细分开关整轮巡查失败。
                        logWarn('好友', `${name}: 放黄金虫失败 ${e.message}`, {
                            module: 'friend', event: '放黄金虫', result: 'error', friendName: name, friendGid: gid,
                        });
                    }
                }
            }

            if (toProcess.length > 0) {
                const ok: number = await putInsects(gid, toProcess);
                if (ok > 0) { actions.push(`放虫${ok}`); totalActions.putBug += ok; }
            }
            await randomDelay(500, 800);
        }
    }

    if (actions.length > 0) {
        log('好友', `${name}: ${actions.join('/')}`, {
            module: 'friend', event: '照顾好友', result: 'ok', friendName: name, friendGid: gid, actions
        });
    }

    await leaveFriendFarm(gid);
    return { acted: actions.length > 0, entered: true };
}

// ============ 缓存管理 ============

export function clearFriendsListCache(): void {
    friendsListCache = null;
    friendsListCacheTime = 0;
    recentHelp.clear();
}

export function removeFriendFromFriendsListCache(friendGid: any): void {
    const gid: number = toNum(friendGid);
    if (!gid) return;
    const state: any = getUserState();
    removeFriendStealGuard(String(state?.accountId || process.env.FARM_ACCOUNT_ID || '').trim(), gid);
    if (Array.isArray(friendsListCache)) {
        const next: any[] = friendsListCache.filter((friend: any) => toNum(friend.gid) !== gid);
        if (next.length !== friendsListCache.length) {
            friendsListCache = next;
        }
    }
    const persisted: any[] = loadPersistedFriendsCache();
    if (persisted.length > 0) {
        const nextPersisted: any[] = persisted.filter((friend: any) => toNum(friend.gid) !== gid);
        if (nextPersisted.length !== persisted.length) {
            savePersistedFriendsCache(nextPersisted);
        }
    }
}

export async function deleteFriend(friendGid: any): Promise<{ ok: true; gid: number }> {
    const gid: number = toNum(friendGid);
    if (!gid) throw new Error('无效的好友 GID');

    const pool: any[] = Array.isArray(friendsListCache) ? friendsListCache : loadPersistedFriendsCache();
    const cached: any = pool.find((friend: any) => toNum(friend.gid) === gid) || null;
    const name: string = String((cached && cached.name) || '').trim() || `GID:${gid}`;

    await delFriend(gid);
    removeFriendFromFriendsListCache(gid);
    removeKnownFriendGid(gid, name, '手动删除好友');
    addFriendToBlacklist(gid, name, '手动删除好友');

    log('好友', `已删除好友: ${name}`, {
        module: 'friend',
        event: '删除好友',
        result: 'ok',
        friendName: name,
        friendGid: gid,
    });
    return { ok: true, gid };
}

