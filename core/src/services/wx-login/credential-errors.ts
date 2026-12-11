export {};

/**
 * 微信凭据错误分类。判定规则与 evolution 项目一致：只有明确授权失效才要求重新扫码，
 * 网络波动、结构异常码（如 -1）仍按可重试失败处理。
 */
/** 错误是否来自 refresh_token 成功之后的 login_buffer 阶段。 */
function isLoginBufferStageError(raw: unknown): boolean {
  return String(raw || '').toLowerCase().includes('login_buffer failed');
}

function isDefinitiveWxCredentialError(raw: unknown): boolean {
  const message = String(raw || '').toLowerCase();
  if (/\b40188\b/.test(message)) return true;
  if (message.includes('授权范围') && (message.includes('失效') || message.includes('无效') || message.includes('重新扫码'))) return true;
  // login_buffer 阶段发生在 refresh_token 已成功轮换之后，说明刷新凭据本身仍有效；
  // 此处的 -101 按可重试处理，避免一次瞬时失败就封死自动连回、要求重新扫码。
  if (/code=-101\b/.test(message) && message.includes('credential response rejected') && !isLoginBufferStageError(message)) return true;
  // 微信侧明确拒绝用已保存的 loginBuffer 换 Code：重试不会恢复，只能重新扫码。
  if (message.includes('manualauth rejected')) return true;
  if (message.includes('40030') || message.includes('42007')) return true;
  if (/refresh[ _-]?token/.test(message) && (message.includes('-109') || message.includes('empty token'))) return true;
  return /(?:invalid|expired)\s+(?:refresh[ _-]*)?(?:token|credential)\b/.test(message)
    || /(?:refresh[ _-]*)?(?:token|credential)\s+(?:is\s+)?(?:expired|invalid)\b/.test(message)
    || /凭证已?(?:过期|失效)/.test(message);
}

/** 换 Code 失败时，是否值得先滚动长凭据再重试一次。 */
function shouldRefreshForCodeError(raw: unknown): boolean {
  const message = String(raw || '').toLowerCase();
  return message.includes('manualauth rejected')
    || message.includes('invalid scope')
    || message.includes('授权范围')
    || message.includes('40188')
    || message.includes('40030')
    || message.includes('42007')
    || message.includes('credential expired')
    || message.includes('凭证已失效');
}

/** 日志只保留阶段/数字状态；上游回包可能回显 token 或 login buffer。 */
function credentialResponseError(stage: string, data: any): Error & { wxStage: string; wxCode: number | null } {
  const source = data && typeof data === 'object' ? data : {};
  const rawCode = source.code;
  const code = (typeof rawCode === 'number' || (typeof rawCode === 'string' && /^-?\d+$/.test(rawCode)))
    && Number.isSafeInteger(Number(rawCode)) ? Number(rawCode) : null;
  const reason = code === 40188 ? 'invalid scope' : 'credential response rejected';
  const error = new Error(`WeChat ${stage} failed: code=${code ?? 'unknown'} ${reason}`) as Error & { wxStage: string; wxCode: number | null };
  error.wxStage = stage;
  error.wxCode = code;
  return error;
}

/** 统一脱敏并截断，避免把凭据原文写进账号日志或系统日志。 */
function sanitizeWxCredentialError(raw: unknown): string {
  let message = String((raw as any)?.message ?? raw ?? '').slice(0, 300);
  message = message.replace(/((?:access[_-]?token|refresh[_-]?token|login[_-]?buffer|token)\s*[=:]\s*)[^,\s;]+/gi, '$1[REDACTED]');
  message = message.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  if (message.includes('ManualAuth rejected')) return '微信登录凭证已失效，请在面板重新扫码登录';
  if (message.includes('40188') && message.toLowerCase().includes('invalid scope')) return '微信授权范围已失效，需要重新扫码授权';
  if (message.includes('socket read timeout') || message.includes('Unable to establish') || message.includes('invalid HTTP response')) {
    return '无法连接微信服务器（网络波动），请稍后重试';
  }
  return message || '未知的微信凭据错误';
}

interface WxHttpFailure {
  stage: string;
  status: number;
  code: number | null;
  msg: string;
}

/** 只取回包里的数字码与枚举式 msg；上游回包可能回显 token 或 login buffer，绝不整包入日志。 */
function describeWxHttpFailure(stage: unknown, status: unknown, body: unknown): WxHttpFailure {
  const parsedStatus = Number(status);
  const detail: WxHttpFailure = {
    stage: String(stage || '').slice(0, 40),
    status: Number.isFinite(parsedStatus) && parsedStatus >= 0 ? Math.floor(parsedStatus) : 0,
    code: null,
    msg: '',
  };
  try {
    const text = Buffer.isBuffer(body) ? body.toString('utf8') : String(body || '');
    const source = JSON.parse(text);
    if (!source || typeof source !== 'object' || Array.isArray(source)) return detail;
    const rawCode = source.code ?? source.errcode ?? source.ret;
    if ((typeof rawCode === 'number' && Number.isSafeInteger(rawCode))
      || (typeof rawCode === 'string' && /^-?\d+$/.test(rawCode) && Number.isSafeInteger(Number(rawCode)))) {
      detail.code = Number(rawCode);
    }
    const rawMsg = source.msg ?? source.message ?? source.errmsg ?? source.err_msg;
    if (typeof rawMsg === 'string') {
      const candidate = rawMsg.trim().split(/\s+/)[0] || '';
      detail.msg = /^[\w.-]{1,64}$/.test(candidate) ? candidate : '';
    }
  } catch {
    // 非 JSON 回包只保留 HTTP 状态，不猜测内容。
  }
  return detail;
}

/** statusCode / errorCode 命中 logger 的诊断码例外，能原样落盘；其余字段由 logger 统一脱敏。 */
function logWxLoginFailure(logger: any, stage: string, error: any, taskId = ''): void {
  if (!logger || typeof logger.error !== 'function') return;
  const failure: WxHttpFailure = error?.wxFailure || describeWxHttpFailure(stage, 0, '');
  const rawCode = error?.wxCode;
  const code = failure.code ?? (typeof rawCode === 'number' && Number.isSafeInteger(rawCode) ? rawCode : null);
  const failureStage = error?.wxFailure ? failure.stage : String(error?.wxStage || stage || '');
  try {
    const meta: Record<string, any> = {
      stage: String(failureStage || '').slice(0, 40),
      statusCode: failure.status,
      wxMsg: failure.msg,
      error: sanitizeWxCredentialError(error),
      taskId: String(taskId || '').slice(0, 64),
    };
    // 没有数字码时省略该字段，避免日志里出现无意义的 [REDACTED]。
    if (code !== null) meta.errorCode = code;
    logger.error('微信扫码登录失败', meta);
  } catch {
    // 记日志失败不能改变扫码接口原有的错误响应。
  }
}

module.exports = {
  isDefinitiveWxCredentialError,
  isLoginBufferStageError,
  shouldRefreshForCodeError,
  credentialResponseError,
  sanitizeWxCredentialError,
  describeWxHttpFailure,
  logWxLoginFailure,
};
