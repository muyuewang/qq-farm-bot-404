const {
  normalizeAccountRef,
  resolveAccountId,
} = require('../services/account-resolver');

function hasAccountSubject(user) {
  return typeof user?.username === 'string' && user.username.trim().length > 0;
}

function createAdminAccountAccess({ store, getProvider }) {
  function getAccountsForUser(username = null) {
    try {
      const globalWxConfig = store.getGlobalWxConfig();
      const userIsolation = globalWxConfig.userIsolation !== false;
      const provider = typeof getProvider === 'function' ? getProvider() : null;
      if (provider && typeof provider.getAccounts === 'function') {
        const providerAccounts = provider.getAccounts();
        if (providerAccounts && Array.isArray(providerAccounts.accounts)) {
          if (username && userIsolation) {
            return providerAccounts.accounts.filter(
              account => account.username === username,
            );
          }
          return providerAccounts.accounts;
        }
      }
    } catch {}

    const emptyAccounts = {};
    emptyAccounts.accounts = [];
    const storedAccounts = store.getAccounts
      ? store.getAccounts()
      : emptyAccounts;
    let accounts = Array.isArray(storedAccounts.accounts)
      ? storedAccounts.accounts
      : [];
    const globalWxConfig = store.getGlobalWxConfig();
    const userIsolation = globalWxConfig.userIsolation !== false;
    if (username && userIsolation) {
      accounts = accounts.filter(account => account.username === username);
    }
    return accounts;
  }

  function canAccessAccount(req, accountId) {
    const currentUser = req.currentUser;
    if (!hasAccountSubject(currentUser)) return false;
    if (currentUser.role === 'admin' || currentUser.role === 'super_admin')
      return true;
    const accountList = getAccountsForUser();
    const account = accountList.find(item => item.id === accountId);
    if (!account) return false;
    return account.username === currentUser.username;
  }

  function getAccessibleAccountIdsFromRequest(req) {
    return getAccessibleAccountIdsForUser(req.currentUser);
  }

  function getAccessibleAccountIdsForUser(user) {
    if (!hasAccountSubject(user)) return [];
    const accounts = getAccountsForUser();
    const elevated = user.role === 'admin' || user.role === 'super_admin';
    return accounts.filter(account => elevated || account.username === user.username).map(account => account.id);
  }

  function resolveAccountReference(ref) {
    const normalizedRef = normalizeAccountRef(ref);
    if (!normalizedRef) return '';
    const provider = typeof getProvider === 'function' ? getProvider() : null;
    if (provider && typeof provider.resolveAccountId === 'function') {
      const providerAccountId = normalizeAccountRef(
        provider.resolveAccountId(normalizedRef),
      );
      if (providerAccountId) return providerAccountId;
    }
    const accountId = resolveAccountId(getAccountsForUser(), normalizedRef);
    return accountId || normalizedRef;
  }

  function getAccountIdFromRequest(req) {
    return resolveAccountReference(req.headers['x-account-id']);
  }

  return {
    canAccessAccount,
    getAccessibleAccountIdsForUser,
    getAccessibleAccountIdsFromRequest,
    getAccountIdFromRequest,
    getAccountsForUser,
    resolveAccountReference,
  };
}

module.exports = {
  createAdminAccountAccess,
  hasAccountSubject,
};
