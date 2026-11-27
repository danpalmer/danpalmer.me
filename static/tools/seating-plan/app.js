import "@material/web/all.js";
import { styles as typescaleStyles } from "@material/web/typography/md-typescale-styles.js";
import { createStore, makeId } from "./store.js";
import { renderSnapshotView } from "./visualizer.js";

if (typescaleStyles?.styleSheet) {
  document.adoptedStyleSheets = [
    ...document.adoptedStyleSheets,
    typescaleStyles.styleSheet,
  ];
}

const SOLVER_TIMEOUT_MS = 15000;
const WATCHDOG_TIMEOUT_MS = 15800;

const BEHAVIOUR_DESCRIPTIONS = {
  ignore: "Ignored by the planner — kept for reference and colour-coding.",
  disperse:
    "Spreads matching values across tables so each table has varied guests.",
  contain:
    "Keeps matching values together at the same table and avoids single-person loners.",
  partner:
    "Values reference another guest's name; partners must sit directly next to each other.",
};

const OVERRIDE_TYPES = [
  { value: "same_table", label: "Same table" },
  { value: "next_to", label: "Next to each other" },
  { value: "different_table", label: "Different tables" },
  { value: "not_next_to", label: "Not next to each other" },
];

const TABLE_SHAPES = [
  {
    value: "circle",
    name: "Circle",
    hint: "Seats wrap around in a ring",
    svg: `<svg width="34" height="28" viewBox="0 0 34 28" aria-hidden="true"><circle cx="17" cy="14" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="17" cy="2.5" r="1.8" fill="currentColor"/><circle cx="28.5" cy="14" r="1.8" fill="currentColor"/><circle cx="17" cy="25.5" r="1.8" fill="currentColor"/><circle cx="5.5" cy="14" r="1.8" fill="currentColor"/></svg>`,
  },
  {
    value: "bench",
    name: "Bench",
    hint: "Two facing sides; left/right only",
    svg: `<svg width="34" height="28" viewBox="0 0 34 28" aria-hidden="true"><rect x="4" y="9" width="26" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="9" cy="4.5" r="1.8" fill="currentColor"/><circle cx="17" cy="4.5" r="1.8" fill="currentColor"/><circle cx="25" cy="4.5" r="1.8" fill="currentColor"/><circle cx="9" cy="23.5" r="1.8" fill="currentColor"/><circle cx="17" cy="23.5" r="1.8" fill="currentColor"/><circle cx="25" cy="23.5" r="1.8" fill="currentColor"/></svg>`,
  },
  {
    value: "square",
    name: "Square",
    hint: "4 sides wrapping clockwise",
    svg: `<svg width="34" height="28" viewBox="0 0 34 28" aria-hidden="true"><rect x="9" y="6" width="16" height="16" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="17" cy="2.5" r="1.8" fill="currentColor"/><circle cx="29" cy="14" r="1.8" fill="currentColor"/><circle cx="17" cy="25.5" r="1.8" fill="currentColor"/><circle cx="5" cy="14" r="1.8" fill="currentColor"/></svg>`,
  },
];

const store = createStore();

let activeTab = "edit";
let selectedHistoryId = null;
let colorColumnId = "";
let isPlanning = false;
let worker = null;

const els = {
  sidebar: document.querySelector(".sidebar"),
  sidebarBackdrop: document.getElementById("sidebarBackdrop"),
  mobileMenuBtn: document.getElementById("mobileMenuBtn"),
  newPlanBtn: document.getElementById("newPlanBtn"),
  emptyNewBtn: document.getElementById("emptyNewBtn"),
  planList: document.getElementById("planList"),
  activePlanTitle: document.getElementById("activePlanTitle"),
  renameActiveBtn: document.getElementById("renameActiveBtn"),
  tabsBar: document.getElementById("tabsBar"),
  tabEdit: document.getElementById("tabEdit"),
  tabPlan: document.getElementById("tabPlan"),
  runPlanBtn: document.getElementById("runPlanBtn"),
  runPlanIcon: document.getElementById("runPlanIcon"),
  runPlanSpinner: document.getElementById("runPlanSpinner"),
  runPlanLabel: document.getElementById("runPlanLabel"),
  emptyState: document.getElementById("emptyState"),
  editView: document.getElementById("editView"),
  planView: document.getElementById("planView"),
  planCanvas: document.getElementById("planCanvas"),
  historyCount: document.getElementById("historyCount"),
  historyList: document.getElementById("historyList"),
  dialog: document.getElementById("planDialog"),
  dialogForm: document.getElementById("dialogForm"),
  dialogTitle: document.getElementById("dialogTitle"),
  dialogMessage: document.getElementById("dialogMessage"),
  dialogInput: document.getElementById("dialogInput"),
  dialogCancelBtn: document.getElementById("dialogCancelBtn"),
  dialogConfirmBtn: document.getElementById("dialogConfirmBtn"),
};

// -------------------- Material Web Helpers --------------------

function createMdSelect({ label, ariaLabel, value, options, onChange, dataAttrs = {} }) {
  const select = document.createElement("md-outlined-select");
  if (label) select.label = label;
  if (ariaLabel) select.setAttribute("aria-label", ariaLabel);
  for (const [k, v] of Object.entries(dataAttrs)) {
    select.dataset[k] = v;
  }

  for (const item of options) {
    const opt = document.createElement("md-select-option");
    opt.value = item.value;
    if (item.value === value) {
      opt.selected = true;
      opt.setAttribute("selected", "");
    }
    const headline = document.createElement("div");
    headline.slot = "headline";
    headline.textContent = item.label;
    opt.appendChild(headline);
    select.appendChild(opt);
  }

  select.addEventListener("change", () => onChange(select.value));
  return select;
}

/**
 * Updates Section 3 labels and aria attributes immediately whenever a column is renamed.
 */
function syncColumnName(colId, rawName) {
  const displayName = (rawName || "").trim() || "Untitled column";
  document
    .querySelectorAll(`[data-col-label="${CSS.escape(colId)}"]`)
    .forEach((el) => {
      el.textContent = displayName;
    });
  document
    .querySelectorAll(`[data-col-select="${CSS.escape(colId)}"]`)
    .forEach((el) => {
      el.setAttribute("aria-label", `Behaviour for ${displayName}`);
    });
  document
    .querySelectorAll(`[data-col-del="${CSS.escape(colId)}"]`)
    .forEach((el) => {
      el.setAttribute("aria-label", `Remove column ${displayName}`);
    });
}

// -------------------- Dialog Helpers --------------------

let dialogResolver = null;

function openDialog({
  title,
  message = "",
  showInput = false,
  inputValue = "",
  confirmLabel = "Save",
  danger = false,
}) {
  els.dialogTitle.textContent = title;
  if (message) {
    els.dialogMessage.textContent = message;
    els.dialogMessage.hidden = false;
  } else {
    els.dialogMessage.hidden = true;
  }

  els.dialogInput.hidden = !showInput;
  els.dialogInput.value = inputValue;
  els.dialogInput.required = showInput;
  els.dialogConfirmBtn.textContent = confirmLabel;
  els.dialogConfirmBtn.classList.toggle("danger-filled", !!danger);

  els.dialog.open = true;
  requestAnimationFrame(() => {
    if (showInput) {
      els.dialogInput.focus();
      els.dialogInput.select?.();
    } else {
      els.dialogConfirmBtn.focus();
    }
  });

  return new Promise((resolve) => {
    dialogResolver = resolve;
  });
}

function finishDialog(result) {
  if (els.dialog.open) {
    els.dialog.open = false;
  }
  if (dialogResolver) {
    const res = dialogResolver;
    dialogResolver = null;
    res(result);
  }
}

els.dialogForm.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!els.dialogInput.hidden) {
    const val = (els.dialogInput.value || "").trim();
    if (!val) {
      els.dialogInput.focus();
      return;
    }
    finishDialog(val);
  } else {
    finishDialog(true);
  }
});

els.dialogCancelBtn.addEventListener("click", () => finishDialog(null));
els.dialog.addEventListener("cancel", (e) => {
  e.preventDefault();
  finishDialog(null);
});
els.dialog.addEventListener("closed", () => {
  if (dialogResolver) {
    const res = dialogResolver;
    dialogResolver = null;
    res(null);
  }
});

async function promptNewPlan() {
  const name = await openDialog({
    title: "New seating plan",
    showInput: true,
    inputValue: "",
    confirmLabel: "Create",
  });
  if (!name) return;
  store.createPlan(name);
  activeTab = "edit";
  selectedHistoryId = null;
  colorColumnId = "";
  closeMobileSidebar();
  renderAll();
}

async function promptRenamePlan(planId) {
  const plan = store.getPlan(planId);
  if (!plan) return;
  const name = await openDialog({
    title: "Rename seating plan",
    showInput: true,
    inputValue: plan.name,
    confirmLabel: "Rename",
  });
  if (!name) return;
  store.renamePlan(planId, name);
  renderSidebar();
  renderTopbar();
}

async function promptDeletePlan(planId) {
  const plan = store.getPlan(planId);
  if (!plan) return;
  const confirmed = await openDialog({
    title: "Delete seating plan",
    message: `Delete "${plan.name}" and its ${plan.history.length} saved plan history item(s)? This cannot be undone.`,
    showInput: false,
    confirmLabel: "Delete",
    danger: true,
  });
  if (!confirmed) return;
  store.deletePlan(planId);
  const next = store.getActivePlan();
  selectedHistoryId = next?.history?.[0]?.id ?? null;
  colorColumnId = "";
  renderAll();
}

// -------------------- Mobile Sidebar --------------------

function closeMobileSidebar() {
  els.sidebar.classList.remove("open");
  els.sidebarBackdrop.hidden = true;
}

els.mobileMenuBtn.addEventListener("click", () => {
  const open = els.sidebar.classList.toggle("open");
  els.sidebarBackdrop.hidden = !open;
});
els.sidebarBackdrop.addEventListener("click", closeMobileSidebar);

// -------------------- Topbar & Sidebar Rendering --------------------

function renderSidebar() {
  const { plans, activePlanId } = store.getState();
  els.planList.innerHTML = "";

  if (plans.length === 0) {
    const empty = document.createElement("div");
    empty.className = "sidebar-empty md-typescale-body-small";
    empty.textContent = "No seating plans yet.";
    els.planList.appendChild(empty);
    return;
  }

  for (const plan of plans) {
    const item = document.createElement("md-list-item");
    item.type = "button";
    item.className = `plan-nav-item${plan.id === activePlanId ? " active" : ""}`;

    const headline = document.createElement("div");
    headline.slot = "headline";
    headline.textContent = plan.name;

    const guestCount = plan.people.filter((p) => p.name.trim()).length;
    const supporting = document.createElement("div");
    supporting.slot = "supporting-text";
    supporting.textContent = `${guestCount} guest${guestCount === 1 ? "" : "s"}`;

    const actions = document.createElement("div");
    actions.slot = "end";
    actions.className = "plan-nav-actions";

    const renameBtn = document.createElement("md-icon-button");
    renameBtn.title = "Rename";
    renameBtn.ariaLabel = `Rename ${plan.name}`;
    renameBtn.innerHTML = `<md-icon>edit</md-icon>`;
    renameBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    renameBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      promptRenamePlan(plan.id);
    });

    const delBtn = document.createElement("md-icon-button");
    delBtn.className = "danger-icon";
    delBtn.title = "Delete";
    delBtn.ariaLabel = `Delete ${plan.name}`;
    delBtn.innerHTML = `<md-icon>delete</md-icon>`;
    delBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      promptDeletePlan(plan.id);
    });

    actions.append(renameBtn, delBtn);
    item.append(headline, supporting, actions);

    item.addEventListener("click", () => {
      if (isPlanning) return;
      store.flushPendingSave();
      store.setActivePlan(plan.id);
      selectedHistoryId = plan.history[0]?.id ?? null;
      colorColumnId = "";
      closeMobileSidebar();
      renderAll();
    });

    els.planList.appendChild(item);
  }
}

function renderTopbar() {
  const plan = store.getActivePlan();
  if (!plan) {
    els.activePlanTitle.textContent = "Seating Plans";
    els.renameActiveBtn.hidden = true;
    els.tabsBar.hidden = true;
    els.runPlanBtn.hidden = true;
    return;
  }

  els.activePlanTitle.textContent = plan.name;
  els.renameActiveBtn.hidden = false;
  els.tabsBar.hidden = false;
  els.runPlanBtn.hidden = false;

  const targetIndex = activeTab === "plan" ? 1 : 0;
  if (els.tabsBar.activeTabIndex !== targetIndex) {
    els.tabsBar.activeTabIndex = targetIndex;
  }
  els.tabEdit.active = activeTab === "edit";
  els.tabPlan.active = activeTab === "plan";

  els.runPlanBtn.disabled = isPlanning;
  els.runPlanIcon.hidden = isPlanning;
  els.runPlanSpinner.hidden = !isPlanning;
  els.runPlanLabel.textContent = isPlanning
    ? "Planning…"
    : plan.history.length > 0
      ? "Re-plan"
      : "Make plan";
}

// -------------------- Edit Tab Rendering (4 Sections) --------------------

function renderEditView() {
  const plan = store.getActivePlan();
  if (!plan) return;
  els.editView.innerHTML = "";

  // Section 1: Basic Configuration
  const sec1 = document.createElement("section");
  sec1.className = "card";
  sec1.innerHTML = `
    <div class="section-head">
      <div>
        <h2 class="section-title md-typescale-title-medium">1. Basic configuration</h2>
        <p class="section-sub md-typescale-body-medium">Choose table shape and guest limits per table.</p>
      </div>
    </div>
  `;
  const configGrid = document.createElement("div");
  configGrid.className = "config-grid";

  const shapeWrap = document.createElement("div");
  shapeWrap.innerHTML = `<span class="field-label md-typescale-label-large">Table shape</span>`;
  const shapeOptions = document.createElement("div");
  shapeOptions.className = "shape-options";

  for (const shape of TABLE_SHAPES) {
    const label = document.createElement("label");
    const isSelected = plan.config.tableShape === shape.value;
    label.className = `shape-card${isSelected ? " selected" : ""}`;
    label.innerHTML = `
      <md-ripple></md-ripple>
      ${shape.svg}
      <div class="shape-radio-row">
        <md-radio name="tableShape" value="${shape.value}" ${isSelected ? "checked" : ""}></md-radio>
        <span class="shape-name md-typescale-label-large">${shape.name}</span>
      </div>
      <span class="shape-hint">${shape.hint}</span>
    `;

    const radio = label.querySelector("md-radio");
    const selectShape = () => {
      plan.config.tableShape = shape.value;
      store.scheduleSave(plan.id);
      shapeOptions.querySelectorAll(".shape-card").forEach((cardEl) => {
        const r = cardEl.querySelector("md-radio");
        const active = r.value === shape.value;
        r.checked = active;
        cardEl.classList.toggle("selected", active);
      });
    };

    radio.addEventListener("change", () => {
      if (radio.checked) selectShape();
    });
    label.addEventListener("click", (e) => {
      if (e.target !== radio) selectShape();
    });

    shapeOptions.appendChild(label);
  }
  shapeWrap.appendChild(shapeOptions);

  const sizeWrap = document.createElement("div");
  sizeWrap.className = "size-inputs";

  const minInput = document.createElement("md-outlined-text-field");
  minInput.id = "minPerTableInput";
  minInput.type = "number";
  minInput.min = "1";
  minInput.max = "100";
  minInput.label = "Min people per table";
  minInput.value = String(plan.config.minPerTable);
  minInput.addEventListener("input", () => {
    const val = parseInt(minInput.value, 10);
    if (Number.isFinite(val) && val >= 1) {
      plan.config.minPerTable = val;
      store.scheduleSave(plan.id);
    }
  });

  const maxInput = document.createElement("md-outlined-text-field");
  maxInput.id = "maxPerTableInput";
  maxInput.type = "number";
  maxInput.min = "1";
  maxInput.max = "100";
  maxInput.label = "Max people per table";
  maxInput.value = String(plan.config.maxPerTable);
  maxInput.addEventListener("input", () => {
    const val = parseInt(maxInput.value, 10);
    if (Number.isFinite(val) && val >= 1) {
      plan.config.maxPerTable = val;
      store.scheduleSave(plan.id);
    }
  });

  sizeWrap.append(minInput, maxInput);
  configGrid.append(shapeWrap, sizeWrap);
  sec1.appendChild(configGrid);

  // Section 2: People Spreadsheet
  const sec2 = document.createElement("section");
  sec2.className = "card";
  const sec2Head = document.createElement("div");
  sec2Head.className = "section-head";
  sec2Head.innerHTML = `
    <div>
      <h2 class="section-title md-typescale-title-medium">2. People</h2>
      <p class="section-sub md-typescale-body-medium">Enter guest names (required) and any extra columns for grouping, dispersing, or partners.</p>
    </div>
  `;
  const sec2Actions = document.createElement("div");
  sec2Actions.className = "section-actions";

  const sheetContainer = document.createElement("div");
  sheetContainer.className = "sheet-wrap";

  const behaviourContainer = document.createElement("div");
  behaviourContainer.className = "behaviour-list";

  const overridesContainer = document.createElement("div");
  overridesContainer.className = "overrides-list";

  const addColBtn = document.createElement("md-outlined-button");
  addColBtn.type = "button";
  addColBtn.innerHTML = `<md-icon slot="icon">view_column</md-icon>Add column`;
  addColBtn.addEventListener("click", () => {
    const idx = plan.columns.length + 1;
    plan.columns.push({
      id: makeId("col"),
      name: `Column ${idx}`,
      behaviour: "ignore",
    });
    store.scheduleSave(plan.id);
    renderPeopleTable(plan, sheetContainer, behaviourContainer, overridesContainer);
    renderBehavioursList(plan, behaviourContainer, sheetContainer, overridesContainer);
  });

  const addPersonBtn = document.createElement("md-filled-tonal-button");
  addPersonBtn.type = "button";
  addPersonBtn.innerHTML = `<md-icon slot="icon">person_add</md-icon>Add person`;
  addPersonBtn.addEventListener("click", () => {
    const newPerson = { id: makeId("p"), name: "", values: {} };
    plan.people.push(newPerson);
    store.scheduleSave(plan.id);
    renderPeopleTable(plan, sheetContainer, behaviourContainer, overridesContainer);
    renderOverridesList(plan, overridesContainer);
    renderSidebar();
    const lastRowInput = sheetContainer.querySelector(
      `tr[data-person-id="${newPerson.id}"] input.cell-name-input`
    );
    if (lastRowInput) lastRowInput.focus();
  });

  sec2Actions.append(addColBtn, addPersonBtn);
  sec2Head.appendChild(sec2Actions);
  sec2.append(sec2Head, sheetContainer);

  // Section 3: Column Behaviour
  const sec3 = document.createElement("section");
  sec3.className = "card";
  sec3.innerHTML = `
    <div class="section-head">
      <div>
        <h2 class="section-title md-typescale-title-medium">3. Column behaviour</h2>
        <p class="section-sub md-typescale-body-medium">Choose how the planner treats each custom column.</p>
      </div>
    </div>
  `;
  sec3.appendChild(behaviourContainer);

  // Section 4: Overrides
  const sec4 = document.createElement("section");
  sec4.className = "card";
  const sec4Head = document.createElement("div");
  sec4Head.className = "section-head";
  sec4Head.innerHTML = `
    <div>
      <h2 class="section-title md-typescale-title-medium">4. Overrides</h2>
      <p class="section-sub md-typescale-body-medium">Hard constraints for specific pairs of guests.</p>
    </div>
  `;
  const addOverrideBtn = document.createElement("md-outlined-button");
  addOverrideBtn.type = "button";
  addOverrideBtn.innerHTML = `<md-icon slot="icon">add</md-icon>Add override`;
  addOverrideBtn.addEventListener("click", () => {
    plan.overrides.push({
      id: makeId("ov"),
      personAId: "",
      personBId: "",
      type: "same_table",
    });
    store.scheduleSave(plan.id);
    renderOverridesList(plan, overridesContainer);
  });
  sec4Head.appendChild(addOverrideBtn);
  sec4.append(sec4Head, overridesContainer);

  els.editView.append(sec1, sec2, sec3, sec4);

  renderPeopleTable(plan, sheetContainer, behaviourContainer, overridesContainer);
  renderBehavioursList(plan, behaviourContainer, sheetContainer, overridesContainer);
  renderOverridesList(plan, overridesContainer);
}

function renderPeopleTable(plan, sheetContainer, behaviourContainer, overridesContainer) {
  sheetContainer.innerHTML = "";
  const table = document.createElement("table");
  table.className = "sheet-table";

  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");

  const thNum = document.createElement("th");
  thNum.className = "sheet-row-num-th";
  thNum.textContent = "#";
  headRow.appendChild(thNum);

  const thName = document.createElement("th");
  thName.className = "sheet-col-name";
  thName.innerHTML = `<div class="sheet-name-header"><span>Name</span><span class="req-star" title="Required">*</span></div>`;
  headRow.appendChild(thName);

  for (const col of plan.columns) {
    const th = document.createElement("th");
    th.className = "sheet-col-custom";

    const wrap = document.createElement("div");
    wrap.className = "col-header-wrap";

    const colInput = document.createElement("input");
    colInput.type = "text";
    colInput.className = "col-header-input";
    colInput.value = col.name;
    colInput.placeholder = "Column name";
    colInput.setAttribute("aria-label", "Column name");

    const onRename = () => {
      col.name = colInput.value;
      store.scheduleSave(plan.id);
      syncColumnName(col.id, col.name);
    };
    colInput.addEventListener("input", onRename);
    colInput.addEventListener("change", onRename);

    const delColBtn = document.createElement("md-icon-button");
    delColBtn.className = "danger-icon";
    delColBtn.dataset.colDel = col.id;
    delColBtn.title = "Remove column";
    delColBtn.setAttribute("aria-label", `Remove column ${col.name.trim() || "Untitled column"}`);
    delColBtn.innerHTML = `<md-icon>close</md-icon>`;
    delColBtn.addEventListener("click", () => {
      plan.columns = plan.columns.filter((c) => c.id !== col.id);
      for (const p of plan.people) {
        delete p.values[col.id];
      }
      store.scheduleSave(plan.id);
      renderEditView();
    });

    wrap.append(colInput, delColBtn);
    th.appendChild(wrap);
    headRow.appendChild(th);
  }

  const thAct = document.createElement("th");
  thAct.className = "sheet-actions-th";
  headRow.appendChild(thAct);
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");

  if (plan.people.length === 0) {
    const emptyTr = document.createElement("tr");
    emptyTr.className = "sheet-empty-row";
    const td = document.createElement("td");
    td.colSpan = 3 + plan.columns.length;
    td.textContent = 'No guests yet. Click "Add person" to start building your guest list.';
    emptyTr.appendChild(td);
    tbody.appendChild(emptyTr);
  } else {
    plan.people.forEach((person, rowIdx) => {
      const tr = document.createElement("tr");
      tr.dataset.personId = person.id;

      const tdNum = document.createElement("td");
      tdNum.className = "sheet-row-num";
      tdNum.textContent = String(rowIdx + 1);
      tr.appendChild(tdNum);

      // Name cell
      const tdName = document.createElement("td");
      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.className = "cell-input cell-name-input";
      nameInput.value = person.name;
      nameInput.placeholder = "Guest name (required)";
      nameInput.setAttribute("aria-label", `Guest ${rowIdx + 1} name`);
      nameInput.addEventListener("input", () => {
        person.name = nameInput.value;
        store.scheduleSave(plan.id);
      });
      nameInput.addEventListener("change", () => {
        renderSidebar();
        refreshPersonDropdowns(plan, sheetContainer, overridesContainer);
      });
      tdName.appendChild(nameInput);
      tr.appendChild(tdName);

      // Custom column cells
      for (const col of plan.columns) {
        const td = document.createElement("td");
        if (col.behaviour === "partner") {
          const select = document.createElement("select");
          select.className = "cell-select partner-select";
          select.dataset.personId = person.id;
          select.dataset.colId = col.id;
          populatePartnerSelect(select, plan, person);
          select.addEventListener("change", () => {
            person.values[col.id] = select.value;
            store.scheduleSave(plan.id);
          });
          td.appendChild(select);
        } else {
          const input = document.createElement("input");
          input.type = "text";
          input.className = "cell-input";
          input.value = person.values[col.id] || "";
          input.setAttribute("aria-label", `${col.name || "Column"} for guest ${rowIdx + 1}`);
          input.addEventListener("input", () => {
            person.values[col.id] = input.value;
            store.scheduleSave(plan.id);
          });
          td.appendChild(input);
        }
        tr.appendChild(td);
      }

      const tdDel = document.createElement("td");
      tdDel.className = "sheet-actions-td";
      const delBtn = document.createElement("md-icon-button");
      delBtn.className = "danger-icon";
      delBtn.title = "Remove person";
      delBtn.setAttribute("aria-label", `Remove ${person.name || `row ${rowIdx + 1}`}`);
      delBtn.innerHTML = `<md-icon>delete</md-icon>`;
      delBtn.addEventListener("click", () => {
        plan.people = plan.people.filter((p) => p.id !== person.id);
        plan.overrides = plan.overrides.filter(
          (ov) => ov.personAId !== person.id && ov.personBId !== person.id
        );
        store.scheduleSave(plan.id);
        renderEditView();
        renderSidebar();
      });
      tdDel.appendChild(delBtn);
      tr.appendChild(tdDel);

      tbody.appendChild(tr);
    });
  }

  table.appendChild(tbody);
  sheetContainer.appendChild(table);
}

function populatePartnerSelect(select, plan, person) {
  const currentVal = (person.values[select.dataset.colId] || "").trim();
  select.innerHTML = "";

  const blankOpt = document.createElement("option");
  blankOpt.value = "";
  blankOpt.textContent = "—";
  select.appendChild(blankOpt);

  let matched = false;
  for (const other of plan.people) {
    if (other.id === person.id) continue;
    const otherName = other.name.trim();
    if (!otherName) continue;
    const opt = document.createElement("option");
    opt.value = otherName;
    opt.textContent = otherName;
    if (currentVal && otherName.toLowerCase() === currentVal.toLowerCase()) {
      opt.selected = true;
      matched = true;
    }
    select.appendChild(opt);
  }

  if (currentVal && !matched) {
    const unknownOpt = document.createElement("option");
    unknownOpt.value = currentVal;
    unknownOpt.textContent = `${currentVal} (unknown)`;
    unknownOpt.selected = true;
    select.appendChild(unknownOpt);
  }
}

function refreshPersonDropdowns(plan, sheetContainer, overridesContainer) {
  if (sheetContainer) {
    sheetContainer.querySelectorAll("select.partner-select").forEach((sel) => {
      const person = plan.people.find((p) => p.id === sel.dataset.personId);
      if (person) populatePartnerSelect(sel, plan, person);
    });
  }
  const ovContainer =
    overridesContainer || els.editView.querySelector(".overrides-list");
  if (ovContainer) {
    renderOverridesList(plan, ovContainer);
  }
}

function renderBehavioursList(plan, container, sheetContainer, overridesContainer) {
  container.innerHTML = "";
  if (plan.columns.length === 0) {
    const p = document.createElement("p");
    p.className = "muted md-typescale-body-medium";
    p.textContent = "Add custom columns in Section 2 to configure their planning behaviour.";
    container.appendChild(p);
    return;
  }

  for (const col of plan.columns) {
    const row = document.createElement("div");
    row.className = "behaviour-row";

    const displayName = col.name.trim() || "Untitled column";
    const nameEl = document.createElement("div");
    nameEl.className = "behaviour-col-name md-typescale-title-small";
    nameEl.dataset.colLabel = col.id;
    nameEl.textContent = displayName;

    const descEl = document.createElement("div");
    descEl.className = "behaviour-desc md-typescale-body-medium";
    descEl.textContent = BEHAVIOUR_DESCRIPTIONS[col.behaviour] || "";

    const select = createMdSelect({
      label: "Behaviour",
      ariaLabel: `Behaviour for ${displayName}`,
      value: col.behaviour,
      dataAttrs: { colSelect: col.id },
      options: [
        { value: "ignore", label: "Ignore" },
        { value: "disperse", label: "Disperse" },
        { value: "contain", label: "Contain" },
        { value: "partner", label: "Partner" },
      ],
      onChange: (nextVal) => {
        col.behaviour = nextVal;
        descEl.textContent = BEHAVIOUR_DESCRIPTIONS[col.behaviour] || "";
        store.scheduleSave(plan.id);
        const sc = sheetContainer || els.editView.querySelector(".sheet-wrap");
        const oc = overridesContainer || els.editView.querySelector(".overrides-list");
        if (sc) renderPeopleTable(plan, sc, container, oc);
      },
    });

    row.append(nameEl, select, descEl);
    container.appendChild(row);
  }
}

function renderOverridesList(plan, container) {
  container.innerHTML = "";
  const namedPeople = plan.people.filter((p) => p.name.trim().length > 0);

  if (plan.overrides.length === 0) {
    const p = document.createElement("p");
    p.className = "muted md-typescale-body-medium";
    p.textContent = "No overrides added. Use overrides to force specific guests together or apart.";
    container.appendChild(p);
    return;
  }

  const personOptions = [
    { value: "", label: "Select person…" },
    ...namedPeople.map((p) => ({ value: p.id, label: p.name.trim() })),
  ];

  for (const ov of plan.overrides) {
    const row = document.createElement("div");
    row.className = "override-row";

    const selA = createMdSelect({
      label: "First person",
      ariaLabel: "First person",
      value: ov.personAId,
      options: personOptions,
      onChange: (val) => {
        ov.personAId = val;
        store.scheduleSave(plan.id);
      },
    });

    const selType = createMdSelect({
      label: "Rule",
      ariaLabel: "Override rule",
      value: ov.type,
      options: OVERRIDE_TYPES,
      onChange: (val) => {
        ov.type = val;
        store.scheduleSave(plan.id);
      },
    });

    const selB = createMdSelect({
      label: "Second person",
      ariaLabel: "Second person",
      value: ov.personBId,
      options: personOptions,
      onChange: (val) => {
        ov.personBId = val;
        store.scheduleSave(plan.id);
      },
    });

    const delBtn = document.createElement("md-icon-button");
    delBtn.className = "danger-icon";
    delBtn.title = "Remove override";
    delBtn.setAttribute("aria-label", "Remove override");
    delBtn.innerHTML = `<md-icon>close</md-icon>`;
    delBtn.addEventListener("click", () => {
      plan.overrides = plan.overrides.filter((item) => item.id !== ov.id);
      store.scheduleSave(plan.id);
      renderOverridesList(plan, container);
    });

    row.append(selA, selType, selB, delBtn);
    container.appendChild(row);
  }
}

// -------------------- Plan Tab & History Rendering --------------------

function formatTimestamp(ms) {
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

function renderPlanView() {
  const plan = store.getActivePlan();
  if (!plan) return;

  if (!plan.history.some((h) => h.id === selectedHistoryId)) {
    selectedHistoryId = plan.history[0]?.id ?? null;
  }

  els.historyCount.textContent = `${plan.history.length} run${plan.history.length === 1 ? "" : "s"}`;
  els.historyList.innerHTML = "";
  els.planCanvas.innerHTML = "";

  if (plan.history.length === 0) {
    const emptyHist = document.createElement("div");
    emptyHist.className = "muted md-typescale-body-small";
    emptyHist.style.padding = "12px 6px";
    emptyHist.textContent = "No plans generated yet.";
    els.historyList.appendChild(emptyHist);

    const emptyCanvas = document.createElement("div");
    emptyCanvas.className = "empty-workspace";
    emptyCanvas.innerHTML = `
      <div class="empty-card">
        <md-icon class="empty-icon">event_seat</md-icon>
        <h2 class="md-typescale-headline-small">No seating plan yet</h2>
        <p class="md-typescale-body-medium">Configure your event in the Edit tab, then click <strong>Make plan</strong> to generate a seating arrangement.</p>
      </div>
    `;
    els.planCanvas.appendChild(emptyCanvas);
    return;
  }

  for (const entry of plan.history) {
    const btn = document.createElement("button");
    btn.type = "button";
    const isErr = entry.status === "error";
    btn.className = `history-item${isErr ? " is-error" : ""}${entry.id === selectedHistoryId ? " active" : ""}`;

    const ripple = document.createElement("md-ripple");

    const icon = document.createElement("md-icon");
    icon.className = `history-status-icon ${isErr ? "err" : "ok"}`;
    icon.textContent = isErr ? "error" : "check_circle";

    const body = document.createElement("div");
    body.className = "history-item-body";

    const title = document.createElement("div");
    title.className = "history-item-title";
    if (isErr) {
      title.textContent = "Planning failed";
    } else {
      const tCount = entry.snapshot.tables.length;
      const gCount = Object.keys(entry.snapshot.peopleById).length;
      title.textContent = `${tCount} table${tCount === 1 ? "" : "s"} · ${gCount} guest${gCount === 1 ? "" : "s"}`;
    }

    const time = document.createElement("div");
    time.className = "history-item-time";
    time.textContent = `${formatTimestamp(entry.createdAt)} · ${entry.durationMs} ms`;

    body.append(title, time);

    if (isErr && entry.errorMessage) {
      const errPreview = document.createElement("div");
      errPreview.className = "history-item-err";
      errPreview.textContent = entry.errorMessage;
      body.appendChild(errPreview);
    }

    btn.append(ripple, icon, body);
    btn.addEventListener("click", () => {
      selectedHistoryId = entry.id;
      renderPlanView();
    });
    els.historyList.appendChild(btn);
  }

  const selected = plan.history.find((h) => h.id === selectedHistoryId);
  if (!selected) return;

  if (selected.status === "error") {
    const errCard = document.createElement("div");
    errCard.className = "plan-error-card";
    errCard.setAttribute("role", "alert");
    errCard.innerHTML = `
      <md-icon>error</md-icon>
      <div>
        <h3 class="md-typescale-title-medium">Unable to generate seating plan</h3>
        <p class="md-typescale-body-medium"></p>
      </div>
    `;
    errCard.querySelector("p").textContent =
      selected.errorMessage || "An unknown solver error occurred.";
    els.planCanvas.appendChild(errCard);
  } else {
    if (
      colorColumnId &&
      !selected.snapshot.columns.some((c) => c.id === colorColumnId)
    ) {
      colorColumnId = "";
    }
    renderSnapshotView(
      els.planCanvas,
      plan.name,
      selected,
      colorColumnId,
      (nextColId) => {
        colorColumnId = nextColId;
        renderPlanView();
      }
    );
  }
}

// -------------------- Solver Worker Integration --------------------

function ensureWorker() {
  if (!worker) {
    worker = new Worker("./solver-worker.js", { type: "module" });
  }
  return worker;
}

function runSolverInWorker(planSnapshot) {
  return new Promise((resolve) => {
    const reqId = makeId("solve");
    const startedAt = Date.now();
    let settled = false;
    const w = ensureWorker();

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      w.removeEventListener("message", onMessage);
      w.removeEventListener("error", onError);
      resolve(payload);
    };

    const onWatchdogTimeout = () => {
      if (worker) {
        worker.terminate();
        worker = null;
      }
      finish({
        ok: false,
        durationMs: Math.max(1, Date.now() - startedAt),
        errorMessage: "Planning timed out after 15 seconds.",
      });
    };

    let watchdog = setTimeout(onWatchdogTimeout, 30000);

    const onMessage = (event) => {
      const data = event.data;
      if (!data || data.id !== reqId) return;
      if (data.type === "solving") {
        clearTimeout(watchdog);
        watchdog = setTimeout(onWatchdogTimeout, WATCHDOG_TIMEOUT_MS);
        return;
      }
      finish(data);
    };

    const onError = (err) => {
      if (worker) {
        worker.terminate();
        worker = null;
      }
      finish({
        ok: false,
        durationMs: Math.max(1, Date.now() - startedAt),
        errorMessage:
          err?.message ||
          "Solver worker failed to load. Check your network connection and try again.",
      });
    };

    w.addEventListener("message", onMessage);
    w.addEventListener("error", onError);
    w.postMessage({
      id: reqId,
      plan: planSnapshot,
      timeoutMs: SOLVER_TIMEOUT_MS,
    });
  });
}

async function handleRunPlan() {
  if (isPlanning) return;
  const plan = store.getActivePlan();
  if (!plan) return;

  store.flushPendingSave();
  isPlanning = true;
  renderTopbar();

  const planInput = structuredClone({
    config: plan.config,
    columns: plan.columns,
    people: plan.people,
    overrides: plan.overrides,
  });

  const result = await runSolverInWorker(planInput);

  const entry = result.ok
    ? {
        id: makeId("run"),
        createdAt: Date.now(),
        durationMs: result.durationMs,
        status: "success",
        snapshot: result.snapshot,
      }
    : {
        id: makeId("run"),
        createdAt: Date.now(),
        durationMs: result.durationMs,
        status: "error",
        errorMessage: result.errorMessage,
      };

  store.addHistoryEntry(plan.id, entry);
  isPlanning = false;
  activeTab = "plan";
  selectedHistoryId = entry.id;
  renderAll();
}

// -------------------- Main Render & Event Wiring --------------------

function renderAll() {
  renderSidebar();
  renderTopbar();

  const plan = store.getActivePlan();
  if (!plan) {
    els.emptyState.hidden = false;
    els.editView.hidden = true;
    els.planView.hidden = true;
    return;
  }

  els.emptyState.hidden = true;
  ensureWorker();
  if (activeTab === "edit") {
    els.editView.hidden = false;
    els.planView.hidden = true;
    renderEditView();
  } else {
    els.editView.hidden = true;
    els.planView.hidden = false;
    renderPlanView();
  }
}

els.newPlanBtn.addEventListener("click", promptNewPlan);
els.emptyNewBtn.addEventListener("click", promptNewPlan);
els.renameActiveBtn.addEventListener("click", () => {
  const plan = store.getActivePlan();
  if (plan) promptRenamePlan(plan.id);
});

els.tabsBar.addEventListener("change", () => {
  const nextTab = els.tabsBar.activeTabIndex === 1 ? "plan" : "edit";
  if (nextTab === activeTab) return;
  if (nextTab === "plan") {
    store.flushPendingSave();
  }
  activeTab = nextTab;
  renderAll();
});

els.runPlanBtn.addEventListener("click", handleRunPlan);

renderAll();
