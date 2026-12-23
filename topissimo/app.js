// ============================================================
//  Scrabble Club — front statique + Supabase
// ============================================================

const $ = (sel) => document.querySelector(sel);
// Version en ligne (le ?v=NNN du script), affichée à stof en mode admin.
const APP_VERSION = (document.currentScript?.src.match(/[?&]v=(\d+)/) || [])[1] || "?";
const $$ = (sel) => [...document.querySelectorAll(sel)];

if (!window.SUPABASE_URL || !window.SUPABASE_ANON_KEY ||
    window.SUPABASE_URL.includes("xxxx")) {
  $("#configError").hidden = false;
  $("#configError").innerHTML =
    "<strong>Config manquante.</strong> Crée un fichier <code>config.js</code> à côté de <code>index.html</code> (voir <code>SETUP.md</code>).";
  throw new Error("Supabase config missing");
}

const sb = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);

// ============================================================
//  Service worker : SUPPRIMÉ (plus de fichier sw.js).
//  Le SW provoquait l'exécution de code périmé (« 1er coup faux ») et
//  n'apportait rien d'utile ici (app dépendante du réseau). La fraîcheur du
//  code est assurée par le versioning des URL (game.js?v=NNN, style.css?v=NNN).
//  Au chargement, on désinscrit directement tout SW résiduel (sans dépendre d'un
//  fichier kill-switch) et on vide les caches. Sur un client neuf : aucun SW.
// ============================================================
let _swReg = null;   // conservé pour compat ; toujours null désormais
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.getRegistrations()
    .then(regs => regs.forEach(r => r.unregister().catch(() => {})))  // purge l'ancien SW
    .catch(() => {});
}
if (typeof caches !== "undefined" && caches.keys) {
  caches.keys().then(keys => keys.forEach(k => caches.delete(k).catch(() => {}))).catch(() => {});
}

// Plus de SW à synchroniser → navigation directe vers la page de jeu.
// Liens vers les pages de jeu : on y ajoute le numéro de version, pour que le navigateur ne
// resserve pas une page de jeu mise en cache avant la dernière mise en ligne (sinon, par
// exemple, les nouvelles formules n'apparaissaient qu'après une dizaine de minutes).
function avecVersion(url) {
  if (!/scrabble\/[\w-]+\.html/.test(url) || /[?&]v=/.test(url) || APP_VERSION === "?") return url;
  const [base, hash] = url.split("#");
  return `${base}${base.includes("?") ? "&" : "?"}v=${APP_VERSION}${hash != null ? "#" + hash : ""}`;
}
function ensureFreshAndNavigate(url) { location.href = avecVersion(url); }
document.addEventListener("click", e => {
  const a = e.target.closest?.('a[href*="scrabble/"]');
  if (a) a.setAttribute("href", avecVersion(a.getAttribute("href")));
}, true);

// Une partie de tournoi mise en pause puis quittée est sauvegardée localement
// (clé topissimo:pg:<id>). Si elle appartient au joueur courant, on propose
// « Continuer » au lieu de « Jouer ».
function suspendedPrepared(gameId) {
  try {
    const raw = localStorage.getItem(`topissimo:pg:${gameId}`);
    if (!raw) return false;
    const s = JSON.parse(raw);
    const meId = +(localStorage.getItem("currentPlayerId") || 0);
    return !s.playerId || !meId || s.playerId === meId;
  } catch { return false; }
}

// Détection mode app (Chrome standalone/fullscreen/minimal-ui, Safari home-screen)
function detectAppMode() {
  const isStandalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches ||
    window.matchMedia("(display-mode: minimal-ui)").matches ||
    window.navigator.standalone === true;     // iOS
  document.body.classList.toggle("app-mode", isStandalone);
}
detectAppMode();
window.matchMedia("(display-mode: standalone)").addEventListener?.("change", detectAppMode);
window.matchMedia("(display-mode: fullscreen)").addEventListener?.("change", detectAppMode);

const POINTS = [10, 8, 6, 5, 4, 3, 2, 1];

const state = {
  players: [],
  currentPlayerId: localStorage.getItem("currentPlayerId") || null,
  selectedGameId: null,
  lastRanking: [],   // pour export CSV
  lastRankingMeta: {},
};

// ============================================================
//  Helpers
// ============================================================

function isoDate(d) { return d.toISOString().slice(0,10); }
function today() { return new Date().toISOString().slice(0,10); }

function periodBounds(period, ref) {
  if (period === "session") {
    return [ref, ref]; // soirée = la date de référence
  }
  const r = new Date(ref + "T00:00:00");
  if (period === "week") {
    const day = (r.getDay() + 6) % 7;
    const start = new Date(r); start.setDate(r.getDate() - day);
    const end = new Date(start); end.setDate(start.getDate() + 6);
    return [isoDate(start), isoDate(end)];
  }
  if (period === "month") {
    const start = new Date(r.getFullYear(), r.getMonth(), 1);
    const end = new Date(r.getFullYear(), r.getMonth() + 1, 0);
    return [isoDate(start), isoDate(end)];
  }
  if (period === "year") {
    return [`${r.getFullYear()}-01-01`, `${r.getFullYear()}-12-31`];
  }
  return ["1900-01-01", "2999-12-31"];
}

// Format seconds → "M:SS" ou "—"
function fmtTime(seconds) {
  if (!seconds) return "—";
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2,"0")}`;
}

// Parse user input → seconds. Accepte "4:30", "4.5", "270"
function parseTime(input) {
  if (!input) return null;
  const s = String(input).trim();
  if (s.includes(":")) {
    const [m, sec] = s.split(":").map(Number);
    if (isNaN(m) || isNaN(sec)) return null;
    return m * 60 + sec;
  }
  const num = parseFloat(s.replace(",", "."));
  if (isNaN(num)) return null;
  return Math.round(num * 60); // décimal en minutes
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
  }[c]));
}

function initials(name) {
  return name.split(/\s+/).map(w => w[0]).slice(0,2).join("").toUpperCase();
}

// ============================================================
//  Tabs
// ============================================================
function activateTab(name, persist = true) {
  // Le compte "admin" (génération seule) ne peut aller que sur l'onglet Tournois.
  if (typeof isAdmin === "function" && isAdmin() && name !== "prepared") name = "prepared";
  const b = document.querySelector(`nav button[data-tab="${name}"]`);
  if (!b) return;
  // Nettoyer un éventuel #tid=/#tab= de l'URL en changeant d'onglet : sinon un
  // rechargement rouvrirait le tournoi précédent au lieu de l'onglet courant.
  // (openTournament réécrira #tid= s'il ouvre un tournoi.)
  if (/^#(tid=|tab=)/.test(location.hash)) history.replaceState(null, "", location.pathname);
  $$("nav button").forEach(x => x.classList.toggle("active", x === b));
  $$(".tab").forEach(s => s.hidden = s.dataset.tab !== name);
  // Quitter le tab "prepared" → oublier le tournoi sélectionné (retour à la liste au retour)
  if (name !== "prepared") currentTournamentId = null;
  if (name !== "prepared") document.body.classList.remove("tournoi-mort");
  if (name === "ranking") loadRanking();
  if (name === "games") loadMyGames();
  if (name === "stats") loadClubStats();
  if (name === "prepared") loadPreparedGames();
  if (name === "mystats") loadMyStats();
  if (name === "direct") loadDirect();
  if (persist) { try { localStorage.setItem("topissimo:tab", name); } catch (_) {} }
}
$$("nav button").forEach(b => b.onclick = () => activateTab(b.dataset.tab));

// Restaure l'onglet (et le sous-onglet « prepared ») mémorisés, pour retomber au
// même endroit après un rechargement. Un lien profond (?ffscTournoi=…) a priorité.
function restoreLastTab() {
  if (new URLSearchParams(location.search).get("ffscTournoi")) return;
  const h = location.hash || "";
  // Priorité au lien profond de l'URL (rechargement sur un tournoi/onglet précis).
  if (h.startsWith("#tid=")) {
    const tid = h.slice(5);
    activateTab("prepared", false);
    if (tid) openTournament(tid).catch(() => {});
    return;
  }
  // #tab=NOM : ouvrir un onglet précis (ex. retour du direct → #tab=direct).
  const mTab = /^#tab=(\w+)$/.exec(h);
  if (mTab && document.querySelector(`nav button[data-tab="${mTab[1]}"]`)) {
    activateTab(mTab[1], false);
    history.replaceState(null, "", location.pathname);
    return;
  }
  // Sinon : onglet (et sous-onglet « prepared ») mémorisés → même page après reload.
  let tab = null, ptab = null;
  try { tab = localStorage.getItem("topissimo:tab"); ptab = localStorage.getItem("topissimo:ptab"); } catch (_) {}
  // Un onglet masqué (ex. « En direct ») ne se rouvre pas tout seul au rechargement.
  if (tab && document.querySelector(`nav button[data-tab="${tab}"]`)?.hasAttribute("data-masque")) tab = null;
  if (tab) activateTab(tab, false);
  if ((tab === "prepared" || !tab) && ptab) switchPreparedTab(ptab);
}

// ============================================================
//  Joueurs
// ============================================================
async function loadPlayers() {
  const { data, error } = await sb.from("players").select("*").order("name");
  if (error) return alert(error.message);
  state.players = data;

  // compter parties jouées par joueur (encore utilisé pour l'onglet Joueurs si présent)
  const { data: counts } = await sb.from("results").select("player_id");
  const byPlayer = {};
  (counts || []).forEach(r => byPlayer[r.player_id] = (byPlayer[r.player_id] || 0) + 1);

  const tbody = $("#playersBody");
  if (tbody) {
    tbody.innerHTML = data.map(p =>
      `<tr class="clickable" onclick="openPlayerModal(${p.id})">
         <td><strong>${escapeHtml(p.name)}</strong></td>
         <td>${byPlayer[p.id] || 0}</td>
         <td onclick="event.stopPropagation()"><button class="danger" onclick="delPlayer(${p.id})">supprimer</button></td>
       </tr>`
    ).join("") || `<tr><td colspan="3" class="muted">Aucun joueur.</td></tr>`;
  }
}

// ============================================================
//  Parties
// ============================================================
// ===== Mes parties (tournoi + entraînement) =====
// Données normalisées + état de tri par sous-onglet (réutilisés pour le tri).
let myGames = { tournoi: [], entrainement: [] };
let myGamesSort = {
  tournoi: { key: "date", dir: "desc" },
  entrainement: { key: "date", dir: "desc" },
};

async function loadMyGames() {
  if (!state.currentPlayerId) return;
  const pid = +state.currentPlayerId;
  const { modeDisplayName } = await import("./scrabble/engine.js?v=520");

  // Tournoi : prepared_game_results jointes avec prepared_games. Colonnes explicites
  // (pas de details/diagnostics → egress) ; `summary` sert juste à savoir si des
  // coups ont été joués (on exclut les parties en pause non terminées).
  const { data: tour } = await sb.from("prepared_game_results")
    .select("id, finished_at, total_score, sum_neg, total_time_seconds, summary, prepared_games(id,name,mode,with_joker)")
    .eq("player_id", pid)
    .order("finished_at", { ascending: false })
    .limit(30);

  myGames.tournoi = (tour || []).filter(r => r.prepared_games && r.summary && Array.isArray(r.summary.mv) && r.summary.mv.length > 0).map(r => {
    const g = r.prepared_games;
    return {
      date: r.finished_at || "", name: g.name || "",
      mode: modeDisplayName(g.mode, g.with_joker),
      score: r.total_score || 0, neg: r.sum_neg || 0, time: r.total_time_seconds || 0,
      gameId: g.id, resultId: r.id,
    };
  });

  // Entraînement
  const { data: train } = await sb.from("training_games")
    .select("*").eq("player_id", pid)
    .order("created_at", { ascending: false }).limit(30);

  myGames.entrainement = (train || []).map(t => ({
    date: t.created_at || "", mode: modeDisplayName(t.mode, t.with_joker),
    score: t.total_score || 0, neg: t.sum_neg || 0, time: t.total_time_seconds || 0,
    trainId: t.id,
  }));

  renderMyGames("tournoi");
  renderMyGames("entrainement");
  // Restaurer le sous-onglet mémorisé (Tournoi / Entraînement) après reload.
  let gtab = "tournoi";
  try { gtab = localStorage.getItem("topissimo:gtab") || "tournoi"; } catch (_) {}
  switchGamesTab(gtab);
}

const _btnRev = (id, type) => `<a style="text-decoration:none;padding:5px 10px;border-radius:6px;background:var(--soft);color:var(--petrol);font-weight:600;font-size:.82rem" href="scrabble/game.html?${type}=${id}">👁 Revoir</a>`;

function cmpMyGames(a, b, key, dir) {
  let r;
  if (key === "score" || key === "neg" || key === "time") r = (a[key] || 0) - (b[key] || 0);
  else r = String(a[key] || "").localeCompare(String(b[key] || ""), "fr", { numeric: true });
  return dir === "asc" ? r : -r;
}

function renderMyGames(which) {
  const { key, dir } = myGamesSort[which];
  const rows = [...myGames[which]].sort((a, b) => cmpMyGames(a, b, key, dir));

  if (which === "tournoi") {
    $("#myTournoiBody").innerHTML = rows.map(r => `<tr>
      <td>${(r.date || "").slice(0,10)}</td>
      <td><strong>${escapeHtml(r.name)}</strong></td>
      <td>${r.mode}</td>
      <td>${r.score}</td>
      <td class="neg">${r.neg}</td>
      <td>${fmtSec(r.time)}</td>
      <td>${_btnRev(r.gameId, "review")}
        <button class="danger" onclick="delMyTournoi(${r.resultId})">supprimer</button>
      </td>
    </tr>`).join("") || `<tr><td colspan="7" class="muted">Aucune partie tournoi jouée.</td></tr>`;
  } else {
    $("#myTrainingBody").innerHTML = rows.map(t => `<tr>
      <td>${(t.date || "").slice(0,10)}</td>
      <td>${t.mode}</td>
      <td>${t.score}</td>
      <td class="neg">${t.neg}</td>
      <td>${fmtSec(t.time)}</td>
      <td>${_btnRev(t.trainId, "training")}
        <button class="danger" onclick="delMyTraining(${t.trainId})">supprimer</button>
      </td>
    </tr>`).join("") || `<tr><td colspan="6" class="muted">Aucun entraînement.</td></tr>`;
  }
  updateMyGamesArrows(which);
}

// Flèches de tri sur les en-têtes du sous-onglet concerné.
function updateMyGamesArrows(which) {
  const panel = which === "tournoi" ? "#gamesTournoiPanel" : "#gamesEntrainementPanel";
  const cols = which === "tournoi"
    ? ["date", "name", "mode", "score", "neg", "time"]
    : ["date", "mode", "score", "neg", "time"];
  const ths = document.querySelectorAll(`${panel} th.sortable`);
  const { key, dir } = myGamesSort[which];
  ths.forEach((th, i) => {
    const arrow = th.querySelector(".sort-arrow");
    if (arrow) arrow.textContent = cols[i] === key ? (dir === "asc" ? " ▲" : " ▼") : "";
  });
}

window.sortMyGames = function(which, key) {
  const st = myGamesSort[which];
  if (st.key === key) {
    st.dir = st.dir === "asc" ? "desc" : "asc";
  } else {
    st.key = key;
    // Défaut : texte croissant (A→Z), numérique/date décroissant (récent/haut d'abord)
    st.dir = (key === "name" || key === "mode") ? "asc" : "desc";
  }
  renderMyGames(which);
};

window.switchGamesTab = function(which) {
  $("#gamesTournoiPanel").hidden = which !== "tournoi";
  $("#gamesEntrainementPanel").hidden = which !== "entrainement";
  document.querySelectorAll("#gamesSubtabs .subtab")
    .forEach(b => b.classList.toggle("active", b.dataset.gtab === which));
  try { localStorage.setItem("topissimo:gtab", which); } catch (_) {}
};

function fmtSec(s) {
  if (!s) return "—";
  const m = Math.floor(s / 60), sec = s % 60;
  return `${m}:${String(sec).padStart(2, "0")}`;
}

// ============================================================
//  Tournois personnels — import FFSC (en direct) via Edge Function
// ============================================================
// NB : le slug d'URL d'une Edge Function est figé à la création ; renommer
// l'affichage en « ffsc » ne change pas l'URL, qui reste « smart-worker ».
const FFSC_FN = `${window.SUPABASE_URL}/functions/v1/smart-worker`;
let _ffscTournois = [];   // cache de la liste { id, name, year }

async function ffscCall(action, params = {}) {
  const url = new URL(FFSC_FN);
  url.searchParams.set("action", action);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  // GET « simple » sans en-tête custom → pas de préflight CORS.
  // (La fonction a « Verify JWT » désactivé, donc aucune clé requise.)
  const res = await fetch(url);
  if (!res.ok) throw new Error(`FFSC ${action}: HTTP ${res.status}`);
  return res.json();
}

function ffscNameKey() { return `ffscName:${state.currentPlayerId || "anon"}`; }

// Préférences joueur stockées dans players.settings (jsonb). On lit/merge pour
// ne jamais écraser les réglages de jeu (rackPos, colorTheme, etc.).
function playerSettings() { return (currentPlayer && currentPlayer.settings) || {}; }
async function patchPlayerSettings(patch) {
  const merged = { ...playerSettings(), ...patch };
  if (currentPlayer) currentPlayer.settings = merged;
  if (state.currentPlayerId) {
    await sb.from("players").update({ settings: merged }).eq("id", +state.currentPlayerId);
  }
}
function ffscSavedName() {
  return playerSettings().ffscName || localStorage.getItem(ffscNameKey()) || "";
}
function ffscSavedLicence() {
  return playerSettings().ffscLicence || localStorage.getItem(`ffscLicence:${state.currentPlayerId || "anon"}`) || "";
}
function ffscFavs() {
  const f = playerSettings().ffscTournois;
  return Array.isArray(f) ? f : [];
}

// ============================================================
//  Direct — suivre les tournois FFSc retransmis (consultation seule)
// ============================================================
// La page d'accueil « endirect » de la FFSc a deux rubriques : « Les tournois en
// cours » et « Les tournois à venir ». Pour chaque tournoi en cours, la liste de
// ses parties donne leur état : « Partie 1 (en cours) », « Partie 2 : début
// lundi 26/10 à 14:00 », ou un simple lien « Partie 3 » une fois terminée.
const _directTournois = {};
let _directLoading = false;

async function ffscRawText(path) {
  const url = new URL(FFSC_FN);
  url.searchParams.set("action", "raw");
  url.searchParams.set("path", path);
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`site FFSc indisponible (HTTP ${res.status})`);
  return res.text();
}

function decodeHtml(s) {
  const t = document.createElement("textarea");
  t.innerHTML = s;
  return t.value;
}

function parseDirectIndex(html) {
  const section = (titre) => {
    const i = html.indexOf(titre);
    if (i < 0) return "";
    const j = html.indexOf("<h2", i + titre.length);
    return html.slice(i, j < 0 ? undefined : j);
  };
  const lire = (bloc) => {
    const out = [];
    const festRe = /<li><a href="#">([^<]+)<\/a>\s*<ul class="subMenu">([\s\S]*?)<\/ul>/g;
    let f;
    while ((f = festRe.exec(bloc))) {
      const tRe = /tournoi_id=([\w-]+)">([^<]+)<\/a>/g;
      let t;
      while ((t = tRe.exec(f[2]))) {
        out.push({ id: t[1], name: decodeHtml(t[2]).trim(), festival: decodeHtml(f[1]).trim() });
      }
    }
    return out;
  };
  return { enCours: lire(section("Les tournois en cours")), aVenir: lire(section("Les tournois à venir")) };
}

function parseDirectParties(html) {
  const m = /<ul class="vert_310">([\s\S]*?)<\/ul>/.exec(html);
  const out = [];
  if (!m) return out;
  const liRe = /<li[^>]*>([\s\S]*?)<\/li>/g;
  let li;
  while ((li = liRe.exec(m[1]))) {
    const txt = decodeHtml(li[1].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
    let r;
    if ((r = /^Partie (\d+) \(en cours\)$/.exec(txt))) out.push({ numero: +r[1], status: "en cours" });
    else if ((r = /^Partie (\d+)\s*:\s*(début.+)$/.exec(txt))) out.push({ numero: +r[1], status: "à venir", label: r[2] });
    else if ((r = /^Partie (\d+)$/.exec(txt))) out.push({ numero: +r[1], status: "terminée" });
  }
  return out;
}

async function loadDirect() {
  const body = $("#directBody");
  if (!body || _directLoading) return;
  _directLoading = true;
  body.innerHTML = `<p class="muted">Lecture du direct de la FFSc…</p>`;
  try {
    const idx = parseDirectIndex(await ffscRawText(""));
    const enCours = await Promise.all(idx.enCours.map(async t => ({
      ...t, parties: parseDirectParties(await ffscRawText(`endirect.php?tournoi_id=${encodeURIComponent(t.id)}&page=parties`)),
    })));
    for (const t of [...enCours, ...idx.aVenir]) _directTournois[t.id] = t;
    body.innerHTML = renderDirect(enCours, idx.aVenir);
  } catch (e) {
    body.innerHTML = `<p class="error">Impossible de lire le direct de la FFSc : ${escapeHtml(e.message)}</p>
      <button class="btn ghost small" onclick="loadDirect()">Réessayer</button>`;
  } finally {
    _directLoading = false;
  }
}
window.loadDirect = loadDirect;

function renderDirect(enCours, aVenir) {
  const nomFfsc = playerSettings().ffscName || "";
  const outils = `<div class="direct-tools">
      <form class="direct-recherche" onsubmit="event.preventDefault(); directResultatsJoueur()">
        <input type="search" id="directJoueur" placeholder="Nom d'un joueur (ex. LEGUAY)" value="${escapeHtml(nomFfsc)}">
        <button class="btn small" type="submit">Résultats du joueur</button>
      </form>
      <button class="btn ghost small" onclick="loadDirect()">↻ Actualiser</button>
    </div>
    <div id="directJoueurRes"></div>`;
  const ligne = (t, p) => {
    const id = escapeHtml(t.id);
    const etat = p.status === "en cours" ? `<span class="direct-badge">● en cours</span>`
      : p.status === "à venir" ? `<span class="muted">${escapeHtml(p.label)}</span>` : `<span class="muted">terminée</span>`;
    const bouton = p.status === "à venir" ? ""
      : `<span class="direct-actions"><button class="btn small" onclick="directVoirPartie('${id}', ${p.numero})">👁 Voir la partie</button>
         <button class="btn ghost small" onclick="directClassement('${id}', ${p.numero}, 1)">Classement</button></span>`;
    return `<div class="direct-partie"><span><strong>Partie ${p.numero}</strong> ${etat}</span>${bouton}</div>
      <div class="direct-classement" id="directCl-${id}-${p.numero}" hidden></div>`;
  };
  const cartes = enCours.map(t => `<div class="direct-tournoi">
      <h3>${escapeHtml(t.name)} <small class="muted">${escapeHtml(t.festival)}</small></h3>
      ${t.parties.length ? t.parties.map(p => ligne(t, p)).join("") : `<p class="muted">Aucune partie annoncée.</p>`}
    </div>`).join("");
  const avenir = aVenir.length ? `<h3 class="direct-sous-titre">À venir</h3>
      <ul class="direct-avenir">${aVenir.map(t => `<li>${escapeHtml(t.name)} <span class="muted">— ${escapeHtml(t.festival)}</span></li>`).join("")}</ul>` : "";
  return outils + (cartes || `<p class="muted">Aucun tournoi retransmis en ce moment.</p>`) + avenir;
}

// Grille de la partie, coup par coup (coups publiés jusqu'ici), dans le mode « revoir ».
window.directVoirPartie = function(id, numero) {
  const t = _directTournois[id] || { id, name: "Tournoi FFSc" };
  location.href = `scrabble/game.html?ffscreview=1&direct=${encodeURIComponent(t.id)}&numero=${numero}&nom=${encodeURIComponent(t.name)}`;
};

// Feuille de route d'un joueur sur une partie (coups joués, score, top, négatif), lue
// sur endirect par l'import FFSc ; bouton pour la revoir sur la grille avec ses coups.
window.directFeuille = async function(tid, numero, nom) {
  const cle = `direct|${tid}|${nom}`;
  $("#ffscRouteTitle").textContent = `📋 ${nom} — Partie ${numero}`;
  $("#ffscRouteBody").innerHTML = `<p class="muted">Lecture de la feuille de route…</p>`;
  $("#ffscRouteModal").hidden = false;
  try {
    if (!_ffscDataCache[cle]) {
      const data = await ffscCall("import", { tournoi: tid, nom });
      if (!data || !data.parties) throw new Error("feuille de route introuvable");
      data.tournoi = (_directTournois[tid] || {}).name || data.tournoi;
      _ffscDataCache[cle] = data;
    }
    const data = _ffscDataCache[cle];
    const idx = data.parties.findIndex(p => +p.numero === +numero);
    if (idx < 0) { $("#ffscRouteBody").innerHTML = `<p class="muted">Pas encore de coups publiés pour ${escapeHtml(nom)} sur cette partie.</p>`; return; }
    showFfscRoute(cle, idx);
    $("#ffscRouteTitle").textContent = `📋 ${nom}${data.serie ? " (série " + data.serie + ")" : ""} — Partie ${numero}`;
    $("#ffscRouteBody").insertAdjacentHTML("beforeend",
      `<p style="text-align:center;margin-top:10px"><button class="btn small" onclick="reviewFfscPartie('${escapeHtml(cle).replace(/'/g, "\\'")}', ${idx})">👁 Revoir sur la grille avec ses coups</button></p>`);
  } catch (e) {
    $("#ffscRouteBody").innerHTML = `<p class="error">Feuille de route indisponible : ${escapeHtml(e.message)}</p>`;
  }
};

// ---- Résultats publiés sur endirect (page « resultats », classement par partie) ----
// Chaque partie a son classement (classement=P01, P02…), 50 joueurs par page, avec une
// recherche par nom (motscles). L'en-tête donne le nombre de joueurs et le top.
async function lireResultats(tournoiId, numero, { debut = 1, nom = "" } = {}) {
  const q = new URLSearchParams({ tournoi_id: tournoiId, page: "resultats", id: tournoiId,
    classement: `P${String(numero).padStart(2, "0")}` });
  if (debut > 1) q.set("debut", debut);
  if (nom) q.set("motscles", nom);
  const html = await ffscRawText(`endirect.php?${q.toString()}`);
  const lignes = [];
  const re = /<tr[^>]*><td class='first'><b>(\d+)<\/b><\/td><td>([^<]*)<\/td><td>([^<]*)<\/td><td>([^<]*)<\/td><td>([^<]*)<\/td><td class='last'>([^<]*)<\/td><\/tr>/g;
  let m;
  while ((m = re.exec(html))) lignes.push({ place: +m[1], joueur: decodeHtml(m[2]).trim(), cat: m[3], serie: m[4], score: +m[5], club: m[6] });
  const nb = /<strong>Joueurs :<\/strong>\s*(\d+)/.exec(html), top = /<strong>Top :<\/strong>\s*(\d+)/.exec(html);
  return { lignes, joueurs: nb ? +nb[1] : null, top: top ? +top[1] : null,
    partiel: /résultats sont PARTIELS/i.test(html), suite: /class="arrow_right"/.test(html) && /debut=\d+[^"]*" class="arrow_right"/.test(html) };
}

const tableResultats = (r, lignes, avecPartie = false) => `<table class="direct-table"><thead><tr>
    ${avecPartie ? "<th>Tournoi / partie</th>" : ""}<th>Place</th><th>Joueur</th><th>Série</th><th>Score</th><th>Écart au top</th><th>Club</th></tr></thead><tbody>${
    lignes.map(l => `<tr>${avecPartie ? `<td>${escapeHtml(l.partie)}</td>` : ""}<td>${l.place}${l.joueurs ? `<span class="muted">/${l.joueurs}</span>` : ""}</td>
      <td><a href="#" class="direct-nom" title="Voir sa feuille de route" onclick="event.preventDefault(); directFeuille('${escapeHtml(l.tid)}', ${l.numero}, this.dataset.nom)" data-nom="${escapeHtml(l.joueur)}">${escapeHtml(l.joueur)}</a></td><td>${escapeHtml(l.serie)}</td><td>${l.score}</td>
      <td>${(l.top ?? r?.top) != null ? l.score - (l.top ?? r.top) : "—"}</td><td>${escapeHtml(l.club)}</td></tr>`).join("")
  }</tbody></table>`;

window.directClassement = async function(tournoiId, numero, debut = 1) {
  const box = document.getElementById(`directCl-${tournoiId}-${numero}`);
  if (!box) return;
  if (!box.hidden && debut === 1 && box.dataset.ouvert === "1") { box.hidden = true; box.dataset.ouvert = ""; return; }
  box.hidden = false; box.dataset.ouvert = "1";
  box.innerHTML = `<p class="muted">Lecture du classement…</p>`;
  try {
    const r = await lireResultats(tournoiId, numero, { debut });
    if (!r.lignes.length) { box.innerHTML = `<p class="muted">Pas encore de résultats publiés pour cette partie.</p>`; return; }
    r.lignes.forEach(l => { l.tid = tournoiId; l.numero = numero; });
    box.innerHTML = `<p class="muted direct-entete">${r.joueurs ?? "?"} joueurs · top ${r.top ?? "?"}${r.partiel ? " · <strong>résultats partiels</strong>" : ""}</p>`
      + tableResultats(r, r.lignes)
      + `<div class="direct-pages">${debut > 1 ? `<button class="btn ghost small" onclick="directClassement('${tournoiId}', ${numero}, ${Math.max(1, debut - 50)})">← précédents</button>` : ""}
         ${r.suite ? `<button class="btn ghost small" onclick="directClassement('${tournoiId}', ${numero}, ${debut + 50})">suivants →</button>` : ""}</div>`;
  } catch (e) {
    box.innerHTML = `<p class="error">Classement indisponible : ${escapeHtml(e.message)}</p>`;
  }
};

// Résultats d'un joueur : on cherche son nom dans le classement de chaque partie jouée
// (terminée ou en cours) des tournois retransmis.
window.directResultatsJoueur = async function() {
  const nom = ($("#directJoueur")?.value || "").trim();
  const box = $("#directJoueurRes");
  if (!box) return;
  if (nom.length < 2) { box.innerHTML = `<p class="muted">Tape au moins deux lettres du nom.</p>`; return; }
  box.innerHTML = `<p class="muted">Recherche de « ${escapeHtml(nom)} »…</p>`;
  const taches = [];
  for (const t of Object.values(_directTournois)) for (const p of (t.parties || [])) {
    if (p.status === "à venir") continue;
    taches.push(lireResultats(t.id, p.numero, { nom }).then(r => r.lignes.map(l => ({
      ...l, top: r.top, joueurs: r.joueurs, tid: t.id, numero: p.numero, partie: `${t.name} — partie ${p.numero}${r.partiel ? " (partiel)" : ""}`,
    }))).catch(() => []));
  }
  const lignes = (await Promise.all(taches)).flat();
  box.innerHTML = lignes.length
    ? `<div class="direct-joueur"><h3 class="direct-sous-titre">Résultats pour « ${escapeHtml(nom)} »</h3>${tableResultats(null, lignes, true)}</div>`
    : `<p class="muted">Aucun résultat pour « ${escapeHtml(nom)} » dans les parties publiées.</p>`;
};

window.switchPreparedTab = function(which) {
  try { localStorage.setItem("topissimo:ptab", which); } catch (_) {}
  $("#ggChallengesPanel").hidden = which !== "garenna";
  $("#ggPersoPanel").hidden = which !== "perso";
  document.querySelectorAll("#preparedSubtabs .subtab")
    .forEach(b => b.classList.toggle("active", b.dataset.ptab === which));
  if (which === "perso") {
    const lic = ffscSavedLicence();
    if (lic && !$("#ffscLicence").value) $("#ffscLicence").value = lic;
    renderFfscFavs();
  }
};

window.saveFfscName = async function() {
  const lic = ($("#ffscLicence").value || "").trim();
  if (!lic) { $("#ffscNameStatus").textContent = "Saisis ta licence."; return; }
  localStorage.setItem(`ffscLicence:${state.currentPlayerId || "anon"}`, lic);
  $("#ffscNameStatus").textContent = `✅ Licence enregistrée (${lic})`;
  try { await patchPlayerSettings({ ffscLicence: lic }); } catch (e) { /* miroir local suffit */ }
};

// ---- Tournois favoris -------------------------------------------------------
function isFav(id) { return ffscFavs().some(t => t.id === id); }

window.toggleFfscFav = async function(id, ev) {
  if (ev) ev.stopPropagation();
  let favs = ffscFavs();
  const existing = favs.find(t => t.id === id);
  if (existing) {
    // Suppression DÉFINITIVE (et non un simple repli) → on confirme pour éviter
    // les clics accidentels (le joueur veut souvent juste replier le tournoi).
    if (!confirm(`Retirer « ${existing.name} » de Mes tournois ?\n(Pour seulement replier le tournoi, clique sur sa ligne.)`)) return;
    favs = favs.filter(t => t.id !== id);
  } else {
    const src = _ffscTournois.find(t => t.id === id);
    favs = [...favs, { id, name: src ? src.name : id, year: src ? src.year : null }];
  }
  await patchPlayerSettings({ ffscTournois: favs });
  renderFfscFavs();
  renderFfscTournois();
  if (_ffscPalmares.length) renderFfscPalmares();   // maj du badge « relié »
};

// Délier une ligne du palmarès : on retire ce fisfId du favori qui le contient ;
// si le favori ne référence plus aucune ligne FISF, on le supprime.
window.unlinkFfscPalmares = async function(fisfId) {
  const favs = ffscFavs().map(f => {
    if (!favFisfIds(f).includes(fisfId)) return f;
    const ids = favFisfIds(f).filter(x => x !== fisfId);
    return { ...f, fisfId: undefined, fisfIds: ids };
  }).filter(f => favFisfIds(f).length > 0);
  await patchPlayerSettings({ ffscTournois: favs });
  renderFfscFavs();
  renderFfscPalmares();
};

// Saison FFSC d'un favori (1er sept → 31 août). Ordre de fiabilité :
// 1) saison FISF mémorisée ; 2) déduite de la date jj-mm-aaaa ; 3) retrouvée
// dans le palmarès via le fisfId ; 4) à défaut, l'année (supposée 1re moitié).
function favSaison(t) {
  if (t.saison) return t.saison;
  if (t.date && /^\d{2}-\d{2}-\d{4}$/.test(t.date)) {
    const y = +t.date.slice(6), mo = +t.date.slice(3, 5);
    const start = mo >= 9 ? y : y - 1;
    return `${start}-${start + 1}`;
  }
  for (const id of favFisfIds(t)) {
    const pe = _ffscPalmares.find(x => x.fisfId === id);
    if (pe && pe.saison) return pe.saison;
  }
  if (t.year) { const y = +t.year; return `${y - 1}-${y}`; }
  return "Autres";
}

function renderFfscFavs() {
  const favs = ffscFavs();
  const card = $("#ffscFavCard"), list = $("#ffscFavList");
  if (!card) return;
  card.hidden = favs.length === 0;
  // Regroupe par saison (décroissant ; « Autres » en dernier).
  const bySaison = {};
  for (const t of favs) { const s = favSaison(t); (bySaison[s] = bySaison[s] || []).push(t); }
  const saisons = Object.keys(bySaison).sort((a, b) => {
    if (a === "Autres") return 1; if (b === "Autres") return -1;
    return a < b ? 1 : -1;
  });
  // Chaque tournoi = un accordéon : on déplie ses parties juste sous la ligne.
  const item = (t) => `
    <details class="fav-row" data-id="${t.id}" data-name="${escapeHtml(t.name)}" ontoggle="onFavToggle(this)" style="border:1px solid var(--soft);border-radius:8px">
      <summary style="cursor:pointer;display:flex;align-items:center;gap:6px;padding:4px 10px;list-style:none">
        <span style="flex:1">${escapeHtml(t.name)}${t.date ? ` <span class="muted">(${t.date})</span>` : t.year ? ` <span class="muted">(${t.year})</span>` : ""}</span>
        <button class="fav-remove" title="Retirer ce tournoi de Mes tournois" onclick="event.preventDefault();event.stopPropagation();toggleFfscFav('${t.id}', event)">🗑</button>
      </summary>
      <div class="fav-parties" style="padding:0 10px 8px"></div>
    </details>`;
  // Chaque SAISON est elle-même un accordéon : on déplie en cliquant sur le
  // millésime. La plus récente est ouverte par défaut, les autres repliées
  // (liste compacte, plus besoin de scroller pour atteindre les saisons du bas).
  list.innerHTML = saisons.map((s, i) => `
    <details class="fav-saison" ${i === 0 ? "open" : ""}>
      <summary>${s} <span class="muted" style="font-weight:400">(${bySaison[s].length})</span></summary>
      <div style="display:flex;flex-direction:column;gap:2px;margin-bottom:6px">
        ${bySaison[s].map(item).join("")}
      </div>
    </details>
  `).join("");
}

// Déplie un favori : charge ses parties (à la 1ʳᵉ ouverture) sous la ligne.
window.onFavToggle = async function(d) {
  if (!d.open || d.dataset.loaded) return;
  const cont = d.querySelector(".fav-parties");
  const id = d.dataset.id, name = d.dataset.name;
  cont.innerHTML = `<p class="muted">Chargement des parties…</p>`;
  try {
    const data = await fetchFfscData(id, name, (m) => { cont.innerHTML = `<p class="muted">${m}</p>`; });
    if (!data) {
      // Pas de texte (endirect/PDF) : peut-être un PDF « image » → proposer l'OCR.
      cont.innerHTML = `<p class="muted">Aucune partie en texte pour ce tournoi.</p>
        <button class="btn ghost small" onclick="ocrFfscPdf('${id}', ${JSON.stringify(name).replace(/"/g, "&quot;")}, this.parentElement)">🔍 Tenter l'OCR du PDF (bêta)</button>`;
      return;
    }
    const statusEl = document.createElement("p");
    statusEl.className = "muted"; statusEl.style.margin = "2px 0 6px";
    const bodyEl = document.createElement("div");
    cont.innerHTML = ""; cont.append(statusEl, bodyEl);
    renderFfscParties(data, bodyEl, statusEl);
    d.dataset.loaded = "1";
  } catch (e) { cont.innerHTML = `<p class="muted">❌ ${e.message}</p>`; }
};

function expandFav(id) {
  const d = document.querySelector(`#ffscFavList details[data-id="${CSS.escape(String(id))}"]`);
  if (d) {
    d.closest(".fav-saison")?.setAttribute("open", "");   // ouvre la saison parente
    d.open = true;
    d.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

window.loadFfscTournois = async function() {
  const status = $("#ffscTournoisStatus");
  status.textContent = "Chargement de la liste des tournois…";
  $("#ffscLoadBtn").disabled = true;
  try {
    const data = await ffscCall("tournois");
    _ffscTournois = data.tournois || [];
    status.textContent = `${_ffscTournois.length} tournois trouvés.`;
    renderFfscTournois();
  } catch (e) {
    status.textContent = `❌ ${e.message}`;
  } finally {
    $("#ffscLoadBtn").disabled = false;
  }
};

window.renderFfscTournois = function() {
  const q = ($("#ffscSearch").value || "").trim().toLowerCase();
  const list = $("#ffscTournoisList");
  let items = _ffscTournois;
  if (q) items = items.filter(t => (t.name || "").toLowerCase().includes(q));
  // Groupe par année (décroissant ; « Autres » en dernier).
  const byYear = {};
  for (const t of items) {
    const y = t.year || "Autres";
    (byYear[y] = byYear[y] || []).push(t);
  }
  const years = Object.keys(byYear).sort((a, b) => {
    if (a === "Autres") return 1; if (b === "Autres") return -1;
    return +b - +a;
  });
  if (!years.length) { list.innerHTML = `<p class="muted">Aucun tournoi.</p>`; return; }
  list.innerHTML = years.map(y => `
    <details ${q ? "open" : ""} style="margin-bottom:8px">
      <summary style="cursor:pointer;font-weight:700;padding:6px 0">${y} <span class="muted" style="font-weight:400">(${byYear[y].length})</span></summary>
      <div style="display:flex;flex-direction:column;gap:4px;padding:4px 0 4px 12px">
        ${byYear[y].map(t => `
          <div style="display:flex;align-items:center;gap:6px">
            <button class="btn ghost small" title="${isFav(t.id) ? "Retirer des favoris" : "Ajouter à mes tournois"}"
              onclick="toggleFfscFav('${t.id}', event)">${isFav(t.id) ? "⭐" : "☆"}</button>
            <button class="btn ghost small" style="flex:1;text-align:left"
              onclick="importFfscTournoi('${t.id}', this)">${escapeHtml(t.name)}</button>
          </div>`).join("")}
      </div>
    </details>`).join("");
};

// Récupération hybride des parties d'un tournoi (endirect → sinon PDF), mise en
// cache pour éviter de recharger (reliage + import + sélection de partie).
const _ffscDataCache = {};

// Grave les parties d'un tournoi dans le favori correspondant (players.settings),
// pour ne PLUS JAMAIS interroger le distant ensuite. Sans effet si aucun favori
// ne correspond, ou si une copie est déjà gravée.
async function persistFavData(id, data) {
  if (!data || !data.parties || !data.parties.length) return;
  const favs = ffscFavs();
  const fav = favs.find(f => f.id === id);
  if (!fav || fav.data || fav.ocrData) return;   // rien à graver / déjà permanent
  fav.data = data;
  try { await patchPlayerSettings({ ffscTournois: favs }); } catch (_) { /* miroir mémoire suffit */ }
}

async function fetchFfscData(tournoiId, displayName, onStatus) {
  const id = String(tournoiId);
  // 1) Copie PERMANENTE gravée dans le favori (OCR uploadé OU import déjà effectué) :
  //    on la sert telle quelle, AUCUNE requête distante (robuste si endirect change).
  const favSaved = ffscFavs().find(f => f.id === id);
  const saved = favSaved && (favSaved.data || favSaved.ocrData);
  if (saved && saved.parties && saved.parties.length) { _ffscDataCache[id] = saved; return saved; }
  // 2) Cache mémoire (aperçu de reliage…) : on en profite pour graver si un favori existe.
  if (_ffscDataCache[id]) { await persistFavData(id, _ffscDataCache[id]); return _ffscDataCache[id]; }
  // La clé du favori peut être composite (id#date) en cas de collision d'id ;
  // pour les appels réseau on utilise le VRAI id FFSC (ffscId), sinon la clé telle quelle.
  const fav = favSaved;
  const realId = (fav && fav.ffscId) || id.split("#")[0];
  const name = ffscSavedName().trim();   // nom déduit du palmarès FISF (via licence)
  let data = null;
  if (name) {
    try { data = await ffscCall("import", { tournoi: realId, nom: name }); }
    catch (e) { data = null; }   // 404 joueur introuvable → repli parties/PDF
  }
  if (!data || !data.player) {
    // 2) À défaut du joueur : les parties seules via l'export endirect (tirages
    //    + tops), utile pour les id « string » diffusés (ex. interclubs2024).
    if (onStatus) onStatus("Joueur non trouvé — récupération des parties diffusées…");
    let parties = [];
    try { const pd = await ffscCall("parties", { tournoi: realId }); parties = (pd && pd.parties) || []; } catch (e) {}
    // 3) Sinon le PDF officiel (simultanés, qualifs…).
    if (!parties.length) {
      if (onStatus) onStatus("Récupération des parties officielles (PDF)…");
      try { const sd = await ffscCall("simu", { id: realId }); parties = (sd && sd.parties) || []; } catch (e) {}
    }
    if (!parties.length) return null;
    data = { simu: true, player: name || "", tournoi: displayName || "", parties };
  } else if (displayName && !data.tournoi) {
    data.tournoi = displayName;
  }
  data._id = id;
  _ffscDataCache[id] = data;
  await persistFavData(id, data);   // 1re récupération réussie → gravée définitivement
  return data;
}

// ============================================================
//  OCR (bêta) des PDF « image » (qualifs séries…) via tesseract.js
// ============================================================
const _OCR_POS = "(?:[A-O]\\s?\\d{1,2}|\\d{1,2}\\s?[A-O])";
function _ocrDeburr(s) { return s.normalize("NFD").replace(/[̀-ͯ]/g, ""); }
function _ocrPos(label) {
  const s = (label || "").replace(/\s+/g, "").toUpperCase();
  let m = /^([A-O])(\d{1,2})$/.exec(s);
  if (m) return { row: "ABCDEFGHIJKLMNO".indexOf(m[1]), col: +m[2] - 1, dir: "H" };
  m = /^(\d{1,2})([A-O])$/.exec(s);
  if (m) return { row: "ABCDEFGHIJKLMNO".indexOf(m[2]), col: +m[1] - 1, dir: "V" };
  return null;
}
function _ocrWord(raw) {
  const word = [], blanks = []; let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "(") { i++; while (i < raw.length && raw[i] !== ")") { blanks.push(word.length); word.push(raw[i].toUpperCase()); i++; } i++; }
    else if (/[A-Za-zÀ-ÿ]/.test(ch)) { word.push(ch.toUpperCase()); i++; }
    else i++;
  }
  return { word: word.join(""), blanks };
}
function _ocrRack(field) {
  let s = (field || "").trim().toUpperCase();
  const freshRack = s.startsWith("-"); if (freshRack) s = s.slice(1);
  let kept = "";
  if (s.includes("+")) { const [k, d] = s.split("+"); kept = (k || ""); s = (k || "") + (d || ""); }
  return { letters: s, freshRack, kept };
}
// Parse le texte OCR d'une partie (même logique que l'export, point optionnel).
function parseSimuText(text) {
  const reNum = new RegExp("^\\s*(\\d+)\\.?\\s+(\\S+)(?:\\s+(\\S+)\\s+(" + _OCR_POS + ")\\s+(\\d+)(?:\\s+(.*))?)?\\s*$");
  const reTail = new RegExp("^\\s*(\\S+)\\s+(" + _OCR_POS + ")\\s+(\\d+)\\s*$");
  const rack = {}, top = {}; let maxm = 0, last = 0;
  for (const line of String(text).split("\n")) {
    if (!line.trim()) continue;
    const m = reNum.exec(line);
    if (m) { const k = +m[1]; last = k; maxm = Math.max(maxm, k); rack[k] = m[2]; if (m[3] && k - 1 >= 1) top[k - 1] = { w: m[3], pos: m[4], sc: +m[5] }; continue; }
    const t = reTail.exec(line);
    if (t && last) top[last] = { w: t[1], pos: t[2], sc: +t[3] };
  }
  const moves = [];
  for (let k = 1; k <= maxm; k++) {
    if (!rack[k] || !top[k]) continue;
    const { letters, freshRack, kept } = _ocrRack(rack[k]);
    const { word, blanks } = _ocrWord(_ocrDeburr(top[k].w));
    const p = _ocrPos(top[k].pos);
    if (!p) continue;
    moves.push({ moveNo: k, rack: letters, freshRack, kept, top: { word, blanks, row: p.row, col: p.col, dir: p.dir, pos: top[k].pos.replace(/\s+/g, ""), score: top[k].sc, words: [{ word, score: top[k].sc }] } });
  }
  return { meta: { mode: "duplicate", withJoker: false }, moves };
}

// Rastérise une page pdf.js en JPEG DÉZOOMÉ pour la Vision IA : bord long plafonné
// à ~1600 px (optimal Claude) et JPEG qualité 0.82 → image bien plus légère que le
// PNG scale:2 (qui dépassait la limite 5 Mo/image de l'API et faisait échouer l'OCR
// des pages « tableau » chargées en encre).
const OCR_MAX_EDGE = 1600;
function pageToOcrImage(page) {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2, OCR_MAX_EDGE / Math.max(base.width, base.height));
  const vp = page.getViewport({ scale: Math.max(0.5, scale) });
  const cv = document.createElement("canvas");
  cv.width = vp.width; cv.height = vp.height;
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);   // fond blanc (JPEG opaque)
  return page.render({ canvasContext: ctx, viewport: vp }).promise.then(() => cv.toDataURL("image/jpeg", 0.82));
}

let _pdfjs = null;
async function ensurePdfjs(onStatus) {
  if (_pdfjs) return _pdfjs;
  onStatus && onStatus("Chargement du moteur PDF…");
  _pdfjs = await import("https://cdn.jsdelivr.net/npm/pdfjs-dist@4.7.76/build/pdf.min.mjs");
  _pdfjs.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.7.76/build/pdf.worker.min.mjs";
  return _pdfjs;
}

// Appel POST à l'Edge Function (pour l'OCR vision : envoi des images).
async function ffscPost(action, body) {
  const url = new URL(FFSC_FN);
  url.searchParams.set("action", action);
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`FFSC ${action}: HTTP ${res.status}`);
  return res.json();
}

// OCR Vision IA : le navigateur rasterise les pages du PDF, l'Edge Function les
// envoie à Claude (vision) qui renvoie les parties structurées.
window.ocrFfscPdf = async function(id, name, cont) {
  const setStatus = (m) => { cont.innerHTML = `<p class="muted">⏳ ${m}</p>`; };
  setStatus("Préparation…");
  try {
    await ensurePdfjs(setStatus);
    setStatus("Téléchargement du PDF…");
    const res = await ffscCall("pdfraw", { id });
    if (!res || !res.b64) { cont.innerHTML = `<p class="muted">PDF indisponible pour ce tournoi.</p>`; return; }
    const bytes = Uint8Array.from(atob(res.b64), c => c.charCodeAt(0));
    const pdf = await _pdfjs.getDocument({ data: bytes }).promise;
    const images = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      setStatus(`Rendu page ${i}/${pdf.numPages}…`);
      const page = await pdf.getPage(i);
      images.push(await pageToOcrImage(page));
    }
    setStatus(`Lecture IA des ${images.length} pages…`);
    const r = await ffscPost("ocr", { id, images });
    if (r.error) { cont.innerHTML = `<p class="muted">❌ ${r.error}</p>`; return; }
    const parties = (r.parties || []);
    if (!parties.length) {
      // Rien de structuré, mais l'IA a peut-être lu du texte → on ouvre l'éditeur
      // prérempli avec ce texte brut pour correction manuelle (au lieu d'abandonner).
      const raw = (r.rawPages || []).filter(t => t && t.trim());
      if (raw.length) {
        const data = { simu: true, ocr: true, player: name || "", tournoi: name || "", _id: String(id),
          parties: raw.map((t, i) => ({ numero: i + 1, meta: { mode: "duplicate", withJoker: false }, moves: [], topTotal: 0, rawText: t, ocrCheck: { ok: false } })) };
        _ffscDataCache[String(id)] = data;
        const w = document.createElement("p");
        w.style.cssText = "margin:2px 0 6px;padding:6px 8px;border-radius:6px;background:#fff3cd;color:#8a6d1a;font-size:.82rem";
        w.textContent = "⚠️ La Vision IA n'a pas su structurer les parties. Le texte lu est affiché dans « ✏️ Corriger l'import » ci-dessous : corrige-le puis clique « Appliquer ».";
        const statusEl = document.createElement("p"); statusEl.className = "muted"; statusEl.style.margin = "2px 0 6px";
        const bodyEl = document.createElement("div");
        cont.innerHTML = ""; cont.append(w, statusEl, bodyEl);
        renderFfscParties(data, bodyEl, statusEl);
        return;
      }
      cont.innerHTML = `<p class="muted">Aucune partie lue par l'IA sur ce PDF.</p>`;
      return;
    }
    const data = { simu: true, ocr: true, player: name || "", tournoi: name || "", parties, _id: String(id) };
    _ffscDataCache[String(id)] = data;
    await persistFavData(String(id), data);   // OCR gravé → ne se relancera plus jamais
    const statusEl = document.createElement("p"); statusEl.className = "muted"; statusEl.style.margin = "2px 0 6px";
    const bodyEl = document.createElement("div");
    cont.innerHTML = "";
    // Avertissement si la Vision IA n'a pas pu garantir la cohérence d'une partie
    // (coups manquants / cumul incohérent après 3 essais).
    const suspects = parties.filter(p => p.ocrCheck && p.ocrCheck.ok === false);
    if (suspects.length) {
      const w = document.createElement("p");
      w.style.cssText = "margin:2px 0 6px;padding:6px 8px;border-radius:6px;background:#fff3cd;color:#8a6d1a;font-size:.82rem";
      w.innerHTML = "⚠️ Cohérence non garantie pour : " + suspects.map(p => {
        const c = p.ocrCheck;
        const det = c.attendus != null && c.coups !== c.attendus ? ` (${c.coups}/${c.attendus} coups)`
                  : (c.cumulAttendu != null && c.cumul !== c.cumulAttendu ? ` (cumul ${c.cumul}≠${c.cumulAttendu})` : "");
        return `partie ${p.numero}${det}`;
      }).join(", ") + " — à revérifier manuellement.";
      cont.append(w);
    }
    cont.append(statusEl, bodyEl);
    renderFfscParties(data, bodyEl, statusEl);
  } catch (e) {
    cont.innerHTML = `<p class="muted">❌ OCR : ${e.message}</p>`;
  }
};

// Convertit un texte (1 ou plusieurs parties) en parties Topissimo, SANS Vision IA.
// Découpe en blocs (saut de page \f, sinon à chaque retour au coup « 1 »).
function textToParties(text) {
  let chunks;
  if (text.includes("\f")) chunks = text.split("\f");
  else {
    chunks = []; let cur = [];
    for (const ln of String(text).split("\n")) {
      if (/^\s*1[.\s]/.test(ln) && cur.some(l => l.trim())) { chunks.push(cur.join("\n")); cur = []; }
      cur.push(ln);
    }
    if (cur.length) chunks.push(cur.join("\n"));
  }
  const out = [];
  for (const c of chunks) {
    const r = parseSimuText(c);
    if (r.moves.length) out.push({ meta: r.meta, moves: r.moves, topTotal: r.moves.reduce((s, m) => s + (m.top.score || 0), 0) });
  }
  return out;
}

// Extrait le texte d'un PDF page par page (pdf.js), en reconstituant les lignes
// par regroupement vertical. Renvoie les objets page (pour rasterisation au repli)
// et le texte de chaque page.
async function pdfTextPages(bytes, setStatus) {
  await ensurePdfjs(setStatus);
  const pdf = await _pdfjs.getDocument({ data: bytes }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const tc = await page.getTextContent();
    const rows = {};
    for (const it of tc.items) {
      const y = Math.round(it.transform[5] / 3) * 3;   // bucket vertical ~3px
      (rows[y] = rows[y] || []).push({ x: it.transform[4], s: it.str });
    }
    const text = Object.keys(rows).map(Number).sort((a, b) => b - a)
      .map(y => rows[y].sort((a, b) => a.x - b.x).map(o => o.s).join(" ").replace(/\s+/g, " ").trim())
      .filter(Boolean).join("\n");
    pages.push({ page, text });
  }
  return { pdf, pages };
}

function fileText(file) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(fr.result);
    fr.onerror = () => rej(new Error("lecture du fichier impossible"));
    fr.readAsText(file);
  });
}
function fileDataURL(file) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(fr.result);
    fr.onerror = () => rej(new Error("lecture du fichier impossible"));
    fr.readAsDataURL(file);
  });
}

// Import d'un PDF/image/txt uploadé, relié au tournoi FISF courant. Tri :
//   • .txt / texte                 → parsé localement (gratuit, instantané) ;
//   • PDF avec texte extractible   → parsé localement (pas de Vision IA) ;
//   • PDF « aplati » (image) / image → Vision IA (action « ocr »).
// Les parties sont persistées dans le favori (ocrData) → réutilisables sans re-traitement.
window.importFfscOcrFiles = async function(fileList) {
  const t = (window._ffscRelierTargets || [])[0];
  if (!t) return;
  const status = $("#ffscOcrStatus");
  const files = Array.from(fileList || []).filter(f =>
    /pdf|image\/|text\/plain/.test(f.type) || /\.(pdf|txt|png|jpe?g|webp|gif|bmp|tiff?)$/i.test(f.name));
  if (!files.length) { status.textContent = "Dépose un PDF, une image ou un fichier texte."; return; }
  const set = (m) => { status.textContent = `⏳ ${m}`; };
  try {
    set("Analyse des fichiers…");
    let parties = [];           // parties obtenues par parsing local (texte)
    const visionImages = [];    // images à envoyer à Vision IA (repli)
    for (const f of files) {
      const isTxt = /text\/plain/.test(f.type) || /\.txt$/i.test(f.name);
      const isPdf = f.type === "application/pdf" || /\.pdf$/i.test(f.name);
      if (isTxt) {
        parties = parties.concat(textToParties(await fileText(f)));
      } else if (isPdf) {
        const { pages } = await pdfTextPages(new Uint8Array(await f.arrayBuffer()), set);
        const fromText = textToParties(pages.map(p => p.text).join("\f"));
        if (fromText.length) {
          parties = parties.concat(fromText);   // PDF texte → parsing local
        } else {
          // PDF aplati (scanné) : on rasterise pour Vision IA.
          for (let i = 0; i < pages.length; i++) {
            set(`Rendu page ${i + 1}/${pages.length}…`);
            visionImages.push(await pageToOcrImage(pages[i].page));
          }
        }
      } else {
        visionImages.push(await fileDataURL(f));   // image → Vision IA
      }
    }
    if (visionImages.length) {
      set(`Lecture IA de ${visionImages.length} image(s)…`);
      const r = await ffscPost("ocr", { id: "upload", images: visionImages });
      if (r.error) { status.textContent = `❌ ${r.error}`; return; }
      parties = parties.concat(r.parties || []);
    }
    if (!parties.length) { status.textContent = "Aucune partie lue — vérifie la mise en forme (voir la note ci-dessus)."; return; }
    parties = parties.map((p, i) => ({ ...p, numero: i + 1 }));   // renumérotation séquentielle
    const id = "ocr-" + t.fisfId;
    const data = { simu: true, ocr: true, player: ffscSavedName() || "", tournoi: t.name || "", parties, _id: id };
    _ffscDataCache[id] = data;
    // Crée (ou met à jour) le favori OCR, lié à la ligne FISF cible.
    let favs = ffscFavs();
    let fav = favs.find(f => f.id === id);
    if (!fav) {
      fav = { id, name: t.name, year: t.year, date: t.date, saison: t.saison || null, fisfIds: [], fisfNeg: 0, lines: [], ocrData: data };
      favs.push(fav);
    } else { fav.ocrData = data; }
    if (!fav.saison && t.saison) fav.saison = t.saison;
    fav.fisfIds = favFisfIds(fav);
    if (!fav.fisfIds.includes(t.fisfId)) {
      fav.fisfIds.push(t.fisfId);
      fav.fisfNeg = (fav.fisfNeg || 0) + (t.neg || 0);
      fav.lines = fav.lines || [];
      fav.lines.push({ fisfId: t.fisfId, name: t.name, neg: t.neg, place: t.place, ffscPartie: null });
    }
    fav.fisfPlace = fav.fisfIds.length === 1 ? t.place : null;
    delete fav.fisfId;
    await patchPlayerSettings({ ffscTournois: favs });
    $("#ffscRelierModal").hidden = true;
    renderFfscFavs();
    renderFfscPalmares();
    importFfscTournoi(id, null, t.name);
  } catch (e) {
    status.textContent = `❌ ${e.message}`;
  }
};

// Après reliage / retour : on s'assure que le favori est listé puis on le
// déplie en place (les parties s'affichent sous sa ligne).
window.importFfscTournoi = function(tournoiId, _btn, _displayName) {
  renderFfscFavs();
  setTimeout(() => expandFav(String(tournoiId)), 30);
};

// Rend la liste des parties d'un tournoi dans les éléments fournis (statusEl,
// bodyEl) — utilisé en accordéon sous chaque ligne de « Mes tournois ».
// ===== Édition manuelle d'un import (repli si la Vision IA se trompe) =====
// Sérialise les parties vers le format texte éditable ré-analysable par
// textToParties : « N tirage MOT position score », le top d'un coup figurant
// sur la ligne du coup SUIVANT (convention FFSC), dernier top sur une ligne sans n°.
function _wordToStr(top) {
  const w = (top.word || "").split("");
  for (const b of (top.blanks || [])) if (w[b] !== undefined) w[b] = "(" + w[b] + ")";
  return w.join("");
}
function _rackToStr(m) {
  // m.rack peut être une chaîne ("AEGRTUY") ou un tableau de lettres.
  const full = Array.isArray(m.rack) ? m.rack.join("") : String(m.rack || "");
  const kept = Array.isArray(m.kept) ? m.kept.join("") : String(m.kept || "");
  if (m.freshRack) return "-" + full;
  if (kept) {
    const rest = full.split("");
    for (const ch of kept) { const j = rest.indexOf(ch); if (j >= 0) rest.splice(j, 1); }
    return kept + "+" + rest.join("");
  }
  return full;
}
function partieToText(p) {
  const M = p.moves || [];
  // Partie non transcrite (Vision IA en échec) : on édite directement le texte brut.
  if (!M.length && p.rawText) return String(p.rawText).trim();
  const lines = [];
  for (let i = 0; i < M.length; i++) {
    const m = M[i];
    if (i === 0) lines.push(`${m.moveNo} ${_rackToStr(m)}`);
    else { const prev = M[i - 1]; lines.push(`${m.moveNo} ${_rackToStr(m)} ${_wordToStr(prev.top)} ${prev.top.pos} ${prev.top.score}`); }
  }
  if (M.length) { const last = M[M.length - 1]; lines.push(`${_wordToStr(last.top)} ${last.top.pos} ${last.top.score}`); }
  return lines.join("\n");
}
function partiesToText(parties) {
  // Chaque partie commence par « 1 … » → textToParties re-découpe automatiquement.
  return (parties || []).map(partieToText).join("\n\n");
}
// Ajoute sous le tableau un éditeur texte pour corriger l'import à la main.
function appendImportEditor(bodyEl, data, id, statusEl) {
  const det = document.createElement("details");
  det.className = "import-editor"; det.style.marginTop = "10px";
  det.innerHTML = `
    <summary style="cursor:pointer;font-size:.85rem;color:var(--petrol)">✏️ Corriger l'import (texte)</summary>
    <p class="muted" style="font-size:.78rem;margin:6px 0">Une ligne par coup : <code>N tirage MOT position score</code> (joker entre parenthèses, ex <code>CUI(V)RAGE</code>). Chaque partie commence par une ligne « 1 … ». Corrige puis « Appliquer ».</p>
    <textarea class="import-edit-ta" style="width:100%;min-height:200px;font-family:monospace;font-size:.8rem;white-space:pre"></textarea>
    <div style="display:flex;gap:8px;align-items:center;margin-top:6px">
      <button class="btn primary small import-apply">Appliquer</button>
      <span class="muted import-edit-status" style="font-size:.8rem"></span>
    </div>`;
  const ta = det.querySelector(".import-edit-ta");
  ta.value = partiesToText(data.parties);
  const st = det.querySelector(".import-edit-status");
  det.querySelector(".import-apply").onclick = async () => {
    const np = textToParties(ta.value);
    if (!np.length) { st.textContent = "❌ Aucune partie reconnue — vérifie le format."; return; }
    np.forEach((p, i) => { p.numero = i + 1; });
    // On conserve les infos non liées aux coups (player, tournoi, etc.).
    data.parties = np;
    _ffscDataCache[id] = data;
    try { await persistFavData(id, data); } catch (e) {}
    st.textContent = `✅ ${np.length} partie(s) enregistrée(s).`;
    renderFfscParties(data, bodyEl, statusEl);   // reconstruit le tableau
  };
  bodyEl.appendChild(det);
}

function renderFfscParties(data, bodyEl, statusEl) {
  const parties = (data && data.parties || []).filter(Boolean);
  const id = String(data._id || "");
  if (!parties.length) {
    if (statusEl) statusEl.textContent = "Aucune partie récupérée pour ce tournoi.";
    if (bodyEl) bodyEl.innerHTML = "";
    return;
  }
  const simu = !!data.simu;
  const fav = ffscFavs().find(f => f.id === id);
  // Négatif total FISF du favori : on agrège les négatifs par ligne. Si une ligne
  // est « non connue », le total l'est aussi (on ne mélange pas connu/inconnu).
  let fisfInfo = "";
  if (fav) {
    const lns = fav.lines || [];
    let favNeg = null, anyUnknown = false;
    if (lns.length) { favNeg = 0; for (const l of lns) { if (l.neg == null) anyUnknown = true; else favNeg += l.neg; } }
    else if (fav.fisfNeg != null) favNeg = fav.fisfNeg;
    if (favNeg != null || anyUnknown) {
      fisfInfo = ` · Négatif total FISF : <strong>${anyUnknown ? fmtFisfNeg(null) : fmtFisfNeg(favNeg)}</strong>${fav.fisfPlace ? ` (place ${fav.fisfPlace})` : ""}`;
    }
  }
  const lineByPartie = {};
  for (const l of ((fav && fav.lines) || [])) if (l.ffscPartie) lineByPartie[l.ffscPartie] = l;
  const partieTag = (p) => {
    const l = lineByPartie[p.numero];
    return l ? ` <span class="muted">· ${escapeHtml(l.name)} (FISF ${fmtFisfNeg(l.neg, { plain: true })})</span>` : "";
  };
  if (statusEl) statusEl.innerHTML = (simu
    ? `${parties.length} partie(s) — tirages & tops officiels (négatif perso à saisir en « Revoir »).`
    : `${data.serie ? "Série " + data.serie + " · " : ""}${parties.length} partie(s).`) + fisfInfo;

  if (simu) {
    bodyEl.innerHTML = `
      <div class="table-wrap"><table>
        <thead><tr><th>Partie</th><th>Total top</th><th>Négatif (saisi)</th><th>Coups</th><th></th></tr></thead>
        <tbody>
          ${parties.map((p, i) => {
            const pn = ffscPicksNegForPartie(id, p);
            return `<tr>
            <td>Partie ${p.numero}${partieTag(p)}</td>
            <td><strong>${p.topTotal ?? "—"}</strong></td>
            <td style="color:${pn && pn.neg < 0 ? "#a02525" : "inherit"}">${pn ? `${pn.neg} <span class="muted">(${pn.entered}/${pn.total})</span>` : "—"}</td>
            <td>${p.moves ? p.moves.length : "—"}</td>
            <td><button class="btn ghost small" onclick="reviewFfscPartie('${id}', ${i})">👁 Revoir / chercher le top</button></td>
          </tr>`;
          }).join("")}
        </tbody>
      </table></div>`;
    appendImportEditor(bodyEl, data, id, statusEl);
    return;
  }

  bodyEl.innerHTML = `
    <div class="table-wrap"><table>
      <thead><tr><th>Partie</th><th>Table</th><th>Score</th><th>Top</th><th>Négatif</th><th></th></tr></thead>
      <tbody>
        ${parties.map((p, i) => {
          const total = p.total != null ? p.total : "—";
          const topT = p.topTotal != null ? p.topTotal : "—";
          const neg = (p.total != null && p.topTotal != null) ? (p.total - p.topTotal) : null;
          return `<tr>
            <td>Partie ${p.numero}${partieTag(p)}</td>
            <td>${p.table ?? "—"}</td>
            <td><strong>${total}</strong></td>
            <td>${topT}</td>
            <td style="color:${neg < 0 ? "#a02525" : "inherit"}">${neg != null ? neg : "—"}</td>
            <td style="white-space:nowrap">
              <button class="btn ghost small" onclick="reviewFfscPartie('${id}', ${i})">👁 Revoir</button>
              <button class="btn ghost small" onclick="showFfscRoute('${id}', ${i})">📋 Feuille de route</button>
            </td>
          </tr>`;
        }).join("")}
      </tbody>
    </table></div>`;
  appendImportEditor(bodyEl, data, id, statusEl);
}

window.reviewFfscPartie = function(tournoiId, idx) {
  const data = _ffscDataCache[String(tournoiId)];
  if (!data || !data.parties || !data.parties[idx]) return;
  const partie = data.parties[idx];
  sessionStorage.setItem("ffscReview", JSON.stringify({
    player: data.player, serie: data.serie, tournoi: data.tournoi,
    tournoiId: data._id || null, partie,
    retour: String(tournoiId).startsWith("direct|") ? "direct" : null,   // ouvert depuis l'onglet En direct
  }));
  // On marque l'URL courante avec le tournoi pour que le retour navigateur (←)
  // revienne à la liste des parties plutôt qu'à l'accueil.
  if (data._id) history.replaceState(null, "", `?ffscTournoi=${encodeURIComponent(data._id)}`);
  location.href = `scrabble/game.html?ffscreview=1`;
};

// Feuille de route d'une partie (coup par coup : mot joué, score, top, négatif).
window.showFfscRoute = function(tournoiId, idx) {
  const data = _ffscDataCache[String(tournoiId)];
  const p = data && data.parties && data.parties[idx];
  if (!p) return;
  $("#ffscRouteTitle").textContent = `📋 Feuille de route — Partie ${p.numero}${p.table != null ? " (table " + p.table + ")" : ""}`;
  const coups = p.coups || [];
  if (!coups.length) {
    $("#ffscRouteBody").innerHTML = `<p class="muted">Feuille de route personnelle indisponible pour ce tournoi (parties officielles sans détail par joueur). Utilise « Revoir » pour rejouer et chercher le top.</p>`;
    $("#ffscRouteModal").hidden = false;
    return;
  }
  const neg = (p.total != null && p.topTotal != null) ? p.total - p.topTotal : null;
  $("#ffscRouteBody").innerHTML = `
    <div class="table-wrap"><table>
      <thead><tr><th>#</th><th>Mot joué</th><th>Score</th><th>Top</th><th>Négatif</th></tr></thead>
      <tbody>
        ${coups.map(c => {
          const isTop = c.status === "top";
          const word = c.word ? escapeHtml(c.word) : `<span class="muted">${c.remark || "—"}</span>`;
          return `<tr${isTop ? "" : ` style="color:#a02525"`}>
            <td>${c.moveNo}</td>
            <td>${word} ${isTop ? "🏆" : ""}</td>
            <td><strong>${c.playerScore ?? "—"}</strong></td>
            <td>${c.topScore ?? "—"}</td>
            <td style="color:${c.neg < 0 ? "#a02525" : "inherit"}">${c.neg || 0}</td>
          </tr>`;
        }).join("")}
      </tbody>
      <tfoot><tr style="font-weight:700;border-top:2px solid rgba(0,0,0,.15)">
        <td colspan="2">Total</td>
        <td>${p.total ?? "—"}</td>
        <td>${p.topTotal ?? "—"}</td>
        <td style="color:${neg < 0 ? "#a02525" : "inherit"}">${neg != null ? neg : "—"}</td>
      </tr></tfoot>
    </table></div>`;
  $("#ffscRouteModal").hidden = false;
};
window.closeFfscRoute = function() { $("#ffscRouteModal").hidden = true; };

// ============================================================
//  Palmarès FISF (par licence) + reliage à un tournoi endirect
// ============================================================
let _ffscPalmares = [];   // [{fisfId,name,date,year,saison,place,neg,serie}]
const _ffscOpenSaisons = new Set();   // saisons dépliées (préservées entre rendus)
window.ffscToggleSaison = function(s, open) {
  if (open) _ffscOpenSaisons.add(s); else _ffscOpenSaisons.delete(s);
};

// Liste des fisfId liés à un favori (gère l'ancien champ fisfId + le nouveau fisfIds[]).
function favFisfIds(f) {
  const a = Array.isArray(f.fisfIds) ? f.fisfIds.slice() : [];
  if (f.fisfId != null && !a.includes(f.fisfId)) a.push(f.fisfId);
  return a;
}
function favHasFisf(fisfId) { return ffscFavs().some(f => favFisfIds(f).includes(fisfId)); }

// Négatif d'une partie déduit des coups saisis par le joueur en « Revoir »
// (players.settings.ffscPicks, clé « idTournoi:numéro »). null si rien saisi.
function ffscPicksNegForPartie(tournoiId, partie) {
  const picks = (playerSettings().ffscPicks || {})[`${tournoiId}:${partie.numero}`];
  if (!picks) return null;
  let neg = 0, entered = 0;
  for (const m of (partie.moves || [])) {
    const p = picks[m.moveNo];
    if (!p) continue;
    const ps = p.zero ? 0 : (p.score || 0);
    neg += -Math.max(0, ((m.top && m.top.score) || 0) - ps);
    entered++;
  }
  return entered ? { neg, entered, total: (partie.moves || []).length } : null;
}

// Affichage d'un négatif FISF : null → « non connu », 0 → « TOP » (aucun point
// perdu), sinon la valeur. {plain:true} pour une version texte (sans HTML).
function fmtFisfNeg(neg, { plain = false } = {}) {
  if (neg == null) return plain ? "non connu" : `<span class="muted">non connu</span>`;
  if (neg === 0) return plain ? "TOP" : `<span style="color:#1f7a34;font-weight:700">TOP</span>`;
  return plain ? String(neg) : `<span style="color:${neg < 0 ? "#a02525" : "inherit"}">${neg}</span>`;
}

// Négatif d'un tournoi (ou d'une ligne interclubs) DÉDUIT des coups saisis en
// « Revoir », si TOUS les coups de toutes les parties concernées sont renseignés.
// Permet de remplacer un négatif FISF « non connu ». null si incomplet/indispo.
function computedNegForFisf(fisfId) {
  const fav = ffscFavs().find(f => favFisfIds(f).includes(fisfId));
  if (!fav) return null;
  const data = fav.data || fav.ocrData;
  const parties = (data && data.parties) || [];
  if (!parties.length) return null;
  // Interclubs : cette ligne FISF ne couvre qu'une partie précise.
  const line = (fav.lines || []).find(l => l.fisfId === fisfId);
  const wanted = (line && line.ffscPartie) ? parties.filter(p => p.numero === line.ffscPartie) : parties;
  if (!wanted.length) return null;
  let total = 0;
  for (const p of wanted) {
    const pn = ffscPicksNegForPartie(fav.id, p);
    if (!pn || pn.entered < pn.total) return null;   // partie incomplète → non fiable
    total += pn.neg;
  }
  return total;
}

window.loadFfscPalmares = async function() {
  const licence = (ffscSavedLicence() || $("#ffscLicence").value || "").trim();
  const status = $("#ffscPalmaresStatus");
  if (!licence) { status.textContent = "Saisis et enregistre d'abord ton n° de licence."; return; }
  status.textContent = "Chargement de ton palmarès FISF…";
  $("#ffscPalmaresBtn").disabled = true;
  try {
    const data = await ffscCall("fisf", { licence });
    _ffscPalmares = (data.tournois || []);
    status.textContent = `${data.player || ""} — ${_ffscPalmares.length} tournois.`;
    // On mémorise le nom officiel (FISF) → sert à l'import endirect (négatifs)
    // sans que le joueur ait à le retaper.
    if (data.player && data.player !== playerSettings().ffscName) {
      try { await patchPlayerSettings({ ffscName: data.player }); } catch (e) {}
    }
    renderFfscPalmares();
    renderFfscFavs();   // recalcule les saisons des favoris via le palmarès chargé
  } catch (e) {
    status.textContent = `❌ ${e.message}`;
  } finally {
    $("#ffscPalmaresBtn").disabled = false;
  }
};

function renderFfscPalmares() {
  const list = $("#ffscPalmaresList");
  if (!_ffscPalmares.length) { list.innerHTML = `<p class="muted">Aucun tournoi.</p>`; return; }
  // Groupe par saison (décroissant). On ignore les lignes agrégées sans place
  // réelle (place 0 → « — », ex. l'entrée parent « Interclubs »).
  const bySaison = {};
  for (const t of _ffscPalmares) {
    if (!t.place) continue;
    const s = t.saison || "Autres";
    (bySaison[s] = bySaison[s] || []).push(t);
  }
  if (!Object.keys(bySaison).length) { list.innerHTML = `<p class="muted">Aucun tournoi avec place.</p>`; return; }
  const saisons = Object.keys(bySaison).sort((a, b) => (a < b ? 1 : -1));
  // Conserve la/les saison(s) ouverte(s) entre deux rendus (sinon on retombe
  // toujours sur la première). Par défaut, on ouvre la plus récente.
  if (!_ffscOpenSaisons.size && saisons.length) _ffscOpenSaisons.add(saisons[0]);
  list.innerHTML = saisons.map((s) => `
    <details ${_ffscOpenSaisons.has(s) ? "open" : ""} style="margin-bottom:8px"
      ontoggle="ffscToggleSaison(${JSON.stringify(s).replace(/"/g, "&quot;")}, this.open)">
      <summary style="cursor:pointer;font-weight:700;padding:6px 0">${s} <span class="muted" style="font-weight:400">(${bySaison[s].length})</span></summary>
      <div class="table-wrap"><table>
        <thead><tr><th>Date</th><th>Tournoi</th><th>Place</th><th>Négatif</th><th></th></tr></thead>
        <tbody>
          ${bySaison[s].map(t => {
            const linked = favHasFisf(t.fisfId);
            let negCell;
            if (t.neg != null) negCell = fmtFisfNeg(t.neg);
            else {
              const c = computedNegForFisf(t.fisfId);   // « non connu » → calcul depuis les coups saisis
              negCell = c != null ? `${fmtFisfNeg(c)} <span class="muted">(saisi)</span>` : fmtFisfNeg(null);
            }
            return `<tr>
              <td style="white-space:nowrap">${t.date}</td>
              <td>${escapeHtml(t.name)}</td>
              <td>${t.place || "—"}</td>
              <td>${negCell}</td>
              <td style="white-space:nowrap">${linked
                ? `<span class="muted">✅ relié</span> <button class="btn ghost small" title="Délier" onclick="unlinkFfscPalmares(${t.fisfId})">✖</button>`
                : `<button class="btn ghost small" onclick="openFfscRelier(${t.fisfId})">🔗 Relier</button>`}</td>
            </tr>`;
          }).join("")}
        </tbody>
      </table></div>
    </details>`).join("");
}

// Index daté des tournois ffsc.fr, mis en cache par année (tournois_ffsc).
const _ffscByYear = {};
async function ffscYearList(year) {
  if (!year) return [];
  if (_ffscByYear[year]) return _ffscByYear[year];
  const d = await ffscCall("tournois_ffsc", { annee: year });
  _ffscByYear[year] = d.tournois || [];
  return _ffscByYear[year];
}

window.openFfscRelier = async function(fisfId) {
  const t = _ffscPalmares.find(x => x.fisfId === fisfId);
  if (!t) return;
  window._ffscRelierTargets = [t];
  window._ffscRelierList = [];
  $("#ffscRelierTitle").textContent = `🔗 Relier « ${t.name.slice(0, 60)}${t.name.length > 60 ? "…" : ""} »`;
  $("#ffscRelierSub").textContent = `${t.saison} · joué le ${t.date} — tournois FFSC du même jour ⭐. Pour les interclubs, relie chaque ligne (P1, P2…) au même tournoi : elles seront regroupées.`;
  $("#ffscRelierModal").hidden = false;
  const _link = $("#ffscRelierLink"); if (_link) _link.value = "";
  const _ls = $("#ffscRelierLinkStatus"); if (_ls) _ls.textContent = "";
  $("#ffscRelierList").innerHTML = `<p class="muted">Chargement des tournois de ${t.year}…</p>`;
  try {
    window._ffscRelierList = await ffscYearList(t.year);
  } catch (e) {
    $("#ffscRelierList").innerHTML = `<p class="muted">❌ ${e.message}</p>`;
    return;
  }
  renderFfscRelierCandidates();
};

window.renderFfscRelierCandidates = function() {
  const t = (window._ffscRelierTargets || [])[0];
  const all = window._ffscRelierList || [];
  if (!t) return;
  // On ne propose QUE les tournois FFSC du même jour (⭐). Les autres jours ne sont
  // jamais le bon tournoi et noyaient la liste ; pour les cas absents du calendrier
  // daté (Championnats du monde, id string…), on passe par « Recherche avec l'ID ».
  const items = all.filter(x => x.date === t.date)
    .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  const list = $("#ffscRelierList");
  if (!items.length) {
    list.innerHTML = `<p class="muted">Aucun tournoi FFSC le ${t.date}. Utilise « Recherche avec l'ID du tournoi » ci-dessous.</p>`;
    return;
  }
  list.innerHTML = items.map(x => `
    <button class="btn ghost small" style="text-align:left"
      onclick="confirmFfscRelier(${x.id})">
      ⭐ ${escapeHtml(x.name)} <span class="muted">${x.date || ""}</span>
    </button>`).join("");
};

window.confirmFfscRelier = async function(ffscId) {
  const t = (window._ffscRelierTargets || [])[0];
  if (!t) return;
  const id = String(ffscId);
  const src = (window._ffscRelierList || []).find(x => String(x.id) === id);
  const name = src ? src.name : t.name;
  // Interclubs uniquement : un joueur ne joue pas forcément toutes les parties,
  // donc on lui demande À QUELLE partie du tournoi FFSC correspond cette ligne.
  const isInterclubs = /interclub/i.test(name) || /interclub/i.test(t.name || "");
  if (!isInterclubs) { finalizeFfscRelier(id, name, null); return; }

  const list = $("#ffscRelierList");
  list.innerHTML = `<p class="muted">Chargement des parties du tournoi…</p>`;
  let data = null;
  try { data = await fetchFfscData(id, name, null); } catch (e) {}
  const parties = (data && data.parties) || [];
  if (!parties.length) {
    list.innerHTML = `<p class="muted">⚠️ Aucune partie publiée par la FFSC pour ce tournoi — reliage impossible. (Réessaie : le serveur FFSC est parfois temporairement indisponible.)</p>`;
    return;
  }
  if (parties.length === 1) { finalizeFfscRelier(id, name, parties[0].numero); return; }
  // Étape 2 : choix de la partie correspondant à cette ligne FISF.
  $("#ffscRelierSub").textContent = `À quelle partie de « ${name} » correspond « ${t.name} » ?`;
  list.innerHTML = parties.map(p => `
    <button class="btn ghost small" style="text-align:left"
      onclick="finalizeFfscRelier('${id}', ${JSON.stringify(name).replace(/"/g, "&quot;")}, ${p.numero})">
      Partie ${p.numero} <span class="muted">— top ${p.topTotal ?? "?"}, ${p.moves ? p.moves.length : "?"} coups</span>
    </button>`).join("");
};

window.finalizeFfscRelier = async function(id, name, ffscPartie) {
  const t = (window._ffscRelierTargets || [])[0];
  if (!t) return;
  const favs = ffscFavs();
  // Identité d'un favori = id FFSC + DATE du tournoi FISF. On ne FUSIONNE que le
  // MÊME événement à la même date (interclubs : plusieurs lignes P1/P2/P3 → même
  // tournoi FFSC). Les id numériques FFSC pouvant se répéter d'une saison à
  // l'autre, deux tournois de dates différentes partageant un id deviennent des
  // favoris DISTINCTS (clé composite id#date), sinon l'un absorbe l'autre.
  let fav = favs.find(f => f.id === id && f.date === t.date);
  let favId = id;
  if (!fav && favs.some(f => f.id === id)) favId = `${id}#${t.date || t.year}`;
  if (!fav) {
    fav = favs.find(f => f.id === favId);
    if (!fav) {
      fav = { id: favId, ffscId: id, name, year: t.year, date: t.date, saison: t.saison || null, fisfIds: [], fisfNeg: 0, lines: [] };
      favs.push(fav);
    }
  }
  if (!fav.saison && t.saison) fav.saison = t.saison;
  fav.fisfIds = favFisfIds(fav);
  fav.lines = fav.lines || [];
  if (!fav.fisfIds.includes(t.fisfId)) {
    fav.fisfIds.push(t.fisfId);
    fav.fisfNeg = (fav.fisfNeg || 0) + (t.neg || 0);
    fav.lines.push({ fisfId: t.fisfId, name: t.name, neg: t.neg, place: t.place, ffscPartie: ffscPartie || null });
  } else if (ffscPartie) {
    const ln = fav.lines.find(l => l.fisfId === t.fisfId);
    if (ln) ln.ffscPartie = ffscPartie;
  }
  fav.fisfPlace = fav.fisfIds.length === 1 ? t.place : null;
  delete fav.fisfId;
  await patchPlayerSettings({ ffscTournois: favs });
  $("#ffscRelierModal").hidden = true;
  renderFfscFavs();
  renderFfscPalmares();
  importFfscTournoi(fav.id, null, name);
};

// Repli manuel : relier via un lien endirect (ou un tournoi_id brut), pour les
// tournois absents du calendrier daté (ex. Championnats du monde « cdm2023elite »).
window.confirmFfscRelierLink = function() {
  const raw = ($("#ffscRelierLink").value || "").trim();
  const status = $("#ffscRelierLinkStatus");
  if (!raw) { status.textContent = "Colle un lien ou un tournoi_id."; return; }
  const m = /tournoi_id=([^&\s]+)/.exec(raw);
  const id = m ? m[1] : (/^[\w-]+$/.test(raw) ? raw : null);
  if (!id) { status.textContent = "Lien non reconnu (attendu : …tournoi_id=XXX… ou un id)."; return; }
  confirmFfscRelier(id);
};

window.closeFfscRelier = function() { $("#ffscRelierModal").hidden = true; };

window.delMyTournoi = async function(resultId) {
  if (!confirm("Supprimer ce résultat de ton historique ? (Ne supprime PAS la partie elle-même ni ton score au classement)")) return;
  await sb.from("prepared_game_results").delete().eq("id", resultId);
  clearStatsCache();
  loadMyGames();
};
window.delMyTraining = async function(id) {
  if (!confirm("Supprimer cet entraînement de ton historique ?")) return;
  await sb.from("training_games").delete().eq("id", id);
  clearStatsCache();
  loadMyGames();
};

// ============================================================
//  Cache d'egress : les grosses lectures (details, historiques) ne changent pas
//  pendant une session sur l'index (on joue sur game.html, un retour recharge la
//  page → cache vidé). On mémorise donc les réponses pour ne pas re-télécharger à
//  chaque bascule d'onglet. Vidé par clearStatsCache() après une action admin.
// ============================================================
let _egressCache = {};
async function cachedQuery(key, fn) {
  if (key in _egressCache) return _egressCache[key];
  const v = await fn();
  _egressCache[key] = v;
  return v;
}
function clearStatsCache() { _egressCache = {}; }

// ============================================================
//  Mes stats personnelles (Phase H — onglet dédié)
// ============================================================
async function loadMyStats() {
  const body = $("#myStatsBody");
  if (!state.currentPlayerId) { body.innerHTML = `<p class="muted">Connecte-toi.</p>`; return; }
  const pid = +state.currentPlayerId;

  body.innerHTML = `<p class="muted">⏳ Calcul…</p>`;
  const { modeDisplayName } = await import("./scrabble/engine.js?v=520");

  // Tournois « démo » à EXCLURE des stats (résultats importés FFSC, hors Topissimo).
  const _tlist = await cachedQuery("tournaments", () => sb.from("tournaments").select("id,name").then(r => r.data || []));
  const demoIds = new Set(_tlist.filter(t => /d[ée]mo/i.test(t.name || "")).map(t => t.id));

  // 1) Mes parties tournoi (hors démo). Colonnes EXPLICITES (pas de `diagnostics`,
  //    gros journal de debug jamais lu → économise beaucoup d'egress).
  const tourRaw = await cachedQuery(`my:tour:${pid}`, () => sb.from("prepared_game_results")
    .select("player_id, prepared_game_id, sum_neg, total_time_seconds, finished_at, summary, prepared_games(id,name,mode,with_joker,created_at,time_per_move,tournament_id)")
    .eq("player_id", pid).then(r => r.data || []));
  const tour = tourRaw.filter(r => !demoIds.has(r.prepared_games?.tournament_id));

  // 2) Tous mes entraînements.
  const train = await cachedQuery(`my:train:${pid}`, () => sb.from("training_games")
    .select("id, mode, with_joker, time_per_move, sum_neg, total_score, total_time_seconds, created_at, history")
    .eq("player_id", pid).then(r => r.data || []));

  if ((tour || []).length === 0 && (train || []).length === 0) {
    body.innerHTML = `<p class="muted">Aucune partie jouée pour l'instant. Lance une partie ou un entraînement !</p>`;
    return;
  }

  // Résumé compact d'un résultat tournoi (mv=coups joués, tp=coups topés, ab=abandon)
  // et détection d'abandon d'un entraînement (via son history).
  const sm = r => (r.summary && typeof r.summary === "object") ? r.summary : { mv: [], tp: [], ab: false };
  const isAbandoned = h => Array.isArray(h) && h.length > 0 && h[0]?.abandonedGame === true;

  // ===== Streak inter-parties tournoi =====
  // Ordre chronologique (finished_at d'abord), comme les Stats du club.
  const tourSorted = [...(tour || [])].sort((a, b) => {
    const da = a.finished_at || a.prepared_games?.created_at || "";
    const db = b.finished_at || b.prepared_games?.created_at || "";
    return da.localeCompare(db);
  });
  let cur = 0, maxStreak = 0;
  for (const r of tourSorted) {
    const s = sm(r);
    const tpSet = new Set(s.tp || []);
    for (const n of [...(s.mv || [])].sort((a, b) => a - b)) {
      if (tpSet.has(n)) { cur++; if (cur > maxStreak) maxStreak = cur; }
      else cur = 0;
    }
  }
  // Série EN COURS (tournoi) : tops consécutifs à la fin du parcours chronologique.
  const tourCurStreak = cur;

  // ===== Solos & anti-solos =====
  // Solo    = je suis le SEUL à avoir topé un coup, parmi ≥2 joueurs l'ayant joué.
  // Anti-solo = je suis le SEUL à NE PAS avoir topé un coup, parmi ≥2 joueurs.
  // Calcul délégué à computeSoloCounts() — SOURCE UNIQUE partagée avec les « Stats
  // du club », pour que les deux écrans affichent le même nombre. (L'ancien calcul
  // local divergeait : il n'excluait pas l'admin — un test admin ayant topé le coup
  // annulait le solo — et n'était pas paginé, donc tronqué au-delà de 1000 lignes.)
  let mySolos = 0, myAntiSolos = 0;
  if (tour && tour.length) {
    const _detailed = await loadDetailedResults();
    const _sc = await computeSoloCounts(_detailed);
    mySolos = _sc.soloCount[pid] || 0;
    myAntiSolos = _sc.antiSoloCount[pid] || 0;
  }

  const fmtT = (s) => !isFinite(s) || !s ? "—" : `${Math.floor(s/60)}:${String(s%60).padStart(2,"0")}`;

  // ===== Catégorisation (Normal 120s / Blitz / Joker / 7 et 8 joker / …) =====
  const catOf = (mode, joker, tpm) => {
    const m = mode || "duplicate";
    if (m === "blitz") return { key: "blitz", label: "Blitz" };
    if (m === "duplicate" && !joker) return Number(tpm) === 60
      ? { key: "blitz", label: "Blitz" }
      : { key: "normal", label: "Normal (120s)" };
    return { key: (joker ? "j_" : "") + m, label: modeDisplayName(m, joker) };
  };
  const mkRec = (sumNeg, time, ab, mode, joker, tpm) => ({
    neg: sumNeg || 0, time: time || 0, cat: catOf(mode, joker, tpm),
    abandoned: !!ab, isTop: (sumNeg || 0) === 0 && !ab,
  });
  // On ne compte que les parties RÉELLEMENT jouées (avec des coups) : on écarte les
  // fiches vides (ex. import démo, ou partie ouverte puis quittée sans jouer).
  // Tournoi : via summary (mv/ab) ; entraînement : via history.
  const hasMoves = a => Array.isArray(a) && a.length > 0;
  const tourRecs  = (tour  || []).filter(r => hasMoves(sm(r).mv))
    .map(r => mkRec(r.sum_neg, r.total_time_seconds, sm(r).ab, r.prepared_games?.mode, r.prepared_games?.with_joker, r.prepared_games?.time_per_move));
  const trainRecs = (train || []).filter(t => hasMoves(t.history))
    .map(t => mkRec(t.sum_neg, t.total_time_seconds, isAbandoned(t.history), t.mode, t.with_joker, t.time_per_move));

  // ===== Série de tops (chronologique) =====
  // Renvoie { max, cur } : plus longue série de tops, et série EN COURS (les tops
  // consécutifs qui courent encore à la fin du parcours chronologique).
  const streakOf = (sorted, getMoves) => {
    let cur = 0, max = 0;
    for (const g of sorted) for (const m of (getMoves(g) || []).slice().sort((a, b) => a.moveNo - b.moveNo)) {
      if (m.status === "top") { cur++; if (cur > max) max = cur; } else cur = 0;
    }
    return { max, cur };
  };
  const trainSorted = [...(train || [])].sort((a, b) => (a.created_at || "").localeCompare(b.created_at || ""));
  const _trainStk = streakOf(trainSorted, g => g.history);
  const trainStreak = _trainStk.max, trainCurStreak = _trainStk.cur;
  // (tour : maxStreak déjà calculé plus haut sur tourSorted)

  // ===== Agrégats par colonne =====
  const V = "margin:0;font-size:1.5rem;font-weight:700;color:var(--petrol-dark)";
  const fmtNeg = v => v == null ? "—" : (v > 0 ? "+" : "") + v.toFixed(1);
  const tabBase   = "padding:3px 11px;border:1px solid rgba(0,46,68,.12);border-radius:999px;background:#eef2f4;color:var(--ink-soft);font-weight:600;font-size:.78rem;cursor:pointer";
  const tabActive = "padding:3px 11px;border:1px solid var(--petrol);border-radius:999px;background:var(--petrol);color:#fff;font-weight:700;font-size:.78rem;cursor:pointer";

  const colStats = (recs) => {
    const jouees = recs.length;
    const auTop = recs.filter(r => r.isTop).length;
    const nonAb = recs.filter(r => !r.abandoned);
    const times = nonAb.filter(r => r.time > 0).map(r => r.time);
    const best = times.length ? Math.min(...times) : 0;
    const worst = times.length ? Math.max(...times) : 0;
    const byCat = {};
    for (const r of nonAb) (byCat[r.cat.key] ||= { label: r.cat.label, negs: [] }).negs.push(r.neg);
    const avg = arr => arr.length ? arr.reduce((s, x) => s + x, 0) / arr.length : null;
    const order = k => (k === "normal" ? 0 : k === "blitz" ? 1 : 9);
    const keys = Object.keys(byCat).sort((a, b) => order(a) - order(b) || byCat[a].label.localeCompare(byCat[b].label));
    const tabs = [{ label: "Général", v: avg(nonAb.map(r => r.neg)) },
      ...keys.map(k => ({ label: byCat[k].label, v: avg(byCat[k].negs) }))];
    return { jouees, auTop, best, worst, tabs };
  };
  const sTour = colStats(tourRecs);
  const sTrain = colStats(trainRecs);

  // % de tops = coups au top / coups joués (au niveau du COUP, pas de la partie).
  // Tournoi : depuis summary (tp/mv). Entraînement : depuis history (status).
  let tourTops = 0, tourMoves = 0;
  for (const r of (tour || [])) { const s = sm(r); tourTops += (s.tp || []).length; tourMoves += (s.mv || []).length; }
  const tourTopsPct = tourMoves ? Math.round(tourTops / tourMoves * 100) : null;
  let trainTops = 0, trainMoves = 0;
  for (const t of (train || [])) for (const m of (t.history || [])) { trainMoves++; if (m.status === "top") trainTops++; }
  const trainTopsPct = trainMoves ? Math.round(trainTops / trainMoves * 100) : null;

  const negCard = (prefix, tabs) => {
    const btns = tabs.map((t, i) => `<button class="negtab-btn" data-neg="${prefix}" data-negv="${t.v == null ? "" : fmtNeg(t.v)}" style="${i === 0 ? tabActive : tabBase}">${escapeHtml(t.label)}</button>`).join("");
    return `<div class="t-stat-card"><h3>Négatif moyen / partie</h3>
      <div style="display:flex;flex-wrap:wrap;gap:4px;margin:6px 0 10px">${btns}</div>
      <p class="neg" style="margin:0;font-size:1.5rem;font-weight:700" id="${prefix}-negval">${fmtNeg(tabs[0].v)}</p></div>`;
  };
  // Carte scindée en deux moitiés : gauche (fond neutre) / droite (rouge).
  const splitCard = (lLab, lVal, rLab, rVal) => `
    <div class="t-stat-card" style="padding:0;overflow:hidden;display:flex">
      <div style="flex:1;padding:14px 16px">
        <h3 style="margin:0 0 4px">${lLab}</h3>
        <p style="margin:0;font-size:1.5rem;font-weight:700;color:var(--petrol-dark)">${lVal}</p></div>
      <div style="flex:1;padding:14px 16px;background:#fbe6e6;border-left:1px solid rgba(0,46,68,.06)">
        <h3 style="margin:0 0 4px">${rLab}</h3>
        <p style="margin:0;font-size:1.5rem;font-weight:700;color:#c8202a">${rVal}</p></div>
    </div>`;
  // Carte scindée « séries de tops » : série en cours (gauche) / record (droite, ambre).
  const streakSplit = (curV, maxV) => {
    const unit = v => `${v} coup${v > 1 ? "s" : ""}`;
    return `
    <div class="t-stat-card" style="padding:0;overflow:hidden;display:flex">
      <div style="flex:1;padding:14px 16px">
        <h3 style="margin:0 0 4px">🔥 Série de tops en cours</h3>
        <p style="margin:0;font-size:1.5rem;font-weight:700;color:var(--petrol-dark)">${unit(curV)}</p></div>
      <div style="flex:1;padding:14px 16px;background:#fdf3dd;border-left:1px solid rgba(0,46,68,.06)">
        <h3 style="margin:0 0 4px">🏅 Plus longue série</h3>
        <p style="margin:0;font-size:1.5rem;font-weight:700;color:#a8730c">${unit(maxV)}</p></div>
    </div>`;
  };
  const colHTML = (emoji, title, s, streak, prefix, topsPct, soloSplit, wrapBg, curStreak) => `
    <div style="display:flex;flex-direction:column;gap:12px;padding:16px;border-radius:16px;background:${wrapBg}">
      <h2 style="margin:0">${emoji} ${title}</h2>
      <div class="t-stat-card"><h3>Parties jouées</h3><p style="${V}">${s.jouees}</p></div>
      <div class="t-stat-card"><h3>Parties au top</h3><p style="${V}">${s.auTop}</p></div>
      <div class="t-stat-card"><h3>% de tops trouvés</h3><p style="${V}">${topsPct == null ? "—" : topsPct + "%"}</p></div>
      ${negCard(prefix, s.tabs)}
      ${soloSplit || ""}
      ${splitCard("⏱ Meilleur temps", fmtT(s.best), "🐢 Plus mauvais temps", fmtT(s.worst))}
      ${streakSplit(curStreak || 0, streak)}
    </div>`;

  const soloSplit = splitCard("Solos", mySolos, "Anti-solos", myAntiSolos);

  body.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:20px;align-items:start">
      ${colHTML("🏆", "Tournoi", sTour, maxStreak, "negt", tourTopsPct, soloSplit, "#e7eff4", tourCurStreak)}
      ${colHTML("🎯", "Entraînement", sTrain, trainStreak, "nege", trainTopsPct, "", "#eef3ea", trainCurStreak)}
    </div>`;

  // Bascule des onglets « négatif moyen »
  body.querySelectorAll(".negtab-btn").forEach(btn => {
    btn.onclick = () => {
      const prefix = btn.dataset.neg;
      body.querySelectorAll(`.negtab-btn[data-neg="${prefix}"]`).forEach(b => b.setAttribute("style", b === btn ? tabActive : tabBase));
      const val = $(`#${prefix}-negval`);
      if (val) val.textContent = btn.dataset.negv || "—";
    };
  });
}

// ============================================================
//  Classement
// ============================================================
if ($("#rkRef")) {
  $("#rkRef").value = today();
  ["rkPeriod", "rkRef", "rkMode"].forEach(id => $("#" + id).onchange = loadRanking);
  $("#rkPeriod").addEventListener("change", () => {
    const lab = $("#rkRefWrap label");
    if ($("#rkPeriod").value === "session") lab.textContent = "Date de la soirée";
    else lab.textContent = "Date de référence";
  });
}

async function loadRanking() {
  const period = $("#rkPeriod").value;
  const ref = $("#rkRef").value || today();
  const [start, end] = periodBounds(period, ref);

  const { data: games, error: gErr } = await sb.from("games").select("*")
    .gte("played_on", start).lte("played_on", end);
  if (gErr) return alert(gErr.message);
  const gameIds = (games || []).map(g => g.id);

  const periodLabel = {
    session: `Soirée du ${ref}`,
    week: `Semaine du ${start} au ${end}`,
    month: `Mois de ${start.slice(0,7)}`,
    year: `Année ${start.slice(0,4)}`,
    all: "Tout l'historique",
  }[period];
  $("#rkPeriodLabel").textContent = `${periodLabel} — ${gameIds.length} partie(s)`;

  if (gameIds.length === 0) {
    $("#rkStats").innerHTML = "";
    $("#podiumWrap").innerHTML = "";
    $("#rkBody").innerHTML = `<tr><td colspan="8" class="muted">Aucune partie sur cette période.</td></tr>`;
    state.lastRanking = [];
    return;
  }

  const { data: resultsRaw, error: rErr } = await sb.from("results")
    .select("*, players(name)")
    .in("game_id", gameIds);
  if (rErr) return alert(rErr.message);
  const results = excludeAdminRows(resultsRaw);

  const gameById = Object.fromEntries(games.map(g => [g.id, g]));
  const byGame = {};
  for (const r of results || []) (byGame[r.game_id] ||= []).push(r);

  const stats = {};
  for (const [gid, rows] of Object.entries(byGame)) {
    const g = gameById[gid];
    const sorted = [...rows].sort((a,b) => b.score - a.score);
    sorted.forEach((r, rank) => {
      const s = stats[r.player_id] ||= {
        id: r.player_id, name: r.players.name,
        games: 0, sum_neg: 0, points: 0, sum_pct: 0,
        missed: 0, time: 0, time_count: 0,
      };
      s.games++;
      s.sum_neg += r.score - g.top_score;
      s.points += rank < POINTS.length ? POINTS[rank] : 0;
      if (g.top_score > 0) s.sum_pct += 100 * r.score / g.top_score;
      s.missed += r.missed_moves || 0;
      if (r.time_seconds) { s.time += r.time_seconds; s.time_count++; }
    });
  }

  const list = Object.values(stats).map(s => ({
    ...s,
    avg_pct: s.games ? +(s.sum_pct / s.games).toFixed(2) : 0,
    avg_time: s.time_count ? Math.round(s.time / s.time_count) : null,
  }));

  const mode = $("#rkMode").value;
  if (mode === "sum_neg") list.sort((a,b) => b.sum_neg - a.sum_neg);
  else if (mode === "points") list.sort((a,b) => b.points - a.points);
  else list.sort((a,b) => b.avg_pct - a.avg_pct);

  state.lastRanking = list;
  state.lastRankingMeta = { period: periodLabel, start, end };

  renderRankingStats(list, results, gameIds.length);
  renderPodium(list, mode);

  const me = +state.currentPlayerId || 0;
  $("#rkBody").innerHTML = list.map((p, i) => {
    const rankClass = i === 0 ? 'gold' : i === 1 ? 'silver' : i === 2 ? 'bronze' : '';
    return `
    <tr class="${p.id === me ? 'me' : ''} clickable" onclick="openPlayerModal(${p.id})">
      <td><span class="rank-badge ${rankClass}">${i+1}</span></td>
      <td><strong>${escapeHtml(p.name)}</strong>${p.id === me ? ' <span class="muted">(toi)</span>' : ''}</td>
      <td>${p.games}</td>
      <td class="neg">${p.sum_neg}</td>
      <td><strong>${p.points}</strong></td>
      <td>${p.avg_pct}%</td>
      <td>${p.missed}</td>
      <td>${fmtTime(p.avg_time)}</td>
    </tr>`;
  }).join("") || `<tr><td colspan="8" class="muted">Aucun résultat.</td></tr>`;
}

function renderRankingStats(list, allResults, nbGames) {
  if (!list.length) { $("#rkStats").innerHTML = ""; return; }
  const totalPlayers = list.length;
  const bestScore = Math.max(...allResults.map(r => r.score));
  const bestPlayer = allResults.find(r => r.score === bestScore);
  const clubAvgPct = (list.reduce((a,p) => a + p.avg_pct * p.games, 0) /
                     list.reduce((a,p) => a + p.games, 0)).toFixed(1);
  $("#rkStats").innerHTML = `
    <div class="stat"><div class="label">Parties</div><div class="value">${nbGames}</div></div>
    <div class="stat"><div class="label">Joueurs</div><div class="value">${totalPlayers}</div></div>
    <div class="stat"><div class="label">Meilleur score</div><div class="value">${bestScore}</div><div class="muted" style="font-size:.75rem">${escapeHtml(bestPlayer.players.name)}</div></div>
    <div class="stat"><div class="label">% moyen club</div><div class="value">${clubAvgPct}%</div></div>
  `;
}

function renderPodium(list, mode) {
  const wrap = $("#podiumWrap");
  if (!list.length) { wrap.innerHTML = ""; return; }
  const top3 = list.slice(0, 3);
  const medals = ["🥇", "🥈", "🥉"];
  const order = [1, 0, 2];
  const valueOf = p => mode === "sum_neg" ? p.sum_neg
                    : mode === "points"  ? p.points
                    : p.avg_pct + "%";
  const labelOf = () => mode === "sum_neg" ? "Σ négatifs"
                    : mode === "points"  ? "points"
                    : "% moyen";

  wrap.innerHTML = `
    <div class="podium">
      ${order.map(i => {
        const p = top3[i];
        if (!p) return `<div></div>`;
        const cls = i === 0 ? "p1" : i === 1 ? "p2" : "p3";
        return `
          <div class="podium-spot ${cls} clickable" onclick="openPlayerModal(${p.id})">
            <div class="podium-medal">${medals[i]}</div>
            <div class="podium-name">${escapeHtml(p.name)}</div>
            <div class="podium-score ${mode==='sum_neg' ? 'neg' : ''}">${valueOf(p)}</div>
            <div class="podium-meta">${labelOf()} · ${p.games} partie${p.games>1?'s':''}</div>
          </div>`;
      }).join("")}
    </div>`;
}

// ============================================================
//  Export CSV
// ============================================================
if ($("#rkExport")) $("#rkExport").onclick = () => {
  if (!state.lastRanking.length) return alert("Rien à exporter.");
  const headers = ["Rang","Joueur","Parties","Somme négatifs","Points","% moyen","Coups ratés","Temps moyen (s)"];
  const rows = state.lastRanking.map((p, i) => [
    i+1, p.name, p.games, p.sum_neg, p.points, p.avg_pct, p.missed, p.avg_time || ""
  ]);
  const csv = [headers, ...rows]
    .map(row => row.map(v => `"${String(v).replace(/"/g,'""')}"`).join(";"))
    .join("\n");
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }); // BOM pour Excel
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const safeLabel = (state.lastRankingMeta.period || "classement").replace(/[^a-z0-9]+/gi, "_");
  a.href = url;
  a.download = `garenna_${safeLabel}.csv`;
  a.click();
  URL.revokeObjectURL(url);
};

// ============================================================
//  Modal détail joueur
// ============================================================
window.openPlayerModal = async function(playerId) {
  const player = state.players.find(p => p.id === playerId);
  if (!player) return;

  const { data: rows } = await sb.from("results")
    .select("*, games(played_on, session_no, game_no, top_score, notes)")
    .eq("player_id", playerId);

  const sorted = (rows || []).map(r => ({
    ...r,
    neg: r.score - r.games.top_score,
    pct: r.games.top_score > 0 ? 100 * r.score / r.games.top_score : 0,
    date: r.games.played_on,
  })).sort((a,b) => a.date.localeCompare(b.date) || a.games.session_no - b.games.session_no || a.games.game_no - b.games.game_no);

  if (!sorted.length) {
    $("#playerModalBody").innerHTML = `
      <div class="player-header">
        <div class="player-avatar">${initials(player.name)}</div>
        <div><div class="player-name">${escapeHtml(player.name)}</div></div>
      </div>
      <p class="muted">Aucune partie enregistrée pour ce joueur.</p>`;
    $("#playerModal").hidden = false;
    return;
  }

  const totalGames = sorted.length;
  const avgPct = (sorted.reduce((a,r) => a + r.pct, 0) / totalGames).toFixed(1);
  const bestScore = Math.max(...sorted.map(r => r.score));
  const bestNeg = Math.max(...sorted.map(r => r.neg));
  const sumNeg = sorted.reduce((a,r) => a + r.neg, 0);
  const avgScore = Math.round(sorted.reduce((a,r) => a + r.score, 0) / totalGames);
  const sumMissed = sorted.reduce((a,r) => a + (r.missed_moves||0), 0);

  // Sparkline du % par partie
  const pcts = sorted.map(r => r.pct);
  const W = 600, H = 80, P = 8;
  const minY = Math.min(60, Math.min(...pcts));
  const maxY = 100;
  const x = i => P + (i / Math.max(1, pcts.length - 1)) * (W - 2*P);
  const y = v => H - P - ((v - minY) / (maxY - minY)) * (H - 2*P);
  const linePath = pcts.map((v,i) => `${i?'L':'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${x(pcts.length-1).toFixed(1)},${H-P} L${x(0).toFixed(1)},${H-P} Z`;
  const dots = pcts.map((v,i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3"/>`).join("");

  $("#playerModalBody").innerHTML = `
    <div class="player-header">
      <div class="player-avatar">${initials(player.name)}</div>
      <div>
        <div class="player-name">${escapeHtml(player.name)}</div>
        <div class="muted">${totalGames} partie${totalGames>1?'s':''} jouée${totalGames>1?'s':''}</div>
      </div>
    </div>

    <div class="stat-row">
      <div class="stat"><div class="label">% moyen</div><div class="value">${avgPct}%</div></div>
      <div class="stat"><div class="label">Score moyen</div><div class="value">${avgScore}</div></div>
      <div class="stat"><div class="label">Meilleur score</div><div class="value">${bestScore}</div></div>
      <div class="stat"><div class="label">Meilleure partie</div><div class="value">${bestNeg}</div></div>
      <div class="stat"><div class="label">Σ négatifs</div><div class="value neg">${sumNeg}</div></div>
      <div class="stat"><div class="label">Coups ratés</div><div class="value">${sumMissed}</div></div>
    </div>

    <h2 style="margin-top:20px">Évolution du % du top</h2>
    <svg class="sparkline" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <line class="axis" x1="${P}" y1="${y(100).toFixed(1)}" x2="${W-P}" y2="${y(100).toFixed(1)}"/>
      <path class="area" d="${areaPath}"/>
      <path class="line" d="${linePath}"/>
      ${dots}
    </svg>

    <h2 style="margin-top:20px">Dernières parties</h2>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Date</th><th>S.</th><th>P.</th><th>Score</th><th>Top</th><th>Négatif</th><th>%</th><th>Temps</th></tr></thead>
        <tbody>
          ${[...sorted].reverse().slice(0, 20).map(r => `
            <tr>
              <td>${r.date}</td>
              <td>${r.games.session_no}</td>
              <td>${r.games.game_no}</td>
              <td><strong>${r.score}</strong></td>
              <td>${r.games.top_score}</td>
              <td class="neg">${r.neg}</td>
              <td>${r.pct.toFixed(1)}%</td>
              <td>${fmtTime(r.time_seconds)}</td>
            </tr>`).join("")}
        </tbody>
      </table>
    </div>
  `;
  $("#playerModal").hidden = false;
};
window.closePlayerModal = () => $("#playerModal").hidden = true;
document.addEventListener("keydown", e => { if (e.key === "Escape") closePlayerModal(); });

// ============================================================
//  Stats du club
// ============================================================
async function loadClubStats() {
  await loadSolosAndStreaks();
}

// Chargement (paginé + mis en cache) de TOUS les résultats de parties pré-tirées,
// hors admin et hors tournois « démo ». SOURCE COMMUNE aux stats du club et aux
// stats perso, pour qu'elles reposent sur exactement les mêmes données.
// Pagination indispensable : PostgREST plafonne à 1000 lignes par requête, or le
// total dépasse ce seuil (ex. « En route pour les ICE » = 96 parties × N joueurs)
// → sans pagination, les compteurs tronquent (sous-comptage).
async function loadDetailedResults() {
  const SEL = "player_id, prepared_game_id, total_time_seconds, sum_neg, finished_at, summary, players(name), prepared_games(id,name,mode,with_joker,time_per_move,created_at,tournament_id)";
  const detailedRaw = await cachedQuery("club:detailed", async () => {
    const acc = [];
    for (let from = 0; from < 50000; from += 1000) {
      const { data, error } = await sb.from("prepared_game_results").select(SEL)
        .order("id", { ascending: true }).range(from, from + 999);
      if (error || !data || !data.length) break;
      acc.push(...data);
      if (data.length < 1000) break;
    }
    return acc;
  });
  const _tlist = await cachedQuery("tournaments", () => sb.from("tournaments").select("id,name").then(r => r.data || []));
  const demoIds = new Set(_tlist.filter(t => /d[ée]mo/i.test(t.name || "")).map(t => t.id));
  return excludeAdminRows(detailedRaw).filter(r => !demoIds.has(r.prepared_games?.tournament_id));
}

// Solos / anti-solos PAR JOUEUR — règles uniques (club ET perso) :
//   • solo      = coup topé par UN SEUL joueur, sur un coup joué par ≥2 joueurs ;
//   • anti-solo = coup topé par tous SAUF un (celui-ci écope de l'anti-solo) ;
//   • seuls comptent les tournois ENTIÈREMENT complétés par ≥5 joueurs ;
//   • admin et tournois démo déjà exclus par loadDetailedResults().
// Le filtre ≥2 joueurs écarte les coups orphelins d'une partie régénérée plus
// courte, qui ne subsistent que dans une fiche périmée.
async function computeSoloCounts(detailed) {
  const sm = r => (r.summary && typeof r.summary === "object") ? r.summary : { mv: [], tp: [], ab: false };
  const hasMovesR = r => (sm(r).mv || []).length > 0;
  const allGames = await cachedQuery("club:allGames", () => sb.from("prepared_games").select("id, tournament_id").then(r => r.data || []));
  const gameToTour = {}, tourGamesCount = {};
  for (const g of allGames || []) {
    if (g.tournament_id == null) continue;
    gameToTour[g.id] = g.tournament_id;
    tourGamesCount[g.tournament_id] = (tourGamesCount[g.tournament_id] || 0) + 1;
  }
  const donePerTourPlayer = {};
  for (const r of detailed) {
    const tid = gameToTour[r.prepared_game_id];
    if (tid == null || !hasMovesR(r)) continue;
    (donePerTourPlayer[`${tid}|${r.player_id}`] ||= new Set()).add(r.prepared_game_id);
  }
  const completersByTour = {};
  for (const [k, set] of Object.entries(donePerTourPlayer)) {
    const tid = k.split("|")[0];
    if (tourGamesCount[tid] && set.size >= tourGamesCount[tid]) completersByTour[tid] = (completersByTour[tid] || 0) + 1;
  }
  const qualifyingTour = new Set(Object.entries(completersByTour).filter(([, n]) => n >= 5).map(([tid]) => tid));

  const byGame = {}, soloCount = {}, antiSoloCount = {}, soloName = {};
  for (const r of detailed) { (byGame[r.prepared_game_id] ||= []).push(r); soloName[r.player_id] = r.players?.name || "?"; }
  for (const [gid, rs] of Object.entries(byGame)) {
    const tid = gameToTour[gid];
    if (tid == null || !qualifyingTour.has(String(tid))) continue;
    const playedByMove = {}, toppedByMove = {};
    for (const r of rs) {
      const s = sm(r);
      for (const n of (s.mv || [])) (playedByMove[n] ||= new Set()).add(r.player_id);
      for (const n of (s.tp || [])) (toppedByMove[n] ||= new Set()).add(r.player_id);
    }
    for (const [mv, played] of Object.entries(playedByMove)) {
      if (played.size < 2) continue;
      const topped = toppedByMove[mv] || new Set();
      if (topped.size === 1) { const [only] = topped; soloCount[only] = (soloCount[only] || 0) + 1; }
      if (topped.size === played.size - 1) {
        for (const pidp of played) if (!topped.has(pidp)) antiSoloCount[pidp] = (antiSoloCount[pidp] || 0) + 1;
      }
    }
  }
  return { soloCount, antiSoloCount, soloName };
}

async function loadSolosAndStreaks() {
  const detailed = await loadDetailedResults();
  if (!detailed || detailed.length === 0) {
    $("#recordsGrid").innerHTML = `<p class="muted">Pas encore de parties tournoi.</p>`;
    return;
  }

  const me = +state.currentPlayerId || 0;
  const fmtT = (s) => !s ? "—" : `${Math.floor(s/60)}:${String(s%60).padStart(2,"0")}`;
  // Résumé compact d'un résultat (au lieu du gros details) : mv=coups joués,
  // tp=coups topés, ab=abandon. Tout se calcule à partir de ça + sum_neg + temps.
  const sm = r => (r.summary && typeof r.summary === "object") ? r.summary : { mv: [], tp: [], ab: false };

  // ===== TOP SOLOS (cumul sur TOUS les tournois) =====
  // Calcul délégué à computeSoloCounts() — source unique partagée avec « Mes stats ».
  const { soloCount, antiSoloCount, soloName } = await computeSoloCounts(detailed);
  const soloRecs = Object.entries(soloCount)
    .map(([pid, n]) => ({ player_id: +pid, name: soloName[+pid] || "?", solos: n }))
    .sort((a, b) => b.solos - a.solos);
  const antiSoloRecs = Object.entries(antiSoloCount)
    .map(([pid, n]) => ({ player_id: +pid, name: soloName[+pid] || "?", anti: n }))
    .sort((a, b) => b.anti - a.anti);

  // ===== STREAK INTER-PARTIES =====
  // Pour chaque joueur : concaténer tous ses coups dans l'ordre chronologique (par created_at de la partie puis moveNo),
  // puis trouver la plus longue série de "top" consécutifs.
  const byPlayer = {};
  for (const r of detailed) {
    const s = sm(r);
    const tpSet = new Set(s.tp || []);
    // Séquence top/non-top des coups, dans l'ordre des n° de coup.
    const seq = [...(s.mv || [])].sort((a, b) => a - b).map(n => tpSet.has(n));
    (byPlayer[r.player_id] ||= { name: r.players?.name || "?", id: r.player_id, entries: [] })
      .entries.push({
        gameDate: r.finished_at || r.prepared_games?.created_at || "1970-01-01",
        seq,
      });
  }
  const streaks = [];
  for (const p of Object.values(byPlayer)) {
    // Trier les parties par date
    p.entries.sort((a, b) => a.gameDate.localeCompare(b.gameDate));
    let cur = 0, max = 0;
    for (const e of p.entries) {
      for (const isTop of e.seq) {
        if (isTop) { cur++; if (cur > max) max = cur; }
        else cur = 0;
      }
    }
    if (max > 0) streaks.push({ player_id: p.id, name: p.name, length: max });
  }
  streaks.sort((a, b) => b.length - a.length);

  // ===== Meilleurs temps sur une partie =====
  // On EXCLUT les parties abandonnées (summary.ab) ET les parties SANS coup joué
  // (résumé vide : parties en pause dont la sync a écrit un temps mais pas de
  // summary, ou anciennes lignes) — sinon des « 0:14 » fantômes polluent le
  // classement des plus rapides.
  const timeRecs = detailed
    .filter(r => r.total_time_seconds && !sm(r).ab && (sm(r).mv || []).length > 0)
    .map(r => ({
      player_id: r.player_id, name: r.players?.name || "?",
      time: r.total_time_seconds,
      gameName: r.prepared_games?.name || "?",
    }))
    .sort((a, b) => a.time - b.time);

  // ===== Temps : un pseudo n'apparaît qu'UNE fois par classement =====
  // Rapides : on retient le MEILLEUR temps de chaque joueur ; lents : son PIRE.
  const bestByPid = {}, worstByPid = {};
  for (const r of timeRecs) {
    if (!bestByPid[r.player_id] || r.time < bestByPid[r.player_id].time) bestByPid[r.player_id] = r;
    if (!worstByPid[r.player_id] || r.time > worstByPid[r.player_id].time) worstByPid[r.player_id] = r;
  }
  const fastest = Object.values(bestByPid).sort((a, b) => a.time - b.time);
  const slowest = Object.values(worstByPid).sort((a, b) => b.time - a.time);

  // ===== Agrégats par joueur : parties au top, % coups au top, négatif moyen/cat =====
  const { modeDisplayName } = await import("./scrabble/engine.js?v=520");
  const catOf = (mode, joker, tpm) => {
    const m = mode || "duplicate";
    if (m === "blitz") return { key: "blitz", label: "Blitz" };
    if (m === "duplicate" && !joker) return Number(tpm) === 60 ? { key: "blitz", label: "Blitz" } : { key: "normal", label: "Normal (120s)" };
    return { key: (joker ? "j_" : "") + m, label: modeDisplayName(m, joker) };
  };
  const P = {};   // pid → { name, id, topGames, playedGames, topMoves, totalMoves, negByCat }
  for (const r of detailed) {
    const s = sm(r);
    const nMoves = (s.mv || []).length;
    if (!nMoves) continue;
    const p = (P[r.player_id] ||= { name: r.players?.name || "?", id: r.player_id, topGames: 0, playedGames: 0, topMoves: 0, totalMoves: 0, negByCat: {} });
    // « Parties jouées » = toutes les parties avec des coups (abandons compris).
    p.playedGames++;
    // Le reste (au top, % coups, négatif moyen) exclut les parties abandonnées.
    if (s.ab) continue;
    // « Au top » = négatif total nul.
    if ((r.sum_neg || 0) === 0) p.topGames++;
    p.totalMoves += nMoves;
    p.topMoves += (s.tp || []).length;
    const c = catOf(r.prepared_games?.mode, r.prepared_games?.with_joker, r.prepared_games?.time_per_move);
    (p.negByCat[c.key] ||= { label: c.label, negs: [] }).negs.push(r.sum_neg || 0);
    (p.negByCat.__gen ||= { label: "Général", negs: [] }).negs.push(r.sum_neg || 0);
  }
  const players = Object.values(P);
  const MIN_TOP_GAMES = 3;   // min de parties jouées pour le classement des topeurs
  const topers = players.filter(p => p.playedGames >= MIN_TOP_GAMES)
    .map(p => ({ player_id: p.id, name: p.name, topGames: p.topGames, playedGames: p.playedGames, pct: p.topGames / p.playedGames * 100 }))
    .sort((a, b) => b.pct - a.pct || b.playedGames - a.playedGames);
  const MIN_MOVES = 20;   // seuil pour un % de tops significatif
  const bestPct = players.filter(p => p.totalMoves >= MIN_MOVES)
    .map(p => ({ player_id: p.id, name: p.name, pct: p.topMoves / p.totalMoves * 100 }))
    .sort((a, b) => b.pct - a.pct);

  const avg = arr => arr.reduce((s, x) => s + x, 0) / arr.length;
  const catOrder = k => (k === "__gen" ? -1 : k === "normal" ? 0 : k === "blitz" ? 1 : 9);
  const catLabels = { __gen: "Général" };
  const allCatKeys = new Set();
  for (const p of players) for (const [k, v] of Object.entries(p.negByCat)) { allCatKeys.add(k); catLabels[k] = v.label; }
  const MIN_GAMES_CAT = 2;   // au moins 2 parties dans la catégorie pour être classé
  const negRankByCat = {};
  for (const k of allCatKeys) {
    negRankByCat[k] = players
      .filter(p => p.negByCat[k] && p.negByCat[k].negs.length >= MIN_GAMES_CAT)
      .map(p => ({ player_id: p.id, name: p.name, v: avg(p.negByCat[k].negs) }))
      .sort((a, b) => b.v - a.v);   // le moins négatif d'abord (v ≤ 0)
  }
  const negTabKeys = [...allCatKeys].sort((a, b) => catOrder(a) - catOrder(b) || catLabels[a].localeCompare(catLabels[b]));

  // ===== Affichage Records all-time =====
  const renderRow = (p, val) => `
    <li class="${p.player_id === me ? 'me' : ''}">
      <strong onclick="openPlayerModal(${p.player_id})" style="cursor:pointer">${escapeHtml(p.name)}</strong>
      <span style="float:right">${val}</span>
    </li>`;
  const fmtNeg = v => (v > 0 ? "+" : "") + v.toFixed(1);
  const ol5 = (arr, fn) => `<ol>${arr.slice(0, 5).map(fn).join("") || '<li class="muted">—</li>'}</ol>`;
  // Bloc « duo » : deux mini-cartes solidaires (la 2e = variante rouge « neg-card »).
  const duo = (t1, o1, t2, o2) => `
    <div class="duo-card">
      <div class="t-stat-card"><h3>${t1}</h3>${o1}</div>
      <div class="t-stat-card neg-card"><h3>${t2}</h3>${o2}</div>
    </div>`;
  const tb = "padding:3px 11px;border:1px solid rgba(0,46,68,.12);border-radius:999px;background:#eef2f4;color:var(--ink-soft);font-weight:600;font-size:.75rem;cursor:pointer";
  const ta = "padding:3px 11px;border:1px solid var(--petrol);border-radius:999px;background:var(--petrol);color:#fff;font-weight:700;font-size:.75rem;cursor:pointer";
  const negBtns = negTabKeys.map((k, i) => `<button class="crank-btn" data-crank="${k}" style="${i ? tb : ta}">${escapeHtml(catLabels[k])}</button>`).join("");
  const negLists = negTabKeys.map((k, i) => `<ol data-negrank="${k}" style="display:${i ? "none" : "block"}">${
    (negRankByCat[k] || []).slice(0, 5).map(r => renderRow(r, fmtNeg(r.v))).join("") || '<li class="muted">—</li>'}</ol>`).join("");

  $("#recordsGrid").innerHTML = `
    ${duo(
      "🎯 Meilleurs solistes", ol5(soloRecs, r => renderRow(r, `${r.solos} solo${r.solos>1?'s':''}`)),
      "🫣 Meilleurs antisolistes", ol5(antiSoloRecs, r => renderRow(r, `${r.anti} anti-solo${r.anti>1?'s':''}`))
    )}
    <div class="t-stat-card"><h3>🏆 Meilleurs topeurs</h3>
      <ol>${topers.slice(0, 5).map(p => renderRow(p, `${p.pct.toFixed(2)}% (${p.topGames}/${p.playedGames})`)).join("") || '<li class="muted">—</li>'}</ol></div>
    <div class="t-stat-card"><h3>📉 Meilleur négatif moyen</h3>
      <div style="display:flex;flex-wrap:wrap;gap:4px;margin:6px 0 8px">${negBtns}</div>
      ${negLists}</div>
    <div class="t-stat-card"><h3>✅ Meilleur % de coups au top</h3>
      <ol>${bestPct.slice(0, 5).map(p => renderRow(p, `${p.pct.toFixed(2)}%`)).join("") || '<li class="muted">—</li>'}</ol></div>
    <div class="t-stat-card"><h3>🔥 Plus longue série de tops</h3>
      <ol>${streaks.slice(0, 5).map(s => renderRow(s, `${s.length} coup${s.length>1?'s':''}`)).join("") || '<li class="muted">—</li>'}</ol></div>
    ${duo(
      "🐇 Les plus rapides", ol5(fastest, r => renderRow(r, fmtT(r.time))),
      "🐢 Les plus lents", ol5(slowest, r => renderRow(r, fmtT(r.time)))
    )}`;

  // Onglets par type de partie du classement « négatif moyen »
  const grid = $("#recordsGrid");
  grid.querySelectorAll(".crank-btn").forEach(btn => {
    btn.onclick = () => {
      const k = btn.dataset.crank;
      grid.querySelectorAll(".crank-btn").forEach(b => b.setAttribute("style", b === btn ? ta : tb));
      grid.querySelectorAll("[data-negrank]").forEach(ol => ol.style.display = ol.dataset.negrank === k ? "block" : "none");
    };
  });
}

// ============================================================
//  Tournois + Parties pré-tirées (Phase E)
// ============================================================

let currentTournamentId = null;

async function loadPreparedGames() {
  // Si on est dans la vue détail d'un tournoi, recharger ce tournoi
  if (currentTournamentId) return loadTournamentDetail(currentTournamentId);
  return loadTournaments();
}

const MAX_ACTIVE_TOURNAMENTS = 10;

// ===== Présence temps réel (qui est connecté / en jeu) =====
let presenceChannel = null;
function startPresence(playerId) {
  if (presenceChannel || !playerId) return;
  presenceChannel = sb.channel("online", { config: { presence: { key: String(playerId) } } });
  presenceChannel.on("presence", { event: "sync" }, renderPresence);
  presenceChannel.subscribe(async (status) => {
    if (status === "SUBSCRIBED") {
      await presenceChannel.track({ id: +playerId, context: "site", at: Date.now() });
    }
  });
}
function renderPresence() {
  if (!superAdmin()) return;
  const card = $("#presenceCard");
  const body = $("#presenceBody");
  if (!card || !body) return;
  const pres = presenceChannel ? presenceChannel.presenceState() : {};
  const me = +state.currentPlayerId || 0;
  const rows = Object.entries(pres).map(([key, metas]) => {
    const id = +key;
    const name = (state.players || []).find(p => p.id === id)?.name || `#${id}`;
    const inGame = metas.some(m => m.context === "jeu");
    return { id, name, inGame };
  }).sort((a, b) => (b.inGame - a.inGame) || a.name.localeCompare(b.name, "fr"));
  card.hidden = false;
  body.innerHTML = rows.length
    ? `<div style="display:flex;flex-direction:column;gap:6px">${rows.map(r => `
        <div style="display:flex;align-items:center;gap:8px">
          <span style="width:9px;height:9px;border-radius:50%;background:${r.inGame ? '#e67e22' : '#2c7a3b'};flex:0 0 auto"></span>
          <strong>${escapeHtml(r.name)}</strong>${r.id === me ? ' <span class="muted">(toi)</span>' : ''}
          <span class="muted" style="margin-left:auto;font-size:.82rem">${r.inGame ? '🎮 en jeu' : 'sur le site'}</span>
        </div>`).join("")}</div>
       <p class="muted" style="margin-top:8px;font-size:.78rem">${rows.some(r => r.inGame) ? '⚠️ Des joueurs sont en partie — évite de déployer une mise à jour maintenant.' : 'Aucun joueur en partie.'}</p>`
    : `<p class="muted">Personne d'autre connecté pour l'instant.</p>`;
}

async function loadTournaments() {
  document.body.classList.remove("tournoi-mort");   // liste des tournois : ambiance normale
  $("#tournamentsView").hidden = false;
  $("#tournamentDetailView").hidden = true;
  $("#tournamentFormCard").hidden = !canGenerate();
  if (superAdmin()) renderPresence(); else { const c = $("#presenceCard"); if (c) c.hidden = true; }

  // Les joueurs ne voient que les tournois actifs (archived_at null). L'admin voit
  // EN PLUS les tournois verrouillés (archived_at renseigné) pour les déverrouiller.
  let q = sb.from("tournaments").select("*");
  if (!superAdmin()) q = q.is("archived_at", null);
  const { data: tournamentsRaw, error } = await q.order("created_at", { ascending: false });
  // Actifs d'abord, verrouillés ensuite.
  const { NOEL_VISIBLE_CLUB } = await import("./scrabble/engine.js?v=520");
  const tournaments = (tournamentsRaw || []).slice()
    .filter(t => NOEL_VISIBLE_CLUB || isStof() || !(/noel/i.test(String(t.name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, ""))))   // Noël : stof seul pour l'instant
    .sort((a, b) => (a.archived_at ? 1 : 0) - (b.archived_at ? 1 : 0));
  if (error) {
    $("#tournamentsBody").innerHTML = `<tr><td colspan="4" class="muted">Erreur : ${error.message}<br>As-tu exécuté <code>schema-tournaments-archive.sql</code> ?</td></tr>`;
    return;
  }
  // Compter les parties par tournoi (total) ET celles jouées par le joueur
  // courant → colonne "Parties" présentée en « joué / total » (progression).
  const ids = (tournaments || []).map(t => t.id);
  const me = +state.currentPlayerId || 0;
  let countsByT = {}, playedByT = {}, marathonT = new Set(), gamesByT = {};
  if (ids.length) {
    const { data: counts } = await sb.from("prepared_games").select("id, tournament_id, mode").in("tournament_id", ids);
    (counts || []).forEach(p => {
      countsByT[p.tournament_id] = (countsByT[p.tournament_id] || 0) + 1;
      (gamesByT[p.tournament_id] ||= []).push(p.id);
      if (p.mode === "marathon") marathonT.add(p.tournament_id);   // tournoi Marathon
    });
    if (me) {
      // Une fiche de résultat AVEC des coups joués = une partie réellement jouée
      // (on exclut les parties en pause : summary vide). On remonte au tournoi.
      const { data: myRes } = await sb.from("prepared_game_results")
        .select("prepared_game_id, summary, prepared_games(tournament_id)")
        .eq("player_id", me);
      (myRes || []).forEach(r => {
        const tid = r.prepared_games?.tournament_id;
        if (tid && (r.summary?.mv?.length || 0) > 0) playedByT[tid] = (playedByT[tid] || 0) + 1;
      });
    }
  }

  // Marathon : soft-launch réservé à stof — un tournoi Marathon n'apparaît dans
  // la liste que pour le pseudo « stof » (caché à admin et aux autres joueurs).
  const visibleTournaments = (tournaments || []).filter(t => superAdmin() || !marathonT.has(t.id));

  // Séparer les tournois « disponibles » (en cours) des « terminés » (le joueur a
  // joué TOUTES les parties). Les tournois démo restent dans « disponibles ».
  const isDemoT = t => /d[ée]mo/i.test(t.name || "");
  const isDone = t => !isDemoT(t) && (countsByT[t.id] || 0) > 0 && (playedByT[t.id] || 0) >= countsByT[t.id];
  const available = visibleTournaments.filter(t => !isDone(t));
  const finished  = visibleTournaments.filter(t => isDone(t));

  // Place finale du joueur dans chaque tournoi terminé : une requête bornée aux
  // parties de ces tournois. Classement par négatif total (temps en départage) ;
  // Marathon → atteint 42 ↑, puis temps pour 42 ↑, puis meilleur streak ↓.
  const rankByT = {};
  if (me && finished.length) {
    const fGameIds = finished.flatMap(t => gamesByT[t.id] || []);
    if (fGameIds.length) {
      const rows = [];
      for (let from = 0; from < 20000; from += 1000) {
        const { data } = await sb.from("prepared_game_results")
          .select("player_id, sum_neg, total_time_seconds, summary, players(name), prepared_games(tournament_id)")
          .in("prepared_game_id", fGameIds).range(from, from + 999);
        if (!data || !data.length) break;
        rows.push(...data);
        if (data.length < 1000) break;
      }
      const agg = {};   // tid → pid → { played, neg, time, m }
      for (const r of rows) {
        if ((r.players?.name || "").toLowerCase() === "admin") continue;   // hors classement
        const tid = r.prepared_games?.tournament_id;
        if (!tid || (r.summary?.mv?.length || 0) === 0) continue;
        const a = ((agg[tid] ||= {})[r.player_id] ||= { played: 0, neg: 0, time: 0, m: null });
        a.played++; a.neg += (r.sum_neg || 0); a.time += (r.total_time_seconds || 0);
        if (r.summary?.m) a.m = r.summary.m;
      }
      for (const t of finished) {
        const tid = t.id, total = countsByT[tid] || 0;
        const completers = Object.entries(agg[tid] || {})
          .map(([pid, a]) => ({ pid: +pid, ...a }))
          .filter(p => p.played >= total);
        const marathon = marathonT.has(tid);
        completers.sort((x, y) => marathon
          ? ((y.m?.reached ? 1 : 0) - (x.m?.reached ? 1 : 0)) || ((x.m?.t42 ?? 1e9) - (y.m?.t42 ?? 1e9)) || ((y.m?.best || 0) - (x.m?.best || 0))
          : (y.neg - x.neg) || (x.time - y.time));
        const idx = completers.findIndex(p => p.pid === me);
        if (idx >= 0) rankByT[tid] = { rank: idx + 1, total: completers.length };
      }
    }
  }

  // Helpers de rendu communs aux deux tableaux.
  const lockBtns = t => !superAdmin() ? "" : (t.archived_at
    ? `<button class="btn ghost small" onclick="event.stopPropagation();unlockTournament(${t.id})">🔓 Déverrouiller</button>`
    : `<button class="btn ghost small" onclick="event.stopPropagation();lockTournament(${t.id})">🔒 Verrouiller</button>`);
  const dateCell = t => (t.created_at || "").slice(0, 10);
  const nameCell = t => `<strong>${t.archived_at ? "🔒 " : ""}${escapeHtml(t.name)}</strong>`;
  const partiesCell = t => isDemoT(t) ? "10/10" : `${playedByT[t.id] || 0}/${countsByT[t.id] || 0}`;
  // Barre de progression (jouées / total) pour la colonne « Parties ».
  // Dégradé « logo inversé » en 5 paliers (rouge → jaune-vert pour les 4 quarts,
  // vert réservé au 100 %) — même principe que la progression dans le détail.
  const PROG_COLORS = ["#d6402f", "#e5872a", "#e6c02e", "#9cbf2c"];
  const progBar = t => {
    const done = isDemoT(t) ? 10 : (playedByT[t.id] || 0);
    const tot  = isDemoT(t) ? 10 : (countsByT[t.id] || 0);
    const pct = tot ? Math.round(done / tot * 100) : 0;
    const fill = !tot || done <= 0 ? PROG_COLORS[0]
      : done >= tot ? "#2fa84f"
      : PROG_COLORS[Math.min(3, Math.floor(done / tot * 4))];
    // Barre extensible (flex:1) : elle occupe toute la largeur dispo de la colonne
    // → le compteur est repoussé à droite (aligné avec la colonne « Place »).
    return `<span class="pbar" style="flex:1 1 auto;min-width:120px"><span style="width:${pct}%;background:${fill}"></span></span>`;
  };
  const partiesCellBar = t => `<span style="display:flex;align-items:center;gap:12px;white-space:nowrap">${progBar(t)}<span>${partiesCell(t)}</span></span>`;
  // Colonne « médaille » dédiée (sans titre) + colonne « Place » : la place est
  // ainsi alignée sur l'en-tête PLACE, indépendamment de la médaille.
  const medalCell = tid => {
    const r = rankByT[tid];
    return r ? (r.rank === 1 ? "🥇" : r.rank === 2 ? "🥈" : r.rank === 3 ? "🥉" : "") : "";
  };
  const placeCell = tid => {
    const r = rankByT[tid];
    if (!r) return "—";
    const ord = r.rank === 1 ? "1er" : `${r.rank}e`;
    return `${ord} <span class="muted">/ ${r.total}</span>`;
  };

  $("#tournamentsBody").innerHTML = available.map(t => `
    <tr class="clickable" onclick="openTournament(${t.id})"${t.archived_at ? ' style="opacity:.55"' : ''}>
      <td>${dateCell(t)}</td>
      <td>${nameCell(t)}</td>
      <td colspan="3">${partiesCellBar(t)}</td>
      <td>${lockBtns(t)}</td>
    </tr>`).join("") || `<tr><td colspan="6" class="muted">${canGenerate() ? "Aucun tournoi. Crée-en un ci-dessus." : "Aucun tournoi disponible."}</td></tr>`;

  const doneCard = $("#tournamentsDoneCard");
  if (finished.length) {
    $("#tournamentsDoneBody").innerHTML = finished.map(t => `
      <tr class="clickable" onclick="openTournament(${t.id})"${t.archived_at ? ' style="opacity:.55"' : ''}>
        <td>${dateCell(t)}</td>
        <td>${nameCell(t)}</td>
        <td>${partiesCell(t)}</td>
        <td style="text-align:right;padding-right:0">${medalCell(t.id)}</td>
        <td style="white-space:nowrap">${placeCell(t.id)}</td>
        <td>${lockBtns(t)}</td>
      </tr>`).join("");
    if (doneCard) doneCard.hidden = false;
  } else if (doneCard) { doneCard.hidden = true; }
}

// Archiver le plus ancien tournoi tant qu'on dépasse la limite
async function autoArchiveOldest() {
  const { data: active } = await sb.from("tournaments")
    .select("id").is("archived_at", null)
    .order("created_at", { ascending: false });
  const toArchive = (active || []).slice(MAX_ACTIVE_TOURNAMENTS);
  if (toArchive.length === 0) return;
  await sb.from("tournaments").update({ archived_at: new Date().toISOString() })
    .in("id", toArchive.map(t => t.id));
}

window.openTournament = async (id) => {
  currentTournamentId = id;
  _lbActiveTab = null;   // ouverture explicite d'un tournoi → classement sur « général »
  // Refléter le tournoi ouvert dans l'URL (sans déclencher hashchange) pour que
  // le bouton "précédent" du navigateur revienne ici après un rejeu/une partie.
  if (location.hash !== `#tid=${id}`) history.replaceState(null, "", `#tid=${id}`);
  await loadTournamentDetail(id);
};
window.backToTournaments = async () => {
  currentTournamentId = null;
  history.replaceState(null, "", location.pathname);
  await loadTournaments();
};
window.archiveTournament = async (id) => {
  if (!confirm("Archiver ce tournoi ? Il disparaît de la liste mais les scores, l'historique et les replays restent accessibles.")) return;
  const { error } = await sb.from("tournaments").update({ archived_at: new Date().toISOString() }).eq("id", id);
  if (error) return alert(error.message);
  loadTournaments();
};
// Verrouiller un tournoi = le masquer aux joueurs (réutilise archived_at). L'admin
// continue de le voir et peut le déverrouiller d'un clic.
window.lockTournament = async (id) => {
  const { error } = await sb.from("tournaments").update({ archived_at: new Date().toISOString() }).eq("id", id);
  if (error) return alert(error.message);
  loadTournaments();
};
window.unlockTournament = async (id) => {
  const { error } = await sb.from("tournaments").update({ archived_at: null }).eq("id", id);
  if (error) return alert(error.message);
  loadTournaments();
};
window.delCurrentTournament = () => archiveTournament(currentTournamentId).then(() => backToTournaments());

// Purge complète : supprime le tournoi, ses parties, tous les résultats associés,
// ET le mirroir championnat (table games + results).
window.purgeTournament = async (id) => {
  const ok1 = confirm("⚠️ Purger ce tournoi DÉFINITIVEMENT ?\n\nToutes les parties, tous les résultats, et leurs scores au classement seront perdus.\n\nUtile pour effacer un tournoi de test sans polluer les statistiques.");
  if (!ok1) return;
  const ok2 = confirm("Vraiment sûr ? Cette action est IRRÉVERSIBLE.");
  clearStatsCache();
  if (!ok2) return;

  // 1) Récupérer les ids des prepared_games du tournoi
  const { data: games } = await sb.from("prepared_games").select("id").eq("tournament_id", id);
  const gameIds = (games || []).map(g => g.id);

  // 2) Supprimer le mirroir championnat (games + results en cascade)
  //    convention : session_no = 1000 + prepared_game.id, game_no = 1
  if (gameIds.length) {
    const sessionNos = gameIds.map(gid => 1000 + gid);
    const { error: gErr } = await sb.from("games").delete().in("session_no", sessionNos);
    if (gErr) console.warn("Suppression games championnat :", gErr.message);
  }

  // 3) Supprimer les prepared_games (cascade sur prepared_game_results)
  if (gameIds.length) {
    const { error: pErr } = await sb.from("prepared_games").delete().in("id", gameIds);
    if (pErr) { alert("Suppression parties : " + pErr.message); return; }
  }

  // 4) Supprimer le tournoi
  const { error: tErr } = await sb.from("tournaments").delete().eq("id", id);
  if (tErr) { alert("Suppression tournoi : " + tErr.message); return; }

  alert("Tournoi purgé.");
};
window.purgeCurrentTournament = () => purgeTournament(currentTournamentId).then(() => backToTournaments());

// Renommer un tournoi a posteriori (admin uniquement).
window.renameCurrentTournament = async () => {
  if (!superAdmin()) return;
  if (!currentTournamentId) return;
  const current = ($("#tournamentDetailTitle").textContent || "").replace(/^(🏟|💀|🎄)\s*/u, "");
  const name = prompt("Nouveau nom du tournoi :", current);
  if (name == null) return;                       // annulé
  const trimmed = name.trim();
  if (!trimmed || trimmed === current) return;     // vide ou inchangé
  const { error } = await sb.from("tournaments").update({ name: trimmed }).eq("id", currentTournamentId);
  if (error) { alert("Renommage : " + error.message); return; }
  $("#tournamentDetailTitle").textContent = `${document.body.classList.contains("tournoi-mort") ? "💀" : "🏟"} ${trimmed}`;
  loadTournaments();                               // rafraîchit la liste en arrière-plan
};

async function loadTournamentDetail(tournamentId) {
  // Déclencher une vérification SW silencieuse en arrière-plan dès l'entrée dans un tournoi.
  if (_swReg) _swReg.update().catch(() => {});
  $("#tournamentsView").hidden = true;
  $("#tournamentDetailView").hidden = false;
  $("#pgFormCard").hidden = !canGenerate();
  // Outils admin (recalcul des négatifs, donner le top…) + gestion (renommer,
  // supprimer, purger) : réservés au SUPERADMIN (stof en mode admin). Le compte
  // « admin » ne fait QUE générer.
  $("#adminToolsCard").hidden = !superAdmin();
  $("#tournamentRename").hidden = !superAdmin();
  $("#tournamentDelete").hidden = !superAdmin();
  $("#tournamentPurge").hidden = !superAdmin();

  const { data: t } = await sb.from("tournaments").select("*").eq("id", tournamentId).maybeSingle();
  if (!t) { backToTournaments(); return; }
  // Tournoi public : celui de la Mort (Halloween)… sauf le tournoi de Noël, public lui aussi.
  const noelT = /noel/i.test(String(t.name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, ""));   // « Noël », ë composé ou non
  if (noelT && !isStof() && !(await import("./scrabble/engine.js?v=520")).NOEL_VISIBLE_CLUB) { backToTournaments(); return; }
  const mort = !!t.est_public && !noelT;
  $("#tournamentDetailTitle").textContent = `${mort ? "💀" : noelT ? "🎄" : "🏟"} ${t.name}${mort && (await import("./scrabble/engine.js?v=520")).MORT_CLOS ? " — terminé 🏁" : ""}`;
  // Tournoi de la Mort (public) : ambiance Halloween sur la page du tournoi.
  document.body.classList.toggle("tournoi-mort", mort);
  // Mémorisé : les pages de jeu posent alors le thème Halloween dès leur premier affichage.
  if (mort) try { const l = JSON.parse(localStorage.getItem("topissimo:tournoisMort") || "[]"); if (!l.includes(String(t.id))) localStorage.setItem("topissimo:tournoisMort", JSON.stringify([...l, String(t.id)].slice(-20))); } catch {}

  const { data: gamesRaw, error } = await sb.from("prepared_games")
    .select("id,name,mode,with_joker,time_per_move,created_at")
    .eq("tournament_id", tournamentId);
  if (error) return alert(error.message);
  // Tri naturel par nom : "Partie 2" < "Partie 10" (au lieu de l'ordre lexico ou chrono).
  // Fallback : si même prefix → ordre chronologique de création.
  const games = (gamesRaw || []).slice().sort((a, b) => {
    const cmp = a.name.localeCompare(b.name, "fr", { numeric: true, sensitivity: "base" });
    if (cmp !== 0) return cmp;
    return (a.created_at || "").localeCompare(b.created_at || "");
  });

  // Marathon : soft-launch réservé à stof. Garde défensive si on atteint le détail
  // autrement que par la liste (URL directe, compte admin) : on refuse l'accès.
  const isMarathonTournament = games.some(g => g.mode === "marathon");
  if (isMarathonTournament && !superAdmin()) { backToTournaments(); return; }

  // S'assurer qu'au moins une ligne de formule est présente dans le générateur.
  if (canGenerate() && $("#pgRecipe") && !$("#pgRecipe").children.length) pgAddRecipeLine();

  const { modeDisplayName, modeNomOrigine, ecranMobile, MSG_MORT_MOBILE, MORT_CLOS, etatNoel } = await import("./scrabble/engine.js?v=520");
  const noelFerme = noelT ? etatNoel() : "ouvert";   // tournoi de Noël : cadeau fermé avant le 25/12 minuit, clos après le 6/1
  // Avant minuit, la base ne livre pas encore la partie (verrou serveur) : on montre le cadeau à venir.
  if (noelT && noelFerme === "avant" && !games.length) games.push({ id: 0, name: "Le cadeau de Noël", mode: "cube", with_joker: false, time_per_move: 240, created_at: "" });
  const mortClos = mort && MORT_CLOS;   // tournoi de la Mort terminé : plus de partie à lancer
  const mortMobile = mort && ecranMobile();   // Tournoi de la Mort sur téléphone/tablette : Jigsaw seulement sur ordinateur
  const btnStyle = "text-decoration:none;padding:5px 10px;border-radius:6px;font-weight:600;font-size:.85rem";
  const admin = superAdmin();     // stof en mode admin : joue + teste + supprime
  const genOnly = isAdmin();       // compte "admin" : génération seule, pas de jeu

  // ===== Une seule requête pour ce tournoi (en cache) : état du viewer + stof +
  // progression de TOUS les joueurs. `summary` dit si des coups ont été joués,
  // `paused` marque une partie en pause, `sum_neg` donne le négatif en cours. =====
  const gameIds = (games || []).map(g => g.id);
  const meId = +state.currentPlayerId || 0;
  const playedIds = new Set(), suspendedSrv = new Set(), stofPlayed = new Set();
  const prog = {};   // player_id → { name, done, neg }
  if (gameIds.length) {
    const rows = await cachedQuery(`tdetail:${tournamentId}`, () => sb.from("prepared_game_results")
      .select("player_id, prepared_game_id, sum_neg, summary, paused, players(name)")
      .in("prepared_game_id", gameIds).then(r => r.data || []));
    for (const r of rows) {
      const nm = r.players?.name || "";
      const isAdminRow = nm.toLowerCase() === "admin";
      const hasMoves = r.summary && Array.isArray(r.summary.mv) && r.summary.mv.length > 0;
      if (hasMoves && !isAdminRow) {
        (prog[r.player_id] ||= { name: nm || ("#" + r.player_id), done: 0, neg: 0 });
        prog[r.player_id].done++; prog[r.player_id].neg += (r.sum_neg || 0);
      }
      if (r.player_id === meId) {
        if (hasMoves) playedIds.add(r.prepared_game_id);
        else if (r.paused) suspendedSrv.add(r.prepared_game_id);
      }
      if (nm === "stof" && hasMoves) stofPlayed.add(r.prepared_game_id);
    }
  }

  // Barre de progression. `fill` : couleur du remplissage (défaut petrol).
  const bar = (done, tot, fill) => {
    const pct = tot ? Math.round(done / tot * 100) : 0;
    return `<span class="pbar"><span style="width:${pct}%;background:${fill || "var(--petrol)"}"></span></span>`;
  };
  // Couleur « logo inversé » en 5 paliers : rouge / orange / jaune / jaune-vert
  // pour les 4 quarts d'avancement, VERT réservé aux joueurs ayant TOUT terminé.
  // (Ex. sur 96 : 1-23 rouge, 24-47 orange, 48-71 jaune, 72-95 jaune-vert, 96 vert.)
  const PROG_COLORS = ["#d6402f", "#e5872a", "#e6c02e", "#9cbf2c"];   // R, O, J, JV
  const progFill = (done, tot) => {
    if (!tot || done <= 0) return PROG_COLORS[0];
    if (done >= tot) return "#2fa84f";                                 // vert = terminé
    return PROG_COLORS[Math.min(3, Math.floor(done / tot * 4))];
  };

  // Carte d'une partie (action + podium + suppression admin).
  const makeCard = (g) => {
    const played = playedIds.has(g.id);
    const suspended = !played && (suspendedSrv.has(g.id) || suspendedPrepared(g.id));
    // Tournoi de la Mort : Jigsaw se joue en DERNIER, une fois toutes les autres parties terminées.
    const resteAvantJigsaw = mort && g.mode === "puzzle" && !played
      ? (games || []).filter(x => x.mode !== "puzzle" && !playedIds.has(x.id)).length : 0;
    const lienTs = `ensureFreshAndNavigate('scrabble/game.html?prepared=${g.id}&tid=${currentTournamentId}')`;
    const action = genOnly
      ? ""   // le compte "admin" ne joue pas (génération uniquement)
      // TopSping : sa propre page (en admin : mode test, rien n'est enregistré).
      : g.mode === "topsping"
        ? (admin
            ? `<button style="${btnStyle};background:var(--yellow);color:var(--petrol-dark);border:none;cursor:pointer" onclick="${lienTs}" title="Tester (mode test : rien n'est enregistré)">🧪 Tester</button>`
          : played
            ? `<button style="${btnStyle};background:var(--soft);color:var(--petrol);border:none;cursor:pointer" onclick="${lienTs}">🎾 Résultat</button>`
          : suspended
            ? `<button style="${btnStyle};background:#ffcf33;color:var(--petrol-dark);border:none;cursor:pointer;font-weight:700" onclick="${lienTs}" title="Reprendre le tournoi en cours">⏯ Continuer</button>`
            : `<button style="${btnStyle};background:var(--yellow);color:var(--petrol-dark);border:none;cursor:pointer" onclick="${lienTs}">▶ Jouer</button>`)
      : admin
        // Mode admin (superadmin) : on TESTE les parties déjà jouées en mode stof
        // (hors classement, sans écraser le vrai résultat). Les autres ne sont pas
        // testables tant que stof ne les a pas jouées.
        ? (stofPlayed.has(g.id)
            ? `<button style="${btnStyle};background:var(--yellow);color:var(--petrol-dark);border:none;cursor:pointer" onclick="ensureFreshAndNavigate('scrabble/game.html?prepared=${g.id}&tid=${currentTournamentId}')" title="Tester (déjà jouée en stof — hors classement, sans écrasement)">🧪 Tester</button>`
            : `<button style="${btnStyle};background:var(--soft);color:var(--ink-soft);border:none;opacity:.5;cursor:not-allowed" disabled title="À jouer d'abord en mode stof">🧪 Tester</button>`)
      : mortClos && !played
        ? `<span style="${btnStyle};background:var(--soft);color:var(--ink-soft)" title="Le tournoi de la Mort est terminé">🏁 Terminé</span>`
      : noelFerme !== "ouvert" && !played
        ? `<span style="${btnStyle};background:var(--soft);color:var(--ink-soft)" title="${noelFerme === "avant" ? "Le cadeau s'ouvre le 25 décembre à minuit" : "Le tournoi de Noël est terminé"}">${noelFerme === "avant" ? "🎁 Le 25/12 à minuit" : "🏁 Terminé"}</span>`
      : mortMobile && !played && g.mode === "puzzle"
        ? `<span style="${btnStyle};background:var(--soft);color:var(--ink-soft)" title="${escapeHtml(MSG_MORT_MOBILE)}">💻 sur ordinateur</span>`
      : resteAvantJigsaw
        ? `<span style="${btnStyle};background:var(--soft);color:var(--ink-soft)" title="Jigsaw se joue en dernier : termine d'abord les autres parties">🔒 encore ${resteAvantJigsaw} partie${resteAvantJigsaw > 1 ? "s" : ""}</span>`
      : played
        ? `<a style="${btnStyle};background:var(--soft);color:var(--petrol)" href="scrabble/game.html?review=${g.id}&tid=${currentTournamentId}">👁 Revoir</a>`
        : suspended
          ? `<button style="${btnStyle};background:#ffcf33;color:var(--petrol-dark);border:none;cursor:pointer;font-weight:700" onclick="ensureFreshAndNavigate('scrabble/game.html?prepared=${g.id}&tid=${currentTournamentId}')" title="Reprendre la partie en cours">⏯ Continuer</button>`
          : `<button style="${btnStyle};background:var(--yellow);color:var(--petrol-dark);border:none;cursor:pointer" onclick="ensureFreshAndNavigate('scrabble/game.html?prepared=${g.id}&tid=${currentTournamentId}')">▶ Jouer</button>`;
    const del = (admin || genOnly) ? `<button class="danger" onclick="delPreparedGame(${g.id})" title="Supprimer">🗑</button>` : "";
    const podium = played || mortClos   // tournoi clos : classements de toutes les parties consultables
      ? `<button class="btn ghost small" onclick="showGamePodium(${g.id}, '${escapeHtml(g.name).replace(/'/g, "\\'")}')" title="Classement de cette partie">🥇</button>`
      : `<button class="btn ghost small" disabled title="Joue d'abord cette partie pour voir le classement" style="opacity:.4;cursor:not-allowed">🥇</button>`;
    return `<div class="pg-mini">
      <div class="pg-name">${escapeHtml(g.name)}</div>
      <div class="pg-actions">${action} ${podium} ${del}</div>
    </div>`;
  };

  // Regroupement des parties par TYPE (formule + temps).
  const catKey = g => `${g.mode}|${g.with_joker ? 1 : 0}|${g.time_per_move || 0}`;
  // Tournoi de la Mort : titre Halloween suivi du nom de la formule (ex. « Scream (Voyelles) »).
  // Tournoi de Noël : la formule est la surprise du cadeau, révélée à l'ouverture (stof la voit toujours).
  const nomFormule = (m, j) => noelT && noelFerme === "avant" && !admin ? "🎁 Formule surprise"
    : mort ? `${modeDisplayName(m, j, true)} (${modeNomOrigine(m)})` : modeDisplayName(m, j);
  const catLabel = g => `${nomFormule(g.mode, g.with_joker)} · ${g.time_per_move ? g.time_per_move + ' s' : 'illimité'}`;
  const groups = []; const byKey = {};
  for (const g of (games || [])) {
    const k = catKey(g);
    if (!byKey[k]) { byKey[k] = { label: catLabel(g), games: [] }; groups.push(byKey[k]); }
    byKey[k].games.push(g);
  }
  // Tournoi de la Mort : la carte de Jigsaw (jouée en dernier) toujours en fin de liste.
  if (mort) groups.sort((a, b) => (a.games[0].mode === "puzzle") - (b.games[0].mode === "puzzle"));

  // Panneau : progression de tous les joueurs (barre + fraction + négatif en cours).
  const total = gameIds.length;
  const progList = Object.values(prog).sort((a, b) => b.done - a.done || b.neg - a.neg || a.name.localeCompare(b.name, "fr"));
  const progHTML = progList.length ? `
    <div style="margin-bottom:16px">
      <h3 style="margin:0 0 8px;font-size:1rem">👥 Progression des joueurs</h3>
      <div style="display:flex;flex-direction:column;gap:7px">${progList.map(p => `
        <div style="display:flex;align-items:center;gap:10px;font-size:.9rem">
          <span style="flex:0 0 150px;font-weight:600;white-space:nowrap;text-align:right">${escapeHtml(p.name)}</span>
          ${bar(p.done, total, progFill(p.done, total))}
          <span style="flex:0 0 46px;text-align:right;color:var(--ink-soft)">${p.done}/${total}</span>
          <span class="neg" style="flex:0 0 52px;text-align:right;font-weight:700">${p.neg}</span>
        </div>`).join("")}</div>
    </div>` : "";

  // Parties groupées par type, en grille (≈ 6 cartes sur 2 lignes ; 1 colonne sur
  // mobile). Chaque carte est un menu dépliant qui montre ses parties au clic.
  const groupsHTML = (games || []).length === 0
    ? `<p class="muted">${admin ? "Aucune partie. Génère-en une." : "Aucune partie disponible."}</p>`
    : `<div class="pg-groups${groups.length === 1 ? " single" : ""}">${groups.map((grp) => {
        const done = grp.games.filter(g => playedIds.has(g.id)).length;
        const tot = grp.games.length;
        return `<details class="pg-group"${groups.length === 1 ? " open" : ""}>
          <summary>
            <span class="caret">▸</span>
            <span class="pg-group-label"><span>${(([nom, temps]) => temps == null ? escapeHtml(nom) : `${escapeHtml(nom)} <span class="pg-group-temps">· ${escapeHtml(temps)}</span>`)(grp.label.split(/ · (?=[^·]*$)/))}</span></span>
            <span class="pg-group-count">${done}/${tot}</span>
            ${bar(done, tot, progFill(done, tot))}
          </summary>
          <div class="pg-mini-list" style="margin:12px 4px 16px">${grp.games.map(makeCard).join("")}</div>
        </details>`;
      }).join("")}</div>`;

  // Tournoi de la Mort : on prévient avant de lancer une partie qu'elle ne se quitte pas.
  const avertMort = (mortMobile ? `
    <div class="mort-avert" role="note">
      <strong>💻 Jigsaw sur ordinateur</strong>
      ${escapeHtml(MSG_MORT_MOBILE)} Les autres parties se jouent aussi sur téléphone et tablette.
    </div>` : "") + (mort ? `
    <div class="mort-avert" role="note">
      <strong>☠️ Parties impossibles à quitter en cours de coup</strong>
      Si tu quittes une partie commencée (retour, autre page, fermeture de l'onglet), elle compte comme
      <strong>abandonnée</strong> : les coups restants s'ajoutent à ton négatif. Pour faire une pause,
      utilise le bouton <strong>⏸ Pause</strong> : elle commence à la fin du coup en cours, et tu peux
      alors quitter la page et reprendre plus tard.
    </div>` : "");
  // Tournoi de Noël, côté joueurs du club : ni formule ni liste de parties, un seul bouton.
  const noelHTML = noelT && !admin ? (() => {
    const g = games.find(x => x.id) || null;
    const played = g && playedIds.has(g.id), suspended = g && !played && (suspendedSrv.has(g.id) || suspendedPrepared(g.id));
    const gros = "display:inline-block;padding:14px 30px;border-radius:12px;font-weight:800;font-size:1.15rem;border:none;text-decoration:none";
    const go = g ? `ensureFreshAndNavigate('scrabble/game.html?prepared=${g.id}&tid=${currentTournamentId}')` : "";
    const bouton = genOnly ? ""
      : noelFerme === "avant" ? `<span style="${gros};background:var(--soft);color:var(--ink-soft)">🎁 Le 25 décembre à minuit</span>`
      : played ? `<a style="${gros};background:var(--soft);color:var(--petrol)" href="scrabble/game.html?review=${g.id}&tid=${currentTournamentId}">👁 Revoir ma partie</a>`
      : noelFerme === "termine" ? `<span style="${gros};background:var(--soft);color:var(--ink-soft)">🏁 Tournoi terminé</span>`
      : !g ? `<span style="${gros};background:var(--soft);color:var(--ink-soft)">⏳ Le père Noël emballe la partie…</span>`
      : suspended ? `<button style="${gros};background:#ffcf33;color:var(--petrol-dark);cursor:pointer" onclick="${go}">⏯ Reprendre le tournoi</button>`
      : `<button style="${gros};background:#c8202a;color:#fff;cursor:pointer" onclick="${go}">🎄 Lancer le tournoi</button>`;
    const podium = g && (played || noelFerme === "termine") ? `<div style="margin-top:12px"><button class="btn ghost small" onclick="showGamePodium(${g.id}, 'Tournoi de Noël')">🥇 Classement</button></div>` : "";
    return `<div style="text-align:center;padding:26px 10px 30px">${bouton}
      <p class="muted" style="margin:14px 0 0">${noelFerme === "avant" ? "Le cadeau s'ouvre le 25 décembre à minuit." : "Attention, la partie est longue : tu peux faire une pause entre deux coups et la reprendre plus tard, jusqu'au 6 janvier à minuit."}</p>${podium}</div>`;
  })() : "";
  $("#pgBody").innerHTML = avertMort + progHTML + (noelHTML || groupsHTML);

  loadTournamentStats(tournamentId, games || []);
  loadTournamentLeaderboard(tournamentId, games || [], t.name, nomFormule, { scoreMort: mort });
}

// Classement d'UNE partie : modale listant les joueurs ayant déjà joué cette
// partie, triés par négatif (meilleur d'abord), avec score et temps.
// Classement Marathon : atteint (par temps pour 42 ↑), puis non-atteints (par
// record de streak ↓, puis temps total ↑). `rows` = fiches prepared_game_results
// avec un `summary.m` = { t42, best, reached }. Rend dans `body`.
function renderMarathonRows(body, rows) {
  const me = +state.currentPlayerId || 0;
  const fmtT = (s) => (s == null || s === "") ? "—" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  const list = rows.map(r => ({
    id: r.player_id,
    name: r.players?.name || ("#" + r.player_id),
    reached: !!(r.summary.m && r.summary.m.reached),
    t42: r.summary.m ? r.summary.m.t42 : null,
    best: (r.summary.m && r.summary.m.best) || 0,
    time: r.total_time_seconds || 0,
    mobile: !!r.played_on_mobile,
  }));
  list.sort((a, b) => {
    if (a.reached !== b.reached) return a.reached ? -1 : 1;
    if (a.reached) return (a.t42 || 0) - (b.t42 || 0);
    return (b.best - a.best) || (a.time - b.time);
  });
  const medal = (i) => i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `${i + 1}.`;
  body.innerHTML = `<div class="table-wrap"><table style="width:100%;border-collapse:collapse;font-size:.9rem">
    <thead><tr style="background:var(--petrol);color:#fff">
      <th style="padding:5px 8px;text-align:left">#</th>
      <th style="padding:5px 8px;text-align:left">Joueur</th>
      <th style="padding:5px 8px;text-align:right">🏁 Temps pour 42</th>
      <th style="padding:5px 8px;text-align:right">🔥 Record</th>
    </tr></thead>
    <tbody>${list.map((p, i) => {
      const mob = p.mobile ? `<span title="Jouée sur mobile" style="font-size:.85em">📱</span> ` : "";
      return `<tr${p.id === me ? ' style="background:#fff3cd"' : ''}>
        <td style="padding:5px 8px">${medal(i)}</td>
        <td style="padding:5px 8px">${mob}${escapeHtml(p.name)}</td>
        <td style="padding:5px 8px;text-align:right;white-space:nowrap">${p.reached ? "🏁 " + fmtT(p.t42) : "—"}</td>
        <td style="padding:5px 8px;text-align:right">${p.best}/42</td>
      </tr>`;
    }).join("")}</tbody>
  </table></div>`;
}

// Classement TopSping d'une partie (tournoi) : tour atteint, puis tops ratés, puis négatif.
// Les joueurs encore en lice apparaissent aussi (« en cours », avec leur tour actuel).
async function renderTopSpingRows(body, gameId, stale = () => false) {
  const { TOURS, comparerClassement, nomNiveau } = await import("./scrabble/topsping-regles.js?v=520");
  const { data } = await sb.from("prepared_game_results")
    .select("player_id, summary, paused, played_on_mobile, players(name)").eq("prepared_game_id", gameId);
  const me = +state.currentPlayerId || 0;
  const list = excludeAdminRows(data || []).map(r => {
    const fin = !r.paused && r.summary?.ts, ec = r.paused?.ts;
    if (fin) return { id: r.player_id, name: r.players?.name, niveau: fin.niveau, rates: fin.rates, neg: fin.neg,
      statut: fin.vainqueur ? "🏆 Vainqueur" : fin.ab ? "Abandon" : "Éliminé", mobile: r.played_on_mobile };
    if (ec) return { id: r.player_id, name: r.players?.name, niveau: ec.tour, rates: ec.stats.rates, neg: ec.stats.neg,
      statut: "🎾 En lice", mobile: r.played_on_mobile };
    return null;
  }).filter(Boolean).sort(comparerClassement);
  if (stale()) return;
  if (!list.length) { body.innerHTML = `<p class="muted">Personne n'a encore joué.</p>`; return; }
  const medal = (i) => i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `${i + 1}.`;
  const th = "padding:5px 8px;text-align:left", td = "padding:5px 8px";
  body.innerHTML = `<div class="table-wrap"><table style="width:100%;border-collapse:collapse;font-size:.9rem">
    <thead><tr style="background:var(--petrol);color:#fff">
      <th style="${th}">#</th><th style="${th}">Joueur</th><th style="${th}">Tour atteint</th>
      <th style="${th}">Statut</th><th style="${th};text-align:right">Tops ratés</th><th style="${th};text-align:right">Négatif</th>
    </tr></thead>
    <tbody>${list.map((p, i) => `<tr${p.id === me ? ' style="background:#fff3cd"' : ""}>
      <td style="${td}">${medal(i)}</td>
      <td style="${td}">${p.mobile ? '<span title="Jouée sur mobile" style="font-size:.85em">📱</span> ' : ""}${escapeHtml(p.name || "#" + p.id)}</td>
      <td style="${td}">${escapeHtml(p.niveau >= TOURS.length ? "Finale gagnée" : nomNiveau(p.niveau))}</td>
      <td style="${td}">${p.statut}</td>
      <td style="${td};text-align:right">${p.rates}</td>
      <td style="${td};text-align:right" class="neg">${p.neg}</td>
    </tr>`).join("")}</tbody>
  </table></div>`;
}

window.showGamePodium = async function(gameId, gameName) {
  let modal = document.getElementById("gamePodiumModal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "gamePodiumModal";
    modal.className = "modal";
    modal.innerHTML = `<div class="modal-backdrop" onclick="document.getElementById('gamePodiumModal').hidden=true"></div>
      <div class="modal-content" style="max-width:460px">
        <button class="close" onclick="document.getElementById('gamePodiumModal').hidden=true">×</button>
        <h2 id="gamePodiumTitle" style="margin-top:0;font-size:1.15rem"></h2>
        <div id="gamePodiumBody"></div>
      </div>`;
    document.body.appendChild(modal);
  }
  $("#gamePodiumTitle").textContent = `🥇 Classement — ${gameName || "partie"}`;
  const body = $("#gamePodiumBody");
  body.innerHTML = `<p class="muted">Chargement…</p>`;
  modal.hidden = false;

  const { data: rowsRaw } = await sb.from("prepared_game_results")
    .select("player_id, sum_neg, total_score, total_time_seconds, details, summary, played_on_mobile, players(name)")
    .eq("prepared_game_id", gameId);
  // Exclure les fiches sans coups (parties en pause non terminées).
  const rows = excludeAdminRows(rowsRaw || []).filter(r => Array.isArray(r.details) && r.details.length > 0);
  if (!rows.length) { body.innerHTML = `<p class="muted">Personne n'a encore joué cette partie.</p>`; return; }

  // Marathon : classement dédié (temps pour 42 / record de streak).
  if (rows.some(r => r.summary && r.summary.m)) { renderMarathonRows(body, rows); return; }
  // TopSping : classement au niveau atteint.
  if (rows.some(r => r.summary?.topsping)) { await renderTopSpingRows(body, gameId); return; }

  // Tri : les parties abandonnées en dernier, puis négatif décroissant (0 = meilleur), puis
  // temps croissant (Jigsaw : tout le monde à 0, seul le temps départage les grilles terminées).
  const abandon = r => !!r.summary?.ab;
  // Entre deux abandons, le plus long essai d'abord (Jigsaw : plus de points d'essai).
  rows.sort((a, b) => abandon(a) - abandon(b) || (b.sum_neg || 0) - (a.sum_neg || 0)
    || ((a.total_time_seconds || 0) - (b.total_time_seconds || 0)) * (abandon(a) ? -1 : 1));
  const fmtT = (s) => !s ? "—" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  // Points gagnés sur la partie : points marqués ; Jigsaw (0 point enregistré) : points du
  // barème du tournoi de la Mort, calculés sur le Jigsaw terminé le plus rapide.
  const { pointsJigsaw } = await import("./scrabble/engine.js?v=520");
  const jigsaw = rows.some(r => r.summary?.puzzle || r.details?.[0]?.puzzle);
  const tJig = rows.filter(r => !abandon(r)).map(r => r.total_time_seconds || 0);
  const tMinJig = tJig.length ? Math.min(...tJig) : null;
  const points = r => jigsaw ? pointsJigsaw(r.total_time_seconds || 0, abandon(r), tMinJig) : (r.total_score || 0);
  const medal = (i) => i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `${i + 1}.`;
  const me = +state.currentPlayerId || 0;
  // On mémorise les feuilles de route (détails coup par coup) pour la modale sheet.
  window._podiumRows = {};
  for (const r of rows) window._podiumRows[r.player_id] = { name: r.players?.name || ("#" + r.player_id), details: r.details || [] };
  window._podiumGameName = gameName;
  body.innerHTML = `<div class="table-wrap"><table style="width:100%;border-collapse:collapse;font-size:.9rem">
    <thead><tr style="background:var(--petrol);color:#fff">
      <th style="padding:5px 8px;text-align:left">#</th>
      <th style="padding:5px 8px;text-align:left">Joueur</th>
      <th style="padding:5px 8px;text-align:right">Points</th>
      <th style="padding:5px 8px;text-align:right">Négatif</th>
      <th style="padding:5px 8px;text-align:right">Temps</th>
      <th></th>
    </tr></thead>
    <tbody>${rows.map((r, i) => {
      const mob = r.played_on_mobile ? `<span title="Jouée sur mobile" style="font-size:.85em">📱</span> ` : "";
      const hasSheet = Array.isArray(r.details) && r.details.length > 0;
      const sheetBtn = hasSheet
        ? `<button class="btn ghost small" style="font-size:.75rem;padding:2px 6px" onclick="showPodiumSheet(${r.player_id})" title="Feuille de route">📋</button>`
        : "";
      return `<tr${r.player_id === me ? ' style="background:#fff3cd"' : ''}>
        <td style="padding:5px 8px">${abandon(r) ? "–" : medal(i)}</td>
        <td style="padding:5px 8px">${escapeHtml(r.players?.name || "#" + r.player_id)}</td>
        <td style="padding:5px 8px;text-align:right;font-weight:700">${points(r)}</td>
        <td style="padding:5px 8px;text-align:right" class="${(r.sum_neg || 0) < 0 ? 'neg' : ''}">${r.sum_neg ?? 0}</td>
        <td style="padding:5px 8px;text-align:right;white-space:nowrap">${mob}${fmtT(r.total_time_seconds)}${abandon(r) ? ' <span class="podium-abandon">abandon</span>' : ""}</td>
        <td style="padding:5px 8px;text-align:right">${sheetBtn}</td>
      </tr>`;
    }).join("")}</tbody>
  </table></div>
  <p class="muted" style="font-size:.78rem;margin-top:8px">${rows.length} joueur(s) · classé par négatif (0 = top parfait), puis par temps ; les parties abandonnées sont classées après.${jigsaw ? " Points Jigsaw : 250 pour la grille + 250 − 3 par minute de retard sur le plus rapide ; abandon : 125 à 200 dès 15 minutes de recherche." : ""} 📋 = feuille de route.</p>`;
};

// Feuille de route d'un joueur pour la partie affichée dans le classement (modale
// superposée). Données prises dans window._podiumRows (détails coup par coup).
window.showPodiumSheet = function(playerId) {
  const p = (window._podiumRows || {})[playerId];
  if (!p || !p.details.length) return;
  let modal = document.getElementById("podiumSheetModal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "podiumSheetModal";
    modal.className = "modal";
    modal.style.zIndex = "1200";   // au-dessus de la modale de classement
    modal.innerHTML = `<div class="modal-backdrop" onclick="document.getElementById('podiumSheetModal').hidden=true"></div>
      <div class="modal-content" style="max-width:560px">
        <button class="close" onclick="document.getElementById('podiumSheetModal').hidden=true">×</button>
        <h2 id="podiumSheetTitle" style="margin-top:0;font-size:1.05rem"></h2>
        <div id="podiumSheetBody"></div>
      </div>`;
    document.body.appendChild(modal);
  }
  $("#podiumSheetTitle").textContent = `📋 ${p.name} — ${window._podiumGameName || "partie"}`;
  const coord = (pos) => `<span style="font-size:.75em;color:#888">${pos || ""}</span>`;
  const rackD = (h) => {
    const rack = h.rack || "";
    if (h.kept) { const rest = rack.split(""); for (const ch of h.kept) { const i = rest.indexOf(ch); if (i >= 0) rest.splice(i, 1); } return rest.length ? `${h.kept}+${rest.join("")}` : rack; }
    if (h.freshRack) return "–" + rack;
    return rack;
  };
  const rows = p.details.map(h => {
    const topCell = h.top ? `<strong>${escapeHtml(h.top.word)}</strong> ${coord(h.top.pos)} ${h.top.score}` : "—";
    const playedCell = h.played ? `<strong>${escapeHtml(h.played)}</strong>${h.playedPos ? " " + coord(h.playedPos) : ""} ${h.playerScore}` : "<em>—</em>";
    // Coup raté = top non trouvé (négatif < 0) ou abandon / temps écoulé → surbrillance.
    const missed = (h.neg || 0) < 0 || h.status === "giveup" || h.status === "timeout";
    const t = h.timeMs ? (h.timeMs / 1000).toFixed(1) + "s" : "—";
    return `<tr${missed ? ' style="background:#ffecec"' : ''}>
      <td style="padding:3px 6px">${h.moveNo}</td>
      <td style="padding:3px 6px"><code>${escapeHtml(rackD(h))}</code></td>
      <td style="padding:3px 6px">${topCell}</td>
      <td style="padding:3px 6px">${playedCell}</td>
      <td style="padding:3px 6px;text-align:center" class="${(h.neg || 0) < 0 ? 'neg' : ''}">${(h.neg || 0) < 0 ? h.neg : ''}</td>
      <td style="padding:3px 6px;text-align:right">${t}</td>
    </tr>`;
  }).join("");
  $("#podiumSheetBody").innerHTML = `<div class="table-wrap"><table style="width:100%;border-collapse:collapse;font-size:.85rem;white-space:nowrap">
    <thead><tr style="background:var(--petrol);color:#fff">
      <th style="padding:4px 6px;text-align:left">#</th><th style="padding:4px 6px;text-align:left">Tirage</th>
      <th style="padding:4px 6px;text-align:left">Top</th><th style="padding:4px 6px;text-align:left">Joué</th>
      <th style="padding:4px 6px;text-align:center">Négatif</th>
      <th style="padding:4px 6px;text-align:right">Temps</th>
    </tr></thead><tbody>${rows}</tbody></table></div>`;
  modal.hidden = false;
};

// ===== Classement complet par tournoi (Std / Blitz / Originales) =====
function categorize(g) {
  if (g.with_joker) return "orig";
  // Blitz : soit le mode explicite "blitz", soit une partie Normal générée à
  // 60 s/coup (cas historique où le blitz n'était qu'un réglage de temps).
  if (g.mode === "blitz") return "blitz";
  if (g.mode === "duplicate") return Number(g.time_per_move) === 60 ? "blitz" : "std";
  return "orig";
}
const CAT_LABEL = { std: "Standard", blitz: "Blitz", orig: "Originales" };
const CAT_CLASS = { std: "cat-std", blitz: "cat-blitz", orig: "cat-orig" };

// Détermine le découpage du classement intermédiaire :
//  - mode habituel : 3 blocs (Standard / Blitz / Originales — toutes les
//    originales regroupées) ;
//  - mode « par type » (ex. tournoi « En route vers les ICE ») : un bloc par
//    formule de partie distincte, sans regrouper les originales.
function makeCategorizer(games, byType, modeDisplayName) {
  if (!byType) {
    return { keyOf: categorize, labelOf: (k) => CAT_LABEL[k], order: ["std", "blitz", "orig"] };
  }
  const keyOf = (g) => {
    if (g.mode === "duplicate" && !g.with_joker)
      return Number(g.time_per_move) === 60 ? "blitz" : "std";
    return (g.with_joker ? "j_" : "") + g.mode;
  };
  const labels = {};
  for (const g of games) {
    const k = keyOf(g);
    if (labels[k]) continue;
    labels[k] = k === "std" ? "Standard" : k === "blitz" ? "Blitz"
      : (modeDisplayName ? modeDisplayName(g.mode, g.with_joker) : g.mode);
  }
  const rest = Object.keys(labels).filter(k => k !== "std" && k !== "blitz").sort();
  const order = ["std", "blitz", ...rest].filter(k => labels[k] != null);
  return { keyOf, labelOf: (k) => labels[k] || k, order };
}

// Onglet de classement actif (catégorie), conservé entre deux rendus pour ne pas
// rebasculer vers le général quand un recalcul asynchrone réécrit le classement.
let _lbActiveTab = null;
async function loadTournamentLeaderboard(tournamentId, games, tournamentName, modeDisplayName, opts = {}) {
  const body = $("#tournamentLeaderboardBody");
  // Garde anti-course (cf. loadTournamentStats) : n'écrire que si ce tournoi est
  // toujours celui affiché, pour ne pas se faire écraser par un calcul en vol.
  const stale = () => currentTournamentId !== tournamentId;
  if (!games.length) { if (!stale()) body.innerHTML = `<p class="muted">Pas encore de partie.</p>`; return; }

  // Marathon : classement dédié (temps pour 42, puis record de streak) — seulement
  // pour un tournoi ENTIÈREMENT marathon. Un tournoi mixte (« tournoi de la mort »)
  // retombe sur le classement standard (le marathon y compte par son négatif).
  if (games.length && games.every(g => g.mode === "marathon")) {
    const gIds = games.map(g => g.id);
    const { data: mRows } = await sb.from("prepared_game_results")
      .select("player_id, summary, total_time_seconds, details, played_on_mobile, players(name)")
      .in("prepared_game_id", gIds);
    const mres = excludeAdminRows(mRows || []).filter(r => r.summary && r.summary.m);
    if (!mres.length) { if (!stale()) body.innerHTML = `<p class="muted">Aucun résultat enregistré.</p>`; return; }
    if (!stale()) renderMarathonRows(body, mres);
    return;
  }

  // TopSping : classement dédié (niveau atteint, tops ratés, négatif), joueurs en cours compris.
  if (games.every(g => g.mode === "topsping")) {
    if (!stale()) await renderTopSpingRows(body, games[0].id, stale);
    return;
  }

  // Classement par type de partie pour les tournois « En route vers les ICE ».
  const byType = /en route|ICE/i.test(tournamentName || "");
  const cat = makeCategorizer(games, byType, modeDisplayName);

  // Trier les parties par catégorie + tri naturel par nom (Partie 2 < Partie 10)
  const cats = {};
  for (const k of cat.order) cats[k] = [];
  for (const g of games) { const k = cat.keyOf(g); (cats[k] = cats[k] || []).push(g); }
  for (const k of Object.keys(cats)) {
    cats[k].sort((a, b) => {
      const cmp = a.name.localeCompare(b.name, "fr", { numeric: true, sensitivity: "base" });
      return cmp !== 0 ? cmp : (a.created_at || "").localeCompare(b.created_at || "");
    });
  }
  const gameIds = games.map(g => g.id);

  const { data: resultsRaw } = await cachedQuery(`tlead:${tournamentId}`, () => sb.from("prepared_game_results")
    .select("player_id, prepared_game_id, total_score, sum_neg, total_time_seconds, details, played_on_mobile, players(name)")
    .in("prepared_game_id", gameIds).then(r => ({ data: r.data })));
  // Exclure les fiches sans coups (parties en pause non terminées) : pas de résultat.
  const results = excludeAdminRows(resultsRaw).filter(r => Array.isArray(r.details) && r.details.length > 0);
  if (!results || results.length === 0) { if (!stale()) body.innerHTML = `<p class="muted">Aucun résultat enregistré.</p>`; return; }

  // Index resultats : player_id -> game_id -> result
  const byPlayer = {};
  for (const r of results) {
    if (!byPlayer[r.player_id]) byPlayer[r.player_id] = {
      id: r.player_id, name: r.players?.name || `#${r.player_id}`,
      perGame: {},
    };
    const missed = (r.details || []).filter(h => h.status === "giveup" || h.status === "timeout").length;
    byPlayer[r.player_id].perGame[r.prepared_game_id] = {
      neg: r.sum_neg, time: r.total_time_seconds || 0, missed,
      details: r.details || [],
      totalScore: r.total_score || 0,
      mobile: !!r.played_on_mobile,
    };
  }
  const players = Object.values(byPlayer);

  // Calculer les totaux par catégorie + global
  for (const p of players) {
    p.byCat = {};
    for (const k of cat.order) p.byCat[k] = { neg: 0, time: 0, missed: 0, count: 0 };
    for (const g of games) {
      const r = p.perGame[g.id];
      if (!r) continue;
      const c = p.byCat[cat.keyOf(g)];
      if (!c) continue;
      c.neg += r.neg; c.time += r.time; c.missed += r.missed; c.count++;
    }
    p.total = { neg: 0, time: 0, missed: 0, count: 0 };
    for (const k of cat.order) {
      p.total.neg += p.byCat[k].neg; p.total.time += p.byCat[k].time;
      p.total.missed += p.byCat[k].missed; p.total.count += p.byCat[k].count;
    }
  }

  // Calcul des rangs : par catégorie (par neg DESC car neg ≤ 0) + global
  function rank(getKey, asc = false) {
    const ranks = {};
    const sorted = [...players].sort((a, b) => {
      const va = getKey(a), vb = getKey(b);
      if (va == null) return 1;
      if (vb == null) return -1;
      return asc ? va - vb : vb - va;
    });
    sorted.forEach((p, i) => ranks[p.id] = i + 1);
    return ranks;
  }
  // ----- Complétude & rangs : un rang chiffré n'est attribué qu'aux joueurs
  //       ayant TERMINÉ l'ensemble concerné (toutes les parties pour le
  //       général ; toutes les parties de la catégorie pour chaque bloc). -----
  const rankAmong = (eligible, getVal, asc = false) => {
    const ranks = {};
    eligible.slice().sort((a, b) => asc ? getVal(a) - getVal(b) : getVal(b) - getVal(a))
      .forEach((p, i) => ranks[p.id] = i + 1);
    return ranks;
  };
  const completeGeneral = (p) => games.length > 0 && p.total.count === games.length;
  const completeCat = (p, c) => cats[c].length > 0 && p.byCat[c].count === cats[c].length;

  const genEligible = players.filter(completeGeneral);
  // Tournoi de la Mort (public) : classement général sur le SCORE FINAL = négatif total
  // − 1 point par minute de retard sur le temps total le plus court (parmi ceux qui
  // ont tout terminé). Le négatif reste affiché ; le temps y compte donc un peu.
  if (opts.scoreMort && genEligible.length) {
    const tMin = Math.min(...genEligible.map(p => p.total.time));
    // Jigsaw : 250 (résolution) + 250 − 3 points par minute de retard sur le plus rapide ; abandon : 125 à 200 selon le temps de recherche (dès 15 min).
    const { pointsJigsaw } = await import("./scrabble/engine.js?v=520");
    const jig = games.find(g => g.mode === "puzzle");
    const abandonJig = r => (r?.details || []).some(h => h.status === "giveup");
    const tJig = jig ? players.map(p => p.perGame[jig.id]).filter(r => r && !abandonJig(r)).map(r => r.time) : [];
    const jMin = tJig.length ? Math.min(...tJig) : null;
    for (const p of genEligible) {
      p.retardMin = Math.floor(Math.max(0, p.total.time - tMin) / 60);   // minutes entières
      // Points marqués (positif, le vainqueur en a le plus) moins le retard en minutes.
      p.points = games.reduce((a, g) => a + ((p.perGame[g.id] || {}).totalScore || 0), 0);
      const rj = jig && p.perGame[jig.id];
      p.jigsawPts = rj ? pointsJigsaw(rj.time, abandonJig(rj), jMin) : 0;
      p.scoreFinal = p.points + p.jigsawPts - p.retardMin;
    }
  }
  const rankTotalNeg    = rankAmong(genEligible, p => opts.scoreMort ? p.scoreFinal - p.total.time / 1e7 : p.total.neg);   // à égalité, le plus rapide devant
  const rankNegSeul     = rankAmong(genEligible, p => p.total.neg);   // classement au négatif seul
  const rankTotalTime   = rankAmong(genEligible, p => p.total.time, true);
  const rankTotalMissed = rankAmong(genEligible, p => p.total.missed, true);
  const rankByCat = {};
  for (const c of cat.order) {
    rankByCat[c] = rankAmong(players.filter(p => completeCat(p, c)), p => p.byCat[c].neg);
  }

  const me = +state.currentPlayerId || 0;
  const fmtT = (s) => !s ? "—" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  const rankClass = (r) => r === 1 ? "gold" : r === 2 ? "silver" : r === 3 ? "bronze" : "";
  const orderedCats = cat.order.filter(c => cats[c] && cats[c].length > 0);

  // Contexte pour les modales feuille de route joueur
  const myGameIds = new Set(results.filter(r => r.player_id === me).map(r => r.prepared_game_id));
  window._lbCtx = { games, byPlayer, myGameIds };

  // Liste affichée : les classés (triés par rang) + le joueur courant en plus
  // s'il n'est pas classé (rang "–"), pour qu'il puisse se situer.
  const displayList = (ranks, eligible) => {
    const list = eligible.slice().sort((a, b) => (ranks[a.id] || 1e9) - (ranks[b.id] || 1e9));
    if (me && !list.some(p => p.id === me) && byPlayer[me]) list.push(byPlayer[me]);
    return list;
  };

  // onlyCat : dans un sous-classement (Blitz, Originales…), on ne détaille que
  // les parties de CETTE catégorie ; dans le général, on affiche tout.
  const expandHtml = (p, onlyCat = null) => {
    const catsToShow = onlyCat ? [onlyCat] : orderedCats;
    let html = `<div class="expand-inner"><table>
      <thead><tr><th>Catégorie</th><th>Partie</th><th>Négatif</th><th>Loupés</th><th>Temps</th><th></th></tr></thead><tbody>`;
    for (const c of catsToShow) cats[c].forEach((g) => {
      const r = p.perGame[g.id];
      // Picto 📱 si la partie a été jouée sur mobile — ferré à GAUCHE d'une cellule
      // de largeur fixe, le chrono ferré à droite : ainsi les pictos s'alignent
      // entre eux et les chronos aussi (bords droits alignés), avec un écart réduit.
      const mobileIcon = r && r.mobile ? `<span title="Jouée sur mobile" style="font-size:.9em">📱</span>` : "";
      // Bouton feuille de route : seulement si CE joueur a joué la partie ET que
      // l'utilisateur courant l'a aussi jouée (sinon on dévoilerait une partie
      // non encore jouée par l'utilisateur).
      let sheetBtn = "";
      if (r) {
        if (myGameIds.has(g.id)) {
          sheetBtn = `<button class="btn ghost small" style="font-size:.75rem;padding:3px 8px;font-weight:500" onclick="event.stopPropagation();openPlayerGameSheet('${p.id}', '${g.id}')">📋 Feuille de route</button>`;
        } else {
          sheetBtn = `<span class="muted" style="font-size:.78rem" title="Joue d'abord cette partie pour voir sa feuille de route">🔒</span>`;
        }
      }
      html += `<tr><td>${cat.labelOf(c)}</td><td>${escapeHtml(g.name)}</td><td class="neg">${r ? r.neg : "—"}</td><td>${r ? r.missed : "—"}</td><td style="white-space:nowrap"><span style="display:inline-flex;justify-content:space-between;width:5.5em"><span>${mobileIcon}</span><span>${r ? fmtT(r.time) : "—"}</span></span></td><td style="text-align:right">${sheetBtn}</td></tr>`;
    });
    html += `</tbody></table></div>`;
    return html;
  };

  // ===== Constructeurs de lignes =====
  const genRowFn = (p) => {
    const gr = rankTotalNeg[p.id];
    let row = `<tr class="${p.id === me ? 'me' : ''}" onclick="toggleLbRow(this)" data-pid="${p.id}">
      <td class="rank ${rankClass(gr)}">${gr || "–"}</td>
      <td class="player-name"><span class="player-name-link">${escapeHtml(p.name)}</span></td>`;
    for (const c of orderedCats) {
      const cd = p.byCat[c];
      if (cd.count === 0) { row += `<td class="cat-cell muted">—</td>`; continue; }
      const cr = rankByCat[c][p.id];
      row += `<td class="cat-cell"><span class="cat-neg">${cd.neg}</span><span class="cat-rank">${cr ? "rang " + cr : "—"}</span></td>`;
    }
    row += `<td><strong>${p.total.neg || 0}</strong></td>`;
    if (opts.scoreMort) row += `<td title="${p.scoreFinal != null ? `Points ${p.points} · Jigsaw ${p.jigsawPts} · retard −${p.retardMin}` : ""}"><strong>${p.scoreFinal != null ? p.scoreFinal : "–"}</strong></td>`;
    row += `<td>${fmtT(p.total.time)}</td>
            <td>${p.total.missed}</td>
            ${opts.scoreMort ? `<td class="rank ${rankClass(rankNegSeul[p.id])}" title="Rang au négatif seul">${rankNegSeul[p.id] || "–"}</td>` : ""}
            <td class="rank ${rankClass(rankTotalTime[p.id])}">${rankTotalTime[p.id] || "–"}</td>
            <td class="rank ${rankClass(rankTotalMissed[p.id])}">${rankTotalMissed[p.id] || "–"}</td></tr>`;
    row += `<tr class="expand-row" hidden><td colspan="${5 + orderedCats.length + (opts.scoreMort ? 2 : 0)}">${expandHtml(p)}</td></tr>`;
    return row;
  };
  const catRowFn = (c) => (p) => {
    const cd = p.byCat[c];
    const cr = rankByCat[c][p.id];
    const played = cd.count > 0;
    return `<tr class="${p.id === me ? 'me' : ''}" onclick="toggleLbRow(this)" data-pid="${p.id}">
      <td class="rank ${rankClass(cr)}">${cr || "–"}</td>
      <td class="player-name"><span class="player-name-link">${escapeHtml(p.name)}</span></td>
      <td><strong>${played ? cd.neg : "—"}</strong></td>
      <td>${played ? fmtT(cd.time) : "—"}</td></tr>
      <tr class="expand-row" hidden><td colspan="4">${expandHtml(p, c)}</td></tr>`;
  };

  // ===== En-têtes triables (data-sort) =====
  const th = (key, label, extra = "") => `<th data-sort="${key}" style="cursor:pointer"${extra}>${label}<span class="lb-arrow"></span></th>`;
  let genHeader = `<thead><tr>${th("rank", "#")}${th("name", "Joueur")}`;
  for (const c of orderedCats) genHeader += th("cat_" + c, `${cat.labelOf(c)}<br><small style="font-weight:400;text-transform:none">${cats[c].length} partie${cats[c].length > 1 ? 's' : ''}</small>`);
  genHeader += `${th("sumNeg", "∑ Nég.")}${opts.scoreMort ? th("score", "Score final", ' title="Points marqués + points Jigsaw − 1 point par minute de retard sur le plus rapide"') : ""}${th("sumTime", "∑ Temps")}${th("sumMiss", "∑ Loupés")}${opts.scoreMort ? th("rankN", "R-N", ' title="Rang au négatif seul"') : ""}${th("rankT", "R-T", ' title="Rang temps"')}${th("rankL", "R-L", ' title="Rang loupés"')}</tr></thead>`;
  const catHeader = `<thead><tr>${th("rank", "#")}${th("name", "Joueur")}${th("catNeg", "∑ Négatif")}${th("catTime", "∑ Temps")}</tr></thead>`;

  // ===== Accesseurs de tri =====
  const genCols = {
    rank:    p => rankTotalNeg[p.id] || 1e9,
    name:    p => p.name.toLowerCase(),
    sumNeg:  p => -(p.total.neg || 0),
    score:   p => p.scoreFinal != null ? -p.scoreFinal : 1e9,
    sumTime: p => p.total.time || 1e12,
    sumMiss: p => p.total.missed || 0,
    rankN:   p => rankNegSeul[p.id] || 1e9,
    rankT:   p => rankTotalTime[p.id] || 1e9,
    rankL:   p => rankTotalMissed[p.id] || 1e9,
  };
  for (const c of orderedCats) genCols["cat_" + c] = p => p.byCat[c].count ? -(p.byCat[c].neg || 0) : 1e9;
  const catCols = (c) => ({
    rank:    p => rankByCat[c][p.id] || 1e9,
    name:    p => p.name.toLowerCase(),
    catNeg:  p => p.byCat[c].count ? -(p.byCat[c].neg || 0) : 1e9,
    catTime: p => p.byCat[c].time || 1e12,
  });

  // ===== Panneaux =====
  const catMetaStd = { std: "Parties standard", blitz: "Parties blitz", orig: "Parties originales" };
  const catMeta = (c) => byType ? cat.labelOf(c) : (catMetaStd[c] || cat.labelOf(c));
  const panels = [{
    k: "gen", label: "Classement général", header: genHeader, rowFn: genRowFn, cols: genCols,
    list: displayList(rankTotalNeg, genEligible), colspan: 5 + orderedCats.length + (opts.scoreMort ? 2 : 0),
    empty: "Aucun joueur n'a encore terminé toutes les parties.",
  }];
  // Tournoi de la Mort : toutes les parties sont des originales → l'onglet « Parties
  // originales » répéterait le général, on ne garde que le classement général.
  for (const c of (opts.scoreMort ? [] : cat.order)) {
    if (!cats[c] || !cats[c].length) continue;
    panels.push({
      k: c, label: catMeta(c), header: catHeader, rowFn: catRowFn(c), cols: catCols(c),
      list: displayList(rankByCat[c], players.filter(pp => completeCat(pp, c))), colspan: 4,
      empty: "Aucun joueur n'a encore terminé ce bloc.",
    });
  }
  const panelTable = (pn) => `<table class="lb-compact">${pn.header}<tbody>${
    pn.list.map(pn.rowFn).join("") || `<tr><td colspan="${pn.colspan}" class="muted">${pn.empty}</td></tr>`
  }</tbody></table>`;

  const tabBase = "padding:7px 13px;border:none;border-bottom:2px solid transparent;background:transparent;color:var(--ink-soft);font-weight:600;font-size:.85rem;cursor:pointer";
  const tabActive = "padding:7px 13px;border:none;border-bottom:2px solid var(--petrol);background:transparent;color:var(--petrol);font-weight:700;font-size:.85rem;cursor:pointer";

  if (stale()) return;   // tournoi changé pendant le calcul → on n'écrase pas
  // Onglet actif conservé d'un rendu à l'autre : si un recalcul asynchrone
  // réécrit le classement pendant qu'on consulte une catégorie, on ne rebascule
  // pas vers le général.
  const activeKey = panels.some(pn => pn.k === _lbActiveTab) ? _lbActiveTab : panels[0].k;
  body.innerHTML = `
    <div style="display:flex;flex-wrap:wrap;gap:2px;border-bottom:1px solid rgba(0,0,0,.08);margin-bottom:10px">${
      panels.map((pn) => `<button data-lbtab="${pn.k}" style="${pn.k === activeKey ? tabActive : tabBase}">${pn.label}</button>`).join("")
    }</div>
    ${panels.map((pn) => `<div data-lbpanel="${pn.k}" style="display:${pn.k === activeKey ? 'block' : 'none'}">${panelTable(pn)}</div>`).join("")}
    <p class="muted" style="margin-top:8px;font-size:.78rem">Rang attribué après avoir terminé l'ensemble · clique sur une colonne pour trier · clique sur un joueur pour le détail.${opts.scoreMort ? " · <strong>#</strong> = classement au <strong>score final</strong> (points marqués + points Jigsaw − 1 point par minute de retard sur le plus rapide, le plus élevé gagne ; Jigsaw, 500 au maximum : terminé = 250 + 250 − 3 points par minute de retard sur le Jigsaw le plus rapide ; abandonné = 125 points à partir de 15 minutes de recherche, puis au prorata jusqu'à 200 à 30 minutes) · <strong>R-N</strong> = rang au négatif seul · <strong>R-T</strong> = rang au temps seul." : ""}</p>`;

  // Bascule d'onglets (mémorise le choix pour survivre à un re-render)
  body.querySelectorAll("button[data-lbtab]").forEach(btn => {
    btn.onclick = () => {
      const k = btn.dataset.lbtab;
      _lbActiveTab = k;
      body.querySelectorAll("button[data-lbtab]").forEach(b => b.setAttribute("style", b === btn ? tabActive : tabBase));
      body.querySelectorAll("div[data-lbpanel]").forEach(pan => pan.style.display = pan.dataset.lbpanel === k ? "block" : "none");
    };
  });

  // Tri par clic sur en-tête (indépendant par panneau)
  const sortState = {};
  for (const pn of panels) {
    const panelEl = body.querySelector(`div[data-lbpanel="${pn.k}"]`);
    if (!panelEl) continue;
    panelEl.querySelectorAll("th[data-sort]").forEach(thEl => {
      thEl.onclick = () => {
        const key = thEl.dataset.sort;
        const st = sortState[pn.k] || { key: "rank", dir: "asc" };
        if (st.key === key) st.dir = st.dir === "asc" ? "desc" : "asc";
        else { st.key = key; st.dir = "asc"; }
        sortState[pn.k] = st;
        const get = pn.cols[key];
        const sorted = pn.list.slice().sort((a, b) => {
          const va = get(a), vb = get(b);
          if (va < vb) return st.dir === "asc" ? -1 : 1;
          if (va > vb) return st.dir === "asc" ? 1 : -1;
          return 0;
        });
        panelEl.querySelector("tbody").innerHTML = sorted.map(pn.rowFn).join("");
        panelEl.querySelectorAll("th[data-sort] .lb-arrow").forEach(s => s.textContent = "");
        const arrow = panelEl.querySelector(`th[data-sort="${key}"] .lb-arrow`);
        if (arrow) arrow.textContent = st.dir === "asc" ? " ▲" : " ▼";
      };
    });
  }
}

window.toggleLbRow = function(tr) {
  const next = tr.nextElementSibling;
  if (next?.classList.contains("expand-row")) next.hidden = !next.hidden;
};

// ===== Stats agrégées par tournoi (Phase F) =====
async function loadTournamentStats(tournamentId, games) {
  const body = $("#tournamentStatsBody");
  // Garde anti-course : cette fonction fait des appels async (requête + import +
  // rejeu de plateau) et peut se terminer APRÈS qu'on a changé de tournoi. On
  // n'écrit dans le DOM que si le tournoi affiché est toujours celui-ci (sinon on
  // écraserait les stats d'un tournoi par celles d'un autre).
  const stale = () => currentTournamentId !== tournamentId;
  const shameEl = () => $("#tournamentShameBody");
  if (!games.length) {
    if (!stale()) { body.innerHTML = `<p class="muted">Pas encore de partie dans ce tournoi.</p>`; if (shameEl()) shameEl().innerHTML = ""; }
    return;
  }
  // Marathon : les stats « duplicate » (solos, négatifs moyens…) n'ont pas de sens
  // pour un tournoi entièrement marathon → on masque le panneau (classement dédié).
  if (games.length && games.every(g => g.mode === "marathon")) {
    if (!stale()) { body.innerHTML = `<p class="muted">Statistiques non applicables au Marathon — voir le classement.</p>`; if (shameEl()) shameEl().innerHTML = ""; }
    return;
  }
  if (games.every(g => g.mode === "topsping")) {
    if (!stale()) { body.innerHTML = `<p class="muted">Statistiques non applicables à TopSping — voir le classement.</p>`; if (shameEl()) shameEl().innerHTML = ""; }
    return;
  }

  const gameIds = games.map(g => g.id);
  // Colonnes explicites (pas de `diagnostics`) — économie d'egress.
  const { data: resultsRaw } = await cachedQuery(`tstats:${tournamentId}`, () => sb.from("prepared_game_results")
    .select("player_id, prepared_game_id, sum_neg, total_score, total_time_seconds, finished_at, details, played_on_mobile, players(name)")
    .in("prepared_game_id", gameIds).then(r => ({ data: r.data })));
  // Exclure les fiches sans coups (parties en pause non terminées).
  const results = excludeAdminRows(resultsRaw).filter(r => Array.isArray(r.details) && r.details.length > 0);

  if (!results || results.length === 0) {
    if (!stale()) { body.innerHTML = `<p class="muted">Aucun joueur n'a encore terminé une partie de ce tournoi.</p>`; if (shameEl()) shameEl().innerHTML = ""; }
    return;
  }

  // === Aggréger par joueur ===
  const byPlayer = {};
  for (const r of results) {
    const pid = r.player_id;
    if (!byPlayer[pid]) byPlayer[pid] = {
      id: pid, name: r.players?.name || `#${pid}`,
      games: 0, sumNeg: 0, sumTime: 0,
      bestSingleTime: Infinity,
      solos: 0,
      results: [],
    };
    const p = byPlayer[pid];
    p.games++;
    p.sumNeg += r.sum_neg;
    // Pour le meilleur temps individuel : on EXCLUT les parties abandonnées
    const isAbandoned = Array.isArray(r.details) && r.details.length > 0 && r.details[0]?.abandonedGame === true;
    if (r.total_time_seconds) {
      p.sumTime += r.total_time_seconds;
      if (!isAbandoned) {
        p.bestSingleTime = Math.min(p.bestSingleTime, r.total_time_seconds);
      }
    }
    p.results.push(r);
  }

  // === Calcul des solos joueurs + solos ordinateur ===
  const byGame = {};
  for (const r of results) (byGame[r.prepared_game_id] ||= []).push(r);
  const soloList = [];         // solos joueurs  : { gid, moveNo, pid }
  const computerSoloList = []; // solos ordinateur : { gid, moveNo, gameName }
  const gameMap = Object.fromEntries(games.map(g => [g.id, g]));
  for (const [gid, rs] of Object.entries(byGame)) {
    const finishers = new Set(rs.filter(r => Array.isArray(r.details) && r.details.length).map(r => r.player_id));
    if (finishers.size < 2) continue;
    // Construire deux maps par numéro de coup :
    //   topsByMove[mv]    → liste de player_ids ayant trouvé le top
    //   playedByMove[mv]  → Set de player_ids ayant RÉELLEMENT joué ce coup
    // Le 2e sert à exiger qu'un coup soit présent dans ≥2 feuilles de route pour
    // être considéré : cela exclut les coups ORPHELINS d'une ancienne version de
    // la partie (régénérée plus courte) qui ne subsistent que dans une fiche
    // périmée — ex. un « coup 22 » alors que la partie n'a plus que 21 coups.
    const topsByMove = {};
    const playedByMove = {};
    for (const r of rs) {
      for (const h of (r.details || [])) {
        (playedByMove[h.moveNo] ||= new Set()).add(r.player_id);
        if (h.status === "top") {
          (topsByMove[h.moveNo] ||= []).push(r.player_id);
        }
      }
    }
    // Solos joueurs : un seul joueur a topé un coup joué par au moins 2 joueurs.
    for (const [moveNo, list] of Object.entries(topsByMove)) {
      if (list.length === 1 && (playedByMove[moveNo]?.size || 0) >= 2) {
        const pid = list[0];
        if (byPlayer[pid]) byPlayer[pid].solos++;
        soloList.push({ gid: +gid, moveNo: +moveNo, pid });
      }
    }
    // Solos ordinateur : coup joué par ≥2 joueurs, topé par AUCUN.
    const gameName = gameMap[+gid]?.name || `#${gid}`;
    for (const [moveNo, players] of Object.entries(playedByMove)) {
      if (players.size >= 2 && !topsByMove[moveNo]) {
        computerSoloList.push({ gid: +gid, moveNo: +moveNo, gameName });
      }
    }
  }
  // Trier par partie puis numéro de coup
  computerSoloList.sort((a, b) => a.gid - b.gid || a.moveNo - b.moveNo);

  const players = Object.values(byPlayer);
  const me = +state.currentPlayerId || 0;
  const fmtT = (s) => !isFinite(s) || !s ? "—" : `${Math.floor(s/60)}:${String(s%60).padStart(2,"0")}`;

  // Top-N pour chaque critère
  const topN = (arr, n = 3, key, asc = false) => {
    const sorted = [...arr].sort((a, b) => asc ? a[key] - b[key] : b[key] - a[key]);
    return sorted.slice(0, n).filter(p => p[key] != null && isFinite(p[key]) && p[key] !== 0 || key === "sumNeg");
  };

  const renderRow = (p, val) => `
    <li class="${p.id === me ? 'me' : ''}">
      <strong>${escapeHtml(p.name)}</strong>
      <span style="float:right">${val}</span>
    </li>`;

  // Solos : sous chaque pseudo, un bouton "Rejouer" par solo (coup trouvé seul).
  // Styles inline (comme le bouton "Jouer") pour être insensible au cache CSS.
  // Le rejeu n'est cliquable que si le joueur courant a DÉJÀ joué la partie
  // correspondante (sinon on spoile une partie non encore jouée).
  const myPlayedGames = new Set(
    results.filter(r => r.player_id === me && Array.isArray(r.details) && r.details.length)
           .map(r => r.prepared_game_id));
  const _soloBtnStyle = "display:inline-block;text-decoration:none;padding:5px 12px;border-radius:6px;font-weight:600;font-size:.85rem;background:var(--yellow);color:var(--petrol-dark);white-space:nowrap";
  const _soloBtnDisabled = "display:inline-block;padding:5px 12px;border-radius:6px;font-weight:600;font-size:.85rem;background:#e6e9eb;color:#9aa6ac;white-space:nowrap;cursor:not-allowed";
  const soloReplayBtn = (gid, moveNo) => {
    if (!myPlayedGames.has(gid)) {
      return `<span style="${_soloBtnDisabled}" title="Joue d'abord cette partie pour pouvoir la rejouer">↻ Rejouer</span>`;
    }
    return `<a style="${_soloBtnStyle}" href="scrabble/game.html?puzzle=${gid}&move=${moveNo}&tid=${currentTournamentId}">↻ Rejouer</a>`;
  };
  const solosByPlayer = {};
  for (const s of soloList) (solosByPlayer[s.pid] ||= []).push(s);
  for (const k in solosByPlayer) solosByPlayer[k].sort((a, b) => a.gid - b.gid || a.moveNo - b.moveNo);
  const cardSolos = `
    <h3>🏆 Solos</h3>
    <ul style="list-style:none;padding:0;margin:0">${
      topN(players, 5, "solos").map((p, i) => `
        <li style="padding:6px 0;border-bottom:1px solid rgba(0,0,0,.06)${p.id === me ? ';color:var(--petrol)' : ''}">
          <div style="display:flex;align-items:baseline;gap:6px">
            <span style="color:var(--ink-soft)">${i + 1}.</span>
            <strong style="flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(p.name)}</strong>
            <span style="color:var(--ink-soft)">${p.solos}</span>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 0 16px">${(solosByPlayer[p.id] || []).map(s => soloReplayBtn(s.gid, s.moveNo)).join("")}</div>
        </li>`).join("") || '<li class="muted">Aucun solo pour l\'instant</li>'
    }</ul>`;
  // Solos ordinateur : regroupés par partie pour l'affichage
  const csByGame = {};
  for (const s of computerSoloList) (csByGame[s.gid] ||= { gid: s.gid, gameName: s.gameName, moves: [] }).moves.push(s.moveNo);
  const cardComputerSolos = `
    <h3>🤖 Solos ordinateur</h3>
    ${
    computerSoloList.length === 0
      ? `<p class="muted">✅ Aucun — tous les tops ont été trouvés !</p>`
      : `<ul style="list-style:none;padding:0;margin:0">${
          Object.values(csByGame).map(g => `
            <li style="padding:6px 0;border-bottom:1px solid rgba(0,0,0,.06)">
              <div style="display:flex;align-items:baseline;gap:6px;margin-bottom:4px">
                <strong style="flex:1">${escapeHtml(g.gameName.replace(/^(Partie\s+\d+).*$/i, '$1'))}</strong>
                <span style="color:var(--ink-soft)">${g.moves.length} coup${g.moves.length > 1 ? 's' : ''}</span>
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:6px;margin-left:16px">${
                g.moves.map(moveNo => soloReplayBtn(g.gid, moveNo)).join("")
              }</div>
            </li>`).join("")
        }</ul>`
    }`;
  const cardBestTime = `
    <h3>⏱ Meilleur temps sur une partie</h3>
    <ol>${topN(players.filter(p => isFinite(p.bestSingleTime)), 5, "bestSingleTime", true).map(p => renderRow(p, fmtT(p.bestSingleTime))).join("") || '<li class="muted">—</li>'}</ol>`;
  const cardCumulTime = `
    <h3>⌛ Meilleur temps cumulé</h3>
    <ol>${topN(players.filter(p => p.sumTime > 0 && p.games === games.length), 5, "sumTime", true).map(p => renderRow(p, fmtT(p.sumTime))).join("") || '<li class="muted">Aucun joueur n\'a fait toutes les parties</li>'}</ol>`;
  const cardCumulNeg = `
    <h3>📉 Meilleur négatif cumulé</h3>
    <ol>${topN(players.filter(p => p.games === games.length), 5, "sumNeg").map(p => renderRow(p, p.sumNeg)).join("") || '<li class="muted">Aucun joueur n\'a fait toutes les parties</li>'}</ol>`;

  // ===== HALL OF SHAME =====
  for (const p of players) {
    p.invalidCount = 0;
    for (const r of (p.results || []))
      for (const m of (r.details || [])) p.invalidCount += (m.invalidCount || 0);
  }
  const antiCount = {};
  for (const [, rs] of Object.entries(byGame)) {
    if (rs.length < 2) continue;
    const topsByMv = {};
    for (const r of rs) {
      for (const h of (r.details || [])) {
        (topsByMv[h.moveNo] ||= { tops: new Set(), all: new Set() }).all.add(r.player_id);
        if (h.status === "top") topsByMv[h.moveNo].tops.add(r.player_id);
      }
    }
    for (const d of Object.values(topsByMv)) {
      if (d.all.size < 2) continue;
      const missed = [...d.all].filter(pid => !d.tops.has(pid));
      if (missed.length === 1) antiCount[missed[0]] = (antiCount[missed[0]] || 0) + 1;
    }
  }
  for (const p of players) p.antiSolos = antiCount[p.id] || 0;
  for (const p of players) {
    const ts = (p.results || [])
      .filter(r => r.total_time_seconds > 0 && !(Array.isArray(r.details) && r.details[0]?.abandonedGame))
      .map(r => r.total_time_seconds);
    p.worstSingleTime = ts.length ? Math.max(...ts) : 0;
  }
  // Scrabbles ratés : un coup où le TOP était un scrabble (le joueur aurait pu
  // poser tous ses jetons et toucher la prime) mais où le joueur ne l'a pas fait.
  // On détermine « le top est un scrabble » en REjouant le plateau coup par coup
  // (nombre de NOUVELLES tuiles posées par le top == clé de prime du mode), ce qui
  // est fiable même sur d'anciennes parties (le hadBonus stocké est non fiable).
  const { emptyBoard, applyMove, GAME_MODES } = await import("./scrabble/engine.js?v=520");
  const gameById = {};
  for (const g of games) gameById[g.id] = g;
  const bonusesOf = (gid) => (GAME_MODES[gameById[gid]?.mode] || GAME_MODES.duplicate).bonuses || { 7: 50 };

  const topScrabbleByGame = {};   // gid → Set(moveNo) où le top est un scrabble
  for (const [gid, rs] of Object.entries(byGame)) {
    const bonuses = bonusesOf(gid);
    const topByMove = {};
    for (const r of rs) for (const h of (r.details || [])) {
      if (h.top && h.top.word && h.top.row != null && topByMove[h.moveNo] == null) topByMove[h.moveNo] = h.top;
    }
    const moveNos = Object.keys(topByMove).map(Number).sort((a, b) => a - b);
    let board = emptyBoard();
    const set = new Set();
    for (const mv of moveNos) {
      const t = topByMove[mv];
      const dr = t.dir === "V" ? 1 : 0, dc = t.dir === "H" ? 1 : 0;
      let placed = 0;
      for (let i = 0; i < t.word.length; i++) {
        const rr = t.row + i * dr, cc = t.col + i * dc;
        if (board[rr] && !board[rr][cc]) placed++;
      }
      if (bonuses[placed]) set.add(mv);
      board = applyMove(board, { word: t.word, row: t.row, col: t.col, dir: t.dir, blanks: t.blanks || [] });
    }
    topScrabbleByGame[gid] = set;
  }

  for (const p of players) p.missedScrabbles = 0;
  // La rubrique n'est fiable que si TOUTES les feuilles du tournoi sont au
  // format v:2 (placedCount = meilleur nb de jetons posés, capturé même sur les
  // coups abandonnés). Les feuilles antérieures mettaient placedCount=0 sur les
  // abandons → impossible de savoir si le joueur avait posé un scrabble → on
  // masque la rubrique pour tout le tournoi ("—").
  const scrabbleReliable = players.every(p =>
    (p.results || []).every(r =>
      !(r.details || []).length || (r.details || []).every(m => m.v >= 2)));
  if (scrabbleReliable) {
    for (const p of players) {
      for (const r of (p.results || [])) {
        const scrabbleMoves = topScrabbleByGame[r.prepared_game_id];
        if (!scrabbleMoves) continue;
        const bonuses = bonusesOf(r.prepared_game_id);
        for (const m of (r.details || [])) {
          if (!scrabbleMoves.has(m.moveNo)) continue;        // le top n'était pas un scrabble
          // Le joueur a posé un scrabble (son meilleur mot atteint la prime) →
          // pas de raté, même si ce n'était pas le top.
          if (bonuses[m.placedCount]) continue;
          p.missedScrabbles++;
        }
      }
    }
  }
  const shRow = (p, val) => `<li class="${p.id === me ? 'me' : ''}"><strong>${escapeHtml(p.name)}</strong><span style="float:right">${val}</span></li>`;
  const cardShame = `<h2>🧐 Les Taupissimes !</h2>
    <div class="shame-grid">
      <div><h4>💩 Mots faux</h4><ol>${[...players].sort((a,b)=>b.invalidCount-a.invalidCount).filter(p=>p.invalidCount>0).slice(0,5).map(p=>shRow(p,p.invalidCount+' mot'+(p.invalidCount>1?'s':''))).join('')||'<li class="muted">Pas encore de données</li>'}</ol></div>
      <div><h4>🫣 Anti-solos</h4><ol>${[...players].sort((a,b)=>b.antiSolos-a.antiSolos).filter(p=>p.antiSolos>0).slice(0,5).map(p=>shRow(p,p.antiSolos+' coup'+(p.antiSolos>1?'s':''))).join('')||'<li class="muted">—</li>'}</ol></div>
      <div><h4>🐢 Partie la plus lente</h4><ol>${[...players].sort((a,b)=>b.worstSingleTime-a.worstSingleTime).filter(p=>p.worstSingleTime>0).slice(0,5).map(p=>shRow(p,fmtT(p.worstSingleTime))).join('')||'<li class="muted">—</li>'}</ol></div>
      <div><h4>😤 Scrabbles ratés</h4><ol>${[...players].sort((a,b)=>b.missedScrabbles-a.missedScrabbles).filter(p=>p.missedScrabbles>0).slice(0,5).map(p=>shRow(p,p.missedScrabbles+' scrabble'+(p.missedScrabbles>1?'s':''))).join('')||'<li class="muted">—</li>'}</ol></div>
    </div>`;

  // Toujours actif ? Sinon on abandonne l'écriture (course entre deux tournois).
  if (stale()) return;
  body.innerHTML = `
    <div class="tournament-stats-grid">
      <div class="t-stat-card">${cardSolos}</div>
      <div class="t-stat-card">${cardComputerSolos}</div>
      <div class="t-stat-card">${cardBestTime}</div>
      <div class="t-stat-card">${cardCumulTime}</div>
      <div class="t-stat-card">${cardCumulNeg}</div>
    </div>`;

  const shameContainer = $("#tournamentShameBody");
  if (shameContainer) {
    shameContainer.innerHTML = `<div class="card t-stat-card shame" style="margin-top:0">${cardShame}</div>`;
  }
}

$("#tCreate").onclick = async () => {
  if (!canGenerate()) return alert("Réservé à la génération de tournois.");
  const name = $("#tName").value.trim();
  if (!name) return alert("Donne un nom au tournoi.");
  const { data, error } = await sb.from("tournaments").insert({
    name, created_by_player_id: state.currentPlayerId ? +state.currentPlayerId : null,
  }).select().single();
  if (error) return alert(error.message);
  $("#tName").value = "";
  await autoArchiveOldest();        // garder max 10 actifs
  await loadTournaments();
  openTournament(data.id);          // ouvrir directement le tournoi créé
};

// Quand on change de mode, mettre à jour le temps/coup par défaut
// ---- Générateur de tournoi par lot (admin) ----
// Liste d'options de formules (mêmes que le menu, hors « Snake » masqué).
const PG_STD_OPTIONS = `
  <option value="duplicate">Normal</option>
  <option value="blitz">Blitz</option>
  <option value="7sur8">7 sur 8</option>
  <option value="7et8">7 et 8</option>
  <option value="789">7, 8 et 9</option>`;
const PG_SUPER_OPTIONS = `
  <optgroup label="Formules superoriginales">
    <option value="sablier">Sablier</option>
    <option value="gigogne">Gigogne</option>
    <option value="anglaise">À l'anglaise</option>
    <option value="lettrecachee">Lettre cachée</option>
    <option value="voyelles">Voyelles</option>
    <option value="marathon">Marathon (10 parties)</option>
    <option value="6lettres">6 lettres</option>
    <option value="7sur15">7 sur 15</option>
    <option value="jokerpayant">Joker payant</option>
    <option value="horizvert">Horizontal/Vertical</option>
    <option value="topsoustop">Top/sous-top</option>
    <option value="infjoker">Double joker infini</option>
    <option value="grillerandom">Grille random</option>
    <option value="grillecoeur">Grille cœur</option>
    <option value="paques">Pâques (œufs cachés)</option>
    <option value="lettrechoix">Tirage complétif (dé)</option>
    <option value="invasion">Invasion</option>
    <option value="puzzle">Grille puzzle (Jigsaw — à placer en dernier)</option>
    <option value="cube">Grille cube (tournoi de Noël — génération ≈ 1 à 2 min)</option>
  </optgroup>`;
// Les formules superoriginales ne sont proposées qu'au pseudo « stof ».
function pgModeOptions() { return PG_STD_OPTIONS + (superAdmin() ? PG_SUPER_OPTIONS : ""); }
const PG_STD_MODES = ["duplicate", "blitz", "7sur8", "7et8", "789"];   // modes où le joker est optionnel
// Temps par défaut (s/coup) par mode — doit refléter GAME_MODES[mode].defaultTime
// d'engine.js. Sert à préremplir le champ « temps » du générateur (le générateur
// relit GAME_MODES, mais l'UI a besoin d'une valeur immédiate, sans import async).
const PG_DEFAULT_TIME = {
  duplicate: 120, blitz: 60, "7sur8": 120, "7et8": 120, "789": 120,
  "6lettres": 66, hyperblitz: 30, "7sur15": 240, jokerpayant: 120,
  horizvert: 120, topsoustop: 180, infjoker: 120, grillerandom: 120, grillecoeur: 120, paques: 120, lettrechoix: 120, sablier: 120, gigogne: 120, anglaise: 120, lettrecachee: 120, voyelles: 120, marathon: 120,
  invasion: 120, puzzle: 120, cube: 240,
};
const pgDefaultTime = (mode) => PG_DEFAULT_TIME[mode] ?? 120;

function pgAddRecipeLine() {
  const cont = $("#pgRecipe");
  if (!cont) return;
  const row = document.createElement("div");
  row.className = "pg-line";
  row.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap";
  row.innerHTML = `
    <select class="pg-line-mode" style="flex:1 1 200px">${pgModeOptions()}</select>
    <label style="display:inline-flex;align-items:center;gap:4px;font-size:.85rem"><input type="checkbox" class="pg-line-joker"> Joker</label>
    <label style="display:inline-flex;align-items:center;gap:4px;font-size:.85rem">⏱<input type="number" class="pg-line-time" min="5" max="600" step="5" value="120" style="width:78px" title="Temps par coup (secondes)"> s</label>
    <span class="muted">×</span>
    <input type="number" class="pg-line-qty" min="1" max="50" value="1" style="width:64px">
    <button class="btn ghost small pg-line-del" title="Retirer cette formule">✖</button>`;
  const modeSel = row.querySelector(".pg-line-mode");
  const timeInput = row.querySelector(".pg-line-time");
  // Le temps suit le défaut du mode tant que l'utilisateur ne l'a pas modifié à la main.
  let timeTouched = false;
  timeInput.addEventListener("input", () => { timeTouched = true; });
  const applyDefaultTime = () => { if (!timeTouched) timeInput.value = pgDefaultTime(modeSel.value); };
  modeSel.addEventListener("change", applyDefaultTime);
  applyDefaultTime();
  row.querySelector(".pg-line-del").onclick = () => {
    row.remove();
    if (!cont.children.length) pgAddRecipeLine();   // garder au moins une ligne
  };
  cont.appendChild(row);
}
window.pgAddRecipeLine = pgAddRecipeLine;
if ($("#pgAddLine")) $("#pgAddLine").onclick = () => pgAddRecipeLine();

window.delPreparedGame = async function(id) {
  if (!confirm("Supprimer cette partie pré-tirée et tous ses résultats ?")) return;
  clearStatsCache();
  const { error } = await sb.from("prepared_games").delete().eq("id", id);
  if (error) return alert(error.message);
  loadPreparedGames();
};

$("#pgCreate").onclick = async () => {
  if (!canGenerate()) { alert("Réservé à la génération de tournois."); return; }
  if (!currentTournamentId) { alert("Choisis ou crée d'abord un tournoi."); return; }
  clearStatsCache();
  try {
    // Lire la recette : pour chaque ligne, une formule × une quantité.
    const recipe = [];
    for (const row of document.querySelectorAll("#pgRecipe .pg-line")) {
      const mode = row.querySelector(".pg-line-mode").value;
      const joker = row.querySelector(".pg-line-joker").checked && PG_STD_MODES.includes(mode);
      const qty = Math.max(1, Math.min(50, +row.querySelector(".pg-line-qty").value || 1));
      const time = Math.max(5, Math.min(600, +row.querySelector(".pg-line-time").value || pgDefaultTime(mode)));
      recipe.push({ mode, joker, qty, time });
    }
    if (!recipe.length) return alert("Ajoute au moins une formule.");
    const total = recipe.reduce((a, r) => a + r.qty, 0);

    $("#pgStatus").innerHTML = "⏳ Chargement du dictionnaire (≈1 s)…";
    let mods;
    try {
      mods = await Promise.all([
        import("./scrabble/dictionary.js?v=520"),
        import("./scrabble/generator.js?v=520"),
        import("./scrabble/engine.js?v=520"),
      ]);
    } catch (e) {
      $("#pgStatus").innerHTML = `<span style="color:#a02525">Échec de chargement des modules : ${escapeHtml(e.message)}</span>`;
      console.error(e); return;
    }
    const { Dictionary } = mods[0];
    const { generateGame } = mods[1];
    const { GAME_MODES } = mods[2];

    let dict;
    try { dict = await new Dictionary().load("scrabble/ods9.txt"); }
    catch (e) { $("#pgStatus").innerHTML = `<span style="color:#a02525">Impossible de charger le dictionnaire : ${escapeHtml(e.message)}</span>`; return; }

    // Numérotation : on continue après les parties « Partie N » déjà présentes.
    const { data: existing } = await sb.from("prepared_games").select("name").eq("tournament_id", currentTournamentId);
    let next = 1 + (existing || []).reduce((mx, g) => {
      const m = (g.name || "").match(/^Partie (\d+)$/); return m ? Math.max(mx, +m[1]) : mx;
    }, 0);

    let done = 0, created = 0;
    for (const { mode, joker, qty, time } of recipe) {
      const timePerMove = time || GAME_MODES[mode]?.defaultTime || 120;
      for (let k = 0; k < qty; k++) {
        const name = `Partie ${next++}`;
        $("#pgStatus").innerHTML = `⏳ Génération ${done + 1}/${total} (${escapeHtml(name)})… <span id='pgPct'>0%</span>`;
        const onProgress = (p) => { const el = $("#pgPct"); if (el) el.textContent = Math.round(p * 100) + "%"; };
        await new Promise(r => setTimeout(r, 20));
        const game = generateGame(dict, { mode, withJoker: joker }, onProgress);
        if (game.jokerError) {
          $("#pgStatus").innerHTML = `<span style="color:#a02525">❌ « ${escapeHtml(name)} » : joker absent dans certains coups (${escapeHtml(game.jokerError)}). ${created} partie(s) créée(s) avant l'arrêt.</span>`;
          loadPreparedGames(); return;
        }
        const { error } = await sb.from("prepared_games").insert({
          name, mode, with_joker: joker, time_per_move: timePerMove,
          moves: game.moves, total_top_score: game.totalTopScore,
          created_by_player_id: state.currentPlayerId ? +state.currentPlayerId : null,
          tournament_id: currentTournamentId,
        });
        if (error) {
          $("#pgStatus").innerHTML = `<span style="color:#a02525">Erreur Supabase sur « ${escapeHtml(name)} » : ${escapeHtml(error.message)}. ${created} partie(s) créée(s).</span>`;
          loadPreparedGames(); return;
        }
        created++; done++;
      }
    }
    $("#pgStatus").innerHTML = `✅ ${created} partie(s) générée(s).`;
    loadPreparedGames();
  } catch (e) {
    console.error("pgCreate error:", e);
    $("#pgStatus").innerHTML = `<span style="color:#a02525">Erreur inattendue : ${escapeHtml(e.message || String(e))}</span> (voir console)`;
  }
};

// ============================================================
//  Recalcul correctif des négatifs pour les parties joker (Bug 4)
// ============================================================

window.recomputeAllNeg = async function(force = false) {
  if (!superAdmin()) return alert("Réservé au mode admin.");
  if (!currentTournamentId) return alert("Ouvre d'abord un tournoi.");
  clearStatsCache();
  const statusEl = $("#recomputeStatus");
  statusEl.textContent = "⏳ Chargement des modules…";

  let recomputeResult;
  try {
    ({ recomputeResult } = await import("./scrabble/recompute.js?v=520"));
  } catch (e) {
    statusEl.textContent = "❌ Impossible de charger recompute.js : " + e.message;
    return;
  }

  statusEl.textContent = "⏳ Récupération des parties du tournoi…";
  const { data: games, error: gErr } = await sb
    .from("prepared_games")
    .select("id, mode, moves, with_joker")
    .eq("tournament_id", currentTournamentId);
  if (gErr) { statusEl.textContent = "❌ " + gErr.message; return; }
  if (!games || games.length === 0) {
    statusEl.textContent = "ℹ️ Aucune partie trouvée dans ce tournoi.";
    return;
  }
  const gameIds = games.map(g => g.id);

  statusEl.textContent = "⏳ Récupération des résultats…";
  const { data: allResults, error: rErr } = await sb
    .from("prepared_game_results")
    .select("player_id, prepared_game_id, details, sum_neg, total_score")
    .in("prepared_game_id", gameIds);
  if (rErr) { statusEl.textContent = "❌ " + rErr.message; return; }
  if (!allResults || allResults.length === 0) {
    statusEl.textContent = "ℹ️ Aucun résultat à recalculer.";
    return;
  }

  statusEl.textContent = `⏳ Recalcul de ${allResults.length} fiche(s)…`;

  const gameMap = Object.fromEntries(games.map(g => [g.id, g]));
  let changed = 0, done = 0, skipped = 0;
  const toUpdate = [];
  for (const r of allResults) {
    const game = gameMap[r.prepared_game_id];
    if (!game || !r.details || game.mode === "puzzle" || game.mode === "topsping" || game.mode === "paques") { skipped++; continue; }   // Pâques : bonus des œufs non recalculable   // Jigsaw : un temps, pas de négatif
    try {
      const { sumNeg, totalScore, details } = recomputeResult(game, r.details);
      // Forcer la mise à jour même si les valeurs semblent identiques
      // (cast explicite pour éviter les faux "égaux" string vs number)
      if (force || Number(sumNeg) !== Number(r.sum_neg) || Number(totalScore) !== Number(r.total_score)) {
        toUpdate.push({ player_id: r.player_id, prepared_game_id: r.prepared_game_id, sum_neg: sumNeg, total_score: totalScore, details });
        changed++;
      }
    } catch (e) {
      console.error("recomputeResult error", r.prepared_game_id, r.player_id, e);
      skipped++;
    }
  }

  if (toUpdate.length === 0) {
    statusEl.textContent = `✅ Tout correct — ${games.length} parties, ${allResults.length} fiches, ${skipped} ignorées, force=${force}`;
    return;
  }

  statusEl.textContent = `💾 Mise à jour de ${changed} fiche(s)…`;
  for (const u of toUpdate) {
    const { error: uErr } = await sb.rpc("admin_update_game_result", {
      p_player_id:   u.player_id,
      p_game_id:     u.prepared_game_id,
      p_sum_neg:     u.sum_neg,
      p_total_score: u.total_score,
      p_details:     u.details,
    });
    if (uErr) { statusEl.textContent = `❌ Erreur (${done}/${changed}) : ${uErr.message}`; return; }
    done++;
    if (done % 5 === 0) statusEl.textContent = `💾 ${done}/${changed} fiches mises à jour…`;
  }

  statusEl.textContent = `✅ ${changed} fiche(s) recalculée(s) sur ${allResults.length}.`;
  loadTournamentDetail(currentTournamentId);
};

// ============================================================
//  Correction admin : donner le top à un joueur sur des coups précis
// ============================================================
// Parse "16-19, 14,17" → [14,16,17,18,19] (trié, dédupliqué).
function parseMoveList(str) {
  const out = new Set();
  for (const part of String(str || "").split(",")) {
    const p = part.trim();
    if (!p) continue;
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(p);
    if (range) {
      const a = +range[1], b = +range[2];
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.add(i);
    } else if (/^\d+$/.test(p)) {
      out.add(+p);
    }
  }
  return [...out].sort((a, b) => a - b);
}

window.adminGiveTop = async function() {
  if (!superAdmin()) return alert("Réservé au mode admin.");
  const statusEl = $("#fixStatus");
  if (!currentTournamentId) { statusEl.textContent = "❌ Ouvre d'abord un tournoi."; return; }

  const pseudo = $("#fixPseudo").value.trim();
  const gameNo = +$("#fixGame").value;
  const moveNos = parseMoveList($("#fixMoves").value);
  if (!pseudo) { statusEl.textContent = "❌ Indique un pseudo."; return; }
  if (!gameNo) { statusEl.textContent = "❌ Indique le n° de partie."; return; }
  if (!moveNos.length) { statusEl.textContent = "❌ Indique au moins un coup (ex : 16-19)."; return; }

  statusEl.textContent = "⏳ Recherche du joueur et de la partie…";

  // 1) Joueur par pseudo (insensible à la casse)
  const { data: players, error: pErr } = await sb
    .from("players").select("id, name").ilike("name", pseudo);
  if (pErr) { statusEl.textContent = "❌ " + pErr.message; return; }
  if (!players || players.length === 0) { statusEl.textContent = `❌ Joueur « ${pseudo} » introuvable.`; return; }
  if (players.length > 1) { statusEl.textContent = `❌ Plusieurs joueurs nommés « ${pseudo} » — ambigu.`; return; }
  const player = players[0];

  // 2) Parties du tournoi → trouver "Partie {gameNo}"
  const { data: games, error: gErr } = await sb
    .from("prepared_games").select("id, name, moves").eq("tournament_id", currentTournamentId);
  if (gErr) { statusEl.textContent = "❌ " + gErr.message; return; }
  const game = (games || []).find(g => {
    const m = /(\d+)/.exec(g.name || "");
    return m && +m[1] === gameNo;
  });
  if (!game) { statusEl.textContent = `❌ Partie ${gameNo} introuvable dans ce tournoi.`; return; }

  // 3) Fiche résultat du joueur pour cette partie
  const { data: rows, error: rErr } = await sb
    .from("prepared_game_results")
    .select("player_id, prepared_game_id, details, total_score, sum_neg")
    .eq("prepared_game_id", game.id).eq("player_id", player.id);
  if (rErr) { statusEl.textContent = "❌ " + rErr.message; return; }
  if (!rows || rows.length === 0) {
    statusEl.textContent = `❌ ${player.name} n'a pas de résultat enregistré sur la partie ${gameNo}.`; return;
  }
  const res = rows[0];
  const details = Array.isArray(res.details) ? res.details.map(e => ({ ...e })) : [];
  if (!details.length) { statusEl.textContent = "❌ Fiche sans détail de coups."; return; }

  // 4) Appliquer le top sur les coups demandés
  const changes = [];
  const notFound = [];
  for (const mv of moveNos) {
    const e = details.find(d => d.moveNo === mv);
    if (!e) { notFound.push(mv); continue; }
    if (!e.top || typeof e.top.score !== "number") { notFound.push(mv); continue; }
    const before = e.playerScore || 0;
    e.playerScore = e.top.score;
    e.neg = 0;
    e.status = "top";
    e.played = e.top.word;
    e.playedPos = e.top.pos || e.playedPos || null;
    e.gotBonus = !!e.top.hadBonus;
    changes.push({ mv, before, after: e.top.score, word: e.top.word });
  }
  if (!changes.length) {
    statusEl.textContent = `❌ Aucun coup applicable (introuvables : ${notFound.join(", ") || "—"}).`; return;
  }

  // 5) Recalcul des totaux
  const newTotal = details.reduce((s, d) => s + (d.playerScore || 0), 0);
  const newNeg = details.reduce((s, d) => s + (d.neg || 0), 0);

  // 6) Confirmation avant écriture (données de production)
  const lines = changes.map(c => `  • coup ${c.mv} : ${c.before} → ${c.after} pts (${c.word})`).join("\n");
  const warn = notFound.length ? `\n\n⚠️ Coups ignorés (absents ou sans top) : ${notFound.join(", ")}` : "";
  const ok = confirm(
    `Donner le top à ${player.name} — Partie ${gameNo} :\n\n${lines}\n\n` +
    `Score total : ${res.total_score} → ${newTotal}\n` +
    `Négatif : ${res.sum_neg} → ${newNeg}${warn}\n\nConfirmer ?`);
  if (!ok) { statusEl.textContent = "Annulé."; return; }

  // 7) Écriture via la RPC admin (contourne RLS, contrôle admin côté serveur)
  statusEl.textContent = "💾 Enregistrement…";
  const { error: uErr } = await sb.rpc("admin_update_game_result", {
    p_player_id:   res.player_id,
    p_game_id:     res.prepared_game_id,
    p_sum_neg:     newNeg,
    p_total_score: newTotal,
    p_details:     details,
  });
  if (uErr) { statusEl.textContent = "❌ Erreur d'enregistrement : " + uErr.message; return; }

  statusEl.textContent = `✅ ${player.name} — Partie ${gameNo} : ${changes.length} coup(s) passé(s) au top. Total ${res.total_score} → ${newTotal}.`;
  loadTournamentDetail(currentTournamentId);
};

// Autorise un joueur à REJOUER une partie : efface son résultat enregistré pour
// cette partie (cas d'un bug rencontré en cours de partie). Après ça, la partie
// réaffiche « ▶ Jouer » au lieu de « 👁 Revoir ».
window.adminAllowReplay = async function() {
  if (!superAdmin()) return alert("Réservé au mode admin.");
  clearStatsCache();
  const statusEl = $("#replayStatus");
  if (!currentTournamentId) { statusEl.textContent = "❌ Ouvre d'abord un tournoi."; return; }

  const pseudo = $("#replayPseudo").value.trim();
  const gameNo = +$("#replayGame").value;
  if (!pseudo) { statusEl.textContent = "❌ Indique un pseudo."; return; }
  if (!gameNo) { statusEl.textContent = "❌ Indique le n° de partie."; return; }

  statusEl.textContent = "⏳ Recherche du joueur et de la partie…";

  // 1) Joueur par pseudo (insensible à la casse)
  const { data: players, error: pErr } = await sb
    .from("players").select("id, name").ilike("name", pseudo);
  if (pErr) { statusEl.textContent = "❌ " + pErr.message; return; }
  if (!players || players.length === 0) { statusEl.textContent = `❌ Joueur « ${pseudo} » introuvable.`; return; }
  if (players.length > 1) { statusEl.textContent = `❌ Plusieurs joueurs nommés « ${pseudo} » — ambigu.`; return; }
  const player = players[0];

  // 2) Partie « Partie {gameNo} » du tournoi
  const { data: games, error: gErr } = await sb
    .from("prepared_games").select("id, name").eq("tournament_id", currentTournamentId);
  if (gErr) { statusEl.textContent = "❌ " + gErr.message; return; }
  const game = (games || []).find(g => { const m = /(\d+)/.exec(g.name || ""); return m && +m[1] === gameNo; });
  if (!game) { statusEl.textContent = `❌ Partie ${gameNo} introuvable dans ce tournoi.`; return; }

  // 3) Résultat existant ?
  const { data: rows, error: rErr } = await sb
    .from("prepared_game_results").select("id, total_score, sum_neg")
    .eq("prepared_game_id", game.id).eq("player_id", player.id);
  if (rErr) { statusEl.textContent = "❌ " + rErr.message; return; }
  if (!rows || rows.length === 0) {
    statusEl.textContent = `ℹ️ ${player.name} n'a pas encore de résultat sur la partie ${gameNo} — il peut déjà la jouer.`; return;
  }

  if (!confirm(`Effacer le résultat de ${player.name} sur la Partie ${gameNo} (cumul ${rows[0].total_score}, négatif ${rows[0].sum_neg}) afin qu'il puisse la rejouer ?\n\nCette action est irréversible.`)) {
    statusEl.textContent = "Annulé."; return;
  }

  // 4) Suppression du/des résultat(s) + du miroir championnat (session_no = 1000 + id)
  statusEl.textContent = "💾 Suppression…";
  const { error: dErr } = await sb.from("prepared_game_results")
    .delete().eq("prepared_game_id", game.id).eq("player_id", player.id);
  if (dErr) { statusEl.textContent = "❌ Erreur de suppression : " + dErr.message; return; }
  // Miroir championnat : retirer le résultat de ce joueur pour cette partie.
  const { data: gRows } = await sb.from("games").select("id").eq("session_no", 1000 + game.id);
  for (const gr of (gRows || [])) {
    await sb.from("results").delete().eq("game_id", gr.id).eq("player_id", player.id);
  }

  statusEl.textContent = `✅ ${player.name} peut rejouer la Partie ${gameNo}.`;
  loadTournamentDetail(currentTournamentId);
};

window.recomputeAllJokerNeg = async function() {
  if (!superAdmin()) return alert("Réservé au mode admin.");
  clearStatsCache();
  const statusEl = $("#recomputeStatus");
  statusEl.textContent = "⏳ Chargement des modules…";

  let recomputeResult;
  try {
    ({ recomputeResult } = await import("./scrabble/recompute.js?v=520"));
  } catch (e) {
    statusEl.textContent = "❌ Impossible de charger recompute.js : " + e.message;
    return;
  }

  statusEl.textContent = "⏳ Récupération des parties joker…";
  // 1. Récupérer toutes les parties joker du tournoi courant (ou tous les tournois)
  const { data: jokerGames, error: gErr } = await sb
    .from("prepared_games")
    .select("id, mode, moves")
    .eq("with_joker", true);
  if (gErr) { statusEl.textContent = "❌ " + gErr.message; return; }
  if (!jokerGames || jokerGames.length === 0) {
    statusEl.textContent = "ℹ️ Aucune partie joker trouvée.";
    return;
  }
  const jokerIds = jokerGames.map(g => g.id);

  statusEl.textContent = "⏳ Récupération des résultats…";
  // 2. Récupérer tous les résultats pour ces parties
  const { data: allResults, error: rErr } = await sb
    .from("prepared_game_results")
    .select("player_id, prepared_game_id, details, sum_neg, total_score")
    .in("prepared_game_id", jokerIds);
  if (rErr) { statusEl.textContent = "❌ " + rErr.message; return; }
  if (!allResults || allResults.length === 0) {
    statusEl.textContent = "ℹ️ Aucun résultat joker à recalculer.";
    return;
  }

  statusEl.textContent = `⏳ Recalcul de ${allResults.length} fiche(s)…`;

  // 3. Recalculer chaque résultat et préparer les upserts
  const gameMap = Object.fromEntries(jokerGames.map(g => [g.id, g]));
  const upserts = [];
  let changed = 0;
  for (const r of allResults) {
    const game = gameMap[r.prepared_game_id];
    if (!game || !r.details) continue;
    const { sumNeg, totalScore, details } = recomputeResult(game, r.details);
    // Ne mettre à jour que si quelque chose a changé
    if (sumNeg !== r.sum_neg || totalScore !== r.total_score) {
      upserts.push({
        player_id: r.player_id,
        prepared_game_id: r.prepared_game_id,
        sum_neg: sumNeg,
        total_score: totalScore,
        details,
      });
      changed++;
    }
  }

  if (upserts.length === 0) {
    statusEl.textContent = `✅ Tout est déjà correct (${allResults.length} fiches vérifiées).`;
    return;
  }

  statusEl.textContent = `💾 Mise à jour de ${changed} fiche(s)…`;
  // 4. UPDATE via fonction SECURITY DEFINER (contourne RLS)
  let done = 0;
  for (const u of upserts) {
    const { error: uErr } = await sb.rpc("admin_update_game_result", {
      p_player_id:   u.player_id,
      p_game_id:     u.prepared_game_id,
      p_sum_neg:     u.sum_neg,
      p_total_score: u.total_score,
      p_details:     u.details,
    });
    if (uErr) { statusEl.textContent = `❌ Erreur update (${done}/${changed}) : ${uErr.message}`; return; }
    done++;
    if (done % 5 === 0) statusEl.textContent = `💾 ${done}/${changed} fiches mises à jour…`;
  }

  statusEl.textContent = `✅ ${changed} fiche(s) recalculée(s) sur ${allResults.length}.`;
  // Recharger le classement si visible
  if (currentTournamentId) loadTournamentDetail(currentTournamentId);
};

// ============================================================
//  Authentification (Phase A)
// ============================================================

let authMode = "login";       // login | signup | forgot
let session = null;
let currentPlayer = null;     // { id, name, email, auth_user_id }
const ADMIN_PSEUDO = "admin"; // compte de test (exclu des classements)
// Droits d'administration (création/génération de tournois, archivage, renommage,
// purge, verrouillage, présence…) : réservés au SEUL pseudo « admin ».
// (stof est redevenu un compte normal.)
function isAdmin() { return currentPlayer?.name === ADMIN_PSEUDO; }
// Accès aux FORMULES SUPERORIGINALES : réservé au pseudo stof.
function isStof() { return currentPlayer?.name === "stof"; }

// ===== Rôles =====
//  • admin (pseudo "admin")  : UNIQUEMENT la génération de tournois (page Tournois
//    + outils de création). Pas de stats, entraînement, rejeu, présence, etc.
//  • stof                    : joueur normal par défaut. Un bouton « admin » (à côté
//    du pseudo) le fait passer en SUPERADMIN → tout est actif (fonctions admin +
//    formules superoriginales en entraînement et en génération).
const SUPERADMIN_KEY = "topissimo:superadmin";
// Vrai quand stof a activé le mode admin (bouton). Persisté (partagé avec la page de jeu).
function superAdmin() { return isStof() && localStorage.getItem(SUPERADMIN_KEY) === "1"; }
// Peut générer/créer des tournois : l'admin OU stof en mode superadmin.
function canGenerate() { return isAdmin() || superAdmin(); }

// Applique la visibilité liée au rôle : bouton « admin » (stof), onglets (l'admin
// ne voit que « Tournois »).
function applyRoleUI() {
  const tgl = document.getElementById("adminToggle");
  if (tgl) {
    tgl.hidden = !isStof();
    tgl.classList.toggle("active", superAdmin());
    let ver = document.getElementById("adminVersion");
    if (!ver) {
      ver = document.createElement("span");
      ver.id = "adminVersion"; ver.className = "admin-version";
      ver.title = "Version en cours";
      tgl.after(ver);
    }
    ver.textContent = `v${APP_VERSION}`;
    ver.hidden = !superAdmin();
  }
  // Le compte "admin" ne voit QUE l'onglet Tournois (génération) : pas les autres
  // onglets, ni le bouton « S'entraîner ».
  const adminOnly = isAdmin();
  document.querySelectorAll('nav button[data-tab]').forEach(b => {
    // data-masque : onglet conservé mais invisible (ex. « En direct », via #tab=direct).
    b.hidden = b.hasAttribute("data-masque") || (adminOnly && b.dataset.tab !== "prepared");
  });
  const playBtn = document.querySelector("header .play-btn");
  if (playBtn) playBtn.style.display = adminOnly ? "none" : "";
  // L'admin ne gère que les Challenges Garenna : on masque le sous-onglet
  // « Tournois personnels » et on force le sous-onglet Garenna.
  const persoTab = document.querySelector('#preparedSubtabs button[data-ptab="perso"]');
  if (persoTab) persoTab.hidden = adminOnly;
  if (adminOnly && typeof switchPreparedTab === "function") switchPreparedTab("garenna");
  if (adminOnly) activateTab("prepared", false);
}

window.toggleSuperAdmin = function() {
  if (!isStof()) return;
  if (localStorage.getItem(SUPERADMIN_KEY) === "1") localStorage.removeItem(SUPERADMIN_KEY);
  else localStorage.setItem(SUPERADMIN_KEY, "1");
  location.reload();   // rejoue tout le gating proprement (onglets, générateur, superoriginales)
};

// Les parties de l'admin sont enregistrées (utile pour débusquer des bugs)
// mais ne doivent PAS apparaître dans les résultats publics (classements,
// records, solos, leaderboards). On filtre par player_id de l'admin.
function isAdminPlayerId(pid) {
  const p = (state.players || []).find(pl => pl.id === pid);
  return p?.name === ADMIN_PSEUDO;
}
function excludeAdminRows(rows) {
  return (rows || []).filter(r => !isAdminPlayerId(r.player_id));
}

function setAuthMode(mode) {
  authMode = mode;
  $$(".auth-tab").forEach(t => t.classList.toggle("active", t.dataset.mode === mode));
  $("#authPseudoField").hidden = mode !== "signup";
  $("#authPwField").hidden = mode === "forgot";
  // Désactiver les champs cachés pour qu'ils ne bloquent pas la validation
  // HTML5 du formulaire (sinon "An invalid form control is not focusable").
  $("#authPseudo").disabled = mode !== "signup";
  $("#authPassword").disabled = mode === "forgot";
  // Champ email — toujours "Email" (la connexion par pseudo n'est plus proposée)
  $("#authEmailLabel").textContent = "Email";
  $("#authEmail").placeholder = "alice@exemple.fr";
  const labels = { login: "Se connecter", signup: "Créer mon compte", forgot: "Recevoir un email" };
  $("#authSubmit").textContent = labels[mode];
  $("#authMsg").className = "auth-msg";
  $("#authMsg").textContent = "";
}
$$(".auth-tab").forEach(t => t.onclick = () => setAuthMode(t.dataset.mode));

$("#authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("#authEmail").value.trim();
  const password = $("#authPassword").value;
  const pseudo = $("#authPseudo").value.trim();
  const club = "";
  const msg = $("#authMsg");
  msg.className = "auth-msg"; msg.textContent = "…";

  try {
    if (authMode === "login") {
      // Connexion par email uniquement (la résolution pseudo→email a été retirée).
      const loginEmail = email.toLowerCase().trim();
      const { error } = await sb.auth.signInWithPassword({ email: loginEmail, password });
      if (error) throw error;
    } else if (authMode === "signup") {
      if (!pseudo) throw new Error("Choisis un pseudo.");
      // 1) Email : s'il est déjà rattaché à un COMPTE → connecte-toi. S'il
      //    correspond à un joueur non lié (placeholder créé par l'admin avec
      //    l'email), on autorise : il sera réclamé par email à la connexion.
      const { data: byEmail } = await sb.from("players").select("id,name,auth_user_id").ilike("email", email).maybeSingle();
      if (byEmail && byEmail.auth_user_id) {
        throw new Error(`Email déjà utilisé (par "${byEmail.name}"). Connecte-toi plutôt.`);
      }
      const willClaimByEmail = !!(byEmail && !byEmail.auth_user_id);
      // 2) Pseudo : s'il existe déjà (lié OU placeholder) → déjà pris.
      //    (Sauf si on réclame un placeholder par email : le pseudo saisi sera
      //    de toute façon remplacé par celui du placeholder.)
      if (!willClaimByEmail) {
        const { data: byName } = await sb.from("players").select("id").eq("name", pseudo).maybeSingle();
        if (byName) {
          throw new Error("Pseudo déjà pris, choisis-en un autre.");
        }
      }
      // 3) créer le compte auth (on stocke pseudo + club pour la création différée)
      const { data, error } = await sb.auth.signUp({
        email, password,
        options: { data: { pseudo, club: club || null } },
      });
      if (error) throw error;
      const userId = data.user?.id;
      if (!userId) throw new Error("Inscription échouée (Supabase n'a pas renvoyé d'utilisateur).");
      // 4) créer le player lié — SAUF si un placeholder par email sera réclamé
      //    à la connexion (onSignedIn s'en charge, pour éviter un doublon).
      if (!willClaimByEmail) {
        const { error: pErr } = await sb.from("players").insert({
          name: pseudo, email, auth_user_id: userId, club: club || null,
        });
        if (pErr) throw new Error("Création du profil : " + pErr.message);
      }
      // 4) Si la session est déjà ouverte (confirmation email désactivée), onAuthStateChange prendra le relais.
      //    Sinon on bascule sur l'onglet Connexion avec un message clair.
      msg.className = "auth-msg ok";
      msg.textContent = `✅ Compte « ${pseudo} » créé avec succès !`;
      if (!data.session) {
        setTimeout(() => {
          setAuthMode("login");
          $("#authEmail").value = pseudo;
          $("#authPassword").value = "";
          $("#authMsg").className = "auth-msg ok";
          $("#authMsg").textContent = "Compte créé. Connecte-toi avec ton mot de passe.";
        }, 1200);
      }
      return;
    } else if (authMode === "forgot") {
      // Normaliser : Supabase stocke les emails en minuscules → on aligne pour
      // garantir que l'email tapé matche un utilisateur existant.
      const normalizedEmail = email.toLowerCase().trim();
      const { error } = await sb.auth.resetPasswordForEmail(normalizedEmail, {
        redirectTo: window.location.origin + window.location.pathname,
      });
      if (error) throw error;
      msg.className = "auth-msg ok";
      msg.textContent = "Email envoyé. Vérifie ta boîte de réception (et tes spams).";
      return;
    }
  } catch (err) {
    msg.className = "auth-msg error";
    msg.textContent = err.message || "Erreur";
  }
});

// Gestion du clic sur le lien de reset (hash OU query dans l'URL).
// 1) Au chargement : on regarde si l'URL contient un token de recovery
// 2) En cours de session : on écoute l'événement PASSWORD_RECOVERY
// 3) hashchange : au cas où l'URL change après le 1er rendu
function checkRecoveryHash() {
  const h = location.hash || "";
  const q = location.search || "";
  if (h.includes("type=recovery") || q.includes("type=recovery")) {
    $("#resetPwModal").hidden = false;
  }
  // (La restauration d'onglet/tournoi depuis #tab= / #tid= est gérée par
  // restoreLastTab(), après la connexion, pour éviter les doubles rendus.)
}
window.addEventListener("hashchange", checkRecoveryHash);
window.addEventListener("DOMContentLoaded", checkRecoveryHash);
checkRecoveryHash();   // dès l'import du script (au cas où DOMContentLoaded déjà fired)
$("#setNewPasswordBtn").onclick = async () => {
  const pw = $("#newPassword").value;
  if (!pw || pw.length < 6) { $("#resetPwMsg").textContent = "Mot de passe trop court (min 6)."; return; }
  const { error } = await sb.auth.updateUser({ password: pw });
  if (error) { $("#resetPwMsg").textContent = error.message; return; }
  $("#resetPwMsg").textContent = "✅ Mot de passe modifié. Tu peux te connecter.";
  setTimeout(() => {
    $("#resetPwModal").hidden = true;
    location.hash = "";
  }, 1500);
};

window.logout = async () => {
  await sb.auth.signOut();
  // onAuthStateChange → onSignedOut
};

// Réagir aux changements de session
sb.auth.onAuthStateChange((event, sess) => {
  session = sess;
  // Supabase déclenche cet event quand l'utilisateur arrive depuis le lien
  // de reset password → on ouvre directement la modale "définir nouveau mdp".
  if (event === "PASSWORD_RECOVERY") {
    $("#resetPwModal").hidden = false;
    return;
  }
  if (sess) onSignedIn();
  else onSignedOut();
});

async function onSignedIn() {
  const userId = session.user?.id;
  // Charger le player lié à cet auth_user_id
  let { data: player } = await sb.from("players").select("*").eq("auth_user_id", userId).maybeSingle();
  if (!player) {
    // Pas de player lié à ce compte. Avant de créer un nouveau joueur (et donc
    // un doublon), on tente de RATTACHER un joueur existant non lié dont l'EMAIL
    // correspond. On ne rattache JAMAIS par pseudo seul (risque d'usurpation) :
    // l'email prouve l'identité.
    const meta = session.user.user_metadata || {};
    const desiredPseudo = (meta.pseudo || "").trim();
    let claimedId = null;
    {
      const { data } = await sb.rpc("claim_player_by_email");
      claimedId = data || null;
    }
    if (claimedId) {
      const { data: linked } = await sb.from("players").select("*").eq("id", claimedId).maybeSingle();
      player = linked;
    }
    if (!player) {
      // Aucun joueur à rattacher : on crée un nouveau profil.
      // Les inscriptions libres ne créent plus de membres du club (fiches club
      // pré-créées par l'admin, réclamées par email ci-dessus) : un compte
      // inconnu est un joueur du tournoi public.
      const fallbackName = desiredPseudo || (session.user.email || "Joueur").split("@")[0];
      const { data: created } = await sb.from("players").insert({
        name: fallbackName, email: session.user.email, auth_user_id: userId,
        scope: "halloween",
      }).select().single();
      player = created;
    }
  }
  // Joueur du tournoi public : il n'a accès qu'à la page du tournoi (Halloween étant terminé :
  // celle du tournoi de Noël).
  if (!player || player.scope === "halloween") {
    localStorage.setItem("currentScope", "noel");
    location.replace("noel/");
    return;
  }
  localStorage.setItem("currentScope", "club");
  currentPlayer = player;
  state.currentPlayerId = player.id;
  localStorage.setItem("currentPlayerId", player.id);
  localStorage.setItem("currentPseudo", player.name || "");   // utilisé par la page de jeu (gating admin)
  $("#authOverlay").hidden = true;
  $("#userPill").hidden = false;
  $("#currentPseudo").textContent = player.name;
  // Affiche la version SW (pour stof) et la logue en DB pour tous
  const swVerEl = $("#swVersion");
  if (typeof caches !== "undefined") {
    caches.keys().then(async keys => {
      const v = keys.find(k => k.startsWith("garenna-")) || "";
      // Affichage pour stof
      if (player.name === "stof" && swVerEl) {
        swVerEl.textContent = v ? ` · ${v}` : "";
        swVerEl.hidden = !v;
      } else if (swVerEl) { swVerEl.hidden = true; }
      // Logger en DB pour tout le monde
      if (v && player.id) {
        sb.from("players").update({ sw_version: v }).eq("id", player.id).then(() => {});
      }
    }).catch(() => { if (swVerEl) swVerEl.hidden = true; });
  } else if (swVerEl) { swVerEl.hidden = true; }
  // Visibilité liée au rôle (bouton admin, onglets)
  applyRoleUI();
  // Charger les données
  loadPlayers().then(() => { startPresence(player.id); loadPreparedGames(); });
  restoreFfscReturn();
  restoreLastTab();
}

// Retour depuis « Revoir » d'une partie FFSC : si l'URL porte ?ffscTournoi=ID,
// on rouvre l'onglet « Tournois personnels » et on ré-importe ce tournoi pour
// retrouver la liste des parties (au lieu de retomber sur l'accueil).
function restoreFfscReturn() {
  const id = new URLSearchParams(location.search).get("ffscTournoi");
  if (!id) return;
  history.replaceState(null, "", location.pathname);   // nettoie l'URL
  switchPreparedTab("perso");
  setTimeout(() => importFfscTournoi(id), 50);
}

function onSignedOut() {
  currentPlayer = null;
  state.currentPlayerId = null;
  localStorage.removeItem("currentPlayerId");
  localStorage.removeItem("currentPseudo");
  $("#authOverlay").hidden = false;
  $("#userPill").hidden = true;
  setAuthMode("login");
}

// ============================================================
//  Feuille de route d'un joueur (vue depuis le classement)
// ============================================================

function _psPos(row, col, dir) {
  const letter = "ABCDEFGHIJKLMNO"[row];
  const num = col + 1;
  return dir === "H" ? `${letter}${num}` : `${num}${letter}`;
}

window.openPlayerGamesModal = function(playerId) {
  const ctx = window._lbCtx;
  if (!ctx) return;
  const p = ctx.byPlayer[playerId];
  if (!p) return;

  // Parties jouées par ce joueur ET que l'utilisateur courant a aussi jouées
  const eligible = ctx.games.filter(g => p.perGame[g.id] && ctx.myGameIds.has(g.id));

  const modal = $("#playerSheetModal");
  const body = $("#playerSheetModalBody");

  if (!eligible.length) {
    body.innerHTML = `<h3 style="margin:0 0 12px">🎯 ${escapeHtml(p.name)}</h3>
      <p class="muted">Aucune partie en commun avec toi pour l'instant.</p>`;
    modal.hidden = false;
    return;
  }

  let html = `<h3 style="margin:0 0 12px">🎯 ${escapeHtml(p.name)}</h3>
    <p style="margin:0 0 10px;color:#5a6a73;font-size:.9rem">Clique sur une partie pour voir sa feuille de route :</p>
    <div style="display:flex;flex-direction:column;gap:6px">`;

  for (const g of eligible) {
    const r = p.perGame[g.id];
    const negDisp = r.neg !== undefined ? r.neg : "—";
    html += `<button class="btn ghost" style="text-align:left;justify-content:space-between"
      onclick="openPlayerGameSheet(${playerId}, '${g.id}')">
      <span>${escapeHtml(g.name)}</span>
      <span style="color:#888;font-size:.85rem">Nég. : ${negDisp} · Score : ${r.totalScore}</span>
    </button>`;
  }
  html += `</div>`;
  body.innerHTML = html;
  modal.hidden = false;
};

window.openPlayerGameSheet = function(playerId, gameId) {
  const ctx = window._lbCtx;
  if (!ctx) return;
  const p = ctx.byPlayer[playerId];
  if (!p) return;
  const r = p.perGame[gameId];
  if (!r || !r.details) return;
  const game = ctx.games.find(g => String(g.id) === String(gameId));
  const gameName = game ? game.name : gameId;

  const coord = pos => `<span style="font-size:.75em;color:#888;vertical-align:.1em">${pos}</span>`;
  const rackDisplay = (h) => {
    const rack = h.rack || "";
    if (h.kept) {
      const rest = rack.split("");
      for (const ch of h.kept) { const i = rest.indexOf(ch); if (i >= 0) rest.splice(i, 1); }
      return rest.length ? `${h.kept}+${rest.join("")}` : rack;
    }
    if (h.freshRack) return "–" + rack;
    return rack;
  };

  const rows = r.details.map(h => {
    // Coup raté = top non trouvé (négatif < 0) ou abandon / temps écoulé.
    const isMiss = (h.neg || 0) < 0 || h.status === "giveup" || h.status === "timeout";
    const rowClass = isMiss ? "sheet-miss" : "";
    const topPos = h.top?.pos || (h.top ? _psPos(h.top.row, h.top.col, h.top.dir) : "");
    const topCell = h.top
      ? `<strong>${h.top.word}</strong> ${coord(topPos)} ${h.top.score} pts`
      : "—";
    const playedCell = h.played
      ? `<strong>${h.played}</strong>${h.playedPos ? " " + coord(h.playedPos) : ""} ${h.playerScore} pts`
      : `<em>—</em>`;
    const time = h.timeMs ? (h.timeMs / 1000).toFixed(2) + "s" : "—";
    return `<tr class="${rowClass}">
      <td>${h.moveNo}</td>
      <td style="padding-right:26px"><code>${rackDisplay(h)}</code></td>
      <td style="padding-right:26px">${topCell}</td>
      <td>${playedCell}</td>
      <td style="text-align:center;padding:6px 4px" class="${(h.neg || 0) < 0 ? 'neg' : ''}">${(h.neg || 0) < 0 ? h.neg : ''}</td>
      <td style="text-align:right">${time}</td>
    </tr>`;
  }).join("");

  const body = $("#playerSheetModalBody");
  body.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">
      <button class="btn ghost small" onclick="closePlayerSheetModal()">← Fermer</button>
      <h3 style="margin:0">🎯 ${escapeHtml(p.name)} — ${escapeHtml(gameName)}</h3>
    </div>
    <div style="margin-bottom:10px;font-size:.9rem;color:#5a6a73">
      Score : <strong>${r.totalScore}</strong> · Négatif : <strong>${r.neg || 0}</strong>
    </div>
    <div style="max-height:65vh;overflow:auto">
    <table style="width:100%;border-collapse:collapse;font-size:.9rem;white-space:nowrap">
      <thead><tr style="background:var(--petrol);color:#fff;position:sticky;top:0">
        <th style="padding:6px 8px;text-align:left">#</th>
        <th style="padding:6px 26px 6px 8px;text-align:left">Tirage</th>
        <th style="padding:6px 26px 6px 8px;text-align:left">Top</th>
        <th style="padding:6px 8px;text-align:left">Joué</th>
        <th style="padding:6px 4px;text-align:center">Négatif</th>
        <th style="padding:6px 8px;text-align:right">Temps</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    </div>`;
  // Afficher la modale (appel direct depuis la liste déroulée du classement —
  // on ne passe plus par openPlayerGamesModal qui l'ouvrait auparavant).
  $("#playerSheetModal").hidden = false;
};

window.closePlayerSheetModal = function() {
  $("#playerSheetModal").hidden = true;
};

// ============================================================
//  Init
// ============================================================
(async () => {
  // Masquer l'overlay immédiatement si on a un joueur en cache (évite le flash
  // de déconnexion pendant le temps de vérification asynchrone de la session).
  if (localStorage.getItem("currentPlayerId")) {
    $("#authOverlay").hidden = true;
  }
  // Vérifier la session existante
  const { data: { session: sess } } = await sb.auth.getSession();
  session = sess;
  if (sess) await onSignedIn();
  else onSignedOut();
  checkRecoveryHash();
})();
