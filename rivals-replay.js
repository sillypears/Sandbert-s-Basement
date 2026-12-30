/* rivals-replay.js — RIVALS 2 .rpl decoder for the browser (and Node).
 *
 * JavaScript port of the Python package rivals_replay/ (container.py,
 * snapshot.py, entity.py, timeline.py, compact.py). The Python code is the
 * reference implementation; semantics and IDA provenance are documented there
 * and in re_notes/serializer/NOTES_1.7.5.md. Output of decodeReplay() is the
 * same "rivals2-replay-compact/2" document that `python -m rivals_replay
 * compact` writes.
 *
 * Per-build data (profile + schema) is registered with RR.registerBuild() by
 * the generated files in builds/<protocol>.js.
 *
 * Classic script (no modules) so the viewer also works from file://.
 */
(function (G) {
  "use strict";
  const RR = G.RR = G.RR || {};
  RR.builds = RR.builds || {};
  RR.knownBuilds = RR.knownBuilds || [];
  RR.registerBuild = (b) => { RR.builds[b.protocol] = b; };
  // character packs (silhouettes + hitbox data), built by
  // tools/silhouette/build_pack.js into chars/<entity>.js
  RR.chars = RR.chars || {};
  // Character packs: plain JSON ones register directly; binary "rr-pack/1" ones
  // (tools/silhouette/packfmt.js) are decoded first, so loadChar waits for that.
  const charDecodes = {};
  RR.registerChar = (c) => {
    if (c.format === "rr-pack/1")
      charDecodes[c.name] = decodePack(c).then((d) => (RR.chars[c.name] = d))
        .catch((e) => { console.error("character pack " + c.name + ":", e); return null; });
    else RR.chars[c.name] = c;
  };
  async function decodePack(c) {
    if (typeof DecompressionStream === "undefined") throw new Error("this browser has no DecompressionStream");
    const b64 = atob(c.data), zipped = new Uint8Array(b64.length);
    for (let i = 0; i < b64.length; i++) zipped[i] = b64.charCodeAt(i);
    const stream = new Blob([zipped]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const buf = new Uint8Array(await new Response(stream).arrayBuffer());
    let pos = 0;
    const uv = () => { let n = 0, m = 1, b; do { b = buf[pos++]; n += (b & 127) * m; m *= 128; } while (b & 128); return n; };
    const sv = () => { const n = uv(); return n % 2 ? -(n + 1) / 2 : n / 2; };
    const anims = {};
    for (const [name, n, hurtLen, rate, pts, hasR] of c.anims) {
      const polys = new Array(n);
      for (let f = 0; f < n; f++) {
        const loops = new Array(uv());
        let px = 0, py = 0;
        for (let l = 0; l < loops.length; l++) {
          const lp = new Array(uv() * 2);
          for (let i = 0; i < lp.length; i += 2) { px += sv(); py += sv(); lp[i] = px; lp[i + 1] = py; }
          loops[l] = lp;
        }
        polys[f] = loops;
      }
      const bones = {};
      for (const b of c.bones) {
        const arr = new Array(n); let px = 0, py = 0;
        for (let f = 0; f < n; f++) { px += sv(); py += sv(); arr[f] = [px / 10, py / 10]; }
        bones[b] = arr;
      }
      for (const b of pts || []) {                // bone-space hitbox offset points
        const arr = new Array(n); let px = 0, py = 0;
        for (let f = 0; f < n; f++) { px += sv(); py += sv(); arr[f] = [px / 10, py / 10]; }
        bones[b] = arr;
      }
      const hurt = new Array(n), prev = new Array(hurtLen).fill(0);
      for (let f = 0; f < n; f++) {
        const fr = new Array(hurtLen);
        for (let i = 0; i < hurtLen; i++) { prev[i] += sv(); fr[i] = prev[i] / 10; }
        hurt[f] = fr;
      }
      anims[name] = rate ? { n, polys, bones, hurt, rate } : { n, polys, bones, hurt };
      if (hasR) {                                 // per-frame capsule radius scale (packfmt.js)
        const nc = hurtLen / 4, hurtR = new Array(n), pr = new Array(nc).fill(100);
        for (let f = 0; f < n; f++) { const fr = new Array(nc); for (let i = 0; i < nc; i++) { pr[i] += sv(); fr[i] = pr[i] / 100; } hurtR[f] = fr; }
        anims[name].hurtR = hurtR;
      }
    }
    if (pos !== buf.length) throw new Error("pack data length mismatch");
    const { data, format, anims: _list, bones: _bones, ...meta } = c;
    return Object.assign(meta, { anims });
  }
  RR.decodePack = decodePack;
  // stage data (tools/silhouette/build_stages.js): blast zones per stage, skin -> stage
  RR.stages = null;
  RR.registerStages = (s) => { RR.stages = s; };
  // per-character data (tools/silhouette/build_chardata.js): max double jumps
  RR.charData = null;
  RR.registerCharData = (d) => { RR.charData = d; };
  // Data files (character packs, article data, build files) load after the page, so a
  // hard reload doesn't refresh them and browsers may reuse stale cached copies. On the
  // published site version.js carries the deploy number (?v=<number>: a new deploy is
  // never mixed with an older one's files); a local copy has none, so it uses a token
  // per page load and always fetches them fresh.
  const PAGE_LOAD = Date.now().toString(36);
  const bust = () => (RR.version && RR.version.version ? "?v=" + RR.version.version : "?t=" + PAGE_LOAD);
  // article data (tools/silhouette/build_articles.js): loaded once, on demand
  RR.articles = null;
  RR.registerArticles = (a) => { RR.articles = a; };
  let articlesLoad = null;
  RR.loadArticles = function (baseUrl) {
    if (RR.articles) return Promise.resolve(RR.articles);
    if (typeof document === "undefined") return Promise.resolve(null);
    if (!articlesLoad) articlesLoad = new Promise((res) => {
      const s = document.createElement("script");
      s.src = (baseUrl || "") + "articles.js" + bust();
      s.onload = () => res(RR.articles); s.onerror = () => res(null);
      document.head.appendChild(s);
    });
    return articlesLoad;
  };
  const charLoads = {};
  RR.loadChar = function (name, baseUrl) {
    if (RR.chars[name]) return Promise.resolve(RR.chars[name]);
    if (typeof document === "undefined" || !name) return Promise.resolve(null);
    if (!charLoads[name]) charLoads[name] = new Promise((res) => {
      const s = document.createElement("script");
      s.src = (baseUrl || "chars/") + name + ".js" + bust();
      s.onload = () => res(charDecodes[name] || RR.chars[name] || null);
      s.onerror = () => res(null);
      document.head.appendChild(s);
    });
    return charLoads[name];
  };

  class Fail extends Error {}
  RR.Fail = Fail;
  class Unsupported extends Error {}
  RR.Unsupported = Unsupported;

  const MOD = 268435456; // 1 << 28
  const P2 = []; for (let i = 0; i <= 64; i++) P2.push(Math.pow(2, i));
  const utf8 = new TextDecoder("utf-8");
  const latin1 = new TextDecoder("latin1");

  function bitlen(x) {
    if (x <= 0) return 0;
    if (x < 4294967296) return 32 - Math.clz32(x);
    let w = 0; while (x >= 1) { x = Math.floor(x / 2); w++; } return w;
  }

  // ------------------------------------------------------------ BitReader
  class BitReader {
    constructor(data, bitpos, endBit) {
      this.d = data; this.p = bitpos || 0;
      this.n = endBit == null ? data.length * 8 : endBit;
    }
    remaining() { return this.n - this.p; }
    read(n) { // n <= 53, MSB-first
      if (n === 0) return 0;
      if (this.p + n > this.n) throw new Fail("bit overrun: need " + n + " bits @" + this.p + " (end " + this.n + ")");
      let v = 0, p = this.p, rem = n;
      const d = this.d;
      while (rem > 0) {
        const bo = p & 7, take = Math.min(8 - bo, rem);
        const bits = (d[p >> 3] >> (8 - bo - take)) & ((1 << take) - 1);
        v = v * (1 << take) + bits; p += take; rem -= take;
      }
      this.p = p; return v;
    }
    readBig(n) { // arbitrary width as BigInt
      let v = 0n, rem = n;
      while (rem > 0) { const t = Math.min(32, rem); v = (v << BigInt(t)) | BigInt(this.read(t)); rem -= t; }
      return v;
    }
    bit() { return this.read(1); }
    int32(mn, mx) {
      if (mx < mn) throw new Fail("read_int32 max<min (" + mn + "," + mx + ") @" + this.p);
      const span = mx - mn, w = bitlen(span);
      if (w === 0) return mn;
      const raw = this.read(w);
      if (raw > span) throw new Fail("read_int32 raw " + raw + " > span " + span + " @" + this.p);
      return mn + raw;
    }
    turn() { return this.int32(-1, 0xFFFFFFF); }
    cstring(limit) {
      limit = limit || 1024; const buf = [];
      for (;;) {
        const b = this.read(8); if (b === 0) return new Uint8Array(buf);
        buf.push(b); if (buf.length >= limit) throw new Fail("string longer than " + limit + " @" + this.p);
      }
    }
  }
  RR.BitReader = BitReader;

  // flat-encoding writer (next record's baseline)
  class Writer {
    constructor() { this.buf = new Uint8Array(256); this.n = 0; }
    _grow(bits) {
      const need = (this.n + bits + 7) >> 3;
      if (need > this.buf.length) { let s = this.buf.length; while (s < need) s *= 2; const b = new Uint8Array(s); b.set(this.buf); this.buf = b; }
    }
    put(v, w) {
      if (!w) return;
      this._grow(w);
      if (typeof v === "bigint") {
        for (let i = w - 1; i >= 0; i--) this._bit(Number((v >> BigInt(i)) & 1n));
        return;
      }
      let rem = w;
      while (rem > 0) {
        const bo = this.n & 7, take = Math.min(8 - bo, rem);
        const bits = Math.floor(v / P2[rem - take]) % P2[take];
        this.buf[this.n >> 3] |= bits << (8 - bo - take);
        this.n += take; rem -= take;
      }
    }
    _bit(b) { if (b) this.buf[this.n >> 3] |= 1 << (7 - (this.n & 7)); this.n++; }
    result() { return { bytes: this.buf.slice(0, (this.n + 7) >> 3), nbits: this.n }; }
  }
  class Tee {
    constructor(r, w) { this.r = r; this.w = w; }
    read(n) { const v = this.r.read(n); if (this.w) this.w.put(v, n); return v; }
    readBig(n) { const v = this.r.readBig(n); if (this.w) this.w.put(v, n); return v; }
    get p() { return this.r.p; }
  }

  function wrapAdd(a, b) { return ((a + b) % MOD + MOD) % MOD; }
  function wrapSub(a, b) {
    let v = a - b; const half = MOD / 2;
    if (v <= -half) return v + MOD; if (v >= half) return v - MOD; return v;
  }
  function cround(x) { return x >= 0 ? Math.floor(x + 0.5) : Math.ceil(x - 0.5); }

  // ------------------------------------------------------------ container
  function parseContainer(buf) {
    const data = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let p = 0;
    const need = (n, what) => { if (p + n > data.length) throw new Fail("truncated reading " + what + " @0x" + p.toString(16)); };
    const u8 = (w) => { need(1, w); return data[p++]; };
    const u32 = (w) => { need(4, w); const v = dv.getUint32(p, true); p += 4; return v; };
    const i32 = (w) => { need(4, w); const v = dv.getInt32(p, true); p += 4; return v; };
    const fstring = (w) => {
      const n = i32(w + " length");
      if (n === 0) return "";
      if (n > 0) {
        if (n > 4096) throw new Fail(w + " length " + n + " too large");
        need(n, w); const raw = data.subarray(p, p + n); p += n;
        return latin1.decode(raw.subarray(0, n - 1));
      }
      const m = -n; need(2 * m, w);
      const raw = data.slice(p, p + 2 * m); p += 2 * m;
      return new TextDecoder("utf-16le").decode(raw.subarray(0, 2 * m - 2));
    };
    const ftext = (w) => {
      const flags = u32(w); const hist = (u8(w) << 24) >> 24;
      if (hist !== -1) throw new Fail(w + " history type " + hist + " unsupported");
      const has = u32(w); return { flags, text: has ? fstring(w) : "" };
    };
    const hexLE = (off) => { let s = ""; for (let i = 7; i >= 0; i--) s += data[off + i].toString(16).padStart(2, "0"); return s; };
    need(8, "protocol id");
    const h = { protocol: hexLE(0) }; p = 8;
    if (u32("magic") !== 0x52504C02) throw new Fail("not a Rivals 2 replay (bad LPR magic)");
    h.start_ms = u32(); h.end_ms = u32();
    const nmods = u32();
    if (nmods > 64) throw new Fail("mod count " + nmods);
    h.mods = []; for (let i = 0; i < nmods; i++) h.mods.push(fstring("mod id"));
    const np = u8();
    h.stage_skin = fstring("stage skin");
    // FRivalsReplayHeaderData: IsFavorite (UE bool as u32), MatchType
    // (EReplayMatchType: 0 None, 1 Local, 2 Online, 3 Ranked), Title, Description
    need(4, "is_favorite"); h.is_favorite = (dv.getUint32(p, true) !== 0); p += 4;
    h.match_type = u8();
    h.title = ftext("title"); h.description = ftext("description");
    h.players = [];
    for (let i = 0; i < np; i++) {
      h.players.push({ index: i, slot: u8(), character: fstring("character"), skin: fstring("skin"),
        color_slot: u8(), respawn_platform: fstring("respawn"), death_effect: fstring("death"), critical_hit: fstring("crit") });
    }
    const chunks = [];
    while (p < data.length) {
      const rec = p, size = u32("chunk size");
      if (size < 48) throw new Fail("chunk record size " + size);
      need(size - 4, "chunk body");
      const idx = dv.getUint32(p, true), t0 = dv.getUint32(p + 4, true), t1 = dv.getUint32(p + 8, true);
      const snLen = dv.getUint32(p + 12, true) + dv.getUint32(p + 16, true) * 4294967296;
      if (snLen !== size - 24) throw new Fail("chunk " + chunks.length + " snapnet length mismatch");
      const sn = rec + 24;
      const br = new BitReader(data, sn * 8, (sn + snLen) * 8);
      const proto = br.read(32).toString(16).padStart(8, "0") + br.read(32).toString(16).padStart(8, "0");
      const sess = br.read(32).toString(16).padStart(8, "0") + br.read(32).toString(16).padStart(8, "0");
      const cidx = br.read(31), cstart = br.read(31);
      if (proto !== h.protocol) throw new Fail("chunk protocol id mismatch");
      if (cidx !== idx || cstart !== t0) throw new Fail("chunk header mismatch");
      chunks.push({ index: idx, t0_ms: t0, t1_ms: t1, session: sess,
        payload_bit: sn * 8 + 190, end_bit: (sn + snLen) * 8 });
      p = rec + size;
    }
    return { header: h, chunks, data };
  }
  RR.parseContainer = parseContainer;

  function splitAsset(s) { if (!s) return null; const i = s.indexOf(":"); return i >= 0 ? s.slice(i + 1) : s; }

  function parseFilename(name) {
    const m = /^(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})-(\d+)-(.*)-Game(\d+)\.rpl$/.exec(name || "");
    if (!m) return { players: [] };
    const players = []; const re = /(?:^|-)(.+?)\((\w+)\)/g; let pm;
    while ((pm = re.exec(m[6]))) players.push({ name: pm[1], char_code: pm[2] });
    return { local_time: m[1] + " " + m[2] + ":" + m[3] + ":" + m[4] + "." + m[5], game_number: +m[7], players };
  }
  RR.parseFilename = parseFilename;

  // ------------------------------------------------------------ profile
  function makeProfile(d) {
    const c = d.config;
    return {
      protocol: d.protocol_id_hex, tick_rate: c.tick_rate, max_entities: c.max_entities, max_events: c.max_events,
      max_players: c.max_players, lagcomp_ms: c.lagcomp_ms, ticks_per_send: c.ticks_per_server_send,
      entity_names: d.entity_types.map((e) => e.name), event_names: d.event_types.map((e) => e.name),
      n_pools: d.string_pools.length, scenes: d.scenes,
      pool_widths: d.pool_widths, default_pool_width: d.default_pool_width, flags: d.record_flags,
      f0_max: d.f0_max, event_turn_flags: d.event_turn_flags,
      poolWidth(i) { return this.pool_widths[String(i)] != null ? this.pool_widths[String(i)] : this.default_pool_width; },
    };
  }

  // ------------------------------------------------------------ entity decoder
  const TIERS = [3, 19, 83, 2147483647];

  function rInt32(r, mn, mx) {
    const span = mx - mn; if (span < 0) throw new Fail("int32 max<min");
    const w = bitlen(span); const raw = w ? r.read(w) : 0;
    if (raw > span) throw new Fail("int32 raw " + raw + " > span " + span);
    return mn + raw;
  }
  function rUint(r, mx) {
    const w = bitlen(mx); const v = w ? r.read(w) : 0;
    if (v > mx) throw new Fail("uint " + v + " > max " + mx);
    return v;
  }
  const f64buf = new DataView(new ArrayBuffer(8));
  function rFloatRaw(r) { f64buf.setUint32(0, r.read(32)); return f64buf.getFloat32(0); }
  function bigToDouble(b) { f64buf.setBigUint64(0, BigInt.asUintN(64, b)); return f64buf.getFloat64(0); }
  function rDoubleRaw(r) { return bigToDouble(r.readBig(64)); }
  function rFloatRange(r, mn, mx, step) {
    if (step < 1.1754944e-38) return rFloatRaw(r);
    const span = Math.fround(mx - mn), n = Math.fround(span / step);
    if (n >= 2147483600.0) return rFloatRaw(r);
    const t = Math.trunc(n), cnt = t + (n > t ? 1 : 0), w = bitlen(cnt);
    if (w === 0) return mn;
    const full = P2[w] - 1, q = w > 23 ? step : span / full;
    const raw = r.read(w);
    return Math.min(mn + raw * q, mx);
  }
  function rDoubleRange(r, mn, mx, step) {
    if (step < 2.225073858507201e-308) return rDoubleRaw(r);
    const span = mx - mn, n = span / step;
    if (n >= 9.223372036854776e18) return rDoubleRaw(r);
    const t = Math.trunc(n), cnt = (t % 4294967296) + (n > t ? 1 : 0), w = bitlen(cnt);
    if (w === 0) return mn;
    const full = P2[w] - 1, q = w > 52 ? step : span / full;
    const raw = r.read(w);
    return Math.min(mn + raw * q, mx);
  }
  function compressedValue(raw, e, m) { // raw: number (w <= 53)
    const sign = Math.floor(raw / P2[e + m]) % 2, exp = Math.floor(raw / P2[m]) % P2[e], man = raw % P2[m];
    const bias = P2[e - 1] - 1;
    if (exp === 0 && man === 0) return sign ? -0 : 0;
    const val = (1 + man / P2[m]) * Math.pow(2, exp - bias);
    return sign ? -val : val;
  }
  function rCompressed(r, e, m) { return compressedValue(r.read(e + m + 1), e, m); }

  function should(node, flags) {
    if (flags & 1) return true;
    switch (node.cond || 0) {
      case 1: return false;
      case 2: return !!(flags & 4); case 3: return !(flags & 4);
      case 4: return !!(flags & 8); case 5: return !(flags & 8);
      case 6: return !!(flags & 0xC); case 7: return !(flags & 0xC);
      default: return true;
    }
  }

  function floatVal(node, r) {
    const m = node.mode;
    if (m === 0) return rFloatRange(r, node.min, node.max, node.step);
    if (m === 2) { const s = r.read(1); const v = rFloatRange(r, 0.0, node.max, node.step); return s ? v : -v; }
    return rCompressed(r, node.exp, node.man);
  }
  // vector component raw tuple: [type, value, width]
  function vecRaw(node, i, r) {
    const m = node.mode;
    if (m === 1) { const w = node.exp + node.man + 1; return ["c", r.read(w), w]; }
    if (!node.quant[i]) return ["d", r.readBig(64), 64];
    if (m === 0) return ["q0", rUint(r, node.qmax[i]), 0];
    if (m === 2) { const s = r.read(1); const mag = rUint(r, node.qmax[i]); return ["q2", s ? mag : -mag, 0]; }
    throw new Fail("vector mode " + m);
  }
  function vecVal(node, i, c) {
    const [t, v] = c;
    if (t === "c") return compressedValue(v, node.exp, node.man);
    if (t === "d") return bigToDouble(v);
    if (t === "q0") return v * node.step[i] + node.min[i];
    return v * node.step[i];
  }
  function vecPut(node, i, c, W) {
    const [t, v, w] = c;
    if (t === "c" || t === "d") W.put(v, w);
    else if (t === "q0") W.put(v, bitlen(node.qmax[i]));
    else { W.put(v >= 0 ? 1 : 0, 1); W.put(Math.abs(v), bitlen(node.qmax[i])); }
  }
  function quatVal(node, r) {
    const bits = node.bits, mx = bits < 32 ? P2[bits] - 1 : 0xFFFFFFFF;
    const big = rUint(r, 3), q = [0, 0, 0, 0]; let ss = 0;
    for (let i = 0; i < 4; i++) {
      if (i === big) continue;
      const raw = rUint(r, mx); q[i] = ((raw / mx) * 2.0 - 1.0) / Math.SQRT2; ss += q[i] * q[i];
    }
    q[big] = Math.sqrt(Math.max(0, 1 - ss));
    return q;
  }
  function stringVal(node, r, pools) {
    if (node.poolable && r.read(1)) {
      const cap = node.capacity;
      if (node.pool < 0 || cap <= 0) throw new Fail("pooled string without pool (" + node.name + ")");
      const idx = rInt32(r, 0, cap - 1);
      let s = null;
      if (pools && node.pool < pools.length) { const l = pools[node.pool]; s = idx < l.length ? l[idx] : null; }
      return { pool: node.pool, id: idx, s };
    }
    const buf = [];
    for (;;) {
      const b = rUint(r, 0xFF); if (b === 0) break; buf.push(b);
      if (buf.length > 4096) throw new Fail("inline string too long (" + node.name + ")");
    }
    return utf8.decode(new Uint8Array(buf));
  }
  function leafValue(node, r, pools) {
    const k = node.kind;
    if (k === "bool") return r.read(1);
    let disc = null;
    if (node.interp) disc = r.read(1);
    let v;
    switch (k) {
      case "int32": v = rInt32(r, node.min, node.max); break;
      case "entity_index": v = rInt32(r, -1, node.max); break;
      case "float": v = floatVal(node, r); break;
      case "double": {
        const m = node.mode;
        if (m === 0) v = rDoubleRange(r, node.min, node.max, node.step);
        else if (m === 2) { const s = r.read(1); v = rDoubleRange(r, 0.0, node.max, node.step); v = s ? v : -v; }
        else v = rCompressed(r, node.exp, node.man);
        break;
      }
      case "vector3": case "vector3d": case "vector2":
        v = node.quant.map((_, i) => vecVal(node, i, vecRaw(node, i, r))); break;
      case "rotator": v = node.components.map((c) => leafValue(c, r, pools)); break;
      case "variable_float": {
        const e = rUint(r, 31);
        if (e === 31) v = rCompressed(r, 8, 23);
        else if (e) v = ["varint", rUint(r, P2[e] - 1), e];
        else v = 0;
        break;
      }
      case "string": v = stringVal(node, r, pools); break;
      case "quat": v = quatVal(node, r); break;
      default: throw new Fail("no reader for serializer kind " + k + " (" + node.name + ")");
    }
    return disc === null ? v : { v, disc };
  }
  function defaultReader(node) {
    const d = node.default;
    if (!d) return null;
    if (d.missing) throw new Fail("default state of " + node.name + " missing from schema");
    if (!d._bytes) { const h = d.hex; const b = new Uint8Array(h.length / 2); for (let i = 0; i < b.length; i++) b[i] = parseInt(h.substr(2 * i, 2), 16); d._bytes = b; }
    return new BitReader(d._bytes, 0, d.nbits);
  }
  function readCount(r) {
    const tier = rInt32(r, 0, 3), lo = tier ? TIERS[tier - 1] + 1 : 0;
    return rInt32(r, lo, TIERS[tier]);
  }
  function putCount(W, n) {
    for (let t = 0; t < TIERS.length; t++) {
      const hi = TIERS[t];
      if (n <= hi) { const lo = t ? TIERS[t - 1] + 1 : 0; W.put(t, 2); W.put(n - lo, bitlen(hi - lo)); return; }
    }
    throw new Fail("array count " + n);
  }
  const GROUPS = ["leaves", "nested", "arrays"];

  class Decoder {
    constructor(schema) { this.types = schema.entity_types; this.events = schema.event_types; this.pools = null; }

    // flat (vt+56): consume from baseline B, mirror into W, return values
    flat(node, flags, B, W) {
      const k = node.kind;
      if (k === "actor" || k === "object") {
        const out = {};
        for (const g of GROUPS) for (const c of node[g]) {
          if (c.dim === 1) out[c.node.name] = this.flat(c.node, flags, B, W);
          else { const vals = []; for (let i = 0; i < c.dim; i++) vals.push(this.flat(c.node, flags, B, W)); out[c.node.name] = vals; }
        }
        if (k === "actor") Object.assign(out, this.flatActorTail(node, flags, B, W));
        return out;
      }
      const src = new Tee(B, W);
      if (k === "array") { const n = readCount(src); const out = []; for (let i = 0; i < n; i++) out.push(this.flat(node.elem, flags, B, W)); return out; }
      return should(node, flags) ? leafValue(node, src, this.pools) : null;
    }
    flatActorTail(node, flags, B, W) {
      const xf = node.transforms, mode = node.mode, out = {};
      if (mode & 0xFD) { out[xf.pos_a.name] = this.flat(xf.pos_a, flags, B, W); out[xf.pos_b.name] = this.flat(xf.pos_b, flags, B, W); }
      if (mode >= 2) { out[xf.rot_a.name] = this.flat(xf.rot_a, flags, B, W); out[xf.rot_b.name] = this.flat(xf.rot_b, flags, B, W); }
      if (mode === 4) { const z = new Tee(B, W).read(1); if (!z) { out._AngularVelocity = this.flat(xf.angvel, flags, B, W); out._Velocity = this.flat(xf.vel, flags, B, W); } }
      for (const c of node.components) out[c.name] = this.flat(c, flags, B, W);
      return out;
    }

    disp(node, bflags, cflags, R, B, W) {
      if (node.kind === "bool") {
        const bb = B && should(node, bflags) ? B : null;
        if (should(node, cflags)) { if (bb) bb.read(1); const v = R.read(1); W.put(v, 1); return v; }
        if (bb) this.flat(node, bflags, bb, null);
        return null;
      }
      let bb = B && should(node, bflags) ? B : null;
      if (!should(node, cflags)) { if (bb) this.flat(node, bflags, bb, null); return null; }
      if (!bb) { bb = (node.kind === "actor" || node.kind === "object") ? defaultReader(node) : null; bflags = 1; }
      if (!bb) return this.body(node, bflags, cflags, R, null, W);
      if (R.read(1)) return this.body(node, bflags, cflags, R, bb, W);
      return this.flat(node, bflags, bb, W); // copied from baseline: its value
    }
    body(node, bflags, cflags, R, B, W) {
      const k = node.kind;
      if (k === "actor" || k === "object") {
        const out = {};
        for (const g of GROUPS) for (const c of node[g]) {
          if (c.dim === 1) out[c.node.name] = this.disp(c.node, bflags, cflags, R, B, W);
          else { const vals = []; for (let i = 0; i < c.dim; i++) vals.push(this.disp(c.node, bflags, cflags, R, B, W)); out[c.node.name] = vals; }
        }
        if (k === "actor") Object.assign(out, this.actorTail(node, bflags, cflags, R, B, W));
        return out;
      }
      if (k === "array") return this.array(node, bflags, cflags, R, B, W);
      if (k === "vector2" || k === "vector3" || k === "vector3d") return this.vectorBody(node, R, B, W);
      if (k === "rotator") return this.rotatorBody(node, bflags, cflags, R, B, W);
      if (B) leafValue(node, B, this.pools);
      return leafValue(node, new Tee(R, W), this.pools);
    }
    vectorBody(node, R, B, W) {
      const n = node.quant.length; let disc = null;
      if (node.interp) { if (B) B.read(1); disc = R.read(1); W.put(disc, 1); }
      let comps;
      if (!B) comps = node.quant.map((_, i) => vecRaw(node, i, R));
      else {
        const base = node.quant.map((_, i) => vecRaw(node, i, B));
        comps = [];
        for (let i = 0; i < n; i++) {
          if (!R.read(1)) { comps.push(base[i]); continue; }
          if (node.kind === "vector3d" && node.mode !== 1 && node.quant[i] && node.dmax[i] < node.qmax[i] && R.read(1)) {
            const s = R.read(1), mag = rUint(R, node.dmax[i]);
            const [t, bv, w] = base[i]; comps.push([t, bv + (s ? mag : -mag), w]);
          } else comps.push(vecRaw(node, i, R));
        }
      }
      comps.forEach((c, i) => vecPut(node, i, c, W));
      const v = comps.map((c, i) => vecVal(node, i, c));
      return disc === null ? v : { v, disc };
    }
    rotatorBody(node, bflags, cflags, R, B, W) {
      let disc = null;
      if (node.interp) { if (B) B.read(1); disc = R.read(1); W.put(disc, 1); }
      const v = node.components.map((c) => this.disp(c, bflags, cflags, R, B, W));
      return disc === null ? v : { v, disc };
    }
    actorTail(node, bflags, cflags, R, B, W) {
      const xf = node.transforms, mode = node.mode, out = {}; const keys = [];
      if (mode & 0xFD) keys.push("pos_a", "pos_b");
      if (mode >= 2) keys.push("rot_a", "rot_b");
      for (const key of keys) { const v = this.disp(xf[key], bflags, cflags, R, B, W); if (v !== null) out[xf[key].name] = v; }
      if (mode === 4) {
        const z = R.read(1); W.put(z, 1); const bz = B ? B.read(1) : 1;
        if (z) { if (!bz) { this.flat(xf.angvel, bflags, B, null); this.flat(xf.vel, bflags, B, null); } out._Velocity = [0, 0, 0]; }
        else {
          const base = !bz ? B : null;
          out._AngularVelocity = this.disp(xf.angvel, bflags, cflags, R, base, W);
          out._Velocity = this.disp(xf.vel, bflags, cflags, R, base, W);
        }
      }
      for (const c of node.components) out[c.name] = this.disp(c, bflags, cflags, R, B, W);
      return out;
    }
    array(node, bflags, cflags, R, B, W) {
      const elem = node.elem; let bcount = 0, n;
      if (B) { bcount = readCount(B); n = R.read(1) ? readCount(R) : bcount; }
      else n = readCount(R);
      putCount(W, n);
      const out = [];
      for (let i = 0; i < n; i++) out.push(this.disp(elem, bflags, cflags, R, i < bcount ? B : null, W));
      for (let i = n; i < bcount; i++) this.flat(elem, bflags, B, null);
      return out;
    }
    entity(typeId, R, bflags, cflags, baseBits) {
      const node = this.types[typeId];
      const B = baseBits ? new BitReader(baseBits.bytes, 0, baseBits.nbits) : null;
      const W = new Writer();
      const values = this.disp(node, bflags, cflags, R, B, W);
      return { values, bits: W.result() };
    }
    flatValues(node, flags, B) { return this.flat(node, flags, B, null); }
  }

  // SnapNetCore sub_1800921B0 on the replay path (see entity.py)
  function contextFlags(u16, players) {
    let f = 0;
    if (u16 >= 0) { f |= 8; if (players.has(u16)) f |= 2; }
    return f;
  }

  // ------------------------------------------------------------ record walker
  class Slot {
    constructor(prof) {
      this.cap = prof.max_players; this.players = new Set(); this.mapping = new Array(this.cap).fill(-1);
      this.ids = new Int32Array(prof.max_entities).fill(-1); this.u16 = new Int32Array(prof.max_entities).fill(-1);
      this.e8 = -1; this.f0 = -1; this.f4 = -1; this.ec = 0; this.scene = -1; this.turn = -1;
      this.pdata = new Map(); this.entities = new Map();
    }
    get ownerMin() {
      if (this.ec !== 0) return -1;
      let seen = null;
      for (let i = 0; i < this.cap; i++) {
        if (!this.players.has(i)) continue;
        const m = this.mapping[i]; if (m < 0) continue;
        if (m === i) return -1;
        if (seen === null) seen = m; else if (seen !== m) return -1;
      }
      return seen === null ? -1 : seen;
    }
  }

  function sane(s) {
    for (let i = 0; i < s.length; i++) {
      const o = s.charCodeAt(i);
      if ((o < 0x20 && s[i] !== "\t" && s[i] !== "\n" && s[i] !== "\r") || o === 0x7F) return false;
    }
    return true;
  }

  class Walker {
    constructor(prof, schema) {
      this.prof = prof; this.cap = prof.max_players; this.flags = prof.flags;
      this.pools = []; for (let i = 0; i < prof.n_pools; i++) this.pools.push([""]);
      this.poolIndex = this.pools.map(() => new Map([["", 0]]));
      this.dec = new Decoder(schema); this.dec.pools = this.pools;
      this.schema = schema; this.errors = [];
    }
    poolDelta(br) {
      if (!br.bit()) return;
      for (let pool = 0; pool < this.prof.n_pools; pool++) {
        if (!br.bit()) continue;
        let idx = br.read(this.prof.poolWidth(pool));
        for (;;) {
          const s = utf8.decode(br.cstring());
          if (!sane(s)) throw new Fail("pool " + pool + " insane string @" + br.p);
          const lst = this.pools[pool];
          if (idx >= lst.length) {
            const map = this.poolIndex[pool];
            let got = map.get(s);
            if (got === undefined) { got = lst.length; lst.push(s); map.set(s, got); }
            if (got !== idx) throw new Fail("pool " + pool + " id " + idx + " != find_or_add " + got);
          }
          if (!br.bit()) break;
          idx++;
        }
      }
    }
    players(br, base) {
      const slot = new Slot(this.prof); let changed = true;
      if (base) changed = !!br.bit();
      let ids;
      if (changed) { const count = br.int32(0, this.cap); ids = new Set(); for (let i = 0; i < count; i++) ids.add(br.int32(0, this.cap - 1)); }
      else ids = new Set(base.players);
      const mapping = new Array(this.cap).fill(-1);
      for (let i = 0; i < this.cap; i++) {
        if (!ids.has(i)) continue;
        if (br.bit()) mapping[i] = br.int32(0, this.cap - 1);
        else if (!changed && base) mapping[i] = base.mapping[i];
        else mapping[i] = i;
      }
      slot.players = ids; slot.mapping = mapping; return slot;
    }
    entityEntry(br, idx, base, ec) {
      const info = { idx }; const bp = !!(base && base.ids[idx] >= 0);
      let inheritAll = false, u16Inh = false, idInh = false;
      if (bp) {
        inheritAll = !!br.bit();
        if (inheritAll) { info.inherit_all = true; info.u16 = base.u16[idx]; info.type = base.ids[idx]; return this.body(br, info, base); }
        u16Inh = !!br.bit(); idInh = !!br.bit();
      }
      info.id_inherit = idInh;
      br.bit(); // flag1: unchanged since the previous send (see snapshot.py)
      if (ec < 0) br.bit(); // flag4 read only when slot 0xEC < 0
      if (this.flags & 8) br.read(this.cap); else br.bit(); // owners
      br.bit(); // flag 0x10
      info.u16 = u16Inh ? base.u16[idx] : (br.bit() ? br.int32(0, this.cap - 1) : -1);
      info.type = idInh ? base.ids[idx] : br.int32(0, this.prof.entity_names.length - 1);
      return this.body(br, info, base);
    }
    body(br, info, base) {
      let baseState = null;
      if (base && (info.inherit_all || info.id_inherit)) {
        const prev = base.entities.get(info.idx); if (prev) baseState = prev.state;
      }
      const cflags = contextFlags(info.u16, this.cur.players);
      let bflags = 0, baseBits = null;
      if (baseState) { bflags = contextFlags(baseState.u16, this.base.players); baseBits = baseState.bits; }
      const start = br.p;
      try {
        const r = this.dec.entity(info.type, br, bflags, cflags, baseBits);
        info.state = { bits: r.bits, u16: info.u16, values: r.values, hadBase: !!baseState };
      } catch (e) {
        if (!(e instanceof Fail)) throw e;
        throw new Fail("entity " + info.idx + " (" + this.prof.entity_names[info.type] + ") body: " + e.message + " @" + start);
      }
      return info;
    }
    entityPass(br, base, ec, which) {
      let last = -1; const ents = []; const maxe = this.prof.max_entities;
      for (;;) {
        let idx;
        if (br.bit()) {
          idx = last + 1;
          if (base) while (idx < maxe && (base.ids[idx] < 0 || which !== 0)) idx++;
          if (idx >= maxe) throw new Fail("entity scan exhausted @" + br.p);
        } else {
          idx = br.int32(-1, maxe - 1);
          if (idx < 0) return ents;
        }
        ents.push(this.entityEntry(br, idx, base, ec));
        last = idx;
      }
    }
    events(br, turn, base) {
      const nEv = this.prof.event_names.length;
      for (let i = 0; i < this.prof.max_events; i++) {
        if (!br.bit()) return;
        const tid = br.int32(0, nEv - 1);
        if (this.flags & 8) br.read(this.cap); else br.bit();
        const tf = this.prof.event_turn_flags[String(tid)];
        if (tf === undefined) throw new Fail("event age flag unknown for type " + tid);
        if (tf && !br.bit()) br.int32(1, base ? wrapSub(turn, base.turn) : 0x400);
        const node = this.schema.event_types[tid];
        if (!node) throw new Fail("no event serializer for type " + tid);
        this.dec.disp(node, 1, 1, br, null, new Writer());
      }
      throw new Fail("events list exceeded max_events");
    }
    simTimes(br, base, cur) {
      if (!(this.flags & 0x14)) return null;
      const cap = this.cap, P = Math.ceil(1000.0 / this.prof.tick_rate);
      const om = cur.ownerMin; let pos = om >= 0 ? om : 0;
      const out = new Map(); let more = br.bit();
      for (;;) {
        let pid;
        if (more) { if (pos >= cap) break; pid = pos; }
        else { pid = br.int32(-1, cap - 1); if (pid < 0) break; if (pid <= pos) throw new Fail("sim-times pid " + pid + " <= pos " + pos); }
        const bv = base && (this.flags & 4) ? base.pdata.get(pid) : undefined;
        let t, sub;
        if (bv !== undefined && bv >= 0 && bv < MOD) {
          t = br.bit() ? wrapAdd(Math.trunc(bv), this.prof.ticks_per_send) : br.turn();
          sub = br.bit() ? br.int32(0, P - 1) : Math.min(Math.round((bv - Math.floor(bv)) * (1000.0 / this.prof.tick_rate)), P - 1);
        } else { t = br.turn(); sub = br.int32(0, P - 1); }
        out.set(pid, t + sub / P);
        pos = om < 0 ? pid + 1 : cap;
        more = br.bit();
      }
      return out;
    }
    record(br, turn, base) {
      const prof = this.prof;
      this.poolDelta(br);
      const slot = this.players(br, base);
      if (br.bit()) {
        const tick = br.turn(); slot.ec = wrapSub(tick, turn);
        if (br.bit()) slot.e8 = br.int32(-1, prof.max_entities - 1);
        if (br.bit()) slot.f0 = br.int32(-1, prof.f0_max);
        slot.f4 = br.int32(0, Math.trunc(prof.lagcomp_ms / 1000.0 * prof.tick_rate));
      }
      this.cur = slot; this.base = base;
      if (base && !br.bit()) slot.scene = base.scene;
      else slot.scene = br.int32(-1, prof.scenes.length - 1);
      for (const which of [1, 0]) {
        for (const e of this.entityPass(br, base, slot.ec, which)) {
          slot.ids[e.idx] = e.type; slot.u16[e.idx] = e.u16;
          slot.entities.set(e.idx, { type: e.type, u16: e.u16, state: e.state });
        }
      }
      this.events(br, turn, base);
      const st = this.simTimes(br, base, slot);
      if (st) slot.pdata = st;
      slot.turn = turn;
      return slot;
    }
  }

  // ------------------------------------------------------------ timeline
  const CLOCK_START_FRAME = 100;
  // InputHistory bits (see rivals_replay/timeline.py for provenance)
  // InputsDown / InputsPressed bits: the exe's ERivalsBufferedInputAction (bit n = value
  // n), checked against a recorded button test; taunts are d-pad Up/Down/Left/Right
  const INPUT_BITS = {
    0x1: "stick_left", 0x2: "stick_right", 0x4: "stick_down", 0x8: "stick_up",
    0x10: "flick_left", 0x20: "flick_right", 0x40: "flick_down", 0x80: "flick_up",
    0x100: "cstick_left", 0x200: "cstick_right", 0x400: "cstick_down", 0x800: "cstick_up",
    0x1000: "attack", 0x2000: "grab", 0x4000: "jump", 0x8000: "full_hop", 0x10000: "short_hop",
    0x20000: "parry", 0x40000: "shield", 0x80000: "shield2", 0x100000: "shield3", 0x200000: "shield4",
    0x400000: "special", 0x800000: "strong",
    0x1000000: "taunt_up", 0x2000000: "taunt_down", 0x4000000: "taunt_left", 0x8000000: "taunt_right",
    0x10000000: "all_taunt", 0x20000000: "walk",
  };
  RR.INPUT_BITS = INPUT_BITS;
  // ERivalsHurtboxState (enum table read from the exe in IDA)
  const HURTBOX_STATES = ["Vulnerable", "Invulnerable", "Intangible", "Ungrabbable", "Unhitgrabbable", "Shielding",
    "Parrying", "ProjectileParrying", "ProjectileIntangible", "OnlyHittableByProjectileKiller", "Countering", "Default", "Inactive"];
  RR.HURTBOX_STATES = HURTBOX_STATES;
  // ERivalsCharacterState (enum table read from the exe in IDA; index = value)
  const CHARACTER_STATES = ["None", "AirDodge", "Attack", "CeilingBounce", "CrouchStart", "Crouch", "CrouchStand", "Dash", "DashStop", "Dead", "DoubleJump", "DoubleJumpBackward", "Fall", "FallStart", "Fidget1", "Fidget2", "FlinchLight", "FlinchHeavy", "FullHop", "FullHopBackward", "GetupNeutral", "GetupRollForward", "GetupRollBackward", "Grabbed", "GrabbedEscape", "GrabbedEscapeJump", "GrabbedHurt", "HitstunBounce", "HitstunBounceLight", "HitstunLand", "HitstunLandLight", "HitstunLight", "HitstunMedium", "HitstunHeavy", "HitstunUp", "HitstunDown", "Idle", "ItemPickup", "ItemThrowForward", "ItemThrowForwardHard", "ItemThrowUp", "ItemThrowUpHard", "ItemThrowDown", "ItemThrowDownHard", "ItemThrowDash", "ItemToss", "JumpSquat", "KnockdownStart", "Knockdown", "KnockdownHurt", "Land", "LandingLag", "LedgeSlip", "LedgeGrab", "LedgeHang", "LedgeJump", "LedgeJumpStart", "LedgeRoll", "LedgeStand", "Parry", "ParryFall", "ParryStun", "PlatDrop", "Respawn", "RollForward", "RollBackward", "Run", "RunStop", "RunTurn", "Shield", "ShieldBreak", "ShieldBreakStun", "ShieldRelease", "ShieldStart", "ShieldStun", "ShortHop", "ShortHopBackward", "SpotDodge", "TechCeiling", "TechGround", "TechRollForward", "TechRollBackward", "TechWall", "Teeter", "TeeterStart", "Thrown", "Tumble", "Walk", "WalkStop", "WalkTurn", "WallBounce", "WallJump", "WallJumpSquat", "WaveLand", "CubedSpinHorizontal", "CubedSpinVertical", "Custom1", "CustomStatus1", "CustomStatus2"];
  RR.CHARACTER_STATES = CHARACTER_STATES;
  // [{Attack, <value>}] -> [[attack, value], ...] (non-zero only), or null if empty
  const pairs = (items, key) => {
    if (!Array.isArray(items)) return null;
    const out = items.filter((it) => it && typeof it === "object" && it[key]).map((it) => [it.Attack, it[key]]);
    return out.length ? out : null;
  };
  const KILL_EFFECTS = { "Strong Hit Effect": "spark", "Critical Hit Effect": "critical" };
  // other effects exported as per-character events (as timeline.py FX_EVENTS)
  const FX_EVENTS = { "Fastfall": "fast_falls" };
  // hit indicators the game draws (as timeline.py INDICATORS): crouch-cancel ring, SDI arrow
  const INDICATORS = { "Crouch Cancel": "crouch_cancel", "SSDI": "sdi" };
  const enumDict = (names) => Object.fromEntries(names.map((n, i) => [String(i), n]).filter(([, n]) => n != null));

  function isPlainObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
  function plain(v) {
    if (isPlainObj(v)) {
      if ("v" in v && "disc" in v) return plain(v.v);
      if ("pool" in v && "id" in v) return v.s;
      const o = {}; for (const k in v) o[k] = plain(v[k]); return o;
    }
    if (Array.isArray(v)) return v.map(plain);
    return v;
  }
  function merge(prev, nw) {
    if (isPlainObj(nw) && nw.unchanged) return prev;
    if (isPlainObj(nw) && isPlainObj(prev) && !("v" in nw && "disc" in nw) && !("pool" in nw)) {
      const o = Object.assign({}, prev); for (const k in nw) o[k] = merge(prev[k], nw[k]); return o;
    }
    if (Array.isArray(nw) && Array.isArray(prev) && nw.length === prev.length) return nw.map((b, i) => merge(prev[i], b));
    if (Array.isArray(nw)) return nw.map((b) => merge(undefined, b));
    return nw;
  }
  function get(d, path) { for (const p of path) { if (!isPlainObj(d)) return undefined; d = d[p]; } return d; }
  // Same result as Python's round(v, nd): round the exact binary value, ties to even.
  // toFixed rounds the exact value too, but breaks exact ties upward, so ties are
  // detected from the exact decimal expansion and resolved to the even digit.
  function rnd(v, nd) {
    if (typeof v !== "number") return null;
    if (!isFinite(v)) return v;
    const exact = Math.abs(v).toFixed(Math.min(100, nd + 60));
    const dot = exact.indexOf("."), tail = exact.slice(dot + 1 + nd);
    if (/^50*$/.test(tail)) {                       // exact tie
      const kept = exact.slice(0, dot + 1 + nd).replace(".", "");
      let n = BigInt(kept); if (n % 2n === 1n) n += 1n;
      const str = n.toString().padStart(nd + 1, "0");
      const r = Number(nd ? str.slice(0, str.length - nd) + "." + str.slice(str.length - nd) : str);
      return v < 0 ? -r : r;
    }
    const r = Number(v.toFixed(nd));
    return r === 0 ? 0 : r;
  }
  function num(v) { return typeof v === "number" ? v : null; }

  // ------------------------------------------------------------ decode
  RR.loadBuild = function (protocol, baseUrl) {
    if (RR.builds[protocol]) return Promise.resolve(RR.builds[protocol]);
    if (!RR.knownBuilds.includes(protocol) || typeof document === "undefined")
      return Promise.reject(new Unsupported("This replay was recorded on a game version this viewer does not support yet (protocol " + protocol + ")."));
    return new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = (baseUrl || "builds/") + protocol + ".js" + bust();
      s.onload = () => RR.builds[protocol] ? res(RR.builds[protocol]) : rej(new Unsupported("build file did not register " + protocol));
      s.onerror = () => rej(new Unsupported("could not load build data for protocol " + protocol));
      document.head.appendChild(s);
    });
  };

  const tickYield = () => new Promise((r) => setTimeout(r, 0));

  RR.decodeReplay = async function (buf, fileName, opts) {
    opts = opts || {};
    const onProgress = opts.onProgress || (() => {});
    const rpl = parseContainer(buf);
    const h = rpl.header;
    const build = await RR.loadBuild(h.protocol, opts.buildsUrl);
    const prof = makeProfile(build.profile), schema = build.schema;
    const walker = new Walker(prof, schema);
    const dec = walker.dec;
    const defaults = new Map();
    const defaultValues = (tid) => {
      if (!defaults.has(tid)) {
        const node = schema.entity_types[tid]; let vals = {};
        if (node.default && node.default.hex != null) vals = dec.flatValues(node, 1, defaultReader(node));
        defaults.set(tid, vals);
      }
      return defaults.get(tid);
    };
    const nFrames = rpl.chunks.reduce((a, c) => a + Math.round((c.t1_ms - c.t0_ms) * prof.tick_rate / 1000), 0);
    const states = new Map();
    const frames = [];
    let stop = null;

    outer:
    for (let ci = 0; ci < rpl.chunks.length; ci++) {
      const ch = rpl.chunks[ci];
      const br = new BitReader(rpl.data, ch.payload_bit, ch.end_bit);
      let slot = null; const turn0 = cround(prof.tick_rate * ch.t0_ms / 1000.0) % MOD; let k = 0;
      while (br.remaining() >= 8) {
        const base = slot;
        const t = base ? wrapAdd(base.turn, prof.ticks_per_send) : turn0;
        try { slot = walker.record(br, t, base); }
        catch (e) {
          if (!(e instanceof Fail)) throw e;
          stop = { chunk: ch.index, record: k, error: e.message }; break outer;
        }
        // carry state forward (timeline.py Timeline.run)
        for (const [idx, ent] of slot.entities) {
          // timeline.py: start from the previous merged state only when the
          // body was decoded against a baseline of the same type
          const prev = states.get(idx);
          const start = ent.state.hadBase && prev && prev.tid === ent.type ? prev.vals : defaultValues(ent.type);
          states.set(idx, { tid: ent.type, vals: merge(start, ent.state.values) });
        }
        for (const idx of [...states.keys()]) if (!slot.entities.has(idx)) states.delete(idx);
        frames.push(extractFrame(t, slot, states, prof));
        k++;
      }
      onProgress((ci + 1) / rpl.chunks.length, frames.length, nFrames);
      await tickYield();
    }
    return buildCompact(frames, rpl, prof, fileName, stop, build.enums || {});
  };

  // ServerMatchInfo field -> compact key (as timeline.py SERVER_FIELDS)
  const SERVER_FIELDS = [["queue", "QueueName"], ["region", "Region"], ["match_id", "MatchID"],
    ["server_id", "ServerId"], ["vm_id", "VmId"], ["title_id", "TitleId"], ["build_id", "BuildId"], ["server_ip", "ServerIp"],   // ServerIp: 1.8.2.2 on
    ["player_count", "PlayerCount"], ["season", "SeasonIndex"], ["online", "bIsOnlineMatch"],
    ["ranked", "bIsRanked"], ["lobby", "bIsLobby"], ["singles", "bIsSingles"], ["doubles", "bIsDoubles"],
    ["ffa", "bIsFFA"], ["matchmade_crews", "bIsMatchmadeCrews"], ["listen_server", "bIsListenServer"],
    ["fair_lag_for_host", "bFairLagForHost"], ["backfilling", "bIsBackfilling"]];
  const MATCH_TYPES = { 0: "none", 1: "local", 2: "online", 3: "ranked" };
  const bool = (x) => (x == null ? null : !!x);
  // server / session state from a RivalsGameStateEntity's values (as timeline.py match_info)
  function matchInfo(v) {
    const sm = plain(v.ServerMatchInfo) || {}, on = plain(v.OnlineSession) || {}, gs = v.GameplaySession || {};
    const server = {};
    for (const [k, f] of SERVER_FIELDS) { const x = sm[f] ?? null; server[k] = f[0] === "b" ? bool(x) : x; }
    const state = {
      session_state: on.SessionState ?? null,             // ERivalsOnlineSessionState (7 Gameplay)
      state_start_frame: on.StateStartFrame ?? null,
      intra_session_state: on.IntraSessionState ?? null,
      all_connected: bool(on.bHaveAllPlayersConnected),
      current_session_state: plain(v.CurrentSessionState) ?? null,   // ERivalsSessionState (4 Gameplay)
      quit_session: bool(plain(gs.QuitSession)),
      sudden_death: bool(plain(gs.SuddenDeath)),
      overtimes: plain(gs.OvertimesTriggered) ?? null,
      match_count: plain(v.MatchCount) ?? null,
      tourney: bool(plain(v.TourneyModeEnabled)),          // off keeps WinsRequired at 2
      wins_required: plain(v.WinsRequired) ?? null,
      intangible_ledge_grabs: plain(get(v, ["GameplayModifiers", "NumIntangibleLedgeGrabs"])) ?? null,
      runback: bool(plain(v.bIsRunback)),
    };
    const notifications = [];
    for (const n of plain(v.ServerNotifications) || []) {
      if (isPlainObj(n)) notifications.push({ id: n.NotificationId ?? null, slot: n.NotificationSenderSlot ?? null, message: n.NotificationMessage ?? null });
    }
    return { server, state, notifications };
  }

  function extractFrame(turn, slot, states, prof) {
    const chars = [], players = {}, plats = [], arts = [], kfx = []; let game = {};
    for (const idx of [...states.keys()].sort((a, b) => a - b)) {
      const { tid, vals: v } = states.get(idx);
      const name = prof.entity_names[tid];
      const e = slot.entities.get(idx) || {};
      if (name === "rivalsgamestateentity") {
        const gs = v.GameplaySession || {};
        game = { gameplay_frame: plain(gs.GameplayFrame), time_setting_min: plain(v.TimeSettingInMinutes),
          session_frame: plain((v.OnlineSession || {}).SessionFrame), match: matchInfo(v),
          // result (as timeline.py): PlayerRanks (0 = 1st), the gameplay frame the match ended
          ranks: (plain(v.PlayerRanks) || []).map((r) => (isPlainObj(r) ? r.Value ?? null : r ?? null)),
          match_end_frame: plain(gs.MatchEndFrame) ?? null };
      } else if (name === "rivalsplayerentity") {
        players[e.u16] = { name: plain(v.DisplayName), tag: plain(v.PlayerTagName), stocks: plain(v.StocksRemaining),
          ping: plain(v.Ping), disconnected: plain(v.bIsDisconnected),       // network (as timeline.py)
          auto_save: plain(v.ReplayAutoSaveSetting),                          // ERivalsReplayAutoSaveSetting
          // result: set wins, gameplay frame defeated (int max = not), bMatchVictory per game
          wins: plain(v.Wins) ?? null, defeated: plain(v.GameplayFrameDefeated) ?? null,
          history: (plain(v.MatchHistory) || []).filter(isPlainObj).map((m) => m.bMatchVictory ?? null) };
      } else if (name === "rivalsvfxentity") {
        // kill effects (as timeline.py): spark = "Strong Hit Effect", critical screen =
        // "Critical Hit Effect"
        const fx = plain(v.VfxName);
        if (KILL_EFFECTS[fx] || FX_EVENTS[fx]) kfx.push({ entity: idx, name: fx, host: plain(v.HostEntityIndex) });
        else if (INDICATORS[fx]) {
          // where the game draws it, its angle (rotation pitch, degrees) and frames left
          const sim = e.u16 >= 0;
          const pos = plain(sim ? v._SimulatedOrSpectatedPosition : v._NeitherSimulatedNorSpectatedPosition);
          const rot = plain(sim ? v._SimulatedOrSpectatedRotation : v._NeitherSimulatedNorSpectatedRotation);
          kfx.push({ entity: idx, name: fx, host: plain(v.HostEntityIndex),
            position: Array.isArray(pos) && pos.length === 3 ? [rnd(pos[0], 1), rnd(pos[2], 1)] : null,
            angle: Array.isArray(rot) && rot.length ? rnd(rot[0], 1) : null, remaining: plain(v.RemainingFrames) ?? null });
        }
      } else if ("ArticleData" in v) {
        // articles (projectiles, spawned objects): ArticleData names the ART_* asset
        const pos = plain(e.u16 >= 0 ? v._SimulatedOrSpectatedPosition : v._NeitherSimulatedNorSpectatedPosition);
        const art = plain(v.ArticleData);
        arts.push({ entity: idx, type: name,
          art: typeof art === "string" ? art.split("/").pop().split(".")[0] : null,
          owner: plain(v.OwnerRivalEntityIndex),
          position: Array.isArray(pos) && pos.length === 3 ? [rnd(pos[0], 3), rnd(pos[2], 3)] : null,
          facing: plain(v.FacingDirection), window: plain(v.Window), window_timer: plain(v.WindowTimer),
          hurt_global: plain(v.GlobalHurtboxState), velocity: plain(v.Velocity),
          // mesh (as timeline.py): animation, position, rotation, scale
          anim: plain(v.FrameStartAnimation) || null, anim_pos: plain(v.FrameStartAnimationPosition),
          mesh_pos: plain(v.FrameStartMeshTranslation), mesh_rot: plain(v.FrameStartMeshRotation), mesh_scale: plain(v.FrameStartMeshScale),
          hits_remaining: plain(v.HitsRemaining),        // hits left (Burnette's shield field)
          // the HUD cooldown (as timeline.py): Slipstream.TotalSlipstreamTimer, Chair.CooldownTimer
          hud_cd: plain(v.TotalSlipstreamTimer !== undefined ? v.TotalSlipstreamTimer : v.CooldownTimer),
          // Maypul's and Olympia's HUD prompts (as timeline.py)
          orig_owner: plain(v.OriginalOwnerRivalEntityIndex), marked: plain(v.Marked), tethered: plain(v.MaypulAlreadyTethered),
          // each hurtbox capsule's live state (as timeline.py): [name, ERivalsHurtboxState, HurtboxActive 1/0]
          hurt_info: (plain(v.HurtboxInfo) || []).filter(isPlainObj).map((h) => [h.HurtboxBoneName, h.HurtboxState, h.HurtboxActive ? 1 : 0]) });
      } else if (e.u16 >= 0 && "_SimulatedOrSpectatedPosition" in v) {
        const c = { slot: e.u16, character: name, entity: idx };
        // Forsburn's clones are character entities of their own; they name their owner
        if ("CloneOwnerEntityIndex" in v) c.owner = plain(v.CloneOwnerEntityIndex);
        const pos = plain(v._SimulatedOrSpectatedPosition);
        c.position = Array.isArray(pos) && pos.length === 3 ? [rnd(pos[0], 3), rnd(pos[2], 3)] : null;
        c.facing = plain(v.FacingDirection); c.state = plain(v.State); c.state_timer = plain(v.StateTimer);
        c.animation = plain(v.FrameStartAnimation); c.animation_pos = plain(v.AnimationPos);
        c.damage = plain(get(v, ["HitData", "Damage"])); c.velocity = plain(v.Velocity);
        c.grounded = plain(v.bGrounded);
        c.window = plain(v.Window); c.window_timer = plain(v.WindowTimer);
        c.hurt_global = plain(v.GlobalHurtboxState);
        c.kb_velocity = plain(v.KnockbackVelocity); c.hitpause_joy_angle = plain(v.HitpauseJoystickAngle);
        c.hit_by = plain(get(v, ["HitData", "LastHitboxData", "LastHitboxPlayerIndex"]));
        c.dup_attack = plain(get(v, ["HitData", "DuplicateAttackCount"]));
        c.state_ints = plain(v.StateInts);   // as timeline.py: [2] = floorhug value in hitstun
        c.state_flags = plain(v.StateFlags);   // as timeline.py: ERivalsCharacterStateFlag bits (debug only, not shown)
        // teching (as timeline.py, re_notes/hits/TECH.md)
        c.tech_timer = plain(v.TechLockoutTimer); c.can_tech = plain(get(v, ["HitData", "bCanTechGround"]));
        // perfect shield (as timeline.py, re_notes/hits/PERFECT_SHIELD.md): PerfectShieldTimer, 5 on the hit
        c.perfect_shield = plain(v.PerfectShieldTimer);
        // invincibility (as timeline.py, re_notes/hits/INVINCIBILITY.md): the two timers, ledge grabs since landing
        c.intang = plain(v.IntangibilityFrames); c.invuln = plain(v.InvulnerabilityFrames);
        c.ledge_grabs = plain(get(v, ["CollisionData", "ConsecutiveLedgeGrabs"]));
        c.airdodge_angle = plain(get(v, ["MovementData", "AirDodgeAngle"]));   // degrees, 0 right, 90 up
        // move list (as timeline.py): own attack, attack counter, entities touched, grab partner
        c.attack = plain(get(v, ["HitData", "Attack"])); c.attacks_performed = plain(v.AttacksPerformed);
        c.hit_list = plain(v.EntitiesHitDuringWindow); c.grab_partner = plain(get(v, ["HitData", "GrabPartnerEntityIndex"]));
        // resources (as timeline.py): double jumps used, air dodge available, moves used
        // this airtime and move cooldowns
        c.djumps = plain(get(v, ["MovementData", "DoubleJumpsPerformed"]));
        c.airdodge = plain(get(v, ["MovementData", "bHasAirDodge"]));
        c.air_counts = plain(get(v, ["HitData", "AttackCountsPerAirtime"]));
        c.cooldowns = plain(v.AttackCooldowns);
        // Burnette (as timeline.py): rewind shadow, trail images, shield charges, time power, rewind
        c.afterimage = plain(v.AfterimageData); c.temp_afterimages = plain(v.TempAfterimages);
        c.shield_charges = plain(v.ShieldFieldCharges); c.time_power = plain(v.TimePowerActive);
        c.overlays = plain(v.Overlays);   // colour flashes on the model (as timeline.py)
        c.rewinding = plain(v.bUsingRewindAttack);
        c.chair_cd = plain(v.ChairCooldownTimer); c.can_chair = plain(v.CanSpawnChair);   // La Reina (as timeline.py)
        c.molten = plain(v.MoltenChargeLevel);                                          // Loxodont (as timeline.py)
        c.stamina = plain(v.StaminaRemaining); c.empowered = plain(v.Empowered);         // Fleet (as timeline.py)
        c.big_meter = plain(v.BigMeter); c.reinforced = plain(v.Reinforced);              // Gouie, Galvan (as timeline.py)
        c.custom_status = plain(get(v, ["HitData", "CustomStatusType"]));                 // Maypul's prompt (as timeline.py)
        c.treasure = plain(v.TreasureValue);                                              // Slade's coins (as timeline.py)
        const se = plain(v.StatusEffects);
        c.mark = Array.isArray(se) ? (se.some((s) => isPlainObj(s) && s.StatusEffectName === "Mark") ? 1 : 0) : null;
        // Slade's equipment icons (as timeline.py): the three Owned flags, and the PhoenixFeather
        // status effect (only where the Owned fields exist)
        c.earring = plain(v.EarthenEarringOwned); c.hook = plain(v.PirateHookOwned); c.boots = plain(v.WingedBootsOwned);
        c.feather = c.earring == null || !Array.isArray(se) ? null : (se.some((s) => isPlainObj(s) && s.StatusEffectName === "PhoenixFeather") ? 1 : 0);
        c.hurt_info = (plain(v.HurtboxInfo) || []).filter(isPlainObj).map((h) => [h.HurtboxBoneName, h.HurtboxState, h.HurtboxActive ? 1 : 0]);
        const ih = plain(v.InputHistory) || {};
        c.inputs_down = ih.InputsDown;
        c.stick = Array.isArray(ih.JoystickHistory) ? ih.JoystickHistory[ih.LatestJoystickIndex] : null;
        c.inputs_pressed = Array.isArray(ih.InputsPressed) ? ih.InputsPressed[ih.LatestInputIndex] : null;
        // as timeline.py: the press buffer, all InputsPressed slots newest first (sub_146894AC0)
        c.input_buffer = Array.isArray(ih.InputsPressed) && Number.isInteger(ih.LatestInputIndex) && ih.InputsPressed.length
          ? ih.InputsPressed.map((_, k, a) => a[(((ih.LatestInputIndex - k) % a.length) + a.length) % a.length]) : null;
        c.c_stick = ih.RightStickPosition;
        const ecb = plain(v.EcbData) || {};
        c.ecb = { bottom: ecb.EcbBottomYOffset, top: ecb.EcbTopYOffset, left: Array.isArray(ecb.EcbLeftOffset) ? ecb.EcbLeftOffset : null, width: ecb.EcbWidth };
        chars.push(c);
      } else if (name === "rivalsplatformentity") {
        const pc = plain(v.PlatformComponent) || {};
        const pos = plain(v._NeitherSimulatedNorSpectatedPosition);
        plats.push({ entity: idx,
          position: Array.isArray(pos) && pos.length === 3 ? [rnd(pos[0], 3), rnd(pos[2], 3)] : null,
          vertices: (pc.RelativePlatformVertices || []).filter(isPlainObj).map((x) => x.Location),
          solid: pc.bSolid, drop_through: pc.bDropThrough });
      }
    }
    const out = { turn, gameplay_frame: game.gameplay_frame };
    const gf = game.gameplay_frame, tm = game.time_setting_min;
    if (Number.isInteger(gf) && Number.isInteger(tm) && tm > 0) {
      const elapsed = Math.max(0, gf - CLOCK_START_FRAME) / 60.0;
      out.clock_remaining_s = rnd(Math.max(0, tm * 60 - elapsed), 3);
    }
    for (const c of chars) { const p = players[c.slot]; if (p) { c.player = p.name; c.tag = p.tag; c.stocks = p.stocks; } }
    out.characters = chars; out.platforms = plats; out.articles = arts; out.kill_fx = kfx;
    out.session_frame = game.session_frame; out.match = game.match;
    // network per player slot (as timeline.py): frames the player's sim time is behind
    // this frame, ping, disconnected
    const net = new Map();
    for (const pid of [...(slot.pdata || new Map()).keys()].sort((a, b) => a - b)) {
      let d = turn - slot.pdata.get(pid);                         // turns wrap at MOD
      if (d > MOD / 2) d -= MOD; else if (d < -MOD / 2) d += MOD;
      net.set(pid, { behind: d });
    }
    for (const [k, p] of Object.entries(players)) {
      const s = Number(k);
      if (Number.isInteger(s) && s >= 0) {
        if (!net.has(s)) net.set(s, {});
        Object.assign(net.get(s), { ping: p.ping, disconnected: p.disconnected, auto_save: p.auto_save });
      }
    }
    out.net = net;
    out.ranks = game.ranks; out.match_end_frame = game.match_end_frame;
    const rp = new Map();
    for (const [k, p] of Object.entries(players)) {
      const s = Number(k);
      if (Number.isInteger(s) && s >= 0) rp.set(s, { wins: p.wins, defeated: p.defeated, history: p.history, stocks: p.stocks });
    }
    out.result_players = rp;
    return out;
  }

  function buildCompact(frames, rpl, prof, fileName, stop, enums) {
    const n = frames.length, h = rpl.header;
    const fn = parseFilename(fileName);
    const anims = [], animIdx = new Map();
    const aid = (s) => { if (s == null) return null; if (!animIdx.has(s)) { animIdx.set(s, anims.length); anims.push(s); } return animIdx.get(s); };
    const chars = new Map(), plats = new Map(), gframe = [], clock = [];
    // articles: one record per lifetime (entity ids are reused), arrays from `start`
    const outArts = [], liveArts = new Map();
    const killEffects = []; let prevFx = new Set();
    const fxEvents = {}; for (const k of Object.values(FX_EVENTS)) fxEvents[k] = [];
    // hit indicators and colour flashes (as compact.py): one entry each when it appears
    const hitIndicators = [], overlays = [], prevOvl = new Map();
    // network, per player slot (as compact.py): ping, frames behind, disconnects
    const net = new Map(); let online = false;
    // server and session (as compact.py): server fields as first seen, state change
    // points [frame, value], notifications with the frame they first appear
    let server = null, curServer = null; const serverChanges = [], mstates = {}, notes = new Map();
    // result (as compact.py)
    const resFirst = new Map(), resLast = new Map(), defeatedAt = new Map(); let endFrame = null;
    frames.forEach((f, i) => {
      gframe.push(f.gameplay_frame ?? null);
      if (f.session_frame != null && f.session_frame !== -1) online = true;
      for (const [s, v] of f.net || []) {
        if (!net.has(s)) net.set(s, { slot: s, ping: new Array(n).fill(null), behind: new Array(n).fill(null), disconnected: [], auto_save: null });
        const col = net.get(s);
        col.ping[i] = v.ping ?? null;
        col.behind[i] = rnd(v.behind ?? null, 3);
        if (v.disconnected) col.disconnected.push(i);
        if (col.auto_save == null) col.auto_save = v.auto_save ?? null;
      }
      const m = f.match;
      if (m) {
        if (server === null) { server = Object.assign({}, m.server); curServer = Object.assign({}, m.server); }
        else for (const [k, x] of Object.entries(m.server)) if (x !== curServer[k]) { serverChanges.push([i, k, x]); curServer[k] = x; }
        for (const [k, x] of Object.entries(m.state)) {
          const ch = mstates[k] || (mstates[k] = []);
          if (!ch.length || ch[ch.length - 1][1] !== x) ch.push([i, x]);
        }
        for (const nt of m.notifications) if (!notes.has(nt.id)) notes.set(nt.id, Object.assign({}, nt, { frame: i }));
      }
      const mef = f.match_end_frame;
      if (endFrame === null && Number.isInteger(mef) && mef >= 0) endFrame = i;
      for (const [s, v] of f.result_players || []) {
        if (!resFirst.has(s)) resFirst.set(s, v);
        resLast.set(s, v);
        const d = v.defeated;
        if (!defeatedAt.has(s) && Number.isInteger(d) && d >= 0 && d < 2147483647) defeatedAt.set(s, i);
      }
      clock.push(f.clock_remaining_s == null ? null : Math.round(f.clock_remaining_s * 100));
      const curFx = new Set();
      for (const e of f.kill_fx || []) {
        const key = e.entity + "|" + e.name; curFx.add(key);
        if (prevFx.has(key)) continue;
        if (FX_EVENTS[e.name]) fxEvents[FX_EVENTS[e.name]].push({ frame: i, target: e.host });
        else if (INDICATORS[e.name]) {
          const pos = e.position || [null, null];
          hitIndicators.push({ frame: i, kind: INDICATORS[e.name], target: e.host, x: pos[0], y: pos[1],
            angle: e.angle ?? null, frames: Number.isInteger(e.remaining) ? e.remaining + 1 : null });
        }
        else killEffects.push({ frame: i, kind: KILL_EFFECTS[e.name], target: e.host });
      }
      prevFx = curFx;
      for (const a of f.articles || []) {
        let cur = liveArts.get(a.entity);
        if (!cur || cur.art !== a.art || cur.start + cur.x.length !== i) {
          cur = { entity: a.entity, type: a.type, art: a.art, owner: a.owner, owners: [], start: i, x: [], y: [], facing: [],
            window: [], window_timer: [], hurt_global: [], vx: [], vy: [], anim: [], anim_pos: [], mx: [], my: [], mrot: [], msx: [] };
          liveArts.set(a.entity, cur); outArts.push(cur);
        }
        const pos = a.position || [null, null], vel = Array.isArray(a.velocity) ? a.velocity : [null, null];
        cur.x.push(rnd(pos[0], 2)); cur.y.push(rnd(pos[1], 2)); cur.facing.push(num(a.facing));
        cur.window.push(num(a.window)); cur.window_timer.push(num(a.window_timer)); cur.hurt_global.push(num(a.hurt_global));
        cur.owners.push(a.owner ?? null);          // per frame: parried projectiles change hands
        cur.vx.push(rnd(vel[0], 2)); cur.vy.push(rnd(vel[1], 2));
        const mp = Array.isArray(a.mesh_pos) ? a.mesh_pos : [null, null, null];
        const mr = Array.isArray(a.mesh_rot) ? a.mesh_rot : null, ms = Array.isArray(a.mesh_scale) ? a.mesh_scale : null;
        cur.anim.push(aid(a.anim)); cur.anim_pos.push(rnd(a.anim_pos, 4));
        cur.mx.push(rnd(mp[0], 1)); cur.my.push(rnd(mp[2], 1));
        cur.mrot.push(mr && mr.some((x) => Math.abs(x) > 0.05) ? mr.map((x) => rnd(x, 1)) : null);
        cur.msx.push(ms && ms[0] < 0 ? -1 : 1);
        if (cur.hits || a.hits_remaining != null) (cur.hits || (cur.hits = new Array(cur.x.length - 1).fill(null))).push(a.hits_remaining ?? null);
        if (cur.cd || a.hud_cd != null) (cur.cd || (cur.cd = new Array(cur.x.length - 1).fill(null))).push(a.hud_cd ?? null);
        // Maypul's and Olympia's HUD prompts (as compact.py)
        if (cur.oowners || (a.orig_owner ?? null) !== (a.owner ?? null)) (cur.oowners || (cur.oowners = cur.owners.slice(0, -1))).push(a.orig_owner ?? null);
        if (cur.marked || a.marked) (cur.marked || (cur.marked = new Array(cur.x.length - 1).fill(0))).push(a.marked == null ? null : (a.marked ? 1 : 0));
        if (cur.tethered || a.tethered != null) (cur.tethered || (cur.tethered = new Array(cur.x.length - 1).fill(null))).push(a.tethered == null ? null : (a.tethered ? 1 : 0));
        // each hurtbox capsule's live state (as compact.py): only for articles that have one;
        // hurt_names is the union of names seen, and each frame's hurt_states / hurt_active
        // line up with it (null = not in that frame's list). A name listed twice keeps its first entry
        const ahi = a.hurt_info || [];
        if (ahi.length || cur.hurt_names) {
          const names = cur.hurt_names || (cur.hurt_names = []);
          for (const h of ahi) if (!names.includes(h[0])) names.push(h[0]);
          const st = new Array(names.length).fill(null), act = new Array(names.length).fill(null), done = new Set();
          for (const h of ahi) { const j = names.indexOf(h[0]); if (!done.has(j)) { done.add(j); st[j] = h[1]; act[j] = h[2]; } }
          (cur.hurt_states || (cur.hurt_states = new Array(cur.x.length - 1).fill(null))).push(ahi.length ? st : null);
          (cur.hurt_active || (cur.hurt_active = new Array(cur.x.length - 1).fill(null))).push(ahi.length ? act : null);
        }
      }
      for (const c of f.characters) {
        // colour flashes: a new entry, or one whose countdown restarted
        const ovl = (Array.isArray(c.overlays) ? c.overlays : []).filter(isPlainObj), last = prevOvl.get(c.entity) || [];
        ovl.forEach((o, j) => {
          const rem = o.OverlayFramesRemaining, p = j < last.length ? last[j] : null;
          if (p == null || JSON.stringify(p.OverlayColor) !== JSON.stringify(o.OverlayColor) ||
              (rem || 0) >= (p.OverlayFramesRemaining || 0))
            overlays.push({ frame: i, target: c.entity, color: (o.OverlayColor || [0, 0, 0]).map((x) => rnd(x, 3)),
              alpha: rnd(o.OverlayAlpha, 3), frames: Number.isInteger(rem) ? rem + 1 : (o.OverlayDuration ?? null) });
        });
        prevOvl.set(c.entity, ovl);
        if (!chars.has(c.entity)) chars.set(c.entity, { slot: c.slot, character: c.character, entity: c.entity, cols: {} });
        if (c.owner != null && chars.get(c.entity).owner == null) chars.get(c.entity).owner = c.owner;
        const col = chars.get(c.entity).cols;
        const put = (name, val) => { (col[name] || (col[name] = new Array(n).fill(null)))[i] = val === undefined ? null : val; };
        const pos = c.position || [null, null];
        put("x", rnd(pos[0], 2)); put("y", rnd(pos[1], 2));
        put("facing", num(c.facing)); put("state", num(c.state)); put("state_timer", num(c.state_timer));
        put("anim", aid(c.animation)); put("anim_pos", rnd(c.animation_pos, 4));
        put("damage", num(c.damage)); put("stocks", num(c.stocks)); put("grounded", num(c.grounded));
        put("window", num(c.window)); put("window_timer", num(c.window_timer));
        put("hurt_global", num(c.hurt_global));
        const kb = Array.isArray(c.kb_velocity) && c.kb_velocity.length === 2 ? c.kb_velocity : [null, null];
        put("kbx", rnd(kb[0], 3)); put("kby", rnd(kb[1], 3));
        put("hp_angle", num(c.hitpause_joy_angle)); put("hit_by", num(c.hit_by)); put("dup_attack", num(c.dup_attack));
        put("state_ints", Array.isArray(c.state_ints) ? c.state_ints.map((x) => Number.isInteger(x) ? x : null) : null);
        put("state_flags", Number.isInteger(c.state_flags) ? c.state_flags : null);
        put("tech_timer", Number.isInteger(c.tech_timer) ? c.tech_timer : null);
        put("can_tech", typeof c.can_tech === "boolean" || typeof c.can_tech === "number" ? (c.can_tech ? 1 : 0) : null);
        put("perfect_shield", Number.isInteger(c.perfect_shield) ? c.perfect_shield : null);
        for (const k of ["intang", "invuln", "ledge_grabs"]) put(k, Number.isInteger(c[k]) ? c[k] : null);
        put("airdodge_angle", typeof c.airdodge_angle === "number" ? rnd(c.airdodge_angle, 2) : null);
        put("attack", num(c.attack)); put("attacks_performed", num(c.attacks_performed));
        const hl = (Array.isArray(c.hit_list) ? c.hit_list : []).filter(isPlainObj).map((e) => e.EntityIndex ?? null);
        put("hit_list", hl.length ? hl : null); put("grab_partner", num(c.grab_partner));
        put("djumps", num(c.djumps)); put("airdodge", num(c.airdodge));
        put("air_counts", pairs(c.air_counts, "AttackCount")); put("cooldowns", pairs(c.cooldowns, "CooldownFramesRemaining"));
        put("mark", c.mark ?? null);      // a "Mark" status effect, 1/0
        // Burnette (as compact.py): columns only for characters that have the fields
        const ai = isPlainObj(c.afterimage) ? c.afterimage : null;
        const aiOut = ai && (ai.AfterimageFramesRemaining || 0) > 0 ? [ai.AfterimageAttack ?? null,
          ...(Array.isArray(ai.AfterimageLocation) ? [rnd(ai.AfterimageLocation[0], 1), rnd(ai.AfterimageLocation[1], 1)] : [null, null]),
          ai.AfterimageFacingDirection ?? null, ai.AfterimageGrounded ?? null, ai.AfterimageFramesRemaining] : null;
        let trails = null;
        if (Array.isArray(c.temp_afterimages)) {
          trails = [];
          for (const t of c.temp_afterimages) {
            if (!isPlainObj(t) || !((t.LifetimeRemaining || 0) > 0) || !t.Animation) continue;
            const loc = Array.isArray(t.Location) ? t.Location : [null, null, null], sc = Array.isArray(t.Scale) ? t.Scale : [1];
            trails.push([aid(t.Animation), rnd(t.AnimPos, 4), rnd(loc[0], 1), rnd(loc[2], 1), sc[0] < 0 ? -1 : 1, t.LifetimeRemaining ?? null, t.LifetimeDuration ?? null]);
          }
          if (!trails.length) trails = null;
        }
        const extra = { afterimage: aiOut, trails, shield_charges: c.shield_charges ?? null, time_power: c.time_power ?? null, rewinding: c.rewinding ?? null,
          chair_cd: c.chair_cd ?? null, can_chair: c.can_chair == null ? null : (c.can_chair ? 1 : 0),
          molten: c.molten ?? null, stamina: c.stamina ?? null,
          empowered: c.empowered == null ? null : (c.empowered ? 1 : 0),
          big_meter: c.big_meter ?? null, reinforced: c.reinforced == null ? null : (c.reinforced ? 1 : 0),
          custom_status: c.custom_status || null, treasure: c.treasure ?? null,
          earring: c.earring == null ? null : (c.earring ? 1 : 0), hook: c.hook == null ? null : (c.hook ? 1 : 0),
          boots: c.boots == null ? null : (c.boots ? 1 : 0), feather: c.feather ?? null };
        for (const [key, val] of Object.entries(extra)) if (val != null || key in col) put(key, val);
        const hi = c.hurt_info || [], cur = chars.get(c.entity);
        // as Python: hurt_names is the union of every name seen (first-seen order); each
        // frame's arrays line up with it, null = not in that frame's list, first entry of a
        // name listed twice is kept
        if (!cur.hurt_names) cur.hurt_names = [];
        if (hi.length) {
          for (const h of hi) if (!cur.hurt_names.includes(h[0])) cur.hurt_names.push(h[0]);
          const L = cur.hurt_names.length, st = new Array(L).fill(null), act = new Array(L).fill(null), done = new Set();
          for (const h of hi) { const j = cur.hurt_names.indexOf(h[0]); if (!done.has(j)) { done.add(j); st[j] = h[1]; act[j] = h[2]; } }
          put("hurt_states", st);
          put("hurt_active", act);   // HurtboxActive: temporary hurtboxes are off until a move turns them on
        } else { put("hurt_states", null); put("hurt_active", null); }
        put("inputs", num(c.inputs_down)); put("pressed", num(c.inputs_pressed));
        put("input_buffer", Array.isArray(c.input_buffer) ? c.input_buffer.map((x) => Number.isInteger(x) ? x : null) : null);
        const st = Array.isArray(c.stick) ? c.stick : [null, null], cs = Array.isArray(c.c_stick) ? c.c_stick : [null, null];
        // as Python: stick_info rounds to 4 places, compact then to 3
        const r43 = (v) => rnd(rnd(v, 4), 3);
        put("sx", r43(st[0])); put("sy", r43(st[1])); put("cx", r43(cs[0])); put("cy", r43(cs[1]));
        const e = c.ecb || {}, left = e.left || [null, null];
        put("ecb_bottom", rnd(e.bottom, 1)); put("ecb_top", rnd(e.top, 1));
        put("ecb_left_x", rnd(left[0], 1)); put("ecb_left_y", rnd(left[1], 1)); put("ecb_width", rnd(e.width, 1));
        const v = Array.isArray(c.velocity) ? c.velocity : [null, null];
        put("vx", rnd(v[0], 2)); put("vy", rnd(v[1], 2));
      }
      for (const p of f.platforms) {
        if (!plats.has(p.entity)) plats.set(p.entity, { entity: p.entity,
          vertices: (p.vertices || []).filter((q) => Array.isArray(q) && q[0] != null).map((q) => [rnd(q[0], 2), rnd(q[1], 2)]),
          solid: p.solid, drop_through: p.drop_through, x: new Array(n).fill(null), y: new Array(n).fill(null) });
        const pos = p.position || [null, null];
        plats.get(p.entity).x[i] = rnd(pos[0], 2); plats.get(p.entity).y[i] = rnd(pos[1], 2);
      }
    });
    const names = {}, tags = {};
    for (const f of frames) for (const c of f.characters) {
      if (c.player && !(c.slot in names)) names[c.slot] = c.player;
      if (c.tag && !(c.slot in tags)) tags[c.slot] = c.tag;
    }
    const outChars = [...chars.keys()].sort((a, b) => (chars.get(a).slot - chars.get(b).slot) || (a - b)).map((k) => {
      const c = chars.get(k); let nm = names[c.slot];
      if (!nm) for (const p of fn.players) { const code = (p.char_code || "").toLowerCase(); if (code && (c.character || "").startsWith(code)) { nm = p.name; break; } }
      const o = { slot: c.slot, character: c.character, entity: c.entity, player: nm || "P" + (c.slot + 1),
        // both names: the in-game tag (always set) and the online name (online only)
        tag: tags[c.slot] ?? null, online_name: names[c.slot] ?? null };
      if (c.owner != null) o.owner = c.owner;
      if (c.hurt_names) o.hurt_names = c.hurt_names;
      return Object.assign(o, c.cols);
    });
    // result: PlayerRanks 0 = 1st; `won` is this game's bMatchVictory when the
    // player's MatchHistory grew during the replay
    const last = frames.length ? frames[frames.length - 1] : {};
    const ranks = last.ranks || [];
    const charSlots = new Set(outChars.map((c) => c.slot));
    const rplayers = [...resLast.keys()].filter((s) => charSlots.has(s)).sort((a, b) => a - b).map((s) => {
      const a = resFirst.get(s), b = resLast.get(s);
      const won = (b.history || []).length > (a.history || []).length ? b.history[b.history.length - 1] : null;
      const d = b.defeated;
      const r = s < ranks.length ? ranks[s] : null;
      return { slot: s, rank: r != null && r >= 0 ? r : null, won: won == null ? null : !!won, stocks: b.stocks ?? null,
        defeated_frame: defeatedAt.has(s) ? defeatedAt.get(s) : null,
        defeated_gameplay_frame: Number.isInteger(d) && d >= 0 && d < 2147483647 ? d : null,
        set_wins_before: a.wins ?? null, set_wins: b.wins ?? null, set_history: (b.history || []).map((x) => !!x) };
    });
    // a set only with tourney mode on (Bo3: WinsRequired 2, Bo5: 3)
    const tourney = mstates.tourney ? mstates.tourney[mstates.tourney.length - 1][1] : null;
    const winsReq = tourney && mstates.wins_required ? mstates.wins_required[mstates.wins_required.length - 1][1] : null;
    const result = {
      finished: endFrame !== null, end_frame: endFrame,
      end_gameplay_frame: endFrame !== null ? last.match_end_frame ?? null : null,
      winner_slots: rplayers.filter((p) => p.rank === 0).map((p) => p.slot),
      players: rplayers,
      set: {
        format: tourney === false ? "off" : winsReq ? "bo" + (2 * winsReq - 1) : null,
        game: winsReq && mstates.match_count ? (mstates.match_count[0][1] || 0) + 1 : null,
        wins_required: winsReq,
        winner_slots: rplayers.filter((p) => winsReq && p.set_wins != null && p.set_wins >= winsReq).map((p) => p.slot),
      },
    };
    // online: the header's match type (1 local, 2 online, 3 ranked); SessionFrame
    // isn't -1 in local sets, only in single local games (as compact.py)
    if ([1, 2, 3].includes(h.match_type)) online = h.match_type !== 1;
    const outPlats = [...plats.keys()].sort((a, b) => a - b).map((k) => {
      const p = plats.get(k);
      const xs = p.x.filter((v) => v !== null), ys = p.y.filter((v) => v !== null);
      if (new Set(xs).size <= 1 && new Set(ys).size <= 1) { p.position = [xs.length ? xs[0] : 0, ys.length ? ys[0] : 0]; delete p.x; delete p.y; }
      return p;
    });
    const bits = {}; for (const [b, name] of Object.entries(INPUT_BITS).sort((a, b) => a[0] - b[0])) bits[b] = name;
    return {
      // state names come with the build (read from that exe); 1.7.5 tables as fallback
      hurtbox_states: enumDict(enums.ERivalsHurtboxState || HURTBOX_STATES),
      character_states: enumDict(enums.ERivalsCharacterState || CHARACTER_STATES),
      attack_names: enumDict(enums.ERivalsCharacterAttack || []),
      format: "rivals2-replay-compact/2", file: fileName, build: prof.protocol, stage: splitAsset(h.stage_skin), frame_count: n,
      tick_rate: prof.tick_rate, input_bits: bits, clock_start_gameplay_frame: CLOCK_START_FRAME,
      gameplay_frame: gframe, clock_cs: clock, animations: anims, characters: outChars, platforms: outPlats, articles: outArts, kill_effects: killEffects, ...fxEvents,
      hit_indicators: hitIndicators, overlays,
      result,
      network: {
        online, players: [...net.keys()].sort((a, b) => a - b).map((s) => net.get(s)),
        match: {
          type: h.match_type, type_name: MATCH_TYPES[h.match_type] ?? null,     // EReplayMatchType
          favorite: h.is_favorite, title: (h.title || {}).text ?? null, description: (h.description || {}).text ?? null,
          // SnapNet server session: shared by games on the same server connection
          session_id: rpl.chunks.length ? rpl.chunks[0].session : null, session_ms: [h.start_ms, h.end_ms],
          color_slots: Object.fromEntries(h.players.map((p) => [String(p.slot), p.color_slot])),
          server: server || {}, server_changes: serverChanges, states: mstates,
          notifications: [...notes.keys()].sort((a, b) => (a == null) - (b == null) || a - b).map((k) => notes.get(k)),
        },
      },
      decode: { stop, errors: [], decoder: "js" },
    };
  }
})(typeof window !== "undefined" ? window : globalThis);
