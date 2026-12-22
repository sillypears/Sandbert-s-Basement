// Network report for a decoded replay (R from RR.decodeReplay / a saved JSON), optionally
// combined with the game's log file (Rivals2.log). Everything runs in the browser.
//
//   RR.netReport(R, { logText, buildInfo, version }) -> { markdown, summary }
//
// From the replay (R.network, see rivals_replay/README.md):
//   ping     RivalsPlayerEntity.Ping per player, per frame (observed: moves about
//            1 ms at a time)
//   behind   the record's frame minus each player's sim time (the snapshot's
//            per-player time). Observed: steady per player, sometimes stops advancing
//            for some frames and then jumps forward. What drives it isn't known.
//   disconnected  frames where the game flagged the player as disconnected
//   auto_save     each player's replay auto-save setting
//   match         header (match type, favorite, title), the SnapNet server session,
//                 ServerMatchInfo (queue, region, match id, server id, flags), session
//                 state change points and the server's notifications
// From the log (only the user's own log covers their match; found by match id):
//   the server's address and location, the ping to its region before matchmaking;
//   SnapNet's client warnings (hitches, dropped frames, clock resyncs) and
//   replication warnings during the match.
// The log also holds the player's own public IP and account ids: those are never read
// into the report (only the fields above are taken, and other IPv4 addresses in
// copied messages are masked).
(function (root) {
  "use strict";
  const RR = root.RR = root.RR || {};
  const FPS = 60;
  const START = 30;          // first half second: everyone joins with a big jump; skipped
  const LATE = 3;            // frames above a player's median that start a listed stretch
  const PING_SETTLE = 600;   // ping starts high and settles over ~10 s: no spikes before

  // the game's enums (1.8.0 exe)
  const ONLINE_STATES = ["None", "Boot", "MatchPrep", "CharacterSelect", "StageSelect", "StageStrikeBanOne",
    "StageStrikeBanTwo", "Gameplay", "Results", "MatchEnd", "Cancelled", "Forfeited", "RPS", "RPSCleanUp", "RuleChangeVote"];
  const SESSION_STATES = ["None", "CharacterSelect", "StageSelect", "VersusScreen", "Gameplay", "Results"];
  const AUTO_SAVE = ["Off", "Local only", "Online only", "All"];
  const MATCH_TYPES = ["None", "Local", "Online (unranked)", "Ranked"];
  const named = (t) => (v) => (v == null ? "-" : t[v] != null ? t[v] + " (" + v + ")" : String(v));
  const yesNo = (v) => (v == null ? "-" : v ? "yes" : "no");
  // session fields reported when they change during the replay: [key, label, format]
  const STATE_FIELDS = [["session_state", "Online session state", named(ONLINE_STATES)],
    ["current_session_state", "Session screen", named(SESSION_STATES)],
    ["all_connected", "All players connected", yesNo], ["quit_session", "Session quit", yesNo],
    ["sudden_death", "Sudden death", yesNo], ["overtimes", "Overtimes", String],
    ["intra_session_state", "Intra-session state", String], ["match_count", "Games played in the set", String],
    ["tourney", "Tourney mode (sets)", yesNo], ["wins_required", "Wins required", String], ["runback", "Runback", yesNo]];
  const mmss = (ms) => Math.floor(ms / 60000) + ":" + String(Math.floor(ms / 1000) % 60).padStart(2, "0");

  const median = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
  const quant = (a, q) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * q))] : null; };
  const f2 = (x) => (x == null ? "-" : (Math.round(x * 100) / 100).toString());
  const secs = (frames) => (frames / FPS).toFixed(2) + " s";
  const cap = (s) => String(s || "").replace(/^./, (c) => c.toUpperCase());
  const mdEsc = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

  function clockAt(R, f) {
    const cs = R.clock_cs && R.clock_cs[f];
    if (cs == null) return "";
    return Math.floor(cs / 6000) + ":" + String(Math.floor((cs % 6000) / 100)).padStart(2, "0") + "." + String(cs % 100).padStart(2, "0");
  }
  function playerLabel(R, slot) {
    const c = (R.characters || []).find((ch) => ch.slot === slot && ch.owner == null);
    return "P" + (slot + 1) + (c ? " " + cap(c.character) : "");
  }
  // runs of frames where test(i) holds: [{start, end}] (end inclusive)
  // (runs less than `join` frames apart count as one)
  function runs(n, from, test, join) {
    const out = []; let s = -1;
    for (let i = from; i < n; i++) {
      if (test(i)) { if (s < 0) s = i; }
      else if (s >= 0) { out.push({ start: s, end: i - 1 }); s = -1; }
    }
    if (s >= 0) out.push({ start: s, end: n - 1 });
    if (!join) return out;
    const merged = [];
    for (const r of out) {
      const last = merged[merged.length - 1];
      if (last && r.start - last.end <= join) last.end = r.end; else merged.push({ ...r });
    }
    return merged;
  }

  // ------------------------------------------------------------------ replay
  function analyseReplay(R) {
    const n = R.frame_count, net = R.network;
    const players = [], events = [];
    for (const p of net.players) {
      const label = playerLabel(R, p.slot);
      const L = p.behind || [], P = p.ping || [];
      const Ls = L.slice(START), Ps = P.slice(START);
      const base = median(Ls);
      // frames where the sim time didn't advance (it moved back a whole frame)
      let stalls = 0;
      for (let i = START + 1; i < n; i++) if (L[i] != null && L[i - 1] != null && L[i] - L[i - 1] > 0.75) stalls++;
      const late = base == null ? [] : runs(n, START, (i) => L[i] != null && L[i] > base + LATE, 15);
      for (const r of late) {
        let peak = -Infinity; for (let i = r.start; i <= r.end; i++) peak = Math.max(peak, L[i]);
        events.push({ frame: r.start, slot: p.slot, kind: "late", end: r.end, peak, base,
          text: label + " sim time up to " + f2(peak) + " frames behind (median " + f2(base) + ") for " + secs(r.end - r.start + 1) });
      }
      const pm = median(Ps);
      let spikes = [];
      if (pm != null) {
        const thr = pm + Math.max(10, pm * 0.25);
        spikes = runs(n, START, (i) => P[i] != null && P[i] > thr, 30).filter((r) => r.start > PING_SETTLE || r.end > PING_SETTLE + 60);
        for (const r of spikes) {
          let peak = -Infinity; for (let i = r.start; i <= r.end; i++) peak = Math.max(peak, P[i]);
          events.push({ frame: r.start, slot: p.slot, kind: "ping", end: r.end, peak,
            text: label + " ping up to " + peak + " (median " + pm + ") for " + secs(r.end - r.start + 1) });
        }
      }
      const disc = runs(n, 0, (i) => (p.disconnected || []).includes(i));
      for (const r of disc) events.push({ frame: r.start, slot: p.slot, kind: "disconnected", end: r.end,
        text: label + " bIsDisconnected set for " + secs(r.end - r.start + 1) });
      let longest = 0; for (const r of late) longest = Math.max(longest, r.end - r.start + 1);
      players.push({ slot: p.slot, label,
        ping: [Math.min(...Ps.filter((x) => x != null)), pm, Math.max(...Ps.filter((x) => x != null))],
        behind: [base, quant(Ls, 0.99), Math.max(...Ls.filter((x) => x != null))],
        stalls, stallsPerMin: n > START ? stalls / ((n - START) / FPS / 60) : 0,
        lateEvents: late.length, longestLate: longest, pingSpikes: spikes.length,
        disconnectedFrames: (p.disconnected || []).length, autoSave: p.auto_save });
    }
    const gaps = [];
    const gf = R.gameplay_frame || [];
    for (let i = 1; i < gf.length; i++) if (gf[i] != null && gf[i - 1] != null && gf[i] - gf[i - 1] !== 1) gaps.push({ frame: i, from: gf[i - 1], to: gf[i] });
    for (const g of gaps) events.push({ frame: g.frame, slot: null, kind: "gap",
      text: "Game frame counter jumped from " + g.from + " to " + g.to + " (frames missing from the replay)" });
    // server and session state (ServerMatchInfo / OnlineSession / GameplaySession)
    const M = net.match || {}, st = M.states || {};
    const ev = (frame, kind, text) => events.push({ frame, slot: null, kind, text });
    for (const [k, label, fmt] of STATE_FIELDS) {
      const ch = st[k] || [];
      for (let j = 1; j < ch.length; j++) ev(ch[j][0], "state", label + " changed to " + fmt(ch[j][1]) + " (was " + fmt(ch[j - 1][1]) + ")");
    }
    // unusual from the start (an online replay normally starts in Gameplay with everyone connected)
    const first = (k) => (st[k] && st[k].length ? st[k][0][1] : null);
    if (net.online) {
      if (first("session_state") != null && first("session_state") !== 7) ev(0, "state", "Online session state is " + named(ONLINE_STATES)(first("session_state")) + ", not Gameplay");
      if (first("all_connected") === false) ev(0, "state", "Not all players connected at the start");
    }
    if (first("quit_session")) ev(0, "state", "Session marked as quit at the start");
    if (first("sudden_death")) ev(0, "state", "Sudden death at the start");
    for (const [f, k, x] of M.server_changes || []) ev(f, "server", "Server info changed: " + k + " = " + JSON.stringify(x));
    for (const nt of M.notifications || []) if (nt.frame > 0) ev(nt.frame, "notice", "Server notification: " + nt.message);
    const res = R.result;
    if (res && res.finished) ev(res.end_frame, "end", "Match ended: " + (res.winner_slots.length ? res.winner_slots.map((s) => playerLabel(R, s)).join(" and ") + " won" : "no winner recorded"));
    else if (res && n > 0) ev(n - 1, "end", "Replay ends before the match finished (no result recorded)");
    events.sort((a, b) => a.frame - b.frame || (a.slot ?? -1) - (b.slot ?? -1));
    return { players, events, gaps };
  }

  // ------------------------------------------------------------------ game log
  const LINE = /^\[(\d{4})\.(\d{2})\.(\d{2})-(\d{2})\.(\d{2})\.(\d{2}):(\d{3})\]\[\s*\d+\](\w+): (.*)$/;
  const PRIVATE = /UserIP|PlayFabId|LocalUserId|ProductUserId|EpicAccountId|AccountId|AccountData|"Elo"|AdjustedElo/;
  const TIMING = /hitch|large delta time|Skipping (ahead|back)|deviated from maximum expected error|Failed to send reliable|[Dd]isconnect|[Tt]imed out|Connection (lost|failed|closed)/;
  // unrelated to the match (Discord, UI fonts, the frame-advance and HUD debug lines)
  const NOISE = /^Log(RivalsDiscordSubsystem|Slate)$/;
  const NOISE_MSG = /\[FrameAdv\]|SetHudMode/;
  const REPLICATION = /assigned (below|above)|representable range|same hash as previous event|string pool .*after baseline/i;

  function parseLog(text) {
    const lines = [];
    for (const raw of text.split(/\r?\n/)) {
      const m = LINE.exec(raw);
      if (!m) continue;
      lines.push({ t: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]), cat: m[8], msg: m[9] });
    }
    return lines;
  }
  function fmtUTC(t) { return new Date(t).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC"); }
  function fileEndTime(name) {
    const m = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})-(\d+)-/.exec(name || "");
    // the replay file is named with the local time it was saved (the results screen)
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]).getTime() : null;
  }
  // find this match in the log: a gameplay level load (T0) followed by its results
  // screen (T1). The replay's file name has the local save time, which is the results
  // screen; the match is ~3 s longer than the replay (loading + intro).
  function findMatch(lines, R, from, to) {
    const matches = [];
    let t0 = null, stage = null;
    for (const l of lines) {
      if (l.t < from || l.t > to) continue;
      const tr = /ProcessServerTravel: \/Game\/Maps\/GameplayLevels\/(\S+)/.exec(l.msg);
      if (tr) { t0 = l.t; stage = tr[1]; continue; }
      if (/InitForResultsScreen/.test(l.msg) && t0 != null) { matches.push({ t0, t1: l.t, stage }); t0 = null; }
    }
    if (!matches.length) return { error: from > -Infinity ? "this log has the match ID but no finished game for it" : "this log has no finished matches in it" };
    const len = R.frame_count / FPS * 1000, end = fileEndTime(R.file);
    let best = null;
    for (const mt of matches) {
      const durErr = Math.abs(mt.t1 - mt.t0 - len - 3200);
      let score;
      if (end != null) {
        const d = mt.t1 - end;
        // same clock: within seconds. Different time zone: whole quarter hours apart
        const q = 15 * 60 * 1000, res = Math.abs(d - Math.round(d / q) * q);
        score = (Math.abs(d) < 30000 ? Math.abs(d) : res + 60000) / 1000 + durErr / 1000;
      } else score = durErr / 1000 + 5;
      if (!best || score < best.score) best = { ...mt, score };
    }
    if (best.score > 70) return { error: "this log doesn't cover this match (it has " + matches.length + " other match" + (matches.length === 1 ? "" : "es") + ")" };
    return best;
  }

  function analyseLog(text, R) {
    const lines = parseLog(text);
    if (!lines.length) return { error: "that file doesn't look like a Rivals 2 log (Rivals2.log)" };
    // the replay's match id (PlayFab) is logged as "Match Found! Match ID: ...". Every
    // game of a set shares it, so it narrows the log to that set's games; the game
    // itself is then picked by time and length.
    const rid = (((R.network || {}).match || {}).server || {}).match_id || null;
    let from = -Infinity, to = Infinity, idFound = false;
    if (rid) {
      for (const l of lines) {
        const x = /Match Found! Match ID: ([\w-]+)/.exec(l.msg);
        if (!x) continue;
        if (x[1] === rid && !idFound) { from = l.t; idFound = true; }
        else if (idFound && x[1] !== rid) { to = l.t; break; }
      }
      if (!idFound) return { error: "this log doesn't have this match (its match ID isn't in it)" };
    }
    const m = findMatch(lines, R, from, to);
    if (m.error) return m;
    const out = { t0: m.t0, t1: m.t1, levelStage: m.stage, byMatchId: idFound };
    // the game build that wrote this log (logged once at startup) and the protocol ids it used
    out.protocols = new Set();
    for (const l of lines) {
      let x;
      if (!out.release && (x = /SentryReleaseName: (Rivals2-Win64-(\d\d-\d\d-\d{4})-\d+-(\d+))/.exec(l.msg)))
        out.release = { name: x[1], date: x[2], build: +x[3] };
      else if ((x = /Client protocol ID: (\d+)/.exec(l.msg))) out.protocols.add(BigInt(x[1]).toString(16).padStart(16, "0"));
    }
    // the online session this match belongs to: the last connection before it, unless
    // the client left online play in between
    let conn = null; const regionOf = {};
    for (const l of lines) {
      if (l.t > m.t0) break;
      if (l.t < from) continue;
      let x;
      // "<ip>:<port>_<Region>" is logged just before the connection starts
      if ((x = /OnPollMatchUserDataSuccess, ([\d.]+:\d+)_([A-Za-z ]+?)\s*$/.exec(l.msg))) regionOf[x[1]] = x[2];
      else if ((x = /Starting connection to server at ([\d.]+):(\d+)/.exec(l.msg))) conn = { ip: x[1], port: +x[2], t: l.t, region: regionOf[x[1] + ":" + x[2]] };
      else if (/ClearReconnectData/.test(l.msg)) conn = null;
    }
    if (conn && R.network && R.network.online) {
      out.server = conn;
      // facts logged while matchmaking for this connection
      for (const l of lines) {
        if (l.t > conn.t) break;
        let x;
        if ((x = /Match Found! Match ID: ([\w-]+)/.exec(l.msg))) out.matchId = x[1];
        if ((x = /Queue Name: (\w+)/.exec(l.msg))) out.queue = x[1];
        if (conn.region && (x = /OnPingQosBeaconsComplete: \(Region: ([^,]+), Ping: (\d+)\)/.exec(l.msg)) && x[1] === conn.region) out.regionPing = +x[2];
        if (conn.region && /OnGetEdgegapLocationsSuccess/.test(l.msg)) {
          try {
            const j = JSON.parse(l.msg.slice(l.msg.indexOf("{")));
            const key = (s) => String(s || "").toLowerCase().replace(/[^a-z]/g, "");
            const loc = ((j.FunctionResult || {}).locations || []).find((L) => key(L.city) === key(conn.region));
            if (loc) out.location = [loc.city, loc.administrative_division !== "Undefined" ? loc.administrative_division : null, loc.country].filter(Boolean).join(", ");
          } catch (_) {}
        }
      }
    }
    // other IPv4 addresses and the Windows user folder never go into the report
    const mask = (s) => s.replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, (ip) => (out.server && ip === out.server.ip ? ip : "x.x.x.x"))
      .replace(/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/'"\s]+/gi, "$1<user>");
    const n = R.frame_count;
    const frameAt = (t) => n - 1 - Math.round((m.t1 - t) / 1000 * FPS);   // results screen = last frame (about)
    out.timing = []; out.grouped = new Map();
    for (const l of lines) {
      if (l.t < m.t0 || l.t > m.t1) continue;
      if (!/Warning|Error/.test(l.msg) && !TIMING.test(l.msg)) continue;
      if (PRIVATE.test(l.msg) || NOISE.test(l.cat) || NOISE_MSG.test(l.msg)) continue;
      const msg = mask(l.msg.replace(/^(Warning|Error|Display): /, ""));
      const f = frameAt(l.t);
      if (TIMING.test(msg)) out.timing.push({ t: l.t, frame: f, cat: l.cat, msg });
      else {
        const kind = REPLICATION.test(msg) ? "replication" : "other";
        const key = kind + "|" + l.cat + "|" + msg.replace(/_\d{4,}/g, "_#").replace(/-?\d+(\.\d+)?(e-?\d+)?/g, "#");
        const g = out.grouped.get(key) || { kind, cat: l.cat, msg: key.split("|").slice(2).join("|"), count: 0, first: f };
        g.count++; out.grouped.set(key, g);
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ report
  function table(head, rows) {
    return "| " + head.join(" | ") + " |\n|" + head.map(() => "---").join("|") + "|\n" +
      rows.map((r) => "| " + r.map(mdEsc).join(" | ") + " |").join("\n") + "\n";
  }
  // log lines at the very end are the results screen loading, after the last frame
  function frameText(f, n) { return f < 0 ? "before frame 0 (loading)" : f >= n - 2 ? "end (results screen)" : "≈" + f; }

  RR.netReport = function (R, opts) {
    opts = opts || {};
    if (!R || !R.network) return { error: "This replay JSON was saved before network data was added. Open the .rpl file instead." };
    const n = R.frame_count;
    const rep = analyseReplay(R);
    const log = opts.logText ? analyseLog(opts.logText, R) : null;
    // log warnings near replay events (same second)
    if (log && !log.error) for (const e of rep.events) {
      const near = log.timing.filter((w) => Math.abs(w.frame - e.frame) <= FPS);
      if (near.length) e.logNote = near.map((w) => w.msg.split(".")[0]).join("; ");
    }
    const md = [];
    md.push("# Network report: " + (R.file || "replay"), "");
    md.push("Made with Sandbert's Space" + (opts.version ? " (v" + opts.version + ")" : "") + " on " + fmtUTC(Date.now()) +
      ". Frame numbers are the viewer's (0 = first frame of the replay); clock is the match timer.", "");
    md.push("## Match", "");
    const M = R.network.match || {}, S = M.server || {}, st = M.states || {};
    const at0 = (k) => (st[k] && st[k].length ? st[k][0][1] : null);
    const okLog = log && !log.error;
    const bi = opts.buildInfo || { builds: [] };
    const known = (bi.builds || []).map((b) => b.build + (b.date ? " (" + b.date + ")" : "")).join(", ");
    let buildRow;
    if (okLog && log.release) {
      buildRow = log.release.build + " (" + log.release.date + ", from the game log)";
      if (log.protocols.size && !log.protocols.has(R.build)) buildRow += "; this log's protocol ID differs from the replay's";
    } else buildRow = "not stored in replays" + (known ? "; builds known to use this protocol ID: " + known : "") +
      (log ? "" : ". Add the game log for the exact build");
    const rows = [["Replay", R.file || "-"],
      ["Game version", (bi.version ? bi.version + ", " : "") + "protocol ID " + (R.build || "unknown") + (bi.snapnet ? " (SnapNet " + bi.snapnet + ")" : "")],
      ["Game build", buildRow],
      ["Stage", String(R.stage || "-").replace(/^.*StageSkin_/, "")], ["Length", n + " frames (" + secs(n) + ")"],
      ["Online", R.network.online ? "yes" : "no (local match)"]];
    if (M.type != null) rows.push(["Match type", named(MATCH_TYPES)(M.type)]);
    if (S.queue) rows.push(["Queue", S.queue + (/^Alt_/.test(S.queue) ? " (Alt_: the client's Alt matchmaking mode)" : /^(Beta|Dev)_/.test(S.queue) ? " (the client's " + S.queue.split("_")[0] + " matchmaking mode)" : "")]);
    if (S.region || (okLog && log.server && log.server.region)) {
      const reg = S.region || log.server.region;
      rows.push(["Server region", reg + (okLog && log.location ? " (" + log.location + ")" : "")]);
    }
    // ServerMatchInfo.ServerIp (in the schema from 1.8.2.2, protocol adf941820a848e94): the address
    // only, no port; the game log's line also has the port
    if (S.server_ip) rows.push(["Server address", S.server_ip + (okLog && log.server ? (log.server.ip === S.server_ip ? ":" + log.server.port + " (port from the game log)" :
      " (the game log's differs: " + log.server.ip + ":" + log.server.port + ")") : "") + " (replay: ServerMatchInfo.ServerIp)"]);
    else if (okLog && log.server) rows.push(["Server address", log.server.ip + ":" + log.server.port + " (from the game log)"]);
    else if (R.network.online) rows.push(["Server address", S.server_ip === "" ? "empty in this replay" + (log && !log.error ? " and not found in the log" : "; add the game log for it") :
      log && !log.error ? "not found in the log" : "not in replays before 1.8.2.2; add the game log for it"]);
    if (okLog && log.regionPing != null) rows.push(["Ping to that region before the match", log.regionPing + " ms (matchmaking test, game log)"]);
    if (S.match_id) rows.push(["Match ID", S.match_id + (okLog && log.matchId && log.matchId !== S.match_id ? " (the log's nearest match ID differs: " + log.matchId + ")" : "")]);
    else if (okLog && log.matchId) rows.push(["Match ID", log.matchId + " (from the game log)"]);
    if (!S.queue && okLog && log.queue) rows.push(["Queue", log.queue + " (from the game log)"]);
    if (S.server_id) rows.push(["Server ID", S.server_id + (S.vm_id && S.vm_id !== S.server_id ? " (VM " + S.vm_id + ")" : "")]);
    if (R.network.online) {
      const kind = [S.ranked ? "ranked" : "unranked", S.lobby ? "lobby" : "matchmaking",
        S.singles ? "singles" : S.doubles ? "doubles" : S.ffa ? "free for all" : null].filter(Boolean).join(", ");
      rows.push(["Kind", kind + (S.player_count != null ? ", " + S.player_count + " players" : "") + (S.season != null ? ", season " + S.season : "")]);
      const flags = [["listen server", S.listen_server], ["fair lag for host", S.fair_lag_for_host], ["backfilling", S.backfilling], ["matchmade crews", S.matchmade_crews]];
      rows.push(["Server flags", flags.filter((x) => x[1]).map((x) => x[0]).join(", ") || "none set"]);
    }
    if (R.network.online && M.session_id && /[1-9a-f]/.test(M.session_id)) rows.push(["Server session", M.session_id + (M.session_ms ? ", this game ran " + mmss(M.session_ms[0]) + " to " + mmss(M.session_ms[1]) + " into it" : "") + ""]);
    const res = R.result;
    if (res) {
      const who = (p) => playerLabel(R, p.slot);
      if (!res.finished) rows.push(["Result", "none recorded: the replay ends before the match ended"]);
      else {
        const w = res.players.filter((p) => p.rank === 0), l = res.players.filter((p) => p.rank !== 0);
        rows.push(["Result", (w.length ? w.map(who).join(" and ") + " won" + (w.length === 1 && w[0].stocks != null ? " with " + w[0].stocks + " stock" + (w[0].stocks === 1 ? "" : "s") + " left" : "") : "no winner recorded") +
          (l.length ? "; " + l.map((p) => who(p) + (p.rank != null ? " placed " + (p.rank + 1) : "") + (p.defeated_frame != null ? ", out at frame " + p.defeated_frame : "")).join("; ") : "") +
          " (match ended at frame " + res.end_frame + ")"]);
      }
      const set = res.set || {};
      if (set.format === "off") rows.push(["Set", "none (tourney mode off)"]);
      else if (set.wins_required) {
        const score = res.players.map((p) => p.set_wins ?? "-").join("–");
        rows.push(["Set", set.format.toUpperCase().replace("BO", "Bo") + ", game " + set.game + (at0("runback") ? ", runback" : "") + "; set score after this game " + score +
          (set.winner_slots && set.winner_slots.length ? " — " + set.winner_slots.map((s2) => playerLabel(R, s2)).join(" and ") + " won the set" : "")]);
      }
    } else if (at0("match_count") != null && R.network.online) rows.push(["Set", "game " + (at0("match_count") + 1) + ", first to " + at0("wins_required") + (at0("runback") ? ", runback" : "")]);
    if (R.network.online) {
      rows.push(["Session state at start", named(ONLINE_STATES)(at0("session_state")) + ", all players connected: " + yesNo(at0("all_connected"))]);
    }
    if (M.favorite) rows.push(["Favorite", "yes"]);
    if (M.title) rows.push(["Title", M.title]);
    if (M.description) rows.push(["Description", M.description]);
    if (okLog) rows.push(["Match in log", fmtUTC(log.t0) + " to " + fmtUTC(log.t1) + (log.byMatchId ? " (found by match ID)" : "")]);
    else if (log && log.error) rows.push(["Game log", "not used: " + log.error]);
    else rows.push(["Game log", "not added (the server's address and the game's own warnings come from it)"]);
    md.push(table(["", ""], rows));

    md.push("## Players", "");
    md.push(table(["Player", "Ping ms (min / median / max)", "Behind in frames (median / 99% / max)", "Behind jumps", "Long behind-stretches (longest)", "Ping rises", "Disconnected frames", "Auto-save"],
      rep.players.map((p) => [p.label, p.ping.map((x) => x == null || !isFinite(x) ? "-" : String(x)).join(" / "),
        p.behind.map(f2).join(" / "), p.stalls + " (" + f2(p.stallsPerMin) + "/min)",
        p.lateEvents + (p.lateEvents ? " (" + secs(p.longestLate) + ")" : ""), String(p.pingSpikes), String(p.disconnectedFrames),
        p.autoSave == null ? "-" : AUTO_SAVE[p.autoSave] || String(p.autoSave)])));

    const notes = M.notifications || [];
    if (notes.length) {
      md.push("## Server notifications", "");
      md.push("Messages the server sent during this server session. The list carries over between games, so the ones at frame 0 can be from earlier games of the set.", "");
      md.push(table(["Frame", "About", "Message"], notes.map((x) => [x.frame > 0 ? String(x.frame) : "0 (already there)",
        x.slot != null && x.slot >= 0 ? playerLabel(R, x.slot) : "-", x.message])));
    }

    md.push("## Events in the replay", "");
    if (!rep.events.length) md.push("None found.", "");
    else md.push(table(["Frame", "Clock", "What", "Game log at the same time"],
      rep.events.slice(0, 300).map((e) => [String(e.frame), clockAt(R, e.frame), e.text, e.logNote || ""])) +
      (rep.events.length > 300 ? "\n(" + (rep.events.length - 300) + " more not listed)\n" : ""));

    if (log && !log.error) {
      md.push("## Game log during the match", "");
      md.push("Times map to frames from the end of the match, so frames are approximate (about ±1 s).", "");
      md.push("### Connection and timing warnings", "");
      md.push(log.timing.length ? table(["Frame", "Time", "Message"],
        log.timing.slice(0, 200).map((w) => [frameText(w.frame, n), fmtUTC(w.t).slice(11), w.msg])) : "None.\n");
      const groups = [...log.grouped.values()].sort((a, b) => b.count - a.count);
      for (const [kind, title, note] of [["replication", "Replication warnings",
        "Values the game tried to send that didn't fit their network field (clamped or out of range), and dropped events. Numbers are replaced by #."],
        ["other", "Other warnings and errors", ""]]) {
        const g = groups.filter((x) => x.kind === kind);
        md.push("### " + title, "");
        if (note) md.push(note, "");
        md.push(g.length ? table(["Count", "First at frame", "Source", "Message"],
          g.slice(0, 100).map((x) => [String(x.count), frameText(x.first, n), x.cat, x.msg])) : "None.\n");
      }
    }

    md.push("## How to read this", "");
    md.push("Only the field names, enum values and the matching to the log come from the game's code. The rest describes what the values did, not what causes them.", "");
    md.push("- **Ping** is `RivalsPlayerEntity.Ping` for each player, about once per frame. In one match the replay's value equaled the game log's matchmaking ping in milliseconds; in the replays checked it changed about 1 ms at a time.");
    md.push("- **Behind in frames** is how far each player's game state trailed the recording: the record's frame minus that player's \"sim time\" value from the SnapNet snapshot. The sim-time value is read straight from the replay; the subtraction is ours. We can't confirm from the game's code exactly what it means, only that a higher number is further behind. The cause (the connection vs. that player's own PC) isn't in the replay, so a high number is not proof of a network problem.");
    md.push("- **Behind jumps** counts snapshots where that \"behind\" number grew by more than 0.75 of a frame in one step (the player fell further behind at once). The 0.75 is a threshold we chose, not a game value — this is a rough heuristic, not a stall the game reports. **Long behind-stretches** are runs where \"behind\" stayed more than " + LATE + " frames above that player's own median (gaps under 15 frames joined); the longest is shown. **Ping rises** are runs more than max(10 ms, 25%) above that player's median ping.");
    md.push("- The first " + START + " frames are skipped (the values start with a jump as players join), and ping rises in the first " + secs(PING_SETTLE) + " (ping starts higher after joining).");
    md.push("- **Match type, queue, region, match ID and server ID** come from the replay itself. **Server session** is SnapNet's session id; in the replays checked, the games of one set had the same id.");
    md.push("- **Replay auto-save** is each player's setting as the replay recorded it. In the replays checked, the player who saved the replay had All and the opponent Off; whether that always holds wasn't tested.");
    md.push("- No field was found in replays for packet loss, rollbacks, input delay and jitter-buffer settings, the server's address or each client's own hitches. The address and the client's warnings come from the game log, which only covers the player's own matches.", "");
    return { markdown: md.join("\n"), summary: { players: rep.players, events: rep.events, log } };
  };
})(typeof window !== "undefined" ? window : globalThis);
