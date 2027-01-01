import type { Application } from 'express';
import type { Server } from 'node:http';
import type { Server as SocketIOServer } from 'socket.io';
import type { AdminTokenSet, AdminTokenStoreOptions } from '../../models/admin-token-store';
export {};

const { createAdminTokenStore } = require('../../models/admin-token-store');

/**
 * AdminContext factory
 * Creates and holds all shared state for the admin server.
 */

export interface AdminContext {
    tokens: AdminTokenSet;
    app: Application | null;
    server: Server | null;
    io: SocketIOServer | null;
    provider: any;
}

export interface CreateAdminContextOptions {
    tokens?: AdminTokenSet;
    tokenStore?: AdminTokenStoreOptions;
}

function createAdminContext(dataProvider: any, options: CreateAdminContextOptions = {}): AdminContext {
    const tokens: AdminTokenSet = options.tokens || createAdminTokenStore(options.tokenStore);
    return {
        tokens,
        app: null,
        server: null,
        io: null,
        provider: dataProvider,
    };
}

module.exports = { createAdminContext };
