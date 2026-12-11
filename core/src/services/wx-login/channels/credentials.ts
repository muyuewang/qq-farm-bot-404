export {};

import crypto from 'node:crypto';
import { httpRequest, numericCode, parseJson } from './http';

const YYB_HOST = 'https://yybadaccess.3g.qq.com';
export const YYB_LOGIN_BUFFER_URL = `${YYB_HOST}/pc_yyb_auth/pcyyb_get_wx_login_buffer_auth`;
export const YYB_REFRESH_URL = `${YYB_HOST}/pc_yyb/pcyyb_refresh_token`;
export const YYB_REFRESH_TOKEN_URL = `${YYB_HOST}/pc_yyb_auth/pcyyb_refresh_token_auth`;
export const YYB_CHECK_LOGIN_URL = `${YYB_HOST}/pc_yyb/pcyyb_check_login`;
export const SYZS_REFRESH_URL = `${YYB_HOST}/v3/syzs_refresh_token`;
export const SYZS_CHECK_LOGIN_URL = `${YYB_HOST}/v3/syzs_check_login`;
/** pc_yyb_auth 业务头使用的签名口令（公开脚本常量，不是用户凭据）。 */
export const AUTH_ACCESS_KEY = 'wgrdg373hy26ww2';

export interface TokenSet {
    openid: string;
    accessToken: string;
    refreshToken: string;
    loginType: string;
    expiresIn: number;
    expiresAt: number;
    refreshBusiness: string;
}

export function signBody(body: string, nonce: string, timestamp: string, key: string): string {
    return crypto.createHash('md5').update(`${body}${timestamp}${key}${nonce}`).digest('hex');
}

function firstString(source: Record<string, any>, ...keys: string[]): string {
    for (const key of keys) {
        const value = source?.[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return '';
}

function firstInt(source: Record<string, any>, ...keys: string[]): number {
    for (const key of keys) {
        const parsed = Number.parseInt(String(source?.[key] ?? ''), 10);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return 0;
}

export interface TokenResponse {
    code: number | null;
    message: string;
    accessToken: string;
    refreshToken: string;
    openid: string;
    loginType: string;
    expiresIn: number;
}

/** 刷新 / check_login 的回包解析：同时兼容 snake_case 与 syzs 的 camelCase。 */
export function parseTokenResponse(data: any): TokenResponse {
    const info = data?.user_info || data?.userInfo || {};
    const expiresIn = firstInt(info, 'expires_in', 'expiresIn');
    return {
        code: numericCode(data?.code),
        message: String(data?.msg || data?.message || '').slice(0, 200),
        accessToken: firstString(info, 'access_token', 'accessToken'),
        refreshToken: firstString(info, 'refresh_token', 'refreshToken'),
        openid: firstString(info, 'open_id', 'openId'),
        loginType: firstString(info, 'login_type', 'loginType'),
        expiresIn: expiresIn > 0 ? expiresIn : 7200,
    };
}

function cleanCookieValue(value: unknown): string {
    return String(value || '').replace(/[\r\n;]/g, '');
}

export async function requestTokenRefresh(
    tokens: Pick<TokenSet, 'openid' | 'accessToken' | 'refreshToken' | 'loginType'>,
    endpoint: string,
    business: string,
    key: string,
    timeoutMs: number,
): Promise<TokenResponse> {
    const body = JSON.stringify({
        userInfo: {
            openId: tokens.openid,
            refreshToken: tokens.refreshToken,
            accessToken: tokens.accessToken,
            loginType: tokens.loginType || 'WX',
        },
    });
    const timestamp = String(Date.now());
    const nonce = String(crypto.randomInt(0, 10000));
    const response = await httpRequest(endpoint, null, {
        method: 'POST',
        body,
        timeout: timeoutMs,
        headers: {
            'Content-Type': 'application/json',
            'Ual-Access-Businessid': business,
            'Ual-Access-Timestamp': timestamp,
            'Ual-Access-Nonce': nonce,
            'Ual-Access-Signature': signBody(body, nonce, timestamp, key),
            'Cookie': `openid=${cleanCookieValue(tokens.openid)}; accesstoken=${cleanCookieValue(tokens.accessToken)}; refreshtoken=${cleanCookieValue(tokens.refreshToken)}`,
        },
    });
    if (response.status < 200 || response.status >= 300) {
        throw new Error(`credential endpoint HTTP ${response.status}`);
    }
    return parseTokenResponse(parseJson(response.body));
}
