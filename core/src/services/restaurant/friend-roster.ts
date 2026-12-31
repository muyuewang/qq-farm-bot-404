export interface RestaurantFriend {
    gid: string;
    name: string;
    avatarUrl: string;
    level: number;
    closeFriendLevel: number;
    hostType: number;
    restaurantLevel: number;
    cuisineId: number;
    restaurantName: string;
    trashCount: number;
    canStudy: boolean;
    canCleanTrash: boolean;
}

const { CONFIG } = require('../../config/config');
const { getKnownFriendGids, getFriendsListCacheTtlSec } = require('../../models/store');
const { getWs, getUserState } = require('../../utils/network');
const { randomDelay, toNum } = require('../../utils/utils');
const { isBotAvatarUrl } = require('./study-targets');

function gidManager(): typeof import('../friend/gid-manager') {
    return require('../friend/gid-manager');
}

interface RosterCache {
    socket: unknown;
    key: string;
    friends: RestaurantFriend[];
    expiresAt: number;
}

let cache: RosterCache | null = null;
let inflight: Promise<RestaurantFriend[] | null> | null = null;

function str(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function positiveInt(value: unknown): number {
    const n = toNum(value);
    return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function normalizeSceneFriendRow(row: any, selfGid: string): RestaurantFriend | null {
    const gidNum = positiveInt(row?.gid);
    if (!gidNum) return null;
    const gid = String(gidNum);
    if (selfGid && gid === selfGid) return null;
    const avatarUrl = str(row?.avatar_url ?? row?.avatarUrl);
    const brief = row?.restaurant?.brief;
    const restaurantLevel = positiveInt(brief?.level);
    const cuisineId = positiveInt(brief?.cuisine_id);
    const restaurantName = str(brief?.name);
    const rawHostType = positiveInt(row?.host_type ?? row?.hostType);
    const hostType = rawHostType > 0 || isBotAvatarUrl(avatarUrl) ? (rawHostType || 1) : 0;
    // 场景 3 回包里仅带 restaurant.brief 或机器人标记的条目属于可进入的餐厅好友。
    if (!(restaurantLevel > 0 || restaurantName || hostType > 0)) return null;
    const name = str(row?.name) || str(row?.remark) || restaurantName || `GID:${gid}`;
    const trashCount = positiveInt(row?.restaurant?.status?.trash_count);
    const canStudy = Boolean(row?.restaurant?.status?.can_study);
    const canCleanTrash = hostType === 0 && Boolean(row?.restaurant?.interact?.can_clean_trash);
    return {
        gid,
        name,
        avatarUrl,
        level: restaurantLevel || positiveInt(row?.level),
        closeFriendLevel: 0,
        hostType,
        restaurantLevel,
        cuisineId,
        restaurantName,
        trashCount,
        canStudy,
        canCleanTrash,
    };
}

export function getCachedRestaurantFriends(): RestaurantFriend[] {
    if (!cache || cache.socket !== getWs()) return [];
    return cache.friends.map(item => ({ ...item }));
}

export function clearRestaurantFriendRosterCache(): void {
    cache = null;
    inflight = null;
}

/**
 * 独立按餐厅场景（global_scene_id=3）同步好友列表与餐厅系统机器人（如小饭、小汤），
 * 不复用或合并农场（global_scene_id=1）好友缓存。
 * 未处于餐厅场景或网关未就绪时返回 null。
 */
export async function getRestaurantFriendRoster(
    options?: { fresh?: boolean },
): Promise<RestaurantFriend[] | null> {
    const socket = getWs();
    const state = getUserState();
    if (!socket || Number(state?.globalSceneId) !== 3) return null;
    const selfGid = positiveInt(state?.gid) ? String(positiveInt(state?.gid)) : '';
    const isQQ = CONFIG.platform === 'qq';
    const knownGids: number[] = isQQ
        ? (typeof getKnownFriendGids === 'function' ? getKnownFriendGids() : [])
            .map((g: unknown) => positiveInt(g))
            .filter((g: number) => g > 0 && String(g) !== selfGid)
        : [];
    const key = `${CONFIG.platform}:${selfGid}:${knownGids.join(',')}`;
    const now = Date.now();
    if (!options?.fresh && cache && cache.socket === socket && cache.key === key && now < cache.expiresAt) {
        return cache.friends.map(item => ({ ...item }));
    }
    if (!options?.fresh && inflight) {
        const shared = await inflight;
        return shared ? shared.map(item => ({ ...item })) : null;
    }

    const load = (async (): Promise<RestaurantFriend[] | null> => {
        const { extractReplyFriends, fetchAllFriendsForScene, fetchFriendsByGids, QQ_FRIEND_LIST_BATCH_SIZE } = gidManager();
        const byGid = new Map<string, RestaurantFriend>();
        const collect = (rows: any[]) => {
            for (const row of rows || []) {
                const mapped = normalizeSceneFriendRow(row, selfGid);
                if (!mapped) continue;
                byGid.set(mapped.gid, mapped);
            }
        };

        if (isQQ) {
            for (let offset = 0; offset < knownGids.length; offset += QQ_FRIEND_LIST_BATCH_SIZE) {
                if (getWs() !== socket || Number(getUserState()?.globalSceneId) !== 3) return null;
                const batch = knownGids.slice(offset, offset + QQ_FRIEND_LIST_BATCH_SIZE);
                const rows = await fetchFriendsByGids(batch, 3);
                collect(rows);
                if (offset + QQ_FRIEND_LIST_BATCH_SIZE < knownGids.length) {
                    await randomDelay(300, 600);
                }
            }
            // QQ 侧也尝试拉一次 scene=3 的 GetAll 以发现餐厅机器人（如小饭、小汤），失败时不阻断已查到的好友。
            if (getWs() === socket && Number(getUserState()?.globalSceneId) === 3) {
                try {
                    const reply = await fetchAllFriendsForScene(3);
                    collect(extractReplyFriends(reply));
                } catch {
                    if (byGid.size === 0) throw new Error('QQ 餐厅好友列表读取失败');
                }
            }
        } else {
            const reply = await fetchAllFriendsForScene(3);
            collect(extractReplyFriends(reply));
        }

        if (getWs() !== socket || Number(getUserState()?.globalSceneId) !== 3) return null;
        // 保持服务端返回顺序，不按可偷师/可打扫等瞬态事件重排，避免操作完事件消失后列表跳动。
        const friends = [...byGid.values()];
        const ttlSec = typeof getFriendsListCacheTtlSec === 'function' ? Number(getFriendsListCacheTtlSec()) : 0;
        const ttlMs = Number.isFinite(ttlSec) && ttlSec > 0 ? ttlSec * 1000 : 300_000;
        cache = {
            socket,
            key,
            friends,
            expiresAt: Date.now() + ttlMs,
        };
        return friends;
    })();

    inflight = load;
    try {
        const result = await load;
        return result ? result.map(item => ({ ...item })) : null;
    } finally {
        if (inflight === load) inflight = null;
    }
}
