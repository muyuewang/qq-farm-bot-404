import type { makeGuard } from './auto-budget';

type Guard = ReturnType<typeof makeGuard>;
type Operate = (action: string, payload: any) => Promise<any>;
export interface RecipeTrials {
    failed: number[][];
    matches: number[];
    known?: number[];
    requiredCount?: number;
    lastTrialAt?: number;
}

const PER_ROUND_RECIPES = 3;
const PER_ROUND_TRIALS = 30;
const MAX_INGREDIENTS = 4;
const INVALID_TRIAL_COUNT_CODE = 1054209;
const validId = (id: number) => Number.isSafeInteger(id) && id > 0 && id <= 2147483647;
const key = (ids: number[]) => [...ids].sort((a, b) => a - b).join(',');
const idsOf = (ids: any): number[] => Array.isArray(ids) ? [...new Set<number>(ids.map(Number).filter(validId))] : [];

function toNum(value: any): number {
    if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
    if (typeof value === 'bigint') return Number(value);
    if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
    if (value && typeof value === 'object') {
        if (typeof value.toNumber === 'function') return Number(value.toNumber());
        if (Object.hasOwn(value, 'low')) {
            return (Number(value.high || 0) >>> 0) * 4294967296 + (Number(value.low) >>> 0);
        }
    }
    return NaN;
}

function errorCode(cause: any): number {
    const direct = Number(cause?.code);
    if (Number.isSafeInteger(direct) && direct > 0) return direct;
    const match = String(cause?.message || cause || '').match(/code=(\d+)/);
    return match ? Number(match[1]) : 0;
}

function isInvalidTrialCountError(cause: any): boolean {
    const msg = String(cause?.message || cause || '');
    return errorCode(cause) === INVALID_TRIAL_COUNT_CODE || msg.includes('试配食材种类数错误');
}

function combinations(pool: number[], k: number): number[][] {
    const out: number[][] = [];
    const walk = (start: number, cur: number[]) => {
        if (cur.length === k) {
            out.push([...cur]);
            return;
        }
        for (let i = start; i < pool.length; i++) {
            cur.push(pool[i]);
            walk(i + 1, cur);
            cur.pop();
        }
    };
    walk(0, []);
    return out;
}

// 在候选池内枚举未失败过的组合，优先包含已命中的食材，避免全部食材都出现过一次后误以为无可试组合。
function nextTrial(recipe: any, history: RecipeTrials, targetCountOverride?: number) {
    const pool = idsOf(recipe.ingredients);
    const previous = idsOf(recipe.trialProgress?.ingredientIds);
    const rejected = (ids: number[]) => history.failed.some(attempt => key(attempt) === key(ids));
    if (history.known && !rejected(history.known)) return history.known;

    const inferredCount = history.requiredCount
        || (previous.length >= 1 && previous.length <= MAX_INGREDIENTS ? previous.length : 0);
    const targetCount = Math.min(
        pool.length || MAX_INGREDIENTS,
        Math.max(1, targetCountOverride ?? inferredCount ?? MAX_INGREDIENTS),
    );

    if (!targetCountOverride && previous.length === targetCount && !rejected(previous)) return previous;
    const candidates = combinations(pool, Math.min(targetCount, pool.length))
        .filter(ids => !rejected(ids));
    if (!candidates.length) return [];
    const matchSet = new Set(history.matches);
    const used = new Set(history.failed.flat());
    const score = (ids: number[]) => {
        const hits = ids.filter(id => matchSet.has(id)).length;
        const overlap = ids.filter(id => used.has(id)).length;
        return hits * 100 - overlap;
    };
    candidates.sort((a, b) => score(b) - score(a));
    return candidates[0];
}

export async function autoResearchRecipes(snapshot: any, auto: any, guard: Guard, operate: Operate) {
    const quiet = (detail: string) => ({ changed: false, detail });
    if (snapshot.recipeError) return quiet('未读到菜谱进度，稍后再试');
    const recipes = snapshot.recipes || [];
    if (recipes.some((r: any) => r.status === 4 || r.researchRemainingSec > 0))
        return quiet('已有菜品研发中，不再试做或购买提示');
    // 名额轮转使用，缺报价或暂时买不起的高等级菜不能一直挡住其他菜。
    const lastTrial = (r: any) => guard.getTrials(r.recipeId)?.lastTrialAt ?? 0;
    const candidates = recipes.filter((r: any) => r.canResearch && !r.isSide && r.status === 1 && validId(r.recipeId))
        .sort((a: any, b: any) => lastTrial(a) - lastTrial(b) ||
            b.level - a.level || b.proficiency - a.proficiency || a.recipeId - b.recipeId);
    if (!candidates.length) return quiet('暂无可研发菜谱');

    const details: string[] = [];
    let recipeCount = 0;
    let totalTrials = 0;
    let researched = false;

    for (const recipe of candidates) {
        if (researched || recipeCount >= PER_ROUND_RECIPES || totalTrials >= PER_ROUND_TRIALS) break;
        const { recipeId, name, trialProgress } = recipe;
        const hintKey = `hint:${recipeId}`;
        const researchKey = `research:${recipeId}`;
        if (guard.isPending(hintKey) || guard.isPending(researchKey)) {
            details.push(`${name}：有待核对记录`);
            continue;
        }

        let history: RecipeTrials = guard.getTrials(recipeId) ?? { failed: [], matches: [] };
        const last = idsOf(trialProgress?.ingredientIds);
        if (!history.requiredCount && last.length >= 1 && last.length <= MAX_INGREDIENTS) {
            history.requiredCount = last.length;
        }

        // 提示与扣费由 guard 一起落盘，旧快照或重启不会再次购买同一提示。
        if (!history.known && trialProgress?.canReveal === true && auto.restaurant_auto_reveal_hint === true &&
            (!last.length || history.failed.some(attempt => key(attempt) === key(last)))) {
            const hint = await guard.perform({
                key: hintKey, label: `查看配方：${name}`, amount: 0, currency: 1034,
            }, () => operate('revealRecipe', { recipeId }));
            if (hint) {
                history = guard.getTrials(recipeId)!;
                if (history.known?.length) history.requiredCount = history.known.length;
                details.push(`${name}：已查看配方`);
            }
        }

        recipeCount++;
        let probeCount = history.requiredCount || Math.min(MAX_INGREDIENTS, idsOf(recipe.ingredients).length || MAX_INGREDIENTS);
        let triedThisRecipe = false;

        while (totalTrials < PER_ROUND_TRIALS) {
            const ingredientIds = nextTrial(recipe, history, history.requiredCount ? undefined : probeCount);
            if (!ingredientIds.length) {
                if (!triedThisRecipe) details.push(`${name}：没有新的试配组合，请核对配方或提示权限`);
                break;
            }

            let trialResult: any;
            try {
                totalTrials++;
                ({ trialResult } = await operate('trial', { recipeId, ingredientIds }));
            } catch (err: any) {
                if (isInvalidTrialCountError(err) && !history.requiredCount && probeCount > 1) {
                    // 低/中等级菜品可能只需 2~3 种食材；遇到 1054209 自动递减数量重探，不计入失败组合。
                    probeCount -= 1;
                    continue;
                }
                if (isInvalidTrialCountError(err)) {
                    details.push(`${name}：试配食材数量不匹配（${err?.message || INVALID_TRIAL_COUNT_CODE}）`);
                    break;
                }
                if (totalTrials > 1 && (err?.code === 'BUDGET_EXHAUSTED' || err?.code === 'DEADLINE_EXCEEDED')) {
                    break;
                }
                throw err;
            }

            triedThisRecipe = true;
            history.lastTrialAt = Date.now();
            const slotCount = Array.isArray(trialResult?.slots) && trialResult.slots.length > 0
                ? trialResult.slots.length
                : ingredientIds.length;
            if (slotCount >= 1 && slotCount <= MAX_INGREDIENTS) {
                history.requiredCount = slotCount;
            }

            if (!trialResult.matched) {
                const matched = new Set<number>((trialResult.slots || []).filter((slot: any) => slot.match === true)
                    .map((slot: any) => toNum(slot.ingredient_id)));
                history.matches = [...new Set([...idsOf(history.matches), ...ingredientIds.filter(id => matched.has(id))])];
                history.failed.push(ingredientIds);
                guard.saveTrials(recipeId, history);
                continue;
            }

            history.known = ingredientIds;
            guard.saveTrials(recipeId, history);
            const cost = trialResult.researchCost;
            const costId = toNum(cost?.id);
            const costAmount = toNum(cost?.count);
            if (costId !== 1034 || !Number.isSafeInteger(costAmount) || costAmount < 0) {
                details.push(`${name}：没有有效的美食金币报价`);
                break;
            }
            const done = await guard.perform({
                key: researchKey, label: `研发${name}`, currency: 1034, amount: costAmount,
            }, () => operate('research', { recipeId }));
            if (done) {
                details.push(`研发${name}(Lv.${recipe.level})`);
                researched = true;
            } else {
                details.push(`${name}：余额、预算或消费保护限制`);
            }
            break;
        }

        if (triedThisRecipe && !researched && !details.some(d => d.startsWith(`${name}：`))) {
            details.push(`${name}：已试做 ${history.failed.length} 次（命中 ${history.matches.length}/${history.requiredCount || '?'}）`);
        }
    }
    return { changed: totalTrials > 0, detail: details.join('；') };
}
