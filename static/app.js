import { renderVisual } from "./visuals.js";
const $ = (s) => document.querySelector(s);
const state = {
  user: null,
  courses: [],
  course: null,
  notes: [],
  note: null,
  view: "sample",
  sampleIndex: 1,
  ready: false,
};
const main = $("#main"),
  header = $("#header"),
  dialog = $("#dialog");
let routeSeq = 0,
  toastTimer,
  dialogCleanup = null,
  pendingAdd = null;
function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") n.className = v;
    else if (k.startsWith("on"))
      n.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "text") n.textContent = v;
    else if (
      k === "checked" ||
      k === "disabled" ||
      k === "hidden" ||
      k === "required"
    )
      n[k] = v;
    else n.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c !== null && c !== undefined && c !== false)
      n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return n;
}
function btn(text, onClick, className = "button", attrs = {}) {
  return el(
    "button",
    { type: "button", class: className, onClick, ...attrs },
    text,
  );
}
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(svg.namespaceURI, "use");
  use.setAttribute("href", "/assets/icons.svg#" + name);
  svg.append(use);
  return svg;
}
async function api(path, options = {}) {
  let r;
  try {
    r = await fetch(path, {
      credentials: "same-origin",
      ...options,
      headers: {
        ...(options.body instanceof FormData
          ? {}
          : options.body
            ? { "Content-Type": "application/json" }
            : {}),
        ...options.headers,
      },
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw Error(
      "We could not reach Octa. Check your connection and try again.",
    );
  }
  let d;
  try {
    d = await r.json();
  } catch {
    throw Error("Octa is temporarily unavailable. Please try again.");
  }
  if (!r.ok) {
    const msg =
      typeof d.detail === "string"
        ? d.detail
        : typeof d.error === "string"
          ? d.error
          : "That could not be completed. Please try again.";
    const e = Error(msg);
    e.status = r.status;
    throw e;
  }
  return d;
}
function toast(message) {
  const n = $("#toast");
  n.textContent = message;
  n.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (n.hidden = true), 4500);
}
function changeTheme() {
  const next =
    document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("octa-theme", next);
  } catch {}
  document.querySelector('meta[name="theme-color"]').content =
    next === "dark" ? "#14151f" : "#f8f9fd";
  renderHeader();
  updateParachute();
}
function updateParachute() {
  const img = $("#parachute-image");
  if (img)
    img.src =
      document.documentElement.dataset.theme === "light"
        ? "/assets/parachute-light.png"
        : "/assets/parachute.png";
}
function closeMenus() {
  header.querySelectorAll("details[open]").forEach((d) => (d.open = false));
}
function renderHeader() {
  const sample = state.view === "sample" || state.view === "sample-course";
  const brand = el(
    "a",
    { href: "#sample/parachute", class: "brand", "aria-label": "Octa home" },
    el("img", {
      src: "/assets/logo.png",
      alt: "Octa",
      width: "108",
      height: "44",
    }),
  );
  const crumb = el(
    "nav",
    { class: "breadcrumb", "aria-label": "Breadcrumb" },
    el("span", { class: "divider", "aria-hidden": "true" }, "/"),
    el("a", { href: "#courses" }, "Courses"),
  );
  if (sample || state.course) {
    crumb.append(
      el("span", { class: "divider", "aria-hidden": "true" }, "/"),
      el(
        "a",
        {
          class: "current",
          href: sample
            ? "#sample-course"
            : "#course/" + encodeURIComponent(state.course.id),
        },
        sample ? "Motion & forces" : state.course.name,
      ),
    );
    if (sample) crumb.append(el("span", { class: "sample-tag" }, "Sample"));
  }
  const actions = el("div", { class: "header-actions" });
  const dark = document.documentElement.dataset.theme === "dark";
  actions.append(
    btn(icon(dark ? "sun" : "moon"), changeTheme, "icon-button", {
      "aria-label": dark ? "Switch to light theme" : "Switch to dark theme",
      title: dark ? "Switch to light theme" : "Switch to dark theme",
    }),
  );
  const add = el(
    "details",
    { class: "popover" },
    el("summary", { class: "button add-trigger" }, "+ Add"),
  );
  const menu = el("div", { class: "dropdown" });
  for (const [k, label, ic] of [
    ["files", "Upload files", "upload"],
    ["folder", "Upload a folder", "folder"],
    ["text", "Write or paste", "pen"],
    ["audio", "Record audio", "mic"],
  ])
    menu.append(
      btn(
        [icon(ic), label],
        () => {
          closeMenus();
          startAdd(k);
        },
        "",
      ),
    );
  add.append(menu);
  actions.append(add);
  if (state.user) {
    const account = el(
      "details",
      { class: "popover" },
      el(
        "summary",
        { class: "avatar icon-button", "aria-label": "Account menu" },
        (state.user.name || state.user.email || "O").slice(0, 1).toUpperCase(),
      ),
    );
    account.append(
      el(
        "div",
        { class: "dropdown" },
        el(
          "div",
          { class: "account-info" },
          state.user.name || "Your account",
          el("br"),
          state.user.email,
        ),
        el("a", { href: "#courses", onClick: closeMenus }, "Your courses"),
        legalLink("Terms and privacy"),
        btn("Log out", logout, ""),
        btn("Delete account", deleteAccountDialog, ""),
      ),
    );
    actions.append(account);
  } else
    actions.append(btn("Log in", () => authDialog("login"), "button quiet"));
  header.replaceChildren(brand, crumb, actions);
}
const sampleSources = [
  {
    id: "S1",
    name: "Motion & forces — sample notes",
    locator: "Air resistance",
    excerpt:
      "Air resistance, or drag, acts opposite to motion through the air. A larger canopy pushes against more air.",
  },
  {
    id: "S2",
    name: "Motion & forces — sample notes",
    locator: "Resultant force",
    excerpt:
      "Immediately after the parachute opens, upward drag is greater than downward weight. The resultant upward force slows the downward motion.",
  },
  {
    id: "S3",
    name: "Motion & forces — sample notes",
    locator: "A gentler descent",
    excerpt:
      "As the person slows down, drag decreases. Eventually drag balances weight at a lower terminal speed.",
  },
];
const samples = [
  {
    slug: "forces",
    title: "Two forces, one falling person",
    lead: "Gravity pulls down. Air resistance pushes back.",
    text: "A falling person has weight acting downward and drag acting upward. The difference between these forces determines how their motion changes.",
    figure: "Weight ↓     ↑ Drag",
    practice: [
      {
        question: "Which direction does drag act when a person falls?",
        answer: "Upward, opposite to the downward motion through the air.",
        source_ids: ["S1"],
      },
    ],
  },
  {
    slug: "parachute",
    title: "Why a parachute slows you down",
    lead: "Once the canopy opens, it pushes against more air.",
    text: "The upward force of drag briefly exceeds the downward force of gravity, so the fall slows.",
    practice: [
      {
        question:
          "Why does the person slow down immediately after the canopy opens?",
        answer:
          "The larger canopy increases air resistance. Upward drag briefly exceeds downward weight, so the resultant upward force slows the descent.",
        source_ids: ["S1", "S2"],
      },
      {
        question: "Does opening the parachute change the person’s weight?",
        answer:
          "No. Weight stays approximately the same; the larger canopy changes the drag force.",
        source_ids: ["S2"],
      },
    ],
  },
  {
    slug: "terminal-speed",
    title: "A new, gentler terminal speed",
    lead: "Slowing down also reduces air resistance.",
    text: "After the parachute opens, drag gradually falls until it balances weight again. The person keeps moving downward, now at a much lower constant speed.",
    figure: "Drag = weight",
    practice: [
      {
        question: "What happens when drag and weight balance?",
        answer:
          "The resultant force is zero. The person continues falling at a constant terminal speed.",
        source_ids: ["S3"],
      },
    ],
  },
];
function sourceDisclosure(sources = []) {
  const details = el(
    "details",
    { class: "source-disclosure" },
    el(
      "summary",
      {},
      `${sources.length} ${sources.length === 1 ? "source" : "sources"}`,
    ),
  );
  const list = el("div", { class: "source-list" });
  for (const s of sources)
    list.append(
      el(
        "div",
        { class: "source-item", id: "source-" + String(s.id) },
        el("strong", {}, s.name || "Source"),
        s.locator ? el("span", {}, " · " + s.locator) : null,
        s.excerpt ? el("p", {}, s.excerpt) : null,
      ),
    );
  details.append(list);
  return details;
}
function practiceBlock(items, sources = []) {
  if (!Array.isArray(items) || !items.length) return null;
  const section = el(
    "section",
    { class: "practice", "aria-labelledby": "practice-title" },
    el("h2", { id: "practice-title" }, "Practice"),
  );
  items.forEach((item, i) => {
    const answerId = "practice-answer-" + i;
    const answer = el(
      "div",
      { class: "practice-answer", id: answerId, hidden: true },
      el("p", {}, item.answer),
      el(
        "p",
        { class: "tiny" },
        (item.source_ids || [])
          .map((id) => {
            const s = sources.find((x) => x.id === id);
            return s ? `${s.name}${s.locator ? " · " + s.locator : ""}` : id;
          })
          .join(" · "),
      ),
    );
    const status = el("p", { class: "practice-status", role: "status" });
    const show = btn(
      "Show answer",
      () => {
        answer.hidden = !answer.hidden;
        show.textContent = answer.hidden ? "Show answer" : "Hide answer";
        show.setAttribute("aria-expanded", String(!answer.hidden));
      },
      "button",
      { "aria-expanded": "false", "aria-controls": answerId },
    );
    answer.append(
      el(
        "div",
        { class: "practice-controls" },
        btn(
          "Got it",
          () => {
            status.textContent = "Noted. Keep going when you’re ready.";
          },
          "button quiet",
        ),
        btn(
          "Try again",
          () => {
            answer.hidden = true;
            show.textContent = "Show answer";
            show.setAttribute("aria-expanded", "false");
            status.textContent = "Take another moment, then check your answer.";
            show.focus();
          },
          "button quiet",
        ),
      ),
    );
    section.append(
      el(
        "article",
        { class: "practice-card" },
        el("p", { class: "practice-question" }, item.question),
        show,
        answer,
        status,
      ),
    );
  });
  return section;
}
function renderSample() {
  const s = samples[state.sampleIndex];
  document.title = s.title + " · Octa";
  const article = el(
    "article",
    { class: "reader" },
    el("h1", {}, s.title),
    el("p", { class: "lead" }, s.lead),
  );
  if (s.slug === "parachute") {
    const fig = el(
      "figure",
      {
        class: "sample-figure",
        "aria-label":
          "Parachute with an upward drag arrow larger than the downward weight arrow",
      },
      el("img", {
        id: "parachute-image",
        src: "/assets/parachute.png",
        alt: "An open lavender parachute: upward drag briefly exceeds downward weight.",
        width: 540,
        height: 350,
      }),
    );
    article.append(fig);
  } else article.append(el("div", { class: "sample-short-figure" }, s.figure));
  article.append(
    el("p", { class: "note-text" }, s.text),
    sourceDisclosure(sampleSources),
  );
  const pager = el("nav", {
    class: "note-pagination",
    "aria-label": "Sample note navigation",
  });
  pager.append(
    el(
      "a",
      { href: "#sample/" + samples[(state.sampleIndex + 2) % 3].slug },
      icon("back"),
      "Previous note",
    ),
    el(
      "a",
      { href: "#sample/" + samples[(state.sampleIndex + 1) % 3].slug },
      "Next note",
      icon("arrow"),
    ),
  );
  article.append(
    pager,
    practiceBlock(s.practice, sampleSources),
    el(
      "p",
      { class: "tiny", style: "margin-top:28px" },
      "A sample to explore Octa. Your own notes stay in your account.",
    ),
  );
  main.replaceChildren(article);
  updateParachute();
}
function renderSampleCourse() {
  document.title = "Motion & forces · Octa";
  main.replaceChildren(
    el(
      "section",
      { class: "list-page" },
      el(
        "div",
        { class: "page-top" },
        el(
          "div",
          {},
          el("h1", {}, "Motion & forces"),
          el("p", {}, "Three short notes to get a feel for Octa."),
        ),
      ),
      el(
        "div",
        { class: "note-list" },
        samples.map((s) =>
          el(
            "a",
            { class: "note-row", href: "#sample/" + s.slug },
            el(
              "div",
              {},
              el("div", { class: "note-row-title" }, s.title),
              el("div", { class: "tiny" }, "Sample note"),
            ),
            el("span", { class: "arrow", "aria-hidden": "true" }, "→"),
          ),
        ),
      ),
      el(
        "div",
        { class: "note-toolbar" },
        btn(
          "Create your own course",
          () => (state.user ? courseDialog() : authDialog("register")),
          "button",
        ),
      ),
    ),
  );
}
function renderCourses() {
  document.title = "Your courses · Octa";
  const page = el(
    "section",
    { class: "list-page" },
    el(
      "div",
      { class: "page-top" },
      el("div", {}, el("h1", {}, "Your courses"), null),
      btn(
        "+ New course",
        () => (state.user ? courseDialog() : authDialog("register")),
        "button",
      ),
    ),
  );
  if (!state.user) {
    page.append(
      el(
        "div",
        { class: "empty-state" },
        el("h2", {}, "Save your own notes"),
        el(
          "p",
          {},
          "Create an account to keep your courses, notes and practice together.",
        ),
        btn("Create account", () => authDialog("register"), "button primary"),
        el(
          "p",
          { style: "margin-top:20px" },
          el("a", { href: "#sample-course" }, "Explore the sample course"),
        ),
      ),
    );
  } else if (!state.courses.length) {
    page.append(
      el(
        "div",
        { class: "empty-state" },
        el("h2", {}, "No courses yet"),
        el(
          "p",
          {},
          "Give it a name, then add a reading, a lecture or your own words.",
        ),
        btn("Create course", courseDialog, "button primary"),
      ),
    );
  } else {
    const grid = el("div", { class: "course-grid" });
    for (const c of state.courses)
      grid.append(
        el(
          "a",
          { class: "course-card", href: "#course/" + encodeURIComponent(c.id) },
          el("span", { class: "course-icon", "aria-hidden": "true" }, "◈"),
          el("h2", {}, c.name),
          el(
            "span",
            { class: "tiny" },
            Number.isFinite(c.note_count)
              ? `${c.note_count} ${c.note_count === 1 ? "note" : "notes"}`
              : "Open course →",
          ),
        ),
      );
    page.append(grid);
  }
  main.replaceChildren(page);
}
function renderCourse() {
  document.title = state.course.name + " · Octa";
  const page = el(
    "section",
    { class: "list-page" },
    el(
      "div",
      { class: "page-top" },
      el(
        "div",
        {},
        el("h1", {}, state.course.name),
        el(
          "p",
          {},
          `${state.notes.length} ${state.notes.length === 1 ? "note" : "notes"}`,
        ),
      ),
    ),
  );
  if (!state.notes.length)
    page.append(
      el(
        "div",
        { class: "empty-state" },
        el("h2", {}, "No notes yet"),
        el(
          "p",
          {},
          "Upload course material, paste your notes or record an explanation.",
        ),
        btn("Write or paste", () => startAdd("text"), "button primary"),
      ),
    );
  else
    page.append(
      el(
        "div",
        { class: "note-list" },
        state.notes.map((n) =>
          el(
            "a",
            { class: "note-row", href: "#note/" + encodeURIComponent(n.id) },
            el(
              "div",
              {},
              el(
                "div",
                { class: "note-row-title" },
                n.title || "Untitled note",
              ),
              el(
                "div",
                { class: "tiny" },
                formatDate(n.updated_at || n.created_at),
              ),
            ),
            el("span", { class: "arrow", "aria-hidden": "true" }, "→"),
          ),
        ),
      ),
    );
  main.replaceChildren(page);
}
function formatDate(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? "Saved note"
    : new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      }).format(d);
}
function renderNote() {
  const n = state.note;
  document.title = n.title + " · Octa";
  const article = el(
    "article",
    { class: "reader" },
    el(
      "p",
      { class: "personal-kicker" },
      "Saved in " + (state.course?.name || "your course"),
    ),
    el("h1", {}, n.title || "Untitled note"),
  );
  (n.sections || []).forEach((s, i) => {
    article.append(
      el(
        "section",
        { class: "note-section" },
        s.heading ? el("h2", {}, s.heading) : null,
        el("p", { class: "note-text" }, s.text || ""),
        s.source_ids?.length
          ? el(
              "p",
              { class: "note-ref" },
              s.source_ids
                .map((id) => {
                  const source = n.sources?.find((x) => x.id === id);
                  return source
                    ? `${source.name}${source.locator ? " · " + source.locator : ""}`
                    : id;
                })
                .join(" · "),
            )
          : null,
      ),
    );
    if (i === 0 && n.visual)
      article.append(renderVisual(n.visual, n.sources || []));
  });
  if (n.uncertainties?.length)
    article.append(
      el(
        "aside",
        { class: "uncertainties" },
        el("strong", {}, "Worth checking"),
        el(
          "ul",
          {},
          n.uncertainties.map((u) => el("li", {}, u)),
        ),
      ),
    );
  article.append(
    sourceDisclosure(n.sources || []),
    el(
      "div",
      { class: "note-toolbar" },
      btn([icon("pen"), "Edit note"], editNote, "button"),
      btn(
        [icon("download"), "Download Markdown"],
        () => downloadNote(n),
        "button quiet",
      ),
    ),
  );
  const idx = state.notes.findIndex((x) => x.id === n.id);
  if (idx >= 0 && state.notes.length > 1) {
    const nav = el("nav", {
      class: "note-pagination",
      "aria-label": "Note navigation",
    });
    nav.append(
      idx > 0
        ? el(
            "a",
            { href: "#note/" + encodeURIComponent(state.notes[idx - 1].id) },
            icon("back"),
            "Previous note",
          )
        : btn([icon("back"), "Previous note"], () => {}, "", {
            disabled: true,
          }),
      idx < state.notes.length - 1
        ? el(
            "a",
            { href: "#note/" + encodeURIComponent(state.notes[idx + 1].id) },
            "Next note",
            icon("arrow"),
          )
        : btn(["Next note", icon("arrow")], () => {}, "", { disabled: true }),
    );
    article.append(nav);
  }
  article.append(practiceBlock(n.practice, n.sources || []));
  if (n.analysis?.status === "not_requested")
    article.append(
      el(
        "p",
        { class: "tiny", style: "margin-top:25px" },
        "Saved as text, without a generated study guide.",
      ),
    );
  main.replaceChildren(article);
}
function downloadNote(n) {
  let text =
    "# " +
    n.title +
    "\n\n" +
    (state.course ? "Course: " + state.course.name + "\n\n" : "");
  for (const s of n.sections || [])
    text +=
      (s.heading ? "## " + s.heading + "\n\n" : "") +
      (s.text || "") +
      "\n\n" +
      (s.source_ids?.length
        ? "Sources: " + s.source_ids.join(", ") + "\n\n"
        : "");
  if (n.sources?.length)
    text +=
      "## Sources\n\n" +
      n.sources
        .map(
          (s) =>
            "- " + s.id + ": " + s.name + (s.locator ? " · " + s.locator : ""),
        )
        .join("\n") +
      "\n";
  const title =
    (n.title || "Octa note")
      .normalize("NFC")
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
      .replace(/^[.\s]+|[.\s]+$/g, "")
      .slice(0, 100) || "Octa note";
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" }),
    url = URL.createObjectURL(blob),
    a = el("a", { href: url, download: title + ".md" });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast("Downloaded " + title + ".md");
}
async function navigate() {
  const seq = ++routeSeq;
  const parts = location.hash.replace(/^#/, "").split("/");
  const route = parts[0] || "sample";
  if (route === "main") return;
  state.course = null;
  state.note = null;
  try {
    if (route === "sample" || route === "") {
      state.view = "sample";
      state.sampleIndex = Math.max(
        0,
        samples.findIndex((s) => s.slug === (parts[1] || "parachute")),
      );
      renderSample();
    } else if (route === "sample-course") {
      state.view = "sample-course";
      renderSampleCourse();
    } else if (route === "courses") {
      state.view = "courses";
      if (state.user) {
        main.replaceChildren(
          el(
            "p",
            { class: "loading", role: "status" },
            "Opening your courses…",
          ),
        );
        const d = await api("/api/courses");
        if (seq !== routeSeq) return;
        state.courses = d.courses || [];
      }
      renderCourses();
    } else if (route === "course" || route === "note") {
      if (!state.user) {
        state.view = "courses";
        renderCourses();
        renderHeader();
        authDialog("login");
        return;
      }
      main.replaceChildren(
        el("p", { class: "loading", role: "status" }, "Opening your notes…"),
      );
      if (route === "note") {
        const d = await api("/api/notes/" + encodeURIComponent(parts[1] || ""));
        if (seq !== routeSeq) return;
        state.note = d.note;
        const c = await api(
          "/api/courses/" + encodeURIComponent(d.note.course_id),
        );
        if (seq !== routeSeq) return;
        state.course = c.course;
        state.notes = c.notes || c.course.notes || [];
        state.view = "note";
        renderNote();
      } else {
        const d = await api(
          "/api/courses/" + encodeURIComponent(parts[1] || ""),
        );
        if (seq !== routeSeq) return;
        state.course = d.course;
        state.notes = d.notes || d.course.notes || [];
        state.view = "course";
        renderCourse();
      }
    } else {
      location.hash = "#sample/parachute";
      return;
    }
  } catch (e) {
    if (seq !== routeSeq) return;
    main.replaceChildren(
      el(
        "section",
        { class: "list-page" },
        el("h1", {}, "Let’s try that again."),
        el("p", { class: "inline-error", role: "alert" }, e.message),
        btn("Retry", navigate),
        el(
          "p",
          { style: "margin-top:20px" },
          el("a", { href: "#courses" }, "Back to courses"),
        ),
      ),
    );
  }
  renderHeader();
  window.scrollTo({ top: 0, behavior: "instant" });
}
function closeDialog() {
  if (dialogCleanup) {
    dialogCleanup();
    dialogCleanup = null;
  }
  dialog.close();
}
function openDialog(title, intro = "") {
  closeDialog();
  dialog.replaceChildren(
    el(
      "div",
      { class: "dialog-head" },
      el("h2", { id: "dialog-title" }, title),
      btn(icon("close"), closeDialog, "icon-button", { "aria-label": "Close" }),
    ),
  );
  if (intro) dialog.append(el("p", { class: "dialog-intro" }, intro));
  dialog.showModal();
}
function field(label, input, optional = false) {
  return el(
    "div",
    { class: "form-field" },
    el(
      "label",
      { for: input.id },
      label,
      optional ? el("span", { class: "optional" }, "optional") : null,
    ),
    input,
  );
}
function messageBox() {
  return el("p", {
    class: "form-message",
    role: "status",
    "aria-live": "polite",
  });
}
function setMessage(box, text, error = false) {
  box.textContent = text;
  box.className = "form-message" + (error ? " error" : "");
  box.setAttribute("role", error ? "alert" : "status");
}
function legalLink(label, section = "") {
  return el(
    "a",
    {
      href: "/legal" + section,
      target: "_blank",
      rel: "noopener",
      onClick: closeMenus,
    },
    label,
  );
}
async function finishSession(message) {
  state.user = null;
  state.courses = [];
  state.notes = [];
  pendingAdd = null;
  closeMenus();
  closeDialog();
  dialog.replaceChildren();
  location.hash = "#sample/parachute";
  await navigate();
  toast(message);
}
async function logout() {
  try {
    await api("/api/logout", { method: "POST" });
    await finishSession("You’re logged out.");
  } catch (e) {
    toast(e.message);
  }
}
function deleteAccountDialog() {
  const { id, email } = state.user;
  openDialog(
    "Delete account?",
    "This permanently deletes all courses and notes for " +
      email +
      " and signs you out on every device. Download anything you want to keep first.",
  );
  const password = el("input", {
    id: "delete-password",
    type: "password",
    autocomplete: "current-password",
    required: true,
  });
  const msg = messageBox();
  const submit = el(
    "button",
    { type: "submit", class: "button danger" },
    "Delete account",
  );
  const form = el(
    "form",
    {},
    field("Confirm your password", password),
    msg,
    el("div", { class: "form-actions" }, btn("Cancel", closeDialog), submit),
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    setMessage(msg, "Deleting your account…");
    try {
      await api("/api/account", {
        method: "DELETE",
        body: JSON.stringify({ account_id: id, password: password.value }),
      });
      await finishSession("Your account has been deleted.");
    } catch (error) {
      setMessage(msg, error.message, true);
      password.value = "";
      password.focus();
      submit.disabled = false;
    }
  });
  dialog.append(form);
  password.focus();
}
function authDialog(mode = "login") {
  const register = mode === "register";
  openDialog(
    register ? "Create account" : "Log in",
    register
      ? "Create your Octa account to save your courses and notes."
      : "Log in to pick up where you left off.",
  );
  const form = el("form");
  const name = el("input", {
    id: "auth-name",
    name: "name",
    autocomplete: "name",
    maxlength: 100,
    required: register,
  });
  const email = el("input", {
    id: "auth-email",
    name: "email",
    type: "email",
    autocomplete: "email",
    required: true,
  });
  const password = el("input", {
    id: "auth-password",
    name: "password",
    type: "password",
    autocomplete: register ? "new-password" : "current-password",
    minlength: register ? 8 : 1,
    required: true,
  });
  if (register) form.append(field("Name", name));
  form.append(field("Email", email), field("Password", password));
  if (register)
    form.append(el("p", { class: "tiny" }, "Use at least 8 characters."));
  form.append(
    el(
      "p",
      { class: "tiny" },
      register
        ? [
            "By creating an account, you agree to the ",
            legalLink("Terms of use", "#terms"),
            ". See our ",
            legalLink("Privacy notice", "#privacy"),
            ".",
          ]
        : legalLink("Terms and privacy"),
    ),
  );
  const msg = messageBox(),
    submit = el(
      "button",
      { type: "submit", class: "button primary" },
      register ? "Create account" : "Log in",
    );
  form.append(msg, el("div", { class: "form-actions" }, submit));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    submit.disabled = true;
    setMessage(msg, register ? "Creating your account…" : "Logging in…");
    try {
      const d = await api(register ? "/api/register" : "/api/login", {
        method: "POST",
        body: JSON.stringify(
          register
            ? {
                name: name.value.trim(),
                email: email.value.trim(),
                password: password.value,
              }
            : { email: email.value.trim(), password: password.value },
        ),
      });
      state.user = d.user || (await api("/api/me")).user;
      closeDialog();
      renderHeader();
      const courses = await api("/api/courses");
      state.courses = courses.courses || [];
      if (pendingAdd) {
        const type = pendingAdd;
        pendingAdd = null;
        startAdd(type);
      } else {
        location.hash = "#courses";
        await navigate();
      }
    } catch (e) {
      setMessage(msg, e.message, true);
      submit.disabled = false;
    }
  });
  dialog.append(
    form,
    el(
      "p",
      { class: "auth-switch" },
      register ? "Already have an account? " : "New to Octa? ",
      btn(
        register ? "Log in" : "Create account",
        () => authDialog(register ? "login" : "register"),
        "text-button",
      ),
    ),
  );
  (register ? name : email).focus();
}
function courseDialog(after = null) {
  if (typeof after !== "function") after = null;
  openDialog("Create a course", "One subject, one place to keep it all.");
  const form = el("form"),
    name = el("input", {
      id: "course-name",
      name: "name",
      required: true,
      maxlength: 100,
      placeholder: "e.g. Motion & forces",
    }),
    msg = messageBox(),
    submit = el(
      "button",
      { type: "submit", class: "button primary" },
      "Create course",
    );
  form.append(
    field("Course name", name),
    msg,
    el("div", { class: "form-actions" }, btn("Cancel", closeDialog), submit),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!name.value.trim()) {
      setMessage(msg, "Give your course a name.", true);
      name.focus();
      return;
    }
    submit.disabled = true;
    try {
      const d = await api("/api/courses", {
        method: "POST",
        body: JSON.stringify({ name: name.value.trim() }),
      });
      state.course = d.course;
      state.courses.push(d.course);
      closeDialog();
      location.hash = "#course/" + encodeURIComponent(d.course.id);
      await navigate();
      if (after) after();
    } catch (e) {
      setMessage(msg, e.message, true);
      submit.disabled = false;
    }
  });
  dialog.append(form);
  name.focus();
}
async function startAdd(kind) {
  if (!state.user) {
    pendingAdd = kind;
    authDialog("register");
    return;
  }
  try {
    const d = await api("/api/courses");
    state.courses = d.courses || [];
    if (!state.courses.length) {
      courseDialog(() => inputDialog(kind));
      return;
    }
    inputDialog(kind);
  } catch (e) {
    toast(e.message);
  }
}
const allowed = new Set([
  "pdf",
  "txt",
  "md",
  "markdown",
  "docx",
  "pptx",
  "ppt",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "bmp",
  "tif",
  "tiff",
  "mp3",
  "wav",
  "m4a",
  "mp4",
  "mpeg",
  "mpga",
  "oga",
  "webm",
  "ogg",
  "flac",
]);
function inputDialog(kind) {
  openDialog(
    kind === "text"
      ? "Write or paste"
      : kind === "audio"
        ? "Record audio"
        : kind === "folder"
          ? "Add a folder"
          : "Add your material",
    "",
  );
  let files = [],
    busy = false,
    controller = null,
    recordingCleanup = null,
    recordedFile = null;
  const form = el("form"),
    course = el("select", {
      id: "input-course",
      name: "course",
      required: true,
    });
  for (const c of state.courses)
    course.append(el("option", { value: c.id }, c.name));
  if (state.course) course.value = state.course.id;
  form.append(field("Course", course));
  const title = el("input", {
    id: "note-title",
    name: "title",
    maxlength: 200,
    placeholder: "A title, or we’ll find one for you",
  });
  form.append(field("Note title", title, true));
  const msg = messageBox(),
    selectionMsg = messageBox();
  let textInput = null;
  const list = el("div", { class: "file-list", "aria-live": "polite" });
  function refreshFiles() {
    list.replaceChildren(
      ...files.map((f, i) =>
        el(
          "div",
          { class: "file-row" },
          el(
            "span",
            {},
            f.webkitRelativePath || f.name,
            el(
              "span",
              { class: "tiny" },
              " · " +
                (f.size / 1024 / 1024 < 1
                  ? Math.max(1, Math.round(f.size / 1024)) + " KB"
                  : (f.size / 1024 / 1024).toFixed(1) + " MB"),
            ),
          ),
          btn(
            icon("close"),
            () => {
              files.splice(i, 1);
              refreshFiles();
            },
            "icon-button",
            { "aria-label": "Remove " + (f.webkitRelativePath || f.name) },
          ),
        ),
      ),
    );
  }
  function addFiles(incoming) {
    const skipped = [];
    for (const f of incoming) {
      const path = f.webkitRelativePath || f.name;
      if (
        path.split("/").some((p) => p.startsWith(".")) ||
        f.name === "Thumbs.db"
      ) {
        skipped.push(path + " (hidden/system file)");
        continue;
      }
      if (!allowed.has(f.name.split(".").pop().toLowerCase())) {
        skipped.push(path + " (unsupported format)");
        continue;
      }
      if (
        !files.some(
          (x) => (x.webkitRelativePath || x.name) === path && x.size === f.size,
        )
      )
        files.push(f);
    }
    refreshFiles();
    setMessage(
      selectionMsg,
      skipped.length
        ? `${skipped.length} file${skipped.length === 1 ? " was" : "s were"} skipped: ${skipped.slice(0, 4).join(", ")}${skipped.length > 4 ? "…" : ""}. Supported files are ready to add.`
        : "",
    );
  }
  if (kind === "text") {
    textInput = el("textarea", {
      id: "note-text",
      name: "text",
      required: true,
      maxlength: 120000,
      placeholder: "Start writing, or paste something you want to understand…",
    });
    form.append(field("Your material", textInput));
  } else if (kind === "audio") {
    const audio = recordingPanel(
      (file) => {
        recordedFile = file;
      },
      (cleanup) => {
        recordingCleanup = cleanup;
      },
      msg,
    );
    form.append(audio);
  } else {
    const fileInput = el("input", {
        type: "file",
        id: "upload-files",
        multiple: true,
        hidden: true,
        accept: [...allowed].map((x) => "." + x).join(","),
      }),
      folderInput = el("input", {
        type: "file",
        id: "upload-folder",
        multiple: true,
        webkitdirectory: "",
        hidden: true,
      });
    fileInput.addEventListener("change", () => {
      addFiles([...fileInput.files]);
      fileInput.value = "";
    });
    folderInput.addEventListener("change", () => {
      addFiles([...folderInput.files]);
      folderInput.value = "";
    });
    const drop = el(
      "div",
      { class: "file-drop" },
      el("div", { class: "upload-symbol", "aria-hidden": "true" }, "↥"),
      el("p", {}, "Drop files here, or choose what to bring in."),
      el(
        "div",
        { class: "file-buttons" },
        btn("Choose files", () => fileInput.click()),
        btn("Choose folder", () => folderInput.click()),
      ),
      fileInput,
      folderInput,
    );
    drop.addEventListener("dragover", (e) => {
      e.preventDefault();
      drop.classList.add("dragover");
    });
    drop.addEventListener("dragleave", () => drop.classList.remove("dragover"));
    drop.addEventListener("drop", (e) => {
      e.preventDefault();
      drop.classList.remove("dragover");
      addFiles([...e.dataTransfer.files]);
    });
    form.append(
      drop,
      list,
      selectionMsg,
      el(
        "p",
        { class: "tiny", style: "margin-top:12px" },
        "PDF, Word, PowerPoint (.ppt and .pptx), text, images and audio. Up to 20 files, 12 MB each and 32 MB in total. Folder names stay with your sources.",
      ),
    );
  }
  const mode = el(
    "select",
    { id: "input-mode", name: "mode" },
    el("option", { value: "true" }, "Create a study note + practice"),
    el("option", { value: "false" }, "Save text only"),
  );
  form.append(field("How would you like to save it?", mode));
  const privacy = el("p", { class: "tiny" });
  function showPrivacy() {
    const plain = mode.value === "false";
    const media =
      kind === "audio"
        ? "OpenAI transcribes the recording."
        : "OpenAI may read images, scans and slide graphics or transcribe audio.";
    const info = plain
      ? kind === "text"
        ? "Your text stays in Octa. It won’t be sent to OpenAI."
        : media
      : "Octa sends the title, source text and any file names to OpenAI for study notes and practice." +
        (kind === "text" ? "" : " " + media);
    privacy.replaceChildren(
      info + " ",
      legalLink("Privacy notice", "#privacy"),
    );
  }
  mode.addEventListener("change", showPrivacy);
  showPrivacy();
  form.append(privacy, msg);
  const fallback = btn(
    "Save text only",
    () => {
      mode.value = "false";
      mode.dispatchEvent(new Event("change"));
      form.requestSubmit();
    },
    "button",
    { hidden: true },
  );
  const submit = el(
    "button",
    { type: "submit", class: "button primary" },
    "Save note",
  );
  form.append(
    el(
      "div",
      { class: "form-actions" },
      btn("Cancel", closeDialog),
      fallback,
      submit,
    ),
  );
  dialog.append(form);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    const chosen =
      kind === "audio" ? (recordedFile ? [recordedFile] : []) : files;
    if (kind === "text" && !textInput.value.trim()) {
      setMessage(msg, "Add a little text first.", true);
      textInput.focus();
      return;
    }
    if (kind !== "text" && !chosen.length) {
      setMessage(
        msg,
        kind === "audio"
          ? "Record and stop your audio before saving."
          : "Choose at least one supported file.",
        true,
      );
      return;
    }
    if (chosen.length > 20) {
      setMessage(
        msg,
        "Choose up to 20 files at a time. Remove a few and try again.",
        true,
      );
      return;
    }
    if (chosen.some((f) => f.size > 12 * 1024 * 1024)) {
      setMessage(
        msg,
        "Each file must be 12 MB or smaller. Remove the larger file and try again.",
        true,
      );
      return;
    }
    if (chosen.reduce((n, f) => n + f.size, 0) > 32 * 1024 * 1024) {
      setMessage(
        msg,
        "These files exceed 32 MB together. Remove a few and try again.",
        true,
      );
      return;
    }
    if (chosen.some((f) => !f.size)) {
      setMessage(
        msg,
        "One of these files is empty. Remove it and try again.",
        true,
      );
      return;
    }
    const data = new FormData();
    data.append("title", title.value);
    data.append("analyze", mode.value);
    if (textInput) data.append("text", textInput.value);
    for (const f of chosen)
      data.append("files", f, f.webkitRelativePath || f.name);
    busy = true;
    submit.disabled = true;
    fallback.hidden = true;
    course.disabled = true;
    controller = new AbortController();
    setMessage(
      msg,
      mode.value === "false"
        ? "Saving your material…"
        : "Reading your material and creating your note… This may take a moment.",
    );
    try {
      const d = await api(
        "/api/courses/" + encodeURIComponent(course.value) + "/notes",
        { method: "POST", body: data, signal: controller.signal },
      );
      closeDialog();
      location.hash = "#note/" + encodeURIComponent(d.note.id);
      await navigate();
      toast("Your note is saved.");
    } catch (e) {
      if (e.name === "AbortError") return;
      setMessage(msg, e.message, true);
      fallback.hidden = mode.value === "false";
      submit.textContent = "Try again";
    } finally {
      busy = false;
      submit.disabled = false;
      course.disabled = false;
    }
  });
  dialogCleanup = () => {
    controller?.abort();
    recordingCleanup?.();
  };
}
function recordingPanel(onFile, onCleanup, msg) {
  let stream = null,
    recorder = null,
    chunks = [],
    timer = null,
    seconds = 0,
    url = null,
    closed = false;
  const timerText = el(
      "div",
      { class: "record-time", "aria-label": "Recording duration" },
      "00:00",
    ),
    label = el("span", {}, "Ready when you are"),
    indicator = el("span", { class: "record-indicator" }),
    preview = el("audio", { controls: true, hidden: true }),
    controls = el("div", { class: "record-actions" });
  const stopTracks = () => stream?.getTracks().forEach((t) => t.stop());
  const cleanup = () => {
    closed = true;
    clearInterval(timer);
    if (recorder && recorder.state !== "inactive") recorder.stop();
    stopTracks();
    if (url) URL.revokeObjectURL(url);
  };
  onCleanup(cleanup);
  const start = btn(
    [icon("mic"), "Start recording"],
    async () => {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
        setMessage(
          msg,
          "Recording is not supported in this browser. Upload an audio file instead.",
          true,
        );
        return;
      }
      start.disabled = true;
      setMessage(msg, "");
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (closed) {
          stopTracks();
          return;
        }
        chunks = [];
        seconds = 0;
        timerText.textContent = "00:00";
        onFile(null);
        if (url) URL.revokeObjectURL(url);
        preview.hidden = true;
        const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find(
          (t) => MediaRecorder.isTypeSupported(t),
        );
        recorder = new MediaRecorder(
          stream,
          mime ? { mimeType: mime } : undefined,
        );
        recorder.ondataavailable = (e) => {
          if (e.data.size) chunks.push(e.data);
        };
        recorder.onerror = () => {
          setMessage(
            msg,
            "The recording stopped unexpectedly. Please try again.",
            true,
          );
          clearInterval(timer);
          stopTracks();
          start.disabled = false;
        };
        recorder.onstop = () => {
          clearInterval(timer);
          stopTracks();
          indicator.classList.remove("active");
          pause.hidden = true;
          stop.hidden = true;
          start.hidden = false;
          start.disabled = false;
          start.replaceChildren(
            icon("mic"),
            document.createTextNode("Record again"),
          );
          if (closed) return;
          const type = recorder.mimeType || "audio/webm";
          const blob = new Blob(chunks, { type });
          url = URL.createObjectURL(blob);
          preview.src = url;
          preview.hidden = false;
          onFile(
            new File(
              [blob],
              `Recording-${new Date().toISOString().slice(0, 10)}.${type.includes("mp4") ? "m4a" : "webm"}`,
              { type },
            ),
          );
          label.textContent = "Recording ready";
        };
        recorder.start(1000);
        indicator.classList.add("active");
        label.textContent = "Recording";
        start.hidden = true;
        pause.hidden = false;
        stop.hidden = false;
        pause.textContent = "Pause";
        timer = setInterval(() => {
          if (recorder.state === "recording") {
            seconds++;
            timerText.textContent =
              String(Math.floor(seconds / 60)).padStart(2, "0") +
              ":" +
              String(seconds % 60).padStart(2, "0");
          }
        }, 1000);
      } catch (e) {
        start.disabled = false;
        setMessage(
          msg,
          e.name === "NotAllowedError"
            ? "Microphone access was not allowed. Allow microphone access in your browser, or upload an audio file."
            : "We could not start the microphone. Check that it’s connected and try again.",
          true,
        );
        stopTracks();
      }
    },
    "button primary",
  );
  const pause = btn(
    "Pause",
    () => {
      if (recorder.state === "recording") {
        recorder.pause();
        pause.textContent = "Resume";
        label.textContent = "Paused";
        indicator.classList.remove("active");
      } else {
        recorder.resume();
        pause.textContent = "Pause";
        label.textContent = "Recording";
        indicator.classList.add("active");
      }
    },
    "button",
    { hidden: true },
  );
  const stop = btn(
    "Stop recording",
    () => recorder?.state !== "inactive" && recorder.stop(),
    "button",
    { hidden: true },
  );
  controls.append(start, pause, stop);
  return el(
    "div",
    { class: "record-panel" },
    el("p", { class: "tiny" }, "Get permission before recording anyone else."),
    el("div", { class: "tiny", role: "status" }, indicator, label),
    timerText,
    controls,
    preview,
  );
}
function editNote() {
  const note = state.note;
  openDialog(
    "Edit note",
    "Your saved words stay exactly as you write them. Editing a passage removes any practice or visual that may no longer match.",
  );
  const form = el("form"),
    title = el("input", {
      id: "edit-title",
      required: true,
      maxlength: 200,
      value: note.title,
    }),
    msg = messageBox();
  form.append(field("Note title", title));
  const inputs = (note.sections || []).map((s, i) => {
    const heading = el("input", {
        id: "edit-heading-" + i,
        value: s.heading || "",
        maxlength: 200,
      }),
      text = el("textarea", { id: "edit-text-" + i, required: true });
    text.value = s.text || "";
    const block = el(
      "section",
      { class: "editor-section" },
      field("Heading " + (i + 1), heading),
      field("Passage " + (i + 1), text),
    );
    form.append(block);
    return { heading, text, original: s };
  });
  const submit = el(
    "button",
    { type: "submit", class: "button primary" },
    "Save changes",
  );
  form.append(
    msg,
    el("div", { class: "form-actions" }, btn("Cancel", closeDialog), submit),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!title.value.trim() || inputs.some((x) => !x.text.value.trim())) {
      setMessage(msg, "Keep a title and text in each passage.", true);
      return;
    }
    submit.disabled = true;
    setMessage(msg, "Saving your changes…");
    try {
      const d = await api("/api/notes/" + encodeURIComponent(note.id), {
        method: "PATCH",
        body: JSON.stringify({
          title: title.value,
          revision: note.revision,
          sections: inputs.map((x) => ({
            heading: x.heading.value,
            text: x.text.value,
            source_ids: x.original.source_ids || [],
          })),
        }),
      });
      state.note = d.note;
      closeDialog();
      renderNote();
      toast("Changes saved.");
    } catch (e) {
      setMessage(msg, e.message, true);
      submit.disabled = false;
    }
  });
  dialog.append(form);
  title.focus();
}
dialog.addEventListener("cancel", (e) => {
  e.preventDefault();
  closeDialog();
});
dialog.addEventListener("click", (e) => {
  if (e.target === dialog) {
    const r = dialog.getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      closeDialog();
  }
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".popover")) closeMenus();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeMenus();
});
window.addEventListener("hashchange", navigate);
renderHeader();
renderSample();
try {
  const d = await api("/api/me");
  state.user = d.user || null;
} catch {}
state.ready = true;
await navigate();
