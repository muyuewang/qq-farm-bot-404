/**
 * 密友「关系类型」与「称谓」选项的唯一配置源。
 *
 * 这两组数据服务端没有下发接口：游戏客户端在「选择关系」「选择称谓」面板里
 * 直接写死 UI，协议只接收数字 / 字符串。为了前端不写死，统一收在这里，
 * 由 `GET /api/close-friend/options` 下发给页面。
 *
 * 数据来源（2026-12-05 解包 QQ 小程序，XOR 解密后的明文配置表）：
 *   - 关系：mainscene/FriendIntimacyRelation
 *     1 恋人（上限 1 人）/ 2 姐妹 / 3 兄弟 / 4 农友（各 5 人），全部要求亲密度满 100。
 *     此前按客户端面板顺序推断成「2 农友 / 4 姐妹」是错的，已按配置表纠正。
 *   - 称谓：mainscene/FriendIntimacyRemark，4 种关系各 8 项，共 32 项。
 *   - 等级：mainscene/FriendIntimacyLevel，Lv1 100 / Lv2 400 / Lv3 700 / Lv4 1000，
 *     Lv4 解锁「帮收、帮种」特权（FriendIntimacyLevelPrivilege）。
 */

export interface CloseFriendRelationOption {
    type: number;
    name: string;
    /** 是否已由抓包或客户端配置表确证 */
    verified: boolean;
    /** 该关系最多可建立的人数（配置表 max_count） */
    maxCount: number;
    /** 建立该关系所需的最低亲密度（配置表 min_intimacy） */
    minIntimacy: number;
}

export interface CloseFriendRemarkOptionGroup {
    relationType: number;
    relationName: string;
    options: string[];
}

/** 关系类型 → 中文名，顺序与配置表 id 一致。 */
export const RELATION_CATALOG: CloseFriendRelationOption[] = [
    { type: 1, name: '恋人', verified: true, maxCount: 1, minIntimacy: 100 },
    { type: 2, name: '姐妹', verified: true, maxCount: 5, minIntimacy: 100 },
    { type: 3, name: '兄弟', verified: true, maxCount: 5, minIntimacy: 100 },
    { type: 4, name: '农友', verified: true, maxCount: 5, minIntimacy: 100 },
];

export const RELATION_TYPE_NAMES: Record<number, string> = Object.fromEntries(
    RELATION_CATALOG.map(item => [item.type, item.name]),
);

/** 称谓必须落在对应关系的选项里，服务端只存字符串，不做校验。 */
export const REMARK_CATALOG: Array<{ relationType: number; options: string[] }> = [
    { relationType: 1, options: ['恋人', '小宝贝', '亲爱的', '死鬼', '媳妇', '老婆', '护主犬', '偷心大盗'] },
    { relationType: 2, options: ['姐妹', '闺蜜', '塑料姐妹', '哈基蜜', '鸭头', '臭宝儿', '宝子', '亲亲'] },
    { relationType: 3, options: ['兄弟', '老弟', '好厚米', '义父', '逆子', '哥儿们', '老铁', '狐朋狗友'] },
    { relationType: 4, options: ['农友', '大冤种', '组织成员', '臭宝', '搭子', '仓兜兜', '大腿', '死党'] },
];

export function getCloseFriendOptions() {
    return {
        relations: RELATION_CATALOG.map(item => ({ ...item })),
        remarks: REMARK_CATALOG.map(item => ({
            relationType: item.relationType,
            relationName: RELATION_TYPE_NAMES[item.relationType] || '',
            options: [...item.options],
        })) as CloseFriendRemarkOptionGroup[],
        levels: [
            { level: 1, intimacyNeed: 100, unlockDesc: '获得密友专属帮助提示框' },
            { level: 2, intimacyNeed: 400, unlockDesc: '获得密友专属头像框' },
            { level: 3, intimacyNeed: 700, unlockDesc: '获得密友专属铭牌' },
            { level: 4, intimacyNeed: 1000, unlockDesc: '解锁密友帮收、帮种功能' },
        ],
    };
}
