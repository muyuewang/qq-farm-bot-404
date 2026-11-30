export {};

/**
 * 每日分享信息缓存。
 *
 * 网关的 BasicNotify 会下发 share_infos，登录回包也会带一份；缓存按自然日隔离，
 * 跨天后旧数据必须视为过期。日期键与 ID 规范化由注入函数提供，便于独立测试。
 */
export interface ShareInfoCacheDependencies {
    dateKey: () => string;
    normalizeId: (key: string) => string;
}

export interface DailyShareInfo {
    shareCount: string;
    claimed: boolean;
    dateKey: string;
}

export class ShareInfoCache {
    private readonly entries = new Map<string, DailyShareInfo>();

    constructor(private readonly dependencies: ShareInfoCacheDependencies) {}

    apply(infos: Record<string, any>): void {
        const dateKey = this.dependencies.dateKey();
        for (const [key, info] of Object.entries(infos || {})) {
            const id = this.dependencies.normalizeId(key);
            this.entries.set(id, {
                shareCount: (info as any).share_count.toString(),
                claimed: !!(info as any).is_claimed,
                dateKey,
            });
        }
    }

    get(id: number): DailyShareInfo {
        const dateKey = this.dependencies.dateKey();
        const state = this.entries.get(String(id));
        return state?.dateKey === dateKey ? { ...state } : { shareCount: '0', claimed: false, dateKey };
    }

    clear(): void {
        this.entries.clear();
    }
}
