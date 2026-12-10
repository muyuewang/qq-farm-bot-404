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
    quizClaimed?: boolean | null;
    quizWrongToday?: boolean | null;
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
 * 选项下标：只认整数与十进制字符串。
 * 不能写 `Number(value)`：`Number(null)` 是 0，会把脏数据当成「选项 0 已被判错」并置灰正确选项。
 */
function toOptionIndex(value: unknown): number {
    if (typeof value === 'number') return Number.isInteger(value) ? value : Number.NaN;
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
    return Number.NaN;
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

/**
 * 面板用的答题视图。
 *
 * 与 `pickSolarQuizTargets` 的区别：那边是「替我选答案去提交」，这边是「把题目原样交给用户自己选」，
 * 所以**不读 `answerIndex`**——手工答题的意义就是用户自己判断，后端也不把题库答案下发给页面。
 */
export interface SolarQuizView {
    question: string;
    options: string[];
    /** 服务端允许今天答题：窗口开放、今天未答且未答错。 */
    answerable: boolean;
    /** 今天已经答过。 */
    answered: boolean;
    /** 今天已经答错，当日机会用尽。 */
    wrongToday: boolean;
    /** 服务端已标为错项的选项下标，前端置灰，避免用户白费当天唯一一次机会。 */
    wrongOptions: number[];
}

/**
 * V2 日历事件 → 答题视图；没有题目或没有选项时返回 null（页面不出现答题入口）。
 * 不在这里推断「能不能答」：`canAnswer` 只认服务端下的布尔值，缺省即视为不能答。
 */
export function buildSolarQuizView(event: SolarQuizEventLike | null | undefined): SolarQuizView | null {
    const question = String(event?.question || '').trim();
    const options = (Array.isArray(event?.options) ? event.options : [])
        .map((value: unknown) => String(value ?? '').trim())
        .filter((value: string) => value.length > 0);
    if (!question || options.length === 0) return null;
    return {
        question,
        options,
        answerable: event?.canAnswer === true,
        answered: event?.quizClaimed === true,
        wrongToday: event?.quizWrongToday === true,
        wrongOptions: (Array.isArray(event?.wrongOptions) ? event.wrongOptions : [])
            .map(toOptionIndex)
            .filter((value: number) => Number.isInteger(value) && value >= 0 && value < options.length),
    };
}

export interface SolarAnswerInput {
    ok: boolean;
    termId: number;
    optionIndex: number;
    expectedQuestion: string;
    reason?: string;
}

/**
 * 手工答题的入参校验（纯函数，不读服务端）。
 *
 * 这里只挡「格式上不可能成功」的请求：节令号、选项下标、题目上下文。至于窗口是否开放、
 * 今天是否答过、该选项是否已被服务端标错，仍由 `operateSolarCalendar('answer')` 对着服务端
 * 实时状态再判一次——手工入口与自动答题共用同一条动作和同一套前置校验，不另开捷径。
 */
export function normalizeSolarAnswerInput(input: {
    termId?: unknown;
    optionIndex?: unknown;
    expectedQuestion?: unknown;
} | null | undefined): SolarAnswerInput {
    const rawTermId = Number(input?.termId);
    const termId = Number.isSafeInteger(rawTermId) && rawTermId > 0 ? rawTermId : 0;
    const optionIndex = typeof input?.optionIndex === 'number' ? input.optionIndex : Number.NaN;
    const expectedQuestion = typeof input?.expectedQuestion === 'string' ? input.expectedQuestion.trim() : '';
    const base = { termId, optionIndex: Number.isFinite(optionIndex) ? optionIndex : -1, expectedQuestion };
    if (termId <= 0) return { ...base, ok: false, reason: '节令编号无效' };
    if (!Number.isInteger(optionIndex) || optionIndex < 0) return { ...base, ok: false, reason: '请选择一个有效答案' };
    if (!expectedQuestion) return { ...base, ok: false, reason: '题目上下文缺失，请刷新后重新答题' };
    return { ...base, ok: true };
}
