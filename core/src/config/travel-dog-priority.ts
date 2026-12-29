export {};

/**
 * 宠物旅行自动出行的宠物犬优先顺序。
 *
 * 值是 TravelPetDog.dog_id 的数字字符串数组，按数组下标从小到大优先；
 * 空数组（或未列出的狗）保持原有默认规则：旅行加点降序，同分按 id 降序。
 * 数组里只保留合法数字 id 并去重，避免非法值落入布尔归一化变成 true。
 */
export function normalizeTravelDogPriority(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const normalized: string[] = [];
    for (const item of value) {
        const id = String(item ?? '').trim();
        if (!/^[1-9]\d{0,19}$/.test(id) || normalized.includes(id)) continue;
        normalized.push(id);
    }
    return normalized;
}
