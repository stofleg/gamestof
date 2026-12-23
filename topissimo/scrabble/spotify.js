// Lecteur Spotify des ambiances Noël et No Hell ! : à la place de la playlist intégrée, un
// lecteur Spotify (intégration officielle open.spotify.com/embed), en bas de la colonne de droite.
//  • PLAYLISTS : la playlist (ou l'album) de chaque ambiance, pour tous les joueurs (lien Spotify ou identifiant).
//    Vide = la playlist intégrée (noel-morceaux.js, nohell-morceaux.js) reste jouée.
//  • stof (mode admin) peut essayer une autre playlist dans ⚙️ Paramètres : gardée dans son
//    navigateur seulement (clé topissimo:spotify:<ambiance>), elle passe avant PLAYLISTS.
// Spotify n'autorise pas le démarrage automatique : le joueur appuie sur ▶ dans le lecteur.
// Connecté à Spotify dans ce navigateur, il entend les morceaux en entier ; sinon, des extraits
// de 30 s. Les effets sonores (grelots, ho ho ho…) restent ceux de l'ambiance.
export const PLAYLISTS = {
  noel: "album/3QytvJQrCIXQoTKy265eIS",     // https://open.spotify.com/album/3QytvJQrCIXQoTKy265eIS (un album)
  nohell: "3iPks7d617sYEnoyUtQfXu",   // https://open.spotify.com/playlist/3iPks7d617sYEnoyUtQfXu (playlist metal)
};
const NOMS = { noel: "Noël", nohell: "No Hell !" };
const cleEssai = amb => `topissimo:spotify:${amb}`;

/** Ce qu'il faut jouer, sous la forme « playlist/ID » ou « album/ID », tiré d'un lien
 *  (open.spotify.com/…/playlist/ID?si=…, …/album/ID), d'une URI (spotify:album:ID) ou d'un
 *  identifiant seul (pris pour une playlist) ; null si ce n'en est pas un. */
export function idPlaylist(texte) {
  const t = String(texte || "").trim();
  const m = t.match(/(playlist|album)[/:]([A-Za-z0-9]{10,40})/);
  if (m) return `${m[1]}/${m[2]}`;
  const seul = t.match(/^([A-Za-z0-9]{22})$/);
  return seul ? `playlist/${seul[1]}` : null;
}
export function essai(amb) { try { return localStorage.getItem(cleEssai(amb)) || ""; } catch { return ""; } }
export function changeEssai(amb, texte) {
  try { if (texte) localStorage.setItem(cleEssai(amb), texte); else localStorage.removeItem(cleEssai(amb)); } catch {}
  if (actuelle === amb) { affiche(amb, false); affiche(amb, true); }
}
/** Playlist de l'ambiance (identifiant), ou null : la musique intégrée est alors jouée. */
export function playlist(amb) { return idPlaylist(essai(amb)) || idPlaylist(PLAYLISTS[amb]); }

// Volume des effets (ho ho ho, traîneau, grelots…) : les morceaux Spotify sont mixés bien plus
// fort que la musique intégrée, sur laquelle les effets ont été réglés. Quand Spotify joue, les
// effets montent donc de 8 dB, puis le curseur « Effets » du lecteur (0 à 200 %, gardé dans le
// navigateur) ajuste à l'oreille. On ne peut pas baisser Spotify pendant un effet (iframe protégée).
const CLE_EFFETS = "topissimo:spotify-effets";
const BOOST_SPOTIFY = Math.pow(10, 8 / 20);
export function curseurEffets() {
  try { const v = parseFloat(localStorage.getItem(CLE_EFFETS)); return isFinite(v) ? Math.min(2, Math.max(0, v)) : 1; } catch { return 1; }
}
/** Gain à appliquer aux effets de l'ambiance `amb` (1 = niveau réglé pour la musique intégrée). */
export function niveauEffets(amb) { return playlist(amb) ? BOOST_SPOTIFY * curseurEffets() : 1; }

let panneau = null, bascule = null, actuelle = null;
const ouvertParDefaut = () => !matchMedia("(max-width: 700px)").matches;   // téléphone : replié (place)
function replie(oui) {
  if (!panneau) return;
  panneau.classList.toggle("replie", oui);
  bascule.setAttribute("aria-expanded", String(!oui));
  bascule.title = oui ? "Afficher le lecteur Spotify" : "Replier le lecteur Spotify (la musique continue)";
}
/** Affiche (ou retire) le lecteur Spotify de l'ambiance `amb`. Renvoie vrai s'il est affiché. */
export function affiche(amb, on) {
  const id = on ? playlist(amb) : null;
  if (!id) {
    if (actuelle === amb) { panneau?.remove(); bascule?.remove(); panneau = bascule = null; actuelle = null;   // pas celui de l'autre ambiance
      dispatchEvent(new CustomEvent("ambiance-effets", { detail: { essai: false } })); }
    return false;
  }
  if (actuelle === amb && panneau?.dataset.id === id) return true;
  panneau?.remove(); bascule?.remove();
  actuelle = amb;
  panneau = document.createElement("div");
  panneau.className = `spotify-lecteur sp-${amb}`; panneau.dataset.id = id;
  panneau.innerHTML = `<iframe title="Playlist Spotify ${NOMS[amb]}" src="https://open.spotify.com/embed/${id}?utm_source=generator&theme=0"
    width="100%" height="80" frameborder="0" loading="lazy" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"></iframe>
    <label class="sp-effets" title="Volume des effets sonores par rapport à la musique Spotify"><span>🔔 Effets</span>
      <input type="range" min="0" max="2" step="0.05" value="${curseurEffets()}" aria-label="Volume des effets sonores"><output>${Math.round(curseurEffets() * 100)} %</output></label>`;
  const curseur = panneau.querySelector(".sp-effets input"), aff = panneau.querySelector(".sp-effets output");
  // en glissant : niveau mis à jour en direct ; au lâcher : un effet est joué pour juger à l'oreille
  curseur.addEventListener("input", () => {
    try { localStorage.setItem(CLE_EFFETS, curseur.value); } catch {}
    aff.textContent = `${Math.round(curseur.value * 100)} %`;
    dispatchEvent(new CustomEvent("ambiance-effets", { detail: { essai: false } }));
  });
  curseur.addEventListener("change", () => dispatchEvent(new CustomEvent("ambiance-effets", { detail: { essai: true } })));
  panneau.addEventListener("keydown", e => e.stopPropagation());   // flèches du curseur : pas de raccourcis de la grille
  bascule = document.createElement("button");
  bascule.type = "button"; bascule.className = `noel-son spotify-bascule${amb === "nohell" ? " nh-son" : ""}`; bascule.textContent = "🎵";
  bascule.onclick = e => { e.stopPropagation(); replie(!panneau.classList.contains("replie")); };
  // Les clics dans le lecteur ne doivent pas déclencher les raccourcis de la grille.
  panneau.addEventListener("pointerdown", e => e.stopPropagation());
  // Dans la colonne de droite de la page de jeu (sous le sac et les messages) : le lecteur prend sa
  // place dans la page au lieu de flotter par-dessus l'interface et les personnages du décor.
  // (téléphone : la page tient en un écran ; le lecteur s'ouvre alors en haut, à la demande, avec 🎵)
  const colonne = matchMedia("(max-width: 700px)").matches ? null : document.querySelector(".right-col");
  if (colonne) { panneau.classList.add("en-colonne"); colonne.append(panneau); document.body.append(bascule); }
  else document.body.append(panneau, bascule);
  replie(!ouvertParDefaut());
  dispatchEvent(new CustomEvent("ambiance-effets", { detail: { essai: false } }));   // Spotify branché : effets remontés
  return true;
}
