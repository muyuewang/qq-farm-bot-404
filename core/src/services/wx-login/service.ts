import { CookieJar, httpRequest } from './channels/http';
import { getChannel } from './channels/registry';
import type { ChannelCredential, ChannelId, ScanChannel } from './channels/types';
import { ChannelExchangeError } from './channels/types';
import { getNativeWxLoginCode } from './native-protocol';
import type { WxCredentialCheckpoint, WxCredentialRefreshOptions, WxCredentialRefreshResult, WxCredentialSnapshot } from './types';

const { sanitizeWxCredentialError } = require('./credential-errors');

const QR_IMAGE_BASE = 'https://open.weixin.qq.com/connect/qrcode/';
const QR_POLL_URL = 'https://long.open.weixin.qq.com/connect/l/qrconnect';
const DEFAULT_CREDENTIAL_EXPIRES_IN_SECONDS = 7200;

export type ScanStatus = 'waiting' | 'scanned' | 'authorized' | 'cancelled' | 'expired';

export interface WxLoginSession {
    /** 本次扫码使用的渠道。 */
    channel: ChannelId;
    /** OAuth state，各渠道要求不同（手游助手必须是数字）。 */
    state: string;
    jar: CookieJar;
    uuid: string;
    oauthCode?: string;
    openid?: string;
    unionid?: string;
    nickname?: string;
    loginBuffer?: string;
    refreshToken?: string;
    accessToken?: string;
    loginType?: string;
    expiresAt?: number;
    expiresIn?: number;
    observedAt?: number;
    hostAppId?: string;
    providerData?: Record<string, any>;
}

export class WxCredentialRefreshError extends Error {
    rotatedCredential?: WxCredentialCheckpoint;

    constructor(message: string, rotatedCredential?: WxCredentialCheckpoint) {
        super(message);
        this.name = 'WxCredentialRefreshError';
        this.rotatedCredential = rotatedCredential;
    }
}

const STAGE_LABELS: Record<string, string> = {
    guid_register: '扫码会话激活',
    oauth_callback: '微信授权回调',
    login_buffer: '换取登录票据',
    refresh_token: '刷新登录凭据',
    transport: '渠道通信',
    rpc: '渠道指令',
    WXAuth: '微信授权',
    RefreshToken: '刷新授权',
};

/** 已知的渠道失败形态，转成面板可直接操作的中文提示（不回显服务端原文与凭据）。 */
const KNOWN_ERRORS: Array<[RegExp, string]> = [
    [/receive pong/i, '扫码会话激活未收到网关应答，请检查网络后重试'],
    [/state is invalid/i, '扫码会话状态校验失败，请重新打开二维码再扫'],
];

/** 渠道错误转成面板可读文案；保留阶段但不回显服务端原文。 */
export function describeChannelError(channel: ScanChannel, error: unknown): string {
    if (error instanceof ChannelExchangeError) {
        const stage = STAGE_LABELS[error.stage] || error.stage;
        const suffix = error.code === null ? '' : `（代码 ${error.code}）`;
        for (const [pattern, text] of KNOWN_ERRORS) {
            if (pattern.test(error.message)) return `${channel.label}${text}`;
        }
        if (error.stage === 'oauth_callback' && error.code === -107) {
            return `${channel.label}微信授权被拒绝，请确认扫码的微信已授权该渠道`;
        }
        return `${channel.label}${stage}失败${suffix}`;
    }
    const message = String((error as any)?.message || error || '').trim();
    for (const [pattern, text] of KNOWN_ERRORS) {
        if (pattern.test(message)) return text;
    }
    return sanitizeWxCredentialError(error);
}

function positiveSeconds(value: unknown, fallback = DEFAULT_CREDENTIAL_EXPIRES_IN_SECONDS): number {
    const parsed = Number.parseInt(String(value || ''), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function toSnapshot(credential: ChannelCredential): WxCredentialSnapshot {
    const expiresIn = positiveSeconds(credential.expiresIn);
    const expiresAt = Number(credential.expiresAt) || Date.now() + expiresIn * 1000;
    return {
        openid: String(credential.openid || '').trim(),
        loginBuffer: String(credential.loginBuffer || '').trim(),
        refreshToken: String(credential.refreshToken || '').trim(),
        accessToken: String(credential.accessToken || '').trim(),
        loginType: String(credential.loginType || 'WX').trim() || 'WX',
        expiresAt,
        expiresIn,
        observedAt: Number(credential.observedAt) || Date.now(),
        provider: credential.provider,
        hostAppId: String(credential.hostAppId || '').trim() || undefined,
        providerData: credential.providerData,
    };
}

function fromSnapshot(credential: WxCredentialSnapshot, channel: ScanChannel): ChannelCredential {
    return {
        provider: (credential.provider || 'appstore') as ChannelId,
        openid: String(credential.openid || '').trim(),
        unionid: '',
        nickname: '',
        loginBuffer: String(credential.loginBuffer || '').trim(),
        accessToken: String(credential.accessToken || '').trim(),
        refreshToken: String(credential.refreshToken || '').trim(),
        loginType: String(credential.loginType || 'WX').trim() || 'WX',
        expiresAt: Number(credential.expiresAt) || 0,
        expiresIn: positiveSeconds(credential.expiresIn),
        observedAt: Number(credential.observedAt) || Date.now(),
        hostAppId: String(credential.hostAppId || channel.hostAppId || ''),
        providerData: credential.providerData,
    };
}

export function getWxCredentialSnapshot(session: WxLoginSession): WxCredentialSnapshot {
    const openid = String(session?.openid || '').trim();
    const loginBuffer = String(session?.loginBuffer || '').trim();
    if (!openid || !loginBuffer) throw new Error('WeChat login credential is incomplete');
    return toSnapshot({
        provider: session.channel,
        openid,
        unionid: String(session.unionid || ''),
        nickname: String(session.nickname || ''),
        loginBuffer,
        accessToken: String(session.accessToken || ''),
        refreshToken: String(session.refreshToken || ''),
        loginType: String(session.loginType || 'WX'),
        expiresAt: Number(session.expiresAt) || 0,
        expiresIn: positiveSeconds(session.expiresIn),
        observedAt: Number(session.observedAt) || Date.now(),
        hostAppId: String(session.hostAppId || ''),
        providerData: session.providerData,
    });
}

export class WxLoginService {
    async createQrSession(channelId?: ChannelId | string): Promise<{ session: WxLoginSession; qr: Buffer }> {
        const channel = getChannel(channelId);
        const jar = new CookieJar();
        // 渠道可能需要先做异步激活（应用宝 guid 注册），再生成 OAuth 地址。
        const spec = await channel.buildOAuth();
        const page = await httpRequest(spec.url, jar);
        if (page.status < 200 || page.status >= 300) {
            throw new Error(`Unable to create WeChat QR session (HTTP ${page.status})`);
        }
        const uuid = /\/connect\/qrcode\/([^"'>\s]+)/.exec(page.body.toString('utf8'))?.[1];
        if (!uuid) throw new Error('Unable to parse the WeChat QR session');
        const qr = await httpRequest(`${QR_IMAGE_BASE}${encodeURIComponent(uuid)}`, jar);
        if (qr.status < 200 || qr.status >= 300) {
            throw new Error(`Unable to download WeChat QR image (HTTP ${qr.status})`);
        }
        return { session: { channel: channel.id, state: spec.state, jar, uuid }, qr: qr.body };
    }

    async poll(session: WxLoginSession): Promise<ScanStatus> {
        if (session.oauthCode) return 'authorized';
        const params = new URLSearchParams({ uuid: session.uuid, _: String(Date.now()) });
        const response = await httpRequest(`${QR_POLL_URL}?${params}`, session.jar, { timeout: 35_000 });
        if (response.status < 200 || response.status >= 300) throw new Error(`WeChat QR polling failed (HTTP ${response.status})`);
        const body = response.body.toString('utf8');
        const errcode = /wx_errcode\s*=\s*(\d+)/.exec(body)?.[1];
        if (errcode === '408') return 'waiting';
        if (errcode === '404') return 'scanned';
        if (errcode === '403') return 'cancelled';
        if (errcode === '402') return 'expired';
        if (errcode === '405') {
            const code = /wx_code\s*=\s*'([^']+)'/.exec(body)?.[1];
            if (!code) throw new Error('WeChat authorization response did not include a code');
            session.oauthCode = code;
            return 'authorized';
        }
        throw new Error('Unrecognized WeChat QR polling response');
    }

    /** 用渠道换扫码 Code 为 loginBuffer；成功后才把字段写回 session。 */
    async confirm(session: WxLoginSession): Promise<{ openid: string; loginBuffer: string; credential: WxCredentialSnapshot }> {
        if (!session.oauthCode) throw new Error('Waiting for scan authorization');
        const channel = getChannel(session.channel);
        let credential: ChannelCredential;
        try {
            credential = await channel.exchange(session.oauthCode, { jar: session.jar, state: session.state });
        } catch (error: any) {
            throw new Error(describeChannelError(channel, error));
        }
        const snapshot = toSnapshot(credential);
        if (!snapshot.openid || !snapshot.loginBuffer) {
            throw new Error(`${channel.label}返回的微信凭据不完整`);
        }
        session.providerData = snapshot.providerData;
        session.hostAppId = snapshot.hostAppId;
        session.openid = snapshot.openid;
        session.nickname = String(credential.nickname || '');
        session.unionid = String(credential.unionid || '');
        session.loginBuffer = snapshot.loginBuffer;
        session.refreshToken = snapshot.refreshToken;
        session.accessToken = snapshot.accessToken;
        session.loginType = snapshot.loginType;
        session.expiresIn = snapshot.expiresIn;
        session.expiresAt = snapshot.expiresAt;
        session.observedAt = snapshot.observedAt;
        // 授权完成后 cookie 不再需要，避免长期持有。
        session.jar.clear();
        return { openid: snapshot.openid, loginBuffer: snapshot.loginBuffer, credential: snapshot };
    }

    async issueCode(session: WxLoginSession | Pick<WxCredentialSnapshot, 'loginBuffer'>, appId: string): Promise<string> {
        if (!session.loginBuffer) throw new Error('WeChat login session has not been confirmed');
        return getNativeWxLoginCode(session.loginBuffer, appId);
    }

    /**
     * 按渠道刷新长凭据。服务端轮换成功后，即使随后换 loginBuffer 失败，
     * 调用方也必须通过 onCredentialsRefreshed 或 rotatedCredential 保存新 token。
     */
    async refreshLoginBuffer(credential: WxCredentialSnapshot, options: WxCredentialRefreshOptions = {}): Promise<WxCredentialRefreshResult> {
        const provider = (credential?.provider || 'appstore') as ChannelId;
        const channel = getChannel(provider);
        if (!channel.canRefresh) {
            throw new Error(`${channel.label}渠道不支持自动连回，掉线后需要重新扫码`);
        }
        const base = fromSnapshot(credential, channel);
        let checkpoint: WxCredentialCheckpoint | null = null;
        let rotatedTokens = false;
        const onRotated = async (next: ChannelCredential): Promise<void> => {
            rotatedTokens = next.refreshToken !== base.refreshToken || next.accessToken !== base.accessToken;
            checkpoint = { ...toSnapshot({ ...next, loginBuffer: base.loginBuffer }), rotated: rotatedTokens };
            if (typeof options.onCredentialsRefreshed === 'function') {
                await options.onCredentialsRefreshed(checkpoint);
            }
        };
        let refreshed: ChannelCredential | null = null;
        try {
            const runner = channel.refresh;
            if (!runner) throw new Error(`${channel.label}渠道不支持刷新凭据`);
            refreshed = await runner.call(channel, base, {
                jar: new CookieJar(),
                state: '',
                onRotated,
            });
        } catch (error: any) {
            if (error instanceof ChannelExchangeError && error.code === 40030) {
                throw new WxCredentialRefreshError(`${channel.label}授权已失效，需要重新扫码`, checkpoint || undefined);
            }
            throw new WxCredentialRefreshError(describeChannelError(channel, error), checkpoint || undefined);
        }
        if (typeof options.shouldContinue === 'function' && !options.shouldContinue()) {
            throw new WxCredentialRefreshError('微信凭证刷新已取消', checkpoint || undefined);
        }
        if (!refreshed) throw new WxCredentialRefreshError('微信凭证刷新未返回结果', checkpoint || undefined);
        return { ...toSnapshot(refreshed), rotated: rotatedTokens };
    }

    destroy(session: WxLoginSession): void {
        session.jar?.clear();
        session.oauthCode = undefined;
        session.openid = undefined;
        session.nickname = undefined;
        session.loginBuffer = undefined;
        session.refreshToken = undefined;
        session.accessToken = undefined;
        session.loginType = undefined;
        session.expiresAt = undefined;
        session.expiresIn = undefined;
        session.observedAt = undefined;
        session.providerData = undefined;
        session.hostAppId = undefined;
    }
}
