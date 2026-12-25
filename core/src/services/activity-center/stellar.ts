import constellationCatalog from '../../activity-data/constellation-2026072701.json';
import solarCalendar from '../../activity-data/solar-calendar.json';
import { applySolarTermV2State, buildSolarTermV2Index } from './solar-term-state';
import { buildSolarQuizView, normalizeSolarAnswerInput, pickSolarQuizTargets } from './solar-term-quiz';
export {};
const { buildLedgerAttribution } = require('../../utils/ledger-attribution');

type Int64Like = any;

/**
 * 节令名称、题目、答案都不在协议里：SolarTermInfo 虽然定义了 bytes name = 6，
 * 但官方回包实际不填充该字段，靠它取名字整页只会退化成「节令 406」。
 * 名称的唯一真源是从客户端缓存导出的 core/src/activity-data/solar-calendar.json。
 */
const SOLAR_TERM_NAMES: Map<number, string> = new Map(
    ((solarCalendar as any)?.events || []).map((event: any) => [Number(event.id), String(event.name || '')]),
);

interface ConstellationStateIdentity {
    seasonId: string;
    activityId: string;
    catalogVersion: number;
}

function createStellarActivityService(deps: any) {
    const {
        types,
        sendMsgAsync,
        GatewayError,
        getBag,
        getServerTimeSec,
        mergeConstellationStates,
        stateRecordKey,
        loadConstellationState,
        persistConstellationState,
        stateFromDynamicNodes,
        stateWithNoClaimableDay,
        int64String,
        int64Number,
        compareInt64,
        bytesToText,
        textContent,
        parseJsonText,
        activityDto,
        itemDto,
        businessError,
        positiveDecimal,
        readBagBalances,
        settleRequest,
        settledValue,
        settledError,
        serializeMutation,
        getActivityCenterSnapshot,
    } = deps;

    const SHOP_ACTIVITY_TYPE = '3';
    const CONSTELLATION_ACTIVITY_TYPE = '13';
    const EXCHANGE_SHOP_OPERATE_TYPE = 1;
    const QUERY_SHOP_OPERATE_TYPE = 7;
    const LIGHT_CONSTELLATION_OPERATE_TYPE = 21;
    const SECONDS_PER_DAY = 86400;
    const BEIJING_UTC_OFFSET_SECONDS = 8 * 60 * 60;
    const lastConstellationState = new Map<string, any>();
    const lastConstellationDynamicState = new Map<string, any>();

    function constellationDayFromBeijingMidnight(startTimeSec: number, serverTimeSec: number): number | null {
        if (startTimeSec <= 0 || serverTimeSec < startTimeSec) return null;
        const startDateIndex = Math.floor((startTimeSec + BEIJING_UTC_OFFSET_SECONDS) / SECONDS_PER_DAY);
        const serverDateIndex = Math.floor((serverTimeSec + BEIJING_UTC_OFFSET_SECONDS) / SECONDS_PER_DAY);
        return serverDateIndex - startDateIndex + 1;
    }

    function passDto(pass: any) {
        if (!pass) return null;
        const currentLevel = int64String(pass.current_level ?? pass.field_2);
        const progress = int64String(pass.current_progress ?? pass.field_4);
        const progressMax = int64String(pass.progress_target ?? pass.field_5);
        const claimedThroughLevel = int64String(pass.claimed_through_level ?? pass.field_9);
        const nodes = (Array.isArray(pass.nodes) ? pass.nodes : []).map((node: any) => {
            const level = int64String(node.node_id);
            const claimed = level !== '0' && compareInt64(level, claimedThroughLevel) <= 0;
            const locked = level === '0' || compareInt64(level, currentLevel) > 0;
            return {
                id: level,
                level,
                keyLevel: !!(node.is_key_level ?? node.field_4),
                locked,
                claimed,
                claimable: !locked && !claimed,
                current: level !== '0' && compareInt64(level, currentLevel) === 0,
                rewards: (Array.isArray(node.rewards) ? node.rewards : []).map(itemDto),
            };
        });
        return {
            activityId: int64String(pass.activity_id),
            title: bytesToText(pass.title),
            level: currentLevel,
            progress,
            progressMax,
            claimedThroughLevel,
            nodeCount: int64String(pass.node_count),
            field11Code: int64String(pass.field_11),
            field13Code: int64String(pass.field_13),
            field18Code: int64String(pass.field_18),
            field14Items: (Array.isArray(pass.field_14) ? pass.field_14 : []).map(itemDto),
            rules: textContent(pass.rules_json),
            nodes,
        };
    }

    function solarTermDto(term: any, v2Event: any = null) {
        if (!term) return null;
        const statusCode = int64String(term.status);
        const id = int64String(term.term_id);
        // 答题是 V2 日历才有的内容：题目、选项、今天是否还能答都在那边。
        // 这里只下发用户自己判断所需的字段，题库答案（answerIndex）不出后端。
        const quiz = v2Event ? buildSolarQuizView(v2Event) : null;
        return {
            id,
            // 配置表是权威名称，协议 name 只作补充：官方回包该字段为空，不能反过来等它。
            name: SOLAR_TERM_NAMES.get(Number(id)) || bytesToText(term.name) || '',
            statusCode,
            canClaim: statusCode === '2',
            // V1 的 status 只有一个已确证取值（2 = 可领取），「已领取」需要 V2 的 direct_claimed 校准；
            // 取不到 V2 时保持 false，绝不用时间或猜测补出来。
            claimed: false,
            stateSource: 'protocol-v1' as const,
            startTime: int64String(term.begin_time),
            endTime: int64String(term.end_time),
            rewards: (Array.isArray(term.rewards) ? term.rewards : []).map(itemDto),
            quiz: quiz || null,
            quizRewards: quiz && Array.isArray(v2Event?.questionRewards)
                ? v2Event.questionRewards.map(itemDto)
                : [],
        };
    }

    function rawConstellationNode(node: any) {
        return {
            id: int64String(node?.node_id),
            field2: !!node?.field_2,
            field3: !!node?.field_3,
            field4: !!node?.field_4,
            rewards: (Array.isArray(node?.rewards) ? node.rewards : []).map(itemDto),
        };
    }

    function rawConstellationGroup(group: any) {
        return {
            id: int64String(group?.group_id),
            field2: !!group?.field_2,
            name: bytesToText(group?.name),
            links: parseJsonText(group?.links),
            config: parseJsonText(group?.config_json),
        };
    }

    function constellationStateIdentity(seasonReply: any, activity: any): ConstellationStateIdentity {
        return {
            seasonId: int64String(seasonReply?.season_info?.season_id),
            activityId: int64String(activity?.activity_id ?? activity?.id),
            catalogVersion: Number(constellationCatalog.catalogVersion) || 0,
        };
    }

    function loadMergedConstellationState(seasonReply: any, activity: any): any {
        const identity = constellationStateIdentity(seasonReply, activity);
        const memoryState = lastConstellationState.get(stateRecordKey(identity));
        return mergeConstellationStates(identity, loadConstellationState(identity), memoryState);
    }

    function constellationDto(activity: any, serverTimeValue: Int64Like, data?: any, confirmedState?: any) {
        const activityId = int64String(activity?.activity_id ?? activity?.id);
        const catalogSupported = activityId === String(constellationCatalog.activityId);
        const startTime = int64String(activity?.begin_time ?? activity?.startTime);
        const endTime = int64String(activity?.end_time ?? activity?.endTime);
        const serverTime = int64String(serverTimeValue);
        const activityMetadata = activityDto(activity);
    
        if (!catalogSupported) {
            return {
                activityId,
                typeCode: int64String(activity?.type ?? activity?.typeCode),
                displayName: activityMetadata.name,
                serverName: activityMetadata.name,
                startTime,
                endTime,
                serverTime,
                catalogVersion: null,
                catalogStatus: 'unsupported' as const,
                rules: null,
                currentDay: null,
                groups: [],
            };
        }
    
        const start = int64Number(startTime);
        const server = int64Number(serverTime);
        const calculatedDay = constellationDayFromBeijingMidnight(start, server);
        const currentDay = calculatedDay == null ? null : Math.max(1, Math.min(28, calculatedDay));
        const nodes = Array.isArray(data?.nodes) ? data.nodes : [];
        const dynamicNodes = new Map<string, any>(nodes.map((node: any) => [int64String(node?.node_id), node]));
        const dynamicGroups = new Map<string, any>((Array.isArray(data?.groups) ? data.groups : [])
            .map((group: any) => [int64String(group?.group_id), group]));
        const confirmedOpenedNodeIds = new Set<string>(confirmedState?.confirmedOpenedNodeIds || []);
        const confirmedLitNodeIds = new Set<string>(confirmedState?.confirmedLitNodeIds || []);
        const noClaimableDays = confirmedState?.noClaimableDays || {};
    
        const groups = constellationCatalog.groups.map(group => {
            const id = String(group.id);
            const nodeId = String(group.nodeId);
            const dynamicNode = dynamicNodes.get(nodeId);
            const dynamicGroup = dynamicGroups.get(id);
            const confirmedOpened = confirmedOpenedNodeIds.has(nodeId);
            const confirmedLit = confirmedLitNodeIds.has(nodeId);
            const dynamicOpened = dynamicNode?.field_2 === true;
            const dynamicLit = dynamicNode?.field_3 === true;
            const dynamicLightable = dynamicOpened && dynamicNode?.field_3 === false;
            const noClaimable = currentDay === group.order && !!noClaimableDays[String(group.order)];
            let opened: boolean | null;
            let lit: boolean | null;
            let stateKnown: boolean;
            let visualState: 'lit' | 'lightable' | 'locked' | 'unknown' | 'claimableUnknown';
            let claimStatus: 'confirmed-no-claimable' | null = null;
            let statusSource: 'persisted' | 'authoritative' | 'server-rejection' | 'schedule';
    
            // field_2=已开放，field_3=已点亮；field_4 不参与状态判定。
            if (confirmedLit || dynamicLit || noClaimable) {
                opened = true;
                lit = true;
                stateKnown = true;
                visualState = 'lit';
                claimStatus = noClaimable ? 'confirmed-no-claimable' : null;
                statusSource = noClaimable ? 'server-rejection' : confirmedLit ? 'persisted' : 'authoritative';
            } else if (dynamicLightable) {
                opened = true;
                lit = false;
                stateKnown = true;
                visualState = 'lightable';
                statusSource = 'authoritative';
            } else if (currentDay != null && group.order > currentDay) {
                opened = false;
                lit = false;
                stateKnown = false;
                visualState = 'locked';
                statusSource = 'schedule';
            } else if (currentDay != null && group.order === currentDay) {
                opened = confirmedOpened || dynamicOpened ? true : null;
                lit = null;
                stateKnown = false;
                visualState = 'claimableUnknown';
                statusSource = confirmedOpened ? 'persisted' : dynamicOpened ? 'authoritative' : 'schedule';
            } else {
                opened = confirmedOpened || dynamicOpened ? true : null;
                lit = null;
                stateKnown = false;
                visualState = 'unknown';
                statusSource = confirmedOpened ? 'persisted' : dynamicOpened ? 'authoritative' : 'schedule';
            }
    
            return {
                id,
                nodeId,
                name: group.name,
                category: group.category,
                explain: group.explain,
                order: group.order,
                chartIndex: group.links.chartIndex,
                rewards: group.rewards.map(itemDto),
                linksRaw: group.linksRaw,
                nodeIds: group.links.nodeIds.map(String),
                visualState,
                opened,
                lit,
                stateKnown,
                claimStatus,
                statusSource,
                ...(dynamicNode || dynamicGroup ? {
                    raw: {
                        node: dynamicNode ? rawConstellationNode(dynamicNode) : null,
                        group: dynamicGroup ? rawConstellationGroup(dynamicGroup) : null,
                    },
                } : {}),
            };
        });
    
        return {
            activityId,
            typeCode: CONSTELLATION_ACTIVITY_TYPE,
            displayName: constellationCatalog.displayName,
            serverName: activityMetadata.name || constellationCatalog.serverName,
            startTime,
            endTime,
            serverTime,
            catalogVersion: constellationCatalog.catalogVersion,
            catalogStatus: 'supported' as const,
            rules: constellationCatalog.rules,
            currentDay,
            groups,
            ...(data ? {
                raw: {
                    field1Code: int64String(data.field_1),
                    field2Code: int64String(data.field_2),
                    field3Code: int64String(data.field_3),
                },
            } : {}),
        };
    }

    async function querySeason(): Promise<any> {
        const body = Buffer.from(types.GetSeasonInfoRequest.encode(types.GetSeasonInfoRequest.create({})).finish());
        const { body: replyBody } = await sendMsgAsync('gamepb.seasonpb.SeasonService', 'GetSeasonInfo', body);
        return types.GetSeasonInfoReply.decode(replyBody);
    }

    async function querySolarTerms(): Promise<any> {
        const body = Buffer.from(types.GetSolarTermsRequest.encode(types.GetSolarTermsRequest.create({})).finish());
        const { body: replyBody } = await sendMsgAsync('gamepb.solartermspb.SolarTermsService', 'GetSolarTerms', body);
        return types.GetSolarTermsReply.decode(replyBody);
    }

    function findSeasonActivity(seasonReply: any, typeCode: string): any | null {
        const activities = Array.isArray(seasonReply?.season_info?.activities) ? seasonReply.season_info.activities : [];
        return activities.find((activity: any) => int64String(activity?.type) === typeCode) || null;
    }

    function normalizeSeason(reply: any) {
        const season = reply?.season_info;
        if (!season) throw new Error('当前赛季数据为空');
        const rawActivities = Array.isArray(season.activities) ? season.activities : [];
        const constellationActivity = findSeasonActivity(reply, CONSTELLATION_ACTIVITY_TYPE);
        const shopActivity = findSeasonActivity(reply, SHOP_ACTIVITY_TYPE);
        return {
            id: int64String(season.season_id),
            title: bytesToText(season.name),
            statusCode: int64String(season.status),
            field4Code: int64String(season.field_4),
            startTime: int64String(season.begin_time),
            endTime: int64String(season.end_time),
            serverTime: int64String(season.server_time),
            activities: rawActivities.map(activityDto),
            constellationActivity: constellationActivity ? activityDto(constellationActivity) : null,
            shopActivity: shopActivity ? activityDto(shopActivity) : null,
            pass: passDto(season.pass),
        };
    }

    /**
     * 读取 V2 节令日历，按节令 id 建索引。
     * 读不到（未登录、版本不支持、网络失败）返回 null，调用方退回 V1 原判，不阻塞面板加载。
     */
    async function queryV2SolarTermEvents(): Promise<Map<number, any> | null> {
        try {
            const { getSolarCalendar } = require('../solar-calendar');
            const calendar = await getSolarCalendar();
            const events = Array.isArray(calendar?.events) ? calendar.events : [];
            return new Map(events
                .filter((event: any) => Number(event?.id) > 0)
                .map((event: any) => [Number(event.id), event]));
        } catch {
            return null;
        }
    }

    /** V2 事件表 → 领取状态表；同一份日历只读一次，答题与领取共用。 */
    async function queryV2SolarTermStates(): Promise<Map<number, { canClaim: boolean; claimed: boolean }> | null> {
        const events = await queryV2SolarTermEvents();
        return events ? buildSolarTermV2Index(Array.from(events.values())) : null;
    }

    function normalizeSolarTerms(reply: any, v2Events: Map<number, any> | null = null) {
        const serverTime = int64Number(reply?.server_time);
        const v2States = v2Events ? buildSolarTermV2Index(Array.from(v2Events.values())) : null;
        const terms = (Array.isArray(reply?.terms) ? reply.terms : [])
            .map((term: any) => solarTermDto(term, v2Events?.get(Number(int64String(term?.term_id))) || null))
            .filter(Boolean)
            .map((term: any) => applySolarTermV2State(term, v2States));
        const currentTerm = terms.find((term: any) => {
            const start = Number(term.startTime);
            const end = Number(term.endTime);
            return serverTime > 0 && start <= serverTime && serverTime <= end;
        }) || null;
        const configs = Array.isArray(reply?.configs) ? reply.configs : [];
        return {
            serverTime: int64String(reply?.server_time),
            currentTermId: currentTerm?.id || null,
            terms,
            currentConfig: reply?.current_config ? {
                id: int64String(reply.current_config.config_id),
                activityId: int64String(reply.current_config.activity_id),
                rules: textContent(reply.current_config.rules_json),
                field4: parseJsonText(reply.current_config.field_4),
            } : null,
            configs: configs.map((config: any) => ({
                id: int64String(config.config_id),
                activityId: int64String(config.activity_id),
                rules: textContent(config.rules_json),
                field4: parseJsonText(config.field_4),
            })),
        };
    }

    function isExplicitlyUnavailableShopStatus(_statusCode: string): boolean {
        // status=100 已在成功兑换后的目录中出现，不能视为售罄或禁用。
        // 尚无状态值被协议或抓包明确证实为禁用，因此目录存在且成本有效时交由服务端最终校验。
        return false;
    }

    function firstShopItem(value: any): any {
        if (Array.isArray(value)) return value[0] || null;
        return value || null;
    }

    function normalizeShopFromReply(seasonReply: any, shopActivity: any, reply: any, balances: Map<string, string> | null) {
        const goods = Array.isArray(reply.data?.catalog?.goods) ? reply.data.catalog.goods : [];
        const currencyIds: string[] = Array.from(new Set<string>(goods
            .map((entry: any) => int64String(firstShopItem(entry?.cost)?.item_id))
            .filter((id: string) => id !== '0')));
        const balanceKnown = balances !== null;
        const activityId = int64String(reply.activity_id);
        const goodsDtos = goods.map((entry: any) => {
            const statusCode = int64String(entry.status);
            const costEntry = firstShopItem(entry?.cost);
            const itemEntry = firstShopItem(entry?.item);
            const costId = int64String(costEntry?.item_id);
            const costCount = int64String(costEntry?.count);
            const costValid = costId !== '0' && BigInt(costCount) > 0n;
            const exchangeable = costValid && !isExplicitlyUnavailableShopStatus(statusCode);
            const balance = balanceKnown ? BigInt(balances!.get(costId) || '0') : 0n;
            const maxExchangeCount = exchangeable && balanceKnown
                ? (balance / BigInt(costCount)).toString()
                : '0';
            return {
                id: int64String(entry.goods_id),
                activityId,
                name: bytesToText(entry.name),
                category: bytesToText(entry.category),
                desc: bytesToText(entry.desc),
                item: itemDto(itemEntry),
                items: (Array.isArray(entry.item) ? entry.item : [entry.item]).filter(Boolean).map(itemDto),
                cost: itemDto(costEntry),
                costs: (Array.isArray(entry.cost) ? entry.cost : [entry.cost]).filter(Boolean).map(itemDto),
                sortOrder: int64String(entry.sort_order),
                resource: parseJsonText(entry.resource_json),
                statusCode,
                purchasedCount: int64String(entry.owned),
                owned: Boolean(entry.blocked_by_ownership) || BigInt(int64String(entry.owned) || '0') > 0n,
                exchangeable,
                soldOut: false,
                balanceKnown,
                maxExchangeCount,
                maxExchangeCountKnown: balanceKnown,
                qualityCode: int64String(entry.field_10),
                field11Code: int64String(entry.field_11),
            };
        });
        const exchangeableCount = goodsDtos.filter((entry: any) => entry.exchangeable).length;
        const affordableCount = goodsDtos.filter((entry: any) => (
            entry.exchangeable && (!entry.maxExchangeCountKnown || BigInt(entry.maxExchangeCount) > 0n)
        )).length;
        return {
            activityId,
            name: bytesToText(reply.data?.activity?.name) || bytesToText(shopActivity.name),
            startTime: int64String(shopActivity.begin_time),
            endTime: int64String(shopActivity.end_time),
            serverTime: int64String(seasonReply?.season_info?.server_time),
            balanceKnown,
            currencies: currencyIds.map(id => ({
                ...itemDto({ item_id: id, count: balanceKnown ? balances!.get(id) || '0' : '0' }),
                balance: balanceKnown ? balances!.get(id) || '0' : null,
                balanceKnown,
            })),
            categories: Array.from(new Set(goods.map((entry: any) => bytesToText(entry.category)).filter(Boolean))),
            goods: goodsDtos,
            action: {
                supported: true,
                enabled: affordableCount > 0,
                available: affordableCount > 0,
                count: affordableCount,
                availabilityKnown: true,
                ...(exchangeableCount === 0
                    ? { reason: '当前目录没有明确可兑换的商品' }
                    : affordableCount === 0 ? { reason: '当前余额不足以兑换目录商品' } : {}),
            },
        };
    }

    async function queryShopCatalog(shopActivity: any): Promise<any> {
        const request = types.QueryActivityRequest.create({
            activity_id: shopActivity.activity_id,
            operate_type: QUERY_SHOP_OPERATE_TYPE,
        });
        const body = Buffer.from(types.QueryActivityRequest.encode(request).finish());
        const { body: replyBody } = await sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', body);
        const reply = types.ActivityOperateReply.decode(replyBody);
        if (int64String(reply.activity_id) !== int64String(shopActivity.activity_id)) {
            throw businessError('SHOP_RESPONSE_INVALID', '活动商店查询返回了不匹配的活动 ID');
        }
        if (int64String(reply.operate_type) !== String(QUERY_SHOP_OPERATE_TYPE)) {
            throw businessError('SHOP_RESPONSE_INVALID', `活动商店查询返回了未知操作类型: ${int64String(reply.operate_type)}`);
        }
        if (!reply.data?.catalog || !Array.isArray(reply.data.catalog.goods)) {
            throw businessError('SHOP_RESPONSE_INVALID', '活动商店查询回包缺少商品目录');
        }
        return reply;
    }

    async function queryShopFromSeason(seasonReply: any) {
        const shopActivity = findSeasonActivity(seasonReply, SHOP_ACTIVITY_TYPE);
        if (!shopActivity) throw businessError('SHOP_UNAVAILABLE', '当前赛季未发现活动商店');
    
        const reply = await queryShopCatalog(shopActivity);
        const goods = reply.data.catalog.goods;
        const currencyIds: string[] = Array.from(new Set<string>(goods
            .map((entry: any) => int64String(firstShopItem(entry?.cost)?.item_id))
            .filter((id: string) => id !== '0')));
        let balances: Map<string, string> | null = null;
        try {
            balances = readBagBalances(await getBag(), currencyIds);
        } catch {
            // 商店目录仍可展示，但余额和基于余额的最大兑换数均不可确证。
        }
        return normalizeShopFromReply(seasonReply, shopActivity, reply, balances);
    }

    function buildActions(season: any, solarTerms: any, constellation: any = null, shop: any = null) {
        const hasPass = !!season?.pass;
        const claimablePassCount = hasPass
            ? season.pass.nodes.filter((node: any) => node.claimable).length
            : 0;
        const hasConstellation = !!season?.constellationActivity;
        const serverTime = int64Number(season?.serverTime);
        const constellationStartTime = int64Number(season?.constellationActivity?.startTime);
        const constellationEndTime = int64Number(season?.constellationActivity?.endTime);
        const constellationActive = hasConstellation
            && (serverTime <= 0 || constellationStartTime <= 0 || serverTime >= constellationStartTime)
            && (serverTime <= 0 || constellationEndTime <= 0 || serverTime <= constellationEndTime);
        const groups = Array.isArray(constellation?.groups) ? constellation.groups : [];
        const lightableGroups = groups.filter((group: any) => group.visualState === 'lightable');
        const attemptableGroups = groups.filter((group: any) => (
            group.visualState === 'lightable' || group.visualState === 'claimableUnknown'
        ));
        const currentGroups = groups.filter((group: any) => group.order === constellation?.currentDay);
        const availabilityKnown = lightableGroups.length > 0
            || (currentGroups.length > 0 && currentGroups.every((group: any) => group.stateKnown));
        const hasClaimableSolar = !!solarTerms?.terms?.some((term: any) => term.canClaim);
        return {
            claimPass: {
                supported: true,
                enabled: hasPass,
                available: claimablePassCount > 0,
                count: claimablePassCount,
            },
            lightConstellation: {
                supported: true,
                enabled: constellationActive && attemptableGroups.length > 0,
                available: lightableGroups.length > 0,
                attemptable: attemptableGroups.length > 0,
                availabilityKnown: !!constellation
                    && constellation.catalogStatus === 'supported'
                    && availabilityKnown,
                count: lightableGroups.length,
                attemptableCount: attemptableGroups.length,
            },
            claimSolar: { supported: true, enabled: hasClaimableSolar },
            exchange: {
                supported: true,
                enabled: !!shop?.action?.enabled,
                available: !!shop?.action?.available,
                availabilityKnown: !!shop,
                count: Number(shop?.action?.count) || 0,
                ...(!shop ? { reason: '活动商店目录当前不可用' } : shop.action?.reason ? { reason: shop.action.reason } : {}),
            },
        };
    }

    async function getCurrentSeasonEvent() {
        const seasonReply = await querySeason();
        const season = normalizeSeason(seasonReply);
        const activity = findSeasonActivity(seasonReply, CONSTELLATION_ACTIVITY_TYPE);
        const constellationIdentity = activity ? constellationStateIdentity(seasonReply, activity) : null;
        const constellation = activity && constellationIdentity
            ? constellationDto(
                activity,
                seasonReply?.season_info?.server_time,
                lastConstellationDynamicState.get(stateRecordKey(constellationIdentity)),
                loadMergedConstellationState(seasonReply, activity)
            )
            : null;
        const actions = buildActions(season, null, constellation);
        return { ...season, capabilities: { claimPass: true, lightConstellation: true }, actions };
    }

    async function getCurrentStarSandShop() {
        return queryShopFromSeason(await querySeason());
    }

    async function getCurrentSolarTerms() {
        const [solarReply, v2Events] = await Promise.all([querySolarTerms(), queryV2SolarTermEvents()]);
        const solarTerms = normalizeSolarTerms(solarReply, v2Events);
        const actions = buildActions(null, solarTerms);
        return { ...solarTerms, capabilities: { claimSolar: true }, actions };
    }

    async function getCurrentStellarActivity() {
        const seasonReply = await querySeason();
        const season = normalizeSeason(seasonReply);
        const solarResult = await settleRequest(querySolarTerms);
        const v2Events = await queryV2SolarTermEvents();
        const shopResult = await settleRequest(() => queryShopFromSeason(seasonReply));
        const solarTerms = solarResult.status === 'fulfilled'
            ? normalizeSolarTerms(solarResult.value, v2Events)
            : null;
        const shop = settledValue(shopResult);
        const constellationActivity = findSeasonActivity(seasonReply, CONSTELLATION_ACTIVITY_TYPE);
        const constellationIdentity = constellationActivity
            ? constellationStateIdentity(seasonReply, constellationActivity)
            : null;
        const constellation = constellationActivity && constellationIdentity
            ? constellationDto(
                constellationActivity,
                seasonReply?.season_info?.server_time,
                lastConstellationDynamicState.get(stateRecordKey(constellationIdentity)),
                loadMergedConstellationState(seasonReply, constellationActivity),
            )
            : null;
        const actions = buildActions(season, solarTerms, constellation, shop);
        return {
            serverTime: getServerTimeSec(),
            season,
            constellation,
            shop,
            solarTerms,
            capabilities: {
                claimPass: actions.claimPass.supported,
                lightConstellation: actions.lightConstellation.supported,
                claimSolar: actions.claimSolar.supported,
                exchange: actions.exchange.supported,
            },
            actions,
            errors: {
                solarTerms: settledError(solarResult),
                shop: settledError(shopResult),
            },
        };
    }

    async function claimBattlePassRewards() {
        return serializeMutation(async () => {
            const seasonReply = await querySeason();
            const pass = passDto(seasonReply?.season_info?.pass);
            if (!pass) throw new Error('服务端未发现可用游记');
            if (!pass.nodes.some((node: any) => node.claimable)) {
                throw new Error('当前没有可领取的游记奖励');
            }
    
            const body = Buffer.from(types.ClaimBattlePassRewardsRequest.encode(
                types.ClaimBattlePassRewardsRequest.create({})
            ).finish());
            const { body: replyBody } = await sendMsgAsync(
                'gamepb.seasonpb.SeasonService',
                'ClaimBattlePassRewards',
                body
            );
            const reply = types.ClaimBattlePassRewardsReply.decode(replyBody);
            return {
                rewards: (Array.isArray(reply.rewards) ? reply.rewards : []).map(itemDto),
                field2Codes: (Array.isArray(reply.field_2) ? reply.field_2 : []).map(int64String),
                pass: passDto(reply.pass),
                snapshot: await getActivityCenterSnapshot(),
            };
        });
    }

    async function exchangeStarSandGoods(goodsIdInput: unknown, countInput: unknown) {
        const goodsId = positiveDecimal(goodsIdInput, 'INVALID_SHOP_GOODS_ID', 'goodsId');
        const count = positiveDecimal(countInput, 'INVALID_EXCHANGE_COUNT', 'count');
    
        return serializeMutation(async () => {
            const seasonReply = await querySeason();
            const shopActivity = findSeasonActivity(seasonReply, SHOP_ACTIVITY_TYPE);
            if (!shopActivity) throw businessError('SHOP_UNAVAILABLE', '当前赛季未发现活动商店');
    
            const catalogReply = await queryShopCatalog(shopActivity);
            const catalogGoods = catalogReply.data.catalog.goods;
            const rawGoods = catalogGoods.find((entry: any) => int64String(entry?.goods_id) === goodsId);
            if (!rawGoods) throw businessError('SHOP_GOODS_NOT_FOUND', '活动商店中未找到指定商品');
    
            const rawCost = firstShopItem(rawGoods?.cost);
            const currencyId = int64String(rawCost?.item_id);
            const unitCostText = int64String(rawCost?.count);
            const unitCost = BigInt(unitCostText);
            if (currencyId === '0' || unitCost <= 0n) {
                throw businessError('SHOP_RESPONSE_INVALID', '商品兑换成本无效，请刷新商店后重试');
            }
    
            let balances: Map<string, string>;
            try {
                balances = readBagBalances(await getBag(), [currencyId]);
            } catch {
                throw businessError('SHOP_BALANCE_UNAVAILABLE', '无法确认当前星砂余额，请稍后重试');
            }
            const shopBefore = normalizeShopFromReply(seasonReply, shopActivity, catalogReply, balances);
            const normalizedGoods = shopBefore.goods.find((entry: any) => entry.id === goodsId);
            if (!normalizedGoods) throw businessError('SHOP_GOODS_NOT_FOUND', '活动商店中未找到指定商品');
            if (!normalizedGoods.exchangeable || normalizedGoods.soldOut) {
                throw businessError('SHOP_GOODS_UNAVAILABLE', '该商品当前不可兑换，请刷新商店后重试');
            }
    
            const purchaseCount = BigInt(count);
            const totalCost = unitCost * purchaseCount;
            const balance = BigInt(balances.get(currencyId) || '0');
            if (balance < totalCost) {
                throw businessError('INSUFFICIENT_STAR_SAND', '星砂余额不足，无法完成本次兑换');
            }
    
            const request = types.ExchangeShopRequest.create({
                activity_id: shopActivity.activity_id,
                operate_type: EXCHANGE_SHOP_OPERATE_TYPE,
                exchange_shop_operate: {
                    goods_id: goodsId,
                    count,
                },
            });
            const body = Buffer.from(types.ExchangeShopRequest.encode(request).finish());
            // 写操作只发送一次；任何超时或网络错误均直接返回，不自动重试。
            const goodsName = normalizedGoods.name || `商品 ${goodsId}`;
            const { body: replyBody } = await sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', body, {
                ledgerAttribution: buildLedgerAttribution({
                    domain: 'stellar',
                    defaultSource: '星砂兑换商店',
                    action: 'exchange',
                    detail: `已兑换「${goodsName}」×${count}（${normalizedGoods.cost.name || '星砂'} ${totalCost.toString()}）`,
                    summaryAction: `兑换「${goodsName}」`,
                    goodsId,
                }),
            });
            const reply = types.ActivityOperateReply.decode(replyBody);
            if (int64String(reply.activity_id) !== int64String(shopActivity.activity_id)) {
                throw businessError('SHOP_RESPONSE_INVALID', '活动商店兑换返回了不匹配的活动 ID');
            }
            if (int64String(reply.operate_type) !== String(EXCHANGE_SHOP_OPERATE_TYPE)) {
                throw businessError('SHOP_RESPONSE_INVALID', `活动商店兑换返回了未知操作类型: ${int64String(reply.operate_type)}`);
            }
            if (!reply.data?.catalog || !Array.isArray(reply.data.catalog.goods)) {
                throw businessError('SHOP_RESPONSE_INVALID', '活动商店兑换回包缺少最新商品目录');
            }
    
            const responseCurrencyIds: string[] = Array.from(new Set<string>(reply.data.catalog.goods
                .map((entry: any) => int64String(firstShopItem(entry?.cost)?.item_id))
                .filter((id: string) => id !== '0')));
            let latestBalances: Map<string, string> | null = null;
            try {
                latestBalances = readBagBalances(await getBag(), responseCurrencyIds);
            } catch {
                // 兑换已经由服务端确认成功；刷新背包失败不能把写操作伪装成失败，以免诱导重试。
            }
            const shop = normalizeShopFromReply(seasonReply, shopActivity, reply, latestBalances);
            const snapshot = await getActivityCenterSnapshot(shop);
            const unitItem = firstShopItem(rawGoods?.item);
            const unitItemCount = BigInt(int64String(unitItem?.count));
            const totalItemCount = (unitItemCount > 0n ? unitItemCount * purchaseCount : 0n).toString();
            const receivedItem = itemDto({
                item_id: unitItem?.item_id,
                count: totalItemCount,
            });
            const rewards = receivedItem.id !== '0' && totalItemCount !== '0' ? [receivedItem] : [];
            return {
                purchaseCount: count,
                totalItemCount,
                totalCost: totalCost.toString(),
                rewards,
                receivedItems: rewards,
                message: `兑换成功，共消耗 ${totalCost.toString()} ${normalizedGoods.cost.name || '星砂'}`,
                shop,
                snapshot,
            };
        });
    }

    async function lightConstellation() {
        return serializeMutation(async () => {
            const seasonReply = await querySeason();
            const activity = findSeasonActivity(seasonReply, CONSTELLATION_ACTIVITY_TYPE);
            if (!activity) throw new Error('服务端未发现星座活动');
    
            const identity = constellationStateIdentity(seasonReply, activity);
            const stateKey = stateRecordKey(identity);
            const serverTime = int64String(seasonReply?.season_info?.server_time);
            const startTime = int64Number(activity.begin_time);
            const serverTimeNumber = int64Number(serverTime);
            const currentDay = constellationDayFromBeijingMidnight(startTime, serverTimeNumber) ?? 0;
            const activityEndTime = int64Number(activity.end_time);
            const activityActive = serverTimeNumber > 0
                && startTime > 0
                && serverTimeNumber >= startTime
                && (activityEndTime <= 0 || serverTimeNumber <= activityEndTime);
            const request = types.OperateConstellationRequest.create({
                activity_id: activity.activity_id,
                operate_type: LIGHT_CONSTELLATION_OPERATE_TYPE,
                field_119: {},
            });
            const body = Buffer.from(types.OperateConstellationRequest.encode(request).finish());
            let replyBody: Buffer;
            try {
                ({ body: replyBody } = await sendMsgAsync(
                    'gamepb.activitypb.ActivityService',
                    'Operate',
                    body,
                    {
                        expectedErrorCodes: [1034038],
                        ledgerAttribution: buildLedgerAttribution({
                            domain: 'stellar',
                            defaultSource: '观星礼录',
                            action: 'light_constellation',
                            detail: '已点亮今日星宿',
                            summaryAction: '点亮今日星宿',
                        }),
                    }
                ));
            } catch (error: any) {
                if (!(error instanceof GatewayError)
                    || error.code !== 1034038
                    || !activityActive
                    || currentDay < 1
                    || currentDay > 28) {
                    throw error;
                }
    
                const rejectionState = stateWithNoClaimableDay(identity, currentDay, serverTime);
                const mergedState = mergeConstellationStates(
                    identity,
                    loadMergedConstellationState(seasonReply, activity),
                    rejectionState
                );
                lastConstellationState.set(stateKey, mergedState);
                let persistenceWarning: string | undefined;
                try {
                    lastConstellationState.set(stateKey, persistConstellationState(mergedState, identity));
                } catch (persistenceError: any) {
                    persistenceWarning = String(persistenceError?.message || persistenceError || '观星状态持久化失败');
                }
                const snapshot = await getActivityCenterSnapshot();
                return {
                    outcome: 'nothingToClaim' as const,
                    noClaimable: true,
                    message: '今日星宿奖励已经领取，无需重复操作',
                    snapshot,
                    ...(persistenceWarning ? { persistenceWarning } : {}),
                };
            }
    
            const reply = types.ActivityOperateReply.decode(replyBody!);
            if (int64String(reply.activity_id) !== identity.activityId) {
                throw new Error('星座操作返回了不匹配的活动 ID');
            }
            if (int64String(reply.operate_type) !== String(LIGHT_CONSTELLATION_OPERATE_TYPE)) {
                throw new Error(`星座操作返回了未知操作类型: ${int64String(reply.operate_type)}`);
            }
            const constellationState = reply.data?.constellation;
            if (!constellationState) throw new Error('星座操作成功但回包缺少动态状态');
    
            // 回包 field_2/field_3 的 true 单调并入内存与持久状态；false 不覆盖既有确认。
            lastConstellationDynamicState.set(stateKey, constellationState);
            const mergedState = mergeConstellationStates(
                identity,
                loadMergedConstellationState(seasonReply, activity),
                stateFromDynamicNodes(identity, constellationState.nodes)
            );
            lastConstellationState.set(stateKey, mergedState);
            let persistenceWarning: string | undefined;
            try {
                lastConstellationState.set(stateKey, persistConstellationState(mergedState, identity));
            } catch (persistenceError: any) {
                persistenceWarning = String(persistenceError?.message || persistenceError || '观星状态持久化失败');
            }
            const snapshot = await getActivityCenterSnapshot();
            return {
                outcome: 'lighted' as const,
                rewards: [],
                activity: reply.data?.activity ? activityDto(reply.data.activity) : activityDto(activity),
                constellation: snapshot.constellation,
                snapshot,
                ...(persistenceWarning ? { persistenceWarning } : {}),
            };
        });
    }

    async function claimSolarTerm(termId: string) {
        return serializeMutation(async () => {
            if (!/^[1-9]\d*$/.test(termId)) throw new Error('termId 必须是正十进制整数');
            const [solarReply, v2Events] = await Promise.all([querySolarTerms(), queryV2SolarTermEvents()]);
            const term = (Array.isArray(solarReply?.terms) ? solarReply.terms : [])
                .find((entry: any) => int64String(entry?.term_id) === termId);
            if (!term) throw new Error('服务端未发现指定节令');

            const v1Claimable: boolean = int64String(term.status) === '2';
            const v2State = v2Events ? buildSolarTermV2Index(Array.from(v2Events.values())).get(Number(termId)) : undefined;
            if (v2State) {
                // V2 是现行客户端在用的接口，优先级高于 V1 的 status：先挡掉「已领取」再挡「未开放」。
                if (v2State.claimed) throw new Error('该节令奖励已领取');
                if (!v2State.canClaim) throw new Error('指定节令当前不可领取');
            } else if (!v1Claimable) {
                throw new Error('指定节令当前不可领取');
            }

            // V1 明确说可领取时仍走旧接口（保持既有行为）；V1 说不清而 V2 说可领取时用 V2 领取。
            if (v1Claimable) {
                const body = Buffer.from(types.ClaimSolarTermsRequest.encode(
                    types.ClaimSolarTermsRequest.create({ term_id: term.term_id })
                ).finish());
                const { body: replyBody } = await sendMsgAsync(
                    'gamepb.solartermspb.SolarTermsService',
                    'ClaimSolarTerms',
                    body
                );
                const reply = types.ClaimSolarTermsReply.decode(replyBody);
                return {
                    rewards: (Array.isArray(reply.rewards) ? reply.rewards : []).map(itemDto),
                    term: solarTermDto(reply.term),
                    snapshot: await getActivityCenterSnapshot(),
                };
            }

            const { operateSolarCalendar } = require('../solar-calendar');
            const result = await operateSolarCalendar('claim', { id: Number(termId) });
            const refreshed = normalizeSolarTerms(await querySolarTerms(), await queryV2SolarTermEvents());
            return {
                rewards: (Array.isArray(result?.rewards) ? result.rewards : []).map((reward: any) => ({
                    id: int64String(reward?.itemId),
                    count: int64String(reward?.itemCount),
                    name: String(reward?.itemName || ''),
                    image: String(reward?.image || ''),
                })),
                term: refreshed.terms.find((entry: any) => String(entry.id) === termId) || null,
                snapshot: await getActivityCenterSnapshot(),
            };
        });
    }

    /**
     * 手工答题：用户在面板上自己选好选项后提交。
     *
     * 与 `answerSolarQuizzes` 走同一个动作和同一套服务端前置校验（`operateSolarCalendar('answer')`：
     * 窗口开放、今天未答、选项未越界、未被标成错项、题目未变化），不另开绕过校验的捷径。
     * 唯一的区别是选项来自用户，因此这里不做任何「猜答案」处理。
     */
    async function answerSolarTerm(termIdInput: unknown, optionIndexInput: unknown, expectedQuestionInput: unknown) {
        const input = normalizeSolarAnswerInput({
            termId: termIdInput,
            optionIndex: optionIndexInput,
            expectedQuestion: expectedQuestionInput,
        });
        if (!input.ok) throw new Error(input.reason || '答题参数无效');

        return serializeMutation(async () => {
            const { operateSolarCalendar } = require('../solar-calendar');
            const result: any = await operateSolarCalendar('answer', {
                id: input.termId,
                optionIndex: input.optionIndex,
                expectedQuestion: input.expectedQuestion,
            });
            const refreshed = normalizeSolarTerms(
                await querySolarTerms(),
                await queryV2SolarTermEvents(),
            );
            return {
                correct: result?.correct !== false,
                rewards: (Array.isArray(result?.rewards) ? result.rewards : []).map((reward: any) => ({
                    id: int64String(reward?.itemId),
                    count: int64String(reward?.itemCount),
                    name: String(reward?.itemName || ''),
                    image: String(reward?.image || ''),
                })),
                termId: String(input.termId),
                // 答题会同时改变题奖与直接奖励的状态，直接把刷新后的节令表回给页面，避免用旧数据重绘。
                solarTerms: refreshed,
                actions: buildActions(null, refreshed),
            };
        });
    }

    /**
     * 自动答题：只答题库里有明确答案、且答案没被服务端标成错项的题。
     *
     * 每天一次机会、答错当天作废（服务端 quiz_wrong_today），所以这里不猜：选题规则全部
     * 交给 `pickSolarQuizTargets`，答案缺失或有冲突时一律跳过并记录原因。
     */
    async function answerSolarQuizzes(): Promise<any> {
        const { getSolarCalendar, operateSolarCalendar } = require('../solar-calendar');
        const calendar: any = await getSolarCalendar();
        const { targets, skipped } = pickSolarQuizTargets(calendar?.events);
        const answered: any[] = [];
        const failed: any[] = [];
        for (const target of targets) {
            try {
                // expectedQuestion 让服务端再校验一次题目，题换了就直接失败而不是答错。
                const result: any = await operateSolarCalendar('answer', {
                    id: target.id,
                    optionIndex: target.optionIndex,
                    expectedQuestion: target.question,
                });
                answered.push({
                    id: String(target.id),
                    name: target.name,
                    correct: result?.correct !== false,
                    rewards: Array.isArray(result?.rewards) ? result.rewards : [],
                });
            }
            catch (e: any) {
                failed.push({ id: String(target.id), name: target.name, reason: String(e?.message || e) });
            }
        }
        return { answered, failed, skipped };
    }

    /**
     * 自动领取：只处理服务端明确可领取（V2 窗口开放且未领）的节令。
     *
     * 面板的「可领取」与这里同一套判据，所以不会出现「页面说能领、后台不领」。
     * 顺序上先答题再领取：答题本身带题奖，答完再读一次日历，领取的判据才是最新的。
     * 同一时间可能挂两个节令（一个结束、一个开始），逐条独立处理：单条失败不影响其它条，
     * 也不对已领取的重复提交。
     */
    async function claimClaimableSolarTerms(): Promise<any> {
        // 答题失败（V2 查询异常、接口报错）不能拖累直接领取，单独兜住。
        let answered: any[] = [];
        let quizSkipped: any[] = [];
        const failed: any[] = [];
        try {
            const quiz: any = await answerSolarQuizzes();
            answered = Array.isArray(quiz?.answered) ? quiz.answered : [];
            quizSkipped = Array.isArray(quiz?.skipped) ? quiz.skipped : [];
            for (const item of Array.isArray(quiz?.failed) ? quiz.failed : []) {
                failed.push({ ...item, stage: 'answer' });
            }
        }
        catch (e: any) {
            failed.push({ stage: 'answer', reason: String(e?.message || e) });
        }

        const snapshot: any = await getCurrentSolarTerms();
        const claimable: any[] = (Array.isArray(snapshot?.terms) ? snapshot.terms : [])
            .filter((term: any) => term?.canClaim === true);
        const claimed: any[] = [];
        for (const term of claimable) {
            const termId = String(term?.id || '');
            try {
                const result: any = await claimSolarTerm(termId);
                claimed.push({ id: termId, name: String(term?.name || ''), rewards: result?.rewards || [] });
            }
            catch (e: any) {
                failed.push({ id: termId, name: String(term?.name || ''), reason: String(e?.message || e), stage: 'claim' });
            }
        }
        return { claimableCount: claimable.length, claimed, answered, quizSkipped, failed };
    }

    function constellationFromSeasonReply(seasonReply: any) {
        const activity = findSeasonActivity(seasonReply, CONSTELLATION_ACTIVITY_TYPE);
        const identity = activity ? constellationStateIdentity(seasonReply, activity) : null;
        return activity && identity
            ? constellationDto(
                activity,
                seasonReply?.season_info?.server_time,
                lastConstellationDynamicState.get(stateRecordKey(identity)),
                loadMergedConstellationState(seasonReply, activity),
            )
            : null;
    }

    return {
        querySeason,
        querySolarTerms,
        normalizeSeason,
        normalizeSolarTerms,
        queryShopFromSeason,
        buildActions,
        constellationFromSeasonReply,
        getCurrentSeasonEvent,
        getCurrentStarSandShop,
        getCurrentSolarTerms,
        getCurrentStellarActivity,
        claimBattlePassRewards,
        exchangeStarSandGoods,
        lightConstellation,
        claimSolarTerm,
        answerSolarTerm,
        claimClaimableSolarTerms,
    };
}

module.exports = { createStellarActivityService };
