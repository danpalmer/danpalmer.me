/**
 * Pure JS validation, MILP formulation, and solution decoding for HiGHS.
 * Zero DOM dependencies so it runs in both Web Workers and Node tests.
 */

const VALID_SHAPES = new Set(["circle", "bench", "square"]);

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pairKey(a, b) {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

class CSRModelBuilder {
  constructor(infinity, variableType, objectiveSense) {
    this.infinity = infinity;
    this.variableType = variableType;
    this.objectiveSense = objectiveSense;
    this.colCost = [];
    this.colLower = [];
    this.colUpper = [];
    this.integrality = [];
    this.rowLower = [];
    this.rowUpper = [];
    this.starts = [0];
    this.indices = [];
    this.values = [];
  }

  addVar(cost, lower, upper, isInteger = false) {
    const idx = this.colCost.length;
    this.colCost.push(cost);
    this.colLower.push(lower);
    this.colUpper.push(upper);
    this.integrality.push(
      isInteger ? this.variableType.integer : this.variableType.continuous
    );
    return idx;
  }

  addBinary(cost = 0) {
    return this.addVar(cost, 0, 1, true);
  }

  addFixedBinary(cost, fixedVal) {
    return this.addVar(cost, fixedVal, fixedVal, true);
  }

  addRow(lower, upper, entries) {
    const merged = new Map();
    for (const [col, coeff] of entries) {
      if (!coeff) continue;
      merged.set(col, (merged.get(col) || 0) + coeff);
    }
    const sorted = [];
    for (const [col, coeff] of merged.entries()) {
      if (Math.abs(coeff) > 1e-12) {
        sorted.push([col, coeff]);
      }
    }
    sorted.sort((a, b) => a[0] - b[0]);

    for (const [col, coeff] of sorted) {
      this.indices.push(col);
      this.values.push(coeff);
    }
    this.starts.push(this.indices.length);
    this.rowLower.push(lower);
    this.rowUpper.push(upper);
  }

  build() {
    return {
      numCols: this.colCost.length,
      numRows: this.rowLower.length,
      sense: this.objectiveSense.minimize,
      offset: 0,
      colCost: Float64Array.from(this.colCost),
      colLower: Float64Array.from(this.colLower),
      colUpper: Float64Array.from(this.colUpper),
      rowLower: Float64Array.from(this.rowLower),
      rowUpper: Float64Array.from(this.rowUpper),
      integrality: Int32Array.from(this.integrality),
      matrix: {
        format: "csr",
        numRows: this.rowLower.length,
        numCols: this.colCost.length,
        starts: Int32Array.from(this.starts),
        indices: Int32Array.from(this.indices),
        values: Float64Array.from(this.values),
      },
    };
  }
}

export class PlanningValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "PlanningValidationError";
  }
}

/**
 * Validates all user inputs and compiles clean index structures and graph components.
 */
export function validateAndPreprocess(plan) {
  const tableShape = VALID_SHAPES.has(plan?.config?.tableShape)
    ? plan.config.tableShape
    : "circle";
  const minPerTable = Number(plan?.config?.minPerTable);
  const maxPerTable = Number(plan?.config?.maxPerTable);

  if (
    !Number.isInteger(minPerTable) ||
    !Number.isInteger(maxPerTable) ||
    minPerTable < 1 ||
    maxPerTable < minPerTable
  ) {
    throw new PlanningValidationError(
      "Invalid table size limits: minimum must be at least 1 and no greater than maximum."
    );
  }

  const columns = Array.isArray(plan?.columns) ? plan.columns : [];
  const rawPeople = Array.isArray(plan?.people) ? plan.people : [];
  const people = [];
  const idToIndex = new Map();
  const nameToIndex = new Map();

  for (let rowIdx = 0; rowIdx < rawPeople.length; rowIdx++) {
    const p = rawPeople[rowIdx];
    const trimmedName = (p?.name || "").trim();
    const hasAnyValue = columns.some(
      (c) => ((p?.values?.[c.id] || "") + "").trim().length > 0
    );

    if (!trimmedName) {
      if (hasAnyValue) {
        throw new PlanningValidationError(
          `Row ${rowIdx + 1} is missing a required person name.`
        );
      }
      continue;
    }

    const lower = trimmedName.toLowerCase();
    if (nameToIndex.has(lower)) {
      throw new PlanningValidationError(
        `Duplicate person name "${trimmedName}". Person names must be unique.`
      );
    }

    const index = people.length;
    const valuesCopy = {};
    for (const col of columns) {
      valuesCopy[col.id] = ((p?.values?.[col.id] || "") + "").trim();
    }
    const personObj = {
      id: p.id,
      name: trimmedName,
      values: valuesCopy,
      index,
    };
    people.push(personObj);
    idToIndex.set(p.id, index);
    nameToIndex.set(lower, index);
  }

  const N = people.length;
  if (N === 0) {
    throw new PlanningValidationError(
      "Add at least one person with a name before making a plan."
    );
  }

  const Tmin = Math.ceil(N / maxPerTable);
  const Tmax = Math.floor(N / minPerTable);
  if (Tmin > Tmax) {
    throw new PlanningValidationError(
      `Cannot seat ${N} people using tables of ${minPerTable}–${maxPerTable} (${Tmax} table(s) hold at most ${Tmax * maxPerTable}, while ${Tmin} table(s) require at least ${Tmin * minPerTable}).`
    );
  }

  // Collect rules with human-readable labels
  const rules = [];
  const nextToMap = new Map(); // pairKey -> rule
  const notNextToMap = new Map();
  const sameTableMap = new Map();
  const diffTableMap = new Map();

  function registerRule(targetMap, type, a, b, label) {
    const key = pairKey(a, b);
    const rule = { key, type, a: Math.min(a, b), b: Math.max(a, b), label };
    if (!targetMap.has(key)) {
      targetMap.set(key, rule);
      rules.push(rule);
    }
  }

  // Resolve partner columns
  for (const col of columns) {
    if (col.behaviour !== "partner") continue;
    const colTitle = (col.name || "").trim() || "Partner";
    for (const person of people) {
      const val = (person.values[col.id] || "").trim();
      if (!val) continue;
      const targetIdx = nameToIndex.get(val.toLowerCase());
      if (targetIdx === undefined) {
        throw new PlanningValidationError(
          `Column "${colTitle}" for "${person.name}" references unknown person "${val}".`
        );
      }
      if (targetIdx === person.index) {
        throw new PlanningValidationError(
          `"${person.name}" cannot be listed as their own partner in "${colTitle}".`
        );
      }
      const partnerName = people[targetIdx].name;
      registerRule(
        nextToMap,
        "next_to",
        person.index,
        targetIdx,
        `Partner (${colTitle}): ${person.name} & ${partnerName}`
      );
    }
  }

  // Resolve overrides
  const rawOverrides = Array.isArray(plan?.overrides) ? plan.overrides : [];
  for (const ov of rawOverrides) {
    if (!ov.personAId || !ov.personBId) continue;
    const idxA = idToIndex.get(ov.personAId);
    const idxB = idToIndex.get(ov.personBId);
    if (idxA === undefined || idxB === undefined) {
      throw new PlanningValidationError(
        "An override references a person whose name is blank or removed."
      );
    }
    if (idxA === idxB) {
      throw new PlanningValidationError(
        `Override cannot pair "${people[idxA].name}" with themselves.`
      );
    }
    const nameA = people[idxA].name;
    const nameB = people[idxB].name;
    if (ov.type === "same_table") {
      registerRule(
        sameTableMap,
        "same_table",
        idxA,
        idxB,
        `Same table: ${nameA} & ${nameB}`
      );
    } else if (ov.type === "next_to") {
      registerRule(
        nextToMap,
        "next_to",
        idxA,
        idxB,
        `Next to each other: ${nameA} & ${nameB}`
      );
    } else if (ov.type === "different_table") {
      registerRule(
        diffTableMap,
        "different_table",
        idxA,
        idxB,
        `Different tables: ${nameA} & ${nameB}`
      );
    } else if (ov.type === "not_next_to") {
      registerRule(
        notNextToMap,
        "not_next_to",
        idxA,
        idxB,
        `Not next to each other: ${nameA} & ${nameB}`
      );
    }
  }

  // Direct pair contradictions
  for (const [key, rNext] of nextToMap.entries()) {
    if (notNextToMap.has(key)) {
      throw new PlanningValidationError(
        `Conflicting rules: "${rNext.label}" conflicts with "${notNextToMap.get(key).label}".`
      );
    }
    if (diffTableMap.has(key)) {
      throw new PlanningValidationError(
        `Conflicting rules: "${rNext.label}" conflicts with "${diffTableMap.get(key).label}".`
      );
    }
  }
  for (const [key, rSame] of sameTableMap.entries()) {
    if (diffTableMap.has(key)) {
      throw new PlanningValidationError(
        `Conflicting rules: "${rSame.label}" conflicts with "${diffTableMap.get(key).label}".`
      );
    }
  }

  // Build adjacency graph G+ from nextToMap
  const adj = Array.from({ length: N }, () => []);
  for (const edge of nextToMap.values()) {
    adj[edge.a].push(edge.b);
    adj[edge.b].push(edge.a);
  }

  for (let i = 0; i < N; i++) {
    if (adj[i].length > 2) {
      const neighNames = adj[i].map((j) => people[j].name).join(", ");
      throw new PlanningValidationError(
        `"${people[i].name}" must sit next to ${adj[i].length} people (${neighNames}), but each seat only has 2 neighbours.`
      );
    }
  }

  // Connected components of G+
  const visited = new Uint8Array(N);
  const nextToComponents = [];
  const personToNextComp = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    if (visited[i]) continue;
    const queue = [i];
    visited[i] = 1;
    const members = [];
    while (queue.length > 0) {
      const u = queue.shift();
      members.push(u);
      for (const v of adj[u]) {
        if (!visited[v]) {
          visited[v] = 1;
          queue.push(v);
        }
      }
    }
    const isCycle = members.length >= 3 && members.every((u) => adj[u].length === 2);
    const compIdx = nextToComponents.length;
    for (const u of members) personToNextComp[u] = compIdx;
    nextToComponents.push({ members, isCycle });
  }

  const maxBenchSide = Math.ceil(maxPerTable / 2);
  for (const comp of nextToComponents) {
    const names = comp.members.map((i) => people[i].name).join(", ");
    if (comp.isCycle) {
      if (tableShape === "bench") {
        throw new PlanningValidationError(
          `Cyclic "next to" group (${names}) cannot be seated on a Bench table because bench sides do not wrap around.`
        );
      }
      if (comp.members.length < minPerTable || comp.members.length > maxPerTable) {
        throw new PlanningValidationError(
          `Cyclic "next to" ring (${names}) has ${comp.members.length} people, which is outside table size ${minPerTable}–${maxPerTable}.`
        );
      }
    } else if (comp.members.length > 1) {
      if (tableShape === "bench" && comp.members.length > maxBenchSide) {
        throw new PlanningValidationError(
          `Connected "next to" chain (${names}) has ${comp.members.length} people, exceeding the maximum bench side size of ${maxBenchSide}.`
        );
      }
      if (comp.members.length > maxPerTable) {
        throw new PlanningValidationError(
          `Connected "next to" chain (${names}) has ${comp.members.length} people, exceeding the maximum table size of ${maxPerTable}.`
        );
      }
    }
  }

  // Same-table connected components (combining next_to + same_table)
  const sameAdj = Array.from({ length: N }, (_, i) => [...adj[i]]);
  for (const edge of sameTableMap.values()) {
    sameAdj[edge.a].push(edge.b);
    sameAdj[edge.b].push(edge.a);
  }
  const sameVisited = new Uint8Array(N);
  const personToSameComp = new Int32Array(N);
  const sameComponents = [];
  for (let i = 0; i < N; i++) {
    if (sameVisited[i]) continue;
    const queue = [i];
    sameVisited[i] = 1;
    const members = [];
    while (queue.length > 0) {
      const u = queue.shift();
      members.push(u);
      for (const v of sameAdj[u]) {
        if (!sameVisited[v]) {
          sameVisited[v] = 1;
          queue.push(v);
        }
      }
    }
    const compIdx = sameComponents.length;
    for (const u of members) personToSameComp[u] = compIdx;
    sameComponents.push(members);
  }

  for (const members of sameComponents) {
    if (members.length > maxPerTable) {
      const names = members.map((i) => people[i].name).join(", ");
      throw new PlanningValidationError(
        `Group required to share a table (${names}) has ${members.length} people, exceeding the maximum table size of ${maxPerTable}.`
      );
    }
  }

  // Check if a cycle component is forced to share a table with someone outside the cycle
  for (const comp of nextToComponents) {
    if (!comp.isCycle) continue;
    const sameComp = sameComponents[personToSameComp[comp.members[0]]];
    if (sameComp.length > comp.members.length) {
      const cycleSet = new Set(comp.members);
      const outsiders = sameComp
        .filter((u) => !cycleSet.has(u))
        .map((u) => people[u].name)
        .join(", ");
      const ringNames = comp.members.map((u) => people[u].name).join(", ");
      throw new PlanningValidationError(
        `Cyclic "next to" ring (${ringNames}) forms a closed table and cannot also share a table with ${outsiders}.`
      );
    }
  }

  // Check different_table rules against same-table components
  for (const diffRule of diffTableMap.values()) {
    if (personToSameComp[diffRule.a] === personToSameComp[diffRule.b]) {
      throw new PlanningValidationError(
        `Conflicting rules: "${diffRule.label}" conflicts with same-table / partner rules connecting those guests.`
      );
    }
  }

  // Group columns for contain / disperse
  const containGroups = [];
  const disperseGroups = [];
  for (const col of columns) {
    if (col.behaviour !== "contain" && col.behaviour !== "disperse") continue;
    const byVal = new Map();
    for (const person of people) {
      const val = (person.values[col.id] || "").trim();
      if (!val) continue;
      const key = val.toLowerCase();
      if (!byVal.has(key)) byVal.set(key, []);
      byVal.get(key).push(person.index);
    }
    for (const members of byVal.values()) {
      if (members.length < 2) continue;
      if (col.behaviour === "contain") {
        containGroups.push(members);
      } else {
        disperseGroups.push(members);
      }
    }
  }

  return {
    tableShape,
    minPerTable,
    maxPerTable,
    columns: columns.map((c) => ({ ...c })),
    people,
    N,
    Tmin,
    Tmax,
    rules,
    nextToEdges: [...nextToMap.values()],
    notNextToEdges: [...notNextToMap.values()],
    sameTableEdges: [...sameTableMap.values()],
    diffTableEdges: [...diffTableMap.values()],
    nextToComponents,
    containGroups,
    disperseGroups,
  };
}

/**
 * Builds Stage 1 MILP model data for HiGHS: assigns people to tables (and bench sides).
 */
function buildStage1Model(highs, prep, cuts, seed) {
  const {
    tableShape,
    minPerTable,
    maxPerTable,
    N,
    Tmin,
    Tmax,
    notNextToEdges,
    sameTableEdges,
    diffTableEdges,
    nextToComponents,
    containGroups,
    disperseGroups,
  } = prep;
  const isBench = tableShape === "bench";
  const T = Tmax;
  const rng = mulberry32(seed);
  const builder = new CSRModelBuilder(
    highs.infinity,
    highs.constants.variableType,
    highs.constants.objectiveSense
  );

  // Active table indicators y[t]
  const y = [];
  for (let t = 0; t < T; t++) {
    if (t < Tmin) {
      y.push(builder.addFixedBinary(0, 1));
    } else {
      y.push(builder.addBinary(100.0));
    }
  }

  // Symmetry breaking on optional tables: y[t] >= y[t+1]
  for (let t = Tmin; t < T - 1; t++) {
    builder.addRow(0, highs.infinity, [
      [y[t], 1],
      [y[t + 1], -1],
    ]);
  }

  // Guest-to-table variables x[p][t]
  const x = Array.from({ length: N }, () => new Int32Array(T));
  const noiseScale = 0.2 / Math.max(1, N);
  for (let p = 0; p < N; p++) {
    for (let t = 0; t < T; t++) {
      const eps = (rng() * 2 - 1) * noiseScale;
      x[p][t] = builder.addBinary(eps);
    }
  }

  // Bench side variables w[p][t][0..1]
  let w = null;
  if (isBench) {
    const sideNoiseScale = 0.05 / Math.max(1, N);
    w = Array.from({ length: N }, () =>
      Array.from({ length: T }, () => [
        builder.addBinary((rng() * 2 - 1) * sideNoiseScale),
        builder.addBinary((rng() * 2 - 1) * sideNoiseScale),
      ])
    );
    for (let p = 0; p < N; p++) {
      for (let t = 0; t < T; t++) {
        builder.addRow(0, 0, [
          [w[p][t][0], 1],
          [w[p][t][1], 1],
          [x[p][t], -1],
        ]);
      }
    }
    // Side balance: 0 <= sum_p w[p][t][0] - sum_p w[p][t][1] <= 1
    for (let t = 0; t < T; t++) {
      const entries = [];
      for (let p = 0; p < N; p++) {
        entries.push([w[p][t][0], 1]);
        entries.push([w[p][t][1], -1]);
      }
      builder.addRow(0, 1, entries);
    }
  }

  // Every person assigned to exactly 1 table
  for (let p = 0; p < N; p++) {
    const entries = [];
    for (let t = 0; t < T; t++) {
      entries.push([x[p][t], 1]);
    }
    builder.addRow(1, 1, entries);
  }

  // Table capacities: min * y[t] <= sum_p x[p][t] <= max * y[t]
  for (let t = 0; t < T; t++) {
    const minEntries = [[y[t], -minPerTable]];
    const maxEntries = [[y[t], -maxPerTable]];
    for (let p = 0; p < N; p++) {
      minEntries.push([x[p][t], 1]);
      maxEntries.push([x[p][t], 1]);
    }
    builder.addRow(0, highs.infinity, minEntries);
    builder.addRow(-highs.infinity, 0, maxEntries);
  }

  // Table size balance: convex penalty for uneven sizes
  if (maxPerTable > minPerTable) {
    for (let t = 0; t < T; t++) {
      for (let h = minPerTable; h < maxPerTable; h++) {
        const s = builder.addVar(1.0, 0, highs.infinity, false);
        const entries = [[s, 1]];
        for (let p = 0; p < N; p++) {
          entries.push([x[p][t], -1]);
        }
        builder.addRow(-h, highs.infinity, entries);
      }
    }
  }

  // Next-to connected components
  for (const comp of nextToComponents) {
    const r = comp.members[0];
    for (let idx = 1; idx < comp.members.length; idx++) {
      const q = comp.members[idx];
      if (isBench) {
        for (let t = 0; t < T; t++) {
          builder.addRow(0, 0, [
            [w[q][t][0], 1],
            [w[r][t][0], -1],
          ]);
          builder.addRow(0, 0, [
            [w[q][t][1], 1],
            [w[r][t][1], -1],
          ]);
        }
      } else {
        for (let t = 0; t < T; t++) {
          builder.addRow(0, 0, [
            [x[q][t], 1],
            [x[r][t], -1],
          ]);
        }
      }
    }
    // Closed ring of size m occupies an entire table of size m
    if (!isBench && comp.isCycle) {
      const m = comp.members.length;
      for (let t = 0; t < T; t++) {
        const entries = [[x[r][t], maxPerTable - m]];
        for (let p = 0; p < N; p++) {
          entries.push([x[p][t], 1]);
        }
        builder.addRow(-highs.infinity, maxPerTable, entries);
      }
    }
  }

  // Same-table overrides
  for (const edge of sameTableEdges) {
    for (let t = 0; t < T; t++) {
      builder.addRow(0, 0, [
        [x[edge.a][t], 1],
        [x[edge.b][t], -1],
      ]);
    }
  }

  // Different-table overrides
  for (const edge of diffTableEdges) {
    for (let t = 0; t < T; t++) {
      builder.addRow(-highs.infinity, 1, [
        [x[edge.a][t], 1],
        [x[edge.b][t], 1],
      ]);
    }
  }

  // Small-table / small-side guards for not_next_to
  if (isBench) {
    if (Math.ceil(minPerTable / 2) <= 2) {
      for (const edge of notNextToEdges) {
        for (let t = 0; t < T; t++) {
          for (let side = 0; side < 2; side++) {
            const entries = [
              [w[edge.a][t][side], -3],
              [w[edge.b][t][side], -3],
            ];
            for (let p = 0; p < N; p++) {
              entries.push([w[p][t][side], 1]);
            }
            builder.addRow(-3, highs.infinity, entries);
          }
        }
      }
    }
  } else if (minPerTable <= 3) {
    for (const edge of notNextToEdges) {
      for (let t = 0; t < T; t++) {
        const entries = [
          [x[edge.a][t], -4],
          [x[edge.b][t], -4],
        ];
        for (let p = 0; p < N; p++) {
          entries.push([x[p][t], 1]);
        }
        builder.addRow(-4, highs.infinity, entries);
      }
    }
  }

  // Contain column groups: minimize spanned tables + penalize 1-person loners
  for (const members of containGroups) {
    for (let t = 0; t < T; t++) {
      const z = builder.addBinary(20.0);
      const sumEntries = [[z, 1]];
      for (const p of members) {
        builder.addRow(-highs.infinity, 0, [
          [x[p][t], 1],
          [z, -1],
        ]);
        sumEntries.push([x[p][t], -1]);
      }
      builder.addRow(-highs.infinity, 0, sumEntries);

      // Loner slack: l >= 2*z - sum_{p in group} x[p,t]
      const l = builder.addVar(15.0, 0, highs.infinity, false);
      const lonerEntries = [
        [l, 1],
        [z, -2],
      ];
      for (const p of members) {
        lonerEntries.push([x[p][t], 1]);
      }
      builder.addRow(0, highs.infinity, lonerEntries);
    }
  }

  // Disperse column groups: convex excess above 1 per table
  for (const members of disperseGroups) {
    const maxExcess = Math.min(members.length, maxPerTable);
    for (let t = 0; t < T; t++) {
      for (let h = 1; h < maxExcess; h++) {
        const e = builder.addVar(12.0, 0, highs.infinity, false);
        const entries = [[e, 1]];
        for (const p of members) {
          entries.push([x[p][t], -1]);
        }
        builder.addRow(-h, highs.infinity, entries);
      }
    }
  }

  // Benders no-good cuts from Stage 2
  for (const cut of cuts) {
    const inSet = new Set(cut.guestIndices);
    const k = cut.guestIndices.length;
    if (cut.kind === "table") {
      for (let t = 0; t < T; t++) {
        const entries = [];
        for (let p = 0; p < N; p++) {
          entries.push([x[p][t], inSet.has(p) ? 1 : -1]);
        }
        builder.addRow(-highs.infinity, k - 1, entries);
      }
    } else if (cut.kind === "benchSide" && w) {
      for (let t = 0; t < T; t++) {
        for (let side = 0; side < 2; side++) {
          const entries = [];
          for (let p = 0; p < N; p++) {
            entries.push([w[p][t][side], inSet.has(p) ? 1 : -1]);
          }
          builder.addRow(-highs.infinity, k - 1, entries);
        }
      }
    }
  }

  return { modelData: builder.build(), x, w, y };
}

/**
 * Solves exact seat ordering for a single table (ring) or bench side (path) using HiGHS.
 * Returns ordered array of global person indices, or null if infeasible.
 */
function solveSeatOrder(
  highs,
  guestIndices,
  isRing,
  nextToEdges,
  notNextToEdges,
  seed,
  timeLimitSec
) {
  const k = guestIndices.length;
  if (k <= 1) return [...guestIndices];

  const rng = mulberry32(seed);
  const localIndex = new Map();
  guestIndices.forEach((g, idx) => localIndex.set(g, idx));

  const localNext = nextToEdges
    .filter((e) => localIndex.has(e.a) && localIndex.has(e.b))
    .map((e) => [localIndex.get(e.a), localIndex.get(e.b)]);
  const localNotNext = notNextToEdges
    .filter((e) => localIndex.has(e.a) && localIndex.has(e.b))
    .map((e) => [localIndex.get(e.a), localIndex.get(e.b)]);

  // Trivial 2-seat case
  if (k === 2) {
    if (localNotNext.length > 0) return null;
    return rng() < 0.5 ? [guestIndices[0], guestIndices[1]] : [guestIndices[1], guestIndices[0]];
  }

  // Fast path if no local constraints on this seat group
  if (localNext.length === 0 && localNotNext.length === 0) {
    const shuffled = [...guestIndices];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
  }

  const builder = new CSRModelBuilder(
    highs.infinity,
    highs.constants.variableType,
    highs.constants.objectiveSense
  );

  // u[i][s] = 1 if local guest i sits in seat s
  const u = Array.from({ length: k }, () => new Int32Array(k));
  for (let i = 0; i < k; i++) {
    for (let s = 0; s < k; s++) {
      u[i][s] = builder.addBinary((rng() * 2 - 1) * 0.1);
    }
  }

  // Bijection constraints
  for (let i = 0; i < k; i++) {
    const row = [];
    for (let s = 0; s < k; s++) row.push([u[i][s], 1]);
    builder.addRow(1, 1, row);
  }
  for (let s = 0; s < k; s++) {
    const row = [];
    for (let i = 0; i < k; i++) row.push([u[i][s], 1]);
    builder.addRow(1, 1, row);
  }

  const neighborsOfSeat = (s) => {
    if (isRing) {
      return [(s - 1 + k) % k, (s + 1) % k];
    }
    const list = [];
    if (s > 0) list.push(s - 1);
    if (s + 1 < k) list.push(s + 1);
    return list;
  };

  // Next-to constraints
  for (const [a, b] of localNext) {
    for (let s = 0; s < k; s++) {
      const entries = [[u[a][s], 1]];
      for (const sn of neighborsOfSeat(s)) {
        entries.push([u[b][sn], -1]);
      }
      builder.addRow(-highs.infinity, 0, entries);
    }
  }

  // Not-next-to constraints (adjacent seat pairs)
  const adjSeatPairs = [];
  for (let s = 0; s < (isRing ? k : k - 1); s++) {
    adjSeatPairs.push([s, (s + 1) % k]);
  }
  for (const [a, b] of localNotNext) {
    for (const [s1, s2] of adjSeatPairs) {
      builder.addRow(-highs.infinity, 1, [
        [u[a][s1], 1],
        [u[b][s2], 1],
      ]);
      builder.addRow(-highs.infinity, 1, [
        [u[b][s1], 1],
        [u[a][s2], 1],
      ]);
    }
  }

  const modelData = builder.build();
  const result = highs.withModel(modelData, (model) => {
    model.options.set({
      output_flag: false,
      time_limit: Math.max(0.1, timeLimitSec),
      random_seed: seed,
    });
    const runRes = model.run();
    const primalStatus = model.info.get("primal_solution_status");
    if (
      runRes.modelStatus === highs.constants.modelStatus.infeasible ||
      primalStatus !== highs.constants.solutionStatus.feasible
    ) {
      return { feasible: false, status: runRes.modelStatus };
    }
    const sol = model.getSolution();
    const ordered = new Array(k);
    for (let s = 0; s < k; s++) {
      for (let i = 0; i < k; i++) {
        if (sol.colValue[u[i][s]] > 0.5) {
          ordered[s] = guestIndices[i];
          break;
        }
      }
    }
    return { feasible: true, ordered };
  });

  return result.feasible ? result.ordered : null;
}

/**
 * Elastic relaxation MILP to diagnose which rules conflict when Stage 1 is infeasible.
 */
function diagnoseConflicts(highs, prep, timeLimitSec) {
  const {
    tableShape,
    minPerTable,
    maxPerTable,
    N,
    Tmin,
    Tmax,
    rules,
  } = prep;
  if (rules.length === 0) {
    return "No valid seating plan exists with the current table limits.";
  }

  const isBench = tableShape === "bench";
  const T = Tmax;
  const builder = new CSRModelBuilder(
    highs.infinity,
    highs.constants.variableType,
    highs.constants.objectiveSense
  );

  const y = [];
  for (let t = 0; t < T; t++) {
    y.push(t < Tmin ? builder.addFixedBinary(0, 1) : builder.addBinary(0));
  }
  const x = Array.from({ length: N }, () => new Int32Array(T));
  for (let p = 0; p < N; p++) {
    for (let t = 0; t < T; t++) {
      x[p][t] = builder.addBinary(0);
    }
  }

  let w = null;
  if (isBench) {
    w = Array.from({ length: N }, () =>
      Array.from({ length: T }, () => [builder.addBinary(0), builder.addBinary(0)])
    );
    for (let p = 0; p < N; p++) {
      for (let t = 0; t < T; t++) {
        builder.addRow(0, 0, [
          [w[p][t][0], 1],
          [w[p][t][1], 1],
          [x[p][t], -1],
        ]);
      }
    }
    for (let t = 0; t < T; t++) {
      const entries = [];
      for (let p = 0; p < N; p++) {
        entries.push([w[p][t][0], 1]);
        entries.push([w[p][t][1], -1]);
      }
      builder.addRow(0, 1, entries);
    }
  }

  for (let p = 0; p < N; p++) {
    const entries = [];
    for (let t = 0; t < T; t++) entries.push([x[p][t], 1]);
    builder.addRow(1, 1, entries);
  }
  for (let t = 0; t < T; t++) {
    const minE = [[y[t], -minPerTable]];
    const maxE = [[y[t], -maxPerTable]];
    for (let p = 0; p < N; p++) {
      minE.push([x[p][t], 1]);
      maxE.push([x[p][t], 1]);
    }
    builder.addRow(0, highs.infinity, minE);
    builder.addRow(-highs.infinity, 0, maxE);
  }

  // Slack variable per rule
  const vCols = rules.map((r) => {
    const v = builder.addBinary(1.0);
    if (r.type === "same_table" || (r.type === "next_to" && !isBench)) {
      for (let t = 0; t < T; t++) {
        builder.addRow(-highs.infinity, 0, [
          [x[r.a][t], 1],
          [x[r.b][t], -1],
          [v, -1],
        ]);
        builder.addRow(-highs.infinity, 0, [
          [x[r.b][t], 1],
          [x[r.a][t], -1],
          [v, -1],
        ]);
      }
    } else if (r.type === "next_to" && isBench) {
      for (let t = 0; t < T; t++) {
        for (let side = 0; side < 2; side++) {
          builder.addRow(-highs.infinity, 0, [
            [w[r.a][t][side], 1],
            [w[r.b][t][side], -1],
            [v, -1],
          ]);
          builder.addRow(-highs.infinity, 0, [
            [w[r.b][t][side], 1],
            [w[r.a][t][side], -1],
            [v, -1],
          ]);
        }
      }
    } else if (r.type === "different_table") {
      for (let t = 0; t < T; t++) {
        builder.addRow(-highs.infinity, 1, [
          [x[r.a][t], 1],
          [x[r.b][t], 1],
          [v, -1],
        ]);
      }
    } else if (r.type === "not_next_to") {
      if (isBench && Math.ceil(minPerTable / 2) <= 2) {
        for (let t = 0; t < T; t++) {
          for (let side = 0; side < 2; side++) {
            const entries = [
              [w[r.a][t][side], -3],
              [w[r.b][t][side], -3],
              [v, 3],
            ];
            for (let p = 0; p < N; p++) entries.push([w[p][t][side], 1]);
            builder.addRow(-3, highs.infinity, entries);
          }
        }
      } else if (!isBench && minPerTable <= 3) {
        for (let t = 0; t < T; t++) {
          const entries = [
            [x[r.a][t], -4],
            [x[r.b][t], -4],
            [v, 4],
          ];
          for (let p = 0; p < N; p++) entries.push([x[p][t], 1]);
          builder.addRow(-4, highs.infinity, entries);
        }
      }
    }
    return v;
  });

  const modelData = builder.build();
  const relaxed = highs.withModel(modelData, (model) => {
    model.options.set({
      output_flag: false,
      time_limit: Math.max(0.2, timeLimitSec),
    });
    model.run();
    if (model.info.get("primal_solution_status") !== highs.constants.solutionStatus.feasible) {
      return null;
    }
    const sol = model.getSolution();
    return rules.filter((_, idx) => sol.colValue[vCols[idx]] > 0.5).map((r) => r.label);
  });

  if (relaxed && relaxed.length > 0) {
    return `Could not satisfy all rules simultaneously. Removing or changing ${relaxed.length} rule(s) would allow a valid plan: ${relaxed.join("; ")}.`;
  }
  return "No valid seating plan exists that satisfies all table size limits, partner pairings, and overrides.";
}

/**
 * End-to-end dynamic MILP solve for a seating plan using an initialized HiGHS runtime.
 */
export function solvePlan(highs, plan, options = {}) {
  const timeoutMs = options.timeoutMs ?? 15000;
  const startMs = Date.now();
  const deadlineMs = startMs + timeoutMs;
  const baseSeed =
    options.seed ?? Math.floor(Math.random() * 2147483645) + 1;

  const prep = validateAndPreprocess(plan);
  const {
    tableShape,
    N,
    Tmax,
    nextToEdges,
    notNextToEdges,
    people,
    columns,
  } = prep;
  const isBench = tableShape === "bench";

  const cuts = [];
  const MAX_BENDERS_ITER = 16;

  for (let iter = 0; iter < MAX_BENDERS_ITER; iter++) {
    const remainingSec = (deadlineMs - Date.now()) / 1000;
    if (remainingSec <= 0.05) {
      throw new PlanningValidationError(
        "Planning timed out after 15 seconds without finding a valid seating plan."
      );
    }

    const iterSeed = ((baseSeed + iter * 7919) % 2147483645) + 1;
    const { modelData, x, w } = buildStage1Model(highs, prep, cuts, iterSeed);

    const stage1 = highs.withModel(modelData, (model) => {
      model.options.set({
        output_flag: false,
        time_limit: Math.max(0.1, remainingSec),
        random_seed: iterSeed,
        mip_rel_gap: 0.005,
      });
      const runRes = model.run();
      const primalStatus = model.info.get("primal_solution_status");
      const hasFeasible =
        primalStatus === highs.constants.solutionStatus.feasible;

      if (
        runRes.modelStatus === highs.constants.modelStatus.infeasible ||
        runRes.modelStatus === highs.constants.modelStatus.unboundedOrInfeasible
      ) {
        return { kind: "infeasible" };
      }
      if (!hasFeasible) {
        return { kind: "timeout" };
      }

      const sol = model.getSolution();
      const tables = [];
      for (let t = 0; t < Tmax; t++) {
        const tableGuests = [];
        const side0 = [];
        const side1 = [];
        for (let p = 0; p < N; p++) {
          if (sol.colValue[x[p][t]] > 0.5) {
            tableGuests.push(p);
            if (isBench && w) {
              if (sol.colValue[w[p][t][0]] > 0.5) side0.push(p);
              else side1.push(p);
            }
          }
        }
        if (tableGuests.length > 0) {
          tables.push({ tableGuests, side0, side1 });
        }
      }
      return { kind: "ok", tables };
    });

    if (stage1.kind === "timeout") {
      throw new PlanningValidationError(
        "Planning timed out after 15 seconds without finding a valid seating plan."
      );
    }

    if (stage1.kind === "infeasible") {
      if (cuts.length === 0) {
        const diagBudget = Math.max(0.5, Math.min(2.0, (deadlineMs - Date.now()) / 1000));
        const reason = diagnoseConflicts(highs, prep, diagBudget);
        throw new PlanningValidationError(reason);
      }
      throw new PlanningValidationError(
        "No valid seat arrangement exists that satisfies all 'next to' and 'not next to' rules within the configured table sizes."
      );
    }

    // Stage 2: order seats per table / per bench side
    let cutAdded = false;
    const orderedTables = [];

    for (let ti = 0; ti < stage1.tables.length; ti++) {
      const tbl = stage1.tables[ti];
      const remSec = Math.max(0.2, (deadlineMs - Date.now()) / 1000);
      const seatSeed = ((iterSeed + (ti + 1) * 104729) % 2147483645) + 1;

      if (isBench) {
        const s0Order = solveSeatOrder(
          highs,
          tbl.side0,
          false,
          nextToEdges,
          notNextToEdges,
          seatSeed,
          remSec
        );
        if (!s0Order) {
          cuts.push({ kind: "benchSide", guestIndices: tbl.side0 });
          cutAdded = true;
          break;
        }
        const s1Order = solveSeatOrder(
          highs,
          tbl.side1,
          false,
          nextToEdges,
          notNextToEdges,
          seatSeed + 1,
          remSec
        );
        if (!s1Order) {
          cuts.push({ kind: "benchSide", guestIndices: tbl.side1 });
          cutAdded = true;
          break;
        }
        orderedTables.push({
          index: orderedTables.length + 1,
          seats: [...s0Order, ...s1Order].map((idx) => people[idx].id),
        });
      } else {
        const ringOrder = solveSeatOrder(
          highs,
          tbl.tableGuests,
          true,
          nextToEdges,
          notNextToEdges,
          seatSeed,
          remSec
        );
        if (!ringOrder) {
          cuts.push({ kind: "table", guestIndices: tbl.tableGuests });
          cutAdded = true;
          break;
        }
        orderedTables.push({
          index: orderedTables.length + 1,
          seats: ringOrder.map((idx) => people[idx].id),
        });
      }
    }

    if (!cutAdded) {
      const peopleById = {};
      for (const p of people) {
        peopleById[p.id] = { id: p.id, name: p.name, values: { ...p.values } };
      }
      return {
        durationMs: Math.max(1, Date.now() - startMs),
        snapshot: {
          tableShape,
          columns,
          peopleById,
          tables: orderedTables,
        },
      };
    }
  }

  throw new PlanningValidationError(
    "Could not find a valid seat arrangement satisfying all adjacency overrides."
  );
}
