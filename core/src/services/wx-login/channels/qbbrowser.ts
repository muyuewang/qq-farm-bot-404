export {};

import { httpRequest, parseJson } from './http';
import { decode, pbBytes, pbMessage, pbVarint } from './pb';
import type { ChannelCredential, ExchangeContext, OAuthSpec, RefreshContext, ScanChannel } from './types';
import { ChannelExchangeError, loginBufferHostAppId } from './types';

const OAUTH_APP_ID = 'wx0dbc1ae97f156c38';
const HOST_APP_ID = 'wx0dbc1ae97f156c38';
const CALLBACK_URL = 'https://go.browser.qq.com/wx-login.html';
const PB_PROXY_URL = 'https://pbprxpc.qq.com/';
const WX_SERVANT = 'trpc.mtt.wx_auth.wx_auth';
const BUFFER_URL = 'https://kde.qq.com/trpc.ad.wx_oauth_svr.WxOauthHttpSvr/GetWxLoginBuffer';
const DEFAULT_EXPIRES_IN_SECONDS = 7200;

interface QbAuthResult {
    openid: string;
    unionid: string;
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
}

/** PBProxy 是 4 字节大端长度前缀 + trpc 信封 + 业务 body。 */
function frame(packet: Buffer): Buffer {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(packet.length + 4, 0);
    return Buffer.concat([head, packet]);
}

async function callProxy(method: string, body: Buffer, timeoutMs: number): Promise<Buffer> {
    const packet = Buffer.concat([
        pbVarint(1, 100),
        pbBytes(2, WX_SERVANT),
        pbBytes(3, `/${WX_SERVANT}/${method}`),
        pbBytes(4, body),
    ]);
    const response = await httpRequest(PB_PROXY_URL, null, {
        method: 'POST',
        body: frame(packet),
        timeout: timeoutMs,
        followRedirects: false,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (response.status !== 200) {
        throw new ChannelExchangeError('qbbrowser', method, `HTTP ${response.status}`);
    }
    const raw = response.body;
    if (raw.length < 5 || raw.readUInt32BE(0) !== raw.length) {
        throw new ChannelExchangeError('qbbrowser', method, 'invalid proxy frame');
    }
    const envelope = decode(raw.subarray(4));
    if (envelope.bytes(2)?.toString() !== WX_SERVANT || envelope.bytes(3)?.toString() !== method) {
        throw new ChannelExchangeError('qbbrowser', method, 'proxy route mismatch');
    }
    // proto3 会省略默认零值：字段缺失等价于 0，不能按 undefined 判成失败。
    if ((envelope.int(5) ?? 0) !== 0 || (envelope.int(7) ?? 0) !== 0) {
        throw new ChannelExchangeError('qbbrowser', method, 'proxy result rejected');
    }
    const data = envelope.bytes(4);
    if (!data || !data.length) throw new ChannelExchangeError('qbbrowser', method, 'empty proxy payload');
    return data;
}

function parseAuth(data: Buffer, method: string, previous?: QbAuthResult): QbAuthResult {
    const message = decode(data);
    const header = message.bytes(1);
    if (!header) throw new ChannelExchangeError('qbbrowser', method, 'missing auth header');
    const head = decode(header);
    const code = head.int(1);
    if (code !== 0) {
        const reauthorize = code === 40030 || code === 42002 || code === 42007;
        throw new ChannelExchangeError('qbbrowser', method, reauthorize ? 'reauthorize required' : 'credential response rejected', code ?? null);
    }
    const openid = message.bytes(2)?.toString() || '';
    const refreshToken = message.bytes(3)?.toString() || '';
    const accessToken = message.bytes(4)?.toString() || '';
    const expiresIn = message.int(5) || 0;
    const unionid = method === 'WXAuth' ? (message.bytes(7)?.toString() || '') : (previous?.unionid || '');
    if (!openid || !accessToken) throw new ChannelExchangeError('qbbrowser', method, 'identity or tokens missing');
    if (previous?.openid && previous.openid !== openid) {
        throw new ChannelExchangeError('qbbrowser', method, 'identity mismatch');
    }
    if (expiresIn > 366 * 86400) throw new ChannelExchangeError('qbbrowser', method, 'invalid token lifetime');
    const resolvedRefresh = refreshToken || previous?.refreshToken || '';
    if (!resolvedRefresh) throw new ChannelExchangeError('qbbrowser', method, 'missing refresh token');
    return {
        openid,
        unionid,
        accessToken,
        refreshToken: resolvedRefresh,
        expiresIn: expiresIn > 0 ? expiresIn : DEFAULT_EXPIRES_IN_SECONDS,
    };
}

async function requestLoginBuffer(accessToken: string, timeoutMs: number): Promise<string> {
    const response = await httpRequest(BUFFER_URL, null, {
        method: 'POST',
        timeout: timeoutMs,
        body: JSON.stringify({ access_token: accessToken, appid: HOST_APP_ID }),
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Accept': 'application/json; charset=utf-8',
        },
    });
    if (response.status !== 200) {
        throw new ChannelExchangeError('qbbrowser', 'login_buffer', `HTTP ${response.status}`);
    }
    const data = parseJson(response.body);
    const errCode = data?.err_code;
    // proto3 默认零值可能被省略；省略时仍要求票据本身通过宿主校验。
    if (errCode !== undefined && errCode !== null && Number(errCode) !== 0) {
        throw new ChannelExchangeError('qbbrowser', 'login_buffer', 'credential response rejected', Number(errCode));
    }
    const loginBuffer = String(data?.login_buffer || '').trim();
    if (!loginBuffer) throw new ChannelExchangeError('qbbrowser', 'login_buffer', 'missing login buffer');
    const hostAppId = loginBufferHostAppId(loginBuffer);
    if (hostAppId !== HOST_APP_ID) {
        throw new ChannelExchangeError('qbbrowser', 'login_buffer', 'ticket provider mismatch');
    }
    return loginBuffer;
}

export const qbbrowserChannel: ScanChannel = {
    id: 'qbbrowser',
    label: 'QQ 浏览器',
    description: '微信扫码 · 支持自动续期',
    hostAppId: HOST_APP_ID,
    canRefresh: true,

    buildOAuth(): OAuthSpec {
        const state = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
        const params = new URLSearchParams({
            appid: OAUTH_APP_ID,
            redirect_uri: CALLBACK_URL,
            response_type: 'code',
            // 缺少 snsapi_runtime_pcsdk 只能拿到普通登录态，换票会被 10002 拒绝。
            scope: 'snsapi_login,snsapi_runtime_pcsdk',
            state,
            self_redirect: 'true',
        });
        return { url: `https://open.weixin.qq.com/connect/qrconnect?${params.toString()}`, state };
    },

    async exchange(code: string, ctx: ExchangeContext): Promise<ChannelCredential> {
        const timeout = ctx.timeoutMs ?? 35_000;
        const body = Buffer.concat([
            pbMessage(2, [pbBytes(1, 'qb')]),
            pbBytes(3, code),
            pbBytes(4, HOST_APP_ID),
        ]);
        const auth = parseAuth(await callProxy('WXAuth', body, timeout), 'WXAuth');
        const loginBuffer = await requestLoginBuffer(auth.accessToken, timeout);
        const now = Date.now();
        return {
            provider: 'qbbrowser',
            openid: auth.openid,
            unionid: auth.unionid,
            nickname: '',
            loginBuffer,
            accessToken: auth.accessToken,
            refreshToken: auth.refreshToken,
            loginType: 'WX',
            expiresIn: auth.expiresIn,
            expiresAt: now + auth.expiresIn * 1000,
            observedAt: now,
            hostAppId: HOST_APP_ID,
        };
    },

    async refresh(credential: ChannelCredential, ctx: RefreshContext): Promise<ChannelCredential> {
        if (!credential.openid || !credential.refreshToken) {
            throw new ChannelExchangeError('qbbrowser', 'refresh_token', 'empty token');
        }
        const timeout = ctx.timeoutMs ?? 35_000;
        const previous: QbAuthResult = {
            openid: credential.openid,
            unionid: credential.unionid,
            accessToken: credential.accessToken,
            refreshToken: credential.refreshToken,
            expiresIn: credential.expiresIn,
        };
        const body = Buffer.concat([
            pbMessage(2, [pbBytes(1, 'qb')]),
            pbBytes(3, credential.refreshToken),
            pbBytes(4, HOST_APP_ID),
            pbBytes(5, credential.openid),
        ]);
        const auth = parseAuth(await callProxy('RefreshToken', body, timeout), 'RefreshToken', previous);
        const rotated: ChannelCredential = {
            ...credential,
            accessToken: auth.accessToken,
            refreshToken: auth.refreshToken,
            unionid: auth.unionid || credential.unionid,
            expiresIn: auth.expiresIn,
            expiresAt: Date.now() + auth.expiresIn * 1000,
            observedAt: Date.now(),
        };
        if (ctx.onRotated) await ctx.onRotated(rotated);
        const loginBuffer = await requestLoginBuffer(auth.accessToken, timeout);
        return { ...rotated, loginBuffer, hostAppId: HOST_APP_ID };
    },
};
