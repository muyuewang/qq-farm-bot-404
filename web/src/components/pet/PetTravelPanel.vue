<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import { ChuanshuMapTab, ChuanshuMemoryTab, ChuanshuTripTab } from '@/components/activity/gameplays/chuanshu'
import SegmentedTabs from '@/components/ui/SegmentedTabs.vue'
import { useAccountStore } from '@/stores/account'
import { useCollectionsStore } from '@/stores/collections'
import { useToastStore } from '@/stores/toast'
import { useTravelStore } from '@/stores/travel'

/**
 * 「宠物 → 宠物旅行」面板：宠物旅行是长期玩法，故从活动页独立出来常驻。
 * 只保留 trip / map / memory 三个 tab，川蜀纪行(pass) 仍留在活动中心。
 */

type TravelTab = 'trip' | 'map' | 'memory' | 'coop' | 'diary'

const accountStore = useAccountStore()
const travelStore = useTravelStore()
const collectionsStore = useCollectionsStore()
const toast = useToastStore()
const { currentAccountId } = storeToRefs(accountStore)
const { activity, loading, error, featureLocked, pending } = storeToRefs(travelStore)
const { snapshot: collectionSnapshot, acting: collectionActing } = storeToRefs(collectionsStore)

/** 接受邀请后待出发的同游伙伴：服务端没有独立的「接受」接口，出发时把 uid + 邀请码 + 行程序号（邀请里的 state）一起带上即可。 */
const companion = ref<{ uid: string, inviteCode: string, nickname: string, companionTripNumber?: number } | null>(null)

const TABS: Array<{ key: TravelTab, label: string }> = [
  { key: 'trip', label: '宠物旅行' },
  { key: 'coop', label: '同游' },
  { key: 'map', label: '游历地图' },
  { key: 'memory', label: '旅行纪念' },
  { key: 'diary', label: '游历日记' },
]

const activeTab = ref<TravelTab>('trip')
const tabOptions = TABS.map(tab => ({ value: tab.key, label: tab.label }))

function accountId() {
  return String(currentAccountId.value || '')
}

/** 旅行中「自己」的那张头像：账号资料里的头像与昵称 */
const selfAvatar = computed(() => String(accountStore.currentAccount?.avatar || ''))
const selfName = computed(() => String(accountStore.currentAccount?.nick || accountStore.currentAccount?.name || '我'))

const pendingMap = computed<Record<string, boolean>>(() => pending.value ?? {})

/** memory 分区（地图 / 纪念 / 日记）按需串行加载；同一时刻只保留一个在途请求。 */
let memoryRequest: Promise<unknown> | null = null

async function loadMemorySection(id: string) {
  if (!id || featureLocked.value)
    return false
  if (memoryRequest)
    return memoryRequest
  const task = (async () => {
    // trip 首屏还没回来时直接切到 memory tab：先等 trip 建好骨架，再补 memory 分区。
    if (!activity.value || travelStore.loadedAccountId !== id)
      await travelStore.load(id, true)
    if (featureLocked.value)
      return false
    const ok = await travelStore.loadSection(id, 'memory')
    // 后端 memory 分区本身已读藏品；此处等它完成后再刷新藏品 store 的实时快照
    // （与 upgrade/display 所需的升星材料），两个 GetCollections 串行而非并发。
    // 切号后旧账号的这一轮结果不得写入新账号的 collections store。
    if (ok && accountId() === id && travelStore.loadedAccountId === id)
      await collectionsStore.fetchSnapshot(id)
    return ok
  })().finally(() => {
    // 只清理自己这一轮：切号后可能有新的 memoryRequest 在跑，不能被旧任务的 finally 清掉。
    if (memoryRequest === task)
      memoryRequest = null
  })
  memoryRequest = task
  return task
}

async function refresh() {
  const id = accountId()
  if (!id)
    return
  const ok = await travelStore.load(id, true)
  if (ok && !featureLocked.value && (activeTab.value === 'map' || activeTab.value === 'memory' || activeTab.value === 'diary'))
    await loadMemorySection(id)
}

refresh()

watch(currentAccountId, (nextId) => {
  companion.value = null
  activeTab.value = 'trip'
  memoryRequest = null
  // 切换账号时同步清空上一账号的页面快照，再为新账号发起全量初始化
  void travelStore.load(String(nextId || ''), true)
  collectionsStore.clearCollectionsData()
}, { flush: 'sync' })

/**
 * 文创藏品（蜀不胜数系列）的真实状态来自 CollectionService.GetCollections，
 * 与蓝晶藏品同一套协议，所以直接复用 collections store 的快照，不重复发请求。
 * 游历地图、旅行纪念、游历日记三处都展示文创藏品：进入这些 tab 时都同步拉取最新状态，
 * 保证地图详情卡底部藏品与纪念册点亮状态一致。
 */
watch(activeTab, (tab) => {
  if (!featureLocked.value && (tab === 'map' || tab === 'memory' || tab === 'diary') && accountId())
    void loadMemorySection(accountId())
}, { immediate: true })

/** 把藏品系统的真实星级/持有/展示状态覆盖到川蜀藏品 DTO 上 */
const memoryActivity = computed(() => {
  const base = activity.value
  if (!base)
    return base
  const live = new Map<number, any>()
  for (const series of collectionSnapshot.value?.series ?? []) {
    for (const item of series.items ?? [])
      live.set(Number(item.id), item)
  }
  if (!live.size)
    return base
  return {
    ...base,
    collections: (base.collections ?? []).map((row: any) => {
      const state = live.get(Number(row.id))
      if (!state)
        return row
      return {
        ...row,
        count: Number(state.ownCount) || 0,
        owned: state.starLevel > 0 || Number(state.ownCount) > 0,
        starLevel: Number(state.starLevel) || 0,
        maxStarLevel: state.maxStarLevel,
        activated: !!state.activated,
        displayed: !!state.displayed,
        canUpgrade: !!state.canUpgrade,
        unlocked: !!state.unlocked,
        nextStarCosts: state.nextStarCosts ?? [],
        score: Number(state.score) || 0,
      }
    }),
  }
})

/** 藏品操作的 action 在途标记：模板用它区分「激活/升星」与「展示」的按钮文案 */
const collectionAction = ref('')
const collectionPending = computed(() => (collectionAction.value && collectionActing.value ? collectionAction.value : ''))

/** 藏品激活 / 升星：0→1 星就是「激活」，之后是升星，走同一个 upgrade 动作。 */
function upgradeCollection(item: any) {
  const id = accountId()
  if (!id)
    return
  collectionAction.value = 'upgrade'
  void collectionsStore.operate(id, 'upgrade', {
    collectionId: Number(item.id),
    expectedStarLevel: Number(item.starLevel) || 0,
    expectedCosts: (item.nextStarCosts ?? []).map((cost: any) => ({ itemId: Number(cost.itemId), count: Number(cost.count) })),
  }).then((result) => {
    if (result?.ok)
      toast.success(result.message || '藏品已更新')
    else if (result?.error)
      toast.error(result.error)
  }).finally(() => {
    collectionAction.value = ''
  })
}

/** 藏品展示 / 取消展示 */
function displayCollection(item: any, displayed: boolean) {
  const id = accountId()
  if (!id)
    return
  collectionAction.value = 'display'
  void collectionsStore.operate(id, 'display', {
    collectionId: Number(item.id),
    displayed,
    expectedDisplayItemId: collectionSnapshot.value?.display?.itemId ?? '0',
  }).then((result) => {
    if (result?.ok)
      toast.success(result.message || '展示状态已更新')
    else if (result?.error)
      toast.error(result.error)
  }).finally(() => {
    collectionAction.value = ''
  })
}

function reloadCollections() {
  void collectionsStore.fetchSnapshot(accountId())
}

function place(input: { foodId: string, foodCount?: number, toyId: string, toyCount?: number, dogId: string, companionUid?: string, inviteCode?: string, companionTripNumber?: number }) {
  travelStore.place(accountId(), input).then(() => {
    companion.value = null
  }).catch(() => {})
}
/**
 * 出发前还有狗在看家：先收回再出发。
 * 守护与旅行互斥，服务端会直接拒绝带着守护狗出发，所以顺序必须是 WithdrawDog → PlaceItem。
 */
async function recallAndPlace(input: { foodId: string, foodCount?: number, toyId: string, toyCount?: number, dogId: string, companionUid?: string, inviteCode?: string, companionTripNumber?: number }) {
  if (activity.value?.guardDogId) {
    // mutate 失败返回 null（并已弹失败 toast），收回没成功就别继续出发
    const withdrawn = await travelStore.withdrawGuardDog(accountId())
    if (!withdrawn)
      return
  }
  place(input)
}
/** 行囊食物购买：缺货卡片点开弹层，确认后按 goods_id + 份数发 BuyGoods。 */
function buyFood(input: { goodsId: string, count: number }) {
  travelStore.buyFood(accountId(), input)
}
/** 领取宠物寄回的信件奖励（ClaimLetter），成功后 store 会刷新。 */
function claimLetter() {
  travelStore.claimLetter(accountId())
}
/** 归家后的游历结算（ClaimSettle）：点领取把本次旅行奖励与游历经验入账。 */
function claimSettle() {
  travelStore.claimSettle(accountId())
}
/** 启用看护：另一只狗在旅行中也能启用空闲的这只（守护与旅行只对同一只狗互斥）。 */
function deployDog(dogId: string) {
  if (!dogId)
    return
  travelStore.deployGuardDog(accountId(), dogId)
}
/** 收回守护中的宠物犬，收回后同一只狗才能出门旅行。 */
function withdrawDog() {
  travelStore.withdrawGuardDog(accountId())
}
/** 明信片：用卡牌碎片解锁 / 查好友持卡（CardBookService） */
function unlockCard(cardId: string) {
  if (!cardId)
    return
  travelStore.unlockCard(accountId(), cardId)
}
function loadCardHolders(cardId: string) {
  if (!cardId)
    return
  travelStore.loadCardHolders(accountId(), cardId)
}
/** 明信片社交：求卡 / 赠送 / 收取赠卡 / 同意求卡 / 谢绝求卡 / 标为已读 */
function requestCard(uid: string, cardId: string) {
  if (!uid || !cardId)
    return
  travelStore.requestCard(accountId(), uid, cardId)
}
function giftCard(uid: string, cardId: string) {
  if (!uid || !cardId)
    return
  travelStore.giftCard(accountId(), uid, cardId)
}
function claimCardGift(message: string) {
  if (!message)
    return
  travelStore.claimCardGift(accountId(), message)
}
function agreeCardRequest(message: string) {
  if (!message)
    return
  travelStore.agreeCardRequest(accountId(), message)
}
function declineCardRequest(message: string) {
  if (!message)
    return
  travelStore.declineCardRequest(accountId(), message)
}
function markCardsRead(ids: string[]) {
  if (!ids?.length)
    return
  travelStore.markCardsRead(accountId(), ids)
}
function claimBookProgress(target: number) {
  travelStore.claimBookProgress(accountId(), target)
}
function joinPartner(partner: { uid: string, inviteCode: string, nickname: string, companionTripNumber?: number }) {
  companion.value = partner
  activeTab.value = 'trip'
}
function unjoinPartner() {
  companion.value = null
}
function invite(uid: string) {
  travelStore.sendInvite(accountId(), uid)
}
function claimInitial() {
  travelStore.claimInitial(accountId())
}
</script>

<template>
  <div class="pet-travel">
    <header class="pet-travel__header">
      <div class="pet-travel__heading">
        <span class="pet-travel__mark" aria-hidden="true"><span class="i-carbon-map" /></span>
        <div>
          <h2>宠物旅行</h2>
          <p>安排一段旅程，收集宠物带回的见闻与明信片。</p>
        </div>
      </div>
      <SegmentedTabs v-if="!(featureLocked && !activity)" v-model="activeTab" :options="tabOptions" aria-label="宠物旅行内容" />
    </header>

    <div v-if="!currentAccountId" class="pet-travel__state">
      请先选择账号
    </div>
    <div v-else-if="loading && !activity" class="pet-travel__state">
      正在读取旅行状态…
    </div>
    <div v-else-if="featureLocked && !activity" class="pet-travel__state pet-travel__state--locked">
      <span class="pet-travel__state-icon" aria-hidden="true"><span class="i-carbon-locked" /></span>
      <strong>宠物旅行暂未开启</strong>
      <p>{{ error || '当前账号尚未在游戏内解锁宠物旅行功能，请先满足等级或前置解锁条件后再试。' }}</p>
      <button type="button" @click="refresh">
        重新检测
      </button>
    </div>
    <div v-else-if="error && !activity" class="pet-travel__state pet-travel__state--error">
      <span>{{ error }}</span>
      <button type="button" @click="refresh">
        重试
      </button>
    </div>

    <div v-else class="pet-travel__body">
      <ChuanshuTripTab
        v-if="activeTab === 'trip' || activeTab === 'coop'"
        :section="activeTab === 'coop' ? 'coop' : 'main'"
        :activity="activity"
        :pending="pendingMap"
        :companion="companion"
        :self-avatar="selfAvatar"
        :self-name="selfName"
        :letter-log="travelStore.letterLog"
        @place="place"
        @recall-place="recallAndPlace"
        @invite="invite"
        @join="joinPartner"
        @unjoin="unjoinPartner"
        @initial="claimInitial"
        @withdraw-dog="withdrawDog"
        @deploy-dog="deployDog"
        @claim-letter="claimLetter"
        @claim-settle="claimSettle"
        @buy-food="buyFood"
      />
      <ChuanshuMapTab v-else-if="activeTab === 'map'" :activity="memoryActivity" />
      <ChuanshuMemoryTab
        v-else-if="activeTab === 'memory' || activeTab === 'diary'"
        :section="activeTab === 'diary' ? 'diary' : 'memory'"
        :activity="memoryActivity"
        :card-holders="travelStore.cardHolders"
        :pending="pendingMap"
        :collection-pending="collectionPending || undefined"
        @unlock-card="unlockCard"
        @load-holders="loadCardHolders"
        @request-card="requestCard"
        @gift-card="giftCard"
        @claim-gift="claimCardGift"
        @agree-request="agreeCardRequest"
        @decline-request="declineCardRequest"
        @mark-read="markCardsRead"
        @claim-progress="claimBookProgress"
        @upgrade-collection="upgradeCollection"
        @display-collection="displayCollection"
        @reload-collections="reloadCollections"
      />
    </div>
  </div>
</template>

<style scoped>
.pet-travel {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 14px;
  color: var(--ui-ink);
}
.pet-travel__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-width: 0;
  padding: 14px 16px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface-solid);
  box-shadow: var(--ui-shadow-sm);
}
.pet-travel__heading {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.pet-travel__mark {
  display: grid;
  width: 42px;
  height: 42px;
  flex: none;
  place-items: center;
  border-radius: var(--r-sm);
  color: var(--ui-primary);
  background: var(--ui-primary-soft);
  font-size: 21px;
}
.pet-travel__heading h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--ui-ink);
}
.pet-travel__heading p {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--ui-muted);
}
.pet-travel__header :deep(.segmented) {
  flex: none;
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
}
.pet-travel__header :deep(.segmented::-webkit-scrollbar) {
  display: none;
}
.pet-travel__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 48px 16px;
  font-size: 12.5px;
  color: var(--ui-muted);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface);
}
.pet-travel__state--locked {
  color: var(--ui-ink);
  text-align: center;
}
.pet-travel__state--locked strong {
  font-size: 14px;
  font-weight: 700;
}
.pet-travel__state--locked p {
  margin: 0;
  max-width: 44ch;
  line-height: 1.55;
  color: var(--ui-muted);
}
.pet-travel__state-icon {
  display: grid;
  width: 40px;
  height: 40px;
  place-items: center;
  border-radius: 999px;
  color: var(--warning);
  background: color-mix(in srgb, var(--warning) 14%, transparent);
  font-size: 20px;
}
.pet-travel__state--error {
  color: var(--ui-danger);
}
.pet-travel__state button {
  padding: 5px 14px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  font-size: 11.5px;
  color: var(--ui-ink);
  background: var(--ui-surface-solid);
  cursor: pointer;
}
.pet-travel__body {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 12px;
}
@media (max-width: 720px) {
  .pet-travel__header {
    align-items: flex-start;
    flex-direction: column;
    gap: 12px;
    padding: 12px;
  }
  .pet-travel__heading p {
    max-width: 38ch;
  }
  .pet-travel__header :deep(.segmented) {
    width: 100%;
    justify-content: flex-start;
  }
}
</style>
