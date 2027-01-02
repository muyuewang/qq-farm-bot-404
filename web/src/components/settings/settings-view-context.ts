import type { InjectionKey, Ref } from 'vue'

export type SettingsExpandMode = 'expand' | 'collapse' | 'expand-id'

export interface SettingsExpandCommand {
  seq: number
  mode: SettingsExpandMode
  targetId?: string
}

export interface SettingsViewContext {
  expandCommand: Ref<SettingsExpandCommand>
  searchQuery: Ref<string>
  onlyEnabled: Ref<boolean>
  setSectionVisible?: (id: string, visible: boolean) => void
}

export const SETTINGS_VIEW_CONTEXT_KEY: InjectionKey<SettingsViewContext> = Symbol('settings-view-context')
