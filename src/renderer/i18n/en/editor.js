// English strings — Smart links, code blocks, serialization (smartlink.js, codeblock.js, serialize.js, createEditor.js).
export default {
  // ---- Smart links (ext/smartlink.js) ----
  // Context menu
  'Ouvrir': 'Open',
  'Ouvrir le lien': 'Open link',
  "Ouvrir dans l'Explorateur": 'Show in File Explorer',
  'Copier le chemin': 'Copy path',
  'Copier le lien': 'Copy link',
  'Modifier le texte affiché…': 'Edit display text…',
  'Modifier le chemin…': 'Edit path…',
  'Modifier le lien…': 'Edit link…',
  'Actualiser le titre': 'Refresh title',
  'Convertir en texte': 'Convert to text',
  'Ctrl+Entrée': 'Ctrl+Enter',
  // Pill tooltips / accessible names
  'Emplacement réseau ({host}) : {path}': 'Network location ({host}): {path}',
  'Dossier réseau {name}': 'Network folder: {name}',
  'Fichier réseau {name}': 'Network file: {name}',
  'Dossier {name}': 'Folder: {name}',
  'Fichier {name}': 'File: {name}',
  'Dossier {name} (introuvable)': 'Folder: {name} (not found)',
  'Fichier {name} (introuvable)': 'File: {name} (not found)',
  'Lien {name}': 'Link: {name}',
  // Network access confirmation
  'Accéder à un emplacement réseau ?': 'Access a network location?',
  "Ce lien pointe vers l'ordinateur distant « {host} ». En y accédant, Windows peut lui transmettre automatiquement vos informations de connexion.":
    'This link points to the remote computer “{host}”. When you access it, Windows may automatically send it your sign-in information.',
  'Ne continuez que si vous faites confiance à ce serveur.': 'Only continue if you trust this server.',
  '« {file} » peut aussi exécuter du code sur votre ordinateur.': '“{file}” can also run code on your computer.',
  'Continuer': 'Continue',
  // Edit dialogs
  'Modifier le texte affiché': 'Edit display text',
  'Texte affiché sur le bouton. Laissez vide pour revenir au nom automatique.':
    'Text shown on the button. Leave empty to go back to the automatic name.',
  'Enregistrer': 'Save',
  'Modifier le chemin': 'Edit path',
  'Chemin complet du fichier ou du dossier.': 'Full path of the file or folder.',
  'Modifier le lien': 'Edit link',
  'Adresse de la page web (ou adresse e-mail en mailto:).': 'Web page address (or an email address as mailto:).',
  'https://exemple.fr': 'https://example.com',
  // Validation messages
  'Saisissez un chemin.': 'Enter a path.',
  'Le chemin doit tenir sur une seule ligne.': 'The path must fit on a single line.',
  'Chemin non valide : il doit commencer par une lettre de lecteur (C:\\…) ou par \\\\serveur\\partage.':
    'Invalid path: it must start with a drive letter (C:\\…) or with \\\\server\\share.',
  'Le chemin contient des caractères interdits ( < > | * ? " ).': 'The path contains invalid characters ( < > | * ? " ).',
  'Saisissez une adresse.': 'Enter an address.',
  "L'adresse ne doit pas contenir d'espaces.": "The address can't contain spaces.",
  'Adresse non valide. Exemple : https://exemple.fr': 'Invalid address. Example: https://example.com',
  // Toasts
  'Fichier introuvable : {path}': 'File not found: {path}',
  'Titre introuvable dans ce document : {href}': 'No such heading in this document: {href}',
  "Impossible d'ouvrir « {name} » : {error}": 'Could not open “{name}”: {error}',
  "Impossible d'ouvrir « {name} ».": 'Could not open “{name}”.',
  'Adresse non valide : {href}': 'Invalid address: {href}',
  "Impossible d'ouvrir le lien : {error}": 'Could not open the link: {error}',
  "Impossible d'ouvrir le lien.": 'Could not open the link.',
  "Impossible d'ouvrir : {error}": 'Could not open: {error}',
  "Impossible d'afficher « {name} » dans l'Explorateur.": 'Could not show “{name}” in File Explorer.',
  "Impossible d'ouvrir l'Explorateur : {error}": 'Could not open File Explorer: {error}',
  'Chemin copié.': 'Path copied.',
  'Impossible de copier le chemin.': 'Could not copy the path.',
  'Lien copié.': 'Link copied.',
  'Impossible de copier le lien.': 'Could not copy the link.',
  'Chemin non valide.': 'Invalid path.',
  'Adresse non valide.': 'Invalid address.',
  'Impossible de récupérer le titre de la page.': 'Could not get the page title.',
  'Aucun titre trouvé pour cette page.': 'No title found for this page.',

  // ---- Code blocks (ext/codeblock.js) ----
  // Header
  'auto': 'auto',
  'Copier': 'Copy',
  'Copié': 'Copied',
  'Copier le code': 'Copy code',
  '{n} ligne': '{n} line',
  '{n} lignes': '{n} lines',
  'Langage : {label}. Cliquer pour changer': 'Language: {label}. Click to change',
  'Langage : {label} (détection automatique). Cliquer pour changer': 'Language: {label} (auto-detected). Click to change',
  // Language picker
  'Choisir le langage': 'Choose a language',
  'Rechercher un langage…': 'Search languages…',
  'Rechercher un langage': 'Search languages',
  'Langages': 'Languages',
  'Détection automatique': 'Auto-detect',
  'Langages courants': 'Common languages',
  'Tous les langages': 'All languages',
  'Utiliser « {name} »': 'Use “{name}”',
  'sans coloration': 'no highlighting',
  'Aucun langage trouvé': 'No languages found',
  // Language names that are UI words (proper names are never translated)
  'Texte brut': 'Plain text',
  'PHP (modèle)': 'PHP (template)',
  'Assembleur x86': 'x86 Assembly',
  'Assembleur ARM': 'ARM Assembly',
  'Assembleur MIPS': 'MIPS Assembly',
  // Context menu
  'Sélectionner tout le code': 'Select all code',
  'Changer le langage…': 'Change language…',
  'Supprimer le bloc de code': 'Delete code block',
  'Copier le bloc': 'Copy block',
  'Couper le bloc': 'Cut block',

  // ---- smart link site names that are not brand names (smartlink.js siteName) ----
  'Wikipédia': 'Wikipedia',
  'Wiktionnaire': 'Wiktionary',
  'Google Traduction': 'Google Translate',
  'Google Agenda': 'Google Calendar',

  // ---- .carnet files (serialize.js) ----
  'Ce fichier Carnet est endommagé ou illisible.': 'This Carnet file is damaged or unreadable.',
  "Ce fichier n'est pas un document Carnet valide.": "This file isn't a valid Carnet document.",
  'Ce document a été créé avec une version plus récente de Carnet. Mettez Carnet à jour pour l’ouvrir.':
    'This document was created with a newer version of Carnet. Update Carnet to open it.',
};
