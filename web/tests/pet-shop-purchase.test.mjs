import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { formatPetPrice, getPetPurchaseInfo } from '../src/utils/pet-shop.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

const KEJI_OFFER = {
  goodsId: 90011,
  dogId: 90011,
  name: '柯基',
  image: '',
  priceId: 1005,
  price: 4800,
  originalPrice: 0,
  currency: { id: 1005, name: '金豆豆', image: '' },
  unlocked: true,
  limitCount: 1,
  bought: 0,
  itemCount: 1,
}
const KEJI_CURRENCY = { id: 1005, name: '金豆豆', image: '', balance: 5000, balanceKnown: true }
const UNOWNED_DOG = { id: 90011, owned: false, activatable: false }

test('未获得且可购买的柯基显示购买按钮和 4,800 金豆豆价格', () => {
  const info = getPetPurchaseInfo(UNOWNED_DOG, [KEJI_OFFER], [KEJI_CURRENCY])
  assert.equal(info.visible, true)
  assert.equal(info.canPurchase, true)
  assert.equal(info.reason, '')
  assert.equal(info.priceText, '4,800 金豆豆')
  assert.equal(info.offer?.dogId, 90011)
})

test('余额不足、未解锁、已达限购时仍显示购买按钮但置灰并给出原因', () => {
  const poor = getPetPurchaseInfo(UNOWNED_DOG, [KEJI_OFFER], [{ ...KEJI_CURRENCY, balance: 100 }])
  assert.equal(poor.visible, true)
  assert.equal(poor.canPurchase, false)
  assert.equal(poor.reason, '金豆豆不足')

  const locked = getPetPurchaseInfo(UNOWNED_DOG, [{ ...KEJI_OFFER, unlocked: false }], [KEJI_CURRENCY])
  assert.equal(locked.visible, true)
  assert.equal(locked.canPurchase, false)
  assert.equal(locked.reason, '未解锁')

  const soldOut = getPetPurchaseInfo(UNOWNED_DOG, [{ ...KEJI_OFFER, bought: 1 }], [KEJI_CURRENCY])
  assert.equal(soldOut.visible, true)
  assert.equal(soldOut.canPurchase, false)
  assert.equal(soldOut.reason, '已达限购')
})

test('余额未知时不伪造余额不足，交给服务端最终校验', () => {
  const info = getPetPurchaseInfo(UNOWNED_DOG, [KEJI_OFFER], [{ ...KEJI_CURRENCY, balance: null, balanceKnown: false }])
  assert.equal(info.visible, true)
  assert.equal(info.canPurchase, true)
  assert.equal(info.balanceKnown, false)
})

test('已拥有、可激活、非商店宠物和非金币金豆豆商品不显示购买按钮', () => {
  assert.equal(getPetPurchaseInfo({ ...UNOWNED_DOG, owned: true }, [KEJI_OFFER], [KEJI_CURRENCY]).visible, false)
  assert.equal(getPetPurchaseInfo({ ...UNOWNED_DOG, activatable: true }, [KEJI_OFFER], [KEJI_CURRENCY]).visible, false)
  assert.equal(getPetPurchaseInfo({ id: 90021, owned: false, activatable: false }, [KEJI_OFFER], [KEJI_CURRENCY]).visible, false)
  const diamond = { ...KEJI_OFFER, priceId: 1004, currency: { id: 1004, name: '钻石', image: '' } }
  assert.equal(getPetPurchaseInfo(UNOWNED_DOG, [diamond], [KEJI_CURRENCY]).visible, false)
})

test('金币商品按官方价格显示 50.00万 金币', () => {
  const offer = {
    ...KEJI_OFFER,
    goodsId: 13,
    dogId: 90002,
    name: '牧羊犬',
    priceId: 1001,
    price: 500000,
    currency: { id: 1001, name: '金币', image: '' },
  }
  const info = getPetPurchaseInfo(
    { id: 90002, owned: false, activatable: false },
    [offer],
    [{ id: 1001, name: '金币', image: '', balance: 600000, balanceKnown: true }],
  )
  assert.equal(info.visible, true)
  assert.equal(info.canPurchase, true)
  assert.equal(info.priceText, '50.00万 金币')
  assert.equal(formatPetPrice(offer), '50.00万 金币')
})

test('宠物页、store、路由和 worker 已接入报价与购买接口', () => {
  const view = read('web/src/views/Pet.vue')
  assert.match(view, /import ConfirmModal from '@\/components\/ConfirmModal\.vue'/)
  assert.match(view, /getPetPurchaseInfo/)
  assert.match(view, /petStore\.fetchPetShop\(id\)/)
  assert.match(view, /petStore\.purchasePet\(accountId, offer\)/)
  assert.match(view, /purchaseInfo\(dog\)\.reason/)
  assert.match(view, /:show="!!purchaseTarget"/)
  assert.match(view, /购买后宠物卡会放入背包，需要再点击「激活宠物」才会获得该宠物/)
  assert.match(view, /@click="onDogAction\(dog\)"/)

  const store = read('web/src/stores/pet.ts')
  assert.match(store, /'\/api\/pets\/shop'/)
  assert.match(store, /'\/api\/pets\/purchase'/)
  assert.match(store, /expectedPrice: offer\.price/)
  assert.match(store, /Promise\.allSettled\(\[fetchOverview\(id\), fetchPetShop\(id\)\]\)/)
  assert.match(store, /buyingDogId/)

  const routes = read('core/src/controllers/admin/farm-routes.ts')
  assert.match(routes, /app\.get\('\/api\/pets\/shop'/)
  assert.match(routes, /app\.post\('\/api\/pets\/purchase'/)
  assert.match(routes, /ctx\.provider\.getPetPurchaseOffers\(id\)/)
  assert.match(routes, /ctx\.provider\.purchasePet\(id, dogId, goodsId, req\.body\?\.expectedPrice\)/)

  const worker = read('core/src/core/worker-api.ts')
  assert.match(worker, /'getPetPurchaseOffers'/)
  assert.match(worker, /case 'purchasePet'/)
  const provider = read('core/src/runtime/data-provider.ts')
  assert.match(provider, /getPetPurchaseOffers/)
  assert.match(provider, /purchasePet/)
})

test('宠物获取条件已按官方 Goods 配置改为金币 / 金豆豆', () => {
  const service = read('core/src/services/pets.ts')
  assert.match(service, /90002: '宠物商店购买：500000 金币'/)
  assert.match(service, /90003: '宠物商店购买：1000000 金币'/)
  assert.match(service, /90011: '宠物商店购买：4800 金豆豆'/)
  assert.doesNotMatch(service, /90011: '商店购买：200 点券'/)
})
