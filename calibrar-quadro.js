// Descobre ONDE o quadro capturado de uma janela está na tela, comparando a imagem da janela (o que vai para a transmissão)
// com a imagem do monitor. Assim o app não precisa "adivinhar" se o vídeo inclui a barra de título, as bordas invisíveis etc.:
// a posição vem da própria imagem. Sem Electron aqui dentro: recebe imagens BGRA já lidas (fácil de testar).
//
//   tela:   { w, h, data, origemX, origemY, fisW, fisH }   imagem do monitor; origem/tamanho FÍSICO dele na área de trabalho virtual
//   janela: { w, h, data }                                  imagem capturada da janela
//   candidatos: [{ nome, x, y, w, h, raio }]                onde o quadro PODE estar (x,y,w,h em pixels reais) e quanto procurar ao redor
// Devolve { nome, x, y, w, h, score } do melhor encaixe, ou null se a imagem não permite concluir (janela lisa, escondida etc.).
const cinza = (img, n) => {
  const g = new Uint8Array(img.w * img.h), d = img.data;
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (d[j + 2] + 2 * d[j + 1] + d[j]) >> 2;   // BGRA -> cinza
  return g;
};

// pontos com bastante contraste (bordas, texto): são eles que dizem onde a imagem encaixa
function pontos(g, w, h, max = 500) {
  const lista = [], passo = Math.max(2, Math.floor(Math.sqrt(w * h / 3500)));
  for (let y = 3; y < h - 3; y += passo) for (let x = 3; x < w - 3; x += passo) {
    const v = g[y * w + x], c = Math.abs(g[y * w + x + 2] - g[y * w + x - 2]) + Math.abs(g[(y + 2) * w + x] - g[(y - 2) * w + x]);
    if (c >= 30) lista.push({ x, y, v, c });
  }
  lista.sort((a, b) => b.c - a.c);
  return lista.slice(0, max);
}

function acharRegiao({ tela, janela, candidatos, minimo = 0.6, tol = 16 }) {
  if (!tela || !janela || !candidatos || !candidatos.length) return null;
  const gj = cinza(janela), gt = cinza(tela), pts = pontos(gj, janela.w, janela.h);
  if (pts.length < 40) return null;
  const sx = tela.w / tela.fisW, sy = tela.h / tela.fisH, N = pts.length;
  const por = [];
  for (const c of candidatos) {
    const us = pts.map(p => p.x * c.w / janela.w), vs = pts.map(p => p.y * c.h / janela.h);
    const r = c.raio || 0;
    let melhor = { score: 0, dx: 0, dy: 0 };
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const ox = c.x + dx - tela.origemX, oy = c.y + dy - tela.origemY;
      let ok = 0, dentro = 0;
      for (let k = 0; k < N; k++) {
        const ix = Math.round((ox + us[k]) * sx), iy = Math.round((oy + vs[k]) * sy);
        if (ix < 0 || iy < 0 || ix >= tela.w || iy >= tela.h) continue;
        dentro++;
        if (Math.abs(gt[iy * tela.w + ix] - pts[k].v) <= tol) ok++;
      }
      if (dentro < N * 0.6) continue;
      const score = ok / N;
      // empate: fica com o mais perto do ponto de partida (o que o Windows informa), nunca com o primeiro que a busca achou
      if (score > melhor.score + 1e-9 || (Math.abs(score - melhor.score) <= 1e-9 && score > 0 && Math.abs(dx) + Math.abs(dy) < Math.abs(melhor.dx) + Math.abs(melhor.dy))) melhor = { score, dx, dy };
    }
    por.push({ nome: c.nome, x: c.x + melhor.dx, y: c.y + melhor.dy, w: c.w, h: c.h, score: melhor.score });
  }
  por.sort((a, b) => b.score - a.score);
  const topo = por[0];
  if (!topo || topo.score < minimo) return null;
  // se outro encaixe DIFERENTE quase empata, a imagem é ambígua (padrão repetido): não conclui
  const outro = por.find(p => p !== topo && (p.w !== topo.w || p.h !== topo.h || Math.abs(p.x - topo.x) > 2 || Math.abs(p.y - topo.y) > 2));
  if (outro && topo.score - outro.score < 0.05) return null;
  return topo;
}
module.exports = { acharRegiao };
