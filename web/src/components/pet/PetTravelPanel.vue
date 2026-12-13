<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import { ChuanshuMapTab, ChuanshuMemoryTab, ChuanshuTripTab } from '@/components/activity/gameplays/chuanshu'
import { useAccountStore } from '@/stores/account'
import { useTravelStore } from '@/stores/travel'

/**
 * 「个人 → 宠物旅行」面板：宠物旅行是长期玩法，故从活动页独立出来常驻。
 * 只保留 trip / map / memory 三个 tab，川蜀纪行(pass) 仍留在活动中心。
 */

type TravelTab = 'trip' | 'map' | 'memory' | 'coop' | 'diary'

const accountStore = useAccountStore()
const travelStore = useTravelStore()
const { currentAccountId } = storeToRefs(accountStore)
const { activity, loading, error, pending } = storeToRefs(travelStore)

/** 接受邀请后待出发的同游伙伴：服务端没有独立的「接受」接口，出发时把 uid + 邀请码一起带上即可。 */
const companion = ref<{ uid: string, inviteCode: string, nickname: string } | null>(null)

const TABS: Array<{ key: TravelTab, label: string }> = [
  { key: 'trip', label: '宠物旅行' },
  { key: 'coop', label: '同游' },
  { key: 'map', label: '游历地图' },
  { key: 'memory', label: '旅行纪念' },
  { key: 'diary', label: '游历日记' },
]

const activeTab = ref<TravelTab>('trip')

function accountId() {
  return String(currentAccountId.value || '')
}

/** 旅行中「自己」的那张头像：账号资料里的头像与昵称 */
const selfAvatar = computed(() => String(accountStore.currentAccount?.avatar || ''))
const selfName = computed(() => String(accountStore.currentAccount?.nick || accountStore.currentAccount?.name || '我'))

const pendingMap = computed<Record<string, boolean>>(() => pending.value ?? {})

async function refresh() {
  const id = accountId()
  if (!id)
    return
  await travelStore.load(id, true)
}

refresh()

watch(currentAccountId, () => {
  companion.value = null
  activeTab.value = 'trip'
  void refresh()
})

function place(input: { foodId: string, foodCount?: number, toyId: string, dogId: string, companionUid?: string, inviteCode?: string }) {
  travelStore.place(accountId(), input).then(() => {
    companion.value = null
  }).catch(() => {})
}
/**
 * 出发前还有狗在看家：先收回再出发。
 * 守护与旅行互斥，服务端会直接拒绝带着守护狗出发，所以顺序必须是 WithdrawDog → PlaceItem。
 */
async function recallAndPlace(input: { foodId: string, foodCount?: number, toyId: string, dogId: string, companionUid?: string, inviteCode?: string }) {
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
function joinPartner(partner: { uid: string, inviteCode: string, nickname: string }) {
  companion.value = partner
  activeTab.value = 'trip'
}
function unjoinPartner() {
  companion.value = null
}
function invite(uid: string) {
  travelStore.sendInvite(accountId(), uid)
}
function accept(uid: string) {
  travelStore.replyInvite(accountId(), uid)
}
function claimInitial() {
  travelStore.claimInitial(accountId())
}
</script>

<template>
  <div class="pet-travel">
    <nav class="pet-travel__tabs" role="tablist">
      <button
        v-for="tab in TABS"
        :key="tab.key"
        type="button"
        role="tab"
        class="pet-travel__tab"
        :class="{ 'pet-travel__tab--on': activeTab === tab.key }"
        :aria-selected="activeTab === tab.key"
        @click="activeTab = tab.key"
      >
        {{ tab.label }}
      </button>
    </nav>

    <div v-if="!currentAccountId" class="pet-travel__state">
      请先选择账号
    </div>
    <div v-else-if="loading && !activity" class="pet-travel__state">
      正在读取旅行状态…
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
        @accept="accept"
        @join="joinPartner"
        @unjoin="unjoinPartner"
        @initial="claimInitial"
        @withdraw-dog="withdrawDog"
        @deploy-dog="deployDog"
        @claim-letter="claimLetter"
        @claim-settle="claimSettle"
        @buy-food="buyFood"
      />
      <ChuanshuMapTab v-else-if="activeTab === 'map'" :activity="activity" />
      <ChuanshuMemoryTab
        v-else-if="activeTab === 'memory' || activeTab === 'diary'"
        :section="activeTab === 'diary' ? 'diary' : 'memory'"
        :activity="activity"
        :card-holders="travelStore.cardHolders"
        :pending="pendingMap"
        @unlock-card="unlockCard"
        @load-holders="loadCardHolders"
        @request-card="requestCard"
        @gift-card="giftCard"
        @claim-gift="claimCardGift"
        @agree-request="agreeCardRequest"
        @decline-request="declineCardRequest"
        @mark-read="markCardsRead"
      />
    </div>
  </div>
</template>

<style scoped>
.pet-travel {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 12px;
  color: var(--ui-ink);
}
.pet-travel__tabs {
  display: flex;
  gap: 4px;
  padding: 0 2px;
  border-bottom: 1px solid var(--ui-border);
  overflow-x: auto;
  scrollbar-width: none;
}
.pet-travel__tabs::-webkit-scrollbar {
  display: none;
}
.pet-travel__tab {
  position: relative;
  padding: 9px 14px 10px;
  border: none;
  font-size: 12.5px;
  color: var(--ui-muted);
  background: transparent;
  cursor: pointer;
  white-space: nowrap;
}
.pet-travel__tab:hover {
  color: var(--ui-ink);
}
.pet-travel__tab--on {
  color: var(--ui-ink);
  font-weight: var(--fw-700);
}
.pet-travel__tab--on::after {
  content: '';
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: -1px;
  height: 2px;
  border-radius: 2px;
  background: var(--ui-primary);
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
</style>
