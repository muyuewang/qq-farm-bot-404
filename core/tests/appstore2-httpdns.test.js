const test = require('node:test');
const assert = require('node:assert/strict');

const dns = require('../dist/services/wx-login/appstore2/httpdns');

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;

function makePayload() {
    return {
        dns: {
            domainlist: [
                {
                    name: 'shortcloud.weixin.com',
                    iplist: [{ ip: '3.3.3.3' }],
                    protocollist: [
                        { name: 'mmtlsoverhttp', portlist: [80, 443] },
                        { name: 'http', portlist: [80] },
                    ],
                },
                {
                    name: 'longcloud.weixin.com',
                    iplist: [{ ip: '1.1.1.1' }, { ip: '2.2.2.2' }],
                    protocollist: [
                        { name: 'http', portlist: [80] },
                        { name: 'mmtls', portlist: [443] },
                        { name: 'mmtlsovertcp', portlist: [8080, 443] },
                    ],
                },
            ],
        },
    };
}

function response(payload, ok = true) {
    return { ok, json: async () => payload };
}

test('应用宝2 HTTPDNS：长链优先 mmtlsovertcp、端口按 443→8080 排序并展开全部 IP', () => {
    const targets = dns.parseDnsTargets(makePayload(), 'long');
    assert.deepEqual(targets.map(target => `${target.host}:${target.port}`), [
        '1.1.1.1:443',
        '2.2.2.2:443',
        '1.1.1.1:8080',
        '2.2.2.2:8080',
    ]);
    assert.equal(targets.every(target => target.source === 'dns'), true);
});

test('应用宝2 HTTPDNS：短链只用 mmtlsoverhttp/http 偏好端口，绝不低于 443 发起明文连接', () => {
    const targets = dns.parseDnsTargets(makePayload(), 'short');
    assert.deepEqual(targets.map(target => `${target.host}:${target.port}`), ['3.3.3.3:80']);
    assert.equal(targets.some(target => target.port === 443), false);

    const onlyTlsPort = dns.parseDnsTargets({
        dns: {
            domainlist: [{
                name: 'shortcloud.weixin.com',
                iplist: [{ ip: '3.3.3.3' }],
                protocollist: [{ name: 'mmtlsoverhttp', portlist: [443] }],
            }],
        },
    }, 'short');
    assert.deepEqual(onlyTlsPort.map(target => target.port), [80], '未知/不适用端口回落到首个可用偏好端口');
});

test('应用宝2 HTTPDNS：相同 host:port 去重，优先协议缺失时退到有端口的声明协议', () => {
    const payload = {
        dns: {
            domainlist: [
                {
                    name: 'longcloud.weixin.com',
                    iplist: [{ ip: '1.1.1.1' }, { ip: '1.1.1.1' }],
                    protocollist: [
                        { name: 'mmtls', portlist: [443] },
                        { name: 'mmtlsovertcp', portlist: [443] },
                    ],
                },
                {
                    name: 'shortcloud.weixin.com',
                    iplist: [{ ip: '2.2.2.2' }],
                    protocollist: [{ name: 'http', portlist: [80] }],
                },
            ],
        },
    };
    assert.deepEqual(dns.parseDnsTargets(payload, 'long').map(target => `${target.host}:${target.port}`), ['1.1.1.1:443']);
    assert.deepEqual(dns.parseDnsTargets(payload, 'short').map(target => `${target.host}:${target.port}`), ['2.2.2.2:80']);
});

test('应用宝2 HTTPDNS：缺失、空列表或异常负载返回空候选，由解析层兜底', () => {
    assert.deepEqual(dns.parseDnsTargets(null, 'long'), []);
    assert.deepEqual(dns.parseDnsTargets({}, 'short'), []);
    assert.deepEqual(dns.parseDnsTargets({ dns: { domainlist: [] } }, 'long'), []);
    assert.deepEqual(dns.parseDnsTargets({ dns: { domainlist: [{ name: 'longcloud.weixin.com', iplist: [] }] } }, 'long'), []);
    assert.deepEqual(dns.parseDnsTargets({ dns: { domainlist: [{ name: 'shortcloud.weixin.com', iplist: [{ ip: '2.2.2.2' }] }] } }, 'short'), []);
});

test('应用宝2 HTTPDNS：resolveTargets 查询使用真实 clientversion，返回 DNS + 域名直连 + 固定兜底', async () => {
    dns.clearDnsCache();
    const calls = [];
    const fetchImpl = async (url, init) => {
        calls.push({ url, init });
        return response(makePayload());
    };
    const targets = await dns.resolveTargets('long', { fetchImpl, now: NOW });
    const keys = targets.map(target => `${target.host}:${target.port}`);
    assert.deepEqual(keys, [
        '1.1.1.1:443',
        '2.2.2.2:443',
        '1.1.1.1:8080',
        '2.2.2.2:8080',
        'longcloud.weixin.com:443',
        '180.153.202.85:8080',
    ]);
    assert.equal(targets.find(target => target.host === 'longcloud.weixin.com').source, 'direct');
    assert.equal(targets.find(target => target.host === '180.153.202.85').source, 'fallback');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url.startsWith(`${dns.DNS_ENDPOINT}?`), true);
    const query = new URL(calls[0].url).searchParams;
    assert.equal(query.get('clientversion'), String(dns.DNS_CLIENT_VERSION));
    assert.equal(query.get('clientversion'), '524545');
    assert.equal(query.get('devicetype'), 'Windows');
    assert.equal(query.get('uin'), '0');
    assert.equal(query.get('format'), 'json');
    assert.equal(calls[0].init.headers['User-Agent'], 'MicroMessenger Client');
    assert.ok(calls[0].init.signal, 'DNS 查询应携带中止信号');
});

test('应用宝2 HTTPDNS：DNS 失败、HTTP 非 2xx 或解析异常时仍返回直连与可用固定地址', async () => {
    dns.clearDnsCache();
    const shortFailed = await dns.resolveTargets('short', {
        now: NOW,
        fetchImpl: async () => { throw new Error('DNS 不可达'); },
    });
    assert.deepEqual(shortFailed.map(target => `${target.host}:${target.port}`), [
        'shortcloud.weixin.com:80',
        '116.128.171.253:80',
        '140.207.120.146:80',
        '182.50.15.223:80',
        '182.50.15.171:80',
    ]);
    assert.equal(shortFailed.some(target => target.host === '120.241.131.173'), false, '已下线旧兜底 IP 不应回归');
    assert.equal(shortFailed[0].source, 'direct');

    const nonOk = await dns.resolveTargets('long', {
        now: NOW,
        bypassCache: true,
        fetchImpl: async () => response(makePayload(), false),
    });
    assert.deepEqual(nonOk.map(target => `${target.host}:${target.port}`), [
        'longcloud.weixin.com:443',
        '180.153.202.85:8080',
    ]);

    const badJson = await dns.resolveTargets('short', {
        now: NOW,
        bypassCache: true,
        fetchImpl: async () => ({ ok: true, json: async () => { throw new Error('bad json'); } }),
    });
    assert.equal(badJson[0].host, 'shortcloud.weixin.com');
    assert.equal(badJson.length, 5);
});

test('应用宝2 HTTPDNS：长链与短链结果各自缓存 10 分钟，过期或 bypassCache 才重新查询', async () => {
    dns.clearDnsCache();
    let calls = 0;
    const fetchImpl = async () => {
        calls += 1;
        return response(makePayload());
    };
    const first = await dns.resolveTargets('long', { fetchImpl, now: NOW });
    assert.equal(calls, 1);
    first.pop();
    const cached = await dns.resolveTargets('long', { fetchImpl, now: NOW + 1_000 });
    assert.equal(calls, 1, '未过期时走缓存');
    assert.equal(cached.length, 6, '调用方修改返回数组不会污染缓存');

    await dns.resolveTargets('short', { fetchImpl, now: NOW + 2_000 });
    assert.equal(calls, 2, '长链与短链缓存相互独立');
    await dns.resolveTargets('long', { fetchImpl, now: NOW + dns.DNS_CACHE_TTL_MS - 1 });
    assert.equal(calls, 2, '过期前一毫秒仍命中');
    await dns.resolveTargets('long', { fetchImpl, now: NOW + dns.DNS_CACHE_TTL_MS });
    assert.equal(calls, 3, '达到 10 分钟边界后重新查询');
    assert.equal(dns.DNS_CACHE_TTL_MS, 10 * MINUTE);
    await dns.resolveTargets('long', { fetchImpl, now: NOW + dns.DNS_CACHE_TTL_MS + 1, bypassCache: true });
    assert.equal(calls, 4, 'bypassCache 强制重新查询');
});

test('应用宝2 HTTPDNS：查询超时会中止并尽快返回兜底候选', async () => {
    dns.clearDnsCache();
    let aborted = false;
    const fetchImpl = async (_url, init) => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
        }, { once: true });
    });
    const startedAt = Date.now();
    const targets = await dns.resolveTargets('short', { fetchImpl, now: NOW, timeoutMs: 15 });
    assert.equal(aborted, true);
    assert.equal(targets[0].host, 'shortcloud.weixin.com');
    assert.equal(targets.length, 5);
    assert.ok(Date.now() - startedAt < 1_000, '测试查询应在短时间内被中止');
});
