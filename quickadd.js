/* Quick add — turns a typed or dictated line into a purchase or a sale.
   "Bought 126610LN serial 7X4Q1A2B 2023 full set $11,200 from Mike, wire"
   "Sold the Avenger GMT for $3,400 to Carlos, Zelle, fees 40"
   Pure parsing only; the app decides what to save. Works offline. */
window.QuickAdd = (() => {
  "use strict";

  const fold = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const normRef = (s) => fold(s).replace(/[^a-z0-9]/g, "");
  const cap = (s) => s.replace(/\b([a-z])/g, (m) => m.toUpperCase());

  const BUY = /\b(bought|buy|buying|purchased?|picked up|got|grabbed|acquired|paid|cost)\b/gi;
  const BUYWORD = /\b(bought|buy|buying|purchased?|picked up|got|grabbed|acquired)\b/gi;
  const SELL = /\b(sold|sell|selling|sale|flipped)\b/gi;
  const FEE = /\b(fees?|shipping|ship|shipped|commission)\b/gi;
  const EXTRA = /\b(plus|service[ds]?|servicing|polish(?:ed)?|repairs?|parts)\b/gi;
  const WISH = /^\s*(?:watch\s*-?\s*list|watch|remember|wish(?:list)?|want(?:ed)?|follow[\s-]?up(?:\s+on)?|f\/u|interested(?:\s+in)?|keep\s+an\s+eye\s+on|buy\s+later|later)\b\s*:?/i;
  const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const MONEYWORD = /\b(for|at|paid|cost|price|fees?|shipping|plus|@)\s*$/i;

  const BRANDS = [
    ["audemars piguet", "Audemars Piguet"], ["audemars", "Audemars Piguet"], ["ap", "Audemars Piguet"],
    ["patek philippe", "Patek Philippe"], ["patek", "Patek Philippe"],
    ["vacheron constantin", "Vacheron Constantin"], ["vacheron", "Vacheron Constantin"],
    ["jaeger lecoultre", "Jaeger-LeCoultre"], ["jaeger-lecoultre", "Jaeger-LeCoultre"], ["jlc", "Jaeger-LeCoultre"],
    ["a. lange", "A. Lange & Söhne"], ["lange", "A. Lange & Söhne"],
    ["grand seiko", "Grand Seiko"], ["tag heuer", "TAG Heuer"], ["tag", "TAG Heuer"],
    ["richard mille", "Richard Mille"], ["bell & ross", "Bell & Ross"], ["bell and ross", "Bell & Ross"],
    ["rolex", "Rolex"], ["tudor", "Tudor"], ["omega", "Omega"], ["breitling", "Breitling"], ["cartier", "Cartier"],
    ["iwc", "IWC"], ["panerai", "Panerai"], ["hublot", "Hublot"], ["seiko", "Seiko"], ["longines", "Longines"],
    ["zenith", "Zenith"], ["blancpain", "Blancpain"], ["breguet", "Breguet"], ["chopard", "Chopard"],
    ["tissot", "Tissot"], ["hamilton", "Hamilton"], ["oris", "Oris"], ["sinn", "Sinn"], ["nomos", "Nomos"],
    ["ulysse nardin", "Ulysse Nardin"], ["girard perregaux", "Girard-Perregaux"], ["bulgari", "Bulgari"], ["bvlgari", "Bulgari"],
    ["montblanc", "Montblanc"], ["casio", "Casio"], ["g-shock", "Casio"],
  ];
  const PAYMENTS = [
    [/\bwire(?:d)?(?:\s+transfer)?\b/i, "Wire transfer"], [/\bzelle(?:d)?\b/i, "Zelle"], [/\bcash\b/i, "Cash"],
    [/\b(?:credit\s+card|card|cc)\b/i, "Credit card"], [/\b(?:check|cheque)\b/i, "Check"], [/\bpay\s?pal\b/i, "PayPal"],
    [/\bescrow\b/i, "Escrow"], [/\b(?:trade|traded)\b/i, "Trade"], [/\b(?:venmo)\b/i, "Venmo"], [/\b(?:cash\s?app)\b/i, "Cash App"],
  ];
  const PLATFORMS = [
    [/\bebay\b/i, "eBay"], [/\bchrono\s?24\b/i, "Chrono24"], [/\b(?:instagram|insta|ig)\b/i, "Instagram"],
    [/\b(?:facebook marketplace|marketplace|fb marketplace)\b/i, "Facebook Marketplace"], [/\b(?:facebook|fb)\b/i, "Facebook"],
    [/\bwhats\s?app\b/i, "WhatsApp"], [/\bgrailzee\b/i, "Grailzee"], [/\breddit\b/i, "Reddit"], [/\bforum\b/i, "Forum"],
    [/\bdealer\b/i, "Dealer"], [/\bwatch\s?show\b/i, "Watch show"],
  ];
  const SETS = [
    [/\b(?:full\s+set|box\s*(?:and|&|n)\s*papers?|b\s*&\s*p|bnp|complete\s+set)\b/i, "Full set (box & papers)"],
    [/\b(?:papers?|card|warranty\s+card)\s+only\b/i, "Papers only"],
    [/\bbox\s+only\b/i, "Box only"],
    [/\b(?:watch\s+only|naked|no\s+box(?:\s+(?:or|no|and)\s+papers?)?|head\s+only)\b/i, "Watch only"],
  ];
  const CONDITIONS = [
    [/\b(?:unworn|brand\s+new|new\s+in\s+box|nib|bnib)\b/i, "New / unworn"],
    [/\bneeds?\s+(?:a\s+)?service\b/i, "Needs service"],
    [/\b(?:mint|excellent)\b/i, "Excellent"],
    [/\bvery\s+good\b/i, "Very good"],
    [/\bgood\s+condition\b/i, "Good"],
    [/\bfair\b/i, "Fair"],
  ];
  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const STOP = new Set(["for", "at", "via", "on", "with", "by", "paid", "pay", "cash", "zelle", "wire", "paypal", "check", "escrow",
    "trade", "card", "credit", "serial", "ref", "reference", "full", "set", "box", "papers", "and", "the", "a", "an", "it", "today",
    "yesterday", "fees", "fee", "shipping", "plus", "from", "to", "sold", "bought", "in", "of", "is", "was", "he", "she", "they",
    "them", "him", "her", "my", "his", "their", "who", "that", "this", "ebay", "chrono24", "instagram", "facebook", "marketplace",
    "dealer", "unworn", "mint", "excellent", "new", "condition", "venmo", "insured", "fedex", "ups", "usps", "shipped", "watch",
    "asking", "ask", "asks", "wants", "want", "follow", "up", "target", "offer", "offered", "next", "week", "listed", "has", "had",
    "selling", "budget", "max", "maybe", "about", "around", "call", "text", "tomorrow", "link", "but", "if", "so", "says", "said", "naked", "only", "head", "mm", "no", "used", "preowned", "pre-owned", "just", "i"]);
  /* Model names said without the brand: "the Datejust 41", "a Seamaster". */
  const MODELS = [
    ["submariner", "Rolex"], ["sub date", "Rolex"], ["sub", "Rolex"], ["datejust", "Rolex"], ["daytona", "Rolex"], ["gmt-master", "Rolex"], ["gmt master", "Rolex"],
    ["explorer", "Rolex"], ["day-date", "Rolex"], ["day date", "Rolex"], ["yacht-master", "Rolex"], ["yacht master", "Rolex"],
    ["sky-dweller", "Rolex"], ["sky dweller", "Rolex"], ["sea-dweller", "Rolex"], ["sea dweller", "Rolex"], ["milgauss", "Rolex"],
    ["air-king", "Rolex"], ["oyster perpetual", "Rolex"], ["seamaster", "Omega"], ["speedmaster", "Omega"], ["aqua terra", "Omega"],
    ["constellation", "Omega"], ["black bay", "Tudor"], ["pelagos", "Tudor"], ["navitimer", "Breitling"], ["superocean", "Breitling"],
    ["super avenger", "Breitling"], ["avenger", "Breitling"], ["chronomat", "Breitling"], ["nautilus", "Patek Philippe"],
    ["aquanaut", "Patek Philippe"], ["royal oak", "Audemars Piguet"], ["santos", "Cartier"], ["ballon bleu", "Cartier"],
    ["carrera", "TAG Heuer"], ["monaco", "TAG Heuer"], ["aquaracer", "TAG Heuer"], ["luminor", "Panerai"], ["portugieser", "IWC"],
    ["big bang", "Hublot"], ["overseas", "Vacheron Constantin"], ["reverso", "Jaeger-LeCoultre"],
  ];

  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  /* Split a block of text into one entry per line or sentence. */
  /* New line or ";" = new watch. Dictation adds periods, so "Omega Planet Ocean. Naked 45 mm. $1900." stays ONE watch;
     a sentence only starts a new watch when it opens like one ("Bought…", "Sold…", "Watch…"). */
  const STARTS = /^(?:(?:and|also|then)\s+)?(?:i\s+)?(?:just\s+)?(?:bought|sold|purchased?|picked\s+up|got|grabbed|acquired|copped|flipped|paid|watch(?:list)?|remember|want|follow[\s-]?up|interested)\b/i;
  function split(text) {
    const out = [];
    for (const line of String(text || "").split(/\n|;/)) {
      let cur = "";
      for (const part of line.split(/(?<=\.)\s+/)) {
        const p = part.trim();
        if (!p) continue;
        if (cur && STARTS.test(p)) { out.push(cur); cur = p; }
        else cur = cur ? `${cur} ${p}` : p;
      }
      if (cur) out.push(cur);
    }
    // Periods between sentences become commas so each part still reads on its own.
    return out.map((s) => s.trim().replace(/\.$/, "").replace(/\.\s+/g, ", ")).filter((s) => /[a-z0-9]/i.test(s));
  }

  /* What iPhone dictation does to spoken prices:
     "twenty-one fifty bucks" -> "21:50 back", "two thousand two hundred" stays in words. */
  const SMALL = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
    twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
    thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  const SCALE = { hundred: 100, thousand: 1000, million: 1000000 };
  const NUMWORD = `(?:${[...Object.keys(SMALL), ...Object.keys(SCALE)].join("|")})`;
  const NUMRUN = new RegExp(`\\b${NUMWORD}(?:[\\s-]+(?:and[\\s-]+)?${NUMWORD})*\\b`, "gi");
  function wordsValue(run) {
    let total = 0, cur = 0;
    for (const w of run.toLowerCase().split(/[\s-]+/).filter((x) => x && x !== "and")) {
      if (w in SMALL) {
        const v = SMALL[w];
        // "twenty-one fifty" = 2150, "fifty-five hundred" = 5500, "twenty-five" = 25
        if (v >= 10 && cur > 0 && cur % 100 !== 0) cur = cur * 100 + v;
        else cur += v;
      } else if (w === "hundred") cur = (cur || 1) * 100;
      else { total += (cur || 1) * SCALE[w]; cur = 0; }
    }
    return total + cur;
  }
  function fromSpeech(s) {
    return String(s)
      .replace(/\ba\s+(hundred|thousand)\b/gi, "one $1")
      .replace(NUMRUN, (m) => String(wordsValue(m)))
      // a price written like a clock: "21:50" -> 2150 (but not "3:30 pm")
      .replace(/\b(\d{1,3}):(\d{2})\b(?!\s*(?:am|pm|a\.m|p\.m))/gi, "$1$2")
      // "bucks" heard as "back(s)"
      .replace(/(\d)\s*(?:bucks?|backs?)\b/gi, "$1 dollars");
  }

  /* ctx: { lookup(ref) -> {brand, model, caseInfo, how} | null, knownRefs: Set<normRef>, stock: [watch], today: "YYYY-MM-DD" } */
  function parse(line, ctx) {
    const raw = line;
    const out = { raw, kind: "buy", f: {}, notes: [] };
    const f = out.f;
    line = line.replace(/https?:\/\/\S+|www\.\S+/i, (m) => { out.link = m.replace(/[.,)]+$/, ""); return " "; });
    line = fromSpeech(line);
    let t = " " + line + " ";
    const blank = (m) => " ".repeat(m.length);
    const todayD = ctx.today ? new Date(ctx.today + "T12:00:00") : new Date();
    const thisYear = todayD.getFullYear();

    const hasSell = SELL.test(t); SELL.lastIndex = 0;
    // Only a line that says it was bought is a purchase. No "bought"/"sold": the watchlist if it sounds like
    // someone else's watch ("asking", "follow up"…), otherwise the app asks which one it is.
    const said = (re) => { re.lastIndex = 0; const r = re.test(t); re.lastIndex = 0; return r; };
    const wishCue = /\b(asking|asks|wants|listed|for\s+sale|selling|has\s+(?:one|it|a)|follow[\s-]?up|interested|offer(?:ed)?|target|let\s+me\s+know|watchlist)\b/i.test(t);
    const bought = said(/\b(bought|purchased?|picked up|grabbed|acquired|copped|paid)\b/gi) || (!wishCue && said(/\b(got|buy|buying)\b/gi));
    out.kind = hasSell ? "sale" : bought ? "buy" : wishCue ? "wish" : "unsure";
    // "Watch …", "Watchlist: …", "Remember …", "Follow up …", "Interested in …" -> the watchlist (watches to buy later)
    if (!hasSell && WISH.test(line)) { out.kind = "wish"; t = t.replace(WISH, blank); }
    const wish = out.kind === "wish" || out.kind === "unsure";

    /* Phone number (before prices, so it isn't read as one). */
    t = t.replace(/(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}\b/, (m) => { out.phone = m.trim(); return blank(m); });

    /* Keyword positions decide where each price goes: the nearest one before it wins. */
    const marks = [];
    const mark = (re, slot) => { for (const m of t.matchAll(re)) marks.push({ at: m.index, slot }); };
    mark(BUY, "buy"); mark(SELL, "sell"); mark(FEE, "fee"); mark(EXTRA, "extra");
    marks.sort((a, b) => a.at - b.at);
    const slotAt = (i) => {
      let s = null;
      for (const m of marks) if (m.at < i) s = m.slot;
      return s || (out.kind === "sale" ? "sell" : "buy");
    };
    const sides = [];
    for (const m of t.matchAll(BUYWORD)) sides.push({ at: m.index, slot: "buy" });
    for (const m of t.matchAll(SELL)) sides.push({ at: m.index, slot: "sell" });
    sides.sort((a, b) => a.at - b.at);
    const sideAt = (i) => { // which side a payment method belongs to ("he paid Zelle" on a sale is the sale)
      let s = null;
      for (const m of sides) if (m.at < i) s = m.slot;
      return s || (out.kind === "sale" ? "sell" : "buy");
    };

    /* Serial (needs the word serial / s/n). */
    t = t.replace(/\b(?:serial(?:\s*(?:number|no\.?|#))?|s\/n|sn)\s*(?:is\s*)?[:#]?\s*([A-Za-z0-9][A-Za-z0-9-]{2,})/i, (m, v) => { f.serial = v.toUpperCase(); return blank(m); });

    /* Reference after the word ref / reference. */
    t = t.replace(/\b(?:ref(?:erence)?\.?|model\s+number)\s*(?:is\s*)?[:#]?\s*([A-Za-z0-9][A-Za-z0-9.\/-]{2,})(\s+[A-Za-z]{1,4}\b)?/i, (m, v, suf) => {
      const joined = suf ? v + suf.trim() : null;
      if (joined && ctx.lookup(joined)?.how === "list") { f.ref = joined.toUpperCase(); return blank(m); }
      f.ref = v.toUpperCase();
      return blank(suf ? m.slice(0, m.length - suf.length) : m) + (suf || "");
    });

    /* Dates. */
    const shift = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
    t = t.replace(/\btomorrow\b/i, (m) => { out.date = iso(shift(todayD, 1)); return blank(m); });
    t = t.replace(/\bnext\s+week\b/i, (m) => { out.date = iso(shift(todayD, 7)); return blank(m); });
    t = t.replace(/\bin\s+(\d+|a|an)\s+(day|week|month)s?\b/i, (m, n, unit) => {
      const k = /^\d/.test(n) ? +n : 1;
      out.date = iso(shift(todayD, k * (unit.toLowerCase() === "week" ? 7 : unit.toLowerCase() === "month" ? 30 : 1)));
      return blank(m);
    });
    t = t.replace(/\b(?:on\s+|this\s+|next\s+)?(mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?\b/i, (m, d) => {
      const dow = DAYS.indexOf(d.toLowerCase().slice(0, 3)), now = todayD.getDay();
      out.date = iso(wish ? shift(todayD, ((dow - now + 7) % 7) || 7) : shift(todayD, -((now - dow + 7) % 7)));
      return blank(m);
    });
    t = t.replace(/\byesterday\b/i, (m) => { const d = new Date(todayD); d.setDate(d.getDate() - 1); out.date = iso(d); return blank(m); });
    t = t.replace(/\btoday\b/i, (m) => { out.date = iso(todayD); return blank(m); });
    t = t.replace(/\b(?:on\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?![\d\/])/, (m, mo, da, yr) => {
      if (+mo < 1 || +mo > 12 || +da < 1 || +da > 31) return m;
      let y = yr ? +yr : thisYear;
      if (y < 100) y += 2000;
      const d = new Date(y, +mo - 1, +da);
      if (!yr && !wish && d > todayD) d.setFullYear(y - 1);
      if (!yr && wish && d < shift(todayD, -1)) d.setFullYear(y + 1);
      out.date = iso(d);
      return blank(m);
    });
    t = t.replace(/\b(?:on\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4}))?/i, (m, mo, da, yr) => {
      const mi = MONTHS.indexOf(mo.toLowerCase().slice(0, 3));
      const y = yr ? +yr : thisYear;
      const d = new Date(y, mi, +da);
      if (!yr && !wish && d > todayD) d.setFullYear(y - 1);
      if (!yr && wish && d < shift(todayD, -1)) d.setFullYear(y + 1);
      out.date = iso(d);
      return blank(m);
    });

    /* Prices with a clear money marker: $11,200 · 11.2k · 11k · 11,200 dollars. */
    const prices = [];
    const take = (re, mult) => {
      t = t.replace(re, (m, n, k, off) => {
        const idx = typeof off === "number" ? off : t.indexOf(m);
        let v = parseFloat(String(n).replace(/,/g, ""));
        if (isNaN(v)) return m;
        if (k && /k|grand/i.test(k)) v *= 1000;
        prices.push({ v: Math.round(v * 100) / 100, at: idx, strong: true });
        return blank(m);
      });
    };
    take(/\$\s?(\d[\d,]*(?:\.\d+)?)\s*(k|grand)?\b/gi);
    take(/\b(\d[\d,]*(?:\.\d+)?)\s*(k|grand)\b/gi);
    take(/\b(\d[\d,]*(?:\.\d+)?)\s*(dollars|usd|bucks)\b/gi);

    /* Box & papers, condition, payment, platform. */
    for (const [re, v] of SETS) { const m = t.match(re); if (m) { f.set = v; t = t.replace(re, blank); break; } }
    { const m = t.match(/\b(\d{2}(?:\.\d)?)\s*(?:mm|millimet(?:er|re)s?)\b/i); if (m) { f.caseInfo = `${m[1]} mm`; t = t.replace(m[0], blank); } }
    for (const [re, v] of CONDITIONS) { const m = t.match(re); if (m) { f.condition = v; t = t.replace(re, blank); break; } }
    for (const [re, v] of PAYMENTS) {
      const m = re.exec(t);
      if (!m) continue;
      const side = sideAt(m.index);
      if (side === "sell") f.sellPayment ||= v; else f.buyPayment ||= v;
      t = t.slice(0, m.index) + blank(m[0]) + t.slice(m.index + m[0].length);
    }
    for (const [re, v] of PLATFORMS) {
      const m = re.exec(t);
      if (!m) continue;
      if (out.kind === "sale") f.soldVia ||= v; else out.platform ||= v;
      t = t.slice(0, m.index) + blank(m[0]) + t.slice(m.index + m[0].length);
    }

    /* Names: "from Mike", "to Carlos Diaz". */
    const nameAfter = (word) => {
      const re = new RegExp(`\\b${word}\\s+([A-Za-z][A-Za-z'.-]*(?:\\s+[A-Za-z][A-Za-z'.-]*){0,3})`, "i");
      const m = re.exec(t);
      if (!m) return "";
      const words = [];
      for (const w of m[1].split(/\s+/)) { if (STOP.has(fold(w).replace(/[.']/g, ""))) break; words.push(w); }
      const name = words.slice(0, 3).join(" ").replace(/[.,]+$/, "");
      if (name) t = t.slice(0, m.index) + blank(m[0].slice(0, m[0].indexOf(m[1]) + name.length)) + t.slice(m.index + m[0].indexOf(m[1]) + name.length);
      return name ? cap(name) : "";
    };
    const from = nameAfter("from") || (out.kind === "wish" ? nameAfter("with") : "");
    const to = nameAfter("to");
    if (from) f.buyFrom = from;
    if (to && out.kind === "sale") f.soldTo = to;
    if (!f.buyFrom && out.platform) f.buyFrom = out.platform;

    /* Remaining tokens: references, serials, bare prices, the year. */
    const tokens = [];
    for (const m of t.matchAll(/[A-Za-z0-9][A-Za-z0-9.\/,-]*[A-Za-z0-9]|\d/g)) tokens.push({ s: m[0], at: m.index });
    const refScore = (s) => {
      const info = ctx.lookup(s);
      if (info?.how === "list") return 4;
      if (ctx.knownRefs.has(normRef(s))) return 3;
      if (info?.how === "pattern") return 2;
      return 0;
    };
    const used = new Set();
    // Pure-digit numbers: a reference only if it's a known one; otherwise money or the year.
    let refCands = [];
    tokens.forEach((tk, i) => {
      const s = tk.s.replace(/[.,]+$/, "");
      const pure = /^\d[\d,]*(\.\d+)?$/.test(s);
      const hasDigit = /\d/.test(s), hasLetter = /[a-z]/i.test(s);
      if (pure) {
        const n = parseFloat(s.replace(/,/g, ""));
        const before = t.slice(0, tk.at);
        const next = tokens[i + 1];
        // "126610 LN" spoken with a space
        if (next && /^[A-Za-z]{1,4}$/.test(next.s) && ctx.lookup(s + next.s)?.how === "list") {
          refCands.push({ s: (s + next.s).toUpperCase(), score: 4 }); used.add(i); used.add(i + 1); return;
        }
        if (!MONEYWORD.test(before) && s.replace(/,/g, "").length >= 4 && refScore(s) >= 3) { refCands.push({ s, score: refScore(s) }); used.add(i); return; }
        if (!MONEYWORD.test(before) && /^\d{4}$/.test(s) && n >= 1950 && n <= thisYear + 1 && !f.year) { f.year = s; used.add(i); return; }
        const strong = MONEYWORD.test(before);
        const small = slotAt(tk.at) === "fee" || slotAt(tk.at) === "extra";
        if (n >= 100 || strong || small) { prices.push({ v: n, at: tk.at, strong: strong || small }); used.add(i); }
        return;
      }
      if (hasDigit && (hasLetter || /[.\/-]/.test(s)) && normRef(s).length >= 4) {
        // A word like "41mm" is a size, not a reference.
        if (/^\d{2}\s?mm$/i.test(s)) return;
        refCands.push({ s: s.toUpperCase(), score: refScore(s), i });
        used.add(i);
      }
    });
    refCands.sort((a, b) => b.score - a.score);
    if (!f.ref && refCands.length) f.ref = refCands.shift().s;
    if (!f.serial && refCands.length && f.ref) {
      const c = refCands.find((r) => r.score === 0 && normRef(r.s).length >= 5);
      if (c) { f.serial = c.s; out.notes.push(`Took ${c.s} as the serial`); }
    }

    /* Put each price in its place. */
    // Prices said with "$", "for", "paid"… go first; a bare number only fills what's still empty.
    prices.sort((a, b) => (b.strong - a.strong) || (a.at - b.at));
    if (wish) {
      for (const p of prices.sort((a, b) => a.at - b.at)) {
        const before = t.slice(Math.max(0, p.at - 32), p.at);
        const key = /\b(target|offer(?:ed)?|max|my\s+price|get\s+it\s+(?:for|at)|pay|budget|counter(?:ed)?)\b[^$\d]*$/i.test(before) ? "target" : "ask";
        if (f[key] === undefined) f[key] = p.v;
        else if (key === "ask" && f.target === undefined) f.target = p.v;
      }
      prices.length = 0;
    }
    for (const p of prices) {
      const slot = slotAt(p.at);
      const key = slot === "sell" ? "sellPrice" : slot === "fee" ? (out.kind === "sale" ? "sellFees" : "extraCosts") : slot === "extra" ? "extraCosts" : "buyPrice";
      if (f[key] === undefined) f[key] = p.v;
      else if (key === "sellFees" || key === "extraCosts") f[key] += p.v;
      else if (key === "buyPrice" && f.sellPrice === undefined && out.kind === "sale") f.sellPrice = p.v;
    }
    if (out.kind === "sale" && f.sellPrice === undefined && f.buyPrice !== undefined && !marks.some((m) => m.slot === "buy")) {
      f.sellPrice = f.buyPrice; delete f.buyPrice;
    }

    /* Brand & model from words, when there's no reference to go on. */
    const lower = " " + fold(line).replace(/[^a-z0-9&.' -]/g, " ") + " ";
    let hit = null;
    for (const [k, v] of BRANDS) { const i = lower.indexOf(" " + k + " "); if (i >= 0) { hit = { i, k, v, skip: true }; break; } }
    if (!hit) for (const [k, v] of MODELS) { const i = lower.indexOf(" " + k + " "); if (i >= 0) { hit = { i, k, v, skip: false }; break; } }
    for (const { i, k, v, skip } of hit ? [hit] : []) {
      out.brand = v;
      const rest = lower.slice(skip ? i + k.length + 2 : i + 1).split(/\s+/);
      const words = [];
      for (const [j, w] of rest.entries()) {
        // A 2-digit number belongs to the model ("Datejust 41", "Black Bay 58"); a year, price or "45 mm" ends it.
        const size = /^\d{2}$/.test(w) && words.length && !/^mm\b/.test(rest[j + 1] || "");
        if (!w || STOP.has(w) || (/^\d/.test(w) && !size) || (/\d/.test(w) && w.length >= 5)) break;
        words.push(w.replace(/[.,!?]+$/, ""));
        if (words.length >= 4) break;
      }
      if (words.length) out.modelWords = words.join(" ");
      break;
    }

    /* Fill from the reference. */
    if (f.ref) {
      const info = ctx.lookup(f.ref);
      if (info) {
        if (info.brand) f.brand = info.brand;
        if (info.model) f.model = info.model;
        if (info.caseInfo && !f.caseInfo) f.caseInfo = info.caseInfo;
        if (info.ref && normRef(info.ref) === normRef(f.ref)) f.ref = info.ref;
      }
    }
    if (!f.brand && out.brand) f.brand = out.brand;
    if (!f.model && out.modelWords) f.model = cap(out.modelWords).replace(/\bGmt\b/g, "GMT").replace(/\bIi\b/g, "II");

    /* Which watch in stock a sale is about. */
    if (out.kind === "sale") out.match = matchStock(line, f, ctx.stock);
    // Bought and sold in the same line: a watch you're entering now, not one already in stock (unless it's clearly the same one).
    BUYWORD.lastIndex = 0;
    out.flip = out.kind === "sale" && BUYWORD.test(t) && f.buyPrice !== undefined;
    BUYWORD.lastIndex = 0;
    return out;
  }

  const NICK = { sub: "submariner", subby: "submariner", dj: "datejust", speedy: "speedmaster", bb: "black bay", bb58: "black bay 58",
    gmt: "gmt master", ro: "royal oak", nauti: "nautilus", aqua: "aquanaut", navi: "navitimer", sm: "seamaster", explorer: "explorer",
    yacht: "yacht master", yachtmaster: "yacht master", skydweller: "sky dweller", daydate: "day date", pp: "patek" };
  function matchStock(raw, f, stock) {
    let text = " " + fold(raw).replace(/[^a-z0-9]+/g, " ") + " ";
    for (const [k, v] of Object.entries(NICK)) text = text.replace(new RegExp(` ${k} `, "g"), ` ${k} ${v} `);
    const lineWords = text.trim().split(" ").filter((x) => x.length >= 3 && !STOP.has(x) && !/^\d+$/.test(x));
    const compact = normRef(raw);
    const scored = stock.map((w) => {
      let s = 0;
      const sr = normRef(w.serial), rf = normRef(w.ref);
      if (sr.length >= 4 && (compact.includes(sr) || normRef(f.serial) === sr)) s += 100;
      if (rf.length >= 4 && (normRef(f.ref) === rf || compact.includes(rf))) s += 50;
      const mw = fold(w.model).replace(/[^a-z0-9]+/g, " ").split(" ").filter((x) => x.length >= 3 && !STOP.has(x));
      for (const x of mw) {
        if (text.includes(" " + x + " ")) s += 10;
        else if (x.length >= 5 && lineWords.some((l) => x.startsWith(l))) s += 6;
      }
      if (w.brand && text.includes(" " + fold(w.brand).split(" ")[0] + " ")) s += 5;
      return { w, s };
    }).filter((x) => x.s >= 6).sort((a, b) => b.s - a.s);
    if (!scored.length) return { ids: [] };
    const top = scored[0].s;
    const best = scored.filter((x) => x.s === top);
    return { ids: best.map((x) => x.w.id), others: scored.filter((x) => x.s < top).slice(0, 4).map((x) => x.w.id) };
  }

  return { split, parse };
})();
