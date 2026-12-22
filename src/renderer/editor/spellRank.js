// Orders spelling suggestions from the most to the least likely. Hunspell's own order mixes accents, missing
// letters and split words; here every candidate gets a cost (lower = better) that reflects how people actually
// mistype: missing accent / apostrophe < doubled letter < swapped letters < neighbour key < anything else, and
// very common words win ties.

const COMMON = {
  fr: `le la les un une des de du et est être avoir a à au aux ce ça cela cet cette ces c'est qui que quoi dont où
    je tu il elle on nous vous ils elles me te se lui leur leurs mon ma mes ton ta tes son sa ses notre nos votre vos
    j'ai j'aime j'aimerais j'étais j'avais n'est n'ai s'il d'un d'une l'on qu'il qu'elle qu'on aujourd'hui
    ne pas plus moins très trop bien mal mieux aussi alors après avant avec sans sous sur dans par pour en y entre vers chez
    mais ou donc or ni car si comme quand comment pourquoi parce sur puis ensuite enfin déjà encore toujours jamais souvent
    fait faire fais dit dire dis va vais aller peut peux pouvoir veut veux vouloir doit dois devoir sais sait savoir voir vois vu
    mettre met mis prendre prend pris venir vient trouver donner parler demander passer regarder aimer croire falloir faut
    ont sont était étaient sera serait été suis es sommes êtes avons avez avait avaient aura aurait eu
    tout tous toute toutes autre autres même mêmes quelque quelques chaque plusieurs beaucoup peu rien personne quelqu'un
    temps jour jours an ans année années homme femme enfant monde vie main chose choses fois moment heure maison travail
    bon bonne bonjour merci salut oui non grand grande petit petite nouveau nouvelle premier première dernier dernière
    français française anglais langue langage mot mots phrase texte document fichier page ligne titre exemple question réponse
    problème problèmes solution important intéressant différent possible nécessaire évidemment vraiment peut-être
    icône icônes application ordinateur bouton couleur système paramètre paramètres développer développement appartement
    orthographe malgré voilà voici cependant pendant depuis jusqu'à parmi grâce événement élève école télévision téléphone
    adresse apparaître recevoir reçu connaître connaissance personnaliser personnalisé enregistrer modifier ajouter supprimer`,
  en: `the be to of and a in that have i it for not on with he as you do at this but his by from they we say her she or an
    will my one all would there their what so up out if about who get which go me when make can like time no just him know
    take people into year your good some could them see other than then now look only come its over think also back after
    use two how our work first well way even new want because any these give day most us is are was were been has had did
    don't doesn't didn't can't won't isn't aren't wasn't i'm i've it's that's you're they're we're here where why very
    much many more less few before between through while should must might again always never often really actually
    right left great small large long little own old high next last same different important possible public able
    hello friend thing things word words world school still every found answer house page letter mother number
    write written writing read right again separate definitely receive received believe weird address tomorrow
    beginning until occurred necessary language example question problem system color file text document line title
    their there they which please thanks thank message button computer application interesting business government`,
};
const COMMON_SETS = Object.fromEntries(Object.entries(COMMON).map(([k, v]) => [k, new Set(v.split(/\s+/))]));

const ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const KEYS = new Map();
ROWS.forEach((row, y) => [...row].forEach((c, x) => KEYS.set(c, [x + y * 0.5, y])));
function neighbours(a, b) {
  const p = KEYS.get(a); const q = KEYS.get(b);
  return !!p && !!q && Math.abs(p[0] - q[0]) <= 1.1 && Math.abs(p[1] - q[1]) <= 1;
}

const VOWELS = /[aeiouy]/;
const bare = (s) => s.toLowerCase().replace(/œ/g, 'oe').replace(/æ/g, 'ae').normalize('NFD').replace(/\p{M}/gu, '');
const letters = (s) => bare(s).replace(/['’\- ]/g, '');

/** Weighted Damerau-Levenshtein distance between two accent-less strings. */
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, () => new Float64Array(b.length + 1));
  const indel = (s, i) => (s[i] === s[i - 1] || s[i] === s[i + 1] ? 0.5 : 0.9); // doubled letter: classic slip
  for (let i = 1; i <= a.length; i++) d[i][0] = d[i - 1][0] + indel(a, i - 1);
  for (let j = 1; j <= b.length; j++) d[0][j] = d[0][j - 1] + indel(b, j - 1);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const x = a[i - 1]; const y = b[j - 1];
      const sub = x === y ? 0 : VOWELS.test(x) && VOWELS.test(y) ? 0.85 : neighbours(x, y) ? 0.9 : 1.1;
      let v = Math.min(d[i - 1][j - 1] + sub, d[i - 1][j] + indel(a, i - 1), d[i][j - 1] + indel(b, j - 1));
      if (i > 1 && j > 1 && x === b[j - 2] && y === a[i - 2] && x !== y) v = Math.min(v, d[i - 2][j - 2] + 0.6);
      d[i][j] = v;
    }
  }
  return d[a.length][b.length];
}

function accentDiffs(a, b) {
  const x = a.toLowerCase().normalize('NFC'); const y = b.toLowerCase().normalize('NFC');
  if (x.length !== y.length) return 1;
  let n = 0;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) n++;
  return n;
}

/**
 * @param {string} word        the misspelled word
 * @param {string[]} list      candidates, in the engine's order
 * @param {'fr'|'en'} lang
 * @returns {string[]} best first
 */
export function rankSuggestions(word, list, lang, max = 5) {
  const w = letters(word);
  const common = COMMON_SETS[lang] || COMMON_SETS.fr;
  const lowerWord = word === word.toLowerCase();
  const scored = [...new Set(list)].filter((s) => s && s !== word).map((s, i) => {
    const c = letters(s);
    let cost = c === w ? 0.15 + 0.05 * accentDiffs(word, s) : distance(w, c) + (c.length === w.length ? 0.03 * accentDiffs(word, s) : 0);
    if (c[0] !== w[0]) cost += 0.45; // the first letter is rarely wrong
    const seps = (s.match(/[ -]/g) || []).length - (word.match(/-/g) || []).length;
    // A split word is only likely when both halves are everyday words (« parce que », « bien sur »).
    if (seps > 0) cost += s.toLowerCase().split(/[ -]/).every((p) => p.length > 1 && common.has(p)) ? 0.35 * seps : 1.5;
    if (s.includes("'") && !/['’]/.test(word)) cost += 0.12;
    if (common.has(s.toLowerCase())) cost -= 0.3;
    if (lowerWord && s !== s.toLowerCase()) cost += 0.6; // proper noun for a lower-case word
    return { s, cost: cost + Math.min(i, 20) * 0.012 };
  });
  scored.sort((a, b) => a.cost - b.cost);
  const best = scored[0]?.cost ?? 0;
  const seen = new Set();
  return scored
    .filter(({ s, cost }) => { const k = s.toLowerCase(); if (seen.has(k) || cost > best + 1.6) return false; seen.add(k); return true; })
    .slice(0, max)
    .map(({ s }) => (word.includes('’') ? s.replace(/'/g, '’') : s));
}

// ---- language of a text ------------------------------------------------------------------------------

const STOP = {
  fr: new Set('le la les un une des du et est à au aux ce ça cette que qui je tu il elle nous vous ils ne pas plus pour dans sur avec sont mais ou où donc comme mon ma mes ses son être avoir fait faire très tout tous par en de c\'est j\'ai qu\'il d\'un'.split(' ')),
  en: new Set('the and is are was were of to in that it for with you this be have not they we he she but what from at as my your an by do does don\'t can will would there their it\'s i\'m if has had how when which'.split(' ')),
};

/** 'fr' | 'en' guessed from the frequent words of `text`, or null when there is too little to tell. */
export function detectTextLanguage(text) {
  let fr = 0; let en = 0;
  for (const raw of String(text).slice(0, 8000).toLowerCase().replace(/’/g, "'").match(/[\p{L}']+/gu) || []) {
    if (STOP.fr.has(raw)) fr++;
    if (STOP.en.has(raw)) en++;
    if (/[éèêçàùâîôû]/.test(raw)) fr += 0.5;
  }
  if (Math.max(fr, en) < 3 || Math.abs(fr - en) < 0.2 * Math.max(fr, en)) return null;
  return fr > en ? 'fr' : 'en';
}
