const STORAGE_KEY = "seating-plan-v1";
const SAVE_DEBOUNCE_MS = 1500;

/**
 * Generates a compact unique identifier with a readable prefix.
 */
export function makeId(prefix = "id") {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function createEmptyPlan(name) {
  const now = Date.now();
  return {
    id: makeId("plan"),
    name: name.trim() || "Untitled plan",
    createdAt: now,
    updatedAt: now,
    config: {
      tableShape: "circle",
      minPerTable: 6,
      maxPerTable: 8,
    },
    columns: [],
    people: [],
    overrides: [],
    history: [],
  };
}

function normalizeState(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.plans)) {
    return { activePlanId: null, plans: [] };
  }
  const plans = raw.plans
    .filter((p) => p && typeof p === "object" && typeof p.id === "string")
    .map((p) => ({
      id: p.id,
      name: typeof p.name === "string" && p.name.trim() ? p.name : "Untitled plan",
      createdAt: Number(p.createdAt) || Date.now(),
      updatedAt: Number(p.updatedAt) || Date.now(),
      config: {
        tableShape: ["circle", "bench", "square"].includes(p.config?.tableShape)
          ? p.config.tableShape
          : "circle",
        minPerTable: Number.isFinite(Number(p.config?.minPerTable))
          ? Math.max(1, Math.trunc(Number(p.config.minPerTable)))
          : 6,
        maxPerTable: Number.isFinite(Number(p.config?.maxPerTable))
          ? Math.max(1, Math.trunc(Number(p.config.maxPerTable)))
          : 8,
      },
      columns: Array.isArray(p.columns)
        ? p.columns.map((c) => ({
            id: typeof c.id === "string" ? c.id : makeId("col"),
            name: typeof c.name === "string" ? c.name : "",
            behaviour: ["ignore", "disperse", "contain", "partner"].includes(c.behaviour)
              ? c.behaviour
              : "ignore",
          }))
        : [],
      people: Array.isArray(p.people)
        ? p.people.map((person) => ({
            id: typeof person.id === "string" ? person.id : makeId("p"),
            name: typeof person.name === "string" ? person.name : "",
            values:
              person.values && typeof person.values === "object"
                ? { ...person.values }
                : {},
          }))
        : [],
      overrides: Array.isArray(p.overrides)
        ? p.overrides.map((ov) => ({
            id: typeof ov.id === "string" ? ov.id : makeId("ov"),
            personAId: typeof ov.personAId === "string" ? ov.personAId : "",
            personBId: typeof ov.personBId === "string" ? ov.personBId : "",
            type: ["same_table", "next_to", "different_table", "not_next_to"].includes(
              ov.type
            )
              ? ov.type
              : "same_table",
          }))
        : [],
      history: Array.isArray(p.history) ? p.history : [],
    }));

  const activeExists = plans.some((p) => p.id === raw.activePlanId);
  return {
    activePlanId: activeExists ? raw.activePlanId : plans[0]?.id ?? null,
    plans,
  };
}

/**
 * Creates a localStorage-backed store for seating plans with silent debounced auto-save.
 */
export function createStore() {
  let state = { activePlanId: null, plans: [] };
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      state = normalizeState(JSON.parse(saved));
    }
  } catch {
    state = { activePlanId: null, plans: [] };
  }

  let saveTimer = null;
  let dirty = false;

  function writeNow() {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    dirty = false;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors silently; state remains live in memory.
    }
  }

  function scheduleSave(planId) {
    if (planId) {
      const plan = state.plans.find((p) => p.id === planId);
      if (plan) plan.updatedAt = Date.now();
    }
    dirty = true;
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
    }
    saveTimer = setTimeout(writeNow, SAVE_DEBOUNCE_MS);
  }

  function flushPendingSave() {
    if (dirty || saveTimer !== null) {
      writeNow();
    }
  }

  if (typeof window !== "undefined") {
    window.addEventListener("beforeunload", flushPendingSave);
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        flushPendingSave();
      }
    });
  }

  return {
    getState() {
      return state;
    },

    getActivePlan() {
      return state.plans.find((p) => p.id === state.activePlanId) ?? null;
    },

    getPlan(planId) {
      return state.plans.find((p) => p.id === planId) ?? null;
    },

    setActivePlan(planId) {
      if (state.plans.some((p) => p.id === planId)) {
        state.activePlanId = planId;
        writeNow();
      }
    },

    createPlan(name) {
      const plan = createEmptyPlan(name);
      state.plans.unshift(plan);
      state.activePlanId = plan.id;
      writeNow();
      return plan;
    },

    renamePlan(planId, name) {
      const plan = state.plans.find((p) => p.id === planId);
      if (!plan) return null;
      const trimmed = name.trim();
      if (!trimmed) return plan;
      plan.name = trimmed;
      plan.updatedAt = Date.now();
      writeNow();
      return plan;
    },

    deletePlan(planId) {
      const idx = state.plans.findIndex((p) => p.id === planId);
      if (idx === -1) return;
      state.plans.splice(idx, 1);
      if (state.activePlanId === planId) {
        state.activePlanId = state.plans[idx]?.id ?? state.plans[idx - 1]?.id ?? null;
      }
      writeNow();
    },

    addHistoryEntry(planId, entry) {
      const plan = state.plans.find((p) => p.id === planId);
      if (!plan) return;
      plan.history.unshift(entry);
      plan.updatedAt = Date.now();
      writeNow();
    },

    scheduleSave,
    flushPendingSave,
  };
}
