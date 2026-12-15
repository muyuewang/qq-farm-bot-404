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
import { wsPing } from './ws';
import { probeCallback } from './callback-probe';
import { getAppstoreDeviceCookies, getDeviceGuid } from './device-identity';

/** 应用宝宿主与小游戏运行时身份。 */
export const APPSTORE_APP_ID = 'wxd44977328b36e647';
const YYB_HOST = 'https://yybadaccess.3g.qq.com';
const CALLBACK_URL = `${YYB_HOST}/pc_yyb/pcyyb_oauth`;
const LOGIN_BUFFER_URL = `${YYB_HOST}/pc_yyb_auth/pcyyb_get_wx_login_buffer_auth`;
const USER_INFO_URL = `${YYB_HOST}/pc_yyb/pcyyb_get_user_info`;
/** 桌面客户端的 WebSocket 激活端点：扫码前必须先注册 guid，否则 OAuth 回调 403。
 *  wss 主机是 yybadaccessuse（多一个 use），与 HTTP 的 yybadaccess 不是同一个主机。 */
const SUBSCRIBE_URL = 'wss://yybadaccessuse.3g.qq.com/pcyyb/subscribe';
/** 官方应用宝客户端请求头（来自 2026-12-15 应用宝扫码抓包）。
 *  二维码页、轮询、OAuth 回调都使用同一串完整 CEF UA；只写短 UA 会让网关回调失败。 */
export const YYB_CLIENT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0 CefView/1.0 (Windows; en-us) YYBAppClient/5.10.8100.6910 Safari/537.36';
/** 官方二维码 iframe 从应用宝个人页发起，回调则从微信授权页发起。 */
export const YYB_QR_REFERER = 'https://pc.yyb.qq.com/';
export const WEIXIN_REFERER = 'https://open.weixin.qq.com/';
/** 官方二维码页内嵌样式：隐藏标题与状态栏，纯展示用，不参与授权。 */
const QR_EMBED_HREF = 'data:text/css;base64,' + Buffer.from(
    '\n.impowerBox .qrcode {width: 160px;margin-top:25px}\n' +
    '.impowerBox .title {display: none;}\n' +
    '.impowerBox .info {width: 206px;}\n' +
    '.status_icon {display: none}\n' +
    '.impowerBox .status {text-align: center;}\n' +
    '.js_quick_login {margin-top: 20px}\n',
).toString('base64');
/** 官方网页脚本里的 Ual-Access 签名口令，非用户凭据。 */
const LOGIN_BUFFER_ACCESS_KEY = 'wgrdg373hy26ww2';
const DEFAULT_EXPIRES_IN_SECONDS = 7200;
const GUID_REGISTER_TIMEOUT_MS = 12_000;

/** 32 位小写十六进制 guid，与桌面客户端形态一致。 */
export function newAppStoreGuid(): string {
    return crypto.randomBytes(16).toString('hex');
}

/**
 * 通过 subscribe 网关注册 guid：TLS WebSocket 发 PING 控制帧
 * （负载 {"guid":"<guid>","type":2}），收到 PONG 才算激活。
 * 未注册的 guid 在 OAuth 回调会被网关直接拒绝（403 / -107）。
 */
export async function registerAppStoreGuid(guid: string, timeoutMs = GUID_REGISTER_TIMEOUT_MS): Promise<void> {
    const payload = JSON.stringify({ guid, type: 2 });
    try {
        await wsPing(SUBSCRIBE_URL, payload, timeoutMs);
    } catch (error: any) {
        // 归一成可归类文案；service 层会把「未收到 PONG」转成可操作的中文提示。
        const reason = /timed out|timeout/i.test(String(error?.message || error))
            ? 'WeChat client GUID registration did not receive pong'
            : `WeChat client GUID registration failed: ${String(error?.message || error).slice(0, 120)}`;
        throw new ChannelExchangeError('appstore', 'guid_register', reason);
    }
}

/** 可注入的 guid 注册入口：运行时走真实 WebSocket，测试里替换成桩。 */
export const guidRegistrar: { current: (guid: string, timeoutMs?: number) => Promise<void> } = {
    current: (guid, timeoutMs) => registerAppStoreGuid(guid, timeoutMs),
};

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

export async function fetchNickname(openid: string, accessToken: string, guid: string, timeoutMs: number): Promise<string> {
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
                'Ual-Access-Guid': guid || 'web',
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

/**
 * 应用宝渠道：二维码页、轮询与 OAuth 回调全程携带官方桌面客户端 qq.com 设备 Cookie，
 * OAuth state 固定为设备 guid（与 Cookie guid 一致）；换 buffer、刷新与手游助手共用同一套接口。
 * OAuth 网关同时校验：设备 Cookie 身份（guid/qimei/appid 等）、客户端 UA、微信 Referer。
 */
export const appstoreChannel: ScanChannel = {
    id: 'appstore',
    label: '应用宝',
    description: '微信扫码 · 需小游戏权限',
    hostAppId: APPSTORE_APP_ID,
    canRefresh: true,

    async buildOAuth(): Promise<OAuthSpec> {
        // state 用本机设备 guid：与 qq.com Cookie 里的 guid 同源，必须一致。
        const guid = getDeviceGuid();
        const params = new URLSearchParams({
            appid: APPSTORE_APP_ID,
            fast_login: '1',
            href: QR_EMBED_HREF,
            redirect_uri: `${CALLBACK_URL}?login_type=WX`,
            response_type: 'code',
            scope: 'snsapi_login,snsapi_runtime_pcsdk',
            self_redirect: 'true',
            state: guid,
        });
        return {
            url: `https://open.weixin.qq.com/connect/qrconnect?${params.toString()}`,
            state: guid,
            headers: {
                'User-Agent': YYB_CLIENT_UA,
                'Referer': YYB_QR_REFERER,
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
            },
            cookies: getAppstoreDeviceCookies(),
        };
    },

    async exchange(code: string, ctx: ExchangeContext): Promise<ChannelCredential> {
        const timeout = ctx.timeoutMs ?? 35_000;
        const guid = ctx.state;
        const host = new URL(YYB_HOST).hostname;
        const params = new URLSearchParams({ login_type: 'WX', code, state: guid });
        const callbackUrl = `${CALLBACK_URL}?${params.toString()}`;
        // 与官方抓包的回调请求逐项一致（无 Ual-Access-* 请求头，身份靠 qq.com Cookie）。
        const officialHeaders: Record<string, string> = {
            'sec-ch-ua': '"Not(A:Brand";v="8", "Chromium";v="144"',
            'sec-ch-ua-mobile': '?0',
            'sec-ch-ua-platform': '"Windows"',
            'upgrade-insecure-requests': '1',
            'User-Agent': YYB_CLIENT_UA,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
            'Referer': WEIXIN_REFERER,
            'Accept-Language': 'en-US,en;q=0.9',
            'Sec-Fetch-Site': 'same-site',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Dest': 'iframe',
            'Priority': 'u=0, i',
        };
        const paramsNoState = new URLSearchParams({ login_type: 'WX', code });
        // 默认用官方客户端形态（302 直接读 Cookie）；失败后依次尝试纯 Web 形态。
        const outcome = await probeCallback(
            'appstore',
            callbackUrl,
            timeout,
            [
                { name: 'app-official', headers: officialHeaders, followRedirects: false },
                { name: 'web-minimal', headers: { 'User-Agent': 'Mozilla/5.0' }, followRedirects: true },
                {
                    name: 'web-referer',
                    headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': WEIXIN_REFERER },
                    followRedirects: true,
                },
                { name: 'app-official-follow', headers: officialHeaders, followRedirects: true },
                {
                    name: 'web-no-state',
                    url: `${CALLBACK_URL}?${paramsNoState.toString()}`,
                    headers: { 'User-Agent': 'Mozilla/5.0' },
                    followRedirects: true,
                },
            ],
            (_res, jar) => {
                const openid = jar.get(host, 'openid') || '';
                const accessToken = jar.get(host, 'accesstoken') || '';
                if (!openid || !accessToken) return null;
                return {
                    openid,
                    accessToken,
                    refreshToken: jar.get(host, 'refreshtoken') || '',
                    loginType: jar.get(host, 'logintype') || 'WX',
                    expiresIn: positiveSeconds(jar.get(host, 'expires_in')),
                };
            },
            ctx.jar,
        );
        if (!outcome.ok || !outcome.value) {
            throw new ChannelExchangeError('appstore', 'oauth_callback', `HTTP ${outcome.status}`);
        }
        const { openid, accessToken, refreshToken, loginType, expiresIn } = outcome.value;
        const { loginBuffer, hostAppId } = await requestLoginBuffer({ openid, accessToken, refreshToken }, timeout);
        const nickname = await fetchNickname(openid, accessToken, guid, timeout);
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
            providerData: { guid },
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
