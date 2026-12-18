<script setup lang="ts">
import type { TravelActivityDto, TravelCardDto, TravelCardHolderDto, TravelCollectionDto, TravelDiaryDto } from '@/stores/travel'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { travelAsset } from './assets'

const props = defineProps<{
  activity: TravelActivityDto | null
  /** 好友持卡缓存（cardId → 好友列表），由页面按需拉取 */
  cardHolders?: Record<string, TravelCardHolderDto[]>
  pending?: Record<string, boolean>
  /** 藏品系统的操作在途 action（upgrade/display），空串表示空闲 */
  collectionPending?: string
  /** memory = 明信片册/文创藏品；diary = 拆出来的游历日记页（结构共用，样式不必复制） */
  section?: 'memory' | 'diary'
}>()
const emit = defineEmits<{
  'unlock-card': [string]
  'load-holders': [string]
  'gift-card': [uid: string, cardId: string]
  'request-card': [uid: string, cardId: string]
  'claim-gift': [message: string]
  'agree-request': [message: string]
  'decline-request': [message: string]
  'mark-read': [ids: string[]]
  'claim-progress': [target: number]
  'upgrade-collection': [item: TravelCollectionDto]
  'display-collection': [item: TravelCollectionDto, displayed: boolean]
  'reload-collections': []
}>()

/** 旅行纪念两个分册：明信片册 / 文创藏品（游戏里就是这两个 tab） */
const tab = ref<'cards' | 'collections'>('cards')
/** 点开的明信片：只存 id，详情从最新 activity 里取，解锁成功后能立刻变成「已收录」 */
const pickedCardId = ref('')
/** 点开的藏品：详情弹层（描述 + 效果 + 获取途径） */
const pickedCollection = ref<TravelCollectionDto | null>(null)
function openCard(card: TravelCardDto) {
  pickedCardId.value = card.id
  pickedCollection.value = null
  // 每张卡只查一次好友持卡，缓存由 store 持有
  if (!props.cardHolders?.[card.id])
    emit('load-holders', card.id)
}
function openCollection(item: TravelCollectionDto) {
  pickedCollection.value = item
  pickedCardId.value = ''
}
/** 点开的游历日记：存下标，配合 diaries 做上一封/下一封 */
const diaryIndex = ref(-1)
const diaries = computed<TravelDiaryDto[]>(() => props.activity?.diaries ?? [])
function openDiary(index: number) {
  diaryIndex.value = index
  pickedCardId.value = ''
  pickedCollection.value = null
}
function stepDiary(step: number) {
  const next = diaryIndex.value + step
  if (next >= 0 && next < diaries.value.length)
    diaryIndex.value = next
}
function closeDetail() {
  pickedCardId.value = ''
  pickedCollection.value = null
  diaryIndex.value = -1
  closePicker()
}
function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape')
    return
  // Esc 先关最上层：选人面板开着就只关它，别把明信片详情一起关掉
  if (picker.value)
    closePicker()
  else
    closeDetail()
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => window.removeEventListener('keydown', onKeydown))
/** 加载失败的卡面回落到首字水印，避免出现裂图 */
const failedCards = ref(new Set<string>())
function markFailed(id: string) {
  failedCards.value = new Set(failedCards.value).add(id)
}
/** 日记顶部的官方场景插画：extraRes 的 petTravelRecord/topBg（小狗、行李箱、车站） */
const DIARY_ART = travelAsset('img_petTravelRecord_topBg')
/**
 * 奖励图标是服务端 itemDto 给的完整 URL（/game-config/seed_images_named/...），
 * 不是 travelAsset 的图名；个别道具没有图标文件，加载失败就回落成首字文字牌。
 */
const failedLoot = ref(new Set<string>())
function lootKey(item: { id: string }, index: number) {
  return `${item.id}-${index}`
}
function markLootFailed(item: { id: string }, index: number) {
  failedLoot.value = new Set(failedLoot.value).add(lootKey(item, index))
}

const cards = computed<TravelCardDto[]>(() => props.activity?.collection.cards ?? [])
const pickedCard = computed<TravelCardDto | null>(() => (
  pickedCardId.value ? cards.value.find(card => card.id === pickedCardId.value) ?? null : null
))
const owned = computed(() => props.activity?.collection.owned ?? 0)
const total = computed(() => props.activity?.collection.total ?? 0)
const pickedDiary = computed<TravelDiaryDto | null>(() => diaries.value[diaryIndex.value] ?? null)
/** 日记时间：服务端给 Unix 秒，按浏览器本地时区显示成 2026.12.11 18:20 */
function diaryTime(ts: number) {
  if (!ts)
    return ''
  const date = new Date(ts * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
const collections = computed(() => props.activity?.collections ?? [])
const ownedCollections = computed(() => collections.value.filter(item => item.owned).length)
const cardChip = computed(() => props.activity?.cardChip ?? null)
/** 每日赠送 / 索要剩余次数（GetDailyQuota：{giveLeft:3, askLeft:1}） */
const quota = computed(() => props.activity?.cardQuota ?? null)
const fragmentCount = computed(() => cardChip.value?.count ?? 0)
const costRange = computed(() => {
  const min = cardChip.value?.minCost ?? 0
  const max = cardChip.value?.maxCost ?? 0
  if (!min)
    return ''
  return min === max ? `${min} 个` : `${min}~${max} 个`
})
/** 当前弹层这张卡的好友持卡列表 */
const holders = computed<TravelCardHolderDto[]>(() => {
  const card = pickedCard.value
  if (!card)
    return []
  return props.cardHolders?.[card.id] ?? []
})
const holdersLoading = computed(() => !!props.pending?.cardHolders)
const unlocking = computed(() => !!props.pending?.unlockCard)

/** 明信片社交的选人弹层：'' 关闭 / 'ask' 索要 / 'gift' 赠送 */
const picker = ref<'' | 'ask' | 'gift'>('')
const pickerKeyword = ref('')

/** 选人面板一行：uid + 昵称 + 是否已持有这张卡 */
interface PickRow {
  uid: string
  name: string
  count: number
  tradeable: boolean
}
function openPicker(mode: 'ask' | 'gift') {
  pickerKeyword.value = ''
  picker.value = mode
  // 赠出 / 收下后 store 会清掉这张卡的持卡缓存，进面板时补一次
  const card = pickedCard.value
  if (card && !props.cardHolders?.[card.id])
    emit('load-holders', card.id)
}
function closePicker() {
  picker.value = ''
  pickerKeyword.value = ''
}
/**
 * 索要的候选：只列真的持有这张卡的好友（count>0），张数多的排前面。
 * 持卡回包里每行都带可交易位，但 count 缺省就是 0 张；不过滤会把「可能持有」的人都铺出来。
 */
const askRows = computed<PickRow[]>(() => holders.value
  .filter(row => (row.count || 0) > 0)
  .map(row => ({
    uid: String(row.uid),
    name: row.name || holderName(String(row.uid)),
    count: row.count || 0,
    tradeable: !!row.tradeable,
  }))
  .sort((a, b) => b.count - a.count))
/**
 * 赠送的候选：直接用持卡回包（GetFriendCardCounts）的好友名录，与游戏内转赠列表同源。
 * 以前拿同游邀请名单（invites.sent）当对象池，邀请列表降级或为空时这页会整片变空，
 * 好友顺序也跟着旅行接口走。昵称由后端随回包补，缺的再退回同游名单。
 */
const giftRows = computed<PickRow[]>(() => holders.value.map(row => ({
  uid: String(row.uid),
  name: row.name || holderName(String(row.uid)),
  count: row.count || 0,
  tradeable: !!row.tradeable,
})))
const pickerRows = computed<PickRow[]>(() => {
  const base = picker.value === 'ask' ? askRows.value : giftRows.value
  const keyword = pickerKeyword.value.trim().toLowerCase()
  if (!keyword)
    return base
  return base.filter(row => row.name.toLowerCase().includes(keyword) || row.uid.includes(keyword))
})
function pickTarget(uid: string) {
  const card = pickedCard.value
  if (!card)
    return
  if (picker.value === 'ask')
    emit('request-card', uid, card.id)
  else
    emit('gift-card', uid, card.id)
  closePicker()
}
/** 两个入口为什么不可点：把原因写进 title，避免按钮灰着看不出所以然 */
function giftBlocked() {
  const card = pickedCard.value
  if (!card)
    return '—'
  if (card.count < 2)
    return '只有重复的明信片才能赠送（自己还得留一张）'
  if ((quota.value?.giveLeft ?? 0) <= 0)
    return '今日赠送次数已用完'
  return ''
}
function askBlocked() {
  if ((quota.value?.askLeft ?? 0) <= 0)
    return '今日索要次数已用完'
  if (!holdersLoading.value && !askRows.value.length)
    return '暂时没有好友持有这张明信片'
  return ''
}

/** 收件箱：kind=1 好友赠卡（可收取）、kind=2 好友求卡（可同意/谢绝） */
const inbox = computed(() => props.activity?.cardInbox ?? [])
/** 新收录未查看的明信片 id（NEW 角标） */
const freshIds = computed(() => new Set(props.activity?.cardFresh ?? []))
function inboxCardName(cardId: string) {
  return cards.value.find(card => card.id === cardId)?.name || '明信片'
}
/** 明信片社交动作是否有在途请求（对应 store.mutate 的 kind） */
const inboxBusy = computed(() => ['giftCard', 'requestCard', 'claimCardGift', 'agreeCard', 'declineCard', 'markCards']
  .some(kind => !!props.pending?.[kind]))

/** 好友头像占位色：按 uid 取一个稳定色，列表里不至于全一个样 */
const HOLDER_TONES = ['#8a7cb8', '#5f9a86', '#cf8b3f', '#c1605a', '#6a8fb8']
function holderTone(uid: string) {
  const sum = String(uid).split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0)
  return HOLDER_TONES[sum % HOLDER_TONES.length]
}

/** 好友昵称：从同游邀请列表里按 uid 找，找不到就显示 uid 尾号 */
function holderName(uid: string) {
  const sent = props.activity?.invites?.sent ?? []
  const received = props.activity?.invites?.received ?? []
  const hit = [...sent, ...received].find(row => row.uid === uid)
  return hit?.nickname || `好友 ${String(uid).slice(-4)}`
}

function canUnlock(card: TravelCardDto) {
  return !card.owned && card.cost > 0 && fragmentCount.value >= card.cost
}
function fragPercent(card: TravelCardDto) {
  if (!card.cost)
    return 0
  return Math.min(100, Math.round((fragmentCount.value / card.cost) * 100))
}
function unlockLabel(card: TravelCardDto) {
  if (card.owned)
    return '已收录'
  if (!card.cost)
    return '不可解锁'
  if (fragmentCount.value < card.cost)
    return `还差 ${card.cost - fragmentCount.value} 个碎片`
  return `解锁（${card.cost} 碎片）`
}

const RARITY_TONE: Record<number, string> = {
  1: 'sand',
  2: 'jade',
  3: 'amber',
  4: 'violet',
  5: 'crimson',
}

function tone(card: TravelCardDto) {
  return RARITY_TONE[card.rarity] || 'sand'
}

function artStyle(card: TravelCardDto) {
  const initial = card.name.slice(0, 1)
  return {
    '--card-tone': `var(--chuanshu-${tone(card)})`,
    '--card-initial': `"${initial}"`,
  }
}

function stars(count: number) {
  return '★'.repeat(Math.max(1, Math.min(5, count || 1)))
}

/** 文创藏品品质，与图鉴一致：普通 / 稀有 / 珍品 / 天工 */
const COLLECTION_RARITY_NAMES = ['', '普通', '稀有', '珍品', '天工']
function collectionRarityName(rarity: number) {
  return COLLECTION_RARITY_NAMES[rarity] || ''
}
</script>

<template>
  <div class="memory">
    <!-- 游历日记拆成独立 tab 后的专属视图；详情弹层在底部共用 -->
    <div v-if="section === 'diary'" class="memory__body memory__body--single memory__diary">
      <aside class="memory__side">
        <section class="panel">
          <header class="panel__head panel__head--tight">
            <div class="panel__title">
              <h3>游历日记</h3>
            </div>
            <span class="panel__count">{{ diaries.length }} 条</span>
          </header>
          <div v-if="diaries.length" class="diary-list">
            <button
              v-for="(diary, index) in diaries"
              :key="diary.createdAt"
              type="button"
              class="diary"
              @click="openDiary(index)"
            >
              <span class="diary__icon">
                <i class="diary__flap" />
              </span>
              <span class="diary__body">
                <span class="diary__title">{{ diary.text || `${diary.city || '川蜀'}的一页` }}</span>
                <span class="diary__meta">
                  <em v-if="diary.together" class="diary__tag">同游</em>
                  <span>{{ diaryTime(diary.createdAt) }}</span>
                </span>
              </span>
              <span v-if="diary.state >= 1" class="diary__stamp">已查看</span>
            </button>
          </div>
          <div v-else class="diary-empty">
            <span class="diary-empty__mark">♪</span>
            <b>还没有日记</b>
            <p>宠物第一次归家后，旅行足迹会出现在这里。</p>
          </div>
        </section>
      </aside>
    </div>

    <template v-if="section !== 'diary'">
    <div class="memory__tabs" role="tablist">
      <button
        type="button"
        role="tab"
        :aria-selected="tab === 'cards'"
        class="memory__tab"
        :class="{ 'memory__tab--on': tab === 'cards' }"
        @click="tab = 'cards'"
      >
        明信片册
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="tab === 'collections'"
        class="memory__tab"
        :class="{ 'memory__tab--on': tab === 'collections' }"
        @click="tab = 'collections'"
      >
        文创藏品
      </button>
    </div>

    <div v-if="tab === 'cards'" class="memory__body">
    <div class="memory__main">
      <section class="panel">
        <header class="panel__head">
          <div class="panel__title">
            <h3>四川图鉴</h3>
            <p>先看看旅途中可能遇见的明信片。</p>
          </div>
          <div class="panel__stat">
            <b>{{ owned }}</b><i>/</i><span>{{ total }} 种</span>
          </div>
        </header>

        <p v-if="quota" class="hint">
          今日还可赠送 {{ quota.giveLeft }} · 索要 {{ quota.askLeft }}
        </p>
        <p v-else class="hint">
          今日额度暂未取到，稍后刷新看看
        </p>

        <!-- 新收录未查看的明信片（卡册 field 3 = 1）：一次性全部标为已读 -->
        <div v-if="activity?.cardFresh?.length" class="fresh">
          <span><b>{{ activity.cardFresh.length }}</b> 张新明信片未查看</span>
          <button type="button" class="holders__act" :disabled="inboxBusy" @click="emit('mark-read', activity.cardFresh)">
            全部标为已读
          </button>
        </div>

        <!-- 卡牌碎片·川蜀：用于兑换川蜀明信片卡牌，背包里 1010 的数量 -->
        <div v-if="cardChip" class="chip">
          <img v-if="cardChip.image" class="chip__art" :src="travelAsset(cardChip.image)" alt="">
          <div class="chip__text">
            <b>{{ cardChip.name }}</b>
            <small>{{ cardChip.desc || '用于兑换川蜀获取的明信片卡牌。' }}</small>
            <small v-if="costRange" class="chip__cost">解锁一张需 {{ costRange }} 碎片</small>
          </div>
          <span class="chip__count">持有 <b>{{ cardChip.count }}</b></span>
        </div>

        <div class="cards">
          <article
            v-for="card in cards"
            :key="card.id"
            class="card"
            :class="{ 'card--owned': card.owned }"
            role="button"
            tabindex="0"
            @click="openCard(card)"
            @keydown.enter="openCard(card)"
            @keydown.space.prevent="openCard(card)"
          >
            <div class="card__art" :style="artStyle(card)">
              <img
                v-if="card.image && !failedCards.has(card.id)"
                class="card__art-img"
                :src="travelAsset(card.image)"
                alt=""
                loading="lazy"
                @error="markFailed(card.id)"
              >
              <span v-else class="card__watermark" />
              <span v-if="freshIds.has(card.id)" class="card__new">NEW</span>
              <span class="card__stars">{{ stars(card.star) }}</span>
            </div>
            <div class="card__meta">
              <b>{{ card.name }}</b>
              <span class="card__line">
                <span class="card__city">{{ card.city || '四川' }}</span>
                <span class="card__stars-text">{{ stars(card.star) }}</span>
              </span>
              <span class="card__state">{{ card.owned ? '已收录' : `需 ${card.cost} 碎片` }}</span>
            </div>
          </article>
          <div v-if="!cards.length" class="empty">
            还没有拿到图鉴数据
          </div>
        </div>
      </section>
    </div>

    <aside class="memory__side">
      <section class="panel">
        <header class="panel__head panel__head--tight">
          <div class="panel__title">
            <h3>收集奖励</h3>
            <p>这里只看门槛与领取状态。</p>
          </div>
        </header>
        <ul class="rewards">
          <li
            v-for="row in activity?.collection.rewards ?? []"
            :key="row.target"
            class="rewards__row"
            :class="{ 'is-claimed': row.state === 'claimed', 'is-claimable': row.state === 'claimable' }"
          >
            <span class="rewards__icon">{{ row.item.name.slice(0, 1) }}</span>
            <div class="rewards__text">
              <b>{{ row.item.name }}</b>
              <small>×{{ row.item.count }}</small>
            </div>
            <div class="rewards__need">
              <b>{{ row.target }} 种</b>
              <small v-if="row.state === 'claimed'">已领取</small>
              <button
                v-else-if="row.state === 'claimable'"
                type="button"
                class="rewards__claim"
                :disabled="!!pending?.claimBookProgress"
                @click="emit('claim-progress', row.target)"
              >
                {{ pending?.claimBookProgress ? '领取中' : '领取' }}
              </button>
              <small v-else>未达成</small>
            </div>
          </li>
        </ul>
      </section>

    </aside>
    </div>

    <div v-else class="memory__body memory__body--single">
      <section class="panel">
        <header class="panel__head">
          <div class="panel__title">
            <h3>{{ collections[0]?.series || '文创藏品' }}</h3>
            <p>川蜀纪行限定文创，全部收进珍藏室。</p>
          </div>
          <div class="panel__stat">
            <b>{{ ownedCollections }}</b><i>/</i><span>{{ collections.length }} 件</span>
            <button type="button" class="panel__refresh" :disabled="!!collectionPending" title="刷新藏品状态" @click="emit('reload-collections')">
              ↻
            </button>
          </div>
        </header>

        <div class="collects">
          <article
            v-for="item in collections"
            :key="item.id"
            class="collect"
            :class="{ 'collect--owned': item.owned }"
            :style="item.rarityColor ? { '--collect-tone': `#${item.rarityColor}` } : null"
            role="button"
            tabindex="0"
            @click="openCollection(item)"
            @keydown.enter="openCollection(item)"
            @keydown.space.prevent="openCollection(item)"
          >
            <div class="collect__art">
              <img v-if="item.image" :src="travelAsset(item.image)" alt="" loading="lazy">
              <span v-else class="collect__mark">藏</span>
            </div>
            <b class="collect__name">{{ item.name }}</b>
            <small class="collect__state">
              <template v-if="item.activated">{{ stars(item.starLevel || 1) }} · 已激活</template>
              <template v-else-if="item.owned">已收集 · 待激活</template>
              <template v-else>未收集</template>
            </small>
          </article>
          <div v-if="!collections.length" class="empty">
            还没有藏品数据
          </div>
        </div>

        <p v-if="collections.length" class="collects__hint">
          点击任意藏品查看描述与获取途径
        </p>
      </section>
    </div>

    <!-- 明信片详情：文案 / 碎片解锁 / 好友持卡 -->
    <Teleport to="body">
      <div v-if="pickedCard || pickedCollection" class="sview" @click.self="closeDetail">
        <div
          v-if="pickedCard"
          class="sview__card sview__card--card"
          role="dialog"
          aria-modal="true"
          :aria-label="pickedCard.name"
        >
          <button type="button" class="sview__close" aria-label="关闭" @click="closeDetail">
            ×
          </button>
          <div class="sview__art sview__art--card" :class="{ 'is-locked': !pickedCard.owned }">
            <img
              v-if="pickedCard.image && !failedCards.has(pickedCard.id)"
              :src="travelAsset(pickedCard.image)"
              alt=""
              @error="markFailed(pickedCard.id)"
            >
            <span v-else class="collect__mark">片</span>
            <span v-if="!pickedCard.owned" class="sview__locked">你还没有这张明信片哦</span>
            <span class="sview__star">{{ stars(pickedCard.star) }}</span>
          </div>
          <div class="sview__body">
            <div class="sview__tags">
              <span class="sview__tag">{{ pickedCard.city || '四川' }}</span>
              <span class="sview__tag sview__tag--soft">{{ pickedCard.owned ? '已收录' : '未收录' }}</span>
              <!-- 自己的持有张数来自卡册回包（GetCardBook，权威来源） -->
              <span v-if="pickedCard.owned" class="sview__tag sview__tag--hold">自己持有 {{ pickedCard.count }} 张</span>
            </div>
            <h3>{{ pickedCard.name }}</h3>
            <p class="sview__desc">
              {{ pickedCard.desc || '这张明信片还没有配文案。' }}
            </p>

            <!-- 碎片进度：碎片是「卡牌碎片·川蜀」这一种通用道具，任意卡共用；
                 所以每张卡看到的是同一个持有数，左边写清「解锁这张卡要多少」。
                 已收录的卡不再显示这一块——否则「持有 1 / 解锁需 20」会被读成这张卡还差多少。 -->
            <div v-if="!pickedCard.owned" class="frag">
              <div class="frag__head">
                <span>
                  卡牌碎片 · 川蜀
                  <i class="frag__hint">通用碎片，所有明信片共用</i>
                </span>
                <b>持有 {{ fragmentCount }}<i> / 解锁需 {{ pickedCard.cost || '—' }}</i></b>
              </div>
              <div class="frag__bar">
                <i :style="{ width: `${fragPercent(pickedCard)}%` }" :class="{ 'frag__fill--ok': canUnlock(pickedCard) }" />
              </div>
            </div>

            <div class="acts">
              <button
                type="button"
                class="act act--main"
                :disabled="!canUnlock(pickedCard) || unlocking"
                @click="emit('unlock-card', pickedCard.id)"
              >
                {{ unlocking ? '解锁中…' : unlockLabel(pickedCard) }}
              </button>
            </div>

            <!-- 明信片社交：好友多的时候名单能到几十行，详情里只留两个入口，点开后再弹选人面板 -->
            <div class="share">
              <button
                type="button"
                class="share__btn"
                :disabled="!!giftBlocked() || inboxBusy"
                :title="giftBlocked() || '把重复的这张送给好友'"
                @click="openPicker('gift')"
              >
                <span class="share__ico share__ico--gift" aria-hidden="true">赠</span>
                <span class="share__text">
                  <b>赠送</b>
                  <i>今日剩 {{ quota?.giveLeft ?? 0 }} 次</i>
                </span>
              </button>
              <button
                type="button"
                class="share__btn"
                :disabled="!!askBlocked() || inboxBusy"
                :title="askBlocked() || '向持有这张卡的好友索要'"
                @click="openPicker('ask')"
              >
                <span class="share__ico share__ico--ask" aria-hidden="true">索</span>
                <span class="share__text">
                  <b>索要</b>
                  <i>今日剩 {{ quota?.askLeft ?? 0 }} 次</i>
                </span>
              </button>
            </div>
            <div class="share__tip">
              <!-- 自己的持有数来自卡册（GetCardBook）；好友持卡数来自服务器 GetFriendCardCounts，
                   但服务端不按卡区分、多数账号只下发可交易位，故只数 count>0 的真实持有者。 -->
              <p>自己持有 {{ pickedCard.count }} 张<template v-if="askRows.length"> · 服务器返回 {{ askRows.length }} 位好友持有这张卡</template></p>
              <!-- 把两个入口的禁用原因直接写出来，按钮灰着也知道为什么 -->
              <p class="share__why">
                赠送：{{ giftBlocked() || `自己留 1 张后可赠出（今日剩 ${quota?.giveLeft ?? 0} 次）` }}
              </p>
              <p class="share__why">
                索要：{{ askBlocked() || `向持有这张卡的好友索要（今日剩 ${quota?.askLeft ?? 0} 次）` }}
              </p>
            </div>

            <!-- 收件箱：好友赠来的卡与好友发起的求卡。没有消息时整块隐藏 -->
            <div v-if="inbox.length" class="inbox">
              <div class="holders__head">
                <span>明信片收件箱</span>
                <b>{{ inbox.length }} 条</b>
              </div>
              <ul class="inbox__list">
                <li v-for="row in inbox" :key="row.message" class="inbox__row">
                  <span class="inbox__tag" :class="{ 'inbox__tag--ask': row.kind === 2 }">
                    {{ row.kind === 1 ? '赠卡' : '求卡' }}
                  </span>
                  <span class="inbox__text">
                    <b>{{ row.nickname || `好友 ${String(row.uid).slice(-4)}` }}</b>
                    <small>{{ row.kind === 1 ? '送来' : '想要' }}「{{ inboxCardName(row.cardId) }}」</small>
                  </span>
                  <template v-if="row.kind === 1">
                    <button
                      type="button"
                      class="holders__act"
                      :disabled="inboxBusy"
                      @click.stop="emit('claim-gift', row.message)"
                    >
                      收取
                    </button>
                  </template>
                  <template v-else>
                    <button
                      type="button"
                      class="holders__act"
                      :disabled="inboxBusy || (activity?.cardQuota?.giveLeft ?? 0) <= 0"
                      :title="(activity?.cardQuota?.giveLeft ?? 0) <= 0 ? '今日赠送次数已用完' : '把自己的重复卡送给对方'"
                      @click.stop="emit('agree-request', row.message)"
                    >
                      同意
                    </button>
                    <button
                      type="button"
                      class="holders__act holders__act--ghost"
                      :disabled="inboxBusy"
                      @click.stop="emit('decline-request', row.message)"
                    >
                      谢绝
                    </button>
                  </template>
                </li>
              </ul>
            </div>
          </div>
        </div>

        <div v-else-if="pickedCollection" class="sview__card" role="dialog" aria-modal="true" :aria-label="pickedCollection.name">
          <button type="button" class="sview__close" aria-label="关闭" @click="closeDetail">
            ×
          </button>
          <div
            class="sview__art"
            :style="pickedCollection.rarityColor ? { '--collect-tone': `#${pickedCollection.rarityColor}` } : null"
          >
            <img v-if="pickedCollection.image" :src="travelAsset(pickedCollection.image)" alt="">
            <span v-else class="collect__mark">藏</span>
            <span class="sview__star">{{ stars(pickedCollection.starLevel || (pickedCollection.activated ? 1 : pickedCollection.rarity)) }}</span>
          </div>
          <div class="sview__body">
            <div class="sview__tags">
              <span v-if="collectionRarityName(pickedCollection.rarity)" class="sview__tag sview__tag--rare">{{ collectionRarityName(pickedCollection.rarity) }}</span>
              <span class="sview__tag">{{ pickedCollection.series || '蜀不胜数' }}</span>
              <span class="sview__tag sview__tag--soft">{{ pickedCollection.activated ? '已激活' : pickedCollection.owned ? '已收集' : '未收集' }}</span>
              <span v-if="pickedCollection.displayed" class="sview__tag sview__tag--active">展示中</span>
            </div>
            <h3>{{ pickedCollection.name }}</h3>
            <p v-if="pickedCollection.effectDesc" class="sview__effect">
              {{ pickedCollection.effectDesc }}
            </p>
            <p class="sview__desc">
              {{ pickedCollection.desc || '暂无藏品描述。' }}
            </p>
            <dl class="sview__rows">
              <div>
                <dt>获取途径</dt>
                <dd>{{ pickedCollection.wayDesc || '川蜀旅途中随机获得' }}</dd>
              </div>
              <div v-if="pickedCollection.owned">
                <dt>持有数量</dt>
                <dd>{{ pickedCollection.count }} 件</dd>
              </div>
              <div v-if="pickedCollection.activated">
                <dt>当前星级</dt>
                <dd>{{ pickedCollection.starLevel || 1 }} / {{ pickedCollection.maxStarLevel || 5 }}</dd>
              </div>
              <div v-if="pickedCollection.nextStarCosts?.length">
                <dt>{{ pickedCollection.activated ? '升星材料' : '激活材料' }}</dt>
                <dd class="sview__costs">
                  <span v-for="cost in pickedCollection.nextStarCosts" :key="cost.itemId">
                    <img v-if="cost.image" :src="cost.image" alt="">
                    {{ cost.name }}<b>×{{ Number(cost.count).toLocaleString() }}</b>
                  </span>
                </dd>
              </div>
            </dl>
            <!-- 藏品操作：有副本且满足条件时激活/升星，激活后可展示/取消展示 -->
            <div v-if="pickedCollection.owned" class="sview__actions">
              <button
                type="button"
                class="sview__action sview__action--primary"
                :disabled="!!collectionPending || !pickedCollection.canUpgrade"
                :title="!pickedCollection.canUpgrade ? '藏品副本不足或未满足解锁条件' : ''"
                @click="emit('upgrade-collection', pickedCollection)"
              >
                {{ collectionPending === 'upgrade' ? '处理中' : pickedCollection.activated ? `升星 ${pickedCollection.starLevel || 1}→${(pickedCollection.starLevel || 1) + 1}` : '激活' }}
              </button>
              <button
                v-if="pickedCollection.activated"
                type="button"
                class="sview__action"
                :disabled="!!collectionPending"
                @click="emit('display-collection', pickedCollection, !pickedCollection.displayed)"
              >
                {{ collectionPending === 'display' ? '处理中' : pickedCollection.displayed ? '取消展示' : '展示' }}
              </button>
            </div>
            <p v-else class="sview__hint">
              还没有这件藏品，川蜀旅途中获得后可激活。
            </p>
          </div>
        </div>
      </div>
    </Teleport>
    </template>

    <!-- 选人面板：赠送 / 索要都在这层选好友，叠在明信片详情之上（Esc 只关这一层） -->
    <Teleport to="body">
      <div v-if="picker" class="picker" @click.self="closePicker">
        <div
          class="picker__panel"
          role="dialog"
          aria-modal="true"
          :aria-label="picker === 'ask' ? '向好友索要明信片' : '把明信片送给好友'"
        >
          <header class="picker__head">
            <div>
              <h4>{{ picker === 'ask' ? '向好友索要' : '赠送给好友' }}</h4>
              <p>
                {{ pickedCard?.name || '明信片' }} ·
                {{ picker === 'ask' ? `今日还可索要 ${quota?.askLeft ?? 0} 次` : `今日还可赠送 ${quota?.giveLeft ?? 0} 次` }}
              </p>
            </div>
            <button type="button" class="picker__close" aria-label="关闭" @click="closePicker">
              ×
            </button>
          </header>

          <div class="picker__search">
            <i class="picker__search-icon" aria-hidden="true" />
            <input
              v-model="pickerKeyword"
              type="text"
              :placeholder="picker === 'ask' ? '搜索持有这张卡的好友' : '搜索好友昵称或 uid'"
            >
          </div>

          <ul v-if="pickerRows.length" class="picker__list">
            <li v-for="row in pickerRows" :key="row.uid" class="picker__row">
              <span class="picker__avatar" :style="{ background: holderTone(row.uid) }">{{ row.name.slice(0, 1) }}</span>
              <span class="picker__meta">
                <b>{{ row.name }}</b>
                <i>{{ row.uid }}</i>
              </span>
              <span v-if="row.count > 0" class="picker__tag">持 {{ row.count }} 张</span>
              <span v-else-if="picker === 'gift'" class="picker__tag picker__tag--soft">未持有</span>
              <button
                type="button"
                class="picker__act"
                :disabled="inboxBusy"
                @click="pickTarget(row.uid)"
              >
                {{ picker === 'ask' ? '索要' : '赠送' }}
              </button>
            </li>
          </ul>
          <p v-else-if="holdersLoading" class="picker__empty">
            正在查询好友持卡…
          </p>
          <p v-else-if="pickerKeyword.trim()" class="picker__empty">
            没有匹配的好友
          </p>
          <p v-else class="picker__empty">
            {{ picker === 'ask' ? '暂时没有好友持有这张明信片' : '没有可赠送的好友' }}
          </p>
        </div>
      </div>
    </Teleport>

    <!-- 游历日记详情：正文 + 本次收获 + 上一封/下一封（游戏里就是翻页的结算单） -->
    <Teleport to="body">
      <div v-if="pickedDiary" class="dview" @click.self="closeDetail">
        <div class="dview__card" role="dialog" aria-modal="true" aria-label="游历日记">
          <div class="dview__art">
            <img :src="DIARY_ART" alt="宠物们带着行囊在车站等候出发">
          </div>
          <button type="button" class="dview__close" aria-label="关闭" @click="closeDetail">
            ×
          </button>
          <header class="dview__head">
            <span class="dview__paw" aria-hidden="true" />
            <h3>游历日记</h3>
          </header>
          <div class="dview__meta">
            <span>{{ pickedDiary.city || '川蜀' }}</span>
            <span>{{ pickedDiary.dateText || diaryTime(pickedDiary.createdAt) }}</span>
            <span v-if="pickedDiary.weather">{{ pickedDiary.weather }}</span>
            <span v-if="pickedDiary.dogName">{{ pickedDiary.dogName }}</span>
            <em v-if="pickedDiary.together" class="dview__tag">同游 · {{ pickedDiary.companionName }}</em>
          </div>
          <p class="dview__text">
            <template v-for="(seg, i) in pickedDiary.segments" :key="i">
              <b v-if="seg.bold" :style="seg.color ? { color: seg.color } : undefined">{{ seg.text }}</b>
              <span v-else :style="seg.color ? { color: seg.color } : undefined">{{ seg.text }}</span>
            </template>
          </p>
          <div class="dview__loot">
            <h4>本次收获</h4>
            <ul v-if="pickedDiary.rewards.length">
              <li v-for="(item, i) in pickedDiary.rewards" :key="lootKey(item, i)" :title="`${item.name || item.id} ×${item.count}`">
                <img
                  v-if="item.image && !failedLoot.has(lootKey(item, i))"
                  :src="item.image"
                  alt=""
                  loading="lazy"
                  @error="markLootFailed(item, i)"
                >
                <span v-else class="dview__loot-mark">{{ (item.name || item.id).slice(0, 1) }}</span>
                <b>{{ item.name || item.id }}</b>
                <small>×{{ item.count }}</small>
              </li>
            </ul>
            <p v-else class="dview__loot-empty">
              这一封没有记录奖励
            </p>
          </div>
          <footer class="dview__foot">
            <button type="button" :disabled="diaryIndex <= 0" @click="stepDiary(-1)">
              上一封
            </button>
            <span>{{ diaryIndex + 1 }} / {{ diaries.length }}</span>
            <button type="button" :disabled="diaryIndex >= diaries.length - 1" @click="stepDiary(1)">
              下一封
            </button>
          </footer>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.memory {
  --chuanshu-sand: #c9a36a;
  --chuanshu-jade: #5f9a86;
  --chuanshu-amber: #cf8b3f;
  --chuanshu-violet: #8a7cb8;
  --chuanshu-crimson: #c1605a;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.memory__tabs {
  display: inline-flex;
  gap: 4px;
  align-self: flex-start;
  padding: 3px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  background: var(--ui-surface-soft);
}
.memory__tab {
  padding: 5px 16px;
  border: none;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-muted);
  background: transparent;
  cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease;
}
.memory__tab:hover {
  color: var(--ui-ink);
}
.memory__tab--on {
  color: var(--chuanshu-accent);
  background: var(--ui-surface-solid);
  box-shadow: 0 1px 3px rgb(0 0 0 / 8%);
}
.memory__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  gap: 16px;
  align-items: start;
}
.memory__body--single {
  grid-template-columns: minmax(0, 1fr);
}
.memory__main,
.memory__side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.panel {
  padding: 16px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface-solid);
  box-shadow: var(--ui-shadow-sm);
}
.panel__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.panel__head--tight {
  margin-bottom: 10px;
}
.panel__title h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--ui-ink);
}
.panel__title p {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--ui-muted);
}
.panel__stat {
  display: flex;
  align-items: baseline;
  gap: 3px;
  color: var(--ui-muted);
}
.panel__stat b {
  font-size: 19px;
  font-weight: 700;
  color: var(--ui-ink);
}
.panel__stat i {
  font-style: normal;
  font-size: 12px;
}
.panel__stat span,
.panel__count {
  font-size: 12px;
  color: var(--ui-muted);
}
.panel__refresh {
  margin-left: 8px;
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  border: 1px solid var(--ui-border);
  border-radius: 7px;
  font-size: 14px;
  line-height: 1;
  color: var(--ui-muted);
  background: var(--ui-surface-solid);
  cursor: pointer;
}
.panel__refresh:hover:not(:disabled) {
  color: var(--ui-primary);
  border-color: var(--ui-primary);
}
.panel__refresh:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.hint {
  margin: 10px 0 0;
  font-size: 11px;
  color: var(--ui-subtle);
}
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 12px;
  /* 图鉴固定高度内滚动：卡片再多也只在这个框里翻，不把整页拉长。 */
  max-height: clamp(300px, 50vh, 580px);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  /* 留出 4px：卡片 hover 的位移与投影不会被滚动框裁掉（负外边距抵回原位）。 */
  margin: 8px -4px 0;
  padding: 4px;
}
.card {
  overflow: hidden;
  border: 1px solid var(--ui-border);
  border-radius: 12px;
  background: var(--ui-surface-solid);
  transition: transform 0.16s ease, box-shadow 0.16s ease;
}
.card:hover {
  transform: translateY(-2px);
  box-shadow: var(--ui-shadow-md);
}
.card__art {
  position: relative;
  aspect-ratio: 16 / 11;
  overflow: hidden;
  background:
    radial-gradient(circle at 26% 22%, color-mix(in srgb, var(--card-tone) 45%, transparent), transparent 62%),
    linear-gradient(150deg, color-mix(in srgb, var(--card-tone) 24%, var(--ui-surface-solid)), var(--ui-surface-soft));
}
.card__art-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.card__watermark {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: 44px;
  font-weight: 700;
  color: color-mix(in srgb, var(--card-tone) 42%, transparent);
  content: '';
}
.card__watermark::after {
  content: var(--card-initial);
  letter-spacing: 2px;
  text-shadow: 0 2px 8px color-mix(in srgb, var(--card-tone) 26%, transparent);
}
.card__stars {
  position: absolute;
  top: 8px;
  right: 9px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10px;
  letter-spacing: 1px;
  color: #fff;
  background: color-mix(in srgb, var(--card-tone) 82%, #000 6%);
}
/* 新收录未查看的角标（卡册 field 3 = 1） */
.card__new {
  position: absolute;
  top: 8px;
  left: 9px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.5px;
  color: #fff;
  background: #c1605a;
}
.card--owned .card__art {
  filter: none;
}
.card:not(.card--owned) .card__art-img {
  filter: grayscale(1) saturate(0.3) opacity(0.68);
}
.card__meta {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 9px 11px 11px;
}
.card__meta b {
  font-size: 13px;
  color: var(--ui-ink);
}
.card__line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.card__city {
  font-size: 11px;
  color: var(--ui-muted);
}
.card__stars-text {
  font-size: 10px;
  letter-spacing: 1px;
  color: var(--ui-subtle);
}
.card__state {
  font-size: 11px;
  color: var(--ui-subtle);
}
.card--owned .card__state {
  color: var(--ui-primary);
}
.rewards {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.rewards__row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 6px;
  border-radius: 9px;
}
.rewards__row:hover {
  background: var(--ui-surface-soft);
}
.rewards__icon {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  flex: none;
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  font-size: 12px;
  font-weight: 700;
  color: var(--ui-primary);
  background: var(--ui-primary-soft);
}
.rewards__text {
  display: flex;
  align-items: baseline;
  gap: 4px;
  flex: 1;
  min-width: 0;
}
.rewards__text b {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ui-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rewards__text small {
  font-size: 11px;
  color: var(--ui-muted);
}
.rewards__need {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 1px;
  flex: none;
}
.rewards__need b {
  font-size: 12px;
  color: var(--ui-ink);
}
.rewards__need small {
  font-size: 10.5px;
  color: var(--ui-subtle);
}
/* 图鉴进度奖励三态：已领绿、可领高亮、未达成灰 */
.rewards__row.is-claimed .rewards__need small {
  color: var(--ui-primary);
  font-weight: 700;
}
.rewards__row.is-claimed .rewards__icon {
  color: #fff;
  border-color: var(--ui-primary);
  background: var(--ui-primary);
}
.rewards__claim {
  min-width: 42px;
  padding: 2px 9px;
  border: 1px solid var(--ui-primary);
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  color: #fff;
  background: var(--ui-primary);
  cursor: pointer;
  transition: filter 0.15s ease;
}
.rewards__claim:hover:not(:disabled) {
  filter: brightness(1.08);
}
.rewards__claim:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.diary-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  padding: 22px 12px 14px;
  border: 1px dashed var(--ui-border-strong);
  border-radius: 11px;
  text-align: center;
}
.diary-empty__mark {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  font-size: 15px;
  color: var(--ui-muted);
  background: var(--ui-surface-soft);
}
.diary-empty b {
  font-size: 12.5px;
  color: var(--ui-ink);
}
.diary-empty p {
  margin: 0;
  font-size: 11px;
  color: var(--ui-subtle);
}
.empty {
  padding: 28px 12px;
  font-size: 12px;
  color: var(--ui-subtle);
  text-align: center;
}
@media (max-width: 1080px) {
  .memory {
    grid-template-columns: minmax(0, 1fr);
  }
}
.chip {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 0 0 12px;
  padding: 8px 11px;
  border: 1px dashed color-mix(in srgb, var(--chuanshu-accent) 32%, var(--ui-border));
  border-radius: 10px;
  background: color-mix(in srgb, var(--chuanshu-accent-soft) 40%, transparent);
}
.chip__art {
  width: 34px;
  height: 34px;
  flex: none;
  border-radius: 8px;
  object-fit: contain;
  background: var(--ui-surface-solid);
}
.chip__text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  flex: 1;
  min-width: 0;
}
.chip__text b {
  font-size: 12px;
  color: var(--ui-ink);
}
.chip__text small {
  font-size: 10.5px;
  color: var(--ui-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chip__count {
  flex: none;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 10.5px;
  color: var(--chuanshu-accent);
  background: var(--ui-surface-solid);
}
.chip__count b {
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}
.collects {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
  /* 与明信片册同一套：藏品多时在本框内滚动。 */
  max-height: clamp(280px, 46vh, 540px);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  margin: 0 -4px;
  padding: 4px;
}
.collect {
  --collect-tone: var(--chuanshu-accent);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 12px 10px 10px;
  border: 1px solid var(--ui-border);
  border-radius: 12px;
  background: var(--ui-surface-soft);
  transition: transform 0.15s ease, border-color 0.15s ease;
}
.collect:hover {
  transform: translateY(-1px);
  border-color: color-mix(in srgb, var(--collect-tone) 40%, var(--ui-border));
}
.collect__art {
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 1 / 1;
  border-radius: 10px;
  overflow: hidden;
  background: radial-gradient(circle at 50% 38%,
    color-mix(in srgb, var(--collect-tone) 22%, transparent),
    color-mix(in srgb, var(--collect-tone) 8%, transparent));
}
.collect__art img {
  width: 88%;
  height: 88%;
  object-fit: contain;
}
.collect__mark {
  font-size: 22px;
  font-weight: 700;
  color: color-mix(in srgb, var(--collect-tone) 60%, var(--ui-subtle));
}
.collect__name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ui-ink);
}
.collect__state {
  font-size: 10.5px;
  color: var(--ui-subtle);
}
.collect--owned {
  border-color: color-mix(in srgb, var(--collect-tone) 46%, var(--ui-border));
  background: color-mix(in srgb, var(--collect-tone) 10%, var(--ui-surface-solid));
}
.collect--owned .collect__state {
  color: #2f7a5a;
}
.collect:not(.collect--owned) .collect__art img {
  filter: grayscale(0.85) opacity(0.55);
}
.collect {
  cursor: pointer;
}
.collect:focus-visible {
  outline: 2px solid var(--collect-tone);
  outline-offset: 2px;
}
.collects__hint {
  margin: 10px 0 0;
  font-size: 11px;
  color: var(--ui-subtle);
  text-align: center;
}
/* 藏品详情弹层：Teleport 到 body，取不到页面的 --chuanshu-* 变量，这里直接给 fallback */
.sview {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgb(18 22 20 / 46%);
  backdrop-filter: blur(3px);
  animation: sview-fade 0.16s ease-out;
}
.sview__card {
  --collect-tone: var(--chuanshu-accent, #c96a35);
  position: relative;
  display: flex;
  width: min(600px, 100%);
  max-height: calc(100vh - 40px);
  overflow: hidden;
  border: 1px solid var(--ui-border);
  border-radius: 18px;
  background: var(--ui-surface-solid);
  box-shadow: 0 24px 64px rgb(0 0 0 / 26%);
  animation: sview-pop 0.18s ease-out;
}
.sview__close {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 2;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: 1px solid var(--ui-border);
  border-radius: 50%;
  font-size: 17px;
  line-height: 1;
  color: var(--ui-muted);
  background: color-mix(in srgb, var(--ui-surface-solid) 82%, transparent);
  cursor: pointer;
}
.sview__close:hover {
  color: var(--ui-ink);
  border-color: var(--ui-border-strong);
}
.sview__art {
  position: relative;
  display: grid;
  place-items: center;
  flex: none;
  width: 210px;
  background:
    radial-gradient(circle at 50% 42%, color-mix(in srgb, var(--collect-tone) 30%, transparent), transparent 68%),
    linear-gradient(160deg, color-mix(in srgb, var(--collect-tone) 14%, var(--ui-surface-soft)), var(--ui-surface-soft));
}
.sview__art img {
  width: 84%;
  height: 84%;
  object-fit: contain;
  filter: drop-shadow(0 10px 18px color-mix(in srgb, var(--collect-tone) 26%, transparent));
}
.sview__star {
  position: absolute;
  bottom: 12px;
  left: 50%;
  transform: translateX(-50%);
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 11px;
  letter-spacing: 2px;
  color: #fff;
  background: color-mix(in srgb, var(--collect-tone) 78%, #000 8%);
}
.sview__body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
  min-width: 0;
  /* 手机端弹层是 column 布局：flex 子项默认 min-height:auto 无法收缩，
     文字区会被大图挤出可视区。设 0 才能正常内部滚动。 */
  min-height: 0;
  padding: 22px 22px 20px;
  overflow-y: auto;
}
.sview__tags {
  display: flex;
  gap: 6px;
}
.sview__tag {
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 10.5px;
  color: color-mix(in srgb, var(--collect-tone) 86%, #000 10%);
  background: color-mix(in srgb, var(--collect-tone) 14%, transparent);
}
.sview__tag--soft {
  color: var(--ui-muted);
  background: var(--ui-surface-soft);
}
.sview__tag--hold {
  color: var(--chuanshu-accent, #c96a35);
  background: color-mix(in srgb, var(--chuanshu-accent, #c96a35) 12%, transparent);
}
.sview__tag--active {
  color: #fff;
  background: var(--ui-primary);
}
.sview__costs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.sview__costs > span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--ui-surface-soft, rgba(0, 0, 0, 0.04));
  font-size: 11.5px;
}
.sview__costs img {
  width: 18px;
  height: 18px;
  object-fit: contain;
}
.sview__tag--rare {
  color: var(--ui-primary);
  background: var(--ui-primary-soft, rgba(0, 0, 0, 0.06));
}
.sview__actions {
  display: flex;
  gap: 8px;
  margin-top: 12px;
}
.sview__action {
  flex: 1;
  padding: 8px 12px;
  border: 1px solid var(--ui-border);
  border-radius: 10px;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ui-ink);
  background: var(--ui-surface-solid);
  cursor: pointer;
  transition: filter 0.15s ease;
}
.sview__action--primary {
  color: #fff;
  border-color: var(--ui-primary);
  background: var(--ui-primary);
}
.sview__action:hover:not(:disabled) {
  filter: brightness(1.06);
}
.sview__action:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.sview__hint {
  margin: 10px 0 0;
  font-size: 11.5px;
  color: var(--ui-subtle);
}
.sview__body h3 {
  margin: 2px 0 0;
  font-size: 19px;
  font-weight: 700;
  color: var(--ui-ink);
  letter-spacing: 0.5px;
}
.sview__effect {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: color-mix(in srgb, var(--collect-tone) 78%, var(--ui-ink));
}
.sview__desc {
  margin: 2px 0 4px;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--ui-muted);
}
.sview__rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--ui-border);
  border-radius: 11px;
  background: var(--ui-surface-soft);
}
.sview__rows > div {
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.sview__rows dt {
  flex: none;
  width: 60px;
  font-size: 11px;
  color: var(--ui-subtle);
}
.sview__rows dd {
  margin: 0;
  font-size: 12px;
  color: var(--ui-ink);
}
@keyframes sview-fade {
  from { opacity: 0; }
}
@keyframes sview-pop {
  from { opacity: 0; transform: translateY(8px) scale(0.985); }
}
@media (max-width: 640px) {
  /* 手机端卡片宽度用 100%（=100vw-40px，扣掉弹层左右各 20px padding），
     不再超出 grid 容器 → place-items:center 能真正居中、不偏右 */
  .sview__card {
    flex-direction: column;
    width: 100%;
  }
  /* 文创藏品原图仅 100×100，用约 160px 方图居中，避免铺满时过高又发糊 */
  .sview__art {
    width: min(160px, 42%);
    height: auto;
    aspect-ratio: 1 / 1;
    align-self: center;
    margin-inline: auto;
  }
  .sview__art img {
    width: 100%;
    height: 100%;
  }
}
/* 明信片详情：竖版卡面 + 碎片进度 + 好友持卡 */
.card {
  cursor: pointer;
}
.card:focus-visible {
  outline: 2px solid var(--card-tone);
  outline-offset: 2px;
}
.chip__cost {
  color: var(--chuanshu-accent);
}
.sview__card--card .sview__art {
  width: 232px;
  aspect-ratio: 3 / 4;
  height: auto;
  /* 不要被 flex 拉伸：明信片按 3:4 贴左侧，右侧内容自己滚动 */
  align-self: flex-start;
}
.sview__art--card img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  filter: none;
}
.sview__art--card.is-locked img {
  filter: grayscale(1) saturate(0.32) opacity(0.46);
}
.sview__locked {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 0 20px;
  font-size: 12px;
  line-height: 1.6;
  text-align: center;
  color: #8a7a5c;
  text-shadow: 0 1px 2px rgb(255 255 255 / 55%);
}
.frag {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 2px;
}
.frag__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--ui-muted);
}
.frag__head b {
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--ui-ink);
}
.frag__head i {
  font-style: normal;
  font-size: 11px;
  color: var(--ui-subtle);
}
/* 「通用碎片」说明：跟主文案区分开，不抢视线但要说清不是单卡进度 */
.frag__hint {
  margin-left: 6px;
  font-size: 10px;
  color: var(--ui-subtle);
}
.frag__bar {
  height: 6px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--ui-surface-soft);
}
.frag__bar i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #c9a36a, #cf8b3f);
  transition: width 0.3s ease;
}
.frag__bar .frag__fill--ok {
  background: linear-gradient(90deg, #6aa05a, #3f7d46);
}
.acts {
  display: flex;
  gap: 8px;
  margin-top: 2px;
}
.act {
  flex: 1;
  padding: 9px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: filter 0.15s ease;
}
.act--main {
  color: #fff;
  background: linear-gradient(135deg, #4e9b5f, #3c7d4b);
}
.act--main:hover:not(:disabled) {
  filter: brightness(1.06);
}
.act--main:disabled {
  color: var(--ui-subtle);
  background: var(--ui-surface-soft);
  border-color: var(--ui-border);
  cursor: not-allowed;
}
.act--ghost {
  color: var(--ui-muted);
  background: var(--ui-surface-soft);
  border-color: var(--ui-border);
}
.act--ghost:disabled {
  opacity: 0.62;
  cursor: not-allowed;
}
/* 明信片社交入口：详情里只放两个按钮，点开才弹选人面板 */
.share {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-top: 2px;
}
.share__btn {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--ui-border);
  border-radius: 11px;
  font: inherit;
  text-align: left;
  background: var(--ui-surface-soft);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.share__btn:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--collect-tone) 45%, var(--ui-border));
  background: color-mix(in srgb, var(--collect-tone) 7%, var(--ui-surface-soft));
}
.share__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.share__ico {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex: none;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 700;
}
.share__ico--gift {
  color: color-mix(in srgb, #4e9b5f 86%, #000 10%);
  background: color-mix(in srgb, #4e9b5f 15%, transparent);
}
.share__ico--ask {
  color: color-mix(in srgb, var(--collect-tone) 88%, #000 8%);
  background: color-mix(in srgb, var(--collect-tone) 16%, transparent);
}
.share__text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.share__text b {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ui-ink);
}
.share__text i {
  font-size: 10.5px;
  font-style: normal;
  color: var(--ui-muted);
}
.share__tip {
  margin: 0;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--ui-subtle);
}
.share__tip p {
  margin: 0;
}
.share__why {
  color: var(--ui-muted);
}
.holders__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  font-size: 11px;
  color: var(--ui-subtle);
}
.holders__head b {
  font-size: 11.5px;
  color: var(--ui-ink);
}
/* 好友持卡行内的「求卡 / 赠送」小按钮：跟行高对齐，不抢主按钮的视觉重量 */
.holders__act {
  flex: none;
  padding: 3px 9px;
  border: 1px solid color-mix(in srgb, var(--ui-ink) 16%, transparent);
  border-radius: 999px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--ui-ink);
  background: color-mix(in srgb, var(--ui-ink) 4%, transparent);
  cursor: pointer;
}
.holders__act:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--ui-accent, #b98a3f) 60%, transparent);
  color: var(--ui-accent, #b98a3f);
}
.holders__act:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}
.holders__act--ghost {
  border-color: transparent;
  color: var(--ui-muted);
  background: transparent;
}
/* 收件箱：赠卡 / 求卡消息条 */
.inbox {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed color-mix(in srgb, var(--ui-ink) 12%, transparent);
}
.inbox__list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 7px 0 0;
  padding: 0;
  list-style: none;
}
.inbox__row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--ui-ink) 4%, transparent);
}
.inbox__tag {
  flex: none;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10px;
  color: #fff;
  background: #6a8fb8;
}
.inbox__tag--ask {
  background: #b98a3f;
}
.inbox__text {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  line-height: 1.35;
}
.inbox__text b {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ui-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.inbox__text small {
  font-size: 10.5px;
  color: var(--ui-muted);
}
/* 新明信片提示条 */
.fresh {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 8px 0 0;
  padding: 6px 9px;
  border-radius: 9px;
  font-size: 11px;
  color: var(--ui-ink);
  background: color-mix(in srgb, #b98a3f 12%, transparent);
}
/* 选人面板：叠在详情之上，固定高度内滚动，好友再多也不会把弹层撑破 */
.picker {
  --collect-tone: var(--chuanshu-accent, #c96a35);
  position: fixed;
  inset: 0;
  z-index: 1300;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgb(18 22 20 / 40%);
  backdrop-filter: blur(2px);
  animation: sview-fade 0.14s ease-out;
}
.picker__panel {
  display: flex;
  flex-direction: column;
  width: min(350px, 100%);
  max-height: min(520px, calc(100vh - 60px));
  overflow: hidden;
  border: 1px solid var(--ui-border);
  border-radius: 16px;
  background: var(--ui-surface-solid);
  box-shadow: 0 20px 48px rgb(0 0 0 / 24%);
  animation: sview-pop 0.16s ease-out;
}
.picker__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 14px 10px;
  border-bottom: 1px solid var(--ui-border);
}
.picker__head h4 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--ui-ink);
}
.picker__head p {
  margin: 3px 0 0;
  font-size: 10.5px;
  color: var(--ui-muted);
}
.picker__close {
  flex: none;
  width: 24px;
  height: 24px;
  border: 1px solid var(--ui-border);
  border-radius: 50%;
  font-size: 15px;
  line-height: 1;
  color: var(--ui-muted);
  background: transparent;
  cursor: pointer;
}
.picker__close:hover {
  color: var(--ui-ink);
  border-color: var(--ui-border-strong);
}
.picker__search {
  position: relative;
  flex: none;
  margin: 10px 14px 0;
}
.picker__search-icon {
  position: absolute;
  top: 50%;
  left: 9px;
  width: 9px;
  height: 9px;
  border: 1.4px solid var(--ui-subtle);
  border-radius: 50%;
  transform: translateY(-60%);
  pointer-events: none;
}
.picker__search-icon::after {
  position: absolute;
  right: -4px;
  bottom: -3px;
  width: 5px;
  height: 1.4px;
  background: var(--ui-subtle);
  transform: rotate(45deg);
  content: '';
}
.picker__search input {
  width: 100%;
  padding: 6px 9px 6px 26px;
  border: 1px solid var(--ui-border);
  border-radius: 9px;
  font-size: 11.5px;
  color: var(--ui-ink);
  background: var(--ui-surface-soft);
  outline: none;
}
.picker__search input:focus {
  border-color: color-mix(in srgb, var(--collect-tone) 50%, var(--ui-border));
}
.picker__list {
  flex: 1;
  min-height: 0;
  margin: 6px 0 0;
  padding: 0 6px 8px;
  list-style: none;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}
.picker__row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 9px;
}
.picker__row:hover {
  background: var(--ui-surface-soft);
}
.picker__avatar {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  flex: none;
  border-radius: 50%;
  font-size: 10.5px;
  font-weight: 600;
  color: #fff;
}
.picker__meta {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  line-height: 1.3;
}
.picker__meta b {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ui-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.picker__meta i {
  font-size: 9.5px;
  font-style: normal;
  color: var(--ui-subtle);
}
.picker__tag {
  flex: none;
  min-width: 46px;
  font-size: 10px;
  text-align: right;
  color: var(--ui-muted);
}
.picker__tag--soft {
  color: var(--ui-subtle);
}
.picker__act {
  flex: none;
  padding: 3px 10px;
  border: 1px solid color-mix(in srgb, var(--ui-ink) 16%, transparent);
  border-radius: 999px;
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--ui-ink);
  background: color-mix(in srgb, var(--ui-ink) 4%, transparent);
  cursor: pointer;
}
.picker__act:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--collect-tone) 55%, transparent);
  color: var(--collect-tone);
}
.picker__act:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}
.picker__empty {
  padding: 26px 16px;
  margin: 0;
  text-align: center;
  font-size: 11px;
  color: var(--ui-subtle);
}
@media (max-width: 640px) {
  /* 明信片册：卡片宽度 100%（=100vw-40px），不超出弹层 padding → 真正居中不偏右 */
  .sview__card--card {
    width: 100%;
  }
  .sview__card--card .sview__art {
    width: min(150px, 40%);
    aspect-ratio: 3 / 4;
    align-self: center;
    margin-inline: auto;
  }
}

/* 独立日记页：宽屏排成两列，窄屏回到单列 */
.memory__diary .diary-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
}
@media (max-width: 640px) {
  .memory__diary .diary-list {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* ── 游历日记列表 ───────────────────────────────────────── */
.diary-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  /* 日记逐条累积，这里封顶后内部滚动，详情仍在弹层里看。 */
  max-height: clamp(320px, 58vh, 640px);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}
.diary {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 9px 11px;
  border: 1px solid color-mix(in srgb, #d8b98a 34%, transparent);
  border-radius: 12px;
  background: linear-gradient(180deg, #fffdf7, #fdf6e7);
  text-align: left;
  cursor: pointer;
  transition: transform 0.16s ease, box-shadow 0.16s ease, border-color 0.16s ease;
}
.diary:hover {
  transform: translateY(-1px);
  border-color: color-mix(in srgb, #b5854a 52%, transparent);
  box-shadow: 0 6px 16px rgb(120 90 45 / 14%);
}
/* 紫色信封：游戏里日记条目的图标 */
.diary__icon {
  position: relative;
  display: block;
  width: 34px;
  height: 34px;
  flex: none;
  border-radius: 9px;
  background: linear-gradient(155deg, #a48ddb, #7f68bd);
  box-shadow: inset 0 -2px 0 rgb(0 0 0 / 12%);
  overflow: hidden;
}
.diary__flap {
  position: absolute;
  left: 50%;
  top: 46%;
  width: 15px;
  height: 15px;
  border-left: 2px solid rgb(255 255 255 / 88%);
  border-bottom: 2px solid rgb(255 255 255 / 88%);
  transform: translate(-50%, -50%) rotate(-45deg);
}
.diary__body {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1;
}
.diary__title {
  font-size: 12.5px;
  font-weight: 600;
  color: #4a3b2a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.diary__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 10.5px;
  color: #9b8a72;
}
.diary__tag {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 9.5px;
  font-style: normal;
  color: #6f57ad;
  background: color-mix(in srgb, #8b74c9 16%, transparent);
}
.diary__stamp {
  flex: none;
  padding: 3px 7px;
  border: 1px solid color-mix(in srgb, #c08a52 46%, transparent);
  border-radius: 50%;
  font-size: 8.5px;
  line-height: 1.1;
  color: color-mix(in srgb, #b07b42 82%, transparent);
  transform: rotate(-9deg);
}

/* ── 游历日记详情（Teleport 到 body，用固定色） ───────────── */
.dview {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: grid;
  place-items: center;
  padding: 18px;
  background: rgb(28 20 12 / 56%);
  backdrop-filter: blur(3px);
}
.dview__card {
  position: relative;
  width: min(430px, 100%);
  max-height: 88vh;
  overflow-y: auto;
  padding: 18px 20px 16px;
  border: 1px solid #e6d5b6;
  border-radius: 18px;
  background:
    radial-gradient(circle at 100% 0%, rgb(255 244 214 / 90%), transparent 46%),
    linear-gradient(180deg, #fffdf6, #fbf2df);
  box-shadow: 0 22px 60px rgb(40 26 10 / 34%);
}
/* 官方场景插画：铺满卡片顶部，底部用纸色渐变收口 */
.dview__art {
  position: relative;
  height: 126px;
  margin: -18px -20px 12px;
  overflow: hidden;
  background: #f3dfba;
}
.dview__art img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center 58%;
}
.dview__art::after {
  content: '';
  position: absolute;
  inset: auto 0 0;
  height: 28px;
  background: linear-gradient(180deg, transparent, #fffdf6);
}
.dview__close {
  position: absolute;
  z-index: 2;
  top: 10px;
  right: 10px;
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 50%;
  font-size: 16px;
  line-height: 1;
  color: #fff;
  background: #c0653f;
  cursor: pointer;
}
.dview__head {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding-bottom: 10px;
  border-bottom: 1px dashed #e3cfae;
}
.dview__head h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 1px;
  color: #7a5230;
}
.dview__paw {
  position: relative;
  width: 11px;
  height: 9px;
  border-radius: 50% 50% 46% 46%;
  background: #c8a06a;
}
.dview__paw::before,
.dview__paw::after {
  content: '';
  position: absolute;
  top: -5px;
  width: 4px;
  height: 5px;
  border-radius: 50%;
  background: #c8a06a;
}
.dview__paw::before {
  left: 0;
}
.dview__paw::after {
  right: 0;
}
.dview__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  font-size: 10.5px;
  color: #9b8464;
}
.dview__tag {
  padding: 1px 7px;
  border-radius: 999px;
  font-style: normal;
  color: #6f57ad;
  background: color-mix(in srgb, #8b74c9 16%, transparent);
}
.dview__text {
  margin: 10px 0 0;
  font-size: 12.5px;
  line-height: 1.9;
  color: #5b4a33;
  white-space: pre-wrap;
}
.dview__loot {
  margin-top: 14px;
  padding-top: 11px;
  border-top: 1px dashed #e3cfae;
}
.dview__loot h4 {
  margin: 0 0 8px;
  font-size: 11.5px;
  font-weight: 700;
  color: #7a5230;
}
.dview__loot ul {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: 7px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.dview__loot li {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 5px 7px;
  border-radius: 9px;
  background: #fff8e9;
  border: 1px solid #eddfc4;
}
.dview__loot img,
.dview__loot-mark {
  width: 24px;
  height: 24px;
  flex: none;
  border-radius: 6px;
  object-fit: contain;
  background: #f2e6cf;
}
/* 没有图标文件的道具用首字文字牌兜底，不出现裂图 */
.dview__loot-mark {
  display: grid;
  place-items: center;
  font-size: 11px;
  font-weight: 700;
  color: #8a6a43;
}
.dview__loot b {
  flex: 1;
  min-width: 0;
  font-size: 10.5px;
  font-weight: 600;
  color: #5b4a33;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dview__loot small {
  flex: none;
  font-size: 10px;
  color: #a08a6b;
}
.dview__loot-empty {
  margin: 0;
  font-size: 11px;
  color: #b39a76;
}
.dview__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px dashed #e3cfae;
}
.dview__foot button {
  padding: 6px 16px;
  border: 1px solid #dcc6a2;
  border-radius: 999px;
  font-size: 11.5px;
  color: #7a5230;
  background: linear-gradient(180deg, #fffaf0, #f4e7cd);
  cursor: pointer;
}
.dview__foot button:disabled {
  color: #c3b39a;
  background: #f6efe1;
  cursor: not-allowed;
}
.dview__foot span {
  font-size: 10.5px;
  color: #a08a6b;
}
</style>
