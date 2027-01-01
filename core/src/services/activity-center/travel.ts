import catalog from '../../activity-data/travel-2026122501.json';
const { logWarn } = require('../../utils/utils');
const { randomUUID } = require('node:crypto');
const { getLedgerSource } = require('../../utils/request-context');

export {};

/**
 * 川蜀纪行 · 宠物旅行（活动 2026122501 / 组 2026122500，type 23）。
 *
 * 协议来自 2026-12-11 的 WebSocket 抓包，字段号见 docs/travel-protocols.md 与
 * core/src/proto/travelpb.proto。这里只做三件事：读状态、DTO 化、发动作。
 *
 * 已实测的动作：
 *   PlaceItem   出发（28B 请求，回包全量状态）
 *   SendInvite  邀请好友（uid 用 varint 字节塞进 bytes 字段）
 *   ClaimInitialItem 领初始道具（幂等）
 *
 * 同游没有独立的「接受」方法：2026-12-24 实网验证 TravelService.AcceptInvite 回 1020002
 * （服务或方法不存在）。抓包实证接受方点「接受」后真正让同游成立的是 PlaceItem 68B 帧
 * 带 {4: companion_uid, 5: 1, 6: invite_code}，所以「接受邀请」= 带着邀请码出发，
 * 由 placeItem 的 companionUid / inviteCode 参数完成。
 */



const ACTIVITY_ID = '2026122501';
/** 卡牌碎片·川蜀（ItemInfo 1010）：解锁明信片、收取重复卡时都会用到这个道具 id。 */
const FRAGMENT_ITEM_ID = '1010';
const ACTIVITY_GROUP_ID = '2026122500';
const TRAVEL_SERVICE = 'gamepb.travelpb.TravelService';
/** 服务端业务错误码：宠物旅行功能尚未开启（如农场等级未达标或前置宠物系统未解锁）。 */
const TRAVEL_FEATURE_NOT_OPEN_CODE = 1000026;
const TRAVEL_FEATURE_LOCKED_ERROR_CODE = 'TRAVEL_FEATURE_LOCKED';
const TRAVEL_FEATURE_LOCKED_MESSAGE = '宠物旅行功能未开启（code=1000026），请先在游戏内满足等级或前置解锁条件后再试';

function isTravelFeatureNotOpenError(error: any): boolean {
    if (!error) return false;
    const code = String(error?.code ?? '').trim();
    if (code === TRAVEL_FEATURE_LOCKED_ERROR_CODE || code === String(TRAVEL_FEATURE_NOT_OPEN_CODE)) return true;
    const rawCode = Number(error?.code);
    if (Number.isFinite(rawCode) && rawCode === TRAVEL_FEATURE_NOT_OPEN_CODE) return true;
    const message = String(error?.errorMessage || error?.message || error || '');
    return /\bcode=1000026\b/.test(message) || (message.includes('1000026') && message.includes('功能未开启'));
}
const DOG_SERVICE = 'gamepb.dogpb.DogService';
/** 明信片卡册（赠送/索要额度、好友持卡、碎片解锁），见 cardbookpb.proto */
const CARD_BOOK_SERVICE = 'gamepb.cardbookpb.CardBookService';

/** 活动窗口：抓包实测 begin=1796954400 / end=1799510399，与界面文案 2026-12-11 ~ 2027-01-09 一致。 */
const ACTIVITY_BEGIN = 1796954400;
const ACTIVITY_END = 1799510399;

/** 狗与食物的默认选择：配置表里 speed 最高的狗、level 1 的第一种食物。 */
const DEFAULT_DOG_ID = '90031';
const DEFAULT_FOOD_ID = '8010011';
const DEFAULT_TOY_ID = '70110003';

/**
 * 好友状态位（ListSentInvites 的 entry.field 5）。
 *
 * 2026-12-11 实测：1=可邀请 / 3=好友旅行中 / 4=疲劳中 / 6=已同行。
 * 其中 4 是 16:10 那份「疲劳中.har」里抓到的：同一个好友（风筝有风 1006806548）
 * 在前一次调用里还是 1，收回宠物后变成 4，界面按钮同步变成灰色「疲劳中」，
 * 其余字段（f14/f19/f25/f26）完全没变，所以 4 就是疲劳状态而不是别的语义。
 *
 * 客户端没有「状态码 → 文案」的静态配置表（TravelBase 只有 invite_minutes=60 与
 * explore_reduce_cap=2000，TravelCity/TravelDog 等表里也没有 friend state 枚举），
 * 文案是客户端硬编码的，这里按实测值同样硬编码。
 */
const FRIEND_STATE = {
    INVITABLE: 1,   // 可邀请
    TRAVELING: 3,   // 好友自己在旅行中，按钮置灰并显示已旅行时长
    FATIGUED: 4,    // 好友的宠物疲劳中，暂不可邀请
    COMPANION: 6,   // 已经结伴同行，不能重复邀请
};

/** 出发后 60 分钟内可邀请同游：配置 TravelBase.invite_minutes=60，界面从 59:48 开始倒数。 */
const INVITE_WINDOW_SEC = 3600;

/** 邀请列表读失败后的重试节奏：网关繁忙窗口实测能持续 1 秒以上，按 400ms / 800ms 退避。 */
/**
 * 邀请列表读失败后的重试节奏。
 * 网关 1000032 的繁忙窗口实测会持续数秒，原 400/800ms 两档不够，
 * 拉长到 4 次尝试（含 3200ms 末档），避开自动化一轮里连续 RPC 后的限流峰值。
 */
const INVITES_RETRY_DELAYS = [0, 800, 1600, 3200];

/** 邀请列表降级告警节流：网关限流会连续多轮触发，5 分钟内只记一条。 */
const INVITES_DEGRADED_LOG_GAP_MS = 5 * 60 * 1000;
let lastInvitesDegradedLogAt = 0;

const cardById: Map<string, any> = new Map((catalog.cards || []).map((card: any) => [String(card.id), card]));
const cityById: Map<string, any> = new Map((catalog.cities || []).map((city: any) => [String(city.city_id), city]));
const foodById: Map<string, any> = new Map((catalog.foods || []).map((food: any) => [String(food.food_id), food]));
const toyById: Map<string, any> = new Map((catalog.toys || []).map((toy: any) => [String(toy.toy_id), toy]));
const dogById: Map<string, any> = new Map((catalog.dogs || []).map((dog: any) => [String(dog.dog_id), dog]));
const skillById: Map<string, any> = new Map((catalog.skills || []).map((skill: any) => [String(skill.skill_id), skill]));
const levelRows: any[] = (catalog.levels || []).slice().sort((a: any, b: any) => Number(a.level) - Number(b.level));
/** 解锁一张明信片要的碎片数集合：界面上显示「每张 10~60 个」用 */
const fragmentCosts: number[] = (catalog.cards || [])
    .map((card: any) => Number(card.cost) || 0)
    .filter((cost: number) => cost > 0);

/** 卡片归属城市：同一张卡可能被多个城市共用，这里只取第一个，用于展示。 */
const cardCityName: Map<string, string> = new Map();
for (const city of catalog.cities || []) {
    for (const cardId of city.card_list || []) {
        const key = String(cardId);
        if (!cardCityName.has(key)) cardCityName.set(key, String(city.name || ''));
    }
}
const allCardIds: string[] = [];
for (const city of catalog.cities || []) {
    for (const cardId of city.card_list || []) allCardIds.push(String(cardId));
}
const uniqueCardIds: string[] = [...new Set(allCardIds)];

function createTravelService(deps: any) {
    const {
        types, sendMsgAsync, getBag, getBagItems, getServerTimeSec,
        int64String: str, int64Number: num, itemDto, businessError,
        serializeMutation,
    } = deps;

    const fail = (message: string, code = 'TRAVEL_UNAVAILABLE') => {
        throw businessError(code, message);
    };

    /**
     * 已被服务端判定失效的同游邀请：邀请人 uid → 邀请码。
     *
     * PlaceItem 带同游参数回 1049018 时记下；readInvites 过滤掉同一份邀请码的行，
     * 免得自动化每轮都拿同一份过期邀请反复发 PlaceItem。好友重新邀请会换新的
     * invite_code，届时自然恢复可见。
     */
    const expiredInvites = new Map<string, string>();

    /**
     * 货币流水显式归因：后台自动化入口设置来源（如「宠物旅行自动」），
     * 手工面板调用没有来源上下文，用「宠物旅行」；key 按动作 + 商品区分汇总分行。
     */
    function ledgerContext(): { prefix: string; mode: string } {
        const source = getLedgerSource();
        return { prefix: source || '宠物旅行', mode: source ? 'auto' : 'manual' };
    }

    function travelLedgerAttribution(action: string, detail: string, summaryAction: string, method: string, goodsId?: unknown): any {
        const { prefix, mode } = ledgerContext();
        const goods = goodsId == null ? '' : String(goodsId).trim();
        return {
            key: goods ? `travel.${mode}.${action}:${goods}` : `travel.${mode}.${action}`,
            label: `${prefix} ${detail}`,
            summary: `${prefix} ${summaryAction}`,
            method,
        };
    }

    /**
     * 好友昵称缓存：uid → 昵称。
     *
     * `GetFriendCardCounts` 只回 uid，没有昵称，而「赠送 / 索要」的选人面板要显示谁持有这张卡。
     * 昵称按看到的先后攒起来：同游邀请列表（打开旅行面板必读）、本次同行好友、明信片收件箱；
     * 都缺时低频回退一次好友列表（10 分钟内最多一次）。取不到就回空串，
     * 前端退化成「好友 xxxx」（uid 后四位），不影响赠送 / 索要本身。
     */
    const friendNames = new Map<string, string>();
    let friendNamesFetchedAt = 0;
    const FRIEND_NAMES_TTL_MS = 10 * 60 * 1000;

    function rememberFriendName(uid: unknown, nickname: unknown) {
        const key = str(uid);
        const name = String(nickname || '').trim();
        if (key && key !== '0' && name) friendNames.set(key, name);
    }

    /** 持卡回包只有 uid：缺名字时补一次好友列表（低优先级、带 TTL，失败不影响主流程）。 */
    async function ensureFriendNames(uids: string[]): Promise<void> {
        const getFriendList = deps.getFriendList;
        // 没注入好友列表读取（单测或纯只读环境）就只用已攒到的昵称，不额外发 RPC。
        if (typeof getFriendList !== 'function') return;
        if (!uids.some(uid => uid && !friendNames.has(uid))) return;
        if (Date.now() - friendNamesFetchedAt < FRIEND_NAMES_TTL_MS) return;
        friendNamesFetchedAt = Date.now();
        try {
            const reply = await getFriendList(false, 'low');
            const list = Array.isArray(reply?.game_friends)
                ? reply.game_friends
                : (Array.isArray(reply?.gameFriends) ? reply.gameFriends : []);
            for (const row of list) rememberFriendName(row?.gid, row?.name || row?.remark);
        } catch {
            // 昵称只影响展示：取不到就让前端显示 uid 尾号
        }
    }

    /**
     * 已领过的结算单标识（进程内缓存）。
     * 逐帧对照 5 份抓包：领完 ClaimSettle 的回包带 field_1=0x65、status 1→0；
     * 但运行日志（2026-12-11 17:54~18:50）显示服务端过一段时间仍会下发同一份结算单、
     * 却不带 0x65，此时再发 ClaimSettle 回 code=1049013「没有可领取的结算」。
     * 只靠回包标记判定会一直误判成「待领」，自动出游被「先结算再出发」永久卡住，
     * 所以额外记下结算单的稳定标识（城市 + 归家时刻），标记丢失也不再重复领。
     */
    /**
     * 解 packed uint32（field 5 的 events / cities / hidden 都是这种「一串 varint」编码）。
     * 2026-12-11 抓包实测：cities 字段 4 字节 `f5 e0 f4 01` 解出 4010101（成都）。
     */
    function unpackVarints(bytes: any): number[] {
        const raw = bytes == null ? Buffer.alloc(0) : Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
        const out: number[] = [];
        let value = 0;
        let shift = 0;
        for (const byte of raw) {
            value += (byte & 0x7f) * 2 ** shift;
            if (byte & 0x80) {
                shift += 7;
                if (shift > 35) break;
                continue;
            }
            out.push(value);
            value = 0;
            shift = 0;
        }
        return out;
    }

    /**
     * TravelData.field 5 = 归家「待结算」的明细（见 travelpb.proto 的 TravelPending）。
     * 实测结构：{3: events, 4: [{kind, parts:[{item}]}], 6: cities, 7: hidden}。
     * 2026-12-12 那次「settle.cities 整段缺失」的待领结算就落在这一层，
     * 只看 field 6 会漏判、PlaceItem 被 1049003 拒绝。
     */
    function pendingRaw(data: any) {
        const pending = data?.pending || {};
        const rewards = Array.isArray(pending.rewards) ? pending.rewards : [];
        const items = rewards.flatMap((group: any) => (group?.parts || []).map((part: any) => part?.item).filter(Boolean));
        return {
            cities: unpackVarints(pending.cities),
            hidden: unpackVarints(pending.hidden),
            events: unpackVarints(pending.events),
            rewards: items.length,
            items,
        };
    }

    function hasPendingContent(data: any): boolean {
        const pending = pendingRaw(data);
        return pending.rewards > 0 || pending.cities.length > 0 || pending.events.length > 0 || pending.hidden.length > 0;
    }

    const claimedSettleKeys = new Set<string>();
    /**
     * 已领图鉴档位的进程内兜底（门槛口径）。
     *
     * GetCardBook 的回包只下发已拥有的卡，拿不到「已领」状态；
     * ClaimBookProgressReward 的回包只在领奖那一下返回 album.claimed。
     * 领成功就把档位记下来，本次运行内面板/自动化都不会再把已领档位当成可领。
     * 进程重启后缓存会丢，届时再点会得到「已领取」类拒绝，按幂等终态处理即可。
     */
    const claimedLocal = new Set<number>();
    function settleKey(data: any): string {
        const cities = Array.isArray(data?.settle?.cities) ? data.settle.cities : [];
        if (cities.length)
            return cities.map((row: any) => `${str(row?.city_id)}:${str(row?.end_time)}:${num(row?.field_3)}`).join('|');
        // 结算单只在 field 5（pending）里下发时，settle.cities 是空的：
        // 用 pending 的城市位 + 本程出发时刻凑一个稳定标识，否则这份结算领过一次还会再判待领。
        const pending = pendingRaw(data);
        if (!pending.cities.length && !pending.events.length && !pending.rewards)
            return '';
        const begin = Number(str(data?.trip?.begin_time) || 0) || Number(str(data?.trip?.field_3) || 0);
        return `pending:${pending.cities.join(',')}:${begin}`;
    }
    function markSettleClaimed(data: any) {
        const key = settleKey(data);
        if (key) claimedSettleKeys.add(key);
    }
    /** 读到「已领」特征（0x65 标记或 status=0）就记住这份结算单。 */
    function noteSettleState(data: any) {
        const settle = data?.settle;
        const flag = settle?.field_1;
        const claimedFlag = flag != null && Number(flag.length || 0) > 0;
        if (claimedFlag || num(data?.status) <= 0) markSettleClaimed(data);
    }

    /** uid 在协议里是「bytes 里塞 varint」，不是 int64 字段，见 SendInviteRequest 注释。 */
    function encodeUidVarint(value: any): Buffer {
        let rest = BigInt(String(value));
        if (rest <= 0n) fail('好友 uid 无效', 'TRAVEL_INPUT_INVALID');
        const bytes: number[] = [];
        while (rest >= 128n) {
            bytes.push(Number(rest & 0x7fn) | 0x80);
            rest >>= 7n;
        }
        bytes.push(Number(rest));
        return Buffer.from(bytes);
    }

    /**
     * tolerantDecode：网关 error_code=0 就说明服务端已受理并落账；此时回包解不开
     * 只是本地 schema 与服务端实际回包不一致，不能再抛错当成「购买失败」。
     * 解法是返回一个哨兵，由调用方决定怎么展示；解码细节只留一条告警便于后续对协议。
     */
    /**
     * 老版 protobufjs（游戏客户端内置）遇到未知字段长度越界时直接跳过，
     * 本项目用的 protobufjs 8 的 Reader.skip 会抛 index out of range。
     * BuyGoods 线上回包实测固定 2 字节 `42 0a`：field 8/wire 2 声明 10 字节却没有
     * payload，游戏端按空回包处理。这里手工按 proto 字段表解析，取到越界前的
     * 全部合法字段，行为与游戏客户端一致。
     */
    function tolerantDecodeReply(type: any, raw: Buffer): any {
        const fields: Record<string, any> = type?.fields || {};
        const byId: Record<string, any> = type?.fieldsById || {};
        const out: Record<string, any> = {};
        for (const def of Object.values(fields)) if (def.repeated) out[def.name] = [];
        function varint(pos: number): { value: bigint; next: number } {
            let value = 0n, shift = 0n, p = pos;
            while (p < raw.length && shift < 70n) {
                const byte = raw[p++];
                value |= BigInt(byte & 0x7f) << shift;
                if ((byte & 0x80) === 0) return { value, next: p };
                shift += 7n;
            }
            throw new Error('malformed varint');
        }
        let pos = 0;
        while (pos < raw.length) {
            const tag = varint(pos);
            pos = tag.next;
            const field = Number(tag.value >> 3n);
            const wire = Number(tag.value & 7n);
            const def = byId[String(field)];
            if (wire === 0) {
                const value = varint(pos);
                pos = value.next;
                if (def && !def.resolvedType && def.type !== 'string' && def.type !== 'bytes')
                    out[def.name] = Number(value.value);
                continue;
            }
            if (wire === 5) { pos += 4; if (pos > raw.length) break; continue; }
            if (wire === 1) { pos += 8; if (pos > raw.length) break; continue; }
            if (wire !== 2) break;
            const size = varint(pos);
            pos = size.next;
            const end = pos + Number(size.value);
            if (end > raw.length) break; // 老版 protobufjs 行为：越界即终止，已读字段保留
            const payload = raw.subarray(pos, end);
            pos = end;
            if (!def) continue;
            if (def.resolvedType) {
                const nested = def.resolvedType.decode(payload);
                if (def.repeated) out[def.name].push(nested);
                else out[def.name] = nested;
            } else if (def.type === 'string') {
                out[def.name] = payload.toString('utf8');
            } else if (def.type === 'bytes') {
                out[def.name] = payload;
            }
        }
        return out;
    }

    async function rpc(
        method: string,
        typeName: string,
        replyName: string,
        input: any = {},
        tolerantDecode = false,
        suppressBusyWarn = false,
        ledgerAttribution?: any,
    ): Promise<any> {
        const type = types[typeName];
        if (!type) fail(`协议类型缺失: ${typeName}`, 'TRAVEL_PROTO_MISSING');
        const request = type.encode(type.fromObject(input)).finish();
        // 1000026 表示账号未解锁宠物旅行功能，1000032 是网关限流；
        // 记为预期错误码，避免网络层每轮重复打印 warn 刷屏，由上层按语义状态统一处理。
        const expectedErrorCodes = suppressBusyWarn
            ? [1000032, TRAVEL_FEATURE_NOT_OPEN_CODE]
            : [TRAVEL_FEATURE_NOT_OPEN_CODE];
        const options: any = { expectedErrorCodes };
        if (ledgerAttribution) options.ledgerAttribution = ledgerAttribution;
        let response: any;
        try {
            response = await sendMsgAsync(TRAVEL_SERVICE, method, Buffer.from(request), options);
        } catch (error: any) {
            if (isTravelFeatureNotOpenError(error))
                fail(TRAVEL_FEATURE_LOCKED_MESSAGE, TRAVEL_FEATURE_LOCKED_ERROR_CODE);
            throw error;
        }
        const { body, meta } = response;
        const errorCode = Number(meta?.error_code ?? 0);
        if (errorCode === TRAVEL_FEATURE_NOT_OPEN_CODE) {
            fail(TRAVEL_FEATURE_LOCKED_MESSAGE, TRAVEL_FEATURE_LOCKED_ERROR_CODE);
        }
        if (errorCode !== 0) {
            const detail = String(meta?.error_message || '');
            fail(`${method} 被服务端拒绝（code=${errorCode}${detail ? ` ${detail}` : ''}）`, 'TRAVEL_REJECTED');
        }
        const replyType = types[replyName];
        if (!replyType) fail(`协议类型缺失: ${replyName}`, 'TRAVEL_PROTO_MISSING');
        try {
            return replyType.decode(body);
        } catch (error: any) {
            if (!tolerantDecode) throw error;
            const raw = Buffer.isBuffer(body) ? body : Buffer.from(body || []);
            let decoded: any;
            try {
                decoded = tolerantDecodeReply(replyType, raw);
            } catch {
                decoded = { __decodeFailed: true };
            }
            logWarn('活动', `${method} 回包含未知字段/越界，按宽松解析返回：len=${raw.length} head=${raw.subarray(0, 32).toString('hex')} fields=${Object.keys(decoded).length} ${error?.message || error}`, {
                module: 'activity', event: '宠物旅行回包解码', result: 'tolerated', method,
            });
            return decoded;
        }
    }

    function plainReply(reply: any): any {
        return reply && reply.data ? reply.data : reply;
    }

    /** 读一次背包：明信片、文创藏品、卡牌碎片都要用，避免同一个接口打三次。 */
    async function readBagItems(): Promise<any[]> {
        try {
            const bag = await getBag();
            return getBagItems(bag) || [];
        } catch {
            return [];
        }
    }

    /** 背包里的卡片集合：明信片没有单独的已收录接口，用背包数量判定。 */
    function ownedCardIds(items: any[]): Set<string> {
        return new Set(items
            .filter((item: any) => cardById.has(str(item?.id)))
            .map((item: any) => str(item.id)));
    }

    /** 背包里每个道具的持有数量（id → count）。 */
    function countById(items: any[]): Map<string, number> {
        const map = new Map<string, number>();
        for (const item of items) {
            const id = str(item?.id);
            if (!id || id === '0') continue;
            map.set(id, (map.get(id) || 0) + (num(item?.count) || 0));
        }
        return map;
    }

    /**
     * 当前在农场守护的宠物犬 id。
     *
     * 旅行协议本身不带守护位，只有 DogService.GetDogInfo 的 current_dog_id 有。
     * 守护中的狗不能出游（游戏里点它会弹「守护中」），所以额外读一次 DogInfo；
     * 读失败就当作「没有守护宠物」，不阻塞旅行主流程。
     */
    async function readGuardDogId(): Promise<string> {
        try {
            const type = types.GetDogInfoRequest;
            if (!type) return '';
            const request = type.encode(type.fromObject({})).finish();
            const { body, meta } = await sendMsgAsync(DOG_SERVICE, 'GetDogInfo', Buffer.from(request));
            if (Number(meta?.error_code ?? 0) !== 0) return '';
            const reply = types.GetDogInfoReply.decode(body);
            const raw = reply?.current_dog_id;
            const id = raw == null ? '' : String(str(raw));
            return id === '0' ? '' : id;
        } catch {
            return '';
        }
    }

    /**
     * 玩家卡册里已收录的明信片（CardBookService.GetCardBook）。
     *
     * 明信片是独立卡册系统，不一定出现在 ItemService.Bag 里；只读背包会把已拥有的
     * 卡全判成未收录、界面一片灰。
     *
     * 2026-12-11「图标解锁.har」实测（卡册已有 1 张「茶馆」）：
     * 请求 4B = 08011000 = {1:book_id=1, 2:0}；
     * 回包 24B = {1:[{1:1700001, 2:1, 4:1796984502, 5:1, 6:90003, 8:90031}]}。
     * 卡册 0 张时回包是 0 字节，说明只下发已拥有的卡。
     */
    async function readCardBookOwned(): Promise<{ owned: Set<string>; counts: Map<string, number>; fresh: Set<string>; claimed: Set<number> }> {
        // 失败分支也要带上 claimedLocal，否则刚领完的档位会因为一次取卡失败又变回可领
        const empty = { owned: new Set<string>(), counts: new Map<string, number>(), fresh: new Set<string>(), claimed: new Set<number>(claimedLocal) };
        try {
            const type = types.CardBookGetCardBookReply;
            if (!type) return empty;
            // proto3 会省略默认值 0，这里按抓包原样发送 4B 请求
            const { body, meta } = await sendMsgAsync(CARD_BOOK_SERVICE, 'GetCardBook', Buffer.from('08011000', 'hex'));
            if (Number(meta?.error_code ?? 0) !== 0)
                return empty;
            const reply = type.decode(body || new Uint8Array());
            const owned = new Set<string>();
            const counts = new Map<string, number>();
            const fresh = new Set<string>();
            // claimedLocal 是本次运行内领过的档位（GetCardBook 不下发 albums 时唯一的来源）
            const claimed = new Set<number>(claimedLocal);
            // field 2 = albums：claimed 是已领取的档位序号（1 起），映射回门槛 5/10/20/30/40。
            for (const album of reply?.albums || []) {
                if (num(album?.book) !== 1) continue;
                for (const target of claimedTargets(album?.claimed)) claimed.add(target);
            }
            for (const row of reply?.cards || []) {
                const id = str(row?.card_id);
                const count = num(row?.count);
                if (!id || id === '0') continue;
                if (count > 0) owned.add(id);
                counts.set(id, count);
                // field 3 = 新收录未查看（界面的 NEW 角标），标为已读后服务端不再下发
                if (num(row?.field_3) === 1) fresh.add(id);
            }
            return { owned, counts, fresh, claimed };
        } catch {
            return empty;
        }
    }

    /**
     * 明信片每日赠送 / 索要次数（CardBookService.GetDailyQuota，空请求）。
     *
     * 2026-12-11「明信片索要和解锁2.har」实测回包 `{1:3, 2:1}`，与卡册界面
     * 「今日还可赠送 3 · 索要 1」完全一致 → 1=赠送剩余、2=索要剩余。
     * 卡册服务不可用时返回 null，不阻塞旅行主流程。
     */
    async function readCardQuota() {
        try {
            const type = types.CardBookGetDailyQuotaRequest;
            if (!type) return null;
            const request = type.encode(type.fromObject({})).finish();
            const { body, meta } = await sendMsgAsync(CARD_BOOK_SERVICE, 'GetDailyQuota', Buffer.from(request));
            if (Number(meta?.error_code ?? 0) !== 0) return null;
            const reply = types.CardBookGetDailyQuotaReply.decode(body);
            return {
                giveLeft: num(reply?.give_left) || 0,
                askLeft: num(reply?.ask_left) || 0,
            };
        } catch {
            return null;
        }
    }

    /**
     * 游历日记（TravelService.GetDiaries）。
     *
     * 回包 field 1 是 repeated TravelDiary，2026-12-11「xin1.har」317B 实测一条：
     *   state=1（已查看）、created_at、content 富文本、city/dog_name、
     *   rewards 是本次全部奖励、date_text/weather、companion_name。
     * 没日记时服务端回 0 字节，这里按空列表处理。
     *
     * content 里只有 <b> 和 <color=#rrggbb> 两种标签，服务端拆成段落给前端，
     * 避免把服务端字符串直接当 HTML 塞进 v-html。
     */
    function parseDiaryRichText(raw: string) {
        const segments: Array<{ text: string, color: string, bold: boolean }> = [];
        let bold = false;
        let color = '';
        const re = /<(\/?)(b|color)(?:=#([0-9a-fA-F]{6}))?>/g;
        let last = 0;
        let match: RegExpExecArray | null;
        while ((match = re.exec(raw))) {
            const text = raw.slice(last, match.index);
            if (text) segments.push({ text, color, bold });
            last = re.lastIndex;
            const closing = match[1] === '/';
            if (match[2] === 'b') bold = !closing;
            else color = closing ? '' : `#${match[3] || ''}`;
        }
        const tail = raw.slice(last);
        if (tail) segments.push({ text: tail, color, bold });
        return segments;
    }

    async function readDiaries() {
        try {
            const reply = await rpc('GetDiaries', 'TravelGetDiariesRequest', 'TravelGetDiariesReply', { field_1: 0 });
            const rows: any[] = Array.isArray(reply?.diaries) ? reply.diaries : [];
            return rows
                .map((row: any) => {
                    const raw = String(row.content || '');
                    const segments = parseDiaryRichText(raw);
                    const rewards = (row.rewards || [])
                        .map((item: any) => itemDto(item))
                        .filter((item: any) => item.id && item.id !== '0');
                    return {
                        state: num(row.state) || 0,
                        createdAt: Number(str(row.created_at) || 0),
                        segments,
                        /** 去掉标签的纯文本：列表标题用（界面显示「我和【非仙】的比熊犬…」） */
                        text: segments.map(segment => segment.text).join('').trim(),
                        city: String(row.city_name || row.city || ''),
                        cityId: str(row.field_16 || row.field_8),
                        dogName: String(row.dog_name || ''),
                        dogId: str(row.dog_id),
                        rewards,
                        dateText: String(row.date_text || ''),
                        weather: String(row.weather || ''),
                        companionName: String(row.companion_name || ''),
                        /** 有同游好友时界面打「同游」标签 */
                        together: !!String(row.companion_name || '').trim(),
                    };
                })
                .filter((row: any) => row.createdAt > 0)
                .sort((a: any, b: any) => b.createdAt - a.createdAt);
        } catch {
            return [];
        }
    }

    function cardDto(cardId: string, owned: Set<string>, count = 0, fresh = false) {
        const id = String(cardId);
        const card = cardById.get(id);
        return {
            id,
            name: String(card?.name || id),
            /** 游戏内那句文案（Card.desc，如「戏台变脸，我忍不住轻汪一声」） */
            desc: String(card?.desc || ''),
            rarity: Number(card?.rarity) || 0,
            rarityColor: String(card?.rarity_color || ''),
            /** 界面显示的星数（Card.star_level），与 ItemInfo.rarity 不是一回事 */
            star: Number(card?.star) || Number(card?.rarity) || 1,
            /** 解锁消耗的卡牌碎片数（Card.unlock_fragment_cost：10 / 20 / 60） */
            cost: Number(card?.cost) || 0,
            canExchange: card?.canExchange !== false,
            city: cardCityName.get(id) || '',
            owned: owned.has(id),
            /** 持有张数（卡册 count）：>1 才有多余的可以赠送 */
            count,
            /** 新收录未查看（NEW 角标） */
            fresh,
            // 卡图来自 extraRes 的 petTravelCards/img_petTravelCard_<n>（n = ItemInfo type37 下标），
            // 前端按 /activity-assets/chuanshu/petTravelCards/<image>.png 取图。
            image: String(card?.image || ''),
        };
    }

    /**
     * 游历结算是否待领（截图的「游历结算 → 领取」弹窗）。
     *
     * 逐帧对照 6 份抓包：TravelData.field 6 的结算单里 cities(field 2) 非空、
     * 且 field_1 没有 0x65 已领标记 = 待领；领完 ClaimSettle 回包带 field_1=0x65、
     * status 1→0，旅行途中该字段是空 message。
     *
     * 两道兜底（缺一会把已领结算反复判成待领，见运行日志 1049013）：
     *   - status=0 表示这一程已结算完，不能再领；
     *   - 已领过的结算单标识（claimedSettleKeys）不再判待领，服务端丢标记也稳。
     */
    /**
     * 是否还有行程在路上。
     * TravelData 没有单独的「旅行中」布尔：狗状态 state=2 是权威判据，
     * trip 的出发/结束时刻做兜底（回包里时间缺失时只看狗状态）。
     */
    function journeyInProgress(data: any): boolean {
        const trip = data?.trip || {};
        const states = Array.isArray(trip.dog_states) ? trip.dog_states : [];
        if (states.some((slot: any) => num(slot.state) === 2)) return true;
        const begin = Number(str(trip.begin_time) || 0) || Number(str(trip.field_3) || 0);
        const end = Number(str(trip.end_time) || 0) || Number(str(trip.field_4) || 0);
        if (begin <= 0 || end <= 0) return false;
        // 刚出发的几秒内 end_time 可能还没填，回包里 begin==end（实网 PlaceItem 回包就是这样），
        // 这种情况必须算「在路上」，否则会被判成待结算、页面反而挡住下一次出发。
        if (end <= begin) return true;
        return end > getServerTimeSec();
    }

    function settleIsPending(data: any): boolean {
        const settle = data?.settle;
        const cities = Array.isArray(settle?.cities) ? settle.cities : [];
        const flag = settle?.field_1;
        const flagLen = flag == null ? 0 : Number(flag.length || 0);
        // 0x65 = 服务端下发的「已领」硬标记
        if (flagLen > 0) return false;
        // 行程序号 <= 0 = 这一程已结算完（领取成功后服务端把 status 归 0）
        if (num(data?.status) <= 0) return false;
        // 还在路上时 status 同样 >0，这时不能领结算
        if (journeyInProgress(data)) return false;
        if (cities.length) return !claimedSettleKeys.has(settleKey(data));
        // 2026-12-12 实测：归家待结算时 settle.cities 可能整段不下发（status=4、没有狗在路上），
        // 这时内容落在 TravelData.field 5（pending）：cities / events / rewards 至少有一段非空。
        // 只按 field 6 判断会漏判 → 页面不显示「领取」、PlaceItem 被 1049003「当前不能调整行囊」拒绝。
        if (hasPendingContent(data)) return !claimedSettleKeys.has(settleKey(data));
        // 两个字段都空：行程序号 >0 且没有狗在路上，按待领处理（保底，实际很少走到）。
        return true;
    }

    function tripDto(data: any) {
        const trip = data?.trip || {};
        const placement = data?.placement || {};
        // field 2 = 每只狗的状态（0 空闲 / 2 旅行中），field 1 = 已解锁的狗
        const states = trip.dog_states || [];
        const traveling = states.find((slot: any) => num(slot.state) === 2);
        const owned = (trip.owned_dogs || []).map((slot: any) => str(slot.dog_id)).filter(Boolean);
        // str(undefined) 是 '0'（真值），不能直接 ||，这里统一过滤掉占位 0
        const pickDog = (value: any) => {
            const text = str(value);
            return text === '0' ? '' : text;
        };
        const dogId = pickDog(traveling?.dog_id) || pickDog(owned[owned.length - 1]) || DEFAULT_DOG_ID;
        const status = num(data?.status) || 0;
        // PlaceItem 回包只给 field 3/4（出发时刻），权威的 5/6（begin/end）要等下一条 GetTravelInfo。
        // 注意 int64String(缺失) 是字符串 '0'，不能用 || 做回退。
        const timeOf = (primary: any, fallback: any): number => {
            const main = Number(str(primary) || 0);
            return main > 0 ? main : Number(str(fallback) || 0);
        };
        const beginTime = timeOf(trip.begin_time, trip.field_3);
        const endTime = timeOf(trip.end_time, trip.field_4);
        const now = getServerTimeSec();
        const remainingSec = endTime > 0 ? Math.max(0, endTime - now) : 0;
        return {
            status,
            /** 归家后「游历结算」待领（ClaimSettle），前端与自动化都用这个判据 */
            settlePending: settleIsPending(data),
            /**
             * 初始行囊（见面礼）是否待领：TravelData.field 10 = {pending=1, items}。
             * 抓包里还没见过这一层（领过之后整段不下发），读到 pending=1 才算待领；
             * 读不到时为 false，前端仍按原按钮 + 自动化进程内标记处理。
             */
            starterPending: num(data?.field_10?.pending) === 1,
            /** 服务端是否真的下发了 field 10：false 表示无法判断，只能走进程内标记兜底 */
            starterKnown: data?.field_10 != null,
            /** 待结算奖励条目数（field 5 的 rewards 展开后计数），用于界面提示「本次有 N 份奖励」 */
            pendingRewards: pendingRaw(data).rewards,
            dogId,
            dogName: dogName(dogId),
            beginTime,
            endTime,
            remainingSec,
            travelMinutes: beginTime > 0 && endTime > beginTime ? Math.round((endTime - beginTime) / 60) : 0,
            inviteCode: String(data?.invite_code || ''),
            food: placement.food ? itemDto(placement.food) : null,
            toy: placement.toy ? itemDto(placement.toy) : null,
            remaining: (data?.remaining || []).map(itemDto),
        };
    }

    /**
     * 宠物犬显示名。
     *
     * 以前给的是「宠物犬 90002（速度 100）」，界面上一眼看不出是哪只狗在旅行；
     * 配置表 TravelPetDog 里有 name（田园犬/牧羊犬/斑点狗/柯基/护主犬/比熊犬），
     * 直接用真实名字，速度换算成百分比后由前端在卡片上显示「旅行加快 +X%」。
     */
    function dogName(dogId: string) {
        const dog = dogById.get(String(dogId));
        const name = String(dog?.name || '').trim();
        if (name)
            return name;
        return dog ? `宠物犬 ${dogId}` : `宠物犬 ${dogId}`;
    }

    function foodDto(food: any, data: any) {
        const id = str(food.food_id);
        const entry = (data?.foods || []).find((row: any) => str(row.food_id) === id);
        const remaining = (data?.remaining || []).find((row: any) => str(row.id) === id);
        const owned = remaining ? num(remaining.count) : 0;
        const rawShop = food.shop || null;
        // TravelFoodEntry.field 8 = {field_1:4, field_2:旅行等级档位}，实测 1/6/11/16/21；
        // field 14 = {title:"最低等级", value:"30"}（value 是字符串），field 3 = 10000/20 交替，即标价。
        const tier = entry?.tier || {};
        const condition = entry?.condition || {};
        // 标价 / 货币 / goods_id 以 Goods.json（MCGoods.shop_id=3）为准；
        // 协议里的 entry_id 恰好等于 Goods.id，抓包买 30001 用的就是它。
        const shop = rawShop ? {
            goodsId: str(rawShop.goods_id || entry?.entry_id || ''),
            price: Number(rawShop.price) || 0,
            currencyId: String(rawShop.currency_id || ''),
            currency: String(rawShop.currency || ''),
            cond: String(rawShop.cond || ''),
            itemCount: Number(rawShop.item_count) || 1,
            oneBuyCount: Number(rawShop.one_buy_count) || 99,
        } : null;
        const price = Number(shop?.price) || Number(str(entry?.field_3) || 0);
        return {
            ...itemDto({ id: food.food_id, count: owned }),
            name: String(food.name || ''),
            image: String(food.icon || ''),
            rarity: Number(food.rarity) || 0,
            rarityColor: String(food.rarity_color || ''),
            desc: String(food.desc || ''),
            level: Number(food.level) || 1,
            placeMax: Number(food.place_max) || 1,
            // 单份基础时长；出发时按份数线性叠加（实测 2 份宠物香肠 = 8 小时）
            travelMinutes: Number(food.food_traveltime_min) || 0,
            tag: String(food.food_tag || ''),
            effects: String(food.effects || ''),
            unlocked: entry ? num(entry.unlocked) === 1 : false,
            owned,
            /** 解锁所需旅行等级（服务端档位字段，取不到时用配置里的段位值） */
            unlockLevel: Number(str(tier.field_2) || 0) || Number(food.level) || 1,
            unlockTitle: String(condition.title || ''),
            unlockValue: String(condition.value || ''),
            /** 单份售价：0 表示不需购买（服务端标价 10000 金币 / 20 钻石） */
            price,
            currency: String(shop?.currency || ''),
            shop,
        };
    }

    /** 图鉴：把城市顺带当成「已发现」标记的来源，协议里没有显式的城市发现位。 */
    function collectionDto(data: any, owned: Set<string>, cardCount: (id: string) => number, fresh: Set<string>, claimed: Set<number> = new Set()) {
        const cards = uniqueCardIds.map(id => cardDto(id, owned, cardCount(id), fresh.has(id)));
        const ownedCount = cards.filter(card => card.owned).length;
        const rewards = (catalog.collection_rewards || []).map((row: any) => {
            const target = Number(row.target);
            const isClaimed = claimed.has(target);
            return {
                target,
                item: itemDto({ id: row.item_id, count: row.count }),
                // 三态：claimed（已领）> claimable（达标可领）> locked（未达标）。
                // claimed 来自 GetCardBook 回包的 album.claimed，是服务端权威状态。
                state: isClaimed ? 'claimed' : ownedCount >= target ? 'claimable' : 'locked',
            };
        });
        return { total: cards.length, owned: ownedCount, cards, rewards };
    }

    function cityDto(city: any, owned: Set<string>, visited: Set<string>, visitCount = 0) {
        const cards = (city.card_list || []).map((id: any) => cardDto(String(id), owned));
        const name = String(city.name || '');
        return {
            id: str(city.city_id),
            name,
            desc: String(city.desc || ''),
            hidden: !!city.is_lock_hide,
            /**
             * 地图点亮 = 去过这座城，或已经拿到该城的明信片。
             * 「去过」以服务端 GetMap 的到访记录为准（本地日记只读第一页，老城市会漏），
             * 再看明信片，避免只出游没集卡的城一直显示成锁。
             */
            discovered: visited.has(name) || cards.some(card => card.owned),
            /** 到访次数（GetMap 的 visits）；0 = 还没去过 */
            visits: visitCount,
            cards,
            image: String(city.icon || ''),
            position: city.city_pos || { x: 0, y: 0 },
        };
    }

    function inviteDto(row: any) {
        const friend = row?.friend || {};
        const uid = str(friend.uid);
        const state = num(row?.state) || 0;
        const beginTime = Number(str(row?.begin_time) || 0);
        const endTime = Number(str(row?.end_time) || 0);
        const now = getServerTimeSec();
        return {
            uid,
            nickname: String(friend.nickname || ''),
            avatar: String(friend.avatar || ''),
            level: num(friend.level) || 0,
            state,
            /**
             * 已向该好友发出邀请、对方还没处理（TravelInvite.field 2 = 1）。
             * 抓包实测：SendInvite 成功后该行新增 field 2=1 而 state 仍是 1，所以「待响应」只能看这个字段。
             */
            pending: num(row?.pending) === 1,
            beginTime,
            endTime,
            // 界面「旅行中 2时44分」显示的是已经过去的时长，不是剩余时间：
            // 实测两条好友分别为 now-begin 的 164/155 分钟，与截图 2时44分 / 2时35分完全一致。
            elapsedSec: state === FRIEND_STATE.TRAVELING && beginTime > 0 ? Math.max(0, now - beginTime) : 0,
            remainingSec: state === FRIEND_STATE.TRAVELING && endTime > 0 ? Math.max(0, endTime - now) : 0,
            invitedAt: Number(str(friend.invited_at) || 0),
            gifts: (friend.gifts || []).map(itemDto),
        };
    }

    /** 收到的邀请是扁平结构：没有 friend 子消息，也没有等级字段。 */
    function receivedDto(row: any): any {
        const now = getServerTimeSec();
        return {
            uid: str(row?.uid),
            nickname: String(row?.nickname || ''),
            avatar: String(row?.avatar || ''),
            level: 0,
            state: num(row?.state) || 0,
            durationSec: num(row?.duration_sec) || 0,
            durationMin: num(row?.duration_min) || 0,
            inviteCode: String(row?.invite_code || ''),
            beginTime: 0,
            endTime: 0,
            elapsedSec: 0,
            remainingSec: 0,
            invitedAt: now,
            gifts: [],
        };
    }

    async function readInfo() {
        let reply: any;
        try {
            reply = await rpc('GetTravelInfo', 'TravelGetTravelInfoReply', 'TravelGetTravelInfoReply');
        } catch (error: any) {
            if (isTravelFeatureNotOpenError(error)) {
                try { deps.onFeatureLocked?.(error); } catch { /* ignore */ }
            }
            throw error;
        }
        const data = plainReply(reply);
        if (!data) fail('服务端未返回旅行状态');
        // GetTravelInfo 读取成功即确认功能已开启：同步清除锁定冷却态与本地持久化。
        try { deps.onFeatureUnlocked?.(); } catch { /* ignore */ }
        // 服务端给出「已领」特征时记下结算单，后续回包丢标记也不会再判待领。
        noteSettleState(data);
        return data;
    }

    async function readInvites() {
        /**
         * 读邀请列表要串行，失败后按 800 / 1600 / 3200ms 退避重试。
         *
         * 实测（2026-12-12 本地日志）：刚发完邀请紧接着刷新面板，服务端整段回
         * `code=1000032 网络繁忙，请稍候再试。`，面板就显示「好友 0」，
         * 隔两秒手工刷新又全回来 —— 网关对同一账号紧邻请求限流。
         * 更糟的是旧实现用 Promise.allSettled 把失败静默当成空数组，界面就成了「好友消失」。
         */
        let degraded = false;
        let sentReply: any = null;
        let receivedReply: any = null;
        // 串行发：网关对同一账号的并发读取很敏感，两个列表一起发会互相挤掉。
        try { sentReply = await requestInviteList('ListSentInvites', 'TravelListSentInvitesReply'); }
        catch { degraded = true; }
        try { receivedReply = await requestInviteList('ListReceivedInvites', 'TravelListReceivedInvitesReply'); }
        catch { degraded = true; }
        // 注意两份回包结构不同：sent 是 {friend, state, begin, end}，received 是扁平字段。
        const sentList = (sentReply?.invites || []).map(inviteDto);
        const receivedList = (receivedReply?.invites || [])
            .map(receivedDto)
            .filter((row: any) => expiredInvites.get(row.uid) !== row.inviteCode.trim());
        // 顺手把昵称记进缓存：明信片选人面板只有 uid，全靠这里补名字。
        for (const row of sentList) rememberFriendName(row.uid, row.nickname);
        for (const row of receivedList) rememberFriendName(row.uid, row.nickname);
        // 可邀请的排前面，已同行次之，好友旅行中的垫底（与客户端列表顺序一致）
        const rank: Record<number, number> = {
            [FRIEND_STATE.INVITABLE]: 0,
            [FRIEND_STATE.COMPANION]: 1,
            [FRIEND_STATE.TRAVELING]: 2,
            [FRIEND_STATE.FATIGUED]: 3,
        };
        sentList.sort((a: any, b: any) => (rank[a.state] ?? 9) - (rank[b.state] ?? 9));
        // degraded=true 表示这次有列表没读到：前端据此保留上一次的名单，不把空当权威。
        // 网关限流会连续多轮触发，同一进程内 5 分钟只记一条，避免真实问题被刷屏的 warn 淹没。
        if (degraded) {
            const nowMs = Date.now();
            if (nowMs - lastInvitesDegradedLogAt >= INVITES_DEGRADED_LOG_GAP_MS) {
                lastInvitesDegradedLogAt = nowMs;
                logWarn('活动', '同游邀请列表读取降级：网关限流，已保留上次名单', {
                    module: 'activity', event: '宠物旅行邀请列表', result: 'degraded',
                });
            }
        }
        return { sent: sentList, received: receivedList, degraded };
    }

    /**
     * 串行读同游名单（ListSentInvites / ListReceivedInvites）并带退避重试：
     * 刚发完 SendInvite 紧接着读，网关常回 1000032（网络繁忙）；这里按 800 / 1600 / 3200ms 退避，
     * 并把 1000032 记为预期错误码，避免每次尝试都刷一条 warn。最终失败由调用方决定降级策略。
     */
    async function requestInviteList(method: string, type: string) {
        let lastError: any = null;
        // 测试可注入 delays=[0,0,0,0] 免等待；生产走 800 / 1600 / 3200ms 退避。
        const delays = Array.isArray(deps?.invitesRetryDelays) ? deps.invitesRetryDelays : INVITES_RETRY_DELAYS;
        for (let attempt = 0; attempt < delays.length; attempt++) {
            const delay = delays[attempt];
            if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
            try {
                return await rpc(method, type, type, {}, false, true);
            } catch (error: any) {
                lastError = error;
                // 503 / 网络繁忙这类限流才值得重试，参数类错误重试也不会变。
                if (!/1000032|网络繁忙|busy|timeout|超时/i.test(String(error?.message || '')))
                    throw error;
            }
        }
        throw lastError;
    }

    /** 面板分区刷新：trip 只读行程相关数据，memory 只读明信片/日记相关数据。 */
    async function buildTravelActivity(section: 'all' | 'trip' | 'memory') {
        const needTrip = section !== 'memory';
        const needMemory = section !== 'trip';
        // 串行读取，不要让这些只读 RPC 并发压满网关：
        // 一次进宠物旅行首屏如果同时发 GetTravelInfo/Bag/GetDogInfo/GetDailyQuota/
        // GetDiaries/GetCardBook/GetMap/GetCollections，网关会整段无回包，心跳连续
        // miss 5 次后账号被 forced offline（2026-12-19 03:54 实测）。串行后每次只发一个，
        // 心跳有窗口插队；同时 trip 分区不读日记/地图/卡册/藏品，首屏只走 3 个轻量 RPC。
        const data = await readInfo();
        const bagItems = await readBagItems();
        const guardDogId = needTrip ? await readGuardDogId() : '';
        const cardQuota = needMemory ? await readCardQuota() : null;
        const diaries = needMemory ? await readDiaries() : [];
        const bookOwned = needMemory
            ? await readCardBookOwned()
            : { owned: new Set<string>(), counts: new Map<string, number>(), fresh: new Set<string>(), claimed: new Set<number>() };
        const travelMap = needMemory ? await getTravelMap() : { ok: true, cities: [] as any[] };
        let collectionSnapshot: any = null;
        if (needMemory) {
            let lastError: any = null;
            // 藏品激活后会从背包消耗，读不到实时状态就会把已点亮的文创藏品误判成未收集；
            // 放在主流程之后并重试一次，避免与 GetTravelInfo/GetTravelMap 挤在一起超时。
            for (let attempt = 0; attempt < 2; attempt += 1) {
                try {
                    const snapshot = await require('../collections').getCollectionsSnapshot();
                    if (snapshot) {
                        collectionSnapshot = snapshot;
                        break;
                    }
                } catch (cause: any) {
                    lastError = cause;
                }
            }
            if (!collectionSnapshot) {
                logWarn('活动', `文创藏品实时状态读取失败，回退背包计数：${lastError?.message || lastError}`, { module: 'activity-center' });
            }
        }
        const liveCollections = new Map<string, any>();
        for (const series of collectionSnapshot?.series || []) {
            for (const item of series.items || []) {
                const starLevel = Number(item.starLevel || 0);
                liveCollections.set(String(item.id), {
                    ...item,
                    count: Number(item.ownCount || 0),
                    owned: Boolean(item.activated) || starLevel > 0 || Number(item.ownCount || 0) > 0,
                });
            }
        }
        // 背包与卡册取并集：卡册是权威来源，背包对已落袋的道具再做一层兜底。
        const owned = ownedCardIds(bagItems);
        for (const id of bookOwned.owned)
            owned.add(id);
        const counts = countById(bagItems);
        // 卡册的持有张数优先（赠卡/求卡要判「我有没有重复卡」），背包数量兜底。
        const cardCount = (id: string) => {
            const fromBook = bookOwned.counts.get(id);
            return fromBook != null ? fromBook : (counts.get(id) || 0);
        };
        // 明信片分区不读邀请列表：邀请查询要串行发两个 RPC，紧跟其它请求实测会撞 1000032。
        const invites = needTrip
            ? await readInvites()
            : { sent: [], received: [], degraded: false };
        const now = getServerTimeSec();
        const trip = tripDto(data);
        /** 日记里出现过的城市 + 服务端地图里到访过的城市 = 地图上要点亮的城 */
        const visitedCities = new Set(diaries.map((row: any) => row.city).filter(Boolean));
        const visitCountById = new Map<string, number>();
        for (const row of travelMap.cities || []) {
            const name = String(cityById.get(str(row.id))?.name || '');
            if (name) visitedCities.add(name);
            visitCountById.set(str(row.id), num(row.visits));
        }
        // 已解锁的宠物犬与各自状态：协议只在 trip 里下发这两份列表
        const ownedDogIds = new Set((data?.trip?.owned_dogs || []).map((slot: any) => str(slot.dog_id)));
        const dogStateMap = new Map((data?.trip?.dog_states || []).map((slot: any) => [str(slot.dog_id), num(slot.state)]));
        /**
         * trip.owned_dogs 的 field 2 是**休息结束时间戳**（不是 state）。
         * 2026-12-11 xin2.har：{90031, 1796998839} 配 state=3，正好对应界面「剩余 3时55分29秒」。
         */
        const restEndMap = new Map<string, number>(
            (data?.trip?.owned_dogs || []).map((slot: any) => [str(slot.dog_id), Number(str(slot.state) || 0)] as [string, number]),
        );
        /**
         * 同行好友：只认 GetTravelInfo 实时下发的 TravelData.field 11
         * （repeated {uid,nickname,avatar,flag}，2026-12-11「信.har」实测 {1:1224669173, 2:"非仙", 3:头像, 4:1}）。
         * 它是**当前行程**的同行名单且双向生效（你邀请被接受 / 别人邀请你被接受都会进这里）：
         * 同一次行程中途从空 {4:1} 变成 {非仙,…}（h1 ts 1796972388 → xin1 ts 1796983110）。
         * 不能拿 ListSentInvites 的 state=6 行兜底——那是好友列表里的持久结伴标记，
         * 单人出行时会把历史结伴好友误展示成本次同行者（2026-12-12 用户实测踩坑）。
         */
        const companions = (data?.companions || [])
            .map((row: any) => ({
                uid: str(row.uid),
                nickname: String(row.nickname || ''),
                avatar: String(row.avatar || ''),
            }))
            .filter((row: any) => row.uid && row.uid !== '0');
        for (const row of companions) rememberFriendName(row.uid, row.nickname);
        const companionCount = companions.length;
        // 宠物游历等级：basic.field 1 = 等级、field 2 = 当前等级内的经验（结算 259 经验后 1→2、余 59）。
        const level = Math.max(1, num(data?.basic?.level) || 1);
        const exp = Math.max(0, num(data?.basic?.exp) || 0);
        const nextLevel = levelRows.find((row: any) => Number(row.level) === level);
        const nextLevelExp = nextLevel ? Number(nextLevel.exp) || 0 : 0;
        const inviteDeadline = trip.beginTime > 0 ? trip.beginTime + INVITE_WINDOW_SEC : 0;
        return {
            activityId: ACTIVITY_ID,
            groupId: ACTIVITY_GROUP_ID,
            title: '川蜀纪行',
            serverTime: now,
            beginTime: ACTIVITY_BEGIN,
            endTime: ACTIVITY_END,
            active: now >= ACTIVITY_BEGIN && now <= ACTIVITY_END,
            trip,
            /** 游历结算待领（TravelData.field 6 结算单，页面「领取」按钮与自动化共用） */
            settlePending: settleIsPending(data),
            /** 宠物游历等级与经验（basic.field 1/2）；等级决定食物解锁段位 */
            level,
            exp,
            nextLevelExp,
            /** 等级解锁的宠物特长（levels[].unlock_skill_ids） */
            levelSkills: (nextLevel?.unlock_skill_ids == null
                ? []
                : String(nextLevel.unlock_skill_ids).split(';').filter(Boolean))
                .map((id: string) => ({
                    id,
                    name: String(skillById.get(id)?.name || id),
                    desc: String(skillById.get(id)?.desc || ''),
                })),
            /** 当前守护中的宠物犬 id；非空时对应狗卡片要显示「守护中」并提供收回 */
            guardDogId,
            dogs: (catalog.dogs || []).map((dog: any) => ({
                id: str(dog.dog_id),
                name: String(dog.name || ''),
                speed: Number(dog.speed) || 0,
                skills: String(dog.skill_ids || '').split(';').filter(Boolean),
                /** 技能 id → 名称/说明（900 长见识 / 901 导航仪 / 9002101 不白来 / 9003101 伴手礼） */
                skillList: String(dog.skill_ids || '').split(';').filter(Boolean).map((id: string) => ({
                    id,
                    name: String(skillById.get(id)?.name || id),
                    desc: String(skillById.get(id)?.desc || ''),
                })),
                skillDesc: String(dog.skill_desc || ''),
                /** 界面「旅行加快 +1% / +2% / +5%」= speed / 100 */
                speedBonus: Math.round((Number(dog.speed) || 0) / 100 * 10) / 10,
                image: String(dog.icon || ''),
                // 协议只在 trip.field 1 下发「已拥有的宠物犬」，不在列表里的就是没解锁
                unlocked: ownedDogIds.has(str(dog.dog_id)),
                /**
                 * trip.field 2 的每只狗状态（2026-12-11 多份抓包实测）：
                 * 0 空闲 / 2 旅行中 / 3 休息中（旅行回来要歇，界面有倒计时，期间不能出游）。
                 * 4 未在自家宠物上出现过，按好友侧枚举（4=疲劳中）同义处理，仅作展示。
                 */
                state: dogStateMap.get(str(dog.dog_id)) ?? 0,
                busy: (dogStateMap.get(str(dog.dog_id)) ?? 0) === 2,
                resting: (dogStateMap.get(str(dog.dog_id)) ?? 0) === 3,
                /** 休息结束时间戳（trip.owned_dogs.field 2），0 表示不在休息 */
                restEndTime: restEndMap.get(str(dog.dog_id)) || 0,
                restRemainingSec: Math.max(0, (restEndMap.get(str(dog.dog_id)) || 0) - now),
                pendingClaim: false,
                fatigued: (dogStateMap.get(str(dog.dog_id)) ?? 0) === 4,
                /** 正在农场守护：必须先收回才能出游（DogService.WithdrawDog） */
                guarding: guardDogId === str(dog.dog_id),
                shop: dog.shop || null,
            })),
            foods: (catalog.foods || []).map((food: any) => foodDto(food, data)),
            // 玩具库存和食物同源于 data.remaining（实测 70110003×2），
            // 之前写死 count:1 导致界面既不显示库存、也判不出没货。
            toys: (catalog.toys || []).map((toy: any) => ({
                ...itemDto({ id: toy.toy_id, count: (() => {
                    const row = (data?.remaining || []).find((item: any) => str(item?.id) === str(toy.toy_id));
                    return row ? num(row.count) : 0;
                })() }),
                name: String(toy.name || ''),
                image: String(toy.icon || ''),
                rarity: Number(toy.rarity) || 0,
                type: String(toy.toy_type || ''),
                desc: String(toy.desc || ''),
            })),
            cities: (catalog.cities || []).map((city: any) => cityDto(city, owned, visitedCities, num(visitCountById.get(str(city.city_id))) || 0)),
            /** 游历日记：界面上是「日记」本子，条目按时间倒序 */
            diaries,
            collection: collectionDto(data, owned, cardCount, bookOwned.fresh, bookOwned.claimed),
            /**
             * 明信片收件箱：kind=1 好友赠卡（可收取）、kind=2 好友求卡（可同意/谢绝）。
             * 未解锁卡册或服务不可用时是空数组，界面自动隐藏该区块。
             */
            cardInbox: needMemory ? await readCardInbox() : [],
            /** 新收录未查看的明信片 id（NEW 角标），「标为已读」用这批 id */
            cardFresh: [...bookOwned.fresh],
            /**
             * 宠物寄回来的信（TravelData.field 9）。抓包一例：
             * {state:1, letter_id:5, created_at, rewards:[1005×20], dog_id:90003, begin_time}
             */
            letters: (data?.letters || []).map((letter: any) => {
                const dogId = str(letter.dog_id);
                return {
                    state: num(letter.state) || 0,
                    letterId: str(letter.letter_id),
                    createdAt: Number(str(letter.created_at) || 0),
                    beginTime: Number(str(letter.begin_time) || 0),
                    dogId,
                    dogName: dogName(dogId),
                    rewards: (letter.rewards || []).map((item: any) => ({
                        id: str(item.id),
                        count: num(item.count),
                        name: String(catalog.item_names?.[str(item.id)] || ''),
                    })),
                };
            }),
            /** 文创藏品（旅行纪念第二个 tab「蜀不胜数」，ItemInfo type35 组 6） */
            collections: (catalog.collections || []).map((row: any) => {
                const id = str(row.id);
                const held = counts.get(id) || 0;
                const city = String(row.city || '');
                const live = liveCollections?.get(id) || null;
                return {
                    id,
                    name: String(row.name || ''),
                    desc: String(row.desc || ''),
                    effectDesc: String(row.effect_desc || ''),
                    rarity: Number(row.rarity) || 0,
                    rarityColor: String(row.rarity_color || ''),
                    series: String(row.series || ''),
                    // 素材在 extraRes 的 collectIcon/ 下，前端按前缀找目录
                    image: String(row.icon || ''),
                    /** 出自哪个城市：TravelCity.collect_list 里挂着这件的城（实测熊猫基地） */
                    city,
                    /** 获取途径文案：详情弹层直接用，避免前端再拼一遍 */
                    wayDesc: city ? `在川蜀·${city}旅行中有机会带回` : '川蜀旅途中随机获得',
                    // 已激活（升星）的藏品会从背包消耗掉，不能只看背包持有数；以藏品实时状态为准。
                    // starLevel > 0 或实时列表里存在该藏品都说明已经点亮，避免回包字段缺失时误显示“未收集”。
                    owned: Boolean(live?.owned) || Number(live?.starLevel || 0) > 0 || held > 0,
                    activated: Boolean(live?.activated) || Number(live?.starLevel || 0) > 0,
                    displayed: Boolean(live?.displayed),
                    starLevel: Number(live?.starLevel || 0),
                    count: Math.max(held, Number(live?.count || 0)),
                };
            }),
            /** 卡牌碎片·川蜀（ItemInfo 1010）：明信片册顶部的持有数 */
            cardChip: {
                id: str(catalog.card_chip?.id || '1010'),
                name: String(catalog.card_chip?.name || '卡牌碎片·川蜀'),
                desc: String(catalog.card_chip?.desc || ''),
                image: String(catalog.card_chip?.icon || ''),
                count: counts.get(str(catalog.card_chip?.id || '1010')) || 0,
                /** 解锁一张明信片需要的碎片区间（Card.unlock_fragment_cost：10/20/60） */
                minCost: fragmentCosts.length ? Math.min(...fragmentCosts) : 0,
                maxCost: fragmentCosts.length ? Math.max(...fragmentCosts) : 0,
            },
            /** 每日赠送 / 索要次数（CardBookService.GetDailyQuota）；读不到时为 null */
            cardQuota,
            /** 行囊购买弹层的钱包余额：1001 金币 / 1004 钻石 / 1005 金豆豆 */
            wallet: {
                gold: counts.get('1001') || 0,
                diamond: counts.get('1004') || 0,
                goldBean: counts.get('1005') || 0,
            },
            /**
             * 宠物寄信的信纸模板（catalog.letters），与「游历日记」不是一回事：
             * 日记是每次旅行结束生成的记录（GetDiaries），这里只是信纸样式表。
             */
            letterTemplates: (catalog.letters || []).map((letter: any) => ({
                id: str(letter.letter_id),
                content: String(letter.content || ''),
                rewards: String(letter.rewards || ''),
            })),
            invites: {
                ...invites,
                /** 正在同游的好友（只认 GetTravelInfo 实时下发的 TravelData.field 11） */
                companions,
                inviteCode: String(data?.invite_code || ''),
                companionCount,
                alreadyCompanion: companionCount > 0,
                inviteWindowSec: INVITE_WINDOW_SEC,
                inviteDeadline,
                // TravelData.status 是行程序号（第 2 次出发=2），不能拿来判「旅行中」；
                // 用出发/结束时刻判：正在旅行且出发未超 1 小时窗口才可邀请。
                inviteOpen: trip.beginTime > 0
                    && (trip.endTime <= 0 || now < trip.endTime)
                    && inviteDeadline > now,
            },
            capabilities: {
                place: true,
                claimInitial: true,
                invite: true,
                // 没有独立的 AcceptInvite RPC：接受邀请 = PlaceItem 携带 companionUid + inviteCode 出发。
                acceptInvite: true,
            },
        };
    }

    /**
     * 出发行囊校验。
     *
     * - 单人：食物 + 玩具（可不带）+ 狗；食物份数 1..配置 place_max（实测 9），
     *   玩具份数可选、默认 1，且**不能超过食物份数**（2026-12-27 游戏更新后的规则）。
     *   玩具库存全为 0 时允许 toyId 为空串 / 0 / null，请求里直接省略 toy 子消息。
     * - 被邀请方同游（guest=true）：行囊由邀请方提供，**不需要选食物和玩具**，
     *   只校验出游狗；请求里 food / toy 两个子消息都不发（参考 Xb-Fishing 的 withInvitation）。
     */
    function normalizePlaceInput(input: any, guest = false) {
        const dogId = str(input?.dogId) || DEFAULT_DOG_ID;
        if (!dogById.has(dogId)) fail('宠物犬不存在', 'TRAVEL_INPUT_INVALID');
        if (guest) return { foodId: '', toyId: '', dogId, foodCount: 0, toyCount: 0 };
        const foodId = str(input?.foodId) || DEFAULT_FOOD_ID;
        const rawToy = input?.toyId == null ? '' : str(input.toyId);
        const toyId = rawToy === '0' ? '' : rawToy;
        if (!foodById.has(foodId)) fail('食物不存在', 'TRAVEL_INPUT_INVALID');
        if (toyId && !toyById.has(toyId)) fail('玩具不存在', 'TRAVEL_INPUT_INVALID');
        const toCount = (raw: any) => (
            typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '') ? Number(raw) : NaN
        );
        // 食物份数：缺省 1；显式非法值（0 / 负数 / 小数 / 超上限）直接拒绝，不悄悄改回 1。
        const maxFoodCount = Math.max(1, Number(foodById.get(foodId)?.place_max) || 9);
        const rawFoodCount = input?.foodCount;
        const foodCount = rawFoodCount == null || rawFoodCount === '' ? 1 : toCount(rawFoodCount);
        if (!Number.isSafeInteger(foodCount) || foodCount < 1 || foodCount > maxFoodCount)
            fail(`食物份数无效，必须是 1~${maxFoodCount} 的整数`, 'TRAVEL_INPUT_INVALID');
        // 玩具份数：没选玩具恒 0；选了玩具缺省 1，必须是正整数且不超过食物份数。
        const rawToyCount = input?.toyCount;
        const toyCount = !toyId
            ? 0
            : rawToyCount == null || rawToyCount === '' ? 1 : toCount(rawToyCount);
        if (toyId && (!Number.isSafeInteger(toyCount) || toyCount < 1))
            fail('玩具份数无效，必须是正整数', 'TRAVEL_INPUT_INVALID');
        if (toyId && toyCount > foodCount)
            fail('玩具数量不能超过食物数量', 'TRAVEL_INPUT_INVALID');
        return { foodId, toyId, dogId, foodCount, toyCount };
    }

    async function placeItem(input: any) {
        // 守护中的狗不能出游：界面会先调 WithdrawDog 收回（DogService），
        // 这里不再额外读一次 DogInfo，避免每次出发多一发 RPC。
        // 同游出发：field 4/5/6 分别是邀请人 uid、同游行程序号、邀请码。
        // field 5 不是固定 1：它是收到的邀请里的 state（邀请方 TravelData.status，如实测 106）。
        // 固定发 1 只对第 1 趟行程的邀请碰巧成立，其它行程会被回 1049018「当前邀请已失效」。
        // 注意 str(undefined) 会给出 '0'，这里必须显式判空，否则单人出发会被当成 uid 非法。
        const rawCompanion = input?.companionUid == null ? '' : String(input.companionUid).trim();
        const companionUid = rawCompanion === '0' ? '' : rawCompanion;
        const inviteCode = companionUid ? String(input?.inviteCode || '').trim() : '';
        if (companionUid && !/^[1-9]\d{4,19}$/.test(companionUid))
            fail('同游好友 uid 无效', 'TRAVEL_INPUT_INVALID');
        if (companionUid && !inviteCode)
            fail('同游出发缺少邀请码', 'TRAVEL_INPUT_INVALID');
        // 同游行程序号（field 5）：按 companionTripNumber 透传，默认 1（兼容旧调用方/首趟邀请）；单人恒 0。
        const rawTripNumber = input?.companionTripNumber ?? input?.companionFlag ?? 1;
        const companionTripNumber = companionUid ? Number(rawTripNumber) : 0;
        if (companionUid && (!Number.isSafeInteger(companionTripNumber) || companionTripNumber < 1))
            fail('同游行程序号无效，请重新选择邀请', 'TRAVEL_INPUT_INVALID');
        const picking = normalizePlaceInput(input, Boolean(companionUid));
        // 出发请求体：1049003 兜底时要用同一份行囊原样重发，所以单独抽出来。
        const sendPlace = async () => {
            try {
                return await rpc('PlaceItem', 'TravelPlaceItemRequest', 'TravelPlaceItemReply', {
                    // 被邀请方同游：行囊由邀请方提供，food / toy 都不发（新协议只带狗 + field 4/5/6）。
                    food: companionUid ? undefined : { id: picking.foodId, count: picking.foodCount },
                    // 没玩具就不发这个子消息：proto3 会省略 undefined，服务端按空行囊位处理。
                    toy: !companionUid && picking.toyId ? { id: picking.toyId, count: picking.toyCount } : undefined,
                    dog_id: picking.dogId,
                    companion_uid: companionUid || 0,
                    companion_flag: companionTripNumber,
                    invite_code: companionUid ? inviteCode : '',
                }, false, false, travelLedgerAttribution('place_item', '已出行', '宠物出行', 'TravelService.PlaceItem'));
            } catch (error: any) {
                // 1049018：邀请已失效。最常见的原因是 field 5（companion_flag）没带对：
                // 它必须是邀请里的 state（邀请方行程序号），不是固定 1。只有带对了仍被拒才说明邀请真失效。
                // 记下这封邀请码，邀请列表随即把它过滤掉，避免自动化每轮重试同一份死邀请；
                // 好友重新邀请会换新的 invite_code，届时自然恢复可见。
                if (companionUid && /\b1049018\b/.test(String(error?.message || ''))) {
                    expiredInvites.set(companionUid, inviteCode);
                    fail('当前同游邀请已失效，请等待好友重新邀请（code=1049018）', 'TRAVEL_INVITE_EXPIRED');
                }
                throw error;
            }
        };
        return serializeMutation(async () => {
            let reply: any;
            let autoSettled = false;
            try {
                reply = await sendPlace();
            } catch (error: any) {
                // 1049003「当前不能调整行囊」在实网就是「上一趟游历结算没领」（2026-12-12 复现：
                // status=4 待结算时点出发必报这个码，手动 ClaimSettle 后立刻能出发）。
                // 兜底：既然这个码明确指向未结算，就不再问判据，直接补领一次；
                // 真领到了就把同一份行囊原样重发，用户不用自己去点「领取」。
                // 注意不能调 claimTravelSettle()：它也走 serializeMutation，在本次临界区内再入会互相排死。
                if (!/code=1049003/.test(String(error?.message || '')))
                    throw error;
                const claim = await claimSettleOnce();
                if (!claim.claimed) throw error;
                autoSettled = true;
                try {
                    reply = await sendPlace();
                } catch (retryError: any) {
                    // 补领成功但重发仍被 1049003 拒：给一句能照做的提示，别只留服务端原文。
                    if (/code=1049003/.test(String(retryError?.message || '')))
                        fail('上一趟行程的游历结算还没领取，领取后再出发', 'TRAVEL_SETTLE_PENDING');
                    throw retryError;
                }
            }
            const data = plainReply(reply);
            // TravelData.status（field 3）是行程序号不是状态枚举：第 1 次旅行中=1、
            // 领完结算=0、第 2 次出发=2。拿它判成败会把一天内的第 2 次出发
            // 误报成「出发未被服务端接受」（2026-12-12 实测，服务端已受理）。
            // 出发是否被受理看 trip 的出发/结束时刻（PlaceItem 回包写 trip field_3/4）
            // 或狗已进入旅行态；真正被拒绝时 rpc 层会抛网关错误码，走不到这里。
            const trip = data?.trip || {};
            const departed = [trip.field_3, trip.field_4, trip.begin_time, trip.end_time]
                .some((value: any) => Number(str(value) || 0) > 0)
                || (Array.isArray(trip.dog_states)
                    && trip.dog_states.some((slot: any) => num(slot?.state) === 2));
            if (!departed) fail('出发未被服务端接受，请刷新后重试', 'TRAVEL_REJECTED');
            const dto = tripDto(data);
            // companionConfirmed：仅同游出发时附带；回包 companions 里出现邀请人 uid 才算服务端确认同行。
            const companionConfirmed = companionUid
                ? (Array.isArray(data?.companions) ? data.companions : [])
                    .some((row: any) => str(row?.uid) === companionUid)
                : undefined;
            // autoSettled：本次出发途中自动补领了上一趟结算，前端/自动化据此换一句提示。
            return {
                ...dto,
                ...(autoSettled ? { autoSettled: true } : {}),
                ...(companionUid ? { companionConfirmed } : {}),
            };
        });
    }

    /**
     * 回读已发邀请列表里某 uid 的行（核实 SendInvite 是否实际建立了邀请）。
     * 走与面板相同的退避重试：紧跟在 SendInvite 之后读名单实测必撞 1000032 限流
     * （2026-12-27 日志里 57 次「邀请失败」前 100% 伴随一条 ListSentInvites 1000032 warn）。
     * readable=false 表示名单没读到、无法下结论，不能当成「好友不可邀请」。
     */
    async function findSentInvite(target: string): Promise<{ readable: boolean; state?: number; pending?: boolean }> {
        try {
            const reply = await requestInviteList('ListSentInvites', 'TravelListSentInvitesReply');
            const row = (reply?.invites || []).find((item: any) => str(item?.friend?.uid) === target);
            return row
                ? { readable: true, state: num(row.state) || 0, pending: num(row.pending) === 1 }
                : { readable: true };
        } catch {
            return { readable: false };
        }
    }

    async function sendInvite(uid: any) {
        const target = str(uid);
        if (!/^[1-9]\d{4,19}$/.test(target)) fail('好友 uid 无效', 'TRAVEL_INPUT_INVALID');
        return serializeMutation(async () => {
            const reply = await rpc('SendInvite', 'TravelSendInviteRequest', 'TravelSendInviteReply', {
                uid: encodeUidVarint(target),
            }, false, false, travelLedgerAttribution('send_invite', '已发出同游邀请', '邀请同游', 'TravelService.SendInvite'));
            const status = num(reply?.status);
            const expireMinutes = num(reply?.expire_minutes) || 0;
            const inviteCode = String(reply?.invite_code || '');
            // status 不是「1=成功」的成败枚举：除了首趟抓包的 status=1，运行日志里成功邀请还实测过 status=67、
            // 以及大量 19..108 的逐日递增序号（与 TravelData.status 行程序号、收到的邀请 state 同量级）。
            // 同一量级的序号后续还要原样回填到 PlaceItem.companion_flag，所以非 1 不能直接判死：
            // 回读已发邀请列表，用「待响应 marker pending」或「已同行 state=6」核实。
            if (status !== 1) {
                const row = await findSentInvite(target);
                if (row.readable && row.pending) {
                    return { status, expireMinutes, inviteCode, note: '邀请已发出，等待好友响应' };
                }
                if (row.readable && row.state === FRIEND_STATE.COMPANION) {
                    return { status, expireMinutes, inviteCode, note: '该好友已是你的结伴好友，本活动内无需重复邀请' };
                }
                if (!row.readable) {
                    // SendInvite 本身已被网关受理（error_code=0、带 status/invite_code），只是紧接着的名单核实被限流。
                    // 不能把限流误报成「服务端拒绝邀请」：按未核实成功返回，下一轮名单的 pending 自会给出结论。
                    return { status, expireMinutes, inviteCode, unverified: true, note: '邀请已发出，名单核实被网关限流，待下轮名单确认' };
                }
                fail(`邀请未被服务端接受（status=${status}${row.state !== undefined ? `，好友当前状态 ${row.state}` : ''}）`, 'TRAVEL_REJECTED');
            }
            return { status, expireMinutes, inviteCode };
        });
    }

    /**
     * 收回守护中的宠物犬。
     *
     * 抓包（2026-12-11 三份 HAR 一致）：DogService.WithdrawDog 请求体为空，
     * 回包 4 字节 `08 ...` = {dog_id: 90031}，即刚收回的那只。
     * 收回后 current_dog_id 消失，宠物才能进入旅行。
     */
    async function withdrawGuardDog() {
        return serializeMutation(async () => {
            const type = types.WithdrawDogRequest;
            if (!type) fail('协议类型缺失: WithdrawDogRequest', 'TRAVEL_PROTO_MISSING');
            const request = type.encode(type.fromObject({})).finish();
            const { body, meta } = await sendMsgAsync(DOG_SERVICE, 'WithdrawDog', Buffer.from(request), {
                ledgerAttribution: travelLedgerAttribution('withdraw_guard', '已收回看护中的宠物犬', '收回看护犬', 'DogService.WithdrawDog'),
            });
            const errorCode = Number(meta?.error_code ?? 0);
            if (errorCode !== 0) {
                const detail = String(meta?.error_message || '');
                fail(`收回宠物被拒绝（code=${errorCode}${detail ? ` ${detail}` : ''}）`, 'TRAVEL_REJECTED');
            }
            const reply = types.WithdrawDogReply ? types.WithdrawDogReply.decode(body) : {};
            const raw = reply?.dog_id;
            const withdrawn = raw == null ? '' : String(str(raw));
            return { ok: true, dogId: withdrawn === '0' ? '' : withdrawn, guardDogId: '' };
        });
    }

    /**
     * 启用守护（看护）。
     *
     * 抓包「看护和收回.har」2026-12-11：DogService.DeployDog
     *   请求 `08 af bf 05` = {dog_id: 90031}（bodyLen 4）
     *   回包 `08 af bf 05` = {dog_id: 90031}，与请求同值。
     * 守护与旅行只对「同一只狗」互斥：另一只狗在旅行时仍然可以启用这只狗看护，
     * 所以这里不检查 trip 状态，只校验狗存在。
     */
    async function deployGuardDog(dogIdInput: unknown) {
        const dogId = str(dogIdInput);
        if (!dogId || dogId === '0')
            fail('宠物犬 id 无效', 'TRAVEL_INPUT_INVALID');
        // dogById 是配置目录的本地缓存，只在已加载时做校验。
        // 目录为空时不能拦：否则目录未初始化会把合法请求挡成「宠物犬不存在」，
        // 用户只看到一句和真实原因无关的报错。是否可上场交给服务端判定。
        if (dogById.size && !dogById.has(dogId))
            fail('宠物犬不存在', 'TRAVEL_INPUT_INVALID');
        return serializeMutation(async () => {
            const type = types.DeployDogRequest;
            if (!type)
                fail('协议类型缺失: DeployDogRequest', 'TRAVEL_PROTO_MISSING');
            const request = type.encode(type.fromObject({ dog_id: Number(dogId) })).finish();
            const { body, meta } = await sendMsgAsync(DOG_SERVICE, 'DeployDog', Buffer.from(request), {
                ledgerAttribution: travelLedgerAttribution('deploy_guard', '已派驻宠物犬看护', '派驻看护犬', 'DogService.DeployDog'),
            });
            const errorCode = Number(meta?.error_code ?? 0);
            if (errorCode !== 0) {
                const detail = String(meta?.error_message || '');
                fail(`启用看护被拒绝（code=${errorCode}${detail ? ` ${detail}` : ''}）`, 'TRAVEL_REJECTED');
            }
            const reply = types.DeployDogReply ? types.DeployDogReply.decode(body) : {};
            const raw = reply?.dog_id;
            const deployed = raw == null ? '' : String(str(raw));
            const guardId = deployed === '0' ? dogId : deployed;
            return { ok: true, dogId: guardId, guardDogId: guardId, name: dogName(guardId) };
        });
    }

    /**
     * 好友持有某张明信片的数量（CardBookService.GetFriendCardCounts，请求 {1:card_id}）。
     *
     * 回包是 repeated {2:[{1:uid, 2:count, 3:valid(可交易布尔), 4:unlocked}]}。
     * 注意：2026-12-11 那份 40B 抓包每行只有 `3=1`，没有下发 count（解码为 0），
     * 以前把 field 3 当 count，才出现「四个好友恒 1 张」的假象。
     * 所以 count>0 才代表真的知道张数，否则只能确认「这个人可赠送」。
     * 索要面板用它列出「谁有这张卡」；只做只读查询，不消耗次数。
     */
    async function readFriendCardCounts(cardIdInput: unknown) {
        const cardId = str(cardIdInput);
        if (!cardId || cardId === '0')
            fail('明信片 id 无效', 'TRAVEL_INPUT_INVALID');
        if (!cardById.has(cardId))
            fail('明信片不存在', 'TRAVEL_INPUT_INVALID');
        const requestType = types.CardBookGetFriendCardCountsRequest;
        const replyType = types.CardBookGetFriendCardCountsReply;
        if (!requestType || !replyType)
            fail('协议类型缺失: GetFriendCardCounts', 'TRAVEL_PROTO_MISSING');
        const request = requestType.encode(requestType.fromObject({ card_id: Number(cardId) })).finish();
        const { body, meta } = await sendMsgAsync(CARD_BOOK_SERVICE, 'GetFriendCardCounts', Buffer.from(request));
        const errorCode = Number(meta?.error_code ?? 0);
        if (errorCode !== 0) {
            const detail = String(meta?.error_message || '');
            fail(`查询好友持卡失败（code=${errorCode}${detail ? ` ${detail}` : ''}）`, 'TRAVEL_REJECTED');
        }
        const reply = replyType.decode(body);
        const rows = (reply.counts || [])
            .map((row: any) => ({
                uid: str(row.uid),
                count: num(row.count) || 0,
                tradeable: Number(row.valid) === 1,
            }))
            .filter((row: any) => row.uid && row.uid !== '0');
        // 回包里没有昵称：用缓存补齐，缺的再低频拉一次好友列表。
        await ensureFriendNames(rows.map((row: any) => row.uid));
        return rows.map((row: any) => ({ ...row, name: friendNames.get(row.uid) || '' }));
    }

    /**
     * 用卡牌碎片解锁明信片（CardBookService.UnlockCardByFragment，请求 {1:card_id}）。
     *
     * 抓包实测：碎片不足时服务端回 error_code=1000019、error_message="卡牌碎片·川蜀不足"，
     * 这里把服务端原文直接抛出去，界面就能显示「还差 N 个碎片」这类可操作提示，
     * 而不是笼统的「操作失败」。成功回包没抓到，状态靠重新读背包判定。
     */
    async function unlockCardByFragment(cardIdInput: unknown) {
        const cardId = str(cardIdInput);
        if (!cardId || cardId === '0')
            fail('明信片 id 无效', 'TRAVEL_INPUT_INVALID');
        const card = cardById.get(cardId);
        if (!card)
            fail('明信片不存在', 'TRAVEL_INPUT_INVALID');
        return serializeMutation(async () => {
            const type = types.CardBookUnlockCardByFragmentRequest;
            if (!type)
                fail('协议类型缺失: UnlockCardByFragmentRequest', 'TRAVEL_PROTO_MISSING');
            const request = type.encode(type.fromObject({ card_id: Number(cardId) })).finish();
            const { body, meta } = await sendMsgAsync(CARD_BOOK_SERVICE, 'UnlockCardByFragment', Buffer.from(request), {
                ledgerAttribution: travelLedgerAttribution(
                    'unlock_card',
                    `已使用碎片解锁明信片「${card.name || cardId}」`,
                    `解锁明信片「${card.name || cardId}」`,
                    'CardBookService.UnlockCardByFragment',
                    cardId,
                ),
            });
            const errorCode = Number(meta?.error_code ?? 0);
            if (errorCode !== 0) {
                const detail = String(meta?.error_message || '');
                fail(detail || `解锁被拒绝（code=${errorCode}）`, 'TRAVEL_REJECTED');
            }
            return {
                ok: true,
                cardId,
                name: String(card.name || ''),
                cost: Number(card.cost) || 0,
            };
        });
    }

    /**
     * 明信片收件箱（CardBookService.GetCardInbox，空请求）。
     *
     * 回包 {1: [{1: message uuid, 2: kind, 3: uid, 4: card_id, 5: created, 6: dog, 7: 昵称}]}。
     * kind：1 = 好友赠来的卡（收取后进卡册）、2 = 好友发起的求卡（同意=送出、谢绝=拒绝）。
     * 读失败返回空数组：收件箱读不到不影响卡册、游历主流程。
     */
    async function readCardInbox() {
        try {
            const replyType = types.CardBookGetCardInboxReply;
            if (!replyType) return [];
            const requestType = types.CardBookGetCardInboxRequest;
            const request = requestType ? requestType.encode(requestType.fromObject({})).finish() : Buffer.alloc(0);
            const { body, meta } = await sendMsgAsync(CARD_BOOK_SERVICE, 'GetCardInbox', Buffer.from(request));
            if (Number(meta?.error_code ?? 0) !== 0) return [];
            const reply = replyType.decode(body || new Uint8Array());
            const rows = (reply?.messages || [])
                .map((row: any) => ({
                    message: String(row.message || ''),
                    kind: num(row.kind),
                    uid: str(row.uid),
                    cardId: str(row.card_id),
                    createdAt: num(row.created_at),
                    nickname: String(row.nickname || ''),
                }))
                .filter((row: any) => row.message && row.cardId && row.cardId !== '0');
            // 收件箱带昵称：同样记进缓存，供持卡面板补名字。
            for (const row of rows) rememberFriendName(row.uid, row.nickname);
            return rows;
        } catch {
            return [];
        }
    }

    /** 收件箱消息 id 校验：只接受可打印短串（服务端下发的是 uuid）。 */
    function cardMessageId(value: unknown): string {
        const message = String(value || '');
        if (!/^[\w-]{8,192}$/.test(message)) fail('明信片消息无效，请刷新收件箱', 'TRAVEL_INPUT_INVALID');
        return message;
    }

    /**
     * 赠送 / 索要明信片（CardBookService.GiftCard 与 RequestCard 同一套请求结构）。
     *
     * 请求 `{1: 客户端随机 uuid, 2: 好友 uid, 3: 卡 id}`：1 是本次请求的去重串，
     * 服务端回显；2 是对方 uid；3 是卡。
     * 回包：GiftCard → {1: 卡状态, 2: 今日剩余赠送次数}；RequestCard → {1: 今日剩余索要次数}。
     */
    async function sendCardOrder(method: 'GiftCard' | 'RequestCard', uidInput: unknown, cardIdInput: unknown) {
        const label = method === 'GiftCard' ? '赠送' : '索要';
        const uid = str(uidInput);
        if (!/^[1-9]\d{4,19}$/.test(uid))
            fail('好友 uid 无效', 'TRAVEL_INPUT_INVALID');
        const cardId = str(cardIdInput);
        const card = cardById.get(cardId);
        if (!card)
            fail('明信片不存在', 'TRAVEL_INPUT_INVALID');
        return serializeMutation(async () => {
            const type = types.CardBookCardOrderRequest;
            if (!type)
                fail('协议类型缺失: CardOrderRequest', 'TRAVEL_PROTO_MISSING');
            const request = randomUUID();
            const payload = type.encode(type.fromObject({ request, uid: Number(uid), card_id: Number(cardId) })).finish();
            const { body, meta } = await sendMsgAsync(CARD_BOOK_SERVICE, method, Buffer.from(payload), {
                ledgerAttribution: travelLedgerAttribution(
                    method === 'GiftCard' ? 'gift_card' : 'request_card',
                    method === 'GiftCard'
                        ? `已赠送明信片「${card.name || cardId}」`
                        : `已向好友索要明信片「${card.name || cardId}」`,
                    `${label}明信片「${card.name || cardId}」`,
                    `CardBookService.${method}`,
                    cardId,
                ),
            });
            const errorCode = Number(meta?.error_code ?? 0);
            if (errorCode !== 0) {
                const detail = String(meta?.error_message || '');
                fail(detail || `${label}明信片被拒绝（code=${errorCode}）`, 'TRAVEL_REJECTED');
            }
            const replyType = method === 'GiftCard' ? types.CardBookGiftCardReply : types.CardBookRequestCardReply;
            const reply = replyType ? replyType.decode(body || new Uint8Array()) : ({} as any);
            return {
                ok: true,
                method,
                request,
                uid,
                cardId,
                name: String(card.name || ''),
                giftsLeft: method === 'GiftCard' ? num(reply?.gifts_left) : undefined,
                askLeft: method === 'RequestCard' ? num(reply?.ask_left) : undefined,
            };
        });
    }

    /**
     * 收取好友赠来的明信片（CardBookService.ClaimCardGift）。
     *
     * 请求 {message: 收件箱消息 id}，回包 {card: 变动后的卡, rewards: 奖励道具}。
     * 已有同款重复卡时服务端会折成碎片（道具 1010），rewards 里带 1010 即「碎片奖励」。
     */
    async function claimCardGift(messageInput: unknown) {
        const message = cardMessageId(messageInput);
        return serializeMutation(async () => {
            const type = types.CardBookClaimCardGiftRequest;
            if (!type)
                fail('协议类型缺失: ClaimCardGiftRequest', 'TRAVEL_PROTO_MISSING');
            const payload = type.encode(type.fromObject({ message })).finish();
            const { body, meta } = await sendMsgAsync(CARD_BOOK_SERVICE, 'ClaimCardGift', Buffer.from(payload), {
                ledgerAttribution: travelLedgerAttribution('claim_card_gift', '已收取好友赠卡', '收取好友赠卡', 'CardBookService.ClaimCardGift'),
            });
            const errorCode = Number(meta?.error_code ?? 0);
            if (errorCode !== 0) {
                const detail = String(meta?.error_message || '');
                fail(detail || `收取赠卡被拒绝（code=${errorCode}）`, 'TRAVEL_REJECTED');
            }
            const replyType = types.CardBookClaimCardGiftReply;
            const reply = replyType ? replyType.decode(body || new Uint8Array()) : ({} as any);
            const rewards = (reply?.rewards || []).map(itemDto);
            const cardId = str(reply?.card?.card_id);
            return {
                ok: true,
                message,
                cardId: cardId === '0' ? '' : cardId,
                name: cardById.get(cardId)?.name || '',
                count: num(reply?.card?.count),
                rewards,
                /** rewards 里出现碎片道具 = 重复卡已被折成碎片 */
                fragments: rewards.some((item: any) => item.id === FRAGMENT_ITEM_ID),
            };
        });
    }

    /**
     * 同意好友的求卡（CardBookService.AgreeCardRequest）：把自己的重复卡送出去。
     * 请求 {message}，回包 {card, gifts_left}。
     */
    async function agreeCardRequest(messageInput: unknown) {
        const message = cardMessageId(messageInput);
        return serializeMutation(async () => {
            const type = types.CardBookAgreeCardRequestRequest;
            if (!type)
                fail('协议类型缺失: AgreeCardRequestRequest', 'TRAVEL_PROTO_MISSING');
            const payload = type.encode(type.fromObject({ message })).finish();
            const { body, meta } = await sendMsgAsync(CARD_BOOK_SERVICE, 'AgreeCardRequest', Buffer.from(payload), {
                ledgerAttribution: travelLedgerAttribution('agree_card_request', '已同意好友求卡', '同意好友求卡', 'CardBookService.AgreeCardRequest'),
            });
            const errorCode = Number(meta?.error_code ?? 0);
            if (errorCode !== 0) {
                const detail = String(meta?.error_message || '');
                fail(detail || `同意求卡被拒绝（code=${errorCode}）`, 'TRAVEL_REJECTED');
            }
            const replyType = types.CardBookAgreeCardRequestReply;
            const reply = replyType ? replyType.decode(body || new Uint8Array()) : ({} as any);
            return { ok: true, message, cardId: str(reply?.card?.card_id), giftsLeft: num(reply?.gifts_left) };
        });
    }

    /**
     * 谢绝好友的求卡（CardBookService.RejectCardRequest）：请求 {message}，回包为空。
     */
    async function declineCardRequest(messageInput: unknown) {
        const message = cardMessageId(messageInput);
        return serializeMutation(async () => {
            const type = types.CardBookRejectCardRequestRequest;
            if (!type)
                fail('协议类型缺失: RejectCardRequestRequest', 'TRAVEL_PROTO_MISSING');
            const payload = type.encode(type.fromObject({ message })).finish();
            const { body, meta } = await sendMsgAsync(CARD_BOOK_SERVICE, 'RejectCardRequest', Buffer.from(payload), {
                ledgerAttribution: travelLedgerAttribution('reject_card_request', '已谢绝好友求卡', '谢绝好友求卡', 'CardBookService.RejectCardRequest'),
            });
            const errorCode = Number(meta?.error_code ?? 0);
            if (errorCode !== 0) {
                const detail = String(meta?.error_message || '');
                fail(detail || `谢绝求卡被拒绝（code=${errorCode}）`, 'TRAVEL_REJECTED');
            }
            void body;
            return { ok: true, message };
        });
    }

    /**
     * 把新收录的明信片标为已读（CardBookService.ClearNewCards）：请求 {ids: [card_id]}。
     * 服务端回同一批 id 视为成功；回包缺失时按成功处理，界面靠刷新后的 NEW 角标确认。
     */
    async function markCardsRead(idsInput: unknown) {
        const ids = (Array.isArray(idsInput) ? idsInput : [idsInput])
            .map((value: any) => str(value))
            .filter((id: string) => id && id !== '0' && cardById.has(id));
        if (!ids.length)
            fail('没有需要标记的明信片', 'TRAVEL_INPUT_INVALID');
        return serializeMutation(async () => {
            const type = types.CardBookClearNewCardsRequest;
            if (!type)
                fail('协议类型缺失: ClearNewCardsRequest', 'TRAVEL_PROTO_MISSING');
            const payload = type.encode(type.fromObject({ card_ids: ids.map(Number) })).finish();
            const { body, meta } = await sendMsgAsync(CARD_BOOK_SERVICE, 'ClearNewCards', Buffer.from(payload), {
                ledgerAttribution: travelLedgerAttribution('mark_cards_read', '已将新明信片标为已读', '标记明信片已读', 'CardBookService.ClearNewCards'),
            });
            const errorCode = Number(meta?.error_code ?? 0);
            if (errorCode !== 0) {
                const detail = String(meta?.error_message || '');
                fail(detail || `标记已读被拒绝（code=${errorCode}）`, 'TRAVEL_REJECTED');
            }
            void body;
            return { ok: true, ids };
        });
    }

    async function claimInitialItem() {
        return serializeMutation(async () => {
            let reply: any;
            try {
                reply = await rpc('ClaimInitialItem', 'TravelClaimInitialItemReply', 'TravelClaimInitialItemReply', {}, false, false,
                    travelLedgerAttribution('claim_initial', '已领取出行初始道具', '领取出行初始道具', 'TravelService.ClaimInitialItem'));
            } catch (error: any) {
                // 1049017「初始道具已领取」是幂等的终态，不是失败：
                // 转成 alreadyClaimed 让自动化据此永久置位进程内标记，不再每轮重发这个空请求。
                const text = String(error?.message || error || '');
                if (!/1049017|初始道具已领取/.test(text)) throw error;
                return { ok: true, alreadyClaimed: true, trip: null };
            }
            return { ok: true, trip: tripDto(plainReply(reply)) };
        });
    }

    /**
     * 图鉴进度只读快照（自动化用）：复用 GetCardBook 一次请求，算出已收集种类数、
     * 服务端已领档位、以及当前达标但还没领的档位（claimable）。
     * 与 collectionDto 的 state 判定同口径，避免自动化和面板出现两套标准。
     */
    async function getBookProgress() {
        const book = await readCardBookOwned();
        const ownedCount = uniqueCardIds.filter(id => book.owned.has(id)).length;
        const claimed = [...book.claimed].sort((a: number, b: number) => a - b);
        const claimable = (catalog.collection_rewards || [])
            .map((row: any) => Number(row.target))
            .filter((target: number) => Number.isFinite(target) && target > 0 && ownedCount >= target && !book.claimed.has(target))
            .sort((a: number, b: number) => a - b);
        return { owned: ownedCount, claimed, claimable };
    }

    /**
     * 服务端下发的「已领档位」→ 门槛集合。
     *
     * 抓包 ClaimBookProgressReward 回包只有 `album{book:1, claimed:[1]}`：
     * 领掉第一档（门槛 5 种）后 claimed 是 1，所以 claimed 存的是档位序号（1 起），
     * 不是门槛。这里把序号映射回 catalog 的门槛；序号越界时才按「直接给门槛」处理。
     */
    function claimedTargets(values: any): Set<number> {
        const rewards = catalog.collection_rewards || [];
        const targets = new Set<number>();
        for (const raw of values || []) {
            const value = Number(raw);
            if (!Number.isFinite(value) || value <= 0) continue;
            const byIndex = rewards[value - 1];
            const indexed = Number(byIndex?.target);
            if (Number.isFinite(indexed) && indexed > 0) {
                targets.add(indexed);
                continue;
            }
            if (rewards.some((row: any) => Number(row.target) === value)) targets.add(value);
        }
        return targets;
    }

    /** 门槛 → 档位序号（1 起）。协议里传的是序号，不是门槛。 */
    function bookTierIndex(target: number): number {
        const rewards = catalog.collection_rewards || [];
        return rewards.findIndex((row: any) => Number(row.target) === target) + 1;
    }

    /**
     * ClaimBookProgressReward 请求体：官方客户端固定发送 `08 00 10 01`（field1=0、field2=1）。
     *
     * 2026-12-18 最新抓包（3333.har）：进度 12/40 时点第 2 档奖励，官方客户端请求体解密后
     * 仍是 `08001001`，回包 `album.claimed=[1,2]`，说明由服务端按账号进度领取下一档，
     * 客户端不传档位序号。此前按 `08 <tier> 10 01` 拼包属于字段误判，多档时不再使用。
     */
    function claimProgressPayload(): Buffer {
        return Buffer.from([0x08, 0x00, 0x10, 0x01]);
    }

    /** 「已领取」类拒绝是幂等终态，不该当成失败让自动化每轮重试。 */
    function isAlreadyClaimedRejection(error: any): boolean {
        const code = Number(error?.code);
        const text = String(error?.errorMessage || error?.message || '');
        return code === 1000032 || /已领取|已领过|already|重复/.test(text);
    }

    /**
     * 发 ClaimBookProgressReward，返回回包 body 或「已领取」终态。
     * 回包 album.claimed 是序号列表，顺手记进 claimedLocal，供 GetCardBook 不返 albums 时兜底。
     */
    async function sendClaimBookProgress(): Promise<{ body?: Buffer; alreadyClaimed: boolean }> {
        try {
            const { body, meta } = await sendMsgAsync(CARD_BOOK_SERVICE, 'ClaimBookProgressReward', claimProgressPayload(), {
                ledgerAttribution: travelLedgerAttribution(
                    'claim_book_progress',
                    '已领取明信片图鉴奖励',
                    '领取明信片图鉴奖励',
                    'CardBookService.ClaimBookProgressReward',
                ),
            });
            // 生产网络层对非零 error_code 直接抛错，测试桩按 meta 回传，两条路径统一在这里收敛
            const errorCode = Number(meta?.error_code ?? 0);
            if (errorCode !== 0) {
                const detail = String(meta?.error_message || '');
                const rejection: any = new Error(detail || `领取图鉴进度奖励被拒绝（code=${errorCode}）`);
                rejection.code = errorCode;
                rejection.errorMessage = detail;
                throw rejection;
            }
            return { body, alreadyClaimed: false };
        } catch (error: any) {
            if (isAlreadyClaimedRejection(error)) return { alreadyClaimed: true };
            throw error;
        }
    }

    /**
     * 领取四川图鉴进度奖励（CardBookService.ClaimBookProgressReward）。
     * 2026-12-18 抓包（3333.har）：官方客户端点第 2 档也固定发 `08001001`，
     * 回包 {items:[{id:1002, count:200}], album:{book:1, claimed:[1,2]}}。
     * 服务端按账号当前可领进度逐档发放奖励，claimed 是已领档位序号列表；
     * 若还有更早未领档位，重复固定请求直到目标档位出现在 claimed 中。
     */
    async function claimBookProgressReward(targetInput: unknown) {
        const target = Number(targetInput);
        const validTargets = new Set((catalog.collection_rewards || []).map((row: any) => Number(row.target)));
        if (!Number.isFinite(target) || !validTargets.has(target))
            fail('无效的图鉴进度档位', 'TRAVEL_INPUT_INVALID');
        return serializeMutation(async () => {
            const replyType = types.CardBookClaimBookProgressRewardReply;
            if (!replyType)
                fail('协议类型缺失: ClaimBookProgressReward', 'TRAVEL_PROTO_MISSING');
            const tier = bookTierIndex(target);
            if (!tier) fail('无效的图鉴进度档位', 'TRAVEL_INPUT_INVALID');
            const maxAttempts = Math.max(1, (catalog.collection_rewards || []).length);
            const claimedSet = new Set<number>();
            const items: any[] = [];
            let achieved = false;
            let alreadyClaimed = false;
            let previousKey = '';
            for (let attempt = 0; attempt < maxAttempts; attempt++) {
                const result = await sendClaimBookProgress();
                if (result.alreadyClaimed) {
                    alreadyClaimed = true;
                    claimedLocal.add(target);
                    claimedSet.add(target);
                    achieved = true;
                    break;
                }
                const reply = replyType.decode(result.body || new Uint8Array());
                const claimed = [...claimedTargets(reply?.album?.claimed)].sort((a: number, b: number) => a - b);
                for (const value of claimed) {
                    claimedSet.add(value);
                    claimedLocal.add(value);
                }
                for (const item of reply?.items || []) {
                    const id = str(item.id ?? item.item_id);
                    items.push({
                        id,
                        count: num(item.count),
                        name: String(catalog.item_names?.[id] || ''),
                    });
                }
                const key = [...claimedSet].sort((a: number, b: number) => a - b).join(',');
                if (claimed.includes(target)) {
                    achieved = true;
                    break;
                }
                // 回包没有新增已领档位时停止重试，避免对同一状态反复发请求。
                if (key === previousKey) break;
                previousKey = key;
            }
            if (!achieved)
                fail('未领取到目标图鉴进度奖励', 'TRAVEL_REJECTED');
            const claimed = [...claimedSet].sort((a: number, b: number) => a - b);
            return { ok: true, alreadyClaimed, target, tier, claimed: claimed.length ? claimed : [target], items };
        });
    }

    /**
     * 领取宠物寄回的信件奖励。
     *
     * 2026-12-11「信.har」：请求 `08 01` = {letter_state:1}（bodyLen 2），
     * 回包 `0a05 08 ed 07 10 14` = repeated Item：[{id:1005, count:20}]（20 金豆豆）。
     * 请求里的 1 与 TravelLetter.letter_id(5) 无关，按「领取待领信件」的标记位发。
     */
    async function claimTravelLetter() {
        return serializeMutation(async () => {
            const reply = await rpc('ClaimLetter', 'TravelClaimLetterRequest', 'TravelClaimLetterReply', { letter_state: 1 }, false, false,
                travelLedgerAttribution('claim_letter', '已领取宠物来信奖励', '领取宠物来信奖励', 'TravelService.ClaimLetter'));
            const rewards = (reply?.rewards || []).map((item: any) => ({
                id: str(item.id),
                count: num(item.count),
            }));
            return { ok: true, rewards };
        });
    }

    /**
     * 领取游历结算（截图的「游历结算 → 领取」，也就是游历日记那一次旅行的奖励）。
     *
     * 2026-12-11 15:21 抓包实测：TravelService.ClaimSettle 请求 0 字节，
     * 回包 798B = {1: TravelData}，与 GetTravelInfo 同构；领取后 status 1→0、
     * basic 由 {1:1} 变 {1:2, 2:59}（结算给探险经验）、休息中的狗状态归 0。
     * 只在结算待领时调用，避免对空闲账号发无效写请求。
     *
     * 服务端返回 1049013「没有可领取的结算」时不算失败：这份结算单已经领过，
     * 记下标识并返回 alreadyClaimed，让页面与自动化刷新状态后继续出发，
     * 否则每 10 分钟会重复领一次并永久卡在「先结算再出发」。
     */
    async function claimTravelSettle() {
        return serializeMutation(async () => {
            const result = await claimSettleOnce();
            // 对外沿用旧语义：1049013（没有可领）也算 ok，只是标记 alreadyClaimed，
            // 让自动化不再每轮重复领；是否真的解锁了行囊看 claimed。
            return result.claimed
                ? { ok: true, trip: result.trip }
                : { ok: true, alreadyClaimed: true, trip: result.trip };
        });
    }

    /**
     * 领取一次游历结算（**不串行**）。
     *
     * 单独拆出来是给 placeItem 用的：placeItem 已经在自己那一格 mutation 临界区里，
     * 若改调 claimTravelSettle() 会再进一次 serializeMutation，两次请求互相排队即死锁。
     *
     * claimed=true 表示服务端真的受理了（回包 status 归 0）；
     * claimed=false 表示回 1049013「没有可领取的结算」——行囊依旧锁着，重发出发也没意义。
     */
    async function claimSettleOnce(): Promise<{ claimed: boolean, trip: any }> {
        let reply: any;
        try {
            reply = await rpc('ClaimSettle', 'TravelClaimSettleRequest', 'TravelClaimSettleReply', {}, false, false,
                travelLedgerAttribution('claim_settle', '已领取游历结算奖励', '领取游历结算奖励', 'TravelService.ClaimSettle'));
        } catch (error: any) {
            const text = String(error?.message || error || '');
            if (!/1049013|没有可领取的结算/.test(text)) throw error;
            let data: any = null;
            try { data = plainReply(await readInfo()); }
            catch { /* 读状态失败也不影响后续按 status / 缓存判定 */ }
            if (data) markSettleClaimed(data);
            return { claimed: false, trip: data ? tripDto(data) : null };
        }
        const data = plainReply(reply);
        markSettleClaimed(data);
        return { claimed: true, trip: tripDto(data) };
    }

    /**
     * 行囊食物购买（TravelService.BuyGoods）。
     *
     * 2026-12-11「购买行囊食物2.har」：请求解密后 `08 b1 ea 01 10 01`
     * = {goods_id: 30001, num: 1}；goods_id 取 Goods.id，与 TravelFoodEntry.entry_id 一致；
     * 单次上限来自 Goods.one_buy_count。
     *
     * 2026-12-24 实网抓包（core/tests/fixtures/travel-buygoods-reply.json）：回包是 `{1: TravelData}`
     * 全量旅行状态（remaining/foods/basic/trip/…），与 GetTravelInfo、PlaceItem 同构，
     * **不是** shoppb.BuyGoodsReply。12-13 捕获的 `420a` 两字节残帧按 shoppb 解才会越界，
     * 12-24 的 978B 回包按 shoppb 解在行程字段上报 invalid wire type —— 都是本地 schema 用错。
     * 回包里没有单独的「本次获得 / 消耗」清单：这两项由已受理的请求 + 配置表给出，
     * 最新行囊库存直接取回包 remaining（inventory）。
     * 仍然以网关错误码为准：error_code=0 就是已落账，回包解不开只少一份库存快照，不当购买失败。
     */
    async function buyTravelFood(goodsIdInput: unknown, countInput: unknown) {
        const goodsId = str(goodsIdInput);
        const food = (catalog.foods || []).find((row: any) => str(row.shop?.goods_id) === goodsId);
        if (!food)
            fail('商品不存在或已下架', 'TRAVEL_INPUT_INVALID');
        const maxCount = Number(food.shop?.one_buy_count) || 99;
        const count = Math.floor(num(countInput));
        if (!Number.isFinite(count) || count < 1 || count > maxCount)
            fail(`购买数量需在 1 ~ ${maxCount} 之间`, 'TRAVEL_INPUT_INVALID');
        return serializeMutation(async () => {
            const currency = String(food.shop?.currency || '');
            const unitPrice = Math.max(0, num(food.shop?.price));
            const attribution = travelLedgerAttribution(
                'buy_food',
                `已购买「${food.name || food.food_id}」×${count}（${currency} ${unitPrice * count}）`,
                `购买「${food.name || food.food_id}」`,
                'TravelService.BuyGoods',
                food.food_id,
            );
            const reply = await rpc('BuyGoods', 'BuyGoodsRequest', 'TravelBuyGoodsReply', {
                goods_id: Number(goodsId),
                num: count,
            }, true, false, attribution);
            const decodeFailed = reply?.__decodeFailed === true;
            const data: any = decodeFailed ? null : plainReply(reply);
            // 残帧 `420a` 经宽松解析得到的是空对象（没有解出任何 TravelData 字段），不能当作已同步。
            const synced = !!data && Object.keys(data).length > 0;
            const itemCount = Math.max(1, Number(food.shop?.item_count) || 1);
            const currencyId = String(food.shop?.currency_id || '');
            return {
                ok: true,
                goodsId,
                count,
                decodeFailed,
                synced,
                // 服务端已受理：获得 = 份数 × 每份数量，消耗 = 份数 × 单价；与购买前库存无关。
                gained: synced ? [itemDto({ id: food.food_id, count: itemCount * count })] : [],
                cost: synced && currencyId ? [itemDto({ id: currencyId, count: unitPrice * count })] : [],
                /** 回包 remaining 的最新行囊库存，供核对到账；残帧 / 解不开时为空数组。 */
                inventory: synced && Array.isArray(data.remaining) ? data.remaining.map((item: any) => itemDto(item)) : [],
            };
        });
    }

    /**
     * 游历地图（TravelService.GetMap）。
     *
     * 2026-12-11 claim-settle-dump 实测：回包 22B =
     *   {1: [{1: 4010101, 2: 1796972728, 3: 1, 4: 1, 5: bytes(3)}]}
     * → city(field 1)、首次到访时刻(field 2)、到访次数(field 3)、field 5 是 packed 卡牌 id。
     * 以前协议把回包声明成空消息、这里直接返回 cities: []，地图只能靠日记里的城市名点亮，
     * 日记又只读第一页 —— 去过的老城市会一直显示成没去过。现在以服务端地图为准。
     */
    async function getTravelMap() {
        try {
            const reply = await rpc('GetMap', 'TravelGetMapRequest', 'TravelGetMapReply');
            const rows = Array.isArray(reply?.cities) ? reply.cities : [];
            return {
                ok: true,
                cities: rows.map((row: any) => ({
                    id: str(row.city_id),
                    arriveAt: num(row.arrive_at),
                    visits: num(row.visits),
                    cards: unpackVarints(row.cards).map((id: number) => String(id)),
                })),
            };
        } catch (error: any) {
            logWarn('活动', `游历地图读取失败：${error?.message || error}`, {
                module: 'activity', event: '宠物旅行地图', result: 'failed',
            });
            return { ok: false, cities: [] as any[] };
        }
    }

    async function getTravelDiaries() {
        return readDiaries();
    }

    /** 活动列表里递归找川蜀纪行的节点（活动组下一层才是主活动）。 */
    function findEntry(activities: any[], activityId: string): any {
        const queue = [...(activities || [])];
        while (queue.length) {
            const entry = queue.shift();
            if (!entry) continue;
            if (str(entry.activity?.activity_id) === activityId) return entry;
            queue.push(...(entry.children || []));
        }
        return null;
    }

    async function readActivityEntry() {
        const request = types.ActivityListRequest.encode(types.ActivityListRequest.fromObject({ game_scene_id: 1 })).finish();
        const { body, meta } = await sendMsgAsync('gamepb.activitypb.ActivityService', 'List', Buffer.from(request));
        const errorCode = Number(meta?.error_code ?? 0);
        if (errorCode !== 0) fail(`活动列表读取失败（code=${errorCode}）`, 'TRAVEL_REJECTED');
        const reply = types.ActivityListReply.decode(body);
        const entry = findEntry(reply.activities || [], ACTIVITY_ID);
        if (!entry) fail('服务端未返回川蜀纪行活动');
        return entry;
    }

    /** 战令：40 档「免费 / 进阶」奖励，state 1=未达成 2=可领 3=已领。 */
    async function getTravelPass() {
        const entry = await readActivityEntry();
        const fund = entry?.growth_fund || {};
        const tiers = (fund.tiers || []).map((tier: any) => {
            const conditions = (tier.conditions || []).map((condition: any) => ({
                type: String(condition.type || ''),
                current: num(condition.current_value) || 0,
                target: num(condition.target_value) || 0,
                reached: !!condition.reached,
            }));
            return {
                id: num(tier.tier_id) || 0,
                state: num(tier.state) || 0,
                rewards: (tier.reward || []).map(itemDto),
                conditions,
            };
        });
        const progress = tiers
            .flatMap((tier: any) => tier.conditions)
            .reduce((best: number, condition: any) => Math.max(best, condition.current), 0);
        return {
            activityId: ACTIVITY_ID,
            title: String(entry?.activity?.name || '川蜀纪行'),
            endTime: Number(str(entry?.activity?.end_time) || ACTIVITY_END),
            unlocked: !!fund.unlocked,
            costs: (fund.unlock_cost || []).map(itemDto),
            progress,
            tiers,
            claimable: tiers.filter((tier: any) => tier.state === 2).map((tier: any) => tier.id),
        };
    }

    /** 领取成长基金档位（operate_type 76，实测一次领掉所有可领档）。 */
    async function claimTravelPass() {
        return serializeMutation(async () => {
            const request = types.TravelGrowthFundOperateRequest.encode(types.TravelGrowthFundOperateRequest.fromObject({
                activity_id: ACTIVITY_ID,
                operate_type: 76,
            })).finish();
            const { body, meta } = await sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', Buffer.from(request), {
                ledgerAttribution: travelLedgerAttribution(
                    'claim_pass',
                    '已领取川蜀纪行战令奖励',
                    '领取川蜀纪行战令奖励',
                    'ActivityService.Operate',
                ),
            });
            const errorCode = Number(meta?.error_code ?? 0);
            if (errorCode !== 0) {
                const detail = String(meta?.error_message || '');
                fail(`领取被拒绝（code=${errorCode}${detail ? ` ${detail}` : ''}）`, 'TRAVEL_REJECTED');
            }
            const reply = types.ActivityOperateReply.decode(body);
            const data = reply.data || {};
            return {
                claimed: (data.growth_fund?.tiers || [])
                    .filter((tier: any) => num(tier.state) === 3)
                    .map((tier: any) => num(tier.tier_id)),
                rewards: (reply.rewards || []).map(itemDto),
            };
        });
    }

    // 对外签名统一成 (accountId, input)：accountId 由路由层带进来，连接上下文
    // 已经在 sendMsgAsync 内部持有，这里只做参数摆位。
    return {
        getTravelActivity: () => buildTravelActivity('all'),
        getTravelTrip: () => buildTravelActivity('trip'),
        getTravelMemory: () => buildTravelActivity('memory'),
        /** 邀请后只刷邀请列表：避免全量面板的 6 个并发请求把网关打限流 */
        getTravelInvites: () => readInvites(),
        placeTravelItem: (_accountId: any, input: any) => placeItem(input),
        sendTravelInvite: (_accountId: any, uid: any) => sendInvite(uid),
        claimTravelInitialItem: () => claimInitialItem(),
        claimTravelLetter: (_accountId: any) => claimTravelLetter(),
        /** 领取游历结算 / 游历日记奖励（TravelService.ClaimSettle，空请求） */
        claimTravelSettle: (_accountId: any) => claimTravelSettle(),
        /** 购买行囊食物（TravelService.BuyGoods，请求 {goods_id, num}） */
        buyTravelFood: (_accountId: any, goodsId: unknown, count: unknown) => buyTravelFood(goodsId, count),
        /** 用卡牌碎片解锁明信片（CardBookService.UnlockCardByFragment） */
        unlockTravelCard: (_accountId: any, cardId: unknown) => unlockCardByFragment(cardId),
        /** 好友持有该明信片的数量（索要面板用） */
        getTravelCardHolders: (cardId: unknown) => readFriendCardCounts(cardId),
        /** 明信片收件箱（赠卡 / 求卡），只读 */
        getTravelCardInbox: () => readCardInbox(),
        /** 赠送明信片给好友（CardBookService.GiftCard） */
        giftTravelCard: (_accountId: any, uid: unknown, cardId: unknown) => sendCardOrder('GiftCard', uid, cardId),
        /** 向好友索要明信片（CardBookService.RequestCard） */
        requestTravelCard: (_accountId: any, uid: unknown, cardId: unknown) => sendCardOrder('RequestCard', uid, cardId),
        /** 收取好友赠来的明信片（CardBookService.ClaimCardGift），重复卡会折成碎片 */
        claimTravelCardGift: (_accountId: any, message: unknown) => claimCardGift(message),
        /** 同意好友的求卡并赠送（CardBookService.AgreeCardRequest） */
        agreeTravelCardRequest: (_accountId: any, message: unknown) => agreeCardRequest(message),
        /** 谢绝好友的求卡（CardBookService.RejectCardRequest） */
        declineTravelCardRequest: (_accountId: any, message: unknown) => declineCardRequest(message),
        /** 新收录明信片标为已读（CardBookService.ClearNewCards） */
        markTravelCardsRead: (_accountId: any, ids: unknown) => markCardsRead(ids),
        /** 图鉴进度只读快照（自动化用）：已收集种类 / 已领档位 / 可领档位 */
        getBookProgress: () => getBookProgress(),
        /** 领取四川图鉴进度奖励（CardBookService.ClaimBookProgressReward） */
        claimBookProgressReward: (_accountId: any, target: unknown) => claimBookProgressReward(target),
        withdrawTravelDog: (_accountId: any) => withdrawGuardDog(),
        deployTravelDog: (_accountId: any, dogId: unknown) => deployGuardDog(dogId),
        getTravelMap: () => getTravelMap(),
        getTravelDiaries: () => getTravelDiaries(),
        getTravelPass: () => getTravelPass(),
        claimTravelPass: (_accountId: any) => claimTravelPass(),
    };
}

module.exports = {
    createTravelService,
    ACTIVITY_ID,
    ACTIVITY_GROUP_ID,
    TRAVEL_FEATURE_NOT_OPEN_CODE,
    TRAVEL_FEATURE_LOCKED_ERROR_CODE,
    isTravelFeatureNotOpenError,
};
