/* ============================================================
   Dashboard CCH — Frontend (JS puro + Bootstrap 5.3)
   ------------------------------------------------------------
   Vista ALUMNO:  asistencia · calificaciones (con popover de puntos
                  adicionales) · registro de equipos · evidencias
   Panel ADMIN:   asistencia (faltas en rojo) · captura · ponderaciones
                  · proyectos con estrellas · evidencias · alumnos
                  (ficha + comentarios) · grupos
   Toda la comunicación es POST (text/plain) al Web App de Apps Script.
   ============================================================ */

const CONFIG = {
  // URL del Web App para la página web. En el APK se solicita si no hay una URL válida guardada.
  API_URL: "",
  VERSION: "8.0",
  REQUEST_TIMEOUT_MS: 45000,
  SYNC_TIMEOUT_MS: 330000,
  UPLOAD_CHUNK_TIMEOUT_MS: 300000,   // un bloque de 2 MB en red móvil lenta puede tardar varios minutos
  SEARCH_DEBOUNCE_MS: 200,
  RISK_THRESHOLD: 6,        // calificación menor a esto = en riesgo
  FALTAS_UMBRAL: 4,         // más de 4 faltas → número de cuenta en rojo pastel
  FALTAS_MAX_TONO: 8,       // a partir de umbral + 8 faltas el rojo ya no se intensifica
  IMAGE_MAX_PX: 1800,       // fotos grandes se reducen antes de subir
  PREFS_KEY: "cch.prefs",
  SESSION_KEY: "cch.session"
};
const ES_APK = !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === "function" && window.Capacitor.isNativePlatform());

/* ============================================================
   ALMACENAMIENTO (siempre con try/catch: la página funciona sin él)
   ============================================================ */
const Prefs = {
  defaults: {
    theme: "light",         // light | auto | dark
    compact: false,         // tablas compactas
    rows: 60,               // alumnos visibles por tabla antes del scroll (0 = todos)
    remember: false,        // recordar el número de cuenta del alumno
    cuenta: "",
    stuTab: "avance",
    admTab: "asistencia",
    attView: "all",
    admGroup: "",
    evFilter: "Pendiente",
    cache: true
  },
  data: {},
  load() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(CONFIG.PREFS_KEY) || "{}"); } catch (e) { saved = {}; }
    this.data = Object.assign({}, this.defaults, saved);
  },
  get(key) { return this.data[key]; },
  set(key, value) {
    this.data[key] = value;
    try { localStorage.setItem(CONFIG.PREFS_KEY, JSON.stringify(this.data)); } catch (e) { /* sin almacenamiento */ }
  },
  reset() {
    this.data = Object.assign({}, this.defaults);
    try { localStorage.removeItem(CONFIG.PREFS_KEY); } catch (e) { /* nada */ }
  }
};

const Session = {
  data: {},
  load() {
    try {
      this.data = JSON.parse(localStorage.getItem(CONFIG.SESSION_KEY) || sessionStorage.getItem(CONFIG.SESSION_KEY) || "{}");
    } catch (e) { this.data = {}; }
    if (!this.data || typeof this.data !== "object" || Array.isArray(this.data)) this.data = {};
    delete this.data.student;
    this.save();
  },
  save() {
    try {
      const stored = Object.assign({}, this.data);
      delete stored.student;
      const s = JSON.stringify(stored);
      sessionStorage.setItem(CONFIG.SESSION_KEY, s);
      localStorage.setItem(CONFIG.SESSION_KEY, s);
    } catch (e) { /* solo en memoria */ }
  },
  get(key) { return this.data[key] || null; },
  set(key, value) {
    this.data[key] = value;
    this.save();
    if (key === "admin" || key === "student") ApiQueue.kick();
  },
  clear(key) {
    if (key) delete this.data[key]; else this.data = {};
    this.save();
    try {
      if (!key) {
        localStorage.removeItem(CONFIG.SESSION_KEY);
        sessionStorage.removeItem(CONFIG.SESSION_KEY);
      }
    } catch (e) {}
  }
};

/** Dirección del servidor: variable de configuración web o URL guardada en el dispositivo. */
const ApiUrl = {
  KEY: "cch.apiUrl",
  valid: u => /^https:\/\/script\.google\.com\/(a\/[^/]+\/)?macros\/s\/[\w-]+\/exec$/.test(String(u || "").trim()),
  get() {
    if (!ES_APK && CONFIG.API_URL) return CONFIG.API_URL;
    if (this.memory) return this.memory;
    try { return localStorage.getItem(this.KEY) || ""; } catch (e) { return this.memory || ""; }
  },
  set(url) {
    const value = String(url || "").trim();
    try {
      if (value) localStorage.setItem(this.KEY, value);
      else localStorage.removeItem(this.KEY);
      if ((localStorage.getItem(this.KEY) || "") !== value) {
        this.memory = "";
        return false;
      }
      this.memory = value;
      return true;
    } catch (e) {
      this.memory = "";
      return false;
    }
  },
  /** ?api=… en la dirección (lo trae el QR) → se guarda y se limpia de la barra. */
  fromQuery() {
    const params = new URLSearchParams(location.search);
    const url = params.get("api");
    if (!url) return;
    if (ApiUrl.valid(url) && !ES_APK && !CONFIG.API_URL) ApiUrl.set(url);
    params.delete("api");
    const query = params.toString();
    history.replaceState(null, "", location.pathname + (query ? `?${query}` : "") + location.hash);
  }
};

/** Celular: menos de 768 px de ancho. */
/** Orden y búsqueda de las tablas. Solo cambian la vista: los datos conservan el orden de la hoja. */
const Rows = {
  collator: new Intl.Collator("es", { sensitivity: "base", numeric: true }),
  /** Todas las palabras, en cualquier orden y sin importar acentos. */
  match(query, ...texts) {
    if (!query) return true;
    const text = Fmt.normalize(texts.filter(Boolean).join(" "));
    return query.split(/\s+/).filter(Boolean).every(word =>
      // «equipo 3» busca el número 3, no cualquier cuenta que lo contenga
      /^\d{1,2}$/.test(word) ? text.split(/\D+/).includes(word) : text.includes(word));
  },
  /** Copia ordenada; lo vacío siempre queda al final y los empates van por nombre. */
  sort(list, state, values) {
    const empty = v => v === null || v === undefined || v === "";
    const compare = (a, b) => typeof a === "number" && typeof b === "number" ? a - b : Rows.collator.compare(String(a), String(b));
    return list.slice().sort((x, y) => {
      const a = values[state.key](x), b = values[state.key](y);
      if (empty(a) || empty(b)) { if (empty(a) !== empty(b)) return empty(a) ? 1 : -1; }
      else { const c = compare(a, b) * state.dir; if (c) return c; }
      return Rows.collator.compare(values.nombre(x) || "", values.nombre(y) || "");
    });
  },
  /** Encabezado que ordena al hacer clic. */
  head(state, key, label, redraw, { cls = "", title = "", first = 1 } = {}) {
    const mark = icon("chevron-expand", "sort-mark");
    const button = h("button", { type: "button", class: "th-sort", title: `${title ? `${title}. ` : ""}Clic para ordenar` }, label, mark);
    const th = h("th", { class: cls }, button);
    const paint = () => {
      const on = state.key === key;
      th.setAttribute("aria-sort", !on ? "none" : state.dir === 1 ? "ascending" : "descending");
      mark.className = `bi bi-${!on ? "chevron-expand" : state.dir === 1 ? "sort-down-alt" : "sort-up"} sort-mark`;
    };
    paint();
    button.addEventListener("click", () => {
      state.dir = state.key === key ? -state.dir : first;
      state.key = key;
      th.parentElement.querySelectorAll("th").forEach(x => x.paintSort && x.paintSort());
      redraw();
    });
    th.paintSort = paint;
    return th;
  },
  counter() { return h("span", { class: "row-count", role: "status", "aria-live": "polite" }); },
  count(el, shown, total, noun) { el.textContent = shown === total ? `${total} ${noun}` : `${shown} de ${total} ${noun}`; }
};

const Mobile = {
  query: window.matchMedia ? window.matchMedia("(max-width: 767.98px)") : null,
  is() { return !!(this.query && this.query.matches); }
};

/* ============================================================
   UTILIDADES DOM
   ============================================================ */
const $ = (id) => document.getElementById(id);

/** Crea elementos sin innerHTML: h("div", { class: "x", onclick: fn }, hijos…) */
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    Object.entries(props).forEach(([key, value]) => {
      if (value === null || value === undefined || value === false) return;
      if (key === "class") el.className = value;
      else if (key === "text") el.textContent = value;
      else if (key === "style" && typeof value === "object") Object.assign(el.style, value);
      else if (key === "dataset") Object.assign(el.dataset, value);
      else if (key === "value") el.value = value;
      else if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2), value);
      else if (value === true) el.setAttribute(key, "");
      else el.setAttribute(key, value);
    });
  }
  children.flat(Infinity).forEach(child => {
    if (child === null || child === undefined || child === false) return;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  });
  return el;
}

/** Hijos sin null/false (replaceChildren convertiría null en el texto "null"). */
const kids = (...list) => list.flat(Infinity).filter(x => x !== null && x !== undefined && x !== false);

const icon = (name, cls = "") => h("i", { class: `bi bi-${name} ${cls}`.trim(), "aria-hidden": "true" });

const Fmt = {
  grade(n) { return n === null || n === undefined ? "—" : Number(n).toFixed(1); },
  num(n) { return n === null || n === undefined ? "—" : String(Math.round(n * 100) / 100); },
  date(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    return isNaN(d) ? iso : d.toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" });
  },
  dateTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    return isNaN(d) ? iso : d.toLocaleString("es-MX", {
      day: "numeric", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit"
    });
  },
  escape(text) {
    return String(text ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  },
  normalize(value) {
    return String(value ?? "").trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  }
};

function isExtraCreditComponent(c) {
  return !!c && (c.tipo === "puntos_adicionales" || ["punto adicional", "puntos adicionales"].includes(Fmt.normalize(c.nombre).replace(/\s+/g, " ")));
}

function isParticipationComponent(c) {
  return !!c && (c.tipo === "participaciones" || (c.tipo === "manual" && /sello|particip/.test(Fmt.normalize(c.nombre))));
}

function isTaskComponent(c) {
  return !!c && (c.tipo === "tareas" || (c.tipo === "manual" && Fmt.normalize(c.nombre) === "tareas"));
}

function isGradeInputComponent(c) {
  return !!c && (["manual", "tareas", "participaciones", "puntos_adicionales"].includes(c.tipo) || isExtraCreditComponent(c) || isParticipationComponent(c));
}

function componentRubricType(c) {
  if (isTaskComponent(c)) return "tareas";
  if (c && c.tipo === "manual" && isParticipationComponent(c)) return "participaciones";
  if (c && c.tipo === "manual" && isExtraCreditComponent(c)) return "puntos_adicionales";
  return c ? c.tipo : "manual";
}

function debounce(fn, wait) {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), wait); };
}

const ResponsiveTables = {
  scheduled: false,
  schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    window.requestAnimationFrame(() => {
      this.scheduled = false;
      this.refresh();
    });
  },
  refresh() {
    document.querySelectorAll(".table-wrap").forEach(wrap => {
      const table = wrap.querySelector("table");
      if (!table || !wrap.clientWidth) return;
      const tableWidth = Math.max(table.scrollWidth, table.getBoundingClientRect().width);
      const overflowing = tableWidth > wrap.clientWidth + 1;
      let hint = wrap.querySelector(".table-scroll-hint");
      if (overflowing) {
        wrap.setAttribute("role", "region");
        wrap.setAttribute("tabindex", "0");
        wrap.setAttribute("aria-label", "Tabla con desplazamiento horizontal. Desliza para consultar las columnas restantes.");
        if (!hint) {
          hint = h("div", {
            class: "table-scroll-hint",
            role: "note",
            text: "Desliza horizontalmente para ver más columnas"
          });
          wrap.insertBefore(hint, table);
        }
      } else {
        if (hint) hint.remove();
        if (wrap.dataset.responsiveTable === "true") {
          wrap.removeAttribute("role");
          wrap.removeAttribute("tabindex");
          wrap.removeAttribute("aria-label");
        }
      }
      wrap.dataset.responsiveTable = "true";
    });
  },
  init() {
    this.refresh();
    if (typeof MutationObserver === "function") {
      const observer = new MutationObserver(() => this.schedule());
      observer.observe(document.body, { childList: true, subtree: true });
    }
    window.addEventListener("resize", debounce(() => this.refresh(), 100), { passive: true });
    document.addEventListener("shown.bs.modal", () => this.schedule());
  }
};

/* ============================================================
   API
   ============================================================ */
const Api = {
  _pending: new Map(),
  async call(action, params = {}, auth = null) {
    // Lecturas repetidas mientras una igual sigue en vuelo comparten la misma
    // petición (doble clic en Recargar, abrir la misma ficha dos veces…).
    const dedupKey = READ_ACTIONS.has(action) ? `${auth || ""}|${action}|${JSON.stringify(params)}` : null;
    if (dedupKey && Api._pending.has(dedupKey)) return Api._pending.get(dedupKey);
    if (action === "uploadEvidenceChunk") {
      // Los bloques no se persisten en la cola offline; su clave estable mantiene la idempotencia.
      return Api._call(action, params, auth, `${params.uploadId}-${params.chunkIndex}`);
    }
    if (!READ_ACTIONS.has(action)) return ApiQueue.enqueue(action, params, auth);
    const promise = Api._call(action, params, auth);
    if (dedupKey) {
      Api._pending.set(dedupKey, promise);
      const drop = () => { if (Api._pending.get(dedupKey) === promise) Api._pending.delete(dedupKey); };
      promise.then(drop, drop);
    }
    return promise;
  },
  /** Bloque de PDF: igual que call("uploadEvidenceChunk"), pero se puede interrumpir. */
  uploadChunk(params, controller) {
    return Api._call("uploadEvidenceChunk", params, "student", `${params.uploadId}-${params.chunkIndex}`, controller);
  },
  enqueueBackground(action, params = {}, auth = null, options = {}) {
    return ApiQueue.enqueue(action, params, auth, Object.assign({}, options, { background: true }));
  },
  async _call(action, params = {}, auth = null, requestId = "", controller = new AbortController()) {
    const token = auth === "admin" ? Session.get("admin")
      : auth === "student" ? (Session.get("student") || {}).token
      : undefined;

    const timeoutMs = action === "uploadEvidenceChunk" ? CONFIG.UPLOAD_CHUNK_TIMEOUT_MS
      : action === "syncAllAttendance" ? CONFIG.SYNC_TIMEOUT_MS : CONFIG.REQUEST_TIMEOUT_MS;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response;
    try {
      if (!ApiUrl.get()) throw new Error("Falta configurar la dirección del servidor (Apps Script).");
      response = await fetch(ApiUrl.get(), {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(Object.assign({}, params, { action, token, ...(requestId ? { requestId } : {}) })),
        signal: controller.signal
      });
    } catch (error) {
      const failure = new Error(error.name === "AbortError" ? "El servidor tardó demasiado en responder."
        : !ApiUrl.get() ? error.message : "No fue posible conectar con el servidor.");
      failure.code = error.name === "AbortError" ? "NETWORK" : (!ApiUrl.get() ? "" : "NETWORK");
      throw failure;
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const error = new Error(`El servidor respondió con error ${response.status}.`);
      if (response.status >= 500) error.code = "NETWORK";
      throw error;
    }

    let result;
    try { result = await response.json(); } catch (e) {
      const error = new Error("La respuesta del servidor no es válida.");
      error.code = "NETWORK";
      throw error;
    }

    if (auth === "admin" && !READ_ACTIONS.has(action)) Cache.invalidate(action, params);
    if (auth === "student" && !READ_ACTIONS.has(action)) {
      const student = Session.get("student") || {};
      if (student.cuenta) Cache.clear(`s:${student.cuenta}`);
    }

    if (result.status !== "success") {
      const error = new Error(result.message || "Ocurrió un error inesperado.");
      error.code = result.code;
      if (result.code === "AUTH") App.sessionExpired(auth, error.message);
      throw error;
    }
    return result;
  }
};

/* ============================================================
   COLA FIFO DE ESCRITURAS
   Las lecturas permanecen paralelas; las escrituras se persisten y
   procesan una por una para evitar colisiones y permitir reintentos.
   ============================================================ */
const ApiQueue = {
  DB_NAME: "cch-request-queue",
  STORE_NAME: "requests",
  RETRY_MS: 1500,
  MAX_RETRY_MS: 30000,
  db: null,
  jobs: [],
  waiters: new Map(),
  ready: null,
  running: false,
  retryTimer: null,
  warned: new Set(),
  refreshAfterDrain: false,

  init() {
    if (this.ready) return this.ready;
    this.ready = new Promise(resolve => {
      if (!window.indexedDB) {
        UI.toast("warning", "IndexedDB no está disponible; las escrituras se encolarán solo mientras esta página permanezca abierta.");
        resolve();
        return;
      }
      const request = indexedDB.open(this.DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(this.STORE_NAME)) {
          request.result.createObjectStore(this.STORE_NAME, { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        this.db = request.result;
        const read = this.db.transaction(this.STORE_NAME, "readonly").objectStore(this.STORE_NAME).getAll();
        read.onsuccess = () => {
          this.jobs = (read.result || []).sort((a, b) => a.createdAt - b.createdAt);
          this.render();
          resolve();
          this.kick();
        };
        read.onerror = () => {
          UI.toast("danger", "No se pudo leer la cola local de solicitudes.");
          resolve();
        };
      };
      request.onerror = () => {
        UI.toast("warning", "No se pudo abrir IndexedDB; las escrituras se encolarán solo mientras esta página permanezca abierta.");
        resolve();
      };
    });
    return this.ready;
  },

  async persist(job) {
    if (!this.db) return;
    await new Promise((resolve, reject) => {
      const tx = this.db.transaction(this.STORE_NAME, "readwrite");
      tx.objectStore(this.STORE_NAME).put(job);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("No se pudo guardar la solicitud en IndexedDB."));
      tx.onabort = () => reject(tx.error || new Error("No se pudo guardar la solicitud en IndexedDB."));
    });
  },

  async remove(job) {
    if (!this.db) return;
    await new Promise((resolve, reject) => {
      const tx = this.db.transaction(this.STORE_NAME, "readwrite");
      tx.objectStore(this.STORE_NAME).delete(job.id);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("No se pudo retirar la solicitud de IndexedDB."));
    });
  },

  async enqueue(action, params, auth, options = {}) {
    await this.init();
    const id = window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID()
      : window.crypto && window.crypto.getRandomValues
        ? Array.from(window.crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16)).join("")
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const student = Session.get("student") || {};
    const job = {
      id, action, params, auth,
      owner: auth === "student" ? student.cuenta : auth,
      createdAt: Date.now(), attempts: 0, warned: false, state: "pending",
      background: !!options.background,
      retryMs: Number(options.retryMs) || 0
    };
    await this.persist(job);
    this.jobs.push(job);
    const promise = job.background ? null : new Promise((resolve, reject) => this.waiters.set(id, { resolve, reject }));
    this.render();
    if (job.background) setTimeout(() => this.kick(), 0);
    else this.kick();
    return promise;
  },

  hasCredentials(job) {
    if (job.auth === "admin") return !!Session.get("admin");
    if (job.auth === "student") {
      const student = Session.get("student") || {};
      return !!student.token && !!job.owner && student.cuenta === job.owner;
    }
    return true;
  },

  /** Primer envío que tiene sesión para salir; los de otra sesión esperan sin estorbar.
   *  En el APK la cola se detiene sin conexión o ante una solicitud que requiere revisión, para conservar el orden. */
  nextJob() {
    if (navigator.onLine === false) return null;
    for (const job of this.jobs) {
      if (job.state === "error" || job.state === "conflict") return null;
      if (this.hasCredentials(job)) return job;
    }
    return null;
  },

  kick() {
    if (this.running || !this.jobs.length) return;
    clearTimeout(this.retryTimer);
    const next = this.nextJob();
    if (!next) return;
    const wait = Number(next.nextAttemptAt) - Date.now();
    if (wait > 0) {
      this.retryTimer = setTimeout(() => this.kick(), wait);
      return;
    }
    this.drain();
  },

  async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.jobs.length) {
        const job = this.nextJob();
        if (!job) break;
        try {
          const result = await Api._call(job.action, job.params, job.auth, job.id);
          try { await this.remove(job); }
          catch (storageError) { UI.toast("danger", `La solicitud se completó, pero no se pudo retirar de la cola local: ${storageError.message}`); }
          this.jobs.splice(this.jobs.indexOf(job), 1);
          const waiter = this.waiters.get(job.id);
          if (waiter && waiter.resolve) waiter.resolve(result);
          else if (job.background) {
            if (job.action === "saveTeamEval") Admin.confirmTeamEvalSynced(job.params.teamId);
            UI.toast("success", result.message || "Calificación sincronizada.");
          }
          // La página se cerró justo al iniciar la carga: se libera el lugar para poder reintentar
          else if (job.action === "beginEvidenceUpload") { if (result.uploadId) Uploads.release(result.uploadId); }
          else UI.toast("success", `Solicitud «${job.action}» sincronizada.`);
          this.waiters.delete(job.id);
          this.render();
        } catch (error) {
          if (error.code === "AUTH") {
            this.running = false;
            this.render();
            return;
          }
          if (error.code === "NETWORK") {
            job.attempts++;
            const delay = job.retryMs || Math.min(this.RETRY_MS * Math.pow(2, Math.min(job.attempts - 1, 5)), this.MAX_RETRY_MS);
            job.nextAttemptAt = Date.now() + delay;
            if (job.background) job.warned = true;
            try { await this.persist(job); }
            catch (storageError) { UI.toast("danger", `No se pudo actualizar el estado de la cola local: ${storageError.message}`); }
            this.render();
            if (job.background) {
              const minutes = Math.max(1, Math.round(delay / 60000));
              UI.toast("warning", `No se pudo enviar la calificación. Se reintentará en ${minutes} minutos; puedes seguir revisando otros proyectos.`, 9000);
            }
            this.running = false;
            this.retryTimer = setTimeout(() => this.kick(), delay);
            return;
          }
          const waiter = this.waiters.get(job.id);
          if (waiter && waiter.reject) {
            // Hay una pantalla esperando: el aviso le llega directo y la solicitud no se queda bloqueando la cola
            try { await this.remove(job); }
            catch (storageError) { UI.toast("danger", `No se pudo retirar la solicitud fallida de la cola local: ${storageError.message}`); }
            this.jobs.splice(this.jobs.indexOf(job), 1);
            waiter.reject(error);
            this.waiters.delete(job.id);
            this.render();
            continue;
          }
          job.state = error.code === "CONFLICT" ? "conflict" : "error";
          job.error = error.message;
          try { await this.persist(job); }
          catch (storageError) { UI.toast("danger", `No se pudo conservar la solicitud para revisión: ${storageError.message}`); }
          UI.toast("danger", `No se completó «${job.action}». Se conserva para revisión: ${error.message}`);
          this.render();
          break;
        }
      }
    } finally {
      this.running = false;
      this.render();
      if (!this.jobs.length && this.refreshAfterDrain) {
        this.refreshAfterDrain = false;
        App.refreshCurrentData();
      }
    }
  },

  render() {
    const button = $("sync-status");
    if (!button) return;
    const count = this.jobs.length;
    const needsReview = this.jobs.some(job => job.state === "error" || job.state === "conflict");
    button.classList.toggle("d-none", !count);
    button.replaceChildren(
      h("i", { class: `bi ${!navigator.onLine ? "bi-wifi-off" : needsReview ? "bi-exclamation-triangle" : "bi-arrow-repeat"}`, "aria-hidden": "true" }),
      ` ${!navigator.onLine ? "Sin conexión · " : needsReview ? "Revisar · " : ""}${count} pendiente${count === 1 ? "" : "s"}`
    );
    button.title = count ? "Ver solicitudes guardadas en la cola de sincronización" : "";
    button.setAttribute("aria-label", `${count} solicitudes pendientes de sincronización${needsReview ? ", hay solicitudes que requieren revisión" : ""}`);
    if (count) this.checkAge();
  },

  checkAge() {
    const now = Date.now();
    this.jobs.forEach(job => {
      if (!job.warned && now - job.createdAt >= 5 * 60 * 1000) {
        job.warned = true;
        this.warned.add(job.id);
        this.persist(job).catch(error => UI.toast("danger", error.message));
        UI.toast("warning", "Hay una solicitud pendiente desde hace más de cinco minutos. Se conservará y se reintentará al recuperar la conexión.", 9000);
      }
    });
  },

  showDetails() {
    const list = h("div", { class: "vstack gap-2" }, this.jobs.map(job => {
      const state = job.state === "conflict" ? "Conflicto: requiere revisión manual."
        : job.state === "error" ? "Error: requiere revisión o reintento manual."
          : !navigator.onLine ? "Guardado en este dispositivo; se enviará al recuperar la conexión."
            : "Esperando sincronización.";
      const retry = h("button", {
        class: "btn btn-sm btn-outline-primary", type: "button", text: "Reintentar",
        onclick: async () => {
          job.state = "pending";
          delete job.error;
          try { await this.persist(job); this.render(); this.kick(); }
          catch (error) { UI.toast("danger", `No se pudo reintentar: ${error.message}`); }
        }
      });
      const discard = h("button", {
        class: "btn btn-sm btn-outline-danger", type: "button", text: "Descartar",
        onclick: async () => {
          if (!await UI.confirm(`¿Descartar «${job.action}»? Esta operación local no se enviará al servidor.`, { okText: "Descartar", danger: true })) return;
          try {
            await this.remove(job);
            this.jobs = this.jobs.filter(item => item.id !== job.id);
            this.waiters.delete(job.id);
            this.render();
            this.showDetails();
          } catch (error) { UI.toast("danger", `No se pudo retirar la solicitud local: ${error.message}`); }
        }
      });
      return h("div", { class: "border rounded p-2" },
        h("div", { class: "fw-semibold", text: `${job.action} · ${new Date(job.createdAt).toLocaleString("es-MX")}` }),
        h("div", { class: "small text-body-secondary", text: state }),
        job.error ? h("div", { class: "small text-danger", text: job.error }) : null,
        h("div", { class: "d-flex gap-2 mt-2" }, retry, discard));
    }));
    UI.modal({
      title: [icon("arrow-repeat", "me-2"), "Cola de sincronización"],
      body: h("div", {}, h("p", { class: "small text-body-secondary", text: "Los guardados se conservan en este dispositivo y se procesan en orden. Las operaciones con errores o conflictos permanecen aquí hasta revisarlas." }), list)
    });
  }
};

/* ============================================================
   UI GENERAL
   ============================================================ */
const UI = {
  toast(type, message, delay = 5000) {
    const colors = { success: "text-bg-success", danger: "text-bg-danger", warning: "text-bg-warning", info: "text-bg-dark" };
    const el = h("div", { class: `toast align-items-center border-0 ${colors[type] || colors.info}`, role: "alert", "aria-atomic": "true" },
      h("div", { class: "d-flex" },
        h("div", { class: "toast-body", style: { whiteSpace: "pre-line" }, text: message }),
        h("button", { type: "button", class: `btn-close ${type === "warning" ? "" : "btn-close-white"} me-2 m-auto`, "data-bs-dismiss": "toast", "aria-label": "Cerrar" })
      ));
    $("toasts").append(el);
    const toast = new bootstrap.Toast(el, { delay: type === "danger" ? 9000 : delay });
    el.addEventListener("hidden.bs.toast", () => el.remove());
    toast.show();
  },

  loading(target, text = "Cargando…") {
    target.replaceChildren(h("div", { class: "loading" }, h("span", { class: "spinner-border spinner-border-sm me-2" }), text));
  },

  empty(iconName, text) {
    return h("div", { class: "empty-state" }, icon(iconName), text);
  },

  /** Botón con spinner mientras corre la promesa. */
  async busy(button, fn) {
    const original = Array.from(button.childNodes).map(n => n.cloneNode(true));
    button.disabled = true;
    button.replaceChildren(h("span", { class: "spinner-border spinner-border-sm me-1" }), "Espera…");
    try { return await fn(); }
    finally { button.replaceChildren(...original); button.disabled = false; }
  },

  /** Modal genérico: devuelve { close } */
  modal({ title, body, footer = [], size = "" }) {
    const dialog = $("modal-generic-dialog");
    dialog.className = `modal-dialog modal-dialog-centered modal-dialog-scrollable ${size}`;
    $("modal-generic-title").replaceChildren(...[].concat(title));
    $("modal-generic-body").replaceChildren(...[].concat(body));
    $("modal-generic-footer").replaceChildren(...[].concat(footer));
    $("modal-generic-footer").classList.toggle("d-none", !footer.length);
    const instance = bootstrap.Modal.getOrCreateInstance($("modal-generic"));
    instance.show();
    return { close: () => instance.hide() };
  },

  confirm(message, { okText = "Aceptar", danger = false } = {}) {
    return new Promise(resolve => {
      let answered = false;
      const ok = h("button", { class: `btn ${danger ? "btn-danger" : "btn-primary"}`, type: "button", text: okText });
      const cancel = h("button", { class: "btn btn-secondary", type: "button", "data-bs-dismiss": "modal", text: "Cancelar" });
      const m = UI.modal({ title: "Confirmar", body: h("p", { class: "mb-0", style: { whiteSpace: "pre-line" }, text: message }), footer: [cancel, ok] });
      ok.addEventListener("click", () => { answered = true; m.close(); resolve(true); });
      $("modal-generic").addEventListener("hidden.bs.modal", () => { if (!answered) resolve(false); }, { once: true });
    });
  },

  /** Confirmación fuerte: el botón solo se habilita al escribir `word` exacto. Devuelve true/false. */
  confirmTyped({ title, body, word, okText = "Confirmar" }) {
    return new Promise(resolve => {
      let answered = false;
      const input = h("input", { class: "form-control mono", id: "confirm-word", autocomplete: "off", placeholder: word });
      const ok = h("button", { class: "btn btn-danger", type: "button", disabled: true }, icon("exclamation-triangle", "me-1"), okText);
      input.addEventListener("input", () => { ok.disabled = input.value.trim() !== word; });
      const m = UI.modal({
        title: [icon("exclamation-octagon-fill", "text-danger me-2"), title],
        body: h("div", {}, body,
          h("label", { class: "form-label mt-3", for: "confirm-word" }, "Para continuar escribe ", h("b", { class: "mono text-danger", text: word })),
          input),
        footer: [h("button", { class: "btn btn-secondary", type: "button", "data-bs-dismiss": "modal", text: "Cancelar" }), ok]
      });
      setTimeout(() => input.focus(), 300);
      ok.addEventListener("click", () => { answered = true; m.close(); resolve(true); });
      $("modal-generic").addEventListener("hidden.bs.modal", () => { if (!answered) resolve(false); }, { once: true });
    });
  },

  disposePopovers(root) {
    root.querySelectorAll("[data-pop]").forEach(el => {
      const instance = bootstrap.Popover.getInstance(el);
      if (instance) instance.dispose();
    });
  },

  /** Popover accesible (hover/foco/toque). content = HTML YA escapado. */
  popover(el, title, contentHtml) {
    el.setAttribute("tabindex", "0");
    el.setAttribute("role", "button");
    el.dataset.pop = "1";
    new bootstrap.Popover(el, { title, content: contentHtml, html: true, trigger: "hover focus", placement: "top", container: "body" });
  }
};

/* ---------- Piezas compartidas ---------- */
const Parts = {
  /** Estado → símbolo minimalista. Retardo (datos viejos) se muestra como asistencia. */
  statusInfo(value) {
    const key = Fmt.normalize(value);
    const map = {
      asistencia: { sym: "✓", cls: "st-asistencia", label: "Asistencia" },
      retardo: { sym: "✓", cls: "st-asistencia", label: "Asistencia (retardo)" },
      falta: { sym: "✗", cls: "st-falta", label: "Falta" },
      justificante: { sym: "J", cls: "st-justificante", label: "Justificante" },
      justificada: { sym: "J", cls: "st-justificante", label: "Justificante" },
      justificado: { sym: "J", cls: "st-justificante", label: "Justificante" },
      "n/d": { sym: "·", cls: "st-nd", label: "Sin lista" }
    };
    if (!key) return { sym: "", cls: "", label: "Sin registro" };
    return map[key] || { sym: String(value).slice(0, 3), cls: "st-otro", label: String(value) };
  },

  statusCell(value, dateLabel) {
    const info = Parts.statusInfo(value);
    return h("td", { class: `st ${info.cls}`, title: dateLabel ? `${dateLabel} · ${info.label}` : info.label, "aria-label": info.label, text: info.sym });
  },

  /** Tabla de una fila: cuenta (rojo por faltas) + una celda por fecha. */
  attendanceStrip(cuenta, dates, faltas, onJustify, onMark) {
    const cell = h("td", { class: "sticky-col cuenta-cell", text: cuenta });
    Parts.applyFaltas(cell, faltas);
    const MARK_OPTS = [
      { v: "Asistencia", k: "✓", cls: "success" },
      { v: "Falta", k: "✗", cls: "danger" },
      { v: "Justificante", k: "J", cls: "info" }
    ];
    // onMark(d, status): editor para cambiar la marca de una fecha (desde la
    // ficha). Sin onMark queda el comportamiento anterior: solo las faltas se
    // pueden tocar y solo para justificarlas (onJustify). Sin ninguno es lectura.
    const cellFor = d => {
      const td = Parts.statusCell(d.status, d.label);
      if (onMark) {
        td.classList.add("att-cell-edit");
        td.tabIndex = 0;
        td.setAttribute("role", "button");
        td.title = `${d.label} · ${Parts.statusInfo(d.status).label} — toca para cambiar`;
        const ask = () => {
          if (td.classList.contains("busy")) return;
          strip.querySelectorAll(".att-cell-edit.asking").forEach(x => x.classList.remove("asking"));
          td.classList.add("asking");
          const current = Fmt.normalize(d.status);
          const btns = MARK_OPTS.map(o => h("button", {
            type: "button", class: `btn btn-sm ${current === Fmt.normalize(o.v) ? "btn-" + o.cls : "btn-outline-" + o.cls}`,
            onclick: () => go(o.v)
          }, `${o.k} ${o.v === "Justificante" ? "Justif." : o.v}`));
          const clear = current ? h("button", {
            type: "button", class: "btn btn-sm btn-outline-secondary",
            onclick: () => go("")
          }, "Quitar marca") : null;
          const no = h("button", { type: "button", class: "btn btn-sm btn-outline-secondary", text: "Cancelar" });
          no.onclick = () => { td.classList.remove("asking"); confirmBox.replaceChildren(); };
          confirmBox.replaceChildren(h("div", { class: "alert alert-light border d-flex flex-wrap align-items-center gap-2 py-2 px-3 mt-2 mb-0 small", role: "group", "aria-label": `Asistencia del ${d.label}` },
            icon("calendar-check"), h("span", {}, "Asistencia del ", h("b", { text: d.label }), ":"),
            h("div", { class: "att-editor d-flex flex-wrap gap-1" }, ...btns, clear, no)));
          btns[0] && btns[0].focus();
        };
        const go = async status => {
          if (td.classList.contains("busy")) return;
          td.classList.remove("asking");
          td.classList.add("busy");
          confirmBox.replaceChildren();
          try {
            const counts = await onMark(d, status);
            const info = Parts.statusInfo(status);
            td.className = `st att-cell-edit ${info.cls}`;
            td.textContent = info.sym;
            td.title = `${d.label} · ${info.label} — toca para cambiar`;
            d.status = status || "";
            if (counts) {
              cell.style.removeProperty("background");
              cell.classList.remove("alert-faltas");
              Parts.applyFaltas(cell, counts.falta);
            }
          } catch (error) {
            if (error.code !== "AUTH") UI.toast("danger", error.message);
          } finally { td.classList.remove("busy"); }
        };
        td.onclick = ask;
        td.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); ask(); } };
        return td;
      }
      if (!onJustify || Fmt.normalize(d.status) !== "falta") return td;
      td.classList.add("st-justify");
      td.tabIndex = 0;
      td.setAttribute("role", "button");
      td.title = `${d.label} · Falta — toca para justificar`;
      // Primero pregunta (en línea: un modal cerraría la ficha)
      const ask = () => {
        if (td.classList.contains("busy")) return;
        strip.querySelectorAll(".st-justify.asking").forEach(x => x.classList.remove("asking"));
        td.classList.add("asking");
        const yes = h("button", { class: "btn btn-sm btn-info", type: "button" }, icon("check2", "me-1"), "Sí, justificar");
        const no = h("button", { class: "btn btn-sm btn-outline-secondary", type: "button", text: "Cancelar" });
        no.onclick = () => { td.classList.remove("asking"); confirmBox.replaceChildren(); };
        yes.onclick = () => { confirmBox.replaceChildren(); go(); };
        confirmBox.replaceChildren(h("div", { class: "alert alert-info d-flex flex-wrap align-items-center gap-2 py-2 px-3 mt-2 mb-0 small", role: "alert" },
          icon("question-circle"), h("span", {}, "¿Justificar la falta del ", h("b", { text: d.label }), "? Cambia ✗ por J en el Reporte_."),
          h("div", { class: "ms-auto d-flex gap-1" }, no, yes)));
        yes.focus();
      };
      const go = async () => {
        if (td.classList.contains("busy")) return;
        td.classList.remove("asking");
        td.classList.add("busy");
        try {
          await onJustify(d);
          const j = Parts.statusInfo("Justificante");
          td.className = `st ${j.cls}`;
          td.textContent = j.sym;
          td.title = `${d.label} · Justificante`;
          td.removeAttribute("role");
          td.removeAttribute("tabindex");
          td.onclick = td.onkeydown = null;
          d.status = "Justificante";
        } catch (error) {
          td.classList.remove("busy");
          if (error.code !== "AUTH") UI.toast("danger", error.message);
        }
      };
      td.onclick = ask;
      td.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); ask(); } };
      return td;
    };
    const confirmBox = h("div");
    const strip = h("div", {}, h("div", { class: "table-wrap auto-h" }, h("table", { class: "table table-bordered table-cch att-table mb-0" },
      h("thead", {}, h("tr", {}, h("th", { class: "sticky-col", text: "Cuenta" }), dates.map(d => h("th", { text: d.label })))),
      h("tbody", {}, h("tr", {}, cell, dates.map(cellFor))))), confirmBox);
    return strip;
  },

  pct(counts) {
    const total = counts.asistencia + counts.falta;
    return total ? Math.round(counts.asistencia / total * 100) : null;
  },

  /** Nivel de riesgo del alumno (mismos umbrales que PSI): alto = promedio < 6,
      más de 4 faltas o 3 faltas seguidas; medio = promedio 6–6.9, 4 faltas,
      2 faltas seguidas o menos de 80% de asistencia. */
  risk(s) {
    const c = s.counts || { asistencia: 0, falta: 0, justificante: 0 };
    const pct = Parts.pct(c);
    const streak = Psi.trailingAbsences(s.statuses || []);
    const final = s.final;
    const reasons = [];
    let level = null;
    if (final !== null && final !== undefined && final < CONFIG.RISK_THRESHOLD) { level = "alto"; reasons.push(`promedio ${Fmt.grade(final)}`); }
    if (c.falta > CONFIG.FALTAS_UMBRAL) { level = "alto"; reasons.push(`${c.falta} faltas`); }
    if (streak >= 3) { level = "alto"; reasons.push(`${streak} faltas seguidas`); }
    if (!level) {
      if (final !== null && final !== undefined && final < 7) { level = "medio"; reasons.push(`promedio ${Fmt.grade(final)}`); }
      if (c.falta === CONFIG.FALTAS_UMBRAL) { level = "medio"; reasons.push(`${c.falta} faltas`); }
      if (streak === 2) { level = "medio"; reasons.push("2 faltas seguidas"); }
      if (pct !== null && pct < 80) { level = "medio"; reasons.push(`${pct}% asistencia`); }
    }
    return { level, reasons, pct, streak };
  },

  /** Rojo pastel que se intensifica con cada falta por encima del umbral. */
  applyFaltas(cell, faltas) {
    if (!faltas || faltas <= CONFIG.FALTAS_UMBRAL) return;
    const level = Math.min(faltas - CONFIG.FALTAS_UMBRAL, CONFIG.FALTAS_MAX_TONO);
    const lightness = 94 - level * 3;            // 91% (5 faltas) … 70% (12+)
    const saturation = 70 + level * 2;
    cell.style.setProperty("background", `hsl(0 ${saturation}% ${lightness}%)`, "important");
    cell.classList.add("alert-faltas");
    cell.title = `${faltas} faltas`;
  },

  legend() {
    return h("div", { class: "legend" },
      h("span", { class: "st-asistencia", text: "✓ Asistencia" }),
      h("span", { class: "st-falta", text: "✗ Falta" }),
      h("span", { class: "st-justificante", text: "J Justificante" }),
      h("span", { class: "st-nd", text: "· Sin lista" }),
      h("span", { class: "border", style: { background: "hsl(0 74% 88%)", color: "#7f1d1d" }, text: `> ${CONFIG.FALTAS_UMBRAL} faltas` })
    );
  },

  starsReadonly(value) {
    const n = Number(value) || 0;
    const wrap = h("span", { class: "stars readonly", "aria-label": `${n} de 5 estrellas` });
    for (let i = 1; i <= 5; i++) wrap.append(icon(i <= n ? "star-fill" : "star", i <= n ? "on" : "off"));
    wrap.append(h("span", { class: `stars-score ${n >= 4 ? "hi" : n >= 3 ? "mid" : n ? "lo" : ""}`, text: `${n}/5` }));
    return wrap;
  },

  /** Estrellas editables; onChange(n). Clic en la misma estrella = 0. */
  starsInput(value, onChange, label) {
    let current = Number(value) || 0;
    const wrap = h("span", { class: "stars", role: "radiogroup", "aria-label": label });
    const paint = () => wrap.querySelectorAll("button").forEach((b, i) => {
      b.classList.toggle("on", i < current);
      b.firstChild.className = `bi bi-${i < current ? "star-fill" : "star"}`;
      b.setAttribute("aria-checked", String(i + 1 === current));
    });
    for (let i = 1; i <= 5; i++) {
      wrap.append(h("button", {
        type: "button", role: "radio", "aria-label": `${i} estrella${i > 1 ? "s" : ""}`,
        onclick: () => { current = current === i ? 0 : i; paint(); onChange(current); }
      }, icon("star")));
    }
    paint();
    return wrap;
  },

  /** HTML (escapado) del popover de puntos adicionales. */
  bonusHtml(item, comp) {
    const rows = item.bonusItems.map(b =>
      `<div class="d-flex justify-content-between gap-3"><span>${Fmt.escape(b.titulo)} <small class="text-body-secondary">(${Fmt.escape(b.tipo)})</small></span><b>+${Fmt.escape(Fmt.num(b.puntos))}</b></div>` +
      `<div class="small text-body-secondary mb-1">Aplicado ${Fmt.escape(Fmt.date(b.aplicado))}</div>`
    ).join("");
    const note = item.base === null
      ? `<div class="small mt-1 text-warning-emphasis">Se sumarán cuando haya calificación en ${Fmt.escape(comp.nombre)}.</div>`
      : `<div class="small mt-1 border-top pt-1">${Fmt.escape(Fmt.num(item.base))} + ${Fmt.escape(Fmt.num(item.bonus))} = ${Fmt.escape(Fmt.num(item.raw))} / ${comp.maximo}${item.base + item.bonus > comp.maximo ? " (tope)" : ""}</div>`;
    return rows + note;
  },

  /** Etiqueta "+0.5" con su popover (para la captura del admin). */
  bonusTag(item, comp) {
    if (!item || !(item.bonus > 0)) return null;
    const tag = h("span", { class: "bonus-tag" }, icon("stars"), `+${Fmt.num(item.bonus)}`);
    UI.popover(tag, "Puntos adicionales aplicados ✅", Parts.bonusHtml(item, comp));
    return tag;
  },

  /** Calificación (escala 10) con popover sobre ella si tiene puntos adicionales. */
  gradeWithBonus(item, comp) {
    const wrap = h("span", { class: "d-inline-flex align-items-center gap-1" });
    const low = item && item.score10 !== null && item.score10 < CONFIG.RISK_THRESHOLD;
    wrap.append(h("span", { class: `fw-semibold ${low ? "grade-low" : ""}`, text: Fmt.grade(item ? item.score10 : null) }));

    if (item && item.bonus > 0) {
      wrap.append(h("span", { class: "bonus-tag" }, icon("stars"), `+${Fmt.num(item.bonus)}`));
      wrap.classList.add("grade-with-bonus");
      UI.popover(wrap, "Puntos adicionales aplicados ✅", Parts.bonusHtml(item, comp));
    }
    return wrap;
  }
};

/* ============================================================
   EXCEL (.xlsx) SIN LIBRERÍAS
   Lee y escribe hojas sencillas (texto y números). Para leer usa
   DecompressionStream (Chrome, Edge, Firefox y Safari actuales).
   ============================================================ */
const Xlsx = {
  _crc: null,
  crc32(bytes) {
    if (!Xlsx._crc) {
      Xlsx._crc = new Uint32Array(256);
      for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; Xlsx._crc[n] = c >>> 0; }
    }
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) crc = Xlsx._crc[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  },

  /** ZIP sin compresión (Excel lo abre sin problema). files: [{ name, text }] */
  zip(files) {
    const enc = new TextEncoder();
    const parts = [], central = [];
    let offset = 0;
    files.forEach(f => {
      const name = enc.encode(f.name), data = enc.encode(f.text), crc = Xlsx.crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
      local.setUint16(8, 0, true); local.setUint32(14, crc, true); local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true); local.setUint16(26, name.length, true);
      parts.push(new Uint8Array(local.buffer), name, data);
      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true);
      cd.setUint32(16, crc, true); cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true);
      cd.setUint16(28, name.length, true); cd.setUint32(42, offset, true);
      central.push(new Uint8Array(cd.buffer), name);
      offset += 30 + name.length + data.length;
    });
    const cdSize = central.reduce((a, b) => a + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  },

  async unzip(buffer) {
    const view = new DataView(buffer), bytes = new Uint8Array(buffer), dec = new TextDecoder();
    let eocd = -1;
    for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 65557); i--) if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd === -1) throw new Error("El archivo no es un Excel (.xlsx) válido.");
    const count = view.getUint16(eocd + 10, true);
    let p = view.getUint32(eocd + 16, true);
    const out = {};
    for (let n = 0; n < count; n++) {
      const method = view.getUint16(p + 10, true), csize = view.getUint32(p + 20, true);
      const nameLen = view.getUint16(p + 28, true), extraLen = view.getUint16(p + 30, true), commentLen = view.getUint16(p + 32, true);
      const localOff = view.getUint32(p + 42, true);
      const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
      const start = localOff + 30 + view.getUint16(localOff + 26, true) + view.getUint16(localOff + 28, true);
      const raw = bytes.subarray(start, start + csize);
      if (method === 0) out[name] = raw;
      else if (method === 8) {
        if (typeof DecompressionStream === "undefined") throw new Error("Tu navegador no puede leer Excel; actualízalo o usa CSV.");
        const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        out[name] = new Uint8Array(await new Response(stream).arrayBuffer());
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    return out;
  },

  colIndex(ref) { let n = 0; for (const ch of ref.replace(/\d+/g, "")) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; },
  colName(i) { let s = ""; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; },
  esc(t) { return String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); },

  /** → [{ name, rows: [[valor, …], …] }] */
  async read(file) {
    const files = await Xlsx.unzip(await file.arrayBuffer());
    const dec = new TextDecoder();
    const xml = name => files[name] ? new DOMParser().parseFromString(dec.decode(files[name]), "application/xml") : null;
    const all = (doc, tag) => Array.from(doc.getElementsByTagNameNS("*", tag));
    const shared = [];
    const ss = xml("xl/sharedStrings.xml");
    if (ss) all(ss, "si").forEach(si => shared.push(all(si, "t").map(t => t.textContent).join("")));
    const wb = xml("xl/workbook.xml"), rels = xml("xl/_rels/workbook.xml.rels");
    if (!wb) throw new Error("El archivo no es un Excel (.xlsx) válido.");
    const target = {};
    if (rels) all(rels, "Relationship").forEach(r => { target[r.getAttribute("Id")] = r.getAttribute("Target"); });
    return all(wb, "sheet").map((sh, i) => {
      const rid = sh.getAttribute("r:id") || sh.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
      let path = target[rid] || `worksheets/sheet${i + 1}.xml`;
      path = path.startsWith("/") ? path.slice(1) : "xl/" + path.replace(/^\.\//, "");
      const doc = xml(path);
      const rows = [];
      if (doc) all(doc, "row").forEach(row => {
        const r = Number(row.getAttribute("r")) - 1;
        const arr = rows[r] || (rows[r] = []);
        all(row, "c").forEach(c => {
          const t = c.getAttribute("t"), v = all(c, "v")[0];
          let value = v ? v.textContent : "";
          if (t === "s") value = shared[Number(value)] || "";
          else if (t === "inlineStr") value = all(c, "t").map(x => x.textContent).join("");
          else if (t === "b") value = value === "1";
          else if (t !== "str" && value !== "" && !isNaN(Number(value))) value = Number(value);
          arr[Xlsx.colIndex(c.getAttribute("r"))] = value;
        });
      });
      return { name: sh.getAttribute("name"), rows: Array.from(rows, r => r || []) };
    });
  },

  /**
   * sheets: [{ name, rows: [[celda…]], widths: [n…], header: true }]
   * celda: valor o { v, s } con s = "head" | "miss" (amarillo) | undefined
   */
  write(sheets) {
    const styleIx = { head: 1, miss: 2 };
    const sheetXml = sh => {
      const rows = sh.rows.map((row, r) => `<row r="${r + 1}">` + row.map((cell, c) => {
        const o = cell !== null && typeof cell === "object" ? cell : { v: cell };
        const ref = Xlsx.colName(c) + (r + 1);
        const st = o.s ? ` s="${styleIx[o.s]}"` : "";
        if (o.v === "" || o.v === null || o.v === undefined) return `<c r="${ref}"${st}/>`;
        if (typeof o.v === "number" && isFinite(o.v)) return `<c r="${ref}"${st}><v>${o.v}</v></c>`;
        return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${Xlsx.esc(o.v)}</t></is></c>`;
      }).join("") + "</row>").join("");
      const cols = (sh.widths || []).map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("");
      const pane = sh.header ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : "";
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${pane}${cols ? `<cols>${cols}</cols>` : ""}<sheetData>${rows}</sheetData></worksheet>`;
    };
    const files = [
      { name: "[Content_Types].xml", text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") + "</Types>" },
      { name: "_rels/.rels", text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { name: "xl/workbook.xml", text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' + sheets.map((sh, i) => `<sheet name="${Xlsx.esc(String(sh.name).replace(/[\\/?*[\]:]/g, " ").slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") + "</sheets></workbook>" },
      { name: "xl/_rels/workbook.xml.rels", text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
      { name: "xl/styles.xml", text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF212529"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF3CD"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf fillId="3" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>' }
    ].concat(sheets.map((sh, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, text: sheetXml(sh) })));
    return Xlsx.zip(files);
  },

  download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = h("a", { href: url }); a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
};

/* ============================================================
   CACHÉ DEL PANEL (localStorage)
   Muestra al instante lo último que viste y actualiza en segundo plano.
   Se borra al guardar algo, al presionar Salir y desde Preferencias.
   ============================================================ */
const Cache = {
  PREFIX: "cch.cache.",
  TTL_MS: 12 * 60 * 60 * 1000,          // boot y grupos (solo lectura)
  TTL_PROFILE_MS: 15 * 60 * 1000,       // ficha del alumno
  on() { return Prefs.get("cache") !== false; },
  /** null si está apagada o es de otra versión; lo vencido se devuelve como obsoleto. */
  get(key) {
    if (!Cache.on()) return null;
    try {
      const x = JSON.parse(localStorage.getItem(Cache.PREFIX + key) || "null");
      if (!x || x.v !== CONFIG.VERSION) return null;
      const ttl = x.ttl || Cache.TTL_MS;
      return Object.assign({}, x, { stale: Date.now() - x.t >= ttl });
    } catch (e) { return null; }
  },
  set(key, data, ttlMs) {
    if (!Cache.on()) return;
    const value = JSON.stringify({ t: Date.now(), v: CONFIG.VERSION, ttl: ttlMs || Cache.TTL_MS, d: data });
    try { localStorage.setItem(Cache.PREFIX + key, value); }
    catch (e) {
      // Sin espacio: expulsa primero lo incompatible y luego lo más viejo, una
      // entrada a la vez, en lugar de borrar toda la caché (antes un grupo
      // grande vaciaba la caché de todos los grupos).
      Cache.prune();
      for (let i = 0; i < 5; i++) {
        try { localStorage.setItem(Cache.PREFIX + key, value); return; }
        catch (e2) { if (!Cache.evictOldest()) break; }
      }
    }
  },
  clear(prefix = "") {
    try {
      Object.keys(localStorage).filter(k => k.startsWith(Cache.PREFIX + prefix)).forEach(k => localStorage.removeItem(k));
    } catch (e) { /* nada */ }
  },
  /** Conserva copias antiguas para lectura offline y elimina datos incompatibles. */
  prune() {
    try {
      Object.keys(localStorage).filter(k => k.startsWith(Cache.PREFIX)).forEach(k => {
        try {
          const x = JSON.parse(localStorage.getItem(k) || "null");
          if (!x || x.v !== CONFIG.VERSION) localStorage.removeItem(k);
        } catch (e) { localStorage.removeItem(k); }
      });
    } catch (e) { /* nada */ }
  },
  /** Expulsa la entrada guardada más vieja. Devuelve false si no quedaba ninguna. */
  evictOldest() {
    try {
      let oldest = null, oldestT = Infinity;
      Object.keys(localStorage).filter(k => k.startsWith(Cache.PREFIX)).forEach(k => {
        try { const x = JSON.parse(localStorage.getItem(k) || "null"); if (x && x.t < oldestT) { oldestT = x.t; oldest = k; } } catch (e) { /* se ignora */ }
      });
      if (!oldest) return false;
      localStorage.removeItem(oldest);
      return true;
    } catch (e) { return false; }
  },
  /**
   * Invalida solo lo que la escritura tocó (antes: TODOS los grupos + boot
   * en cada guardado). params es lo que se envió al servidor.
   */
  epoch: 0,   // cambia con cada escritura: lo pedido antes ya no se considera vigente
  invalidate(action, params = {}) {
    Cache.epoch++;
    if (!Cache.on()) return;
    const p = params || {};
    const id = p.idCurso || "";
    if (Array.isArray(p.marks)) p.marks.forEach(m => m && m.cuenta && Cache.clear("p:" + m.cuenta));
    if (p.cuenta) Cache.clear("p:" + p.cuenta);
    // Escrituras que cambian la lista de grupos o los conteos del boot
    const BOOT_ACTIONS = new Set(["addStudent", "removeStudent", "saveGroup", "createGroup", "createReportSheet", "syncAllAttendance", "saveLinks", "factoryReset", "backupCycles", "clearTable", "setupStructure", "setCurrentCycle"]);
    if (BOOT_ACTIONS.has(action)) { Cache.clear("boot"); Cache.clear("g:"); Cache.clear("p:"); return; }
    if (action === "deleteComment") { Cache.clear("p:"); return; }
    if (action === "saveColumns" || action === "addReportColumn" || action === "deleteReportColumn" || action === "saveComponents") {
      if (id) Cache.clear("g:" + id);
      Cache.clear("p:");
      return;
    }
    // Escrituras de un grupo: solo ese grupo (la ficha ya se limpió arriba)
    const GROUP_ACTIONS = new Set(["saveRollCall", "saveGrades", "saveProject", "deleteProject", "saveTeamEval", "adminSaveTeam", "deleteTeam", "reviewEvidence", "syncAttendance", "addComment", "setStudentStatus"]);
    if (GROUP_ACTIONS.has(action)) {
      const gid = id || (Admin.group && Admin.group.group.id) || "";
      if (gid) Cache.clear("g:" + gid); else { Cache.clear("g:"); Cache.clear("boot"); }
      return;
    }
    // Cualquier otra escritura de admin: comportamiento anterior (seguro).
    Cache.clear("g:"); Cache.clear("boot");
  }
};

// Acciones que solo leen; cualquier otra acción de admin invalida la caché de grupos
const READ_ACTIONS = new Set(["adminBootstrap", "groupData", "listEvidence", "listTasks", "columnsInfo", "studentProfile", "searchStudents", "maintenanceInfo", "backupPreview", "diagnose", "getReports", "adminLogin", "studentLogin", "studentData", "ping", "logout", "examLinks", "examAdmin"]);

/* ============================================================
   EXPORTAR A PSI (psi.cch.unam.mx)
   Calcula sugerencias por alumno y genera un JS que se pega en la
   consola de la página del grupo en PSI. Empata por número de cuenta
   (solo dígitos). No presiona "Guardar": el profesor revisa y guarda.
   Campos PSI: c_ (avance), a_ (% asistencia), tareas_, dificultades_,
   asistencias_, atenci1-4 + motivo1-4 (derivación), r_ (riesgo).
   ============================================================ */
const Psi = {
  // Palabras en tus comentarios que sugieren situación psicoemocional
  KEYWORDS: /ansiedad|depresi|emocion|psic|autis|internad|hospital|salud|duelo|famili|enferm|crisis|bullying|acoso|llant|estr[eé]s|tdah|discapacidad|violencia/i,
  TAREAS: { "-1": "—", "1": "SI", "0": "NO", "4": "OCASIONAL", "5": "NO SE DEJAN" },
  RIESGO: { "0": ["Ninguno", "text-bg-light border"], "1": ["Bajo", "text-bg-info"], "2": ["Medio", "text-bg-warning"], "3": ["Alto", "text-bg-danger"] },
  AREAS: { 1: "Tutoría", 2: "Asesoría", 3: "Psicopedagogía", 4: "Actividad extracurricular" },

  /** Faltas seguidas al final (ignora días sin lista). */
  trailingAbsences(statuses) {
    let n = 0;
    for (let i = statuses.length - 1; i >= 0; i--) {
      const k = Fmt.normalize(statuses[i]);
      if (!k || k === "n/d") continue;
      if (k === "falta") n++; else break;
    }
    return n;
  },

  suggest(s, opts) {
    const c = s.counts || { asistencia: 0, falta: 0, justificante: 0 };
    const total = c.asistencia + c.falta;
    const pct = total ? Math.round(c.asistencia / total * 100) : null;
    const streak = Psi.trailingAbsences(s.statuses || []);
    const final = s.final;

    // Calificación que se exporta: la del parcial elegido o el promedio actual.
    // Antes SIEMPRE era el promedio (s.final), aunque el registro fuera Parcial:
    // si el alumno aún no tenía promedio, el avance salía vacío y PSI no recibía
    // ninguna calificación; y si ya tenía otros componentes, se exportaba el
    // promedio mezclado y no la del parcial.
    const fuente = opts.fuente ? (opts.components || []).find(cp => cp.id === opts.fuente) : null;
    const parcial = fuente && s.items[fuente.id] ? s.items[fuente.id].score10 : null;
    const grade = fuente ? parcial : final;
    const gradeLabel = fuente ? fuente.nombre : "Promedio actual";

    let asis = "";
    if (total && c.asistencia === 0) asis = "Nunca se presentó";
    else if (total && streak >= opts.dejoN) asis = "Dejó de asistir";
    else if (c.falta > 3) asis = "Más de tres faltas";
    else if (total) asis = "Asiste siempre";

    const avance = asis === "Nunca se presentó" ? "NP"
      : grade === null || grade === undefined ? "" : String(Math.min(10, Math.max(5, Math.floor(grade + 1e-9))));

    let tareas = "-1";
    if (opts.tareas === "none") tareas = "5";
    else if (opts.tareas) {
      const it = s.items[opts.tareas];
      const v = it ? it.score10 : null;
      tareas = v === null || v === undefined ? "-1" : v >= 8 ? "1" : v >= 5 ? "4" : "0";
    }

    const psico = Psi.KEYWORDS.test((s.notas || []).join(" "));
    const low = grade !== null && grade !== undefined && grade < 6;
    const dif = psico ? "Psicoemocional" : (low || tareas === "0") ? "Académico" : (total || grade !== null) ? "Ninguno" : "";

    let score = 0;
    if (low) score += 2; else if (grade !== null && grade < 7) score += 1;
    if (asis === "Nunca se presentó" || asis === "Dejó de asistir") score += 3;
    else if (c.falta > 3) score += 2; else if (c.falta >= 2) score += 1;
    if (tareas === "0") score += 1;
    if (psico) score += 1;
    const r = score >= 4 ? "3" : score >= 2 ? "2" : score >= 1 ? "1" : "0";

    const m = {};
    if (c.falta > 3 || asis === "Dejó de asistir" || asis === "Nunca se presentó") {
      m[1] = `${c.falta} faltas${pct !== null ? ` (${pct}% asistencia)` : ""}; seguimiento de asistencia`;
    }
    if (low) {
      const weak = opts.components
        .filter(cp => s.items[cp.id] && s.items[cp.id].score10 !== null && cp.ponderacion > 0)
        .sort((a, b) => s.items[a.id].score10 - s.items[b.id].score10)[0];
      m[2] = `${gradeLabel} ${grade.toFixed(1)}${weak ? `; reforzar ${weak.nombre}` : ""}`;
    }
    if (psico) m[3] = "Situación psicoemocional reportada por el docente";
    if (opts.extra && grade !== null && grade >= 9 && (pct === null || pct >= 90)) m[4] = "Buen desempeño; invitar a actividad extracurricular";

    return { cuenta: String(s.cuenta).replace(/\D/g, ""), nombre: s.nombre, c: avance, a: pct, t: tareas, d: dif, s: asis, r, m, final, grade, gradeLabel, sinNota: !!fuente && (parcial === null || parcial === undefined), faltas: c.falta };
  },

  /** Texto sugerido para «Observaciones generales» y «Acciones a realizar». */
  groupText(rows, g) {
    const n = rows.length;
    const withPct = rows.filter(x => x.a !== null);
    const avgPct = withPct.length ? Math.round(withPct.reduce((a, x) => a + x.a, 0) / withPct.length) : null;
    const finals = rows.map(x => x.grade).filter(v => v !== null && v !== undefined);
    const avg = finals.length ? (finals.reduce((a, b) => a + b, 0) / finals.length).toFixed(1) : null;
    const cnt = f => rows.filter(f).length;
    const destacados = cnt(x => x.grade >= 9 && (x.a === null || x.a >= 90));
    const regulares = cnt(x => x.s === "Asiste siempre");
    const faltas = cnt(x => x.s === "Más de tres faltas");
    const dejo = cnt(x => x.s === "Dejó de asistir");
    const nunca = cnt(x => x.s === "Nunca se presentó");
    const bajos = cnt(x => x.grade !== null && x.grade < 6);
    const psico = cnt(x => x.d === "Psicoemocional");
    const alto = cnt(x => x.r === "3");
    const weak = {};
    rows.forEach(x => { const m = x.m[2] && x.m[2].match(/reforzar (.+)$/); if (m) weak[m[1]] = (weak[m[1]] || 0) + 1; });
    const weakTop = Object.keys(weak).sort((a, b) => weak[b] - weak[a])[0];

    const fort = [];
    if (regulares) fort.push(`${regulares} de ${n} asisten con regularidad`);
    if (destacados) fort.push(`${destacados} con desempeño destacado (promedio ≥ 9)`);
    const prob = [];
    if (faltas) prob.push(`${faltas} con más de tres faltas`);
    if (dejo) prob.push(`${dejo} dejaron de asistir`);
    if (nunca) prob.push(`${nunca} nunca se presentaron`);
    if (bajos) prob.push(`${bajos} con promedio menor a 6${weakTop ? ` (principalmente en ${weakTop})` : ""}`);
    if (psico) prob.push(`${psico} con situación psicoemocional reportada`);

    const obs = `Grupo de ${n} alumnos.` +
      (avgPct !== null ? ` Asistencia promedio ${avgPct}%.` : "") +
      (avg !== null ? ` ${(rows[0] && rows[0].gradeLabel) || "Promedio actual"} del grupo ${avg}.` : "") +
      (fort.length ? ` Fortalezas: ${fort.join("; ")}.` : "") +
      (prob.length ? ` Problemáticas: ${prob.join("; ")}.` : " Sin problemáticas relevantes.") +
      (alto ? ` ${alto} alumno(s) en riesgo alto.` : "");

    const acc = [];
    if (faltas + dejo + nunca) acc.push(`Tutoría y seguimiento de asistencia a ${faltas + dejo + nunca} alumno(s); contactar a quienes dejaron de asistir.`);
    if (bajos) acc.push(`Asesoría académica a ${bajos} alumno(s)${weakTop ? `, reforzando ${weakTop}` : ""}.`);
    if (psico) acc.push(`Canalizar a psicopedagogía a ${psico} alumno(s).`);
    acc.push("Continuar con evaluación continua y retroalimentación oportuna.");
    return { obs, acc: acc.join(" ") };
  },

  /** JS para pegar en la consola de PSI. */
  script(rows, meta) {
    const data = {};
    rows.forEach(x => { data[x.cuenta] = { c: x.c, a: x.a, t: x.t, d: x.d, s: x.s, r: x.r, m: x.m, n: x.sinNota ? 1 : 0 }; });
    return `// Dashboard CCH → PSI · ${meta.label} · grupo ${meta.grupo} · ${meta.periodo} · ${new Date().toLocaleString("es-MX")}
// Pega en la consola (F12) de la página del grupo en psi.cch.unam.mx. NO guarda: revisa y presiona "Guardar".
(() => {
  const DATA = ${JSON.stringify(data)};
  const dig = v => String(v || "").replace(/\\D/g, "");
  const set = (name, v) => {
    const el = document.querySelector('[name="' + name + '"]');
    if (!el || v === undefined || v === null || v === "") return;
    el.value = String(v);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  // La captura Final usa c_<cuenta>; la Parcial puede usar otro prefijo.
  // Se busca el prefijo cuyas listas tengan opciones de calificación (5-10 o NP);
  // si no se encuentra ninguno, se avisa en lugar de no llenar nada en silencio.
  const hasGradeOptions = (sel) => {
    const vals = [...sel.options].map(o => String(o.value).trim().toUpperCase());
    return vals.includes("NP") || [5, 6, 7, 8, 9, 10].some(v => vals.includes(String(v)));
  };
  let prefix = "";
  for (const cand of ["c_", "p_", "parcial_", "cal_", "cp_"]) {
    const found = [...document.querySelectorAll('select[name^="' + cand + '"]')].filter(hasGradeOptions);
    if (found.length) { prefix = cand; break; }
  }
  const enPSI = prefix ? [...document.querySelectorAll('select[name^="' + prefix + '"]')].map(s => dig(s.name.slice(prefix.length))) : [];
  if (!enPSI.length) { console.warn("No encontré el formulario de PSI en esta página (ni c_, ni p_, ni parcial_, ni cal_). Revisa que estés en la captura del grupo."); return; }
  const G = ${JSON.stringify(meta.header || {})};
  if (G.fecha) set("fecha", G.fecha);
  if (G.tipo !== undefined) set("tipo", G.tipo);
  if (G.obs) set("observaciones", G.obs);
  if (G.acc) set("acciones", G.acc);
  let llenados = 0; const sinDatos = []; const sinNota = [];
  enPSI.forEach(c => {
    const d = DATA[c];
    if (!d) { sinDatos.push(c); return; }
    if (d.n) sinNota.push(c);
    set(prefix + c, d.c); set("a_" + c, d.a); set("tareas_" + c, d.t);
    set("dificultades_" + c, d.d); set("asistencias_" + c, d.s); set("r_" + c, d.r);
    [1, 2, 3, 4].forEach(k => {
      const cb = document.getElementById("atenci" + k + "_" + c);
      const mo = document.getElementById("motivo" + k + "_" + c);
      if (!cb || !mo) return;
      const motivo = d.m && d.m[k];
      cb.checked = !!motivo; mo.disabled = !motivo; mo.value = motivo || "";
    });
    llenados++;
  });
  const fuera = Object.keys(DATA).filter(c => !enPSI.includes(c));
  const msg = "Dashboard CCH: " + llenados + " de " + enPSI.length + " alumnos llenados." +
    (sinNota.length ? " Sin calificación en este parcial: " + sinNota.length + "." : "") +
    (sinDatos.length ? " Sin datos: " + sinDatos.join(", ") + "." : "") +
    (fuera.length ? " No están en PSI: " + fuera.join(", ") + "." : "") + " Revisa y presiona Guardar.";
  console.log(msg);
  const bar = document.createElement("div");
  bar.textContent = msg;
  bar.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:99999;background:#198754;color:#fff;padding:10px 16px;font:600 14px Arial;text-align:center;box-shadow:0 4px 12px rgba(0,0,0,.2)";
  bar.onclick = () => bar.remove();
  document.body.appendChild(bar);
})();
`;
  }
};

/* ============================================================
   APLICACIÓN: vistas, sesión, preferencias
   ============================================================ */
const App = {
  init() {
    Prefs.load();
    Session.load();
    App.applyTheme();
    App.applyRows();
    ResponsiveTables.init();

    $("home-link").addEventListener("click", e => { e.preventDefault(); App.route(); });
    $("btn-admin").addEventListener("click", App.openAdmin);
    $("btn-logout").addEventListener("click", App.logout);
    $("sync-status").addEventListener("click", () => ApiQueue.showDetails());
    $("btn-prefs").addEventListener("click", App.openPrefs);
    $("admin-login").addEventListener("submit", App.submitAdminLogin);
    $("student-login").addEventListener("submit", Student.login);
    $("roll-back-courses").addEventListener("click", () => PaseLista.showCourses());
    $("roll-refresh").addEventListener("click", () => PaseLista.refresh());
    PaseLista.initSections();

    if (Prefs.get("remember")) {
      $("login-cuenta").value = Prefs.get("cuenta") || "";
      $("login-remember").checked = true;
    }

    ApiUrl.fromQuery();
    // El panel del examen (en el marco) avisa si la sesión venció
    window.addEventListener("message", e => {
      if (e.origin !== location.origin || !e.data || e.data.cchExam !== "logout") return;
      App.sessionExpired("admin", "Tu sesión de administrador expiró. Vuelve a entrar.");
    });
    ApiQueue.init();
    window.addEventListener("online", () => {
      const keepProjectView = Session.get("admin") && Admin.activeTab === "proyectos"
        && ApiQueue.jobs.some(job => job.action === "saveTeamEval");
      ApiQueue.refreshAfterDrain = !keepProjectView;
      ApiQueue.kick();
      if (!keepProjectView) App.refreshCurrentData();
    });
    window.addEventListener("offline", () => {
      ApiQueue.render();
      App.showOfflineNotice("Sin conexión. Se mostrarán los últimos datos guardados y las escrituras quedarán en cola.");
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      if (navigator.onLine) {
        const keepProjectView = Session.get("admin") && Admin.activeTab === "proyectos"
          && ApiQueue.jobs.some(job => job.action === "saveTeamEval");
        ApiQueue.refreshAfterDrain = !keepProjectView;
        ApiQueue.kick();
        if (!keepProjectView) App.refreshCurrentData();
      } else {
        ApiQueue.render();
      }
    });
    window.setInterval(() => ApiQueue.checkAge(), 15000);

    // Al cruzar el tamaño celular ↔ computadora se redibuja la pestaña del panel
    if (Mobile.query) Mobile.query.addEventListener("change", () => {
      if (Session.get("admin") && Admin.group && !$("view-admin").classList.contains("d-none")) Admin.renderTab();
    });

    window.addEventListener("beforeunload", e => {
      if (Admin.dirty && Admin.dirty.size) { e.preventDefault(); e.returnValue = ""; }
    });

    // Interceptor inteligente de retroceso en Android (Gesto / Botón físico)
    const onBackAction = () => {
      const openModal = document.querySelector(".modal.show");
      if (openModal) {
        const closeBtn = openModal.querySelector(".btn-close, [data-bs-dismiss='modal']");
        if (closeBtn) { closeBtn.click(); return; }
        const inst = bootstrap.Modal.getInstance(openModal);
        if (inst) { inst.hide(); return; }
      }
      if (Admin.dirty && Admin.dirty.size) {
        if (!confirm("Tienes cambios sin guardar. ¿Deseas salir al menú principal?")) return;
      }
      window.location.href = "../index.html";
    };

    document.addEventListener("backbutton", e => {
      e.preventDefault();
      onBackAction();
    }, false);

    try {
      history.pushState({ modulo: "asistencias" }, "");
      window.addEventListener("popstate", () => {
        const openModal = document.querySelector(".modal.show");
        if (openModal) {
          const closeBtn = openModal.querySelector(".btn-close, [data-bs-dismiss='modal']");
          if (closeBtn) { closeBtn.click(); history.pushState({ modulo: "asistencias" }, ""); return; }
        }
        window.location.href = "../index.html";
      });
    } catch (e) {}

    Uploads.init();
    App.route();
    // La limpieza de la caché lee y analiza todo lo guardado; se hace cuando la
    // página ya está en pantalla (Cache.get ya ignora lo caducado).
    const prune = () => Cache.prune();
    if ("requestIdleCallback" in window) window.requestIdleCallback(prune, { timeout: 5000 });
    else window.setTimeout(prune, 2000);
  },

  show(view) {
    ["view-login", "view-student", "view-admin", "view-rollcall"].forEach(id => $(id).classList.toggle("d-none", id !== view));
    if (view === "view-login") App.showOfflineNotice("");
    const logged = !!(Session.get("admin") || Session.get("student"));
    $("btn-logout").classList.toggle("d-none", !logged);
    $("btn-admin").querySelector("span").textContent = Session.get("admin") ? "Panel" : "Admin";
    document.body.classList.toggle("compact", !!Prefs.get("compact"));
  },

  route() {
    if (!ApiUrl.valid(ApiUrl.get())) return App.showSetup();
    if (PaseLista.isRoute()) {
      if (Session.get("admin")) return PaseLista.open();
      document.body.classList.remove("rollcall-only");
      App.show("view-login");
      App.openAdmin();
      App.loadExamLinks();
      return;
    }
    document.body.classList.remove("rollcall-only");
    if (Session.get("admin")) return Admin.open();
    if (Session.get("student")) return Student.open();
    App.show("view-login");
    App.loadExamLinks();
  },

  showOfflineNotice(message, savedAt = null) {
    const notice = $("offline-notice");
    if (!notice) return;
    if (!message) {
      notice.textContent = "";
      notice.classList.add("d-none");
      return;
    }
    const updated = savedAt ? ` Última copia: ${new Date(savedAt).toLocaleString("es-MX")}.` : "";
    notice.textContent = message + updated;
    notice.classList.remove("d-none");
  },

  async refreshCurrentData() {
    if (!navigator.onLine) return;
    if (PaseLista.isRoute()) return PaseLista.refreshSelectedGroup();
    if (Session.get("admin")) {
      if (Admin.activeTab === "proyectos" && ApiQueue.jobs.some(job => job.action === "saveTeamEval")) return;
      if (Admin.boot) await Admin.loadGroup();
      else await Admin.loadBoot();
    } else if (Session.get("student")) {
      await Student.load();
    }
  },

  /** Inicio: solo se muestran los exámenes que tienen algún parcial abierto. */
  async loadExamLinks() {
    const box = $("exam-links");
    if (!box) return;
    const status = $("exam-links-status");
    const showStatus = (kind, message, retry = false) => {
      if (!status) return;
      const content = [h("span", { text: message })];
      if (retry) content.push(h("button", {
        class: "btn btn-sm btn-outline-danger ms-2",
        type: "button",
        onclick: () => App.loadExamLinks()
      }, "Reintentar"));
      status.replaceChildren(h("div", { class: `alert alert-${kind} py-2 small mb-0 d-flex flex-wrap align-items-center` }, ...content));
      status.classList.remove("d-none");
    };
    try {
      const r = await Api.call("examLinks");
      if (r.installed === false) {
        box.classList.add("d-none");
        showStatus("warning", "El módulo de exámenes no está instalado en Apps Script. Actualiza la implementación del servidor.");
        return;
      }
      if (!Array.isArray(r.exams)) throw new Error("La respuesta del servidor no contiene la lista de exámenes.");
      const open = new Set((r.exams || []).map(x => x.id));
      box.querySelectorAll("[data-exam]").forEach(el => el.classList.toggle("d-none", !open.has(el.dataset.exam)));
      box.classList.toggle("d-none", !open.size);
      if (status) {
        status.classList.add("d-none");
        status.replaceChildren();
      }
      if (!open.size) showStatus("secondary", "No hay exámenes abiertos en este momento.");
    } catch (e) {
      box.classList.add("d-none");
      showStatus("danger", `No se pudieron consultar los exámenes: ${e.message}`, true);
    }
  },

  /** Pide y prueba la URL en Android; en web usa CONFIG.API_URL si está definida. */
  showSetup(onDone) {
    const input = h("input", { class: "form-control mono", id: "setup-url", type: "url", placeholder: "https://script.google.com/macros/s/…/exec", value: ApiUrl.get(), autocomplete: "off" });
    const out = h("div", { class: "small mt-2" });
    const btn = h("button", { class: "btn btn-primary", type: "submit" }, icon("plug", "me-1"), "Probar y guardar");
    const form = h("form", {
      onsubmit: async e => {
        e.preventDefault();
        const url = input.value.trim();
        if (!ApiUrl.valid(url)) { out.replaceChildren(h("span", { class: "text-danger", text: "La dirección debe ser la del Web App: https://script.google.com/macros/s/…/exec" })); return; }
        const previous = ApiUrl.get();
        if (!ApiUrl.set(url)) {
          out.replaceChildren(h("span", { class: "text-danger", text: "No se pudo guardar la dirección en este dispositivo. Revisa el almacenamiento disponible e inténtalo de nuevo." }));
          return;
        }
        try {
          const r = await UI.busy(btn, () => Api.call("ping"));
          UI.toast("success", `Conectado: ${r.message} (v${r.version})`);
          bootstrap.Modal.getOrCreateInstance($("modal-generic")).hide();
          if (onDone) onDone(); else App.route();
        } catch (error) {
          const restored = previous ? ApiUrl.set(previous) : ApiUrl.set("");
          const restoreWarning = restored ? "" : " No se pudo restaurar la configuración anterior; vuelve a guardar la dirección.";
          out.replaceChildren(h("span", { class: "text-danger", text: `No respondió: ${error.message}. Revisa que la implementación sea «Cualquier usuario».${restoreWarning}` }));
        }
      }
    },
      h("p", { class: "small", text: "Es la dirección que te da Apps Script en Implementar → Gestionar implementaciones (termina en /exec)." }),
      h("label", { class: "form-label", for: "setup-url", text: "URL del Web App" }), input, out,
      h("div", { class: "d-flex justify-content-end mt-3" }, btn),
      h("p", { class: "small text-body-secondary mt-3 mb-0" },
        ES_APK
          ? "Se guarda en este teléfono y no se volverá a pedir al reabrir el APK. Si cambia, puedes corregirla en Admin → Mantenimiento."
          : "Configura la URL permanente en ", h("code", { text: "API_URL" }), " al inicio de script.js."));
    App.show("view-login");
    UI.modal({ title: [icon("plug", "me-2"), "Conectar con el servidor"], body: form });
    setTimeout(() => input.focus(), 300);
  },

  openAdmin() {
    if (Session.get("admin")) return App.route();
    $("admin-error").classList.add("d-none");
    bootstrap.Modal.getOrCreateInstance($("modal-admin")).show();
  },

  async submitAdminLogin(event) {
    event.preventDefault();
    const errorBox = $("admin-error");
    errorBox.classList.add("d-none");
    let migratedAlertStatuses = 0;
    try {
      await UI.busy($("admin-login-submit"), async () => {
        const password = $("admin-password").value;
        if (!password) throw new Error("Escribe la contraseña de administrador.");
        const result = await Api.call("adminLogin", { password });
        Session.set("admin", result.token);
        Session.set("factory", !!result.factoryPassword);
        migratedAlertStatuses = Number(result.migratedAlertStatuses) || 0;
      });
      $("admin-password").value = "";
      bootstrap.Modal.getOrCreateInstance($("modal-admin")).hide();
      if (migratedAlertStatuses) {
        Cache.clear("boot");
        Cache.clear("g:");
        Cache.clear("p:");
      }
      App.route();
      if (migratedAlertStatuses) UI.toast("success", `${migratedAlertStatuses} estatus “Alerta” migrados a “MR”.`);
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.classList.remove("d-none");
    }
  },

  async logout() {
    if (Uploads.active) return UI.toast("warning", "Se está subiendo un PDF. Espera a que termine o cancélalo antes de salir.");
    Uploads.close();
    await ApiQueue.init();
    if (ApiQueue.jobs.length) {
      UI.toast("warning", "Hay solicitudes guardándose o esperando conexión. Espera a que se sincronicen antes de cerrar sesión.");
      return;
    }
    if (Admin.dirty && Admin.dirty.size && !(await UI.confirm("Tienes calificaciones sin guardar. ¿Salir de todos modos?", { okText: "Salir", danger: true }))) return;
    const tokens = [Session.get("admin"), (Session.get("student") || {}).token].filter(Boolean);
    tokens.forEach(token => Api.call("logout", { token }).catch(() => {}));
    Session.clear();
    Cache.clear();
    Admin.reset();
    Student.data = null;
    App.route();
    UI.toast("info", "Sesión cerrada.");
  },

  sessionExpired(auth, message) {
    Session.clear(auth === "admin" ? "admin" : "student");
    // Sin sesión no deben quedar datos de alumnos guardados en el equipo
    if (auth === "admin") { Cache.epoch++; Cache.clear(); }
    UI.toast("warning", message);
    App.route();
  },

  /** Alto de las tablas: N filas visibles antes del scroll (0 = sin límite). */
  applyRows() {
    const n = Number(Prefs.get("rows"));
    document.documentElement.style.setProperty("--rows", String(n > 0 ? n : 60));
    document.documentElement.classList.toggle("rows-all", !(n > 0));
  },

  applyTheme() {
    const pref = Prefs.get("theme");
    const dark = pref === "dark" || (pref === "auto" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.setAttribute("data-bs-theme", dark ? "dark" : "light");
  },

  openPrefs() {
    const sw = (key, label, help) => h("div", { class: "form-check form-switch mb-3" },
      h("input", {
        class: "form-check-input", type: "checkbox", id: `pref-${key}`, checked: !!Prefs.get(key),
        onchange: e => {
          Prefs.set(key, e.target.checked);
          if (key === "remember" && !e.target.checked) Prefs.set("cuenta", "");
          if (key === "cache" && !e.target.checked) Cache.clear();
          document.body.classList.toggle("compact", !!Prefs.get("compact"));
        }
      }),
      h("label", { class: "form-check-label", for: `pref-${key}`, text: label }),
      help ? h("div", { class: "form-text", text: help }) : null
    );

    const theme = h("select", { class: "form-select", id: "pref-theme", onchange: e => { Prefs.set("theme", e.target.value); App.applyTheme(); } },
      [["auto", "Automático (sistema)"], ["light", "Claro"], ["dark", "Oscuro"]].map(([v, t]) => h("option", { value: v, selected: Prefs.get("theme") === v, text: t })));

    const rowsSel = h("select", { class: "form-select", id: "pref-rows", onchange: e => { Prefs.set("rows", Number(e.target.value)); App.applyRows(); } },
      [[15, "15"], [30, "30"], [60, "60 (recomendado)"], [100, "100"], [0, "Todos (sin scroll interno)"]].map(([v, t]) => h("option", { value: v, selected: Number(Prefs.get("rows")) === v, text: t })));

    $("prefs-body").replaceChildren(
      h("div", { class: "mb-3" }, h("label", { class: "form-label", for: "pref-theme", text: "Tema" }), theme),
      h("div", { class: "mb-3" }, h("label", { class: "form-label", for: "pref-rows", text: "Alumnos visibles por tabla" }), rowsSel),
      sw("compact", "Tablas compactas"),
      sw("remember", "Recordar mi número de cuenta", "Útil en tu celular; no lo actives en computadoras compartidas."),
      sw("cache", "Guardar datos para consulta sin conexión", "Conserva datos administrativos y del alumno en este dispositivo. Se borran al cerrar sesión; desactívalo en equipos compartidos."),
      h("button", {
        class: "btn btn-sm btn-outline-danger", type: "button",
        onclick: () => { Prefs.reset(); App.applyTheme(); App.applyRows(); App.openPrefs(); UI.toast("info", "Preferencias restablecidas."); }
      }, icon("arrow-counterclockwise"), " Restablecer")
    );
    bootstrap.Modal.getOrCreateInstance($("modal-prefs")).show();
  }
};

/* ============================================================
   SUBIDA DE PDF DEL ALUMNO
   Misma conexión de siempre (beginEvidenceUpload → uploadEvidenceChunk),
   pensada para celular y redes que se cortan:
     · cada bloque se reintenta; nunca se empieza de cero por una falla de red
     · si la página se cierra, se continúa al elegir el mismo archivo
     · solo se da por enviado cuando el servidor confirma el archivo completo
   ============================================================ */
const Uploads = {
  KEY: "cch.upload",                         // solo el avance; nunca el archivo ni el token
  TTL_MS: 23 * 60 * 60 * 1000,               // el servidor conserva la carga 24 h
  WAITS_MS: [1500, 3000, 6000, 12000, 20000, 30000, 30000],
  // Fallas pasajeras de Drive o de la red: se repite el mismo bloque
  TEMPORARY: /Drive no confirmó|Drive no pudo|avance de la carga|quedó incompleta|Servidor ocupado|lock|Service invoked too many/i,
  active: null,                              // { file, meta, label, total, sent, controller, cancelled }
  last: null,                                // para «Reintentar»
  wake: null,

  saved() {
    try {
      const r = JSON.parse(localStorage.getItem(Uploads.KEY) || "null");
      return r && Date.now() - r.t < Uploads.TTL_MS ? r : null;
    } catch (e) { return null; }
  },
  save(record) {
    try { record ? localStorage.setItem(Uploads.KEY, JSON.stringify(record)) : localStorage.removeItem(Uploads.KEY); }
    catch (e) { /* sin almacenamiento: solo se pierde la opción de continuar tras cerrar */ }
  },
  slotOf(meta) {
    return meta.purpose === "project" ? `p|${meta.teamId}|${meta.projectId}` : `x|${meta.idCurso}|${Fmt.normalize(meta.titulo).replace(/\s+/g, " ").trim()}`;
  },

  async bytes(blob) {
    try {
      const buffer = await new Response(blob).arrayBuffer();
      if (buffer.byteLength !== blob.size) throw new Error("incompleto");
      return new Uint8Array(buffer);
    } catch (e) {
      throw new Error("Tu dispositivo no pudo leer el PDF completo. Si está en la nube, descárgalo primero al teléfono y vuelve a elegirlo.");
    }
  },
  base64(bytes) {
    let text = "";
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
    return btoa(text);
  },
  async digest(bytes) {
    if (!window.crypto || !crypto.subtle) return "";
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return Array.from(hash.slice(0, 12), b => b.toString(16).padStart(2, "0")).join("");
  },

  /** Revisa el archivo antes de gastar datos. Devuelve el nombre con .pdf (Android a veces lo quita). */
  async check(file) {
    const max = (Student.data.maxFileMb || 100) * 1024 * 1024;
    if (!file.size) throw new Error("El archivo está vacío. Vuelve a descargarlo y elígelo de nuevo.");
    if (file.size > max) throw new Error(`El PDF pesa ${Student.fileSizeText(file.size)} y el máximo es ${Math.round(max / 1024 / 1024)} MB.`);
    const text = async (a, b) => String.fromCharCode.apply(null, await Uploads.bytes(file.slice(a, b)));
    if (!(await text(0, 1024)).includes("%PDF-")) throw new Error("El archivo no es un PDF. Conviértelo a PDF y vuelve a elegirlo.");
    // Todo PDF termina con %%EOF: si falta, el archivo ya venía cortado
    if (!(await text(Math.max(0, file.size - 4096), file.size)).includes("%%EOF")) {
      throw new Error("El PDF está incompleto desde tu dispositivo (le falta el final). Ábrelo para revisarlo, vuelve a descargarlo y elígelo de nuevo.");
    }
    return /\.pdf$/i.test(file.name) ? file.name : `${file.name || "evidencia"}.pdf`;
  },

  async start(file, meta, label) {
    if (Uploads.active) throw new Error("Ya se está subiendo un PDF. Espera a que termine.");
    const up = Uploads.active = Uploads.last = { file, meta, label, total: file.size, sent: 0, controller: null, cancelled: false };
    Uploads.keepAwake();
    Uploads.paint("Revisando el PDF…");
    try {
      await Uploads.run(up);
      Uploads.paint("Comprobando que quedó registrado…");
      const registered = await Uploads.confirm(up);
      Uploads.active = null;
      Uploads.last = null;
      Uploads.finish(registered);
      return registered;
    } catch (error) {
      Uploads.active = null;
      if (up.cancelled) { Uploads.close(); return false; }
      Uploads.fail(up, error);
      error.shown = true;
      throw error;
    } finally {
      Uploads.releaseWake();
    }
  },

  async run(up) {
    const { file, meta } = up;
    const name = await Uploads.check(file);
    const slot = Uploads.slotOf(meta);
    let record = Uploads.saved();
    if (record && !(await Uploads.sameFile(record, file, slot))) {
      Uploads.release(record.uploadId);
      record = null;
    }
    if (!record) {
      Uploads.paint("Conectando con el servidor…");
      const started = await Api.call("beginEvidenceUpload", Object.assign({}, meta, { name, size: file.size }), "student");
      if (!started.uploadId || !Number.isSafeInteger(started.chunkSize) || started.chunkSize <= 0) {
        throw new Error("El servidor devolvió datos de carga inválidos. Actualiza la página e inténtalo de nuevo.");
      }
      record = { uploadId: started.uploadId, chunkSize: started.chunkSize, size: file.size, slot, meta, label: up.label, hashes: [], t: Date.now() };
      Uploads.save(record);
    }
    const size = record.chunkSize;
    const total = Math.ceil(file.size / size);
    const read = async i => {
      const bytes = await Uploads.bytes(file.slice(i * size, Math.min((i + 1) * size, file.size)));
      return { data: Uploads.base64(bytes), hash: await Uploads.digest(bytes) };
    };
    // Si ya se confirmaron todos pero faltó la última respuesta, se repite el último bloque
    let index = Math.min(record.hashes.length, total - 1);
    up.sent = index * size;
    let block = read(index);
    for (; index < total; index++) {
      const { data, hash } = await block;
      // El siguiente bloque se prepara mientras este viaja
      if (index + 1 < total) { block = read(index + 1); block.catch(() => {}); }
      const result = await Uploads.sendBlock(up, record, index, total, data);
      record.hashes[index] = hash;
      record.t = Date.now();
      Uploads.save(record);
      up.sent = Math.min((index + 1) * size, file.size);
      if (result.complete) {
        Uploads.save(null);
        up.sent = file.size;
        return;
      }
      if (index + 1 === total || (result.nextChunk !== undefined && result.nextChunk !== index + 1)) {
        throw new Error("El servidor no confirmó el archivo completo.");
      }
    }
  },

  /** Envía un bloque y lo repite hasta que el servidor lo confirma. */
  async sendBlock(up, record, index, total, data) {
    const step = total > 1 ? `Parte ${index + 1} de ${total}` : "Enviando";
    for (let attempt = 0; ; attempt++) {
      if (up.cancelled) throw new Error("Carga cancelada.");
      if (navigator.onLine === false || document.hidden) await Uploads.waitReady(up);
      Uploads.paint(attempt ? `${step} · reintento ${attempt}` : step, true);
      up.controller = new AbortController();
      try {
        return await Api.uploadChunk({ uploadId: record.uploadId, chunkIndex: index, data }, up.controller);
      } catch (error) {
        if (up.cancelled) throw error;
        const temporary = error.code === "NETWORK" || (error.code !== "AUTH" && Uploads.TEMPORARY.test(error.message));
        if (!temporary) {
          // Con la sesión vencida la carga sigue viva: se continúa al volver a entrar
          if (error.code !== "AUTH") { Uploads.release(record.uploadId); Uploads.save(null); }
          throw error;
        }
        // Un corte por apagar la pantalla o quedarse sin internet no gasta intentos
        if (navigator.onLine === false || document.hidden) { attempt--; continue; }
        if (attempt >= Uploads.WAITS_MS.length) {
          const failure = new Error("La conexión falló varias veces. Lo que ya subió está guardado: busca mejor señal y toca «Reintentar».");
          failure.code = "NETWORK";
          throw failure;
        }
        Uploads.paint(`Conexión inestable; se reintenta en ${Math.round(Uploads.WAITS_MS[attempt] / 1000)} s`);
        await Uploads.pause(Uploads.WAITS_MS[attempt]);
      } finally {
        up.controller = null;
      }
    }
  },

  /** Espera, pero despierta antes si vuelve la señal o la página. */
  pause(ms) {
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); window.removeEventListener("online", done); resolve(); };
      const timer = setTimeout(done, ms);
      window.addEventListener("online", done);
    });
  },
  async waitReady(up) {
    while (!up.cancelled && (navigator.onLine === false || document.hidden)) {
      Uploads.paint(navigator.onLine === false ? "Sin internet. Continuará solo cuando vuelva la señal" : "En pausa. Continuará al volver a esta página");
      await new Promise(resolve => {
        const done = () => { clearTimeout(timer); window.removeEventListener("online", done); document.removeEventListener("visibilitychange", done); resolve(); };
        const timer = setTimeout(done, 5000);
        window.addEventListener("online", done);
        document.addEventListener("visibilitychange", done);
      });
    }
  },

  /** Para continuar, cada parte ya subida debe ser idéntica a la del archivo elegido. */
  async sameFile(record, file, slot) {
    if (record.slot !== slot || record.size !== file.size || !record.chunkSize) return false;
    if (record.hashes.length) Uploads.paint("Comprobando lo que ya se había subido…");
    for (let i = 0; i < record.hashes.length; i++) {
      const bytes = await Uploads.bytes(file.slice(i * record.chunkSize, Math.min((i + 1) * record.chunkSize, file.size)));
      if (!record.hashes[i] || record.hashes[i] !== await Uploads.digest(bytes)) return false;
    }
    return true;
  },

  /** Vuelve a leer los datos del alumno y busca la evidencia ya registrada. */
  async confirm(up) {
    try {
      const data = await Api.call("studentData", {}, "student");
      Student.data = data;
      const m = up.meta;
      const key = text => Fmt.normalize(text).replace(/\s+/g, " ").trim();
      return m.purpose === "project"
        ? data.courses.some(c => c.projects.some(p => p.id === m.projectId && p.team && p.team.evidence))
        : data.evidences.some(e => e.idCurso === m.idCurso && key(e.titulo) === key(m.titulo));
    } catch (e) { return null; }           // completo en el servidor; solo faltó volver a leer
  },

  release(uploadId) {
    Api.call("cancelEvidenceUpload", { uploadId }, "student")
      .catch(error => console.error("No se pudo liberar la carga de evidencia incompleta.", error));
  },
  cancel() {
    const record = Uploads.saved();
    if (Uploads.active) {
      Uploads.active.cancelled = true;
      if (Uploads.active.controller) Uploads.active.controller.abort();
    }
    if (record) Uploads.release(record.uploadId);
    Uploads.save(null);
    Uploads.last = null;
    Uploads.close();
  },

  async keepAwake() {
    try { if (navigator.wakeLock && !document.hidden) Uploads.wake = await navigator.wakeLock.request("screen"); } catch (e) { /* opcional */ }
  },
  releaseWake() {
    if (Uploads.wake) Uploads.wake.release().catch(() => {});
    Uploads.wake = null;
  },

  /* ---- Aviso fijo: sigue visible aunque el alumno cambie de pestaña ---- */
  dock(kind, iconName, title, text, { bar = null, moving = false, actions = [] } = {}) {
    let box = $("upload-dock");
    if (!box) { box = h("aside", { id: "upload-dock", "aria-label": "Subida de PDF" }); document.body.append(box); }
    box.className = `upload-dock is-${kind}${moving ? " is-uploading" : ""}`;
    box.replaceChildren(...kids(
      h("div", { class: "upload-dock-head" }, icon(iconName), h("strong", { text: title })),
      bar === null ? null : h("div", { class: "progress", role: "progressbar", "aria-label": "Progreso de carga", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(bar) },
        h("div", { class: "progress-bar", style: { width: `${Math.max(bar, moving ? 6 : 0)}%` } })),
      h("div", { class: "upload-dock-text", role: kind === "error" ? "alert" : "status", text }),
      actions.length ? h("div", { class: "upload-dock-actions" }, actions) : null));
  },
  close() { const box = $("upload-dock"); if (box) box.remove(); },
  paint(status, moving = false) {
    const up = Uploads.active;
    if (!up || up.cancelled) return;
    const percent = Math.min(100, Math.floor(up.sent / up.total * 100));
    Uploads.dock("info", "cloud-arrow-up-fill", `Subiendo «${up.label}»`,
      `${status}\n${percent}% · ${up.sent ? Student.fileSizeText(up.sent) : "0 KB"} de ${Student.fileSizeText(up.total)} confirmados. No cierres esta página.`,
      { bar: percent, moving: moving || !up.sent, actions: [h("button", { class: "btn btn-sm btn-outline-secondary", type: "button", onclick: Uploads.cancel }, icon("x-lg", "me-1"), "Cancelar")] });
  },
  finish(registered) {
    const close = h("button", { class: "btn btn-sm btn-success", type: "button", onclick: Uploads.close }, icon("check-lg", "me-1"), "Entendido");
    if (registered === false) {
      Uploads.dock("error", "exclamation-triangle-fill", "Revisa tu evidencia", "El servidor recibió el PDF completo, pero no aparece en tu lista. Actualiza la página; si sigue sin aparecer, avisa a tu profesor.", { actions: [close] });
    } else {
      Uploads.dock("ok", "check-circle-fill", "PDF enviado completo", "El servidor confirmó todas las partes. Tu profesor lo revisará.", { bar: 100, actions: [close] });
    }
  },
  fail(up, error) {
    Uploads.dock("error", "exclamation-triangle-fill", "Tu PDF no se envió", error.message, {
      bar: up.sent ? Math.floor(up.sent / up.total * 100) : null,
      actions: [
        error.code === "NETWORK" ? h("button", { class: "btn btn-sm btn-primary", type: "button", onclick: () => Uploads.resume(up.file, up.meta, up.label) }, icon("arrow-clockwise", "me-1"), "Reintentar") : null,
        h("button", { class: "btn btn-sm btn-outline-secondary", type: "button", onclick: error.code === "NETWORK" ? Uploads.cancel : Uploads.close }, error.code === "NETWORK" ? "Cancelar" : "Cerrar")
      ].filter(Boolean)
    });
  },
  resume(file, meta, label) {
    return Uploads.start(file, meta, label).then(Student.afterUpload, () => { /* el aviso ya se mostró */ });
  },
  /** Al volver a entrar: ofrece terminar la carga que quedó a medias. */
  offerResume() {
    const record = Uploads.saved();
    if (!record || Uploads.active || $("upload-dock")) return;
    const input = h("input", { type: "file", class: "d-none", accept: "application/pdf,.pdf", "aria-label": "Elegir el mismo PDF" });
    input.addEventListener("change", () => { if (input.files[0]) Uploads.resume(input.files[0], record.meta, record.label); });
    Uploads.dock("error", "exclamation-triangle-fill", "Un PDF quedó a medias", `«${record.label}» no terminó de subir. Elige el mismo archivo y continuará donde se quedó.`, {
      bar: Math.floor(Math.min(record.hashes.length * record.chunkSize, record.size) / record.size * 100),
      actions: [input, h("button", { class: "btn btn-sm btn-primary", type: "button", onclick: () => input.click() }, icon("file-earmark-pdf", "me-1"), "Elegir y continuar"),
        h("button", { class: "btn btn-sm btn-outline-secondary", type: "button", onclick: Uploads.cancel }, "Descartar")]
    });
  },
  init() {
    window.addEventListener("beforeunload", e => { if (Uploads.active) { e.preventDefault(); e.returnValue = ""; } });
    // Sin señal no tiene caso esperar el bloque en curso: se corta y se repite al volver
    window.addEventListener("offline", () => { if (Uploads.active && Uploads.active.controller) Uploads.active.controller.abort(); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden && Uploads.active) Uploads.keepAwake(); });
  }
};

/* ============================================================
   VISTA DEL ALUMNO
   ============================================================ */
const Student = {
  data: null,
  courseIndex: 0,

  async login(event) {
    event.preventDefault();
    const cuenta = $("login-cuenta").value.replace(/\D/g, "");
    const errorBox = $("login-error");
    errorBox.classList.add("d-none");

    if (!cuenta) {
      errorBox.textContent = "Escribe tu número de cuenta.";
      errorBox.classList.remove("d-none");
      return;
    }

    try {
      await UI.busy($("login-submit"), async () => {
        const result = await Api.call("studentLogin", { cuenta });
        Session.set("student", { token: result.token, cuenta: result.cuenta });
      });
      const remember = $("login-remember").checked;
      Prefs.set("remember", remember);
      Prefs.set("cuenta", remember ? cuenta : "");
      Student.open();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.classList.remove("d-none");
    }
  },

  async open() {
    App.show("view-student");
    $("stu-refresh").onclick = () => Student.load();
    $("stu-links").onclick = () => Student.openLinks();
    $("stu-tabs").onclick = e => {
      const btn = e.target.closest("[data-tab]");
      if (!btn) return;
      Prefs.set("stuTab", btn.dataset.tab);
      Student.render();
    };
    if (!Student.data) await Student.load();
    else Student.render();
  },

  async load() {
    const student = Session.get("student") || {};
    const cached = student.cuenta ? Cache.get(`s:${student.cuenta}`) : null;
    if (cached) {
      Student.data = cached.d;
      Student.courseIndex = Math.min(Student.courseIndex, Math.max(Student.data.courses.length - 1, 0));
      Student.render();
      if (!navigator.onLine) {
        App.showOfflineNotice("Sin conexión. Mostrando tus últimos datos guardados.", cached.t);
        return;
      }
    } else if (!navigator.onLine) {
      $("stu-content").replaceChildren(UI.empty("wifi-off", "No hay conexión ni datos guardados para esta cuenta. Conéctate una vez para habilitar la consulta sin conexión."));
      App.showOfflineNotice("Sin conexión y sin una copia local de esta cuenta.");
      return;
    } else {
      UI.loading($("stu-content"), "Cargando tu información…");
    }
    try {
      const fresh = await Api.call("studentData", {}, "student");
      if (student.cuenta) Cache.set(`s:${student.cuenta}`, fresh);
      Student.data = fresh;
      Student.courseIndex = Math.min(Student.courseIndex, Math.max(Student.data.courses.length - 1, 0));
      Student.render();
      App.showOfflineNotice("");
      Uploads.offerResume();
    } catch (error) {
      if (error.code === "AUTH") return;
      if (cached) {
        Student.data = cached.d;
        Student.render();
        App.showOfflineNotice(`No se pudo actualizar. Mostrando los datos guardados. ${error.message}`, cached.t);
      } else {
        $("stu-content").replaceChildren(UI.empty("wifi-off", error.message));
      }
    }
  },

  render() {
    const data = Student.data;
    if (!data) return;
    const tab = Prefs.get("stuTab");

    $("stu-name").textContent = data.student.nombre || "Alumno";
    $("stu-links-count").textContent = (data.links || []).length || "";
    $("stu-cuenta").textContent = data.student.cuenta;
    $("stu-groups").textContent = data.courses.length ? ` · Grupo: ${data.courses.map(c => c.label).join(", ")}` : "";
    $("stu-tabs").querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("active", b.dataset.tab === (tab === "evidencias" ? "evidencias" : "avance")));

    // Pastillas de grupos (solo si hay más de uno)
    const pills = $("stu-courses");
    pills.replaceChildren(...data.courses.map((c, i) => h("button", {
      class: `nav-link ${i === Student.courseIndex ? "active" : ""}`, type: "button",
      onclick: () => { Student.courseIndex = i; Student.render(); }
    }, c.label)));
    pills.classList.toggle("d-none", data.courses.length < 2 || tab === "evidencias");

    const content = $("stu-content");
    UI.disposePopovers(document.body);

    if (!data.courses.length && tab !== "evidencias") {
      content.replaceChildren(UI.empty("inbox", "No estás inscrito en ningún grupo activo. Si crees que es un error, avisa a tu profesor."));
      return;
    }

    const course = data.courses[Student.courseIndex];
    const view = tab === "evidencias" ? () => Student.renderEvidence() : () => Student.renderOverview(course);

    content.replaceChildren(view());
  },

  openLinks() {
    const links = (Student.data && Student.data.links) || [];
    UI.modal({
      title: [icon("link-45deg", "me-2"), "Enlaces"],
      body: links.length
        ? h("div", { class: "list-group" }, links.map(l => h("a", { class: "list-group-item list-group-item-action d-flex justify-content-between align-items-center", href: l.url, target: "_blank", rel: "noopener noreferrer" },
            h("span", { text: l.titulo }), icon("box-arrow-up-right", "text-body-secondary"))))
        : UI.empty("link", "Tu profesor aún no agrega enlaces.")
    });
  },

  /** Una sola tarjeta por curso: asistencia, calificaciones y equipos. */
  renderOverview(course) {
    const section = (title, iconName, ...children) => h("section", { class: "overview-section" },
      h("h2", { class: "overview-title" }, icon(iconName, "me-2"), title), ...children);
    const teams = h("details", { class: "overview-section overview-collapsible" },
      h("summary", { class: "overview-title" }, icon("people", "me-2"), "Equipos", icon("chevron-down", "overview-chevron")),
      Student.renderTeams(course));
    return h("div", { class: "card card-soft overview-card" },
      h("div", { class: "card-header overview-header" },
        h("div", { class: "fw-semibold", text: course.label }),
        h("div", { class: "small opacity-75", text: `Ciclo ${course.ciclo}` })),
      h("div", { class: "card-body" },
        section("Mis asistencias", "calendar-check", Student.renderAttendance(course)),
        section("Calificaciones", "bar-chart", Student.renderGrades(course)),
        teams));
  },

  renderAttendance(course) {
    const att = course.attendance;
    if (!att || !att.dates.length) return h("p", { class: "text-body-secondary small mb-0", text: "Aún no hay registro de asistencia." });

    const c = att.counts;
    const pct = Parts.pct(c);
    const stats = h("div", { class: "d-flex flex-wrap gap-2 mb-3" },
      h("span", { class: "stat" }, h("span", { class: "st-dot st-asistencia", text: "✓" }), h("b", { text: c.asistencia })),
      h("span", { class: "stat" }, h("span", { class: "st-dot st-falta", text: "✗" }), h("b", { text: c.falta })),
      h("span", { class: "stat" }, h("span", { class: "st-dot st-justificante", text: "J" }), h("b", { text: c.justificante })),
      pct !== null ? h("span", { class: "stat" }, h("b", { text: `${pct}%` }), " asistencia") : null);

    const warn = c.falta > CONFIG.FALTAS_UMBRAL
      ? h("div", { class: "alert alert-danger py-2 small" }, icon("exclamation-triangle", "me-1"), `${c.falta} faltas`)
      : null;

    return h("div", {}, stats, warn, Parts.attendanceStrip(Student.data.student.cuenta, att.dates, c.falta), h("div", { class: "mt-2" }, Parts.legend()));
  },

  renderGrades(course) {
    const comps = course.components;
    if (!comps.length) {
      if (course.legacy.length) {
        return h("table", { class: "table table-sm mb-0" }, h("tbody", {},
          course.legacy.map(x => h("tr", {}, h("th", { text: x.label }), h("td", { class: "text-end", text: x.value || "—" })))));
      }
      return h("p", { class: "text-body-secondary small mb-0", text: "Tu profesor aún no publica la forma de evaluación." });
    }
    const typeHint = { asistencia: "según tu asistencia", proyectos: "según tu equipo", examen: "examen en línea" };
    const rows = comps.map(comp => {
      const item = course.items[comp.id] || { score10: null, bonus: 0 };
      const rawText = isGradeInputComponent(comp) && comp.maximo !== 10 && item.raw !== null ? `${Fmt.num(item.raw)} / ${comp.maximo}` : "";
      return h("tr", { dataset: { teamId: t.id } },
        h("td", { class: "text-start" }, h("div", { class: "fw-semibold", text: comp.nombre }),
          typeHint[comp.tipo] ? h("div", { class: "small text-body-secondary", text: typeHint[comp.tipo] }) : null,
          rawText ? h("div", { class: "small text-body-secondary", text: rawText }) : null),
        h("td", { class: "text-body-secondary", text: isExtraCreditComponent(comp) ? "Puntos sobre final" : `${Fmt.num(comp.ponderacion)}%` }),
        h("td", {}, Parts.gradeWithBonus(item, comp)));
    });
    const hasBonus = comps.some(c => course.items[c.id] && course.items[c.id].bonus > 0);
    return h("div", {},
      h("div", { class: "table-wrap auto-h" }, h("table", { class: "table table-cch table-hover mb-0" },
        h("thead", {}, h("tr", {}, h("th", { class: "text-start", text: "Componente" }), h("th", { text: "Peso" }), h("th", { text: "Calificación" }))),
        h("tbody", {}, rows))),
      hasBonus ? h("p", { class: "small text-body-secondary mt-2 mb-0" }, icon("info-circle", "me-1"), "Toca la etiqueta ", h("span", { class: "bonus-tag" }, icon("stars"), "+"), " para ver tus puntos extracurriculares.") : null);
  },

  renderTeams(course) {
    if (!course.projects.length) return h("p", { class: "text-body-secondary small mb-0", text: "No hay proyectos en equipo por ahora." });

    return h("div", { class: "row g-3" }, course.projects.map(project => {
      let body;
      if (project.team) {
        const t = project.team;
        body = h("div", {},
          h("div", { class: "d-flex justify-content-between align-items-start mb-2" },
            h("div", {},
              h("div", { class: "small text-body-secondary", text: "Tu equipo" }),
              h("div", { class: "fw-semibold", text: t.nombre }),
              h("div", { class: "small text-body-secondary", text: `Número ${t.numero} · asignado por orden de registro` })),
            t.calificacion !== null
              ? h("span", { class: `badge fs-6 ${t.calificacion < CONFIG.RISK_THRESHOLD ? "text-bg-danger" : "text-bg-success"}`, text: Fmt.grade(t.calificacion) })
              : h("span", { class: "badge text-bg-secondary", text: "Por calificar" })),
          h("ul", { class: "list-unstyled small mb-2" }, t.members.map(m => h("li", {}, icon("person", "me-1"), h("span", { class: "mono me-1", text: m.cuenta }), m.nombre))),
          t.stars ? h("div", { class: "border-top pt-2" }, project.rubros.map(r => h("div", { class: "rubric-row small" }, h("span", { text: r }), Parts.starsReadonly(t.stars[r] || 0)))) : null,
          t.evidence
            ? h("div", { class: "border-top pt-2 mt-2", role: "status" },
              h("div", { class: "d-flex align-items-center gap-2 text-success small fw-semibold" }, icon("check-circle-fill"), "PDF cargado"),
              h("div", { class: "small text-body-secondary text-break mt-1" }, icon("file-earmark-pdf", "me-1"), t.evidence.archivo || "Documento PDF"))
            : Student.projectEvidenceForm(project, course, t),
          h("div", { class: "form-text mt-2" }, icon("lock", "me-1"), "Equipo registrado. Solo tu profesor puede modificarlo."),
        );
      } else if (project.abierto) {
        body = Student.teamForm(project, course);
      } else {
        body = h("p", { class: "text-body-secondary small mb-0" }, icon("lock", "me-1"), "El registro está cerrado. Si no tienes equipo, habla con tu profesor.");
      }

      return h("div", { class: "col-12 col-lg-6" }, h("div", { class: "mini-card student-team-card h-100 p-3" }, h("div", {},
        h("h3", { class: "h6 mb-1", text: project.nombre }),
        h("div", { class: "mb-3" }, project.rubros.map(r => h("span", { class: "chip", text: r }))),
        body)));
    }));
  },

  createPdfPicker(id) {
    const file = h("input", { class: "form-control student-pdf-input", type: "file", id, accept: "application/pdf,.pdf", required: true });
    const details = h("div", { class: "form-text student-file-details", role: "status", text: "Selecciona un archivo PDF desde tu dispositivo." });
    file.addEventListener("change", () => {
      const selected = file.files && file.files[0];
      details.textContent = selected ? `${selected.name} · ${Student.fileSizeText(selected.size)}` : "Selecciona un archivo PDF desde tu dispositivo.";
    });
    return { file, details };
  },

  /** Actualiza la vista sin borrar lo que el alumno esté escribiendo. */
  afterUpload(sent) {
    if (!Student.data || $("view-student").classList.contains("d-none")) return;
    const typing = $("stu-content").contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
    if (sent === null) Student.load(); else if (sent && !typing) Student.render();
  },

  fileSizeText(bytes) {
    return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  },

  projectEvidenceForm(project, course, team) {
    const picker = Student.createPdfPicker(`project-pdf-${project.id}`);
    const { file, details } = picker;
    const submit = h("button", { class: "btn btn-primary student-upload-submit", type: "submit" }, icon("upload", "me-1"), "Subir evidencia PDF");
    return h("form", {
      class: "student-pdf-form border-top pt-3 mt-3",
      onsubmit: async event => {
        event.preventDefault();
        const selected = file.files[0];
        if (!selected) return;
        const meta = { purpose: "project", idCurso: course.idCurso, projectId: project.id, teamId: team.id };
        try {
          Student.afterUpload(await UI.busy(submit, () => Uploads.start(selected, meta, project.nombre)));
        } catch (error) { if (!error.shown) UI.toast("warning", error.message); }
      }
    },
      h("label", { class: "form-label small fw-semibold mb-2", for: file.id }, `Evidencia del equipo (PDF, máximo ${Student.data.maxFileMb || 100} MB)`),
      file,
      details,
      h("div", { class: "form-text" }, "Una sola carga por equipo y proyecto. Si el profesor la elimina, podrán subir otra."),
      submit);
  },

  teamForm(project, course) {
    const max = Student.data.maxTeamSize || 8;
    const list = h("div", { class: "vstack gap-2 mb-2" });
    const addInput = (value = "") => {
      if (list.children.length >= max - 1) return;
      const input = h("input", { class: "form-control form-control-sm", inputmode: "numeric", placeholder: "Cuenta del integrante", value, "aria-label": "Número de cuenta del integrante" });
      list.append(h("div", { class: "input-group input-group-sm" }, input,
        h("button", { class: "btn btn-outline-secondary", type: "button", "aria-label": "Quitar", onclick: e => e.currentTarget.parentElement.remove() }, icon("x"))));
    };
    addInput(); addInput();

    const name = h("input", { class: "form-control", required: true, maxlength: "50", placeholder: "Ej. Los Pitagóricos", id: `team-name-${project.id}` });
    const submit = h("button", { class: "btn btn-primary btn-sm", type: "submit" }, icon("check2", "me-1"), "Registrar equipo");

    const form = h("form", {
      class: "student-team-form",
      onsubmit: async e => {
        e.preventDefault();
        const cuentas = Array.from(list.querySelectorAll("input")).map(i => i.value.replace(/\D/g, "")).filter(Boolean);
        try {
          const r = await UI.busy(submit, () => Api.call("registerTeam", { projectId: project.id, nombre: name.value, cuentas }, "student"));
          UI.toast("success", `${r.message}\n${r.members.map(m => `• ${m.nombre || m.cuenta}`).join("\n")}`);
          Student.load();
        } catch (error) {
          if (error.code !== "AUTH") UI.toast("danger", error.message);
        }
      }
    },
      h("div", { class: "alert alert-info py-2 px-3 small mb-2" }, icon("people", "me-1"), "Registras tu equipo en el grupo ", h("b", { text: course ? `${course.label} (${course.ciclo})` : "" }),
        ". Solo se registra una vez: tú y tus integrantes ya no podrán cambiarlo."),
      h("div", { class: "mb-2" }, h("label", { class: "form-label small", for: name.id, text: "Nombre del equipo" }), name),
      h("label", { class: "form-label small mb-1", text: "Integrantes" }),
      h("div", { class: "input-group input-group-sm mb-2" }, h("span", { class: "input-group-text" }, icon("person-check")), h("input", { class: "form-control", value: `${Student.data.student.cuenta} (tú)`, disabled: true })),
      list,
      h("div", { class: "d-flex justify-content-between" },
        h("button", { class: "btn btn-link btn-sm px-0", type: "button", onclick: () => addInput() }, icon("plus-circle", "me-1"), "Agregar integrante"),
        submit),
      h("div", { class: "form-text", text: "Revisa bien los números de cuenta: solo tu profesor puede corregir un equipo ya registrado." })
    );
    return form;
  },

  renderEvidence() {
    const data = Student.data;
    const typeIcon = { Extracurricular: "trophy", Evento: "calendar-event", Actividad: "activity", Otro: "three-dots" };
    const extracurricularEvidence = data.evidences.filter(ev => !/proyecto/i.test(ev.tipo || ""));
    const courseSelect = h("select", { class: "form-select", id: "ev-course", required: true },
      data.courses.map((c, i) => h("option", { value: c.idCurso, selected: i === Student.courseIndex, text: c.label })));
    const type = h("select", { class: "form-select", id: "ev-type" }, data.evidenceTypes.filter(t => !/proyecto/i.test(t)).map(t => h("option", { value: t, text: t })));
    const title = h("input", { class: "form-control", id: "ev-title", required: true, maxlength: "120", placeholder: "Ej. Feria de Matemáticas, torneo, taller…" });
    const desc = h("textarea", { class: "form-control", id: "ev-desc", rows: "2", maxlength: "1000", placeholder: "¿Qué hiciste? (opcional)" });
    const picker = Student.createPdfPicker("ev-file");
    const { file, details } = picker;
    const submit = h("button", { class: "btn btn-primary student-upload-submit", type: "submit" }, icon("send", "me-1"), "Enviar evidencia");

    const form = h("form", {
      class: "card card-soft ev-form student-pdf-form student-evidence-form mb-4",
      onsubmit: async e => {
        e.preventDefault();
        if (!data.courses.length) return UI.toast("warning", "No tienes grupos activos.");
        const selected = file.files[0];
        if (!selected) return UI.toast("warning", "Adjunta el PDF de la actividad.");
        const meta = { purpose: "extracurricular", idCurso: courseSelect.value, tipo: type.value, titulo: title.value, descripcion: desc.value };
        try {
          const sent = await UI.busy(submit, () => Uploads.start(selected, meta, title.value));
          if (sent !== false) form.reset();
          Student.afterUpload(sent);
        } catch (error) { if (!error.shown) UI.toast("warning", error.message); }
      }
    },
      h("div", { class: "card-header ev-form-header" }, icon("trophy", "me-2"), h("span", { class: "fw-semibold", text: "Registrar actividad extracurricular" })),
      h("div", { class: "card-body" },
        h("div", { class: "row g-3" },
          h("div", { class: "col-md-6" }, h("label", { class: "form-label small fw-semibold", for: "ev-course", text: "Grupo" }), courseSelect),
          h("div", { class: "col-md-6" }, h("label", { class: "form-label small fw-semibold", for: "ev-type", text: "Tipo" }), type),
          h("div", { class: "col-12" }, h("label", { class: "form-label small fw-semibold", for: "ev-title", text: "Actividad" }), title),
          h("div", { class: "col-12" }, h("label", { class: "form-label small fw-semibold", for: "ev-desc", text: "Descripción" }), desc),
          h("div", { class: "col-12" }, h("label", { class: "form-label small fw-semibold mb-2", for: file.id }, icon("file-earmark-pdf", "me-1"), `Evidencia PDF (máximo ${data.maxFileMb} MB)`), file, details),
          h("div", { class: "col-12" }, h("div", { class: "form-text" }, "Solo PDF y una evidencia por alumno, grupo y actividad. El profesor puede eliminarla para permitir una nueva carga.")))),
      h("div", { class: "card-footer bg-transparent border-0 text-end pt-0 pb-3 px-3" }, submit));

    const state = { Pendiente: ["warning", "hourglass-split", "En revisión"], Aplicada: ["success", "check-circle-fill", "Puntos aplicados"], Rechazada: ["danger", "x-circle-fill", "No aplica"] };
    const list = extracurricularEvidence.length
      ? h("div", { class: "row g-3" }, extracurricularEvidence.map(ev => {
          const [color, ic, label] = state[ev.estado] || state.Pendiente;
          return h("div", { class: "col-12 col-md-6 col-xl-4" }, h("div", { class: `card card-soft ev-card h-100 border-start border-4 border-${color}` },
            h("div", { class: "card-body" },
              h("div", { class: "d-flex justify-content-between align-items-start gap-2 mb-2" },
                h("span", { class: "ev-type" }, icon(typeIcon[ev.tipo] || "star", "me-1"), ev.tipo),
                h("span", { class: `badge text-bg-${color}` }, icon(ic, "me-1"), label)),
              h("h3", { class: "h6 mb-1", text: ev.titulo }),
              h("div", { class: "small text-body-secondary", text: `${ev.grupo} · ${Fmt.date(ev.enviado)}` }),
              ev.url ? h("a", { class: "btn btn-sm btn-outline-primary mt-2", href: ev.url, target: "_blank", rel: "noopener noreferrer" }, icon("file-earmark-pdf", "me-1"), ev.archivo || "Abrir PDF") : null,
              ev.estado === "Aplicada" ? h("div", { class: "ev-points mt-3" }, h("span", { class: "fs-4 fw-bold", text: `+${Fmt.num(ev.puntos)}` }), h("span", { class: "small ms-2", text: `en ${ev.componente || "un examen"}` })) : null,
              ev.estado === "Rechazada" && ev.nota ? h("div", { class: "alert alert-danger py-2 px-3 small mt-3 mb-0" }, h("strong", { text: "Nota del profesor: " }), ev.nota) : null,
              null)));
        }))
      : UI.empty("trophy", "Aún no registras actividades.");

    return h("div", {}, form, h("h2", { class: "h6 text-uppercase text-body-secondary mb-3", text: "Mis actividades" }), list);
  }
};

/* ============================================================
   PANEL DE ADMINISTRADOR
   ============================================================ */
const Admin = {
  boot: null,
  group: null,         // groupData del grupo seleccionado
  dirty: new Map(),    // captura sin guardar: "cuenta|compId" → valor
  compDraft: null,     // borrador de ponderaciones
  evidence: null,
  captureMode: false,
  wired: false,
  activeTab: "asistencia",
  tabChangeAuthorized: null,
  pendingTabChange: false,

  pane(tab = Admin.activeTab) {
    const pane = $(`adm-pane-${tab}`);
    if (!pane) throw new Error(`No existe el panel de la pestaña "${tab}".`);
    return pane;
  },

  content(tab = Admin.activeTab) {
    return Admin.pane(tab).querySelector(".adm-content");
  },

  toolbar(content) {
    const pane = content.closest(".adm-tab-pane");
    if (!pane) throw new Error("No se encontró el panel de herramientas de la pestaña.");
    return pane.querySelector(".adm-toolbar");
  },

  resetTabPanes() {
    Admin.taskLoadToken = (Admin.taskLoadToken || 0) + 1;
    Admin.evidenceLoadToken = (Admin.evidenceLoadToken || 0) + 1;
    Admin.maintenanceLoadToken = (Admin.maintenanceLoadToken || 0) + 1;
    $("adm-tab-content").querySelectorAll(".adm-tab-pane").forEach(pane => {
      UI.disposePopovers(pane);
      pane.dataset.loaded = "";
      pane.querySelector(".adm-toolbar").replaceChildren();
      pane.querySelector(".adm-content").replaceChildren();
    });
  },

  reset() {
    Admin.boot = null; Admin.group = null; Admin.dirty = new Map(); Admin.compDraft = null; Admin.evidence = null; Admin.activeTab = "asistencia";
    Admin._prefetch = null;
    Admin.tabChangeAuthorized = null;
    Admin.pendingTabChange = false;
    Admin.tabChangeToken = (Admin.tabChangeToken || 0) + 1;
    Admin.resetTabPanes();
    Admin.captureMode = false;
    // Cierra el panel del examen (tiene el token en memoria)
    Admin.examView = ""; Admin.exams = null;
    const frame = $("exam-frame");
    if (frame) { frame.onload = null; frame.src = "about:blank"; frame.dataset.exam = ""; frame.dataset.ready = "0"; }
  },

  /** Barra para cambiar entre el panel de Asistencias y los paneles de los exámenes (todo dentro de esta página). */
  async drawSwitch() {
    const nav = $("adm-switch");
    const current = Admin.examView || "";
    const item = (id, iconName, label, badge) => {
      const b = h("button", { type: "button", class: `dash-tab ${current === id ? "active" : ""}`, "aria-pressed": String(current === id) }, icon(iconName), h("span", { text: label }), badge || null);
      b.addEventListener("click", () => Admin.showView(id));
      return b;
    };
    const paint = list => nav.replaceChildren(item("", "calendar-check", "Asistencias"),
      ...list.map(x => {
        const open = x.abierto1 || x.abierto2;
        return item(x.id, x.id === "cib" ? "cpu" : "bar-chart-line", `Examen ${x.nombre}`,
          h("span", { class: `dash-badge ${open ? "on" : ""}`, title: open ? "Visible en la página de inicio" : "Oculto en la página de inicio", text: !x.existe ? "sin hojas" : open ? "abierto" : "cerrado" }));
      }));
    paint((Admin.exams && Admin.exams.exams) || []);
    try {
      Admin.exams = await Api.call("examAdmin", {}, "admin");
      paint(Admin.exams.exams || []);
    } catch (e) { /* sin exámenes: solo Asistencias */ }
  },

  /** "" = Asistencias; "cib" / "est" = panel de ese examen en el marco. */
  showView(id) {
    Admin.examView = id || "";
    $("adm-asis").classList.toggle("d-none", !!id);
    $("adm-exam").classList.toggle("d-none", !id);
    Admin.drawSwitch();
    if (id) Admin.loadExamPanel(id);
  },

  /**
   * Carga la página del examen en modo panel (?panel=1): ahí vive el motor que reconstruye
   * cada examen. Le pasamos el token del Dashboard (vale también para el examen) e
   * inyectamos panel_examen_*.js, que dibuja Resumen, Métricas, Resultados, Por alumno,
   * Contraseñas y Vista previa.
   */
  loadExamPanel(id) {
    const page = id === "cib" ? "examenes_cibernetica.html" : "examenes_estadistica.html";
    const script = id === "cib" ? "panel_examen_cibernetica.js" : "panel_examen_estadistica.js";
    const frame = $("exam-frame");
    if (frame.dataset.exam === id && frame.dataset.ready === "1") return;
    frame.dataset.exam = id;
    frame.dataset.ready = "0";
    $("exam-loading").classList.remove("d-none");
    frame.onload = () => {
      try {
        const w = frame.contentWindow, d = frame.contentDocument;
        w.eval(`ADMIN = ${JSON.stringify(Session.get("admin"))}; if (typeof CFG !== 'undefined') CFG.ENDPOINT = ${JSON.stringify(ApiUrl.get())};`);
        const tag = d.createElement("script");
        tag.src = `./${script}?v=${encodeURIComponent(CONFIG.VERSION || "")}`;
        tag.onload = () => { w.eval("openAdmin()"); frame.dataset.ready = "1"; $("exam-loading").classList.add("d-none"); };
        tag.onerror = () => { $("exam-loading").replaceChildren(UI.empty("exclamation-triangle", `No se encontró ${script} en el sitio.`)); };
        d.body.appendChild(tag);
      } catch (error) {
        $("exam-loading").replaceChildren(UI.empty("exclamation-triangle", `No se pudo abrir el panel del examen (${error.message}). Las páginas del examen deben estar en el mismo sitio que el Dashboard.`));
      }
    };
    frame.src = `./examenes/${page}?panel=1`;
  },

  async open() {
    App.show("view-admin");
    Admin.showView(Admin.examView || "");
    Admin.activateTab(Prefs.get("admTab"));
    $("adm-banner").replaceChildren(...kids(Session.get("factory") ? h("div", { class: "alert alert-warning d-flex align-items-start gap-2 py-2 small", role: "alert" },
      icon("shield-exclamation"), h("span", {}, "Estás usando la contraseña de fábrica ", h("b", { class: "mono", text: "123456789" }),
        ". Cámbiala en Apps Script → ⚙️ Configuración del proyecto → Propiedades de la secuencia de comandos → ", h("b", { class: "mono", text: "CCH_ADMIN_PASSWORD" }), ".")) : null));
    if (!Admin.wired) {
      Admin.wired = true;
      $("adm-tabs").addEventListener("show.bs.tab", e => {
        const btn = e.target.closest("[data-tab]");
        if (!btn) return;
        if (Admin.tabChangeAuthorized === btn) {
          Admin.tabChangeAuthorized = null;
          return;
        }
        e.preventDefault();
        if (btn.dataset.tab === Admin.activeTab || Admin.pendingTabChange) return;
        Admin.pendingTabChange = true;
        const request = Admin.tabChangeToken = (Admin.tabChangeToken || 0) + 1;
        Admin.leaveCapture().then(allowed => {
          if (!allowed || request !== Admin.tabChangeToken) return;
          Admin.tabChangeAuthorized = btn;
          bootstrap.Tab.getOrCreateInstance(btn).show();
        }).catch(error => {
          if (request === Admin.tabChangeToken) UI.toast("danger", error.message);
        }).finally(() => {
          if (request === Admin.tabChangeToken) Admin.pendingTabChange = false;
        });
      });
      $("adm-tabs").addEventListener("shown.bs.tab", e => {
        const btn = e.target.closest("[data-tab]");
        if (!btn) return;
        Admin.activeTab = btn.dataset.tab;
        Prefs.set("admTab", Admin.activeTab);
        Admin.loadTab(Admin.activeTab);
      });
      $("adm-group").addEventListener("change", async e => {
        if (!(await Admin.leaveCapture())) { e.target.value = Admin.group ? Admin.group.group.id : ""; return; }
        Prefs.set("admGroup", e.target.value);
        Admin.loadGroup();
      });
      $("adm-refresh").addEventListener("click", async () => {
        if (!(await Admin.leaveCapture())) return;
        Admin.renderTab();
        Admin.loadGroup();
      });
      $("adm-sync").addEventListener("click", Admin.sync);
    }
    if (!Admin.boot) await Admin.loadBoot();
    else Admin.renderTab();
  },

  /** Panel: primero lo guardado en caché (instantáneo), luego lo fresco del servidor. */
  async loadBoot() {
    const cached = Cache.get("boot");
    if (cached) {
      Admin.boot = cached.d;
      Admin.renderGroupSelect();
      Admin.updateEvidenceBadge(Admin.boot.pendingEvidence);
      Admin.loadGroup();
    } else {
      UI.loading(Admin.content(), "Cargando panel…");
      // Sin caché: el grupo guardado se pide junto con el panel (antes se pedía
      // hasta que el panel respondía: dos esperas seguidas a Apps Script).
      const saved = Prefs.get("admGroup");
      if (saved) {
        const promise = Api.call("groupData", { idCurso: saved }, "admin");
        promise.catch(() => { /* loadGroup muestra el error */ });
        Admin._prefetch = { id: saved, promise };
      }
    }
    if (!navigator.onLine) {
      App.showOfflineNotice(cached
        ? "Sin conexión. Mostrando el panel administrativo guardado."
        : "Sin conexión y sin una copia local del panel administrativo.", cached && cached.t);
      if (!cached) Admin.content().replaceChildren(UI.empty("wifi-off", "Conéctate una vez para guardar y consultar este panel sin conexión."));
      return;
    }
    try {
      const fresh = await Api.call("adminBootstrap", {}, "admin");
      Cache.set("boot", fresh);
      App.showOfflineNotice("");
      const changed = !cached || JSON.stringify(cached.d) !== JSON.stringify(fresh);
      Admin.boot = fresh;
      if (changed) {
        Admin.renderGroupSelect();
        Admin.updateEvidenceBadge(fresh.pendingEvidence);
      }
      if (!cached) await Admin.loadGroup();
    } catch (error) {
      if (error.code !== "AUTH") {
        if (cached) App.showOfflineNotice(`No se pudo actualizar. Mostrando el panel guardado. ${error.message}`, cached.t);
        else Admin.content().replaceChildren(UI.empty("wifi-off", error.message));
      }
    }
  },

  renderGroupSelect() {
    const groups = Admin.boot.groups;
    const saved = Prefs.get("admGroup");
    // Solo grupos activos (se activan en la pestaña Grupos). Si no hay ninguno, se muestran todos.
    const active = groups.filter(g => g.active);
    const shown = active.length ? active : groups;
    const current = shown.find(g => g.id === saved) || shown[0];
    $("adm-group").replaceChildren(...shown.map(g => h("option", { value: g.id, text: `${g.label}${g.description ? ` (${g.description})` : ""}` })));
    if (current) $("adm-group").value = current.id;
  },

  updateEvidenceBadge(n) {
    const badge = $("adm-ev-badge");
    badge.textContent = n;
    badge.classList.toggle("d-none", !n);
  },

  async loadGroup() {
    const id = $("adm-group").value;
    if (!(await Admin.leaveCapture())) return;
    Admin.dirty = new Map();
    Admin.compDraft = null;
    Admin.resetTabPanes();
    if (!id) { Admin.group = null; Admin.renderTab(); return; }
    const token = (Admin._loadToken = (Admin._loadToken || 0) + 1);
    const cached = Cache.get("g:" + id);
    if (cached) {
      Admin.group = cached.d;
      Admin.renderStats(true);
      Admin.renderTab();
    } else {
      UI.loading(Admin.content());
      Admin.toolbar(Admin.content()).replaceChildren();
    }
    const pre = Admin._prefetch;
    Admin._prefetch = null;
    if (!navigator.onLine) {
      App.showOfflineNotice(cached
        ? "Sin conexión. Mostrando los últimos datos guardados de este grupo."
        : "Este grupo todavía no tiene una copia local. Conéctate para cargarlo.", cached && cached.t);
      if (!cached) Admin.content().replaceChildren(UI.empty("wifi-off", "No hay datos guardados de este grupo."));
      return;
    }
    try {
      const fresh = await (pre && pre.id === id ? pre.promise : Api.call("groupData", { idCurso: id }, "admin"));
      if (token !== Admin._loadToken) return;          // el usuario ya cambió de grupo
      Cache.set("g:" + id, fresh);
      App.showOfflineNotice("");
      const changed = !cached || JSON.stringify(cached.d) !== JSON.stringify(fresh);
      Admin.group = fresh;
      Admin.renderStats(false);
      Admin.warmGroups();
      if (!changed) return;
      const busy = Admin.dirty.size || $("modal-generic").classList.contains("show");
      if (busy) UI.toast("info", "Hay datos más recientes; se mostrarán al recargar.");
      else Admin.renderTab();
    } catch (error) {
      if (error.code !== "AUTH") {
        if (cached) App.showOfflineNotice(`No se pudo actualizar este grupo. Mostrando la copia guardada. ${error.message}`, cached.t);
        else Admin.content().replaceChildren(UI.empty("exclamation-octagon", error.message));
      }
    }
  },

  /** Con el panel en reposo, adelanta los demás grupos activos, uno por uno, para que cambiar de grupo sea inmediato. */
  warmGroups() {
    clearTimeout(Admin._warmTimer);
    if (!Cache.on() || !Admin.boot) return;
    const next = () => {
      const quiet = Session.get("admin") && !document.hidden && navigator.onLine !== false && !ApiQueue.jobs.length && !Admin.dirty.size;
      const warmed = Admin._warmed || (Admin._warmed = new Set());
      const g = Admin.boot && Admin.boot.groups.find(x => x.active && x.sheet && !warmed.has(x.id) && !Cache.get("g:" + x.id));
      if (!g) return;
      if (!quiet) { Admin._warmTimer = setTimeout(next, 15000); return; }
      warmed.add(g.id);                                // un solo intento por sesión de página
      const epoch = Cache.epoch;
      Api.call("groupData", { idCurso: g.id }, "admin")
        .then(data => { if (epoch === Cache.epoch) Cache.set("g:" + g.id, data); Admin._warmTimer = setTimeout(next, 1500); })
        .catch(() => { /* se pedirá al abrir el grupo */ });
    };
    Admin._warmTimer = setTimeout(next, 4000);
  },

  /**
   * Aplica en memoria una marca de asistencia (desde la ficha) sin volver a
   * pedir todo el grupo: actualiza la tabla que está detrás del modal y la
   * ficha (conteos y, si la fecha es nueva, la columna, en orden cronológico).
   * El servidor ya guardó; la caché de la ficha se invalidó al guardar.
   */
  applyRollMark(idCurso, cuenta, dateKey, status, att) {
    const countFrom = statuses => {
      const c = { asistencia: 0, falta: 0, justificante: 0, nd: 0, otro: 0 };
      statuses.forEach(v => {
        const k = Fmt.normalize(v);
        if (!k) return;
        if (k === "asistencia" || k === "retardo") c.asistencia++;
        else if (k === "falta") c.falta++;
        else if (k === "justificante" || k === "justificada" || k === "justificado") c.justificante++;
        else if (k === "n/d") c.nd++;
        else c.otro++;
      });
      return c;
    };
    const labelOf = key => { const q = key.split("-"); return `${q[2]}/${q[1]}`; };
    const insertAt = dates => { const i = dates.findIndex(d => d.key > dateKey); return i === -1 ? dates.length : i; };
    // La ficha que se está viendo (att es gr.attendance)
    if (att) {
      const i = att.dates.findIndex(d => d.key === dateKey);
      if (i === -1) att.dates.splice(insertAt(att.dates), 0, { key: dateKey, label: labelOf(dateKey), status: status || "" });
      else att.dates[i].status = status || "";
      att.counts = countFrom(att.dates.map(d => d.status));
    }
    // El grupo abierto detrás del modal
    const g = Admin.group;
    if (g && g.group.id === idCurso && g.attendance) {
      const dates = g.attendance.dates;
      let i = dates.findIndex(d => d.key === dateKey);
      if (i === -1) {
        i = insertAt(dates);
        dates.splice(i, 0, { key: dateKey, label: labelOf(dateKey), visible: true });
        g.students.forEach(x => { x.statuses = x.statuses || []; x.statuses.splice(i, 0, ""); });
      }
      const s = g.students.find(x => x.cuenta === cuenta);
      if (s) {
        s.statuses = s.statuses || [];
        s.statuses[i] = status || "";
        s.counts = countFrom(s.statuses);
      }
      Admin.renderStats(false);
    }
  },

  async leaveCapture() {
    if (!Admin.dirty.size) return true;
    const ok = await UI.confirm(`Tienes ${Admin.dirty.size} calificación(es) sin guardar. Si continúas, los cambios se perderán. ¿Continuar sin guardar?`, { okText: "Continuar sin guardar", danger: true });
    if (ok) Admin.dirty = new Map();
    return ok;
  },

  renderStats(refreshing) {
    const g = Admin.group;
    if (!g) return $("adm-stats").replaceChildren();
    const finals = g.students.map(s => s.final).filter(v => v !== null);
    const avg = finals.length ? finals.reduce((a, b) => a + b, 0) / finals.length : null;
    const risk = finals.filter(v => v < CONFIG.RISK_THRESHOLD).length;
    const faltas = g.students.filter(s => s.counts && s.counts.falta > CONFIG.FALTAS_UMBRAL).length;
    $("adm-stats").replaceChildren(...kids(
      h("span", { class: "stat" }, icon("people"), h("b", { text: g.students.length }), h("small", { class: "stat-label", text: "Alumnos" })),
      h("span", { class: "stat", title: "Promedio del grupo (sobre lo evaluado)" }, icon("graph-up"), h("b", { text: Fmt.grade(avg) }), h("small", { class: "stat-label", text: "Promedio" })),
      h("span", { class: "stat", title: `Promedio menor a ${CONFIG.RISK_THRESHOLD}` }, icon("exclamation-triangle", "text-danger"), h("b", { text: risk }), h("small", { class: "stat-label", text: "En riesgo" })),
      h("span", { class: "stat", title: `Más de ${CONFIG.FALTAS_UMBRAL} faltas` }, icon("calendar-x", "text-danger"), h("b", { text: faltas }), h("small", { class: "stat-label", text: `Faltas +${CONFIG.FALTAS_UMBRAL}` })),
      refreshing ? h("span", { class: "stat stat-refresh text-body-secondary", title: "Mostrando datos guardados; actualizando…" }, h("span", { class: "spinner-border spinner-border-sm" })) : null
    ));
  },

  activateTab(tab) {
    tab = tab === "captura" ? "asistencia" : tab;
    if (!tab || !$(`adm-tab-${tab}`)) tab = "asistencia";
    Admin.activeTab = tab;
    Prefs.set("admTab", tab);
    const button = $(`adm-tab-${tab}`);
    if (!button.classList.contains("active")) {
      Admin.tabChangeAuthorized = button;
      bootstrap.Tab.getOrCreateInstance(button).show();
    }
    Admin.loadTab(tab);
  },

  loadTab(tab) {
    const pane = Admin.pane(tab);
    if (pane.dataset.loaded === "true") return;
    Admin.renderTab(tab);
  },

  refreshTab(tab) {
    const pane = Admin.pane(tab);
    pane.dataset.loaded = "";
    Admin.renderTab(tab);
  },

  renderTab(tab = null) {
    const isActiveTab = !tab || tab === Admin.activeTab;
    tab = tab || Prefs.get("admTab");
    if (tab === "captura") {
      Admin.captureMode = true;
      Prefs.set("admTab", "asistencia");
      tab = "asistencia";
    }
    if (!tab || !$(`adm-tab-${tab}`)) tab = "asistencia";
    if (isActiveTab) Admin.activeTab = tab;
    if (tab !== "asistencia") Admin.captureMode = false;
    const pane = Admin.pane(tab);
    UI.disposePopovers(pane);
    const content = Admin.content(tab);
    Admin.toolbar(content).replaceChildren();
    pane.dataset.loaded = "true";

    // Al re-renderizar por un refresco en segundo plano no se pierde el lugar:
    // se guarda el desplazamiento de cada tabla y se restaura después.
    const scrolls = Array.from(content.querySelectorAll(".table-wrap")).map(el => ({ top: el.scrollTop, left: el.scrollLeft }));
    const restoreScrolls = () => content.querySelectorAll(".table-wrap").forEach((el, i) => { if (scrolls[i]) { el.scrollTop = scrolls[i].top; el.scrollLeft = scrolls[i].left; } });

    const global = { tareas: Admin.tabTasks, evidencias: Admin.tabEvidence, alumnos: Admin.tabStudents, grupos: Admin.tabGroups, mantenimiento: Admin.tabMaintenance };
    if (global[tab]) { global[tab](content); restoreScrolls(); return; }

    if (!Admin.group) {
      content.replaceChildren(UI.empty("collection", "Configura un grupo en la pestaña «Grupos»."));
      restoreScrolls();
      return;
    }
    const views = { asistencia: Admin.tabAttendance, lista: Admin.tabRollCall, evaluacion: Admin.tabWeights, proyectos: Admin.tabProjects };
    (views[tab] || Admin.tabAttendance)(content);
    restoreScrolls();
  },

  searchBox(placeholder, onInput, value = "") {
    return h("input", { type: "search", class: "form-control form-control-sm", placeholder, "aria-label": placeholder, value, style: { maxWidth: "260px" }, autocomplete: "off", oninput: debounce(e => onInput(Fmt.normalize(e.target.value)), CONFIG.SEARCH_DEBOUNCE_MS) });
  },

  /**
   * Celda de nombre con indicadores:
   *   azul   = comparte otro grupo contigo ESTE ciclo
   *   violeta = lo tuviste en un ciclo anterior (incluye ciclos ya archivados)
   *   ámbar  = tiene comentarios
   * El popover detalla grupos, ciclos y, si está archivado, final y faltas.
   */
  nameCell(s) {
    const links = s.links || [];
    const same = links.filter(l => l.rel === "mismo");
    const prev = links.filter(l => l.rel === "anterior");
    const other = links.filter(l => l.rel === "otro");

    const wrap = h("div", { class: "name-wrap" },
      h("a", { href: "#", class: "link-body-emphasis text-decoration-none", title: s.nombre, ...Admin.profileHover(s.cuenta), onclick: e => { e.preventDefault(); Admin.openProfile(s.cuenta); } }, s.nombre || "(sin nombre)"));

    if (links.length) {
      const badges = h("span", { class: "d-inline-flex gap-1" },
        same.length ? h("span", { class: "badge rel-same" }, icon("people-fill"), ` ${same.length}`) : null,
        prev.length ? h("span", { class: "badge rel-prev" }, icon("clock-history"), ` ${prev.length}`) : null,
        !same.length && !prev.length ? h("span", { class: "badge text-bg-light border" }, icon("diagram-3"), ` ${other.length}`) : null);
      const line = l => `<div>${Fmt.escape(l.label)} <small class="text-body-secondary">(${Fmt.escape(l.ciclo || "sin ciclo")})</small>` +
        (l.archivado ? ` <small class="text-body-secondary">· archivado${l.final !== null && l.final !== undefined ? ` · final ${Fmt.escape(Fmt.grade(l.final))}` : ""}${l.faltas !== null && l.faltas !== undefined ? ` · ${Fmt.escape(l.faltas)} faltas` : ""}</small>` : "") + "</div>";
      const section = (title, list, color) => list.length ? `<div class="fw-semibold small mt-1" style="color:${color}">${title}</div>${list.map(line).join("")}` : "";
      UI.popover(badges, s.nombre || s.cuenta,
        section("Comparte contigo este ciclo", same, "#1c7ed6") +
        section("Lo tuviste antes", prev, "#7048e8") +
        section("Otros ciclos", other, "#64748b"));
      wrap.append(badges);
    }
    if (s.comments) wrap.append(h("span", { class: "badge text-bg-warning", title: `${s.comments} comentario(s)` }, icon("chat-left-text"), ` ${s.comments}`));
    if (s.status) {
      const label = ((Admin.group && Admin.group.statuses) || []).find(x => x.value === s.status);
      const statusClass = Fmt.normalize(s.status) === "mr" ? " status-mr" : "";
      wrap.append(h("span", { class: `badge status-badge${statusClass}`, title: label ? label.label : s.status, text: s.status }));
    }

    const td = h("td", { class: "text-start name-cell sticky-col sticky-name" }, wrap);
    if (same.length) td.classList.add("has-same");
    if (prev.length) td.classList.add("has-prev");
    return td;
  },

  linksLegend() {
    return h("div", { class: "legend" },
      h("span", { class: "rel-same" }, icon("people-fill"), " Comparte grupo este ciclo"),
      h("span", { class: "rel-prev" }, icon("clock-history"), " Lo tuviste antes"),
      h("span", { class: "text-bg-warning" }, icon("chat-left-text"), " Comentarios"));
  },

  async sync() {
    if (!(await Admin.leaveCapture())) return;
    Admin.renderTab();
    const request = UI.busy($("adm-sync"), () => Api.call("syncAllAttendance", {}, "admin"));
    UI.toast("info", "Iniciando la sincronización de todos los grupos. Puedes seguir navegando; las escrituras posteriores quedarán en cola.", 8000);
    try {
      const r = await request;
      UI.toast(r.errors && r.errors.length ? "warning" : "success", r.message, 12000);
      if (Admin.group) Admin.loadGroup();
    } catch (error) {
      if (error.code !== "AUTH") UI.toast("danger", error.message);
    }
  },

  /* ---------------- Pestaña: Asistencia ---------------- */
  tabAttendance(content) {
    const g = Admin.group;
    const att = g.attendance;
    if (!att) {
      content.replaceChildren(UI.empty("calendar-x", "Este grupo no tiene una hoja Reporte_ ligada. Lígala en la pestaña «Grupos»."));
      return;
    }

    const dateCols = att.dates.map((d, i) => ({ d, i }));
    const summaryLinks = new Set((g.columns || [])
      .filter(link => link.tipo === "entero" && ["calificacion", "siae"].includes(Fmt.normalize(link.columna)))
      .map(link => Fmt.normalize(link.columna)));
    let otherCols = att.others.map((o, i) => ({ o, i }))
      .filter(x => !summaryLinks.has(Fmt.normalize(x.o.label)));
    const view = Prefs.get("attView") === "grades" ? "grades" : "all";
    const componentByColumn = new Map();
    (g.columns || []).filter(l => l.tipo === "componente").forEach(link => {
      const comp = g.components.find(c => c.id === link.ref);
      if (comp) componentByColumn.set(Fmt.normalize(link.columna), comp);
    });
    otherCols = otherCols.slice().sort((a, b) => {
      const compA = componentByColumn.get(Fmt.normalize(a.o.label));
      const compB = componentByColumn.get(Fmt.normalize(b.o.label));
      if (!compA || !compB) return 0;
      return g.components.findIndex(c => c.id === compA.id) - g.components.findIndex(c => c.id === compB.id);
    });
    const linkedComponents = new Set();
    att.others.forEach(o => {
      const comp = componentByColumn.get(Fmt.normalize(o.label));
      if (comp) linkedComponents.add(comp.id);
    });
    const standaloneComponents = g.components.filter(c => !linkedComponents.has(c.id));
    const orderedComponents = [];
    const orderedComponentIds = new Set();
    att.others.forEach(o => {
      const comp = componentByColumn.get(Fmt.normalize(o.label));
      if (comp && !orderedComponentIds.has(comp.id)) {
        orderedComponentIds.add(comp.id);
        orderedComponents.push(comp);
      }
    });
    g.components.forEach(comp => {
      if (!orderedComponentIds.has(comp.id)) {
        orderedComponentIds.add(comp.id);
        orderedComponents.push(comp);
      }
    });
    const gradeComponents = g.components.filter(isGradeInputComponent);

    // Parciales para el filtro «Sin calificar parcial» (si no hay, cualquier manual).
    const parciales = g.components.filter(c => (isGradeInputComponent(c) || c.tipo === "examen") && /parcial/i.test(c.nombre));
    const fuentesNota = parciales.length ? parciales : g.components.filter(c => isGradeInputComponent(c) || c.tipo === "examen");
    const sinNota = s => fuentesNota.length && fuentesNota.some(cp => !s.items[cp.id] || s.items[cp.id].score10 === null || s.items[cp.id].score10 === undefined);
    const matchFilter = s => {
      const f = Admin._attFilter || "all";
      if (f === "risk") return Parts.risk(s).level === "alto";
      if (f === "faltas") return s.counts && s.counts.falta > CONFIG.FALTAS_UMBRAL;
      if (f === "sinNota") return sinNota(s);
      return true;
    };

    const tbody = h("tbody");
    const tableHead = h("thead");
    const table = h("table", { class: "table table-bordered table-hover table-cch att-table apk-matrix-table" }, tableHead, tbody);
    const saveBtn = Admin.captureMode
      ? h("button", {
        class: "btn btn-sm btn-primary apk-mobile-icon-button",
        type: "button",
        title: "Guardar calificaciones pendientes",
        "aria-label": "Guardar calificaciones pendientes",
        onclick: () => Admin.saveCapture(saveBtn)
      })
      : null;
    let mobileModalSave = null;
    const refreshCapture = () => {
      if (saveBtn) {
        saveBtn.replaceChildren(icon("save", "me-1"), h("span", { class: "apk-button-label", text: `Guardar (${Admin.dirty.size})` }));
        saveBtn.disabled = !Admin.dirty.size;
      }
      if (mobileModalSave) mobileModalSave.disabled = !Admin.dirty.size;
    };
    const moveFocus = (input, delta) => {
      const modalFields = input.closest(".apk-grade-modal-fields");
      const scope = modalFields || tbody;
      const all = Array.from(scope.querySelectorAll("input.grade-input"))
        .filter(candidate => modalFields || candidate.dataset.comp === input.dataset.comp);
      const next = all[all.indexOf(input) + delta];
      if (next) { next.focus(); next.select(); }
    };
    const makeGradeInput = (s, comp) => {
      const item = s.items[comp.id] || {};
      const key = `${s.cuenta}|${comp.id}`;
      const original = item.base === null || item.base === undefined ? "" : String(item.base);
      const value = Admin.dirty.has(key) ? Admin.dirty.get(key) : original;
      const input = h("input", {
        class: `form-control grade-input ${Admin.dirty.has(key) ? "dirty" : ""}`,
        inputmode: "decimal",
        value,
        "aria-label": `${comp.nombre} de ${s.nombre || s.cuenta}`,
        dataset: { comp: comp.id, cuenta: s.cuenta }
      });
      input.addEventListener("input", () => {
        const raw = input.value.trim().replace(",", ".");
        const n = Number(raw);
        const invalid = raw !== "" && (!isFinite(n) || n < 0 || (!isParticipationComponent(comp) && n > comp.maximo));
        input.classList.toggle("is-invalid", invalid);
        input.title = invalid ? (isParticipationComponent(comp) ? "Debe ser un valor igual o mayor que 0." : `Debe estar entre 0 y ${comp.maximo}`) : "";
        if (raw === original) Admin.dirty.delete(key); else Admin.dirty.set(key, raw);
        input.classList.toggle("dirty", Admin.dirty.has(key));
        refreshCapture();
      });
      input.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === "ArrowDown") { e.preventDefault(); moveFocus(input, 1); }
        if (e.key === "ArrowUp") { e.preventDefault(); moveFocus(input, -1); }
      });
      input.addEventListener("focus", () => input.select());
      return input;
    };
    const openMobileCapture = s => {
      const fields = h("div", { class: "apk-grade-modal-fields" }, gradeComponents.map(comp => {
        const item = s.items[comp.id] || {};
        const scale = isParticipationComponent(comp) ? "0 o más" : `0 a ${comp.maximo}`;
        return h("div", { class: "apk-grade-field" },
          h("label", { class: "apk-grade-field-label" },
            h("span", { class: "fw-semibold", text: comp.nombre }),
            h("span", { class: "small text-body-secondary", text: `Escala: ${scale}` }),
            makeGradeInput(s, comp)),
          Parts.bonusTag(item, comp));
      }));
      const closeButton = h("button", {
        class: "btn btn-secondary apk-mobile-icon-button",
        type: "button",
        title: "Cerrar captura",
        "aria-label": "Cerrar captura",
        "data-bs-dismiss": "modal"
      }, icon("x-lg"), h("span", { class: "apk-button-label", text: "Cerrar" }));
      const saveButton = h("button", {
        class: "btn btn-primary apk-mobile-icon-button",
        type: "button",
        title: "Guardar calificaciones pendientes",
        "aria-label": "Guardar calificaciones pendientes",
        disabled: !Admin.dirty.size
      }, icon("save"), h("span", { class: "apk-button-label", text: "Guardar" }));
      mobileModalSave = saveButton;
      UI.modal({
        title: [icon("pencil-square", "me-2"), s.nombre ? `${s.nombre} · ${s.cuenta}` : s.cuenta],
        body: h("div", {},
          h("p", { class: "small text-body-secondary mb-3", text: "Los cambios quedan pendientes hasta guardarlos. El botón Guardar envía todos los cambios pendientes del grupo." }),
          fields),
        footer: [closeButton, saveButton],
        size: "modal-fullscreen-sm-down"
      });
      const modalElement = $("modal-generic");
      modalElement.addEventListener("hidden.bs.modal", () => {
        if (mobileModalSave === saveButton) mobileModalSave = null;
      }, { once: true });
      saveButton.addEventListener("click", () => Admin.saveCapture(saveButton, { closeModal: true }));
      if (!gradeComponents.length) {
        fields.replaceChildren(h("div", { class: "alert alert-info mb-0", text: "Este grupo no tiene componentes de calificación capturables." }));
      }
      refreshCapture();
    };
    const gradeCell = (s, comp) => {
      const item = s.items[comp.id] || {};
      if (Admin.captureMode && isGradeInputComponent(comp)) {
        const input = makeGradeInput(s, comp);
        return h("td", {}, h("div", { class: "d-flex align-items-center justify-content-center gap-1" }, input, Parts.bonusTag(item, comp)));
      }
      if (isGradeInputComponent(comp)) {
        return h("td", {}, h("div", { class: "d-flex align-items-center justify-content-center gap-1" },
          h("span", { text: item.base === null || item.base === undefined ? "" : Fmt.num(item.base) }),
          Parts.bonusTag(item, comp)));
      }
      return h("td", { class: "computed" }, Parts.gradeWithBonus(item, comp));
    };
    const mobileCaptureList = h("div", { class: `apk-mobile-capture-list ${Admin.captureMode ? "is-active" : ""}` });
    const matrixStudentCell = s => {
      const cell = Admin.nameCell(s);
      cell.classList.remove("sticky-col", "sticky-name");
      cell.classList.add("apk-matrix-student");
      cell.append(h("span", { class: "apk-matrix-account mono", text: s.cuenta }));
      return cell;
    };
    const siaeOf = s => s.final === null || s.final === undefined
      ? ""
      : s.final < 4.9 ? "NP" : (s.entero ?? "");
    const riskOrder = { alto: 2, medio: 1 };
    const sortValues = {
      cuenta: s => s.cuenta, nombre: s => s.nombre, riesgo: s => riskOrder[Parts.risk(s).level] || 0,
      faltas: s => s.counts && s.counts.falta, justificantes: s => s.counts && s.counts.justificante,
      asistencia: s => Parts.risk(s).pct, final: s => s.final, siae: s => { const v = siaeOf(s); return v === "NP" ? -1 : v; }
    };
    const rowCount = Rows.counter();
    const draw = (q = Admin._attQuery || "") => {
      Admin._attQuery = q;
      const filteredStudents = Rows.sort(g.students.filter(s => Rows.match(q, s.nombre, s.cuenta) && matchFilter(s)), Admin.sorts.att, sortValues);
      Rows.count(rowCount, filteredStudents.length, g.students.length, "alumnos");
      const rows = filteredStudents.map(s => {
          const studentCell = matrixStudentCell(s);
          // SIAE: el mismo entero que Apps Script escribe en Reporte_ (redondeo por materia de Ponderaciones)
          const siae = siaeOf(s);
          if (view === "grades") {
            return h("tr", {}, studentCell,
              orderedComponents.map(comp => gradeCell(s, comp)),
              h("td", { class: `final-cell cap-final ${s.final !== null && s.final < CONFIG.RISK_THRESHOLD ? "grade-low" : ""}`, text: Fmt.grade(s.final) }),
              h("td", { class: `fw-semibold cap-entera ${siae === "NP" ? "text-danger" : ""}`, text: siae }));
          }
          Parts.applyFaltas(studentCell.querySelector(".apk-matrix-account"), s.counts && s.counts.falta);
          const r = Parts.risk(s);
          const dot = r.level ? h("span", { class: `risk-dot risk-${r.level}`, role: "img", title: `Riesgo ${r.level}: ${r.reasons.join(" · ")}`, "aria-label": `Riesgo ${r.level}: ${r.reasons.join(", ")}` }) : "";
          const reportCells = otherCols.map(x => {
            const comp = componentByColumn.get(Fmt.normalize(x.o.label));
            return comp && Admin.captureMode ? gradeCell(s, comp) : h("td", { text: s.others[x.i] || "" });
          });
          return h("tr", {}, studentCell,
            h("td", { class: "risk-cell" }, dot),
            h("td", { class: s.counts && s.counts.falta > CONFIG.FALTAS_UMBRAL ? "fw-bold text-danger" : "", text: s.counts ? s.counts.falta : "" }),
            h("td", { text: s.counts ? s.counts.justificante : "" }),
            h("td", { class: "text-body-secondary", text: r.pct === null ? "" : `${r.pct}%` }),
            dateCols.map(x => Parts.statusCell(s.statuses[x.i], x.d.label)),
            reportCells,
            standaloneComponents.map(comp => gradeCell(s, comp)),
            h("td", { class: `final-cell cap-final ${s.final !== null && s.final < CONFIG.RISK_THRESHOLD ? "grade-low" : ""}`, text: Fmt.grade(s.final) }),
            h("td", { class: `fw-semibold cap-entera ${siae === "NP" ? "text-danger" : ""}`, text: siae }));
        });
      const colspan = view === "grades" ? 3 + orderedComponents.length : 7 + dateCols.length + otherCols.length + standaloneComponents.length;
      tbody.replaceChildren(...(rows.length ? rows : [h("tr", {}, h("td", { colspan, class: "text-body-secondary py-4", text: "Sin coincidencias." }))]));
      mobileCaptureList.replaceChildren(...(filteredStudents.length
        ? filteredStudents.map(s => {
          const dirtyCount = gradeComponents.filter(comp => Admin.dirty.has(`${s.cuenta}|${comp.id}`)).length;
          const pending = dirtyCount ? `${dirtyCount} pendiente(s) · ` : "";
          const openButton = h("button", {
            class: "btn btn-primary apk-mobile-capture-open",
            type: "button",
            title: `Capturar calificaciones de ${s.nombre || s.cuenta}`,
            "aria-label": `Capturar calificaciones de ${s.nombre || s.cuenta}`,
            disabled: !gradeComponents.length,
            onclick: () => openMobileCapture(s)
          }, icon("pencil-square"));
          return h("article", { class: "apk-capture-student-card" },
            h("div", { class: "apk-capture-student-info" },
              h("div", { class: "fw-semibold", text: s.nombre || "(sin nombre)" }),
              h("div", { class: "small text-body-secondary mono", text: s.cuenta }),
              h("div", { class: "small text-body-secondary", text: `${pending}${gradeComponents.length} rubro(s) · Final ${Fmt.grade(s.final)}` })),
            openButton);
        })
        : [h("div", { class: "text-body-secondary py-4 text-center", text: "Sin coincidencias." })]));
    };

    const th = (text, cls = "", title = null) => h("th", { class: cls, title, text });
    const sortTh = (key, label, cls = "", title = "", first = 1) => Rows.head(Admin.sorts.att, key, label, () => draw(), { cls, title, first });
    const siaeTitle = "Mismo valor que la hoja, con el redondeo elegido en Ponderaciones; NP si el promedio actual es menor a 4.9";
    // Encabezado de columna (no fecha) → clic abre la ponderación en un modal, resaltando su componente
    const linkTh = text => {
      const link = (g.columns || []).find(l => Fmt.normalize(l.columna) === Fmt.normalize(text));
      const project = link && link.tipo === "proyecto" ? (g.projects || []).find(p => p.id === link.ref) : null;
      const focus = !link ? null : link.tipo === "componente" ? link.ref : project ? project.componentId : null;
      return h("th", { class: "col-linked", title: `${link ? `Enlazada a ${link.label} · ` : ""}clic para editar la ponderación` },
        h("button", { type: "button", class: "th-link", onclick: () => Admin.weightsModal(focus) }, link ? icon("link-45deg", "me-1") : null, text));
    };
    const componentTh = comp => h("th", { class: "col-linked text-center", title: `${isExtraCreditComponent(comp) ? "Puntos sobre el final" : `${Fmt.num(comp.ponderacion)}%`} · Escala 0–${comp.maximo}` },
      h("button", { type: "button", class: "th-link", onclick: () => Admin.weightsModal(comp.id) }, icon("sliders", "me-1"), comp.nombre),
      h("div", { class: "small fw-normal th-weight" }, isExtraCreditComponent(comp) ? "Sobre el final" : `${Fmt.num(comp.ponderacion)}%`));

    // Chips de triaje «Necesitan atención» (filtran en el cliente, sin pedir nada).
    const counts = {
      all: g.students.length,
      risk: g.students.filter(s => Parts.risk(s).level === "alto").length,
      faltas: g.students.filter(s => s.counts && s.counts.falta > CONFIG.FALTAS_UMBRAL).length,
      sinNota: parciales.length ? g.students.filter(sinNota).length : 0
    };
    const chipDefs = [
      { key: "all", label: "Todos", icon: "people" },
      { key: "risk", label: "En riesgo", icon: "exclamation-triangle" },
      { key: "faltas", label: "+4 faltas", icon: "calendar-x" },
      { key: "sinNota", label: "Sin calificar parcial", icon: "journal-x", disabled: !parciales.length, hint: parciales.length ? null : "No hay parciales definidos en Ponderaciones" }
    ];
    const chips = chipDefs.map(d => h("button", {
      type: "button", class: `btn btn-sm triage-chip ${Admin._attFilter === d.key || (!Admin._attFilter && d.key === "all") ? "active" : ""}`,
      disabled: d.disabled || undefined, title: d.hint || d.label,
      "aria-label": d.label,
      "aria-pressed": String(Admin._attFilter === d.key || (!Admin._attFilter && d.key === "all")),
      onclick: e => {
        Admin._attFilter = d.key;
        chips.forEach(c => { c.classList.toggle("active", c === e.currentTarget); c.setAttribute("aria-pressed", String(c === e.currentTarget)); });
        draw();
      }
    }, icon(d.icon), h("span", { class: "apk-button-label", text: d.label }), h("span", { class: "badge text-bg-light border", text: counts[d.key] })));
    const viewButton = (id, iconName, label, title) => h("button", {
      class: `btn btn-sm apk-mobile-icon-button ${view === id ? "btn-dark" : "btn-outline-secondary"}`,
      type: "button",
      title,
      "aria-label": title,
      "aria-pressed": String(view === id),
      onclick: () => { Prefs.set("attView", id); Admin.renderTab(); }
    }, icon(iconName, "me-1"), h("span", { class: "apk-button-label", text: label }));
    const captureButton = h("button", {
      class: `btn btn-sm apk-mobile-icon-button ${Admin.captureMode ? "btn-warning" : "btn-outline-primary"}`,
      type: "button",
      title: Admin.captureMode ? "Terminar captura de calificaciones" : "Capturar calificaciones",
      "aria-label": Admin.captureMode ? "Terminar captura de calificaciones" : "Capturar calificaciones",
      "aria-pressed": String(Admin.captureMode),
      onclick: async () => {
        if (Admin.captureMode && !(await Admin.leaveCapture())) return;
        Admin.captureMode = !Admin.captureMode;
        Admin.renderTab();
      }
    }, icon(Admin.captureMode ? "check2" : "pencil-square", "me-1"), h("span", { class: "apk-button-label", text: Admin.captureMode ? "Terminar captura" : "Capturar calificaciones" }));
    const exportButton = h("button", {
      class: "btn btn-sm btn-outline-secondary apk-mobile-icon-button",
      type: "button",
      title: "Abrir el modal de exportación e importación",
      "aria-label": "Exportar o importar calificaciones",
      onclick: () => {
        if (Admin.dirty.size) return UI.toast("warning", "Guarda las calificaciones pendientes antes de exportar o importar.");
        Admin.exportModal();
      }
    }, icon("box-arrow-up", "me-1"), h("span", { class: "apk-button-label", text: "Exportar" }));
    refreshCapture();

    const viewButtons = h("div", { class: "apk-att-view-control" },
      h("span", { class: "small fw-semibold text-body-secondary", text: "Vista del reporte" }),
      h("div", { class: "btn-group apk-view-buttons", role: "group", "aria-label": "Vista de asistencia y calificaciones" },
        viewButton("all", "table", "Todo", "Mostrar asistencia y calificaciones"),
        viewButton("grades", "percent", "Ponderaciones", "Mostrar solo los campos de calificación")));
    const addStudentButton = h("button", {
      class: "btn btn-sm btn-outline-primary apk-mobile-icon-button", type: "button", title: "Agregar un alumno al grupo",
      "aria-label": "Agregar un alumno al grupo",
      onclick: async () => { if (await Admin.leaveCapture()) { Admin.renderTab(); Admin.addStudentModal(); } }
    }, icon("person-plus", "me-1"), h("span", { class: "apk-button-label", text: "Nuevo alumno" }));
    Admin.toolbar(content).replaceChildren(h("div", { class: "apk-att-toolbar" },
      h("div", { class: "apk-att-control-row" },
        Admin.searchBox("Buscar nombre o cuenta…", draw, Admin._attQuery || ""),
        viewButtons),
      h("div", { class: "apk-row-count" }, rowCount),
      h("div", { class: "apk-action-grid" }, captureButton, exportButton, addStudentButton),
      saveBtn ? h("div", { class: "apk-capture-save" }, saveBtn) : null,
      h("div", { class: "apk-triage-row" },
        h("span", { class: "apk-triage-label fw-semibold text-body-secondary", text: "Necesitan atención:" }), ...chips)));

    tableHead.replaceChildren(view === "grades"
      ? h("tr", {}, sortTh("nombre", "Alumno", "text-start apk-matrix-student-head"),
        orderedComponents.map(componentTh),
        sortTh("final", "Calificación", "cap-final", "Promedio actual de los componentes evaluados", -1),
        sortTh("siae", "SIAE", "cap-entera", siaeTitle, -1))
      : h("tr", {}, sortTh("nombre", "Alumno", "text-start apk-matrix-student-head"),
        sortTh("riesgo", icon("exclamation-triangle"), "risk-col", "Riesgo: promedio menor a 6, más de 4 faltas o 3 faltas seguidas", -1),
        sortTh("faltas", "F", "", "Faltas", -1), sortTh("justificantes", "J", "", "Justificantes", -1), sortTh("asistencia", "%", "", "Porcentaje de asistencia"),
        dateCols.map(x => th(x.d.label)),
        otherCols.map(x => linkTh(x.o.label)),
        standaloneComponents.map(componentTh),
        sortTh("final", "Calificación", "cap-final", "Promedio actual de los componentes evaluados", -1),
        sortTh("siae", "SIAE", "cap-entera", siaeTitle, -1)));
    draw();
    content.replaceChildren(
      h("div", { class: `table-wrap apk-att-table-wrap ${Admin.captureMode ? "apk-mobile-capture-active" : ""}` }, table),
      mobileCaptureList
    );
  },

  exportModal() {
    let modal;
    const run = action => {
      $("modal-generic").addEventListener("hidden.bs.modal", action, { once: true });
      modal.close();
    };
    const option = (iconName, title, description, action, cls = "btn-outline-secondary", disabled = false) => h("button", {
      class: `btn ${cls} w-100 text-start p-3`,
      type: "button",
      disabled: disabled || undefined,
      onclick: () => run(action)
    }, h("span", { class: "d-flex align-items-start gap-3" },
      icon(iconName, "fs-5"),
      h("span", {}, h("span", { class: "d-block fw-semibold", text: title }), h("span", { class: "d-block small opacity-75", text: description }))));
    const fileInput = h("input", {
      type: "file",
      accept: ".xlsx",
      class: "visually-hidden",
      onchange: e => {
        const file = e.target.files[0];
        e.target.value = "";
        if (!file) return;
        $("modal-generic").addEventListener("hidden.bs.modal", () => Admin.importGroupTemplate(file), { once: true });
        modal.close();
      }
    });
    const hasStudents = Admin.group.students.length > 0;
    const importOption = h("label", { class: "btn btn-outline-secondary w-100 text-start p-3" },
      h("span", { class: "d-flex align-items-start gap-3" }, icon("file-earmark-arrow-up", "fs-5"),
        h("span", {}, h("span", { class: "d-block fw-semibold", text: "Importar plantilla Excel" }),
          h("span", { class: "d-block small", text: "Cargar las calificaciones desde la plantilla descargada." }))),
      fileInput);
    modal = UI.modal({
      title: [icon("box-arrow-up", "me-2"), `Exportar · ${Admin.group.group.label}`],
      body: h("div", { class: "vstack gap-2" },
        option("send-check", "Exportar a PSI", "Preparar las sugerencias del grupo para PSI.", () => Admin.psiModal(), "btn-outline-success"),
        option("file-earmark-spreadsheet", hasStudents ? "Plantilla de calificaciones" : "Plantilla para alumnos",
          hasStudents ? "Descargar la plantilla de calificaciones del grupo." : "Descargar la plantilla para inscribir alumnos.",
          () => Admin.groupTemplate()),
        importOption,
        option("table", "Reporte del grupo · Excel", "Exportar la estructura completa de Reporte_, con grupo, materia y fecha.", () => Admin.exportGroup(),
          "btn-outline-primary", !Admin.group.attendance)
      ),
      footer: [h("button", { class: "btn btn-secondary", type: "button", "data-bs-dismiss": "modal", text: "Cerrar" })],
      size: "modal-lg"
    });
  },

  /** Descarga el contenido de Reporte_ en el orden original, sin indicadores ni comentarios de la interfaz. */
  exportGroup() {
    const g = Admin.group;
    const att = g.attendance;
    if (!att) return UI.toast("warning", "Este grupo no tiene una hoja Reporte_ para exportar.");
    const fallbackColumns = [
      { kind: "account", order: 0, label: "Cuenta" },
      { kind: "name", order: 1, label: "Nombre" },
      ...att.dates.map((d, i) => ({ kind: "date", dataIndex: i, order: i + 2, key: d.key })),
      ...att.others.map((o, i) => ({ kind: "other", dataIndex: i, order: att.dates.length + i + 2, label: o.label }))
    ];
    const columns = (Array.isArray(att.columns) ? att.columns : fallbackColumns).slice().sort((a, b) => a.order - b.order);
    const now = new Date();
    const rows = [
      [{ v: "Reporte del grupo", s: "head" }],
      ["Grupo", g.group.group || g.group.label],
      ["Materia", g.group.courseName || g.group.label],
      ["Ciclo", g.group.ciclo || ""],
      ["Fecha de exportación", now.toLocaleString("es-MX")],
      [],
      columns.map(c => ({ v: c.kind === "date" ? c.key : c.label, s: "head" }))
    ];
    const studentsByAccount = new Map(g.students.map(s => [s.cuenta, s]));
    const reportStudents = Array.isArray(att.order)
      ? att.order.map(cuenta => studentsByAccount.get(cuenta)).filter(Boolean)
      : g.students;
    reportStudents.forEach(s => rows.push(columns.map(c => {
      if (c.kind === "account") return s.cuenta;
      if (c.kind === "name") return s.attendanceName || "";
      if (c.kind === "date") return s.statuses[c.dataIndex] || "";
      return s.others[c.dataIndex] || "";
    })));
    const widths = [16, 38, ...columns.map(() => 16)];
    Xlsx.download(Xlsx.write([{ name: "Reporte_grupo", rows, widths }]), "Reporte_grupo.xlsx");
  },

  psiModal() {
    const g = Admin.group;
    const manual = g.components.filter(c => isGradeInputComponent(c) || c.tipo === "examen");
    const auto = manual.find(c => /tarea|teams|activ|sello|ejercicio/i.test(c.nombre));
    const opts = { tareas: auto ? auto.id : "none", extra: false, dejoN: 3, components: g.components };
    // Parciales disponibles como fuente de la calificación a exportar.
    const parciales = g.components.filter(c => (isGradeInputComponent(c) || c.tipo === "examen") && /parcial/i.test(c.nombre));
    const fuentes = parciales.length ? parciales : manual;
    const conNota = c => g.students.some(st => st.items[c.id] && st.items[c.id].score10 !== null && st.items[c.id].score10 !== undefined);
    opts.fuente = (fuentes.find(conNota) || fuentes[0] || {}).id || "";

    const tareasSel = h("select", { class: "form-select form-select-sm", id: "psi-tareas" },
      manual.map(c => h("option", { value: c.id, selected: opts.tareas === c.id, text: c.nombre })),
      h("option", { value: "none", selected: opts.tareas === "none", text: "No se dejan tareas" }));
    const extra = h("input", { class: "form-check-input", type: "checkbox", id: "psi-extra" });
    const fuenteSel = h("select", { class: "form-select form-select-sm", id: "psi-fuente" },
      h("option", { value: "", text: "Promedio actual (lo evaluado)" }),
      fuentes.map(c => h("option", { value: c.id, selected: opts.fuente === c.id, text: c.nombre })));
    const pad = n => String(n).padStart(2, "0");
    const now = new Date();
    const fecha = h("input", { type: "date", class: "form-control form-control-sm", id: "psi-fecha", value: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` });
    const tipo = h("select", { class: "form-select form-select-sm", id: "psi-tipo" }, h("option", { value: "0", text: "Parcial" }), h("option", { value: "1", text: "Final" }));
    const obsTxt = h("textarea", { class: "form-control form-control-sm", rows: "3", id: "psi-obs" });
    const accTxt = h("textarea", { class: "form-control form-control-sm", rows: "3", id: "psi-acc" });
    let edited = false;
    [obsTxt, accTxt].forEach(t => t.addEventListener("input", () => { edited = true; refreshCode(); }));
    fecha.addEventListener("change", () => refreshCode());
    tipo.addEventListener("change", () => {
      // Parcial -> la calificación de ese parcial; Final -> el promedio actual.
      if (tipo.value === "0" && !fuenteSel.value) {
        const f = fuentes.find(conNota) || fuentes[0];
        if (f) fuenteSel.value = f.id;
      } else if (tipo.value === "1") fuenteSel.value = "";
      draw();
    });
    let lastRows = [];
    const refreshCode = () => {
      code.value = Psi.script(lastRows, {
        label: g.group.label, grupo: g.psi ? g.psi.grupo : "", periodo: g.psi ? g.psi.periodo : g.group.ciclo,
        header: { fecha: fecha.value, tipo: tipo.value, obs: obsTxt.value.trim(), acc: accTxt.value.trim() }
      });
    };
    const body = h("div");
    const code = h("textarea", { class: "form-control mono small", rows: "6", readonly: true, "aria-label": "Código JS" });

    const draw = () => {
      opts.tareas = tareasSel.value;
      opts.extra = extra.checked;
      opts.fuente = fuenteSel.value;
      const rows = g.students.map(st => Psi.suggest(st, opts));
      lastRows = rows;
      if (!edited) {
        const t = Psi.groupText(rows, g);
        obsTxt.value = t.obs;
        accTxt.value = t.acc;
      }
      refreshCode();

      const count = k => rows.filter(x => x.r === k).length;
      const fuenteNombre = (fuentes.find(c => c.id === opts.fuente) || {}).nombre || "";
      const sinNota = rows.filter(x => x.sinNota).length;
      body.replaceChildren(
        sinNota ? h("div", { class: "alert alert-warning py-2 small mb-2" }, icon("exclamation-triangle", "me-1"), `${sinNota} alumno(s) sin calificación en ${fuenteNombre}: en PSI su avance quedará vacío. Captúrala en Asistencia antes de exportar.`) : null,
        h("div", { class: "d-flex flex-wrap gap-2 mb-2" }, ["3", "2", "1", "0"].map(k => h("span", { class: `badge ${Psi.RIESGO[k][1]}`, text: `Riesgo ${Psi.RIESGO[k][0]}: ${count(k)}` }))),
        h("div", { class: "table-wrap auto-h", style: { maxHeight: "48vh" } }, h("table", { class: "table table-sm table-cch mb-0" },
          h("thead", {}, h("tr", {}, ["Cuenta", "Nombre", "Avance", "% Asist.", "Tareas", "Dificultades", "Asistencias", "Riesgo", "Derivación"].map((t, i) => h("th", { class: i === 0 ? "sticky-col" : i === 1 ? "text-start sticky-col sticky-name" : i === 8 ? "text-start" : "", text: t })))),
          h("tbody", {}, rows.map(x => h("tr", {},
            h("td", { class: "mono sticky-col cuenta-cell", text: x.cuenta }),
            h("td", { class: "text-start name-cell sticky-col sticky-name", title: x.nombre, text: x.nombre }),
            h("td", { class: x.c === "NP" || Number(x.c) < 6 ? "text-danger fw-bold" : "fw-semibold", title: x.sinNota ? `Sin calificación en ${x.gradeLabel}` : x.gradeLabel, text: x.c || "—" }),
            h("td", { text: x.a === null ? "—" : `${x.a}%` }),
            h("td", { text: Psi.TAREAS[x.t] }),
            h("td", { text: x.d || "—" }),
            h("td", { class: x.s && x.s !== "Asiste siempre" ? "text-danger" : "", text: x.s || "—" }),
            h("td", {}, h("span", { class: `badge ${Psi.RIESGO[x.r][1]}`, text: Psi.RIESGO[x.r][0] })),
            h("td", { class: "text-start" }, Object.keys(x.m).length
              ? Object.keys(x.m).map(k => h("span", { class: "badge text-bg-light border me-1", title: x.m[k], text: Psi.AREAS[k] }))
              : h("span", { class: "text-body-secondary", text: "—" }))))))));
    };
    tareasSel.addEventListener("change", draw);
    extra.addEventListener("change", draw);
    fuenteSel.addEventListener("change", draw);
    draw();

    const copy = h("button", { class: "btn btn-success", type: "button" }, icon("clipboard", "me-1"), "Copiar JS");
    copy.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(code.value); }
      catch (e) { code.select(); document.execCommand("copy"); }
      UI.toast("success", "JS copiado. Pégalo en la consola de PSI.");
    });
    const download = h("button", { class: "btn btn-outline-secondary", type: "button" }, icon("download", "me-1"), ".js");
    download.addEventListener("click", () => {
      const url = URL.createObjectURL(new Blob([code.value], { type: "text/javascript" }));
      const a = h("a", { href: url }); a.download = `psi_${(g.psi && g.psi.grupo) || "grupo"}_${new Date().toISOString().slice(0, 10)}.js`;
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
    });

    UI.modal({
      title: [icon("send-check", "me-2"), `Exportar a PSI · ${g.group.label}`],
      size: "modal-xl",
      body: h("div", {},
        h("div", { class: "row g-2 align-items-end mb-3" },
          h("div", { class: "col-12 col-md-3" }, h("div", { class: "small text-body-secondary", text: "Grupo PSI · periodo" }), h("div", { class: "fw-semibold mono", text: `${g.psi ? g.psi.grupo : "—"} · ${g.psi ? g.psi.periodo : g.group.ciclo}` })),
          h("div", { class: "col-12 col-md-5" }, h("label", { class: "form-label small mb-1", for: "psi-fuente", text: "Calificación a exportar (Avance)" }), fuenteSel),
          h("div", { class: "col-12 col-md-4" }, h("label", { class: "form-label small mb-1", for: "psi-tareas", text: "«Entrega tareas» según" }), tareasSel)),
        h("div", { class: "row g-2 align-items-end mb-3" },
          h("div", { class: "col-6 col-md-3" }, h("label", { class: "form-label small mb-1", for: "psi-fecha", text: "Fecha de registro" }), fecha),
          h("div", { class: "col-6 col-md-3" }, h("label", { class: "form-label small mb-1", for: "psi-tipo", text: "Tipo de registro" }), tipo),
          h("div", { class: "col-12 col-md-6" }, h("div", { class: "form-check" }, extra, h("label", { class: "form-check-label small", for: "psi-extra", text: "Sugerir actividad extracurricular a destacados (≥ 9)" })))),
        h("div", { class: "row g-2 mb-3" },
          h("div", { class: "col-12 col-md-6" }, h("label", { class: "form-label small mb-1", for: "psi-obs", text: "Observaciones generales (editable)" }), obsTxt),
          h("div", { class: "col-12" }, h("label", { class: "form-label small mb-1", for: "psi-acc", text: "Acciones a realizar (editable)" }), accTxt)),
        body,
        h("details", { class: "mt-3" }, h("summary", { class: "small text-body-secondary", text: "Ver código y reglas" }),
          h("ul", { class: "small mt-2" },
            h("li", { text: "Avance: la calificación elegida arriba (entero sin redondear, 5–10); NP si nunca se presentó; vacío si el alumno no tiene calificación en ese parcial." }),
            h("li", { text: "Asistencias: >3 faltas → «Más de tres faltas»; 3 faltas seguidas al final → «Dejó de asistir»; 0 asistencias → «Nunca se presentó»." }),
            h("li", { text: "Tareas: ≥ 8 SI · 5–7.9 OCASIONALMENTE · < 5 NO." }),
            h("li", { text: "Dificultades: Psicoemocional si tus comentarios lo mencionan; Académico si promedio < 6 o no entrega tareas." }),
            h("li", { text: "Riesgo: suma de promedio, faltas, tareas y comentarios → Ninguno / Bajo / Medio / Alto." }),
            h("li", { text: "Derivación: Tutoría (faltas), Asesoría (promedio < 6, con el rubro más bajo), Psicopedagogía (comentarios)." })),
          code),
        h("ol", { class: "small text-body-secondary mt-3 mb-0" },
          h("li", {}, "Abre en PSI la captura del grupo ", h("b", { text: g.psi ? g.psi.grupo : "" }), "."),
          h("li", { text: "Presiona F12 → pestaña Consola (si Chrome lo pide, escribe «allow pasting»)." }),
          h("li", { text: "Pega el JS, presiona Enter, revisa y ajusta lo que quieras, y presiona Guardar." }))),
      footer: [download, copy]
    });
  },

  /** Ponderación en un modal (desde el encabezado de Asistencia). focusId = componente a resaltar. */
  weightsModal(focusId) {
    const body = h("div");
    let m;
    Admin.tabWeights(body, { modal: true, focusId, onSaved: () => m && m.close() });
    m = UI.modal({ title: [icon("sliders", "me-2"), `Ponderación · ${Admin.group.group.label}`], body, size: "modal-xl" });
    if (focusId) setTimeout(() => {
      const row = body.querySelector(`[data-comp-row="${focusId}"]`);
      if (row) { row.scrollIntoView({ block: "center" }); row.classList.add("flash"); }
    }, 350);
  },

  async columnsModal() {
    const g = Admin.group;
    const body = h("div");
    UI.loading(body);
    const save = h("button", { class: "btn btn-primary", type: "button", disabled: true }, icon("save", "me-1"), "Guardar y actualizar reporte");
    const m = UI.modal({ title: [icon("layout-three-columns", "me-2"), `Columnas · ${g.group.label}`], body, size: "modal-lg", footer: [save] });
    let info;
    try { info = await Api.call("columnsInfo", { idCurso: g.group.id }, "admin"); }
    catch (error) { if (error.code !== "AUTH") body.replaceChildren(UI.empty("exclamation-octagon", error.message)); return; }

    const key = l => l ? `${l.tipo}|${l.ref || ""}` : "";
    const originalOrder = info.columns.map(c => c.name).join("|");
    let changedSheet = false;           // se borró o agregó una columna (ya está en la hoja)
    const notice = h("div");            // aviso en línea (los confirm abrirían otro modal)
    const tbody = h("tbody");

    const makeRow = c => {
      const state = { name: c.name, visible: c.visible, link: c.link || c.suggested || null };
      const sel = h("select", { class: "form-select form-select-sm", "aria-label": `Enlace de ${c.name}`, onchange: e => {
        const o = info.options.find(x => key(x) === e.target.value);
        state.link = o ? { tipo: o.tipo, ref: o.ref } : null;
      } },
        h("option", { value: "", text: "— Sin enlace (se queda como está en la hoja) —" }),
        info.options.map(o => h("option", { value: key(o), selected: key(o) === key(state.link), text: o.label })));
      const actions = h("td", { class: "text-nowrap" });
      const tr = h("tr", {},
        h("td", { class: "text-start fw-semibold", text: c.name }),
        h("td", { class: "text-start", style: { minWidth: "240px" } }, sel,
          !c.link && c.suggested ? h("div", { class: "small text-success mt-1" }, icon("magic", "me-1"), "Sugerido; se aplica al guardar") : null),
        actions);
      return { state, tr, actions };
    };
    const rows = info.columns.map(makeRow);

    const removeColumn = async (row, btn, force = false) => {
      notice.replaceChildren();
      try {
        const r = await UI.busy(btn, () => Api.call("deleteReportColumn", { idCurso: g.group.id, name: row.state.name, force }, "admin"));
        if (r.needsConfirm) {
          const yes = h("button", { class: "btn btn-sm btn-danger", type: "button" }, icon("trash", "me-1"), "Sí, borrar");
          yes.addEventListener("click", () => removeColumn(row, yes, true));
          notice.replaceChildren(h("div", { class: "alert alert-warning d-flex flex-wrap align-items-center gap-2 py-2", role: "alert" },
            icon("exclamation-triangle"), h("span", {}, h("b", { text: r.message }), " Se borrará también de la hoja Reporte_ y no se puede deshacer."),
            h("div", { class: "ms-auto d-flex gap-1" }, h("button", { class: "btn btn-sm btn-outline-secondary", type: "button", text: "Cancelar", onclick: () => notice.replaceChildren() }), yes)));
          notice.scrollIntoView({ block: "nearest" });
          return;
        }
        rows.splice(rows.indexOf(row), 1);
        changedSheet = true;
        drawRows();
        UI.toast("success", r.message, r.componentRemoved ? 9000 : 4000);
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    };

    const drawRows = () => {
      rows.forEach((row, i) => {
        const move = d => { [rows[i], rows[i + d]] = [rows[i + d], rows[i]]; drawRows(); };
        const del = h("button", { class: "btn btn-sm btn-outline-danger ms-1", type: "button", title: `Borrar «${row.state.name}» de la hoja` }, icon("trash"));
        del.addEventListener("click", () => removeColumn(row, del));
        row.actions.replaceChildren(
          h("button", { class: "btn btn-sm btn-outline-secondary", type: "button", title: "Mover a la izquierda", "aria-label": "Subir", disabled: i === 0, onclick: () => move(-1) }, icon("arrow-up")),
          h("button", { class: "btn btn-sm btn-outline-secondary ms-1", type: "button", title: "Mover a la derecha", "aria-label": "Bajar", disabled: i === rows.length - 1, onclick: () => move(1) }, icon("arrow-down")),
          del);
      });
      tbody.replaceChildren(...rows.map(r => r.tr));
    };
    drawRows();

    // Agregar columna (se escribe de inmediato en la hoja, al final, como Visible)
    const newName = h("input", { class: "form-control form-control-sm", placeholder: "Nueva columna (ej. Parcial 4, SIAE)", maxlength: "40", "aria-label": "Nombre de la nueva columna" });
    const addBtn = h("button", { class: "btn btn-sm btn-outline-primary", type: "button" }, icon("plus-lg", "me-1"), "Agregar columna");
    addBtn.addEventListener("click", async () => {
      const name = newName.value.trim();
      if (!name) return newName.focus();
      try {
        const r = await UI.busy(addBtn, () => Api.call("addReportColumn", { idCurso: g.group.id, name, component: withComp.checked }, "admin"));
        if (r.link) info.options.unshift({ tipo: r.link.tipo, ref: r.link.ref, label: r.link.label });
        rows.push(makeRow({ name, visible: true, link: r.link ? { tipo: r.link.tipo, ref: r.link.ref } : null, suggested: null }));
        changedSheet = true;
        newName.value = "";
        drawRows();
        UI.toast("success", r.message);
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });
    newName.addEventListener("keydown", e => { if (e.key === "Enter") addBtn.click(); });
    const withComp = h("input", { class: "form-check-input", type: "checkbox", id: "col-with-comp", checked: true });

    const dates = info.dates.map(d => ({ key: d.key, visible: d.visible }));

    body.replaceChildren(
      h("p", { class: "small text-body-secondary" }, "Hoja ", h("b", { text: info.sheetName }), ". La tabla del profesor muestra todas las columnas. Al enlazar, la columna se llena sola con los datos de la web. ",
        "↑ ↓ cambian el orden en la hoja al guardar; 🗑 borra la columna de la hoja al momento (si tiene datos te pregunta antes) y, si es de un componente, también lo quita de la ponderación."),
      notice,
      h("div", { class: "table-wrap auto-h mb-2" }, h("table", { class: "table table-sm table-cch mb-0" },
        h("thead", {}, h("tr", {}, h("th", { class: "text-start", text: "Columna" }), h("th", { class: "text-start", text: "Se llena con" }), h("th", { text: "Orden / borrar" }))),
        tbody)),
      h("div", { class: "d-flex flex-wrap align-items-center gap-3 mb-3" },
        h("div", { class: "input-group input-group-sm", style: { maxWidth: "420px" } }, newName, addBtn),
        h("div", { class: "form-check small mb-0" }, withComp, h("label", { class: "form-check-label", for: "col-with-comp", text: "Crear también su componente en Ponderación (0 %)" }))));

    $("modal-generic").addEventListener("hidden.bs.modal", () => { if (changedSheet && !saved) Admin.loadGroup(); }, { once: true });
    let saved = false;
    save.disabled = false;
    save.addEventListener("click", async () => {
      const order = rows.map(x => x.state.name);
      try {
        const r = await UI.busy(save, () => Api.call("saveColumns", {
          idCurso: g.group.id, columns: rows.map(x => x.state), dates,
          order: order.join("|") === originalOrder ? [] : order
        }, "admin"));
        saved = true;
        UI.toast("success", r.message, 7000);
        m.close();
        Admin.loadGroup();
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });
  },

  addStudentModal() {
    const g = Admin.group;
    const cuenta = h("input", { class: "form-control mono", id: "ns-cuenta", inputmode: "numeric", maxlength: "10" });
    const nombre = h("input", { class: "form-control", id: "ns-nombre", maxlength: "80", placeholder: "Vacío = se toma de Students si ya existe" });
    const email = h("input", { class: "form-control", id: "ns-email", type: "email", placeholder: "opcional" });
    const status = h("select", { class: "form-select", id: "ns-status" }, (g.statuses || []).map(x => h("option", { value: x.value, text: x.label })));
    const ok = h("button", { class: "btn btn-primary", type: "button" }, icon("person-plus", "me-1"), "Inscribir");
    const m = UI.modal({
      title: `Inscribir en ${g.group.label}`,
      body: h("div", { class: "vstack gap-2" },
        h("div", {}, h("label", { class: "form-label small", for: "ns-cuenta", text: "Número de cuenta" }), cuenta),
        h("div", {}, h("label", { class: "form-label small", for: "ns-nombre", text: "Nombre" }), nombre),
        h("div", {}, h("label", { class: "form-label small", for: "ns-email", text: "Correo" }), email),
        h("div", {}, h("label", { class: "form-label small", for: "ns-status", text: "Estatus" }), status)),
      footer: [h("button", { class: "btn btn-secondary", type: "button", "data-bs-dismiss": "modal", text: "Cancelar" }), ok]
    });
    ok.addEventListener("click", async () => {
      try {
        const r = await UI.busy(ok, () => Api.call("addStudent", { idCurso: g.group.id, cuenta: cuenta.value, nombre: nombre.value, email: email.value, status: status.value }, "admin"));
        UI.toast("success", r.message); m.close(); Admin.loadGroup();
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });
  },

  /* ---------------- Pestaña: Pase de lista ---------------- */
  rollDate: null,

  tabRollCall(content) {
    const g = Admin.group;
    if (!g.group.sheet) {
      content.replaceChildren(UI.empty("calendar-x", "Este grupo no tiene hoja Reporte_ ligada. Lígala en la pestaña «Grupos»."));
      return;
    }
    const pad = n => String(n).padStart(2, "0");
    const now = new Date();
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const date = Admin.rollDate && Admin.rollDate <= today ? Admin.rollDate : today;

    // Estado actual de esa fecha (si ya existe la columna)
    const dates = g.attendance ? g.attendance.dates : [];
    const di = dates.findIndex(d => d.key === date);
    const original = {};
    g.students.forEach(s => {
      const v = di === -1 ? "" : (s.statuses[di] || "");
      const key = Fmt.normalize(v);
      original[s.cuenta] = key === "asistencia" ? "Asistencia"
        : key === "falta" ? "Falta"
        : key.startsWith("justific") ? "Justificante" : "";
    });
    // El borrador sobrevive a redibujar (girar el celular, cambiar de pestaña)
    const draftKey = `${g.group.id}|${date}`;
    const marks = Admin.rollDraft && Admin.rollDraft.key === draftKey ? Admin.rollDraft.marks : Object.assign({}, original);
    Admin.rollDraft = { key: draftKey, marks };
    const mobile = ES_APK || Mobile.is();
    const size = mobile ? "btn-lg" : "btn-sm";

    const OPTIONS = [
      { v: "Asistencia", k: "✓", icon: "check-lg", cls: "success" },
      { v: "Falta", k: "✕", icon: "x-lg", cls: "danger" },
      { v: "Justificante", k: "J", icon: "file-earmark-medical", cls: "info" }
    ];

    const counter = h("span", { class: "small text-body-secondary" });
    const saveBtn = h("button", { class: `btn ${mobile ? "btn-primary flex-grow-1" : "btn-sm btn-primary"}`, type: "button" });
    const refresh = () => {
      const changed = g.students.filter(s => marks[s.cuenta] !== original[s.cuenta]).length;
      const c = { Asistencia: 0, Falta: 0, Justificante: 0, "": 0 };
      g.students.forEach(s => { c[marks[s.cuenta]]++; });
      counter.textContent = `✓ ${c.Asistencia} · ✗ ${c.Falta} · J ${c.Justificante} · sin marcar ${c[""]}`;
      saveBtn.replaceChildren(icon("save", "me-1"), `Guardar (${changed})`);
      saveBtn.disabled = !changed;
    };

    const tbody = h("tbody");
    const paintRow = (tr, cuenta) => {
      tr.classList.toggle("unmarked", !marks[cuenta]);
      tr.querySelectorAll(".roll-btns .btn").forEach(b => {
        const opt = OPTIONS.find(o => o.v === b.dataset.v);
        const on = marks[cuenta] === opt.v;
        b.className = `btn ${mobile ? "roll-icon-btn" : size} ${on ? "btn-" + opt.cls : "btn-outline-" + opt.cls}`;
        b.setAttribute("aria-pressed", String(on));
      });
    };
    const list = h("div", { class: "roll-list" });
    const mobileItem = s => {
      const faltas = s.counts ? s.counts.falta : 0;
      const item = h("article", { class: "roll-card apk-roll-student" },
        h("div", { class: "apk-roll-student-info" },
          h("div", { class: "fw-semibold roll-name", title: s.nombre || s.cuenta, text: s.nombre || s.cuenta }),
          h("div", { class: "roll-student-details" },
            h("span", { class: "small mono text-body-secondary", text: s.cuenta }),
            h("span", { class: `badge ${faltas > CONFIG.FALTAS_UMBRAL ? "text-bg-danger" : "text-bg-light border"}`, text: `${faltas} falta${faltas === 1 ? "" : "s"}` }))),
        h("div", { class: "btn-group roll-btns roll-icons apk-roll-student-actions", role: "group", "aria-label": `Asistencia de ${s.nombre || s.cuenta}` },
            OPTIONS.map(o => h("button", {
              type: "button", class: "btn roll-icon-btn", dataset: { v: o.v }, title: o.v, "aria-label": `${o.v}: ${s.nombre || s.cuenta}`,
              onclick: () => { marks[s.cuenta] = marks[s.cuenta] === o.v ? "" : o.v; paintRow(item, s.cuenta); refresh(); }
            }, h("span", { class: "roll-icon-symbol", text: o.k })))));
      paintRow(item, s.cuenta);
      return item;
    };
    let query = "";
    const rowCount = Rows.counter();
    const draw = (q = query) => {
      query = q;
      const shown = Rows.sort(g.students.filter(s => Rows.match(q, s.nombre, s.cuenta)), Admin.sorts.roll, { nombre: s => s.nombre, cuenta: s => s.cuenta });
      Rows.count(rowCount, shown.length, g.students.length, "alumnos");
      if (mobile) { list.replaceChildren(...shown.map(mobileItem)); return; }
      tbody.replaceChildren(...shown
        .map(s => {
          const cuenta = h("td", { class: "sticky-col cuenta-cell", text: s.cuenta });
          Parts.applyFaltas(cuenta, s.counts && s.counts.falta);
          const tr = h("tr", { class: "roll-row" }, cuenta, Admin.nameCell(s),
            h("td", {}, h("div", { class: "btn-group roll-btns", role: "group", "aria-label": `Asistencia de ${s.nombre || s.cuenta}` },
              OPTIONS.map(o => h("button", {
                type: "button", class: "btn btn-sm", dataset: { v: o.v }, title: o.v,
                onclick: () => { marks[s.cuenta] = marks[s.cuenta] === o.v ? "" : o.v; paintRow(tr, s.cuenta); refresh(); }
              }, o.k)))));
          paintRow(tr, s.cuenta);
          return tr;
        }));
    };
    draw();
    refresh();

    const dateInput = h("input", { type: "date", class: "form-control form-control-sm", value: date, max: today, "aria-label": "Fecha", style: { width: "auto" } });
    dateInput.addEventListener("change", async () => {
      const changed = g.students.some(s => marks[s.cuenta] !== original[s.cuenta]);
      if (changed && !(await UI.confirm("Tienes cambios sin guardar en esta fecha. ¿Descartarlos?", { okText: "Descartar", danger: true }))) {
        dateInput.value = date; return;
      }
      Admin.rollDate = dateInput.value || today;
      Admin.rollDraft = null;
      Admin.renderTab();
    });

    const allPresent = h("button", {
      class: "btn btn-sm btn-outline-success", type: "button",
      onclick: () => { g.students.forEach(s => { if (!marks[s.cuenta]) marks[s.cuenta] = "Asistencia"; }); draw(); refresh(); }
    }, icon("check2-all", "me-1"), "Sin marcar → Asistencia");

    saveBtn.addEventListener("click", async () => {
      const list = g.students.filter(s => marks[s.cuenta] !== original[s.cuenta]).map(s => ({ cuenta: s.cuenta, status: marks[s.cuenta] }));
      try {
        const r = await UI.busy(saveBtn, () => Api.call("saveRollCall", { idCurso: g.group.id, date: dateInput.value, marks: list }, "admin"));
        UI.toast("success", r.message);
        Admin.rollDate = dateInput.value;
        Admin.rollDraft = null;
        Admin.loadGroup();
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });

    if (mobile) {
      // Celular: tarjetas a todo el ancho y barra fija abajo con el contador y Guardar
      dateInput.style.width = "100%";
      Admin.toolbar(content).replaceChildren(h("div", { class: "vstack gap-2" },
        h("div", { class: "d-flex gap-2" }, h("div", { class: "flex-grow-1" }, dateInput), allPresent),
        h("div", { class: "d-flex align-items-center gap-2" }, Admin.searchBox("Buscar nombre o cuenta…", draw), rowCount)));
      content.replaceChildren(...kids(
        di === -1 ? h("div", { class: "alert alert-info py-2 small" }, icon("info-circle", "me-1"), `Se creará la columna del ${Fmt.date(date + "T12:00:00")} al guardar.`) : null,
        list,
        h("div", { class: "roll-savebar" }, h("div", { class: "roll-counter" }, counter), saveBtn)));
      return;
    }

    Admin.toolbar(content).replaceChildren(h("div", { class: "w-100 d-flex flex-wrap align-items-center gap-2" },
      dateInput, Admin.searchBox("Buscar nombre o cuenta…", draw), rowCount, allPresent, counter,
      h("div", { class: "ms-auto" }, saveBtn)));

    content.replaceChildren(...kids(
      di === -1 ? h("div", { class: "alert alert-info py-2 small" }, icon("info-circle", "me-1"), `Aún no hay columna del ${Fmt.date(date + "T12:00:00")} en ${g.group.sheet}; se creará al guardar.`) : null,
      h("div", { class: "table-wrap" }, h("table", { class: "table table-bordered table-hover table-cch roll-table" },
        h("thead", {}, h("tr", {}, Rows.head(Admin.sorts.roll, "cuenta", "Cuenta", () => draw(), { cls: "sticky-col" }), Rows.head(Admin.sorts.roll, "nombre", "Nombre", () => draw(), { cls: "text-start sticky-col sticky-name" }), h("th", { text: OPTIONS.map(o => o.k).join(" · ") }))),
        tbody)),
      h("p", { class: "small text-body-secondary mt-2 mb-0", text: "Se guarda en la hoja Reporte_ y en Attendance Log. Toca otra vez para desmarcar." })
    ));
  },

  groupTemplate() {
    if (!Admin.group.students.length) return Admin.studentsTemplate();
    return Admin.gradesTemplate();
  },

  async importGroupTemplate(file) {
    if (!Admin.group.students.length) return Admin.importStudents(file);
    return Admin.importGrades(file);
  },

  /** Plantilla para inscribir alumnos únicamente en el grupo activo. */
  studentsTemplate() {
    const g = Admin.group;
    const statuses = (g.statuses || []).map(x => `${x.value || "(vacío)"} = ${x.label}`).join(" · ");
    const rows = [
      ["Cuenta", "Nombre", "Correo", "Estado"].map(v => ({ v, s: "head" })),
      ["", "", "", ""]
    ];
    const instructions = [
      [{ v: "Plantilla para importar alumnos", s: "head" }],
      [`Grupo de destino: ${g.group.label}`],
      ["La importación se aplicará exclusivamente al grupo activo al momento de cargar el archivo."],
      ["Completa una fila por alumno en la hoja Alumnos. Cuenta y Nombre son obligatorios; Correo y Estado son opcionales."],
      ["Cuenta debe contener solo dígitos. No dupliques cuentas dentro del archivo."],
      [`Estados admitidos: ${statuses || "sin opciones configuradas"}. Usa el valor de Estado; deja la celda vacía para Regular.`],
      ["Máximo 100 alumnos por importación; si son más, divide la lista en varios archivos."],
      ["La hoja Instrucciones no se importa. Guarda como .xlsx y usa General → Exportar → Importar plantilla Excel."]
    ];
    Xlsx.download(Xlsx.write([
      { name: "Alumnos", rows, widths: [18, 38, 38, 20], header: true },
      { name: "Instrucciones", rows: instructions, widths: [110] }
    ]), `Plantilla_alumnos_${Fmt.normalize(g.group.label).replace(/[^a-z0-9]+/g, "_")}.xlsx`);
  },

  /** Valida una plantilla y pide confirmación antes de inscribir en el grupo activo. */
  async importStudents(file) {
    const g = Admin.group;
    let sheets;
    try { sheets = await Xlsx.read(file); }
    catch (error) { return UI.toast("danger", error.message); }

    const key = value => Fmt.normalize(value).replace(/[\s_\-.]+/g, "");
    const sheet = sheets.find(x => key(x.name) === "alumnos") ||
      sheets.find(x => !/instrucciones/i.test(x.name)) || sheets[0];
    if (!sheet) return UI.toast("danger", "El archivo no contiene una hoja de alumnos.");
    const header = (sheet.rows[0] || []).map(value => String(value ?? ""));
    const iCuenta = header.findIndex(value => key(value) === "cuenta");
    const iNombre = header.findIndex(value => key(value) === "nombre");
    const iCorreo = header.findIndex(value => key(value) === "correo" || key(value) === "email");
    const iEstado = header.findIndex(value => key(value) === "estado" || key(value) === "status");
    if (iCuenta === -1 || iNombre === -1 || iCorreo === -1 || iEstado === -1) {
      return UI.toast("danger", `La hoja «${sheet.name}» no parece una plantilla de alumnos. Se requieren las columnas Cuenta, Nombre, Correo y Estado.`);
    }

    const statuses = g.statuses || [];
    const statusFor = raw => {
      const value = String(raw ?? "").trim();
      if (!value) return "";
      const match = statuses.find(item =>
        key(item.value) === key(value) || key(item.label) === key(value));
      return match ? match.value : null;
    };
    const seen = new Set();
    const students = [];
    const issues = [];
    sheet.rows.slice(1).forEach((row, index) => {
      const line = index + 2;
      const rawAccount = row[iCuenta];
      const rawName = row[iNombre];
      const rawEmail = row[iCorreo];
      const rawStatus = row[iEstado];
      if ([rawAccount, rawName, rawEmail, rawStatus].every(value => value === "" || value === null || value === undefined)) return;
      const account = String(rawAccount ?? "").trim().replace(/[\s,]/g, "").replace(/\.0+$/, "");
      const name = String(rawName ?? "").trim();
      const email = String(rawEmail ?? "").trim();
      const status = statusFor(rawStatus);
      const errors = [];
      if (!/^\d+$/.test(account)) errors.push("Cuenta debe contener solo dígitos");
      if (!name) errors.push("falta Nombre");
      if (account && seen.has(account)) errors.push("Cuenta duplicada en el archivo");
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push("Correo no válido");
      if (status === null) errors.push("Estado no reconocido");
      if (errors.length) {
        issues.push(`Fila ${line}: ${errors.join(", ")}`);
        return;
      }
      seen.add(account);
      students.push({ cuenta: account, nombre: name, email, status, fila: line });
    });

    if (students.length > 100) {
      return UI.toast("warning", "Importa hasta 100 alumnos por archivo para asegurar un resultado verificable.");
    }
    if (!students.length) {
      return UI.toast("warning", issues.length
        ? `No hay filas válidas. ${issues.slice(0, 5).join("; ")}`
        : "La hoja no contiene alumnos para importar.");
    }

    const ok = h("button", { class: "btn btn-primary", type: "button" },
      icon("file-earmark-arrow-up", "me-1"), `Inscribir ${students.length}`);
    const preview = UI.modal({
      title: [icon("people", "me-2"), "Importar alumnos"],
      body: h("div", { class: "small" },
        h("p", {}, "Grupo de destino: ", h("strong", { text: g.group.label })),
        h("p", {}, `Se procesarán ${students.length} fila(s) válidas de la hoja «${sheet.name}».`),
        issues.length ? h("div", { class: "alert alert-warning py-2" },
          h("p", { class: "mb-1", text: `${issues.length} fila(s) se omitirán por errores:` }),
          h("ul", { class: "mb-0" }, ...issues.slice(0, 8).map(issue => h("li", { text: issue }))),
          issues.length > 8 ? h("p", { class: "mb-0 mt-1", text: `y ${issues.length - 8} más.` }) : null) : null,
        h("div", { class: "alert alert-light border mb-0" },
          "Las filas válidas se inscribirán en Students y, si el grupo tiene Reporte_, también se agregarán ahí.")
      ),
      footer: [h("button", { class: "btn btn-secondary", type: "button", "data-bs-dismiss": "modal", text: "Cancelar" }), ok]
    });
    ok.addEventListener("click", async () => {
      try {
        const result = await UI.busy(ok, () => Api.call("addStudents", {
          idCurso: g.group.id, students
        }, "admin"));
        const failures = result.errors || [];
        UI.toast(failures.length ? "warning" : "success",
          result.message + (failures.length ? "\n" + failures.slice(0, 8).map(x => `Fila ${x.row}: ${x.error}`).join("\n") : ""),
          10000);
        preview.close();
        if (result.imported) Admin.loadGroup();
      } catch (error) {
        if (error.code !== "AUTH") UI.toast("danger", error.message);
      }
    });
  },

  /** Excel con Cuenta, Nombre y una columna por componente calificable. */
  gradesTemplate() {
    const g = Admin.group;
    const comps = g.components.filter(c => isGradeInputComponent(c) || c.tipo === "examen");
    if (!comps.length) return UI.toast("warning", "Este grupo no tiene componentes manuales.");
    const header = ["Cuenta", "Nombre"].concat(comps.map(c => c.nombre)).map(v => ({ v, s: "head" }));
    const rows = g.students.map(st => [Number(st.cuenta), st.nombre].concat(comps.map(c => {
      const it = st.items[c.id];
      return it && it.base !== null && it.base !== undefined ? it.base : { v: "", s: "miss" };
    })));
    const help = [
      [{ v: "Plantilla de calificaciones", s: "head" }],
      [`Grupo de destino: ${g.group.label}`],
      ["1. Completa o corrige las calificaciones; las celdas vacías no borran datos."],
      ["2. No cambies Cuenta ni los encabezados de los componentes."],
      ["3. Escala: " + comps.map(c => isTaskComponent(c)
        ? `${c.nombre}: 0–${c.maximo} puntos (${c.maximo / 10} tareas × 10)`
        : `${c.nombre}: 0–${c.maximo}`).join(" · ")],
      ["4. La importación solo actualiza cuentas que ya están inscritas en este grupo; las demás se omiten."],
      ["5. En General → Exportar → Importar plantilla Excel. No cambies el formato .xlsx."]
    ];
    Xlsx.download(Xlsx.write([
      { name: g.group.label, rows: [header].concat(rows), widths: [13, 42].concat(comps.map(() => 13)), header: true },
      { name: "Instrucciones", rows: help, widths: [90] }
    ]), `Plantilla_calificaciones_${Fmt.normalize(g.group.label).replace(/[^a-z0-9]+/g, "_")}.xlsx`);
  },

  /** Lee el Excel, empata por Cuenta y por nombre de componente, muestra resumen y guarda. */
  async importGrades(file) {
    const g = Admin.group;
    if (!g.students.length) return UI.toast("warning", "Este grupo todavía no tiene alumnos. Inscribe primero a los alumnos.");
    let sheets;
    try { sheets = await Xlsx.read(file); }
    catch (error) { return UI.toast("danger", error.message); }
    const key = v => Fmt.normalize(v).replace(/[\s_\-.]+/g, "");
    const num = String(g.group.group || "");
    const sheet = sheets.find(x => num && x.name.includes(num)) || sheets.find(x => !/instruc/i.test(x.name)) || sheets[0];
    if (!sheet) return UI.toast("danger", "El archivo no contiene una hoja de calificaciones.");
    const header = (sheet.rows[0] || []).map(v => String(v ?? ""));
    const iCuenta = header.findIndex(v => key(v) === "cuenta" || key(v).includes("cuenta"));
    if (iCuenta === -1) return UI.toast("danger", `La hoja «${sheet.name}» no tiene la columna Cuenta.`);
    const comps = g.components.filter(c => isGradeInputComponent(c) || c.tipo === "examen");
    const map = [], unknown = [];
    const mappedIds = new Set();
    header.forEach((v, i) => {
      if (i === iCuenta || !v || key(v) === "nombre") return;
      const c = comps.find(x => key(x.nombre) === key(v));
      if (c && !mappedIds.has(c.id)) {
        map.push({ i, c });
        mappedIds.add(c.id);
      } else unknown.push(v);
    });
    if (!map.length) return UI.toast("danger", `La hoja «${sheet.name}» no contiene encabezados de calificaciones reconocidos para este grupo.`);
    const byCuenta = {};
    g.students.forEach(st => { byCuenta[st.cuenta] = st; });
    const entries = [], issues = [], seenAccounts = new Set();
    sheet.rows.slice(1).forEach((row, index) => {
      if (!row.some(value => value !== "" && value !== null && value !== undefined)) return;
      const line = index + 2;
      const cuenta = String(row[iCuenta] ?? "").trim().replace(/\.0+$/, "");
      if (!/^\d+$/.test(cuenta)) {
        issues.push(`Fila ${line}: la cuenta debe contener solo dígitos.`);
        return;
      }
      if (seenAccounts.has(cuenta)) {
        issues.push(`Fila ${line}: cuenta ${cuenta} duplicada en el archivo.`);
        return;
      }
      seenAccounts.add(cuenta);
      const st = byCuenta[cuenta];
      if (!st) {
        issues.push(`Fila ${line}: cuenta ${cuenta} no está inscrita en este grupo; se omitió.`);
        return;
      }
      map.forEach(({ i, c }) => {
        const raw = row[i];
        if (raw === "" || raw === undefined || raw === null) return;
        const val = typeof raw === "number" ? raw : Number(String(raw).replace(",", "."));
        if (!Number.isFinite(val) || val < 0 || (!isParticipationComponent(c) && val > c.maximo)) {
          issues.push(`Fila ${line}, ${c.nombre}: calificación fuera de escala (0–${c.maximo}).`);
          return;
        }
        const cur = st.items[c.id] ? st.items[c.id].base : null;
        if (cur !== null && cur !== undefined && Number(cur) === val) return;
        entries.push({ cuenta, componentId: c.id, valor: String(val) });
      });
    });
    const ok = h("button", { class: "btn btn-success", type: "button", disabled: !entries.length }, icon("upload", "me-1"), `Guardar ${entries.length}`);
    const m = UI.modal({
      title: [icon("file-earmark-spreadsheet", "me-2"), "Importar calificaciones"],
      body: h("div", { class: "small" },
        h("p", {}, "Hoja ", h("b", { text: sheet.name }), ` · ${sheet.rows.length - 1} filas.`),
        h("p", {}, "Columnas reconocidas: ", h("b", { text: map.map(x => x.c.nombre).join(", ") || "ninguna" })),
        unknown.length ? h("p", { class: "text-warning-emphasis", text: `Se ignoran: ${unknown.join(", ")}` }) : null,
        issues.length ? h("div", { class: "alert alert-warning py-2" },
          h("p", { class: "mb-1", text: `${issues.length} fila(s) o calificación(es) se omitirán:` }),
          h("ul", { class: "mb-0" }, ...issues.slice(0, 8).map(issue => h("li", { text: issue }))),
          issues.length > 8 ? h("p", { class: "mb-0 mt-1", text: `y ${issues.length - 8} más.` }) : null) : null,
        h("div", { class: "alert alert-light border mb-0" }, entries.length ? `Se guardarán ${entries.length} calificación(es) nuevas o cambiadas. Las celdas vacías no borran nada.` : "No hay cambios que guardar.")),
      footer: [h("button", { class: "btn btn-secondary", type: "button", "data-bs-dismiss": "modal", text: "Cancelar" }), ok]
    });
    ok.addEventListener("click", async () => {
      try {
        const r = await UI.busy(ok, () => Api.call("saveGrades", { idCurso: g.group.id, entries }, "admin"));
        UI.toast(r.errors.length ? "warning" : "success", r.message + (r.errors.length ? "\n" + r.errors.slice(0, 6).join("\n") : ""), 9000);
        m.close();
        Admin.loadGroup();
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });
  },

  async saveCapture(button, { closeModal = false } = {}) {
    const pane = button.closest(".adm-tab-pane");
    const invalid = Array.from(pane ? pane.querySelectorAll(".adm-content .grade-input.is-invalid") : [])
      .concat(Array.from(document.querySelectorAll("#modal-generic-body .grade-input.is-invalid")));
    if (invalid.length) {
      const visibleInvalid = invalid.find(input => input.getClientRects().length) || invalid[0];
      visibleInvalid.focus();
      visibleInvalid.scrollIntoView({ block: "center" });
      const invalidFields = new Set(invalid.map(input => `${input.dataset.cuenta}|${input.dataset.comp}`));
      return UI.toast("warning", `Hay ${invalidFields.size} valor(es) fuera de escala (en rojo). Corrígelos antes de guardar.`);
    }
    const entries = Array.from(Admin.dirty.entries()).map(([key, valor]) => {
      const [cuenta, componentId] = key.split("|");
      return { cuenta, componentId, valor };
    });
    try {
      const r = await UI.busy(button, () => Api.call("saveGrades", { idCurso: Admin.group.group.id, entries }, "admin"));
      UI.toast(r.errors.length ? "warning" : "success", r.message + (r.errors.length ? "\n" + r.errors.slice(0, 6).join("\n") : ""));
      if (closeModal) bootstrap.Modal.getOrCreateInstance($("modal-generic")).hide();
      Admin.dirty = new Map();
      Admin.loadGroup();
    } catch (error) {
      if (error.code !== "AUTH") UI.toast("danger", error.message);
    }
  },

  /* ---------------- Pestaña: Ponderaciones ---------------- */
  tabWeights(content, opts = {}) {
    const g = Admin.group;
    const appliedWeights = g.components.length
      ? g.components.map(c => `${c.nombre}: ${isExtraCreditComponent(c) ? "puntos sobre el final" : `${Fmt.num(c.ponderacion)}%`}`).join(" · ")
      : "Ninguna guardada";
    const fresh = () => g.components.map(c => ({ id: c.id, nombre: c.nombre, tipo: componentRubricType(c), ponderacion: c.ponderacion, maximo: c.maximo, fuente: c.fuente || "" }));
    // En la pestaña el borrador sobrevive al cambiar de pestaña; en el modal siempre parte de lo guardado
    if (!opts.modal && !Admin.compDraft) Admin.compDraft = fresh();
    const draft = opts.modal ? fresh() : Admin.compDraft;
    let roundingThreshold = Number(g.roundingThreshold) >= 0.1 && Number(g.roundingThreshold) <= 0.9
      ? Number(g.roundingThreshold)
      : 0.7;
    const types = {
      manual: "Manual (capturo yo)",
      tareas: "Tareas (10 puntos por tarea)",
      participaciones: "Participaciones/Sellos (máximo automático)",
      puntos_adicionales: "Puntos Extra (escala 0–10)",
      asistencia: "Asistencia (automática)",
      proyectos: "Proyectos en equipo (automática)",
      examen: "Examen en línea (automática)"
    };
    const exams = g.examSources || [];

    const list = h("div", { class: "vstack gap-2" });
    const sealHelp = new Map();
    const sumBar = h("div", { class: "progress-bar" });
    const sumText = h("span", { class: "fw-semibold" });

    const updateSum = () => {
      const extraComponents = draft.filter(isExtraCreditComponent);
      const participationComponents = draft.filter(isParticipationComponent);
      const sum = draft.filter(c => !isExtraCreditComponent(c)).reduce((s, c) => s + (Number(c.ponderacion) || 0), 0);
      sumText.textContent = `${Fmt.num(sum)}%`;
      sumBar.style.width = `${Math.min(sum, 100)}%`;
      const exact = Math.abs(sum - 100) < 0.001;
      const errors = [];
      if (!exact) errors.push(`Debe sumar 100 % (${sum > 100 ? "sobran" : "faltan"} ${Fmt.num(Math.abs(100 - sum))} %)`);
      if (participationComponents.length > 1) errors.push("Solo se permite una columna de «Participaciones/Sellos» por grupo.");
      if (extraComponents.length > 1) errors.push("Solo se permite un rubro «Puntos Extra».");
      if (extraComponents.some(c => componentRubricType(c) !== "puntos_adicionales" || Number(c.maximo) !== 10)) errors.push("«Puntos Extra» debe seleccionarse en Tipo y capturarse de 0 a 10.");
      if (draft.some(c => isTaskComponent(c) && (!Number.isInteger(Number(c.maximo) / 10) || Number(c.maximo) < 10 || Number(c.maximo) > 1000))) {
        errors.push("Tareas debe tener un máximo de 1 a 100 tareas, con 10 puntos por tarea.");
      }
      const ids = new Set(draft.map(c => c.id).filter(Boolean));
      const gone = (g.columns || []).filter(l => l.tipo === "componente" && !ids.has(l.ref)).map(l => l.columna);
      const fresh = draft.filter(c => !c.id && c.nombre.trim()).map(c => c.nombre.trim());
      pairNote.replaceChildren(...kids(
        gone.length ? h("div", { class: "alert alert-warning py-1 px-2 mb-1 small" }, icon("exclamation-triangle", "me-1"), `Al guardar se borrarán del reporte las columnas: ${gone.join(", ")} (con sus datos).`) : null,
        fresh.length ? h("div", { class: "alert alert-info py-1 px-2 mb-1 small" }, icon("plus-lg", "me-1"), `Al guardar se crea su columna en el reporte: ${fresh.join(", ")}.`) : null,
        // Columnas que muestran un proyecto pero no cuentan en la calificación
        ...(g.columns || []).filter(l => l.tipo === "proyecto" && !draft.some(c => c.tipo === "proyectos" && Fmt.normalize(c.nombre) === Fmt.normalize(l.columna)))
          .map(l => h("div", { class: "alert alert-warning py-1 px-2 mb-1 small" }, icon("exclamation-triangle", "me-1"),
            `«${l.columna}» muestra un proyecto en el reporte, pero no cuenta en la calificación. Agrega un componente llamado «${l.columna}» de tipo «Proyectos en equipo» con su %: tomará esa misma columna y ese proyecto.`))));
      sumBar.className = `progress-bar ${exact ? "bg-success" : sum > 100 ? "bg-danger" : "bg-warning"}`;
      sumHint.className = `small fw-semibold ms-2 ${errors.length ? "text-danger" : "text-body-secondary"}`;
      sumHint.textContent = errors.join(" · ");
      saveBtn.disabled = errors.length > 0;
      sealHelp.forEach((component, button) => {
        const oldPopover = bootstrap.Popover.getInstance(button);
        if (oldPopover) oldPopover.dispose();
        UI.popover(button, "Participaciones / Sellos",
          `<div>El máximo se calcula con el mayor valor capturado en el grupo.</div><div class="mt-1">Las calificaciones se convierten proporcionalmente a escala 0–10.</div><div class="mt-1">Ponderación actual: <b>${Fmt.escape(Fmt.num(component.ponderacion))}%</b>.</div>`);
      });
    };
    const sumHint = h("span", { class: "small fw-semibold ms-2" });
    const pairNote = h("div", { class: "mt-2" });
    const saveBtn = h("button", { class: "btn btn-primary", type: "button", title: "Los componentes base deben sumar 100 %; Puntos Extra cuenta aparte." }, icon("save", "me-1"), "Guardar ponderaciones");

    const draw = () => {
      UI.disposePopovers(list);
      sealHelp.clear();
      list.replaceChildren(...draft.map((c, i) => {
        // Sellos normaliza sus valores usando el máximo capturado en la columna.
        const isExtra = isExtraCreditComponent(c);
        const isSello = isParticipationComponent(c);
        const isTareas = isTaskComponent(c);
        const sealInfo = isSello ? h("button", {
          type: "button", class: "btn btn-link btn-sm p-0 ms-1 align-baseline",
          title: "Cómo se calcula el máximo y la ponderación",
          "aria-label": "Información sobre el máximo de Sellos"
        }, icon("info-circle")) : null;
        if (sealInfo) sealHelp.set(sealInfo, c);
        const scaleNote = isExtra ? h("div", { class: "small text-body-secondary mt-1" },
          "Captura de 0 a 10; estos puntos se suman directamente a la calificación final. No tiene ponderación.")
        : isSello ? h("div", { class: "small text-body-secondary mt-1" },
          `Máximo disponible: ${Fmt.num(c.maximo)}`, sealInfo)
        : isTareas ? h("div", { class: "small text-body-secondary mt-1" },
          h("label", { class: "d-inline-flex align-items-center gap-1" },
            "Máximo de tareas",
            h("input", {
              class: "form-control form-control-sm d-inline-block", type: "number", min: "1", max: "100", step: "1",
              value: Number(c.maximo) / 10, "aria-label": "Máximo de tareas", style: { width: "5rem" },
              oninput: e => {
                const count = Number(e.target.value);
                c.maximo = Number.isInteger(count) ? count * 10 : 0;
                updateSum();
              }
            }),
            "× 10 puntos")
        )
        : c.tipo === "examen" ? h("select", { class: "form-select form-select-sm mt-1", "aria-label": "Examen y parcial", onchange: e => { c.fuente = e.target.value; } },
          h("option", { value: "", text: exams.length ? "— Elige examen y parcial —" : "No hay hojas «Resultados …» (ejecuta crearTablasExamenes)" }),
          exams.map(x => h("option", { value: x.id, selected: c.fuente === x.id, text: x.label })))
        : c.tipo === "manual" && Number(c.maximo) !== 10 ? h("div", { class: "small text-body-secondary mt-1" },
          `En General → Capturar calificaciones se escribe de 0 a ${c.maximo}. `,
          h("button", { type: "button", class: "btn btn-link btn-sm p-0 align-baseline", onclick: () => { c.maximo = 10; draw(); } }, "Capturar de 0 a 10")) : null;
        return h("div", { class: `card card-soft comp-row ${opts.focusId && c.id === opts.focusId ? "comp-focus" : ""}`, dataset: { compRow: c.id || "" } }, h("div", { class: "card-body p-2" }, h("div", { class: "row g-2 align-items-center" },
          h("div", { class: "col-12 col-md-5" }, h("input", { class: "form-control form-control-sm", value: c.nombre, placeholder: "Nombre (ej. Parcial 1, Proyecto de lectura)", "aria-label": "Nombre", maxlength: "60", oninput: e => { const wasSello = isParticipationComponent(c); const wasExtra = isExtraCreditComponent(c); const wasTareas = isTaskComponent(c); c.nombre = e.target.value; if (c.tipo === "manual" && isParticipationComponent(c)) c.tipo = "participaciones"; if (c.tipo === "manual" && isExtraCreditComponent(c)) { c.tipo = "puntos_adicionales"; c.ponderacion = 0; } if (c.tipo === "manual" && isTaskComponent(c)) c.tipo = "tareas"; if (wasSello !== isParticipationComponent(c) || wasExtra !== isExtraCreditComponent(c) || wasTareas !== isTaskComponent(c)) { draw(); list.querySelectorAll("input[aria-label='Nombre']")[i].focus(); } else updateSum(); } }), scaleNote),
          h("div", { class: "col-12 col-md-3" }, h("select", {
            class: "form-select form-select-sm", "aria-label": "Tipo",
            onchange: e => { c.tipo = e.target.value; c.maximo = c.tipo === "tareas" ? 100 : 10; if (c.tipo === "puntos_adicionales") c.ponderacion = 0; if (c.tipo !== "examen") c.fuente = ""; draw(); }
          }, Object.entries(types).map(([v, t]) => h("option", { value: v, selected: c.tipo === v, text: t })))),
          h("div", { class: "col-6 col-md-2" }, isExtra
            ? h("div", { class: "form-control-plaintext form-control-sm text-body-secondary", text: "Sin ponderación" })
            : h("div", { class: "input-group input-group-sm" },
              h("input", { class: "form-control", type: "number", min: "0", max: "100", step: "any", value: c.ponderacion, "aria-label": "Ponderación", oninput: e => { c.ponderacion = e.target.value; updateSum(); } }),
              h("span", { class: "input-group-text", text: "%" }))),
          h("div", { class: "col-6 col-md-2 text-end" },
            h("button", { class: "btn btn-sm btn-outline-secondary", type: "button", title: "Subir", disabled: i === 0, onclick: () => { [draft[i - 1], draft[i]] = [draft[i], draft[i - 1]]; draw(); } }, icon("arrow-up")),
            h("button", { class: "btn btn-sm btn-outline-secondary ms-1", type: "button", title: "Bajar", disabled: i === draft.length - 1, onclick: () => { [draft[i + 1], draft[i]] = [draft[i], draft[i + 1]]; draw(); } }, icon("arrow-down")),
            h("button", { class: "btn btn-sm btn-outline-danger ms-1", type: "button", title: "Quitar", onclick: () => { draft.splice(i, 1); draw(); } }, icon("trash")))
        )));
      }));
      updateSum();
    };
    draw();

    saveBtn.addEventListener("click", async () => {
      try {
        const r = await UI.busy(saveBtn, () => Api.call("saveComponents", { idCurso: g.group.id, components: draft, roundingThreshold }, "admin"));
        UI.toast("success", r.message);
        Admin.compDraft = null;
        if (opts.onSaved) opts.onSaved();
        Admin.loadGroup();
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });

    /* Plantilla por defecto: conserva el ID de los componentes con el mismo nombre
       (así no se pierden las calificaciones ya capturadas ni los enlaces de columnas). */
    const applyTemplate = () => {
      const byName = {};
      draft.forEach(c => { if (c.id) byName[Fmt.normalize(c.nombre)] = c; });
      roundingThreshold = Number(Admin.boot.defaults.roundingThreshold) || 0.7;
      const list = Admin.boot.defaults.components.map(c => {
        const old = byName[Fmt.normalize(c.nombre)];
        const keepScale = old && old.tipo === c.tipo && !isTaskComponent(c);
        return Object.assign({}, c, old ? { id: old.id, maximo: keepScale ? old.maximo : c.maximo } : { id: undefined });
      });
      draft.splice(0, draft.length, ...list);
      roundingInput.value = String(Math.round(roundingThreshold * 10));
      draw();
    };
    const templateBtn = h("button", {
      class: "btn btn-outline-secondary btn-sm", type: "button", title: "Los componentes con el mismo nombre conservan sus calificaciones",
      onclick: async () => {
        if (!opts.modal && draft.length && !(await UI.confirm("¿Reemplazar la lista actual por la plantilla por defecto? Los componentes con el mismo nombre conservan sus calificaciones. No se guarda hasta que presiones Guardar."))) return;
        applyTemplate();
      }
    }, icon("magic", "me-1"), "Plantilla por defecto");

    const roundingInput = h("input", {
      id: "rounding-threshold",
      class: "form-control form-control-sm", type: "number", min: "1", max: "9", step: "1",
      value: String(Math.round(roundingThreshold * 10)), "aria-label": "Décima desde la cual se redondea",
      style: { width: "5rem" },
      oninput: e => {
        const tenths = Math.max(1, Math.min(9, Number(e.target.value) || 7));
        roundingThreshold = tenths / 10;
      }
    });

    content.replaceChildren(
      h("div", { class: "card card-soft mb-3" }, h("div", { class: "card-body" },
        h("div", { class: "d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2" },
          h("h2", { class: "h6 mb-0" }, `Forma de evaluación · ${g.group.label}`),
          h("span", { class: "small" }, "Suma en edición: ", sumText, sumHint)),
        h("div", { class: "small text-body-secondary mb-2" }, "Ponderaciones actualmente aplicadas: ", appliedWeights),
        h("div", { class: "progress weight-bar mb-2", role: "progressbar", "aria-label": "Suma de ponderaciones" }, sumBar),
        h("div", { class: "d-flex align-items-center gap-2 mb-2" },
          h("label", { class: "form-label small fw-semibold mb-0", for: "rounding-threshold" }, "Redondear SIAE a partir de ."),
          roundingInput,
          h("span", { class: "small text-body-secondary" }, "(decimal 0–9)")),
        h("details", { class: "small text-body-secondary mb-0" },
          h("summary", { class: "fw-semibold", text: "Ver detalle de la evaluación" }),
          h("p", { class: "mt-2 mb-0" },
          "Cada componente vale el % que le pongas y entre todos deben sumar 100 % (= 10). Ej.: Parcial 1 al 40 % con 8 aporta 3.2. ",
          "«Puntos Extra» se selecciona en Tipo, se captura de 0 a 10 y se suma directamente a la calificación final (máximo final 10). No requiere porcentaje. ",
          "«Participaciones/Sellos» se selecciona en Tipo, permite una columna por grupo y toma automáticamente como máximo el mayor valor capturado; cada valor se normaliza a 10 antes de aplicar su ponderación. ",
          "«Tareas» = captura el puntaje total obtenido; configura el número máximo de tareas, cada una vale 10 puntos, y el total se normaliza antes de aplicar su ponderación. ",
          "«Manual» = lo capturas tú desde General → Capturar calificaciones, de 0 a 10. ",
          "«Asistencia» = asistencias ÷ (asistencias + faltas) × 10; el justificante no cuenta en contra. ",
          "«Proyectos» = promedio de los proyectos ligados a ese componente. ",
          "«Examen en línea» = la calificación que el alumno sacó en el examen (Cibernética o Estadística) de ese parcial, por número de cuenta. ",
          "«Calificación entera» aplica el redondeo global configurado en Ponderaciones. ",
          "Cada componente tiene su columna en el reporte: si quitas uno se borra su columna, y si agregas uno se crea."))
      )),
      list,
      pairNote,
      h("div", { class: "d-flex flex-wrap gap-2 mt-3" },
        h("button", { class: "btn btn-outline-primary btn-sm", type: "button", onclick: () => { draft.push({ nombre: "", tipo: "manual", ponderacion: 0, maximo: 10 }); draw(); } }, icon("plus-lg", "me-1"), "Agregar componente"),
        templateBtn,
        h("div", { class: "ms-auto" }, saveBtn))
    );
  },

  /* ---------------- Pestaña: Proyectos ---------------- */
  tabProjects(content) {
    const g = Admin.group;
    const projectComps = g.components.filter(c => c.tipo === "proyectos");
    const apkLayout = document.body.classList.contains("apk-app");

    const view = apkLayout ? "tarjetas" : Prefs.get("projView") === "tabla" ? "tabla" : "tarjetas";
    const gradeFilter = Admin.projectGradeFilter || "todos";
    const teamCounts = g.projects.reduce((counts, project) => {
      project.teams.forEach(team => {
        if (team.calificacion === null) counts.pending++;
        else counts.graded++;
      });
      return counts;
    }, { pending: 0, graded: 0 });
    const viewBtn = (v, iconName, label) => h("button", {
      class: `btn btn-sm ${view === v ? "btn-dark" : "btn-outline-secondary"}`, type: "button", "aria-pressed": String(view === v),
      onclick: () => { Prefs.set("projView", v); Admin.renderTab(); }
    }, icon(iconName, "me-1"), label);
    const gradeFilterBtn = (v, label, count) => h("button", {
      class: `btn btn-sm ${gradeFilter === v ? "btn-dark" : "btn-outline-secondary"}`,
      type: "button",
      "aria-pressed": String(gradeFilter === v),
      onclick: () => { Admin.projectGradeFilter = v; Admin.renderTab(); }
    }, `${label} (${count})`);
    const mobile = apkLayout || Mobile.is();
    // En el APK las tarjetas también se filtran; el paso a paso del celular web no
    const searchable = apkLayout || !mobile || view === "tabla";
    const rowCount = Rows.counter();
    const filterTeams = (q = Admin._projQuery || "") => {
      Admin._projQuery = q;
      const items = content.querySelectorAll("[data-team-search]");
      let shown = 0;
      items.forEach(el => {
        const ok = Rows.match(q, el.dataset.teamSearch);
        el.classList.toggle("d-none", !ok);
        if (ok) shown++;
      });
      Rows.count(rowCount, searchable ? shown : items.length, items.length, "equipos");
    };
    Admin.toolbar(content).replaceChildren(h("div", { class: "d-flex flex-wrap align-items-center gap-2 w-100" },
      searchable ? Admin.searchBox("Buscar equipo o integrante…", filterTeams, Admin._projQuery || "") : null, rowCount,
      h("button", { class: "btn btn-sm btn-primary", type: "button", onclick: () => Admin.editProject(null) }, icon("plus-lg", "me-1"), "Nuevo proyecto"),
      g.projects.length ? h("div", { class: "btn-group", role: "group", "aria-label": "Filtrar equipos por calificación" },
        gradeFilterBtn("todos", "Todos", teamCounts.pending + teamCounts.graded),
        gradeFilterBtn("pendientes", "Por calificar", teamCounts.pending),
        gradeFilterBtn("calificados", "Calificados", teamCounts.graded)) : null,
      mobile ? null : h("div", { class: "btn-group ms-auto", role: "group", "aria-label": "Vista" }, viewBtn("tarjetas", "grid-3x2-gap", "Tarjetas"), viewBtn("tabla", "table", "Tabla"))));

    if (!g.projects.length) {
      content.replaceChildren(UI.empty("star", "Aún no hay proyectos en este grupo. Crea uno y abre el registro para que los alumnos den de alta su equipo."));
      return;
    }

    const visibleProjects = g.projects.map(project => {
      const teams = project.teams
        .map((team, index) => ({ team, order: index + 1 }))
        .filter(({ team }) => gradeFilter === "todos"
          || (gradeFilter === "pendientes" ? team.calificacion === null : team.calificacion !== null));
      return { project, teams };
    }).filter(entry => gradeFilter === "todos" || entry.teams.length > 0);

    if (!visibleProjects.length) {
      const message = gradeFilter === "pendientes"
        ? "No hay equipos pendientes por calificar."
        : "Aún no hay equipos calificados.";
      content.replaceChildren(UI.empty(gradeFilter === "pendientes" ? "check2-circle" : "star", message));
      return;
    }

    const names = {};
    g.students.forEach(s => { names[s.cuenta] = s.nombre; });
    // Tarjetas en el orden elegido (por nombre de inicio); cada una conserva su número de entrega o registro
    const sortedCards = (p, displayed) => Admin.sortedTeams(displayed).map(t => ({ team: p.teams.find(x => x.id === t.id) || t, order: t.projectOrder }));

    content.replaceChildren(h("div", { class: "vstack gap-3" }, visibleProjects.map(({ project: p, teams }) => {
      const comp = projectComps.find(c => c.id === p.componentId);
      const inTeam = new Set(p.teams.flatMap(t => t.members.map(m => m.cuenta)));
      const without = g.students.filter(s => !inTeam.has(s.cuenta));
      const numberedTeams = teams.map(({ team, order }) => Object.assign({}, team, { projectOrder: order }));
      const displayedProject = Object.assign({}, p, { teams: numberedTeams });

      return h("div", { class: "card card-soft apk-project-card", dataset: { project: p.id } },
        h("div", { class: "card-header d-flex flex-wrap align-items-center gap-2 bg-transparent" },
          h("h2", { class: "h6 mb-0 me-2 apk-project-title", text: p.nombre }),
          h("span", { class: `badge ${p.abierto ? "text-bg-success" : "text-bg-secondary"}` }, icon(p.abierto ? "unlock" : "lock"), p.abierto ? " Registro abierto" : " Registro cerrado"),
          comp ? h("span", { class: "badge text-bg-light border apk-project-component", text: `→ ${comp.nombre}` }) : h("span", { class: "badge text-bg-warning apk-project-component", text: "Sin componente ligado" }),
          h("div", { class: "ms-auto d-flex gap-1 apk-project-actions" },
            h("button", { class: "btn btn-sm btn-outline-primary", type: "button", title: "Agregar equipo", onclick: () => Admin.editTeam(p, null) }, icon("person-plus"), h("span", { class: "d-none d-md-inline ms-1", text: "Equipo" })),
            h("button", { class: "btn btn-sm btn-outline-secondary", type: "button", title: "Editar proyecto", onclick: () => Admin.editProject(p) }, icon("pencil"), h("span", { class: "d-none d-md-inline ms-1", text: "Editar" })),
            h("button", {
              class: "btn btn-sm btn-outline-danger btn-apart", type: "button", title: "Eliminar proyecto",
              onclick: async () => {
                if (!(await UI.confirm(`¿Eliminar «${p.nombre}» con sus ${p.teams.length} equipo(s) y evaluaciones?`, { okText: "Eliminar", danger: true }))) return;
                try { UI.toast("success", (await Api.call("deleteProject", { projectId: p.id }, "admin")).message); Admin.loadGroup(); }
                catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
              }
            }, icon("trash"), h("span", { class: "d-none d-md-inline ms-1", text: "Eliminar" })))),
        h("div", { class: "card-body" },
          h("section", { class: "project-rubric-section mb-3", "aria-label": "Criterios de evaluación" },
            h("h3", { class: "small fw-semibold text-body-secondary mb-2", text: "Criterios de evaluación" }),
            h("div", { class: "project-rubrics" }, p.rubros.map(r => h("span", { class: "chip project-rubric", text: r })))),
          teams.length
            ? (apkLayout
              ? h("div", { class: "apk-project-team-grid" }, sortedCards(p, displayedProject).map(({ team, order }) => h("div", { class: "apk-project-team", dataset: { teamSearch: Admin.teamSearchText(team) } }, Admin.teamCard(p, team, null, order))))
              : mobile ? Admin.teamStepper(displayedProject) : view === "tabla" ? Admin.teamsTable(displayedProject) : h("div", { class: "row g-3" }, sortedCards(p, displayedProject).map(({ team, order }) => h("div", { class: "col-12 col-md-6 col-xl-4", dataset: { teamSearch: Admin.teamSearchText(team) } }, Admin.teamCard(p, team, null, order)))))
            : h("p", { class: "text-body-secondary small", text: "Sin equipos registrados." }),
          without.length ? h("details", { class: "mt-3" },
            h("summary", { class: "small text-body-secondary", text: `${without.length} alumno(s) sin equipo` }),
            h("div", { class: "mt-2" }, Rows.sort(without, { key: "nombre", dir: 1 }, { nombre: s => s.nombre }).map(s => h("span", { class: "chip", title: s.nombre, text: `${s.cuenta} ${s.nombre ? "· " + s.nombre.split(" ").slice(0, 2).join(" ") : ""}` })))) : null
        ));
    })));
    filterTeams();
  },

  teamSearchText(t) { return [t.nombre].concat(t.members.flatMap(m => [m.nombre, m.cuenta])).filter(Boolean).join(" "); },
  /** Equipos en el orden elegido; el número (#) sigue siendo el de su entrega o registro. */
  sortedTeams(project) {
    const stars = t => project.rubros.reduce((sum, r) => sum + (Number(t.stars[r]) || 0), 0);
    return Rows.sort(project.teams, Admin.sorts.teams, {
      nombre: t => t.nombre, numero: t => project.teams.indexOf(t), entrega: t => t.evidence && t.evidence.enviado,
      estrellas: stars, calificacion: t => t.calificacion
    });
  },
  teamGradeBadge(grade) {
    if (grade === null || grade === undefined) return h("span", { class: "badge text-bg-light border", text: "—" });
    const progress = Math.min(1, Math.max(0, (grade - 5) / 5));
    const red = [248, 215, 218], green = [209, 231, 221];
    const backgroundColor = `rgb(${red.map((value, i) => Math.round(value + (green[i] - value) * progress)).join(", ")})`;
    return h("span", { class: "badge team-grade", style: { backgroundColor, color: "#334155" }, text: Fmt.grade(grade) });
  },

  /** Vista en tabla: una fila por equipo; «Editar» abre la tarjeta en un modal. */
  teamsTable(project) {
    const max = 5 * project.rubros.length;
    const tbody = h("tbody");
    const pending = id => ApiQueue.jobs.some(job => job.action === "saveTeamEval" && job.params.teamId === id);
    const draw = () => tbody.replaceChildren(...Admin.sortedTeams(project).map(t => {
      const total = project.rubros.reduce((sum, r) => sum + (Number(t.stars[r]) || 0), 0);
      const text = Admin.teamSearchText(t);
      return h("tr", {
        class: `${pending(t.id) ? "table-warning" : ""} ${Rows.match(Admin._projQuery || "", text) ? "" : "d-none"}`.trim(),
        dataset: { teamId: t.id, teamSearch: text }
      },
        h("td", { class: "text-body-secondary", text: String(t.projectOrder || project.teams.indexOf(t) + 1) }),
        h("td", { class: "text-start" }, h("button", {
          class: "btn btn-link p-0 fw-semibold text-start text-decoration-none team-name-link", type: "button",
          onclick: () => Admin.teamModal(project, t), text: t.nombre
        })),
        h("td", { class: "text-start small", style: { whiteSpace: "normal", minWidth: "180px", maxWidth: "260px" }, text: t.members.map(m => (m.nombre || m.cuenta).split(" ").slice(0, 2).join(" ")).join(", ") }),
        h("td", { class: "text-start small", text: t.evidence ? Fmt.dateTime(t.evidence.enviado) : "Pendiente" }),
        h("td", { class: "small text-body-secondary", dataset: { col: "stars" }, text: `${total}/${max}` }),
        h("td", { dataset: { col: "grade" } }, Admin.teamGradeBadge(t.calificacion)),
        h("td", { class: "text-start small text-truncate", style: { maxWidth: "220px" }, dataset: { col: "notes" }, title: t.observaciones, text: t.observaciones || "" }),
        h("td", {}, h("button", { class: "btn btn-sm btn-outline-primary", type: "button", title: `Calificar ${t.nombre}`, onclick: () => Admin.teamModal(project, t) }, icon("star", "me-1"), "Calificar")));
    }));
    draw();
    const head = (key, label, cls, title, first) => Rows.head(Admin.sorts.teams, key, label, draw, { cls, title, first });
    return h("div", { class: "table-wrap auto-h" }, h("table", { class: "table table-sm table-hover table-cch project-team-table mb-0" },
      h("thead", {}, h("tr", {},
        head("numero", "#", "", "Orden de entrega o registro"), head("nombre", "Equipo", "text-start"), h("th", { class: "text-start", text: "Integrantes" }),
        head("entrega", "Entrega", "text-start"), head("estrellas", icon("star-fill"), "", "Estrellas", -1), head("calificacion", "Calif.", "", "Calificación", -1),
        h("th", { class: "text-start", text: "Observaciones" }), h("th", {}, h("span", { class: "visually-hidden", text: "Acciones" })))),
      tbody));
  },

  /** Celular: un equipo a la vez; ‹ › o deslizar para pasar al siguiente. Al calificar avanza solo. */
  teamStepper(project) {
    Admin.projStep = Admin.projStep || {};
    const n = project.teams.length;
    let i = Math.min(Admin.projStep[project.id] || 0, n - 1);
    const holder = h("div", { class: "team-stepper" });
    const go = k => { i = Math.max(0, Math.min(n - 1, k)); draw(); holder.scrollIntoView({ block: "nearest" }); };
    const draw = () => {
      Admin.projStep[project.id] = i;
      const team = project.teams[i];
      const graded = project.teams.filter(t => t.calificacion !== null).length;
      const card = Admin.teamCard(project, team, () => go(i + 1), team.projectOrder || i + 1);
      holder.replaceChildren(
        h("div", { class: "d-flex align-items-center justify-content-between gap-2 mb-2" },
          h("button", { class: "btn btn-outline-secondary step-nav", type: "button", disabled: i === 0, "aria-label": "Equipo anterior", onclick: () => go(i - 1) }, icon("chevron-left")),
          h("div", { class: "text-center" },
            h("div", { class: "fw-semibold", text: `Equipo ${i + 1} de ${n}` }),
            h("div", { class: "small text-body-secondary", text: `${graded} de ${n} calificados` })),
          h("button", { class: "btn btn-outline-secondary step-nav", type: "button", disabled: i === n - 1, "aria-label": "Equipo siguiente", onclick: () => go(i + 1) }, icon("chevron-right"))),
        h("div", { class: "step-dots mb-2" }, project.teams.map((t, k) => h("button", {
          type: "button", class: `step-dot ${k === i ? "active" : ""} ${t.calificacion !== null ? "done" : ""}`,
          "aria-label": `Equipo ${t.projectOrder || k + 1}: ${t.nombre}${t.calificacion !== null ? " (calificado)" : ""}`, onclick: () => go(k)
        }))),
        h("div", { class: "step-card" }, card));
    };
    // Deslizar con el dedo
    let x0 = null, y0 = null;
    holder.addEventListener("touchstart", e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    holder.addEventListener("touchend", e => {
      if (x0 === null) return;
      const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
      x0 = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) go(i + (dx < 0 ? 1 : -1));
    });
    draw();
    return holder;
  },

  updateTeamEvalRow(project, team) {
    const row = Array.from(Admin.content().querySelectorAll("tr[data-team-id]")).find(el => el.dataset.teamId === team.id);
    if (!row) return;
    project.rubros.forEach((rubric, index) => {
      if (row.cells[4 + index]) row.cells[4 + index].textContent = team.stars[rubric] ? "★".repeat(team.stars[rubric]) : "—";
    });
    const total = project.rubros.reduce((sum, rubric) => sum + (Number(team.stars[rubric]) || 0), 0);
    if (row) {
      const cell = name => row.querySelector(`[data-col="${name}"]`);
      cell("stars").textContent = `${total}/${5 * project.rubros.length}`;
      cell("grade").replaceChildren(Admin.teamGradeBadge(team.calificacion));
      cell("notes").textContent = cell("notes").title = team.observaciones || "";
      row.dataset.pending = "true";
      row.classList.add("table-warning");
    }
    row.dataset.pending = "true";
    row.classList.add("table-warning");
    Array.from(document.querySelectorAll("[data-team-status]"))
      .filter(el => el.dataset.teamStatus === team.id)
      .forEach(el => { el.textContent = `Pendiente de envío: ${Fmt.grade(team.calificacion)}`; });
  },

  confirmTeamEvalSynced(teamId) {
    if (ApiQueue.jobs.some(job => job.action === "saveTeamEval" && job.params.teamId === teamId)) return;
    Array.from(document.querySelectorAll("[data-team-status]"))
      .filter(el => el.dataset.teamStatus === teamId)
      .forEach(el => { el.textContent = el.dataset.gradeLabel || "Calificación sincronizada."; });
    const row = Array.from(document.querySelectorAll("tr[data-team-id]")).find(el => el.dataset.teamId === teamId);
    if (row) {
      delete row.dataset.pending;
      row.classList.remove("table-warning");
    }
  },

  teamModal(project, team) {
    let modal;
    const card = Admin.teamCard(project, team, () => modal && modal.close());
    modal = UI.modal({ title: [icon("people", "me-2"), `${team.nombre} · ${project.nombre}`], body: card });
  },

  /** Tarjeta editable de un equipo. onSaved: se llama tras guardar (p. ej. cerrar el modal). */
  teamCard(project, team, onSaved, order) {
    const stars = Object.assign({}, team.stars);
    const obs = h("textarea", { class: "form-control form-control-sm", rows: "2", placeholder: "Observaciones (solo para ti; los alumnos no las ven)", maxlength: "1000" });
    obs.value = team.observaciones || "";
    const preview = h("span", { class: "badge fs-6" });
    const paintPreview = () => {
      const total = project.rubros.reduce((s, r) => s + (stars[r] || 0), 0);
      const grade = total / (5 * project.rubros.length) * 10;
      preview.textContent = total ? Fmt.grade(grade) : "—";
      preview.className = `badge fs-6 ${!total ? "text-bg-light border" : grade < CONFIG.RISK_THRESHOLD ? "text-bg-danger" : "text-bg-success"}`;
    };
    paintPreview();

    const savedLabel = team.calificacion === null ? "Sin calificar" : `Guardada: ${Fmt.grade(team.calificacion)}`;
    const savedStatus = h("div", { class: "small text-body-secondary", text: savedLabel, dataset: { teamStatus: team.id, gradeLabel: savedLabel } });
    const save = h("button", { class: "btn btn-sm btn-primary", type: "button" }, icon("check2", "me-1"), "Calificar");
    save.addEventListener("click", async () => {
      save.disabled = true;
      try {
        await Api.enqueueBackground("saveTeamEval", {
          teamId: team.id, stars: Object.assign({}, stars), observaciones: obs.value
        }, "admin", { retryMs: 3 * 60 * 1000 });
        const total = project.rubros.reduce((sum, rubric) => sum + (Number(stars[rubric]) || 0), 0);
        team.stars = Object.assign({}, stars);
        team.calificacion = total ? Math.round(total / (5 * project.rubros.length) * 10 * 100) / 100 : 0;
        team.observaciones = obs.value;
        savedStatus.textContent = `Pendiente de envío: ${Fmt.grade(team.calificacion)}`;
        savedStatus.dataset.gradeLabel = `Guardada: ${Fmt.grade(team.calificacion)}`;
        Admin.updateTeamEvalRow(project, team);
        UI.toast("info", "Calificación en cola de envío. Puedes seguir revisando otros proyectos.", 6000);
        if (onSaved) onSaved();
      } catch (error) {
        UI.toast("danger", `No se pudo encolar la calificación: ${error.message}`);
      } finally {
        save.disabled = false;
      }
    });

    const removeEvidence = team.evidence ? h("button", {
      class: "btn btn-sm btn-outline-danger", type: "button", title: "Eliminar PDF del proyecto", "aria-label": "Eliminar PDF del proyecto",
      onclick: async () => {
        if (!(await UI.confirm(`¿Eliminar el PDF del proyecto «${team.nombre}»? El equipo podrá subir otro.`, { okText: "Eliminar", danger: true }))) return;
        try {
          const result = await UI.busy(removeEvidence, () => Api.call("deleteEvidence", { id: team.evidence.id }, "admin"));
          UI.toast("success", result.message);
          if (onSaved) onSaved();
          Admin.loadGroup();
        } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
      }
    }, icon("trash")) : null;

    return h("div", { class: "card card-soft h-100 apk-team-card" }, h("div", { class: "card-body p-3" },
      h("div", { class: "d-flex justify-content-between align-items-start mb-2" },
        h("div", { class: "apk-team-heading" }, h("div", { class: "fw-semibold apk-team-name", text: order ? `${order}. ${team.nombre}` : team.nombre }),
          savedStatus),
        preview),
      h("ul", { class: "list-unstyled small mb-2" }, team.members.map(m => h("li", { class: "apk-team-member" }, h("span", { class: "mono me-1", text: m.cuenta }), m.nombre))),
        team.evidence
          ? h("div", { class: "d-flex flex-wrap align-items-center gap-2 mb-2" },
              h("span", { class: "badge text-bg-success", text: `${order ? `Entrega ${order} · ` : ""}${Fmt.dateTime(team.evidence.enviado)}` }),
              h("a", { class: "btn btn-sm btn-outline-primary apk-team-evidence-link", href: team.evidence.url, target: "_blank", rel: "noopener noreferrer" }, icon("file-earmark-pdf", "me-1"), team.evidence.archivo || "Abrir evidencia PDF"),
              removeEvidence)
          : h("span", { class: "badge text-bg-secondary mb-2", text: "Aún no sube proyecto" }),
      h("div", { class: "mb-2 apk-team-rubrics" }, project.rubros.map(r => h("div", { class: "rubric-row small apk-team-rubric" }, h("span", { class: "apk-team-rubric-label", text: r }),
        Parts.starsInput(stars[r] || 0, n => { stars[r] = n; paintPreview(); }, r)))),
      obs,
      h("div", { class: "d-flex justify-content-between mt-2" },
        h("div", {},
          h("button", { class: "btn btn-sm btn-outline-secondary", type: "button", title: "Editar integrantes", onclick: () => Admin.editTeam(project, team) }, icon("pencil")),
          h("button", {
            class: "btn btn-sm btn-outline-danger ms-1", type: "button", title: "Eliminar equipo",
            onclick: async () => {
              if (!(await UI.confirm(`¿Eliminar el equipo «${team.nombre}»?`, { okText: "Eliminar", danger: true }))) return;
              try { UI.toast("success", (await Api.call("deleteTeam", { teamId: team.id }, "admin")).message); Admin.loadGroup(); }
              catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
            }
          }, icon("trash"))),
        save)
    ));
  },

  editProject(project) {
    const g = Admin.group;
    const projectComps = g.components.filter(c => c.tipo === "proyectos");
    const name = h("input", { class: "form-control", id: "pj-name", maxlength: "80", value: project ? project.nombre : "", placeholder: "Ej. Carrito con material reciclado" });
    const rubrics = h("textarea", { class: "form-control", id: "pj-rubrics", rows: "5" });
    rubrics.value = (project ? project.rubros : Admin.boot.defaults.rubrics).join("\n");
    const comp = h("select", { class: "form-select", id: "pj-comp" },
      h("option", { value: "", text: "— Ninguno (no cuenta en la calificación) —" }),
      projectComps.map(c => h("option", { value: c.id, selected: project ? project.componentId === c.id : projectComps.length === 1, text: `${c.nombre} (${Fmt.num(c.ponderacion)}%)` })));
    const open = h("input", { class: "form-check-input", type: "checkbox", id: "pj-open", checked: project ? project.abierto : true });

    const saveBtn = h("button", { class: "btn btn-primary", type: "button" }, icon("save", "me-1"), "Guardar");
    const m = UI.modal({
      title: project ? "Editar proyecto" : "Nuevo proyecto",
      body: h("div", { class: "vstack gap-3" },
        h("div", {}, h("label", { class: "form-label", for: "pj-name", text: "Nombre" }), name),
        h("div", {}, h("label", { class: "form-label", for: "pj-rubrics", text: "Rubros (uno por línea, cada uno de 1 a 5 estrellas)" }), rubrics,
          h("div", { class: "form-text", text: "Puedes cambiarlos después; la calificación se recalcula con los rubros vigentes." })),
        h("div", {}, h("label", { class: "form-label", for: "pj-comp", text: "Cuenta en el componente" }), comp,
          projectComps.length ? null : h("div", { class: "form-text text-warning-emphasis", text: "Este grupo no tiene un componente de tipo «Proyectos». Agrégalo en Ponderaciones para que cuente." })),
        h("div", { class: "form-check form-switch" }, open, h("label", { class: "form-check-label", for: "pj-open", text: "Registro de equipos abierto para alumnos" }))),
      footer: [h("button", { class: "btn btn-secondary", type: "button", "data-bs-dismiss": "modal", text: "Cancelar" }), saveBtn]
    });

    saveBtn.addEventListener("click", async () => {
      try {
        const payload = { id: project ? project.id : "", nombre: name.value, rubros: rubrics.value.split("\n"), componentId: comp.value, abierto: open.checked };
        const r = await UI.busy(saveBtn, () => Api.call("saveProject", { idCurso: g.group.id, project: payload }, "admin"));
        UI.toast("success", r.message);
        m.close();
        Admin.loadGroup();
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });
  },

  editTeam(project, team) {
    const name = h("input", { class: "form-control", id: "tm-name", maxlength: "50", value: team ? team.nombre : "" });
    const cuentas = h("textarea", { class: "form-control mono", id: "tm-cuentas", rows: "5", placeholder: "Un número de cuenta por línea" });
    cuentas.value = team ? team.members.map(m => m.cuenta).join("\n") : "";
    const saveBtn = h("button", { class: "btn btn-primary", type: "button" }, icon("save", "me-1"), "Guardar");

    const m = UI.modal({
      title: `${team ? "Editar" : "Agregar"} equipo · ${project.nombre}`,
      body: h("div", { class: "vstack gap-3" },
        h("div", {}, h("label", { class: "form-label", for: "tm-name", text: "Nombre del equipo" }), name),
        h("div", {}, h("label", { class: "form-label", for: "tm-cuentas", text: "Integrantes" }), cuentas,
          h("div", { class: "form-text", text: "Se valida que estén inscritos en el grupo y que no tengan otro equipo en este proyecto." }))),
      footer: [h("button", { class: "btn btn-secondary", type: "button", "data-bs-dismiss": "modal", text: "Cancelar" }), saveBtn]
    });

    saveBtn.addEventListener("click", async () => {
      try {
        const r = await UI.busy(saveBtn, () => Api.call("adminSaveTeam", { projectId: project.id, teamId: team ? team.id : "", nombre: name.value, cuentas: cuentas.value }, "admin"));
        UI.toast("success", r.message);
        m.close();
        Admin.loadGroup();
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });
  },

  /* ---------------- Pestaña: Evidencias ---------------- */
  sanitizeTaskHtml(value) {
    const template = document.createElement("template");
    template.innerHTML = String(value || "");
    const allowed = new Set(["p", "div", "br", "strong", "b", "em", "i", "u", "ul", "ol", "li", "blockquote", "h2", "h3", "h4", "a"]);
    const blocked = new Set(["script", "style", "iframe", "object", "svg", "math", "template"]);
    const clean = node => {
      if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.nodeValue);
      if (node.nodeType !== Node.ELEMENT_NODE) return null;
      const tag = node.tagName.toLowerCase();
      if (blocked.has(tag)) return document.createDocumentFragment();
      if (!allowed.has(tag)) {
        const fragment = document.createDocumentFragment();
        Array.from(node.childNodes).forEach(child => {
          const safe = clean(child);
          if (safe) fragment.append(safe);
        });
        return fragment;
      }
      const safe = document.createElement(tag);
      if (tag === "a") {
        const href = String(node.getAttribute("href") || "").trim();
        if (/^(https?:\/\/|mailto:)[^\s<>"]+$/i.test(href)) safe.setAttribute("href", href);
      }
      Array.from(node.childNodes).forEach(child => {
        const cleanChild = clean(child);
        if (cleanChild) safe.append(cleanChild);
      });
      return safe;
    };
    const result = document.createElement("div");
    Array.from(template.content.childNodes).forEach(node => {
      const safe = clean(node);
      if (safe) result.append(safe);
    });
    return result.innerHTML;
  },

  taskDateLabel(value) {
    const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return value || "Sin fecha";
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
    return date.toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" });
  },

  taskExpiryLabel(value) {
    const date = String(value || "");
    if (!date) return "";
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    return `${date < today ? "Venció" : "Vence"}: ${Admin.taskDateLabel(date)}`;
  },

  taskActivity(task) {
    const hasClosingDate = !!task.fechaCierre;
    const referenceDate = hasClosingDate ? task.fechaCierre : task.fechaInicio;
    const match = String(referenceDate || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) {
      return { label: "Sin fecha", className: "task-activity-open", title: "No hay una fecha válida para la última tarea." };
    }

    const year = Number(match[1]), month = Number(match[2]) - 1, day = Number(match[3]);
    const reference = Date.UTC(year, month, day);
    const parsed = new Date(reference);
    if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month || parsed.getUTCDate() !== day) {
      return { label: "Sin fecha", className: "task-activity-open", title: "No hay una fecha válida para la última tarea." };
    }
    const now = new Date();
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const daysUntil = (reference - today) / 86400000;
    const daysLabel = count => `${count} ${count === 1 ? "día" : "días"}`;

    if (!hasClosingDate) {
      const label = daysUntil > 0
        ? `Asignada en ${daysLabel(daysUntil)}`
        : daysUntil === 0 ? "Asignada hoy" : `Asignada hace ${daysLabel(-daysUntil)}`;
      return { label, className: "task-activity-open", title: "Sin fecha de cierre; se muestra el tiempo desde la asignación." };
    }
    if (daysUntil > 0) {
      return { label: `Cierra en ${daysLabel(daysUntil)}`, className: "task-activity-open", title: `Fecha de cierre: ${Admin.taskDateLabel(referenceDate)}.` };
    }
    if (daysUntil === 0) {
      return { label: "Cierra hoy", className: "task-activity-open", title: `Fecha de cierre: ${Admin.taskDateLabel(referenceDate)}.` };
    }
    return { label: `Venció hace ${daysLabel(-daysUntil)}`, className: "task-activity-closed", title: `Fecha de cierre: ${Admin.taskDateLabel(referenceDate)}.` };
  },

  viewTask(task) {
    const content = h("div", { class: "task-content" });
    const safeHtml = Admin.sanitizeTaskHtml(task.contenido);
    if (safeHtml) content.innerHTML = safeHtml;
    else content.append(h("p", { class: "text-body-secondary fst-italic mb-0", text: "Sin contenido adicional." }));

    const close = h("button", { class: "btn btn-secondary", type: "button", "data-bs-dismiss": "modal", text: "Cerrar" });
    const reuse = h("button", { class: "btn btn-outline-primary", type: "button" }, icon("copy", "me-1"), "Reutilizar");
    const edit = h("button", { class: "btn btn-primary", type: "button" }, icon("pencil", "me-1"), "Editar");
    const modal = UI.modal({
      title: [icon("journal-text", "me-2"), "Detalle de tarea"],
      body: h("div", {},
        h("h3", { class: "h5 mb-2", text: task.titulo }),
        h("div", { class: "d-flex flex-wrap gap-2 small text-body-secondary mb-3" },
          h("span", {}, icon("book", "me-1"), task.materia || "Materia no identificada"),
          h("span", {}, icon("people", "me-1"), task.grupo || task.grupoLabel || `Grupo eliminado (${task.idCurso})`),
          task.archivada ? h("span", { class: "badge text-bg-secondary", text: "Grupo eliminado" }) : null,
          h("span", {}, icon("calendar-event", "me-1"), "Asignada: ", Admin.taskDateLabel(task.fechaInicio)),
          task.fechaCierre ? h("span", {}, icon("calendar-x", "me-1"), "Cierre: ", Admin.taskDateLabel(task.fechaCierre)) : null),
        content),
      footer: [close, reuse, edit],
      size: "modal-lg"
    });
    edit.addEventListener("click", () => Admin.editTask(task));
    reuse.addEventListener("click", () => Admin.editTask(null, task));
    return modal;
  },

  editTask(task, template) {
    const groups = (Admin.boot && Admin.boot.groups) || [];
    const selectableGroups = task ? groups : groups.filter(g => g.active);
    const source = task || template || null;
    const localToday = () => {
      const date = new Date();
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    };
    const currentGroup = Admin.group && selectableGroups.find(g => g.id === Admin.group.group.id);
    const selectedGroup = task ? task.idCurso : (currentGroup && currentGroup.id) || (selectableGroups[0] && selectableGroups[0].id) || "";
    const groupOptions = selectableGroups.map(g => h("option", { value: g.id, selected: g.id === selectedGroup, text: `${g.label}${g.ciclo ? ` (${g.ciclo})` : ""}` }));
    if (task && task.archivada && !groups.some(g => g.id === task.idCurso)) {
      groupOptions.unshift(h("option", { value: task.idCurso, selected: true, text: `Historial · ${task.grupoLabel || task.idCurso}` }));
    }
    const group = h("select", { class: "form-select", "aria-label": "Grupo" },
      groupOptions);
    const title = h("input", { class: "form-control", type: "text", maxlength: "200", required: true, value: source ? source.titulo : "", placeholder: "Título de la tarea", "aria-label": "Título de la tarea" });
    const start = h("input", { class: "form-control", type: "date", required: true, value: task && task.fechaInicio ? task.fechaInicio : localToday(), "aria-label": "Fecha de asignación" });
    const end = h("input", { class: "form-control", type: "date", value: task ? task.fechaCierre || "" : "", "aria-label": "Fecha de cierre" });
    const editor = h("div", {
      class: "form-control task-editor",
      contenteditable: "true",
      role: "textbox",
      "aria-label": "Contenido de la tarea",
      "aria-multiline": "true",
      spellcheck: "true"
    });
    editor.id = "task-editor";
    editor.innerHTML = Admin.sanitizeTaskHtml(source ? source.contenido : "");

    const commandButton = (iconName, label, command) => h("button", {
      class: "btn btn-sm btn-outline-secondary",
      type: "button",
      title: label,
      "aria-label": label,
      onmousedown: e => e.preventDefault(),
      onclick: () => { editor.focus(); document.execCommand(command, false, null); }
    }, icon(iconName));
    const toolbar = h("div", { class: "btn-toolbar gap-1 mb-1", role: "toolbar", "aria-label": "Formato del contenido" },
      commandButton("type-bold", "Negritas", "bold"),
      commandButton("type-italic", "Cursivas", "italic"),
      commandButton("type-underline", "Subrayado", "underline"),
      commandButton("eraser", "Borrar formato", "removeFormat"),
      commandButton("list-ul", "Lista con viñetas", "insertUnorderedList"),
      commandButton("list-ol", "Lista numerada", "insertOrderedList"));
    const field = (label, input, id) => h("div", { class: "mb-3" },
      h("label", { class: "form-label", for: id, text: label }), input);
    group.id = "task-group";
    title.id = "task-title";
    start.id = "task-start";
    end.id = "task-end";

    const save = h("button", { class: "btn btn-primary", type: "button" }, icon("save", "me-1"), "Guardar tarea");
    const cancel = h("button", { class: "btn btn-secondary", type: "button", text: task ? "Volver al detalle" : "Cancelar" });
    const modal = UI.modal({
      title: [icon(task ? "pencil" : template ? "copy" : "plus-lg", "me-2"), task ? "Editar tarea" : template ? "Reutilizar tarea" : "Nueva tarea"],
      body: h("div", {},
        field("Grupo", group, group.id),
        field("Título", title, title.id),
        h("div", { class: "row g-2" },
          h("div", { class: "col-12 col-md-6" }, field("Fecha en que se deja", start, start.id)),
          h("div", { class: "col-12 col-md-6" }, field("Fecha de cierre (opcional)", end, end.id))),
        h("div", { class: "mb-3" },
          h("label", { class: "form-label", for: "task-editor", text: "Contenido (opcional)" }),
          toolbar,
          editor,
          h("div", { class: "form-text", text: "La materia se toma del grupo y queda guardada en el historial. Usa la barra para aplicar formato; las tareas no generan calificación ni ponderación." }))),
      footer: [cancel, save],
      size: "modal-lg"
    });

    cancel.addEventListener("click", () => {
      if (task) Admin.viewTask(task);
      else modal.close();
    });
    save.addEventListener("click", async () => {
      if (!group.value) return UI.toast("warning", "Selecciona un grupo para la tarea.");
      if (!title.value.trim()) { title.focus(); return UI.toast("warning", "Escribe el título de la tarea."); }
      if (!start.value) { start.focus(); return UI.toast("warning", "Selecciona la fecha en que se deja la tarea."); }
      if (end.value && end.value < start.value) { end.focus(); return UI.toast("warning", "La fecha de cierre no puede ser anterior a la fecha de asignación."); }
      if (editor.innerHTML.length > 16000) return UI.toast("warning", "El contenido no puede exceder 16,000 caracteres.");
      const contenido = editor.textContent.trim() ? Admin.sanitizeTaskHtml(editor.innerHTML) : "";
      try {
        const result = await UI.busy(save, () => Api.call("saveTask", {
          id: task ? task.id : "",
          idCurso: group.value,
          titulo: title.value,
          contenido,
          fechaInicio: start.value,
          fechaCierre: end.value
        }, "admin"));
        UI.toast("success", result.message);
        modal.close();
        if (Admin.pane("tareas").dataset.loaded === "true") Admin.refreshTab("tareas");
      } catch (error) {
        if (error.code !== "AUTH") UI.toast("danger", error.message);
      }
    });
  },

  taskLibrary(tasks) {
    const subjects = [...new Set(tasks.map(task => task.materia).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, "es"));
    const filter = h("select", { class: "form-select form-select-sm w-auto", "aria-label": "Filtrar por materia" },
      h("option", { value: "", text: "Todas las materias" }),
      subjects.map(materia => h("option", { value: materia, text: materia })),
      tasks.some(task => !task.materia) ? h("option", { value: "__unknown__", text: "Materia no identificada" }) : null);
    const list = h("div", { class: "list-group task-library-list" });
    const draw = () => {
      const selected = filter.value;
      const visible = tasks.filter(task => !selected
        || (selected === "__unknown__" ? !task.materia : task.materia === selected));
      if (!visible.length) {
        list.replaceChildren(UI.empty("journal-x", "No hay tareas guardadas para esta materia."));
        return;
      }
      list.replaceChildren(...visible.map(task => h("button", {
        class: "list-group-item list-group-item-action text-start",
        type: "button",
        onclick: () => Admin.viewTask(task)
      },
        h("div", { class: "d-flex align-items-center gap-2" },
          h("span", { class: "fw-semibold text-truncate", text: task.titulo }),
          task.archivada ? h("span", { class: "badge text-bg-secondary flex-shrink-0", text: "Histórica" }) : null),
        h("div", { class: "small text-body-secondary mt-1" },
          task.materia || "Materia no identificada",
          " · ",
          task.grupo || task.grupoLabel || `Grupo eliminado (${task.idCurso})`,
          " · Asignada: ",
          Admin.taskDateLabel(task.fechaInicio)))));
    };
    filter.addEventListener("change", draw);
    draw();
    return UI.modal({
      title: [icon("archive", "me-2"), "Biblioteca de tareas"],
      body: h("div", {},
        h("p", { class: "small text-body-secondary", text: "Incluye el historial de todos los grupos. Las tareas aparecen en el orden en que se registraron; reutilizar crea una copia independiente." }),
        h("div", { class: "d-flex justify-content-end mb-2" }, filter),
        list),
      size: "modal-lg"
    });
  },

  async tabTasks(content) {
    const groups = (Admin.boot && Admin.boot.groups) || [];
    const activeGroups = groups.filter(g => g.active);
    const request = Admin.taskLoadToken = (Admin.taskLoadToken || 0) + 1;
    let tasks = [];
    const newTask = h("button", {
      class: "btn btn-sm btn-primary",
      type: "button",
      disabled: !activeGroups.length,
      onclick: () => Admin.editTask(null)
    }, icon("plus-lg", "me-1"), "Nueva tarea");
    const library = h("button", {
      class: "btn btn-sm btn-outline-primary",
      type: "button",
      disabled: true,
      onclick: () => Admin.taskLibrary(tasks)
    }, icon("archive", "me-1"), "Biblioteca");
    const rowCount = Rows.counter();
    const filterTasks = (q = Admin._taskQuery || "") => {
      Admin._taskQuery = q;
      const items = Array.from(content.querySelectorAll("[data-task-search]"));
      items.forEach(el => el.classList.toggle("d-none", !Rows.match(q, el.dataset.taskSearch)));
      // Al buscar se abren los grupos con resultados y se ocultan los demás
      content.querySelectorAll(".task-accordion .accordion-item").forEach(group => {
        const any = !!group.querySelector("[data-task-search]:not(.d-none)");
        group.classList.toggle("d-none", !any);
        if (q && any) { group.querySelector(".accordion-collapse").classList.add("show"); group.querySelector(".accordion-button").classList.remove("collapsed"); }
      });
      Rows.count(rowCount, items.filter(el => !el.classList.contains("d-none")).length, items.length, "tareas");
    };
    Admin.toolbar(content).replaceChildren(h("div", { class: "w-100 d-flex flex-wrap align-items-center gap-2" },
      Admin.searchBox("Buscar tarea o grupo…", filterTasks, Admin._taskQuery || ""), rowCount, newTask, library));

    UI.loading(content, "Cargando tareas…");
    try {
      const result = await Api.call("listTasks", {}, "admin");
      if (request !== Admin.taskLoadToken) return;
      tasks = result.tasks || [];
      library.disabled = !tasks.length;
      library.replaceChildren(icon("archive", "me-1"), `Biblioteca${tasks.length ? ` (${tasks.length})` : ""}`);
      if (!groups.length) {
        content.replaceChildren(UI.empty("archive", tasks.length
          ? "No hay grupos actuales. El historial sigue disponible en Biblioteca."
          : "Crea un grupo antes de registrar tareas."));
        return;
      }
      const groupsWithTasks = groups
        .filter(g => tasks.some(task => task.idCurso === g.id))
        .sort((a, b) => b.label.localeCompare(a.label, "es", { sensitivity: "base" }));
      if (!groupsWithTasks.length) {
        content.replaceChildren(UI.empty("journal-x", tasks.length
          ? "No hay tareas en los grupos actuales. El historial sigue disponible en Biblioteca."
          : "Aún no hay tareas registradas. Crea una nueva para que aparezca su grupo."));
        return;
      }
      const accordion = h("div", { class: "accordion task-accordion", id: "task-groups" });
      groupsWithTasks.forEach((g, index) => {
        const groupTasks = tasks
          .filter(task => task.idCurso === g.id)
          .sort((a, b) => String(b.titulo || "").localeCompare(String(a.titulo || ""), "es", { sensitivity: "base" }));
        const latestTask = groupTasks.reduce((latest, task) =>
          (task.fechaInicio || "") > (latest.fechaInicio || "") ? task : latest, groupTasks[0]);
        const latestActivity = Admin.taskActivity(latestTask);
        const collapseId = `task-collapse-${request}-${index}`;
        const open = index === 0;
        const titles = h("div", { class: "list-group list-group-flush" }, groupTasks.map(task => h("button", {
            class: "list-group-item list-group-item-action text-start",
            type: "button",
            dataset: { taskSearch: `${task.titulo} ${g.label}` },
            onclick: () => Admin.viewTask(task)
          },
            h("span", { class: "d-flex flex-wrap justify-content-between align-items-center gap-2" },
              h("span", { class: "text-break", text: task.titulo }),
              task.fechaCierre ? h("span", { class: "small text-body-secondary text-nowrap", text: Admin.taskExpiryLabel(task.fechaCierre) }) : null))));
        accordion.append(h("div", { class: "accordion-item" },
          h("h2", { class: "accordion-header" },
            h("button", {
              class: `accordion-button ${open ? "" : "collapsed"}`,
              type: "button",
              "data-bs-toggle": "collapse",
              "data-bs-target": `#${collapseId}`,
              "aria-expanded": String(open),
              "aria-controls": collapseId
            },
              h("span", { class: "fw-semibold text-break", text: g.label }),
              h("span", {
                class: `badge rounded-pill task-last-activity ${latestActivity.className} ms-auto me-2`,
                title: latestActivity.title,
                "aria-label": `Última tarea asignada: ${latestActivity.label}. ${latestActivity.title}`,
                text: latestActivity.label
              }),
              h("span", { class: "badge rounded-pill text-bg-secondary flex-shrink-0", text: `${groupTasks.length} ${groupTasks.length === 1 ? "tarea" : "tareas"}` }))),
          h("div", {
            id: collapseId,
            class: `accordion-collapse collapse ${open ? "show" : ""}`,
            "data-bs-parent": "#task-groups"
          }, h("div", { class: "accordion-body p-0" }, titles))));
      });
      content.replaceChildren(
        h("p", { class: "small text-body-secondary mb-2", text: "Solo se muestran grupos con tareas. En Biblioteca puedes consultar el historial de grupos eliminados y reutilizar tareas como copias independientes." }),
        accordion);
      filterTasks();
    } catch (error) {
      if (error.code !== "AUTH" && request === Admin.taskLoadToken) content.replaceChildren(UI.empty("wifi-off", error.message));
    }
  },

  async tabEvidence(content) {
    const renderToken = Admin.evidenceLoadToken = (Admin.evidenceLoadToken || 0) + 1;
    const estado = h("select", { class: "form-select form-select-sm w-auto", "aria-label": "Estado" },
      [["Pendiente", "Pendientes"], ["Aplicada", "Aplicadas"], ["Rechazada", "Rechazadas"], ["", "Todas"]].map(([v, t]) => h("option", { value: v, selected: Prefs.get("evFilter") === v, text: t })));
    const onlyGroup = h("input", { class: "form-check-input", type: "checkbox", id: "ev-only-group" });

    const load = async () => {
      const request = Admin.evidenceRequestToken = (Admin.evidenceRequestToken || 0) + 1;
      Prefs.set("evFilter", estado.value);
      UI.loading(content);
      try {
        const result = await Api.call("listEvidence", { estado: estado.value, idCurso: onlyGroup.checked && Admin.group ? Admin.group.group.id : "" }, "admin");
        if (renderToken !== Admin.evidenceLoadToken || request !== Admin.evidenceRequestToken) return;
        Admin.evidence = result;
        if (estado.value === "Pendiente") Admin.updateEvidenceBadge(Admin.evidence.items.length);
        Admin.drawEvidence(content);
      } catch (error) {
        if (renderToken === Admin.evidenceLoadToken && request === Admin.evidenceRequestToken && error.code !== "AUTH") {
          content.replaceChildren(UI.empty("wifi-off", error.message));
        }
      }
    };
    estado.addEventListener("change", load);
    onlyGroup.addEventListener("change", load);

    const view = ES_APK ? "tarjetas" : Prefs.get("evView") === "tabla" ? "tabla" : "tarjetas";
    const viewBtn = (v, iconName, label) => h("button", {
      class: `btn btn-sm ${view === v ? "btn-dark" : "btn-outline-secondary"}`, type: "button", "aria-pressed": String(view === v),
      onclick: () => { Prefs.set("evView", v); Admin.drawEvidence(content); viewBtns.querySelectorAll("button").forEach(b => { const on = b.dataset.v === Prefs.get("evView"); b.className = `btn btn-sm ${on ? "btn-dark" : "btn-outline-secondary"}`; }); },
      dataset: { v }
    }, icon(iconName, "me-1"), label);
    const viewBtns = ES_APK ? null : h("div", { class: "btn-group ms-auto", role: "group", "aria-label": "Vista" }, viewBtn("tarjetas", "grid-3x2-gap", "Tarjetas"), viewBtn("tabla", "table", "Tabla"));
    Admin.toolbar(content).replaceChildren(h("div", { class: "apk-evidence-toolbar w-100 d-flex flex-wrap align-items-center gap-3" }, estado,
      h("div", { class: "form-check mb-0" }, onlyGroup, h("label", { class: "form-check-label small", for: "ev-only-group", text: "Solo el grupo seleccionado" })),
      Admin.searchBox("Buscar alumno o actividad…", q => { Admin._evQuery = q; if (Admin.evidence) Admin.drawEvidence(content); }, Admin._evQuery || ""),
      Admin._evCount = Rows.counter(),
      viewBtns));
    await load();
  },

  /** Formulario de revisión de una evidencia (se usa en tarjeta y en modal). */
  evidenceReview(ev, onDone) {
    const comps = Admin.evidence.componentsByCourse[ev.idCurso] || [];
    const points = h("input", { class: "form-control form-control-sm", type: "number", min: "0", step: "0.1", value: ev.puntos ?? "", placeholder: "Puntos", "aria-label": "Puntos" });
    const comp = h("select", { class: "form-select form-select-sm", "aria-label": "Sumar a" },
      h("option", { value: "", text: comps.length ? "Sumar a…" : "Sin componentes manuales" }),
      comps.map(c => h("option", { value: c.id, selected: ev.componentId === c.id, text: `${c.nombre} (/${c.maximo})` })));
    const note = h("input", { class: "form-control form-control-sm", maxlength: "500", value: ev.nota || "", placeholder: "Visible para el alumno si rechazas", "aria-label": "Nota para el alumno en caso de rechazo" });
    const act = (estado, btn) => async () => {
      try {
        const r = await UI.busy(btn, () => Api.call("reviewEvidence", { id: ev.id, estado, puntos: points.value, componentId: comp.value, nota: note.value }, "admin"));
        UI.toast("success", r.message);
        if (onDone) onDone();
        Admin.tabEvidence(Admin.content("evidencias"));
        if (Admin.group && ev.idCurso === Admin.group.group.id) Admin.group = await Api.call("groupData", { idCurso: ev.idCurso }, "admin");
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    };
    const apply = h("button", { class: "btn btn-sm btn-success", type: "button" }, icon("check2", "me-1"), "Aplicar");
    const reject = h("button", { class: "btn btn-sm btn-outline-danger", type: "button" }, icon("x-lg", "me-1"), "Rechazar");
    const pending = h("button", { class: "btn btn-sm btn-outline-secondary", type: "button" }, icon("hourglass-split", "me-1"), "Pendiente");
    apply.addEventListener("click", act("Aplicada", apply));
    reject.addEventListener("click", act("Rechazada", reject));
    pending.addEventListener("click", act("Pendiente", pending));
    const remove = h("button", { class: "btn btn-sm btn-outline-danger", type: "button" }, icon("trash", "me-1"), "Eliminar evidencia");
    remove.addEventListener("click", async () => {
      if (!(await UI.confirm(`¿Eliminar la evidencia «${ev.titulo}»? El alumno podrá subir un PDF nuevo.`, { okText: "Eliminar", danger: true }))) return;
      try {
        const result = await UI.busy(remove, () => Api.call("deleteEvidence", { id: ev.id }, "admin"));
        UI.toast("success", result.message);
        if (onDone) onDone();
        Admin.tabEvidence(Admin.content("evidencias"));
        if (Admin.group && ev.idCurso === Admin.group.group.id) Admin.loadGroup();
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });
    if (ev.esProyectoEquipo) {
      return h("div", {},
        h("p", { class: "small text-body-secondary", text: "Evidencia PDF compartida por el equipo." }),
        h("div", { class: "d-flex justify-content-end" }, remove));
    }
    return h("div", {},
      h("div", { class: "row g-2" }, h("div", { class: "col-4" }, points), h("div", { class: "col-8" }, comp), h("div", { class: "col-12" }, note)),
      h("div", { class: "d-flex justify-content-between gap-2 mt-2" },
        remove,
        h("div", { class: "d-flex gap-2" }, ev.estado !== "Pendiente" ? pending : null, reject, apply)));
  },

  drawEvidence(content) {
    const all = Admin.evidence.items;
    const redraw = () => Admin.drawEvidence(content);
    const items = Rows.sort(all.filter(ev => Rows.match(Admin._evQuery || "", ev.nombre, ev.cuenta, ev.titulo, ev.grupo, ev.tipo)), Admin.sorts.evidence, {
      nombre: ev => ev.nombre, grupo: ev => ev.grupo, tipo: ev => ev.tipo, titulo: ev => ev.titulo, enviado: ev => ev.enviado, estado: ev => ev.estado, puntos: ev => ev.puntos
    });
    if (Admin._evCount) Rows.count(Admin._evCount, items.length, all.length, "actividades");
    if (all.length && !items.length) { content.replaceChildren(UI.empty("search", "Ninguna actividad coincide con la búsqueda.")); return; }
    if (!items.length) { content.replaceChildren(UI.empty("inbox", "No hay actividades extracurriculares con ese filtro.")); return; }
    const badge = { Pendiente: "text-bg-warning", Aplicada: "text-bg-success", Rechazada: "text-bg-danger" };
    const who = ev => h("a", { href: "#", class: "link-body-emphasis", ...Admin.profileHover(ev.cuenta), onclick: e => { e.preventDefault(); Admin.openProfile(ev.cuenta); } }, `${ev.cuenta} · ${ev.nombre}`);
    const fileBtn = ev => ev.url ? h("a", { class: "btn btn-sm btn-outline-primary", href: ev.url, target: "_blank", rel: "noopener noreferrer", title: ev.archivo || "Abrir" }, icon("box-arrow-up-right")) : null;

    if (!ES_APK && Prefs.get("evView") === "tabla") {
      content.replaceChildren(h("div", { class: "table-wrap auto-h" }, h("table", { class: "table table-sm table-hover table-cch mb-0" },
        h("thead", {}, h("tr", {}, [["nombre", "Alumno"], ["grupo", "Grupo"], ["tipo", "Tipo"], ["titulo", "Actividad"], ["enviado", "Enviada"], ["estado", "Estado"], ["puntos", "Puntos"]]
          .map(([key, label], i) => Rows.head(Admin.sorts.evidence, key, label, redraw, { cls: i < 4 ? "text-start" : "" })), h("th", {}, h("span", { class: "visually-hidden", text: "Acciones" })))),
        h("tbody", {}, items.map(ev => h("tr", {},
          h("td", { class: "text-start small" }, who(ev)),
          h("td", { class: "text-start small", text: ev.grupo }),
          h("td", { class: "text-start small", text: ev.tipo }),
          h("td", { class: "text-start small text-truncate", style: { maxWidth: "260px" }, title: ev.descripcion || ev.titulo, text: ev.titulo }),
          h("td", { class: "small", text: Fmt.date(ev.enviado) }),
          h("td", {}, h("span", { class: `badge ${badge[ev.estado]}`, text: ev.estado })),
          h("td", { class: "small", text: ev.estado === "Aplicada" ? `+${Fmt.num(ev.puntos)}` : "—" }),
          h("td", { class: "text-nowrap" }, fileBtn(ev), " ",
            h("button", {
              class: "btn btn-sm btn-primary", type: "button", title: "Revisar",
              onclick: () => {
                let m;
                m = UI.modal({
                  title: [icon("clipboard-check", "me-2"), ev.titulo],
                  body: h("div", {},
                    h("div", { class: "small text-body-secondary mb-2" }, who(ev), ` · ${ev.grupo} · ${ev.tipo} · ${Fmt.date(ev.enviado)}`),
                    ev.descripcion ? h("p", { class: "small", text: ev.descripcion }) : null,
                    ev.url ? h("a", { class: "btn btn-sm btn-outline-primary mb-3", href: ev.url, target: "_blank", rel: "noopener noreferrer" }, icon("box-arrow-up-right", "me-1"), ev.archivo || "Abrir archivo") : null,
                    Admin.evidenceReview(ev, () => m && m.close()))
                });
              }
            }, icon("clipboard-check", "me-1"), "Revisar"))))))));
      return;
    }

    content.replaceChildren(h("div", { class: "row g-3" }, items.map(ev => h("div", { class: "col-12 col-lg-6 col-xxl-4" },
      h("div", { class: `card card-soft h-100 border-start border-4 border-${badge[ev.estado].replace("text-bg-", "")}` }, h("div", { class: "card-body" },
        h("div", { class: "d-flex justify-content-between gap-2" },
          h("div", {},
            h("div", { class: "fw-semibold", text: ev.titulo }),
            h("div", { class: "small text-body-secondary" }, who(ev), ` · ${ev.grupo}`),
            h("div", { class: "small text-body-secondary", text: `${ev.tipo} · ${Fmt.date(ev.enviado)}` })),
          h("div", { class: "d-flex flex-column align-items-end gap-1" }, h("span", { class: `badge ${badge[ev.estado]}`, text: ev.estado }), fileBtn(ev))),
        ev.descripcion ? h("p", { class: "small mt-2 mb-2", text: ev.descripcion }) : null,
        h("hr", { class: "my-2" }),
        Admin.evidenceReview(ev)))))));
  },

  /* ---------------- Pestaña: Alumnos ---------------- */
  tabStudents(content) {
    const input = h("input", { type: "search", class: "form-control", id: "stu-search", placeholder: "Número de cuenta o nombre (mín. 3 caracteres)", "aria-label": "Buscar alumno" });
    const results = h("div", { class: "list-group" });

    const search = async () => {
      const q = input.value.trim();
      if (q.length < 3) { results.replaceChildren(); return; }
      UI.loading(results);
      try {
        const r = await Api.call("searchStudents", { q }, "admin");
        results.replaceChildren(...(r.results.length ? r.results.map(s => h("button", {
          type: "button", class: "list-group-item list-group-item-action", ...Admin.profileHover(s.cuenta), onclick: () => Admin.openProfile(s.cuenta)
        },
          h("div", { class: "d-flex justify-content-between gap-2" },
            h("span", {}, h("span", { class: "mono me-2", text: s.cuenta }), s.nombre),
            h("span", {}, s.cursos.length > 1 ? h("span", { class: "badge text-bg-info me-1", text: `${s.cursos.length} grupos` }) : null,
              s.comments ? h("span", { class: "badge text-bg-warning" }, icon("chat-left-text"), ` ${s.comments}`) : null)),
          h("div", { class: "small text-body-secondary", text: s.cursos.join(" · ") || "Sin curso" })
        )) : [h("div", { class: "list-group-item text-body-secondary", text: "Sin resultados." })]));
      } catch (error) { if (error.code !== "AUTH") results.replaceChildren(h("div", { class: "list-group-item text-danger", text: error.message })); }
    };
    input.addEventListener("input", debounce(search, 400));

    content.replaceChildren(h("div", { class: "card card-soft" }, h("div", { class: "card-body" },
      h("h2", { class: "h6", text: "Ficha del alumno" }),
      h("p", { class: "small text-body-secondary", text: "Un mismo número de cuenta puede estar en varios grupos o ciclos (p. ej. Estadística y Cibernética). Aquí ves todas sus inscripciones y comentarios juntos." }),
      input, h("div", { class: "mt-3" }, results))));
    input.focus();
  },

  /* ---- Ficha rápida: se adelanta la misma lectura y se muestra lo que ya está en memoria ---- */
  PROFILE_HOVER_MS: 150,        // pausa del cursor sobre el nombre antes de adelantar la ficha
  PROFILE_FRESH_MS: 30000,      // una ficha recién traída no se vuelve a pedir
  PROFILE_MAX_PREFETCH: 2,      // fichas adelantadas a la vez
  // Orden elegido en cada tabla; siempre se empieza por nombre
  sorts: { att: { key: "nombre", dir: 1 }, roll: { key: "nombre", dir: 1 }, teams: { key: "nombre", dir: 1 }, evidence: { key: "nombre", dir: 1 } },
  _profiles: new Map(),         // cuenta → { epoch, t, promise, done }

  /** Pide la ficha una sola vez; si hubo una escritura después de pedirla, la vuelve a pedir. */
  fetchProfile(cuenta) {
    const last = Admin._profiles.get(cuenta);
    if (last && last.epoch === Cache.epoch && (!last.done || Date.now() - last.t < Admin.PROFILE_FRESH_MS)) return last.promise;
    const entry = { epoch: Cache.epoch, t: Date.now(), done: false };
    const previous = last && !last.done ? last.promise.catch(() => {}) : Promise.resolve();
    entry.promise = previous.then(() => Api.call("studentProfile", { cuenta }, "admin")).then(p => {
      entry.done = true;
      entry.t = Date.now();
      if (entry.epoch === Cache.epoch) Cache.set("p:" + cuenta, p, Cache.TTL_PROFILE_MS);
      return p;
    });
    Admin._profiles.set(cuenta, entry);
    const drop = () => { if (Admin._profiles.get(cuenta) === entry) Admin._profiles.delete(cuenta); };
    // Los datos quedan solo en Cache (respeta la preferencia y se borra con Salir)
    entry.promise.then(() => { if (Cache.on()) setTimeout(drop, Admin.PROFILE_FRESH_MS); else drop(); }, drop);
    return entry.promise;
  },

  /** Adelanta la ficha cuando el cursor (o el teclado) se detiene en el nombre. */
  profileHover(cuenta) {
    let timer = null;
    const cancel = () => clearTimeout(timer);
    const start = () => {
      cancel();
      timer = setTimeout(() => {
        if (!Cache.on() || !Session.get("admin") || Cache.get("p:" + cuenta)) return;
        if (Array.from(Admin._profiles.values()).filter(x => !x.done).length >= Admin.PROFILE_MAX_PREFETCH) return;
        Admin.fetchProfile(cuenta).catch(() => { /* al abrir la ficha se reintenta y se avisa */ });
      }, Admin.PROFILE_HOVER_MS);
    };
    return { onpointerenter: start, onpointerleave: cancel, onfocus: start, onblur: cancel };
  },

  /** Ficha inicial con lo que la tabla del grupo ya tiene; null si el alumno no está en ese grupo. */
  profilePreview(cuenta) {
    const g = Admin.group;
    const s = g && g.students.find(x => x.cuenta === cuenta);
    if (!s) return null;
    return {
      partial: true, cuenta, nombres: [s.nombre].filter(Boolean), correos: [], enrollments: [], comments: [], evidences: [], history: [],
      statuses: g.statuses,
      groups: [{
        idCurso: g.group.id, label: g.group.label, ciclo: g.group.ciclo, status: s.status,
        attendance: s.counts && g.attendance
          ? { counts: s.counts, dates: g.attendance.dates.map((d, i) => ({ key: d.key, label: d.label, status: s.statuses[i] || "" })) }
          : null,
        components: g.components, items: s.items, final: s.final,
        projects: (g.projects || []).map(p => ({
          id: p.id, nombre: p.nombre, rubros: p.rubros,
          team: p.teams.find(t => t.members.some(m => m.cuenta === cuenta)) || null
        }))
      }]
    };
  },

  async openProfile(cuenta) {
    const body = h("div");
    UI.loading(body);
    UI.modal({ title: [icon("person-vcard", "me-2"), "Ficha ", h("span", { class: "mono", text: cuenta })], body, size: "modal-xl" });
    // Ficha en caché (15 min): se muestra al instante y se actualiza en segundo plano.
    const cached = Cache.get("p:" + cuenta);
    const preview = cached ? null : Admin.profilePreview(cuenta);
    if (cached) Admin.drawProfile(body, cached.d);
    else if (preview) Admin.drawProfile(body, preview);
    // La vista inicial es solo de lectura: se edita cuando llega la ficha completa
    body.inert = !!preview;
    try {
      const p = await Admin.fetchProfile(cuenta);
      body.inert = false;
      if (!cached || JSON.stringify(cached.d) !== JSON.stringify(p)) Admin.drawProfile(body, p);
    } catch (error) { body.inert = false; if (error.code !== "AUTH" && !cached) body.replaceChildren(UI.empty("exclamation-octagon", error.message)); }
  },

  /**
   * Ficha en UNA sola vista:
   *   arriba  → una card de resumen por grupo (clic = cambia el detalle);
   *             por defecto el grupo que tienes abierto en la tabla
   *   abajo   → detalle del grupo elegido (asistencia, calificaciones, proyectos)
   *             + comentarios, evidencias, inscripciones e historial
   */
  drawProfile(body, p) {
    UI.disposePopovers(body);
    const groups = p.groups || [];
    const current = Admin.group && groups.find(gr => gr.idCurso === Admin.group.group.id);
    let selected = (current || groups[0] || {}).idCurso;

    const section = (title, iconName, ...children) => h("section", { class: "profile-section" },
      h("h3", { class: "profile-title" }, icon(iconName, "me-1"), title), ...children);

    // Secciones plegables (v7.1): lo secundario de la ficha arranca cerrado.
    const collapsible = (title, iconName, open, ...children) => h("details", { class: "profile-section profile-collapse", open: open || undefined },
      h("summary", { class: "profile-title" }, icon(iconName, "me-1"), title), ...children);

    // ---------- Cards de grupos ----------
    const cardsRow = h("div", { class: "row g-3 mb-3" });
    const detail = h("div");
    const drawCards = () => cardsRow.replaceChildren(...groups.map(gr => {
      const c = gr.attendance ? gr.attendance.counts : null;
      const pct = c ? Parts.pct(c) : null;
      const faltas = h("span", { class: "px-2 rounded", text: c ? c.falta : "—" });
      if (c) Parts.applyFaltas(faltas, c.falta);
      const active = gr.idCurso === selected;
      return h("div", { class: `col-12 ${groups.length > 1 ? "col-md-6" : ""}` },
        h("button", {
          type: "button", class: `group-card w-100 text-start ${active ? "active" : ""}`, "aria-pressed": String(active),
          onclick: () => { selected = gr.idCurso; drawCards(); drawDetail(); }
        },
          h("div", { class: "d-flex justify-content-between align-items-start gap-2" },
            h("div", {}, h("div", { class: "fw-semibold", text: gr.label }), h("div", { class: "small text-body-secondary", text: gr.ciclo })),
            active ? h("span", { class: "badge text-bg-dark", text: "viendo" }) : null),
          h("div", { class: "group-stats" },
            h("div", {}, h("b", { class: gr.final !== null && gr.final < CONFIG.RISK_THRESHOLD ? "text-danger" : "", text: Fmt.grade(gr.final) }), h("small", { text: "promedio" })),
            h("div", {}, h("b", { text: pct === null ? "—" : `${pct}%` }), h("small", { text: "asistencia" })),
            h("div", {}, h("b", {}, faltas), h("small", { text: "faltas" })),
            h("div", {}, h("b", { text: c ? c.justificante : "—" }), h("small", { text: "justif." })))));
    }));

    // ---------- Detalle del grupo elegido ----------
    const profileAttendance = h("div", { class: "d-flex align-items-center gap-2 flex-wrap" });
    const drawDetail = () => {
      UI.disposePopovers(detail);
      const gr = groups.find(x => x.idCurso === selected);
      if (!gr) { detail.replaceChildren(); return; }

      // Pasar asistencia desde la ficha: fecha + marca (crea la columna si es nueva)
      const pad2 = v => String(v).padStart(2, "0");
      const nowD = new Date();
      const todayKey = `${nowD.getFullYear()}-${pad2(nowD.getMonth() + 1)}-${pad2(nowD.getDate())}`;
      const markDate = h("input", { type: "date", class: "form-control form-control-sm w-auto", value: todayKey, max: todayKey, "aria-label": "Fecha para pasar asistencia" });
      const markOpts = [
        { v: "Asistencia", k: "✓", cls: "success", label: "Asistencia" },
        { v: "Falta", k: "✗", cls: "danger", label: "Falta" },
        { v: "Justificante", k: "J", cls: "info", label: "Justificante" }
      ];
      const saveMark = async (dateKey, status, btn) => {
        if (!dateKey) return UI.toast("warning", "Elige una fecha.");
        if (dateKey > todayKey) return UI.toast("warning", "No se puede pasar lista de una fecha futura.");
        try {
          const r = await UI.busy(btn, () => Api.call("saveRollCall", { idCurso: gr.idCurso, date: dateKey, marks: [{ cuenta: p.cuenta, status }] }, "admin"));
          const hadAtt = !!gr.attendance;
          const isNew = hadAtt && !gr.attendance.dates.some(d => d.key === dateKey);
          Admin.applyRollMark(gr.idCurso, p.cuenta, dateKey, status, gr.attendance);
          UI.toast("success", `${dateKey}: ${Parts.statusInfo(status).label}. ${r.message}`);
          if (!hadAtt) Admin.openProfile(p.cuenta);
          else { drawCards(); if (isNew) drawDetail(); }
        } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
      };
      const gradesTable = gr.components.length
        ? h("table", { class: "table table-sm table-cch mb-0" },
            h("thead", {}, h("tr", {}, h("th", { class: "text-start", text: "Componente" }), h("th", { text: "Peso" }), h("th", { text: "Calif." }))),
            h("tbody", {}, gr.components.map(cp => h("tr", {},
              h("td", { class: "text-start", text: cp.nombre }), h("td", { class: "text-body-secondary", text: isExtraCreditComponent(cp) ? "Puntos sobre final" : `${Fmt.num(cp.ponderacion)}%` }),
              h("td", {}, Parts.gradeWithBonus(gr.items[cp.id], cp)))),
              h("tr", { class: "fw-bold" }, h("td", { class: "text-start", text: "Promedio actual" }), h("td", {}), h("td", { text: Fmt.grade(gr.final) }))))
        : h("p", { class: "small text-body-secondary mb-0", text: "Sin ponderaciones." });

      const projects = gr.projects.length ? gr.projects.map(pj => {
        const grade = pj.team && pj.team.calificacion !== null
          ? h("span", { class: "badge text-bg-success", text: Fmt.grade(pj.team.calificacion) })
          : h("span", { class: "badge text-bg-light border", text: pj.team ? "por calificar" : "sin equipo" });
        return h("details", { class: "mini-card profile-project" },
          h("summary", { class: "d-flex justify-content-between align-items-center gap-2" },
            h("b", { text: pj.nombre }), grade),
          pj.team ? h("div", { class: "small text-body-secondary mt-2", text: `${pj.team.nombre}: ${pj.team.members.map(m => (m.nombre || m.cuenta).split(" ").slice(0, 2).join(" ")).join(", ")}` }) : null,
          pj.team && pj.team.stars ? h("div", { class: "mt-1" }, pj.rubros.map(r => h("div", { class: "rubric-row small" }, h("span", { text: r }), Parts.starsReadonly(pj.team.stars[r] || 0)))) : null);
      })
        : [h("p", { class: "small text-body-secondary mb-0", text: "Sin proyectos." })];

      const remove = h("button", {
        class: "btn btn-sm btn-outline-danger", type: "button",
        onclick: async () => {
          if (!(await UI.confirm(`¿Dar de baja a ${p.cuenta} de ${gr.label}? Se quita de Students y de la hoja Reporte_ (Attendance Log se conserva).`, { okText: "Dar de baja", danger: true }))) return Admin.openProfile(p.cuenta);
          try {
            UI.toast("success", (await Api.call("removeStudent", { idCurso: gr.idCurso, cuenta: p.cuenta }, "admin")).message);
            bootstrap.Modal.getOrCreateInstance($("modal-generic")).hide();
            Admin.loadGroup();
          } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
        }
      }, icon("person-dash", "me-1"), "Dar de baja");

      const statusSel = h("select", { class: "form-select form-select-sm w-auto", "aria-label": "Estatus en este grupo" },
        (p.statuses || []).map(x => h("option", { value: x.value, selected: (gr.status || "") === x.value, text: x.label })));
      statusSel.addEventListener("change", async () => {
        try {
          UI.toast("success", (await Api.call("setStudentStatus", { idCurso: gr.idCurso, cuenta: p.cuenta, status: statusSel.value }, "admin")).message);
          gr.status = statusSel.value;
          if (Admin.group && Admin.group.group.id === gr.idCurso) Admin.loadGroup();
        } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
      });
      // Resumen de atención del grupo elegido (mismos umbrales que PSI).
      const stu = {
        cuenta: p.cuenta, nombre: p.nombres[0] || "",
        counts: gr.attendance ? gr.attendance.counts : null,
        statuses: gr.attendance ? gr.attendance.dates.map(d => d.status) : [],
        final: gr.final, items: gr.items || {}, notas: []
      };
      const rk = Parts.risk(stu);
      const sug = Psi.suggest(stu, { tareas: "none", extra: false, dejoN: 3, components: gr.components });
      const verdict = rk.level === "alto" ? ["En riesgo", "alert-danger"] : rk.level === "medio" ? ["Atención", "alert-warning"] : ["Sin riesgo aparente", "alert-success"];
      const attention = h("div", { class: `alert attention-strip ${verdict[1]} d-flex flex-wrap align-items-center gap-2 py-2 px-3 mb-2 small` },
        h("span", { class: "fw-bold" }, icon("exclamation-triangle", "me-1"), verdict[0]),
        rk.reasons.length ? h("span", { text: rk.reasons.join(" · ") }) : null,
        h("span", { class: "text-body-secondary", text: `Promedio ${Fmt.grade(gr.final)} · ${rk.pct === null ? "—" : `${rk.pct}%`} asistencia · ${gr.attendance && gr.attendance.counts ? gr.attendance.counts.falta : "—"} faltas` }),
        sug.s ? h("span", { class: "ms-auto badge text-bg-dark", text: `PSI: ${sug.s}${sug.r !== "0" ? ` · riesgo ${Psi.RIESGO[sug.r][0].toLowerCase()}` : ""}` }) : null);
      profileAttendance.replaceChildren(
        h("div", { class: "d-flex align-items-center gap-2" },
          h("span", { class: "small fw-semibold text-body-secondary", text: "Fecha" }),
          markDate),
        ...markOpts.map(o => h("button", {
          type: "button",
          class: `btn btn-sm btn-outline-${o.cls}`,
          title: o.label,
          "aria-label": o.label,
          onclick: e => saveMark(markDate.value, o.v, e.currentTarget)
        }, o.k)));
      detail.replaceChildren(
        attention,
        h("div", { class: "d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2" },
          h("div", { class: "fw-semibold me-auto" }, icon("journal-text", "me-1"), gr.label), statusSel, remove),
        section("Asistencia", "calendar-check",
          gr.attendance && gr.attendance.dates.length ? [
            Parts.attendanceStrip(p.cuenta, gr.attendance.dates, gr.attendance.counts.falta, null, async (d, status) => {
              const r = await Api.call("saveRollCall", { idCurso: gr.idCurso, date: d.key, marks: [{ cuenta: p.cuenta, status }] }, "admin");
              Admin.applyRollMark(gr.idCurso, p.cuenta, d.key, status, gr.attendance);
              drawCards();
              UI.toast("success", `${d.label}: ${Parts.statusInfo(status).label}. ${r.message}`);
              return gr.attendance.counts;
            }),
            h("div", { class: "small text-body-secondary mt-1" }, icon("hand-index", "me-1"), "Toca una fecha para cambiar su marca (✓ ✗ J). Para justificar una falta, elige J.")
          ] : h("p", { class: "small text-body-secondary mb-0", text: "Sin registros en este grupo." })),
        h("div", { class: "row g-3" },
          h("div", { class: "col-12 col-lg-6" }, section("Ponderación y calificaciones", "bar-chart", gradesTable)),
          h("div", { class: "col-12 col-lg-6" }, section("Proyectos", "people", ...projects))));
    };

    // ---------- Comentarios ----------
    const commentsBox = h("div");
    const drawComments = list => commentsBox.replaceChildren(...(list.length ? list.map(c => h("div", { class: `comment-item ${c.origen === "Web" ? "web" : ""}` },
      h("div", { class: "d-flex justify-content-between gap-2 small text-body-secondary" },
        h("span", {}, c.curso, c.fecha ? ` · ${Fmt.date(c.fecha)}` : ""),
        c.id ? h("button", {
          class: "btn btn-link btn-sm text-danger p-0", type: "button", title: "Borrar comentario",
          onclick: async () => {
            if (!(await UI.confirm("¿Borrar este comentario?", { okText: "Borrar", danger: true }))) return Admin.openProfile(p.cuenta);
            try { await Api.call("deleteComment", { id: c.id }, "admin"); Admin.openProfile(p.cuenta); }
            catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
          }
        }, icon("trash")) : null),
      h("div", { style: { whiteSpace: "pre-line" }, text: c.texto }))) : [h("p", { class: "small text-body-secondary mb-2", text: "Sin comentarios." })]));
    drawComments(p.comments);
    const text = h("textarea", { class: "form-control form-control-sm", rows: "2", placeholder: "Nuevo comentario privado", maxlength: "2000", "aria-label": "Nuevo comentario" });
    const course = h("select", { class: "form-select form-select-sm", "aria-label": "Grupo del comentario" },
      h("option", { value: "", text: "General" }),
      p.enrollments.filter(e => e.idCurso).map(e => h("option", { value: e.idCurso, selected: e.idCurso === selected, text: `${e.curso} ${e.grupo} (${e.ciclo})` })));
    const add = h("button", { class: "btn btn-sm btn-primary", type: "button" }, icon("plus-lg", "me-1"), "Agregar");
    add.addEventListener("click", async () => {
      try {
        const r = await UI.busy(add, () => Api.call("addComment", { cuenta: p.cuenta, idCurso: course.value, texto: text.value }, "admin"));
        text.value = "";
        drawComments(r.comments);
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });

    const badge = { Pendiente: "text-bg-secondary", Aplicada: "text-bg-success", Rechazada: "text-bg-danger" };
    const evidences = p.evidences.length ? p.evidences.map(e => h("div", { class: "mini-card d-flex justify-content-between gap-2" },
      h("div", { class: "small" }, h("b", { text: e.titulo }), h("div", { class: "text-body-secondary", text: `${e.tipo} · ${Fmt.date(e.enviado)}` }),
        e.estado === "Aplicada" ? h("div", { class: "text-success-emphasis", text: `+${Fmt.num(e.puntos)} en ${e.componente}` }) : null),
      h("span", { class: `badge align-self-start ${badge[e.estado]}`, text: e.estado }))) : [h("p", { class: "small text-body-secondary mb-0", text: "Sin evidencias." })];

    const history = p.history && p.history.length
      ? collapsible("Ciclos anteriores", "clock-history", false, ...p.history.map(x => h("div", { class: "mini-card small" },
          h("div", { class: "d-flex justify-content-between" }, h("b", { text: `${x.curso} ${x.grupo}` }), h("span", { class: "text-body-secondary", text: x.ciclo })),
          h("div", { class: "text-body-secondary", text: `Final ${Fmt.grade(x.final)} · ${x.faltas ?? "—"} faltas` }),
          x.comentarios ? h("div", { class: "mt-1", text: x.comentarios }) : null)))
      : null;

    drawCards();
    drawDetail();

    body.replaceChildren(...kids(
      h("div", { class: "d-flex flex-wrap align-items-center gap-2 mb-3" },
        h("div", { class: "profile-avatar", "aria-hidden": "true", text: (p.nombres[0] || "?").trim().charAt(0) }),
        h("div", { class: "me-auto" },
          h("div", { class: "fs-5 fw-semibold lh-sm", text: p.nombres.join(" / ") || "(sin nombre)" }),
          h("div", { class: "small text-body-secondary" }, h("span", { class: "mono", text: p.cuenta }), ` · ${p.partial ? "cargando el resto…" : p.correos.join(", ") || "sin correo"}`)),
        p.enrollments.length
          ? h("div", { class: "profile-enrollments d-flex flex-wrap align-items-center gap-2" },
              p.enrollments.map((e, i) => h("span", {
                class: `badge ${i % 3 === 0 ? "rel-same" : i % 3 === 1 ? "rel-prev" : "text-bg-primary"}`,
                title: `Ciclo ${e.ciclo || "sin ciclo"}`
              }, `${e.grupo || e.curso} · ${e.ciclo || "s/c"}`)))
          : null,
        profileAttendance,
        groups.length > 1 ? h("span", { class: "badge rel-same" }, icon("people-fill"), ` ${groups.length} grupos este ciclo`) : null,
        p.history && p.history.length ? h("span", { class: "badge rel-prev" }, icon("clock-history"), ` ${p.history.length} ciclo(s) antes`) : null,
        p.nombres.length > 1 ? h("span", { class: "badge text-bg-warning", text: "nombres distintos" }) : null),
      groups.length ? cardsRow : h("div", { class: "alert alert-light border small", text: "No está en ningún grupo activo." }),
      detail,
      p.partial ? h("div", { class: "loading" }, h("span", { class: "spinner-border spinner-border-sm me-2" }), "Cargando comentarios, actividades y otros grupos…") : h("div", { class: "row g-3 mt-1" },
        h("div", { class: "col-12" }, collapsible(`Comentarios (${p.comments.length})`, "chat-left-text", true,
          h("div", { class: "row g-2 align-items-end mb-3" },
            h("div", { class: "col-12 col-md-6" }, text),
            h("div", { class: "col-12 col-md-2" }, course),
            h("div", { class: "col-12 col-md-2 text-center" }, add)),
          commentsBox)),
        h("div", { class: "col-12 col-lg-6" },
          collapsible("Extracurriculares", "trophy", false, ...evidences),
          history))
    ));
  },

  /* ---------------- Pestaña: Grupos ---------------- */
  tabGroups(content) {
    const boot = Admin.boot;
    const reportOptions = selected => [h("option", { value: "", text: "(sin hoja)" })]
      .concat(boot.reports.map(r => h("option", { value: r.name, selected: r.name === selected, text: r.name })));

    const showAll = !!Admin.showAllCourses;
    const list = boot.groups.filter(g => showAll || g.active || g.sheet);
    const cards = list.map(g => {
      const sheet = h("select", { class: "form-select form-select-sm", "aria-label": "Hoja de reporte" }, reportOptions(g.sheet));
      const ciclo = h("input", { class: "form-control form-control-sm", value: g.ciclo, "aria-label": "Ciclo" });
      const active = h("input", { class: "form-check-input", type: "checkbox", checked: g.active, "aria-label": "Activo" });
      const save = h("button", { class: "btn btn-sm btn-outline-primary", type: "button", title: "Guardar", "aria-label": `Guardar cambios de ${g.label}` }, icon("save"));
      save.addEventListener("click", async () => {
        try {
          const r = await UI.busy(save, () => Api.call("saveGroup", { idCurso: g.id, hojaReporte: sheet.value, ciclo: ciclo.value, activo: active.checked }, "admin"));
          UI.toast("success", r.message);
          Admin.boot = await Api.call("adminBootstrap", {}, "admin");
          Admin.renderGroupSelect();
          Admin.refreshTab("grupos");
        } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
      });
      return h("article", { class: "card card-soft apk-group-card" },
        h("div", { class: "card-body" },
          h("div", { class: "apk-group-summary" },
            h("div", { class: "min-w-0" },
              h("h3", { class: "h6 mb-1", text: g.label }),
              h("div", { class: "mono small text-body-secondary text-break", text: g.id })),
            h("span", { class: "badge text-bg-light border", text: `${g.students} alumnos` })),
          h("div", { class: "apk-group-fields" },
            h("label", { class: "apk-group-field" },
              h("span", { class: "form-label small mb-1", text: "Hoja Reporte_" }), sheet),
            h("label", { class: "apk-group-field" },
              h("span", { class: "form-label small mb-1", text: "Ciclo" }), ciclo)),
          h("div", { class: "apk-group-actions" },
            h("label", { class: "form-check form-switch mb-0" }, active, h("span", { class: "form-check-label", text: "Activo" })),
            save)));
    });

    const hiddenCount = boot.groups.length - list.length;
    const toggleAll = h("button", { class: "btn btn-sm btn-outline-secondary", type: "button", onclick: () => { Admin.showAllCourses = !showAll; Admin.renderTab(); } },
      icon(showAll ? "eye-slash" : "eye", "me-1"), showAll ? "Solo grupos activos" : `Mostrar todos los cursos de Course (${hiddenCount} más)`);

    const createReport = h("button", { class: "btn btn-sm btn-outline-secondary", type: "button" }, icon("file-earmark-plus", "me-1"), "Crear hoja Reporte_");
    createReport.addEventListener("click", () => {
      const name = h("input", { class: "form-control", id: "rep-name", maxlength: "80", placeholder: "Ej. ESTADISTICA_512" });
      const ok = h("button", { class: "btn btn-primary", type: "button" }, "Crear");
      const m = UI.modal({
        title: "Nueva hoja de reporte",
        body: h("div", {}, h("label", { class: "form-label", for: "rep-name", text: "Nombre (se antepone Reporte_)" }), name,
          h("div", { class: "form-text", text: "Usa MATERIA_GRUPO para que se ligue sola con su curso." })),
        footer: [h("button", { class: "btn btn-secondary", type: "button", "data-bs-dismiss": "modal", text: "Cancelar" }), ok]
      });
      ok.addEventListener("click", async () => {
        try {
          const r = await UI.busy(ok, () => Api.call("createReportSheet", { reportName: name.value }, "admin"));
          UI.toast("success", `${r.message}\n${r.sheetName}`);
          m.close();
          Admin.boot = await Api.call("adminBootstrap", {}, "admin");
          Admin.refreshTab("grupos");
        } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
      });
    });

    const diagnose = h("button", { class: "btn btn-sm btn-outline-secondary", type: "button" }, icon("activity", "me-1"), "Diagnosticar grupo actual");
    diagnose.addEventListener("click", async () => {
      const g = Admin.group;
      if (!g || !g.group.sheet) return UI.toast("warning", "El grupo seleccionado no tiene hoja ligada.");
      try {
        const r = await UI.busy(diagnose, () => Api.call("diagnose", { sheetName: g.group.sheet }, "admin"));
        const lines = [
          `Curso detectado: ${r.matchedCourseId || "(ninguno)"} ${r.matchedCourseName || ""} — método: ${r.matchMethod}`,
          `Horario: ${r.scheduleText || "—"}`,
          `Columnas de fecha: ${r.dateColumnsFound}`,
          `Fechas pendientes por agregar: ${r.pendingDatesToInsert.join(", ") || "ninguna"}`,
          `Fechas sin registros en Attendance Log: ${r.columnsWithoutLogData.join(", ") || "ninguna"}`,
          `Alumnos en reporte: ${r.studentsInReport} · registros del curso: ${r.logRecordsForCourse}`,
          `Alumnos sin ningún registro: ${r.accountsWithNoLogRecord.length}${r.accountsWithNoLogRecord.length ? " (" + r.accountsWithNoLogRecord.slice(0, 15).join(", ") + ")" : ""}`,
          `Cuentas inválidas en Students: ${r.invalidAccountsInStudents.length}`
        ];
        UI.modal({ title: `Diagnóstico · ${g.group.sheet}`, body: h("pre", { class: "small mb-0", style: { whiteSpace: "pre-wrap" }, text: lines.join("\n") }), size: "modal-lg" });
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });

    content.replaceChildren(
      h("div", { class: "card card-soft mb-3" }, h("div", { class: "card-body" },
        h("h2", { class: "h6", text: "Grupos (hoja Course)" }),
        h("p", { class: "small text-body-secondary mb-0", text: "Cada fila es un curso de Course. Las columnas Hoja_Reporte y Activo de Course definen su hoja de asistencia y si los alumnos lo ven." }))),
      h("div", { class: "apk-management-list mb-3" },
        ...(cards.length ? cards : [UI.empty("people", "No hay grupos para mostrar.")])),
      h("div", { class: "apk-management-toolbar d-flex flex-wrap gap-2 align-items-center" },
        toggleAll,
        createReport, diagnose,
        h("span", { class: "small text-body-secondary ms-auto", text: `API v${boot.version}` }))
    );
    content.append(h("div", { class: "row g-3 mt-1" },
      h("div", { class: "col-12 col-lg-5" }, Admin.newGroupCard()),
      h("div", { class: "col-12 col-lg-7" }, Admin.linksCard())));
  },

  newGroupCard() {
    const f = id => h("input", { class: "form-control form-control-sm", id });
    const materia = f("ng-materia"), grupo = f("ng-grupo"), horario = f("ng-horario");
    materia.placeholder = "Estadística"; grupo.placeholder = "512"; grupo.inputMode = "numeric"; horario.placeholder = "7:00";
    const ciclo = h("input", { class: "form-control form-control-sm mono", id: "ng-ciclo", value: Admin.boot.currentCycle || "" });
    const ok = h("button", { class: "btn btn-sm btn-primary", type: "button" }, icon("plus-lg", "me-1"), "Crear grupo");
    ok.addEventListener("click", async () => {
      try {
        const r = await UI.busy(ok, () => Api.call("createGroup", { materia: materia.value, grupo: grupo.value, ciclo: ciclo.value, horario: horario.value }, "admin"));
        UI.toast("success", r.message, 8000);
        Prefs.set("admGroup", r.idCurso);
        Admin.boot = null; await Admin.loadBoot();
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });
    const field = (label, input, col) => h("div", { class: col }, h("label", { class: "form-label small mb-1", for: input.id, text: label }), input);
    return h("div", { class: "card card-soft h-100" }, h("div", { class: "card-body" },
      h("h2", { class: "h6" }, icon("plus-square", "me-1"), "Nuevo grupo"),
      h("div", { class: "row g-2" },
        field("Materia", materia, "col-12"), field("Grupo", grupo, "col-4"), field("Ciclo", ciclo, "col-4"), field("Horario", horario, "col-4")),
      h("p", { class: "small text-body-secondary mt-2 mb-2", text: "Crea el curso en Course, su hoja Reporte_ y lo activa en la web." }),
      h("div", { class: "text-end" }, ok)));
  },

  linksCard() {
    const draft = (Admin.boot.links || []).map(l => Object.assign({}, l));
    const list = h("div", { class: "vstack gap-2" });
    const groupOptions = sel => [h("option", { value: "", text: "Todos" })].concat(Admin.boot.groups.filter(g => g.active).map(g => h("option", { value: g.id, selected: g.id === sel, text: g.label })));
    const draw = () => list.replaceChildren(...(draft.length ? draft.map((l, i) => h("div", { class: "row g-1 align-items-center" },
      h("div", { class: "col-12 col-md-3" }, h("input", { class: "form-control form-control-sm", value: l.titulo || "", placeholder: "Título", "aria-label": "Título", oninput: e => { l.titulo = e.target.value; } })),
      h("div", { class: "col-12 col-md-5" }, h("input", { class: "form-control form-control-sm", value: l.url || "", placeholder: "https://…", "aria-label": "URL", oninput: e => { l.url = e.target.value; } })),
      h("div", { class: "col-9 col-md-3" }, h("select", { class: "form-select form-select-sm", "aria-label": "Grupo", onchange: e => { l.idCurso = e.target.value; } }, groupOptions(l.idCurso))),
      h("div", { class: "col-3 col-md-1 text-end" }, h("button", { class: "btn btn-sm btn-outline-danger", type: "button", title: "Quitar", onclick: () => { draft.splice(i, 1); draw(); } }, icon("x-lg"))))) : [h("p", { class: "small text-body-secondary mb-0", text: "Sin enlaces." })]));
    draw();
    const save = h("button", { class: "btn btn-sm btn-primary", type: "button" }, icon("save", "me-1"), "Guardar");
    save.addEventListener("click", async () => {
      try {
        const r = await UI.busy(save, () => Api.call("saveLinks", { links: draft }, "admin"));
        Admin.boot.links = r.links; UI.toast("success", r.message);
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });
    return h("div", { class: "card card-soft h-100" }, h("div", { class: "card-body" },
      h("h2", { class: "h6" }, icon("link-45deg", "me-1"), "Enlaces para alumnos"),
      list,
      h("div", { class: "d-flex justify-content-between mt-2" },
        h("button", { class: "btn btn-sm btn-outline-primary", type: "button", onclick: () => { draft.push({ titulo: "", url: "", idCurso: "" }); draw(); } }, icon("plus-lg", "me-1"), "Enlace"),
        save)));
  },

  /* ---------------- Pestaña: Mantenimiento ---------------- */
  async tabMaintenance(content) {
    const request = Admin.maintenanceLoadToken = (Admin.maintenanceLoadToken || 0) + 1;
    UI.loading(content, "Leyendo hojas y respaldos…");
    let info;
    try { info = await Api.call("maintenanceInfo", {}, "admin"); }
    catch (error) {
      if (request === Admin.maintenanceLoadToken && error.code !== "AUTH") content.replaceChildren(UI.empty("wifi-off", error.message));
      return;
    }
    if (request !== Admin.maintenanceLoadToken) return;

    const reloadAll = async () => {
      Admin.boot = null;
      await Admin.loadBoot();
      Admin.activateTab("mantenimiento");
      Admin.refreshTab("mantenimiento");
    };
    const sizeText = b => b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;
    const fileLinks = f => h("span", { class: "d-inline-flex gap-1" },
      h("a", { class: "btn btn-sm btn-outline-secondary", href: f.url, target: "_blank", rel: "noopener noreferrer" }, icon("google", "me-1"), "Drive"),
      h("a", { class: "btn btn-sm btn-outline-primary", href: f.download, target: "_blank", rel: "noopener noreferrer" }, icon("download", "me-1"), "Descargar"));

    // ---- Ciclo actual ----
    const cycleInput = h("input", { class: "form-control form-control-sm mono", value: info.currentAuto ? "" : info.current, placeholder: `${info.current} (auto)`, style: { width: "9rem" }, "aria-label": "Ciclo actual" });
    const cycleBtn = h("button", { class: "btn btn-sm btn-primary", type: "button" }, icon("save", "me-1"), "Guardar");
    cycleBtn.addEventListener("click", async () => {
      try { UI.toast("success", (await UI.busy(cycleBtn, () => Api.call("setCurrentCycle", { ciclo: cycleInput.value }, "admin"))).message); Admin.tabMaintenance(content); }
      catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });
    const noSemester = info.cycles.filter(c => !c.hasSemester);

    const cycleCard = h("div", { class: "card card-soft" }, h("div", { class: "card-body" },
      h("h2", { class: "h6" }, icon("calendar3", "me-1"), "Ciclo actual"),
      h("div", { class: "d-flex gap-2 align-items-center mb-2" }, cycleInput, cycleBtn),
      h("p", { class: "small text-body-secondary mb-0" }, "Vacío = automático por fecha: ago–ene → ", h("b", { text: "AAAA+1-1" }), ", feb–jul → ", h("b", { text: "AAAA-2" }), `. Hoy: ${info.current}.`),
      noSemester.length ? h("div", { class: "alert alert-warning small py-2 mt-2 mb-0" },
        icon("exclamation-triangle", "me-1"),
        `Hay cursos con ciclo sin semestre (${noSemester.map(c => c.ciclo).join(", ")}). Corrígelo en Ciclo_Escolar de la hoja Course o en la pestaña Grupos (ej. 2027-1).`) : null));

    // ---- Respaldo por ciclo ----
    const checks = {};
    const cycleRows = info.cycles.map(c => {
      const isCurrent = c.ciclo === info.current;
      const cb = h("input", { class: "form-check-input", type: "checkbox", disabled: isCurrent, "aria-label": `Ciclo ${c.ciclo}` });
      checks[c.ciclo] = cb;
      return h("tr", {},
        h("td", {}, cb),
        h("td", { class: "text-start" }, h("b", { class: "mono", text: c.ciclo }), isCurrent ? h("span", { class: "badge text-bg-success ms-2", text: "actual" }) : null),
        h("td", { class: "text-start small", title: c.courses.map(x => x.label).join("\n") }, c.courses.slice(0, 4).map(x => x.label).join(", ") + (c.courses.length > 4 ? ` +${c.courses.length - 4}` : "")),
        h("td", { text: c.students }), h("td", { text: c.logs }), h("td", { text: c.reports.length }));
    });

    const purge = h("input", { class: "form-check-input", type: "checkbox", id: "bk-purge", checked: true });
    // Por defecto se conserva el histórico del alumno (inscripciones, comentarios, cursos)
    const DEFAULT_WHAT = { attendance: true, reports: true, grades: true, students: false, comments: false, tasks: false, courses: false };
    const what = {};
    const parts = (info.purgeParts || []).map(pt => {
      what[pt.key] = !!DEFAULT_WHAT[pt.key];
      return h("div", { class: "form-check form-switch" },
        h("input", { class: "form-check-input", type: "checkbox", id: `bk-${pt.key}`, checked: what[pt.key], onchange: e => { what[pt.key] = e.target.checked; } }),
        h("label", { class: "form-check-label small", for: `bk-${pt.key}`, text: pt.label }));
    });
    const partsBox = h("div", { class: "purge-parts" }, parts);
    purge.addEventListener("change", () => partsBox.classList.toggle("d-none", !purge.checked));
    const preview = h("div", { class: "small" });
    const selected = () => Object.keys(checks).filter(k => checks[k].checked);

    const previewBtn = h("button", { class: "btn btn-sm btn-outline-secondary", type: "button" }, icon("eye", "me-1"), "Vista previa");
    previewBtn.addEventListener("click", async () => {
      try {
        const r = await UI.busy(previewBtn, () => Api.call("backupPreview", { cycles: selected() }, "admin"));
        preview.replaceChildren(h("div", { class: "alert alert-light border py-2 mb-0" },
          h("b", { text: `${r.courses} curso(s) · ` }), r.tables.filter(t => t.rows).map(t => `${t.name}: ${t.rows}`).join(" · ") || "sin registros",
          r.reports.length ? h("div", { text: `Hojas: ${r.reports.join(", ")}` }) : null));
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });

    const backupBtn = h("button", { class: "btn btn-sm btn-primary", type: "button" }, icon("file-earmark-zip", "me-1"), "Respaldar");
    backupBtn.addEventListener("click", async () => {
      const cycles = selected();
      if (!cycles.length) return UI.toast("warning", "Selecciona al menos un ciclo.");
      let confirm = "";
      if (purge.checked) {
        const ok = await UI.confirmTyped({
          title: "Respaldar y BORRAR",
          word: info.confirmWord,
          okText: "Respaldar y borrar",
          body: h("div", {},
            h("p", {}, "Se generará un Excel por ciclo (", h("b", { text: cycles.join(", ") }), ") dentro de un ZIP en la carpeta ", h("b", { text: info.folder.name }), " de Drive."),
            h("div", { class: "alert alert-danger py-2 small mb-0" },
              h("div", { text: "Solo si el ZIP queda guardado, se borrará de esos ciclos:" }),
              h("ul", { class: "mb-1" }, info.purgeParts.filter(pt => what[pt.key]).map(pt => h("li", { text: pt.label }))),
              h("div", { text: "Se conserva: " + (info.purgeParts.filter(pt => !what[pt.key]).map(pt => pt.label).join(", ") || "nada") + "." }),
              h("div", { text: "Siempre se guarda un resumen por alumno en W_Historial." })))
        });
        if (!ok) return;
        confirm = info.confirmWord;
      }
      try {
        const r = await UI.busy(backupBtn, () => Api.call("backupCycles", { cycles, purge: purge.checked, what, confirm }, "admin"));
        UI.modal({
          title: [icon("check-circle-fill", "text-success me-2"), "Respaldo listo"],
          body: h("div", {}, h("p", { text: r.message }),
            r.deleted ? h("ul", { class: "small" }, Object.keys(r.deleted).map(k => h("li", { text: `${k}: ${r.deleted[k]}` }))) : null,
            h("div", { class: "d-flex align-items-center gap-2" }, h("span", { class: "mono small text-truncate", text: r.file.name }), fileLinks(r.file)))
        });
        if (purge.checked) await reloadAll(); else Admin.tabMaintenance(content);
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });

    const backupCard = h("div", { class: "card card-soft" }, h("div", { class: "card-body" },
      h("h2", { class: "h6" }, icon("file-earmark-zip", "me-1"), "Respaldo por ciclo"),
      h("p", { class: "small text-body-secondary" }, "Un Excel por ciclo dentro de un ZIP, guardado junto a tu hoja de cálculo en ", h("a", { href: info.folder.url, target: "_blank", rel: "noopener noreferrer", text: info.folder.name }), "."),
      h("div", { class: "table-wrap auto-h mb-2" }, h("table", { class: "table table-sm table-cch mb-0" },
        h("thead", {}, h("tr", {}, ["", "Ciclo", "Cursos", "Inscrip.", "Asistencias", "Reportes"].map(t => h("th", { text: t })))),
        h("tbody", {}, cycleRows))),
      h("div", { class: "form-check form-switch" }, purge, h("label", { class: "form-check-label fw-semibold", for: "bk-purge", text: "Borrar después de respaldar:" })),
      partsBox,
      preview,
      h("div", { class: "d-flex gap-2 justify-content-end mt-2" }, previewBtn, backupBtn)));

    // ---- Respaldos guardados ----
    const backupsCard = h("div", { class: "card card-soft" }, h("div", { class: "card-body" },
      h("h2", { class: "h6" }, icon("archive", "me-1"), "Respaldos guardados"),
      info.backups.length
        ? h("ul", { class: "list-group list-group-flush" }, info.backups.map(b => h("li", { class: "list-group-item d-flex flex-wrap align-items-center gap-2 px-0" },
            h("div", { class: "me-auto", style: { minWidth: 0 } }, h("div", { class: "mono small text-truncate", text: b.name }), h("div", { class: "small text-body-secondary", text: `${Fmt.date(b.date)} · ${sizeText(b.size)}` })),
            fileLinks(b))))
        : h("p", { class: "small text-body-secondary mb-0", text: "Aún no hay respaldos." })));

    // ---- Vaciar tablas ----
    const clear = async (table, rows, label) => {
      const all = table === "*";
      const word = all ? info.clearAllWord : table;
      const displayName = label || table;
      const ok = await UI.confirmTyped({
        title: all ? "Vaciar TODAS las tablas" : `Vaciar ${displayName}`,
        word,
        okText: "Respaldar y vaciar",
        body: h("div", {},
          h("div", { class: "alert alert-danger py-2" },
            h("b", { text: "¡Cuidado! " }),
            all ? "Se borrarán TODOS los registros de todas las tablas (alumnos, cursos, asistencias, calificaciones y todo lo de la web). La hoja quedará completamente limpia, solo con encabezados."
              : `Se borrarán los ${rows} registro(s) de «${displayName}». Los encabezados se conservan.`),
          h("p", { class: "small mb-0", text: "Antes se guarda un ZIP con el Excel de lo que se borra, en la carpeta de la hoja. Las hojas Reporte_ no se tocan; para borrarlas usa el respaldo por ciclo. AppSheet verá las tablas vacías." }))
      });
      if (!ok) return;
      try {
        const r = await Api.call("clearTable", { table, confirm: word }, "admin");
        UI.toast("success", r.message, 9000);
        await reloadAll();
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    };

    const taskLog = (info.tables || []).find(t => t.name === "W_Tareas");
    const taskLogRows = taskLog && taskLog.exists ? taskLog.rows : 0;
    const clearTaskLogBtn = h("button", {
      class: "btn btn-sm btn-outline-danger",
      type: "button",
      disabled: !taskLogRows,
      onclick: () => clear("W_Tareas", taskLogRows, "log de tareas")
    }, icon("trash", "me-1"), "Vaciar log de tareas");
    const taskLogCard = h("div", { class: "card card-soft border-warning" }, h("div", { class: "card-body" },
      h("h2", { class: "h6" }, icon("journal-x", "me-1"), "Registro de tareas"),
      h("p", { class: "small text-body-secondary" }, `Registros guardados: ${taskLogRows}. Vaciar elimina el log completo, incluido el historial de la Biblioteca, pero no borra grupos. Antes se guarda un ZIP de respaldo.`),
      clearTaskLogBtn));

    const tableRows = info.tables.map(t => h("tr", {},
      h("td", { class: "text-start mono small", text: t.name }),
      h("td", {}, t.exists ? t.rows : h("span", { class: "badge text-bg-warning", text: "no existe" })),
      h("td", {}, t.web ? h("span", { class: "badge text-bg-light border", text: "web" }) : h("span", { class: "badge text-bg-light border", text: "AppSheet" })),
      h("td", {}, h("button", { class: "btn btn-sm btn-outline-danger", type: "button", disabled: !t.exists || !t.rows, onclick: () => clear(t.name, t.rows) }, icon("trash", "me-1"), "Vaciar"))));

    const dangerCard = h("div", { class: "card card-soft danger-zone border" }, h("div", { class: "card-body" },
      h("h2", { class: "h6 text-danger" }, icon("exclamation-octagon", "me-1"), "Zona de peligro · Vaciar tablas"),
      h("p", { class: "small text-body-secondary", text: "Útil para empezar con una hoja limpia. Siempre se respalda primero en ZIP y se pide escribir el nombre de la tabla." }),
      h("div", { class: "table-wrap auto-h mb-2" }, h("table", { class: "table table-sm table-cch mb-0" },
        h("thead", {}, h("tr", {}, ["Tabla", "Registros", "Origen", ""].map(t => h("th", { text: t })))),
        h("tbody", {}, tableRows))),
      h("div", { class: "text-end" }, h("button", { class: "btn btn-sm btn-danger", type: "button", onclick: () => clear("*") }, icon("radioactive", "me-1"), "Vaciar TODAS las tablas"))));

    // ---- Estructura ----
    const setupOut = h("div", { class: "small mt-2" });
    const setupBtn = h("button", { class: "btn btn-sm btn-outline-primary", type: "button" }, icon("tools", "me-1"), "Verificar / crear hojas y carpetas");
    setupBtn.addEventListener("click", async () => {
      try {
        const r = await UI.busy(setupBtn, () => Api.call("setupStructure", {}, "admin"));
        setupOut.replaceChildren(...kids(
          h("div", { text: r.created.length ? `Hojas creadas: ${r.created.join(", ")}` : "Hojas base: todas existen ✅" }),
          h("div", { text: r.folders.length ? `Carpetas creadas: ${r.folders.join(", ")}` : "Carpetas: todas existen ✅" }),
          r.missingColumns.length ? h("div", { class: "text-warning-emphasis", text: "Columnas faltantes (no se modificó la hoja): " + r.missingColumns.map(m => `${m.sheet}: ${m.columns.join(", ")}`).join(" · ") }) : null,
          r.linked.length ? h("div", { text: `Grupos ligados: ${r.linked.map(x => x.Hoja_Reporte).join(", ")}` }) : null,
          r.migratedAlertStatuses ? h("div", { class: "text-success", text: `${r.migratedAlertStatuses} estatus “Alerta” migrados a “MR”.` }) : null));
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });
    const structureCard = h("div", { class: "card card-soft" }, h("div", { class: "card-body" },
      h("h2", { class: "h6" }, icon("diagram-3", "me-1"), "Estructura (hoja nueva en blanco)"),
      h("p", { class: "small text-body-secondary", text: "Crea las hojas base (Course, Students, Attendance Log, Roles), las hojas W_ de la web, las 4 hojas de los exámenes y las carpetas (Students_Images, Course_Images, Material_Archivos…) junto a la hoja, solo si faltan. Las que ya existen no se modifican." }),
      setupBtn, setupOut));

    const en = info.enrollment || { sinCurso: 0, inexistente: [], totalInexistente: 0, gruposVacios: [], ids: [] };
    const enrollCard = h("div", { class: "card card-soft" }, h("div", { class: "card-body" },
      h("h2", { class: "h6" }, icon("person-check", "me-1"), "Alumnos agregados a mano"),
      h("p", { class: "small text-body-secondary", text: "En Students, la columna Course debe tener exactamente uno de estos ID_Curso:" }),
      h("div", { class: "d-flex flex-wrap gap-1 mb-2" }, en.ids.map(x => h("button", {
        class: "badge rel-same border-0", type: "button", title: `Copiar ${x.id}`,
        onclick: async () => { try { await navigator.clipboard.writeText(x.id); UI.toast("success", `Copiado: ${x.id}`); } catch (e) { UI.toast("info", x.id); } }
      }, icon("clipboard", "me-1"), `${x.label}: `, h("span", { class: "mono", text: x.id })))),
      h("ul", { class: "small mb-0" },
        h("li", {}, h("b", { text: en.sinCurso }), " con Course vacío (aún sin ligar)"),
        h("li", { class: en.totalInexistente ? "text-danger" : "" }, h("b", { text: en.totalInexistente }), " con un Course que no existe",
          en.inexistente.length ? h("div", { class: "mt-1" }, en.inexistente.slice(0, 10).map(x => h("div", { class: "mono", text: `${x.cuenta} → «${x.course}»` }))) : null),
        en.gruposVacios.length ? h("li", { class: "text-warning-emphasis" }, "Grupos activos sin alumnos: ", en.gruposVacios.map(x => x.label).join(", ")) : null)));

    // ---- Exámenes en línea ----
    const examBox = h("div", {}, UI.empty("hourglass", "Leyendo exámenes…"));
    const drawExams = r => {
      if (!r.installed) { examBox.replaceChildren(h("p", { class: "small text-body-secondary mb-0" }, "Falta el archivo ", h("b", { text: "Examenes" }), " en Apps Script.")); return; }
      examBox.replaceChildren(...r.exams.map(x => h("div", { class: "exam-row" },
        h("div", { class: "d-flex align-items-center gap-2 mb-1" }, icon(x.id === "cib" ? "cpu" : "bar-chart-line"), h("b", { text: `Examen ${x.nombre}` }),
          h("button", { class: "btn btn-sm btn-outline-primary ms-auto", type: "button", onclick: () => { Admin.showView(x.id); window.scrollTo(0, 0); } }, icon("speedometer2", "me-1"), "Abrir su panel")),
        !x.existe ? h("div", { class: "small text-warning-emphasis", text: "Aún no existen sus hojas: usa «Verificar / crear hojas» o ejecuta instalarTodo." })
          : h("div", { class: "d-flex flex-wrap gap-3" }, [1, 2].map(p => {
            const sw = h("input", { class: "form-check-input", type: "checkbox", role: "switch", id: `ex-${x.id}-${p}`, checked: x["abierto" + p] });
            sw.addEventListener("change", async () => {
              sw.disabled = true;
              try { const res = await Api.call("examSetOpen", { materia: x.id, parcial: p, abierto: sw.checked }, "admin"); UI.toast("success", `${x.nombre}: ${res.message}`); drawExams(res); Admin.drawSwitch(); }
              catch (error) { sw.checked = !sw.checked; if (error.code !== "AUTH") UI.toast("danger", error.message); }
              sw.disabled = false;
            });
            return h("div", { class: "form-check form-switch mb-0" }, sw, h("label", { class: "form-check-label small", for: sw.id, text: `Parcial ${p} admite alumnos` }));
          })))));
    };
    Api.call("examAdmin", {}, "admin").then(drawExams).catch(e => examBox.replaceChildren(h("p", { class: "small text-danger", text: e.message })));
    const examCard = h("div", { class: "card card-soft" }, h("div", { class: "card-body" },
      h("h2", { class: "h6" }, icon("journal-check", "me-1"), "Exámenes en línea"),
      h("p", { class: "small text-body-secondary", text: "El botón de cada examen aparece en la página de inicio solo si tiene algún parcial abierto. Sus resultados, métricas, contraseñas y configuración están en la barra de arriba: Examen Cibernética / Examen Estadística." }),
      examBox));

    // ---- Servidor (URL del Web App) ----
    const sheetInfo = info.spreadsheet ? h("div", { class: "small mb-2" }, "Guarda en la hoja ", h("a", { href: info.spreadsheet.url, target: "_blank", rel: "noopener noreferrer", text: info.spreadsheet.name }),
      h("div", { class: "mono text-body-secondary text-break", text: info.spreadsheet.id })) : null;
    const serverCard = h("div", { class: "card card-soft" }, h("div", { class: "card-body" },
      h("h2", { class: "h6" }, icon("plug", "me-1"), "Servidor (Apps Script)"),
      sheetInfo,
      h("div", { class: "small mono text-break mb-2", text: ApiUrl.get() }),
      h("p", { class: "small text-body-secondary" }, CONFIG.API_URL
        ? "Fija en script.js (API_URL)."
        : ES_APK
          ? "Guardada en este teléfono. Se conserva al cerrar y reabrir el APK."
          : "Guardada en este navegador. El QR de la página de inicio la comparte con los alumnos."),
      CONFIG.API_URL ? null : h("button", { class: "btn btn-sm btn-outline-primary", type: "button", onclick: () => App.showSetup(() => Admin.open()) }, icon("pencil", "me-1"), "Cambiar")));

    // ---- Restaurar a fábrica (DEMO) ----
    const factoryBtn = h("button", { class: "btn btn-sm btn-danger", type: "button" }, icon("arrow-counterclockwise", "me-1"), "Restaurar a fábrica");
    factoryBtn.addEventListener("click", async () => {
      const ok = await UI.confirmTyped({
        title: "Restaurar a fábrica",
        word: "RESTAURAR",
        okText: "Restaurar",
        body: h("div", { class: "small" },
          h("p", { text: "Deja la hoja como recién instalada, con un grupo DEMO de 12 alumnos:" }),
          h("ul", {},
            h("li", {}, "Primero guarda un ", h("b", { text: "ZIP con todas las hojas" }), " en la carpeta de la hoja de cálculo."),
            h("li", {}, "Borra las hojas ", h("b", { text: "W_*" }), " y ", h("b", { text: "Reporte_*" }), ", y vacía Course, Students, Attendance Log y Roles (quedan los encabezados)."),
            h("li", {}, "Borra la configuración guardada (ciclo fijo, carpetas) y la contraseña: vuelve a ser ", h("b", { class: "mono", text: "123456789" }), "."),
            h("li", {}, "Exámenes: borra sus resultados, vuelve a las contraseñas iniciales de cada parcial y los deja ", h("b", { text: "cerrados" }), "."),
            h("li", { text: "Se conserva la URL del servidor (la de script.js y la de las páginas de examen). Otras hojas que hayas agregado tú no se tocan." })),
          h("p", { class: "text-danger fw-semibold mb-0", text: "No se puede deshacer desde la web (solo con el ZIP o el historial de versiones de Google)." }))
      });
      if (!ok) return;
      try {
        const r = await UI.busy(factoryBtn, () => Api.call("factoryReset", { confirm: "RESTAURAR" }, "admin"), "Restaurando…");
        Cache.clear();
        Session.clear();
        Admin.reset();
        App.show("view-login");
        UI.modal({ title: [icon("check-circle", "text-success me-2"), "Restaurado a fábrica"], body: h("div", {},
          h("p", { text: r.message }),
          r.backup ? h("a", { class: "btn btn-sm btn-outline-primary", href: r.backup.download, target: "_blank", rel: "noopener noreferrer" }, icon("download", "me-1"), "Descargar respaldo") : null) });
      } catch (error) { if (error.code !== "AUTH") UI.toast("danger", error.message); }
    });
    const factoryCard = h("div", { class: "card card-soft border-danger" }, h("div", { class: "card-body" },
      h("h2", { class: "h6 text-danger" }, icon("arrow-counterclockwise", "me-1"), "Restaurar a fábrica (DEMO)"),
      h("p", { class: "small text-body-secondary", text: "Para instalar en otra escuela o empezar de cero: respalda todo en ZIP, borra los datos y deja un grupo DEMO para probar. La contraseña vuelve a 123456789 hasta que crees CCH_ADMIN_PASSWORD." }),
      factoryBtn));

    content.replaceChildren(h("div", { class: "row g-3" },
      h("div", { class: "col-12 col-xl-5 vstack gap-3" }, enrollCard, cycleCard, backupsCard, taskLogCard, structureCard, serverCard),
      h("div", { class: "col-12 col-xl-7 vstack gap-3" }, examCard, backupCard, dangerCard, factoryCard)));
  }
};

/* ============================================================
   PASE DE LISTA SIMPLE (solo APK)
   Usa la misma sesión, caché y cola IndexedDB del panel.
   ============================================================ */
const PaseLista = {
  boot: null,
  group: null,
  groupId: "",
  markVersions: new Map(),
  // Apartado abierto dentro del grupo (barra inferior)
  SECTIONS: ["asistencia", "alumnos", "calificaciones", "justificantes"],
  section: "asistencia",
  query: "",            // búsqueda compartida por Alumnos y Calificaciones
  openCuenta: "",       // alumno desplegado en Alumnos
  gradeCuenta: "",      // alumno abierto en Calificaciones
  justDate: "",         // fecha elegida en Justificantes
  justFilter: "todos",  // todos | faltas | sin

  initSections() {
    const fromQuery = new URLSearchParams(location.search).get("seccion");
    const saved = Prefs.get("rollSection");
    this.section = this.SECTIONS.includes(fromQuery) ? fromQuery
      : this.SECTIONS.includes(saved) ? saved : "asistencia";
    document.querySelectorAll("#roll-sections .sec-nav-btn").forEach(btn => {
      btn.addEventListener("click", () => this.setSection(btn.dataset.section));
    });
  },

  setSection(name) {
    if (!this.SECTIONS.includes(name)) return;
    this.section = name;
    Prefs.set("rollSection", name);
    this.gradeCuenta = "";
    this.renderRoster();
    window.scrollTo(0, 0);
  },

  paintNav() {
    const nav = $("roll-sections");
    nav.classList.toggle("d-none", !this.groupId);
    nav.querySelectorAll(".sec-nav-btn").forEach(btn => {
      const on = btn.dataset.section === this.section;
      btn.classList.toggle("active", on);
      if (on) btn.setAttribute("aria-current", "page"); else btn.removeAttribute("aria-current");
    });
  },

  isRoute() {
    return new URLSearchParams(location.search).get("modo") === "pase-lista";
  },

  async open() {
    if (!Session.get("admin")) {
      document.body.classList.remove("rollcall-only");
      App.openAdmin();
      return;
    }
    document.body.classList.add("rollcall-only");
    App.show("view-rollcall");
    await ApiQueue.init();
    if (ApiQueue.jobs.length) ApiQueue.refreshAfterDrain = true;
    this.showCourses();
    await this.loadCourses();
  },

  showCourses() {
    this.group = null;
    this.groupId = "";
    $("roll-courses-panel").classList.remove("d-none");
    $("roll-group-panel").classList.add("d-none");
    App.show("view-rollcall");
    this.paintNav();
    this.renderCourses();
  },

  async loadCourses() {
    const cached = Cache.get("boot");
    if (cached && cached.d && Array.isArray(cached.d.groups)) {
      this.boot = cached.d;
      this.renderCourses();
    } else {
      $("roll-course-list").replaceChildren(UI.empty("hourglass-split", "Cargando cursos…"));
    }
    if (!navigator.onLine) {
      App.showOfflineNotice(cached
        ? "Sin conexión. Se muestran los cursos guardados en este dispositivo."
        : "Sin conexión y sin cursos guardados. Conéctate una vez para cargar tus cursos.");
      if (!cached) $("roll-course-list").replaceChildren(UI.empty("wifi-off", "No hay cursos disponibles sin conexión."));
      return;
    }
    try {
      const fresh = await Api.call("adminBootstrap", {}, "admin");
      Cache.set("boot", fresh);
      this.boot = fresh;
      App.showOfflineNotice("");
      this.renderCourses();
    } catch (error) {
      if (error.code !== "AUTH") {
        if (cached) App.showOfflineNotice(`No se pudieron actualizar los cursos. Se muestran los guardados. ${error.message}`, cached.t);
        else $("roll-course-list").replaceChildren(UI.empty("exclamation-octagon", error.message));
      }
    }
  },

  renderCourses() {
    const groups = (this.boot && this.boot.groups) || [];
    const active = groups.filter(group => group.active);
    const shown = active.length ? active : groups;
    if (!shown.length) {
      $("roll-course-list").replaceChildren(UI.empty("journal-x", "No hay cursos disponibles."));
      return;
    }
    $("roll-course-list").replaceChildren(...shown.map(group => h("button", {
      class: "roll-course-card", type: "button", onclick: () => this.openGroup(group.id)
    },
    h("span", { class: "roll-course-main" },
      this.courseIcon(group.label || group.id),
      h("span", { class: "roll-course-copy" },
        h("span", { class: "roll-course-name", text: group.label || group.id }),
        group.description ? h("span", { class: "roll-course-description", text: group.description }) : null)),
    icon("chevron-right", "text-body-secondary"))));
  },

  courseIcon(label) {
    const subject = Fmt.normalize(label);
    const kind = /matem|algebra|calculo|aritmet|geometr/.test(subject) ? "math"
      : /quim|laboratorio/.test(subject) ? "chemistry"
        : /fisic/.test(subject) ? "physics"
          : /biolog|ecolog|ambient/.test(subject) ? "biology"
            : /comput|inform|program|cibern|tecnol/.test(subject) ? "computer"
              : /idioma|ingles|frances|lengua/.test(subject) ? "language"
                : /historia|liter|filos|social/.test(subject) ? "humanities" : "general";
    const glyphs = {
      math: [
        "M13 7h22a3 3 0 0 1 3 3v28H10V10a3 3 0 0 1 3-3Z",
        "M15 12h18v7H15z",
        "M16 25h4m-2-2v4M26 25h5M16 32h4M26 32h5"
      ],
      chemistry: [
        "M19 7h10M21 7v12L11 36a3 3 0 0 0 3 5h20a3 3 0 0 0 3-5L27 19V7",
        "M15 31h18"
      ],
      physics: [
        "M9 24c0-6 7-11 15-11s15 5 15 11-7 11-15 11S9 30 9 24Z",
        "M14 11c5-4 13-1 18 5s5 13 0 18-13 1-18-5-5-13 0-18Z",
        "M34 11c-5-4-13-1-18 5s-5 13 0 18 13 1 18-5 5-13 0-18Z",
        "M22 24a2 2 0 1 0 4 0a2 2 0 1 0-4 0Z"
      ],
      biology: [
        "M38 9C20 9 10 17 10 29c0 6 4 10 10 10 12 0 18-10 18-30Z",
        "M14 36c6-8 12-13 22-20",
        "M22 28l-1-8M27 24l8 1"
      ],
      computer: [
        "M10 10h28v21H10z",
        "M17 38h14M24 31v7"
      ],
      language: [
        "M10 12h28v19H23l-8 7v-7h-5z",
        "M17 20h14M17 25h9"
      ],
      humanities: [
        "M24 13c-5-4-10-4-15-2v25c5-2 10-2 15 2",
        "M24 13c5-4 10-4 15-2v25c-5-2-10-2-15 2",
        "M24 13v25"
      ],
      general: [
        "M24 7 28.5 17l11 1-8.5 7.5 2.5 11L24 31l-9.5 5.5 2.5-11L8.5 18l11-1Z"
      ]
    };
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 48 48");
    svg.setAttribute("class", "roll-course-svg");
    svg.setAttribute("aria-hidden", "true");
    glyphs[kind].forEach(d => {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", "2.4");
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      svg.appendChild(path);
    });
    return h("span", { class: `roll-course-icon roll-course-icon-${kind}` }, svg);
  },

  async openGroup(id) {
    this.groupId = id;
    this.query = "";
    this.openCuenta = "";
    this.gradeCuenta = "";
    this.justDate = this.today();
    this.paintNav();
    $("roll-tools").replaceChildren();
    $("roll-section-hint").textContent = "";
    $("roll-courses-panel").classList.add("d-none");
    $("roll-group-panel").classList.remove("d-none");
    $("roll-course-title").textContent = "";
    $("roll-back-courses").disabled = false;
    $("roll-roster").replaceChildren(UI.empty("hourglass-split", "Cargando alumnos…"));
    App.show("view-rollcall");
    await this.loadGroup(id);
  },

  hasPendingWrites(id) {
    return ApiQueue.jobs.some(job => job.action === "saveRollCall" &&
      job.params && job.params.idCurso === id);
  },

  async loadGroup(id) {
    const cached = Cache.get("g:" + id);
    if (cached && cached.d && cached.d.group) {
      this.group = cached.d;
      this.renderRoster();
    }
    if (!navigator.onLine) {
      App.showOfflineNotice(cached
        ? "Sin conexión. Se muestra la última lista guardada."
        : "Este curso no tiene una lista guardada. Conéctate una vez para cargarla.");
      if (!cached) $("roll-roster").replaceChildren(UI.empty("wifi-off", "No hay alumnos guardados para este curso."));
      return;
    }
    if (this.hasPendingWrites(id)) return;
    try {
      const fresh = await Api.call("groupData", { idCurso: id }, "admin");
      if (this.groupId !== id) return;
      Cache.set("g:" + id, fresh);
      this.group = fresh;
      App.showOfflineNotice("");
      this.renderRoster();
    } catch (error) {
      if (error.code !== "AUTH") {
        if (cached) App.showOfflineNotice(`No se pudo actualizar la lista. Se muestra la copia guardada. ${error.message}`, cached.t);
        else $("roll-roster").replaceChildren(UI.empty("exclamation-octagon", error.message));
      }
    }
  },

  async refresh() {
    if (this.groupId) return this.refreshSelectedGroup();
    return this.loadCourses();
  },

  async refreshSelectedGroup() {
    if (!Session.get("admin")) return;
    if (!this.groupId) return this.loadCourses();
    if (!navigator.onLine || this.hasPendingWrites(this.groupId)) return;
    await this.loadGroup(this.groupId);
  },

  today() {
    const date = new Date();
    const pad = value => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  },

  statusIndex(group, date) {
    return group.attendance && Array.isArray(group.attendance.dates)
      ? group.attendance.dates.findIndex(item => item.key === date)
      : -1;
  },

  studentStatus(student, group, date) {
    const index = this.statusIndex(group, date);
    const value = index < 0 ? "" : ((student.statuses || [])[index] || "");
    const status = Fmt.normalize(value);
    return status === "asistencia" || status === "retardo" ? "Asistencia"
      : status === "falta" ? "Falta"
        : status.startsWith("justific") ? "Justificante" : "";
  },

  renderRoster() {
    const group = this.group;
    if (!group || !group.group) return;
    $("roll-course-title").textContent = group.group.label || group.group.name || "Curso";
    this.paintNav();
    const hints = {
      asistencia: "Pase de lista de hoy. Toca ✓, ✕ o J; una marca ya guardada no se cambia aquí.",
      alumnos: "Datos de cada alumno. Toca un nombre para ver su resumen.",
      calificaciones: "Calificaciones por alumno, en vertical. Usa ‹ y › para pasar al siguiente.",
      justificantes: "Elige una fecha y cambia la marca de cada alumno."
    };
    $("roll-section-hint").textContent = hints[this.section] || "";
    $("roll-tools").replaceChildren();
    if (this.section === "alumnos") return this.renderStudents();
    if (this.section === "calificaciones") return this.renderGrades();
    if (this.section === "justificantes") return this.renderJustify();
    return this.renderAttendance();
  },

  renderAttendance() {
    const group = this.group;
    if (!group.group.sheet) {
      $("roll-roster").replaceChildren(UI.empty("calendar-x", "Este curso no tiene una hoja de asistencia configurada."));
      return;
    }
    if (!group.students || !group.students.length) {
      $("roll-roster").replaceChildren(UI.empty("people", "Este curso no tiene alumnos."));
      return;
    }
    const date = this.today();
    const ordered = group.students.slice().sort((a, b) => Rows.collator.compare(a.nombre || "", b.nombre || ""));
    $("roll-roster").replaceChildren(...ordered.map(student => {
      const account = String(student.cuenta || "");
      const absences = Number(student.counts && student.counts.falta) || 0;
      const current = this.studentStatus(student, group, date);
      const alreadyMarked = !!current;
      const button = (status, symbol, label, color) => h("button", {
        class: `btn roll-mark-button ${current === status ? `btn-${color}` : `btn-outline-${color}`}`,
        type: "button",
        title: alreadyMarked ? "La asistencia de hoy ya está registrada" : label,
        "aria-label": `${label}: ${student.nombre || account}`,
        "aria-pressed": String(current === status),
        disabled: alreadyMarked,
        onclick: () => this.mark(account, status)
      }, h("span", { class: "roll-mark-symbol", text: symbol }));
      return h("article", { class: "roll-student-card" },
        h("div", { class: "roll-student-info" },
          h("div", { class: "roll-student-name", text: student.nombre || account }),
          h("div", { class: "roll-student-details" },
            h("span", { class: "roll-student-account", text: account }),
            h("span", {
              class: `roll-student-absences${absences > 3 ? " roll-student-absences-alert" : ""}`,
              text: `${absences} falta${absences === 1 ? "" : "s"}`
            }))),
        h("div", { class: "roll-mark-actions", role: "group", "aria-label": `Asistencia de ${student.nombre || account}` },
          button("Asistencia", "✓", "Asistencia", "success"),
          button("Falta", "✕", "Falta", "danger"),
          button("Justificante", "J", "Justificante", "info")));
    }));
  },

  /* ---------- Utilidades de los apartados ---------- */
  useRetardo() {
    return !!((this.boot && this.boot.useRetardo) || (this.group && this.group.useRetardo));
  },

  /** Marca guardada de un alumno en una fecha, con Retardo cuando el servidor lo usa. */
  statusAt(student, date) {
    const index = this.statusIndex(this.group, date);
    const value = Fmt.normalize(index < 0 ? "" : ((student.statuses || [])[index] || ""));
    if (value === "retardo") return this.useRetardo() ? "Retardo" : "Asistencia";
    return value === "asistencia" ? "Asistencia" : value === "falta" ? "Falta"
      : value.startsWith("justific") ? "Justificante" : value === "n/d" ? "N/D" : "";
  },

  /** Alumnos ordenados por nombre y filtrados por la búsqueda. */
  filteredStudents() {
    const q = Fmt.normalize(this.query);
    return (this.group.students || [])
      .filter(s => !q || Fmt.normalize(s.nombre).includes(q) || String(s.cuenta || "").startsWith(q))
      .sort((a, b) => Rows.collator.compare(a.nombre || "", b.nombre || ""));
  },

  searchBox(redraw) {
    const input = h("input", {
      class: "form-control roll-search", type: "search", placeholder: "Buscar por nombre o cuenta",
      "aria-label": "Buscar alumno", value: this.query, enterkeyhint: "search", autocomplete: "off"
    });
    input.addEventListener("input", debounce(() => { this.query = input.value; redraw(); }, 150));
    return h("div", { class: "roll-search-wrap" }, icon("search", "roll-search-icon"), input);
  },

  /** Renglón «etiqueta — valor» de los formularios verticales. */
  field(label, value, cls = "") {
    return h("div", { class: `vf-row ${cls}`.trim() },
      h("dt", { class: "vf-label", text: label }),
      h("dd", { class: "vf-value" }, ...[].concat(value === null || value === undefined || value === "" ? "—" : value)));
  },

  attendancePct(c) {
    if (!c) return null;
    const total = (c.asistencia || 0) + (c.falta || 0);
    return total ? Math.round((c.asistencia || 0) / total * 100) : null;
  },

  /* ---------- Apartado: Alumnos (datos) ---------- */
  renderStudents() {
    const list = h("div", { class: "roll-roster" });
    const draw = () => {
      const shown = this.filteredStudents();
      if (!shown.length) { list.replaceChildren(UI.empty("search", "Ningún alumno coincide con la búsqueda.")); return; }
      list.replaceChildren(...shown.map(s => this.studentBlock(s)));
    };
    $("roll-tools").replaceChildren(this.searchBox(draw));
    $("roll-roster").replaceChildren(list);
    if (!(this.group.students || []).length) { list.replaceChildren(UI.empty("people", "Este curso no tiene alumnos.")); return; }
    draw();
  },

  studentBlock(s) {
    const cuenta = String(s.cuenta || "");
    const open = this.openCuenta === cuenta;
    const c = s.counts || {};
    const faltas = Number(c.falta) || 0;
    const head = h("button", {
      class: "vf-head", type: "button", "aria-expanded": String(open),
      onclick: () => { this.openCuenta = open ? "" : cuenta; this.renderStudents(); }
    },
    h("span", { class: "vf-head-copy" },
      h("span", { class: "roll-student-name", text: s.nombre || cuenta }),
      h("span", { class: "roll-student-details" },
        h("span", { class: "roll-student-account", text: cuenta }),
        h("span", { class: `roll-student-absences${faltas > 3 ? " roll-student-absences-alert" : ""}`, text: `${faltas} falta${faltas === 1 ? "" : "s"}` }),
        s.status ? h("span", { class: "badge rounded-pill text-bg-light border", text: s.status }) : null)),
    icon(open ? "chevron-up" : "chevron-down", "text-body-secondary"));
    const card = h("article", { class: `vf-card${open ? " open" : ""}` }, head);
    if (!open) return card;
    const pct = this.attendancePct(c);
    const otros = (s.links || []).map(l => `${l.label}${l.ciclo ? ` (${l.ciclo})` : ""}`).join(" · ");
    card.append(h("dl", { class: "vf-list" },
      this.field("Nombre", s.nombre || s.attendanceName),
      this.field("Número de cuenta", h("span", { class: "mono", text: cuenta })),
      s.status ? this.field("Estado en el grupo", s.status) : null,
      this.field("Asistencias", String(c.asistencia || 0)),
      this.field("Faltas", String(faltas), faltas > 3 ? "vf-alert" : ""),
      this.field("Justificantes", String(c.justificante || 0)),
      this.field("Porcentaje de asistencia", pct === null ? "—" : `${pct} %`),
      this.field("Promedio actual", Fmt.grade(s.final)),
      this.field("SIAE", s.entero === null || s.entero === undefined ? "—" : String(s.entero), "vf-strong"),
      s.comments ? this.field("Comentarios", String(s.comments)) : null,
      otros ? this.field("Otros grupos", otros) : null),
    h("div", { class: "vf-actions" },
      h("button", { class: "btn btn-outline-primary", type: "button", onclick: () => { this.gradeCuenta = cuenta; this.setSectionKeep("calificaciones"); } }, icon("card-checklist", "me-1"), "Calificaciones"),
      h("button", { class: "btn btn-outline-secondary", type: "button", onclick: () => Admin.openProfile(cuenta) }, icon("person-vcard", "me-1"), "Ficha completa")));
    return card;
  },

  /** Cambia de apartado sin olvidar al alumno elegido. */
  setSectionKeep(name) {
    const keep = this.gradeCuenta;
    this.setSection(name);
    this.gradeCuenta = keep;
    this.renderRoster();
  },

  /* ---------- Apartado: Calificaciones (vertical, sin tablas) ---------- */
  renderGrades() {
    const g = this.group;
    if (!(g.students || []).length) { $("roll-roster").replaceChildren(UI.empty("people", "Este curso no tiene alumnos.")); return; }
    if (this.gradeCuenta) return this.renderGradeForm();
    const list = h("div", { class: "roll-roster" });
    const draw = () => {
      const shown = this.filteredStudents();
      if (!shown.length) { list.replaceChildren(UI.empty("search", "Ningún alumno coincide con la búsqueda.")); return; }
      list.replaceChildren(...shown.map(s => h("button", {
        class: "vf-pick", type: "button", onclick: () => { this.gradeCuenta = String(s.cuenta); this.renderRoster(); }
      },
      h("span", { class: "vf-head-copy" },
        h("span", { class: "roll-student-name", text: s.nombre || s.cuenta }),
        h("span", { class: "roll-student-account", text: String(s.cuenta || "") })),
      h("span", { class: "vf-pick-grade" },
        h("small", { text: "SIAE" }),
        h("b", { text: s.entero === null || s.entero === undefined ? "—" : String(s.entero) })),
      icon("chevron-right", "text-body-secondary"))));
    };
    $("roll-tools").replaceChildren(this.searchBox(draw));
    $("roll-roster").replaceChildren(list);
    draw();
  },

  renderGradeForm() {
    const g = this.group;
    const ordered = this.filteredStudents();
    const all = ordered.length ? ordered : (g.students || []);
    const index = all.findIndex(s => String(s.cuenta) === this.gradeCuenta);
    const s = all[index] || (g.students || []).find(x => String(x.cuenta) === this.gradeCuenta);
    if (!s) { this.gradeCuenta = ""; return this.renderGrades(); }
    const go = step => {
      const next = all[index + step];
      if (!next) return;
      this.gradeCuenta = String(next.cuenta);
      this.renderGradeForm();
    };
    $("roll-tools").replaceChildren(h("div", { class: "vf-pager" },
      h("button", { class: "btn btn-outline-secondary", type: "button", "aria-label": "Volver a la lista", onclick: () => { this.gradeCuenta = ""; this.renderRoster(); } }, icon("list-ul")),
      h("button", { class: "btn btn-outline-secondary", type: "button", "aria-label": "Alumno anterior", disabled: index <= 0, onclick: () => go(-1) }, icon("chevron-left")),
      h("span", { class: "vf-pager-count", text: index >= 0 ? `${index + 1} de ${all.length}` : "" }),
      h("button", { class: "btn btn-outline-secondary", type: "button", "aria-label": "Alumno siguiente", disabled: index < 0 || index >= all.length - 1, onclick: () => go(1) }, icon("chevron-right"))));

    const items = s.items || {};
    const comps = (g.components || []).map(comp => {
      const it = items[comp.id] || {};
      const extra = isExtraCreditComponent(comp);
      const weight = extra ? "Puntos sobre el final" : `${Fmt.num(comp.ponderacion)} %`;
      const value = it.raw === null || it.raw === undefined ? "Sin calificar"
        : `${Fmt.num(it.raw)} de ${Fmt.num(comp.maximo)}`;
      const bonus = it.bonus ? h("span", { class: "bonus-tag ms-1" }, icon("stars"), `+${Fmt.num(it.bonus)}`) : null;
      return h("div", { class: "vf-row vf-comp" },
        h("dt", { class: "vf-label" }, h("span", { text: comp.nombre }), h("small", { class: "d-block text-body-secondary", text: weight })),
        h("dd", { class: "vf-value" },
          h("span", { class: it.raw === null || it.raw === undefined ? "text-body-secondary" : "", text: value }), bonus,
          it.score10 !== null && it.score10 !== undefined && comp.maximo !== 10
            ? h("small", { class: "d-block text-body-secondary", text: `${Fmt.grade(it.score10)} en escala de 10` }) : null));
    });
    const c = s.counts || {};
    $("roll-roster").replaceChildren(h("article", { class: "vf-card open" },
      h("div", { class: "vf-title" },
        h("div", { class: "roll-student-name", text: s.nombre || s.cuenta }),
        h("div", { class: "roll-student-account", text: String(s.cuenta || "") })),
      h("div", { class: "vf-summary" },
        h("div", {}, h("small", { text: "Promedio actual" }), h("b", { text: Fmt.grade(s.final) })),
        h("div", {}, h("small", { text: "Si hoy cerrara" }), h("b", { text: Fmt.grade(s.finalStrict) })),
        h("div", { class: "vf-siae" }, h("small", { text: "SIAE" }), h("b", { text: s.entero === null || s.entero === undefined ? "—" : String(s.entero) }))),
      h("h2", { class: "vf-section-title", text: "Por componente" }),
      comps.length ? h("dl", { class: "vf-list" }, ...comps) : UI.empty("sliders2", "Este grupo no tiene ponderaciones."),
      h("h2", { class: "vf-section-title", text: "Asistencia" }),
      h("dl", { class: "vf-list" },
        this.field("Asistencias", String(c.asistencia || 0)),
        this.field("Faltas", String(c.falta || 0), (c.falta || 0) > 3 ? "vf-alert" : ""),
        this.field("Justificantes", String(c.justificante || 0))),
      h("p", { class: "small text-body-secondary mt-2 mb-0", text: "Para capturar o corregir calificaciones usa el panel completo." })));
  },

  /* ---------- Apartado: Justificantes (por fecha) ---------- */
  justStatuses() {
    const list = [
      { v: "Asistencia", k: "✓", label: "Asistencia", color: "success" },
      { v: "Falta", k: "✕", label: "Falta", color: "danger" },
      { v: "Justificante", k: "J", label: "Justificante", color: "info" }
    ];
    if (this.useRetardo()) list.splice(1, 0, { v: "Retardo", k: "R", label: "Retardo", color: "warning" });
    return list;
  },

  renderJustify() {
    const g = this.group;
    if (!g.group.sheet) { $("roll-roster").replaceChildren(UI.empty("calendar-x", "Este curso no tiene una hoja de asistencia configurada.")); return; }
    if (!(g.students || []).length) { $("roll-roster").replaceChildren(UI.empty("people", "Este curso no tiene alumnos.")); return; }
    const today = this.today();
    if (!this.justDate || this.justDate > today) this.justDate = today;
    const date = this.justDate;

    const input = h("input", { class: "form-control", type: "date", id: "roll-just-date", max: today, value: date, "aria-label": "Fecha" });
    input.addEventListener("change", () => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.value)) return;
      this.justDate = input.value > today ? today : input.value;
      this.renderRoster();
    });
    // Últimas fechas con lista: acceso de un toque
    const recent = ((g.attendance && g.attendance.dates) || []).filter(d => d.key && d.key <= today).slice(-6).reverse();
    const chips = recent.map(d => h("button", {
      class: `btn btn-sm ${d.key === date ? "btn-primary" : "btn-outline-secondary"} roll-date-chip`, type: "button",
      "aria-pressed": String(d.key === date), onclick: () => { this.justDate = d.key; this.renderRoster(); }
    }, d.label || d.key));
    const filters = [["todos", "Todos"], ["faltas", "Solo faltas"], ["sin", "Sin marca"]];
    const filterBar = h("div", { class: "btn-group w-100 roll-filter", role: "group", "aria-label": "Filtrar alumnos" },
      ...filters.map(([key, label]) => h("button", {
        class: `btn btn-sm ${this.justFilter === key ? "btn-dark" : "btn-outline-dark"}`, type: "button",
        "aria-pressed": String(this.justFilter === key), onclick: () => { this.justFilter = key; this.renderRoster(); }
      }, label)));
    const exists = this.statusIndex(g, date) >= 0;
    $("roll-tools").replaceChildren(h("div", { class: "roll-just-tools" },
      h("label", { class: "form-label small fw-semibold mb-1", for: "roll-just-date", text: "Fecha" }),
      input,
      chips.length ? h("div", { class: "roll-date-chips", "aria-label": "Fechas recientes" }, ...chips) : null,
      exists ? null : h("div", { class: "small text-body-secondary mt-1", text: "Todavía no hay lista en esta fecha; la primera marca la crea." }),
      filterBar));

    const counts = { Asistencia: 0, Retardo: 0, Falta: 0, Justificante: 0, "": 0 };
    const students = (g.students || []).slice().sort((a, b) => Rows.collator.compare(a.nombre || "", b.nombre || ""));
    students.forEach(s => { const st = this.statusAt(s, date); counts[st in counts ? st : ""]++; });
    const shown = students.filter(s => {
      const st = this.statusAt(s, date);
      return this.justFilter === "faltas" ? st === "Falta" : this.justFilter === "sin" ? !st || st === "N/D" : true;
    });
    const summary = h("div", { class: "roll-just-count small", role: "status" },
      `✓ ${counts.Asistencia}`, this.useRetardo() ? ` · R ${counts.Retardo}` : "", ` · ✕ ${counts.Falta} · J ${counts.Justificante} · sin marca ${counts[""]}`);
    const cards = shown.map(s => {
      const cuenta = String(s.cuenta || "");
      const current = this.statusAt(s, date);
      const opts = this.justStatuses();
      return h("article", { class: "roll-student-card roll-just-card" },
        h("div", { class: "roll-student-info" },
          h("div", { class: "roll-student-name", text: s.nombre || cuenta }),
          h("div", { class: "roll-student-details" },
            h("span", { class: "roll-student-account", text: cuenta }),
            h("span", { class: "roll-student-account", text: current ? `Marca: ${current}` : "Sin marca" }))),
        h("div", { class: `seg seg-n${opts.length}`, role: "radiogroup", "aria-label": `Marca de ${s.nombre || cuenta}` },
          ...opts.map(o => h("button", {
            class: `seg-btn seg-${o.color}${current === o.v ? " on" : ""}`, type: "button", role: "radio",
            "aria-checked": String(current === o.v), title: o.label, "aria-label": `${o.label}: ${s.nombre || cuenta}`,
            onclick: () => { if (current !== o.v) this.setMark(cuenta, date, o.v); }
          }, h("span", { class: "seg-sym", text: o.k }), h("span", { class: "seg-lbl", text: o.label })))));
    });
    $("roll-roster").replaceChildren(summary, ...(cards.length ? cards : [UI.empty("check2-all", this.justFilter === "faltas" ? "No hay faltas en esta fecha." : "No hay alumnos sin marca en esta fecha.")]));
  },

  /** Cambia la marca de una fecha (sin bloqueo: aquí sí se corrige). */
  setMark(account, date, status) {
    const group = this.group;
    const id = this.groupId;
    const student = group && group.students.find(item => String(item.cuenta) === String(account));
    if (!student) return;
    const index = this.statusIndex(group, date);
    const previous = index < 0 ? "" : ((student.statuses || [])[index] || "");
    const key = `${id}|${date}|${account}`;
    const version = (this.markVersions.get(key) || 0) + 1;
    this.markVersions.set(key, version);
    this.updateLocalStatus(account, date, status);
    this.renderRoster();
    Api.call("saveRollCall", { idCurso: id, date, marks: [{ cuenta: account, status }] }, "admin")
      .then(() => {
        if (this.markVersions.get(key) === version) UI.toast("success", `${student.nombre || account}: ${status} el ${date.slice(8, 10)}/${date.slice(5, 7)}.`, 2500);
      })
      .catch(error => {
        if (error.code === "NETWORK" || error.code === "AUTH") return;
        if (this.markVersions.get(key) === version && this.groupId === id) {
          this.updateLocalStatus(account, date, previous);
          this.renderRoster();
        }
        UI.toast("danger", error.message);
      });
  },

  updateLocalStatus(account, date, status) {
    const group = this.group;
    if (!group) return;
    if (!group.attendance) group.attendance = { sheetName: group.group.sheet, dates: [] };
    const dates = group.attendance.dates || (group.attendance.dates = []);
    let index = dates.findIndex(item => item.key === date);
    if (index < 0) {
      index = dates.findIndex(item => item.key > date);
      if (index < 0) index = dates.length;
      dates.splice(index, 0, {
        key: date,
        label: `${date.slice(8, 10)}/${date.slice(5, 7)}`,
        visible: true
      });
      group.students.forEach(student => {
        student.statuses = student.statuses || [];
        student.statuses.splice(index, 0, "");
      });
    }
    const student = group.students.find(item => String(item.cuenta) === String(account));
    if (!student) return;
    student.statuses = student.statuses || [];
    student.statuses[index] = status;
    const counts = { asistencia: 0, falta: 0, justificante: 0, nd: 0, otro: 0 };
    student.statuses.forEach(value => {
      const normalized = Fmt.normalize(value);
      if (!normalized) return;
      if (normalized === "asistencia" || normalized === "retardo") counts.asistencia++;
      else if (normalized === "falta") counts.falta++;
      else if (normalized === "justificante" || normalized === "justificada" || normalized === "justificado") counts.justificante++;
      else if (normalized === "n/d") counts.nd++;
      else counts.otro++;
    });
    student.counts = Object.assign({}, student.counts, counts);
    Cache.set("g:" + this.groupId, group);
  },

  mark(account, status) {
    const group = this.group;
    const id = this.groupId;
    const date = this.today();
    const student = group && group.students.find(item => String(item.cuenta) === String(account));
    if (!student || this.studentStatus(student, group, date)) return;

    const key = `${id}|${date}|${account}`;
    const previous = this.studentStatus(student, group, date);
    const version = (this.markVersions.get(key) || 0) + 1;
    this.markVersions.set(key, version);
    this.updateLocalStatus(account, date, status);
    this.renderRoster();

    Api.call("saveRollCall", {
      idCurso: id,
      date,
      lockIfMarked: true,
      marks: [{ cuenta: account, status }]
    }, "admin").then(result => {
      if (result && Array.isArray(result.alreadyMarked)) {
        result.alreadyMarked.forEach(mark => this.updateLocalStatus(mark.cuenta, date, mark.status));
        this.renderRoster();
        UI.toast("warning", result.message);
      }
      return this.refreshSelectedGroup();
    }).catch(error => {
      if (error.code === "NETWORK" || error.code === "AUTH") return;
      if (this.markVersions.get(key) === version && this.groupId === id) {
        this.updateLocalStatus(account, date, previous);
        this.renderRoster();
      }
      UI.toast("danger", error.message);
    });
  }
};

document.addEventListener("DOMContentLoaded", App.init);
