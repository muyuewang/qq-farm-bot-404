import ranchLimits from '../../gameConfig/ranch/MCRanchFacilityConfig.json';
export {};

const { rpc, inScene } = require('./transport');
const network = require('../../utils/network');
const { error, positiveId, positiveCount, quantity, itemDto, sumItems } = require('./model');
const { animalDto, ranchCareer } = require('./state');
const reservations = require('./operation-state');
const { recordOperation } = require('../stats');
const { getAmbientSendContext, runWithSendContext } = require('./context');
const { getServerTimeSec, logWarn, randomDelay } = require('../../utils/utils');

/** 好友互动请求节流：避免短时间连续 RPC 挤占同一条网关心跳/业务通道。 */
const RANCH_MOSQUITO_DELAY_MIN_MS = 350;
const RANCH_MOSQUITO_DELAY_MAX_MS = 650;
const RANCH_STROKE_DELAY_MIN_MS = 150;
const RANCH_STROKE_DELAY_MAX_MS = 300;
/** 单个 5 秒巡查切片内最多成功投放的蚊子数量，达到后让路，下个切片从断点续跑。 */
const RANCH_MOSQUITO_MAX_PER_SLICE = 4;

// 每个账号 Worker 只记住「服务端确认已经用完」的次数，按游戏日（北京时间）自然失效。
// 这样当天不必反复查询 opTimes，也不会因为本地缓存把次数永久判死。
const exhaustedUntil = new Map<string, number>();
const DAY_SECONDS = 86_400;
const SHANGHAI_OFFSET_SECONDS = 8 * 3600;

function nextQuotaReset(serverSeconds: number = getServerTimeSec()): number {
    return serverSeconds + DAY_SECONDS - (serverSeconds + SHANGHAI_OFFSET_SECONDS) % DAY_SECONDS;
}

/** 返回该动作下次可用的本地毫秒时间戳；0 表示现在就能用。 */
function getInteractionQuotaResetAt(action: string): number {
    const reset = exhaustedUntil.get(action);
    if (reset === undefined) return 0;
    const serverSeconds = getServerTimeSec();
    return reset === nextQuotaReset(serverSeconds) ? Date.now() + (reset - serverSeconds) * 1000 : 0;
}

function rememberQuota(action: string, count: number, reset: number): void {
    // 只认当前这一天的重置点，跨天后旧记录自然作废。
    if (reset !== nextQuotaReset()) return;
    if (count === 0) exhaustedUntil.set(action, reset);
    else exhaustedUntil.delete(action);
}

function targets(ranches: any[]): any[] {
    const gid = quantity(network.getUserState().gid);
    return ranches.flatMap(ranch => ranch.shelves.filter((shelf: any) => shelf.can_steal && shelf.lots.some((lot: any) =>
        lot.can_steal && BigInt(quantity(lot.remain_num)) > 0n && !lot.stealers.some((id: any) => quantity(id) === gid)))
        .map((shelf: any) => ({ ranchId: quantity(ranch.ranch_inst_id), slot: shelf.slot_index,
            itemIds: shelf.lots.filter((lot: any) => lot.can_steal && !lot.stealers.some((id: any) => quantity(id) === gid)).map((lot: any) => quantity(lot.item_id)) })));
}

async function withFriendVisit(hostGid: unknown, run: (entry: any, host: string) => Promise<any>): Promise<any> {
    const host = positiveId(hostGid, '好友GID');
    if (host === quantity(network.getUserState().gid)) throw error('INVALID_ARGUMENT', '请选择好友牧场');
    return inScene(async () => {
        const socket = network.getWs();
        let result: any;
        let entryRejected = false;
        try {
            const entry = await rpc('enterFriend', { host_gid: host, reason: 2 });
            if (quantity(entry.basic?.gid) !== host || !entry.homestead_cells) throw error('RANCH_RESPONSE_MISMATCH', '好友牧场回包与目标不匹配');
            result = await run(entry, host);
            return result;
        } catch (error: any) {
            entryRejected = error.name === 'GatewayError' && error.serviceName === 'gamepb.visitpb.VisitService' && error.methodName === 'EnterHomestead';
            throw error;
        } finally {
            if (!entryRejected && network.getWs() === socket) {
                try {
                    await runWithSendContext({ check: () => null, onSent: () => {} }, () => rpc('leaveFriend', { host_gid: host }));
                } catch (error: any) {
                    /**
                     * 农场与牧场共用同一条 WebSocket，好友牧场离场失败同样不能强制断线重登：
                     * 离场请求在网关拥塞时最先超时，断线重连又会立刻堆回后台请求，形成掉线死循环。
                     * 只标记需要刷新核对，把连接留给其它模块继续用。
                     */
                    logWarn('牧场', `离开好友牧场失败：${error.message}`, { module: 'ranch', event: 'ranch_friend_leave', result: 'error' });
                    if (result) Object.assign(result, {
                        sceneRestored: false,
                        refreshRequired: true,
                        notice: '好友牧场离场未确认，请刷新页面核对操作结果',
                    });
                }
            }
        }
    });
}

function visit(hostGid: unknown, run: (entry: any, ranches: any[], host: string) => Promise<any>): Promise<any> {
    return withFriendVisit(hostGid, async (entry, host) => {
        const detail = await rpc('animals', { host_gid: host });
        return run(entry, detail.ranches, host);
    });
}

async function getFriend(hostGid: unknown): Promise<any> {
    return visit(hostGid, async (entry, ranches, host) => {
        const eligible = targets(ranches);
        const times = await getInteractionTimes();
        const machine = entry.homestead_cells.facilities.find((facility: any) => facility.module_type === 8 && facility.state === 1 && facility.feed_machine);
        const animalExtras = new Map<string, { stroked: boolean; canStroke: boolean }>();
        const mappedRanches = ranches.map(ranch => {
            const rid = quantity(ranch.ranch_inst_id);
            return {
                id: rid,
                name: ranch.husbandry_type === 1 ? '窝' : '棚',
                ...mosquitoState(ranch),
                animals: ranch.animals.map((animal: any) => {
                    const extra = { stroked: hasStroked(animal), canStroke: times.stroke > 0 && canStroke(animal) };
                    animalExtras.set(`${rid}:${animal.animal_inst_id}`, extra);
                    return { ...animalDto(animal), ...extra };
                }),
                shelves: ranch.shelves.map((shelf: any) => ({ slot: shelf.slot_index,
                    canSteal: eligible.some(target => target.ranchId === rid && target.slot === shelf.slot_index),
                    products: shelf.lots.map((lot: any) => itemDto({ id: lot.item_id, count: lot.remain_num })) })),
            };
        });
        const scene = require('./scene').buildRanchSceneDto(entry.homestead_cells, {
            ranches,
            eligibleSteal: eligible,
            animalExtras,
            animalDto,
            ranchDecorSnapshot: entry.ranch_decor ?? null,
        });
        return { gid: host, name: entry.basic.name, level: Number(entry.basic.big_farm_level),
            // 好友的牧场生涯统计随详情一起取；取不到就是 null，前端按「未开放」处理。
            career: await ranchCareer(Number(host)),
            feedMachine: machine ? { id: quantity(machine.instance_id), count: machine.feed_machine.feed_count, capacity: machine.capacity } : null,
            canSteal: eligible.length > 0, stealableShelves: eligible.length,
            cleanableHazards: ranches.reduce((sum, ranch) => sum + cleanableHazards(ranch).length, 0),
            strokeRemaining: times.stroke, mosquitoRemaining: times.putMosquito,
            ranches: mappedRanches,
            scene };
    });
}

async function getInteractionTimes(): Promise<any> {
    const reset = nextQuotaReset();
    const reply = await rpc('opTimes', { op_ids: [] });
    const remaining = (id: number, action?: string) => {
        const op = reply.ops.find((row: any) => quantity(row.op_id) === String(id));
        if (!op) throw error('RANCH_RESPONSE_MISMATCH', '牧场互动剩余次数未返回');
        const count = Number(quantity(op.remaining_times));
        if (!Number.isSafeInteger(count) || count < 0) throw error('RANCH_RESPONSE_MISMATCH', '牧场互动剩余次数无效');
        // 服务端明确「剩余为 0」或「已用满上限」时记住，下一次巡查就不再为空跑一次。
        const limit = Number(quantity(op.times_limit));
        if (action && (count > 0 || limit > 0 && Number(quantity(op.used_times)) >= limit)) rememberQuota(action, count, reset);
        return count;
    };
    return { stroke: remaining(11009, 'stroke'), putMosquito: remaining(11003, 'putMosquito'), release: remaining(11008) };
}

function hasStroked(animal: any): boolean {
    const gid = quantity(network.getUserState().gid);
    return !!animal.mutation?.stroked_gids.some((id: any) => quantity(id) === gid);
}

function canStroke(animal: any): boolean {
    return !!animal.mutation?.strokable && !hasStroked(animal);
}

function mosquitoState(ranch: any): any {
    const configId = { 1: 6001001, 2: 6002001 }[ranch.husbandry_type as 1 | 2];
    const mosquitoLimit = ranchLimits.find(row => row.id === configId)?.mosquito_max_count ?? 0;
    const mosquitoes = ranch.hazards.filter((hazard: any) => hazard.hazard_type === 1).length;
    return { mosquitoes, mosquitoLimit, mosquitoRoom: Math.max(0, mosquitoLimit - mosquitoes) };
}

function cleanableHazards(ranch: any): any[] {
    const gid = quantity(network.getUserState().gid);
    return ranch.hazards.filter((hazard: any) => hazard.hazard_type !== 1 || quantity(hazard.owner) !== gid);
}

function interactionPlan(action: string, input: any, ranches: any[], host: string, times: any): any {
    if (action === 'produceFriend') {
        const animals = ranches.flatMap(ranch => ranch.animals);
        const keyOf = (animal: any) => `${quantity(animal.ranch_inst_id)}:${animal.animal_inst_id}`;
        const ready = animals.filter(animal => animal.can_deliver).map(keyOf).sort();
        // 好友的一键生产只指定主人，由服务端选择执行时已经就绪的动物。
        return { action, route: 'produce', label: '帮忙生产', payload: { host_gid: host, targets: [] },
            count: ready.length, animalKeys: new Set(animals.map(keyOf)), target: `ranch:produceFriend:${host}`,
            signature: JSON.stringify([host, ready]) };
    }
    if (action === 'cleanFriend') {
        const pens = ranches.filter(ranch => cleanableHazards(ranch).length);
        const payload = { host_gid: host, ranch_inst_ids: pens.map(ranch => quantity(ranch.ranch_inst_id)) };
        const hazards = pens.flatMap(ranch => cleanableHazards(ranch).map((hazard: any) => `${quantity(ranch.ranch_inst_id)}:${quantity(hazard.hazard_id)}`));
        return { action, route: 'clean', label: '清理好友牧场', payload, count: hazards.length, target: `ranch:cleanFriend:${host}`,
            signature: JSON.stringify({ action, payload, hazards }) };
    }
    const ranchId = positiveId(input.ranchId, '牧场设施');
    const ranch = ranches.find(row => quantity(row.ranch_inst_id) === ranchId);
    if (!ranch) throw error('RANCH_STATE_CHANGED', '好友栏舍已变化，请刷新');
    if (times[action] <= 0) throw error('RANCH_INTERACTION_LIMIT', '今日互动次数已用完');
    let payload: any; let label: string; let marker: any;
    if (action === 'stroke') {
        const animalId = positiveCount(input.animalId);
        const animal = ranch.animals.find((row: any) => row.animal_inst_id === animalId);
        if (!animal || !canStroke(animal)) throw error('RANCH_STATE_CHANGED', '这只动物已抚摸或当前不能抚摸');
        payload = { host_gid: host, target: { ranch_inst_id: ranchId, animal_inst_id: animalId } };
        label = `抚摸${animalDto(animal).name}`;
        marker = quantity(animal.animal_id);
    } else {
        const state = mosquitoState(ranch);
        if (!state.mosquitoLimit) throw error('RANCH_CONFIG_UNKNOWN', '该栏舍的蚊子上限尚未确认');
        if (!state.mosquitoRoom) throw error('RANCH_HAZARD_FULL', `该栏舍已有 ${state.mosquitoLimit} 只蚊子`);
        payload = { host_gid: host, ranch_inst_id: ranchId, op_id: 11003, count: 1 };
        label = `向好友${ranch.husbandry_type === 1 ? '窝' : '棚'}放蚊子`;
        // 同一栏舍的未决投放始终共用目标，不因新污物而重复提交。
        marker = { mosquitoes: state.mosquitoes, limit: state.mosquitoLimit, hazards: ranch.hazards.map((hazard: any) => quantity(hazard.hazard_id)) };
    }
    return { action, route: action, label, payload, marker, remaining: times[action], count: 1,
        target: `ranch:${action}:${host}:${ranchId}${action === 'stroke' ? `:${payload.target.animal_inst_id}` : ''}`,
        signature: JSON.stringify({ action, payload, marker }) };
}

function withInteractionPlan(action: string, input: any, run: (plan: any) => any): Promise<any> {
    return visit(input.hostGid, async (_entry, ranches, host) => {
        const times = action === 'stroke' || action === 'putMosquito' ? await getInteractionTimes() : null;
        return run(interactionPlan(action, input, ranches, host, times));
    });
}

function prepareInteraction(action: string, input: any): Promise<any> {
    return withInteractionPlan(action, input, plan => ({
        action, label: plan.label, costs: [], costItems: [], rewards: [], count: plan.count,
        expected: { signature: plan.signature }, skipped: plan.count === 0,
    }));
}

async function commitInteraction(plan: any, ranch?: any): Promise<any> {
    const production = plan.action === 'produceFriend';
    const emptyNotice = production ? '好友当前没有可帮生产的动物' : '当前已无可清理项目';
    if (!plan.count) return { action: plan.action, status: 'skipped', costs: [], rewards: [], completed: 0, snapshot: null,
        notice: emptyNotice, refreshRequired: true };
    return reservations.forCurrentAccount().spend({ target: plan.target, label: plan.label, costs: [], balances: [] }, async () => {
        const reset = nextQuotaReset();
        const reply = await rpc(plan.route, plan.payload, true);
        const remaining = plan.remaining === undefined ? undefined : Number(quantity(reply.remaining_times));
        const invalid = () => { throw error('RANCH_RESULT_UNKNOWN', `${plan.label}结果未能确认，请刷新核对，勿重复提交`); };
        if (remaining !== undefined && remaining !== plan.remaining - 1) invalid();
        let rewards: any[];
        let completed = 1;
        if (production || plan.action === 'cleanFriend') {
            const keys = new Set<string>();
            for (const row of reply.op_results) {
                const facility = quantity(row.facility_inst_id);
                const target = quantity(row.target_id);
                const key = `${facility}:${target}`;
                const matches = production ? row.kind === 1 && plan.animalKeys.has(key)
                    : row.kind === 3 && plan.payload.ranch_inst_ids.includes(facility) && BigInt(target) > 0n;
                if (!matches || keys.has(key) || row.costs.length) invalid();
                keys.add(key);
            }
            completed = reply.op_results.length;
            rewards = reply.op_results.flatMap((row: any) => row.rewards);
        } else if (plan.action === 'stroke') {
            const target = plan.payload.target;
            const result = reply.op_result;
            const animal = reply.ranches.find((ranch: any) => quantity(ranch.ranch_inst_id) === target.ranch_inst_id)
                ?.animals.find((row: any) => row.animal_inst_id === target.animal_inst_id);
            if (!result || result.kind !== 1 || quantity(result.facility_inst_id) !== target.ranch_inst_id
                || quantity(result.target_id) !== String(target.animal_inst_id) || result.costs.length
                || !animal || quantity(animal.animal_id) !== plan.marker || !hasStroked(animal)
                || reply.triggered && !animal.mutation?.mutation_type) invalid();
            rewards = result.rewards;
        } else {
            const owned = reply.hazards.filter((hazard: any) => hazard.hazard_type === 1 && quantity(hazard.owner) === quantity(network.getUserState().gid));
            const mosquitoes = reply.hazards.filter((hazard: any) => hazard.hazard_type === 1);
            if (quantity(reply.actual_count) !== '1' || owned.filter((hazard: any) => !plan.marker.hazards.includes(quantity(hazard.hazard_id))).length !== 1 || mosquitoes.length > plan.marker.limit
                || new Set(reply.hazards.map((hazard: any) => quantity(hazard.hazard_id))).size !== reply.hazards.length) invalid();
            rewards = reply.rewards;
        }
        if (rewards.some((item: any) => BigInt(quantity(item.count)) <= 0n)) invalid();
        // 服务端回包确认后才记账，未确认的请求不写配额，避免误判为「今天用完」。
        if (remaining !== undefined) rememberQuota(plan.action, remaining, reset);
        // 放蚊子的回包已经带回栏舍全部污物，直接回填就能规划下一只，不必再拉一次牧场。
        if (plan.action === 'putMosquito' && ranch) ranch.hazards = reply.hazards;
        const items = sumItems(rewards);
        // 只有真的清掉东西才计入牧场帮忙次数，避免空跑把统计刷高。
        if ((production || plan.action === 'cleanFriend') && completed > 0) recordOperation('helpFarming', completed, 'ranch');
        const completedNotice = production ? `好友的 ${completed} 只动物已开始生产` : `${plan.label}完成`;
        return { action: plan.action, status: completed ? 'confirmed' : 'skipped', snapshot: null, costs: [], rewards: items, completed,
            remainingTimes: remaining, triggered: reply.triggered === true, refreshRequired: true,
            notice: `${completed ? completedNotice : emptyNotice}${reply.triggered ? '，触发巨大变异' : ''}${items.length ? `，获得 ${items.map((item: any) => `${item.name} ×${item.count}`).join('、')}` : ''}` };
    });
}

async function interact(action: string, input: any): Promise<any> {
    return withInteractionPlan(action, input, plan => {
        // 帮忙生产走直发（无报价环节），其余互动仍须核对报价签名。
        const direct = action === 'produceFriend' && input.direct === true && input.expected === undefined;
        if (plan.count && !direct && input.expected?.signature !== plan.signature) throw error('RANCH_OFFER_CHANGED', '好友牧场状态已变化，请重新确认');
        return commitInteraction(plan);
    });
}

function quote(host: string, ranches: any[]): any {
    const eligible = targets(ranches);
    return { action: 'steal', label: '偷取好友牧场产物', costItems: [], costs: [], rewards: [], count: eligible.length,
        expected: { signature: JSON.stringify({ host, targets: eligible }) }, skipped: eligible.length === 0 };
}

async function prepareSteal(input: any): Promise<any> {
    return visit(input.hostGid, async (_entry, ranches, host) => quote(host, ranches));
}

async function steal(input: any): Promise<any> {
    return visit(input.hostGid, async (_entry, ranches, host) => {
        const plan = quote(host, ranches);
        if (plan.skipped) return { status: 'skipped', snapshot: null, costs: [], rewards: [], completed: 0, refreshRequired: true };
        if (input.expected?.signature !== plan.expected.signature) throw error('RANCH_OFFER_CHANGED', '好友牧场可偷产物已变化，请重新确认');
        return commitSteal(host, ranches, plan);
    });
}

async function commitSteal(host: string, ranches: any[], plan: any): Promise<any> {
    return reservations.forCurrentAccount().spend({ target: `ranch:steal:${host}`, label: plan.label, costs: [], balances: [] }, async () => {
        // 原生一键偷取使用空 targets，由服务端筛选当前可偷货架。
        const reply = await rpc('steal', { host_gid: host, targets: [] }, true);
        const eligible = targets(ranches);
        const seen = new Set<string>();
        for (const row of reply.op_results) {
            const key = `${quantity(row.facility_inst_id)}:${quantity(row.target_id)}`;
            const target = eligible.find(target => target.ranchId === quantity(row.facility_inst_id) && String(target.slot) === quantity(row.target_id));
            if (!target || row.kind !== 2 || seen.has(key) || row.costs.length || !row.rewards.length
                || row.rewards.some((item: any) => !target.itemIds.includes(quantity(item.id)) || BigInt(quantity(item.count)) <= 0n)) {
                throw error('RANCH_RESULT_UNKNOWN', '偷取回包未能确认，请刷新核对，勿重复提交');
            }
            seen.add(key);
        }
        const completed = reply.op_results.length;
        const rewards = sumItems(reply.op_results.flatMap((row: any) => row.rewards));
        if (completed > 0) recordOperation('steal', completed, 'ranch');
        const notice = rewards.length ? `获得 ${rewards.map((item: any) => `${item.name} ×${item.count}`).join('、')}` : '当前没有可偷取的产物';
        return { action: 'steal', status: completed ? 'confirmed' : 'skipped', snapshot: null, costs: [],
            rewards, completed, refreshRequired: true,
            notice: completed < plan.count ? `${notice}；已完成 ${completed} / ${plan.count} 个货架，请刷新核对` : notice };
    });
}

// 各动作复用手动入口的检查；农场到期时，完成当前操作并离场，下次刷新后续跑。
type FriendInteraction = { action: 'stroke'; ranchId: string; animalId: number }
    | { action: 'putMosquito'; ranchId: string; remaining: number };

/** 一次好友拜访的续跑进度：让路后带着它回来，从断点继续而不是从头重复。 */
export interface FriendPatrolProgress {
    stealChecked?: boolean;
    produceChecked?: boolean;
    cleanChecked?: boolean;
    pending?: FriendInteraction[];
}

// 按本轮剩余动作续跑，每次进入都重新核对目标资格和剩余次数。
async function automateFriend(
    hostGid: unknown,
    enabled: (action: string) => boolean,
    shouldYield: (acted: boolean) => boolean = () => false,
    onOutcome?: (outcome: any, nickname: string) => void,
    progress: FriendPatrolProgress = {},
    pacing: { delay?: (action: string) => Promise<void>; maxMosquitoPerSlice?: number } = {},
): Promise<any> {
    const delayAction = pacing.delay || ((action: string) => action === 'putMosquito'
        ? randomDelay(RANCH_MOSQUITO_DELAY_MIN_MS, RANCH_MOSQUITO_DELAY_MAX_MS)
        : action === 'stroke'
            ? randomDelay(RANCH_STROKE_DELAY_MIN_MS, RANCH_STROKE_DELAY_MAX_MS)
            : Promise.resolve());
    const maxMosquitoPerSlice = Math.max(1, Math.floor(Number(pacing.maxMosquitoPerSlice) || RANCH_MOSQUITO_MAX_PER_SLICE));
    return visit(hostGid, async (entry, ranches, host) => {
        const results: any[] = [];
        // 昵称取牧场回包里的 basic.name；GID 只是查询线索，显示以回包为准。
        const nickname = entry.basic.name.trim();
        const times: Record<string, number> = {};
        let acted = false;
        const pause = () => shouldYield(acted);
        if (pause()) return { results, times, yielded: true };
        async function act(plan: any, run: () => Promise<any>): Promise<any> {
            const { action, label } = plan;
            if (!enabled(action)) return null;
            const parent = getAmbientSendContext();
            let outcome: any;
            try {
                outcome = await runWithSendContext({ ...parent,
                    check: (service: string, method: string) => parent?.check(service, method) || (enabled(action) ? null
                        : error('RANCH_AUTOMATION_DISABLED', '好友互动开关已关闭')),
                    onSent: (service: string, method: string) => parent?.onSent(service, method),
                }, run);
                acted = true;
            } catch (e: any) {
                // 已有待核对记录或服务端明确拒绝时，只跳过本项；未能确认的新请求仍由账本保护。
                const rejected = e.name === 'GatewayError';
                if (e.code !== 'PENDING_CONFIRMATION' && !rejected) throw e;
                if (rejected) acted = true;
                onOutcome?.({ action, status: 'skipped', notice: `${label}暂未执行：${e.message}` }, nickname);
                return null;
            }
            if (outcome.status === 'confirmed') results.push(outcome);
            // 偷取没有 confirmed 状态，也要把结果交给上层记日志。
            if (outcome.status === 'confirmed' || action === 'steal') onOutcome?.(outcome, nickname);
            return outcome;
        }
        // 可偷产物可能被好友收走，先处理当前货架，再用本次拜访读到的栏舍安排帮忙生产和清理。
        if (!progress.stealChecked) {
            if (enabled('steal')) {
                const plan = quote(host, ranches);
                if (!plan.skipped) await act(plan, () => commitSteal(host, ranches, plan));
            }
            progress.stealChecked = true;
        }
        let ranchesChanged = false;
        for (const [action, checked] of [['produceFriend', 'produceChecked'], ['cleanFriend', 'cleanChecked']] as const) {
            if (progress[checked]) continue;
            if (enabled(action)) {
                const plan = interactionPlan(action, {}, ranches, host, null);
                if (plan.count) {
                    if (pause()) return { results, times, yielded: true };
                    const outcome = await act(plan, () => commitInteraction(plan));
                    if (outcome?.status === 'confirmed') ranchesChanged = true;
                }
            }
            progress[checked] = true;
        }
        if (!enabled('stroke') && !enabled('putMosquito')) return { results, times };
        // 目标清单只在第一次进牧场时生成一次，让路后原样复用，避免重复抚摸同一只。
        if (!progress.pending) {
            if (ranchesChanged) {
                if (pause()) return { results, times, yielded: true };
                ranches = (await rpc('animals', { host_gid: host })).ranches;
            }
            const pending: FriendInteraction[] = [];
            for (const ranch of ranches) {
                const ranchId = quantity(ranch.ranch_inst_id);
                if (enabled('stroke')) {
                    for (const animal of ranch.animals.filter(canStroke)) {
                        pending.push({ action: 'stroke', ranchId, animalId: animal.animal_inst_id });
                    }
                }
                const remaining = mosquitoState(ranch).mosquitoRoom;
                if (enabled('putMosquito') && remaining > 0) pending.push({ action: 'putMosquito', ranchId, remaining });
            }
            progress.pending = pending;
        }
        const pending = progress.pending;
        // 只在确实要用次数时才查，偷取/清理不需要。
        if (pending.some(step => enabled(step.action))) {
            if (pause()) return { results, times, yielded: true };
            Object.assign(times, await getInteractionTimes());
        }
        let mosquitoPlaced = 0;
        while (pending.length) {
            const step = pending[0];
            if (step.action === 'putMosquito' && mosquitoPlaced >= maxMosquitoPerSlice) {
                return { results, times, yielded: true };
            }
            const ranch = ranches.find(row => quantity(row.ranch_inst_id) === step.ranchId);
            // 每步都重新核对：好友可能已经收走产物、栏舍可能已满蚊子。
            const eligible = ranch && (step.action === 'stroke'
                ? ranch.animals.some((animal: any) => animal.animal_inst_id === step.animalId && canStroke(animal))
                : mosquitoState(ranch).mosquitoRoom > 0);
            if (enabled(step.action) && times[step.action] > 0 && eligible) {
                if (pause()) return { results, times, yielded: true };
                const plan = interactionPlan(step.action, step, ranches, host, times);
                const outcome = await act(plan, () => commitInteraction(plan, ranch));
                if (outcome) times[step.action] = outcome.remainingTimes;
                const paced = outcome && outcome.status === 'confirmed' && (step.action === 'putMosquito' || step.action === 'stroke');
                if (paced) await delayAction(step.action);
                // 回包已回填该栏舍的 hazards，直接继续放下一只，不用再拉整个牧场。
                if (outcome && step.action === 'putMosquito') {
                    if (outcome.status === 'confirmed') mosquitoPlaced++;
                    if (--step.remaining > 0 && times.putMosquito > 0) continue;
                }
            }
            pending.shift();
        }
        return { results, times };
    });
}

module.exports = {
    RANCH_MOSQUITO_DELAY_MIN_MS, RANCH_MOSQUITO_DELAY_MAX_MS,
    RANCH_STROKE_DELAY_MIN_MS, RANCH_STROKE_DELAY_MAX_MS,
    RANCH_MOSQUITO_MAX_PER_SLICE,
    getFriend, withFriendVisit, prepareSteal, steal, getInteractionTimes, getInteractionQuotaResetAt, prepareInteraction, interact, automateFriend,
};
