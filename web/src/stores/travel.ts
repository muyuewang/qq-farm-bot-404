import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import api from '@/api'
import { useToastStore } from './toast'

/** 川蜀纪行（宠物旅行）前端状态：独立 store，不复用活动中心快照，避免污染既有活动。 */
type ActivityRecord = Record<string, any>

export interface TravelItemDto {
  id: string
  count: string
  name: string
  image: string
  rarity: number
}

/**
 * 游历日记（TravelService.GetDiaries）：每次旅行结束生成一条。
 * 内容里的 <b> / <color=#rrggbb> 已在服务端拆成 segments，前端不碰 v-html。
 */
export interface TravelDiaryDto {
  /** 1 = 已查看（界面盖「已查看」印章） */
  state: number
  createdAt: number
  segments: Array<{ text: string, color: string, bold: boolean }>
  /** 去标签纯文本：列表标题用（「我和【非仙】的比熊犬…」） */
  text: string
  city: string
  cityId: string
  dogName: string
  dogId: string
  /** 本次旅行的全部奖励 */
  rewards: TravelItemDto[]
  /** 「2026年12月11日」 */
  dateText: string
  /** 「晴」 */
  weather: string
  /** 同游好友昵称，单人旅行为空 */
  companionName: string
  /** 有同游好友：界面打「同游」标签 */
  together: boolean
}

export interface TravelCardDto {
  id: string
  name: string
  /** 游戏内文案（Card.desc） */
  desc: string
  rarity: number
  rarityColor: string
  /** 界面显示的星数（Card.star_level） */
  star: number
  /** 解锁消耗的卡牌碎片数（10 / 20 / 60） */
  cost: number
  canExchange: boolean
  city: string
  owned: boolean
  /** 持有张数（卡册 count）：>1 才有多余的可赠送 */
  count: number
  /** 新收录未查看（NEW 角标），标为已读后消失 */
  fresh: boolean
  image: string
}

/** 好友持有某张明信片的数量（CardBookService.GetFriendCardCounts） */
export interface TravelCardHolderDto {
  uid: string
  /** 好友昵称：协议回包没有名字，由后端按同游名单/好友列表补齐；补不到就是空串 */
  name?: string
  /** 该好友持有张数（GetFriendCardCounts field 2）；多数账号只下发可交易位，这里会是 0 */
  count: number
  /** 是否可交易（field 3，1=可交易）。之前误把它当 count，才出现「每人恒 1 张」的假象 */
  tradeable?: boolean
}

/** 明信片收件箱条目：kind=1 好友赠卡（收取）、kind=2 好友求卡（同意/谢绝） */
export interface TravelCardInboxDto {
  message: string
  kind: number
  uid: string
  cardId: string
  createdAt: number
  nickname: string
}

export interface TravelTripDto {
  status: number
  dogId: string
  dogName: string
  beginTime: number
  endTime: number
  remainingSec: number
  travelMinutes: number
  inviteCode: string
  food: TravelItemDto | null
  toy: TravelItemDto | null
  remaining: TravelItemDto[]
}

export interface TravelLetterDto {
  /** 1 = 待领取 */
  state: number
  letterId: string
  createdAt: number
  beginTime: number
  dogId: string
  dogName: string
  rewards: Array<{ id: string, count: number, name: string }>
}

/** 已领取信件记录：服务端领完就把这封信从 TravelData.field 9 里删掉，只能本地留档。 */
export interface TravelLetterLogDto {
  /** letterId + createdAt，够防重复 */
  key: string
  letterId: string
  dogName: string
  /** 服务端下发这封信的时间 */
  createdAt: number
  claimedAt: number
  rewards: Array<{ id: string, count: number, name: string }>
}

export interface TravelCollectionDto {
  id: string
  name: string
  desc: string
  effectDesc: string
  rarity: number
  rarityColor: string
  series: string
  image: string
  /** 出自哪个城市（TravelCity.collect_list）：详情里作为「获取途径」 */
  city: string
  /** 获取途径文案，后端已拼好 */
  wayDesc: string
  /** 已收进珍藏室 */
  owned: boolean
  count: number
  /** 以下来自藏品系统（CollectionService.GetCollections，未读到时为缺省值） */
  starLevel?: number
  maxStarLevel?: number
  activated?: boolean
  displayed?: boolean
  canUpgrade?: boolean
  unlocked?: boolean
  nextStarCosts?: Array<{ itemId: number, count: number, name: string, image?: string }>
  score?: number
}

export interface TravelShopDto {
  /** Goods.id，TravelService.BuyGoods 请求的 goods_id */
  goodsId: string
  price: number
  currencyId: string
  currency: string
  cond: string
  /** 每份商品实际给的食物数量 */
  itemCount: number
  /** 单次购买上限（Goods.one_buy_count，实测 99） */
  oneBuyCount: number
}

export interface TravelFoodDto extends TravelItemDto {
  level: number
  /** 稀有度配色（后端从 ItemInfo.rarity_color 带下来，卡片描边用） */
  rarityColor: string
  placeMax: number
  /** 单份时长（分钟），出发时长 = travelMinutes × 份数 */
  travelMinutes: number
  tag: string
  effects: string
  /** 配置里的食物说明（如「有概率去到成都或者都江堰」） */
  desc: string
  unlocked: boolean
  owned: number
  /** 解锁所需旅行等级（服务端档位 + 条件文案） */
  unlockLevel: number
  unlockTitle: string
  unlockValue: string
  /** 单份售价；0 表示不需购买 */
  price: number
  currency: string
  shop: TravelShopDto | null
}

export interface TravelSkillDto {
  id: string
  name: string
  desc: string
}

export interface TravelDogDto {
  id: string
  name: string
  speed: number
  skills: string[]
  /** 技能明细：长见识 / 导航仪 / 不白来 / 伴手礼 */
  skillList: TravelSkillDto[]
  /** 旅行加快百分比（speed / 100） */
  speedBonus: number
  skillDesc: string
  image: string
  /** 已拥有（未拥有的不能选） */
  unlocked: boolean
  /** trip.field 2 的原始状态：0 空闲 / 2 旅行中 / 3 休息中 / 4 疲劳中 */
  state: number
  /** 正在旅行 */
  busy: boolean
  /** 休息中（旅行回来要歇，期间不能出游，界面显示倒计时） */
  resting: boolean
  /** 休息结束时间戳（trip.owned_dogs.field 2），0 表示不在休息 */
  restEndTime: number
  /** 距离休息结束还剩多少秒（服务端按当前时间算好） */
  restRemainingSec: number
  /** 兼容旧字段，恒为 false */
  pendingClaim: boolean
  /** 疲劳中（按好友侧枚举同义处理） */
  fatigued: boolean
  /** 正在农场守护：要先收回才能出游 */
  guarding: boolean
  shop: TravelShopDto | null
}

export interface TravelToyDto extends TravelItemDto {
  type: string
  desc: string
}

export interface TravelCityDto {
  id: string
  name: string
  desc: string
  hidden: boolean
  discovered: boolean
  cards: TravelCardDto[]
  /** 地图图标名（img_petTrevelIcon_city0…），已解锁用彩色图 */
  image?: string
  position: { x: number, y: number }
}

export interface TravelInviteDto {
  uid: string
  nickname: string
  avatar: string
  level: number
  /** 1=可邀请 3=好友旅行中 4=疲劳中 6=已结伴 */
  state: number
  /** 我已发出邀请、对方还没处理（与 state 无关：待响应时 state 仍是 1） */
  pending: boolean
  beginTime: number
  endTime: number
  /** 好友已旅行秒数（界面「旅行中 2时44分」= 该值，不是剩余时间） */
  elapsedSec: number
  remainingSec: number
  /** 收到邀请时：整段行程秒数 / 分钟数（界面「总时长 3.3时」） */
  durationSec: number
  durationMin: number
  inviteCode: string
  invitedAt: number
  gifts: TravelItemDto[]
}

export interface TravelCollectionRewardDto {
  target: number
  item: TravelItemDto
  /** claimed=已领取 / claimable=达标可领 / locked=未达标 */
  state: 'claimed' | 'claimable' | 'locked'
}

export interface TravelActivityDto {
  activityId: string
  groupId: string
  title: string
  serverTime: number
  beginTime: number
  endTime: number
  active: boolean
  /** 宠物寄回来的信（TravelData.field 9） */
  letters: TravelLetterDto[]
  /** 文创藏品（旅行纪念第二 tab） */
  collections: TravelCollectionDto[]
  /** 卡牌碎片·川蜀（明信片册顶部持有数） */
  cardChip: {
    id: string
    name: string
    desc: string
    image: string
    count: number
    /** 解锁一张明信片需要的碎片区间（10~60） */
    minCost: number
    maxCost: number
  }
  /** 每日赠送 / 索要剩余次数（GetDailyQuota）；卡册服务不可用时为 null */
  cardQuota: { giveLeft: number, askLeft: number } | null
  /** 钱包余额：1001 金币 / 1004 钻石 / 1005 金豆豆 */
  wallet: { gold: number, diamond: number, goldBean: number }
  trip: TravelTripDto
  /** 归家后「游历结算」待领：结算单有城市记录且无已领标记（TravelData.field 6） */
  settlePending: boolean
  /** 宠物游历等级 / 当前等级内经验 / 升到下一级所需经验 */
  level: number
  exp: number
  nextLevelExp: number
  /** 当前等级解锁的宠物特长 */
  levelSkills: TravelSkillDto[]
  /** 当前守护中的宠物犬 id；非空时对应狗要先收回才能出游 */
  guardDogId: string
  dogs: TravelDogDto[]
  foods: TravelFoodDto[]
  toys: TravelToyDto[]
  cities: TravelCityDto[]
  collection: {
    total: number
    owned: number
    cards: TravelCardDto[]
    rewards: TravelCollectionRewardDto[]
  }
  /** 游历日记（每次旅行结束一条，按时间倒序） */
  diaries: TravelDiaryDto[]
  /** 明信片收件箱：kind=1 好友赠卡（可收取）、kind=2 好友求卡（可同意/谢绝） */
  cardInbox: TravelCardInboxDto[]
  /** 新收录未查看的明信片 id（NEW 角标），「标为已读」用这批 */
  cardFresh: string[]
  /** 宠物寄信的信纸模板（与日记无关，只是文案表） */
  letterTemplates: Array<{ id: string, content: string, rewards: string }>
  invites: {
    sent: TravelInviteDto[]
    received: TravelInviteDto[]
    inviteCode: string
    /** 本次行程的同行人数 = TravelData.field 11 实时名单长度 */
    companionCount: number
    /** 正在同游的好友（只认 GetTravelInfo 实时下发的 TravelData.field 11） */
    companions: Array<{ uid: string, nickname: string, avatar: string }>
    alreadyCompanion: boolean
    /** 出发后 60 分钟内可邀请 */
    inviteWindowSec: number
    inviteDeadline: number
    inviteOpen: boolean
    /** 本次有邀请列表没读到（网关限流）：界面沿用上一次名单，别把空当权威 */
    degraded?: boolean
  }
}

export interface TravelPassTierDto {
  id: number
  state: number
  rewards: TravelItemDto[]
  conditions: Array<{ type: string, current: number, target: number, reached: boolean }>
}

export interface TravelPassDto {
  activityId: string
  title: string
  endTime: number
  unlocked: boolean
  costs: TravelItemDto[]
  progress: number
  tiers: TravelPassTierDto[]
  claimable: number[]
}

function payload<T>(response: any): T {
  if (!response?.data?.ok) {
    const err = new Error(response?.data?.error || '请求失败') as Error & { code?: string }
    if (response?.data?.errorCode)
      err.code = String(response.data.errorCode)
    throw err
  }
  return response.data.data as T
}

/**
 * 操作完成后只覆盖当前 tab 用到的字段。后端分区接口仍会返回完整 DTO 骨架，
 * 但没读的分组是空值，前端按字段白名单合并，避免把别的 tab 冲成空。
 */
const SECTION_FIELDS = {
  trip: [
    'trip',
    'settlePending',
    'level',
    'exp',
    'nextLevelExp',
    'levelSkills',
    'guardDogId',
    'dogs',
    'foods',
    'toys',
    'letters',
    'wallet',
    'invites',
  ],
  memory: [
    'activityId',
    'groupId',
    'title',
    'serverTime',
    'beginTime',
    'endTime',
    'active',
    'cities',
    'diaries',
    'collection',
    'collections',
    'cardChip',
    'cardQuota',
    'letterTemplates',
    'cardInbox',
    'cardFresh',
  ],
} as const

function failMessage(error: unknown): string {
  const value = (error as ActivityRecord)?.response as ActivityRecord | undefined
  const data = (value?.data ?? {}) as ActivityRecord
  const message = String(data.error || (error as Error)?.message || '请求失败').trim()
  // 服务端原始业务原因最清楚：兜底文案没信息量时直接用它，否则拼在后面
  const detail = String(data.errorDetail || '').trim()
  if (!detail || detail === message)
    return message
  if (/^(活动操作失败|请求失败)/.test(message))
    return detail
  return `${message}：${detail}`
}

function failCode(error: unknown): string {
  const value = (error as ActivityRecord)?.response as ActivityRecord | undefined
  const data = (value?.data ?? {}) as ActivityRecord
  const explicit = String(data.errorCode || (error as ActivityRecord)?.code || '').trim()
  if (explicit)
    return explicit
  const message = String(data.error || (error as Error)?.message || '')
  if (/\bcode=1000026\b/.test(message) || (message.includes('1000026') && message.includes('功能未开启')))
    return 'TRAVEL_FEATURE_LOCKED'
  return ''
}

export const useTravelStore = defineStore('travel', () => {
  const activity = ref<TravelActivityDto | null>(null)
  const pass = ref<TravelPassDto | null>(null)
  const loading = ref(false)
  const passLoading = ref(false)
  const error = ref('')
  const errorCode = ref('')
  /** 操作成功/失败都走全局 toast，自动消失，不在页面里常驻 */
  const toast = useToastStore()
  const pending = ref<Record<string, boolean>>({})
  const loadedAccountId = ref('')
  /** 当前请求世代：切账号时递增，旧账号迟到的响应不得写入共享状态。 */
  let sequence = 0
  /** 分区读取节奏：只串行旅行分区 GET，避免快速切 tab 形成请求突发。 */
  let sectionQueue: Promise<void> = Promise.resolve()
  let lastSectionStartedAt = 0
  const SECTION_REQUEST_GAP_MS = 650
  /** 首屏 trip 在途 Promise 与发起账号：同一账号并发 load 复用同一请求，避免重复打网关。 */
  let pendingLoad: { accountId: string, promise: Promise<boolean> } | null = null
  /** 已领信件记录：服务端领完就从 TravelData.field 9 删掉，只能自己在本地留档 */
  const letterLog = ref<TravelLetterLogDto[]>([])
  /** 好友持卡缓存按账号 + 卡片隔离，避免切账号显示前一账号的数据 */
  const cardHolders = ref<Record<string, TravelCardHolderDto[]>>({})

  const LETTER_LOG_LIMIT = 30
  function letterLogKey(accountId: string) {
    return `chuanshu:letter-log:${accountId}`
  }
  function readLetterLog(accountId: string): TravelLetterLogDto[] {
    try {
      const raw = localStorage.getItem(letterLogKey(accountId))
      const rows = raw ? JSON.parse(raw) : []
      return Array.isArray(rows) ? rows.filter((row: any) => row && row.key) : []
    }
    catch {
      return []
    }
  }
  function writeLetterLog(accountId: string, rows: TravelLetterLogDto[]) {
    try {
      localStorage.setItem(letterLogKey(accountId), JSON.stringify(rows.slice(0, LETTER_LOG_LIMIT)))
    }
    catch {
      // 隐私模式下写不进去不影响领取本身
    }
  }

  /** 旅行中以狗的实际状态为准；status 是行程序号（1/2），不能当状态枚举用 */
  const tripRunning = computed(() => !!activity.value?.dogs.some(dog => dog.busy))
  /** 归家后弹出的「游历结算」待领：对应 ClaimSettle */
  const settlePending = computed(() => activity.value?.settlePending === true)
  const claimableCount = computed(() => pass.value?.claimable.length || 0)
  /** 服务端返回 1000026 / TRAVEL_FEATURE_LOCKED 时表示该账号尚未解锁宠物旅行功能 */
  const featureLocked = computed(() => errorCode.value === 'TRAVEL_FEATURE_LOCKED' || errorCode.value === '1000026')

  function mark(key: string, value: boolean) {
    pending.value = { ...pending.value, [key]: value }
  }

  /**
   * 切账号时把页面级快照整体清空。
   * 旅行的分区读取（invites/map/memory/diary…）是并发发出的，切号后旧账号的迟到响应
   * 如果直接写回 store，就会出现「A 号的明信片显示在 B 号页面」。这里同时递增世代号，
   * 所有在途请求回来自校验 sequence，不匹配就丢弃。
   */
  function resetForAccount(id: string) {
    sequence++
    pendingLoad = null
    loadedAccountId.value = ''
    activity.value = null
    pass.value = null
    letterLog.value = []
    cardHolders.value = {}
    error.value = ''
    errorCode.value = ''
    loading.value = false
    passLoading.value = false
    pending.value = {}
    if (id)
      letterLog.value = readLetterLog(id)
  }

  async function load(accountId: string, force = false) {
    const id = String(accountId || '').trim()
    if (!id) {
      if (loadedAccountId.value || activity.value)
        resetForAccount('')
      return false
    }
    if (loadedAccountId.value && loadedAccountId.value !== id)
      resetForAccount(id)
    else if (!loadedAccountId.value && activity.value) {
      activity.value = null
      cardHolders.value = {}
    }
    if (!force && loadedAccountId.value === id && activity.value)
      return true
    // 同一账号上一个 trip 请求还在途（首次进页面 + 立刻切 tab 等并发触发）：
    // 复用同一请求，不再重复打网关；强制刷新时仍去重，但结果照常写回。
    if (pendingLoad && pendingLoad.accountId === id)
      return pendingLoad.promise
    const task = (async () => {
      const version = ++sequence
      loading.value = true
      error.value = ''
      errorCode.value = ''
      try {
        // 首屏只拉 trip 分区：GetTravelInfo / Bag / GetDogInfo + 邀请名单，避免全量一次性
        // 并发 GetTravelInfo/Bag/GetDogInfo/GetDailyQuota/GetDiaries/GetCardBook/GetMap/GetCollections
        // 把网关压到整段无回包、心跳超时账号被停。地图/纪念/日记等 memory 分区在切到对应 tab 时再 loadSection。
        const response = await api.get('/api/activity-center/travel/trip', {
          headers: { 'x-account-id': id },
          skipErrorToast: true,
        } as any)
        if (version !== sequence)
          return false
        const next = payload<Partial<TravelActivityDto>>(response)
        const previous = activity.value
        // 分区接口返回的是完整 DTO 骨架，但 memory 相关字段是空的。首次加载直接采用；
        // 二次加载时只按白名单覆盖 trip 字段，保留已通过 loadSection 拿到的 memory 字段。
        let merged: TravelActivityDto
        if (previous) {
          merged = { ...previous }
          for (const key of SECTION_FIELDS.trip)
            (merged as any)[key] = (next as any)[key]
        }
        else {
          merged = next as TravelActivityDto
        }
        // 网关限流时后端的 invites 是空数组，直接覆盖会让「好友」瞬间清零、要手工刷新才回来。
        // degraded 且新名单为空时沿用同一账号上一次的名单，其它字段仍用新的。
        if (next.invites?.degraded && previous && loadedAccountId.value === id) {
          if (!next.invites.sent.length)
            merged.invites = { ...merged.invites, sent: previous.invites.sent }
          if (!next.invites.received.length)
            merged.invites = { ...merged.invites, received: previous.invites.received }
        }
        activity.value = merged
        loadedAccountId.value = id
        letterLog.value = readLetterLog(id)
        return true
      }
      catch (loadError) {
        if (version === sequence) {
          error.value = failMessage(loadError)
          errorCode.value = failCode(loadError)
        }
        return false
      }
      finally {
        if (version === sequence)
          loading.value = false
      }
    })().finally(() => {
      if (pendingLoad?.promise === task)
        pendingLoad = null
    })
    pendingLoad = { accountId: id, promise: task }
    return task
  }

  async function loadPass(accountId: string) {
    const id = String(accountId || '').trim()
    if (!id)
      return false
    const version = sequence
    passLoading.value = true
    try {
      const response = await api.get('/api/activity-center/travel/pass', {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      // 切号后旧账号的战令响应直接丢弃，避免串号显示
      if (version !== sequence || (loadedAccountId.value && loadedAccountId.value !== id))
        return false
      pass.value = payload<TravelPassDto>(response)
      return true
    }
    catch {
      return false
    }
    finally {
      if (version === sequence)
        passLoading.value = false
    }
  }

  async function mutate<T>(key: string, request: () => Promise<T>, reload: () => Promise<unknown>, onError?: (error: any) => void) {
    if (pending.value[key])
      return null
    mark(key, true)
    try {
      const result = await request()
      await reload()
      return result
    }
    catch (mutationError) {
      // 失败原因直接走 toast，描述清楚即可，不在页面里留常驻红条
      toast.error(failMessage(mutationError))
      onError?.(mutationError)
      return null
    }
    finally {
      mark(key, false)
    }
  }

  function place(
    accountId: string,
    input: {
      foodId?: string
      /** 食物份数：每份按 travelMinutes 叠加（2 份宠物香肠 = 8 小时） */
      foodCount?: number
      toyId?: string
      /** 玩具份数（可选，默认 1；不能超过食物份数） */
      toyCount?: number
      dogId?: string
      companionUid?: string
      inviteCode?: string
      /** 同游行程序号 = 收到的邀请里的 state（邀请方行程序号），原样回填到 PlaceItem field 5 */
      companionTripNumber?: number
    },
  ) {
    const id = String(accountId || '')
    return mutate('place', async () => {
      const response = await api.post('/api/activity-center/travel/place', input, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const extra = input.foodCount && input.foodCount > 1 ? `（${input.foodCount} 份食物）` : ''
      const result = payload<any>(response)
      // autoSettled：撞到 1049003 时后端已自动补领上一趟游历结算并重发成功
      // companionConfirmed：同游出发回包没出现邀请人 uid 时不能报「已结伴出发」
      const isGuest = !!input.companionUid
      if (isGuest && result?.companionConfirmed === false)
        toast.warning(`宠物已出发，但服务端未确认与好友同行${extra}`)
      else if (result?.autoSettled)
        toast.success(`已自动领取上一趟游历结算，宠物已出发${extra}`)
      else if (isGuest)
        toast.success('已接受邀请，宠物已随好友结伴出发')
      else
        toast.success(`已出发，宠物开始旅行${extra}`)
      return result
    }, () => loadSection(id, 'trip'))
  }

  /**
   * 邀请动作后只刷邀请列表。全量 load 会并发发 GetTravelInfo / Bag / GetDogInfo /
   * GetDailyQuota 等 6 个只读请求，紧接着的 ListSentInvites 实测会撞网关 1000032；
   * 邀请只改变邀请列表，其余面板字段没必要重读。
   */
  async function loadInvites(accountId: string) {
    const id = String(accountId || '').trim()
    if (!id || !activity.value || loadedAccountId.value !== id)
      return false
    const version = sequence
    try {
      const response = await api.get('/api/activity-center/travel/invites', {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const next = payload<{
        sent: TravelInviteDto[]
        received: TravelInviteDto[]
        degraded: boolean
      }>(response)
      if (!next || version !== sequence || loadedAccountId.value !== id || !activity.value)
        return false
      const current = activity.value
      current.invites = {
        ...current.invites,
        sent: next.degraded && !next.sent.length ? current.invites.sent : next.sent,
        received: next.degraded && !next.received.length ? current.invites.received : next.received,
      }
      return true
    } catch {
      return false
    }
  }

  async function loadSection(accountId: string, section: keyof typeof SECTION_FIELDS) {
    const id = String(accountId || '').trim()
    if (!id || featureLocked.value || !activity.value || loadedAccountId.value !== id)
      return false
    const version = sequence
    // 分区请求串行 + 最小间隔：快速切 tab 时原本会并发打 4~5 个接口，正好撞网关限流窗口。
    let releaseQueue!: () => void
    const queued = new Promise<void>((resolve) => { releaseQueue = resolve })
    const previous = sectionQueue
    sectionQueue = previous.then(() => queued)
    await previous
    try {
      if (version !== sequence || loadedAccountId.value !== id || !activity.value)
        return false
      const waitMs = Math.max(0, SECTION_REQUEST_GAP_MS - (Date.now() - lastSectionStartedAt))
      if (waitMs)
        await new Promise(resolve => window.setTimeout(resolve, waitMs))
      if (version !== sequence || loadedAccountId.value !== id || !activity.value)
        return false
      lastSectionStartedAt = Date.now()
      const response = await api.get(`/api/activity-center/travel/${section}`, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const next = payload<Partial<TravelActivityDto>>(response)
      if (!next || version !== sequence || loadedAccountId.value !== id || !activity.value)
        return false
      const current = activity.value
      const merged = { ...current }
      for (const key of SECTION_FIELDS[section])
        (merged as any)[key] = (next as any)[key]
      // 分区里的邀请列表读失败时沿用旧名单，行为与全量刷新一致
      if (merged.invites?.degraded && !merged.invites.sent.length)
        merged.invites.sent = current.invites.sent
      if (merged.invites?.degraded && !merged.invites.received.length)
        merged.invites.received = current.invites.received
      activity.value = merged
      return true
    } catch {
      return false
    } finally {
      releaseQueue()
    }
  }

  function sendInvite(accountId: string, uid: string) {
    const id = String(accountId || '')
    return mutate('invite', async () => {
      const response = await api.post('/api/activity-center/travel/invite/send', { uid }, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const result = payload<{ inviteCode: string, expireMinutes: number, note?: string }>(response)
      if (result.note)
        toast.success(result.note)
      else
        toast.success(result.inviteCode ? `邀请已发出，邀请码 ${result.inviteCode.slice(0, 8)}…` : '邀请已发出')
      return result
    }, () => loadInvites(id))
  }

  function claimPass(accountId: string) {
    const id = String(accountId || '')
    return mutate('claimPass', async () => {
      const response = await api.post('/api/activity-center/travel/pass/claim', {}, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const result = payload<{ claimed: number[], rewards: TravelItemDto[] }>(response)
      toast.success(result.rewards.length ? `已领取 ${result.rewards.length} 份奖励` : '已领取')
      return result
    }, () => loadPass(id))
  }

  /** 收回守护中的宠物犬（DogService.WithdrawDog，空请求），收回后才能去旅行。 */
  function withdrawGuardDog(accountId: string) {
    const id = String(accountId || '')
    return mutate('withdrawDog', async () => {
      const response = await api.post('/api/activity-center/travel/dog/withdraw', {}, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const result = payload<{ ok: boolean, dogId: string }>(response)
      toast.success(result.dogId ? '宠物已收回，可以出门旅行了' : '已收回守护宠物')
      return result
    }, () => loadSection(id, 'trip'))
  }

  /**
   * 启用看护（DogService.DeployDog）。守护与旅行只对同一只狗互斥：
   * 另一只狗在旅途中也能给这只狗启用看护，所以这里不做旅行前置判断。
   */
  function deployGuardDog(accountId: string, dogId: string) {
    const id = String(accountId || '')
    return mutate('deployDog', async () => {
      const response = await api.post('/api/activity-center/travel/dog/deploy', { dogId }, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const result = payload<{ ok: boolean, dogId: string, name?: string }>(response)
      toast.success(`${result.name || '宠物'} 已开始看护，可随时收回`)
      return result
    }, () => loadSection(id, 'trip'))
  }

  /**
   * 领取游历结算（TravelService.ClaimSettle，空请求）。
   * 归家后 status=1 时游戏弹「游历结算」，点领取才把基础 / 随机 / 事件 / 剩余道具奖励入账，
   * 并给游历经验；回包是全量 TravelData，所以成功后整页刷新即可。
   */
  function claimSettle(accountId: string) {
    const id = String(accountId || '')
    return mutate('claimSettle', async () => {
      const response = await api.post('/api/activity-center/travel/settle/claim', {}, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const result = payload<{ ok: boolean, trip: any, alreadyClaimed?: boolean }>(response)
      // 服务端说这份结算已经领过时，别再提示「已领取奖励」，直接把状态刷掉即可
      if (result?.alreadyClaimed)
        toast.info('游历结算此前已领取，已刷新状态')
      else
        toast.success('已领取游历结算奖励')
      return result
    }, () => loadSection(id, 'trip'), (error) => {
      // 服务端说「没有可领取的结算」时，重读状态把可能已过期的结算卡片收起来
      if (/1049013|没有可领取的结算/.test(failMessage(error)))
        void loadSection(id, 'trip')
    })
  }

  /** 领到的奖励写进本地记录：奖励 id/count 来自服务端回包，名字用待领信件里的对应项 */
  function rememberLetterClaim(accountId: string, letter: TravelLetterDto, rewards: TravelLetterLogDto['rewards']) {
    const key = `${letter.letterId}-${letter.createdAt}`
    const rows = readLetterLog(accountId).filter(row => row.key !== key)
    rows.unshift({
      key,
      letterId: letter.letterId,
      dogName: letter.dogName,
      createdAt: letter.createdAt,
      claimedAt: Math.floor(Date.now() / 1000),
      rewards,
    })
    letterLog.value = rows.slice(0, LETTER_LOG_LIMIT)
    writeLetterLog(accountId, letterLog.value)
  }

  /** 领取宠物寄回的信件奖励（TravelService.ClaimLetter）。 */
  function claimLetter(accountId: string) {
    const id = String(accountId || '')
    return mutate('claimLetter', async () => {
      // 领之前先记下这封信：服务端领完就删，之后再读不到信纸与狗名
      const letter = activity.value?.letters.find(row => row.state === 1) || null
      const response = await api.post('/api/activity-center/travel/letter/claim', {}, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const result = payload<{ ok: boolean, rewards: Array<{ id: string, count: number }> }>(response)
      // 回包只给 id+count，名字从待领信件的 rewards 里按 id 反查，不假定是金豆
      const rewards = (result.rewards || []).map(item => ({
        ...item,
        name: letter?.rewards.find(row => row.id === item.id)?.name || '',
      }))
      const gained = rewards.map(item => `${item.name || '道具'} ×${item.count}`).join('、')
      toast.success(rewards.length ? `已领取信件奖励：${gained}` : '已领取信件')
      if (letter)
        rememberLetterClaim(id, letter, rewards)
      return result
    }, () => loadSection(id, 'trip'))
  }

  /** 用卡牌碎片解锁明信片（CardBookService.UnlockCardByFragment）。碎片不足时服务端原文会抛出来。 */
  function unlockCard(accountId: string, cardId: string) {
    const id = String(accountId || '')
    return mutate('unlockCard', async () => {
      const response = await api.post('/api/activity-center/travel/card/unlock', { cardId }, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const result = payload<{ ok: boolean, cardId: string, name: string, cost: number }>(response)
      toast.success(result.cost
        ? `已用 ${result.cost} 个碎片解锁「${result.name}」`
        : `已解锁「${result.name}」`)
      return result
    }, () => loadSection(id, 'memory'))
  }

  /** 好友持卡数量（只读查询，不消耗索要次数） */
  function loadCardHolders(accountId: string, cardId: string) {
    const id = String(accountId || '').trim()
    const key = String(cardId || '')
    if (!id || !key || loadedAccountId.value !== id)
      return Promise.resolve([])
    const version = sequence
    return mutate(`cardHolders:${key}`, async () => {
      const response = await api.get('/api/activity-center/travel/card/holders', {
        params: { cardId: key },
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const rows = payload<TravelCardHolderDto[]>(response) || []
      // 切号后旧账号的持卡列表不写回缓存
      if (version === sequence && loadedAccountId.value === id)
        cardHolders.value = { ...cardHolders.value, [key]: rows }
      return rows
    }, async () => {})
  }

  /**
   * 赠送 / 索要明信片（CardBookService.GiftCard / RequestCard）。
   * 两者共用 {request, gid, id} 结构，各消耗一次今日赠送 / 索要额度。
   * 成功后清掉这张卡的持卡缓存：好友持卡与剩余额度都变了。
   */
  function sendCardToFriend(accountId: string, mode: 'gift' | 'request', uid: string, cardId: string) {
    const id = String(accountId || '')
    const card = String(cardId || '')
    return mutate(mode === 'gift' ? 'giftCard' : 'requestCard', async () => {
      const response = await api.post(`/api/activity-center/travel/card/${mode}`, { uid, cardId: card }, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const result = payload<{ ok: boolean, name: string, giftsLeft?: number, askLeft?: number }>(response)
      if (card)
        delete cardHolders.value[card]
      toast.success(mode === 'gift'
        ? `已把「${result.name}」送给好友`
        : `已向好友索要「${result.name}」`)
      return result
    }, () => loadSection(id, 'memory'))
  }

  function giftCard(accountId: string, uid: string, cardId: string) {
    return sendCardToFriend(accountId, 'gift', uid, cardId)
  }

  function requestCard(accountId: string, uid: string, cardId: string) {
    return sendCardToFriend(accountId, 'request', uid, cardId)
  }

  /** 收取好友赠来的明信片；重复卡会被服务端折成碎片（道具 1010） */
  function claimCardGift(accountId: string, message: string) {
    const id = String(accountId || '')
    return mutate('claimCardGift', async () => {
      const response = await api.post('/api/activity-center/travel/card/claim', { message }, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const result = payload<{ ok: boolean, name: string, fragments: boolean }>(response)
      toast.success(result.fragments
        ? '已收取重复明信片，折成了卡牌碎片'
        : `已收取「${result.name || '明信片'}」`)
      return result
    }, () => loadSection(id, 'memory'))
  }

  /** 同意好友的求卡（把自己的重复卡送出去） */
  function agreeCardRequest(accountId: string, message: string) {
    const id = String(accountId || '')
    return mutate('agreeCard', async () => {
      const response = await api.post('/api/activity-center/travel/card/agree', { message }, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const result = payload<{ ok: boolean, cardId: string }>(response)
      toast.success('已同意求卡，明信片已送出')
      return result
    }, () => loadSection(id, 'memory'))
  }

  /** 谢绝好友的求卡 */
  function declineCardRequest(accountId: string, message: string) {
    const id = String(accountId || '')
    return mutate('declineCard', async () => {
      const response = await api.post('/api/activity-center/travel/card/decline', { message }, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const result = payload<{ ok: boolean }>(response)
      toast.success('已谢绝这次求卡')
      return result
    }, () => loadSection(id, 'memory'))
  }

  /** 把新收录的明信片标为已读（清 NEW 角标） */
  function markCardsRead(accountId: string, ids: string[]) {
    const id = String(accountId || '')
    const list = (ids || []).map(String).filter(Boolean)
    if (!list.length)
      return Promise.resolve(null)
    return mutate('markCards', async () => {
      const response = await api.post('/api/activity-center/travel/card/mark-read', { ids: list }, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      return payload<{ ok: boolean, ids: string[] }>(response)
    }, () => loadSection(id, 'memory'))
  }

  /** 领取四川图鉴进度奖励（target 为档位门槛） */
  function claimBookProgress(accountId: string, target: number) {
    const id = String(accountId || '')
    return mutate('claimBookProgress', async () => {
      const response = await api.post('/api/activity-center/travel/card/progress/claim', { target }, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const result = payload<{ ok: boolean, alreadyClaimed?: boolean, items?: Array<{ name: string, count: number }> }>(response)
      if (result?.alreadyClaimed) {
        toast.info('这一档此前已经领取过了')
      }
      else {
        const summary = (result?.items || []).map(item => `${item.name || '奖励'}×${item.count}`).join('、')
        toast.success(summary ? `领取成功：${summary}` : '图鉴进度奖励已领取')
      }
      return result
    }, () => loadSection(id, 'memory'))
  }

  /**
   * 行囊食物购买（TravelService.BuyGoods）。
   * 成功后整页刷新：背包库存、钱包余额、旅行进度都由 GetTravelInfo 重新下发。
   */
  function buyFood(accountId: string, input: { goodsId: string, count: number }) {
    const id = String(accountId || '')
    return mutate('buyFood', async () => {
      const response = await api.post('/api/activity-center/travel/food/buy', {
        goodsId: input.goodsId,
        count: input.count,
      }, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      const result = payload<{
        ok: boolean
        goodsId: string
        count: number
        gained: Array<{ id: string, count: number, name: string }>
      }>(response)
      const gained = (result.gained || [])
        .map(item => `${item.name || '道具'} ×${item.count}`)
        .join('、')
      toast.success(gained ? `已购买并放入行囊：${gained}` : '已购买并放入行囊')
      return result
    }, () => loadSection(id, 'trip'))
  }

  function claimInitial(accountId: string) {
    const id = String(accountId || '')
    return mutate('initial', async () => {
      const response = await api.post('/api/activity-center/travel/initial/claim', {}, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      toast.success('已领取初始道具')
      return payload<any>(response)
    }, () => loadSection(id, 'trip'))
  }

  return {
    activity,
    pass,
    loading,
    passLoading,
    error,
    errorCode,
    featureLocked,
    pending,
    loadedAccountId,
    /** 已领信件记录（本地留档，按账号隔离） */
    letterLog,
    /** 好友持卡缓存（cardId → 好友列表） */
    cardHolders,
    tripRunning,
    settlePending,
    claimableCount,
    load,
    loadSection,
    loadInvites,
    loadPass,
    place,
    sendInvite,
    claimPass,
    claimInitial,
    claimLetter,
    claimSettle,
    buyFood,
    unlockCard,
    loadCardHolders,
    giftCard,
    requestCard,
    claimCardGift,
    agreeCardRequest,
    declineCardRequest,
    markCardsRead,
    claimBookProgress,
    withdrawGuardDog,
    deployGuardDog,
  }
})
