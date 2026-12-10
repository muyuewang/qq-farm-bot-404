<script setup lang="ts">
import { computed } from 'vue'
import OfficialBichonMutation from '@/components/OfficialBichonMutation.vue'
import OfficialCrystalMutation from '@/components/OfficialCrystalMutation.vue'

/**
 * 变异作物动画层：把场景卡片（LandCard）里那套特效抽成可复用外壳，
 * 列表视图直接复用，保证同一块地在两处看到的是同一种表现。
 *
 * 只负责叠特效，作物图由默认插槽传入，尺寸由调用方用 class 控制。
 */
const props = defineProps<{
  effects: any[]
}>()

const list = computed(() => (Array.isArray(props.effects) ? props.effects : []))

function has(id: number, icon: string) {
  return list.value.some((effect: any) =>
    Number(effect?.id) === id || String(effect?.icon || '').toLowerCase() === icon,
  )
}

const golden = computed(() => has(5, 'golden'))
const frozen = computed(() => has(1, 'frozen'))
const love = computed(() => has(2, 'love'))
const dark = computed(() => has(3, 'dark'))
const moist = computed(() => has(4, 'moist'))
const lightning = computed(() => has(12, 'lightning'))
const crystal = computed(() => has(14, 'crystal'))
const bichon = computed(() => has(15, 'bichon'))

const darkSmokeImageUrl = '/game-config/effect_images/mutant/dark-smoke.png'
const darkParticleImageUrl = '/game-config/effect_images/mutant/dark-particle.png'
</script>

<template>
  <div
    class="mv-stage"
    :class="{
      'mv-golden': golden,
      'mv-frozen': frozen,
      'mv-love': love,
      'mv-dark': dark,
      'mv-moist': moist,
      'mv-lightning': lightning,
    }"
  >
    <div v-if="golden" class="mv-aura" aria-hidden="true" />

    <slot />

    <div v-if="golden" class="mv-sparkles" aria-hidden="true">
      <i v-for="index in 6" :key="index" />
    </div>
    <div v-if="frozen" class="mv-layer mv-frozen-layer" aria-hidden="true">
      <i v-for="index in 6" :key="index">✦</i>
    </div>
    <div v-if="love" class="mv-layer mv-love-layer" aria-hidden="true">
      <i v-for="index in 5" :key="index">♥</i>
    </div>
    <div v-if="dark" class="mv-dark-aura" aria-hidden="true" />
    <div v-if="dark" class="mv-layer mv-dark-layer" aria-hidden="true">
      <img v-for="index in 3" :key="`smoke-${index}`" :src="darkSmokeImageUrl" alt="" class="mv-dark-smoke">
      <img v-for="index in 3" :key="`particle-${index}`" :src="darkParticleImageUrl" alt="" class="mv-dark-particle">
    </div>
    <div v-if="moist" class="mv-layer mv-moist-layer" aria-hidden="true">
      <i v-for="index in 4" :key="index" />
    </div>
    <div v-if="lightning" class="mv-layer mv-lightning-layer" aria-hidden="true">
      <img
        v-for="index in 4"
        :key="`lightning-${index}`"
        :src="`/game-config/effect_images/rain-poem/lightning-0${index - 1}.png`"
        :class="`mv-lightning-frame mv-lightning-frame-${index}`"
        alt=""
      >
    </div>
    <OfficialCrystalMutation v-if="crystal" />
    <OfficialBichonMutation v-if="bichon" />
  </div>
</template>

<style scoped>
.mv-stage {
  position: relative;
  isolation: isolate;
  display: flex;
  align-items: center;
  justify-content: center;
}

.mv-stage > :deep(img) {
  position: relative;
  z-index: 2;
  max-width: 100%;
  max-height: 100%;
}

.mv-golden > :deep(img) {
  animation: mv-golden-glow 3s ease-in-out infinite;
}

.mv-frozen > :deep(img) {
  animation: mv-frozen-glow 3s ease-in-out infinite;
}

.mv-love > :deep(img) {
  filter: saturate(1.22) brightness(1.05) drop-shadow(0 0 4px rgb(244 63 94 / 0.82));
}

.mv-dark > :deep(img) {
  animation: mv-dark-pulse 3s ease-in-out infinite;
}

.mv-aura {
  position: absolute;
  z-index: 0;
  inset: -6%;
  border-radius: 50%;
  pointer-events: none;
  background: radial-gradient(
    circle,
    rgb(255 248 184 / 0.78) 0 24%,
    rgb(250 204 21 / 0.38) 43%,
    rgb(245 158 11 / 0.12) 62%,
    transparent 74%
  );
  filter: blur(2px);
  animation: mv-aura-pulse 3s ease-in-out infinite;
}

.mv-sparkles {
  position: absolute;
  z-index: 3;
  inset: 0;
  overflow: hidden;
  border-radius: 44%;
  pointer-events: none;
  animation: mv-sparkle-orbit 9s linear infinite;
}

.mv-sparkles i {
  position: absolute;
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: #fff8a6;
  box-shadow: 0 0 3px 1px rgb(250 204 21 / 0.9);
  animation: mv-sparkle-blink 1.8s ease-in-out infinite;
}

.mv-sparkles i:nth-child(1) {
  left: 12%;
  top: 24%;
}
.mv-sparkles i:nth-child(2) {
  right: 10%;
  top: 18%;
  animation-delay: -0.6s;
}
.mv-sparkles i:nth-child(3) {
  right: 2%;
  top: 57%;
  animation-delay: -1.2s;
}
.mv-sparkles i:nth-child(4) {
  bottom: 8%;
  left: 62%;
  animation-delay: -0.3s;
}
.mv-sparkles i:nth-child(5) {
  bottom: 14%;
  left: 9%;
  animation-delay: -0.9s;
}
.mv-sparkles i:nth-child(6) {
  left: 42%;
  top: 2%;
  animation-delay: -1.5s;
}

.mv-layer {
  position: absolute;
  z-index: 3;
  inset: 0;
  overflow: hidden;
  border-radius: 42%;
  pointer-events: none;
}

.mv-frozen-layer i {
  position: absolute;
  color: #e0f2fe;
  font-size: 6px;
  text-shadow: 0 0 3px #38bdf8;
  animation: mv-crystal-twinkle 1.9s ease-in-out infinite;
}

.mv-frozen-layer i:nth-child(1) {
  left: 4%;
  top: 22%;
}
.mv-frozen-layer i:nth-child(2) {
  right: 5%;
  top: 12%;
  animation-delay: -0.5s;
}
.mv-frozen-layer i:nth-child(3) {
  right: -1%;
  top: 56%;
  animation-delay: -1s;
}
.mv-frozen-layer i:nth-child(4) {
  bottom: 3%;
  left: 66%;
  animation-delay: -1.5s;
}
.mv-frozen-layer i:nth-child(5) {
  bottom: 8%;
  left: 5%;
  animation-delay: -0.8s;
}
.mv-frozen-layer i:nth-child(6) {
  left: 45%;
  top: -5%;
  animation-delay: -1.3s;
}

.mv-love-layer i {
  position: absolute;
  bottom: -2px;
  color: #ff2f6d;
  font-size: 8px;
  font-style: normal;
  line-height: 1;
  text-shadow:
    0 0 2px #fff,
    0 0 4px rgb(244 63 94 / 0.95);
  animation: mv-heart-rise 3s ease-in infinite;
}

.mv-love-layer i:nth-child(1) {
  left: 8%;
}
.mv-love-layer i:nth-child(2) {
  left: 28%;
  animation-delay: -0.7s;
}
.mv-love-layer i:nth-child(3) {
  left: 48%;
  animation-delay: -1.4s;
}
.mv-love-layer i:nth-child(4) {
  left: 68%;
  animation-delay: -2.1s;
}
.mv-love-layer i:nth-child(5) {
  left: 86%;
  animation-delay: -2.5s;
}

.mv-dark-aura {
  position: absolute;
  z-index: 0;
  inset: -12%;
  border-radius: 50%;
  pointer-events: none;
  background:
    radial-gradient(
      circle at 50% 58%,
      rgb(59 7 100 / 0.62) 0 18%,
      rgb(91 33 182 / 0.38) 38%,
      rgb(76 29 149 / 0.16) 58%,
      transparent 74%
    ),
    radial-gradient(circle at 38% 42%, rgb(109 40 217 / 0.28) 0 24%, transparent 62%);
  filter: blur(4px);
  animation: mv-dark-aura-pulse 3s ease-in-out infinite;
}

/* 官方 anim_dark 是 30 帧 / 3s 循环的烟团；这里用 3 层错峰烟团还原同样的节奏 */
.mv-dark-smoke {
  position: absolute;
  left: 50%;
  bottom: 6%;
  width: 74%;
  opacity: 0;
  object-fit: contain;
  pointer-events: none;
  filter: sepia(1) saturate(2.4) hue-rotate(225deg) brightness(0.42);
  mix-blend-mode: multiply;
  transform-origin: 50% 78%;
  animation: mv-dark-puff 3s ease-in-out infinite;
}

.mv-dark-smoke:nth-child(2) {
  animation-delay: -1s;
}

.mv-dark-smoke:nth-child(3) {
  animation-delay: -2s;
}

.mv-dark-particle {
  position: absolute;
  width: 12%;
  opacity: 0;
  object-fit: contain;
  pointer-events: none;
  filter: sepia(1) saturate(3) hue-rotate(220deg) brightness(0.7);
  animation: mv-particle-flicker 2.4s ease-in-out infinite;
}

.mv-dark-particle:nth-child(4) {
  left: 18%;
  top: 30%;
}
.mv-dark-particle:nth-child(5) {
  right: 14%;
  bottom: 24%;
  animation-delay: -0.8s;
}
.mv-dark-particle:nth-child(6) {
  left: 46%;
  bottom: 8%;
  animation-delay: -1.6s;
}

.mv-moist-layer i {
  position: absolute;
  top: -4px;
  width: 2px;
  height: 4px;
  border-radius: 50% 50% 55% 55%;
  background: rgb(56 189 248 / 0.9);
  box-shadow: 0 0 1px rgb(255 255 255 / 0.85);
  animation: mv-drop-fall 2.4s linear infinite;
}

.mv-moist-layer i:nth-child(1) {
  left: 15%;
}
.mv-moist-layer i:nth-child(2) {
  left: 39%;
  animation-delay: -0.8s;
}
.mv-moist-layer i:nth-child(3) {
  left: 63%;
  animation-delay: -0.4s;
}
.mv-moist-layer i:nth-child(4) {
  left: 84%;
  animation-delay: -1.2s;
}

.mv-lightning-layer {
  z-index: 4;
  overflow: visible;
}

.mv-lightning-frame {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 140%;
  height: 140%;
  object-fit: contain;
  opacity: 0;
  transform: translate(-50%, -50%);
  animation: mv-lightning-frame 1s steps(1, end) infinite;
}

.mv-lightning-frame-2 {
  animation-delay: -0.75s;
}
.mv-lightning-frame-3 {
  animation-delay: -0.5s;
}
.mv-lightning-frame-4 {
  animation-delay: -0.25s;
}

@keyframes mv-golden-glow {
  0%,
  100% {
    filter: sepia(1) saturate(3.6) hue-rotate(345deg) brightness(1.08) contrast(1.08)
      drop-shadow(0 0 2px rgb(250 204 21 / 0.72));
  }
  50% {
    filter: sepia(1) saturate(4.8) hue-rotate(350deg) brightness(1.2) contrast(1.12)
      drop-shadow(0 0 5px rgb(245 158 11 / 0.98));
  }
}

@keyframes mv-aura-pulse {
  0%,
  100% {
    opacity: 0.62;
    transform: scale(0.88);
  }
  50% {
    opacity: 1;
    transform: scale(1.08);
  }
}

@keyframes mv-sparkle-orbit {
  to {
    transform: rotate(360deg);
  }
}

@keyframes mv-sparkle-blink {
  0%,
  100% {
    opacity: 0.2;
    transform: scale(0.55);
  }
  50% {
    opacity: 1;
    transform: scale(1.25);
  }
}

@keyframes mv-frozen-glow {
  0%,
  100% {
    filter: saturate(0.72) hue-rotate(72deg) brightness(1.13) contrast(1.04)
      drop-shadow(0 0 2px rgb(125 211 252 / 0.78));
  }
  50% {
    filter: saturate(0.62) hue-rotate(82deg) brightness(1.24) contrast(1.08) drop-shadow(0 0 4px rgb(56 189 248 / 0.94));
  }
}

@keyframes mv-crystal-twinkle {
  0%,
  100% {
    opacity: 0.24;
    transform: scale(0.65) rotate(0);
  }
  50% {
    opacity: 1;
    transform: scale(1.2) rotate(45deg);
  }
}

@keyframes mv-heart-rise {
  0% {
    opacity: 0;
    transform: translateY(2px) scale(0.7) rotate(-8deg);
  }
  28% {
    opacity: 0.95;
  }
  100% {
    opacity: 0;
    transform: translateY(-16px) scale(1.15) rotate(10deg);
  }
}

@keyframes mv-dark-aura-pulse {
  0%,
  100% {
    opacity: 0.55;
    transform: scale(0.9);
  }
  50% {
    opacity: 0.85;
    transform: scale(1.06);
  }
}

@keyframes mv-dark-puff {
  0% {
    opacity: 0;
    transform: translateX(-50%) translateY(5px) scale(0.62);
  }
  32% {
    opacity: 0.34;
    transform: translateX(-50%) translateY(0) scale(0.92);
  }
  66% {
    opacity: 0.16;
    transform: translateX(-50%) translateY(-5px) scale(1.06);
  }
  100% {
    opacity: 0;
    transform: translateX(-50%) translateY(-9px) scale(1.14);
  }
}

@keyframes mv-dark-pulse {
  0%,
  100% {
    filter: saturate(0.78) brightness(0.82) contrast(1.06) hue-rotate(8deg) drop-shadow(0 0 2px rgb(76 29 149 / 0.42));
  }
  50% {
    filter: saturate(0.84) brightness(0.88) contrast(1.08) hue-rotate(13deg) drop-shadow(0 0 3px rgb(109 40 217 / 0.52));
  }
}

@keyframes mv-smoke-drift {
  0%,
  100% {
    opacity: 0;
    transform: translateY(3px) scale(0.72) rotate(-8deg);
  }
  35% {
    opacity: 0.32;
  }
  65% {
    opacity: 0.2;
    transform: translateY(-4px) scale(1.04) rotate(6deg);
  }
}

@keyframes mv-particle-flicker {
  0%,
  100% {
    opacity: 0;
    transform: translateY(3px) scale(0.55);
  }
  45% {
    opacity: 0.7;
    transform: translateY(-2px) scale(0.9);
  }
  70% {
    opacity: 0.18;
    transform: translateY(-5px) scale(0.7);
  }
}

@keyframes mv-drop-fall {
  0% {
    opacity: 0;
    transform: translateY(0);
  }
  15% {
    opacity: 0.9;
  }
  80% {
    opacity: 0.9;
  }
  100% {
    opacity: 0;
    transform: translateY(28px);
  }
}

@keyframes mv-lightning-frame {
  0%,
  24.99% {
    opacity: 1;
  }
  25%,
  100% {
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .mv-stage > :deep(img),
  .mv-aura,
  .mv-sparkles,
  .mv-sparkles i,
  .mv-frozen-layer i,
  .mv-love-layer i,
  .mv-dark-particle,
  .mv-moist-layer i,
  .mv-lightning-frame {
    animation: none;
  }

  /*
   * 系统关掉动画后不能只剩一张普通作物图，否则变异在视觉上直接消失了。
   * 这里给每种变异留一个静态可辨识的模样：整图滤镜 + 少量静止粒子。
   */
  .mv-golden > :deep(img) {
    filter: sepia(1) saturate(4.2) hue-rotate(348deg) brightness(1.14) contrast(1.1)
      drop-shadow(0 0 4px rgb(250 204 21 / 0.8));
  }

  .mv-frozen > :deep(img) {
    filter: saturate(0.72) hue-rotate(72deg) brightness(1.12) contrast(1.04)
      drop-shadow(0 0 3px rgb(125 211 252 / 0.78));
  }

  .mv-dark > :deep(img) {
    filter: saturate(0.78) brightness(0.84) contrast(1.06) hue-rotate(8deg) drop-shadow(0 0 3px rgb(76 29 149 / 0.5));
  }

  .mv-aura {
    opacity: 0.8;
    transform: scale(0.95);
  }

  .mv-sparkles i {
    opacity: 0.9;
    transform: scale(1);
  }

  .mv-frozen-layer i {
    opacity: 0.9;
    transform: scale(1);
  }

  .mv-love-layer i {
    opacity: 0.85;
    transform: none;
  }

  /* 粒子只留一个，避免静态画面糊成一团 */
  .mv-dark-smoke {
    display: none;
  }

  .mv-dark-smoke:nth-child(1) {
    display: block;
    opacity: 0.26;
    transform: translateX(-50%) scale(0.95);
  }

  .mv-dark-particle {
    display: none;
  }

  .mv-dark-particle:nth-child(4) {
    display: block;
    opacity: 0.5;
    transform: scale(0.9);
  }

  .mv-dark-aura {
    opacity: 0.7;
    transform: scale(0.95);
  }

  .mv-moist-layer i {
    opacity: 0.9;
    transform: translateY(10px);
  }

  .mv-lightning-frame-1 {
    opacity: 1;
  }
}
</style>
