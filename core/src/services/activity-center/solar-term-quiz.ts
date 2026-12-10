/**
 * 节令小札的答题选题规则（纯函数，不碰网络）。
 *
 * 为什么单独一层：节令答题每天只有一次机会，答错当天就不能再答（服务端 `quiz_wrong_today`），
 * 所以「什么时候可以自动提交答案」必须是一组能逐条核对的显式条件，而不是散在流程里的 if。
 *
 * 数据来源是 V2 日历（`SolarTermsV2Service.GetSolarTermsV2`），题库来自客户端缓存导出的
 * `core/src/activity-data/solar-calendar.json`。两边只有 id 对齐时才可用：
 * - `canAnswer`：服务端确认本轮开放且今天还没答；
 * - `question` 非空：题库里有这道题，`expectedQuestion` 校验才有意义；
 * - `answerIndex` 是整数且落在 options 范围内：题库里有明确答案；
 * - `answerIndex` 不在 `wrongOptions` 里：服务端已把该选项标成错项，说明题库过期，
 *   这种情况宁可跳过也不能拿当天机会去试。
 */

export interface SolarQuizEventLike {
    id?: string | number | null;
    name?: string | null;
    canAnswer?: boolean | null;
    question?: string | null;
    options?: unknown[] | null;
    answerIndex?: number | null;
    wrongOptions?: unknown[] | null;
}

export interface SolarQuizTarget {
    id: number;
    name: string;
    question: string;
    optionIndex: number;
}

export interface SolarQuizSkip {
    id: string;
    name: string;
    reason: string;
}

function toPositiveInt(value: unknown): number {
    const num = Number(value);
    return Number.isFinite(num) && num > 0 ? Math.trunc(num) : 0;
}

/**
 * 从 V2 日历事件里挑出可以安全自动提交的题目。
 *
 * 返回值分两部分：`targets` 是可以直接答的，`skipped` 是「题在但答案不可信」的，
 * 后者只用于日志说明，不会被提交。
 */
export function pickSolarQuizTargets(events: SolarQuizEventLike[] | null | undefined): {
    targets: SolarQuizTarget[];
    skipped: SolarQuizSkip[];
} {
    const targets: SolarQuizTarget[] = [];
    const skipped: SolarQuizSkip[] = [];
    for (const event of Array.isArray(events) ? events : []) {
        const id = toPositiveInt(event?.id);
        if (id <= 0) continue;
        const name = String(event?.name || `节令${id}`);
        if (event?.canAnswer !== true) continue;

        const options = Array.isArray(event?.options) ? event.options : [];
        const question = String(event?.question || '');
        if (!question || options.length === 0) {
            skipped.push({ id: String(id), name, reason: '题库缺少题目或选项' });
            continue;
        }

        // 注意不要写 Number(event.answerIndex)：Number(null) 是 0，会把「题库没答案」
        // 误判成「答案是第一个选项」，直接拿当天唯一一次机会去瞎答。
        const rawAnswerIndex = event?.answerIndex;
        const answerIndex: number = typeof rawAnswerIndex === 'number' ? rawAnswerIndex : Number.NaN;
        if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex >= options.length) {
            skipped.push({ id: String(id), name, reason: '题库缺少可用答案' });
            continue;
        }

        const wrongOptions: number[] = (Array.isArray(event?.wrongOptions) ? event.wrongOptions : [])
            .map((value: unknown) => Number(value))
            .filter((value: number) => Number.isInteger(value));
        if (wrongOptions.includes(answerIndex)) {
            skipped.push({ id: String(id), name, reason: '题库答案已被服务端标记为错选项' });
            continue;
        }

        targets.push({ id, name, question, optionIndex: answerIndex });
    }
    return { targets, skipped };
}
