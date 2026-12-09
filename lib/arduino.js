// Arduino am PC (für Assemblix, früher Skriva): Anschlüsse finden, Board erkennen (avrdude liest die Signatur),
// Programm hochladen und serielle Verbindung (Monitor, Bauteil-Scan). Ohne Electron-Abhängigkeit, damit es sich mit Node testen lässt.
// Windows: Anschlüsse über WMI, serielle Verbindung über System.IO.Ports in PowerShell (keine nativen Module nötig).
// Linux/macOS: /dev/ttyACM*, /dev/ttyUSB*, /dev/cu.*, Verbindung mit stty und dem Gerät als Datei.
"use strict";
const fs = require("fs"), path = require("path"), os = require("os");
const { spawn, execFile } = require("child_process");

const WIN = process.platform === "win32";
// USB-Kennungen (VID:PID) bekannter Boards und USB-Seriell-Wandler
const BOARDS = {
  "2341:0043": ["Arduino Uno", "uno"], "2341:0001": ["Arduino Uno", "uno"], "2a03:0043": ["Arduino Uno", "uno"], "2341:0243": ["Arduino Uno", "uno"],
  "2341:006a": ["Arduino Uno", "uno"], "2341:0069": ["Arduino Uno R4 Minima", ""], "2341:1002": ["Arduino Uno R4 WiFi", ""],
  "2341:0010": ["Arduino Mega 2560", ""], "2341:0042": ["Arduino Mega 2560", ""], "2a03:0042": ["Arduino Mega 2560", ""],
  "2341:0036": ["Arduino Leonardo", ""], "2341:8036": ["Arduino Leonardo", ""], "2341:0037": ["Arduino Micro", ""], "2341:8037": ["Arduino Micro", ""],
  "2341:0058": ["Arduino Nano Every", ""], "2341:005a": ["Arduino Nano 33 IoT", ""],
  "1a86:7523": ["USB-Seriell CH340 (Uno- oder Nano-Nachbau)", "clone"], "1a86:55d4": ["USB-Seriell CH9102 (Nano-Nachbau)", "clone"],
  "0403:6001": ["USB-Seriell FTDI (Nano, Duemilanove)", "clone"], "10c4:ea60": ["USB-Seriell CP2102 (Nachbau)", "clone"]
};
// Gerätesignaturen (avrdude liest sie über den Bootloader)
const CHIPS = { "1e950f": "ATmega328P", "1e9514": "ATmega328", "1e9516": "ATmega328PB", "1e9406": "ATmega168", "1e940b": "ATmega168P", "1e9801": "ATmega2560", "1e9587": "ATmega32U4" };

const portOk = p => WIN ? /^COM\d{1,3}$/i.test(p) : /^\/dev\/(tty(ACM|USB)\d{1,3}|cu\.[\w.-]{1,60}|tty\.[\w.-]{1,60}|pts\/\d{1,4})$/.test(p);

function boardOf(vid, pid, name) {
  const k = (vid || "").toLowerCase() + ":" + (pid || "").toLowerCase();
  const b = BOARDS[k];
  if (b) return { board: b[0], kind: b[1] };
  if (/arduino/i.test(name || "")) return { board: "Arduino", kind: "clone" };
  if (/ch34|ch910|cp210|ftdi|usb.?serial/i.test(name || "")) return { board: "USB-Seriell-Wandler", kind: "clone" };
  return { board: "", kind: "" };
}

function sh(exe, args, timeout) {
  return new Promise(res => execFile(exe, args, { windowsHide: true, timeout: timeout || 10000, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }, (err, out) => res(err && !out ? "" : String(out || ""))));
}
const readTxt = f => { try { return fs.readFileSync(f, "utf8").trim(); } catch (e) { return ""; } };

/* ---------- Anschlüsse ---------- */
async function ports() {
  let list = [];
  if (WIN) {
    const ps = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match '\\(COM\\d+\\)' } | ForEach-Object { $_.Name + '|' + $_.PNPDeviceID + '|' + $_.Manufacturer }";
    const out = await sh("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], 12000);
    list = out.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
      const [name, id, man] = l.split("|");
      const port = ((/\((COM\d+)\)/i.exec(name) || [])[1] || "").toUpperCase();
      const vid = (/VID_([0-9A-F]{4})/i.exec(id || "") || [])[1] || "", pid = (/PID_([0-9A-F]{4})/i.exec(id || "") || [])[1] || "";
      return { port, name: name.trim(), vid: vid.toLowerCase(), pid: pid.toLowerCase(), maker: (man || "").trim() };
    }).filter(x => x.port);
    if (!list.length) {
      const o2 = await sh("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[System.IO.Ports.SerialPort]::GetPortNames()"], 8000);
      list = o2.split(/\r?\n/).map(x => x.trim().toUpperCase()).filter(x => /^COM\d+$/.test(x)).map(p => ({ port: p, name: p, vid: "", pid: "", maker: "" }));
    }
  } else if (process.platform === "linux") {
    let names = [];
    try { names = fs.readdirSync("/dev").filter(n => /^tty(ACM|USB)\d+$/.test(n)); } catch (e) {}
    list = names.map(n => {
      let dev = "";
      try { dev = fs.realpathSync("/sys/class/tty/" + n + "/device"); } catch (e) {}
      // USB-Gerät: ein oder zwei Ebenen über der Schnittstelle stehen idVendor und idProduct
      let up = dev, vid = "", pid = "", prod = "", man = "";
      for (let i = 0; i < 3 && up && !vid; i++) { up = path.dirname(up); vid = readTxt(path.join(up, "idVendor")); pid = readTxt(path.join(up, "idProduct")); prod = readTxt(path.join(up, "product")); man = readTxt(path.join(up, "manufacturer")); }
      return { port: "/dev/" + n, name: (prod || n) + " (/dev/" + n + ")", vid, pid, maker: man };
    });
  } else {
    let names = [];
    try { names = fs.readdirSync("/dev").filter(n => /^cu\.(usbmodem|usbserial|wchusbserial|SLAB)/.test(n)); } catch (e) {}
    list = names.map(n => ({ port: "/dev/" + n, name: n, vid: "", pid: "", maker: "" }));
  }
  // zum Testen: zusätzliche Anschlüsse (z. B. ein Pseudo-Terminal) über die Umgebung
  for (const p of String(process.env.HUB_ARDUINO_TEST_PORTS || "").split(",").filter(Boolean)) list.push({ port: p, name: "Test-Arduino (" + p + ")", vid: "2341", pid: "0043", maker: "Test" });
  return list.map(x => Object.assign(x, boardOf(x.vid, x.pid, x.name + " " + x.maker)));
}

/* ---------- avrdude ---------- */
// Werkzeugordner der App (z. B. Assemblix/features/arduino/tools); unter Linux/macOS geht auch ein installiertes avrdude
function avrdude(dirs) {
  for (const d of dirs.filter(Boolean)) {
    const exe = path.join(d, WIN ? "avrdude.exe" : "avrdude");
    if (fs.existsSync(exe) && (WIN || fs.existsSync(path.join(d, "avrdude.conf")))) return { exe, conf: path.join(d, "avrdude.conf") };
  }
  if (!WIN) for (const d of (process.env.PATH || "").split(path.delimiter)) { const exe = path.join(d, "avrdude"); if (d && fs.existsSync(exe)) return { exe, conf: null }; }
  if (WIN) for (const d of dirs.filter(Boolean)) { const exe = path.join(d, "avrdude.exe"); if (fs.existsSync(exe)) return { exe, conf: path.join(d, "avrdude.conf") }; }
  return null;
}
function runAvrdude(tool, args, cwd, onLog, timeout) {
  return new Promise(res => {
    if (!tool) { const t = "avrdude wurde nicht gefunden. Bitte in Assemblix das Feature „Arduino“ installieren oder im HUB „Reparieren“ wählen.\n"; onLog(t); return res({ code: -1, log: t }); }
    const full = (tool.conf && fs.existsSync(tool.conf) ? ["-C", tool.conf] : []).concat(args);
    let log = "", done = false, ch;
    const send = t => { log += t; onLog(t); };
    try { ch = spawn(tool.exe, full, { cwd, windowsHide: true }); } catch (e) { send("avrdude ließ sich nicht starten: " + e.message + "\n"); return res({ code: -1, log }); }
    const timer = setTimeout(() => { send("\nAbgebrochen: keine Antwort nach " + Math.round(timeout / 1000) + " Sekunden.\n"); try { ch.kill(); } catch (e) {} }, timeout);
    ch.stdout.on("data", d => send(d.toString("latin1")));
    ch.stderr.on("data", d => send(d.toString("latin1")));
    const fin = code => { if (done) return; done = true; clearTimeout(timer); res({ code, log }); };
    ch.on("error", e => { send("avrdude ließ sich nicht starten: " + e.message + "\n"); fin(-1); });
    ch.on("close", code => fin(code == null ? -1 : code));
  });
}
const tmpDir = () => { const d = path.join(os.tmpdir(), "hub-arduino"); fs.mkdirSync(d, { recursive: true }); return d; };
function opts(o) {
  o = o || {};
  const port = String(o.port || ""), prog = String(o.prog || "arduino"), part = String(o.part || "m328p");
  if (!portOk(port)) throw new Error("Ungültiger Anschluss: " + port);
  if (!/^[\w-]{1,30}$/.test(prog) || !/^\w{1,20}$/.test(part)) throw new Error("Ungültige Einstellungen.");
  const bauds = (Array.isArray(o.bauds) ? o.bauds : [o.baud || 115200]).map(b => parseInt(b, 10)).filter(b => b > 0 && b <= 2000000);
  if (!bauds.length) throw new Error("Ungültige Baudrate.");
  return { port, prog, part, bauds };
}
// Board prüfen: avrdude verbindet sich mit dem Bootloader und liest nur die Signatur (das Programm auf dem Arduino bleibt)
async function check(o, tool, onLog) {
  const c = opts(Object.assign({ bauds: [115200, 57600] }, o));
  let last = "";
  for (const baud of c.bauds) {
    onLog("> avrdude -p " + c.part + " -c " + c.prog + " -P " + c.port + " -b " + baud + "\n");
    const r = await runAvrdude(tool, ["-p", c.part, "-c", c.prog, "-P", c.port, "-b", String(baud)], tmpDir(), onLog, 25000);
    last = r.log;
    // avrdude 6: „0x1e950f“, ab 7: „1E 95 0F“, ab 8 ohne Ausgabe, wenn die Signatur zu -p passt (dann Ende ohne Fehler)
    const m = /device signature\s*=\s*(?:0x)?\s*([0-9a-f]{2})\s*([0-9a-f]{2})\s*([0-9a-f]{2})/i.exec(r.log);
    let sig = m ? (m[1] + m[2] + m[3]).toLowerCase() : "";
    if (!sig && r.code === 0 && c.part === "m328p" && !/error|not in sync|not responding|timeout/i.test(r.log)) sig = "1e950f";
    if (sig && sig !== "ffffff" && sig !== "000000") {
      return { ok: true, port: c.port, baud, signature: sig, chip: CHIPS[sig] || "unbekannter Chip (0x" + sig + ")", supported: sig === "1e950f" || sig === "1e9514", code: r.code };
    }
    if (r.code === -1 && !tool) break;
  }
  return { ok: false, port: c.port, log: last };
}
// Programm hochladen (Intel-HEX)
async function flash(o, tool, onLog) {
  const c = opts(o);
  const hex = String((o && o.hex) || "");
  if (!/^:[0-9A-F]/i.test(hex) || hex.length > 400000) return { code: -1, log: "Keine gültige HEX-Datei.\n" };
  const dir = tmpDir(), file = "programm.hex";
  fs.writeFileSync(path.join(dir, file), hex);
  onLog("> avrdude -p " + c.part + " -c " + c.prog + " -P " + c.port + " -b " + c.bauds[0] + " -U flash:w:" + file + ":i\n");
  const r = await runAvrdude(tool, ["-p", c.part, "-c", c.prog, "-P", c.port, "-b", String(c.bauds[0]), "-U", "flash:w:" + file + ":i"], dir, onLog, 90000);
  try { fs.writeFileSync(path.join(dir, "logfile.txt"), r.log); } catch (e) {}
  return r;
}

/* ---------- Serielle Verbindung ---------- */
const PS_SERIAL = (port, baud) => `
$ErrorActionPreference = 'Stop'
try {
  $p = New-Object System.IO.Ports.SerialPort '${port}', ${baud}, ([System.IO.Ports.Parity]::None), 8, ([System.IO.Ports.StopBits]::One)
  $p.DtrEnable = $true; $p.RtsEnable = $true; $p.ReadTimeout = 50; $p.WriteTimeout = 2000
  $p.Open()
} catch { [Console]::Out.WriteLine('E:' + $_.Exception.Message); [Console]::Out.Flush(); exit 2 }
[Console]::Out.WriteLine('O:'); [Console]::Out.Flush()
$in = New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$t = $in.ReadLineAsync()
try {
  while ($true) {
    $n = $p.BytesToRead
    if ($n -gt 0) { $b = New-Object byte[] $n; $r = $p.Read($b, 0, $n); [Console]::Out.WriteLine('D:' + [Convert]::ToBase64String($b, 0, $r)); [Console]::Out.Flush() }
    if ($t.IsCompleted) {
      $l = $t.Result
      if ($l -eq $null -or $l -eq 'Q') { break }
      if ($l.StartsWith('W:')) { $w = [Convert]::FromBase64String($l.Substring(2)); $p.Write($w, 0, $w.Length) }
      $t = $in.ReadLineAsync()
    }
    if ($n -eq 0) { Start-Sleep -Milliseconds 10 }
  }
} catch { [Console]::Out.WriteLine('E:' + $_.Exception.Message); [Console]::Out.Flush() }
finally { try { $p.Close() } catch {} }
`;
// onEvent({ kind: "open" | "data" | "error" | "close", data?: Buffer, text?: string })
function openSerial(o, onEvent) {
  const port = String((o && o.port) || ""), baud = parseInt(o && o.baud, 10);
  if (!portOk(port)) throw new Error("Ungültiger Anschluss: " + port);
  if (!(baud >= 300 && baud <= 2000000)) throw new Error("Ungültige Baudrate.");
  let closed = false;
  const end = () => { if (!closed) { closed = true; onEvent({ kind: "close" }); } };
  if (WIN) {
    const enc = Buffer.from(PS_SERIAL(port.toUpperCase(), baud), "utf16le").toString("base64");
    const ch = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", enc], { windowsHide: true });
    let buf = "";
    ch.stdout.on("data", d => {
      buf += d.toString("latin1");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const l = buf.slice(0, i).replace(/\r$/, ""); buf = buf.slice(i + 1);
        if (l.startsWith("D:")) onEvent({ kind: "data", data: Buffer.from(l.slice(2), "base64") });
        else if (l.startsWith("O:")) onEvent({ kind: "open" });
        else if (l.startsWith("E:")) onEvent({ kind: "error", text: l.slice(2) });
      }
    });
    ch.stderr.on("data", d => { const t = d.toString("utf8").trim(); if (t) onEvent({ kind: "error", text: t }); });
    ch.on("error", e => { onEvent({ kind: "error", text: "PowerShell ließ sich nicht starten: " + e.message }); end(); });
    ch.on("close", end);
    return {
      write: data => { if (!closed) ch.stdin.write("W:" + Buffer.from(data).toString("base64") + "\n"); },
      close: () => { if (closed) return; try { ch.stdin.write("Q\n"); } catch (e) {} setTimeout(() => { if (!closed) execFile("taskkill", ["/pid", String(ch.pid), "/T", "/F"], { windowsHide: true }, () => {}); }, 1500); }
    };
  }
  // Linux/macOS: Schnittstelle mit stty einstellen, dann wie eine Datei lesen und schreiben
  let fd = null, rs = null;
  const st = spawn("stty", [process.platform === "darwin" ? "-f" : "-F", port, String(baud), "raw", "-echo", "-echoe", "-echok", "-hupcl", "cs8", "-cstopb", "-parenb", "clocal"]);
  let errText = "";
  st.stderr.on("data", d => { errText += d.toString(); });
  st.on("error", e => { onEvent({ kind: "error", text: "stty: " + e.message }); end(); });
  st.on("close", code => {
    if (closed) return;
    if (code !== 0) { onEvent({ kind: "error", text: (errText.trim() || "stty fehlgeschlagen") + " (" + port + ")" }); end(); return; }
    fs.open(port, fs.constants.O_RDWR | fs.constants.O_NOCTTY, (err, f) => {
      if (err) { onEvent({ kind: "error", text: err.message }); end(); return; }
      if (closed) { fs.close(f, () => {}); return; }
      fd = f;
      rs = fs.createReadStream(null, { fd, autoClose: false, highWaterMark: 1024 });
      rs.on("data", d => onEvent({ kind: "data", data: d }));
      rs.on("error", e => { if (!closed) { onEvent({ kind: "error", text: e.message }); api.close(); } });
      rs.on("end", () => api.close());
      onEvent({ kind: "open" });
    });
  });
  const api = {
    write: data => { if (fd != null && !closed) fs.write(fd, Buffer.from(data), () => {}); },
    close: () => { if (closed) return; const f = fd; fd = null; try { if (rs) rs.destroy(); } catch (e) {} if (f != null) fs.close(f, () => {}); end(); }
  };
  return api;
}

module.exports = { ports, avrdude, check, flash, openSerial, portOk, boardOf, CHIPS, BOARDS };
