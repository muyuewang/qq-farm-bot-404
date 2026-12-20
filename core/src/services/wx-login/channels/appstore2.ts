import type { ChannelCredential, ExchangeContext, OAuthSpec, ScanChannel } from './types';
import {
    APPSTORE2_OAUTH_APP_ID,
    createAppstore2LoginStrategy,
} from '../appstore2/qr-flow';

/**
 * 应用宝2：长连接注册 + 单次 OAuth 回调 + 按需续期的新链路。
 *
 * 旧 `appstore` 渠道仍保留设备 Cookie 流程。本渠道完成阶段 3 的扫码会话接入，
 * 阶段 4～5 完成前在注册表中保持不可用，默认渠道仍是旧应用宝。
 */
export const appstore2Channel: ScanChannel = {
    id: 'appstore2',
    label: '应用宝2',
    description: '微信扫码 · 新链路（独立续期）',
    hostAppId: APPSTORE2_OAUTH_APP_ID,
    canRefresh: true,
    buildOAuth(): OAuthSpec {
        throw new Error('应用宝2使用独立扫码会话，不能走旧 buildOAuth 流程');
    },
    exchange(_code: string, _ctx: ExchangeContext): Promise<ChannelCredential> {
        throw new Error('应用宝2使用独立授权兑换流程，不能走旧 exchange 流程');
    },
    login: createAppstore2LoginStrategy(),
};
