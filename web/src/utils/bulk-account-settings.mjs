const rootKeys = [
  'plantingStrategy',
  'prioritize2x2Crops',
  'prioritizeGrowthTasks',
  'preferredSeedId',
  'bagSeedPriority',
  'bagSeedKnownIds',
  'bagSeedFallbackStrategy',
  'bagSeedMultiLandReservationEnabled',
  'bagSeedLandTypes',
  'plantOrderRandom',
  'plantDelaySeconds',
  'fertilizerBuyOrganicCount',
  'fertilizerBuyOrganicThresholdHours',
  'fertilizerBuyNormalCount',
  'fertilizerBuyNormalThresholdHours',
  'fertilizerBuyCheckIntervalMinutes',
  'goldenBugKeepCount',
  'goldenBugRoundLimit',
  'stealDelaySeconds',
  'stealMatureDelayMinutes',
  // 大小号绑定属于逐账号独立关系，严禁批量复制覆盖目标账号（altBindMainAccountId / altWaitStealEnabled / altWaitStealTimeoutMinutes）
]

const automationKeys = [
  // 购买授权和份数只允许逐账号设置。
  'restaurant_auto_enabled', 'restaurant_check_minutes', 'restaurant_interval_minutes', 'restaurant_max_actions',
  'restaurant_max_seconds', 'restaurant_restock_threshold', 'restaurant_restock_target',
  'restaurant_coin_reserve', 'restaurant_coin_limit', 'restaurant_coin_daily',

  'restaurant_auto_task', 'restaurant_auto_activity_claim',
  'restaurant_auto_mall_daily_welfare', 'restaurant_auto_mall_opening_share', 'restaurant_auto_use_items', 'restaurant_auto_gift_decor',
  'restaurant_auto_research_recipe', 'restaurant_auto_select_dish', 'restaurant_auto_restock',
  'restaurant_auto_study', 'restaurant_auto_study_fast', 'restaurant_auto_recall_study', 'restaurant_auto_patrol',
  'restaurant_auto_mooch', 'restaurant_auto_mooch_dish', 'restaurant_auto_friend_clean', 'restaurant_auto_place_items', 'restaurant_auto_clean_social_items',
  'restaurant_auto_clean_trash', 'restaurant_auto_hire', 'restaurant_hire_allow_no_buff',
  'restaurant_hire_duration_by_grade', 'restaurant_hire_hours', 'restaurant_hire_hours_grade0',
  'restaurant_hire_hours_grade1', 'restaurant_hire_hours_grade2', 'restaurant_hire_hours_grade3',
  'restaurant_hire_roles', 'restaurant_hire_limit', 'restaurant_auto_dismiss', 'restaurant_dismiss_min_grade',
  'restaurant_auto_claim_reward', 'restaurant_auto_upgrade_facilities',
  'farm', 'farm_push', 'farm_illustrated', 'sell',
  'land_upgrade', 'fertilizer_gift', 'open_companion_gift', 'fertilizer_buy_organic', 'fertilizer_buy_normal',
  'fertilizer', 'fertilizer_multi_season', 'fertilizer_land_types', 'fertilizer_smart_seconds',
  'friend_steal',
  'ranch_enabled', 'ranch_own_enabled', 'ranch_friend_enabled', 'ranch_reward_enabled',
  'ranch_harvest', 'ranch_produce', 'ranch_buy', 'ranch_activate_shed', 'ranch_upgrade',
  'ranch_upgrade_housing',
  'ranch_upgrade_grass_machine',
  'ranch_sell', 'ranch_market_organic', 'ranch_market_organic_poop', 'ranch_market_organic_pinecone', 'ranch_market_discount_pinecone',
  'ranch_grass', 'ranch_grass_buy', 'ranch_grass_threshold_percent', 'ranch_fill_cans',
  'ranch_feed_normal', 'ranch_feed_normal_stage', 'ranch_feed_organic', 'ranch_feed_organic_stage',
  'ranch_clean', 'ranch_stroke', 'ranch_lab_auto', 'ranch_lab_allow_coupon', 'ranch_lab_coupon_limit', 'ranch_lab_plan',
  'ranch_lab_animals', 'ranch_lab_animal', 'ranch_shine_stock', 'ranch_decor_place', 'ranch_decor_gift', 'ranch_open_shiny_gift', 'ranch_friend_steal', 'ranch_friend_produce',
  'ranch_friend_clean', 'ranch_friend_mosquito', 'ranch_task', 'ranch_illustrated',
  'ranch_share', 'ranch_daily_benefit', 'ranch_check_minutes', 'ranch_strategy',
  'ranch_bag_fallback', 'ranch_giant_book_fallback', 'ranch_coop_animal', 'ranch_shed_animal',
  'ranch_coop_cub_priority', 'ranch_shed_cub_priority',
]

function cloneValue(value) {
  if (Array.isArray(value))
    return value.map(cloneValue)
  if (value && typeof value === 'object') {
    const copy = {}
    for (const [key, nested] of Object.entries(value))
      copy[key] = cloneValue(nested)
    return copy
  }
  return value
}

function pick(source, keys) {
  const result = {}
  for (const key of keys) {
    if (Object.hasOwn(source || {}, key) && source[key] !== undefined)
      result[key] = cloneValue(source[key])
  }
  return result
}

function matchesExpected(expected, actual) {
  if (Array.isArray(expected)) {
    return Array.isArray(actual)
      && expected.length === actual.length
      && expected.every((value, index) => matchesExpected(value, actual[index]))
  }
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual))
      return false
    return Object.entries(expected).every(([key, value]) => (
      Object.hasOwn(actual, key) && matchesExpected(value, actual[key])
    ))
  }
  return Object.is(expected, actual)
}

function normalizeSettingsSnapshot(snapshot) {
  return {
    ...snapshot,
    plantingStrategy: snapshot?.plantingStrategy ?? snapshot?.strategy,
    preferredSeedId: snapshot?.preferredSeedId ?? snapshot?.preferredSeed,
  }
}

function collectMismatches(expected, actualSnapshot, requireComplete = true) {
  const actual = normalizeSettingsSnapshot(actualSnapshot)
  const mismatches = []
  for (const key of Object.keys(expected)) {
    if (key === 'automation')
      continue
    if (!Object.hasOwn(actual, key)) {
      if (requireComplete)
        mismatches.push(key)
      continue
    }
    if (!matchesExpected(expected[key], actual[key]))
      mismatches.push(key)
  }
  for (const [key, value] of Object.entries(expected.automation || {})) {
    if (!actual.automation || typeof actual.automation !== 'object' || !Object.hasOwn(actual.automation, key)) {
      if (requireComplete || Object.hasOwn(actual, 'automation'))
        mismatches.push(`automation.${key}`)
      continue
    }
    if (!matchesExpected(value, actual.automation[key]))
      mismatches.push(`automation.${key}`)
  }
  return mismatches
}

function assertApiSettingsResponse(response, stage) {
  if (response?.data?.ok !== true || !response.data.data)
    throw new Error(response?.data?.error || `${stage}失败`)
  return response.data.data
}

/** 只复制种植收获、土地施肥、偷菜和牧场设置，并核对目标账号保存结果。 */
export async function saveBulkAccountSettings(api, accountId, sourceConfig) {
  const requestConfig = { headers: { 'x-account-id': accountId } }
  assertApiSettingsResponse(
    await api.get('/api/settings', requestConfig),
    '读取目标账号配置',
  )
  const payload = pick(sourceConfig, rootKeys)
  const intervals = pick(sourceConfig.intervals, ['farmMin', 'farmMax'])
  if (Object.keys(intervals).length)
    payload.intervals = intervals
  payload.automation = pick(sourceConfig.automation, automationKeys)

  const saveResponse = await api.post('/api/settings/save', payload, requestConfig)
  const saveData = saveResponse?.data
  if (saveData?.saved !== true || !saveData.data)
    throw new Error(saveData?.error || '服务端未确认保存配置')

  const saveMismatches = collectMismatches(payload, saveData.data)
  if (saveMismatches.length)
    throw new Error(`保存快照字段不一致：${saveMismatches.join('、')}`)

  const targetAfter = assertApiSettingsResponse(
    await api.get('/api/settings', requestConfig),
    '回读目标账号配置',
  )
  const readbackMismatches = collectMismatches(payload, targetAfter, false)
  if (readbackMismatches.length)
    throw new Error(`保存后回读字段不一致：${readbackMismatches.join('、')}`)

  const unconfirmed = saveData.unconfirmed === true || saveData.status === 'unconfirmed'
  return {
    saved: true,
    workerConfirmed: saveData.confirmed === true,
    status: unconfirmed ? 'unconfirmed' : saveData.status === 'stopped' ? 'stopped' : 'confirmed',
    warning: unconfirmed
      ? saveData.error || '配置已保存，但运行中的账号尚未确认应用'
      : saveData.status === 'stopped' ? '配置已保存，账号停止时将在下次启动生效' : '',
  }
}
