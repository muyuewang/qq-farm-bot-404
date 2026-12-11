export {};

import crypto from 'node:crypto';
import { httpRequest, numericCode, parseJson } from './http';
import { callPcmgr, encodeVarint, readTopLevel } from './pcmgr-transport';
import type { ChannelCredential, ExchangeContext, OAuthSpec, RefreshContext, ScanChannel } from './types';
import { ChannelExchangeError, loginBufferHostAppId } from './types';

/**
 * 腾讯电脑管家渠道：扫码拿 authCode → jprx 换 accountId/loginkey →
 * 走管家原生传输取 loginBuffer（20138），并用 20042 轮换 loginkey。
 */

const OAUTH_APP_ID = 'wx5cd60c5d4817a188';
const HOST_APP_ID = 'wx5cd60c5d4817a188';
const OAUTH_REDIRECT = 'https://security.guanjia.qq.com/login';
const EXCHANGE_URL = 'https://jprx.m.qq.com/data/3078/forward';
const COMMAND_FETCH_BUFFER = 20138;
const COMMAND_RENEW_KEY = 20042;

export interface PcmgrCredential {
    accountId: number;
    loginKey: string;
    clientGuid: string;
    unionId: string;
    nickname: string;
    avatar: string;
    renewedAt: number;
    renewInterval: number;
}

function hexGuid(value?: string): string {
    const normalized = String(value || '').trim().toLowerCase();
    if (/^[0-9a-f]{32}$/.test(normalized)) return normalized;
    return crypto.randomBytes(16).toString('hex');
}

async function exchangeCode(code: string, guid: string, timeoutMs: number): Promise<PcmgrCredential> {
    // 结构移植自管家官方客户端：platType 3 / loginAccType 32 是微信小程序扫码。
    const body = JSON.stringify({
        req: { platType: 3, loginAccType: 32, authCode: code, clientGuid: guid },
    });
    const response = await httpRequest(EXCHANGE_URL, null, {
        method: 'POST',
        body,
        timeout: timeoutMs,
        headers: { 'Content-Type': 'application/json' },
    });
    if (response.status !== 200) {
        throw new ChannelExchangeError('pcmgr', 'oauth_callback', `HTTP ${response.status}`);
    }
    const data = parseJson(response.body);
    const gateway = numericCode(data?.ret);
    const resp = data?.data?.resp || {};
    const business = numericCode(resp?.retCode);
    if (gateway !== 0 || business !== 0) {
        throw new ChannelExchangeError('pcmgr', 'oauth_callback', 'code exchange rejected', business ?? gateway);
    }
    const scopeRaw = resp?.wxscope;
    const scopes = Array.isArray(scopeRaw)
        ? scopeRaw.map((item: any) => String(item))
        : String(scopeRaw || '').split(',');
    if (!scopes.some(scope => scope.trim() === 'snsapi_runtime_pcsdk')) {
        throw new ChannelExchangeError('pcmgr', 'oauth_callback', 'missing snsapi_runtime_pcsdk scope');
    }
    const accountId = Number(resp?.accountId);
    const loginKey = String(resp?.loginkey || '');
    if (!Number.isSafeInteger(accountId) || accountId <= 0 || !loginKey) {
        throw new ChannelExchangeError('pcmgr', 'oauth_callback', 'invalid account identity');
    }
    const interval = numericCode(resp?.renewalTime) ?? 0;
    return {
        accountId,
        loginKey,
        clientGuid: guid,
        unionId: String(resp?.thirdPartyAccInfo?.unionId || ''),
        nickname: String(resp?.thirdPartyAccInfo?.nickName || ''),
        avatar: String(resp?.thirdPartyAccInfo?.headUrl || ''),
        renewedAt: Math.floor(Date.now() / 1000),
        renewInterval: interval >= 0 && interval <= 365 * 86400 ? interval : 0,
    };
}

function buildFetchBufferRequest(credential: PcmgrCredential): Buffer {
    return Buffer.concat([
        Buffer.from([0x08]), encodeVarint(credential.accountId),
        Buffer.from([0x12]), encodeVarint(Buffer.byteLength(credential.loginKey)), Buffer.from(credential.loginKey),
        Buffer.from([0x1a]), encodeVarint(32), Buffer.from(credential.clientGuid),
    ]);
}

function buildRenewRequest(credential: PcmgrCredential): Buffer {
    return Buffer.concat([
        Buffer.from([0x08, 0x02]),
        Buffer.from([0x10]), encodeVarint(credential.accountId),
        Buffer.from([0x1a]), encodeVarint(Buffer.byteLength(credential.loginKey)), Buffer.from(credential.loginKey),
        Buffer.from([0x22]), encodeVarint(32), Buffer.from(credential.clientGuid),
    ]);
}

function parseBufferResponse(raw: Buffer): string {
    const fields = readTopLevel(raw, 'login_buffer');
    const code = fields.get(1)?.int || 0;
    if (code !== 0) {
        throw new ChannelExchangeError('pcmgr', 'login_buffer', 'credential response rejected', Number(BigInt.asIntN(32, BigInt(code))));
    }
    const buffer = fields.get(3)?.bytes?.toString() || '';
    if (!buffer) throw new ChannelExchangeError('pcmgr', 'login_buffer', 'response has no login buffer');
    return buffer;
}

function assertBuffer(loginBuffer: string): void {
    if (loginBufferHostAppId(loginBuffer) !== HOST_APP_ID) {
        throw new ChannelExchangeError('pcmgr', 'login_buffer', 'ticket provider mismatch');
    }
}

async function fetchBuffer(credential: PcmgrCredential, timeoutMs: number): Promise<string> {
    const buffer = parseBufferResponse(
        await callPcmgr(COMMAND_FETCH_BUFFER, Buffer.from(credential.clientGuid, 'hex'), buildFetchBufferRequest(credential), timeoutMs),
    );
    assertBuffer(buffer);
    return buffer;
}

function readCredential(credential: ChannelCredential): PcmgrCredential {
    const data = credential.providerData || {};
    const accountId = Number(data.accountId);
    if (!Number.isSafeInteger(accountId) || accountId <= 0 || !data.loginKey) {
        throw new ChannelExchangeError('pcmgr', 'refresh_token', 'missing account credential');
    }
    return {
        accountId,
        loginKey: String(data.loginKey),
        clientGuid: hexGuid(String(data.clientGuid || '')),
        unionId: String(data.unionId || ''),
        nickname: String(data.nickname || ''),
        avatar: String(data.avatar || ''),
        renewedAt: Number(data.renewedAt) || Math.floor(Date.now() / 1000),
        renewInterval: Number(data.renewInterval) || 0,
    };
}

export const pcmgrChannel: ScanChannel = {
    id: 'pcmgr',
    label: '腾讯电脑管家',
    description: '微信扫码 · 长效密钥',
    hostAppId: HOST_APP_ID,
    canRefresh: true,

    buildOAuth(): OAuthSpec {
        const state = String(Math.floor(Math.random() * 900) + 100);
        const params = new URLSearchParams({
            appid: OAUTH_APP_ID,
            redirect_uri: OAUTH_REDIRECT,
            response_type: 'code',
            scope: 'snsapi_login,snsapi_runtime_pcsdk',
            state,
            self_redirect: 'true',
        });
        return { url: `https://open.weixin.qq.com/connect/qrconnect?${params.toString()}`, state };
    },

    async exchange(code: string, ctx: ExchangeContext): Promise<ChannelCredential> {
        const timeout = ctx.timeoutMs ?? 35_000;
        const guid = hexGuid();
        const credential = await exchangeCode(code, guid, timeout);
        const loginBuffer = await fetchBuffer(credential, timeout);
        return {
            provider: 'pcmgr',
            // 管家以 accountId 区分账号；二维码回调不一定回传 bindAccount，用渠道前缀保证唯一。
            openid: `pcmgr:${credential.accountId}`,
            unionid: credential.unionId,
            nickname: credential.nickname,
            loginBuffer,
            accessToken: credential.loginKey,
            refreshToken: credential.loginKey,
            loginType: 'WX',
            expiresIn: credential.renewInterval || 59 * 86400,
            expiresAt: (credential.renewedAt + (credential.renewInterval || 59 * 86400)) * 1000,
            observedAt: Date.now(),
            hostAppId: HOST_APP_ID,
            providerData: {
                accountId: credential.accountId,
                loginKey: credential.loginKey,
                clientGuid: credential.clientGuid,
                unionId: credential.unionId,
                nickname: credential.nickname,
                avatar: credential.avatar,
                renewedAt: credential.renewedAt,
                renewInterval: credential.renewInterval,
            },
        };
    },

    async refresh(credential: ChannelCredential, ctx: RefreshContext): Promise<ChannelCredential> {
        const timeout = ctx.timeoutMs ?? 35_000;
        const current = readCredential(credential);
        const raw = await callPcmgr(COMMAND_RENEW_KEY, Buffer.from(current.clientGuid, 'hex'), buildRenewRequest(current), timeout);
        const fields = readTopLevel(raw, 'refresh_token');
        const result = fields.get(1)?.int ?? 0;
        if (result !== 0) {
            throw new ChannelExchangeError('pcmgr', 'refresh_token', 'renewal rejected', Number(BigInt.asIntN(32, BigInt(result))));
        }
        if ((fields.get(2)?.int ?? 0) !== 2 || (fields.get(3)?.int ?? 0) !== current.accountId) {
            throw new ChannelExchangeError('pcmgr', 'refresh_token', 'renewal identity mismatch');
        }
        const newKey = fields.get(4)?.bytes?.toString() || '';
        const interval = fields.get(5)?.int || 0;
        if (!newKey || interval < 1 || interval > 0x7fffffff) {
            throw new ChannelExchangeError('pcmgr', 'refresh_token', 'renewal response invalid');
        }
        const rotated: ChannelCredential = {
            ...credential,
            accessToken: newKey,
            refreshToken: newKey,
            expiresIn: interval,
            expiresAt: (Math.floor(Date.now() / 1000) + interval) * 1000,
            observedAt: Date.now(),
            providerData: {
                ...(credential.providerData || {}),
                loginKey: newKey,
                renewInterval: interval,
                renewedAt: Math.floor(Date.now() / 1000),
            },
        };
        if (ctx.onRotated) await ctx.onRotated(rotated);
        // 20042 只轮换密钥，票据必须重新取一次。
        const loginBuffer = await fetchBuffer({ ...current, loginKey: newKey }, timeout);
        return { ...rotated, loginBuffer, hostAppId: HOST_APP_ID };
    },
};
