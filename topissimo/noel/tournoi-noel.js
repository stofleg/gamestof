// ============================================================
//  Page publique du tournoi de Noël (grille cube) : création de compte / connexion, puis le
//  cadeau fermé avec son compte à rebours jusqu'au 25/12 à minuit (heure de Paris), le choix de
//  l'ambiance (Noël ou No Hell !) avec sa playlist Spotify, et, une fois le cadeau ouvert, la
//  partie et le classement. Le tournoi ferme le 6/1 à minuit (NOEL_FERMETURE).
//  Comptes : comme pour Halloween, une inscription ici crée un compte public (scope 'halloween'
//  en base : il ne voit que les tournois publics). Topissimo renvoie ces comptes ici.
//  Essais de stof : noel/?essai ouvre le cadeau avant l'heure (pages de jeu comprises),
//  noel/?exterieur montre la page comme à un inscrit public.
// ============================================================
import { NOEL_OUVERTURE, NOEL_FERMETURE, etatNoel, estTournoiNoel } from "../scrabble/engine.js?v=537";
import * as noel from "../scrabble/noel.js?v=537";
import * as nohell from "../scrabble/nohell.js?v=537";
import { PLAYLISTS, idPlaylist } from "../scrabble/spotify.js?v=537";

const $ = id => document.getElementById(id);
const sb = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
const CLE_AMBIANCE = "topissimo:ambiance-noel";   // la même que la page de jeu
const CLE_ESSAI = "topissimo:noel-essai";
const params = new URLSearchParams(location.search);
let diagnostic = "";
let mode = "signup", joueur = null, tournoi = null, partie = null, resultat = null, minuteur = null;

const message = (txt, type = "") => { $("nlMsg").textContent = txt; $("nlMsg").className = `nl-msg ${type}`; };
const echappe = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const estStof = () => (joueur?.name || "").toLowerCase() === "stof";
/** stof en essai (?essai) : le cadeau s'ouvre tout de suite. */
const essai = () => estStof() && localStorage.getItem(CLE_ESSAI) === "1";
const etat = () => essai() ? "ouvert" : etatNoel();

// --- ambiance (décor + playlist) ------------------------------------------------------
function ambianceChoisie() { try { return localStorage.getItem(CLE_AMBIANCE) === "nohell" ? "nohell" : "noel"; } catch { return "noel"; } }
function choisitAmbiance(amb, memorise = true) {
  if (memorise) try { localStorage.setItem(CLE_AMBIANCE, amb); } catch {}
  noel.ambiance(amb === "noel"); nohell.ambiance(amb === "nohell");
  document.querySelectorAll(".nl-amb").forEach(b => { b.classList.toggle("actif", b.dataset.amb === amb); b.setAttribute("aria-pressed", String(b.dataset.amb === amb)); });
  $("nlEtiquette").innerHTML = amb === "nohell" ? "No Hell !<small>Ouvre si tu l'oses</small>" : "Joyeux Noël !<small>Ouvre-moi</small>";
  // bouton son de l'ambiance rangé dans la carte « Ton ambiance » (il ne flotte pas sur les personnages)
  document.querySelectorAll("body > .noel-son").forEach(b => $("nlSon").append(b));
  const id = idPlaylist(PLAYLISTS[amb]);
  // connexion Spotify : retour direct sur la playlist (ou l'album) de l'ambiance une fois connecté
  if (id) $("nlSpotifyLogin").href = `https://accounts.spotify.com/login?continue=${encodeURIComponent("https://open.spotify.com/" + id)}`;
  const zone = $("nlSpotify");
  if (zone.dataset.id === id) return;
  zone.dataset.id = id || "";
  zone.innerHTML = id ? `<iframe title="Playlist Spotify ${amb === "noel" ? "Noël" : "No Hell !"}" src="https://open.spotify.com/embed/${id}?utm_source=generator&theme=0"
      height="352" loading="lazy" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"></iframe>`
    : `<p class="nl-note">La playlist de cette ambiance arrive bientôt.</p>`;
}
document.querySelectorAll(".nl-amb").forEach(b => b.onclick = () => choisitAmbiance(b.dataset.amb));
// Bouton « Se connecter à Spotify » : inutile si le joueur est déjà connecté (ce que la page ne peut pas
// savoir : le lecteur est cloisonné) ; une fois cliqué, il devient un lien discret « Se reconnecter ».
const CLE_SP = "topissimo:spotify-connexion";
function majConnexionSpotify() {
  let fait = false; try { fait = localStorage.getItem(CLE_SP) === "1"; } catch {}
  $("nlSpotifyConnexion").classList.toggle("fait", fait);
  $("nlSpotifyLogin").lastChild.textContent = fait ? " Se reconnecter à Spotify" : " Se connecter à Spotify";
}
$("nlSpotifyLogin").addEventListener("click", () => { try { localStorage.setItem(CLE_SP, "1"); } catch {} setTimeout(majConnexionSpotify, 300); });
majConnexionSpotify();
// Ouvrir le cadeau (ou reprendre) : l'ambiance affichée ici est celle de la partie (pas de nouveau choix).
$("nlAction").addEventListener("click", e => {
  if (!e.target.closest("a")) return;
  try { if (!localStorage.getItem(CLE_AMBIANCE)) localStorage.setItem(CLE_AMBIANCE, ambianceChoisie()); } catch {}
});
choisitAmbiance(ambianceChoisie(), false);   // décor tout de suite, même avant la connexion

// --- formulaire ------------------------------------------------------------------------
function changeMode(m) {
  mode = m;
  document.querySelectorAll(".nl-onglets button").forEach(b => b.classList.toggle("actif", b.dataset.mode === m));
  $("nlChampPseudo").hidden = m !== "signup";
  $("nlChampMdp").hidden = m === "forgot";
  $("nlRegles").hidden = m !== "signup";
  $("nlMdp").autocomplete = m === "signup" ? "new-password" : "current-password";
  $("nlValider").textContent = { signup: "Créer mon compte", login: "Se connecter", forgot: "Recevoir un lien" }[m];
  message("");
}
document.querySelectorAll(".nl-onglets button").forEach(b => b.onclick = () => changeMode(b.dataset.mode));

$("nlForm").onsubmit = async e => {
  e.preventDefault();
  const email = $("nlEmail").value.trim().toLowerCase(), mdp = $("nlMdp").value, pseudo = $("nlPseudo").value.trim();
  $("nlValider").disabled = true;
  try {
    if (mode === "signup") {
      if (!/^[\p{L}\p{N} _.-]{2,24}$/u.test(pseudo)) throw new Error("Pseudo : 2 à 24 caractères (lettres, chiffres, espace, _ . -).");
      if (mdp.length < 6) throw new Error("Mot de passe : 6 caractères minimum.");
      const { data: libre, error: e0 } = await sb.rpc("pseudo_libre", { p_name: pseudo });
      if (e0) throw e0;
      if (!libre) throw new Error("Ce pseudo est déjà pris, choisis-en un autre.");
      const { data, error } = await sb.auth.signUp({
        email, password: mdp,
        options: { data: { pseudo, tournoi: "noel" }, emailRedirectTo: location.origin + location.pathname },
      });
      if (error) throw error;
      if (!data.session) message("📬 Compte créé ! Clique sur le lien reçu par email pour l'activer, puis reviens ici.", "ok");
    } else if (mode === "login") {
      const { error } = await sb.auth.signInWithPassword({ email, password: mdp });
      if (error) throw new Error(/confirm/i.test(error.message)
        ? "Email pas encore confirmé : clique sur le lien reçu par email." : "Email ou mot de passe incorrect.");
    } else {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
      if (error) throw error;
      message("📬 Si ce compte existe, un lien t'a été envoyé.", "ok");
    }
  } catch (err) {
    message(err.message || String(err), "erreur");
  } finally {
    $("nlValider").disabled = false;
  }
};

// --- session ---------------------------------------------------------------------------
/** Fiche joueur du compte connecté (créée au premier passage : compte public). */
async function ficheJoueur(session) {
  const uid = session.user.id;
  let { data: p } = await sb.from("players").select("id,name,scope").eq("auth_user_id", uid).maybeSingle();
  if (!p) {
    const pseudo = (session.user.user_metadata?.pseudo || session.user.email.split("@")[0]).trim();
    const { data, error } = await sb.from("players")
      .insert({ name: pseudo, email: session.user.email, auth_user_id: uid, scope: "halloween" })   // « public » en base
      .select("id,name,scope").single();
    if (error) throw new Error(/duplicate|unique/i.test(error.message)
      ? "Ce pseudo vient d'être pris par quelqu'un d'autre. Écris-nous pour le changer." : error.message);
    p = data;
    sb.rpc("note_ip", { p_evenement: "inscription" }).then(() => {}, () => {});
  }
  return p;
}

async function connecte(session) {
  try {
    joueur = await ficheJoueur(session);
  } catch (err) {
    $("nlAuth").hidden = false; changeMode("login"); message(err.message, "erreur");
    return;
  }
  // La page de jeu lit ces clés (joueur courant, et périmètre « noel » : retour ici).
  localStorage.setItem("currentPlayerId", joueur.id);
  localStorage.setItem("currentPseudo", joueur.name);
  const exterieur = params.has("exterieur") && estStof();
  // Les membres du club jouent aussi le tournoi de Noël depuis cette page : périmètre « noel » pour eux
  // (retours vers cette page, pas vers Topissimo). stof garde « club » pour ses essais, sauf ?exterieur.
  localStorage.setItem("currentScope", estStof() && !exterieur ? "club" : "noel");
  // Essai de stof : ?essai l'active (jusqu'à ?essai=0), pages de jeu comprises.
  if (estStof() && params.has("essai")) { if (params.get("essai") === "0") localStorage.removeItem(CLE_ESSAI); else localStorage.setItem(CLE_ESSAI, "1"); }
  const bandeau = [exterieur && "👁 Aperçu « joueur extérieur »", essai() && "🧪 Essai : cadeau ouvert avant l'heure (noel/?essai=0 pour arrêter)"].filter(Boolean);
  if (bandeau.length) document.body.insertAdjacentHTML("afterbegin", `<div class="nl-apercu">${bandeau.join(" · ")} (stof)</div>`);
  $("nlAuth").hidden = true; $("nlTournoi").hidden = false;
  $("nlQui").textContent = `🎅 ${joueur.name}`;
  await chargeTournoi();
  afficheCadeau();
  clearInterval(minuteur);
  minuteur = setInterval(afficheCadeau, 1000);
}

$("nlSortir").onclick = async () => {
  await sb.auth.signOut();
  ["currentPlayerId", "currentPseudo", "currentScope", CLE_ESSAI].forEach(k => localStorage.removeItem(k));
  location.reload();
};

// --- tournoi ---------------------------------------------------------------------------
async function chargeTournoi() {
  // stof voit aussi le tournoi encore privé (créé ici, visible de lui seul tant qu'il n'est pas public)
  let req = sb.from("tournaments").select("id,name,archived_at,est_public").is("archived_at", null).order("id", { ascending: false }).limit(15);
  if (!estStof()) req = req.eq("est_public", true);
  const { data: tournois, error: errT } = await req;
  tournoi = (tournois || []).find(estTournoiNoel) || null;
  diagnostic = errT ? `erreur : ${errT.message}` : `tournois vus : ${(tournois || []).map(t => `« ${t.name} »`).join(", ") || "aucun"}`;
  afficheAdmin();
  if (!tournoi) return;
  $("nlTitre").textContent = tournoi.name;
  try {   // la page de jeu pose le thème de Noël dès son premier affichage (game.html)
    const l = JSON.parse(localStorage.getItem("topissimo:tournoisNoel") || "[]");
    if (!l.includes(String(tournoi.id))) localStorage.setItem("topissimo:tournoisNoel", JSON.stringify([...l, String(tournoi.id)].slice(-10)));
  } catch {}
  const { data: parties } = await sb.from("prepared_games").select("id,name,mode").eq("tournament_id", tournoi.id);
  partie = (parties || []).sort((a, b) => a.name.localeCompare(b.name, "fr", { numeric: true }))[0] || null;
  if (!partie) return;
  const { data: r } = await sb.from("prepared_game_results")
    .select("prepared_game_id,sum_neg,total_score,summary,paused,total_time_seconds").eq("player_id", joueur.id).eq("prepared_game_id", partie.id).maybeSingle();
  resultat = r || null;
}
const finie = () => !!(resultat && resultat.summary && Array.isArray(resultat.summary.mv) && resultat.summary.mv.length > 0 && !resultat.paused);

let dernierEtat = null, rechargement = false;
function afficheCadeau() {
  const e = etat(), reste = Math.max(0, NOEL_OUVERTURE - Date.now());
  // compte à rebours
  if (e === "avant") {
    const s = Math.floor(reste / 1000), j = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60, sec = s % 60;
    const bloc = (n, l) => `<div><b>${String(n).padStart(2, "0")}</b><span>${l}</span></div>`;
    $("nlRebours").innerHTML = (j ? bloc(j, j > 1 ? "jours" : "jour") : "") + bloc(h, "heures") + bloc(m, "min") + bloc(sec, "s");
    $("nlRebours").setAttribute("aria-label", `Ouverture dans ${j ? j + " jours " : ""}${h} heures ${m} minutes`);
  } else $("nlRebours").innerHTML = "";
  if (e === dernierEtat) return;   // le reste ne change qu'au passage d'un état à l'autre
  // Minuit : la base livre enfin la partie (verrou serveur jusque-là) → on la charge, puis on réaffiche.
  if (e === "ouvert" && !partie && tournoi && !rechargement) {
    rechargement = true;
    const essaie = n => chargeTournoi().then(() => { if (!partie && n < 20) setTimeout(() => essaie(n + 1), 3000); else { rechargement = false; dernierEtat = null; afficheCadeau(); } });
    essaie(0);
  }
  dernierEtat = e;
  const pret = e === "ouvert" && !finie() && partie && tournoi;
  $("nlCadeau").className = `board nl-grille ${pret ? "pret" : e === "avant" ? "rebondit" : ""}`;
  $("nlCadeau").onclick = pret ? () => { location.href = `../scrabble/game.html?prepared=${partie.id}&tid=${tournoi.id}`; } : null;
  $("nlCadeau").title = pret ? "Ouvrir le cadeau" : "";
  const dateOuv = new Date(NOEL_OUVERTURE).toLocaleString("fr-FR", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
  const lien = partie && tournoi ? `../scrabble/game.html?prepared=${partie.id}&tid=${tournoi.id}` : null;
  let quand = "", action = "";
  if (e === "avant") {
    quand = `Le cadeau s'ouvre le <b>25 décembre à minuit</b> (${echappe(dateOuv)}, heure de Paris). En attendant, choisis ton ambiance et écoute la playlist !`;
    action = `<button class="nl-btn nl-ouvrir" type="button" disabled title="Le cadeau s'ouvre le 25 décembre à minuit">🎁 Ouvrir le cadeau</button>`;
  } else if (e === "ouvert") {
    if (!lien && essai()) {   // stof en essai : dire ce qui manque
      quand = !tournoi ? `🧪 Essai : pas encore de tournoi de Noël. Crée-le avec le bouton ci-dessous.<br><small>${echappe(diagnostic)}</small>`
        : "🧪 Essai : le tournoi existe, mais la base ne livre pas sa partie à ce compte (verrou d'avant minuit ou partie absente).";
      action = `<button class="nl-btn nl-ouvrir" type="button" disabled>🎁 Ouvrir le cadeau</button>`;
    } else if (!lien) {
      quand = "Le père Noël termine d'emballer la partie… Reviens dans quelques minutes.";
      action = `<button class="nl-btn nl-ouvrir" type="button" disabled>🎁 Ouvrir le cadeau</button>`;
    } else if (finie()) {
      quand = `<span class="nl-etat">Partie terminée : <span class="fait">${resultat.total_score ?? "?"} points</span>, négatif ${resultat.sum_neg ?? 0}. Bravo !</span>`;
      action = `<a class="nl-btn fantome" href="../scrabble/game.html?review=${partie.id}&tid=${tournoi.id}">👁 Revoir ma partie</a>`;
    } else if (resultat?.paused) {
      quand = "Ta partie t'attend là où tu l'as laissée.";
      action = `<a class="nl-btn nl-ouvrir" href="${lien}">⏯ Reprendre ma partie</a>`;
    } else {
      quand = "🎉 C'est Noël ! Le cadeau est prêt à être ouvert.";
      action = `<a class="nl-btn nl-ouvrir" href="${lien}">🎁 Ouvrir le cadeau</a>`;
    }
    quand += `<br><small>Tournoi ouvert jusqu'au 6 janvier à minuit.</small>`;
  } else {
    quand = "🏁 Le tournoi de Noël est terminé : merci à tous ! Voici le classement final.";
    action = finie() && partie ? `<a class="nl-btn fantome" href="../scrabble/game.html?review=${partie.id}&tid=${tournoi.id}">👁 Revoir ma partie</a>` : "";
  }
  $("nlQuand").innerHTML = quand;
  if ($("nlAvert")) $("nlAvert").style.display = finie() || e === "ferme" || e === "fini" ? "none" : "";   // inutile une fois la partie finie
  $("nlAction").innerHTML = action;
  if (e !== "avant") afficheClassement();
}

// --- panneau stof : créer le tournoi (privé), puis le rendre public ------------------------
function afficheAdmin() {
  let z = $("nlAdmin");
  if (!estStof()) { if (z) z.remove(); return; }
  if (!z) { z = document.createElement("div"); z.id = "nlAdmin"; z.className = "nl-admin"; $("nlAction").after(z); }
  if (!tournoi) {
    z.innerHTML = `<b>🔧 stof</b> Aucun tournoi de Noël.
      <button class="nl-btn" type="button" id="nlCreer">🎄 Créer le tournoi de Noël</button>
      <small>Une partie neuve est tirée (grille cube, sans joker, 240 s par coup). Le tournoi reste visible de toi seul jusqu'à ce que tu le rendes public.</small>
      <span id="nlCreerEtat"></span>`;
    $("nlCreer").onclick = creeTournoi;
  } else {
    z.innerHTML = `<b>🔧 stof</b> « ${echappe(tournoi.name)} » (n° ${tournoi.id}) : ${tournoi.est_public ? "<b>public</b> (visible des joueurs de cette page)" : "<b>privé</b> (visible de toi seul)"}.
      <button class="nl-btn fantome" type="button" id="nlPublic">${tournoi.est_public ? "🙈 Le rendre privé" : "📣 Le rendre public"}</button>`;
    $("nlPublic").onclick = async () => {
      const vers = !tournoi.est_public;
      if (vers && !confirm("Rendre le tournoi de Noël public ? Les joueurs de cette page le verront (la partie reste verrouillée jusqu'au 25/12 à minuit).")) return;
      const { error } = await sb.from("tournaments").update({ est_public: vers }).eq("id", tournoi.id);
      if (error) return alert(error.message);
      await chargeTournoi(); dernierEtat = null; afficheCadeau();
    };
  }
}
async function creeTournoi() {
  const etatZ = $("nlCreerEtat"), bouton = $("nlCreer");
  bouton.disabled = true;
  try {
    etatZ.textContent = "⏳ Chargement du dictionnaire…";
    const [{ Dictionary }, { generateGame }] = await Promise.all([import("../scrabble/dictionary.js?v=537"), import("../scrabble/generator.js?v=537")]);
    const dict = await new Dictionary().load("../scrabble/ods9.txt");
    etatZ.textContent = "⏳ Tirage de la partie… 0 %";
    await new Promise(r => setTimeout(r, 30));
    const jeu = generateGame(dict, { mode: "cube", withJoker: false }, p => { etatZ.textContent = `⏳ Tirage de la partie… ${Math.round(p * 100)} %`; });
    if (!jeu?.moves?.length) throw new Error("tirage vide");
    etatZ.textContent = "⏳ Enregistrement…";
    const { data: t, error: e1 } = await sb.from("tournaments").insert({ name: "Tournoi de Noël", est_public: false, created_by_player_id: joueur.id }).select("id").single();
    if (e1) throw e1;
    const { error: e2 } = await sb.from("prepared_games").insert({ name: "Le cadeau de Noël", mode: "cube", with_joker: false, time_per_move: 240,
      moves: jeu.moves, total_top_score: jeu.totalTopScore, created_by_player_id: joueur.id, tournament_id: t.id });
    if (e2) { await sb.from("tournaments").delete().eq("id", t.id); throw e2; }
    etatZ.textContent = `✅ Créé : ${jeu.moves.length} coups, ${jeu.totalTopScore} points au top.`;
    await chargeTournoi(); dernierEtat = null; afficheCadeau();
  } catch (e) {
    console.error(e); etatZ.textContent = `❌ ${e.message || e}`; bouton.disabled = false;
  }
}

// Classement + feuilles de route + statistiques : visibles une fois SA partie terminée
// (stof voit tout). La base applique la même règle (noel-resultats.sql).
let resultatsTous = [];
async function afficheClassement() {
  if (!tournoi || !partie) return;
  $("nlCarteClassement").hidden = false;
  if (!finie() && !estStof()) {
    $("nlClassement").innerHTML = `<p class="nl-verrou">🔒 Le classement, les feuilles de route des autres joueurs et les statistiques se découvrent <b>une fois ta partie terminée</b>.</p>`;
    return;
  }
  const { data, error } = await sb.rpc("resultats_partie_publique", { p_game: partie.id });
  const points = r => r.total_score ?? (r.details || []).reduce((a, h) => a + (h.playerScore || 0), 0);
  resultatsTous = (data || []).filter(r => r.name !== "admin" && Array.isArray(r.details) && r.details.length)
    .map(r => ({ ...r, points: points(r) }))
    .sort((a, b) => b.points - a.points || (a.total_time_seconds || 0) - (b.total_time_seconds || 0));
  if (error || !resultatsTous.length) { $("nlClassement").innerHTML = "<p>Personne n'a encore terminé la partie.</p>"; return; }
  const duree = s => { const m = Math.round((s || 0) / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}` : `${m} min`; };
  const rang = i => ["🥇", "🥈", "🥉"][i] || `${i + 1}`;
  const table = `<table class="nl-classement"><tr><th>#</th><th>Joueur</th><th class="n">Points</th><th class="n">Négatif</th><th class="n">Temps</th><th></th></tr>${
    resultatsTous.map((r, i) => `<tr class="${r.player_id === joueur.id ? "moi" : ""}"><td>${rang(i)}</td><td>${echappe(r.name)}</td><td class="n"><b>${r.points}</b></td><td class="n">${r.sum_neg ?? 0}</td><td class="n">${duree(r.total_time_seconds)}</td>
      <td class="n"><button class="nl-feuille" type="button" data-i="${i}" title="Feuille de route de ${echappe(r.name)}">📋</button></td></tr>`).join("")
  }</table><p class="nl-note">Classement aux points marqués ; à égalité, le plus rapide passe devant. Seules les parties terminées comptent. 📋 : la feuille de route du joueur, coup par coup.</p>`;
  $("nlClassement").innerHTML = table + statistiques(resultatsTous, duree);
  // Bouton « 📊 Statistiques » de la partie : on arrive directement sur le classement et les statistiques.
  if (location.hash === "#classement") {
    history.replaceState(null, "", location.pathname + location.search);
    requestAnimationFrame(() => $("nlCarteClassement").scrollIntoView({ block: "start" }));
  }
  $("nlClassement").querySelectorAll(".nl-feuille").forEach(b => b.onclick = () => feuilleDeRoute(resultatsTous[+b.dataset.i]));
}

function statistiques(rs, duree) {
  if (rs.length < 2) return `<p class="nl-note">📊 Les statistiques (solos, tops ratés, mots faux…) apparaîtront dès qu'un autre joueur aura terminé la partie.</p>`;
  const parCoup = {};   // moveNo → { joues:Set, tops:Set }
  for (const r of rs) for (const h of r.details) {
    const c = (parCoup[h.moveNo] ||= { joues: new Set(), tops: new Set() });
    c.joues.add(r.player_id); if (h.status === "top") c.tops.add(r.player_id);
  }
  const st = Object.fromEntries(rs.map(r => [r.player_id, { r, solos: 0, antiSolos: 0, tops: 0, rates: 0, mofos: 0, scrabblesRates: 0 }]));
  const soloOrdi = [];
  for (const [mv, c] of Object.entries(parCoup)) {
    if (c.joues.size < 2) continue;
    if (c.tops.size === 1) st[[...c.tops][0]].solos++;
    if (c.tops.size === 0) soloOrdi.push(+mv);
    const rates = [...c.joues].filter(pid => !c.tops.has(pid));
    if (rates.length === 1 && c.tops.size > 0) st[rates[0]].antiSolos++;
  }
  // Coups dont le top est un scrabble (7 jetons posés) : le reliquat du tirage suivant est vide.
  // Tirage suivant rejeté, ou dernier coup : le top utilise-t-il toutes les lettres du tirage ?
  const ref = [...rs[0].details].sort((a, b) => a.moveNo - b.moveNo);
  const utiliseTout = h => {
    const rack = (h.rack || "").split(""); if (rack.length < 7 || !h.top?.word) return false;
    const mot = h.top.word.split(""), blancs = new Set(h.top.blanks || []);
    const dispo = {}; mot.forEach((l, i) => { const k = blancs.has(i) ? "?" : l; dispo[k] = (dispo[k] || 0) + 1; });
    return rack.every(l => dispo[l]-- > 0);
  };
  const scrabbles = new Set(ref.filter((h, i) => {
    const suiv = ref[i + 1];
    return suiv && !suiv.freshRack && (h.rack || "").length >= 7 ? (suiv.kept || "") === "" : utiliseTout(h);
  }).map(h => h.moveNo));
  for (const r of rs) for (const h of r.details) {
    const s = st[r.player_id];
    if (h.status === "top") s.tops++; else s.rates++;
    s.mofos += h.invalidCount || 0;
    if (scrabbles.has(h.moveNo) && h.status !== "top" && (h.placedCount || 0) < 7) s.scrabblesRates++;
  }
  const L = Object.values(st);
  const ligne = (s, val) => `<li class="${s.r.player_id === joueur.id ? "moi" : ""}"><span>${echappe(s.r.name)}</span><b>${val}</b></li>`;
  const carte = (titre, liste, vide = "—") => `<div class="nl-stat"><h4>${titre}</h4><ol>${liste.join("") || `<li class="vide">${vide}</li>`}</ol></div>`;
  const tri = (cle, asc = false) => [...L].sort((a, b) => asc ? a[cle] - b[cle] : b[cle] - a[cle]);
  const pl = (n, mot) => `${n} ${mot}${n > 1 ? "s" : ""}`;
  soloOrdi.sort((a, b) => a - b);
  const parTemps = [...L].filter(s => s.r.total_time_seconds > 0).sort((a, b) => a.r.total_time_seconds - b.r.total_time_seconds);
  return `<h3 class="nl-stats-titre">📊 Statistiques</h3><div class="nl-stats">
    ${carte("🏆 Solos", tri("solos").filter(s => s.solos).slice(0, 5).map(s => ligne(s, s.solos)), "Aucun solo pour l'instant")}
    ${carte("🎯 Le plus de tops", tri("tops").filter(s => s.tops).slice(0, 5).map(s => ligne(s, s.tops)))}
    ${carte("⚡ Le plus rapide", parTemps.slice(0, 5).map(s => ligne(s, duree(s.r.total_time_seconds))))}
    <div class="nl-stat"><h4>🤖 Solos ordinateur</h4>${soloOrdi.length ? `<p><b>${pl(soloOrdi.length, "coup")}</b> que personne n'a topé${soloOrdi.length > 1 ? "s" : ""} : ${soloOrdi.map(m => `n° ${m}`).join(", ")}</p>` : `<p class="vide">✅ Aucun : tous les tops ont été trouvés !</p>`}</div>
    </div>
    <h3 class="nl-stats-titre">🧐 Les Taupissimes</h3><div class="nl-stats">
    ${carte("💩 Mots faux", tri("mofos").filter(s => s.mofos).slice(0, 5).map(s => ligne(s, pl(s.mofos, "mot"))))}
    ${carte("😬 Tops ratés", tri("rates").filter(s => s.rates).slice(0, 5).map(s => ligne(s, pl(s.rates, "coup"))))}
    ${carte("🫣 Anti-solos", tri("antiSolos").filter(s => s.antiSolos).slice(0, 5).map(s => ligne(s, pl(s.antiSolos, "coup"))))}
    ${carte("😤 Scrabbles ratés", tri("scrabblesRates").filter(s => s.scrabblesRates).slice(0, 5).map(s => ligne(s, pl(s.scrabblesRates, "scrabble"))))}
    ${carte("🐢 Le plus lent", [...parTemps].reverse().slice(0, 5).map(s => ligne(s, duree(s.r.total_time_seconds))))}
    </div>
    <p class="nl-note">Solo : top trouvé par un seul joueur. Anti-solo : le seul à avoir raté un top trouvé par les autres. Solo ordinateur : top trouvé par personne.</p>`;
}

function feuilleDeRoute(r) {
  let fond = document.getElementById("nlFeuilleFond");
  if (!fond) { fond = document.createElement("div"); fond.id = "nlFeuilleFond"; fond.className = "nl-modale-fond"; document.body.appendChild(fond); }
  const lignes = [...r.details].sort((a, b) => a.moveNo - b.moveNo).map(h => {
    const top = h.status === "top";
    return `<tr class="${top ? "top" : ""}"><td class="n">${h.moveNo}</td><td class="tirage">${echappe(h.rack || "")}</td>
      <td>${h.top ? `<b>${echappe(h.top.word)}</b> <small>${echappe(h.top.pos || "")}</small>` : "—"}</td><td class="n">${h.top?.score ?? ""}</td>
      <td>${top ? `✅<span class="mot-top"> top</span>` : h.played ? `${echappe(h.played)} <small>${echappe(h.playedPos || "")}</small>` : `<span class="rien">—</span>`}${h.invalidCount ? ` <small title="mots faux">💩${h.invalidCount}</small>` : ""}</td>
      <td class="n">${h.playerScore ?? 0}</td><td class="n neg">${h.neg ?? 0}</td></tr>`;
  }).join("");
  fond.innerHTML = `<div class="nl-modale" role="dialog" aria-modal="true" aria-label="Feuille de route de ${echappe(r.name)}">
    <button class="nl-fermer" type="button" aria-label="Fermer">×</button>
    <h3>📋 Feuille de route de ${echappe(r.name)}</h3>
    <p class="nl-note" style="margin-top:0">${r.points} points · négatif ${r.sum_neg ?? 0}</p>
    <div class="nl-feuille-defile"><table class="nl-classement nl-feuille-table"><tr><th class="n">#</th><th>Tirage</th><th>Top</th><th class="n">Pts</th><th>Joué</th><th class="n">Pts</th><th class="n">Nég.</th></tr>${lignes}</table></div></div>`;
  fond.hidden = false;
  const ferme = () => { fond.hidden = true; document.removeEventListener("keydown", esc); };
  const esc = e => { if (e.key === "Escape") ferme(); };
  fond.onclick = e => { if (e.target === fond) ferme(); };
  fond.querySelector(".nl-fermer").onclick = ferme;
  document.addEventListener("keydown", esc);
}

// --- démarrage -------------------------------------------------------------------------
sb.auth.onAuthStateChange((evt) => {
  if (evt === "PASSWORD_RECOVERY") {
    const mdp = prompt("Choisis un nouveau mot de passe (6 caractères minimum) :");
    if (mdp && mdp.length >= 6) sb.auth.updateUser({ password: mdp });
  }
});
const { data: { session } } = await sb.auth.getSession();
if (session) connecte(session);
else { $("nlAuth").hidden = false; changeMode("signup"); }
sb.auth.onAuthStateChange((evt, s) => { if (evt === "SIGNED_IN" && s && !joueur) connecte(s); });
// Revenue sur la page (onglet, retour de partie) : état de la partie relu.
document.addEventListener("visibilitychange", async () => {
  if (document.hidden || !joueur) return;
  await chargeTournoi(); dernierEtat = null; afficheCadeau();
});
