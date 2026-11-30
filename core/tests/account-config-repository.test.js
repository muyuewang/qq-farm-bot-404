const test = require('node:test');
const assert = require('node:assert/strict');
const { AccountConfigRepository } = require('../dist/models/store/account-config-repository');
const { DEFAULT_ACCOUNT_CONFIG } = require('../dist/config/account-config-rules');

function fixture() {
    const accounts = Object.create(null);
    const events = [];
    let fallback = structuredClone(DEFAULT_ACCOUNT_CONFIG);
    const repository = new AccountConfigRepository({
        resolveId: value => String(value || ''),
        getAccounts: () => accounts,
        getFallback: () => fallback,
        setFallback: value => { fallback = value; },
        openPersistence: () => {
            events.push('open');
            return {
                saveAccount: id => events.push(`save:${id}`),
                removeAccount: id => events.push(`remove:${id}`),
                saveFallback: () => events.push('save:fallback'),
            };
        },
    });
    return { repository, accounts, events };
}

test('account config repository persists before publishing and returns detached snapshots', () => {
    const { repository, accounts, events } = fixture();
    const result = repository.save('1001', { plantingStrategy: 'level' });
    assert.deepEqual(events, ['open', 'save:1001']);
    assert.equal(accounts['1001'].plantingStrategy, 'level');
    result.automation.ranch_coop_cub_priority.push(123);
    assert.deepEqual(accounts['1001'].automation.ranch_coop_cub_priority, []);
});

test('account config repository supports non-persistent fallback updates and default creation', () => {
    const { repository, accounts, events } = fixture();
    repository.save('', { plantingStrategy: 'preferred' }, false);
    assert.deepEqual(events, []);
    const created = repository.ensure('1002', false);
    assert.equal(created.plantingStrategy, DEFAULT_ACCOUNT_CONFIG.plantingStrategy);
    assert.ok(accounts['1002']);
    assert.deepEqual(events, []);
});

test('account config repository removes persisted accounts before memory publication', () => {
    const { repository, accounts, events } = fixture();
    accounts['1003'] = structuredClone(DEFAULT_ACCOUNT_CONFIG);
    repository.remove('1003');
    assert.deepEqual(events, ['open', 'remove:1003']);
    assert.equal(accounts['1003'], undefined);
});
