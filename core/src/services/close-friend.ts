/**
 * 密友（CloseFriendService）数据与写操作。
 *
 * 字段语义来自 2026-12-05 三份抓包（大号 沐月 1220537209 / 小号 非仙 1224669173
 * 实测建立「兄弟」关系、发申请、接受申请、拒绝、解除、领奖、改称谓），并与游戏内截图逐项对拍：
 *   CloseFriend.stats 四个字段 == 亲密详情页的「密友天数 / 摘取作物 / 打理农场 / 道具互动」。
 *
 * 写操作请求体在抓包里是 TSDK 密文，但已用内置 TSDK 还原（f2 头 + f3 密文拼接后解密），
 * 明文结构确认如下，均为「目标 gid（+ 关系类型 / 称谓）」：
 *   ApplyCloseFriend    {1: gid, 2: relation_type}
 *   AcceptCloseFriend   {1: gid}
 *   RejectCloseFriend   {1: gid}
 *   DissolveCloseFriend {1: gid}
 *   SetCloseFriendRemark{1: gid, 2: remark}
 */

export {};

const Long = require('long');
const { sendMsgAsync, networkEvents } = require('../utils/network');
const { types } = require('../utils/proto');
const { toNum, logWarn } = require('../utils/utils');

/** 游戏内显示的每周亲密值上限；抓包回包 f5 未出现，先用常量。 */
const WEEKLY_INTIMACY_LIMIT = 500;

/**
 * 关系等级默认值。服务端对「等于默认值」的关系等级不发 f10，
 * 抓包里同一密友 100/400 时 f10=1，230/270 时字段消失（f7+f8 恒为 500），
 * 缺字段等价于仍是 1 级，不能当 0 处理，否则界面会把等级整块藏掉。
 */
const DEFAULT_RELATION_LEVEL = 1;

/**
 * 关系类型与称谓选项统一放在 config/closeFriendOptions，
 * 前端通过 GET /api/close-friend/options 取，页面里不再写死文案。
 */
const {
    RELATION_CATALOG,
    RELATION_TYPE_NAMES,
    REMARK_CATALOG,
    getCloseFriendOptions,
} = require('../config/closeFriendOptions');

/** 兼容旧命名：关系类型 → 中文名。 */
const RELATION_TYPE_CONFIRMED: Record<number, string> = RELATION_TYPE_NAMES;

/** 互动事件类型；抓包只出现 1，对应截图「与好友的亲密度提升至1级」。 */
const INTERACTION_EVENT_LABELS: Record<number, string> = {
    1: '亲密度等级提升',
};

const OVERVIEW_TTL_MS = 30_000;

let overviewCache: { at: number; value: any } | null = null;
let overviewInFlight: Promise<any> | null = null;

// ============ protobuf wire 通用解析（仅用于未知字段兜底排查） ============

function readVarint(buffer: Buffer, start: number): { value: number; next: number } | null {
    let value = 0;
    let shift = 0;
    let cursor = start;
    while (cursor < buffer.length) {
        const byte = buffer[cursor];
        cursor += 1;
        value += (byte & 0x7f) * (2 ** shift);
        if ((byte & 0x80) === 0) return { value, next: cursor };
        shift += 7;
        if (shift > 63) return null;
    }
    return null;
}

function asPrintable(bytes: Buffer): string | null {
    if (bytes.length === 0) return '';
    for (const byte of bytes) {
        if (byte < 0x20 || byte > 0x7e) return null;
    }
    return bytes.toString('latin1');
}

function describeWire(bytes: Buffer, depth: number = 0): any[] {
    if (depth > 6) return [];
    const fields: any[] = [];
    let cursor = 0;
    while (cursor < bytes.length) {
        const tag = readVarint(bytes, cursor);
        if (!tag) break;
        cursor = tag.next;
        const fieldNo = Math.floor(tag.value / 8);
        const wire = tag.value & 7;

        if (wire === 0) {
            const val = readVarint(bytes, cursor);
            if (!val) break;
            cursor = val.next;
            fields.push({ field: fieldNo, type: 'varint', value: val.value });
        } else if (wire === 1) {
            if (cursor + 8 > bytes.length) break;
            fields.push({ field: fieldNo, type: 'fixed64', hex: bytes.subarray(cursor, cursor + 8).toString('hex') });
            cursor += 8;
        } else if (wire === 5) {
            if (cursor + 4 > bytes.length) break;
            fields.push({ field: fieldNo, type: 'fixed32', hex: bytes.subarray(cursor, cursor + 4).toString('hex') });
            cursor += 4;
        } else if (wire === 2) {
            const len = readVarint(bytes, cursor);
            if (!len) break;
            const start = len.next;
            const size = len.value;
            if (size < 0 || start + size > bytes.length) break;
            const chunk = bytes.subarray(start, start + size);
            cursor = start + size;
            const text = asPrintable(chunk);
            if (text !== null && text.length > 0) {
                fields.push({ field: fieldNo, type: 'string', value: text });
                continue;
            }
            const nested = describeWire(chunk, depth + 1);
            if (nested.length > 0) fields.push({ field: fieldNo, type: 'message', fields: nested });
            else fields.push({ field: fieldNo, type: 'bytes', hex: chunk.toString('hex') });
        } else {
            break;
        }
    }
    return fields;
}

// ============ 映射 ============

function num(value: any): number {
    const n = toNum(value);
    return Number.isFinite(n) ? n : 0;
}

function avatarFrames(frames: any): any[] {
    return (Array.isArray(frames) ? frames : []).map((frame: any) => ({
        frameId: num(frame.frame_id),
        status: num(frame.status),
        equipped: num(frame.equipped),
        expireTime: num(frame.expire_time),
    }));
}

function relationName(type: number): string {
    return RELATION_TYPE_CONFIRMED[type] || '';
}

/**
 * 关系等级（界面「兄弟 1 级」）。
 *
 * 服务端会省略「等于默认值」的 f10：同一密友在 11:32 的抓包里，刚建立关系那次
 * f10=1，之后所有回包都不带 f10，而 f7(亲密度) + f8(下一级还差) 恒为 500
 * （100+400、230+270），说明等级没有变化，缺字段只代表「仍是默认的 1 级」。
 * 因此有值用值，无值时按默认等级 1 处理；未建立关系（relation_type=0）才返回 0。
 */
function relationLevelOf(raw: any, relationType: number): number {
    const level = num(raw.relation_level);
    if (level > 0) {
        return level;
    }
    return relationType > 0 ? DEFAULT_RELATION_LEVEL : 0;
}

function mapFriend(raw: any): any {
    const relationType = num(raw.relation_type);
    const stats = raw.stats || {};
    const relationLevel = relationLevelOf(raw, relationType);
    const privilege = raw.privilege_setting || {};
    const privilegeSetting = {
        disableHelpPlant: !!privilege.disable_help_plant,
        disableHelpHarvest: !!privilege.disable_help_harvest,
    };
    return {
        gid: String(num(raw.gid) || ''),
        name: String(raw.name || ''),
        avatarUrl: String(raw.avatar_url || ''),
        level: num(raw.level),
        relationType,
        relationTypeName: relationName(relationType),
        relationLevel,
        intimacy: num(raw.intimacy),
        /** 距下一级还需的亲密度，界面无对应项。 */
        intimacyNext: num(raw.intimacy_next),
        remark: String(raw.remark || ''),
        stats: {
            days: num(stats.days),
            stolenCrops: num(stats.stolen_crops),
            farmTended: num(stats.farm_tended),
            itemInteractions: num(stats.item_interactions),
        },
        avatarFrames: avatarFrames(raw.equip_avatar_frames),
        /** 新版客户端 f15：对方是否关闭密友帮收 / 帮种 */
        privilegeSetting,
        canHelpHarvest: relationLevel >= 4 && !privilegeSetting.disableHelpHarvest,
        canHelpPlant: relationLevel >= 4 && !privilegeSetting.disableHelpPlant,
    };
}

function mapApplication(raw: any): any {
    const relationType = num(raw.relation_type);
    return {
        gid: String(num(raw.gid) || ''),
        name: String(raw.name || ''),
        avatarUrl: String(raw.avatar_url || ''),
        level: num(raw.level),
        relationType,
        relationTypeName: relationName(relationType),
        status: num(raw.status),
        unread: num(raw.unread) > 0,
        createdAt: num(raw.created_at),
        avatarFrames: avatarFrames(raw.equip_avatar_frames),
    };
}

function mapCandidate(raw: any): any {
    return {
        gid: String(num(raw.gid) || ''),
        name: String(raw.name || ''),
        avatarUrl: String(raw.avatar_url || ''),
        level: num(raw.level),
        intimacy: num(raw.intimacy),
        avatarFrames: avatarFrames(raw.equip_avatar_frames),
    };
}

function mapInteraction(raw: any): any {
    const friend = raw.friend || {};
    const relation = friend.relation || {};
    const relationType = num(relation.relation_type);
    const eventType = num(raw.event_type);
    return {
        gid: String(num(friend.gid) || ''),
        name: String(friend.name || ''),
        avatarUrl: String(friend.avatar_url || ''),
        level: num(friend.level),
        relationType,
        relationTypeName: relationName(relationType),
        relationLevel: relationLevelOf(relation, relationType),
        intimacy: num(relation.intimacy),
        eventType,
        eventLabel: INTERACTION_EVENT_LABELS[eventType] || '',
        createdAt: num(raw.created_at),
        avatarFrames: avatarFrames(friend.equip_avatar_frames),
    };
}

// ============ 单接口读取 ============

function requireType(name: string): any {
    const type = types[name];
    if (!type) throw new Error(`密友协议类型未加载：${name}`);
    return type;
}

function encodeEmpty(typeName: string, payload: any = {}): Buffer {
    const type = requireType(typeName);
    return Buffer.from(type.encode(type.create(payload)).finish());
}

async function call(method: string, requestType: string, replyType: string): Promise<any> {
    const body: Buffer = encodeEmpty(requestType);
    const { body: replyBody } = await sendMsgAsync('gamepb.closefriendpb.CloseFriendService', method, body);
    return {
        reply: requireType(replyType).decode(replyBody),
        hex: Buffer.from(replyBody).toString('hex'),
    };
}

// ============ 写操作 ============
// 抓包明文（TSDK 解密后）确认：所有写操作只带目标 gid（申请多一个 relation_type，
// 改称谓多一个 remark 字符串）。服务端拒绝时走网关错误码，直接抛给上层。

/** 关系类型取值范围，直接由选项表派生，避免两处维护。 */
const RELATION_TYPES = new Set(RELATION_CATALOG.map(item => item.type));

let mutationTail: Promise<void> = Promise.resolve();

function serializeMutation<T>(operation: () => Promise<T>): Promise<T> {
    const run = mutationTail.then(operation, operation);
    mutationTail = run.then(() => undefined, () => undefined);
    return run;
}

function toGidLong(value: unknown): any {
    const text = String(value ?? '').trim();
    if (!/^[1-9]\d*$/.test(text)) throw new Error('密友操作需要有效的 GID');
    return Long.fromString(text, false);
}

async function callWithPayload(
    method: string,
    requestType: string,
    replyType: string,
    payload: any,
): Promise<any> {
    const type = requireType(requestType);
    const body = Buffer.from(type.encode(type.create(payload)).finish());
    const { body: replyBody } = await sendMsgAsync('gamepb.closefriendpb.CloseFriendService', method, body);
    const reply = requireType(replyType).decode(replyBody);
    // 关系/申请/候选任一变化，概览缓存都必须失效，否则页面还显示旧数据。
    resetCloseFriendCache();
    return { reply, hex: Buffer.from(replyBody).toString('hex') };
}

/** 发送建立关系申请。relation_type：1 恋人 / 2 姐妹 / 3 兄弟 / 4 农友（客户端配置表 FriendIntimacyRelation 确证）。 */
function applyCloseFriend(gidInput: unknown, relationTypeInput: unknown = 3): Promise<any> {
    return serializeMutation(async () => {
        const gid = toGidLong(gidInput);
        const relationType = Number(relationTypeInput) || 3;
        if (!RELATION_TYPES.has(relationType)) throw new Error('关系类型只能是 1~4');
        const result = await callWithPayload(
            'ApplyCloseFriend',
            'ApplyCloseFriendRequest',
            'ApplyCloseFriendReply',
            { gid, relation_type: relationType },
        );
        return { ok: true, gid: String(gid), relationType, hex: result.hex };
    });
}

/** 接受收到的密友申请。 */
function acceptCloseFriend(gidInput: unknown): Promise<any> {
    return serializeMutation(async () => {
        const gid = toGidLong(gidInput);
        const result = await callWithPayload(
            'AcceptCloseFriend',
            'AcceptCloseFriendRequest',
            'AcceptCloseFriendReply',
            { gid },
        );
        return { ok: true, gid: String(gid), hex: result.hex };
    });
}

/** 拒绝收到的密友申请。 */
function rejectCloseFriend(gidInput: unknown): Promise<any> {
    return serializeMutation(async () => {
        const gid = toGidLong(gidInput);
        const result = await callWithPayload(
            'RejectCloseFriend',
            'RejectCloseFriendRequest',
            'RejectCloseFriendReply',
            { gid },
        );
        return { ok: true, gid: String(gid), hex: result.hex };
    });
}

/** 解除已建立的密友关系。 */
function dissolveCloseFriend(gidInput: unknown): Promise<any> {
    return serializeMutation(async () => {
        const gid = toGidLong(gidInput);
        const result = await callWithPayload(
            'DissolveCloseFriend',
            'DissolveCloseFriendRequest',
            'DissolveCloseFriendReply',
            { gid },
        );
        return { ok: true, gid: String(gid), hex: result.hex };
    });
}

/** 修改称谓；传空字符串即清除。 */
function setCloseFriendRemark(gidInput: unknown, remarkInput: unknown): Promise<any> {
    return serializeMutation(async () => {
        const gid = toGidLong(gidInput);
        const remark = String(remarkInput ?? '').slice(0, 32);
        const result = await callWithPayload(
            'SetCloseFriendRemark',
            'SetCloseFriendRemarkRequest',
            'SetCloseFriendRemarkReply',
            { gid, remark },
        );
        return { ok: true, gid: String(gid), remark, hex: result.hex };
    });
}

/**
 * 设置是否允许指定密友帮收 / 帮种。
 * 只把显式传入的布尔字段写进请求，未传的一项保持服务端原值。
 */
function setPrivilegeSetting(
    gidInput: unknown,
    options: { disableHelpPlant?: boolean; disableHelpHarvest?: boolean } = {},
): Promise<any> {
    return serializeMutation(async () => {
        const gid = toGidLong(gidInput);
        const payload: Record<string, any> = { gid };
        if (typeof options.disableHelpPlant === 'boolean') {
            payload.disable_help_plant = options.disableHelpPlant;
        }
        if (typeof options.disableHelpHarvest === 'boolean') {
            payload.disable_help_harvest = options.disableHelpHarvest;
        }
        if (payload.disable_help_plant === undefined && payload.disable_help_harvest === undefined) {
            throw new Error('至少需要指定禁用帮种或禁用帮收其中一项');
        }
        const result = await callWithPayload(
            'SetCloseFriendPrivilegeSetting',
            'SetCloseFriendPrivilegeSettingRequest',
            'SetCloseFriendPrivilegeSettingReply',
            payload,
        );
        const setting = result?.reply?.setting || {};
        overviewCache = null;
        return {
            ok: true,
            gid: String(gid),
            setting: {
                disableHelpPlant: !!setting.disable_help_plant,
                disableHelpHarvest: !!setting.disable_help_harvest,
            },
            hex: result.hex,
        };
    });
}

/**
 * 自动帮收 / 帮种的巡访清单：只返回关系等级 >= 4、且对方未关闭对应权限的密友。
 * 返回值供好友巡访计划使用，真正能不能帮仍以进入农场后的 CheckCanHelp 为准。
 */
async function fetchHelpableCloseFriends(): Promise<Map<number, { gid: number; name: string; level: number; harvest: boolean; plant: boolean }>> {
    const data = await fetchFriends();
    const result = new Map<number, { gid: number; name: string; level: number; harvest: boolean; plant: boolean }>();
    for (const friend of data.friends || []) {
        const gid = num(friend.gid);
        if (gid <= 0 || num(friend.relationLevel) < 4) continue;
        const harvest = !friend.privilegeSetting?.disableHelpHarvest;
        const plant = !friend.privilegeSetting?.disableHelpPlant;
        if (!harvest && !plant) continue;
        result.set(gid, {
            gid,
            name: String(friend.name || ''),
            level: num(friend.relationLevel),
            harvest,
            plant,
        });
    }
    return result;
}

/**
 * 领取互动记录里的密友奖励（亲密度等级提升奖励）。
 *
 * 抓包两例明文：`08f5effbc704 1000 1801`（gid 1224669173）、`08f9d6ffc504 1000 1801`（gid 1220537209）
 * → f1 密友 gid、f2 恒 0、f3 = 事件类型（与 interaction.event_type 同源，1=等级提升）。
 * 回包是空 body，奖励由服务端推送下发，所以前端领完必须强制刷新概览。
 *
 * f2 是 0，protobufjs 仍会显式编码成 `1000`，所以线上字节与抓包完全一致（10 字节）。
 */
function claimCloseFriendReward(gidInput: unknown, eventTypeInput: unknown = 1): Promise<any> {
    return serializeMutation(async () => {
        const gid = toGidLong(gidInput);
        const eventType = Math.max(1, Number(eventTypeInput) || 1);
        const result = await callWithPayload(
            'ClaimCloseFriendReward',
            'ClaimCloseFriendRewardRequest',
            'ClaimCloseFriendRewardReply',
            { gid, page_index: 0, event_type: eventType },
        );
        return { ok: true, gid: String(gid), eventType, hex: result.hex };
    });
}

/**
 * 把互动记录标记为已读。
 *
 * 抓包两次请求都是 `08 01`（f1 = 1，页码），对应 GetCloseFriendInteractions 的 page。
 * proto 里原本是空消息，发空包服务端无从知道标哪一页，这里按抓包补上 page。
 * 回包为空 body；成功后清概览缓存，让 unread 徽章重新拉取后归零。
 */
function markInteractionsViewed(pageInput: unknown = 1): Promise<any> {
    return serializeMutation(async () => {
        const page = Math.max(1, Number(pageInput) || 1);
        const result = await callWithPayload(
            'MarkCloseFriendInteractionsViewed',
            'MarkCloseFriendInteractionsViewedRequest',
            'MarkCloseFriendInteractionsViewedReply',
            { page },
        );
        return { ok: true, page, hex: result.hex };
    });
}

/** 把收到的申请标记为已读（抓包 f1 = packed gid 列表）。 */
function markApplicationsViewed(gidsInput: unknown): Promise<any> {
    return serializeMutation(async () => {
        const list = Array.isArray(gidsInput) ? gidsInput : [gidsInput];
        if (list.length === 0) throw new Error('需要至少一个 GID');
        const gids = list.map(toGidLong);
        const result = await callWithPayload(
            'MarkCloseFriendApplicationsViewed',
            'MarkCloseFriendApplicationsViewedRequest',
            'MarkCloseFriendApplicationsViewedReply',
            { gids },
        );
        return { ok: true, gids: gids.map((gid: any) => String(gid)), hex: result.hex };
    });
}

/**
 * 每周亲密度额度。
 *
 * 2026-12-05 11_32_49.har 解出请求体 `08 f5effbc704 10 fb2e` = {1: 1224669173, 2: 6011}：
 * f1 是目标密友 gid，f2 是互动道具 id。此前发空请求，服务端直接回「非法的密友目标」，
 * 前端那张「每周亲密额度」卡因此只剩红字。
 */
async function fetchWeeklyIntimacy(targetGid: unknown = 0, itemId: unknown = 0): Promise<any> {
    const gid = toGidLong(targetGid);
    const { body: replyBody } = await sendMsgAsync(
        'gamepb.closefriendpb.CloseFriendService',
        'CheckIntimacyWeeklyLimit',
        (() => {
            const type = requireType('CheckIntimacyWeeklyLimitRequest');
            return Buffer.from(type.encode(type.create({
                gid,
                item_id: Math.max(0, Number(itemId) || 0),
            })).finish());
        })(),
    );
    const reply = requireType('CheckIntimacyWeeklyLimitReply').decode(replyBody);
    const hex = Buffer.from(replyBody).toString('hex');
    const remaining = num(reply.remaining);
    const limit = num(reply.limit) > 0 ? num(reply.limit) : WEEKLY_INTIMACY_LIMIT;
    return {
        uid: String(num(reply.uid) || ''),
        remaining,
        limit,
        gained: Math.max(0, limit - remaining),
        periodStart: num(reply.period_start),
        periodEnd: num(reply.period_end),
        flag: num(reply.flag),
        rawHex: hex,
    };
}

let closeFriendsListCache: any[] | null = null;
let closeFriendsListCacheAt: number = 0;
const CLOSE_FRIENDS_LIST_CACHE_TTL_MS = 60 * 1000;

async function fetchFriends(): Promise<any> {
    const { reply, hex } = await call('GetCloseFriends', 'GetCloseFriendsRequest', 'GetCloseFriendsReply');
    const list = (reply.friends || []).map(mapFriend);
    closeFriendsListCache = list;
    closeFriendsListCacheAt = Date.now();
    return { count: list.length, friends: list, page: num(reply.page), total: num(reply.total), rawHex: hex };
}

/** 同步取最近一次密友列表（供好友列表直接附加密友等级/帮收帮种权限，不额外发请求）。 */
function getCachedCloseFriendMap(): Map<number, any> {
    const map = new Map<number, any>();
    for (const friend of closeFriendsListCache || []) {
        const gid = num(friend.gid);
        if (gid > 0) map.set(gid, friend);
    }
    return map;
}

async function ensureCloseFriendViewMap(force: boolean = false): Promise<Map<number, any>> {
    const now = Date.now();
    if (!force && closeFriendsListCache && now - closeFriendsListCacheAt < CLOSE_FRIENDS_LIST_CACHE_TTL_MS) {
        return getCachedCloseFriendMap();
    }
    try {
        await fetchFriends();
    } catch {
        // 读密友失败不影响好友列表本身，沿用已有缓存
    }
    return getCachedCloseFriendMap();
}

async function fetchApplications(): Promise<any> {
    const { reply, hex } = await call('GetCloseFriendApplications', 'GetCloseFriendApplicationsRequest', 'GetCloseFriendApplicationsReply');
    const list = (reply.applications || []).map(mapApplication);
    return {
        count: list.length,
        applications: list,
        unreadCount: list.filter((item: any) => item.unread).length,
        page: num(reply.page),
        total: num(reply.total),
        rawHex: hex,
    };
}

async function fetchCandidates(): Promise<any> {
    const { reply, hex } = await call('GetCloseFriendCandidates', 'GetCloseFriendCandidatesRequest', 'GetCloseFriendCandidatesReply');
    const list = (reply.candidates || []).map(mapCandidate);
    return { count: list.length, candidates: list, rawHex: hex };
}

async function fetchInteractions(): Promise<any> {
    const { reply, hex } = await call('GetCloseFriendInteractions', 'GetCloseFriendInteractionsRequest', 'GetCloseFriendInteractionsReply');
    const list = (reply.interactions || []).map(mapInteraction);
    return {
        count: list.length,
        interactions: list,
        page: num(reply.page),
        unread: num(reply.unread),
        rawHex: hex,
    };
}

// ============ 汇总 ============

/**
 * 五个只读接口并行拉取。任一失败不影响其他项：
 * 失败项单独返回 error，前端只标红那一块，不整体报错。
 */
async function getCloseFriendOverview(options: { force?: boolean } = {}): Promise<any> {
    const now = Date.now();
    if (!options.force && overviewCache && now - overviewCache.at < OVERVIEW_TTL_MS) {
        return { ...overviewCache.value, cached: true };
    }
    if (overviewInFlight) return overviewInFlight;

    overviewInFlight = (async () => {
        const settle = async (name: string, task: Promise<any>) => {
            try {
                return { name, ok: true, data: await task };
            } catch (error: any) {
                const message = String(error?.errorMessage || error?.message || '请求失败');
                logWarn('密友', `${name} 读取失败：${message}`, { module: 'close-friend', event: name, result: 'error' });
                return { name, ok: false, error: message };
            }
        };

        const [friends, applications, candidates, interactions] = await Promise.all([
            settle('friends', fetchFriends()),
            settle('applications', fetchApplications()),
            settle('candidates', fetchCandidates()),
            settle('interactions', fetchInteractions()),
        ]);

        // 额度是「与某个密友 + 某个互动道具」维度的（抓包 {1: gid, 2: 6011}），
        // 没有密友就没有查询目标，直接跳过，别再把「非法的密友目标」糊在页面上。
        // 每个密友各查一次，前端在对应行里展示「本周还能 X / 500」。
        const friendList: any[] = friends.ok ? (friends.data?.friends || []) : [];
        const weeklyResults = await Promise.all(friendList.slice(0, 8).map(async (friend: any) => {
            const res = await settle('weekly', fetchWeeklyIntimacy(friend.gid));
            return { gid: String(friend.gid), ...res };
        }));
        const weekly = weeklyResults[0] || { name: 'weekly', ok: true, data: null };
        const weeklies = weeklyResults
            .filter(item => item.ok && item.data)
            .map(item => ({ gid: item.gid, ...item.data }));
        // 所有密友都查不到时不报错，只是不显示额度行（例如服务端要求指定互动道具）。
        const weeklyError = weeklyResults.length > 0 && weeklies.length === 0
            ? (weeklyResults.find(item => !item.ok)?.error || null)
            : null;

        const pick = (item: any) => item.data ?? null;
        const err = (item: any) => (item.ok ? null : item.error);

        const value = {
            weeklyLimit: WEEKLY_INTIMACY_LIMIT,
            weekly: pick(weekly), weeklyError,
            weeklies,
            // 额度属于哪个密友，前端只在该密友行内展示，避免张冠李戴。
            weeklyGid: weeklyResults[0]?.gid ? String(weeklyResults[0].gid) : '',
            friends: pick(friends), friendsError: err(friends),
            applications: pick(applications), applicationsError: err(applications),
            candidates: pick(candidates), candidatesError: err(candidates),
            interactions: pick(interactions), interactionsError: err(interactions),
            fetchedAt: now,
            cached: false,
        };
        overviewCache = { at: now, value };
        return value;
    })();

    try {
        return await overviewInFlight;
    } finally {
        overviewInFlight = null;
    }
}

/** 断开连接后要清缓存，否则重连后仍显示上一局的额度。 */
function resetCloseFriendCache(): void {
    overviewCache = null;
    overviewInFlight = null;
    closeFriendsListCache = null;
    closeFriendsListCacheAt = 0;
}

networkEvents.on('disconnected', resetCloseFriendCache);

module.exports = {
    WEEKLY_INTIMACY_LIMIT,
    RELATION_TYPE_CONFIRMED,
    RELATION_CATALOG,
    REMARK_CATALOG,
    getCloseFriendOptions,
    describeWire,
    fetchWeeklyIntimacy,
    fetchFriends,
    getCachedCloseFriendMap,
    ensureCloseFriendViewMap,
    fetchApplications,
    fetchCandidates,
    fetchInteractions,
    getCloseFriendOverview,
    applyCloseFriend,
    acceptCloseFriend,
    rejectCloseFriend,
    dissolveCloseFriend,
    setCloseFriendRemark,
    setPrivilegeSetting,
    fetchHelpableCloseFriends,
    claimCloseFriendReward,
    markInteractionsViewed,
    markApplicationsViewed,
    resetCloseFriendCache,
};
