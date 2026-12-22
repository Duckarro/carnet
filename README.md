<img src="build/icon.png" width="96" alt="">

# Carnet

Un bloc-notes pour Windows 11, proche du Bloc-notes officiel, avec la mise en forme en plus : gras, titres,
listes, cases à cocher, tableaux, blocs de code, textes masqués, surlignage, séparateurs et groupes repliables, liens et
fichiers en boutons, correcteur orthographique français / anglais.

*A Windows 11 notepad with Discord-style formatting. The interface is available in French and English.*

## Installer

Télécharge **Carnet-Setup-x.y.z.exe** dans la [dernière version](../../releases/latest) et lance-le.
L'application n'est pas signée : Windows affiche un avertissement (« Informations complémentaires » puis
« Exécuter quand même »). Les mises à jour suivantes se font depuis l'application.

## Vie privée et sécurité

- Aucun compte, aucune statistique, aucune télémétrie. Les documents restent sur l'ordinateur.
- Carnet se connecte à Internet dans deux cas seulement, désactivables dans les Paramètres :
  - lire le titre et l'icône d'une page web dont le lien est dans un document ;
  - demander à GitHub s'il existe une nouvelle version. Rien n'est téléchargé sans un clic.
- Les installateurs sont construits par GitHub à partir du code de ce dépôt
  ([release.yml](.github/workflows/release.yml)), pas sur un ordinateur personnel.
- Le correcteur orthographique fonctionne hors ligne.

## Construire

Node.js 24 ou plus récent, sous Windows :

```
npm ci
npm start        # lancer l'application
npm run dist     # créer l'installateur dans release/
```

## Composants tiers

Voir [THIRD-PARTY.md](THIRD-PARTY.md).
