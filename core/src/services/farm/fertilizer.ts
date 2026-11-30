export {};

/**
 * 施肥领域服务：集中处理策略分流、目标筛选与施肥执行。
 * 所有外部副作用均通过依赖对象注入，便于独立测试和替换适配器。
 */

export interface FertilizerServiceDependencies {
    getAutomation: () => any;
    getAllLands: () => Promise<any>;
    fertilize: (landIds: number[], fertilizerId: number, propagateErrors?: boolean) => Promise<number>;
    fertilizeOrganicLoop: (landIds: number[], propagateErrors?: boolean) => Promise<number>;
    fertilizeOne: (landId: number, fertilizerId: number) => Promise<any>;
    isRipeningOnlyMode: (mode: any) => boolean;
    runRipeningFertilizer: (automation: any, lands?: any[], propagateErrors?: boolean) => Promise<number>;
    landAnalysis: Record<string, any>;
    toNum: (value: any) => number;
    getServerTimeSec: () => number;
    log: (...args: any[]) => void;
    logWarn: (...args: any[]) => void;
    recordOperation: (name: string, count?: number) => void;
};

export class FertilizerService {
    constructor(private readonly dependencies: FertilizerServiceDependencies) {}

    async runByConfig(
        plantedLands: any[] = [],
        options: { skipNormal?: boolean; reason?: string; propagateErrors?: boolean } = {},
    ): Promise<{ normal: number; organic: number }> {
        const d = this.dependencies;
        const { fertilize, fertilizeOrganicLoop } = d;
        const automation = d.getAutomation() || {};
        const fertilizerConfig = automation.fertilizer || 'none';
        if (d.isRipeningOnlyMode(fertilizerConfig)) return { normal: 0, organic: 0 };
        const { skipNormal = false } = options;
        if (skipNormal && fertilizerConfig === 'smart') {
            return { normal: 0, organic: await d.runRipeningFertilizer(automation, undefined, options.propagateErrors) };
        }
        const reason = String(options.reason || '').trim().toLowerCase() === 'multi_season' ? 'multi_season' : 'normal';
        const reasonLabel = reason === 'multi_season' ? '多季补肥' : '常规施肥';
        const eventName = reason === 'multi_season' ? '多季节施肥' : '常规施肥';
        const selectedLandTypes = d.landAnalysis.normalizeFertilizerLandTypes(automation.fertilizer_land_types);
        const selectedLandTypeNames = d.landAnalysis.formatFertilizerLandTypes(selectedLandTypes);
        const planted: number[] = [...new Set((Array.isArray(plantedLands) ? plantedLands : []).map((v: any) => d.toNum(v)).filter(Boolean))];

        if (selectedLandTypes.length === 0) {
            d.log('施肥', `${reasonLabel}：未勾选施肥范围，跳过本轮施肥`, { module: 'farm', event: eventName, result: 'skip', reason, scope: 'none' });
            return { normal: 0, organic: 0 };
        }
        if (fertilizerConfig === 'none') {
            d.log('施肥', `${reasonLabel}：当前施肥策略为不施肥，跳过`, { module: 'farm', event: eventName, result: 'skip', reason, type: 'none' });
            return { normal: 0, organic: 0 };
        }
        if (planted.length === 0 && fertilizerConfig !== 'organic' && fertilizerConfig !== 'both' && fertilizerConfig !== 'smart') {
            d.log('施肥', `${reasonLabel}：没有可施肥地块，跳过`, { module: 'farm', event: eventName, result: 'skip', reason, count: 0 });
            return { normal: 0, organic: 0 };
        }

        let latestLands: any[] = [];
        const landTypeById = new Map<number, string>();
        try {
            const latest = await d.getAllLands();
            latestLands = Array.isArray(latest && latest.lands) ? latest.lands : [];
            for (const land of latestLands) {
                if (!land) continue;
                const landId = d.toNum(land.id);
                if (landId) landTypeById.set(landId, d.landAnalysis.getLandTypeByLevel(land.level));
            }
        } catch (e: any) {
            d.logWarn('施肥', `${reasonLabel}：获取土地信息失败，按已知地块继续 ${e.message}`, { module: 'farm', event: eventName, result: 'error', reason });
            if (options.propagateErrors) throw e;
        }

        const isAllLandTypesSelected = selectedLandTypes.length === d.landAnalysis.ALL_FERTILIZER_LAND_TYPES.length;
        if (landTypeById.size === 0 && !isAllLandTypesSelected) {
            d.logWarn('施肥', `${reasonLabel}：无法确认土地类型，已跳过本轮施肥`, { module: 'farm', event: eventName, result: 'skip', reason, landTypes: selectedLandTypes });
            return { normal: 0, organic: 0 };
        }

        let normalTargets = planted;
        if (landTypeById.size > 0) normalTargets = d.landAnalysis.filterLandIdsByTypes(planted, landTypeById, selectedLandTypes);
        if (latestLands.length > 0 && normalTargets.length > 0) {
            const filtered = d.landAnalysis.filterLandIdsForNormalFertilizer(normalTargets, latestLands);
            if (filtered.length !== normalTargets.length) {
                d.log('施肥', `${reasonLabel}：按普通肥剩余次数筛掉 ${normalTargets.length - filtered.length} 块（还可施 ${filtered.length} 块）`, {
                    module: 'farm', event: eventName, result: 'skip', reason, type: 'normal', count: filtered.length, skipped: normalTargets.length - filtered.length,
                });
            }
            normalTargets = filtered;
        }

        let fertilizedNormal = 0;
        let fertilizedOrganic = 0;
        if (!skipNormal && ['normal', 'both', 'smart'].includes(fertilizerConfig)) {
            if (normalTargets.length === 0) {
                d.log('施肥', `${reasonLabel}：普通化肥目标为空（传入 ${planted.length} 块，范围: ${selectedLandTypeNames.join('、')}），跳过普通施肥`, {
                    module: 'farm', event: eventName, result: 'skip', reason, type: 'normal', count: 0, landTypes: selectedLandTypes,
                });
            } else {
                fertilizedNormal = await fertilize(normalTargets, 1011, options.propagateErrors);
                if (fertilizedNormal > 0) {
                    d.log('施肥', `${reasonLabel}：已为${fertilizedNormal}/${normalTargets.length} 块地施普通化肥（范围: ${selectedLandTypeNames.join('、')}）`, {
                        module: 'farm', event: eventName, result: 'ok', reason, type: 'normal', count: fertilizedNormal, landTypes: selectedLandTypes,
                    });
                    d.recordOperation('fertilize', fertilizedNormal);
                } else {
                    d.log('施肥', `${reasonLabel}：普通化肥施肥 0/${normalTargets.length} 块（可能化肥不足或地块不可施）`, {
                        module: 'farm', event: eventName, result: 'skip', reason, type: 'normal', count: 0, landTypes: selectedLandTypes,
                    });
                }
            }
        }
        if (fertilizerConfig === 'organic' || fertilizerConfig === 'both') {
            let organicTargets = planted;
            if (latestLands.length > 0) organicTargets = d.landAnalysis.getOrganicFertilizerTargetsFromLands(latestLands);
            if (reason === 'multi_season' && planted.length > 0) {
                const plantedSet = new Set(planted);
                organicTargets = organicTargets.filter(id => plantedSet.has(id));
            }
            if (landTypeById.size > 0) organicTargets = d.landAnalysis.filterLandIdsByTypes(organicTargets, landTypeById, selectedLandTypes);
            fertilizedOrganic = await fertilizeOrganicLoop(organicTargets, options.propagateErrors);
            if (fertilizedOrganic > 0) {
                d.log('施肥', `${reasonLabel}：有机化肥循环施肥完成，共施 ${fertilizedOrganic} 次（范围: ${selectedLandTypeNames.join('、')}）`, {
                    module: 'farm', event: eventName, result: 'ok', reason, type: 'organic', count: fertilizedOrganic, landTypes: selectedLandTypes,
                });
                d.recordOperation('fertilize', fertilizedOrganic);
            }
        } else if (fertilizerConfig === 'smart') {
            try {
                const snapshot = normalTargets.length === 0 && latestLands.length > 0 ? latestLands : undefined;
                fertilizedOrganic = await d.runRipeningFertilizer(automation, snapshot, options.propagateErrors);
            } catch (e: any) {
                d.logWarn('施肥', `临熟催熟失败: ${e.message}`);
                if (options.propagateErrors) throw e;
            }
        }
        return { normal: fertilizedNormal, organic: fertilizedOrganic };
    }

    async fertilizeOwnLand(landIdInput: unknown, fertilizerTypeInput: unknown): Promise<any> {
        const d = this.dependencies;
        const landId = d.toNum(landIdInput);
        if (!landId || landId <= 0) throw new Error('地块编号无效');
        const fertilizerType = String(fertilizerTypeInput || '').trim().toLowerCase();
        if (fertilizerType !== 'normal' && fertilizerType !== 'organic') throw new Error('化肥类型必须是 normal 或 organic');
        const fertilizerId = fertilizerType === 'organic' ? 1012 : 1011;
        const typeName = fertilizerType === 'organic' ? '有机化肥' : '普通化肥';
        let reply: any;
        try {
            reply = await d.fertilizeOne(landId, fertilizerId);
        } catch (error: any) {
            const rawMessage = String(error?.message || '').trim();
            const protocolCode = /^(?:[\w-]+\.)+[\w-]+/.test(rawMessage) && /\bcode=\d+(?:\s|$)/.test(rawMessage);
            if (error?.name === 'GatewayError' || typeof error?.errorMessage === 'string' || typeof error?.error_message === 'string' || protocolCode) throw error;
            throw new Error(rawMessage || `${typeName}使用失败`);
        }
        const replyLands = Array.isArray(reply && reply.land) ? reply.land : [];
        const updatedRaw = replyLands.find((land: any) => d.toNum(land?.id) === landId) || replyLands[0] || null;
        const nowSec = d.getServerTimeSec();
        const landsMap = updatedRaw ? d.landAnalysis.buildLandMap([updatedRaw]) : new Map();
        const updatedLand = updatedRaw ? d.landAnalysis.buildLandDetail(updatedRaw, { friendMode: false, landsMap, nowSec }) : null;
        const fertilizerRemainingSec = d.toNum(reply?.fertilizer?.count);
        d.recordOperation('fertilize', 1);
        d.log('施肥', `手动施肥：第 ${landId} 块地已施${typeName}`, {
            module: 'farm', event: '手动施肥', result: 'ok', type: fertilizerType, landId, remainingSec: fertilizerRemainingSec,
        });
        return { landId, fertilizerType, fertilizerRemainingSec, updatedLand };
    }
}
