import crypto from 'node:crypto';
import WebSocket from 'ws';

/**
 * 应用宝2扫码会话注册。
 *
 * 注册连接收到 PONG 后必须继续存活到 OAuth 回调结束；回调结束后由会话
 * 显式调用 release()。这里只负责一条注册连接的生命周期与活性检查。
 */

const SESSION_REGISTRY_URL = 'wss://yybadaccessuse.3g.qq.com/pcyyb/subscribe';
const DEFAULT_TIMEOUT_MS = 12_000;

export interface QrRegistration {
  /** 32 位小写十六进制 guid：同时是 OAuth state、回调 Cookie 与 Ual-Access-Guid。 */
  guid: string;
  /** 显式结束会话；重复调用无副作用。 */
  release: () => void;
  /** 注册连接仍处于 OPEN 且尚未释放。 */
  active: () => boolean;
}

export interface RegisterQrSessionOptions {
  connect?: (url: string) => WebSocket;
  timeoutMs?: number;
  createGuid?: () => string;
}

const defaultConnect = (url: string): WebSocket => new WebSocket(url, {
  perMessageDeflate: false,
  handshakeTimeout: 10_000,
  maxPayload: 8192,
});

function unrefUnderlyingSocket(socket: any): void {
  try {
    if (typeof socket?._socket?.unref === 'function') socket._socket.unref();
  } catch {
    // 仅用于避免空闲扫码连接独立拖住进程退出，不影响连接本身。
  }
}

/**
 * 向 subscribe 网关注册 guid 并保持连接。
 *
 * 首帧使用 WebSocket PING 控制帧携带 { guid, type: 2 }，收到 PONG 视为注册成功。
 * 连接未 ready 就关闭、报错或超时会 reject；PONG 后继续存活直到 release()。
 */
export function registerQrSession(options: RegisterQrSessionOptions = {}): Promise<QrRegistration> {
  const {
    connect = defaultConnect,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    createGuid = () => crypto.randomBytes(16).toString('hex'),
  } = options;
  const guid = createGuid();
  return new Promise((resolve, reject) => {
    let socket: WebSocket | undefined;
    let sent = false;
    let ready = false;
    let released = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const release = (): void => {
      if (released) return;
      released = true;
      if (timer) clearTimeout(timer);
      if (!ready) {
        reject(Object.assign(
          new Error('微信扫码会话注册失败，请检查网络后重新获取二维码'),
          { wxStage: 'qr_registration' },
        ));
      }
      try {
        if (socket && socket.readyState !== WebSocket.CLOSED) socket.terminate();
      } catch {
        // release 必须幂等，底层关闭异常不覆盖注册失败或正常释放结果。
      }
    };

    timer = setTimeout(release, timeoutMs);
    if (typeof (timer as any).unref === 'function') (timer as any).unref();

    try {
      socket = connect(SESSION_REGISTRY_URL);
      socket.on('error', release);
      socket.once('close', release);
      socket.once('open', () => {
        if (released) return;
        try {
          sent = true;
          unrefUnderlyingSocket(socket);
          socket!.ping(JSON.stringify({ guid, type: 2 }));
        } catch {
          release();
        }
      });
      socket.once('pong', () => {
        if (released || !sent) return release();
        if (timer) clearTimeout(timer);
        ready = true;
        resolve({
          guid,
          release,
          active: () => !released && socket?.readyState === WebSocket.OPEN,
        });
      });
    } catch {
      release();
    }
  });
}

/** 会话已释放或注册连接断开时给出可操作错误，避免回调静默失败成网关 -107。 */
export function assertRegistration(session: { registration?: QrRegistration }): void {
  if (session.registration && !session.registration.active()) {
    throw Object.assign(new Error('微信扫码连接已断开，请刷新二维码后重新扫码'), {
      wxStage: 'qr_registration',
    });
  }
}

module.exports = {
  SESSION_REGISTRY_URL,
  DEFAULT_TIMEOUT_MS,
  registerQrSession,
  assertRegistration,
};
