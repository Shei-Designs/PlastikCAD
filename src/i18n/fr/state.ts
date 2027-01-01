// French: the editor's state. Notices and questions about projects, the trash and earlier saves,
// imports and exports, custom parts, Google Drive sync, and what is said of a design file that
// cannot be read; the names given to new things.
import type { Catalog } from '../index';

export const state: Catalog = {
  // Updates of the desktop app (state/store/updating.ts)
  'Version {version} of {app} is available.': 'La version {version} de {app} est disponible.',
  'Update…': 'Mettre à jour…',
  'Update {app}': 'Mettre à jour {app}',
  'Version {version} is available; this is version {current}.': 'La version {version} est disponible\u00a0; celle-ci est la version {current}.',
  'Open the releases page': 'Ouvrir la page des versions',
  'This copy of {app} was installed as a system package, which the app cannot update itself: the new version is on the releases page.':
    'Cet exemplaire de {app} a été installé comme paquet système, que l’application ne peut pas mettre à jour elle-même\u00a0: la nouvelle version se trouve sur la page des versions.',
  Later: 'Plus tard',
  Update: 'Mettre à jour',
  'The design is saved, the update installed, and {app} started again.': 'La conception est enregistrée, la mise à jour installée, puis {app} redémarre.',
  'Downloading the update…': 'Téléchargement de la mise à jour…',
  'Downloading the update… {percent}%': 'Téléchargement de la mise à jour… {percent}\u00a0%',
  'The update could not be installed: {reason}': 'La mise à jour n’a pas pu être installée\u00a0: {reason}',

  // A project a newer version of the app saved, and the copy this one can open of it (state/store/project.ts)
  'Made with a newer version': 'Créé avec une version plus récente',
  '"{name}" was saved by a newer version of {app}. Update the app to open it as it is.': '«\u00a0{name}\u00a0» a été enregistré par une version plus récente de {app}. Mettez l’application à jour pour l’ouvrir tel quel.',
  'This version can open a copy of it without {n} things it does not know. The project itself stays as it is.': {
    one: 'Cette version peut en ouvrir une copie, sans {n} élément qu’elle ne connaît pas. Le projet lui-même reste inchangé.',
    other: 'Cette version peut en ouvrir une copie, sans {n} éléments qu’elle ne connaît pas. Le projet lui-même reste inchangé.',
  },
  'This version can open a copy of it. The project itself stays as it is.': 'Cette version peut en ouvrir une copie. Le projet lui-même reste inchangé.',
  'Open a copy': 'Ouvrir une copie',
  'Opened "{name}".': '«\u00a0{name}\u00a0» ouvert.',

  // The name of a new design (model/file.ts, state/projects.ts)
  Untitled: 'Sans titre',

  // The open project and the others (state/store/project.ts)
  '{app} design': 'Conception {app}',
  'Could not save: {message}': 'Enregistrement impossible\u00a0: {message}',
  Saved: 'Enregistré',
  'Nothing to save yet': 'Rien à enregistrer pour l’instant',
  'The latest changes to "{name}" could not be saved. Leave anyway and lose them?': 'Les dernières modifications de «\u00a0{name}\u00a0» n’ont pas pu être enregistrées. Quitter quand même et les perdre\u00a0?',
  'Leave anyway': 'Quitter quand même',
  'Keep editing': 'Continuer à modifier',
  'New project': 'Nouveau projet',
  Name: 'Nom',
  Create: 'Créer',
  "\"{name}\" is now a project of its own in {app}. Changes you make are saved with the app's projects, not in the file you opened.":
    '«\u00a0{name}\u00a0» est désormais un projet à part entière dans {app}. Vos modifications sont enregistrées avec les projets de l’application, et non dans le fichier que vous avez ouvert.',
  'Project added': 'Projet ajouté',
  OK: 'OK',
  'Keep the file': 'Conserver le fichier',
  'Delete the file': 'Supprimer le fichier',
  'The file can stay where it is, or go.': 'Le fichier peut rester où il est, ou être supprimé.',
  'Deleted {name}.': '{name} supprimé.',
  '{app} could not delete {name} from here ({reason}). Remove it in your file manager.': '{app} n’a pas pu supprimer {name} d’ici ({reason}). Supprimez-le dans votre gestionnaire de fichiers.',
  'your downloads': 'vos téléchargements',
  'Move "{name}" to the Trash?': 'Mettre «\u00a0{name}\u00a0» à la corbeille\u00a0?',
  'Move to Trash': 'Mettre à la corbeille',
  Keep: 'Conserver',
  'Delete "{name}"? This cannot be undone.': 'Supprimer «\u00a0{name}\u00a0»\u00a0? Cette action est irréversible.',
  Delete: 'Supprimer',
  'Permanently delete "{name}"? Its earlier saves go with it. This cannot be undone.': 'Supprimer définitivement «\u00a0{name}\u00a0»\u00a0? Ses versions antérieures disparaissent avec lui. Cette action est irréversible.',
  'Permanently delete everything in the Trash? This cannot be undone.': 'Supprimer définitivement tout le contenu de la corbeille\u00a0? Cette action est irréversible.',
  '{name} copy': '{name} copie',
  'Move your {n} projects to the new folder? Otherwise they stay where they are and only new projects go there.': {
    one: 'Déplacer votre projet vers le nouveau dossier\u00a0? Sinon, il reste où il est et seuls les nouveaux projets y vont.',
    other: 'Déplacer vos {n} projets vers le nouveau dossier\u00a0? Sinon, ils restent où ils sont et seuls les nouveaux projets y vont.',
  },
  'Move them': 'Les déplacer',
  'Leave them': 'Les laisser',
  '"{name}" stays in the old folder with the others.': '«\u00a0{name}\u00a0» reste dans l’ancien dossier avec les autres.',

  // Where an export went (state/store/exporting.ts)
  '{names} and {last}': '{names} et {last}',
  'Saved {list} to {where}': { one: '{list} enregistré dans {where}', other: '{list} enregistrés dans {where}' },
  'Share…': 'Partager…',
  Exported: 'Exportation terminée',
  '{list} are in {where}.': { one: '{list} se trouve dans {where}.', other: '{list} se trouvent dans {where}.' },
  Done: 'Terminé',
  Export: 'Exporter',
  'File name': 'Nom du fichier',

  // Files brought into the design (state/store/importing.ts)
  '"{name}"': '«\u00a0{name}\u00a0»',
  '"{file}" names {list} for its colors and pictures. Pick them now, or import the shapes without?': {
    one: '«\u00a0{file}\u00a0» renvoie à {list} pour ses couleurs et ses images. Choisir ce fichier maintenant, ou importer les formes sans lui\u00a0?',
    other: '«\u00a0{file}\u00a0» renvoie à {list} pour ses couleurs et ses images. Choisir ces fichiers maintenant, ou importer les formes sans eux\u00a0?',
  },
  '"{file}" also holds {n} pictures its model does not use. Tick those to put on the plate.': {
    one: '«\u00a0{file}\u00a0» contient aussi une image que son modèle n’utilise pas. Cochez-la pour la poser sur le plateau.',
    other: '«\u00a0{file}\u00a0» contient aussi {n} images que son modèle n’utilise pas. Cochez celles à poser sur le plateau.',
  },
  '"{file}" names {list} for its colors. Pick them now, or import the shapes without?': {
    one: '«\u00a0{file}\u00a0» renvoie à {list} pour ses couleurs. Choisir ce fichier maintenant, ou importer les formes sans lui\u00a0?',
    other: '«\u00a0{file}\u00a0» renvoie à {list} pour ses couleurs. Choisir ces fichiers maintenant, ou importer les formes sans eux\u00a0?',
  },
  Import: 'Importer',
  Pick: 'Choisir',
  Without: 'Sans',
  'Material libraries and pictures': 'Bibliothèques de matériaux et images',
  '{name}: {message}': '{name}\u00a0: {message}',
  '"{name}" is flat or empty, so it cannot be made into a solid.': '«\u00a0{name}\u00a0» est plat ou vide et ne peut donc pas devenir un solide.',
  'The import was dropped: another project was opened before it ended.': 'L’importation a été abandonnée\u00a0: un autre projet a été ouvert avant qu’elle ne se termine.',
  Pictures: 'Images',
  'A .mtl file holds the colors of an OBJ and is read with it: pick the .obj, together with the .mtl for its colors.':
    'Un fichier .mtl contient les couleurs d’un OBJ et se lit avec lui\u00a0: choisissez le .obj, accompagné du .mtl pour ses couleurs.',
  'Cannot import that. Supported: {formats}.': 'Importation impossible. Formats pris en charge\u00a0: {formats}.',
  'Nothing in "{name}" can be imported. Supported: {formats}.': 'Rien dans «\u00a0{name}\u00a0» ne peut être importé. Formats pris en charge\u00a0: {formats}.',
  'Importing…': 'Importation…',
  'Importing {n} of {total}…': 'Importation {n} sur {total}…',
  '"{file}" keeps its shapes and pictures in {list}. Pick them now?': {
    one: '«\u00a0{file}\u00a0» conserve ses formes et ses images dans {list}. Le choisir maintenant\u00a0?',
    other: '«\u00a0{file}\u00a0» conserve ses formes et ses images dans {list}. Les choisir maintenant\u00a0?',
  },
  'Model data and pictures': 'Données de modèle et images',
  '"{file}" keeps its shapes in {list}, which did not come along. Pick them together with the file.': {
    one: '«\u00a0{file}\u00a0» conserve ses formes dans {list}, qui n’a pas été fourni. Choisissez-le en même temps que le fichier.',
    other: '«\u00a0{file}\u00a0» conserve ses formes dans {list}, qui n’ont pas été fournis. Choisissez-les en même temps que le fichier.',
  },
  '"{name}" does not say which unit it was made in. As millimeters it is {size} mm. Which unit is it in?':
    '«\u00a0{name}\u00a0» n’indique pas dans quelle unité il a été créé. En millimètres, il mesure {size}\u00a0mm. Dans quelle unité est-il\u00a0?',
  Meters: 'Mètres',
  Inches: 'Pouces',
  Centimeters: 'Centimètres',
  Millimeters: 'Millimètres',
  'URDF robot': 'Robot URDF',
  '"{file}" draws its links with {list}, which did not come along. Pick them now, or import without?': {
    one: '«\u00a0{file}\u00a0» dessine ses segments avec {list}, qui n’a pas été fourni. Le choisir maintenant, ou importer sans\u00a0?',
    other: '«\u00a0{file}\u00a0» dessine ses segments avec {list}, qui n’ont pas été fournis. Les choisir maintenant, ou importer sans\u00a0?',
  },
  Meshes: 'Maillages',
  '"{file}" includes {list}, which did not come along. Pick them now?': {
    one: '«\u00a0{file}\u00a0» inclut {list}, qui n’a pas été fourni. Le choisir maintenant\u00a0?',
    other: '«\u00a0{file}\u00a0» inclut {list}, qui n’ont pas été fournis. Les choisir maintenant\u00a0?',
  },
  'Xacro and YAML files': 'Fichiers xacro et YAML',
  'Xacro arguments': 'Arguments xacro',
  'Sets the values "{file}" is expanded with.': 'Fixe les valeurs avec lesquelles «\u00a0{file}\u00a0» est développé.',
  '"{file}" cannot be read without {list}.': '«\u00a0{file}\u00a0» ne peut pas être lu sans {list}.',
  '"{file}" cannot be read: the files it includes did not all come along.': '«\u00a0{file}\u00a0» ne peut pas être lu\u00a0: les fichiers qu’il inclut n’ont pas tous été fournis.',
  'Imported {links} and {joints} from {file}.': '{links} et {joints} importés depuis {file}.',
  '{n} links': { one: '{n} segment', other: '{n} segments' },
  '{n} joints': { one: '{n} articulation', other: '{n} articulations' },
  'Models, drawings and pictures': 'Modèles, dessins et images',

  // Cloud sync as the editor sees it (state/store/sync.ts)
  'The open project was deleted on another device.': 'Le projet ouvert a été supprimé sur un autre appareil.',
  '"{name}" was changed on two devices at once; both versions were kept.': '«\u00a0{name}\u00a0» a été modifié sur deux appareils à la fois\u00a0; les deux versions ont été conservées.',
  'Deleted on another device: {names}.': 'Suppression sur un autre appareil\u00a0: {names}.',
  'Moved to the {folder} folder.': 'À retrouver dans le dossier {folder}.',
  'Synced "{name}" from Google Drive.': '«\u00a0{name}\u00a0» synchronisé depuis Google Drive.',
  'Synced {n} projects from Google Drive.': { one: '{n} projet synchronisé depuis Google Drive.', other: '{n} projets synchronisés depuis Google Drive.' },
  '{names} and {n} more': { one: '{names} et {n} autre', other: '{names} et {n} autres' },
  'The part "{name}" was changed on two devices at once; both versions were kept.': 'La pièce «\u00a0{name}\u00a0» a été modifiée sur deux appareils à la fois\u00a0; les deux versions ont été conservées.',
  'Parts deleted on another device: {names}.': 'Pièces supprimées sur un autre appareil\u00a0: {names}.',
  'Google Drive no longer has all {total} of your projects: {names}. Delete them from this device too?': 'Google Drive n’a plus aucun de vos {total} projets\u00a0: {names}. Les supprimer aussi de cet appareil\u00a0?',
  'Google Drive no longer has {count} of your {total} projects: {names}. Delete them from this device too?': 'Google Drive n’a plus {count} de vos {total} projets\u00a0: {names}. Les supprimer aussi de cet appareil\u00a0?',
  'Google Drive no longer has all {total} of your parts: {names}. Delete them from this device too?': 'Google Drive n’a plus aucune de vos {total} pièces\u00a0: {names}. Les supprimer aussi de cet appareil\u00a0?',
  'Google Drive no longer has {count} of your {total} parts: {names}. Delete them from this device too?': 'Google Drive n’a plus {count} de vos {total} pièces\u00a0: {names}. Les supprimer aussi de cet appareil\u00a0?',
  'This device no longer has all {total} of your projects in Google Drive: {names}. Delete them from Google Drive too?':
    'Cet appareil n’a plus aucun de vos {total} projets présents dans Google Drive\u00a0: {names}. Les supprimer aussi de Google Drive\u00a0?',
  'This device no longer has {count} of your {total} projects in Google Drive: {names}. Delete them from Google Drive too?':
    'Cet appareil n’a plus {count} de vos {total} projets présents dans Google Drive\u00a0: {names}. Les supprimer aussi de Google Drive\u00a0?',
  'This device no longer has all {total} of your parts in Google Drive: {names}. Delete them from Google Drive too?':
    'Cet appareil n’a plus aucune de vos {total} pièces présentes dans Google Drive\u00a0: {names}. Les supprimer aussi de Google Drive\u00a0?',
  'This device no longer has {count} of your {total} parts in Google Drive: {names}. Delete them from Google Drive too?':
    'Cet appareil n’a plus {count} de vos {total} pièces présentes dans Google Drive\u00a0: {names}. Les supprimer aussi de Google Drive\u00a0?',
  'Google Drive sync': 'Synchronisation Google Drive',
  'Delete them': 'Les supprimer',
  'Keep them': 'Les conserver',
  '{name} (other device)': '{name} (autre appareil)',
  '{app} will keep a copy of your projects in a "{app}" folder in your Google Drive and keep them in step with your other devices. It can see only the files it put there itself: a project file dropped into that folder by hand will not show up here. Sign in with Google now?':
    '{app} conservera une copie de vos projets dans un dossier «\u00a0{app}\u00a0» de votre Google Drive et les maintiendra à jour sur vos autres appareils. L’application ne voit que les fichiers qu’elle y a placés elle-même\u00a0: un fichier de projet déposé à la main dans ce dossier n’apparaîtra pas ici. Se connecter avec Google maintenant\u00a0?',
  'Link Google Drive': 'Associer Google Drive',
  'Sign in': 'Se connecter',
  'Not now': 'Pas maintenant',
  'Google Drive linked.': 'Google Drive associé.',
  'Google Drive is not linked.': 'Google Drive n’est pas associé.',
  'Clean up Drive': 'Nettoyer le Drive',
  '{n} imported meshes and pictures in your Drive ({size}) are no longer used by any design. Move them to the Drive\'s trash?': {
    one: 'Un maillage ou une image importé dans votre Drive ({size}) n’est plus utilisé par aucune conception. Le déplacer vers la corbeille du Drive\u00a0?',
    other: '{n} maillages et images importés dans votre Drive ({size}) ne sont plus utilisés par aucune conception. Les déplacer vers la corbeille du Drive\u00a0?',
  },
  'Move to trash': 'Déplacer vers la corbeille',
  'Nothing to clean up: every imported mesh and picture in your Drive is in use, or under a week old.': 'Rien à nettoyer\u00a0: chaque maillage et image importé dans votre Drive est utilisé, ou date de moins d’une semaine.',
  'Moved {n} files ({size}) to the Drive\'s trash.': {
    one: 'Un fichier ({size}) déplacé vers la corbeille du Drive.',
    other: '{n} fichiers ({size}) déplacés vers la corbeille du Drive.',
  },
  'Unlink Google Drive? Your projects stay here and in your Drive, but changes no longer sync.': 'Dissocier Google Drive\u00a0? Vos projets restent ici et dans votre Drive, mais les modifications ne sont plus synchronisées.',
  Unlink: 'Dissocier',
  'Keep linked': 'Rester associé',
  'Google Drive unlinked.': 'Google Drive dissocié.',
  'Google Drive unlinked. Google could not be told, so {app} is still listed in your Google account.': 'Google Drive dissocié. Google n’a pas pu être prévenu\u00a0: {app} figure encore dans votre compte Google.',

  // Grouping, and editing inside a group (state/store/groups.ts)
  'Unlock the selected objects before grouping them.': 'Déverrouillez les objets sélectionnés avant de les grouper.',
  'Grouping…': 'Groupement…',
  Group: 'Groupe',
  Intersection: 'Intersection',
  'This object has no edges to fillet or chamfer.': 'Cet objet n’a pas d’arêtes à arrondir ou à chanfreiner.',
  'Repairing the mesh…': 'Réparation du maillage…',
  'The mesh to repair is missing.': 'Le maillage à réparer est introuvable.',
  '{name} is a closed mesh now.': '{name} est maintenant un maillage fermé.',
  '{n} objects have wide holes to decide on.': { one: '{n} objet a un trou large qui attend votre décision.', other: '{n} objets ont des trous larges qui attendent votre décision.' },
  '{n} objects are closed meshes now.': { one: '{n} objet est maintenant un maillage fermé.', other: '{n} objets sont maintenant des maillages fermés.' },
  '{name} is a sheet with no inside, so it cannot be made a closed mesh.': '{name} est une surface sans intérieur\u00a0: impossible d’en faire un maillage fermé.',
  '{name} is too damaged to be closed.': '{name} est trop abîmé pour être fermé.',
  '{name} has parts with holes left. Open the group and repair them there.': 'Des éléments de {name} ont encore des trous. Ouvrez le groupe et réparez-les.',
  '"{name}" is not a watertight mesh, so its edges cannot be finished.': '«\u00a0{name}\u00a0» n’est pas un maillage étanche, ses arêtes ne peuvent donc pas être travaillées.',
  '"{name}" has nothing left: its edges take all of it away.': 'Il ne reste rien de «\u00a0{name}\u00a0»\u00a0: ses arêtes l’enlèvent en entier.',
  'Select at least two solids to intersect.': 'Sélectionnez au moins deux solides à intersecter.',
  'Nothing would be left: the objects do not overlap.': 'Il ne resterait rien\u00a0: les objets ne se recouvrent pas.',
  'Nothing would be left: the holes remove everything.': 'Il ne resterait rien\u00a0: les perçages enlèvent tout.',
  'Unlock the object before editing inside it.': 'Déverrouillez l’objet avant de modifier son contenu.',
  'Regrouping…': 'Regroupement…',
  '"{name}" could not be put back together: nothing solid is left in it.': '«\u00a0{name}\u00a0» n’a pas pu être regroupé\u00a0: il n’y reste rien de solide.',

  // The custom parts bin (state/store/customParts.ts)
  'Save part': 'Enregistrer la pièce',
  'Save as a part': 'Enregistrer comme pièce',
  'Save "{name}" as a custom part? It goes in the library under Custom, on all your devices, to place in any design.':
    'Enregistrer «\u00a0{name}\u00a0» comme pièce personnalisée\u00a0? Elle rejoint la bibliothèque, sous «\u00a0Mes pièces\u00a0», sur tous vos appareils, pour être placée dans n’importe quelle conception.',
  Cancel: 'Annuler',
  '"{name}" is in your custom parts.': '«\u00a0{name}\u00a0» fait partie de vos pièces personnalisées.',
  'This part is empty.': 'Cette pièce est vide.',
  'Delete the part "{name}" for good? This cannot be undone. Objects already placed from it stay in their designs.':
    'Supprimer définitivement la pièce «\u00a0{name}\u00a0»\u00a0? Cette action est irréversible. Les objets déjà placés à partir d’elle restent dans leurs conceptions.',

  // New lettering (state/store/placing.ts)
  Text: 'Texte',

  // Parametric parts (state/store/parts.ts)
  '"{name}" came out empty with these settings.': '«\u00a0{name}\u00a0» est vide avec ces paramètres.',
  'Making the part…': 'Création de la pièce…',

  // Align and array modes (state/store/tools.ts)
  'Select two or more objects to line them up.': 'Sélectionnez au moins deux objets pour les aligner.',
  'A pattern can have up to {limit} places.': 'Un réseau peut compter jusqu’à {limit} emplacements.',

  // The GLB export (state/glbExport.ts)
  'There is nothing to export.': 'Il n’y a rien à exporter.',

  // Where projects are kept (state/projects.ts)
  'This project is gone.': 'Ce projet n’existe plus.',
  'The project storage is in use by another tab.': 'Le stockage des projets est utilisé par un autre onglet.',
  'The project could not be stored.': 'Le projet n’a pas pu être enregistré.',
  'The project storage is not ready yet.': 'Le stockage des projets n’est pas encore prêt.',
  'The parts storage is not ready yet.': 'Le stockage des pièces n’est pas encore prêt.',

  // The sync schedule (sync/sync.ts)
  'Google Drive sync is not set up in this build.': 'La synchronisation Google Drive n’est pas configurée dans cette version.',
  'Google Drive sync stopped: {reason}': 'Synchronisation Google Drive interrompue\u00a0: {reason}',

  // Signing in to Google (sync/google.ts)
  'Sign in to Google Drive again.': 'Reconnectez-vous à Google Drive.',
  'Google answered {status}': 'Google a répondu {status}',
  'The sign-in was cancelled.': 'La connexion a été annulée.',
  'Google refused the sign-in: {error}': 'Google a refusé la connexion\u00a0: {error}',
  'The sign-in did not come back as expected. Try again.': 'La connexion ne s’est pas terminée comme prévu. Réessayez.',
  'Google gave no lasting access. Try signing in again.': 'Google n’a pas accordé d’accès durable. Essayez de vous reconnecter.',

  // What this device remembers of a sync (sync/state.ts)
  'The sync state could not be stored.': 'L’état de la synchronisation n’a pas pu être enregistré.',

  // The sync engine (sync/engine.ts)
  '"{name}": {message}': '«\u00a0{name}\u00a0»\u00a0: {message}',

  // Google Drive (sync/drive.ts)
  'Google Drive could not find its folder: {message}': 'Google Drive n’a pas pu trouver son dossier\u00a0: {message}',
  'Google Drive could not make its folder: {message}': 'Google Drive n’a pas pu créer son dossier\u00a0: {message}',
  'Google Drive could not list the projects: {message}': 'Google Drive n’a pas pu lister les projets\u00a0: {message}',
  'Google Drive could not download {name}: {message}': 'Google Drive n’a pas pu télécharger {name}\u00a0: {message}',
  'The imported shapes and pictures of {name} are missing from Google Drive, or damaged there.': 'Les formes et images importées de {name} sont absentes de Google Drive, ou y sont endommagées.',
  'Google Drive could not upload {name}: {message}': 'Google Drive n’a pas pu envoyer {name}\u00a0: {message}',
  'Google Drive could not look at {name}: {message}': 'Google Drive n’a pas pu consulter {name}\u00a0: {message}',
  'Google Drive could not delete {name}: {message}': 'Google Drive n’a pas pu supprimer {name}\u00a0: {message}',
  'Google Drive could not read the account: {message}': 'Google Drive n’a pas pu lire le compte\u00a0: {message}',

  // Reading a design file (model/file.ts)
  'This design was saved by a newer version of the app. Update to open it.': 'Cette conception a été enregistrée par une version plus récente de l’application. Mettez l’application à jour pour l’ouvrir.',
  'This design is nested too deeply.': 'Cette conception est imbriquée trop profondément.',
  Object: 'Objet',
  Bore: 'Alésage',
  Picture: 'Image',
  'This file is not a design: it could not be read as JSON.': 'Ce fichier n’est pas une conception\u00a0: il n’a pas pu être lu comme du JSON.',
  'This design was saved before the first release of the app, and can no longer be opened.': 'Cette conception a été enregistrée avant la première version publiée de l’application et ne peut plus être ouverte.',
  'This file is not a design made with this app.': 'Ce fichier n’est pas une conception créée avec cette application.',
  'This file is not a design made with this app: it does not say which version of the format it is in.': 'Ce fichier n’est pas une conception créée avec cette application\u00a0: il n’indique pas la version de son format.',

  // The fonts of lettering (model/types.ts)
  Sans: 'Sans empattement',
  'Slab serif': 'Empattement carré',
  Monospace: 'Largeur fixe',
  Stencil: 'Pochoir',
  Condensed: 'Étroite',
  Rounded: 'Arrondie',
  Script: 'Manuscrite',
};
