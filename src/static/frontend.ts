import fs from "node:fs";
import path from "node:path";

const INDEX_HTML_FALLBACK = `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<link rel="manifest" href="/manifest.json">
<meta name="theme-color" content="#0f172a">
<title>Luna</title>
<style>
  :root {
    --bg: #0f172a; --panel: #111827; --surface: #1e293b; --border: #334155;
    --ink: #f8fafc; --mute: #94a3b8; --accent: #3b82f6; --amber: #f59e0b; --green: #10b981; --red: #ef4444;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--ink); min-height: 100dvh; display: flex; flex-direction: column; }
  header { height: 56px; padding: 0 16px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 600; min-width: 0; }
  .moon { width: 12px; height: 12px; border-radius: 50%; background: var(--accent); flex-shrink: 0; }
  .moon.listening { background: var(--amber); }
  .btn { background: transparent; color: var(--ink); border: 1px solid var(--border); padding: 8px 12px; border-radius: 8px; cursor: pointer; font-size: 13px; min-height: 40px; }
  .btn:disabled { opacity: 0.55; cursor: not-allowed; }
  .btn-primary { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
  .btn-green { background: var(--green); border-color: var(--green); color: #052e16; font-weight: 600; }
  .net-banner { display: none; align-items: center; justify-content: center; gap: 8px; padding: 10px 16px; font-size: 13px; font-weight: 500; text-align: center; border-bottom: 1px solid transparent; }
  .net-banner.visible { display: flex; }
  .net-banner.offline { background: #451a03; border-bottom-color: #b45309; color: #fef3c7; }
  .net-banner.online { background: #052e16; border-bottom-color: #10b981; color: #d1fae5; }
  .net-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; background: currentColor; }
  #loginGate { flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px; }
  .login-box { width: 100%; max-width: 340px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 24px; display: flex; flex-direction: column; gap: 12px; }
  .layout { flex: 1; display: none; overflow: hidden; }
  .layout.active { display: flex; }
  main { flex: 1; display: flex; flex-direction: column; max-width: 760px; margin: 0 auto; width: 100%; min-width: 0; }
  #chat { flex: 1; overflow-y: auto; padding: 20px 16px; display: flex; flex-direction: column; gap: 14px; }
  .msg { max-width: 88%; padding: 12px 15px; border-radius: 14px; line-height: 1.55; font-size: 15px; overflow-wrap: anywhere; }
  .msg.user { align-self: flex-end; background: var(--accent); color: #fff; }
  .msg.luna { align-self: flex-start; background: var(--surface); border: 1px solid var(--border); }
  .composer { padding: 12px 16px calc(16px + env(safe-area-inset-bottom)); border-top: 1px solid var(--border); display: flex; gap: 8px; align-items: center; }
  .ptt { position: relative; width: 48px; height: 48px; border-radius: 50%; border: none; background: var(--accent); color: #fff; font-weight: 600; cursor: pointer; flex-shrink: 0; transition: background-color 180ms ease, transform 180ms ease; }
  .ptt::after { content: ""; position: absolute; inset: 0; border-radius: 50%; border: 2px solid var(--amber); opacity: 0; pointer-events: none; transform: scale(1); }
  .ptt.active, .ptt.listening { background: var(--amber); color: #111827; animation: ptt-pulse 1.4s cubic-bezier(0.4, 0, 0.2, 1) infinite; }
  .ptt.active::after, .ptt.listening::after { animation: ptt-ring-pulse 1.4s cubic-bezier(0.4, 0, 0.2, 1) infinite; }
  @keyframes ptt-pulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.06); } }
  @keyframes ptt-ring-pulse { 0% { transform: scale(1); opacity: 0.75; } 100% { transform: scale(1.48); opacity: 0; } }
  @media (prefers-reduced-motion: reduce) { .ptt.active, .ptt.listening, .ptt.active::after, .ptt.listening::after { animation: none; } }
  input:not([type="checkbox"]), select { flex: 1; min-width: 0; background: var(--surface); border: 1px solid var(--border); color: var(--ink); padding: 10px 12px; border-radius: 10px; font-size: 14px; }
  select { width: 100%; min-height: 40px; cursor: pointer; background: var(--panel); }
  .field-label { display: block; font-size: 12px; color: var(--mute); margin: 0 0 6px; }
  .field-group { margin-bottom: 10px; }
  .toggle-row { display: flex; align-items: center; gap: 8px; font-size: 13px; margin-bottom: 12px; cursor: pointer; }
  .toggle-row input[type="checkbox"] { width: 16px; height: 16px; accent-color: var(--accent); cursor: pointer; flex: none; }
  aside { width: 320px; border-left: 1px solid var(--border); background: var(--panel); padding: 16px; overflow-y: auto; display: none; }
  aside.open { display: block; }
  @media (max-width: 760px) { aside.open { position: fixed; inset: 56px 0 0 0; width: 100%; z-index: 20; } }
  .sec-label { font-size: 12px; color: var(--mute); font-weight: 600; margin: 16px 0 8px; }
  .box { padding: 12px; border: 1px solid var(--border); border-radius: 10px; margin-bottom: 10px; font-size: 13px; background: var(--surface); line-height: 1.5; }
  .conf-meter { display: none; align-items: center; gap: 6px; padding-left: 8px; border-left: 1px solid var(--border); font-size: 12px; font-weight: 500; font-family: ui-monospace, monospace; }
  .conf-meter.visible { display: inline-flex; }
  .conf-track { width: 44px; height: 6px; border-radius: 3px; background: var(--surface); border: 1px solid var(--border); overflow: hidden; flex-shrink: 0; }
  .conf-fill { display: block; width: 100%; height: 100%; transform-origin: left center; transform: scaleX(0); transition: transform 180ms ease; background: var(--mute); }
  .conf-meter.high .conf-fill { background: var(--green); }
  .conf-meter.high .conf-text { color: #6ee7b7; }
  .conf-meter.medium .conf-fill { background: var(--amber); }
  .conf-meter.medium .conf-text { color: #fcd34d; }
  .conf-meter.low .conf-fill { background: var(--red); }
  .conf-meter.low .conf-text { color: #fca5a5; }
  .conf-meter.pending .conf-text { color: var(--mute); }
  @media (max-width: 480px) { .conf-track { width: 32px; } }
  @media (prefers-reduced-motion: reduce) { .conf-fill { transition: none; } }
</style>
</head>
<body>
  <header>
    <div class="brand">
      <span id="moon" class="moon"></span>
      <span>Luna</span>
      <span id="voiceState" style="font-size:12px;color:var(--mute);font-weight:400;">Siap</span>
      <div id="confidenceMeter" class="conf-meter" role="status" aria-live="polite" title="Kejelasan tangkapan suara">
        <span class="conf-track" aria-hidden="true"><span id="confidenceFill" class="conf-fill"></span></span>
        <span id="confidenceText" class="conf-text"></span>
      </div>
    </div>
    <button id="drawerBtn" class="btn" style="display:none;">Pengaturan</button>
  </header>

  <div id="networkBanner" class="net-banner" role="status" aria-live="polite" aria-atomic="true">
    <span class="net-dot" aria-hidden="true"></span>
    <span id="networkBannerText"></span>
  </div>

  <section id="loginGate">
    <div class="login-box">
      <h2 style="font-size:18px;">Halo, selamat datang kembali</h2>
      <p style="font-size:13px;color:var(--mute);line-height:1.5;">Masukkan password pribadimu untuk mulai ngobrol dengan Luna.</p>
      <input id="passwordInput" type="password" autocomplete="current-password" placeholder="Masukkan password kamu" aria-label="Password pribadi" />
      <button id="loginBtn" class="btn btn-primary">Masuk</button>
      <div id="loginErr" style="font-size:13px;color:#fca5a5;"></div>
    </div>
  </section>

  <div id="appLayout" class="layout">
    <main>
      <div id="chat">
        <div class="msg luna">Halo! Aku Luna. Tekan tombol Mic kalau mau langsung bicara, atau ketik aja apa yang lagi kamu butuhkan hari ini.</div>
      </div>
      <div class="composer">
        <button id="pttBtn" class="ptt" aria-label="Tekan untuk bicara dengan Luna" aria-pressed="false">Mic</button>
        <input id="textInput" type="text" placeholder="Ceritakan atau tanyakan apa saja ke Luna..." aria-label="Pesan untuk Luna" />
        <button id="sendBtn" class="btn btn-primary">Kirim</button>
      </div>
    </main>

    <aside id="drawer">
      <div class="sec-label">Suara Luna</div>
      <div class="box">
        <label class="toggle-row" for="ttsEnabledInput">
          <input id="ttsEnabledInput" type="checkbox" checked />
          <span>Bacakan balasan Luna otomatis</span>
        </label>
        <div class="field-group">
          <label class="field-label" for="voiceSelect">Pilihan Suara</label>
          <select id="voiceSelect" aria-label="Pilih suara Luna">
            <option value="">Bawaan Perangkat (Bahasa Indonesia)</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" for="speechRateSelect">Kecepatan Bicara</label>
          <select id="speechRateSelect" aria-label="Pilih kecepatan bicara Luna">
            <option value="0.8">0.8x · Santai</option>
            <option value="1" selected>1.0x · Normal</option>
            <option value="1.15">1.15x · Agak cepat</option>
            <option value="1.3">1.3x · Cepat</option>
            <option value="1.5">1.5x · Sangat cepat</option>
          </select>
        </div>
        <button id="testVoiceBtn" class="btn" style="width:100%;">Coba Suara Luna</button>
        <div id="voiceStatusMsg" style="font-size:12px;color:var(--mute);margin-top:6px;"></div>
      </div>

      <div class="sec-label">Koneksi AI Luna</div>
      <div class="box">
        <div id="keyStatus" style="margin-bottom:8px;">Memeriksa koneksi...</div>
        <input id="newKeyInput" type="password" placeholder="Tempel API key baru di sini..." aria-label="API key baru" style="width:100%;margin-bottom:8px;" />
        <button id="saveKeyBtn" class="btn btn-green" style="width:100%;">Simpan Pengaturan</button>
        <div id="keyMsg" style="font-size:12px;color:var(--mute);margin-top:6px;"></div>
      </div>

      <div class="sec-label">Pemakaian Harian</div>
      <div id="budgetBox" class="box">Memuat ringkasan...</div>
    </aside>
  </div>

<script>
  const API = "/api/v1";
  const loginGate = document.getElementById("loginGate");
  const appLayout = document.getElementById("appLayout");
  const drawer = document.getElementById("drawer");
  const drawerBtn = document.getElementById("drawerBtn");
  const chat = document.getElementById("chat");
  const input = document.getElementById("textInput");
  const moon = document.getElementById("moon");
  const voiceState = document.getElementById("voiceState");
  const pttBtn = document.getElementById("pttBtn");
  const loginBtn = document.getElementById("loginBtn");
  const sendBtn = document.getElementById("sendBtn");
  const saveKeyBtn = document.getElementById("saveKeyBtn");
  const networkBanner = document.getElementById("networkBanner");
  const networkBannerText = document.getElementById("networkBannerText");
  let onlineBannerTimer = null;
  let wasOffline = false;

  function updateNetworkUI(isOnline) {
    if (onlineBannerTimer) {
      clearTimeout(onlineBannerTimer);
      onlineBannerTimer = null;
    }
    loginBtn.disabled = !isOnline;
    sendBtn.disabled = !isOnline;
    saveKeyBtn.disabled = !isOnline;

    if (!isOnline) {
      wasOffline = true;
      networkBanner.className = "net-banner visible offline";
      networkBannerText.textContent = "Kamu sedang offline. Pesanmu akan bisa dikirim lagi begitu internet tersambung.";
    } else if (wasOffline) {
      wasOffline = false;
      networkBanner.className = "net-banner visible online";
      networkBannerText.textContent = "Internet sudah tersambung kembali.";
      onlineBannerTimer = setTimeout(() => {
        networkBanner.className = "net-banner";
        networkBannerText.textContent = "";
      }, 3500);
      checkAuth();
    } else {
      networkBanner.className = "net-banner";
      networkBannerText.textContent = "";
    }
  }

  window.addEventListener("offline", () => updateNetworkUI(false));
  window.addEventListener("online", () => updateNetworkUI(true));

  async function checkAuth() {
    if (!navigator.onLine) return;
    try {
      const res = await fetch(\`\${API}/auth/me\`);
      const data = await res.json();
      if (data.authenticated) {
        loginGate.style.display = "none";
        appLayout.classList.add("active");
        drawerBtn.style.display = "inline-block";
        refreshDrawer();
      }
    } catch {
      if (!navigator.onLine) updateNetworkUI(false);
    }
  }

  const passwordInput = document.getElementById("passwordInput");
  async function submitLogin() {
    const password = passwordInput.value;
    const errEl = document.getElementById("loginErr");
    errEl.textContent = "";
    if (!password.trim()) {
      errEl.textContent = "Masukkan password dulu ya.";
      return;
    }
    if (!navigator.onLine) {
      updateNetworkUI(false);
      errEl.textContent = "Koneksi internet belum tersambung.";
      return;
    }
    try {
      const res = await fetch(\`\${API}/auth/login\`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password })
      });
      if (res.ok) {
        passwordInput.value = "";
        checkAuth();
      } else {
        const data = await res.json().catch(() => ({}));
        errEl.textContent = data.error || "Password belum cocok, coba periksa lagi ya.";
      }
    } catch {
      updateNetworkUI(navigator.onLine);
      errEl.textContent = "Belum bisa terhubung ke Luna. Coba cek koneksi internetmu dulu ya.";
    }
  }
  loginBtn.onclick = submitLogin;
  passwordInput.onkeydown = (e) => { if (e.key === "Enter") submitLogin(); };

  drawerBtn.onclick = () => { drawer.classList.toggle("open"); refreshDrawer(); };

  function addMsg(role, text) {
    const el = document.createElement("div");
    el.className = "msg " + role;
    el.textContent = text;
    chat.appendChild(el);
    chat.scrollTop = chat.scrollHeight;
  }

  async function sendText() {
    const text = input.value.trim();
    if (!text) return;
    if (!navigator.onLine) {
      updateNetworkUI(false);
      addMsg("luna", "Sepertinya kamu lagi offline. Coba kirim lagi nanti pas internetnya sudah balik ya.");
      return;
    }
    input.value = "";
    addMsg("user", text);
    voiceState.textContent = "Sedang berpikir...";
    try {
      const res = await fetch(\`\${API}/chat\`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text })
      });
      const data = await res.json();
      const replyText = data.reply || data.error || "Maaf, aku belum bisa menjawab sekarang.";
      addMsg("luna", replyText);
      if (data.reply && voicePrefs.enabled) speakLuna(data.reply);
      refreshDrawer();
    } catch {
      updateNetworkUI(navigator.onLine);
      addMsg("luna", "Maaf, aku belum bisa terhubung sekarang. Coba cek koneksi internetmu sebentar ya.");
    } finally { if (voiceState.textContent === "Sedang berpikir...") voiceState.textContent = "Siap"; }
  }

  sendBtn.onclick = sendText;
  input.onkeydown = (e) => { if (e.key === "Enter") sendText(); };

  saveKeyBtn.onclick = async () => {
    const apiKey = document.getElementById("newKeyInput").value.trim();
    const msg = document.getElementById("keyMsg");
    msg.textContent = "Sedang memeriksa koneksi...";
    try {
      const res = await fetch(\`\${API}/settings/api-key\`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ apiKey })
      });
      const data = await res.json();
      if (res.ok) {
        document.getElementById("newKeyInput").value = "";
        msg.textContent = \`Sip, koneksi AI Luna sudah tersimpan aman (\${data.masked}).\`;
        refreshDrawer();
      } else {
        msg.textContent = data.error || "Belum berhasil menyimpan. Pastikan kuncinya sudah benar ya.";
      }
    } catch {
      msg.textContent = "Gagal terhubung. Coba cek koneksi internetmu dulu ya.";
    }
  };

  async function refreshDrawer() {
    try {
      const s = await fetch(\`\${API}/settings/status\`).then((r) => r.json());
      if (s.apiKey) {
        document.getElementById("keyStatus").textContent = s.apiKey.configured
          ? \`Terhubung (\${s.apiKey.masked})\`
          : "Belum terhubung. Masukkan API key dulu ya.";
      }
      if (s.budget) {
        document.getElementById("budgetBox").textContent = \`Hari ini: Rp\${s.budget.dailySpentIdr} / Rp\${s.budget.dailyCapIdr} · Bulan ini: Rp\${s.budget.monthlySpentIdr} / Rp\${s.budget.monthlyCapIdr}\`;
      }
    } catch {}
  }

  const VOICE_PREFS_KEY = "luna_voice_prefs";
  const voiceSelect = document.getElementById("voiceSelect");
  const speechRateSelect = document.getElementById("speechRateSelect");
  const ttsEnabledInput = document.getElementById("ttsEnabledInput");
  const testVoiceBtn = document.getElementById("testVoiceBtn");
  const voiceStatusMsg = document.getElementById("voiceStatusMsg");

  function loadVoicePrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(VOICE_PREFS_KEY) || "{}");
      return {
        voiceURI: typeof saved.voiceURI === "string" ? saved.voiceURI : "",
        rate: Number.isFinite(Number(saved.rate)) ? Number(saved.rate) : 1,
        enabled: saved.enabled !== undefined ? Boolean(saved.enabled) : true
      };
    } catch {
      return { voiceURI: "", rate: 1, enabled: true };
    }
  }

  let voicePrefs = loadVoicePrefs();
  let availableVoices = [];

  function saveVoicePrefs(showFeedback) {
    try {
      localStorage.setItem(VOICE_PREFS_KEY, JSON.stringify(voicePrefs));
    } catch {}
    if (showFeedback) {
      voiceStatusMsg.textContent = \`Pengaturan suara disimpan (\${voicePrefs.rate}x\${voicePrefs.enabled ? ", suara aktif" : ", suara dimatikan"}).\`;
    }
  }

  function populateVoices() {
    if (!("speechSynthesis" in window)) {
      voiceSelect.disabled = true;
      testVoiceBtn.disabled = true;
      voiceStatusMsg.textContent = "Browser ini belum mendukung pembacaan suara.";
      return;
    }
    const rawVoices = window.speechSynthesis.getVoices() || [];
    availableVoices = [...rawVoices].sort((a, b) => {
      const aId = /^id/i.test(a.lang) ? 0 : 1;
      const bId = /^id/i.test(b.lang) ? 0 : 1;
      if (aId !== bId) return aId - bId;
      return a.name.localeCompare(b.name);
    });

    voiceSelect.innerHTML = "";
    const defOpt = document.createElement("option");
    defOpt.value = "";
    defOpt.textContent = "Bawaan Perangkat (Bahasa Indonesia)";
    voiceSelect.appendChild(defOpt);

    availableVoices.forEach((v) => {
      const opt = document.createElement("option");
      opt.value = v.voiceURI;
      opt.textContent = \`\${v.name} (\${v.lang})\`;
      voiceSelect.appendChild(opt);
    });

    const hasSavedVoice = availableVoices.some((v) => v.voiceURI === voicePrefs.voiceURI);
    voiceSelect.value = hasSavedVoice ? voicePrefs.voiceURI : "";
  }

  function speakLuna(text) {
    if (!("speechSynthesis" in window) || !text) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "id-ID";
      utter.rate = voicePrefs.rate || 1;
      const chosen = availableVoices.find((v) => v.voiceURI === voicePrefs.voiceURI);
      if (chosen) {
        utter.voice = chosen;
        utter.lang = chosen.lang || "id-ID";
      }
      utter.onstart = () => { voiceState.textContent = "Sedang berbicara..."; };
      utter.onend = () => { if (voiceState.textContent === "Sedang berbicara...") voiceState.textContent = "Siap"; };
      utter.onerror = () => { if (voiceState.textContent === "Sedang berbicara...") voiceState.textContent = "Siap"; };
      window.speechSynthesis.speak(utter);
    } catch {}
  }

  ttsEnabledInput.checked = voicePrefs.enabled;
  speechRateSelect.value = String(voicePrefs.rate);
  populateVoices();
  if ("speechSynthesis" in window && "onvoiceschanged" in window.speechSynthesis) {
    window.speechSynthesis.onvoiceschanged = populateVoices;
  }

  ttsEnabledInput.onchange = () => {
    voicePrefs.enabled = ttsEnabledInput.checked;
    if (!voicePrefs.enabled && "speechSynthesis" in window) window.speechSynthesis.cancel();
    saveVoicePrefs(true);
  };
  voiceSelect.onchange = () => {
    voicePrefs.voiceURI = voiceSelect.value;
    saveVoicePrefs(true);
  };
  speechRateSelect.onchange = () => {
    voicePrefs.rate = Number(speechRateSelect.value) || 1;
    saveVoicePrefs(true);
  };
  testVoiceBtn.onclick = () => {
    if (!("speechSynthesis" in window)) {
      voiceStatusMsg.textContent = "Browser ini belum mendukung pembacaan suara.";
      return;
    }
    voiceStatusMsg.textContent = \`Sedang mencoba suara Luna (\${voicePrefs.rate}x)...\`;
    speakLuna("Halo, aku Luna. Begini suara dan kecepatan bicaraku sekarang, nyaman didengar kan?");
  };

  const confidenceMeter = document.getElementById("confidenceMeter");
  const confidenceFill = document.getElementById("confidenceFill");
  const confidenceText = document.getElementById("confidenceText");
  let confidenceHideTimer = null;

  function updateConfidenceScore(score, options = {}) {
    if (confidenceHideTimer) {
      clearTimeout(confidenceHideTimer);
      confidenceHideTimer = null;
    }
    if (score === null || score === undefined) {
      if (options.pending) {
        confidenceMeter.className = "conf-meter visible pending";
        confidenceFill.style.transform = "scaleX(0)";
        confidenceText.textContent = "menangkap suara...";
      } else {
        confidenceMeter.className = "conf-meter";
        confidenceFill.style.transform = "scaleX(0)";
        confidenceText.textContent = "";
      }
      return;
    }
    const clamped = Math.max(0, Math.min(1, Number(score) || 0));
    const pct = Math.round(clamped * 100);
    let tier = "low";
    let label = "Agak samar";
    if (pct >= 80) {
      tier = "high";
      label = "Sangat jelas";
    } else if (pct >= 55) {
      tier = "medium";
      label = "Cukup jelas";
    }
    confidenceMeter.className = \`conf-meter visible \${tier}\`;
    confidenceFill.style.transform = \`scaleX(\${clamped})\`;
    confidenceText.textContent = \`\${pct}% · \${label}\`;
    if (options.autoHideMs) {
      confidenceHideTimer = setTimeout(() => updateConfidenceScore(null), options.autoHideMs);
    }
  }

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  function setListeningState(isListening) {
    moon.classList.toggle("listening", isListening);
    pttBtn.classList.toggle("active", isListening);
    pttBtn.classList.toggle("listening", isListening);
    pttBtn.setAttribute("aria-pressed", String(isListening));
    voiceState.textContent = isListening ? "Mendengarkan..." : "Siap";
    if (isListening) {
      updateConfidenceScore(null, { pending: true });
    } else if (confidenceMeter.classList.contains("pending")) {
      updateConfidenceScore(null);
    }
  }

  if (SpeechRec) {
    const rec = new SpeechRec();
    rec.lang = "id-ID";
    rec.interimResults = true;
    rec.onstart = () => setListeningState(true);
    rec.onend = () => setListeningState(false);
    rec.onerror = () => {
      setListeningState(false);
      updateConfidenceScore(null);
    };
    rec.onresult = (e) => {
      let transcript = "";
      let latestConfidence = 0;
      let isFinal = false;
      for (let i = 0; i < e.results.length; i++) {
        const alt = e.results[i][0];
        transcript += alt.transcript;
        if (typeof alt.confidence === "number" && alt.confidence > 0) {
          latestConfidence = alt.confidence;
        }
        if (e.results[i].isFinal) isFinal = true;
      }
      input.value = transcript.trim();
      input.focus();
      if (latestConfidence > 0) {
        updateConfidenceScore(latestConfidence, { autoHideMs: isFinal ? 6000 : 0 });
      }
    };
    pttBtn.onclick = () => {
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      rec.start();
    };
  } else {
    pttBtn.disabled = true;
    pttBtn.title = "Gunakan kolom ketik ya, browser ini belum mendukung input suara.";
  }

  updateNetworkUI(navigator.onLine);
  checkAuth();
</script>
</body>
</html>
`;

const MANIFEST_JSON_FALLBACK = JSON.stringify(
  {
    name: "Luna",
    short_name: "Luna",
    start_url: "/",
    display: "standalone",
    background_color: "#0f172a",
    theme_color: "#0f172a"
  },
  null,
  2
);

function readPublicFile(filename: string, fallback: string): string {
  try {
    const fullPath = path.join(process.cwd(), "public", filename);
    if (fs.existsSync(fullPath)) {
      return fs.readFileSync(fullPath, "utf-8");
    }
  } catch {
    // Fallback to bundled content in serverless environments without public/ on disk.
  }
  return fallback;
}

export function getIndexHtml(): string {
  return readPublicFile("index.html", INDEX_HTML_FALLBACK);
}

export function getManifestJson(): string {
  return readPublicFile("manifest.json", MANIFEST_JSON_FALLBACK);
}
