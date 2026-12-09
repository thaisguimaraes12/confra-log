// Função do Vercel: grava respostas e recados em arquivos JSON de um repositório PRIVADO do GitHub.
// Variáveis de ambiente (Vercel > Settings > Environment Variables):
//   GH_TOKEN     token do GitHub com permissão Contents: Read and write, só no repositório de dados
//   GH_REPO      usuario/nome-do-repositorio-de-dados  (ex.: thais/confra-pp-dados)
//   ADMIN_SENHA  senha da Área do organizador
const API = "https://api.github.com";
const RESPOSTAS = "respostas.json";
const RECADOS = "recados.json";
// Prazo: até 13/12/2026 23:59 (horário de Brasília) = 14/12 02:59:59 UTC
const PRAZO = Date.UTC(2026, 11, 17, 3, 0, 0);

const hdr = () => ({
  Authorization: "Bearer " + process.env.GH_TOKEN,
  Accept: "application/vnd.github+json",
  "User-Agent": "confra-pp",
  "X-GitHub-Api-Version": "2022-11-28",
});

async function ler(path) {
  const r = await fetch(`${API}/repos/${process.env.GH_REPO}/contents/${path}`, { headers: hdr() });
  if (r.status === 404) return { lista: [], sha: undefined };
  if (!r.ok) throw new Error("GitHub " + r.status);
  const j = await r.json();
  const txt = Buffer.from(j.content, "base64").toString("utf8");
  return { lista: txt.trim() ? JSON.parse(txt) : [], sha: j.sha };
}

async function gravar(path, lista, sha, msg) {
  return fetch(`${API}/repos/${process.env.GH_REPO}/contents/${path}`, {
    method: "PUT",
    headers: { ...hdr(), "Content-Type": "application/json" },
    body: JSON.stringify({
      message: msg,
      content: Buffer.from(JSON.stringify(lista, null, 1)).toString("base64"),
      sha,
    }),
  });
}

// lê, altera e grava; se duas pessoas gravarem ao mesmo tempo, tenta de novo
async function alterar(path, fn, msg) {
  for (let i = 0; i < 6; i++) {
    const { lista, sha } = await ler(path);
    const nova = fn(lista);
    const r = await gravar(path, nova, sha, msg);
    if (r.ok) return;
    if (r.status !== 409 && r.status !== 422) throw new Error("GitHub " + r.status);
    await new Promise((s) => setTimeout(s, 300 + Math.random() * 600));
  }
  throw new Error("Muitos envios ao mesmo tempo. Tente novamente.");
}

const limpa = (s, n) => String(s ?? "").trim().replace(/\s+/g, " ").slice(0, n);
const chave = (nome) => nome.toLowerCase();
const novoId = () => Date.now() + "" + Math.floor(Math.random() * 1000);

async function senhaOk(b, res) {
  if (b.senha && b.senha === process.env.ADMIN_SENHA) return true;
  await new Promise((s) => setTimeout(s, 800));
  res.status(401).json({ erro: "senha incorreta" });
  return false;
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ erro: "Método não permitido" });
  if (!process.env.GH_TOKEN || !process.env.GH_REPO || !process.env.ADMIN_SENHA)
    return res.status(500).json({ erro: "Servidor não configurado (variáveis do Vercel)." });

  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
  b = b || {};

  try {
    // ---------- presença ----------
    if (b.acao === "confirmar") {
      if (Date.now() >= PRAZO) return res.status(403).json({ erro: "Prazo de confirmação encerrado." });
      const nome = limpa(b.nome, 120);
      const presenca = b.presenca === "Sim" ? "Sim" : b.presenca === "Não" ? "Não" : null;
      if (nome.length < 3 || !presenca) return res.status(400).json({ erro: "Dados inválidos." });
      const acomp = presenca === "Sim" && b.acomp === "Sim" ? "Sim" : "Não";
      const obs = String(b.obs ?? "").trim().slice(0, 500) || null;
      const agora = new Date().toISOString();
      await alterar(RESPOSTAS, (lista) => {
        const i = lista.findIndex((d) => chave(d.nome) === chave(nome));
        if (i >= 0) lista[i] = { ...lista[i], nome, presenca, acompanhante: acomp, obs, atualizado_em: agora };
        else lista.push({ id: novoId(), nome, presenca, acompanhante: acomp, obs, criado_em: agora, atualizado_em: agora });
        return lista;
      }, "Resposta: " + nome);
      return res.status(200).json({ ok: true });
    }

    // contador público: só números, sem nomes
    if (b.acao === "contagem") {
      const { lista } = await ler(RESPOSTAS);
      const sim = lista.filter((d) => d.presenca === "Sim");
      return res.status(200).json({
        confirmados: sim.length,
        pessoas: sim.length + sim.filter((d) => d.acompanhante === "Sim").length,
      });
    }

    // ---------- mural de recados ----------
    if (b.acao === "recados") {
      const { lista } = await ler(RECADOS);
      return res.status(200).json(lista.slice().reverse().slice(0, 100));
    }
    if (b.acao === "recado_add") {
      const nome = limpa(b.nome, 60), texto = limpa(b.texto, 200);
      if (nome.length < 2 || texto.length < 2) return res.status(400).json({ erro: "Preencha nome e recado." });
      let cheio = false;
      await alterar(RECADOS, (lista) => {
        if (lista.length >= 300) { cheio = true; return lista; }
        const ult = lista[lista.length - 1];
        if (ult && ult.nome === nome && ult.texto === texto) return lista; // evita duplicar por duplo clique
        lista.push({ id: novoId(), nome, texto, criado_em: new Date().toISOString() });
        return lista;
      }, "Recado: " + nome);
      if (cheio) return res.status(400).json({ erro: "Mural cheio." });
      return res.status(200).json({ ok: true });
    }

    // ---------- organizador (exige senha) ----------
    if (b.acao === "listar") {
      if (!(await senhaOk(b, res))) return;
      const { lista } = await ler(RESPOSTAS);
      return res.status(200).json(lista);
    }
    if (b.acao === "excluir") {
      if (!(await senhaOk(b, res))) return;
      await alterar(RESPOSTAS, (l) => l.filter((d) => String(d.id) !== String(b.id)), "Exclui resposta");
      return res.status(200).json({ ok: true });
    }
    if (b.acao === "recado_excluir") {
      if (!(await senhaOk(b, res))) return;
      await alterar(RECADOS, (l) => l.filter((d) => String(d.id) !== String(b.id)), "Exclui recado");
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ erro: "Ação inválida." });
  } catch (e) {
    return res.status(500).json({ erro: e.message || "Erro no servidor." });
  }
};
