/**
 * 微信扫码链路端到端自检（真实扫码）：
 *   1. 用编译后的 core/dist WxLoginService 创建会话（含本机设备身份 Cookie、state=设备 guid）；
 *   2. 把二维码渲染成 HTML，用独立 Chrome 窗口打开；
 *   3. 轮询 lp.open.weixin.qq.com 直到 405 拿到 code；
 *   4. confirm() 走渠道回调 → loginBuffer → 昵称，并打印结果。
 *
 * 用法：node tools/wx-login-livecheck.cjs [appstore|appstore2|gameassist|ldplayer] [timeoutSeconds]
 *
 * 注意：这是真实扫码自检，会真的完成一次微信登录；只允许在用户明确授权的测试账号/环境中手动运行。
 * 日志只输出脱敏后的设备标识与凭据存在性；应用宝2在人工验收通过前仍保持渠道不可选。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const CHANNEL = (process.argv[2] || 'appstore').toLowerCase();
const TIMEOUT_SEC = Number(process.argv[3] || 150);
const { getChannel } = require('../core/dist/services/wx-login/channels/registry');
const selectedChannel = getChannel(CHANNEL);
const CHANNEL_LABEL = selectedChannel.id === CHANNEL ? selectedChannel.label : CHANNEL;

const log = (...args) => console.log(`[live ${new Date().toISOString().slice(11, 19)}]`, ...args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 设备 guid 属于指纹，日志只留长度与头尾各 3 位。 */
function mask(value) {
    const text = String(value || '');
    if (!text) return '(empty)';
    if (text.length <= 8) return `len:${text.length}`;
    return `${text.length}:${text.slice(0, 3)}***${text.slice(-3)}`;
}

function findBrowser() {
    const candidates = [
        process.env.CHROME_PATH,
        path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    ].filter(Boolean);
    for (const item of candidates) {
        if (fs.existsSync(item)) return item;
    }
    return '';
}

async function main() {
    const { WxLoginService } = require('../core/dist/services/wx-login/service');
    const service = new WxLoginService();
    let session = null;
    const cleanup = () => {
        if (!session) return;
        try { service.destroy(session); } catch { /* ignore */ }
        session = null;
    };
    // 异常退出也释放应用宝2注册长连接；destroy 对已释放的会话幂等。
    process.once('exit', cleanup);
    log('creating QR session for channel:', CHANNEL);
    const created = await service.createQrSession(CHANNEL);
    session = created.session;
    const qr = created.qr;
    const cookieNames = session.jar && typeof session.jar.entries === 'function'
        ? [...session.jar.entries('yybadaccess.3g.qq.com').keys()].join(',')
        : [...((session.cookies && typeof session.cookies.keys === 'function') ? session.cookies.keys() : [])].join(',');
    log(
        'session ready | channel:', session.channel || CHANNEL,
        '| state:', mask(session.state),
        '| guid:', mask(session.guid),
        '| uuid:', session.uuid,
        '| cookie names:', cookieNames,
        ...(session.registration && typeof session.registration.active === 'function'
            ? ['| registration active:', session.registration.active()]
            : []),
    );

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-livecheck-'));
    const pngPath = path.join(dir, 'qr.png');
    const htmlPath = path.join(dir, 'qr.html');
    fs.writeFileSync(pngPath, qr);
    fs.writeFileSync(htmlPath, `<!doctype html><html><head><meta charset="utf-8"><title>微信扫码登录自检</title>
<style>body{margin:0;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;font-family:system-ui;background:#f5f7fa}
h1{font-size:22px;font-weight:600;margin:0 0 6px}p{margin:0 0 16px;color:#555}img{width:360px;height:360px;image-rendering:pixelated}</style></head>
<body><h1>微信扫码登录自检 · ${CHANNEL_LABEL}</h1><p>请用微信扫描下方二维码并确认登录（约 2.5 分钟内有效）</p>
<img src="qr.png" alt="QR"></body></html>`);

    const browser = findBrowser();
    let child = null;
    if (browser) {
        const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-livecheck-profile-'));
        child = spawn(browser, [
            `--user-data-dir=${profile}`,
            '--no-first-run',
            '--no-default-browser-check',
            '--window-size=520,560',
            '--app=file:///' + htmlPath.replace(/\\/g, '/'),
        ], { stdio: 'ignore' });
        log('QR window opened:', browser);
        setTimeout(() => {
            try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
        }, TIMEOUT_SEC * 1000 + 15_000);
    } else {
        log('browser not found; open this file manually:', htmlPath);
    }

    const deadline = Date.now() + TIMEOUT_SEC * 1000;
    let status = 'waiting';
    let lastStatus = '';
    while (Date.now() < deadline) {
        status = await service.poll(session);
        if (status !== lastStatus) {
            log('poll status:', status);
            lastStatus = status;
        }
        if (status === 'authorized') break;
        if (status === 'cancelled' || status === 'expired') break;
        await sleep(1500);
    }
    if (status !== 'authorized') {
        log('RESULT: FAILED (扫码未完成) status =', status);
        cleanup();
        if (child) try { child.kill(); } catch { /* ignore */ }
        process.exitCode = 1;
        return;
    }
    log('authorized | got code, calling confirm…');
    const started = Date.now();
    try {
        const result = await service.confirm(session);
        const credential = result.credential || {};
        log('RESULT: SUCCESS in', Date.now() - started, 'ms');
        log('provider:', credential.provider || session.channel || CHANNEL, '| openid:', mask(result.openid || credential.openid));
        const nickname = session.nickname || credential.nickname || '';
        log('nickname:', nickname || '(empty)');
        log(
            'loginBuffer length:', String(result.loginBuffer || credential.loginBuffer || '').length,
            '| hostAppId:', credential.hostAppId || session.hostAppId || '',
        );
        log(
            'refreshToken present:', Boolean(credential.refreshToken || result.refreshtoken),
            '| accessToken present:', Boolean(credential.accessToken || result.accesstoken),
            '| expiresIn:', credential.expiresIn ?? result.expires_in,
        );
        log(
            'registration active after confirm:',
            Boolean(session.registration && typeof session.registration.active === 'function' && session.registration.active()),
        );
    } catch (error) {
        log('RESULT: FAILED at confirm:', String(error?.message || error));
        process.exitCode = 1;
    } finally {
        cleanup();
        if (child) try { child.kill(); } catch { /* ignore */ }
    }
}

main().catch((error) => {
    log('FATAL:', String(error?.stack || error).slice(0, 600));
    process.exitCode = 1;
});
