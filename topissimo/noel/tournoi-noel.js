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
import { NOEL_OUVERTURE, NOEL_FERMETURE, etatNoel, estTournoiNoel } from "../scrabble/engine.js?v=518";
import * as noel from "../scrabble/noel.js?v=518";
import * as nohell from "../scrabble/nohell.js?v=518";
import { PLAYLISTS, idPlaylist } from "../scrabble/spotify.js?v=518";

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
    const [{ Dictionary }, { generateGame }] = await Promise.all([import("../scrabble/dictionary.js?v=518"), import("../scrabble/generator.js?v=518")]);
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

async function afficheClassement() {
  if (!tournoi) return;
  $("nlCarteClassement").hidden = false;
  const { data: cl, error } = await sb.rpc("classement_public", { p_tournament: tournoi.id });
  if (error || !cl?.length) { $("nlClassement").innerHTML = "<p>Personne n'a encore terminé la partie. Sois le premier !</p>"; return; }
  // Une seule partie : classement aux points marqués (à égalité, le plus rapide devant).
  const lignes = cl.filter(l => l.parties > 0).sort((a, b) => b.total_points - a.total_points || a.temps_total - b.temps_total);
  const duree = s => { const m = Math.round((s || 0) / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}` : `${m} min`; };
  const rang = i => ["🥇", "🥈", "🥉"][i] || `${i + 1}`;
  $("nlClassement").innerHTML = `<table class="nl-classement"><tr><th>#</th><th>Joueur</th><th class="n">Points</th><th class="n">Négatif</th><th class="n">Temps</th></tr>${
    lignes.map((l, i) => `<tr class="${l.joueur === joueur.name ? "moi" : ""}"><td>${rang(i)}</td><td>${echappe(l.joueur)}</td><td class="n"><b>${l.total_points}</b></td><td class="n">${l.total_neg ?? 0}</td><td class="n">${duree(l.temps_total)}</td></tr>`).join("")
  }</table><p class="nl-note">Classement aux points marqués ; à égalité, le plus rapide passe devant. Seules les parties terminées comptent.</p>`;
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
