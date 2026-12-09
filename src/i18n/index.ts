import { computed } from "vue";
import { useAppStore } from "../stores/app";
import type { ConnectionState } from "../types/port";
import {
  resolveLocale,
  translate,
  stateLabel,
  type Params,
  type TranslationKey,
} from "./messages";
export * from "./messages";

export function useI18n() {
  const store = useAppStore();
  const locale = computed(() => resolveLocale(store.settings.language));
  return {
    locale,
    t: (key: TranslationKey, params?: Params) =>
      translate(locale.value, key, params),
    state: (value: ConnectionState | null) => stateLabel(locale.value, value),
  };
}
