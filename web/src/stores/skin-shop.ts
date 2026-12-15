import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import api from '@/api'

/** 场景装扮槽位名：后端只给 slot_type 数字，中文名在客户端映射，避免每次请求都带文案。 */
export const SKIN_SLOT_LABELS: Record<number, string> = {
  1: '小屋外观',
  2: '田地',
  3: '木牌',
  4: '仓库',
  5: '街道',
  6: '栅栏',
  7: '背景',
  8: '宠物窝',
  9: '农场车',
}

export function skinSlotLabel(slotType: number) {
  return SKIN_SLOT_LABELS[slotType] || `槽位 ${slotType}`
}

export interface SkinOwnedDto {
  skinId: number
  slotType: number
  name: string
  image: string
  rarity: number
  rarityColor: string
  isNew: boolean
  equipped?: boolean
}

export interface SkinShopGoodsDto {
  goodsId?: number
  id?: number
  itemId: number
  name: string
  image: string
  rarity: number
  rarityColor: string
  currency: { id: number, name: string, image: string } | null
  priceId: number
  price: number
  originalPrice: number
  bought: number
  owned: boolean
  unlocked: boolean
  limitCount: number
  /** 活动来源 / 获取方式（仅活动清单有） */
  source?: string
  acquire?: string
  activityOnly?: boolean
  desc?: string
}

export interface DecorStateDto {
  owned: SkinOwnedDto[]
  equipped: Array<{ slotType: number, skinId: number }>
  slots: Record<string, SkinOwnedDto[]>
  shopDecor: SkinShopGoodsDto[]
  activityDecor: SkinShopGoodsDto[]
  activityGroups: Record<string, SkinShopGoodsDto[]>
}

export interface PetDecorStateDto {
  shopId: number
  skins: SkinShopGoodsDto[]
  fashion: SkinShopGoodsDto[]
}

/**
 * 场景装扮 store：已拥有 / 已装备 / 可购买 / 活动限时获取四块数据同源，
 * 装备与购买都回到后端复核（装扮是否拥有、商品价格与限购），前端只做展示与禁用。
 */
export const useSkinShopStore = defineStore('skinShop', () => {
  const decor = ref<DecorStateDto | null>(null)
  const petDecor = ref<PetDecorStateDto | null>(null)
  const decorLoading = ref(false)
  const petLoading = ref(false)
  const decorError = ref('')
  const petError = ref('')
  const equipping = ref('')
  const buying = ref('')

  /** 最近一次成功读取所属账号：切号后旧号回包不写入 */
  let loadedForAccount = ''
  let decorRequestId = 0
  let petRequestId = 0

  const ownedCount = computed(() => decor.value?.owned.length || 0)
  const equippedSlotTypes = computed(() => new Set((decor.value?.equipped || []).map(row => row.slotType)))

  function clear() {
    decor.value = null
    petDecor.value = null
    loadedForAccount = ''
    decorError.value = ''
    petError.value = ''
    equipping.value = ''
    buying.value = ''
  }

  function readError(data: any, fallback: string) {
    return String(data?.error || data?.errorMessage || data?.message || fallback)
  }

  async function fetchDecor(accountId: string, force = false) {
    const id = String(accountId || '')
    if (!id)
      return null
    if (!force && decor.value && loadedForAccount === id)
      return decor.value
    const requestId = ++decorRequestId
    decorLoading.value = true
    decorError.value = ''
    try {
      const { data } = await api.get('/api/skin-shop/decor', { headers: { 'x-account-id': id } })
      if (requestId !== decorRequestId)
        return null
      if (data?.ok) {
        decor.value = data.data
        loadedForAccount = id
      }
      else {
        decorError.value = readError(data, '获取场景装扮失败')
      }
      return decor.value
    }
    catch (error: any) {
      if (requestId === decorRequestId)
        decorError.value = readError(error?.response?.data, '获取场景装扮失败')
      return null
    }
    finally {
      if (requestId === decorRequestId)
        decorLoading.value = false
    }
  }

  async function fetchPetDecor(accountId: string, force = false) {
    const id = String(accountId || '')
    if (!id)
      return null
    if (!force && petDecor.value && loadedForAccount === id)
      return petDecor.value
    const requestId = ++petRequestId
    petLoading.value = true
    petError.value = ''
    try {
      const { data } = await api.get('/api/skin-shop/pet', { headers: { 'x-account-id': id } })
      if (requestId !== petRequestId)
        return null
      if (data?.ok) {
        petDecor.value = data.data
        loadedForAccount = id
      }
      else {
        petError.value = readError(data, '获取宠物装扮失败')
      }
      return petDecor.value
    }
    catch (error: any) {
      if (requestId === petRequestId)
        petError.value = readError(error?.response?.data, '获取宠物装扮失败')
      return null
    }
    finally {
      if (requestId === petRequestId)
        petLoading.value = false
    }
  }

  /** 装备 / 切换场景装扮。成功后重读整份装扮状态，保证槽位显示准确。 */
  async function equip(accountId: string, skinId: number, slotType: number) {
    const id = String(accountId || '')
    if (!id || equipping.value)
      return { ok: false, error: '操作正在进行，请稍候' }
    equipping.value = String(skinId)
    try {
      const { data } = await api.post('/api/skin-shop/equip', { skinId, slotType }, { headers: { 'x-account-id': id } })
      if (!data?.ok)
        return { ok: false, error: readError(data, '切换装扮失败') }
      await fetchDecor(id, true)
      return { ok: true }
    }
    catch (error: any) {
      return { ok: false, error: readError(error?.response?.data, '切换装扮失败') }
    }
    finally {
      equipping.value = ''
    }
  }

  /** 购买装扮。价格由后端复核，前端传的 price 只是期望值。 */
  async function purchase(accountId: string, shopId: number, goods: SkinShopGoodsDto, count = 1) {
    const id = String(accountId || '')
    if (!id || buying.value)
      return { ok: false, error: '操作正在进行，请稍候' }
    buying.value = String(goods.itemId)
    try {
      const { data } = await api.post('/api/skin-shop/purchase', {
        shopId,
        goodsId: goods.goodsId ?? goods.id,
        expectedPrice: goods.price,
        count,
      }, { headers: { 'x-account-id': id } })
      if (!data?.ok)
        return { ok: false, error: readError(data, '购买失败') }
      await Promise.all([fetchDecor(id, true), fetchPetDecor(id, true)])
      return { ok: true, data: data.data }
    }
    catch (error: any) {
      return { ok: false, error: readError(error?.response?.data, '购买失败') }
    }
    finally {
      buying.value = ''
    }
  }

  return {
    decor,
    petDecor,
    decorLoading,
    petLoading,
    decorError,
    petError,
    equipping,
    buying,
    ownedCount,
    equippedSlotTypes,
    clear,
    fetchDecor,
    fetchPetDecor,
    equip,
    purchase,
  }
})