<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'

const emit = defineEmits<{ back: [] }>()
const accountStore = useAccountStore()
const { currentAccountId } = storeToRefs(accountStore)

type TabKey = 'wish' | 'shop' | 'share' | 'rules'

const activeTab = ref<TabKey>('wish')
const data = ref<any>(null)
const loading = ref(false)
const error = ref('')
const notice = ref('')
const pending = ref<Record<string, boolean>>({})
const lastDraw = ref<any>(null)
const logs = ref<any[]>([])
const logsLoading = ref(false)
const logsTab = ref(0)
const logsLoaded = ref(false)
const shareCode = ref('')
const resolveCode = ref('')
const resolveBusy = ref(false)
const resolveOutcome = ref<any>(null)
const copiedCode = ref('')

const tabs: Array<{ key: TabKey, label: string, icon: string }> = [
  { key: 'wish', label: '雪乡祈愿', icon: '❄' },
  { key: 'shop', label: '兑换商店', icon: '✦' },
  { key: 'share', label: '有福同享', icon: '❤' },
  { key: 'rules', label: '玩法规则', icon: '?' },
]

function accountId() {
  return String(currentAccountId.value || '')
}

function headers() {
  return { 'x-account-id': accountId(), skipErrorToast: true } as any
}

function unwrap(response: any) {
  const body = response?.data
  if (body?.ok === false) {
    const err = new Error(body.error || body.message || '操作失败') as Error & { code?: string }
    err.code = body.errorCode || body.error_code || body.code
    throw err
  }
  return body?.data !== undefined ? body.data : body
}

function errorText(err: any) {
  if (!err) return '操作失败'
  if (typeof err === 'string') return err
  return String(err.response?.data?.error || err.response?.data?.message || err.message || '操作失败')
}

function remainingText() {
  const start = Number(data.value?.startTime || 0)
  const end = Number(data.value?.endTime || 0)
  if (!start || !end) return ''
  const fmt = (sec: number) => {
    const date = new Date(sec * 1000)
    return `${date.getMonth() + 1}/${date.getDate()}`
  }
  return `${fmt(start)}—${fmt(end)}`
}

const wish = computed(() => data.value?.wish || null)
const shop = computed(() => data.value?.shop || null)
const share = computed(() => data.value?.share || null)
const randomDrop = computed<any[]>(() => data.value?.randomDrop || [])
const ticketIcon = computed(() => wish.value?.ticketImage || '/activity-assets/winter-wish/icon_skinLottery_ticket.png')
const stardustIcon = computed(() => wish.value?.stardustImage || shop.value?.currencies?.[0]?.image || '/activity-assets/winter-wish/icon_skinLottery_storeCost.png')

const normalPoolGroups = computed(() => {
  const entries = (wish.value?.pool?.normal || [])
  const map = new Map<number, any[]>()
  for (const row of entries) {
    const list = map.get(row.rarity) || []
    list.push(row)
    map.set(row.rarity, list)
  }
  return [...map.entries()].sort((a, b) => b[0] - a[0]).map(([rarity, rows]) => ({ rarity, rows }))
})

const specialPool = computed(() => (wish.value?.pool?.special || []))

const specialPercent = computed(() => {
  const progress = Number(wish.value?.specialProgress ?? 0)
  return Math.max(0, Math.min(100, (progress % 10) * 10))
})

const drawDisabledReason = computed(() => {
  if (!data.value) return '活动数据未加载'
  if (!data.value.active) return '活动未开放或已结束'
  if (!wish.value) return '祈愿数据不可用'
  if (wish.value.dailyLimit > 0 && wish.value.dailyWishCount >= wish.value.dailyLimit) return '今日祈愿次数已达上限'
  if (wish.value.ticketBalance < 10) return '祈愿券不足（单抽需 10 张）'
  return ''
})

const drawTenDisabledReason = computed(() => {
  if (!data.value) return '活动数据未加载'
  if (!data.value.active) return '活动未开放或已结束'
  if (!wish.value) return '祈愿数据不可用'
  if (wish.value.dailyLimit > 0 && wish.value.dailyWishCount >= wish.value.dailyLimit) return '今日祈愿次数已达上限'
  if (wish.value.ticketBalance < 100) return '祈愿券不足（十连需 100 张）'
  if (wish.value.dailyLimit > 0 && Number(wish.value.dailyRemaining ?? 0) < 10) return '今日剩余祈愿次数不足 10 次'
  return ''
})

const availableShareGifts = computed(() => (share.value?.itemLinks || []).filter((row: any) => {
  const limit = Number(row.claimLimit || 0)
  return (!limit || Number(row.claimedCount || 0) < limit) && row.itemUid && String(row.itemUid) !== '0'
}))

const shareDisabledReason = computed(() => {
  if (!data.value) return '活动数据未加载'
  if (!data.value.active) return '活动未开放或已结束'
  if (!share.value) return '分享数据不可用'
  if (!availableShareGifts.value.length) return '暂无可分享的有福同享礼包，每购买 50 张祈愿券可获得 1 个'
  return ''
})

function rarityClass(rarity: number) {
  if (rarity >= 5) return 'rarity-5'
  if (rarity === 4) return 'rarity-4'
  if (rarity === 3) return 'rarity-3'
  return 'rarity-1'
}

function rarityStars(rarity: number) {
  return '★'.repeat(Math.max(1, Math.min(5, Number(rarity) || 1)))
}

async function refresh() {
  if (!accountId()) return
  loading.value = true
  error.value = ''
  try {
    const response = await api.get('/api/activity-center/winter-wish', { headers: headers() } as any)
    data.value = unwrap(response)
    if (activeTab.value === 'share' && !logsLoaded.value) void loadLogs()
  } catch (err: any) {
    error.value = errorText(err)
  } finally {
    loading.value = false
  }
}

async function drawWish(count: number) {
  if (!accountId() || pending.value.draw) return
  pending.value = { ...pending.value, draw: true }
  error.value = ''
  notice.value = ''
  try {
    const response = await api.post('/api/activity-center/winter-wish/draw', { count }, { headers: headers() } as any)
    const result = unwrap(response)
    lastDraw.value = result
    if (result.activity) data.value = result.activity
    else await refresh()
    const names = (result.rewards || []).map((item: any) => `${item.name}×${item.count}`)
    notice.value = names.length ? `祈愿完成：${names.slice(0, 6).join('、')}${names.length > 6 ? ' 等' : ''}` : '祈愿完成'
  } catch (err: any) {
    error.value = errorText(err)
  } finally {
    pending.value = { ...pending.value, draw: false }
  }
}

async function exchangeGoods(goods: any) {
  const key = `exchange:${goods.id}`
  if (!accountId() || pending.value[key]) return
  pending.value = { ...pending.value, [key]: true }
  error.value = ''
  notice.value = ''
  try {
    const response = await api.post('/api/activity-center/winter-wish/exchange', { goodsId: goods.id, count: 1 }, { headers: headers() } as any)
    const result = unwrap(response)
    if (result.activity) data.value = result.activity
    else await refresh()
    notice.value = result.message || `兑换成功：${goods.name}`
  } catch (err: any) {
    error.value = errorText(err)
  } finally {
    pending.value = { ...pending.value, [key]: false }
  }
}

async function operateShare(action: 'share' | 'milestones') {
  const key = `share:${action}`
  if (!accountId() || pending.value[key]) return
  pending.value = { ...pending.value, [key]: true }
  error.value = ''
  notice.value = ''
  try {
    const response = await api.post(`/api/activities/share-reward/2026122204/${action}`, {}, { headers: headers() } as any)
    const result = unwrap(response)
    const names = (result?.rewards || []).map((item: any) => `${item.name}×${item.count}`)
    if (action === 'share') {
      const code = String(result?.result?.shareCode || '')
      if (code) shareCode.value = code
      notice.value = code ? '已生成分享码，复制发给好友即可领取' : '已生成有福同享礼包分享，好友领取后可获得福气值'
    } else {
      notice.value = names.length ? `领取成功：${names.join('、')}` : '领取成功'
    }
    await refresh()
    await loadLogs()
  } catch (err: any) {
    error.value = errorText(err)
  } finally {
    pending.value = { ...pending.value, [key]: false }
  }
}

async function claimFriendShare() {
  const code = resolveCode.value.trim()
  if (!accountId() || resolveBusy.value) return
  if (!code) {
    error.value = '请输入好友分享码'
    return
  }
  resolveBusy.value = true
  error.value = ''
  notice.value = ''
  try {
    const response = await api.post('/api/activities/share-reward/2026122204/resolve', { code }, { headers: headers() } as any)
    const result = unwrap(response)
    const detail = result?.result || {}
    const message = String(result?.message || detail.message || '已提交领取')
    resolveOutcome.value = {
      message,
      result: detail.result,
      host: detail.host || null,
      rewards: result?.rewards || [],
      daily: detail.daily || null,
      grantedScore: detail.grantedScore || 0,
    }
    notice.value = message
    resolveCode.value = ''
    if (result.activity) data.value = result.activity
    else await refresh()
    await loadLogs()
  } catch (err: any) {
    error.value = errorText(err)
  } finally {
    resolveBusy.value = false
  }
}

function selectAll(event: Event) {
  const el = event.target as HTMLInputElement | null
  el?.select()
}

async function copyText(value: string, key = '') {
  const text = String(value || '').trim()
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const el = document.createElement('textarea')
    el.value = text
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    try { document.execCommand('copy') } catch {}
    document.body.removeChild(el)
  }
  copiedCode.value = key || text
  notice.value = '分享码已复制，发给好友即可领取'
  window.setTimeout(() => {
    if (copiedCode.value === (key || text)) copiedCode.value = ''
  }, 1800)
}

async function loadLogs(tab = logsTab.value) {
  if (!accountId() || logsLoading.value) return
  logsTab.value = tab
  logsLoading.value = true
  try {
    const response = await api.post('/api/activities/share-reward/2026122204/logs', { tab }, { headers: headers() } as any)
    const result = unwrap(response)
    logs.value = result?.result?.logs || []
    logsLoaded.value = true
  } catch (err: any) {
    error.value = errorText(err)
  } finally {
    logsLoading.value = false
  }
}

function switchTab(tab: TabKey) {
  activeTab.value = tab
  if (tab === 'share' && !logsLoaded.value) void loadLogs()
}

function formatTime(sec: any) {
  const n = Number(sec || 0)
  if (!n) return ''
  const date = new Date(n < 1e12 ? n * 1000 : n)
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function milestoneStateText(state: number) {
  if (state === 3) return '已领取'
  if (state === 2) return '可领取'
  return '未达成'
}

function percent(value: number) {
  return `${(Number(value || 0) * 100).toFixed(value >= 0.01 ? 1 : 2)}%`
}

onMounted(refresh)
watch(currentAccountId, () => {
  data.value = null
  lastDraw.value = null
  logs.value = []
  logsLoaded.value = false
  logsTab.value = 0
  shareCode.value = ''
  resolveCode.value = ''
  resolveOutcome.value = null
  void refresh()
})
</script>

<template>
  <div class="activity-center winter-wish">
      <header class="wish-header">
        <button type="button" class="wish-header__back" aria-label="返回活动列表" @click="emit('back')">
          <span aria-hidden="true">‹</span>
          <span>活动</span>
        </button>
        <div class="wish-header__title">
          <strong>{{ data?.title || '雪乡围炉' }}</strong>
          <span v-if="remainingText()">{{ remainingText() }}</span>
        </div>
        <div class="wish-header__balance">
          <img :src="ticketIcon" alt="">
          <span>祈愿券</span>
          <strong>{{ wish?.ticketBalance ?? '--' }}</strong>
        </div>
        <button type="button" class="wish-header__refresh" :disabled="loading" aria-label="刷新" @click="refresh">
          <span aria-hidden="true" :class="{ 'is-spinning': loading }">↻</span>
        </button>
      </header>

      <div v-if="!currentAccountId" class="activity-state detail-state">
        <strong>请先选择账号</strong><span>活动数据按当前账号加载</span>
      </div>
      <div v-else-if="loading && !data" class="activity-state detail-state">
        <div class="activity-spinner" /><strong>正在加载雪乡围炉活动</strong>
      </div>
      <div v-else-if="data" class="wish-page">
        <section class="wish-scene">
          <img class="wish-scene__logo" src="/activity-assets/winter-wish/img_SkinLotteryCoreWinSure_title.png" alt="雪乡围炉">
          <img class="wish-scene__snow" src="/activity-assets/winter-wish/img_skinLottery_snow.png" alt="">
          <div class="wish-scene__wallet">
            <img :src="ticketIcon" alt="">
            <div>
              <span>祈愿券</span>
              <strong>{{ wish?.ticketBalance ?? 0 }}</strong>
            </div>
          </div>
          <p class="wish-scene__caption">炉火映雪夜，祈愿暖寒冬</p>
        </section>

        <nav class="wish-tabs" role="tablist">
          <button
            v-for="tab in tabs"
            :key="tab.key"
            type="button"
            :class="{ active: activeTab === tab.key }"
            @click="switchTab(tab.key)"
          >
            <span class="wish-tabs__icon">{{ tab.icon }}</span>{{ tab.label }}
          </button>
        </nav>

        <div v-if="error || notice" class="wish-banner" :class="{ success: notice && !error }" role="status">
          <span>{{ error || notice }}</span>
          <button v-if="error" type="button" :disabled="loading" @click="refresh">重试</button>
        </div>

        <main class="wish-content">
          <!-- 祈愿 -->
          <template v-if="activeTab === 'wish'">
            <section class="wish-panel wish-console">
              <div class="wish-ribbon">
                <span>雪乡祈愿</span>
              </div>
              <div class="wish-console__body">
                <div class="wish-stats">
                  <div class="wish-stat">
                    <span>每日祈愿</span>
                    <strong>{{ wish?.dailyWishCount ?? 0 }}<small>/{{ wish?.dailyLimit || '不限' }}</small></strong>
                  </div>
                  <div class="wish-stat">
                    <span>累计祈愿</span>
                    <strong>{{ wish?.totalWishCount ?? 0 }}</strong>
                  </div>
                  <div class="wish-stat">
                    <span>特殊祈愿进度</span>
                    <strong>{{ wish?.specialProgress ?? 0 }}<small>/10</small></strong>
                  </div>
                  <div class="wish-stat">
                    <span>我的祈愿券</span>
                    <strong><img :src="ticketIcon" alt="">{{ wish?.ticketBalance ?? 0 }}</strong>
                  </div>
                </div>

                <div class="special-progress">
                  <div class="special-progress__track">
                    <div class="special-progress__bar" :style="{ width: `${specialPercent}%` }" />
                    <img src="/activity-assets/winter-wish/icon_skinLottery_ticket.png" alt="">
                  </div>
                  <span>每累计祈愿 10 次，额外赠送 1 次特殊祈愿</span>
                </div>

                <div class="wish-actions">
                  <button
                    type="button"
                    class="wish-action wish-action--single"
                    :disabled="!!drawDisabledReason || pending.draw"
                    :title="drawDisabledReason"
                    @click="drawWish(1)"
                  >
                    <span class="wish-action__label">祈愿 1 次</span>
                    <span class="wish-action__sub">消耗祈愿券 ×10</span>
                  </button>
                  <button
                    type="button"
                    class="wish-action wish-action--ten"
                    :disabled="!!drawTenDisabledReason || pending.draw"
                    :title="drawTenDisabledReason"
                    @click="drawWish(10)"
                  >
                    <span class="wish-action__label">祈愿 10 次</span>
                    <span class="wish-action__sub">消耗祈愿券 ×100</span>
                  </button>
                </div>
                <p v-if="pending.draw" class="wish-pending">正在进行祈愿，请稍候…</p>
                <p v-else-if="drawDisabledReason" class="wish-reason">{{ drawDisabledReason }}</p>
                <p v-else class="wish-rule-tip">
                  单抽消耗 10 张祈愿券，十连消耗 100 张祈愿券；每累计祈愿 10 次额外赠送 1 次特殊祈愿。未使用的祈愿券活动结束后保留，可下期继续使用。
                </p>
              </div>
            </section>

            <section v-if="lastDraw" class="wish-panel wish-result">
              <div class="wish-result__head">
                <img src="/activity-assets/winter-wish/img_skinLottery_title.png" alt="恭喜获得">
              </div>
              <div class="reward-lines">
                <div v-for="(row, idx) in [...(lastDraw.normalRewards || []), ...(lastDraw.specialRewards || [])]" :key="idx" class="reward-line" :class="{ 'is-special': row.source === 2 }">
                  <span v-if="row.isNew" class="reward-new">新</span>
                  <span v-if="row.source === 2" class="reward-special">特殊祈愿</span>
                  <span class="reward-items">
                    <template v-for="(item, i) in row.items" :key="i">
                      <img v-if="item.image" :src="item.image" alt="">
                      {{ item.name }}×{{ item.count }}
                    </template>
                  </span>
                </div>
              </div>
            </section>

            <section v-if="wish?.ownedRewardNames?.length" class="wish-panel">
              <div class="wish-ribbon"><span>已拥有祈愿奖励</span></div>
              <div class="chip-list">
                <span v-for="row in wish.ownedRewardNames" :key="row.goodsId" class="chip">{{ row.name }}</span>
              </div>
            </section>

            <section class="wish-panel">
              <div class="wish-ribbon"><span>祈愿奖池</span></div>
              <div v-for="group in normalPoolGroups" :key="group.rarity" class="pool-group">
                <h4 class="pool-title" :class="rarityClass(group.rarity)">
                  <span class="pool-title__stars">{{ rarityStars(group.rarity) }}</span>
                  {{ group.rarity }} 星奖励
                </h4>
                <div class="reward-grid">
                  <div v-for="row in group.rows" :key="row.goodsId" class="reward-card" :class="rarityClass(row.rarity)">
                    <div class="reward-card__icon">
                      <img v-if="row.reward?.image" :src="row.reward.image" alt="">
                      <span v-else>{{ String(row.reward?.name || '?').slice(0, 1) }}</span>
                    </div>
                    <strong>{{ row.reward?.name || `物品 #${row.reward?.id}` }}</strong>
                    <span class="reward-card__count">×{{ row.reward?.count || 1 }}</span>
                    <small>{{ percent(row.probability) }}</small>
                  </div>
                </div>
              </div>
              <template v-if="specialPool.length">
                <h4 class="pool-title pool-title--special">✦ 特殊祈愿奖池（每累计 10 次额外赠送）</h4>
                <div class="reward-grid">
                  <div v-for="row in specialPool" :key="row.goodsId" class="reward-card special" :class="rarityClass(row.rarity)">
                    <div class="reward-card__icon">
                      <img v-if="row.reward?.image" :src="row.reward.image" alt="">
                      <span v-else>{{ String(row.reward?.name || '?').slice(0, 1) }}</span>
                    </div>
                    <strong>{{ row.reward?.name || `物品 #${row.reward?.id}` }}</strong>
                    <span class="reward-card__count">×{{ row.reward?.count || 1 }}</span>
                    <small>{{ percent(row.probability) }}</small>
                  </div>
                </div>
              </template>
            </section>

            <section v-if="randomDrop.length" class="wish-panel">
              <div class="wish-ribbon"><span>雪乡变异</span></div>
              <div v-for="row in randomDrop" :key="row.id" class="drop-row">
                <div class="drop-row__main">
                  <img v-if="row.gainItem?.image" :src="row.gainItem.image" alt="">
                  <div>
                    <strong>{{ row.gainItem?.name }} ×{{ row.gainItem?.count }}</strong>
                    <p>{{ row.desc }}</p>
                  </div>
                </div>
                <span class="drop-count">今日 {{ row.dropCount }}/{{ row.dailyLimit }}</span>
              </div>
            </section>
          </template>

          <!-- 兑换商店 -->
          <template v-else-if="activeTab === 'shop'">
            <section class="wish-panel shop-header">
              <div>
                <h3>雪乡兑换商店</h3>
                <p>使用祈愿获得的星尘兑换奖励；已拥有的奖励不可重复兑换。</p>
              </div>
              <div class="currency-pill">
                <img :src="stardustIcon" alt="">
                <span>星尘</span>
                <strong>{{ Number(wish?.stardustBalance ?? 0) }}</strong>
              </div>
            </section>

            <div class="shop-grid">
              <section v-for="goods in shop?.goods || []" :key="goods.id" class="wish-panel goods-card">
                <div class="goods-card__head">
                  <strong>{{ goods.name }}</strong>
                  <span v-if="goods.owned" class="goods-owned">已拥有</span>
                </div>
                <p v-if="goods.desc" class="goods-desc">{{ goods.desc }}</p>
                <div class="goods-items">
                  <div v-for="(item, idx) in goods.items" :key="idx" class="goods-item">
                    <div class="goods-item__icon">
                      <img v-if="item.image" :src="item.image" alt="">
                    </div>
                    <span>{{ item.name }} ×{{ item.count }}</span>
                  </div>
                </div>
                <div class="goods-costs">
                  <span v-for="(cost, idx) in goods.costs" :key="idx" class="cost-chip">
                    <img :src="cost.image || (String(cost.id) === '1055' ? stardustIcon : ticketIcon)" alt="">
                    {{ cost.name }} ×{{ cost.count }}
                  </span>
                </div>
                <p v-if="goods.bonusNeed > 0 && goods.bonusRewards?.length" class="bonus-tip">
                  每购买 {{ goods.bonusNeed }} 次，额外赠送 {{ goods.bonusRewards.map((r: any) => `${r.name}×${r.count}`).join('、') }}（{{ goods.bonusProgress }}/{{ goods.bonusNeed }}）
                </p>
                <div class="goods-footer">
                  <small v-if="goods.remaining != null">限购 {{ goods.purchasedCount }}/{{ goods.purchaseLimit }}</small>
                  <small v-else-if="goods.purchaseLimit >= 9999">不限购</small>
                  <button
                    type="button"
                    class="wish-btn"
                    :class="{ 'is-secondary': goods.exchangeable && goods.affordable && !pending[`exchange:${goods.id}`] }"
                    :disabled="!goods.exchangeable || !goods.affordable || pending[`exchange:${goods.id}`]"
                    :title="goods.blockedByOwnership ? '已拥有，不可重复兑换' : goods.limitReached ? '已达限购上限' : !goods.affordable ? '货币不足' : ''"
                    @click="exchangeGoods(goods)"
                  >
                    {{ pending[`exchange:${goods.id}`] ? '兑换中…' : goods.blockedByOwnership ? '已拥有' : goods.limitReached ? '已兑换' : '兑换' }}
                  </button>
                </div>
              </section>
            </div>
          </template>

          <!-- 有福同享 -->
          <template v-else-if="activeTab === 'share'">
            <section class="wish-panel">
              <div class="wish-ribbon"><span>有福同享</span></div>
              <div class="share-summary">
                <div class="share-stat">
                  <span>福气值</span>
                  <strong>{{ share?.score ?? 0 }}</strong>
                </div>
                <div class="share-stat">
                  <span>今日已领取</span>
                  <strong>{{ share?.claimedCount ?? 0 }}<small>/{{ share?.claimLimit ?? 0 }}</small></strong>
                </div>
                <div class="share-stat">
                  <span>礼包已领取</span>
                  <strong>{{ share?.poolClaimedCount ?? 0 }}<small>/{{ share?.poolClaimLimit ?? 0 }}</small></strong>
                </div>
              </div>
              <p class="wish-rule-tip">
                每购买 50 张祈愿券可获得 1 个有福同享礼包。分享给好友领取后，分享者获得 1 点福气值，好友随机获得 1～3 张祈愿券。单个礼包最多被 5 位好友领取，每人每日最多领取 3 次其他玩家的礼包。
              </p>
              <div class="wish-actions">
                <button
                  type="button"
                  class="wish-btn is-secondary"
                  :disabled="!!shareDisabledReason || pending['share:share']"
                  :title="shareDisabledReason"
                  @click="operateShare('share')"
                >
                  {{ pending['share:share'] ? '生成中…' : '分享有福同享礼包' }}
                </button>
                <button
                  type="button"
                  class="wish-btn"
                  :class="{ 'is-secondary': share?.canClaimMilestones && !pending['share:milestones'] }"
                  :disabled="!share?.canClaimMilestones || pending['share:milestones']"
                  @click="operateShare('milestones')"
                >
                  领取福气值奖励
                </button>
              </div>
              <p v-if="shareDisabledReason" class="wish-reason">{{ shareDisabledReason }}</p>
              <div v-if="shareCode" class="share-code-box">
                <div class="share-code-box__label">
                  <span>我的分享码</span>
                  <small>好友在「有福同享」输入此码即可领取</small>
                </div>
                <div class="share-code-box__row">
                  <input class="share-code-input" readonly :value="shareCode" @focus="selectAll" />
                  <button type="button" class="wish-btn is-secondary share-copy-btn" @click="copyText(shareCode, 'mine')">
                    {{ copiedCode === 'mine' ? '已复制' : '复制' }}
                  </button>
                </div>
              </div>
            </section>

            <section class="wish-panel">
              <div class="wish-ribbon"><span>领取好友分享的礼包</span></div>
              <p class="wish-rule-tip">
                粘贴好友的分享码即可领取同享礼包，每人每日最多领取 {{ share?.claimLimit ?? 3 }} 次。
              </p>
              <div class="share-claim-row">
                <input
                  v-model="resolveCode"
                  class="share-code-input"
                  type="text"
                  placeholder="输入好友分享码"
                  autocomplete="off"
                  spellcheck="false"
                  @keydown.enter.prevent="claimFriendShare"
                >
                <button
                  type="button"
                  class="wish-btn share-claim-btn"
                  :disabled="resolveBusy || !resolveCode.trim() || share?.canResolve === false"
                  @click="claimFriendShare"
                >
                  {{ resolveBusy ? '领取中…' : '领取好友礼包' }}
                </button>
              </div>
              <div v-if="share?.canResolve === false" class="share-limit-tip">
                今日领取次数已达上限（{{ share?.claimedCount ?? 0 }}/{{ share?.claimLimit ?? 0 }}）
              </div>
              <div
                v-if="resolveOutcome"
                class="share-result"
                :class="{
                  'is-success': resolveOutcome.result === 2,
                  'is-warn': resolveOutcome.result === 3 || resolveOutcome.result === 4,
                  'is-normal': resolveOutcome.result === 1 || resolveOutcome.result === 5,
                }"
              >
                <div class="share-result__head">
                  <span>{{ resolveOutcome.message }}</span>
                  <small v-if="resolveOutcome.host?.name">来自 {{ resolveOutcome.host.name }}</small>
                </div>
                <div v-if="(resolveOutcome.rewards || []).length" class="share-result__rewards">
                  <span v-for="(item, idx) in resolveOutcome.rewards" :key="idx" class="share-result__reward">
                    <img v-if="item.image" :src="item.image" alt="">
                    {{ item.name }}×{{ item.count }}
                  </span>
                </div>
                <div class="share-result__foot">
                  今日我已领取 {{ resolveOutcome.daily?.claimedCount ?? share?.claimedCount ?? 0 }}/{{ resolveOutcome.daily?.claimLimit ?? share?.claimLimit ?? 0 }}
                </div>
              </div>
            </section>

            <section class="wish-panel">
              <div class="wish-ribbon"><span>福气值奖励</span></div>
              <div class="milestone-grid">
                <div v-for="row in share?.milestones || []" :key="row.id" class="milestone-card" :class="{ claimed: row.state === 3, claimable: row.state === 2 }">
                  <span class="milestone-threshold">福气值 {{ row.threshold }}</span>
                  <div class="milestone-rewards">
                    <span v-for="(reward, idx) in row.rewards" :key="idx">
                      <img v-if="reward.image" :src="reward.image" alt="">
                      {{ reward.name }}×{{ reward.count }}
                    </span>
                  </div>
                  <small>{{ milestoneStateText(row.state) }}</small>
                </div>
              </div>
            </section>

            <section class="wish-panel">
              <div class="logs-head">
                <h3>领取日志</h3>
                <div class="logs-tabs">
                  <button type="button" :class="{ active: logsTab === 0 }" @click="loadLogs(0)">我领取的</button>
                  <button type="button" :class="{ active: logsTab === 1 }" @click="loadLogs(1)">我分享的</button>
                </div>
              </div>
              <p class="logs-limit">今日我已领取 {{ share?.claimedCount ?? 0 }}/{{ share?.claimLimit ?? 0 }}</p>
              <p v-if="logsLoading" class="logs-empty">加载中…</p>
              <p v-else-if="!logs.length" class="logs-empty">暂无领取记录</p>
              <ul v-else class="logs-list">
                <li v-for="row in logs" :key="row.seq">
                  <span class="logs-actor">{{ row.actor?.name || '玩家' }}</span>
                  <span class="logs-kind">{{ logsTab === 0 ? '我领取了礼包' : '好友领取了我的礼包' }}</span>
                  <span v-if="row.score" class="logs-score">福气值 +{{ row.score }}</span>
                  <button
                    v-if="logsTab === 1 && row.shareCode"
                    type="button"
                    class="logs-copy"
                    @click="copyText(row.shareCode, `log:${row.seq}`)"
                  >
                    {{ copiedCode === `log:${row.seq}` ? '已复制' : '复制分享码' }}
                  </button>
                  <time>{{ formatTime(row.created_at) }}</time>
                </li>
              </ul>
            </section>
          </template>

          <!-- 规则 -->
          <template v-else>
            <section class="wish-panel">
              <div class="wish-ribbon"><span>雪乡围炉活动规则</span></div>
              <ul class="rule-list">
                <li v-for="(line, idx) in data.rules || []" :key="idx">{{ line }}</li>
              </ul>
              <p v-if="!(data.rules || []).length" class="logs-empty">暂无活动规则文本</p>
            </section>
          </template>
        </main>
      </div>
      <div v-else class="activity-state detail-state">
        <strong>活动数据加载失败</strong><span>{{ error || '请稍后重试' }}</span>
        <button type="button" class="wish-btn" @click="refresh">重试</button>
      </div>
    </div>
</template>

<style scoped>
.winter-wish {
  position: relative;
  height: 100%;
  min-height: 680px;
  overflow: hidden;
  border-radius: 16px;
  color: #4a3424;
  background:
    radial-gradient(circle at 12% 84%, rgba(181, 205, 255, 0.45), transparent 42%),
    radial-gradient(circle at 88% 68%, rgba(186, 164, 255, 0.32), transparent 40%),
    linear-gradient(180deg, #eef3fb 0%, #f7f4ee 46%, #f2ecdf 100%);
}
.wish-header {
  position: relative;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: 12px;
  height: 72px;
  padding: 0 18px;
  box-sizing: border-box;
  color: #f8fbff;
  background: linear-gradient(180deg, rgba(19, 35, 74, 0.96), rgba(30, 52, 96, 0.84));
  box-shadow: 0 4px 16px rgba(18, 32, 68, 0.18);
}
.wish-header__back,
.wish-header__refresh {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  height: 36px;
  padding: 0 12px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 999px;
  color: #fff;
  background: rgba(255, 255, 255, 0.12);
  cursor: pointer;
  font-size: 13px;
}
.wish-header__back span:first-child { font-size: 24px; line-height: 1; }
.wish-header__refresh { width: 36px; padding: 0; font-size: 20px; }
.wish-header__refresh .is-spinning { display: inline-block; animation: wishSpin 0.9s linear infinite; }
.wish-header__title {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}
.wish-header__title strong {
  overflow: hidden;
  font-size: 18px;
  line-height: 1.2;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.wish-header__title span { font-size: 11px; opacity: 0.78; }
.wish-header__balance {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px 5px 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.16);
  font-size: 12px;
  white-space: nowrap;
}
.wish-header__balance img { width: 25px; height: 25px; }
.wish-header__balance strong { font-size: 15px; }
.activity-state {
  position: absolute;
  inset: 72px 0 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: #6c5a4c;
  font-size: 14px;
}
.activity-state strong { color: #3d2b1f; font-size: 16px; }
.activity-spinner {
  width: 28px;
  height: 28px;
  border: 3px solid rgba(90, 70, 50, 0.16);
  border-top-color: #6d7ea8;
  border-radius: 50%;
  animation: wishSpin 0.9s linear infinite;
}
@keyframes wishSpin { to { transform: rotate(360deg); } }
.wish-page {
  position: absolute;
  inset: 72px 0 0;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 16px 22px 28px;
  box-sizing: border-box;
  scrollbar-width: thin;
  scrollbar-color: rgba(150, 111, 67, 0.35) transparent;
}
.wish-scene {
  position: relative;
  min-height: 190px;
  overflow: hidden;
  border-radius: 20px;
  border: 1px solid rgba(255, 255, 255, 0.65);
  background:
    linear-gradient(90deg, rgba(17, 32, 69, 0.78) 0%, rgba(27, 49, 91, 0.42) 38%, rgba(27, 49, 91, 0.05) 70%),
    url('/activity-assets/winter-wish/img_skinLotteryDraw_bg.png') center 72% / cover no-repeat;
  box-shadow: 0 10px 28px rgba(42, 61, 110, 0.22);
}
.wish-scene__logo {
  position: absolute;
  left: 26px;
  top: 50%;
  width: clamp(190px, 28%, 280px);
  transform: translateY(-68%);
  filter: drop-shadow(0 6px 12px rgba(13, 27, 59, 0.45));
  pointer-events: none;
}
.wish-scene__caption {
  position: absolute;
  left: 30px;
  bottom: 24px;
  margin: 0;
  color: rgba(255, 247, 232, 0.92);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 2px;
  text-shadow: 0 2px 6px rgba(15, 27, 58, 0.6);
}
.wish-scene__snow {
  position: absolute;
  right: 12%;
  top: 16px;
  width: 44px;
  opacity: 0.75;
  filter: drop-shadow(0 0 10px rgba(255, 255, 255, 0.8));
  animation: snowFloat 5s ease-in-out infinite;
  pointer-events: none;
}
.wish-scene__wallet {
  position: absolute;
  right: 20px;
  top: 18px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 14px 7px 9px;
  border: 1px solid rgba(255, 255, 255, 0.55);
  border-radius: 999px;
  background: rgba(255, 251, 242, 0.88);
  box-shadow: 0 4px 14px rgba(20, 36, 82, 0.22);
  backdrop-filter: blur(8px);
}
.wish-scene__wallet img {
  width: 34px;
  height: 34px;
  object-fit: contain;
}
.wish-scene__wallet div {
  display: flex;
  flex-direction: column;
  line-height: 1.15;
}
.wish-scene__wallet span {
  color: #8b6a4a;
  font-size: 11px;
}
.wish-scene__wallet strong {
  color: #6e4319;
  font-size: 17px;
  font-variant-numeric: tabular-nums;
}
.wish-tabs {
  display: flex;
  gap: 8px;
  margin: 16px 0 14px;
  padding: 6px;
  border: 1px solid rgba(191, 155, 112, 0.32);
  border-radius: 16px;
  background: rgba(255, 252, 245, 0.82);
  box-shadow: 0 4px 14px rgba(105, 82, 51, 0.08);
  backdrop-filter: blur(10px);
}
.wish-tabs button {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 38px;
  padding: 6px 12px;
  border: 0;
  border-radius: 11px;
  color: #8a6b4c;
  background: transparent;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  transition: background 0.18s ease, color 0.18s ease, box-shadow 0.18s ease;
}
.wish-tabs button:hover {
  color: #5f3b17;
  background: rgba(245, 230, 205, 0.55);
}
.wish-tabs button.active {
  color: #fff;
  background: linear-gradient(135deg, #f0a43c, #e27b2a);
  box-shadow: 0 4px 12px rgba(214, 116, 34, 0.34);
}
.wish-tabs__icon {
  font-size: 13px;
  line-height: 1;
}
.wish-banner {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  padding: 9px 14px;
  border: 1px solid rgba(201, 86, 66, 0.28);
  border-radius: 12px;
  color: #b5452d;
  background: #fff0eb;
  font-size: 12px;
}
.wish-banner.success {
  border-color: rgba(84, 144, 86, 0.3);
  color: #3f7a46;
  background: #eef8ec;
}
.wish-banner button {
  flex: none;
  padding: 3px 10px;
  border: 1px solid currentColor;
  border-radius: 8px;
  color: inherit;
  background: transparent;
  cursor: pointer;
}
.wish-content {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.wish-panel {
  position: relative;
  padding: 18px 18px 16px;
  border: 1px solid rgba(201, 167, 120, 0.55);
  border-radius: 18px;
  background:
    linear-gradient(180deg, rgba(255, 252, 244, 0.98), rgba(252, 244, 229, 0.96));
  box-shadow:
    0 6px 18px rgba(112, 82, 46, 0.1),
    inset 0 1px rgba(255, 255, 255, 0.9);
}
.wish-panel h3 {
  margin: 0 0 8px;
  color: #5c3716;
  font-size: 16px;
}
.wish-ribbon {
  display: inline-flex;
  align-items: center;
  min-width: 120px;
  height: 34px;
  margin: -2px 0 12px;
  padding: 0 28px;
  background: url('/activity-assets/winter-wish/img_skinLottery_titleBg.png') center / 100% 100% no-repeat;
  color: #fff9eb;
  font-size: 14px;
  font-weight: 800;
  letter-spacing: 1px;
  text-shadow: 0 1px 2px rgba(102, 52, 10, 0.55);
}
.wish-console__body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.wish-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.wish-stat {
  padding: 11px 12px;
  border: 1px solid rgba(188, 200, 238, 0.7);
  border-radius: 13px;
  background: url('/activity-assets/winter-wish/img_skinLotteryDraw_bg1.png') center / 100% 100% no-repeat;
  color: #3f4675;
  text-align: center;
}
.wish-stat span {
  display: block;
  color: #666d9c;
  font-size: 11px;
}
.wish-stat strong {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  margin-top: 4px;
  font-size: 21px;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}
.wish-stat strong img {
  width: 24px;
  height: 24px;
  object-fit: contain;
}
.wish-stat small {
  color: #7178a5;
  font-size: 11px;
  font-weight: 600;
}
.special-progress {
  display: flex;
  align-items: center;
  gap: 12px;
  color: #8a6b4c;
  font-size: 12px;
}
.special-progress__track {
  position: relative;
  flex: 1;
  height: 12px;
  border-radius: 999px;
  background: #eadfcd;
  box-shadow: inset 0 1px 3px rgba(108, 75, 34, 0.22);
}
.special-progress__bar {
  height: 100%;
  min-width: 0;
  border-radius: inherit;
  background: linear-gradient(90deg, #7f8ff5, #b79cf3 55%, #f2b8e0);
  transition: width 0.35s ease;
}
.special-progress__track img {
  position: absolute;
  right: -8px;
  top: 50%;
  width: 26px;
  height: 26px;
  transform: translateY(-50%);
  object-fit: contain;
  filter: drop-shadow(0 2px 3px rgba(80, 51, 16, 0.28));
}
.wish-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.wish-action {
  min-width: 168px;
  height: 54px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  padding: 0 26px;
  border: 0;
  background: url('/activity-assets/winter-wish/img_skinLottery_btn0.png') center / 100% 100% no-repeat;
  color: #fffdf4;
  cursor: pointer;
  transition: transform 0.15s ease, filter 0.15s ease;
  filter: drop-shadow(0 4px 6px rgba(125, 71, 18, 0.25));
}
.wish-action--ten {
  background-image: url('/activity-assets/winter-wish/img_skinLottery_btn1.png');
  filter: drop-shadow(0 4px 6px rgba(69, 110, 46, 0.25));
}
.wish-action:hover:not(:disabled) {
  transform: translateY(-1px);
  filter: brightness(1.04) drop-shadow(0 5px 8px rgba(125, 71, 18, 0.3));
}
.wish-action:disabled {
  background-image: url('/activity-assets/winter-wish/img_skinLottery_btn3.png');
  filter: grayscale(0.2);
  cursor: not-allowed;
}
.wish-action__label {
  font-size: 16px;
  font-weight: 800;
  line-height: 1.1;
  text-shadow: 0 1px 2px rgba(94, 50, 7, 0.55);
}
.wish-action__sub {
  font-size: 10px;
  opacity: 0.95;
  text-shadow: 0 1px 2px rgba(94, 50, 7, 0.45);
}
.wish-pending, .wish-reason {
  margin: 0;
  color: #9b7448;
  font-size: 12px;
}
.wish-rule-tip {
  margin: 0;
  color: #937757;
  font-size: 12px;
  line-height: 1.7;
}
.wish-result {
  padding: 22px 26px 20px;
  background: url('/activity-assets/winter-wish/img_skinLottery_bg1.png') center / 100% 100% no-repeat;
  border-color: transparent;
  box-shadow: 0 8px 20px rgba(92, 71, 47, 0.14);
}
.wish-result__head {
  display: flex;
  justify-content: center;
  margin-bottom: 8px;
}
.wish-result__head img {
  height: 34px;
  object-fit: contain;
}
.reward-lines {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.reward-line {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 10px;
  color: #5a3d20;
  background: rgba(255, 255, 255, 0.55);
  font-size: 13px;
  font-weight: 600;
}
.reward-line.is-special {
  background: linear-gradient(90deg, rgba(214, 189, 255, 0.42), rgba(255, 236, 198, 0.62));
  box-shadow: inset 0 0 0 1px rgba(173, 137, 245, 0.4);
}
.reward-line img {
  width: 32px;
  height: 32px;
  object-fit: contain;
  vertical-align: middle;
}
.reward-new, .reward-special {
  padding: 1px 7px;
  border-radius: 999px;
  color: #fff;
  background: #e06e3f;
  font-size: 10px;
  font-weight: 700;
}
.reward-special {
  background: linear-gradient(135deg, #8d6ee8, #b983d8);
}
.chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}
.chip {
  padding: 4px 11px;
  border: 1px solid rgba(224, 164, 95, 0.45);
  border-radius: 999px;
  color: #8a4d16;
  background: #fff3dc;
  font-size: 12px;
  font-weight: 600;
}
.pool-group + .pool-group {
  margin-top: 12px;
}
.pool-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 8px;
  color: #7d5a37;
  font-size: 12px;
  font-weight: 700;
}
.pool-title__stars {
  color: #d6973e;
  font-size: 11px;
  letter-spacing: 1px;
}
.pool-title--special {
  margin-top: 16px;
  color: #7a5bbf;
}
.reward-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(126px, 1fr));
  gap: 9px;
}
.reward-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 11px 7px 9px;
  border: 1px solid #e9d6bb;
  border-radius: 12px;
  background: linear-gradient(180deg, #ffffff 0%, #fff8eb 100%);
  text-align: center;
  overflow: hidden;
}
.reward-card::before {
  content: '';
  position: absolute;
  inset: 0;
  opacity: 0.35;
  background: url('/activity-assets/winter-wish/img_skinLottery_itemLight.png') center top / 100% auto no-repeat;
  pointer-events: none;
}
.reward-card.rarity-5 { border-color: #e8a3a0; }
.reward-card.rarity-4 { border-color: #e9c979; }
.reward-card.rarity-3 { border-color: #bfb5ea; }
.reward-card.special {
  border-color: #c5a1ef;
  background: linear-gradient(180deg, #fbf6ff 0%, #f5ecff 100%);
}
.reward-card__icon {
  position: relative;
  width: 58px;
  height: 58px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 14px;
  background: radial-gradient(circle, rgba(255, 225, 168, 0.55), rgba(255, 246, 228, 0.2) 70%);
  color: #b78649;
  font-size: 20px;
  font-weight: 800;
}
.reward-card.rarity-3 .reward-card__icon { background: radial-gradient(circle, rgba(206, 190, 255, 0.5), rgba(247, 243, 255, 0.15) 70%); }
.reward-card.rarity-5 .reward-card__icon { background: radial-gradient(circle, rgba(255, 171, 154, 0.52), rgba(255, 241, 236, 0.15) 70%); }
.reward-card__icon img {
  width: 54px;
  height: 54px;
  object-fit: contain;
  position: relative;
  z-index: 1;
}
.reward-card strong {
  position: relative;
  z-index: 1;
  color: #5c3a19;
  font-size: 12px;
  line-height: 1.3;
}
.reward-card__count {
  position: relative;
  z-index: 1;
  color: #9a7a58;
  font-size: 11px;
}
.reward-card small {
  position: relative;
  z-index: 1;
  padding: 1px 8px;
  border-radius: 999px;
  color: #a26a24;
  background: rgba(255, 228, 181, 0.62);
  font-size: 10px;
  font-weight: 700;
}
.drop-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-top: 1px dashed rgba(196, 163, 120, 0.45);
  font-size: 12px;
}
.drop-row:first-of-type { border-top: 0; padding-top: 0; }
.drop-row__main {
  display: flex;
  align-items: center;
  gap: 10px;
}
.drop-row__main img {
  width: 42px;
  height: 42px;
  object-fit: contain;
}
.drop-row__main strong { color: #5c3a19; }
.drop-row__main p { margin: 3px 0 0; color: #937757; }
.drop-count {
  flex: none;
  padding: 3px 10px;
  border-radius: 999px;
  color: #6d4b8f;
  background: #f0e8ff;
  font-weight: 700;
}
.shop-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.shop-header h3 { margin-bottom: 4px; }
.shop-header p { margin: 0; color: #917556; font-size: 12px; }
.currency-pill {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px 6px 8px;
  border: 1px solid rgba(168, 147, 232, 0.45);
  border-radius: 999px;
  color: #5e479b;
  background: #f5f0ff;
  font-size: 12px;
  font-weight: 600;
}
.currency-pill img {
  width: 26px;
  height: 26px;
  object-fit: contain;
}
.currency-pill strong {
  font-size: 15px;
  font-variant-numeric: tabular-nums;
}
.shop-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(258px, 1fr));
  gap: 12px;
}
.goods-card {
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin: 0;
}
.goods-card__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  color: #5c3716;
  font-size: 15px;
}
.goods-owned {
  padding: 1px 8px;
  border-radius: 999px;
  color: #8a6b4c;
  background: #f1e6d5;
  font-size: 10px;
  font-weight: 600;
}
.goods-desc {
  margin: 0;
  color: #937757;
  font-size: 12px;
  line-height: 1.55;
}
.goods-items {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.goods-item {
  display: flex;
  align-items: center;
  gap: 7px;
  color: #5c3a19;
  font-size: 12px;
  font-weight: 700;
}
.goods-item__icon {
  width: 48px;
  height: 48px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 12px;
  background: radial-gradient(circle, #fff0d5, #fff9ee 72%);
  border: 1px solid #efdfc6;
}
.goods-item__icon img {
  width: 42px;
  height: 42px;
  object-fit: contain;
}
.goods-costs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.cost-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px 3px 5px;
  border-radius: 999px;
  color: #6c4c97;
  background: #f3ecff;
  font-size: 11px;
  font-weight: 600;
}
.cost-chip img {
  width: 20px;
  height: 20px;
  object-fit: contain;
}
.bonus-tip {
  margin: 0;
  color: #b06a20;
  font-size: 11px;
  line-height: 1.55;
}
.goods-footer {
  margin-top: auto;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.goods-footer small {
  color: #987d60;
  font-size: 11px;
}
.wish-btn {
  min-width: 104px;
  min-height: 38px;
  padding: 8px 20px;
  border: 0;
  background: url('/activity-assets/winter-wish/img_skinLottery_btn0.png') center / 100% 100% no-repeat;
  color: #fffdf4;
  font-size: 13px;
  font-weight: 800;
  text-shadow: 0 1px 2px rgba(94, 50, 7, 0.5);
  cursor: pointer;
  filter: drop-shadow(0 3px 5px rgba(125, 71, 18, 0.22));
  transition: transform 0.15s ease, filter 0.15s ease;
}
.wish-btn.is-secondary {
  background-image: url('/activity-assets/winter-wish/img_skinLottery_btn1.png');
}
.wish-btn:hover:not(:disabled) {
  transform: translateY(-1px);
  filter: brightness(1.04) drop-shadow(0 4px 6px rgba(125, 71, 18, 0.28));
}
.wish-btn:disabled {
  background-image: url('/activity-assets/winter-wish/img_skinLottery_btn3.png');
  color: #f7f2e8;
  text-shadow: none;
  cursor: not-allowed;
}
.share-summary {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 12px;
}
.share-stat {
  padding: 12px 10px;
  border: 1px solid rgba(188, 200, 238, 0.7);
  border-radius: 14px;
  background: url('/activity-assets/winter-wish/img_skinLotteryDraw_bg1.png') center / 100% 100% no-repeat;
  color: #3f4675;
  text-align: center;
}
.share-stat span { display: block; color: #666d9c; font-size: 11px; }
.share-stat strong { display: block; margin-top: 4px; font-size: 21px; line-height: 1.2; }
.share-stat small { color: #7178a5; font-size: 11px; }
.share-code-box {
  margin-top: 12px;
  padding: 11px 12px;
  border: 1px solid #e8d4b6;
  border-radius: 12px;
  background: #fffaf0;
}
.share-code-box__label {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  color: #5c3a19;
  font-size: 12px;
  font-weight: 800;
}
.share-code-box__label small { color: #9b7e5e; font-size: 11px; font-weight: 500; }
.share-code-box__row { display: flex; align-items: stretch; gap: 8px; }
.share-code-input {
  flex: 1;
  min-width: 0;
  min-height: 38px;
  padding: 8px 11px;
  border: 1px solid #e3cfb1;
  border-radius: 10px;
  background: #fffdf8;
  color: #5c3a19;
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  box-sizing: border-box;
  outline: none;
}
.share-code-input:focus { border-color: #e59a42; box-shadow: 0 0 0 2px rgba(240, 164, 60, 0.16); }
.share-copy-btn { min-width: 74px; padding-left: 14px; padding-right: 14px; }
.share-claim-row { display: flex; align-items: stretch; gap: 8px; }
.share-claim-row .share-code-input { flex: 1 1 240px; }
.share-claim-btn { flex: 0 0 auto; }
.share-limit-tip { margin-top: 8px; color: #a76a24; font-size: 11px; font-weight: 700; }
.share-result {
  margin-top: 10px;
  padding: 10px 12px;
  border: 1px solid #e8d4b6;
  border-radius: 12px;
  background: #fffaf0;
  color: #5c3a19;
  font-size: 12px;
}
.share-result.is-success {
  border-color: #86bf8b;
  background: linear-gradient(180deg, #f3fbf1, #e7f5e6);
  box-shadow: 0 0 0 2px rgba(126, 190, 134, 0.14);
}
.share-result.is-warn { border-color: #e5b16a; background: #fff5e2; }
.share-result.is-normal { border-color: #cdbfe8; background: #f7f3ff; }
.share-result__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-weight: 800;
}
.share-result__head small { color: #9b7e5e; font-size: 11px; font-weight: 500; }
.share-result__rewards { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.share-result__reward {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.72);
  border: 1px solid rgba(214, 187, 148, 0.55);
  font-size: 11px;
  font-weight: 700;
}
.share-result__reward img { width: 20px; height: 20px; object-fit: contain; }
.share-result__foot { margin-top: 8px; color: #937757; font-size: 11px; }
.logs-copy {
  padding: 3px 8px;
  border: 1px solid #e3cfb1;
  border-radius: 999px;
  background: #fff9ee;
  color: #8e4f12;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.logs-copy:hover { border-color: #e59a42; background: #ffe9c7; }
.milestone-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 10px;
}
.milestone-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 11px;
  border: 1px solid #e8d4b6;
  border-radius: 12px;
  background: #fffaf0;
  color: #5c3a19;
  font-size: 12px;
}
.milestone-card.claimable {
  border-color: #e29a45;
  box-shadow: 0 0 0 2px rgba(240, 164, 60, 0.16);
}
.milestone-card.claimed { opacity: 0.62; }
.milestone-threshold { font-weight: 800; }
.milestone-rewards { display: flex; flex-wrap: wrap; gap: 6px; }
.milestone-rewards span { display: inline-flex; align-items: center; gap: 3px; font-size: 11px; }
.milestone-rewards img { width: 22px; height: 22px; object-fit: contain; }
.milestone-card small { color: #b06a20; font-size: 11px; font-weight: 700; }
.logs-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}
.logs-head h3 { margin: 0; }
.logs-tabs { display: flex; gap: 5px; }
.logs-tabs button {
  padding: 5px 12px;
  border: 1px solid #e3cfb1;
  border-radius: 999px;
  color: #917353;
  background: #fff9ee;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.logs-tabs button.active {
  border-color: #e59a42;
  color: #8e4f12;
  background: #ffe9c7;
}
.logs-limit { margin: 6px 0 10px; color: #937757; font-size: 12px; }
.logs-empty { padding: 16px 0; color: #a58b6d; font-size: 12px; text-align: center; }
.logs-list { margin: 0; padding: 0; list-style: none; }
.logs-list li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 0;
  border-top: 1px dashed rgba(196, 163, 120, 0.45);
  color: #5c3a19;
  font-size: 12px;
}
.logs-actor { font-weight: 800; }
.logs-kind { color: #937757; }
.logs-score { color: #5e479b; font-weight: 700; }
.logs-list time { margin-left: auto; color: #a58b6d; font-size: 11px; }
.rule-list { margin: 0; padding-left: 20px; color: #5c3a19; font-size: 13px; line-height: 1.9; }
.rule-list li::marker { color: #d9903f; }
@keyframes snowFloat {
  0%, 100% { transform: translateY(0) rotate(0deg); }
  50% { transform: translateY(6px) rotate(8deg); }
}
@media (max-width: 900px) {
  .wish-header { height: 64px; gap: 8px; padding: 0 12px; }
  .wish-header__title strong { font-size: 16px; }
  .wish-header__balance span { display: none; }
  .activity-state { inset: 64px 0 0; }
  .wish-page {
    inset: 64px 0 0;
    padding: 12px 12px 22px;
  }
  .wish-scene { min-height: 148px; border-radius: 16px; }
  .wish-scene__logo { left: 18px; width: clamp(150px, 40%, 210px); }
  .wish-scene__caption { left: 20px; bottom: 16px; font-size: 11px; }
  .wish-scene__wallet { right: 12px; top: 12px; padding: 5px 10px 5px 7px; }
  .wish-scene__wallet img { width: 28px; height: 28px; }
  .wish-scene__wallet strong { font-size: 15px; }
  .wish-tabs { margin: 12px 0 10px; gap: 4px; padding: 5px; border-radius: 14px; }
  .wish-tabs button { min-height: 34px; padding: 5px 6px; font-size: 12px; }
  .wish-tabs__icon { display: none; }
  .wish-panel { padding: 14px 12px; border-radius: 15px; }
  .wish-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .wish-stat strong { font-size: 18px; }
  .special-progress { flex-direction: column; align-items: stretch; gap: 8px; }
  .special-progress__track { padding-right: 12px; box-sizing: border-box; }
  .wish-action { flex: 1; min-width: 140px; padding: 0 14px; }
  .reward-grid { grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 7px; }
  .reward-card__icon { width: 48px; height: 48px; }
  .reward-card__icon img { width: 44px; height: 44px; }
  .share-summary { gap: 7px; }
  .share-stat strong { font-size: 18px; }
  .share-code-box__label { flex-direction: column; align-items: flex-start; gap: 2px; }
  .share-claim-row { flex-direction: column; }
  .share-claim-row .share-code-input { flex: 1 1 auto; width: 100%; }
  .share-claim-btn, .share-copy-btn { width: 100%; }
  .shop-header { flex-direction: column; align-items: flex-start; }
  .shop-grid { grid-template-columns: 1fr; }
  .wish-result { padding: 16px 16px 14px; }
}
</style>