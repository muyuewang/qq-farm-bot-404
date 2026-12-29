import config from '../activity-data/solar-calendar.json';
export {};

const { sendMsgAsync } = require('../utils/network');
const { types } = require('../utils/proto');
const { toNum } = require('../utils/utils');
const { buildLedgerAttribution } = require('../utils/ledger-attribution');
const { getItemById, getItemImageById } = require('../config/gameConfig');
const SERVICE = 'gamepb.solartermspb.SolarTermsV2Service';
let tail: Promise<any> = Promise.resolve();

function rewards(values: any[] = []) {
    return values.map(item => ({ id: toNum(item.id), count: toNum(item.count), name: getItemById(toNum(item.id))?.name || `物品${item.id}`, image: getItemImageById(toNum(item.id)) }));
}
async function rpc(method: string, input: any = {}, attribution?: any) {
    const body = types[`${method  }Request`].encode(types[`${method  }Request`].fromObject(input)).finish();
    const reply = await sendMsgAsync(SERVICE, method, body, attribution ? { ledgerAttribution: attribution } : undefined);
    return types[`${method  }Reply`].decode(reply.body);
}
function eventDto(value: any, now: number) {
    const id = toNum(value.id);
    const entry = config.events.find((v: any) => v.id === id);
    const startTime = toNum(value.open_start_time);
    const endTime = toNum(value.open_end_time);
    const open = toNum(value.window_status) === 2 && now >= startTime && now <= endTime;
    const options = entry?.answer ? entry.answer.split(';') : [];
    const answerIndex = entry?.answer_index;
    let rules: string[] = [];
    try { rules = JSON.parse(entry?.help || '{}').tips?.txt?.map((text: string) => text.replace(/<br\s*(?:\/\s*)?>/gi, '\n').replace(/<[^>]+>/g, '')) || []; } catch { /* Missing official text stays empty. */ }
    return {
        id, name: entry?.name || `节令 ${id}`, description: entry?.description || '', startTime, endTime, status: toNum(value.window_status),
        directClaimed: !!value.direct_claimed, quizClaimed: !!value.quiz_claimed, quizWrongToday: !!value.quiz_wrong_today,
        wrongOptions: (value.wrong_options || []).map(toNum),
        question: entry?.question || '', options, errorTips: entry?.error_tips || '', rules,
        answerIndex: entry?.question && typeof answerIndex === 'number' && Number.isInteger(answerIndex) && answerIndex >= 0 && answerIndex < options.length ? answerIndex : null,
        rewards: rewards(value.rewards), questionRewards: rewards(value.question_rewards),
        canClaim: open && !value.direct_claimed,
        canAnswer: open && !!entry?.question && !value.quiz_claimed && !value.quiz_wrong_today,
    };
}
async function getSolarCalendar() {
    const reply = await rpc('GetSolarTermsV2');
    if (!Object.hasOwn(reply, 'server_time')) throw new Error('节令日历回包不完整');
    const serverTime = toNum(reply.server_time);
    return {
        serverTime, defaultEventId: toNum(reply.default_event_id), events: (reply.events || []).map((v: any) => eventDto(v, serverTime)),
        seasons: (reply.seasons || []).map((v: any) => {
            const entry = config.seasons.find((c: any) => c.id === toNum(v.id));
            return { id: toNum(v.id), name: entry?.name || '', year: entry?.year || '', description: entry?.description || '',
                eventIds: (v.event_ids || []).map(toNum), litCount: toNum(v.lit_count), totalCount: toNum(v.total_count),
                claimed: !!v.reward_claimed, canClaim: !!v.reward_claimable && !v.reward_claimed && !!v.rewards?.length, rewards: rewards(v.rewards) };
        }),
    };
}
async function perform(action: string, input: any) {
    if (!['claim', 'answer', 'season'].includes(action)) throw new Error('未知的节令操作');
    const id = Number(input.id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('节令编号无效');
    const state = await getSolarCalendar();
    let method: string;
    const params: any = { id };
    let eventName = '';
    if (action === 'season') {
        if (!state.seasons.find((v: any) => v.id === id)?.canClaim) throw new Error('当前季度奖励不可领取');
        method = 'ClaimSolarSeason';
        eventName = state.seasons.find((v: any) => v.id === id)?.name || `第${id}季`;
    } else {
        const event = state.events.find((v: any) => v.id === id);
        if (!event || (action === 'claim' ? !event.canClaim : !event.canAnswer)) throw new Error('节令尚未开放、已结束或今日操作已完成');
        eventName = event?.name || `节令 ${id}`;
        if (action === 'answer') {
            const index = input.optionIndex;
            if (!Number.isInteger(index) || index < 0 || index >= event.options.length || event.wrongOptions.includes(index)) throw new Error('请选择有效答案');
            if (input.expectedQuestion !== event.question) throw new Error('题目已变化，请刷新后重新选择');
            params.option_index = index;
        }
        method = action === 'claim' ? 'ClaimSolarTermsV2' : 'AnswerSolarTerms';
    }
    // 显式归因：答题/领奖/季度奖励都可能发金币、点券、钻石等；带具体动作与名称，不再落「未登记的请求」。
    const actionKey = action === 'answer' ? 'answer' : action === 'claim' ? 'claim_event' : 'claim_season';
    const actionLabel = action === 'answer' ? `完成「${eventName}」节气答题` : action === 'claim' ? `领取「${eventName}」节气奖励` : `领取「${eventName}」季度奖励`;
    const summaryAction = action === 'answer' ? '节气答题' : action === 'claim' ? '领取节气奖励' : `领取季度奖励「${eventName}」`;
    const attribution = buildLedgerAttribution({
        domain: 'solar_terms',
        defaultSource: '节气',
        action: actionKey,
        goodsId: id,
        detail: actionLabel,
        summaryAction,
        method,
        // 答题/领奖/季度奖励都只可能是领到奖励（入账）；若实际没有四币变动，方向过滤自然不会选中它
        direction: 'in',
    });
    const reply = await rpc(method, params, attribution);
    const updated = action === 'season' ? reply.updated_season : reply.updated_event;
    if (!updated || toNum(updated.id) !== id) throw new Error('操作回包不完整，请刷新确认结果，勿重复提交');
    const result = { rewards: rewards(reply.rewards), correct: action === 'answer' ? !!reply.correct : undefined };
    try { return { ...result, calendar: await getSolarCalendar() }; }
    catch { return { ...result, calendar: null, refreshRequired: true }; }
}
function operateSolarCalendar(action: string, input: any = {}) {
    const operation = tail.then(() => perform(action, input));
    tail = operation.catch(() => {});
    return operation;
}
module.exports = { getSolarCalendar, operateSolarCalendar };
