import type { AccountConfig } from '../../types/config';
import { cloneAccountConfig, DEFAULT_ACCOUNT_CONFIG, normalizeAccountConfig } from '../../config/account-config-rules';

export interface AccountConfigRepositoryDependencies {
    resolveId(accountId: unknown): string;
    getAccounts(): Record<string, AccountConfig>;
    getFallback(): AccountConfig;
    setFallback(config: AccountConfig): void;
    openPersistence(): {
        saveAccount(id: string, config: AccountConfig): void;
        removeAccount(id: string): void;
        saveFallback(config: AccountConfig): void;
    };
}

/** Keeps persisted updates ahead of in-memory publication; snapshots never expose live values. */
export class AccountConfigRepository {
    constructor(private readonly dependencies: AccountConfigRepositoryDependencies) {}

    read(accountId?: unknown): AccountConfig {
        const id = this.dependencies.resolveId(accountId);
        const fallback = this.dependencies.getFallback();
        return id ? normalizeAccountConfig(this.dependencies.getAccounts()[id], fallback) : cloneAccountConfig(fallback);
    }

    save(accountId: unknown, config: Partial<AccountConfig>, persist = true): AccountConfig {
        // Lazy initialization can reload the account map, so resolve state only after opening it.
        const persistence = persist ? this.dependencies.openPersistence() : undefined;
        const id = this.dependencies.resolveId(accountId);
        const next = normalizeAccountConfig(config, this.dependencies.getFallback());
        if (!id) {
            if (persistence) persistence.saveFallback(next);
            else this.dependencies.setFallback(next);
            return cloneAccountConfig(this.dependencies.getFallback());
        }
        const accounts = this.dependencies.getAccounts();
        persistence?.saveAccount(id, next);
        accounts[id] = next;
        return cloneAccountConfig(next);
    }

    remove(accountId: unknown): void {
        const persistence = this.dependencies.openPersistence();
        const id = this.dependencies.resolveId(accountId);
        if (!id) return;
        const accounts = this.dependencies.getAccounts();
        if (!accounts[id]) return;
        persistence.removeAccount(id);
        delete accounts[id];
    }

    ensure(accountId: unknown, persist = true): AccountConfig | null {
        const persistence = persist ? this.dependencies.openPersistence() : undefined;
        const id = this.dependencies.resolveId(accountId);
        if (!id) return null;
        const accounts = this.dependencies.getAccounts();
        if (accounts[id]) return cloneAccountConfig(accounts[id]);
        const next = cloneAccountConfig(DEFAULT_ACCOUNT_CONFIG);
        persistence?.saveAccount(id, next);
        accounts[id] = next;
        return cloneAccountConfig(next);
    }
}
