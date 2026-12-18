const test = require('node:test');
const assert = require('node:assert/strict');
const { criarPresenca, montar, validar } = require('../discord-presence');

const esperar = ms => new Promise(r => setTimeout(r, ms));

function falso({ falhaAte = 0 } = {}) {
  const reg = { tentativas: 0, atividades: [], limpou: 0, destruiu: 0, instancias: [] };
  class Cliente {
    constructor(o) { this.o = o; this.ouvintes = {}; reg.instancias.push(this); }
    on(n, f) { this.ouvintes[n] = f; }
    async login() { reg.tentativas++; if (reg.tentativas <= falhaAte) throw new Error('Could not connect'); this.user = { setActivity: async a => { reg.atividades.push(a); }, clearActivity: async () => { reg.limpou++; } }; }
    async destroy() { reg.destruiu++; }
  }
  return { Cliente, reg };
}
const rapido = { tentarMs: 10, minEnvioMs: 0, loginMs: 200 };

test('montar: sem live mostra "Usando o NX+" com a logo', () => {
  const a = montar(null, 1000);
  assert.equal(a.details, 'Usando o NX+');
  assert.equal(a.largeImageKey, 'nx_logo');
  assert.equal(a.state, undefined);
});

test('montar: live mostra título, espectadores e tempo no ar', () => {
  const a = montar({ titulo: 'Roblox com a galera', espectadores: 3, desde: 5000 }, 1000);
  assert.equal(a.details, 'Transmitindo ao vivo no NX+');
  assert.equal(a.state, 'Roblox com a galera · 3 espectadores');
  assert.equal(a.startTimestamp.getTime(), 5000);
  assert.equal(a.type, 3);               // Assistindo (TV)
  assert.equal(a.statusDisplayType, 2);  // lista de membros mostra o details
  assert.equal(montar(null, 1).type, 3);          // fora da live também é "Assistindo"
  assert.equal(montar(null, 1).statusDisplayType, 2);
  assert.equal(montar({ titulo: '', espectadores: 1, desde: null }, 1000).state, '1 espectador');
  assert.equal(montar({ titulo: 'A', espectadores: null, desde: null }, 1000).state, undefined);   // 1 letra: o Discord recusaria
  assert.ok(montar({ titulo: 'x'.repeat(500), espectadores: 2, desde: null }, 1).state.length <= 128);
});

test('validar: só aceita o formato esperado', () => {
  assert.equal(validar(null), null);
  assert.equal(validar({ aoVivo: false }), null);
  assert.equal(validar('x'), null);
  assert.deepEqual(validar({ aoVivo: true, titulo: 'T', espectadores: 2.9, desde: 10 }), { titulo: 'T', espectadores: 2, desde: 10 });
  assert.deepEqual(validar({ aoVivo: true, titulo: 5, espectadores: -1, desde: 'a' }), { titulo: '', espectadores: null, desde: null });
  assert.equal(validar({ aoVivo: true, desde: Date.now() + 1e9 }).desde, null);
});

test('abrir, transmitir, encerrar e fechar o NX+', async () => {
  const { Cliente, reg } = falso();
  const p = criarPresenca({ Client: Cliente, ...rapido });
  p.iniciar(); await esperar(20);
  assert.equal(reg.atividades.at(-1).details, 'Usando o NX+');
  p.atualizar({ aoVivo: true, titulo: 'Minha live', espectadores: 0, desde: Date.now() }); await esperar(20);
  assert.equal(reg.atividades.at(-1).details, 'Transmitindo ao vivo no NX+');
  assert.equal(reg.atividades.at(-1).state, 'Minha live · 0 espectadores');
  p.atualizar({ aoVivo: true, titulo: 'Minha live', espectadores: 4, desde: Date.now() }); await esperar(20);
  assert.equal(reg.atividades.at(-1).state, 'Minha live · 4 espectadores');
  p.atualizar(null); await esperar(20);
  assert.equal(reg.atividades.at(-1).details, 'Usando o NX+');
  await p.parar();
  assert.equal(reg.limpou, 1); assert.equal(reg.destruiu, 1);
});

test('mesma atividade não é reenviada', async () => {
  const { Cliente, reg } = falso();
  const p = criarPresenca({ Client: Cliente, ...rapido });
  p.iniciar(); await esperar(20);
  const n = reg.atividades.length;
  p.atualizar(null); p.atualizar(undefined); await esperar(20);
  assert.equal(reg.atividades.length, n);
  await p.parar();
});

test('Discord fechado: não quebra, tenta de novo e mostra a live que já estava no ar', async () => {
  const { Cliente, reg } = falso({ falhaAte: 3 });
  const logs = [];
  const p = criarPresenca({ Client: Cliente, registrar: t => logs.push(t), ...rapido });
  p.iniciar();
  p.atualizar({ aoVivo: true, titulo: 'Live antes do Discord', espectadores: 1, desde: Date.now() });   // chega antes de conectar
  await esperar(120);
  assert.ok(reg.tentativas >= 4);
  assert.equal(reg.atividades.at(-1).state, 'Live antes do Discord · 1 espectador');
  assert.equal(logs.filter(l => l.includes('sem conexão')).length, 1);   // erro repetido não enche o log
  await p.parar();
});

test('Discord fechou no meio: reconecta sozinho', async () => {
  const { Cliente, reg } = falso();
  const p = criarPresenca({ Client: Cliente, ...rapido });
  p.iniciar(); await esperar(20);
  reg.instancias[0].ouvintes.disconnected(); await esperar(60);
  assert.equal(reg.instancias.length, 2);
  assert.equal(reg.atividades.at(-1).details, 'Usando o NX+');
  await p.parar();
});

test('sem a biblioteca ou com erro ao enviar, o NX+ segue normal', async () => {
  const p = criarPresenca({ Client: null, registrar: () => {}, ...rapido });
  p.iniciar(); p.atualizar({ aoVivo: true, titulo: 'x' }); await p.parar();
  const f = falso();
  class Quebrado extends f.Cliente { async login() { await super.login(); this.user.setActivity = async () => { throw new Error('boom'); }; } }
  const q = criarPresenca({ Client: Quebrado, ...rapido });
  q.iniciar(); await esperar(20); q.atualizar(null); await q.parar();
});

test('parar() antes de conectar não deixa nada ligado', async () => {
  const { Cliente, reg } = falso({ falhaAte: 99 });
  const p = criarPresenca({ Client: Cliente, ...rapido });
  p.iniciar(); await esperar(15); await p.parar();
  const n = reg.tentativas; await esperar(60);
  assert.equal(reg.tentativas, n);
});
