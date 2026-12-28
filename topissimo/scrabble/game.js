// Détection mode app (PWA standalone/fullscreen/minimal-ui)
(function () {
  const isApp =
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches ||
    window.matchMedia("(display-mode: minimal-ui)").matches ||
    window.navigator.standalone === true;
  if (isApp) document.body.classList.add("app-mode");
})();

// ============================================================
//  La Garenna — Jeu Scrabble (mode entraînement)
//
//  Boucle :
//    - Tirage aléatoire (7 lettres, min voyelles/consonnes)
//    - Le top est calculé en arrière-plan
//    - Le joueur clique sur la grille → curseur (H, ou V au 2e clic)
//    - Il tape son mot, les jetons sortent du chevalet
//    - Entrée valide :
//        si score == top : on enregistre, on passe au coup suivant
//                          (top placé sur le plateau)
//        sinon : feedback, on garde le tirage, on peut réessayer
//                ou cliquer "Voir le top" pour révéler & passer
// ============================================================

import {
  emptyBoard, BOARD_BONUSES, BOARD_SIZE, CENTER, LETTER_VALUE, LETTER_BAG,
  VOWELS, drawForDuplicate, scoreMove, applyMove,
  bagTotalVowels, bagTotalConsonants, GAME_MODES, modeDisplayName, modeNomOrigine, ecranMobile, MSG_MORT_MOBILE, layoutPourMode, GRILLE_COEUR_FOND, snakeEndpointsAfter, sablierTime, gigogneRackSize,
  setLetterValues, letterValue, valuesFor, bagFor, isCrossingCell, wordHiddenCount,
  drawVowelRack, VOWELS_NO_Y, MARATHON_TARGET, MARATHON_GAMES, consonnesDisponibles, CONSONANTS_FR, jokersDisponibles,
  tireOeufs, POINTS_OEUF, jokerHorsReliquat, lettresAuChoix,
  geometrie, setGeometrie, casesLigne, GEO_CLASSIQUE, MORT_CLOS, FORMULES_MORT, TITRES_MORT,
  estTournoiNoel, etatNoel, NOEL_OUVERTURE } from "./engine.js?v=543";
import { GEO_CUBE, versFace, versPatron, coupRegleCube, NOM_FACE } from "./cube.js?v=543";
import * as cubeVue from "./cube-vue.js?v=543";
import { icosaedre } from "./icosaedre.js?v=543";
import { Dictionary } from "./dictionary.js?v=543";
import * as invasion from "./araignees.js?v=543";
import { REGLES, afficheRegles } from "./regles.js?v=543";
import * as sonHalloween from "./halloween-son.js?v=543";
import * as noel from "./noel.js?v=543";
import * as nohell from "./nohell.js?v=543";
import * as spotify from "./spotify.js?v=543";
import { findTop, findTopRanked, rankIsotops, snakeBestTop, snakeMoveLegal } from "./topfinder.js?v=543";
import { TOURS, TEMPS_COUP, nouveauTournoi, nouvellePartie, jouerPoint, scoreJeu, niveauAtteint, nomNiveau } from "./topsping-regles.js?v=543";

// État du mode review (parcours coup par coup)
// ===== Géométrie de la grille : classique (15 × 15) ou cube (patron 45 × 60, voir cube.js) =====
// Le mode de jeu choisit la géométrie ; tout le parcours de la grille passe par elle.
const enCube = () => geometrie().nom === "cube";
function appliqueGeometrie() { setGeometrie(GAME_MODES[state.settings.gameMode]?.cube ? GEO_CUBE : GEO_CLASSIQUE); }
function grilleVide() { appliqueGeometrie(); return emptyBoard(); }
/** Géométrie déduite de la grille en mémoire (partie reprise, revue…) : 45 lignes = cube. */
function syncGeometrie() { setGeometrie(state.board?.length === GEO_CUBE.lignes ? GEO_CUBE : GEO_CLASSIQUE); }
/** Cases d'un coup {row, col, dir, word}, dans l'ordre du mot (bouclage du cube compris). */
function casesMot(mv) { return casesLigne(mv.row, mv.col, mv.dir === "V" ? 1 : 0, mv.dir === "H" ? 1 : 0, mv.word.length) || []; }
/** Case de départ du curseur : l'étoile (centre, ou étoile de la face principale du cube). */
function caseDepart() { return enCube() ? { row: 22, col: 22 } : { row: CENTER, col: CENTER }; }
/** Case voisine dans la grille (null : bord ou mur). */
const voisine = (r, c, dr, dc) => geometrie().pas(r, c, dr, dc);
const LONGUEUR_MAX = 64;   // garde-fou pour les lignes qui bouclent (bande du cube)

const review = {
  active: false,
  game: null,           // prepared_games row
  result: null,         // prepared_game_results row (peut être null)
  historyByMove: {},    // moveNo → entrée du joueur
  userPicks: {},        // moveNo → { word,pos,score } | { zero:true } saisis en Revoir
  step: 1,              // coup courant affiché (1..N)
};

// ============================================================
//  État
// ============================================================
// Modes d'accès via URL :
//   ?prepared=ID → jouer la partie pré-tirée
//   ?review=ID   → revoir une partie déjà jouée (lecture seule)
const URL_PARAMS = new URLSearchParams(location.search);
// Joueur d'un tournoi public : uniquement les parties de son tournoi, et retour vers la page
// du tournoi. Halloween (thème imposé) ou Noël (page noel/ : ambiance Noël ou No! Hell!).
// En base, les deux sont des comptes « publics » (scope 'halloween') ; currentScope dit d'où vient le joueur.
const PUBLIC_NOEL = localStorage.getItem("currentScope") === "noel";
const PUBLIC_EVENT = PUBLIC_NOEL || localStorage.getItem("currentScope") === "halloween";
const PAGE_PUBLIQUE = PUBLIC_NOEL ? "../noel/" : "../halloween/";
if (PUBLIC_EVENT && !URL_PARAMS.get("prepared") && !URL_PARAMS.get("review")) location.replace(PAGE_PUBLIQUE);
const PREPARED_ID = URL_PARAMS.get("prepared");
// TopSping sans tournoi (stof en mode admin) : game.html?topsping=<réserve>, rien n'est enregistré.
const TOPSPING_TEST = URL_PARAMS.get("topsping");
const REVIEW_ID = URL_PARAMS.get("review");
const TRAINING_ID = URL_PARAMS.get("training");
const PUZZLE_GAME_ID = URL_PARAMS.get("puzzle");
const PUZZLE_MOVE_NO = +URL_PARAMS.get("move") || 1;
const TOURNAMENT_ID = URL_PARAMS.get("tid");  // ID du tournoi pour le retour
const reglesVues = new Set();   // formules dont la fenêtre des règles a déjà été montrée
const FFSC_REVIEW = URL_PARAMS.get("ffscreview");  // revoir une partie FFSC importée
// Onglet « En direct » : revoir une partie d'un tournoi FFSc retransmis (coups publiés
// jusqu'ici, lus à chaque ouverture sur le site endirect) : ?ffscreview=1&direct=ID&numero=N
const FFSC_DIRECT = URL_PARAMS.get("direct");
const FFSC_LIVE = URL_PARAMS.get("ffsclive");      // jouer une partie FFSC en direct

// Version de ce build JS. Doit correspondre au CACHE du service worker (sw.js)
// et à EXPECTED_SW_CACHE (app.js). Sert à détecter un code périmé servi par un
// service worker non mis à jour (cause probable des "tirages d'ailleurs").
const BUILD_VERSION = "garenna-v543";

// ============================================================
//  Diagnostic — journal d'événements transmis en fin de partie
// ============================================================
// Objectif : savoir EXACTEMENT ce qui s'est passé côté joueur quand un bug
// survient (tirage inattendu en tournoi, joker surnuméraire, etc.).
// Le journal est poussé dans prepared_game_results.diagnostics à la sauvegarde.
const diag = {
  build: BUILD_VERSION,        // version attendue par ce JS
  swCache: null,               // version réellement servie par le service worker
  swScriptURL: null,           // URL du SW contrôleur
  ua: (typeof navigator !== "undefined" && navigator.userAgent) || "",
  startedAt: null,             // ISO timestamp du démarrage de partie
  mode: null,
  withJoker: null,
  preparedId: null,
  events: [],                  // [{seq, event, ...data}]
};
let _diagSeq = 0;
function diagLog(event, data = {}) {
  try {
    diag.events.push({ seq: ++_diagSeq, event, ...data });
    // Garde-fou mémoire : on ne garde que les 800 derniers événements.
    if (diag.events.length > 800) diag.events.shift();
  } catch { /* le diagnostic ne doit jamais casser le jeu */ }
}
// Y avait-il déjà un SW contrôleur au chargement de la page ? Sert à distinguer
// une VRAIE mise à jour (recharger) d'une simple première prise de contrôle
// (ne pas recharger, sinon reload parasite à la 1ʳᵉ visite).
const _swHadControllerAtLoad =
  typeof navigator !== "undefined" && !!navigator.serviceWorker?.controller;
let _swRefreshing = false;          // empêche tout double rechargement
let _swUpdatesRegistered = false;

// Service worker SUPPRIMÉ (cf. sw.js kill-switch). On ne fait plus AUCUN
// rechargement piloté par le SW ici : la page d'accueil tire le kill-switch qui
// désinscrit le SW, vide les caches et recharge proprement. On se contente d'un
// relevé de diagnostic (sans effet de bord).
function captureSwVersion() {
  try {
    if (typeof caches !== "undefined" && caches.keys) {
      caches.keys().then(keys => {
        const garenna = keys.filter(k => k.startsWith("garenna-"));
        diag.swCache = garenna.join(",") || keys.join(",") || "(aucun)";
      }).catch(() => {});
    }
  } catch { /* ignore */ }
}

// Mécanisme STANDARD de mise à jour du SW sur la page de jeu :
//  • à l'ouverture, on demande au navigateur de vérifier une nouvelle version ;
//  • si un SW est "waiting"/"installed", on lui demande de s'activer (skipWaiting) ;
//  • quand le nouveau SW prend le contrôle (controllerchange), on recharge UNE
//    fois — uniquement s'il y avait déjà un contrôleur (vraie MAJ) et jamais en
//    pleine partie.
function registerSwUpdates() {
  if (_swUpdatesRegistered) return;
  if (typeof navigator === "undefined" || !navigator.serviceWorker) return;
  _swUpdatesRegistered = true;
  try {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (_swRefreshing) return;
      if (!_swHadControllerAtLoad) return;     // 1ʳᵉ prise de contrôle → pas de reload
      if (state.started) { diagLog("SW_RELOAD_DEFERRED", { reason: "game_in_progress" }); return; }
      _swRefreshing = true;
      diagLog("SW_CONTROLLER_CHANGE_RELOAD", {});
      try { window.location.reload(); } catch {}
    });
    navigator.serviceWorker.getRegistration?.().then(reg => {
      if (!reg) return;
      if (reg.waiting) reg.waiting.postMessage({ type: "SKIP_WAITING" });
      reg.addEventListener("updatefound", () => {
        const sw = reg.installing;
        if (!sw) return;
        sw.addEventListener("statechange", () => {
          if (sw.state === "installed" && navigator.serviceWorker.controller) {
            sw.postMessage({ type: "SKIP_WAITING" });
          }
        });
      });
      reg.update().catch(() => {});
    }).catch(() => {});
  } catch { /* ignore */ }
}

// Filet de sécurité : le code EN COURS est plus ancien que le cache présent
// (l'onglet tournait sur l'ancien JS au moment de la MAJ, aucun controllerchange
// n'arrivera). On force un reload, UNE SEULE FOIS PAR VERSION CIBLE (clé = jeu de
// caches trouvés) → pas de boucle même si le rechargement ne suffisait pas, et
// nouvelle tentative dès qu'une version encore plus récente apparaît.
function selfHealStaleCache(foundCaches) {
  try {
    const target = (foundCaches || []).join(",");
    const KEY = "swHealTarget";
    if (sessionStorage.getItem(KEY) === target) {
      diagLog("SW_HEAL_SKIPPED", { reason: "already_attempted", target });
      return;
    }
    if (state.started) {
      diagLog("SW_HEAL_SKIPPED", { reason: "game_in_progress", target });
      return;
    }
    sessionStorage.setItem(KEY, target);
    diagLog("SW_HEAL_START", { expected: BUILD_VERSION, target });
    const reload = () => { if (_swRefreshing) return; _swRefreshing = true; try { window.location.reload(); } catch {} };
    if (navigator.serviceWorker?.getRegistration) {
      navigator.serviceWorker.getRegistration().then(reg => {
        if (reg) {
          if (reg.waiting) reg.waiting.postMessage({ type: "SKIP_WAITING" });
          reg.update().then(reload).catch(reload);
        } else { reload(); }
      }).catch(reload);
    } else { reload(); }
  } catch { /* ignore */ }
}

const state = {
  dict: null,
  bag: { ...LETTER_BAG },
  board: emptyBoard(),
  rack: [],           // array of {letter, used:bool, id}
  // Partie pré-tirée
  prepared: null,     // { id, name, mode, withJoker, timePerMove, moves: [...] }
  preparedIdx: 0,     // index du prochain coup à jouer
  cursor: null,       // {row, col, dir:"H"|"V"} ou null
  pending: [],        // [{row, col, letter, rackId, isBlank}]
  jokerPending: false,// vrai si on attend la lettre à associer au ?
  topMove: null,      // {score, move, words}
  currentRackFresh: true,  // le tirage courant est-il un chevalet complet neuf ?
  currentKept: "",         // reliquat (lettres conservées) du tirage courant
  moveMaxPlaced: 0,        // max de jetons posés dans un mot VALIDE ce coup (scrabble ?)
  moveNo: 1,
  totalScore: 0,
  sumNeg: 0,
  // Chrono global
  started: false,
  chronoStart: null,
  chronoPenalty: 0,
  chronoFinal: null,
  // Chrono par coup
  moveStart: null,            // performance.now() au début du coup
  moveTimeLeft: 0,            // secondes restantes (si timePerMove > 0)
  // Surbrillance du dernier coup
  lastPlaced: [],             // [{row, col}] — nouvelles cases du top
  lastTopCells: [],           // [{row, col}] — toutes les cases du mot top (surbrillance dorée)
  // Historique pour feuille de route
  history: [],                // [{moveNo, rack, top, played, score, isTop, timeMs, status}]
  // Mode joker : nb de jokers "actifs" restants (2 au départ en mode joker)
  spareJokers: 0,
  // Meilleur essai sur le coup courant (réinitialisé à chaque coup)
  bestAttempt: null,          // { word, score }
  moveInvalidCount: 0,       // mots hors dico tentés sur le coup courant
  // Annotations sur la grille (mode entraînement)
  annotations: {},            // "r,c" → { tl, tr, bl, br, center, dot }
  arrowAnnotations: [],       // [{fromR, fromC, toR, toC}]
  annotTool: "",              // outil sélectionné dans la toolbar
  settings: loadSettings(),
};

// Préférences personnelles : 2 couches de persistance
//  1. localStorage (navigateur, survit aux mises à jour de l'app et du SW)
//  2. Supabase `players.settings` (source de vérité, restaurée à chaque login)
// Toute nouvelle préférence ajoutée plus tard prend sa valeur par défaut
// sans écraser les choix existants (Object.assign sur defaults).
function loadSettings() {
  const defaults = {
    rackPos: "bottom", sortRack: false, showCoords: true,
    timePerMove: 120, gameMode: "duplicate", withJoker: false,
    colorTheme: "classic",
    chronoType: "challenge",
    highlightTop: true,
    // Suivi en direct des classements intermédiaires (colonne de gauche, tournoi).
    showPace: true,
    // Axe « Mode de jeu » (entraînement) : orthogonal à la formule (gameMode).
    //   topping   : on enchaîne dès que le top est trouvé (comportement historique) ;
    //   duplicate : on attend la fin du chrono, puis le top est sélectionné ;
    //   editor    : on ne joue pas, on construit une partie (pose libre + supertop).
    playMode: "topping",
    autoDraw: true,      // duplicate : tirage automatique (sinon saisi à la main)
    autoTop: true,       // duplicate : sélection automatique du top en fin de chrono
    signalZeros: false,  // duplicate : prévenir quand le mot validé est faux (zéro)
  };
  try {
    const local = JSON.parse(localStorage.getItem("scrabbleSettings") || "{}");
    return Object.assign({}, defaults, local);
  } catch { return defaults; }
}
async function loadSettingsFromSupabase() {
  const pid = +(localStorage.getItem("currentPlayerId") || 0);
  if (!pid) return;
  if (!window._sb) await loadSupabaseClient();
  const { data, error } = await window._sb.from("players").select("settings").eq("id", pid).maybeSingle();
  if (error || !data?.settings) return;
  // Merge sans écraser les nouvelles clés introduites par une mise à jour de l'app
  // (les defaults de loadSettings ont déjà été appliqués).
  // Les paramètres de JEU (formule, joker, temps par coup) ne sont jamais repris du
  // serveur : d'anciens réglages les contiennent encore, et cette lecture arrive APRÈS
  // le chargement d'une partie de tournoi — elle remplaçait alors sa formule (ex. le
  // « 666 » repassait en formule classique, chrono croissant).
  // On ne reprend donc que les préférences personnelles (celles que saveSettingsToSupabase écrit).
  const PERSO = ["rackPos", "sortRack", "showCoords", "colorTheme", "chronoType", "highlightTop", "showPace"];
  for (const k of PERSO) if (k in data.settings) state.settings[k] = data.settings[k];
  saveSettings();              // miroir local
  applyRackPos();
  applyColorTheme();
  renderRack();
  renderBoard();
  renderGameTitle();
}
async function saveSettingsToSupabase() {
  const pid = +(localStorage.getItem("currentPlayerId") || 0);
  if (!pid) return;
  if (!window._sb) await loadSupabaseClient();
  // Persiste UNIQUEMENT les préférences personnelles (pas les params de jeu
  // qui peuvent être imposés par un tournoi : mode / joker / temps par coup).
  const persisted = {
    rackPos:    state.settings.rackPos,
    sortRack:   state.settings.sortRack,
    showCoords: state.settings.showCoords,
    colorTheme: state.settings.colorTheme,
    chronoType: state.settings.chronoType,
    highlightTop: state.settings.highlightTop,
    showPace:   state.settings.showPace,
  };
  await window._sb.from("players").update({ settings: persisted }).eq("id", pid);
}

function currentMode() {
  // TopSping : la formule (7 sur 8, 7 et 8…) change à chaque tour du tableau.
  if (state.topsping && state.settings.gameMode === "topsping") { setLetterValues(valuesFor("duplicate")); return tsModeCourant(); }
  const m = GAME_MODES[state.settings.gameMode] || GAME_MODES.duplicate;
  // « À l'anglaise » : garder la table de valeurs ACTIVE synchronisée sur le mode
  // (le scoring et l'affichage s'y réfèrent). Appelé partout avant scoring/rendu.
  setLetterValues(valuesFor(state.settings.gameMode));
  return m;
}
// Taille du tirage au coup courant (Gigogne : grandit ; sinon fixe).
function rackTargetNow() {
  const m = currentMode();
  return m.gigogne ? gigogneRackSize(state.moveNo) : (m.rackSize || 7);
}
// Nb max de lettres jouables au coup courant (Gigogne : toute la taille du tirage).
function maxPlayedNow() {
  const m = currentMode();
  return m.gigogne ? rackTargetNow() : m.maxPlayed;
}
function saveSettings() {
  localStorage.setItem("scrabbleSettings", JSON.stringify(state.settings));
}

// ============================================================
//  Helpers DOM
// ============================================================
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const bonusClass = (ch) => ({
  ".":"normal", "d":"dl", "t":"tl", "D":"dw", "T":"tw", "*":"center"
}[ch] || "normal");
const bonusLabel = (ch) => ({
  "d":"LD", "t":"LT", "D":"MD", "T":"MT",
}[ch] || "");

function tileHtml(letter, value, opts = {}) {
  const cls = ["tile"];
  if (opts.blank) cls.push("blank");
  if (opts.pending) cls.push("pending");
  if (opts.used) cls.push("used");
  if (opts.empty) cls.push("empty");
  if (opts.empty) return `<div class="${cls.join(" ")}"></div>`;
  return `<div class="${cls.join(" ")}">${letter || ""}<span class="val">${value ?? ""}</span></div>`;
}

// ============================================================
//  Rendu
// ============================================================
const ROW_LETTERS = "ABCDEFGHIJKLMNO";

// Mot valide posé ce coup : on retient le nombre de jetons (scrabble ?). En thème
// Halloween, un scrabble déclenche une nuée de chauves-souris.
function notePlaced(n) {
  if (n >= 7 && n > state.moveMaxPlaced && themeCouleur() === "halloween") nueeChauvesSouris();
  if (n >= 7 && n > state.moveMaxPlaced) ambianceNoel()?.scrabble();   // le traîneau traverse le ciel
  state.moveMaxPlaced = Math.max(state.moveMaxPlaced, n);
}
function nueeChauvesSouris() {
  const box = document.createElement("div");
  box.className = "nuee-chauves-souris";
  for (let i = 0; i < 60; i++) {
    const b = document.createElement("span");
    const taille = 30 + Math.random() * 90;
    Object.assign(b.style, {
      top: `${Math.random() * 100}%`, width: `${taille}px`, height: `${taille * .42}px`,
      animationDelay: `${Math.random() * 1.2}s`, animationDuration: `${1.4 + Math.random() * 1.2}s`,
    });
    b.style.setProperty("--montee", `${-120 - Math.random() * 260}px`);
    box.appendChild(b);
  }
  document.body.appendChild(box);
  sonHalloween.nuee();
  setTimeout(() => box.remove(), 3500);
}

// Voyelles : les consonnes doivent exister dans le sac. Sauf pour les anciennes
// parties pré-tirées (générées avec des consonnes illimitées), rejouées telles quelles.
function consonnesLimitees() {
  if (!currentMode().voyelles) return false;
  return !state.prepared || !!state.prepared.moves?.[0]?._consBag;
}

/** Voyelles : parmi des consonnes posées (lettres), combien manquent dans le sac ?
 *  Chaque manquante doit être couverte par un joker. */
function excedentConsonnes(lettres) {
  const dispo = consonnesDisponibles(state.board), n = {};
  for (const L of lettres) if (!VOWELS_NO_Y.has(L)) n[L] = (n[L] || 0) + 1;
  let total = 0;
  for (const L in n) total += Math.max(0, n[L] - (dispo[L] || 0));
  return total;
}
/** Voyelles : les consonnes épuisées sont remplacées par des jokers (0 point). On
 *  désigne d'abord les premières tuiles concernées ; bestJokerVariant déplace ensuite
 *  le joker à l'endroit le plus payant. Renvoie un message d'erreur ou null. */
function placeJokersVoyelles(move) {
  if (!currentMode().voyelles || !consonnesLimitees()) return null;
  const dispo = consonnesDisponibles(state.board);
  const dr = move.dir === "V" ? 1 : 0, dc = move.dir === "H" ? 1 : 0;
  const parLettre = {};
  for (let i = 0; i < move.word.length; i++) {
    if (state.board[move.row + i * dr][move.col + i * dc]) continue;     // déjà posée
    const L = move.word[i];
    if (VOWELS_NO_Y.has(L)) continue;
    (parLettre[L] ||= []).push(i);
  }
  const blanks = [];
  for (const L in parLettre) {
    const k = parLettre[L].length - (dispo[L] || 0);
    if (k > 0) blanks.push(...parLettre[L].slice(0, k));
  }
  if (blanks.length > jokersDisponibles(state.board)) {
    return blanks.length === 1 ? "Plus de joker pour remplacer la consonne manquante."
      : `Il manque ${blanks.length} consonnes au sac et il ne reste que ${jokersDisponibles(state.board)} joker(s).`;
  }
  move.blanks = [...new Set([...(move.blanks || []), ...blanks])].sort((a, b) => a - b);
  return null;
}

function renderBoard() {
  syncGeometrie();
  const div = $("#board");
  if (!enCube()) div.classList.remove("board-cube");
  // Sur mobile (< 700 px) on supprime les coords pour gagner de la place
  const isMobile = window.matchMedia && window.matchMedia("(max-width: 700px)").matches;
  const showCoords = state.settings.showCoords && !isMobile;
  document.body.classList.toggle("show-coords", showCoords);
  // Étiquette de score PROGRESSIF : petite pastille au coin supérieur droit de la
  // DERNIÈRE lettre du mot en cours. Comptée au fur et à mesure, même si le mot
  // n'est pas encore valide (on ignore les erreurs de dico). Ne masque pas le curseur.
  let badgeCell = null, badgeScore = null, badgeDir = "H";
  if (state.pending.length > 0) {
    const mv = buildMoveFromPending();
    if (mv) {
      // Voyelles : une consonne épuisée est un joker → score affiché à la meilleure place.
      if (placeJokersVoyelles(mv) === null && mv.blanks.length) {
        try { bestJokerVariant(state.board, mv, null, { bonuses: currentMode().bonuses, layout: state.boardLayout, raw: true }); } catch { /* affichage seulement */ }
      }
      const r0 = scoreMove(state.board, mv, null, { bonuses: currentMode().bonuses, jokerPays: currentMode().jokerPays, layout: state.boardLayout, raw: true });
      badgeScore = r0.score;
      badgeDir = mv.dir;
      const derniere = casesMot(mv).at(-1);
      if (derniere) badgeCell = { r: derniere[0], c: derniere[1] };
    }
  }
  // Joker payant : jokers posés sur une lettre absente du reliquat (mot qui sera refusé).
  const horsReliquat = jokersHorsReliquat();
  const cube = enCube(), dep = caseDepart();
  const topCles = cube ? new Set((state.settings.highlightTop !== false ? (state.lastTopCells || []) : []).map(t => `${t.row ?? t.r ?? t[0]},${t.col ?? t.c ?? t[1]}`)) : null;
  const caseHtml = (r, c) => {
      let bonus = (state.boardLayout || geometrie().layout || BOARD_BONUSES)[r][c];
      // Centre : en grille random, on garde la couleur de la case tirée + une étoile
      // de départ (classe "start") ; sinon case centre classique (mot ×2 + étoile).
      let cls;
      if (r === dep.row && c === dep.col) cls = state.boardLayout ? [bonusClass(bonus), "start"] : ["center"];
      else cls = [bonusClass(bonus)];
      const tile = cellTile(r, c);
      if (tile) cls.push("has-tile");
      // Grille cœur : cases vides en noir (seules les cases bonus dessinent les cœurs).
      else if (bonus === "." && currentMode().fixedBoard && GRILLE_COEUR_FOND[r][c] === "x") cls.push("case-noire");
      const isCursor = state.cursor && state.cursor.row === r && state.cursor.col === c;
      if (isCursor) cls.push("cursor", state.cursor.dir === "H" ? "dir-h" : "dir-v");
      // Cube : le cadre du top (comme le cadre unique de Topissimo) est tracé case par case,
      // un trait sur chaque côté de la case qui ne touche pas une autre case du mot.
      let cadreTop = "";
      if (cube && topCles.has(`${r},${c}`)) {
        const g = geometrie(), bord = (dr, dc) => { const v = g.pas(r, c, dr, dc); return !v || !topCles.has(`${v[0]},${v[1]}`); };
        cadreTop = `<span class="cadre-top${bord(-1, 0) ? " ct-h" : ""}${bord(1, 0) ? " ct-b" : ""}${bord(0, -1) ? " ct-g" : ""}${bord(0, 1) ? " ct-d" : ""}" aria-hidden="true"></span>`;
      }
      // Pâques : cases déjà parcourues par les mots du joueur, et œufs trouvés.
      const visitee = !review.active && state.visitees?.has(`${r},${c}`);
      const oeuf = !visitee ? "" : state.oeufsTrouves.has(`${r},${c}`)
        ? `<span class="oeuf-trouve" aria-label="œuf trouvé">🥚</span>` : `<span class="trace" aria-hidden="true"></span>`;
      const isInvalidCell = state.invalidCells && state.invalidCells.some(p => p.r === r && p.c === c);
      let tileHtmlStr = "";
      if (tile) {
        const tcls = ["tile"];
        if (tile.isBlank) tcls.push("blank");
        if (tile.pending) tcls.push("pending");
        if (tile.invalid || isInvalidCell) tcls.push("invalid");
        if (tile.pending && horsReliquat.has(`${r},${c}`)) tcls.push("joker-hors-reliquat");
        // Lettre cachée : jeton retourné → on masque lettre + valeur (mais il reste
        // posé). En REVUE, on révèle tout (plus utile pour apprendre).
        const hidden = !tile.pending && !review.active && state.hiddenCells && state.hiddenCells.has(`${r},${c}`);
        const tval = tile.isBlank ? "" : letterValue(tile.letter);
        // Les tuiles "pending" sont draggables (pour les déplacer)
        const dragAttr = tile.pending ? `draggable="true" data-pending-r="${r}" data-pending-c="${c}"` : "";
        tileHtmlStr = hidden
          ? `<div class="tile hidden-letter"></div>`
          : `<div class="${tcls.join(" ")}" ${dragAttr}>${tile.letter}<span class="val">${tval ?? ""}</span></div>`;
      }
      // Badge de score progressif : dans la case calculée (après le mot).
      let badge = "";
      if (badgeCell && badgeCell.r === r && badgeCell.c === c && badgeScore != null) {
        badge = `<span class="score-badge${badgeDir === "V" ? " badge-v" : ""}">${badgeScore}</span>`;
        cls.push("has-badge");   // remonte la case au-dessus du curseur voisin
      }
      const annot = renderAnnotations(r, c);
      return `<td class="${cls.join(" ")}" data-r="${r}" data-c="${c}">${tileHtmlStr}${badge}${annot}${oeuf}${cadreTop}</td>`;
  };
  if (cube) { renderBoardCube(div, caseHtml); return; }
  let html = "<table>";
  if (showCoords) {
    html += `<tr><td class="coord corner"></td>`;
    for (let c = 0; c < BOARD_SIZE; c++) html += `<td class="coord">${c + 1}</td>`;
    html += `<td class="coord corner"></td></tr>`;
  }
  for (let r = 0; r < BOARD_SIZE; r++) {
    html += "<tr>";
    if (showCoords) html += `<td class="coord">${ROW_LETTERS[r]}</td>`;
    for (let c = 0; c < BOARD_SIZE; c++) html += caseHtml(r, c);
    if (showCoords) html += `<td class="coord">${ROW_LETTERS[r]}</td>`;
    html += "</tr>";
  }
  if (showCoords) {
    html += `<tr><td class="coord corner"></td>`;
    for (let c = 0; c < BOARD_SIZE; c++) html += `<td class="coord">${c + 1}</td>`;
    html += `<td class="coord corner"></td></tr>`;
  }
  html += "</table>";
  div.innerHTML = html;
  invasion.rattache();
  brancheCases(div);
  renderTopFrame();
  if (ambianceNoel()) div.insertAdjacentHTML("beforeend", `<i class="givre" aria-hidden="true"></i>`);
  if (cadeauEmballe()) emballePlateau(div);
}

// ===== Thème Noël : le plateau est un cadeau à ouvrir au début de chaque partie =====
// Papier cadeau, deux rubans croisés, un nœud et une étiquette ; « Démarrer la partie » (ou un
// clic sur le cadeau) fait sauter le nœud, glisser les rubans, tomber le papier… et la partie
// commence. Sur la grille cube, le papier enveloppe les six faces.
let cadeauOuvert = false, cadeauAnime = false;
/** Module de l'ambiance de Noël active : noel.js, nohell.js (version metal) ou aucun. */
const ambianceNoel = () => ({ noel, nohell })[themeCouleur()] || null;
function cadeauEmballe() {
  return !!ambianceNoel() && !cadeauOuvert && !state.started && !review.active && state.chronoFinal == null && !state.isPuzzle;
}
const NOEUD_SVG = `<div class="noeud"><svg viewBox="0 0 200 120" aria-hidden="true">
    <defs><linearGradient id="orNoeud" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe9a8"/><stop offset=".5" stop-color="#e8c35a"/><stop offset="1" stop-color="#b8892a"/></linearGradient></defs>
    <path d="M96 70 L60 118 L74 118 L84 104 L92 118 Z M104 70 L140 118 L126 118 L116 104 L108 118 Z" fill="#c99a3a"/>
    <path d="M98 64 C70 20 18 18 22 52 C26 84 76 78 98 64 Z" fill="url(#orNoeud)" stroke="#a87a22" stroke-width="2"/>
    <path d="M102 64 C130 20 182 18 178 52 C174 84 124 78 102 64 Z" fill="url(#orNoeud)" stroke="#a87a22" stroke-width="2"/>
    <path d="M92 60 C70 40 44 36 40 52 M108 60 C130 40 156 36 160 52" stroke="#fff3c9" stroke-width="3" fill="none" opacity=".7"/>
    <ellipse cx="100" cy="64" rx="13" ry="15" fill="url(#orNoeud)" stroke="#a87a22" stroke-width="2"/>
  </svg></div>`;
const etiquette = () => themeCouleur() === "nohell"
  ? `<div class="etiquette">No! Hell!<small>Ouvre si tu l'oses</small></div>`
  : `<div class="etiquette">Joyeux Noël !<small>Ouvre-moi</small></div>`;
function emballePlateau(div) {
  const ouvre = e => { e.stopPropagation(); $("#btnStart")?.click(); };
  if (enCube()) {
    const cube = div.querySelector("#cube3d");
    if (!cube) return;
    const V = new Set(["F", "U", "B", "D"]), H = new Set(["F", "R", "B", "L"]);
    cube.insertAdjacentHTML("beforeend", ["F", "R", "B", "L", "U", "D"].map(f => `<div class="papier ${f}">${V.has(f) ? `<i class="ruban rv"></i>` : ""}${H.has(f) ? `<i class="ruban rh"></i>` : ""}${f === "F" ? etiquette() : ""}</div>`).join("") + NOEUD_SVG);
    cube.classList.add("emballe");
    div.querySelector(".cube-zone")?.classList.add("emballe");
    cube.onclick = ouvre;
    if (cadeauAnime) cube.classList.add("deballe");
  } else {
    div.insertAdjacentHTML("beforeend", `<div class="cadeau-plat${cadeauAnime ? " deballe" : ""}"><div class="papier"><i class="ruban rv"></i><i class="ruban rh"></i>${etiquette()}</div>${NOEUD_SVG}</div>`);
    div.querySelector(".cadeau-plat").onclick = ouvre;
  }
}
async function ouvreCadeau() {
  if (cadeauAnime) return;
  cadeauAnime = true;
  ambianceNoel()?.ouverture();
  renderBoard();   // relance le rendu avec la classe « deballe » (animations CSS)
  etincellesCadeau();
  await new Promise(r => setTimeout(r, 2100));
  cadeauAnime = false; cadeauOuvert = true;
  renderBoard();
}
/** Tournoi de Noël (grille cube) : à l'ouverture, le joueur choisit son ambiance, Noël ou
 *  No! Hell! (la version metal). Choix mémorisé ; on en change dans ⚙️ (Couleurs). */
const CLE_AMBIANCE = "topissimo:ambiance-noel";
async function proposeAmbianceNoel() {
  // tournoi de Noël : pour tous ; ailleurs (grille cube à l'entraînement) : stof seulement
  if (!tournoiNoel && !document.querySelector('#optColorTheme option[value="nohell"]')) return;
  let deja = null; try { deja = localStorage.getItem(CLE_AMBIANCE); } catch {}
  if (deja) return;
  const choix = await new Promise(ok => {
    const fond = document.createElement("div");
    fond.className = "regles-fond choix-ambiance";
    fond.innerHTML = `<div class="regles-boite" role="dialog" aria-modal="true" aria-labelledby="choixAmbTitre">
        <div class="regles-sur">Tournoi de Noël</div>
        <h2 id="choixAmbTitre">Choisis ton ambiance</h2>
        <div class="amb-cartes">
          <button type="button" class="amb-carte amb-noel" data-amb="noel"><span class="amb-ico">🎄</span><b>Noël</b>
            <small>Neige, chants de Noël, feu de cheminée, et le traîneau du père Noël à chaque scrabble.</small></button>
          <button type="button" class="amb-carte amb-nohell" data-amb="nohell"><span class="amb-ico">🤘</span><b>No! Hell!</b>
            <small>Noël version metal : guitares saturées, braises, et le père Noël en blouson clouté.</small></button>
        </div>
        <p class="regles-pied">${PUBLIC_NOEL ? "Tu pourras en changer à tout moment avec le bouton 🤘 / 🎄." : "Tu pourras en changer dans ⚙️ (Couleurs)."}</p>
      </div>`;
    fond.querySelectorAll(".amb-carte").forEach(b => b.onclick = () => { fond.remove(); ok(b.dataset.amb); });
    document.body.appendChild(fond);
    fond.querySelector(".amb-carte").focus();
  });
  try { localStorage.setItem(CLE_AMBIANCE, choix); } catch {}
  state.settings.colorTheme = choix;
  saveSettings(); saveSettingsToSupabase().catch(() => {});
  applyColorTheme();
}
// ---- No! Hell! : grille noire ou claire -------------------------------------------------
// Au premier lancement en No! Hell!, on propose la grille noire (recommandée si l'ordinateur est
// en mode sombre). Le choix est gardé dans le navigateur ; le bouton 🌑/☀️ (en bas à droite) le change.
const CLE_GRILLE = "topissimo:grille-sombre";
const ordiSombre = () => matchMedia("(prefers-color-scheme: dark)").matches;
function choixGrille() { try { const v = localStorage.getItem(CLE_GRILLE); return v === "1" ? true : v === "0" ? false : null; } catch { return null; } }
let boutonGrille = null;
function majGrilleSombre() {
  const nh = themeCouleur() === "nohell", sombre = choixGrille() ?? ordiSombre();
  document.body.classList.toggle("grille-sombre", nh && sombre);
  if (nh && !boutonGrille) {
    boutonGrille = document.createElement("button"); boutonGrille.type = "button"; boutonGrille.className = "noel-son nh-son nh-grille";
    boutonGrille.onclick = e => { e.stopPropagation(); try { localStorage.setItem(CLE_GRILLE, document.body.classList.contains("grille-sombre") ? "0" : "1"); } catch {} majGrilleSombre(); };
    document.body.appendChild(boutonGrille);
  }
  if (boutonGrille) {
    boutonGrille.hidden = !nh;
    boutonGrille.textContent = nh && sombre ? "☀️" : "🌑";
    boutonGrille.title = nh && sombre ? "Passer à la grille claire" : "Passer à la grille noire";
  }
}
/** Tournoi de Noël : bouton 🤘 / 🎄 pour passer d'une ambiance à l'autre, même en cours de partie. */
let boutonAmbiance = null;
function majBoutonAmbiance() {
  if (tournoiNoel && !boutonAmbiance) {
    boutonAmbiance = document.createElement("button"); boutonAmbiance.type = "button"; boutonAmbiance.className = "noel-son bascule-ambiance";
    boutonAmbiance.onclick = e => {
      e.stopPropagation();
      try { localStorage.setItem(CLE_AMBIANCE, themeCouleur() === "nohell" ? "noel" : "nohell"); } catch {}
      applyColorTheme();
      boutonAmbiance.blur();   // le clavier revient au jeu
    };
    document.body.appendChild(boutonAmbiance);
  }
  if (!boutonAmbiance) return;
  const nh = themeCouleur() === "nohell";
  boutonAmbiance.hidden = !tournoiNoel;
  boutonAmbiance.textContent = nh ? "🎄" : "🤘";
  boutonAmbiance.title = nh ? "Passer à l'ambiance Noël" : "Passer à l'ambiance No! Hell!";
  boutonAmbiance.setAttribute("aria-label", boutonAmbiance.title);
}
/** Boutons ronds de l'ambiance (son, lecteur Spotify, grille) : rangés sur une ligne de la colonne
 *  de droite, au-dessus du lecteur, au lieu de flotter sur le chevalet (téléphone) ou les personnages. */
function rangeBoutonsSon() {
  const col = document.querySelector(".right-col");
  if (!col) return;
  let ligne = document.querySelector(".sons-ligne");
  if (!ligne) { ligne = document.createElement("div"); ligne.className = "sons-ligne"; }
  const titre = document.querySelector(".title-row");
  if (matchMedia("(max-width: 700px)").matches && titre) titre.append(ligne);   // téléphone : petits, dans la barre de titre
  else { const lecteur = col.querySelector(".spotify-lecteur"); if (lecteur) col.insertBefore(ligne, lecteur); else col.append(ligne); }
  document.querySelectorAll("body > .noel-son").forEach(b => ligne.append(b));
}
async function proposeGrilleSombre() {
  if (themeCouleur() !== "nohell" || choixGrille() !== null) return;
  const sombre = ordiSombre();
  const choix = await new Promise(ok => {
    const fond = document.createElement("div");
    fond.className = "regles-fond choix-ambiance";
    const carte = (val, ico, titre, txt) => `<button type="button" class="amb-carte ${val ? "amb-nohell" : "amb-clair"}" data-v="${val ? 1 : 0}"><span class="amb-ico">${ico}</span><b>${titre}</b>
        <small>${txt}${val === sombre ? "<br><em>Conseillé : ton ordinateur est en mode " + (sombre ? "sombre" : "clair") + ".</em>" : ""}</small></button>`;
    fond.innerHTML = `<div class="regles-boite" role="dialog" aria-modal="true" aria-labelledby="choixGrilleTitre">
        <div class="regles-sur">No! Hell!</div>
        <h2 id="choixGrilleTitre">Grille noire ou claire ?</h2>
        <div class="amb-cartes">${carte(true, "🌑", "Grille noire", "Cases sombres, plus reposant dans le noir.")}${carte(false, "☀️", "Grille claire", "Les couleurs habituelles de la grille.")}</div>
        <p class="regles-pied">Tu pourras en changer à tout moment avec le bouton 🌑 / ☀️ en bas à droite.</p>
      </div>`;
    fond.querySelectorAll(".amb-carte").forEach(b => b.onclick = () => { fond.remove(); ok(b.dataset.v); });
    document.body.appendChild(fond);
    fond.querySelector(`.amb-carte[data-v="${sombre ? 1 : 0}"]`).focus();
  });
  try { localStorage.setItem(CLE_GRILLE, choix); } catch {}
  majGrilleSombre();
}
/** Pluie d'étoiles dorées qui jaillit autour du plateau quand le papier tombe. */
function etincellesCadeau() {
  const zone = $("#board"), r = zone.getBoundingClientRect();
  for (let i = 0; i < 46; i++) {
    const e = document.createElement("span");
    e.className = "etincelle"; e.textContent = ["✦", "✧", "★", "❄"][i % 4];
    const a = Math.random() * Math.PI * 2, d = r.width * (.3 + Math.random() * .45);
    e.style.left = r.left + r.width / 2 + "px"; e.style.top = r.top + r.height / 2 + "px";
    e.style.setProperty("--dx", `${Math.cos(a) * d}px`); e.style.setProperty("--dy", `${Math.sin(a) * d}px`);
    e.style.animationDelay = `${1.05 + Math.random() * .35}s`;
    e.style.color = ["#ffe08a", "#fff", "#ffd23f", "#ff8ad8", "#9fe7ff"][i % 5];
    e.style.fontSize = `${12 + Math.random() * 16}px`;
    document.body.appendChild(e);
    setTimeout(() => e.remove(), 3600);
  }
}

/** Grille cube : les six faces (tables de cases) sur le cube 3D ; la vue suit le curseur. */
function renderBoardCube(div, caseHtml) {
  div.classList.add("board-cube");
  cubeVue.surRendu(renderBoard);
  window.__cube = { etat: () => state, rendu: renderBoard, vue: cubeVue.vue };   // pour les tests automatiques
  cubeVue.dessine(div, f => {
    let h = "<table>";
    for (let r = 0; r < 15; r++) { h += "<tr>"; for (let c = 0; c < 15; c++) { const [R, C] = versPatron(f, r, c); h += caseHtml(R, C); } h += "</tr>"; }
    return h + "</table>";
  });
  brancheCases(div);
  const c3 = div.querySelector("#cube3d");
  if (c3) { c3.onclick = null; c3.classList.remove("emballe", "deballe"); div.querySelector(".cube-zone")?.classList.remove("emballe"); }
  if (ambianceNoel()) div.querySelector(".cube-zone")?.classList.add("givree");
  if (cadeauEmballe()) emballePlateau(div);
  // La vue suit la saisie : quand le curseur (ou une lettre en cours) arrive sur une face cachée,
  // on tourne. Seulement quand il BOUGE (sinon la vue reviendrait sans cesse vers lui).
  const cle = state.cursor ? `${state.cursor.row},${state.cursor.col},${state.pending.length}` : "";
  if (cle !== cubeSuivi && !cubeVue.vue().anim) {
    cubeSuivi = cle;
    const faces = [state.cursor && versFace(state.cursor.row, state.cursor.col)?.[0], ...state.pending.map(p => versFace(p.row, p.col)?.[0])].filter(Boolean);
    if (faces.length && !cubeVue.visibles().includes(faces[0])) cubeVue.voir(faces);
  }
}
let cubeSuivi = "";
/** Cube : tourne pour montrer des cases (le top joué…). Mot sur une seule face : elle est mise bien de
 *  face, même si on la voyait déjà de biais depuis une arête ; mot sur deux faces : vue sur l'arête.
 *  Le curseur actuel est tenu pour « vu » (sans lettres en cours : elles sont retirées avec le top),
 *  sinon le cube repartirait vers lui au rendu suivant. */
function montreSurCube(cases) {
  cubeSuivi = state.cursor ? `${state.cursor.row},${state.cursor.col},0` : "";
  const faces = cases.map(([r, c]) => versFace(r, c)?.[0]);
  // la face qui porte le plus de lettres du mot d'abord
  const n = f => faces.filter(x => x === f).length;
  const uniques = [...new Set(faces)].sort((a, b) => n(b) - n(a));
  cubeVue.voir(uniques, uniques.length === 1);
}

/** Cube, une fois le top posé : le curseur est ramené sur la face montrée (celle du top), sur une case
 *  libre — la suivante du mot si possible, sinon la plus proche. Déjà sur cette face : il ne bouge pas. */
function curseurSurFaceDuTop(cases) {
  if (!state.cursor || !cases.length) return;
  const face = (r, c) => versFace(r, c)?.[0], faces = cases.map(([r, c]) => face(r, c));
  const bonne = c => faces.includes(face(c.row, c.col)) && !isOccupied(c.row, c.col);
  if (!bonne(state.cursor)) {
    const dir = state.cursor.dir, essais = [];
    if (isOccupied(state.cursor.row, state.cursor.col)) { advanceCursor(); essais.push(state.cursor); }
    // la face qui porte le plus de lettres du mot, à partir de sa dernière lettre sur cette face
    const n = f => faces.filter(x => x === f).length, f = faces.slice().sort((a, b) => n(b) - n(a))[0];
    const [r0, c0] = cases[faces.lastIndexOf(f)], [, i0, j0] = versFace(r0, c0);
    const h = cases.length > 1 && versFace(...cases[faces.indexOf(f)])[1] === i0;   // mot horizontal sur cette face
    const libres = [];
    for (let i = 0; i < 15; i++) for (let j = 0; j < 15; j++) {
      const [row, col] = versPatron(f, i, j), suite = h ? i === i0 && j > j0 : j === j0 && i > i0;
      if (!isOccupied(row, col)) libres.push({ row, col, d: Math.abs(i - i0) + Math.abs(j - j0) - (suite ? .5 : 0) });
    }
    libres.sort((a, b) => a.d - b.d);
    if (libres.length) essais.push({ row: libres[0].row, col: libres[0].col, dir });
    const choix = essais.find(bonne);
    if (choix) state.cursor = { row: choix.row, col: choix.col, dir };
  }
  cubeSuivi = `${state.cursor.row},${state.cursor.col},0`;   // la vue est déjà la bonne
}

/** Gestionnaires des cases (clic, glisser-déposer, toucher…), grille classique comme cube. */
function brancheCases(div) {
  div.querySelectorAll("td[data-r]").forEach(td => {
    const r = +td.dataset.r, c = +td.dataset.c;
    td.onclick = () => handleBoardClick(r, c);
    td.addEventListener("contextmenu", (e) => { e.preventDefault(); handleBoardRightClick(r, c); });
    td.addEventListener("dragover", onCellDragOver);
    td.addEventListener("dragleave", onCellDragLeave);
    td.addEventListener("drop", onCellDrop);
    td.addEventListener("mousedown", (e) => onCellMouseDown(e, r, c));
    td.addEventListener("mouseup",   (e) => onCellMouseUp(e, r, c));
    td.addEventListener("touchstart", (e) => onCellTouchStart(e, r, c), { passive: true });
    td.addEventListener("touchend",   (e) => onCellTouchEnd(e, r, c));
    td.addEventListener("touchcancel",() => { _swipeStart = null; });
  });
  // Tuiles "pending" sur le plateau : draggables pour déplacement
  div.querySelectorAll(".tile[data-pending-r]").forEach(el => {
    el.addEventListener("dragstart", onPendingTileDragStart);
    el.addEventListener("dragend", onDragEnd);
  });
}

// Cadre de mise en évidence du mot top : un SEUL rectangle posé en superposition
// par-dessus tout le plateau (z-index élevé) → il passe AU-DESSUS des flèches des
// cases multiplicatrices, contrairement à des bordures de cellules. Recalculé à
// chaque rendu à partir des cases du mot (persiste jusqu'au clic sur la grille).
function renderTopFrame() {
  const board = $("#board");
  if (!board || enCube()) return;   // cube : contour du top case par case (classe top-mot)
  let frame = board.querySelector(".top-frame");
  const tw = (state.settings.highlightTop !== false) ? (state.lastTopCells || []) : [];
  if (!tw.length) { if (frame) frame.remove(); return; }
  const first = board.querySelector(`td[data-r="${tw[0].row}"][data-c="${tw[0].col}"]`);
  const last  = board.querySelector(`td[data-r="${tw[tw.length - 1].row}"][data-c="${tw[tw.length - 1].col}"]`);
  if (!first || !last) { if (frame) frame.remove(); return; }
  const br = board.getBoundingClientRect();
  const a = first.getBoundingClientRect(), b = last.getBoundingClientRect();
  const left   = Math.min(a.left, b.left)   - br.left;
  const top    = Math.min(a.top, b.top)     - br.top;
  const right  = Math.max(a.right, b.right) - br.left;
  const bottom = Math.max(a.bottom, b.bottom) - br.top;
  if (!frame) { frame = document.createElement("div"); frame.className = "top-frame"; board.appendChild(frame); }
  // On déborde légèrement (2 px) pour que le cadre entoure bien les jetons.
  frame.style.left   = (left - 2) + "px";
  frame.style.top    = (top - 2) + "px";
  frame.style.width  = (right - left + 4) + "px";
  frame.style.height = (bottom - top + 4) + "px";
}

// Renvoie la tuile à afficher en (r,c) : prioritaire pending, sinon plateau
function cellTile(r, c) {
  const pending = state.pending.find(p => p.row === r && p.col === c);
  if (pending) {
    return { letter: pending.letter, isBlank: pending.isBlank, pending: true, invalid: !!pending.invalid };
  }
  return state.board[r][c];
}

// Mode Voyelles sur écran tactile : clavier de consonnes sous le chevalet (sur téléphone
// ou tablette, pas de clavier physique pour taper les consonnes libres). Un appui pose la
// consonne à la case du curseur, comme une frappe au clavier.
function renderClavierConsonnes() {
  const cl = $("#clavierConsonnes");
  if (!cl) return;
  const choix = !!currentMode().lettreChoix;   // Tirage complétif : clavier des lettres restant au sac
  const visible = (!!currentMode().voyelles || choix) && state.started && state.chronoFinal == null && !review.active && ecranMobile();
  cl.hidden = !visible;
  document.body.classList.toggle("avec-clavier", visible);   // mobile : chevalet plus bas pour faire de la place
  if (!visible) return;
  const type = choix ? "choix" : "voyelles";
  if (cl.dataset.type !== type) { cl.innerHTML = ""; cl.dataset.type = type; }
  if (choix) {
    // Une touche par lettre encore au sac (sans les quantités) : elle passe par le dé.
    // Une lettre épuisée disparaît ; clavier estompé une fois le dé utilisé.
    if (!cl.childElementCount) {
      cl.innerHTML = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map(L => `<button type="button" class="touche-consonne" data-l="${L}">${L}</button>`).join("");
      cl.addEventListener("click", e => {
        const b = e.target.closest(".touche-consonne");
        if (!b || b.disabled || cl.dataset.type !== "choix") return;
        if (!state.cursor) { flashFeedback("error", "Pas de curseur", "Touche d'abord une case du plateau."); return; }
        state.choixPending = true;
        placeLetter(b.dataset.l);
      });
    }
    const dispo = new Set(choixLettres() || []);
    for (const b of cl.children) b.hidden = !dispo.has(b.dataset.l);
    cl.classList.toggle("de-utilise", !state.rack.some(t => t.letter === "!" && !t.used));
    return;
  }
  if (!cl.childElementCount) {
    cl.innerHTML = CONSONANTS_FR.map(L => `<button type="button" class="touche-consonne" data-l="${L}">${L}</button>`).join("");
    cl.addEventListener("click", e => {
      const b = e.target.closest(".touche-consonne");
      if (b && !b.disabled && cl.dataset.type === "voyelles") placeLetter(b.dataset.l);
    });
  }
  // Consonne épuisée (plus d'exemplaire dans le sac ni de joker pour la remplacer) : retirée
  // du clavier (un grisé se voit mal sur le fond sombre des touches).
  const limite = consonnesLimitees(), dispo = limite ? consonnesDisponibles(state.board) : null;
  const jokers = limite ? jokersDisponibles(state.board) : 0;
  for (const b of cl.children) b.hidden = limite && !(dispo[b.dataset.l] > 0) && jokers === 0;
}

function renderRack() {
  renderClavierConsonnes();
  if (currentMode().voyelles && state.started) renderBag();   // consonnes posées : le sac suit la saisie
  const div = $("#rack");
  // Taille du chevalet pour le calibrage des jetons sur mobile : on prend la
  // taille MAX du mode (7/8/9), constante toute la partie, et JAMAIS le nombre
  // courant de lettres → les jetons gardent la même taille même s'il n'en reste
  // que 2 ou 3 en fin de partie (sinon ils deviendraient énormes).
  // Gigogne : le tirage grandit → on calibre sur la taille MAX (maxPlayed) pour que
  // les jetons ne deviennent pas énormes quand il n'y en a que 2-3.
  const rackSize = currentMode().gigogne ? (currentMode().maxPlayed || 15) : currentMode().rackSize;
  document.documentElement.style.setProperty("--rack-size", String(rackSize));
  if (state.rack.length === 0 && !state.started) {
    const size = rackTargetNow();
    div.innerHTML = Array.from({ length: size }, () => `<div class="tile empty"></div>`).join("");
    return;
  }
  let tiles = [...state.rack];
  // _tempUnsorted : override transitoire (F1 / drag-reorder) qui ignore le tri pour ce render
  if (state.settings.sortRack && !state._tempUnsorted) {
    tiles.sort((a, b) => {
      if (a.letter === "!" && b.letter !== "!") return 1;   // dé du tirage complétif en dernier
      if (b.letter === "!" && a.letter !== "!") return -1;
      if (a.letter === "?" && b.letter !== "?") return 1;
      if (b.letter === "?" && a.letter !== "?") return -1;
      return a.letter.localeCompare(b.letter);
    });
  }
  // Mémoriser l'ordre AFFICHÉ (ids) → sert au réordonnancement directionnel.
  _rackOrder = tiles.map(t => t.id);
  // Génère les tuiles draggables
  div.innerHTML = tiles.map(t => {
    const blank = t.letter === "?";
    const val = blank ? "" : letterValue(t.letter);
    const cls = ["tile"];
    if (t.used) cls.push("used");
    if (blank) cls.push("blank");
    const draggable = t.used ? "" : `draggable="true" data-rack-id="${t.id}"`;
    // Tirage complétif : le dé à 20 faces (on choisit la lettre en la tapant, ou en touchant le dé).
    if (t.letter === "!") return `<div class="tile de-choix${t.used ? " used" : ""}" ${draggable} title="Tirage complétif : tape une lettre absente de ton tirage, ou touche le dé">${icosaedre({ taille: 64, id: `de${t.id}`, serre: true })}</div>`;
    return `<div class="${cls.join(" ")}" ${draggable}>${t.letter || ""}<span class="val">${val ?? ""}</span></div>`;
  }).join("");
  // Bind handlers DnD + tap (mobile-friendly : tap = place la lettre au curseur,
  // tap sur joker = ouvre le sélecteur A-Z).
  div.querySelectorAll(".tile[data-rack-id]").forEach(el => {
    el.addEventListener("dragstart", onRackTileDragStart);
    el.addEventListener("dragend", onDragEnd);
    el.addEventListener("dragover", onRackTileDragOver);
    el.addEventListener("drop", onRackTileDrop);
    el.addEventListener("click", onRackTileTap);
    el.addEventListener("touchstart", onRackTileTouchStart, { passive: false });
  });
}

// Pose la tuile de chevalet d'id donné au curseur courant (joker → sélecteur).
// Appelé soit par le click natif (desktop), soit directement au touchend (mobile).
function tapRackTile(id) {
  if (review.active) return;
  const t = state.rack.find(x => x.id === id);
  if (!t || t.used) return;
  if (!state.cursor) {
    flashFeedback("error", "Pas de curseur", "Touche d'abord une case du plateau.");
    return;
  }
  if (t.letter === "?") {
    openJokerPicker();
  } else if (t.letter === "!") {
    openJokerPicker("choix");
  } else {
    // On passe l'ID de la tuile cliquée pour que ce soit CETTE tuile-là qui
    // disparaisse du chevalet (pas la première de la même lettre).
    placeLetter(t.letter, t.id);
  }
}
function onRackTileTap(e) {
  tapRackTile(+e.currentTarget.dataset.rackId);
}

// --- Sélecteur de lettre pour joker (mobile + desktop) ---
function openJokerPicker(type = "joker") {
  const choix = type === "choix";   // Tirage complétif : seulement les lettres restant au sac
  let modal = document.getElementById("jokerPicker");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "jokerPicker";
    modal.className = "modal";
    modal.innerHTML = `
      <div class="backdrop" onclick="closeJokerPicker()"></div>
      <div class="content" style="max-width:340px">
        <button class="close" onclick="closeJokerPicker()">×</button>
        <h2 style="margin-top:0;font-size:1.1rem">Joker : choisir la lettre</h2>
        <div id="jokerPickerGrid" class="joker-picker-grid"></div>
      </div>`;
    document.body.appendChild(modal);
  }
  const grid = modal.querySelector("#jokerPickerGrid");
  modal.querySelector("h2").textContent = choix ? "Tirage complétif : choisis ta lettre" : "Joker : choisir la lettre";
  const dispo = choix ? new Set(choixLettres() || []) : null;
  grid.innerHTML = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map(L =>
    `<button class="joker-pick" data-letter="${L}"${dispo && !dispo.has(L) ? " disabled" : ""}>${L}</button>`).join("");
  grid.querySelectorAll(".joker-pick").forEach(b => {
    b.onclick = () => {
      const L = b.dataset.letter;
      closeJokerPicker();
      if (choix) state.choixPending = true; else state.jokerPending = true;
      placeLetter(L);
    };
  });
  modal.hidden = false;
}
window.closeJokerPicker = () => {
  const m = document.getElementById("jokerPicker");
  if (m) m.hidden = true;
};

// ===== Drag & Drop : chevalet + tuiles posées =====
let _dragRackId = null;
let _dragPendingFrom = null;     // { row, col } pour déplacement d'une tuile pending
let _rackOrder = [];             // ordre AFFICHÉ des tuiles (ids) — pour le réordonnancement
let _touchDrag = null;           // état du glisser tactile (mobile)

// Réordonne le chevalet en déplaçant la tuile `dragId` PAR RAPPORT à `targetId`,
// sans remélanger le reste. Direction : si on déplace vers la DROITE, la tuile
// se place à DROITE de la cible ; vers la GAUCHE, à GAUCHE. Pas besoin de viser
// l'interstice exact : lâcher au-dessus d'une lettre suffit.
function reorderRack(dragId, targetId) {
  if (dragId === targetId) return;
  const order = (_rackOrder && _rackOrder.length) ? _rackOrder.slice() : state.rack.map(t => t.id);
  const fromI = order.indexOf(dragId);
  const toI = order.indexOf(targetId);
  if (fromI < 0 || toI < 0 || fromI === toI) return;
  const movingRight = fromI < toI;
  order.splice(fromI, 1);
  let insertAt = order.indexOf(targetId);
  if (movingRight) insertAt += 1;          // à droite de la cible ; sinon à gauche
  order.splice(insertAt, 0, dragId);
  state.rack = order.map(id => state.rack.find(t => t.id === id)).filter(Boolean);
  state._tempUnsorted = true;              // fige cet ordre manuel (pas de re-tri)
  renderRack();
}

// Pose une lettre du chevalet (rackId) sur la case (r,c). Factorisé pour être
// réutilisé par le drag HTML5 (desktop) ET le drag tactile (mobile).
function placeRackTileOnCell(rackId, r, c) {
  if (clearInvalidFlash()) renderRack();
  if (state.board[r][c] || state.pending.some(p => p.row === r && p.col === c)) return;
  const tile = state.rack.find(t => t.id === rackId);
  if (!tile || tile.used) return;
  let letter = tile.letter, isBlank = false;
  if (tile.letter === "?") {
    const L = (prompt("Lettre à associer au joker (A-Z) :", "") || "").trim().toUpperCase();
    if (!/^[A-Z]$/.test(L)) return;
    letter = L; isBlank = true;
  } else if (tile.letter === "!") {
    const dispo = choixLettres() || [];
    const L = (prompt(`Tirage complétif : ta lettre (${dispo.join(" ")}) :`, "") || "").trim().toUpperCase();
    if (!dispo.includes(L)) { if (L) flashFeedback("error", `Plus de ${L} dans le sac`, "Choisis une lettre encore disponible."); return; }
    letter = L;
  }
  tile.used = true;
  state.pending.push({ row: r, col: c, letter, rackId: tile.id, isBlank });
  updateCursorAfterDrop(r, c);
  renderBoard();
  renderRack();
}

// ===== Glisser TACTILE (mobile) : réordonner le chevalet OU poser sur la grille =====
function onRackTileTouchStart(e) {
  if (!e.touches || e.touches.length !== 1) return;
  const el = e.currentTarget;
  const t = e.touches[0];
  _touchDrag = { id: +el.dataset.rackId, startX: t.clientX, startY: t.clientY, moved: false, ghost: null, srcEl: el };
  document.addEventListener("touchmove", onRackTouchMove, { passive: false });
  document.addEventListener("touchend", onRackTouchEnd, { passive: false });
  document.addEventListener("touchcancel", onRackTouchEnd, { passive: false });
}
function onRackTouchMove(e) {
  if (!_touchDrag) return;
  const t = e.touches[0];
  if (!_touchDrag.moved) {
    // Seuil généreux : en dessous, on reste sur un TAP (pose au curseur). Un appui
    // « ferme » bouge souvent de quelques pixels — un seuil trop bas le requalifiait
    // à tort en glisser, et le tap était perdu (d'où l'impression d'« appuyer fort »).
    if (Math.hypot(t.clientX - _touchDrag.startX, t.clientY - _touchDrag.startY) < 14) return;
    _touchDrag.moved = true;
    const tile = state.rack.find(x => x.id === _touchDrag.id);
    const g = document.createElement("div");
    g.className = "tile drag-ghost";
    const v = tile && tile.letter !== "?" ? (letterValue(tile.letter) ?? "") : "";
    g.innerHTML = `${tile?.letter || ""}<span class="val">${v}</span>`;
    if (tile?.letter === "?") g.classList.add("blank");
    document.body.appendChild(g);
    _touchDrag.ghost = g;
    _touchDrag.srcEl.classList.add("dragging");
  }
  e.preventDefault();   // empêche le défilement pendant le glisser
  if (_touchDrag.ghost) { _touchDrag.ghost.style.left = t.clientX + "px"; _touchDrag.ghost.style.top = t.clientY + "px"; }
  $$(".board td.drop-target").forEach(td => td.classList.remove("drop-target"));
  const under = document.elementFromPoint(t.clientX, t.clientY);
  const td = under && under.closest && under.closest("td[data-r]");
  if (td && !td.classList.contains("has-tile")) td.classList.add("drop-target");
}
function onRackTouchEnd(e) {
  document.removeEventListener("touchmove", onRackTouchMove);
  document.removeEventListener("touchend", onRackTouchEnd);
  document.removeEventListener("touchcancel", onRackTouchEnd);
  const drag = _touchDrag; _touchDrag = null;
  if (!drag) return;
  if (drag.ghost) drag.ghost.remove();
  drag.srcEl && drag.srcEl.classList.remove("dragging");
  $$(".board td.drop-target").forEach(td => td.classList.remove("drop-target"));
  if (!drag.moved) {
    // Tap simple : on pose IMMÉDIATEMENT au touchend, sans attendre le click natif.
    // Celui-ci arrive en différé (≈300 ms / détection double-tap), peut être avalé
    // lors de taps rapides, et — surtout — viserait une tuile reconstruite par
    // renderRack() (donc une AUTRE lettre). On bloque ce click synthétique via
    // preventDefault (listener non passif) pour éviter toute double pose.
    e.preventDefault();
    tapRackTile(drag.id);
    if (navigator.vibrate) { try { navigator.vibrate(8); } catch (_) {} }
    return;
  }
  const t = e.changedTouches && e.changedTouches[0];
  // Glisser sans point de relâche exploitable → on retombe sur un tap (pose au curseur).
  if (!t) { tapRackTile(drag.id); return; }
  const under = document.elementFromPoint(t.clientX, t.clientY);
  const td = under && under.closest && under.closest("td[data-r]");
  if (td) { placeRackTileOnCell(drag.id, +td.dataset.r, +td.dataset.c); return; }
  const rt = under && under.closest && under.closest(".tile[data-rack-id]");
  // Relâché sur une AUTRE tuile → réordonnancement ; sur la même tuile → tap.
  if (rt && +rt.dataset.rackId !== drag.id) { reorderRack(drag.id, +rt.dataset.rackId); return; }
  // Petit glissé qui ne vise ni une case ni une autre tuile (resté sur le chevalet
  // ou relâché « dans le vide ») → on est indulgent : on pose au curseur comme un tap.
  tapRackTile(drag.id);
}

function onRackTileDragStart(e) {
  _dragRackId = +e.currentTarget.dataset.rackId;
  _dragPendingFrom = null;
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", String(_dragRackId));
  e.currentTarget.classList.add("dragging");
}
function onPendingTileDragStart(e) {
  const r = +e.currentTarget.dataset.pendingR;
  const c = +e.currentTarget.dataset.pendingC;
  _dragPendingFrom = { row: r, col: c };
  _dragRackId = null;
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", `pending:${r},${c}`);
  e.currentTarget.classList.add("dragging");
}
function onDragEnd(e) {
  e.currentTarget.classList.remove("dragging");
  _dragRackId = null;
  _dragPendingFrom = null;
  $$(".board td.drop-target").forEach(td => td.classList.remove("drop-target"));
}
function onRackTileDragOver(e) {
  if (_dragRackId == null) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
}
function onRackTileDrop(e) {
  if (_dragRackId == null) return;
  e.preventDefault();
  reorderRack(_dragRackId, +e.currentTarget.dataset.rackId);
}

// Drop sur une case de la grille = pose la lettre tirée du chevalet
function onCellDragOver(e) {
  if (_dragRackId == null && !_dragPendingFrom) return;
  const td = e.currentTarget;
  const r = +td.dataset.r, c = +td.dataset.c;
  // Cible doit être vide (ni committed, ni pending — sauf si on déplace une tuile sur sa propre case)
  if (state.board[r][c]) return;
  const occupiedByOtherPending = state.pending.some(p =>
    p.row === r && p.col === c &&
    !(_dragPendingFrom && p.row === _dragPendingFrom.row && p.col === _dragPendingFrom.col)
  );
  if (occupiedByOtherPending) return;
  e.preventDefault();
  td.classList.add("drop-target");
}
function onCellDragLeave(e) {
  e.currentTarget.classList.remove("drop-target");
}
function onCellDrop(e) {
  if (_dragRackId == null && !_dragPendingFrom) return;
  e.preventDefault();
  const td = e.currentTarget;
  td.classList.remove("drop-target");
  const r = +td.dataset.r, c = +td.dataset.c;
  // ===== Déplacement d'une tuile pending =====
  if (_dragPendingFrom) {
    const src = _dragPendingFrom;
    if (state.board[r][c]) return;
    if (src.row === r && src.col === c) return;
    const occupiedByOther = state.pending.some(p => p.row === r && p.col === c);
    if (occupiedByOther) return;
    const tile = state.pending.find(p => p.row === src.row && p.col === src.col);
    if (!tile) return;
    tile.row = r;
    tile.col = c;
    updateCursorAfterDrop(r, c);
    renderBoard();
    return;
  }
  // ===== Pose depuis le chevalet =====
  placeRackTileOnCell(_dragRackId, r, c);
}

// Repositionne le curseur en déduisant le sens H/V d'après les tuiles posées.
// Saute par-dessus les lettres committées et pending sur le chemin.
function updateCursorAfterDrop(r, c) {
  const pending = state.pending;
  if (pending.length === 0) return;
  if (enCube()) {   // cube : on repart de la dernière lettre du mot formé
    const mv = buildMoveFromPendingGeo();
    if (!mv) return;
    const cs = casesMot(mv), last = cs[cs.length - 1];
    state.cursor = { row: last[0], col: last[1], dir: mv.dir };
    advanceCursor();
    return;
  }
  let row, col, dir;
  if (pending.length === 1) {
    row = r; col = c + 1; dir = "H";
  } else {
    const sameRow = pending.every(p => p.row === pending[0].row);
    const sameCol = pending.every(p => p.col === pending[0].col);
    if (sameRow) {
      row = pending[0].row;
      col = Math.max(...pending.map(p => p.col)) + 1;
      dir = "H";
    } else if (sameCol) {
      col = pending[0].col;
      row = Math.max(...pending.map(p => p.row)) + 1;
      dir = "V";
    } else {
      return; // non aligné, on laisse
    }
  }
  // Sauter les cases occupées (committées ou pending) dans la direction du jeu
  const dr = dir === "V" ? 1 : 0;
  const dc = dir === "H" ? 1 : 0;
  while (row < BOARD_SIZE && col < BOARD_SIZE && (state.board[row]?.[col] || state.pending.some(p => p.row === row && p.col === col))) {
    row += dr; col += dc;
  }
  if (row < BOARD_SIZE && col < BOARD_SIZE) state.cursor = { row, col, dir };
}

/** Mélanger / ranger ; tournoi de Noël : les lettres posées reviennent d'abord sur la réglette. */
function rangeTirage(action) {
  if (tournoiNoel && state.started && !state.paused && state.pending.length) { clearPending(); renderBoard(); }
  action();
}
function shuffleRack() {
  const idxs = state.rack.map((t, i) => t.used ? -1 : i).filter(i => i >= 0);
  for (let i = idxs.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [state.rack[idxs[i]], state.rack[idxs[j]]] = [state.rack[idxs[j]], state.rack[idxs[i]]];
  }
  state._tempUnsorted = true;   // override le tri alpha pour montrer le mélange
  renderRack();
}
function restoreRackSort() {
  // Tri alpha forcé (indépendant du réglage sortRack) : F2 doit toujours ranger.
  const free = state.rack.map((t, i) => ({ t, i })).filter(x => !x.t.used);
  free.sort((a, b) => (a.t.letter === "?" ? "ZZ" : a.t.letter).localeCompare(
                       b.t.letter === "?" ? "ZZ" : b.t.letter));
  let k = 0;
  for (let i = 0; i < state.rack.length; i++) {
    if (!state.rack[i].used) { state.rack[i] = free[k++].t; }
  }
  state._tempUnsorted = false;
  renderRack();
}

function renderInfo() {
  majBoutonReglages();
  const moveNoEl = document.getElementById("moveNo");
  if (moveNoEl) moveNoEl.textContent = state.moveNo;
  const prevNoEl = document.getElementById("prevMoveNo");
  const prevNegEl = document.getElementById("prevNeg");
  const prevTimeEl = document.getElementById("prevTime");
  // ===== Mode éditeur : on n'affiche que CUMUL (somme des tops) et COUP. =====
  if (editorActive()) {
    $("#totalScore").textContent = state.totalScore || 0;
    $("#sumNeg").textContent = "—";
    const coup = (state._coups ? state._coups.length : 0) + 1;
    if (prevNoEl) prevNoEl.textContent = coup;        // « Coup » = coup en cours
    if (prevNegEl) prevNegEl.textContent = "—";
    if (prevTimeEl) prevTimeEl.textContent = "—";
    setInfoLabel("prevMoveNo", "Coup");
    renderChrono(); renderMoveTimer(); renderBag();
    return;
  }
  $("#totalScore").textContent = state.totalScore;
  $("#sumNeg").textContent = state.sumNeg;
  // Section "coup précédent"
  const last = state.history?.[state.history.length - 1];
  const noTime = playMode() === "duplicate";   // temps non pertinent
  if (prevNoEl)   prevNoEl.textContent   = last ? last.moveNo : "—";
  if (prevNegEl)  prevNegEl.textContent  = last ? last.neg : "—";
  if (prevTimeEl) prevTimeEl.textContent = noTime ? "—" : (last ? fmtChrono(Math.round((last.timeMs || 0) / 1000)) : "—");
  renderChrono();
  renderMoveTimer();
  renderBag();
  // Panneau d'information seulement : renderInfo() est sur le chemin critique de la
  // boucle de jeu, donc une erreur ici ne doit jamais figer la partie.
  try { renderPace(); } catch (e) { console.error("[pace] rendu KO:", e); }
}
// ============================================================
//  CLASSEMENTS INTERMÉDIAIRES (colonne de gauche, mode tournoi)
// ------------------------------------------------------------
//  Après chaque coup, on situe le joueur face à ceux qui ont DÉJÀ joué la même
//  partie préparée : négatif cumulé et temps cumulé à l'issue de ce coup.
//  Les feuilles de route (`details`) portent déjà `neg` et `timeMs` par coup, donc
//  aucun changement de format de sauvegarde n'est nécessaire, et la comparaison
//  fonctionne aussi pour les parties déjà jouées.
//  Une seule requête par partie, mise en cache en mémoire.
// ============================================================
const pace = { state: "idle", players: [], gameId: null };   // idle | loading | ready | error

// Visible dès l'ouverture d'une partie de tournoi : on n'attend NI le démarrage du
// chrono, NI le 1er coup — les deux fenêtres doivent être en place d'emblée.
function paceActive() {
  // `showPace !== false` : les comptes existants, dont les réglages enregistrés
  // n'ont pas encore la clé, gardent le suivi activé.
  // Tournoi de la Mort : pas de classements intermédiaires, pour personne.
  if (PUBLIC_EVENT || titresMort || state.topsping) return false;
  return !!(state.prepared && !tournoiNoel && state.settings.showPace !== false
    && !state.isPuzzle && !editorActive() && !review.active);
}

// Cumuls coup par coup à partir d'une feuille de route.
// Libellé de la ligne du joueur en cours. En session de test, « (admin) » la
// distingue de la ligne du vrai résultat de stof, présente en même temps.
function paceMyLabel() {
  const pseudo = localStorage.getItem("currentPseudo") || "Toi";
  return isSuperAdminSession() ? `${pseudo} (admin)` : pseudo;
}

function paceCumul(details) {
  const cn = [], ct = [];
  let n = 0, t = 0;
  for (const m of (Array.isArray(details) ? details : [])) {
    n += (m.neg || 0);
    t += (m.timeMs || 0) / 1000;
    cn.push(n); ct.push(Math.round(t));
  }
  return { cn, ct };
}

async function loadPaceData() {
  if (state.live || !state.prepared?.id) return;   // direct FFSc : pas de partie en base
  if (pace.state === "loading" || pace.state === "ready") return;
  pace.state = "loading";
  pace.gameId = state.prepared.id;
  try {
    if (!window._sb) await loadSupabaseClient();
    const me = +(localStorage.getItem("currentPlayerId") || 0);
    // En session de test (stof + bouton admin), on NE s'exclut PAS : le vrai
    // résultat de stof reste dans le classement, et la partie en cours s'affiche à
    // part sous « stof (admin) ». On voit ainsi les deux côte à côte.
    const testing = isSuperAdminSession();
    const { data, error } = await resultatsPartie(state.prepared.id, "player_id, details, summary, players(name)");
    if (error) throw error;
    pace.players = (data || [])
      // Parties RÉELLEMENT terminées. On se fie à `summary.mv` (des coups joués et
      // enregistrés), convention déjà utilisée par les classements et les stats —
      // et NON à `paused`, pour deux raisons :
      //   • une partie mise en pause puis TERMINÉE doit compter (la sauvegarde de
      //     fin remet bien `paused` à null, mais...) ;
      //   • ...la sauvegarde de pause part en fire-and-forget : une écriture encore
      //     en vol à la fin de la partie peut repositionner `paused` après coup,
      //     sans toucher à `summary`. Se fier à `paused` exclurait alors à tort une
      //     partie bel et bien finie.
      // Une ligne créée par la seule mise en pause n'a, elle, aucun `summary`.
      .filter(r => (testing || r.player_id !== me) && (r.summary?.mv?.length || 0) > 0 && !r.summary.ab)
      .map(r => ({ name: r.players?.name || "?", ...paceCumul(r.details) }))
      .filter(p => p.cn.length);
    pace.state = "ready";
  } catch (e) {
    console.warn("[pace] chargement impossible:", e?.message || e);
    pace.state = "error";
  }
  renderPace();
}

function renderPace() {
  if (state.live) { renderLivePace(); return; }   // direct FFSc : classement du club
  const col = $("#paceCol");
  if (!col) return;
  const show = v => { col.hidden = !v; document.body.classList.toggle("with-pace", v); };
  if (!paceActive()) { show(false); return; }
  // Enchaînement de parties dans la même page (partie suivante, marathon) :
  // le cache d'une autre partie doit être jeté.
  if (pace.gameId != null && pace.gameId !== state.prepared.id) {
    pace.state = "idle"; pace.players = []; pace.gameId = null;
  }
  if (pace.state === "idle") { loadPaceData(); return; }
  if (pace.state !== "ready") { show(false); return; }

  const n = state.history?.length || 0;          // nb de coups TERMINÉS
  const empty = $("#paceEmpty");
  const boxes = col.querySelectorAll(".pace-box");
  // Premier joueur sur cette partie : rien à comparer, on le dit.
  if (!pace.players.length) {
    show(true);
    if (empty) empty.hidden = false;
    boxes.forEach(b => b.hidden = true);
    return;
  }
  if (empty) empty.hidden = true;
  boxes.forEach(b => b.hidden = false);
  show(true);
  // Avant le 1er coup il n'y a rien à cumuler : on montre déjà l'effectif en lice
  // (moi en tête, les autres par ordre alphabétique, valeurs en attente).
  if (!n) {
    const myNameNow = paceMyLabel();
    const others = pace.players.map(p => p.name).sort((a, b) => a.localeCompare(b));
    const html = `<div class="pace-row me"><span class="p">–</span>`
      + `<span class="n">${escapeHtmlS(myNameNow)}</span><span class="v">—</span></div>`
      + others.map(nm => `<div class="pace-row out"><span class="p">–</span>`
          + `<span class="n">${escapeHtmlS(nm)}</span><span class="v">—</span></div>`).join("");
    for (const [list, rank] of [["#paceNegList", "#paceNegRank"], ["#paceTimeList", "#paceTimeRank"]]) {
      $(list).innerHTML = html;
      $(rank).textContent = `— / ${pace.players.length + 1}`;
    }
    return;
  }

  // Mes cumuls à l'issue du coup n, calculés comme ceux des autres (somme des
  // temps de coup), pour que la comparaison soit homogène.
  const mine = paceCumul(state.history);
  const myNeg = mine.cn[n - 1], myTime = mine.ct[n - 1];
  const myName = paceMyLabel();

  // `dir` = sens du « meilleur ». Le négatif est stocké <= 0 (playerScore - top) :
  // -3 vaut donc MIEUX que -12, il se trie en DÉCROISSANT. Le temps, lui, se trie
  // en croissant : le plus rapide devant.
  const build = (key, mineVal, fmt, dir) => {
    const rows = [{ name: myName, val: mineVal, me: true, out: false }];
    for (const p of pace.players) {
      const arr = p[key];
      const done = arr.length >= n;
      rows.push({ name: p.name, val: done ? arr[n - 1] : arr[arr.length - 1], me: false, out: !done });
    }
    // Les joueurs n'ayant pas atteint ce coup sont relégués en fin de liste.
    rows.sort((a, b) => (a.out - b.out) || dir * (a.val - b.val) || a.name.localeCompare(b.name));
    let pos = 0;
    for (const r of rows) if (!r.out) r.pos = ++pos;   // rang réel, conservé quoi qu'on affiche
    const ranked = rows.filter(r => !r.out);
    const myPos = ranked.findIndex(r => r.me) + 1;
    const html = rows.map(r =>
      `<div class="pace-row${r.me ? " me" : ""}${r.out ? " out" : ""}">`
      + `<span class="p">${r.out ? "–" : r.pos}</span>`
      + `<span class="n">${escapeHtmlS(r.name)}</span>`
      + `<span class="v">${fmt(r.val)}</span></div>`).join("");
    return { html, label: `${myPos}${myPos === 1 ? "er" : "e"} / ${ranked.length}` };
  };

  const neg = build("cn", myNeg, v => (v > 0 ? "+" + v : String(v)), -1);
  const tim = build("ct", myTime, v => fmtChrono(v), 1);
  $("#paceNegList").innerHTML = neg.html;
  $("#paceNegRank").textContent = neg.label;
  $("#paceTimeList").innerHTML = tim.html;
  $("#paceTimeRank").textContent = tim.label;
  // Dans un club nombreux la liste défile : sans cela, la ligne du joueur peut
  // rester hors champ — or c'est précisément celle qu'il vient regarder.
  for (const id of ["#paceNegList", "#paceTimeList"]) {
    $(id).querySelector(".pace-row.me")?.scrollIntoView({ block: "nearest" });
  }
}

// Met à jour le libellé (.label) au-dessus d'une valeur de l'info-bar.
function setInfoLabel(valueId, text) {
  const v = document.getElementById(valueId);
  const item = v && v.closest(".item");
  const lbl = item && item.querySelector(".label");
  if (lbl) lbl.textContent = text;
}

const VOYELLES_SET = ["A","E","I","O","U","Y"];
// En partie pré-tirée/tournoi/puzzle, state.bag n'est pas suivi. On reconstitue
// le contenu réel du sac à partir de l'invariant : chaque jeton est soit dans le
// sac, soit sur le chevalet, soit sur le plateau.
//   lettres restantes[L] = TOTAL[L] − posées sur le plateau − présentes en main
//   jokers restants       = TOTAL["?"] − blancs posés − jokers en main
// (un joker remplacé par une vraie lettre redevient disponible : il ne consomme
//  un joker que s'il reste blanc sur le plateau.)
function computeRemainingBagFromBoard() {
  const sac = currentMode().jeux ? bagFor(state.settings.gameMode) : LETTER_BAG;   // grille cube : 6 jeux de jetons
  const counts = { ...sac };
  const jokerTotal = sac["?"] || 0;
  let boardBlanks = 0;
  for (let r = 0; r < state.board.length; r++) {
    for (let c = 0; c < state.board[r].length; c++) {
      const cell = state.board[r][c];
      if (!cell) continue;
      if (cell.isBlank) boardBlanks++;
      else counts[cell.letter] = (counts[cell.letter] || 0) - 1;
    }
  }
  let rackJokers = 0;
  for (const t of state.rack) {
    if (t.letter === "?") rackJokers++;
    else counts[t.letter] = (counts[t.letter] || 0) - 1;
  }
  counts["?"] = Math.max(0, jokerTotal - boardBlanks - rackJokers);
  return counts;
}

function renderBag() {
  const el = $("#bagDisplay");
  if (!el) return;
  // Pas de sac en review (on revoit les coups, le sac n'a pas de sens).
  if (!state.started || review.active) { el.hidden = true; return; }
  el.hidden = false;
  let counts;
  if (state.prepared || state.isPuzzle) {
    // Partie pré-tirée : reconstitution exacte depuis le plateau + le chevalet.
    counts = computeRemainingBagFromBoard();
  } else {
    counts = { ...state.bag };
    // Voyelles : les consonnes ne sont pas tirées, mais elles sortent du sac quand
    // elles sont posées → on les décompte depuis le plateau.
    if (consonnesLimitees()) {
      Object.assign(counts, consonnesDisponibles(state.board));
      counts["?"] = jokersDisponibles(state.board);
    }
    if (effJoker() && state.spareJokers > 0) {
      counts["?"] = (counts["?"] || 0) + state.spareJokers;
    }
  }
  const allLetters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
  const consonnes = allLetters.filter(l => !VOYELLES_SET.includes(l));
  const ordered = [...VOYELLES_SET, ...consonnes, "?"];
  // Voyelles : les consonnes posées dans le coup en cours (hors chevalet) sortent du sac tout
  // de suite : leur jeton change de couleur et son nombre baisse (une consonne épuisée prend un joker).
  const enJeu = {};
  if (consonnesLimitees() && !state.prepared && !state.isPuzzle) {
    for (const p of state.pending) {
      if (p.rackId != null || VOWELS_NO_Y.has(p.letter)) continue;
      if ((counts[p.letter] || 0) - (enJeu[p.letter] || 0) > 0) enJeu[p.letter] = (enJeu[p.letter] || 0) + 1;
      else enJeu["?"] = (enJeu["?"] || 0) + 1;
    }
  }
  const total = Object.values(counts).reduce((a, n) => a + (n > 0 ? n : 0), 0) - Object.values(enJeu).reduce((a, n) => a + n, 0);
  $("#bagCount").textContent = Math.max(0, total);
  const picking = !!state._drawPhase;   // tirage manuel : les jetons du sac sont cliquables
  $("#bagTiles").innerHTML = ordered.map(l => {
    const k = enJeu[l] || 0, n = Math.max(0, (counts[l] || 0) - k);
    if (n <= 0 && !k) return "";   // jamais de compteur négatif (double-décompte transitoire)
    const cls = ["bag-chip"];
    if (l === "?") cls.push("joker");
    if (k) cls.push("en-jeu");
    if (n === 1) cls.push("low");
    if (picking) cls.push("pickable");
    const attr = picking ? ` data-pick="${l}" role="button" tabindex="0"` : "";
    return `<span class="${cls.join(" ")}"${attr}>${l}<span class="ct">${n}</span></span>`;
  }).join("");
  if (picking) {
    $("#bagTiles").querySelectorAll("[data-pick]").forEach(ch => {
      ch.onclick = () => drawPickLetter(ch.dataset.pick);
    });
  }
}

// Case où placer le badge de score (rightmost en H, bottommost en V, sinon dernière posée).
// On essaie d'éviter une case déjà occupée par un jeton (mieux lisible) : on avance
// d'une case dans la direction du mot vers une case libre ; à défaut on prend la case
// avant le mot ; si rien de libre n'est trouvé, on retombe sur la dernière case pending.

function computePendingScore() {
  if (state.pending.length === 0) return null;
  const m = buildMoveFromPending();
  if (!m) return null;
  const r = scoreMove(state.board, m, null, { bonuses: currentMode().bonuses, jokerPays: currentMode().jokerPays, layout: state.boardLayout });
  if (r.errors.length) return null;
  return r.score;
}

function renderMoveTimer() {
  const chip = $("#moveTimerChip");
  const el = $("#moveTimer");
  const label = $("#moveTimerLabel");
  if (!el || !chip) return;
  if (editorActive()) { chip.style.display = "none"; return; }   // pas de minuteur en éditeur
  if (label) label.textContent = `Coup ${state.moveNo}`;
  if (state.settings.timePerMove > 0 && state.started && !state.chronoFinal) {
    el.textContent = `${state.moveTimeLeft}s`;
    // Chrono Challenge : la chip passe en rouge dans les 10 dernières secondes.
    // Chrono Zen : pas de changement de couleur, même apparence du début à la fin.
    const zen = state.settings.chronoType === "zen";
    chip.classList.toggle("danger", !zen && state.moveTimeLeft <= 10);
    chip.style.display = "";
  } else if (playMode() === "duplicate" && state.started) {
    // Duplicate sans temps par coup → « — » plutôt que de masquer la chip.
    el.textContent = "—";
    chip.classList.remove("danger");
    chip.style.display = "";
  } else {
    chip.style.display = "none";
  }
}

function elapsedSeconds() {
  if (state.chronoFinal !== null) return state.chronoFinal;
  if (!state.started || !state.chronoStart) return 0;
  return Math.floor((Date.now() - state.chronoStart) / 1000) + state.chronoPenalty;
}

function fmtChrono(s) {
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${String(sec).padStart(2, "0")}`;
}

function renderChrono() {
  // En duplicate et en éditeur, le temps général n'est pas pertinent → « — ».
  if (playMode() === "duplicate" || editorActive()) {
    $("#chrono").textContent = "—";
    return;
  }
  // Formule à durée totale limitée (« 666 ») : le chrono général DÉCOMPTE.
  const total = currentMode().chronoTotal;
  if (total) {
    const reste = Math.max(0, total - elapsedSeconds());
    $("#chrono").textContent = String(Math.ceil(reste));   // en secondes : 666 … 0 (pas 11:06)
    $("#chrono").classList.toggle("chrono-urgent", reste <= 60);
    if (reste <= 0 && state.started && state.chronoFinal == null && !state._finTempsTotal) finTempsTotal();
    return;
  }
  $("#chrono").textContent = fmtChrono(elapsedSeconds());
}

/** Formule à durée totale limitée : le temps général est écoulé. Le coup en cours est
 *  clos comme un temps écoulé (le meilleur essai compte) ; les coups suivants ne sont
 *  pas joués : leur top s'ajoute au négatif. Puis fin de partie. */
function finTempsTotal() {
  clotureCoupsRestants("timeout", "💀 Les 666 secondes sont écoulées", "Les coups non joués comptent dans le négatif.");
}

/** Clôt la partie en cours : coup courant clos (le meilleur essai compte), coups restants
 *  non joués (top perdu, au négatif), puis fin de partie. Sert à la fin du décompte 666
 *  (statut « timeout ») et à l'abandon d'une partie du tournoi de la Mort (« giveup »). */
function clotureCoupsRestants(statut, titre, detail) {
  state._finTempsTotal = true;
  if (statut === "giveup") state.abandoned = true;
  stopMoveTimer();
  ensureTopReady();
  if (state.topMove && !state._coupClos) {
    let playerScore = 0, playedWord = null;
    if (state.pending.length) {
      const m = buildMoveFromPending();
      if (m) {
        const r = scoreMove(state.board, m, state.dict, { bonuses: currentMode().bonuses, layout: state.boardLayout });
        if (!r.errors.length) { playerScore = r.score; playedWord = m.word; }
      }
    }
    if (state.bestAttempt && state.bestAttempt.score > playerScore) { playerScore = state.bestAttempt.score; playedWord = state.bestAttempt.word; }
    let playedMoveObj = state.pending.length ? buildMoveFromPending() : null;
    if (!playedMoveObj && state.bestAttempt?.move) playedMoveObj = state.bestAttempt.move;
    recordMove({ status: statut, playerScore, playedWord, playedMove: playedMoveObj });
    placeTopAndAdvance(playerScore, playedWord || null, playedWord ? playerScore : null, playedMoveObj);
  }
  ajouteCoupsRestants(statut);
  showFeedback("miss", titre, detail);
  endGame();
}

/** Partie pré-tirée arrêtée avant la fin (temps total écoulé, abandon, invasion, « Arrêter ») :
 *  chaque coup non joué compte dans le négatif (top perdu ; top + sous-top en Top/sous-top),
 *  sinon le négatif paraîtrait meilleur que celui des joueurs allés au bout. */
function ajouteCoupsRestants(statut) {
  if (!state.prepared || state.live) return;
  const moves = state.prepared.moves || [];
  for (let i = state.preparedIdx; i < moves.length; i++) {
    const t = moves[i]?.top;
    if (!t) continue;
    const ref = (t.score || 0) + (currentMode().dualTop ? (moves[i].subTop?.score || 0) : 0);
    state.sumNeg -= ref;
    state.history.push({
      moveNo: state.moveNo, rack: moves[i].rack || "", freshRack: !!moves[i].freshRack, kept: moves[i].kept || "",
      top: { word: t.word, score: t.score, row: t.row, col: t.col, dir: t.dir, blanks: t.blanks || [], words: t.words || [] },
      played: null, playedPos: null, placedCount: 0, gotBonus: false,
      playerScore: 0, neg: -ref, status: statut, invalidCount: 0, timeMs: 0, horsTemps: true, v: 2,
    });
    state.moveNo++;
  }
  state.preparedIdx = moves.length;
}

// ===== Tournoi de la Mort : quitter une partie en cours = l'abandonner =====
// Pause DIFFÉRÉE dans ce tournoi (bouton : à la fin du coup). Changer d'onglet ne l'arrête pas (le chrono
// continue), mais QUITTER la partie la clôt comme abandonnée. La progression est enregistrée
// à chaque coup ; si l'on revient sur une partie quittée, elle est close à ce moment-là.
/** Pause différée (prise à la fin du coup, avant le tirage suivant) : tournois de la Mort et de Noël. */
const pauseDifferee = () => titresMort || tournoiNoel;
const partieMortEnCours = () => titresMort && state.prepared && state.started && state.chronoFinal == null && !review.active
  && !(state.paused && state._pauseInfo?.entreCoups);   // en pause entre deux coups : on peut partir
const MSG_QUITTER = "Quitter la partie ? Dans le tournoi de la Mort, une partie quittée est considérée comme ABANDONNÉE : les coups restants comptent dans ton négatif.";
function abandonnePartieMort() {
  clotureCoupsRestants("giveup", "☠️ Partie abandonnée", "Tu as quitté la partie : les coups restants comptent dans le négatif.");
}

let chronoTimer = null;
function startChrono() {
  state.chronoStart = Date.now();
  state._finTempsTotal = false;
  if (chronoTimer) clearInterval(chronoTimer);
  chronoTimer = setInterval(renderChrono, 1000);
}
function stopChrono() {
  state.chronoFinal = elapsedSeconds();
  // Formule à durée totale limitée (« 666 ») : le temps compté ne dépasse jamais la limite.
  if (currentMode().chronoTotal) state.chronoFinal = Math.min(state.chronoFinal, currentMode().chronoTotal);
  clearInterval(chronoTimer);
  chronoTimer = null;
}

// ===== Minuteur par coup =====
// Temps imparti au coup courant : en mode Sablier, il DÉCROIT (120, 115, … 5 s) ;
// sinon c'est le temps fixe du réglage.
function moveTimeLimit() {
  const base = state.settings.timePerMove;
  return currentMode().sablier ? sablierTime(base, state.moveNo) : base;
}
let moveTimer = null;
// Entre la révélation du top et le tirage suivant (1 s), le coup est CLOS : sans ce verrou, un
// double clic sur « Voir le top » enregistrait deux fois le même top et faisait sauter un coup.
let suiteTimer = null;
function enchaine() { clearTimeout(suiteTimer); suiteTimer = setTimeout(nextMove, 1000); }

function startMoveTimer() {
  state._coupClos = false;
  state.moveStart = performance.now();
  if (moveTimer) clearInterval(moveTimer);
  if (state.settings.timePerMove > 0) {
    state.moveTimeLeft = moveTimeLimit();
    renderMoveTimer();
    lanceTicTac();
  } else {
    renderMoveTimer();   // affiche « — » en duplicate sans temps, masque sinon
  }
}
// Le décompte suit l'horloge réelle, pas le nombre de battements : quand la page est gelée
// (fenêtre « Quitter le site ? » du navigateur après un clic sur la croix, onglet ralenti…),
// les battements s'arrêtent mais le temps, lui, continue de s'écouler. Sinon, cliquer sur
// la croix et laisser la fenêtre ouverte servait de pause avec la grille visible.
function lanceTicTac() {
  if (moveTimer) clearInterval(moveTimer);
  let dernier = performance.now(), reste = 0;
  moveTimer = setInterval(() => {
    const t = performance.now();
    reste += t - dernier; dernier = t;
    const s = Math.floor((reste + 50) / 1000);   // marge : un battement un peu en avance compte
    if (s < 1) return;
    reste -= s * 1000;
    state.moveTimeLeft = Math.max(0, state.moveTimeLeft - s);
    renderMoveTimer();
    if (state.moveTimeLeft <= 0) {
      clearInterval(moveTimer);
      timeoutAdvance();
    }
  }, 1000);
}
function stopMoveTimer() {
  if (moveTimer) { clearInterval(moveTimer); moveTimer = null; }
  return state.moveStart ? performance.now() - state.moveStart : 0;
}

// Coup non trouvé dans le temps : on révèle le top sans pénalité supplémentaire
function timeoutAdvance() {
  if (!state.started || state._coupClos) return;
  if (state.live) { liveTimeUp(); return; }   // direct : on attend le top officiel
  // Mode duplicate : fin de chrono → sélection du top puis coup suivant.
  if (playMode() === "duplicate") { duplicateChronoEnd(); return; }
  ensureTopReady();
  // Si le top reste introuvable (dictionnaire vraiment indisponible), on ne fige
  // PAS la partie : on relance le minuteur pour laisser une chance au dico de se
  // charger, plutôt que de rester bloqué sur le coup avec le chrono qui défile.
  if (!state.topMove) {
    if (!state.dict) { startMoveTimer(); return; }
    // Dico chargé mais aucun coup possible (ex. Snake bloqué) → fin de partie.
    endGame();
    return;
  }
  // Mode Top/sous-top : temps écoulé → crédit partiel des deux meilleurs mots trouvés.
  if (currentMode().dualTop) {
    const d = state._dual || {};
    const playerScore = (d.best?.score || 0) + (d.second?.score || 0);
    recordMove({ status: "timeout", playerScore, playedWord: d.best?.word || null, dual: dualSnapshot() });
    placeTopAndAdvance(playerScore, d.best?.word || null, playerScore, null);
    const st = state.subTop;
    const maxScore = (state.topMove.score || 0) + (st?.score || 0);
    showFeedback("miss", `⏱ Temps écoulé — tu marques ${playerScore} / ${maxScore}`, "");
    enchaine();
    return;
  }
  let playerScore = 0, playedWord = null;
  if (state.pending.length) {
    const m = buildMoveFromPending();
    if (m) {
      const r = scoreMove(state.board, m, state.dict, { bonuses: currentMode().bonuses, jokerPays: currentMode().jokerPays, layout: state.boardLayout });
      if (!r.errors.length) { playerScore = r.score; playedWord = m.word; }
    }
  }
  if (state.bestAttempt && state.bestAttempt.score > playerScore) {
    playerScore = state.bestAttempt.score;
    playedWord = state.bestAttempt.word;
  }
  const tm = state.topMove;
  // Coordonnées du mot joué (pending courant, sinon meilleur essai) pour que la
  // barre orange affiche "MOT — XX pts en POS" et la feuille de route la position.
  let playedMoveObj = state.pending.length ? buildMoveFromPending() : null;
  if (!playedMoveObj && state.bestAttempt?.move) playedMoveObj = state.bestAttempt.move;
  recordMove({ status: "timeout", playerScore, playedWord, playedMove: playedMoveObj });
  placeTopAndAdvance(playerScore, playedWord || null, playedWord ? playerScore : null, playedMoveObj);
  showFeedback("miss", `⏱ Temps écoulé — tu marques ${playerScore} pts`, "");
  enchaine();
}

// Enveloppe un mot Scrabble dans un lien cliquable vers elimots.com
function dictUrl(word) {
  return `https://elimots.com/ods?mot=${word.toLowerCase()}`;
}
function wLink(word) {
  if (!word) return word;
  return `<a href="${dictUrl(word)}" class="word-link" onclick="event.preventDefault();event.stopPropagation();openDictPanel('${word}')">${word}</a>`;
}
// Comme wLink mais souligne (soulignement solide) les lettres jouées avec un
// joker, d'après move.blanks. Permet de distinguer deux mots identiques au même
// endroit dont seul le placement du joker (donc le score) diffère.
function wLinkB(move) {
  if (!move || !move.word) return move?.word || "";
  const word = move.word;
  const blanks = move.blanks || [];
  const disp = blanks.length
    ? word.split("").map((ch, i) => blanks.includes(i) ? `<u>${ch}</u>` : ch).join("")
    : word;
  return `<a href="${dictUrl(word)}" class="word-link" onclick="event.preventDefault();event.stopPropagation();openDictPanel('${word}')">${disp}</a>`;
}

// Définition Élimots : MOBILE → modale centrée (les volets latéraux y sont
// invisibles) ; PC → volet incorporé aux solutions (feuille de route / revue /
// panneau droit), comme avant.
const _dictIsMobile = () => !!(window.matchMedia && window.matchMedia("(max-width: 700px)").matches);
window.openDictPanel = function(word) {
  // Pas de dictionnaire pendant une partie tournoi en cours
  if (document.body.classList.contains("mode-tournament") && state.started && state.chronoFinal == null && !review.active) return;
  const url = dictUrl(word);
  if (_dictIsMobile()) {
    $("#dictModalWord").textContent = word;
    $("#dictModalExt").href = url;
    setDictIframe("dictModalIframe", url);
    $("#dictModal").hidden = false;
    return;
  }
  // PC : volet de la feuille de route si ouverte
  if (!$("#sheet").hidden) {
    $("#sheetDictWord").textContent = word;
    $("#sheetDictExt").href = url;
    setDictIframe("sheetDictIframe", url);
    $("#sheetDictPanel").hidden = false;
    $("#sheet .sheet-content").classList.add("with-dict");
    return;
  }
  // PC en revue : volet intégré dans la moitié basse du panneau review
  if (review.active) {
    $("#reviewDictWord").textContent = word;
    $("#reviewDictExt").href = url;
    setDictIframe("reviewDictIframe", url);
    $("#reviewDictPanel").hidden = false;
    document.querySelector(".review-split")?.classList.add("with-dict");
    return;
  }
  // PC sinon : volet inline du panneau droit
  $("#dictWord").textContent = word;
  $("#dictExt").href = url;
  setDictIframe("dictIframe", url);
  $("#dictPanel").hidden = false;
};

// Vider une iframe par `src = ""` AJOUTE une entrée à l'historique de session
// (vérifié : history.length passe de 4 à 5). Cette entrée enterre l'état sentinelle
// empilé par le garde-fou anti-swipe : un « retour » suivant ne traverse plus que
// l'entrée de l'iframe, le popstate de haut niveau ne se déclenche PAS, aucune
// confirmation n'apparaît, et un second retour quitte la partie — que `pageshow`
// (bfcache) recharge alors sur une grille vide.
// On remplace donc le nœud par un clone vierge : retirer un élément du DOM ne
// touche pas à l'historique.
function resetDictIframe(id) {
  const f = document.getElementById(id);
  if (!f) return null;
  const fresh = f.cloneNode(false);
  fresh.removeAttribute("src");
  f.replaceWith(fresh);
  return fresh;
}
// Charger une définition : on repart TOUJOURS d'une iframe neuve, pour que
// l'affectation de `src` soit une navigation INITIALE (sans entrée d'historique).
// Indispensable aussi quand on enchaîne deux mots sans refermer le volet.
function setDictIframe(id, url) {
  const f = resetDictIframe(id);
  if (f) f.src = url;
}
window.closeDictModal = function() {
  const m = $("#dictModal"); if (m) m.hidden = true;
  resetDictIframe("dictModalIframe");
};
window.closeReviewDict = function() {
  $("#reviewDictPanel").hidden = true;
  resetDictIframe("reviewDictIframe");
  document.querySelector(".review-split")?.classList.remove("with-dict");
};
window.closeDictPanel = function() {
  $("#dictPanel").hidden = true;
  resetDictIframe("dictIframe");
};
window.closeSheetDict = function() {
  $("#sheetDictPanel").hidden = true;
  resetDictIframe("sheetDictIframe");
  $("#sheet .sheet-content").classList.remove("with-dict");
};

function showFeedback(kind, title, detail = "", topReveal = "") {
  const div = $("#feedback");
  if (!title && !detail && !topReveal) { div.hidden = true; return; }
  div.hidden = false;
  div.className = "feedback " + (kind || "");
  div.innerHTML = `
    <div class="title">${title}</div>
    ${detail ? `<div class="detail">${detail}</div>` : ""}
    ${topReveal ? `<div class="top-reveal">${topReveal}</div>` : ""}
  `;
}
function hideFeedback() {
  const div = $("#feedback");
  div.hidden = true;
  // Sur mobile la zone est forcée visible par CSS (espace réservé) ; on vide
  // donc explicitement le contenu pour que rien ne traîne d'un coup à l'autre.
  div.innerHTML = "";
  div.className = "feedback";
  hideTopFeedback();
  // Effacer aussi la surbrillance bleue du mot top et annuler son timer
  if (topWordTimer) { clearTimeout(topWordTimer); topWordTimer = null; }
  state.lastTopCells = [];
}

function showTransientError(title, detail = "", ms = 1600) {
  showFeedback("error", title, detail);
  clearTimeout(state._errorTimeout);
  // À la fin du message d'erreur, on NE masque pas : on restaure l'info
  // persistante (meilleur essai du coup, sinon repère du coup précédent) →
  // aucun message « pose invalide / rien à valider… » ne fait perdre le score.
  state._errorTimeout = setTimeout(() => restorePersistentFeedback(), ms);
}

// HTML du "meilleur essai" courant (ex. "NI — 9 pts en B12"). La position est
// celle du meilleur placement (optimum au 1er coup) ; pas de mention « meilleur
// essai » : la fenêtre orange EST le meilleur essai.
function bestAttemptHTML() {
  const b = state.bestAttempt;
  if (!b) return null;
  const pos = b.move ? ` en ${posLabel(b.move)}` : "";
  return `<strong>${wLink(b.word)}</strong> — <strong>${b.score}</strong> pts${pos}`;
}

// Réaffiche l'information persistante de la fenêtre orange : meilleur essai du
// coup en cours s'il existe, sinon le repère du coup précédent (showLastTopFeedback).
function restorePersistentFeedback() {
  const html = bestAttemptHTML();
  if (html) { showFeedback("miss", html, ""); return; }
  showLastTopFeedback();
}

function showTopFeedback(word, score, pos = "") {
  const div = $("#feedbackTop");
  if (!div) return;
  div.className = "feedback success";
  const posStr = pos ? ` en ${pos}` : "";
  div.innerHTML = `<div class="title">✅ Top : <strong>${wLink(word)}</strong> — <strong>${score}</strong> pts${posStr}</div>`;
  div.hidden = false;
}
function hideTopFeedback() {
  const div = $("#feedbackTop");
  if (div) { div.hidden = true; div.innerHTML = ""; }
}

function applyRackPos() {
  const wrap = $("#gameWrap");
  wrap.classList.toggle("rack-top", state.settings.rackPos === "top");
  wrap.classList.toggle("rack-bottom", state.settings.rackPos !== "top");
}
// Parties du tournoi de la Mort (voir majTitresMort plus bas).
// Valeur provisoire reprise du thème posé avant l'affichage (game.html), confirmée par majTitresMort.
let titresMort = (PUBLIC_EVENT && !PUBLIC_NOEL) || document.body.classList.contains("theme-halloween");
// Partie du tournoi de Noël (voir majTitresMort) : ambiance Noël ou No! Hell!, au choix du joueur.
// Comme titresMort, valeur provisoire reprise de l'habillage posé par game.html : sans elle, un membre
// du club (ou stof) voyait l'interface habituelle le temps que la base confirme le tournoi.
let tournoiNoel = PUBLIC_NOEL || document.body.classList.contains("tournoi-noel");
const ambianceChoisie = () => { try { return localStorage.getItem("topissimo:ambiance-noel") === "nohell" ? "nohell" : "noel"; } catch { return "noel"; } };
// Thème affiché : celui des réglages, sauf dans le tournoi de la Mort où Halloween est
// imposé, et dans le tournoi de Noël (ambiance choisie) — sans toucher au réglage enregistré.
const themeCouleur = () => titresMort ? "halloween"
  : tournoiNoel ? ambianceChoisie()   // page noel/ ou bouton 🤘/🎄 (les réglages n'y sont pas accessibles)
  : state.settings.colorTheme;
function applyColorTheme() {
  if (PUBLIC_EVENT && !PUBLIC_NOEL) state.settings.colorTheme = "halloween";
  const theme = themeCouleur();
  // Tournoi de Noël : grille, jetons et badges au style DupliJeu, sous le décor de l'ambiance.
  document.body.classList.toggle("theme-duplijeu", theme === "duplijeu" || (tournoiNoel && (theme === "noel" || theme === "nohell")));
  document.body.classList.toggle("theme-halloween", theme === "halloween");
  sonHalloween.ambiance(theme === "halloween");
  noel.ambiance(theme === "noel");   // décor, neige, guirlande, musiques et cheminée (noel.js)
  nohell.ambiance(theme === "nohell");   // la même, version metal (nohell.js)
  majGrilleSombre();
  majBoutonAmbiance();
  rangeBoutonsSon();
  if (state.board && $("#board")?.childElementCount) renderBoard();     // cadeau à ouvrir / givre
}

// Parties du « tournoi de la Mort » (tournoi public) : titres Halloween à la place des
// noms de formules. Les joueurs du tournoi public y sont toujours ; pour les membres du
// club, on lit le drapeau est_public du tournoi de la partie.
// Résultats d'une partie : les joueurs du tournoi public ne lisent que leurs propres
// lignes (RLS) ; pour eux, la fonction resultats_partie_publique renvoie les parties
// terminées de tous. Même forme que la requête directe ({ …, players: { name } }).
async function resultatsPartie(gameId, colonnes) {
  if (PUBLIC_EVENT) {
    const { data, error } = await window._sb.rpc("resultats_partie_publique", { p_game: +gameId });
    return { data: (data || []).map(r => ({ ...r, players: { name: r.name } })), error };
  }
  return window._sb.from("prepared_game_results").select(colonnes).eq("prepared_game_id", gameId);
}
let tournoiMortId = null;   // pour revenir à la page du tournoi (bouton Retour des règles)
async function majTitresMort(tournamentId) {
  titresMort = PUBLIC_EVENT && !PUBLIC_NOEL;
  tournoiNoel = PUBLIC_NOEL || document.body.classList.contains("tournoi-noel");   // provisoire, confirmé ci-dessous
  tournoiMortId = tournamentId || null;
  if (tournamentId && window._sb && (!PUBLIC_EVENT || PUBLIC_NOEL)) {
    try {
      const { data } = await window._sb.from("tournaments").select("est_public,name").eq("id", tournamentId).maybeSingle();
      tournoiNoel = estTournoiNoel(data);          // tournoi de Noël : public, mais pas « de la Mort »
      if (tournoiNoel) try { const l = JSON.parse(localStorage.getItem("topissimo:tournoisNoel") || "[]"); if (!l.includes(String(tournamentId))) localStorage.setItem("topissimo:tournoisNoel", JSON.stringify([...l, String(tournamentId)].slice(-10))); } catch {}
      titresMort = !!data?.est_public && !tournoiNoel;
      if (titresMort) try { const l = JSON.parse(localStorage.getItem("topissimo:tournoisMort") || "[]"); if (!l.includes(String(tournamentId))) localStorage.setItem("topissimo:tournoisMort", JSON.stringify([...l, String(tournamentId)].slice(-20))); } catch {}
    } catch { /* titres d'origine */ }
  }
  if (tournoiNoel && $("#btnBackToTournament")) $("#btnBackToTournament").textContent = "📊 Statistiques";
  document.body.classList.toggle("tournoi-noel", tournoiNoel);   // interface épurée (titre, ⚙️, retour masqués)
  applyColorTheme();                                          // thème Halloween imposé
  // Joueur du club dans le tournoi de la Mort : « ← Tournoi » ramène à la page du tournoi.
  const home = document.getElementById("btnHome");
  if ((titresMort || tournoiNoel) && !PUBLIC_EVENT && tournoiMortId && home) { home.href = `../index.html#tid=${tournoiMortId}`; home.textContent = "← Tournoi"; }
  renderGameTitle();
}
const nomFormule = (cle, joker) => modeDisplayName(cle, joker, titresMort);

function renderGameTitle() {
  const el = $("#gameTitle");
  if (!el) return;
  const modeLabel = state.topsping ? `TopSping · ${TOURS[state.topsping.e.tour].formule}` : nomFormule(state.settings.gameMode, state.settings.withJoker)
    + (titresMort ? ` <small class="gt-origine">(${modeNomOrigine(state.settings.gameMode)})</small>` : "");
  const timeLabel = state.settings.timePerMove > 0 ? ` · ${state.settings.timePerMove}s/coup` : "";
  // .gt-context = badge + nom (masqué sur mobile) ; .gt-params = mode + temps
  // (toujours affiché, y compris sur mobile).
  const params = `<span class="gt-params">${modeLabel}${timeLabel}</span>`;
  if (review.active && review.game) {
    el.innerHTML = `<span class="gt-context"><span class="badge review">REVOIR</span> « ${escapeHtmlS(review.game.name)} » · </span>${params}`;
  } else if (state.prepared) {
    el.innerHTML = `<span class="gt-context"><span class="badge">PARTIE</span> « ${escapeHtmlS(state.prepared.name)} » · </span>${params}`;
  } else {
    el.innerHTML = `<span class="gt-context"><span class="badge">ENTRAÎNEMENT</span> </span>${params}`;
  }
}

function escapeHtmlS(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}

// ============================================================
//  Curseur & frappe
// ============================================================
// Efface le contour du mot top (persistant). Appelé dès que le joueur clique
// sur la grille → le contour reste affiché tant qu'il n'a pas cliqué.
function clearTopHighlight() {
  if (state.lastTopCells && state.lastTopCells.length) {
    state.lastTopCells = [];
    state.lastPlaced = [];
    renderBoard();
  }
}

function handleBoardClick(r, c) {
  if (review.active) return;
  if (state.annotTool) { annotateCell(r, c); return; }
  // En éditeur : clic = placer le curseur (même sur une case occupée). 2e clic
  // sur la même case = bascule H↔V. On annule d'abord un éventuel aperçu.
  if (editorActive()) {
    editorRestoreBoard();
    if (state.cursor && state.cursor.row === r && state.cursor.col === c)
      state.cursor.dir = state.cursor.dir === "H" ? "V" : "H";
    else state.cursor = { row: r, col: c, dir: state.cursor?.dir || "H" };
    renderBoard();
    return;
  }
  // Flash "mot faux" en cours → on l'annule pour que le clic agisse tout de
  // suite (les cases redeviennent libres, les lettres reviennent au chevalet).
  if (clearInvalidFlash()) renderRack();
  clearTopHighlight();   // tout clic sur la grille efface le contour du top
  if (state.board[r][c]) return;   // case déjà validée → intouchable
  const clickedOnPending = state.pending.some(p => p.row === r && p.col === c);
  // Clic sur un jeton qu'on vient de SAISIR : on le récupère (avec ceux posés
  // après) au chevalet et on replace le curseur sur cette case, pour pouvoir
  // repartir immédiatement (ex. changer de sens). Plus besoin de cliquer
  // ailleurs d'abord pour « vider la grille ». 2e clic même case = bascule H↔V.
  if (clickedOnPending) {
    const sameCursor = state.cursor && state.cursor.row === r && state.cursor.col === c;
    clearPendingFrom(r, c);
    state.cursor = { row: r, col: c, dir: sameCursor ? (state.cursor.dir === "H" ? "V" : "H") : "H" };
    renderRack();
    renderBoard();
    return;
  }
  // Si on a des tuiles en cours de pose et qu'on clique en dehors, on les renvoie
  // sur le chevalet (annule la saisie) puis on repositionne le curseur.
  if (state.pending.length > 0) {
    // Sur MOBILE : un clic sur la grille ne renvoie PLUS les lettres au chevalet
    // (trop d'annulations accidentelles). On ne fait rien → le joueur voit que
    // ce n'est pas validé, et annule volontairement via le bouton ✕ rouge.
    const isMobile = window.matchMedia && window.matchMedia("(max-width: 700px)").matches;
    if (isMobile) return;
    clearPending();
    state.cursor = { row: r, col: c, dir: "H" };
    renderRack();
    renderBoard();
    return;
  }
  if (state.cursor && state.cursor.row === r && state.cursor.col === c) {
    state.cursor.dir = state.cursor.dir === "H" ? "V" : "H";
  } else {
    // Nouvelle case : on repart toujours en horizontal (2e clic = bascule en V).
    state.cursor = { row: r, col: c, dir: "H" };
  }
  renderBoard();
}

// Clic droit : place le curseur en vertical directement (sans nécessiter
// un 2ème clic). N'agit que sur les cases libres, hors mode annotation/review.
function handleBoardRightClick(r, c) {
  if (review.active) return;
  if (state.annotTool) return;
  // En éditeur : clic droit = curseur vertical sur la case (même occupée).
  if (editorActive()) {
    editorRestoreBoard();
    state.cursor = { row: r, col: c, dir: "V" };
    renderBoard();
    return;
  }
  if (state.board[r][c]) return;
  if (state.pending.length > 0) {
    const clickedOnPending = state.pending.some(p => p.row === r && p.col === c);
    // Clic droit sur un jeton qu'on vient de saisir : on le récupère (et ceux
    // posés après) au chevalet, puis on place le curseur EN VERTICAL sur cette
    // case → on peut retaper le mot dans l'autre sens sans manip préalable.
    if (clickedOnPending) clearPendingFrom(r, c);
    else clearPending();
    renderRack();
  }
  state.cursor = { row: r, col: c, dir: "V" };
  renderBoard();
}

function clearPending() {
  for (const t of state.rack) t.used = false;
  state.pending = [];
  state.jokerPending = false;
}

// Renvoie au chevalet le jeton posé sur (r,c) ET tous ceux saisis APRÈS lui
// (ordre de pose), en libérant leurs cases. Sert à re-cliquer sur une case déjà
// occupée par un jeton qu'on vient de saisir pour y replacer le curseur.
// Renvoie true si un jeton en cours s'y trouvait.
// Repose les jetons en cours de saisie dans l'autre sens, en conservant la MÊME
// case de départ (la 1ʳᵉ lettre du mot). Les lettres gardent leur ordre ; on les
// place sur des cases libres consécutives dans le nouveau sens. Le curseur se
// place juste après la dernière lettre.
function relayPendingInDirection(newDir) {
  if (enCube()) return relayPendingGeo(newDir);
  const oldDir = state.cursor.dir;
  const ps = state.pending.slice().sort((a, b) => oldDir === "H" ? a.col - b.col : a.row - b.row);
  if (!ps.length) { state.cursor.dir = newDir; return; }
  const dr = newDir === "V" ? 1 : 0, dc = newDir === "H" ? 1 : 0;
  let r = ps[0].row, c = ps[0].col;   // même case de départ que le mot d'origine
  for (const p of ps) {
    // prochaine case libre (non occupée par un jeton DÉJÀ validé) dans le nouveau sens
    while (r < BOARD_SIZE && c < BOARD_SIZE && state.board[r][c]) { r += dr; c += dc; }
    if (r >= BOARD_SIZE || c >= BOARD_SIZE) break;
    p.row = r; p.col = c;
    r += dr; c += dc;
  }
  // Curseur après la dernière lettre, sur une case libre.
  while (r < BOARD_SIZE && c < BOARD_SIZE && state.board[r][c]) { r += dr; c += dc; }
  state.cursor = (r < BOARD_SIZE && c < BOARD_SIZE)
    ? { row: r, col: c, dir: newDir }
    : { row: ps[0].row, col: ps[0].col, dir: newDir };
}

function relayPendingGeo(newDir) {
  const mv = buildMoveFromPendingGeo();
  const ordre = mv ? casesMot(mv).map(([r, c]) => state.pending.find(p => p.row === r && p.col === c)).filter(Boolean) : state.pending.slice();
  if (!ordre.length) { state.cursor.dir = newDir; return; }
  const dr = newDir === "V" ? 1 : 0, dc = newDir === "H" ? 1 : 0;
  let cur = [ordre[0].row, ordre[0].col];
  for (const p of ordre) {
    let k = 0; while (cur && state.board[cur[0]][cur[1]] && k++ < LONGUEUR_MAX) cur = voisine(cur[0], cur[1], dr, dc);
    if (!cur) break;
    p.row = cur[0]; p.col = cur[1];
    cur = voisine(cur[0], cur[1], dr, dc);
  }
  let k = 0; while (cur && state.board[cur[0]][cur[1]] && k++ < LONGUEUR_MAX) cur = voisine(cur[0], cur[1], dr, dc);
  state.cursor = cur ? { row: cur[0], col: cur[1], dir: newDir } : { row: ordre[0].row, col: ordre[0].col, dir: newDir };
}

function clearPendingFrom(r, c) {
  const idx = state.pending.findIndex(p => p.row === r && p.col === c);
  if (idx < 0) return false;
  const removed = state.pending.splice(idx);
  for (const p of removed) {
    const t = state.rack.find(tt => tt.id === p.rackId);
    if (t) t.used = false;
  }
  state.jokerPending = false;
  return true;
}

function moveCursorKey(key) {
  const delta = {
    ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0],
  }[key];
  if (!delta) return;
  // Déplacement d'UNE case (le curseur n'enjambe plus les jetons : il passe
  // par-dessus toutes les cases, occupées ou non).
  if (enCube()) {   // cube : on suit les lignes du cube ; un mur arrête le curseur
    const n = voisine(state.cursor.row, state.cursor.col, delta[0], delta[1]);
    if (n) { state.cursor.row = n[0]; state.cursor.col = n[1]; }
    renderBoard();
    return;
  }
  const row = (state.cursor.row + delta[0] + BOARD_SIZE) % BOARD_SIZE;
  const col = (state.cursor.col + delta[1] + BOARD_SIZE) % BOARD_SIZE;
  state.cursor.row = row;
  state.cursor.col = col;
  renderBoard();
}

// ===== Annotations sur la grille =====

function setAnnotTool(t) {
  state.annotTool = t || "";
  $$(".annot-btn").forEach(b => b.classList.toggle("active", (b.dataset.tool ?? "") === state.annotTool));
  $("#board").classList.toggle("annot-mode", !!state.annotTool);
}

function annotateCell(r, c) {
  const key = `${r},${c}`;
  const t = state.annotTool;
  if (!t) return false;
  if (t === "erase") {
    delete state.annotations[key];
    // Effacer aussi les flèches qui passent par cette case
    state.arrowAnnotations = (state.arrowAnnotations || []).filter(a => !arrowPassesThrough(a, r, c));
  } else if (t === "arrow") {
    return false;   // la flèche se trace au mousedown/up, pas au click
  } else if (t.startsWith("dot-")) {
    const color = t.split("-")[1];
    const cur = state.annotations[key] || {};
    cur.dot = (cur.dot === color) ? null : color;   // re-clic même couleur = retire
    if (!cur.dot) delete cur.dot;
    state.annotations[key] = cur;
    if (Object.keys(cur).length === 0) delete state.annotations[key];
  } else {
    // texte dans un coin / centre
    const text = (prompt(`Texte (1-3 caractères max) :`, (state.annotations[key]?.[t]) || "") || "").trim().slice(0, 3);
    const cur = state.annotations[key] || {};
    if (text) cur[t] = text; else delete cur[t];
    if (Object.keys(cur).length === 0) delete state.annotations[key];
    else state.annotations[key] = cur;
  }
  renderBoard();
  return true;
}

window.clearAllAnnotations = function () {
  const hasAny = Object.keys(state.annotations).length || (state.arrowAnnotations || []).length;
  if (!hasAny) return;
  if (confirm("Effacer toutes les annotations ?")) {
    state.annotations = {};
    state.arrowAnnotations = [];
    renderBoard();
  }
};

// ===== Dessin de flèches par cliquer-glisser =====
let _arrowStart = null;
// --- Swipe sur mobile : swipe → = curseur H, swipe ↓ = curseur V ---
let _swipeStart = null;
const SWIPE_MIN = 24;        // pixels minimum pour distinguer swipe vs tap
const SWIPE_TIMEOUT = 700;   // ms : au-delà on ignore (probable hold)

function onCellTouchStart(e, r, c) {
  if (review.active) return;
  // En mode annotation "arrow" : start = case touchée, on enregistrera la flèche
  // sur le touchend (peu importe si le doigt termine sur une autre case).
  if (state.annotTool === "arrow") {
    _arrowStart = { r, c };
    return;
  }
  if (state.annotTool) return;
  if (enCube()) return;   // cube : le swipe fait tourner le cube (cube-vue.js), pas le sens du mot
  if (state.board[r][c]) return;
  const t = e.touches[0];
  _swipeStart = { r, c, x: t.clientX, y: t.clientY, t: Date.now() };
}

function onCellTouchEnd(e, r, c) {
  // Mode annotation "arrow" : on calcule la case d'arrivée à partir des
  // coordonnées de touchend (le finger peut avoir glissé hors de la case
  // de départ, mais aussi être resté dans la même → on filtre ce cas).
  if (state.annotTool === "arrow" && _arrowStart) {
    const start = _arrowStart;
    _arrowStart = null;
    const t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    const el = document.elementFromPoint(t.clientX, t.clientY);
    const td = el && el.closest("td[data-r]");
    if (!td) return;
    const endR = +td.dataset.r, endC = +td.dataset.c;
    if (start.r === endR && start.c === endC) return;  // pas de flèche sur un simple tap
    const dr = Math.abs(endR - start.r), dc = Math.abs(endC - start.c);
    let toR = endR, toC = endC;
    if (dr > dc) toC = start.c; else toR = start.r;   // aligne sur l'axe dominant
    state.arrowAnnotations = state.arrowAnnotations || [];
    state.arrowAnnotations.push({ fromR: start.r, fromC: start.c, toR, toC });
    e.preventDefault();
    renderBoard();
    return;
  }
  if (!_swipeStart) return;
  const start = _swipeStart;
  _swipeStart = null;
  if (Date.now() - start.t > SWIPE_TIMEOUT) return;
  const t = (e.changedTouches && e.changedTouches[0]);
  if (!t) return;
  const dx = t.clientX - start.x;
  const dy = t.clientY - start.y;
  const adx = Math.abs(dx), ady = Math.abs(dy);
  if (adx < SWIPE_MIN && ady < SWIPE_MIN) return;   // tap : on laisse le click natif faire
  if (adx > ady && dx > 0) {
    // Swipe → : curseur en horizontal, départ = case touchée au début
    e.preventDefault();
    clearInvalidFlash();
    if (state.pending.length > 0) { clearPending(); renderRack(); }
    state.lastTopCells = []; state.lastPlaced = [];   // interaction grille → efface le cadre top
    state.cursor = { row: start.r, col: start.c, dir: "H" };
    renderBoard();
  } else if (ady > adx && dy > 0) {
    // Swipe ↓ : curseur en vertical
    e.preventDefault();
    clearInvalidFlash();
    if (state.pending.length > 0) { clearPending(); renderRack(); }
    state.lastTopCells = []; state.lastPlaced = [];   // interaction grille → efface le cadre top
    state.cursor = { row: start.r, col: start.c, dir: "V" };
    renderBoard();
  }
}

function onCellMouseDown(e, r, c) {
  if (state.annotTool !== "arrow") return;
  _arrowStart = { r, c };
  e.preventDefault();
}
function onCellMouseUp(e, r, c) {
  if (state.annotTool !== "arrow" || !_arrowStart) return;
  const start = _arrowStart;
  _arrowStart = null;
  if (start.r === r && start.c === c) return; // pas de flèche sur un seul clic
  // Aligner le point d'arrivée sur l'axe dominant (purement H ou V)
  const dr = Math.abs(r - start.r), dc = Math.abs(c - start.c);
  let endR = r, endC = c;
  if (dr > dc) endC = start.c; else endR = start.r;
  state.arrowAnnotations = state.arrowAnnotations || [];
  state.arrowAnnotations.push({ fromR: start.r, fromC: start.c, toR: endR, toC: endC });
  renderBoard();
}

function renderAnnotations(r, c) {
  if (!state.annotations) return "";
  let html = "";
  // Segments de flèches dans la case
  for (const a of (state.arrowAnnotations || [])) {
    const seg = arrowSegmentAt(a, r, c);
    if (!seg) continue;
    html += `<span class="arrow-line ${seg.cls}"></span>`;
    if (seg.head) html += `<span class="arrow-head ${seg.head}"></span>`;
  }
  const a = state.annotations[`${r},${c}`];
  if (a) {
    if (a.dot) html += `<span class="dot-mark ${a.dot}"></span>`;
    if (a.center) html += `<span class="annot center">${escapeHtmlS(a.center)}</span>`;
  }
  return html;
}

// Segment d'une flèche dans une case donnée (null si la case n'est pas sur le chemin)
function arrowSegmentAt(a, r, c) {
  if (a.fromR === a.toR && a.fromC === a.toC) return null;
  if (a.fromR === a.toR) {
    if (r !== a.fromR) return null;
    const minC = Math.min(a.fromC, a.toC), maxC = Math.max(a.fromC, a.toC);
    if (c < minC || c > maxC) return null;
    const right = a.toC > a.fromC;
    if (c === a.fromC) return { cls: right ? "h-half-right" : "h-half-left" };
    if (c === a.toC)   return { cls: right ? "h-half-left"  : "h-half-right", head: right ? "right" : "left" };
    return { cls: "h-full" };
  }
  if (a.fromC === a.toC) {
    if (c !== a.fromC) return null;
    const minR = Math.min(a.fromR, a.toR), maxR = Math.max(a.fromR, a.toR);
    if (r < minR || r > maxR) return null;
    const down = a.toR > a.fromR;
    if (r === a.fromR) return { cls: down ? "v-half-down" : "v-half-up" };
    if (r === a.toR)   return { cls: down ? "v-half-up"   : "v-half-down", head: down ? "down" : "up" };
    return { cls: "v-full" };
  }
  return null;
}

function arrowPassesThrough(a, r, c) {
  return !!arrowSegmentAt(a, r, c);
}

function isOccupied(r, c) {
  return !!state.board[r][c] || state.pending.some(p => p.row === r && p.col === c);
}

// Avance le curseur à la prochaine case libre dans la direction
function advanceCursor() {
  if (!state.cursor) return;
  if (enCube()) {
    const dr = state.cursor.dir === "V" ? 1 : 0, dc = state.cursor.dir === "H" ? 1 : 0;
    let n = voisine(state.cursor.row, state.cursor.col, dr, dc), k = 0;
    while (n && isOccupied(n[0], n[1]) && k++ < LONGUEUR_MAX) n = voisine(n[0], n[1], dr, dc);
    if (!n || k >= LONGUEUR_MAX) return;   // mur ou bout de la ligne
    state.cursor.row = n[0]; state.cursor.col = n[1];
    return;
  }
  const dr = state.cursor.dir === "V" ? 1 : 0;
  const dc = state.cursor.dir === "H" ? 1 : 0;
  let r = state.cursor.row + dr;
  let c = state.cursor.col + dc;
  while (r < BOARD_SIZE && c < BOARD_SIZE && isOccupied(r, c)) {
    r += dr; c += dc;
  }
  if (r >= BOARD_SIZE || c >= BOARD_SIZE) return; // bout du plateau
  state.cursor.row = r;
  state.cursor.col = c;
}

function handleKey(e) {
  // Laisser passer tous les raccourcis avec modificateur (Cmd+Opt+I, Cmd+R, etc.)
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  // ignore si on est dans un input du modal
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
  // En mode review, seules les flèches gauche/droite passent (déjà gérées ailleurs)
  if (review.active) return;

  // Démarrage : 1re Entrée lance la partie (lance chrono + 1er tirage)
  if (!state.started) {
    if (e.key === "Enter") {
      e.preventDefault();
      startGame();
    }
    return;
  }

  // ===== Tirage manuel en cours : la frappe compose le chevalet =====
  if (state._drawPhase) {
    if (e.key === "Enter") { e.preventDefault(); confirmManualDraw(); return; }
    if (e.key === "-" || e.key === "Subtract") { e.preventDefault(); rejectManualDraw(); return; }
    if (e.key === "Backspace") { e.preventDefault(); drawPopLast(); return; }
    if (e.key === "?") { e.preventDefault(); drawPickLetter("?"); return; }
    if (e.key.length === 1 && /[a-zA-ZàâäéèêëîïôöùûüçÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ]/.test(e.key)) {
      e.preventDefault();
      const L = e.key.toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
      drawPickLetter(L);
    }
    return;   // pendant le tirage, rien d'autre n'agit
  }

  // ===== Sélection manuelle du top en cours (mode duplicate) =====
  if (state._dupSols) {
    if (e.key === "Enter") { e.preventDefault(); dupConfirmSelection(); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); dupMoveSelection(1); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); dupMoveSelection(-1); return; }
    return;   // pendant la sélection, rien d'autre n'agit
  }

  // ===== Mode ÉDITEUR : pose libre directe sur la grille =====
  if (state._editor) {
    if (e.key === "Enter") { e.preventDefault(); editorCommitSelected(); return; }
    if (e.key === "Escape") { e.preventDefault(); editorRestoreBoard(); return; }
    if (e.key === "Backspace") { e.preventDefault(); editorEraseAtCursor(); return; }
    if (e.key === " ") {
      e.preventDefault();
      if (state.cursor) { state.cursor.dir = state.cursor.dir === "H" ? "V" : "H"; renderBoard(); }
      return;
    }
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault(); editorMoveCursor(e.key); return;
    }
    if (e.key === "?") { e.preventDefault(); editorPlaceJokerPrompt(!e.shiftKey); return; }
    if (e.key.length === 1 && /[a-zA-ZàâäéèêëîïôöùûüçÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ]/.test(e.key)) {
      e.preventDefault();
      const L = e.key.toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
      editorPlace(L, !e.shiftKey, false);   // Maj = jeton hors sac
      return;
    }
    return;
  }

  if (e.key === "Enter") { e.preventDefault(); validate(); return; }
  if (e.key === "Escape") {
    e.preventDefault();
    if (state.annotTool) { setAnnotTool(""); return; }   // Échap : sort du mode annotation
    cancelCurrent();
    return;
  }
  if (e.key === "Backspace") { e.preventDefault(); backspace(); return; }
  // F1 : Voir le top (consomme le temps restant du coup)  [anciennement touche "1"]
  if (e.key === "F1") {
    e.preventDefault();
    if (state.started && state.chronoFinal == null) revealTop();
    return;
  }
  // F2 : raccourci Abandonner (mode entraînement uniquement)
  if (e.key === "F2") {
    e.preventDefault();
    if (!state.prepared && state.started && state.chronoFinal == null &&
        confirm("Abandonner la partie ? Les coups restants seront révélés automatiquement.")) {
      abandonRest();
    }
    return;
  }
  // Touche "1" : Mélanger le chevalet  [anciennement F1]
  if (e.key === "1" || e.code === "Digit1" || e.code === "Numpad1") {
    e.preventDefault(); rangeTirage(shuffleRack); return;
  }
  // Touche "2" : Trier le chevalet (alpha)  [anciennement F2]
  if (e.key === "2" || e.code === "Digit2" || e.code === "Numpad2") {
    e.preventDefault(); rangeTirage(restoreRackSort); return;
  }
  // Tournoi de Noël : les flèches font tourner le cube (le curseur se place en cliquant).
  if (tournoiNoel && enCube() && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const sens = { ArrowLeft: "gauche", ArrowRight: "droite", ArrowUp: "haut", ArrowDown: "bas" }[e.key];
    if (sens) { e.preventDefault(); if (!state.paused) cubeVue.tourne(sens); return; }
  }
  // Flèches : déplacer le curseur. Pendant un flash "mot faux", on l'annule
  // d'abord (les lettres reviennent au chevalet) pour que le curseur bouge tout
  // de suite avec les flèches, sans attendre la fin du flash.
  if (state.cursor && ["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key)) {
    if (state._invalidFlash) { clearInvalidFlash(); renderRack(); renderBoard(); }
    if (state.pending.length === 0) {
      e.preventDefault();
      moveCursorKey(e.key);
      return;
    }
  }
  // Barre espace : bascule le sens du mot (H ↔ V). Si des lettres sont déjà
  // posées, on REPOSE tout le mot dans l'autre sens en gardant la MÊME case de
  // départ (1ʳᵉ lettre inchangée).
  //   Ex. : ACE tapé en I8 (horizontal) → Espace → ACE en I8 vertical (vers le bas).
  if (state.cursor && e.key === " ") {
    if (state._invalidFlash) { clearInvalidFlash(); renderRack(); }
    e.preventDefault();
    const newDir = state.cursor.dir === "H" ? "V" : "H";
    if (state.pending.length > 0) relayPendingInDirection(newDir);
    else state.cursor.dir = newDir;
    renderBoard();
    return;
  }

  if (e.key === "?") {
    // Active le mode joker pour la prochaine lettre
    if (state.rack.find(t => t.letter === "?" && !t.used)) {
      state.jokerPending = true;
      flashFeedback("info", "Mode joker actif", "Tape la lettre à associer.");
    }
    return;
  }

  if (e.key.length === 1 && /[a-zA-ZàâäéèêëîïôöùûüçÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ]/.test(e.key)) {
    e.preventDefault();
    const L = e.key.toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    placeLetter(L);
  }
}

function placeLetter(L, preferTileId = null) {
  // Si un flash "mot faux" est en cours, on l'annule d'abord (libère les cases)
  // pour pouvoir retaper immédiatement.
  if (clearInvalidFlash()) renderRack();
  if (!state.cursor) {
    flashFeedback("error", "Pas de curseur", "Clique d'abord sur une case du plateau.");
    return;
  }
  // Si la case courante est occupée, tenter d'avancer
  let { row, col } = state.cursor;
  if (isOccupied(row, col)) {
    const before = { row, col };
    advanceCursor();
    if (state.cursor.row === before.row && state.cursor.col === before.col) {
      flashFeedback("error", "Plus de place", "Bout du plateau atteint.");
      return;
    }
    row = state.cursor.row; col = state.cursor.col;
  }
  // Invasion : impossible d'écrire sous une araignée, il faut d'abord la tuer.
  if (invasion.couverte(row, col)) {
    flashFeedback("error", "Une araignée !", "Tue-la d'abord (clic dessus).");
    return;
  }

  // Mode Voyelles : les consonnes sont « libres » (hors chevalet). Une consonne
  // tapée est posée directement comme jeton virtuel (à sa vraie valeur), sans
  // consommer de tuile. Les voyelles, elles, viennent obligatoirement du chevalet.
  if (currentMode().voyelles && !state.jokerPending && L !== "?" && !VOWELS_NO_Y.has(L)) {
    if (consonnesLimitees()) {
      // Au-delà des exemplaires du sac, la consonne doit être un joker (s'il en reste).
      const lettres = state.pending.map(p => p.letter).concat(L);
      if (excedentConsonnes(lettres) > jokersDisponibles(state.board)) {
        const dispo = consonnesDisponibles(state.board)[L] || 0;
        flashFeedback("error", dispo ? `Plus assez de ${L} dans le sac` : `Plus de ${L} dans le sac`,
          "Plus de joker pour la remplacer : choisis une autre consonne.");
        return;
      }
    }
    state.pending.push({ row, col, letter: L, rackId: null, isBlank: false });
    advanceCursor();
    renderBoard();
    renderRack();
    return;
  }

  // Trouver tuile à utiliser : préférer celle pointée par preferTileId si valide,
  // sinon la lettre exacte, sinon joker.
  let rackTile;
  let isBlank = false;
  if (state.choixPending) {
    // Tirage complétif : lettre choisie dans le sélecteur (dé touché).
    state.choixPending = false;
    rackTile = state.rack.find(t => t.letter === "!" && !t.used);
    if (!rackTile) { flashFeedback("error", "Dé du tirage complétif déjà utilisé", ""); return; }
  } else if (state.jokerPending) {
    rackTile = state.rack.find(t => t.letter === "?" && !t.used);
    if (!rackTile) {
      flashFeedback("error", "Pas de joker disponible", "");
      state.jokerPending = false;
      return;
    }
    isBlank = true;
    state.jokerPending = false;
  } else {
    if (preferTileId != null) {
      rackTile = state.rack.find(t => t.id === preferTileId && !t.used && t.letter === L);
    }
    if (!rackTile) rackTile = state.rack.find(t => t.letter === L && !t.used);
    // Tirage complétif : lettre absente du tirage → le dé, si elle reste au sac (sinon le joker).
    if (!rackTile && currentMode().lettreChoix && (choixLettres() || []).includes(L)) rackTile = state.rack.find(t => t.letter === "!" && !t.used);
    if (!rackTile) {
      rackTile = state.rack.find(t => t.letter === "?" && !t.used);
      if (rackTile) isBlank = true;
    }
  }
  if (!rackTile) {
    flashFeedback("error", `Pas de "${L}" dans le chevalet`, currentMode().lettreChoix
      ? ((choixLettres() || []).includes(L) ? "Le dé du tirage complétif est déjà utilisé." : `Et plus de ${L} dans le sac pour le tirage complétif.`)
      : "Et plus de joker disponible non plus.");
    return;
  }
  rackTile.used = true;
  // feedback conservé jusqu'à la prochaine validation
  state.pending.push({ row, col, letter: L, rackId: rackTile.id, isBlank });
  advanceCursor();
  renderBoard();
  renderRack();
}

function backspace() {
  // Flash "mot faux" en cours : on l'annule mais on GARDE les tuiles pour
  // pouvoir corriger la dernière lettre (on retire juste le rouge + le minuteur).
  if (state._invalidFlash) {
    state._invalidFlash = false;
    clearTimeout(state._flashTimer);
    state.pending.forEach(p => delete p.invalid);
    state.invalidCells = [];
  }
  if (!state.pending.length) return;
  const last = state.pending.pop();
  const tile = state.rack.find(t => t.id === last.rackId);
  if (tile) tile.used = false;
  // remettre le curseur sur la case retirée
  state.cursor.row = last.row;
  state.cursor.col = last.col;
  renderBoard();
  renderRack();
}

function cancelCurrent() {
  clearPending();
  state.cursor = null;
  renderBoard();
  renderRack();
  // Le feedback reste inchangé : on conserve l'état jusqu'à la prochaine validation.
}

// Gros panneau « changement de sens » clignotant ~0,5 s (mode Horizontal/Vertical).
function flashDirectionWarning() {
  let el = document.getElementById("dirFlash");
  if (!el) {
    el = document.createElement("div");
    el.id = "dirFlash";
    el.innerHTML = "↻ Changement de sens !";
    document.body.appendChild(el);
  }
  el.classList.remove("show"); void el.offsetWidth; el.classList.add("show");
  clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("show"), 600);
}

let flashTimer = null;
let topWordTimer = null;   // efface la surbrillance bleue du mot top après 3s
function flashFeedback(kind, title, detail) {
  showFeedback(kind, title, detail);
  clearTimeout(flashTimer);
  // Message TRANSITOIRE : après un court délai on restaure l'info persistante
  // (meilleur essai du coup, sinon repère du coup précédent) → un message du type
  // « Pas de I dans le chevalet » ne masque plus durablement le meilleur essai.
  flashTimer = setTimeout(() => restorePersistentFeedback(), 1600);
}

// ============================================================
//  Validation
// ============================================================
// Si le calcul du top a été différé (cf. nextMove), on le force maintenant :
// garantit que state.topMove est prêt avant toute comparaison.
function ensureTopReady() {
  // On ne lève le drapeau « à calculer » QUE si le calcul a effectivement abouti.
  // Si le dictionnaire n'est pas encore chargé (mobile lent, partie démarrée
  // pendant le chargement), computeTop() renvoie false et on reste en attente —
  // le prochain ensureTopReady (validation, timeout, fin de chargement du dico)
  // réessaiera, au lieu de figer topMove à null pour tout le coup.
  if (state._topPending && computeTop()) state._topPending = false;
}

// Aucun coup possible (dico chargé, top introuvable) → fin de partie immédiate
// (sans laisser le chrono défiler dans le vide, ex. Snake bloqué).
function endIfNoMove() {
  if (state.started && state.chronoFinal == null && state.dict && !review.active && !state.topMove) {
    endGame();
    return true;
  }
  return false;
}

// ===== Mode Top/sous-top : suivi des deux meilleurs coups du joueur =====
// d.best = meilleur coup ; d.second = meilleur coup de score strictement inférieur
// (le sous-top du joueur). Le même mot posé ailleurs peut servir de sous-top, comme
// au générateur (sous-top = meilleur coup d'un score inférieur au top, quel que soit
// le mot). Score du coup = best + second.
function dualSnapshot() {
  const d = state._dual || {};
  const tm = state.topMove, st = state.subTop;
  return {
    topPts: d.best?.score || 0, topWord: d.best?.word || null,
    subPts: d.second?.score || 0, subWord: d.second?.word || null,
    officialTop: tm?.score || 0, officialTopWord: tm?.move.word || null,
    officialSub: st?.score ?? null, officialSubWord: st?.move.word || null,
  };
}
function handleDualValidate(move, result) {
  const officialTop = state.topMove?.score || 0;
  const officialSub = state.subTop?.score ?? null;   // null si pas de sous-top
  const s = result.score, w = move.word;
  notePlaced(result.placed?.length || state.pending.length);
  const d = state._dual = state._dual || { best: null, second: null };
  if (!d.best || s > d.best.score) {
    if (d.best && (!d.second || d.best.score > d.second.score)) d.second = d.best;
    d.best = { word: w, score: s };
    if (d.second && d.second.score >= d.best.score) d.second = null;
  } else if (s < d.best.score && (!d.second || s > d.second.score)) {
    d.second = { word: w, score: s };
  }
  const topFound = d.best && d.best.score === officialTop;
  const subFound = officialSub == null ? true : (d.second && d.second.score === officialSub);
  // Message : ce que le joueur vient de réaliser sur CE mot.
  let msg;
  if (s === officialTop) msg = `🏆 Top trouvé : <strong>${wLink(w)}</strong> — ${s} pts`;
  else if (officialSub != null && s === officialSub) msg = `✅ Sous-top trouvé : <strong>${wLink(w)}</strong> — ${s} pts`;
  else msg = `Essai : <strong>${wLink(w)}</strong> — ${s} pts`;
  const état = `Top ${topFound ? "✅" : "—"}${officialSub != null ? ` · Sous-top ${subFound ? "✅" : "—"}` : ""}`;
  // On ne pose jamais le coup du joueur : les tuiles reviennent au chevalet.
  clearPending(); state.cursor = null; renderBoard(); renderRack();
  if (topFound && subFound) {
    const playerScore = officialTop + (officialSub || 0);
    recordMove({ status: "top", playerScore, playedWord: w, playedMove: move, dual: dualSnapshot() });
    hideTopFeedback();
    placeTopAndAdvance(playerScore, w, playerScore, move);
    nextMove();
    return;
  }
  showFeedback("miss", msg, état);
}

// ============================================================
//  Mode DUPLICATE (entraînement)
// ============================================================
// Le joueur saisit des mots ; chaque mot LÉGAL validé devient son « dernier mot
// validé » (remplace le précédent). On ne révèle pas le top et on n'enchaîne pas :
// on attend la fin du chrono. À l'échéance, le top est sélectionné (auto ou par
// le joueur) et le négatif est calculé depuis le dernier mot validé.
function validateDuplicate(move, mode) {
  const opts = { bonuses: mode.bonuses, jokerPays: mode.jokerPays, layout: state.boardLayout };
  const result = bestJokerVariant(state.board, move, state.dict, opts);
  const wait = state.settings.timePerMove > 0 ? " · en attente de la fin du chrono" : "";
  if (result.errors.length) {
    if (state.settings.signalZeros) {
      // Signalement des zéros activé → on prévient (flash rouge), le joueur corrige.
      flashInvalidWord(result.errors.join("<br>"), result.invalidCells);
      return;
    }
    // Signalement DÉSACTIVÉ : le mot faux est retenu et présenté COMME S'IL ÉTAIT
    // BON (on affiche son score brut). Il vaudra en réalité 0, révélé en fin de
    // chrono. Les jetons restent posés, comme pour un mot valide.
    const raw = scoreMove(state.board, move, state.dict, { ...opts, raw: true });
    state._dupLast = { word: move.word, score: 0, move: null, invalid: true };
    notePlaced(result.placed?.length || state.pending.length);
    renderBoard(); renderRack();
    showFeedback("info", `<strong>${wLink(move.word)}</strong> — ${raw.score} pts retenu${wait}`, "");
    return;
  }
  if (result.placed.length > maxPlayedNow()) {
    showTransientError(`Trop de lettres posées (max ${maxPlayedNow()})`,
      `Le mode ${mode.label} limite à ${maxPlayedNow()} lettres jouées par coup.`);
    return;
  }
  // Mot légal retenu (remplace le précédent). Les jetons restent visibles ; le
  // joueur peut annuler (Échap / ✕) pour proposer un autre mot.
  state._dupLast = { word: move.word, score: result.score, move, invalid: false };
  paquesDecouvre(move);
  notePlaced(result.placed.length);
  renderBoard(); renderRack();
  showFeedback("info", `<strong>${wLink(move.word)}</strong> — ${result.score} pts retenu${wait}`, "");
}

// Solutions au TOP (isotops). Le 1er élément est le top retenu (tiré au sort parmi
// les isotops, cf. ISOTOP_RANDOM). Dédupliquées par mot + position.
function topSolutions() {
  const mode = currentMode();
  const rackLetters = state.rack.map(t => t.letter);
  const ranked = rankIsotops(state.board, rackLetters, state.dict, state.bag, {
    maxTilesUsed: mode.maxPlayed, bonuses: mode.bonuses,
    jokerPays: mode.jokerPays, layout: state.boardLayout, jokerReliquat: jokerReliquatActif(), choixLettres: choixLettres(),
    preserveJoker: effJoker() && state.spareJokers > 0, moveNo: state.moveNo,
  });
  const seen = new Set();
  const out = [];
  for (const c of ranked) {
    const key = `${c.move.word}@${c.move.row},${c.move.col},${c.move.dir}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  // Le top retenu (state.topMove) en tête de liste : c'est lui qui est marqué en vert.
  const iTop = out.findIndex(c => isSameMove(c.move, state.topMove?.move));
  if (iTop > 0) out.unshift(out.splice(iTop, 1)[0]);
  return out;
}

// Même coup (mot, position, sens) ?
function isSameMove(a, b) {
  return a && b && a.word === b.word && a.row === b.row && a.col === b.col && a.dir === b.dir;
}

// Fin de chrono en mode duplicate : sélection du top (auto ou manuelle) puis
// passage au coup suivant.
function duplicateChronoEnd() {
  ensureTopReady();
  if (!state.topMove) {
    if (!state.dict) { startMoveTimer(); return; }   // dico pas prêt → on patiente
    endGame();
    return;
  }
  if (state.settings.autoTop) {
    finishDuplicateMove(state.topMove.move);
  } else {
    showTopSelection();
  }
}

// Pose le top choisi (chosenMove) et enchaîne. Le négatif est calculé depuis le
// dernier mot validé par le joueur.
function finishDuplicateMove(chosenMove) {
  if (chosenMove) state.topMove.move = chosenMove;
  const topScore = state.topMove.score;
  const last = state._dupLast || {};
  const playerScore = last.score || 0;
  const playedWord = last.word || null;
  const playedMove = last.move || null;
  const wasInvalid = !!last.invalid;
  clearPending();
  recordMove({ status: playerScore === topScore ? "top" : "timeout", playerScore, playedWord, playedMove });
  hideTopFeedback();
  // 3e argument = score AFFICHÉ pour le mot du joueur (pas le score du top).
  placeTopAndAdvance(playerScore, playedWord, playerScore, playedMove);
  state._dupLast = null;
  nextMove();
  // Révélation en fin de chrono : si le dernier mot validé était faux → 0 pt.
  // Fenêtre en ROUGE (kind "error") pour bien marquer le zéro.
  if (wasInvalid && playedWord) {
    showFeedback("error", `⚠️ Dernier mot validé « ${escapeHtmlS(playedWord)} » non valide → 0 pt`, "");
  }
}

// Sélection MANUELLE du top, à la manière de la review : panneau listant les
// solutions au top ; cliquer une ligne POSE le mot sur la grille (aperçu) ;
// Entrée valide la sélection et enchaîne sur le coup suivant.
function showTopSelection() {
  const sols = topSolutions();
  // Aucune ou UNE seule solution au top (pas d'isotop) → on pose directement,
  // sans ouvrir la fenêtre de sélection.
  if (sols.length <= 1) { finishDuplicateMove(sols[0]?.move || state.topMove.move); return; }
  clearPending();                                   // retirer la réponse du joueur de la grille
  renderRack();
  state._dupBaseBoard = state.board.map(r => r.slice());   // plateau AVANT pose du top
  state._dupSols = sols;
  state._dupSel = 0;
  const panel = document.getElementById("dupTopPicker");
  if (!panel) { finishDuplicateMove(sols[0].move); return; }   // sécurité
  const list = panel.querySelector(".dtp-list");
  // Le top retenu (en tête de liste) est marqué en vert.
  list.innerHTML = `<table><thead><tr><th>Mot</th><th>Place</th><th>Score</th></tr></thead><tbody>${
    sols.map((s, i) => {
      const isPick = i === 0 || isSameMove(s.move, state.topMove?.move);
      return `<tr data-i="${i}" class="${isPick ? "tps-pick" : ""}"><td>${wLink(s.move.word)}${isPick ? " ✓" : ""}</td><td>${posLabel(s.move)}</td><td>${s.score}</td></tr>`;
    }).join("")
  }</tbody></table>`;
  list.querySelectorAll("tr[data-i]").forEach(tr => {
    // Simple clic : aperçu / sélection. Double clic (ou Entrée) : valide.
    tr.onclick = () => dupPreviewSolution(+tr.dataset.i);
    tr.ondblclick = () => { dupPreviewSolution(+tr.dataset.i); dupConfirmSelection(); };
  });
  panel.hidden = false;
  dupPreviewSolution(0);
}

// Aperçu d'une solution sur la grille (à la place du top), + sélection de la ligne.
function dupPreviewSolution(i) {
  const sols = state._dupSols; if (!sols || !sols[i]) return;
  state._dupSel = i;
  state.board = applyMove(state._dupBaseBoard.map(r => r.slice()), sols[i].move);
  state.lastPlaced = computeLastPlacedCells(state._dupBaseBoard, sols[i].move);
  renderBoard();
  const panel = document.getElementById("dupTopPicker");
  if (panel) panel.querySelectorAll("tr[data-i]").forEach(tr =>
    tr.classList.toggle("selected", +tr.dataset.i === i));
}

// Déplacement clavier de la sélection (↑/↓).
function dupMoveSelection(delta) {
  if (!state._dupSols) return;
  const n = state._dupSols.length;
  dupPreviewSolution((state._dupSel + delta + n) % n);
  // Garder la ligne visible.
  const tr = document.querySelector(`#dupTopPicker tr[data-i="${state._dupSel}"]`);
  if (tr) tr.scrollIntoView({ block: "nearest" });
}

// Validation de la sélection (Entrée) : on pose le top choisi et on enchaîne.
function dupConfirmSelection() {
  if (!state._dupSols) return;
  const chosen = state._dupSols[state._dupSel].move;
  state.board = state._dupBaseBoard.map(r => r.slice());   // restaurer avant pose officielle
  state._dupSols = null; state._dupBaseBoard = null;
  const panel = document.getElementById("dupTopPicker");
  if (panel) panel.hidden = true;
  finishDuplicateMove(chosen);
}

function validate() {
  if (state.paused && state.started) return;   // en pause : rien ne se valide (le chrono est arrêté)
  // Tirage manuel en cours : « ✓ » valide le tirage (et lance le chrono).
  if (state._drawPhase) { confirmManualDraw(); return; }
  if (state._coupClos && state.started) return;   // top déjà révélé : le tirage suivant arrive
  if (state.live && (state.live.frozen || state.live.awaiting)) {
    showTransientError(state.live.awaiting ? "Pas encore de tirage" : "Temps écoulé",
      state.live.awaiting ? "Le prochain tirage n'est pas encore publié par la FFSc."
                          : "Ton mot est retenu, on attend le top officiel.");
    return;
  }
  ensureTopReady();
  if (!state.pending.length) {
    showTransientError("Rien à valider", "Place d'abord des lettres sur la grille.");
    return;
  }
  // Tirage complétif : joker et dé dans le même mot → on garde la répartition la plus payante.
  if (currentMode().lettreChoix) optimiseDeJoker();
  // Reconstituer le coup (mot principal dans la direction)
  const move = buildMoveFromPending();
  if (!move) {
    showTransientError("Pose invalide", "Les lettres doivent être alignées et contiguës.");
    return;
  }
  const mode = currentMode();
  // Voyelles : consonnes épuisées → jokers (place optimisée par bestJokerVariant).
  const erreurJokers = placeJokersVoyelles(move);
  if (erreurJokers) { showTransientError("Consonnes insuffisantes", erreurJokers); return; }
  // Mode Horizontal/Vertical : un mot validé dans le MAUVAIS sens compte 0
  // (gros panneau « changement de sens » clignotant pour alerter le joueur).
  if (mode.alternateDir) {
    const forcedDir = state.moveNo % 2 === 1 ? "H" : "V";
    if (move.dir !== forcedDir) {
      flashDirectionWarning();
      clearPending(); state.cursor = null; renderBoard(); renderRack();
      showFeedback("miss", "↻ Mauvais sens — ce coup compte 0",
        `Sens imposé ce coup : ${forcedDir === "H" ? "horizontal ↔" : "vertical ↕"}`);
      return;
    }
  }
  // Joker payant : le joker ne peut valoir qu'une lettre restée sur le chevalet (reliquat).
  if (jokerReliquatActif() && move.blanks?.length) {
    const reliquat = state.rack.filter(t => !t.used).map(t => t.letter);
    const L = jokerHorsReliquat(move, reliquat);
    if (L) {
      flashInvalidWord(`Le joker ne peut remplacer qu'une lettre du reliquat : pas de ${L} parmi les lettres qui te restent.`,
        state.pending.filter(p => p.isBlank).map(p => ({ r: p.row, c: p.col })));
      return;
    }
  }
  // ===== Mode DUPLICATE : on ne révèle PAS le top, on ne valide PAS le coup
  // immédiatement. On retient le dernier mot validé (son score réel à l'endroit
  // posé) ; le passage au coup suivant se fait à la fin du chrono. =====
  if (playMode() === "duplicate") { validateDuplicate(move, mode); return; }
  const topMv = state.topMove?.move;
  // ===== Premier coup : valorisation INDÉPENDANTE de la position =====
  // Au 1er coup, le plateau est vide : n'importe quel mot valide peut être placé
  // de plein de façons à travers le centre. On valorise donc le mot tapé à son
  // MEILLEUR placement possible (toute position/orientation), où qu'il ait été
  // saisi — pas besoin de toucher l'étoile.
  //   • si cet optimum atteint le score du top → c'est le top (ou un isotop) :
  //     on enchaîne ;
  //   • sinon → c'est un essai valorisé à son optimum (ex. HEURE = 24 pts en H4),
  //     enregistré comme « meilleur essai » sans pénalité de position.
  if (state.moveNo === 1 && topMv && state.topMove && !mode.dualTop) {
    const topScore = state.topMove.score;
    const rackLetters = state.rack.map(t => t.letter);
    const allMoves = findTop(state.board, rackLetters, state.dict, {
      all: true, maxTilesUsed: mode.maxPlayed, bonuses: mode.bonuses,
      jokerPays: mode.jokerPays, layout: state.boardLayout, freeCons: mode.voyelles, jokerReliquat: jokerReliquatActif(), choixLettres: choixLettres(),
      consAvail: consonnesLimitees() ? consonnesDisponibles(state.board) : null,
      jokersAvail: jokersDisponibles(state.board),
    }) || [];
    const sameWord = allMoves.filter(c => c.move.word === move.word);
    if (sameWord.length) {
      const best = sameWord.reduce((a, b) => (b.score > a.score ? b : a));
      paquesDecouvre(best.move);   // Pâques : œufs sur les cases du mot (placement retenu)
      if (best.score >= topScore) {
        // Mot du top ou isotop (même score que le top) → validé, on enchaîne.
        notePlaced(state.pending.length);
        recordMove({ status: "top", playerScore: topScore, playedWord: move.word, playedMove: best.move });
        hideTopFeedback();
        placeTopAndAdvance(topScore, move.word, topScore, best.move);
        nextMove();
        return;
      }
      // Mot valide sous le top → valorisé à son optimum (meilleur essai), sans
      // exiger qu'il touche le centre ni qu'il soit posé à l'emplacement optimal.
      if (!state.bestAttempt || best.score > state.bestAttempt.score) {
        state.bestAttempt = { word: move.word, score: best.score, move: best.move };
        if (noelEnCours()) saveTrainingState();
      }
      notePlaced(state.pending.length);
      const startR = move.row, startC = move.col;
      clearPending();
      state.cursor = { row: startR, col: startC, dir: move.dir };
      renderBoard();
      renderRack();
      const b = state.bestAttempt;
      const optPos = posLabel(best.move);   // placement optimum (indépendant de la saisie)
      const isNewBest = b.word === move.word && b.score === best.score;
      const line = isNewBest
        ? `<strong>${wLink(move.word)}</strong> — <strong>${best.score}</strong> pts en ${optPos}`
        : `<strong>${wLink(move.word)}</strong> — ${best.score} pts en ${optPos}<br>${bestAttemptHTML()}`;
      hideTopFeedback();
      showFeedback("miss", line, "");
      return;
    }
    // Mot introuvable comme 1er coup (hors dico ou tirage insuffisant) → on laisse
    // la validation normale ci-dessous signaler l'erreur (flash « mot invalide »).
  }
  // Règle FFSC : si le joker a un homonyme (même lettre) dans le mot, on permute
  // automatiquement vers la combinaison la plus avantageuse en points.
  const result = bestJokerVariant(state.board, move, state.dict, { bonuses: mode.bonuses, jokerPays: mode.jokerPays, layout: state.boardLayout });
  // bestJokerVariant peut avoir modifié move.blanks ; on relit ici.
  if (result.errors.length) {
    // Coup invalide : on flash le mot en rouge sur le plateau (1s), puis on
    // renvoie les tuiles au chevalet et on restaure le message précédent.
    flashInvalidWord(result.errors.join("<br>"), result.invalidCells);
    return;
  }
  // Vérification mode 7sur8 / 7et8 / 789 / Gigogne : nb de tuiles posées
  if (result.placed.length > maxPlayedNow()) {
    showTransientError(`Trop de lettres posées (max ${maxPlayedNow()})`, `Le mode ${mode.label} limite à ${maxPlayedNow()} lettres jouées par coup.`);
    return;
  }
  // Mode Voyelles : budget de consonnes = maxPlayed − nb de voyelles du tirage
  // (le chevalet fait 7 « cases » : voyelles + consonnes libres). Ex. 5 voyelles
  // → au plus 2 consonnes. On compte les consonnes NOUVELLES posées (Y compris).
  if (mode.voyelles) {
    const budget = Math.max(0, maxPlayedNow() - state.rack.length);
    const consPlayed = state.pending.filter(p => !VOWELS_NO_Y.has(p.letter)).length;
    if (consPlayed > budget) {
      showTransientError(`Trop de consonnes (max ${budget})`,
        `Avec ${state.rack.length} voyelles, tu peux ajouter au plus ${budget} consonne${budget > 1 ? "s" : ""}.`);
      return;
    }
  }
  // Mode Snake : le coup doit prolonger le serpent (s'accrocher à une extrémité ;
  // les mots croisés latéraux sont permis), sinon « non accepté ».
  if (mode.snake && !snakeMoveLegal(state.board, state.snakeEnds, move)) {
    flashInvalidWord("Ce coup ne continue pas le serpent 🐍 — non accepté", result.placed || []);
    return;
  }
  paquesDecouvre(move);   // Pâques : tout mot valide découvre les œufs des cases qu'il couvre
  // Mode Top/sous-top : on cherche le top ET le sous-top (gestion dédiée).
  if (mode.dualTop) { handleDualValidate(move, result); return; }
  // Comparer au top
  const topScore = state.topMove?.score || 0;
  const topWord = state.topMove?.move.word || "?";
  const diff = result.score - topScore;
  // Exception 1er coup : accepter le top même si la position n'est pas optimale
  const isFirstMoveTopWord = state.moveNo === 1 && move.word === topWord;
  // Exception joker : même mot + même position que le top mais joker à un autre
  // emplacement (lettre dupliquée) → on accepte comme top.
  const isSameAsTopButJokerElsewhere = topMv &&
    move.word === topMv.word &&
    move.row === topMv.row &&
    move.col === topMv.col &&
    move.dir === topMv.dir;
  notePlaced(result.placed?.length || state.pending.length);
  if (result.score === topScore || isFirstMoveTopWord || isSameAsTopButJokerElsewhere) {
    // TOP trouvé
    recordMove({ status: "top", playerScore: topScore, playedWord: move.word, playedMove: move });
    hideTopFeedback();  // efface le top du coup précédent dès validation
    placeTopAndAdvance(topScore, move.word, topScore, move);
    nextMove();
  } else {
    // Miss : on garde la trace du meilleur essai
    if (!state.bestAttempt || result.score > state.bestAttempt.score) {
      state.bestAttempt = { word: move.word, score: result.score, move };
      if (noelEnCours()) saveTrainingState();   // Noël : « son maximum » est gardé s'il quitte la page
    }
    const startR = move.row, startC = move.col;
    clearPending();
    state.cursor = { row: startR, col: startC, dir: move.dir };
    // Avancer le curseur au-delà des cases occupées (committées)
    let guard = 0;
    while (isOccupied(state.cursor.row, state.cursor.col) && guard++ < BOARD_SIZE) {
      const before = { row: state.cursor.row, col: state.cursor.col };
      advanceCursor();
      if (state.cursor.row === before.row && state.cursor.col === before.col) {
        // bout du plateau atteint
        state.cursor = null;
        break;
      }
    }
    renderBoard();
    renderRack();
    const best = state.bestAttempt;
    const curPos = ` en ${posLabel(move)}`;
    const isNewBest = best.word === move.word && best.score === result.score;
    const bestLine = isNewBest
      ? `<strong>${wLink(move.word)}</strong> — <strong>${result.score}</strong> pts${curPos}`
      : `<strong>${wLink(move.word)}</strong> — ${result.score} pts${curPos}<br>${bestAttemptHTML()}`;
    hideTopFeedback();  // efface le top du coup précédent dès validation
    showFeedback("miss", bestLine, "");
  }
}

// Règle FFSC : pour chaque joker du coup, si la lettre qu'il représente apparaît
// aussi en tant que vraie tuile dans le mot (parmi les tuiles posées), on essaie
// les permutations joker ↔ vraie tuile et on retient le placement qui maximise
// le score. Mute move.blanks vers la meilleure variante.
function bestJokerVariant(board, move, dict, opts) {
  const blanks = move.blanks || [];
  let best = scoreMove(board, move, dict, opts);
  if (!blanks.length || best.errors.length) return best;
  const dr = move.dir === "V" ? 1 : 0;
  const dc = move.dir === "H" ? 1 : 0;
  // Positions des tuiles nouvellement posées (par index dans le mot)
  const placedIdx = [];
  const casesBJ = casesMot(move);
  for (let i = 0; i < move.word.length; i++) {
    const [r, c] = casesBJ[i] || [move.row + i * dr, move.col + i * dc];
    if (!board[r][c]) placedIdx.push(i);
  }
  let bestBlanks = blanks.slice();
  for (const b of blanks) {
    const letter = move.word[b];
    for (const i of placedIdx) {
      if (i === b) continue;
      if (move.word[i] !== letter) continue;
      if (bestBlanks.includes(i)) continue;
      const trial = bestBlanks.filter(x => x !== b).concat([i]).sort((a, b) => a - b);
      const trialMove = { ...move, blanks: trial };
      const r = scoreMove(board, trialMove, dict, opts);
      if (r.errors.length === 0 && r.score > best.score) {
        best = r;
        bestBlanks = trial;
      }
    }
  }
  move.blanks = bestBlanks;
  return best;
}

// Coup invalide : fait clignoter les tuiles posées en rouge pendant 1s puis les
// renvoie au chevalet. Affiche le meilleur essai en cours s'il existe,
// sinon conserve le feedback précédent tel quel.
function flashInvalidWord(detail, invalidCells) {
  sonHalloween.rire();   // thème Halloween : « Ah ah ah ah ! »
  ambianceNoel()?.rate();   // thèmes Noël / No Hell : « Ho ! Ho ! Ho ! »
  state.moveInvalidCount++;  // compteur de mots hors dico
  // Point de départ de la saisie + direction → on y replace le curseur pour que
  // le joueur puisse reprendre immédiatement (ex. AXAO raté en B2 → curseur B2).
  const ps = [...state.pending];
  let startCell = null, dir = state.cursor?.dir || "H";
  if (ps.length) {
    const sameRow = ps.every(p => p.row === ps[0].row);
    dir = sameRow ? "H" : "V";
    startCell = ps.slice().sort((a, b) => dir === "H" ? a.col - b.col : a.row - b.row)[0];
  }
  // Mémoriser le feedback courant (barre verte du top / consigne) pour le restaurer.
  const fb = $("#feedback");
  const prevHTML = fb.innerHTML, prevClass = fb.className, prevHidden = fb.hidden;
  // Mémoriser ce qu'il faudra restaurer si le flash arrive à son terme sans action.
  state._invalidFlashRestore = { html: prevHTML, cls: prevClass, hidden: prevHidden };

  // 1) SURBRILLANCE ROUGE du/des mot(s) fautif(s) — uniquement si les effets de
  //    grille sont activés (même préférence que la mise en évidence du top).
  const gridEffects = state.settings.highlightTop !== false;
  state.invalidCells = (gridEffects && invalidCells && invalidCells.length) ? invalidCells : [];
  if (gridEffects && !state.invalidCells.length) state.pending.forEach(p => p.invalid = true);
  clearTimeout(state._errorTimeout);
  clearTimeout(state._flashTimer);
  state._invalidFlash = true;

  // 2) Curseur TOUJOURS ACTIF : on le repositionne au départ du mot tout de
  //    suite ; il reste visible et déplaçable PENDANT toute la durée du flash
  //    (et après). Les tuiles rouges restent visibles tant que le joueur n'agit
  //    pas ; la moindre action (clic, frappe, retour, swipe) annule le flash
  //    immédiatement (cf. clearInvalidFlash) et s'exécute sans latence.
  //    Fallback : si le départ n'a pas pu être déterminé, on garde le curseur
  //    courant (jamais de désactivation).
  if (startCell) state.cursor = { row: startCell.row, col: startCell.col, dir };
  else if (!state.cursor && ps.length) state.cursor = { row: ps[0].row, col: ps[0].col, dir };
  renderBoard();
  showFeedback("error", "Coup invalide", detail);

  // 3) Filet : si le joueur ne fait rien, on nettoie après un court délai.
  //    Le curseur n'est PAS effacé par ce nettoyage → il reste actif ensuite.
  state._flashTimer = setTimeout(() => {
    if (!clearInvalidFlash()) return;
    renderRack();
    renderBoard();
    restorePersistentFeedback();   // meilleur essai (avec position) ou repère
  }, 350);
}

// Annule le flash "mot faux" en cours : retire les tuiles rouges et libère les
// cases, SANS rendu (l'appelant rend). Retourne true si un flash était actif.
// Appelé par toute interaction de saisie → le curseur reste actif pendant le flash.
function clearInvalidFlash() {
  if (!state._invalidFlash) return false;
  state._invalidFlash = false;
  clearTimeout(state._flashTimer);
  state.pending.forEach(p => delete p.invalid);
  state.invalidCells = [];
  clearPending();
  return true;
}

function buildMoveFromPending() {
  if (enCube()) return buildMoveFromPendingGeo();
  const ps = [...state.pending];
  // déterminer la direction d'après l'alignement
  const allSameRow = ps.every(p => p.row === ps[0].row);
  const allSameCol = ps.every(p => p.col === ps[0].col);
  if (!allSameRow && !allSameCol) return null;
  // Cas particulier : une seule tuile posée → la direction H/V est ambiguë
  // tant qu'on ne regarde pas les lettres voisines. Si on a un voisin
  // vertical (au-dessus ou en-dessous) mais pas horizontal, on doit jouer
  // verticalement. Idem inverse.
  let dir;
  if (ps.length === 1) {
    const p = ps[0];
    const has = (r, c) => r >= 0 && c >= 0 && r < BOARD_SIZE && c < BOARD_SIZE && !!state.board[r][c];
    const vNeighbor = has(p.row - 1, p.col) || has(p.row + 1, p.col);
    const hNeighbor = has(p.row, p.col - 1) || has(p.row, p.col + 1);
    if (vNeighbor && !hNeighbor) dir = "V";
    else if (hNeighbor && !vNeighbor) dir = "H";
    else dir = state.cursor?.dir || "H";   // ambigu ou seule sur le plateau : on prend la direction du curseur
  } else {
    dir = allSameRow ? "H" : "V";
  }
  // tri par axe progressif
  ps.sort((a,b) => dir === "H" ? a.col - b.col : a.row - b.row);
  // étendre le mot en prenant les lettres committed avant le 1er pending et entre les pending
  const dr = dir === "V" ? 1 : 0;
  const dc = dir === "H" ? 1 : 0;
  let startR = ps[0].row, startC = ps[0].col;
  // remonter tant que case précédente est committed
  while (true) {
    const pr = startR - dr, pc = startC - dc;
    if (pr < 0 || pc < 0) break;
    if (!state.board[pr][pc]) break;
    startR = pr; startC = pc;
  }
  // construire le mot complet en avançant
  let r = startR, c = startC;
  let word = "";
  const blanks = [];
  const pendingMap = new Map(ps.map(p => [`${p.row},${p.col}`, p]));
  let idx = 0;
  while (r < BOARD_SIZE && c < BOARD_SIZE) {
    const committed = state.board[r][c];
    const pending = pendingMap.get(`${r},${c}`);
    if (committed) {
      word += committed.letter;
      if (committed.isBlank) blanks.push(idx);
    } else if (pending) {
      word += pending.letter;
      if (pending.isBlank) blanks.push(idx);
    } else {
      break; // trou → fin du mot principal
    }
    r += dr; c += dc;
    idx++;
  }
  // vérifier qu'il n'y a pas de trou : tous les pending sont dans le mot construit
  for (const p of ps) {
    if (!word.includes("")) { /* dummy */ }
  }
  // s'il y a un trou (pending qui n'est pas dans la chaîne), invalide
  const builtPositions = new Set();
  let rr = startR, cc = startC;
  for (let i = 0; i < word.length; i++) {
    builtPositions.add(`${rr},${cc}`);
    rr += dr; cc += dc;
  }
  for (const p of ps) {
    if (!builtPositions.has(`${p.row},${p.col}`)) return null;
  }
  return { word, row: startR, col: startC, dir, blanks };
}

/** Version « géométrie » (grille cube : lignes qui bouclent, murs) : on part d'une lettre posée,
 *  on recule tant que la case précédente est occupée, puis on lit le mot en avançant. */
function buildMoveFromPendingGeo() {
  const ps = [...state.pending];
  if (!ps.length) return null;
  const allSameRow = ps.every(p => p.row === ps[0].row);
  const allSameCol = ps.every(p => p.col === ps[0].col);
  if (!allSameRow && !allSameCol) return null;
  const occupe = (r, c) => !!state.board[r][c];
  let dir;
  if (ps.length === 1) {
    const p = ps[0];
    const a = (dr, dc) => { const n = voisine(p.row, p.col, dr, dc); return n && occupe(n[0], n[1]); };
    const vN = a(-1, 0) || a(1, 0), hN = a(0, -1) || a(0, 1);
    dir = vN && !hN ? "V" : hN && !vN ? "H" : (state.cursor?.dir || "H");
  } else dir = allSameRow ? "H" : "V";
  const dr = dir === "V" ? 1 : 0, dc = dir === "H" ? 1 : 0;
  const pendingMap = new Map(ps.map(p => [`${p.row},${p.col}`, p]));
  const plein = (r, c) => occupe(r, c) || pendingMap.has(`${r},${c}`);
  let [sr, sc] = [ps[0].row, ps[0].col];
  for (let k = 0; k < LONGUEUR_MAX; k++) { const n = voisine(sr, sc, -dr, -dc); if (!n || !plein(n[0], n[1]) || (n[0] === ps[0].row && n[1] === ps[0].col)) break; [sr, sc] = n; }
  let word = ""; const blanks = [], vus = new Set();
  let cur = [sr, sc];
  while (cur && plein(cur[0], cur[1]) && word.length < LONGUEUR_MAX) {
    const k = `${cur[0]},${cur[1]}`; if (vus.has(k)) break; vus.add(k);
    const t = state.board[cur[0]][cur[1]] || pendingMap.get(k);
    if (t.isBlank) blanks.push(word.length);
    word += t.letter;
    cur = voisine(cur[0], cur[1], dr, dc);
  }
  if (ps.some(p => !vus.has(`${p.row},${p.col}`))) return null;
  return { word, row: sr, col: sc, dir, blanks };
}

// Place le TOP sur le plateau, retire ses lettres du chevalet,
// met à jour score/négatif selon le score du joueur (0 si rien tenté).
// Gère le mode joker (remplacement par la lettre du sac si possible).
function placeTopAndAdvance(playerScore, playedWord = null, playedScore = null, playedMove = null) {
  ensureTopReady();
  const tm = state.topMove;
  if (!tm) return;
  const { word, row, col, dir, blanks } = tm.move;
  const dr = dir === "V" ? 1 : 0;
  const dc = dir === "H" ? 1 : 0;
  // Identifier les lettres NOUVELLEMENT posées par le top
  const newLetters = [];
  const lastPlaced = [];
  let jokerUsedAsLetter = null;
  let jokerCellIdx = -1;
  let jokerWordIdx = -1;
  const casesTop = casesMot(tm.move);
  for (let i = 0; i < word.length; i++) {
    const [r, c] = casesTop[i];
    if (!state.board[r][c]) {
      const isBlank = blanks.includes(i);
      newLetters.push({ letter: word[i], isBlank });
      lastPlaced.push({ row: r, col: c });
      if (isBlank && jokerUsedAsLetter === null) {
        jokerUsedAsLetter = word[i];
        jokerCellIdx = lastPlaced.length - 1;
        jokerWordIdx = i;
      }
    }
  }
  state.lastPlaced = lastPlaced;
  // Toutes les cases du mot top, pour dessiner le contour bleu nuit.
  state.lastTopCells = casesTop.map(([r, c]) => ({ row: r, col: c }));
  if (enCube()) montreSurCube(casesTop);   // cube : on tourne pour montrer le top
  // Le contour du top PERSISTE jusqu'à ce que le joueur clique sur la grille
  // (cf. clearTopHighlight()). Plus d'effacement automatique au bout de 1,5 s.
  if (topWordTimer) { clearTimeout(topWordTimer); topWordTimer = null; }

  // Snake : mettre à jour les extrémités du serpent avant d'appliquer le top.
  if (currentMode().snake) state.snakeEnds = snakeEndpointsAfter(state.snakeEnds, state.board, tm.move);
  // Appliquer le top au plateau
  state.board = applyMove(state.board, tm.move);

  // Lettre cachée : retourner un jeton présent APRÈS ce coup (les lettres du 1er
  // coup deviennent candidates → masquage dès le 2e coup). On exclut les jetons
  // au croisement de deux mots et ceux déjà masqués.
  if (currentMode().lettrecachee) {
    if (!state.hiddenCells) state.hiddenCells = new Set();
    if (state.prepared) {
      // Tournoi : case fixée à la génération (même pour tous).
      const cur = state.prepared.moves[state.preparedIdx];
      if (cur && cur.hidden) state.hiddenCells.add(`${cur.hidden.row},${cur.hidden.col}`);
    } else {
      // Entraînement : un jeton présent, non croisé, non encore masqué.
      const occ = [];
      for (let r = 0; r < state.board.length; r++)
        for (let c = 0; c < state.board[r].length; c++) {
          const k = `${r},${c}`;
          if (state.board[r][c] && !state.hiddenCells.has(k) && !isCrossingCell(state.board, r, c)
              && wordHiddenCount(state.board, r, c, state.hiddenCells) < 2)
            occ.push(k);
        }
      if (occ.length) state.hiddenCells.add(occ[Math.floor(Math.random() * occ.length)]);
    }
  }

  // Mode joker (règle FFSC 3.8.1) : si le top utilise le joker, tenter le
  // remplacement par la lettre adéquate si elle est encore dans le sac.
  // UNIQUEMENT en entraînement (où state.bag est suivi). En pré-tiré (tournoi/puzzle),
  // state.bag n'est PAS décrémenté → on ferait de faux remplacements ; les `blanks`
  // stockés encodent déjà la décision réelle prise à la génération.
  // Remplacement réussi → joker recyclé, state.spareJokers inchangé.
  // Remplacement impossible → joker posé définitivement, state.spareJokers--.
  if (!state.prepared && !state.isPuzzle &&
      effJoker() && jokerUsedAsLetter !== null && state.spareJokers > 0) {
    if (state.bag[jokerUsedAsLetter] > 0) {
      state.bag[jokerUsedAsLetter]--;
      const cell = lastPlaced[jokerCellIdx];
      state.board[cell.row][cell.col] = { letter: jokerUsedAsLetter, isBlank: false };
      // Amender l'historique : retirer cet index de blanks pour que la review
      // affiche bien une lettre normale (et pas un joker rouge).
      const last = state.history[state.history.length - 1];
      if (last?.top?.blanks) {
        last.top.blanks = last.top.blanks.filter(b => b !== jokerWordIdx);
      }
      // joker recyclé → state.spareJokers inchangé
    } else {
      state.spareJokers--;  // joker posé définitivement, lettre épuisée du sac
    }
  }
  // En mode pré-tiré/puzzle, le chevalet est réinitialisé depuis les données
  // stockées au début de chaque coup (nextMove) — pas besoin de le modifier ici.
  // En entraînement, retirer les lettres posées par le top du chevalet.
  if (!state.prepared && !state.isPuzzle) {
    for (const nl of newLetters) {
      let idx = -1;
      if (nl.isBlank) {
        idx = state.rack.findIndex(t => t.letter === "?");
      } else {
        idx = state.rack.findIndex(t => t.letter === nl.letter);
        // Tirage complétif : lettre absente du chevalet → celle du dé, prise dans le sac.
        if (idx === -1 && currentMode().lettreChoix && (state.bag[nl.letter] || 0) > 0) { state.bag[nl.letter]--; continue; }
        if (idx === -1) idx = state.rack.findIndex(t => t.letter === "?");
      }
      if (idx !== -1) state.rack.splice(idx, 1);
    }
  }
  // Mémoriser le top pour l'afficher en zone C au début du coup suivant
  state.lastTop = { word: tm.move.word, row: tm.move.row, col: tm.move.col, dir: tm.move.dir, score: tm.score, playedWord, playedScore, playedMove };

  // Score. En Top/sous-top, la référence (le « maximum ») est top + sous-top.
  const refScore = (currentMode().dualTop && state.subTop) ? (tm.score + state.subTop.score) : tm.score;
  const bonusOeufs = POINTS_OEUF * (state.oeufsCoup || 0);   // Pâques : œufs trouvés pendant ce coup
  state.oeufsCoup = 0;
  state.totalScore += playerScore + bonusOeufs;
  state.sumNeg += (playerScore - refScore) + bonusOeufs;
  // Nettoyage. On NE supprime PAS le curseur : il reste visible pour permettre
  // une navigation 100% clavier sans avoir à recliquer après chaque validation.
  // S'il atterrit sur une case maintenant occupée, on l'avance après nextMove.
  state.pending = [];
  state.bestAttempt = null;
  state._dual = null;   // réinitialise le suivi top/sous-top pour le coup suivant
  state.moveInvalidCount = 0;
  state.moveMaxPlaced = 0;
  state.moveNo++;
  state._coupClos = true;   // jusqu'au prochain tirage (startMoveTimer)
  if (state.prepared) state.preparedIdx++;
  if (partieMortEnCours()) saveTrainingState();   // tournoi de la Mort : progression enregistrée
  state._entreCoups = true;
  if (noelEnCours()) saveTrainingState();         // tournoi de Noël : enregistré à chaque coup
  renderInfo();
  // Redessiner la grille immédiatement : indispensable pour le DERNIER coup, où
  // nextMove() enchaîne directement sur endGame() (modale) sans passer par le
  // renderBoard() habituel — sinon le dernier coup ne s'affiche jamais.
  if (enCube()) curseurSurFaceDuTop(casesTop);
  renderBoard();
}

function revealTop() {
  if (state._coupClos) return;   // top déjà révélé : le tirage suivant arrive
  if (state.paused) return;   // en pause (ex. pause différée entre deux coups) : pas de « Voir le top »
  if (!state.started) {
    flashFeedback("error", "Partie non démarrée", "Appuie sur ✓ ou « Démarrer » pour lancer la partie.");
    return;
  }
  // En duplicate, « Voir le top » termine le coup (sélection du top puis suivant),
  // sans pénalité de temps — utile notamment si le chrono est illimité.
  if (state.live) { liveTimeUp(); return; }   // direct : le top n'est pas encore connu
  if (playMode() === "duplicate") { stopMoveTimer(); duplicateChronoEnd(); return; }
  ensureTopReady();
  if (!state.topMove) return;
  // Nouveau principe : révéler le top « coûte » le temps restant du coup, comme si
  // le joueur avait attendu la fin du minuteur. Ex. 120 s/coup, clic à 30 s → +90 s ;
  // clic à 117 s → +3 s. Temps illimité (timePerMove = 0) → aucune pénalité.
  if (state.settings.timePerMove > 0) {
    state.chronoPenalty += Math.max(0, state.moveTimeLeft || 0);
  }
  // Évaluer le pending courant
  let pendingScore = 0;
  let pendingWord = null;
  if (state.pending.length) {
    const move = buildMoveFromPending();
    if (move) {
      const r = scoreMove(state.board, move, state.dict, { bonuses: currentMode().bonuses, jokerPays: currentMode().jokerPays, layout: state.boardLayout });
      if (!r.errors.length) { pendingScore = r.score; pendingWord = move.word; }
    }
  }
  // On retient le meilleur entre le pending et le bestAttempt accumulé
  let playerScore = pendingScore;
  let playedWord = pendingWord;
  if (state.bestAttempt && state.bestAttempt.score > playerScore) {
    playerScore = state.bestAttempt.score;
    playedWord = state.bestAttempt.word;
  }
  const tm = state.topMove;
  // Construire le playedMove pour avoir les coordonnées dans la barre jaune
  // Priorité : pending courant, sinon move stocké dans bestAttempt
  let playedMoveObj = state.pending.length ? buildMoveFromPending() : null;
  if (!playedMoveObj && state.bestAttempt?.move) playedMoveObj = state.bestAttempt.move;
  recordMove({ status: "giveup", playerScore, playedWord, playedMove: playedMoveObj });
  placeTopAndAdvance(playerScore, playedWord || null, playerScore || null, playedMoveObj);
  renderBoard();   // afficher immédiatement la surbrillance du mot top
  // Pas de showFeedback ici : showLastTopFeedback (appelé par nextMove) affichera
  // les deux barres verte + jaune avec toutes les infos.
  enchaine();
}

// Enregistre un coup dans l'historique (pour la feuille de route)
function recordMove({ status, playerScore, playedWord = null, playedMove = null, dual = null }) {
  // Thème Noël : grelots quand on trouve le top (un scrabble a déjà eu son traîneau).
  if (status === "top" && state.moveMaxPlaced < 7) ambianceNoel()?.grelots();
  // Garde-fou pré-tiré : une fois TOUS les coups stockés consommés, la partie est
  // finie — on n'enregistre plus rien (évite un « coup fantôme » en trop, ex. une
  // pause juste après le dernier coup qui, à la reprise, présentait un 24e coup
  // dupliquant le top et comptant 0). Le vrai dernier coup est enregistré AVANT
  // l'incrément de preparedIdx, donc il passe (idx < length).
  if (state.prepared && state.preparedIdx >= (state.prepared.moves?.length || 0)) {
    stopMoveTimer();
    return;
  }
  const tm = state.topMove;
  let timeMs = stopMoveTimer();
  // Le temps d'un coup ne peut pas dépasser le temps max imparti : on plafonne
  // (le minuteur peut se déclencher un poil en retard, ou l'appareil se mettre en
  // veille → performance.now() continue d'avancer). Ex. 120 s/coup → 120,00 s max.
  if (state.settings.timePerMove > 0) {
    timeMs = Math.min(timeMs, state.settings.timePerMove * 1000);
  }
  // Mode Top/sous-top : référence = top + sous-top ; on stocke le détail (pour la review).
  const st = state.subTop;
  const refScore = (currentMode().dualTop && st) ? (tm?.score || 0) + st.score : (tm?.score || 0);
  state.history.push({
    moveNo: state.moveNo,
    rack: state.rack.map(t => t.letter).join(""),
    freshRack: !!state.currentRackFresh,
    kept: state.currentRackFresh ? "" : (state.currentKept || ""),
    top: tm ? {
      word: tm.move.word,
      score: tm.score,
      pos: posLabel(tm.move),
      row: tm.move.row, col: tm.move.col, dir: tm.move.dir,
      blanks: tm.move.blanks || [],
      words: tm.words || [],
      hadBonus: !!(currentMode().bonuses?.[tm.placedCount]),
    } : null,
    played: playedWord,
    playedPos: playedMove ? posLabel(playedMove) : null,
    // Meilleur nombre de jetons posés dans un mot VALIDE ce coup (même non-top,
    // même si finalement abandonné). Sert à savoir si le joueur a posé un
    // scrabble. v:2 marque ce nouveau format fiable (cf. "scrabbles ratés").
    placedCount: Math.max(state.moveMaxPlaced, playedMove ? state.pending.length : 0),
    gotBonus: playedMove ? !!(currentMode().bonuses?.[state.pending.length]) : false,
    playerScore,
    neg: playerScore - refScore,
    status,        // "top" | "giveup" | "timeout"
    invalidCount: state.moveInvalidCount,
    timeMs,
    // Top/sous-top : sous-top officiel + ce que le joueur a trouvé (pour la review).
    ...(currentMode().dualTop ? {
      subTop: st ? { word: st.move.word, score: st.score, pos: posLabel(st.move),
        row: st.move.row, col: st.move.col, dir: st.move.dir, blanks: st.move.blanks || [], words: st.words || [] } : null,
      dual: dual || null,
    } : {}),
    v: 2,
  });
  // Marathon : ce coup incrémente le streak s'il a été topé, sinon le remet à zéro.
  if (currentMode().marathon && state.marathon) marathonRegister(status === "top");
  // Pâques : œufs découverts pendant ce coup → +5 chacun (score du joueur et négatif).
  if (state.oeufsCoup) {
    const h = state.history[state.history.length - 1], bonus = POINTS_OEUF * state.oeufsCoup;
    h.oeufs = state.oeufsCoup; h.playerScore += bonus; h.neg += bonus;
  }
  // TopSping : top trouvé = point pour le joueur, sinon point pour le top.
  if (state.topsping && state.prepared) tsApresCoup(status === "top", state.history[state.history.length - 1]);
}

function posLabel(move) {
  if (enCube()) return posLabelCube(move);
  // Notation FFSC : horizontal = "H8" (lettre puis nombre), vertical = "8H"
  const letter = ROW_LETTERS[move.row];
  const num = move.col + 1;
  return move.dir === "H" ? `${letter}${num}` : `${num}${letter}`;
}

// Affiche le top du coup qui vient de finir en zone C (fond vert).
// Affiche le top du coup précédent en barre verte (#feedbackTop).
// La barre jaune joueur (#feedback) est effacée (nouveau coup, pas encore d'essai).
function showLastTopFeedback() {
  if (!state.lastTop) { hideFeedback(); hideTopFeedback(); return; }
  const { word, score, playedWord, playedScore, playedMove } = state.lastTop;
  showTopFeedback(word, score, posLabel(state.lastTop));  // barre verte : top de la position
  // Barre jaune : mot joué par le joueur (si disponible)
  if (playedWord) {
    const pos  = playedMove ? ` en ${posLabel(playedMove)}` : "";
    const pts  = playedScore != null ? ` — <strong>${playedScore}</strong> pts` : "";
    showFeedback("miss", `Mot validé : <strong>${wLink(playedWord)}</strong>${pts}${pos}`, "");
  } else {
    const div = $("#feedback");
    div.hidden = true; div.innerHTML = ""; div.className = "feedback";
  }
}

// ============================================================
//  Boucle de jeu : tirage + calcul top
// ============================================================
function nextMove() {
  clearTimeout(suiteTimer); suiteTimer = null;
  if (state._coupClos && state.pending.length) clearPending();   // lettres tapées pendant la transition
  // Nouveau tirage → on lève l'override manuel d'ordre : si le réglage
  // « Trier le chevalet (A→Z) » est actif, le nouveau chevalet se range à
  // nouveau automatiquement (sinon un seul déplacement manuel désactivait le
  // tri alpha pour tout le reste de la partie).
  state._tempUnsorted = false;
  if (state.topsping && state.prepared && tsAvantCoup()) return;   // TopSping : pauses, fin de match, coup suivant
  if (pauseDifferee() && state.pauseDemandee && state.prepared && state.started && state.chronoFinal == null
      && state.preparedIdx < (state.prepared.moves?.length || 0)) { pauseEntreCoups(); return; }
  // Marathon : dès que l'objectif de 42 tops consécutifs est atteint, victoire →
  // fin immédiate (le temps a été figé au coup gagnant).
  if (currentMode().marathon && state.marathon && state.marathon.reached) { endGame(); return; }
  // ===== Mode partie pré-tirée : lecture de partition =====
  // INVARIANT : en mode pré-tiré, l'état de la partie est 100 % déterminé
  // par les données stockées. À chaque coup :
  //   • state.rack   ← next.rack   (stocké à la génération)
  //   • state.topMove← next.top    (stocké à la génération)
  //   • state.board  ← accumulé uniquement via applyMove(tops) dans placeTopAndAdvance
  // Le coup du joueur n'affecte que son score — jamais le plateau ni le chevalet.
  if (state.prepared) {
    if (state.preparedIdx >= state.prepared.moves.length) {
      if (state.live) { liveAwaitRack(); return; }   // direct : tirage pas encore publié
      endGame();
      return;
    }
    const next = state.prepared.moves[state.preparedIdx];
    // Marathon tournoi : frontière de sous-partie → on repart d'un plateau vide
    // (le compteur de streak, lui, est conservé). Le 1er coup de chaque sous-partie
    // (sauf la 1re) porte `newGame:true` (posé à la génération).
    if (next && next.newGame && currentMode().marathon) {
      state.board = grilleVide();
      state.hiddenCells = new Set();
      state.snakeEnds = null;
      state.lastPlaced = [];
      state.lastTopCells = [];
      state.moveNo = 1;   // n° de coup par sous-partie
      if (state.marathon) state.marathon.gameIdx++;
      updateMarathonHUD();
    }
    // Garde-fou : vérifier que le chevalet stocké est cohérent avec le mode.
    const rackStr = next.rack || "";
    const mode = currentMode();
    const expectedSize = mode.rackSize || 7;
    const hasJoker = rackStr.includes("?");
    if (!rackStr) {
      console.error("[nextMove] rack manquant au coup", state.preparedIdx, next);
    } else if (rackStr.length < expectedSize - 1) {
      // Tolérance -1 pour fin de partie (sac presque vide)
      console.warn("[nextMove] rack trop court:", rackStr, "attendu ≥", expectedSize - 1, "mode", state.prepared.mode);
    } else if (state.prepared.with_joker && !hasJoker) {
      console.warn("[nextMove] joker absent du chevalet en mode joker:", rackStr, "coup", state.preparedIdx + 1);
    }
    state.rack = rackStr.split("").map(L => ({ letter: L, used: false, id: nextTileId() }));
    state.currentRackFresh = !!next.freshRack;
    state.currentKept = next.freshRack ? "" : (next.kept || "");
    // DIAGNOSTIC : tracer le tirage RÉELLEMENT affiché vs la donnée stockée.
    // En tournoi, ces deux valeurs DOIVENT être identiques en permanence.
    diagLog("prepared_move", {
      idx: state.preparedIdx,
      moveNo: next.moveNo ?? null,
      storedRack: rackStr,
      topWord: next.top?.word ?? null,
      blanks: next.top?.blanks || [],
      freshRack: !!next.freshRack,
    });
    renderRack();
    // Garde-fou post-rendu : ce qui s'affiche (state.rack) doit correspondre
    // exactement au tirage stocké (next.rack). Une divergence ici est anormale
    // (elle ne devrait jamais arriver) → on loggue ET on réaligne sur le stocké.
    const displayed = state.rack.map(t => t.letter).join("");
    if (displayed !== rackStr) {
      diagLog("RACK_DIVERGENCE", { idx: state.preparedIdx, displayed, stored: rackStr });
      console.error(`[nextMove] divergence rack affiché "${displayed}" ≠ stocké "${rackStr}" — correction.`);
      state.rack = rackStr.split("").map(L => ({ letter: L, used: false, id: nextTileId() }));
      renderRack();
    }
    renderBoard();
    renderBag();           // sac affiché aussi en partie pré-tirée/tournoi
    // Si le dictionnaire n'est pas encore chargé, computeTop() échoue et topMove
    // resterait null → le mot joué ne serait pas reconnu comme top. On garde le
    // drapeau « à recalculer » ; ensureTopReady (validation / fin de chargement du
    // dico) réessaiera dès que possible.
    if (!computeTop()) {
      state._topPending = true;
      setTimeout(() => { if (state._topPending && computeTop()) { state._topPending = false; showLastTopFeedback(); } }, 0);
    }
    startMoveTimer();
    state._entreCoups = false;
    if (noelEnCours()) saveTrainingState();   // Noël : tirage vu → quitter maintenant fait perdre ce coup
    showLastTopFeedback();
    ensureCursorOnFreeCell();
    return;
  }

  // ===== GARDE-FOU CRITIQUE =====
  // À ce point, state.prepared est forcément null (le bloc tournoi ci-dessus
  // se termine par `return`). Si jamais on arrive ici avec state.prepared
  // défini, c'est un bug GRAVE (code périmé, branche fusionnée) : le tirage
  // aléatoire ne doit JAMAIS s'exécuter en mode tournoi. On loggue et on stoppe
  // au lieu de polluer la partie avec un tirage inventé.
  if (state.prepared) {
    diagLog("ILLEGAL_DRAW_IN_PREPARED", {
      preparedIdx: state.preparedIdx,
      moveNo: state.moveNo,
      build: BUILD_VERSION,
    });
    console.error("[CRITIQUE] tirage aléatoire tenté en mode tournoi — partie stoppée");
    endGame();
    return;
  }

  // ===== Mode entraînement (aléatoire) =====
  // Double joker infini : 5 lettres réelles (reliquat conservé, pioche libre) + 2
  // jokers à chaque tirage ; fin quand plus aucune lettre réelle (sac + chevalet).
  if (currentMode().infJoker) {
    state.rack = state.rack.filter(t => t.letter !== "?");
    // Fin quand on a posé la dernière voyelle OU consonne réelle (jokers infinis exclus).
    let djV = bagTotalVowels(state.bag), djC = bagTotalConsonants(state.bag);
    for (const t of state.rack) { if (VOWELS.has(t.letter)) djV++; else djC++; }
    if (djV === 0 || djC === 0) { endGame(); return; }
    const rackReal = state.rack.length;
    const needReal = Math.max(0, 5 - rackReal);
    const pool = [];
    for (const [l, n] of Object.entries(state.bag)) { if (l === "?") continue; for (let k = 0; k < n; k++) pool.push(l); }
    state.currentRackFresh = false;
    state.currentKept = state.rack.map(t => t.letter).join("");
    for (let k = 0; k < needReal && pool.length; k++) {
      const i = Math.floor(Math.random() * pool.length);
      const L = pool.splice(i, 1)[0];
      state.bag[L] = (state.bag[L] || 0) - 1;
      state.rack.push({ letter: L, used: false, id: nextTileId() });
    }
    state.rack.push({ letter: "?", used: false, id: nextTileId() }, { letter: "?", used: false, id: nextTileId() });
    for (const t of state.rack) t.used = false;
    renderRack(); renderBoard(); renderBag();
    startMoveTimer(); showLastTopFeedback(); ensureCursorOnFreeCell();
    state._topPending = true;
    setTimeout(() => { if (state._topPending && computeTop()) { state._topPending = false; endIfNoMove(); } }, 0);
    return;
  }

  // ===== Mode Voyelles (entraînement) =====
  // Tirage de voyelles seules (consommées du sac) ; consonnes libres à la saisie.
  // On retente tant qu'aucun coup n'est jouable ; fin quand plus assez de voyelles.
  if (currentMode().voyelles) {
    const bagSnap = { ...state.bag };
    let ok = false;
    for (let tries = 0; tries < 60; tries++) {
      state.bag = { ...bagSnap };
      const drawn = drawVowelRack(state.bag, state.moveNo);
      if (!drawn) { endGame(); return; }
      state.rack = drawn.map(L => ({ letter: L, used: false, id: nextTileId() }));
      state.currentRackFresh = true;
      state.currentKept = "";
      if (computeTop() && state.topMove) { ok = true; break; }
    }
    if (!ok) { endGame(); return; }
    state._dupLast = null;
    renderRack(); renderBoard(); renderBag();
    startMoveTimer(); showLastTopFeedback(); ensureCursorOnFreeCell();
    state._topPending = false;
    return;
  }

  // La partie ne s'arrête que quand IL N'Y A PLUS DE voyelles OU PLUS DE
  // consonnes dans l'UNION du sac ET du chevalet conservé du joueur.
  // → la partie continue même si le tirage est < 7 lettres, tant qu'on
  //   peut faire AU MOINS un mot.
  const remainingRackLetters = state.rack.filter(t => !t.used && t.letter !== "!").map(t => t.letter);
  let vAvail = bagTotalVowels(state.bag);
  let cAvail = bagTotalConsonants(state.bag);
  for (const L of remainingRackLetters) {
    if (L === "?") continue;
    if (VOWELS.has(L)) vAvail++; else cAvail++;
  }
  if (vAvail === 0 || cAvail === 0) {
    // Fin : dernière voyelle OU dernière consonne posée → fin, SAUF s'il reste un
    // joker (comble n'importe quel type) ou un Y (peut servir de consonne quand
    // c'est la dernière consonne qui manque). On continue tant qu'il n'est pas posé.
    // Joker payant (règle du reliquat) : le joker ne fait que doubler une lettre restante,
    // il ne remplace donc pas une voyelle ou une consonne manquante → il ne retarde pas la fin.
    const jokersInPool = jokerReliquatActif() ? 0 : (state.bag["?"] || 0)
      + remainingRackLetters.filter(l => l === "?").length;
    const ysInPool = (state.bag["Y"] || 0)
      + remainingRackLetters.filter(l => l === "Y").length;
    if (jokersInPool === 0 && ysInPool === 0) { endGame(); return; }
  }

  // ===== Tirage MANUEL (duplicate sans tirage auto) =====
  // Le joueur compose lui-même le chevalet en cliquant dans le sac ; on n'enchaîne
  // (chrono + calcul du top) qu'à la validation du tirage.
  if (manualDrawActive()) { beginManualDraw(); return; }

  // Compléter le chevalet selon le mode de partie (Gigogne : tirage croissant).
  const mode = currentMode();
  const targetSize = rackTargetNow();
  // Mode joker : si jokers actifs disponibles, on impose 1 joker dans le tirage
  const jokerInRack = state.rack.some(t => t.letter === "?");
  const forceJoker = effJoker() && state.spareJokers > 0 && !jokerInRack;
  const tirage = mode.tirage || targetSize;   // Tirage complétif : 6 lettres piochées + le dé
  const regularTarget = forceJoker ? tirage - 1 : tirage;

  // Gigogne (tirages courts, surtout au coup 1) : on RE-TIRE tant qu'aucun coup
  // n'est jouable, et on n'affiche le tirage qu'une fois une solution trouvée.
  const retryUntilPlayable = !!mode.gigogne;
  const bagSnap = { ...state.bag };
  const keptTiles = state.rack.filter(t => t.letter !== "!").map(t => ({ letter: t.letter, isBlank: !!t.isBlank }));
  let tries = retryUntilPlayable ? 120 : 1;
  let computed = false;
  while (tries-- > 0) {
    // (Re)partir de l'état d'avant tirage à chaque tentative.
    state.bag = { ...bagSnap };
    state.rack = keptTiles.map(t => ({ letter: t.letter, isBlank: t.isBlank, used: false, id: nextTileId() }));
    const kept = state.rack.map(t => t.letter);
    const result = drawForDuplicate(state.bag, kept, mode.cube ? coupRegleCube(state.moveNo) : state.moveNo, regularTarget, { minVowels: mode.minVowels, minCons: mode.minCons });
    if (result.failed) { endGame(); return; }
    state.bag = result.bag;
    if (result.fresh) state.rack = state.rack.filter(t => t.letter === "?");
    state.currentRackFresh = !!result.fresh;
    state.currentKept = result.fresh ? "" : kept.join("");
    for (const L of (result.drawn || [])) state.rack.push({ letter: L, used: false, id: nextTileId() });
    if (forceJoker) state.rack.push({ letter: "?", used: false, id: nextTileId() });
    if (mode.lettreChoix) state.rack.push({ letter: "!", used: false, id: nextTileId() });   // le dé
    for (const t of state.rack) t.used = false;
    if (!retryUntilPlayable) break;
    // Vérifier qu'un coup est jouable ; sinon on retente un tirage.
    if (computeTop() && state.topMove) { computed = true; break; }
  }

  state._dupLast = null;   // duplicate : remise à zéro du « dernier mot validé » du coup
  renderRack();
  renderBoard();
  renderBag();           // afficher le sac dès le nouveau tirage (entraînement)
  startMoveTimer();
  showLastTopFeedback();
  ensureCursorOnFreeCell();
  // Calcul du top DIFFÉRÉ (sauf s'il vient déjà d'être calculé par la boucle
  // ci-dessus) : findTopRanked est coûteux et bloquerait le rendu.
  if (computed) { state._topPending = false; }
  else {
    state._topPending = true;
    setTimeout(() => { if (state._topPending && computeTop()) state._topPending = false; }, 0);
  }
}

/** Grille cube : « Principale H8 » (face de la 1re lettre + notation FFSc sur cette face). */
function posLabelCube(move) {
  const p = versFace(move.row, move.col);
  if (!p) return "?";
  const [f, r, c] = p;
  return `${NOM_FACE[f]} ${move.dir === "H" ? ROW_LETTERS[r] + (c + 1) : (c + 1) + ROW_LETTERS[r]}`;
}

// Garde le curseur sur le plateau et sur une case libre après l'avancement
// d'un coup, pour permettre une navigation 100 % clavier.
function ensureCursorOnFreeCell() {
  // Pas de curseur (début de partie, reprise) : case de départ, puis première case libre
  // au-delà — sur une lettre déjà posée, il serait caché par le jeton.
  if (!state.cursor) state.cursor = { ...caseDepart(), dir: "H" };
  else if (!isOccupied(state.cursor.row, state.cursor.col)) return;
  const dir = state.cursor.dir, autre = dir === "H" ? "V" : "H", dep = caseDepart();
  const essais = [{ ...state.cursor }, { ...dep, dir }, { ...dep, dir: autre }];
  for (const e of essais) {
    state.cursor = { ...e };
    if (isOccupied(e.row, e.col)) advanceCursor();   // saute les cases occupées ; ne bouge pas au bord
    if (!isOccupied(state.cursor.row, state.cursor.col)) { renderBoard(); return; }
  }
  state.cursor = essais[1];
  renderBoard();
}

let nextTileIdCounter = 1;
function nextTileId() { return nextTileIdCounter++; }

// Renvoie true si le top a pu être calculé (dictionnaire prêt), false sinon.
function computeTop() {
  if (!state.dict) return false;   // dico pas encore chargé → réessai ultérieur
  // Mode pré-tiré : utiliser le top stocké, pas de calcul
  if (state.prepared) {
    const m = state.prepared.moves[state.preparedIdx];
    // Direct FFSc : le top du coup en cours n'est connu qu'à sa publication.
    if (!m || !m.top) { state.topMove = null; state.subTop = null; return true; }
    state.topMove = {
      score: m.top.score,
      move: { word: m.top.word, row: m.top.row, col: m.top.col, dir: m.top.dir, blanks: m.top.blanks || [] },
      words: m.top.words || [],
    };
    // Mode Snake : extrémités du serpent AVANT ce coup (stockées à la génération).
    if (currentMode().snake) state.snakeEnds = m._ends || null;
    // Mode Top/sous-top : on expose aussi le sous-top stocké.
    state.subTop = m.subTop
      ? { score: m.subTop.score, words: m.subTop.words || [],
          move: { word: m.subTop.word, row: m.subTop.row, col: m.subTop.col, dir: m.subTop.dir, blanks: m.subTop.blanks || [] } }
      : null;
    return true;
  }
  const mode = currentMode();
  const rackLetters = state.rack.map(t => t.letter);
  // Formules spéciales en entraînement live : direction imposée (H/V) et joker payant.
  const forceDir = mode.alternateDir ? (state.moveNo % 2 === 1 ? "H" : "V") : undefined;
  const jokerPays = !!mode.jokerPays;
  const layout = state.boardLayout;
  if (mode.snake) {
    // Snake : le top est le meilleur coup qui prolonge le serpent (depuis ses extrémités).
    state.topMove = snakeBestTop(state.board, rackLetters, state.dict, state.snakeEnds, {
      maxTilesUsed: mode.maxPlayed, bonuses: mode.bonuses, layout,
    });
    return true;
  }
  if (mode.voyelles) {
    // Voyelles : top = meilleur mot avec un sous-ensemble des voyelles du tirage +
    // consonnes libres (freeCons), au plus 7 lettres posées.
    state.topMove = findTopRanked(state.board, rackLetters, state.dict, state.bag, {
      maxTilesUsed: mode.maxPlayed, bonuses: mode.bonuses, layout, freeCons: true,
      consAvail: consonnesLimitees() ? consonnesDisponibles(state.board) : null,
      jokersAvail: jokersDisponibles(state.board),
    });
    return true;
  }
  state.topMove = findTopRanked(state.board, rackLetters, state.dict, state.bag, {
    maxTilesUsed: maxPlayedNow(),
    bonuses: mode.bonuses,
    preserveJoker: effJoker() && state.spareJokers > 0,
    jokerPays, forceDir, layout, jokerReliquat: jokerReliquatActif(), choixLettres: choixLettres(),
  });
  // H/V : si aucun coup dans la direction imposée (rare), on retombe sans contrainte
  // pour ne pas figer l'entraînement.
  if (!state.topMove && forceDir) {
    state.topMove = findTopRanked(state.board, rackLetters, state.dict, state.bag, {
      maxTilesUsed: mode.maxPlayed, bonuses: mode.bonuses,
      preserveJoker: effJoker() && state.spareJokers > 0, jokerPays, layout,
    });
  }
  // Top/sous-top live : calculer le sous-top.
  if (mode.dualTop && state.topMove) {
    const all = findTop(state.board, rackLetters, state.dict, {
      all: true, maxTilesUsed: mode.maxPlayed, bonuses: mode.bonuses, jokerPays, forceDir, layout,
    }) || [];
    const lower = all.filter(c => c.score < state.topMove.score);
    state.subTop = lower.length
      ? { score: lower[0].score, words: [...new Set(lower.filter(c => c.score === lower[0].score).map(c => c.move.word))],
          move: { ...lower[0].move } }
      : null;
  } else if (!state.prepared) {
    state.subTop = null;
  }
  return true;
}
// Joker effectif : mode joker classique OU joker payant (qui est aussi une partie joker).
// Joker payant : le joker ne peut remplacer qu'une lettre du reliquat. En tournoi, seulement
// pour les parties générées avec cette règle (les anciennes gardent la règle d'origine).
function jokerReliquatActif() {
  if (!currentMode().jokerReliquat) return false;
  return state.prepared ? !!state.prepared.moves?.[0]?._jokerReliquat : true;
}
/** Joker payant : cases des jokers en cours de pose dont la lettre n'est plus parmi les
 *  lettres non jouées du chevalet. Le reliquat final ne peut que diminuer : ces mots seront
 *  forcément refusés. Avertit le joueur dès qu'un nouveau joker fautif apparaît. */
let _nbHorsReliquat = 0;
function jokersHorsReliquat() {
  const out = new Set();
  if (!state.pending?.length || !jokerReliquatActif()) { _nbHorsReliquat = 0; return out; }
  const reste = {};
  for (const t of state.rack) if (!t.used && t.letter !== "?") reste[t.letter] = (reste[t.letter] || 0) + 1;
  const lettres = [];
  for (const p of state.pending) {
    if (!p.isBlank) continue;
    if (reste[p.letter]) reste[p.letter]--;
    else { out.add(`${p.row},${p.col}`); lettres.push(p.letter); }
  }
  if (out.size > _nbHorsReliquat) {
    const L = lettres[lettres.length - 1];
    flashFeedback("error", `⚠️ Joker en ${L} : mot non admissible`,
      `Au Joker payant, le joker ne peut remplacer qu'une lettre qui reste sur ton chevalet. Il n'y a pas de ${L} dans ton reliquat : ce mot sera refusé.`);
  }
  _nbHorsReliquat = out.size;
  return out;
}

/** Tirage complétif : lettres possibles pour le dé (lettres restant au sac), sinon null. */
function choixLettres(board = state.board, rack = state.rack.map(t => t.letter)) {
  return currentMode().lettreChoix ? lettresAuChoix(board, rack) : null;
}

/** Tirage complétif : si le mot utilise le dé (lettre X, vraie valeur) ET le joker (lettre Y,
 *  0 point), échanger leurs rôles (joker en X, dé en Y) quand Y reste au sac et que ça
 *  rapporte plus. La saisie au clavier attribue le dé à la 1re lettre absente du tirage. */
function optimiseDeJoker() {
  const de = state.rack.find(t => t.letter === "!");
  const pDe = de && state.pending.find(p => p.rackId === de.id);
  const pJ = state.pending.find(p => p.isBlank);
  if (!pDe || !pJ) return;
  const score = () => { const m = buildMoveFromPending(); if (!m) return -1; const r = scoreMove(state.board, m, state.dict, { bonuses: currentMode().bonuses, layout: state.boardLayout }); return r.errors.length ? -1 : r.score; };
  const avant = score();
  const echange = () => { [pDe.rackId, pJ.rackId] = [pJ.rackId, pDe.rackId]; [pDe.isBlank, pJ.isBlank] = [pJ.isBlank, pDe.isBlank]; };
  if (!(choixLettres() || []).includes(pJ.letter)) return;
  echange();
  if (score() <= avant) echange();   // pas mieux : on revient à la répartition saisie
}

/** Clé des règles à afficher : Joker payant d'avant la règle du reliquat → ancien texte. */
function cleRegles(cle) {
  if (cle === "cube" && tournoiNoel) return "cube_noel";
  return cle === "jokerpayant" && state.prepared && !state.prepared.moves?.[0]?._jokerReliquat ? "jokerpayant_ancien" : cle;
}
function effJoker() { return state.settings.withJoker || !!currentMode().jokerPays || !!currentMode().jokerForce; }

// Axe « mode de jeu ». N'a de sens qu'en ENTRAÎNEMENT : en tournoi/puzzle/review,
// on reste en logique topping historique.
function playMode() {
  if (state.live && !review.active) return "duplicate";   // direct FFSc
  if (state.prepared || state.isPuzzle || review.active) return "topping";
  const pm = state.settings.playMode || "topping";
  // Éditeur en sourdine pour le moment (à retravailler) → on le ramène à topping,
  // même si un ancien réglage « editor » traîne en mémoire.
  if (pm === "editor") return "topping";
  return pm;
}

// Libellé du bouton « Voir le top » : en duplicate, pas de pénalité de temps
// (le dernier mot validé est retenu, puis on passe au coup suivant). Sinon,
// révéler le top consomme tout le temps restant du coup.
function updateGiveUpLabel() {
  const btn = document.getElementById("btnGiveUp");
  if (!btn) return;
  const dup = playMode() === "duplicate";
  const timed = !dup && state.settings.timePerMove > 0;
  const lbl = btn.querySelector(".lbl");
  if (lbl) lbl.textContent = "Voir le top";
  btn.setAttribute("data-tip", timed
    ? "Voir le top (consomme le temps restant du coup)"
    : "Voir le top");
}

// Tirage manuel actif : duplicate avec « tirage automatique » décoché, OU éditeur.
function manualDrawActive() {
  const pm = playMode();
  return (pm === "duplicate" && state.settings.autoDraw === false) || pm === "editor";
}

// ===== Tirage manuel : le joueur compose le chevalet via une MODALE =====
// (Le sac inline est masqué sur mobile : on utilise une modale dédiée, qui
//  fonctionne aussi bien sur téléphone que sur ordinateur.)
function beginManualDraw() {
  state._drawPhase = true;
  state.currentRackFresh = false;
  state.currentKept = state.rack.map(t => t.letter).join("");
  for (const t of state.rack) t.used = false;
  renderRack(); renderBoard(); renderBag();
  openDrawModal();
}

function ensureDrawModal() {
  let m = document.getElementById("drawModal");
  if (!m) {
    m = document.createElement("div");
    m.id = "drawModal";
    m.className = "modal";
    m.innerHTML = `<div class="backdrop"></div><div class="content draw-modal">
      <button class="close" id="drawClose" title="Fermer">×</button>
      <h2>Compose ton tirage</h2>
      <p class="muted" style="margin:0 0 8px;font-size:.85rem">Clique les lettres du sac (ou tape-les au clavier). « – » remet tout au sac · Backspace retire la dernière. <kbd>Entrée</kbd> ou « Valider » lance le chrono.</p>
      <div class="draw-sel" id="drawSel"></div>
      <div class="draw-bag" id="drawBag"></div>
      <div class="draw-actions">
        <button class="btn ghost" id="drawAuto">🎲 Automatique</button>
        <button class="btn ghost" id="drawReset">– Tout remettre</button>
        <button class="btn primary" id="drawValidate">Valider ▶</button>
      </div></div>`;
    document.body.appendChild(m);
    m.querySelector("#drawAuto").onclick = () => drawAuto();
    m.querySelector("#drawReset").onclick = () => rejectManualDraw();
    m.querySelector("#drawValidate").onclick = () => confirmManualDraw();
    m.querySelector("#drawClose").onclick = () => closeDrawModal();
  }
  return m;
}

function openDrawModal() {
  const m = ensureDrawModal();
  m.hidden = false;
  const re = document.getElementById("drawReopen"); if (re) re.hidden = true;
  renderDrawModal();
}

// Ferme la modale sans valider. Le tirage reste en cours : un bouton flottant
// « 🎲 Composer le tirage » permet de la rouvrir (utile pour regarder le plateau).
function closeDrawModal() {
  const m = document.getElementById("drawModal"); if (m) m.hidden = true;
  if (!state._drawPhase) return;
  let re = document.getElementById("drawReopen");
  if (!re) {
    re = document.createElement("button");
    re.id = "drawReopen";
    re.className = "btn primary draw-reopen";
    re.textContent = "🎲 Composer le tirage";
    re.onclick = () => openDrawModal();
    // Placé juste sous le sac de lettres (dans la colonne de droite).
    const bag = document.getElementById("bagDisplay");
    if (bag && bag.parentNode) bag.insertAdjacentElement("afterend", re);
    else document.body.appendChild(re);
  }
  re.hidden = false;
}

function renderDrawModal() {
  const m = document.getElementById("drawModal");
  if (!m || m.hidden) return;
  const max = currentMode().rackSize || 7;
  const sel = m.querySelector("#drawSel");
  sel.innerHTML = `<div class="draw-sel-tiles">${
    state.rack.length
      ? state.rack.map(t => `<span class="tile draw-tile">${t.letter === "?" ? "" : t.letter}</span>`).join("")
      : `<span class="muted">Aucune lettre choisie</span>`
  }</div><div class="muted" style="font-size:.78rem;margin-top:4px">${state.rack.length}/${max} lettre(s)</div>`;
  const counts = { ...state.bag };
  if (effJoker() && state.spareJokers > 0) counts["?"] = (counts["?"] || 0) + state.spareJokers;
  const allLetters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
  const consonnes = allLetters.filter(l => !VOYELLES_SET.includes(l));
  const ordered = [...VOYELLES_SET, ...consonnes, "?"];
  const bag = m.querySelector("#drawBag");
  bag.innerHTML = ordered.map(l => {
    const n = counts[l] || 0; if (n <= 0) return "";
    const cls = ["bag-chip", "pickable"]; if (l === "?") cls.push("joker");
    return `<span class="${cls.join(" ")}" data-pick="${l}">${l}<span class="ct">${n}</span></span>`;
  }).join("");
  bag.querySelectorAll("[data-pick]").forEach(ch => ch.onclick = () => drawPickLetter(ch.dataset.pick));
}

// Pioche une lettre du sac vers le chevalet pendant le tirage manuel.
function drawPickLetter(L) {
  if (!state._drawPhase) return;
  const max = currentMode().rackSize || 7;
  if (state.rack.length >= max) { flashFeedback("error", "Chevalet plein", `Maximum ${max} lettres.`); return; }
  if (L === "?") {
    if ((state.spareJokers || 0) <= 0) { flashFeedback("error", "Plus de joker disponible", ""); return; }
    state.spareJokers--;
    state.rack.push({ letter: "?", used: false, id: nextTileId() });
  } else {
    if ((state.bag[L] || 0) <= 0) { flashFeedback("error", `Plus de « ${L} » dans le sac`, ""); return; }
    state.bag[L]--;
    state.rack.push({ letter: L, used: false, id: nextTileId() });
  }
  renderRack(); renderBag(); renderDrawModal();
}

// Retire le DERNIER jeton pioché (Backspace) → le remet au sac.
function drawPopLast() {
  if (!state._drawPhase || !state.rack.length) return;
  const t = state.rack.pop();
  if (t.letter === "?") state.spareJokers = (state.spareJokers || 0) + 1;
  else state.bag[t.letter] = (state.bag[t.letter] || 0) + 1;
  renderRack(); renderBag(); renderDrawModal();
}

// Génère un tirage ALÉATOIRE équilibré (remplit le chevalet depuis le sac).
function drawAuto() {
  if (!state._drawPhase) return;
  rejectManualDraw();   // remet d'abord le chevalet courant au sac
  const mode = currentMode();
  const target = mode.rackSize || 7;
  const forceJoker = effJoker() && (state.spareJokers || 0) > 0;
  const regularTarget = forceJoker ? target - 1 : target;
  const result = drawForDuplicate(state.bag, [], state.moveNo, regularTarget, { minVowels: mode.minVowels });
  if (result.failed) { flashFeedback("error", "Tirage impossible", "Le sac ne permet plus un tirage complet."); return; }
  state.bag = result.bag;
  for (const L of (result.drawn || [])) state.rack.push({ letter: L, used: false, id: nextTileId() });
  if (forceJoker) { state.spareJokers--; state.rack.push({ letter: "?", used: false, id: nextTileId() }); }
  renderRack(); renderBag(); renderDrawModal();
}

// Rejette le tirage (touche « – ») : tout le chevalet retourne au sac.
function rejectManualDraw() {
  if (!state._drawPhase) return;
  for (const t of state.rack) {
    if (t.letter === "?") state.spareJokers = (state.spareJokers || 0) + 1;
    else state.bag[t.letter] = (state.bag[t.letter] || 0) + 1;
  }
  state.rack = [];
  renderRack(); renderBag(); renderDrawModal();
}

// Valide le tirage manuel → ferme la modale, démarre le coup (chrono + top).
function confirmManualDraw() {
  if (!state._drawPhase) return;
  if (!state.rack.length) { flashFeedback("error", "Tirage vide", "Choisis au moins une lettre."); return; }
  state._drawPhase = false;
  { const m = document.getElementById("drawModal"); if (m) m.hidden = true; }
  { const re = document.getElementById("drawReopen"); if (re) re.hidden = true; }
  state.currentKept = "";   // tirage entièrement composé à la main
  for (const t of state.rack) t.used = false;
  renderRack(); renderBoard(); renderBag();
  state._dupLast = null;
  // ===== Mode ÉDITEUR : pas de chrono ni de boucle de jeu — on entre en mode
  // construction (pose libre + solutions live + supertop). =====
  if (playMode() === "editor") { enterEditorMode(); return; }
  startMoveTimer();
  ensureCursorOnFreeCell();
  state._topPending = true;
  setTimeout(() => { if (state._topPending && computeTop()) state._topPending = false; }, 0);
  hideFeedback();
}

// ============================================================
//  Mode ÉDITEUR : construction libre d'une partie
// ============================================================
function editorActive() { return state._editor === true; }

function enterEditorMode() {
  const fresh = !state._editor;
  state._editor = true;
  if (fresh) { state._coups = []; state.totalScore = 0; }
  hideFeedback();
  ensureCursorOnFreeCell();
  showEditorToolbar();
  editorRefreshSolutions();
  renderInfo();
}

// Retire du chevalet les lettres NOUVELLEMENT posées par `move` (cases vides sur
// `base`). Les jokers (blanks) retirent un « ? ».
function removeMoveLettersFromRack(move, base) {
  const dr = move.dir === "V" ? 1 : 0, dc = move.dir === "H" ? 1 : 0;
  const casesRM = casesMot(move);
  for (let i = 0; i < move.word.length; i++) {
    const [r, c] = casesRM[i] || [move.row + i * dr, move.col + i * dc];
    if (base[r] && base[r][c]) continue;                 // déjà sur le plateau
    const isBlank = (move.blanks || []).includes(i);
    let idx = isBlank ? state.rack.findIndex(t => t.letter === "?")
                      : state.rack.findIndex(t => t.letter === move.word[i]);
    if (idx === -1 && !isBlank) idx = state.rack.findIndex(t => t.letter === "?");
    if (idx !== -1) state.rack.splice(idx, 1);
  }
}

// Pose le coup choisi : enregistre l'état AVANT (pour le retour arrière), applique
// le mot, retire les lettres du chevalet, met à jour CUMUL/COUP, puis enchaîne sur
// la composition du tirage suivant (sauf si silent, pour « Générer »).
function editorCommitCoup(move, score, silent) {
  if (!editorActive() || !move) return;
  editorRestoreBoard();
  const base = state.board.map(r => r.slice());
  state._coups.push({
    board: base, bag: { ...state.bag }, rack: state.rack.map(t => t.letter),
    spareJokers: state.spareJokers || 0, move, score: score || 0,
  });
  state.totalScore = (state.totalScore || 0) + (score || 0);
  state.board = applyMove(state.board, move);
  removeMoveLettersFromRack(move, base);
  state.cursor = null;
  state._editorSel = null;
  renderBoard(); renderRack(); renderBag(); renderInfo();
  if (!silent) startNextEditorDraw();
}

// Pose le coup actuellement prévisualisé (sélection dans la liste).
function editorCommitSelected() {
  if (!state._editorSols || state._editorSel == null) {
    flashFeedback("info", "Aucun coup sélectionné", "Clique d'abord un mot dans la liste.");
    return;
  }
  const s = state._editorSols[state._editorSel];
  if (s) editorCommitCoup(s.move, s.score, false);
}

// Compose le tirage du coup suivant (reliquat conservé).
function startNextEditorDraw() {
  state._drawPhase = true;
  for (const t of state.rack) t.used = false;
  openDrawModal();
}

// Retour au coup précédent : restaure l'état complet d'avant le dernier coup.
function editorUndoCoup() {
  if (!editorActive()) return;
  if (state._drawPhase) { state._drawPhase = false; const m = document.getElementById("drawModal"); if (m) m.hidden = true; const re = document.getElementById("drawReopen"); if (re) re.hidden = true; }
  if (!state._coups.length) { flashFeedback("info", "Début de partie", "Aucun coup à annuler."); return; }
  const c = state._coups.pop();
  state.board = c.board.map(r => r.slice());
  state.bag = { ...c.bag };
  state.spareJokers = c.spareJokers;
  state.rack = c.rack.map(L => ({ letter: L, used: false, id: nextTileId() }));
  state.totalScore = state._coups.reduce((a, x) => a + (x.score || 0), 0);
  state.cursor = null; state._editorSel = null;
  renderBoard(); renderRack(); renderBag(); renderInfo();
  editorRefreshSolutions();
}

// Complète le chevalet par un tirage automatique équilibré. false si fin de partie.
function editorAutoFill() {
  const mode = currentMode();
  const remain = state.rack.filter(t => !t.used).map(t => t.letter);
  let v = bagTotalVowels(state.bag), c = bagTotalConsonants(state.bag);
  for (const L of remain) { if (L === "?") continue; if (VOWELS.has(L)) v++; else c++; }
  if (v === 0 || c === 0) {
    const jok = (state.bag["?"] || 0) + remain.filter(l => l === "?").length;
    const ys = (state.bag["Y"] || 0) + remain.filter(l => l === "Y").length;
    if (jok === 0 && ys === 0) return false;
  }
  const target = mode.rackSize;
  const jokerInRack = state.rack.some(t => t.letter === "?");
  const forceJoker = effJoker() && state.spareJokers > 0 && !jokerInRack;
  const regularTarget = forceJoker ? target - 1 : target;
  const kept = state.rack.map(t => t.letter);
  const result = drawForDuplicate(state.bag, kept, state._coups.length + 1, regularTarget, { minVowels: mode.minVowels });
  if (result.failed) return false;
  state.bag = result.bag;
  if (result.fresh) state.rack = state.rack.filter(t => t.letter === "?");
  for (const L of (result.drawn || [])) state.rack.push({ letter: L, used: false, id: nextTileId() });
  if (forceJoker) { state.spareJokers--; state.rack.push({ letter: "?", used: false, id: nextTileId() }); }
  for (const t of state.rack) t.used = false;
  return true;
}

// Génère automatiquement la suite de la partie jusqu'à la fin (tops du moteur).
function editorGenerateRest() {
  if (!editorActive()) return;
  if (state._drawPhase) { state._drawPhase = false; const m = document.getElementById("drawModal"); if (m) m.hidden = true; const re = document.getElementById("drawReopen"); if (re) re.hidden = true; }
  editorRestoreBoard();
  const mode = currentMode();
  let guard = 0;
  while (guard++ < 300) {
    if (!editorAutoFill()) break;
    const rackLetters = state.rack.map(t => t.letter);
    const top = findTopRanked(state.board, rackLetters, state.dict, state.bag, {
      maxTilesUsed: mode.maxPlayed, bonuses: mode.bonuses,
      preserveJoker: effJoker() && state.spareJokers > 0, layout: state.boardLayout,
    });
    if (!top || !top.move) break;
    editorCommitCoup(top.move, top.score, true);   // silencieux
  }
  renderBoard(); renderRack(); renderBag(); renderInfo();
  editorRefreshSolutions();
  flashFeedback("info", "Partie générée", `${state._coups.length} coup(s) — cumul ${state.totalScore}.`);
}

// Pose libre d'un jeton sur la grille (commit direct, pas un coup).
//   fromBag = true  → jeton tiré du sac (décrémente le sac) ;
//   fromBag = false → jeton SUPPLÉMENTAIRE (hors sac) ;
//   isBlank = true  → joker (la lettre n'est qu'un affichage).
function editorPlace(letter, fromBag, isBlank) {
  if (!editorActive() || !state.cursor) return;
  let { row, col } = state.cursor;
  // Avancer jusqu'à une case libre dans le sens du curseur.
  while (row < BOARD_SIZE && col < BOARD_SIZE && state.board[row][col]) {
    row += state.cursor.dir === "V" ? 1 : 0;
    col += state.cursor.dir === "H" ? 1 : 0;
  }
  if (row >= BOARD_SIZE || col >= BOARD_SIZE) { flashFeedback("error", "Bord du plateau atteint", ""); return; }
  if (fromBag) {
    if (isBlank) {
      if ((state.spareJokers || 0) <= 0 && (state.bag["?"] || 0) <= 0) { flashFeedback("error", "Plus de joker dans le sac", ""); return; }
      if (state.spareJokers > 0) state.spareJokers--; else state.bag["?"]--;
    } else {
      if ((state.bag[letter] || 0) <= 0) { flashFeedback("error", `Plus de « ${letter} » dans le sac`, ""); return; }
      state.bag[letter]--;
    }
  }
  state.board[row][col] = { letter, isBlank: !!isBlank };
  state.cursor = { row, col, dir: state.cursor.dir };
  advanceCursor();
  renderBoard(); renderBag();
  editorRefreshSolutions();
}

// Retire le jeton sous le curseur (ou la case précédente) et le rend au sac si
// c'était un jeton du sac (heuristique : on rend toujours au sac, sauf joker → spareJokers).
function editorEraseAtCursor() {
  if (!editorActive() || !state.cursor) return;
  let { row, col } = state.cursor;
  if (!state.board[row][col]) {
    // reculer d'une case
    row -= state.cursor.dir === "V" ? 1 : 0;
    col -= state.cursor.dir === "H" ? 1 : 0;
    if (row < 0 || col < 0 || !state.board[row][col]) return;
  }
  const cell = state.board[row][col];
  if (cell.isBlank) state.spareJokers = (state.spareJokers || 0) + 1;
  else state.bag[cell.letter] = (state.bag[cell.letter] || 0) + 1;
  state.board[row][col] = null;
  state.cursor = { row, col, dir: state.cursor.dir };
  renderBoard(); renderBag();
  editorRefreshSolutions();
}

// Recalcule et affiche les solutions (top en vert, isotops + sous-tops en orange).
function editorRefreshSolutions() {
  if (!editorActive()) return;
  const mode = currentMode();
  const rackLetters = state.rack.map(t => t.letter);
  const opts = { maxTilesUsed: mode.maxPlayed, bonuses: mode.bonuses, jokerPays: mode.jokerPays, layout: state.boardLayout };
  const all = (findTop(state.board, rackLetters, state.dict, { all: true, ...opts }) || []);
  const topScore = all.length ? all[0].score : 0;
  // Groupe au TOP (isotops) classé par pertinence Topissimo : vert (1er) puis orange.
  const ranked = rankIsotops(state.board, rackLetters, state.dict, state.bag, {
    ...opts, preserveJoker: effJoker() && state.spareJokers > 0, moveNo: state.moveNo,
  });
  const dedup = (arr, out, seen) => {
    for (const c of arr) {
      const k = `${c.move.word}@${c.move.row},${c.move.col},${c.move.dir}`;
      if (seen.has(k)) continue; seen.add(k); out.push(c);
    }
  };
  const seen = new Set();
  const sols = [];
  dedup(ranked, sols, seen);                                   // top + isotops, classés
  dedup(all.filter(c => c.score < topScore), sols, seen);      // reste (noir), score décroissant
  state._editorSols = sols.slice(0, 200);
  state._editorSel = null;
  state._editorBase = state.board.map(r => r.slice());
  renderEditorSolutions(sols[0]?.move || null);                // le 1er classé = choix Topissimo (vert)
}

function renderEditorSolutions(pick) {
  renderSolutionList(state._editorSols || [], pick,
    `Solutions — top <span style="color:#2c9a45">vert</span>, isotops <span style="color:#c47a16">orange</span>, reste en noir`);
}

// Affiche une liste de solutions dans le panneau sous le sac. Vert = `pick`
// (ou meilleur score si pick null), orange = même score que le meilleur, noir = reste.
function renderSolutionList(sols, pick, headHtml, emptyMsg) {
  const panel = document.getElementById("dupTopPicker");
  if (!panel) return;
  const head = panel.querySelector(".dtp-head");
  if (head) head.innerHTML = headHtml;
  const list = panel.querySelector(".dtp-list");
  const topScore = sols.length ? sols[0].score : 0;
  const pickMove = pick || sols[0]?.move || null;
  list.innerHTML = sols.length
    ? `<table><thead><tr><th>Mot</th><th>Place</th><th>Score</th></tr></thead><tbody>${
      sols.map((s, i) => {
        const isPick = isSameMove(s.move, pickMove);
        const cls = isPick ? "tps-pick" : (s.score === topScore ? "tps-other" : "");
        return `<tr data-i="${i}" class="${cls}"><td>${wLink(s.move.word)}</td><td>${posLabel(s.move)}</td><td>${s.score}</td></tr>`;
      }).join("")
    }</tbody></table>`
    : `<div style="padding:14px;text-align:center;color:#888">${emptyMsg || "Aucun coup possible avec ce tirage / ce plateau."}</div>`;
  list.querySelectorAll("tr[data-i]").forEach(tr => {
    tr.onclick = () => editorPreview(+tr.dataset.i);
    // Double-clic = poser ce coup (ou ce supertop) directement.
    tr.ondblclick = () => {
      const i = +tr.dataset.i; const s = state._editorSols?.[i];
      if (s) editorCommitCoup(s.move, s.score, false);
    };
  });
  panel.hidden = false;
}

// Aperçu d'une solution sur la grille (restaurée au clic suivant / Échap).
function editorPreview(i) {
  const s = state._editorSols?.[i]; if (!s) return;
  state._editorSel = i;
  state.board = applyMove(state._editorBase.map(r => r.slice()), s.move);
  state.lastPlaced = computeLastPlacedCells(state._editorBase, s.move);
  renderBoard();
  const panel = document.getElementById("dupTopPicker");
  if (panel) panel.querySelectorAll("tr[data-i]").forEach(tr => tr.classList.toggle("selected", +tr.dataset.i === i));
}

// Restaure le plateau édité (annule l'aperçu).
function editorRestoreBoard() {
  if (!editorActive() || !state._editorBase) return;
  state.board = state._editorBase.map(r => r.slice());
  state.lastPlaced = [];
  renderBoard();
}

// Déplacement du curseur d'UNE case (sans enjamber les cases occupées : en
// éditeur on veut pouvoir cibler n'importe quelle case, occupée ou non).
function editorMoveCursor(key) {
  if (!state.cursor) { state.cursor = { row: CENTER, col: CENTER, dir: "H" }; renderBoard(); return; }
  const d = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[key];
  if (!d) return;
  const r = Math.max(0, Math.min(BOARD_SIZE - 1, state.cursor.row + d[0]));
  const c = Math.max(0, Math.min(BOARD_SIZE - 1, state.cursor.col + d[1]));
  state.cursor = { row: r, col: c, dir: state.cursor.dir };
  renderBoard();
}

// Joker en éditeur : demander la lettre représentée puis poser.
function editorPlaceJokerPrompt(fromBag) {
  const raw = (prompt("Joker — lettre représentée :") || "").trim().toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  if (!/^[A-Z]$/.test(raw)) return;
  editorPlace(raw, fromBag, true);
}

function showEditorToolbar() {
  let bar = document.getElementById("editorToolbar");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "editorToolbar";
    bar.className = "editor-toolbar";
    bar.innerHTML = `
      <div class="et-legend">✏️ Éditeur — <b>lettre</b> = sac · <b>Maj+lettre</b> = hors sac · <b>?</b> = joker · <b>Maj+?</b> = joker sup. · <b>Backspace</b> = effacer</div>
      <div class="et-btns">
        <button class="btn ghost small" id="etPlace">✏️ Placement libre</button>
        <button class="btn ghost small" id="etSupertop">🔎 Supertop</button>
        <button class="btn ghost small" id="etCommit">✅ Poser le coup</button>
        <button class="btn ghost small" id="etGenerate">⚙️ Générer la suite</button>
        <button class="btn ghost small" id="etUndo">◀ Coup précédent</button>
      </div>`;
    const bag = document.getElementById("bagDisplay");
    if (bag && bag.parentNode) bag.insertAdjacentElement("beforebegin", bar);
    else document.body.appendChild(bar);
    bar.querySelector("#etSupertop").onclick = () => startSupertopSelection();
    bar.querySelector("#etCommit").onclick = () => editorCommitSelected();
    bar.querySelector("#etGenerate").onclick = () => editorGenerateRest();
    bar.querySelector("#etUndo").onclick = () => editorUndoCoup();
    // « Placement libre » : annule une sélection/aperçu de supertop et revient à
    // l'édition (curseur + solutions live du tirage courant).
    bar.querySelector("#etPlace").onclick = () => {
      if (state._stCleanup) { state._stCleanup(); state._stCleanup = null; }
      editorRestoreBoard();
      ensureCursorOnFreeCell();
      editorRefreshSolutions();
      hideFeedback();
    };
  }
  bar.hidden = false;
}
function hideEditorToolbar() { const b = document.getElementById("editorToolbar"); if (b) b.hidden = true; }

// ===== Supertop : sélection d'une zone à la souris → 100 meilleurs mots =====
function startSupertopSelection() {
  const board = $("#board");
  if (!board) return;
  // Annuler une sélection de supertop précédente (re-clic = nouvelle zone).
  if (state._stCleanup) { state._stCleanup(); state._stCleanup = null; }
  editorRestoreBoard();
  flashFeedback("info", "Supertop — sélectionne une zone",
    "Glisse la souris sur la grille. Maj = sans le sac · Ctrl = sans le reliquat · Ctrl+Maj = ni l'un ni l'autre.");
  let startCell = null, mods = {};
  const cellOf = (ev) => {
    const t = ev.target.closest && ev.target.closest("td[data-r]");
    return t ? { r: +t.dataset.r, c: +t.dataset.c } : null;
  };
  const clearHL = () => board.querySelectorAll("td.zone-sel").forEach(td => td.classList.remove("zone-sel"));
  const hl = (a, b) => {
    clearHL();
    const r0 = Math.min(a.r, b.r), r1 = Math.max(a.r, b.r), c0 = Math.min(a.c, b.c), c1 = Math.max(a.c, b.c);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const td = board.querySelector(`td[data-r="${r}"][data-c="${c}"]`);
      if (td) td.classList.add("zone-sel");
    }
  };
  const onMove = (ev) => { const cell = cellOf(ev); if (cell && startCell) hl(startCell, cell); };
  const onDown = (ev) => {
    const cell = cellOf(ev); if (!cell) return;
    ev.preventDefault();
    startCell = cell;
    mods = { ignoreBag: !!ev.shiftKey, ignoreRack: !!(ev.ctrlKey || ev.metaKey) };
    hl(cell, cell);
    board.addEventListener("pointermove", onMove);
  };
  const onUp = (ev) => {
    board.removeEventListener("pointerdown", onDown);
    board.removeEventListener("pointermove", onMove);
    board.removeEventListener("pointerup", onUp);
    state._stCleanup = null;
    state._supertopSel = false;
    const cell = cellOf(ev) || startCell;
    clearHL();
    if (startCell && cell) {
      const zone = {
        r0: Math.min(startCell.r, cell.r), r1: Math.max(startCell.r, cell.r),
        c0: Math.min(startCell.c, cell.c), c1: Math.max(startCell.c, cell.c),
      };
      computeSupertop(zone, mods);
    }
  };
  state._supertopSel = true;
  board.addEventListener("pointerdown", onDown);
  board.addEventListener("pointerup", onUp);
  // Permet d'annuler proprement cette sélection si on reclique sur Supertop.
  state._stCleanup = () => {
    board.removeEventListener("pointerdown", onDown);
    board.removeEventListener("pointermove", onMove);
    board.removeEventListener("pointerup", onUp);
    clearHL();
    state._supertopSel = false;
  };
}

// Calcule jusqu'à 100 meilleurs mots tenant DANS la zone, puis remplit le panneau.
function computeSupertop(zone, mods) {
  const mode = currentMode();
  const base = state.board.map(r => r.slice());
  state._editorBase = base;
  const zoneLen = Math.max(zone.r1 - zone.r0, zone.c1 - zone.c0) + 1;
  // Longueur de mot bornée par la zone (la recherche est confinée à la zone).
  const maxTiles = Math.min(15, Math.max(2, zoneLen));
  // Pool de lettres. La recherche étant désormais CONFINÉE à la zone (opts.zone),
  // on peut garder le joker. On plafonne juste le nombre d'exemplaires par lettre
  // (inutile d'en avoir plus que la zone ne peut en accueillir) et les jokers à 2.
  const counts = {};
  const add = (L, n) => { if (!n) return; const cap = L === "?" ? 2 : maxTiles; counts[L] = Math.min(cap, (counts[L] || 0) + n); };
  if (!mods.ignoreRack) for (const t of state.rack) add(t.letter, 1);
  const bagSrc = mods.ignoreBag ? LETTER_BAG : state.bag;
  for (const [L, n] of Object.entries(bagSrc)) add(L, n || 0);
  if (!mods.ignoreBag) add("?", state.spareJokers || 0);
  const pool = [];
  for (const [L, n] of Object.entries(counts)) for (let k = 0; k < n; k++) pool.push(L);
  renderSolutionList([], null, "Supertop — ⏳ calcul…", "Calcul en cours…");
  setTimeout(() => {
    const all = findTop(base, pool, state.dict, {
      all: true, maxTilesUsed: maxTiles, bonuses: mode.bonuses,
      jokerPays: mode.jokerPays, layout: state.boardLayout, zone,
    }) || [];
    const within = (r, c) => r >= zone.r0 && r <= zone.r1 && c >= zone.c0 && c <= zone.c1;
    const inZone = all.filter(s => {
      const dr = s.move.dir === "V" ? 1 : 0, dc = s.move.dir === "H" ? 1 : 0;
      let anyNew = false;
      for (let i = 0; i < s.move.word.length; i++) {
        const r = s.move.row + i * dr, c = s.move.col + i * dc;
        if (!within(r, c)) return false;          // tout le mot doit tenir dans la zone
        if (!base[r][c]) anyNew = true;            // au moins une lettre nouvelle
      }
      return anyNew;
    });
    const seen = new Set(); const out = [];
    for (const s of inZone) {
      const k = `${s.move.word}@${s.move.row},${s.move.col},${s.move.dir}`;
      if (seen.has(k)) continue; seen.add(k); out.push(s);
      if (out.length >= 100) break;
    }
    state._editorSols = out;
    const modLabel = `${mods.ignoreBag ? " · sans sac" : ""}${mods.ignoreRack ? " · sans reliquat" : ""}`;
    renderSolutionList(out, out[0]?.move || null,
      `Supertop (${out.length})${modLabel} — clique pour aperçu`,
      "Aucun mot ne tient dans cette zone.");
    hideFeedback();
  }, 30);
}

// ============================================================
//  Settings modal
// ============================================================
// Affiche les sous-options pertinentes selon le mode de jeu choisi dans le menu.
function syncPlayModeRows() {
  const pm = $("#optPlayMode")?.value || "topping";
  const show = (id, on) => { const el = $(id); if (el) el.style.display = on ? "" : "none"; };
  // Duplicate : tirage auto + sélection auto du top + signalement des zéros.
  show("#rowAutoDraw", pm === "duplicate");
  show("#rowAutoTop", pm === "duplicate");
  show("#rowSignalZeros", pm === "duplicate");
}
/** ⚙️ Paramètres : jamais pour les joueurs du tournoi public ; grisé pendant une partie de
 *  tournoi (rien ne doit pouvoir y toucher à la formule en cours de partie). */
function reglagesBloques() {
  return PUBLIC_EVENT || (!!state.prepared && state.started && state.chronoFinal == null && !review.active);
}
function majBoutonReglages() {
  const b = document.getElementById("btnSettings");
  if (!b) return;
  b.hidden = PUBLIC_EVENT;
  const bloque = reglagesBloques();
  b.disabled = bloque;
  b.title = bloque ? "Paramètres indisponibles pendant une partie de tournoi" : "Paramètres";
  b.style.opacity = bloque ? ".4" : "";
  b.style.cursor = bloque ? "not-allowed" : "";
}
window.openSettings = () => {
  if (reglagesBloques()) return;
  $("#optPlayMode").value = state.settings.playMode || "topping";
  $("#optAutoDraw").checked = state.settings.autoDraw !== false;
  $("#optAutoTop").checked = state.settings.autoTop !== false;
  $("#optSignalZeros").checked = !!state.settings.signalZeros;
  $("#optPlayMode").onchange = syncPlayModeRows;
  syncPlayModeRows();
  $("#optGameMode").value = state.settings.gameMode;
  $("#optWithJoker").checked = state.settings.withJoker;
  $("#optRackPos").value = state.settings.rackPos;
  $("#optSortRack").checked = state.settings.sortRack;
  $("#optShowCoords").checked = state.settings.showCoords;
  $("#optShowPace").checked = state.settings.showPace !== false;
  $("#optColorTheme").value = state.settings.colorTheme || "classic";
  // Playlists Spotify des ambiances Noël et No! Hell! (stof, comme ces thèmes) : essai sur cet appareil.
  { const zone = $("#spotifyReglages"), dispo = !!document.querySelector('#optColorTheme option[value="noel"]');
    if (zone) zone.style.display = dispo ? "block" : "none";
    if (dispo) { $("#optSpotifyNoel").value = spotify.essai("noel"); $("#optSpotifyNohell").value = spotify.essai("nohell"); } }
  $("#optChronoType").value = state.settings.chronoType || "challenge";
  $("#optHighlightTop").checked = state.settings.highlightTop !== false;
  $("#optTimePerMove").value = state.settings.timePerMove;
  // Si la partie est en cours, on verrouille les "Paramètres de jeu"
  // (préférences perso restent modifiables).
  const inGame = state.started && state.chronoFinal == null;
  $("#optGameMode").disabled    = inGame;
  $("#optWithJoker").disabled   = inGame;
  $("#optTimePerMove").disabled = inGame;
  $("#optPlayMode").disabled    = inGame;
  $("#optAutoDraw").disabled    = inGame;
  // Indication visuelle
  const lockMsg = $("#settingsLock");
  if (lockMsg) lockMsg.hidden = !inGame;
  // Bouton « Nouvelle partie » ↔ « Arrêter la partie » selon l'état.
  const nb = $("#btnNewOrStop");
  if (nb) {
    nb.textContent = inGame ? "⏹ Arrêter la partie" : "Nouvelle partie";
    nb.onclick = inGame ? stopGameFromSettings : () => restartGame();
  }
  $("#settings").hidden = false;
};

// « Arrêter la partie » (depuis les paramètres OU la modale de pause).
// Règle anti-triche : une fois arrêtée, la partie est TERMINÉE — pas de relance
// (sinon on pourrait recommencer en connaissant les tops entrevus).
//   • TOURNOI  : on enregistre le résultat EN L'ÉTAT (coups joués), sans révéler
//                les tops restants, puis on quitte → partie verrouillée (non
//                rejouable, elle apparaît comme jouée au classement).
//   • ENTRAÎNEMENT : on CONSERVE la partie inachevée (une seule en mémoire) et on
//                quitte ; au prochain lancement d'entraînement, on propose de la
//                reprendre. (« Nouvelle partie » écrase cette sauvegarde.)
//   • SOLO (puzzle) : on quitte simplement (rien à enregistrer).
async function stopGameFromSettings() {
  const wasPrepared = !!state.prepared && !state.isPuzzle;
  const wasTraining = !state.prepared && !state.isPuzzle;
  // Figer le chrono. Si on arrête DEPUIS la pause, on reprend le temps figé au
  // moment de la pause (sinon stopChrono() rajouterait la durée de la pause).
  if (state.paused && state._pauseInfo && state._pauseInfo.elapsed != null) {
    if (chronoTimer) { clearInterval(chronoTimer); chronoTimer = null; }
    state.chronoFinal = state._pauseInfo.elapsed;
  } else {
    stopChrono();     // chronoFinal ≠ null → pas d'alerte beforeunload
  }
  stopMoveTimer();
  if (topWordTimer) { clearTimeout(topWordTimer); topWordTimer = null; }
  state.pending = [];
  { const m = document.getElementById("drawModal"); if (m) m.hidden = true; }
  { const re = document.getElementById("drawReopen"); if (re) re.hidden = true; }
  { const p = document.getElementById("dupTopPicker"); if (p) p.hidden = true; }
  { const s = document.getElementById("settings"); if (s) s.hidden = true; }
  { const pm = document.getElementById("pauseModal"); if (pm) pm.hidden = true; }
  state.paused = false;

  if (wasPrepared) {
    // Verrouiller : enregistrer en l'état (pas de reprise possible) sans révéler. Les coups non
    // joués (celui en cours compris) comptent dans le négatif, comme pour un abandon.
    if (!state.topsping) ajouteCoupsRestants("giveup");
    clearSavedTraining();
    if (state.prepared) clearSuspendedPrepared(state.prepared.id);
    try { await saveResultIfPrepared(); }
    catch (e) { console.error("Arrêt tournoi — sauvegarde KO:", e); }
    const tid = state._soloTid || TOURNAMENT_ID;
    window.location.href = tid ? `../index.html#tid=${tid}` : "../index.html#tab=prepared";
    return;
  }
  if (wasTraining) {
    // Arrêt explicite d'un entraînement : on abandonne la partie (pas de reprise)
    // et on RESTE sur la page → grille vidée + écran pré-départ + préférences ouvertes.
    clearSavedTraining();
    state.board = grilleVide();
    state.rack = [];
    state.pending = [];
    state.cursor = null;
    state.history = [];
    state.moveNo = 1;
    state.totalScore = 0;
    state.sumNeg = 0;
    state.topMove = null;
    state.bestAttempt = null;
    state.lastPlaced = [];
    state.lastTopCells = [];
    state.chronoPenalty = 0;
    state.chronoFinal = null;
    state.started = false;
    invasion.arrete();   // Invasion : plus d’araignées hors partie
    state.bag = { ...bagFor(state.settings.gameMode) };
    state.spareJokers = 0;
    $("#actionRowInGame").hidden = true;
    $("#actionRowPreStart").hidden = false;
    $("#btnPause").hidden = true;
    hideFeedback();
    renderBoard(); renderRack(); renderBag(); renderInfo();
    openSettings();
    return;
  }
  // Solo / autre : quitter sans enregistrer.
  window.location.href = "../index.html";
}
window.closeSettings = () => {
  const oldMode = state.settings.gameMode;
  const oldJoker = state.settings.withJoker;
  const oldPlayMode = state.settings.playMode;
  const oldAutoDraw = state.settings.autoDraw;
  // Partie de tournoi, ou partie en cours : la formule et ses réglages sont FIGÉS (champs grisés).
  // On ne les relit pas : le menu ne propose pas les formules superoriginales aux joueurs, et
  // relire sa valeur (vide) faisait repasser la partie en formule « Normal » — ex. Top/sous-top
  // joué sans sous-top après un simple passage par ⚙️ Paramètres.
  const formuleFigee = !!state.prepared || (state.started && state.chronoFinal == null);
  if (!formuleFigee) {
    state.settings.playMode = $("#optPlayMode").value || "topping";
    state.settings.autoDraw = $("#optAutoDraw").checked;
    state.settings.gameMode = $("#optGameMode").value || state.settings.gameMode;
    state.settings.withJoker = $("#optWithJoker").checked;
  }
  state.settings.autoTop = $("#optAutoTop").checked;
  state.settings.signalZeros = $("#optSignalZeros").checked;
  state.settings.rackPos = $("#optRackPos").value;
  state.settings.sortRack = $("#optSortRack").checked;
  state.settings.showCoords = $("#optShowCoords").checked;
  state.settings.colorTheme = $("#optColorTheme").value || "classic";
  state.settings.chronoType = $("#optChronoType").value || "challenge";
  state.settings.highlightTop = $("#optHighlightTop").checked;
  state.settings.showPace = $("#optShowPace").checked;
  if (!formuleFigee) state.settings.timePerMove = +$("#optTimePerMove").value || 0;
  saveSettings();
  saveSettingsToSupabase().catch(() => {});   // sync compte (silencieux si pas connecté ou pas de colonne)
  applyRackPos();
  let playlistChangee = false;
  if ($("#spotifyReglages")?.style.display === "block") for (const [amb, id] of [["noel", "#optSpotifyNoel"], ["nohell", "#optSpotifyNohell"]]) {
    const v = $(id).value.trim();
    if (v && !spotify.idPlaylist(v)) { flashFeedback("error", "Lien Spotify non reconnu", "Colle le lien de la playlist ou de l’album (Partager → Copier le lien)."); continue; }
    if (v !== spotify.essai(amb)) { spotify.changeEssai(amb, v); playlistChangee = true; }
  }
  applyColorTheme();
  if (playlistChangee) ambianceNoel()?.morceauSuivant();   // musique intégrée ↔ Spotify
  renderRack();
  renderBoard();
  renderMoveTimer();
  renderGameTitle();
  try { renderPace(); } catch (e) { console.error("[pace] rendu KO:", e); }
  $("#settings").hidden = true;
  // Si on a changé le mode (partie OU jeu) ou le joker, proposer de relancer
  if (oldMode !== state.settings.gameMode || oldJoker !== state.settings.withJoker ||
      oldPlayMode !== state.settings.playMode || oldAutoDraw !== state.settings.autoDraw) {
    if (state.started && !state.chronoFinal) {
      if (confirm("Mode de partie changé. Relancer une nouvelle partie ?")) restartGame();
    } else if (!state.started) {
      restartGame();
    }
  }
};
window.restartGame = () => {
  closeSettings();
  initGame();
  // En éditeur (et duplicate), l'écran « pré-démarrage » n'a pas de sens : on
  // relance directement une nouvelle session dans le même mode de jeu.
  if (state.settings.playMode === "editor") {
    // initGame est async (chargement dico) ; on attend qu'il soit prêt.
    const go = () => { if (state.dict) startGame(); else setTimeout(go, 50); };
    go();
  }
};

// ============================================================
//  Init / démarrage / fin de partie
// ============================================================
// Sur mobile, on aplatit la hiérarchie DOM pour pouvoir contrôler l'ordre vertical
// (display:contents ne fonctionne pas fiablement avec `order` sous Safari iOS).
let _origParents = null;   // mémorise l'ordre DOM d'origine pour restaurer le desktop
function applyMobileLayout() {
  if (!window.matchMedia("(max-width: 700px)").matches) return;
  if (document.body.dataset.mobileLayout === "1") return;
  const layout = document.querySelector(".layout");
  const leftCol = document.querySelector(".left-col");
  const rightCol = document.querySelector(".right-col");
  const gameWrap = document.querySelector(".game-wrap");
  if (!layout || !leftCol || !rightCol || !gameWrap) return;
  // Promouvoir les enfants au niveau .layout dans l'ordre souhaité
  const titleRow      = rightCol.querySelector(".title-row");
  const infoBar       = rightCol.querySelector(".info-bar");
  const timerChip     = rightCol.querySelector(".move-timer-chip");
  const preStartRow   = rightCol.querySelector("#actionRowPreStart");
  const inGameRow     = rightCol.querySelector("#actionRowInGame");
  const feedback      = rightCol.querySelector("#feedbackZone");
  const review        = rightCol.querySelector(".review-panel");
  const bag           = rightCol.querySelector(".bag-display");
  const board         = gameWrap.querySelector(".board");
  const rackRow       = gameWrap.querySelector(".rack-row");
  const clavier       = gameWrap.querySelector("#clavierConsonnes");   // Voyelles : sous le chevalet
  const tsHud         = document.getElementById("tsHud");   // TopSping : tableau d'affichage sous le titre
  const els = [titleRow, tsHud, infoBar, timerChip, preStartRow, feedback, board, inGameRow, rackRow, clavier, review, bag].filter(Boolean);
  // Mémoriser l'ordre d'origine des parents concernés (pour restauration desktop)
  const parents = [...new Set(els.map(e => e.parentNode))];
  _origParents = parents.map(p => ({ parent: p, children: [...p.children] }));
  // Ordre mobile : title → info → timer → preStart → feedback → board → pictos+⌫+✓ → rack
  els.forEach(el => layout.appendChild(el));
  document.body.dataset.mobileLayout = "1";
}
// Restaure la hiérarchie DOM desktop (réversibilité → test sur PC en rétrécissant).
function restoreDesktopLayout() {
  if (document.body.dataset.mobileLayout !== "1" || !_origParents) return;
  for (const { parent, children } of _origParents) {
    for (const ch of children) parent.appendChild(ch);   // ré-append dans l'ordre d'origine
  }
  _origParents = null;
  document.body.dataset.mobileLayout = "";
}
applyMobileLayout();
// Bascule mobile ⇄ desktop au redimensionnement (permet de simuler le mobile sur
// PC en rétrécissant la fenêtre, et c'est aussi du responsive correct).
let _layoutResizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(_layoutResizeTimer);
  _layoutResizeTimer = setTimeout(() => {
    if (window.matchMedia("(max-width: 700px)").matches) applyMobileLayout();
    else restoreDesktopLayout();
  }, 150);
});

// Détection plateforme : Mac (Cmd) vs Windows/Linux (Ctrl)
const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
// Remplace dynamiquement les libellés "Ctrl/Cmd+X" en "Cmd+X" ou "Ctrl+X"
// dans tous les attributs data-tip pour qu'ils collent à la plateforme du visiteur.
document.querySelectorAll("[data-tip]").forEach(el => {
  const tip = el.getAttribute("data-tip");
  if (!tip) return;
  // Pattern "Ctrl/Cmd+K" → "Ctrl+K" ou "Cmd+K" selon plateforme
  const adapted = tip
    .replace(/Ctrl\/Cmd\+/g, IS_MAC ? "Cmd+" : "Ctrl+")
    .replace(/Cmd\/Ctrl\+/g, IS_MAC ? "Cmd+" : "Ctrl+");
  if (adapted !== tip) el.setAttribute("data-tip", adapted);
});

// Info-bulles non-persistantes : sur clic d'un élément [data-tip], ajoute
// .show-tip pendant 1 s puis l'enlève. Compatible avec l'action native du
// bouton (les deux se produisent au même clic).
document.addEventListener("click", (e) => {
  const el = e.target.closest && e.target.closest("[data-tip]");
  if (!el) return;
  if (el._tipTimer) clearTimeout(el._tipTimer);
  el.classList.add("show-tip");
  el._tipTimer = setTimeout(() => el.classList.remove("show-tip"), 1000);
});

// Empêcher le double-tap zoom sur iOS Safari (qui ignore parfois user-scalable=no).
// On NE bloque le double-tap QUE sur le fond — les boutons et tuiles restent
// totalement réactifs aux tap rapides successifs.
if (window.matchMedia("(max-width: 700px)").matches) {
  let _lastTap = 0;
  document.addEventListener("touchend", (e) => {
    const target = e.target;
    // Tap sur élément interactif → pas de blocage (sinon les ⌫/✓/tuiles deviennent lents)
    if (target.closest && target.closest("button, .tile, td, a, input, select")) {
      _lastTap = Date.now();
      return;
    }
    const now = Date.now();
    if (now - _lastTap < 350) e.preventDefault();
    _lastTap = now;
  }, { passive: false });
  // Désactiver le gesture pinch-to-zoom de Safari iOS
  document.addEventListener("gesturestart", (e) => e.preventDefault());
  document.addEventListener("gesturechange", (e) => e.preventDefault());
  document.addEventListener("gestureend", (e) => e.preventDefault());
}


// Ajoute les formules « superoriginales » au sélecteur d'entraînement, mais
// UNIQUEMENT pour stof EN MODE ADMIN (superadmin). Les autres — y compris stof
// hors mode admin — ne les voient pas.
function populateAdminModes() {
  const isSuperAdmin = (localStorage.getItem("currentPseudo") || "").toLowerCase() === "stof"
    && localStorage.getItem("topissimo:superadmin") === "1";
  if (!isSuperAdmin) {
    // Formules du tournoi de la Mort (clos) : à l'entraînement pour tous les joueurs du club.
    const selF = $("#optGameMode");
    if (selF && !PUBLIC_EVENT && !selF.dataset.mortDone) {
      const grp = document.createElement("optgroup");
      grp.label = "💀 Formules du tournoi de la Mort";
      for (const key of FORMULES_MORT) {
        if (!GAME_MODES[key]) continue;
        const o = document.createElement("option");
        o.value = key; o.textContent = `${GAME_MODES[key].label} (${TITRES_MORT[key]})`;
        grp.appendChild(o);
      }
      selF.appendChild(grp);
      selF.dataset.mortDone = "1";
      if (FORMULES_MORT.includes(state.settings.gameMode)) selF.value = state.settings.gameMode;
    }
    // Mode « Éditeur » (construction de partie) : réservé au superadmin également.
    const edOpt = document.querySelector('#optPlayMode option[value="editor"]');
    if (edOpt) edOpt.remove();
    // Thème Halloween : réservé au superadmin… et imposé au tournoi public.
    // (Tournoi de Noël : l'ambiance Noël / No! Hell! choisie s'applique d'elle-même, voir themeCouleur.)
    if (PUBLIC_EVENT && !PUBLIC_NOEL) { state.settings.colorTheme = "halloween"; applyColorTheme(); }
    else {
      document.querySelector('#optColorTheme option[value="halloween"]')?.remove();
      document.querySelector('#optColorTheme option[value="noel"]')?.remove();   // thèmes Noël et No Hell : stof seulement
      document.querySelector('#optColorTheme option[value="nohell"]')?.remove();
      if (["halloween", "noel", "nohell"].includes(state.settings.colorTheme)) { state.settings.colorTheme = "classic"; applyColorTheme(); }
    }
    if (PUBLIC_EVENT) {
      const home = $("#btnHome");
      if (home) { home.href = PAGE_PUBLIQUE; home.textContent = "← Tournoi"; }
    }
    return;
  }
  const sel = $("#optGameMode");
  if (!sel || sel.dataset.adminDone) return;
  const grp = document.createElement("optgroup");
  grp.label = "Formules superoriginales";
  for (const [key, m] of Object.entries(GAME_MODES)) {
    if (!m.stofOnly || m.hidden) continue;
    const o = document.createElement("option");
    o.value = key; o.textContent = m.label;
    grp.appendChild(o);
  }
  // TopSping (tournoi contre le top) : sa propre partie, en mode test (rien n'est enregistré).
  const ts = document.createElement("option");
  ts.value = "topsping"; ts.textContent = "TopSping 🎾 — tournoi contre le top (test)";
  grp.appendChild(ts);
  sel.appendChild(grp);
  sel.addEventListener("change", () => {
    if (sel.value !== "topsping") return;
    sel.value = state.settings.gameMode === "topsping" ? "duplicate" : state.settings.gameMode;   // ne pas l'enregistrer comme formule
    location.href = "game.html?topsping=ts1";
  });
  sel.dataset.adminDone = "1";
}

async function initGame() {
  cadeauOuvert = false;   // thème Noël : chaque nouvelle partie commence par un cadeau à ouvrir
  captureSwVersion();   // détecter un éventuel service worker périmé
  populateAdminModes();
  majBoutonReglages();   // tournoi public : pas de ⚙️ Paramètres
  state.bag = { ...bagFor(state.settings.gameMode) };
  state.prepared = null;
  state.isPuzzle = false;
  state.preparedIdx = 0;
  // Mode joker (ou joker payant) : extraire les 2 jokers du sac et les stocker à part
  if (effJoker()) {
    state.spareJokers = state.bag["?"] || 0;
    state.bag["?"] = 0;
  } else {
    state.spareJokers = 0;
  }
  // Grille random (entraînement) : disposition des bonus tirée pour cette partie.
  state.boardLayout = layoutPourMode(state.settings.gameMode);   // Grille random / Grille cœur
  state.snakeEnds = null;   // mode Snake : extrémités du serpent
  state.hiddenCells = new Set();   // mode Lettre cachée : cases retournées

  state.board = grilleVide();
  state.rack = [];
  state.pending = [];
  state.cursor = null;
  state._drawPhase = false;
  state._dupLast = null;
  state._dupSols = null;
  state._dupBaseBoard = null;
  { const p = document.getElementById("dupTopPicker"); if (p) p.hidden = true; }
  { const d = document.getElementById("drawModal"); if (d) d.hidden = true; }
  { const re = document.getElementById("drawReopen"); if (re) re.hidden = true; }
  state._editor = false;
  state._editorSols = null;
  state._editorBase = null;
  state._editorSel = null;
  state._coups = [];
  if (state._stCleanup) { state._stCleanup(); state._stCleanup = null; }
  hideEditorToolbar();
  state.moveNo = 1;
  state.totalScore = 0;
  state.sumNeg = 0;
  state.topMove = null;
  state.lastTop = null;
  state.started = false;
  invasion.arrete();   // Invasion : plus d’araignées hors partie
  state.chronoStart = null;
  state.chronoPenalty = 0;
  state.chronoFinal = null;
  state.lastPlaced = [];
  state.lastTopCells = [];
  state.invalidCells = [];
  state.history = [];
  state.moveStart = null;
  state.moveTimeLeft = 0;
  if (chronoTimer) { clearInterval(chronoTimer); chronoTimer = null; }
  if (moveTimer) { clearInterval(moveTimer); moveTimer = null; }
  if (topWordTimer) { clearTimeout(topWordTimer); topWordTimer = null; }
  // Reset UI review s'il était activé
  review.active = false;
  review.replayMode = false;
  document.body.classList.remove("in-review");
  document.body.classList.remove("review-replay");
  review.game = null;
  review.result = null;
  review.historyByMove = {};
  $("#reviewPanel").hidden = true;
  if (typeof closeReviewDict === "function") closeReviewDict();
  // Masquer le bouton Revoir (n'a de sens qu'en fin de partie)
  if (_btnReview) { _btnReview.hidden = true; _btnReview.disabled = true; _btnReview.classList.remove("active"); }
  // (rien à reset côté layout)
  document.querySelector(".info-bar")?.style.removeProperty("display");
  $("#endModal").hidden = true;
  $("#actionRowPreStart").hidden = false;
  $("#actionRowInGame").hidden = true;
  renderInfo();
  renderBoard();
  renderRack();
  applyRackPos();
  applyColorTheme();
  updateTournamentNavButtons();
  renderGameTitle();
  // ⚠️ ORDRE CRITIQUE : on charge la partie pré-tirée AVANT le dictionnaire.
  // Le bouton « Démarrer » est cliquable dès maintenant (actionRowPreStart est
  // visible) ; or le chargement du dictionnaire ci-dessous est long (~1 s au
  // 1er chargement). Si on chargeait la partie APRÈS le dico, un clic pendant
  // cette attente verrait state.prepared encore null → nextMove() tomberait
  // dans le tirage ALÉATOIRE de l'entraînement → « 1er tirage erroné ».
  // En chargeant ici, state.prepared est garanti prêt avant tout démarrage.
  let _freshlyLoaded = false;
  if (TOPSPING_TEST && !PREPARED_ID && isSuperAdminSession()) {
    try { await tsChargeTest(TOPSPING_TEST); }
    catch (e) { showFeedback("error", "Impossible de charger TopSping", e.message); return; }
  }
  if (PREPARED_ID && String(state.prepared?.id) !== String(PREPARED_ID)) {
    showFeedback("", "Chargement de la partie…", "");
    try {
      await loadPreparedGame(PREPARED_ID);
      _freshlyLoaded = true;
    } catch (e) {
      showFeedback("error", "Impossible de charger la partie", e.message);
      return;
    }
    // Vérification préalable silencieuse : s'assurer que le premier coup est cohérent
    // avant d'afficher quoi que ce soit au joueur.
    const verifyErr = verifyPreparedGame(state.prepared);
    if (verifyErr) {
      showFeedback("error", "Données de partie invalides", verifyErr);
      console.error("[verifyPreparedGame]", verifyErr, state.prepared);
      return;
    }
  }
  // Auto-réparation « 1er tirage erroné » EN BACKSTAGE : si l'état pré-tiré
  // provient de la mémoire (loadPreparedGame n'a PAS été rejoué car l'id était
  // déjà en place — cas de réentrée/cache où les données peuvent être périmées),
  // on compare le tirage du 1er coup en mémoire à celui réellement stocké en
  // base. En cas de divergence, on recharge silencieusement la page : la
  // nouvelle lecture repart de la base, le bon tirage s'affiche, et on revérifie.
  // Le joueur ne voit qu'un bref écran de chargement, jamais le mauvais tirage.
  if (PREPARED_ID && !_freshlyLoaded) {
    const ok = await healFirstTirage(PREPARED_ID);
    if (!ok) return;   // un rechargement est en cours
  } else if (PREPARED_ID) {
    // Chargement neuf et cohérent : on purge le compteur de tentatives.
    try { sessionStorage.removeItem(`pgHeal_${PREPARED_ID}`); } catch {}
  }
  if (!state.dict) {
    // (Pas de feedback "Chargement du dictionnaire" — UX silencieuse)
    state.dict = await new Dictionary().load("ods9.txt");
    // Le bouton ✓ (démarrer) est cliquable avant la fin de ce chargement : si la
    // partie a démarré entre-temps, le top du coup courant n'a pas pu être calculé.
    // On le (re)calcule maintenant que le dico est prêt.
    if (state._topPending) { ensureTopReady(); renderInfo?.(); }
  }
  // Charger les préférences perso depuis Supabase (asynchrone, silencieux)
  loadSettingsFromSupabase().catch(() => {});
  // Mode REVIEW d'une partie pré-tirée jouée
  if (REVIEW_ID) {
    try {
      await enterReviewMode(REVIEW_ID);
    } catch (e) {
      showFeedback("error", "Impossible d'afficher la partie", e.message);
    }
    return;
  }
  // Mode REVIEW d'une partie FFSC importée (handoff via sessionStorage)
  if (FFSC_REVIEW) {
    try {
      if (FFSC_DIRECT) await chargePartieDirect();
      enterFfscReviewMode();
    } catch (e) {
      showFeedback("error", "Impossible d'afficher la partie", e.message);
    }
    return;
  }
  // Direct FFSc : jouer une partie de tournoi en même temps que la salle
  if (FFSC_LIVE) {
    try {
      await enterFfscLiveMode();
    } catch (e) {
      showFeedback("error", "Impossible de suivre la partie en direct", e.message);
    }
    return;
  }
  // Mode REVIEW d'un entraînement
  if (TRAINING_ID) {
    try {
      await enterTrainingReviewMode(TRAINING_ID);
    } catch (e) {
      showFeedback("error", "Impossible d'afficher l'entraînement", e.message);
    }
    return;
  }
  // Mode PUZZLE : tenter un seul coup d'une partie pré-tirée
  if (PUZZLE_GAME_ID) {
    try {
      await enterPuzzleMode(PUZZLE_GAME_ID, PUZZLE_MOVE_NO);
    } catch (e) {
      showFeedback("error", "Impossible de charger le puzzle", e.message);
    }
    return;
  }
  // (Le chargement de la partie pré-tirée a déjà été fait plus haut, AVANT le
  // dictionnaire — voir « ORDRE CRITIQUE ».)
  // Partie de TOURNOI mise en pause puis rechargée (retour d'une autre appli, même
  // des heures après) → on la restaure au coup exact, en pause.
  if (PREPARED_ID && await restorePausedPrepared(PREPARED_ID)) return;
  // Partie de tournoi DÉJÀ TERMINÉE (ex. finie sur un autre appareil) rouverte via
  // un « Continuer » périmé ou un lien direct : on bascule en REVUE au lieu de la
  // rejouer (sinon on écraserait le résultat). Exception : le mode admin, où l'on
  // « teste » volontairement une partie déjà jouée (test non enregistré).
  if (PREPARED_ID && _preparedFinishedOnServer && !isSuperAdminSession()) {
    location.replace(`game.html?review=${PREPARED_ID}${TOURNAMENT_ID ? `&tid=${TOURNAMENT_ID}` : ""}`);
    return;
  }
  // Si aucune URL spéciale, et qu'on a un entraînement en pause sauvegardé → restaurer
  if (!PREPARED_ID && !TRAINING_ID && !PUZZLE_GAME_ID && !REVIEW_ID && !state.topsping) {
    if (restorePausedTraining()) return;
  }
  hideFeedback();
  if (bloqueMortMobile()) return;
  if (currentMode().cube) { await proposeAmbianceNoel(); await proposeGrilleSombre(); }
  // Tournoi de Noël : le cadeau a été ouvert sur la page du tournoi → le cube se déballe tout de
  // suite (la surprise), puis viennent les règles ; « Démarrer » lance ensuite la partie.
  if (tournoiNoel && PREPARED_ID && cadeauEmballe()) { await new Promise(r => setTimeout(r, 600)); await ouvreCadeau(); }
  // Partie de tournoi à formule particulière : la fenêtre des règles s'ouvre dès
  // l'arrivée, AVANT « Démarrer ». On peut revenir au tournoi sans jouer, ou fermer
  // la fenêtre puis cliquer sur « Démarrer » (elle ne se rouvre pas au départ).
  const cleMode = state.settings.gameMode;
  if (PREPARED_ID && state.prepared?._pret && !state.started && REGLES[cleMode] && !currentMode().page && !reglesVues.has(cleMode)) {
    reglesVues.add(cleMode);
    const tid = tournoiMortId || TOURNAMENT_ID;
    const retour = PUBLIC_EVENT ? PAGE_PUBLIQUE : `../index.html${tid ? `#tid=${tid}` : ""}`;
    // Tournoi de Noël : pas de retour ; « ▶ Démarrer » ferme les règles et lance la partie.
    if (tournoiNoel) afficheRegles(cleRegles(cleMode), null, null, null, "▶ Démarrer").then(() => { if (!state.started) $("#btnStart")?.click(); });
    else afficheRegles(cleRegles(cleMode), titresMort ? nomFormule(cleMode, false) : null, titresMort ? modeNomOrigine(cleMode) : null, retour, "J'ai compris");
  } else if (tournoiNoel && PREPARED_ID && !state.started) document.body.classList.add("noel-demarrer");   // règles non affichées : bouton Démarrer visible
}

// Mode "puzzle" : on charge une partie pré-tirée et on plante le plateau au coup
// spécifié pour que le joueur essaie de retrouver le top. Pas de sauvegarde.
async function enterPuzzleMode(gameId, moveNo) {
  showFeedback("", "Chargement du puzzle…", "");
  if (!window._sb) await loadSupabaseClient();
  // S'assurer que la session d'auth est restaurée AVANT la requête : sinon RLS
  // peut renvoyer 0 ligne (rôle anonyme) et single() échoue avec un message vide.
  try { await window._sb.auth.getSession(); } catch { /* non bloquant */ }

  // On NE filtre PAS avec .single() (qui transforme "0 ligne" en erreur opaque
  // sans message). On récupère la liste et on diagnostique nous-mêmes.
  const { data: rows, error } = await window._sb
    .from("prepared_games").select("*").eq("id", gameId);
  if (error) {
    console.error("[enterPuzzleMode] erreur Supabase:", error);
    throw new Error(`Erreur base : ${error.message || error.code || "inconnue"}`);
  }
  if (!rows || rows.length === 0) {
    console.error("[enterPuzzleMode] aucune partie pré-tirée id=", gameId,
      "— probablement supprimée/régénérée alors que les résultats y réfèrent encore.");
    throw new Error(`Cette partie (id ${gameId}) n'existe plus en base — elle a sans doute été régénérée. Le rejeu de ce solo n'est plus disponible.`);
  }
  const g = rows[0];
  // Tournoi d'origine du solo (depuis la base), pour router le bouton retour même
  // si l'URL ne portait pas de tid (solo lancé depuis les stats/records).
  state._soloTid = g.tournament_id || TOURNAMENT_ID || null;

  if (!Array.isArray(g.moves) || g.moves.length === 0) {
    console.error("[enterPuzzleMode] g.moves invalide:", g.moves);
    throw new Error("Données de partie corrompues (aucun coup).");
  }
  const idx = moveNo - 1;
  if (idx < 0 || idx >= g.moves.length || !g.moves[idx]) {
    throw new Error(`Coup ${moveNo} introuvable (la partie ne compte que ${g.moves.length} coups).`);
  }
  // Appliquer les coups 0..idx-1 au plateau
  let board = grilleVide();
  for (let i = 0; i < idx; i++) {
    const prevTop = g.moves[i]?.top;
    if (!prevTop || !prevTop.word) {
      console.error("[enterPuzzleMode] coup précédent sans top, i=", i, g.moves[i]);
      throw new Error(`Données corrompues au coup ${i + 1} (top manquant).`);
    }
    try {
      board = applyMove(board, prevTop);
    } catch (e) {
      console.error("[enterPuzzleMode] applyMove a échoué au coup", i + 1, prevTop, e);
      throw new Error(`Impossible de reconstituer le plateau au coup ${i + 1}.`);
    }
  }
  state.board = board;
  // Contexte des coups précédents (coups 1..idx-1), conservé pour la review du
  // solo : sans lui, Revoir reconstruirait le plateau depuis le vide et
  // n'afficherait que le top isolé (et calculerait les « autres solutions » sur
  // une grille vide). On en garde une copie profonde.
  state._puzzleBaseBoard = board.map(r => r.slice());
  // Préparer un faux "prepared" mono-coup pour réutiliser tout le moteur
  state.prepared = {
    id: g.id,
    name: `${g.name} — coup ${moveNo}`,
    mode: g.mode,
    withJoker: g.with_joker,
    timePerMove: g.time_per_move,
    moves: [g.moves[idx]],   // une seule "partie"
  };
  state.boardLayout = g.moves?.[0]?._layout || null;   // grille random (solo rejouer)
  state.preparedIdx = 0;
  // Synchroniser state.moveNo sur la position réelle dans la partie, pour que
  // les règles dépendantes du numéro de coup (ex. : exception 1er coup) ne
  // s'appliquent qu'au vrai premier coup (moveNo=1), pas à tous les puzzles.
  state.moveNo = moveNo;
  state.settings.gameMode = g.mode;
  state.settings.withJoker = g.with_joker;
  state.settings.timePerMove = g.time_per_move;
  // Marquer ce mode comme "puzzle" pour ne pas sauvegarder à la fin
  state.isPuzzle = true;
  renderGameTitle();
  renderBoard();
  hideFeedback();
  // Le bouton « retour » doit ramener au TOURNOI d'où vient le solo, et s'appeler
  // « ← Tournoi ». On masque « ← Accueil » et on affiche le bouton dédié (dès qu'on
  // connaît le tournoi, via l'URL ou via la base).
  if (state._soloTid) {
    const btnHome = $("#btnHome");
    if (btnHome) btnHome.hidden = true;
    if (_btnBackToTournament) _btnBackToTournament.hidden = false;
  }
  // On lance directement le coup (pas d'écran « Appuie sur Entrée »).
  startGame();
}

async function enterTrainingReviewMode(id) {
  showFeedback("", "Chargement de l'entraînement…", "");
  if (!window._sb) await loadSupabaseClient();
  const { data: t, error } = await window._sb.from("training_games").select("*").eq("id", id).single();
  if (error) throw new Error(error.message);
  // Reconstituer un objet "game" + result équivalent pour reuser le moteur de review
  const fakeGame = {
    id: t.id,
    name: `Entraînement du ${(t.created_at || "").slice(0,10)}`,
    mode: t.mode,
    with_joker: t.with_joker,
    time_per_move: t.time_per_move,
    moves: (t.history || []).filter(h => h.top).map(h => ({
      moveNo: h.moveNo,
      rack: h.rack,
      top: {
        word: h.top.word, row: h.top.row, col: h.top.col, dir: h.top.dir,
        blanks: h.top.blanks || [], score: h.top.score, words: h.top.words || [],
      },
    })),
  };
  const fakeResult = {
    total_score: t.total_score, sum_neg: t.sum_neg,
    total_time_seconds: t.total_time_seconds, details: t.history,
  };
  review.active = true;
  document.body.classList.add("in-review");
  $("#bagDisplay") && ($("#bagDisplay").hidden = true);   // pas de sac en review
  review.game = fakeGame;
  review.result = fakeResult;
  review.historyByMove = {};
  for (const h of (t.history || [])) review.historyByMove[h.moveNo] = h;
  state.history = t.history || [];
  review.step = 1;
  review.replayMode = false;
  state.started = false;
  invasion.arrete();   // Invasion : plus d’araignées hors partie
  state.settings.gameMode = t.mode;
  state.settings.withJoker = t.with_joker;
  state.settings.timePerMove = t.time_per_move;
  renderGameTitle();
  document.querySelector(".info-bar")?.style.setProperty("display", "none");
  $("#reviewPanel").hidden = false;
  showFeedback("success", `📺 ${fakeGame.name}`,
    `Score : <strong>${t.total_score}</strong> · Négatif : <strong>${t.sum_neg}</strong> · Temps : <strong>${fmtChrono(t.total_time_seconds || 0)}</strong>`);
  renderReviewStep();
}

// Onglet « En direct » : lit la partie (tirages + tops publiés) via la fonction FFSc et
// la passe au mode « revoir » comme une partie importée.
async function chargePartieDirect() {
  showFeedback("", "Lecture de la partie sur le site en direct…", "");
  if (!window.SUPABASE_URL) await loadSupabaseClient();
  const url = new URL(`${window.SUPABASE_URL}/functions/v1/smart-worker`);
  url.searchParams.set("action", "partie");
  url.searchParams.set("tournoi", FFSC_DIRECT);
  url.searchParams.set("numero", URL_PARAMS.get("numero") || "1");
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`site FFSc indisponible (HTTP ${res.status})`);
  const data = await res.json();
  if (!data.moves?.length) throw new Error("Aucun coup publié pour l'instant.");
  sessionStorage.setItem("ffscReview", JSON.stringify({
    player: null, serie: null, tournoi: URL_PARAMS.get("nom") || "Tournoi FFSc", tournoiId: FFSC_DIRECT,
    partie: { numero: +(URL_PARAMS.get("numero") || 1), meta: data.meta || {}, moves: data.moves, coups: [], total: null, topTotal: null },
  }));
}

// Revoir une partie FFSC importée (données passées via sessionStorage par app.js).
// Aucun appel réseau : on reconstitue fakeGame/historyByMove à partir des
// tirages + tops (export TXT) et de la feuille de route (coups joués / négatifs).
function enterFfscReviewMode() {
  const raw = sessionStorage.getItem("ffscReview");
  if (!raw) throw new Error("Aucune partie à afficher (relance l'import).");
  const { player, serie, tournoi, tournoiId, partie, retour } = JSON.parse(raw);
  if (!partie || !partie.moves) throw new Error("Données de partie incomplètes.");
  // Clé stable de persistance des saisies (id tournoi + n° partie).
  review._ffscKey = `${tournoiId || tournoi || "x"}:${partie.numero}`;

  const fakeGame = {
    id: null,
    name: `${tournoi || "Tournoi"} — Partie ${partie.numero}${partie.table != null ? " (table " + partie.table + ")" : ""}`,
    mode: partie.meta?.mode || "duplicate",
    with_joker: false,
    time_per_move: 0,
    moves: (partie.moves || []).filter(h => h.top).map(h => ({
      moveNo: h.moveNo,
      rack: h.rack,
      top: {
        word: h.top.word, row: h.top.row, col: h.top.col, dir: h.top.dir,
        blanks: h.top.blanks || [], score: h.top.score, words: h.top.words || [],
      },
    })),
  };
  // Feuille de route → "ce que tu as joué" par coup.
  review.historyByMove = {};
  review.game = fakeGame;           // requis pour la clé de sauvegarde des picks
  loadReviewPicks();                // restaure les sélections de la session (rapide)
  loadPicksRemote();                // puis écrase avec la sauvegarde permanente (profil)
  const hist = [];
  for (const c of (partie.coups || [])) {
    const h = {
      moveNo: c.moveNo,
      played: c.word || null,
      playerScore: c.playerScore,
      neg: c.neg,
      status: c.status === "top" ? "top" : "submit",
    };
    review.historyByMove[c.moveNo] = h;
    hist.push(h);
  }

  review.active = true;
  document.body.classList.add("in-review");
  $("#bagDisplay") && ($("#bagDisplay").hidden = true);
  review.game = fakeGame;
  review.result = { total_score: partie.total, sum_neg: partie.total != null && partie.topTotal != null ? partie.total - partie.topTotal : null, total_time_seconds: 0, details: hist };
  state.history = hist;
  review.step = 1;
  review.replayMode = false;
  state.started = false;
  invasion.arrete();   // Invasion : plus d’araignées hors partie
  state.settings.gameMode = fakeGame.mode;
  state.settings.withJoker = false;
  renderGameTitle();
  document.querySelector(".info-bar")?.style.setProperty("display", "none");
  $("#btnStart") && ($("#btnStart").hidden = true);
  $("#btnSheetReview") && ($("#btnSheetReview").hidden = true);
  // Le bouton « ← Accueil » revient à la LISTE DES PARTIES du tournoi (onglet
  // perso ré-ouvert + ré-import), au lieu de l'accueil Tournois.
  const _home = $("#btnHome");
  if (FFSC_DIRECT) {
    // Partie suivie en direct : retour à l'onglet, et on s'ouvre sur le DERNIER coup
    // publié (on remonte ensuite jusqu'au premier avec la navigation).
    if (_home) { _home.href = "../index.html#tab=direct"; _home.textContent = "← En direct"; }
    $("#reviewPanel").hidden = false;
    review.step = fakeGame.moves.length;
    const topTotal = fakeGame.moves.reduce((a, m) => a + (m.top?.score || 0), 0);
    showFeedback("success", `📡 ${tournoi || ""} — Partie ${partie.numero}`,
      `${fakeGame.moves.length} coup${fakeGame.moves.length > 1 ? "s" : ""} publié${fakeGame.moves.length > 1 ? "s" : ""} · Top cumulé : <strong>${topTotal}</strong> · recharge la page pour les coups suivants`);
    renderReviewStep();
    return;
  }
  if (_home && retour === "direct") { _home.href = "../index.html#tab=direct"; _home.textContent = "← En direct"; }
  else if (_home && tournoiId) { _home.href = `../index.html?ffscTournoi=${encodeURIComponent(tournoiId)}`; _home.textContent = "← Parties"; }
  $("#reviewPanel").hidden = false;
  const negTot = (partie.total != null && partie.topTotal != null) ? partie.total - partie.topTotal : null;
  showFeedback("success", `📺 ${player || ""} — Partie ${partie.numero}`,
    `Score : <strong>${partie.total ?? "—"}</strong> · Top : <strong>${partie.topTotal ?? "—"}</strong>${negTot != null ? ` · Négatif : <strong>${negTot}</strong>` : ""}${serie ? ` · Série ${serie}` : ""}`);
  renderReviewStep();
}

// ============================================================
//  DIRECT FFSc : jouer une partie de tournoi en même temps que la salle
// ============================================================
//  game.html?ffsclive=1&tournoi=26922&numero=1&nom=Coupe%20de%20Savoie[&t=180]
//
//  Une « partie préparée » dont les coups arrivent au fil de l'eau. On rejoint
//  au coup en cours, les tops précédents déjà posés. Le tirage s'affiche dès
//  que la FFSc le publie ; on joue comme en duplicate (le dernier mot validé est
//  retenu et peut être remplacé) ; le coup se clôt à la publication du top
//  officiel, qui est posé sur la grille : la partie reste calée sur la salle.
//  Rien n'est enregistré dans les résultats de tournoi du club.
//
//  &rejeu=S [&depuis=K] : rejoue une partie TERMINÉE comme si elle était en
//  direct (chaque tirage reste S secondes avant son top), à partir du coup K.
//  Sert aux essais et à la démonstration.
// ============================================================
const LIVE_POLL_MS = 15000;       // un coup dure ~3 min : 15 s suffisent
const LIVE_STATUS_MS = 60000;     // « partie à venir / en cours / terminée »

function ffscFnUrl() { return `${window.SUPABASE_URL}/functions/v1/smart-worker`; }

// L'action « raw » de la fonction serveur relaie une page endirect telle quelle
// (le navigateur ne peut pas appeler ffsc.fr directement, CORS).
async function ffscRaw(path) {
  const r = await fetch(`${ffscFnUrl()}?action=raw&path=${encodeURIComponent(path)}`, { cache: "no-store" });
  if (!r.ok) throw new Error(`site FFSc indisponible (${r.status})`);
  return r.text();
}

const LIVE_ROWS = "ABCDEFGHIJKLMNO";
// « H 5 » = horizontal (ligne puis colonne), « 5E » = vertical.
function liveParsePos(label) {
  const s = String(label || "").replace(/\s+/g, "").toUpperCase();
  let m = /^([A-O])(\d{1,2})$/.exec(s);
  if (m) return { row: LIVE_ROWS.indexOf(m[1]), col: +m[2] - 1, dir: "H", pos: s };
  m = /^(\d{1,2})([A-O])$/.exec(s);
  if (m) return { row: LIVE_ROWS.indexOf(m[2]), col: +m[1] - 1, dir: "V", pos: s };
  return null;
}
// « ALC(O)VE » : la lettre entre parenthèses est le joker.
function liveParseWord(raw) {
  const word = [], blanks = [];
  let inBlank = false;
  for (const ch of String(raw)) {
    if (ch === "(") { inBlank = true; continue; }
    if (ch === ")") { inBlank = false; continue; }
    if (!/[A-Za-z]/.test(ch)) continue;
    if (inBlank) blanks.push(word.length);
    word.push(ch.toUpperCase());
  }
  return { word: word.join(""), blanks };
}
// « -ETWUIAB » = rejet du reliquat ; « ENO+TIOP » = reliquat ENO + tirage TIOP.
function liveParseRack(field) {
  let s = String(field || "").trim();
  const freshRack = s.startsWith("-");
  if (freshRack) s = s.slice(1);
  let kept = "";
  if (s.includes("+")) { const [k, d] = s.split("+"); kept = (k || "").toUpperCase(); s = (k || "") + (d || ""); }
  return { rack: s.toUpperCase(), freshRack, kept };
}

// Export texte de la FFSc → coups. Particularité du format : la ligne N porte le
// tirage du coup N mais le top du coup N−1 ; le top du dernier coup vient sur une
// ligne non numérotée. Un tirage peut donc être publié sans top : c'est le coup
// en cours de réflexion dans la salle.
function liveParseExport(txt) {
  const rackBy = {}, topBy = {};
  let last = 0, max = 0, label = "";
  for (const line of String(txt).replace(/\r/g, "").split("\n")) {
    if (!line.trim() || /prime de Scrabble/i.test(line)) continue;
    if (!label && !/^\s*\d+\./.test(line) && !line.includes("\t")) { label = line.trim(); continue; }
    const f = line.split("\t");
    const nm = /^(\d+)\.$/.exec((f[0] || "").trim());
    const w = (f[2] || "").trim();
    const top = w ? { raw: w, pos: (f[3] || "").trim(), score: +(f[4] || 0) } : null;
    if (nm) {
      const k = +nm[1]; last = k; max = Math.max(max, k);
      if ((f[1] || "").trim()) rackBy[k] = f[1].trim();
      if (top && k > 1) topBy[k - 1] = top;
    } else if (top && last) {
      topBy[last] = top;
    }
  }
  const moves = [];
  for (let k = 1; k <= max; k++) {
    if (!rackBy[k]) break;
    const r = liveParseRack(rackBy[k]);
    let top = null;
    const t = topBy[k];
    if (t) {
      const p = liveParsePos(t.pos), w = liveParseWord(t.raw);
      if (p && w.word) {
        top = { word: w.word, blanks: w.blanks, row: p.row, col: p.col, dir: p.dir,
                pos: p.pos, score: t.score, words: [{ word: w.word, score: t.score }] };
      }
    }
    moves.push({ moveNo: k, rack: r.rack, freshRack: r.freshRack, kept: r.kept, top });
    if (!top) break;                 // seul le dernier coup publié peut être sans top
  }
  return { label, moves };
}

// Liste des parties d'un tournoi : « Partie 1 (en cours) », « Partie 2 : début
// lundi 26/10 à 14:00 », puis un simple lien « Partie 3 » une fois terminée.
function liveParseStatus(html, numero) {
  const s = String(html);
  if (new RegExp(`Partie ${numero} \\(en cours\\)`).test(s)) return { status: "en cours" };
  const m = new RegExp(`Partie ${numero}\\s*:\\s*(début[^<]+)`).exec(s);
  if (m) return { status: "à venir", label: m[1].trim() };
  if (new RegExp(`numero=${numero}"[^>]*>\\s*Partie ${numero}\\s*<`).test(s)) return { status: "terminée" };
  return { status: "inconnu" };
}

const liveExportPath = () =>
  `endirect.parties.exporter.php?tournoi_id=${encodeURIComponent(state.live.tournoi)}&numero=${state.live.numero}`;

// Coups publiés à cet instant. En rejeu, on tronque l'export d'une partie
// terminée selon le temps écoulé : à chaque top publié, le tirage suivant
// apparaît en même temps (c'est ainsi que la FFSc les diffuse).
async function liveFetchMoves() {
  const L = state.live;
  if (L.rejeu) {
    if (!L.full) L.full = liveParseExport(await ffscRaw(liveExportPath())).moves.filter(m => m.top);
    if (!L.full.length) throw new Error("cette partie n'a encore aucun coup à rejouer");
    const t = (Date.now() - L.rejeuStart) / 1000;
    const n = Math.min(L.full.length, (L.rejeuFrom - 1) + Math.floor(t / L.rejeu));
    const moves = L.full.slice(0, n).map(m => ({ ...m }));
    if (n < L.full.length) moves.push({ ...L.full[n], top: null });
    else L.status = "terminée";
    L.lastCheck = new Date();
    return moves;
  }
  const { moves } = liveParseExport(await ffscRaw(liveExportPath()));
  L.lastCheck = new Date();
  return moves;
}

async function liveRefreshStatus() {
  const L = state.live;
  if (!L || L.rejeu) return;
  try {
    const html = await ffscRaw(`endirect.php?tournoi_id=${encodeURIComponent(L.tournoi)}&page=parties`);
    const s = liveParseStatus(html, L.numero);
    L.status = s.status;
    L.statusLabel = s.label || "";
  } catch (e) {
    L.error = e.message || String(e);
  }
  renderLiveBar();
  if (L.status === "terminée") liveAdvance();
}

async function enterFfscLiveMode() {
  const tournoi = URL_PARAMS.get("tournoi"), numero = +URL_PARAMS.get("numero");
  if (!tournoi || !numero) throw new Error("Lien incomplet : il faut le tournoi et le numéro de partie.");
  if (!window.SUPABASE_URL) await loadSupabaseClient();
  const T = +URL_PARAMS.get("t") || 180;
  const rejeu = +URL_PARAMS.get("rejeu") || 0;
  state.live = {
    tournoi, numero, nom: URL_PARAMS.get("nom") || "Tournoi FFSc",
    rejeu, rejeuStart: Date.now(), rejeuFrom: Math.max(1, +URL_PARAMS.get("depuis") || 1), full: null,
    status: rejeu ? "en cours" : "inconnu", statusLabel: "",
    awaiting: false, frozen: false, closing: false, polling: false,
    lastCheck: null, error: null, joinedAt: 1, pollTimer: null, statusTimer: null,
  };
  showFeedback("", "Connexion au direct de la FFSc…", "");
  const moves = await liveFetchMoves();
  if (!rejeu) await liveRefreshStatus();
  const done = moves.filter(m => m.top);

  // État vierge, puis grille au coup en cours : les tops déjà joués sont posés.
  state.board = grilleVide();
  state.rack = []; state.pending = []; state.cursor = null; state.history = [];
  state.totalScore = 0; state.sumNeg = 0; state.topMove = null; state.subTop = null;
  state.bestAttempt = null; state._dual = null; state._dupLast = null;
  state._topPending = false; state.chronoFinal = null; state.boardLayout = null;
  for (const m of done) state.board = applyMove(state.board, m.top);
  const prev = done[done.length - 1];
  if (prev) {
    const t = prev.top;
    state.lastTop = { word: t.word, row: t.row, col: t.col, dir: t.dir, score: t.score };
    state.lastTopCells = Array.from({ length: t.word.length }, (_, i) => ({
      row: t.row + (t.dir === "V" ? i : 0), col: t.col + (t.dir === "H" ? i : 0),
    }));
  }
  // « Revoir » repartira de cette grille (comme pour un solo) : l'historique ne
  // contient que les coups joués depuis l'arrivée.
  state._puzzleBaseBoard = state.board.map(r => r.slice());
  state.prepared = {
    id: null,
    name: `${state.live.nom} — Partie ${numero}${rejeu ? " (rejeu)" : " (direct)"}`,
    mode: "duplicate", withJoker: false, timePerMove: T, moves,
  };
  state.preparedIdx = done.length;
  state.moveNo = done.length + 1;
  state.live.joinedAt = state.moveNo;
  state.settings.gameMode = "duplicate";
  state.settings.withJoker = false;
  state.settings.timePerMove = T;
  renderGameTitle(); renderBoard(); renderRack(); renderBag(); renderInfo();
  hideFeedback();

  if (state.live.status === "terminée" && !moves.some(m => !m.top)) {
    renderLiveBar();
    showFeedback("info", "Cette partie est terminée",
      "Choisis « Rejouer comme en direct » dans l'onglet Direct pour la jouer coup par coup.");
    return;
  }
  const pollMs = rejeu ? Math.min(LIVE_POLL_MS, Math.max(1500, rejeu * 250)) : LIVE_POLL_MS;
  state.live.pollTimer = setInterval(livePoll, pollMs);
  if (!rejeu) state.live.statusTimer = setInterval(liveRefreshStatus, LIVE_STATUS_MS);
  startGame();
  // Pas de pause : la salle continue sans nous. Masquée par la classe in-live
  // (game.css) : « hidden » ne suffit pas, une règle !important des boutons l'emporte.
  document.body.classList.add("in-live");
  const retour = $("#btnBackToTournament");
  if (retour) retour.textContent = "← Direct";
  renderLiveBar();
}

async function livePoll() {
  const L = state.live;
  if (!L || L.polling || state.chronoFinal != null) return;
  L.polling = true;
  try {
    const fresh = await liveFetchMoves();
    L.error = null;
    const P = state.prepared;
    for (const m of fresh) {
      const cur = P.moves[m.moveNo - 1];
      if (!cur) P.moves[m.moveNo - 1] = m;
      else if (!cur.top && m.top) cur.top = m.top;
    }
    liveAdvance();
    liveLoadBoard();
    liveLoadFfsc();
  } catch (e) {
    L.error = e.message || String(e);
  } finally {
    L.polling = false;
    renderLiveBar();
  }
}

// Fait avancer la partie au rythme de la salle. Boucle (et non récursion) : si
// l'onglet a dormi, plusieurs coups ont pu se clore entre deux lectures.
function liveAdvance() {
  const L = state.live;
  for (let garde = 0; garde < 200; garde++) {
    if (!L || L.closing || !state.started || state.chronoFinal != null) return;
    const cur = state.prepared.moves[state.preparedIdx];
    if (L.awaiting) {
      if (!cur) { if (L.status === "terminée") endGame(); return; }
      L.awaiting = false; L.frozen = false;
      nextMove();                    // nouveau tirage affiché
      continue;                      // …dont le top est peut-être déjà publié
    }
    if (cur && cur.top) { closeLiveMove(); continue; }
    return;
  }
}

// Top officiel publié : clôture du coup comme une fin de chrono duplicate
// (négatif calculé sur le dernier mot retenu), avec le top de la salle.
function closeLiveMove() {
  const L = state.live;
  L.closing = true;
  try {
    stopMoveTimer();
    computeTop();
    if (!state.topMove) return;
    liveRecordScore();
    finishDuplicateMove(state.topMove.move);   // enregistre, pose le top, coup suivant
    L.frozen = false;
  } finally {
    L.closing = false;
  }
}

// Plus de tirage publié pour l'instant (entre deux coups, ou avant le début).
function liveAwaitRack() {
  const L = state.live;
  L.awaiting = true;
  L.frozen = false;
  stopMoveTimer();
  state.rack = []; state.pending = [];
  renderRack(); renderBoard(); renderLiveBar();
}

// Fin du chrono local (ou « Voir le top ») : le mot retenu est figé, on attend
// le top officiel. Le chrono est indicatif : le tirage est détecté avec le
// décalage de la lecture périodique.
function liveTimeUp() {
  const L = state.live;
  if (!L || L.frozen || L.awaiting) return;
  L.frozen = true;
  stopMoveTimer();
  const d = state._dupLast;
  showFeedback("info", "⏱ Temps écoulé — en attente du top officiel",
    d ? `Mot retenu : <strong>${wLink(d.word)}</strong>${d.invalid ? "" : ` — ${d.score} pts`}` : "Aucun mot retenu pour ce coup.");
  renderLiveBar();
  livePoll();                        // le top est peut-être déjà publié
}

function liveStop() {
  const L = state.live;
  if (!L) return;
  if (L.pollTimer) clearInterval(L.pollTimer);
  if (L.statusTimer) clearInterval(L.statusTimer);
  L.pollTimer = L.statusTimer = null;
}

function renderLiveBar() {
  const L = state.live;
  let bar = document.getElementById("liveBar");
  if (!L) { if (bar) bar.hidden = true; return; }
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "liveBar";
    bar.className = "live-bar";
    document.getElementById("gameTitle")?.after(bar);
  }
  bar.hidden = false;
  const cur = state.prepared?.moves[state.preparedIdx];
  let etat;
  if (state.chronoFinal != null || (L.status === "terminée" && L.awaiting)) etat = "partie terminée";
  else if (L.status === "à venir" && !cur) etat = `partie à venir — ${escapeHtmlS(L.statusLabel)}`;
  else if (L.awaiting || !state.started) etat = `⏳ en attente du tirage du coup ${state.moveNo}`;
  else if (L.frozen) etat = `⏱ coup ${state.moveNo} — en attente du top officiel`;
  else etat = `🎯 coup ${state.moveNo} — à toi de jouer`;
  const vu = L.lastCheck ? L.lastCheck.toLocaleTimeString("fr-FR") : "—";
  const rangs = [liveBoard.resume, liveFfsc.resume].filter(Boolean).join(" · ");
  const meta = [
    rangs ? `🏅 ${rangs}` : "",
    L.rejeu ? `rejeu (${L.rejeu} s par coup)` : `vérifié à ${vu}`,
    L.joinedAt > 1 ? `rejoint au coup ${L.joinedAt}` : "",
    L.error ? `⚠️ ${escapeHtmlS(L.error)}` : "",
  ].filter(Boolean).join(" · ");
  bar.classList.toggle("live-off", state.chronoFinal != null);
  bar.innerHTML = `<span class="live-dot"></span><strong>${L.rejeu ? "REJEU" : "DIRECT"}</strong>
    <span class="live-etat">${etat}</span><span class="live-meta">${meta}</span>`;
}

// ============================================================
//  Classement « Garenna en direct » (table ffsc_live_scores)
// ============================================================
// À chaque coup clos, on publie ses points sur le coup. Le panneau de droite,
// celui du suivi « pace » des parties préparées, classe alors les joueurs du
// club connectés à la même partie, par négatif cumulé. Le rejeu n'écrit rien :
// c'est de l'entraînement personnel, il fausserait le classement du direct.
const liveBoard = { state: "idle", rows: [], error: null };

function liveRecordScore() {
  const L = state.live;
  if (!L || L.rejeu || !state.topMove) return;
  const me = +(localStorage.getItem("currentPlayerId") || 0);
  if (!me) return;
  const d = state._dupLast;
  // Ligne construite tout de suite : le coup suivant va modifier l'état.
  const row = {
    tournoi: String(L.tournoi), numero: L.numero, player_id: me, move_no: state.moveNo,
    score: d && !d.invalid ? d.score : 0, top_score: state.topMove.score,
    word: d ? d.word : null, updated_at: new Date().toISOString(),
  };
  // Affichage immédiat, sans attendre l'aller-retour vers la base.
  liveBoard.rows = liveBoard.rows.filter(r => !(r.player_id === me && r.move_no === row.move_no));
  liveBoard.rows.push({ ...row, players: { name: paceMyLabel() } });
  (async () => {
    try {
      if (!window._sb) await loadSupabaseClient();
      const { error } = await window._sb.from("ffsc_live_scores")
        .upsert(row, { onConflict: "tournoi,numero,player_id,move_no" });
      if (error) throw error;
    } catch (e) {
      liveBoard.error = e?.message || String(e);
      console.warn("[direct] score non publié :", liveBoard.error);
    }
    liveLoadBoard();
  })();
}

async function liveLoadBoard() {
  const L = state.live;
  if (!L || L.rejeu || liveBoard.state === "loading") return;
  liveBoard.state = "loading";
  try {
    if (!window._sb) await loadSupabaseClient();
    const { data, error } = await window._sb.from("ffsc_live_scores")
      .select("player_id, move_no, score, top_score, word, players(name)")
      .eq("tournoi", String(L.tournoi)).eq("numero", L.numero);
    if (error) throw error;
    liveBoard.rows = data || [];
    liveBoard.error = null;
  } catch (e) {
    liveBoard.error = e?.message || String(e);
  }
  liveBoard.state = "ready";
  renderPace();
}

function renderLivePace() {
  const col = $("#paceCol");
  if (!col) return;
  const L = state.live;
  const show = v => { col.hidden = !v; document.body.classList.toggle("with-pace", v); };
  if (!L || state.settings.showPace === false || review.active) { show(false); return; }
  const [boxClub, boxSalle] = col.querySelectorAll(".pace-box");
  if (L.rejeu) {
    // Rejeu : entraînement perso, pas de classement du club.
    if (boxClub) boxClub.hidden = true;
    liveBoard.resume = "";
    const empty = $("#paceEmpty");
    if (empty) empty.hidden = true;
  } else {
    renderLiveClub(boxClub);
  }
  renderLiveSalle(boxSalle);
  show(true);
  renderLiveBar();
}

function renderLiveClub(box) {
  if (!box) return;
  if (liveBoard.state === "idle") liveLoadBoard();
  box.hidden = false;
  const title = box.querySelector(".pace-title");
  if (title) title.textContent = "Garenna en direct";

  const me = +(localStorage.getItem("currentPlayerId") || 0);
  const parJoueur = new Map();
  for (const r of liveBoard.rows) {
    let p = parJoueur.get(r.player_id);
    if (!p) parJoueur.set(r.player_id, p = { id: r.player_id, name: r.players?.name || "?", neg: 0, coups: 0, tops: 0 });
    p.neg += (r.score || 0) - (r.top_score || 0);
    p.coups++;
    if (r.score === r.top_score) p.tops++;
  }
  if (me && !parJoueur.has(me)) parJoueur.set(me, { id: me, name: paceMyLabel(), neg: null, coups: 0, tops: 0 });
  // −3 vaut mieux que −12 ; à négatif égal, celui qui a joué le plus de coups
  // passe devant. Les joueurs encore sans coup clos ferment la marche.
  const rows = [...parJoueur.values()].sort((a, b) =>
    ((b.neg ?? -1e9) - (a.neg ?? -1e9)) || (b.coups - a.coups) || a.name.localeCompare(b.name));
  let pos = 0;
  for (const r of rows) if (r.neg != null) r.pos = ++pos;
  const moi = rows.find(r => r.id === me);
  $("#paceNegList").innerHTML = rows.map(r =>
    `<div class="pace-row${r.id === me ? " me" : ""}${r.neg == null ? " out" : ""}">`
    + `<span class="p">${r.pos ?? "–"}</span>`
    + `<span class="n">${escapeHtmlS(r.name)}</span>`
    + `<span class="v" title="${r.coups} coup(s) · ${r.tops} top(s)">${r.neg == null ? "—" : (r.neg > 0 ? "+" + r.neg : r.neg)}`
    + `<small class="live-coups"> ${r.coups} c.</small></span></div>`).join("");
  const rang = moi?.pos ? `${moi.pos}${moi.pos === 1 ? "er" : "e"} / ${pos}` : `— / ${pos}`;
  $("#paceNegRank").textContent = rang;
  liveBoard.resume = pos > 1 && moi?.pos ? `club ${rang.replace(/\s/g, "")}` : "";
  $("#paceNegList").querySelector(".pace-row.me")?.scrollIntoView({ block: "nearest" });

  const empty = $("#paceEmpty");
  if (empty) {
    const err = liveBoard.error || "";
    empty.textContent = err
      ? (/ffsc_live_scores|relation|schema cache/i.test(err)
          ? "Classement du club indisponible : la table du direct n'est pas encore créée dans Supabase."
          : /JWT|auth|permission|row-level/i.test(err)
            ? "Connecte-toi à Topissimo pour apparaître dans le classement du club."
            : `Classement du club indisponible (${err}).`)
      : "Aucun autre joueur du club sur ce direct pour l'instant.";
    empty.hidden = !err && rows.length > 1;
  }
}

// ============================================================
//  Classement « salle » FFSc simulé (2e encadré, rang dans le bandeau)
// ============================================================
// Pour chaque coup clos, la FFSc publie le négatif de chaque joueur du tournoi.
// On les cumule sur les coups que TU as joués (de ton arrivée au dernier coup
// clos) : c'est la seule comparaison à armes égales quand on rejoint en cours de
// partie. Chaque nom ouvre la feuille de route officielle du joueur.
const liveFfsc = { negs: {}, loading: false, error: null, resume: "" };

function liveDecode(s) {
  const t = document.createElement("textarea");
  t.innerHTML = s;
  return t.value;
}

// « Détail des négatifs du coup N » : table, joueur (lien vers sa feuille de
// route), négatif (« Top » ou « -3 »), série.
function liveParseNegatifs(html) {
  const out = [];
  const re = /<td class='first'>(\d+)\.<\/td><td><a href="([^"]+)">([^<]+)<\/a><\/td><td>([^<]*)<\/td><td>([^<]*)<\/td>/g;
  let m;
  while ((m = re.exec(html))) {
    const t = m[4].trim();
    out.push({ table: +m[1], href: liveDecode(m[2]), name: liveDecode(m[3]).trim(),
               neg: /^[-+]?\d+$/.test(t) ? +t : 0, serie: m[5].trim() });
  }
  return out;
}

async function liveLoadFfsc() {
  const L = state.live;
  if (!L || liveFfsc.loading) return;
  const coups = state.history.map(h => h.moveNo).filter(n => !(n in liveFfsc.negs));
  if (!coups.length) return;
  liveFfsc.loading = true;
  try {
    for (const n of coups) {
      const html = await ffscRaw(`endirect.php?tournoi_id=${encodeURIComponent(L.tournoi)}`
        + `&page=parties&numero=${L.numero}&coup=${n}&action=scores&tri=table`);
      const rows = liveParseNegatifs(html);
      // Négatifs pas encore saisis par l'arbitrage : on retentera à la prochaine lecture.
      if (rows.length) liveFfsc.negs[n] = rows;
    }
    liveFfsc.error = null;
  } catch (e) {
    liveFfsc.error = e.message || String(e);
  } finally {
    liveFfsc.loading = false;
  }
  renderPace();
}

function renderLiveSalle(box) {
  if (!box) return;
  liveLoadFfsc();
  const title = box.querySelector(".pace-title");
  const coups = state.history.map(h => h.moveNo).filter(n => liveFfsc.negs[n]);
  if (!coups.length) {
    box.hidden = !state.history.length;
    if (title) title.textContent = "Salle FFSc";
    $("#paceTimeRank").textContent = "—";
    $("#paceTimeList").innerHTML = `<div class="pace-row out"><span class="p">–</span>`
      + `<span class="n">négatifs de la salle en attente…</span><span class="v"></span></div>`;
    liveFfsc.resume = "";
    return;
  }
  box.hidden = false;
  const cumul = new Map();
  for (const n of coups) for (const r of liveFfsc.negs[n]) {
    let p = cumul.get(r.table);
    if (!p) cumul.set(r.table, p = { ...r, neg: 0 });
    p.neg += r.neg;
  }
  const monNeg = state.history.filter(h => coups.includes(h.moveNo)).reduce((s, h) => s + (h.neg || 0), 0);
  const joueurs = [...cumul.values()].sort((a, b) => (b.neg - a.neg) || (a.table - b.table));
  const rangDe = neg => joueurs.filter(p => p.neg > neg).length + 1;
  const monRang = rangDe(monNeg);
  const total = joueurs.length + 1;
  // Liste : les 3 premiers, puis ton voisinage (3 au-dessus, 3 au-dessous).
  const lignes = joueurs.map(p => ({ ...p, pos: rangDe(p.neg), me: false }));
  const k = lignes.findIndex(p => p.neg <= monNeg);
  const at = k < 0 ? lignes.length : k;
  lignes.splice(at, 0, { name: paceMyLabel(), neg: monNeg, pos: monRang, me: true });
  const garder = new Set([0, 1, 2]);
  for (let d = -3; d <= 3; d++) garder.add(at + d);
  let html = "", prec = -1;
  lignes.forEach((r, i) => {
    if (!garder.has(i)) return;
    if (prec >= 0 && i > prec + 1) html += `<div class="pace-row out"><span class="p">…</span><span class="n"></span><span class="v"></span></div>`;
    prec = i;
    const nom = r.me ? escapeHtmlS(r.name)
      : `<a href="https://www.ffsc.fr/endirect/${escapeHtmlS(r.href)}" target="_blank" rel="noopener" title="Feuille de route (table ${r.table}, série ${escapeHtmlS(r.serie)})">${escapeHtmlS(r.name)}</a>`;
    html += `<div class="pace-row${r.me ? " me" : ""}"><span class="p">${r.pos}</span>`
      + `<span class="n">${nom}</span><span class="v">${r.neg > 0 ? "+" + r.neg : r.neg}</span></div>`;
  });
  if (title) title.textContent = coups.length > 1 ? `Salle FFSc · coups ${coups[0]}→${coups[coups.length - 1]}` : `Salle FFSc · coup ${coups[0]}`;
  const rang = `${monRang}${monRang === 1 ? "er" : "e"} / ${total}`;
  $("#paceTimeRank").textContent = rang;
  $("#paceTimeList").innerHTML = html;
  liveFfsc.resume = `salle ${rang.replace(/\s/g, "")}`;
}

async function enterReviewMode(id) {
  showFeedback("", "Chargement de la partie…", "");
  if (!window._sb) await loadSupabaseClient();
  const { data: game, error: e1 } = await window._sb.from("prepared_games").select("*").eq("id", id).single();
  if (e1) throw new Error(e1.message);
  if (game.mode === "puzzle") { location.replace(`puzzle.html?prepared=${id}`); return new Promise(() => {}); }
  if (game.mode === "topsping") { location.replace(`game.html?prepared=${id}${TOURNAMENT_ID ? `&tid=${TOURNAMENT_ID}` : ""}`); return new Promise(() => {}); }
  const pid = +(localStorage.getItem("currentPlayerId") || 0);
  let result = null;
  if (pid) {
    const { data: r } = await window._sb.from("prepared_game_results")
      .select("*").eq("prepared_game_id", id).eq("player_id", pid).maybeSingle();
    result = r;
  }
  // Init du mode review
  review.active = true;
  document.body.classList.add("in-review", "partie-finie");
  $("#bagDisplay") && ($("#bagDisplay").hidden = true);   // pas de sac en review
  review.game = game;
  review.result = result;
  review.historyByMove = {};
  state.boardLayout = game.moves?.[0]?._layout || null;   // grille random : disposition stockée
  // Adopter les paramètres de la partie pour le titre
  state.settings.gameMode = game.mode;
  state.settings.withJoker = game.with_joker;
  state.settings.timePerMove = game.time_per_move;
  await majTitresMort(game.tournament_id);
  renderGameTitle();
  // Masquer la barre d'info (non pertinente en review)
  document.querySelector(".info-bar")?.style.setProperty("display", "none");
  if (result?.details) {
    for (const h of result.details) review.historyByMove[h.moveNo] = h;
    state.history = result.details; // pour la feuille de route accessible
    state.totalScore = result.total_score || 0; state.sumNeg = result.sum_neg || 0;
  }
  review.step = 1;
  review.replayMode = false;
  state.started = false;
  invasion.arrete();   // Invasion : plus d’araignées hors partie
  // Afficher le panel review
  $("#reviewPanel").hidden = false;
  // (layout déjà en 2 colonnes — rien à faire)
  // Header de feedback (résumé général)
  // Swap "Démarrer" → "Feuille de route" + "← Accueil" → "← Tournoi"
  $("#btnStart").hidden = true;
  $("#btnSheetReview").hidden = !result;   // visible seulement si on a joué la partie
  const btnHome = $("#btnHome");
  if (btnHome) btnHome.hidden = true;
  if (_btnBackToTournament) _btnBackToTournament.hidden = false;

  const summary = result
    ? `Ton score : <strong>${result.total_score}</strong> · Négatif : <strong>${result.sum_neg}</strong> · Temps : <strong>${fmtChrono(result.total_time_seconds || 0)}</strong>`
    : `<em>Tu n'as pas encore joué cette partie.</em>`;
  showFeedback("success", `📺 Parcours de « ${game.name} »`, summary);
  renderReviewStep();
}

// Plateau de départ pour la review : vide en général, mais en review d'un SOLO
// (puzzle) on part du contexte des coups précédents pour afficher toute la grille.
function reviewBaseBoard() {
  return ((state.isPuzzle || state.live) && review._puzzleBase) ? review._puzzleBase.map(r => r.slice()) : grilleVide();
}

function renderReviewStep() {
  const moves = review.game.moves;
  const total = moves.length;
  if (review.step < 1) review.step = 1;
  if (review.step > total) review.step = total;
  const idx = review.step - 1;
  const m = moves[idx];

  // La saisie « mon coup / zéro » n'a de sens qu'en review FFSC (coups inconnus).
  // Pour une partie Topissimo, le coup joué est connu → affichage seul (top vert,
  // coup joué en rouge), sans contrôles de saisie.
  document.body.classList.toggle("ffsc-review", !!review._ffscKey);

  const replay = !!review.replayMode;
  // Sync visuel du bouton replay
  const _rvReplayBtn = $("#rvReplay");
  if (_rvReplayBtn) _rvReplayBtn.classList.toggle("active", replay);
  // En mode replay (« secret »), on ré-affiche le tirage sur mobile (masqué
  // sinon en review faute de place) pour que le joueur cherche le top.
  document.body.classList.toggle("review-replay", replay);

  if (replay) {
    // Mode replay : plateau AVANT le coup courant (sans le top)
    let board = reviewBaseBoard();
    for (let i = 0; i < idx; i++) board = applyMove(board, moves[i].top);
    state.board = board;
    state.lastPlaced = [];
    state.lastTopCells = [];
  } else {
    // Mode normal : plateau APRÈS application des coups 1..step (incluant le coup courant)
    let board = reviewBaseBoard();
    for (let i = 0; i < review.step; i++) board = applyMove(board, moves[i].top);
    state.board = board;
    // Mettre en surbrillance le coup courant (lastPlaced + toutes les cases du mot)
    const boardBefore = moves.slice(0, idx).reduce((b, mv) => applyMove(b, mv.top), reviewBaseBoard());
    state.lastPlaced = computeLastPlacedCells(boardBefore, m.top);
    const dr = m.top.dir === "V" ? 1 : 0, dc = m.top.dir === "H" ? 1 : 0;
    state.lastTopCells = casesMot(m.top).map(([r, c]) => ({ row: r, col: c }));
    if (enCube()) montreSurCube(casesMot(m.top));   // cube : on tourne pour montrer le mot
  }

  // Chevalet du coup courant
  state.rack = m.rack.split("").map((L, i) => ({ letter: L, used: false, id: i + 1 }));
  state.cursor = null;
  state.pending = [];
  renderBoard();
  renderRack();

  // Nav
  $("#rvStep").textContent = `Coup ${review.step} / ${total}`;
  $("#rvPrev").disabled = review.step <= 1;
  $("#rvFirst").disabled = review.step <= 1;
  $("#rvNext").disabled = review.step >= total;
  $("#rvLast").disabled = review.step >= total;

  // Masquer/afficher le panneau de résultats selon le mode replay
  const rvInfoLines = $$("#reviewPanel .review-line");
  const rvSolutions = $("#rvSolutions");
  rvInfoLines.forEach(el => el.hidden = replay);
  const rvTitre = $("#reviewPanel .review-sol-wrap h4"); if (rvTitre) rvTitre.hidden = replay;
  if (rvSolutions) rvSolutions.hidden = replay;

  if (!replay) {
    // Top joué
    $("#rvTop").innerHTML = `${wLinkB(m.top)} — ${m.top.score} pts en ${posLabelMove(m.top)}`
      + (m.subTop ? ` <span class="muted">· sous-top ${wLinkB(m.subTop)} — ${m.subTop.score} pts en ${posLabelMove(m.subTop)}</span>` : "");
    renderReviewPlayed(m);
    // Autres solutions valides (calcul à la volée)
    renderReviewSolutions(idx);
  }
}

// ---- Saisie « mon coup » + négatif (sélection dans les solutions / zéro) ----
// Négatif effectif d'un coup (≤ 0). Priorité à la saisie du joueur, sinon au
// négatif connu (endirect). null si on ne sait rien.
function reviewMoveNeg(m) {
  const pick = review.userPicks?.[m.moveNo];
  if (pick) {
    const ps = pick.zero ? 0 : (pick.score || 0);
    return -Math.max(0, (m.top.score || 0) - ps);
  }
  const k = review.historyByMove?.[m.moveNo];
  if (k && k.neg != null) return k.neg <= 0 ? k.neg : -k.neg;
  return null;
}

function renderReviewPlayed(m) {
  const known = review.historyByMove?.[m.moveNo];
  const pick = review.userPicks?.[m.moveNo];
  const playedEl = $("#rvPlayed"), negEl = $("#rvNeg");
  const zf = $("#rvZeroForm"); if (zf) zf.hidden = true;   // referme le champ « zéro » en changeant de coup

  // Ligne « Toi »
  if (pick) {
    if (pick.zero) playedEl.innerHTML = `🚫 Zéro${pick.word ? " : " + wLink(pick.word) + (pick.pos ? " en " + pick.pos : "") : " (mot refusé)"} — 0 pt`;
    else playedEl.innerHTML = `${wLink(pick.word)} — ${pick.score} pts en ${pick.pos} ${pick.score >= (m.top.score || 0) ? "🏆" : ""} <span class="muted">(ma saisie)</span>`;
  } else if (known && known.played) {
    const refPos = known.playedPos ? ` en ${known.playedPos}` : "";
    playedEl.innerHTML = `${wLink(known.played)} — ${known.playerScore} pts${refPos} ${known.status === "top" ? "🏆" : known.status === "timeout" ? "⏱" : ""}`;
  } else if (known && known.status) {
    playedEl.textContent = known.status === "timeout" ? "— (rien trouvé, temps écoulé)" : "— (rien trouvé)";
  } else if (review._ffscKey) {
    playedEl.innerHTML = `<span class="muted">à compléter (choisis ton coup ci-dessous)</span>`;
  } else {
    playedEl.innerHTML = `<span class="muted">—</span>`;
  }

  // Négatif effectif + écart éventuel avec le négatif connu
  const eff = reviewMoveNeg(m);
  negEl.textContent = eff != null ? String(eff) : "—";
  const knownNeg = (known && known.neg != null) ? (known.neg <= 0 ? known.neg : -known.neg) : null;
  if (pick && knownNeg != null && eff !== knownNeg) {
    negEl.innerHTML = `${eff} <span style="color:#a02525;font-weight:600">⚠️ écart (connu : ${knownNeg})</span>`;
  }

  // Cumul (somme des négatifs effectifs connus/saisis)
  const moves = review.game.moves;
  let cum = 0, n = 0;
  for (const mv of moves) { const e = reviewMoveNeg(mv); if (e != null) { cum += e; n++; } }
  const cumEl = $("#rvCumul");
  if (cumEl) cumEl.textContent = n ? `Négatif cumulé : ${cum} (${n}/${moves.length} coups)` : "";
}

function reviewPickKey() {
  return "ffscReviewPicks:" + (review._ffscKey || review.game?.id || review.game?.name || "x");
}
function persistReviewPicks() {
  try { sessionStorage.setItem(reviewPickKey(), JSON.stringify(review.userPicks || {})); } catch (e) {}
  if (review._ffscKey) scheduleSavePicksRemote();   // sauvegarde permanente (profil)
}
function loadReviewPicks() {
  try { review.userPicks = JSON.parse(sessionStorage.getItem(reviewPickKey()) || "{}") || {}; }
  catch (e) { review.userPicks = {}; }
}

// Persistance permanente des saisies dans players.settings.ffscPicks[clé].
let _savePicksTimer = null;
function scheduleSavePicksRemote() {
  clearTimeout(_savePicksTimer);
  _savePicksTimer = setTimeout(() => { savePicksRemote().catch(() => {}); }, 800);
}
async function savePicksRemote() {
  const pid = +(localStorage.getItem("currentPlayerId") || 0);
  if (!pid || !review._ffscKey) return;
  if (!window._sb) await loadSupabaseClient();
  const { data } = await window._sb.from("players").select("settings").eq("id", pid).maybeSingle();
  const settings = (data && data.settings) || {};
  settings.ffscPicks = settings.ffscPicks || {};
  settings.ffscPicks[review._ffscKey] = review.userPicks || {};
  await window._sb.from("players").update({ settings }).eq("id", pid);
}
async function loadPicksRemote() {
  const pid = +(localStorage.getItem("currentPlayerId") || 0);
  if (!pid || !review._ffscKey) return;
  try {
    if (!window._sb) await loadSupabaseClient();
    const { data } = await window._sb.from("players").select("settings").eq("id", pid).maybeSingle();
    const stored = data && data.settings && data.settings.ffscPicks && data.settings.ffscPicks[review._ffscKey];
    if (stored && Object.keys(stored).length) {
      review.userPicks = stored;
      sessionStorage.setItem(reviewPickKey(), JSON.stringify(stored));
      if (review.active) renderReviewStep();
    }
  } catch (e) { /* silencieux */ }
}

window.setReviewMyMove = function(i) {
  const sol = review._solutions?.[i];
  const m = review.game.moves[review.step - 1];
  if (!sol || !m) return;
  review.userPicks = review.userPicks || {};
  review.userPicks[m.moveNo] = { word: sol.move.word, pos: posLabelMove(sol.move), score: sol.score, zero: false };
  persistReviewPicks();
  previewSolution(i);
  renderReviewPlayed(m);
  renderReviewSolutions(review.step - 1);
};
window.setReviewZero = function() {
  // Ouvre le champ de saisie du mot faux (optionnel) ; l'enregistrement se fait
  // à la validation (confirmReviewZero).
  const form = $("#rvZeroForm");
  if (!form) return;
  const m = review.game.moves[review.step - 1];
  const cur = review.userPicks?.[m?.moveNo];
  $("#rvZeroWord").value = (cur && cur.zero && cur.word) ? cur.word : "";
  $("#rvZeroPos").value = (cur && cur.zero && cur.pos) ? cur.pos : "";
  form.hidden = !form.hidden;
  if (!form.hidden) $("#rvZeroWord").focus();
};
window.confirmReviewZero = function() {
  const m = review.game.moves[review.step - 1];
  if (!m) return;
  const word = ($("#rvZeroWord").value || "").trim().toUpperCase().replace(/[^A-ZÀ-Ÿ]/g, "");
  const pos = ($("#rvZeroPos").value || "").trim().toUpperCase().replace(/\s+/g, "");
  review.userPicks = review.userPicks || {};
  review.userPicks[m.moveNo] = { zero: true, score: 0, word: word || null, pos: pos || null };
  persistReviewPicks();
  $("#rvZeroForm").hidden = true;
  renderReviewPlayed(m);
  renderReviewSolutions(review.step - 1);
};
window.clearReviewPick = function() {
  const m = review.game.moves[review.step - 1];
  if (!m || !review.userPicks) return;
  delete review.userPicks[m.moveNo];
  persistReviewPicks();
  renderReviewPlayed(m);
  renderReviewSolutions(review.step - 1);
};

function posLabelMove(mv) {
  if (enCube()) return posLabelCube(mv);   // grille cube : face + coordonnées de la face
  const letter = "ABCDEFGHIJKLMNO"[mv.row];
  const num = mv.col + 1;
  return mv.dir === "H" ? `${letter}${num}` : `${num}${letter}`;
}

function computeLastPlacedCells(boardBefore, mv) {
  const dr = mv.dir === "V" ? 1 : 0;
  const dc = mv.dir === "H" ? 1 : 0;
  const cells = [];
  casesMot(mv).forEach(([r, c]) => { if (!boardBefore[r][c]) cells.push({ row: r, col: c }); });
  return cells;
}

// Génère une capture (canvas) de la position au coup courant — SANS le top
// visible sur la grille — avec le tirage en-dessous. Tente d'utiliser
// navigator.share (mobile / desktop compatible), sinon télécharge l'image.
async function shareReviewSnapshot() {
  if (!review.active || !review.game) return;
  const moves = review.game.moves;
  const idx = review.step - 1;
  const m = moves[idx];
  if (!m) return;
  // État du plateau AVANT le coup courant (donc sans la solution du coup en review)
  let board = grilleVide();
  for (let i = 0; i < idx; i++) board = applyMove(board, moves[i].top);
  const rack = m.rack || "";
  const moveNo = m.moveNo || review.step;
  const gameName = review.game.name || "Partie";

  const blob = await renderSnapshotToBlob(board, rack, { moveNo, gameName });
  if (!blob) return;
  await shareBlobOrFallback(blob, `${gameName} — Coup ${moveNo}`, `topissimo-coup-${moveNo}.png`);
}

function renderSnapshotToBlob(board, rack, opts = {}) {
  return new Promise((resolve) => {
    const CELL = 56;          // px par case dans la capture
    const PAD = 16;
    const TITLE_H = 40;
    const RACK_H = 80;
    const W = PAD * 2 + CELL * BOARD_SIZE;
    const H = PAD + TITLE_H + CELL * BOARD_SIZE + 16 + RACK_H + PAD;
    const cv = document.createElement("canvas");
    cv.width = W; cv.height = H;
    const ctx = cv.getContext("2d");
    // Thème actif (Garenna ou DupliJeu)
    const duplijeu = state.settings.colorTheme === "duplijeu";
    // Fond
    ctx.fillStyle = duplijeu ? "#cfe2f0" : "#f7f8fa";
    ctx.fillRect(0, 0, W, H);
    // Titre
    ctx.fillStyle = "#002E44";
    ctx.font = "600 18px Inter, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(`${opts.gameName || "Partie"} — Coup ${opts.moveNo || ""}`, PAD, PAD + TITLE_H / 2);
    // Couleurs du plateau adaptées au thème
    const COLORS = duplijeu ? {
      normal: "#ffffff",
      dl:     "#a4d8e1",
      tl:     "#3a8db5",
      dw:     "#f0a8a8",
      tw:     "#cc4040",
      center: "#f0a8a8",   // rose comme DupliJeu (étoile sur fond rose)
    } : {
      normal: "#ede4ce",
      dl:     "#a4d8e1",
      tl:     "#3a8db5",
      dw:     "#f0a8a8",
      tw:     "#cc4040",
      center: "#FFDD00",
    };
    const boardX = PAD;
    const boardY = PAD + TITLE_H;
    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        const bonus = (state.boardLayout || BOARD_BONUSES)[r][c];
        const isCenter = r === CENTER && c === CENTER;
        // En grille random, le centre garde la couleur de sa case tirée (l'étoile
        // est dessinée par-dessus). Sinon, centre classique = mot ×2.
        let cls = "normal";
        if (bonus === "*" || (isCenter && !state.boardLayout)) cls = "center";
        else if (bonus === "d") cls = "dl";
        else if (bonus === "t") cls = "tl";
        else if (bonus === "D") cls = "dw";
        else if (bonus === "T") cls = "tw";
        const x = boardX + c * CELL, y = boardY + r * CELL;
        // Grille cœur : cases vides noires.
        ctx.fillStyle = cls === "normal" && currentMode().fixedBoard && GRILLE_COEUR_FOND[r][c] === "x" ? "#0d0d0f" : COLORS[cls];
        ctx.fillRect(x, y, CELL, CELL);
        ctx.strokeStyle = duplijeu ? "#b3c1ce" : "#cbd2d8";
        ctx.lineWidth = 1;
        ctx.strokeRect(x + .5, y + .5, CELL - 1, CELL - 1);
        // Étoile sur le centre
        if (isCenter) {
          ctx.fillStyle = "#111";
          ctx.font = `${Math.round(CELL * 0.5)}px serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("★", x + CELL / 2, y + CELL / 2);
        }
        // Lettre posée
        const cell = board[r][c];
        if (cell) {
          // Fond jeton (selon thème)
          const tileBg     = duplijeu ? "#d8b975" : "#f5d97a";
          const tileBorder = duplijeu ? "#000"    : "#8a6a1f";
          const tileText   = duplijeu ? "#111"    : "#1f2a2e";
          const tileValue  = duplijeu ? "#5a4a1f" : "#5a4a1f";
          const tileFontFamily = duplijeu ? "'Inter', system-ui, sans-serif" : "Georgia, serif";
          ctx.fillStyle = tileBg;
          const m = duplijeu ? 1 : 3;
          ctx.fillRect(x + m, y + m, CELL - 2 * m, CELL - 2 * m);
          ctx.strokeStyle = tileBorder;
          ctx.lineWidth = duplijeu ? 0.5 : 1.5;
          ctx.strokeRect(x + m + .5, y + m + .5, CELL - 2 * m - 1, CELL - 2 * m - 1);
          // Lettre
          ctx.fillStyle = cell.isBlank ? "#c8202a" : tileText;
          ctx.font = `700 28px ${tileFontFamily}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(cell.letter, x + CELL / 2, y + CELL / 2 + 2);
          // Valeur en exposant
          if (!cell.isBlank) {
            ctx.fillStyle = tileValue;
            ctx.font = `600 10px ${tileFontFamily}`;
            ctx.textAlign = "right";
            ctx.textBaseline = "bottom";
            ctx.fillText(String(letterValue(cell.letter) ?? ""), x + CELL - 6, y + CELL - 4);
          }
        }
      }
    }
    // Tirage (rack) en dessous
    const rackY = boardY + CELL * BOARD_SIZE + 16;
    const letters = rack.split("");
    const TW = 60, TH = 70, TGAP = 6;
    const tilesTotalW = letters.length * TW + (letters.length - 1) * TGAP;
    const tilesX = (W - tilesTotalW) / 2;
    // Label "Tirage :"
    ctx.fillStyle = "#5a6a73";
    ctx.font = "500 14px Inter, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("Tirage", PAD, rackY + TH / 2);
    // Jetons du tirage (selon thème)
    const tileBg     = duplijeu ? "#d8b975" : "#f5d97a";
    const tileBorder = duplijeu ? "#000"    : "#8a6a1f";
    const tileText   = duplijeu ? "#111"    : "#1f2a2e";
    const tileFontFamily = duplijeu ? "'Inter', system-ui, sans-serif" : "Georgia, serif";
    letters.forEach((L, i) => {
      const x = tilesX + i * (TW + TGAP);
      const y = rackY;
      ctx.fillStyle = tileBg;
      ctx.fillRect(x, y, TW, TH);
      ctx.strokeStyle = tileBorder;
      ctx.lineWidth = duplijeu ? 0.5 : 1.5;
      ctx.strokeRect(x + .5, y + .5, TW - 1, TH - 1);
      ctx.fillStyle = L === "?" ? "#c8202a" : tileText;
      ctx.font = `700 34px ${tileFontFamily}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(L === "?" ? "?" : L, x + TW / 2, y + TH / 2);
      if (L !== "?") {
        ctx.fillStyle = "#5a4a1f";
        ctx.font = `600 11px ${tileFontFamily}`;
        ctx.textAlign = "right";
        ctx.textBaseline = "bottom";
        ctx.fillText(String(letterValue(L) ?? ""), x + TW - 6, y + TH - 5);
      }
    });
    // Filigrane
    ctx.fillStyle = "#97a4ab";
    ctx.font = "500 12px Inter, system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText("gamestof.fr · Topissimo", W - PAD, H - PAD / 2);
    cv.toBlob((blob) => resolve(blob), "image/png", 0.95);
  });
}

let solutionsTimer = null;
function renderReviewSolutions(idx) {
  const div = $("#rvSolutions");
  const moves = review.game.moves;
  let boardBefore = reviewBaseBoard();
  for (let i = 0; i < idx; i++) boardBefore = applyMove(boardBefore, moves[i].top);
  const rackLetters = moves[idx].rack.split("");
  const topMv = moves[idx].top;
  const _ph = review.historyByMove[moves[idx].moveNo];
  const playedMv = _ph?.played;
  const playedPos = _ph?.playedPos;
  const playedScore = _ph?.playerScore;
  review._boardBefore = boardBefore;

  div.innerHTML = `<div style="padding:20px;text-align:center;color:#888">⏳ Calcul des solutions…</div>`;
  clearTimeout(solutionsTimer);   // défilement rapide : on ne calcule que pour le coup où l'on s'arrête
  solutionsTimer = setTimeout(() => {
    let all = findTop(boardBefore, rackLetters, state.dict, {
      all: true,
      bonuses: GAME_MODES[review.game.mode]?.bonuses || { 7: 50 },
      maxTilesUsed: GAME_MODES[review.game.mode]?.maxPlayed || 7,
      jokerPays: !!GAME_MODES[review.game.mode]?.jokerPays,
      jokerReliquat: !!GAME_MODES[review.game.mode]?.jokerReliquat && !!review.game.moves?.[0]?._jokerReliquat,
      choixLettres: GAME_MODES[review.game.mode]?.lettreChoix ? lettresAuChoix(boardBefore, rackLetters) : null,
      layout: state.boardLayout,
    }) || [];
    // Au 1er coup, on ne joue jamais verticalement en duplicate. (En review d'un
    // solo, le plateau n'est pas vide même si idx===0 : on se base sur le vrai
    // n° de coup.)
    if (moves[idx].moveNo === 1 && !review._puzzleBase) all = all.filter(s => s.move.dir === "H");
    review._solutions = all.slice(0, 200);
    // Partie joker : le coup stocké a pu « recycler » le joker (remplacé par la
    // vraie lettre → blanks vidé à la génération), si bien que par défaut on ne
    // voit plus où le joker avait été posé. On retrouve sa position d'origine via
    // la solution top fraîche (findTop) et on marque la case en rouge sur la grille.
    if (review.active && state.settings.withJoker && !review.replayMode) {
      const topSol = all.find(s => s.move.word === topMv.word && s.move.row === topMv.row
        && s.move.col === topMv.col && s.move.dir === topMv.dir && s.score === topMv.score);
      const tb = topSol?.move.blanks || [];
      if (tb.length) {
        const dr = topSol.move.dir === "V" ? 1 : 0, dc = topSol.move.dir === "H" ? 1 : 0;
        let changed = false;
        const casesTS = casesMot(topSol.move);
        for (const bi of tb) {
          const [r, c] = casesTS[bi] || [topSol.move.row + bi * dr, topSol.move.col + bi * dc];
          if (state.board[r]?.[c] && !state.board[r][c].isBlank) {
            state.board[r][c] = { ...state.board[r][c], isBlank: true };
            changed = true;
          }
        }
        if (changed) renderBoard();
      }
    }
    const isFfsc = !!review._ffscKey;   // saisie « mon coup » réservée aux reviews FFSC
    const pick = review.userPicks?.[moves[idx].moveNo];
    // Mode Top/sous-top : sous-top officiel + coups trouvés par le joueur.
    const subMv = moves[idx].subTop;
    const subWords = subMv ? (subMv.words && subMv.words.length ? subMv.words : [subMv.word]) : [];
    const dual = _ph?.dual;
    const myTopWord = dual?.topWord, mySubWord = dual?.subWord;
    const rows = review._solutions.map((s, i) => {
      // On exige aussi l'égalité du SCORE : deux fois le même mot au même endroit
      // avec le joker placé différemment (donc scores différents) ne sont PAS le
      // même coup — seule l'instance au score du top/joué est surlignée.
      const isTop = s.move.word === topMv.word && s.move.row === topMv.row && s.move.col === topMv.col && s.move.dir === topMv.dir && s.score === topMv.score;
      const isSub = subMv && subWords.includes(s.move.word) && s.score === subMv.score;
      const isPlayed = dual
        ? (myTopWord && myTopWord !== topMv.word && s.move.word === myTopWord)
        : (playedMv && s.move.word === playedMv && (!playedPos || posLabelMove(s.move) === playedPos) && (playedScore == null || s.score === playedScore));
      const isPlayedSub = dual && mySubWord && (!subMv || mySubWord !== subMv.word) && s.move.word === mySubWord;
      const isMine = pick && !pick.zero && s.move.word === pick.word && posLabelMove(s.move) === pick.pos;
      const cls = [isTop ? "is-top" : "", isSub ? "is-subtop" : "", isPlayed ? "is-played" : "", isPlayedSub ? "is-played-sub" : "", isMine ? "is-mine" : ""].join(" ").trim();
      return `<tr class="${cls}" data-i="${i}"><td>${wLinkB(s.move)}</td><td>${posLabelMove(s.move)}</td><td>${s.score}</td>` +
        (isFfsc ? `<td><button class="btn small rv-pick-btn" title="C'est le mot que j'ai joué" onclick="event.stopPropagation();setReviewMyMove(${i})">${isMine ? "✅" : "C'est mon coup"}</button></td>` : "") + `</tr>`;
    }).join("");
    div.innerHTML = `<table>
      <thead><tr><th>Mot</th><th>Place</th><th>Score</th>${isFfsc ? "<th></th>" : ""}</tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
    div.querySelectorAll("tr[data-i]").forEach(tr => {
      tr.onclick = () => previewSolution(+tr.dataset.i);
    });
  }, 120);
}

// Affiche la solution cliquée sur la grille (à la place du top initial)
function previewSolution(i) {
  const sol = review._solutions?.[i];
  if (!sol) return;
  // Replacer le plateau dans l'état AVANT le coup courant, puis appliquer la solution choisie
  const board = applyMove(review._boardBefore.map(r => r.slice()), sol.move);
  state.board = board;
  state.lastPlaced = computeLastPlacedCells(review._boardBefore, sol.move);
  // Le contour doit épouser le mot sélectionné (et pas rester sur le top initial).
  const dr = sol.move.dir === "V" ? 1 : 0, dc = sol.move.dir === "H" ? 1 : 0;
  state.lastTopCells = casesMot(sol.move).map(([r, c]) => ({ row: r, col: c }));
  if (enCube()) montreSurCube(casesMot(sol.move));
  renderBoard();
  // Marquer visuellement la ligne sélectionnée
  $$("#rvSolutions tr").forEach(tr => tr.classList.remove("selected"));
  $$(`#rvSolutions tr[data-i="${i}"]`).forEach(tr => tr.classList.add("selected"));
}

$("#rvFirst").onclick  = () => { review.step = 1; renderReviewStep(); };
$("#rvPrev").onclick   = () => { review.step--;    renderReviewStep(); };
$("#rvNext").onclick   = () => { review.step++;    renderReviewStep(); };
$("#rvLast").onclick   = () => { review.step = review.game?.moves.length || 1; renderReviewStep(); };
const _rvZero = $("#rvZero");
if (_rvZero) _rvZero.onclick = () => setReviewZero();
const _rvZeroOk = $("#rvZeroOk");
if (_rvZeroOk) _rvZeroOk.onclick = () => confirmReviewZero();
const _rvZeroWordInp = $("#rvZeroWord");
if (_rvZeroWordInp) _rvZeroWordInp.onkeydown = (e) => { if (e.key === "Enter") confirmReviewZero(); };
const _rvClearPick = $("#rvClearPick");
if (_rvClearPick) _rvClearPick.onclick = () => clearReviewPick();
const _btnReplay = $("#rvReplay");
if (_btnReplay) _btnReplay.onclick = () => {
  review.replayMode = !review.replayMode;
  _btnReplay.classList.toggle("active", review.replayMode);
  renderReviewStep();
};
const _btnShare = $("#btnShare");
if (_btnShare) _btnShare.onclick = () => {
  if (review.active) shareReviewSnapshot();
  else shareLiveSnapshot();
};
const _btnReview = $("#btnReview");
if (_btnReview) {
  _btnReview.hidden = true;      // masqué tant que la partie n'est pas terminée
  _btnReview.disabled = true;    // grisé : sur mobile le picto reste affiché (CSS !important)
  _btnReview.onclick = () => {
    if (review.active) {
      exitLocalReview();
      return;
    }
    if (!state.history?.length) return;
    // Tant que la partie est en cours (chrono non figé), Revoir est inactif :
    // cliquer ne doit JAMAIS interrompre la partie. (Sur mobile le bouton reste
    // visible dans la barre de pictos malgré `hidden`, d'où ce garde-fou.)
    if (state.chronoFinal == null) return;
    closeEndModal?.();
    enterLocalReview();
  };
}

const _btnSheet = $("#btnSheet");
if (_btnSheet) _btnSheet.onclick = () => {
  if (!state.history?.length && !review.active) {
    alert("Pas encore d'historique pour cette partie.");
    return;
  }
  openSheet();
};
// Bouton "Annoter" (mobile principalement) : toggle l'affichage de la palette
// et l'état actif visuel du bouton.
const _btnAnnotate = $("#btnAnnotate");
if (_btnAnnotate) _btnAnnotate.onclick = () => {
  const active = document.body.classList.toggle("show-annot");
  _btnAnnotate.classList.toggle("active", active);
  if (!active) {
    // Sortie du mode annotation : on désélectionne l'outil
    if (typeof setAnnotTool === "function") setAnnotTool("");
  }
};

// Partage en jeu : état actuel du plateau + chevalet du joueur
async function shareLiveSnapshot() {
  if (!state.dict) return;
  const rack = state.rack.map(t => t.letter).join("");
  const moveNo = state.moveNo;
  const gameName = state.prepared?.name || "Entraînement";
  const blob = await renderSnapshotToBlob(state.board, rack, { moveNo, gameName });
  if (!blob) return;
  await shareBlobOrFallback(blob, `${gameName} — Coup ${moveNo}`, `topissimo-coup-${moveNo}.png`);
}

// Tente le partage natif (Web Share API). Sur HTTPS, ouvre la modale système.
// Sur HTTP (test local), tombe sur un download — pas un comportement souhaité,
// donc on alerte plutôt avec un message clair.
async function shareBlobOrFallback(blob, title, filename) {
  const file = new File([blob], filename, { type: "image/png" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title, text: `Quel est le top sur ce coup ?` });
      return;
    } catch (e) {
      if (e.name === "AbortError") return;   // l'utilisateur a fermé la modale
    }
  }
  // Pas de Web Share API (HTTP, navigateur ancien, etc.) → on télécharge en dépannage
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 100);
}
document.addEventListener("keydown", (e) => {
  if (!review.active) return;
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
  if (e.key === "ArrowRight") { e.preventDefault(); $("#rvNext").click(); }
  if (e.key === "ArrowLeft")  { e.preventDefault(); $("#rvPrev").click(); }
});

// Vérifie et corrige silencieusement les données d'une partie pré-tirée.
// Principe : chaque coup a un tirage stocké (m.rack). En mode joker, ce tirage
// doit contenir un "?". S'il en est dépourvu, c'est un bug de stockage : on
// remplace le tirage corrompu par sa version correcte (avec le joker restitué).
// Retourne null si tout est bon, sinon un message d'erreur bloquante
// (uniquement si la donnée est irrécupérable).
// Vérification BACKSTAGE du 1er tirage : compare le tirage du 1er coup gardé en
// mémoire (state.prepared) à celui réellement stocké en base. S'ils divergent,
// l'état mémoire est périmé → on recharge silencieusement la page (cap de 3
// tentatives pour éviter toute boucle). Renvoie true si on peut continuer,
// false si un rechargement vient d'être déclenché.
async function healFirstTirage(id) {
  const key = `pgHeal_${id}`;
  try {
    if (!window._sb) await loadSupabaseClient();
    const { data, error } = await window._sb
      .from("prepared_games").select("moves").eq("id", id).single();
    if (error || !data || !Array.isArray(data.moves) || !data.moves.length) return true;
    const dbRack  = data.moves[0]?.rack || "";
    const memRack = state.prepared?.moves?.[0]?.rack || "";
    if (dbRack && memRack && dbRack !== memRack) {
      const attempts = +(sessionStorage.getItem(key) || 0);
      diagLog("FIRST_TIRAGE_HEAL", { id, dbRack, memRack, attempts });
      console.warn(`[healFirstTirage] tirage périmé en mémoire "${memRack}" ≠ base "${dbRack}" — rechargement (tentative ${attempts + 1}).`);
      if (attempts < 3) {
        showFeedback("", "Chargement de la partie…", "");
        try { sessionStorage.setItem(key, String(attempts + 1)); } catch {}
        location.reload();
        return false;
      }
      // Divergence persistante après 3 essais : on réaligne en mémoire sur la
      // base et on continue (mieux vaut le bon tirage qu'une boucle de reload).
      console.error("[healFirstTirage] divergence persistante — réalignement forcé sur la base.");
      if (state.prepared) state.prepared.moves = data.moves;
    }
    try { sessionStorage.removeItem(key); } catch {}
    return true;
  } catch (e) {
    console.error("[healFirstTirage]", e);
    return true;   // ne jamais bloquer le joueur si la vérification échoue
  }
}

function verifyPreparedGame(prepared) {
  if (!prepared) return "Partie non chargée.";
  const moves = prepared.moves;
  if (!Array.isArray(moves) || moves.length === 0) return "Aucun coup trouvé dans la partie.";

  // En mode joker : simuler l'état des jetons (règle FFSC 3.8.1) pour savoir
  // à quel coup un joker est attendu dans le tirage.
  //  • spareJokers décrémente UNIQUEMENT quand le top a un blank non remplacé
  //    (top.blanks non vide) = joker posé définitivement sur la grille.
  //  • Quand le joker est utilisé ET remplacé (top.blanks vide), il est recyclé
  //    → spareJokers inchangé, joker disponible au coup suivant.
  //  • Quand le top ne l'utilise pas, il reste dans le chevalet (carry-over).
  // Cela évite d'ajouter un "?" à des tirages légitimement sans joker
  // (les 2 jetons épuisés, lettre manquante dans le sac).
  let spareJokers = prepared.withJoker ? 2 : 0;

  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const rack = m?.rack || "";
    if (!rack) return `Coup ${i + 1} : chevalet absent.`;
    if (!m.top || !m.top.word) return `Coup ${i + 1} : top manquant.`;

    if (prepared.withJoker) {
      const jokerShouldBeInRack = spareJokers > 0;
      if (jokerShouldBeInRack && !rack.includes("?")) {
        // PRINCIPE : une partie tournoi s'affiche À L'IDENTIQUE du stocké.
        // On NE MUTE PLUS le tirage (l'ancienne ligne `m.rack = rack + "?"`
        // inventait un jeton et corrompait l'affichage — cause du bug
        // « tirage du 1er coup pas le bon »). On signale seulement dans le
        // diagnostic : si la donnée stockée est réellement fautive, on veut
        // le SAVOIR, pas le masquer.
        diagLog("STORED_JOKER_MISSING", { move: i + 1, rack, spareJokers });
        console.warn(`[verifyPreparedGame] coup ${i + 1} : joker attendu absent du tirage stocké "${rack}" (NON corrigé, voir diagnostic)`);
      }
      // top.blanks non vide = joker posé définitivement (remplacement impossible)
      // → spareJokers--. top.blanks vide = joker recyclé ou non utilisé → inchangé.
      if ((m.top.blanks || []).length > 0 && spareJokers > 0) {
        spareJokers--;
      }
    }
  }
  return null;
}

async function loadPreparedGame(id) {
  // Charger Supabase si nécessaire
  if (!window.supabase || !window.SUPABASE_URL) {
    await loadSupabaseClient();
  }
  const { data, error } = await window._sb.from("prepared_games").select("*").eq("id", id).single();
  if (error) throw new Error(error.message);
  // Grille puzzle (Jigsaw) : ce n'est pas une partie de topping, elle a sa propre page.
  if (data.mode === "puzzle") { location.replace(`puzzle.html?prepared=${id}`); return new Promise(() => {}); }
  // Réinitialisation COMPLÈTE de l'état de jeu : évite qu'un reliquat d'une partie
  // précédente (plateau, tirage, index) ne déborde si l'état n'a pas été remis à zéro
  // (cache navigateur / réentrée). C'est la cause du « 1er tirage erroné » corrigé au refresh.
  state.board = grilleVide();
  state.rack = [];
  state.pending = [];
  state.cursor = null;
  state.history = [];
  state.preparedIdx = 0;
  state.moveNo = 1;
  state.totalScore = 0;
  state.sumNeg = 0;
  state.topMove = null;
  state.subTop = null;
  state.snakeEnds = null;
  state.marathon = null;   // recréé à startGame si la partie est un Marathon
  state.bestAttempt = null;
  state._dual = null;
  state._topPending = false;
  state.chronoFinal = null;
  state.prepared = {
    id: data.id,
    name: data.name,
    mode: data.mode,
    withJoker: data.with_joker,
    timePerMove: data.time_per_move,
    moves: data.moves,
  };
  // Formule de la partie appliquée AVANT toute attente : sinon le démarrage automatique
  // (qui guette state.prepared) partait avec l'ancienne formule, sans fenêtre des règles.
  state.settings.gameMode = data.mode;
  state.settings.withJoker = data.with_joker;
  state.settings.timePerMove = data.time_per_move;
  await majTitresMort(data.tournament_id);
  // Tournoi de la Mort clos : on ne joue plus (« Revoir » reste possible).
  if (titresMort && MORT_CLOS && !isSuperAdminSession()) {
    const dest = PUBLIC_EVENT ? PAGE_PUBLIQUE : `../index.html${data.tournament_id ? `#tid=${data.tournament_id}` : ""}`;
    showFeedback("error", "🏁 Le tournoi de la Mort est terminé", "Plus aucune partie ne peut être jouée. Retour au tournoi…");
    setTimeout(() => { location.href = dest; }, 2500);
    return new Promise(() => {});
  }
  // Tournoi de Noël : le cadeau ne s'ouvre que le 25/12 à minuit, et plus après le 6/1
  // (stof peut essayer avant l'heure : noel/?essai). « Revoir » reste possible.
  const etatT = tournoiNoel ? etatNoel() : "ouvert";
  if (etatT !== "ouvert" && (localStorage.getItem("currentPseudo") || "").toLowerCase() !== "stof") {
    const dest = PUBLIC_EVENT ? PAGE_PUBLIQUE : `../index.html${data.tournament_id ? `#tid=${data.tournament_id}` : ""}`;
    if (etatT === "avant") showFeedback("error", "🎁 Patience !", "Le cadeau s'ouvre le 25 décembre à minuit. Retour au tournoi…");
    else showFeedback("error", "🏁 Le tournoi de Noël est terminé", "Plus aucune partie ne peut être jouée. Retour au tournoi…");
    setTimeout(() => { location.href = dest; }, 2500);
    return new Promise(() => {});
  }
  // Grille random : disposition des bonus stockée sur le 1er coup.
  state.boardLayout = data.moves?.[0]?._layout || null;
  // Diagnostic : tracer la partie chargée et le nombre de coups stockés.
  diag.preparedId = data.id;
  diag.mode = data.mode;
  diag.withJoker = !!data.with_joker;
  diagLog("prepared_loaded", {
    id: data.id,
    name: data.name,
    mode: data.mode,
    withJoker: !!data.with_joker,
    nbMoves: Array.isArray(data.moves) ? data.moves.length : 0,
    firstRack: data.moves?.[0]?.rack ?? null,
  });
  // Appliquer le mode/paramètres de la partie pré-tirée (override des settings)
  state.settings.gameMode = data.mode;
  state.settings.withJoker = data.with_joker;
  state.settings.timePerMove = data.time_per_move;
  // Plateau refait avec la géométrie de la formule (grille cube : patron 45 × 60) — celui du
  // début de la fonction suivait encore l'ancienne formule.
  state.board = grilleVide();
  // Re-init du sac/jokers (initGame n'avait pas encore connaissance du mode pré-tiré)
  state.bag = { ...bagFor(state.settings.gameMode) };
  if (effJoker()) {
    state.spareJokers = state.bag["?"] || 0;
    state.bag["?"] = 0;
  } else {
    state.spareJokers = 0;
  }
  // TopSping : les coups sont tirés au fil du tournoi dans la réserve de parties.
  if (data.mode === "topsping") await tsCharge(data.id, data.moves?.[0]?._topsping?.reserve || "ts1", isSuperAdminSession(), data.tournament_id);
  state.prepared._pret = true;   // chargement complet : le démarrage peut avoir lieu
  renderGameTitle();
  updateTournamentNavButtons();
  loadTournamentSiblings();   // détermine l'id de la partie suivante (async, non bloquant)
  // Classements intermédiaires : afficher les deux fenêtres et lancer le
  // chargement DÈS l'entrée dans la partie. renderInfo() n'est pas appelée ici,
  // sans quoi les fenêtres restaient vides jusqu'à la validation du 1er coup.
  try { renderPace(); } catch (e) { console.error("[pace] rendu KO:", e); }
}

async function loadSupabaseClient() {
  // Charger la config (deux dossiers plus haut)
  await new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "../config.js";
    s.onload = resolve;
    s.onerror = () => reject(new Error("config.js introuvable"));
    document.head.appendChild(s);
  });
  await new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js";
    s.onload = resolve;
    s.onerror = () => reject(new Error("Impossible de charger Supabase JS"));
    document.head.appendChild(s);
  });
  window._sb = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
}

/** Tournoi de la Mort sur téléphone ou tablette : seul Jigsaw (page dédiée) est bloqué ; une
 *  fenêtre l'explique et ramène au tournoi. Vrai si la partie est bloquée. */
function bloqueMortMobile() {
  if (!titresMort || !state.prepared || review.active || isSuperAdminSession() || !currentMode().page || !ecranMobile()) return false;
  if (document.getElementById("mortMobile")) return true;
  const tid = tournoiMortId || TOURNAMENT_ID;
  const retour = PUBLIC_EVENT ? PAGE_PUBLIQUE : `../index.html${tid ? `#tid=${tid}` : ""}`;
  const fond = document.createElement("div");
  fond.id = "mortMobile";
  fond.style.cssText = "position:fixed;inset:0;z-index:5000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.7)";
  fond.innerHTML = `<div style="max-width:380px;background:#1e1028;color:#f3e9d2;border:1px solid #e0661a;border-radius:16px;padding:22px;text-align:center;font:500 1rem/1.5 Inter,sans-serif">
    <p style="font-size:2rem;margin:0 0 6px">💻</p><p style="margin:0 0 16px">${MSG_MORT_MOBILE}</p>
    <a href="${retour}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#e0661a;color:#1a1020;font-weight:700;text-decoration:none">← Tournoi</a></div>`;
  document.body.appendChild(fond);
  return true;
}

function startGame() {
  if (state.started) return;   // déjà lancée (anti double-clic pendant l'attente)
  if (state._reglesOuvertes) return;   // fenêtre des règles affichée : on attend « C'est parti ! »
  // (Garde-fou placé AVANT la fenêtre des règles : la formule n'est connue qu'une fois
  // la partie entièrement chargée.)
  // GARDE-FOU AVANT LANCEMENT : on ne démarre pas tant que
  //   • la partie pré-tirée n'est pas chargée (sinon tirage aléatoire par erreur) ;
  //   • OU le dictionnaire n'est pas chargé (sinon le top n'est pas calculé et un
  //     mot correct — voire le top — serait compté comme raté).
  // Dans ces deux cas on affiche « Chargement de la partie… » et on relance
  // AUTOMATIQUEMENT dès que tout est prêt.
  if ((PREPARED_ID && !state.prepared?._pret) || !state.dict) {
    showFeedback("", "Chargement de la partie…", "Un instant, la partie se prépare.");
    if (state._attenteDepart) return;   // une seule attente, même après plusieurs clics
    state._attenteDepart = true;
    const waitReady = () => {
      if (state.started) { state._attenteDepart = false; return; }
      if ((!PREPARED_ID || state.prepared?._pret) && state.dict) { state._attenteDepart = false; startGame(); }
      else setTimeout(waitReady, 80);
    };
    setTimeout(waitReady, 80);
    return;
  }
  if (bloqueMortMobile()) return;
  // Formules à page dédiée (Grille puzzle) : ce ne sont pas des
  // parties duplicate, on ouvre leur page en lui transmettant le thème.
  // Formule superoriginale : fenêtre des règles particulières avant le départ
  // (une fois par formule et par page ; le chrono n'est pas encore lancé).
  const cleMode = state.settings.gameMode;
  if (REGLES[cleMode] && !reglesVues.has(cleMode) && !currentMode().page) {
    reglesVues.add(cleMode);
    state._reglesOuvertes = true;
    afficheRegles(cleRegles(cleMode), titresMort ? nomFormule(cleMode, false) : null, titresMort ? modeNomOrigine(cleMode) : null,
      titresMort ? (PUBLIC_EVENT ? PAGE_PUBLIQUE : `../index.html${tournoiMortId ? `#tid=${tournoiMortId}` : ""}`) : null).then(() => { state._reglesOuvertes = false; startGame(); });
    return;
  }
  if (currentMode().page) {
    location.href = `${currentMode().page}?theme=${encodeURIComponent(state.settings.colorTheme || "classic")}`;
    return;
  }
  state.started = true;
  document.body.classList.remove("partie-finie");
  state._coupClos = false;
  state.bestAttempt = null;
  majBoutonReglages();   // ⚙️ grisé pendant une partie de tournoi
  diagLog("game_started", {
    prepared: !!state.prepared,
    isPuzzle: !!state.isPuzzle,
    mode: state.settings.gameMode,
    withJoker: !!state.settings.withJoker,
  });
  hideFeedback();
  $("#feedback").innerHTML = "";    // vide aussi le contenu (même si caché)
  $("#actionRowPreStart").hidden = true;
  $("#actionRowInGame").hidden = false;
  const isTraining = !state.prepared && !state.isPuzzle;
  // Pause disponible en entraînement ET en tournoi (pas en puzzle, partie unique).
  $("#btnPause").hidden = state.isPuzzle;
  // Annot toolbar : masquée par défaut, visible uniquement via le bouton ✏️ Annoter
  if (isTraining) clearSavedTraining();
  // Bouton Revoir : masqué pendant la partie (tout mode), visible seulement en fin
  if (_btnReview) { _btnReview.hidden = true; _btnReview.disabled = true; _btnReview.classList.remove("active"); }
  updateGiveUpLabel();
  updateTournamentNavButtons();
  // Marathon (entraînement) : init du compteur de tops consécutifs, conservé sur
  // les 10 parties enchaînées.
  // Marathon (entraînement OU tournoi) : compteur de tops consécutifs, conservé
  // sur les MARATHON_GAMES parties enchaînées. En tournoi, l'objet peut déjà avoir
  // été créé par une reprise ; on ne le réinitialise donc que s'il est absent.
  if (currentMode().marathon) {
    if (!state.marathon) state.marathon = { streak: 0, best: 0, gameIdx: 1, reached: false, time42: null };
  } else {
    state.marathon = null;
  }
  updateMarathonHUD();
  paquesInit();
  startChrono();
  if (partieMortEnCours()) saveTrainingState();   // tournoi de la Mort : la partie est « commencée »
  // Invasion : les araignées arrivent dès le début ; plateau recouvert = perdu.
  sonHalloween.nouvellePartie();
  ambianceNoel()?.nouvellePartie();
  // Plateau recouvert = partie perdue : comme pour les 666 s ou un abandon, les coups non joués
  // comptent dans le négatif (sinon le négatif paraissait meilleur que celui des joueurs allés au bout).
  if (currentMode().invasion) invasion.demarre($("#board"), () => {
    clotureCoupsRestants("timeout", "🕷️ Les araignées ont envahi la grille", "Les coups non joués comptent dans le négatif.");
  });
  nextMove();
}

// ===== Pâques : œufs cachés dans la grille =====
// 15 cases cachent un œuf (les E ont disparu du sac). Tout mot valide tapé par le joueur
// (top ou simple essai) découvre les œufs des cases qu'il couvre, lettres déjà posées
// comprises : +5 points par œuf, ajoutés au coup en cours (score et négatif). Les cases
// déjà parcourues restent marquées, pour chercher des mots qui passent ailleurs.
// Partie de tournoi : cases des œufs fixées à la génération (moves[0]._oeufs).
function paquesInit() {
  const n = currentMode().oeufs;
  if (!n) { state.oeufs = null; state.visitees = null; state.oeufsTrouves = null; state.oeufsCoup = 0; renderPanier(); paquesExposeTests(); return; }
  const fixes = state.prepared?.moves?.[0]?._oeufs;
  state.oeufs = Array.isArray(fixes) ? fixes.slice() : tireOeufs(n);
  state.visitees = new Set();
  state.oeufsTrouves = new Set();
  state.oeufsCoup = 0;
  renderPanier();
  paquesExposeTests();
}
function paquesExposeTests() {
  // Lecture seule, pour les tests automatiques.
  window.__paques = { oeufs: () => state.oeufs, trouves: () => [...(state.oeufsTrouves || [])], visitees: () => [...(state.visitees || [])],
    top: () => state.topMove && { ...state.topMove.move, score: state.topMove.score }, plateau: () => state.board, curseur: () => state.cursor, rack: () => state.rack.map(t => t.letter).join(""),
    score: () => ({ total: state.totalScore, neg: state.sumNeg }), historique: () => state.history, coup: () => state.moveNo };
}
function paquesRestaure(s) {
  if (!s.oeufs) return;
  state.oeufs = s.oeufs;
  state.visitees = new Set(s.visitees || []);
  state.oeufsTrouves = new Set(s.oeufsTrouves || []);
  state.oeufsCoup = s.oeufsCoup || 0;
  renderPanier();
  paquesExposeTests();
}
/** Cases couvertes par le mot (lettres déjà posées aux deux bouts comprises). */
function casesDuMot(move) {
  const dr = move.dir === "V" ? 1 : 0, dc = move.dir === "H" ? 1 : 0, b = state.board;
  const libre = (r, c) => r < 0 || c < 0 || r >= BOARD_SIZE || c >= BOARD_SIZE || !b[r][c];
  let r = move.row, c = move.col;
  while (!libre(r - dr, c - dc)) { r -= dr; c -= dc; }
  const cases = [];
  const finR = move.row + (move.word.length - 1) * dr, finC = move.col + (move.word.length - 1) * dc;
  while (r <= finR && c <= finC) { cases.push(`${r},${c}`); r += dr; c += dc; }
  while (!libre(r, c)) { cases.push(`${r},${c}`); r += dr; c += dc; }
  return cases;
}
function paquesDecouvre(move) {
  if (!state.oeufs || !move || state.chronoFinal != null) return;
  const oeufs = new Set(state.oeufs);
  let nouveaux = 0;
  for (const k of casesDuMot(move)) {
    state.visitees.add(k);
    if (oeufs.has(k) && !state.oeufsTrouves.has(k)) { state.oeufsTrouves.add(k); nouveaux++; }
  }
  if (!nouveaux) return;
  state.oeufsCoup = (state.oeufsCoup || 0) + nouveaux;
  renderPanier();
  let t = document.getElementById("paquesToast");
  if (!t) { t = document.createElement("div"); t.id = "paquesToast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
  t.textContent = nouveaux > 1 ? `🥚 ${nouveaux} œufs trouvés ! +${POINTS_OEUF * nouveaux} pts` : `🥚 Œuf trouvé ! +${POINTS_OEUF} pts`;
  t.classList.remove("visible"); void t.offsetWidth; t.classList.add("visible");
  clearTimeout(t._minuteur); t._minuteur = setTimeout(() => t.classList.remove("visible"), 2200);
}
/** Panier : œufs trouvés / œufs cachés (à côté du titre). */
function renderPanier() {
  let el = document.getElementById("panierPaques");
  if (!state.oeufs || review.active) { if (el) el.remove(); return; }
  if (!el) {
    el = document.createElement("span");
    el.id = "panierPaques";
    $("#gameTitle")?.after(el);
  }
  const n = state.oeufsTrouves.size;
  el.title = `${n} œuf${n > 1 ? "s" : ""} trouvé${n > 1 ? "s" : ""} sur ${state.oeufs.length} (+${POINTS_OEUF} pts chacun)`;
  el.innerHTML = `🧺 <b>${n}</b><small>/${state.oeufs.length}</small>`;
}

// ===== TopSping : tournoi façon Roland-Garros contre le top =====
// Règles du score (jeux, sets, tableau) : topsping-regles.js. Ici, le branchement sur la
// partie pré-tirée : chaque coup est tiré dans la réserve de parties du tour en cours
// (prepared.moves se remplit au fil du tournoi), le plateau est celui de la partie au
// coup de départ du jeu. Sauvegarde à chaque coup dans prepared_game_results :
//   • en cours : paused = { ts: état, enCours: { debut } | null } (enCours = un coup est
//     affiché ; quitter la page pendant un coup le fait compter comme raté à la reprise) ;
//   • terminé  : paused = null, summary.ts = { niveau, rates, neg, ab, vainqueur, matchs }.
// En mode test (stof admin), rien n'est envoyé au serveur : état gardé dans le navigateur.
const TS_ARTICLE = ["le 1er tour", "le 2e tour", "les 16es de finale", "les 8es de finale", "les quarts de finale", "la demi-finale", "la finale"];
const TS_ELIMINE = ["au 1er tour", "au 2e tour", "en 16es de finale", "en 8es de finale", "en quarts de finale", "en demi-finale", "en finale"];
const tsCleTest = id => `topsping:test:${id}`;

function tsModeCourant() {
  const t = TOURS[state.topsping.e.tour];
  return { ...GAME_MODES[t.mode], label: "TopSping", topsping: true, defaultTime: TEMPS_COUP };
}

async function tsChargeReserves(nom) {
  return Promise.all(TOURS.map(async (_, i) => {
    const r = await fetch(`../topsping/${encodeURIComponent(nom)}/tour-${i + 1}.json?v=543`);
    if (!r.ok) throw new Error(`parties du ${TOURS[i].nom} introuvables (${nom})`);
    return (await r.json()).parties;
  }));
}

/** Chargement d'un TopSping de tournoi : réserves, état sauvegardé, 1er coup prêt. */
async function tsCharge(id, reserveNom, test, tournamentId) {
  const ts = state.topsping = { id, reserveNom, test, tournamentId, reserves: await tsChargeReserves(reserveNom),
    e: null, ev: null, pauseDemandee: false, sync: Promise.resolve(), info: "", cle: null };
  document.body.classList.add("theme-topsping");
  let etat = null;
  if (test) {
    try { etat = JSON.parse(localStorage.getItem(tsCleTest(id)) || "null"); } catch {}
    if (etat && (etat.fin || !confirm("Une partie de test TopSping est en cours. La reprendre ?\n(Annuler = recommencer au 1er tour)"))) etat = null;
  } else {
    const pid = +(localStorage.getItem("currentPlayerId") || 0);
    if (pid && window._sb) {
      const { data } = await window._sb.from("prepared_game_results").select("paused, summary")
        .eq("prepared_game_id", id).eq("player_id", pid).maybeSingle();
      if (data && !data.paused && data.summary?.ts) { tsResultatFinal(data.summary.ts); return new Promise(() => {}); }
      if (data?.paused?.ts) etat = data.paused;
    }
  }
  ts.e = etat?.ts || nouveauTournoi();
  ts.reprise = !!etat;
  // Page quittée pendant un coup : ce coup compte comme raté.
  if (etat?.enCours && ts.e.partie !== null && !ts.e.fini) {
    const reserve = ts.reserves[ts.e.tour], top = reserve[ts.e.partie][ts.e.coup][6], s = ts.e.stats;
    s.coups++; s.rates++; s.neg -= top; s.temps += TEMPS_COUP;
    ts.ev = jouerPoint(ts.e, false, reserve);
    ts.info = "Tu avais quitté la page pendant un coup : il compte comme raté (point pour le top).";
    tsInfoEvenement(ts.ev);
    if (ts.e.fini) { await tsSauveFin(); tsResultatFinal(tsResume()); return new Promise(() => {}); }
    tsSauve(null);
  }
  state.settings.timePerMove = TEMPS_COUP;
  tsPrepareCoup();
  updateTopSpingHUD();
  // Lecture seule, pour les tests automatiques.
  window.__topsping = { etat: () => ts.e, top: () => state.topMove?.move, curseur: () => state.cursor, plateau: () => state.board,
    idx: () => state.preparedIdx, ecran: () => !!ts.ecran };
  if (ts.reprise) setTimeout(() => showFeedback("", `Reprise : ${TOURS[ts.e.tour].nom}`, ts.info || "Appuie sur ▶ Démarrer pour continuer le match."), 400);
}

/** stof (admin) : TopSping sans tournoi, réserve choisie dans l'URL. */
async function tsChargeTest(reserveNom) {
  state.prepared = { id: "topsping-test", name: "TopSping (test)", mode: "topsping", withJoker: false, timePerMove: TEMPS_COUP, moves: [] };
  state.settings.gameMode = "topsping";
  state.settings.withJoker = false;
  state.settings.timePerMove = TEMPS_COUP;
  state.board = grilleVide(); state.rack = []; state.pending = []; state.history = [];
  state.preparedIdx = 0; state.moveNo = 1; state.totalScore = 0; state.sumNeg = 0;
  state.bag = { ...bagFor("duplicate") }; state.spareJokers = 0;
  await tsCharge("test-" + reserveNom, reserveNom, true, null);
  state.prepared._pret = true;
  renderGameTitle();
  // Pas de tournoi : le bouton de retour ramène à l'entraînement.
  const home = $("#btnHome"), retour = $("#btnBackToTournament");
  if (retour) retour.hidden = true;
  if (home) { home.hidden = false; home.href = "game.html"; home.textContent = "← Entraînement"; }
}

/** Coup à jouer : tirage et top de la réserve, plateau de la partie au coup de départ. */
function tsPrepareCoup() {
  const ts = state.topsping, e = ts.e, reserve = ts.reserves[e.tour];
  if (e.partie === null) nouvellePartie(e, reserve);
  const partie = reserve[e.partie];
  const [rack, word, row, col, dir, blanks, score] = partie[e.coup];
  state.prepared.moves[state.preparedIdx] = { rack, top: { word, row, col, dir, blanks, score } };
  let b = grilleVide();
  for (let i = 0; i < e.coup; i++) { const m = partie[i]; b = applyMove(b, { word: m[1], row: m[2], col: m[3], dir: m[4], blanks: m[5] }); }
  const cle = `${e.tour}/${e.partie}/${e.coup}`;
  if (ts.cle !== cle) { state.lastPlaced = []; state.lastTopCells = []; }   // nouveau jeu : autre grille
  ts.cle = `${e.tour}/${e.partie}/${e.coup + 1}`;
  state.board = b;
  state.moveNo = e.coup + 1;
  state.settings.withJoker = TOURS[e.tour].joker;
  state.prepared.withJoker = TOURS[e.tour].joker;
}

/** Début de coup (appelé par nextMove) : écrans de pause / fin de match, puis coup suivant.
 *  Renvoie vrai si nextMove doit s'arrêter là (un écran est affiché). */
function tsAvantCoup() {
  const ts = state.topsping;
  if (ts.ecran) return true;
  if (ts.e.fini) { tsFin(); return true; }
  const ev = ts.ev; ts.ev = null;
  let titre = null, texte = "";
  if (ev?.match) {
    const m = ts.e.matchs[ts.e.matchs.length - 1];
    titre = `🎉 Qualifié pour ${TS_ARTICLE[ts.e.tour]}`;
    texte = `${TOURS[ts.e.tour - 1].nom} gagné ${tsSets(m.sets)}.<br>Prochain match : <b>${TOURS[ts.e.tour].nom}</b>, en ${TOURS[ts.e.tour].formule}.`;
  } else if (ts.pauseDemandee || ev?.cote || ev?.set) {
    titre = ts.pauseDemandee ? "⏸ Pause" : ev.set ? "Fin du set" : "Changement de côté";
    texte = ts.info || "Reprends quand tu veux.";
  }
  if (titre) {
    ts.pauseDemandee = false;
    $("#btnPause")?.classList.remove("pause-demandee");
    stopMoveTimer();
    renderGameTitle(); updateTopSpingHUD();
    tsEcran(`<h2>${titre}</h2><p>${texte}</p>`, ["Reprendre", "Quitter (reprendre plus tard)"]).then(i => {
      if (i === 1) { location.href = tsUrlRetour(); return; }
      nextMove();
    });
    return true;
  }
  tsPrepareCoup();
  renderGameTitle(); updateTopSpingHUD();
  tsSauve({ debut: Date.now() });
  return false;
}

/** Fin de coup (appelé par recordMove) : point marqué, sauvegarde. */
function tsApresCoup(gagne, h) {
  const ts = state.topsping, e = ts.e, s = e.stats;
  if (e.fini) return;
  s.coups++; s.temps += Math.min(TEMPS_COUP, (h?.timeMs || 0) / 1000);
  if (gagne) s.points++; else { s.rates++; s.neg += Math.min(0, h?.neg || 0); }
  ts.ev = jouerPoint(e, gagne, ts.reserves[e.tour]);
  ts.info = "";
  tsInfoEvenement(ts.ev);
  if (e.fini) tsSauveFin(); else tsSauve(null);
  updateTopSpingHUD();
}

function tsInfoEvenement(ev) {
  const ts = state.topsping, m = ts.e.match;
  if (!ev?.jeu || ev.match) return;
  ts.info = (ts.info ? ts.info + "<br>" : "") + (ev.set
    ? `Set ${m.sets.length} ${ev.gagneJeu ? "pour toi" : "pour le top"} (${tsSets(m.sets.slice(-1))}). Sets : ${m.setsJ}-${m.setsO}.`
    : `Jeu ${ev.gagneJeu ? "pour toi" : "pour le top"} : ${m.set.j}-${m.set.o}.${m.jeu.tb ? " Tie-break !" : ""}`);
}

const tsSets = sets => sets.map(([a, b]) => `${a}-${b}`).join(" ; ");
const tsUrlRetour = () => { const t = state.topsping?.tournamentId || TOURNAMENT_ID; return t ? `../index.html#tid=${t}` : state.topsping?.test ? "game.html" : "../index.html"; };   // test de stof : retour à l'entraînement
function tsResume() {
  const e = state.topsping.e;
  return { niveau: niveauAtteint(e), rates: e.stats.rates, neg: e.stats.neg, ab: e.abandon, vainqueur: e.vainqueur, matchs: e.matchs };
}

function tsSauve(enCours) {
  const ts = state.topsping, paused = { ts: ts.e, enCours, topsping: true };
  if (ts.test) { try { localStorage.setItem(tsCleTest(ts.id), JSON.stringify(paused)); } catch {} return; }
  const pid = +(localStorage.getItem("currentPlayerId") || 0);
  if (!pid || !window._sb) return;
  const ligne = { prepared_game_id: ts.id, player_id: pid, paused, details: [], summary: null,
    total_score: ts.e.stats.points, sum_neg: ts.e.stats.neg, total_time_seconds: Math.round(ts.e.stats.temps),
    played_on_mobile: wasPlayedOnMobile() };
  ts.sync = ts.sync.then(() => window._sb.from("prepared_game_results").upsert(ligne, { onConflict: "prepared_game_id,player_id" }))
    .then(r => { if (r?.error) console.error("TopSping : sauvegarde KO", r.error.message); }, err => console.error("TopSping : sauvegarde KO", err));
  state._pauseSync = ts.sync;
}

async function tsSauveFin() {
  const ts = state.topsping;
  if (ts.finSauvee) return ts.finSauvee;
  if (ts.test) { try { localStorage.setItem(tsCleTest(ts.id), JSON.stringify({ ts: ts.e, fin: true })); } catch {} return; }
  const pid = +(localStorage.getItem("currentPlayerId") || 0);
  if (!pid || !window._sb) return;
  const e = ts.e, r = tsResume();
  const ligne = { prepared_game_id: ts.id, player_id: pid, paused: null,
    total_score: e.stats.points, sum_neg: e.stats.neg, total_time_seconds: Math.round(e.stats.temps),
    details: [{ moveNo: 1, status: e.abandon ? "giveup" : "top", playerScore: e.stats.points, neg: e.stats.neg, timeMs: Math.round(e.stats.temps * 1000), top: null, topsping: true, v: 2 }],
    summary: { v: 1, mv: [1], tp: [], ab: e.abandon, topsping: true, ts: r },
    played_on_mobile: wasPlayedOnMobile() };
  ts.finSauvee = ts.sync.then(() => window._sb.from("prepared_game_results").upsert(ligne, { onConflict: "prepared_game_id,player_id" }))
    .then(res => { if (res?.error) flashFeedback("error", "Résultat non enregistré", res.error.message); });
  return ts.finSauvee;
}

/** Abandon (bouton Abandonner, Arrêter) : le tournoi s'arrête au niveau atteint. */
async function tsAbandon(afficher = true) {
  const ts = state.topsping, e = ts.e;
  if (!e.fini) {
    if (afficher && !confirm(`Abandonner TopSping ? Ton tournoi s'arrête ici (niveau atteint : ${nomNiveau(niveauAtteint(e))}).`)) return;
    // Coup en cours (affiché, pas encore joué) : compté raté.
    if (state.started && state.topMove && state.prepared.moves.length > state.preparedIdx && !ts.ecran) {
      e.stats.coups++; e.stats.rates++; e.stats.neg -= state.topMove.score || 0;
    }
    e.fini = true; e.abandon = true;
  }
  await tsSauveFin();
  if (afficher) tsFin();
}

/** Fin du tournoi (élimination, victoire ou abandon) : écran de résultat. */
function tsFin() {
  const ts = state.topsping;
  stopMoveTimer(); stopChrono();
  if (state.chronoFinal == null) state.chronoFinal = elapsedSeconds();
  updateTopSpingHUD();
  Promise.resolve(tsSauveFin()).then(() => tsResultatFinal(tsResume()));
}

function tsResultatFinal(r) {
  const e = state.topsping?.e, dernier = r.matchs?.[r.matchs.length - 1];
  const titre = r.vainqueur ? "🏆 Tu remportes TopSping !" : r.ab ? "Abandon" : `Éliminé ${TS_ELIMINE[Math.min(r.niveau, 6)]}`;
  const detail = r.vainqueur ? `Finale gagnée ${tsSets(dernier.sets)}.`
    : r.ab ? `Ton tournoi s'arrête : ${nomNiveau(r.niveau)} atteint.`
    : dernier ? `Match perdu ${tsSets(dernier.sets)}.` : "";
  state.paused = true;   // pas d'alerte en quittant la page
  tsEcran(`<h2>${titre}</h2><p>${detail}</p><p>Niveau atteint : <b>${r.niveau >= TOURS.length ? "Finale gagnée" : nomNiveau(r.niveau)}</b><br>Tops ratés : <b>${r.rates}</b> · Négatif : <b>${r.neg}</b></p>`,
    ["Retour au tournoi"]).then(() => { location.href = tsUrlRetour(); });
  void e;
}

/** Écran TopSping (pause, qualification, fin) : renvoie l'index du bouton choisi. */
function tsEcran(html, boutons) {
  const ts = state.topsping;
  if (ts) ts.ecran = true;
  const avant = state.paused;
  state.paused = true;   // écran de pause : la partie est sauvegardée, on peut quitter
  return new Promise(ok => {
    const fond = document.createElement("div");
    fond.className = "ts-ecran";
    fond.innerHTML = `<div class="ts-ecran-boite" role="dialog" aria-modal="true">${html}<div class="ts-ecran-boutons">${boutons.map((b, i) => `<button type="button" class="${i ? "second" : ""}" data-i="${i}">${b}</button>`).join("")}</div></div>`;
    const ferme = i => {
      fond.remove(); document.removeEventListener("keydown", clavier, true);
      if (ts) ts.ecran = false;
      state.paused = avant;
      ok(i);
    };
    const clavier = ev => { ev.stopImmediatePropagation(); if (ev.key === "Enter") { ev.preventDefault(); ferme(0); } };
    fond.querySelectorAll("button").forEach(b => b.onclick = () => ferme(+b.dataset.i));
    document.addEventListener("keydown", clavier, true);
    document.body.appendChild(fond);
    fond.querySelector("button")?.focus();
  });
}

/** Tableau d'affichage : sets, jeux, points du jeu, tableau des tours. */
function updateTopSpingHUD() {
  const ts = state.topsping;
  let el = document.getElementById("tsHud");
  if (!ts || review.active) { if (el) el.hidden = true; return; }
  if (!el) {
    el = document.createElement("div");
    el.id = "tsHud";
    const ref = document.querySelector(".title-row");
    if (ref) ref.after(el); else document.body.prepend(el);
  }
  el.hidden = false;
  const e = ts.e, m = e.match, [pj, po] = scoreJeu(m.jeu), sets = m.sets;
  const ligne = (nom, moi) => {
    let h = `<td class="ts-nom">${nom}</td>`;
    for (const [a, b] of sets) h += `<td class="ts-set${(moi ? a > b : b > a) ? " gagne" : ""}">${moi ? a : b}</td>`;
    if (!e.fini) h += `<td class="ts-jeux">${moi ? m.set.j : m.set.o}</td><td class="ts-points">${moi ? pj : po}</td>`;
    return `<tr>${h}</tr>`;
  };
  let entete = `<td class="ts-tour">${e.vainqueur ? "Vainqueur" : TOURS[e.tour].court}</td>${sets.map((_, i) => `<td>Set ${i + 1}</td>`).join("")}`;
  if (!e.fini) entete += `<td>Set ${sets.length + 1}</td><td>${m.jeu.tb ? "Tie-break" : "Jeu"}</td>`;
  const tableau = TOURS.map((t, i) => `<span class="${(e.vainqueur || i < e.tour) ? "fait" : (i === e.tour && !e.fini ? "encours" : "")}" title="${t.nom} : ${t.formule}">${t.court}</span>`).join("");
  el.innerHTML = `<div class="ts-tableau">${tableau}</div>
    <table class="ts-score"><tr class="ts-entete">${entete}</tr>${ligne("Toi", true)}${ligne("Le top", false)}</table>
    ${ts.info ? `<div class="ts-info">${ts.info}</div>` : ""}
    <div class="ts-stats">Tops trouvés <b>${e.stats.points}</b> · ratés <b>${e.stats.rates}</b> · négatif <b>${e.stats.neg}</b>${ts.test ? ` · <span class="ts-test">test : rien n'est enregistré</span>` : ""}</div>`;
}

// ===== Marathon : compteur de tops consécutifs + enchaînement des parties =====
function marathonRegister(topped) {
  const M = state.marathon;
  if (!M || M.reached) return;
  if (topped) {
    M.streak++;
    if (M.streak > M.best) M.best = M.streak;
    // Temps pour atteindre 42 = chrono général (en secondes) au coup gagnant.
    // On s'appuie sur elapsedSeconds() (pause-aware et persisté), pas sur
    // performance.now() qui se remet à zéro après un rechargement.
    if (M.streak >= MARATHON_TARGET) { M.reached = true; M.time42 = elapsedSeconds(); }
  } else {
    M.streak = 0;
  }
  updateMarathonHUD();
}

function marathonStartNextGame() {
  const M = state.marathon;
  M.gameIdx++;
  // Nouvelle partie duplicate : plateau/sac/tirage remis à zéro, STREAK conservé.
  // Le chrono général continue (on ne rappelle pas startChrono).
  state.board = grilleVide();
  state.rack = [];
  state.pending = [];
  state.cursor = null;
  state.moveNo = 1;
  state.topMove = null;
  state.subTop = null;
  state.snakeEnds = null;
  state.hiddenCells = new Set();
  state.bestAttempt = null;
  state.lastPlaced = [];
  state.lastTopCells = [];
  state.bag = { ...bagFor(state.settings.gameMode) };
  state.spareJokers = 0;
  state._topPending = false;
  updateMarathonHUD();
  renderBoard(); renderRack(); renderBag();
  nextMove();
}

function updateMarathonHUD() {
  let el = document.getElementById("marathonHud");
  const M = state.marathon;
  if (!M || !currentMode().marathon || review.active) { if (el) el.hidden = true; return; }
  if (!el) {
    el = document.createElement("div");
    el.id = "marathonHud";
    // Placé dans la barre d'action, juste après le groupe de boutons → remplit
    // l'espace libre à droite (Abandonner / Partager).
    const grp = document.querySelector("#actionRowInGame .picto-group");
    if (grp && grp.parentNode) grp.after(el);
    else document.body.appendChild(el);
  }
  el.hidden = false;
  // Palier de « chaleur » : le fond chauffe avec le streak (5 seuils).
  const heat = M.streak >= 30 ? 5 : M.streak >= 20 ? 4 : M.streak >= 10 ? 3 : M.streak >= 5 ? 2 : M.streak >= 1 ? 1 : 0;
  el.dataset.heat = heat;
  el.innerHTML = `
    <div class="mh-label">${M.streak > 0 ? "🔥" : "🎯"} Tops d'affilée</div>
    <div class="mh-big"><strong>${M.streak}</strong><span class="mh-target">/ ${MARATHON_TARGET}</span></div>
    <div class="mh-sub">Partie ${M.gameIdx}/${MARATHON_GAMES} · record ${M.best}</div>`;
}

// ===== Pause + persistance (uniquement entraînement) =====
const TRAINING_STORAGE_KEY = "trainingPaused";
// Une partie de TOURNOI en pause est persistée sous SA PROPRE clé : on peut ainsi
// avoir PLUSIEURS parties « à reprendre » (de différents tournois) en même temps.
const preparedKey = id => `topissimo:pg:${id}`;
state.paused = false;
state._pauseInfo = null;

// Session « superadmin » : stof avec le mode admin activé (bouton « admin » de
// l'accueil, drapeau localStorage partagé). Dans ce mode, stof agit comme l'admin :
// ses parties (entraînement ET tournoi) NE SONT PAS enregistrées → non
// comptabilisées, et « tester » une partie déjà jouée en stof n'écrase pas le
// vrai résultat.
function isSuperAdminSession() {
  return (localStorage.getItem("currentPseudo") || "").toLowerCase() === "stof"
    && localStorage.getItem("topissimo:superadmin") === "1";
}

/** Partie du tournoi de Noël en train de se jouer (à enregistrer au fil de l'eau). */
const noelEnCours = () => tournoiNoel && !!state.prepared && state.started && state.chronoFinal == null
  && !state.paused && !state.abandoned && !state.isPuzzle && !state.live && !review.active
  && state.preparedIdx < (state.prepared.moves?.length || 0);
/** Meilleur essai du coup, mot posé mais pas encore validé compris (comme « Voir le top »). */
function meilleurAvecPose() {
  try {
    const m = state.pending.length ? buildMoveFromPending() : null;
    if (m && state.dict) {
      const x = scoreMove(state.board, m, state.dict, { bonuses: currentMode().bonuses, jokerPays: currentMode().jokerPays, layout: state.boardLayout });
      if (!x.errors.length && x.score > (state.bestAttempt?.score || 0)) return { word: m.word, score: x.score, move: m };
    }
  } catch { /* mot incomplet */ }
  return state.bestAttempt;
}
function saveTrainingState() {
  if (state.isPuzzle || state.live) return;
  if (state.topsping) return;   // TopSping : sauvegarde propre, à chaque coup (tsSauve)   // puzzles non persistés ; entraînement ET tournoi le sont
  // Ceinture de sécurité : partie TERMINÉE → on n'enregistre plus d'état de pause
  // (sinon une sauvegarde tardive pourrait ré-écraser le résultat avec un négatif
  // partiel et re-marquer la partie « en pause », cf. bug v347).
  if (state.chronoFinal != null) return;
  try {
    const snapshot = {
      playerId: +(localStorage.getItem("currentPlayerId") || 0),
      bag: state.bag,
      board: state.board,
      rack: state.rack.map(t => ({ letter: t.letter, isBlank: !!t.isBlank })),
      moveNo: state.moveNo,
      totalScore: state.totalScore,
      sumNeg: state.sumNeg,
      spareJokers: state.spareJokers,
      history: state.history,
      lastPlaced: state.lastPlaced || [],
      hiddenCells: state.hiddenCells ? [...state.hiddenCells] : [],
      marathon: state.marathon || null,   // compteur de tops consécutifs (Marathon)
      oeufs: state.oeufs || null,                                          // Pâques : cases des œufs,
      visitees: state.visitees ? [...state.visitees] : null,               // cases parcourues,
      oeufsTrouves: state.oeufsTrouves ? [...state.oeufsTrouves] : null,   // œufs trouvés
      oeufsCoup: state.oeufsCoup || 0,
      bestAttempt: noelEnCours() ? meilleurAvecPose() : state.bestAttempt,
      settings: state.settings,
      chronoElapsed: state._pauseInfo?.elapsed ?? elapsedSeconds(),
      chronoPenalty: state.chronoPenalty,
      moveTimeLeft: state._pauseInfo?.moveTimeLeft ?? (tournoiNoel ? Math.max(1, state.moveTimeLeft || 0) : state.moveTimeLeft),
      moveInvalidCount: state.moveInvalidCount || 0, moveMaxPlaced: state.moveMaxPlaced || 0,
      // Contexte tournoi (partie pré-tirée) : pour restaurer au bon coup à la reprise.
      isPrepared: !!state.prepared,
      preparedId: state.prepared ? state.prepared.id : null,
      preparedIdx: state.preparedIdx,
      // pause prise entre deux coups (tournois de la Mort et de Noël) : on reprend au tirage suivant
      pauseMort: !!state._pauseInfo?.entreCoups || (noelEnCours() && !!state._entreCoups),
      tid: TOURNAMENT_ID || null,
      savedAt: Date.now(),
    };
    // Tournoi → clé dédiée par partie (plusieurs parties en suspens possibles).
    // Entraînement → clé unique.
    const key = state.prepared ? preparedKey(state.prepared.id) : TRAINING_STORAGE_KEY;
    localStorage.setItem(key, JSON.stringify(snapshot));
    // Partie de TOURNOI : on sauvegarde AUSSI côté Supabase (reprise multi-appareils).
    // Fire-and-forget : le localStorage ci-dessus reste le filet fiable (l'écriture
    // réseau peut ne pas aboutir si l'appareil se verrouille juste après).
    if (state.prepared && window._sb && !isSuperAdminSession()) {
      const pid = +(localStorage.getItem("currentPlayerId") || 0);
      const cleSrv = preparedKey(state.prepared.id) + ":srv";
      const idPartie = state.prepared.id, tot = state.totalScore || 0, neg = state.sumNeg || 0;
      // Noël : un enregistrement par coup → l'un après l'autre, pour qu'un ancien n'écrase pas le dernier.
      if (pid && tournoiNoel) state._pauseSync = Promise.resolve(state._pauseSync).catch(() => {}).then(() =>
        window._sb.from("prepared_game_results").upsert(
          { prepared_game_id: idPartie, player_id: pid, paused: snapshot, total_score: tot, sum_neg: neg,
            total_time_seconds: snapshot.chronoElapsed || 0 }, { onConflict: "prepared_game_id,player_id" })
      ).then(({ error }) => { if (error) console.error("Enregistrement du coup KO:", error.message); else localStorage.setItem(cleSrv, "1"); })
        .catch(e => console.error("Enregistrement du coup KO:", e?.message || e));
      else if (pid) state._pauseSync = window._sb.from("prepared_game_results").upsert(
        // On renseigne aussi score/négatif/temps (au cas où ces colonnes seraient
        // NOT NULL) ; sans `details`, cette ligne reste HORS classement/stats.
        { prepared_game_id: state.prepared.id, player_id: pid, paused: snapshot,
          total_score: state.totalScore || 0, sum_neg: state.sumNeg || 0,
          total_time_seconds: snapshot.chronoElapsed || 0 },
        { onConflict: "prepared_game_id,player_id" }
      ).then(null, e => console.error("Sync pause serveur KO:", e?.message || e));
    }
  } catch (e) { console.error("Save training state failed:", e); }
}

function clearSavedTraining() {
  localStorage.removeItem(TRAINING_STORAGE_KEY);
}
// Efface la sauvegarde « à reprendre » d'une partie de tournoi (fin/arrêt de partie).
function clearSuspendedPrepared(id) {
  try { localStorage.removeItem(preparedKey(id)); localStorage.removeItem(preparedKey(id) + ":srv"); } catch {}
}

function restorePausedTraining() {
  const raw = localStorage.getItem(TRAINING_STORAGE_KEY);
  if (!raw) return false;
  try {
    const s = JSON.parse(raw);
    // Snapshot d'une partie de TOURNOI → pas ici (restauré par restorePausedPrepared
    // sur la page de la partie pré-tirée). On ne le supprime pas.
    if (s.isPrepared) return false;
    // Ne pas restaurer une partie appartenant à un autre joueur
    const currentPid = +(localStorage.getItem("currentPlayerId") || 0);
    if (s.playerId && currentPid && s.playerId !== currentPid) {
      localStorage.removeItem(TRAINING_STORAGE_KEY);
      return false;
    }
    state.bag = s.bag;
    state.board = s.board;
    state.rack = (s.rack || []).map(t => ({ letter: t.letter, used: false, id: nextTileId() }));
    state.moveNo = s.moveNo;
    state.totalScore = s.totalScore;
    state.sumNeg = s.sumNeg;
    state.spareJokers = s.spareJokers || 0;
    state.history = s.history || [];
    state.lastPlaced = s.lastPlaced || [];
    state.hiddenCells = new Set(s.hiddenCells || []);
    state.lastTopCells = s.lastTopCells || [];
    state.marathon = s.marathon || null;   // reprise du compteur Marathon
    paquesRestaure(s);
    state.bestAttempt = s.bestAttempt || null;
    Object.assign(state.settings, s.settings || {});
    state.chronoPenalty = s.chronoPenalty || 0;
    state.started = true;
    state.paused = true;
    state._pauseInfo = { elapsed: s.chronoElapsed || 0, moveTimeLeft: s.moveTimeLeft || 0 };
    state.chronoFinal = null;
    // UI
    $("#actionRowPreStart").hidden = true;
    $("#actionRowInGame").hidden = false;
    $("#btnPause").hidden = false;
    renderInfo();
    renderRack();
    renderBoard();
    renderGameTitle();
    updateMarathonHUD();   // ré-affiche le compteur si partie Marathon
    computeTop();
    // Modale de pause active dès l'arrivée
    $("#pauseModal").hidden = false;
    return true;
  } catch (e) {
    console.error("Restore failed:", e);
    clearSavedTraining();
    return false;
  }
}

// Récupère le snapshot de pause d'une partie : d'abord SUPABASE (reprise possible
// depuis un autre appareil), sinon le localStorage (filet de sécurité local).
// Vrai si le dernier loadPausedSnapshot a vu un résultat DÉJÀ terminé côté serveur
// (summary présent, pas de pause) → la partie ne doit pas être rejouée.
let _preparedFinishedOnServer = false;
async function loadPausedSnapshot(preparedId) {
  _preparedFinishedOnServer = false;
  const pid = +(localStorage.getItem("currentPlayerId") || 0);
  try {
    if (!window._sb) await loadSupabaseClient();
    if (window._sb && pid) {
      const { data, error: errPause } = await window._sb.from("prepared_game_results")
        .select("paused, summary").eq("prepared_game_id", preparedId).eq("player_id", pid).maybeSingle();
      if (data && data.paused) {
        // Noël : en fermant la fenêtre, l'écriture en base n'aboutit pas toujours ; l'instantané de cet
        // appareil est alors plus récent → on prend le dernier des deux.
        if (tournoiNoel) try {
          const l = JSON.parse(localStorage.getItem(preparedKey(preparedId)) || "null");
          if (l && l.isPrepared && String(l.preparedId) === String(preparedId) && l.playerId === pid
              && (l.savedAt || 0) > (data.paused.savedAt || 0)) return l;
        } catch {}
        return data.paused;
      }
      // Noël : ligne déjà enregistrée puis effacée en base (« Autoriser à rejouer ») → on repart de zéro.
      if (!data && !errPause && tournoiNoel && !isSuperAdminSession() && localStorage.getItem(preparedKey(preparedId) + ":srv")) {
        clearSuspendedPrepared(preparedId); return null;
      }
      if (data && data.summary) _preparedFinishedOnServer = true;
      // Partie DÉJÀ TERMINÉE (résultat enregistré, ex. finie sur un autre appareil) :
      // plus de reprise. On purge l'instantané périmé de CET appareil (localStorage)
      // pour ne plus proposer « Continuer ».
      if (data && data.summary) { try { localStorage.removeItem(preparedKey(preparedId)); } catch {} return null; }
      // Tournoi de la Mort : la progression est enregistrée à chaque coup. Aucune ligne en
      // base = partie jamais commencée, ou résultat effacé par l'admin (« Autoriser à
      // rejouer ») : l'instantané local périmé ne doit pas la clore à nouveau comme abandonnée.
      if (!data && !errPause && titresMort) { try { localStorage.removeItem(preparedKey(preparedId)); } catch {} return null; }
    }
  } catch (e) { console.warn("Lecture pause serveur KO:", e); }
  try { const raw = localStorage.getItem(preparedKey(preparedId)); if (raw) return JSON.parse(raw); } catch {}
  return null;
}

// Restaure une partie de TOURNOI mise en pause (rechargement / autre appli / autre
// appareil). Ne restaure que si le snapshot correspond à CETTE partie pré-tirée.
async function restorePausedPrepared(preparedId) {
  if (state.topsping) return false;   // TopSping : reprise gérée au chargement (tsCharge)
  const s = await loadPausedSnapshot(preparedId);
  if (!s) return false;
  if (bloqueMortMobile()) return true;   // tournoi de la Mort : pas de reprise sans clavier
  try {
    if (!s.isPrepared || String(s.preparedId) !== String(preparedId)) return false;
    const currentPid = +(localStorage.getItem("currentPlayerId") || 0);
    if (s.playerId && currentPid && s.playerId !== currentPid) return false;
    if (titresMort && !isSuperAdminSession() && !s.pauseMort) {
      // Tournoi de la Mort : la partie avait été quittée en cours de coup → abandonnée.
      // (Une pause prise entre deux coups, elle, se reprend normalement plus bas.)
      state.board = s.board; state.moveNo = s.moveNo; state.preparedIdx = s.preparedIdx || 0;
      state.totalScore = s.totalScore || 0; state.sumNeg = s.sumNeg || 0; state.history = s.history || [];
      state.hiddenCells = new Set(s.hiddenCells || []);
      state.started = true; state.paused = false; state.chronoFinal = null;
      state.chronoPenalty = s.chronoPenalty || 0;
      state.chronoStart = Date.now() - (s.chronoElapsed || 0) * 1000;
      state.topMove = null; state.pending = []; state.bestAttempt = null;
      $("#actionRowPreStart").hidden = true; $("#actionRowInGame").hidden = false;
      renderBoard(); renderGameTitle();
      abandonnePartieMort();
      return true;
    }
    hideFeedback();   // la partie est chargée : « Chargement de la partie… » n'a plus lieu d'être
    state.bag = s.bag;
    state.board = s.board;
    state.rack = (s.rack || []).map(t => ({ letter: t.letter, isBlank: !!t.isBlank, used: false, id: nextTileId() }));
    state.moveNo = s.moveNo;
    state.preparedIdx = s.preparedIdx || 0;
    // Pause prise JUSTE APRÈS le dernier coup (index déjà au bout) : la partie est
    // en réalité finie → on clôture proprement au lieu de présenter un coup fantôme.
    if (state.preparedIdx >= (state.prepared?.moves?.length || 0)) {
      state.started = true; state.paused = false;
      $("#actionRowPreStart").hidden = true; $("#actionRowInGame").hidden = false;
      endGame();
      return true;
    }
    state.totalScore = s.totalScore;
    state.sumNeg = s.sumNeg;
    state.spareJokers = s.spareJokers || 0;
    state.history = s.history || [];
    state.lastPlaced = s.lastPlaced || [];
    state.hiddenCells = new Set(s.hiddenCells || []);
    state.marathon = s.marathon || null;   // (prêt pour un futur Marathon en tournoi)
    paquesRestaure(s);
    state.bestAttempt = s.bestAttempt || null;
    state.chronoPenalty = s.chronoPenalty || 0;
    state.moveInvalidCount = s.moveInvalidCount || 0; state.moveMaxPlaced = s.moveMaxPlaced || 0;
    const coupRepris = state.prepared?.moves?.[state.preparedIdx];
    if (tournoiNoel && coupRepris) {   // pour la feuille de route (reliquat, tirage neuf)
      state.currentRackFresh = !!coupRepris.freshRack; state.currentKept = coupRepris.freshRack ? "" : (coupRepris.kept || "");
    }
    state._entreCoups = !!s.pauseMort;
    state.started = true;
    state.paused = true;
    state._pauseInfo = s.pauseMort
      ? { elapsed: s.chronoElapsed || 0, moveTimeLeft: 0, entreCoups: true }
      : { elapsed: s.chronoElapsed || 0, moveTimeLeft: s.moveTimeLeft || 0 };
    state.chronoFinal = null;
    $("#actionRowPreStart").hidden = true;
    $("#actionRowInGame").hidden = false;
    $("#btnPause").hidden = false;
    renderInfo(); renderRack(); renderBoard(); renderGameTitle();
    updateMarathonHUD();   // (no-op hors Marathon)
    // Noël : quitté en plein coup → coup perdu, joué comme un « Voir le top » à la reprise.
    state._coupPerdu = tournoiNoel && !s.pauseMort;
    if (state._coupPerdu) {
      const txt = document.querySelector("#pauseModal .content p");
      const tit = document.querySelector("#pauseModal .content h2"); if (tit) tit.textContent = "⚠️ Coup perdu";
      const go = $("#btnResume"); if (go) go.textContent = "👁 Voir le top et continuer";
      if (txt) txt.textContent = "Tu as quitté la partie en plein coup : c'est comme si tu avais cliqué sur « Voir le top ». Le top s'affiche, ton meilleur mot est compté et le temps maximum du coup est ajouté. La prochaine fois, appuie plutôt sur ⏸ Pause : tu ne perdras rien.";
    }
    if (s.pauseMort) majModalePauseMort();   // le coup suivant sera tiré à la reprise
    else if (!computeTop()) state._topPending = true;   // dico pas encore prêt → recalcul différé
    if (state.bestAttempt) restorePersistentFeedback();   // meilleur essai du coup repris
    $("#pauseModal").hidden = false;
    return true;
  } catch (e) {
    console.error("Restore prepared failed:", e);
    return false;
  }
}

function pauseGame({ showModal = true } = {}) {
  // TopSping : pause différée, prise à la fin du coup (écran de pause entre deux coups).
  if (state.topsping) {
    if (!state.started || state.chronoFinal != null) return;
    state.topsping.pauseDemandee = !state.topsping.pauseDemandee;
    $("#btnPause")?.classList.toggle("pause-demandee", state.topsping.pauseDemandee);
    flashFeedback("info", state.topsping.pauseDemandee ? "⏸ Pause demandée" : "Pause annulée",
      state.topsping.pauseDemandee ? "Elle commencera à la fin de ce coup." : "Le match continue sans pause.");
    return;
  }
  // Tournoi de la Mort : la pause est DIFFÉRÉE. Le clic la demande (un 2e clic l'annule) ;
  // elle commence à la fin du coup en cours (top trouvé, temps écoulé ou « Voir le top »),
  // avant le tirage suivant (cf. nextMove → pauseEntreCoups). Même chose dans le tournoi de Noël.
  if (pauseDifferee()) {
    if (!state.started || state.chronoFinal != null || state.isPuzzle) return;
    if (state.paused) { if (showModal) $("#pauseModal").hidden = false; return; }
    state.pauseDemandee = !state.pauseDemandee;
    state._pauseAuto = false;
    $("#btnPause")?.classList.toggle("pause-demandee", state.pauseDemandee);
    flashFeedback("info", state.pauseDemandee ? "⏸ Pause demandée" : "Pause annulée",
      state.pauseDemandee ? "Elle commencera à la fin de ce coup (top trouvé ou temps écoulé)." : "La partie continue sans pause.");
    if (state.pauseDemandee) explicationPauseMort();
    return;
  }
  // Pause autorisée en entraînement ET en tournoi (pas en puzzle). L'état est
  // persisté (saveTrainingState) → au rechargement / retour d'une autre appli,
  // on se retrouve au coup exact (restorePausedTraining / restorePausedPrepared).
  if (!state.started || state.chronoFinal != null || state.isPuzzle) return;
  if (state.paused) {
    if (showModal) $("#pauseModal").hidden = false;
    return;
  }
  invasion.pause();
  state.paused = true;
  state._pauseInfo = {
    elapsed: elapsedSeconds(),
    moveTimeLeft: state.moveTimeLeft,
    // Temps DÉJÀ écoulé sur le coup en cours : on le fige pour que la durée de la
    // pause (et la mise en veille de l'appareil) ne gonfle pas le temps du coup.
    moveElapsedMs: state.moveStart ? (performance.now() - state.moveStart) : 0,
  };
  if (chronoTimer) { clearInterval(chronoTimer); chronoTimer = null; }
  if (moveTimer)   { clearInterval(moveTimer);   moveTimer = null; }
  saveTrainingState();
  if (showModal) $("#pauseModal").hidden = false;
}
/** Tournoi de la Mort : la PREMIÈRE fois qu'un joueur appuie sur Pause (mémorisé sur
 *  l'appareil), une fenêtre explique que la pause attend la fin du coup. Le coup
 *  continue derrière : le chrono ne s'arrête pas pendant la lecture. */
function explicationPauseMort() {
  const CLE = tournoiNoel ? "topissimo:pause-noel-expliquee" : "topissimo:pause-mort-expliquee";
  const [fondC, texteC, bordC] = tournoiNoel ? ["#0f2a47", "#fff8e6", "#e8c35a"] : ["#1e1028", "#f3e9d2", "#e0661a"];
  try { if (localStorage.getItem(CLE)) return; localStorage.setItem(CLE, "1"); } catch { /* on l'affiche quand même */ }
  const fond = document.createElement("div");
  fond.style.cssText = "position:fixed;inset:0;z-index:5000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.6)";
  fond.innerHTML = `<div role="dialog" aria-modal="true" style="max-width:400px;background:${fondC};color:${texteC};border:2px solid ${bordC};border-radius:16px;padding:22px;text-align:center;font:500 1rem/1.5 Inter,sans-serif">
    <p style="font-size:2rem;margin:0 0 6px">⏸</p>
    <p style="margin:0 0 10px"><b>La pause commencera à la fin de ce coup</b>, quand tu auras trouvé le top ou quand le temps sera écoulé.</p>
    <p style="margin:0 0 16px;opacity:.85">D'ici là, le coup continue et le chrono tourne. Clique de nouveau sur Pause pour l'annuler.</p>
    <button type="button" style="padding:10px 18px;border-radius:8px;border:0;background:${tournoiNoel ? "#ffd23f" : "#e0661a"};color:#1a1020;font-weight:700;cursor:pointer">J'ai compris</button></div>`;
  const ferme = () => { fond.remove(); document.removeEventListener("keydown", clavier, true); };
  const clavier = e => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); ferme(); } };
  fond.querySelector("button").onclick = ferme;
  document.addEventListener("keydown", clavier, true);
  document.body.appendChild(fond);
  fond.querySelector("button").focus();
}

/** Tournoi de la Mort : pause demandée → elle commence ici, entre deux coups (aucun
 *  minuteur de coup en cours, prochain tirage pas encore affiché). La partie est
 *  sauvegardée : on peut quitter la page et la reprendre plus tard au coup suivant. */
function pauseEntreCoups() {
  state.pauseDemandee = false;
  $("#btnPause")?.classList.remove("pause-demandee");
  invasion.pause();
  state.paused = true;
  state._pauseInfo = { elapsed: elapsedSeconds(), moveTimeLeft: 0, moveElapsedMs: 0, entreCoups: true };
  if (chronoTimer) { clearInterval(chronoTimer); chronoTimer = null; }
  if (moveTimer)   { clearInterval(moveTimer);   moveTimer = null; }
  saveTrainingState();
  majModalePauseMort();
  $("#pauseModal").hidden = false;
}
/** Fenêtre de pause du tournoi de la Mort : on peut quitter, « Arrêter » = abandonner. */
function majModalePauseMort() {
  const p = document.querySelector("#pauseModal .content p");
  if (p) p.textContent = "Le chrono est arrêté. Tu peux quitter la page : la partie reprendra au coup suivant.";
  const stop = $("#btnStopFromPause");
  if (stop && titresMort) stop.textContent = "☠️ Abandonner la partie";
}

// Reprise « gardée » (clic sur ▶ Reprendre) : pour une partie de TOURNOI, on
// vérifie d'abord côté serveur qu'elle n'a pas été TERMINÉE sur un autre appareil.
// Si c'est le cas, reprendre écraserait le résultat → on renvoie vers l'accueil du
// tournoi au lieu de reprendre. (Le rafraîchissement étant bloqué en partie, c'est
// le seul moment où l'on peut détecter une fin survenue ailleurs.)
async function resumeGameGuarded() {
  if (state.prepared && !isSuperAdminSession()) {
    const pid = +(localStorage.getItem("currentPlayerId") || 0);
    try {
      if (!window._sb) await loadSupabaseClient();
      if (window._sb && pid) {
        const { data } = await window._sb.from("prepared_game_results")
          .select("summary, paused").eq("prepared_game_id", state.prepared.id).eq("player_id", pid).maybeSingle();
        if (data && data.summary && !data.paused) {
          try { clearSuspendedPrepared(state.prepared.id); } catch {}
          const tid = state._soloTid || TOURNAMENT_ID;
          const dest = tid ? `../index.html#tid=${tid}` : "../index.html#tab=prepared";
          // Message dans la modale de pause, puis retour au tournoi.
          const pc = document.querySelector("#pauseModal .content, #pauseModal .modal-content");
          if (pc) pc.innerHTML = `<h2 style="margin-top:0">🏁 Partie terminée sur un autre appareil</h2>`
            + `<p>Ton score a déjà été enregistré. Retour au tournoi…</p>`
            + `<button class="btn primary" onclick="location.href='${dest}'">← Retour au tournoi</button>`;
          $("#pauseModal").hidden = false;
          setTimeout(() => { location.href = dest; }, 1800);
          return;
        }
      }
    } catch (e) { console.warn("Vérif fin de partie (reprise) KO:", e); }
  }
  resumeGame();
}

function resumeGame() {
  if (!state.paused) { $("#pauseModal").hidden = true; return; }
  if (state._coupPerdu) {
    ensureTopReady();
    if (!state.topMove) { setTimeout(resumeGame, 150); return; }   // dictionnaire en cours de chargement : on reste en pause
  }
  invasion.reprise();
  state.paused = false;
  // Repartir le chrono à partir de l'élapsed acquis
  state.chronoStart = Date.now() - (state._pauseInfo.elapsed - state.chronoPenalty) * 1000;
  if (chronoTimer) clearInterval(chronoTimer);
  chronoTimer = setInterval(renderChrono, 1000);
  // Reprendre le minuteur de coup si actif
  if (state.settings.timePerMove > 0 && state._pauseInfo.moveTimeLeft > 0) {
    state.moveTimeLeft = state._pauseInfo.moveTimeLeft;
    // Recaler moveStart pour que le temps du coup exclue la durée de pause :
    // temps écoulé conservé, mais l'intervalle de pause est retiré. Si la pause
    // vient d'une restauration (pas de moveElapsedMs mémorisé), on le déduit du
    // temps restant (temps max − restant).
    const moveElapsedMs = state._pauseInfo.moveElapsedMs != null
      ? state._pauseInfo.moveElapsedMs
      : Math.max(0, (state.settings.timePerMove - state._pauseInfo.moveTimeLeft) * 1000);
    state.moveStart = performance.now() - moveElapsedMs;
    if (moveTimer) clearInterval(moveTimer);
    lanceTicTac();
  }
  const entreCoups = !!state._pauseInfo.entreCoups;
  state._pauseInfo = null;
  $("#pauseModal").hidden = true;
  clearSavedTraining();
  if (entreCoups) nextMove();   // tournoi de la Mort : la pause tombait entre deux coups
  if (state._coupPerdu) { 
    state._coupPerdu = false;
    const tit = document.querySelector("#pauseModal .content h2"); if (tit) tit.textContent = "⏸ Partie en pause";
    const go = $("#btnResume"); if (go) go.textContent = "▶ Reprendre";
    revealTop();
  }   // Noël : meilleur essai + temps maximum, puis coup suivant
}

// Anti-rechargement en TOURNOI : une partie pré-tirée en cours n'est pas
// sauvegardée (contrairement à l'entraînement) → un rafraîchissement la perdrait.
// On avertit donc avant de quitter/recharger tant qu'elle n'est pas terminée.
// (Pour faire une pause, utiliser le bouton Pause plutôt que recharger.)
// Bouton « ← Accueil / ← Tournoi » pendant une partie du tournoi de la Mort.
document.addEventListener("click", (e) => {
  const lien = e.target.closest("#btnHome");
  if (!lien || !partieMortEnCours()) return;
  e.preventDefault(); e.stopImmediatePropagation();   // avant le gestionnaire « pause + navigation »
  if (!confirm(MSG_QUITTER)) return;
  const cible = lien.href;
  abandonnePartieMort();
  setTimeout(() => { location.href = cible; }, 1500);   // le temps d'enregistrer le résultat
}, { capture: true });

window.addEventListener("beforeunload", (e) => {
  // Pas d'avertissement pour un solo (puzzle). Ni si la partie est déjà en PAUSE :
  // elle est sauvegardée « à reprendre » (on quitte sans rien perdre).
  // Tournoi de Noël : entre deux coups, tout est enregistré → pas d'avertissement (en plein coup, il est perdu).
  if (state.prepared && !(tournoiNoel && state._entreCoups) && state.started && state.chronoFinal == null && !state.isPuzzle && !state.live && !state.paused) {
    e.preventDefault();
    e.returnValue = "";   // déclenche la confirmation native du navigateur
    // Le texte de cette confirmation est imposé par le navigateur : si le joueur reste, on lui rappelle la règle.
    if (tournoiNoel) setTimeout(() => flashFeedback("info", "Quitter = « Voir le top ». Préfère ⏸ Pause !",
      "Quitter en plein coup revient à « Voir le top » : meilleur mot compté, temps maximum."), 300);
    return "";
  }
});

// ===== Auto-pause quand l'appareil se met en veille / l'app passe en arrière-plan =====
// Empêche le chrono de continuer à tourner (et donc la « triche » par attente), et
// sauvegarde la partie « à reprendre ». Au retour sur Topissimo, l'écran de pause
// (flouté) s'affiche ; si on a quitté l'app, la partie apparaît en « Continuer »
// dans le tournoi.
function autoPauseIfPlaying(showModal) {
  if (tournoiNoel) {   // Noël : on enregistre, et la pause se prend à la fin du coup si on n'est pas revenu
    if (!noelEnCours()) return;
    saveTrainingState();
    if (showModal && !state.pauseDemandee) {
      state.pauseDemandee = state._pauseAuto = true;
      $("#btnPause")?.classList.add("pause-demandee");
    }
    return;
  }
  if (titresMort || state.topsping) return;   // tournoi de la Mort, TopSping : seule la pause demandée (bouton) existe
  if (state.started && state.chronoFinal == null && !state.isPuzzle && !state.live && !state.paused && !review.active) {
    pauseGame({ showModal });
  }
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) autoPauseIfPlaying(true);
  else if (state._pauseAuto) {   // Noël : revenu avant la fin du coup → pas de pause
    state._pauseAuto = false;
    if (!state.paused) { state.pauseDemandee = false; $("#btnPause")?.classList.remove("pause-demandee"); }
  }
});
window.addEventListener("pagehide", () => autoPauseIfPlaying(false));

// Bloque les raccourcis de RAFRAÎCHISSEMENT (F5, Ctrl+R, Cmd+R) tant qu'une
// partie de TOURNOI est en cours : non sauvegardée, un refresh la relancerait
// au 1er coup. (Le beforeunload reste le filet pour le bouton recharger natif ;
// certains navigateurs réservent Cmd+R et l'ignoreront — best effort.)
window.addEventListener("keydown", (e) => {
  const inTournamentGame = state.prepared && state.started && state.chronoFinal == null && !review.active && !state.isPuzzle && !state.live;
  if (!inTournamentGame) return;
  const isReload = e.key === "F5" || ((e.ctrlKey || e.metaKey) && (e.key === "r" || e.key === "R"));
  if (isReload) {
    e.preventDefault();
    flashFeedback("info", "Rafraîchissement bloqué", "Impossible de recharger pendant une partie de tournoi (utilise Pause).");
  }
}, { capture: true });

// Restauration depuis le cache navigateur (bfcache, retour arrière) : le JS garde
// son ancien état (mauvaise partie / tirage périmé). On force un rechargement propre.
window.addEventListener("pageshow", (e) => {
  if (e.persisted) window.location.reload();
});

// Garde-fou contre le swipe de bord d'écran (geste « retour » sur mobile) qui
// ferait quitter la partie prématurément. On empile un état sentinelle : tant
// qu'une partie est en cours, tout « retour » (swipe inclus) est intercepté, on
// ré-empile et on demande confirmation avant de réellement quitter.
let _allowBack = false;
const _gameInProgress = () => state.started && state.chronoFinal == null && !review.active;
history.pushState({ topissimo: true }, "");
window.addEventListener("popstate", () => {
  if (_allowBack || !_gameInProgress()) return;   // on laisse passer
  if (titresMort && state.paused && state._pauseInfo?.entreCoups) { _allowBack = true; history.go(-2); return; }   // partie sauvegardée
  history.pushState({ topissimo: true }, "");      // annule le retour
  if (partieMortEnCours()) {
    if (!confirm(MSG_QUITTER)) return;
    abandonnePartieMort();
    _allowBack = true;
    setTimeout(() => history.go(-2), 1500);
    return;
  }
  if (confirm(state.topsping ? "Quitter TopSping ? Le coup en cours comptera comme raté (tu reprendras au coup suivant)."
    : tournoiNoel ? "Quitter en plein coup ? Ce sera comme « Voir le top » : ton meilleur mot est compté, avec le temps maximum du coup. Mieux vaut annuler et appuyer sur Pause : tu ne perdras rien."
    : "Quitter la partie en cours ? Elle ne sera pas enregistrée.")) {
    _allowBack = true;
    history.go(-2);
  }
});

function endGame() {
  if (state.topsping && state.prepared) { tsAbandon(); return; }   // TopSping : fin = abandon (ou fin du tournoi)
  // Marathon ENTRAÎNEMENT : si l'objectif n'est pas atteint et qu'il reste des
  // parties, on enchaîne la partie suivante (streak et chrono conservés) au lieu
  // de finir. En TOURNOI, l'enchaînement est déjà dans les coups concaténés
  // (frontières `newGame`), donc on ne passe pas par ici.
  if (!state.prepared && currentMode().marathon && state.marathon && !state.marathon.reached
      && state.marathon.gameIdx < MARATHON_GAMES) {
    marathonStartNextGame();
    return;
  }
  invasion.arrete();
  setTimeout(majBoutonReglages, 0);   // partie finie : ⚙️ de nouveau disponible (sauf tournoi public)
  console.log(`[endGame] ${BUILD_VERSION} — reconstruction plateau depuis ${state.history?.length || 0} coups d'historique`);
  stopChrono();
  stopMoveTimer();
  renderMoveTimer();   // plus de « Coup 127 — 240 s » une fois la partie finie
  document.body.classList.add("partie-finie");
  state.cursor = null;
  clearSavedTraining();
  hideFeedback();
  // GARANTIE D'AFFICHAGE DU DERNIER COUP : quel que soit le chemin qui a mené
  // ici (validation, timeout, abandon, fin de partition), on reconstruit l'état
  // final à partir des TOPS de l'historique — source de vérité (la feuille de
  // route les contient toujours) :
  //   • plateau   = tous les tops appliqués ;
  //   • surbrillance = cases du DERNIER top (préférence highlightTop) ;
  //   • rack      = reliquat du dernier coup (rack moins lettres consommées).
  // On annule le minuteur de surbrillance pour qu'elle persiste sur l'écran final.
  if (topWordTimer) { clearTimeout(topWordTimer); topWordTimer = null; }
  // EXCEPTION mode puzzle : l'historique ne contient QUE le coup du puzzle, alors
  // que le plateau (state.board) contient déjà tout le contexte des coups
  // précédents + le top posé. Reconstruire depuis l'historique effacerait ce
  // contexte → on saute la reconstruction (le plateau est déjà correct).
  // Direct FFSc : l'historique ne couvre que les coups joués depuis l'arrivée →
  // on garde la grille telle quelle (elle porte déjà tous les tops).
  if (!state.isPuzzle && !state.live && !currentMode().marathon && Array.isArray(state.history) && state.history.length) {
    const playedTops = state.history.filter(h => h?.top?.word);
    let board = grilleVide();
    let lastNewCells = [], lastAllCells = [], lastReliquat = null;
    for (let k = 0; k < playedTops.length; k++) {
      const top = playedTops[k].top;
      if (k === playedTops.length - 1) {
        // Dernier coup : repérer les cases nouvellement posées + le reliquat.
        const { word, row, col, dir, blanks = [] } = top;
        const dr = dir === "V" ? 1 : 0, dc = dir === "H" ? 1 : 0;
        const used = [];
        const casesEG = casesMot(top);
        for (let i = 0; i < word.length; i++) {
          const [r, c] = casesEG[i] || [row + i * dr, col + i * dc];
          lastAllCells.push({ row: r, col: c });
          if (!board[r][c]) {
            lastNewCells.push({ row: r, col: c });
            used.push(blanks.includes(i) ? "?" : word[i]);
          }
        }
        const rackArr = (playedTops[k].rack || "").split("");
        for (const u of used) {
          let idx = rackArr.indexOf(u);
          if (idx === -1) idx = rackArr.indexOf("?"); // joker ayant servi de lettre
          if (idx !== -1) rackArr.splice(idx, 1);
        }
        lastReliquat = rackArr;
      }
      board = applyMove(board, top);
    }
    state.board = board;
    state.lastPlaced = lastNewCells;
    state.lastTopCells = lastAllCells;
    if (lastReliquat) {
      state.rack = lastReliquat.map(L => ({ letter: L, used: false, id: nextTileId() }));
    }
    renderBoard();
    renderRack();
    renderBag();   // recalcul du sac avec le chevalet réduit au reliquat (évite le -1)
  }
  const time = fmtChrono(state.chronoFinal);
  if (currentMode().marathon && state.marathon) {
    const M = state.marathon;
    const hud = document.getElementById("marathonHud"); if (hud) hud.hidden = true;
    const tops = state.history.filter(h => h.status === "top").length;
    const title = document.getElementById("endModalTitle");
    if (M.reached) {
      if (title) title.textContent = "🏁 Marathon réussi !";
      $("#endSummary").innerHTML = `
        <div style="font-size:1.15em">🏆 <strong>${MARATHON_TARGET} tops consécutifs</strong> atteints !</div>
        <div>Temps pour y arriver : <strong>${fmtChrono(M.time42 || 0)}</strong></div>
        <div>Parties nécessaires : <strong>${M.gameIdx}/${MARATHON_GAMES}</strong> · tops trouvés : <strong>${tops}</strong></div>`;
    } else {
      if (title) title.textContent = "🏁 Marathon terminé";
      $("#endSummary").innerHTML = `
        <div style="font-size:1.15em">Record : <strong>${M.best}</strong> tops consécutifs <span style="opacity:.7">(objectif ${MARATHON_TARGET})</span></div>
        <div>Parties jouées : <strong>${M.gameIdx}/${MARATHON_GAMES}</strong> · tops trouvés : <strong>${tops}</strong></div>
        <div>Temps total : <strong>${time}</strong></div>`;
    }
  } else {
    const title = document.getElementById("endModalTitle");
    if (title) title.textContent = "🎉 Partie terminée";
  $("#endSummary").innerHTML = `
    <div>Score total : <strong>${state.totalScore}</strong> pts</div>
    <div>Négatif : <strong>${state.sumNeg}</strong></div>
    <div>Temps : <strong>${time}</strong>${state.chronoPenalty ? ` (dont ${state.chronoPenalty}s de pénalités)` : ""}</div>`;
  }
  // Rendre le bouton Revoir accessible (partie terminée)
  if (_btnReview) { _btnReview.hidden = false; _btnReview.disabled = false; _btnReview.classList.remove("active"); }
  updateTournamentNavButtons();
  // Solo (rejeu d'un coup) : pas de modale de fin (elle n'a pas de sens ici) ni de
  // sauvegarde. On révèle le top puis on ouvre directement « Revoir » pour montrer
  // toute la grille (contexte des coups précédents inclus) et les solutions.
  if (state.isPuzzle) { enterLocalReview(); return; }
  $("#endModal").hidden = false;
  // Direct FFSc : pas de résultat de tournoi du club à enregistrer.
  if (state.live) {
    liveStop(); renderLiveBar();
    for (const id of ["#endModalResults", "#endModalNextGame"]) { const b = $(id); if (b) b.hidden = true; }
    if (state.live.joinedAt > 1) $("#endSummary").insertAdjacentHTML("beforeend",
      `<div>Partie rejointe au coup ${state.live.joinedAt}</div>`);
    return;
  }
  // Partie terminée → plus rien « à reprendre ».
  if (state.prepared) clearSuspendedPrepared(state.prepared.id); else clearSavedTraining();
  // Si c'est une partie pré-tirée → sauvegarder le résultat
  if (state.prepared) state._finEnregistree = saveResultIfPrepared().catch(e => console.error("Sauvegarde KO:", e));
  // Si c'est un entraînement → sauvegarder l'historique perso
  else saveTrainingGame().catch(e => console.error("Sauvegarde entraînement KO:", e));
}

async function saveTrainingGame() {
  // Mode admin (superadmin) : parties non comptabilisées → on n'enregistre rien.
  if (isSuperAdminSession()) return;
  const pid = +(localStorage.getItem("currentPlayerId") || 0);
  if (!pid) return;
  if (!window._sb) await loadSupabaseClient();
  const totalTime = state.chronoFinal != null ? state.chronoFinal : elapsedSeconds();
  // Si la partie a été abandonnée, on marque le 1er coup avec abandonedGame:true
  // → permettra de filtrer la partie des "meilleurs temps" côté stats.
  let historyToSave = state.history;
  if (state.abandoned && historyToSave?.length) {
    historyToSave = [{ ...historyToSave[0], abandonedGame: true }, ...historyToSave.slice(1)];
  }
  const { error } = await window._sb.from("training_games").insert({
    player_id: pid,
    mode: state.settings.gameMode,
    with_joker: state.settings.withJoker,
    time_per_move: state.settings.timePerMove,
    total_score: state.totalScore,
    sum_neg: state.sumNeg,
    total_time_seconds: totalTime,
    history: historyToSave,
  });
  if (error) { console.error("Sauvegarde training_games:", error.message); return; }
  // Rétention 30 max par joueur
  const { data: ids } = await window._sb.from("training_games")
    .select("id").eq("player_id", pid)
    .order("created_at", { ascending: false }).range(30, 999);
  if (ids?.length) {
    await window._sb.from("training_games").delete().in("id", ids.map(x => x.id));
  }
}
window.closeEndModal = () => $("#endModal").hidden = true;

function exitLocalReview() {
  review.active = false;
  review.replayMode = false;
  document.body.classList.remove("in-review");
  review.game = null;
  review.result = null;
  review.historyByMove = {};
  $("#reviewPanel").hidden = true;
  document.querySelector(".info-bar")?.style.removeProperty("display");
  // Remettre le plateau dans l'état de fin de partie
  const moves = state.history || [];
  let board = grilleVide();
  for (const h of moves) board = applyMove(board, h.top);
  state.board = board;
  state.lastPlaced = [];
  state.lastTopCells = [];
  state.rack = [];
  renderBoard();
  renderRack();
  renderGameTitle();
  // Remettre le feedback de fin de partie
  showFeedback("success", "Partie terminée",
    `Score : <strong>${state.totalScore}</strong> · Négatif : <strong>${state.sumNeg}</strong>`);
  // Sync bouton
  if (_btnReview) { _btnReview.classList.remove("active"); }
}

// Mode review à partir de l'historique en mémoire (fin de partie entraînement OU pré-tirée)
window.enterLocalReview = function() {
  if (!state.history.length) { alert("Pas d'historique."); return; }
  // Construire un objet "game" équivalent à ce que renvoie Supabase
  const fakeGame = {
    id: 0,
    name: state.prepared ? state.prepared.name : "Entraînement",
    mode: state.settings.gameMode,
    with_joker: state.settings.withJoker,
    time_per_move: state.settings.timePerMove,
    moves: state.history
      .filter(h => h.top)
      .map(h => ({
        moveNo: h.moveNo,
        rack: h.rack,
        top: {
          word: h.top.word,
          row: h.top.row, col: h.top.col, dir: h.top.dir,
          blanks: h.top.blanks || [],
          score: h.top.score,
          words: h.top.words || [],
        },
      })),
  };
  const fakeResult = {
    total_score: state.totalScore,
    sum_neg: state.sumNeg,
    total_time_seconds: state.chronoFinal || elapsedSeconds(),
    details: state.history,
  };
  review.active = true;
  document.body.classList.add("in-review");
  $("#bagDisplay") && ($("#bagDisplay").hidden = true);   // pas de sac en review
  // Solo : conserver le contexte des coups précédents pour afficher toute la grille.
  review._puzzleBase = (state.isPuzzle || state.live) ? (state._puzzleBaseBoard || null) : null;
  review.game = fakeGame;
  review.result = fakeResult;
  review.historyByMove = {};
  for (const h of state.history) review.historyByMove[h.moveNo] = h;
  review.step = 1;
  review.replayMode = false;
  state.started = false;
  invasion.arrete();   // Invasion : plus d’araignées hors partie
  document.querySelector(".info-bar")?.style.setProperty("display", "none");
  $("#reviewPanel").hidden = false;
  // Activer le bouton Revoir
  if (_btnReview) { _btnReview.hidden = false; _btnReview.disabled = false; _btnReview.classList.add("active"); }
  // (layout déjà en 2 colonnes — rien à faire)
  renderGameTitle();
  showFeedback("success", `📺 Parcours de « ${fakeGame.name} »`,
    `Ton score : <strong>${fakeResult.total_score}</strong> · Négatif : <strong>${fakeResult.sum_neg}</strong> · Temps : <strong>${fmtChrono(fakeResult.total_time_seconds)}</strong>`);
  renderReviewStep();
};

// Détecte si la partie est jouée sur un appareil mobile/tactile (pour marquer
// le résultat d'un picto 📱 dans le classement). Critère : pointeur grossier
// (tactile) ou user-agent mobile.
function wasPlayedOnMobile() {
  try {
    return (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) ||
           (navigator.maxTouchPoints && navigator.maxTouchPoints > 1) ||
           /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
  } catch { return false; }
}

// Mini-résumé d'un résultat, stocké dans la colonne `summary` (jsonb) pour que les
// stats se calculent SANS relire le gros `details` (économie d'egress) :
//   mv = n° des coups joués · tp = n° des coups topés · ab = partie abandonnée.
// Tout le reste (nb coups, nb tops, série, solos, %) se déduit de mv/tp + sum_neg.
function buildResultSummary(history, abandoned) {
  const h = Array.isArray(history) ? history : [];
  const mv = h.map(m => m.moveNo).filter(n => n != null);
  const tp = h.filter(m => m.status === "top").map(m => m.moveNo).filter(n => n != null);
  return { v: 1, mv, tp, ab: !!abandoned };
}

async function saveResultIfPrepared() {
  if (state.topsping) { await tsAbandon(false); return; }   // TopSping : « Arrêter » = abandon du tournoi
  // Une sauvegarde de progression (« pause ») peut être encore en vol : on l'attend pour
  // que le résultat final ne soit pas écrasé par elle.
  try { await state._pauseSync; } catch {}
  // Mode admin (superadmin) : « test » d'une partie → on n'enregistre RIEN (pas
  // d'écrasement du vrai résultat de stof, pas de comptabilisation).
  if (isSuperAdminSession()) { console.log("[superadmin] test — résultat tournoi non enregistré"); return; }
  const pid = +(localStorage.getItem("currentPlayerId") || 0);
  if (!pid) { console.log("Pas de joueur sélectionné — résultat non sauvegardé"); return; }
  if (!window._sb) await loadSupabaseClient();
  const totalTime = state.chronoFinal != null ? state.chronoFinal : elapsedSeconds();

  // 1) Sauvegarder dans prepared_game_results (pour la fonction "Revoir")
  // On marque la partie comme abandonnée si applicable (filtré des stats meilleurs temps).
  let detailsToSave = state.history;
  if (state.abandoned && detailsToSave?.length) {
    detailsToSave = [{ ...detailsToSave[0], abandonedGame: true }, ...detailsToSave.slice(1)];
  }
  // Diagnostic : snapshot final du journal (résumé + événements anormaux).
  diagLog("game_saved", { totalScore: state.totalScore, sumNeg: state.sumNeg, totalTime });
  const anomalies = diag.events.filter(e =>
    ["SW_VERSION_MISMATCH", "RACK_DIVERGENCE", "ILLEGAL_DRAW_IN_PREPARED", "STORED_JOKER_MISSING"].includes(e.event));
  const diagnostics = {
    build: diag.build,
    swCache: diag.swCache,
    swScriptURL: diag.swScriptURL,
    ua: diag.ua,
    mode: diag.mode,
    withJoker: diag.withJoker,
    preparedId: diag.preparedId,
    hasAnomalies: anomalies.length > 0,
    anomalies,
    events: diag.events,
  };

  const summary = buildResultSummary(detailsToSave, state.abandoned);
  // Marathon : on stocke le résultat spécifique dans le résumé — temps pour
  // atteindre 42 (secondes, null si non atteint), meilleur streak, objectif atteint.
  if (currentMode().marathon && state.marathon) {
    summary.m = {
      t42: state.marathon.reached ? state.marathon.time42 : null,
      best: state.marathon.best || 0,
      reached: !!state.marathon.reached,
    };
  }
  const { error: e1 } = await window._sb.from("prepared_game_results").upsert({
    prepared_game_id: state.prepared.id,
    player_id: pid,
    total_score: state.totalScore,
    sum_neg: state.sumNeg,
    total_time_seconds: totalTime,
    details: detailsToSave,
    summary,
    paused: null,   // partie terminée → plus « à reprendre »
    played_on_mobile: wasPlayedOnMobile(),
    diagnostics,
  }, { onConflict: "prepared_game_id,player_id" });
  if (e1) { console.error("Erreur sauvegarde prepared_game_results:", e1.message); return; }

  if (PUBLIC_EVENT) {                      // tournoi public : pas de championnat du club
    window._sb.rpc("note_ip", { p_evenement: "partie" }).then(() => {}, () => {});
    return;
  }
  // 2) Mirroir dans games + results pour que ça remonte dans le classement championnat
  await syncPreparedToChampionship(pid, totalTime);
}

// Crée (si besoin) un games row pour la partie pré-tirée + insère/upsert le résultat du joueur
async function syncPreparedToChampionship(pid, totalTime) {
  const preparedId = state.prepared.id;
  // session_no = 1000+id pour ne pas entrer en collision avec les saisies manuelles
  const sessionNo = 1000 + preparedId;

  // Récupérer ou créer le games row
  let gameId;
  const { data: existing } = await window._sb.from("games").select("id")
    .eq("session_no", sessionNo).eq("game_no", 1).maybeSingle();
  if (existing) {
    gameId = existing.id;
  } else {
    // Charger les métadonnées de la partie pré-tirée (top, date)
    const { data: prep, error: pe } = await window._sb.from("prepared_games")
      .select("total_top_score, name, created_at").eq("id", preparedId).single();
    if (pe) { console.error("Lecture prepared_games:", pe.message); return; }
    const playedOn = (prep.created_at || new Date().toISOString()).slice(0, 10);
    const { data: created, error: ge } = await window._sb.from("games").insert({
      played_on: playedOn,
      session_no: sessionNo,
      game_no: 1,
      top_score: prep.total_top_score,
      notes: `Partie pré-tirée: ${prep.name}`,
    }).select("id").single();
    if (ge) { console.error("Création games:", ge.message); return; }
    gameId = created.id;
  }

  // Coups "ratés" = coups où on a abandonné ou laissé filer le temps
  const missed = state.history.filter(h => h.status === "giveup" || h.status === "timeout").length;

  const { error: re } = await window._sb.from("results").upsert({
    game_id: gameId,
    player_id: pid,
    score: state.totalScore,
    time_seconds: totalTime,
    missed_moves: missed,
  }, { onConflict: "game_id,player_id" });
  if (re) console.error("Sauvegarde results:", re.message);
}

// Affichage du tirage sur la feuille de route :
//   - reliquat présent      → "AGI+RTYU" (reliquat + lettres piochées)
//   - tirage complet neuf    → "–AEGRTUY"
//   - ancien format (sans flag) → tirage brut
function rackDisplay(h) {
  const rack = (h.rack || "").replace(/!/g, "🎲");   // Tirage complétif : le dé
  if (h.kept) {
    const rest = rack.split("");
    for (const ch of h.kept) { const i = rest.indexOf(ch); if (i >= 0) rest.splice(i, 1); }
    // Aucune lettre piochée (fin de partie, sac vide) → on affiche le rack tel quel.
    return rest.length ? `${h.kept}+${rest.join("")}` : rack;
  }
  if (h.freshRack) return "–" + rack;
  return rack;
}

window.openSheet = () => {
  const clickable = review.active;   // permettre le saut à un coup en mode review
  // En mode duplicate, le statut (top/abandon/temps) et le temps par coup n'ont
  // pas de sens (on attend toujours la fin du chrono) → colonnes masquées.
  const dup = playMode() === "duplicate";
  const rows = state.history.map((h, i) => {
    const time = h.timeMs ? (h.timeMs / 1000).toFixed(2) + "s" : "—";
    // Surbrillance des coups ratés : top non trouvé (négatif < 0) OU abandon / temps écoulé.
    const isMiss = (h.neg || 0) < 0 || h.status === "giveup" || h.status === "timeout";
    const rowClass = isMiss ? "sheet-miss" : "";
    const coord = pos => `<span style="font-size:.75em;color:#888;vertical-align:.1em">${pos}</span>`;
    let topCell, playedCell;
    if (h.subTop || h.dual) {
      // Top/sous-top : on affiche le top ET le sous-top (officiels), et en face le
      // top et le sous-top trouvés par le joueur.
      const d = h.dual || {};
      topCell = h.top ? `<strong>${wLink(h.top.word)}</strong> ${coord(h.top.pos)} ${h.top.score}` : "—";
      if (h.subTop) topCell += `<br><span class="muted">ss-top ${wLink(h.subTop.word)} ${coord(h.subTop.pos)} ${h.subTop.score}</span>`;
      const tw = d.topWord ? `<strong>${wLink(d.topWord)}</strong> ${d.topPts || 0}` : "<em>—</em>";
      playedCell = tw;
      if (h.subTop) playedCell += `<br><span class="muted">${d.subWord ? `${wLink(d.subWord)} ${d.subPts || 0}` : "—"}</span>`;
    } else {
      topCell = h.top
        ? `<strong>${wLink(h.top.word)}</strong> ${coord(h.top.pos)} ${h.top.score} pts`
        : "—";
      playedCell = h.played
        ? `<strong>${wLink(h.played)}</strong>${h.playedPos ? " " + coord(h.playedPos) : ""} ${h.playerScore} pts`
        : `<em>—</em>`;
    }
    const onclick = clickable ? `onclick="jumpToReviewMove(${h.moveNo})" style="cursor:pointer"` : "";
    return `<tr class="${rowClass}" ${onclick}>
      <td>${h.moveNo}</td>
      <td style="padding-right:26px"><code>${rackDisplay(h)}</code></td>
      <td style="padding-right:26px">${topCell}</td>
      <td>${playedCell}</td>
      <td style="text-align:center;padding:6px 4px" class="${h.neg < 0 ? 'neg' : ''}">${h.neg < 0 ? h.neg : ''}</td>
      ${dup ? "" : `<td style="text-align:right">${time}</td>`}
    </tr>`;
  }).join("");

  // Partie rouverte depuis le tournoi : le temps est celui du résultat enregistré.
  const tempsTotal = review.active && review.result?.total_time_seconds != null ? review.result.total_time_seconds : (state.chronoFinal ?? elapsedSeconds());
  $("#sheetBody").innerHTML = `
    <div style="margin-bottom:10px;font-size:.9rem;color:#5a6a73">
      Score : <strong>${state.totalScore}</strong> · Négatif : <strong>${state.sumNeg}</strong>
      · Temps total : <strong>${fmtChrono(tempsTotal)}</strong>
    </div>
    <div class="sheet-scroll" style="overflow:auto">
    <table style="width:100%;border-collapse:collapse;font-size:.9rem;white-space:nowrap">
      <thead><tr style="background:var(--petrol);color:#fff;position:sticky;top:0">
        <th style="padding:6px 8px;text-align:left">#</th>
        <th style="padding:6px 26px 6px 8px;text-align:left">Tirage</th>
        <th style="padding:6px 26px 6px 8px;text-align:left">Top</th>
        <th style="padding:6px 8px;text-align:left">Joué</th>
        <th style="padding:6px 4px;text-align:center">Négatif</th>
        ${dup ? "" : `<th style="padding:6px 8px;text-align:right">Temps</th>`}
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    </div>`;
  $("#sheet").hidden = false;
};
window.closeSheet = () => {
  closeSheetDict();
  $("#sheet").hidden = true;
};

window.jumpToReviewMove = (moveNo) => {
  if (!review.active || !review.game) return;
  // Trouver l'index du coup dans review.game.moves (moveNo peut ne pas correspondre à idx+1
  // si certains coups manquent — sécurité par recherche)
  let idx = review.game.moves.findIndex(m => m.moveNo === moveNo);
  if (idx < 0) idx = moveNo - 1;
  review.step = Math.max(1, Math.min(review.game.moves.length, idx + 1));
  closeSheet();
  renderReviewStep();
};

document.addEventListener("keydown", handleKey);

// --- Raccourcis supplémentaires ---

// Touche F8 : Pause / Reprendre. (Auparavant Shift seul, mais ça créait un conflit
// avec les touches 1 et 2 quand on maintenait Maj → abandonné.)
document.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT" || e.target.tagName === "TEXTAREA") return;
  if (e.key === "F8") {
    e.preventDefault();
    // Partie démarrée non terminée (entraînement ou tournoi, pas puzzle)
    if (state.started && !state.isPuzzle && state.chronoFinal == null) {
      if (state.paused) resumeGameGuarded(); else pauseGame();
    }
  }
});

// Ctrl+N (ou Cmd+N) : nouvelle partie (avec confirmation)
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === "n" || e.key === "N")) {
    e.preventDefault();
    if (confirm("Démarrer une nouvelle partie ? La partie en cours sera perdue.")) {
      restartGame();
    }
  }
});

// Ctrl+F (ou Cmd+F) : ouvrir la feuille de route
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === "f" || e.key === "F")) {
    e.preventDefault();
    const btn = document.getElementById("btnSheet");
    if (btn) btn.click();
  }
});

// Ctrl+P (ou Cmd+P) : partager la capture
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === "p" || e.key === "P")) {
    e.preventDefault();
    const btn = document.getElementById("btnShare");
    if (btn && !tournoiNoel) btn.click();   // tournoi de Noël : pas de partage
  }
});
$$(".annot-btn[data-tool]").forEach(b => {
  b.onclick = () => setAnnotTool(b.dataset.tool || "");
});
$("#btnStart").onclick = async () => { if (cadeauEmballe()) await ouvreCadeau(); startGame(); };
$("#btnGiveUp").onclick = revealTop;
$("#btnPause").onclick = pauseGame;
// Grille cube sur téléphone : Pause en haut à droite (affichage et état : game-mobile.css, d'après #btnPause)
$("#btnPauseDirecte").onclick = e => { e.currentTarget.blur(); pauseGame(); };
$("#btnResume").onclick = resumeGameGuarded;
// « Arrêter la partie » depuis la pause : même effet que dans les paramètres
// (stoppe net sans révéler les coups, revient à l'écran pré-démarrage), en
// levant d'abord l'état de pause et sa sauvegarde.
const _btnStopFromPause = $("#btnStopFromPause");
if (_btnStopFromPause) _btnStopFromPause.onclick = () => {
  if (!(titresMort && state.paused && state._pauseInfo?.entreCoups)) return stopGameFromSettings();
  if (!confirm(MSG_QUITTER)) return;
  // Abandon depuis la pause : chrono recalé sur le temps figé, pas de coup en cours.
  state.chronoStart = Date.now() - (state._pauseInfo.elapsed - state.chronoPenalty) * 1000;
  state.paused = false; state._pauseInfo = null; state.topMove = null; state.pending = [];
  $("#pauseModal").hidden = true;
  abandonnePartieMort();
};
// Quitter une partie en cours via un bouton de navigation (Accueil / Tournoi) :
// on MET EN PAUSE (sauvegarde « à reprendre »), puis on navigue. Pour un solo
// (puzzle) rien à sauvegarder → navigation directe.
async function pauseAndNavigate(url) {
  const inGame = state.started && state.chronoFinal == null && !state.isPuzzle && !review.active;
  if (inGame && !state.paused) {
    pauseGame({ showModal: false });       // fige + sauvegarde (localStorage + serveur)
    try { await state._pauseSync; } catch {}  // laisser l'écriture serveur aboutir
  }
  window.location.href = url;
}

// Intercepte le lien « ← Accueil » du header : pause + navigation.
const headerAccueilLink = document.querySelector('.title-row a[href="../index.html"], header a[href="../index.html"]');
if (headerAccueilLink) {
  headerAccueilLink.addEventListener("click", (e) => {
    if (state.started && state.chronoFinal == null && !state.isPuzzle && !state.paused) {
      e.preventDefault();
      pauseAndNavigate(headerAccueilLink.href);
    }
  }, { capture: true });
}

// ── Navigation tournoi ──────────────────────────────────────────────────────
// Fenêtre de fin du tournoi de Noël : on attend que le résultat soit enregistré (8 s au plus)
// avant de quitter la page, sinon le joueur pourrait manquer au classement.
window.accueilTournoiNoel = async function(bouton) {
  if (bouton.disabled) return;
  bouton.disabled = true; bouton.textContent = "⏳ Enregistrement…";
  await Promise.race([Promise.resolve(state._finEnregistree).catch(() => {}), new Promise(r => setTimeout(r, 8000))]);
  location.href = "../noel/#classement";
};
window.goBackToTournament = function() {
  if (state.live) { location.href = "../index.html#tab=direct"; return; }   // direct FFSc
  if (tournoiNoel) { location.href = "../noel/#classement"; return; }   // tournoi de Noël : sa page (résultat, classement)
  const tid = state._soloTid || TOURNAMENT_ID;
  pauseAndNavigate(tid ? `../index.html#tid=${tid}` : "../index.html#tab=prepared");
};

// Bouton « ☰ Raccourcis » (mobile) : afficher/cacher les pictos d'action.
const _btnShortcuts = $("#btnShortcuts");
if (_btnShortcuts) {
  _btnShortcuts.onclick = () => {
    const open = document.body.classList.toggle("pictos-open");
    _btnShortcuts.classList.toggle("active", open);
  };
}

const _btnBackToTournament = $("#btnBackToTournament");
if (_btnBackToTournament) {
  // Retour au tournoi : met la partie en pause (« à reprendre ») puis navigue.
  _btnBackToTournament.onclick = () => goBackToTournament();
}

// « Partie suivante » : entre DIRECTEMENT dans la partie suivante du tournoi
// (à son départ), sans repasser par le menu de sélection. Grisé s'il n'y en a plus.
window.goToNextGame = function() {
  if (!state._nextGameId) return;
  const tid = TOURNAMENT_ID ? `&tid=${encodeURIComponent(TOURNAMENT_ID)}` : "";
  window.location.href = `game.html?prepared=${encodeURIComponent(state._nextGameId)}${tid}`;
};

// Détermine l'id de la partie suivante du tournoi (ordre naturel du nom, comme la
// liste de l'accueil : « Partie 2 » < « Partie 10 »). On saute les parties DÉJÀ
// JOUÉES par le joueur courant : « Partie suivante » mène toujours à une partie
// non encore jouée. null s'il n'en reste plus.
async function loadTournamentSiblings() {
  state._nextGameId = null;
  if (!TOURNAMENT_ID || !state.prepared) { updateTournamentNavButtons(); return; }
  try {
    if (!window._sb) await loadSupabaseClient();
    const { data } = await window._sb.from("prepared_games")
      .select("id,name,created_at").eq("tournament_id", TOURNAMENT_ID);
    const games = (data || []).slice().sort((a, b) => {
      const cmp = (a.name || "").localeCompare(b.name || "", "fr", { numeric: true, sensitivity: "base" });
      return cmp !== 0 ? cmp : (a.created_at || "").localeCompare(b.created_at || "");
    });
    // Parties déjà jouées par le joueur courant (résultat présent ET détail
    // coup par coup non vide → vraiment jouée, pas un import sans partie réelle).
    const played = new Set();
    const pid = +(localStorage.getItem("currentPlayerId") || 0);
    if (pid && games.length) {
      const { data: results } = await window._sb.from("prepared_game_results")
        .select("prepared_game_id,details")
        .eq("player_id", pid)
        .in("prepared_game_id", games.map(g => g.id));
      (results || []).forEach(r => {
        if (Array.isArray(r.details) && r.details.length > 0) played.add(String(r.prepared_game_id));
      });
    }
    const i = games.findIndex(g => String(g.id) === String(state.prepared.id));
    // Première partie NON JOUÉE strictement après la partie courante.
    for (let k = i + 1; k < games.length; k++) {
      if (!played.has(String(games[k].id))) { state._nextGameId = games[k].id; break; }
    }
  } catch (e) { /* non bloquant : bouton restera grisé */ }
  updateTournamentNavButtons();
}

const _btnNextGame = $("#btnNextGame");
if (_btnNextGame) {
  _btnNextGame.onclick = () => goToNextGame();
}

// Met à jour la visibilité des boutons Accueil / Tournoi / Nouvelle partie / Partie suivante
// La classe CSS body.mode-tournament pilote #btnNextGame et #btnRestart via game.css.
function updateTournamentNavButtons() {
  const isTournament = !!state.prepared && !state.isPuzzle;
  const gameOver = state.chronoFinal != null;
  // Classe CSS — source de vérité unique pour les deux boutons principaux
  document.body.classList.toggle("mode-tournament", isTournament);
  // Accueil / ← Tournoi : on affiche « ← Tournoi » pour une partie de tournoi
  // ET pour un solo rattaché à un tournoi (state._soloTid).
  const backToTournament = isTournament || (state.isPuzzle && !!state._soloTid);
  const btnHome = $("#btnHome");
  if (btnHome) btnHome.hidden = backToTournament;
  if (_btnBackToTournament) _btnBackToTournament.hidden = !backToTournament;
  // Partie suivante : active seulement quand la partie est terminée ET qu'une
  // partie suivante existe dans le tournoi (sinon grisée).
  const hasNext = !!state._nextGameId;
  if (_btnNextGame) _btnNextGame.disabled = !gameOver || !hasNext;
  // Modale de fin
  const endModalRestart = $("#endModalRestart");
  const endModalNextGame = $("#endModalNextGame");
  if (endModalRestart) endModalRestart.hidden = isTournament;
  if (endModalNextGame) { endModalNextGame.hidden = !isTournament || tournoiNoel; endModalNextGame.disabled = !hasNext; }
  if (_btnNextGame && tournoiNoel) _btnNextGame.hidden = true;   // tournoi de Noël : une seule partie
  const endModalResults = $("#endModalResults");
  if ($("#endModalAccueil")) $("#endModalAccueil").hidden = !(isTournament && tournoiNoel);
  if (endModalResults) endModalResults.hidden = !isTournament;   // classement : tournoi uniquement
}

// Modale « Résultats » de la partie de tournoi en cours (classement des joueurs
// ayant déjà joué cette partie). Autonome (le classement de l'accueil est sur une
// autre page).
window.showTournamentResults = async function() {
  if (!PREPARED_ID) return;
  if (!window._sb) await loadSupabaseClient();
  let modal = document.getElementById("resultsModal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "resultsModal";
    modal.className = "modal";
    modal.innerHTML = `<div class="backdrop" onclick="document.getElementById('resultsModal').hidden=true"></div>
      <div class="content" style="max-width:460px">
        <button class="close" onclick="document.getElementById('resultsModal').hidden=true">×</button>
        <h2 style="margin-top:0;font-size:1.15rem">🥇 Classement de la partie</h2>
        <div id="resultsModalBody"></div>
      </div>`;
    document.body.appendChild(modal);
  }
  const body = modal.querySelector("#resultsModalBody");
  body.innerHTML = `<p class="muted">Chargement…</p>`;
  modal.hidden = false;
  const { data: rowsRaw } = await resultatsPartie(PREPARED_ID, "player_id, sum_neg, total_time_seconds, played_on_mobile, summary, players(name)");
  // On exclut l'admin ET les parties NON TERMINÉES (en pause) : une fiche de pause
  // porte un score/temps partiel mais aucun coup dans summary.mv → pas un résultat.
  const rows = (rowsRaw || []).filter(r =>
    (r.players?.name || "").toLowerCase() !== "admin"
    && (r.summary?.mv?.length || 0) > 0);
  if (!rows.length) { body.innerHTML = `<p class="muted">Personne d'autre n'a encore joué cette partie.</p>`; return; }
  rows.sort((a, b) => (b.sum_neg || 0) - (a.sum_neg || 0) || (a.total_time_seconds || 0) - (b.total_time_seconds || 0));
  const fmtT = (s) => !s ? "—" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  const medal = (i) => i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `${i + 1}.`;
  const me = +(localStorage.getItem("currentPlayerId") || 0);
  body.innerHTML = `<div style="overflow:auto"><table style="width:100%;border-collapse:collapse;font-size:.9rem">
    <thead><tr style="background:var(--petrol);color:#fff">
      <th style="padding:5px 8px;text-align:left">#</th><th style="padding:5px 8px;text-align:left">Joueur</th>
      <th style="padding:5px 8px;text-align:right">Négatif</th><th style="padding:5px 8px;text-align:right">Temps</th><th></th>
    </tr></thead><tbody>${rows.map((r, i) => {
      const mob = r.played_on_mobile ? `<span title="Jouée sur mobile" style="font-size:.85em">📱</span> ` : "";
      const nm = (r.players?.name || "#" + r.player_id);
      return `<tr${r.player_id === me ? ' style="background:#fff3cd"' : ''}>
        <td style="padding:5px 8px">${medal(i)}</td>
        <td style="padding:5px 8px">${escapeHtmlS(nm)}</td>
        <td style="padding:5px 8px;text-align:right">${r.sum_neg ?? 0}</td>
        <td style="padding:5px 8px;text-align:right;white-space:nowrap">${mob}${fmtT(r.total_time_seconds)}</td>
        <td style="padding:5px 4px;text-align:right"><button class="btn ghost small" title="Feuille de route" onclick="showPlayerSheetGame(${r.player_id}, '${escapeHtmlS(nm).replace(/'/g, "\\'")}')">📋</button></td>
      </tr>`;
    }).join("")}</tbody></table></div>`;
};

// Feuille de route d'un joueur pour LA partie en cours (depuis la modale Résultats).
window.showPlayerSheetGame = async function(pid, name) {
  if (!PREPARED_ID) return;
  if (!window._sb) await loadSupabaseClient();
  let modal = document.getElementById("playerSheetGameModal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "playerSheetGameModal";
    modal.className = "modal";
    modal.innerHTML = `<div class="backdrop" onclick="document.getElementById('playerSheetGameModal').hidden=true"></div>
      <div class="content" style="max-width:640px">
        <button class="close" onclick="document.getElementById('playerSheetGameModal').hidden=true">×</button>
        <h2 id="psgTitle" style="margin-top:0;font-size:1.1rem"></h2>
        <div id="psgBody"></div>
      </div>`;
    document.body.appendChild(modal);
  }
  modal.querySelector("#psgTitle").textContent = `📋 Feuille de route — ${name}`;
  const b = modal.querySelector("#psgBody");
  b.innerHTML = `<p class="muted">Chargement…</p>`;
  modal.hidden = false;
  const data = PUBLIC_EVENT
    ? ((await resultatsPartie(PREPARED_ID)).data || []).find(r => +r.player_id === +pid)
    : (await window._sb.from("prepared_game_results")
        .select("details").eq("prepared_game_id", PREPARED_ID).eq("player_id", pid).maybeSingle()).data;
  const details = Array.isArray(data?.details) ? data.details : [];
  if (!details.length) { b.innerHTML = `<p class="muted">Aucune feuille de route.</p>`; return; }
  const coord = pos => pos ? `<span style="font-size:.75em;color:#888">${pos}</span>` : "";
  const t = ms => ms ? (ms / 1000).toFixed(1) + "s" : "—";
  const rowsHtml = details.map(h => {
    const top = h.top ? `<strong>${wLink(h.top.word)}</strong> ${coord(h.top.pos)} ${h.top.score}` : "—";
    const played = h.played ? `<strong>${wLink(h.played)}</strong> ${coord(h.playedPos)} ${h.playerScore}` : "<em>—</em>";
    const miss = (h.neg || 0) < 0;
    return `<tr${miss ? ' style="background:#fff4d6"' : ''}>
      <td style="padding:4px 6px">${h.moveNo}</td>
      <td style="padding:4px 6px"><code>${escapeHtmlS(h.rack || "")}</code></td>
      <td style="padding:4px 6px">${top}</td>
      <td style="padding:4px 6px">${played}</td>
      <td style="padding:4px 6px;text-align:center">${miss ? h.neg : ""}</td>
      <td style="padding:4px 6px;text-align:right">${t(h.timeMs)}</td></tr>`;
  }).join("");
  b.innerHTML = `<div style="max-height:65vh;overflow:auto"><table style="width:100%;border-collapse:collapse;font-size:.88rem;white-space:nowrap">
    <thead><tr style="background:var(--petrol);color:#fff;position:sticky;top:0">
      <th style="padding:5px 6px;text-align:left">#</th><th style="padding:5px 6px;text-align:left">Tirage</th>
      <th style="padding:5px 6px;text-align:left">Top</th><th style="padding:5px 6px;text-align:left">Joué</th>
      <th style="padding:5px 6px;text-align:center">Négatif</th><th style="padding:5px 6px;text-align:right">Temps</th>
    </tr></thead><tbody>${rowsHtml}</tbody></table></div>`;
};
$("#btnRestart").onclick = () => {
  if (confirm("Démarrer une nouvelle partie ? La partie en cours sera perdue.")) restartGame();
};
// Backspace tactile (équivalent de la touche clavier Backspace)
const _btnBack = $("#btnBackspace");
if (_btnBack) _btnBack.onclick = () => { if (state.started) backspace(); };
// Validation tactile (équivalent de Entrée). Sert aussi de "Démarrer" avant
// le début de la partie : si la partie n'a pas commencé, lance startGame().
const _btnVal = $("#btnValidate");
if (_btnVal) _btnVal.onclick = () => {
  if (!state.started) startGame();
  else validate();
};
// Annulation tactile (bouton ✕ rouge, mobile) :
//  • 1 appui  → renvoie les tuiles en cours au chevalet ;
//  • 2 appuis (double-tap ≤ 350 ms) → range le chevalet dans l'ordre alpha.
// Sur mobile, le clic sur la grille ne renvoie plus les lettres (évite les
// annulations accidentelles) → ce bouton est le moyen d'annuler / ranger.
let _cancelLastTap = 0;
// Petits boutons à côté du tirage (tournoi de Noël) : mélanger / ordre alphabétique
for (const [id, action] of [["#btnMelange", shuffleRack], ["#btnAlpha", restoreRackSort]]) {
  const b = $(id);
  if (b) b.onclick = () => { b.blur(); if (state.started && !state.paused) rangeTirage(action); };   // blur : Entrée reste au jeu
}
const _btnCancel = $("#btnCancel");
if (_btnCancel) _btnCancel.onclick = () => {
  if (!state.started) return;
  // Toujours : renvoyer les tuiles en cours (s'il y en a).
  if (state.pending.length) {
    clearPending();
    renderRack();
    renderBoard();
  }
  // Double-tap → tri alpha du chevalet.
  const now = performance.now();
  if (now - _cancelLastTap < 350) {
    _cancelLastTap = 0;
    restoreRackSort();
  } else {
    _cancelLastTap = now;
  }
};
$("#btnAbandon").onclick = () => {
  if (!state.started || state.chronoFinal != null) return;
  if (state.topsping) { tsAbandon(); return; }
  if (!confirm("Abandonner la partie ? Les coups restants seront révélés automatiquement.")) return;
  abandonRest();
};

// Défile les coups restants en révélant le top à chaque fois (sans pénalité de temps)
function abandonRest() {
  if (state.chronoFinal != null) return;
  if (state.pauseDemandee) { state.pauseDemandee = false; $("#btnPause")?.classList.remove("pause-demandee"); }
  if (state._coupClos) {   // clic juste après un top révélé : on passe d'abord au tirage suivant
    nextMove();
    if (state._coupClos) return;   // partie finie
  }
  if (!state.topMove) return;
  // Marquer la partie comme abandonnée (filtrée des stats "meilleur temps")
  state.abandoned = true;
  let playerScore = 0, playedWord = null;
  if (state.pending.length) {
    const m = buildMoveFromPending();
    if (m) {
      const r = scoreMove(state.board, m, state.dict, { bonuses: currentMode().bonuses, jokerPays: currentMode().jokerPays, layout: state.boardLayout });
      if (!r.errors.length) { playerScore = r.score; playedWord = m.word; }
    }
  }
  if (state.bestAttempt && state.bestAttempt.score > playerScore) {
    playerScore = state.bestAttempt.score;
    playedWord = state.bestAttempt.word;
  }
  recordMove({ status: "giveup", playerScore, playedWord });
  placeTopAndAdvance(playerScore);
  nextMove();   // peut déclencher endGame()
  if (state.chronoFinal == null) setTimeout(abandonRest, 80);
}

initGame();

// ============================================================
//  Mise à jour du service worker (anti « code panaché »)
//  Si un nouveau SW prend le contrôle pendant qu'on est sur la page de jeu,
//  l'app tourne avec l'ancien code en mémoire alors que le SW sert les
//  nouveaux fichiers → état incohérent (plateau faux, etc.). On recharge :
//   - immédiatement si AUCUNE partie n'est en cours (sûr) ;
//   - sinon on affiche un bandeau cliquable (pour ne pas faire perdre de coups).
// ============================================================
if ("serviceWorker" in navigator) {
  let swRefreshing = false;
  const doReload = () => { if (!swRefreshing) { swRefreshing = true; location.reload(); } };
  function showUpdateBanner() {
    if (document.getElementById("swUpdateBanner")) return;
    const b = document.createElement("button");
    b.id = "swUpdateBanner";
    b.textContent = "⟳ Nouvelle version disponible — recharger";
    b.setAttribute("style",
      "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:9999;" +
      "padding:10px 16px;border:none;border-radius:8px;background:var(--yellow,#ffdd00);" +
      "color:var(--petrol-dark,#002e44);font-weight:700;font-size:.9rem;cursor:pointer;" +
      "box-shadow:0 4px 16px rgba(0,0,0,.25)");
    b.onclick = doReload;
    document.body.appendChild(b);
  }
  const inGame = () => state.started && state.chronoFinal == null && !review.active;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (inGame()) showUpdateBanner(); else doReload();
  });
  navigator.serviceWorker.getRegistration?.().then(reg => {
    if (!reg) return;
    reg.update();
    setInterval(() => reg.update(), 5 * 60 * 1000);
    if (reg.waiting) reg.waiting.postMessage({ type: "SKIP_WAITING" });
    reg.addEventListener("updatefound", () => {
      const sw = reg.installing;
      if (sw) sw.addEventListener("statechange", () => {
        if (sw.state === "installed" && navigator.serviceWorker.controller) {
          if (inGame()) showUpdateBanner(); else sw.postMessage({ type: "SKIP_WAITING" });
        }
      });
    });
  }).catch(() => {});
}

// ============================================================
//  Présence temps réel : signaler « en jeu » à l'admin (même canal "online"
//  que la page d'accueil) pour qu'il sache qui joue avant de déployer.
// ============================================================
(function joinGamePresence() {
  const pid = +(localStorage.getItem("currentPlayerId") || 0);
  if (!pid) return;
  (async () => {
    try {
      if (!window._sb) await loadSupabaseClient();
      const ch = window._sb.channel("online", { config: { presence: { key: String(pid) } } });
      ch.subscribe(async (status) => {
        if (status === "SUBSCRIBED") await ch.track({ id: pid, context: "jeu", at: Date.now() });
      });
    } catch (e) { /* silencieux */ }
  })();
})();

// Note : l'ancien garde-fou « ensureLatestVersion » (basé sur la constante figée
// GAME_VERSION) a été retiré — il provoquait un rechargement parasite à chaque
// nouvelle version. La détection de version et l'auto-réparation sont désormais
// gérées proprement par captureSwVersion()/registerSwUpdates() (BUILD_VERSION).

