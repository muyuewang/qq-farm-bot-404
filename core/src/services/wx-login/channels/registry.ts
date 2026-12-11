export {};

import { appstoreChannel } from './appstore';
import { gameassistChannel } from './gameassist';
import { qbbrowserChannel } from './qbbrowser';
import { ldplayerChannel } from './ldplayer';
import { pcmgrChannel } from './pcmgr';
import type { ChannelId, ScanChannel } from './types';

const CHANNELS: Record<ChannelId, ScanChannel> = {
    appstore: appstoreChannel,
    gameassist: gameassistChannel,
    qbbrowser: qbbrowserChannel,
    ldplayer: ldplayerChannel,
    pcmgr: pcmgrChannel,
};

/** 默认渠道。应用宝授权入口已对外部关闭，默认改用同宿主的手游助手。 */
const DEFAULT_CHANNEL: ChannelId = 'gameassist';

/** 下拉展示顺序：可用渠道在前，失效渠道按历史顺序排在后面，便于对照与日后恢复。 */
const CHANNEL_ORDER: ChannelId[] = ['gameassist', 'ldplayer', 'appstore', 'qbbrowser', 'pcmgr'];

/**
 * 上游已关闭、实测取不到凭据的渠道。
 * - appstore：`pcyyb_oauth` 对任何 code 都 403 / -107。
 * - qbbrowser：PBProxy `WXAuth` 与后续 GetWxLoginBuffer 链路实测被拒，真实扫码同样失败。
 * - pcmgr：`jprx` 换凭据与原生传输在真实凭据下失败，暂不可用。
 * 保留实现与展示，等上游恢复后只需从这里移除。
 */
const UNAVAILABLE: ChannelId[] = ['appstore', 'qbbrowser', 'pcmgr'];

export interface ChannelSummary {
    id: ChannelId;
    label: string;
    description: string;
    can_refresh: boolean;
    host_app_id: string;
    available: boolean;
}

function isChannelId(value: unknown): value is ChannelId {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CHANNELS, value);
}

export function getChannel(channelId?: unknown): ScanChannel {
    const configured = String(process.env.WX_SCAN_CHANNEL || '').trim().toLowerCase();
    if (isChannelId(channelId)) return CHANNELS[channelId];
    if (isChannelId(configured)) return CHANNELS[configured];
    return CHANNELS[DEFAULT_CHANNEL];
}

/** 按展示顺序列出渠道，失效渠道标注 available=false 供前端置灰。 */
export function listChannels(): ChannelSummary[] {
    return CHANNEL_ORDER.map((id) => {
        const channel = CHANNELS[id];
        return {
            id,
            label: channel.label,
            description: channel.description,
            can_refresh: channel.canRefresh,
            host_app_id: channel.hostAppId,
            available: !UNAVAILABLE.includes(id),
        };
    });
}

/** 渠道是否仍可用于真实取码。路由与任务创建都以此为准，避免绕过前端直接调用失效渠道。 */
export function isChannelAvailable(channelId: unknown): boolean {
    return isChannelId(channelId) && !UNAVAILABLE.includes(channelId);
}

export function defaultChannel(): ChannelId {
    return getChannel().id;
}

export { CHANNELS };
