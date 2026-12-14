export {};

/**
 * Compatibility shim that lets the card/user system (from the pre-TS-refactor
 * lineage) use the newer `models/store` and config modules.
 *
 * The card controllers expect a handful of helpers that were dropped or
 * renamed when the upstream tree was rewritten in TypeScript. This adapter
 * supplies those helpers on top of the current store implementation so the
 * card system can be mounted without rewriting the newer farm modules.
 */

const fs = require('node:fs');
const path = require('node:path');
const {
    getDataFile,
    ensureDataDir,
} = require('../../config/runtime-paths');

const store = require('../../models/store');

const ANTI_RESALE_FILE = getDataFile('anti-resale-config.json');
const DEVICE_PROTOCOL_FILE = getDataFile('device-protocols.json');

function readJson(file: string, fallback: any): any {
    try {
        if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        // fall through to default
    }
    return fallback;
}

function writeJson(file: string, value: any): void {
    ensureDataDir();
    fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

const defaultAntiResale = {
    accountLimitEnabled: false,
    accountLimitThreshold: 25,
};

function getAntiResaleConfig(): any {
    return { ...defaultAntiResale, ...readJson(ANTI_RESALE_FILE, {}) };
}

function setAntiResaleConfig(config: any): any {
    const next = { ...defaultAntiResale, ...(config || {}) };
    writeJson(ANTI_RESALE_FILE, next);
    return next;
}

function getGlobalWxConfig(): any {
    try {
        if (typeof store.getSystemConfig === 'function') {
            const system = store.getSystemConfig() || {};
            return {
                enabled: system.wxLoginEnabled !== false,
                autoAddAccount: system.wxAutoAddAccount !== false,
                userIsolation: system.userIsolation !== false,
            };
        }
    } catch {
        // fall through
    }
    return { enabled: true, autoAddAccount: true, userIsolation: true };
}

function setGlobalWxConfig(config: any): any {
    try {
        if (typeof store.setSystemConfig === 'function') {
            store.setSystemConfig({
                wxLoginEnabled: config?.enabled !== false,
                wxAutoAddAccount: config?.autoAddAccount !== false,
                userIsolation: config?.userIsolation !== false,
            });
        }
    } catch {
        // persist via fallback file below
        writeJson(getDataFile('wx-login-config.json'), config || {});
    }
    return config || {};
}

function getUserDeviceProtocol(username: string): any {
    const all = readJson(DEVICE_PROTOCOL_FILE, {});
    return all[String(username || '')] || {};
}

function setUserDeviceProtocol(config: any, username: string): any {
    const all = readJson(DEVICE_PROTOCOL_FILE, {});
    all[String(username || '')] = config || {};
    writeJson(DEVICE_PROTOCOL_FILE, all);
    return config || {};
}

// Proxy adds the missing helpers without mutating the shared store module.
const storeCompat: any = new Proxy(store, {
    get(target: any, prop: string | symbol) {
        switch (prop) {
            case 'getAntiResaleConfig': return getAntiResaleConfig;
            case 'setAntiResaleConfig': return setAntiResaleConfig;
            case 'getGlobalWxConfig': return getGlobalWxConfig;
            case 'setGlobalWxConfig': return setGlobalWxConfig;
            case 'getUserDeviceProtocol': return getUserDeviceProtocol;
            case 'setUserDeviceProtocol': return setUserDeviceProtocol;
            default: return target[prop];
        }
    },
});

module.exports = { storeCompat };
