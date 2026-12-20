import { appstoreChannel } from './appstore';
import { appstore2Channel } from './appstore2';
import { gameassistChannel } from './gameassist';
import { qbbrowserChannel } from './qbbrowser';
import { ldplayerChannel } from './ldplayer';
import { pcmgrChannel } from './pcmgr';
import type { ChannelId, ScanChannel } from './types';

const CHANNELS: Record<ChannelId, ScanChannel> = {
    appstore: appstoreChannel,
    appstore2: appstore2Channel,
    gameassist: gameassistChannel,
    qbbrowser: qbbrowserChannel,
    ldplayer: ldplayerChannel,
    pcmgr: pcmgrChannel,
};

/** 默认渠道：PC 应用宝（补齐 guid 注册等校验后恢复），支持自动连回。 */
const DEFAULT_CHANNEL: ChannelId = 'appstore';

/** 下拉展示顺序：默认渠道在前，其余可用渠道次之，停用渠道排在后面便于对照。 */
const CHANNEL_ORDER: ChannelId[] = ['appstore', 'appstore2', 'gameassist', 'ldplayer', 'qbbrowser', 'pcmgr'];

/**
 * 临时停用的渠道。
 * - qbbrowser：PBProxy `WXAuth` 与后续 GetWxLoginBuffer 链路实测被拒，真实扫码同样失败。
 * - pcmgr：`jprx` 换凭据与原生传输在真实凭据下失败，暂不可用。
 * - appstore2：已完成阶段 1～6 并通过真实环境扫码验收，正式开放选择；默认渠道始终是旧应用宝。
 *   如需回滚，把它放回本集合即可阻断新扫码，既有 provider=appstore2 记录不会被静默归一。
 * 应用宝扫码链路（guid 注册 + UA/Referer/state 校验）已补齐，不再停用。
 * 保留实现与展示，恢复启用时只需从这里移除对应 id。
 */
const UNAVAILABLE: ChannelId[] = ['qbbrowser', 'pcmgr'];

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
