<script setup lang="ts">
import type { TravelActivityDto, TravelDogDto, TravelFoodDto, TravelInviteDto, TravelLetterLogDto } from '@/stores/travel'
import { computed, onUnmounted, ref, watch } from 'vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import { useModalFocus } from '@/composables/useModalFocus'
import { travelAsset } from './assets'

const props = defineProps<{
  activity: TravelActivityDto | null
  pending?: Record<string, boolean>
  /** 接受邀请后待出发的同游伙伴，出发时原样带给服务端（companionTripNumber = 邀请里的 state，即邀请方行程序号） */
  companion?: { uid: string, inviteCode: string, nickname: string, companionTripNumber?: number } | null
  /** 当前账号头像/昵称：旅行中要与同行好友一起展示，区分单人和结伴 */
  selfAvatar?: string
  selfName?: string
  /** 已领取的信件记录（服务端领完即删，本地留档） */
  letterLog?: TravelLetterLogDto[]
  /** main = 出行准备；coop = 拆出来的同游页（结构共用，样式不必复制） */
  section?: 'main' | 'coop'
}>()
const emit = defineEmits<{
  'place': [{ foodId: string, foodCount: number, toyId: string, toyCount?: number, dogId: string, companionUid?: string, inviteCode?: string, companionTripNumber?: number }]
  /** 先收回看家的狗再出发（守护与旅行互斥） */
  'recall-place': [{ foodId: string, foodCount: number, toyId: string, toyCount?: number, dogId: string, companionUid?: string, inviteCode?: string, companionTripNumber?: number }]
  'withdraw-dog': []
  'deploy-dog': [string]
  'claim-letter': []
  /** 归家后「游历结算 → 领取」（TravelService.ClaimSettle） */
  'claim-settle': []
  /** 行囊食物库存为 0 时，点卡片打开购买弹层，确认后带 goods_id + 份数购买 */
  'buy-food': [{ goodsId: string, count: number }]
  'invite': [uid: string]
  'initial': []
  'join': [{ uid: string, inviteCode: string, nickname: string, companionTripNumber?: number }]
  'unjoin': []
}>()

/** 看板底图：extraRes 的 petTravelRecord/topBg，铺满后由 CSS 遮罩淡化成水印 */
const heroArt = `url("${travelAsset('img_petTravelRecord_topBg')}")`

const foodId = ref('')
/** 食物份数：每份按 travelMinutes 叠加（实测 2 份宠物香肠 = 8 小时） */
const foodCount = ref(1)
const toyId = ref('')
/** 玩具份数：可选，不能超过食物份数（2026-12-27 游戏更新后的规则） */
const toyCount = ref(1)
const dogId = ref('')
const inviteUid = ref('')
const nowTick = ref(Date.now())

let timer: ReturnType<typeof setInterval> | null = null
timer = setInterval(() => {
  nowTick.value = Date.now()
}, 1000)
onUnmounted(() => {
  if (timer)
    clearInterval(timer)
})

const foods = computed<TravelFoodDto[]>(() => props.activity?.foods ?? [])
const toys = computed(() => props.activity?.toys ?? [])
const dogs = computed(() => props.activity?.dogs ?? [])
const trip = computed(() => props.activity?.trip ?? null)
/**
 * 是否真的在旅行：只看 dog_states 的 state=2（服务层映射为 busy）。
 * status 是行程序号（第 1 次=1、第 2 次=2，领完结算=0），不是状态枚举：
 * 归家待结算时 status 仍是上一次的序号，混进 running 会让领取按钮永远出不来。
 */
const running = computed(() => dogs.value.some(dog => dog.busy))
/** 归家后弹出的「游历结算」待领：结算单 cities 非空且无已领标记（服务端算好下发） */
const settlePending = computed(() => !running.value && props.activity?.settlePending === true)
/** 本次出行的宠物犬（用它的头像替代文字占位） */
const runningDog = computed(() => dogs.value.find(dog => dog.busy) || dogs.value.find(dog => dog.id === String(trip.value?.dogId || '')) || null)
/** 回家休息中的狗：旅行归来要歇，顶部卡片同时给出休息倒计时 */
const restingDog = computed(() => dogs.value.find(dog => isResting(dog) && !dog.busy) || null)
/** 出行中的狗名：优先用配置名（牧羊犬），回退到后端 dogName，最后才是占位 */
const runningDogName = computed(() => runningDog.value?.name || trip.value?.dogName || '宠物')
/** 顶部标题与副标题：直接说清「哪只狗在旅行/在家」，不再出现 90002 这种编号 */
/**
 * 同行好友：只认服务端实时下发的当前行程同行名单（TravelData.field 11），双向生效。
 * 不用好友列表（ListSentInvites）兜底：state=6 是持久结伴标记，单人出行时会误展示。
 */
const mates = computed(() => props.activity?.invites?.companions ?? [])
const companionCount = computed(() => mates.value.length)
/** 结伴出发：本次行程的实时同行名单非空才算 */
const isCoop = computed(() => mates.value.length > 0)
const crewLabel = computed(() => isCoop.value ? '同行中' : '旅行中')

/** 未出行时「宠物」栏显示当前选中的那只，出行中显示真正在路上的那只 */
const selectedDogName = computed(() => dogs.value.find(dog => dog.id === dogId.value)?.name || '—')
const factsDogName = computed(() => {
  if (running.value || settlePending.value)
    return runningDogName.value
  if (restingDog.value)
    return restingDog.value.name
  if (guardDog.value)
    return guardDog.value.name
  return selectedDogName.value
})

/** 宠物寄回来的信：state=1 待领取（旅游途中/归来都可能寄） */
const letters = computed(() => (props.activity?.letters ?? []).filter(letter => letter.state === 1))
const firstLetter = computed(() => letters.value[0] ?? null)
const rewardText = computed(() => {
  const rewards = firstLetter.value?.rewards ?? []
  return rewards.map(item => `${item.name || '道具'} ×${item.count}`).join('、')
})

/** 来信记录：本地留档 + 服务端仍保留的已领信件（state > 1）合并去重，按时间倒序 */
const logOpen = ref(false)
const letterRecords = computed(() => {
  const rows: TravelLetterLogDto[] = [...(props.letterLog ?? [])]
  const seen = new Set(rows.map(row => row.key))
  for (const letter of props.activity?.letters ?? []) {
    if (letter.state <= 1)
      continue
    const key = `${letter.letterId}-${letter.createdAt}`
    if (seen.has(key))
      continue
    seen.add(key)
    rows.push({
      key,
      letterId: letter.letterId,
      dogName: letter.dogName,
      createdAt: letter.createdAt,
      claimedAt: letter.createdAt,
      rewards: letter.rewards,
    })
  }
  return rows.sort((a, b) => b.claimedAt - a.claimedAt)
})
function rewardsLine(rewards: TravelLetterLogDto['rewards']) {
  if (!rewards.length)
    return '奖励已领取'
  return rewards.map(item => `${item.name || '道具'} ×${item.count}`).join('、')
}
function clockText(sec: number) {
  if (!sec)
    return '—'
  const date = new Date(sec * 1000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const heroTitle = computed(() => {
  if (running.value)
    return `${runningDogName.value}旅行中`
  if (settlePending.value)
    return `${runningDogName.value}旅行归来`
  if (restingDog.value)
    return `${restingDog.value.name}休息中`
  if (guardDog.value)
    return `${guardDog.value.name}守护中`
  return '宠物在家等你'
})
/** 顶部副标题：旅行给归家倒计时，休息给恢复倒计时，和游戏内状态一一对应 */
const heroSubtitle = computed(() => {
  if (running.value)
    return `还需 ${durationText(remaining.value)} 归来，归家后带回明信片`
  if (settlePending.value)
    return '游历结算待领取，领完奖励才能再次出发'
  if (restingDog.value)
    return `还需 ${durationText(restLeft(restingDog.value))} 恢复，结束后可再次出发`
  if (guardDog.value)
    return '守护中，先收回才能安排旅行'
  return '选好食物和玩具就能出发'
})

/** 用户手动选过玩具（含取消）后就不再自动覆盖，尊重用户「不带玩具」的选择。
 *  必须声明在下面 watch 之前：immediate 回调 setup 时同步执行，声明靠后会触发 TDZ 报错。 */
let toyTouched = false
function toggleToy(id: string) {
  toyTouched = true
  if (toyId.value === id) {
    toyId.value = ''
    toyCount.value = 1
  } else {
    toyId.value = id
    toyCount.value = 1
  }
}

watch(() => props.activity, (value) => {
  if (!value) {
    return
  }
  if (!foodId.value || !foodUsable(value.foods.find(food => food.id === foodId.value))) {
    foodId.value = value.foods.find(food => food.owned > 0 && food.unlocked)?.id
      || value.foods.find(food => food.owned > 0)?.id
      || ''
  }
  if (!toyTouched && (!toyId.value || !(Number(value.toys.find(toy => toy.id === toyId.value)?.count ?? 0) > 0))) {
    toyId.value = value.toys.find(toy => Number(toy.count) > 0)?.id || ''
  }
  if (!dogId.value || dogBlocked(value.dogs.find(dog => dog.id === dogId.value)).value) {
    // 休息倒计时未走完的也不预选：服务端会拒绝让休息中的狗出发
    dogId.value = value.dogs.find(dog => dog.unlocked && !dog.busy && !dog.guarding
      && !dog.resting && !(dog.restRemainingSec > 0))?.id
      || value.trip.dogId
      || ''
  }
}, { immediate: true })

/** 食物能不能选：库存 > 0 且已解锁（买不了的情况下只能提示）。 */
function foodUsable(food?: TravelFoodDto | null): boolean {
  return !!food && food.owned > 0 && food.unlocked
}

/** 宠物犬不能出游的原因；返回空串表示可选。 */
function dogBlocked(dog?: TravelDogDto | null): { value: boolean, reason: string } {
  if (!dog)
    return { value: true, reason: '' }
  if (!dog.unlocked)
    return { value: true, reason: '未获得' }
  if (dog.guarding)
    return { value: true, reason: '守护中' }
  if (dog.busy)
    return { value: true, reason: '旅行中' }
  // 旅行回来要休息，休息中不能出游（服务端同样拒绝），界面给倒计时
  if (isResting(dog))
    return { value: true, reason: `休息中 ${restClock(restLeft(dog))}` }
  if (dog.fatigued)
    return { value: true, reason: '疲劳中' }
  return { value: false, reason: '' }
}

/** 服务端给的是加载时刻的服务器时间，这里用本地时钟往前推，保证倒计时不掉线。 */
const loadedAt = ref(Date.now())
watch(() => props.activity, () => {
  loadedAt.value = Date.now()
}, { immediate: true })
const tickSinceLoad = computed(() => Math.max(0, Math.floor((nowTick.value - loadedAt.value) / 1000)))

/** 休息剩余秒数：以服务端下发的结束时间戳为准，再按本地 tick 递减 */
function restLeft(dog: TravelDogDto): number {
  const end = dog.restEndTime || 0
  if (!end)
    return dog.restRemainingSec || 0
  const nowSec = (props.activity?.serverTime ?? 0) + tickSinceLoad.value
  return Math.max(0, end - nowSec)
}

/**
 * 是否休息中：state=3 或「休息结束时间戳还没到」都算。
 * 2026-12-11「旅行首页看板狗狗怎么展示.har」实测：90003 的 owned_dogs.field 2
 * 是未来的 1796998839，但 dog_states 已经是 0；只看 state 会把还在休息倒计时的狗
 * 当成可出游，服务端却会拒绝。看板、狗卡、自动化三处统一用这个判定。
 */
function isResting(dog?: TravelDogDto | null): boolean {
  return !!dog && (dog.resting === true || restLeft(dog) > 0)
}

/** 倒计时短格式：3:55:29 */
function restClock(sec: number) {
  const total = Math.max(0, Math.floor(sec))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${hours}:${pad(minutes)}:${pad(seconds)}`
}

/**
 * 狗卡状态色调：未获得才是灰的（和游戏里一样），旅行中/守护中用各自颜色区分，
 * 避免「旅行中」看起来跟「未获得」一样。
 */
type DogTone = 'idle' | 'lock' | 'trip' | 'guard' | 'rest'
function dogTone(dog: TravelDogDto): DogTone {
  if (!dog.unlocked)
    return 'lock'
  if (dog.guarding)
    return 'guard'
  if (dog.busy)
    return 'trip'
  if (isResting(dog) || dog.fatigued)
    return 'rest'
  return 'idle'
}

/**
 * 能否给这只狗启用看护。
 *
 * 抓包「看护和收回.har」：收回后 current_dog_id 清空，此时即使另一只狗在旅行中，
 * 也可以对空闲的这只调用 DeployDog 启用看护 —— 守护与旅行只对同一只狗互斥。
 * 已有守护狗时不再显示其它狗的入口，避免误切守护位。
 */
const guardDog = computed(() => {
  const id = String(props.activity?.guardDogId || '')
  return id ? dogs.value.find(dog => dog.id === id) || null : null
})

function canGuard(dog: TravelDogDto): boolean {
  if (!dog || !dog.unlocked)
    return false
  // 实网验证：休息中的狗也能 DeployDog 看家，「不能出游」不等于「不能看护」
  if (dog.guarding || dog.busy || dog.fatigued)
    return false
  return !guardDog.value
}

const level = computed(() => props.activity?.level || 1)
const exp = computed(() => props.activity?.exp || 0)
const nextLevelExp = computed(() => props.activity?.nextLevelExp || 0)
const expPercent = computed(() => {
  if (!nextLevelExp.value)
    return 0
  return Math.min(100, Math.max(0, (exp.value / nextLevelExp.value) * 100))
})

const selectedFood = computed<TravelFoodDto | null>(() => foods.value.find(food => food.id === foodId.value) || null)
const selectedToy = computed(() => toys.value.find(toy => toy.id === toyId.value) || null)
/** 服务端 place_max 是单次可投入上限，同时不能超过库存。 */
const maxPortion = computed(() => {
  const food = selectedFood.value
  if (!food)
    return 1
  return Math.max(1, Math.min(Number(food.placeMax) || 1, Number(food.owned) || 0))
})
const totalMinutes = computed(() => (selectedFood.value?.travelMinutes || 0) * foodCount.value)
/** 玩具份数上限：库存与食物份数取小（玩具不能多于食物）。 */
const maxToyCount = computed(() => {
  const toy = selectedToy.value
  if (!toy)
    return 1
  return Math.max(1, Math.min(Number(toy.count) || 0, foodCount.value))
})
/** 被邀请方同游：行囊由邀请方提供，不需要选食物和玩具，只选狗。 */
const isGuest = computed(() => !!props.companion)

watch(selectedFood, () => {
  if (foodCount.value > maxPortion.value)
    foodCount.value = maxPortion.value
})
// 食物份数减少或换玩具后，玩具份数不能超过食物份数 / 玩具库存
watch([foodCount, maxToyCount, toyId], () => {
  if (toyCount.value > maxToyCount.value)
    toyCount.value = maxToyCount.value
})

/**
 * 已解锁且上架商店的食物随时可买，和库存无关——买过一份后仍要能继续补货。
 * 未解锁只显示等级条件，不开放购买。
 */
function canBuyFood(food?: TravelFoodDto | null): boolean {
  return !!food && food.unlocked && !!food.shop?.goodsId && food.price > 0
}

const buyTargetId = ref('')
const buyFoodTarget = computed<TravelFoodDto | null>(() => (
  buyTargetId.value ? foods.value.find(food => food.id === buyTargetId.value) ?? null : null
))
const buyCount = ref(1)
const buyMax = computed(() => Math.max(1, Number(buyFoodTarget.value?.shop?.oneBuyCount) || 99))
const buyCountClamped = computed({
  get: () => Math.max(1, Math.min(buyMax.value, Math.floor(Number(buyCount.value) || 1))),
  set: (value: number) => { buyCount.value = Math.max(1, Math.min(buyMax.value, Math.floor(Number(value) || 1))) },
})
watch(buyMax, () => { buyCountClamped.value = buyCountClamped.value })
const buyTotal = computed(() => (buyFoodTarget.value?.price || 0) * buyCount.value)
const buyCurrency = computed(() => buyFoodTarget.value?.currency || (buyFoodTarget.value?.shop?.currencyId === '1004' ? '钻石' : '金币'))
const buyBalance = computed(() => {
  const wallet = props.activity?.wallet
  if (buyCurrency.value === '钻石')
    return Number(wallet?.diamond || 0)
  if (buyCurrency.value === '金豆豆')
    return Number(wallet?.goldBean || 0)
  return Number(wallet?.gold || 0)
})
const buyEnough = computed(() => buyBalance.value >= buyTotal.value)

function openBuy(food: TravelFoodDto) {
  if (!canBuyFood(food))
    return
  buyTargetId.value = food.id
  buyCount.value = 1
}
function closeBuy() {
  buyTargetId.value = ''
}
const buyDialog = ref<HTMLElement | null>(null)
useModalFocus(() => !!buyFoodTarget.value, buyDialog, closeBuy)

function confirmBuy() {
  const target = buyFoodTarget.value
  if (!target || !canBuyFood(target) || props.pending?.buyFood || !buyEnough.value)
    return
  emit('buy-food', { goodsId: String(target.shop?.goodsId), count: buyCountClamped.value })
  closeBuy()
}

/** 1 万 / 20 这种标价：大数按中文习惯压缩，弹层里仍显示精确总价。 */
function priceText(value: number): string {
  const n = Math.max(0, Math.floor(value))
  if (n >= 10000 && n % 10000 === 0)
    return `${n / 10000}万`
  return n.toLocaleString('zh-CN')
}

/** 点卡片只做选中；购买走卡片上独立的「购买」按钮。 */
function selectFood(food: TravelFoodDto) {
  if (!foodUsable(food))
    return
  if (foodId.value !== food.id)
    foodCount.value = 1
  foodId.value = food.id
}

function setCount(next: number) {
  foodCount.value = Math.max(1, Math.min(maxPortion.value, Math.floor(next) || 1))
}
function setToyCount(next: number) {
  toyCount.value = Math.max(1, Math.min(maxToyCount.value, Math.floor(next) || 1))
}

/** 分钟 → 「4时」/「4时30分」，用于「单份时长」。 */
function durationShort(minutes: number) {
  const total = Math.max(0, Math.round(minutes))
  const hours = Math.floor(total / 60)
  const mins = total % 60
  if (hours > 0 && mins > 0)
    return `${hours}时${mins}分`
  if (hours > 0)
    return `${hours}时`
  return `${mins}分`
}

function rarityColor(food: TravelFoodDto) {
  return food.rarityColor ? `#${food.rarityColor}` : ''
}

/** 后端给的是服务端时间算出的剩余秒数，这里用本地时钟往前推。 */
const baseRemaining = ref(0)
const baseAt = ref(0)
watch(() => trip.value?.endTime, () => {
  baseRemaining.value = trip.value?.remainingSec ?? 0
  baseAt.value = Date.now()
}, { immediate: true })

const remaining = computed(() => {
  if (!running.value)
    return 0
  const elapsed = Math.floor((nowTick.value - baseAt.value) / 1000)
  return Math.max(0, baseRemaining.value - elapsed)
})
const progress = computed(() => {
  const minutes = trip.value?.travelMinutes ?? 0
  if (!minutes || !running.value)
    return 0
  return Math.min(100, Math.max(0, ((minutes * 60 - remaining.value) / (minutes * 60)) * 100))
})
function countClock(total: number) {
  const sec = Math.max(0, Math.floor(total))
  const hours = Math.floor(sec / 3600)
  const minutes = Math.floor((sec % 3600) / 60)
  const seconds = sec % 60
  const pad = (value: number) => String(value).padStart(2, '0')
  return hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`
}
/** 顶部倒计时：旅行中显示归家倒计时，休息中显示恢复倒计时 */
const heroClock = computed(() => {
  if (running.value)
    return countClock(remaining.value)
  if (restingDog.value)
    return countClock(restLeft(restingDog.value))
  return ''
})
/** 宠物栏状态标签：和狗卡、标题用同一套判断，杜绝上下表述不一 */
const heroTag = computed(() => running.value ? '旅行中' : settlePending.value ? '结算待领' : restingDog.value ? '休息中' : guardDog.value ? '守护中' : '在家')
const heroTone = computed(() => running.value || settlePending.value ? 'go' : restingDog.value || guardDog.value ? 'rest' : 'home')

const received = computed<TravelInviteDto[]>(() => props.activity?.invites.received ?? [])
const inviteCode = computed(() => props.activity?.invites.inviteCode ?? '')
const busy = computed(() => props.pending ?? {})

const friendKeyword = ref('')
const uidOpen = ref(false)
const failedAvatars = ref(new Set<string>())

/**
 * 好友状态位：实测 ListSentInvites 的 entry.field 5。
 * 1 可邀请 / 3 好友旅行中 / 4 疲劳中 / 6 已结伴（客户端没有静态枚举表，文案硬编码）。
 * 6 不等于「本次行程正在同游」：它是持久结伴关系，是否同行只认实时名单（field 11）。
 */
const FRIEND_STATE = { INVITABLE: 1, TRAVELING: 3, FATIGUED: 4, COMPANION: 6 }

/** 该好友是否真的在本次行程的实时同行名单里。 */
function isMate(uid: string | number) {
  return mates.value.some(mate => String(mate.uid) === String(uid))
}

function inviteState(row: TravelInviteDto) {
  if (row.pending)
    return '已邀请'
  if (row.state === FRIEND_STATE.COMPANION)
    return isMate(row.uid) ? '同行中' : '已结伴'
  if (row.state === FRIEND_STATE.TRAVELING)
    return '旅行中'
  if (row.state === FRIEND_STATE.FATIGUED)
    return '疲劳中'
  return '不可邀请'
}

/** 好友已旅行时长：后端算好 elapsedSec，前端只加本地流逝的秒数。 */
function elapsedOf(row: TravelInviteDto) {
  if (!row.beginTime || row.state !== FRIEND_STATE.TRAVELING)
    return 0
  return Math.max(0, (row.elapsedSec || 0) + tickSinceLoad.value)
}

function durationText(sec: number) {
  const total = Math.max(0, Math.floor(sec))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  if (hours > 0)
    return `${hours}时${minutes}分`
  if (minutes > 0)
    return `${minutes}分`
  return `${total}秒`
}

/** 出发后 60 分钟内的邀请窗口剩余秒数。 */
const inviteLeft = computed(() => {
  const deadline = props.activity?.invites.inviteDeadline ?? 0
  if (!deadline)
    return 0
  return Math.max(0, deadline - ((props.activity?.serverTime ?? 0) + tickSinceLoad.value))
})

const inviteOpen = computed(() => (props.activity?.invites.inviteOpen ?? false) && inviteLeft.value > 0)
const alreadyCompanion = computed(() => props.activity?.invites.alreadyCompanion ?? false)

const friends = computed<TravelInviteDto[]>(() => props.activity?.invites.sent ?? [])
const filteredRows = computed<TravelInviteDto[]>(() => {
  const keyword = friendKeyword.value.trim().toLowerCase()
  if (!keyword)
    return friends.value
  return friends.value.filter(row => (
    (row.nickname || '').toLowerCase().includes(keyword) || String(row.uid).includes(keyword)
  ))
})

function markAvatarFailed(uid: string) {
  failedAvatars.value = new Set(failedAvatars.value).add(uid)
}

function inviteBlocked(): boolean {
  return !!busy.value.invite || alreadyCompanion.value || !inviteOpen.value
}

function inviteFriend(uid: string) {
  if (inviteBlocked() || !/^[1-9]\d{4,19}$/.test(uid))
    return
  emit('invite', uid)
}

/** 出发前还有看家的狗时，先问一句再收回（游戏里就是这个弹窗） */
const recallAsk = ref(false)

function placePayload() {
  return {
    // 被邀请方同游不用选食物和玩具：行囊由邀请方提供，只带狗 + 邀请参数
    foodId: isGuest.value ? '' : foodId.value,
    foodCount: isGuest.value ? 0 : foodCount.value,
    toyId: isGuest.value ? '' : toyId.value,
    toyCount: isGuest.value ? 0 : (toyId.value ? toyCount.value : 0),
    dogId: dogId.value,
    companionUid: props.companion?.uid,
    inviteCode: props.companion?.inviteCode,
    companionTripNumber: props.companion?.companionTripNumber,
  }
}

function submitPlace() {
  // 单人出发必须有食物；被邀请方同游不用选食物和玩具（行囊由邀请方提供）
  if ((!isGuest.value && !foodId.value) || !dogId.value || running.value || settlePending.value)
    return
  // 守护与旅行只对**同一只狗**互斥：选了别的空闲狗就直接出发，
  // 不必因为农场有任意一只守护狗就打断用户问「是否收回」。
  // 保留这个分支是给数据陈旧兜底：刚启用看护、界面还没刷到时下拉里可能仍选中它。
  if (guardDog.value && guardDog.value.id === dogId.value) {
    recallAsk.value = true
    return
  }
  emit('place', placePayload())
}

function confirmRecall() {
  recallAsk.value = false
  emit('recall-place', placePayload())
}

function cancelRecall() {
  recallAsk.value = false
}

function submitInvite() {
  const uid = inviteUid.value.trim()
  if (!/^[1-9]\d{4,19}$/.test(uid))
    return
  emit('invite', uid)
  inviteUid.value = ''
  uidOpen.value = false
}
</script>

<template>
  <div class="trip">
    <section
      v-if="section !== 'coop'"
      class="hero"
      :class="{ 'hero--running': running }"
      :style="{ '--hero-art': heroArt }"
    >
      <div class="hero__top">
        <div class="hero__who">
          <span class="hero__avatar">
            <img v-if="runningDog?.image" :src="travelAsset(runningDog.image)" alt="">
            <template v-else>
              {{ running ? '旅' : '家' }}
            </template>
          </span>
          <div>
            <b>{{ heroTitle }}</b>
            <p>{{ heroSubtitle }}</p>
          </div>
        </div>
        <button
          v-if="settlePending"
          type="button"
          class="hero__settle"
          :disabled="busy.claimSettle"
          @click="emit('claim-settle')"
        >
          {{ busy.claimSettle ? '领取中…' : '领取游历结算' }}
        </button>
        <span v-else-if="heroClock" class="hero__clock">{{ heroClock }}</span>
        <button v-else type="button" class="hero__ghost" :disabled="busy.initial" @click="emit('initial')">
          {{ busy.initial ? '领取中…' : '领初始道具' }}
        </button>
      </div>

      <div v-if="running" class="hero__progress">
        <i :style="{ width: `${progress}%` }" />
      </div>

      <!-- 谁在路上：自己 + 同行好友，一眼区分单人旅行还是结伴 -->
      <div v-if="running" class="crew">
        <span class="crew__tag" :class="isCoop ? 'crew__tag--coop' : 'crew__tag--solo'">{{ crewLabel }}</span>
        <span class="crew__faces">
          <span class="crew__face crew__face--self" :title="selfName || '我'">
            <img v-if="selfAvatar" :src="selfAvatar" alt="">
            <template v-else>{{ (selfName || '我').slice(0, 1) }}</template>
          </span>
          <span
            v-for="mate in mates"
            :key="mate.uid"
            class="crew__face"
            :title="mate.nickname"
          >
            <img v-if="mate.avatar" :src="mate.avatar" alt="">
            <template v-else>{{ (mate.nickname || '友').slice(0, 1) }}</template>
          </span>
        </span>
        <span class="crew__who">{{ isCoop ? `我 + ${companionCount} 位好友` : '只有我' }}</span>
      </div>

      <div class="levelbar">
        <span class="levelbar__lv">Lv.{{ level }}</span>
        <div class="levelbar__meter">
          <i :style="{ width: `${expPercent}%` }" />
        </div>
        <span class="levelbar__exp">
          {{ exp }}<template v-if="nextLevelExp"> / {{ nextLevelExp }}</template> 经验
        </span>
        <span v-if="activity?.levelSkills?.length" class="levelbar__skills">
          <em v-for="skill in activity.levelSkills" :key="skill.id">{{ skill.name }}</em>
        </span>
      </div>

      <dl class="hero__facts">
        <div>
          <dt>宠物</dt>
          <dd class="hero__dog">
            {{ factsDogName }}
            <em class="hero__tag" :class="`hero__tag--${heroTone}`">{{ heroTag }}</em>
          </dd>
        </div>
        <div>
          <dt>食物</dt>
          <dd>{{ trip?.food?.name || '—' }}{{ trip?.food ? ` ×${trip.food.count}` : '' }}</dd>
        </div>
        <div>
          <dt>玩具</dt>
          <dd>{{ trip?.toy?.name || '—' }}{{ trip?.toy ? ` ×${trip.toy.count}` : '' }}</dd>
        </div>
        <div>
          <dt>我的邀请码</dt>
          <dd class="hero__code">{{ inviteCode ? inviteCode.slice(0, 8) : '—' }}</dd>
        </div>
      </dl>
    </section>

    <!-- 游历结算：归家后 status=1，游戏里弹「游历结算」点领取才入账（ClaimSettle） -->
    <section v-if="section !== 'coop' && settlePending" class="settle">
      <span class="settle__badge" aria-hidden="true">结</span>
      <div class="settle__body">
        <div class="settle__head">
          <b>游历结算待领取</b>
          <span>{{ runningDogName }} 已归家，领取后即可再次出发</span>
        </div>
        <div class="settle__items">
          <em v-for="label in ['基础奖励', '随机奖励', '事件奖励', '剩余道具']" :key="label">{{ label }}</em>
          <span>游历经验</span>
        </div>
      </div>
      <button
        type="button"
        class="settle__btn"
        :disabled="busy.claimSettle"
        @click="emit('claim-settle')"
      >
        {{ busy.claimSettle ? '领取中…' : '领取' }}
      </button>
    </section>

    <!-- 宠物寄回来的信：有就置顶提醒，点领取拿奖励（抓包 20 金豆豆） -->
    <section v-if="section !== 'coop' && letters.length" class="mailbox">
      <span class="mailbox__badge" aria-hidden="true">信</span>
      <div class="mailbox__text">
        <b>{{ firstLetter?.dogName }} 寄来一封信</b>
        <small>{{ rewardText || '点击领取奖励' }}</small>
      </div>
      <button
        type="button"
        class="mailbox__btn"
        :disabled="busy.claimLetter"
        @click="emit('claim-letter')"
      >
        {{ busy.claimLetter ? '领取中…' : '领取' }}
      </button>
    </section>

    <!-- 来信记录：信件领完服务端就删了，这里留一份本地账，能看到领过什么 -->
    <section v-if="section !== 'coop' && letterRecords.length" class="letterlog">
      <button type="button" class="letterlog__head" :aria-expanded="logOpen" @click="logOpen = !logOpen">
        <span class="letterlog__icon" aria-hidden="true">✉</span>
        <span class="letterlog__title">来信记录</span>
        <span class="letterlog__count">已领 {{ letterRecords.length }} 封</span>
        <i class="letterlog__arrow" :class="{ 'letterlog__arrow--open': logOpen }" />
      </button>
      <ul v-if="logOpen" class="letterlog__list">
        <li v-for="row in letterRecords" :key="row.key" class="letterlog__row">
          <div class="letterlog__main">
            <b>{{ row.dogName || '宠物' }} 的来信</b>
            <small>{{ clockText(row.claimedAt) }}</small>
          </div>
          <span class="letterlog__gifts">{{ rewardsLine(row.rewards) }}</span>
        </li>
      </ul>
    </section>

    <section v-if="section !== 'coop'" class="picker">
      <header class="picker__head">
        <div>
          <h3>准备出发</h3>
          <p>配好食物、玩具与宠物犬，再开始这段旅程。</p>
        </div>
        <span class="picker__sequence" aria-hidden="true"><i>食物</i><b>›</b><i>伙伴</i><b>›</b><i>出发</i></span>
      </header>

      <div v-if="companion" class="coop">
        <span class="coop__dot" />
        <span class="coop__text">与 <b>{{ companion.nickname }}</b> 结伴出发（须在邀请窗口内）· 行囊由对方提供，不用选食物和玩具</span>
        <button type="button" class="coop__off" @click="emit('unjoin')">
          取消同游
        </button>
      </div>

      <div class="picker__grid" :class="{ 'picker__grid--guest': isGuest }">
      <div v-if="!isGuest" class="field">
        <div class="field__head">
          <span class="field__title">食物<em>必选</em></span>
          <span class="field__hint">可带多份，时长按份数叠加</span>
        </div>
        <div class="picks picks--food">
          <div
            v-for="food in foods"
            :key="food.id"
            class="pick pick--food"
            :class="{ 'pick--on': foodId === food.id, 'pick--off': !food.unlocked }"
            role="button"
            :aria-label="`选中 ${food.name}`"
            :tabindex="foodUsable(food) ? 0 : -1"
            @click="selectFood(food)"
            @keydown.enter.prevent="selectFood(food)"
            @keydown.space.prevent="selectFood(food)"
          >
            <span class="pick__art">
              <img v-if="food.image" :src="travelAsset(food.image)" alt="" loading="lazy">
              <span v-else class="pick__art-text">{{ food.name.slice(0, 1) }}</span>
              <em
                v-if="food.rarity >= 3"
                class="pick__rarity"
                :style="{ background: rarityColor(food) }"
              >{{ food.rarity }}★</em>
            </span>
            <span class="pick__body">
              <b>{{ food.name }}</b>
              <small>{{ durationShort(food.travelMinutes) }}/份</small>
              <small class="pick__stock">库存 {{ food.owned }}</small>
              <small v-if="!food.unlocked" class="pick__lock">Lv.{{ food.unlockLevel }} 解锁</small>
              <small v-else-if="food.price > 0" class="pick__price">
                <span class="cur" :class="food.shop?.currencyId === '1004' ? 'cur--diamond' : 'cur--gold'">{{ food.currency || '金币' }}</span>
                {{ priceText(food.price) }}/份
              </small>
            </span>
            <button
              v-if="canBuyFood(food)"
              type="button"
              class="pick__buy"
              :aria-label="`购买 ${food.name}`"
              :title="`购买 ${food.name}（${food.currency || '金币'} ${priceText(food.price)}/份）`"
              @click.stop="openBuy(food)"
            >购买</button>
          </div>
        </div>

        <div v-if="selectedFood" class="portion">
        <div class="portion__label">
          <b>{{ selectedFood.name }}</b>
          <small>单份 {{ durationShort(selectedFood.travelMinutes) }} · 最多 {{ maxPortion }} 份</small>
        </div>
        <div class="stepper">
          <button type="button" :disabled="foodCount <= 1" @click="setCount(foodCount - 1)">
            −
          </button>
          <b>{{ foodCount }}</b>
          <button type="button" :disabled="foodCount >= maxPortion" @click="setCount(foodCount + 1)">
            ＋
          </button>
        </div>
        <div class="portion__total">
          <span>行程时长</span>
          <b>{{ durationText(totalMinutes * 60) }}</b>
        </div>
        </div>
      </div>

      <div v-if="!isGuest" class="field">
        <div class="field__head">
          <span class="field__title">玩具<em>可选</em></span>
          <span class="field__hint">可带多份，数量不能超过食物份数</span>
        </div>
        <div class="picks picks--toy">
          <button
            v-for="toy in toys"
            :key="toy.id"
            type="button"
            class="pick pick--sm"
            :class="{ 'pick--on': toyId === toy.id, 'pick--off': Number(toy.count) <= 0 }"
            :disabled="Number(toy.count) <= 0"
            :title="toyId === toy.id ? '再次点击取消带玩具' : ''"
            @click="toggleToy(toy.id)"
          >
            <span class="pick__art">
              <img v-if="toy.image" :src="travelAsset(toy.image)" alt="" loading="lazy">
              <span v-else class="pick__art-text">{{ toy.name.slice(0, 1) }}</span>
            </span>
            <span class="pick__body">
              <b>{{ toy.name }}</b>
              <small>{{ toy.desc || toy.type }}</small>
              <small class="pick__stock">库存 {{ toy.count }}</small>
            </span>
          </button>
        </div>
        <div v-if="selectedToy" class="portion">
        <div class="portion__label">
          <b>{{ selectedToy.name }}</b>
          <small>库存 {{ selectedToy.count }} · 最多 {{ maxToyCount }} 份（不超过食物 {{ foodCount }} 份）</small>
        </div>
        <div class="stepper">
          <button type="button" :disabled="toyCount <= 1" @click="setToyCount(toyCount - 1)">
            −
          </button>
          <b>{{ toyCount }}</b>
          <button type="button" :disabled="toyCount >= maxToyCount" @click="setToyCount(toyCount + 1)">
            ＋
          </button>
        </div>
        </div>
      </div>

      <div class="field">
        <div class="field__head">
          <span class="field__title">宠物犬<em>必选</em></span>
          <span class="field__hint">{{ isGuest ? '选一只空闲的狗即可，不用选食物和玩具' : '能出游的狗带「加快」加成；休息中的狗也能点「看护」，守护中的要先收回才能出游' }}</span>
        </div>

        <div v-if="guardDog" class="guardbar">
          <img class="guardbar__art" :src="travelAsset(guardDog.image)" alt="">
          <div class="guardbar__text">
            <b>{{ guardDog.name }} 正在农场守护</b>
            <small>收回后这只狗就能出门旅行</small>
          </div>
          <button type="button" class="guardbar__btn" :disabled="busy.withdrawDog" @click="emit('withdraw-dog')">
            {{ busy.withdrawDog ? '收回中…' : '收回宠物' }}
          </button>
        </div>

        <div class="picks picks--dog">
          <div
            v-for="dog in dogs"
            :key="dog.id"
            class="pick pick--dog"
            :class="[
              `pick--${dogTone(dog)}`,
              {
                'pick--on': dogId === dog.id && !dogBlocked(dog).value,
                // 这张卡上有可执行动作（收回 / 启用看护）：按钮用主色，别跟着卡片一起灰
                'pick--action': dog.guarding || canGuard(dog),
              },
            ]"
            role="button"
            :tabindex="dogBlocked(dog).value ? -1 : 0"
            @click="!dogBlocked(dog).value && (dogId = dog.id)"
            @keydown.enter="!dogBlocked(dog).value && (dogId = dog.id)"
          >
            <span class="pick__art">
              <img
                v-if="dog.image"
                :src="travelAsset(dog.image)"
                alt=""
                loading="lazy"
              >
              <span v-else class="pick__art-text">{{ dog.name.slice(0, 1) }}</span>
            </span>
            <span class="pick__body">
              <b>{{ dog.name }}</b>
              <small>旅行加快 +{{ dog.speedBonus }}%</small>
              <span v-if="dog.skillList?.length" class="pick__skills">
                <em v-for="skill in dog.skillList" :key="skill.id" :title="skill.desc">{{ skill.name }}</em>
              </span>
              <span class="pick__badges">
                <em v-if="!dog.unlocked" class="badge badge--lock">未获得</em>
                <em v-else-if="dog.guarding" class="badge badge--guard" title="在农场守护中，收回后才能出游">守护中</em>
                <em
                  v-else-if="dog.busy"
                  class="badge badge--busy"
                  :title="`${dog.name}正在旅途中，归家领取后才能再出门`"
                >
                  旅行中
                </em>
                <em
                  v-else-if="isResting(dog)"
                  class="badge badge--busy badge--clock"
                  :title="`旅行回来要休息，${restClock(restLeft(dog))} 后才能再出游`"
                >
                  休息中 {{ restClock(restLeft(dog)) }}
                </em>
                <em v-else-if="dog.fatigued" class="badge badge--busy" title="刚结束行程，休息后才能再出门">疲劳中</em>
                <em v-else class="badge badge--ok">可出游</em>
              </span>
            </span>
            <button
              v-if="dog.guarding"
              type="button"
              class="pick__recall"
              :disabled="busy.withdrawDog"
              @click.stop="emit('withdraw-dog')"
            >
              {{ busy.withdrawDog ? '收回中…' : '收回' }}
            </button>
            <button
              v-else-if="canGuard(dog)"
              type="button"
              class="pick__guard"
              :disabled="busy.deployDog"
              @click.stop="emit('deploy-dog', dog.id)"
            >
              {{ busy.deployDog ? '启用中…' : '启用看护' }}
            </button>
          </div>
        </div>
      </div>
      </div>

      <div class="picker__foot">
        <div class="picker__summary">
          <template v-if="selectedDogName !== '—' && (isGuest || selectedFood)">
            <span class="picker__summary-title">本次行囊</span>
            <template v-if="isGuest">
              <em class="picker__chip picker__chip--muted">行囊由对方提供</em>
            </template>
            <template v-else>
              <em v-if="selectedFood" class="picker__chip">{{ selectedFood.name }} ×{{ foodCount }}</em>
              <em v-if="selectedToy" class="picker__chip">{{ selectedToy.name }} ×{{ toyCount }}</em>
              <em v-else class="picker__chip picker__chip--muted">不带玩具</em>
            </template>
            <em class="picker__chip">{{ selectedDogName }}</em>
            <em v-if="!isGuest" class="picker__chip picker__chip--time">{{ durationText(totalMinutes * 60) }}</em>
          </template>
          <span v-else class="picker__summary-empty">选好食物和狗狗就能出发</span>
        </div>
        <button
          type="button"
          class="picker__go"
          :disabled="running || settlePending || busy.place || !dogId || (!isGuest && !foodId)"
          @click="submitPlace"
        >
          <span class="i-carbon-send text-base" aria-hidden="true" />
          {{ running ? `${runningDogName}旅途中，等待归家` : settlePending ? '先领取游历结算' : busy.place ? '出发中…' : isGuest ? '接受邀请并出发' : '确认出发' }}
        </button>
      </div>
    </section>

    <section v-if="section === 'coop'" class="company">
      <header class="picker__head">
        <h3>同游</h3>
        <span>{{ alreadyCompanion ? '已有同行，不能再邀请好友' : '邀请好友一起旅行，同游可加速行程' }}</span>
      </header>

      <div v-if="running && !alreadyCompanion" class="window" :class="{ 'window--closed': !inviteOpen }">
        <span>宠物出门旅行 1 小时内可邀请好友</span>
        <b v-if="inviteOpen">{{ durationText(inviteLeft) }}</b>
        <b v-else>窗口已关闭</b>
      </div>

      <div class="company__grid">
        <div class="company__col">
          <div class="company__head">
            <h4>收到的邀请 <em>{{ received.length }}</em></h4>
          </div>
          <ul v-if="received.length" class="people">
            <li v-for="row in received" :key="row.uid" class="person person--linked">
              <img
                v-if="row.avatar && !failedAvatars.has(String(row.uid))"
                class="person__avatar"
                :src="row.avatar"
                alt=""
                @error="markAvatarFailed(String(row.uid))"
              >
              <span v-else class="person__avatar person__avatar--text">{{ (row.nickname || row.uid).slice(0, 1) }}</span>
              <div class="person__meta">
                <b>{{ row.nickname || row.uid }}</b>
                <small>
                  总时长 {{ ((row.durationSec || 0) / 3600).toFixed(1) }} 时
                  <template v-if="row.durationMin"> · 约 {{ Math.round(row.durationMin / 60) }} 小时</template>
                </small>
              </div>
              <div class="person__actions">
                <button
                  type="button"
                  class="mini mini--primary"
                  :disabled="running"
                  @click="emit('join', { uid: String(row.uid), inviteCode: row.inviteCode, nickname: row.nickname || String(row.uid), companionTripNumber: Number(row.state) || undefined })"
                >
                  {{ running ? '行程中' : '去准备' }}
                </button>
                  </div>
            </li>
          </ul>
          <p v-else class="empty-line">
            还没有收到同游邀请
          </p>
        </div>

        <div class="company__col">
          <div class="company__head">
            <h4>好友 <em>{{ filteredRows.length }}</em></h4>
            <div class="company__tools">
              <input
                v-model="friendKeyword"
                type="search"
                class="company__search"
                placeholder="搜索好友"
              >
              <button
                v-if="!alreadyCompanion"
                type="button"
                class="company__uid"
                :class="{ 'company__uid--on': uidOpen }"
                @click="uidOpen = !uidOpen"
              >
                按 uid
              </button>
            </div>
          </div>

          <div v-if="uidOpen && !alreadyCompanion" class="company__invite">
            <input
              v-model="inviteUid"
              type="text"
              inputmode="numeric"
              placeholder="好友 uid（数字）"
              class="company__input"
              @keyup.enter="submitInvite"
            >
            <button
              type="button"
              class="mini mini--primary"
              :disabled="inviteBlocked() || !/^[1-9]\d{4,19}$/.test(inviteUid.trim())"
              @click="submitInvite"
            >
              {{ busy.invite ? '发送中…' : '邀请' }}
            </button>
          </div>

          <div v-if="alreadyCompanion" class="locked">
            <span class="locked__mark">同行</span>
            <p class="locked__title">
              已有同行，不能再邀请好友哦
            </p>
            <p class="locked__hint">
              {{ companionCount }} 位好友正在与你同游，行程结束后可再邀请
            </p>
          </div>

          <template v-else>
            <ul v-if="filteredRows.length" class="people">
              <li
                v-for="row in filteredRows"
                :key="row.uid"
                class="person"
                :class="{ 'person--busy': row.state === FRIEND_STATE.TRAVELING }"
              >
                <img
                  v-if="row.avatar && !failedAvatars.has(String(row.uid))"
                  class="person__avatar"
                  :src="row.avatar"
                  alt=""
                  @error="markAvatarFailed(String(row.uid))"
                >
                <span v-else class="person__avatar person__avatar--text">{{ (row.nickname || row.uid).slice(0, 1) }}</span>
                <div class="person__meta">
                  <b>{{ row.nickname || row.uid }}</b>
                  <small>
                    <template v-if="row.level">Lv.{{ row.level }}</template>
                    <template v-else>UID {{ row.uid }}</template>
                    <template v-if="row.state === FRIEND_STATE.TRAVELING">
                      · 已出发 {{ durationText(elapsedOf(row)) }}
                    </template>
                  </small>
                </div>
                <button
                  v-if="row.state === FRIEND_STATE.INVITABLE && !row.pending"
                  type="button"
                  class="mini mini--primary mini--invite"
                  :disabled="inviteBlocked()"
                  :title="inviteOpen ? '' : '已超出出发后 60 分钟的邀请窗口'"
                  @click="inviteFriend(String(row.uid))"
                >
                  {{ busy.invite ? '邀请中…' : '邀请同游' }}
                </button>
                <span
                  v-else-if="row.pending"
                  class="person__state person__state--pending"
                  title="邀请已发出，等待好友响应；对方接受后本次行程才会计入同行"
                >
                  已邀请
                </span>
                <span
                  v-else-if="row.state === FRIEND_STATE.TRAVELING"
                  class="person__state person__state--busy"
                >
                  旅行中 {{ durationText(elapsedOf(row)) }}
                </span>
                <span
                  v-else-if="row.state === FRIEND_STATE.FATIGUED"
                  class="person__state person__state--fatigue"
                  title="好友的宠物疲劳中，休息后才能同游"
                >
                  疲劳中
                </span>
                <span
                  v-else
                  class="person__state person__state--done"
                  :title="isMate(row.uid) ? '正在与你同游本次行程' : '已接受过同游邀请，成为结伴好友，本活动内不可重复邀请'"
                >
                  {{ inviteState(row) }}
                </span>
              </li>
            </ul>
            <p v-else-if="friendKeyword.trim()" class="empty-line">
              没找到匹配的好友
            </p>
            <p v-else class="empty-line">
              好友列表为空，可用右上角「按 uid」邀请
            </p>
          </template>
        </div>
      </div>
    </section>

    <!-- 行囊里已解锁但库存为 0 的食物：点卡片弹出购买框（BuyGoods） -->
    <Teleport to="body">
      <div v-if="buyFoodTarget" class="ask ask--purchase" @click.self="closeBuy">
        <section ref="buyDialog" class="buy" role="dialog" aria-modal="true" aria-labelledby="travel-buy-title" tabindex="-1">
          <button type="button" class="buy__close" aria-label="关闭购买窗口" :disabled="busy.buyFood" @click="closeBuy">×</button>
          <div class="buy__eyebrow">宠物旅行 · 行囊补给</div>
          <h3 id="travel-buy-title" class="buy__title">补充旅行食物</h3>
          <div class="buy__item">
            <span class="buy__art">
              <img v-if="buyFoodTarget.image" :src="travelAsset(buyFoodTarget.image)" alt="">
              <span v-else>{{ buyFoodTarget.name.slice(0, 1) }}</span>
            </span>
            <div class="buy__meta">
              <b>{{ buyFoodTarget.name }}</b>
              <p>{{ buyFoodTarget.desc || '放入行囊后即可带去旅行' }}</p>
            </div>
          </div>
          <div class="buy__stepper">
            <button type="button" :disabled="buyCount <= 1" @click="buyCount = Math.max(1, buyCount - 1)">−</button>
            <span class="buy__track">
              <input
                v-model.number="buyCountClamped"
                type="range"
                min="1"
                :max="buyMax"
                step="1"
                :aria-label="`购买数量，最多 ${buyMax} 份`"
              >
            </span>
            <button type="button" :disabled="buyCount >= buyMax" @click="buyCount = Math.min(buyMax, buyCount + 1)">＋</button>
            <button type="button" class="buy__max" @click="buyCount = buyMax">最多</button>
          </div>
          <div class="buy__sum">
            <span>购买数量：<b>{{ buyCount }}</b> 份</span>
            <span class="buy__price">
              <span class="cur" :class="buyCurrency === '钻石' ? 'cur--diamond' : 'cur--gold'">{{ buyCurrency }}</span>
              {{ buyTotal.toLocaleString('zh-CN') }}
            </span>
          </div>
          <p class="buy__balance" :class="{ 'buy__balance--low': !buyEnough }">
            当前余额 {{ buyBalance.toLocaleString('zh-CN') }} {{ buyCurrency }}
            <template v-if="!buyEnough"> · 还差 {{ (buyTotal - buyBalance).toLocaleString('zh-CN') }}</template>
          </p>
          <button
            type="button"
            class="buy__ok"
            :disabled="!buyEnough || busy.buyFood"
            @click="confirmBuy"
          >
            {{ busy.buyFood ? '购买中…' : (!buyEnough ? `${buyCurrency}不足` : '确认购买') }}
          </button>
        </section>
      </div>
    </Teleport>

    <!-- 出发前有狗在看家：使用项目通用确认弹窗，并明确实际动作。 -->
    <ConfirmModal
      :show="recallAsk"
      title="收回看护并出发？"
      :message="`将先收回 ${guardDog?.name || '看护中的宠物犬'}，然后让 ${dogs.find(dog => dog.id === dogId)?.name || '选中的宠物犬'} 开始旅行。`"
      confirm-text="收回并出发"
      cancel-text="再想想"
      type="primary"
      @confirm="confirmRecall"
      @cancel="cancelRecall"
      @close="cancelRecall"
    />
  </div>
</template>

<style scoped>
.trip {
  --chuanshu-accent: #c96a35;
  --chuanshu-accent-soft: #fbeee2;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.hero {
  /* 纸色遮罩：把底图压成水印，保证浅/深色主题下文字都读得清 */
  --hero-veil-top: rgb(255 253 246 / 82%);
  --hero-veil-mid: rgb(255 253 246 / 86%);
  --hero-veil-bottom: rgb(255 253 246 / 93%);
  --hero-track: #eee4d2;
  padding: 16px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-card);
  background-color: var(--ui-surface-solid);
  /* 顶部留出一点画的暖意，中下部文字密集处遮得更实 */
  background-image:
    linear-gradient(180deg, var(--hero-veil-top) 0%, var(--hero-veil-mid) 58%, var(--hero-veil-bottom) 100%),
    var(--hero-art);
  background-position: center, center 58%;
  background-size: auto, cover;
  background-repeat: no-repeat, no-repeat;
  box-shadow: var(--ui-shadow-sm);
}
.dark .hero {
  --hero-veil-top: rgb(26 31 37 / 84%);
  --hero-veil-mid: rgb(26 31 37 / 88%);
  --hero-veil-bottom: rgb(26 31 37 / 94%);
  --hero-track: #333c44;
}
.hero__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.hero__who {
  display: flex;
  align-items: center;
  gap: 11px;
}
.hero__avatar {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  overflow: hidden;
  flex: none;
  border-radius: 12px;
  font-size: 15px;
  font-weight: 700;
  color: var(--chuanshu-accent);
  background: var(--chuanshu-accent-soft);
}
.hero__avatar img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #fff;
}
.hero__who b {
  font-size: 14px;
  color: var(--ui-ink);
}
.hero__who p {
  margin: 3px 0 0;
  font-size: 11.5px;
  color: var(--ui-muted);
}
.hero__clock {
  font-size: 20px;
  font-weight: 700;
  color: var(--chuanshu-accent);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.5px;
}
.hero__ghost {
  padding: 6px 13px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  font-size: 11.5px;
  color: var(--ui-muted);
  background: var(--ui-surface-soft);
  cursor: pointer;
}
.hero__ghost:hover:not(:disabled) {
  color: var(--ui-ink);
  border-color: var(--ui-border-strong);
}
.hero__settle {
  flex: none;
  padding: 6px 14px;
  border: 1px solid color-mix(in srgb, var(--ui-primary) 45%, transparent);
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  color: #fff;
  background: var(--ui-primary);
  cursor: pointer;
}
.hero__settle:disabled {
  color: var(--ui-subtle);
  border-color: var(--ui-border);
  background: var(--ui-surface-soft);
  cursor: not-allowed;
}
.levelbar {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-top: 12px;
}
.levelbar__lv {
  flex: none;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 700;
  color: #fff;
  background: var(--chuanshu-accent);
}
.levelbar__meter {
  flex: 1;
  min-width: 60px;
  height: 5px;
  border-radius: 999px;
  background: var(--hero-track, var(--ui-surface-soft));
  overflow: hidden;
}
.levelbar__meter i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, color-mix(in srgb, var(--chuanshu-accent) 55%, transparent), var(--chuanshu-accent));
  transition: width 0.4s ease;
}
.levelbar__exp {
  flex: none;
  font-size: 10.5px;
  color: var(--ui-muted);
  font-variant-numeric: tabular-nums;
}
.levelbar__skills {
  display: flex;
  gap: 4px;
  flex: none;
}
.levelbar__skills em,
.pick__skills em {
  padding: 0 6px;
  border-radius: 999px;
  font-size: 9.5px;
  font-style: normal;
  line-height: 15px;
  color: var(--chuanshu-accent);
  background: var(--chuanshu-accent-soft);
  white-space: nowrap;
}
.pick__skills {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  margin-top: 2px;
}
.crew {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}
.crew__tag {
  flex: none;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 16px;
}
.crew__tag--solo {
  color: var(--ui-muted);
  background: var(--ui-surface-soft);
}
.crew__tag--coop {
  color: #2f7a5a;
  background: color-mix(in srgb, #2f7a5a 15%, transparent);
}
.crew__faces {
  display: flex;
  align-items: center;
}
.crew__face {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  margin-left: -6px;
  border: 2px solid var(--ui-surface-solid);
  border-radius: 50%;
  overflow: hidden;
  font-size: 10px;
  font-weight: 700;
  color: var(--ui-subtle);
  background: var(--ui-surface-soft);
}
.crew__face:first-child {
  margin-left: 0;
}
.crew__face--self {
  border-color: color-mix(in srgb, var(--chuanshu-accent) 70%, var(--ui-surface-solid));
  color: var(--chuanshu-accent);
}
.crew__face img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.crew__more {
  margin-left: 4px;
  font-size: 10.5px;
  color: var(--ui-subtle);
}
.crew__who {
  margin-left: 2px;
  font-size: 10.5px;
  color: var(--ui-muted);
}
.hero__progress {
  height: 5px;
  margin: 13px 0 0;
  border-radius: 999px;
  /* 轨道用实色，避免底图透上来后看不出进度 */
  background: var(--hero-track, var(--ui-surface-soft));
  overflow: hidden;
}
.hero__progress i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, color-mix(in srgb, var(--chuanshu-accent) 62%, transparent), var(--chuanshu-accent));
  transition: width 0.6s ease;
}
.hero__facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 10px;
  margin: 13px 0 0;
  padding: 11px 0 0;
  border-top: 1px dashed var(--ui-border);
}
.hero__facts dt {
  font-size: 10.5px;
  color: var(--ui-subtle);
}
.hero__facts dd {
  margin: 3px 0 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ui-ink);
}
.hero__dog {
  display: flex;
  align-items: center;
  gap: 6px;
}
.hero__tag {
  padding: 0 6px;
  border-radius: 999px;
  font-size: 9.5px;
  font-style: normal;
  font-weight: 500;
  line-height: 15px;
}
.hero__tag--go {
  color: var(--chuanshu-accent);
  background: var(--chuanshu-accent-soft);
}
.hero__tag--rest {
  color: #a8631a;
  background: color-mix(in srgb, #d4882c 16%, transparent);
}
.hero__tag--home {
  color: var(--ui-subtle);
  background: var(--ui-surface-soft);
}
.hero__code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: var(--chuanshu-accent);
}
/* 游历结算：主色描边的待领横幅，和下方「来信」卡区分，不套米黄渐变 */
.settle {
  display: flex;
  align-items: center;
  gap: 11px;
  margin-bottom: 12px;
  padding: 11px 13px;
  border: 1px solid color-mix(in srgb, var(--ui-primary) 38%, var(--ui-border));
  border-radius: 12px;
  background: color-mix(in srgb, var(--ui-primary) 7%, var(--ui-surface-solid));
}
.settle__badge {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  flex: none;
  border-radius: 10px;
  font-size: 15px;
  font-weight: 700;
  color: var(--ui-primary);
  background: color-mix(in srgb, var(--ui-primary) 14%, var(--ui-surface-solid));
  border: 1px solid color-mix(in srgb, var(--ui-primary) 30%, transparent);
}
.settle__body {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 5px;
}
.settle__head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
}
.settle__head b {
  font-size: 12.5px;
  color: var(--ui-ink);
}
.settle__head span {
  font-size: 10.5px;
  color: var(--ui-muted);
}
.settle__items {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.settle__items em,
.settle__items span {
  padding: 1px 7px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  font-size: 10px;
  font-style: normal;
  color: var(--ui-muted);
  background: var(--ui-surface-solid);
}
.settle__items span {
  color: var(--ui-primary);
  border-color: color-mix(in srgb, var(--ui-primary) 30%, transparent);
}
.settle__btn {
  flex: none;
  padding: 6px 16px;
  border: none;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  color: #fff;
  background: var(--ui-primary);
  cursor: pointer;
}
.settle__btn:disabled {
  color: var(--ui-subtle);
  background: var(--ui-surface-soft);
  cursor: not-allowed;
}
.mailbox {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, #c9a227 40%, var(--ui-border));
  border-radius: 12px;
  background: linear-gradient(100deg,
    color-mix(in srgb, #f6e6b6 55%, var(--ui-surface-solid)),
    var(--ui-surface-solid));
}
.mailbox__badge {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  flex: none;
  border-radius: 9px;
  font-size: 15px;
  font-weight: 700;
  color: #8a6a12;
  background: #fff8e2;
  border: 1px solid color-mix(in srgb, #c9a227 38%, transparent);
}
.mailbox__text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  flex: 1;
  min-width: 0;
}
.mailbox__text b {
  font-size: 12.5px;
  color: var(--ui-ink);
}
.mailbox__text small {
  font-size: 10.5px;
  color: #8a6a12;
}
.mailbox__btn {
  flex: none;
  padding: 5px 14px;
  border: none;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  color: #fff;
  background: #c9a227;
  cursor: pointer;
}
.mailbox__btn:disabled {
  color: var(--ui-subtle);
  background: var(--ui-surface-soft);
  cursor: not-allowed;
}
.letterlog {
  margin-bottom: 12px;
  border: 1px solid var(--ui-border);
  border-radius: 12px;
  background: var(--ui-surface-solid);
  overflow: hidden;
}
.letterlog__head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 9px 12px;
  border: none;
  font: inherit;
  text-align: left;
  background: transparent;
  cursor: pointer;
}
.letterlog__head:hover {
  background: var(--ui-surface-soft);
}
.letterlog__icon {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  flex: none;
  border-radius: 7px;
  font-size: 12px;
  color: var(--ui-muted);
  background: var(--ui-surface-soft);
}
.letterlog__title {
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-ink);
}
.letterlog__count {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--ui-subtle);
}
.letterlog__arrow {
  width: 6px;
  height: 6px;
  margin-right: 2px;
  border-right: 1.5px solid var(--ui-muted);
  border-bottom: 1.5px solid var(--ui-muted);
  transform: rotate(45deg) translateY(-2px);
  transition: transform 0.18s ease;
}
.letterlog__arrow--open {
  transform: rotate(-135deg) translateY(-2px);
}
.letterlog__list {
  margin: 0;
  padding: 0;
  list-style: none;
  border-top: 1px solid var(--ui-border);
}
.letterlog__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
}
.letterlog__row + .letterlog__row {
  border-top: 1px dashed var(--ui-border);
}
.letterlog__main {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.letterlog__main b {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ui-ink);
}
.letterlog__main small {
  font-size: 10px;
  color: var(--ui-subtle);
}
.letterlog__gifts {
  flex: none;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 10.5px;
  color: #8a6a12;
  background: color-mix(in srgb, #f6e6b6 62%, var(--ui-surface-solid));
}
.picker,
.company {
  padding: clamp(14px, 2.2vw, 22px);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface-solid);
  box-shadow: var(--ui-shadow-sm);
}
.picker {
  --picker-accent: var(--ui-primary);
  --picker-accent-soft: color-mix(in srgb, var(--ui-primary) 10%, var(--ui-surface-solid));
}
.picker__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 18px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--ui-border);
}
.picker__head h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--ui-ink);
}
.picker__head p {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-muted);
}
.picker__sequence {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  font-size: 11px;
  color: var(--ui-muted);
}
.picker__sequence i {
  font-style: normal;
}
.picker__sequence b {
  color: var(--ui-subtle);
  font-weight: 500;
}
.coop {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px;
  padding: 6px 11px;
  border: 1px solid color-mix(in srgb, var(--chuanshu-accent) 26%, transparent);
  border-radius: 9px;
  font-size: 11.5px;
  color: var(--chuanshu-accent);
  background: var(--chuanshu-accent-soft);
}
.coop__dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--chuanshu-accent);
}
.coop__text {
  flex: 1;
  min-width: 0;
}
.coop__text b {
  font-weight: 600;
}
.coop__off {
  flex: none;
  padding: 2px 8px;
  border: 1px solid color-mix(in srgb, var(--chuanshu-accent) 32%, transparent);
  border-radius: 999px;
  font-size: 10.5px;
  color: var(--chuanshu-accent);
  background: transparent;
  cursor: pointer;
}
.coop__off:hover {
  background: color-mix(in srgb, var(--chuanshu-accent) 12%, transparent);
}
.field {
  margin-bottom: 14px;
}
/* 三栏并排：食物 | 玩具 | 宠物犬，同屏看完三类选项，选择动线从滚动变左→右 */
.picker__grid {
  display: grid;
  grid-template-columns: minmax(0, 1.12fr) minmax(0, 0.92fr) minmax(0, 1.3fr);
  gap: 14px;
  align-items: start;
  margin-bottom: 12px;
}
/* 被邀请方同游：食物与玩具两栏都隐藏，只留宠物犬一栏 */
.picker__grid--guest {
  grid-template-columns: minmax(0, 1fr);
}
.picker__grid .field {
  margin-bottom: 0;
}
.picker__grid .picks {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 396px;
  overflow-y: auto;
  padding-right: 2px;
}
.picker__grid .pick {
  padding: 6px 8px;
  border-radius: 9px;
}
.picker__grid .pick__art {
  width: 36px;
  height: 36px;
  border-radius: 8px;
}
.picker__grid .portion {
  flex-wrap: wrap;
  gap: 8px 10px;
  margin: 8px 0 0;
  padding: 8px 10px;
}
@media (max-width: 1024px) {
  .picker__grid {
    grid-template-columns: 1fr;
  }
  .picker__grid .picks {
    max-height: none;
    overflow-y: visible;
  }
}
.field__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}
.field__title {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ui-ink);
}
.field__title em {
  font-style: normal;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 500;
  color: var(--chuanshu-accent);
  background: var(--chuanshu-accent-soft);
}
.field__hint {
  font-size: 10.5px;
  color: var(--ui-subtle);
}
.picks {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(168px, 1fr));
  gap: 8px;
}
/* 食物卡多一列购买按钮，给足宽度避免库存/价格被挤成省略号 */
.picks--food {
  grid-template-columns: repeat(auto-fill, minmax(188px, 1fr));
}
.picks--toy {
  grid-template-columns: repeat(auto-fill, minmax(146px, 1fr));
}
.picks--dog {
  grid-template-columns: repeat(auto-fill, minmax(198px, 1fr));
}
.pick {
  position: relative;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border: 1px solid var(--ui-border);
  border-radius: 11px;
  background: var(--ui-surface-solid);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, transform 0.15s ease;
}
/* 只有「能选中」的卡才给抬升反馈；未获得/休息/旅行中/守护中都不该看起来可点 */
.pick:hover:not(.pick--off):not(.pick--lock):not(.pick--rest):not(.pick--trip):not(.pick--guard) {
  border-color: var(--ui-border-strong);
  transform: translateY(-1px);
}
.pick--on {
  border-color: color-mix(in srgb, var(--chuanshu-accent) 62%, var(--ui-border));
  background: color-mix(in srgb, var(--chuanshu-accent-soft) 68%, var(--ui-surface-solid));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--chuanshu-accent) 18%, transparent);
}
.pick__stock {
  color: var(--ui-muted);
}

/* ─── 不可选：全站一套灰阶 ─────────────────────────────────────────────
   触发条件不同但视觉必须一致：未解锁（食物 Lv 不够）、无库存（玩具 0）、
   未获得（狗没激活）、休息/疲劳（狗不能出游）。
   以前是两套写法：物品卡用「浅底 + 实线边框 + 内容灰度」，狗卡（.pick--lock）
   用「整卡 opacity .5 + 虚线边」，整卡降透明把边框一起吃掉。
   现在统一成浅底 + 实线弱边框 + 灰图 + 弱化文字，整卡不降透明；
   能点动的按钮由 .pick__guard 单独给实心主色，不跟着卡片变灰。 */
.pick--off,
.pick--lock,
.pick--rest {
  cursor: not-allowed;
  background: var(--ui-surface-soft);
  border: 1px solid var(--ui-border);
  border-style: solid;
  opacity: 1;
  box-shadow: none;
  transform: none;
}
/* 图灰程度：彻底不可用 = 全灰；休息/疲劳仍能看护 = 轻灰，别做得像报废 */
.pick--off .pick__art img,
.pick--lock .pick__art img {
  filter: grayscale(1);
  opacity: 0.5;
}
.pick--lock .pick__art img {
  opacity: 0.45;
}
.pick--off .pick__art,
.pick--lock .pick__art {
  background: color-mix(in srgb, var(--ui-border) 30%, var(--ui-surface-soft));
}
/* 文字只弱化、不发糊：用 color 而不是整块 filter，徽章还得读得出来 */
.pick--off .pick__body,
.pick--lock .pick__body {
  opacity: 0.75;
}
.pick--off .pick__body b,
.pick--lock .pick__body b,
.pick--off .pick__body small,
.pick--lock .pick__body small {
  color: var(--ui-subtle);
}
/* 未获得的徽章也别留彩色，跟灰阶卡面统一；灰底上给白底+描边才看得清 */
.pick--lock .pick__badges em,
.pick--lock .pick__skills em {
  filter: grayscale(1);
  opacity: 0.85;
}
.pick--lock .badge--lock {
  color: var(--ui-muted);
  background: var(--ui-surface-solid);
  border: 1px solid var(--ui-border);
}
/* 旅行中：蓝色，图片保持彩色 */
.pick--trip {
  cursor: default;
  border-color: color-mix(in srgb, #3d7ea6 40%, var(--ui-border));
  background: color-mix(in srgb, #3d7ea6 8%, var(--ui-surface-solid));
}
.pick--trip .badge--busy {
  color: #3d7ea6;
  background: color-mix(in srgb, #3d7ea6 16%, transparent);
}
.pick--trip .pick__art {
  border: 1px solid color-mix(in srgb, #3d7ea6 26%, transparent);
}
/* 守护中：琥珀，图片保持彩色 */
.pick--guard {
  cursor: default;
  border-color: color-mix(in srgb, #b4762b 44%, var(--ui-border));
  background: color-mix(in srgb, #b4762b 10%, var(--ui-surface-solid));
}
/* 休息 / 疲劳：不能出游，但仍能「启用看护」。卡壳已跟不可选统一（灰底 + 实线），
   这里只把图轻灰、正文保持正常对比 —— 倒计时要读得清，按钮也不能像禁用。 */
.pick--rest .pick__art img {
  filter: grayscale(0.72);
  opacity: 0.78;
}
/* 卡上有可执行动作时，hover 用主色边框，提示「这里能操作」 */
.pick--action:hover {
  border-color: color-mix(in srgb, var(--chuanshu-accent) 42%, var(--ui-border));
}
.pick__art {
  position: relative;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  flex: none;
  border-radius: 10px;
  overflow: hidden;
  background: var(--ui-surface-soft);
}
.pick__art img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.pick--sm .pick__art {
  width: 38px;
  height: 38px;
}
.pick__art-text {
  font-size: 16px;
  font-weight: 700;
  color: var(--ui-subtle);
}
.pick__rarity {
  position: absolute;
  right: 1px;
  bottom: 1px;
  padding: 0 4px;
  border-radius: 999px;
  font-size: 9px;
  font-style: normal;
  font-weight: 700;
  color: #fff;
  background: var(--chuanshu-accent);
}
.pick__body {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}
.pick__body b {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ui-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pick__body small {
  font-size: 10px;
  color: var(--ui-subtle);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pick__lock {
  color: var(--ui-danger) !important;
}
.pick__price {
  color: var(--chuanshu-accent) !important;
}
.pick__badges {
  display: flex;
  gap: 4px;
  margin-top: 2px;
}
.badge {
  padding: 0 6px;
  border-radius: 999px;
  font-size: 9.5px;
  font-style: normal;
  line-height: 15px;
}
.badge--ok {
  color: #2f7a5a;
  background: color-mix(in srgb, #2f7a5a 14%, transparent);
}
/* 休息倒计时：数字等宽，秒数跳动时宽度不抖 */
.badge--clock {
  font-variant-numeric: tabular-nums;
}
.badge--guard {
  color: #b4762b;
  background: color-mix(in srgb, #b4762b 16%, transparent);
}
.badge--busy {
  color: var(--ui-muted);
  background: var(--ui-surface-soft);
}
.badge--lock {
  color: var(--ui-subtle);
  background: var(--ui-surface-soft);
}
/* 「收回 / 启用看护」是与卡片状态解耦的独立操作：默认主色实心，
   卡片背景再暗也不会把按钮带灰 —— 把「状态灰」和「按钮灰」分开。 */
.pick__recall,
.pick__guard {
  flex: none;
  padding: 4px 11px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  line-height: 16px;
  cursor: pointer;
  transition: background 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease, color 0.15s ease;
}
.pick__recall {
  border: 1px solid color-mix(in srgb, #b4762b 52%, transparent);
  color: #b4762b;
  background: color-mix(in srgb, #b4762b 13%, var(--ui-surface-solid));
}
.pick__recall:hover:not(:disabled) {
  background: color-mix(in srgb, #b4762b 22%, var(--ui-surface-solid));
  box-shadow: 0 2px 8px color-mix(in srgb, #b4762b 24%, transparent);
  transform: translateY(-1px);
}
.pick__guard {
  border: 1px solid color-mix(in srgb, var(--chuanshu-accent) 52%, transparent);
  color: var(--chuanshu-accent);
  background: color-mix(in srgb, var(--chuanshu-accent) 13%, var(--ui-surface-solid));
}
.pick__guard:hover:not(:disabled) {
  background: color-mix(in srgb, var(--chuanshu-accent) 22%, var(--ui-surface-solid));
  box-shadow: 0 2px 8px color-mix(in srgb, var(--chuanshu-accent) 26%, transparent);
  transform: translateY(-1px);
}
.pick__guard:disabled,
.pick__recall:disabled {
  color: var(--ui-subtle);
  border-color: var(--ui-border);
  background: var(--ui-surface-soft);
  box-shadow: none;
  transform: none;
  cursor: not-allowed;
}
.portion {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 0 0 14px;
  padding: 9px 12px;
  border: 1px dashed color-mix(in srgb, var(--chuanshu-accent) 34%, var(--ui-border));
  border-radius: 11px;
  background: color-mix(in srgb, var(--chuanshu-accent-soft) 42%, transparent);
}
.portion__label {
  display: flex;
  flex-direction: column;
  gap: 1px;
  flex: 1;
  min-width: 0;
}
.portion__label b {
  font-size: 12.5px;
  color: var(--ui-ink);
}
.portion__label small {
  font-size: 10.5px;
  color: var(--ui-muted);
}
.stepper {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  background: var(--ui-surface-solid);
}
.stepper button {
  display: grid;
  place-items: center;
  width: 24px;
  height: 22px;
  border: none;
  border-radius: 999px;
  font-size: 13px;
  line-height: 1;
  color: var(--chuanshu-accent);
  background: transparent;
  cursor: pointer;
}
.stepper button:hover:not(:disabled) {
  background: var(--chuanshu-accent-soft);
}
.stepper button:disabled {
  color: var(--ui-subtle);
  cursor: not-allowed;
}
.stepper b {
  min-width: 22px;
  font-size: 12.5px;
  text-align: center;
  color: var(--ui-ink);
  font-variant-numeric: tabular-nums;
}
.portion__total {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  flex: none;
}
.portion__total span {
  font-size: 10px;
  color: var(--ui-subtle);
}
.portion__total b {
  font-size: 13px;
  color: var(--chuanshu-accent);
  font-variant-numeric: tabular-nums;
}
.guardbar {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 0 0 9px;
  padding: 7px 10px;
  border: 1px solid color-mix(in srgb, #b4762b 40%, var(--ui-border));
  border-radius: 10px;
  background: color-mix(in srgb, #b4762b 9%, transparent);
}
.guardbar__art {
  width: 30px;
  height: 30px;
  flex: none;
  border-radius: 8px;
  object-fit: contain;
  background: var(--ui-surface-solid);
}
.guardbar__text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  flex: 1;
  min-width: 0;
}
.guardbar__text b {
  font-size: 12px;
  color: var(--ui-ink);
}
.guardbar__text small {
  font-size: 10.5px;
  color: var(--ui-muted);
}
.guardbar__btn {
  flex: none;
  padding: 4px 12px;
  border: none;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: #fff;
  background: #b4762b;
  cursor: pointer;
}
.guardbar__btn:disabled {
  color: var(--ui-subtle);
  background: var(--ui-surface-soft);
  cursor: not-allowed;
}
/* 出发条吸底：无论滚到哪里都能看到本次选择并一键出发 */
.picker__foot {
  position: sticky;
  bottom: 10px;
  z-index: 6;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 4px;
  padding: 12px 14px;
  border: 1px solid color-mix(in srgb, var(--ui-primary) 24%, var(--ui-border));
  border-radius: var(--ui-radius-card);
  background: color-mix(in srgb, var(--ui-surface-solid) 94%, transparent);
  backdrop-filter: blur(12px);
  box-shadow: var(--ui-shadow-md);
}
.picker__summary {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.picker__chip {
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 11.5px;
  font-style: normal;
  font-weight: 600;
  color: var(--chuanshu-accent);
  background: color-mix(in srgb, var(--chuanshu-accent) 12%, transparent);
  white-space: nowrap;
}
.picker__chip--muted {
  color: var(--ui-subtle);
  font-weight: 500;
  background: var(--ui-surface-soft);
}
.picker__chip--time {
  background: transparent;
  border: 1px dashed color-mix(in srgb, var(--chuanshu-accent) 40%, transparent);
}
.picker__summary-empty {
  font-size: 12px;
  color: var(--ui-subtle);
}
.picker__go {
  margin-left: auto;
  padding: 8px 22px;
  border: none;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
  color: #fff;
  background: var(--ui-primary);
  cursor: pointer;
  transition: filter 0.16s ease, transform 0.16s ease;
}
.picker__summary-title {
  width: 100%;
  font-size: 11px;
  font-weight: 650;
  color: var(--ui-muted);
}
.picker__go {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 44px;
  padding-inline: 20px;
}
.picker__go:hover:not(:disabled) {
  filter: brightness(1.06);
  transform: translateY(-1px);
}
.picker__go:disabled {
  color: var(--ui-subtle);
  background: var(--ui-surface-soft);
  cursor: not-allowed;
}
.window {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 0 0 12px;
  padding: 7px 12px;
  border: 1px solid color-mix(in srgb, var(--chuanshu-accent) 26%, transparent);
  border-radius: 9px;
  font-size: 11.5px;
  color: var(--chuanshu-accent);
  background: var(--chuanshu-accent-soft);
}
.window b {
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}
.window--closed {
  color: var(--ui-muted);
  background: var(--ui-surface-soft);
  border-color: var(--ui-border);
}
.locked {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 22px 16px;
  border: 1px dashed color-mix(in srgb, var(--chuanshu-accent) 30%, var(--ui-border));
  border-radius: 10px;
  text-align: center;
  background: color-mix(in srgb, var(--chuanshu-accent-soft) 48%, transparent);
}
.locked__mark {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  font-size: 10.5px;
  font-weight: 700;
  color: #fff;
  background: var(--chuanshu-accent);
}
.locked__title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ui-ink);
}
.locked__hint {
  margin: 0;
  font-size: 11px;
  color: var(--ui-subtle);
}
.company__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 14px;
}
.company__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 0 0 8px;
  min-height: 24px;
}
.company__col h4 {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ui-muted);
}
.company__col h4 em {
  font-style: normal;
  font-size: 11px;
  color: var(--ui-subtle);
}
.people {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
  /* 好友 / 邀请一多就撑高整页：列表自己滚，页面高度不随人数变化。 */
  max-height: clamp(220px, 40vh, 400px);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}
.person {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 9px;
  border: 1px solid var(--ui-border);
  border-radius: 10px;
  background: var(--ui-surface-soft);
  transition: border-color 0.15s ease, background 0.15s ease;
}
.person:hover {
  border-color: var(--ui-border-strong);
}
.person--linked {
  background: color-mix(in srgb, var(--chuanshu-accent-soft) 46%, var(--ui-surface-soft));
  border-color: color-mix(in srgb, var(--chuanshu-accent) 24%, var(--ui-border));
}
.person__avatar {
  width: 30px;
  height: 30px;
  flex: none;
  border-radius: 50%;
  object-fit: cover;
}
.person__avatar--text {
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 700;
  color: var(--ui-primary);
  background: var(--ui-primary-soft);
}
.person__meta {
  display: flex;
  flex-direction: column;
  gap: 1px;
  flex: 1;
  min-width: 0;
}
.person__meta b {
  font-size: 12.5px;
  color: var(--ui-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.person__meta small {
  font-size: 10.5px;
  color: var(--ui-subtle);
}
.person__actions {
  display: flex;
  gap: 5px;
}
.person__state {
  font-size: 10.5px;
  color: var(--ui-subtle);
}
.person__state--done {
  color: var(--ui-primary);
}
/* 已邀请待响应：和「可邀请」明显区分，提示邀请已发出但还没结伴 */
.person__state--pending {
  flex: none;
  padding: 3px 9px;
  border: 1px dashed var(--ui-border);
  border-radius: 999px;
  font-size: 10.5px;
  color: var(--ui-muted);
  white-space: nowrap;
}
.person__state--busy {
  flex: none;
  padding: 3px 9px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  font-size: 10.5px;
  color: var(--ui-muted);
  background: var(--ui-surface-solid);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.person--busy .person__avatar {
  opacity: 0.7;
}
.person__state--fatigue {
  flex: none;
  padding: 3px 9px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  font-size: 10.5px;
  color: var(--ui-subtle);
  background: var(--ui-surface-soft);
  white-space: nowrap;
}
.mini {
  padding: 4px 10px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  font-size: 11px;
  color: var(--ui-muted);
  background: var(--ui-surface-solid);
  cursor: pointer;
}
.mini:hover:not(:disabled) {
  border-color: var(--ui-border-strong);
  color: var(--ui-ink);
}
.mini--primary {
  border-color: transparent;
  color: #fff;
  background: var(--chuanshu-accent);
}
.mini--primary:hover:not(:disabled) {
  filter: brightness(1.06);
}
.mini--primary:disabled {
  color: #fff;
  background: color-mix(in srgb, var(--chuanshu-accent) 42%, var(--ui-surface-soft));
  cursor: not-allowed;
}
.mini--invite {
  flex: none;
  padding: 4px 12px;
  font-weight: 600;
}
.empty-line {
  margin: 0;
  padding: 18px 10px;
  border: 1px dashed var(--ui-border);
  border-radius: 10px;
  font-size: 11.5px;
  color: var(--ui-subtle);
  text-align: center;
}
.company__tools {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.company__search {
  width: 112px;
  padding: 4px 10px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  font-size: 11px;
  color: var(--ui-ink);
  background: var(--ui-surface-soft);
  outline: none;
  appearance: none;
  transition: border-color 0.15s ease, width 0.18s ease;
}
.company__search:focus {
  width: 148px;
  border-color: color-mix(in srgb, var(--chuanshu-accent) 52%, var(--ui-border));
}
.company__search::-webkit-search-cancel-button {
  appearance: none;
}
.company__uid {
  padding: 4px 10px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  font-size: 11px;
  color: var(--ui-muted);
  background: var(--ui-surface-solid);
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.15s ease, border-color 0.15s ease, background 0.15s ease;
}
.company__uid:hover {
  color: var(--ui-ink);
  border-color: var(--ui-border-strong);
}
.company__uid--on {
  color: var(--chuanshu-accent);
  border-color: color-mix(in srgb, var(--chuanshu-accent) 46%, var(--ui-border));
  background: var(--chuanshu-accent-soft);
}
.company__invite {
  display: flex;
  gap: 6px;
  margin: 0 0 8px;
}
.company__input {
  flex: 1;
  min-width: 0;
  padding: 5px 11px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  font-size: 11.5px;
  color: var(--ui-ink);
  background: var(--ui-surface-soft);
  outline: none;
}
.company__input:focus {
  border-color: color-mix(in srgb, var(--chuanshu-accent) 52%, var(--ui-border));
}

/* 弹窗沿用项目通用表面、主题色和模糊遮罩，区别只由内容层级表达。 */
.ask {
  position: fixed;
  inset: 0;
  z-index: 10060;
  display: grid;
  place-items: center;
  padding: 18px;
  background: rgb(15 23 42 / 42%);
  backdrop-filter: blur(6px);
}
.ask--purchase {
  z-index: 10055;
}
.buy {
  position: relative;
  width: min(420px, 100%);
  max-height: min(88vh, 680px);
  overflow-y: auto;
  padding: 24px;
  border: 1px solid var(--surface-border);
  border-radius: var(--r-lg);
  color: var(--text-1);
  background: var(--surface-1);
  box-shadow: var(--shadow-xl);
}
.buy__eyebrow {
  margin: 0 38px 5px 0;
  color: var(--theme-primary);
  font-size: 11px;
  font-weight: 650;
}
.buy__close {
  position: absolute;
  top: 16px;
  right: 16px;
  width: 36px;
  height: 36px;
  border: 1px solid var(--surface-border);
  border-radius: var(--r-sm);
  font-size: 20px;
  line-height: 1;
  color: var(--text-2);
  background: var(--surface-2);
  cursor: pointer;
}
.buy__close:hover { color: var(--text-1); }
.buy__close:focus-visible,
.buy__stepper button:focus-visible,
.buy__max:focus-visible,
.buy__ok:focus-visible,
.pick__buy:focus-visible,
.picker__go:focus-visible {
  outline: 2px solid var(--theme-primary);
  outline-offset: 2px;
}
.buy__title {
  margin: 0 38px 18px 0;
  font-size: 19px;
  font-weight: 700;
  color: var(--text-1);
}
.buy__item {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px;
  border: 1px solid var(--surface-border);
  border-radius: var(--r-md);
  background: var(--surface-2);
}
.buy__art {
  display: grid;
  place-items: center;
  flex: none;
  width: 56px;
  height: 56px;
  border: 1px solid var(--surface-border);
  border-radius: var(--r-sm);
  font-size: 18px;
  font-weight: 700;
  color: var(--theme-primary);
  background: var(--surface-1);
  overflow: hidden;
}
.buy__art img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.buy__meta { min-width: 0; }
.buy__meta b { font-size: 14px; color: var(--text-1); }
.buy__meta p {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-2);
}
.buy__stepper {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 18px 0 12px;
}
.buy__stepper button {
  flex: none;
  min-width: 40px;
  min-height: 40px;
  padding: 0 10px;
  border: 1px solid var(--surface-border);
  border-radius: var(--r-sm);
  font-size: 15px;
  font-weight: 600;
  color: var(--text-1);
  background: var(--surface-1);
  cursor: pointer;
}
.buy__stepper button:disabled {
  color: var(--text-3);
  background: var(--surface-2);
  cursor: not-allowed;
}
.buy__stepper .buy__max { font-size: 12px; }
.buy__track { flex: 1; display: flex; align-items: center; }
.buy__track input { width: 100%; accent-color: var(--theme-primary); }
.buy__sum {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 0;
  border-top: 1px solid var(--surface-border);
  font-size: 13px;
  color: var(--text-2);
}
.buy__sum b { color: var(--text-1); font-size: 14px; }
.buy__price {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 700;
  color: var(--text-1);
}
.buy__balance {
  margin: 0 0 16px;
  font-size: 12px;
  text-align: right;
  color: var(--text-2);
}
.buy__balance--low { color: var(--color-danger, #c2413b); }
.buy__ok {
  width: 100%;
  min-height: 44px;
  padding: 10px 16px;
  border: 0;
  border-radius: var(--r-sm);
  font-size: 14px;
  font-weight: 650;
  color: #fff;
  background: var(--theme-primary);
  cursor: pointer;
}
.buy__ok:hover:not(:disabled) { filter: brightness(1.06); }
.buy__ok:disabled {
  color: var(--text-3);
  background: var(--surface-2);
  cursor: not-allowed;
}

/* 食物卡片：左侧选中区 + 右侧常驻「购买」按钮 */
.pick__buy {
  flex: none;
  align-self: center;
  margin-left: auto;
  padding: 5px 10px;
  border: 1px solid color-mix(in srgb, var(--chuanshu-accent) 52%, var(--ui-border));
  border-radius: 999px;
  background: color-mix(in srgb, var(--chuanshu-accent) 10%, var(--ui-surface-solid));
  color: var(--chuanshu-accent);
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1.3;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
.pick__buy:hover {
  background: var(--chuanshu-accent);
  border-color: var(--chuanshu-accent);
  color: #fff;
}
.cur {
  display: inline-grid;
  place-items: center;
  min-width: 15px;
  height: 15px;
  padding: 0 3px;
  border-radius: 999px;
  font-size: 9px;
  font-weight: 700;
  line-height: 1;
  color: #fff;
  white-space: nowrap;
}
.cur--gold {
  background: linear-gradient(180deg, #f3bb43, #dd8b1f);
}
.cur--diamond {
  background: linear-gradient(180deg, #6bc2f2, #3582c4);
}

/* 行囊食物购买弹层：与游戏内「购买」面板同构 */
.buy {
  position: relative;
  width: min(360px, 100%);
  padding: 22px 20px 18px;
  border: 1px solid #e6d0ab;
  border-radius: 18px;
  background: linear-gradient(180deg, #fffdf6, #f9eed9);
  box-shadow: 0 20px 52px rgb(40 26 10 / 32%);
}
.buy__close {
  position: absolute;
  top: 10px;
  right: 12px;
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 50%;
  font-size: 18px;
  line-height: 1;
  color: #8b6544;
  background: #f2dfbe;
  cursor: pointer;
}
.buy__title {
  margin: 0 0 14px;
  padding-bottom: 9px;
  border-bottom: 1px dashed #e3cfae;
  font-size: 15px;
  font-weight: 700;
  text-align: center;
  color: #7a5230;
}
.buy__item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px;
  border: 1px solid #eddbb9;
  border-radius: 12px;
  background: rgb(255 255 255 / 62%);
}
.buy__art {
  display: grid;
  place-items: center;
  flex: none;
  width: 52px;
  height: 52px;
  border-radius: 12px;
  font-size: 18px;
  font-weight: 700;
  color: #9a7752;
  background: #f7e9cf;
  overflow: hidden;
}
.buy__art img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.buy__meta {
  min-width: 0;
}
.buy__meta b {
  font-size: 14px;
  color: #5b4128;
}
.buy__meta p {
  margin: 4px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: #967a5b;
}
.buy__stepper {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 16px 0 10px;
}
.buy__stepper button {
  flex: none;
  width: 30px;
  height: 28px;
  border: 1px solid #dcc6a2;
  border-radius: 8px;
  font-size: 15px;
  color: #7a5230;
  background: #fffaf0;
  cursor: pointer;
}
.buy__stepper button:disabled {
  color: #bca98d;
  background: #f5ecdc;
  cursor: not-allowed;
}
.buy__stepper .buy__max {
  width: auto;
  padding: 0 8px;
  font-size: 11px;
}
.buy__track {
  flex: 1;
  display: flex;
  align-items: center;
}
.buy__track input {
  width: 100%;
  accent-color: #8ecb62;
}
.buy__sum {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 9px;
  border-top: 1px dashed #e3cfae;
  font-size: 12px;
  color: #7a5230;
}
.buy__sum b {
  font-size: 14px;
}
.buy__price {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 700;
  color: #8a5a24;
}
.buy__balance {
  margin: 8px 0 12px;
  font-size: 11px;
  text-align: right;
  color: #9b8467;
}
.buy__balance--low {
  color: #c2543c;
}
.buy__ok {
  width: 100%;
  padding: 10px 0;
  border: 1px solid #6fae4f;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 700;
  color: #fff;
  background: linear-gradient(180deg, #8ecb62, #66a844);
  box-shadow: 0 4px 0 #568c36;
  cursor: pointer;
}
.buy__ok:disabled {
  border-color: #d2c2a8;
  color: #fff;
  background: #b9ab95;
  box-shadow: none;
  cursor: not-allowed;
}
@media (max-width: 720px) {
  .picker__head {
    align-items: flex-start;
    flex-direction: column;
    gap: 10px;
  }
  .picker__foot {
    bottom: 6px;
    align-items: stretch;
    flex-direction: column;
    padding: 12px;
  }
  .picker__summary {
    gap: 6px;
  }
  .picker__go {
    width: 100%;
    min-height: 46px;
  }
}
@media (max-width: 400px) {
  .buy {
    padding: 20px 14px 16px;
  }
  .buy__stepper {
    gap: 5px;
  }
  .buy__stepper button {
    min-width: 38px;
  }
}
</style>
