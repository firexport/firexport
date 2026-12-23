import type { Messages } from './en'

// French. The source is en.ts, and the rules are in the header comment of that file. Console terms follow the French
// Firebase console (hl=fr): Générateur de requêtes, Éditeur de requêtes, Vue en panneau, collection, groupe de
// collections, document, champ, sous-collection, console Firebase. Plurals follow the French rule: 0 and 1 are singular
// (`> 1`). A normal space goes before `:` `?` `!` `;` in a sentence.

const INTL = 'fr-FR'

/** A number with digit grouping. */
const n = (value: number) => value.toLocaleString(INTL)

export const fr: Messages = {
  intl: INTL,

  common: {
    cancel: 'Annuler',
    close: 'Fermer',
    back: 'Retour',
    save: 'Enregistrer',
    saving: 'Enregistrement…',
    settings: 'Paramètres',
    remove: 'Supprimer',
    tryAgain: 'Réessayer',
    /**
     * The label before the document path in a dialog's header: document history, editing, and ID change (2026-11-02).
     */
    document: 'Document',
    collection: 'Collection',
    permissions: { firestore: 'Firestore', identityToolkit: 'Authentication', projects: 'Liste des projets' },
    allowWith: (account: string) => `À autoriser avec ${account}`,
  },

  /** The Export control of the query view and the query editor (firestore/App.tsx, ui/ExportButton.tsx). */
  export: {
    poweredBy: (advanced: boolean) => (advanced ? 'Propulsé par Firexport Pro' : 'Propulsé par Firexport'),
    label: 'Exporter',
    noResults: 'Aucun résultat à exporter',
    toCsv: 'Exporter en CSV',
    toJson: 'Exporter en JSON',
    settings: 'Paramètres',
    upgrade: '🚀 Mettre à niveau',
    plan: 'Firexport Pro',
    moreActions: 'Autres actions d’exportation',
    hiddenColumnsTag: (count: number) => (count > 1 ? `${n(count)} masquées` : '1 masquée'),
  },

  /** The alert texts while an export runs (firestore/useApp.tsx, app.content/index.ts). */
  alert: {
    noData: 'Aucune donnée à exporter',
    failed: 'Échec de l’exportation',
    cutValues: (count: number) =>
      `${count > 1 ? `${n(count)} valeurs ont été exportées tronquées` : '1 valeur a été exportée tronquée'}. L’éditeur de requêtes de la console n’envoie pas les valeurs longues en entier.`,
    rowWarning: (count: number, expected: number) =>
      `${n(count)} ${count > 1 ? 'lignes exportées' : 'ligne exportée'} sur ${n(expected)}. Certaines pages ont peut-être été ignorées — veuillez réessayer l’exportation.`,
    pageJumped: (previousEnd: number, start: number) =>
      `Exportation interrompue : en changeant de page, la console est passée de la ligne ${n(previousEnd)} à la ligne ${n(start)}, le fichier aurait donc des lignes manquantes ou en double. Veuillez réessayer l’exportation.`,
    pageTranslated:
      'Exportation interrompue : votre navigateur traduit cette page, le fichier contiendrait donc du texte traduit au lieu des valeurs d’origine. Désactivez la traduction (affichez l’original), puis réessayez l’exportation.',
    runAgain:
      'Exécutez à nouveau la requête, puis exportez. Firexport exporte les résultats de la dernière exécution dans cet onglet.',
    initFailed: 'Échec de l’initialisation de Firexport',
    mapKeyMissing:
      'Impossible d’exporter en map JSON : certaines lignes n’ont pas d’ID de document à utiliser comme clé. Choisissez un autre format JSON dans Paramètres.',
    mapKeyDuplicate:
      'Impossible d’exporter en map JSON : deux lignes ont le même ID de document, et l’une écraserait l’autre. Choisissez un autre format JSON dans Paramètres.',
    typedIncomplete: (missing: number, partial: number, total: number): string =>
      [
        missing > 0
          ? `${n(missing)} documents sur ${n(total)} ne sont pas dans ce fichier JSON : cet onglet n’a jamais reçu leurs données Firestore, leurs types sont donc inconnus.`
          : '',
        partial > 0 ? `Il manque peut-être à ${n(partial)} documents des champs affichés par la console.` : '',
        'Leurs chemins sont dans le fichier .txt enregistré avec lui. Rechargez la page, exécutez à nouveau la requête, puis exportez de nouveau.',
      ]
        .filter((sentence) => sentence !== '')
        .join(' '),
    typedNone:
      'Aucun fichier JSON n’a été enregistré : cet onglet n’a jamais reçu les données Firestore de ces documents. Rechargez la page, exécutez à nouveau la requête, puis exportez de nouveau.',
  },

  /** The progress card (ui/ExportProgress.tsx). */
  progress: {
    canceling: 'Annulation…',
    exportingToFile: 'Exportation vers votre fichier…',
    exporting: 'Exportation…',
    rows: (rows: number) => `${n(rows)} ${rows > 1 ? 'lignes' : 'ligne'}`,
    rowsOf: (rows: number, expected: number) => `${n(rows)} / ${n(expected)} ${expected > 1 ? 'lignes' : 'ligne'}`,
    pages: (pages: number) => ` · ${n(pages)} ${pages > 1 ? 'pages' : 'page'}`,
    noExtraReadsPage:
      'Aucune lecture Firestore supplémentaire — la console a déjà lu cette page en exécutant votre requête.',
    noExtraReads: (expected: number) =>
      `Aucune lecture Firestore supplémentaire — la console a déjà lu ces ${n(expected)} documents en exécutant votre requête.`,
    streaming:
      'Les lignes quittent cet onglet page par page : l’exportation n’a donc jamais besoin de tenir dans sa mémoire.',
    cancel: 'Annuler',
  },

  authExport: {
    noUsers: 'Aucun utilisateur à exporter',
    progressNote:
      'Firexport tourne les pages de la console pour vous — chaque page se charge comme lorsque vous cliquez sur Suivant.',
    notReceived:
      'Firexport n’a pas encore reçu cette liste d’utilisateurs. Cliquez sur le bouton d’actualisation au-dessus du tableau, puis exportez à nouveau.',
  },

  rulesExport: {
    toFile: 'Exporter vers firestore.rules',
    noRules: 'Aucune règle à exporter',
    unreadable: 'Firexport n’a pas pu lire tout l’éditeur de règles. Rechargez la page, puis exportez à nouveau.',
  },

  indexesExport: {
    noIndexes: 'Aucun index à exporter',
    progressNote: 'Firexport tourne les pages du tableau pour vous — rien n’est lu dans votre base de données.',
    notReceived:
      'Firexport n’a pas encore reçu les index de cette base de données. Rechargez la page, puis exportez à nouveau.',
    toIndexesJson: 'Exporter vers firestore.indexes.json',
    notice: {
      badge: 'Inutilisable avec firebase deploy',
      title: 'Ce fichier est le tableau de la console',
      body: 'Il liste les index tels que la console les affiche, il ne peut donc pas être utilisé avec firebase deploy. Pro exporte firestore.indexes.json — le fichier que lit la CLI Firebase.',
      cta: 'Obtenir firestore.indexes.json',
    },
  },

  queryInsightsExport: {
    noQueries: 'Aucune requête à exporter',
    progressNote: 'Firexport tourne les pages du tableau pour vous — rien n’est lu dans votre base de données.',
    notReceived:
      'Firexport n’a pas encore reçu les statistiques de requêtes de cette base de données. Rechargez la page, puis exportez à nouveau.',
  },

  authUserDetails: {
    open: 'Détails de l’utilisateur',
    ariaLabel: (identifier: string) => `Détails de l’utilisateur ${identifier}`,
    copy: 'Copier cet utilisateur en JSON',
    notReceived:
      'Firexport n’a pas encore l’enregistrement actuel de cet utilisateur. Cliquez sur le bouton d’actualisation au-dessus du tableau.',
    displayName: 'Nom à afficher',
    email: 'E-mail',
    emailVerified: 'E-mail validé',
    phoneNumber: 'Téléphone',
    photoURL: 'URL de la photo',
    providers: 'Fournisseurs',
    creationTime: 'Créé',
    lastSignInTime: 'Dernière connexion',
    lastRefreshTime: 'Dernière actualisation du jeton',
    tokensValidAfterTime: 'Jetons valides depuis',
    passwordUpdatedTime: 'Mot de passe modifié',
    expirationTime: 'Expire',
    customClaims: 'Revendications personnalisées',
    multiFactor: 'Seconds facteurs',
    yes: 'Oui',
    no: 'Non',
    none: 'Aucun',
    factorPhone: 'SMS',
    factorTotp: 'Application d’authentification',
    factorEmail: 'E-mail',
  },

  authTable: {
    columns: 'Colonnes',
    expand: 'Élargir le tableau',
    collapse: 'Rétablir la largeur du tableau',
  },

  authClaims: {
    claim: 'Revendication',
    key: 'Clé',
    type: 'Type',
    value: 'Valeur',
    addClaim: 'Ajouter une revendication',
    addKey: 'Ajouter une clé',
    addItem: 'Ajouter un élément',
    remove: 'Supprimer',
    restore: 'Annuler la suppression',
    empty: 'Cet utilisateur n’a aucune revendication personnalisée.',
    tokenNote:
      'L’utilisateur reçoit les nouvelles revendications au prochain renouvellement de son jeton d’ID — dans l’heure, ou lorsqu’il se reconnecte.',
    bytes: (bytes: number, limit: number) => `${n(bytes)} / ${n(limit)} octets`,
    tooLarge: (bytes: number, limit: number) =>
      `Les revendications personnalisées peuvent faire au plus ${n(limit)} octets. Celles-ci font ${n(bytes)} octets.`,
    problems: {
      name_empty: 'Saisissez un nom',
      name_duplicate: 'Ce nom est déjà utilisé ici',
      name_reserved: 'Firebase réserve ce nom pour ses propres champs du jeton',
      number: 'Saisissez un nombre comme 2, -1 ou 0.5',
    },
  },

  authEditUser: {
    menuItem: 'Modifier l’utilisateur',
    title: 'Modifier l’utilisateur',
    allow: 'Autoriser l’accès et modifier l’utilisateur',
    user: 'Utilisateur',
    providersTitle: 'Fournisseurs de connexion associés',
    fields: {
      password: 'Nouveau mot de passe',
    },
    placeholders: {
      keepPassword: 'Laissez vide pour garder l’actuel',
      noPassword: 'Laissez vide pour rester sans mot de passe',
    },
    passwordNote:
      'Firebase ne conserve qu’un hachage du mot de passe actuel : il n’est donc pas affiché. Saisissez-en un nouveau pour le remplacer.',
    noPasswordNote:
      'Cet utilisateur n’a pas de mot de passe. Saisissez-en un pour qu’il puisse se connecter avec son e-mail et un mot de passe.',
    emailChangedNote: 'Un e-mail modifié est enregistré comme non validé, sauf si « E-mail validé » est coché.',
    sessionNote:
      'Modifier l’e-mail ou le mot de passe, ou désactiver le compte, déconnecte cet utilisateur dans l’heure, à l’expiration de son jeton d’ID actuel.',
    unlink: (provider: string) => `Dissocier ${provider}`,
    keepLinked: (provider: string) => `Garder ${provider} associé`,
    oneLinkNote: 'Pour associer un autre fournisseur, enregistrez d’abord celui-ci.',
    claimsNotObject:
      'Les revendications personnalisées de cet utilisateur ne sont pas un objet JSON : elles ne peuvent pas être modifiées ici. Elles restent telles quelles.',
    problems: {
      email_required: 'L’e-mail peut être modifié ici, mais pas supprimé',
      provider_linked: 'Ce fournisseur est déjà associé : dissociez-le et enregistrez d’abord',
    },
    conflicts: {
      email: 'Un autre utilisateur a déjà cet e-mail. Rien n’a été enregistré.',
      phone: 'Un autre utilisateur a déjà ce numéro de téléphone. Rien n’a été enregistré.',
      provider: 'Un autre utilisateur est déjà associé à ce compte du fournisseur. Rien n’a été enregistré.',
    },
    missing: 'Cet utilisateur n’existe plus dans ce projet. Rien n’a été modifié.',
    stale: 'Cet utilisateur a changé depuis l’ouverture de cette fenêtre. Rien n’a été enregistré.',
    readLatest: 'Lire les dernières valeurs',
    readAgain: 'Relire',
    checkFailed: 'Firexport n’a pas pu vérifier cet utilisateur avant l’enregistrement. Rien n’a été enregistré.',
    failures: {
      consent: 'Vous devez autoriser l’accès. Rien n’a été enregistré.',
      permission: 'Ce compte Google ne peut pas modifier les utilisateurs de ce projet. Rien n’a été enregistré.',
      unavailable:
        'L’enregistrement avec un compte Google n’est pas disponible dans cette version. Rien n’a été enregistré.',
      uncertain:
        'Firexport n’a pas pu savoir si l’enregistrement a atteint Google. La liste des utilisateurs a été rechargée : vérifiez-y cet utilisateur.',
      other: 'Google a refusé l’enregistrement. Rien n’a été enregistré.',
    },
    readFailures: {
      consent: 'Vous devez autoriser l’accès.',
      permission: 'Ce compte Google ne peut pas lire les utilisateurs de ce projet.',
      unavailable: 'La lecture avec un compte Google n’est pas disponible dans cette version.',
      uncertain: 'Firexport n’a pas pu lire cet utilisateur. Réessayez.',
      other: 'Google a refusé la lecture de cet utilisateur.',
    },
    accountUnknown:
      'Firexport n’a pas pu savoir quel compte est connecté à la console. Actualisez la page, puis réessayez.',
    unavailable: 'Modifier des utilisateurs nécessite un compte Google, qui n’est pas disponible dans cette version.',
    reading: 'Lecture de cet utilisateur…',
    saving: 'Enregistrement…',
    noChanges: 'Aucune modification pour l’instant',
    changed: 'Modifié',
    fixFirst: 'Corrigez d’abord les champs signalés',
    doneToast: (who: string) => `${who} a été enregistré.`,
  },

  authAddUser: {
    button: 'Ajouter un utilisateur',
    moreActions: 'Autres façons d’ajouter des utilisateurs',
    consoleDisabled:
      'La connexion par adresse e-mail/mot de passe est désactivée : le formulaire Ajouter un utilisateur de la console n’est pas disponible. Activez-la dans Authentication > Mode de connexion.',
    options: {
      basic: { title: 'Simple', hint: 'E-mail et mot de passe — le formulaire de la console' },
      advanced: { title: 'Avancé', hint: 'UID, téléphone, revendications personnalisées, fournisseurs, etc.' },
      bulk: { title: 'Plusieurs à la fois', hint: 'Importer un fichier CSV ou JSON' },
    },
    title: 'Ajouter un utilisateur — avancé',
    allow: 'Autoriser l’accès et ajouter l’utilisateur',
    sections: {
      signIn: 'Connexion',
      profile: 'Profil',
      providers: 'Fournisseurs de connexion associés',
      claims: 'Revendications personnalisées',
    },
    fields: {
      uid: 'UID',
      email: 'E-mail',
      password: 'Mot de passe',
      phoneNumber: 'Numéro de téléphone',
      emailVerified: 'E-mail validé',
      displayName: 'Nom à afficher',
      photoUrl: 'URL de la photo',
      disabled: 'Désactiver ce compte',
      providerId: 'ID du fournisseur',
      rawId: 'ID de l’utilisateur chez le fournisseur',
      providerEmail: 'E-mail (facultatif)',
    },
    placeholders: {
      uid: 'Laissez vide pour en générer un',
      password: 'Au moins 6 caractères',
    },
    showPassword: 'Afficher le mot de passe',
    hidePassword: 'Masquer le mot de passe',
    passwordNote:
      'Un mot de passe nécessite un e-mail. Laissez-le vide pour créer l’utilisateur sans mot de passe : il pourra se connecter avec un lien par e-mail ou en réinitialisant le mot de passe.',
    passwordProviderOff:
      'La connexion par adresse e-mail/mot de passe est désactivée dans ce projet : ce mot de passe ne permettra pas de se connecter tant que vous ne l’aurez pas activée dans Mode de connexion.',
    addProvider: 'Associer un fournisseur',
    removeProvider: 'Supprimer',
    anonymousNote:
      'Sans e-mail, ni téléphone, ni fournisseur, cet utilisateur est créé comme anonyme. Selon les paramètres du projet, les utilisateurs anonymes peuvent être supprimés au bout de 30 jours.',
    problems: {
      uid_spaces: 'Supprimez les espaces au début ou à la fin',
      uid_too_long: 'Un UID ne peut pas dépasser 128 caractères',
      email_invalid: 'Saisissez un e-mail comme nom@exemple.com',
      password_short: 'Utilisez au moins 6 caractères',
      password_long: 'Utilisez au plus 4 096 caractères',
      password_needs_email: 'Un mot de passe nécessite un e-mail',
      phone_invalid: 'Saisissez le numéro avec l’indicatif du pays, par exemple +33612345678',
      photo_invalid: 'Saisissez une URL http ou https',
      provider_empty: 'Saisissez un ID de fournisseur comme google.com',
      provider_invalid: 'Un ID de fournisseur ne contient pas d’espace',
      provider_reserved:
        'Firebase définit ce fournisseur lui-même : utilisez les champs e-mail, mot de passe et téléphone ci-dessus',
      provider_duplicate: 'Ce fournisseur est déjà associé ci-dessus',
      raw_id_empty: 'Saisissez l’ID de cette personne chez le fournisseur',
    },
    conflicts: {
      uid: 'Un autre utilisateur a déjà cet UID. Rien n’a été créé.',
      email: 'Un autre utilisateur a déjà cet e-mail. Rien n’a été créé.',
      phone: 'Un autre utilisateur a déjà ce numéro de téléphone. Rien n’a été créé.',
      provider: 'Un autre utilisateur est déjà associé à ce compte du fournisseur. Rien n’a été créé.',
    },
    rejected: 'Google a refusé cet utilisateur. Rien n’a été créé.',
    failures: {
      consent: 'Vous devez autoriser l’accès. Rien n’a été créé.',
      permission: 'Ce compte Google ne peut pas créer d’utilisateurs dans ce projet. Rien n’a été créé.',
      unavailable:
        'Créer des utilisateurs avec un compte Google n’est pas disponible dans cette version. Rien n’a été créé.',
      uncertain:
        'Firexport n’a pas pu savoir si l’utilisateur a été créé. Vérifiez la liste des utilisateurs : elle a été rechargée.',
      other: 'Google a refusé la requête. Rien n’a été créé.',
    },
    accountUnknown:
      'Firexport n’a pas pu savoir quel compte est connecté à la console. Actualisez la page, puis réessayez.',
    unavailable:
      'L’ajout avancé d’utilisateurs nécessite un compte Google, qui n’est pas disponible dans cette version.',
    fixFirst: 'Corrigez d’abord les champs signalés',
    creating: 'Création…',
    create: 'Ajouter l’utilisateur',
    doneToast: (who: string) => `${who} a été ajouté.`,
  },

  /**
   * The mark and card that point out the cells where the basic file differs from the original (ui/ExportNotice.tsx).
   */
  notice: {
    groupLabel: 'Cellules différentes de Firestore',
    badge: (cells: number) => `${n(cells)} ${cells > 1 ? 'cellules diffèrent' : 'cellule diffère'}`,
    dialogLabel: 'Valeurs qui ne correspondent pas à Firestore',
    title: (cells: number) =>
      cells > 1
        ? `${n(cells)} cellules de ce fichier ne correspondent pas à Firestore`
        : `${n(cells)} cellule de ce fichier ne correspond pas à Firestore`,
    /**
     * The column name is shown in a `<code>` in place of `{column}`. `others` is the result of `otherColumns` or an
     * empty string.
     */
    what: ({ count, noun, others, predicate }: { count: number; noun: string; others: string; predicate: string }) =>
      `${n(count)} ${noun} dans {column}${others} ${predicate}`,
    otherColumns: (others: number) => ` et ${n(others)} ${others > 1 ? 'autres colonnes' : 'autre colonne'}`,
    // All the nouns are feminine: the predicate knows only the number, not the gender, so past participle agreement is
    // always feminine.
    noun: {
      timestamp: (one: boolean) => (one ? 'date' : 'dates'),
      reference: (one: boolean) => (one ? 'référence de document' : 'références de document'),
      geopoint: (one: boolean) => (one ? 'position géographique' : 'positions géographiques'),
      string: (one: boolean) => (one ? 'chaîne de texte' : 'chaînes de texte'),
      array: (one: boolean) => (one ? 'valeur de type tableau' : 'valeurs de type tableau'),
      map: (one: boolean) => (one ? 'map' : 'maps'),
      blank: (one: boolean) => (one ? 'cellule' : 'cellules'),
      other: (one: boolean) => (one ? 'valeur' : 'valeurs'),
    },
    predicate: {
      savedAsDisplayText: (one: boolean) =>
        one ? 'a été enregistrée en texte affiché' : 'ont été enregistrées en texte affiché',
      shortened: (one: boolean) => (one ? 'a été raccourcie' : 'ont été raccourcies'),
      flattened: 'dont les sauts de ligne, les tabulations ou les espaces répétés ont été perdus',
      savedEmpty: (one: boolean) => (one ? 'a été enregistrée vide' : 'ont été enregistrées vides'),
      doesNotMatch: (one: boolean) => (one ? 'ne correspond pas' : 'ne correspondent pas'),
    },
    yourFile: 'Votre fichier',
    firestore: 'Firestore',
    empty: '(vide)',
    moreKinds: (hidden: number) =>
      `+ ${n(hidden)} ${hidden > 1 ? 'autres types de différences' : 'autre type de différence'}`,
    pitch: 'Pro exporte les valeurs stockées dans Firestore.',
    hide: 'Masquer pour cet export',
    cta: 'Obtenir les valeurs d’origine',
    missingFields: {
      badge: (count: number) => `${n(count)} ${count > 1 ? 'champs manquants' : 'champ manquant'}`,
      title: (count: number) =>
        count > 1 ? `${n(count)} champs ne sont pas dans ce fichier` : '1 champ n’est pas dans ce fichier',
      what: (count: number) =>
        count > 1
          ? 'Le tableau de la console n’a pas affiché ces champs, ils n’ont donc pas été exportés :'
          : 'Le tableau de la console n’a pas affiché ce champ, il n’a donc pas été exporté :',
      more: (count: number) => `+ ${n(count)} de plus`,
      pitch: 'Pro exporte tous les champs, avec les valeurs stockées dans Firestore.',
      cta: 'Obtenir tous les champs',
    },
  },

  /**
   * The export settings (utils/exportOptions.ts), shared by the settings dialog in the console and the settings view in
   * the popup.
   */
  exportOptions: {
    flattenCsv: {
      label: 'Aplatir les maps et les tableaux',
      tag: 'Aplatir',
      description: (limit: number) =>
        'CSV uniquement. Une map devient des colonnes comme address.city, un tableau tags.0, tags.1, … ' +
        `Un champ qui nécessiterait plus de ${n(limit)} colonnes reste en JSON dans une seule cellule.`,
    },
    jsonLayout: {
      label: 'Format JSON',
      description:
        'Ce qu’enregistre « Exporter en JSON ». Une map utilise l’ID de chaque document comme clé. JSON Lines met un document par ligne, pour les outils qui lisent ligne par ligne (BigQuery, DuckDB, jq).',
      array: 'Tableau JSON (.json)',
      map: 'Map JSON (.json)',
      lines: 'JSON Lines (.jsonl)',
      yaml: 'YAML (.yaml)',
      tag: { map: 'Map', lines: 'JSONL', yaml: 'YAML' },
    },
    csvDelimiter: {
      label: 'Séparateur CSV',
      description:
        'Choisissez le point-virgule si Excel met chaque ligne dans une colonne : il l’attend là où la virgule ' +
        'est décimale (grande partie de l’Europe et de l’Amérique latine).',
      comma: 'Virgule (,)',
      semicolon: 'Point-virgule (;)',
      tag: { semicolon: ';' },
    },
    documentPath: {
      label: 'Inclure le chemin du document',
      tag: 'Chemin',
      description:
        'Ajoute une colonne « Document Path » (par ex. users/u1/orders/o9) juste après Document ID, en CSV et en JSON.',
    },
    documentTimes: {
      label: 'Inclure les dates de création et de modification',
      tag: 'Dates',
      description:
        'Ajoute les colonnes « Create Time » et « Update Time » après Document ID : quand Firestore a créé chaque document et l’a ' +
        'modifié pour la dernière fois, ce que la console n’affiche pas. Elles suivent le format d’horodatage de ' +
        'la section Valeurs. Les bases de données compatibles MongoDB n’en ont pas.',
    },
    sections: { file: 'Fichier', columns: 'Colonnes', values: 'Valeurs', display: 'Affichage' },
    reset: 'Réinitialiser',
    resetHint: 'Rétablit tous les paramètres par défaut. Rien ne change tant que vous n’enregistrez pas.',
    valueFormats: {
      description:
        'Comment les horodatages et les références sont écrits en CSV et dans tous les formats JSON. ' +
        'Les bases de données compatibles MongoDB sont exportées telles quelles. ' +
        'Les exports d’utilisateurs Auth suivent le format d’horodatage. Le JSON qui conserve les types Firestore (section Fichier) ne les utilise pas.',
      tag: 'Formats',
      timestampFormat: {
        label: 'Horodatages',
        iso: 'ISO 8601, UTC',
        spreadsheet: 'Tableur, heure locale',
        unixMillis: 'Unix en millisecondes',
      },
      referenceFormat: {
        label: 'Références',
        name: 'Nom complet (projects/…)',
        path: 'Chemin du document (users/u1)',
      },
    },
    jsonTypes: {
      label: 'Conserver les types Firestore en JSON',
      tag: 'Types',
      description:
        'Enregistre chaque document tel que l’API REST de Firestore le renvoie ({"integerValue": "1"}), pour que chaque type reste distinct. Les formats d’horodatage et de référence de la section Valeurs ne s’appliquent alors qu’au CSV.',
    },
  },

  displayOptions: {
    popupTheme: { label: 'Thème du pop-up', device: 'Appareil', light: 'Clair', dark: 'Sombre' },
    hideLogo: 'Masquer le logo Firexport dans la console',
  },

  geminiOptions: {
    title: 'Gemini',
    autoSend: 'Envoyer les questions automatiquement',
  },

  cutValueOptions: {
    title: 'Valeurs tronquées',
    originals: { label: 'Charger les originaux', ask: 'Demander à chaque fois', always: 'Toujours', never: 'Jamais' },
  },

  cutValues: {
    title: (count: number) => (count > 1 ? `${n(count)} valeurs tronquées` : '1 valeur tronquée'),
    intro: 'L’éditeur de requêtes de la console n’envoie pas les valeurs longues en entier.',
    ready: (documents: number) =>
      `Firexport lit uniquement ${documents > 1 ? `les ${n(documents)} documents` : 'le document'} contenant des valeurs tronquées, avec votre accès Google, et complète les originaux.`,
    permission: (documents: number) =>
      `Compléter les originaux nécessite un accès Google. Il sert uniquement à lire ${documents > 1 ? `les ${n(documents)} documents` : 'le document'} contenant des valeurs tronquées.`,
    allow: 'Autoriser l’accès et exporter avec les originaux',
    accountUnknown:
      'Firexport n’a pas pu savoir quel compte est connecté à la console. Actualisez la page, puis réessayez.',
    unavailable: 'Charger les originaux nécessite un compte Google, qui n’est pas disponible dans cette version.',
    withOriginals: 'Exporter avec les originaux',
    asIs: 'Exporter tel quel',
    dontShowAgain: 'Ne plus afficher',
  },

  /** The settings dialog in the console (ui/ExportSettingsDialog.tsx). */
  settingsDialog: {
    title: 'Paramètres',
    saveError: 'Impossible d’enregistrer vos paramètres. Réessayez.',
  },

  /**
   * `upgrade`, below `googleProject`: the pricing dialog and the license dialog (ui/UpgradeDialogs.tsx,
   * ui/useUpgrade.ts).
   */
  googleProject: {
    limit: (projectId: string) => `Le forfait gratuit ne fonctionne que dans le projet actif (${projectId}).`,
    activateAll: 'Activer tous les projets',
    claimLimit: 'Le forfait gratuit ne permet d’activer qu’un seul projet.',
    claimTitle: 'Activer le projet',
    claimConfirm: (projectId: string) => `Activer ce projet (${projectId}) ?`,
    activate: 'Activer',
    activateProject: (projectId: string) => `Activer ce projet (${projectId})`,
    activating: 'Activation…',
    switchWarning: 'Changer de projet actif supprime vos paramètres.',
    switchTo: (projectId: string) => `Activer ${projectId}`,
    listPermissionNeeded: 'Autorisez l’accès à la liste des projets pour changer de projet actif.',
    activeLabel: 'Projet actif',
    none: 'Aucun',
    allProjects: 'Tous les projets',
    activateFailed: 'Impossible d’activer. Réessayez.',
    listFailed: 'Impossible de charger la liste des projets.',
  },

  upgrade: {
    pricingTitle: 'Tarifs des licences Firexport',
    term: {
      pass: 'Pass 3 jours',
      pass_5: '5 pass',
      lifetime: 'À vie',
    },
    basicName: 'Free',
    currentPlan: 'Forfait actuel',
    importFeature: 'Import dans Firestore et Auth (CSV et JSON)',
    googleFeature: 'Historique, ID et utilisateurs',
    basicFeatures: [
      '1 projet actif',
      'Export de Firestore et d’Auth en CSV et JSON',
      'Export des règles vers firestore.rules',
      'Export des index vers firestore.indexes.json',
      'Accès à un document par son ID',
      'Copie d’un document en JSON',
      'Requêtes rapides',
      'Générateur de requêtes pour Enterprise',
      'Détails des utilisateurs Auth',
      'Utilisation de la console Firebase',
      'Design aligné sur la console',
    ],
    advancedName: 'Pro',
    viaLicense: 'Mise à niveau par licence',
    advancedFeatures: ['Tout ce qu’offre Free', 'Tous les projets'],
    refundPolicy: 'Remboursement sous 7 jours',
    /** The number is shown in bold in place of `{limit}`. */
    activateUpTo: 'Activez jusqu’à {limit} compte(s) lié(s) à un navigateur, sur plusieurs appareils',
    audience: { personal: 'Individuel', team: 'Équipe' },
    team: {
      perMember: 'par membre / mois',
      comingSoon: 'Bientôt disponible',
      features: [
        'Tout ce qu’offre Pro, pour chaque membre',
        'Gestion des licences de l’équipe',
        'Facturé au mois, par membre',
      ],
    },
    licenseInfo: 'Vous recevrez la clé de licence par e-mail après l’achat.',
    licenseKey: 'Clé de licence',
    pasteKey: 'Collez une clé de licence',
    getLicense: 'Obtenir une licence',
    later: 'Plus tard',
    activate: 'Activer',
    invalidKey: 'Clé de licence non valide',
    activated:
      '🎉 Votre licence a bien été activée. Profitez des fonctionnalités avancées et d’une exportation sans accroc !',
    unknownError: 'Une erreur inconnue s’est produite. Veuillez réessayer plus tard',
  },

  /**
   * The links to the Lemon Squeezy buyer page (My Orders), shared by the license dialog in the console and the popup.
   */

  orders: {
    manage: 'Gérer sur Lemon Squeezy',
    findKey: 'Retrouver votre clé sur Lemon Squeezy',
    hint: 'Connectez-vous avec l’e-mail de votre achat pour voir votre clé de licence, vos reçus et vos activations.',
  },

  pass: {
    confirm: (number: number, total: number) =>
      `Démarrer le pass ${n(number)} sur ${n(total)} maintenant ? Il dure 72 heures dans ce profil de navigateur.`,
    confirmUntil: (number: number, total: number, ends: string) =>
      `Démarrer le pass ${n(number)} sur ${n(total)} maintenant ? Il dure dans ce profil de navigateur jusqu’au ${ends}.`,
    start: 'Démarrer le pass',
    running: (ends: string) => `Ce pass est déjà en cours dans ce profil de navigateur jusqu’au ${ends}.`,
    usedUp: (total: number) => `Les ${n(total)} pass sont utilisés`,
    removeKey: 'Retirer cette clé',
    label: 'Pass',
    ofEnds: (number: number, total: number, ends: string) => `${n(number)} sur ${n(total)} · fin le ${ends}`,
    useBy: 'À utiliser avant',
    ended: (number: number, total: number) => `Pass ${n(number)} sur ${n(total)} terminé`,
    startNext: (left: number) => `Démarrer le suivant (${n(left)} ${left === 1 ? 'restant' : 'restants'})`,
    noDeactivate: 'Les pass ne peuvent pas être désactivés : un pass est utilisé dès qu’il commence.',
    switchWarning: 'Changer de clé met fin à ce pass ici. Revenir à cette clé démarre un nouveau pass.',
  },

  /** The document copy icon in Panel view (firestore/PanelDocCopy.tsx). */
  panelDoc: {
    copy: 'Copier ce document en JSON',
    copied: 'Copié par Firexport',
    /** The notice. The logo and `Firexport` follow this text. */
    copiedBy: 'Copié par',
    copiedPlain: 'Copié',
    readError: 'Impossible de lire ce document — actualisez la page et réessayez',
    copyFailed: 'Échec de la copie',
  },

  docEdit: {
    button: 'Modifier tous les champs de ce document',
    title: 'Modifier le document',
    notCached: "Firexport n'a pas encore reçu ce document. Actualisez la page, puis rouvrez-le.",
    field: 'Champ',
    type: 'Type',
    string: 'Chaîne',
    value: 'Valeur',
    date: 'Date',
    time: 'Heure',
    latitude: 'Latitude',
    longitude: 'Longitude',
    true: 'vrai',
    false: 'faux',
    referencePlaceholder: 'collection/document',
    addField: 'Ajouter un champ',
    remove: 'Supprimer le champ',
    restore: 'Annuler la suppression',
    bytes: 'La console ne peut pas modifier les bytes. Ce champ peut seulement être supprimé.',
    kindLocked:
      "La console ne peut pas changer le type d'un champ map, array ou bytes. Supprimez-le et ajoutez un nouveau champ.",
    problems: {
      name_empty: 'Saisissez un nom de champ',
      name_reserved: 'Les noms qui commencent et finissent par __ sont réservés',
      name_duplicate: 'Ce nom est déjà utilisé ici',
      name_too_long: 'Un nom de champ fait au plus 1 500 octets',
      int64: 'Saisissez un nombre entier entre -2^63 et 2^63-1',
      double: 'Saisissez un nombre',
      latitude: 'Saisissez une latitude entre -90 et 90',
      longitude: 'Saisissez une longitude entre -180 et 180',
      timestamp: 'Saisissez une date et une heure',
      reference: 'Saisissez un chemin de document comme collection/document',
    },
    noChanges: 'Aucune modification pour le moment',
    changes: (count: number): string =>
      count === 1 ? '1 modification · 1 écriture' : `${n(count)} modifications · ${n(count)} écritures distinctes`,
    save: 'Enregistrer',
    saving: (done: number, total: number) => `Enregistrement ${n(done)} sur ${n(total)}…`,
    closeWhileRunning: "Attendez la fin de l'enregistrement",
    stale: "Ce document a changé pendant que vous le modifiiez. Rien n'a été enregistré.",
    restart: 'Recommencer avec les dernières valeurs',
    resume: (count: number): string =>
      count === 1
        ? 'Continuer avec la modification restante'
        : `Continuer avec les ${n(count)} modifications restantes`,
    failed: (done: number, total: number): string =>
      done === 0
        ? `Arrêt avant d'enregistrer l'une des ${n(total)} modifications. Rien n'a été enregistré.`
        : `Arrêt après ${n(done)} modifications sur ${n(total)}. Les modifications précédentes ont été enregistrées.`,
    failedAt: (path: string) => `Arrêt à : ${path}`,
    failure: {
      rejected: 'La console a refusé cette modification :',
      timeout: "La console n'a pas confirmé cette modification à temps. Vérifiez le document avant de réessayer.",
      noPanel: "Le document n'est plus à l'écran.",
      formOpen: 'Un éditeur de champ est ouvert dans la console. Fermez-le, puis enregistrez à nouveau.',
      other: "Firexport n'a pas pu utiliser l'éditeur de champs de la console pour cette modification.",
    },
    changesAtOnce: (count: number): string =>
      count === 1 ? '1 modification · 1 écriture' : `${n(count)} modifications · 1 écriture`,
    google: {
      allow: 'Autoriser l’accès et enregistrer en 1 écriture',
      allowAccess: 'Autoriser l’accès',
      connecting: 'Ouverture de Google…',
      failures: {
        consent: 'Vous devez autoriser l’accès. Rien n’a été enregistré.',
        permission: 'Ce compte Google ne peut pas écrire dans ce document. Rien n’a été enregistré.',
        unavailable:
          'L’enregistrement avec un compte Google n’est pas disponible dans cette version. Rien n’a été enregistré.',
        uncertain:
          'Firexport n’a pas pu savoir si l’enregistrement a atteint Google. Vérifiez le document, puis recommencez avec les dernières valeurs.',
        other: 'Google a refusé l’enregistrement. Rien n’a été enregistré.',
      },
    },
  },

  /** `panelGoTo`, further down: going to a document by ID in Panel view (firestore/PanelGoTo.tsx). */
  docRename: {
    menuItem: 'Modifier l’ID du document',
    title: 'Modifier l’ID du document',
    allow: 'Autoriser l’accès et modifier l’ID du document',
    newId: 'Nouvel ID du document',
    problems: {
      empty: 'Saisissez un ID de document',
      slash: 'Un ID de document ne peut pas contenir /',
      dots: 'Un ID de document ne peut pas être . ni ..',
      reserved: 'Les ID qui commencent et finissent par __ sont réservés',
      too_long: 'Un ID de document fait au plus 1 500 octets',
    },
    change: 'Modifier l’ID',
    scanning: (count: number): string =>
      `Lecture de ce document et de ses sous-collections… ${count === 1 ? '1 document' : `${n(count)} documents`}`,
    renaming: 'Modification de l’ID…',
    moveSummary: (documents: number, collections: number): string =>
      `${n(documents)} documents seront déplacés : celui-ci et tout le contenu de ${collections === 1 ? 'sa sous-collection' : `ses ${n(collections)} sous-collections`}.`,
    cost: (writes: number, reads: number): string =>
      `${n(writes)} écritures · ${reads === 1 ? '1 lecture' : `${n(reads)} lectures`} pour vérifier`,
    confirm: 'Déplacer',
    stops: {
      missing:
        'Ce document n’existe pas : il a été supprimé, ou il ne reste que ses sous-collections. Rien n’a été modifié.',
      tooMany: (limit: number) =>
        `Plus de ${n(limit)} documents seraient déplacés. Firexport en déplace au plus ${n(limit)} en une écriture : rien n’a été modifié.`,
      tooLarge: 'Les documents à déplacer dépassent ce qu’une écriture peut contenir (10 Mio) : rien n’a été modifié.',
      exists: 'Un document existe déjà au nouvel ID (ou en dessous). Rien n’a été modifié.',
      stale: 'Les documents ont changé après leur lecture par Firexport. Rien n’a été modifié ; réessayez.',
    },
    scanFailed: 'Firexport n’a pas pu lire ce document et ses sous-collections. Rien n’a été modifié.',
    failures: {
      consent: 'Vous devez autoriser l’accès. Rien n’a été modifié.',
      permission: 'Ce compte Google ne peut pas déplacer ce document. Rien n’a été modifié.',
      unavailable: 'L’écriture avec un compte Google n’est pas disponible dans cette version. Rien n’a été modifié.',
      uncertain:
        'Firexport n’a pas pu savoir si la modification a atteint Google. Vérifiez la console avant de réessayer.',
      other: 'Google a refusé la modification. Rien n’a été modifié.',
    },
    accountUnknown:
      'Firexport n’a pas pu savoir quel compte est connecté à la console. Actualisez la page, puis réessayez.',
    unavailable: 'Modifier un ID de document nécessite un compte Google, qui n’est pas disponible dans cette version.',
  },

  collectionRename: {
    menuItem: 'Modifier l’ID de la collection',
    title: 'Modifier l’ID de la collection',
    allow: 'Autoriser l’accès et modifier l’ID de la collection',
    newId: 'Nouvel ID de la collection',
    problems: {
      empty: 'Saisissez un ID de collection',
      slash: 'Un ID de collection ne peut pas contenir /',
      dots: 'Un ID de collection ne peut pas être . ni ..',
      reserved: 'Les ID qui commencent et finissent par __ sont réservés',
      too_long: 'Un ID de collection fait au plus 1 500 octets',
    },
    change: 'Modifier l’ID',
    scanning: (count: number): string =>
      `Lecture de cette collection… ${count === 1 ? '1 document' : `${n(count)} documents`}`,
    renaming: 'Modification de l’ID…',
    moveSummary: (documents: number, collections: number): string =>
      collections === 0
        ? `${n(documents)} documents seront déplacés.`
        : `${n(documents)} documents seront déplacés, y compris ceux de ${collections === 1 ? '1 sous-collection' : `${n(collections)} sous-collections`}.`,
    cost: (writes: number, reads: number): string =>
      `${n(writes)} écritures · ${reads === 1 ? '1 lecture' : `${n(reads)} lectures`} pour vérifier`,
    confirm: 'Déplacer',
    batched: (limit: number): string =>
      `Il y a plus de ${n(limit)} documents : ils seront déplacés par lots. Si l’opération s’arrête en cours, certains documents restent sous l’ancien ID.`,
    confirmBatched: 'Déplacer par lots',
    moving: (count: number): string => `${count === 1 ? '1 document déplacé' : `${n(count)} documents déplacés`}…`,
    stop: 'Arrêter',
    stopping: 'Arrêt…',
    halted: (count: number): string =>
      `Arrêté après avoir déplacé ${count === 1 ? '1 document' : `${n(count)} documents`}.`,
    resume: 'Continuer le déplacement',
    merge: 'Fusionner',
    stops: {
      missing: 'Cette collection ne contient aucun document. Rien n’a été modifié.',
      exists: 'La collection au nouvel ID contient déjà des documents. Rien n’a été modifié.',
      stale: 'Les documents ont changé après leur lecture par Firexport. Rien n’a été modifié ; réessayez.',
    },
    halts: {
      exists: 'Un document avec le même ID existe déjà sous le nouvel ID.',
      stale: 'Les documents ont continué de changer après leur lecture par Firexport.',
      scan: 'Firexport n’a pas pu lire le reste de la collection.',
      consent: 'Vous devez autoriser l’accès.',
      permission: 'Ce compte Google ne peut pas déplacer cette collection.',
      unavailable: 'L’écriture avec un compte Google n’est pas disponible dans cette version.',
      uncertain: 'Firexport n’a pas pu savoir si la dernière écriture a atteint Google.',
      other: 'Google a refusé la modification.',
    },
    scanFailed: 'Firexport n’a pas pu lire cette collection. Rien n’a été modifié.',
    failures: {
      consent: 'Vous devez autoriser l’accès. Rien n’a été modifié.',
      permission: 'Ce compte Google ne peut pas déplacer cette collection. Rien n’a été modifié.',
      unavailable: 'L’écriture avec un compte Google n’est pas disponible dans cette version. Rien n’a été modifié.',
      uncertain:
        'Firexport n’a pas pu savoir si la modification a atteint Google. Vérifiez la console avant de réessayer.',
      other: 'Google a refusé la modification. Rien n’a été modifié.',
    },
    accountUnknown:
      'Firexport n’a pas pu savoir quel compte est connecté à la console. Actualisez la page, puis réessayez.',
    unavailable:
      'Modifier un ID de collection nécessite un compte Google, qui n’est pas disponible dans cette version.',
  },

  docHistory: {
    button: 'Historique du document : voir et restaurer les versions précédentes',
    title: 'Historique du document',
    allow: 'Autoriser l’accès et voir l’historique du document',
    accountUnknown:
      'Firexport n’a pas pu savoir quel compte est connecté à la console. Actualisez la page, puis réessayez.',
    unavailable: 'L’historique du document nécessite un compte Google, qui n’est pas disponible dans cette version.',
    olderLocked: 'Il existe des versions plus anciennes.',
    unlockOlder: 'Voir avec Pro',
    pitr: {
      enabled: 'Vous pouvez restaurer les 7 derniers jours.',
      disabled: 'Vous ne pouvez restaurer que la dernière heure.',
    },
    enablePitr: 'Activer 7 jours',
    loading: 'Lecture des versions…',
    searching: 'Recherche de la dernière version avant la suppression…',
    now: 'Maintenant',
    deletedNow: 'N’existe plus',
    perMinute: 'par minute',
    perMinuteNote:
      'Au-delà d’une heure, Firestore conserve une version par minute : la dernière écriture de cette minute.',
    created: (time: string) => `Créé le ${time}`,
    noOlder: 'Aucune version plus ancienne n’est conservée.',
    loadMore: 'Charger les versions plus anciennes',
    jumpLabel: 'Aller à une date',
    jump: 'Aller',
    jumped: (time: string) => `Versions au ${time} et avant`,
    jumpMissing: 'Le document n’existait pas à ce moment-là.',
    jumpOutOfRange: 'Ce moment est en dehors de l’historique conservé.',
    deletedBetween: (from: string, to: string) => `Supprimé entre le ${from} et le ${to}.`,
    deletedNotFound:
      'Firexport n’a pas trouvé ce document dans l’historique conservé. Si vous savez à peu près quand il existait, allez à ce moment-là.',
    pickVersion: 'Choisissez une version pour la comparer au document actuel.',
    sameAsNow: 'Identique à maintenant.',
    changeKinds: {
      added: 'Revient',
      removed: 'Disparaît',
      changed: 'Change',
    },
    changes: (count: number): string =>
      count === 1 ? `Restaurer cette version modifie 1 champ` : `Restaurer cette version modifie ${n(count)} champs`,
    showJson: 'Cette version en JSON',
    restoreDocument: 'Restaurer cette version',
    recreate: 'Recréer à partir de cette version',
    restoreFields: (count: number): string => (count === 1 ? `Restaurer 1 champ` : `Restaurer ${n(count)} champs`),
    confirmDocument: (time: string) =>
      `Remplacer tout le document par la version du ${time} ? Les champs absents de cette version sont supprimés.`,
    confirmFields: (count: number, time: string): string =>
      count === 1
        ? `Restaurer 1 champ à la version du ${time} ? Les autres champs ne changent pas.`
        : `Restaurer ${n(count)} champs à la version du ${time} ? Les autres champs ne changent pas.`,
    confirmRecreate: (time: string) => `Recréer ce document à partir de la version du ${time} ?`,
    keeps:
      'Les sous-collections ne sont pas touchées. Une restauration est une nouvelle version : vous pouvez l’annuler depuis cet historique.',
    confirm: 'Restaurer',
    restoring: 'Restauration…',
    restored: 'Restauré. La console se met à jour d’elle-même.',
    reads: (count: number): string => (count === 1 ? `1 lecture` : `${n(count)} lectures`),
    stale: 'Le document a changé après sa lecture par Firexport. Rien n’a été restauré ; rechargez l’historique.',
    reload: 'Recharger l’historique',
    failures: {
      consent: 'Vous devez autoriser l’accès. Rien n’a été restauré.',
      permission: 'Ce compte Google ne peut pas écrire dans ce document. Rien n’a été restauré.',
      unavailable: 'L’écriture avec un compte Google n’est pas disponible dans cette version. Rien n’a été restauré.',
      uncertain:
        'Firexport n’a pas pu savoir si la restauration a atteint Google. Vérifiez le document avant de réessayer.',
      other: 'Google a refusé la restauration. Rien n’a été restauré.',
    },
    readFailures: {
      consent: 'Vous devez autoriser l’accès.',
      permission: 'Ce compte Google ne peut pas lire l’historique de ce document.',
      unavailable: 'La lecture avec un compte Google n’est pas disponible dans cette version.',
      uncertain: 'Firexport n’a pas pu lire l’historique de ce document.',
      other: 'Firexport n’a pas pu lire l’historique de ce document.',
    },
  },

  panelGoTo: {
    button: (collectionId: string) => `Accéder à un document de ${collectionId} par son ID`,
    title: 'Accéder au document',
    placeholder: 'Collez ou saisissez un ID de document',
    enterHint: 'Appuyez sur Entrée pour accéder à cet ID, qu’il figure ou non dans la liste ci-dessous.',
    loaded: 'Chargés dans cette collection',
    loadedCount: (count: string) => `Chargés dans cette collection (${count})`,
    loadedOf: (shown: number, count: string) => `Chargés dans cette collection (${n(shown)} sur ${count})`,
    noMatch: 'Aucun document chargé ne correspond — Entrée y accède quand même.',
    openToPreview: 'Ouvrez cette collection pour afficher un aperçu de ses ID.',
  },

  panelListFields: {
    button: (collectionId: string) => `Afficher les valeurs des champs dans la liste de ${collectionId}`,
    title: 'Champs dans la liste',
    count: (selected: number, max: number) => `${n(selected)}/${n(max)}`,
    placeholder: 'Rechercher un champ',
    noFields: 'Aucun champ chargé',
    noMatch: 'Aucun champ correspondant',
  },

  quickQuery: {
    title: 'Requêtes rapides',
    newTitle: 'Nouvelle requête rapide',
    editTitle: 'Modifier la requête rapide',
    edit: 'Modifier',
    editNamed: (name: string) => `Modifier ${name}`,
    collection: 'Collection',
    run: 'Exécuter',
    value: 'Valeur',
    listPlaceholder: 'a, b, c',
    badValue: 'Cette valeur ne correspond pas au type de ce filtre.',
    freeUsed: (used: number, limit: number) => `${n(used)} sur ${n(limit)} ${limit === 1 ? 'gratuite' : 'gratuites'}`,
    failed: {
      blocked: 'Cette requête rapide ne peut pas s’exécuter ici.',
      panel: 'Impossible de remplir le filtre de la console. Réessayez ou réglez-le à la main.',
      noScope: 'Exécutez d’abord le générateur de requêtes sur une collection.',
      noCollection: 'Saisissez la collection sur laquelle l’exécuter.',
      editorWrite: 'Impossible d’écrire dans l’éditeur de requêtes.',
      runButton:
        'La requête est dans l’éditeur, mais le bouton Exécuter de la console est introuvable. Lancez-la depuis l’éditeur.',
      runDisabled:
        'La requête est dans l’éditeur, mais le bouton Exécuter de la console est désactivé. Lancez-la depuis l’éditeur dès qu’il sera actif.',
    },
    block: {
      panel_no_field: 'Le filtre du panneau a besoin d’un champ pour filtrer ou trier.',
      panel_many: 'Le filtre du panneau accepte un seul champ, avec une condition ou un tri.',
      panel_null: 'Le filtre du panneau ne peut pas comparer avec null.',
      panel_sort: 'Le filtre du panneau ne peut pas trier avec cette condition.',
      panel_values: 'Le filtre du panneau accepte jusqu’à 10 valeurs.',
      panel_document_id: 'Le filtre du panneau ne peut pas filtrer par ID de document.',
      builder_values:
        'Le générateur de requêtes accepte jusqu’à 10 valeurs not-in et jusqu’à 30 combinaisons de valeurs in et array-contains-any.',
      builder_combo:
        'Le générateur de requêtes accepte un seul filtre not-in ou !=, et not-in ne peut pas être combiné avec in, array-contains-any ou !=.',
      mongo_array: 'Pas en mode compatibilité MongoDB (pas d’array-contains).',
      mongo_dollar: 'Pas en mode compatibilité MongoDB (un nom de champ ne peut pas commencer par $).',
    },
    worksIn: 'Fonctionne dans',
    surfaces: {
      panel: 'Filtre de la vue en panneau',
      builder: 'Générateur de requêtes',
      editor: 'Éditeur de requêtes',
    },
    name: 'Nom',
    namePlaceholder: 'Plus récents d’abord',
    askGemini: 'Demander à Gemini',
    geminiPrompt: (query: string) =>
      `Donnez un nom au bouton de cette requête rapide Firestore. En voyant le bouton, on doit comprendre tout de suite ce qu’il affiche : des mots simples, comme ceux qu’une personne choisirait, de 1 à 3 mots. Ne reprenez pas les noms de champs, les opérateurs ni des mots comme croissant, décroissant, tri ou filtre ; dites naturellement ce que signifie la condition. Le bouton n’apparaît que dans cette collection, inutile donc de la nommer. Par exemple : updatedAt décroissant → Modifiés récemment, createdAt décroissant avec limite 10 → 10 plus récents, qty < 5 → Stock faible, deletedAt != null → Supprimés, status == "paid" → Payés, un e-mail saisi à chaque exécution → Chercher par e-mail. Répondez uniquement par le nom.\n\n${query}`,
    geminiWaiting: 'En attente de Gemini…',
    geminiSetup: 'Configurez Gemini dans Firebase',
    geminiNoPermission: 'Pas d’autorisation pour utiliser Gemini dans ce projet',
    geminiFailed: 'Impossible d’ouvrir Gemini',
    nameFailed: 'Impossible de la nommer',
    nameByAi: 'Nommée par Gemini',
    geminiAutoSendOffer: 'Envoyer les questions automatiquement ?',
    geminiAutoSendYes: 'Oui',
    geminiAutoSendNo: 'Non',
    geminiAutoSendWhere: 'Vous pouvez l’activer dans la fenêtre Firexport, sous Paramètres › Gemini',
    questionPlaceholder: 'Que cherchez-vous ?',
    questionSend: 'Demander à Gemini',
    questionStop: 'Arrêter',
    questionFailed: 'Impossible d’en faire une requête',
    saveCurrent: 'Enregistrer le filtre actuel',
    questionPrompt: {
      intro: 'Transformez la demande ci-dessous en une seule requête Firestore.',
      collection: (id: string) => `Collection : ${id}`,
      fields: (list: string) => `Champs vus dans cette collection : ${list}`,
      shape: 'Répondez avec un seul objet JSON dans un bloc de code, de cette forme :',
      ops: 'op est l’un de ==, !=, <, <=, >, >=, in, not-in, array-contains, array-contains-any. Pour in, not-in et array-contains-any, value est une liste.',
      values: 'Une valeur ne peut être qu’une chaîne, un nombre, true, false ou null — pas de dates ni d’heures.',
      documentId: (field: string) => `L’ID du document est le champ ${field}.`,
      omit: 'Omettez les filters, sorts ou limit inutiles. Tous les filters sont combinés avec AND.',
      panel:
        'Un seul champ : un filtre dessus, ou un tri dessus. Un filtre avec ==, !=, in, not-in, array-contains ou array-contains-any ne peut pas être trié. null et l’ID du document ne sont pas possibles.',
      mongo:
        'array-contains et array-contains-any ne sont pas possibles, et un nom de champ ne peut pas commencer par $.',
      decline: 'Si la demande ne peut pas s’écrire ainsi, répondez en une phrase pourquoi, au lieu du JSON.',
      request: (text: string) => `Demande : ${text}`,
    },
    filters: 'Filtres',
    field: 'Champ',
    operator: 'Opérateur',
    type: 'Type',
    askedValue: 'Demandée à l’exécution',
    ask: 'Demander',
    askHint: 'Laissez la valeur vide et saisissez-la à chaque exécution de cette requête rapide',
    addFilter: 'Ajouter un filtre',
    removeFilter: 'Supprimer le filtre',
    sorts: 'Tri',
    direction: 'Ordre',
    asc: 'Croissant',
    desc: 'Décroissant',
    addSort: 'Ajouter un tri',
    removeSort: 'Supprimer le tri',
    limit: 'Limite',
    limitPlaceholder: (count: number) => `${n(count)} par défaut`,
    emptyDraft: 'Ajoutez un filtre, un tri ou une limite.',
    fixMarked: 'Remplissez les champs signalés.',
    saveError: 'Échec de l’enregistrement. Réessayez.',
    goneError: 'Cette requête rapide a été supprimée dans un autre onglet, elle n’a donc pas été enregistrée.',
    freeFull: (limit: number) =>
      limit === 1
        ? 'Votre requête rapide gratuite est déjà utilisée.'
        : `Les ${n(limit)} requêtes rapides gratuites sont toutes utilisées.`,
    elsewhere: (list: string, more: number) =>
      `Ailleurs : ${list}${more > 0 ? ` et ${n(more)} ${more > 1 ? 'autres' : 'autre'}` : ''}.`,
    listJoiner: ', ',
    elsewhereTitle: 'Dans d’autres collections, projets et bases de données',
    runsNowhere:
      'Elle ne peut s’exécuter nulle part dans cette base de données, elle ne peut donc pas être enregistrée. Corrigez ce que signale « Fonctionne dans ».',
    remove: 'Supprimer',
    removeConfirm: 'La supprimer ?',
  },

  /**
   * The Console usage tab at the end of the Firestore tab bar (firestore/ReadMeterTab.tsx; `Read meter` until
   * 2026-12-11).
   */
  readMeterTab: {
    label:
      'Utilisation de la console — lectures, écritures et suppressions Firestore de cette console (s’ouvre dans un nouvel onglet)',
    text: 'Utilisation de la console',
  },

  queryExplain: {
    title: 'Résumé de l’explication de la requête',
    returned: 'Renvoyés',
    reads: 'Lectures facturées',
    serverTime: 'Temps serveur',
    milliseconds: (ms: number) =>
      `${ms < 1 ? ms.toLocaleString(INTL, { maximumFractionDigits: 1 }) : n(Math.round(ms))} ms`,
    readsEquals: (reads: number) => `${n(reads)} ${reads > 1 ? 'lectures' : 'lecture'} =`,
    documents: (count: number) => `${n(count)} ${count > 1 ? 'documents' : 'document'}`,
    indexEntries: (entries: number, reads: number) =>
      `${n(entries)} ${entries > 1 ? 'entrées' : 'entrée'} d’index (${n(reads)} ${reads > 1 ? 'lectures' : 'lecture'}, 1 par tranche de ${n(1000)})`,
    minimumCharge: (count: number) => `frais minimum ${n(count)}`,
    billingDetails: 'Détails de facturation',
    billingItem: (key: string, value: number) => `${key} ${n(value)}`,
    indexEntriesScanned: 'Entrées d’index analysées',
    documentsScanned: 'Documents analysés',
    perResult: (ratio: number) =>
      `${ratio.toLocaleString(INTL, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} entrées d’index analysées par résultat`,
    indexesUsed: 'Index utilisés',
    collectionId: 'ID de collection',
    indexedFields: 'Champs indexés',
    queryScope: 'Portée de la requête',
    indexKind: 'Type',
    kindAutomatic: 'Automatique',
    kindComposite: 'Composite',
    helpAbout: (topic: string) => `En savoir plus sur ${topic}`,
    helpFields:
      'Chaque champ est trié ↑ par ordre croissant ou ↓ décroissant. L’ID du document (__name__) est ajouté automatiquement à la fin de l’index pour que chaque entrée soit unique.',
    helpScope:
      'Un index de portée collection sert aux requêtes dans une seule collection. Un index de portée groupe de collections sert aux requêtes sur toutes les collections ayant le même ID.',
    helpAutomatic:
      'Firestore crée automatiquement un index à champ unique pour chaque champ. Ils n’ont pas d’ID d’index et se gèrent dans les paramètres d’indexation automatique de l’onglet Index de la console.',
    documentId: 'ID du document',
    ascending: 'croissant',
    descending: 'décroissant',
    scopeCollection: 'Collection',
    scopeCollectionGroup: 'Groupe de collections',
    scopeIncludesAncestors: 'Inclut les ancêtres',
    usedTogether: (count: number) => `${n(count)} index ont été utilisés ensemble`,
  },

  pipelineExplain: {
    readUnits: 'Unités de lecture',
    latency: 'Latence',
    dataRead: 'Données lues',
    rowsScanned: 'Lignes analysées',
    tree: 'Arbre d’exécution',
    node: 'Nœud',
    recordsReturned: 'Lignes renvoyées',
    localTime: 'Temps propre',
    scanned: (count: number) => `${n(count)} ${count > 1 ? 'analysées' : 'analysée'}`,
    helpTree:
      'Les nœuds du bas lisent le stockage, puis les lignes remontent jusqu’au nœud du haut, qui renvoie le résultat. Le temps propre est le temps passé dans ce seul nœud, sans les nœuds du dessous.',
    helpReadUnits:
      'L’édition Enterprise facture les lectures en unités de lecture : une par tranche de 4 Kio de données lues. Les entrées d’index et les documents sont comptés séparément.',
    nodes: {
      TableScan: 'Analyse toute la collection sans index. Son coût augmente avec la taille de la collection.',
      SequentialScan: 'Lit une plage continue d’un index.',
      SeekingScan: 'Lit plusieurs plages séparées d’un index.',
      UniqueScan: 'Lit une plage d’un index et supprime les doublons en mémoire.',
      IndexSeek: 'Recherche des plages d’index avec des valeurs connues seulement à l’exécution.',
      Fetch: 'Lit les documents complets des entrées d’index qu’il reçoit.',
      Filter: 'Ne transmet que les lignes qui correspondent à une expression.',
      Compute: 'Évalue des expressions et stocke les résultats dans des variables.',
      MajorSort: 'Trie toutes les lignes en mémoire. Avec une limite, ne garde que les premières.',
      HashAggregate: 'Regroupe et agrège les lignes en mémoire.',
      StreamAggregate: 'Agrège les lignes un groupe à la fois, quand elles arrivent groupées.',
      Limit: 'Ne transmet que les premières lignes, jusqu’à la limite.',
      Offset: 'Ignore un nombre fixe de lignes.',
    },
  },

  explainView: {
    title: 'Affichage',
    raw: 'Brut',
    split: 'Partagé',
    visual: 'Visuel',
    rawHint: 'Voir la sortie de la console telle quelle',
    splitHint: 'Voir la carte de résumé au-dessus de la sortie brute',
    visualHint: 'Voir seulement la carte de résumé',
    current: (view: string) => `Affichage : ${view}`,
  },

  resultChart: {
    button: 'Graphique',
    kindsTitle: 'Type de graphique',
    kinds: {
      bar: 'Barres',
      line: 'Courbes',
      area: 'Aires',
      donut: 'Anneau',
      scatter: 'Nuage de points',
      kpi: 'Nombre',
      histogram: 'Histogramme',
    },
    stackedArea: 'Aires empilées',
    stackedBar: 'Barres empilées',
    groupedBar: 'Barres groupées',
    reset: 'Réinitialiser',
    copyPng: 'Copier en PNG',
    savePng: 'Enregistrer en PNG',
    saveSvg: 'Enregistrer en SVG',
    copyData: 'Copier les données',
    basis: (count: number, clock: string): string =>
      `${n(count)} ${count === 1 ? 'résultat' : 'résultats'} · exécutée à ${clock}`,
    basisUpdated: (count: number, clock: string): string =>
      `${n(count)} ${count === 1 ? 'résultat' : 'résultats'} · mis à jour à ${clock}`,
    limitReached: (limit: number) => `limit ${n(limit)} atteint`,
    rowCount: 'Nombre',
    aggOf: {
      sum: (column: string) => `Somme de ${column}`,
      avg: (column: string) => `Moyenne de ${column}`,
      count: (column: string) => `Nombre de ${column}`,
      countDistinct: (column: string) => `Valeurs uniques de ${column}`,
      min: (column: string) => `Minimum de ${column}`,
      max: (column: string) => `Maximum de ${column}`,
    },
    by: {
      hour: 'par heure',
      day: 'par jour',
      week: 'par semaine',
      month: 'par mois',
      quarter: 'par trimestre',
      year: 'par an',
    },
    byColumn: (column: string) => `par ${column}`,
    histogramOf: (column: string) => `Nombre par ${column}`,
    bins: (count: number): string => `${n(count)} ${count === 1 ? 'intervalle' : 'intervalles'}`,
    titleOf: (values: string, by: string) => `${values}, ${by}`,
    countBasis: 'Par nombre',
    topGrouped: (shown: number, rest: number) => `Top ${n(shown)} · ${n(rest)} de plus dans Autres`,
    topCut: (shown: number, rest: number) => `Top ${n(shown)} · ${n(rest)} de plus exclus`,
    downsampled: (points: number) => `Réduit à ${n(points)} points par série`,
    sampled: (points: number) => `Réduit à ${n(points)} points`,
    excluded: (count: number): string =>
      count === 1 ? '1 valeur d’un autre type exclue' : `${n(count)} valeurs d’un autre type exclues`,
    negatives: (count: number): string =>
      count === 1 ? '1 valeur négative exclue' : `${n(count)} valeurs négatives exclues`,
    dropped: {
      x: (column: string) => `Champ ${column} absent : axe X retiré`,
      y: (column: string) => `Champ ${column} absent : valeur retirée`,
      series: (column: string) => `Champ ${column} absent : répartition retirée`,
    },
    nothing: 'Aucun champ à représenter',
    emptyValue: '(sans valeur)',
    other: 'Autres',
    total: 'Total',
    quarter: (quarter: number) => `T${quarter}`,
    quarterOfYear: (year: number, quarter: number) => `T${quarter} ${year}`,
    panel: {
      x: 'Axe X',
      timeUnit: 'Unité de temps',
      value: 'Valeur',
      agg: 'Agrégation',
      series: 'Répartition',
      sort: 'Tri',
      top: 'Afficher',
      stack: 'Empilement',
      bins: 'Intervalles',
      auto: 'Auto',
      none: 'Aucun',
      units: { hour: 'Heure', day: 'Jour', week: 'Semaine', month: 'Mois', quarter: 'Trimestre', year: 'Année' },
      aggs: {
        sum: 'Somme',
        avg: 'Moyenne',
        count: 'Nombre',
        countDistinct: 'Nombre unique',
        min: 'Minimum',
        max: 'Maximum',
      },
      sorts: { x: 'Ordre de X', xDesc: 'Ordre de X inversé', asc: 'Valeur croissante', desc: 'Valeur décroissante' },
      topOf: (count: number) => `Top ${n(count)}`,
      stacks: { stacked: 'Empilé', percent: 'Empilé à 100 %' },
      axis: 'Axe',
      orientation: 'Orientation',
      vertical: 'Verticale',
      horizontal: 'Horizontale',
      logScale: 'Échelle logarithmique',
      zeroBase: 'Commencer à 0',
      display: 'Affichage',
      showValues: 'Étiquettes de valeur',
      legend: 'Légende',
      legends: { top: 'En haut', right: 'À droite', hidden: 'Masquée' },
      title: 'Titre',
      axisNames: 'Noms des axes',
    },
    gemini: 'Suggestion de Gemini',
    geminiUndo: 'Annuler',
    geminiFailed: 'Impossible de lire la suggestion de Gemini',
    originals: {
      allow: 'Autoriser l’accès et tracer avec les originaux',
      withOriginals: 'Tracer avec les originaux',
      asIs: 'Tracer tel quel',
    },
    prompt: {
      intro: 'Suggère le meilleur graphique pour ce résultat de requête Firestore.',
      collection: (collectionId: string) => `Collection : ${collectionId}`,
      query: (outline: string) => `Requête : ${outline}`,
      question: (text: string) => `Demande à l’origine de la requête : ${text}`,
      rows: (count: number) => `Lignes : ${n(count)}`,
      columns: 'Colonnes (nom | type | sens | valeurs | distinctes | vides) :',
      candidates: 'Graphiques choisis par les règles :',
      shape: 'Réponds avec un seul objet JSON dans un bloc de code, sous cette forme :',
      useColumns: 'Utilise uniquement les noms de colonnes listés ci-dessus.',
      pick: 'Mets dans candidateId l’ID d’un des graphiques ci-dessus s’il est le meilleur ; sinon mets null.',
      rationale: 'Écris rationale en une phrase courte en français.',
    },
  },

  /** `popup`, further down: the toolbar popup (entrypoints/popup/). */
  cloudBackup: {
    restored: (count: number): string =>
      count === 1
        ? '1 requête rapide restaurée depuis le cloud.'
        : `${n(count)} requêtes rapides restaurées depuis le cloud.`,
    restoredAndOn: (count: number): string =>
      `Connexion effectuée · ${count === 1 ? '1 requête rapide restaurée' : `${n(count)} requêtes rapides restaurées`} avec vos paramètres`,
    turnedOn: 'Connexion effectuée · paramètres restaurés',
    startedSaving: 'Connexion effectuée · paramètres mémorisés',
    allowButton: 'Se connecter et mémoriser les paramètres',
    allowing: 'Ouverture de Google…',
    allowFailed: 'Connexion impossible. Réessayez.',
  },

  news: {
    title: 'Actualités',
    kinds: { feature: 'Nouveau', notice: 'Info' },
    view: 'Voir',
    unseen: 'Non lu',
    items: {
      featureSwitches: 'Activer ou désactiver chaque fonctionnalité',
      explainGemini: 'Demander à Gemini l’explication de la requête',
      scriptExplain: 'Lectures et index de chaque requête du script',
      jsQuery: 'Scripts dans la console',
      resultChart: 'Résultats de requête en graphiques',
      freePlanOneProject: 'Free offre désormais toutes les fonctionnalités dans 1 projet actif',
      queryInWords: 'Requête avec vos propres mots',
      consoleUsage: 'L’utilisation de la console compte aussi les écritures et les suppressions',
      quickQueryAutoName: 'Les requêtes rapides se nomment toutes seules',
    },
  },

  popup: {
    settings: 'Paramètres',
    readMeter: 'Utilisation de la console',
    changelog: 'Nouveautés',
    checkForUpdates: 'Rechercher des mises à jour',
    updateChecking: 'Vérification…',
    upToDate: (version: string) => `${version} · À jour`,
    updating: (version: string) => (version ? `Mise à jour vers ${version}…` : 'Mise à jour…'),
    updateThrottled: 'Réessayez plus tard',
    updateFailed: 'Échec de la vérification',
    feedback: 'Envoyer un commentaire',
    feedbackLead: 'Un bug, une idée ou une question ? Votre message arrive directement au développeur.',
    feedbackKindLegend: 'Sujet',
    feedbackKinds: { bug: 'Bug', idea: 'Idée', question: 'Question', other: 'Autre' },
    feedbackMessage: 'Message',
    feedbackMessagePlaceholder: 'Que s’est-il passé, ou qu’est-ce qui vous aiderait ?',
    feedbackEmailLabel: 'Votre e-mail, seulement si vous souhaitez une réponse',
    feedbackEmailPlaceholder: 'vous@exemple.com',
    feedbackAttached: 'Votre version de Firexport, votre navigateur et un identifiant d’installation sont joints.',
    feedbackSend: 'Envoyer',
    feedbackSending: 'Envoi…',
    feedbackThanksTitle: 'Merci',
    feedbackThanksBody:
      'Votre message est arrivé au développeur. Si vous avez laissé un e-mail, la réponse vous y parviendra.',
    feedbackFailed: 'Votre message n’a pas été envoyé. Réessayez, ou écrivez à {email}.',
    feedbackOrEmail: 'Vous préférez l’e-mail ? {email}',
    features: {
      title: 'Ajouts à la console Firebase',
      copyJson: 'Copier en JSON',
      turnAllOn: 'Tout activer',
      off: 'Désactivé',
      pages: { rules: 'Règles', indexes: 'Index', insights: 'Insights sur les requêtes' },
      spots: {
        query: 'Générateur de requêtes · Éditeur de requêtes',
        viewSwitch: 'Sélecteur de vue',
        tabs: 'Onglets',
        users: 'Liste des utilisateurs',
      },
    },
    openConsole: 'Ouvrir la console Firebase',
    plan: 'Forfait',
    seePlans: 'Voir les forfaits',
    activateKey: 'Activer une clé',
    checkingLicense: 'Vérification de la licence',
    errorOccurred: 'Une erreur s’est produite.',
    basicBlurb: 'Toutes les fonctionnalités dans 1 projet actif. Pro fonctionne dans tous les projets.',
    advancedTier: (tier: string) => `Pro · ${tier}`,
    subscription: 'Abonnement',
    lifetime: 'À vie',
    license: 'Licence',
    activations: 'Activations',
    activationsOf: (used: number, limit: number) => `${n(used)} sur ${n(limit)}`,
    activationsUnlimited: (used: number) => `${n(used)} (sans limite)`,
    expires: 'Expiration',
    never: 'Jamais',
    activated: 'Activée le',
    deactivateConfirm: 'Désactiver la licence sur ce navigateur ? Vous pourrez la réactiver avant son expiration.',
    keepIt: 'Conserver',
    deactivating: 'Désactivation…',
    deactivate: 'Désactiver',
    useAnotherKey: 'Utiliser une autre clé',
    getLicense: 'Obtenir une licence',
    haveKey: 'J’ai une clé',
    activateTitle: 'Activer une licence',
    activateBlurb: 'Vous recevrez la clé de licence par e-mail après l’achat.',
    licenseKey: 'Clé de licence',
    pasteKey: 'Collez une clé de licence',
    activating: 'Activation…',
    activate: 'Activer',
    invalidKey: 'Clé de licence non valide',
    saved: 'Enregistré',
    saveError: 'Impossible d’enregistrer vos paramètres. Réessayez.',
    googleAccount: 'Compte Google',
    googleConnect: 'Se connecter',
    googleConnectAnother: 'Se connecter avec un autre compte',
    googleConnecting: 'Ouverture de Google…',
    googleUnavailable: 'Non disponible dans cette version.',
    googleDisconnect: 'Se déconnecter',
    googleDisconnecting: 'Déconnexion…',
    googleCancelled: 'Connexion annulée.',
    googleConnectError: 'Connexion impossible. Réessayez.',
    googleDisconnectError: 'Déconnexion impossible. Réessayez.',
    googleLoadError: 'Impossible de lire les comptes connectés. Réessayez.',
    googleSignedOut: 'Non connecté',
    googleAllowAccess: 'Autoriser l’accès',
    privacy: 'Politique de confidentialité',
    accountProjects: (count: number): string => (count === 1 ? '1 projet' : `${n(count)} projets`),
    backupIssues: {
      reconnect: 'Vous devez vous connecter.',
      deleted_elsewhere:
        'Ce qui était enregistré a été supprimé sur un autre ordinateur ; cet ordinateur a donc été déconnecté.',
      schema_newer:
        'Une version plus récente de Firexport a enregistré ceci. Mettez Firexport à jour pour continuer l’enregistrement.',
      too_large: 'Les requêtes rapides d’un projet sont trop volumineuses pour être enregistrées.',
      unreachable: 'Impossible de joindre le cloud. Firexport réessaiera après votre prochaine modification.',
      rejected: 'Le cloud a refusé l’enregistrement. Firexport réessaiera après le redémarrage du navigateur.',
    },
  },

  /** The Console usage page (entrypoints/meter/; the read meter until 2026-12-11). */
  meter: {
    crumb: 'Utilisation de la console',
    hideTab: 'Masquer l’onglet dans la console',
    showTab: 'Afficher l’onglet dans la console',
    hideTabHint:
      'Masque l’onglet Utilisation de la console parmi les onglets Firestore de la console Firebase. Le bouton Firexport de la barre d’outils ouvre toujours cette page.',
    tabHidden:
      'L’onglet Utilisation de la console est masqué dans la console Firebase. Ouvrez cette page à tout moment avec le bouton Firexport de la barre d’outils du navigateur.',
    tabShown: 'L’onglet Utilisation de la console réapparaît à la fin des onglets Firestore de la console Firebase.',
    tabToggleError: 'Impossible d’enregistrer. Réessayez.',
    title: 'Utilisation de la console',
    subtitle:
      'Lectures, écritures et suppressions Firestore de la console Firebase et de Firexport dans ce navigateur.',
    database: 'Base de données',
    period: 'Période',
    noUsage: 'Aucune utilisation pour l’instant.',
    noUsageHint: 'Ouvrez des données Firestore dans la console Firebase pour les voir ici.',
    thisTab: 'Cet onglet',
    today: 'Aujourd’hui',
    yesterday: 'Hier',
    last7Days: '7 derniers jours',
    last30Days: '30 derniers jours',
    kind: {
      reads: 'Lectures',
      writes: 'Écritures',
      deletes: 'Suppressions',
      readUnits: 'Unités de lecture',
    },
    since: (clock: string) => `Depuis ${clock}`,
    ended: (clock: string) =>
      `L’onglet de la console a été fermé ou rechargé (${clock}). Rouvrez cette page depuis cet onglet pour voir la nouvelle utilisation.`,
    otherDatabase: (label: string) => `Cet onglet a utilisé ${label}.`,
    watching: (count: number) =>
      `${n(count)} ${count > 1 ? 'requêtes en temps réel' : 'requête en temps réel'} — chaque modification est une lecture de plus`,
    liveUpdates: (count: number) => `${n(count)} ${count > 1 ? 'lectures' : 'lecture'} de mises à jour en temps réel`,
    trimmed: (clock: string) => `Des enregistrements antérieurs à ${clock} ont été supprimés pour gagner de la place.`,
    bySource: 'Par source',
    collections: 'Collections',
    collection: 'Collection',
    databaseLevel: 'Toute la base de données',
    moreCollections: (count: number) => `${n(count)} de plus`,
    source: {
      listen: 'Documents chargés et mis à jour',
      run_query: 'Exécutions du générateur de requêtes',
      document_list: 'Listes d’ID de document',
      panel_filter: 'Filtres de la vue en panneau',
      collection_list: 'Listes de collections',
      kind_query: 'Sélecteur de collections',
      write_check: 'Vérifications avant enregistrement ou suppression',
      firexport_read: 'Firexport',
      script: 'Script',
      pipeline: 'Exécutions de l’éditeur de requêtes',
      script_units: 'Script',
      write: 'Console',
      firexport_write: 'Firexport',
      script_write: 'Script',
      delete: 'Console',
      firexport_delete: 'Firexport',
      script_delete: 'Script',
    },
    sourceHint: {
      listen: 'Chaque document affiché, puis chaque modification',
      run_query: 'Chaque document du résultat, au moins 1 par exécution',
      document_list: 'Chaque ID listé par la vue en panneau',
      panel_filter: 'Chaque document correspondant, jusqu’à 301 par filtre',
      collection_list: 'Une vérification des sous-collections par document',
      kind_query: 'La liste des collections du générateur de requêtes',
      write_check: 'Le document avant l’enregistrement, les sous-documents avant la suppression',
      firexport_read: 'Historique, modifications et changements d’ID',
      script: 'Chaque document lu par le code',
      pipeline: 'Unités de lecture indiquées par Firestore',
      script_units: 'Unités de lecture indiquées par Firestore',
      write: 'Enregistrer des documents et des champs, supprimer des champs',
      firexport_write: 'Importations, modifications et changements d’ID',
      script_write: 'Chaque document écrit par le code',
      delete: 'Supprimer des documents, sous-documents compris',
      firexport_delete: 'Changements d’ID',
      script_delete: 'Chaque document supprimé par le code',
    },
    howCounted: 'Mode de calcul',
    notes: {
      estimate: 'Une estimation selon les règles de facturation de Firestore.',
      scope:
        'Uniquement les onglets de la console de ce navigateur et Firexport — pas vos applications ni vos autres appareils.',
      period:
        '« Par source » et « Collections » incluent tout onglet de la console utilisé pendant la période, du début à la fin.',
      local: 'Ces enregistrements restent sur cet appareil.',
    },
    chart: (metric: string, period: string) => `${metric}, ${period}`,
    barValue: (label: string, value: number) => `${label} : ${n(value)}`,
  },

  importDialog: {
    unavailable: 'L’importation n’est pas disponible dans cette version.',
    accountTitle: 'Compte Google',
    connecting: 'Ouverture de Google…',
    account: {
      checking: 'Vérification du compte Google…',
      unknownLabel: 'Le compte connecté à la console',
      unknown: 'Impossible de savoir avec quel compte Google la console est connectée. Actualisez la page.',
      fixAbove: 'Autorisez d’abord l’accès ci-dessus.',
    },
    allowAccess: 'Autoriser l’accès',
    allowAndImport: 'Autoriser l’accès et importer',
    accountErrors: {
      load: 'Impossible de lire les comptes connectés. Rechargez la page.',
      cancelled: 'Demande d’accès annulée.',
      connect: 'Impossible d’autoriser l’accès. Réessayez.',
      other_account: 'Vous avez choisi un autre compte que celui de la console.',
    },
    dataTitle: 'Données',
    sourceFile: 'Fichier',
    sourceText: 'Coller du texte',
    chooseFile: 'Choisir un fichier',
    reading: 'Lecture…',
    dropHint:
      'ou déposez ici un fichier CSV, JSON ou JSON Lines. Les fichiers exportés avec Firexport fonctionnent tels quels.',
    pasteLabel: 'Texte à importer',
    pasteHint:
      'Collez du CSV, un tableau ou un objet JSON, ou du JSON Lines. Le format est reconnu d’après le contenu.',
    readText: 'Lire',
    pastedText: 'Texte collé',
    formats: { csv: 'CSV', json: 'Tableau JSON', 'json-map': 'JSON indexé par ID de document', jsonl: 'JSON Lines' },
    fileErrors: {
      read: 'Impossible de lire ce fichier.',
      noRows: 'Ce fichier ne contient aucun document.',
      empty: 'Ce fichier est vide.',
      tooLarge: (megabytes: number) =>
        `Les fichiers de plus de ${n(megabytes)} Mo ne peuvent pas être importés ici. Divisez le fichier et importez chaque partie.`,
      json: 'Ce n’est pas un JSON valide.',
      jsonShape:
        'Une liste d’objets était attendue, ou un objet dont les valeurs sont des objets indexés par ID de document.',
      jsonRow: (item: number) => `L’élément ${n(item)} n’est pas un objet.`,
      jsonlLine: (line: number) => `La ligne ${n(line)} n’est pas un objet JSON.`,
      csvUnterminated: 'Une cellule entre guillemets ne se termine pas.',
      csvHeaderEmpty: (column: number) => `La colonne ${n(column)} n’a pas de nom dans la première ligne.`,
      csvHeaderDuplicate: (column: string) => `Deux colonnes s’appellent ${column}.`,
      csvRowWidth: (row: number) => `La ligne ${n(row)} contient plus de cellules que la ligne d’en-tête.`,
    },
    targetTitle: 'Destination',
    runTitle: 'Importer',
    runPending: 'Une fois les données lues, vous pourrez les importer ici.',
    stop: 'Arrêter',
    stopping: 'Arrêt après ce lot…',
    progressLabel: 'Progression de l’importation',
    progress: (done: number, total: number) => `${n(done)} sur ${n(total)}`,
    written: (count: number) => (count > 1 ? `${n(count)} écrits` : `${n(count)} écrit`),
    failed: (count: number) => `${n(count)} en échec`,
    done: 'Importation terminée.',
    doneNone: (failed: number) => `Rien n’a été importé — ${n(failed)} en échec.`,
    doneWithFailures: (failed: number) => `Importation terminée, mais ${n(failed)} en échec.`,
    resume: (count: number) => `Reprendre (${count > 1 ? `${n(count)} restants` : `${n(count)} restant`})`,
    downloadReport: 'Télécharger le rapport (CSV)',
    another: 'Importer d’autres données',
    moreInReport: (count: number) => `${n(count)} de plus dans le rapport.`,
    skippedRows: (count: number) =>
      count > 1 ? `${n(count)} lignes ne seront pas importées` : `${n(count)} ligne ne sera pas importée`,
    rowLine: (row: number, id: string | null, reason: string) =>
      id === null ? `Ligne ${n(row)} : ${reason}` : `Ligne ${n(row)} (${id}) : ${reason}`,
    runErrors: {
      consent: 'Vous devez autoriser l’accès.',
      other: (detail: string) => `Google a renvoyé une erreur : ${detail}`,
    },
    closeWhileRunning: 'Arrêtez l’importation avant de fermer.',
  },

  firestoreImport: {
    button: (collectionId: string) => `Importer un fichier dans ${collectionId}`,
    title: 'Importer dans Firestore',
    fileSummary: (documents: number, fields: number) =>
      `${n(documents)} ${documents > 1 ? 'documents' : 'document'} · ${n(fields)} ${fields > 1 ? 'champs' : 'champ'}`,
    fieldsTitle: 'Champs',
    fieldsPending: 'Une fois les données lues, choisissez ici le type de chaque champ.',
    idSource: 'ID des documents',
    idAuto: 'Nouveaux ID aléatoires',
    idKey: 'Clés de l’objet JSON',
    idAutoNote: 'Chaque ligne devient un nouveau document.',
    idPathNote: 'Les ID écrits comme des chemins, par exemple /users/u1, utilisent leur dernier segment.',
    field: 'Champ',
    type: 'Type',
    example: 'Exemple',
    issues: 'Problèmes',
    typeOf: (field: string) => `Type de ${field}`,
    types: {
      auto: 'Comme dans le fichier',
      string: 'Chaîne',
      integer: 'Entier',
      double: 'Nombre (double)',
      boolean: 'Booléen',
      timestamp: 'Horodatage',
      reference: 'Référence',
      geopoint: 'Point géographique',
      bytes: 'Octets (base64)',
      skip: 'Ne pas importer',
    },
    fieldNameNotAllowed: 'Firestore n’autorise pas ce nom de champ',
    usedAsId: 'Utilisé comme ID de document',
    invalidValues: (count: number) =>
      count > 1
        ? `${n(count)} valeurs ne correspondent pas à ce type`
        : `${n(count)} valeur ne correspond pas à ce type`,
    typesNote:
      'Les types suggérés viennent des valeurs du fichier. Les horodatages peuvent être au format ISO 8601, ' +
      '« 2026-08-24 13:16:09 » dans le fuseau horaire de ce navigateur, ou en millisecondes. Les références peuvent être ' +
      'des chemins ou des noms complets et pointent vers la base de données de destination. Les valeurs dans les maps et ' +
      'les tableaux gardent leur type JSON.',
    modeTitle: 'Si un document existe déjà',
    modes: {
      create: {
        label: 'Le laisser',
        description:
          'Seuls les nouveaux documents sont créés. Les lignes dont l’ID existe déjà échouent et sont listées.',
      },
      overwrite: {
        label: 'Le remplacer',
        description: 'Le document reçoit exactement les champs du fichier. Ses autres champs sont supprimés.',
      },
      merge: {
        label: 'Le fusionner',
        description: 'Écrit les champs du fichier, y compris dans les maps, et conserve les autres champs du document.',
      },
    },
    modeAutoId: 'Les nouveaux ID aléatoires ne correspondent jamais à un document existant.',
    previewTitle: (row: number) => `Document de la ligne ${n(row)}`,
    previewId: 'ID du document',
    valueKinds: {
      string: 'chaîne',
      integer: 'entier',
      double: 'double',
      boolean: 'booléen',
      null: 'null',
      timestamp: 'horodatage',
      reference: 'référence',
      geopoint: 'point géographique',
      bytes: 'octets',
      map: 'map',
      array: 'tableau',
    },
    problems: {
      valueInvalid: (field: string, type: string) => `${field} n’est pas une valeur valide de type ${type}`,
      nestedArray: (field: string) =>
        `${field} contient un tableau directement dans un tableau, ce que Firestore n’autorise pas`,
      idMissing: 'aucun ID de document',
      idInvalid: 'Firestore n’autorise pas cet ID de document',
      idDuplicate: 'même ID de document qu’une ligne précédente',
    },
    billingNote: 'Chaque document correspond à une écriture Firestore, facturée au projet de destination.',
    billingNoteConsole:
      'Chaque document coûte une écriture Firestore, plus quelques lectures que la console fait elle-même pour vérifier l’ID et ' +
      'ouvrir le nouveau document. Comptez environ une seconde par document.',
    consoleLimits: {
      count: (limit: number, count: number) =>
        `Par la console, Firexport crée jusqu’à ${n(limit)} documents ; ces données en ont ${n(count)}.`,
      mode: 'Par la console, Firexport ne crée que de nouveaux documents.',
      value: (row: number, field: string, reason: string) =>
        `Ligne ${n(row)}, ${field} : ${reason}. La console ne peut pas le saisir exactement.`,
      reasons: {
        bytes: 'des octets',
        precision: 'une heure avec des fractions de seconde',
        number: 'NaN, Infinity ou -0',
      },
    },
    start: (count: number) => `Importer ${n(count)} ${count > 1 ? 'documents' : 'document'}`,
    cancelled: (remaining: number) =>
      `Importation arrêtée. ${remaining > 1 ? `${n(remaining)} documents n’ont pas été écrits.` : `${n(remaining)} document n’a pas été écrit.`}`,
    stopped: (remaining: number) =>
      `Importation en pause. ${remaining > 1 ? `${n(remaining)} documents n’ont pas été écrits.` : `${n(remaining)} document n’a pas été écrit.`}`,
    failedTitle: (count: number) => (count > 1 ? `${n(count)} documents en échec` : `${n(count)} document en échec`),
    doneToast: (count: number) =>
      count > 1
        ? `${n(count)} documents importés. S’ils n’apparaissent pas dans la console, rechargez la page.`
        : `${n(count)} document importé. S’il n’apparaît pas dans la console, rechargez la page.`,
    failures: {
      alreadyExists: 'un document avec cet ID existe déjà',
      notFound: 'le document n’existe pas',
      consoleRejected: 'la console n’a pas accepté ces valeurs',
    },
    runErrors: {
      permission: 'Ce compte ne peut pas écrire dans cette base de données.',
      notFound: 'Ce projet ou cette base de données est introuvable.',
      consoleNoPanel: 'Cette collection n’est plus ouverte dans la console. Rouvrez-la, puis reprenez.',
      consoleBusy: 'Une boîte de dialogue ou un éditeur de la console est ouvert. Fermez-le, puis reprenez.',
      consoleDriver: (detail: string) =>
        `Firexport n’a pas pu remplir « Ajouter un document » dans la console (${detail}). Reprenez pour réessayer.`,
      consoleIdCheck:
        'La console n’a pas fini de vérifier l’ID du document, rien n’a donc été enregistré. Reprenez pour réessayer.',
      consoleWriteFailed: (detail: string): string =>
        detail
          ? `La console n’a pas pu créer le document (« ${detail} »). Reprenez pour réessayer.`
          : 'La console n’a pas pu créer le document. Reprenez pour réessayer.',
      consoleTimeout:
        'La console n’a pas confirmé le nouveau document à temps. Reprenez : s’il a été créé, il échoue comme ID existant au ' +
        'lieu d’être écrit deux fois.',
    },
    refreshNote:
      'Si les nouveaux documents ou une nouvelle collection n’apparaissent pas dans la console, rechargez la page.',
  },

  authImport: {
    title: 'Importer des utilisateurs dans Authentication',
    formatMap: 'JSON indexé par UID',
    fileSummary: (users: number, columns: number) =>
      `${n(users)} ${users === 1 ? 'utilisateur' : 'utilisateurs'} · ${n(columns)} ${columns === 1 ? 'colonne' : 'colonnes'}`,
    fileErrors: {
      noUsers: 'Ce fichier ne contient aucun utilisateur.',
      jsonShape:
        'Une liste d’utilisateurs, un objet d’utilisateurs indexé par UID ou un objet avec une liste users est attendu.',
    },
    columnsTitle: 'Colonnes',
    columnsPending: 'Une fois les données lues, choisissez ici comment chaque colonne est importée.',
    column: 'Colonne du fichier',
    example: 'Exemple',
    field: 'Importée comme',
    issues: 'Problèmes',
    fieldOf: (column: string) => `Champ pour ${column}`,
    fields: {
      uid: 'UID de l’utilisateur',
      email: 'E-mail',
      emailVerified: 'E-mail validé',
      displayName: 'Nom à afficher',
      phoneNumber: 'Numéro de téléphone',
      photoURL: 'URL de la photo',
      disabled: 'Désactivé',
      creationTime: 'Création',
      lastSignInTime: 'Dernière connexion',
      customClaims: 'Revendications personnalisées',
      providerData: 'Fournisseurs de connexion',
      multiFactor: 'Seconds facteurs par téléphone',
      identifier: 'E-mail ou numéro de téléphone',
    },
    skip: 'Ne pas importer',
    skipReasons: {
      derived: 'Défini par Firebase',
      password_hash: 'Les hachages de mot de passe ne sont pas importés',
      console_date: 'Date de la console sans heure',
      unknown: 'Pas un champ d’utilisateur',
    },
    foldedColumns: (count: number) => `${n(count)} ${count === 1 ? 'colonne dépliée' : 'colonnes dépliées'}`,
    invalidValues: (count: number) =>
      `${n(count)} ${count === 1 ? 'valeur n’est pas valide' : 'valeurs ne sont pas valides'}`,
    notices: {
      passwords:
        'Les mots de passe ne sont pas importés. Les utilisateurs qui se connectaient avec une adresse e-mail et un ' +
        'mot de passe devront le réinitialiser.',
      passwordHash: 'Ce fichier contient des hachages de mot de passe. Ils ne sont pas importés.',
      droppedFactors: (count: number) =>
        `${n(count)} ${count === 1 ? 'utilisateur a' : 'utilisateurs ont'} un second facteur par application ` +
        'd’authentification ou par e-mail. Seuls les seconds facteurs par téléphone sont importés.',
      anonymous: (count: number) =>
        `${n(count)} ${count === 1 ? 'utilisateur n’a' : 'utilisateurs n’ont'} ni e-mail, ni téléphone, ni fournisseur ` +
        `et ${count === 1 ? 'sera créé' : 'seront créés'} comme ${count === 1 ? 'anonyme' : 'anonymes'}. Selon les ` +
        'paramètres du projet, les utilisateurs anonymes peuvent être supprimés après 30 jours.',
      localTime: 'Les heures comme « 2026-08-24 13:16:09 » sont lues dans le fuseau horaire de ce navigateur.',
      phone: (count: number) =>
        `${n(count)} ${count === 1 ? 'utilisateur a' : 'utilisateurs ont'} un numéro de téléphone. Un numéro déjà utilisé ` +
        'par un autre utilisateur de ce projet n’est pas bloqué : l’import crée un second utilisateur avec le même numéro.',
      flattenedClaims:
        'Les revendications personnalisées d’un CSV déplié peuvent perdre leur type (« 2 » devient 2, « true » devient true). ' +
        'Exportez en JSON pour le conserver.',
      missingUid: 'Choisissez la colonne qui contient l’UID de l’utilisateur.',
    },
    previewTitle: (row: number) => `Utilisateur de la ligne ${n(row)}, tel qu’il sera envoyé`,
    problems: {
      uidMissing: 'pas d’UID',
      uidInvalid: 'l’UID doit compter de 1 à 128 caractères',
      valueInvalid: (field: string) => `${field} n’est pas valide`,
      duplicateUid: 'même UID qu’une ligne précédente',
      duplicateEmail: 'même e-mail qu’une ligne précédente',
      duplicatePhone: 'même numéro de téléphone qu’une ligne précédente',
      duplicateProvider: 'même compte de fournisseur qu’une ligne précédente',
      mfaNeedsVerifiedEmail: 'un second facteur par téléphone demande un e-mail validé',
      claimsReserved: (claim: string) =>
        `les revendications personnalisées ne peuvent pas utiliser le nom réservé ${claim}`,
      claimsTooLarge: 'les revendications personnalisées dépassent 1 000 octets',
    },
    createOnlyNote:
      'Seuls de nouveaux utilisateurs sont créés. Si un UID existe déjà, cet utilisateur est ignoré et listé en échec.',
    start: (count: number) => `Importer ${n(count)} ${count === 1 ? 'utilisateur' : 'utilisateurs'}`,
    cancelled: (remaining: number) =>
      `Import arrêté. ${n(remaining)} ${remaining === 1 ? 'utilisateur n’a' : 'utilisateurs n’ont'} pas été ${remaining === 1 ? 'créé' : 'créés'}.`,
    stopped: (remaining: number) =>
      `Import en pause. ${n(remaining)} ${remaining === 1 ? 'utilisateur n’a' : 'utilisateurs n’ont'} pas été ${remaining === 1 ? 'créé' : 'créés'}.`,
    failedTitle: (count: number) => `${n(count)} ${count === 1 ? 'utilisateur en échec' : 'utilisateurs en échec'}`,
    doneToast: (count: number) => `${n(count)} ${count > 1 ? 'utilisateurs créés' : 'utilisateur créé'}.`,
    failures: {
      uidExists: 'un utilisateur avec cet UID existe déjà',
      emailExists: 'un autre utilisateur a déjà cet e-mail',
      providerExists: 'un autre utilisateur a déjà ce compte de fournisseur',
      maybeImported: 'a peut-être été créé lors d’une tentative précédente',
    },
    runErrors: {
      scope: 'Ce compte n’a pas l’autorisation Authentication.',
      permission: 'Ce compte ne peut pas créer d’utilisateurs dans ce projet.',
      serviceDisabled:
        'Selon Google, l’API Identity Toolkit est désactivée dans le projet auquel cette requête a été facturée.',
      userProject:
        'Ce compte ne peut pas utiliser le projet auquel cette requête a été facturée. Il lui faut l’autorisation ' +
        'd’y utiliser des services (serviceusage.services.use).',
      notFound: 'Ce projet est introuvable, ou Authentication n’y est pas configuré.',
    },
    refreshNote:
      'La liste des utilisateurs se recharge quand vous fermez cette fenêtre. Si les nouveaux utilisateurs ' +
      'n’apparaissent pas, cliquez sur actualiser au-dessus du tableau.',
  },

  /**
   * The builder of the Enterprise query editor (firestore/EditorBuilder.tsx, and the labels of
   * firestore/editorQuery.ts).
   */
  builder: {
    openTitle: 'Générateur de requêtes Firexport',
    open: 'Générateur de requêtes',
    title: 'Générateur de requêtes',
    mongoSyntax: 'Syntaxe MongoDB',
    pipelineSyntax: 'Syntaxe pipeline',
    source: 'Source',
    collection: 'Collection',
    everyCollection: 'Toutes les collections de cette base de données',
    collectionId: 'ID de collection',
    collectionPath: 'Chemin de la collection',
    collectionPlaceholder: 'collection',
    collectionIdPlaceholder: 'ID de collection',
    pathPlaceholder: 'collection ou chemin a/b/c',
    chooseCollection: 'Choisir une collection',
    stages: 'Étapes',
    generatedQuery: 'Requête générée',
    chooseToSee: 'Choisissez une collection pour voir la requête',
    fixToSee: (hint: string) => `${hint} — corrigez ci-dessus pour voir la requête`,
    insertError: 'Impossible d’écrire dans l’éditeur. Fermez le générateur et modifiez la requête directement.',
    undoHint: (shortcut: string) => `Remplace la requête dans l’éditeur — annulez avec ${shortcut}`,
    insert: 'Insérer dans l’éditeur',
    dragToReorder: 'Faites glisser pour réorganiser',
    moveUp: 'Monter l’étape',
    moveDown: 'Descendre l’étape',
    removeStage: 'Supprimer l’étape',
    addStage: 'Ajouter une étape',
    match: 'Correspondance',
    matchAll: 'Toutes les conditions',
    matchAny: 'Au moins une condition',
    addCondition: 'Ajouter une condition',
    sortField: 'Champ de tri',
    direction: 'Ordre',
    ascending: 'Croissant',
    descending: 'Décroissant',
    removeSortField: 'Supprimer le champ de tri',
    addSortField: 'Ajouter un champ de tri',
    documentsToSkip: 'Documents à ignorer',
    maximumDocuments: 'Nombre maximal de documents',
    documentsSkipped: 'documents ignorés',
    documentsAtMost: 'documents au maximum',
    percentageOfDocuments: 'Pourcentage de documents',
    numberOfDocuments: 'Nombre de documents',
    sampleUnit: 'Unité d’échantillon',
    unit: {
      documents: 'documents',
      percent: 'pour cent',
    },
    fieldsToKeep: 'Champs à conserver',
    fieldsToRemove: 'Champs à supprimer',
    fields: 'Champs',
    summary: 'Résumé',
    allMatchingDocuments: 'Tous les documents correspondants',
    ofField: (fn: string) => `${fn} du champ`,
    removeSummary: 'Supprimer le résumé',
    addSummary: 'Ajouter un résumé',
    groupBy: 'Grouper par',
    groupByFields: 'Champs de regroupement',
    arrayField: 'Champ de type tableau',
    eachElementInPlace: 'chaque élément à la place du tableau',
    as: 'en tant que',
    elementField: 'Champ d’élément',
    elementFieldPlaceholder: 'champ d’élément',
    indexAs: 'index en tant que',
    indexField: 'Champ d’index (facultatif)',
    optionalPlaceholder: 'facultatif',
    numberPlaceholder: 'nombre',
    fieldPlaceholder: 'champ',
    field: 'Champ',
    operator: 'Opérateur',
    valueType: 'Type de valeur',
    removeCondition: 'Supprimer la condition',
    listRule:
      'Séparez les valeurs par des virgules. Entourez une valeur de guillemets doubles pour conserver les virgules ou les espaces : "a, b", c',
    values: 'Valeurs',
    value: 'Valeur',
    localTime: (zone: string) => `Heure locale (${zone}) — écrite en UTC dans la requête`,
    hexPlaceholder: '24 chiffres hexadécimaux',
    emptyStringPlaceholder: 'chaîne vide',
    leftOutDollar: 'Exclu de la requête — un nom de champ ne peut pas commencer par $',
    removeValue: (value: string) => `Supprimer ${value}`,
    addField: 'Ajouter un champ',
    hint: {
      emptySegment: 'Partie vide dans le chemin',
      documentPath: 'Il s’agit d’un chemin de document',
      useCollectionId: 'Utilisez un ID de collection',
      dollar: 'Un nom de champ ne peut pas commencer par $',
      addCondition: 'Ajoutez une condition',
      conditionsLeftOut: (count: number) =>
        count > 1 ? `${n(count)} conditions exclues` : `${n(count)} condition exclue`,
      chooseSortField: 'Choisissez un champ de tri',
      enterNumber: 'Saisissez un nombre',
      wholeNumberFrom0: 'Utilisez un nombre entier supérieur ou égal à 0',
      wholeNumberFrom1: 'Utilisez un nombre entier supérieur ou égal à 1',
      mongoSamplesCount: 'MongoDB échantillonne un nombre de documents, pas un pourcentage',
      percentageRange: 'Utilisez un pourcentage supérieur à 0, jusqu’à 100',
      addField: 'Ajoutez un champ',
      addSummary: 'Ajoutez un résumé',
      chooseSummaryField: 'Choisissez un champ pour chaque résumé',
      nameElementField: 'Nommez le champ d’élément',
      chooseArrayField: 'Choisissez un champ de type tableau',
      stagesLeftOut: (count: number) =>
        count > 1 ? `${n(count)} étapes exclues de la requête` : `${n(count)} étape exclue de la requête`,
      partsLeftOut: (count: number) =>
        count > 1
          ? `Des parties de ${n(count)} étapes exclues de la requête`
          : 'Une partie d’une étape exclue de la requête',
    },
    sourceKind: {
      collection: 'Collection',
      collection_group: 'Groupe de collections',
      database: 'Toutes les collections',
    },
    aggregate: {
      count: 'Nombre',
      sum: 'Somme',
      avg: 'Moyenne',
      min: 'Min',
      max: 'Max',
    },
    stage: {
      where: 'Filtrer',
      sort: 'Trier',
      offset: 'Décalage',
      limit: 'Limite',
      select: 'Sélectionner des champs',
      remove: 'Supprimer des champs',
      summarize: 'Résumer',
      distinct: 'Valeurs distinctes',
      sample: 'Échantillonner',
      unnest: 'Désimbriquer un tableau',
    },
    stageDescription: {
      where: 'Conserver les documents qui remplissent les conditions',
      sort: 'Trier les documents par champ',
      offset: 'Ignorer un certain nombre de documents',
      limit: 'Conserver au plus un certain nombre de documents',
      select: 'Ne conserver que les champs choisis',
      remove: 'Supprimer les champs choisis',
      summarize: 'Nombre, somme, moyenne, min ou max, éventuellement par groupe',
      distinct: 'Une ligne par combinaison unique de champs',
      sample: 'Choisir des documents au hasard, par nombre ou par pourcentage',
      sampleMongo: 'Choisir des documents au hasard',
      unnest: 'Une ligne par élément du tableau, dans un nouveau champ',
      unnestMongo: 'Un document par élément du tableau, à la place du tableau',
    },
    /**
     * Condition operators: the symbols (`==`, `<`) and Firestore's operator names (`in`, `array-contains`) stay as they
     * are, and only the ones in words are translated.
     */
    op: {
      eq: '==',
      ne: '!=',
      lt: '<',
      lte: '<=',
      gt: '>',
      gte: '>=',
      in: 'in',
      not_in: 'not in',
      array_contains: 'array-contains',
      array_contains_any: 'array-contains-any',
      array_contains_all: 'array-contains-all',
      exists: 'existe',
      not_exists: 'n’existe pas',
      starts_with: 'commence par',
      ends_with: 'se termine par',
      contains: 'contient',
      regex: 'correspond à la regex',
    },
  },
  jsQuery: {
    entry: 'Script',
    readOnly: 'Lecture seule',
    run: 'Exécuter',
    stop: 'Arrêter',
    allowAndRun: 'Autoriser l’accès et exécuter',
    status: {
      running: 'En cours',
      done: 'Terminé',
      stopped: 'Arrêté',
      elapsed: (value: number) =>
        `${value.toLocaleString(INTL, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`,
      took: (value: number) =>
        `${value.toLocaleString(INTL, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} s`,
      reads: (count: number): string => `${n(count)} ${count === 1 ? 'lecture' : 'lectures'}`,
      readUnits: (count: number): string => `${n(count)} ${count === 1 ? 'unité de lecture' : 'unités de lecture'}`,
      writes: (count: number): string => `${n(count)} ${count === 1 ? 'écriture' : 'écritures'}`,
      writesUnknown: 'écritures inconnues',
    },
    errors: {
      syntax: 'Erreur de syntaxe',
      line: (line: number) => `ligne ${n(line)}`,
      error: 'Erreur',
      index: 'Un index est nécessaire',
      createIndex: 'Créer l’index',
      permission: 'Autorisation refusée',
      readOnly: 'Lecture seule : rien n’a été écrit',
      rerunWritable: 'Désactiver la lecture seule et relancer',
      unavailable: (name: string) => `${name} n’est pas disponible`,
      fix: 'Corriger',
      unsettled: 'Un await ne se termine jamais',
      outdated: 'L’extension a été mise à jour. Rechargez la page',
      unreachable: 'Impossible de joindre Google',
      inactiveProject: 'Ce n’est pas le projet actif',
      crashed: 'L’exécuteur de scripts s’est arrêté',
      indexBuilding: 'L’index est en cours de création',
      viewIndex: 'Voir l’index',
    },
    change: {
      lines: (count: number): string => `${n(count)} ${count === 1 ? 'ligne modifiée' : 'lignes modifiées'}`,
      isNew: 'Nouveau code',
      undo: 'Annuler',
    },
    sources: {
      documents: (count: number): string => `${n(count)} ${count <= 1 ? 'document' : 'documents'}`,
      matching: (count: number): string =>
        `${n(count)} ${count <= 1 ? 'document correspondant' : 'documents correspondants'}`,
      aggregates: (count: number): string => `${n(count)} ${count <= 1 ? 'agrégation' : 'agrégations'}`,
    },
    tabs: {
      result: 'Résultat',
      log: 'Journaux',
      explain: 'Explication de la requête',
    },
    // The Query explain tab (jsQuery/JsQueryExplain.tsx). The names of the fields and the words of the expanded content
    // come from queryExplain and pipelineExplain.
    explain: {
      title: 'Explication de la requête',
      requests: (count: number) => `${n(count)} ${count > 1 ? 'requêtes' : 'requête'}`,
      none: 'Aucune requête envoyée',
      query: 'Requête',
      total: 'Total',
      omitted: (count: number) => `${n(count)} ${count > 1 ? 'autres omises' : 'autre omise'}`,
      entriesScanned: (count: number) =>
        `${n(count)} ${count > 1 ? 'entrées d’index analysées' : 'entrée d’index analysée'}`,
      times: (count: number) => `×${n(count)}`,
      copy: 'Copier l’explication de la requête',
      kinds: {
        query: 'Requête',
        count: 'Nombre',
        aggregate: 'Agrégation',
        pipeline: 'Pipeline',
        document: 'Document',
        documentList: 'Liste de documents',
        collectionList: 'Liste de collections',
      },
    },
    count: (count: number) => n(count),
    resultTitle: 'Résultat de l’exécution',
    rows: (count: number): string => `${n(count)} ${count === 1 ? 'ligne' : 'lignes'}`,
    rowsCut: (shown: number, total: number) => `${n(shown)} / ${n(total)} lignes`,
    views: {
      table: 'Tableau',
    },
    documentId: 'ID du document',
    missingDocument: 'Document inexistant',
    noValue: 'Aucune valeur renvoyée',
    noLogs: 'Aucun journal',
    droppedLogs: (count: number): string => `${n(count)} ${count === 1 ? 'ligne omise' : 'lignes omises'} en plus`,
    gemini: {
      placeholder: 'Que doit-il faire ?',
      tooLong: 'Le code est trop long pour être envoyé à Gemini',
      failed: 'Impossible d’écrire le code',
      lines: (from: number, to: number): string => (from === to ? `Ligne ${n(from)}` : `Lignes ${n(from)}–${n(to)}`),
      clearLines: 'Désélectionner les lignes',
      declined: 'Réponse sans code',
      same: 'Aucune ligne modifiée',
      structure: 'Lecture de la structure…',
      prompt: {
        intro:
          'Écrivez, avec le SDK Admin Firestore pour Node.js (@google-cloud/firestore), du code qui fait la demande ci-dessous.',
        body: 'Écrivez seulement le corps d’une fonction async. db (la base de données actuelle), FieldValue, FieldPath, Filter, AggregateField, Timestamp et GeoPoint sont utilisables directement.',
        pipeline: 'C’est une base de données Enterprise : db.pipeline() est aussi utilisable.',
        result: 'Renvoyez avec return la valeur à afficher.',
        parents:
          'Pour parcourir les sous-collections parent par parent, obtenez la liste des parents avec listDocuments(), pas avec get(). get() ignore les ID sans document qui n’ont que des sous-collections. Incluez avec 0 les parents sans sous-documents.',
        absent:
          'where et orderBy laissent de côté les documents sans le champ, et != et not-in laissent aussi de côté les documents dont la valeur est null. Pour compter ce que quelque chose n’est pas, ou pour trier ou regrouper tout par un champ marqué « absent de certains documents », lisez les documents et faites-le dans le code ; sauf si la demande dit de les écarter, gardez les documents sans le champ, à la fin du tri ou dans un groupe à part.',
        types:
          'Un champ de plus d’un type (par exemple integer|string) ne correspond qu’à un seul type dans where, orderBy et les agrégations sum et average. Lisez les documents et convertissez vers un seul type dans le code (le texte en forme de nombre avec Number ; les dates depuis Timestamp, texte ou nombre, toutes vers Date). Laissez hors des sommes, des moyennes et de leurs dénominateurs les documents sans valeur ou à null.',
        keyedMaps:
          'Une map notée {key} dans la structure a des clés qui sont des valeurs (régions, dates, ID) et qui changent d’un document à l’autre. Ne fixez pas les clés ; parcourez-les avec Object.entries.',
        copies:
          'La même chose peut être copiée à plusieurs endroits (collection de premier niveau, sous-collections sous d’autres documents, champs de map). Pour la compter, comptez une seule collection ; en combinant plusieurs endroits, supprimez les doublons par ID. collectionGroup mélange tous les chemins de même ID.',
        objects:
          'Les Timestamp et les références sont des objets. Pour les comparer, les soustraire ou les utiliser comme clés d’objet ou dans un Set, convertissez-les avec toMillis(), ref.id ou ref.path.',
        timeZone: (zone: string) =>
          `Le code s’exécute dans le navigateur de l’utilisateur, dans le fuseau horaire ${zone}. Construisez les limites de date et les regroupements par jour dans ce fuseau (new Date(2026, 10, 1), getDate()). Ne construisez ni ne coupez de dates avec une heure Z, un texte de date seule ou toISOString().`,
        index:
          'Les requêtes qui demandent un index composite (plusieurs conditions d’égalité plus un tri sur un autre champ, conditions sur collectionGroup) échouent sans lui. Lisez avec une seule condition d’égalité et faites les autres conditions et le tri dans le code.',
        blocked: 'require, import, fetch et onSnapshot ne sont pas utilisables.',
        answer: 'Répondez uniquement avec un bloc de code JavaScript.',
        change:
          'Si la demande porte sur le code actuel, ne modifiez que les lignes nécessaires, laissez les autres exactement telles quelles et écrivez le code complet. S’il s’agit d’autre chose, écrivez un nouveau code.',
        selectedOnly:
          'Ne modifiez que les lignes sélectionnées du code actuel et écrivez le code complet, sans changer les autres lignes.',
        decline:
          'Si le résultat de la dernière exécution est correct et qu’il n’y a rien à corriger, répondez seulement par la raison, sans bloc de code.',
        current: 'Code actuel :',
        selected: 'Lignes sélectionnées :',
        lastRun: 'Dernière exécution (seulement pour corriger le code actuel) :',
        asked: (text: string) => `Demande précédente : ${text}`,
        returned: (text: string) => `Résultat : ${text}`,
        failed: (text: string) => `Erreur : ${text}`,
        read: (text: string) => `Lu : ${text}`,
        wrote: (count: number): string => `Écrit : ${n(count)} ${count <= 1 ? 'document' : 'documents'}`,
        fixError: 'Corrigez l’erreur',
        shapes: {
          emptyText: 'texte vide',
          value: (type: string) => `une valeur (${type})`,
          noRows: 'tableau de 0 ligne',
          rows: (count: number): string => `tableau de ${n(count)} ${count === 1 ? 'ligne' : 'lignes'}`,
          emptyArray: 'tableau (array) vide',
          array: (count: number, types: string): string =>
            `tableau (array) de ${n(count)} ${count === 1 ? 'élément' : 'éléments'} (${types})`,
          emptyObject: 'objet vide',
          object: (count: number, types: string): string =>
            `objet avec ${n(count)} ${count === 1 ? 'clé' : 'clés'} (valeurs : ${types})`,
        },
        request: (text: string) => `Demande : ${text}`,
        structure:
          'Structure de cette base de données (chaque ligne : chemin de la collection: champ(type) ; {id} représente un ID de document, {key} une clé de map qui change entre documents, a[] un élément du tableau a ; vue sur quelques documents, certains champs peuvent manquer) :',
        groups: (ids: string) => `Groupes de collections au chemin inconnu : ${ids}`,
        noDocuments: 'aucun document, seulement des sous-collections',
        missing: 'absent de certains documents',
        keyedMap: (keys: string) => `les clés sont des valeurs, p. ex. ${keys}`,
      },
    },
    scan: {
      name: 'Analyser',
      grant: 'Autoriser l’accès et analyser',
      what: 'Lit quelques documents par collection pour indiquer la structure à Gemini',
      last: (count: number, time: string) => `${n(count)} ${count <= 1 ? 'collection' : 'collections'} · ${time}`,
      scanning: (count: number) => `Analyse ${n(count)}`,
      stop: 'Arrêter l’analyse',
    },
  },
  // Demander à Gemini l’explication de la requête (firestore/explainGemini/) — le ✦ de chaque explication de requête.
  explainGemini: {
    asking: 'En attente de la réponse',
    fix: 'Corriger ainsi',
    fixed: 'Corrigé',
    index: {
      create: 'Créer l’index',
      allowCreate: 'Autoriser l’accès et créer l’index',
      building: 'Création de l’index',
      buildingPercent: (percent: number) => `Création de l’index · ${percent} %`,
      built: 'Index créé',
      rerun: 'Exécuter à nouveau',
      exists: 'Existe déjà',
      used: 'Nouvel index utilisé',
      unused: 'Nouvel index non utilisé',
      remove: 'Supprimer l’index',
      removing: 'Suppression de l’index',
      removed: 'Index supprimé',
      openTab: 'Ouvrir l’onglet Index',
      array: 'Tableau',
      notAllowed: 'L’accès doit être autorisé. Rien n’a été créé.',
      notAllowedRemove: 'L’accès doit être autorisé. Rien n’a été supprimé.',
      noRole: 'Ce compte Google n’a pas le droit de créer des index dans ce projet. Rien n’a été créé.',
      noRoleRemove: 'Ce compte Google n’a pas le droit de supprimer des index de ce projet. Rien n’a été supprimé.',
    },
    more: 'Poursuivre',
    noAnswer: 'Impossible de lire la réponse',
    prompt: {
      heads: {
        script: 'Ci-dessous, l’explication de requête d’un appel Firestore envoyé par le code.',
        builder: 'Ci-dessous, l’explication de requête d’une requête du générateur de requêtes.',
        editor: 'Ci-dessous, l’explication de requête d’une requête de l’éditeur de requêtes.',
      },
      easy: 'Explique-la très simplement, pour qu’une personne qui voit une explication de requête pour la première fois la comprenne.',
      first:
        'Sans préambule. D’abord, en trois phrases au plus, ce qui a été fait et pourquoi les lectures et le temps sont ce qu’ils sont. Explique les termes techniques et donne les chiffres.',
      reduce: 'Si on peut réduire, ensuite comment, en une phrase.',
      fixes: {
        script:
          'Si le code peut le réduire, ajoute le code complet en ne changeant que les lignes nécessaires, dans un seul bloc de code JavaScript.',
        editor: 'Si la requête peut le réduire, ajoute la requête corrigée complète dans un seul bloc de code.',
      },
      enough: 'Si elle ne lit déjà que le nécessaire, dis-le simplement.',
      index:
        'Si créer un index le réduirait, ajoute cet index sur une ligne de JSON : collection, champs et sens uniquement.',
      indexShape:
        'Forme : {"indexes":[{"collectionGroup":"ID de collection","fields":[{"fieldPath":"champ","order":"ASCENDING"}]}]} — order vaut ASCENDING ou DESCENDING ; pour un champ filtré par des valeurs d’un tableau, "arrayConfig":"CONTAINS" au lieu de order.',
      sdk: 'Le code est le corps d’une fonction async écrite avec le Firestore Node.js Admin SDK (@google-cloud/firestore).',
      code: 'Code actuel :',
      query: 'Requête :',
      request: (text: string) => `Appel concerné : ${text}`,
      explain: (text: string) => `Explication de requête de Google : ${text}`,
      firstRun: (text: string) => `première exécution : ${text}`,
      times: (count: number) => `${n(count)} fois`,
      sum: (label: string) => `${label} au total`,
    },
  },
}
