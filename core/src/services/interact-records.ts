/** 将分离的访客资料拼回事件，沿用旧版记录的展示和 GID 同步逻辑。 */
export function unpackInteractRecords(reply: any): any[] {
    if (!Array.isArray(reply?.events) || !reply.events.length) {
        return Array.isArray(reply?.records) ? reply.records : [];
    }

    const profiles = new Map<string, any>();
    for (const entry of reply.visitors || []) {
        if (entry?.profile) profiles.set(String(entry.gid), entry.profile);
    }

    // 新旧格式同时存在时只取一份。资料缺失时仍保留事件与 GID。
    return reply.events.map((event: any) => {
        const profile = profiles.get(String(event.visitor_gid));
        const harvest = event.detail?.harvest;
        return {
            server_time: event.server_time,
            action_type: event.action_type,
            visitor_gid: event.visitor_gid,
            nick: profile?.nick,
            avatar_url: profile?.avatar_url,
            level: profile?.level,
            crop_id: harvest?.fruit_id,
            crop_count: harvest?.amount,
            times: event.detail?.interaction?.times,
        };
    });
}
