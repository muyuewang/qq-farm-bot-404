export {};

/**
 * 极简 protobuf 编解码。渠道兑换接口的字段都很浅，不需要引入完整 runtime；
 * 这里只支持 varint / length-delimited，并对重复字段、截断和越界做严格校验，
 * 避免把上游的异常回包当成有效数据。
 */

export type PbValue = { wire: 0 | 2; n?: bigint; b?: Buffer };

export function writeVarint(value: number | bigint): Buffer {
    let v = BigInt(value);
    if (v < 0n) v = BigInt.asUintN(64, v);
    const out: number[] = [];
    do {
        let byte = Number(v & 0x7fn);
        v >>= 7n;
        if (v) byte |= 0x80;
        out.push(byte);
    } while (v);
    return Buffer.from(out);
}

export function tag(field: number, wire: 0 | 2): Buffer {
    return writeVarint(field * 8 + wire);
}

export function pbVarint(field: number, value: number | bigint): Buffer {
    return Buffer.concat([tag(field, 0), writeVarint(value)]);
}

export function pbBytes(field: number, value: Buffer | string): Buffer {
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
    return Buffer.concat([tag(field, 2), writeVarint(data.length), data]);
}

export function pbMessage(field: number, parts: Buffer[]): Buffer {
    return pbBytes(field, Buffer.concat(parts));
}

function readVarint(raw: Buffer, offset: number): [bigint, number] {
    let result = 0n;
    let shift = 0n;
    for (let i = offset; i < raw.length; i++) {
        const byte = raw[i];
        result |= BigInt(byte & 0x7f) << shift;
        if (!(byte & 0x80)) return [result, i + 1];
        shift += 7n;
        if (shift > 63n) break;
    }
    throw new Error('truncated protobuf varint');
}

export interface PbFields {
    get(field: number): PbValue | undefined;
    has(field: number): boolean;
    bytes(field: number): Buffer | undefined;
    int(field: number): number | undefined;
}

export function decode(raw: Buffer): PbFields {
    const map = new Map<number, PbValue>();
    let offset = 0;
    while (offset < raw.length) {
        const [key, next] = readVarint(raw, offset);
        offset = next;
        const field = Number(key >> 3n);
        const wire = Number(key & 7n);
        if (field <= 0) throw new Error('invalid protobuf field');
        if (map.has(field)) throw new Error(`duplicate protobuf field ${field}`);
        if (wire === 0) {
            const [value, end] = readVarint(raw, offset);
            offset = end;
            map.set(field, { wire: 0, n: value });
        } else if (wire === 2) {
            const [length, start] = readVarint(raw, offset);
            offset = start;
            const size = Number(length);
            if (!Number.isSafeInteger(size) || size < 0 || start + size > raw.length) {
                throw new Error('truncated protobuf bytes');
            }
            map.set(field, { wire: 2, b: raw.subarray(start, start + size) });
            offset = start + size;
        } else if (wire === 5) {
            if (offset + 4 > raw.length) throw new Error('truncated protobuf fixed32');
            map.set(field, { wire: 0, n: BigInt(raw.readUInt32LE(offset)) });
            offset += 4;
        } else if (wire === 1) {
            if (offset + 8 > raw.length) throw new Error('truncated protobuf fixed64');
            map.set(field, { wire: 0, n: raw.readBigUInt64LE(offset) });
            offset += 8;
        } else {
            throw new Error(`unsupported protobuf wire type ${wire}`);
        }
    }
    return {
        get: field => map.get(field),
        has: field => map.has(field),
        bytes(field: number) {
            const v = map.get(field);
            return v && v.wire === 2 ? v.b : undefined;
        },
        int(field: number) {
            const v = map.get(field);
            return v && v.wire === 0 && v.n !== undefined ? Number(v.n) : undefined;
        },
    };
}

/** 读取 varint 字段并转换为有符号 32 位，用于上游错误码。 */
export function readInt32(fields: PbFields, field: number): number | null {
    const value = fields.get(field);
    if (!value || value.wire !== 0 || value.n === undefined) return null;
    return Number(BigInt.asIntN(32, value.n));
}
