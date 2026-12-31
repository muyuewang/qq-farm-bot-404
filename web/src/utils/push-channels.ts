export interface PushFieldOption {
  label: string
  value: string
}

export interface PushFieldDef {
  path: string
  label: string
  placeholder?: string
  type?: 'text' | 'password' | 'number' | 'select'
  required?: boolean
  options?: PushFieldOption[]
}

/** qinglong 新增渠道的必填/可选字段；path 为 endpoint/token 或 params.<key>。 */
export const NEW_CHANNEL_FIELDS: Record<string, PushFieldDef[]> = {
  gotify: [
    { path: 'endpoint', label: 'Gotify 服务器地址', placeholder: '如 https://push.example.de:8080', required: true },
    { path: 'token', label: '应用 Token', type: 'password', required: true },
    { path: 'params.priority', label: '消息优先级', type: 'number', placeholder: '0' },
  ],
  ntfy: [
    { path: 'params.topic', label: 'Topic', placeholder: '例如 my-topic', required: true },
    { path: 'params.priority', label: '消息优先级', type: 'number', placeholder: '3' },
    { path: 'token', label: '访问 Token（可选）', type: 'password' },
  ],
  pushme: [
    { path: 'token', label: 'PushMe Key', type: 'password', required: true },
  ],
  wxpusherspt: [
    { path: 'token', label: 'SPT', placeholder: '多个用英文逗号分隔，最多 10 个', required: true },
  ],
  wpush: [
    { path: 'token', label: 'API Key', type: 'password', required: true },
    { path: 'params.channel', label: '推送渠道', placeholder: 'wechat' },
    { path: 'params.topicCode', label: 'Topic 广播编码（可选）' },
  ],
  opush: [
    { path: 'token', label: '推送 Key 或完整地址', type: 'password', required: true },
    { path: 'params.group', label: '消息分组（可选）' },
    {
      path: 'params.level',
      label: '消息级别（可选）',
      type: 'select',
      options: [
        { label: '默认', value: '' },
        { label: 'active', value: 'active' },
        { label: 'timeSensitive', value: 'timeSensitive' },
        { label: 'passive', value: 'passive' },
        { label: 'critical', value: 'critical' },
      ],
    },
    { path: 'params.url', label: '点击跳转 URL（可选）' },
  ],
  openilink: [
    { path: 'token', label: 'App Token', type: 'password', required: true },
    { path: 'params.contextToken', label: 'Context Token（可选）' },
  ],
  synologychat: [
    { path: 'endpoint', label: 'Chat Webhook 地址', placeholder: 'https://...', required: true },
    { path: 'token', label: 'Token（可选，如地址中未包含）', type: 'password' },
  ],
  weplusbot: [
    { path: 'token', label: '用户令牌', type: 'password', required: true },
    { path: 'params.receiver', label: '消息接收人（可选）' },
    {
      path: 'params.version',
      label: '调用版本',
      type: 'select',
      options: [
        { label: '专业版 pro', value: 'pro' },
        { label: '个人版 personal', value: 'personal' },
      ],
    },
  ],
  aibotk: [
    { path: 'token', label: 'ApiKey', type: 'password', required: true },
    {
      path: 'params.type',
      label: '发送目标类型',
      type: 'select',
      required: true,
      options: [
        { label: '群聊 room', value: 'room' },
        { label: '好友 contact', value: 'contact' },
      ],
    },
    { path: 'params.name', label: '群名或好友昵称', required: true },
  ],
  chronocat: [
    { path: 'endpoint', label: 'Chronocat 地址', placeholder: '如 http://127.0.0.1:16530', required: true },
    { path: 'token', label: '访问 Token', type: 'password', required: true },
    { path: 'params.qq', label: 'QQ 目标', placeholder: 'user_id=QQ 或 group_id=QQ群，多个用英文分号分隔', required: true },
  ],
  qywxam: [
    { path: 'params.corpId', label: 'CorpID', required: true },
    { path: 'params.corpSecret', label: 'CorpSecret', type: 'password', required: true },
    { path: 'params.touser', label: '成员 ID', placeholder: '多个用 | 分隔', required: true },
    { path: 'params.agentId', label: 'AgentID', required: true },
  ],
  meowpush: [
    { path: 'token', label: '推送密钥（mp 开头）', type: 'password', required: true },
    { path: 'params.group', label: '通知分组（可选，最多 64 字符）' },
    {
      path: 'params.level',
      label: '通知级别（可选）',
      type: 'select',
      options: [
        { label: '默认', value: '' },
        { label: 'passive', value: 'passive' },
        { label: 'active', value: 'active' },
        { label: 'time-sensitive', value: 'time-sensitive' },
      ],
    },
    { path: 'params.url', label: '点击跳转 URL（可选）' },
  ],
}

export function getChannelFields(channel: unknown): PushFieldDef[] {
  const key = String(channel || '').trim().toLowerCase()
  return NEW_CHANNEL_FIELDS[key] || []
}

export function getPushFieldValue(config: any, path: string): string {
  if (!config)
    return ''
  if (path.startsWith('params.'))
    return String(config.params?.[path.slice('params.'.length)] ?? '')
  return String(config[path] ?? '')
}

export function setPushFieldValue(config: any, path: string, value: unknown) {
  if (!config)
    return
  const text = value === undefined || value === null ? '' : String(value)
  if (path.startsWith('params.')) {
    if (!config.params || typeof config.params !== 'object')
      config.params = {}
    config.params[path.slice('params.'.length)] = text
    return
  }
  config[path] = text
}

export function isPushChannelConfigured(config: any): boolean {
  const channel = String(config?.channel || '').trim().toLowerCase()
  if (!channel)
    return false
  if (channel === 'smtp') {
    return !!(String(config.smtpHost || '').trim() && String(config.smtpUser || '').trim()
      && String(config.smtpPass || '').trim() && String(config.recipientEmail || '').trim())
  }
  if (channel === 'webhook')
    return !!String(config.endpoint || '').trim()
  if (channel === 'dingtalk')
    return !!(String(config.endpoint || '').trim() || String(config.token || '').trim())
  const fields = getChannelFields(channel)
  if (channel === 'meowpush')
    return fields.filter(field => field.required).every(field => !!getPushFieldValue(config, field.path).trim())
      && String(config.token || '').trim().startsWith('mp')
  if (fields.length)
    return fields.filter(field => field.required).every(field => !!getPushFieldValue(config, field.path).trim())
  return !!String(config.token || '').trim()
}
