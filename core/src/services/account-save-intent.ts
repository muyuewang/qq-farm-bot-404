export {};

/**
 * 账号身份 = platform + 稳定的游戏侧标识。
 *
 * 备注名是用户可重复填写的展示字段，两个不同区服/平台的账号完全可能同名，
 * 不能拿它当身份键，否则新增账号会静默覆盖已有账号的 platform 与 code。
 * 这里只认平台内唯一的标识：gid > 微信 openid > QQ uin。
 */
export interface AccountIdentityLike {
    id?: unknown;
    name?: unknown;
    platform?: unknown;
    gid?: unknown;
    openid?: unknown;
    uin?: unknown;
    qq?: unknown;
}

export interface AccountIdentityFields {
    platform: string;
    gid: string;
    openid: string;
    uin: string;
}

export interface AccountIdentity extends AccountIdentityFields {
    /** 用于日志/断言的脱敏键，形如 wx:openid:xxxx，不落库。 */
    key: string;
}

export type AccountSaveMatch = 'id' | 'identity' | 'none';

export interface AccountSaveIntent {
    isUpdate: boolean;
    updateId: string;
    /** id：用户在明确账号上重新登录；identity：扫码身份命中已有账号；none：新建。 */
    match: AccountSaveMatch;
    /** 同名备注已存在，但本次仍按新账号创建；用于日志和面板提示。 */
    duplicateName: boolean;
    /** 后端解析出的请求身份；无稳定标识时为空对象。 */
    identity: AccountIdentityFields;
}

const EMPTY_IDENTITY: AccountIdentityFields = { platform: '', gid: '', openid: '', uin: '' };

export function normalizePlatform(value: unknown): string {
    const platform = String(value ?? '').trim().toLowerCase();
    return platform || 'qq';
}

function cleanIdentityValue(value: unknown): string {
    const text = String(value ?? '').trim();
    if (!text || text === '0' || text === 'undefined' || text === 'null') return '';
    return text;
}

export function resolveAccountIdentity(input: AccountIdentityLike | null | undefined): AccountIdentity | null {
    const source = input || {};
    const identity: AccountIdentityFields = {
        platform: normalizePlatform(source.platform),
        gid: cleanIdentityValue(source.gid),
        openid: cleanIdentityValue(source.openid),
        uin: cleanIdentityValue(source.uin) || cleanIdentityValue(source.qq),
    };
    if (identity.gid) return { ...identity, key: `${identity.platform}:gid:${identity.gid}` };
    if (identity.openid) return { ...identity, key: `${identity.platform}:openid:${identity.openid}` };
    if (identity.uin) return { ...identity, key: `${identity.platform}:uin:${identity.uin}` };
    return null;
}

/** 两个身份必须平台一致，且至少有一个稳定标识相等；备注名不参与比较。 */
export function isSameAccountIdentity(left: AccountIdentityLike | null | undefined, right: AccountIdentityLike | null | undefined): boolean {
    const a = resolveAccountIdentity(left);
    const b = resolveAccountIdentity(right);
    if (!a || !b || a.platform !== b.platform) return false;
    return (['gid', 'openid', 'uin'] as const).some(field => !!a[field] && a[field] === b[field]);
}

/**
 * 解析“保存账号”请求的真实意图。
 *
 * - 显式 id：用户在某个已有账号上执行重新登录，直接更新该账号。
 * - 扫码身份命中同平台已有账号：同一游戏账号重新登录，更新凭据而不是新建。
 * - 其余情况（含备注同名但身份不同）：一律新建账号。
 */
export function resolveAccountSaveIntent(input: {
    requestedId?: unknown;
    requestedName?: string;
    accounts?: AccountIdentityLike[];
    identity?: AccountIdentityLike | null;
    /** 允许调用方补充存储层之外的身份（如微信凭据库里的 openid）。 */
    identityOf?: (account: AccountIdentityLike) => AccountIdentityLike | null;
}): AccountSaveIntent {
    const requestedId = String(input.requestedId ?? '').trim();
    const requestedName = String(input.requestedName || '').trim();
    const accounts = Array.isArray(input.accounts) ? input.accounts : [];
    const duplicateName = !!requestedName && accounts
        .some(account => String(account?.name || '').trim() === requestedName);
    const requestedIdentity = resolveAccountIdentity(input.identity);
    const identity: AccountIdentityFields = requestedIdentity
        ? {
            platform: requestedIdentity.platform,
            gid: requestedIdentity.gid,
            openid: requestedIdentity.openid,
            uin: requestedIdentity.uin,
        }
        : { ...EMPTY_IDENTITY };

    if (requestedId) {
        return { isUpdate: true, updateId: requestedId, match: 'id', duplicateName, identity };
    }
    if (requestedIdentity) {
        const identityOf = typeof input.identityOf === 'function' ? input.identityOf : (account: AccountIdentityLike) => account;
        const matched = accounts.find((account) => {
            const current = identityOf(account);
            return !!current && isSameAccountIdentity(current, requestedIdentity);
        });
        const matchedId = String((matched && matched.id) || '').trim();
        if (matchedId) {
            return { isUpdate: true, updateId: matchedId, match: 'identity', duplicateName, identity };
        }
    }
    return { isUpdate: false, updateId: '', match: 'none', duplicateName, identity };
}
