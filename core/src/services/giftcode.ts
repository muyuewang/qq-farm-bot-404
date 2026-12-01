export {};

/**
 * 口令 / 礼包码兑换（游戏内：设置 → 口令码兑换）。
 *
 * 协议证据见 core/src/proto/giftcode.proto：
 *   请求 RedeemGiftCode { code = 1 }
 *   失败回包 body 为空，错误码在网关 meta（1048002 礼包码无效或不存在）
 *   成功回包结构未抓到，items 字段是按同协议族推断的，所以解码做了三层兜底。
 *
 * 设计取舍：
 *   - 兑换是写操作，且服务端对「同一码重复兑换」有自己的判定，所以本层不做重试，
 *     失败就把服务端的中文文案原样抛给上层——比自造文案准确。
 *   - 超时 / 连接中断时无法确定服务端是否已经处理，标 outcomeUnknown，
 *     让面板提示「去背包确认，别急着重试」，而不是报「失败」诱导重兑。
 *   - 不同账号的兑换由路由层串行调度（见 controllers/admin/giftcode-routes.ts），
 *     这里只负责「一个账号、一次兑换」，保持无状态，方便单测桩掉 sendMsgAsync。
 */

const { sendMsgAsync, GatewayError } = require('../utils/network');
const { types } = require('../utils/proto');
const { getItemById, getItemImageById } = require('../config/gameConfig');

// 服务端错误码 → 面板提示。只覆盖已经实测到的码，其它一律回服务端原文案。
const ERROR_HINTS: Record<number, string> = {
    1048002: '礼包码无效或不存在',
};

const MAX_CODE_LENGTH = 64;

/** 回包里的一个奖励条目。name / image 由本地配置表补齐，查不到时退回「物品#id」。 */
export interface GiftCodeRewardItem {
    id: number;
    count: number;
    name: string;
    image: string;
}

export interface DecodedRedeemReply {
    items: GiftCodeRewardItem[];
    message: string;
    bodyBytes: number;
}

export interface GiftCodeRedeemResult {
    code: string;
    items: GiftCodeRewardItem[];
    message: string;
    bodyBytes: number;
}

class GiftCodeError extends Error {
    code: string;
    serverCode: number;
    /** true 表示「请求发出去了但没等到结果」，兑换可能已经生效。 */
    outcomeUnknown: boolean;

    constructor(code: string, message: string, serverCode = 0, outcomeUnknown = false) {
        super(message);
        this.name = 'GiftCodeError';
        this.code = code;
        this.serverCode = serverCode;
        this.outcomeUnknown = outcomeUnknown;
    }
}

function giftCodeError(code: string, message: string, serverCode = 0, outcomeUnknown = false): GiftCodeError {
    return new GiftCodeError(code, message, serverCode, outcomeUnknown);
}

/** 去掉首尾空白（含全角空格与零宽字符），服务端按原文匹配，不做大小写折叠。 */
function normalizeCode(raw: unknown): string {
    const text = String(raw ?? '')
        .replace(/[\u3000\u00a0\u200b-\u200d\ufeff]/g, ' ')
        .trim();
    if (!text) throw giftCodeError('GIFT_CODE_EMPTY', '请输入口令码');
    if (text.length > MAX_CODE_LENGTH) throw giftCodeError('GIFT_CODE_TOO_LONG', `口令码超过 ${MAX_CODE_LENGTH} 位`);
    return text;
}

function readVarint(buffer: Buffer, start: number): { value: number; next: number } | null {
    let value = 0;
    let shift = 0;
    let cursor = start;
    while (cursor < buffer.length) {
        const byte = buffer[cursor];
        cursor += 1;
        value += (byte & 0x7f) * (2 ** shift);
        if ((byte & 0x80) === 0) return { value, next: cursor };
        shift += 7;
        if (shift > 63) return null;
    }
    return null;
}

function toPositiveInt(value: any): number {
    const num = Number(value);
    return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

function formatRewardItem(raw: any): GiftCodeRewardItem | null {
    const id = toPositiveInt(raw?.id);
    const count = toPositiveInt(raw?.count);
    if (id <= 0 || count <= 0) return null;
    let name = '';
    let image = '';
    try {
        name = String(getItemById(id)?.name || '').trim();
        image = String(getItemImageById(id) || '').trim();
    } catch {
        // 配置表未加载时不影响兑换结果展示，只少了名字和图标。
    }
    return { id, count, name: name || `物品#${id}`, image };
}

/** 只接受短的、可打印的 UTF-8 文本，避免把二进制误当成服务端文案。 */
function tryDecodePrintable(bytes: Buffer): string {
    if (!bytes || bytes.length === 0 || bytes.length > 600) return '';
    let text = '';
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
    } catch {
        return '';
    }
    if (!text || text.length > 200) return '';
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) return '';
    }
    return text;
}

/**
 * 解兑换回包。三层兜底，从强到弱：
 *   1. 按 RedeemGiftCodeReply 结构解（items 字段是推断的，见 proto 注释）
 *   2. 结构解不出东西时，按 wire 逐个扫 length-delimited 字段，每个都试着解 corepb.Item
 *   3. 还解不出物品的字段，尝试当 UTF-8 文案解
 * 任何一层都不抛错——回包结构未知不能影响「兑换成功」这个结论。
 */
function decodeRedeemReply(replyBody: Buffer | Uint8Array | null | undefined): DecodedRedeemReply {
    const buffer = replyBody ? Buffer.from(replyBody) : Buffer.alloc(0);
    if (buffer.length === 0) return { items: [], message: '', bodyBytes: 0 };

    const items: GiftCodeRewardItem[] = [];
    let decodeFailed = false;

    try {
        const reply: any = types.GiftCodeRedeemReply.decode(buffer);
        for (const raw of reply?.items || []) {
            const item = formatRewardItem(raw);
            if (item) items.push(item);
        }
    } catch {
        decodeFailed = true;
    }

    let message = '';
    if (decodeFailed || items.length === 0) {
        let cursor = 0;
        while (cursor < buffer.length) {
            const tag = readVarint(buffer, cursor);
            if (!tag) break;
            cursor = tag.next;
            const wire = tag.value & 7;

            if (wire === 0) {
                const field = readVarint(buffer, cursor);
                if (!field) break;
                cursor = field.next;
            } else if (wire === 1) {
                if (cursor + 8 > buffer.length) break;
                cursor += 8;
            } else if (wire === 5) {
                if (cursor + 4 > buffer.length) break;
                cursor += 4;
            } else if (wire === 2) {
                const lengthField = readVarint(buffer, cursor);
                if (!lengthField) break;
                const start = lengthField.next;
                const size = lengthField.value;
                if (size < 0 || start + size > buffer.length) break;
                const chunk = buffer.subarray(start, start + size);
                let matched: GiftCodeRewardItem | null = null;
                if (types.CoreItem && chunk.length > 0) {
                    try {
                        matched = formatRewardItem(types.CoreItem.decode(chunk));
                    } catch {
                        matched = null;
                    }
                }
                if (matched) items.push(matched);
                else if (!message) message = tryDecodePrintable(chunk);
                cursor = start + size;
            } else {
                // 不认识的 wire 类型无法安全跳过，就地停手。
                break;
            }
        }
    }

    return { items, message, bodyBytes: buffer.length };
}

/** 网关明确拒绝（有业务码）还是「不知道结果」（超时/中断）。 */
function isOutcomeUnknown(serverCode: number, message: string): boolean {
    if (serverCode > 0) return false;
    return /请求超时.*stage=pending|请求被中断|连接已关闭|连接关闭|连接已断开|连接已清理/.test(message);
}

function formatRewardSummary(items: GiftCodeRewardItem[]): string {
    return items.map(item => `${item.name}x${item.count}`).join('、');
}

/**
 * 兑换一个口令码。
 * 成功返回 { code, items, message, bodyBytes }；失败抛 GiftCodeError
 * （业务拒绝带 serverCode，超时/中断带 outcomeUnknown）。
 */
function createGiftCodeService(deps: {
    sendMsgAsync: (service: string, method: string, body: Uint8Array, options?: any) => Promise<{ body: Buffer }>;
    GatewayError?: any;
}) {
    const { sendMsgAsync } = deps;

    async function redeemGiftCode(rawCode: unknown): Promise<GiftCodeRedeemResult> {
        const code = normalizeCode(rawCode);
        const body: Uint8Array = types.GiftCodeRedeemRequest.encode(
            types.GiftCodeRedeemRequest.create({ code }),
        ).finish();

        let replyBody: Buffer;
        try {
            const reply = await sendMsgAsync('gamepb.giftcode.GiftCodeService', 'RedeemGiftCode', body, {
                // 1048002 是业务拒绝，在这里映射成可读文案，不让网络层当异常记日志。
                expectedErrorCodes: [1048002],
            });
            replyBody = Buffer.from(reply.body || []);
        } catch (error: any) {
            // errorMessage 是网关错误自带的原文案，可能为空串；用 ?? 而不是 ||
            // 才能把「有该字段但为空」和「没有该字段」区分开，否则会回落到整条 Error.message。
            const rawMessage = String(error?.errorMessage ?? error?.message ?? '').trim();
            const serverCode = Number(error?.code) || 0;

            if (serverCode > 0) {
                // 业务拒绝（非法码 / 已兑换 / 过期）：面板可以据此不重试。
                const message = rawMessage.replace(/^[^\s]*错误:\s*code=\d+\s*/, '')
                    || ERROR_HINTS[serverCode]
                    || '兑换失败';
                throw giftCodeError('GIFT_CODE_REJECTED', message, serverCode);
            }
            // 没有业务码但超时/中断：请求可能已经到了服务端并生效，不能当失败处理。
            if (isOutcomeUnknown(0, rawMessage)) {
                throw giftCodeError('GIFT_CODE_OUTCOME_UNKNOWN', '未收到兑换结果，可能已兑换成功，请先检查背包或邮件', 0, true);
            }
            throw error;
        }

        // 网关没报错就算成功：奖励可能在 body 的 items，也可能直接发邮件。
        const decoded = decodeRedeemReply(replyBody);
        return {
            code,
            items: decoded.items,
            message: decoded.message || (decoded.items.length > 0 ? '兑换成功' : '兑换成功，请留意背包或邮箱'),
            bodyBytes: decoded.bodyBytes,
        };
    }

    return { redeemGiftCode, formatRewardSummary };
}

const defaultService = createGiftCodeService({ sendMsgAsync, GatewayError });

module.exports = {
    ...defaultService,
    createGiftCodeService,
    normalizeCode,
    decodeRedeemReply,
    formatRewardItem,
    formatRewardSummary,
    GiftCodeError,
};
