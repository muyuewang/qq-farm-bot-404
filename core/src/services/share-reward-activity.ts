import instances from '../activity-data/share-reward-instances.json';

export {};

const { sendMsgAsync } = require('../utils/network');
const { types } = require('../utils/proto');
const { getServerTimeSec, toNum } = require('../utils/utils');
const { getItemById, getItemImageById } = require('../config/gameConfig');
const { buildLedgerAttribution } = require('../utils/ledger-attribution');

// Operation numbers belong to the client protocol, not to an activity instance.
// Verified against the 1.18.3.29_20261223 official encoder.
const OPERATIONS = {
    share: { cmd: 70, field: 'share_reward_share' },
    milestones: { cmd: 71, field: 'share_reward_claim_milestones' },
    logs: { cmd: 72, field: 'share_reward_get_logs' },
    resolve: { cmd: 73, field: 'share_reward_resolve' },
    daily: { cmd: 74, field: 'share_reward_claim_daily' },
} as const;

const RESOLVE_MESSAGES: Record<number, string> = {
    0: '领取结果未知，请稍后查看领取日志',
    1: '礼包已领取过（普通）',
    2: '领取成功',
    3: '礼包已被领完',
    4: '今日领取次数已达上限',
    5: '领取处理中，请稍后查看',
};

function resolveMessage(code: number): string {
    return RESOLVE_MESSAGES[code] || RESOLVE_MESSAGES[0];
}

function toBase64Url(buffer: any): string {
    return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function shareCodeFromArk(ark: any): string {
    if (!ark) return '';
    try {
        return toBase64Url(types.ShareRewardArk.encode(ark).finish());
    } catch {
        return '';
    }
}

function shareCodeFromToken(activityId: string, arkToken: string): string {
    if (!arkToken) return '';
    try {
        return toBase64Url(types.ShareRewardArkClickParam.encode({ activity_id: activityId, ark_token: arkToken }).finish());
    } catch {
        return '';
    }
}

function safeDecode(type: any, bytes: any): any {
    try {
        return type.decode(bytes);
    } catch {
        return null;
    }
}

function tokenFromClickParam(activityId: string, param: any): string {
    const token = typeof param?.ark_token === 'string' ? param.ark_token.trim() : '';
    if (!token) return '';
    if (param?.activity_id && String(param.activity_id) !== String(activityId)) {
        fail('SHARE_CODE_ACTIVITY_MISMATCH', '这个分享码不属于本次雪乡围炉活动');
    }
    return token;
}

function extractArkToken(activityId: string, input: any): string {
    const raw = String(input?.code ?? input?.shareCode ?? input?.arkToken ?? '').trim();
    if (!raw) fail('INVALID_SHARE_CODE', '请输入好友分享码');

    // 兼容带 ark_biz_param 参数的分享链接。
    const fromLink = raw.match(/[?&]ark_biz_param=([^&\s]+)/);
    if (fromLink) {
        try {
            const paramBytes = Buffer.from(decodeURIComponent(fromLink[1]).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
            const param = safeDecode(types.ShareRewardArkClickParam, paramBytes);
            const token = tokenFromClickParam(activityId, param);
            if (token) return token;
        } catch {}
    }

    const compact = raw.replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) {
        fail('INVALID_SHARE_CODE', '分享码格式不正确，请完整复制好友的分享码');
    }
    let bytes: Buffer | null = null;
    try {
        bytes = Buffer.from(compact.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    } catch {}
    if (bytes && bytes.length > 2) {
        const ark = safeDecode(types.ShareRewardArk, bytes);
        if (ark) {
            const bizParam = ark.ark_biz_param;
            if (bizParam && bizParam.length > 0) {
                const param = safeDecode(types.ShareRewardArkClickParam, bizParam) || safeDecode(types.ShareRewardArkClickParam, Buffer.from(bizParam));
                const token = tokenFromClickParam(activityId, param);
                if (token) return token;
            }
            // 兼容直接粘贴 ShareRewardArkClickParam 的 base64url 编码。
            if (String(ark.host_gid) === String(activityId) && typeof ark.share_key === 'string' && ark.share_key) {
                return ark.share_key;
            }
            if (ark.host_gid && ark.share_key && !bizParam?.length) {
                fail('SHARE_CODE_INCOMPLETE', '分享码缺少好友礼包信息，请让好友重新生成分享码');
            }
        }
    }
    // 兼容直接粘贴 ark_token；其余格式视为无效。
    if (compact.length >= 8 && compact.length <= 1024) return compact;
    fail('INVALID_SHARE_CODE', '分享码无效，请检查后重试');
}

// Module state is scoped to one account worker. Reads before writes are serialized.
let mutationTail: Promise<any> = Promise.resolve();

function fail(code: string, message: string): never {
    throw Object.assign(new Error(message), { code });
}

// 1.18.3.29_20261223：有福同享按礼包分享，需携带礼包 item_uid/item_id。
const WINTER_WISH_SHARE_ACTIVITY_ID = '2026122204';

function shareLinkAvailable(row: any): boolean {
    const limit = toNum(row?.claimLimit);
    return limit <= 0 || toNum(row?.claimedCount) < limit;
}

function selectShareLink(instance: any, state: any, input: any) {
    const links = Array.isArray(state.itemLinks) ? state.itemLinks : [];
    const inputUid = input?.itemUid ?? input?.item_uid;
    const inputId = input?.itemId ?? input?.item_id;
    if (inputUid !== undefined && inputUid !== null && String(inputUid).trim() !== '') {
        const uid = String(inputUid).trim();
        const id = inputId !== undefined && inputId !== null ? String(inputId).trim() : '';
        const found = links.find((row: any) => row.itemUid === uid && (!id || row.itemId === id));
        if (!found) fail('SHARE_REWARD_ITEM_NOT_FOUND', '未找到该有福同享礼包，请刷新后重试');
        if (!shareLinkAvailable(found)) fail('SHARE_REWARD_ITEM_FULL', '该有福同享礼包已被领完');
        return found;
    }
    if (instance.activityId === WINTER_WISH_SHARE_ACTIVITY_ID) {
        const available = links.find((row: any) => shareLinkAvailable(row) && row.itemUid && row.itemUid !== '0');
        if (!available) fail('SHARE_REWARD_NO_GIFT', '暂无可分享的有福同享礼包，每购买 50 张祈愿券可获得 1 个');
        return available;
    }
    return null;
}

function instanceFor(activityId: unknown) {
    const instance = instances.find(entry => entry.activityId === String(activityId));
    return instance || fail('INVALID_SHARE_REWARD_ACTIVITY', '未知的快乐不独享活动');
}

function reward(item: any) {
    const id = toNum(item.id);
    const info = getItemById(id);
    return { id, count: toNum(item.count), name: info?.name || `物品 #${id}`, image: getItemImageById(id), description: info?.desc || '' };
}

function findEntry(entry: any, id: string): any {
    if (String(entry?.activity?.activity_id) === id) return entry;
    for (const child of entry?.children || []) {
        const found = findEntry(child, id);
        if (found) return found;
    }
    return null;
}

async function getShareRewardActivity(activityId: unknown) {
    const instance = instanceFor(activityId);
    const body = types.GetGroupRequest.encode({ group_id: instance.groupId }).finish();
    const response = await sendMsgAsync('gamepb.activitypb.ActivityService', 'GetGroup', body);
    const entry = findEntry(types.GetGroupReply.decode(response.body).group, instance.activityId);
    const summary = entry?.share_reward?.summary;
    if (!summary?.daily) fail('SHARE_REWARD_STATE_UNAVAILABLE', '活动进度未返回，请稍后刷新');
    const head = entry.activity;
    const now = getServerTimeSec();
    const startTime = toNum(head.begin_time);
    const endTime = toNum(head.end_time);
    const active = startTime <= now && endTime > now;
    let rules: string[] = [];
    try { rules = JSON.parse(Buffer.from(head.extra || []).toString('utf8')).tips.txt.filter((v: any) => typeof v === 'string').map((v: string) => v.replace(/<[^>]+>/g, '')); } catch {}
    const itemLinks = (entry?.share_reward?.item_links || []).map((row: any) => ({
        itemId: String(row.item_id ?? '0'),
        itemUid: String(row.item_uid ?? '0'),
        claimedCount: toNum(row.claimed_count),
        claimLimit: toNum(row.claim_limit),
    }));
    const availableLinkCount = itemLinks.filter(shareLinkAvailable).length;
    const isWinterWishShare = instance.activityId === WINTER_WISH_SHARE_ACTIVITY_ID;
    const canShare = active && (isWinterWishShare
        ? itemLinks.some((row: any) => shareLinkAvailable(row) && row.itemUid && row.itemUid !== '0')
        : !summary.daily.first_share_awarded);
    return {
        id: instance.activityId, title: instance.title, icon: instance.icon,
        serverTime: now * 1000, startTime: startTime * 1000, endTime: endTime * 1000, active, rules,
        score: toNum(summary.current_score), scoreItemId: toNum(summary.score_item_id),
        dailyReward: toNum(summary.daily_reward), firstShareReward: toNum(summary.first_share_reward),
        claimedCount: toNum(summary.daily.claimed_count), claimLimit: toNum(summary.daily.claim_limit),
        poolClaimedCount: toNum(summary.my_pool?.claimed_count), poolClaimLimit: toNum(summary.my_pool?.claim_limit),
        canClaimDaily: active && !summary.daily.daily_reward_claimed,
        canShare, firstShareAwarded: !!summary.daily.first_share_awarded,
        canResolve: active && toNum(summary.daily.claimed_count) < toNum(summary.daily.claim_limit),
        itemLinks, availableLinkCount,
        canClaimMilestones: active && (summary.milestones || []).some((v: any) => toNum(v.state) === 2),
        milestones: (summary.milestones || []).map((v: any) => ({ id: String(v.tier_id), threshold: toNum(v.threshold), state: toNum(v.state), rewards: (v.rewards || []).map(reward) })),
    };
}

async function performOperation(activityId: unknown, action: string, input: any) {
    const instance = instanceFor(activityId);
    const operation = Object.hasOwn(OPERATIONS, action) ? OPERATIONS[action as keyof typeof OPERATIONS] : null;
    if (!operation) fail('INVALID_SHARE_REWARD_OPERATION', '未知活动操作');
    const state = await getShareRewardActivity(instance.activityId);
    if (!state.active) fail('SHARE_REWARD_ENDED', '活动尚未开放或已经结束');
    if (action === 'daily' && !state.canClaimDaily) fail('HAPPY_DAILY_CLAIMED', '今日快乐值已领取');
    if (action === 'milestones' && !state.canClaimMilestones) fail('HAPPY_MILESTONE_UNAVAILABLE', '当前没有可领取的档位奖励');
    if (action === 'share' && instance.activityId !== WINTER_WISH_SHARE_ACTIVITY_ID && !state.canShare) {
        fail('HAPPY_SHARE_CLAIMED', '今日分享奖励已领取');
    }
    const arkToken = action === 'resolve' ? extractArkToken(instance.activityId, input) : '';
    const shareLink = action === 'share' ? selectShareLink(instance, state, input) : null;
    const params = action === 'logs'
        ? { page: -1, page_size: 100, tab: input?.tab === 0 ? 0 : 1 }
        : (action === 'resolve' ? { ark_token: arkToken } : (shareLink ? { item_uid: shareLink.itemUid, item_id: shareLink.itemId } : {}));
    const body = types.AutumnOperateRequest.encode({ activity_id: instance.activityId, operate_type: operation.cmd, [operation.field]: params }).finish();
    // logs 是 Operate 里的只读查询，不挂归因；分享/领奖等写操作保留货币流水归因。
    const actionMeta: Record<string, { action: string; detail: string; summaryAction: string }> = {
        share: { action: 'share', detail: `已分享活动（快乐值 +${state.firstShareReward}）`, summaryAction: '分享活动' },
        milestones: { action: 'claim_milestones', detail: '已领取快乐值档位奖励', summaryAction: '领取档位奖励' },
        daily: { action: 'claim_daily', detail: `已领取今日快乐值（+${state.dailyReward}）`, summaryAction: '领取今日快乐值' },
    };
    const ledgerAttribution = actionMeta[action]
        ? buildLedgerAttribution({
            domain: 'share_reward',
            defaultSource: instance.title || '快乐不独享',
            goodsId: instance.activityId,
            ...actionMeta[action],
        })
        : undefined;
    const response = await sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', body,
        ledgerAttribution ? { ledgerAttribution } : undefined);
    const reply = types.ActivityOperateReply.decode(response.body);
    if (String(reply.activity_id) !== instance.activityId || toNum(reply.operate_type) !== operation.cmd || !reply[operation.field]) {
        fail('SHARE_REWARD_RESPONSE_INVALID', '操作回包不完整，请刷新确认结果，勿重复提交');
    }
    const rawResult = reply[operation.field];
    let result = types.ActivityOperateReply.toObject(reply, { longs: String, bytes: String })[operation.field];
    let resolveResult: any = null;
    if (action === 'share') {
        // 分享码沿用客户端 ARK 数据结构，由好友面板解析出 ark_token 后领取。
        const shareCode = shareCodeFromArk(rawResult.ark);
        result = { granted_score: result.granted_score || '0' };
        if (shareLink) {
            result.itemUid = shareLink.itemUid;
            result.itemId = shareLink.itemId;
        }
        if (shareCode) result.shareCode = shareCode;
    }
    if (action === 'resolve') {
        const code = toNum(rawResult.result);
        resolveResult = {
            ...result,
            result: code,
            message: resolveMessage(code),
        };
        result = {
            result: code,
            message: resolveResult.message,
            status: ['未知', '已领取过', '领取成功', '礼包已被领完', '今日领取次数已达上限', '处理中'][code] || '未知',
            showPopup: Boolean(rawResult.show_popup),
            grantedScore: toNum(rawResult.granted_score),
            host: rawResult.host ? { name: rawResult.host.name || '', gid: String(rawResult.host.gid ?? '') } : null,
            pool: rawResult.pool ? { claimedCount: toNum(rawResult.pool.claimed_count), claimLimit: toNum(rawResult.pool.claim_limit) } : null,
            daily: rawResult.daily ? { claimedCount: toNum(rawResult.daily.claimed_count), claimLimit: toNum(rawResult.daily.claim_limit) } : null,
        };
    }
    if (action === 'logs') {
        const hostLogs = input?.tab === 1;
        result = {
            total: result.total || 0,
            logs: (result.logs || []).map((entry: any) => ({
                seq: entry.seq, kind: entry.kind, score: entry.score, created_at: entry.created_at,
                actor: entry.actor ? { name: entry.actor.name } : undefined,
                rewards: (entry.rewards || []).map(reward),
                shareCode: hostLogs && entry.ark_token ? shareCodeFromToken(instance.activityId, entry.ark_token) : undefined,
            })),
        };
    }
    const rewards = (rawResult.awards || rawResult.rewards || []).map(reward);
    let message = '';
    if (action === 'resolve') message = resolveResult?.message || '';
    try { return { activity: await getShareRewardActivity(instance.activityId), result, rewards, ...(message ? { message } : {}) }; }
    catch { return { activity: null, result, rewards, ...(message ? { message } : {}), refreshRequired: true }; }
}

function operateShareRewardActivity(activityId: unknown, action: string, input: any = {}) {
    const result = mutationTail.then(() => performOperation(activityId, action, input));
    mutationTail = result.catch(() => {});
    return result;
}

module.exports = { getShareRewardActivity, operateShareRewardActivity };
