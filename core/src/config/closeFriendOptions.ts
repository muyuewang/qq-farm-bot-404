/**
 * 密友「关系类型」与「称谓」选项的唯一配置源。
 *
 * 这两组数据服务端没有下发接口：游戏客户端在「选择关系」「选择称谓」面板里
 * 直接写死了 UI，协议只接收数字 / 字符串。为了前端不写死，统一收在这里，
 * 由 `GET /api/close-friend/options` 下发给页面。
 *
 * 关系类型：3=兄弟 已由抓包确证（ApplyCloseFriend 请求体 {1:gid,2:3}、回包 relation_type=3）；
 * 1/2/4 按客户端面板顺序（恋人 → 农友 → 兄弟 → 姐妹）对应，verified=false 表示推断未实证。
 * 称谓：客户端「选择称谓」给兄弟关系的是这五项，服务端只存选中的字符串。
 */

export interface CloseFriendRelationOption {
    type: number;
    name: string;
    /** 是否已被抓包确证 */
    verified: boolean;
}

export interface CloseFriendRemarkOptionGroup {
    relationType: number;
    relationName: string;
    options: string[];
}

export const RELATION_CATALOG: CloseFriendRelationOption[] = [
    { type: 1, name: '恋人', verified: false },
    { type: 2, name: '农友', verified: false },
    { type: 3, name: '兄弟', verified: true },
    { type: 4, name: '姐妹', verified: false },
];

export const RELATION_TYPE_NAMES: Record<number, string> = Object.fromEntries(
    RELATION_CATALOG.map(item => [item.type, item.name]),
);

export const REMARK_CATALOG: Array<{ relationType: number; options: string[] }> = [
    { relationType: 3, options: ['兄弟', '老弟', '好厚米', '义父', '逆子'] },
];

export function getCloseFriendOptions() {
    return {
        relations: RELATION_CATALOG.map(item => ({ ...item })),
        remarks: REMARK_CATALOG.map(item => ({
            relationType: item.relationType,
            relationName: RELATION_TYPE_NAMES[item.relationType] || '',
            options: [...item.options],
        })) as CloseFriendRemarkOptionGroup[],
    };
}
