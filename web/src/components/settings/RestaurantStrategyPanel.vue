<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, ref } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import DecorSuggestions from '@/components/restaurant/DecorSuggestions.vue'
import RestaurantDishPolicy from '@/components/restaurant/RestaurantDishPolicy.vue'
import RestaurantGuardPanel from '@/components/restaurant/RestaurantGuardPanel.vue'
import RestaurantVisitPolicy from '@/components/restaurant/RestaurantVisitPolicy.vue'
import SettingsSection from '@/components/settings/SettingsSection.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import { useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'

/** 餐厅策略设置：按业务分组显示餐厅自动化开关、手动操作与自动化日志。由账号设置卡片统一保存。 */
const model = defineModel<Record<string, any>>({ required: true })
const { currentAccountId, currentAccount } = storeToRefs(useAccountStore())
const toast = useToastStore()
const connected = computed(() => !!currentAccount.value?.running)
const automation = computed({
  get: () => model.value,
  set: (value) => {
    model.value = value
  },
})
const ready = computed(() => !!currentAccountId.value && !!model.value)
const settingsLoading = ref(false)
const error = ref('')
const pendingSave = ref(false)
const revision = ref(0)
const saving = ref(false)
const running = ref(false)
const busy = computed(() => saving.value || running.value)
const dirty = computed(() => false)
const changed = computed<string[]>(() => [])
const validation = computed(() => {
  const auto = model.value
  for (const [key, [label, min, max]] of Object.entries(numeric)) {
    const n = Number(auto[key])
    if (!Number.isSafeInteger(n) || n < min || n > max)
      return `${label}须为 ${min} 至 ${max} 的整数`
  }
  if (auto.restaurant_quiet_enabled && [auto.restaurant_quiet_start, auto.restaurant_quiet_end].some((t: any) => !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(t))))
    return '请填写有效的静默开始和结束时间'
  if (auto.restaurant_auto_enabled && auto.restaurant_auto_hire && !auto.restaurant_hire_roles?.length)
    return '请至少选择一个雇佣岗位'
  for (const [key, label] of [
    ['restaurant_hire_hours', '默认班次时长'],
    ['restaurant_hire_hours_grade0', '无特长班次时长'],
    ['restaurant_hire_hours_grade1', '1 级特长班次时长'],
    ['restaurant_hire_hours_grade2', '2 级特长班次时长'],
    ['restaurant_hire_hours_grade3', '3 级及以上特长班次时长'],
  ] as const) {
    if (auto[key] !== undefined && ![6, 12, 24].includes(Number(auto[key])))
      return `${label}须为 6、12 或 24 小时`
  }
  if (auto.restaurant_dismiss_min_grade !== undefined && ![2, 3].includes(Number(auto.restaurant_dismiss_min_grade)))
    return '触发裁员的最低特长等级须为 2 级或 3 级'
  return ''
})

const MASTER: [string, string] = ['restaurant_auto_enabled', '启用餐厅日常自动化']
interface SwitchGroup {
  id: string
  title: string
  subtitle: string
  icon: string
  tone: 'green' | 'amber' | 'blue' | 'violet' | 'sky' | 'rose'
  items: Array<[string, string]>
}
const GROUPS: SwitchGroup[] = [
  {
    id: 'restaurant-claim',
    title: '每日领取与商城福利',
    subtitle: '每日礼包、任务、活动奖励与商城免费福利',
    icon: 'i-carbon-gift',
    tone: 'green',
    items: [
      ['restaurant_auto_task', '自动领取每日礼包与任务 / 成长任务'],
      ['restaurant_auto_activity_claim', '自动领取餐厅活动已完成内容'],
      ['restaurant_auto_mall_daily_welfare', '自动领取商城每日福利'],
      ['restaurant_auto_mall_opening_share', '自动领取商城开业分享（需真实分享并被好友打开）'],
    ],
  },
  {
    id: 'restaurant-takeout',
    title: '外卖与道具',
    subtitle: '仓库道具自动使用；摆花类装饰与外卖道具分开控制',
    icon: 'i-carbon-shopping-bag',
    tone: 'amber',
    items: [
      ['restaurant_auto_use_items', '仓库有外卖道具时自动使用'],
      ['restaurant_auto_use_decor', '仓库有餐厅装饰道具时自动摆放到自家餐厅（大麦 / 满堂红 / 彩蝶迎宾）'],
      ['restaurant_auto_gift_decor', '自动将餐厅鲜花送给指定好友（大麦 / 满堂红 / 彩蝶迎宾，在下方选定目标）'],
    ],
  },
  {
    id: 'restaurant-mall-gift',
    title: '礼包商店 · 自动购买',
    subtitle: '厨神券与钻石分别授权，份数按天累计，不随每轮巡查重置',
    icon: 'i-carbon-gift',
    tone: 'green',
    items: [
      ['restaurant_auto_buy_takeout_voucher', '自动用厨神券购买小份外卖'],
      ['restaurant_auto_buy_takeout_diamond', '自动用钻石购买小份 / 中份 / 大份外卖'],
    ],
  },
  {
    id: 'restaurant-mall-limited',
    title: '限时商店 · 自动购买',
    subtitle: '限时商店的厨神券只能买到大麦，按每日限购买满；钻石买包装外卖',
    icon: 'i-carbon-time',
    tone: 'violet',
    items: [
      ['restaurant_auto_buy_takeout_limited_voucher', '自动用厨神券购买大麦（按每日限购买满）'],
      ['restaurant_auto_buy_takeout_limited_diamond', '自动用钻石购买包装外卖'],
    ],
  },
  {
    id: 'restaurant-kitchen',
    title: '菜品与厨房',
    subtitle: '菜谱研发、上菜选品与库存补货',
    icon: 'i-carbon-restaurant',
    tone: 'blue',
    items: [
      ['restaurant_auto_research_recipe', '菜谱自动试配与研发'],
      ['restaurant_auto_reveal_hint', '允许花金币查看配方提示'],
      ['restaurant_auto_select_dish', '自动上架及更换菜品'],
      ['restaurant_auto_restock', '低库存自动补货'],
    ],
  },
  {
    id: 'restaurant-facility',
    title: '基础设施升级',
    subtitle: '餐厅等级与美食金币足够时，自动将桌椅与灶台从 1 级升至 5 级，加快用餐与做菜；不改动装修布局、不买摆件/地毯/皮肤，仅用美食金币、不花钻石',
    icon: 'i-carbon-paint-brush',
    tone: 'amber',
    items: [
      ['restaurant_auto_upgrade_facilities', '自动升级桌椅与灶台等级（等级与美食金币足够时自动将桌椅/灶台从 1 级升至 5 级，加快用餐与做菜；不改动装修布局、不买摆件/地毯/皮肤，仅用美食金币）'],
    ],
  },
  {
    id: 'restaurant-study',
    title: '偷师学习',
    subtitle: '默认每 30 分钟最多尝试一次派遣；开启极速偷师后学完准点续偷。学费和访问名单在「巡查与清洁」中设置。',
    icon: 'i-carbon-education',
    tone: 'violet',
    items: [
      ['restaurant_auto_study', '自动偷师'],
      ['restaurant_auto_recall_study', '偷师学完自动召回（仅限已完成、未结算）'],
      ['restaurant_auto_study_fast', '极速偷师（优先主菜，主菜学完再看其他菜系最高等级；同等级优先普通好友；学完约 5 秒续偷）'],
    ],
  },
  {
    id: 'restaurant-social',
    title: '巡查与清洁',
    subtitle: '拜访和派遣共用好友名单，黑名单优先。白名单为空时不访问好友。',
    icon: 'i-carbon-user-avatar',
    tone: 'sky',
    items: [
      ['restaurant_auto_patrol', '轮流拜访白名单好友'],
      ['restaurant_auto_mooch', '帮好友清理垃圾'],
      ['restaurant_auto_place_items', '允许在好友餐厅放置垃圾'],
      ['restaurant_auto_clean_social_items', '清理自家餐厅的社交物品'],
      ['restaurant_auto_clean_trash', '自动打扫餐厅垃圾'],
    ],
  },
  {
    id: 'restaurant-staff',
    title: '员工管理',
    subtitle: '支持系统员工与好友候选自动招聘、无特长占位自动替换、按特长品阶匹配班次、按灶台配比调岗及到点精确唤醒复核。',
    icon: 'i-carbon-user-multiple',
    tone: 'rose',
    items: [
      ['restaurant_auto_hire', '自动招聘员工（优先招满人数）'],
      ['restaurant_hire_allow_no_buff', '无高阶人选时先雇无特长员工占位'],
      ['restaurant_auto_replace_placeholder', '出现高阶人选时直接替换占位员工'],
      ['restaurant_auto_hire_require_specialty', '仅雇佣高级特长（禁用无特长占位）'],
      ['restaurant_staff_wake_enabled', '到点精确唤醒复核'],
      ['restaurant_hire_duration_by_grade', '按特长等级自动匹配班次时长'],
      ['restaurant_auto_dismiss', '发现优质特长自动裁员替换'],
      ['restaurant_auto_claim_reward', '领取已结束的兼职工资'],
    ],
  },
]

const numeric = {
  restaurant_interval_minutes: ['巡查间隔（分钟）', 1, 60],
  restaurant_max_actions: ['每轮最多操作次数', 1, 30],
  restaurant_max_seconds: ['每轮时长上限（秒）', 5, 90],
  restaurant_restock_threshold: ['剩余库存不超过（%）时补货', 0, 100],
  restaurant_coin_limit: ['美食金币单次上限', 0, 1000000000],
  restaurant_coin_daily: ['美食金币每日预算', 0, 1000000000],
  restaurant_coin_reserve: ['最低保留美食金币', 0, 1000000000],
  restaurant_daily_coin_limit: ['每日美食金币上限（旧）', 0, 1000000000],
  restaurant_voucher_daily: ['厨神券每日预算', 0, 1000000],
  restaurant_voucher_reserve: ['保留厨神券', 0, 1000000],
  restaurant_diamond_daily: ['钻石每日预算', 0, 1000000],
  restaurant_diamond_reserve: ['保留钻石', 0, 1000000],
  restaurant_auto_buy_takeout_voucher_count: ['小份每天最多购买（份）', 1, 20],
  restaurant_auto_buy_takeout_diamond_count: ['小 / 中 / 大份每天合计（份）', 1, 20],
  restaurant_auto_buy_takeout_limited_diamond_count: ['包装外卖每天最多购买（份）', 1, 20],
  restaurant_hire_limit: ['单次雇佣上限', 0, 1000000000],
  restaurant_study_limit: ['单次学费上限', 0, 1000000000],
  restaurant_restock_count: ['每槽补货上限', 0, 9999],
  restaurant_decor_budget: ['装修预算', 0, 1000000000],
} as const
const mainFields = ['restaurant_interval_minutes', 'restaurant_coin_reserve', 'restaurant_daily_coin_limit'] as const
const safetyFields = [
  'restaurant_max_actions',
  'restaurant_max_seconds',
  'restaurant_coin_limit',
  'restaurant_coin_daily',
  'restaurant_voucher_daily',
  'restaurant_voucher_reserve',
  'restaurant_diamond_daily',
  'restaurant_diamond_reserve',
] as const
const giftFields = ['restaurant_auto_buy_takeout_voucher_count', 'restaurant_auto_buy_takeout_diamond_count'] as const
const limitedFields = ['restaurant_auto_buy_takeout_limited_diamond_count'] as const
const shifts = [6, 12, 24].map(value => ({ label: `${value} 小时`, value }))
const dismissMinGradeOptions = [
  { label: '2 级及以上特长', value: 2 },
  { label: '3 级及以上特长', value: 3 },
]
const gradeShiftFields = [
  ['restaurant_hire_hours_grade0', '无特长班次'],
  ['restaurant_hire_hours_grade1', '1 级特长班次'],
  ['restaurant_hire_hours_grade2', '2 级特长班次'],
  ['restaurant_hire_hours_grade3', '3 级及以上特长班次'],
] as const

function toggleHireRole(role: number, checked: boolean) {
  const current = Array.isArray(model.value.restaurant_hire_roles) ? model.value.restaurant_hire_roles : []
  const next = new Set<number>(current.map(Number))
  if (checked) next.add(role)
  else next.delete(role)
  model.value.restaurant_hire_roles = [1, 2, 3].filter(r => next.has(r))
}
function reset() { /* 由账号设置卡片统一保存或撤销 */ }
async function load() { /* 由账号设置卡片统一读取 */ }
async function save() {
  toast.info('请在账号设置中点击保存修改')
}

async function runAutomation() {
  const accountId = currentAccountId.value
  if (!ready.value || busy.value || !connected.value || !automation.value.restaurant_auto_enabled || validation.value)
    return
  running.value = true
  try {
    const res = await api.post('/api/restaurant/run-automation', {
      automation: { ...automation.value },
    }, {
      headers: { 'x-account-id': accountId },
      timeout: 120000,
      skipErrorToast: true,
    } as any)
    const data = res.data?.data
    if (!res.data?.ok || !data || data.ok === false)
      throw new Error(data?.error || res.data?.error || `巡查有 ${data?.failed || 1} 项失败，请查看运行日志`)
    if (data.skipped === 'not_created' || data.skipped === 'disabled' || data.skipped === 'busy' || data.skipped === 'locked') {
      const messages: Record<string, string> = {
        not_created: '餐厅尚未创建',
        disabled: '后台尚未启用自动化',
        busy: '餐厅自动化正在执行中，请稍候',
        locked: '餐厅场景尚未解锁',
      }
      toast.info(messages[data.skipped] || '本轮已跳过')
    }
    else {
      toast.success(`巡查完成：成功 ${data.completed || 0} 项，无变化 ${data.quiet || 0} 项，失败 ${data.failed || 0} 项`)
    }
  }
  catch (cause) {
    toast.error(getApiErrorMessage(cause, '餐厅自动化执行失败；如修改了策略请先保存'))
  }
  finally {
    running.value = false
    revision.value++
  }
}

</script>

<template>
  <div class="page-stack flex flex-col gap-4">
    <p v-if="error" class="text-sm text-red-600 dark:text-red-400" role="alert">
      {{ error }}
    </p>
    <div v-if="pendingSave" class="flex flex-wrap items-center gap-2 text-sm text-amber-700 dark:text-amber-400" role="alert">
      策略已保存，运行进程尚未确认生效。撤销仅恢复已保存值，如需关闭付费功能请修改后再次保存。
      <BaseButton variant="secondary" size="sm" :disabled="busy || dirty" @click="load">
        重新读取已保存策略
      </BaseButton>
    </div>
    <p v-if="settingsLoading && !ready" class="py-8 text-center text-sm text-gray-500 dark:text-gray-400" role="status">
      正在读取餐厅策略…
    </p>
    <BaseButton v-else-if="!ready" variant="secondary" size="sm" @click="load">
      重新读取策略
    </BaseButton>
    <template v-else>
      <SettingsSection
        id="restaurant-strategy"
        title="餐厅策略设置"
        subtitle="总开关与执行入口；按下方业务分组启用具体自动化"
        icon="i-carbon-settings-adjust"
        tone="amber"
      >
        <div class="policy-fields policy-fields--master">
          <div class="automation-setting-item">
            <BaseSwitch v-model="automation[MASTER[0]]" :label="MASTER[1]" :disabled="busy" />
          </div>
          <BaseInput
            v-for="key in mainFields" :id="key" :key="key" v-model="automation[key]" :label="numeric[key][0]"
            type="number" :min="numeric[key][1]" :max="numeric[key][2]" :precision="0" :disabled="busy"
          />
        </div>
        <p class="policy-help">
          间隔 1–60 分钟，默认 30 分钟。每日上限 0 表示不限，按账号时区重置。
          立即执行沿用已保存的开关和预算，手动单项操作不计入预算。
        </p>
        <div class="mt-3 flex flex-wrap items-center justify-end gap-2">
          <BaseButton variant="secondary" size="sm" :loading="running" :disabled="busy || dirty || pendingSave || !connected || !automation.restaurant_auto_enabled || !!validation" @click="runAutomation">
            立即执行一轮自动化
          </BaseButton>
          <BaseButton variant="primary" size="sm" :loading="saving" :disabled="busy || !dirty || !!validation" @click="save">
            保存餐厅策略
          </BaseButton>
        </div>
      </SettingsSection>

      <SettingsSection
        id="restaurant-safety"
        title="安全与预算"
        subtitle="单轮操作限制与每日支出保护；补货阈值与每槽上限在下方「菜品与厨房」设置，额度为 0 表示禁止相应货币自动支出"
        icon="i-carbon-security"
        tone="amber"
      >
        <div class="policy-fields">
          <BaseInput
            v-for="key in safetyFields" :id="key" :key="key" v-model="automation[key]" :label="numeric[key][0]"
            type="number" :min="numeric[key][1]" :max="numeric[key][2]" :precision="0" :disabled="busy"
          />
        </div>
        <p class="policy-help">
          每日预算按账号时区零点重置。单轮写入超过动作或时长上限会停止后续操作并恢复场景；
          手动补货核价后 7 天内可凭记录自动补货。钻石与厨神券的每日预算和保留余额互相独立。
        </p>
      </SettingsSection>

      <RestaurantGuardPanel :account-id="currentAccountId" :connected="connected" :revision="revision" :dirty="dirty" />
      <SettingsSection
        v-for="group in GROUPS" :id="group.id" :key="group.id" :title="group.title"
        :subtitle="group.subtitle" :icon="group.icon" :tone="group.tone"
      >
        <div class="automation-grid">
          <div v-for="[key, label] in group.items" :key="key" class="automation-setting-item">
            <BaseSwitch
              v-model="automation[key]"
              :label="label"
              :disabled="busy || (key === 'restaurant_hire_allow_no_buff' && automation.restaurant_auto_hire_require_specialty === true)"
            />
            <p
              v-if="key === 'restaurant_hire_allow_no_buff' && automation.restaurant_auto_hire_require_specialty === true"
              class="mt-1 text-xs text-amber-600 dark:text-amber-400"
            >
              已开启仅雇高阶特长，无特长占位已停用
            </p>
          </div>
        </div>
        <div v-if="group.id === 'restaurant-mall-gift'" class="mt-3">
          <div class="policy-fields">
            <BaseInput
              v-for="k in giftFields"
              :id="k" :key="k" v-model="automation[k]" :label="numeric[k][0]" type="number"
              :min="1" :max="20" :precision="0" :disabled="busy"
            />
          </div>
          <p class="policy-help">
            钻石外卖按小份、中份、大份顺序购买，共用当天份数；设为 1 时三种合计最多买 1 份。
            礼包商店与限时商店的每日额度分开计算、互不占用。
          </p>
        </div>
        <div v-if="group.id === 'restaurant-mall-limited'" class="mt-3">
          <div class="policy-fields">
            <BaseInput
              v-for="k in limitedFields"
              :id="k" :key="k" v-model="automation[k]" :label="numeric[k][0]" type="number"
              :min="1" :max="20" :precision="0" :disabled="busy"
            />
          </div>
          <p class="policy-help">
            大麦每天可买数量由服务端限购决定，开启后直接买满，不单独设置份数；限时商店的厨神券买不到外卖。
          </p>
        </div>
        <template v-if="group.id === 'restaurant-kitchen'">
          <RestaurantDishPolicy :key="currentAccountId" v-model="automation" :disabled="busy" />
          <p class="policy-help">
            没有试做记录时，自动从候选食材中选择组合试做；未匹配时不反复提交同一组合。
            配方提示没有事前报价，设置了每日上限或最低保留余额时不自动购买提示。
          </p>
        </template>
        <RestaurantVisitPolicy v-if="group.id === 'restaurant-social'" :key="currentAccountId" v-model="automation" :account-id="currentAccountId" :disabled="busy" />
        <template v-if="group.id === 'restaurant-staff'">
          <div class="policy-fields mt-3">
            <div>
              <span class="base-field__label">允许雇佣的岗位</span>
              <div class="mt-2 flex flex-wrap gap-3">
                <label v-for="(role, i) in ['厨师', '服务员', '安保']" :key="role" class="inline-flex items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    :checked="automation.restaurant_hire_roles?.includes(i + 1)"
                    :disabled="busy"
                    @change="toggleHireRole(i + 1, ($event.target as HTMLInputElement).checked)"
                  >
                  {{ role }}
                </label>
              </div>
            </div>
            <BaseSelect v-model="automation.restaurant_hire_hours" label="默认班次时长" :options="shifts" :disabled="busy" />
            <BaseInput v-model="automation.restaurant_hire_limit" label="单次工资上限（美食金币）" type="number" :min="0" :max="1000000000" :precision="0" :disabled="busy" />
            <BaseSelect
              v-model="automation.restaurant_dismiss_min_grade"
              label="高阶特长最低等级门槛"
              :options="dismissMinGradeOptions"
              :disabled="busy || (!automation.restaurant_auto_dismiss && automation.restaurant_auto_replace_placeholder === false && !automation.restaurant_auto_hire_require_specialty)"
            />
          </div>
          <div v-if="automation.restaurant_hire_duration_by_grade" class="policy-fields mt-3">
            <BaseSelect
              v-for="[fieldKey, fieldLabel] in gradeShiftFields"
              :key="fieldKey"
              v-model="automation[fieldKey]"
              :label="fieldLabel"
              :options="shifts"
              :disabled="busy"
            />
          </div>
          <p class="policy-help">
            自动招聘同时支持系统员工与好友候选，优先按特长收益招满空位；单次工资上限为 0 时仅雇佣免费候选。
            开启「按特长等级自动匹配班次时长」后，若候选缺少目标档位或超预算会自动向下回落到更短班次。
            开启自动裁员替换后，满员时优先淘汰无特长或重复低阶员工，绝不解雇唯一核心高阶特长，且解雇前会复核新候选报价与余额。
          </p>
        </template>
      </SettingsSection>
      <SettingsSection title="装修搭配建议" subtitle="优先使用闲置家具，只估算费用和评分，不自动购买或摆放" icon="i-carbon-paint-brush" tone="violet">
        <BaseInput v-model="automation.restaurant_decor_budget" class="max-w-sm" label="装修预算（0 只用已有家具）" type="number" :min="0" :max="1000000000" :precision="0" :disabled="busy" />
        <DecorSuggestions :account-id="currentAccountId" :connected="connected" :budget="automation.restaurant_decor_budget || 0" />
      </SettingsSection>
      
      <div v-if="dirty" class="sticky bottom-3 z-10 flex flex-wrap items-center justify-end gap-3 farm-card rounded-lg p-3 max-lg:bottom-22">
        <span class="mr-auto text-xs" role="status">{{ validation || `${changed.length} 项未保存` }}</span>
        <BaseButton variant="secondary" size="sm" :disabled="busy" @click="reset">
          撤销修改
        </BaseButton>
        <BaseButton size="sm" :disabled="busy || !!validation" :loading="saving" @click="save">
          保存修改
        </BaseButton>
      </div>
    </template>
  </div>
</template>

<style scoped>
.policy-fields,
.automation-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 270px), 1fr));
  gap: 10px;
  align-items: end;
}
.automation-setting-item {
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-control);
  background: var(--ui-surface-strong);
}
.policy-help {
  color: var(--ui-muted);
  font-size: 12px;
  line-height: 1.7;
  margin-top: 12px;
}
@media (min-width: 1280px) {
  .policy-fields--master {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
</style>
