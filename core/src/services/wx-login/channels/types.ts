import type { CookieJar } from './http';
import type { ScanStatus, WxLoginSession } from '../service';
import type { WxCredentialSnapshot } from '../types';

/** 扫码渠道。与账号持久化的 provider 字段一一对应。 */
export type ChannelId = 'appstore' | 'appstore2' | 'gameassist' | 'qbbrowser' | 'ldplayer' | 'pcmgr';

export const CHANNEL_IDS: ChannelId[] = ['appstore', 'appstore2', 'gameassist', 'qbbrowser', 'ldplayer', 'pcmgr'];

/** 渠道兑换出的可持久化凭据。loginBuffer 之后统一交给原生协议层取 Code。 */
export interface ChannelCredential {
    provider: ChannelId;
    openid: string;
    unionid: string;
    nickname: string;
    loginBuffer: string;
    accessToken: string;
    refreshToken: string;
    loginType: string;
    expiresAt: number;
    expiresIn: number;
    observedAt: number;
    /** loginBuffer 字段 3 声明的宿主 AppID，用于防止渠道之间串用。 */
    hostAppId: string;
    /** 渠道专属凭据（管家 accountId/loginkey/guid、浏览器 guid 等）。 */
    providerData?: Record<string, any>;
}

export interface ExchangeContext {
    jar: CookieJar;
    /** OAuth state，手游助手强制要求数字形态。 */
    state: string;
    timeoutMs?: number;
}

export interface RefreshContext extends ExchangeContext {
    /** 凭据轮换后、换 buffer 前必须先落库，避免并发覆盖新 token。 */
    onRotated?: (credential: ChannelCredential) => Promise<void> | void;
    /** 应用宝2在令牌已轮换、换 buffer 前检查任务是否已取消；旧渠道忽略。 */
    shouldContinue?: () => boolean;
    /** 可选时钟与请求超时，供新渠道刷新策略注入测试。 */
    now?: () => number;
    timeoutMs?: number;
}

export interface TokenRefreshContext {
    now?: () => number;
    timeoutMs?: number;
}

export interface OAuthSpec {
    url: string;
    state: string;
    /** 渠道专属请求头：官方客户端的二维码页与轮询会带自身 UA / Referer。 */
    headers?: Record<string, string>;
    /** 官方客户端 qq.com 设备身份 Cookie：qrconnect、轮询与 OAuth 回调都必须携带。 */
    cookies?: Record<string, string>;
}

/**
 * 渠道专属扫码生命周期策略。
 *
 * 只有显式提供 `login` 的新渠道才由 `WxLoginService` 分派到这里的
 * createQrSession / poll / confirm / issueCode；未提供时仍走旧 ScanChannel 流程。
 */
export interface ChannelLoginStrategy {
    createQrSession: () => Promise<{ session: WxLoginSession; qr: Buffer }>;
    poll: (session: WxLoginSession) => Promise<ScanStatus>;
    confirm: (session: WxLoginSession) => Promise<ChannelCredential>;
    issueCode?: (
        session: WxLoginSession | Pick<WxCredentialSnapshot, 'loginBuffer'>,
        appId: string,
        options?: { accountId?: string },
    ) => Promise<string>;
}

/** 渠道兑换失败：stage 用于分层诊断，code 只保留数字业务码。 */
export class ChannelExchangeError extends Error {
    readonly stage: string;
    readonly provider: ChannelId;
    readonly code: number | null;

    constructor(provider: ChannelId, stage: string, message: string, code: number | null = null) {
        super(`[${provider}] ${stage}: ${message}`);
        this.name = 'ChannelExchangeError';
        this.provider = provider;
        this.stage = stage;
        this.code = code;
    }
}

export interface ScanChannel {
    id: ChannelId;
    /** 界面展示名。 */
    label: string;
    /** 该渠道扫码页/卡片上的简短说明。 */
    description: string;
    /** loginBuffer 的宿主 AppID，用于解析后校验。 */
    hostAppId: string;
    /** 没有刷新能力时，掉线只能重扫；自动连回排程必须跳过。 */
    canRefresh: boolean;
    /** 可能需要先做会话激活（如应用宝的 guid 注册），允许异步。 */
    buildOAuth: () => OAuthSpec | Promise<OAuthSpec>;
    exchange: (code: string, ctx: ExchangeContext) => Promise<ChannelCredential>;
    refresh?: (credential: ChannelCredential, ctx: RefreshContext) => Promise<ChannelCredential>;
    /** 只滚动 OAuth token 的能力；旧应用宝与不支持的后台续期渠道不提供。 */
    refreshTokensOnly?: (credential: ChannelCredential, ctx?: TokenRefreshContext) => Promise<ChannelCredential>;
    /** 新渠道可选的独立扫码生命周期；存在时由服务层显式分派。 */
    login?: ChannelLoginStrategy;
}

/** 从 loginBuffer（base64 protobuf：1=ticket 2=device 3=hostAppId）里读宿主 AppID。 */
export function loginBufferHostAppId(loginBuffer: string): string {
    if (!loginBuffer) return '';
    let raw: Buffer;
    try {
        raw = Buffer.from(loginBuffer, 'base64');
    } catch {
        return '';
    }
    // 只解析顶层的 1/2/3 字段：格式固定，手写解析避免依赖顺序。
    let offset = 0;
    while (offset < raw.length) {
        const tagByte = raw[offset++];
        const field = tagByte >> 3;
        const wire = tagByte & 7;
        if (wire === 0) {
            while (offset < raw.length && raw[offset] & 0x80) offset++;
            offset++;
            continue;
        }
        if (wire !== 2 || offset >= raw.length) return '';
        let length = 0n;
        let shift = 0n;
        while (offset < raw.length) {
            const byte = raw[offset++];
            length |= BigInt(byte & 0x7F) << shift;
            if (!(byte & 0x80)) break;
            shift += 7n;
        }
        const size = Number(length);
        if (!Number.isSafeInteger(size) || size < 0 || offset + size > raw.length) return '';
        if (field === 3) return raw.subarray(offset, offset + size).toString('utf8');
        offset += size;
    }
    return '';
}
