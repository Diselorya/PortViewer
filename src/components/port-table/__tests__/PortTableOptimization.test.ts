import {
  computed,
  defineComponent,
  h,
  inject,
  provide,
  reactive,
  type ComputedRef,
} from "vue";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import PortTable from "../PortTable.vue";
import { useAppStore } from "../../../stores/app";
import { port, profile } from "../../../domain/__tests__/workbenchFixtures";
import type { PortEntry } from "../../../types/port";

// Only the external PrimeVue table viewport is replaced; PortTable's real
// rendering functions, computed dependencies and visible cell classes run.
const DataTableStub = defineComponent({
  props: ["value"],
  setup(props, { slots }) {
    provide(
      "entry",
      computed(() => props.value[0]),
    );
    return () => h("div", slots.default?.());
  },
});
const ColumnStub = defineComponent({
  props: ["field"],
  setup(props, { slots }) {
    const entry = inject<ComputedRef<PortEntry>>("entry")!;
    return () =>
      h(
        "article",
        { "data-field": props.field },
        slots.body?.({ data: entry.value }),
      );
  },
});
let wrapper: VueWrapper | undefined;
beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
});
function render() {
  wrapper = mount(PortTable, {
    global: { stubs: { DataTable: DataTableStub, Column: ColumnStub } },
  });
  return wrapper;
}

describe("rendered conditional colors remain reactive", () => {
  it("should update colors after an unrelated render and an in-place state change", async () => {
    const store = useAppStore();
    store.hasScanned = true;
    store.entries = [port()];
    store.updateSettings({
      colorRules: [
        {
          id: "listen",
          enabled: true,
          filters: { state: ["Listen"] },
          target: { kind: "row" },
          color: "blue",
        },
        {
          id: "established",
          enabled: true,
          filters: { state: ["Established"] },
          target: { kind: "row" },
          color: "red",
        },
      ],
    });
    const view = render();
    expect(view.find(".conditional-blue").exists()).toBe(true);
    store.updateSettings({ density: "comfortable" });
    await view.vm.$nextTick();
    store.entries[0]!.state = "Established";
    await view.vm.$nextTick();
    expect(view.find(".conditional-blue").exists()).toBe(false);
    expect(view.find(".conditional-red").exists()).toBe(true);
  });

  it("should update colors and service text after an in-place referenced profile change", async () => {
    const store = useAppStore();
    store.hasScanned = true;
    store.entries = [port({ service_profile_ids: ["used"] })];
    store.serviceProfiles = new Map([
      ["used", reactive(profile({ id: "used", display_name_zh: "先前服务" }))],
    ]);
    store.updateSettings({
      colorRules: [
        {
          id: "before",
          enabled: true,
          filters: { service_name: ["先前服务"] },
          target: { kind: "row" },
          color: "blue",
        },
        {
          id: "after",
          enabled: true,
          filters: { service_name: ["更新服务"] },
          target: { kind: "row" },
          color: "red",
        },
      ],
    });
    const view = render();
    expect(view.find(".conditional-blue").exists()).toBe(true);
    store.serviceProfiles.get("used")!.display_name_zh = "更新服务";
    await view.vm.$nextTick();
    expect(view.text()).toContain("更新服务");
    expect(view.find(".conditional-red").exists()).toBe(true);
  });
});
