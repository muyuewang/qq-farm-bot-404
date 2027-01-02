import { checkpoint, currentRound, guard, stopOnGatewayYield } from './round';

const protobuf = require('protobufjs');
const network = require('../../utils/network');
const { types } = require('../../utils/proto');
const { runExclusiveAutomationTask } = require('../automation-lock');
const { getAmbientSendContext, runWithSendContext } = require('../ranch/context');
const { log, logWarn } = require('../../utils/utils');
const { mapOfflineSettlement } = require('./model');

const lastOfflineSettlementByAccount = new Map<string, any>();

function currentAccountCacheKey(): string {
    const gid = String(network.getUserState?.()?.gid || '').trim();
    const envId = String(process.env.FARM_ACCOUNT_ID || '').trim();
    if (gid && gid !== '0' && envId) return `${envId}:${gid}`;
    if (gid && gid !== '0') return `gid:${gid}`;
    if (envId) return `account:${envId}`;
    return 'default';
}

function recordOfflineSettlement(raw: any, settledAtMs = Date.now()): any {
    const mapped = mapOfflineSettlement(raw);
    if (!mapped) return null;
    const entry = { ...mapped, settledAtMs };
    lastOfflineSettlementByAccount.set(currentAccountCacheKey(), entry);
    return entry;
}

function getLastOfflineSettlement(): any {
    return lastOfflineSettlementByAccount.get(currentAccountCacheKey()) || null;
}

function resetOfflineSettlementCache(key?: string): void {
    if (key) {
        lastOfflineSettlementByAccount.delete(key);
        return;
    }
    lastOfflineSettlementByAccount.clear();
}

function error(code: string, message: string): Error {
    return Object.assign(new Error(message), { code });
}

function isValidWireType(wireType: number): boolean {
    return wireType === 0 || wireType === 1 || wireType === 2 || wireType === 5;
}

function addDiagnosticNote(notes: Set<string>, note: string): void {
    if (notes.size < 12) notes.add(note);
}

function describeWireShape(buf: Uint8Array): string {
    const reader = protobuf.Reader.create(buf);
    const parts: string[] = [];
    let more = false;
    while (reader.pos < reader.len) {
        let tag: number;
        try {
            tag = reader.uint32();
        } catch {
            return `raw(len=${buf.length},tag_eof@${reader.pos})`;
        }
        const fieldNo = tag >>> 3;
        const wireType = tag & 7;
        if (fieldNo === 0 || !isValidWireType(wireType)) {
            return `raw(len=${buf.length},f${fieldNo}:w${wireType}@${reader.pos})`;
        }
        try {
            reader.skipType(wireType);
        } catch {
            return `raw(len=${buf.length},skip_eof@${reader.pos})`;
        }
        if (parts.length < 8) {
            parts.push(`${fieldNo}:${wireType}`);
        } else {
            more = true;
            break;
        }
    }
    return `msg(${parts.join(',')}${more ? ',...' : ''},len=${buf.length})`;
}

function decodeItemSafe(buf: Uint8Array, ItemType: any, notes: Set<string>, path: string): any {
    if (ItemType) {
        try { return ItemType.decode(buf); } catch { /* fall back to wire-type-checked decode */ }
    }
    const reader = protobuf.Reader.create(buf);
    const out: any = { mutant_types: [] };
    try {
        while (reader.pos < reader.len) {
            const tag = reader.uint32();
            const fieldNo = tag >>> 3;
            const wireType = tag & 7;
            if (fieldNo === 0 || !isValidWireType(wireType)) {
                addDiagnosticNote(notes, `${path}:f${fieldNo}:w${wireType}@${reader.pos}`);
                break;
            }
            if (fieldNo === 1 && wireType === 0) out.id = reader.int64();
            else if (fieldNo === 2 && wireType === 0) out.count = reader.int64();
            else if (fieldNo === 3 && wireType === 0) out.expire_time = reader.int64();
            else if (fieldNo === 6 && wireType === 0) out.uid = reader.int64();
            else if (fieldNo === 7 && wireType === 0) out.is_new = reader.bool();
            else if (fieldNo === 8 && wireType === 0) out.mutant_types.push(reader.int64());
            else if (fieldNo === 8 && wireType === 2) {
                const end = reader.uint32() + reader.pos;
                while (reader.pos < end) out.mutant_types.push(reader.int64());
            } else if (fieldNo === 9 && wireType === 0) out.locked = reader.bool();
            else if (fieldNo === 12 && wireType === 0) out.tab_id = reader.int64();
            else {
                if (fieldNo === 1 || fieldNo === 2 || fieldNo === 3 || fieldNo === 6 || fieldNo === 7 || fieldNo === 9 || fieldNo === 12) {
                    addDiagnosticNote(notes, `${path}.f${fieldNo}:w${wireType}`);
                }
                reader.skipType(wireType);
            }
        }
    } catch (err: any) {
        addDiagnosticNote(notes, `${path}:${err?.message || err}`);
    }
    return out;
}

function decodeGrowthFundConditionSafe(buf: Uint8Array, ConditionType: any, notes: Set<string>, path: string): any {
    if (ConditionType) {
        try { return ConditionType.decode(buf); } catch { /* fall back to wire-type-checked decode */ }
    }
    const reader = protobuf.Reader.create(buf);
    const out: any = {};
    try {
        while (reader.pos < reader.len) {
            const tag = reader.uint32();
            const fieldNo = tag >>> 3;
            const wireType = tag & 7;
            if (fieldNo === 0 || !isValidWireType(wireType)) {
                addDiagnosticNote(notes, `${path}:f${fieldNo}:w${wireType}@${reader.pos}`);
                break;
            }
            if (fieldNo === 1 && wireType === 2) out.type = reader.string();
            else if (fieldNo === 2 && wireType === 0) out.current_value = reader.int64();
            else if (fieldNo === 3 && wireType === 0) out.target_value = reader.int64();
            else if (fieldNo === 4 && wireType === 0) out.reached = reader.bool();
            else {
                if (fieldNo >= 1 && fieldNo <= 4) addDiagnosticNote(notes, `${path}.f${fieldNo}:w${wireType}`);
                reader.skipType(wireType);
            }
        }
    } catch (err: any) {
        addDiagnosticNote(notes, `${path}:${err?.message || err}`);
    }
    return out;
}

function decodeGrowthFundTierSafe(buf: Uint8Array, lookup: (name: string) => any, notes: Set<string>, path: string): any {
    const TierType = lookup('gamepb.activitypb.GrowthFundTierView');
    if (TierType) {
        try { return TierType.decode(buf); } catch { /* fall back to wire-type-checked decode */ }
    }
    const ConditionType = lookup('gamepb.activitypb.GrowthFundConditionView');
    const ItemType = lookup('corepb.Item');
    const reader = protobuf.Reader.create(buf);
    const out: any = { conditions: [], reward: [], free_reward: [] };
    try {
        while (reader.pos < reader.len) {
            const tag = reader.uint32();
            const fieldNo = tag >>> 3;
            const wireType = tag & 7;
            if (fieldNo === 0 || !isValidWireType(wireType)) {
                addDiagnosticNote(notes, `${path}:f${fieldNo}:w${wireType}@${reader.pos}`);
                break;
            }
            if (fieldNo === 1 && wireType === 0) out.tier_id = reader.int32();
            else if (fieldNo === 2 && wireType === 2) out.conditions.push(decodeGrowthFundConditionSafe(reader.bytes(), ConditionType, notes, `${path}.f2`));
            else if (fieldNo === 3 && wireType === 2) out.reward.push(decodeItemSafe(reader.bytes(), ItemType, notes, `${path}.f3`));
            else if (fieldNo === 4 && wireType === 0) out.state = reader.int32();
            else if (fieldNo === 5 && wireType === 2) out.free_reward.push(decodeItemSafe(reader.bytes(), ItemType, notes, `${path}.f5`));
            else if (fieldNo === 6 && wireType === 0) out.free_claimed = reader.bool();
            else if (fieldNo === 7 && wireType === 0) out.paid_claimed = reader.bool();
            else if (fieldNo === 8 && wireType === 0) out.group_id = reader.int32();
            else if (fieldNo === 9 && wireType === 0) out.reached = reader.bool();
            else if (fieldNo === 10 && wireType === 0) out.claimable = reader.bool();
            else {
                if (fieldNo >= 1 && fieldNo <= 10) addDiagnosticNote(notes, `${path}.f${fieldNo}:w${wireType}`);
                reader.skipType(wireType);
            }
        }
    } catch (err: any) {
        addDiagnosticNote(notes, `${path}:${err?.message || err}`);
    }
    return out;
}

function decodeGrowthFundGroupSafe(buf: Uint8Array, lookup: (name: string) => any, notes: Set<string>, path: string): any {
    const GroupType = lookup('gamepb.activitypb.GrowthFundGroupView');
    if (GroupType) {
        try { return GroupType.decode(buf); } catch { /* fall back to wire-type-checked decode */ }
    }
    const reader = protobuf.Reader.create(buf);
    const out: any = { tiers: [] };
    try {
        while (reader.pos < reader.len) {
            const tag = reader.uint32();
            const fieldNo = tag >>> 3;
            const wireType = tag & 7;
            if (fieldNo === 0 || !isValidWireType(wireType)) {
                addDiagnosticNote(notes, `${path}:f${fieldNo}:w${wireType}@${reader.pos}`);
                break;
            }
            if (fieldNo === 1 && wireType === 0) out.group_id = reader.int32();
            else if (fieldNo === 2 && wireType === 0) out.unlocked = reader.bool();
            else if (fieldNo === 3 && wireType === 2) out.tiers.push(decodeGrowthFundTierSafe(reader.bytes(), lookup, notes, `${path}.f3`));
            else if (fieldNo === 4 && wireType === 0) out.level = reader.int32();
            else if (fieldNo === 5 && wireType === 0) out.has_claimable_reward = reader.bool();
            else {
                if (fieldNo >= 1 && fieldNo <= 5) addDiagnosticNote(notes, `${path}.f${fieldNo}:w${wireType}`);
                reader.skipType(wireType);
            }
        }
    } catch (err: any) {
        addDiagnosticNote(notes, `${path}:${err?.message || err}`);
    }
    return out;
}

function decodeAnimPlayedEntrySafe(buf: Uint8Array, notes: Set<string>): [number, number] | null {
    const reader = protobuf.Reader.create(buf);
    let key = 0;
    let value = 0;
    try {
        while (reader.pos < reader.len) {
            const tag = reader.uint32();
            const fieldNo = tag >>> 3;
            const wireType = tag & 7;
            if (fieldNo === 0 || !isValidWireType(wireType) || ((fieldNo === 1 || fieldNo === 2) && wireType !== 0)) {
                addDiagnosticNote(notes, `f9:w2:${describeWireShape(buf)}`);
                return null;
            }
            if (fieldNo === 1) key = reader.int32();
            else if (fieldNo === 2) value = reader.int32();
            else reader.skipType(wireType);
        }
    } catch {
        addDiagnosticNote(notes, `f9:w2:${describeWireShape(buf)}`);
        return null;
    }
    return [key, value];
}

function decodeGrowthFundSafe(buf: Uint8Array, lookup: (name: string) => any): { value: any, skipped: string[] } {
    const ItemType = lookup('corepb.Item');
    const OfferType = lookup('gamepb.activitypb.GrowthFundGroupOfferView');
    const PendingGiftType = lookup('gamepb.activitypb.GrowthFundPendingGift');
    const GroupGiftType = lookup('gamepb.activitypb.GrowthFundGroupGift');
    const reader = protobuf.Reader.create(buf);
    const notes = new Set<string>();
    const out: any = {
        unlocked: false,
        unlock_cost: [],
        tiers: [],
        score: 0,
        level: 0,
        pass_type: 0,
        exp_per_diamond: 0,
        score_item_id: 0,
        anim_played_tiers: {},
        groups: [],
        offers: [],
        pending_gifts: [],
        gift_rules: [],
    };
    while (reader.pos < reader.len) {
        const tag = reader.uint32();
        const fieldNo = tag >>> 3;
        const wireType = tag & 7;
        if (fieldNo === 0 || !isValidWireType(wireType)) {
            throw new Error(`invalid wire type ${wireType} at offset ${reader.pos}`);
        }
        if (fieldNo === 1 && wireType === 0) out.unlocked = reader.bool();
        else if (fieldNo === 2 && wireType === 2) out.unlock_cost.push(decodeItemSafe(reader.bytes(), ItemType, notes, 'f2'));
        else if (fieldNo === 3 && wireType === 2) out.tiers.push(decodeGrowthFundTierSafe(reader.bytes(), lookup, notes, 'f3'));
        else if (fieldNo === 4 && wireType === 0) out.score = reader.int64();
        else if (fieldNo === 5 && wireType === 0) out.level = reader.int32();
        else if (fieldNo === 6 && wireType === 0) out.pass_type = reader.int32();
        else if (fieldNo === 7 && wireType === 0) out.exp_per_diamond = reader.int64();
        else if (fieldNo === 8 && wireType === 0) out.score_item_id = reader.int64();
        else if (fieldNo === 9 && wireType === 2) {
            const sub = reader.bytes();
            const entry = decodeAnimPlayedEntrySafe(sub, notes);
            if (entry) out.anim_played_tiers[entry[0]] = entry[1];
        } else if (fieldNo === 10 && wireType === 2) {
            out.groups.push(decodeGrowthFundGroupSafe(reader.bytes(), lookup, notes, 'f10'));
        } else if ((fieldNo === 11 || fieldNo === 12 || fieldNo === 13) && wireType === 2) {
            const sub = reader.bytes();
            const SubType = fieldNo === 11 ? OfferType : fieldNo === 12 ? PendingGiftType : GroupGiftType;
            const target = fieldNo === 11 ? out.offers : fieldNo === 12 ? out.pending_gifts : out.gift_rules;
            if (SubType) {
                try {
                    target.push(SubType.decode(sub));
                } catch (subErr: any) {
                    addDiagnosticNote(notes, `f${fieldNo}:w2:${describeWireShape(sub)}:${subErr?.message || subErr}`);
                }
            }
        } else {
            if (fieldNo >= 1 && fieldNo <= 13) addDiagnosticNote(notes, `f${fieldNo}:w${wireType}`);
            reader.skipType(wireType);
        }
    }
    return { value: out, skipped: Array.from(notes) };
}

function decodeRestaurantActivityDataSafe(buf: Uint8Array, lookup: (name: string) => any, depth = 0): any {
    if (depth > 4) return null;
    const ActivityContent = lookup('gamepb.activitypb.ActivityContent');
    const ActivityBodyGrowthFund = lookup('gamepb.activitypb.ActivityBodyGrowthFund');
    const ActivityBodyTask = lookup('gamepb.activitypb.ActivityBodyTask');
    const reader = protobuf.Reader.create(buf);
    const out: any = { children: [] };
    while (reader.pos < reader.len) {
        const tag = reader.uint32();
        const fieldNo = tag >>> 3;
        const wireType = tag & 7;
        if (wireType === 2 && (fieldNo === 1 || fieldNo === 2 || fieldNo === 122 || fieldNo === 124)) {
            const slice = reader.bytes();
            try {
                if (fieldNo === 1 && ActivityContent) {
                    out.activity = ActivityContent.decode(slice);
                } else if (fieldNo === 2) {
                    const child = decodeRestaurantActivityDataSafe(slice, lookup, depth + 1);
                    if (child) out.children.push(child);
                } else if (fieldNo === 122 && ActivityBodyGrowthFund) {
                    try {
                        out.growth_fund = ActivityBodyGrowthFund.decode(slice);
                    } catch (fundErr: any) {
                        const fallback = decodeGrowthFundSafe(slice, lookup);
                        out.growth_fund = fallback.value;
                        logWarn('餐厅', `餐厅活动子字段 122 降级解码（${fundErr?.message || fundErr}${fallback.skipped.length ? `；跳过 ${fallback.skipped.join(', ')}` : ''}）`, {
                            module: 'restaurant',
                            event: 'restaurant_activity_field_fallback',
                            result: 'warn',
                            fieldNo: 122,
                            skipped: fallback.skipped,
                        });
                    }
                } else if (fieldNo === 124 && ActivityBodyTask) {
                    out.task = ActivityBodyTask.decode(slice);
                }
            } catch (err: any) {
                logWarn('餐厅', `餐厅活动子字段 ${fieldNo} 解码跳过：${err?.message || err}`, { module: 'restaurant', event: 'restaurant_activity_field_skip', result: 'skipped' });
            }
        } else {
            reader.skipType(wireType);
        }
    }
    return out;
}

function decodeRestaurantActivityListFallback(buf: Uint8Array, replyType: any): any {
    const root = replyType.root;
    const lookup = (name: string) => {
        try { return root.lookupType(name); } catch { return null; }
    };
    const ActivityWindow = lookup('gamepb.activitypb.ActivityWindow');
    const reader = protobuf.Reader.create(buf);
    const activities: any[] = [];
    const activity_windows: any[] = [];
    while (reader.pos < reader.len) {
        const tag = reader.uint32();
        const fieldNo = tag >>> 3;
        const wireType = tag & 7;
        if (fieldNo === 1 && wireType === 2) {
            const slice = reader.bytes();
            try {
                const entry = decodeRestaurantActivityDataSafe(slice, lookup, 0);
                if (entry) activities.push(entry);
            } catch (err: any) {
                logWarn('餐厅', `餐厅活动条目解码跳过：${err?.message || err}`, { module: 'restaurant', event: 'restaurant_activity_entry_skip', result: 'skipped' });
            }
        } else if (fieldNo === 2 && wireType === 2 && ActivityWindow) {
            const slice = reader.bytes();
            try {
                activity_windows.push(ActivityWindow.decode(slice));
            } catch { /* ignore window decode error */ }
        } else {
            reader.skipType(wireType);
        }
    }
    return { activities, activity_windows };
}

function decodeRestaurantActivityOperateFallback(buf: Uint8Array, replyType: any): any {
    const root = replyType.root;
    const lookup = (name: string) => {
        try { return root.lookupType(name); } catch { return null; }
    };
    const Item = lookup('corepb.Item');
    const UnlockGrowthFundRsp = lookup('gamepb.activitypb.UnlockGrowthFundRsp');
    const ClaimGrowthFundRsp = lookup('gamepb.activitypb.ClaimGrowthFundRsp');
    const TaskClaimRsp = lookup('gamepb.activitypb.TaskClaimRsp');
    const TaskTierClaimRsp = lookup('gamepb.activitypb.TaskTierClaimRsp');
    const reader = protobuf.Reader.create(buf);
    const out: any = { rewards: [] };
    while (reader.pos < reader.len) {
        const tag = reader.uint32();
        const fieldNo = tag >>> 3;
        const wireType = tag & 7;
        if (fieldNo === 0 || !isValidWireType(wireType)) {
            throw new Error(`invalid wire type ${wireType} at offset ${reader.pos}`);
        }
        if (fieldNo === 1 && wireType === 0) out.activity_id = reader.int64();
        else if (fieldNo === 2 && wireType === 0) out.operate_type = reader.int64();
        else if (wireType === 2 && (fieldNo === 3 || fieldNo === 104 || fieldNo === 175 || fieldNo === 176 || fieldNo === 182 || fieldNo === 183)) {
            const slice = reader.bytes();
            try {
                if (fieldNo === 3) out.data = decodeRestaurantActivityDataSafe(slice, lookup, 0);
                else if (fieldNo === 104 && Item) out.rewards.push(Item.decode(slice));
                else if (fieldNo === 175 && UnlockGrowthFundRsp) out.growth_fund_unlock = UnlockGrowthFundRsp.decode(slice);
                else if (fieldNo === 176 && ClaimGrowthFundRsp) out.growth_fund_claim = ClaimGrowthFundRsp.decode(slice);
                else if (fieldNo === 182 && TaskClaimRsp) out.task_claim = TaskClaimRsp.decode(slice);
                else if (fieldNo === 183 && TaskTierClaimRsp) out.task_tier_claim = TaskTierClaimRsp.decode(slice);
            } catch (err: any) {
                logWarn('餐厅', `餐厅活动操作回包字段 ${fieldNo} 解码跳过：${err?.message || err}`, { module: 'restaurant', event: 'restaurant_activity_operate_field_skip', result: 'skipped' });
            }
        } else {
            reader.skipType(wireType);
        }
    }
    return out;
}

const ROUTES: Record<string, [string, string, string, string]> = {
    create: ['restaurantpb.RestaurantService', 'CreateRestaurant', 'RestaurantCreateRestaurantRequest', 'RestaurantCreateRestaurantReply'],
    rename: ['restaurantpb.RestaurantService', 'RenameRestaurant', 'RestaurantRenameRestaurantRequest', 'RestaurantRenameRestaurantReply'],
    get: ['restaurantpb.RestaurantService', 'GetRestaurant', 'RestaurantGetRestaurantRequest', 'RestaurantGetRestaurantReply'],
    recipeAll: ['restaurantpb.RestaurantRecipeService', 'GetAllRecipeProgress', 'RestaurantGetAllRecipeProgressRequest', 'RestaurantRecipeProgressOverview'],
    recipeViewed: ['restaurantpb.RestaurantRecipeService', 'MarkRecipeViewed', 'RestaurantMarkRecipeViewedRequest', 'RestaurantMarkRecipeViewedReply'],
    restock: ['restaurantpb.RestaurantRecipeService', 'RestockDish', 'RestaurantRestockDishRequest', 'RestaurantRestockDishReply'],
    replaceDish: ['restaurantpb.RestaurantRecipeService', 'ReplaceDish', 'RestaurantReplaceDishRequest', 'RestaurantReplaceDishReply'],
    trial: ['restaurantpb.RestaurantRecipeService', 'TrialRecipe', 'RestaurantTrialRecipeRequest', 'RestaurantTrialRecipeReply'],
    revealRecipe: ['restaurantpb.RestaurantRecipeService', 'RevealRecipe', 'RestaurantRevealRecipeRequest', 'RestaurantRevealRecipeReply'],
    research: ['restaurantpb.RestaurantRecipeService', 'ResearchRecipe', 'RestaurantResearchRecipeRequest', 'RestaurantResearchRecipeReply'],
    researchableRedDot: ['restaurantpb.RestaurantRecipeService', 'MarkResearchableRedDot', 'RestaurantMarkResearchableRedDotRequest', 'RestaurantMarkResearchableRedDotReply'],
    researchPopupViewed: ['restaurantpb.RestaurantRecipeService', 'MarkResearchPopupViewed', 'RestaurantMarkResearchPopupViewedRequest', 'RestaurantMarkResearchPopupViewedReply'],
    orders: ['restaurantpb.RestaurantOrderService', 'ProcessOrders', 'RestaurantProcessOrdersRequest', 'RestaurantProcessOrdersReply'],
    employOverview: ['restaurantpb.RestaurantStaffService', 'GetEmployOverview', 'RestaurantGetEmployOverviewRequest', 'RestaurantGetEmployOverviewResponse'],
    candidates: ['restaurantpb.RestaurantStaffService', 'GetStaffCandidates', 'RestaurantGetStaffCandidatesRequest', 'RestaurantGetStaffCandidatesResponse'],
    records: ['restaurantpb.RestaurantStaffService', 'GetEmploymentRecords', 'RestaurantGetEmploymentRecordsRequest', 'RestaurantGetEmploymentRecordsResponse'],
    hire: ['restaurantpb.RestaurantStaffService', 'HireStaff', 'RestaurantHireStaffRequest', 'RestaurantHireStaffResponse'],
    changeStaffJob: ['restaurantpb.RestaurantStaffService', 'ChangeStaffJob', 'RestaurantChangeStaffJobRequest', 'RestaurantChangeStaffJobResponse'],
    previewDismissStaff: ['restaurantpb.RestaurantStaffService', 'PreviewDismissStaff', 'RestaurantPreviewDismissStaffRequest', 'RestaurantPreviewDismissStaffResponse'],
    dismissStaff: ['restaurantpb.RestaurantStaffService', 'DismissStaff', 'RestaurantDismissStaffRequest', 'RestaurantDismissStaffResponse'],
    previewResignEmployment: ['restaurantpb.RestaurantStaffService', 'PreviewResignEmployment', 'RestaurantPreviewResignEmploymentRequest', 'RestaurantPreviewResignEmploymentResponse'],
    resignEmployment: ['restaurantpb.RestaurantStaffService', 'ResignEmployment', 'RestaurantResignEmploymentRequest', 'RestaurantResignEmploymentResponse'],
    claimWage: ['restaurantpb.RestaurantStaffService', 'ClaimWage', 'RestaurantClaimWageRequest', 'RestaurantClaimWageResponse'],
    decorRewards: ['restaurantpb.RestaurantBuildService', 'GetDecorLevelRewards', 'RestaurantGetDecorLevelRewardsRequest', 'RestaurantGetDecorLevelRewardsReply'],
    hostLearners: ['restaurantpb.RestaurantStudyService', 'GetHostLearners', 'RestaurantGetHostLearnersRequest', 'RestaurantGetHostLearnersReply'],
    studyCandidates: ['restaurantpb.RestaurantStudyService', 'GetStudyCandidates', 'RestaurantGetStudyCandidatesRequest', 'RestaurantGetStudyCandidatesReply'],
    dispatchStudy: ['restaurantpb.RestaurantStudyService', 'DispatchStudy', 'RestaurantDispatchStudyRequest', 'RestaurantDispatchStudyReply'],
    recallStudy: ['restaurantpb.RestaurantStudyService', 'RecallStudy', 'RestaurantRecallStudyRequest', 'RestaurantRecallStudyReply'],
    payStudyTuition: ['restaurantpb.RestaurantStudyService', 'PayStudyTuition', 'RestaurantPayStudyTuitionRequest', 'RestaurantPayStudyTuitionReply'],
    studyDispatches: ['restaurantpb.RestaurantStudyService', 'GetStudyDispatches', 'RestaurantGetStudyDispatchesRequest', 'RestaurantGetStudyDispatchesReply'],
    visitorView: ['restaurantpb.RestaurantService', 'GetRestaurantVisitorView', 'RestaurantGetRestaurantVisitorViewRequest', 'RestaurantGetRestaurantVisitorViewReply'],
    cleanTrash: ['restaurantpb.RestaurantSocialService', 'CleanTrash', 'RestaurantCleanTrashRequest', 'RestaurantCleanTrashReply'],
    cleanSocialItems: ['restaurantpb.RestaurantSocialService', 'CleanSocialItems', 'RestaurantCleanSocialItemsRequest', 'RestaurantCleanSocialItemsReply'],
    moochDish: ['restaurantpb.RestaurantSocialService', 'MoochDish', 'RestaurantMoochDishRequest', 'RestaurantMoochDishReply'],
    trustCheckStart: ['restaurantpb.RestaurantSocialService', 'TrustCheckStart', 'RestaurantTrustCheckStartRequest', 'RestaurantTrustCheckStartReply'],
    trustCheckDecide: ['restaurantpb.RestaurantSocialService', 'TrustCheckDecide', 'RestaurantTrustCheckDecideRequest', 'RestaurantTrustCheckDecideReply'],
    trustCheckMarkViewed: ['restaurantpb.RestaurantSocialService', 'TrustCheckMarkViewed', 'RestaurantTrustCheckMarkViewedRequest', 'RestaurantTrustCheckMarkViewedReply'],
    buildInventory: ['restaurantpb.RestaurantBuildService', 'GetBuildInventory', 'RestaurantGetBuildInventoryRequest', 'RestaurantGetBuildInventoryReply'],
    furnitureLimits: ['restaurantpb.RestaurantBuildService', 'GetFurnitureLimits', 'RestaurantGetFurnitureLimitsRequest', 'RestaurantGetFurnitureLimitsReply'],
    previewLayout: ['restaurantpb.RestaurantBuildService', 'PreviewSaveLayout', 'RestaurantPreviewSaveLayoutRequest', 'RestaurantPreviewSaveLayoutReply'],
    saveLayout: ['restaurantpb.RestaurantBuildService', 'SaveLayout', 'RestaurantSaveLayoutRequest', 'RestaurantSaveLayoutReply'],
    upgradeFurniture: ['restaurantpb.RestaurantBuildService', 'UpgradeFurniture', 'RestaurantUpgradeFurnitureRequest', 'RestaurantUpgradeFurnitureReply'],
    tasks: ['taskpb.TaskService', 'TaskInfo', 'TaskInfoRequest', 'TaskInfoReply'],
    claimTask: ['taskpb.TaskService', 'ClaimTaskReward', 'ClaimTaskRewardRequest', 'ClaimTaskRewardReply'],
    bag: ['itempb.ItemService', 'GetBag', 'RestaurantGetBagRequest', 'RestaurantGetBagReply'],
    bagTabs: ['itempb.ItemService', 'GetBagTab', 'RestaurantGetBagTabRequest', 'RestaurantGetBagTabReply'],
    fullBag: ['itempb.ItemService', 'Bag', 'BagRequest', 'BagReply'],
    useItem: ['itempb.ItemService', 'Use', 'UseRequest', 'UseReply'],
    claimDailyReward: ['taskpb.TaskService', 'ClaimDailyReward', 'ClaimDailyRewardRequest', 'ClaimDailyRewardReply'],
    enterFriend: ['visitpb.VisitService', 'EnterScene', 'RestaurantEnterSceneRequest', 'RestaurantEnterSceneReply'],
    leaveFriend: ['visitpb.VisitService', 'LeaveScene', 'RestaurantLeaveSceneRequest', 'RestaurantLeaveSceneReply'],
    mallProfiles: ['mallpb.MallService', 'GetMallProfiles', 'GetMallProfilesRequest', 'GetMallProfilesReply'],
    mallList: ['mallpb.MallService', 'GetMallListBySlotType', 'GetMallListBySlotTypeRequest', 'GetMallListBySlotTypeResponse'],
    mallBuy: ['mallpb.MallService', 'Purchase', 'PurchaseRequest', 'PurchaseResponse'],
    // ranchpb.ReportShareRequest 与官方 gamepb.sharepb.ReportShareRequest 线格式一致（share_id/params/channel/doc_id）。
    reportShare: ['sharepb.ShareService', 'ReportShare', 'RanchReportShareRequest', 'RanchReportShareReply'],
    activityList: ['activitypb.ActivityService', 'List', 'ActivityListRequest', 'ActivityListReply'],
    activityOperate: ['activitypb.ActivityService', 'Operate', 'RestaurantActivityOperateRequest', 'ActivityOperateReply'],
};

async function rpc(
    route: string,
    input: any = {},
    writing = false,
    options?: { expectedErrorCodes?: readonly number[] },
): Promise<any> {
    const round = currentRound();
    const cleanup = route === 'leaveFriend';
    const count = writing && !cleanup && route !== 'enterFriend';
    if (round && !cleanup) checkpoint(count);
    const entry = ROUTES[route];
    if (!entry) throw error('RESTAURANT_UNKNOWN_ROUTE', `未知餐厅协议：${route}`);
    const [service, method, requestKey, replyKey] = entry;
    const requestType = types[requestKey];
    const replyType = types[replyKey];
    if (!requestType || !replyType) throw error('RESTAURANT_PROTO_MISSING', `餐厅协议类型缺失：${method}`);
    const body = requestType.encode(requestType.fromObject(input)).finish();
    const context = getAmbientSendContext();
    let sent = false;
    let reply;
    try {
        reply = await network.sendMsgAsync(`gamepb.${service}`, method, body, {
            ...(options?.expectedErrorCodes?.length ? { expectedErrorCodes: options.expectedErrorCodes } : {}),
            beforeSend: () => cleanup ? null : (round && guard(count)) || context?.check(`gamepb.${service}`, method) || null,
            onSent: () => {
                sent = true;
                if (round && count) round.writes++;
                if (writing) context?.onSent(`gamepb.${service}`, method);
            },
        });
    } catch (cause: any) {
        // 内层的兼容回退和批量循环也必须停止；已发出的写请求不能视为未发送。
        if (round && !cleanup) {
            if (writing && sent && cause?.name !== 'GatewayError') {
                if (cause instanceof Error) Object.assign(cause, { outcomeUnknown: true });
            } else stopOnGatewayYield(cause);
        }
        throw cause;
    }
    try {
        const decoded = replyType.decode(reply.body);
        if (route === 'get') {
            const settlement = decoded?.restaurant?.offline_settlement;
            recordOfflineSettlement(settlement);
            const settlementCoin = Number(settlement?.coin) || 0;
            if (settlementCoin > 0) {
                try {
                    const { applyRestaurantCurrencyDeltas } = require('../currency-ledger');
                    applyRestaurantCurrencyDeltas(String(process.env.FARM_ACCOUNT_ID || ''), [], [
                        { itemId: 1034, amount: settlementCoin },
                    ], {
                        key: 'restaurant.offline_income',
                        label: '餐厅离线收入',
                        summary: '餐厅离线收入',
                    });
                } catch { /* 旁路流水记录失败不影响餐厅读取 */ }
            }
        }
        return decoded;
    } catch (decodeErr: any) {
        if (route === 'activityList') {
            return decodeRestaurantActivityListFallback(reply.body, replyType);
        }
        if (route === 'activityOperate') {
            return decodeRestaurantActivityOperateFallback(reply.body, replyType);
        }
        throw decodeErr;
    }
}

function isUnlocked(): boolean {
    const ids = network.getUserState().unlockedSceneIds;
    return Array.isArray(ids) && ids.includes(3);
}

/** 餐厅是独立游戏场景（scene 3），所有餐厅协议都在该场景内串行执行，并在结束后恢复原场景。 */
async function inScene<T>(run: (scene: any) => Promise<T>, query?: { deadline: number }): Promise<T> {
    if (currentRound?.()) {
        checkpoint();
        return run(null);
    }
    const queuedAt = Date.now();
    let startedAt = 0;
    let enteredAt = 0;
    let finishedAt = 0;
    let restored = true;
    let success = false;
    const execute = async () => {
        startedAt = Date.now();
        const previous = Number(network.getUserState().globalSceneId) || 1;
        const socket = network.getWs();
        let result: any;
        try {
            const scene = previous === 3 ? null : await network.loginGameScene(3);
            enteredAt = Date.now();
            result = await run(scene);
            success = true;
            return result;
        } finally {
            finishedAt = Date.now();
            if (previous !== 3 && network.getWs() === socket) {
                restored = false;
                let lastError: any = null;
                for (let attempt = 0; attempt < 2 && !restored; attempt++) {
                    try {
                        await runWithSendContext({ check: () => null, onSent: () => {} }, () => network.loginGameScene(previous));
                        restored = true;
                    } catch (retryError: any) {
                        lastError = retryError;
                        logWarn('餐厅', `恢复场景 ${previous} 重试仍失败：${retryError.message}`, { module: 'restaurant', event: 'restaurant_scene_restore_retry', result: 'error' });
                    }
                }
                if (!restored) {
                    logWarn('餐厅', `恢复场景 ${previous} 失败：${lastError?.message || lastError}`, { module: 'restaurant', event: 'restaurant_scene_restore', result: 'error' });
                    if (result && typeof result === 'object') {
                        Object.assign(result, { sceneRestored: false, refreshRequired: true, notice: '场景恢复未确认，请刷新页面核对操作结果' });
                    }
                }
            }
        }
    };
    try {
        return await runExclusiveAutomationTask('restaurant.scene', execute, query
            ? { interactive: true, skipGap: true, deadline: query.deadline }
            : {});
    } finally {
        if (query) {
            const now = Date.now();
            const queueMs = (startedAt || now) - queuedAt;
            const enterMs = startedAt ? (enteredAt || finishedAt || now) - startedAt : 0;
            const readMs = enteredAt ? (finishedAt || now) - enteredAt : 0;
            const restoreMs = finishedAt ? now - finishedAt : 0;
            const result = !startedAt ? 'queue_timeout' : !enteredAt ? 'enter_failed'
                : !success ? 'read_failed' : !restored ? 'restore_failed' : 'success';
            const resultLabel: Record<string, string> = {
                success: '成功',
                queue_timeout: '排队超时',
                enter_failed: '进入失败',
                read_failed: '读取失败',
                restore_failed: '恢复失败',
            };
            const write = result === 'success' ? log : logWarn;
            write('餐厅', `读取餐厅${resultLabel[result] || result}，排队 ${queueMs}ms，进入 ${enterMs}ms，读取 ${readMs}ms，恢复 ${restoreMs}ms`, {
                module: 'restaurant', event: 'restaurant_read', result, queueMs, enterMs, readMs, restoreMs,
            });
        }
    }
}

module.exports = { rpc, inScene, isUnlocked, error, ROUTES, recordOfflineSettlement, getLastOfflineSettlement, resetOfflineSettlementCache };
