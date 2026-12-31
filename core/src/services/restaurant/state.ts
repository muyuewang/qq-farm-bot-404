export {};

const { currentRound, stopOnGatewayYield } = require('./round');
const { rpc, inScene, recordOfflineSettlement, getLastOfflineSettlement, resetOfflineSettlementCache } = require('./transport');
const model = require('./model');
const { getRestaurantCareerInfo } = require('../career');
const { getUserState } = require('../../utils/network');
const { logWarn } = require('../../utils/utils');
const { activeStudyTaskTargets, isBotAvatarUrl } = require('./study-targets');

async function optional(label: string, run: () => Promise<any>): Promise<{ ok: boolean, data?: any, error?: string }> {
    try {
        return { ok: true, data: await run() };
    } catch (cause: any) {
        if (currentRound() && stopOnGatewayYield(cause)) throw cause;
        logWarn('餐厅', `${label}读取失败：${cause?.message || cause}`, { module: 'restaurant', event: 'restaurant_read_failed', result: 'error' });
        return { ok: false, error: String(cause?.message || cause || '读取失败') };
    }
}

// Restaurant.profile 没有 cuisine_id，菜系只出现在菜谱进度回包里。worker 按账号隔离，模块级变量即每账号一份；
// null = 尚未成功读到，与读到 0（未选择菜系）区分，避免读取失败时误报「未选择」。
let knownCuisineId: number | null = null;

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
    const lastOfflineSettlement = mapped.offlineSettlement
        ? (typeof recordOfflineSettlement === 'function'
            ? (recordOfflineSettlement(raw?.offline_settlement) || (typeof getLastOfflineSettlement === 'function' ? getLastOfflineSettlement() : null))
            : { ...mapped.offlineSettlement, settledAtMs: Date.now() })
        : (typeof getLastOfflineSettlement === 'function' ? getLastOfflineSettlement() : null);

    const friends = model.mapFriends();
    const needRecipes = view === 'overview' || view === 'recipes' || (view === 'personal' && knownCuisineId === null);
    const needEmploy = view === 'work';
    // 自动召回后会直接读取 recipes 视图续偷，定向任务目标必须随快照一起刷新。
    const needTasks = view === 'overview' || view === 'personal' || view === 'recipes';
    const needStudy = view === 'overview' || view === 'recipes';
    const needBag = view === 'overview' || view === 'recipes' || view === 'personal' || view === 'decor' || view === 'mall' || view === 'warehouse';
    const needBuild = view === 'personal' || view === 'decor';
    const needMall = view === 'mall';
    const needActivities = view === 'activity' || view === 'opening' || view === 'battlePass';

    const recipeResult = needRecipes ? await optional('菜谱进度', () => rpc('recipeAll')) : { ok: true, data: null };
    const employResult = needEmploy ? await optional('员工概览', () => rpc('employOverview')) : { ok: true, data: null };
    const candidateResult = needEmploy ? await optional('人才市场', () => rpc('candidates')) : { ok: true, data: null };
    const recordsResult = needEmploy ? await optional('雇佣记录', () => rpc('records')) : { ok: true, data: null };
    const taskResult = needTasks ? await optional('餐厅任务', () => rpc('tasks', { global_scene_id: 3 })) : { ok: true, data: null };
    const studyResult = needStudy ? await optional('偷师进度', () => rpc('studyDispatches')) : { ok: true, data: null };
    const bagResult = needBag ? await optional('餐厅仓库', () => rpc('bag', { global_scene_id: 3 })) : { ok: true, data: null };
    const bag = bagResult.ok ? model.mapBag(bagResult.data, 3) : { capacity: 0, usedSlots: 0, items: [], virtualItems: [], allItems: [] };
    const mallBalances = new Map<number, number>();
    if (needMall) {
        for (const item of bag.allItems || []) {
            const itemId = model.num(item?.itemId ?? item?.id);
            if (itemId > 0) mallBalances.set(itemId, model.num(item?.count));
        }
    }
    const buildResult = needBuild ? await optional('装修仓库', () => rpc('buildInventory')) : { ok: true, data: null };
    const limitResult = needBuild ? await optional('装修上限', () => rpc('furnitureLimits')) : { ok: true, data: null };
    const learnersResult = view === 'personal' ? await optional('偷师收益', () => rpc('hostLearners')) : { ok: true, data: null };
    const careerResult = view === 'personal'
        ? await optional('餐厅生涯', () => getRestaurantCareerInfo(getUserState().gid))
        : { ok: true, data: null };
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
                const list = model.mapMallList(reply, profile.slotType, mallBalances);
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
    if (needRecipes && recipeResult.ok) knownCuisineId = recipesReply?.cuisineId || mapped.cuisineId || 0;
    const cuisineId = knownCuisineId || mapped.cuisineId || 0;

    const employReply = employResult.ok ? employResult.data : null;
    const employerState = employReply?.employer_state;
    const employeeState = employReply?.employee_state;
    const selfEmployment = (employeeState?.active || []).map(model.mapEmployment).filter(Boolean)[0] || null;
    const candidates = candidateResult.ok ? (candidateResult.data?.candidates || []).map(model.mapCandidate) : [];
    const tasks = taskResult.ok ? model.mapTasks(taskResult.data) : [];
    // GetStudyDispatches 是服务端权威的偷师主机列表：NPC 餐厅与已不在好友列表里的旧好友
    // 都只出现在这里。补进好友视图后，页面与自动偷师队列才能按官方 host_type 访问它们。
    const knownFriendGids = new Set<string>(friends.map((f: any) => String(f.gid)));
    for (const record of (studyResult.ok ? studyResult.data?.records || [] : [])) {
        const gid = model.str(record?.host_gid);
        if (!gid || knownFriendGids.has(gid)) continue;
        const hostType = model.num(record?.host_type);
        friends.push({
            gid,
            name: hostType > 0 ? `NPC 餐厅 ${gid}` : `好友 ${gid}`,
            avatarUrl: '',
            level: 0,
            closeFriendLevel: 0,
            virtual: true,
            ...(hostType > 0 ? { hostType } : {}),
        });
        knownFriendGids.add(gid);
    }
    const taskRobotGids = new Set<string>(activeStudyTaskTargets(tasks).map((target: any) => target.gid));
    for (const friend of friends) {
        if (taskRobotGids.has(String(friend.gid)) || isBotAvatarUrl(friend.avatarUrl)) friend.hostType = 1;
    }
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
        cuisineName: cuisineId ? model.cuisineName(cuisineId) : (knownCuisineId === null ? '—' : '未选择菜系'),
        decor: mapped.decor,
        stats: mapped.stats,
        layout: mapped.layout,
        expansion: mapped.expansion,
        businessForecast: mapped.businessForecast,
        offlineSettlement: mapped.offlineSettlement,
        lastOfflineSettlement,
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
                max: model.num(q.max),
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
        bag,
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
        career: careerResult.ok ? careerResult.data : null,
        careerError: careerResult.ok ? '' : careerResult.error,
        friends,
        refreshRequired: false,
    };
    return state;
}

async function ensureFriendsCached(): Promise<void> {
    try {
        const friendSvc = require('../friend');
        const cached = typeof friendSvc.getFriendsListCacheOnly === 'function'
            ? friendSvc.getFriendsListCacheOnly()
            : [];
        if (Array.isArray(cached) && cached.length > 0) return;
        if (typeof friendSvc.getFriendsList === 'function') {
            await friendSvc.getFriendsList(false);
        }
    } catch {
        // 好友列表预热失败不阻断餐厅快照读取
    }
}

async function getState(view: string = 'overview', deadline?: number): Promise<any> {
    await ensureFriendsCached();
    return inScene(() => readSnapshot(view), Number.isFinite(deadline) ? { deadline: Number(deadline) } : undefined);
}

/** 个人页餐厅生涯：直接调用官方 CareerInfoGet(scene=3) 实时接口。 */
async function getRestaurantCareerLive(): Promise<any> {
    return inScene(async () => {
        const gid = getUserState().gid;
        if (!gid) throw new Error('缺少角色 GID，无法读取餐厅生涯');
        return getRestaurantCareerInfo(gid);
    });
}

/** 餐厅仓库实时数量：合并 ItemService.GetBag(scene=3) 与全量 ItemService.Bag。 */
async function getRestaurantBagLive(): Promise<any> {
    return inScene(async () => {
        const bagReply = await rpc('bag', { global_scene_id: 3 });
        const amounts = new Map<number, number>();
        try {
            const full = await rpc('fullBag', {});
            const items = [
                ...(full?.item_bag?.items || []),
                ...(full?.physical_items || []),
                ...(full?.virtual_items || []),
            ];
            for (const item of items) {
                const id = model.num(item?.id ?? item?.item_id);
                const count = model.num(item?.count);
                if (id > 0 && count > 0) amounts.set(id, (amounts.get(id) || 0) + count);
            }
        } catch { /* 全量背包失败时退回餐厅仓库自身数量 */ }
        const mapped = model.mapBag(bagReply, 3, amounts);
        for (const item of mapped.allItems || []) {
            if (amounts.has(item.itemId)) item.realCount = amounts.get(item.itemId);
        }
        return {
            ...mapped,
            fetchedAt: Date.now(),
        };
    });
}

/** 餐厅每日任务 / 成长任务 / 活跃度礼包：官方 TaskService.TaskInfo(scene=3)。 */
async function getRestaurantTasksLive(): Promise<any> {
    return inScene(async () => {
        const reply = await rpc('tasks', { global_scene_id: 3 });
        const info = reply?.task_info || reply;
        const mapTask = (entry: any) => {
            const id = model.num(entry?.id ?? entry?.task_id);
            const desc = model.str(entry?.desc);
            const progress = model.num(entry?.progress);
            const target = model.num(entry?.total_progress ?? entry?.target);
            const isClaimed = !!entry?.is_claimed;
            const isUnlocked = !!entry?.is_unlocked;
            return {
                id,
                desc,
                params: Array.isArray(entry?.params)
                    ? entry.params.map((value: any) => model.str(value)).filter(Boolean)
                    : [],
                taskType: model.num(entry?.type),
                groupId: model.num(entry?.group),
                progress,
                totalProgress: target,
                isClaimed,
                isUnlocked,
                canClaim: isUnlocked && !isClaimed && target > 0 && progress >= target,
                rewards: model.mapItemChanges(entry?.rewards || []),
                activityRewards: model.mapItemChanges(entry?.activity_rewards || []),
            };
        };
        const allTasks = [
            ...(info?.growth_tasks || []),
            ...(info?.daily_tasks || []),
            ...(info?.tasks || []),
        ].map(mapTask).filter((t: any) => t.id > 0);
        const seen = new Set<number>();
        const uniqueTasks = allTasks.filter((t: any) => {
            if (seen.has(t.id)) return false;
            seen.add(t.id);
            return true;
        });
        // 官方 TaskInfo.tasks 同时包含每日(6xxxxx)与成长(5xxxxx)任务；按 ID 前缀归类，前缀无法区分时回退到任务类型。
        const isGrowth = (t: any) => String(t.id).startsWith('5') || (t.taskType === 7 && !String(t.id).startsWith('6'));
        const isDaily = (t: any) => String(t.id).startsWith('6') || (t.taskType === 8 && !String(t.id).startsWith('5'));
        const growthTasks = uniqueTasks.filter(isGrowth);
        const dailyTasks = uniqueTasks.filter((t: any) => isDaily(t) && !isGrowth(t));
        const otherTasks = uniqueTasks.filter((t: any) => !isGrowth(t) && !isDaily(t));
        const actives = (info?.actives || []).map((a: any) => ({
            type: model.num(a?.type),
            progress: model.num(a?.progress),
            rewards: (a?.rewards || []).map((r: any) => ({
                pointId: model.num(r?.point_id),
                needProgress: model.num(r?.need_progress),
                status: model.num(r?.status),
                rewards: model.mapItemChanges(r?.rewards || []),
            })),
        }));
        const now = new Date();
        const nextRefresh = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
        return {
            fetchedAt: Date.now(),
            nextRefreshAt: nextRefresh.getTime(),
            dailyTasks,
            growthTasks,
            otherTasks,
            actives,
            claimableCount: uniqueTasks.filter((t: any) => t.canClaim).length
                + actives.reduce((sum: number, a: any) => sum + a.rewards.filter((r: any) => Number(r.status) === 2).length, 0),
        };
    });
}

module.exports = { getState, readSnapshot, getRestaurantCareerLive, getRestaurantBagLive, getRestaurantTasksLive, resetOfflineSettlementCache };
