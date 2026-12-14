'use strict';

const gameMessages = {
  LOCAL_BUSINESS_PAUSED: '当前处于重点防护，业务请求已暂停，请到点后重试',
  RANCH_SCENE_RECOVERING: '正在恢复农场场景，请稍后刷新；已发送操作不会自动重放',
};
const panelCooldownMessages = new Set([
  '背包读取冷却中，请稍后再试',
  '神秘商人读取冷却中，请稍后再试',
]);

function isLocalError(error) {
  return error && error.business !== true && error.isServerBusinessError !== true && error.serverErrorCode == null;
}

function getGameRequestDeferral(error) {
  if (!isLocalError(error)) return null;
  for (const [code, message] of Object.entries(gameMessages)) {
    // Older workers forward just the exact local error message to the panel.
    if (error.code === code || (error.code == null && error.message === message)) return { code, message };
  }
  return null;
}

function getPanelRequestDeferral(error) {
  const deferral = getGameRequestDeferral(error);
  if (deferral) return deferral;
  if (isLocalError(error) && (error.code == null || error.code === 'PANEL_READ_COOLDOWN')
      && panelCooldownMessages.has(error.message)) {
    return { code: 'PANEL_READ_COOLDOWN', message: error.message };
  }
  return null;
}

module.exports = { getGameRequestDeferral, getPanelRequestDeferral };
