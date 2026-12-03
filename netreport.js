// Network report for a decoded replay (R from RR.decodeReplay / a saved JSON), optionally
// combined with the game's log file (Rivals2.log). Everything runs in the browser.
//
//   RR.netReport(R, { logText, buildLabel, version }) -> { markdown, summary }
//
// From the replay (R.network, see rivals_replay/README.md):
//   ping     each player's ping as the game reports it (it looks smoothed: it moves
//            about 1 ms at a time), per frame
//   behind   how many frames each player's sim time (the snapshot's per-player time)
//            is behind the frame. It behaves like input arrival: it normally wobbles
//            within about a frame, stops advancing for a few frames at a time, then
//            catches up all at once. That reading is inferred from the data, not from
//            the game's code.
//   disconnected  frames where the game flagged the player as disconnected
// From the log (only the user's own log covers their match):
//   server address, region, match id, queue; SnapNet's client warnings (hitches,
//   dropped frames, clock resyncs) and replication warnings during the match.
// The log also holds the player's own public IP and account ids: those are never read
// into the report (only the fields above are taken, and other IPv4 addresses in
// copied messages are masked).
(function (root) {
  "use strict";
  const RR = root.RR = root.RR || {};
  const FPS = 60;
  const START = 30;          // first half second: everyone joins with a big jump; skipped
  const LATE = 3;            // frames over a player's normal value counted as late
  const PING_SETTLE = 600;   // ping starts high and settles over ~10 s: no spikes before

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
          text: label + " inputs late: up to " + f2(peak) + " frames behind (normally " + f2(base) + ") for " + secs(r.end - r.start + 1) });
      }
      const pm = median(Ps);
      let spikes = [];
      if (pm != null) {
        const thr = pm + Math.max(10, pm * 0.25);
        spikes = runs(n, START, (i) => P[i] != null && P[i] > thr, 30).filter((r) => r.start > PING_SETTLE || r.end > PING_SETTLE + 60);
        for (const r of spikes) {
          let peak = -Infinity; for (let i = r.start; i <= r.end; i++) peak = Math.max(peak, P[i]);
          events.push({ frame: r.start, slot: p.slot, kind: "ping", end: r.end, peak,
            text: label + " ping spike: " + peak + " ms (normally " + pm + " ms) for " + secs(r.end - r.start + 1) });
        }
      }
      const disc = runs(n, 0, (i) => (p.disconnected || []).includes(i));
      for (const r of disc) events.push({ frame: r.start, slot: p.slot, kind: "disconnected", end: r.end,
        text: label + " flagged disconnected for " + secs(r.end - r.start + 1) });
      let longest = 0; for (const r of late) longest = Math.max(longest, r.end - r.start + 1);
      players.push({ slot: p.slot, label,
        ping: [Math.min(...Ps.filter((x) => x != null)), pm, Math.max(...Ps.filter((x) => x != null))],
        behind: [base, quant(Ls, 0.99), Math.max(...Ls.filter((x) => x != null))],
        stalls, stallsPerMin: n > START ? stalls / ((n - START) / FPS / 60) : 0,
        lateEvents: late.length, longestLate: longest, pingSpikes: spikes.length,
        disconnectedFrames: (p.disconnected || []).length });
    }
    const gaps = [];
    const gf = R.gameplay_frame || [];
    for (let i = 1; i < gf.length; i++) if (gf[i] != null && gf[i - 1] != null && gf[i] - gf[i - 1] !== 1) gaps.push({ frame: i, from: gf[i - 1], to: gf[i] });
    for (const g of gaps) events.push({ frame: g.frame, slot: null, kind: "gap",
      text: "Game frame counter jumped from " + g.from + " to " + g.to + " (frames missing from the replay)" });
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
  function findMatch(lines, R) {
    const matches = [];
    let t0 = null, stage = null;
    for (const l of lines) {
      const tr = /ProcessServerTravel: \/Game\/Maps\/GameplayLevels\/(\S+)/.exec(l.msg);
      if (tr) { t0 = l.t; stage = tr[1]; continue; }
      if (/InitForResultsScreen/.test(l.msg) && t0 != null) { matches.push({ t0, t1: l.t, stage }); t0 = null; }
    }
    if (!matches.length) return { error: "this log has no finished matches in it" };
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
    const m = findMatch(lines, R);
    if (m.error) return m;
    const out = { t0: m.t0, t1: m.t1, levelStage: m.stage };
    // the online session this match belongs to: the last connection before it, unless
    // the client left online play in between
    let conn = null; const regionOf = {};
    for (const l of lines) {
      if (l.t > m.t0) break;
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
    const rows = [["Replay", R.file || "-"], ["Game version", opts.buildLabel || R.build || "unknown"],
      ["Stage", String(R.stage || "-").replace(/^.*StageSkin_/, "")], ["Length", n + " frames (" + secs(n) + ")"],
      ["Online", R.network.online ? "yes" : "no (local match)"]];
    if (log && !log.error) {
      rows.push(["Match in log", fmtUTC(log.t0) + " to " + fmtUTC(log.t1)]);
      if (log.server) {
        rows.push(["Server", log.server.ip + ":" + log.server.port]);
        if (log.server.region) rows.push(["Server region", log.server.region + (log.location ? " (" + log.location + ")" : "")]);
        if (log.regionPing != null) rows.push(["Ping to that region before the match", log.regionPing + " ms (matchmaking test)"]);
        if (log.matchId) rows.push(["Match ID", log.matchId]);
        if (log.queue) rows.push(["Queue", log.queue]);
      } else if (R.network.online) rows.push(["Server", "not found in the log"]);
    } else if (log && log.error) rows.push(["Game log", "not used: " + log.error]);
    else rows.push(["Game log", "not added (server, region and the game's own warnings come from it)"]);
    md.push(table(["", ""], rows));

    md.push("## Players", "");
    md.push(table(["Player", "Ping min / median / max", "Behind server: median / 99% / max (frames)", "Frames with no input progress", "Late-input events (longest)", "Ping spikes", "Disconnected frames"],
      rep.players.map((p) => [p.label, p.ping.map((x) => x == null || !isFinite(x) ? "-" : x + " ms").join(" / "),
        p.behind.map(f2).join(" / "), p.stalls + " (" + f2(p.stallsPerMin) + "/min)",
        p.lateEvents + (p.lateEvents ? " (" + secs(p.longestLate) + ")" : ""), String(p.pingSpikes), String(p.disconnectedFrames)])));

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
    md.push("- **Ping** is the value the game stores for each player in the replay, about once per frame, in milliseconds (it matches the matchmaking test). It looks smoothed (it changes about 1 ms at a time).");
    md.push("- **Behind server** is how many frames each player's time in the replay is behind the match frame. It behaves like input arrival: steady normally, then it stops moving for a few frames and catches up all at once. That reading is inferred from replays, not confirmed in the game's code. It doesn't follow ping (a player at 235 ms sat about 5 frames behind, like players at 40–50 ms): ping is latency, the stops are irregular delivery.");
    md.push("- **Frames with no input progress** counts frames where that player's time didn't move. **Late-input events** are stretches more than " + LATE + " frames above that player's normal value.");
    md.push("- The first " + START + " frames are skipped (everyone joins with a jump), and ping spikes in the first " + secs(PING_SETTLE) + " (ping settles after joining).");
    md.push("- Not in replays at all: packet loss, rollbacks, the server's address and each client's own hitches. The address and the client's warnings come from the game log, which only covers the player's own matches.", "");
    return { markdown: md.join("\n"), summary: { players: rep.players, events: rep.events, log } };
  };
})(typeof window !== "undefined" ? window : globalThis);
