/**
 * Graphical table visualizer (Circle, Bench, Square), colour-by-column legend,
 * guest summary table, and CSV export using Material Web controls.
 */

const MATERIAL_PALETTE = [
  { bg: "#e8f0fe", fg: "#174ea6", border: "#aecbfa" },
  { bg: "#e6f4ea", fg: "#137333", border: "#a8dab5" },
  { bg: "#fef7e0", fg: "#b06000", border: "#fde293" },
  { bg: "#fce8e6", fg: "#c5221f", border: "#f6aea9" },
  { bg: "#f3e8fd", fg: "#7627bb", border: "#d7aefb" },
  { bg: "#e4f7fb", fg: "#007b83", border: "#a1e4f0" },
  { bg: "#feefe3", fg: "#b05a00", border: "#fdc69c" },
  { bg: "#fce4ec", fg: "#b80672", border: "#f8bbd0" },
  { bg: "#e8eaf6", fg: "#283593", border: "#9fa8da" },
  { bg: "#e0f2f1", fg: "#00695c", border: "#80cbc4" },
];

function buildColorMap(snapshot, colorColumnId) {
  const colorMap = new Map();
  if (!colorColumnId) return colorMap;

  const seen = new Set();
  for (const table of snapshot.tables) {
    for (const pid of table.seats) {
      const person = snapshot.peopleById[pid];
      const rawVal = (person?.values?.[colorColumnId] || "").trim();
      if (!rawVal) continue;
      const key = rawVal.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        const palette = MATERIAL_PALETTE[colorMap.size % MATERIAL_PALETTE.length];
        colorMap.set(key, { label: rawVal, ...palette });
      }
    }
  }
  return colorMap;
}

function createSeatChip(seatNumber, person, colorStyle, extraClass = "") {
  const chip = document.createElement("div");
  chip.className = `seat-chip ${extraClass}`.trim();
  if (colorStyle) {
    chip.style.backgroundColor = colorStyle.bg;
    chip.style.color = colorStyle.fg;
    chip.style.borderColor = colorStyle.border;
  }

  const numEl = document.createElement("span");
  numEl.className = "seat-num";
  numEl.textContent = String(seatNumber);

  const nameEl = document.createElement("span");
  nameEl.className = "seat-name";
  nameEl.textContent = person?.name || "Unknown";
  nameEl.title = person?.name || "";

  chip.append(numEl, nameEl);
  return chip;
}

function getSeatColor(person, colorColumnId, colorMap) {
  if (!colorColumnId || !person) return null;
  const val = (person.values?.[colorColumnId] || "").trim().toLowerCase();
  return val ? colorMap.get(val) ?? null : null;
}

function renderCircleDiagram(table, snapshot, colorColumnId, colorMap) {
  const k = table.seats.length;
  const size = k > 10 ? 370 : 320;
  const cx = size / 2;
  const cy = size / 2;
  const tableRadius = k > 10 ? 74 : 62;
  const orbitRadius = k > 10 ? 138 : 116;

  const stage = document.createElement("div");
  stage.className = "diagram-stage diagram-circle";
  stage.style.width = `${size}px`;
  stage.style.height = `${size}px`;

  const surface = document.createElement("div");
  surface.className = "table-surface table-surface-circle";
  surface.style.width = `${tableRadius * 2}px`;
  surface.style.height = `${tableRadius * 2}px`;
  surface.innerHTML = `<div class="table-surface-title">Table ${table.index}</div><div class="table-surface-sub">${k} guest${k === 1 ? "" : "s"}</div>`;
  stage.appendChild(surface);

  table.seats.forEach((pid, idx) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * idx) / k;
    const x = cx + orbitRadius * Math.cos(angle);
    const y = cy + orbitRadius * Math.sin(angle);
    const person = snapshot.peopleById[pid];
    const chip = createSeatChip(
      idx + 1,
      person,
      getSeatColor(person, colorColumnId, colorMap),
      "seat-chip-abs"
    );
    chip.style.left = `${x}px`;
    chip.style.top = `${y}px`;
    stage.appendChild(chip);
  });

  return stage;
}

function renderBenchDiagram(table, snapshot, colorColumnId, colorMap) {
  const k = table.seats.length;
  const topCount = Math.ceil(k / 2);
  const topSeats = table.seats.slice(0, topCount);
  const bottomSeats = table.seats.slice(topCount);

  const stage = document.createElement("div");
  stage.className = "diagram-stage diagram-bench";

  const topRow = document.createElement("div");
  topRow.className = "bench-row";
  topSeats.forEach((pid, idx) => {
    const person = snapshot.peopleById[pid];
    topRow.appendChild(
      createSeatChip(idx + 1, person, getSeatColor(person, colorColumnId, colorMap))
    );
  });

  const surface = document.createElement("div");
  surface.className = "table-surface table-surface-bench";
  surface.innerHTML = `<div class="table-surface-title">Table ${table.index}</div><div class="table-surface-sub">${k} guest${k === 1 ? "" : "s"}</div>`;

  const bottomRow = document.createElement("div");
  bottomRow.className = "bench-row";
  bottomSeats.forEach((pid, idx) => {
    const person = snapshot.peopleById[pid];
    bottomRow.appendChild(
      createSeatChip(
        topCount + idx + 1,
        person,
        getSeatColor(person, colorColumnId, colorMap)
      )
    );
  });

  stage.append(topRow, surface, bottomRow);
  return stage;
}

function renderSquareDiagram(table, snapshot, colorColumnId, colorMap) {
  const k = table.seats.length;
  const base = Math.floor(k / 4);
  const rem = k % 4;
  const counts = [0, 1, 2, 3].map((side) => base + (side < rem ? 1 : 0));

  let cursor = 0;
  const topItems = [];
  const rightItems = [];
  const bottomItems = [];
  const leftItems = [];

  for (let i = 0; i < counts[0]; i++) {
    topItems.push({ pid: table.seats[cursor], seatNum: cursor + 1 });
    cursor++;
  }
  for (let i = 0; i < counts[1]; i++) {
    rightItems.push({ pid: table.seats[cursor], seatNum: cursor + 1 });
    cursor++;
  }
  for (let i = 0; i < counts[2]; i++) {
    bottomItems.push({ pid: table.seats[cursor], seatNum: cursor + 1 });
    cursor++;
  }
  for (let i = 0; i < counts[3]; i++) {
    leftItems.push({ pid: table.seats[cursor], seatNum: cursor + 1 });
    cursor++;
  }

  bottomItems.reverse();
  leftItems.reverse();

  const stage = document.createElement("div");
  stage.className = "diagram-stage diagram-square";

  const makeSide = (cls, items) => {
    const el = document.createElement("div");
    el.className = `square-side ${cls}`;
    for (const item of items) {
      const person = snapshot.peopleById[item.pid];
      el.appendChild(
        createSeatChip(
          item.seatNum,
          person,
          getSeatColor(person, colorColumnId, colorMap)
        )
      );
    }
    return el;
  };

  const center = document.createElement("div");
  center.className = "table-surface table-surface-square";
  center.innerHTML = `<div class="table-surface-title">Table ${table.index}</div><div class="table-surface-sub">${k} guest${k === 1 ? "" : "s"}</div>`;

  stage.append(
    makeSide("square-top", topItems),
    makeSide("square-left", leftItems),
    center,
    makeSide("square-right", rightItems),
    makeSide("square-bottom", bottomItems)
  );
  return stage;
}

function describeSeatPosition(tableShape, totalSeats, seatIdx) {
  if (tableShape === "bench") {
    const topCount = Math.ceil(totalSeats / 2);
    return seatIdx < topCount
      ? `Side A, Seat ${seatIdx + 1}`
      : `Side B, Seat ${seatIdx - topCount + 1}`;
  }
  if (tableShape === "square") {
    const base = Math.floor(totalSeats / 4);
    const rem = totalSeats % 4;
    const sides = ["Top", "Right", "Bottom", "Left"];
    let offset = 0;
    for (let s = 0; s < 4; s++) {
      const count = base + (s < rem ? 1 : 0);
      if (seatIdx < offset + count) {
        return `${sides[s]} side, Seat ${seatIdx + 1}`;
      }
      offset += count;
    }
  }
  return `Seat ${seatIdx + 1}`;
}

function escapeCsvCell(value) {
  const str = String(value ?? "");
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportPlanCsv(planName, snapshot) {
  const headers = [
    "Table",
    "Seat",
    "Position",
    "Name",
    ...snapshot.columns.map((c) => c.name || "Column"),
  ];
  const rows = [headers.map(escapeCsvCell).join(",")];

  for (const table of snapshot.tables) {
    table.seats.forEach((pid, idx) => {
      const person = snapshot.peopleById[pid];
      const pos = describeSeatPosition(snapshot.tableShape, table.seats.length, idx);
      const line = [
        table.index,
        idx + 1,
        pos,
        person?.name || "",
        ...snapshot.columns.map((c) => person?.values?.[c.id] || ""),
      ];
      rows.push(line.map(escapeCsvCell).join(","));
    });
  }

  const blob = new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const slug =
    planName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "seating-plan";
  a.href = url;
  a.download = `${slug}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Renders the visual tables, legend, and guest summary list into container.
 */
export function renderSnapshotView(container, planName, entry, colorColumnId, onColorChange) {
  container.innerHTML = "";
  const snapshot = entry.snapshot;
  const colorMap = buildColorMap(snapshot, colorColumnId);

  // Toolbar
  const toolbar = document.createElement("div");
  toolbar.className = "plan-toolbar";

  const colorGroup = document.createElement("div");
  colorGroup.className = "plan-toolbar-group";

  const colorSelect = document.createElement("md-outlined-select");
  colorSelect.id = "colorBySelect";
  colorSelect.label = "Colour by";

  const noneOpt = document.createElement("md-select-option");
  noneOpt.value = "";
  if (!colorColumnId) {
    noneOpt.selected = true;
    noneOpt.setAttribute("selected", "");
  }
  const noneHead = document.createElement("div");
  noneHead.slot = "headline";
  noneHead.textContent = "None";
  noneOpt.appendChild(noneHead);
  colorSelect.appendChild(noneOpt);

  for (const col of snapshot.columns) {
    const opt = document.createElement("md-select-option");
    opt.value = col.id;
    if (col.id === colorColumnId) {
      opt.selected = true;
      opt.setAttribute("selected", "");
    }
    const headline = document.createElement("div");
    headline.slot = "headline";
    headline.textContent = (col.name || "").trim() || "Untitled column";
    opt.appendChild(headline);
    colorSelect.appendChild(opt);
  }
  colorSelect.addEventListener("change", () => onColorChange(colorSelect.value));
  colorGroup.appendChild(colorSelect);

  const actionsGroup = document.createElement("div");
  actionsGroup.className = "plan-toolbar-actions";

  const csvBtn = document.createElement("md-outlined-button");
  csvBtn.type = "button";
  csvBtn.innerHTML = `<md-icon slot="icon">download</md-icon>Export CSV`;
  csvBtn.addEventListener("click", () => exportPlanCsv(planName, snapshot));

  const printBtn = document.createElement("md-outlined-button");
  printBtn.type = "button";
  printBtn.innerHTML = `<md-icon slot="icon">print</md-icon>Print`;
  printBtn.addEventListener("click", () => window.print());

  actionsGroup.append(csvBtn, printBtn);
  toolbar.append(colorGroup, actionsGroup);
  container.appendChild(toolbar);

  const printHeader = document.createElement("div");
  printHeader.className = "print-only-header";
  printHeader.innerHTML = `<h1>${escapeHtml(planName)}</h1><p>${snapshot.tables.length} tables · ${Object.keys(snapshot.peopleById).length} guests</p>`;
  container.appendChild(printHeader);

  // Legend
  if (colorMap.size > 0) {
    const legend = document.createElement("div");
    legend.className = "color-legend";
    for (const item of colorMap.values()) {
      const pill = document.createElement("span");
      pill.className = "legend-pill";
      pill.style.backgroundColor = item.bg;
      pill.style.color = item.fg;
      pill.style.borderColor = item.border;
      pill.textContent = item.label;
      legend.appendChild(pill);
    }
    container.appendChild(legend);
  }

  // Diagrams Grid
  const grid = document.createElement("div");
  grid.className = `tables-grid shape-${snapshot.tableShape}`;

  for (const table of snapshot.tables) {
    const card = document.createElement("section");
    card.className = "card table-diagram-card";

    let diagram;
    if (snapshot.tableShape === "bench") {
      diagram = renderBenchDiagram(table, snapshot, colorColumnId, colorMap);
    } else if (snapshot.tableShape === "square") {
      diagram = renderSquareDiagram(table, snapshot, colorColumnId, colorMap);
    } else {
      diagram = renderCircleDiagram(table, snapshot, colorColumnId, colorMap);
    }
    card.appendChild(diagram);
    grid.appendChild(card);
  }
  container.appendChild(grid);

  // Summary Table
  const summaryCard = document.createElement("section");
  summaryCard.className = "card summary-card";

  const summaryHeader = document.createElement("div");
  summaryHeader.className = "card-header-compact";
  summaryHeader.innerHTML = `<h3 class="md-typescale-title-medium">Guest Assignments</h3><span class="muted md-typescale-body-small">${snapshot.tables.length} table${snapshot.tables.length === 1 ? "" : "s"} · ${Object.keys(snapshot.peopleById).length} guests</span>`;
  summaryCard.appendChild(summaryHeader);

  const tableWrap = document.createElement("div");
  tableWrap.className = "table-scroll";

  const tbl = document.createElement("table");
  tbl.className = "summary-table";
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const h of [
    "Table",
    "Position",
    "Name",
    ...snapshot.columns.map((c) => (c.name || "").trim() || "Column"),
  ]) {
    const th = document.createElement("th");
    th.textContent = h;
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  tbl.appendChild(thead);

  const tbody = document.createElement("tbody");
  for (const table of snapshot.tables) {
    table.seats.forEach((pid, idx) => {
      const person = snapshot.peopleById[pid];
      const tr = document.createElement("tr");

      const tdTable = document.createElement("td");
      tdTable.textContent = `Table ${table.index}`;

      const tdPos = document.createElement("td");
      tdPos.textContent = describeSeatPosition(
        snapshot.tableShape,
        table.seats.length,
        idx
      );

      const tdName = document.createElement("td");
      tdName.className = "summary-name-cell";
      const colorStyle = getSeatColor(person, colorColumnId, colorMap);
      if (colorStyle) {
        const dot = document.createElement("span");
        dot.className = "color-dot";
        dot.style.backgroundColor = colorStyle.fg;
        tdName.appendChild(dot);
      }
      tdName.appendChild(document.createTextNode(person?.name || ""));

      tr.append(tdTable, tdPos, tdName);

      for (const col of snapshot.columns) {
        const td = document.createElement("td");
        td.textContent = person?.values?.[col.id] || "";
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    });
  }
  tbl.appendChild(tbody);
  tableWrap.appendChild(tbl);
  summaryCard.appendChild(tableWrap);
  container.appendChild(summaryCard);
}

function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
