/* Watch Ledger — inventory, sales, profit, market comps, configurations, your own photos & videos,
   pre-ship checks and business documents. Records live in localStorage, photos & videos in IndexedDB —
   both on this device only. Business → Backup keeps a copy. */
(() => {
  "use strict";

  const KEY = "watch-ledger.v1";
  const APP_VERSION = "3.6";
  const WHATS_NEW = "Quick add fixed for talking: periods no longer split one watch into two, and Save always tells you if something needs a tap.";
  const CAT = window.WatchCatalog;
  const DOCS = window.WatchDocs;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  /* ---------- Storage ---------- */

  const blank = () => ({ watches: [], wishlist: [], comps: [], refLooks: {}, business: {}, settings: { currency: "USD", nextInvoice: 1001 } });
  let db = load();

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return blank();
      const data = JSON.parse(raw);
      return { ...blank(), ...data, business: { ...(data.business || {}) }, settings: { ...blank().settings, ...(data.settings || {}) } };
    } catch {
      return blank();
    }
  }
  function save() {
    const data = JSON.stringify(db);
    try { localStorage.setItem(KEY, data); return true; } catch {}
    // Storage full: drop the saved market-price lookups (they re-download) and try again.
    try { Object.keys(localStorage).filter((k) => k.startsWith("live:")).forEach((k) => localStorage.removeItem(k)); localStorage.setItem(KEY, data); return true; } catch {}
    toast("This phone's storage for the app is full, so that change couldn't be saved. Export a backup under Business, then send Claude a screenshot.", { ms: 12000 });
    return false;
  }
  /* Built-in branding. Anything entered under Business overrides it. */
  const DEFAULT_BIZ = { name: "CIG Timepieces" };
  const abs = (p) => new URL(p, location.href).href;
  const biz = () => ({ ...DEFAULT_BIZ, ...Object.fromEntries(Object.entries(db.business || {}).filter(([, v]) => v)) });
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  /* ---------- Photos & videos (IndexedDB) ---------- */

  const mediaDB = (() => {
    let opening;
    const open = () =>
      (opening ||= new Promise((res, rej) => {
        const r = indexedDB.open("watch-ledger", 1);
        r.onupgradeneeded = () => r.result.createObjectStore("photos", { keyPath: "id" });
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      }));
    const run = async (mode, fn) => {
      const d = await open();
      return new Promise((res, rej) => {
        const t = d.transaction("photos", mode);
        const req = fn(t.objectStore("photos"));
        t.oncomplete = () => res(req && "result" in req ? req.result : undefined);
        t.onerror = () => rej(t.error || new Error("Storage error"));
        t.onabort = () => rej(t.error || new Error("Storage cancelled"));
      });
    };
    return {
      all: () => run("readonly", (s) => s.getAll()),
      get: (id) => run("readonly", (s) => s.get(id)),
      put: (rec) => run("readwrite", (s) => s.put(rec)),
      del: (id) => run("readwrite", (s) => s.delete(id)),
      clear: () => run("readwrite", (s) => s.clear()),
    };
  })();

  /* watchId → [{ id, kind, thumb, created, checkId, size, name, duration }] — the files themselves are read on demand. */
  const media = new Map();
  const metaOf = (p) => ({ id: p.id, kind: p.kind || "photo", thumb: p.thumb, created: p.created, checkId: p.checkId || null, size: p.size || 0, name: p.name || "", duration: p.duration || null });
  async function loadMedia() {
    try {
      const all = await mediaDB.all();
      media.clear();
      for (const p of all) {
        if (String(p.watchId).startsWith("ref:")) { mediaDB.del(p.id).catch(() => {}); continue; } // old web reference photos — removed
        if (!media.has(p.watchId)) media.set(p.watchId, []);
        media.get(p.watchId).push(metaOf(p));
      }
      media.forEach((list) => list.sort((a, b) => (a.created || "").localeCompare(b.created || "")));
    } catch { /* storage unavailable (private mode) — app still works */ }
  }
  const mediaFor = (watchId) => media.get(watchId) || [];
  const photosFor = (watchId) => mediaFor(watchId).filter((m) => m.kind === "photo");
  /* Photos in the order you chose (cover first), for cards and for sharing. */
  function orderedPhotos(w) {
    const list = photosFor(w.id), order = w.photoOrder || [];
    const rank = (m) => { const i = order.indexOf(m.id); return i < 0 ? 1e6 : i; };
    return [...list].sort((x, y) => rank(x) - rank(y));
  }

  async function shrink(file, max, quality, type = "image/jpeg") {
    let src;
    try { src = await createImageBitmap(file, { imageOrientation: "from-image" }); }
    catch {
      src = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
    }
    const w = src.width, h = src.height, k = Math.min(1, max / Math.max(w, h));
    const c = document.createElement("canvas");
    c.width = Math.round(w * k); c.height = Math.round(h * k);
    c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL(type, quality);
  }
  function videoPoster(file) {
    return new Promise((res) => {
      const v = document.createElement("video");
      const url = URL.createObjectURL(file);
      let done = false;
      const finish = (thumb) => {
        if (done) return;
        done = true;
        const duration = isFinite(v.duration) ? v.duration : null;
        try { v.pause(); v.removeAttribute("src"); v.load(); } catch {}
        URL.revokeObjectURL(url);
        res({ thumb, duration });
      };
      const grab = () => {
        try {
          if (!v.videoWidth) return finish(null);
          const k = Math.min(1, 480 / Math.max(v.videoWidth, v.videoHeight));
          const c = document.createElement("canvas");
          c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
          c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
          finish(c.toDataURL("image/jpeg", 0.75));
        } catch { finish(null); }
      };
      v.muted = true; v.playsInline = true; v.setAttribute("playsinline", ""); v.preload = "auto";
      v.addEventListener("loadedmetadata", async () => {
        // iPhone only decodes frames once playback starts, so play briefly (muted) before seeking.
        try { await v.play(); v.pause(); } catch {}
        try { v.currentTime = Math.min(0.5, (v.duration || 1) / 3); } catch { grab(); }
      }, { once: true });
      v.addEventListener("seeked", grab, { once: true });
      v.onerror = () => finish(null);
      setTimeout(() => (v.videoWidth ? grab() : finish(null)), 6000);
      v.src = url;
    });
  }
  const VIDEO_EXT = /\.(mov|mp4|m4v|3gp|3g2|avi|mkv|webm|hevc)$/i;
  const IMAGE_EXT = /\.(jpe?g|png|heic|heif|webp|gif|tiff?|bmp)$/i;
  function kindOf(file, hint) {
    const t = file.type || "";
    if (t.startsWith("video/")) return "video";
    if (t.startsWith("image/")) return "photo";
    if (VIDEO_EXT.test(file.name || "")) return "video";
    if (IMAGE_EXT.test(file.name || "")) return "photo";
    return hint || null; // came from an "Add video" / "Add photo" button
  }
  const withTimeout = (p, ms, fallback) => Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), ms))]);
  async function roomFor(bytes) {
    try {
      const e = await navigator.storage?.estimate?.();
      if (!e || !e.quota) return { ok: true };
      const free = e.quota - (e.usage || 0);
      return { ok: free > bytes * 1.1, free };
    } catch { return { ok: true }; }
  }
  let persistAsked = false;
  async function addMedia(watchId, file, extra = {}, hint) {
    if (!persistAsked) { persistAsked = true; try { await navigator.storage?.persist?.(); } catch {} }
    const created = new Date().toISOString();
    let rec;
    const kind = kindOf(file, hint);
    if (kind === "video") {
      const { thumb, duration } = await withTimeout(videoPoster(file), 7000, { thumb: null, duration: null });
      const type = file.type || (/\.mov$/i.test(file.name || "") ? "video/quicktime" : "video/mp4");
      rec = { id: uid(), watchId, kind: "video", blob: file, type, name: file.name || "video", size: file.size, duration, thumb, created, ...extra };
    } else if (kind === "photo") {
      rec = { id: uid(), watchId, kind: "photo", data: await shrink(file, 1800, 0.86), thumb: await shrink(file, 480, 0.8), name: file.name || "photo", size: file.size, created, ...extra };
    } else return null;
    try {
      await mediaDB.put(rec);
    } catch (err) {
      // Some iPhone versions can't store a picked file directly; retry with a plain copy of its bytes.
      if (rec.kind !== "video" || file.size > 600e6) throw err;
      rec.blob = new Blob([await file.arrayBuffer()], { type: rec.type });
      await mediaDB.put(rec);
    }
    if (!media.has(watchId)) media.set(watchId, []);
    media.get(watchId).push(metaOf(rec));
    return rec;
  }
  async function addFiles(watchId, files, extra, hint) {
    const list = [...files].filter((f) => kindOf(f, hint));
    if (!list.length) { toast("Those files aren't photos or videos."); return 0; }
    let n = 0;
    const failed = [];
    for (let i = 0; i < list.length; i++) {
      const f = list[i], kind = kindOf(f, hint);
      const label = `${kind === "video" ? "video" : "photo"}${list.length > 1 ? ` ${i + 1} of ${list.length}` : ""}`;
      if (kind === "video") {
        const room = await roomFor(f.size);
        if (!room.ok) { failed.push(`${f.name || label} is ${fmtSize(f.size)} — only ${fmtSize(room.free)} of space is left for the app.`); continue; }
      }
      busy(`Saving ${label}${f.size ? ` · ${fmtSize(f.size)}` : ""}… keep the app open`);
      try { if (await addMedia(watchId, f, extra, hint)) n++; }
      catch (err) {
        const quota = /quota|space|abort|cancel|storage/i.test(`${err?.name} ${err?.message}`);
        failed.push(`${f.name || label}${f.size ? ` (${fmtSize(f.size)})` : ""} couldn't be saved${quota ? " — the phone ran out of space for the app" : ""}.`);
      }
    }
    busy(null);
    if (failed.length) {
      await ask(`${n ? `${n} saved. ` : ""}${failed.join("\n")}\n\nTip: long 4K videos are very large. Record at 1080p (iPhone Settings → Camera → Record Video) or keep clips under a minute, and free up space on the phone if needed.`, { buttons: [{ label: "OK", value: true, kind: "primary" }] });
    } else if (n) toast(n > 1 ? `${n} files saved` : kindOf(list[0], hint) === "video" ? "Video saved" : "Photo saved");
    return n;
  }
  /* A "working…" banner that stays up until the job is done (above whichever screen is open). */
  function busy(msg) {
    let el = $("#busy");
    if (!msg) { el?.remove(); return; }
    if (!el) { el = document.createElement("div"); el.id = "busy"; el.className = "busy"; el.setAttribute("role", "status"); }
    const host = [$("#ask"), sheet].find((d) => d.open) || document.body;
    if (el.parentNode !== host) host.appendChild(el);
    el.innerHTML = `<span class="spin" aria-hidden="true"></span><span>${esc(msg)}</span>`;
  }
  async function removeMedia(watchId, id) {
    await mediaDB.del(id);
    media.set(watchId, mediaFor(watchId).filter((m) => m.id !== id));
  }
  async function downloadMedia(id) {
    const rec = await mediaDB.get(id);
    if (!rec) return;
    const ext = rec.kind === "video" ? (rec.name.match(/\.\w+$/)?.[0] || (rec.type?.includes("quicktime") ? ".mov" : ".mp4")) : ".jpg";
    const base = `${rec.kind}-${rec.created.slice(0, 19).replace(/[:T]/g, "-")}`;
    if (rec.kind === "video") saveBlob(rec.blob, base + ext);
    else saveBlob(await (await fetch(rec.data)).blob(), base + ext);
  }
  const isLockedMedia = (w, m) => !!m.checkId && (w.checks || []).some((c) => c.id === m.checkId && c.locked);

  /* ---------- Formatting & helpers ---------- */

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  let moneyFmt, money0Fmt;
  function setFormats() {
    const cur = db.settings.currency || "USD";
    try {
      moneyFmt = new Intl.NumberFormat(undefined, { style: "currency", currency: cur, maximumFractionDigits: 2, minimumFractionDigits: 0 });
      money0Fmt = new Intl.NumberFormat(undefined, { style: "currency", currency: cur, maximumFractionDigits: 0 });
    } catch {
      moneyFmt = money0Fmt = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });
    }
  }
  setFormats();
  const money = (n) => (n == null || isNaN(n) ? "—" : moneyFmt.format(n));
  const money0 = (n) => (n == null || isNaN(n) ? "—" : money0Fmt.format(n));
  const signed = (n) => `<span class="${n > 0 ? "pos" : n < 0 ? "neg" : ""}">${n > 0 ? "+" : ""}${money(n)}</span>`;
  const pct = (n) => (n == null || !isFinite(n) ? "—" : `${(n * 100).toFixed(1)}%`);
  const num = (v) => {
    if (v === "" || v == null) return 0;
    const n = parseFloat(String(v).replace(/[^0-9.\-]/g, ""));
    return isNaN(n) ? 0 : n;
  };
  const today = () => new Date().toISOString().slice(0, 10);
  const thisMonth = () => today().slice(0, 7);
  const fmtDate = (iso) => {
    if (!iso) return "";
    const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  };
  const fmtWhen = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");
  const fmtSize = (b) => (!b ? "" : b > 1e9 ? (b / 1e9).toFixed(2) + " GB" : b > 1e6 ? (b / 1e6).toFixed(1) + " MB" : Math.round(b / 1e3) + " KB");
  const fmtDur = (s) => (s == null ? "" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);
  const monthName = (ym, style = "long") => {
    const [y, m] = ym.split("-").map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString(undefined, style === "short" ? { month: "short" } : { month: "long", year: "numeric" });
  };
  const daysBetween = (a, b) => (!a || !b ? null : Math.round((Date.parse(b) - Date.parse(a)) / 86400000));
  const median = (arr) => {
    if (!arr.length) return null;
    const s = [...arr].sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  };
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
  const fold = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const normRef = CAT.normRef;

  /* ---------- Money math ---------- */

  const costBasis = (w) => num(w.buyPrice) + num(w.extraCosts);
  const isSold = (w) => w.status === "sold";
  const netProceeds = (w) => num(w.sellPrice) - num(w.sellFees);
  const profit = (w) => (isSold(w) ? netProceeds(w) - costBasis(w) : null);
  const label = (w) => [w.brand, w.model].filter(Boolean).join(" ") || "Untitled watch";
  const blankVal = (v) => v === "" || v == null;

  /* ---------- Pictures (your own photos only) ---------- */

  const lookOf = (w) => CAT.resolve(w, db.refLooks);
  const configText = (w) => CAT.describe(lookOf(w).spec);
  const initials = (s) => (String(s || "").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join("") || "—").toUpperCase();
  const cameraIcon = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>`;
  function placeholderHTML(w, size = "lg") {
    if (size === "sm") return `<div class="ph ph-sm" aria-hidden="true"><span>${esc(initials(w.brand))}</span></div>`;
    return `<div class="ph" role="img" aria-label="No photo yet">
      <div class="ph-mono">${esc(initials(w.brand))}</div>
      <div class="ph-hint">${cameraIcon}No photo yet</div>
    </div>`;
  }
  function pictureHTML(w, size = "lg") {
    const ph = w.id && orderedPhotos(w)[0];
    if (ph) return `<img class="pic photo" src="${ph.thumb}" alt="Photo of ${esc(label(w))}" loading="lazy">`;
    const v = w.id && mediaFor(w.id).find((m) => m.kind === "video" && m.thumb);
    if (v) return `<img class="pic photo" src="${v.thumb}" alt="Video still of ${esc(label(w))}" loading="lazy">`;
    return placeholderHTML(w, size);
  }
  /* For a reference (market lists): your own photo of any watch with that reference, else initials. */
  function refThumb(ref, brand) {
    const w = db.watches.find((x) => normRef(x.ref) === normRef(ref) && photosFor(x.id).length);
    return w ? `<img class="pic photo" src="${photosFor(w.id)[0].thumb}" alt="" loading="lazy">` : placeholderHTML({ brand }, "sm");
  }

  /* What a reference is: built-in list first, then anything you've entered before, then the brand from the reference's format. */
  function refInfo(ref) {
    const k = normRef(ref);
    if (k.length < 4) return null;
    const built = CAT.REFDB.lookup(ref);
    if (built && built.how === "list") return built;
    const mine = [...db.watches].reverse().find((x) => normRef(x.ref) === k && x.brand) || [...db.comps].reverse().find((c) => normRef(c.ref) === k && c.brand);
    if (mine) return { brand: mine.brand, model: mine.model || "", caseInfo: mine.caseInfo || "", how: "mine", ref: mine.ref };
    return built;
  }

  /* ---------- Search ---------- */

  function haystack(w) {
    return fold([w.brand, w.model, w.ref, w.caseInfo, w.serial, w.year, w.condition, w.set, w.buyFrom, w.soldVia, w.soldTo, w.buyerEmail, w.notes, configText(w), w.invoiceNo,
      ...(w.checks || []).map((c) => c.tracking)].join(" ")) + " " + normRef(w.ref) + " " + normRef(w.serial);
  }
  function matches(hay, query) {
    const terms = fold(query).split(/\s+/).filter(Boolean);
    return terms.every((t) => hay.includes(t) || hay.includes(normRef(t)));
  }

  function sameWatch(a, b) {
    const ra = normRef(a.ref), rb = normRef(b.ref);
    if (ra && rb) return ra === rb;
    return fold(a.brand) === fold(b.brand) && fold(a.model) === fold(b.model) && !!fold(a.model);
  }
  function history(target, excludeId) {
    const mine = db.watches.filter((w) => w.id !== excludeId && sameWatch(w, target));
    const paid = mine.filter((w) => num(w.buyPrice) > 0);
    const sold = mine.filter((w) => isSold(w) && num(w.sellPrice) > 0);
    const byDate = (k) => (a, b) => (b[k] || "").localeCompare(a[k] || "");
    paid.sort(byDate("buyDate"));
    sold.sort(byDate("sellDate"));
    return { mine, paid, sold };
  }

  /* Market comps — SOLD prices only feed the numbers. Asking prices are shown separately. */
  function marketFor(target, { days = 180, includeMine = true } = {}) {
    const cutoff = days ? new Date(Date.now() - days * 86400000).toISOString().slice(0, 10) : "";
    const comps = db.comps.filter((c) => sameWatch(c, target) && (!cutoff || (c.date || "") >= cutoff));
    const soldComps = comps.filter((c) => c.kind !== "asking");
    const asking = comps.filter((c) => c.kind === "asking");
    const prices = soldComps.map((c) => num(c.price));
    if (includeMine) {
      db.watches
        .filter((w) => isSold(w) && sameWatch(w, target) && num(w.sellPrice) > 0 && (!cutoff || (w.sellDate || "") >= cutoff))
        .forEach((w) => prices.push(num(w.sellPrice)));
    }
    return {
      soldCount: prices.length,
      median: median(prices),
      low: prices.length ? Math.min(...prices) : null,
      high: prices.length ? Math.max(...prices) : null,
      askingMedian: median(asking.map((c) => num(c.price))),
      askingCount: asking.length,
      comps: comps.sort((a, b) => (b.date || "").localeCompare(a.date || "")),
    };
  }

  /* What you can pay and still make your target: market median - selling fees - shipping/other - target profit. */
  const buyPlan = () => ({ fee: num(db.settings.planFeePct), ship: num(db.settings.planShip), profit: num(db.settings.planProfit) });
  function maxBuy(median) {
    if (!median) return null;
    const p = buyPlan();
    const breakEven = median * (1 - p.fee / 100) - p.ship;
    return { breakEven, max: breakEven - p.profit, ...p };
  }
  const bestMedian = (t) => { const m90 = marketFor(t, { days: 90 }); if (m90.soldCount) return { m: m90, days: 90 }; const m180 = marketFor(t); return m180.soldCount ? { m: m180, days: 180 } : null; };

  /* ---------- Month numbers ---------- */

  function monthStats(ym) {
    const sold = db.watches.filter((w) => isSold(w) && (w.sellDate || "").startsWith(ym));
    const bought = db.watches.filter((w) => (w.buyDate || "").startsWith(ym));
    const revenue = sold.reduce((s, w) => s + num(w.sellPrice), 0);
    const fees = sold.reduce((s, w) => s + num(w.sellFees), 0);
    const cogs = sold.reduce((s, w) => s + costBasis(w), 0);
    const net = revenue - fees - cogs;
    const held = sold.map((w) => daysBetween(w.buyDate, w.sellDate)).filter((d) => d != null && d >= 0);
    return {
      sold, bought, count: sold.length, revenue, fees, cogs, net,
      margin: revenue ? net / revenue : null,
      avgProfit: sold.length ? net / sold.length : null,
      avgDays: held.length ? Math.round(avg(held)) : null,
      spent: bought.reduce((s, w) => s + costBasis(w), 0),
    };
  }
  const shiftMonth = (ym, delta) => {
    const [y, m] = ym.split("-").map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  };

  /* ---------- UI plumbing ---------- */

  const view = $("#view");
  const sheet = $("#sheet");
  const ui = { tab: "dashboard", month: thisMonth(), q: "", filter: "all", sort: "recent", mq: "" };
  let dropTarget = null; // function(files) for the open sheet that accepts pasted / dropped photos & videos

  function toast(msg, { action, ms } = {}) {
    const t = $("#toast");
    // A modal screen sits above the page, so the message has to live inside whichever one is open.
    const host = [$("#ask"), sheet].find((d) => d.open) || document.body;
    if (t.parentNode !== host) host.appendChild(t);
    t.innerHTML =`<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ""}`;
    if (action) t.querySelector("button").addEventListener("click", () => { t.classList.remove("show"); action.fn(); }, { once: true });
    t.classList.toggle("has-action", !!action);
    t.classList.add("show");
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.remove("show"), ms || (action ? 9000 : 2800));
  }

  /* In-app confirmation (the browser's own pop-ups can freeze iPhone home-screen apps). */
  function ask(message, { ok = "OK", cancel = "Cancel", danger = false, buttons, typed } = {}) {
    const dlg = $("#ask");
    const list = buttons || [{ label: cancel, value: false }, { label: ok, value: true, kind: danger ? "danger-fill" : "primary" }];
    dlg.innerHTML = `<form method="dialog" class="ask-box"><p>${esc(message).replace(/\n/g, "<br>")}</p>
      ${typed ? `<label class="ask-typed">Type <strong>${esc(typed)}</strong> to confirm<input autocomplete="off" autocapitalize="characters" spellcheck="false"></label>` : ""}
      <div class="ask-actions">${list.map((b, i) => `<button class="btn ${b.kind || ""}" value="${i}">${esc(b.label)}</button>`).join("")}</div></form>`;
    if (typed) {
      const inp = $(".ask-typed input", dlg), go = $$(".ask-actions .btn", dlg).at(-1);
      const check = () => { go.disabled = inp.value.trim().toUpperCase() !== typed; };
      inp.addEventListener("input", check); check();
      setTimeout(() => inp.focus(), 50);
    }
    return new Promise((res) => {
      dlg.addEventListener("close", () => { const i = dlg.returnValue; res(i === "" || i == null ? (buttons ? null : false) : list[+i].value); }, { once: true });
      dlg.returnValue = "";
      dlg.showModal();
    });
  }

  function openSheet(title, html, onReady) {
    dropTarget = null;
    $("#sheet-title").textContent = title;
    $("#sheet-body").innerHTML = html;
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
    onReady && onReady($("#sheet-body"));
  }
  const closeSheet = () => sheet.open && sheet.close();
  sheet.addEventListener("click", (e) => {
    if (e.target === sheet || e.target.closest("[data-close]")) closeSheet();
  });
  sheet.addEventListener("close", () => { dropTarget = null; sheet.dispatchEvent(new Event("sheetclosed")); });

  /* Paste (Ctrl/Cmd+V) or drag & drop photos and videos onto an open watch or check. */
  document.addEventListener("paste", (e) => {
    if (!dropTarget || e.target.closest?.("input, textarea")) return;
    const files = [...(e.clipboardData?.files || [])].filter((f) => kindOf(f));
    if (!files.length) return;
    e.preventDefault();
    dropTarget(files);
  });
  sheet.addEventListener("dragover", (e) => { if (dropTarget) { e.preventDefault(); sheet.classList.add("dragging"); } });
  sheet.addEventListener("dragleave", (e) => { if (e.target === sheet) sheet.classList.remove("dragging"); });
  sheet.addEventListener("drop", (e) => {
    sheet.classList.remove("dragging");
    if (!dropTarget) return;
    e.preventDefault();
    dropTarget([...(e.dataTransfer?.files || [])]);
  });

  function route() {
    closeSheet();
    const tab = (location.hash || "#dashboard").slice(1);
    ui.tab = ["dashboard", "inventory", "watchlist", "funds", "market", "settings"].includes(tab) ? tab : "dashboard";
    $$("#tabs a").forEach((a) => (a.dataset.tab === ui.tab ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
    render();
  }
  window.addEventListener("hashchange", route);

  function render() {
    // A drawing problem on one screen must never stop a save from finishing.
    try { ({ dashboard: renderDashboard, inventory: renderInventory, watchlist: renderWatchlist, funds: renderFunds, market: renderMarket, settings: renderSettings })[ui.tab](); }
    catch (err) { reportError(err); }
  }
  function reportError(err) {
    const msg = String(err?.message || err || "unknown error").slice(0, 160);
    console.error(err);
    if (reportError.last === msg && Date.now() - reportError.at < 4000) return;
    reportError.last = msg; reportError.at = Date.now();
    try { toast(`Something went wrong (${msg}). Your data is safe — send Claude a screenshot of this.`, { ms: 12000 }); } catch {}
  }
  window.addEventListener("error", (e) => reportError(e.error || e.message));
  window.addEventListener("unhandledrejection", (e) => reportError(e.reason));

  function renderBrand() {
    const b = biz();
    $("#brand").innerHTML = db.business?.logo
      ? `<img src="${db.business.logo}" alt="${esc(b.name)}" class="brand-logo">`
      : `<img src="logo-ink.png" alt="${esc(b.name)}" class="brand-logo on-light"><img src="logo-silver.png" alt="" class="brand-logo on-dark">`;
    document.title = b.name;
  }

  /* ---------- Dashboard ---------- */

  function renderDashboard() {
    const s = monthStats(ui.month);
    const stock = db.watches.filter((w) => !isSold(w));
    const capital = stock.reduce((t, w) => t + costBasis(w), 0);
    const aging = stock
      .map((w) => ({ w, days: daysBetween(w.buyDate, today()) }))
      .filter((x) => x.days != null)
      .sort((a, b) => b.days - a.days)
      .slice(0, 5);

    const year = ui.month.slice(0, 4);
    const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
    const yearRows = months.map((m) => ({ m, ...monthStats(m) }));
    const yt = yearRows.reduce(
      (t, r) => ({ count: t.count + r.count, revenue: t.revenue + r.revenue, fees: t.fees + r.fees, cogs: t.cogs + r.cogs, net: t.net + r.net, spent: t.spent + r.spent }),
      { count: 0, revenue: 0, fees: 0, cogs: 0, net: 0, spent: 0 }
    );
    const last12 = Array.from({ length: 12 }, (_, i) => shiftMonth(ui.month, i - 11)).map((m) => { const x = monthStats(m); return { m, net: x.net, count: x.count }; });

    view.innerHTML = `
      <div class="section-head">
        <div>
          <div class="eyebrow">Month-end numbers</div>
          <h1>${esc(monthName(ui.month))}</h1>
        </div>
        <div class="month-pick">
          <button class="icon-btn" data-m="-1" aria-label="Previous month"><svg viewBox="0 0 24 24"><path d="m15 6-6 6 6 6"/></svg></button>
          <input type="month" id="month" value="${ui.month}" aria-label="Month">
          <button class="icon-btn" data-m="1" aria-label="Next month"><svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg></button>
        </div>
      </div>

      ${owedCardHTML(true)}
      ${followUpsHTML()}
      <div class="stats">
        <div class="card stat hero">
          <div class="label">Net profit</div>
          <div class="value">${money0(s.net)}</div>
          <div class="sub">${s.count} sold · ${pct(s.margin)} margin after fees</div>
        </div>
        <div class="card stat"><div class="label">Watches sold</div><div class="value">${s.count}</div><div class="sub">avg ${s.avgDays == null ? "—" : s.avgDays + " days"} to sell</div></div>
        <div class="card stat"><div class="label">Revenue</div><div class="value">${money0(s.revenue)}</div><div class="sub">${money0(s.fees)} fees &amp; shipping</div></div>
        <div class="card stat"><div class="label">Cost of sold</div><div class="value">${money0(s.cogs)}</div><div class="sub">paid + extra costs</div></div>
        <div class="card stat"><div class="label">Avg profit / watch</div><div class="value">${money0(s.avgProfit)}</div><div class="sub">this month</div></div>
        <div class="card stat"><div class="label">Bought</div><div class="value">${s.bought.length}</div><div class="sub">${money0(s.spent)} spent</div></div>
        <div class="card stat"><div class="label">In stock now</div><div class="value">${stock.length}</div><div class="sub">${money0(capital)} at cost</div></div>
      </div>

      <div class="toolbar">
        <button class="btn small" id="copy-month">Copy month-end summary</button>
        <button class="btn small" id="csv-month">Export this month (CSV)</button>
      </div>

      <div class="section">
        <h3>Net profit — last 12 months</h3>
        <div class="card chart" id="chart"></div>
      </div>

      <div class="section">
        <h3>Sold in ${esc(monthName(ui.month))}</h3>
        ${s.sold.length ? `<div class="list">${s.sold.sort((a, b) => (b.sellDate || "").localeCompare(a.sellDate || "")).map(rowHTML).join("")}</div>` : `<div class="empty">No sales recorded this month.</div>`}
      </div>

      <div class="section">
        <h3>${esc(year)} by month</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Month</th><th>Sold</th><th>Revenue</th><th>Fees</th><th>Cost</th><th>Net profit</th><th>Bought for</th></tr></thead>
            <tbody>
              ${yearRows.map((r) => `<tr class="${r.m === ui.month ? "current" : ""}"><td><a href="#dashboard" data-goto="${r.m}">${esc(monthName(r.m, "short"))}</a></td><td>${r.count}</td><td>${money0(r.revenue)}</td><td>${money0(r.fees)}</td><td>${money0(r.cogs)}</td><td>${r.count ? signed(r.net) : "—"}</td><td>${money0(r.spent)}</td></tr>`).join("")}
            </tbody>
            <tfoot><tr><td>Year</td><td>${yt.count}</td><td>${money0(yt.revenue)}</td><td>${money0(yt.fees)}</td><td>${money0(yt.cogs)}</td><td>${signed(yt.net)}</td><td>${money0(yt.spent)}</td></tr></tfoot>
          </table>
        </div>
      </div>

      ${aging.length ? `
      <div class="section">
        <h3>Longest in stock</h3>
        <div class="list">${aging.map((x) => rowHTML(x.w)).join("")}</div>
      </div>` : ""}
    `;

    $("#month").addEventListener("change", (e) => { if (e.target.value) { ui.month = e.target.value; render(); } });
    $$("[data-m]").forEach((b) => b.addEventListener("click", () => { ui.month = shiftMonth(ui.month, +b.dataset.m); render(); }));
    $$("[data-goto]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); ui.month = a.dataset.goto; render(); window.scrollTo({ top: 0 }); }));
    $("#copy-month").addEventListener("click", () => copyText(monthSummary(ui.month)));
    $$("[data-wish]", view).forEach((b) => b.addEventListener("click", () => showWish(b.dataset.wish)));
    bindOwed(view);
    $("#csv-month").addEventListener("click", () => download(`sales-${ui.month}.csv`, toCSV(s.sold), "text/csv"));
    bindItems(view);
    const box = $("#chart");
    box.innerHTML = barChart(last12, box.clientWidth - 28);
    bindChart(last12);
  }

  function barChart(rows, width) {
    const W = Math.max(300, Math.round(width || 640)), H = W < 500 ? 200 : 240, padL = 52, padR = 8, padT = 12, padB = 26;
    const vals = rows.map((r) => r.net);
    let max = Math.max(0, ...vals), min = Math.min(0, ...vals);
    if (max === min) max = 1;
    const nice = (v) => {
      if (v === 0) return 0;
      const p = Math.pow(10, Math.floor(Math.log10(Math.abs(v))));
      return Math.sign(v) * Math.ceil(Math.abs(v) / p) * p;
    };
    max = nice(max); min = nice(min);
    const y = (v) => padT + ((max - v) / (max - min)) * (H - padT - padB);
    const step = (W - padL - padR) / rows.length;
    const bw = Math.max(6, Math.min(28, step - 10));
    const labelEvery = step < 30 ? 2 : 1;
    const ticks = [max, min < 0 ? min : max / 2, 0].filter((v, i, a) => a.indexOf(v) === i);
    let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Net profit by month for the last 12 months">`;
    ticks.forEach((t) => {
      out += `<line class="${t === 0 ? "zero" : "grid"}" x1="${padL}" x2="${W - padR}" y1="${y(t)}" y2="${y(t)}"/>`;
      out += `<text class="axis" x="${padL - 6}" y="${y(t) + 4}" text-anchor="end">${esc(compact(t))}</text>`;
    });
    rows.forEach((r, i) => {
      const cx = padL + step * i + step / 2;
      const y0 = y(0), y1 = y(r.net);
      const top = Math.min(y0, y1), h = Math.max(Math.abs(y1 - y0), r.net ? 2 : 0);
      const rad = Math.min(4, h / 2, bw / 2);
      const path = r.net >= 0
        ? `M${cx - bw / 2},${y0} V${top + rad} Q${cx - bw / 2},${top} ${cx - bw / 2 + rad},${top} H${cx + bw / 2 - rad} Q${cx + bw / 2},${top} ${cx + bw / 2},${top + rad} V${y0} Z`
        : `M${cx - bw / 2},${y0} V${y0 + h - rad} Q${cx - bw / 2},${y0 + h} ${cx - bw / 2 + rad},${y0 + h} H${cx + bw / 2 - rad} Q${cx + bw / 2},${y0 + h} ${cx + bw / 2},${y0 + h - rad} V${y0} Z`;
      out += `<rect class="hit" data-i="${i}" x="${padL + step * i}" y="${padT}" width="${step}" height="${H - padT - padB}" tabindex="0" aria-label="${esc(monthName(r.m))}: ${esc(money0(r.net))}"/>`;
      out += `<path class="bar ${r.m === ui.month ? "selected" : ""}" d="${path}"/>`;
      if ((rows.length - 1 - i) % labelEvery === 0) out += `<text class="axis" x="${cx}" y="${H - 8}" text-anchor="middle">${esc(monthName(r.m, "short"))}</text>`;
    });
    return out + `</svg><div class="tip" id="tip" hidden></div>`;
  }
  function compact(v) {
    try { return new Intl.NumberFormat(undefined, { style: "currency", currency: db.settings.currency || "USD", notation: "compact", maximumFractionDigits: 1 }).format(v); }
    catch { return String(v); }
  }
  function bindChart(rows) {
    const box = $("#chart"), tip = $("#tip");
    if (!box) return;
    const show = (el) => {
      const r = rows[+el.dataset.i];
      const bb = el.getBoundingClientRect(), cb = box.getBoundingClientRect();
      tip.innerHTML = `<strong>${esc(monthName(r.m))}</strong><br>${esc(money0(r.net))} net · ${r.count} sold`;
      tip.style.left = `${Math.min(cb.width - 70, Math.max(70, bb.left - cb.left + bb.width / 2))}px`;
      tip.style.top = `${Math.max(36, bb.top - cb.top + 20)}px`;
      tip.hidden = false;
    };
    $$(".hit", box).forEach((el) => {
      el.addEventListener("mouseenter", () => show(el));
      el.addEventListener("focus", () => show(el));
      el.addEventListener("mouseleave", () => (tip.hidden = true));
      el.addEventListener("blur", () => (tip.hidden = true));
      el.addEventListener("click", () => { ui.month = rows[+el.dataset.i].m; render(); });
    });
  }

  function monthSummary(ym) {
    const s = monthStats(ym);
    return [
      `${monthName(ym)} — month-end`,
      `Watches sold: ${s.count}`,
      `Revenue: ${money(s.revenue)}`,
      `Fees & shipping: ${money(s.fees)}`,
      `Cost of watches sold: ${money(s.cogs)}`,
      `NET PROFIT: ${money(s.net)}${s.margin != null ? ` (${pct(s.margin)} margin)` : ""}`,
      `Avg profit per watch: ${money(s.avgProfit)}`,
      `Bought this month: ${s.bought.length} for ${money(s.spent)}`,
      "",
      ...s.sold.map((w) => `• ${label(w)}${w.ref ? " " + w.ref : ""} (${configText(w)}) — sold ${money(w.sellPrice)}, net ${money(profit(w))}`),
    ].join("\n");
  }

  /* ---------- Inventory ---------- */

  const statusBadge = (w) => `<span class="badge ${isSold(w) ? "sold" : "stock"}">${isSold(w) ? "Sold" : "In stock"}</span>`;
  const warnDot = (w) => (lookOf(w).warnings.length ? `<span class="badge warn" title="Configuration doesn't match the reference">Check</span>` : "");
  const lastLocked = (w) => (w.checks || []).filter((c) => c.locked).sort((a, b) => (b.completedAt || "").localeCompare(a.completedAt || ""))[0];
  const shipBadge = (w) => (lastLocked(w) ? `<span class="badge ok" title="Pre-ship check signed off">Checked</span>` : "");

  function rowHTML(w) {
    const p = profit(w);
    const days = isSold(w) ? daysBetween(w.buyDate, w.sellDate) : daysBetween(w.buyDate, today());
    const right = isSold(w)
      ? `<div class="big">${signed(p)}</div><div class="meta">sold ${money0(w.sellPrice)}</div>`
      : `<div class="big">${money0(costBasis(w))}</div><div class="meta">cost</div>`;
    return `<button class="item" type="button" data-id="${w.id}">
      <div class="thumb">${pictureHTML(w, "sm")}</div>
      <div class="item-main"><div class="title">${esc(label(w))}${warnDot(w)}</div>
      <div class="meta">${[w.ref, configText(w)].filter(Boolean).map(esc).join(" · ")}</div>
      <div class="meta">${isSold(w) ? `Sold ${fmtDate(w.sellDate)}` : `Bought ${fmtDate(w.buyDate)}`}${days != null && days >= 0 ? ` · ${days} days${isSold(w) ? " held" : " in stock"}` : ""}</div></div>
      <div class="right">${right}</div>
    </button>`;
  }

  function cardHTML(w) {
    const p = profit(w);
    const days = isSold(w) ? daysBetween(w.buyDate, w.sellDate) : daysBetween(w.buyDate, today());
    const m = mediaFor(w.id);
    const nP = m.filter((x) => x.kind === "photo").length, nV = m.filter((x) => x.kind === "video").length;
    return `<button class="wcard" type="button" data-id="${w.id}">
      <div class="wcard-pic">${pictureHTML(w)}<div class="wcard-tags">${statusBadge(w)}${warnDot(w)}${shipBadge(w)}</div>
        ${nP || nV ? `<span class="photo-count">${nP ? `${cameraIcon}${nP}` : ""}${nV ? `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/></svg>${nV}` : ""}</span>` : ""}
      </div>
      <div class="wcard-body">
        <div class="brand-line">${esc(w.brand || "")}</div>
        <div class="title">${esc(w.model || w.ref || "Untitled")}</div>
        <div class="ref">${esc(w.ref || "No reference")}</div>
        <div class="meta">${esc(configText(w))}</div>
        <div class="wcard-foot">
          ${isSold(w) ? `<span class="foot-profit">${signed(p)}<small>profit</small></span><span class="foot-split"><span><small>Cost</small> ${money0(costBasis(w))}</span><span><small>Sold</small> ${money0(w.sellPrice)}</span></span>` : `<span class="num"><strong>${money0(costBasis(w))}</strong></span><span class="muted">${days != null && days >= 0 ? days + "d" : ""}</span>`}
        </div>
      </div>
    </button>`;
  }
  function bindItems(root) {
    $$("[data-id]", root).forEach((b) => b.addEventListener("click", () => showWatch(b.dataset.id)));
  }

  function renderInventory() {
    view.innerHTML = `
      <div class="section-head">
        <div><div class="eyebrow">Inventory</div><h1 id="inv-count"></h1></div>
      </div>
      <div class="search">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input type="search" id="q" placeholder="Search brand, model, reference, serial, client, tracking…" value="${esc(ui.q)}" autocomplete="off" aria-label="Search inventory">
      </div>
      <div class="toolbar">
        <div class="chips grow" role="group" aria-label="Filter">
          ${[["all", "All"], ["stock", "In stock"], ["sold", "Sold (past)"], ["check", "Needs check"], ["unshipped", "Sold, no pre-ship check"]].map(([k, t]) => `<button class="chip" data-f="${k}" aria-pressed="${ui.filter === k}">${t}</button>`).join("")}
        </div>
        <select id="sort" aria-label="Sort">
          ${[["recent", "Most recent"], ["brand", "Brand A–Z"], ["profit", "Highest profit"], ["cost", "Highest cost"], ["age", "Longest in stock"]].map(([k, t]) => `<option value="${k}" ${ui.sort === k ? "selected" : ""}>${t}</option>`).join("")}
        </select>
      </div>
      <div id="refbox"></div>
      <div class="grid-cards" id="inv-list"></div>
    `;
    const q = $("#q");
    q.addEventListener("input", () => { ui.q = q.value; drawList(); });
    $$("[data-f]").forEach((b) => b.addEventListener("click", () => {
      ui.filter = b.dataset.f;
      $$("[data-f]").forEach((x) => x.setAttribute("aria-pressed", x === b));
      drawList();
    }));
    $("#sort").addEventListener("change", (e) => { ui.sort = e.target.value; drawList(); });
    drawList();
    if (!matchMedia("(pointer: coarse)").matches) q.focus();
  }

  function drawList() {
    if (ui.filter === "watchlist") ui.filter = "all";
    const f = ui.filter;
    let list = db.watches.filter((w) =>
      f === "all" ? true : f === "sold" ? isSold(w) : f === "check" ? lookOf(w).warnings.length > 0 : f === "unshipped" ? isSold(w) && !lastLocked(w) : !isSold(w));
    if (ui.q.trim()) list = list.filter((w) => matches(haystack(w), ui.q));
    const lastDate = (w) => (isSold(w) ? w.sellDate : w.buyDate) || "";
    const sorters = {
      recent: (a, b) => lastDate(b).localeCompare(lastDate(a)),
      brand: (a, b) => label(a).localeCompare(label(b)),
      profit: (a, b) => (profit(b) ?? -Infinity) - (profit(a) ?? -Infinity),
      cost: (a, b) => costBasis(b) - costBasis(a),
      age: (a, b) => (a.buyDate || "9").localeCompare(b.buyDate || "9"),
    };
    list.sort(sorters[ui.sort]);
    $("#inv-count").textContent = `${list.length} of ${db.watches.length} watches`;

    const box = $("#refbox");
    const refs = [...new Set(list.map((w) => normRef(w.ref)).filter(Boolean))];
    box.innerHTML = ui.q.trim() && list.length && refs.length === 1 ? refSummaryHTML(list[0]) : "";

    $("#inv-list").innerHTML = list.length
      ? list.map(cardHTML).join("")
      : `<div class="empty">${db.watches.length ? "No watches match." : "No watches yet. Tap <strong>Add watch</strong> to log your first one, or load sample data under Business."}</div>`;
    bindItems($("#inv-list"));
  }

  function refSummaryHTML(w) {
    const h = history(w);
    const mk = marketFor(w);
    const paid = h.paid.map((x) => num(x.buyPrice));
    const soldP = h.sold.map((x) => num(x.sellPrice));
    const profits = h.sold.map(profit);
    if (!h.mine.length && !mk.soldCount && !mk.askingCount) return "";
    return `<div class="card refcard">
      <h3>${esc(w.ref ? "Reference " + w.ref : label(w))} — your history</h3>
      <div class="compare">
        <div><div class="muted">You paid (${paid.length}×)</div><div class="num"><strong>${money0(avg(paid))}</strong> avg</div><div class="muted num">${paid.length ? `${money0(Math.min(...paid))} – ${money0(Math.max(...paid))} · last ${money0(paid[0])}` : "no purchases"}</div></div>
        <div><div class="muted">You sold (${soldP.length}×)</div><div class="num"><strong>${money0(avg(soldP))}</strong> avg</div><div class="muted num">${soldP.length ? `avg net ${money0(avg(profits))}` : "no sales"}</div></div>
        <div><div class="muted">Market sold · 180 days (${mk.soldCount})</div><div class="num"><strong>${money0(mk.median)}</strong> median</div><div class="muted num">${mk.soldCount ? `${money0(mk.low)} – ${money0(mk.high)}` : "no sold comps"}${mk.askingCount ? ` · asking ${money0(mk.askingMedian)}` : ""}</div></div>
      </div>
    </div>`;
  }

  /* Configurations this reference comes in, as text. */
  function configListHTML(w) {
    const { entry, spec } = lookOf(w);
    if (!entry) return "";
    const cfgs = CAT.configurations(entry);
    const fam = CAT.family(entry).filter((r) => r !== entry);
    return `<div class="section"><h3>${esc(entry.ref)} comes in ${cfgs.length === 1 ? "one configuration" : cfgs.length + " configurations"}</h3>
      <p class="note">${esc(entry.note)}</p>
      <div class="cfg-chips">${cfgs.map((c) => {
        const on = c.dial === spec.dial && c.strap === spec.strap;
        return `<span class="cfg-chip ${on ? "on" : ""}">${dialDot(c.dial)}${esc(CAT.DIALS[c.dial].label)} · ${esc(CAT.STRAPS[c.strap].label)}${on ? " <strong>· this watch</strong>" : ""}</span>`;
      }).join("")}</div>
      ${fam.length ? `<div class="muted" style="margin-top:10px;font-size:13px">Related references: ${fam.map((r) => `<a href="#" data-ref="${esc(r.ref)}">${esc(r.ref)}</a> (${esc(CAT.describe(CAT.resolve({ ref: r.ref }).spec))})`).join(" · ")}</div>` : ""}
    </div>`;
  }
  const dialDot = (k) => { const d = CAT.DIALS[k]; return d ? `<span class="dot" style="background:radial-gradient(circle at 35% 30%, ${d.hi}, ${d.fill})"></span>` : ""; };

  /* ---------- Watch screen ---------- */

  function mediaTileHTML(m, on, locked) {
    const inner = m.kind === "video"
      ? `${m.thumb ? `<img src="${m.thumb}" alt="">` : ""}<span class="play">▶</span>${m.duration ? `<span class="dur">${fmtDur(m.duration)}</span>` : ""}`
      : `<img src="${m.thumb}" alt="">`;
    return `<button type="button" class="hero-thumb ${m.kind} ${on ? "on" : ""}" data-media="${m.id}" aria-label="${m.kind === "video" ? "Video" : "Photo"} ${esc(fmtWhen(m.created))}">${inner}${locked ? `<span class="lock" title="Part of a signed-off check">🔒</span>` : ""}</button>`;
  }

  async function showViewer(main, w, m) {
    const locked = isLockedMedia(w, m);
    const info = `<div class="viewer-info"><span>${m.kind === "video" ? "Video" : "Photo"} · ${esc(fmtWhen(m.created))}${m.size ? " · " + fmtSize(m.size) : ""}${locked ? " · 🔒 pre-ship record" : ""}</span>
      <span class="row-actions">${m.kind === "photo" && orderedPhotos(w)[0]?.id !== m.id ? `<button type="button" class="btn small" data-cover="${m.id}">Make cover</button>` : ""}<button type="button" class="btn small" data-dl="${m.id}">Download</button>${locked ? "" : `<button type="button" class="btn small danger" data-rm="${m.id}">Remove</button>`}</span></div>`;
    if (m.kind === "video") {
      main.innerHTML = `<div class="viewer-box">${m.thumb ? `<img class="pic photo" src="${m.thumb}" alt="">` : `<span class="vid-label">Loading video…</span>`}<span class="play big">▶</span></div>${info}`;
      try {
        const rec = await mediaDB.get(m.id);
        if (main.dataset.showing !== m.id) return;
        const url = URL.createObjectURL(rec.blob);
        main.querySelector(".viewer-box").innerHTML = `<video src="${url}" controls playsinline preload="metadata" ${m.thumb ? `poster="${m.thumb}"` : ""}></video>`;
        sheet.addEventListener("sheetclosed", () => URL.revokeObjectURL(url), { once: true });
      } catch { toast("Couldn't load that video."); }
    } else {
      main.innerHTML = `<div class="viewer-box"><img class="pic photo" src="${m.thumb}" alt="Photo"></div>${info}`;
      try { const rec = await mediaDB.get(m.id); if (main.dataset.showing === m.id && rec) main.querySelector(".viewer-box img").src = rec.data; } catch {}
    }
  }

  function showWatch(id, focusMedia) {
    const w = db.watches.find((x) => x.id === id);
    if (!w) return;
    const p = profit(w);
    const { spec, warnings } = lookOf(w);
    const h = history(w, w.id);
    const mk = marketFor(w);
    const all = mediaFor(w.id);
    const first = all.find((m) => m.id === focusMedia) || all.find((m) => m.kind === "photo") || all[0];
    const checks = (w.checks || []).slice().sort((a, b) => (b.created || "").localeCompare(a.created || ""));
    const pastRows = h.mine
      .sort((a, b) => (b.buyDate || "").localeCompare(a.buyDate || ""))
      .map((x) => `<tr><td><a href="#" data-open="${x.id}">${fmtDate(x.buyDate)}</a></td><td class="wrap">${esc(configText(x))}</td><td>${money0(costBasis(x))}</td><td>${isSold(x) ? money0(x.sellPrice) : "in stock"}</td><td>${isSold(x) ? signed(profit(x)) : "—"}</td></tr>`)
      .join("");
    const mkHTML = mk.soldCount || mk.askingCount
      ? `<dl class="kv">
          <dt>Median sold (180 days)</dt><dd><strong>${money0(mk.median)}</strong> (${mk.soldCount})</dd>
          <dt>Sold range</dt><dd>${mk.soldCount ? `${money0(mk.low)} – ${money0(mk.high)}` : "—"}</dd>
          ${mk.askingCount ? `<dt>Median asking</dt><dd>${money0(mk.askingMedian)} (${mk.askingCount})</dd>` : ""}
          ${!isSold(w) && mk.median ? `<dt>If sold at median</dt><dd>${signed(mk.median - costBasis(w))} before fees</dd>` : ""}
        </dl>`
      : `<p class="muted">No market comps logged for this reference yet.</p>`;
    const bizMissing = !db.business?.address && !db.business?.phone && !db.business?.email;

    openSheet(label(w), `
      <div class="media-hero">
        <div class="viewer" id="viewer">${first ? "" : placeholderHTML(w)}</div>
        <div class="hero-strip">
          ${all.map((m) => mediaTileHTML(m, m === first, isLockedMedia(w, m))).join("")}
          <label class="hero-thumb add" aria-label="Add photos">${cameraIcon}<input type="file" accept="image/*" multiple hidden data-add="image"></label>
          <label class="hero-thumb add" aria-label="Add videos"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/></svg><input type="file" accept="video/*" multiple hidden data-add="video"></label>
        </div>
        <div class="drop-hint">Drop or paste photos &amp; videos here</div>
      </div>

      <div class="detail-head">
        <div class="brand-line">${esc(w.brand)}</div>
        <div class="detail-title">${esc(w.model || "")}</div>
        <div class="muted">${[w.ref, w.serial && "Serial " + w.serial, w.year].filter(Boolean).map(esc).join(" · ")} ${statusBadge(w)} ${shipBadge(w)}</div>
        <div class="config-line">${dialDot(spec.dial)}${esc(CAT.describe(spec))}</div>
      </div>

      ${warnings.length ? `<div class="warnbox"><strong>Check this watch</strong>${warnings.map((t) => `<p>${esc(t)}</p>`).join("")}</div>` : ""}

      <div class="row-actions" style="margin:14px 0 6px">
        ${isSold(w) ? "" : `<button class="btn primary" id="w-sell">Mark sold</button>`}
        <button class="btn" id="w-edit">Edit</button>
        <button class="btn" id="w-again">Bought another</button>
        ${isSold(w) ? "" : `<button class="btn" id="w-towish">Move to watchlist</button>`}
        <button class="btn" id="w-comps">Market comps</button>
      </div>
      ${isSold(w) ? "" : `<div class="share-actions">
        <button class="btn" id="w-post"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16v12H4zM8 7V5h8v2"/></svg>Post kit</button>
        <button class="btn" id="w-dealers"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12l16-8-6 16-2-6z"/></svg>Send to dealers</button>
      </div>`}
      <div>
      </div>

      <div class="section">
        <div class="section-head" style="margin-bottom:8px"><h3 style="margin:0">Pre-ship check</h3>
          <button class="btn small ${isSold(w) && !lastLocked(w) ? "primary" : ""}" id="w-check">Start pre-ship check</button></div>
        ${checks.length ? `<div class="list">${checks.map((c) => checkRowHTML(w, c)).join("")}</div>`
          : `<p class="muted" style="margin:0">Before the watch ships, run the checklist and record a video of it working. Once signed off it's locked, time-stamped and kept with this watch.</p>`}
      </div>

      <div class="section">
        <h3>Documents</h3>
        <div class="doc-buttons">
          <button class="docbtn" data-doc="purchase"><strong>Purchase agreement</strong><span>When you buy${w.buyFrom ? " from " + esc(w.buyFrom) : ""}</span></button>
          <button class="docbtn" data-doc="bill"><strong>Bill of sale</strong><span>${w.invoiceNo ? "Invoice " + esc(w.invoiceNo) : "When you sell"}${w.soldTo ? " to " + esc(w.soldTo) : ""}</span></button>
          <button class="docbtn" data-doc="thanks"><strong>Thank-you letter</strong><span>${w.soldTo ? "For " + esc(w.soldTo) : "For your client"}</span></button>
          <button class="docbtn verified-btn" id="w-verified"><strong>✓ CIG Verified</strong><span>${w.verified ? "Published · " + esc(w.verified.id) : lastLocked(w) ? "Certificate + QR card for the buyer" : "Needs a signed-off pre-ship check"}</span></button>
          ${checks.length ? `<button class="docbtn" data-doc="report"><strong>Condition report</strong><span>From the ${lastLocked(w) ? "signed-off" : "draft"} pre-ship check</span></button>` : ""}
        </div>
        ${bizMissing ? `<p class="muted" style="font-size:13px;margin:8px 0 0">Add your address, phone, email and sale terms under <a href="#settings">Business</a> — they're printed on every document.</p>` : ""}
      </div>

      <div class="card section">
        <dl class="kv">
          <dt>Paid</dt><dd>${money(num(w.buyPrice))}</dd>
          ${num(w.extraCosts) ? `<dt>Extra costs</dt><dd>${money(num(w.extraCosts))}</dd>` : ""}
          <dt class="total">Cost basis</dt><dd class="total">${money(costBasis(w))}</dd>
          ${isSold(w) ? `
          <dt>Sold for</dt><dd>${money(num(w.sellPrice))}</dd>
          <dt>Fees &amp; shipping</dt><dd>−${money(num(w.sellFees))}</dd>
          <dt class="total">Net profit</dt><dd class="total">${signed(p)}${num(w.sellPrice) ? ` · ${pct(p / num(w.sellPrice))}` : ""}</dd>` : ""}
        </dl>
      </div>

      <div class="section"><h3>Details</h3>
        <dl class="kv">
          <dt>Dial</dt><dd>${esc(CAT.DIALS[spec.dial]?.label || "—")}</dd>
          <dt>Bracelet / strap</dt><dd>${esc(CAT.STRAPS[spec.strap]?.label || "—")}</dd>
          ${w.caseInfo ? `<dt>Case</dt><dd>${esc(w.caseInfo)}</dd>` : ""}
          <dt>Condition</dt><dd>${esc(w.condition || "—")}</dd>
          <dt>Box / papers</dt><dd>${esc(w.set || "—")}</dd>
          ${num(w.askPrice) ? `<dt>Asking (retail)</dt><dd>${money0(num(w.askPrice))}</dd>` : ""}
          ${num(w.dealerPrice) ? `<dt>Dealer price</dt><dd>${money0(num(w.dealerPrice))}</dd>` : ""}
          <dt>Bought</dt><dd>${fmtDate(w.buyDate) || "—"}${w.buyFrom ? " from " + esc(w.buyFrom) : ""}${w.buyPayment ? " · " + esc(w.buyPayment) : ""}</dd>
          ${isSold(w) ? `<dt>Sold</dt><dd>${fmtDate(w.sellDate)}${w.soldVia ? " via " + esc(w.soldVia) : ""}${w.soldTo ? " to " + esc(w.soldTo) : ""}${w.sellPayment ? " · " + esc(w.sellPayment) : ""}</dd>
          ${w.buyerEmail || w.buyerPhone ? `<dt>Client contact</dt><dd>${[w.buyerEmail, w.buyerPhone].filter(Boolean).map(esc).join("<br>")}</dd>` : ""}
          <dt>Days held</dt><dd>${daysBetween(w.buyDate, w.sellDate) ?? "—"}</dd>` : `<dt>Days in stock</dt><dd>${daysBetween(w.buyDate, today()) ?? "—"}</dd>`}
        </dl>
        ${w.notes ? `<p style="white-space:pre-wrap">${esc(w.notes)}</p>` : ""}
      </div>

      <div class="section"><h3>Market (sold prices)</h3>${mkHTML}</div>

      ${configListHTML(w)}

      ${pastRows ? `<div class="section"><h3>Other times you had this watch</h3>
        <div class="table-wrap"><table><thead><tr><th>Bought</th><th>Configuration</th><th>Cost</th><th>Sold</th><th>Profit</th></tr></thead><tbody>${pastRows}</tbody></table></div></div>` : ""}

      <div class="section row-actions">
        ${all.length ? `<button class="btn small" id="w-dlall">Download all photos &amp; videos</button>` : ""}
        <button class="btn danger small" id="w-del">Delete this watch</button>
      </div>
    `, (root) => {
      const viewer = $("#viewer", root);
      const show = (m) => {
        viewer.dataset.showing = m.id;
        $$("[data-media]", root).forEach((x) => x.classList.toggle("on", x.dataset.media === m.id));
        showViewer(viewer, w, m);
      };
      if (first) show(first);
      $$("[data-media]", root).forEach((b) => b.addEventListener("click", () => show(all.find((m) => m.id === b.dataset.media))));
      viewer.addEventListener("click", async (e) => {
        const dl = e.target.closest("[data-dl]"), rm = e.target.closest("[data-rm]");
        if (dl) downloadMedia(dl.dataset.dl);
        const cv = e.target.closest("[data-cover]");
        if (cv) {
          w.photoOrder = [cv.dataset.cover, ...orderedPhotos(w).map((m) => m.id).filter((x) => x !== cv.dataset.cover)];
          save(); render(); showWatch(w.id, cv.dataset.cover); toast("Cover photo set");
          return;
        }
        if (rm) {
          if (!(await ask("Remove this file from the watch?", { ok: "Remove", danger: true }))) return;
          await removeMedia(w.id, rm.dataset.rm);
          render(); showWatch(w.id);
        }
      });
      const add = async (files, hint) => {
        const before = new Set(mediaFor(w.id).map((m) => m.id));
        if (!(await addFiles(w.id, files, undefined, hint))) return;
        const added = mediaFor(w.id).filter((m) => !before.has(m.id));
        // Show a newly added photo; for videos keep the current photo on screen.
        const focus = added.find((m) => m.kind === "photo")?.id || viewer.dataset.showing || added[0]?.id;
        render(); showWatch(w.id, focus);
      };
      dropTarget = add;
      $$("[data-add]", root).forEach((inp) => inp.addEventListener("change", (e) => { const f = [...e.target.files]; e.target.value = ""; add(f, inp.dataset.add === "video" ? "video" : "photo"); }));

      $("#w-check", root).addEventListener("click", () => editCheck(w));
      $$("[data-check]", root).forEach((b) => b.addEventListener("click", () => editCheck(w, b.dataset.check)));
      $$("[data-doc]", root).forEach((b) => b.addEventListener("click", () => makeDoc(w, b.dataset.doc)));
      $("#w-verified", root)?.addEventListener("click", () => openVerified(w));
      $("#w-sell", root)?.addEventListener("click", () => editWatch(w, { sell: true }));
      $("#w-edit", root).addEventListener("click", () => editWatch(w));
      $("#w-towish", root)?.addEventListener("click", () => {
        // Saved as bought by mistake? It becomes a watchlist watch (same id keeps its photos) and leaves your stock and numbers.
        const i = db.watches.indexOf(w);
        const x = { id: w.id, created: new Date().toISOString(), title: "", brand: w.brand || "", model: w.model || "", ref: w.ref || "",
          contact: w.buyFrom || "", phone: w.sellerPhone || "", link: "", ask: w.buyPrice ?? "", target: "", followUp: "", notes: w.notes || "", photoOrder: w.photoOrder };
        db.watches.splice(i, 1);
        db.wishlist.push(x);
        save(); closeSheet(); render();
        toast("Moved to your watchlist — no longer in stock", { ms: 7000, action: { label: "Undo", fn: () => { db.wishlist.splice(db.wishlist.indexOf(x), 1); db.watches.splice(i, 0, w); save(); render(); } } });
      });
      $("#w-again", root).addEventListener("click", () => editWatch({ brand: w.brand, model: w.model, ref: w.ref, look: { ...(w.look || {}) } }));
      $("#w-comps", root).addEventListener("click", () => goMarket(w.ref || label(w)));
      $("#w-post", root)?.addEventListener("click", () => openPostKit(w));
      $("#w-dealers", root)?.addEventListener("click", () => openDealerSend(w));
      $$("[data-ref]", root).forEach((t) => t.addEventListener("click", (e) => { e.preventDefault(); goMarket(t.dataset.ref); }));
      $("#w-dlall", root)?.addEventListener("click", async () => {
        for (const m of mediaFor(w.id)) { await downloadMedia(m.id); await new Promise((r) => setTimeout(r, 400)); }
      });
      $("#w-del", root).addEventListener("click", async () => {
        const hasRecords = (w.checks || []).some((c) => c.locked);
        if (!(await ask(`Delete ${label(w)}? This cannot be undone.${hasRecords ? "\n\nThis also deletes its signed-off pre-ship checks and recordings." : ""}`, { ok: "Delete", danger: true }))) return;
        db.watches = db.watches.filter((x) => x.id !== w.id);
        save();
        for (const m of mediaFor(w.id)) await removeMedia(w.id, m.id).catch(() => {});
        media.delete(w.id);
        closeSheet(); render(); toast("Deleted");
      });
      $$("[data-open]", root).forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); showWatch(a.dataset.open); }));
    });
  }
  function goMarket(q) {
    ui.mq = q;
    closeSheet();
    if (ui.tab === "market") render();
    else location.hash = "#market";
  }

  /* ---------- Post kit (Facebook Marketplace) & Send to dealers ---------- */
  async function photoFiles(w, max) {
    const files = [];
    const tag = (w.ref || w.model || "watch").replace(/[^\w-]+/g, "");
    for (const [i, m] of orderedPhotos(w).slice(0, max).entries()) {
      try {
        const rec = await mediaDB.get(m.id);
        if (!rec?.data) continue;
        const blob = await (await fetch(rec.data)).blob();
        files.push(new File([blob], `${tag}-${i + 1}.jpg`, { type: "image/jpeg" }));
      } catch {}
    }
    return files;
  }
  const specLine = (w) => { const s = lookOf(w).spec; return [CAT.DIALS[s.dial]?.label && CAT.DIALS[s.dial].label + " dial", CAT.STRAPS[s.strap]?.label].filter(Boolean).join(" · "); };
  function listingTitle(w) {
    const full = /full set/i.test(w.set || "") ? "Full Set" : /papers/i.test(w.set || "") ? "w/ Papers" : "";
    return [w.brand, w.model, w.ref, w.year, full].filter(Boolean).join(" ").replace(/\s+/g, " ").slice(0, 99);
  }
  function listingText(w) {
    const b = biz();
    const block = (...lines) => lines.filter(Boolean).join("\n");
    return [
      [w.brand, w.model].filter(Boolean).join(" "),
      block(w.ref && `Reference: ${w.ref}`, w.year && `Year: ${w.year}`, w.caseInfo && `Case: ${w.caseInfo}`,
        specLine(w) && `Configuration: ${specLine(w)}`, w.condition && `Condition: ${w.condition}`, w.set && `Box & papers: ${w.set}`),
      w.listingNotes,
      block(num(w.askPrice) && `Price: ${money0(num(w.askPrice))}`, b.location && `Location: ${b.location}`,
        b.listingFooter || "Inspected, timed and recorded before it ships. Message me with any questions.", b.name && `— ${b.name}`),
    ].filter(Boolean).join("\n\n");
  }
  function dealerText(w) {
    const b = biz();
    const price = num(w.dealerPrice) || num(w.askPrice);
    return [
      `${[w.brand, w.model].filter(Boolean).join(" ")}${w.ref ? " " + w.ref : ""}`,
      [w.year, w.set, w.condition].filter(Boolean).join(" · "),
      specLine(w),
      w.caseInfo,
      w.listingNotes,
      price ? `Dealer price: ${money0(price)}` : "Dealer price: ask",
      b.location && `Located in ${b.location}`,
      b.name,
    ].filter(Boolean).join("\n");
  }
  async function shareFiles(files, text, title) {
    const data = { files };
    if (text) data.text = text;
    if (title) data.title = title;
    if (files.length && navigator.canShare && navigator.canShare(data)) { await navigator.share(data); return "shared"; }
    if (!files.length && text && navigator.share) { await navigator.share({ text, title }); return "shared"; }
    return "unsupported";
  }

  function openPostKit(w) {
    const photos = orderedPhotos(w);
    openSheet(`Post kit — ${label(w)}`, `
      <div class="note">For <strong>Facebook Marketplace</strong>: 1) <strong>Save photos</strong> 2) copy the text 3) in Marketplace tap <em>Create listing</em>, pick the photos and paste.</div>
      <div class="section">
        <div class="section-head" style="margin-bottom:8px"><h3 style="margin:0">Photos (${photos.length})</h3>
          ${photos.length ? `<button type="button" class="btn small primary" id="pk-save" disabled>Getting photos…</button>` : ""}</div>
        ${photos.length ? `<div class="pk-strip">${photos.slice(0, 10).map((m, i) => `<div class="pk-thumb"><img src="${m.thumb}" alt=""><span>${i + 1}</span></div>`).join("")}</div>
          <p class="muted" style="font-size:12px;margin:6px 0 0">In the order shown. To change the first photo, open a photo on the watch and tap <em>Make cover</em>.</p>`
          : `<p class="muted" style="margin:0">No photos yet — add some on the watch first.</p>`}
      </div>
      <form class="form section" id="pk-form" novalidate autocomplete="off">
        <label>Title<input name="title" value="${esc(listingTitle(w))}"></label>
        <div class="row-actions"><button type="button" class="btn small" data-copy="title">Copy title</button></div>
        <label>Price<input name="price" inputmode="decimal" value="${esc(num(w.askPrice) || "")}" placeholder="asking price"></label>
        <div class="row-actions"><button type="button" class="btn small" data-copy="price">Copy price</button></div>
        <label>Description<textarea name="desc" rows="12">${esc(listingText(w))}</textarea></label>
        <div class="row-actions"><button type="button" class="btn small primary" data-copy="desc">Copy description</button></div>
      </form>
    `, async (root) => {
      const f = $("#pk-form", root);
      let edited = false;
      f.desc.addEventListener("input", () => { edited = true; });
      f.price.addEventListener("change", () => {
        w.askPrice = f.price.value.trim() === "" ? "" : num(f.price.value);
        save();
        if (!edited) f.desc.value = listingText(w);
      });
      $$("[data-copy]", root).forEach((btn) => btn.addEventListener("click", async () => {
        const k = btn.dataset.copy;
        const val = k === "price" ? String(num(f.price.value) || "") : f[k].value;
        try { await navigator.clipboard.writeText(val); toast(`${btn.textContent.replace("Copy ", "").replace(/^./, (c) => c.toUpperCase())} copied`); }
        catch { f[k].select?.(); toast("Select the text and copy it"); }
      }));
      const saveBtn = $("#pk-save", root);
      if (!saveBtn) return;
      const files = await photoFiles(w, 10); // prepared ahead so the tap can open the Share menu straight away
      if (!root.isConnected) return;
      saveBtn.disabled = false;
      saveBtn.textContent = `Save ${files.length} photo${files.length === 1 ? "" : "s"}`;
      saveBtn.addEventListener("click", async () => {
        try {
          const r = await shareFiles(files);
          if (r === "unsupported") { for (const file of files) { saveBlob(file, file.name); await new Promise((res) => setTimeout(res, 300)); } toast("Photos downloaded"); }
        } catch (e) { if (e?.name !== "AbortError") toast("Couldn't open the Share menu."); }
      });
    });
  }

  function openDealerSend(w) {
    const photos = orderedPhotos(w);
    openSheet(`Send to dealers — ${label(w)}`, `
      <div class="note"><strong>Tip:</strong> make a <strong>WhatsApp broadcast list</strong> (or a group) of your dealers — then one send reaches all of them.</div>
      <form class="form section" id="dl-form" novalidate autocomplete="off">
        <label>Dealer price<input name="price" inputmode="decimal" value="${esc(num(w.dealerPrice) || "")}" placeholder="${num(w.askPrice) ? "retail " + esc(money0(num(w.askPrice))) : "dealer price"}"></label>
        <label>Message<textarea name="msg" rows="8">${esc(dealerText(w))}</textarea></label>
        ${photos.length ? `<label class="check"><input type="checkbox" name="withPhotos" checked> Include ${Math.min(photos.length, 6)} photo${Math.min(photos.length, 6) === 1 ? "" : "s"}</label>` : `<p class="muted" style="margin:0;font-size:13px">No photos yet — the message will go without photos.</p>`}
        <div class="row-actions">
          <button type="button" class="btn primary" id="dl-send" ${photos.length ? "disabled" : ""}>${photos.length ? "Getting photos…" : "Send"}</button>
          <button type="button" class="btn" id="dl-copy">Copy message</button>
        </div>
        <p class="muted" style="font-size:12px;margin:0">If an app drops the text when you send photos, tap <em>Copy message</em> and paste it in.</p>
      </form>
    `, async (root) => {
      const f = $("#dl-form", root);
      let edited = false;
      f.msg.addEventListener("input", () => { edited = true; });
      f.price.addEventListener("change", () => {
        w.dealerPrice = f.price.value.trim() === "" ? "" : num(f.price.value);
        save();
        if (!edited) f.msg.value = dealerText(w);
      });
      $("#dl-copy", root).addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(f.msg.value); toast("Message copied"); } catch { f.msg.select(); toast("Select the text and copy it"); }
      });
      const send = $("#dl-send", root);
      const files = photos.length ? await photoFiles(w, 6) : [];
      if (!root.isConnected) return;
      send.disabled = false;
      send.textContent = "Send";
      send.addEventListener("click", async () => {
        try {
          const useFiles = f.withPhotos?.checked ? files : [];
          const r = await shareFiles(useFiles, f.msg.value);
          if (r === "unsupported") { await navigator.clipboard.writeText(f.msg.value).catch(() => {}); toast("Message copied — this device can't share photos from the app"); }
        } catch (e) { if (e?.name !== "AbortError") toast("Couldn't open the Share menu."); }
      });
    });
  }

  /* ---------- CIG Verified: a public certificate page + QR card for the buyer ---------- */
  const verifiedLink = (id) => new URL(`verified.html?id=${encodeURIComponent(id)}`, location.href).href;
  function newCertId() {
    const al = "ABCDEFGHJKMNPQRSTUVWXYZ23456789", r = crypto.getRandomValues(new Uint8Array(6));
    return `CIG-${new Date().getFullYear()}-${[...r].map((x) => al[x % al.length]).join("")}`;
  }
  async function publicPhoto(id) {
    const rec = await mediaDB.get(id);
    if (!rec?.data) return null;
    return shrink(await (await fetch(rec.data)).blob(), 1400, 0.85);
  }
  function verifiedRecord(w, ck, id) {
    const s = lookOf(w).spec, b = biz();
    const groups = CHECK_GROUPS.map((g) => ({ title: g.title, items: g.items.map(([k, t]) => ({ label: t, value: ck.items?.[k] })).filter((it) => it.value === "pass" || it.value === "fail") })).filter((g) => g.items.length);
    const all = groups.flatMap((g) => g.items);
    return {
      v: 1, id, published: new Date().toISOString(),
      watch: {
        brand: w.brand || "", model: w.model || "", ref: w.ref || "", year: w.year || "", caseInfo: w.caseInfo || "",
        dial: CAT.DIALS[s.dial]?.label || "", strap: CAT.STRAPS[s.strap]?.label || "", condition: w.condition || "", set: w.set || "",
        serialMasked: w.serial ? "••••" + String(w.serial).slice(-4) : "",
      },
      check: { verifiedAt: ck.completedAt, carrier: ck.carrier || "", rate: ck.rate || "", amplitude: ck.amplitude || "", beatError: ck.beatError || "", groups, passed: all.filter((i) => i.value === "pass").length, total: all.length },
      business: { name: b.name || "CIG Timepieces", phone: b.phone || "", email: b.email || "", website: b.website || "", location: b.location || "" },
    };
  }

  function openVerified(w) {
    const ck = lastLocked(w);
    const photos = orderedPhotos(w);
    if (!ck) {
      openSheet("CIG Verified", `<div class="note">CIG Verified shows the results of a <strong>signed-off pre-ship check</strong>. Run the pre-ship check on this watch and tap <em>Sign off &amp; lock</em>, then come back here.</div>
        <div class="row-actions" style="margin-top:12px"><button type="button" class="btn primary" id="v-check">Start pre-ship check</button></div>`,
        (root) => $("#v-check", root).addEventListener("click", () => editCheck(w)));
      return;
    }
    if (!liveOn()) {
      openSheet("CIG Verified", `<div class="note">CIG Verified publishes through your private helper. Connect it under <a href="#settings">Business → Live market data</a> first.</div>`);
      return;
    }
    const v = w.verified || {};
    const chosen = new Set(v.photoIds || photos.filter((m) => !m.checkId).slice(0, 8).map((m) => m.id));
    let tg = v.tgId && photos.some((m) => m.id === v.tgId) ? v.tgId : null; // only what you picked, never a guess
    if (tg) chosen.delete(tg);
    openSheet(`CIG Verified — ${label(w)}`, `
      ${v.id ? `<div class="okbox"><strong>Published.</strong> Certificate ${esc(v.id)} · updated ${esc(fmtWhen(v.publishedAt))}</div>
        <div class="v-link"><input readonly value="${esc(verifiedLink(v.id))}" aria-label="Certificate link"></div>
        <div class="row-actions" style="margin:8px 0 4px">
          <button type="button" class="btn small" id="v-open">Open page</button>
          <button type="button" class="btn small" id="v-copy">Copy link</button>
          <button type="button" class="btn small primary" id="v-card">QR card (PDF)</button>
        </div>`
        : `<p class="muted" style="margin-top:0">Publish a certificate page for the buyer, with the photos you choose, the inspection results and your timegrapher reading. Then print the QR card for the box.</p>`}
      <div class="section">
        <h3>1. Photos of the watch</h3>
        ${photos.length ? `<p class="muted" style="font-size:12px;margin:0 0 8px">Tap to include or leave out (up to 8). <span id="v-count"></span></p>
          <div class="v-grid">${photos.map((m) => `<div class="v-tile" data-pid="${m.id}"><img src="${m.thumb}" alt=""><span class="v-mark"></span></div>`).join("")}</div>`
          : `<p class="muted">Add photos of the watch (and of the timegrapher) first.</p>`}
      </div>
      ${photos.length ? `<div class="section">
        <h3>2. Timegrapher photo</h3>
        <p class="muted" style="font-size:12px;margin:0 0 8px">Tap the one photo of your timegrapher reading. It's shown next to the timing numbers.</p>
        <div class="v-tgrow">
          <button type="button" class="v-tgpick v-none" data-tgpick="">None</button>
          ${photos.map((m) => `<button type="button" class="v-tgpick" data-tgpick="${m.id}"><img src="${m.thumb}" alt=""><span class="v-mark">⏱</span></button>`).join("")}
        </div>
      </div>` : ""}
      <div class="section"><h3>What the buyer sees</h3>
        <p class="muted" style="margin:0;font-size:13px">Brand, model, reference, year, case, dial and bracelet, condition, box &amp; papers, the serial's last 4 characters only, the checks that passed, your timing numbers, the sign-off date and carrier, and your contact details from Business. <strong>Never</strong>: prices, costs, the buyer's name, tracking numbers or notes.</p></div>
      <div class="row-actions section">
        <button type="button" class="btn primary" id="v-publish">${v.id ? "Update certificate" : "Publish certificate"}</button>
        ${v.id ? `<button type="button" class="btn danger" id="v-remove">Remove</button>` : ""}
      </div>
    `, (root) => {
      const paint = () => {
        $$(".v-tile", root).forEach((t) => {
          const id = t.dataset.pid;
          t.classList.toggle("on", chosen.has(id));
          t.classList.toggle("is-tg", tg === id);
          $(".v-mark", t).textContent = chosen.has(id) ? "✓" : "";
        });
        $$("[data-tgpick]", root).forEach((b) => b.setAttribute("aria-pressed", (b.dataset.tgpick || null) === tg));
        const n = $("#v-count", root);
        if (n) n.textContent = `${chosen.size} selected.`;
      };
      paint();
      $$(".v-tile", root).forEach((t) => t.addEventListener("click", () => {
        const id = t.dataset.pid;
        if (chosen.has(id)) chosen.delete(id);
        else if (chosen.size >= 8) toast("Up to 8 photos.");
        else { chosen.add(id); if (tg === id) tg = null; }
        paint();
      }));
      $$("[data-tgpick]", root).forEach((b) => b.addEventListener("click", () => {
        tg = b.dataset.tgpick || null;
        if (tg) chosen.delete(tg); // the timegrapher photo is shown on its own, not twice
        paint();
      }));
      $("#v-copy", root)?.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(verifiedLink(v.id)); toast("Link copied"); } catch { toast("Select the link and copy it"); }
      });
      $("#v-card", root)?.addEventListener("click", () => verifiedCard(w, v.id));
      $("#v-open", root)?.addEventListener("click", () => openPageView("What the buyer sees", verifiedLink(v.id)));
      $("#v-publish", root).addEventListener("click", async () => {
        const id = v.id || newCertId();
        busy("Publishing certificate…");
        try {
          const rec = verifiedRecord(w, ck, id);
          const ids = photos.map((m) => m.id).filter((x) => chosen.has(x)).slice(0, 8);
          rec.photos = (await Promise.all(ids.map(publicPhoto))).filter(Boolean);
          rec.timegrapher = tg ? await publicPhoto(tg) : null;
          const base = db.settings.helperUrl.replace(/\/+$/, "");
          const res = await withTimeout(fetch(`${base}/verified/${id}`, { method: "PUT", headers: { "X-Access-Code": db.settings.helperCode, "Content-Type": "application/json" }, body: JSON.stringify(rec) }), 60000, null);
          if (!res) throw new Error("the helper didn't answer in time");
          const out = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(out.error || `helper error ${res.status}`);
          w.verified = { id, publishedAt: rec.published, photoIds: ids, tgId: tg };
          save(); busy(null); render();
          toast(v.id ? "Certificate updated" : "Certificate published");
          openVerified(w);
        } catch (e) { busy(null); toast(`Couldn't publish: ${e.message}`); }
      });
      $("#v-remove", root)?.addEventListener("click", async () => {
        if (!(await ask(`Remove certificate ${v.id}? Its link and QR code will stop working.`, { ok: "Remove", danger: true }))) return;
        try {
          const base = db.settings.helperUrl.replace(/\/+$/, "");
          const res = await fetch(`${base}/verified/${v.id}`, { method: "DELETE", headers: { "X-Access-Code": db.settings.helperCode } });
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `helper error ${res.status}`);
          delete w.verified; save(); render(); toast("Certificate removed"); openVerified(w);
        } catch (e) { toast(`Couldn't remove: ${e.message}`); }
      });
    });
  }

  /* Printable QR card (3.5 × 2 in, business-card size) as a PDF. */
  async function verifiedCard(w, id) {
    busy("Making QR card…");
    try {
      const { JsPDF } = await pdfTools();
      if (!window.qrcode) await loadScript("vendor/qrcode.js");
      const logo = await blobToDataURL(await (await fetch("logo-silver.png")).blob());
      const pdf = new JsPDF({ unit: "pt", format: [252, 144], orientation: "landscape" });
      pdf.setFillColor(11, 11, 12); pdf.rect(0, 0, 252, 144, "F");
      pdf.setDrawColor(70, 72, 76); pdf.setLineWidth(0.6); pdf.roundedRect(7, 7, 238, 130, 6, 6, "S");
      pdf.addImage(logo, "PNG", 16, 18, 86, 54);
      pdf.setTextColor(226, 229, 233); pdf.setFont("helvetica", "bold"); pdf.setFontSize(7.5);
      pdf.text("✓  C I G   V E R I F I E D".replace("✓  ", ""), 16, 86);
      pdf.setFont("times", "bold"); pdf.setFontSize(9.5); pdf.setTextColor(255, 255, 255);
      pdf.text(["Inspected, tested & recorded", "before it left our hands."], 16, 99);
      pdf.setFont("helvetica", "normal"); pdf.setFontSize(6); pdf.setTextColor(160, 165, 172);
      pdf.text(["Scan to see this watch's inspection", "record and timegrapher reading."], 16, 121);
      // QR code, drawn as crisp squares
      const q = window.qrcode(0, "M"); q.addData(verifiedLink(id)); q.make();
      const n = q.getModuleCount(), box = 92, x0 = 145, y0 = 18, cell = (box - 8) / n;
      pdf.setFillColor(255, 255, 255); pdf.roundedRect(x0, y0, box, box + 14, 5, 5, "F");
      pdf.setFillColor(17, 18, 20);
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) pdf.rect(x0 + 4 + c * cell, y0 + 4 + r * cell, cell + 0.05, cell + 0.05, "F");
      pdf.setTextColor(17, 18, 20); pdf.setFont("helvetica", "bold"); pdf.setFontSize(6.5);
      pdf.text(id, x0 + box / 2, y0 + box + 7, { align: "center" });
      busy(null);
      await sharePdfBlob(pdf.output("blob"), `CIG Verified card - ${id}.pdf`, `CIG Verified card ${id}`);
    } catch (e) { busy(null); toast(`Couldn't make the card: ${e.message}`); }
  }

  /* ---------- Pre-ship check ---------- */

  const CHECK_GROUPS = [
    { title: "Identity", items: [["serial", "Serial number matches case and papers"], ["ref", "Reference matches the papers"], ["config", "Dial and bracelet/strap match the papers"]] },
    { title: "Function", items: [["running", "Running and keeping time"], ["winding", "Winds smoothly by the crown"], ["setting", "Time-setting works, hands aligned"], ["date", "Date changes correctly"], ["chrono", "Chronograph starts, stops and resets"], ["bezel", "Bezel turns and clicks properly"], ["crown", "Crown screws down / seals"], ["wr", "Water-resistance tested"]] },
    { title: "Condition", items: [["crystal", "Crystal free of chips and cracks"], ["case", "Case and bracelet condition as described"], ["clasp", "Clasp closes and locks securely"], ["links", "Bracelet links / straps included as listed"]] },
    { title: "Packing & shipping", items: [["accessories", "Box, papers, tags and accessories included as listed"], ["filmed", "Watch photographed & timed before packing"], ["packed", "Packed securely"], ["insured", "Shipped insured, signature required"]] },
  ];
  const ALL_ITEMS = CHECK_GROUPS.flatMap((g) => g.items.map(([k]) => k));
  const checkStats = (w, c) => {
    const vals = ALL_ITEMS.map((k) => c.items?.[k]);
    const files = mediaFor(w.id).filter((m) => m.checkId === c.id);
    return { pass: vals.filter((v) => v === "pass").length, fail: vals.filter((v) => v === "fail").length, open: vals.filter((v) => !v).length, videos: files.filter((m) => m.kind === "video").length, photos: files.filter((m) => m.kind === "photo").length };
  };
  function checkRowHTML(w, c) {
    const s = checkStats(w, c);
    return `<button class="item check-row" type="button" data-check="${c.id}">
      <div class="thumb">${c.locked ? `<div class="ph ph-sm ok"><span>✓</span></div>` : `<div class="ph ph-sm"><span>…</span></div>`}</div>
      <div class="item-main"><div class="title">${c.locked ? "Signed off " + esc(fmtWhen(c.completedAt)) : "Draft — started " + esc(fmtWhen(c.created))}</div>
        <div class="meta">${s.pass} passed${s.fail ? ` · <span class="neg">${s.fail} failed</span>` : ""}${s.open ? ` · ${s.open} not checked` : ""} · ${s.videos} video${s.videos === 1 ? "" : "s"}, ${s.photos} photo${s.photos === 1 ? "" : "s"}</div>
        ${c.tracking ? `<div class="meta">${esc(c.carrier || "")} ${esc(c.tracking)}</div>` : ""}</div>
      <div class="right">${c.locked ? `<span class="badge ok">Locked</span>` : `<span class="badge">Draft</span>`}</div>
    </button>`;
  }

  function editCheck(w, checkId) {
    w.checks ||= [];
    let c = w.checks.find((x) => x.id === checkId);
    let isNew = false;
    if (!c) {
      const entry = lookOf(w).entry;
      c = { id: uid(), created: new Date().toISOString(), items: {}, by: db.business?.signer || "", locked: false };
      if (entry && !entry.base.chrono) c.items.chrono = "na";
      if (entry && !entry.base.date) c.items.date = "na";
      w.checks.push(c);
      save();
      isNew = true;
    }
    const ro = c.locked;
    const filesOf = () => mediaFor(w.id).filter((m) => m.checkId === c.id);
    const seg = (k, v) => `<div class="tri" role="group" aria-label="Result">${[["pass", "✓ Pass"], ["fail", "✗ Fail"], ["na", "N/A"]].map(([val, t]) => `<button type="button" class="tri-${val}" data-item="${k}" data-val="${val}" aria-pressed="${v === val}" ${ro ? "disabled" : ""}>${t}</button>`).join("")}</div>`;

    openSheet(`Pre-ship check — ${label(w)}`, `
      ${ro ? `<div class="okbox"><strong>Signed off ${esc(fmtWhen(c.completedAt))}${c.by ? " by " + esc(c.by) : ""}.</strong> This record is locked and can't be changed — it's your proof of how the watch left your hands.</div>`
        : `<p class="muted" style="margin-top:0">Go through each point, record a video of the watch running (dial, crown, functions, serial), then sign off. Signing off locks the record with a time stamp.</p>`}

      <div class="section" style="margin-top:12px">
        <div class="section-head" style="margin-bottom:8px"><h3 style="margin:0">Videos &amp; photos</h3>
          ${ro ? "" : `<div class="row-actions">
            <label class="btn small primary"><svg viewBox="0 0 24 24"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/></svg>Add video<input type="file" accept="video/*" multiple hidden data-cadd></label>
            <label class="btn small">${cameraIcon}Add photo<input type="file" accept="image/*" multiple hidden data-cadd></label></div>`}
        </div>
        <div class="check-media" id="check-media"></div>
        ${ro ? "" : `<div class="drop-zone">Or drop / paste files here</div>`}
      </div>

      ${CHECK_GROUPS.map((g) => `<div class="section"><div class="section-head" style="margin-bottom:6px"><h3 style="margin:0">${esc(g.title)}</h3>${ro ? "" : `<button type="button" class="linkbtn" data-allpass="${esc(g.title)}">Mark unchecked as pass</button>`}</div>
        <div class="check-list">${g.items.map(([k, t]) => `<div class="check-item"><span>${esc(t)}</span>${seg(k, c.items[k])}</div>`).join("")}</div></div>`).join("")}

      <form id="check-form" class="form section" autocomplete="off" novalidate>
        <fieldset ${ro ? "disabled" : ""}>
          <legend>Timing (timegrapher)</legend>
          <div class="grid3">
            <label>Rate (s/day)
              <div class="rate-row">
                <div class="sign-toggle" role="group" aria-label="Fast or slow">
                  <button type="button" data-sign="+" aria-pressed="${!/^[-−]/.test(c.rate || "")}" title="Fast">+</button>
                  <button type="button" data-sign="-" aria-pressed="${/^[-−]/.test(c.rate || "")}" title="Slow">−</button>
                </div>
                <input name="rateNum" inputmode="decimal" value="${esc(String(c.rate || "").replace(/^[+\-−]\s*/, ""))}" placeholder="2" aria-label="Seconds per day">
              </div>
              <input type="hidden" name="rate" value="${esc(c.rate)}">
            </label>
            <label>Amplitude (°)<input name="amplitude" inputmode="decimal" value="${esc(c.amplitude)}" placeholder="280"></label>
            <label>Beat error (ms)<input name="beatError" inputmode="decimal" value="${esc(c.beatError)}" placeholder="0.2"></label>
          </div>
        </fieldset>
        <fieldset ${ro ? "disabled" : ""}>
          <legend>Shipping</legend>
          <div class="grid2">
            <label>Carrier<input name="carrier" list="dl-carrier" value="${esc(c.carrier)}"></label>
            <label>Tracking number<input name="tracking" value="${esc(c.tracking)}"></label>
          </div>
          <div class="grid2">
            <label>Insured for<input name="insured" value="${esc(c.insured)}" placeholder="${esc(w.sellPrice ? money0(num(w.sellPrice)) : "")}"></label>
            <label>Inspected by<input name="by" value="${esc(c.by)}"></label>
          </div>
          <label>Notes<textarea name="notes" placeholder="Anything worth remembering — small marks, how it was packed, who picked it up…">${esc(c.notes)}</textarea></label>
          <datalist id="dl-carrier"><option value="FedEx"><option value="UPS"><option value="USPS"><option value="DHL"><option value="Hand delivered"><option value="Picked up in person"></datalist>
        </fieldset>
        <div class="actions">
          ${ro ? `<button type="button" class="btn" id="c-report">Condition report</button><button type="button" class="btn primary" data-close>Done</button>`
            : `<button type="button" class="btn danger" id="c-discard">Delete draft</button><button type="button" class="btn" id="c-save">Save draft</button><button type="button" class="btn primary" id="c-lock">Sign off &amp; lock</button>`}
        </div>
      </form>
    `, (root) => {
      const f = $("#check-form", root);
      const drawMedia = () => {
        const list = filesOf();
        $("#check-media", root).innerHTML = list.length
          ? list.map((m) => `<div class="cm"><button type="button" class="hero-thumb ${m.kind}" data-open-media="${m.id}">${m.kind === "video" ? `${m.thumb ? `<img src="${m.thumb}" alt="">` : ""}<span class="play">▶</span>${m.duration ? `<span class="dur">${fmtDur(m.duration)}</span>` : ""}` : `<img src="${m.thumb}" alt="">`}</button><span>${esc(fmtWhen(m.created))}<br>${fmtSize(m.size)}</span></div>`).join("")
          : `<p class="muted" style="margin:0">No recordings yet.</p>`;
        $$("[data-open-media]", root).forEach((b) => b.addEventListener("click", () => { collect(); save(); showWatch(w.id, b.dataset.openMedia); }));
      };
      drawMedia();
      /* Rate: a + / − switch next to the number (the iPhone number keypad has no minus key). */
      let sign = /^[-−]/.test(c.rate || "") ? "-" : "+";
      const syncRate = () => {
        let v = f.rateNum.value.trim();
        if (/^[-−]/.test(v)) { sign = "-"; v = v.replace(/^[-−]\s*/, ""); f.rateNum.value = v; }
        if (/^\+/.test(v)) { sign = "+"; v = v.replace(/^\+\s*/, ""); f.rateNum.value = v; }
        const n = v.replace(/[^\d.]/g, "");
        f.rate.value = n === "" ? "" : (Number(n) === 0 ? "0" : sign + n);
        $$("[data-sign]", f).forEach((b) => b.setAttribute("aria-pressed", b.dataset.sign === sign));
      };
      if (!ro) {
        f.rateNum.addEventListener("input", syncRate);
        $$("[data-sign]", f).forEach((b) => b.addEventListener("click", () => { sign = b.dataset.sign; syncRate(); }));
      }
      const collect = () => {
        if (ro) return;
        syncRate();
        Object.assign(c, Object.fromEntries([...new FormData(f)].filter(([k]) => k !== "rateNum").map(([k, v]) => [k, String(v).trim()])));
        c.updated = new Date().toISOString();
      };
      if (!ro) {
        const add = async (files, hint) => {
          collect(); save();
          if (await addFiles(w.id, files, { checkId: c.id }, hint)) {
            if (filesOf().some((m) => m.kind === "video") && !c.items.filmed) { c.items.filmed = "pass"; save(); $$('[data-item="filmed"]', root).forEach((b) => b.setAttribute("aria-pressed", b.dataset.val === "pass")); }
            drawMedia(); render();
          }
        };
        dropTarget = add;
        $$("[data-cadd]", root).forEach((inp) => inp.addEventListener("change", (e) => { const fl = [...e.target.files]; e.target.value = ""; add(fl, inp.accept.startsWith("video") ? "video" : "photo"); }));
        $$("[data-item]", root).forEach((b) => b.addEventListener("click", () => {
          const k = b.dataset.item;
          c.items[k] = c.items[k] === b.dataset.val ? undefined : b.dataset.val;
          $$(`[data-item="${k}"]`, root).forEach((x) => x.setAttribute("aria-pressed", x.dataset.val === c.items[k]));
          save();
        }));
        $$("[data-allpass]", root).forEach((b) => b.addEventListener("click", () => {
          const g = CHECK_GROUPS.find((x) => x.title === b.dataset.allpass);
          g.items.forEach(([k]) => { if (!c.items[k]) c.items[k] = "pass"; });
          $$("[data-item]", root).forEach((x) => x.setAttribute("aria-pressed", x.dataset.val === c.items[x.dataset.item]));
          save();
        }));
        $("#c-save", root).addEventListener("click", () => { collect(); save(); render(); toast("Draft saved"); showWatch(w.id); });
        $("#c-discard", root).addEventListener("click", async () => {
          if (!(await ask("Delete this draft check and its recordings?", { ok: "Delete", danger: true }))) return;
          for (const m of filesOf()) await removeMedia(w.id, m.id).catch(() => {});
          w.checks = w.checks.filter((x) => x.id !== c.id);
          save(); render(); showWatch(w.id);
        });
        $("#c-lock", root).addEventListener("click", () => {
          collect();
          c.locked = true;
          c.completedAt = new Date().toISOString();
          save(); render();
          showWatch(w.id);
          toast("Signed off & locked", { action: { label: "Undo", fn: () => { c.locked = false; delete c.completedAt; save(); render(); editCheck(w, c.id); } } });
        });
        // Closing an untouched new draft shouldn't leave clutter behind.
        sheet.addEventListener("sheetclosed", () => {
          if (c.locked || !w.checks.includes(c)) return;
          const touched = filesOf().length || Object.values(c.items).some((v) => v && v !== "na") || ["rate", "amplitude", "beatError", "carrier", "tracking", "insured", "notes"].some((k) => c[k]);
          if (isNew && !touched) { w.checks = w.checks.filter((x) => x.id !== c.id); save(); render(); }
          else { collect(); save(); }
        }, { once: true });
      } else {
        $("#c-report", root).addEventListener("click", () => makeDoc(w, "report", c.id));
      }
    });
  }

  /* ---------- Documents ---------- */

  function docContext(w, checkId) {
    const spec = lookOf(w).spec;
    const ck = (w.checks || []).find((c) => c.id === checkId) || lastLocked(w) || (w.checks || []).slice(-1)[0];
    const files = ck ? mediaFor(w.id).filter((m) => m.checkId === ck.id) : [];
    return {
      biz: { ...biz(), logo: db.business?.logo || abs("logo-ink.png") },
      w,
      cfg: { dial: CAT.DIALS[spec.dial]?.label, strap: CAT.STRAPS[spec.strap]?.label },
      money: (v) => (v === "" || v == null ? "" : money(num(v))),
      fmtDate,
      today: fmtDate(today()),
      check: ck && {
        when: fmtWhen(ck.completedAt || ck.created), locked: !!ck.locked, by: ck.by, notes: ck.notes,
        rate: ck.rate, amplitude: ck.amplitude, beatError: ck.beatError, carrier: ck.carrier, tracking: ck.tracking, insured: ck.insured,
        videos: files.filter((m) => m.kind === "video").length,
        groups: CHECK_GROUPS.map((g) => ({ title: g.title, items: g.items.map(([k, t]) => ({ label: t, value: ck.items?.[k] })) })),
        media: files.map((m) => ({ kind: m.kind, when: fmtWhen(m.created), size: fmtSize(m.size) })),
        shots: files.filter((m) => m.thumb).slice(0, 8).map((m) => m.thumb),
      },
    };
  }
  function makeDoc(w, kind, checkId) {
    const c = docContext(w, checkId);
    if (kind === "report" && !c.check) { toast("Start a pre-ship check first."); return; }
    if (kind === "bill" && !w.invoiceNo) {
      w.invoiceNo = `${(w.sellDate || today()).slice(0, 4)}-${db.settings.nextInvoice || 1001}`;
      db.settings.nextInvoice = (db.settings.nextInvoice || 1001) + 1;
      save();
    }
    c.docNo = kind === "bill" ? w.invoiceNo : "PA-" + w.id.slice(-6).toUpperCase();
    // The bill of sale only mentions a check that was actually signed off.
    if (kind === "bill" && c.check && !c.check.locked) c.check = null;
    const html = kind === "purchase" ? DOCS.purchaseAgreement(c) : kind === "bill" ? DOCS.billOfSale(c) : kind === "thanks" ? DOCS.thankYou(c) : DOCS.conditionReport(c);
    const titles = { purchase: "Purchase agreement", bill: "Bill of sale", thanks: "Thank-you letter", report: "Condition report" };
    const t = titles[kind] || "Document";
    const fileTitle = [t, kind === "bill" ? w.invoiceNo : "", label(w), w.ref, kind === "thanks" ? w.soldTo : ""].filter(Boolean).join(" - ");
    openDocView(t, html, fileTitle);
  }

  /* ---------- PDF: built on the phone, then shared (Save to Files, Print, Mail, AirDrop…) ---------- */
  // iPhone home-screen apps can't open the print screen, so the app makes the PDF file itself.
  let pdfLibs;
  const loadScript = (src) => new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = src; s.onload = res; s.onerror = () => rej(new Error("couldn't load the PDF maker"));
    document.head.appendChild(s);
  });
  function pdfTools() {
    pdfLibs ||= Promise.all([loadScript("vendor/html2canvas.min.js"), loadScript("vendor/jspdf.umd.min.js")])
      .then(() => ({ h2c: window.html2canvas, JsPDF: window.jspdf.jsPDF }))
      .catch((e) => { pdfLibs = null; throw e; });
    return pdfLibs;
  }
  async function docToPdf(frame) {
    const { h2c, JsPDF } = await pdfTools();
    const W = 720, PAGE_H = 960; // a letter page's printable area (7.5 × 10 in) at 96 px per inch
    // Lay the document out at letter width in a hidden frame, including any edits made on screen.
    const html = "<!doctype html>" + frame.contentDocument.documentElement.outerHTML.replace("</head>",
      `<style>html,body{background:#fff!important;margin:0!important}.bar{display:none!important}.page{margin:0!important;padding:0!important;box-shadow:none!important;max-width:none!important;width:${W}px!important}</style></head>`);
    const off = document.createElement("iframe");
    off.setAttribute("aria-hidden", "true");
    off.style.cssText = `position:fixed;left:-20000px;top:0;width:${W}px;height:${PAGE_H}px;border:0`;
    document.body.appendChild(off);
    try {
      await new Promise((res) => { off.onload = res; off.srcdoc = html; });
      const doc = off.contentDocument;
      await Promise.all([...doc.images].map((i) => (i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))));
      try { await doc.fonts?.ready; } catch {}
      const page = doc.querySelector(".page");
      page.removeAttribute("contenteditable");
      const total = page.scrollHeight;
      // Break pages between rows/paragraphs rather than through the middle of a line.
      const top0 = page.getBoundingClientRect().top;
      const cands = [...page.querySelectorAll("tr, p, li, h1, h2, .head, .meta, .parties, .total, .sigs, .shots, .foot, table")]
        .map((e) => Math.round(e.getBoundingClientRect().bottom - top0)).filter((y) => y > 0).sort((x, y) => x - y);
      const breaks = [0];
      for (let start = 0; total - start > PAGE_H;) {
        let cut = 0;
        for (const y of cands) if (y > start + 240 && y <= start + PAGE_H) cut = y;
        start = cut || start + PAGE_H;
        breaks.push(start);
      }
      breaks.push(total);
      const canvas = await h2c(page, { scale: 2, backgroundColor: "#ffffff", useCORS: true, logging: false });
      const k = canvas.height / total;
      const pdf = new JsPDF({ unit: "pt", format: "letter" }); // 612 × 792 pt
      const M = 36, CW = 540, pt = CW / W;
      for (let i = 0; i < breaks.length - 1; i++) {
        const y0 = breaks[i], y1 = breaks[i + 1];
        const slice = document.createElement("canvas");
        slice.width = canvas.width;
        slice.height = Math.max(1, Math.round((y1 - y0) * k));
        slice.getContext("2d").drawImage(canvas, 0, Math.round(y0 * k), canvas.width, slice.height, 0, 0, canvas.width, slice.height);
        if (i) pdf.addPage();
        pdf.addImage(slice.toDataURL("image/jpeg", 0.92), "JPEG", M, M, CW, (y1 - y0) * pt);
      }
      return pdf.output("blob");
    } finally { off.remove(); }
  }
  async function savePdf(frame, title) {
    const name = `${title}.pdf`.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim();
    busy("Making PDF…");
    let blob;
    try { blob = await docToPdf(frame); }
    catch (e) { busy(null); toast(`Couldn't make the PDF: ${e.message}`); return; }
    busy(null);
    await sharePdfBlob(blob, name, title);
  }
  async function sharePdfBlob(blob, name, title) {
    const file = new File([blob], name, { type: "application/pdf" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      // A fresh tap is needed before the phone's Share menu can open.
      const go = await ask(`PDF ready: ${name}`, { buttons: [{ label: "Cancel", value: false }, { label: "Share / Save", value: true, kind: "primary" }] });
      if (!go) return;
      try { await navigator.share({ files: [file], title }); }
      catch (e) { if (e?.name !== "AbortError") { saveBlob(blob, name); toast("PDF downloaded"); } }
    } else {
      saveBlob(blob, name);
      toast("PDF downloaded");
    }
  }

  /* Full-screen document viewer inside the app, always with a Back button (home-screen apps have no browser buttons). */
  let docHistory = false;
  function openDocView(title, html, fileTitle) {
    const dlg = $("#docview");
    // The document's own toolbar is replaced by the viewer's bar.
    const page = html.replace("</head>", "<style>.bar{display:none!important}</style></head>");
    dlg.innerHTML = `
      <div class="docview-bar">
        <button type="button" class="docview-back" id="doc-back" aria-label="Back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg><span>Back</span></button>
        <div class="docview-title">${esc(title)}</div>
        <button type="button" class="btn small primary" id="doc-pdf">Save / Share PDF</button>
      </div>
      <div class="docview-hint">Tap any text to edit it, then Save / Share PDF to save it to Files, print, or send it.</div>
      <iframe class="docview-frame" id="doc-frame" title="${esc(title)}"></iframe>`;
    const frame = $("#doc-frame", dlg);
    frame.srcdoc = page;
    $("#doc-back", dlg).addEventListener("click", closeDocView);
    $("#doc-pdf", dlg).addEventListener("click", () => savePdf(frame, fileTitle || title));
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); closeDocView(); }, { once: true });
    if (!dlg.open) dlg.showModal();
    // Let the phone's back gesture / back button close the document too.
    try { history.pushState({ cigDoc: true }, ""); docHistory = true; } catch { docHistory = false; }
  }
  /* A web page (like the buyer's certificate) shown inside the app, with Back. */
  function openPageView(title, url) {
    const dlg = $("#docview");
    dlg.innerHTML = `
      <div class="docview-bar">
        <button type="button" class="docview-back" id="doc-back" aria-label="Back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg><span>Back</span></button>
        <div class="docview-title">${esc(title)}</div>
      </div>
      <iframe class="docview-frame page" id="doc-frame" title="${esc(title)}"></iframe>`;
    $("#doc-frame", dlg).src = url + (url.includes("?") ? "&" : "?") + "inapp=1";
    $("#doc-back", dlg).addEventListener("click", closeDocView);
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); closeDocView(); }, { once: true });
    if (!dlg.open) dlg.showModal();
    try { history.pushState({ cigDoc: true }, ""); docHistory = true; } catch { docHistory = false; }
  }
  function closeDocView(fromHistory) {
    const dlg = $("#docview");
    if (!dlg.open) return;
    dlg.close();
    dlg.innerHTML = "";
    if (docHistory && fromHistory !== true) { docHistory = false; history.back(); }
    docHistory = false;
  }
  window.addEventListener("popstate", () => { if ($("#docview").open) closeDocView(true); });

  /* ---------- Watchlist: watches to buy later (nothing required to save) ---------- */

  const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const wishTitle = (x) => x.title || label({ brand: x.brand, model: x.model }).replace("Untitled watch", "") || x.ref || "Watch to follow up";
  const wishDue = (x) => !!x.followUp && x.followUp <= today();
  function followText(x) {
    if (!x.followUp) return "";
    const d = daysBetween(today(), x.followUp);
    return d === 0 ? "Follow up today" : d === 1 ? "Follow up tomorrow" : d < 0 ? `Follow-up ${-d} day${d === -1 ? "" : "s"} ago` : `Follow up ${fmtDate(x.followUp)}`;
  }
  function wishCardHTML(x) {
    const ph = orderedPhotos(x)[0];
    const due = wishDue(x);
    return `<button class="wcard" type="button" data-wish="${x.id}">
      <div class="wcard-pic">${ph ? `<img class="pic photo" src="${ph.thumb}" alt="" loading="lazy">` : placeholderHTML(x)}
        <div class="wcard-tags"><span class="badge wish">Want to buy</span>${x.followUp ? `<span class="badge ${due ? "warn" : "stock"}">${esc(followText(x))}</span>` : ""}</div></div>
      <div class="wcard-body">
        <div class="brand-line">${esc(x.brand || "")}</div>
        <div class="title">${esc(x.title || x.model || wishTitle(x))}</div>
        <div class="ref">${esc([x.ref, x.contact].filter(Boolean).join(" · "))}</div>
        <div class="wcard-foot">
          <span class="num">${x.ask !== "" && x.ask != null ? `<strong>${money0(x.ask)}</strong> <span class="muted">asking</span>` : `<span class="muted">No price yet</span>`}</span>
          <span class="muted">${x.target !== "" && x.target != null ? `target ${money0(x.target)}` : ""}</span>
        </div>
      </div>
    </button>`;
  }
  /* Its own tab: watches you don't own yet. Never part of Inventory or the numbers. */
  function renderWatchlist() {
    view.innerHTML = `
      <div class="section-head">
        <div><div class="eyebrow">Want to buy · not in your inventory</div><h1 id="wish-count"></h1></div>
        <button class="btn primary" type="button" id="wish-add"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><span>Add</span></button>
      </div>
      <div class="note wish-note">Watches you'd like to buy later — someone else still has them. Nothing here is in your stock or your numbers. When you buy one, open it and tap <strong>I bought it</strong>.</div>
      ${db.wishlist.length > 3 ? `<div class="search">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input type="search" id="wq" placeholder="Search watch, person, notes…" value="${esc(ui.wq || "")}" autocomplete="off" aria-label="Search watchlist">
      </div>` : ""}
      <div class="grid-cards" id="wish-list"></div>`;
    $("#wish-add").addEventListener("click", () => editWish());
    $("#wq")?.addEventListener("input", (e) => { ui.wq = e.target.value; drawWishlist(); });
    drawWishlist();
  }
  function drawWishlist() {
    let list = db.wishlist.slice();
    const wq = ui.wq || "";
    if (wq.trim()) list = list.filter((x) => matches(fold([wishTitle(x), x.brand, x.model, x.ref, x.contact, x.phone, x.notes].join(" ")) + " " + normRef(x.ref), wq));
    // Follow-ups first (soonest date), then newest.
    list.sort((p, q) => (p.followUp || "9999").localeCompare(q.followUp || "9999") || (q.created || "").localeCompare(p.created || ""));
    $("#wish-count").textContent = db.wishlist.length ? `Watchlist · ${db.wishlist.length}` : "Watchlist";
    $("#wish-list").innerHTML = list.length ? list.map(wishCardHTML).join("")
      : `<div class="empty">${db.wishlist.length ? "No watches match." : "Nothing here yet. Tap <strong>Add</strong>, or use <strong>⚡ Quick</strong> and start with “Watch”: “Watch Seamaster from Mike asking 3k, follow up Friday”."}</div>`;
    $$("[data-wish]", $("#wish-list")).forEach((b) => b.addEventListener("click", () => showWish(b.dataset.wish)));
  }
  function followUpsHTML() {
    const due = db.wishlist.filter(wishDue).sort((p, q) => p.followUp.localeCompare(q.followUp));
    if (!due.length) return "";
    return `<div class="card followups"><h3>Watchlist follow-ups</h3><div class="list">${due.slice(0, 6).map((x) => `<button class="item" type="button" data-wish="${x.id}">
        <div class="thumb">${orderedPhotos(x)[0] ? `<img class="pic photo" src="${orderedPhotos(x)[0].thumb}" alt="">` : placeholderHTML(x, "sm")}</div>
        <div class="item-main"><div class="title">${esc(wishTitle(x))}</div><div class="meta">${esc([x.contact, x.ask !== "" && x.ask != null ? `asking ${money0(x.ask)}` : ""].filter(Boolean).join(" · "))}</div></div>
        <div class="right"><div class="meta ${x.followUp < today() ? "neg" : ""}">${esc(followText(x))}</div></div></button>`).join("")}</div>
      ${due.length > 6 ? `<p class="muted" style="margin:8px 0 0">+${due.length - 6} more in the Watchlist tab</p>` : ""}</div>`;
  }

  function showWish(id) {
    const x = db.wishlist.find((y) => y.id === id);
    if (!x) return;
    const photos = orderedPhotos(x);
    const t = { brand: x.brand, model: x.model, ref: x.ref };
    const bm = (x.ref || x.model) ? bestMedian(t) : null, mb = bm && maxBuy(bm.m.median);
    const tel = String(x.phone || "").replace(/[^\d+]/g, "");
    const link = x.link && (/^https?:/i.test(x.link) ? x.link : "https://" + x.link);
    openSheet(wishTitle(x), `
      <div class="wish-photos">
        ${photos.map((m) => `<img src="${m.thumb}" alt="">`).join("")}
        <label class="hero-thumb add" aria-label="Add photos">${cameraIcon}<input type="file" accept="image/*" multiple hidden id="wish-photo"></label>
      </div>
      <div class="detail-head">
        <div class="brand-line">${esc(x.brand || "")} <span class="badge wish">Watchlist · not yours yet</span></div>
        <div class="detail-title">${esc(wishTitle(x))}</div>
        ${x.ref ? `<div class="muted">${esc(x.ref)}</div>` : ""}
      </div>
      <dl class="kv">
        ${x.contact || tel ? `<dt>Who has it</dt><dd>${esc(x.contact || "")}${tel ? ` · <a href="tel:${esc(tel)}">${esc(x.phone)}</a> · <a href="sms:${esc(tel)}">Text</a>` : ""}</dd>` : ""}
        ${link ? `<dt>Listing</dt><dd><a href="${esc(link)}" target="_blank" rel="noopener">Open link</a></dd>` : ""}
        ${x.ask !== "" && x.ask != null ? `<dt>They're asking</dt><dd><strong>${money0(x.ask)}</strong></dd>` : ""}
        ${x.target !== "" && x.target != null ? `<dt>Your target</dt><dd>${money0(x.target)}</dd>` : ""}
        ${bm ? `<dt>Market sold (${bm.days} days)</dt><dd>${money0(bm.m.median)} median${mb ? ` · max buy <strong>${money0(mb.max)}</strong>` : ""}</dd>` : ""}
        ${x.followUp ? `<dt>Follow up</dt><dd class="${wishDue(x) ? "neg" : ""}">${esc(fmtDate(x.followUp))}</dd>` : ""}
        ${x.notes ? `<dt>Notes</dt><dd class="wrap">${esc(x.notes)}</dd>` : ""}
      </dl>
      <div class="row-actions" style="margin:12px 0 4px">
        <button class="btn small" data-snooze="1">Follow up tomorrow</button>
        <button class="btn small" data-snooze="7">Next week</button>
        ${x.followUp ? `<button class="btn small" data-snooze="0">Clear date</button>` : ""}
      </div>
      <div class="row-actions section">
        <button class="btn primary" id="wish-bought">I bought it</button>
        <button class="btn" id="wish-edit">Edit</button>
        <button class="btn danger" id="wish-remove">Remove</button>
      </div>
    `, (root) => {
      $("#wish-edit", root).addEventListener("click", () => editWish(x));
      $("#wish-photo", root).addEventListener("change", async (e) => { const fl = [...e.target.files]; e.target.value = ""; if (await addFiles(x.id, fl, undefined, "photo")) { render(); showWish(x.id); } });
      $$("[data-snooze]", root).forEach((b) => b.addEventListener("click", () => {
        const n = +b.dataset.snooze;
        x.followUp = n ? addDays(n) : "";
        save(); render(); showWish(x.id);
        toast(n ? `Follow up ${fmtDate(x.followUp)}` : "Follow-up date cleared");
      }));
      $("#wish-remove", root).addEventListener("click", () => {
        const i = db.wishlist.indexOf(x);
        db.wishlist.splice(i, 1); save(); closeSheet(); render();
        toast("Removed from watchlist", { action: { label: "Undo", fn: () => { db.wishlist.splice(i, 0, x); save(); render(); } } });
      });
      $("#wish-bought", root).addEventListener("click", () => {
        // Same id, so the photos come along.
        const info = x.ref ? refInfo(x.ref) : null;
        const { spec } = CAT.resolve({ ref: x.ref || "", look: {} }, db.refLooks);
        const w = {
          id: x.id, created: new Date().toISOString(), checks: [], status: "stock", buyDate: today(),
          brand: x.brand || info?.brand || "", model: x.model || info?.model || (x.brand ? "" : wishTitle(x)), ref: x.ref || "", caseInfo: info?.caseInfo || "",
          buyFrom: x.contact || "", sellerPhone: x.phone || "", buyPrice: x.target !== "" && x.target != null ? x.target : (x.ask ?? ""),
          look: { dial: spec.dial, strap: spec.strap }, photoOrder: x.photoOrder,
          notes: [x.notes, "From watchlist"].filter(Boolean).join("\n"),
        };
        db.wishlist.splice(db.wishlist.indexOf(x), 1);
        db.watches.push(w); save(); render();
        toast("Moved to your inventory — check the price you paid");
        editWatch(w, { focusBuy: true });
      });
    });
  }

  function editWish(x = {}) {
    const isNew = !x.id;
    const allRefs = [...new Set(db.watches.map((y) => y.ref).concat(CAT.REFS.map((r) => r.ref)))];
    const fmtIn = (v) => (v === "" || v == null ? "" : v);
    openSheet(isNew ? "Add to watchlist" : "Edit watchlist watch", `
      <form class="form" id="wishform" autocomplete="off" novalidate>
        <p class="muted" style="margin:0 0 4px">Fill in only what you know. Everything is optional.</p>
        <label>Watch<input name="title" value="${esc(x.title || (isNew ? "" : wishTitle(x)))}" placeholder="e.g. Seamaster blue bezel, Sub Date, Datejust 41"></label>
        <label>Reference <span class="muted">(optional)</span><input name="ref" list="dl-wref" value="${esc(x.ref)}" placeholder="e.g. 126610LN"></label>
        <div class="ref-status" id="wish-ref" aria-live="polite"></div>
        <div class="grid2">
          <label>Who has it<input name="contact" value="${esc(x.contact)}" placeholder="name, dealer, group"></label>
          <label>Phone<input name="phone" type="tel" value="${esc(x.phone)}"></label>
        </div>
        <label>Link to the listing<input name="link" inputmode="url" value="${esc(x.link)}" placeholder="paste a Marketplace / Instagram / Chrono24 link"></label>
        <div class="grid2">
          <label>They're asking<input name="ask" inputmode="decimal" value="${esc(fmtIn(x.ask))}" placeholder="$"></label>
          <label>Your target<input name="target" inputmode="decimal" value="${esc(fmtIn(x.target))}" placeholder="$"></label>
        </div>
        <label>Follow up on<input type="date" name="followUp" value="${esc(x.followUp || "")}"></label>
        <div class="chips">
          ${[[1, "Tomorrow"], [3, "In 3 days"], [7, "Next week"], [30, "Next month"]].map(([n, t]) => `<button type="button" class="chip" data-days="${n}">${t}</button>`).join("")}
        </div>
        <label>Notes<textarea name="notes" rows="2" placeholder="condition, what's included, why you want it">${esc(x.notes)}</textarea></label>
        ${isNew ? `<label class="btn small" style="justify-self:start">${cameraIcon} Add photos<input type="file" accept="image/*" multiple hidden id="wish-files"></label><div class="muted" id="wish-files-n"></div>` : ""}
        <div class="actions">
          <button type="button" class="btn" data-close>Cancel</button>
          <button type="submit" class="btn primary">${isNew ? "Save to watchlist" : "Save"}</button>
        </div>
        ${datalist("dl-wref", allRefs)}
      </form>`, (root) => {
      const f = $("#wishform", root);
      let files = [];
      $("#wish-files", root)?.addEventListener("change", (e) => { files = [...e.target.files]; $("#wish-files-n", root).textContent = files.length ? `${files.length} photo${files.length === 1 ? "" : "s"} ready` : ""; });
      $$("[data-days]", root).forEach((b) => b.addEventListener("click", () => { f.followUp.value = addDays(+b.dataset.days); }));
      const showRef = () => {
        const info = f.ref.value.trim() ? refInfo(f.ref.value) : null;
        $("#wish-ref", root).textContent = info && (info.model || info.brand) ? `✓ ${[info.brand, info.model].filter(Boolean).join(" ")}` : "";
      };
      f.ref.addEventListener("input", showRef); showRef();
      f.addEventListener("submit", async (e) => {
        e.preventDefault();
        const d = Object.fromEntries([...new FormData(f)].map(([k, v]) => [k, String(v).trim()]));
        const info = d.ref ? refInfo(d.ref) : null;
        // Brand/model from the reference, or from the words ("Datejust 41" -> Rolex).
        const guess = !info && d.title ? window.QuickAdd.parse(d.title, { lookup: refInfo, knownRefs: new Set(), stock: [], today: today() }).f : {};
        const rec = {
          title: d.title, ref: d.ref.toUpperCase(), contact: d.contact, phone: d.phone, link: d.link, notes: d.notes, followUp: d.followUp,
          ask: d.ask === "" ? "" : num(d.ask), target: d.target === "" ? "" : num(d.target),
          brand: info?.brand || guess.brand || "", model: info?.model || guess.model || "",
        };
        let id = x.id;
        if (isNew) { id = uid(); db.wishlist.push({ id, created: new Date().toISOString(), ...rec }); }
        else Object.assign(db.wishlist.find((y) => y.id === x.id), rec, { updated: new Date().toISOString() });
        save();
        if (files.length) { try { await addFiles(id, files, undefined, "photo"); } catch {} }
        if (ui.tab !== "watchlist") location.hash = "#watchlist"; else render();
        toast(isNew ? "Saved to watchlist" : "Saved");
        showWish(id);
      });
      if (isNew) setTimeout(() => f.title.focus(), 60);
    });
  }

  /* ---------- Funds: the business's watch money ----------
     Cash in the fund moves on its own: buying a watch takes money out, selling one puts it back.
     Watches already in the app when the fund was set up are part of the starting point, not new buys/sales. */
  const amt = (v) => { const s = String(v ?? "").trim(); const n = num(s); return /k\s*$/i.test(s) ? n * 1000 : n; };
  const fundsOn = () => !!(db.funds && db.funds.start);
  function fundEvents() {
    const F = db.funds, st = F.start, had = new Set(st.had || []), hadSold = new Set(st.hadSold || []);
    const ev = [];
    for (const w of db.watches) {
      if (!had.has(w.id) && !hadSold.has(w.id) && (!w.buyDate || w.buyDate >= st.date) && costBasis(w))
        ev.push({ date: w.buyDate || (w.created || "").slice(0, 10) || st.date, amount: -costBasis(w), label: `Bought ${label(w)}`, watch: w.id });
      if (isSold(w) && !hadSold.has(w.id) && (!w.sellDate || w.sellDate >= st.date) && netProceeds(w))
        ev.push({ date: w.sellDate || st.date, amount: netProceeds(w), label: `Sold ${label(w)}`, watch: w.id });
    }
    for (const e of F.entries || []) {
      const sign = e.kind === "out" ? -1 : 1;
      const lbl = { out: e.payBack ? "Took out — must pay back" : "Paid myself", in: "Put money in", back: "Paid back", adj: "Cash corrected" }[e.kind];
      ev.push({ date: e.date, amount: sign * num(e.amount), label: lbl + (e.note ? ` · ${e.note}` : ""), entry: e.id, kind: e.kind, payBack: e.kind === "out" && e.payBack });
    }
    return ev.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  }
  function fundCash(upTo) {
    const ev = fundEvents().filter((e) => !upTo || e.date <= upTo);
    return num(db.funds.start.cash) + ev.reduce((s, e) => s + e.amount, 0);
  }
  function stockAt(upTo) {
    return db.watches.filter((w) => (!upTo || !w.buyDate || w.buyDate <= upTo) && !(isSold(w) && (!upTo || !w.sellDate || w.sellDate <= upTo)))
      .reduce((s, w) => s + costBasis(w), 0);
  }
  /* What you still owe the fund: money taken out to pay back, minus paybacks (oldest paid first). */
  function fundOwed() {
    const E = db.funds?.entries || [];
    let back = E.filter((e) => e.kind === "back").reduce((s, e) => s + num(e.amount), 0);
    const open = [], left = {};
    for (const e of E.filter((x) => x.kind === "out" && x.payBack).sort((a, b) => a.date.localeCompare(b.date) || (a.created || "").localeCompare(b.created || ""))) {
      const pay = Math.min(back, num(e.amount)); back -= pay;
      left[e.id] = num(e.amount) - pay;
      if (left[e.id] > 0.005) open.push({ ...e, left: left[e.id] });
    }
    return { total: open.reduce((s, e) => s + e.left, 0), open, left };
  }
  function owedCardHTML(compact) {
    if (!fundsOn()) return "";
    const o = fundOwed();
    if (!o.total) return "";
    return `<div class="card owed">
      <div class="owed-row"><div><div class="label">You owe the watch fund · pay it back</div><div class="owed-amt">${money0(o.total)}</div></div>
      <button class="btn primary small" type="button" data-payback>Pay back</button></div>
      ${compact ? "" : `<div class="owed-list">${o.open.map((e) => `<div class="owed-item"><span>${esc(e.note || "Took out")} <span class="muted">· ${esc(fmtDate(e.date))}</span></span><span class="num">${money0(e.left)}${e.left < num(e.amount) ? ` <span class="owed-of">of ${money0(e.amount)}</span>` : ""}</span></div>`).join("")}</div>`}
    </div>`;
  }
  function bindOwed(root) { $$("[data-payback]", root).forEach((b) => b.addEventListener("click", () => fundEntry("back"))); }

  function renderFunds() {
    if (!fundsOn()) {
      view.innerHTML = `
        <div class="section-head"><div><div class="eyebrow">Watch fund</div><h1>Your business money</h1></div></div>
        <div class="card funds-setup">
          <p>Keep track of the money that belongs to the watch business — and anything you borrow from it, so you remember to put it back.</p>
          <form id="fund-start" class="form">
            <label>How much cash is in the watch fund right now?<input name="cash" inputmode="decimal" placeholder="$" required></label>
            <p class="muted">Just the cash — don't count watches you own. The app adds those (${money0(stockAt())} in stock now). From today, buying a watch takes money out and selling one puts it back, automatically.</p>
            <div class="actions"><button class="btn primary" type="submit">Start tracking</button></div>
          </form>
        </div>`;
      $("#fund-start").addEventListener("submit", (e) => {
        e.preventDefault();
        db.funds = { start: { date: today(), at: new Date().toISOString(), cash: amt(e.target.cash.value),
          had: db.watches.filter((w) => !isSold(w)).map((w) => w.id), hadSold: db.watches.filter(isSold).map((w) => w.id) }, entries: [], goal: "" };
        save(); render(); toast("Watch fund started");
      });
      return;
    }
    const F = db.funds, cash = fundCash(), stock = db.watches.filter((w) => !isSold(w)), inStock = stockAt(), total = cash + inStock;
    const o = fundOwed();
    // Month-end totals since the fund started, plus today.
    const months = []; for (let m = F.start.date.slice(0, 7); m <= today().slice(0, 7); m = shiftMonth(m, 1)) months.push(m);
    const pts = months.map((m) => { const end = m === today().slice(0, 7) ? today() : `${m}-31`; return { m, v: fundCash(end) + stockAt(end) }; });
    // Recent profit pace: the last 3 months, skipping months before you logged any watch.
    const first = db.watches.map((w) => (w.buyDate || w.sellDate || "").slice(0, 7)).filter(Boolean).sort()[0] || today().slice(0, 7);
    const pace = avg([0, 1, 2].map((i) => shiftMonth(today().slice(0, 7), -i)).filter((m) => m >= first).map((m) => monthStats(m).net));
    const goal = num(F.goal);
    let proj = "";
    const n = goal && pace > 0 ? Math.ceil((goal - total) / pace) : 0;
    if (goal && total < goal && n > 0 && n <= 60) {
      proj = `At your recent pace (about ${money0(pace)} profit a month) you'd reach it around <strong>${esc(monthName(shiftMonth(today().slice(0, 7), n)))}</strong>${o.total ? `, sooner once the ${money0(o.total)} is back in` : ""}.`;
    }
    const ev = fundEvents().map((e) => {
      if (!e.payBack) return e;
      const left = o.left[e.entry] || 0;
      return left > 0.005 ? { ...e, cls: "owe", status: `Still owe ${money0(left)}` } : { ...e, label: e.label.replace("Took out — must pay back", "Took out"), cls: "repaid", status: "Paid back ✓" };
    }), shown = ui.fundAll ? ev : ev.slice(0, 15);
    view.innerHTML = `
      <div class="section-head">
        <div><div class="eyebrow">Watch fund</div><h1>${money0(total)}</h1></div>
      </div>
      <div class="stats">
        <div class="card stat hero"><div class="label">Total in the business</div><div class="value">${money0(total)}</div>
          <div class="sub">cash + watches at what you paid</div></div>
        <div class="card stat"><div class="label">Cash</div><div class="value ${cash < 0 ? "neg" : ""}">${money0(cash)}</div><div class="sub">ready to buy with</div></div>
        <div class="card stat"><div class="label">In watches</div><div class="value">${money0(inStock)}</div><div class="sub">${stock.length} in stock</div></div>
      </div>
      ${cash < 0 ? `<p class="note">Cash is below $0 — a buy may be missing its sale, or the starting amount was off. Tap <strong>Correct cash</strong> below to fix it.</p>` : ""}
      ${owedCardHTML(false)}
      <div class="fund-actions">
        <button class="btn" type="button" data-fe="out">Take money out</button>
        <button class="btn" type="button" data-fe="in">Put money in</button>
        ${o.total ? `<button class="btn primary" type="button" data-fe="back">Pay back</button>` : ""}
      </div>
      <div class="card fund-goal">
        ${goal ? `<div class="owed-row"><div><div class="label">Goal</div><div class="goal-amt">${money0(total)} <span class="muted">of ${money0(goal)}</span></div></div><button class="btn small" type="button" id="goal-set">Change</button></div>
          <div class="goal-bar"><span style="width:${Math.max(2, Math.min(100, (total / goal) * 100)).toFixed(1)}%"></span></div>
          <p class="muted">${total >= goal ? "Goal reached — set the next one." : proj || `${money0(goal - total)} to go.`}</p>`
        : `<div class="owed-row"><div><div class="label">Goal</div><div class="muted">Set a number to grow the fund to.</div></div><button class="btn small" type="button" id="goal-set">Set a goal</button></div>`}
      </div>
      <div class="card"><h3>Growth</h3>
        ${pts.length > 1 ? `<div class="chart">${fundChart(pts)}</div>` : `<p class="muted">Your month-by-month growth shows here starting next month.</p>`}
      </div>
      <div class="section"><h3>Activity</h3>
        <div class="list fund-list">${shown.length ? shown.map((e) => `<button class="item ${e.cls || ""}" type="button" ${e.entry ? `data-fentry="${e.entry}"` : `data-id="${e.watch}"`}>
            <div class="item-main"><div class="title">${esc(e.label)}</div><div class="meta">${esc(fmtDate(e.date))}${e.status ? ` · <strong class="fund-status">${esc(e.status)}</strong>` : ""}</div></div>
            <div class="right num ${e.amount > 0 ? "pos" : e.amount < 0 ? "neg" : ""}">${e.amount > 0 ? "+" : e.amount < 0 ? "−" : ""}${money0(Math.abs(e.amount))}</div></button>`).join("")
          : `<div class="empty">Nothing yet. Buys and sales from today show up here on their own.</div>`}
          <div class="item static"><div class="item-main"><div class="title">Started with ${money0(num(F.start.cash))} cash</div><div class="meta">${esc(fmtDate(F.start.date))}</div></div></div>
        </div>
        ${ev.length > 15 && !ui.fundAll ? `<button class="btn small" type="button" id="fund-all" style="margin-top:8px">Show all ${ev.length}</button>` : ""}
      </div>
      <div class="toolbar"><button class="btn small" type="button" id="fund-fix">Correct cash</button></div>`;
    $$("[data-fe]").forEach((b) => b.addEventListener("click", () => fundEntry(b.dataset.fe)));
    bindOwed(view);
    $$("[data-fentry]").forEach((b) => b.addEventListener("click", () => fundEntry(null, F.entries.find((e) => e.id === b.dataset.fentry))));
    $$(".fund-list [data-id]").forEach((b) => b.addEventListener("click", () => showWatch(b.dataset.id)));
    $("#fund-all")?.addEventListener("click", () => { ui.fundAll = true; render(); });
    $("#goal-set").addEventListener("click", () => openSheet("Fund goal", `<form id="goalform" class="form">
        <label>Grow the watch fund to<input name="goal" inputmode="decimal" value="${goal || ""}" placeholder="$ e.g. 50,000"></label>
        <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div></form>`, (root) => {
      const f = $("#goalform", root); setTimeout(() => f.goal.focus(), 60);
      f.addEventListener("submit", (e) => { e.preventDefault(); F.goal = f.goal.value.trim() ? amt(f.goal.value) : ""; save(); closeSheet(); render(); });
    }));
    $("#fund-fix").addEventListener("click", () => openSheet("Correct cash", `<form id="fixform" class="form">
        <p class="muted">The app thinks there's <strong>${money0(cash)}</strong> cash in the fund. If that's off, enter what's really there and it'll be corrected from today.</p>
        <label>Cash in the fund right now<input name="cash" inputmode="decimal" placeholder="$" required></label>
        <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div>
        <hr><button type="button" class="btn small danger" id="fund-reset">Start the fund over</button></form>`, (root) => {
      const f = $("#fixform", root); setTimeout(() => f.cash.focus(), 60);
      f.addEventListener("submit", (e) => {
        e.preventDefault();
        const d = amt(f.cash.value) - cash;
        if (Math.abs(d) >= 0.01) { F.entries.push({ id: uid(), kind: "adj", date: today(), amount: d, note: "" }); save(); }
        closeSheet(); render(); toast("Cash corrected");
      });
      $("#fund-reset", root).addEventListener("click", async () => {
        if (!(await ask("Start the watch fund over? Its history, paybacks and goal are cleared. Your watches aren't touched.", { ok: "Start over", danger: true }))) return;
        const old = db.funds; delete db.funds; save(); closeSheet(); render();
        toast("Watch fund cleared", { action: { label: "Undo", fn: () => { db.funds = old; save(); render(); } } });
      });
    }));
  }
  function fundChart(pts) {
    const W = 640, H = 200, padL = 52, padR = 12, padT = 14, padB = 26;
    let max = Math.max(...pts.map((p) => p.v)), min = Math.min(0, ...pts.map((p) => p.v));
    if (max === min) max = min + 1;
    const x = (i) => padL + (i * (W - padL - padR)) / Math.max(1, pts.length - 1);
    const y = (v) => padT + ((max - v) / (max - min)) * (H - padT - padB);
    const line = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
    const every = Math.ceil(pts.length / 8);
    let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Watch fund total by month">`;
    [max, (max + min) / 2, min].forEach((t) => { out += `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${y(t)}" y2="${y(t)}"/><text class="axis" x="${padL - 6}" y="${y(t) + 4}" text-anchor="end">${esc(compact(t))}</text>`; });
    out += `<path class="fund-area" d="${line} L${x(pts.length - 1)},${y(min)} L${x(0)},${y(min)} Z"/><path class="fund-line" d="${line}"/>`;
    pts.forEach((p, i) => {
      out += `<circle class="fund-dot" cx="${x(i)}" cy="${y(p.v)}" r="3.5"><title>${esc(monthName(p.m))}: ${esc(money0(p.v))}</title></circle>`;
      if ((pts.length - 1 - i) % every === 0) out += `<text class="axis" x="${x(i)}" y="${H - 8}" text-anchor="middle">${esc(monthName(p.m, "short"))}</text>`;
    });
    return out + "</svg>";
  }
  /* Take out / put in / pay back — or edit one you already logged. */
  function fundEntry(kind, ex) {
    const F = db.funds, isNew = !ex;
    const e = ex || { kind, date: today(), amount: "", note: "", payBack: true, due: "" };
    kind = e.kind;
    const owed = fundOwed().total;
    if (isNew && kind === "back") e.amount = owed;
    const title = { out: "Take money out", in: "Put money in", back: "Pay the fund back", adj: "Cash correction" }[kind];
    openSheet(title, `<form id="fundform" class="form">
        <label>Amount<input name="amount" inputmode="decimal" value="${e.amount === "" ? "" : num(e.amount)}" placeholder="$" required></label>
        ${kind === "out" ? `<div class="qa-type" role="group" aria-label="Pay it back?">
            <button type="button" data-pb="1" aria-pressed="${e.payBack ? "true" : "false"}">I'll pay it back</button>
            <button type="button" data-pb="0" aria-pressed="${e.payBack ? "false" : "true"}">Paying myself</button></div>` : ""}
        ${kind === "back" && owed ? `<p class="muted">You owe ${money0(owed)}.</p>` : ""}
        <label>${kind === "out" ? "What for" : "Note"}<input name="note" value="${esc(e.note)}" placeholder="${kind === "out" ? "e.g. emergency, car repair" : "optional"}"></label>
        <label>Date<input type="date" name="date" value="${esc(e.date)}"></label>
        <div class="actions">
          ${isNew ? "" : `<button type="button" class="btn danger" id="fe-del">Delete</button>`}
          <button type="button" class="btn" data-close>Cancel</button>
          <button type="submit" class="btn primary">Save</button>
        </div></form>`, (root) => {
      const f = $("#fundform", root);
      let pb = !!e.payBack;
      $$("[data-pb]", root).forEach((b) => b.addEventListener("click", () => {
        pb = b.dataset.pb === "1";
        $$("[data-pb]", root).forEach((x) => x.setAttribute("aria-pressed", String((x.dataset.pb === "1") === pb)));
      }));
      if (isNew) setTimeout(() => f.amount.focus(), 60);
      f.addEventListener("submit", (ev) => {
        ev.preventDefault();
        const a = kind === "adj" ? num(f.amount.value) : Math.abs(amt(f.amount.value));
        if (!a) { toast("Enter an amount"); return; }
        const rec = { kind, amount: a, note: f.note.value.trim(), date: f.date.value || today() };
        if (kind === "out") Object.assign(rec, { payBack: pb });
        if (isNew) F.entries.push({ id: uid(), created: new Date().toISOString(), ...rec });
        else Object.assign(ex, rec);
        save(); closeSheet(); render();
        toast(isNew ? (kind === "out" ? (pb ? `Logged — you owe the fund ${money0(fundOwed().total)}` : "Logged") : kind === "back" ? (fundOwed().total ? `Paid back — ${money0(fundOwed().total)} left to go` : "All paid back") : "Logged") : "Saved");
      });
      $("#fe-del", root)?.addEventListener("click", () => {
        const i = F.entries.indexOf(ex); F.entries.splice(i, 1); save(); closeSheet(); render();
        toast("Deleted", { action: { label: "Undo", fn: () => { F.entries.splice(i, 0, ex); save(); render(); } } });
      });
    });
  }

  /* ---------- Add / edit form ---------- */

  const CONDITIONS = ["New / unworn", "Excellent", "Very good", "Good", "Fair", "Needs service"];
  const SETS = ["Full set (box & papers)", "Papers only", "Box only", "Watch only"];
  const PAYMENTS = ["Wire transfer", "Zelle", "Cash", "Credit card", "Check", "PayPal", "Escrow", "Trade"];
  const datalist = (id, values) =>
    `<datalist id="${id}">${[...new Set(values.filter(Boolean))].sort().map((v) => `<option value="${esc(v)}">`).join("")}</datalist>`;
  const options = (list, val) => `<option value=""></option>` + list.map((o) => `<option ${o === val ? "selected" : ""}>${esc(o)}</option>`).join("") + (val && !list.includes(val) ? `<option selected>${esc(val)}</option>` : "");

  function editWatch(w = {}, { sell = false, focusBuy = false } = {}) {
    const isNew = !w.id;
    const showSale = sell || isSold(w);
    let look = { ...(w.look || {}) };
    let showAll = false;
    const pending = [];
    const allRefs = [...new Set(db.watches.map((x) => x.ref).concat(db.comps.map((c) => c.ref), CAT.REFS.map((r) => r.ref)))];
    const allBrands = db.watches.map((x) => x.brand).concat(db.comps.map((c) => c.brand), CAT.REFS.map((r) => r.brand));
    const allModels = db.watches.map((x) => x.model).concat(db.comps.map((c) => c.model), CAT.REFS.map((r) => r.model));
    const clients = db.watches.filter((x) => x.soldTo);

    openSheet(isNew ? "Add watch" : sell ? "Mark sold" : "Edit watch", `
      <form class="form" id="wform" autocomplete="off" novalidate>
        <fieldset>
          <legend>Watch</legend>
          <div class="grid2">
            <label>Reference<input name="ref" list="dl-ref" value="${esc(w.ref)}" placeholder="e.g. 126610LN"></label>
            <label>Brand<input name="brand" list="dl-brand" value="${esc(w.brand)}"></label>
          </div>
          <div class="ref-status" id="ref-status" aria-live="polite"></div>
          <div class="grid2 stack-sm">
            <label>Model<input name="model" list="dl-model" value="${esc(w.model)}"></label>
            <label>Case (size &amp; material)<input name="caseInfo" value="${esc(w.caseInfo)}" placeholder="e.g. 41 mm steel"></label>
          </div>
          <div class="grid3">
            <label>Serial<input name="serial" value="${esc(w.serial)}"></label>
            <label>Year<input name="year" inputmode="numeric" value="${esc(w.year)}"></label>
            <label>Condition<select name="condition">${options(CONDITIONS, w.condition)}</select></label>
          </div>
          <label>Box / papers<select name="set">${options(SETS, w.set)}</select></label>
          <div class="hint" id="ref-hint"></div>
        </fieldset>

        <fieldset>
          <legend>Configuration</legend>
          <div class="config-pickers" id="cfg-pickers"></div>
          <div id="cfg-warn"></div>
        </fieldset>

        <fieldset>
          <legend>Photos &amp; videos</legend>
          <div class="photo-row" id="photo-row"></div>
          <div class="row-actions">
            <label class="btn small">${cameraIcon} Add photos<input type="file" accept="image/*" multiple hidden data-pin></label>
            <label class="btn small"><svg viewBox="0 0 24 24"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/></svg> Add videos<input type="file" accept="video/*" multiple hidden data-pin></label>
          </div>
        </fieldset>

        <fieldset>
          <legend>Purchase</legend>
          <div class="grid2">
            <label>Date bought<input type="date" name="buyDate" value="${esc(w.buyDate || (isNew ? today() : ""))}"></label>
            <label>Price paid<input name="buyPrice" inputmode="decimal" value="${esc(w.buyPrice ?? "")}" placeholder="0"></label>
          </div>
          <div class="grid2">
            <label>Extra costs<input name="extraCosts" inputmode="decimal" value="${esc(w.extraCosts ?? "")}" placeholder="service, polish, shipping in"></label>
            <label>Paid by<input name="buyPayment" list="dl-pay" value="${esc(w.buyPayment)}"></label>
          </div>
          <label>Bought from (seller)<input name="buyFrom" list="dl-from" value="${esc(w.buyFrom)}"></label>
          <details ${w.sellerAddress || w.sellerPhone || w.sellerEmail || w.sellerId ? "open" : ""}><summary>Seller details for the purchase agreement</summary>
            <div class="grid2" style="margin-top:10px">
              <label>Phone<input name="sellerPhone" type="tel" value="${esc(w.sellerPhone)}"></label>
              <label>Email<input name="sellerEmail" type="email" value="${esc(w.sellerEmail)}"></label>
            </div>
            <label style="margin-top:10px">Address<textarea name="sellerAddress" rows="2">${esc(w.sellerAddress)}</textarea></label>
            <label style="margin-top:10px">ID shown (type &amp; number)<input name="sellerId" value="${esc(w.sellerId)}" placeholder="e.g. Driver's license ••••1234"></label>
          </details>
        </fieldset>
        <fieldset>
          <legend>Listing</legend>
          <div class="grid2">
            <label>Asking price (retail)<input name="askPrice" inputmode="decimal" value="${esc(w.askPrice ?? "")}" placeholder="for Marketplace"></label>
            <label>Dealer price<input name="dealerPrice" inputmode="decimal" value="${esc(w.dealerPrice ?? "")}" placeholder="for dealers"></label>
          </div>
          <label>Listing notes<textarea name="listingNotes" rows="2" placeholder="e.g. Recently serviced · unpolished · extra links">${esc(w.listingNotes)}</textarea></label>
        </fieldset>
        <label class="check"><input type="checkbox" id="is-sold" ${showSale ? "checked" : ""}> This watch is sold</label>
        <fieldset id="sale" ${showSale ? "" : "hidden"}>
          <legend>Sale</legend>
          <div class="grid2">
            <label>Date sold<input type="date" name="sellDate" value="${esc(w.sellDate || today())}"></label>
            <label>Sold for<input name="sellPrice" inputmode="decimal" value="${esc(w.sellPrice ?? "")}" placeholder="0"></label>
          </div>
          <div class="grid2">
            <label>Fees &amp; shipping out<input name="sellFees" inputmode="decimal" value="${esc(w.sellFees ?? "")}" placeholder="platform, card, shipping"></label>
            <label>Sold via<input name="soldVia" list="dl-via" value="${esc(w.soldVia)}" placeholder="eBay, Chrono24, direct…"></label>
          </div>
          <div class="grid2">
            <label>Client (buyer)<input name="soldTo" list="dl-client" value="${esc(w.soldTo)}"></label>
            <label>Client paid by<input name="sellPayment" list="dl-pay" value="${esc(w.sellPayment)}"></label>
          </div>
          <div class="grid2">
            <label>Client email<input name="buyerEmail" type="email" value="${esc(w.buyerEmail)}"></label>
            <label>Client phone<input name="buyerPhone" type="tel" value="${esc(w.buyerPhone)}"></label>
          </div>
          <label>Client address<textarea name="buyerAddress" rows="2">${esc(w.buyerAddress)}</textarea></label>
          <div class="hint" id="profit-hint"></div>
        </fieldset>
        <label>Notes<textarea name="notes">${esc(w.notes)}</textarea></label>
        <div class="actions">
          <button type="button" class="btn" data-close>Cancel</button>
          <button type="submit" class="btn primary">${isNew ? "Save watch" : "Save changes"}</button>
        </div>
        ${datalist("dl-brand", allBrands)}
        ${datalist("dl-model", allModels)}
        ${datalist("dl-ref", allRefs)}
        ${datalist("dl-from", db.watches.map((x) => x.buyFrom))}
        ${datalist("dl-client", clients.map((x) => x.soldTo))}
        ${datalist("dl-pay", PAYMENTS.concat(db.watches.map((x) => x.sellPayment), db.watches.map((x) => x.buyPayment)))}
        ${datalist("dl-via", ["eBay", "Chrono24", "Instagram", "Forum", "Direct", "Dealer"].concat(db.watches.map((x) => x.soldVia)))}
      </form>
    `, (root) => {
      const f = $("#wform", root);
      const soldBox = $("#is-sold", root);
      soldBox.addEventListener("change", () => { $("#sale", root).hidden = !soldBox.checked; updateHints(); });

      // Picking a returning client fills in their contact details.
      f.soldTo.addEventListener("change", () => {
        const prev = clients.filter((x) => fold(x.soldTo) === fold(f.soldTo.value)).sort((a, b) => (b.sellDate || "").localeCompare(a.sellDate || ""))[0];
        if (!prev) return;
        ["buyerEmail", "buyerPhone", "buyerAddress"].forEach((k) => { if (!f[k].value && prev[k]) f[k].value = prev[k]; });
      });

      /* --- configuration (text chips) --- */
      function drawConfig() {
        const { entry, spec, warnings } = CAT.resolve({ ref: f.ref.value, look }, db.refLooks);
        const dials = entry && !showAll ? entry.options.dial : Object.keys(CAT.DIALS);
        const straps = entry && !showAll ? entry.options.strap : Object.keys(CAT.STRAPS);
        let html = entry
          ? `<div class="note"><strong>${esc(entry.brand)} ${esc(entry.model)}</strong> — ${esc(entry.note)}</div>`
          : `<div class="note">${f.ref.value.trim() ? "Pick the dial and bracelet/strap this watch has — they'll be remembered for this reference." : "Type a reference to load the configurations it comes in."}</div>`;
        html += `<div class="pick-label">Dial${entry && dials.length === 1 && !showAll ? " · only one for this reference" : ""}</div><div class="swatches">${dials.map((k) => `<button type="button" class="swatch ${spec.dial === k ? "on" : ""}" data-dial="${k}" aria-pressed="${spec.dial === k}">${dialDot(k)}${esc(CAT.DIALS[k].label)}</button>`).join("")}</div>`;
        html += `<div class="pick-label">Bracelet / strap${entry && straps.length === 1 && !showAll ? " · only one for this reference" : ""}</div><div class="swatches">${straps.map((k) => `<button type="button" class="swatch ${spec.strap === k ? "on" : ""}" data-strap="${k}" aria-pressed="${spec.strap === k}">${esc(CAT.STRAPS[k].label)}</button>`).join("")}</div>`;
        if (entry) html += `<button type="button" class="linkbtn" id="cfg-all">${showAll ? "Only show this reference's configurations" : "Watch doesn't match? Show all dials & straps"}</button>`;
        $("#cfg-pickers", root).innerHTML = html;
        $("#cfg-warn", root).innerHTML = warnings.length ? `<div class="warnbox"><strong>Check this watch</strong>${warnings.map((t) => `<p>${esc(t)}</p>`).join("")}</div>` : "";
        $$("[data-dial]", root).forEach((b) => b.addEventListener("click", () => { look.dial = b.dataset.dial; drawConfig(); }));
        $$("[data-strap]", root).forEach((b) => b.addEventListener("click", () => { look.strap = b.dataset.strap; drawConfig(); }));
        $("#cfg-all", root)?.addEventListener("click", () => { showAll = !showAll; drawConfig(); });
      }

      let lastRef = normRef(f.ref.value);
      const filled = {}; // values this form filled in itself, so a new reference can replace them
      function applyRef() {
        if (normRef(f.ref.value) === lastRef) return;
        lastRef = normRef(f.ref.value);
        const info = refInfo(f.ref.value);
        const st = $("#ref-status", root);
        if (info) {
          [["brand", info.brand], ["model", info.model], ["caseInfo", info.caseInfo]].forEach(([k, v]) => {
            if (!v) return;
            if (!f[k].value || f[k].value === filled[k]) { f[k].value = v; filled[k] = v; }
          });
          st.className = "ref-status " + (info.how === "pattern" ? "partial" : "ok");
          st.textContent = info.how === "list" ? `✓ ${info.brand} ${info.model} — filled from the reference`
            : info.how === "mine" ? `✓ ${info.brand} ${info.model} — filled from your past entries`
            : `Brand recognised: ${info.brand}. Add the model once — it'll fill in automatically next time.`;
        } else {
          ["brand", "model", "caseInfo"].forEach((k) => { if (filled[k] && f[k].value === filled[k]) { f[k].value = ""; delete filled[k]; } });
          st.className = "ref-status";
          st.textContent = normRef(f.ref.value).length >= 4 ? "New reference — fill it in once and it'll fill in automatically next time." : "";
        }
        const entry = CAT.find(f.ref.value);
        if (entry) {
          if (look.dial && !entry.options.dial.includes(look.dial)) delete look.dial;
          if (look.strap && !entry.options.strap.includes(look.strap)) delete look.strap;
          showAll = false;
        }
        drawConfig();
        updateHints();
      }
      f.ref.addEventListener("input", applyRef);
      f.ref.addEventListener("change", applyRef);
      ["brand", "model", "buyPrice", "extraCosts", "sellPrice", "sellFees"].forEach((n) => f[n].addEventListener("input", updateHints));

      /* --- photos & videos --- */
      const existing = [...mediaFor(w.id)];
      const removed = new Set();
      function drawPhotos() {
        const items = existing.filter((p) => !removed.has(p.id)).map((p) => ({ key: p.id, src: p.thumb, kind: p.kind, locked: isLockedMedia(w, p) }))
          .concat(pending.map((p, i) => ({ key: "n" + i, src: p.kind === "photo" ? p.url : "", kind: p.kind })));
        $("#photo-row", root).innerHTML = items.length
          ? items.map((p) => `<div class="photo-tile ${p.kind}">${p.src ? `<img src="${p.src}" alt="">` : ""}${p.kind === "video" ? `<span class="play">▶</span>` : ""}${p.locked ? `<span class="lock">🔒</span>` : `<button type="button" class="x" data-rm="${p.key}" aria-label="Remove">×</button>`}</div>`).join("")
          : `<p class="muted" style="margin:0">Add photos and videos of this exact watch — dial, caseback, clasp, papers, and the watch running.</p>`;
        $$("[data-rm]", root).forEach((b) => b.addEventListener("click", () => {
          const k = b.dataset.rm;
          if (k.startsWith("n")) { const p = pending.splice(+k.slice(1), 1)[0]; if (p.url) URL.revokeObjectURL(p.url); }
          else removed.add(k);
          drawPhotos();
        }));
      }
      const queue = (files, hint) => {
        files.filter((file) => kindOf(file, hint)).forEach((file) => {
          const kind = kindOf(file, hint);
          pending.push({ file, kind, url: kind === "photo" ? URL.createObjectURL(file) : "" });
        });
        drawPhotos();
      };
      dropTarget = queue;
      $$("[data-pin]", root).forEach((inp) => inp.addEventListener("change", (e) => { const fl = [...e.target.files]; e.target.value = ""; queue(fl, inp.accept.startsWith("video") ? "video" : "photo"); }));

      function updateHints() {
        const t = { brand: f.brand.value, model: f.model.value, ref: f.ref.value };
        const h = history(t, w.id);
        const mk = marketFor(t);
        const bits = [];
        if (h.paid.length) {
          const paid = h.paid.map((x) => num(x.buyPrice));
          bits.push(`You've bought this ${h.paid.length}× — avg <strong>${money0(avg(paid))}</strong>, last <strong>${money0(paid[0])}</strong> (${fmtDate(h.paid[0].buyDate)}, ${esc(configText(h.paid[0]))}).`);
        }
        if (h.sold.length) bits.push(`You sold it ${h.sold.length}× — avg ${money0(avg(h.sold.map((x) => num(x.sellPrice))))}, avg net ${money0(avg(h.sold.map(profit)))}.`);
        if (mk.soldCount) bits.push(`Market median <strong>sold</strong>: ${money0(mk.median)} (${mk.soldCount} sales, 180 days).`);
        const bp = num(f.buyPrice.value) + num(f.extraCosts.value);
        const bm = bestMedian(t), mb = bm && maxBuy(bm.m.median);
        if (mb && !soldBox.checked) bits.push(`Max buy price for your target: <strong>${money0(mb.max)}</strong>${bp ? ` — you're ${bp <= mb.max ? `<span class="pos">${money0(mb.max - bp)} under</span>` : `<span class="neg">${money0(bp - mb.max)} over</span>`}` : ""}.`);
        $("#ref-hint", root).innerHTML = t.ref || t.model ? bits.join("<br>") : "";
        if (soldBox.checked && f.sellPrice.value) {
          $("#profit-hint", root).innerHTML = `Net profit: <strong>${signed(num(f.sellPrice.value) - num(f.sellFees.value) - bp)}</strong>`;
        } else $("#profit-hint", root).innerHTML = "";
      }
      drawConfig();
      drawPhotos();
      updateHints();

      f.addEventListener("submit", async (e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(f));
        ["buyPrice", "extraCosts", "sellPrice", "sellFees", "askPrice", "dealerPrice"].forEach((k) => (data[k] = data[k] === "" ? "" : num(data[k])));
        Object.keys(data).forEach((k) => typeof data[k] === "string" && (data[k] = data[k].trim()));
        data.ref = data.ref.toUpperCase();
        data.status = soldBox.checked ? "sold" : "stock";
        if (!soldBox.checked) ["sellDate", "sellPrice", "sellFees", "soldVia", "soldTo", "sellPayment", "buyerEmail", "buyerPhone", "buyerAddress"].forEach((k) => (data[k] = ""));
        const { entry, spec } = CAT.resolve({ ref: data.ref, look }, db.refLooks);
        data.look = { dial: spec.dial, strap: spec.strap };
        if (!entry && data.ref) db.refLooks[normRef(data.ref)] = { dial: spec.dial, strap: spec.strap };
        let id = w.id;
        if (isNew) {
          id = uid();
          db.watches.push({ id, created: new Date().toISOString(), checks: [], ...data });
        } else {
          Object.assign(db.watches.find((x) => x.id === w.id), data, { updated: new Date().toISOString() });
        }
        save();
        try {
          for (const pid of removed) await removeMedia(id, pid);
          const files = pending.filter((p) => p.kind === "photo").map((p) => p.file), vids = pending.filter((p) => p.kind === "video").map((p) => p.file);
          const slow = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("slow")), 45000))]);
          if (files.length) await slow(addFiles(id, files, undefined, "photo"));
          if (vids.length) await slow(addFiles(id, vids, undefined, "video"));
          pending.forEach((p) => p.url && URL.revokeObjectURL(p.url));
        } catch { toast("Watch saved, but some files couldn't be stored on this device."); }
        render();
        toast(isNew ? "Watch saved" : data.status === "sold" && !isSold(w) ? "Marked sold" : "Saved");
        try { showWatch(id); } catch (err) { closeSheet(); reportError(err); }
      });
      if (isNew && !w.ref) f.ref.focus();
      else if (sell) f.sellPrice.focus();
      else if (focusBuy) { f.buyPrice.focus(); f.buyPrice.select(); }
    });
  }

  /* ---------- Quick add: one typed or dictated line per watch ---------- */

  const QA_DRAFT = "cig-quickadd-draft";
  /* A short name for a watchlist line that has no brand or model: "Watch blue sub from Mike…" -> "blue sub". */
  const wishGuessTitle = (e) => e.raw.replace(/^\s*(?:watch\s*-?\s*list|watch|remember|wish(?:list)?|want(?:ed)?|follow[\s-]?up(?:\s+on)?|f\/u|interested(?:\s+in)?|keep\s+an\s+eye\s+on|buy\s+later|later)\b\s*:?\s*/i, "")
    .split(/\s(?:from|with|asking|ask|for|at|target|follow|https?:|www\.|\$)|[,;]|\s\d{3}[\s.-]\d{3}/i)[0].replace(/^(?:the|a|an)\s+/i, "").trim().slice(0, 60);
  function openQuickAdd() {
    const QA = window.QuickAdd;
    let draft = "";
    try { draft = localStorage.getItem(QA_DRAFT) || ""; } catch {}
    const choices = {}; // sale line text -> chosen watch id, or "new"
    const kinds = {}; // line text -> "buy" | "wish" when you tap the switch
    let entries = [];
    const stockNow = () => db.watches.filter((w) => !isSold(w));
    const ctx = () => ({
      lookup: refInfo,
      knownRefs: new Set(db.watches.map((w) => normRef(w.ref)).filter(Boolean)),
      stock: stockNow(),
      today: today(),
    });
    const moneyTxt = (v) => (v == null || v === "" ? "" : money0(v));

    openSheet("Quick add", `
      <p class="muted" style="margin-top:0">One line per watch. Type it, or tap the <strong>microphone</strong> on your keyboard and say it. Fill in the rest later.</p>
      <textarea id="qa-text" class="qa-text" rows="4" autocapitalize="sentences" placeholder="Bought 126610LN serial 7X4Q1A2B full set $11,200 from Mike, wire&#10;Sold the Avenger GMT for $3,400 to Carlos, Zelle">${esc(draft)}</textarea>
      <div id="qa-preview" class="qa-preview" aria-live="polite"></div>
      <div class="actions">
        <button type="button" class="btn" data-close>Cancel</button>
        <button type="button" class="btn primary" id="qa-save" disabled>Save</button>
      </div>
      <details class="qa-help"><summary>What you can say</summary>
        <ul>
          <li><strong>Bought</strong> or <strong>Sold</strong> starts the line.</li>
          <li>The <strong>reference</strong> (126610LN) fills in brand, model and case. For a sale you can just name the watch: "the Avenger", "the sub".</li>
          <li><strong>Prices:</strong> $11,200 · 11.2k · "for 11200". Also "fees 40", "shipping 25", "plus 300 service".</li>
          <li><strong>serial</strong> 7X4Q1A2B · <strong>from</strong> Mike · <strong>to</strong> Carlos · year 2023</li>
          <li>Full set / papers only / box only / watch only · unworn · wire, Zelle, cash, card, PayPal · eBay, Chrono24, Instagram</li>
          <li>Dates: yesterday · 12/3 · Dec 3 (otherwise today)</li>
          <li><strong>Watch</strong> starts a watchlist line (to buy later): "Watch Seamaster blue from Mike asking 3k, follow up Friday". A line that doesn't say <strong>bought</strong> is never added to your stock — you pick.</li>
          <li>Sold one that isn't in the app? Add what you paid: "Sold Omega Speedmaster for 6200, paid 5100, to Leo".</li>
        </ul>
      </details>
    `, (root) => {
      const ta = $("#qa-text", root), box = $("#qa-preview", root), saveBtn = $("#qa-save", root);
      const optionFor = (w) => `${label(w)}${w.ref ? " · " + w.ref : ""}${w.serial ? " · ••" + String(w.serial).slice(-4) : ""}${!blankVal(w.buyPrice) ? " · paid " + money0(w.buyPrice) : ""}`;

      function draw() {
        try { localStorage.setItem(QA_DRAFT, ta.value); } catch {}
        const c = ctx();
        entries = QA.split(ta.value).map((line) => QA.parse(line, c));
        entries.forEach((e) => { if (e.kind !== "sale" && kinds[e.raw]) e.kind = kinds[e.raw]; });
        let ready = 0;
        box.innerHTML = entries.map((e, i) => {
          const f = e.f;
          const chips = [];
          const add = (k, v) => v && chips.push(`<span class="qa-chip"><span>${k}</span>${esc(v)}</span>`);
          let head = "", warn = "", picker = "";
          const toggle = e.kind === "sale" ? "" : `<div class="qa-type" role="group" aria-label="Bought or watchlist">
              <button type="button" data-kind="buy" data-i="${i}" aria-pressed="${e.kind === "buy"}">I bought it</button>
              <button type="button" data-kind="wish" data-i="${i}" aria-pressed="${e.kind === "wish"}">Watchlist</button></div>`;
          if (e.kind === "unsure") {
            head = `${esc(label(f).replace("Untitled watch", "") || wishGuessTitle(e) || "Watch")}${f.ref ? ` <span class="muted">${esc(f.ref)}</span>` : ""}`;
            warn = "Did you buy this, or is it one to buy later? Tap one.";
            add("Price", moneyTxt(f.buyPrice ?? f.ask ?? f.target)); add("Set", f.set); add("Case", f.caseInfo);
          } else if (e.kind === "wish") {
            if (f.ask === undefined && f.buyPrice !== undefined) f.ask = f.buyPrice;
            head = `<span class="qa-kind wish">Watchlist</span> ${esc(label(f).replace("Untitled watch", "") || wishGuessTitle(e) || "Watch to follow up")}${f.ref ? ` <span class="muted">${esc(f.ref)}</span>` : ""}`;
            add("Asking", moneyTxt(f.ask)); add("Target", moneyTxt(f.target)); add("Who", f.buyFrom); add("Phone", e.phone);
            add("Follow up", e.date && fmtDate(e.date)); add("Link", e.link && "✓");
            ready++;
          } else if (e.kind === "buy") {
            if (f.buyPrice === undefined && (f.target !== undefined || f.ask !== undefined)) f.buyPrice = f.target ?? f.ask;
            head = `<span class="qa-kind buy">Bought</span> ${esc(label(f))}${f.ref ? ` <span class="muted">${esc(f.ref)}</span>` : ""}`;
            add("Paid", moneyTxt(f.buyPrice)); add("Extra", moneyTxt(f.extraCosts)); add("From", f.buyFrom); add("Serial", f.serial); add("Case", f.caseInfo);
            add("Year", f.year); add("Set", f.set); add("Condition", f.condition); add("Paid by", f.buyPayment); add("Date", e.date && fmtDate(e.date));
            if (!f.brand && !f.model && !f.ref) warn = "I couldn't tell which watch — add the reference or the brand and model.";
            ready++;
          } else {
            const ids = e.match?.ids || [];
            const key = e.raw;
            if (!(key in choices)) {
              if (e.flip) {
                // "bought for X, sold for Y": only reuse a stock watch if it's clearly this one (same serial or same price paid).
                const same = [...ids, ...(e.match?.others || [])].map((id) => db.watches.find((x) => x.id === id))
                  .find((x) => x && ((f.serial && normRef(x.serial) === normRef(f.serial)) || (!blankVal(x.buyPrice) && num(x.buyPrice) === num(f.buyPrice))));
                choices[key] = same ? same.id : "new";
              } else choices[key] = ids.length === 1 ? ids[0] : ids.length ? "" : "new";
            }
            const pick = choices[key];
            const w = db.watches.find((x) => x.id === pick);
            const stock = stockNow();
            const top = [...ids, ...(e.match?.others || [])].map((id) => stock.find((x) => x.id === id)).filter(Boolean);
            picker = `<label class="qa-pick">Which watch?
              <select data-pick="${i}">
                ${pick === "" ? `<option value="" selected>Pick which one…</option>` : ""}
                ${top.length ? `<optgroup label="Best matches">${top.map((x) => `<option value="${x.id}" ${x.id === pick ? "selected" : ""}>${esc(optionFor(x))}</option>`).join("")}</optgroup>` : ""}
                <optgroup label="All in stock">${stock.filter((x) => !top.includes(x)).sort((p, q) => label(p).localeCompare(label(q))).map((x) => `<option value="${x.id}" ${x.id === pick ? "selected" : ""}>${esc(optionFor(x))}</option>`).join("")}</optgroup>
                <option value="new" ${pick === "new" ? "selected" : ""}>Not in the app — add it as bought &amp; sold</option>
              </select></label>`;
            const name = w ? label(w) : label(f);
            head = `<span class="qa-kind sale">Sold</span> ${esc(name)}${(w?.ref || f.ref) ? ` <span class="muted">${esc(w?.ref || f.ref)}</span>` : ""}`;
            add("Sold for", moneyTxt(f.sellPrice)); add("Fees", moneyTxt(f.sellFees)); add("To", f.soldTo); add("Paid by", f.sellPayment);
            add("Via", f.soldVia); add("Date", e.date && fmtDate(e.date));
            if (pick === "new") add("Paid", moneyTxt(f.buyPrice));
            const cost = w ? costBasis(w) + (blankVal(w.buyPrice) && !blankVal(f.buyPrice) ? num(f.buyPrice) : 0) : (blankVal(f.buyPrice) ? null : num(f.buyPrice));
            if (!blankVal(f.sellPrice) && cost != null && (w ? !(blankVal(w.buyPrice) && blankVal(f.buyPrice)) : true)) add("Profit", money0(num(f.sellPrice) - num(f.sellFees) - cost));
            if (pick === "") warn = "Two or more watches match — pick which one you sold.";
            else if (blankVal(f.sellPrice)) warn = "No sale price yet — fill it in later.";
            else if (pick === "new" && blankVal(f.buyPrice)) warn = "Not in the app, and no price paid — add it later so profit is right (or say \"paid 2800\").";
            else if (w && blankVal(w.buyPrice) && blankVal(f.buyPrice)) warn = "This watch has no price paid yet — add it so profit is right.";
            if (pick !== "") ready++;
          }
          const low = ["buyPrice", "sellPrice"].filter((k) => !blankVal(f[k]) && num(f[k]) < 100);
          if (low.length) warn = `${low.map((k) => money0(f[k])).join(" and ")} looks low for a watch — check the amount before saving.${warn ? " " + warn : ""}`;
          return `<div class="qa-item">${toggle}${head ? `<div class="qa-head">${head}</div>` : ""}${chips.length ? `<div class="qa-chips">${chips.join("")}</div>` : ""}${picker}${warn ? `<div class="qa-warn">${esc(warn)}</div>` : ""}</div>`;
        }).join("");
        // Save never silently does nothing: if a watch still needs an answer, tapping it points you there.
        saveBtn.disabled = !entries.length;
        saveBtn.dataset.waiting = ready !== entries.length ? "1" : "";
        saveBtn.textContent = entries.length > 1 ? `Save ${entries.length}` : "Save";
        $$("[data-pick]", box).forEach((s) => s.addEventListener("change", () => { choices[entries[+s.dataset.pick].raw] = s.value; draw(); }));
        $$("[data-kind]", box).forEach((b) => b.addEventListener("click", () => { kinds[entries[+b.dataset.i].raw] = b.dataset.kind; draw(); }));
      }
      let timer;
      ta.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(draw, 150); });
      draw();
      if (!draft) setTimeout(() => ta.focus(), 60);

      saveBtn.addEventListener("click", () => {
        if (saveBtn.dataset.waiting) {
          const item = $$(".qa-item", box).find((el) => el.querySelector(".qa-warn") && (el.querySelector('.qa-type [aria-pressed="true"]') === null || el.querySelector("select")?.value === ""));
          const target = item || $(".qa-item", box);
          target?.scrollIntoView({ behavior: "smooth", block: "center" });
          target?.classList.remove("qa-flash"); void target?.offsetWidth; target?.classList.add("qa-flash");
          toast(target?.querySelector("select") ? "Pick which watch you sold first (highlighted)." : "Tap “I bought it” or “Watchlist” on the highlighted watch first.");
          return;
        }
        const before = JSON.stringify(db.watches);
        const now = new Date().toISOString();
        const str = (v) => (v == null ? "" : String(v));
        const price = (v) => (v == null || v === "" ? "" : num(v));
        const looks = (ref) => { const { spec } = CAT.resolve({ ref, look: {} }, db.refLooks); return { dial: spec.dial, strap: spec.strap }; };
        const note = (old, raw) => [str(old).trim(), `Quick add: ${raw}`].filter(Boolean).join("\n");
        let added = 0, sold = 0, wished = 0;
        const touched = [];
        for (const e of entries) {
          const f = e.f;
          const base = { brand: str(f.brand), model: str(f.model), ref: str(f.ref).toUpperCase(), caseInfo: str(f.caseInfo), serial: str(f.serial), year: str(f.year),
            condition: str(f.condition), set: str(f.set), buyFrom: str(f.buyFrom), buyPayment: str(f.buyPayment), buyPrice: price(f.buyPrice), extraCosts: price(f.extraCosts) };
          if (e.kind === "wish") {
            if (f.ask === undefined && f.buyPrice !== undefined) f.ask = f.buyPrice;
            db.wishlist.push({ id: uid(), created: now, title: (base.brand || base.model) ? "" : wishGuessTitle(e), brand: base.brand, model: base.model, ref: base.ref,
              contact: base.buyFrom, phone: str(e.phone), link: str(e.link), ask: price(f.ask), target: price(f.target), followUp: e.date || "", notes: e.raw });
            wished++;
            continue;
          }
          if (e.kind === "buy") {
            const w = { id: uid(), created: now, checks: [], status: "stock", buyDate: e.date || today(), ...base, look: looks(base.ref), notes: note("", e.raw) };
            db.watches.push(w); touched.push(w.id); added++;
            continue;
          }
          const sale = { status: "sold", sellDate: e.date || today(), sellPrice: price(f.sellPrice), sellFees: price(f.sellFees), soldTo: str(f.soldTo), sellPayment: str(f.sellPayment), soldVia: str(f.soldVia) };
          const pick = choices[e.raw];
          const w = pick && pick !== "new" && db.watches.find((x) => x.id === pick);
          if (w) {
            Object.assign(w, sale, { updated: now, notes: note(w.notes, e.raw) });
            if (blankVal(w.buyPrice) && !blankVal(base.buyPrice)) w.buyPrice = base.buyPrice;
            if (!w.serial && base.serial) w.serial = base.serial;
            touched.push(w.id);
          } else {
            const nw = { id: uid(), created: now, checks: [], buyDate: e.flip ? (e.date || today()) : "", ...base, look: looks(base.ref), ...sale, notes: note("", e.raw) };
            db.watches.push(nw); touched.push(nw.id);
          }
          sold++;
        }
        save();
        try { localStorage.removeItem(QA_DRAFT); } catch {}
        closeSheet();
        render();
        const parts = [added && `${added} bought`, sold && `${sold} sold`, wished && `${wished} to watchlist`].filter(Boolean).join(", ");
        toast(`Saved: ${parts}`, {
          ms: 7000,
          action: { label: "Undo", fn: () => { db.watches = JSON.parse(before); save(); render(); toast("Undone"); } },
        });
      });
    });
  }

  /* ---------- Market comps ---------- */

  function renderMarket() {
    view.innerHTML = `
      <div class="section-head"><div><div class="eyebrow">Market</div><h1>What watches actually sell for</h1></div>
        <button class="btn" id="add-comp">Log a comp</button></div>
      <div class="note">
        <strong>Sold ≠ asking.</strong> Only completed sales count toward the market median. Asking prices you log are kept apart
        and shown for comparison, so you can see the gap between what dealers ask and what watches really go for.
        Your own sales of the same reference count as sold comps too.
      </div>
      <div class="search" style="margin-top:12px">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input type="search" id="mq" placeholder="Reference or model, e.g. 126610LN" value="${esc(ui.mq)}" autocomplete="off" aria-label="Look up a watch">
      </div>
      <div id="mresult"></div>
    `;
    const mq = $("#mq");
    mq.addEventListener("input", () => { ui.mq = mq.value; drawMarket(); });
    $("#add-comp").addEventListener("click", () => editComp(guessFromQuery(ui.mq)));
    drawMarket();
  }

  function guessFromQuery(q) {
    if (!normRef(q)) return {};
    const info = refInfo(q);
    return info ? { brand: info.brand, model: info.model, ref: info.ref || q.trim() } : { ref: q.trim() };
  }

  /* Only sources that show COMPLETED sales. Asking-price sites (Chrono24, dealer sites, eBay active listings) are not comps. */
  function soldLinks(q, median) {
    const enc = encodeURIComponent(q);
    const floor = median ? `&_udlo=${Math.floor((median * 0.4) / 100) * 100}` : "";
    return `<div class="links">
      <a class="btn small primary" target="_blank" rel="noopener" href="https://www.ebay.com/sch/i.html?_nkw=${enc}&_sacat=31387&LH_Sold=1&LH_Complete=1&_sop=13${floor}">eBay — sold listings</a>
    </div>`;
  }

  /* For-sale listings. These are ASKING prices — shown separately and never mixed into sold comps. */
  function askLinks(q, brand, median) {
    const enc = encodeURIComponent(q);
    const named = encodeURIComponent(`${brand ? brand + " " : ""}${q}`);
    const floor = median ? `&_udlo=${Math.floor((median * 0.4) / 100) * 100}` : "";
    return `<div class="links">
      <a class="btn small" target="_blank" rel="noopener" href="https://www.chrono24.com/search/index.htm?query=${enc}">Chrono24</a>
      <a class="btn small" target="_blank" rel="noopener" href="https://www.ebay.com/sch/i.html?_nkw=${enc}&_sacat=31387&LH_BIN=1&_sop=15${floor}">eBay — Buy It Now</a>
      <a class="btn small" target="_blank" rel="noopener" href="https://www.facebook.com/marketplace/search/?query=${named}">Facebook Marketplace</a>
      <a class="btn small" target="_blank" rel="noopener" href="https://www.google.com/search?q=${encodeURIComponent("site:reddit.com/r/Watchexchange " + q)}">Reddit r/Watchexchange</a>
      <a class="btn small" target="_blank" rel="noopener" href="https://www.google.com/search?tbm=shop&q=${named}">Google Shopping</a>
    </div>`;
  }

  function drawMarket() {
    const out = $("#mresult");
    const q = ui.mq.trim();
    if (!q) {
      const groups = new Map();
      db.comps.forEach((c) => {
        const k = normRef(c.ref) || fold(c.brand + " " + c.model);
        if (!groups.has(k)) groups.set(k, c);
      });
      const rows = [...groups.values()].map((c) => ({ c, m: marketFor(c) })).sort((a, b) => b.m.soldCount - a.m.soldCount);
      const famSeen = new Set();
      const guide = CAT.REFS.filter((r) => (famSeen.has(r.family) ? false : famSeen.add(r.family)));
      out.innerHTML = `
        ${rows.length ? `<div class="section"><h3>References you track · last 180 days</h3><div class="list">${rows.map(({ c, m }) => `
          <button class="item" type="button" data-q="${esc(c.ref || label(c))}">
            <div class="thumb">${refThumb(c.ref, c.brand)}</div>
            <div class="item-main"><div class="title">${esc(label(c))}</div><div class="meta">${esc(c.ref || "")}</div>
              <div class="meta">${m.soldCount} sold${m.askingCount ? ` · asking ${money0(m.askingMedian)}` : ""}${m.median && m.askingMedian ? ` · asking is ${pct((m.askingMedian - m.median) / m.median)} above sold` : ""}</div></div>
            <div class="right"><div class="big">${money0(m.median)}</div><div class="meta">median sold</div></div>
          </button>`).join("")}</div></div>`
          : `<div class="empty section">No comps logged yet. Search a reference, check the sold listings, and log the real sale prices you find.</div>`}
        <div class="section">
          <h3>Reference guide — configurations</h3>
          <p class="muted" style="margin-top:0">Built-in references and the dials and bracelets/straps each one comes in.</p>
          <div class="list">${guide.map((r) => {
            const fam = CAT.family(r);
            const n = fam.reduce((t, x) => t + CAT.configurations(x).length, 0);
            return `<button class="item" type="button" data-guide="${esc(r.family)}"><div class="thumb">${refThumb(r.ref, r.brand)}</div>
              <div class="item-main"><div class="title">${esc(r.brand)} ${esc(r.model.replace(/ \(.*\)$/, ""))}</div><div class="meta">${fam.map((x) => esc(x.ref)).join(" · ")}</div></div>
              <div class="right"><div class="meta">${n} config${n > 1 ? "s" : ""}</div></div></button>`;
          }).join("")}</div>
        </div>`;
      $$("[data-q]", out).forEach((a) => a.addEventListener("click", () => { ui.mq = a.dataset.q; $("#mq").value = ui.mq; drawMarket(); }));
      $$("[data-guide]", out).forEach((t) => t.addEventListener("click", () => showFamily(t.dataset.guide)));
      return;
    }

    const target = guessFromQuery(q);
    const entry = CAT.find(q);
    const known = !!entry || CAT.REFDB.lookup(q)?.how === "list" || db.comps.some((c) => normRef(c.ref) === normRef(q)) || db.watches.some((w) => normRef(w.ref) === normRef(q));
    const longer = [...CAT.REFDB.refs, ...db.watches.map((w) => w.ref), ...db.comps.map((c) => c.ref)].some((r) => r && normRef(r).startsWith(normRef(q)) && normRef(r) !== normRef(q));
    const isSerial = db.watches.some((w) => w.serial && normRef(w.serial) === normRef(q));
    const exactRef = known || (!isSerial && /\d/.test(q) && normRef(q).length >= 5 && !longer);
    let comps, m90, m180, mAll;
    if (exactRef) {
      m90 = marketFor(target, { days: 90 });
      m180 = marketFor(target, { days: 180 });
      mAll = marketFor(target, { days: 0 });
      comps = mAll.comps;
    } else {
      comps = db.comps.filter((c) => matches(fold([c.brand, c.model, c.ref, c.source, c.notes].join(" ")) + " " + normRef(c.ref), q))
        .sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    }
    const stat = (t, mk) => `<div class="card stat"><div class="label">${t}</div><div class="value">${money0(mk.median)}</div><div class="sub">${mk.soldCount} sold${mk.soldCount ? ` · ${money0(mk.low)}–${money0(mk.high)}` : ""}</div></div>`;
    const mineHist = exactRef ? history(target) : null;

    out.innerHTML = `
      <div class="section">
        ${exactRef ? `<div class="market-head">
          <div><div class="brand-line">${esc(target.brand || "")}</div><h2>${esc(target.model || "")} <span class="ref">${esc(target.ref || q)}</span></h2>
          ${entry ? `<p class="muted" style="margin:4px 0 0">${esc(entry.note)}</p>` : ""}
          ${entry ? `<button class="linkbtn" id="see-cfg">See every configuration</button>` : ""}</div>
        </div>
        <div class="card snapshot" id="snapshot"></div>
        <div class="stats" style="margin-top:12px" ${mAll.soldCount || mAll.askingCount ? "" : "hidden"}>
            ${stat("Median sold · 90 days", m90)}
            ${stat("Median sold · 180 days", m180)}
            ${stat("Median sold · all time", mAll)}
            <div class="card stat"><div class="label">Median asking</div><div class="value">${m180.askingCount ? money0(m180.askingMedian) : "—"}</div>
              <div class="sub">${m180.askingCount ? `${m180.askingCount} listings${m180.median ? " · " + pct((m180.askingMedian - m180.median) / m180.median) + " above sold" : ""}` : "none logged"}</div></div>
          </div>
          ${mineHist && mineHist.paid.length ? `<div class="note" style="margin-top:10px">You've paid ${mineHist.paid.map((x) => money0(num(x.buyPrice))).slice(0, 6).join(", ")}${mineHist.paid.length > 6 ? "…" : ""} for this reference (most recent first).</div>` : ""}`
        : `${(() => {
            const k = normRef(q);
            const hits = k.length >= 4 ? db.watches.filter((w) => w.serial && normRef(w.serial) === k && w.ref) : [];
            return hits.length ? `<div class="card serial-hit"><div class="muted" style="font-size:13px">Serial ${esc(q)} is your</div>
              <div class="detail-title" style="font-size:20px">${esc(label(hits[0]))} <span class="ref">${esc(hits[0].ref)}</span></div>
              <div class="row-actions" style="margin-top:10px"><button type="button" class="btn small primary" data-suggest="${esc(hits[0].ref)}">See market for ${esc(hits[0].ref)}</button>
              <button type="button" class="btn small" data-openwatch="${esc(hits[0].id)}">Open this watch</button></div></div>` : "";
          })()}<h2>Comps matching “${esc(q)}”</h2><p class="muted" style="margin:4px 0 0;font-size:13px">Market works by <strong>reference number</strong> (the model, e.g. 126610LN). To find a watch by serial, use the search in Inventory.</p>${(() => {
            const k = normRef(q);
            if (k.length < 4) return "";
            const refs = [...new Set([...CAT.REFDB.refs, ...db.watches.map((w) => w.ref), ...db.comps.map((c) => c.ref)].filter((r) => r && normRef(r).startsWith(k) && normRef(r) !== k))].slice(0, 8);
            return refs.length ? `<div class="suggest"><span class="muted">Did you mean:</span> ${refs.map((r) => `<button type="button" class="chip" data-suggest="${esc(r)}">${esc(r)}</button>`).join("")}</div>` : "";
          })()}`}
      </div>
      ${exactRef ? `<div class="section card plan" id="plan"></div>` : ""}
      <div class="section">
        <h3>Check real sold prices</h3>
        ${soldLinks(q, (m90?.median || m180?.median))}
        <div class="note" style="margin-top:8px"><strong>Sold only.</strong> The eBay button shows completed sales for this reference, newest first, in Wristwatches${m180?.median ? ", hiding cheap results like straps and boxes" : ""}.
          If a result says <strong>“Best offer accepted”</strong>, the price shown is what the seller <em>asked</em> — eBay hides what it really sold for, which is usually lower. <strong>Skip those results</strong> unless you know the actual price.
          Chrono24 and dealer sites show watches <em>for sale</em>, so they're listed separately below under <strong>What sellers are asking</strong>.</div>
      </div>
      <div class="section">
        <h3>What sellers are asking</h3>
        ${askLinks(q, target.brand, (m90?.median || m180?.median))}
        <div class="note ask-note" style="margin-top:8px"><strong>For sale — not sold.</strong> These show what sellers are <em>asking</em> right now. Log them as <strong>Asking</strong> below: they're kept separate and never change your market median or max buy price — they show how far asks sit above real sales.</div>
      </div>
      <form class="section card form" id="quick" autocomplete="off" novalidate>
        <h3 style="margin:0" id="quick-title">Add the prices you just looked up</h3>
        <div class="chips" role="radiogroup" aria-label="Sold or asking">
          <button type="button" class="chip" data-qkind="sold" aria-pressed="true">Sold prices</button>
          <button type="button" class="chip" data-qkind="asking" aria-pressed="false">Asking prices</button>
        </div>
        <label><span id="quick-label">Sold prices</span><input name="prices" inputmode="decimal" placeholder="e.g. 13,100  12,950  13,300"></label>
        <div class="grid2">
          <label>Source<select name="source">${options(SOURCES, "eBay (sold)")}</select></label>
          <label><span id="quick-date">Date sold</span><input type="date" name="date" value="${today()}"></label>
        </div>
        <div class="actions" style="position:static;background:none;padding:0"><button type="submit" class="btn primary">Add sold prices</button></div>
      </form>
      <div class="section">
        <div class="section-head"><h3 style="margin:0">Logged comps (${comps.length})</h3><button class="btn small" id="add-comp-2">Log a comp</button></div>
        ${comps.length ? `<div class="list">${comps.map(compHTML).join("")}</div>` : `<div class="empty">No comps logged for this yet.</div>`}
      </div>
    `;
    $("#add-comp-2").addEventListener("click", () => editComp(target));
    $$("[data-openwatch]", out).forEach((b) => b.addEventListener("click", () => showWatch(b.dataset.openwatch)));
    $$("[data-suggest]", out).forEach((b) => b.addEventListener("click", () => { ui.mq = b.dataset.suggest; $("#mq").value = ui.mq; drawMarket(); window.scrollTo({ top: 0 }); }));
    if (exactRef) { drawPlan(target); drawSnapshot(target); }
    let qkind = "sold";
    $$("[data-qkind]", out).forEach((b) => b.addEventListener("click", () => {
      qkind = b.dataset.qkind;
      $$("[data-qkind]", out).forEach((x) => x.setAttribute("aria-pressed", x === b));
      const f = $("#quick");
      f.source.innerHTML = options(qkind === "sold" ? SOURCES : ASK_SOURCES, qkind === "sold" ? "eBay (sold)" : "Chrono24 listing");
      $("#quick-label").textContent = qkind === "sold" ? "Sold prices" : "Asking prices";
      $("#quick-date").textContent = qkind === "sold" ? "Date sold" : "Date seen";
      f.classList.toggle("asking", qkind === "asking");
    }));
    $("#quick").addEventListener("submit", (e) => {
      e.preventDefault();
      const f = e.target;
      const prices = (f.prices.value.match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g) || []).map((x) => num(x)).filter((x) => x > 0);
      if (!prices.length) { toast("Type one or more prices first."); return; }
      const ref = (target.ref || q).toUpperCase();
      prices.forEach((price) => db.comps.push({ id: uid(), created: new Date().toISOString(), kind: qkind, ref, brand: target.brand || "", model: target.model || "", price, date: f.date.value || today(), source: f.source.value, condition: "", set: "", link: "", notes: "" }));
      save(); drawMarket();
      toast(`${prices.length} ${qkind === "sold" ? "sold" : "asking"} price${prices.length > 1 ? "s" : ""} added`);
    });
    $("#see-cfg")?.addEventListener("click", () => showFamily(entry.family, entry.ref));
    $$(".item[data-comp]", out).forEach((b) => b.addEventListener("click", () => editComp(db.comps.find((c) => c.id === b.dataset.comp))));
  }

  /* ---------- Live market data (your Cloudflare helper) ---------- */
  const liveOn = () => !!(db.settings.helperUrl && db.settings.helperCode);
  const liveMem = new Map();
  const LIVE_TTL = 6 * 60 * 60 * 1000;
  async function helperGet(path) {
    const base = db.settings.helperUrl.replace(/\/+$/, "");
    const res = await withTimeout(fetch(base + path, { headers: { "X-Access-Code": db.settings.helperCode } }), 20000, null);
    if (!res) throw new Error("The helper didn't answer in time.");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Helper error ${res.status}`);
    return data;
  }
  async function liveLookup(target, fresh = false) {
    const ref = (target.ref || "").toUpperCase();
    const key = "live:" + normRef(ref);
    if (!fresh) {
      const m = liveMem.get(key);
      if (m && Date.now() - m.at < LIVE_TTL) return m.data;
      try { const s = JSON.parse(localStorage.getItem(key) || "null"); if (s && Date.now() - s.at < LIVE_TTL) { liveMem.set(key, s); return s.data; } } catch {}
    }
    const data = await helperGet(`/lookup?ref=${encodeURIComponent(ref)}&brand=${encodeURIComponent(target.brand || "")}${fresh ? "&fresh=1" : ""}`);
    const rec = { at: Date.now(), data };
    liveMem.set(key, rec);
    try { localStorage.setItem(key, JSON.stringify(rec)); } catch {}
    return data;
  }

  /* One-glance answer for a reference: what sellers ask, what it really sells for, what to pay. */
  function drawSnapshot(target, live, liveState) {
    const box = $("#snapshot");
    if (!box) return;
    if (live === undefined && liveOn()) {
      // show what we have now, then fill in live prices
      drawSnapshot(target, null, "loading");
      liveLookup(target).then((d) => { if ($("#snapshot") === box) drawSnapshot(target, d, "ok"); })
        .catch((e) => { if ($("#snapshot") === box) drawSnapshot(target, null, e.message); });
      return;
    }
    const m180 = marketFor(target);
    const bm = bestMedian(target);
    const mb = bm && maxBuy(bm.m.median);
    const p = buyPlan();
    const eb = live?.ebay && live.ebay.count ? live.ebay : null;
    const ask = eb ? eb.median : m180.askingCount ? m180.askingMedian : null;
    const askSub = eb ? `eBay now · ${eb.count} listing${eb.count > 1 ? "s" : ""}${m180.askingCount ? ` · your logs ${money0(m180.askingMedian)}` : ""}`
      : ask ? `median of ${m180.askingCount} logged listing${m180.askingCount > 1 ? "s" : ""}` : liveState === "loading" ? "checking eBay…" : "log asks from the links below";
    const sell = bm ? bm.m.median : null;
    const tile = (label, val, sub, cls = "") => `<div class="snap-tile ${cls}"><div class="label">${label}</div><div class="snap-val">${val}</div><div class="sub">${sub}</div></div>`;
    box.innerHTML = `
      <h3 style="margin:0 0 10px">Market snapshot</h3>
      <div class="snap-row">
        ${tile("Sellers ask", ask ? money0(ask) : liveState === "loading" ? "…" : "—", askSub)}
        ${tile("Actually sells", sell ? money0(sell) : "—", sell ? `median of ${bm.m.soldCount} sale${bm.m.soldCount > 1 ? "s" : ""} · ${bm.days} days` : "log sold prices below")}
        ${tile("Buy at or below", mb ? money0(mb.max) : "—", mb ? (p.profit ? `for ${money0(p.profit)} profit` : "break-even — set your profit") : "needs sold prices", "buy")}
      </div>
      ${!ask && !sell && liveState !== "loading" ? `<div class="snap-empty"><strong>No prices for ${esc(target.ref || "this reference")} yet.</strong>
          Tap below, note a few recent sale prices (skip "Best offer accepted"), then add them under <em>Add the prices you just looked up</em>.
          <div class="row-actions" style="margin-top:8px"><a class="btn small primary" target="_blank" rel="noopener" href="https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(target.ref || "")}&_sacat=31387&LH_Sold=1&LH_Complete=1&_sop=13">eBay — sold listings</a>
          <button type="button" class="btn small" id="go-quick">Add prices</button></div></div>` : ""}
      ${ask && sell ? `<p class="snap-gap">Sellers are asking <strong>${pct(Math.abs(ask - sell) / sell)} ${ask >= sell ? "above" : "below"}</strong> what it really sells for (${ask >= sell ? "+" : "−"}${money0(Math.abs(ask - sell))}).</p>` : ""}
      ${mb && !p.profit && !p.fee ? `<p class="snap-gap">Set your selling fees and target profit in <strong>What to pay</strong> below to get your true buy price.</p>` : ""}
      ${eb ? `<details class="live-list"><summary>Cheapest on eBay right now (${eb.count} listing${eb.count > 1 ? "s" : ""}, ${money0(eb.low)}–${money0(eb.high)})</summary>
          <div class="list">${eb.cheapest.slice(0, 6).map((it) => `<a class="item live-item" href="${esc(it.url)}" target="_blank" rel="noopener">
            <div class="thumb">${it.image ? `<img class="pic photo" src="${esc(it.image)}" alt="" loading="lazy">` : `<div class="ph ph-sm"><span>e</span></div>`}</div>
            <div class="item-main"><div class="title live-title">${esc(it.title)}</div><div class="meta">${esc(it.condition)}</div></div>
            <div class="right"><div class="big">${money0(it.price)}</div><div class="meta">asking</div></div></a>`).join("")}</div>
        </details>` : ""}
      ${liveOn() ? `<div class="live-foot">${liveState === "loading" ? "Checking eBay…" : liveState === "ok" ? (eb ? `Live eBay prices · updated ${esc(fmtWhen(live?.fetched))}` : live?.errors?.some((x) => /keys not set/i.test(x)) ? "Live eBay prices: eBay keys not added yet" : live?.errors?.length ? `<span class="neg">${esc(live.errors[0])}</span>` : "No eBay listings found for this reference right now") : liveState ? `<span class="neg">Live prices unavailable: ${esc(liveState)}</span>` : ""}
          ${liveState !== "loading" ? `<button type="button" class="linkbtn" id="live-refresh">Refresh</button>` : ""}</div>`
        : `<p class="snap-gap">Want these filled in automatically? Turn on <a href="#settings">Live market data</a> in Business.</p>`}`;
    $("#go-quick", box)?.addEventListener("click", () => { const f = $("#quick"); f?.scrollIntoView({ behavior: "smooth", block: "start" }); setTimeout(() => f?.prices?.focus(), 400); });
    $("#live-refresh", box)?.addEventListener("click", () => {
      drawSnapshot(target, null, "loading");
      liveLookup(target, true).then((d) => drawSnapshot(target, d, "ok")).catch((e) => drawSnapshot(target, null, e.message));
    });
  }

  function drawPlan(target) {
    drawSnapshot(target, liveMem.get("live:" + normRef(target.ref || ""))?.data ?? null, liveMem.has("live:" + normRef(target.ref || "")) ? "ok" : undefined);
    const box = $("#plan");
    if (!box) return;
    const bm = bestMedian(target);
    const mb = bm && maxBuy(bm.m.median);
    const p = buyPlan();
    box.innerHTML = `
      <h3 style="margin:0 0 8px">What to pay</h3>
      ${mb ? `<div class="plan-out">
          <div><div class="label">Max buy price</div><div class="plan-max">${money0(mb.max)}</div></div>
          <div class="muted">Based on ${bm.days}-day median sold <strong>${money0(bm.m.median)}</strong> (${bm.m.soldCount} sale${bm.m.soldCount > 1 ? "s" : ""}). Break-even ${money0(mb.breakEven)}.</div>
        </div>` : `<p class="muted" style="margin:0 0 8px">Add a few sold prices below to see the most you should pay.</p>`}
      <div class="grid3" style="margin-top:10px">
        <label>Selling fees %<input data-plan="planFeePct" inputmode="decimal" value="${p.fee || ""}" placeholder="0"></label>
        <label>Shipping &amp; other $<input data-plan="planShip" inputmode="decimal" value="${p.ship || ""}" placeholder="0"></label>
        <label>Target profit $<input data-plan="planProfit" inputmode="decimal" value="${p.profit || ""}" placeholder="0"></label>
      </div>`;
    $$("[data-plan]", box).forEach((inp) => inp.addEventListener("change", () => { db.settings[inp.dataset.plan] = inp.value; save(); drawPlan(target); }));
  }

  function showFamily(fam, highlightRef) {
    const refs = CAT.REFS.filter((r) => r.family === fam);
    const first = refs[0];
    openSheet(`${first.brand} ${first.model.replace(/ \(.*\)$/, "")}`, `
      <p class="muted" style="margin-top:0">Use this to confirm the reference on the papers matches the watch in hand — dial and bracelet or strap.</p>
      ${refs.map((r) => `
        <div class="section ${r.ref === highlightRef ? "hl" : ""}">
          <div class="section-head" style="margin-bottom:6px"><h2 class="ref">${esc(r.ref)}</h2><button class="btn small" data-mq="${esc(r.ref)}">Market</button></div>
          <p class="muted" style="margin:0 0 8px">${esc(r.note)}</p>
          <div class="cfg-chips">${CAT.configurations(r).map((c) => {
            const owned = db.watches.filter((w) => !isSold(w) && normRef(w.ref) === normRef(r.ref) && lookOf(w).spec.dial === c.dial && lookOf(w).spec.strap === c.strap).length;
            return `<span class="cfg-chip">${dialDot(c.dial)}${esc(CAT.DIALS[c.dial].label)} · ${esc(CAT.STRAPS[c.strap].label)}${owned ? ` <span class="badge stock">${owned} in stock</span>` : ""}</span>`;
          }).join("")}</div>
        </div>`).join("")}
    `, (root) => {
      $$("[data-mq]", root).forEach((b) => b.addEventListener("click", () => goMarket(b.dataset.mq)));
      if (highlightRef) root.querySelector(".hl")?.scrollIntoView({ block: "start" });
    });
  }

  function compHTML(c) {
    return `<button class="item" type="button" data-comp="${c.id}">
      <div class="thumb">${refThumb(c.ref, c.brand)}</div>
      <div class="item-main"><div class="title">${esc(label(c))} ${esc(c.ref || "")}${c.kind === "asking" ? `<span class="badge asking">Asking</span>` : `<span class="badge sold">Sold</span>`}</div>
      <div class="meta">${[fmtDate(c.date), c.source, c.condition, c.set].filter(Boolean).map(esc).join(" · ")}</div>
      ${c.notes ? `<div class="meta">${esc(c.notes)}</div>` : ""}</div>
      <div class="right"><div class="big">${money0(num(c.price))}</div></div>
    </button>`;
  }

  const SOURCES = ["eBay (sold)", "Auction result (realized price)", "Forum / dealer group (sold)", "Private sale", "My own sale", "Other (sold)"];
  const ASK_SOURCES = ["Chrono24 listing", "eBay Buy It Now listing", "Facebook Marketplace", "Facebook group (dealer ask)", "Reddit r/Watchexchange", "Dealer website", "Instagram listing", "Other listing"];

  function editComp(c = {}) {
    const isNew = !c.id;
    openSheet(isNew ? "Log a market comp" : "Edit comp", `
      <form class="form" id="cform" autocomplete="off" novalidate>
        <div class="chips" role="radiogroup" aria-label="Type">
          <button type="button" class="chip" data-kind="sold" aria-pressed="${c.kind !== "asking"}">Sold price</button>
          <button type="button" class="chip" data-kind="asking" aria-pressed="${c.kind === "asking"}">Asking price</button>
        </div>
        <div class="note" id="kind-note"></div>
        <div class="grid2">
          <label>Reference<input name="ref" list="dl-cref" value="${esc(c.ref)}"></label>
          <label>Price<input name="price" inputmode="decimal" value="${esc(c.price ?? "")}"></label>
        </div>
        <div class="grid2">
          <label>Brand<input name="brand" list="dl-cbrand" value="${esc(c.brand)}"></label>
          <label>Model<input name="model" list="dl-cmodel" value="${esc(c.model)}"></label>
        </div>
        <div class="grid2">
          <label>Date<input type="date" name="date" value="${esc(c.date || today())}"></label>
          <label>Source<select name="source" id="c-source"></select></label>
        </div>
        <div class="grid2">
          <label>Condition<select name="condition">${options(CONDITIONS, c.condition)}</select></label>
          <label>Box / papers<select name="set">${options(SETS, c.set)}</select></label>
        </div>
        <label>Link<input name="link" type="url" value="${esc(c.link)}" placeholder="https://"></label>
        <label>Notes<input name="notes" value="${esc(c.notes)}"></label>
        ${c.link ? `<a href="${esc(c.link)}" target="_blank" rel="noopener">Open link</a>` : ""}
        <div class="actions">
          ${isNew ? "" : `<button type="button" class="btn danger" id="c-del">Delete</button>`}
          <button type="button" class="btn" data-close>Cancel</button>
          <button type="submit" class="btn primary">Save comp</button>
        </div>
        ${datalist("dl-cbrand", db.watches.map((x) => x.brand).concat(db.comps.map((x) => x.brand), CAT.REFS.map((r) => r.brand)))}
        ${datalist("dl-cmodel", db.watches.map((x) => x.model).concat(db.comps.map((x) => x.model), CAT.REFS.map((r) => r.model)))}
        ${datalist("dl-cref", db.watches.map((x) => x.ref).concat(db.comps.map((x) => x.ref), CAT.REFS.map((r) => r.ref)))}
      </form>
    `, (root) => {
      const f = $("#cform", root);
      let kind = c.kind === "asking" ? "asking" : "sold";
      const setKind = (k) => {
        kind = k;
        $$("[data-kind]", root).forEach((b) => b.setAttribute("aria-pressed", b.dataset.kind === k));
        $("#kind-note", root).innerHTML = k === "sold"
          ? "<strong>Sold:</strong> a completed sale — eBay sold listing, auction result, a deal you saw close. This counts toward the market median."
          : "<strong>Asking:</strong> a listing that hasn't sold (Chrono24, dealer sites, active eBay listings). Kept for comparison only — it does <strong>not</strong> affect the market median.";
        const sel = $("#c-source", root), cur = sel.value || c.source;
        const list = k === "sold" ? SOURCES : ASK_SOURCES;
        sel.innerHTML = options(list, list.includes(cur) ? cur : (c.kind === k || (!c.kind && k === "sold")) && cur ? cur : "");
      };
      setKind(kind);
      $$("[data-kind]", root).forEach((b) => b.addEventListener("click", () => setKind(b.dataset.kind)));
      const cfilled = {};
      const fillComp = () => {
        const info = refInfo(f.ref.value);
        [["brand", info?.brand], ["model", info?.model]].forEach(([k, v]) => {
          if (v && (!f[k].value || f[k].value === cfilled[k])) { f[k].value = v; cfilled[k] = v; }
        });
      };
      f.ref.addEventListener("input", fillComp);
      f.ref.addEventListener("change", fillComp);
      $("#c-del", root)?.addEventListener("click", async () => {
        if (!(await ask("Delete this comp?", { ok: "Delete", danger: true }))) return;
        db.comps = db.comps.filter((x) => x.id !== c.id);
        save(); closeSheet(); render(); toast("Comp deleted");
      });
      f.addEventListener("submit", (e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(f));
        Object.keys(data).forEach((k) => (data[k] = String(data[k]).trim()));
        data.price = num(data.price);
        data.ref = data.ref.toUpperCase();
        data.kind = kind;
        if (isNew) db.comps.push({ id: uid(), created: new Date().toISOString(), ...data });
        else Object.assign(db.comps.find((x) => x.id === c.id), data);
        save();
        closeSheet();
        if (ui.tab === "market" && !ui.mq) ui.mq = data.ref;
        render();
        toast("Comp saved");
      });
      if (!c.ref) f.ref.focus(); else f.price.focus();
    });
  }

  /* ---------- Business, backup & settings ---------- */

  function renderSettings() {
    const b = biz();
    const all = [...media.values()].flat();
    const nP = all.filter((m) => m.kind === "photo").length, nV = all.filter((m) => m.kind === "video").length;
    const vBytes = all.filter((m) => m.kind === "video").reduce((t, m) => t + (m.size || 0), 0);
    view.innerHTML = `
      <div class="eyebrow">Business</div><h1>Your business</h1>

      <form class="section card form" id="biz" autocomplete="off" novalidate>
        <h3>Business details — printed on every document</h3>
        <div class="logo-row">
          <div class="logo-box" id="logo-box"><img src="${b.logo || "logo-ink.png"}" alt="Logo"></div>
          <div class="row-actions">
            <label class="btn small">${b.logo ? "Change logo" : "Use a different logo"}<input type="file" accept="image/*" hidden id="logo-in"></label>
            ${b.logo ? `<button type="button" class="btn small" id="logo-rm">Back to CIG logo</button>` : ""}
          </div>
        </div>
        <div class="grid2">
          <label>Business name<input name="name" value="${esc(b.name)}"></label>
          <label>Your name &amp; title (signs documents)<input name="signer" value="${esc(b.signer)}" placeholder="e.g. Jane Smith, Owner"></label>
        </div>
        <label>Address<textarea name="address" rows="2">${esc(b.address)}</textarea></label>
        <div class="grid3">
          <label>Phone<input name="phone" type="tel" value="${esc(b.phone)}"></label>
          <label>Email<input name="email" type="email" value="${esc(b.email)}"></label>
          <label>Website<input name="website" value="${esc(b.website)}"></label>
        </div>
        <label>Tax / business ID (optional, printed on bills of sale)<input name="taxId" value="${esc(b.taxId)}"></label>
        <div class="grid2">
          <label>Location for listings<input name="location" value="${esc(b.location)}" placeholder="e.g. Miami, FL"></label>
          <label>Listing sign-off<input name="listingFooter" value="${esc(b.listingFooter)}" placeholder="e.g. Ships insured · DM for more photos"></label>
        </div>
        <label>Sale terms — warranty &amp; return policy (bill of sale)<textarea name="terms" rows="4" placeholder="e.g. Returns accepted within 3 days of delivery if returned in the same condition. 12-month warranty on movement function, excluding water damage, impact and misuse.">${esc(b.terms)}</textarea></label>
        <label>Extra purchase terms (purchase agreement, optional)<textarea name="purchaseTerms" rows="3">${esc(b.purchaseTerms)}</textarea></label>
        <label>Thank-you letter message<textarea name="thankYou" rows="7">${esc(b.thankYou || DOCS.DEFAULT_THANKS)}</textarea></label>
        <p class="muted" style="margin:0;font-size:12px">In the letter, {watch} becomes the watch name and {business} your business name. Every document can also be edited on screen before you print it. These are templates — have your attorney review the wording for your state.</p>
        <div class="actions"><button type="submit" class="btn primary">Save business details</button></div>
      </form>

      <div class="section card">
        <h3>Backup</h3>
        <div class="note" style="margin-bottom:10px">Everything is stored <strong>only on this device, in this browser</strong>. Export a backup regularly (e.g. every month-end) and keep it in iCloud or Google Drive. For pre-ship videos, also use <strong>Download</strong> on the watch so the original files are kept somewhere safe.</div>
        <p class="muted" style="margin-top:0">${db.watches.length} watches · ${db.comps.length} comps · ${nP} photos · ${nV} videos (${fmtSize(vBytes) || "0 KB"}) <span id="quota"></span></p>
        <label class="check"><input type="checkbox" id="exp-photos" checked> Include photos</label>
        <label class="check" style="margin-bottom:10px"><input type="checkbox" id="exp-videos"> Include videos (file can get very large)</label>
        <div class="row-actions">
          <button class="btn primary" id="exp">Export backup (.json)</button>
          <label class="btn" style="color:var(--text);font-size:15px">Import backup<input type="file" id="imp" accept="application/json,.json" hidden></label>
        </div>
      </div>

      <form class="section card form" id="live-form" autocomplete="off" novalidate>
        <h3 style="margin:0">Live market data</h3>
        <p class="muted" style="margin:0;font-size:13px">Connect your private helper so Market fills in live eBay asking prices automatically when you type a reference. <a href="https://github.com/dcasiano23/cig-timepieces/blob/main/helper/README.md" target="_blank" rel="noopener">Setup guide</a></p>
        <label>Helper address<input name="helperUrl" type="url" inputmode="url" value="${esc(db.settings.helperUrl || "")}" placeholder="https://cig-market.yourname.workers.dev"></label>
        <label>Access code<input name="helperCode" type="password" value="${esc(db.settings.helperCode || "")}" autocomplete="off"></label>
        <div class="live-status" id="live-status"></div>
        <div class="actions" style="position:static;background:none;padding:0">
          ${db.settings.helperUrl ? `<button type="button" class="btn danger" id="live-off">Turn off</button>` : ""}
          <button type="submit" class="btn primary">Save &amp; test</button>
        </div>
      </form>

      <div class="section card">
        <h3>Spreadsheets</h3>
        <div class="row-actions">
          <button class="btn" id="csv-all">All watches (CSV)</button>
          <button class="btn" id="csv-stock">Current inventory (CSV)</button>
          <button class="btn" id="csv-comps">Market comps (CSV)</button>
        </div>
      </div>

      <div class="section card">
        <h3>Settings</h3>
        <div class="grid2">
          <label>Currency<select id="cur">${["USD", "EUR", "GBP", "CAD", "AUD", "CHF", "JPY", "HKD", "SGD", "MXN"].map((c) => `<option ${db.settings.currency === c ? "selected" : ""}>${c}</option>`).join("")}</select></label>
          <label>Theme<select id="theme">${[["", "Match device"], ["light", "Light"], ["dark", "Dark"]].map(([v, t]) => `<option value="${v}" ${(db.settings.theme || "") === v ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        </div>
        <label style="margin-top:10px">Next invoice number<input id="inv-next" inputmode="numeric" value="${esc(db.settings.nextInvoice || 1001)}"></label>
      </div>

      <div class="section card">
        <h3>Try it out</h3>
        <p class="muted" style="margin-top:0">Load example watches and comps to see how everything works. You can erase them afterwards.</p>
        <div class="row-actions">
          <button class="btn" id="demo">Load sample data</button>
          <button class="btn danger" id="wipe">Erase all data</button>
        </div>
        ${(() => { const u = erasedCopy(); if (!u) return ""; const until = new Date(Date.parse(u.at) + UNDO_DAYS * 864e5);
          return `<div class="okbox" style="margin-top:12px"><strong>Erased data can be restored.</strong> ${u.watches.length} watch${u.watches.length === 1 ? "" : "es"} and ${(u.comps || []).length} comps erased ${esc(fmtWhen(u.at))}. Available until ${esc(fmtDate(until.toISOString()))}.
            <div class="row-actions" style="margin-top:8px"><button class="btn small primary" id="restore">Restore erased data</button></div></div>`; })()}
        <div>
        </div>
      </div>
      <p class="muted version-line">CIG Timepieces app · version ${APP_VERSION}</p>
    `;
    navigator.storage?.estimate?.().then((e) => { const q = $("#quota"); if (q && e.quota) q.textContent = `· ${fmtSize(e.usage) || "0 KB"} used of ${fmtSize(e.quota)} available`; }).catch(() => {});

    const bf = $("#biz");
    bf.addEventListener("submit", (e) => {
      e.preventDefault();
      const data = Object.fromEntries([...new FormData(bf)].map(([k, v]) => [k, String(v).trim()]));
      if (data.thankYou === DOCS.DEFAULT_THANKS.trim()) data.thankYou = "";
      db.business = { ...db.business, ...data };
      save(); renderBrand(); toast("Business details saved");
    });
    $("#logo-in").addEventListener("change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        db.business = { ...db.business, logo: await shrink(file, 700, 0.92, "image/png") };
        save(); renderBrand(); render(); toast("Logo saved");
      } catch { toast("Couldn't read that image."); }
    });
    $("#logo-rm")?.addEventListener("click", () => { delete db.business.logo; save(); renderBrand(); render(); });

    $("#exp").addEventListener("click", async () => {
      toast("Preparing backup…");
      let recs = [];
      try { recs = await mediaDB.all(); } catch {}
      const photos = $("#exp-photos").checked ? recs.filter((r) => r.kind !== "video") : [];
      const videos = $("#exp-videos").checked ? recs.filter((r) => r.kind === "video") : [];
      const head = JSON.stringify({ app: "watch-ledger", version: 3, exported: new Date().toISOString(), ...db, photos });
      const parts = [head.slice(0, -1), ',"videos":['];
      for (let i = 0; i < videos.length; i++) {
        const { blob, ...meta } = videos[i];
        parts.push((i ? "," : "") + JSON.stringify({ ...meta, data: await blobToDataURL(blob) }));
      }
      parts.push("]}");
      saveBlob(new Blob(parts, { type: "application/json" }), `cig-timepieces-backup-${today()}.json`);
    });
    $("#imp").addEventListener("change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        if (!Array.isArray(data.watches)) throw new Error("bad");
        const choice = await ask(`Backup has ${data.watches.length} watches, ${(data.comps || []).length} comps, ${(data.photos || []).length} photos and ${(data.videos || []).length} videos.`, { buttons: [{ label: "Cancel", value: null }, { label: "Add to my data", value: "merge" }, { label: "Replace everything", value: "replace", kind: "primary" }] });
        if (!choice) return;
        const replace = choice === "replace";
        if (replace) {
          db = { ...blank(), watches: data.watches, wishlist: data.wishlist || [], funds: data.funds, comps: data.comps || [], refLooks: data.refLooks || {}, business: data.business || {}, settings: { ...blank().settings, ...(data.settings || {}) } };
          try { await mediaDB.clear(); } catch {}
        } else {
          const ids = new Set(db.watches.map((w) => w.id));
          const cids = new Set(db.comps.map((c) => c.id));
          db.watches.push(...data.watches.filter((w) => !ids.has(w.id)));
          db.comps.push(...(data.comps || []).filter((c) => !cids.has(c.id)));
          db.refLooks = { ...(data.refLooks || {}), ...db.refLooks };
          if (!db.business?.name && data.business) db.business = data.business;
        }
        try {
          for (const p of data.photos || []) if (!String(p.watchId).startsWith("ref:")) await mediaDB.put(p);
          for (const v of data.videos || []) { const { data: d, ...meta } = v; await mediaDB.put({ ...meta, blob: await (await fetch(d)).blob() }); }
        } catch { toast("Records imported, but some files couldn't be stored."); }
        save(); await loadMedia(); setFormats(); applyTheme(); renderBrand(); render(); toast("Backup imported");
      } catch {
        toast("That file isn't a CIG Timepieces backup (or it's too large to open here).");
      }
    });
    $("#csv-all").addEventListener("click", () => download(`watches-${today()}.csv`, toCSV(db.watches), "text/csv"));
    $("#csv-stock").addEventListener("click", () => download(`inventory-${today()}.csv`, toCSV(db.watches.filter((w) => !isSold(w))), "text/csv"));
    $("#csv-comps").addEventListener("click", () => download(`market-comps-${today()}.csv`, compsCSV(), "text/csv"));
    $("#cur").addEventListener("change", (e) => { db.settings.currency = e.target.value; save(); setFormats(); toast("Currency updated"); });
    $("#theme").addEventListener("change", (e) => { db.settings.theme = e.target.value; save(); applyTheme(); });
    $("#live-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target, st = $("#live-status");
      let url = f.helperUrl.value.trim();
      if (url && !/^https?:\/\//i.test(url)) url = "https://" + url;
      db.settings.helperUrl = url;
      db.settings.helperCode = f.helperCode.value.trim();
      save();
      liveMem.clear();
      if (!url || !db.settings.helperCode) { st.innerHTML = `<span class="neg">Enter both the helper address and the access code.</span>`; return; }
      st.textContent = "Testing…";
      try {
        const r = await helperGet("/ping");
        st.innerHTML = `<span class="pos">✓ Connected.</span> eBay ${r.sources?.ebay ? "✓" : "— keys not set"} · WatchCharts ${r.sources?.watchcharts ? "✓" : "— not set yet"}`;
      } catch (err) { st.innerHTML = `<span class="neg">Couldn't connect: ${esc(err.message)}</span>`; }
    });
    $("#live-off")?.addEventListener("click", () => { delete db.settings.helperUrl; delete db.settings.helperCode; save(); liveMem.clear(); render(); toast("Live market data turned off"); });
    $("#inv-next").addEventListener("change", (e) => { const n = parseInt(e.target.value, 10); if (n > 0) { db.settings.nextInvoice = n; save(); toast("Invoice numbering updated"); } });
    $("#demo").addEventListener("click", async () => {
      if (db.watches.length && !(await ask("Add sample data alongside your existing data?", { ok: "Add sample data" }))) return;
      loadDemo(); save(); toast("Sample data loaded"); location.hash = "#inventory";
    });
    $("#wipe").addEventListener("click", async () => {
      if (!(await ask("Erase all watches, comps, photos and videos?\n\nYou can restore them from this page for 30 days.", { ok: "Erase everything", danger: true, typed: "ERASE" }))) return;
      try { localStorage.setItem(UNDO_KEY, JSON.stringify({ at: new Date().toISOString(), watches: db.watches, wishlist: db.wishlist, comps: db.comps, refLooks: db.refLooks, funds: db.funds })); }
      catch { await ask("Couldn't keep a restorable copy on this device, so nothing was erased. Export a backup first, then try again.", { buttons: [{ label: "OK", value: true, kind: "primary" }] }); return; }
      db = { ...blank(), business: db.business, settings: db.settings };
      save(); render();
      toast("All data erased", { action: { label: "Undo", fn: restoreErased } });
    });
    $("#restore")?.addEventListener("click", restoreErased);
  }

  /* ---------- Undo for "Erase all data" (kept 30 days; photos/videos stay stored until then) ---------- */
  const UNDO_KEY = "watch-ledger.undo";
  const UNDO_DAYS = 30;
  function erasedCopy() {
    try { const u = JSON.parse(localStorage.getItem(UNDO_KEY) || "null"); return u && Array.isArray(u.watches) ? u : null; } catch { return null; }
  }
  function restoreErased() {
    const u = erasedCopy();
    if (!u) { toast("Nothing to restore."); return; }
    const ids = new Set(db.watches.map((w) => w.id)), cids = new Set(db.comps.map((c) => c.id));
    db.watches.push(...u.watches.filter((w) => !ids.has(w.id)));
    db.comps.push(...(u.comps || []).filter((c) => !cids.has(c.id)));
    const wids = new Set(db.wishlist.map((x) => x.id));
    db.wishlist.push(...(u.wishlist || []).filter((x) => !wids.has(x.id)));
    db.refLooks = { ...(u.refLooks || {}), ...db.refLooks };
    if (u.funds && !db.funds) db.funds = u.funds;
    save();
    try { localStorage.removeItem(UNDO_KEY); } catch {}
    render();
    toast(`Restored ${u.watches.length} watch${u.watches.length === 1 ? "" : "es"} and ${(u.comps || []).length} comps`);
  }
  /* After 30 days the erased copy and its photos/videos are removed for good. */
  async function purgeOldErase() {
    const u = erasedCopy();
    if (!u || Date.now() - Date.parse(u.at) < UNDO_DAYS * 864e5) return;
    try { localStorage.removeItem(UNDO_KEY); } catch {}
    const keep = new Set(db.watches.map((w) => w.id).concat(db.wishlist.map((x) => x.id)));
    for (const [wid, list] of media) if (!keep.has(wid)) for (const m of list) await removeMedia(wid, m.id).catch(() => {});
  }

  function applyTheme() {
    const t = db.settings.theme;
    if (t) document.documentElement.dataset.theme = t;
    else delete document.documentElement.dataset.theme;
  }

  /* ---------- Files ---------- */

  function csvCell(v) {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }
  function toCSV(list) {
    const head = ["Brand", "Model", "Reference", "Case", "Dial", "Bracelet/strap", "Serial", "Year", "Condition", "Box/Papers", "Status", "Date bought", "Price paid", "Extra costs", "Cost basis", "Bought from", "Paid by", "Date sold", "Sold for", "Fees & shipping", "Net profit", "Days held", "Sold via", "Client", "Client email", "Client phone", "Client paid by", "Invoice", "Pre-ship check", "Tracking", "Config check", "Notes"];
    const rows = list.map((w) => {
      const { spec, warnings } = lookOf(w);
      const ck = lastLocked(w);
      return [
        w.brand, w.model, w.ref, w.caseInfo, CAT.DIALS[spec.dial]?.label, CAT.STRAPS[spec.strap]?.label, w.serial, w.year, w.condition, w.set, isSold(w) ? "Sold" : "In stock",
        w.buyDate, num(w.buyPrice), num(w.extraCosts), costBasis(w), w.buyFrom, w.buyPayment,
        w.sellDate, isSold(w) ? num(w.sellPrice) : "", isSold(w) ? num(w.sellFees) : "", isSold(w) ? profit(w) : "",
        isSold(w) ? daysBetween(w.buyDate, w.sellDate) ?? "" : "", w.soldVia, w.soldTo, w.buyerEmail, w.buyerPhone, w.sellPayment, w.invoiceNo,
        ck ? "Signed off " + fmtWhen(ck.completedAt) : "", ck?.tracking, warnings.join(" "), w.notes,
      ];
    });
    return [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\n");
  }
  function compsCSV() {
    const head = ["Type", "Brand", "Model", "Reference", "Price", "Date", "Source", "Condition", "Box/Papers", "Link", "Notes"];
    const rows = db.comps.map((c) => [c.kind === "asking" ? "Asking" : "Sold", c.brand, c.model, c.ref, num(c.price), c.date, c.source, c.condition, c.set, c.link, c.notes]);
    return [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\n");
  }
  function saveBlob(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  }
  function download(name, text, type) {
    saveBlob(new Blob([type === "text/csv" ? "﻿" + text : text], { type }), name);
  }
  const blobToDataURL = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast("Copied to clipboard"); }
    catch { await ask(text, { buttons: [{ label: "Close", value: true }] }); }
  }

  /* ---------- Sample data ---------- */

  function loadDemo() {
    const d = (offset) => { const t = new Date(); t.setDate(t.getDate() - offset); return t.toISOString().slice(0, 10); };
    const W = (brand, model, ref, look, year, buyAgo, buy, extra, sellAgo, sell, fees, via, set = "Full set (box & papers)", cond = "Excellent", notes = "Sample data", client = "") => ({
      id: uid(), brand, model, ref, look, year, set, condition: cond, buyDate: d(buyAgo), buyPrice: buy, extraCosts: extra, buyFrom: "Sample Seller", buyPayment: "Wire transfer",
      status: sellAgo == null ? "stock" : "sold", sellDate: sellAgo == null ? "" : d(sellAgo), sellPrice: sell ?? "", sellFees: fees ?? "", soldVia: via || "",
      soldTo: sellAgo == null ? "" : client || "Sample Client", sellPayment: sellAgo == null ? "" : "Wire transfer", notes, checks: [],
    });
    const dj = W("Rolex", "Datejust 41", "126300", { dial: "blue", strap: "jubilee" }, "2020", 15, 9100, 0, 4, 9900, 300, "Direct", undefined, undefined, "Sample data", "Sample Client");
    dj.serial = "SAMPLE0001";
    dj.buyerEmail = "client@example.com";
    dj.checks.push({ id: uid(), created: new Date(Date.now() - 5 * 864e5).toISOString(), completedAt: new Date(Date.now() - 5 * 864e5 + 36e5).toISOString(), locked: true, by: "Sample",
      items: Object.fromEntries(ALL_ITEMS.map((k) => [k, k === "chrono" || k === "wr" ? "na" : "pass"])), rate: "+2", amplitude: "285", beatError: "0.1", carrier: "FedEx", tracking: "SAMPLE123456", insured: "$9,900", notes: "Sample check (no video in sample data)." });
    db.watches.push(
      W("Rolex", "Submariner Date", "126610LN", { dial: "black", strap: "oyster" }, "2022", 300, 11800, 0, 270, 13400, 420, "Direct"),
      W("Rolex", "Submariner Date", "126610LN", { dial: "black", strap: "oyster" }, "2021", 120, 12100, 150, 95, 13250, 400, "Chrono24"),
      W("Rolex", "Submariner Date", "126610LN", { dial: "black", strap: "oyster" }, "2023", 20, 12300, 0, null),
      W("Rolex", "GMT-Master II “Pepsi”", "126710BLRO", { dial: "black", strap: "jubilee" }, "2022", 35, 19800, 0, null),
      W("Omega", "Speedmaster Moonwatch Professional", "310.30.42.50.01.001", { dial: "black", strap: "bracelet" }, "2021", 200, 5200, 0, 150, 6100, 610, "eBay"),
      W("Omega", "Speedmaster Moonwatch Professional", "310.30.42.50.01.001", { dial: "black", strap: "leather-black" }, "2022", 40, 5050, 0, 12, 5900, 590, "eBay", "Watch only", "Excellent", "Sample data — seller had swapped the bracelet for a strap"),
      W("Tudor", "Black Bay 58", "M79030N-0001", { dial: "black-gilt", strap: "rivet" }, "2020", 150, 2900, 120, 110, 3450, 120, "Instagram", "Watch only"),
      W("Tudor", "Black Bay 58 Blue", "M79030B-0003", { dial: "navy", strap: "fabric-blue" }, "2022", 25, 3000, 0, null),
      W("Tudor", "Pelagos 39", "M25407N-0001", { dial: "black", strap: "bracelet" }, "2023", 70, 3900, 0, 33, 4300, 140, "Direct"),
      W("Cartier", "Santos de Cartier Medium", "WSSA0029", { dial: "silver", strap: "santos" }, "2022", 60, 5600, 0, 28, 6350, 210, "Chrono24"),
      W("Grand Seiko", "Snowflake", "SBGA211", { dial: "snowflake", strap: "bracelet" }, "2019", 90, 4300, 250, null, null, null, "", "Full set (box & papers)", "Very good"),
      dj,
      W("Rolex", "Datejust 41", "126334", { dial: "slate", strap: "oyster" }, "2021", 10, 11200, 0, null),
      W("Omega", "Seamaster Diver 300M", "210.30.42.20.03.001", { dial: "blue", strap: "bracelet" }, "2022", 8, 3600, 0, null),
    );
    const C = (brand, model, ref, ago, price, source, kind = "sold") => ({ id: uid(), brand, model, ref, date: d(ago), price, source, kind, condition: "Excellent", set: "Full set (box & papers)", link: "", notes: "Sample data" });
    db.comps.push(
      C("Rolex", "Submariner Date", "126610LN", 10, 13100, "eBay (sold)"),
      C("Rolex", "Submariner Date", "126610LN", 25, 12950, "Forum / dealer group (sold)"),
      C("Rolex", "Submariner Date", "126610LN", 40, 13300, "eBay (sold)"),
      C("Rolex", "Submariner Date", "126610LN", 61, 13050, "Auction result (realized price)"),
      C("Rolex", "Submariner Date", "126610LN", 5, 14500, "Dealer listing", "asking"),
      C("Rolex", "Submariner Date", "126610LN", 9, 14900, "Dealer listing", "asking"),
      C("Rolex", "GMT-Master II “Pepsi”", "126710BLRO", 18, 21200, "eBay (sold)"),
      C("Rolex", "GMT-Master II “Pepsi”", "126710BLRO", 6, 23500, "Dealer listing", "asking"),
      C("Omega", "Speedmaster Moonwatch Professional", "310.30.42.50.01.001", 14, 5750, "eBay (sold)"),
      C("Omega", "Speedmaster Moonwatch Professional", "310.30.42.50.01.001", 30, 5600, "eBay (sold)"),
      C("Omega", "Speedmaster Moonwatch Professional", "310.30.42.50.01.001", 7, 6600, "Dealer listing", "asking"),
      C("Grand Seiko", "Snowflake", "SBGA211", 20, 4650, "Forum / dealer group (sold)"),
      C("Grand Seiko", "Snowflake", "SBGA211", 45, 4500, "eBay (sold)"),
      C("Grand Seiko", "Snowflake", "SBGA211", 12, 5400, "Dealer listing", "asking"),
    );
  }

  /* ---------- Start ---------- */
  function announceUpdate() {
    const seen = db.settings.seenVersion;
    if (seen === APP_VERSION) return;
    const hadData = seen || db.watches.length || db.comps.length;
    db.settings.seenVersion = APP_VERSION;
    save();
    if (hadData) setTimeout(() => toast(`Updated to version ${APP_VERSION}. ${WHATS_NEW}`, { ms: 7000 }), 600);
  }
  

  $("#btn-add").addEventListener("click", () => editWatch());
  $("#btn-quick").addEventListener("click", openQuickAdd);
  applyTheme();
  renderBrand();
  route();
  announceUpdate();
  loadMedia().then(() => { purgeOldErase(); if (media.size) render(); });

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    // Check for a new version on every open and whenever the app comes back to the screen;
    // when one has been installed, reload once so it shows straight away.
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then((reg) => {
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
    }).catch(() => {});
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || reloading) return;
      if (sheet.open || $("#ask").open) return; // don't interrupt something you're typing; it applies next open
      reloading = true;
      location.reload();
    });
  }
})();
