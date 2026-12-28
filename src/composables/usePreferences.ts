import { computed, onMounted, onScopeDispose, onUnmounted, ref, watch } from 'vue'
import {
  CHAT_WIDTH_PRESETS,
  GOAL_AUTO_RETRY_DEFAULT_MAX_ATTEMPTS,
  GOAL_AUTO_RETRY_ENABLED_KEY,
  GOAL_AUTO_RETRY_MAX_ATTEMPTS_KEY,
  KEEP_SCREEN_AWAKE_KEY,
  RESTORE_LAST_CHAT_KEY,
  SHOW_CONTEXT_WINDOW_USAGE_KEY,
  WHISPER_LANGUAGES,
} from '../app/appConfig'
import {
  loadBoolPref,
  loadChatWidthPref,
  loadCodeBlockScrollbarsPref,
  loadDarkModePref,
  loadDictationAutoSendPref,
  loadDictationClickToTogglePref,
  loadDictationEnabledPref,
  loadDictationLanguagePref,
  loadGoalAutoRetryEnabledPref,
  loadGoalAutoRetryMaxAttemptsPref,
  loadInProgressSendModePref,
  loadSendWithEnterPref,
  loadTextAnimationsPref,
  normalizeToWhisperLanguage,
  normalizeGoalAutoRetryMaxAttempts,
  saveBoolPref,
  saveChatWidthPref,
  saveCodeBlockScrollbarsPref,
  saveDarkModePref,
  saveDictationAutoSendPref,
  saveDictationClickToTogglePref,
  saveDictationEnabledPref,
  saveDictationLanguagePref,
  saveGoalAutoRetryEnabledPref,
  saveGoalAutoRetryMaxAttemptsPref,
  saveInProgressSendModePref,
  saveSendWithEnterPref,
  saveTextAnimationsPref,
} from '../app/preferences'
import type { ChatWidthMode, DarkModePreference, InProgressSendMode } from '../app/appTypes'
import { applyPwaThemeColor, resolvePwaThemeColor } from '../utils/pwaTheme'
import { t } from './useUiLanguage'

export function useGoalAutoRetryPreferences() {
  const goalAutoRetryMaxAttempts = ref(loadGoalAutoRetryMaxAttemptsPref())
  const goalAutoRetryEnabled = ref(goalAutoRetryMaxAttempts.value > 0 && loadGoalAutoRetryEnabledPref())

  function toggleGoalAutoRetry(): void {
    if (goalAutoRetryMaxAttempts.value === 0) setGoalAutoRetryMaxAttempts(GOAL_AUTO_RETRY_DEFAULT_MAX_ATTEMPTS)
    goalAutoRetryEnabled.value = !goalAutoRetryEnabled.value
    saveGoalAutoRetryEnabledPref(goalAutoRetryEnabled.value)
  }

  function setGoalAutoRetryMaxAttempts(value: number): void {
    const next = normalizeGoalAutoRetryMaxAttempts(value)
    goalAutoRetryMaxAttempts.value = next
    saveGoalAutoRetryMaxAttemptsPref(next)
    if (next === 0) {
      goalAutoRetryEnabled.value = false
      saveGoalAutoRetryEnabledPref(false)
    }
  }

  // The retry scheduler reads localStorage at dispatch time, including changes from another tab.
  function syncFromStorage(event: StorageEvent): void {
    if (event.storageArea !== window.localStorage || (event.key !== null
      && event.key !== GOAL_AUTO_RETRY_ENABLED_KEY && event.key !== GOAL_AUTO_RETRY_MAX_ATTEMPTS_KEY)) return
    goalAutoRetryMaxAttempts.value = loadGoalAutoRetryMaxAttemptsPref()
    goalAutoRetryEnabled.value = goalAutoRetryMaxAttempts.value > 0 && loadGoalAutoRetryEnabledPref()
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', syncFromStorage)
    onScopeDispose(() => window.removeEventListener('storage', syncFromStorage))
  }
  return { goalAutoRetryEnabled, goalAutoRetryMaxAttempts, toggleGoalAutoRetry, setGoalAutoRetryMaxAttempts }
}

/**
 * 用户偏好设置：发送方式、外观、聊天宽度、动画、语音听写等。
 * 状态读写均落地到 localStorage；暗色模式的系统主题监听在此自管。
 */
export function usePreferences() {
  const sendWithEnter = ref(loadSendWithEnterPref())
  const inProgressSendMode = ref<InProgressSendMode>(loadInProgressSendModePref())
  const darkMode = ref<DarkModePreference>(loadDarkModePref())
  const restoreLastChat = ref(loadBoolPref(RESTORE_LAST_CHAT_KEY, false))
  const showContextWindowUsage = ref(loadBoolPref(SHOW_CONTEXT_WINDOW_USAGE_KEY, true))
  const keepScreenAwake = ref(loadBoolPref(KEEP_SCREEN_AWAKE_KEY, false))
  const goalAutoRetry = useGoalAutoRetryPreferences()
  watch(restoreLastChat, value => saveBoolPref(RESTORE_LAST_CHAT_KEY, value))
  watch(showContextWindowUsage, value => saveBoolPref(SHOW_CONTEXT_WINDOW_USAGE_KEY, value))
  watch(keepScreenAwake, value => saveBoolPref(KEEP_SCREEN_AWAKE_KEY, value))
  const chatWidth = ref<ChatWidthMode>(loadChatWidthPref())
  const codeBlockScrollbarsEnabled = ref(loadCodeBlockScrollbarsPref())
  const textAnimationsEnabled = ref(loadTextAnimationsPref())
  const dictationEnabled = ref(loadDictationEnabledPref())
  const dictationClickToToggle = ref(loadDictationClickToTogglePref())
  const dictationAutoSend = ref(loadDictationAutoSendPref())
  const dictationLanguage = ref(loadDictationLanguagePref())

  const darkModeMediaQuery = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null
  const chatWidthLabel = computed(() => t(CHAT_WIDTH_PRESETS[chatWidth.value].label))
  const dictationLanguageOptions = computed(() => buildDictationLanguageOptions())

  function toggleSendWithEnter(): void {
    sendWithEnter.value = !sendWithEnter.value
    saveSendWithEnterPref(sendWithEnter.value)
  }

  function cycleInProgressSendMode(): void {
    inProgressSendMode.value = inProgressSendMode.value === 'steer' ? 'queue' : 'steer'
    saveInProgressSendModePref(inProgressSendMode.value)
  }

  function setDarkMode(mode: DarkModePreference): void {
    darkMode.value = mode
    saveDarkModePref(mode)
    applyDarkMode()
  }

  function cycleChatWidth(): void {
    const order: ChatWidthMode[] = ['standard', 'wide', 'extra-wide']
    const idx = order.indexOf(chatWidth.value)
    chatWidth.value = order[(idx + 1) % order.length]
    saveChatWidthPref(chatWidth.value)
  }

  function toggleCodeBlockScrollbars(): void {
    codeBlockScrollbarsEnabled.value = !codeBlockScrollbarsEnabled.value
    saveCodeBlockScrollbarsPref(codeBlockScrollbarsEnabled.value)
  }

  function toggleTextAnimations(): void {
    textAnimationsEnabled.value = !textAnimationsEnabled.value
    saveTextAnimationsPref(textAnimationsEnabled.value)
  }

  function toggleDictationEnabled(): void {
    dictationEnabled.value = !dictationEnabled.value
    saveDictationEnabledPref(dictationEnabled.value)
  }

  function toggleDictationClickToToggle(): void {
    dictationClickToToggle.value = !dictationClickToToggle.value
    saveDictationClickToTogglePref(dictationClickToToggle.value)
  }

  function toggleDictationAutoSend(): void {
    dictationAutoSend.value = !dictationAutoSend.value
    saveDictationAutoSendPref(dictationAutoSend.value)
  }

  function onDictationLanguageChange(nextValue: string): void {
    const normalized = normalizeToWhisperLanguage(nextValue.trim())
    const value = normalized || 'auto'
    dictationLanguage.value = value
    saveDictationLanguagePref(value)
  }

  function buildDictationLanguageOptions(): Array<{ value: string; label: string }> {
    const options: Array<{ value: string; label: string }> = [{ value: 'auto', label: t('Auto-detect') }]
    const seen = new Set<string>(['auto'])
    function formatLanguageLabel(value: string): string {
      const languageName = WHISPER_LANGUAGES[value] || value
      const title = languageName.charAt(0).toUpperCase() + languageName.slice(1)
      return `${title} (${value})`
    }

    for (const raw of typeof navigator !== 'undefined' ? (navigator.languages ?? []) : []) {
      const value = normalizeToWhisperLanguage(raw)
      if (!value || seen.has(value)) continue
      seen.add(value)
      options.push({
        value,
        label: `Preferred: ${formatLanguageLabel(value)}`,
      })
    }

    for (const value of Object.keys(WHISPER_LANGUAGES)) {
      if (seen.has(value)) continue
      seen.add(value)
      options.push({
        value,
        label: formatLanguageLabel(value),
      })
    }

    const current = dictationLanguage.value.trim()
    if (current && !seen.has(current)) {
      options.push({
        value: current,
        label: formatLanguageLabel(current),
      })
    }

    return options
  }

  function applyDarkMode(): void {
    const root = document.documentElement
    const prefersDark = darkModeMediaQuery?.matches ?? false
    if (darkMode.value === 'dark') {
      root.classList.add('dark')
    } else if (darkMode.value === 'light') {
      root.classList.remove('dark')
    } else {
      root.classList.toggle('dark', prefersDark)
    }
    applyPwaThemeColor(document, resolvePwaThemeColor(darkMode.value, prefersDark))
  }

  onMounted(() => {
    applyDarkMode()
    darkModeMediaQuery?.addEventListener('change', applyDarkMode)
  })

  onUnmounted(() => {
    darkModeMediaQuery?.removeEventListener('change', applyDarkMode)
  })

  return {
    sendWithEnter,
    inProgressSendMode,
    darkMode,
    restoreLastChat,
    showContextWindowUsage,
    keepScreenAwake,
    ...goalAutoRetry,
    chatWidth,
    codeBlockScrollbarsEnabled,
    textAnimationsEnabled,
    dictationEnabled,
    dictationClickToToggle,
    dictationAutoSend,
    dictationLanguage,
    chatWidthLabel,
    dictationLanguageOptions,
    toggleSendWithEnter,
    cycleInProgressSendMode,
    setDarkMode,
    cycleChatWidth,
    toggleCodeBlockScrollbars,
    toggleTextAnimations,
    toggleDictationEnabled,
    toggleDictationClickToToggle,
    toggleDictationAutoSend,
    onDictationLanguageChange,
    applyDarkMode,
  }
}
