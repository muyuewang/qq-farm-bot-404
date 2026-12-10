/**
 * 节令「可领取 / 已领取」状态校准。
 *
 * 背景：节令小札面板的数据来自旧接口 `SolarTermsService.GetSolarTerms`，其中 `status` 只有一个
 * 已确证取值 `2 = 可领取`，其余取值语义不明；面板此前把「非 2」一律显示成「暂不可领取」，
 * 于是已经在游戏里领过的节令会显示成不可领取，看起来像功能失效。
 *
 * 现行官方客户端走 `SolarTermsV2Service`，同一个节令 id 上带了两个明确的布尔量：
 * - `window_status === 2` 且当前时间落在 open 窗口内 → 本轮开放；
 * - `direct_claimed` → 该节令的直接奖励已领。
 *
 * 两套接口共用同一份节令 id（401 重阳 / 402 霜降 / … / 409 大寒），因此可以用 V2 的这两个量
 * 校准 V1 的结论；V2 取不到对应 id 时（旧节令或V2查询失败）保持 V1 原判，不猜测、不回退默认值。
 */

export interface SolarTermV2State {
    /** V2 判定：窗口开放且奖励未领取。 */
    canClaim: boolean;
    /** V2 判定：直接奖励已领取。 */
    claimed: boolean;
}

export interface SolarTermStateLike {
    id: string | number;
    canClaim: boolean;
    claimed?: boolean;
    stateSource?: 'protocol-v1' | 'protocol-v2';
}

function toId(value: any): number {
    const num = Number(value);
    return Number.isFinite(num) && num > 0 ? Math.trunc(num) : 0;
}

/** V2 日历事件列表 → 按 id 索引的状态表；入参非数组时返回空表。 */
export function buildSolarTermV2Index(events: any[] | null | undefined): Map<number, SolarTermV2State> {
    const index = new Map<number, SolarTermV2State>();
    for (const event of Array.isArray(events) ? events : []) {
        const id = toId(event?.id);
        if (id <= 0) continue;
        index.set(id, { canClaim: event?.canClaim === true, claimed: event?.directClaimed === true });
    }
    return index;
}

/**
 * 用 V2 状态覆盖 V1 结论。
 * - 有 V2 记录：`canClaim` 与 `claimed` 都以 V2 为准（`direct_claimed` 即「已领取」）；
 * - 没有 V2 记录：原样返回，`claimed` 保持 false，仍按 V1 的 `status === 2` 判断。
 */
export function applySolarTermV2State<T extends SolarTermStateLike>(
    term: T,
    index: Map<number, SolarTermV2State> | null | undefined,
): T {
    const id = toId(term?.id);
    const state = index && id > 0 ? index.get(id) : undefined;
    if (!state) return term;
    return { ...term, canClaim: state.canClaim, claimed: state.claimed, stateSource: 'protocol-v2' };
}
