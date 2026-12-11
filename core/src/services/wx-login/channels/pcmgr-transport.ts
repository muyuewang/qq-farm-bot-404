export {};

import crypto from 'node:crypto';
import { httpRequest } from './http';
import { ChannelExchangeError } from './types';

/**
 * 腾讯电脑管家的 ILink 原生传输（移植自 PC 管家 18.2.30865.218）。
 *
 * HTTP body 用 RSA 引导交换会话密钥，之后每条业务指令都套 AES-GCM 信封。
 * 只有 20042（轮换 loginkey）和 20138（取 loginBuffer）两条业务指令被允许，
 * 且握手后不重试：丢失响应不能触发第二次密钥变更。
 */

const NATIVE_ENDPOINT = 'http://conna.gj.qq.com/';
const NATIVE_PUBLIC_KEY = 'MIGJAoGBAL6yyUhfCwUl37nvZ1Y3wqLxdIeuM1HegcWfoyWW9TJ3PF/Y8VSgdyuJjsN14F608TG5SlGagfT+i3j7JMqKI/Bq6F+nMISkgvMtrQ5NDsbGwerhop1R3MRxIjkNW4ZBtkElF3QbR41K1vpXRtl1goTbL1YTEm75EHNlFoDBIverAgMBAAE=';
const MAX_PACKET = 2_000_000;
const CLIENT_VERSION = 30865;
const ALLOWED_COMMANDS = [20042, 20138];

export function encodeVarint(value: number | bigint): Buffer {
    let v = BigInt(value);
    const out: number[] = [];
    do {
        let byte = Number(v & 0x7fn);
        v >>= 7n;
        if (v) byte |= 0x80;
        out.push(byte);
    } while (v);
    return Buffer.from(out);
}

export interface PbField {
    int?: number;
    bytes?: Buffer;
}

/** 只按需要读取顶层字段，避免引入完整 protobuf 解析。 */
export function readTopLevel(raw: Buffer, stage = 'rpc'): Map<number, PbField> {
    const out = new Map<number, PbField>();
    let offset = 0;
    while (offset < raw.length) {
        const tagByte = raw[offset++];
        const field = tagByte >> 3;
        const wire = tagByte & 7;
        if (!field) throw new ChannelExchangeError('pcmgr', stage, 'invalid protobuf field');
        if (wire === 0) {
            let value = 0n;
            let shift = 0n;
            while (offset < raw.length) {
                const byte = raw[offset++];
                value |= BigInt(byte & 0x7f) << shift;
                if (!(byte & 0x80)) break;
                shift += 7n;
            }
            out.set(field, { int: Number(value) });
        } else if (wire === 2) {
            let length = 0n;
            let shift = 0n;
            while (offset < raw.length) {
                const byte = raw[offset++];
                length |= BigInt(byte & 0x7f) << shift;
                if (!(byte & 0x80)) break;
                shift += 7n;
            }
            const size = Number(length);
            if (!Number.isSafeInteger(size) || size < 0 || offset + size > raw.length) {
                throw new ChannelExchangeError('pcmgr', stage, 'truncated protobuf bytes');
            }
            out.set(field, { bytes: raw.subarray(offset, offset + size) });
            offset += size;
        } else {
            throw new ChannelExchangeError('pcmgr', stage, `unsupported wire type ${wire}`);
        }
    }
    return out;
}

function u32(value: number): Buffer {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(value >>> 0, 0);
    return b;
}

function le32(value: number): Buffer {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(value >>> 0, 0);
    return b;
}

function addNonce(iv: Buffer, seq: number, response: boolean): Buffer {
    const nonce = Buffer.from(iv);
    const offset = response ? 4 : 0;
    if (nonce.length < offset + 4) throw new ChannelExchangeError('pcmgr', 'transport', 'invalid nonce');
    nonce.writeUInt32LE((nonce.readUInt32LE(offset) + seq) >>> 0, offset);
    return nonce;
}

function packetHeader(command: number, seq: number, size: number): Buffer {
    const b = Buffer.alloc(56);
    b.writeUInt16BE(11, 0);
    b.writeUInt16BE(command, 2);
    b.writeUInt16BE(56, 4);
    b.writeUInt16BE(0x5200, 6);
    b.writeUInt32BE(size >>> 0, 8);
    b.writeUInt32BE(seq >>> 0, 12);
    b.writeUInt16BE(1, 40);
    return b;
}

function appendKvBlob(tag: number, value: Buffer): Buffer {
    return Buffer.concat([Buffer.from([tag, 14, 1]), u32(value.length), value]);
}

const KV_WIDTHS = [0, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8, 16, 20, -1, -1, -1, -1, 4, -1, 0];

function readKvField(raw: Buffer, offset: number): { name: string; value: Buffer; next: number } {
    if (offset + 2 > raw.length) throw new ChannelExchangeError('pcmgr', 'transport', 'truncated bootstrap key');
    const size = raw.readUInt16BE(offset);
    offset += 2;
    if (size < 1 || size > 128 || offset + size + 2 > raw.length) {
        throw new ChannelExchangeError('pcmgr', 'transport', 'invalid bootstrap key');
    }
    const name = raw.subarray(offset, offset + size).toString('latin1').replace(/\0+$/, '');
    offset += size;
    const kind = raw[offset];
    offset += 2;
    if (kind >= KV_WIDTHS.length) throw new ChannelExchangeError('pcmgr', 'transport', 'invalid bootstrap type');
    let length = KV_WIDTHS[kind];
    if (length <= 0) {
        if (offset + 4 > raw.length) throw new ChannelExchangeError('pcmgr', 'transport', 'truncated bootstrap length');
        length = raw.readUInt32BE(offset);
        offset += 4;
    }
    if (length < 0 || offset + length > raw.length) {
        throw new ChannelExchangeError('pcmgr', 'transport', 'truncated bootstrap value');
    }
    return { name, value: raw.subarray(offset, offset + length), next: offset + length };
}

function parseBootstrap(raw: Buffer): Map<string, Buffer> {
    if (raw.length < 4) throw new ChannelExchangeError('pcmgr', 'transport', 'truncated bootstrap');
    const count = raw.readUInt32BE(0);
    if (count > 64) throw new ChannelExchangeError('pcmgr', 'transport', 'oversized bootstrap');
    let offset = 4;
    const out = new Map<string, Buffer>();
    for (let i = 0; i < count; i++) {
        const field = readKvField(raw, offset);
        if (out.has(field.name)) throw new ChannelExchangeError('pcmgr', 'transport', 'duplicate bootstrap key');
        out.set(field.name, Buffer.from(field.value));
        offset = field.next;
    }
    if (offset !== raw.length) throw new ChannelExchangeError('pcmgr', 'transport', 'trailing bootstrap data');
    return out;
}

async function exchangePacket(packet: Buffer, timeoutMs: number): Promise<Buffer> {
    // 明文 HTTP 是管家官方端点的形态；这里不带 cookie，也不跟随重定向。
    const response = await httpRequest(NATIVE_ENDPOINT, null, {
        method: 'POST',
        body: packet,
        timeout: timeoutMs,
        followRedirects: false,
        headers: { 'Content-Type': 'application/octet-stream' },
    });
    if (response.status !== 200) {
        throw new ChannelExchangeError('pcmgr', 'transport', `HTTP ${response.status}`);
    }
    if (!response.body.length || response.body.length > MAX_PACKET) {
        throw new ChannelExchangeError('pcmgr', 'transport', 'invalid response size');
    }
    return response.body;
}

function verifyEnvelope(raw: Buffer, command: number, seq: number): Buffer {
    if (raw.length < 56 || raw.length > MAX_PACKET
        || raw.readUInt16BE(0) !== 11
        || raw.readUInt16BE(2) !== command
        || raw.readUInt16BE(4) !== 56
        || raw.readUInt32BE(8) !== raw.length
        || raw.readUInt32BE(12) !== (seq >>> 0)) {
        throw new ChannelExchangeError('pcmgr', 'transport', 'envelope mismatch');
    }
    return raw.subarray(56);
}

function decryptPacket(raw: Buffer, key: Buffer, iv: Buffer, command: number, seq: number): Buffer {
    const body = verifyEnvelope(raw, command, seq);
    const tag = raw.subarray(24, 40);
    const decipher = crypto.createDecipheriv('aes-128-gcm', key, addNonce(iv, seq, true));
    decipher.setAuthTag(tag);
    let plain: Buffer;
    try {
        plain = Buffer.concat([decipher.update(body), decipher.final()]);
    } catch {
        throw new ChannelExchangeError('pcmgr', 'transport', 'decrypt failed');
    }
    if (plain.length < 64) {
        throw new ChannelExchangeError('pcmgr', 'transport', 'response plaintext too short');
    }
    if (plain.readUInt16BE(0) !== 11
        || plain.readUInt16BE(2) !== command
        || plain.readUInt32BE(4) !== (seq >>> 0)
        || (plain.readUInt32BE(8) !== plain.length && !(command === 395 && plain.readUInt32BE(8) === 64))) {
        throw new ChannelExchangeError('pcmgr', 'transport', 'response header mismatch');
    }
    return plain.subarray(64);
}

export async function callPcmgr(command: number, guid: Buffer, request: Buffer, timeoutMs: number): Promise<Buffer> {
    if (!ALLOWED_COMMANDS.includes(command) || guid.length !== 16 || request.length > 1_000_000) {
        throw new ChannelExchangeError('pcmgr', 'transport', 'invalid call');
    }
    const seed = crypto.randomBytes(32);
    let key = Buffer.from(seed.subarray(0, 16));
    let iv = Buffer.from(seed.subarray(16, 28));
    let seq = (seed.readUInt32LE(28) & 0x7ffffffe) >>> 0;

    const auth = Buffer.concat([
        u32(5),
        appendKvBlob(1, key),
        appendKvBlob(2, iv),
        Buffer.from([3, 6, 1]),
        le32(seq),
        Buffer.from([4, 8, 1]),
        Buffer.alloc(8),
        appendKvBlob(5, guid),
    ]);
    const publicKey = crypto.createPublicKey({
        key: Buffer.from(NATIVE_PUBLIC_KEY, 'base64'),
        format: 'der',
        type: 'pkcs1',
    });
    const encrypted = crypto.publicEncrypt({ key: publicKey, padding: crypto.constants.RSA_PKCS1_PADDING }, auth);
    const handshake = await exchangePacket(
        Buffer.concat([packetHeader(395, seq, 56 + encrypted.length), encrypted]),
        timeoutMs,
    );
    const bootstrap = parseBootstrap(decryptPacket(handshake, key, iv, 395, seq));
    const ret = bootstrap.get('ret');
    if (!ret || ret.length !== 4 || ret.readUInt32LE(0) !== 0) {
        throw new ChannelExchangeError('pcmgr', 'transport', 'bootstrap rejected');
    }
    const sessionKey = bootstrap.get('session_key');
    const sessionIv = bootstrap.get('session_aes_iv');
    const sessionId = bootstrap.get('session_id');
    if (!sessionKey || sessionKey.length !== 16 || !sessionIv || sessionIv.length !== 12 || !sessionId || sessionId.length !== 8) {
        throw new ChannelExchangeError('pcmgr', 'transport', 'bootstrap missing session');
    }
    key = Buffer.from(sessionKey);
    iv = Buffer.from(sessionIv);

    seq = (seq + 1) >>> 0;
    const head = Buffer.concat([
        Buffer.from([0x0a, 0x10]), guid,
        Buffer.from([0x12, 0x00]),
        Buffer.from([0x1a, 0x14]), Buffer.from('thisisjustatestaccount'),
    ]);
    const body = Buffer.concat([
        Buffer.from([0x08]), encodeVarint(seq),
        Buffer.from([0x10]), encodeVarint(command),
        Buffer.from([0x1a]), encodeVarint(head.length), head,
        Buffer.from([0x22]), encodeVarint(request.length), request,
    ]);
    const inner = Buffer.alloc(64);
    inner.writeUInt16BE(11, 0);
    inner.writeUInt16BE(command, 2);
    inner.writeUInt32BE(seq, 4);
    inner.writeUInt32BE(64 + body.length, 8);
    inner.writeUInt32BE(2010, 12);
    inner.writeUInt32BE(seq, 36);
    inner.writeUInt32BE(CLIENT_VERSION, 40);
    inner.writeUInt16BE(1, 60);

    const cipher = crypto.createCipheriv('aes-128-gcm', key, addNonce(iv, seq, false));
    // Node 的 GCM 输出不含 tag（Go 的 Seal 含），tag 必须单独写进外层头。
    const ciphertext = Buffer.concat([cipher.update(Buffer.concat([inner, body])), cipher.final()]);
    const outer = packetHeader(command, seq, 56 + ciphertext.length);
    sessionId.copy(outer, 16);
    cipher.getAuthTag().copy(outer, 24);
    const response = await exchangePacket(Buffer.concat([outer, ciphertext]), timeoutMs);
    const plain = decryptPacket(response, key, iv, command, seq);

    const outerFields = readTopLevel(plain, 'transport');
    if ((outerFields.get(2)?.int ?? 0) !== command) {
        throw new ChannelExchangeError('pcmgr', 'transport', 'response command mismatch');
    }
    const innerRaw = outerFields.get(3)?.bytes;
    if (!innerRaw) throw new ChannelExchangeError('pcmgr', 'transport', 'response envelope missing');
    const innerFields = readTopLevel(innerRaw, 'transport');
    if ((innerFields.get(1)?.int ?? 0) !== seq) {
        throw new ChannelExchangeError('pcmgr', 'transport', 'response sequence mismatch');
    }
    for (const field of [2, 3]) {
        const code = innerFields.get(field)?.int ?? 0;
        if (code !== 0) {
            throw new ChannelExchangeError('pcmgr', 'rpc', `command ${command} rejected`, Number(BigInt.asIntN(32, BigInt(code))));
        }
    }
    const data = innerFields.get(4)?.bytes;
    if (!data || !data.length) throw new ChannelExchangeError('pcmgr', 'rpc', 'response missing business data');
    return Buffer.from(data);
}
