export {};

const { currentRound, stopOnGatewayYield } = require('./round');
const { rpc, inScene, recordOfflineSettlement, getLastOfflineSettlement, resetOfflineSettlementCache } = require('./transport');
const model = require('./model');
const { getRestaurantCareerInfo } = require('../career');
const { getUserState } = require('../../utils/network');
const { getServerTimeSec, logWarn } = require('../../utils/utils');
const { getPlaceholderInfo, loadPlaceholdersForGid, getAllStaffCountdownWatches, getStaffAutoStatus } = require('./auto-staff');
const { activeStudyTaskTargets, isBotAvatarUrl } = require('./study-targets');
const { getCachedRestaurantFriends, getRestaurantFriendRoster } = require('./friend-roster');
const { observeRestaurantBag } = require('../currency-ledger');
const { observeRestaurantProfile } = require('../stats');

const RESTAURANT_FEATURE_LOCKED_CODES = [1054347, 1054428] as const;
const RESTAURANT_FEATURE_LOCKED_CODE_SET = new Set<number>(RESTAURANT_FEATURE_LOCKED_CODES);
const RESTAURANT_OPTIONAL_LOCK_TTL_MS = 30 * 60 * 1000;
const optionalFeatureLocks = new Map<string, { code: number; lockedAt: number }>();

function resetRestaurantOptionalLocks(): void {
    optionalFeatureLocks.clear();
}

function extractFeatureLockedCode(cause: any): number {
    const direct = Number(cause?.code);
    if (Number.isSafeInteger(direct) && RESTAURANT_FEATURE_LOCKED_CODE_SET.has(direct)) return direct;
    const match = String(cause?.message || cause || '').match(/code=(\d+)/);
    const parsed = match ? Number(match[1]) : 0;
    return Number.isSafeInteger(parsed) && RESTAURANT_FEATURE_LOCKED_CODE_SET.has(parsed) ? parsed : 0;
}

interface OptionalResult {
    ok: boolean;
    data?: any;
    error?: string;
    locked?: boolean;
    lockedCode?: number;
}

async function optional(
    label: string,
    run: () => Promise<any>,
    options?: { lockKey?: string },
): Promise<OptionalResult> {
    const lockKey = options?.lockKey;
    if (lockKey) {
        const cached = optionalFeatureLocks.get(lockKey);
        if (cached && Date.now() - cached.lockedAt < RESTAURANT_OPTIONAL_LOCK_TTL_MS) {
            return { ok: false, locked: true, lockedCode: cached.code, error: '' };
        }
    }
    try {
        const data = await run();
        if (lockKey) optionalFeatureLocks.delete(lockKey);
        return { ok: true, data };
    } catch (cause: any) {
        if (currentRound() && stopOnGatewayYield(cause)) throw cause;
        const lockedCode = extractFeatureLockedCode(cause);
        if (lockedCode > 0) {
            if (lockKey) optionalFeatureLocks.set(lockKey, { code: lockedCode, lockedAt: Date.now() });
            return { ok: false, locked: true, lockedCode, error: '' };
        }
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
    observeRestaurantProfile(mapped.info.exp);
    const lastOfflineSettlement = mapped.offlineSettlement
        ? (typeof recordOfflineSettlement === 'function'
            ? (recordOfflineSettlement(raw?.offline_settlement) || (typeof getLastOfflineSettlement === 'function' ? getLastOfflineSettlement() : null))
            : { ...mapped.offlineSettlement, settledAtMs: Date.now() })
        : (typeof getLastOfflineSettlement === 'function' ? getLastOfflineSettlement() : null);

    const needRestaurantFriends = view === 'overview' || view === 'recipes' || view === 'personal'
        || view === 'friends' || view === 'warehouse' || view === 'decor';
    const restaurantFriendsResult = needRestaurantFriends
        ? await optional('餐厅好友列表', () => getRestaurantFriendRoster({ fresh: view === 'friends' }))
        : { ok: true, data: null };
    // 在线餐厅场景直接使用 global_scene_id=3 独立名单，不再混用农场好友；
    // 仅在无在线场景连接（如隔离单测直接调 readSnapshot）时允许空列表或已注入缓存兜底。
    const friends = restaurantFriendsResult.ok && Array.isArray(restaurantFriendsResult.data)
        ? restaurantFriendsResult.data
        : getCachedRestaurantFriends();
    const needRecipes = view === 'overview' || view === 'recipes' || (view === 'personal' && knownCuisineId === null);
    const needEmployOverview = view === 'overview' || view === 'work' || view === 'friends';
    const needCandidates = view === 'work' || view === 'friends';
    const needRecords = view === 'work';
    // 自动召回后会直接读取 recipes 视图续偷，定向任务目标必须随快照一起刷新。
    const needTasks = view === 'overview' || view === 'personal' || view === 'recipes';
    const needStudy = view === 'overview' || view === 'recipes' || view === 'friends';
    const needBag = view === 'overview' || view === 'recipes' || view === 'personal' || view === 'decor' || view === 'mall' || view === 'warehouse';
    const needBuild = view === 'personal' || view === 'decor';
    const needMall = view === 'mall';
    const needActivities = view === 'activity' || view === 'opening' || view === 'battlePass';

    const recipeResult = needRecipes ? await optional('菜谱进度', () => rpc('recipeAll')) : { ok: true, data: null };
    const employResult: OptionalResult = needEmployOverview
        ? await optional('员工概览', () => rpc('employOverview', {}, false, { expectedErrorCodes: RESTAURANT_FEATURE_LOCKED_CODES }), { lockKey: 'employOverview' })
        : { ok: true, data: null };
    const candidateResult: OptionalResult = needCandidates
        ? await optional('人才市场', () => rpc('candidates', {}, false, { expectedErrorCodes: RESTAURANT_FEATURE_LOCKED_CODES }), { lockKey: 'candidates' })
        : { ok: true, data: null };
    const recordsResult: OptionalResult = needRecords
        ? await optional('雇佣记录', () => rpc('records', {}, false, { expectedErrorCodes: RESTAURANT_FEATURE_LOCKED_CODES }), { lockKey: 'records' })
        : { ok: true, data: null };
    const taskResult = needTasks ? await optional('餐厅任务', () => rpc('tasks', { global_scene_id: 3 })) : { ok: true, data: null };
    const studyResult = needStudy ? await optional('偷师进度', () => rpc('studyDispatches')) : { ok: true, data: null };
    const bagResult = needBag ? await optional('餐厅仓库', () => rpc('bag', { global_scene_id: 3 })) : { ok: true, data: null };
    const bag = bagResult.ok ? model.mapBag(bagResult.data, 3) : { capacity: 0, usedSlots: 0, items: [], virtualItems: [], allItems: [] };
    if (bagResult.ok) observeRestaurantBag(String(process.env.FARM_ACCOUNT_ID || ''), bag.allItems || []);
    const mallBalances = new Map<number, number>();
    if (needMall) {
        for (const item of bag.allItems || []) {
            const itemId = model.num(item?.itemId ?? item?.id);
            if (itemId > 0) mallBalances.set(itemId, model.num(item?.count));
        }
    }
    const buildResult: OptionalResult = needBuild
        ? await optional('装修仓库', () => rpc('buildInventory', {}, false, { expectedErrorCodes: RESTAURANT_FEATURE_LOCKED_CODES }), { lockKey: 'buildInventory' })
        : { ok: true, data: null };
    const limitResult: OptionalResult = needBuild
        ? await optional('装修上限', () => rpc('furnitureLimits', {}, false, { expectedErrorCodes: RESTAURANT_FEATURE_LOCKED_CODES }), { lockKey: 'furnitureLimits' })
        : { ok: true, data: null };
    const decorRewardsResult: OptionalResult = needBuild
        ? await optional('装修等级门槛', () => rpc('decorRewards', {}, false, { expectedErrorCodes: RESTAURANT_FEATURE_LOCKED_CODES }), { lockKey: 'decorRewards' })
        : { ok: true, data: null };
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
    const dedupeEmployees = (list: any[]): any[] => {
        const byKey = new Map<string, any>();
        for (const emp of list) {
            if (!emp) continue;
            const empId = String(emp.employmentId || '').trim();
            const instId = String(emp.instanceId || '').trim();
            const uid = String(emp.person?.uid || '').trim();
            const key = empId && empId !== '0'
                ? `e:${empId}`
                : instId && instId !== '0'
                    ? `i:${instId}`
                    : (Number(emp.person?.source) === 2 && uid && uid !== '0')
                        ? `f:${uid}`
                        : `n:${Number(emp.staffCfgId || 0)}:${Number(emp.role || 0)}:${Number(emp.expireAt || 0)}`;
            const prev = byKey.get(key);
            if (!prev || (prev.expired && !emp.expired)) byKey.set(key, emp);
        }
        return Array.from(byKey.values());
    };
    const employStaffs = Array.isArray(employerState?.staffs)
        ? employerState.staffs.map(model.mapEmployee).filter(Boolean)
        : null;
    const employQuotas = Array.isArray(employerState?.quotas) ? employerState.quotas : [];
    const employExplicitlyEmpty = Boolean(
        employResult.ok
        && employStaffs
        && employStaffs.length === 0
        && employQuotas.length > 0
        && employQuotas.every((q: any) => model.num(q?.count) === 0),
    );
    const rawReconciledEmployees = employResult.ok && employStaffs && employStaffs.length > 0
        ? dedupeEmployees(employStaffs)
        : employExplicitlyEmpty
            ? []
            : dedupeEmployees(mapped.employees || []);
    const currentGid = String(getUserState()?.gid || '');
    const placeholders = loadPlaceholdersForGid(currentGid);
    const reconciledEmployees = rawReconciledEmployees.map((emp: any) => {
        const info = getPlaceholderInfo(emp, placeholders);
        return { ...emp, isPlaceholder: info.isPlaceholder, placeholderReason: info.placeholderReason || undefined };
    });
    const srvSec = Number(getServerTimeSec());
    const serverNowMs = Number.isFinite(srvSec) && srvSec > 0 ? srvSec * 1000 : Date.now();
    const selfEmployment = (employeeState?.active || []).map(model.mapEmployment).filter(Boolean)[0] || null;
    const candidates = candidateResult.ok ? (candidateResult.data?.candidates || []).map(model.mapCandidate) : [];
    const tasks = taskResult.ok ? model.mapTasks(taskResult.data) : [];
    // scene=3 独立好友列表已是主来源；这里仅对名单里缺失的 host_type > 0 NPC 餐厅做兜底补录，
    // 避免已删/非好友的历史派驻记录（host_type=0）污染好友视图与自动偷师队列。
    const knownFriendGids = new Set<string>(friends.map((f: any) => String(f.gid)));
    for (const record of (studyResult.ok ? studyResult.data?.records || [] : [])) {
        const gid = model.str(record?.host_gid);
        if (!gid || knownFriendGids.has(gid)) continue;
        const hostType = model.num(record?.host_type);
        if (hostType <= 0) continue;
        friends.push({
            gid,
            name: `NPC 餐厅 ${gid}`,
            avatarUrl: '',
            level: 0,
            closeFriendLevel: 0,
            restaurantLevel: 0,
            cuisineId: 0,
            restaurantName: '',
            trashCount: 0,
            canStudy: true,
            canMooch: false,
            canCleanTrash: false,
            hostType,
            virtual: true,
        });
        knownFriendGids.add(gid);
    }
    const taskRobotGids = new Set<string>(activeStudyTaskTargets(tasks).map((target: any) => target.gid));
    const candidateByGid = new Map<string, any>();
    if (view === 'friends') {
        for (const c of candidates) {
            const source = Number(c?.type ?? c?.person?.source);
            const gid = String(c?.person?.uid || '').trim();
            if (source === 2 && gid && gid !== '0') candidateByGid.set(gid, c);
        }
    }
    const myEmpByGid = new Map<string, any>();
    if (view === 'friends') {
        for (const emp of reconciledEmployees) {
            if (emp?.expired) continue;
            const gid = String(emp?.person?.uid || '').trim();
            if (gid && gid !== '0') myEmpByGid.set(gid, emp);
        }
    }
    const enrichedFriends = friends.map((rawFriend: any) => {
        const friend = { ...rawFriend };
        if (taskRobotGids.has(String(friend.gid)) || isBotAvatarUrl(friend.avatarUrl)) friend.hostType = 1;
        if (view !== 'friends' || Number(friend.hostType || 0) > 0) return friend;
        const gid = String(friend.gid || '').trim();
        const myEmp = myEmpByGid.get(gid);
        const cand = candidateByGid.get(gid);
        if (!myEmp && !cand) {
            friend.staffInfo = null;
            return friend;
        }
        if (myEmp) {
            const workingJob = Number(myEmp.role || 0);
            friend.staffInfo = {
                todayBuffs: (Array.isArray(cand?.buffs) && cand.buffs.length ? cand.buffs : myEmp.buffs) || [],
                state: 2,
                stateLabel: '本店打工中',
                canHire: false,
                isWorking: true,
                isResting: false,
                inMyShop: true,
                employerShopName: String(mapped.info.name || '本店'),
                workingJob,
                workingJobName: workingJob ? model.roleName(workingJob) : '',
                endAt: Number(myEmp.expireAt || 0),
                endAtMs: Number(myEmp.expireAtMs || 0),
                options: [],
            };
            return friend;
        }
        const rawState = Number(cand.state || 0);
        const options = Array.isArray(cand.options) ? cand.options : [];
        const workingJob = Number(cand.workingJob || cand.job || 0);
        const stateLabel = rawState === 1 ? '可招聘' : rawState === 2 ? '打工中' : rawState === 3 ? '休息中' : '—';
        friend.staffInfo = {
            todayBuffs: Array.isArray(cand.buffs) ? cand.buffs : [],
            state: rawState,
            stateLabel,
            canHire: rawState === 1 && options.length > 0,
            isWorking: rawState === 2,
            isResting: rawState === 3,
            inMyShop: false,
            employerShopName: String(cand.employerShop?.name || '').trim(),
            workingJob,
            workingJobName: workingJob ? model.roleName(workingJob) : '',
            endAt: Number(cand.availableUntil || 0),
            endAtMs: Number(cand.availableUntilMs || 0),
            options,
        };
        return friend;
    });
    const dispatches = studyResult.ok
        ? (studyResult.data?.records || []).filter((d: any) => model.num(d.dispatch_id) > 0).map((d: any) => model.mapStudyDispatch(d, friends))
        : [];
    const limits = limitResult.ok ? model.mapFurnitureLimits(limitResult.data) : [];
    const decorLevels = decorRewardsResult.ok ? model.mapDecorRewards(decorRewardsResult.data) : [];
    const hostLearners = learnersResult.ok ? model.mapHostLearners(learnersResult.data) : [];

    const state: any = {
        exists: true,
        view,
        fetchedAt: Date.now(),
        serverNowMs,
        staffCountdownWatches: getAllStaffCountdownWatches(currentGid),
        staffAutoStatus: getStaffAutoStatus(currentGid),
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
        employees: reconciledEmployees,
        slots: mapped.slots,
        orders: mapped.orders,
        recipes,
        recipesLoaded: needRecipes && recipeResult.ok,
        recipeError: recipeResult.ok ? '' : recipeResult.error,
        employLoaded: needEmployOverview && employResult.ok,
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
        candidateError: candidateResult.ok || candidateResult.locked ? '' : candidateResult.error,
        candidateLocked: Boolean(candidateResult.locked),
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
        build: buildResult.ok ? model.mapBuildInventory(buildResult.data, mapped.layout?.placements || []) : { owned: [], items: [], categories: ['全部', '基础设施', '摆件', '墙饰', '地毯'] },
        buildError: buildResult.ok || buildResult.locked ? '' : buildResult.error,
        buildLocked: Boolean(buildResult.locked),
        furnitureLimits: limits,
        decorLevels,
        hostLearners,
        hostTuition: learnersResult.ok ? model.mapHostTuition(learnersResult.data) : { earned: null, cap: null },
        hostLearnerError: learnersResult.ok ? '' : learnersResult.error,
        career: careerResult.ok ? careerResult.data : null,
        careerError: careerResult.ok ? '' : careerResult.error,
        friends: enrichedFriends,
        refreshRequired: false,
    };
    return state;
}

async function getState(view: string = 'overview', deadline?: number): Promise<any> {
    return inScene(() => readSnapshot(view), Number.isFinite(deadline) ? { deadline: Number(deadline) } : undefined);
}

/** 餐厅好友列表（global_scene_id=3）：优先返回场景 3 缓存，缺省或强制刷新时进餐厅场景实时同步。 */
async function getRestaurantFriendsLive(fresh = false): Promise<any> {
    if (!fresh) {
        const cached = getCachedRestaurantFriends();
        if (cached.length > 0) {
            return { friends: cached, fetchedAt: Date.now(), cached: true };
        }
    }
    const friends = await inScene(async () => (await getRestaurantFriendRoster({ fresh })) || []);
    return { friends, fetchedAt: Date.now(), cached: false };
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
        observeRestaurantBag(String(process.env.FARM_ACCOUNT_ID || ''), mapped.allItems || []);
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

let activitySummaryCache: { at: number; data: any } | null = null;

/** 通知调度用的轻量餐厅活动读取：只取开业大吉/爆单计划的起止时间，缓存 5 分钟。 */
async function getRestaurantActivitySummary(): Promise<any> {
    if (activitySummaryCache && Date.now() - activitySummaryCache.at < 30 * 60 * 1000) return activitySummaryCache.data;
    const data = await inScene(async () => {
        const reply = await rpc('activityList', { game_scene_id: 3 });
        return model.mapRestaurantActivities(reply);
    });
    activitySummaryCache = { at: Date.now(), data };
    return data;
}

module.exports = {
    getState,
    readSnapshot,
    getRestaurantFriendsLive,
    getRestaurantCareerLive,
    getRestaurantBagLive,
    getRestaurantTasksLive,
    getRestaurantActivitySummary,
    resetOfflineSettlementCache,
    resetRestaurantOptionalLocks,
    RESTAURANT_FEATURE_LOCKED_CODES,
    RESTAURANT_OPTIONAL_LOCK_TTL_MS,
};
