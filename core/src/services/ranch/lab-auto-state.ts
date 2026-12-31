export {};

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { getDataDir } = require('../../config/runtime-paths');
const { writeJsonFileAtomic } = require('../json-db');
const { isRanchActionActive, RANCH_LAB_COUPON_LIMIT_MAX } = require('../../config/ranch-automation');

const LAB_AUTO_STATE_VERSION = 1;
const LAB_JITTER_MIN_MS = 60_000;
const LAB_JITTER_MAX_MS = 15 * 60_000;
/** 服务端未下发 resetTimeMs 时的兜底重查间隔：6 小时 + 随机延迟。 */
const LAB_MISSING_RESET_RETRY_MS = 6 * 60 * 60_000;
/** 培育所未解锁/未激活时的冷却重查间隔：6 小时 + 随机延迟。 */
const LAB_INACTIVE_RETRY_MS = 6 * 60 * 60_000;

function getLabAutoStateFile(accountId = process.env.FARM_ACCOUNT_ID) {
    if (!accountId) return null;
    const hash = createHash('sha256').update(String(accountId)).digest('hex');
    return path.join(getDataDir(), 'ranch-lab', `${hash}.json`);
}

/** 每个账号的随机延迟在 1~15 分钟闭区间内均匀取值，由调用方写入状态后不再重抽。 */
function randomLabJitterMs(random = Math.random): number {
    const raw = Number(typeof random === 'function' ? random() : random);
    const sample = Number.isFinite(raw) ? Math.min(1 - Number.EPSILON, Math.max(0, raw)) : 0;
    return LAB_JITTER_MIN_MS + Math.floor(sample * (LAB_JITTER_MAX_MS - LAB_JITTER_MIN_MS + 1));
}

/**
 * 暂停原因的配置签名。只包含会影响方案/目标/费用约束的字段与当前可培育动物清单：
 * 切换方案、参与动物、固定动物、点券开关或上限、配置新增/删除闪耀动物都会改变签名并立即恢复评估；
 * 修改无关牧场开关（如巡查间隔）不会意外解除休眠。
 */
function getLabConfigSignature(auto: Record<string, any> = {}, catalogIds: number[] = []): string {
    const animals = Array.isArray(auto?.ranch_lab_animals)
        ? [...new Set<number>(auto.ranch_lab_animals.map(Number).filter((id: number) => Number.isFinite(id)))].sort((a: number, b: number) => a - b)
        : [];
    const limit = Number.isFinite(Number(auto?.ranch_lab_coupon_limit))
        ? Math.max(0, Math.min(RANCH_LAB_COUPON_LIMIT_MAX, Math.floor(Number(auto.ranch_lab_coupon_limit))))
        : RANCH_LAB_COUPON_LIMIT_MAX;
    return JSON.stringify({
        version: LAB_AUTO_STATE_VERSION,
        plan: String(auto?.ranch_lab_plan || 'illustrated'),
        allowCoupon: auto?.ranch_lab_allow_coupon === true,
        couponLimit: limit,
        animals,
        animalId: Number(auto?.ranch_lab_animal || 0),
        catalogIds: [...(Array.isArray(catalogIds) ? catalogIds : [])].map(Number).filter((id: number) => Number.isFinite(id)).sort((a: number, b: number) => a - b),
    });
}

function readLabAutoState(stateFile = getLabAutoStateFile()): any | null {
    if (!stateFile) return null;
    try {
        if (!fs.existsSync(stateFile)) return null;
        const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        if (!state || state.version !== LAB_AUTO_STATE_VERSION || typeof state.signature !== 'string'
            || !['exhausted', 'goal_complete', 'inactive'].includes(state.status)) return null;
        return state;
    } catch {
        return null;
    }
}

function writeLabAutoState(state: any, stateFile = getLabAutoStateFile()): void {
    if (!stateFile) return;
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    writeJsonFileAtomic(stateFile, state);
}

function clearLabAutoState(stateFile = getLabAutoStateFile()): void {
    if (!stateFile) return;
    try {
        if (fs.existsSync(stateFile)) fs.unlinkSync(stateFile);
    } catch {
        // 清理失败不会阻止下一轮按当前配置重新评估。
    }
}

/**
 * 生成暂停状态：
 * - goal_complete：无到期时间，仅当配置签名变化（切换方案/参与动物/点券设置/新增动物等）才恢复。
 * - inactive：培育所未解锁/未激活，非永久休眠，冷却 6 小时 + 随机延迟，激活或修改配置时立即恢复。
 * - exhausted：有 resetTimeMs 时等到该时刻 + 随机延迟；缺失或已过期时改为 6 小时 + 随机延迟。
 */
function buildLabPauseState(input: {
    auto: Record<string, any>;
    catalogIds?: number[];
    status: 'exhausted' | 'goal_complete' | 'inactive';
    nowMs?: number;
    serverNowMs?: number;
    resetTimeMs?: number;
    jitterMs?: number;
    random?: () => number;
}): any {
    const nowMs = Number.isFinite(Number(input.nowMs)) ? Number(input.nowMs) : Date.now();
    const serverNowMs = Number.isFinite(Number(input.serverNowMs)) ? Number(input.serverNowMs) : nowMs;
    const signature = getLabConfigSignature(input.auto || {}, input.catalogIds || []);
    if (input.status === 'goal_complete') {
        return {
            version: LAB_AUTO_STATE_VERSION,
            signature,
            status: 'goal_complete',
            pausedUntilMs: null,
            resetAtMs: null,
            jitterMs: null,
            updatedAt: nowMs,
        };
    }
    const jitter = input.jitterMs !== undefined && Number.isFinite(Number(input.jitterMs))
        ? Math.max(0, Math.floor(Number(input.jitterMs)))
        : randomLabJitterMs(input.random);
    if (input.status === 'inactive') {
        return {
            version: LAB_AUTO_STATE_VERSION,
            signature,
            status: 'inactive',
            pausedUntilMs: Math.ceil(nowMs + LAB_INACTIVE_RETRY_MS) + jitter,
            resetAtMs: null,
            jitterMs: jitter,
            updatedAt: nowMs,
        };
    }
    const resetMs = Number(input.resetTimeMs) || 0;
    const resetValid = resetMs > serverNowMs;
    const baseLocalMs = resetValid ? nowMs + (resetMs - serverNowMs) : nowMs + LAB_MISSING_RESET_RETRY_MS;
    return {
        version: LAB_AUTO_STATE_VERSION,
        signature,
        status: 'exhausted',
        pausedUntilMs: Math.ceil(baseLocalMs) + jitter,
        resetAtMs: resetValid ? resetMs : null,
        jitterMs: jitter,
        updatedAt: nowMs,
    };
}

function getLabAutoPauseInfo(auto: Record<string, any>, options: {
    nowMs?: number;
    catalogIds?: number[];
    state?: any;
    stateFile?: string;
} = {}): any {
    if (!auto || auto.ranch_lab_auto !== true || !isRanchActionActive(auto, 'ranch_lab_auto')) {
        return { status: 'disabled', paused: false, pausedUntilMs: null, resetAtMs: null };
    }
    const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
    const state = Object.hasOwn(options, 'state') ? options.state : readLabAutoState(options.stateFile);
    if (!state || state.signature !== getLabConfigSignature(auto, options.catalogIds || [])) {
        return { status: 'active', paused: false, pausedUntilMs: null, resetAtMs: null };
    }
    if (state.status === 'goal_complete') {
        return { status: 'goal_complete', paused: true, pausedUntilMs: null, resetAtMs: null };
    }
    if (state.status === 'inactive' && Number(state.pausedUntilMs) > nowMs) {
        return { status: 'inactive', paused: true, pausedUntilMs: Number(state.pausedUntilMs), resetAtMs: null };
    }
    if (state.status === 'exhausted' && Number(state.pausedUntilMs) > nowMs) {
        return { status: 'exhausted', paused: true, pausedUntilMs: Number(state.pausedUntilMs), resetAtMs: Number(state.resetAtMs || 0) || null };
    }
    return { status: 'active', paused: false, pausedUntilMs: null, resetAtMs: null };
}

function describeLabAutoState(auto: Record<string, any>, options: {
    nowMs?: number;
    catalogIds?: number[];
    state?: any;
    stateFile?: string;
} = {}): any {
    const configured = auto?.ranch_lab_auto === true;
    const enabled = configured && isRanchActionActive(auto || {}, 'ranch_lab_auto');
    const pause = configured
        ? getLabAutoPauseInfo(auto, options)
        : { status: 'disabled', paused: false, pausedUntilMs: null, resetAtMs: null };
    let status = 'off';
    let label = '未开启';
    if (configured && !enabled) {
        status = 'disabled';
        label = '总开关已暂停';
    } else if (pause.status === 'goal_complete') {
        status = 'goal_complete';
        label = '目标已完成/休眠';
    } else if (pause.status === 'inactive') {
        status = 'inactive';
        label = '培育所未解锁/未激活 · 暂停查询';
    } else if (pause.status === 'exhausted') {
        status = 'waiting_reset';
        label = '本轮培育已暂停 · 等待刷新';
    } else if (configured) {
        status = 'active';
        label = '自动培育运行中';
    }
    return {
        configured,
        enabled,
        paused: pause.paused === true,
        status,
        label,
        pausedUntilMs: pause.pausedUntilMs ?? null,
        resetAtMs: pause.resetAtMs ?? null,
        plan: String(auto?.ranch_lab_plan || 'illustrated'),
        animals: Array.isArray(auto?.ranch_lab_animals) ? [...auto.ranch_lab_animals] : [],
        animalId: Number(auto?.ranch_lab_animal || 0),
        allowCoupon: auto?.ranch_lab_allow_coupon === true,
        couponLimit: Number.isFinite(Number(auto?.ranch_lab_coupon_limit))
            ? Math.max(0, Math.min(RANCH_LAB_COUPON_LIMIT_MAX, Math.floor(Number(auto.ranch_lab_coupon_limit))))
            : RANCH_LAB_COUPON_LIMIT_MAX,
    };
}

module.exports = {
    LAB_AUTO_STATE_VERSION,
    LAB_JITTER_MIN_MS,
    LAB_JITTER_MAX_MS,
    LAB_MISSING_RESET_RETRY_MS,
    LAB_INACTIVE_RETRY_MS,
    getLabAutoStateFile,
    randomLabJitterMs,
    getLabConfigSignature,
    readLabAutoState,
    writeLabAutoState,
    clearLabAutoState,
    buildLabPauseState,
    getLabAutoPauseInfo,
    describeLabAutoState,
};
