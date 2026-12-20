export {};

/** 扫码渠道标识；旧记录没有该字段时按应用宝处理。 */
export type WxCredentialProvider = 'appstore' | 'appstore2' | 'gameassist' | 'qbbrowser' | 'ldplayer' | 'pcmgr';

/** 扫码成功后可持久化的微信长凭据；不是一次性农场 Code。 */
export interface WxCredentialSnapshot {
  openid: string;
  loginBuffer: string;
  refreshToken: string;
  accessToken: string;
  loginType: string;
  expiresAt: number;
  expiresIn: number;
  observedAt: number;
  /** 签发该票据的渠道。 */
  provider?: WxCredentialProvider;
  /** loginBuffer 声明的宿主 AppID，用来阻止渠道之间串用票据。 */
  hostAppId?: string;
  /** 渠道专属凭据（管家 accountId/loginkey/guid、浏览器 unionid 等）。 */
  providerData?: Record<string, any>;
}

export interface WxCredentialCheckpoint extends WxCredentialSnapshot {
  /** refresh token / access token 是否已发生轮换。 */
  rotated: boolean;
}

export interface WxCredentialRefreshResult extends WxCredentialSnapshot {
  rotated: boolean;
}

export interface WxCredentialRefreshOptions {
  shouldContinue?: () => boolean;
  onCredentialsRefreshed?: (checkpoint: WxCredentialCheckpoint) => Promise<void> | void;
  /** 可选刷新时钟与单次请求超时；默认使用系统时间与渠道默认值。 */
  now?: () => number;
  timeoutMs?: number;
}

export interface WxCredentialRecord extends WxCredentialSnapshot {
  fingerprint: string;
  blocked: boolean;
  blockedFingerprint: string;
  lastSuccessAt: number;
  updatedAt: number;
}
