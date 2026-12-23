import type { Messages } from './en'

// German. The source is en.ts, and the rules are in the header comment of that file. It follows the terms of the German
// Firebase Console (Abfrage-Builder, Abfrageeditor, Bereichsansicht, Sammlung, Sammlungsgruppe, Dokument, Feld,
// Untersammlung). Sentences use the formal "Sie", and buttons are short verbs (Exportieren, Speichern). The dash is „–“
// (en dash), as is usual in German.

const INTL = 'de-DE'

/** A number with digit grouping. */
const n = (value: number) => value.toLocaleString(INTL)

export const de: Messages = {
  intl: INTL,

  common: {
    cancel: 'Abbrechen',
    close: 'Schließen',
    back: 'Zurück',
    save: 'Speichern',
    saving: 'Wird gespeichert…',
    settings: 'Einstellungen',
    remove: 'Entfernen',
    tryAgain: 'Erneut versuchen',
    /**
     * The label before the document path in a dialog's header: document history, editing, and ID change (2026-11-02).
     */
    document: 'Dokument',
    collection: 'Sammlung',
    permissions: { firestore: 'Firestore', identityToolkit: 'Authentication', projects: 'Projektliste' },
    allowWith: (account: string) => `Mit ${account} erlauben`,
  },

  /** The Export control of the query view and the query editor (firestore/App.tsx, ui/ExportButton.tsx). */
  export: {
    poweredBy: (advanced: boolean) => (advanced ? 'Powered by Firexport Pro' : 'Powered by Firexport'),
    label: 'Exportieren',
    noResults: 'Keine Ergebnisse zum Exportieren',
    toCsv: 'Als CSV exportieren',
    toJson: 'Als JSON exportieren',
    settings: 'Einstellungen',
    upgrade: '🚀 Upgrade',
    plan: 'Firexport Pro',
    moreActions: 'Weitere Exportaktionen',
    hiddenColumnsTag: (count: number) => `${n(count)} ausgeblendet`,
  },

  /** The alert texts while an export runs (firestore/useApp.tsx, app.content/index.ts). */
  alert: {
    noData: 'Keine Daten zum Exportieren',
    failed: 'Export fehlgeschlagen',
    cutValues: (count: number) =>
      `${count === 1 ? '1 Wert wurde' : `${n(count)} Werte wurden`} gekürzt exportiert. Der Abfrageeditor der Konsole sendet lange Werte nicht vollständig.`,
    rowWarning: (count: number, expected: number) =>
      `${n(count)} von ${n(expected)} Zeilen exportiert. Einige Seiten wurden möglicherweise übersprungen – bitte exportieren Sie noch einmal.`,
    pageJumped: (previousEnd: number, start: number) =>
      `Export abgebrochen: Beim Blättern ist die Konsole von Zeile ${n(previousEnd)} zu Zeile ${n(start)} gesprungen, daher würden in der Datei Zeilen fehlen oder doppelt vorkommen. Bitte exportieren Sie noch einmal.`,
    pageTranslated:
      'Export abgebrochen: Ihr Browser übersetzt diese Seite, daher stünde in der Datei übersetzter Text statt der Originalwerte. Schalten Sie die Übersetzung aus (Original anzeigen) und exportieren Sie noch einmal.',
    runAgain:
      'Führen Sie die Abfrage noch einmal aus und exportieren Sie dann. Firexport exportiert die Ergebnisse der letzten Ausführung in diesem Tab.',
    initFailed: 'Firexport konnte nicht initialisiert werden',
    mapKeyMissing:
      'Export als JSON-Map nicht möglich: Einige Zeilen haben keine Dokument-ID, die als Schlüssel dienen kann. Wählen Sie in den Einstellungen ein anderes JSON-Format.',
    mapKeyDuplicate:
      'Export als JSON-Map nicht möglich: Zwei Zeilen haben dieselbe Dokument-ID, sodass eine die andere überschreiben würde. Wählen Sie in den Einstellungen ein anderes JSON-Format.',
    typedIncomplete: (missing: number, partial: number, total: number): string =>
      [
        missing > 0
          ? `${n(missing)} von ${n(total)} Dokumenten sind nicht in dieser JSON-Datei: Dieser Tab hat ihre Firestore-Daten nie erhalten, daher sind ihre Typen unbekannt.`
          : '',
        partial > 0 ? `Bei ${n(partial)} Dokumenten fehlen möglicherweise Felder, die die Console angezeigt hat.` : '',
        'Ihre Pfade stehen in der mitgespeicherten .txt-Datei. Laden Sie die Seite neu, führen Sie die Abfrage noch einmal aus und exportieren Sie erneut.',
      ]
        .filter((sentence) => sentence !== '')
        .join(' '),
    typedNone:
      'Es wurde keine JSON-Datei gespeichert: Dieser Tab hat die Firestore-Daten dieser Dokumente nie erhalten. Laden Sie die Seite neu, führen Sie die Abfrage noch einmal aus und exportieren Sie erneut.',
  },

  /** The progress card (ui/ExportProgress.tsx). */
  progress: {
    canceling: 'Wird abgebrochen…',
    exportingToFile: 'Wird in Ihre Datei exportiert…',
    exporting: 'Wird exportiert…',
    rows: (rows: number) => (rows === 1 ? '1 Zeile' : `${n(rows)} Zeilen`),
    rowsOf: (rows: number, expected: number) => `${n(rows)} / ${n(expected)} ${expected === 1 ? 'Zeile' : 'Zeilen'}`,
    pages: (pages: number) => (pages === 1 ? ' · 1 Seite' : ` · ${n(pages)} Seiten`),
    noExtraReadsPage:
      'Keine zusätzlichen Firestore-Lesevorgänge – die Console hat diese Seite bereits beim Ausführen Ihrer Abfrage gelesen.',
    noExtraReads: (expected: number) =>
      `Keine zusätzlichen Firestore-Lesevorgänge – die Console hat ${expected === 1 ? 'dieses Dokument' : `diese ${n(expected)} Dokumente`} bereits beim Ausführen Ihrer Abfrage gelesen.`,
    streaming:
      'Die Zeilen verlassen diesen Tab Seite für Seite – der Export muss also nie ganz in den Speicher des Tabs passen.',
    cancel: 'Abbrechen',
  },

  authExport: {
    noUsers: 'Keine Nutzer zum Exportieren',
    progressNote:
      'Firexport blättert die Seiten der Konsole für Sie um – jede Seite lädt genauso, wie wenn Sie auf „Weiter“ klicken.',
    notReceived:
      'Firexport hat diese Nutzerliste noch nicht erhalten. Klicken Sie über der Tabelle auf „Aktualisieren“ und exportieren Sie dann erneut.',
  },

  rulesExport: {
    toFile: 'Als firestore.rules exportieren',
    noRules: 'Keine Regeln zum Exportieren',
    unreadable:
      'Firexport konnte den Regeleditor nicht vollständig lesen. Laden Sie die Seite neu und exportieren Sie dann erneut.',
  },

  indexesExport: {
    noIndexes: 'Keine Indizes zum Exportieren',
    progressNote: 'Firexport blättert die Seiten der Tabelle für Sie um – aus Ihrer Datenbank wird nichts gelesen.',
    notReceived:
      'Firexport hat die Indizes dieser Datenbank noch nicht erhalten. Laden Sie die Seite neu und exportieren Sie dann erneut.',
    toIndexesJson: 'Als firestore.indexes.json exportieren',
    notice: {
      badge: 'Nicht für firebase deploy',
      title: 'Diese Datei ist die Tabelle der Console',
      body: 'Sie listet die Indizes so auf, wie die Console sie anzeigt, und eignet sich daher nicht für firebase deploy. Pro exportiert firestore.indexes.json – die Datei, die die Firebase CLI liest.',
      cta: 'firestore.indexes.json erhalten',
    },
  },

  queryInsightsExport: {
    noQueries: 'Keine Abfragen zum Exportieren',
    progressNote: 'Firexport blättert die Seiten der Tabelle für Sie um – aus Ihrer Datenbank wird nichts gelesen.',
    notReceived:
      'Firexport hat die Abfragestatistiken dieser Datenbank noch nicht erhalten. Laden Sie die Seite neu und exportieren Sie dann erneut.',
  },

  authUserDetails: {
    open: 'Nutzerdetails',
    ariaLabel: (identifier: string) => `Nutzerdetails für ${identifier}`,
    copy: 'Diesen Nutzer als JSON kopieren',
    notReceived:
      'Firexport hat den aktuellen Datensatz dieses Nutzers noch nicht. Klicken Sie über der Tabelle auf „Aktualisieren“.',
    displayName: 'Anzeigename',
    email: 'E-Mail',
    emailVerified: 'E-Mail bestätigt',
    phoneNumber: 'Telefonnummer',
    photoURL: 'Foto-URL',
    providers: 'Anbieter',
    creationTime: 'Erstellt',
    lastSignInTime: 'Letzte Anmeldung',
    lastRefreshTime: 'Letzte Token-Aktualisierung',
    tokensValidAfterTime: 'Tokens gültig ab',
    passwordUpdatedTime: 'Passwort geändert',
    expirationTime: 'Läuft ab',
    customClaims: 'Benutzerdefinierte Claims',
    multiFactor: 'Zweite Faktoren',
    yes: 'Ja',
    no: 'Nein',
    none: 'Keine',
    factorPhone: 'SMS',
    factorTotp: 'Authenticator-App',
    factorEmail: 'E-Mail',
  },

  authTable: {
    columns: 'Spalten',
    expand: 'Tabelle verbreitern',
    collapse: 'Tabellenbreite zurücksetzen',
  },

  authClaims: {
    claim: 'Claim',
    key: 'Schlüssel',
    type: 'Typ',
    value: 'Wert',
    addClaim: 'Claim hinzufügen',
    addKey: 'Schlüssel hinzufügen',
    addItem: 'Element hinzufügen',
    remove: 'Löschen',
    restore: 'Löschen rückgängig machen',
    empty: 'Dieser Nutzer hat keine benutzerdefinierten Claims.',
    tokenNote:
      'Der Nutzer erhält die neuen Claims, wenn sein ID-Token das nächste Mal erneuert wird – innerhalb einer Stunde oder bei der nächsten Anmeldung.',
    bytes: (bytes: number, limit: number) => `${n(bytes)} / ${n(limit)} Byte`,
    tooLarge: (bytes: number, limit: number) =>
      `Benutzerdefinierte Claims dürfen höchstens ${n(limit)} Byte groß sein. Diese sind ${n(bytes)} Byte groß.`,
    problems: {
      name_empty: 'Geben Sie einen Namen ein',
      name_duplicate: 'Dieser Name wird hier bereits verwendet',
      name_reserved: 'Firebase reserviert diesen Namen für eigene Token-Felder',
      number: 'Geben Sie eine Zahl wie 2, -1 oder 0.5 ein',
    },
  },

  authEditUser: {
    menuItem: 'Nutzer bearbeiten',
    title: 'Nutzer bearbeiten',
    allow: 'Zugriff erlauben und Nutzer bearbeiten',
    user: 'Nutzer',
    providersTitle: 'Verknüpfte Anmeldeanbieter',
    fields: {
      password: 'Neues Passwort',
    },
    placeholders: {
      keepPassword: 'Leer lassen, um das aktuelle zu behalten',
      noPassword: 'Leer lassen, um ohne Passwort zu bleiben',
    },
    passwordNote:
      'Firebase speichert vom aktuellen Passwort nur einen Hash, daher wird es nicht angezeigt. Geben Sie ein neues ein, um es zu ersetzen.',
    noPasswordNote:
      'Dieser Nutzer hat kein Passwort. Geben Sie eines ein, damit er sich mit seiner E-Mail und einem Passwort anmelden kann.',
    emailChangedNote:
      'Eine geänderte E-Mail wird als unbestätigt gespeichert, es sei denn, „E-Mail bestätigt“ ist aktiviert.',
    sessionNote:
      'Wenn Sie die E-Mail oder das Passwort ändern oder das Konto deaktivieren, wird dieser Nutzer innerhalb einer Stunde abgemeldet – sobald sein aktuelles ID-Token abläuft.',
    unlink: (provider: string) => `Verknüpfung mit ${provider} aufheben`,
    keepLinked: (provider: string) => `${provider} verknüpft lassen`,
    oneLinkNote: 'Speichern Sie zuerst diesen Anbieter, um einen weiteren zu verknüpfen.',
    claimsNotObject:
      'Die benutzerdefinierten Claims dieses Nutzers sind kein JSON-Objekt, daher können sie hier nicht bearbeitet werden. Sie bleiben, wie sie sind.',
    problems: {
      email_required: 'Die E-Mail kann hier geändert, aber nicht entfernt werden',
      provider_linked: 'Dieser Anbieter ist schon verknüpft – heben Sie die Verknüpfung auf und speichern Sie zuerst',
    },
    conflicts: {
      email: 'Ein anderer Nutzer hat diese E-Mail schon. Es wurde nichts gespeichert.',
      phone: 'Ein anderer Nutzer hat diese Telefonnummer schon. Es wurde nichts gespeichert.',
      provider: 'Ein anderer Nutzer ist schon mit diesem Anbieterkonto verknüpft. Es wurde nichts gespeichert.',
    },
    missing: 'Dieser Nutzer existiert in diesem Projekt nicht mehr. Es wurde nichts geändert.',
    stale: 'Dieser Nutzer hat sich geändert, nachdem Sie dies geöffnet haben. Es wurde nichts gespeichert.',
    readLatest: 'Aktuelle Werte lesen',
    readAgain: 'Erneut lesen',
    checkFailed: 'Firexport konnte diesen Nutzer vor dem Speichern nicht prüfen. Es wurde nichts gespeichert.',
    failures: {
      consent: 'Sie müssen den Zugriff erlauben. Es wurde nichts gespeichert.',
      permission: 'Dieses Google-Konto darf Nutzer in diesem Projekt nicht ändern. Es wurde nichts gespeichert.',
      unavailable: 'Speichern mit einem Google-Konto ist in diesem Build nicht verfügbar. Es wurde nichts gespeichert.',
      uncertain:
        'Firexport konnte nicht feststellen, ob das Speichern Google erreicht hat. Die Nutzerliste wurde neu geladen – prüfen Sie diesen Nutzer dort.',
      other: 'Google hat das Speichern abgelehnt. Es wurde nichts gespeichert.',
    },
    readFailures: {
      consent: 'Sie müssen den Zugriff erlauben.',
      permission: 'Dieses Google-Konto darf Nutzer in diesem Projekt nicht lesen.',
      unavailable: 'Lesen mit einem Google-Konto ist in diesem Build nicht verfügbar.',
      uncertain: 'Firexport konnte diesen Nutzer nicht lesen. Versuchen Sie es erneut.',
      other: 'Google hat das Lesen dieses Nutzers abgelehnt.',
    },
    accountUnknown:
      'Firexport konnte nicht feststellen, welches Konto in der Konsole angemeldet ist. Laden Sie die Seite neu und versuchen Sie es erneut.',
    unavailable: 'Zum Bearbeiten von Nutzern ist ein Google-Konto nötig, das in diesem Build nicht verfügbar ist.',
    reading: 'Nutzer wird gelesen…',
    saving: 'Wird gespeichert…',
    noChanges: 'Noch keine Änderungen',
    changed: 'Geändert',
    fixFirst: 'Korrigieren Sie zuerst die markierten Felder',
    doneToast: (who: string) => `${who} wurde gespeichert.`,
  },

  authAddUser: {
    button: 'Nutzer hinzufügen',
    moreActions: 'Weitere Wege, Nutzer hinzuzufügen',
    consoleDisabled:
      'Die Anmeldung per E-Mail/Passwort ist aus, daher ist das Formular „Nutzer hinzufügen“ der Konsole nicht verfügbar. Aktivieren Sie sie unter Authentication > Anmeldemethode.',
    options: {
      basic: { title: 'Einfach', hint: 'E-Mail und Passwort – das Formular der Konsole' },
      advanced: { title: 'Erweitert', hint: 'UID, Telefon, benutzerdefinierte Claims, Anbieter und mehr' },
      bulk: { title: 'Mehrere auf einmal', hint: 'Eine CSV- oder JSON-Datei importieren' },
    },
    title: 'Nutzer hinzufügen – erweitert',
    allow: 'Zugriff erlauben und Nutzer hinzufügen',
    sections: {
      signIn: 'Anmeldung',
      profile: 'Profil',
      providers: 'Verknüpfte Anmeldeanbieter',
      claims: 'Benutzerdefinierte Claims',
    },
    fields: {
      uid: 'UID',
      email: 'E-Mail',
      password: 'Passwort',
      phoneNumber: 'Telefonnummer',
      emailVerified: 'E-Mail bestätigt',
      displayName: 'Anzeigename',
      photoUrl: 'Foto-URL',
      disabled: 'Dieses Konto deaktivieren',
      providerId: 'Anbieter-ID',
      rawId: 'Nutzer-ID beim Anbieter',
      providerEmail: 'E-Mail (optional)',
    },
    placeholders: {
      uid: 'Leer lassen, um eine zu erzeugen',
      password: 'Mindestens 6 Zeichen',
    },
    showPassword: 'Passwort anzeigen',
    hidePassword: 'Passwort verbergen',
    passwordNote:
      'Ein Passwort braucht eine E-Mail. Bleibt es leer, wird der Nutzer ohne Passwort erstellt und kann sich per E-Mail-Link oder durch Zurücksetzen des Passworts anmelden.',
    passwordProviderOff:
      'Die Anmeldung per E-Mail/Passwort ist in diesem Projekt aus – mit diesem Passwort kann man sich erst anmelden, wenn Sie sie unter Anmeldemethode aktivieren.',
    addProvider: 'Anbieter verknüpfen',
    removeProvider: 'Entfernen',
    anonymousNote:
      'Ohne E-Mail, Telefonnummer oder Anbieter wird dieser Nutzer als anonym erstellt. Je nach Projekteinstellungen können anonyme Nutzer nach 30 Tagen gelöscht werden.',
    problems: {
      uid_spaces: 'Entfernen Sie die Leerzeichen am Anfang oder Ende',
      uid_too_long: 'Eine UID darf höchstens 128 Zeichen lang sein',
      email_invalid: 'Geben Sie eine E-Mail wie name@beispiel.de ein',
      password_short: 'Verwenden Sie mindestens 6 Zeichen',
      password_long: 'Verwenden Sie höchstens 4.096 Zeichen',
      password_needs_email: 'Ein Passwort braucht eine E-Mail',
      phone_invalid: 'Geben Sie die Nummer mit Ländervorwahl ein, z. B. +4915112345678',
      photo_invalid: 'Geben Sie eine http- oder https-URL ein',
      provider_empty: 'Geben Sie eine Anbieter-ID wie google.com ein',
      provider_invalid: 'Eine Anbieter-ID enthält keine Leerzeichen',
      provider_reserved:
        'Diesen Anbieter legt Firebase selbst fest – nutzen Sie die Felder für E-Mail, Passwort und Telefon oben',
      provider_duplicate: 'Dieser Anbieter ist oben schon verknüpft',
      raw_id_empty: 'Geben Sie die ID dieser Person beim Anbieter ein',
    },
    conflicts: {
      uid: 'Ein anderer Nutzer hat diese UID schon. Es wurde nichts erstellt.',
      email: 'Ein anderer Nutzer hat diese E-Mail schon. Es wurde nichts erstellt.',
      phone: 'Ein anderer Nutzer hat diese Telefonnummer schon. Es wurde nichts erstellt.',
      provider: 'Ein anderer Nutzer ist schon mit diesem Anbieterkonto verknüpft. Es wurde nichts erstellt.',
    },
    rejected: 'Google hat diesen Nutzer abgelehnt. Es wurde nichts erstellt.',
    failures: {
      consent: 'Sie müssen den Zugriff erlauben. Es wurde nichts erstellt.',
      permission: 'Dieses Google-Konto darf in diesem Projekt keine Nutzer erstellen. Es wurde nichts erstellt.',
      unavailable:
        'Nutzer mit einem Google-Konto zu erstellen ist in diesem Build nicht verfügbar. Es wurde nichts erstellt.',
      uncertain:
        'Firexport konnte nicht feststellen, ob der Nutzer erstellt wurde. Prüfen Sie die Nutzerliste – sie wurde neu geladen.',
      other: 'Google hat die Anfrage abgelehnt. Es wurde nichts erstellt.',
    },
    accountUnknown:
      'Firexport konnte nicht feststellen, welches Konto in der Konsole angemeldet ist. Laden Sie die Seite neu und versuchen Sie es erneut.',
    unavailable:
      'Für das erweiterte Hinzufügen von Nutzern ist ein Google-Konto nötig, das in diesem Build nicht verfügbar ist.',
    fixFirst: 'Korrigieren Sie zuerst die markierten Felder',
    creating: 'Wird erstellt…',
    create: 'Nutzer hinzufügen',
    doneToast: (who: string) => `${who} wurde hinzugefügt.`,
  },

  /**
   * The mark and card that point out the cells where the basic file differs from the original (ui/ExportNotice.tsx).
   */
  notice: {
    groupLabel: 'Zellen, die von Firestore abweichen',
    badge: (cells: number) => (cells === 1 ? '1 Zelle weicht ab' : `${n(cells)} Zellen weichen ab`),
    dialogLabel: 'Werte, die nicht mit Firestore übereinstimmen',
    title: (cells: number) =>
      cells === 1
        ? '1 Zelle in dieser Datei stimmt nicht mit Firestore überein'
        : `${n(cells)} Zellen in dieser Datei stimmen nicht mit Firestore überein`,
    /**
     * The column name is shown in a `<code>` in place of `{column}`. `others` is the result of `otherColumns` or an
     * empty string.
     */
    what: ({ count, noun, others, predicate }: { count: number; noun: string; others: string; predicate: string }) =>
      `${n(count)} ${noun} in {column}${others} ${predicate}`,
    otherColumns: (others: number) => ` und ${n(others)} ${others === 1 ? 'weiteren Spalte' : 'weiteren Spalten'}`,
    noun: {
      timestamp: (one: boolean) => (one ? 'Datumswert' : 'Datumswerte'),
      reference: (one: boolean) => (one ? 'Dokumentpfad' : 'Dokumentpfade'),
      geopoint: (one: boolean) => (one ? 'Standort' : 'Standorte'),
      string: (one: boolean) => (one ? 'Textwert' : 'Textwerte'),
      array: (one: boolean) => (one ? 'Array' : 'Arrays'),
      map: (one: boolean) => (one ? 'Map' : 'Maps'),
      blank: (one: boolean) => (one ? 'Zelle' : 'Zellen'),
      other: (one: boolean) => (one ? 'Wert' : 'Werte'),
    },
    predicate: {
      savedAsDisplayText: (one: boolean) => `${one ? 'wurde' : 'wurden'} als Anzeigetext gespeichert`,
      shortened: (one: boolean) => `${one ? 'wurde' : 'wurden'} gekürzt`,
      // This text cannot tell singular from plural, so it is phrased with the subject at the end: "… in `title` –
      // Zeilenumbrüche … fehlen".
      flattened: '– Zeilenumbrüche, Tabs oder mehrfache Leerzeichen fehlen',
      savedEmpty: (one: boolean) => `${one ? 'wurde' : 'wurden'} leer gespeichert`,
      doesNotMatch: (one: boolean) => (one ? 'stimmt nicht überein' : 'stimmen nicht überein'),
    },
    yourFile: 'Ihre Datei',
    firestore: 'Firestore',
    empty: '(leer)',
    moreKinds: (hidden: number) =>
      `+ ${n(hidden)} ${hidden === 1 ? 'weitere Art von Abweichung' : 'weitere Arten von Abweichungen'}`,
    pitch: 'Pro exportiert die in Firestore gespeicherten Werte.',
    hide: 'Bis zum nächsten Export ausblenden',
    cta: 'Originalwerte erhalten',
    missingFields: {
      badge: (count: number) => (count === 1 ? '1 Feld fehlt' : `${n(count)} Felder fehlen`),
      title: (count: number) =>
        count === 1 ? '1 Feld fehlt in dieser Datei' : `${n(count)} Felder fehlen in dieser Datei`,
      what: (count: number) =>
        count === 1
          ? 'Die Konsolentabelle hat dieses Feld nicht angezeigt, daher wurde es nicht exportiert:'
          : 'Die Konsolentabelle hat diese Felder nicht angezeigt, daher wurden sie nicht exportiert:',
      more: (count: number) => `+ ${n(count)} weitere`,
      pitch: 'Pro exportiert alle Felder mit den in Firestore gespeicherten Werten.',
      cta: 'Alle Felder erhalten',
    },
  },

  /**
   * The export settings (utils/exportOptions.ts), shared by the settings dialog in the console and the settings view in
   * the popup.
   */
  exportOptions: {
    flattenCsv: {
      label: 'Maps & Arrays abflachen',
      tag: 'Abflachen',
      description: (limit: number) =>
        'Nur bei CSV. Aus einer Map werden Spalten wie address.city, aus einem Array tags.0, tags.1, … ' +
        `Ein Feld, das mehr als ${n(limit)} Spalten bräuchte, bleibt als JSON in einer Zelle.`,
    },
    jsonLayout: {
      label: 'JSON-Format',
      description:
        'Was „Als JSON exportieren“ speichert. Eine Map verwendet die ID jedes Dokuments als Schlüssel. JSON Lines schreibt ein Dokument pro Zeile – für Tools, die zeilenweise lesen (BigQuery, DuckDB, jq).',
      array: 'JSON-Array (.json)',
      map: 'JSON-Map (.json)',
      lines: 'JSON Lines (.jsonl)',
      yaml: 'YAML (.yaml)',
      tag: { map: 'Map', lines: 'JSONL', yaml: 'YAML' },
    },
    csvDelimiter: {
      label: 'CSV-Trennzeichen',
      description:
        'Wählen Sie Semikolon, wenn Excel jede Zeile in eine Spalte packt – Excel erwartet es, wo Dezimalzahlen ' +
        'ein Komma haben (großer Teil Europas und Lateinamerikas).',
      comma: 'Komma (,)',
      semicolon: 'Semikolon (;)',
      tag: { semicolon: ';' },
    },
    documentPath: {
      label: 'Dokumentpfad einschließen',
      tag: 'Pfad',
      description:
        'Fügt in CSV und JSON direkt nach Document ID eine Spalte „Document Path“ hinzu (z. B. users/u1/orders/o9).',
    },
    documentTimes: {
      label: 'Erstell- und Änderungszeit einschließen',
      tag: 'Zeiten',
      description:
        'Fügt nach Document ID die Spalten „Create Time“ und „Update Time“ hinzu – wann Firestore jedes Dokument erstellt und ' +
        'zuletzt geändert hat; die Console zeigt das nicht an. Sie verwenden das Zeitstempel-Format unter „Werte“. ' +
        'MongoDB-kompatible Datenbanken haben diese Werte nicht.',
    },
    sections: { file: 'Datei', columns: 'Spalten', values: 'Werte', display: 'Anzeige' },
    reset: 'Zurücksetzen',
    resetHint: 'Setzt alle Einstellungen auf die Standardwerte zurück. Erst beim Speichern wird etwas geändert.',
    valueFormats: {
      description:
        'Wie Zeitstempel und Referenzen in CSV und allen JSON-Formaten geschrieben werden. ' +
        'MongoDB-kompatible Datenbanken werden unverändert exportiert. Auth-Nutzerexporte verwenden das Zeitstempelformat. JSON mit beibehaltenen Firestore-Typen (unter „Datei“) verwendet sie nicht.',
      tag: 'Formate',
      timestampFormat: {
        label: 'Zeitstempel',
        iso: 'ISO 8601, UTC',
        spreadsheet: 'Tabelle, Ortszeit',
        unixMillis: 'Unix-Millisekunden',
      },
      referenceFormat: {
        label: 'Referenzen',
        name: 'Vollständiger Name (projects/…)',
        path: 'Dokumentpfad (users/u1)',
      },
    },
    jsonTypes: {
      label: 'Firestore-Typen in JSON beibehalten',
      tag: 'Typen',
      description:
        'Speichert jedes Dokument so, wie die Firestore-REST-API es liefert ({"integerValue": "1"}), damit jeder Typ unterscheidbar bleibt. Die Zeitstempel- und Referenzformate unter „Werte“ gelten dann nur für CSV.',
    },
  },

  displayOptions: {
    popupTheme: { label: 'Popup-Design', device: 'Gerät', light: 'Hell', dark: 'Dunkel' },
    hideLogo: 'Firexport-Logo in der Konsole ausblenden',
  },

  geminiOptions: {
    title: 'Gemini',
    autoSend: 'Fragen automatisch senden',
  },

  cutValueOptions: {
    title: 'Gekürzte Werte',
    originals: { label: 'Originale laden', ask: 'Jedes Mal fragen', always: 'Immer', never: 'Nie' },
  },

  cutValues: {
    title: (count: number) => (count === 1 ? '1 gekürzter Wert' : `${n(count)} gekürzte Werte`),
    intro: 'Der Abfrageeditor der Konsole sendet lange Werte nicht vollständig.',
    ready: (documents: number) =>
      `Firexport liest mit Ihrem Google-Zugriff nur ${documents === 1 ? 'das Dokument' : `die ${n(documents)} Dokumente`} mit gekürzten Werten und ergänzt die Originale.`,
    permission: (documents: number) =>
      `Zum Ergänzen der Originale ist Google-Zugriff nötig. Er wird nur verwendet, um ${documents === 1 ? 'das Dokument' : `die ${n(documents)} Dokumente`} mit gekürzten Werten zu lesen.`,
    allow: 'Zugriff erlauben und mit Originalen exportieren',
    accountUnknown:
      'Firexport konnte nicht feststellen, welches Konto in der Konsole angemeldet ist. Laden Sie die Seite neu und versuchen Sie es erneut.',
    unavailable: 'Zum Laden der Originale ist ein Google-Konto nötig, das in diesem Build nicht verfügbar ist.',
    withOriginals: 'Mit Originalen exportieren',
    asIs: 'Unverändert exportieren',
    dontShowAgain: 'Nicht mehr anzeigen',
  },

  /** The settings dialog in the console (ui/ExportSettingsDialog.tsx). */
  settingsDialog: {
    title: 'Einstellungen',
    saveError: 'Ihre Einstellungen konnten nicht gespeichert werden. Versuchen Sie es noch einmal.',
  },

  /**
   * `upgrade`, below `googleProject`: the pricing dialog and the license dialog (ui/UpgradeDialogs.tsx,
   * ui/useUpgrade.ts).
   */
  googleProject: {
    limit: (projectId: string) => `Der kostenlose Plan funktioniert nur im aktiven Projekt (${projectId}).`,
    activateAll: 'Alle Projekte aktivieren',
    claimLimit: 'Im kostenlosen Plan lässt sich nur ein Projekt aktivieren.',
    claimTitle: 'Projekt aktivieren',
    claimConfirm: (projectId: string) => `Dieses Projekt (${projectId}) aktivieren?`,
    activate: 'Aktivieren',
    activateProject: (projectId: string) => `Dieses Projekt (${projectId}) aktivieren`,
    activating: 'Wird aktiviert…',
    switchWarning: 'Wenn Sie das aktive Projekt ändern, werden Ihre Einstellungen gelöscht.',
    switchTo: (projectId: string) => `${projectId} aktivieren`,
    listPermissionNeeded: 'Erlauben Sie den Zugriff auf die Projektliste, um das aktive Projekt zu ändern.',
    activeLabel: 'Aktives Projekt',
    none: 'Keins',
    allProjects: 'Alle Projekte',
    activateFailed: 'Aktivierung fehlgeschlagen. Versuchen Sie es noch einmal.',
    listFailed: 'Projektliste konnte nicht geladen werden.',
  },

  upgrade: {
    pricingTitle: 'Firexport-Lizenzpreise',
    term: {
      pass: '3-Tage-Pass',
      pass_5: '5 Pässe',
      lifetime: 'Lebenslang',
    },
    basicName: 'Free',
    currentPlan: 'Aktueller Tarif',
    importFeature: 'CSV & JSON in Firestore & Auth importieren',
    googleFeature: 'Verlauf, IDs, Nutzer bearbeiten',
    basicFeatures: [
      '1 aktives Projekt',
      'Firestore & Auth als CSV & JSON exportieren',
      'Regeln als firestore.rules exportieren',
      'Indizes als firestore.indexes.json exportieren',
      'Per ID zu einem Dokument wechseln',
      'Dokument als JSON kopieren',
      'Schnellabfragen',
      'Abfrage-Builder für Enterprise-Datenbanken',
      'Auth-Nutzerdetails',
      'Console-Nutzung für Firestore',
      'An die Console angepasstes Design',
    ],
    advancedName: 'Pro',
    viaLicense: 'Upgrade per Lizenz',
    advancedFeatures: ['Alles aus Free', 'Alle Projekte'],
    refundPolicy: 'Rückerstattung innerhalb von 7 Tagen',
    /** The number is shown in bold in place of `{limit}`. */
    activateUpTo: 'Auf bis zu {limit} mit dem Browser verknüpften Konten geräteübergreifend aktivierbar',
    audience: { personal: 'Einzelperson', team: 'Team' },
    team: {
      perMember: 'pro Mitglied und Monat',
      comingSoon: 'Bald verfügbar',
      features: [
        'Alles aus Pro für jedes Mitglied',
        'Lizenzverwaltung für das Team',
        'Monatliche Abrechnung pro Mitglied',
      ],
    },
    licenseInfo: 'Den Lizenzschlüssel erhalten Sie nach dem Kauf per E-Mail.',
    licenseKey: 'Lizenzschlüssel',
    pasteKey: 'Lizenzschlüssel einfügen',
    getLicense: 'Lizenz erwerben',
    later: 'Später',
    activate: 'Aktivieren',
    invalidKey: 'Ungültiger Lizenzschlüssel',
    activated:
      '🎉 Ihre Lizenz wurde aktiviert. Viel Freude mit den erweiterten Funktionen und dem reibungslosen Export!',
    unknownError: 'Ein unbekannter Fehler ist aufgetreten. Bitte versuchen Sie es später noch einmal',
  },

  /**
   * The links to the Lemon Squeezy buyer page (My Orders), shared by the license dialog in the console and the popup.
   */

  orders: {
    manage: 'Bei Lemon Squeezy verwalten',
    findKey: 'Schlüssel bei Lemon Squeezy finden',
    hint: 'Melden Sie sich mit der E-Mail-Adresse Ihres Kaufs an, um Lizenzschlüssel, Belege und Aktivierungen zu sehen.',
  },

  pass: {
    confirm: (number: number, total: number) =>
      `Pass ${n(number)} von ${n(total)} jetzt starten? Er läuft 72 Stunden in diesem Browserprofil.`,
    confirmUntil: (number: number, total: number, ends: string) =>
      `Pass ${n(number)} von ${n(total)} jetzt starten? Er läuft in diesem Browserprofil bis ${ends}.`,
    start: 'Pass starten',
    running: (ends: string) => `Dieser Pass läuft in diesem Browserprofil bereits bis ${ends}.`,
    usedUp: (total: number) => `Alle ${n(total)} Pässe verbraucht`,
    removeKey: 'Diesen Schlüssel entfernen',
    label: 'Pass',
    ofEnds: (number: number, total: number, ends: string) => `${n(number)} von ${n(total)} · endet ${ends}`,
    useBy: 'Nutzbar bis',
    ended: (number: number, total: number) => `Pass ${n(number)} von ${n(total)} beendet`,
    startNext: (left: number) => `Nächsten Pass starten (${n(left)} übrig)`,
    noDeactivate: 'Pässe lassen sich nicht deaktivieren – ein Pass ist mit dem Start verbraucht.',
    switchWarning: 'Ein Wechsel beendet diesen Pass hier; mit diesem Schlüssel startet danach ein neuer.',
  },

  /** The document copy icon in Panel view (firestore/PanelDocCopy.tsx). */
  panelDoc: {
    copy: 'Dieses Dokument als JSON kopieren',
    copied: 'Von Firexport kopiert',
    /** The notice. The logo and `Firexport` follow this text. */
    copiedBy: 'Kopiert von',
    copiedPlain: 'Kopiert',
    readError: 'Dokument konnte nicht gelesen werden – laden Sie die Seite neu und versuchen Sie es noch einmal',
    copyFailed: 'Kopieren fehlgeschlagen',
  },

  docEdit: {
    button: 'Alle Felder dieses Dokuments bearbeiten',
    title: 'Dokument bearbeiten',
    notCached: 'Firexport hat dieses Dokument noch nicht empfangen. Laden Sie die Seite neu und öffnen Sie es erneut.',
    field: 'Feld',
    type: 'Typ',
    string: 'String',
    value: 'Wert',
    date: 'Datum',
    time: 'Uhrzeit',
    latitude: 'Breitengrad',
    longitude: 'Längengrad',
    true: 'wahr',
    false: 'falsch',
    referencePlaceholder: 'Sammlung/Dokument',
    addField: 'Feld hinzufügen',
    remove: 'Feld löschen',
    restore: 'Löschen rückgängig machen',
    bytes: 'Die Konsole kann Bytes nicht bearbeiten. Dieses Feld kann nur gelöscht werden.',
    kindLocked:
      'Die Konsole kann den Typ eines Map-, Array- oder Bytes-Felds nicht ändern. Löschen Sie es und fügen Sie ein neues Feld hinzu.',
    problems: {
      name_empty: 'Geben Sie einen Feldnamen ein',
      name_reserved: 'Namen, die mit __ beginnen und enden, sind reserviert',
      name_duplicate: 'Dieser Name wird hier bereits verwendet',
      name_too_long: 'Feldnamen dürfen höchstens 1.500 Byte lang sein',
      int64: 'Geben Sie eine ganze Zahl zwischen -2^63 und 2^63-1 ein',
      double: 'Geben Sie eine Zahl ein',
      latitude: 'Geben Sie einen Breitengrad zwischen -90 und 90 ein',
      longitude: 'Geben Sie einen Längengrad zwischen -180 und 180 ein',
      timestamp: 'Geben Sie Datum und Uhrzeit ein',
      reference: 'Geben Sie einen Dokumentpfad wie Sammlung/Dokument ein',
    },
    noChanges: 'Noch keine Änderungen',
    changes: (count: number): string =>
      count === 1 ? '1 Änderung · 1 Schreibvorgang' : `${n(count)} Änderungen · ${n(count)} einzelne Schreibvorgänge`,
    save: 'Speichern',
    saving: (done: number, total: number) => `Speichern ${n(done)} von ${n(total)}…`,
    closeWhileRunning: 'Warten Sie, bis das Speichern fertig ist',
    stale: 'Dieses Dokument wurde während der Bearbeitung geändert. Es wurde nichts gespeichert.',
    restart: 'Mit den aktuellen Werten neu beginnen',
    resume: (count: number): string =>
      count === 1
        ? 'Mit der verbleibenden Änderung fortfahren'
        : `Mit den verbleibenden ${n(count)} Änderungen fortfahren`,
    failed: (done: number, total: number): string =>
      done === 0
        ? `Angehalten, bevor eine der ${n(total)} Änderungen gespeichert wurde. Es wurde nichts gespeichert.`
        : `Nach ${n(done)} von ${n(total)} Änderungen angehalten. Die Änderungen davor wurden gespeichert.`,
    failedAt: (path: string) => `Angehalten bei: ${path}`,
    failure: {
      rejected: 'Die Konsole hat diese Änderung abgelehnt:',
      timeout:
        'Die Konsole hat diese Änderung nicht rechtzeitig bestätigt. Prüfen Sie das Dokument, bevor Sie es erneut versuchen.',
      noPanel: 'Das Dokument ist nicht mehr auf dem Bildschirm.',
      formOpen: 'In der Konsole ist ein Feldeditor geöffnet. Schließen Sie ihn und speichern Sie erneut.',
      other: 'Firexport konnte den Feldeditor der Konsole für diese Änderung nicht bedienen.',
    },
    changesAtOnce: (count: number): string =>
      count === 1 ? '1 Änderung · 1 Schreibvorgang' : `${n(count)} Änderungen · 1 Schreibvorgang`,
    google: {
      allow: 'Zugriff erlauben und in 1 Schreibvorgang speichern',
      allowAccess: 'Zugriff erlauben',
      connecting: 'Google wird geöffnet…',
      failures: {
        consent: 'Sie müssen den Zugriff erlauben. Es wurde nichts gespeichert.',
        permission: 'Dieses Google-Konto darf nicht in dieses Dokument schreiben. Es wurde nichts gespeichert.',
        unavailable:
          'Speichern mit einem Google-Konto ist in diesem Build nicht verfügbar. Es wurde nichts gespeichert.',
        uncertain:
          'Firexport konnte nicht feststellen, ob das Speichern Google erreicht hat. Prüfen Sie das Dokument und beginnen Sie dann mit den aktuellen Werten neu.',
        other: 'Google hat das Speichern abgelehnt. Es wurde nichts gespeichert.',
      },
    },
  },

  /** `panelGoTo`, further down: going to a document by ID in Panel view (firestore/PanelGoTo.tsx). */
  docRename: {
    menuItem: 'Dokument-ID ändern',
    title: 'Dokument-ID ändern',
    allow: 'Zugriff erlauben und Dokument-ID ändern',
    newId: 'Neue Dokument-ID',
    problems: {
      empty: 'Geben Sie eine Dokument-ID ein',
      slash: 'Eine Dokument-ID darf kein / enthalten',
      dots: 'Eine Dokument-ID darf nicht . oder .. sein',
      reserved: 'IDs, die mit __ beginnen und enden, sind reserviert',
      too_long: 'Dokument-IDs dürfen höchstens 1.500 Byte lang sein',
    },
    change: 'ID ändern',
    scanning: (count: number): string =>
      `Dieses Dokument und seine Untersammlungen werden gelesen… ${count === 1 ? '1 Dokument' : `${n(count)} Dokumente`}`,
    renaming: 'ID wird geändert…',
    moveSummary: (documents: number, collections: number): string =>
      `Es werden ${n(documents)} Dokumente verschoben: dieses und alles in ${collections === 1 ? 'seiner Untersammlung' : `seinen ${n(collections)} Untersammlungen`}.`,
    cost: (writes: number, reads: number): string =>
      `${n(writes)} Schreibvorgänge · ${reads === 1 ? '1 Lesevorgang' : `${n(reads)} Lesevorgänge`} zur Prüfung`,
    confirm: 'Verschieben',
    stops: {
      missing:
        'Dieses Dokument existiert nicht – es wurde gelöscht, oder nur seine Untersammlungen sind übrig. Es wurde nichts geändert.',
      tooMany: (limit: number) =>
        `Es würden mehr als ${n(limit)} Dokumente verschoben. Firexport verschiebt höchstens ${n(limit)} in einem Schreibvorgang, daher wurde nichts geändert.`,
      tooLarge:
        'Die zu verschiebenden Dokumente sind größer, als ein Schreibvorgang tragen kann (10 MiB), daher wurde nichts geändert.',
      exists: 'Unter der neuen ID (oder darunter) gibt es bereits ein Dokument. Es wurde nichts geändert.',
      stale:
        'Die Dokumente haben sich geändert, nachdem Firexport sie gelesen hat. Es wurde nichts geändert – versuchen Sie es erneut.',
    },
    scanFailed: 'Firexport konnte dieses Dokument und seine Untersammlungen nicht lesen. Es wurde nichts geändert.',
    failures: {
      consent: 'Sie müssen den Zugriff erlauben. Es wurde nichts geändert.',
      permission: 'Dieses Google-Konto darf dieses Dokument nicht verschieben. Es wurde nichts geändert.',
      unavailable: 'Schreiben mit einem Google-Konto ist in diesem Build nicht verfügbar. Es wurde nichts geändert.',
      uncertain:
        'Firexport konnte nicht feststellen, ob die Änderung Google erreicht hat. Prüfen Sie die Konsole, bevor Sie es erneut versuchen.',
      other: 'Google hat die Änderung abgelehnt. Es wurde nichts geändert.',
    },
    accountUnknown:
      'Firexport konnte nicht feststellen, welches Konto in der Konsole angemeldet ist. Laden Sie die Seite neu und versuchen Sie es erneut.',
    unavailable: 'Zum Ändern einer Dokument-ID ist ein Google-Konto nötig, das in diesem Build nicht verfügbar ist.',
  },

  collectionRename: {
    menuItem: 'Sammlungs-ID ändern',
    title: 'Sammlungs-ID ändern',
    allow: 'Zugriff erlauben und Sammlungs-ID ändern',
    newId: 'Neue Sammlungs-ID',
    problems: {
      empty: 'Geben Sie eine Sammlungs-ID ein',
      slash: 'Eine Sammlungs-ID darf kein / enthalten',
      dots: 'Eine Sammlungs-ID darf nicht . oder .. sein',
      reserved: 'IDs, die mit __ beginnen und enden, sind reserviert',
      too_long: 'Sammlungs-IDs dürfen höchstens 1.500 Byte lang sein',
    },
    change: 'ID ändern',
    scanning: (count: number): string =>
      `Diese Sammlung wird gelesen… ${count === 1 ? '1 Dokument' : `${n(count)} Dokumente`}`,
    renaming: 'ID wird geändert…',
    moveSummary: (documents: number, collections: number): string =>
      collections === 0
        ? `Es werden ${n(documents)} Dokumente verschoben.`
        : `Es werden ${n(documents)} Dokumente verschoben, auch die in ${collections === 1 ? '1 Untersammlung' : `${n(collections)} Untersammlungen`}.`,
    cost: (writes: number, reads: number): string =>
      `${n(writes)} Schreibvorgänge · ${reads === 1 ? '1 Lesevorgang' : `${n(reads)} Lesevorgänge`} zur Prüfung`,
    confirm: 'Verschieben',
    batched: (limit: number): string =>
      `Es sind mehr als ${n(limit)} Dokumente, daher werden sie in Teilen verschoben. Bricht der Vorgang ab, bleiben einige Dokumente unter der alten ID.`,
    confirmBatched: 'In Teilen verschieben',
    moving: (count: number): string => `${count === 1 ? '1 Dokument' : `${n(count)} Dokumente`} verschoben…`,
    stop: 'Anhalten',
    stopping: 'Wird angehalten…',
    halted: (count: number): string =>
      `Angehalten, nachdem ${count === 1 ? '1 Dokument' : `${n(count)} Dokumente`} verschoben wurden.`,
    resume: 'Weiter verschieben',
    merge: 'Zusammenführen',
    stops: {
      missing: 'Diese Sammlung enthält keine Dokumente. Es wurde nichts geändert.',
      exists: 'Die Sammlung unter der neuen ID enthält bereits Dokumente. Es wurde nichts geändert.',
      stale:
        'Die Dokumente haben sich geändert, nachdem Firexport sie gelesen hat. Es wurde nichts geändert – versuchen Sie es erneut.',
    },
    halts: {
      exists: 'Unter der neuen ID gibt es bereits ein Dokument mit derselben ID.',
      stale: 'Die Dokumente haben sich nach dem Lesen durch Firexport weiter geändert.',
      scan: 'Firexport konnte den Rest der Sammlung nicht lesen.',
      consent: 'Sie müssen den Zugriff erlauben.',
      permission: 'Dieses Google-Konto darf diese Sammlung nicht verschieben.',
      unavailable: 'Schreiben mit einem Google-Konto ist in diesem Build nicht verfügbar.',
      uncertain: 'Firexport konnte nicht feststellen, ob der letzte Schreibvorgang Google erreicht hat.',
      other: 'Google hat die Änderung abgelehnt.',
    },
    scanFailed: 'Firexport konnte diese Sammlung nicht lesen. Es wurde nichts geändert.',
    failures: {
      consent: 'Sie müssen den Zugriff erlauben. Es wurde nichts geändert.',
      permission: 'Dieses Google-Konto darf diese Sammlung nicht verschieben. Es wurde nichts geändert.',
      unavailable: 'Schreiben mit einem Google-Konto ist in diesem Build nicht verfügbar. Es wurde nichts geändert.',
      uncertain:
        'Firexport konnte nicht feststellen, ob die Änderung Google erreicht hat. Prüfen Sie die Konsole, bevor Sie es erneut versuchen.',
      other: 'Google hat die Änderung abgelehnt. Es wurde nichts geändert.',
    },
    accountUnknown:
      'Firexport konnte nicht feststellen, welches Konto in der Konsole angemeldet ist. Laden Sie die Seite neu und versuchen Sie es erneut.',
    unavailable: 'Zum Ändern einer Sammlungs-ID ist ein Google-Konto nötig, das in diesem Build nicht verfügbar ist.',
  },

  docHistory: {
    button: 'Dokumentverlauf – frühere Versionen ansehen und wiederherstellen',
    title: 'Dokumentverlauf',
    allow: 'Zugriff erlauben und Dokumentverlauf ansehen',
    accountUnknown:
      'Firexport konnte nicht feststellen, welches Konto in der Konsole angemeldet ist. Laden Sie die Seite neu und versuchen Sie es erneut.',
    unavailable: 'Der Dokumentverlauf braucht ein Google-Konto, das in diesem Build nicht verfügbar ist.',
    olderLocked: 'Es gibt ältere Versionen.',
    unlockOlder: 'Mit Pro ansehen',
    pitr: {
      enabled: 'Sie können die letzten 7 Tage wiederherstellen.',
      disabled: 'Sie können nur die letzte Stunde wiederherstellen.',
    },
    enablePitr: '7 Tage aktivieren',
    loading: 'Versionen werden gelesen…',
    searching: 'Die letzte Version vor dem Löschen wird gesucht…',
    now: 'Jetzt',
    deletedNow: 'Existiert derzeit nicht',
    perMinute: 'pro Minute',
    perMinuteNote:
      'Für Zeitpunkte, die länger als eine Stunde zurückliegen, behält Firestore eine Version pro Minute – den letzten Schreibvorgang in dieser Minute.',
    created: (time: string) => `Erstellt am ${time}`,
    noOlder: 'Ältere Versionen werden nicht aufbewahrt.',
    loadMore: 'Ältere Versionen laden',
    jumpLabel: 'Zu einem Zeitpunkt springen',
    jump: 'Los',
    jumped: (time: string) => `Versionen zum Zeitpunkt ${time} und davor`,
    jumpMissing: 'Zu diesem Zeitpunkt gab es das Dokument nicht.',
    jumpOutOfRange: 'Dieser Zeitpunkt liegt außerhalb des aufbewahrten Verlaufs.',
    deletedBetween: (from: string, to: string) => `Gelöscht zwischen ${from} und ${to}.`,
    deletedNotFound:
      'Firexport hat dieses Dokument im aufbewahrten Verlauf nicht gefunden. Wenn Sie ungefähr wissen, wann es existierte, springen Sie zu diesem Zeitpunkt.',
    pickVersion: 'Wählen Sie eine Version, um sie mit dem aktuellen Dokument zu vergleichen.',
    sameAsNow: 'Gleich wie jetzt.',
    changeKinds: {
      added: 'Kommt zurück',
      removed: 'Fällt weg',
      changed: 'Ändert sich',
    },
    changes: (count: number): string =>
      count === 1
        ? `Das Wiederherstellen dieser Version ändert 1 Feld`
        : `Das Wiederherstellen dieser Version ändert ${n(count)} Felder`,
    showJson: 'Diese Version als JSON',
    restoreDocument: 'Diese Version wiederherstellen',
    recreate: 'Aus dieser Version neu erstellen',
    restoreFields: (count: number): string =>
      count === 1 ? `1 Feld wiederherstellen` : `${n(count)} Felder wiederherstellen`,
    confirmDocument: (time: string) =>
      `Das ganze Dokument durch die Version vom ${time} ersetzen? Felder, die diese Version nicht hatte, werden entfernt.`,
    confirmFields: (count: number, time: string): string =>
      count === 1
        ? `1 Feld auf die Version vom ${time} zurücksetzen? Die anderen Felder bleiben unverändert.`
        : `${n(count)} Felder auf die Version vom ${time} zurücksetzen? Die anderen Felder bleiben unverändert.`,
    confirmRecreate: (time: string) => `Dieses Dokument aus der Version vom ${time} neu erstellen?`,
    keeps:
      'Untersammlungen bleiben unberührt. Eine Wiederherstellung ist eine neue Version, Sie können sie also in diesem Verlauf rückgängig machen.',
    confirm: 'Wiederherstellen',
    restoring: 'Wird wiederhergestellt…',
    restored: 'Wiederhergestellt. Die Konsole aktualisiert sich von selbst.',
    reads: (count: number): string => (count === 1 ? `1 Lesevorgang` : `${n(count)} Lesevorgänge`),
    stale:
      'Das Dokument hat sich geändert, nachdem Firexport es gelesen hat. Es wurde nichts wiederhergestellt – laden Sie den Verlauf neu.',
    reload: 'Verlauf neu laden',
    failures: {
      consent: 'Sie müssen den Zugriff erlauben. Es wurde nichts wiederhergestellt.',
      permission: 'Dieses Google-Konto darf nicht in dieses Dokument schreiben. Es wurde nichts wiederhergestellt.',
      unavailable:
        'Schreiben mit einem Google-Konto ist in diesem Build nicht verfügbar. Es wurde nichts wiederhergestellt.',
      uncertain:
        'Firexport konnte nicht feststellen, ob die Wiederherstellung Google erreicht hat. Prüfen Sie das Dokument, bevor Sie es erneut versuchen.',
      other: 'Google hat die Wiederherstellung abgelehnt. Es wurde nichts wiederhergestellt.',
    },
    readFailures: {
      consent: 'Sie müssen den Zugriff erlauben.',
      permission: 'Dieses Google-Konto darf den Verlauf dieses Dokuments nicht lesen.',
      unavailable: 'Lesen mit einem Google-Konto ist in diesem Build nicht verfügbar.',
      uncertain: 'Firexport konnte den Verlauf dieses Dokuments nicht lesen.',
      other: 'Firexport konnte den Verlauf dieses Dokuments nicht lesen.',
    },
  },

  panelGoTo: {
    button: (collectionId: string) => `Per ID zu einem Dokument in ${collectionId} wechseln`,
    title: 'Zu Dokument wechseln',
    placeholder: 'Dokument-ID einfügen oder eingeben',
    enterHint: 'Drücken Sie die Eingabetaste, um zu dieser ID zu wechseln – ob unten aufgeführt oder nicht.',
    loaded: 'In dieser Sammlung geladen',
    loadedCount: (count: string) => `In dieser Sammlung geladen (${count})`,
    loadedOf: (shown: number, count: string) => `In dieser Sammlung geladen (${n(shown)} von ${count})`,
    noMatch: 'Nichts Geladenes passt – die Eingabetaste wechselt trotzdem dorthin.',
    openToPreview: 'Öffnen Sie diese Sammlung, um ihre IDs zu sehen.',
  },

  panelListFields: {
    button: (collectionId: string) => `Feldwerte in der Liste von ${collectionId} anzeigen`,
    title: 'Felder in der Liste',
    count: (selected: number, max: number) => `${n(selected)}/${n(max)}`,
    placeholder: 'Feld suchen',
    noFields: 'Keine Felder geladen',
    noMatch: 'Keine passenden Felder',
  },

  quickQuery: {
    title: 'Schnellabfragen',
    newTitle: 'Neue Schnellabfrage',
    editTitle: 'Schnellabfrage bearbeiten',
    edit: 'Bearbeiten',
    editNamed: (name: string) => `${name} bearbeiten`,
    collection: 'Sammlung',
    run: 'Ausführen',
    value: 'Wert',
    listPlaceholder: 'a, b, c',
    badValue: 'Dieser Wert passt nicht zum Typ dieses Filters.',
    freeUsed: (used: number, limit: number) => `${n(used)} von ${n(limit)} kostenlos`,
    failed: {
      blocked: 'Diese Schnellabfrage kann hier nicht ausgeführt werden.',
      panel:
        'Der Filter der Console ließ sich nicht ausfüllen. Versuchen Sie es erneut oder stellen Sie ihn von Hand ein.',
      noScope: 'Führen Sie den Abfrage-Builder zuerst für eine Sammlung aus.',
      noCollection: 'Geben Sie die Sammlung ein, auf die sie angewendet wird.',
      editorWrite: 'In den Abfrageeditor konnte nicht geschrieben werden.',
      runButton:
        'Die Abfrage steht im Editor, aber die Schaltfläche „Ausführen“ der Console wurde nicht gefunden. Führen Sie sie dort aus.',
      runDisabled:
        'Die Abfrage steht im Editor, aber die Schaltfläche „Ausführen“ der Console ist deaktiviert. Führen Sie sie dort aus, sobald sie wieder aktiv ist.',
    },
    block: {
      panel_no_field: 'Der Filter der Bereichsansicht braucht ein Feld zum Filtern oder Sortieren.',
      panel_many: 'Der Filter der Bereichsansicht nimmt ein Feld mit einer Bedingung oder einer Sortierung.',
      panel_null: 'Der Filter der Bereichsansicht kann nicht mit null vergleichen.',
      panel_sort: 'Der Filter der Bereichsansicht kann mit dieser Bedingung nicht sortieren.',
      panel_values: 'Der Filter der Bereichsansicht nimmt bis zu 10 Werte.',
      panel_document_id: 'Der Filter der Bereichsansicht kann nicht nach Dokument-ID filtern.',
      builder_values:
        'Der Abfrage-Builder nimmt bis zu 10 not-in-Werte und bis zu 30 Kombinationen aus in- und array-contains-any-Werten.',
      builder_combo:
        'Der Abfrage-Builder nimmt nur einen not-in- oder !=-Filter, und not-in lässt sich nicht mit in, array-contains-any oder != kombinieren.',
      mongo_array: 'Nicht im MongoDB-Kompatibilitätsmodus (kein array-contains).',
      mongo_dollar: 'Nicht im MongoDB-Kompatibilitätsmodus (Feldnamen dürfen nicht mit $ beginnen).',
    },
    worksIn: 'Funktioniert in',
    surfaces: { panel: 'Filter der Bereichsansicht', builder: 'Abfrage-Builder', editor: 'Abfrageeditor' },
    name: 'Name',
    namePlaceholder: 'Neueste zuerst',
    askGemini: 'Gemini fragen',
    geminiPrompt: (query: string) =>
      `Geben Sie dieser Firestore-Schnellabfrage einen Namen für ihre Schaltfläche. Wer die Schaltfläche sieht, soll sofort wissen, was sie zeigt — also einfache Worte, wie ein Mensch sie wählen würde, 1 bis 3 Wörter. Übernehmen Sie keine Feldnamen, Operatoren oder Wörter wie aufsteigend, absteigend, sortiert oder Filter; sagen Sie natürlich, was die Bedingung bedeutet. Die Schaltfläche erscheint nur in dieser Sammlung, der Sammlungsname kann also entfallen. Zum Beispiel: updatedAt absteigend → Zuletzt bearbeitet, createdAt absteigend mit Limit 10 → Neueste 10, qty < 5 → Wenig Bestand, deletedAt != null → Gelöscht, status == "paid" → Bezahlt, eine bei jeder Ausführung eingegebene E-Mail → Nach E-Mail suchen. Antworten Sie nur mit dem Namen.\n\n${query}`,
    geminiWaiting: 'Warten auf Gemini…',
    geminiSetup: 'Richten Sie Gemini in Firebase ein',
    geminiNoPermission: 'Keine Berechtigung, Gemini in diesem Projekt zu verwenden',
    geminiFailed: 'Gemini konnte nicht geöffnet werden',
    nameFailed: 'Konnte nicht benannt werden',
    nameByAi: 'Von Gemini benannt',
    geminiAutoSendOffer: 'Fragen automatisch senden?',
    geminiAutoSendYes: 'Ja',
    geminiAutoSendNo: 'Nein',
    geminiAutoSendWhere: 'Sie können es im Firexport-Pop-up unter Einstellungen › Gemini einschalten',
    questionPlaceholder: 'Wonach suchen Sie?',
    questionSend: 'Gemini fragen',
    questionStop: 'Stoppen',
    questionFailed: 'Daraus ließ sich keine Abfrage machen',
    saveCurrent: 'Aktuellen Filter speichern',
    questionPrompt: {
      intro: 'Machen Sie aus der folgenden Anfrage eine einzige Firestore-Abfrage.',
      collection: (id: string) => `Sammlung: ${id}`,
      fields: (list: string) => `In dieser Sammlung gesehene Felder: ${list}`,
      shape: 'Antworten Sie mit einem JSON-Objekt in einem Codeblock, in dieser Form:',
      ops: 'op ist eines von ==, !=, <, <=, >, >=, in, not-in, array-contains, array-contains-any. Bei in, not-in und array-contains-any ist value eine Liste.',
      values: 'Ein Wert kann nur ein String, eine Zahl, true, false oder null sein — Datum und Uhrzeit gehen nicht.',
      documentId: (field: string) => `Die Dokument-ID ist das Feld ${field}.`,
      omit: 'Lassen Sie nicht benötigte filters, sorts oder limit weg. Alle filters werden mit AND verknüpft.',
      panel:
        'Nur ein Feld: ein Filter darauf oder eine Sortierung danach. Ein Filter mit ==, !=, in, not-in, array-contains oder array-contains-any kann nicht sortiert werden. null und die Dokument-ID gehen nicht.',
      mongo: 'array-contains und array-contains-any gehen nicht, und ein Feldname darf nicht mit $ beginnen.',
      decline: 'Lässt sich die Anfrage so nicht schreiben, antworten Sie statt mit JSON in einem Satz, warum.',
      request: (text: string) => `Anfrage: ${text}`,
    },
    filters: 'Filter',
    field: 'Feld',
    operator: 'Operator',
    type: 'Typ',
    askedValue: 'Wird beim Ausführen abgefragt',
    ask: 'Abfragen',
    askHint: 'Wert leer lassen und bei jeder Ausführung dieser Schnellabfrage eingeben',
    addFilter: 'Filter hinzufügen',
    removeFilter: 'Filter entfernen',
    sorts: 'Sortierung',
    direction: 'Richtung',
    asc: 'Aufsteigend',
    desc: 'Absteigend',
    addSort: 'Sortierung hinzufügen',
    removeSort: 'Sortierung entfernen',
    limit: 'Limit',
    limitPlaceholder: (count: number) => `Standard: ${n(count)}`,
    emptyDraft: 'Fügen Sie einen Filter, eine Sortierung oder ein Limit hinzu.',
    fixMarked: 'Füllen Sie die markierten Felder aus.',
    saveError: 'Speichern fehlgeschlagen. Versuchen Sie es erneut.',
    goneError: 'Diese Schnellabfrage wurde in einem anderen Tab gelöscht und daher nicht gespeichert.',
    freeFull: (limit: number) =>
      limit === 1
        ? 'Ihre kostenlose Schnellabfrage ist belegt.'
        : `Alle ${n(limit)} kostenlosen Schnellabfragen sind belegt.`,
    elsewhere: (list: string, more: number) => `Anderswo: ${list}${more > 0 ? ` und ${n(more)} weitere` : ''}.`,
    listJoiner: ', ',
    elsewhereTitle: 'In anderen Sammlungen, Projekten und Datenbanken',
    runsNowhere:
      'Diese Schnellabfrage kann in dieser Datenbank nirgends ausgeführt werden und lässt sich daher nicht speichern. Beheben Sie, was „Funktioniert in“ markiert.',
    remove: 'Löschen',
    removeConfirm: 'Wirklich löschen?',
  },

  /**
   * The Console usage tab at the end of the Firestore tab bar (firestore/ReadMeterTab.tsx; `Read meter` until
   * 2026-12-11).
   */
  readMeterTab: {
    label: 'Console-Nutzung – Firestore-Lese-, Schreib- und Löschvorgänge dieser Console (wird in neuem Tab geöffnet)',
    text: 'Console-Nutzung',
  },

  queryExplain: {
    title: 'Zusammenfassung der Abfrageerklärung',
    returned: 'Zurückgegeben',
    reads: 'Abgerechnete Lesevorgänge',
    serverTime: 'Serverzeit',
    milliseconds: (ms: number) =>
      `${ms < 1 ? ms.toLocaleString(INTL, { maximumFractionDigits: 1 }) : n(Math.round(ms))} ms`,
    readsEquals: (reads: number) => `${n(reads)} ${reads === 1 ? 'Lesevorgang' : 'Lesevorgänge'} =`,
    documents: (count: number) => `${n(count)} ${count === 1 ? 'Dokument' : 'Dokumente'}`,
    indexEntries: (entries: number, reads: number) =>
      `${n(entries)} ${entries === 1 ? 'Indexeintrag' : 'Indexeinträge'} (${n(reads)} ${reads === 1 ? 'Lesevorgang' : 'Lesevorgänge'}, 1 je ${n(1000)})`,
    minimumCharge: (count: number) => `Mindestgebühr ${n(count)}`,
    billingDetails: 'Abrechnungsdetails',
    billingItem: (key: string, value: number) => `${key} ${n(value)}`,
    indexEntriesScanned: 'Durchsuchte Indexeinträge',
    documentsScanned: 'Durchsuchte Dokumente',
    perResult: (ratio: number) =>
      `${ratio.toLocaleString(INTL, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} durchsuchte Indexeinträge pro Ergebnis`,
    indexesUsed: 'Verwendete Indexe',
    collectionId: 'Sammlungs-ID',
    indexedFields: 'Indexierte Felder',
    queryScope: 'Abfragebereich',
    indexKind: 'Typ',
    kindAutomatic: 'Automatisch',
    kindComposite: 'Zusammengesetzt',
    helpAbout: (topic: string) => `Mehr über ${topic}`,
    helpFields:
      'Jedes Feld ist ↑ aufsteigend oder ↓ absteigend sortiert. Die Dokument-ID (__name__) wird automatisch am Ende des Index angefügt, damit jeder Eintrag eindeutig ist.',
    helpScope:
      'Ein Index mit Sammlungsbereich dient Abfragen in einer Sammlung. Ein Index mit Sammlungsgruppenbereich dient Abfragen über alle Sammlungen mit derselben ID.',
    helpAutomatic:
      'Firestore erstellt für jedes Feld automatisch einen Einzelfeldindex. Diese haben keine Index-ID und werden auf dem Tab „Indexe“ der Console unter den automatischen Indexeinstellungen verwaltet.',
    documentId: 'Dokument-ID',
    ascending: 'aufsteigend',
    descending: 'absteigend',
    scopeCollection: 'Sammlung',
    scopeCollectionGroup: 'Sammlungsgruppe',
    scopeIncludesAncestors: 'Mit Vorfahren',
    usedTogether: (count: number) => `${n(count)} Indexe wurden zusammen verwendet`,
  },

  pipelineExplain: {
    readUnits: 'Leseeinheiten',
    latency: 'Latenz',
    dataRead: 'Gelesene Daten',
    rowsScanned: 'Durchsuchte Zeilen',
    tree: 'Ausführungsbaum',
    node: 'Knoten',
    recordsReturned: 'Zurückgegebene Zeilen',
    localTime: 'Eigene Zeit',
    scanned: (count: number) => `${n(count)} durchsucht`,
    helpTree:
      'Die unteren Knoten lesen aus dem Speicher, und die Zeilen wandern nach oben bis zum obersten Knoten, der das Ergebnis zurückgibt. Die eigene Zeit ist die Zeit nur in diesem Knoten, ohne die Knoten darunter.',
    helpReadUnits:
      'Die Enterprise-Edition rechnet Lesevorgänge in Leseeinheiten ab – eine je 4 KiB gelesener Daten. Indexeinträge und Dokumente werden getrennt gezählt.',
    nodes: {
      TableScan: 'Durchsucht die ganze Sammlung ohne Index. Die Kosten wachsen mit der Größe der Sammlung.',
      SequentialScan: 'Liest einen zusammenhängenden Bereich eines Index.',
      SeekingScan: 'Liest mehrere getrennte Bereiche eines Index.',
      UniqueScan: 'Liest einen Bereich eines Index und entfernt Duplikate im Speicher.',
      IndexSeek: 'Sucht Indexbereiche mit Werten, die erst zur Laufzeit feststehen.',
      Fetch: 'Liest die vollständigen Dokumente zu den erhaltenen Indexeinträgen.',
      Filter: 'Gibt nur die Zeilen weiter, die einem Ausdruck entsprechen.',
      Compute: 'Wertet Ausdrücke aus und speichert die Ergebnisse in Variablen.',
      MajorSort: 'Sortiert alle Zeilen im Speicher. Mit einem Limit behält er nur die obersten.',
      HashAggregate: 'Gruppiert und aggregiert Zeilen im Speicher.',
      StreamAggregate: 'Aggregiert Zeilen gruppenweise, wenn sie gruppiert ankommen.',
      Limit: 'Gibt nur die ersten Zeilen bis zum Limit weiter.',
      Offset: 'Überspringt eine feste Anzahl von Zeilen.',
    },
  },

  explainView: {
    title: 'Ansicht',
    raw: 'Rohausgabe',
    split: 'Geteilt',
    visual: 'Visuell',
    rawHint: 'Ausgabe der Console unverändert anzeigen',
    splitHint: 'Übersichtskarte über der Rohausgabe anzeigen',
    visualHint: 'Nur die Übersichtskarte anzeigen',
    current: (view: string) => `Ansicht: ${view}`,
  },

  resultChart: {
    button: 'Diagramm',
    kindsTitle: 'Diagrammtyp',
    kinds: {
      bar: 'Balken',
      line: 'Linie',
      area: 'Fläche',
      donut: 'Ring',
      scatter: 'Streuung',
      kpi: 'Zahl',
      histogram: 'Histogramm',
    },
    stackedArea: 'Gestapelte Fläche',
    stackedBar: 'Gestapelte Balken',
    groupedBar: 'Gruppierte Balken',
    reset: 'Zurücksetzen',
    copyPng: 'PNG kopieren',
    savePng: 'PNG speichern',
    saveSvg: 'SVG speichern',
    copyData: 'Daten kopieren',
    basis: (count: number, clock: string): string =>
      `${n(count)} ${count === 1 ? 'Ergebnis' : 'Ergebnisse'} · ausgeführt um ${clock}`,
    basisUpdated: (count: number, clock: string): string =>
      `${n(count)} ${count === 1 ? 'Ergebnis' : 'Ergebnisse'} · aktualisiert um ${clock}`,
    limitReached: (limit: number) => `limit ${n(limit)} erreicht`,
    rowCount: 'Anzahl',
    aggOf: {
      sum: (column: string) => `Summe von ${column}`,
      avg: (column: string) => `Durchschnitt von ${column}`,
      count: (column: string) => `Anzahl von ${column}`,
      countDistinct: (column: string) => `Eindeutige Werte von ${column}`,
      min: (column: string) => `Minimum von ${column}`,
      max: (column: string) => `Maximum von ${column}`,
    },
    by: {
      hour: 'pro Stunde',
      day: 'pro Tag',
      week: 'pro Woche',
      month: 'pro Monat',
      quarter: 'pro Quartal',
      year: 'pro Jahr',
    },
    byColumn: (column: string) => `nach ${column}`,
    histogramOf: (column: string) => `Anzahl nach ${column}`,
    bins: (count: number): string => `${n(count)} ${count === 1 ? 'Intervall' : 'Intervalle'}`,
    titleOf: (values: string, by: string) => `${values}, ${by}`,
    countBasis: 'Nach Anzahl',
    topGrouped: (shown: number, rest: number) => `Top ${n(shown)} · ${n(rest)} weitere unter Sonstige`,
    topCut: (shown: number, rest: number) => `Top ${n(shown)} · ${n(rest)} weitere ausgelassen`,
    downsampled: (points: number) => `Auf ${n(points)} Punkte pro Reihe reduziert`,
    sampled: (points: number) => `Auf ${n(points)} Punkte reduziert`,
    excluded: (count: number): string =>
      count === 1 ? '1 Wert anderen Typs ausgelassen' : `${n(count)} Werte anderen Typs ausgelassen`,
    negatives: (count: number): string =>
      count === 1 ? '1 negativer Wert ausgelassen' : `${n(count)} negative Werte ausgelassen`,
    dropped: {
      x: (column: string) => `Feld ${column} fehlt – X-Achse entfernt`,
      y: (column: string) => `Feld ${column} fehlt – Wert entfernt`,
      series: (column: string) => `Feld ${column} fehlt – Aufteilung entfernt`,
    },
    nothing: 'Keine Felder für ein Diagramm',
    emptyValue: '(kein Wert)',
    other: 'Sonstige',
    total: 'Gesamt',
    quarter: (quarter: number) => `Q${quarter}`,
    quarterOfYear: (year: number, quarter: number) => `Q${quarter} ${year}`,
    panel: {
      x: 'X-Achse',
      timeUnit: 'Zeiteinheit',
      value: 'Wert',
      agg: 'Aggregation',
      series: 'Aufteilung',
      sort: 'Sortierung',
      top: 'Anzeigen',
      stack: 'Stapelung',
      bins: 'Intervalle',
      auto: 'Auto',
      none: 'Keine',
      units: { hour: 'Stunde', day: 'Tag', week: 'Woche', month: 'Monat', quarter: 'Quartal', year: 'Jahr' },
      aggs: {
        sum: 'Summe',
        avg: 'Durchschnitt',
        count: 'Anzahl',
        countDistinct: 'Eindeutige Anzahl',
        min: 'Minimum',
        max: 'Maximum',
      },
      sorts: {
        x: 'X-Reihenfolge',
        xDesc: 'X-Reihenfolge umgekehrt',
        asc: 'Wert aufsteigend',
        desc: 'Wert absteigend',
      },
      topOf: (count: number) => `Top ${n(count)}`,
      stacks: { stacked: 'Gestapelt', percent: '100 % gestapelt' },
      axis: 'Achse',
      orientation: 'Ausrichtung',
      vertical: 'Vertikal',
      horizontal: 'Horizontal',
      logScale: 'Logarithmische Skala',
      zeroBase: 'Bei 0 beginnen',
      display: 'Anzeige',
      showValues: 'Wertbeschriftungen',
      legend: 'Legende',
      legends: { top: 'Oben', right: 'Rechts', hidden: 'Ausgeblendet' },
      title: 'Titel',
      axisNames: 'Achsennamen',
    },
    gemini: 'Gemini-Vorschlag',
    geminiUndo: 'Rückgängig',
    geminiFailed: 'Der Gemini-Vorschlag konnte nicht gelesen werden',
    originals: {
      allow: 'Zugriff erlauben und mit Originalen zeichnen',
      withOriginals: 'Mit Originalen zeichnen',
      asIs: 'Unverändert zeichnen',
    },
    prompt: {
      intro: 'Schlage das beste Diagramm für dieses Firestore-Abfrageergebnis vor.',
      collection: (collectionId: string) => `Sammlung: ${collectionId}`,
      query: (outline: string) => `Abfrage: ${outline}`,
      question: (text: string) => `Anfrage, aus der die Abfrage entstand: ${text}`,
      rows: (count: number) => `Zeilen: ${n(count)}`,
      columns: 'Spalten (Name | Typ | Bedeutung | Werte | eindeutig | leer):',
      candidates: 'Von Regeln gewählte Diagramme:',
      shape: 'Antworte mit genau einem JSON-Objekt in einem Codeblock, in dieser Form:',
      useColumns: 'Verwende nur die oben aufgeführten Spaltennamen.',
      pick: 'Setze candidateId auf die ID eines der Diagramme oben, wenn es das beste ist; sonst auf null.',
      rationale: 'Schreibe rationale als einen kurzen Satz auf Deutsch.',
    },
  },

  /** `popup`, further down: the toolbar popup (entrypoints/popup/). */
  cloudBackup: {
    restored: (count: number): string =>
      count === 1
        ? '1 Schnellabfrage aus der Cloud wiederhergestellt.'
        : `${n(count)} Schnellabfragen aus der Cloud wiederhergestellt.`,
    restoredAndOn: (count: number): string =>
      `Angemeldet · ${count === 1 ? '1 Schnellabfrage' : `${n(count)} Schnellabfragen`} und Einstellungen wiederhergestellt`,
    turnedOn: 'Angemeldet · Einstellungen wiederhergestellt',
    startedSaving: 'Angemeldet · Einstellungen werden gemerkt',
    allowButton: 'Anmelden und Einstellungen merken',
    allowing: 'Google wird geöffnet…',
    allowFailed: 'Die Anmeldung ist fehlgeschlagen. Versuchen Sie es erneut.',
  },

  news: {
    title: 'Neuigkeiten',
    kinds: { feature: 'Neu', notice: 'Hinweis' },
    view: 'Ansehen',
    unseen: 'Ungelesen',
    items: {
      featureSwitches: 'Funktionen einzeln ein- und ausschalten',
      explainGemini: 'Gemini zur Abfrageerklärung fragen',
      scriptExplain: 'Lesevorgänge und Indexe jeder Skript-Abfrage',
      jsQuery: 'Skripte in der Konsole',
      resultChart: 'Abfrageergebnisse als Diagramm',
      freePlanOneProject: 'Free hat jetzt alle Funktionen in 1 aktiven Projekt',
      queryInWords: 'Abfragen in eigenen Worten',
      consoleUsage: 'Console-Nutzung zählt jetzt auch Schreib- und Löschvorgänge',
      quickQueryAutoName: 'Schnellabfragen benennen sich selbst',
    },
  },

  popup: {
    settings: 'Einstellungen',
    readMeter: 'Console-Nutzung',
    changelog: 'Änderungsprotokoll',
    checkForUpdates: 'Nach Updates suchen',
    updateChecking: 'Wird geprüft…',
    upToDate: (version: string) => `${version} · Aktuell`,
    updating: (version: string) => (version ? `Update auf ${version}…` : 'Wird aktualisiert…'),
    updateThrottled: 'Später erneut versuchen',
    updateFailed: 'Prüfung fehlgeschlagen',
    feedback: 'Feedback senden',
    feedbackLead: 'Ein Fehler, eine Idee oder eine Frage? Ihre Nachricht geht direkt an den Entwickler.',
    feedbackKindLegend: 'Thema',
    feedbackKinds: { bug: 'Fehler', idea: 'Idee', question: 'Frage', other: 'Sonstiges' },
    feedbackMessage: 'Nachricht',
    feedbackMessagePlaceholder: 'Was ist passiert, oder was würde Ihnen helfen?',
    feedbackEmailLabel: 'Ihre E-Mail-Adresse, nur wenn Sie eine Antwort möchten',
    feedbackEmailPlaceholder: 'sie@beispiel.de',
    feedbackAttached: 'Ihre Firexport-Version, Ihr Browser und eine Installations-ID werden mitgesendet.',
    feedbackSend: 'Senden',
    feedbackSending: 'Wird gesendet…',
    feedbackThanksTitle: 'Vielen Dank',
    feedbackThanksBody:
      'Ihre Nachricht ist beim Entwickler angekommen. Wenn Sie eine E-Mail-Adresse hinterlassen haben, kommt die Antwort dorthin.',
    feedbackFailed: 'Ihre Nachricht wurde nicht gesendet. Versuchen Sie es erneut oder schreiben Sie an {email}.',
    feedbackOrEmail: 'Lieber per E-Mail? {email}',
    features: {
      title: 'Neu in der Firebase Console',
      copyJson: 'Als JSON kopieren',
      turnAllOn: 'Alle einschalten',
      off: 'Aus',
      pages: { rules: 'Regeln', indexes: 'Indexe', insights: 'Abfragestatistiken' },
      spots: {
        query: 'Abfrage-Builder · Abfrageeditor',
        viewSwitch: 'Ansichtsauswahl',
        tabs: 'Tabs',
        users: 'Nutzerliste',
      },
    },
    openConsole: 'Firebase Console öffnen',
    plan: 'Tarif',
    seePlans: 'Tarife ansehen',
    activateKey: 'Schlüssel aktivieren',
    checkingLicense: 'Lizenz wird geprüft',
    errorOccurred: 'Ein Fehler ist aufgetreten.',
    basicBlurb: 'Alle Funktionen in 1 aktiven Projekt. Pro funktioniert in allen Projekten.',
    advancedTier: (tier: string) => `Pro · ${tier}`,
    subscription: 'Abo',
    lifetime: 'Lebenslang',
    license: 'Lizenz',
    activations: 'Aktivierungen',
    activationsOf: (used: number, limit: number) => `${n(used)} von ${n(limit)}`,
    activationsUnlimited: (used: number) => `${n(used)} (unbegrenzt)`,
    expires: 'Läuft ab',
    never: 'Nie',
    activated: 'Aktiviert',
    deactivateConfirm: 'Lizenz in diesem Browser deaktivieren? Reaktivieren ist vor Ablauf jederzeit möglich.',
    keepIt: 'Behalten',
    deactivating: 'Wird deaktiviert…',
    deactivate: 'Deaktivieren',
    useAnotherKey: 'Anderen Schlüssel verwenden',
    getLicense: 'Lizenz erwerben',
    haveKey: 'Ich habe einen Schlüssel',
    activateTitle: 'Lizenz aktivieren',
    activateBlurb: 'Den Lizenzschlüssel erhalten Sie nach dem Kauf per E-Mail.',
    licenseKey: 'Lizenzschlüssel',
    pasteKey: 'Lizenzschlüssel einfügen',
    activating: 'Wird aktiviert…',
    activate: 'Aktivieren',
    invalidKey: 'Ungültiger Lizenzschlüssel',
    saved: 'Gespeichert',
    saveError: 'Ihre Einstellungen konnten nicht gespeichert werden. Versuchen Sie es noch einmal.',
    googleAccount: 'Google-Konto',
    googleConnect: 'Anmelden',
    googleConnectAnother: 'Mit einem anderen Konto anmelden',
    googleConnecting: 'Google wird geöffnet…',
    googleUnavailable: 'In diesem Build nicht verfügbar.',
    googleDisconnect: 'Abmelden',
    googleDisconnecting: 'Wird abgemeldet…',
    googleCancelled: 'Anmeldung abgebrochen.',
    googleConnectError: 'Die Anmeldung ist fehlgeschlagen. Versuchen Sie es erneut.',
    googleDisconnectError: 'Die Abmeldung ist fehlgeschlagen. Versuchen Sie es erneut.',
    googleLoadError: 'Verbundene Konten konnten nicht gelesen werden. Versuchen Sie es noch einmal.',
    googleSignedOut: 'Nicht angemeldet',
    googleAllowAccess: 'Zugriff erlauben',
    privacy: 'Datenschutzerklärung',
    accountProjects: (count: number): string => (count === 1 ? '1 Projekt' : `${n(count)} Projekte`),
    backupIssues: {
      reconnect: 'Sie müssen sich anmelden.',
      deleted_elsewhere:
        'Das Gespeicherte wurde auf einem anderen Computer gelöscht, daher wurde dieser Computer abgemeldet.',
      schema_newer:
        'Das wurde von einer neueren Firexport-Version gespeichert. Aktualisieren Sie Firexport, um weiter zu speichern.',
      too_large: 'Die Schnellabfragen eines Projekts sind zu groß zum Speichern.',
      unreachable: 'Die Cloud war nicht erreichbar. Firexport versucht es nach Ihrer nächsten Änderung erneut.',
      rejected: 'Die Cloud hat das Speichern abgelehnt. Firexport versucht es nach einem Neustart des Browsers erneut.',
    },
  },

  /** The Console usage page (entrypoints/meter/; the read meter until 2026-12-11). */
  meter: {
    crumb: 'Console-Nutzung',
    hideTab: 'Tab in der Console ausblenden',
    showTab: 'Tab in der Console einblenden',
    hideTabHint:
      'Blendet den Tab „Console-Nutzung“ bei den Firestore-Tabs der Firebase Console aus. Über die Firexport-Schaltfläche in der Symbolleiste lässt sich diese Seite weiterhin öffnen.',
    tabHidden:
      'Der Tab „Console-Nutzung“ ist in der Firebase Console ausgeblendet. Diese Seite können Sie jederzeit über die Firexport-Schaltfläche in der Symbolleiste des Browsers öffnen.',
    tabShown: 'Der Tab „Console-Nutzung“ erscheint wieder am Ende der Firestore-Tabs in der Firebase Console.',
    tabToggleError: 'Konnte nicht gespeichert werden. Versuchen Sie es noch einmal.',
    title: 'Console-Nutzung',
    subtitle: 'Firestore-Lese-, Schreib- und Löschvorgänge der Firebase Console und von Firexport in diesem Browser.',
    database: 'Datenbank',
    period: 'Zeitraum',
    noUsage: 'Noch keine Nutzung.',
    noUsageHint: 'Öffnen Sie Firestore-Daten in der Firebase Console, dann erscheinen sie hier.',
    thisTab: 'Dieser Tab',
    today: 'Heute',
    yesterday: 'Gestern',
    last7Days: 'Letzte 7 Tage',
    last30Days: 'Letzte 30 Tage',
    kind: {
      reads: 'Lesevorgänge',
      writes: 'Schreibvorgänge',
      deletes: 'Löschvorgänge',
      readUnits: 'Leseeinheiten',
    },
    since: (clock: string) => `Seit ${clock}`,
    ended: (clock: string) =>
      `Der Console-Tab wurde geschlossen oder neu geladen (${clock}). Öffnen Sie diese Seite aus diesem Tab erneut, um neue Nutzung zu sehen.`,
    otherDatabase: (label: string) => `Dieser Tab hat ${label} verwendet.`,
    watching: (count: number) =>
      `${n(count)} ${count === 1 ? 'Live-Abfrage' : 'Live-Abfragen'} – jede Änderung ist ein weiterer Lesevorgang`,
    liveUpdates: (count: number) => `${n(count)} ${count === 1 ? 'Lesevorgang' : 'Lesevorgänge'} durch Live-Updates`,
    trimmed: (clock: string) => `Einige Einträge vor ${clock} wurden entfernt, um Speicherplatz zu sparen.`,
    bySource: 'Nach Ursache',
    collections: 'Sammlungen',
    collection: 'Sammlung',
    databaseLevel: 'Gesamte Datenbank',
    moreCollections: (count: number) => `${n(count)} weitere`,
    source: {
      listen: 'Geladene & aktualisierte Dokumente',
      run_query: 'Abfrage-Builder-Ausführungen',
      document_list: 'Dokument-ID-Listen',
      panel_filter: 'Filter der Bereichsansicht',
      collection_list: 'Sammlungslisten',
      kind_query: 'Sammlungsauswahl',
      write_check: 'Prüfungen vor dem Speichern oder Löschen',
      firexport_read: 'Firexport',
      script: 'Skript',
      pipeline: 'Abfrageeditor-Ausführungen',
      script_units: 'Skript',
      write: 'Console',
      firexport_write: 'Firexport',
      script_write: 'Skript',
      delete: 'Console',
      firexport_delete: 'Firexport',
      script_delete: 'Skript',
    },
    sourceHint: {
      listen: 'Jedes angezeigte Dokument, dann jede Änderung',
      run_query: 'Jedes Ergebnisdokument, mindestens 1 pro Ausführung',
      document_list: 'Jede ID, die die Bereichsansicht auflistet',
      panel_filter: 'Jedes passende Dokument, höchstens 301 pro Filter',
      collection_list: 'Eine Untersammlungsprüfung pro Dokument',
      kind_query: 'Die Sammlungsliste des Abfrage-Builders',
      write_check: 'Das Dokument vor dem Speichern, Unterdokumente vor dem Löschen',
      firexport_read: 'Dokumentverlauf, Bearbeiten und ID-Änderungen',
      script: 'Jedes vom Code gelesene Dokument',
      pipeline: 'Von Firestore gemeldete Leseeinheiten',
      script_units: 'Von Firestore gemeldete Leseeinheiten',
      write: 'Dokumente und Felder speichern, Felder löschen',
      firexport_write: 'Importe, Bearbeiten und ID-Änderungen',
      script_write: 'Jedes vom Code geschriebene Dokument',
      delete: 'Dokumente löschen, einschließlich Unterdokumenten',
      firexport_delete: 'ID-Änderungen',
      script_delete: 'Jedes vom Code gelöschte Dokument',
    },
    howCounted: 'So wird gezählt',
    notes: {
      estimate: 'Eine Schätzung nach den Firestore-Abrechnungsregeln.',
      scope: 'Nur Console-Tabs in diesem Browser und Firexport – nicht Ihre Apps oder andere Geräte.',
      period: '„Nach Ursache“ und „Sammlungen“ umfassen jeden im Zeitraum genutzten Console-Tab vollständig.',
      local: 'Diese Einträge bleiben auf diesem Gerät.',
    },
    chart: (metric: string, period: string) => `${metric}, ${period}`,
    barValue: (label: string, value: number) => `${label}: ${n(value)}`,
  },

  importDialog: {
    unavailable: 'Der Import ist in diesem Build nicht verfügbar.',
    accountTitle: 'Google-Konto',
    connecting: 'Google wird geöffnet…',
    account: {
      checking: 'Google-Konto wird geprüft …',
      unknownLabel: 'Das in der Konsole angemeldete Konto',
      unknown: 'Es ist nicht erkennbar, mit welchem Google-Konto die Konsole angemeldet ist. Laden Sie die Seite neu.',
      fixAbove: 'Erlauben Sie zuerst oben den Zugriff.',
    },
    allowAccess: 'Zugriff erlauben',
    allowAndImport: 'Zugriff erlauben und importieren',
    accountErrors: {
      load: 'Verbundene Konten konnten nicht gelesen werden. Laden Sie die Seite neu.',
      cancelled: 'Zugriffsanfrage abgebrochen.',
      connect: 'Der Zugriff konnte nicht erlaubt werden. Versuchen Sie es erneut.',
      other_account: 'Sie haben ein anderes Konto als das der Konsole gewählt.',
    },
    dataTitle: 'Daten',
    sourceFile: 'Datei',
    sourceText: 'Text einfügen',
    chooseFile: 'Datei auswählen',
    reading: 'Wird gelesen…',
    dropHint:
      'oder ziehen Sie eine CSV-, JSON- oder JSON-Lines-Datei hierher. Mit Firexport exportierte Dateien funktionieren unverändert.',
    pasteLabel: 'Zu importierender Text',
    pasteHint: 'Fügen Sie CSV, ein JSON-Array oder -Objekt oder JSON Lines ein. Das Format wird am Inhalt erkannt.',
    readText: 'Lesen',
    pastedText: 'Eingefügter Text',
    formats: { csv: 'CSV', json: 'JSON-Array', 'json-map': 'JSON nach Dokument-ID', jsonl: 'JSON Lines' },
    fileErrors: {
      read: 'Diese Datei konnte nicht gelesen werden.',
      noRows: 'Diese Datei enthält keine Dokumente.',
      empty: 'Diese Datei ist leer.',
      tooLarge: (megabytes: number) =>
        `Dateien über ${n(megabytes)} MB können hier nicht importiert werden. Teilen Sie die Datei auf und importieren Sie jeden Teil.`,
      json: 'Das ist kein gültiges JSON.',
      jsonShape:
        'Erwartet wird eine Liste von Objekten oder ein Objekt, dessen Werte Objekte mit der Dokument-ID als Schlüssel sind.',
      jsonRow: (item: number) => `Eintrag ${n(item)} ist kein Objekt.`,
      jsonlLine: (line: number) => `Zeile ${n(line)} ist kein JSON-Objekt.`,
      csvUnterminated: 'Eine Zelle in Anführungszeichen wird nicht geschlossen.',
      csvHeaderEmpty: (column: number) => `Spalte ${n(column)} hat in der ersten Zeile keinen Namen.`,
      csvHeaderDuplicate: (column: string) => `Zwei Spalten heißen ${column}.`,
      csvRowWidth: (row: number) => `Zeile ${n(row)} hat mehr Zellen als die Kopfzeile.`,
    },
    targetTitle: 'Ziel',
    runTitle: 'Importieren',
    runPending: 'Sobald die Daten gelesen sind, können Sie sie hier importieren.',
    stop: 'Anhalten',
    stopping: 'Wird nach diesem Stapel angehalten…',
    progressLabel: 'Importfortschritt',
    progress: (done: number, total: number) => `${n(done)} von ${n(total)}`,
    written: (count: number) => `${n(count)} geschrieben`,
    failed: (count: number) => `${n(count)} fehlgeschlagen`,
    done: 'Import abgeschlossen.',
    doneNone: (failed: number) => `Nichts importiert – ${n(failed)} fehlgeschlagen.`,
    doneWithFailures: (failed: number) => `Import abgeschlossen, aber ${n(failed)} fehlgeschlagen.`,
    resume: (count: number) => `Fortsetzen (${n(count)} übrig)`,
    downloadReport: 'Bericht herunterladen (CSV)',
    another: 'Weitere Daten importieren',
    moreInReport: (count: number) => `${n(count)} weitere im Bericht.`,
    skippedRows: (count: number) =>
      count === 1 ? '1 Zeile wird nicht importiert' : `${n(count)} Zeilen werden nicht importiert`,
    rowLine: (row: number, id: string | null, reason: string) =>
      id === null ? `Zeile ${n(row)}: ${reason}` : `Zeile ${n(row)} (${id}): ${reason}`,
    runErrors: {
      consent: 'Sie müssen den Zugriff erlauben.',
      other: (detail: string) => `Google hat einen Fehler zurückgegeben: ${detail}`,
    },
    closeWhileRunning: 'Stoppen Sie den Import, bevor Sie schließen.',
  },

  firestoreImport: {
    button: (collectionId: string) => `Datei in ${collectionId} importieren`,
    title: 'In Firestore importieren',
    fileSummary: (documents: number, fields: number) =>
      `${n(documents)} ${documents === 1 ? 'Dokument' : 'Dokumente'} · ${n(fields)} ${fields === 1 ? 'Feld' : 'Felder'}`,
    fieldsTitle: 'Felder',
    fieldsPending: 'Sobald die Daten gelesen sind, wählen Sie hier für jedes Feld den Typ.',
    idSource: 'Dokument-IDs',
    idAuto: 'Neue zufällige IDs',
    idKey: 'Schlüssel des JSON-Objekts',
    idAutoNote: 'Jede Zeile wird ein neues Dokument.',
    idPathNote: 'Als Pfad geschriebene IDs wie /users/u1 verwenden ihr letztes Segment.',
    field: 'Feld',
    type: 'Typ',
    example: 'Beispiel',
    issues: 'Probleme',
    typeOf: (field: string) => `Typ von ${field}`,
    types: {
      auto: 'Wie in der Datei',
      string: 'String',
      integer: 'Ganzzahl',
      double: 'Zahl (double)',
      boolean: 'Boolescher Wert',
      timestamp: 'Zeitstempel',
      reference: 'Referenz',
      geopoint: 'Geopunkt',
      bytes: 'Bytes (base64)',
      skip: 'Nicht importieren',
    },
    fieldNameNotAllowed: 'Firestore erlaubt diesen Feldnamen nicht',
    usedAsId: 'Als Dokument-ID verwendet',
    invalidValues: (count: number) =>
      count === 1 ? '1 Wert passt nicht zu diesem Typ' : `${n(count)} Werte passen nicht zu diesem Typ`,
    typesNote:
      'Die vorgeschlagenen Typen stammen aus den Werten der Datei. Zeitstempel können ISO 8601, „2026-08-24 13:16:09“ ' +
      'in der Zeitzone dieses Browsers oder Millisekunden sein. Referenzen können Pfade oder vollständige Namen sein und ' +
      'zeigen auf die Zieldatenbank. Werte in Maps und Arrays behalten ihre JSON-Typen.',
    modeTitle: 'Wenn ein Dokument schon existiert',
    modes: {
      create: {
        label: 'Belassen',
        description:
          'Es werden nur neue Dokumente erstellt. Zeilen, deren ID schon existiert, schlagen fehl und werden aufgelistet.',
      },
      overwrite: {
        label: 'Ersetzen',
        description: 'Das Dokument erhält genau die Felder aus der Datei. Seine anderen Felder werden entfernt.',
      },
      merge: {
        label: 'Zusammenführen',
        description:
          'Schreibt die Felder aus der Datei, auch innerhalb von Maps, und behält die anderen Felder des Dokuments.',
      },
    },
    modeAutoId: 'Neue zufällige IDs treffen nie auf ein vorhandenes Dokument.',
    previewTitle: (row: number) => `Dokument aus Zeile ${n(row)}`,
    previewId: 'Dokument-ID',
    valueKinds: {
      string: 'String',
      integer: 'Ganzzahl',
      double: 'double',
      boolean: 'boolesch',
      null: 'null',
      timestamp: 'Zeitstempel',
      reference: 'Referenz',
      geopoint: 'Geopunkt',
      bytes: 'Bytes',
      map: 'Map',
      array: 'Array',
    },
    problems: {
      valueInvalid: (field: string, type: string) => `${field} ist kein gültiger Wert vom Typ ${type}`,
      nestedArray: (field: string) => `${field} enthält ein Array direkt in einem Array – das erlaubt Firestore nicht`,
      idMissing: 'keine Dokument-ID',
      idInvalid: 'Firestore erlaubt diese Dokument-ID nicht',
      idDuplicate: 'gleiche Dokument-ID wie eine frühere Zeile',
    },
    billingNote: 'Jedes Dokument ist ein Firestore-Schreibvorgang, der dem Zielprojekt berechnet wird.',
    billingNoteConsole:
      'Jedes Dokument ist ein Firestore-Schreibvorgang, dazu einige Lesevorgänge, die die Konsole selbst macht, um die ID zu ' +
      'prüfen und das neue Dokument zu öffnen. Pro Dokument dauert es etwa eine Sekunde.',
    consoleLimits: {
      count: (limit: number, count: number) =>
        `Über die Konsole legt Firexport bis zu ${n(limit)} Dokumente an; diese Daten haben ${n(count)}.`,
      mode: 'Über die Konsole legt Firexport nur neue Dokumente an.',
      value: (row: number, field: string, reason: string) =>
        `Zeile ${n(row)}, ${field}: ${reason}. Die Konsole kann das nicht exakt eingeben.`,
      reasons: {
        bytes: 'Bytes',
        precision: 'eine Zeit mit Sekundenbruchteilen',
        number: 'NaN, Infinity oder -0',
      },
    },
    start: (count: number) => (count === 1 ? '1 Dokument importieren' : `${n(count)} Dokumente importieren`),
    cancelled: (remaining: number) =>
      `Import angehalten. ${remaining === 1 ? '1 Dokument wurde' : `${n(remaining)} Dokumente wurden`} nicht geschrieben.`,
    stopped: (remaining: number) =>
      `Import pausiert. ${remaining === 1 ? '1 Dokument wurde' : `${n(remaining)} Dokumente wurden`} nicht geschrieben.`,
    failedTitle: (count: number) =>
      count === 1 ? '1 Dokument fehlgeschlagen' : `${n(count)} Dokumente fehlgeschlagen`,
    doneToast: (count: number) =>
      count === 1
        ? '1 Dokument importiert. Erscheint es nicht in der Konsole, laden Sie die Seite neu.'
        : `${n(count)} Dokumente importiert. Erscheinen sie nicht in der Konsole, laden Sie die Seite neu.`,
    failures: {
      alreadyExists: 'ein Dokument mit dieser ID existiert bereits',
      notFound: 'das Dokument existiert nicht',
      consoleRejected: 'die Konsole hat diese Werte nicht angenommen',
    },
    runErrors: {
      permission: 'Dieses Konto kann nicht in diese Datenbank schreiben.',
      notFound: 'Dieses Projekt oder diese Datenbank wurde nicht gefunden.',
      consoleNoPanel:
        'Diese Sammlung ist in der Konsole nicht mehr geöffnet. Öffnen Sie sie erneut und setzen Sie dann fort.',
      consoleBusy: 'In der Konsole ist ein Dialog oder Editor geöffnet. Schließen Sie ihn und setzen Sie dann fort.',
      consoleDriver: (detail: string) =>
        `Firexport konnte „Dokument hinzufügen“ in der Konsole nicht ausfüllen (${detail}). Setzen Sie fort, um es erneut zu versuchen.`,
      consoleIdCheck:
        'Die Konsole hat die Prüfung der Dokument-ID nicht abgeschlossen, daher wurde nichts gespeichert. Setzen Sie fort, um es ' +
        'erneut zu versuchen.',
      consoleWriteFailed: (detail: string): string =>
        detail
          ? `Die Konsole konnte das Dokument nicht anlegen („${detail}“). Setzen Sie fort, um es erneut zu versuchen.`
          : 'Die Konsole konnte das Dokument nicht anlegen. Setzen Sie fort, um es erneut zu versuchen.',
      consoleTimeout:
        'Die Konsole hat das neue Dokument nicht rechtzeitig bestätigt. Setzen Sie fort – wurde es angelegt, schlägt es als ' +
        'vorhandene ID fehl, statt doppelt geschrieben zu werden.',
    },
    refreshNote:
      'Wenn neue Dokumente oder eine neue Sammlung nicht in der Konsole erscheinen, laden Sie die Seite neu.',
  },

  authImport: {
    title: 'Nutzer in Authentication importieren',
    formatMap: 'JSON mit UID als Schlüssel',
    fileSummary: (users: number, columns: number) =>
      `${n(users)} Nutzer · ${n(columns)} ${columns === 1 ? 'Spalte' : 'Spalten'}`,
    fileErrors: {
      noUsers: 'Diese Datei enthält keine Nutzer.',
      jsonShape:
        'Erwartet wird eine Liste von Nutzern, ein Objekt mit Nutzern nach UID oder ein Objekt mit einer users-Liste.',
    },
    columnsTitle: 'Spalten',
    columnsPending: 'Sobald die Daten gelesen sind, wählen Sie hier, als was jede Spalte importiert wird.',
    column: 'Spalte in der Datei',
    example: 'Beispiel',
    field: 'Importiert als',
    issues: 'Probleme',
    fieldOf: (column: string) => `Feld für ${column}`,
    fields: {
      uid: 'Nutzer-UID',
      email: 'E-Mail',
      emailVerified: 'E-Mail bestätigt',
      displayName: 'Anzeigename',
      phoneNumber: 'Telefonnummer',
      photoURL: 'Foto-URL',
      disabled: 'Deaktiviert',
      creationTime: 'Erstellt',
      lastSignInTime: 'Letzte Anmeldung',
      customClaims: 'Benutzerdefinierte Claims',
      providerData: 'Anmeldeanbieter',
      multiFactor: 'Zweite Faktoren (Telefon)',
      identifier: 'E-Mail oder Telefonnummer',
    },
    skip: 'Nicht importieren',
    skipReasons: {
      derived: 'Wird von Firebase gesetzt',
      password_hash: 'Passwort-Hashes werden nicht importiert',
      console_date: 'Datum der Konsole ohne Uhrzeit',
      unknown: 'Kein Nutzerfeld',
    },
    foldedColumns: (count: number) => `${n(count)} ${count === 1 ? 'aufgeteilte Spalte' : 'aufgeteilte Spalten'}`,
    invalidValues: (count: number) => `${n(count)} ${count === 1 ? 'Wert ist' : 'Werte sind'} ungültig`,
    notices: {
      passwords:
        'Passwörter werden nicht importiert. Nutzer, die sich mit E-Mail und Passwort angemeldet haben, müssen ihr ' +
        'Passwort zurücksetzen.',
      passwordHash: 'Diese Datei enthält Passwort-Hashes. Sie werden nicht importiert.',
      droppedFactors: (count: number) =>
        `${n(count)} ${count === 1 ? 'Nutzer hat' : 'Nutzer haben'} einen zweiten Faktor per Authenticator-App oder ` +
        'E-Mail. Importiert werden nur zweite Faktoren per Telefon.',
      anonymous: (count: number) =>
        `${n(count)} ${count === 1 ? 'Nutzer hat' : 'Nutzer haben'} weder E-Mail noch Telefonnummer noch Anbieter und ` +
        `${count === 1 ? 'wird' : 'werden'} als anonym angelegt. Je nach Projekteinstellung können anonyme Nutzer nach ` +
        '30 Tagen gelöscht werden.',
      localTime: 'Zeiten wie „2026-08-24 13:16:09“ werden in der Zeitzone dieses Browsers gelesen.',
      phone: (count: number) =>
        `${n(count)} ${count === 1 ? 'Nutzer hat' : 'Nutzer haben'} eine Telefonnummer. Eine Nummer, die ein anderer ` +
        'Nutzer in diesem Projekt schon hat, wird nicht blockiert – der Import legt einen zweiten Nutzer mit derselben Nummer an.',
      flattenedClaims:
        'Benutzerdefinierte Claims aus einer aufgeteilten CSV können ihren Typ verlieren (aus „2“ wird 2, aus „true“ wird true). ' +
        'Exportieren Sie als JSON, um ihn zu behalten.',
      missingUid: 'Wählen Sie die Spalte mit der Nutzer-UID.',
    },
    previewTitle: (row: number) => `Nutzer aus Zeile ${n(row)}, so wie er gesendet wird`,
    problems: {
      uidMissing: 'keine UID',
      uidInvalid: 'die UID muss 1 bis 128 Zeichen lang sein',
      valueInvalid: (field: string) => `${field} ist ungültig`,
      duplicateUid: 'gleiche UID wie eine frühere Zeile',
      duplicateEmail: 'gleiche E-Mail wie eine frühere Zeile',
      duplicatePhone: 'gleiche Telefonnummer wie eine frühere Zeile',
      duplicateProvider: 'gleiches Anbieterkonto wie eine frühere Zeile',
      mfaNeedsVerifiedEmail: 'ein zweiter Faktor per Telefon braucht eine bestätigte E-Mail',
      claimsReserved: (claim: string) =>
        `benutzerdefinierte Claims dürfen den reservierten Namen ${claim} nicht nutzen`,
      claimsTooLarge: 'benutzerdefinierte Claims sind größer als 1.000 Byte',
    },
    createOnlyNote:
      'Es werden nur neue Nutzer angelegt. Gibt es eine UID schon, wird dieser Nutzer übersprungen und als ' +
      'fehlgeschlagen aufgeführt.',
    start: (count: number) => `${n(count)} Nutzer importieren`,
    cancelled: (remaining: number) =>
      `Import gestoppt. ${remaining === 1 ? '1 Nutzer wurde' : `${n(remaining)} Nutzer wurden`} nicht angelegt.`,
    stopped: (remaining: number) =>
      `Import pausiert. ${remaining === 1 ? '1 Nutzer wurde' : `${n(remaining)} Nutzer wurden`} nicht angelegt.`,
    failedTitle: (count: number) => `${n(count)} Nutzer fehlgeschlagen`,
    doneToast: (count: number) => `${n(count)} Nutzer angelegt.`,
    failures: {
      uidExists: 'ein Nutzer mit dieser UID existiert bereits',
      emailExists: 'ein anderer Nutzer hat diese E-Mail bereits',
      providerExists: 'ein anderer Nutzer hat dieses Anbieterkonto bereits',
      maybeImported: 'wurde womöglich schon bei einem früheren Versuch angelegt',
    },
    runErrors: {
      scope: 'Diesem Konto fehlt die Berechtigung für Authentication.',
      permission: 'Dieses Konto darf in diesem Projekt keine Nutzer anlegen.',
      serviceDisabled:
        'Laut Google ist die Identity Toolkit API in dem Projekt deaktiviert, dem diese Anfrage berechnet wurde.',
      userProject:
        'Dieses Konto darf das Projekt nicht nutzen, dem diese Anfrage berechnet wurde. Dafür braucht es dort die ' +
        'Berechtigung, Dienste zu nutzen (serviceusage.services.use).',
      notFound: 'Dieses Projekt wurde nicht gefunden, oder Authentication ist darin nicht eingerichtet.',
    },
    refreshNote:
      'Die Nutzerliste wird neu geladen, wenn Sie dieses Fenster schließen. Erscheinen neue Nutzer nicht, klicken ' +
      'Sie über der Tabelle auf „Aktualisieren“.',
  },

  /**
   * The builder of the Enterprise query editor (firestore/EditorBuilder.tsx, and the labels of
   * firestore/editorQuery.ts).
   */
  builder: {
    openTitle: 'Firexport-Abfrage-Builder',
    open: 'Abfrage-Builder',
    title: 'Abfrage-Builder',
    mongoSyntax: 'MongoDB-Syntax',
    pipelineSyntax: 'Pipeline-Syntax',
    source: 'Quelle',
    collection: 'Sammlung',
    everyCollection: 'Alle Sammlungen in dieser Datenbank',
    collectionId: 'Sammlungs-ID',
    collectionPath: 'Sammlungspfad',
    collectionPlaceholder: 'Sammlung',
    collectionIdPlaceholder: 'Sammlungs-ID',
    pathPlaceholder: 'Sammlung oder Pfad a/b/c',
    chooseCollection: 'Sammlung auswählen',
    stages: 'Phasen',
    generatedQuery: 'Generierte Abfrage',
    chooseToSee: 'Wählen Sie eine Sammlung aus, um die Abfrage zu sehen',
    fixToSee: (hint: string) => `${hint} – oben korrigieren, um die Abfrage zu sehen`,
    insertError:
      'In den Editor konnte nicht geschrieben werden. Schließen Sie den Builder und bearbeiten Sie die Abfrage direkt.',
    undoHint: (shortcut: string) => `Ersetzt die Abfrage im Editor – rückgängig mit ${shortcut}`,
    insert: 'In Editor einfügen',
    dragToReorder: 'Zum Neuanordnen ziehen',
    moveUp: 'Phase nach oben',
    moveDown: 'Phase nach unten',
    removeStage: 'Phase entfernen',
    addStage: 'Phase hinzufügen',
    match: 'Verknüpfung',
    matchAll: 'Alle Bedingungen erfüllen',
    matchAny: 'Beliebige Bedingung erfüllen',
    addCondition: 'Bedingung hinzufügen',
    sortField: 'Sortierfeld',
    direction: 'Richtung',
    ascending: 'Aufsteigend',
    descending: 'Absteigend',
    removeSortField: 'Sortierfeld entfernen',
    addSortField: 'Sortierfeld hinzufügen',
    documentsToSkip: 'Zu überspringende Dokumente',
    maximumDocuments: 'Höchstzahl an Dokumenten',
    documentsSkipped: 'Dokumente übersprungen',
    documentsAtMost: 'Dokumente maximal',
    percentageOfDocuments: 'Prozentsatz der Dokumente',
    numberOfDocuments: 'Anzahl der Dokumente',
    sampleUnit: 'Stichprobeneinheit',
    unit: {
      documents: 'Dokumente',
      percent: 'Prozent',
    },
    fieldsToKeep: 'Zu behaltende Felder',
    fieldsToRemove: 'Zu entfernende Felder',
    fields: 'Felder',
    summary: 'Zusammenfassung',
    allMatchingDocuments: 'Alle passenden Dokumente',
    ofField: (fn: string) => `${fn} von Feld`,
    removeSummary: 'Zusammenfassung entfernen',
    addSummary: 'Zusammenfassung hinzufügen',
    groupBy: 'Gruppieren nach',
    groupByFields: 'Felder zum Gruppieren',
    arrayField: 'Array-Feld',
    eachElementInPlace: 'jedes Element anstelle des Arrays',
    as: 'als',
    elementField: 'Elementfeld',
    elementFieldPlaceholder: 'Elementfeld',
    indexAs: 'Index als',
    indexField: 'Indexfeld (optional)',
    optionalPlaceholder: 'optional',
    numberPlaceholder: 'Zahl',
    fieldPlaceholder: 'Feld',
    field: 'Feld',
    operator: 'Operator',
    valueType: 'Werttyp',
    removeCondition: 'Bedingung entfernen',
    listRule:
      'Werte durch Kommas trennen. Setzen Sie einen Wert in doppelte Anführungszeichen, um Kommas oder Leerzeichen zu behalten: "a, b", c',
    values: 'Werte',
    value: 'Wert',
    localTime: (zone: string) => `Ortszeit (${zone}) – in die Abfrage als UTC geschrieben`,
    hexPlaceholder: '24 Hex-Ziffern',
    emptyStringPlaceholder: 'leerer String',
    leftOutDollar: 'Nicht in die Abfrage übernommen – ein Feldname darf nicht mit $ beginnen',
    removeValue: (value: string) => `${value} entfernen`,
    addField: 'Feld hinzufügen',
    hint: {
      emptySegment: 'Leerer Teil im Pfad',
      documentPath: 'Das ist ein Dokumentpfad',
      useCollectionId: 'Sammlungs-ID verwenden',
      dollar: 'Feldnamen dürfen nicht mit $ beginnen',
      addCondition: 'Bedingung hinzufügen',
      conditionsLeftOut: (count: number) =>
        count === 1 ? '1 Bedingung nicht übernommen' : `${n(count)} Bedingungen nicht übernommen`,
      chooseSortField: 'Feld zum Sortieren auswählen',
      enterNumber: 'Zahl eingeben',
      wholeNumberFrom0: 'Ganze Zahl ab 0 verwenden',
      wholeNumberFrom1: 'Ganze Zahl ab 1 verwenden',
      mongoSamplesCount: 'MongoDB zieht eine Anzahl von Dokumenten als Stichprobe, keinen Prozentsatz',
      percentageRange: 'Prozentsatz über 0 bis höchstens 100 verwenden',
      addField: 'Feld hinzufügen',
      addSummary: 'Zusammenfassung hinzufügen',
      chooseSummaryField: 'Für jede Zusammenfassung ein Feld auswählen',
      nameElementField: 'Elementfeld benennen',
      chooseArrayField: 'Array-Feld auswählen',
      stagesLeftOut: (count: number) =>
        count === 1 ? '1 Phase nicht in die Abfrage übernommen' : `${n(count)} Phasen nicht in die Abfrage übernommen`,
      partsLeftOut: (count: number) =>
        count === 1
          ? 'Teil von 1 Phase nicht in die Abfrage übernommen'
          : `Teile von ${n(count)} Phasen nicht in die Abfrage übernommen`,
    },
    sourceKind: {
      collection: 'Sammlung',
      collection_group: 'Sammlungsgruppe',
      database: 'Alle Sammlungen',
    },
    aggregate: {
      count: 'Anzahl',
      sum: 'Summe',
      avg: 'Durchschnitt',
      min: 'Min',
      max: 'Max',
    },
    stage: {
      where: 'Filtern',
      sort: 'Sortieren',
      offset: 'Offset',
      limit: 'Limit',
      select: 'Felder auswählen',
      remove: 'Felder entfernen',
      summarize: 'Zusammenfassen',
      distinct: 'Distinct',
      sample: 'Stichprobe',
      unnest: 'Array auflösen',
    },
    stageDescription: {
      where: 'Nur Dokumente behalten, die die Bedingungen erfüllen',
      sort: 'Dokumente nach Feldern sortieren',
      offset: 'Eine Anzahl von Dokumenten überspringen',
      limit: 'Höchstens eine Anzahl von Dokumenten behalten',
      select: 'Nur die gewählten Felder behalten',
      remove: 'Die gewählten Felder entfernen',
      summarize: 'Anzahl, Summe, Durchschnitt, Min oder Max, optional pro Gruppe',
      distinct: 'Eine Zeile pro eindeutiger Feldkombination',
      sample: 'Zufällige Dokumente, nach Anzahl oder Prozentsatz',
      sampleMongo: 'Zufällige Dokumente auswählen',
      unnest: 'Eine Zeile pro Array-Element, als neues Feld',
      unnestMongo: 'Ein Dokument pro Array-Element, anstelle des Arrays',
    },
    /** Condition operators: the symbols (`==`, `<`) stay as they are, and only the ones in words are translated. */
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
      exists: 'existiert',
      not_exists: 'existiert nicht',
      starts_with: 'beginnt mit',
      ends_with: 'endet mit',
      contains: 'enthält',
      regex: 'entspricht Regex',
    },
  },
  jsQuery: {
    entry: 'Skript',
    readOnly: 'Schreibgeschützt',
    run: 'Ausführen',
    stop: 'Stoppen',
    allowAndRun: 'Zugriff erlauben und ausführen',
    status: {
      running: 'Läuft',
      done: 'Fertig',
      stopped: 'Gestoppt',
      elapsed: (value: number) =>
        `${value.toLocaleString(INTL, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`,
      took: (value: number) =>
        `${value.toLocaleString(INTL, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} s`,
      reads: (count: number) => `${n(count)} gelesen`,
      readUnits: (count: number): string => `${n(count)} ${count === 1 ? 'Leseeinheit' : 'Leseeinheiten'}`,
      writes: (count: number) => `${n(count)} geschrieben`,
      writesUnknown: 'Schreibvorgänge unbekannt',
    },
    errors: {
      syntax: 'Syntaxfehler',
      line: (line: number) => `Zeile ${n(line)}`,
      error: 'Fehler',
      index: 'Ein Index ist erforderlich',
      createIndex: 'Index erstellen',
      permission: 'Keine Berechtigung',
      readOnly: 'Schreibgeschützt – nichts geschrieben',
      rerunWritable: 'Schreibschutz aufheben und erneut ausführen',
      unavailable: (name: string) => `${name} ist nicht verfügbar`,
      fix: 'Korrigieren',
      unsettled: 'Ein await wird nie abgeschlossen',
      outdated: 'Die Erweiterung wurde aktualisiert. Laden Sie die Seite neu',
      unreachable: 'Google ist nicht erreichbar',
      inactiveProject: 'Nicht das aktive Projekt',
      crashed: 'Der Skript-Runner wurde angehalten',
      indexBuilding: 'Der Index wird erstellt',
      viewIndex: 'Index ansehen',
    },
    change: {
      lines: (count: number): string => `${n(count)} ${count === 1 ? 'Zeile' : 'Zeilen'} geändert`,
      isNew: 'Neuer Code',
      undo: 'Rückgängig',
    },
    sources: {
      documents: (count: number): string => `${n(count)} ${count === 1 ? 'Dokument' : 'Dokumente'}`,
      matching: (count: number): string => `${n(count)} passende ${count === 1 ? 'Dokument' : 'Dokumente'}`,
      aggregates: (count: number): string => `${n(count)} ${count === 1 ? 'Aggregation' : 'Aggregationen'}`,
    },
    tabs: {
      result: 'Ergebnis',
      log: 'Logs',
      explain: 'Abfrageerklärung',
    },
    // The Query explain tab (jsQuery/JsQueryExplain.tsx). The names of the fields and the words of the expanded content
    // come from queryExplain and pipelineExplain.
    explain: {
      title: 'Abfrageerklärung',
      requests: (count: number) => `${n(count)} ${count === 1 ? 'Anfrage' : 'Anfragen'}`,
      none: 'Keine Abfragen gesendet',
      query: 'Abfrage',
      total: 'Gesamt',
      omitted: (count: number) => `${n(count)} weitere ausgelassen`,
      entriesScanned: (count: number) => `${n(count)} ${count === 1 ? 'Indexeintrag' : 'Indexeinträge'} durchsucht`,
      times: (count: number) => `×${n(count)}`,
      copy: 'Abfrageerklärung kopieren',
      kinds: {
        query: 'Abfrage',
        count: 'Anzahl',
        aggregate: 'Aggregation',
        pipeline: 'Pipeline',
        document: 'Dokument',
        documentList: 'Dokumentliste',
        collectionList: 'Sammlungsliste',
      },
    },
    count: (count: number) => n(count),
    resultTitle: 'Ausführungsergebnis',
    rows: (count: number): string => `${n(count)} ${count === 1 ? 'Zeile' : 'Zeilen'}`,
    rowsCut: (shown: number, total: number) => `${n(shown)} / ${n(total)} Zeilen`,
    views: {
      table: 'Tabelle',
    },
    documentId: 'Dokument-ID',
    missingDocument: 'Dokument nicht vorhanden',
    noValue: 'Kein Rückgabewert',
    noLogs: 'Keine Logs',
    droppedLogs: (count: number): string => `${n(count)} weitere ${count === 1 ? 'Zeile' : 'Zeilen'} ausgelassen`,
    gemini: {
      placeholder: 'Was soll der Code tun?',
      tooLong: 'Der Code ist zu lang für Gemini',
      failed: 'Code konnte nicht geschrieben werden',
      lines: (from: number, to: number): string => (from === to ? `Zeile ${n(from)}` : `Zeilen ${n(from)}–${n(to)}`),
      clearLines: 'Zeilenauswahl aufheben',
      declined: 'Ohne Code geantwortet',
      same: 'Keine Zeile geändert',
      structure: 'Struktur wird gelesen…',
      prompt: {
        intro:
          'Schreiben Sie mit dem Firestore Node.js Admin SDK (@google-cloud/firestore) Code für die folgende Anfrage.',
        body: 'Schreiben Sie nur den Rumpf einer async-Funktion. db (die aktuelle Datenbank), FieldValue, FieldPath, Filter, AggregateField, Timestamp und GeoPoint sind direkt verfügbar.',
        pipeline: 'Es ist eine Enterprise-Datenbank, daher kann auch db.pipeline() verwendet werden.',
        result: 'Geben Sie den anzuzeigenden Wert mit return zurück.',
        parents:
          'Wenn Sie Untersammlungen pro übergeordnetem Dokument durchlaufen, holen Sie die Liste der übergeordneten Dokumente mit listDocuments(), nicht mit get(). IDs ohne Dokument, die nur Untersammlungen haben, fehlen bei get(). Übergeordnete Dokumente ohne Unterdokumente kommen mit 0 hinein.',
        absent:
          'where und orderBy lassen Dokumente ohne das Feld weg, != und not-in auch Dokumente mit dem Wert null. Um zu zählen, was etwas nicht ist, oder um alles nach einem Feld mit dem Vermerk „fehlt in manchen Dokumenten“ zu sortieren oder zu gruppieren, lesen Sie die Dokumente und erledigen Sie es im Code; sofern die Anfrage nicht sagt, sie wegzulassen, behalten Sie die Dokumente ohne das Feld, am Ende der Sortierung oder in einer eigenen Gruppe.',
        types:
          'Ein Feld mit mehr als einem Typ (zum Beispiel integer|string) trifft in where, orderBy und den Aggregationen sum und average nur einen Typ. Lesen Sie die Dokumente und wandeln Sie im Code in einen Typ um (zahlenartigen Text mit Number; Datumswerte aus Timestamp, Text oder Zahl alle in Date). Dokumente ohne Wert oder mit null fließen nicht in Summen, Durchschnitte und deren Nenner ein.',
        keyedMaps:
          'Eine Map, die in der Struktur mit {key} steht, hat Schlüssel, die Werte sind (Regionen, Daten, IDs) und sich von Dokument zu Dokument unterscheiden. Legen Sie die Schlüssel nicht fest, sondern durchlaufen Sie sie mit Object.entries.',
        copies:
          'Dasselbe kann an mehreren Stellen kopiert sein (Collection der obersten Ebene, Untersammlungen unter anderen Dokumenten, Map-Felder). Zählen Sie es in einer Collection; beim Zusammenführen mehrerer Stellen entfernen Sie Duplikate über die ID. collectionGroup mischt alle Pfade mit derselben ID.',
        objects:
          'Timestamps und Referenzen sind Objekte. Zum Vergleichen, Subtrahieren oder als Objektschlüssel bzw. in einem Set wandeln Sie sie mit toMillis(), ref.id oder ref.path um.',
        timeZone: (zone: string) =>
          `Der Code läuft im Browser des Nutzers in der Zeitzone ${zone}. Bilden Sie Datumsgrenzen und Gruppen pro Tag in dieser Zeitzone (new Date(2026, 10, 1), getDate()). Bilden oder schneiden Sie Daten nicht mit einer Z-Zeit, einem reinen Datumstext oder toISOString().`,
        index:
          'Abfragen, die einen zusammengesetzten Index brauchen (mehrere Gleichheitsbedingungen plus Sortierung nach einem anderen Feld, Bedingungen auf collectionGroup), schlagen ohne ihn fehl. Lesen Sie mit einer Gleichheitsbedingung und erledigen Sie die übrigen Bedingungen und die Sortierung im Code.',
        blocked: 'require, import, fetch und onSnapshot können nicht verwendet werden.',
        answer: 'Antworten Sie nur mit einem JavaScript-Codeblock.',
        change:
          'Wenn die Anfrage den aktuellen Code betrifft, ändern Sie nur die nötigen Zeilen, lassen Sie alle anderen Zeichen für Zeichen gleich und schreiben Sie den ganzen Code. Wenn es um etwas anderes geht, schreiben Sie neuen Code.',
        selectedOnly:
          'Ändern Sie nur die ausgewählten Zeilen des aktuellen Codes und schreiben Sie den ganzen Code; die anderen Zeilen bleiben unverändert.',
        decline:
          'Wenn das Ergebnis der letzten Ausführung stimmt und nichts zu korrigieren ist, antworten Sie ohne Codeblock nur mit dem Grund.',
        current: 'Aktueller Code:',
        selected: 'Ausgewählte Zeilen:',
        lastRun: 'Letzte Ausführung (nur zum Korrigieren des aktuellen Codes):',
        asked: (text: string) => `Frühere Anfrage: ${text}`,
        returned: (text: string) => `Ergebnis: ${text}`,
        failed: (text: string) => `Fehler: ${text}`,
        read: (text: string) => `Gelesen: ${text}`,
        wrote: (count: number): string => `Geschrieben: ${n(count)} ${count === 1 ? 'Dokument' : 'Dokumente'}`,
        fixError: 'Den Fehler beheben',
        shapes: {
          emptyText: 'leerer Text',
          value: (type: string) => `ein Wert (${type})`,
          noRows: 'Tabelle mit 0 Zeilen',
          rows: (count: number): string => `Tabelle mit ${n(count)} ${count === 1 ? 'Zeile' : 'Zeilen'}`,
          emptyArray: 'leeres Array',
          array: (count: number, types: string): string =>
            `Array mit ${n(count)} ${count === 1 ? 'Element' : 'Elementen'} (${types})`,
          emptyObject: 'leeres Objekt',
          object: (count: number, types: string): string =>
            `Objekt mit ${n(count)} ${count === 1 ? 'Schlüssel' : 'Schlüsseln'} (Werte: ${types})`,
        },
        request: (text: string) => `Anfrage: ${text}`,
        structure:
          'Struktur dieser Datenbank (jede Zeile: Collection-Pfad: Feld(Typ); {id} steht für eine Dokument-ID, {key} für einen Map-Schlüssel, der sich zwischen Dokumenten unterscheidet, a[] für ein Element des Arrays a; aus wenigen Dokumenten gelesen, daher können Felder fehlen):',
        groups: (ids: string) => `Collection-Gruppen mit unbekanntem Pfad: ${ids}`,
        noDocuments: 'keine Dokumente, nur Untersammlungen',
        missing: 'fehlt in manchen Dokumenten',
        keyedMap: (keys: string) => `Schlüssel sind Werte, z. B. ${keys}`,
      },
    },
    scan: {
      name: 'Scannen',
      grant: 'Zugriff erlauben und scannen',
      what: 'Liest einige Dokumente pro Collection und teilt Gemini die Struktur mit',
      last: (count: number, time: string) => `${n(count)} ${count === 1 ? 'Collection' : 'Collections'} · ${time}`,
      scanning: (count: number) => `Scan läuft ${n(count)}`,
      stop: 'Scan stoppen',
    },
  },
  // Gemini zur Abfrageerklärung fragen (firestore/explainGemini/) — das ✦ an jeder Abfrageerklärung.
  explainGemini: {
    asking: 'Warten auf die Antwort',
    fix: 'So korrigieren',
    fixed: 'Korrigiert',
    index: {
      create: 'Index erstellen',
      allowCreate: 'Zugriff erlauben und Index erstellen',
      building: 'Index wird erstellt',
      buildingPercent: (percent: number) => `Index wird erstellt · ${percent} %`,
      built: 'Index erstellt',
      rerun: 'Erneut ausführen',
      exists: 'Existiert bereits',
      used: 'Neuen Index verwendet',
      unused: 'Neuen Index nicht verwendet',
      remove: 'Index löschen',
      removing: 'Index wird gelöscht',
      removed: 'Index gelöscht',
      openTab: 'Tab „Indexe“ öffnen',
      array: 'Array',
      notAllowed: 'Der Zugriff muss erlaubt werden. Es wurde nichts erstellt.',
      notAllowedRemove: 'Der Zugriff muss erlaubt werden. Es wurde nichts gelöscht.',
      noRole: 'Dieses Google-Konto darf in diesem Projekt keine Indexe erstellen. Es wurde nichts erstellt.',
      noRoleRemove: 'Dieses Google-Konto darf in diesem Projekt keine Indexe löschen. Es wurde nichts gelöscht.',
    },
    more: 'Weiter fragen',
    noAnswer: 'Antwort konnte nicht gelesen werden',
    prompt: {
      heads: {
        script: 'Unten steht die Abfrageerklärung einer Firestore-Anfrage, die der Code gesendet hat.',
        builder: 'Unten steht die Abfrageerklärung einer Abfrage aus dem Abfrage-Builder.',
        editor: 'Unten steht die Abfrageerklärung einer Abfrage aus dem Abfrageeditor.',
      },
      easy: 'Erkläre sie wirklich einfach, sodass sie auch jemand versteht, der zum ersten Mal eine Abfrageerklärung sieht.',
      first:
        'Ohne Einleitung. Zuerst in höchstens drei Sätzen, was passiert ist und warum Lesevorgänge und Zeit so ausgefallen sind. Erkläre Fachbegriffe und nenne die Zahlen.',
      reduce: 'Wenn es sich verringern lässt, danach in einem Satz, wie.',
      fixes: {
        script:
          'Wenn der Code es verringern kann, füge den ganzen Code, in dem nur die nötigen Zeilen geändert sind, als einen JavaScript-Codeblock an.',
        editor: 'Wenn die Abfrage es verringern kann, füge die ganze korrigierte Abfrage als einen Codeblock an.',
      },
      enough: 'Wenn sie schon nur das Nötige liest, schreib nur das.',
      index:
        'Wenn ein Index es verringern würde, füge diesen Index als eine Zeile JSON an: nur Sammlung, Felder und Richtungen.',
      indexShape:
        'Form: {"indexes":[{"collectionGroup":"Sammlungs-ID","fields":[{"fieldPath":"Feld","order":"ASCENDING"}]}]} — order ist ASCENDING oder DESCENDING; für ein Feld, das nach Werten in einem Array filtert, "arrayConfig":"CONTAINS" statt order.',
      sdk: 'Der Code ist der Rumpf einer async-Funktion, geschrieben mit dem Firestore Node.js Admin SDK (@google-cloud/firestore).',
      code: 'Aktueller Code:',
      query: 'Abfrage:',
      request: (text: string) => `Gefragte Anfrage: ${text}`,
      explain: (text: string) => `Googles Abfrageerklärung: ${text}`,
      firstRun: (text: string) => `erste Ausführung: ${text}`,
      times: (count: number) => `${n(count)}-mal`,
      sum: (label: string) => `${label} gesamt`,
    },
  },
}
