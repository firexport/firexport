import type { Messages } from './en'

// Spanish (Latin America). The source is en.ts, and the rules are in the header comment of that file. It follows the
// terms of the console (`hl=es-419`): query builder = "Compilador de consultas", query editor = "Editor de consultas",
// Panel view = "Vista de panel", Firebase console = "Firebase console" (Spanish documents also keep it in English).

const INTL = 'es-419'

/** A number with digit grouping. */
const n = (value: number) => value.toLocaleString(INTL)

export const es: Messages = {
  intl: INTL,

  common: {
    cancel: 'Cancelar',
    close: 'Cerrar',
    back: 'Atrás',
    save: 'Guardar',
    saving: 'Guardando…',
    settings: 'Configuración',
    remove: 'Quitar',
    tryAgain: 'Reintentar',
    /**
     * The label before the document path in a dialog's header: document history, editing, and ID change (2026-11-02).
     */
    document: 'Documento',
    collection: 'Colección',
    permissions: { firestore: 'Firestore', identityToolkit: 'Authentication', projects: 'Lista de proyectos' },
    allowWith: (account: string) => `Permítelo con ${account}`,
  },

  export: {
    poweredBy: (advanced: boolean) => (advanced ? 'Con tecnología de Firexport Pro' : 'Con tecnología de Firexport'),
    label: 'Exportar',
    noResults: 'No hay resultados para exportar',
    toCsv: 'Exportar a CSV',
    toJson: 'Exportar a JSON',
    settings: 'Configuración',
    upgrade: '🚀 Mejorar',
    plan: 'Firexport Pro',
    moreActions: 'Más acciones de exportación',
    hiddenColumnsTag: (count: number) => (count === 1 ? '1 oculta' : `${n(count)} ocultas`),
  },

  alert: {
    noData: 'No hay datos para exportar',
    failed: 'No se pudo exportar',
    cutValues: (count: number) =>
      `${count === 1 ? 'Se exportó 1 valor recortado' : `Se exportaron ${n(count)} valores recortados`}. El editor de consultas de la consola no envía completos los valores largos.`,
    rowWarning: (count: number, expected: number) =>
      `Se exportaron ${n(count)} de ${n(expected)} filas. ` +
      'Es posible que se hayan omitido algunas páginas; intenta exportar de nuevo.',
    pageJumped: (previousEnd: number, start: number) =>
      `Se detuvo la exportación: al pasar de página, la consola saltó de la fila ${n(previousEnd)} a la fila ${n(start)}, así que al archivo le faltarían filas o las repetiría. ` +
      'Intenta exportar de nuevo.',
    pageTranslated:
      'Se detuvo la exportación: tu navegador está traduciendo esta página, así que el archivo tendría texto traducido en lugar de los valores originales. Desactiva la traducción (muestra el original) y exporta de nuevo.',
    runAgain:
      'Vuelve a ejecutar la consulta y luego exporta. Firexport exporta los resultados de la última ejecución ' +
      'en esta pestaña.',
    initFailed: 'No se pudo iniciar Firexport',
    mapKeyMissing:
      'No se pudo exportar como mapa JSON: algunas filas no tienen un ID de documento para usar como clave. Elige otro formato JSON en Configuración.',
    mapKeyDuplicate:
      'No se pudo exportar como mapa JSON: dos filas tienen el mismo ID de documento y una sobrescribiría a la otra. Elige otro formato JSON en Configuración.',
    typedIncomplete: (missing: number, partial: number, total: number): string =>
      [
        missing > 0
          ? `${n(missing)} de ${n(total)} documentos no están en este archivo JSON: esta pestaña nunca recibió sus datos de Firestore, así que sus tipos se desconocen.`
          : '',
        partial > 0 ? `Es posible que a ${n(partial)} documentos les falten campos que mostraba la consola.` : '',
        'Sus rutas están en el archivo .txt que se guardó junto a él. Vuelve a cargar la página, ejecuta la consulta otra vez y exporta de nuevo.',
      ]
        .filter((sentence) => sentence !== '')
        .join(' '),
    typedNone:
      'No se guardó ningún archivo JSON: esta pestaña nunca recibió los datos de Firestore de estos documentos. Vuelve a cargar la página, ejecuta la consulta otra vez y exporta de nuevo.',
  },

  progress: {
    canceling: 'Cancelando…',
    exportingToFile: 'Exportando a tu archivo…',
    exporting: 'Exportando…',
    rows: (rows: number) => (rows === 1 ? '1 fila' : `${n(rows)} filas`),
    rowsOf: (rows: number, expected: number) => `${n(rows)} / ${n(expected)} filas`,
    pages: (pages: number) => (pages === 1 ? ' · 1 página' : ` · ${n(pages)} páginas`),
    noExtraReadsPage:
      'Sin lecturas adicionales de Firestore: la consola ya leyó esta página cuando ejecutó tu consulta.',
    noExtraReads: (expected: number) =>
      `Sin lecturas adicionales de Firestore: la consola ya leyó estos ${n(expected)} documentos cuando ejecutó tu ` +
      'consulta.',
    streaming:
      'Las filas salen de esta pestaña página por página, así que la exportación nunca tiene que caber en su memoria.',
    cancel: 'Cancelar',
  },

  authExport: {
    noUsers: 'No hay usuarios para exportar',
    progressNote:
      'Firexport pasa las páginas de la consola por ti: cada página se carga igual que al hacer clic en Siguiente.',
    notReceived:
      'Firexport aún no ha recibido esta lista de usuarios. Haz clic en el botón de actualizar sobre la tabla y vuelve a exportar.',
  },

  rulesExport: {
    toFile: 'Exportar a firestore.rules',
    noRules: 'No hay reglas para exportar',
    unreadable: 'Firexport no pudo leer todo el editor de reglas. Vuelve a cargar la página y exporta de nuevo.',
  },

  indexesExport: {
    noIndexes: 'No hay índices para exportar',
    progressNote: 'Firexport pasa las páginas de la tabla por ti: no se lee nada de tu base de datos.',
    notReceived:
      'Firexport aún no ha recibido los índices de esta base de datos. Vuelve a cargar la página y exporta de nuevo.',
    toIndexesJson: 'Exportar a firestore.indexes.json',
    notice: {
      badge: 'No sirve para firebase deploy',
      title: 'Este archivo es la tabla de la consola',
      body: 'Enumera los índices tal como los muestra la consola, así que no sirve para firebase deploy. Pro exporta firestore.indexes.json, el archivo que lee la CLI de Firebase.',
      cta: 'Obtener firestore.indexes.json',
    },
  },

  queryInsightsExport: {
    noQueries: 'No hay consultas para exportar',
    progressNote: 'Firexport pasa las páginas de la tabla por ti: no se lee nada de tu base de datos.',
    notReceived:
      'Firexport aún no ha recibido las estadísticas de consultas de esta base de datos. Vuelve a cargar la página y exporta de nuevo.',
  },

  authUserDetails: {
    open: 'Detalles del usuario',
    ariaLabel: (identifier: string) => `Detalles del usuario ${identifier}`,
    copy: 'Copiar este usuario como JSON',
    notReceived:
      'Firexport aún no tiene el registro actual de este usuario. Haz clic en el botón de actualizar sobre la tabla.',
    displayName: 'Nombre visible',
    email: 'Correo',
    emailVerified: 'Correo verificado',
    phoneNumber: 'Teléfono',
    photoURL: 'URL de la foto',
    providers: 'Proveedores',
    creationTime: 'Creado',
    lastSignInTime: 'Último acceso',
    lastRefreshTime: 'Última actualización del token',
    tokensValidAfterTime: 'Tokens válidos desde',
    passwordUpdatedTime: 'Contraseña cambiada',
    expirationTime: 'Vence',
    customClaims: 'Reclamaciones personalizadas',
    multiFactor: 'Segundos factores',
    yes: 'Sí',
    no: 'No',
    none: 'Ninguno',
    factorPhone: 'SMS',
    factorTotp: 'App de autenticación',
    factorEmail: 'Correo',
  },

  authTable: {
    columns: 'Columnas',
    expand: 'Ensanchar tabla',
    collapse: 'Restaurar ancho de la tabla',
  },

  authClaims: {
    claim: 'Reclamación',
    key: 'Clave',
    type: 'Tipo',
    value: 'Valor',
    addClaim: 'Agregar reclamación',
    addKey: 'Agregar clave',
    addItem: 'Agregar elemento',
    remove: 'Borrar',
    restore: 'Deshacer borrado',
    empty: 'Este usuario no tiene reclamaciones personalizadas.',
    tokenNote:
      'El usuario recibe las nuevas reclamaciones la próxima vez que se actualice su token de ID: en menos de una hora o cuando vuelva a acceder.',
    bytes: (bytes: number, limit: number) => `${n(bytes)} / ${n(limit)} bytes`,
    tooLarge: (bytes: number, limit: number) =>
      `Las reclamaciones personalizadas pueden tener como máximo ${n(limit)} bytes. Estas tienen ${n(bytes)} bytes.`,
    problems: {
      name_empty: 'Ingresa un nombre',
      name_duplicate: 'Este nombre ya se usa aquí',
      name_reserved: 'Firebase reserva este nombre para sus propios campos del token',
      number: 'Ingresa un número como 2, -1 o 0.5',
    },
  },

  authEditUser: {
    menuItem: 'Editar usuario',
    title: 'Editar usuario',
    allow: 'Permitir acceso y editar el usuario',
    user: 'Usuario',
    providersTitle: 'Proveedores de acceso vinculados',
    fields: {
      password: 'Contraseña nueva',
    },
    placeholders: {
      keepPassword: 'Déjalo vacío para mantener la actual',
      noPassword: 'Déjalo vacío para seguir sin contraseña',
    },
    passwordNote:
      'Firebase solo guarda un hash de la contraseña actual, así que no se muestra. Escribe una nueva para reemplazarla.',
    noPasswordNote:
      'Este usuario no tiene contraseña. Escribe una para que pueda acceder con su correo y una contraseña.',
    emailChangedNote: 'Un correo cambiado se guarda como no verificado, a menos que marques “Correo verificado”.',
    sessionNote:
      'Cambiar el correo o la contraseña, o inhabilitar la cuenta, cierra la sesión de este usuario en menos de una hora, cuando caduque su token de ID actual.',
    unlink: (provider: string) => `Desvincular ${provider}`,
    keepLinked: (provider: string) => `Mantener ${provider} vinculado`,
    oneLinkNote: 'Para vincular otro proveedor, guarda primero este.',
    claimsNotObject:
      'Las reclamaciones personalizadas de este usuario no son un objeto JSON, así que no se pueden editar aquí. Se quedan como están.',
    problems: {
      email_required: 'Aquí se puede cambiar el correo, pero no quitarlo',
      provider_linked: 'Este proveedor ya está vinculado: desvincúlalo y guarda primero',
    },
    conflicts: {
      email: 'Otro usuario ya tiene este correo. No se guardó nada.',
      phone: 'Otro usuario ya tiene este número de teléfono. No se guardó nada.',
      provider: 'Otro usuario ya está vinculado a esta cuenta del proveedor. No se guardó nada.',
    },
    missing: 'Este usuario ya no existe en este proyecto. No se cambió nada.',
    stale: 'Este usuario cambió después de que abriste esto. No se guardó nada.',
    readLatest: 'Leer los valores más recientes',
    readAgain: 'Volver a leer',
    checkFailed: 'Firexport no pudo revisar este usuario antes de guardar. No se guardó nada.',
    failures: {
      consent: 'Tienes que permitir el acceso. No se guardó nada.',
      permission: 'Esta cuenta de Google no puede cambiar usuarios en este proyecto. No se guardó nada.',
      unavailable: 'Guardar con una cuenta de Google no está disponible en esta versión. No se guardó nada.',
      uncertain:
        'Firexport no pudo saber si el guardado llegó a Google. La lista de usuarios ya se volvió a cargar: revisa este usuario ahí.',
      other: 'Google rechazó el guardado. No se guardó nada.',
    },
    readFailures: {
      consent: 'Tienes que permitir el acceso.',
      permission: 'Esta cuenta de Google no puede leer usuarios en este proyecto.',
      unavailable: 'Leer con una cuenta de Google no está disponible en esta versión.',
      uncertain: 'Firexport no pudo leer este usuario. Vuelve a intentarlo.',
      other: 'Google rechazó la lectura de este usuario.',
    },
    accountUnknown:
      'Firexport no pudo saber qué cuenta accedió a la consola. Actualiza la página y vuelve a intentarlo.',
    unavailable: 'Editar usuarios necesita una cuenta de Google, que no está disponible en esta versión.',
    reading: 'Leyendo este usuario…',
    saving: 'Guardando…',
    noChanges: 'Todavía no hay cambios',
    changed: 'Con cambios',
    fixFirst: 'Corrige primero los campos marcados',
    doneToast: (who: string) => `Se guardó ${who}.`,
  },

  authAddUser: {
    button: 'Agregar usuario',
    moreActions: 'Otras formas de agregar usuarios',
    consoleDisabled:
      'El acceso con correo electrónico/contraseña está desactivado, así que el formulario Agregar usuario de la consola no está disponible. Actívalo en Authentication > Método de acceso.',
    options: {
      basic: { title: 'Básico', hint: 'Correo y contraseña — el formulario de la consola' },
      advanced: { title: 'Avanzado', hint: 'UID, teléfono, reclamaciones personalizadas, proveedores y más' },
      bulk: { title: 'Varios a la vez', hint: 'Importar un archivo CSV o JSON' },
    },
    title: 'Agregar usuario — avanzado',
    allow: 'Permitir acceso y agregar el usuario',
    sections: {
      signIn: 'Acceso',
      profile: 'Perfil',
      providers: 'Proveedores de acceso vinculados',
      claims: 'Reclamaciones personalizadas',
    },
    fields: {
      uid: 'UID',
      email: 'Correo',
      password: 'Contraseña',
      phoneNumber: 'Número de teléfono',
      emailVerified: 'Correo verificado',
      displayName: 'Nombre visible',
      photoUrl: 'URL de la foto',
      disabled: 'Inhabilitar esta cuenta',
      providerId: 'ID del proveedor',
      rawId: 'ID del usuario en el proveedor',
      providerEmail: 'Correo (opcional)',
    },
    placeholders: {
      uid: 'Déjalo vacío para generar uno',
      password: 'Al menos 6 caracteres',
    },
    showPassword: 'Mostrar contraseña',
    hidePassword: 'Ocultar contraseña',
    passwordNote:
      'Una contraseña necesita un correo. Si la dejas vacía, el usuario se crea sin contraseña y puede acceder con un vínculo de correo o restableciéndola.',
    passwordProviderOff:
      'El acceso con correo electrónico/contraseña está desactivado en este proyecto: esta contraseña no servirá para acceder hasta que lo actives en Método de acceso.',
    addProvider: 'Vincular un proveedor',
    removeProvider: 'Quitar',
    anonymousNote:
      'Sin correo, teléfono ni proveedor, este usuario se crea como anónimo. Según la configuración del proyecto, los usuarios anónimos pueden borrarse después de 30 días.',
    problems: {
      uid_spaces: 'Quita los espacios del principio o del final',
      uid_too_long: 'Un UID puede tener como máximo 128 caracteres',
      email_invalid: 'Escribe un correo como nombre@ejemplo.com',
      password_short: 'Usa al menos 6 caracteres',
      password_long: 'Usa como máximo 4,096 caracteres',
      password_needs_email: 'Una contraseña necesita un correo',
      phone_invalid: 'Escribe el número con su código de país, como +5215512345678',
      photo_invalid: 'Escribe una URL http o https',
      provider_empty: 'Escribe un ID de proveedor como google.com',
      provider_invalid: 'Un ID de proveedor no lleva espacios',
      provider_reserved: 'Firebase define este proveedor: usa los campos de correo, contraseña y teléfono de arriba',
      provider_duplicate: 'Este proveedor ya está vinculado arriba',
      raw_id_empty: 'Escribe el ID de esta persona en el proveedor',
    },
    conflicts: {
      uid: 'Otro usuario ya tiene este UID. No se creó nada.',
      email: 'Otro usuario ya tiene este correo. No se creó nada.',
      phone: 'Otro usuario ya tiene este número de teléfono. No se creó nada.',
      provider: 'Otro usuario ya está vinculado a esta cuenta del proveedor. No se creó nada.',
    },
    rejected: 'Google rechazó este usuario. No se creó nada.',
    failures: {
      consent: 'Tienes que permitir el acceso. No se creó nada.',
      permission: 'Esta cuenta de Google no puede crear usuarios en este proyecto. No se creó nada.',
      unavailable: 'Crear usuarios con una cuenta de Google no está disponible en esta versión. No se creó nada.',
      uncertain: 'Firexport no pudo saber si el usuario se creó. Revisa la lista de usuarios: ya se volvió a cargar.',
      other: 'Google rechazó la solicitud. No se creó nada.',
    },
    accountUnknown:
      'Firexport no pudo saber qué cuenta accedió a la consola. Actualiza la página y vuelve a intentarlo.',
    unavailable:
      'Agregar usuarios en modo avanzado necesita una cuenta de Google, que no está disponible en esta versión.',
    fixFirst: 'Corrige primero los campos marcados',
    creating: 'Creando…',
    create: 'Agregar usuario',
    doneToast: (who: string) => `Se agregó ${who}.`,
  },

  notice: {
    groupLabel: 'Celdas que difieren de Firestore',
    badge: (cells: number) => (cells === 1 ? '1 celda difiere' : `${n(cells)} celdas difieren`),
    dialogLabel: 'Valores que no coinciden con Firestore',
    title: (cells: number) =>
      cells === 1
        ? '1 celda de este archivo no coincide con Firestore'
        : `${n(cells)} celdas de este archivo no coinciden con Firestore`,
    what: ({ count, noun, others, predicate }: { count: number; noun: string; others: string; predicate: string }) =>
      `${n(count)} ${noun} en {column}${others} ${predicate}`,
    otherColumns: (others: number) => (others === 1 ? ' y 1 columna más' : ` y ${n(others)} columnas más`),
    noun: {
      timestamp: (one: boolean) => (one ? 'fecha' : 'fechas'),
      reference: (one: boolean) => (one ? 'ruta de documento' : 'rutas de documento'),
      geopoint: (one: boolean) => (one ? 'ubicación' : 'ubicaciones'),
      string: (one: boolean) => (one ? 'valor de texto' : 'valores de texto'),
      array: (one: boolean) => (one ? 'array' : 'arrays'),
      map: (one: boolean) => (one ? 'mapa' : 'mapas'),
      blank: (one: boolean) => (one ? 'celda' : 'celdas'),
      other: (one: boolean) => (one ? 'valor' : 'valores'),
    },
    predicate: {
      savedAsDisplayText: (one: boolean) => `${one ? 'se guardó' : 'se guardaron'} como texto en pantalla`,
      shortened: (one: boolean) => (one ? 'se acortó' : 'se acortaron'),
      // It serves both singular and plural (en.ts also has a single text), so it is written with "sin sus …" (without
      // its …) instead of a verb.
      flattened: 'sin sus saltos de línea, tabulaciones ni espacios repetidos',
      savedEmpty: (one: boolean) => (one ? 'se guardó en blanco' : 'se guardaron en blanco'),
      doesNotMatch: (one: boolean) => (one ? 'no coincide' : 'no coinciden'),
    },
    yourFile: 'Tu archivo',
    firestore: 'Firestore',
    empty: '(vacío)',
    moreKinds: (hidden: number) =>
      `+ ${n(hidden)} ${hidden === 1 ? 'tipo de diferencia más' : 'tipos de diferencias más'}`,
    pitch: 'Pro exporta los valores almacenados en Firestore.',
    hide: 'Ocultar por esta vez',
    cta: 'Obtener originales',
    missingFields: {
      badge: (count: number) => (count === 1 ? 'Falta 1 campo' : `Faltan ${n(count)} campos`),
      title: (count: number) =>
        count === 1 ? 'Falta 1 campo en este archivo' : `Faltan ${n(count)} campos en este archivo`,
      what: (count: number) =>
        count === 1
          ? 'La tabla de la consola no mostró este campo, así que no se exportó:'
          : 'La tabla de la consola no mostró estos campos, así que no se exportaron:',
      more: (count: number) => `+ ${n(count)} más`,
      pitch: 'Pro exporta todos los campos, con los valores almacenados en Firestore.',
      cta: 'Obtener todos los campos',
    },
  },

  exportOptions: {
    flattenCsv: {
      label: 'Aplanar mapas y arrays',
      tag: 'Aplanar',
      description: (limit: number) =>
        'Solo CSV. Un mapa se convierte en columnas como address.city; un array, en tags.0, tags.1, … ' +
        `Un campo que necesitaría más de ${n(limit)} columnas queda como JSON en una sola celda.`,
    },
    jsonLayout: {
      label: 'Formato JSON',
      description:
        'Lo que guarda "Exportar a JSON". Un mapa usa el ID de cada documento como clave. JSON Lines pone un documento por línea, para herramientas que leen línea por línea (BigQuery, DuckDB, jq).',
      array: 'Array JSON (.json)',
      map: 'Mapa JSON (.json)',
      lines: 'JSON Lines (.jsonl)',
      yaml: 'YAML (.yaml)',
      tag: { map: 'Mapa', lines: 'JSONL', yaml: 'YAML' },
    },
    csvDelimiter: {
      label: 'Separador de CSV',
      description:
        'Elige punto y coma si Excel abre cada fila en una sola columna: lo espera donde los decimales llevan coma ' +
        '(gran parte de Europa y Latinoamérica).',
      comma: 'Coma (,)',
      semicolon: 'Punto y coma (;)',
      tag: { semicolon: ';' },
    },
    documentPath: {
      label: 'Incluir la ruta del documento',
      tag: 'Ruta',
      description:
        'Agrega una columna "Document Path" (p. ej., users/u1/orders/o9) justo después de Document ID, en CSV y JSON.',
    },
    documentTimes: {
      label: 'Incluir fechas de creación y actualización',
      tag: 'Fechas',
      description:
        'Agrega las columnas "Create Time" y "Update Time" después de Document ID: cuándo Firestore creó cada documento y cuándo lo ' +
        'cambió por última vez, algo que la consola no muestra. Usan el formato de marca de tiempo de la sección ' +
        'Valores. Las bases de datos compatibles con MongoDB no los tienen.',
    },
    sections: { file: 'Archivo', columns: 'Columnas', values: 'Valores', display: 'Vista' },
    reset: 'Restablecer',
    resetHint: 'Devuelve todos los ajustes a sus valores predeterminados. No cambia nada hasta que guardes.',
    valueFormats: {
      description:
        'Cómo se escriben las marcas de tiempo y las referencias en CSV y en todos los formatos JSON. ' +
        'Las bases de datos compatibles con MongoDB se exportan tal cual. ' +
        'Las exportaciones de usuarios de Auth usan el formato de marca de tiempo. No se usan en el JSON que conserva los tipos de Firestore (sección Archivo).',
      tag: 'Formatos',
      timestampFormat: {
        label: 'Marcas de tiempo',
        iso: 'ISO 8601, UTC',
        spreadsheet: 'Hoja de cálculo, hora local',
        unixMillis: 'Unix en milisegundos',
      },
      referenceFormat: {
        label: 'Referencias',
        name: 'Nombre completo (projects/…)',
        path: 'Ruta del documento (users/u1)',
      },
    },
    jsonTypes: {
      label: 'Conservar los tipos de Firestore en JSON',
      tag: 'Tipos',
      description:
        'Guarda cada documento tal como lo devuelve la API REST de Firestore ({"integerValue": "1"}), así cada tipo se distingue. Los formatos de marca de tiempo y referencia de la sección Valores se aplican entonces solo a CSV.',
    },
  },

  displayOptions: {
    popupTheme: { label: 'Tema de la ventana emergente', device: 'Dispositivo', light: 'Claro', dark: 'Oscuro' },
    hideLogo: 'Ocultar el logo de Firexport en la consola',
  },

  geminiOptions: {
    title: 'Gemini',
    autoSend: 'Enviar preguntas automáticamente',
  },

  cutValueOptions: {
    title: 'Valores recortados',
    originals: { label: 'Cargar originales', ask: 'Preguntar cada vez', always: 'Siempre', never: 'Nunca' },
  },

  cutValues: {
    title: (count: number) => (count === 1 ? '1 valor recortado' : `${n(count)} valores recortados`),
    intro: 'El editor de consultas de la consola no envía completos los valores largos.',
    ready: (documents: number) =>
      `Firexport lee solo ${documents === 1 ? 'el documento' : `los ${n(documents)} documentos`} con valores recortados, con tu acceso de Google, y completa los originales.`,
    permission: (documents: number) =>
      `Completar los originales necesita acceso de Google. Se usa solo para leer ${documents === 1 ? 'el documento' : `los ${n(documents)} documentos`} con valores recortados.`,
    allow: 'Permitir acceso y exportar con originales',
    accountUnknown:
      'Firexport no pudo saber qué cuenta accedió a la consola. Actualiza la página y vuelve a intentarlo.',
    unavailable: 'Cargar los originales necesita una cuenta de Google, que no está disponible en esta versión.',
    withOriginals: 'Exportar con originales',
    asIs: 'Exportar tal cual',
    dontShowAgain: 'No volver a mostrar',
  },

  settingsDialog: {
    title: 'Configuración',
    saveError: 'No se pudo guardar la configuración. Inténtalo de nuevo.',
  },

  googleProject: {
    limit: (projectId: string) => `El plan gratuito solo funciona en el proyecto activo (${projectId}).`,
    activateAll: 'Activar todos los proyectos',
    claimLimit: 'El plan gratuito solo permite activar un proyecto.',
    claimTitle: 'Activar proyecto',
    claimConfirm: (projectId: string) => `¿Activar este proyecto (${projectId})?`,
    activate: 'Activar',
    activateProject: (projectId: string) => `Activar este proyecto (${projectId})`,
    activating: 'Activando…',
    switchWarning: 'Al cambiar el proyecto activo se eliminará tu configuración.',
    switchTo: (projectId: string) => `Activar ${projectId}`,
    listPermissionNeeded: 'Permite el acceso a la lista de proyectos para cambiar el proyecto activo.',
    activeLabel: 'Proyecto activo',
    none: 'Ninguno',
    allProjects: 'Todos los proyectos',
    activateFailed: 'No se pudo activar. Inténtalo de nuevo.',
    listFailed: 'No se pudo cargar la lista de proyectos.',
  },

  upgrade: {
    pricingTitle: 'Precios de la licencia de Firexport',
    term: {
      pass: 'Pase de 3 días',
      pass_5: '5 pases',
      lifetime: 'De por vida',
    },
    basicName: 'Free',
    currentPlan: 'Plan actual',
    importFeature: 'Importa CSV y JSON a Firestore y Auth',
    googleFeature: 'Historial, IDs y usuarios',
    basicFeatures: [
      '1 proyecto activo',
      'Exporta Firestore y Auth a CSV y JSON',
      'Exporta las reglas a firestore.rules',
      'Exporta los índices a firestore.indexes.json',
      'Abre un documento por su ID',
      'Copia un documento como JSON',
      'Consultas rápidas',
      'Compilador de consultas para Enterprise',
      'Detalles de usuarios de Auth',
      'Uso de la consola de Firebase',
      'Diseño acorde a la consola',
    ],
    advancedName: 'Pro',
    viaLicense: 'Mejorar con una licencia',
    advancedFeatures: ['Todo lo de Free', 'Todos los proyectos'],
    refundPolicy: 'Política de reembolso de 7 días',
    activateUpTo: 'Activa hasta {limit} cuenta(s) vinculada(s) al navegador en distintos dispositivos',
    audience: { personal: 'Personal', team: 'Equipo' },
    team: {
      perMember: 'por miembro / mes',
      comingSoon: 'Próximamente',
      features: [
        'Todo lo de Pro para cada miembro',
        'Administración de las licencias del equipo',
        'Facturación mensual por miembro',
      ],
    },
    licenseInfo: 'Recibirás la clave de licencia por correo electrónico después de la compra.',
    licenseKey: 'Clave de licencia',
    pasteKey: 'Pega una clave de licencia',
    getLicense: 'Obtener una licencia',
    later: 'Más tarde',
    activate: 'Activar',
    invalidKey: 'Clave de licencia no válida',
    activated:
      '🎉 Tu licencia se activó correctamente. ¡Disfruta de las funciones mejoradas y de una exportación sin ' +
      'complicaciones!',
    unknownError: 'Se produjo un error desconocido. Inténtalo de nuevo más tarde',
  },

  orders: {
    manage: 'Gestionar en Lemon Squeezy',
    findKey: 'Busca tu clave en Lemon Squeezy',
    hint: 'Inicia sesión con el correo de tu compra para ver tu clave de licencia, tus recibos y tus activaciones.',
  },

  pass: {
    confirm: (number: number, total: number) =>
      `¿Empezar ahora el pase ${n(number)} de ${n(total)}? Dura 72 horas en este perfil del navegador.`,
    confirmUntil: (number: number, total: number, ends: string) =>
      `¿Empezar ahora el pase ${n(number)} de ${n(total)}? Dura en este perfil del navegador (hasta el ${ends}).`,
    start: 'Empezar pase',
    running: (ends: string) => `Este pase ya está activo en este perfil del navegador (hasta el ${ends}).`,
    usedUp: (total: number) => `Usaste los ${n(total)} pases`,
    removeKey: 'Quitar esta clave',
    label: 'Pase',
    ofEnds: (number: number, total: number, ends: string) => `${n(number)} de ${n(total)} · termina el ${ends}`,
    useBy: 'Usar antes de',
    ended: (number: number, total: number) => `Terminó el pase ${n(number)} de ${n(total)}`,
    startNext: (left: number) => `Empezar el siguiente (${left === 1 ? 'queda' : 'quedan'} ${n(left)})`,
    noDeactivate: 'Los pases no se pueden desactivar: cada pase se usa al empezar.',
    switchWarning: 'Cambiar de clave termina este pase aquí; volver a esta clave empieza uno nuevo.',
  },

  panelDoc: {
    copy: 'Copiar este documento como JSON',
    copied: 'Copiado por Firexport',
    copiedBy: 'Copiado por',
    copiedPlain: 'Copiado',
    readError: 'No se pudo leer este documento. Actualiza la página e inténtalo de nuevo',
    copyFailed: 'No se pudo copiar',
  },

  docEdit: {
    button: 'Editar todos los campos de este documento',
    title: 'Editar documento',
    notCached: 'Firexport todavía no recibió este documento. Actualiza la página y vuelve a abrirlo.',
    field: 'Campo',
    type: 'Tipo',
    string: 'Cadena',
    value: 'Valor',
    date: 'Fecha',
    time: 'Hora',
    latitude: 'Latitud',
    longitude: 'Longitud',
    true: 'verdadero',
    false: 'falso',
    referencePlaceholder: 'colección/documento',
    addField: 'Agregar campo',
    remove: 'Borrar campo',
    restore: 'Deshacer borrado',
    bytes: 'La consola no puede editar bytes. Este campo solo se puede borrar.',
    kindLocked: 'La consola no puede cambiar el tipo de un campo map, array o bytes. Bórralo y agrega uno nuevo.',
    problems: {
      name_empty: 'Ingresa un nombre de campo',
      name_reserved: 'Los nombres que empiezan y terminan con __ están reservados',
      name_duplicate: 'Este nombre ya se usa aquí',
      name_too_long: 'Los nombres de campo pueden tener hasta 1500 bytes',
      int64: 'Ingresa un número entero entre -2^63 y 2^63-1',
      double: 'Ingresa un número',
      latitude: 'Ingresa una latitud entre -90 y 90',
      longitude: 'Ingresa una longitud entre -180 y 180',
      timestamp: 'Ingresa una fecha y una hora',
      reference: 'Ingresa una ruta de documento como colección/documento',
    },
    noChanges: 'Todavía no hay cambios',
    changes: (count: number): string =>
      count === 1 ? '1 cambio · 1 escritura' : `${n(count)} cambios · ${n(count)} escrituras separadas`,
    save: 'Guardar',
    saving: (done: number, total: number) => `Guardando ${n(done)} de ${n(total)}…`,
    closeWhileRunning: 'Espera a que termine de guardar',
    stale: 'Este documento cambió mientras lo editabas. No se guardó nada.',
    restart: 'Empezar de nuevo con los valores actuales',
    resume: (count: number): string =>
      count === 1 ? 'Continuar con el cambio restante' : `Continuar con los ${n(count)} cambios restantes`,
    failed: (done: number, total: number): string =>
      done === 0
        ? `Se detuvo antes de guardar alguno de los ${n(total)} cambios. No se guardó nada.`
        : `Se detuvo después de ${n(done)} de ${n(total)} cambios. Los cambios anteriores se guardaron.`,
    failedAt: (path: string) => `Se detuvo en: ${path}`,
    failure: {
      rejected: 'La consola rechazó este cambio:',
      timeout: 'La consola no confirmó este cambio a tiempo. Revisa el documento antes de volver a intentarlo.',
      noPanel: 'El documento ya no está en pantalla.',
      formOpen: 'Hay un editor de campos abierto en la consola. Ciérralo y vuelve a guardar.',
      other: 'Firexport no pudo usar el editor de campos de la consola para este cambio.',
    },
    changesAtOnce: (count: number): string =>
      count === 1 ? '1 cambio · 1 escritura' : `${n(count)} cambios · 1 escritura`,
    google: {
      allow: 'Permitir acceso y guardar en 1 escritura',
      allowAccess: 'Permitir acceso',
      connecting: 'Abriendo Google…',
      failures: {
        consent: 'Tienes que permitir el acceso. No se guardó nada.',
        permission: 'Esta cuenta de Google no puede escribir en este documento. No se guardó nada.',
        unavailable: 'Guardar con una cuenta de Google no está disponible en esta versión. No se guardó nada.',
        uncertain:
          'Firexport no pudo saber si el guardado llegó a Google. Revisa el documento y empieza de nuevo con los valores actuales.',
        other: 'Google rechazó el guardado. No se guardó nada.',
      },
    },
  },

  docRename: {
    menuItem: 'Cambiar ID del documento',
    title: 'Cambiar ID del documento',
    allow: 'Permitir acceso y cambiar el ID del documento',
    newId: 'Nuevo ID del documento',
    problems: {
      empty: 'Ingresa un ID de documento',
      slash: 'Un ID de documento no puede contener /',
      dots: 'Un ID de documento no puede ser . ni ..',
      reserved: 'Los ID que empiezan y terminan con __ están reservados',
      too_long: 'Los ID de documento pueden tener hasta 1500 bytes',
    },
    change: 'Cambiar ID',
    scanning: (count: number): string =>
      `Leyendo este documento y sus subcolecciones… ${count === 1 ? '1 documento' : `${n(count)} documentos`}`,
    renaming: 'Cambiando ID…',
    moveSummary: (documents: number, collections: number): string =>
      `Se moverán ${n(documents)} documentos: este y todo lo que hay en ${collections === 1 ? 'su subcolección' : `sus ${n(collections)} subcolecciones`}.`,
    cost: (writes: number, reads: number): string =>
      `${n(writes)} escrituras · ${reads === 1 ? '1 lectura' : `${n(reads)} lecturas`} para revisar`,
    confirm: 'Mover',
    stops: {
      missing: 'Este documento no existe: se borró o solo quedan sus subcolecciones. No se cambió nada.',
      tooMany: (limit: number) =>
        `Se moverían más de ${n(limit)} documentos. Firexport mueve como máximo ${n(limit)} en una escritura, así que no se cambió nada.`,
      tooLarge:
        'Los documentos que hay que mover superan lo que cabe en una escritura (10 MiB), así que no se cambió nada.',
      exists: 'Ya existe un documento en el nuevo ID (o debajo de él). No se cambió nada.',
      stale: 'Los documentos cambiaron después de que Firexport los leyera. No se cambió nada; vuelve a intentarlo.',
    },
    scanFailed: 'Firexport no pudo leer este documento y sus subcolecciones. No se cambió nada.',
    failures: {
      consent: 'Tienes que permitir el acceso. No se cambió nada.',
      permission: 'Esta cuenta de Google no puede mover este documento. No se cambió nada.',
      unavailable: 'Escribir con una cuenta de Google no está disponible en esta versión. No se cambió nada.',
      uncertain: 'Firexport no pudo saber si el cambio llegó a Google. Revisa la consola antes de volver a intentarlo.',
      other: 'Google rechazó el cambio. No se cambió nada.',
    },
    accountUnknown:
      'Firexport no pudo saber qué cuenta accedió a la consola. Actualiza la página y vuelve a intentarlo.',
    unavailable: 'Cambiar el ID de un documento necesita una cuenta de Google, que no está disponible en esta versión.',
  },

  collectionRename: {
    menuItem: 'Cambiar ID de la colección',
    title: 'Cambiar ID de la colección',
    allow: 'Permitir acceso y cambiar el ID de la colección',
    newId: 'Nuevo ID de la colección',
    problems: {
      empty: 'Ingresa un ID de colección',
      slash: 'Un ID de colección no puede contener /',
      dots: 'Un ID de colección no puede ser . ni ..',
      reserved: 'Los ID que empiezan y terminan con __ están reservados',
      too_long: 'Los ID de colección pueden tener hasta 1500 bytes',
    },
    change: 'Cambiar ID',
    scanning: (count: number): string =>
      `Leyendo esta colección… ${count === 1 ? '1 documento' : `${n(count)} documentos`}`,
    renaming: 'Cambiando ID…',
    moveSummary: (documents: number, collections: number): string =>
      collections === 0
        ? `Se moverán ${n(documents)} documentos.`
        : `Se moverán ${n(documents)} documentos, incluidos los de ${collections === 1 ? '1 subcolección' : `${n(collections)} subcolecciones`}.`,
    cost: (writes: number, reads: number): string =>
      `${n(writes)} escrituras · ${reads === 1 ? '1 lectura' : `${n(reads)} lecturas`} para revisar`,
    confirm: 'Mover',
    batched: (limit: number): string =>
      `Hay más de ${n(limit)} documentos, así que se moverán por partes. Si se detiene a mitad, algunos documentos quedarán en el ID anterior.`,
    confirmBatched: 'Mover por partes',
    moving: (count: number): string => `${count === 1 ? '1 documento movido' : `${n(count)} documentos movidos`}…`,
    stop: 'Detener',
    stopping: 'Deteniendo…',
    halted: (count: number): string =>
      `Se detuvo después de mover ${count === 1 ? '1 documento' : `${n(count)} documentos`}.`,
    resume: 'Seguir moviendo',
    merge: 'Combinar',
    stops: {
      missing: 'Esta colección no tiene documentos. No se cambió nada.',
      exists: 'La colección del nuevo ID ya tiene documentos. No se cambió nada.',
      stale: 'Los documentos cambiaron después de que Firexport los leyera. No se cambió nada; vuelve a intentarlo.',
    },
    halts: {
      exists: 'Ya existe un documento con el mismo ID en el nuevo ID.',
      stale: 'Los documentos siguieron cambiando después de que Firexport los leyera.',
      scan: 'Firexport no pudo leer el resto de la colección.',
      consent: 'Tienes que permitir el acceso.',
      permission: 'Esta cuenta de Google no puede mover esta colección.',
      unavailable: 'Escribir con una cuenta de Google no está disponible en esta versión.',
      uncertain: 'Firexport no pudo saber si la última escritura llegó a Google.',
      other: 'Google rechazó el cambio.',
    },
    scanFailed: 'Firexport no pudo leer esta colección. No se cambió nada.',
    failures: {
      consent: 'Tienes que permitir el acceso. No se cambió nada.',
      permission: 'Esta cuenta de Google no puede mover esta colección. No se cambió nada.',
      unavailable: 'Escribir con una cuenta de Google no está disponible en esta versión. No se cambió nada.',
      uncertain: 'Firexport no pudo saber si el cambio llegó a Google. Revisa la consola antes de volver a intentarlo.',
      other: 'Google rechazó el cambio. No se cambió nada.',
    },
    accountUnknown:
      'Firexport no pudo saber qué cuenta accedió a la consola. Actualiza la página y vuelve a intentarlo.',
    unavailable:
      'Cambiar el ID de una colección necesita una cuenta de Google, que no está disponible en esta versión.',
  },

  docHistory: {
    button: 'Historial del documento: ver y restaurar versiones anteriores',
    title: 'Historial del documento',
    allow: 'Permitir acceso y ver el historial del documento',
    accountUnknown:
      'Firexport no pudo saber qué cuenta accedió a la consola. Actualiza la página y vuelve a intentarlo.',
    unavailable: 'El historial del documento necesita una cuenta de Google, que no está disponible en esta versión.',
    olderLocked: 'Hay versiones más antiguas.',
    unlockOlder: 'Ver con Pro',
    pitr: {
      enabled: 'Puedes restaurar desde los últimos 7 días.',
      disabled: 'Solo puedes restaurar desde la última hora.',
    },
    enablePitr: 'Activar 7 días',
    loading: 'Leyendo versiones…',
    searching: 'Buscando la última versión antes de que se borrara…',
    now: 'Ahora',
    deletedNow: 'No existe ahora',
    perMinute: 'por minuto',
    perMinuteNote:
      'Para lo que tiene más de una hora, Firestore guarda una versión por minuto: la última escritura de ese minuto.',
    created: (time: string) => `Creado el ${time}`,
    noOlder: 'No se guardan versiones más antiguas.',
    loadMore: 'Cargar versiones anteriores',
    jumpLabel: 'Ir a una fecha y hora',
    jump: 'Ir',
    jumped: (time: string) => `Versiones del ${time} y anteriores`,
    jumpMissing: 'El documento no existía en ese momento.',
    jumpOutOfRange: 'Ese momento está fuera del historial guardado.',
    deletedBetween: (from: string, to: string) => `Se borró entre el ${from} y el ${to}.`,
    deletedNotFound:
      'Firexport no encontró este documento en el historial guardado. Si sabes más o menos cuándo existía, ve a ese momento.',
    pickVersion: 'Elige una versión para compararla con el documento actual.',
    sameAsNow: 'Igual que ahora.',
    changeKinds: {
      added: 'Vuelve',
      removed: 'Se quita',
      changed: 'Cambia',
    },
    changes: (count: number): string =>
      count === 1 ? `Restaurar esta versión cambia 1 campo` : `Restaurar esta versión cambia ${n(count)} campos`,
    showJson: 'Esta versión en JSON',
    restoreDocument: 'Restaurar esta versión',
    recreate: 'Volver a crear desde esta versión',
    restoreFields: (count: number): string => (count === 1 ? `Restaurar 1 campo` : `Restaurar ${n(count)} campos`),
    confirmDocument: (time: string) =>
      `¿Reemplazar todo el documento con la versión del ${time}? Se quitan los campos que esa versión no tenía.`,
    confirmFields: (count: number, time: string): string =>
      count === 1
        ? `¿Restaurar 1 campo a la versión del ${time}? Los demás campos no cambian.`
        : `¿Restaurar ${n(count)} campos a la versión del ${time}? Los demás campos no cambian.`,
    confirmRecreate: (time: string) => `¿Volver a crear este documento a partir de la versión del ${time}?`,
    keeps:
      'No se tocan las subcolecciones. Restaurar crea una versión nueva, así que puedes deshacerlo desde este historial.',
    confirm: 'Restaurar',
    restoring: 'Restaurando…',
    restored: 'Restaurado. La consola se actualiza sola.',
    reads: (count: number): string => (count === 1 ? `1 lectura` : `${n(count)} lecturas`),
    stale: 'El documento cambió después de que Firexport lo leyera. No se restauró nada; vuelve a cargar el historial.',
    reload: 'Volver a cargar el historial',
    failures: {
      consent: 'Tienes que permitir el acceso. No se restauró nada.',
      permission: 'Esta cuenta de Google no puede escribir en este documento. No se restauró nada.',
      unavailable: 'Escribir con una cuenta de Google no está disponible en esta versión. No se restauró nada.',
      uncertain:
        'Firexport no pudo saber si la restauración llegó a Google. Revisa el documento antes de volver a intentarlo.',
      other: 'Google rechazó la restauración. No se restauró nada.',
    },
    readFailures: {
      consent: 'Tienes que permitir el acceso.',
      permission: 'Esta cuenta de Google no puede leer el historial de este documento.',
      unavailable: 'Leer con una cuenta de Google no está disponible en esta versión.',
      uncertain: 'Firexport no pudo leer el historial de este documento.',
      other: 'Firexport no pudo leer el historial de este documento.',
    },
  },

  panelGoTo: {
    button: (collectionId: string) => `Ir a un documento de ${collectionId} por ID`,
    title: 'Ir a un documento',
    placeholder: 'Pega o escribe un ID de documento',
    enterHint: 'Presiona Enter para ir a ese ID, esté o no en la lista de abajo.',
    loaded: 'Cargados en esta colección',
    loadedCount: (count: string) => `Cargados en esta colección (${count})`,
    loadedOf: (shown: number, count: string) => `Cargados en esta colección (${n(shown)} de ${count})`,
    noMatch: 'Nada de lo cargado coincide; Enter te lleva igual.',
    openToPreview: 'Abre esta colección para ver una vista previa de sus IDs.',
  },

  panelListFields: {
    button: (collectionId: string) => `Mostrar valores de campos en la lista de ${collectionId}`,
    title: 'Campos en la lista',
    count: (selected: number, max: number) => `${n(selected)}/${n(max)}`,
    placeholder: 'Buscar un campo',
    noFields: 'No hay campos cargados',
    noMatch: 'Ningún campo coincide',
  },

  quickQuery: {
    title: 'Consultas rápidas',
    newTitle: 'Nueva consulta rápida',
    editTitle: 'Editar consulta rápida',
    edit: 'Editar',
    editNamed: (name: string) => `Editar ${name}`,
    collection: 'Colección',
    run: 'Ejecutar',
    value: 'Valor',
    listPlaceholder: 'a, b, c',
    badValue: 'Ese valor no coincide con el tipo de este filtro.',
    freeUsed: (used: number, limit: number) => `${n(used)} de ${n(limit)} gratis`,
    failed: {
      blocked: 'Esta consulta rápida no se puede ejecutar aquí.',
      panel: 'No se pudo completar el filtro de la consola. Vuelve a intentarlo o configúralo a mano.',
      noScope: 'Primero ejecuta el compilador de consultas en una colección.',
      noCollection: 'Ingresa la colección en la que se ejecutará.',
      editorWrite: 'No se pudo escribir en el editor de consultas.',
      runButton:
        'La consulta está en el editor, pero no se encontró el botón Ejecutar de la consola. Ejecútala desde ahí.',
      runDisabled:
        'La consulta está en el editor, pero el botón Ejecutar de la consola está desactivado. Ejecútala desde ahí cuando se active.',
    },
    block: {
      panel_no_field: 'El filtro del panel necesita un campo para filtrar u ordenar.',
      panel_many: 'El filtro del panel admite un campo, con una condición o un orden.',
      panel_null: 'El filtro del panel no puede comparar con null.',
      panel_sort: 'El filtro del panel no puede ordenar con esta condición.',
      panel_values: 'El filtro del panel admite hasta 10 valores.',
      panel_document_id: 'El filtro del panel no puede filtrar por ID de documento.',
      builder_values:
        'El compilador de consultas admite hasta 10 valores not-in y hasta 30 combinaciones de valores in y array-contains-any.',
      builder_combo:
        'El compilador de consultas admite un solo filtro not-in o !=, y not-in no se puede combinar con in, array-contains-any ni !=.',
      mongo_array: 'No en el modo de compatibilidad con MongoDB (no hay array-contains).',
      mongo_dollar: 'No en el modo de compatibilidad con MongoDB (los nombres de campo no pueden empezar con $).',
    },
    worksIn: 'Funciona en',
    surfaces: {
      panel: 'Filtro de la vista de panel',
      builder: 'Compilador de consultas',
      editor: 'Editor de consultas',
    },
    name: 'Nombre',
    namePlaceholder: 'Más recientes primero',
    askGemini: 'Preguntar a Gemini',
    geminiPrompt: (query: string) =>
      `Ponle nombre al botón de esta consulta rápida de Firestore. Quien vea el botón debe saber al instante qué muestra, así que usa palabras sencillas, como las que elegiría una persona: de 1 a 3 palabras. No copies nombres de campos, operadores ni palabras como ascendente, descendente, ordenar o filtro; di de forma natural lo que significa la condición. El botón solo aparece en esa colección, así que no hace falta su nombre. Por ejemplo: updatedAt descendente → Editados hace poco, createdAt descendente con límite 10 → Últimos 10, qty < 5 → Poco stock, deletedAt != null → Eliminados, status == "paid" → Pagados, un email que se escribe en cada ejecución → Buscar por email. Responde solo con el nombre.\n\n${query}`,
    geminiWaiting: 'Esperando a Gemini…',
    geminiSetup: 'Configura Gemini en Firebase',
    geminiNoPermission: 'No tienes permiso para usar Gemini en este proyecto',
    geminiFailed: 'No se pudo abrir Gemini',
    nameFailed: 'No se pudo poner nombre',
    nameByAi: 'Nombre puesto por Gemini',
    geminiAutoSendOffer: '¿Enviar las preguntas automáticamente?',
    geminiAutoSendYes: 'Sí',
    geminiAutoSendNo: 'No',
    geminiAutoSendWhere: 'Puedes activarlo en la ventana emergente de Firexport, en Configuración › Gemini',
    questionPlaceholder: '¿Qué estás buscando?',
    questionSend: 'Preguntar a Gemini',
    questionStop: 'Detener',
    questionFailed: 'No se pudo convertir en una consulta',
    saveCurrent: 'Guardar filtro actual',
    questionPrompt: {
      intro: 'Convierte la petición de abajo en una sola consulta de Firestore.',
      collection: (id: string) => `Colección: ${id}`,
      fields: (list: string) => `Campos vistos en esta colección: ${list}`,
      shape: 'Responde con un objeto JSON en un bloque de código, con esta forma:',
      ops: 'op es uno de ==, !=, <, <=, >, >=, in, not-in, array-contains, array-contains-any. En in, not-in y array-contains-any, value es una lista.',
      values: 'Un valor solo puede ser una cadena, un número, true, false o null; no se pueden usar fechas ni horas.',
      documentId: (field: string) => `El ID del documento es el campo ${field}.`,
      omit: 'Quita los filters, sorts o limit que no hagan falta. Todos los filters se unen con AND.',
      panel:
        'Usa un solo campo: un filtro sobre él o un orden por él. Un filtro con ==, !=, in, not-in, array-contains o array-contains-any no se puede ordenar. No se pueden usar null ni el ID del documento.',
      mongo: 'No se pueden usar array-contains ni array-contains-any, y un nombre de campo no puede empezar por $.',
      decline: 'Si la petición no se puede escribir así, responde en una frase por qué en lugar de JSON.',
      request: (text: string) => `Petición: ${text}`,
    },
    filters: 'Filtros',
    field: 'Campo',
    operator: 'Operador',
    type: 'Tipo',
    askedValue: 'Se pide al ejecutar',
    ask: 'Pedir',
    askHint: 'Deja el valor vacío y escríbelo cada vez que ejecutes esta consulta rápida',
    addFilter: 'Agregar filtro',
    removeFilter: 'Quitar filtro',
    sorts: 'Orden',
    direction: 'Dirección',
    asc: 'Ascendente',
    desc: 'Descendente',
    addSort: 'Agregar orden',
    removeSort: 'Quitar orden',
    limit: 'Límite',
    limitPlaceholder: (count: number) => `${n(count)} por defecto`,
    emptyDraft: 'Agrega un filtro, un orden o un límite.',
    fixMarked: 'Completa los campos marcados.',
    saveError: 'No se pudo guardar. Vuelve a intentarlo.',
    goneError: 'Esta consulta rápida se eliminó en otra pestaña, así que no se guardó.',
    freeFull: (limit: number) =>
      limit === 1 ? 'Ya usaste tu consulta rápida gratis.' : `Ya usaste las ${n(limit)} consultas rápidas gratis.`,
    elsewhere: (list: string, more: number) => `En otros sitios: ${list}${more > 0 ? ` y ${n(more)} más` : ''}.`,
    listJoiner: ', ',
    elsewhereTitle: 'En otras colecciones, proyectos y bases de datos',
    runsNowhere:
      'No puede ejecutarse en ningún lugar de esta base de datos, así que no se puede guardar. Corrige lo que marca “Funciona en”.',
    remove: 'Eliminar',
    removeConfirm: '¿Eliminarla?',
  },

  readMeterTab: {
    label:
      'Uso de la consola: lecturas, escrituras y eliminaciones de Firestore de esta consola (se abre en una pestaña nueva)',
    text: 'Uso de la consola',
  },

  queryExplain: {
    title: 'Resumen de la explicación de la consulta',
    returned: 'Devueltos',
    reads: 'Lecturas facturadas',
    serverTime: 'Tiempo del servidor',
    milliseconds: (ms: number) =>
      `${ms < 1 ? ms.toLocaleString(INTL, { maximumFractionDigits: 1 }) : n(Math.round(ms))} ms`,
    readsEquals: (reads: number) => `${n(reads)} ${reads === 1 ? 'lectura' : 'lecturas'} =`,
    documents: (count: number) => `${n(count)} ${count === 1 ? 'documento' : 'documentos'}`,
    indexEntries: (entries: number, reads: number) =>
      `${n(entries)} ${entries === 1 ? 'entrada' : 'entradas'} de índice (${n(reads)} ${reads === 1 ? 'lectura' : 'lecturas'}, 1 por cada ${n(1000)})`,
    minimumCharge: (count: number) => `cargo mínimo ${n(count)}`,
    billingDetails: 'Detalles de facturación',
    billingItem: (key: string, value: number) => `${key} ${n(value)}`,
    indexEntriesScanned: 'Entradas de índice analizadas',
    documentsScanned: 'Documentos analizados',
    perResult: (ratio: number) =>
      `${ratio.toLocaleString(INTL, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} entradas de índice analizadas por resultado`,
    indexesUsed: 'Índices usados',
    collectionId: 'ID de colección',
    indexedFields: 'Campos indexados',
    queryScope: 'Alcance de la consulta',
    indexKind: 'Tipo',
    kindAutomatic: 'Automático',
    kindComposite: 'Compuesto',
    helpAbout: (topic: string) => `Más información sobre ${topic}`,
    helpFields:
      'Cada campo se ordena ↑ de forma ascendente o ↓ descendente. El ID del documento (__name__) se agrega automáticamente al final del índice para que cada entrada sea única.',
    helpScope:
      'Un índice con alcance de colección sirve consultas en una sola colección. Uno con alcance de grupo de colecciones sirve consultas en todas las colecciones con el mismo ID.',
    helpAutomatic:
      'Firestore crea automáticamente un índice de campo único para cada campo. No tienen ID de índice y se administran en la configuración de índices automáticos de la pestaña Índices de la consola.',
    documentId: 'ID del documento',
    ascending: 'ascendente',
    descending: 'descendente',
    scopeCollection: 'Colección',
    scopeCollectionGroup: 'Grupo de colecciones',
    scopeIncludesAncestors: 'Incluye ancestros',
    usedTogether: (count: number) => `Se usaron ${n(count)} índices juntos`,
  },

  pipelineExplain: {
    readUnits: 'Unidades de lectura',
    latency: 'Latencia',
    dataRead: 'Datos leídos',
    rowsScanned: 'Filas analizadas',
    tree: 'Árbol de ejecución',
    node: 'Nodo',
    recordsReturned: 'Filas devueltas',
    localTime: 'Tiempo propio',
    scanned: (count: number) => `${n(count)} analizadas`,
    helpTree:
      'Los nodos inferiores leen del almacenamiento y las filas suben hasta el nodo superior, que devuelve el resultado. El tiempo propio es el que pasó solo en ese nodo, sin contar los nodos de abajo.',
    helpReadUnits:
      'La edición Enterprise cobra las lecturas en unidades de lectura: una por cada 4 KiB de datos leídos. Las entradas de índice y los documentos se cuentan por separado.',
    nodes: {
      TableScan: 'Analiza toda la colección sin un índice. Su costo crece con el tamaño de la colección.',
      SequentialScan: 'Lee un rango continuo de un índice.',
      SeekingScan: 'Lee varios rangos separados de un índice.',
      UniqueScan: 'Lee un rango de un índice y quita duplicados en memoria.',
      IndexSeek: 'Busca rangos de índice con valores que solo se conocen durante la ejecución.',
      Fetch: 'Lee los documentos completos de las entradas de índice que recibe.',
      Filter: 'Deja pasar solo las filas que cumplen una expresión.',
      Compute: 'Evalúa expresiones y guarda los resultados en variables.',
      MajorSort: 'Ordena todas las filas en memoria. Con un límite, conserva solo las primeras.',
      HashAggregate: 'Agrupa y agrega filas en memoria.',
      StreamAggregate: 'Agrega las filas grupo por grupo a medida que llegan agrupadas.',
      Limit: 'Deja pasar solo las primeras filas, hasta el límite.',
      Offset: 'Omite una cantidad fija de filas.',
    },
  },

  explainView: {
    title: 'Vista',
    raw: 'Original',
    split: 'Dividida',
    visual: 'Visual',
    rawHint: 'Ver la salida de la consola tal cual',
    splitHint: 'Ver la tarjeta de resumen sobre la salida original',
    visualHint: 'Ver solo la tarjeta de resumen',
    current: (view: string) => `Vista: ${view}`,
  },

  resultChart: {
    button: 'Gráfico',
    kindsTitle: 'Tipo de gráfico',
    kinds: {
      bar: 'Barras',
      line: 'Líneas',
      area: 'Área',
      donut: 'Anillo',
      scatter: 'Dispersión',
      kpi: 'Número',
      histogram: 'Histograma',
    },
    stackedArea: 'Área apilada',
    stackedBar: 'Barras apiladas',
    groupedBar: 'Barras agrupadas',
    reset: 'Restablecer',
    copyPng: 'Copiar PNG',
    savePng: 'Guardar PNG',
    saveSvg: 'Guardar SVG',
    copyData: 'Copiar datos',
    basis: (count: number, clock: string): string =>
      `${n(count)} ${count === 1 ? 'resultado' : 'resultados'} · ejecutada a las ${clock}`,
    basisUpdated: (count: number, clock: string): string =>
      `${n(count)} ${count === 1 ? 'resultado' : 'resultados'} · actualizado a las ${clock}`,
    limitReached: (limit: number) => `limit ${n(limit)} alcanzado`,
    rowCount: 'Recuento',
    aggOf: {
      sum: (column: string) => `Suma de ${column}`,
      avg: (column: string) => `Promedio de ${column}`,
      count: (column: string) => `Recuento de ${column}`,
      countDistinct: (column: string) => `Valores únicos de ${column}`,
      min: (column: string) => `Mínimo de ${column}`,
      max: (column: string) => `Máximo de ${column}`,
    },
    by: {
      hour: 'por hora',
      day: 'por día',
      week: 'por semana',
      month: 'por mes',
      quarter: 'por trimestre',
      year: 'por año',
    },
    byColumn: (column: string) => `por ${column}`,
    histogramOf: (column: string) => `Recuento por ${column}`,
    bins: (count: number): string => `${n(count)} ${count === 1 ? 'intervalo' : 'intervalos'}`,
    titleOf: (values: string, by: string) => `${values}, ${by}`,
    countBasis: 'Por recuento',
    topGrouped: (shown: number, rest: number) => `Top ${n(shown)} · ${n(rest)} más en Otros`,
    topCut: (shown: number, rest: number) => `Top ${n(shown)} · ${n(rest)} más omitidos`,
    downsampled: (points: number) => `Reducido a ${n(points)} puntos por serie`,
    sampled: (points: number) => `Reducido a ${n(points)} puntos`,
    excluded: (count: number): string =>
      count === 1 ? '1 valor de otro tipo omitido' : `${n(count)} valores de otro tipo omitidos`,
    negatives: (count: number): string =>
      count === 1 ? '1 valor negativo omitido' : `${n(count)} valores negativos omitidos`,
    dropped: {
      x: (column: string) => `Sin el campo ${column}: eje X quitado`,
      y: (column: string) => `Sin el campo ${column}: valor quitado`,
      series: (column: string) => `Sin el campo ${column}: división quitada`,
    },
    nothing: 'No hay campos para graficar',
    emptyValue: '(sin valor)',
    other: 'Otros',
    total: 'Total',
    quarter: (quarter: number) => `T${quarter}`,
    quarterOfYear: (year: number, quarter: number) => `T${quarter} ${year}`,
    panel: {
      x: 'Eje X',
      timeUnit: 'Unidad de tiempo',
      value: 'Valor',
      agg: 'Agregación',
      series: 'División',
      sort: 'Orden',
      top: 'Mostrar',
      stack: 'Apilado',
      bins: 'Intervalos',
      auto: 'Auto',
      none: 'Ninguno',
      units: { hour: 'Hora', day: 'Día', week: 'Semana', month: 'Mes', quarter: 'Trimestre', year: 'Año' },
      aggs: {
        sum: 'Suma',
        avg: 'Promedio',
        count: 'Recuento',
        countDistinct: 'Recuento único',
        min: 'Mínimo',
        max: 'Máximo',
      },
      sorts: { x: 'Orden de X', xDesc: 'Orden de X inverso', asc: 'Valor ascendente', desc: 'Valor descendente' },
      topOf: (count: number) => `Top ${n(count)}`,
      stacks: { stacked: 'Apilado', percent: 'Apilado al 100 %' },
      axis: 'Eje',
      orientation: 'Dirección',
      vertical: 'Vertical',
      horizontal: 'Horizontal',
      logScale: 'Escala logarítmica',
      zeroBase: 'Empezar en 0',
      display: 'Visualización',
      showValues: 'Etiquetas de valor',
      legend: 'Leyenda',
      legends: { top: 'Arriba', right: 'Derecha', hidden: 'Oculta' },
      title: 'Título',
      axisNames: 'Nombres de los ejes',
    },
    gemini: 'Sugerencia de Gemini',
    geminiUndo: 'Deshacer',
    geminiFailed: 'No se pudo leer la sugerencia de Gemini',
    originals: {
      allow: 'Permitir acceso y graficar con originales',
      withOriginals: 'Graficar con originales',
      asIs: 'Graficar tal cual',
    },
    prompt: {
      intro: 'Sugiere el mejor gráfico para este resultado de consulta de Firestore.',
      collection: (collectionId: string) => `Colección: ${collectionId}`,
      query: (outline: string) => `Consulta: ${outline}`,
      question: (text: string) => `Petición de la que salió la consulta: ${text}`,
      rows: (count: number) => `Filas: ${n(count)}`,
      columns: 'Columnas (nombre | tipo | significado | valores | distintos | vacíos):',
      candidates: 'Gráficos elegidos por reglas:',
      shape: 'Responde con un solo objeto JSON en un bloque de código, con esta forma:',
      useColumns: 'Usa solo los nombres de columna indicados arriba.',
      pick: 'Pon en candidateId el ID de uno de los gráficos de arriba si es el mejor; si no, pon null.',
      rationale: 'Escribe rationale como una frase corta en español.',
    },
  },

  cloudBackup: {
    restored: (count: number): string =>
      count === 1
        ? 'Se restauró 1 consulta rápida desde la nube.'
        : `Se restauraron ${n(count)} consultas rápidas desde la nube.`,
    restoredAndOn: (count: number): string =>
      `Sesión iniciada · se ${count === 1 ? 'restauró 1 consulta rápida' : `restauraron ${n(count)} consultas rápidas`} y tus ajustes`,
    turnedOn: 'Sesión iniciada · se restauraron tus ajustes',
    startedSaving: 'Sesión iniciada · se recordarán tus ajustes',
    allowButton: 'Iniciar sesión y recordar ajustes',
    allowing: 'Abriendo Google…',
    allowFailed: 'No se pudo iniciar sesión. Inténtalo de nuevo.',
  },

  news: {
    title: 'Noticias',
    kinds: { feature: 'Nuevo', notice: 'Aviso' },
    view: 'Ver',
    unseen: 'Sin leer',
    items: {
      featureSwitches: 'Activar o desactivar cada función',
      explainGemini: 'Preguntar a Gemini sobre la explicación de la consulta',
      scriptExplain: 'Lecturas e índices de cada consulta del script',
      jsQuery: 'Scripts en la consola',
      resultChart: 'Resultados de consulta en gráficos',
      freePlanOneProject: 'Free ahora tiene todas las funciones en 1 proyecto activo',
      queryInWords: 'Consulta con tus propias palabras',
      consoleUsage: 'Uso de la consola ahora cuenta también escrituras y eliminaciones',
      quickQueryAutoName: 'Las consultas rápidas se nombran solas',
    },
  },

  popup: {
    settings: 'Configuración',
    readMeter: 'Uso de la consola',
    changelog: 'Novedades',
    checkForUpdates: 'Buscar actualizaciones',
    updateChecking: 'Comprobando…',
    upToDate: (version: string) => `${version} · Actualizado`,
    updating: (version: string) => (version ? `Actualizando a ${version}…` : 'Actualizando…'),
    updateThrottled: 'Inténtalo más tarde',
    updateFailed: 'No se pudo comprobar',
    feedback: 'Enviar comentarios',
    feedbackLead: '¿Un error, una idea o una pregunta? Llega directamente al desarrollador.',
    feedbackKindLegend: 'Tema',
    feedbackKinds: { bug: 'Error', idea: 'Idea', question: 'Pregunta', other: 'Otro' },
    feedbackMessage: 'Mensaje',
    feedbackMessagePlaceholder: '¿Qué pasó o qué te ayudaría?',
    feedbackEmailLabel: 'Tu correo, solo si quieres una respuesta',
    feedbackEmailPlaceholder: 'tu@ejemplo.com',
    feedbackAttached: 'Se envía con tu versión de Firexport, tu navegador y un ID de instalación.',
    feedbackSend: 'Enviar',
    feedbackSending: 'Enviando…',
    feedbackThanksTitle: 'Gracias',
    feedbackThanksBody: 'Tu mensaje llegó al desarrollador. Si dejaste un correo, recibirás la respuesta allí.',
    feedbackFailed: 'Tu mensaje no se envió. Inténtalo de nuevo o escribe a {email}.',
    feedbackOrEmail: '¿Prefieres el correo? {email}',
    features: {
      title: 'Lo que se añade a Firebase console',
      copyJson: 'Copiar como JSON',
      turnAllOn: 'Activar todo',
      off: 'Desactivado',
      pages: { rules: 'Reglas', indexes: 'Índices', insights: 'Estadísticas de consultas' },
      spots: {
        query: 'Compilador de consultas · Editor de consultas',
        viewSwitch: 'Selector de vista',
        tabs: 'Pestañas',
        users: 'Lista de usuarios',
      },
    },
    openConsole: 'Abrir Firebase console',
    plan: 'Plan',
    seePlans: 'Ver planes',
    activateKey: 'Activar una clave',
    checkingLicense: 'Verificando la licencia',
    errorOccurred: 'Se produjo un error.',
    basicBlurb: 'Todas las funciones en 1 proyecto activo. Pro funciona en todos los proyectos.',
    advancedTier: (tier: string) => `Pro · ${tier}`,
    subscription: 'Suscripción',
    lifetime: 'De por vida',
    license: 'Licencia',
    activations: 'Activaciones',
    activationsOf: (used: number, limit: number) => `${n(used)} de ${n(limit)}`,
    activationsUnlimited: (used: number) => `${n(used)} (sin límite)`,
    expires: 'Vence',
    never: 'Nunca',
    activated: 'Activada',
    deactivateConfirm: '¿Desactivar esta licencia en este navegador? Podrás reactivarla mientras no venza.',
    keepIt: 'Conservarla',
    deactivating: 'Desactivando…',
    deactivate: 'Desactivar',
    useAnotherKey: 'Usar otra clave',
    getLicense: 'Obtener una licencia',
    haveKey: 'Tengo una clave',
    activateTitle: 'Activar una licencia',
    activateBlurb: 'Recibirás la clave de licencia por correo electrónico después de la compra.',
    licenseKey: 'Clave de licencia',
    pasteKey: 'Pega una clave de licencia',
    activating: 'Activando…',
    activate: 'Activar',
    invalidKey: 'Clave de licencia no válida',
    saved: 'Guardado',
    saveError: 'No se pudo guardar la configuración. Inténtalo de nuevo.',
    googleAccount: 'Cuenta de Google',
    googleConnect: 'Iniciar sesión',
    googleConnectAnother: 'Iniciar sesión con otra cuenta',
    googleConnecting: 'Abriendo Google…',
    googleUnavailable: 'No disponible en esta versión.',
    googleDisconnect: 'Cerrar sesión',
    googleDisconnecting: 'Cerrando sesión…',
    googleCancelled: 'Se canceló el inicio de sesión.',
    googleConnectError: 'No se pudo iniciar sesión. Inténtalo de nuevo.',
    googleDisconnectError: 'No se pudo cerrar sesión. Inténtalo de nuevo.',
    googleLoadError: 'No se pudieron leer las cuentas conectadas. Inténtalo de nuevo.',
    googleSignedOut: 'Sin sesión iniciada',
    googleAllowAccess: 'Permitir acceso',
    privacy: 'Política de privacidad',
    accountProjects: (count: number): string => (count === 1 ? '1 proyecto' : `${n(count)} proyectos`),
    backupIssues: {
      reconnect: 'Tienes que iniciar sesión.',
      deleted_elsewhere: 'Lo guardado se eliminó en otro ordenador, así que se cerró la sesión en este.',
      schema_newer: 'Esto lo guardó una versión más reciente de Firexport. Actualiza Firexport para seguir guardando.',
      too_large: 'Las consultas rápidas de un proyecto son demasiado grandes para guardarlas.',
      unreachable: 'No se pudo conectar con la nube. Firexport lo intentará de nuevo tras tu próximo cambio.',
      rejected: 'La nube rechazó el guardado. Firexport lo intentará de nuevo cuando reinicies el navegador.',
    },
  },

  meter: {
    crumb: 'Uso de la consola',
    hideTab: 'Ocultar pestaña en la consola',
    showTab: 'Mostrar pestaña en la consola',
    hideTabHint:
      'Oculta la pestaña Uso de la consola entre las pestañas de Firestore en Firebase console. El botón de Firexport en la barra de herramientas sigue abriendo esta página.',
    tabHidden:
      'La pestaña Uso de la consola está oculta en Firebase console. Abre esta página cuando quieras desde el botón de Firexport en la barra de herramientas del navegador.',
    tabShown:
      'La pestaña Uso de la consola vuelve a aparecer al final de las pestañas de Firestore en Firebase console.',
    tabToggleError: 'No se pudo guardar. Inténtalo de nuevo.',
    title: 'Uso de la consola',
    subtitle:
      'Operaciones de lectura, escritura y eliminación de Firestore hechas por Firebase console y Firexport en este navegador.',
    database: 'Base de datos',
    period: 'Período',
    noUsage: 'Todavía no hay uso.',
    noUsageHint: 'Abre datos de Firestore en Firebase console y aparecerán aquí.',
    thisTab: 'Esta pestaña',
    today: 'Hoy',
    yesterday: 'Ayer',
    last7Days: 'Últimos 7 días',
    last30Days: 'Últimos 30 días',
    kind: {
      reads: 'Operaciones de lectura',
      writes: 'Operaciones de escritura',
      deletes: 'Operaciones de eliminación',
      readUnits: 'Unidades de lectura',
    },
    since: (clock: string) => `Desde ${clock}`,
    ended: (clock: string) =>
      `La pestaña de la consola se cerró o se recargó (${clock}). Vuelve a abrir esta página desde esa pestaña para ver el uso nuevo.`,
    otherDatabase: (label: string) => `Esta pestaña usó ${label}.`,
    watching: (count: number) =>
      `${n(count)} ${count === 1 ? 'consulta en tiempo real' : 'consultas en tiempo real'}: cada cambio es una lectura más`,
    liveUpdates: (count: number) =>
      `${n(count)} ${count === 1 ? 'lectura' : 'lecturas'} por actualizaciones en tiempo real`,
    trimmed: (clock: string) => `Se quitaron algunos registros anteriores a ${clock} para ahorrar espacio.`,
    bySource: 'Por origen',
    collections: 'Colecciones',
    collection: 'Colección',
    databaseLevel: 'Toda la base de datos',
    moreCollections: (count: number) => `${n(count)} más`,
    source: {
      listen: 'Documentos cargados y actualizados',
      run_query: 'Ejecuciones del compilador de consultas',
      document_list: 'Listas de IDs de documentos',
      panel_filter: 'Filtros de la vista de panel',
      collection_list: 'Listas de colecciones',
      kind_query: 'Selector de colecciones',
      write_check: 'Comprobaciones antes de guardar o eliminar',
      firexport_read: 'Firexport',
      script: 'Script',
      pipeline: 'Ejecuciones del editor de consultas',
      script_units: 'Script',
      write: 'Consola',
      firexport_write: 'Firexport',
      script_write: 'Script',
      delete: 'Consola',
      firexport_delete: 'Firexport',
      script_delete: 'Script',
    },
    sourceHint: {
      listen: 'Cada documento mostrado y luego cada cambio',
      run_query: 'Cada documento del resultado, al menos 1 por ejecución',
      document_list: 'Cada ID que enumera la vista de panel',
      panel_filter: 'Cada documento que coincide, hasta 301 por filtro',
      collection_list: 'Una revisión de subcolecciones por documento',
      kind_query: 'La lista de colecciones del compilador de consultas',
      write_check: 'El documento antes de guardar, los subdocumentos antes de eliminar',
      firexport_read: 'Historial, ediciones y cambios de ID',
      script: 'Cada documento que lee el código',
      pipeline: 'Unidades de lectura que informó Firestore',
      script_units: 'Unidades de lectura que informó Firestore',
      write: 'Guardar documentos y campos, eliminar campos',
      firexport_write: 'Importaciones, ediciones y cambios de ID',
      script_write: 'Cada documento que escribe el código',
      delete: 'Eliminar documentos, incluidos los subdocumentos',
      firexport_delete: 'Cambios de ID',
      script_delete: 'Cada documento que elimina el código',
    },
    howCounted: 'Cómo se cuenta',
    notes: {
      estimate: 'Una estimación con las reglas de facturación de Firestore.',
      scope: 'Solo las pestañas de la consola de este navegador y Firexport, no tus apps ni otros dispositivos.',
      period: '“Por origen” y “Colecciones” incluyen completa cada pestaña de la consola usada en el período.',
      local: 'Estos registros se quedan en este dispositivo.',
    },
    chart: (metric: string, period: string) => `${metric}, ${period}`,
    barValue: (label: string, value: number) => `${label}: ${n(value)}`,
  },

  importDialog: {
    unavailable: 'La importación no está disponible en esta compilación.',
    accountTitle: 'Cuenta de Google',
    connecting: 'Abriendo Google…',
    account: {
      checking: 'Comprobando la cuenta de Google…',
      unknownLabel: 'La cuenta con la que accediste a la consola',
      unknown: 'No se pudo saber con qué cuenta de Google accedió la consola. Actualiza la página.',
      fixAbove: 'Permite el acceso arriba primero.',
    },
    allowAccess: 'Permitir acceso',
    allowAndImport: 'Permitir acceso e importar',
    accountErrors: {
      load: 'No se pudieron leer las cuentas conectadas. Vuelve a cargar la página.',
      cancelled: 'Se canceló la solicitud de acceso.',
      connect: 'No se pudo permitir el acceso. Inténtalo de nuevo.',
      other_account: 'Elegiste una cuenta distinta de la de la consola.',
    },
    dataTitle: 'Datos',
    sourceFile: 'Archivo',
    sourceText: 'Pegar texto',
    chooseFile: 'Elegir un archivo',
    reading: 'Leyendo…',
    dropHint:
      'o suelta aquí un archivo CSV, JSON o JSON Lines. Los archivos exportados con Firexport funcionan tal cual.',
    pasteLabel: 'Texto para importar',
    pasteHint: 'Pega CSV, un arreglo u objeto JSON, o JSON Lines. El formato se reconoce por el contenido.',
    readText: 'Leer',
    pastedText: 'Texto pegado',
    formats: {
      csv: 'CSV',
      json: 'Arreglo JSON',
      'json-map': 'JSON con el ID del documento como clave',
      jsonl: 'JSON Lines',
    },
    fileErrors: {
      read: 'No se pudo leer este archivo.',
      noRows: 'Este archivo no tiene documentos.',
      empty: 'Este archivo está vacío.',
      tooLarge: (megabytes: number) =>
        `Los archivos de más de ${n(megabytes)} MB no se pueden importar aquí. Divide el archivo e importa cada parte.`,
      json: 'Esto no es un JSON válido.',
      jsonShape:
        'Se esperaba una lista de objetos o un objeto cuyos valores son objetos con el ID del documento como clave.',
      jsonRow: (item: number) => `El elemento ${n(item)} no es un objeto.`,
      jsonlLine: (line: number) => `La línea ${n(line)} no es un objeto JSON.`,
      csvUnterminated: 'Una celda entre comillas no se cierra.',
      csvHeaderEmpty: (column: number) => `La columna ${n(column)} no tiene nombre en la primera fila.`,
      csvHeaderDuplicate: (column: string) => `Hay dos columnas llamadas ${column}.`,
      csvRowWidth: (row: number) => `La fila ${n(row)} tiene más celdas que la fila de encabezado.`,
    },
    targetTitle: 'Destino',
    runTitle: 'Importar',
    runPending: 'Cuando se lean los datos, podrás importarlos aquí.',
    stop: 'Detener',
    stopping: 'Deteniendo después de este lote…',
    progressLabel: 'Progreso de la importación',
    progress: (done: number, total: number) => `${n(done)} de ${n(total)}`,
    written: (count: number) => (count === 1 ? '1 escrito' : `${n(count)} escritos`),
    failed: (count: number) => `${n(count)} con error`,
    done: 'Importación terminada.',
    doneNone: (failed: number) => `No se importó nada: ${n(failed)} con error.`,
    doneWithFailures: (failed: number) => `Importación terminada, pero ${n(failed)} con error.`,
    resume: (count: number) => `Reanudar (${count === 1 ? 'queda 1' : `quedan ${n(count)}`})`,
    downloadReport: 'Descargar informe (CSV)',
    another: 'Importar otros datos',
    moreInReport: (count: number) => `${n(count)} más en el informe.`,
    skippedRows: (count: number) => (count === 1 ? '1 fila no se importará' : `${n(count)} filas no se importarán`),
    rowLine: (row: number, id: string | null, reason: string) =>
      id === null ? `Fila ${n(row)}: ${reason}` : `Fila ${n(row)} (${id}): ${reason}`,
    runErrors: {
      consent: 'Tienes que permitir el acceso.',
      other: (detail: string) => `Google devolvió un error: ${detail}`,
    },
    closeWhileRunning: 'Detén la importación antes de cerrar.',
  },

  firestoreImport: {
    button: (collectionId: string) => `Importar un archivo a ${collectionId}`,
    title: 'Importar a Firestore',
    fileSummary: (documents: number, fields: number) =>
      `${n(documents)} ${documents === 1 ? 'documento' : 'documentos'} · ${n(fields)} ${fields === 1 ? 'campo' : 'campos'}`,
    fieldsTitle: 'Campos',
    fieldsPending: 'Cuando se lean los datos, aquí eliges el tipo de cada campo.',
    idSource: 'ID de los documentos',
    idAuto: 'ID aleatorios nuevos',
    idKey: 'Claves del objeto JSON',
    idAutoNote: 'Cada fila se convierte en un documento nuevo.',
    idPathNote: 'Los ID escritos como rutas, como /users/u1, usan su último segmento.',
    field: 'Campo',
    type: 'Tipo',
    example: 'Ejemplo',
    issues: 'Problemas',
    typeOf: (field: string) => `Tipo de ${field}`,
    types: {
      auto: 'Como en el archivo',
      string: 'Cadena',
      integer: 'Entero',
      double: 'Número (double)',
      boolean: 'Booleano',
      timestamp: 'Marca de tiempo',
      reference: 'Referencia',
      geopoint: 'Punto geográfico',
      bytes: 'Bytes (base64)',
      skip: 'No importar',
    },
    fieldNameNotAllowed: 'Firestore no permite este nombre de campo',
    usedAsId: 'Se usa como ID del documento',
    invalidValues: (count: number) =>
      count === 1 ? '1 valor no corresponde a este tipo' : `${n(count)} valores no corresponden a este tipo`,
    typesNote:
      'Los tipos sugeridos salen de los valores del archivo. Las marcas de tiempo pueden ser ISO 8601, ' +
      '“2026-08-24 13:16:09” en la zona horaria de este navegador o milisegundos. Las referencias pueden ser rutas o ' +
      'nombres completos y apuntan a la base de datos de destino. Los valores dentro de mapas y arreglos conservan sus ' +
      'tipos JSON.',
    modeTitle: 'Si un documento ya existe',
    modes: {
      create: {
        label: 'Dejarlo',
        description: 'Solo se crean documentos nuevos. Las filas cuyo ID ya existe fallan y se muestran en la lista.',
      },
      overwrite: {
        label: 'Reemplazarlo',
        description: 'El documento queda exactamente con los campos del archivo. Sus otros campos se eliminan.',
      },
      merge: {
        label: 'Combinarlo',
        description:
          'Escribe los campos del archivo, incluso dentro de mapas, y conserva los otros campos del documento.',
      },
    },
    modeAutoId: 'Los ID aleatorios nuevos nunca coinciden con un documento existente.',
    previewTitle: (row: number) => `Documento de la fila ${n(row)}`,
    previewId: 'ID del documento',
    valueKinds: {
      string: 'cadena',
      integer: 'entero',
      double: 'double',
      boolean: 'booleano',
      null: 'null',
      timestamp: 'marca de tiempo',
      reference: 'referencia',
      geopoint: 'punto geográfico',
      bytes: 'bytes',
      map: 'mapa',
      array: 'arreglo',
    },
    problems: {
      valueInvalid: (field: string, type: string) => `${field} no es un valor válido de tipo ${type}`,
      nestedArray: (field: string) =>
        `${field} tiene un arreglo directamente dentro de otro arreglo, y Firestore no lo permite`,
      idMissing: 'no tiene ID de documento',
      idInvalid: 'Firestore no permite este ID de documento',
      idDuplicate: 'mismo ID de documento que una fila anterior',
    },
    billingNote: 'Cada documento es una escritura de Firestore que se factura al proyecto de destino.',
    billingNoteConsole:
      'Cada documento es una escritura de Firestore, más algunas lecturas que la consola hace por su cuenta para comprobar el ' +
      'ID y abrir el documento nuevo. Tarda alrededor de un segundo por documento.',
    consoleLimits: {
      count: (limit: number, count: number) =>
        `Desde la consola, Firexport crea hasta ${n(limit)} documentos; estos datos tienen ${n(count)}.`,
      mode: 'Desde la consola, Firexport solo crea documentos nuevos.',
      value: (row: number, field: string, reason: string) =>
        `Fila ${n(row)}, ${field}: ${reason}. La consola no puede ingresarlo exactamente.`,
      reasons: {
        bytes: 'bytes',
        precision: 'una hora con fracciones de segundo',
        number: 'NaN, Infinity o -0',
      },
    },
    start: (count: number) => (count === 1 ? 'Importar 1 documento' : `Importar ${n(count)} documentos`),
    cancelled: (remaining: number) =>
      `Importación detenida. ${remaining === 1 ? 'No se escribió 1 documento.' : `No se escribieron ${n(remaining)} documentos.`}`,
    stopped: (remaining: number) =>
      `Importación en pausa. ${remaining === 1 ? 'No se escribió 1 documento.' : `No se escribieron ${n(remaining)} documentos.`}`,
    failedTitle: (count: number) => (count === 1 ? '1 documento con error' : `${n(count)} documentos con error`),
    doneToast: (count: number) =>
      `${count === 1 ? 'Se importó 1 documento' : `Se importaron ${n(count)} documentos`}. Si no aparecen en la consola, vuelve a cargar la página.`,
    failures: {
      alreadyExists: 'ya existe un documento con este ID',
      notFound: 'el documento no existe',
      consoleRejected: 'la consola no aceptó estos valores',
    },
    runErrors: {
      permission: 'Esta cuenta no puede escribir en esta base de datos.',
      notFound: 'No se encontró este proyecto o esta base de datos.',
      consoleNoPanel: 'Esta colección ya no está abierta en la consola. Vuelve a abrirla y luego reanuda.',
      consoleBusy: 'Hay un diálogo o editor de la consola abierto. Ciérralo y luego reanuda.',
      consoleDriver: (detail: string) =>
        `Firexport no pudo completar “Agregar documento” en la consola (${detail}). Reanuda para intentarlo de nuevo.`,
      consoleIdCheck:
        'La consola no terminó de comprobar el ID del documento, así que no se guardó nada. Reanuda para intentarlo de nuevo.',
      consoleWriteFailed: (detail: string): string =>
        detail
          ? `La consola no pudo crear el documento (“${detail}”). Reanuda para intentarlo de nuevo.`
          : 'La consola no pudo crear el documento. Reanuda para intentarlo de nuevo.',
      consoleTimeout:
        'La consola no confirmó el documento nuevo a tiempo. Reanuda: si se creó, falla como ID existente en vez de ' +
        'escribirse dos veces.',
    },
    refreshNote: 'Si los documentos nuevos o una colección nueva no aparecen en la consola, vuelve a cargar la página.',
  },

  authImport: {
    title: 'Importar usuarios a Authentication',
    formatMap: 'JSON con el UID como clave',
    fileSummary: (users: number, columns: number) =>
      `${n(users)} ${users === 1 ? 'usuario' : 'usuarios'} · ${n(columns)} ${columns === 1 ? 'columna' : 'columnas'}`,
    fileErrors: {
      noUsers: 'Este archivo no tiene usuarios.',
      jsonShape:
        'Se esperaba una lista de usuarios, un objeto de usuarios con el UID como clave o un objeto con una lista users.',
    },
    columnsTitle: 'Columnas',
    columnsPending: 'Cuando se lean los datos, aquí eliges cómo se importa cada columna.',
    column: 'Columna del archivo',
    example: 'Ejemplo',
    field: 'Se importa como',
    issues: 'Problemas',
    fieldOf: (column: string) => `Campo para ${column}`,
    fields: {
      uid: 'UID del usuario',
      email: 'Correo',
      emailVerified: 'Correo verificado',
      displayName: 'Nombre visible',
      phoneNumber: 'Número de teléfono',
      photoURL: 'URL de la foto',
      disabled: 'Inhabilitado',
      creationTime: 'Creación',
      lastSignInTime: 'Último acceso',
      customClaims: 'Reclamaciones personalizadas',
      providerData: 'Proveedores de acceso',
      multiFactor: 'Segundos factores por teléfono',
      identifier: 'Correo o número de teléfono',
    },
    skip: 'No importar',
    skipReasons: {
      derived: 'Lo define Firebase',
      password_hash: 'Los hashes de contraseña no se importan',
      console_date: 'Fecha de la consola sin hora',
      unknown: 'No es un campo de usuario',
    },
    foldedColumns: (count: number) => `${n(count)} ${count === 1 ? 'columna expandida' : 'columnas expandidas'}`,
    invalidValues: (count: number) => `${n(count)} ${count === 1 ? 'valor no es válido' : 'valores no son válidos'}`,
    notices: {
      passwords:
        'Las contraseñas no se importan. Los usuarios que accedían con correo y contraseña tendrán que restablecerla.',
      passwordHash: 'Este archivo tiene hashes de contraseña. No se importan.',
      droppedFactors: (count: number) =>
        `${n(count)} ${count === 1 ? 'usuario tiene' : 'usuarios tienen'} un segundo factor por app de autenticación ` +
        'o correo. Solo se importan los segundos factores por teléfono.',
      anonymous: (count: number) =>
        `${n(count)} ${count === 1 ? 'usuario no tiene' : 'usuarios no tienen'} correo, teléfono ni proveedor y se ` +
        `${count === 1 ? 'creará' : 'crearán'} como ${count === 1 ? 'anónimo' : 'anónimos'}. Según la configuración ` +
        'del proyecto, los usuarios anónimos pueden borrarse después de 30 días.',
      localTime: 'Las horas como “2026-08-24 13:16:09” se leen en la zona horaria de este navegador.',
      phone: (count: number) =>
        `${n(count)} ${count === 1 ? 'usuario tiene' : 'usuarios tienen'} número de teléfono. Un número que ya tiene otro ` +
        'usuario de este proyecto no se bloquea: la importación crea un segundo usuario con el mismo número.',
      flattenedClaims:
        'Las reclamaciones personalizadas de un CSV expandido pueden perder su tipo (“2” pasa a ser 2, “true” pasa a ser true). ' +
        'Exporta como JSON para conservarlo.',
      missingUid: 'Elige la columna que contiene el UID del usuario.',
    },
    previewTitle: (row: number) => `Usuario de la fila ${n(row)}, tal como se enviará`,
    problems: {
      uidMissing: 'sin UID',
      uidInvalid: 'el UID debe tener de 1 a 128 caracteres',
      valueInvalid: (field: string) => `${field} no es válido`,
      duplicateUid: 'mismo UID que una fila anterior',
      duplicateEmail: 'mismo correo que una fila anterior',
      duplicatePhone: 'mismo número de teléfono que una fila anterior',
      duplicateProvider: 'misma cuenta de proveedor que una fila anterior',
      mfaNeedsVerifiedEmail: 'un segundo factor por teléfono necesita un correo verificado',
      claimsReserved: (claim: string) => `las reclamaciones personalizadas no pueden usar el nombre reservado ${claim}`,
      claimsTooLarge: 'las reclamaciones personalizadas superan los 1000 bytes',
    },
    createOnlyNote: 'Solo se crean usuarios nuevos. Si un UID ya existe, ese usuario se omite y aparece como fallido.',
    start: (count: number) => `Importar ${n(count)} ${count === 1 ? 'usuario' : 'usuarios'}`,
    cancelled: (remaining: number) =>
      `Importación detenida. No se ${remaining === 1 ? 'creó' : 'crearon'} ${n(remaining)} ${remaining === 1 ? 'usuario' : 'usuarios'}.`,
    stopped: (remaining: number) =>
      `Importación en pausa. No se ${remaining === 1 ? 'creó' : 'crearon'} ${n(remaining)} ${remaining === 1 ? 'usuario' : 'usuarios'}.`,
    failedTitle: (count: number) => `${n(count)} ${count === 1 ? 'usuario falló' : 'usuarios fallaron'}`,
    doneToast: (count: number) => (count === 1 ? 'Se creó 1 usuario.' : `Se crearon ${n(count)} usuarios.`),
    failures: {
      uidExists: 'ya existe un usuario con este UID',
      emailExists: 'otro usuario ya tiene este correo',
      providerExists: 'otro usuario ya tiene esta cuenta de proveedor',
      maybeImported: 'puede que se haya creado en un intento anterior',
    },
    runErrors: {
      scope: 'Esta cuenta no tiene el permiso de Authentication.',
      permission: 'Esta cuenta no puede crear usuarios en este proyecto.',
      serviceDisabled:
        'Google indica que la API de Identity Toolkit está desactivada en el proyecto al que se facturó esta solicitud.',
      userProject:
        'Esta cuenta no puede usar el proyecto al que se facturó esta solicitud. Necesita permiso para usar servicios ' +
        'allí (serviceusage.services.use).',
      notFound: 'No se encontró este proyecto o Authentication no está configurado en él.',
    },
    refreshNote:
      'La lista de usuarios se vuelve a cargar al cerrar esta ventana. Si no aparecen los usuarios nuevos, haz clic ' +
      'en actualizar sobre la tabla.',
  },

  builder: {
    openTitle: 'Compilador de consultas de Firexport',
    open: 'Compilador de consultas',
    title: 'Compilador de consultas',
    mongoSyntax: 'Sintaxis de MongoDB',
    pipelineSyntax: 'Sintaxis de pipeline',
    source: 'Origen',
    collection: 'Colección',
    everyCollection: 'Todas las colecciones de esta base de datos',
    collectionId: 'ID de colección',
    collectionPath: 'Ruta de la colección',
    collectionPlaceholder: 'colección',
    collectionIdPlaceholder: 'ID de colección',
    pathPlaceholder: 'colección o ruta a/b/c',
    chooseCollection: 'Elige una colección',
    stages: 'Etapas',
    generatedQuery: 'Consulta generada',
    chooseToSee: 'Elige una colección para ver la consulta',
    fixToSee: (hint: string) => `${hint}: corrígelo arriba para ver la consulta`,
    insertError: 'No se pudo escribir en el editor. Cierra el compilador y edita la consulta directamente.',
    undoHint: (shortcut: string) => `Reemplaza la consulta del editor; deshaz con ${shortcut}`,
    insert: 'Insertar en el editor',
    dragToReorder: 'Arrastra para reordenar',
    moveUp: 'Subir etapa',
    moveDown: 'Bajar etapa',
    removeStage: 'Quitar etapa',
    addStage: 'Agregar etapa',
    match: 'Coincidencia',
    matchAll: 'Cumplir todas las condiciones',
    matchAny: 'Cumplir cualquier condición',
    addCondition: 'Agregar condición',
    sortField: 'Campo de orden',
    direction: 'Dirección',
    ascending: 'Ascendente',
    descending: 'Descendente',
    removeSortField: 'Quitar campo de orden',
    addSortField: 'Agregar campo de orden',
    documentsToSkip: 'Documentos que se omiten',
    maximumDocuments: 'Máximo de documentos',
    documentsSkipped: 'documentos omitidos',
    documentsAtMost: 'documentos como máximo',
    percentageOfDocuments: 'Porcentaje de documentos',
    numberOfDocuments: 'Cantidad de documentos',
    sampleUnit: 'Unidad de la muestra',
    unit: {
      documents: 'documentos',
      percent: 'porcentaje',
    },
    fieldsToKeep: 'Campos que se conservan',
    fieldsToRemove: 'Campos que se quitan',
    fields: 'Campos',
    summary: 'Resumen',
    allMatchingDocuments: 'Todos los documentos coincidentes',
    ofField: (fn: string) => `${fn} del campo`,
    removeSummary: 'Quitar resumen',
    addSummary: 'Agregar resumen',
    groupBy: 'Agrupar por',
    groupByFields: 'Campos de agrupación',
    arrayField: 'Campo de array',
    eachElementInPlace: 'cada elemento en lugar del array',
    as: 'como',
    elementField: 'Campo del elemento',
    elementFieldPlaceholder: 'campo del elemento',
    indexAs: 'índice como',
    indexField: 'Campo del índice (opcional)',
    optionalPlaceholder: 'opcional',
    numberPlaceholder: 'número',
    fieldPlaceholder: 'campo',
    field: 'Campo',
    operator: 'Operador',
    valueType: 'Tipo de valor',
    removeCondition: 'Quitar condición',
    listRule:
      'Separa los valores con comas. ' +
      'Encierra un valor entre comillas dobles para conservar comas o espacios: "a, b", c',
    values: 'Valores',
    value: 'Valor',
    localTime: (zone: string) => `Hora local (${zone}); se escribe en la consulta como UTC`,
    hexPlaceholder: '24 dígitos hexadecimales',
    emptyStringPlaceholder: 'cadena vacía',
    leftOutDollar: 'Se omite de la consulta: un nombre de campo no puede empezar con $',
    removeValue: (value: string) => `Quitar ${value}`,
    addField: 'Agregar campo',
    hint: {
      emptySegment: 'Parte vacía en la ruta',
      documentPath: 'Eso es una ruta de documento',
      useCollectionId: 'Usa un ID de colección',
      dollar: 'Los nombres de campo no pueden empezar con $',
      addCondition: 'Agrega una condición',
      conditionsLeftOut: (count: number) => (count === 1 ? '1 condición omitida' : `${n(count)} condiciones omitidas`),
      chooseSortField: 'Elige un campo para ordenar',
      enterNumber: 'Ingresa un número',
      wholeNumberFrom0: 'Usa un número entero, 0 o más',
      wholeNumberFrom1: 'Usa un número entero, 1 o más',
      mongoSamplesCount: 'MongoDB muestrea una cantidad de documentos, no un porcentaje',
      percentageRange: 'Usa un porcentaje mayor que 0 y hasta 100',
      addField: 'Agrega un campo',
      addSummary: 'Agrega un resumen',
      chooseSummaryField: 'Elige un campo para cada resumen',
      nameElementField: 'Ponle nombre al campo del elemento',
      chooseArrayField: 'Elige un campo de array',
      stagesLeftOut: (count: number) =>
        count === 1 ? '1 etapa omitida de la consulta' : `${n(count)} etapas omitidas de la consulta`,
      partsLeftOut: (count: number) =>
        count === 1
          ? 'Parte de 1 etapa omitida de la consulta'
          : `Partes de ${n(count)} etapas omitidas de la consulta`,
    },
    sourceKind: {
      collection: 'Colección',
      collection_group: 'Grupo de colecciones',
      database: 'Todas las colecciones',
    },
    aggregate: {
      count: 'Recuento',
      sum: 'Suma',
      avg: 'Promedio',
      min: 'Mínimo',
      max: 'Máximo',
    },
    stage: {
      where: 'Filtrar',
      sort: 'Ordenar',
      offset: 'Desplazamiento',
      limit: 'Límite',
      select: 'Seleccionar campos',
      remove: 'Quitar campos',
      summarize: 'Resumir',
      distinct: 'Distintos',
      sample: 'Muestra',
      unnest: 'Desanidar array',
    },
    stageDescription: {
      where: 'Conserva los documentos que cumplen las condiciones',
      sort: 'Ordena los documentos por campos',
      offset: 'Omite una cantidad de documentos',
      limit: 'Conserva como máximo una cantidad de documentos',
      select: 'Conserva solo los campos elegidos',
      remove: 'Descarta los campos elegidos',
      summarize: 'Recuento, suma, promedio, mínimo o máximo, opcionalmente por grupo',
      distinct: 'Una fila por cada combinación única de campos',
      sample: 'Elige documentos al azar, por cantidad o porcentaje',
      sampleMongo: 'Elige documentos al azar',
      unnest: 'Una fila por cada elemento del array, como campo nuevo',
      unnestMongo: 'Un documento por cada elemento del array, en lugar del array',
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
      not_exists: 'no existe',
      starts_with: 'empieza con',
      ends_with: 'termina con',
      contains: 'contiene',
      regex: 'coincide con regex',
    },
  },
  jsQuery: {
    entry: 'Script',
    readOnly: 'Solo lectura',
    run: 'Ejecutar',
    stop: 'Detener',
    allowAndRun: 'Permitir acceso y ejecutar',
    status: {
      running: 'Ejecutando',
      done: 'Listo',
      stopped: 'Detenido',
      elapsed: (value: number) =>
        `${value.toLocaleString(INTL, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`,
      took: (value: number) =>
        `${value.toLocaleString(INTL, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} s`,
      reads: (count: number): string => `${n(count)} ${count === 1 ? 'lectura' : 'lecturas'}`,
      readUnits: (count: number): string => `${n(count)} ${count === 1 ? 'unidad de lectura' : 'unidades de lectura'}`,
      writes: (count: number): string => `${n(count)} ${count === 1 ? 'escritura' : 'escrituras'}`,
      writesUnknown: 'escrituras desconocidas',
    },
    errors: {
      syntax: 'Error de sintaxis',
      line: (line: number) => `línea ${n(line)}`,
      error: 'Error',
      index: 'Se necesita un índice',
      createIndex: 'Crear índice',
      permission: 'Sin permiso',
      readOnly: 'Solo lectura: no se escribió nada',
      rerunWritable: 'Desactivar solo lectura y volver a ejecutar',
      unavailable: (name: string) => `${name} no está disponible`,
      fix: 'Corregir',
      unsettled: 'Hay un await que nunca termina',
      outdated: 'La extensión se actualizó. Vuelve a cargar la página',
      unreachable: 'No se pudo conectar con Google',
      inactiveProject: 'No es el proyecto activo',
      crashed: 'El ejecutor de scripts se detuvo',
      indexBuilding: 'El índice se está creando',
      viewIndex: 'Ver índice',
    },
    change: {
      lines: (count: number): string => `${n(count)} ${count === 1 ? 'línea cambiada' : 'líneas cambiadas'}`,
      isNew: 'Código nuevo',
      undo: 'Deshacer',
    },
    sources: {
      documents: (count: number): string => `${n(count)} ${count === 1 ? 'documento' : 'documentos'}`,
      matching: (count: number): string => `${n(count)} ${count === 1 ? 'documento coincide' : 'documentos coinciden'}`,
      aggregates: (count: number): string => `${n(count)} ${count === 1 ? 'agregación' : 'agregaciones'}`,
    },
    tabs: {
      result: 'Resultado',
      log: 'Registros',
      explain: 'Explicación de la consulta',
    },
    // The Query explain tab (jsQuery/JsQueryExplain.tsx). The names of the fields and the words of the expanded content
    // come from queryExplain and pipelineExplain.
    explain: {
      title: 'Explicación de la consulta',
      requests: (count: number) => `${n(count)} ${count === 1 ? 'solicitud' : 'solicitudes'}`,
      none: 'No se enviaron consultas',
      query: 'Consulta',
      total: 'Total',
      omitted: (count: number) => `${n(count)} más ${count === 1 ? 'omitida' : 'omitidas'}`,
      entriesScanned: (count: number) =>
        `${n(count)} ${count === 1 ? 'entrada de índice analizada' : 'entradas de índice analizadas'}`,
      times: (count: number) => `×${n(count)}`,
      copy: 'Copiar la explicación de la consulta',
      kinds: {
        query: 'Consulta',
        count: 'Recuento',
        aggregate: 'Agregación',
        pipeline: 'Canalización',
        document: 'Documento',
        documentList: 'Lista de documentos',
        collectionList: 'Lista de colecciones',
      },
    },
    count: (count: number) => n(count),
    resultTitle: 'Resultado de la ejecución',
    rows: (count: number): string => `${n(count)} ${count === 1 ? 'fila' : 'filas'}`,
    rowsCut: (shown: number, total: number) => `${n(shown)} / ${n(total)} filas`,
    views: {
      table: 'Tabla',
    },
    documentId: 'ID del documento',
    missingDocument: 'El documento no existe',
    noValue: 'Sin valor devuelto',
    noLogs: 'Sin registros',
    droppedLogs: (count: number): string => `${n(count)} ${count === 1 ? 'línea omitida' : 'líneas omitidas'} más`,
    gemini: {
      placeholder: '¿Qué debe hacer?',
      tooLong: 'El código es demasiado largo para enviarlo a Gemini',
      failed: 'No se pudo escribir el código',
      lines: (from: number, to: number): string => (from === to ? `Línea ${n(from)}` : `Líneas ${n(from)}–${n(to)}`),
      clearLines: 'Quitar las líneas seleccionadas',
      declined: 'Respondió sin código',
      same: 'Ninguna línea cambiada',
      structure: 'Leyendo la estructura…',
      prompt: {
        intro:
          'Escribe código con el SDK de Admin de Firestore para Node.js (@google-cloud/firestore) que haga la petición de abajo.',
        body: 'Escribe solo el cuerpo de una función async. db (la base de datos actual), FieldValue, FieldPath, Filter, AggregateField, Timestamp y GeoPoint se pueden usar directamente.',
        pipeline: 'Es una base de datos Enterprise, así que también se puede usar db.pipeline().',
        result: 'Devuelve con return el valor que se mostrará.',
        parents:
          'Para recorrer subcolecciones padre por padre, obtén la lista de padres con listDocuments(), no con get(). get() omite los ID que solo tienen subcolecciones y ningún documento. Incluye con 0 los padres sin subdocumentos.',
        absent:
          'where y orderBy dejan fuera los documentos que no tienen el campo, y != y not-in también dejan fuera los documentos cuyo valor es null. Para contar lo que algo no es, u ordenar o agrupar todo por un campo marcado como «falta en algunos documentos», lee los documentos y hazlo en el código; salvo que la solicitud diga que se dejen fuera, conserva los documentos sin el campo, al final del orden o en un grupo propio.',
        types:
          'Un campo con más de un tipo (por ejemplo integer|string) solo coincide con un tipo en where, orderBy y las agregaciones sum y average. Lee los documentos y conviértelos a un tipo en el código (el texto con forma de número con Number; las fechas de Timestamp, texto o número, todas a Date). Deja fuera de sumas, promedios y sus denominadores los documentos sin valor o con null.',
        keyedMaps:
          'Un mapa escrito con {key} en la estructura tiene claves que son valores, como regiones, fechas o ID, y cambian de un documento a otro. No fijes las claves; recórrelas con Object.entries.',
        copies:
          'Lo mismo puede estar copiado en varios lugares (una colección de nivel superior, subcolecciones bajo otros documentos, campos de mapa). Para contarlo, cuenta una sola colección; al juntar varios lugares, quita los duplicados por ID. collectionGroup mezcla todas las rutas con el mismo ID.',
        objects:
          'Los Timestamp y las referencias son objetos. Para compararlos, restarlos o usarlos como claves de objeto o en un Set, conviértelos con toMillis(), ref.id o ref.path.',
        timeZone: (zone: string) =>
          `El código se ejecuta en el navegador del usuario, en la zona horaria ${zone}. Crea los límites de fecha y los grupos por día en esta zona horaria (new Date(2026, 10, 1), getDate()). No crees ni recortes fechas con una hora Z, un texto de solo fecha ni toISOString().`,
        index:
          'Las consultas que necesitan un índice compuesto (varias condiciones de igualdad más un orden por otro campo, condiciones sobre collectionGroup) fallan sin él. Lee con una condición de igualdad y haz las demás condiciones y el orden en el código.',
        blocked: 'No se pueden usar require, import, fetch ni onSnapshot.',
        answer: 'Responde solo con un bloque de código JavaScript.',
        change:
          'Si la petición es sobre el código actual, cambia solo las líneas necesarias, deja las demás exactamente igual y escribe el código completo. Si es otra cosa, escribe código nuevo.',
        selectedOnly:
          'Cambia solo las líneas seleccionadas del código actual y escribe el código completo, con las demás líneas sin cambios.',
        decline:
          'Si el resultado de la última ejecución es correcto y no hay nada que corregir, responde solo con el motivo, sin bloque de código.',
        current: 'Código actual:',
        selected: 'Líneas seleccionadas:',
        lastRun: 'Última ejecución (solo para corregir el código actual):',
        asked: (text: string) => `Petición anterior: ${text}`,
        returned: (text: string) => `Resultado: ${text}`,
        failed: (text: string) => `Error: ${text}`,
        read: (text: string) => `Leído: ${text}`,
        wrote: (count: number): string => `Escrito: ${n(count)} ${count === 1 ? 'documento' : 'documentos'}`,
        fixError: 'Corrige el error',
        shapes: {
          emptyText: 'texto vacío',
          value: (type: string) => `un valor (${type})`,
          noRows: 'tabla con 0 filas',
          rows: (count: number): string => `tabla con ${n(count)} ${count === 1 ? 'fila' : 'filas'}`,
          emptyArray: 'array vacío',
          array: (count: number, types: string): string =>
            `array de ${n(count)} ${count === 1 ? 'elemento' : 'elementos'} (${types})`,
          emptyObject: 'objeto vacío',
          object: (count: number, types: string): string =>
            `objeto con ${n(count)} ${count === 1 ? 'clave' : 'claves'} (valores: ${types})`,
        },
        request: (text: string) => `Petición: ${text}`,
        structure:
          'Estructura de esta base de datos (cada línea es ruta de la colección: campo(tipo); {id} indica un ID de documento, {key} una clave de mapa que cambia entre documentos, a[] un elemento del array a; vista en pocos documentos, así que pueden faltar campos):',
        groups: (ids: string) => `Grupos de colecciones con ruta desconocida: ${ids}`,
        noDocuments: 'sin documentos, solo subcolecciones',
        missing: 'falta en algunos documentos',
        keyedMap: (keys: string) => `las claves son valores, p. ej. ${keys}`,
      },
    },
    scan: {
      name: 'Escanear',
      grant: 'Permitir acceso y escanear',
      what: 'Lee algunos documentos de cada colección para indicarle la estructura a Gemini',
      last: (count: number, time: string) => `${n(count)} ${count === 1 ? 'colección' : 'colecciones'} · ${time}`,
      scanning: (count: number) => `Escaneando ${n(count)}`,
      stop: 'Detener escaneo',
    },
  },
  // Preguntar a Gemini por la explicación de la consulta (firestore/explainGemini/) — el ✦ de cada explicación de consulta.
  explainGemini: {
    asking: 'Esperando la respuesta',
    fix: 'Corregir así',
    fixed: 'Corregido',
    index: {
      create: 'Crear índice',
      allowCreate: 'Permitir acceso y crear índice',
      building: 'Creando índice',
      buildingPercent: (percent: number) => `Creando índice · ${percent} %`,
      built: 'Índice creado',
      rerun: 'Ejecutar de nuevo',
      exists: 'Ya existe',
      used: 'Usó el índice nuevo',
      unused: 'No usó el índice nuevo',
      remove: 'Eliminar índice',
      removing: 'Eliminando índice',
      removed: 'Índice eliminado',
      openTab: 'Abrir la pestaña Índices',
      array: 'Array',
      notAllowed: 'Hay que permitir el acceso. No se creó nada.',
      notAllowedRemove: 'Hay que permitir el acceso. No se eliminó nada.',
      noRole: 'Esta cuenta de Google no tiene permiso para crear índices en este proyecto. No se creó nada.',
      noRoleRemove:
        'Esta cuenta de Google no tiene permiso para eliminar índices de este proyecto. No se eliminó nada.',
    },
    more: 'Seguir preguntando',
    noAnswer: 'No se pudo leer la respuesta',
    prompt: {
      heads: {
        script: 'Abajo está la explicación de la consulta de una solicitud de Firestore que envió el código.',
        builder: 'Abajo está la explicación de la consulta de una consulta del compilador de consultas.',
        editor: 'Abajo está la explicación de la consulta de una consulta del editor de consultas.',
      },
      easy: 'Explícala de forma muy sencilla, para que la entienda alguien que ve una explicación de consulta por primera vez.',
      first:
        'Sin preámbulo. Primero, en tres frases como máximo, qué hizo y por qué las lecturas y el tiempo salieron así. Explica los términos técnicos e incluye los números.',
      reduce: 'Si se puede reducir, luego cómo, en una frase.',
      fixes: {
        script:
          'Si el código puede reducirlo, añade el código completo con solo las líneas necesarias cambiadas, en un solo bloque de código JavaScript.',
        editor: 'Si la consulta puede reducirlo, añade la consulta corregida completa en un solo bloque de código.',
      },
      enough: 'Si ya lee solo lo necesario, di solo eso.',
      index:
        'Si crear un índice lo reduciría, añade ese índice en una línea de JSON: solo colección, campos y direcciones.',
      indexShape:
        'Forma: {"indexes":[{"collectionGroup":"ID de la colección","fields":[{"fieldPath":"campo","order":"ASCENDING"}]}]} — order es ASCENDING o DESCENDING; para un campo que filtra por valores dentro de un array, "arrayConfig":"CONTAINS" en lugar de order.',
      sdk: 'El código es el cuerpo de una función async escrita con el Firestore Node.js Admin SDK (@google-cloud/firestore).',
      code: 'Código actual:',
      query: 'Consulta:',
      request: (text: string) => `Solicitud consultada: ${text}`,
      explain: (text: string) => `Explicación de la consulta de Google: ${text}`,
      firstRun: (text: string) => `primera ejecución: ${text}`,
      times: (count: number) => (count === 1 ? '1 vez' : `${n(count)} veces`),
      sum: (label: string) => `${label} total`,
    },
  },
}
