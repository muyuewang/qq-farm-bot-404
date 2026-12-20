import { formatCurrencyAmountByLabel } from './number-format.ts'

/** 宠物商店里可购买宠物卡的报价（币种仅保留金币 1001 / 金豆豆 1005）。 */
export interface PetShopOffer {
  goodsId: number
  dogId: number
  name: string
  image: string
  priceId: number
  price: number
  originalPrice: number
  currency: { id: number, name: string, image: string } | null
  unlocked: boolean
  limitCount: number
  bought: number
  itemCount: number
}

export interface PetShopCurrency {
  id: number
  name: string
  image: string
  balance: number | null
  balanceKnown: boolean
}

export interface PetShopState {
  shopId: number
  offers: PetShopOffer[]
  currencies: PetShopCurrency[]
}

export interface PetPurchaseInfo {
  visible: boolean
  canPurchase: boolean
  reason: string
  priceText: string
  currencyName: string
  balance: number | null
  balanceKnown: boolean
  offer: PetShopOffer | null
}

const PURCHASE_CURRENCY_IDS = new Set([1001, 1005])
const CURRENCY_NAMES: Record<number, string> = { 1001: '金币', 1005: '金豆豆' }

export function formatPetPrice(offer: Pick<PetShopOffer, 'price' | 'currency'>, fallbackName = '货币') {
  const name = offer.currency?.name || fallbackName
  return `${formatCurrencyAmountByLabel(offer.price, name)} ${name}`
}

/**
 * 宠物卡片按钮状态。
 * 已拥有 / 可激活仍走原按钮；只有未获得、不可激活且在宠物商店有金币或金豆豆报价时，
 * 才把“尚未获得”换成购买按钮。未解锁、已达限购、余额不足时按钮置灰并返回原因。
 */
export function getPetPurchaseInfo(
  dog: { id: number, owned: boolean, activatable: boolean },
  offers: PetShopOffer[] | null | undefined,
  currencies: PetShopCurrency[] | null | undefined,
): PetPurchaseInfo {
  const hidden: PetPurchaseInfo = {
    visible: false,
    canPurchase: false,
    reason: '',
    priceText: '',
    currencyName: '',
    balance: null,
    balanceKnown: false,
    offer: null,
  }
  if (dog.owned || dog.activatable)
    return hidden

  const offer = (offers || []).find(row => Number(row.dogId) === Number(dog.id))
  if (!offer || !PURCHASE_CURRENCY_IDS.has(Number(offer.priceId)))
    return hidden

  const currencyName = offer.currency?.name || CURRENCY_NAMES[offer.priceId] || '货币'
  const currency = (currencies || []).find(row => Number(row.id) === Number(offer.priceId))
  const balanceKnown = currency?.balanceKnown === true
    && typeof currency.balance === 'number'
    && Number.isFinite(currency.balance)
  const balance = balanceKnown ? currency!.balance : null

  let reason = ''
  if (!Number.isFinite(Number(offer.price)) || Number(offer.price) < 0) reason = '价格未确认'
  else if (!offer.unlocked) reason = '未解锁'
  else if (Number(offer.limitCount) > 0 && Number(offer.bought) >= Number(offer.limitCount)) reason = '已达限购'
  else if (balanceKnown && balance! < Number(offer.price)) reason = `${currencyName}不足`

  return {
    visible: true,
    canPurchase: !reason,
    reason,
    priceText: formatPetPrice(offer, currencyName),
    currencyName,
    balance,
    balanceKnown,
    offer,
  }
}
