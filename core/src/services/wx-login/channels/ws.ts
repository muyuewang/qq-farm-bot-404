export {};

import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';

/**
 * 极简 WebSocket 客户端：只为「发起一帧并等到应答」服务（扫码会话激活）。
 * 不做多帧分片、关闭握手与消息队列，读到目标帧或超时立即断开。
 */

export interface WsUrl {
    host: string;
    port: number;
    path: string;
    tls: boolean;
}

export function parseWsUrl(rawUrl: string): WsUrl {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error(`invalid WebSocket URL: ${rawUrl}`);
    }
    if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') {
        throw new Error(`unsupported WebSocket scheme: ${parsed.protocol}`);
    }
    const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'wss:' ? 443 : 80;
    if (!Number.isSafeInteger(port) || port <= 0) throw new Error(`invalid WebSocket port: ${parsed.port}`);
    return {
        host: parsed.hostname,
        port,
        path: `${parsed.pathname}${parsed.search}` || '/',
        tls: parsed.protocol === 'wss:',
    };
}

/** RFC 6455 客户端帧：必须带掩码。这里只需要小负载的控制帧。 */
export function encodeClientFrame(opcode: number, payload: Buffer): Buffer {
    const mask = crypto.randomBytes(4);
    const masked = Buffer.from(payload);
    for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
    const header: number[] = [0x80 | opcode];
    if (payload.length < 126) {
        header.push(0x80 | payload.length);
    } else if (payload.length <= 0xffff) {
        header.push(0x80 | 126, payload.length >> 8, payload.length & 0xff);
    } else {
        header.push(0x80 | 127);
        const big = Buffer.alloc(8);
        big.writeUInt32BE(payload.length >>> 0, 4);
        header.push(...big);
    }
    return Buffer.concat([Buffer.from(header), Buffer.from(mask), masked]);
}

/** 单次握手 + 发一帧 + 等待指定 opcode 的应答帧，读完即断开。 */
export function wsRoundTrip(
    rawUrl: string,
    opcode: number,
    payload: Buffer,
    expectOpcode: number,
    timeoutMs: number,
): Promise<{ opcode: number; payload: Buffer }> {
    const target = parseWsUrl(rawUrl);
    return new Promise((resolve, reject) => {
        let settled = false;
        let socket: net.Socket;
        const finish = (error: Error | null, reply?: { opcode: number; payload: Buffer }) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            socket?.destroy();
            if (error) reject(error);
            else resolve(reply!);
        };
        const timer = setTimeout(() => finish(new Error('WebSocket round trip timed out')), timeoutMs);

        const open = target.tls
            ? tls.connect({ host: target.host, port: target.port, servername: target.host })
            : net.connect({ host: target.host, port: target.port });
        socket = open as unknown as net.Socket;

        open.on('error', (error) => finish(error as Error));
        open.on('connect', () => {
            if (!target.tls) handshake();
        });
        const tlsSocket = open as unknown as tls.TLSSocket;
        tlsSocket.on('secureConnect', () => handshake());

        let handshakeDone = false;
        let buffer = Buffer.alloc(0);
        function handshake() {
            if (handshakeDone) return;
            const key = crypto.randomBytes(16).toString('base64');
            const request = [
                `GET ${target.path} HTTP/1.1`,
                `Host: ${target.host}`,
                'Upgrade: websocket',
                'Connection: Upgrade',
                `Sec-WebSocket-Key: ${key}`,
                'Sec-WebSocket-Version: 13',
                '\r\n',
            ].join('\r\n');
            open.write(request);
        }

        open.on('data', (chunk: Buffer) => {
            buffer = Buffer.concat([buffer, chunk]);
            if (!handshakeDone) {
                const end = buffer.indexOf('\r\n\r\n');
                if (end < 0) return;
                const head = buffer.subarray(0, end).toString('utf8');
                if (!/^HTTP\/1\.1 101\b/m.test(head)) {
                    finish(new Error(`WebSocket handshake rejected: ${head.split('\r\n')[0]}`));
                    return;
                }
                handshakeDone = true;
                buffer = buffer.subarray(end + 4);
                open.write(encodeClientFrame(opcode, payload));
            }
            if (buffer.length < 2) return;
            const opcode0 = buffer[0] & 0x0f;
            if (opcode0 === 0x8) {
                finish(new Error('WebSocket closed by server before reply'));
                return;
            }
            const len0 = buffer[1] & 0x7f;
            let offset = 2;
            let length = len0;
            if (len0 === 126) {
                if (buffer.length < 4) return;
                length = buffer.readUInt16BE(2);
                offset = 4;
            } else if (len0 === 127) {
                if (buffer.length < 10) return;
                const high = buffer.readUInt32BE(2);
                const low = buffer.readUInt32BE(6);
                if (high > 0) {
                    finish(new Error('WebSocket frame too large'));
                    return;
                }
                length = low;
                offset = 10;
            }
            if (buffer.length < offset + length) return;
            const replyPayload = buffer.subarray(offset, offset + length);
            if (opcode0 !== expectOpcode) {
                finish(new Error(`unexpected WebSocket reply opcode: ${opcode0}`));
                return;
            }
            finish(null, { opcode: opcode0, payload: Buffer.from(replyPayload) });
        });
    });
}

/** 发 PING（opcode 0x09）并等待 PONG（opcode 0x0a）。 */
export function wsPing(url: string, payload: string, timeoutMs: number): Promise<Buffer> {
    return wsRoundTrip(url, 0x9, Buffer.from(payload, 'utf8'), 0xa, timeoutMs).then((reply) => reply.payload);
}
