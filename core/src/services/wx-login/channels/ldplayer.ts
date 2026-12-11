export {};

import crypto from 'node:crypto';
import { httpRequest, numericCode, parseJson } from './http';
import type { ChannelCredential, ExchangeContext, OAuthSpec, ScanChannel } from './types';
import { ChannelExchangeError, loginBufferHostAppId } from './types';

const OAUTH_APP_ID = 'wx56135c126042c9e7';
const HOST_APP_ID = 'wx56135c126042c9e7';
const CALLBACK_URL = 'https://www.ldmnq.com/ldy/pcbox/tencent-login.html';
const EXCHANGE_URL = 'https://game-service.ldmnq.com/mini-game/wechat/login';

/**
 * 雷电模拟器：换票据接口直接把 base64 loginBuffer 放在 data 字段里，
 * 没有中间 openid/token，也没有任何刷新能力。
 */
export const ldplayerChannel: ScanChannel = {
    id: 'ldplayer',
    label: '雷电模拟器',
    description: '微信扫码 · 一次性票据',
    hostAppId: HOST_APP_ID,
    canRefresh: false,

    buildOAuth(): OAuthSpec {
        const state = `ld${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
        const params = new URLSearchParams({
            appid: OAUTH_APP_ID,
            redirect_uri: CALLBACK_URL,
            response_type: 'code',
            scope: 'snsapi_login,snsapi_runtime_pcsdk',
            state,
            self_redirect: 'true',
        });
        return { url: `https://open.weixin.qq.com/connect/qrconnect?${params.toString()}`, state };
    },

    async exchange(code: string, ctx: ExchangeContext): Promise<ChannelCredential> {
        const timeout = ctx.timeoutMs ?? 35_000;
        const response = await httpRequest(`${EXCHANGE_URL}?code=${encodeURIComponent(code)}`, null, {
            method: 'POST',
            timeout,
            headers: {
                'Accept': 'application/json',
                'Origin': 'https://www.ldmnq.com',
                'Referer': CALLBACK_URL,
            },
        });
        if (response.status < 200 || response.status >= 300) {
            throw new ChannelExchangeError('ldplayer', 'login_buffer', `HTTP ${response.status}`);
        }
        let data: any;
        try {
            data = parseJson(response.body);
        } catch {
            throw new ChannelExchangeError('ldplayer', 'login_buffer', 'invalid JSON response');
        }
        const code2 = numericCode(data?.code);
        if (code2 !== 200) {
            throw new ChannelExchangeError('ldplayer', 'login_buffer', 'credential response rejected', code2);
        }
        const loginBuffer = typeof data?.data === 'string' ? data.data.trim() : '';
        if (!loginBuffer) throw new ChannelExchangeError('ldplayer', 'login_buffer', 'missing login buffer');
        const hostAppId = loginBufferHostAppId(loginBuffer);
        if (!hostAppId) throw new ChannelExchangeError('ldplayer', 'login_buffer', 'unreadable login buffer');
        if (hostAppId !== HOST_APP_ID) {
            // 宿主不一致说明拿到的不是雷电签发的票据，继续用会因为 scope 不匹配被拒。
            throw new ChannelExchangeError('ldplayer', 'login_buffer', 'unexpected host app id');
        }
        const now = Date.now();
        return {
            provider: 'ldplayer',
            // 雷电只签发票据，不回传微信身份；用票据摘要做稳定标识，重扫即视为新账号。
            openid: `ld:${crypto.createHash('sha256').update(loginBuffer).digest('hex').slice(0, 16)}`,
            unionid: '',
            nickname: '',
            loginBuffer,
            accessToken: '',
            refreshToken: '',
            loginType: 'WX',
            // 票据本身不带过期时间；上游实测 10 分钟量级就可能失效，按保守值记。
            expiresIn: 600,
            expiresAt: now + 600 * 1000,
            observedAt: now,
            hostAppId,
        };
    },
};
