// English strings — Toolbar, dialogs, outline, find bar (src/renderer/ui/*, app/findbar.js,
// editor/createEditor.js, editor/ext search/spoiler/subtext/textAlign/plainGuard).
export default {
  // Shortcut key names (French notation → English), used by shortcutLabel() in ui/toolbar.js
  'Maj': 'Shift',
  'Échap': 'Esc',
  'Entrée': 'Enter',

  // ui/toolbar.js — row, buttons
  'Barre de mise en forme': 'Formatting toolbar',
  'Plus d’options de mise en forme': 'More formatting options',
  'Souligné': 'Underline',
  'Barré': 'Strikethrough',

  // ui/toolbar.js — « Style » menu
  'Style': 'Style',
  'Style de texte': 'Text style',
  'Style de texte : {style}': 'Text style: {style}',
  'Grand titre': 'Heading 1',
  'Titre moyen': 'Heading 2',
  'Petit titre': 'Heading 3',
  'Texte normal': 'Normal text',
  'Bloc de code': 'Code block',
  'Séparateur': 'Divider',
  'Titre de groupe': 'Group title',
  'Raccourci Markdown : {hint} suivi d’un espace': 'Markdown shortcut: {hint} followed by a space',

  // ui/toolbar.js — « Alignement » menu
  'Alignement': 'Alignment',
  'Alignement : {align}': 'Alignment: {align}',
  'Gauche': 'Left',
  'Centre': 'Center',
  'Droite': 'Right',
  'Justifié': 'Justify',

  // ui/toolbar.js — « Mise en forme » menu
  'Mise en forme': 'Format',
  'Mise en forme (masqué, code en ligne, effacer)': 'Format (spoiler, inline code, clear)',
  'Texte caché tant qu’on ne clique pas dessus (comme un spoiler Discord)': 'Text hidden until clicked (like a Discord spoiler)',

  // editor/ext/spoiler.js — context menu, tooltip of a revealed spoiler
  'Masquer': 'Hide',
  'Révéler': 'Reveal',
  'Retirer le masquage': 'Remove spoiler',
  'Contenu masqué — clic droit pour masquer': 'Hidden content — right-click to hide',
  'Code en ligne': 'Inline code',
  'Effacer la mise en forme': 'Clear formatting',

  // ui/toolbar.js — « Paragraphe » menu
  'Paragraphe': 'Paragraph',
  'Paragraphe : {type}': 'Paragraph: {type}',
  'Paragraphe (citation, listes)': 'Paragraph (quote, lists)',

  // ui/toolbar.js — « Insérer » menu and dialogs
  'Insérer': 'Insert',
  'Insérer (bloc de code, séparateur, groupe, lien, fichier)': 'Insert (code block, divider, group, link, file)',
  'Séparateur…': 'Divider…',
  'Ligne horizontale avec un titre facultatif ; elle peut réduire tout ce qui la suit jusqu’au séparateur suivant':
    'Horizontal line with an optional title; it can collapse everything after it up to the next divider',
  'Groupe': 'Group',
  'Regroupe les lignes sélectionnées sous un titre que l’on peut réduire': 'Groups the selected lines under a collapsible title',
  'Développer ce séparateur': 'Expand this divider',
  'Réduire ce séparateur': 'Collapse this divider',
  'Masque ou affiche tout ce qui suit ce séparateur, jusqu’au séparateur suivant': 'Hides or shows everything after this divider, up to the next divider',
  'Lien…': 'Link…',
  'Fichier…': 'File…',
  'Choisir un ou plusieurs fichiers sur le disque': 'Choose one or more files on disk',
  'Chemin de fichier…': 'File path…',
  'Saisir ou coller le chemin d’un fichier ou d’un dossier': 'Type or paste the path of a file or folder',
  'Insérer un séparateur': 'Insert divider',
  'Titre du séparateur (facultatif)': 'Divider title (optional)',
  'Par exemple : Chapitre 2': 'For example: Chapter 2',
  'Insérer un lien': 'Insert link',
  'Adresse de la page web (elle s’affichera sous forme de bouton avec le titre de la page).':
    'Web page address (it will appear as a button showing the page title).',
  'https://www.exemple.fr': 'https://www.example.com',
  'Saisissez une adresse web complète, par exemple https://www.exemple.fr': 'Enter a full web address, for example https://www.example.com',
  'Cette adresse n’est pas valide. Saisissez une adresse web complète, par exemple https://www.youtube.com/watch?v=…':
    'This address isn’t valid. Enter a full web address, for example https://www.youtube.com/watch?v=…',
  'Lien vers un fichier': 'Link to a file',
  'Chemin complet du fichier ou du dossier (par exemple C:\\Users\\Moi\\Documents\\rapport.pdf).':
    'Full path of the file or folder (for example C:\\Users\\Me\\Documents\\report.pdf).',
  'C:\\dossier\\fichier.ext': 'C:\\folder\\file.ext',
  'Le chemin doit commencer par une lettre de lecteur (C:\\…) ou par \\\\serveur\\partage.':
    'The path must start with a drive letter (C:\\…) or with \\\\server\\share.',
  'Ce chemin n’est pas valide. Il doit commencer par une lettre de lecteur (C:\\…) ou par \\\\serveur\\partage.':
    'This path isn’t valid. It must start with a drive letter (C:\\…) or with \\\\server\\share.',
  'Fichier introuvable : {path}': 'File not found: {path}',
  '{n} fichiers introuvables.': '{n} files not found.',
  'Impossible de déterminer l’emplacement de ce fichier.': 'Couldn’t determine the location of this file.',

  // ui/dialogs.js
  'Fermer': 'Close',

  // ui/outline.js
  'Plan': 'Outline',
  'Redimensionner le plan': 'Resize outline',
  'Faire glisser pour redimensionner (double-clic : taille par défaut)': 'Drag to resize (double-click: default size)',
  'Tout réduire': 'Collapse all',
  'Tout développer': 'Expand all',
  'Fermer le plan': 'Close outline',
  'Groupe sans titre': 'Untitled group',
  'Titre vide': 'Empty heading',
  'Le plan n’est pas disponible pour ce document.': 'The outline isn’t available for this document.',
  'Ajoutez des titres, séparateurs ou groupes pour construire le plan.': 'Add headings, dividers or groups to build the outline.',

  // app/findbar.js + editor/ext/search.js
  'Rechercher et remplacer': 'Find and replace',
  'Rechercher': 'Find',
  'Remplacer': 'Replace',
  'Remplacer tout': 'Replace all',
  'Remplacer (Entrée)': 'Replace (Enter)',
  'Remplacer tout (Ctrl+Alt+Entrée)': 'Replace all (Ctrl+Alt+Enter)',
  'Afficher le remplacement': 'Show replace',
  'Masquer le remplacement': 'Hide replace',
  'Résultat précédent': 'Previous match',
  'Précédent (Maj+Entrée)': 'Previous (Shift+Enter)',
  'Résultat suivant': 'Next match',
  'Suivant (Entrée)': 'Next (Enter)',
  'Options de recherche': 'Search options',
  'Fermer (Échap)': 'Close (Esc)',
  'Respecter la casse': 'Match case',
  'Mot entier': 'Match whole word',
  'Expressions régulières': 'Use regular expressions',
  'Recherche indisponible pour ce fichier volumineux.': 'Search isn’t available for this large file.',
  'Expression non valide': 'Invalid expression',
  'Expression régulière non valide': 'Invalid regular expression',
  'Aucun résultat': 'No results',
  '{i} sur {n}': '{i} of {n}',
  '{n} résultat': '{n} result',
  '{n} résultats': '{n} results',
  '{n} remplacement effectué.': '{n} replacement made.',
  '{n} remplacements effectués.': '{n} replacements made.',
  'Impossible de trouver « {term} ».': 'Cannot find "{term}".',
  'Atteindre la ligne': 'Go to line',
  'Numéro de ligne :': 'Line number:',
  '1 à {max}': '1 to {max}',
  'Atteindre': 'Go to',
  'Saisissez un numéro de ligne valide.': 'Enter a valid line number.',
  'Le numéro de ligne doit être supérieur ou égal à 1.': 'The line number must be 1 or greater.',
  'Le numéro de ligne dépasse le nombre total de lignes': 'The line number is beyond the total number of lines',

  // editor/ext/textAlign.js — TEXT_ALIGN_LABELS
  'Aligner à gauche': 'Align left',
  'Centrer': 'Center',
  'Aligner à droite': 'Align right',
  'Justifier': 'Justify',

  // editor/createEditor.js
  'Le document est endommagé ou contient des éléments que cette version de Carnet ne reconnaît pas.':
    'The document is damaged or contains elements that this version of Carnet doesn’t recognize.',
};
