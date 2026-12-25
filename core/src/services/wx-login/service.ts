import { CookieJar, httpRequest } from './channels/http';
import { getChannel } from './channels/registry';
import type { ChannelCredential, ChannelId, ScanChannel } from './channels/types';
import { ChannelExchangeError } from './channels/types';
import { getNativeWxLoginCode } from './native-protocol';
import { hasDeviceIdentity, seedDeviceCookies } from './channels/device-identity';
import type { WxCredentialCheckpoint, WxCredentialRefreshOptions, WxCredentialRefreshResult, WxCredentialSnapshot } from './types';

const { sanitizeWxCredentialError } = require('./credential-errors');

const QR_IMAGE_BASE = 'https://open.weixin.qq.com/connect/qrcode/';
/** 官方扫码抓包使用 lp.open.weixin.qq.com；long.* 的旧轮询域名在部分网络下不可达。 */
const QR_POLL_URL = 'https://lp.open.weixin.qq.com/connect/l/qrconnect';
const DEFAULT_CREDENTIAL_EXPIRES_IN_SECONDS = 7200;

export type ScanStatus = 'waiting' | 'scanned' | 'authorized' | 'cancelled' | 'expired';

export interface WxSessionRegistration {
    guid: string;
    release: () => void;
    active: () => boolean;
}

export interface WxLoginSession {
    /** 本次扫码使用的渠道。 */
    channel: ChannelId;
    /** OAuth state，各渠道要求不同（手游助手必须是数字）。 */
    state: string;
    jar: CookieJar;
    uuid: string;
    /** 应用宝2扫码会话共享 Cookie（仅扫码页/轮询期间持有）。 */
    cookies?: Map<string, string>;
    /** 应用宝2注册会话的 guid（与 OAuth state 一致）。 */
    guid?: string;
    /** 应用宝2 subscribe 注册连接；仅内存持有，结束即释放。 */
    registration?: WxSessionRegistration;
    /** 应用宝2 OAuth 回调已尝试过：不允许重放一次性 code。 */
    oauthCallbackAttempted?: boolean;
    oauthCallbackComplete?: boolean;
    /** 渠道专属二维码页 / 轮询请求头（UA、Referer）。 */
    requestHeaders?: Record<string, string>;
    /** 上次轮询的 errcode，用于官方的 last= 参数。 */
    lastPollCode?: string;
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

export interface WxCredentialErrorDetails {
    wxStage?: string;
    wxCode?: number | null;
}

/** 渠道异常的结构化诊断字段；中文展示文案会丢掉阶段与业务码，不能只靠 message 分类。 */
function channelErrorDetails(error: unknown): WxCredentialErrorDetails {
    if (error instanceof ChannelExchangeError) return { wxStage: error.stage, wxCode: error.code };
    const source = (error && typeof error === 'object') ? error as any : {};
    const stage = typeof source.wxStage === 'string' ? source.wxStage : undefined;
    const rawCode = source.wxCode;
    const code = (typeof rawCode === 'number' || (typeof rawCode === 'string' && /^-?\d+$/.test(rawCode)))
        && Number.isSafeInteger(Number(rawCode)) ? Number(rawCode) : null;
    return { wxStage: stage, wxCode: code };
}

export class WxCredentialRefreshError extends Error {
    rotatedCredential?: WxCredentialCheckpoint;
    wxStage?: string;
    wxCode: number | null;

    constructor(message: string, rotatedCredential?: WxCredentialCheckpoint, details: WxCredentialErrorDetails = {}) {
        super(message);
        this.name = 'WxCredentialRefreshError';
        this.rotatedCredential = rotatedCredential;
        this.wxStage = details.wxStage;
        this.wxCode = details.wxCode ?? null;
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
        // 把可操作细节带出来：回调 HTTP 状态、缺失字段，避免只看到笼统的「回调失败」。
        const httpStatus = /\bHTTP (\d{3})\b/.exec(error.message)?.[1];
        const missingField = /did not provide (openid|access token)/i.exec(error.message)?.[1];
        const detail = httpStatus ? `HTTP ${httpStatus}` : missingField ? `缺少 ${missingField}` : '';
        const suffix = error.code !== null
            ? `（代码 ${error.code}${detail ? `，${detail}` : ''}）`
            : detail ? `（${detail}）` : '';
        for (const [pattern, text] of KNOWN_ERRORS) {
            if (pattern.test(error.message)) return `${channel.label}${text}`;
        }
        if (error.stage === 'oauth_callback' && error.code === -107) {
            // -107 是网关的设备身份/会话校验失败（RC_NO_AUTH_ERR），不是微信侧拒绝。
            if (!hasDeviceIdentity()) {
                return `${channel.label}设备身份未通过校验（-107），请先运行 tools/wx-import-identity.cjs 导入本机官方客户端抓包`;
            }
            return `${channel.label}设备身份未通过校验（-107），请重新抓包导入本机设备身份后重试`;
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
    private readonly resolveChannel: (channelId?: unknown) => ScanChannel;

    constructor(resolveChannel: (channelId?: unknown) => ScanChannel = getChannel) {
        this.resolveChannel = resolveChannel;
    }

    async createQrSession(channelId?: ChannelId | string): Promise<{ session: WxLoginSession; qr: Buffer }> {
        const channel = this.resolveChannel(channelId);
        if (channel.login) return channel.login.createQrSession();
        const jar = new CookieJar();
        // 渠道可能需要先做异步激活（应用宝 guid 注册），再生成 OAuth 地址。
        const spec = await channel.buildOAuth();
        // 官方客户端的 qq.com 设备身份 Cookie：二维码页、轮询与 OAuth 回调全程携带，
        // 缺这套 Cookie 时 pcyyb_oauth / syzs_oauth 会判 -107 RC_NO_AUTH_ERR。
        if (spec.cookies) seedDeviceCookies(jar, spec.cookies);
        const page = await httpRequest(spec.url, jar, { headers: spec.headers });
        if (page.status < 200 || page.status >= 300) {
            throw new Error(`Unable to create WeChat QR session (HTTP ${page.status})`);
        }
        const uuid = /\/connect\/qrcode\/([^"'>\s]+)/.exec(page.body.toString('utf8'))?.[1];
        if (!uuid) throw new Error('Unable to parse the WeChat QR session');
        const qr = await httpRequest(`${QR_IMAGE_BASE}${encodeURIComponent(uuid)}`, jar, { headers: spec.headers });
        if (qr.status < 200 || qr.status >= 300) {
            throw new Error(`Unable to download WeChat QR image (HTTP ${qr.status})`);
        }
        return {
            session: { channel: channel.id, state: spec.state, jar, uuid, requestHeaders: spec.headers },
            qr: qr.body,
        };
    }

    async poll(session: WxLoginSession): Promise<ScanStatus> {
        if (session.oauthCode) return 'authorized';
        const sessionChannel = this.resolveChannel(session.channel);
        if (sessionChannel.login) return sessionChannel.login.poll(session);
        const params = new URLSearchParams({ uuid: session.uuid });
        // 官方在「已扫未确认」(404) 之后才带 last=404 等待授权；408 等待态不能带 last。
        if (session.lastPollCode === '404') params.set('last', '404');
        // 二维码页的 Referer 是宿主首页，轮询脚本的 Referer 固定为微信授权页、Accept 为 */*。
        const pollHeaders = session.requestHeaders
            ? { ...session.requestHeaders, Referer: 'https://open.weixin.qq.com/', Accept: '*/*' }
            : undefined;
        const response = await httpRequest(`${QR_POLL_URL}?${params}`, session.jar, {
            timeout: 35_000,
            headers: pollHeaders,
        });
        if (response.status < 200 || response.status >= 300) throw new Error(`WeChat QR polling failed (HTTP ${response.status})`);
        const body = response.body.toString('utf8');
        const errcode = /wx_errcode\s*=\s*(\d+)/.exec(body)?.[1];
        if (errcode) session.lastPollCode = errcode;
        if (errcode === '408') return 'waiting';
        if (errcode === '404') return 'scanned';
        if (errcode === '403') return 'cancelled';
        if (errcode === '402') return 'expired';
        if (errcode === '405') {
            const code = /wx_code\s*=\s*'([^']+)'/.exec(body)?.[1];
            if (!code) throw new Error('WeChat authorization response did not include a code');
            // 脱敏指纹：确认拿到的是完整微信 code（32 位），排查网关判失效时不泄露明文。
            console.warn('[wx-login-diag] poll authorized', {
                channel: session.channel,
                uuid: session.uuid,
                code: `${code.length}:${code.slice(0, 3)}***${code.slice(-3)}`,
            });
            session.oauthCode = code;
            return 'authorized';
        }
        throw new Error('Unrecognized WeChat QR polling response');
    }

    /** 用渠道换扫码 Code 为 loginBuffer；成功后才把字段写回 session。 */
    async confirm(session: WxLoginSession): Promise<{ openid: string; loginBuffer: string; credential: WxCredentialSnapshot }> {
        const channel = this.resolveChannel(session.channel);
        if (channel.login) {
            let credential: ChannelCredential;
            try {
                credential = await channel.login.confirm(session);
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
            session.jar?.clear();
            session.cookies?.clear();
            return { openid: snapshot.openid, loginBuffer: snapshot.loginBuffer, credential: snapshot };
        }
        if (!session.oauthCode) throw new Error('Waiting for scan authorization');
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

    async issueCode(
        session: WxLoginSession | Pick<WxCredentialSnapshot, 'loginBuffer'>,
        appId: string,
        options: { accountId?: string } = {},
    ): Promise<string> {
        if (!session.loginBuffer) throw new Error('WeChat login session has not been confirmed');
        const provider = String((session as any).provider || (session as any).channel || '').trim();
        if (provider) {
            const channel = this.resolveChannel(provider);
            if (channel.id === provider && channel.login?.issueCode) {
                return channel.login.issueCode(session, appId, options);
            }
        }
        return getNativeWxLoginCode(session.loginBuffer, appId);
    }

    /**
     * 按渠道刷新长凭据。服务端轮换成功后，即使随后换 loginBuffer 失败，
     * 调用方也必须通过 onCredentialsRefreshed 或 rotatedCredential 保存新 token。
     */
    async refreshLoginBuffer(credential: WxCredentialSnapshot, options: WxCredentialRefreshOptions = {}): Promise<WxCredentialRefreshResult> {
        const provider = (credential?.provider || 'appstore') as ChannelId;
        const channel = this.resolveChannel(provider);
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
                shouldContinue: options.shouldContinue,
                now: options.now,
                timeoutMs: options.timeoutMs,
            });
        } catch (error: any) {
            const details = channelErrorDetails(error);
            if (error instanceof ChannelExchangeError && error.code === 40030) {
                throw new WxCredentialRefreshError(`${channel.label}授权已失效，需要重新扫码`, checkpoint || undefined, details);
            }
            throw new WxCredentialRefreshError(describeChannelError(channel, error), checkpoint || undefined, details);
        }
        if (typeof options.shouldContinue === 'function' && !options.shouldContinue()) {
            throw new WxCredentialRefreshError('微信凭证刷新已取消', checkpoint || undefined);
        }
        if (!refreshed) throw new WxCredentialRefreshError('微信凭证刷新未返回结果', checkpoint || undefined);
        return { ...toSnapshot(refreshed), rotated: rotatedTokens };
    }

    /**
     * 应用宝2后台静默续期：只滚动 OAuth token，不取 loginBuffer、不申请游戏 Code。
     * 成功轮换的 token 通过 onCredentialsRefreshed 在方法返回前交给调用方落盘。
     */
    async refreshOAuthToken(
        credential: WxCredentialSnapshot,
        options: WxCredentialRefreshOptions = {},
    ): Promise<WxCredentialRefreshResult> {
        const provider = (credential?.provider || 'appstore') as ChannelId;
        const channel = this.resolveChannel(provider);
        const runner = channel.refreshTokensOnly;
        if (!runner) {
            throw new Error(`${channel.label}渠道不支持只滚动 token，掉线后需要重新扫码`);
        }
        const base = fromSnapshot(credential, channel);
        let refreshed: ChannelCredential;
        try {
            refreshed = await runner.call(channel, base, {
                now: options.now,
                timeoutMs: options.timeoutMs,
            });
        } catch (error: any) {
            throw new WxCredentialRefreshError(describeChannelError(channel, error), undefined, channelErrorDetails(error));
        }
        if (!refreshed) throw new WxCredentialRefreshError('微信凭证刷新未返回结果');
        const snapshot = toSnapshot({ ...refreshed, loginBuffer: refreshed.loginBuffer || base.loginBuffer });
        const rotated = snapshot.refreshToken !== base.refreshToken || snapshot.accessToken !== base.accessToken;
        const checkpoint: WxCredentialCheckpoint = { ...snapshot, rotated };
        if (typeof options.onCredentialsRefreshed === 'function') {
            await options.onCredentialsRefreshed(checkpoint);
        }
        if (typeof options.shouldContinue === 'function' && !options.shouldContinue()) {
            throw new WxCredentialRefreshError('微信凭证刷新已取消', checkpoint);
        }
        return { ...snapshot, rotated };
    }

    destroy(session: WxLoginSession): void {
        session.registration?.release();
        session.registration = undefined;
        session.guid = undefined;
        session.oauthCallbackAttempted = undefined;
        session.oauthCallbackComplete = undefined;
        session.cookies?.clear();
        session.cookies = undefined;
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
