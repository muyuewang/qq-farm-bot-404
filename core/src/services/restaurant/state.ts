export {};

const { rpc, inScene } = require('./transport');
const model = require('./model');
const { logWarn } = require('../../utils/utils');

async function optional(label: string, run: () => Promise<any>): Promise<{ ok: boolean, data?: any, error?: string }> {
    try {
        return { ok: true, data: await run() };
    } catch (cause: any) {
        logWarn('餐厅', `${label}读取失败：${cause?.message || cause}`, { module: 'restaurant', event: 'restaurant_read_failed', result: 'error' });
        return { ok: false, error: String(cause?.message || cause || '读取失败') };
    }
}

async function readSnapshot(view: string = 'overview'): Promise<any> {
    let getReply: any;
    try {
        getReply = await rpc('get');
    } catch (cause: any) {
        const message = String(cause?.message || cause || '');
        if (message.includes('餐厅') && (message.includes('不存在') || message.includes('未创建') || message.includes('未开设'))) {
            return { exists: false, canCreate: true, view, fetchedAt: Date.now() };
        }
        throw cause;
    }
    const raw = getReply?.restaurant;
    const mapped = model.mapRestaurant(raw);
    if (!raw || !mapped.info.name) {
        return { exists: false, canCreate: true, view, fetchedAt: Date.now() };
    }

    const friends = model.mapFriends();
    const needRecipes = view === 'overview' || view === 'recipes';
    const needEmploy = view === 'work';
    const needTasks = view === 'overview' || view === 'personal';
    const needStudy = view === 'overview' || view === 'recipes';
    const needBag = view === 'overview' || view === 'recipes' || view === 'personal' || view === 'mall' || view === 'warehouse';
    const needBuild = view === 'personal';
    const needMall = view === 'mall';
    const needActivities = view === 'overview';

    const recipeResult = needRecipes ? await optional('菜谱进度', () => rpc('recipeAll')) : { ok: true, data: null };
    const employResult = needEmploy ? await optional('员工概览', () => rpc('employOverview')) : { ok: true, data: null };
    const candidateResult = needEmploy ? await optional('人才市场', () => rpc('candidates')) : { ok: true, data: null };
    const recordsResult = needEmploy ? await optional('雇佣记录', () => rpc('records')) : { ok: true, data: null };
    const taskResult = needTasks ? await optional('餐厅任务', () => rpc('tasks')) : { ok: true, data: null };
    const studyResult = needStudy ? await optional('偷师进度', () => rpc('studyDispatches')) : { ok: true, data: null };
    const bagResult = needBag ? await optional('餐厅仓库', () => rpc('bag', { global_scene_id: 3 })) : { ok: true, data: null };
    const buildResult = needBuild ? await optional('装修仓库', () => rpc('buildInventory')) : { ok: true, data: null };
    const limitResult = needBuild ? await optional('装修上限', () => rpc('furnitureLimits')) : { ok: true, data: null };
    const learnersResult = view === 'personal' ? await optional('偷师收益', () => rpc('hostLearners')) : { ok: true, data: null };
    const activityResult = needActivities ? await optional('餐厅活动', () => rpc('activityList', { game_scene_id: 3 })) : { ok: true, data: null };
    const activities = activityResult.ok ? model.mapRestaurantActivities(activityResult.data) : { opening: null, battlePass: null };
    const mallResult: any = needMall ? await optional('餐厅商城', async () => {
        let profilesReply: any = null;
        try {
            profilesReply = await rpc('mallProfiles', { global_scene_id: 3 });
        } catch { /* 旧版可只尝试餐厅固定两个商城页签 */ }
        const profiles = model.mapMallProfiles(profilesReply);
        const tabs: any[] = [];
        for (const profile of profiles) {
            const tab: any = { ...profile, products: [], refreshSec: 0, refreshAtMs: 0, error: '' };
            try {
                const reply = await rpc('mallList', {
                    slot_type: profile.slotType,
                    is_manual_open: true,
                    global_scene_id: 3,
                });
                const list = model.mapMallList(reply, profile.slotType);
                tab.products = list.products;
                tab.refreshSec = list.refreshSec;
                tab.refreshAtMs = list.refreshAtMs;
            } catch (cause: any) {
                tab.error = String(cause?.message || cause || '读取失败');
            }
            tabs.push(tab);
        }
        return { profiles, tabs };
    }) : { ok: true, data: null };

    const recipeOverview = recipeResult.ok ? model.mapRecipeOverview(recipeResult.data) : null;
    const recipesReply = recipeOverview;
    const recipes = recipesReply ? recipesReply.recipes : [];
    const cuisineId = recipesReply?.cuisineId || mapped.cuisineId || 0;

    const employReply = employResult.ok ? employResult.data : null;
    const employerState = employReply?.employer_state;
    const employeeState = employReply?.employee_state;
    const selfEmployment = (employeeState?.active || []).map(model.mapEmployment).filter(Boolean)[0] || null;
    const candidates = candidateResult.ok ? (candidateResult.data?.candidates || []).map(model.mapCandidate) : [];
    const tasks = taskResult.ok ? model.mapTasks(taskResult.data) : [];
    const dispatches = studyResult.ok
        ? (studyResult.data?.records || []).filter((d: any) => model.num(d.dispatch_id) > 0).map((d: any) => model.mapStudyDispatch(d, friends))
        : [];
    const limits = limitResult.ok ? model.mapFurnitureLimits(limitResult.data) : [];
    const hostLearners = learnersResult.ok ? model.mapHostLearners(learnersResult.data) : [];

    const state: any = {
        exists: true,
        view,
        fetchedAt: Date.now(),
        info: mapped.info,
        cuisineId,
        cuisineName: cuisineId ? model.cuisineName(cuisineId) : '未选择菜系',
        decor: mapped.decor,
        stats: mapped.stats,
        layout: mapped.layout,
        expansion: mapped.expansion,
        businessForecast: mapped.businessForecast,
        learners: mapped.learners,
        social: mapped.social,
        employees: mapped.employees,
        slots: mapped.slots,
        orders: mapped.orders,
        recipes,
        recipeError: recipeResult.ok ? '' : recipeResult.error,
        employ: {
            capacity: model.num(employerState?.max_staffs),
            slots: (employerState?.quotas || []).map((q: any) => ({
                role: model.num(q.job),
                roleName: model.roleName(q.job),
                count: model.num(q.count),
                max: model.num(q.max) || model.num(q.count),
                field3: model.num(q.max),
            })),
            selfJob: selfEmployment,
            hireState: model.num(employeeState?.hire_state),
            todayBuffs: model.mapBuffs(employeeState?.today_buffs),
            activeBuffs: model.mapBuffs(employReply?.active_buffs),
            records: recordsResult.ok ? model.mapEmploymentRecords(recordsResult.data) : [],
            pendingRewards: recordsResult.ok ? model.mapItemChanges(recordsResult.data?.pending_rewards || []) : [],
            field1: model.num(selfEmployment?.status),
        },
        candidates,
        candidateError: candidateResult.ok ? '' : candidateResult.error,
        tasks,
        taskError: taskResult.ok ? '' : taskResult.error,
        studyDispatches: dispatches,
        studyError: studyResult.ok ? '' : studyResult.error,
        bag: bagResult.ok ? model.mapBag(bagResult.data, 3) : { capacity: 0, usedSlots: 0, items: [] },
        bagError: bagResult.ok ? '' : bagResult.error,
        mall: mallResult.ok && mallResult.data
            ? { profiles: mallResult.data.profiles || [], tabs: mallResult.data.tabs || [], error: '' }
            : { profiles: [], tabs: [], error: mallResult.ok ? '' : mallResult.error },
        opening: activities.opening || null,
        battlePass: activities.battlePass || null,
        activityError: activityResult.ok ? '' : activityResult.error,
        build: buildResult.ok ? model.mapBuildInventory(buildResult.data) : { owned: [], items: [], categories: ['全部', '基础设施', '摆件', '墙饰', '地毯'] },
        buildError: buildResult.ok ? '' : buildResult.error,
        furnitureLimits: limits,
        hostLearners,
        hostTuition: learnersResult.ok ? model.mapHostTuition(learnersResult.data) : { earned: null, cap: null },
        hostLearnerError: learnersResult.ok ? '' : learnersResult.error,
        friends,
        refreshRequired: false,
    };
    return state;
}

async function getState(view: string = 'overview', deadline = Date.now() + 30000): Promise<any> {
    return inScene(() => readSnapshot(view), { deadline });
}

module.exports = { getState, readSnapshot };
