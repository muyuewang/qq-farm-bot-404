<script setup lang="ts">
import type { TravelPassDto, TravelPassTierDto } from '@/stores/travel'
import { computed } from 'vue'

const props = defineProps<{
  pass: TravelPassDto | null
  pending?: boolean
}>()
const emit = defineEmits<{ claim: [] }>()

const tiers = computed<TravelPassTierDto[]>(() => props.pass?.tiers ?? [])
const progress = computed(() => props.pass?.progress ?? 0)
const claimable = computed(() => new Set(props.pass?.claimable ?? []))
const unlocked = computed(() => !!props.pass?.unlocked)

function target(tier: TravelPassTierDto) {
  const condition = tier.conditions.find(row => row.target > 0)
  return condition ? condition.target : 0
}

function stateLabel(tier: TravelPassTierDto) {
  if (tier.state === 3)
    return '已领取'
  if (tier.state === 2)
    return '可领取'
  return '未达成'
}

function number(value: string | number) {
  const parsed = Number(value || 0)
  return parsed >= 10000 ? `${(parsed / 10000).toFixed(parsed % 10000 === 0 ? 0 : 1)} 万` : String(parsed)
}

</script>

<template>
  <div class="pass">
    <header class="pass__bar">
      <div class="pass__score">
        <b>{{ progress.toLocaleString('zh-CN') }}</b>
        <span>积分</span>
      </div>
      <div class="pass__actions">
        <span v-if="!unlocked" class="pass__hint">
          进阶奖励需解锁后领取
        </span>
        <button
          type="button"
          class="pass__claim"
          :disabled="pending || !claimable.size"
          @click="emit('claim')"
        >
          {{ pending ? '领取中…' : claimable.size ? `一键领取 ${claimable.size} 档` : '暂无可领取' }}
        </button>
      </div>
    </header>

    <div class="pass__grid">
      <article
        v-for="tier in tiers"
        :key="tier.id"
        class="tier"
        :class="{
          'tier--claimed': tier.state === 3,
          'tier--ready': tier.state === 2,
        }"
      >
        <header class="tier__head">
          <b>{{ tier.id }} 档</b>
          <span>{{ target(tier) ? `${target(tier).toLocaleString('zh-CN')} 积分` : '无门槛' }}</span>
        </header>

        <div class="lane lane--free">
          <span class="lane__tag">免费</span>
          <div class="lane__items">
            <span v-for="(item, index) in tier.rewards" :key="`${tier.id}-f-${index}`" class="lane__item">
              <i class="lane__icon">{{ item.name.slice(0, 1) }}</i>
              <span class="lane__name">{{ item.name }}</span>
              <small>×{{ number(item.count) }}</small>
            </span>
            <span v-if="!tier.rewards.length" class="lane__empty">—</span>
          </div>
          <span class="lane__state">{{ stateLabel(tier) }}</span>
        </div>

        <div class="lane lane--paid" :class="{ 'lane--locked': !unlocked }">
          <span class="lane__tag">进阶</span>
          <div class="lane__items">
            <span v-for="(item, index) in tier.rewards" :key="`${tier.id}-p-${index}`" class="lane__item">
              <i class="lane__icon">{{ item.name.slice(0, 1) }}</i>
              <span class="lane__name">{{ item.name }}</span>
              <small>×{{ number(item.count) }}</small>
            </span>
            <span v-if="!tier.rewards.length" class="lane__empty">—</span>
          </div>
          <span class="lane__state">{{ unlocked ? stateLabel(tier) : '未解锁' }}</span>
        </div>
      </article>
    </div>

    <footer class="pass__foot">
      <span>共 {{ tiers.length }} 档 · 已领取 {{ tiers.filter(tier => tier.state === 3).length }} 档</span>
      <span v-if="pass?.costs.length">
        进阶解锁：{{ pass.costs.map(item => `${item.name} ×${item.count}`).join(' · ') }}
      </span>
    </footer>
  </div>
</template>

<style scoped>
.pass {
  --chuanshu-accent: #c96a35;
  --chuanshu-accent-soft: #fbeee2;
  --chuanshu-paid: #6c7cae;
  --chuanshu-paid-soft: #eef0f8;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.pass__bar {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface-strong);
  backdrop-filter: blur(6px);
}
.pass__score {
  display: flex;
  align-items: baseline;
  gap: 5px;
}
.pass__score b {
  font-size: 22px;
  font-weight: 700;
  color: var(--ui-ink);
  font-variant-numeric: tabular-nums;
}
.pass__score span {
  font-size: 12px;
  color: var(--ui-muted);
}
.pass__actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.pass__hint {
  font-size: 11.5px;
  color: var(--ui-subtle);
}
.pass__claim {
  padding: 7px 16px;
  border: 1px solid transparent;
  border-radius: 999px;
  font-size: 12.5px;
  font-weight: 600;
  color: #fff;
  background: var(--chuanshu-accent);
  cursor: pointer;
  transition: filter 0.16s ease, transform 0.16s ease;
}
.pass__claim:hover:not(:disabled) {
  filter: brightness(1.06);
  transform: translateY(-1px);
}
.pass__claim:disabled {
  color: var(--ui-subtle);
  background: var(--ui-surface-soft);
  border-color: var(--ui-border);
  cursor: not-allowed;
}
.pass__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(238px, 1fr));
  gap: 10px;
}
.tier {
  padding: 9px;
  border: 1px solid var(--ui-border);
  border-radius: 12px;
  background: var(--ui-surface-solid);
  box-shadow: var(--ui-shadow-sm);
  transition: transform 0.16s ease, box-shadow 0.16s ease, border-color 0.16s ease;
}
.tier:hover {
  transform: translateY(-2px);
  box-shadow: var(--ui-shadow-md);
}
.tier--ready {
  border-color: color-mix(in srgb, var(--chuanshu-accent) 46%, var(--ui-border));
}
.tier--claimed {
  background: color-mix(in srgb, var(--ui-surface-soft) 58%, var(--ui-surface-solid));
}
.tier__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 1px 3px 7px;
}
.tier__head b {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ui-ink);
}
.tier__head span {
  font-size: 11px;
  color: var(--ui-subtle);
}
.lane {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 7px;
  border-radius: 9px;
}
.lane + .lane {
  margin-top: 5px;
}
.lane--free {
  background: var(--chuanshu-accent-soft);
}
.lane--paid {
  background: var(--chuanshu-paid-soft);
}
.lane--locked {
  opacity: 0.68;
}
.lane__tag {
  flex: none;
  padding: 1px 5px;
  border-radius: 5px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.3px;
  color: #fff;
  background: var(--chuanshu-accent);
}
.lane--paid .lane__tag {
  background: var(--chuanshu-paid);
}
.lane__items {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  flex: 1;
  min-width: 0;
}
.lane__item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.lane__icon {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  flex: none;
  border-radius: 5px;
  font-style: normal;
  font-size: 9.5px;
  font-weight: 700;
  color: var(--ui-ink);
  background: color-mix(in srgb, var(--ui-surface-solid) 82%, transparent);
}
.lane__name {
  font-size: 11.5px;
  color: var(--ui-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 76px;
}
.lane__item small {
  font-size: 10.5px;
  color: var(--ui-muted);
}
.lane__empty {
  font-size: 11px;
  color: var(--ui-subtle);
}
.lane__state {
  flex: none;
  font-size: 10.5px;
  color: var(--ui-muted);
}
.tier--claimed .lane__state {
  color: var(--ui-subtle);
}
.tier--ready .lane__state {
  color: var(--chuanshu-accent);
  font-weight: 600;
}
.pass__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 2px 4px 6px;
  font-size: 11.5px;
  color: var(--ui-subtle);
}
@media (max-width: 720px) {
  .pass__grid {
    grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  }
  .pass__foot {
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }
}
</style>
