export {};
export interface Account {
  id: string;
  name: string;
  code: string;
  platform: string;
  uin: string;
  qq: string;
  avatar: string;
  nick?: string;
  /** 微信侧稳定身份（扫码 openid）；用于新增账号判重，避免同名备注互相覆盖。 */
  openid?: string;
  /** 游戏侧 gid；登录成功后可回填，优先作为账号身份键。 */
  gid?: string;
  /** 是否在服务重启后自动恢复运行；旧账号缺省视为 false。 */
  autoStart?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AccountsData {
  accounts: Account[];
  nextId: number;
}
