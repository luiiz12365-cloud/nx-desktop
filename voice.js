// Chat de voz da transmissão: WebRTC só de áudio (uma conexão por pessoa que fala).
// O vídeo da live continua separado e não é tocado por este arquivo.
import { h, icon, mount, toast } from './dom.js';
import { play as playSound } from './sounds.js';
import { pushPref } from './prefs.js';

const store = {
  get(k, d) { try { return localStorage.getItem(k) || d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} }
};
const KEYS = { IntlBackslash: '\\', Backslash: '\\', Space: 'Espaço', Backquote: '`', Minus: '-', Equal: '=', Semicolon: ';', Comma: ',', Period: '.', Slash: '/', ControlLeft: 'Ctrl', ControlRight: 'Ctrl', ShiftLeft: 'Shift', ShiftRight: 'Shift', AltLeft: 'Alt', AltRight: 'Alt', CapsLock: 'Caps' };
export const keyLabel = c => KEYS[c] || c.replace(/^Key|^Digit|^Numpad/, '').replace(/^Arrow/, 'Seta ');
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

// preferências de voz (ficam na conta; mic e saída só no aparelho); as configurações e a live leem/gravam as mesmas chaves
const PK = { mode: 'nx.voice.mode', key: 'nx.voice.key', keyname: 'nx.voice.keyname', indev: 'nx.voice.indev', outdev: 'nx.voice.outdev', invol: 'nx.voice.invol', outvol: 'nx.voice.outvol' };
export const voicePrefs = {
  mode: () => store.get(PK.mode, 'open'),
  key: () => store.get(PK.key, 'KeyV'),
  keyName: () => store.get(PK.keyname, ''),
  keyText() { return this.keyName() || keyLabel(this.key()); },
  inDev: () => store.get(PK.indev, ''),
  outDev: () => store.get(PK.outdev, ''),
  inVol: () => num(store.get(PK.invol, 100), 0, 200, 100),      // 0–200% (acima de 100 amplifica)
  outVol: () => num(store.get(PK.outvol, 100), 0, 100, 100),
  save(name, value) { store.set(PK[name], String(value)); if (['mode', 'key', 'keyname', 'invol', 'outvol'].includes(name)) pushPref(name, String(value)); }   // mic e saída ficam só no aparelho
};
// espera a próxima tecla apertada (Esc cancela)
export function captureKey() {
  return new Promise(res => {
    const f = e => {
      e.preventDefault(); e.stopPropagation(); removeEventListener('keydown', f, true);
      res(e.code === 'Escape' ? null : { code: e.code, name: e.key && e.key.length === 1 ? e.key.toUpperCase() : '' });
    };
    addEventListener('keydown', f, true);
  });
}

// App de computador: a tecla do "apertar pra falar" funciona também fora da janela do NX+.
// Pode haver duas conexões de voz (minha live + a que assisto), por isso a lista.
const vozes = new Set();
let teclaGlobal = null, globalOk = false, ouvindoGlobal = false;
const desktop = () => window.nxDesktop && window.nxDesktop.pttTecla ? window.nxDesktop : null;
function syncGlobal() {
  const d = desktop(); if (!d) return;   // navegador ou app antigo: segue como antes
  if (!ouvindoGlobal) { ouvindoGlobal = true; d.aoPtt(on => vozes.forEach(v => v.pttFora(on))); }
  const v = [...vozes].find(x => x.armed && x.mode === 'ptt'), k = v ? v.key : null;
  if (k === teclaGlobal) return;
  teclaGlobal = k; globalOk = false;
  d.pttTecla(k).then(ok => {
    if (teclaGlobal !== k) return;
    globalOk = !!k && !!ok;
    if (k && !ok) toast('O push to talk só vai funcionar com o NX+ em foco.', 'err');
  }).catch(() => {});
}

export class Voice {
  constructor(session, getIce) {
    Object.assign(this, {
      s: session, ice: getIce, out: new Map(), inn: new Map(), audios: new Map(), meters: new Map(),
      loud: new Map(), stream: null, track: null, armed: false, muted: false, down: false, fm: false, pre: false, enabling: null, speaking: new Set(),
      mode: voicePrefs.mode(), key: voicePrefs.key(), keyName: voicePrefs.keyName()
    });
    this.kd = e => {
      if (e.code !== this.key || e.repeat || this.mode !== 'ptt' || !this.armed || /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
      e.preventDefault(); this.ptt(true);
      desktop()?.pttAprender(e.code);
    };
    this.ku = e => { if (e.code === this.key) this.ptt(false); };
    this.bl = () => { if (!globalOk) this.ptt(false); };   // com o atalho global, sair da janela não solta a tecla
    addEventListener('keydown', this.kd); addEventListener('keyup', this.ku); addEventListener('blur', this.bl);
    vozes.add(this);
  }

  // tecla apertada/solta, vinda do app de computador
  pttFora(on) {
    if (!on) return this.ptt(false);
    if (!this.armed || this.mode !== 'ptt') return;
    if (document.hasFocus() && /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;   // digitando no chat
    this.ptt(true);
  }

  // ---------- sons (respeitam os interruptores em Configurações > Notificações) ----------
  sound(kind) {
    const k = { on: 'micOn', unmute: 'micOn', off: 'micOff', mute: 'micOff', down: 'ptt', up: 'pttUp' }[kind];
    if (k) playSound(k);
  }

  // ---------- volume de cada pessoa (só pra quem ouve; fica salvo no navegador) ----------
  getVol(uid) { const n = Number(store.get('nx.voice.vol.' + uid, 100)); return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 100; }
  setVol(uid, n) {
    store.set('nx.voice.vol.' + uid, String(n));
    for (const [sid, a] of this.audios) if (this.s.peerUser.get(sid) === uid) a.volume = this.level(uid);
  }
  level(uid) { return (this.getVol(uid) / 100) * (voicePrefs.outVol() / 100); }
  sink(a) {
    const d = voicePrefs.outDev();
    if (!a.setSinkId || (!d && !a._sink)) return;
    a._sink = d; a.setSinkId(d || '').catch(() => { a._sink = ''; });
  }
  // volume geral / dispositivo de saída mudaram nas configurações
  applyOut() { for (const [sid, a] of this.audios) { a.volume = this.level(this.s.peerUser.get(sid)); this.sink(a); } }

  // ---------- regras de mute do ADM ----------
  isOff(uid) {
    const c = this.s.voiceCfg || {}, me = this.s.me;
    const role = uid === me.id ? me.role : (this.s.participants.find(x => x.id === uid) || {}).role;
    if (role === 'ADM') return false;
    const v = c.users && c.users[uid];
    return v !== undefined ? !!v : !!c.all;
  }
  adminMute(uid, muted) { this.s.socket.emit('mod:voiceMute', { userId: uid, muted }); }
  adminMuteAll(muted) { this.s.socket.emit('mod:voiceMuteAll', { muted }); }

  // ---------- meu microfone ----------
  // Única regra que decide se o microfone está falando agora. Tudo (trilha local e envio
  // aos ouvintes) segue ela: mutado = nada sai, em hipótese nenhuma.
  live() {
    return !!(this.armed && this.track && !this.muted && !this.isOff(this.s.me.id) &&
      (this.mode === 'open' || this.fm || this.down));
  }
  // liga/desliga o envio do microfone em uma conexão (sem renegociar). Sem trilha = sem áudio.
  gate(pc, on) {
    const snd = pc._snd, want = on && this.track ? this.track : null;
    if (!snd || pc._cur === want) return;
    pc._cur = want;
    snd.replaceTrack(want).catch(() => { pc._cur = undefined; });
  }
  // abre as conexões de voz antes de alguém falar (só o streamer): o "apertar pra falar" já
  // encontra tudo pronto, em vez de esperar a conexão ser criada na primeira vez.
  warm() {
    this.pre = true;
    for (const sid of this.s.peerUser.keys()) if (!this.out.has(sid)) this.call(sid).catch(() => {});
  }
  // trilha que sai para a live: o microfone direto, ou passando por um ganho quando o volume de entrada != 100%
  process(stream) {
    const raw = stream.getAudioTracks()[0], g = voicePrefs.inVol();
    this.proc = null;
    if (g === 100) return raw;
    try {
      const c = this.ctx || (this.ctx = new (window.AudioContext || window.webkitAudioContext)());
      c.resume().catch(() => {});
      const src = c.createMediaStreamSource(stream), gain = c.createGain(), dst = c.createMediaStreamDestination();
      gain.gain.value = g / 100; src.connect(gain); gain.connect(dst);
      this.proc = { src, gain, dst };
      return dst.stream.getAudioTracks()[0] || raw;
    } catch { return raw; }
  }
  setInVol(n) {
    voicePrefs.save('invol', n);
    if (!this.armed) return;
    if (this.proc) this.proc.gain.gain.value = n / 100;
    else if (n !== 100) this.restart();
  }
  // reabre o microfone (trocou de dispositivo): mantém mutado/aberto como estava, sem tocar som
  async restart() {
    if (!this.armed || this.enabling) return;
    const m = this.muted;
    this.disable(true);
    try { await this.enable(m, true); } catch (e) { toast(e.message, 'err'); }
  }
  enable(muted = false, silent = false) {
    if (this.armed) return Promise.resolve();
    if (this.enabling) return this.enabling;   // dois toques seguidos não abrem dois microfones
    const run = (async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Seu navegador não permite usar o microfone aqui (precisa de HTTPS).');
      let stream;
      const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, dev = voicePrefs.inDev();
      const gum = a => navigator.mediaDevices.getUserMedia({ audio: a });
      try {
        try { stream = await gum(dev ? { ...base, deviceId: { exact: dev } } : base); }
        catch (e) { if (dev && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) stream = await gum(base); else throw e; }   // dispositivo sumiu: usa o padrão
      } catch (e) { throw new Error(e.name === 'NotAllowedError' ? 'Permissão do microfone negada.' : 'Não consegui acessar o microfone.'); }
      this.stream = stream; this.track = this.process(stream);
      this.track.enabled = false;               // nada sai antes de a regra live() decidir
      this.armed = true; this.muted = !!muted && this.mode === 'open'; this.down = false; this.fm = false;   // no apertar-pra-falar já nasce calado
      this.meter('self', stream);
      for (const sid of this.s.peerUser.keys()) if (!this.out.has(sid)) this.call(sid).catch(() => {});
      this.apply(); if (!silent && !muted) this.sound('on');   // aberto de verdade: toca o som de ativar
      this.s.emit('voice');
    })();
    this.enabling = run.finally(() => { this.enabling = null; });
    return this.enabling;
  }
  disable(quiet) {
    if (this.armed && !quiet) this.sound('off');
    this.armed = false; this.muted = false; this.down = false; this.fm = false;
    this.apply();                               // solta a trilha de todas as conexões
    if (quiet || !this.pre) for (const sid of [...this.out.keys()]) this.drop('out', sid);
    if (this.proc) { try { this.proc.src.disconnect(); this.proc.gain.disconnect(); this.proc.dst.stream.getTracks().forEach(t => t.stop()); } catch {} this.proc = null; }
    if (this.stream) this.stream.getTracks().forEach(t => t.stop());
    this.stream = this.track = null;
    this.meters.delete('self'); this.loud.delete(this.s.me.id); this.tick();
    this.s.emit('voice');
  }
  apply() {
    const on = this.live();
    if (this.track) this.track.enabled = on;
    for (const pc of this.out.values()) this.gate(pc, on);
    syncGlobal();
  }
  toggleMute() { this.muted = !this.muted; if (this.muted) this.fm = false; this.apply(); this.sound(this.muted ? 'mute' : 'unmute'); this.s.emit('voice'); }
  setMode(m) { this.mode = m; this.down = false; this.fm = false; store.set('nx.voice.mode', m); this.apply(); this.s.emit('voice'); }
  // botão do menu flutuante do app: abre/fecha sem mexer no modo escolhido no card
  setFloating(on) {
    this.fm = !!on; this.down = false;
    if (on) this.muted = false; else if (this.mode === 'open') this.muted = true;
    this.apply(); this.s.emit('voice');
  }
  ptt(on) {
    if (this.down === on) return;
    // decide ANTES de mudar o estado: ao soltar a tecla o microfone já deixa de estar "falando", então checar live() depois nunca tocava o som de soltar
    const pode = !!(this.armed && this.track && !this.muted && !this.isOff(this.s.me.id));
    this.down = on; this.apply();
    if (pode) this.sound(on ? 'down' : 'up');
    this.s.emit('ptt', on);
  }
  setKey(code, name = '') {
    this.key = code; this.keyName = name;
    voicePrefs.save('key', code); voicePrefs.save('keyname', name);
    syncGlobal();
    this.s.emit('voice');
  }
  async rebind() { const k = await captureKey(); if (k) this.setKey(k.code, k.name); }

  // ---------- conexões ----------
  send(to, role, data) { this.s.socket.emit('rtc:signal', { to, kind: 'voice', role, data }); }
  mk(role, sid) {
    this.drop(role, sid);
    const map = role === 'out' ? this.out : this.inn;
    const pc = new RTCPeerConnection(this.ice()); pc._q = [];
    map.set(sid, pc);
    pc.onicecandidate = e => { if (e.candidate) this.send(sid, role, { candidate: e.candidate.toJSON(), cid: pc._cid }); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') clearTimeout(pc._wd);
      if (pc.connectionState !== 'failed') return;
      this.drop(role, sid, pc);
      if (role === 'out') setTimeout(() => { if ((this.armed || this.pre) && this.s.peerUser.has(sid)) this.call(sid).catch(() => {}); }, 1000);
    };
    if (role === 'in') pc.ontrack = e => this.play(sid, e.streams[0] || new MediaStream([e.track]));
    return pc;
  }
  drop(role, sid, only) {
    const map = role === 'out' ? this.out : this.inn, pc = map.get(sid);
    if (!pc || (only && pc !== only)) return;
    map.delete(sid); clearTimeout(pc._wd); try { pc.close(); } catch {}
    if (role === 'in') {
      const a = this.audios.get(sid); if (a) { a.srcObject = null; this.audios.delete(sid); }
      this.meters.delete(sid);
    }
  }
  // canal de áudio só de envio, criado SEM trilha: o microfone entra/sai depois com replaceTrack
  async call(sid, n = 0) {
    if (!this.armed && !this.pre) return;
    if (this.s.peerUser.get(sid) === this.s.me.id) return;
    const pc = this.mk('out', sid);
    pc._cid = Math.random().toString(36).slice(2, 10);
    pc._snd = pc.addTransceiver('audio', { direction: 'sendonly' }).sender; pc._cur = null;
    this.gate(pc, this.live());
    // se não conectar em 8s refaz (antes esperava ~30s até o navegador desistir)
    pc._wd = setTimeout(() => {
      if (this.out.get(sid) !== pc || pc.connectionState === 'connected') return;
      this.drop('out', sid, pc);
      if ((this.armed || this.pre) && this.s.peerUser.has(sid) && n < 5) this.call(sid, n + 1).catch(() => {});
    }, 8000);
    await pc.setLocalDescription(await pc.createOffer());
    this.send(sid, 'out', { type: 'offer', sdp: pc.localDescription.sdp, cid: pc._cid });
  }
  async flush(pc) { for (const c of pc._q.splice(0)) await pc.addIceCandidate(c).catch(() => {}); }
  async signal({ from, role, data }) {
    const stale = pc => data.cid && pc._cid && data.cid !== pc._cid;   // sobra de uma conexão antiga
    if (role === 'out') {                       // vem de quem fala: eu escuto
      let pc = this.inn.get(from);
      if (data.type === 'offer') {
        pc = this.mk('in', from); pc._cid = data.cid;
        await pc.setRemoteDescription({ type: 'offer', sdp: data.sdp }); await this.flush(pc);
        const ans = await pc.createAnswer();
        if (this.inn.get(from) !== pc) return;
        await pc.setLocalDescription(ans);
        this.send(from, 'in', { type: 'answer', sdp: pc.localDescription.sdp, cid: data.cid });
      } else if (pc && data.candidate && !stale(pc)) pc.remoteDescription ? await pc.addIceCandidate(data.candidate).catch(() => {}) : pc._q.push(data.candidate);
    } else {                                    // resposta de quem escuta: eu falo
      const pc = this.out.get(from); if (!pc || stale(pc)) return;
      if (data.type === 'answer') {
        if (pc.signalingState === 'have-local-offer') { await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp }); await this.flush(pc); }
      } else if (data.candidate) pc.remoteDescription ? await pc.addIceCandidate(data.candidate).catch(() => {}) : pc._q.push(data.candidate);
    }
  }
  peerJoined(sid) { if (this.armed || this.pre) this.call(sid).catch(() => {}); }
  peerLeft(sid) { this.drop('out', sid); this.drop('in', sid); }

  // ---------- áudio que chega ----------
  play(sid, stream) {
    const who = this.s.peerUser.get(sid);
    if (who) for (const o of [...this.inn.keys()]) if (o !== sid && this.s.peerUser.get(o) === who) this.drop('in', o);
    let a = this.audios.get(sid);
    if (!a) { a = new Audio(); a.autoplay = true; this.audios.set(sid, a); }
    a.srcObject = stream;
    a.muted = this.isOff(this.s.peerUser.get(sid));
    a.volume = this.level(this.s.peerUser.get(sid)); this.sink(a);
    a.play().catch(() => addEventListener('click', () => a.play().catch(() => {}), { once: true }));
    this.meter(sid, stream);
  }
  refresh() {
    for (const [sid, a] of this.audios) a.muted = this.isOff(this.s.peerUser.get(sid));
    this.s.emit('voice');
  }

  // ---------- quem está falando ----------
  meter(key, stream) {
    try {
      const c = this.ctx || (this.ctx = new (window.AudioContext || window.webkitAudioContext)());
      c.resume().catch(() => {});
      const an = c.createAnalyser(); an.fftSize = 512;
      c.createMediaStreamSource(stream).connect(an);
      this.meters.set(key, { an, buf: new Uint8Array(an.fftSize) });
      if (!this.timer) this.timer = setInterval(() => this.tick(), 100);
    } catch {}
  }
  tick() {
    const now = new Set(), at = Date.now();
    for (const [k, m] of this.meters) {
      m.an.getByteTimeDomainData(m.buf);
      let max = 0; for (const x of m.buf) max = Math.max(max, Math.abs(x - 128));
      const self = k === 'self', uid = self ? this.s.me.id : this.s.peerUser.get(k);
      const live = self ? this.live() : !!this.audios.get(k) && !this.audios.get(k).muted;
      if (!uid) continue;
      // apertar pra falar: enquanto a tecla está segurada conta como "falando", mesmo nas pausas da voz
      if (live && (max > 5 || (self && this.mode === 'ptt' && this.down))) this.loud.set(uid, at);
      else if (self && !live) this.loud.delete(uid);
    }
    for (const [u, last] of this.loud) { if (at - last < 600) now.add(u); else this.loud.delete(u); }
    for (const u of [...this.speaking]) if (!now.has(u)) { this.speaking.delete(u); this.s.emit('speaking', { uid: u, on: false }); }
    for (const u of now) if (!this.speaking.has(u)) { this.speaking.add(u); this.s.emit('speaking', { uid: u, on: true }); }
  }

  // texto de diagnóstico (toque em "Voz" no card para ver)
  diag() {
    const snd = [...this.out.values()].map(pc => (pc.connectionState || '?').slice(0, 4) + ':' + (pc._cur ? 'LIVE' : 'mudo'));
    return `ligado=${this.armed} falando=${this.live()} mutado=${this.muted} modo=${this.mode} menu=${this.fm} trilha=${this.track ? (this.track.enabled ? 'on' : 'off') : '-'}\n` +
      `enviando[${snd.join(' ')}] ouvindo=${this.inn.size} audios=${this.audios.size} pessoas=${this.s.peerUser.size}`;
  }

  close() {
    this.pre = false;
    this.disable(true);
    vozes.delete(this); syncGlobal();
    for (const sid of [...this.inn.keys()]) this.drop('in', sid);
    clearInterval(this.timer); this.timer = null;
    removeEventListener('keydown', this.kd); removeEventListener('keyup', this.ku); removeEventListener('blur', this.bl);
    if (this.ctx) this.ctx.close().catch(() => {});
  }
}

// ---------- controle de microfone na tela da transmissão ----------
// Só o ícone do microfone (toque liga, toque de novo desliga). No modo "apertar pra falar"
// aparece ao lado a tecla que precisa ser segurada (no celular, é só segurar o botão).
// Modo, tecla, dispositivo e volume ficam em Configurações > Voz.
export function micControl(s) {
  const v = s.voice, el = h('div.micbar');
  let btn = null, keyEl = null;
  const act = async fn => { try { await fn(); } catch (e) { toast(e.message, 'err'); } };
  const silenced = () => v.armed && v.isOff(s.me.id);
  const talking = () => v.live() && (v.speaking.has(s.me.id) || v.down);
  const keyText = () => v.keyName || keyLabel(v.key);

  function render() {
    const on = v.armed;
    btn = h('button.mic-btn' + (on ? '.on' : '') + (silenced() ? '.bad' : ''), {
      type: 'button', 'aria-pressed': on ? 'true' : 'false', 'aria-label': on ? 'Desligar microfone' : 'Ligar microfone',
      title: on ? 'Desligar microfone' : 'Ligar microfone', onclick: () => act(() => on ? v.disable() : v.enable())
    }, icon(on ? 'mic' : 'mic-off'));
    keyEl = v.mode === 'ptt' ? h('div.mic-key' + (on ? '' : '.off') + (v.down ? '.on' : ''), {
      title: on ? `Segure ${keyText()} para falar` : 'Ligue o microfone para falar',
      onpointerdown: e => { if (!v.armed) return; e.preventDefault(); try { keyEl.setPointerCapture(e.pointerId); } catch {} v.ptt(true); },
      onpointerup: () => v.ptt(false), onpointercancel: () => v.ptt(false), onlostpointercapture: () => v.ptt(false)
    }, icon('kbd'), h('b', keyText()), h('span', 'segure')) : null;
    mount(el, btn, keyEl, silenced() && h('span.mic-note', 'Silenciado pelo ADM'));
    paint();
  }
  function paint() { if (btn) btn.classList.toggle('speaking', talking()); }
  render();
  const un = s.on((t, d) => {
    if (t === 'voice' || t === 'update') render();
    else if (t === 'ptt') { keyEl && keyEl.classList.toggle('on', d); paint(); }
    else if (t === 'speaking' && d.uid === s.me.id) paint();
  });
  return { el, destroy() { un(); } };
}
