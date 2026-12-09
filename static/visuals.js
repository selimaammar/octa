function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  for (const c of children.flat()) {
    if (c != null)
      n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return n;
}
function svgEl(tag, attrs = {}, text) {
  const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (text !== undefined) n.textContent = String(text);
  return n;
}
let serial = 0;
export function renderVisual(visual, sources = []) {
  if (!visual || typeof visual !== "object") return null;
  const figure = el(
    "figure",
    { class: "visual" },
    el("figcaption", {}, visual.title || "From your material"),
  );
  if (visual.kind === "chart") {
    const labels = visual.labels,
      values = visual.values;
    if (
      !Array.isArray(labels) ||
      !Array.isArray(values) ||
      !values.length ||
      labels.length !== values.length ||
      values.length > 30 ||
      values.some((x) => typeof x !== "number" || !Number.isFinite(x)) ||
      !["bar", "line"].includes(visual.chart_type)
    )
      return null;
    const id = "chart-" + serial++,
      width = 720,
      height = 340,
      left = 64,
      right = 20,
      top = 20,
      bottom = 65,
      pw = width - left - right,
      ph = height - top - bottom;
    let min = Math.min(0, ...values),
      max = Math.max(0, ...values);
    if (min === max) max = min + 1;
    const range = max - min,
      sy = (v) => top + ((max - v) / range) * ph,
      slot = pw / values.length,
      x = (i) => left + slot * (i + 0.5);
    const svg = svgEl("svg", {
      viewBox: `0 0 ${width} ${height}`,
      role: "img",
      "aria-labelledby": id,
    });
    svg.append(
      svgEl("title", { id }, visual.title || "Source data chart"),
      svgEl("desc", {}, labels.map((l, i) => `${l}: ${values[i]}`).join("; ")),
    );
    for (let i = 0; i <= 4; i++) {
      const v = min + (range * i) / 4,
        y = sy(v);
      svg.append(
        svgEl("line", {
          x1: left,
          y1: y,
          x2: width - right,
          y2: y,
          stroke: "var(--subtle)",
          "stroke-width": 1,
        }),
        svgEl(
          "text",
          {
            x: left - 10,
            y: y + 4,
            fill: "var(--muted)",
            "font-size": 12,
            "text-anchor": "end",
          },
          Number(v.toPrecision(4)).toString(),
        ),
      );
    }
    svg.append(
      svgEl("line", {
        x1: left,
        y1: sy(0),
        x2: width - right,
        y2: sy(0),
        stroke: "var(--border)",
      }),
    );
    if (visual.chart_type === "line") {
      svg.append(
        svgEl("polyline", {
          points: values.map((v, i) => `${x(i)},${sy(v)}`).join(" "),
          fill: "none",
          stroke: "var(--accent)",
          "stroke-width": 3,
        }),
      );
      values.forEach((v, i) =>
        svg.append(
          svgEl("circle", { cx: x(i), cy: sy(v), r: 4, fill: "var(--accent)" }),
        ),
      );
    } else
      values.forEach((v, i) =>
        svg.append(
          svgEl("rect", {
            x: x(i) - slot * 0.3,
            y: Math.min(sy(v), sy(0)),
            width: Math.max(1, slot * 0.6),
            height: Math.max(1, Math.abs(sy(v) - sy(0))),
            rx: 3,
            fill: "var(--accent)",
            opacity: 0.8,
          }),
        ),
      );
    labels.forEach((l, i) => {
      const str = String(l);
      svg.append(
        svgEl(
          "text",
          {
            x: x(i),
            y: height - bottom + 23,
            fill: "var(--muted)",
            "font-size": Math.max(9, Math.min(12, 90 / labels.length)),
            "text-anchor": "middle",
          },
          str.length > 14 ? str.slice(0, 12) + "…" : str,
        ),
      );
    });
    if (visual.x_label)
      svg.append(
        svgEl(
          "text",
          {
            x: left + pw / 2,
            y: height - 10,
            fill: "var(--muted)",
            "text-anchor": "middle",
            "font-size": 13,
          },
          visual.x_label,
        ),
      );
    if (visual.y_label)
      svg.append(
        svgEl(
          "text",
          {
            x: 14,
            y: top + ph / 2,
            transform: `rotate(-90 14 ${top + ph / 2})`,
            fill: "var(--muted)",
            "text-anchor": "middle",
            "font-size": 13,
          },
          visual.y_label,
        ),
      );
    figure.append(svg);
    const table = el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { scope: "col" }, visual.x_label || "Item"),
          el("th", { scope: "col" }, visual.y_label || "Value"),
        ),
      ),
      el(
        "tbody",
        {},
        labels.map((l, i) =>
          el("tr", {}, el("th", { scope: "row" }, l), el("td", {}, values[i])),
        ),
      ),
    );
    figure.append(
      el("details", {}, el("summary", {}, "View the numbers"), table),
    );
  } else if (visual.kind === "diagram") {
    if (!Array.isArray(visual.nodes) || !visual.nodes.length) return null;
    const nodes = visual.nodes
        .slice(0, 20)
        .filter(
          (x) => x && typeof x.id === "string" && typeof x.label === "string",
        ),
      lookup = new Map(nodes.map((x) => [x.id, x.label]));
    const edges = Array.isArray(visual.edges)
      ? visual.edges
          .filter((e) => e && lookup.has(e.from) && lookup.has(e.to))
          .slice(0, 40)
      : [];
    const node = (id) => el("div", { class: "diagram-node" }, lookup.get(id));
    const connector = (edge) =>
      el(
        "div",
        { class: "diagram-connector" },
        el("span", { class: "diagram-edge-label" }, edge.label || ""),
        el("span", { class: "diagram-arrow", "aria-hidden": "true" }),
      );
    const description = edges
      .map(
        (edge) =>
          `${lookup.get(edge.from)} ${edge.label || "→"} ${lookup.get(edge.to)}.`,
      )
      .join(" ");
    const graph = el("div", {
      class: "diagram-graph",
      role: "img",
      "aria-label": description || nodes.map((n) => n.label).join("; "),
    });

    // A short, unbranched chain shares its middle concepts. Branches and cycles
    // retain one explicitly directed row per source relationship.
    const incoming = new Map(),
      outgoing = new Map();
    for (const edge of edges) {
      incoming.set(edge.to, (incoming.get(edge.to) || 0) + 1);
      outgoing.set(edge.from, (outgoing.get(edge.from) || 0) + 1);
    }
    const starts = nodes.filter(
      (n) => !incoming.has(n.id) && outgoing.has(n.id),
    );
    let chain = [];
    if (
      starts.length === 1 &&
      edges.length > 1 &&
      edges.length <= 3 &&
      [...incoming.values(), ...outgoing.values()].every((count) => count === 1)
    ) {
      let current = starts[0].id;
      const visited = new Set();
      while (!visited.has(current)) {
        visited.add(current);
        const edge = edges.find((candidate) => candidate.from === current);
        if (!edge) break;
        chain.push(edge);
        current = edge.to;
      }
      if (chain.length !== edges.length) chain = [];
    }
    if (chain.length) {
      const row = el(
        "div",
        {
          class: "diagram-path",
          "aria-hidden": "true",
          style: `--node-count:${chain.length + 1}`,
        },
        node(chain[0].from),
      );
      for (const edge of chain) row.append(connector(edge), node(edge.to));
      graph.append(row);
    } else {
      for (const edge of edges) {
        graph.append(
          el(
            "div",
            {
              class: "diagram-path",
              "aria-hidden": "true",
              style: "--node-count:2",
            },
            node(edge.from),
            connector(edge),
            node(edge.to),
          ),
        );
      }
    }
    const connected = new Set(edges.flatMap((edge) => [edge.from, edge.to]));
    const isolated = nodes.filter((n) => !connected.has(n.id));
    if (isolated.length) {
      graph.append(
        el(
          "div",
          { class: "diagram-nodes", "aria-hidden": "true" },
          isolated.map((n) => node(n.id)),
        ),
      );
      if (description)
        graph.setAttribute(
          "aria-label",
          description +
            " Other concepts: " +
            isolated.map((n) => n.label).join("; "),
        );
    }
    figure.append(graph);
  } else return null;
  if (Array.isArray(visual.source_ids) && visual.source_ids.length)
    figure.append(
      el(
        "p",
        { class: "tiny", style: "margin:15px 0 0" },
        "Source: " +
          visual.source_ids
            .map((id) => {
              const source = sources.find((s) => s.id === id);
              return source
                ? source.name + (source.locator ? " · " + source.locator : "")
                : id;
            })
            .join("; "),
      ),
    );
  return figure;
}
