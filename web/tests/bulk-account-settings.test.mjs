// 覆盖 web/src/utils/bulk-account-settings.mjs 的批量牧场设置复制字段。
import assert from 'node:assert/strict'
import test from 'node:test'
import { saveBulkAccountSettings } from '../src/utils/bulk-account-settings.mjs'

function copy(value) {
  return structuredClone(value)
}

function createMockApi(initialConfig, saveStatus = 'confirmed') {
  let storedConfig = copy(initialConfig)
  const calls = []
  return {
    calls,
    async get(url, options) {
      calls.push({ method: 'GET', url, options })
      return { data: { ok: true, data: copy(storedConfig) } }
    },
    async post(url, payload, options) {
      calls.push({ method: 'POST', url, payload: copy(payload), options })
      storedConfig = {
        ...storedConfig,
        ...copy(payload),
        automation: { ...storedConfig.automation, ...copy(payload.automation) },
      }
      return {
        data: {
          ok: saveStatus !== 'unconfirmed',
          saved: true,
          confirmed: saveStatus === 'confirmed',
          unconfirmed: saveStatus === 'unconfirmed',
          status: saveStatus,
          error: saveStatus === 'unconfirmed' ? 'worker 未确认' : undefined,
          data: copy(storedConfig),
        },
      }
    },
  }
}

test('批量保存限定种植收获、土地施肥、偷菜和牧场，保留好友及活动设置', async () => {
  const initial = {
    plantingStrategy: 'level',
    automation: {
      friend: true,
      friend_auto_accept: true,
      friend_help: true,
      friend_steal: false,
      close_friend_auto_enabled: true,
      qixi_dew_use: true,
      ranch_harvest: false,
    },
  }
  const source = {
    plantingStrategy: 'max_profit',
    intervals: { farmMin: 30, farmMax: 50, friendMin: 90 },
    stealDelaySeconds: 10,
    automation: {
      farm: true,
      sell: true,
      friend: false,
      friend_auto_accept: false,
      friend_help: false,
      friend_steal: true,
      close_friend_auto_enabled: false,
      qixi_dew_use: false,
      fertilizer: 'normal_ripen',
      ranch_harvest: true,
      ranch_strategy: 'giant_book',
      ranch_giant_book_fallback: 'preferred',
      ranch_lab_auto: true,
      ranch_lab_allow_coupon: true,
      ranch_lab_coupon_limit: 2,
      ranch_lab_plan: 'illustrated',
      ranch_lab_animals: [60002, 60005],
      ranch_lab_animal: 60004,
      ranch_shine_stock: true,
    },
  }
  const api = createMockApi(initial)

  const result = await saveBulkAccountSettings(api, 'account-2', source)

  assert.equal(result.status, 'confirmed')
  const saveCall = api.calls.find(call => call.method === 'POST')
  assert.equal(saveCall.options.headers['x-account-id'], 'account-2')
  assert.deepEqual(saveCall.payload.intervals, { farmMin: 30, farmMax: 50 })
  assert.equal(saveCall.payload.stealDelaySeconds, 10)
  assert.deepEqual(saveCall.payload.automation, {
    farm: true,
    sell: true,
    friend_steal: true,
    fertilizer: 'normal_ripen',
    ranch_harvest: true,
    ranch_strategy: 'giant_book',
    ranch_giant_book_fallback: 'preferred',
    ranch_lab_auto: true,
    ranch_lab_allow_coupon: true,
    ranch_lab_coupon_limit: 2,
    ranch_lab_plan: 'illustrated',
    ranch_lab_animals: [60002, 60005],
    ranch_lab_animal: 60004,
    ranch_shine_stock: true,
  })
  assert.equal(api.calls.filter(call => call.method === 'GET').length, 2)
})

test('保存成功但 worker 未确认时返回待确认状态', async () => {
  const api = createMockApi({ automation: { friend_help: true } }, 'unconfirmed')
  const result = await saveBulkAccountSettings(api, 'account-2', {
    automation: { farm: true, friend_help: false },
  })

  assert.equal(result.saved, true)
  assert.equal(result.workerConfirmed, false)
  assert.equal(result.status, 'unconfirmed')
  assert.match(result.warning, /worker 未确认/)
})

test('批量保存接口失败时明确失败', async () => {
  const api = createMockApi({ automation: {} })
  api.post = async () => ({ data: { ok: false, saved: false, error: '写入失败' } })

  await assert.rejects(
    saveBulkAccountSettings(api, 'account-2', { automation: { farm: true } }),
    /写入失败/,
  )
})

test('保存响应与接口回读不一致时报告字段', async () => {
  const stored = { plantingStrategy: 'level', automation: {} }
  const api = {
    async get() {
      return { data: { ok: true, data: copy(stored) } }
    },
    async post(_url, payload) {
      return {
        data: {
          ok: true,
          saved: true,
          confirmed: true,
          status: 'confirmed',
          data: { ...copy(stored), ...payload },
        },
      }
    },
  }

  await assert.rejects(
    saveBulkAccountSettings(api, 'account-2', { plantingStrategy: 'max_exp', automation: { farm: true } }),
    /保存后回读字段不一致：plantingStrategy、automation\.farm/,
  )
})

test('批量保存不复制大小号绑定字段，保留目标账号原有绑定关系', async () => {
  const initial = {
    plantingStrategy: 'level',
    altBindMainAccountId: 'main-acc-1',
    altWaitStealEnabled: true,
    altWaitStealTimeoutMinutes: 30,
    automation: { farm: true },
  }
  const source = {
    plantingStrategy: 'max_exp',
    altBindMainAccountId: 'main-acc-2',
    altWaitStealEnabled: false,
    altWaitStealTimeoutMinutes: 5,
    automation: { farm: true },
  }
  const api = createMockApi(initial)

  const result = await saveBulkAccountSettings(api, 'alt-acc-1', source)
  assert.equal(result.status, 'confirmed')

  const saveCall = api.calls.find(call => call.method === 'POST')
  assert.equal(Object.hasOwn(saveCall.payload, 'altBindMainAccountId'), false)
  assert.equal(Object.hasOwn(saveCall.payload, 'altWaitStealEnabled'), false)
  assert.equal(Object.hasOwn(saveCall.payload, 'altWaitStealTimeoutMinutes'), false)

  const readback = await api.get('/api/settings', { headers: { 'x-account-id': 'alt-acc-1' } })
  assert.equal(readback.data.data.altBindMainAccountId, 'main-acc-1')
  assert.equal(readback.data.data.altWaitStealEnabled, true)
  assert.equal(readback.data.data.altWaitStealTimeoutMinutes, 30)
})
