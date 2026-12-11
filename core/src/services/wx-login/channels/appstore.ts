export {};

import crypto from 'node:crypto';
import { httpRequest, numericCode, parseJson } from './http';
import {
    AUTH_ACCESS_KEY,
    SYZS_CHECK_LOGIN_URL,
    YYB_CHECK_LOGIN_URL,
    YYB_REFRESH_TOKEN_URL,
    requestTokenRefresh,
} from './credentials';
import type { ChannelCredential, ExchangeContext, OAuthSpec, RefreshContext, ScanChannel } from './types';
import { ChannelExchangeError, loginBufferHostAppId } from './types';

/** 应用宝宿主与小游戏运行时身份。 */
export const APPSTORE_APP_ID = 'wxd44977328b36e647';
const YYB_HOST = 'https://yybadaccess.3g.qq.com';
const CALLBACK_URL = `${YYB_HOST}/pc_yyb/pcyyb_oauth`;
const LOGIN_BUFFER_URL = `${YYB_HOST}/pc_yyb_auth/pcyyb_get_wx_login_buffer_auth`;
const USER_INFO_URL = `${YYB_HOST}/pc_yyb/pcyyb_get_user_info`;
/** 官方网页脚本里的 Ual-Access 签名口令，非用户凭据。 */
const LOGIN_BUFFER_ACCESS_KEY = 'wgrdg373hy26ww2';
const DEFAULT_EXPIRES_IN_SECONDS = 7200;

export function buildOAuthUrl(appId: string, redirectUri: string, state: string, extra: Record<string, string> = {}): OAuthSpec {
    const params = new URLSearchParams({
        appid: appId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'snsapi_login,snsapi_runtime_pcsdk',
        state,
        ...extra,
    });
    return { url: `https://open.weixin.qq.com/connect/qrconnect?${params.toString()}`, state };
}

function accessSignature(payload: string, timestamp: string, nonce: string): string {
    return crypto.createHash('md5').update(`${payload}${timestamp}${LOGIN_BUFFER_ACCESS_KEY}${nonce}`).digest('hex');
}

function cookieHeaderValue(value: unknown): string {
    return String(value || '').replace(/[\r\n;]/g, '');
}

export interface LoginBufferIdentity {
    openid: string;
    accessToken: string;
    refreshToken?: string;
}

/**
 * 用 openid + access_token 换 loginBuffer。应用宝与手游助手共用这个接口与签名，
 * 差别只在凭据来源与刷新端点；宿主 AppID 由凭据自身声明的宿主决定。
 */
export async function requestLoginBuffer(
    identity: LoginBufferIdentity,
    timeoutMs: number,
): Promise<{ loginBuffer: string; hostAppId: string }> {
    const payload = JSON.stringify({
        extInfo: {
            listS: {
                unionid: { value: [identity.openid] },
                user_id: { value: [identity.openid] },
                access_token: { value: [identity.accessToken] },
            },
            listI: { user_type: { value: [0] } },
        },
    });
    const timestamp = String(Date.now());
    const nonce = String(crypto.randomInt(1000, 10000));
    const response = await httpRequest(LOGIN_BUFFER_URL, null, {
        method: 'POST',
        body: payload,
        timeout: timeoutMs,
        headers: {
            'Content-Type': 'application/json',
            'Ual-Access-Businessid': 'pc_yyb_auth',
            'Ual-Access-Timestamp': timestamp,
            'Ual-Access-Nonce': nonce,
            'Ual-Access-Signature': accessSignature(payload, timestamp, nonce),
            'Cookie': `openid=${cookieHeaderValue(identity.openid)}; accesstoken=${cookieHeaderValue(identity.accessToken)}; refreshtoken=${cookieHeaderValue(identity.refreshToken || '')}`,
        },
    });
    if (response.status < 200 || response.status >= 300) {
        throw new ChannelExchangeError('appstore', 'login_buffer', `HTTP ${response.status}`);
    }
    let data: any;
    try {
        data = parseJson(response.body);
    } catch {
        throw new ChannelExchangeError('appstore', 'login_buffer', 'invalid JSON response');
    }
    const code = numericCode(data?.code);
    if (code !== 0) {
        throw new ChannelExchangeError('appstore', 'login_buffer', 'credential response rejected', code);
    }
    const source = data || {};
    const snake = source?.ext_info?.list_s?.login_buffer?.value;
    const camel = source?.extInfo?.listS?.loginBuffer?.value;
    const value = (Array.isArray(snake) ? snake[0] : undefined) || (Array.isArray(camel) ? camel[0] : undefined) || '';
    const loginBuffer = typeof value === 'string' ? value.trim() : '';
    if (!loginBuffer) throw new ChannelExchangeError('appstore', 'login_buffer', 'missing login buffer');
    const hostAppId = loginBufferHostAppId(loginBuffer);
    if (!hostAppId) throw new ChannelExchangeError('appstore', 'login_buffer', 'unreadable login buffer');
    return { loginBuffer, hostAppId };
}

async function fetchNickname(openid: string, accessToken: string, timeoutMs: number): Promise<string> {
    const timestamp = String(Date.now());
    const nonce = String(crypto.randomInt(0, 10000));
    const requestId = String(crypto.randomInt(1000, 10000));
    const signature = crypto.createHash('md5').update(`${timestamp}${nonce}`).digest('hex');
    try {
        const response = await httpRequest(USER_INFO_URL, null, {
            timeout: timeoutMs,
            headers: {
                'Ual-Access-Access-Token': accessToken,
                'Ual-Access-Login-Type': '2',
                'Ual-Access-Openid': openid,
                'Ual-Access-Businessid': 'pc_yyb',
                'Ual-Access-Guid': 'web',
                'Ual-Access-Nonce': nonce,
                'Ual-Access-Requestid': requestId,
                'Ual-Access-Signature': signature,
                'Ual-Access-Timestamp': timestamp,
            },
        });
        if (response.status < 200 || response.status >= 300) return '';
        const data = parseJson(response.body);
        for (const key of ['nick_name', 'nickname', 'nickName']) {
            const value = data?.[key];
            if (typeof value === 'string' && value.trim()) return value.trim();
        }
    } catch {
        // 资料查询是 best effort，失败不影响取码。
    }
    return '';
}

function positiveSeconds(value: unknown, fallback = DEFAULT_EXPIRES_IN_SECONDS): number {
    const parsed = Number.parseInt(String(value ?? ''), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** 应用宝：微信 OAuth 回调下发 cookie，再用 openid/access_token 换 loginBuffer。 */
export const appstoreChannel: ScanChannel = {
    id: 'appstore',
    label: '应用宝',
    description: '微信扫码 · 需小游戏权限',
    hostAppId: APPSTORE_APP_ID,
    canRefresh: true,

    buildOAuth() {
        return buildOAuthUrl(APPSTORE_APP_ID, `${CALLBACK_URL}?login_type=WX`, 'web', {
            fast_login: '1',
            self_redirect: 'true',
        });
    },

    async exchange(code: string, ctx: ExchangeContext): Promise<ChannelCredential> {
        const timeout = ctx.timeoutMs ?? 35_000;
        const params = new URLSearchParams({ login_type: 'WX', code, state: 'web' });
        const callback = await httpRequest(`${CALLBACK_URL}?${params.toString()}`, ctx.jar, { timeout });
        if (callback.status < 200 || callback.status >= 400) {
            // 应用宝把 OAuth 授权失败统一映射成 403/-107；这里单独标注，便于前端提示换渠道。
            throw new ChannelExchangeError('appstore', 'oauth_callback', `HTTP ${callback.status}`);
        }
        const host = new URL(YYB_HOST).hostname;
        const openid = ctx.jar.get(host, 'openid') || '';
        const accessToken = ctx.jar.get(host, 'accesstoken') || '';
        if (!openid) throw new ChannelExchangeError('appstore', 'oauth_callback', 'callback did not provide openid');
        if (!accessToken) throw new ChannelExchangeError('appstore', 'oauth_callback', 'callback did not provide access token');
        const refreshToken = ctx.jar.get(host, 'refreshtoken') || '';
        const loginType = ctx.jar.get(host, 'logintype') || 'WX';
        const expiresIn = positiveSeconds(ctx.jar.get(host, 'expires_in'));
        const { loginBuffer, hostAppId } = await requestLoginBuffer({ openid, accessToken, refreshToken }, timeout);
        const nickname = await fetchNickname(openid, accessToken, timeout);
        return {
            provider: 'appstore',
            openid,
            unionid: '',
            nickname,
            loginBuffer,
            accessToken,
            refreshToken,
            loginType,
            expiresAt: Date.now() + expiresIn * 1000,
            expiresIn,
            observedAt: Date.now(),
            hostAppId,
        };
    },

    async refresh(credential: ChannelCredential, ctx: RefreshContext): Promise<ChannelCredential> {
        if (!credential.refreshToken) {
            throw new ChannelExchangeError('appstore', 'refresh_token', 'empty token');
        }
        const timeout = ctx.timeoutMs ?? 35_000;
        const previous = {
            openid: credential.openid,
            accessToken: credential.accessToken,
            refreshToken: credential.refreshToken,
            loginType: credential.loginType,
        };
        let tokens = await requestTokenRefresh(previous, YYB_REFRESH_TOKEN_URL, 'pc_yyb_auth', AUTH_ACCESS_KEY, timeout);
        if (tokens.code === -109) {
            // -109 只是外层包装，官方 check_login 可能给出真实结论或直接轮换。
            tokens = await requestTokenRefresh(previous, YYB_CHECK_LOGIN_URL, 'pc_yyb', '', timeout);
        }
        if (tokens.code === -109) {
            tokens = await requestTokenRefresh(previous, SYZS_CHECK_LOGIN_URL, 'syzslogin', '', timeout);
        }
        if (tokens.code !== 0) {
            throw new ChannelExchangeError('appstore', 'refresh_token', 'credential response rejected', tokens.code);
        }
        const accessToken = tokens.accessToken || credential.accessToken;
        const refreshToken = tokens.refreshToken || credential.refreshToken;
        if (!accessToken) throw new ChannelExchangeError('appstore', 'refresh_token', 'response missing access_token');
        const rotated: ChannelCredential = {
            ...credential,
            accessToken,
            refreshToken,
            expiresIn: tokens.expiresIn,
            expiresAt: Date.now() + tokens.expiresIn * 1000,
            observedAt: Date.now(),
        };
        if (ctx.onRotated) await ctx.onRotated(rotated);
        const { loginBuffer, hostAppId } = await requestLoginBuffer({ openid: rotated.openid, accessToken, refreshToken }, timeout);
        return { ...rotated, loginBuffer, hostAppId };
    },
};
