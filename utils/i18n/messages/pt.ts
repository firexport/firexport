import type { Messages } from './en'

// Portuguese (Brazil). The source is en.ts, and the rules are in the header comment of that file.

const INTL = 'pt-BR'

const n = (value: number) => value.toLocaleString(INTL)

export const pt: Messages = {
  intl: INTL,

  common: {
    cancel: 'Cancelar',
    close: 'Fechar',
    back: 'Voltar',
    save: 'Salvar',
    saving: 'Salvando…',
    settings: 'Configurações',
    remove: 'Remover',
    tryAgain: 'Tentar novamente',
    /**
     * The label before the document path in a dialog's header: document history, editing, and ID change (2026-11-02).
     */
    document: 'Documento',
    collection: 'Coleção',
    permissions: { firestore: 'Firestore', identityToolkit: 'Authentication', projects: 'Lista de projetos' },
    allowWith: (account: string) => `Permita com ${account}`,
  },

  export: {
    poweredBy: (advanced: boolean) => (advanced ? 'Com tecnologia do Firexport Pro' : 'Com tecnologia do Firexport'),
    label: 'Exportar',
    noResults: 'Nenhum resultado para exportar',
    toCsv: 'Exportar para CSV',
    toJson: 'Exportar para JSON',
    settings: 'Configurações',
    upgrade: '🚀 Upgrade',
    plan: 'Firexport Pro',
    moreActions: 'Mais ações de exportação',
    hiddenColumnsTag: (count: number) => (count === 1 ? '1 oculta' : `${n(count)} ocultas`),
  },

  alert: {
    noData: 'Nenhum dado para exportar',
    failed: 'falha ao exportar',
    cutValues: (count: number) =>
      `${count === 1 ? 'Foi exportado 1 valor cortado' : `Foram exportados ${n(count)} valores cortados`}. O editor de consultas do console não envia valores longos por inteiro.`,
    rowWarning: (count: number, expected: number) =>
      `${count === 1 ? 'Foi exportada' : 'Foram exportadas'} ${n(count)} de ${n(expected)} linhas. ` +
      'Algumas páginas podem ter sido ignoradas — tente exportar novamente.',
    pageJumped: (previousEnd: number, start: number) =>
      `A exportação foi interrompida: ao passar as páginas, o console pulou da linha ${n(previousEnd)} para a linha ${n(start)}, então o arquivo ficaria com linhas faltando ou repetidas. ` +
      'Tente exportar novamente.',
    pageTranslated:
      'A exportação foi interrompida: seu navegador está traduzindo esta página, então o arquivo ficaria com texto traduzido em vez dos valores originais. Desative a tradução (mostre o original) e exporte novamente.',
    runAgain:
      'Execute a consulta novamente e depois exporte. O Firexport exporta os resultados da última execução nesta guia.',
    initFailed: 'falha ao iniciar o Firexport',
    mapKeyMissing:
      'Não foi possível exportar como mapa JSON: algumas linhas não têm um ID de documento para usar como chave. Escolha outro formato JSON em Configurações.',
    mapKeyDuplicate:
      'Não foi possível exportar como mapa JSON: duas linhas têm o mesmo ID de documento e uma substituiria a outra. Escolha outro formato JSON em Configurações.',
    typedIncomplete: (missing: number, partial: number, total: number): string =>
      [
        missing > 0
          ? `${n(missing)} de ${n(total)} documentos não estão neste arquivo JSON: esta guia nunca recebeu os dados do Firestore deles, então os tipos são desconhecidos.`
          : '',
        partial > 0 ? `${n(partial)} documentos podem estar sem campos que o console mostrou.` : '',
        'Os caminhos estão no arquivo .txt salvo junto. Recarregue a página, execute a consulta novamente e exporte de novo.',
      ]
        .filter((sentence) => sentence !== '')
        .join(' '),
    typedNone:
      'Nenhum arquivo JSON foi salvo: esta guia nunca recebeu os dados do Firestore destes documentos. Recarregue a página, execute a consulta novamente e exporte de novo.',
  },

  progress: {
    canceling: 'Cancelando…',
    exportingToFile: 'Exportando para seu arquivo…',
    exporting: 'Exportando…',
    rows: (rows: number) => (rows === 1 ? '1 linha' : `${n(rows)} linhas`),
    rowsOf: (rows: number, expected: number) => `${n(rows)} / ${n(expected)} linhas`,
    pages: (pages: number) => (pages === 1 ? ' · 1 página' : ` · ${n(pages)} páginas`),
    noExtraReadsPage: 'Sem leituras extras no Firestore — o console já leu esta página ao executar sua consulta.',
    noExtraReads: (expected: number) =>
      `Sem leituras extras no Firestore — o console já leu ${
        expected === 1 ? 'este documento' : `estes ${n(expected)} documentos`
      } ao executar sua consulta.`,
    streaming:
      'As linhas saem desta guia página por página, então a exportação nunca precisa caber na memória da guia.',
    cancel: 'Cancelar',
  },

  authExport: {
    noUsers: 'Nenhum usuário para exportar',
    progressNote:
      'O Firexport passa as páginas do console para você — cada página carrega como quando você clica em Próxima.',
    notReceived:
      'O Firexport ainda não recebeu esta lista de usuários. Clique no botão de atualizar acima da tabela e exporte novamente.',
  },

  rulesExport: {
    toFile: 'Exportar para firestore.rules',
    noRules: 'Nenhuma regra para exportar',
    unreadable: 'O Firexport não conseguiu ler todo o editor de regras. Recarregue a página e exporte novamente.',
  },

  indexesExport: {
    noIndexes: 'Nenhum índice para exportar',
    progressNote: 'O Firexport passa as páginas da tabela para você — nada é lido do seu banco de dados.',
    notReceived:
      'O Firexport ainda não recebeu os índices deste banco de dados. Recarregue a página e exporte novamente.',
    toIndexesJson: 'Exportar para firestore.indexes.json',
    notice: {
      badge: 'Não serve para firebase deploy',
      title: 'Este arquivo é a tabela do console',
      body: 'Ele lista os índices como o console os mostra, por isso não serve para firebase deploy. O Pro exporta firestore.indexes.json — o arquivo que a CLI do Firebase lê.',
      cta: 'Obter firestore.indexes.json',
    },
  },

  queryInsightsExport: {
    noQueries: 'Nenhuma consulta para exportar',
    progressNote: 'O Firexport passa as páginas da tabela para você — nada é lido do seu banco de dados.',
    notReceived:
      'O Firexport ainda não recebeu as estatísticas de consultas deste banco de dados. Recarregue a página e exporte novamente.',
  },

  authUserDetails: {
    open: 'Detalhes do usuário',
    ariaLabel: (identifier: string) => `Detalhes do usuário ${identifier}`,
    copy: 'Copiar este usuário como JSON',
    notReceived:
      'O Firexport ainda não tem o registro atual deste usuário. Clique no botão de atualizar acima da tabela.',
    displayName: 'Nome de exibição',
    email: 'E-mail',
    emailVerified: 'E-mail verificado',
    phoneNumber: 'Telefone',
    photoURL: 'URL da foto',
    providers: 'Provedores',
    creationTime: 'Criado',
    lastSignInTime: 'Último login',
    lastRefreshTime: 'Última atualização do token',
    tokensValidAfterTime: 'Tokens válidos desde',
    passwordUpdatedTime: 'Senha alterada',
    expirationTime: 'Expira',
    customClaims: 'Declarações personalizadas',
    multiFactor: 'Segundos fatores',
    yes: 'Sim',
    no: 'Não',
    none: 'Nenhum',
    factorPhone: 'SMS',
    factorTotp: 'App autenticador',
    factorEmail: 'E-mail',
  },

  authTable: {
    columns: 'Colunas',
    expand: 'Alargar tabela',
    collapse: 'Restaurar largura da tabela',
  },

  authClaims: {
    claim: 'Declaração',
    key: 'Chave',
    type: 'Tipo',
    value: 'Valor',
    addClaim: 'Adicionar declaração',
    addKey: 'Adicionar chave',
    addItem: 'Adicionar item',
    remove: 'Excluir',
    restore: 'Desfazer exclusão',
    empty: 'Este usuário não tem declarações personalizadas.',
    tokenNote:
      'O usuário recebe as novas declarações na próxima vez que o token de ID dele for atualizado — em até uma hora ou quando ele entrar de novo.',
    bytes: (bytes: number, limit: number) => `${n(bytes)} / ${n(limit)} bytes`,
    tooLarge: (bytes: number, limit: number) =>
      `As declarações personalizadas podem ter no máximo ${n(limit)} bytes. Estas têm ${n(bytes)} bytes.`,
    problems: {
      name_empty: 'Digite um nome',
      name_duplicate: 'Este nome já é usado aqui',
      name_reserved: 'O Firebase reserva este nome para os próprios campos do token',
      number: 'Digite um número como 2, -1 ou 0.5',
    },
  },

  authEditUser: {
    menuItem: 'Editar usuário',
    title: 'Editar usuário',
    allow: 'Permitir acesso e editar o usuário',
    user: 'Usuário',
    providersTitle: 'Provedores de login vinculados',
    fields: {
      password: 'Nova senha',
    },
    placeholders: {
      keepPassword: 'Deixe vazio para manter a atual',
      noPassword: 'Deixe vazio para continuar sem senha',
    },
    passwordNote:
      'O Firebase guarda só um hash da senha atual, então ela não é mostrada. Digite uma nova para substituí-la.',
    noPasswordNote: 'Este usuário não tem senha. Digite uma para que ele possa entrar com o e-mail e uma senha.',
    emailChangedNote: 'Um e-mail alterado é salvo como não verificado, a menos que “E-mail verificado” esteja marcado.',
    sessionNote:
      'Alterar o e-mail ou a senha, ou desativar a conta, desconecta este usuário em até uma hora, quando o token de ID atual dele expirar.',
    unlink: (provider: string) => `Desvincular ${provider}`,
    keepLinked: (provider: string) => `Manter ${provider} vinculado`,
    oneLinkNote: 'Para vincular outro provedor, salve este primeiro.',
    claimsNotObject:
      'As declarações personalizadas deste usuário não são um objeto JSON, então não podem ser editadas aqui. Elas ficam como estão.',
    problems: {
      email_required: 'Aqui o e-mail pode ser alterado, mas não removido',
      provider_linked: 'Este provedor já está vinculado: desvincule-o e salve primeiro',
    },
    conflicts: {
      email: 'Outro usuário já tem este e-mail. Nada foi salvo.',
      phone: 'Outro usuário já tem este número de telefone. Nada foi salvo.',
      provider: 'Outro usuário já está vinculado a esta conta do provedor. Nada foi salvo.',
    },
    missing: 'Este usuário não existe mais neste projeto. Nada foi alterado.',
    stale: 'Este usuário mudou depois que você abriu isto. Nada foi salvo.',
    readLatest: 'Ler os valores mais recentes',
    readAgain: 'Ler de novo',
    checkFailed: 'O Firexport não conseguiu conferir este usuário antes de salvar. Nada foi salvo.',
    failures: {
      consent: 'Você precisa permitir o acesso. Nada foi salvo.',
      permission: 'Esta conta do Google não pode alterar usuários neste projeto. Nada foi salvo.',
      unavailable: 'Salvar com uma conta do Google não está disponível nesta versão. Nada foi salvo.',
      uncertain:
        'O Firexport não conseguiu saber se o salvamento chegou ao Google. A lista de usuários foi recarregada: confira este usuário lá.',
      other: 'O Google recusou o salvamento. Nada foi salvo.',
    },
    readFailures: {
      consent: 'Você precisa permitir o acesso.',
      permission: 'Esta conta do Google não pode ler usuários neste projeto.',
      unavailable: 'Ler com uma conta do Google não está disponível nesta versão.',
      uncertain: 'O Firexport não conseguiu ler este usuário. Tente de novo.',
      other: 'O Google recusou a leitura deste usuário.',
    },
    accountUnknown:
      'O Firexport não conseguiu saber com qual conta você entrou no console. Atualize a página e tente de novo.',
    unavailable: 'Editar usuários exige uma conta do Google, que não está disponível nesta versão.',
    reading: 'Lendo este usuário…',
    saving: 'Salvando…',
    noChanges: 'Nenhuma alteração ainda',
    changed: 'Alterado',
    fixFirst: 'Corrija primeiro os campos marcados',
    doneToast: (who: string) => `${who} foi salvo.`,
  },

  authAddUser: {
    button: 'Adicionar usuário',
    moreActions: 'Outras formas de adicionar usuários',
    consoleDisabled:
      'O login com e-mail/senha está desativado, então o formulário Adicionar usuário do console não está disponível. Ative-o em Authentication > Método de login.',
    options: {
      basic: { title: 'Básico', hint: 'E-mail e senha — o formulário do console' },
      advanced: { title: 'Avançado', hint: 'UID, telefone, declarações personalizadas, provedores e mais' },
      bulk: { title: 'Vários de uma vez', hint: 'Importar um arquivo CSV ou JSON' },
    },
    title: 'Adicionar usuário — avançado',
    allow: 'Permitir acesso e adicionar o usuário',
    sections: {
      signIn: 'Login',
      profile: 'Perfil',
      providers: 'Provedores de login vinculados',
      claims: 'Declarações personalizadas',
    },
    fields: {
      uid: 'UID',
      email: 'E-mail',
      password: 'Senha',
      phoneNumber: 'Número de telefone',
      emailVerified: 'E-mail verificado',
      displayName: 'Nome de exibição',
      photoUrl: 'URL da foto',
      disabled: 'Desativar esta conta',
      providerId: 'ID do provedor',
      rawId: 'ID do usuário no provedor',
      providerEmail: 'E-mail (opcional)',
    },
    placeholders: {
      uid: 'Deixe vazio para gerar um',
      password: 'Pelo menos 6 caracteres',
    },
    showPassword: 'Mostrar senha',
    hidePassword: 'Ocultar senha',
    passwordNote:
      'Uma senha precisa de um e-mail. Se ficar vazia, o usuário é criado sem senha e pode entrar com um link por e-mail ou redefinindo a senha.',
    passwordProviderOff:
      'O login com e-mail/senha está desativado neste projeto: esta senha não funcionará para entrar até você ativá-lo em Método de login.',
    addProvider: 'Vincular um provedor',
    removeProvider: 'Remover',
    anonymousNote:
      'Sem e-mail, telefone nem provedor, este usuário é criado como anônimo. Dependendo das configurações do projeto, usuários anônimos podem ser excluídos após 30 dias.',
    problems: {
      uid_spaces: 'Remova os espaços do começo ou do fim',
      uid_too_long: 'Um UID pode ter no máximo 128 caracteres',
      email_invalid: 'Digite um e-mail como nome@exemplo.com',
      password_short: 'Use pelo menos 6 caracteres',
      password_long: 'Use no máximo 4.096 caracteres',
      password_needs_email: 'Uma senha precisa de um e-mail',
      phone_invalid: 'Digite o número com o código do país, como +5511912345678',
      photo_invalid: 'Digite um URL http ou https',
      provider_empty: 'Digite um ID de provedor como google.com',
      provider_invalid: 'Um ID de provedor não tem espaços',
      provider_reserved: 'O Firebase define este provedor: use os campos de e-mail, senha e telefone acima',
      provider_duplicate: 'Este provedor já está vinculado acima',
      raw_id_empty: 'Digite o ID desta pessoa no provedor',
    },
    conflicts: {
      uid: 'Outro usuário já tem este UID. Nada foi criado.',
      email: 'Outro usuário já tem este e-mail. Nada foi criado.',
      phone: 'Outro usuário já tem este número de telefone. Nada foi criado.',
      provider: 'Outro usuário já está vinculado a esta conta do provedor. Nada foi criado.',
    },
    rejected: 'O Google recusou este usuário. Nada foi criado.',
    failures: {
      consent: 'Você precisa permitir o acesso. Nada foi criado.',
      permission: 'Esta conta do Google não pode criar usuários neste projeto. Nada foi criado.',
      unavailable: 'Criar usuários com uma conta do Google não está disponível nesta versão. Nada foi criado.',
      uncertain:
        'O Firexport não conseguiu saber se o usuário foi criado. Confira a lista de usuários: ela foi recarregada.',
      other: 'O Google recusou a solicitação. Nada foi criado.',
    },
    accountUnknown:
      'O Firexport não conseguiu saber com qual conta você entrou no console. Atualize a página e tente de novo.',
    unavailable: 'Adicionar usuários no modo avançado exige uma conta do Google, que não está disponível nesta versão.',
    fixFirst: 'Corrija primeiro os campos marcados',
    creating: 'Criando…',
    create: 'Adicionar usuário',
    doneToast: (who: string) => `${who} foi adicionado.`,
  },

  notice: {
    groupLabel: 'Células que diferem do Firestore',
    badge: (cells: number) => (cells === 1 ? '1 célula difere' : `${n(cells)} células diferem`),
    dialogLabel: 'Valores que não correspondem ao Firestore',
    title: (cells: number) =>
      cells === 1
        ? '1 célula neste arquivo não corresponde ao Firestore'
        : `${n(cells)} células neste arquivo não correspondem ao Firestore`,
    what: ({ count, noun, others, predicate }: { count: number; noun: string; others: string; predicate: string }) =>
      `${n(count)} ${noun} em {column}${others} ${predicate}`,
    otherColumns: (others: number) => ` e ${n(others)} ${others === 1 ? 'outra coluna' : 'outras colunas'}`,
    noun: {
      timestamp: (one: boolean) => (one ? 'data' : 'datas'),
      reference: (one: boolean) => (one ? 'caminho de documento' : 'caminhos de documento'),
      geopoint: (one: boolean) => (one ? 'localização' : 'localizações'),
      string: (one: boolean) => (one ? 'valor de texto' : 'valores de texto'),
      array: (one: boolean) => (one ? 'matriz' : 'matrizes'),
      map: (one: boolean) => (one ? 'mapa' : 'mapas'),
      blank: (one: boolean) => (one ? 'célula' : 'células'),
      other: (one: boolean) => (one ? 'valor' : 'valores'),
    },
    // The predicate does not know the gender of the noun (only `one`). So the pairs with mixed genders (datas,
    // localizações, matrizes, mapas) use a verb without gender agreement (ficar), and only the predicates with a single
    // partner (caminho(s) → masculine, célula(s) → feminine) use an agreeing participle. `flattened` is a constant and
    // does not know the number either, so it is a noun phrase.
    predicate: {
      savedAsDisplayText: (one: boolean) => `${one ? 'ficou' : 'ficaram'} como texto de exibição`,
      shortened: (one: boolean) => (one ? 'foi encurtado' : 'foram encurtados'),
      flattened: 'com perda de quebras de linha, tabulações ou espaços repetidos',
      savedEmpty: (one: boolean) => (one ? 'foi salva vazia' : 'foram salvas vazias'),
      doesNotMatch: (one: boolean) => (one ? 'não corresponde' : 'não correspondem'),
    },
    yourFile: 'Seu arquivo',
    firestore: 'Firestore',
    empty: '(vazio)',
    moreKinds: (hidden: number) =>
      `+ ${n(hidden)} ${hidden === 1 ? 'outro tipo de diferença' : 'outros tipos de diferença'}`,
    pitch: 'O Pro exporta os valores armazenados no Firestore.',
    hide: 'Ocultar até a próxima exportação',
    cta: 'Obter valores originais',
    missingFields: {
      badge: (count: number) => (count === 1 ? 'Falta 1 campo' : `Faltam ${n(count)} campos`),
      title: (count: number) =>
        count === 1 ? 'Falta 1 campo neste arquivo' : `Faltam ${n(count)} campos neste arquivo`,
      what: (count: number) =>
        count === 1
          ? 'A tabela do console não mostrou este campo, então ele não foi exportado:'
          : 'A tabela do console não mostrou estes campos, então eles não foram exportados:',
      more: (count: number) => `+ ${n(count)} a mais`,
      pitch: 'O Pro exporta todos os campos, com os valores armazenados no Firestore.',
      cta: 'Obter todos os campos',
    },
  },

  exportOptions: {
    flattenCsv: {
      label: 'Nivelar mapas e matrizes',
      tag: 'Nivelar',
      description: (limit: number) =>
        'Somente CSV. Um mapa vira colunas como address.city, uma matriz vira tags.0, tags.1, … ' +
        `Um campo que precisaria de mais de ${n(limit)} colunas fica como JSON em uma única célula.`,
    },
    jsonLayout: {
      label: 'Formato do JSON',
      description:
        'O que "Exportar para JSON" salva. Um mapa usa o ID de cada documento como chave. JSON Lines coloca um documento por linha, para ferramentas que leem linha por linha (BigQuery, DuckDB, jq).',
      array: 'Matriz JSON (.json)',
      map: 'Mapa JSON (.json)',
      lines: 'JSON Lines (.jsonl)',
      yaml: 'YAML (.yaml)',
      tag: { map: 'Mapa', lines: 'JSONL', yaml: 'YAML' },
    },
    csvDelimiter: {
      label: 'Separador do CSV',
      description:
        'Escolha ponto e vírgula se o Excel abrir cada linha numa só coluna: é o esperado onde os decimais usam ' +
        'vírgula (boa parte da Europa e da América Latina).',
      comma: 'Vírgula (,)',
      semicolon: 'Ponto e vírgula (;)',
      tag: { semicolon: ';' },
    },
    documentPath: {
      label: 'Incluir caminho do documento',
      tag: 'Caminho',
      description:
        'Adiciona uma coluna "Document Path" (ex.: users/u1/orders/o9) logo depois de Document ID, em CSV e JSON.',
    },
    documentTimes: {
      label: 'Incluir horários de criação e atualização',
      tag: 'Horários',
      description:
        'Adiciona as colunas "Create Time" e "Update Time" depois de Document ID — quando o Firestore criou cada documento e quando ' +
        'o alterou pela última vez, o que o console não mostra. Usam o formato de timestamp da seção Valores. ' +
        'Bancos de dados compatíveis com MongoDB não têm esses valores.',
    },
    sections: { file: 'Arquivo', columns: 'Colunas', values: 'Valores', display: 'Tela' },
    reset: 'Redefinir',
    resetHint: 'Volta todas as configurações ao padrão. Nada muda até você salvar.',
    valueFormats: {
      description:
        'Como timestamps e referências são gravados em CSV e em todos os formatos JSON. ' +
        'Bancos de dados compatíveis com MongoDB são exportados como estão. ' +
        'Exportações de usuários do Auth usam o formato de timestamp. Não valem para o JSON que mantém os tipos do Firestore (seção Arquivo).',
      tag: 'Formatos',
      timestampFormat: {
        label: 'Timestamps',
        iso: 'ISO 8601, UTC',
        spreadsheet: 'Planilha, horário local',
        unixMillis: 'Unix em milissegundos',
      },
      referenceFormat: {
        label: 'Referências',
        name: 'Nome completo (projects/…)',
        path: 'Caminho do documento (users/u1)',
      },
    },
    jsonTypes: {
      label: 'Manter os tipos do Firestore no JSON',
      tag: 'Tipos',
      description:
        'Salva cada documento como a API REST do Firestore o retorna ({"integerValue": "1"}), então cada tipo fica distinto. Os formatos de timestamp e referência da seção Valores passam a valer só para CSV.',
    },
  },

  displayOptions: {
    popupTheme: { label: 'Tema do pop-up', device: 'Dispositivo', light: 'Claro', dark: 'Escuro' },
    hideLogo: 'Ocultar o logotipo do Firexport no console',
  },

  geminiOptions: {
    title: 'Gemini',
    autoSend: 'Enviar perguntas automaticamente',
  },

  cutValueOptions: {
    title: 'Valores cortados',
    originals: { label: 'Carregar originais', ask: 'Perguntar a cada vez', always: 'Sempre', never: 'Nunca' },
  },

  cutValues: {
    title: (count: number) => (count === 1 ? '1 valor cortado' : `${n(count)} valores cortados`),
    intro: 'O editor de consultas do console não envia valores longos por inteiro.',
    ready: (documents: number) =>
      `O Firexport lê só ${documents === 1 ? 'o documento' : `os ${n(documents)} documentos`} com valores cortados, usando seu acesso do Google, e preenche os originais.`,
    permission: (documents: number) =>
      `Preencher os originais exige acesso do Google. Ele é usado só para ler ${documents === 1 ? 'o documento' : `os ${n(documents)} documentos`} com valores cortados.`,
    allow: 'Permitir acesso e exportar com originais',
    accountUnknown:
      'O Firexport não conseguiu saber com qual conta você entrou no console. Atualize a página e tente de novo.',
    unavailable: 'Carregar os originais exige uma conta do Google, que não está disponível nesta versão.',
    withOriginals: 'Exportar com originais',
    asIs: 'Exportar como está',
    dontShowAgain: 'Não mostrar de novo',
  },

  settingsDialog: {
    title: 'Configurações',
    saveError: 'Não foi possível salvar suas configurações. Tente novamente.',
  },

  googleProject: {
    limit: (projectId: string) => `O plano gratuito só funciona no projeto ativo (${projectId}).`,
    activateAll: 'Ativar todos os projetos',
    claimLimit: 'O plano gratuito permite ativar só um projeto.',
    claimTitle: 'Ativar projeto',
    claimConfirm: (projectId: string) => `Ativar este projeto (${projectId})?`,
    activate: 'Ativar',
    activateProject: (projectId: string) => `Ativar este projeto (${projectId})`,
    activating: 'Ativando…',
    switchWarning: 'Mudar o projeto ativo exclui suas configurações.',
    switchTo: (projectId: string) => `Ativar ${projectId}`,
    listPermissionNeeded: 'Permita o acesso à lista de projetos para mudar o projeto ativo.',
    activeLabel: 'Projeto ativo',
    none: 'Nenhum',
    allProjects: 'Todos os projetos',
    activateFailed: 'Não foi possível ativar. Tente novamente.',
    listFailed: 'Não foi possível carregar a lista de projetos.',
  },

  upgrade: {
    pricingTitle: 'Preços da licença do Firexport',
    term: {
      pass: 'Passe de 3 dias',
      pass_5: '5 passes',
      lifetime: 'Vitalícia',
    },
    basicName: 'Free',
    currentPlan: 'Plano atual',
    importFeature: 'Importação no Firestore e Auth (CSV/JSON)',
    googleFeature: 'Histórico, IDs e usuários',
    basicFeatures: [
      '1 projeto ativo',
      'Exportação de Firestore e Auth (CSV e JSON)',
      'Exportação das regras para firestore.rules',
      'Exportação dos índices para firestore.indexes.json',
      'Acesso a um documento pelo ID',
      'Cópia de um documento como JSON',
      'Consultas rápidas',
      'Criador de consultas para Enterprise',
      'Detalhes dos usuários do Auth',
      'Uso do console do Firestore',
      'Design alinhado ao console',
    ],
    advancedName: 'Pro',
    viaLicense: 'Upgrade via licença',
    advancedFeatures: ['Tudo do Free', 'Todos os projetos'],
    refundPolicy: 'Reembolso em até 7 dias',
    activateUpTo: 'Ative em até {limit} conta(s) vinculada(s) ao navegador em vários dispositivos',
    audience: { personal: 'Pessoal', team: 'Equipe' },
    team: {
      perMember: 'por membro / mês',
      comingSoon: 'Em breve',
      features: ['Tudo do Pro, para cada membro', 'Gestão das licenças da equipe', 'Cobrança mensal, por membro'],
    },
    licenseInfo: 'Você receberá a chave de licença por e-mail após a compra.',
    licenseKey: 'Chave de licença',
    pasteKey: 'Cole uma chave de licença',
    getLicense: 'Obter uma licença',
    later: 'Deixar para depois',
    activate: 'Ativar',
    invalidKey: 'Chave de licença inválida',
    activated:
      '🎉 Sua licença foi ativada com sucesso. Aproveite os recursos aprimorados e uma experiência de exportação sem ' +
      'complicações!',
    unknownError: 'Ocorreu um erro desconhecido. Tente novamente mais tarde',
  },

  orders: {
    manage: 'Gerenciar no Lemon Squeezy',
    findKey: 'Encontre a chave no Lemon Squeezy',
    hint: 'Entre com o e-mail da compra para ver sua chave de licença, seus recibos e suas ativações.',
  },

  pass: {
    confirm: (number: number, total: number) =>
      `Começar agora o passe ${n(number)} de ${n(total)}? Ele dura 72 horas neste perfil do navegador.`,
    confirmUntil: (number: number, total: number, ends: string) =>
      `Começar agora o passe ${n(number)} de ${n(total)}? Ele vale neste perfil do navegador até ${ends}.`,
    start: 'Começar passe',
    running: (ends: string) => `Este passe já está em uso neste perfil do navegador até ${ends}.`,
    usedUp: (total: number) => `Todos os ${n(total)} passes foram usados`,
    removeKey: 'Remover esta chave',
    label: 'Passe',
    ofEnds: (number: number, total: number, ends: string) => `${n(number)} de ${n(total)} · termina em ${ends}`,
    useBy: 'Usar até',
    ended: (number: number, total: number) => `Passe ${n(number)} de ${n(total)} encerrado`,
    startNext: (left: number) => `Começar o próximo (${left === 1 ? 'resta' : 'restam'} ${n(left)})`,
    noDeactivate: 'Passes não podem ser desativados: um passe é usado ao começar.',
    switchWarning: 'Trocar de chave encerra este passe aqui. Voltar a esta chave começa um novo passe.',
  },

  panelDoc: {
    copy: 'Copiar este documento como JSON',
    copied: 'Copiado pelo Firexport',
    copiedBy: 'Copiado por',
    copiedPlain: 'Copiado',
    readError: 'Não foi possível ler este documento — atualize a página e tente novamente',
    copyFailed: 'falha ao copiar',
  },

  docEdit: {
    button: 'Editar todos os campos deste documento',
    title: 'Editar documento',
    notCached: 'O Firexport ainda não recebeu este documento. Atualize a página e abra de novo.',
    field: 'Campo',
    type: 'Tipo',
    string: 'String',
    value: 'Valor',
    date: 'Data',
    time: 'Hora',
    latitude: 'Latitude',
    longitude: 'Longitude',
    true: 'verdadeiro',
    false: 'falso',
    referencePlaceholder: 'coleção/documento',
    addField: 'Adicionar campo',
    remove: 'Excluir campo',
    restore: 'Desfazer exclusão',
    bytes: 'O console não edita bytes. Este campo só pode ser excluído.',
    kindLocked: 'O console não muda o tipo de um campo map, array ou bytes. Exclua e adicione um campo novo.',
    problems: {
      name_empty: 'Digite um nome de campo',
      name_reserved: 'Nomes que começam e terminam com __ são reservados',
      name_duplicate: 'Este nome já está em uso aqui',
      name_too_long: 'Nomes de campo têm no máximo 1.500 bytes',
      int64: 'Digite um número inteiro entre -2^63 e 2^63-1',
      double: 'Digite um número',
      latitude: 'Digite uma latitude entre -90 e 90',
      longitude: 'Digite uma longitude entre -180 e 180',
      timestamp: 'Digite uma data e uma hora',
      reference: 'Digite um caminho de documento como coleção/documento',
    },
    noChanges: 'Nenhuma alteração ainda',
    changes: (count: number): string =>
      count === 1 ? '1 alteração · 1 gravação' : `${n(count)} alterações · ${n(count)} gravações separadas`,
    save: 'Salvar',
    saving: (done: number, total: number) => `Salvando ${n(done)} de ${n(total)}…`,
    closeWhileRunning: 'Aguarde o fim do salvamento',
    stale: 'Este documento mudou enquanto você editava. Nada foi salvo.',
    restart: 'Recomeçar com os valores atuais',
    resume: (count: number): string =>
      count === 1 ? 'Continuar com a alteração restante' : `Continuar com as ${n(count)} alterações restantes`,
    failed: (done: number, total: number): string =>
      done === 0
        ? `Parou antes de salvar qualquer uma das ${n(total)} alterações. Nada foi salvo.`
        : `Parou depois de ${n(done)} de ${n(total)} alterações. As alterações anteriores foram salvas.`,
    failedAt: (path: string) => `Parou em: ${path}`,
    failure: {
      rejected: 'O console recusou esta alteração:',
      timeout: 'O console não confirmou esta alteração a tempo. Confira o documento antes de tentar de novo.',
      noPanel: 'O documento não está mais na tela.',
      formOpen: 'Há um editor de campos aberto no console. Feche e salve de novo.',
      other: 'O Firexport não conseguiu usar o editor de campos do console para esta alteração.',
    },
    changesAtOnce: (count: number): string =>
      count === 1 ? '1 alteração · 1 gravação' : `${n(count)} alterações · 1 gravação`,
    google: {
      allow: 'Permitir acesso e salvar em 1 gravação',
      allowAccess: 'Permitir acesso',
      connecting: 'Abrindo o Google…',
      failures: {
        consent: 'Você precisa permitir o acesso. Nada foi salvo.',
        permission: 'Esta conta do Google não pode gravar neste documento. Nada foi salvo.',
        unavailable: 'Salvar com uma conta do Google não está disponível nesta versão. Nada foi salvo.',
        uncertain:
          'O Firexport não conseguiu saber se o salvamento chegou ao Google. Confira o documento e recomece com os valores atuais.',
        other: 'O Google recusou o salvamento. Nada foi salvo.',
      },
    },
  },

  docRename: {
    menuItem: 'Alterar ID do documento',
    title: 'Alterar ID do documento',
    allow: 'Permitir acesso e alterar o ID do documento',
    newId: 'Novo ID do documento',
    problems: {
      empty: 'Digite um ID de documento',
      slash: 'Um ID de documento não pode conter /',
      dots: 'Um ID de documento não pode ser . nem ..',
      reserved: 'IDs que começam e terminam com __ são reservados',
      too_long: 'IDs de documento têm no máximo 1.500 bytes',
    },
    change: 'Alterar ID',
    scanning: (count: number): string =>
      `Lendo este documento e as subcoleções… ${count === 1 ? '1 documento' : `${n(count)} documentos`}`,
    renaming: 'Alterando ID…',
    moveSummary: (documents: number, collections: number): string =>
      `Isto move ${n(documents)} documentos: este e tudo o que está ${collections === 1 ? 'na subcoleção dele' : `nas ${n(collections)} subcoleções dele`}.`,
    cost: (writes: number, reads: number): string =>
      `${n(writes)} gravações · ${reads === 1 ? '1 leitura' : `${n(reads)} leituras`} para verificar`,
    confirm: 'Mover',
    stops: {
      missing: 'Este documento não existe: foi excluído ou só restam as subcoleções. Nada foi alterado.',
      tooMany: (limit: number) =>
        `Mais de ${n(limit)} documentos seriam movidos. O Firexport move no máximo ${n(limit)} em uma gravação, então nada foi alterado.`,
      tooLarge: 'Os documentos a mover passam do que cabe em uma gravação (10 MiB), então nada foi alterado.',
      exists: 'Já existe um documento no novo ID (ou abaixo dele). Nada foi alterado.',
      stale: 'Os documentos mudaram depois que o Firexport os leu. Nada foi alterado. Tente de novo.',
    },
    scanFailed: 'O Firexport não conseguiu ler este documento e as subcoleções. Nada foi alterado.',
    failures: {
      consent: 'Você precisa permitir o acesso. Nada foi alterado.',
      permission: 'Esta conta do Google não pode mover este documento. Nada foi alterado.',
      unavailable: 'Gravar com uma conta do Google não está disponível nesta versão. Nada foi alterado.',
      uncertain:
        'O Firexport não conseguiu saber se a alteração chegou ao Google. Confira o console antes de tentar de novo.',
      other: 'O Google recusou a alteração. Nada foi alterado.',
    },
    accountUnknown:
      'O Firexport não conseguiu saber com qual conta você entrou no console. Atualize a página e tente de novo.',
    unavailable: 'Alterar o ID de um documento exige uma conta do Google, que não está disponível nesta versão.',
  },

  collectionRename: {
    menuItem: 'Alterar ID da coleção',
    title: 'Alterar ID da coleção',
    allow: 'Permitir acesso e alterar o ID da coleção',
    newId: 'Novo ID da coleção',
    problems: {
      empty: 'Digite um ID de coleção',
      slash: 'Um ID de coleção não pode conter /',
      dots: 'Um ID de coleção não pode ser . nem ..',
      reserved: 'IDs que começam e terminam com __ são reservados',
      too_long: 'IDs de coleção têm no máximo 1.500 bytes',
    },
    change: 'Alterar ID',
    scanning: (count: number): string =>
      `Lendo esta coleção… ${count === 1 ? '1 documento' : `${n(count)} documentos`}`,
    renaming: 'Alterando ID…',
    moveSummary: (documents: number, collections: number): string =>
      collections === 0
        ? `Isto move ${n(documents)} documentos.`
        : `Isto move ${n(documents)} documentos, incluindo os de ${collections === 1 ? '1 subcoleção' : `${n(collections)} subcoleções`}.`,
    cost: (writes: number, reads: number): string =>
      `${n(writes)} gravações · ${reads === 1 ? '1 leitura' : `${n(reads)} leituras`} para verificar`,
    confirm: 'Mover',
    batched: (limit: number): string =>
      `Há mais de ${n(limit)} documentos, então eles serão movidos em partes. Se parar no meio, alguns documentos ficam no ID antigo.`,
    confirmBatched: 'Mover em partes',
    moving: (count: number): string => `${count === 1 ? '1 documento movido' : `${n(count)} documentos movidos`}…`,
    stop: 'Parar',
    stopping: 'Parando…',
    halted: (count: number): string =>
      `Parou depois de mover ${count === 1 ? '1 documento' : `${n(count)} documentos`}.`,
    resume: 'Continuar movendo',
    merge: 'Mesclar',
    stops: {
      missing: 'Esta coleção não tem documentos. Nada foi alterado.',
      exists: 'A coleção do novo ID já tem documentos. Nada foi alterado.',
      stale: 'Os documentos mudaram depois que o Firexport os leu. Nada foi alterado. Tente de novo.',
    },
    halts: {
      exists: 'Já existe um documento com o mesmo ID no novo ID.',
      stale: 'Os documentos continuaram mudando depois que o Firexport os leu.',
      scan: 'O Firexport não conseguiu ler o resto da coleção.',
      consent: 'Você precisa permitir o acesso.',
      permission: 'Esta conta do Google não pode mover esta coleção.',
      unavailable: 'Gravar com uma conta do Google não está disponível nesta versão.',
      uncertain: 'O Firexport não conseguiu saber se a última gravação chegou ao Google.',
      other: 'O Google recusou a alteração.',
    },
    scanFailed: 'O Firexport não conseguiu ler esta coleção. Nada foi alterado.',
    failures: {
      consent: 'Você precisa permitir o acesso. Nada foi alterado.',
      permission: 'Esta conta do Google não pode mover esta coleção. Nada foi alterado.',
      unavailable: 'Gravar com uma conta do Google não está disponível nesta versão. Nada foi alterado.',
      uncertain:
        'O Firexport não conseguiu saber se a alteração chegou ao Google. Confira o console antes de tentar de novo.',
      other: 'O Google recusou a alteração. Nada foi alterado.',
    },
    accountUnknown:
      'O Firexport não conseguiu saber com qual conta você entrou no console. Atualize a página e tente de novo.',
    unavailable: 'Alterar o ID de uma coleção exige uma conta do Google, que não está disponível nesta versão.',
  },

  docHistory: {
    button: 'Histórico do documento: ver e restaurar versões anteriores',
    title: 'Histórico do documento',
    allow: 'Permitir acesso e ver o histórico do documento',
    accountUnknown:
      'O Firexport não conseguiu saber com qual conta você entrou no console. Atualize a página e tente de novo.',
    unavailable: 'O histórico do documento exige uma conta do Google, que não está disponível nesta versão.',
    olderLocked: 'Há versões mais antigas.',
    unlockOlder: 'Ver com o Pro',
    pitr: {
      enabled: 'Você pode restaurar dos últimos 7 dias.',
      disabled: 'Você só pode restaurar da última hora.',
    },
    enablePitr: 'Ativar 7 dias',
    loading: 'Lendo versões…',
    searching: 'Procurando a última versão antes da exclusão…',
    now: 'Agora',
    deletedNow: 'Não existe agora',
    perMinute: 'por minuto',
    perMinuteNote:
      'Para o que tem mais de uma hora, o Firestore guarda uma versão por minuto: a última gravação daquele minuto.',
    created: (time: string) => `Criado em ${time}`,
    noOlder: 'Não há versões mais antigas guardadas.',
    loadMore: 'Carregar versões anteriores',
    jumpLabel: 'Ir para um horário',
    jump: 'Ir',
    jumped: (time: string) => `Versões de ${time} e anteriores`,
    jumpMissing: 'O documento não existia nesse horário.',
    jumpOutOfRange: 'Esse horário está fora do histórico guardado.',
    deletedBetween: (from: string, to: string) => `Excluído entre ${from} e ${to}.`,
    deletedNotFound:
      'O Firexport não encontrou este documento no histórico guardado. Se você sabe mais ou menos quando ele existia, vá para esse horário.',
    pickVersion: 'Escolha uma versão para comparar com o documento atual.',
    sameAsNow: 'Igual a agora.',
    changeKinds: {
      added: 'Volta',
      removed: 'Sai',
      changed: 'Muda',
    },
    changes: (count: number): string =>
      count === 1 ? `Restaurar esta versão muda 1 campo` : `Restaurar esta versão muda ${n(count)} campos`,
    showJson: 'Esta versão em JSON',
    restoreDocument: 'Restaurar esta versão',
    recreate: 'Recriar a partir desta versão',
    restoreFields: (count: number): string => (count === 1 ? `Restaurar 1 campo` : `Restaurar ${n(count)} campos`),
    confirmDocument: (time: string) =>
      `Substituir o documento inteiro pela versão de ${time}? Os campos que essa versão não tinha são removidos.`,
    confirmFields: (count: number, time: string): string =>
      count === 1
        ? `Restaurar 1 campo para a versão de ${time}? Os outros campos continuam como estão.`
        : `Restaurar ${n(count)} campos para a versão de ${time}? Os outros campos continuam como estão.`,
    confirmRecreate: (time: string) => `Recriar este documento a partir da versão de ${time}?`,
    keeps: 'As subcoleções não são alteradas. Restaurar cria uma nova versão, então você pode desfazer pelo histórico.',
    confirm: 'Restaurar',
    restoring: 'Restaurando…',
    restored: 'Restaurado. O console se atualiza sozinho.',
    reads: (count: number): string => (count === 1 ? `1 leitura` : `${n(count)} leituras`),
    stale: 'O documento mudou depois que o Firexport o leu. Nada foi restaurado. Recarregue o histórico.',
    reload: 'Recarregar histórico',
    failures: {
      consent: 'Você precisa permitir o acesso. Nada foi restaurado.',
      permission: 'Esta conta do Google não pode gravar neste documento. Nada foi restaurado.',
      unavailable: 'Gravar com uma conta do Google não está disponível nesta versão. Nada foi restaurado.',
      uncertain:
        'O Firexport não conseguiu saber se a restauração chegou ao Google. Confira o documento antes de tentar de novo.',
      other: 'O Google recusou a restauração. Nada foi restaurado.',
    },
    readFailures: {
      consent: 'Você precisa permitir o acesso.',
      permission: 'Esta conta do Google não pode ler o histórico deste documento.',
      unavailable: 'Ler com uma conta do Google não está disponível nesta versão.',
      uncertain: 'O Firexport não conseguiu ler o histórico deste documento.',
      other: 'O Firexport não conseguiu ler o histórico deste documento.',
    },
  },

  panelGoTo: {
    button: (collectionId: string) => `Ir para um documento em ${collectionId} pelo ID`,
    title: 'Ir para o documento',
    placeholder: 'Cole ou digite um ID de documento',
    enterHint: 'Pressione Enter para ir para esse ID, esteja ele listado abaixo ou não.',
    loaded: 'Carregados nesta coleção',
    loadedCount: (count: string) => `Carregados nesta coleção (${count})`,
    loadedOf: (shown: number, count: string) => `Carregados nesta coleção (${n(shown)} de ${count})`,
    noMatch: 'Nenhum item carregado corresponde — Enter ainda leva até lá.',
    openToPreview: 'Abra esta coleção para ver uma prévia dos IDs dela.',
  },

  panelListFields: {
    button: (collectionId: string) => `Mostrar valores de campos na lista de ${collectionId}`,
    title: 'Campos na lista',
    count: (selected: number, max: number) => `${n(selected)}/${n(max)}`,
    placeholder: 'Encontrar um campo',
    noFields: 'Nenhum campo carregado',
    noMatch: 'Nenhum campo corresponde',
  },

  quickQuery: {
    title: 'Consultas rápidas',
    newTitle: 'Nova consulta rápida',
    editTitle: 'Editar consulta rápida',
    edit: 'Editar',
    editNamed: (name: string) => `Editar ${name}`,
    collection: 'Coleção',
    run: 'Executar',
    value: 'Valor',
    listPlaceholder: 'a, b, c',
    badValue: 'Esse valor não corresponde ao tipo deste filtro.',
    freeUsed: (used: number, limit: number) => `${n(used)} de ${n(limit)} grátis`,
    failed: {
      blocked: 'Esta consulta rápida não pode ser executada aqui.',
      panel: 'Não foi possível preencher o filtro do console. Tente de novo ou configure-o manualmente.',
      noScope: 'Primeiro execute o criador de consultas em uma coleção.',
      noCollection: 'Digite a coleção em que ela será executada.',
      editorWrite: 'Não foi possível escrever no editor de consultas.',
      runButton: 'A consulta está no editor, mas o botão Executar do console não foi encontrado. Execute-a por lá.',
      runDisabled:
        'A consulta está no editor, mas o botão Executar do console está desativado. Execute-a por lá quando ele voltar a funcionar.',
    },
    block: {
      panel_no_field: 'O filtro do painel precisa de um campo para filtrar ou ordenar.',
      panel_many: 'O filtro do painel aceita um campo, com uma condição ou uma ordenação.',
      panel_null: 'O filtro do painel não compara com null.',
      panel_sort: 'O filtro do painel não ordena com esta condição.',
      panel_values: 'O filtro do painel aceita até 10 valores.',
      panel_document_id: 'O filtro do painel não filtra por ID do documento.',
      builder_values:
        'O criador de consultas aceita até 10 valores not-in e até 30 combinações de valores in e array-contains-any.',
      builder_combo:
        'O criador de consultas aceita só um filtro not-in ou !=, e not-in não pode ser combinado com in, array-contains-any ou !=.',
      mongo_array: 'Não no modo de compatibilidade com MongoDB (sem array-contains).',
      mongo_dollar: 'Não no modo de compatibilidade com MongoDB (nomes de campo não podem começar com $).',
    },
    worksIn: 'Funciona em',
    surfaces: {
      panel: 'Filtro da visualização em painel',
      builder: 'Criador de consultas',
      editor: 'Editor de consultas',
    },
    name: 'Nome',
    namePlaceholder: 'Mais recentes primeiro',
    askGemini: 'Perguntar ao Gemini',
    geminiPrompt: (query: string) =>
      `Dê um nome ao botão desta consulta rápida do Firestore. Quem vir o botão deve saber na hora o que ele mostra, então use palavras simples, como as que uma pessoa escolheria: de 1 a 3 palavras. Não copie nomes de campos, operadores nem palavras como crescente, decrescente, ordenar ou filtro; diga de forma natural o que a condição significa. O botão só aparece nessa coleção, então o nome dela não é necessário. Por exemplo: updatedAt decrescente → Editados há pouco, createdAt decrescente com limite 10 → Últimos 10, qty < 5 → Pouco estoque, deletedAt != null → Excluídos, status == "paid" → Pagos, um e-mail digitado a cada execução → Buscar por e-mail. Responda só com o nome.\n\n${query}`,
    geminiWaiting: 'Aguardando o Gemini…',
    geminiSetup: 'Configure o Gemini no Firebase',
    geminiNoPermission: 'Sem permissão para usar o Gemini neste projeto',
    geminiFailed: 'Não foi possível abrir o Gemini',
    nameFailed: 'Não foi possível dar nome',
    nameByAi: 'Nome dado pelo Gemini',
    geminiAutoSendOffer: 'Enviar as perguntas automaticamente?',
    geminiAutoSendYes: 'Sim',
    geminiAutoSendNo: 'Não',
    geminiAutoSendWhere: 'Você pode ativar isso no pop-up do Firexport, em Configurações › Gemini',
    questionPlaceholder: 'O que você está procurando?',
    questionSend: 'Perguntar ao Gemini',
    questionStop: 'Parar',
    questionFailed: 'Não foi possível transformar em uma consulta',
    saveCurrent: 'Salvar filtro atual',
    questionPrompt: {
      intro: 'Transforme o pedido abaixo em uma única consulta do Firestore.',
      collection: (id: string) => `Coleção: ${id}`,
      fields: (list: string) => `Campos vistos nesta coleção: ${list}`,
      shape: 'Responda com um objeto JSON em um bloco de código, neste formato:',
      ops: 'op é um de ==, !=, <, <=, >, >=, in, not-in, array-contains, array-contains-any. Em in, not-in e array-contains-any, value é uma lista.',
      values: 'Um valor só pode ser uma string, um número, true, false ou null — datas e horas não podem ser usadas.',
      documentId: (field: string) => `O ID do documento é o campo ${field}.`,
      omit: 'Deixe de fora filters, sorts ou limit que não forem necessários. Todos os filters são unidos com AND.',
      panel:
        'Use só um campo: um filtro nele ou uma ordenação por ele. Um filtro com ==, !=, in, not-in, array-contains ou array-contains-any não pode ser ordenado. null e o ID do documento não podem ser usados.',
      mongo: 'array-contains e array-contains-any não podem ser usados, e um nome de campo não pode começar com $.',
      decline: 'Se o pedido não puder ser escrito assim, responda em uma frase o porquê, em vez do JSON.',
      request: (text: string) => `Pedido: ${text}`,
    },
    filters: 'Filtros',
    field: 'Campo',
    operator: 'Operador',
    type: 'Tipo',
    askedValue: 'Pedido ao executar',
    ask: 'Pedir',
    askHint: 'Deixe o valor vazio e digite-o sempre que executar esta consulta rápida',
    addFilter: 'Adicionar filtro',
    removeFilter: 'Remover filtro',
    sorts: 'Ordenação',
    direction: 'Direção',
    asc: 'Crescente',
    desc: 'Decrescente',
    addSort: 'Adicionar ordenação',
    removeSort: 'Remover ordenação',
    limit: 'Limite',
    limitPlaceholder: (count: number) => `Padrão: ${n(count)}`,
    emptyDraft: 'Adicione um filtro, uma ordenação ou um limite.',
    fixMarked: 'Preencha os campos marcados.',
    saveError: 'Não foi possível salvar. Tente de novo.',
    goneError: 'Esta consulta rápida foi excluída em outra guia, por isso não foi salva.',
    freeFull: (limit: number) =>
      limit === 1
        ? 'Sua consulta rápida grátis já está em uso.'
        : `As ${n(limit)} consultas rápidas grátis já estão em uso.`,
    elsewhere: (list: string, more: number) => `Em outros lugares: ${list}${more > 0 ? ` e mais ${n(more)}` : ''}.`,
    listJoiner: ', ',
    elsewhereTitle: 'Em outras coleções, projetos e bancos de dados',
    runsNowhere:
      'Ela não pode ser executada em nenhum lugar deste banco de dados, por isso não pode ser salva. Corrija o que “Funciona em” indica.',
    remove: 'Excluir',
    removeConfirm: 'Excluir?',
  },

  readMeterTab: {
    label:
      'Uso do console — leituras, gravações e exclusões do Firestore feitas por este console (abre em uma nova guia)',
    text: 'Uso do console',
  },

  queryExplain: {
    title: 'Resumo da explicação da consulta',
    returned: 'Retornados',
    reads: 'Leituras cobradas',
    serverTime: 'Tempo do servidor',
    milliseconds: (ms: number) =>
      `${ms < 1 ? ms.toLocaleString(INTL, { maximumFractionDigits: 1 }) : n(Math.round(ms))} ms`,
    readsEquals: (reads: number) => `${n(reads)} ${reads === 1 ? 'leitura' : 'leituras'} =`,
    documents: (count: number) => `${n(count)} ${count === 1 ? 'documento' : 'documentos'}`,
    indexEntries: (entries: number, reads: number) =>
      `${n(entries)} ${entries === 1 ? 'entrada' : 'entradas'} de índice (${n(reads)} ${reads === 1 ? 'leitura' : 'leituras'}, 1 a cada ${n(1000)})`,
    minimumCharge: (count: number) => `cobrança mínima ${n(count)}`,
    billingDetails: 'Detalhes de cobrança',
    billingItem: (key: string, value: number) => `${key} ${n(value)}`,
    indexEntriesScanned: 'Entradas de índice verificadas',
    documentsScanned: 'Documentos verificados',
    perResult: (ratio: number) =>
      `${ratio.toLocaleString(INTL, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} entradas de índice verificadas por resultado`,
    indexesUsed: 'Índices usados',
    collectionId: 'ID da coleção',
    indexedFields: 'Campos indexados',
    queryScope: 'Escopo da consulta',
    indexKind: 'Tipo',
    kindAutomatic: 'Automático',
    kindComposite: 'Composto',
    helpAbout: (topic: string) => `Saiba mais sobre ${topic}`,
    helpFields:
      'Cada campo é ordenado ↑ em ordem crescente ou ↓ decrescente. O ID do documento (__name__) é adicionado automaticamente ao fim do índice para que cada entrada seja única.',
    helpScope:
      'Um índice com escopo de coleção atende consultas em uma coleção. Um índice com escopo de grupo de coleções atende consultas em todas as coleções com o mesmo ID.',
    helpAutomatic:
      'O Firestore cria automaticamente um índice de campo único para cada campo. Eles não têm ID de índice e são gerenciados nas configurações de indexação automática da guia Índices do console.',
    documentId: 'ID do documento',
    ascending: 'crescente',
    descending: 'decrescente',
    scopeCollection: 'Coleção',
    scopeCollectionGroup: 'Grupo de coleções',
    scopeIncludesAncestors: 'Inclui ancestrais',
    usedTogether: (count: number) => `${n(count)} índices foram usados juntos`,
  },

  pipelineExplain: {
    readUnits: 'Unidades de leitura',
    latency: 'Latência',
    dataRead: 'Dados lidos',
    rowsScanned: 'Linhas verificadas',
    tree: 'Árvore de execução',
    node: 'Nó',
    recordsReturned: 'Linhas retornadas',
    localTime: 'Tempo próprio',
    scanned: (count: number) => `${n(count)} verificadas`,
    helpTree:
      'Os nós da parte de baixo leem do armazenamento, e as linhas sobem até o nó do topo, que retorna o resultado. O tempo próprio é o gasto só naquele nó, sem contar os nós abaixo.',
    helpReadUnits:
      'A edição Enterprise cobra leituras em unidades de leitura: uma a cada 4 KiB de dados lidos. Entradas de índice e documentos são contados separadamente.',
    nodes: {
      TableScan: 'Verifica a coleção inteira sem um índice. O custo cresce com o tamanho da coleção.',
      SequentialScan: 'Lê um intervalo contínuo de um índice.',
      SeekingScan: 'Lê vários intervalos separados de um índice.',
      UniqueScan: 'Lê um intervalo de um índice e remove duplicatas na memória.',
      IndexSeek: 'Procura intervalos de índice com valores conhecidos apenas durante a execução.',
      Fetch: 'Lê os documentos completos das entradas de índice que recebe.',
      Filter: 'Repassa apenas as linhas que atendem a uma expressão.',
      Compute: 'Avalia expressões e guarda os resultados em variáveis.',
      MajorSort: 'Ordena todas as linhas na memória. Com um limite, mantém só as primeiras.',
      HashAggregate: 'Agrupa e agrega linhas na memória.',
      StreamAggregate: 'Agrega as linhas um grupo por vez, conforme chegam agrupadas.',
      Limit: 'Repassa apenas as primeiras linhas, até o limite.',
      Offset: 'Pula um número fixo de linhas.',
    },
  },

  explainView: {
    title: 'Visualização',
    raw: 'Original',
    split: 'Dividida',
    visual: 'Visual',
    rawHint: 'Ver a saída do console como está',
    splitHint: 'Ver o cartão de resumo acima da saída original',
    visualHint: 'Ver só o cartão de resumo',
    current: (view: string) => `Visualização: ${view}`,
  },

  resultChart: {
    button: 'Gráfico',
    kindsTitle: 'Tipo de gráfico',
    kinds: {
      bar: 'Barras',
      line: 'Linhas',
      area: 'Área',
      donut: 'Rosca',
      scatter: 'Dispersão',
      kpi: 'Número',
      histogram: 'Histograma',
    },
    stackedArea: 'Área empilhada',
    stackedBar: 'Barras empilhadas',
    groupedBar: 'Barras agrupadas',
    reset: 'Redefinir',
    copyPng: 'Copiar PNG',
    savePng: 'Salvar PNG',
    saveSvg: 'Salvar SVG',
    copyData: 'Copiar dados',
    basis: (count: number, clock: string): string =>
      `${n(count)} ${count === 1 ? 'resultado' : 'resultados'} · executada às ${clock}`,
    basisUpdated: (count: number, clock: string): string =>
      `${n(count)} ${count === 1 ? 'resultado' : 'resultados'} · atualizado às ${clock}`,
    limitReached: (limit: number) => `limit ${n(limit)} atingido`,
    rowCount: 'Contagem',
    aggOf: {
      sum: (column: string) => `Soma de ${column}`,
      avg: (column: string) => `Média de ${column}`,
      count: (column: string) => `Contagem de ${column}`,
      countDistinct: (column: string) => `Valores únicos de ${column}`,
      min: (column: string) => `Mínimo de ${column}`,
      max: (column: string) => `Máximo de ${column}`,
    },
    by: {
      hour: 'por hora',
      day: 'por dia',
      week: 'por semana',
      month: 'por mês',
      quarter: 'por trimestre',
      year: 'por ano',
    },
    byColumn: (column: string) => `por ${column}`,
    histogramOf: (column: string) => `Contagem por ${column}`,
    bins: (count: number): string => `${n(count)} ${count === 1 ? 'intervalo' : 'intervalos'}`,
    titleOf: (values: string, by: string) => `${values}, ${by}`,
    countBasis: 'Por contagem',
    topGrouped: (shown: number, rest: number) => `Top ${n(shown)} · mais ${n(rest)} em Outros`,
    topCut: (shown: number, rest: number) => `Top ${n(shown)} · mais ${n(rest)} omitidos`,
    downsampled: (points: number) => `Reduzido a ${n(points)} pontos por série`,
    sampled: (points: number) => `Reduzido a ${n(points)} pontos`,
    excluded: (count: number): string =>
      count === 1 ? '1 valor de outro tipo omitido' : `${n(count)} valores de outro tipo omitidos`,
    negatives: (count: number): string =>
      count === 1 ? '1 valor negativo omitido' : `${n(count)} valores negativos omitidos`,
    dropped: {
      x: (column: string) => `Sem o campo ${column}: eixo X removido`,
      y: (column: string) => `Sem o campo ${column}: valor removido`,
      series: (column: string) => `Sem o campo ${column}: divisão removida`,
    },
    nothing: 'Nenhum campo para o gráfico',
    emptyValue: '(sem valor)',
    other: 'Outros',
    total: 'Total',
    quarter: (quarter: number) => `T${quarter}`,
    quarterOfYear: (year: number, quarter: number) => `T${quarter} ${year}`,
    panel: {
      x: 'Eixo X',
      timeUnit: 'Unidade de tempo',
      value: 'Valor',
      agg: 'Agregação',
      series: 'Divisão',
      sort: 'Ordem',
      top: 'Mostrar',
      stack: 'Empilhamento',
      bins: 'Intervalos',
      auto: 'Auto',
      none: 'Nenhum',
      units: { hour: 'Hora', day: 'Dia', week: 'Semana', month: 'Mês', quarter: 'Trimestre', year: 'Ano' },
      aggs: {
        sum: 'Soma',
        avg: 'Média',
        count: 'Contagem',
        countDistinct: 'Contagem única',
        min: 'Mínimo',
        max: 'Máximo',
      },
      sorts: { x: 'Ordem de X', xDesc: 'Ordem de X invertida', asc: 'Valor crescente', desc: 'Valor decrescente' },
      topOf: (count: number) => `Top ${n(count)}`,
      stacks: { stacked: 'Empilhado', percent: '100% empilhado' },
      axis: 'Eixo',
      orientation: 'Direção',
      vertical: 'Vertical',
      horizontal: 'Horizontal',
      logScale: 'Escala logarítmica',
      zeroBase: 'Começar em 0',
      display: 'Exibição',
      showValues: 'Rótulos de valor',
      legend: 'Legenda',
      legends: { top: 'Acima', right: 'À direita', hidden: 'Oculta' },
      title: 'Título',
      axisNames: 'Nomes dos eixos',
    },
    gemini: 'Sugestão do Gemini',
    geminiUndo: 'Desfazer',
    geminiFailed: 'Não foi possível ler a sugestão do Gemini',
    originals: {
      allow: 'Permitir acesso e desenhar com originais',
      withOriginals: 'Desenhar com originais',
      asIs: 'Desenhar como está',
    },
    prompt: {
      intro: 'Sugira o melhor gráfico para este resultado de consulta do Firestore.',
      collection: (collectionId: string) => `Coleção: ${collectionId}`,
      query: (outline: string) => `Consulta: ${outline}`,
      question: (text: string) => `Pedido que deu origem à consulta: ${text}`,
      rows: (count: number) => `Linhas: ${n(count)}`,
      columns: 'Colunas (nome | tipo | significado | valores | distintos | vazios):',
      candidates: 'Gráficos escolhidos por regras:',
      shape: 'Responda com um único objeto JSON em um bloco de código, neste formato:',
      useColumns: 'Use apenas os nomes de coluna listados acima.',
      pick: 'Defina candidateId com o ID de um dos gráficos acima se ele for o melhor; caso contrário, use null.',
      rationale: 'Escreva rationale como uma frase curta em português.',
    },
  },

  cloudBackup: {
    restored: (count: number): string =>
      count === 1 ? '1 consulta rápida restaurada da nuvem.' : `${n(count)} consultas rápidas restauradas da nuvem.`,
    restoredAndOn: (count: number): string =>
      `Você entrou · ${count === 1 ? '1 consulta rápida restaurada' : `${n(count)} consultas rápidas restauradas`} com suas configurações`,
    turnedOn: 'Você entrou · configurações restauradas',
    startedSaving: 'Você entrou · configurações lembradas',
    allowButton: 'Entrar e lembrar configurações',
    allowing: 'Abrindo o Google…',
    allowFailed: 'Não foi possível entrar. Tente de novo.',
  },

  news: {
    title: 'Notícias',
    kinds: { feature: 'Novo', notice: 'Aviso' },
    view: 'Ver',
    unseen: 'Não lido',
    items: {
      featureSwitches: 'Ativar ou desativar cada recurso',
      explainGemini: 'Perguntar ao Gemini sobre a explicação da consulta',
      scriptExplain: 'Leituras e índices de cada consulta do script',
      jsQuery: 'Scripts no console',
      resultChart: 'Resultados de consulta em gráficos',
      freePlanOneProject: 'O Free agora tem todos os recursos em 1 projeto ativo',
      queryInWords: 'Consulta com suas próprias palavras',
      consoleUsage: 'O uso do console agora também conta gravações e exclusões',
      quickQueryAutoName: 'As consultas rápidas se nomeiam sozinhas',
    },
  },

  popup: {
    settings: 'Configurações',
    readMeter: 'Uso do console',
    changelog: 'Novidades',
    checkForUpdates: 'Verificar atualizações',
    updateChecking: 'Verificando…',
    upToDate: (version: string) => `${version} · Atualizado`,
    updating: (version: string) => (version ? `Atualizando para ${version}…` : 'Atualizando…'),
    updateThrottled: 'Tente de novo mais tarde',
    updateFailed: 'Falha na verificação',
    feedback: 'Enviar feedback',
    feedbackLead: 'Um bug, uma ideia ou uma dúvida? Vai direto para o desenvolvedor.',
    feedbackKindLegend: 'Assunto',
    feedbackKinds: { bug: 'Bug', idea: 'Ideia', question: 'Dúvida', other: 'Outro' },
    feedbackMessage: 'Mensagem',
    feedbackMessagePlaceholder: 'O que aconteceu ou o que ajudaria você?',
    feedbackEmailLabel: 'Seu e-mail, só se quiser uma resposta',
    feedbackEmailPlaceholder: 'voce@exemplo.com',
    feedbackAttached: 'Vai junto com sua versão do Firexport, seu navegador e um ID de instalação.',
    feedbackSend: 'Enviar',
    feedbackSending: 'Enviando…',
    feedbackThanksTitle: 'Obrigado',
    feedbackThanksBody: 'Sua mensagem chegou ao desenvolvedor. Se deixou um e-mail, a resposta vai para ele.',
    feedbackFailed: 'Sua mensagem não foi enviada. Tente de novo ou escreva para {email}.',
    feedbackOrEmail: 'Prefere e-mail? {email}',
    features: {
      title: 'O que é adicionado ao Console do Firebase',
      copyJson: 'Copiar como JSON',
      turnAllOn: 'Ativar tudo',
      off: 'Desativado',
      pages: { rules: 'Regras', indexes: 'Índices', insights: 'Insights de consultas' },
      spots: {
        query: 'Criador de consultas · Editor de consultas',
        viewSwitch: 'Seletor de visualização',
        tabs: 'Guias',
        users: 'Lista de usuários',
      },
    },
    openConsole: 'Abrir o Console do Firebase',
    plan: 'Plano',
    seePlans: 'Ver planos',
    activateKey: 'Ativar uma chave',
    checkingLicense: 'Verificando a licença',
    errorOccurred: 'Ocorreu um erro.',
    basicBlurb: 'Todos os recursos em 1 projeto ativo. O Pro funciona em todos os projetos.',
    advancedTier: (tier: string) => `Pro · ${tier}`,
    subscription: 'Assinatura',
    lifetime: 'Vitalícia',
    license: 'Licença',
    activations: 'Ativações',
    activationsOf: (used: number, limit: number) => `${n(used)} de ${n(limit)}`,
    activationsUnlimited: (used: number) => `${n(used)} (sem limite)`,
    expires: 'Expira em',
    never: 'Nunca',
    activated: 'Ativada em',
    deactivateConfirm: 'Desativar a licença neste navegador? Pode reativá-la quando quiser antes de expirar.',
    keepIt: 'Manter',
    deactivating: 'Desativando…',
    deactivate: 'Desativar',
    useAnotherKey: 'Usar outra chave',
    getLicense: 'Obter uma licença',
    haveKey: 'Já tenho uma chave',
    activateTitle: 'Ativar uma licença',
    activateBlurb: 'Você receberá a chave de licença por e-mail após a compra.',
    licenseKey: 'Chave de licença',
    pasteKey: 'Cole uma chave de licença',
    activating: 'Ativando…',
    activate: 'Ativar',
    invalidKey: 'Chave de licença inválida',
    saved: 'Salvo',
    saveError: 'Não foi possível salvar suas configurações. Tente novamente.',
    googleAccount: 'Conta do Google',
    googleConnect: 'Entrar',
    googleConnectAnother: 'Entrar com outra conta',
    googleConnecting: 'Abrindo o Google…',
    googleUnavailable: 'Indisponível nesta versão.',
    googleDisconnect: 'Sair',
    googleDisconnecting: 'Saindo…',
    googleCancelled: 'Login cancelado.',
    googleConnectError: 'Não foi possível entrar. Tente de novo.',
    googleDisconnectError: 'Não foi possível sair. Tente de novo.',
    googleLoadError: 'Não foi possível ler as contas conectadas. Tente novamente.',
    googleSignedOut: 'Sessão não iniciada',
    googleAllowAccess: 'Permitir acesso',
    privacy: 'Política de privacidade',
    accountProjects: (count: number): string => (count === 1 ? '1 projeto' : `${n(count)} projetos`),
    backupIssues: {
      reconnect: 'Você precisa entrar.',
      deleted_elsewhere:
        'O que foi salvo foi excluído em outro computador, então a sessão neste computador foi encerrada.',
      schema_newer:
        'Isto foi salvo por uma versão mais nova do Firexport. Atualize o Firexport para continuar salvando.',
      too_large: 'As consultas rápidas de um projeto são grandes demais para salvar.',
      unreachable: 'Não foi possível acessar a nuvem. O Firexport tenta de novo após sua próxima alteração.',
      rejected: 'A nuvem recusou o salvamento. O Firexport tenta de novo depois que você reiniciar o navegador.',
    },
  },

  meter: {
    crumb: 'Uso do console',
    hideTab: 'Ocultar guia no console',
    showTab: 'Mostrar guia no console',
    hideTabHint:
      'Oculta a guia Uso do console entre as guias do Firestore no Console do Firebase. O botão do Firexport na barra de ferramentas continua abrindo esta página.',
    tabHidden:
      'A guia Uso do console está oculta no Console do Firebase. Abra esta página quando quiser pelo botão do Firexport na barra de ferramentas do navegador.',
    tabShown: 'A guia Uso do console volta a aparecer no fim das guias do Firestore no Console do Firebase.',
    tabToggleError: 'Não foi possível salvar. Tente novamente.',
    title: 'Uso do console',
    subtitle:
      'Leituras, gravações e exclusões do Firestore feitas pelo Console do Firebase e pelo Firexport neste navegador.',
    database: 'Banco de dados',
    period: 'Período',
    noUsage: 'Nenhum uso ainda.',
    noUsageHint: 'Abra dados do Firestore no Console do Firebase e eles aparecem aqui.',
    thisTab: 'Esta guia',
    today: 'Hoje',
    yesterday: 'Ontem',
    last7Days: 'Últimos 7 dias',
    last30Days: 'Últimos 30 dias',
    kind: {
      reads: 'Leituras',
      writes: 'Gravações',
      deletes: 'Exclusões',
      readUnits: 'Unidades de leitura',
    },
    since: (clock: string) => `Desde ${clock}`,
    ended: (clock: string) =>
      `A guia do console foi fechada ou recarregada (${clock}). Abra esta página de novo por essa guia para ver o uso novo.`,
    otherDatabase: (label: string) => `Esta guia usou ${label}.`,
    watching: (count: number) =>
      `${n(count)} ${count === 1 ? 'consulta em tempo real' : 'consultas em tempo real'} — cada mudança é mais uma leitura`,
    liveUpdates: (count: number) => `${n(count)} ${count === 1 ? 'leitura' : 'leituras'} de atualizações em tempo real`,
    trimmed: (clock: string) => `Alguns registros anteriores a ${clock} foram removidos para economizar espaço.`,
    bySource: 'Por origem',
    collections: 'Coleções',
    collection: 'Coleção',
    databaseLevel: 'Banco de dados inteiro',
    moreCollections: (count: number) => `mais ${n(count)}`,
    source: {
      listen: 'Documentos carregados e atualizados',
      run_query: 'Execuções do criador de consultas',
      document_list: 'Listas de IDs de documentos',
      panel_filter: 'Filtros da visualização em painel',
      collection_list: 'Listas de coleções',
      kind_query: 'Seletor de coleções',
      write_check: 'Verificações antes de salvar ou excluir',
      firexport_read: 'Firexport',
      script: 'Script',
      pipeline: 'Execuções do editor de consultas',
      script_units: 'Script',
      write: 'Console',
      firexport_write: 'Firexport',
      script_write: 'Script',
      delete: 'Console',
      firexport_delete: 'Firexport',
      script_delete: 'Script',
    },
    sourceHint: {
      listen: 'Cada documento exibido e depois cada mudança',
      run_query: 'Cada documento do resultado, pelo menos 1 por execução',
      document_list: 'Cada ID listado pela visualização em painel',
      panel_filter: 'Cada documento correspondente, até 301 por filtro',
      collection_list: 'Uma verificação de subcoleções por documento',
      kind_query: 'A lista de coleções do criador de consultas',
      write_check: 'O documento antes de salvar, os subdocumentos antes de excluir',
      firexport_read: 'Histórico, edições e mudanças de ID',
      script: 'Cada documento lido pelo código',
      pipeline: 'Unidades de leitura informadas pelo Firestore',
      script_units: 'Unidades de leitura informadas pelo Firestore',
      write: 'Salvar documentos e campos, excluir campos',
      firexport_write: 'Importações, edições e mudanças de ID',
      script_write: 'Cada documento gravado pelo código',
      delete: 'Excluir documentos, incluindo subdocumentos',
      firexport_delete: 'Mudanças de ID',
      script_delete: 'Cada documento excluído pelo código',
    },
    howCounted: 'Como é contado',
    notes: {
      estimate: 'Uma estimativa pelas regras de cobrança do Firestore.',
      scope: 'Só as guias do console deste navegador e o Firexport — não seus apps nem outros dispositivos.',
      period: '“Por origem” e “Coleções” incluem por inteiro cada guia do console usada no período.',
      local: 'Estes registros ficam neste dispositivo.',
    },
    chart: (metric: string, period: string) => `${metric}, ${period}`,
    barValue: (label: string, value: number) => `${label}: ${n(value)}`,
  },

  importDialog: {
    unavailable: 'A importação não está disponível nesta versão.',
    accountTitle: 'Conta do Google',
    connecting: 'Abrindo o Google…',
    account: {
      checking: 'Verificando a conta do Google…',
      unknownLabel: 'A conta conectada ao console',
      unknown: 'Não foi possível saber com qual conta do Google o console está conectado. Atualize a página.',
      fixAbove: 'Permita o acesso acima primeiro.',
    },
    allowAccess: 'Permitir acesso',
    allowAndImport: 'Permitir acesso e importar',
    accountErrors: {
      load: 'Não foi possível ler as contas conectadas. Recarregue a página.',
      cancelled: 'Pedido de acesso cancelado.',
      connect: 'Não foi possível permitir o acesso. Tente de novo.',
      other_account: 'Você escolheu uma conta diferente da do console.',
    },
    dataTitle: 'Dados',
    sourceFile: 'Arquivo',
    sourceText: 'Colar texto',
    chooseFile: 'Escolher um arquivo',
    reading: 'Lendo…',
    dropHint:
      'ou solte aqui um arquivo CSV, JSON ou JSON Lines. Arquivos exportados pelo Firexport funcionam como estão.',
    pasteLabel: 'Texto para importar',
    pasteHint: 'Cole CSV, uma matriz ou um objeto JSON, ou JSON Lines. O formato é reconhecido pelo conteúdo.',
    readText: 'Ler',
    pastedText: 'Texto colado',
    formats: {
      csv: 'CSV',
      json: 'Matriz JSON',
      'json-map': 'JSON com o ID do documento como chave',
      jsonl: 'JSON Lines',
    },
    fileErrors: {
      read: 'Não foi possível ler este arquivo.',
      noRows: 'Este arquivo não tem documentos.',
      empty: 'Este arquivo está vazio.',
      tooLarge: (megabytes: number) =>
        `Arquivos com mais de ${n(megabytes)} MB não podem ser importados aqui. Divida o arquivo e importe cada parte.`,
      json: 'Isto não é um JSON válido.',
      jsonShape:
        'Era esperada uma lista de objetos ou um objeto cujos valores são objetos com o ID do documento como chave.',
      jsonRow: (item: number) => `O item ${n(item)} não é um objeto.`,
      jsonlLine: (line: number) => `A linha ${n(line)} não é um objeto JSON.`,
      csvUnterminated: 'Uma célula entre aspas não termina.',
      csvHeaderEmpty: (column: number) => `A coluna ${n(column)} não tem nome na primeira linha.`,
      csvHeaderDuplicate: (column: string) => `Há duas colunas chamadas ${column}.`,
      csvRowWidth: (row: number) => `A linha ${n(row)} tem mais células que a linha de cabeçalho.`,
    },
    targetTitle: 'Destino',
    runTitle: 'Importar',
    runPending: 'Depois que os dados forem lidos, você pode importá-los aqui.',
    stop: 'Parar',
    stopping: 'Parando depois deste lote…',
    progressLabel: 'Progresso da importação',
    progress: (done: number, total: number) => `${n(done)} de ${n(total)}`,
    written: (count: number) => (count === 1 ? '1 gravado' : `${n(count)} gravados`),
    failed: (count: number) => `${n(count)} com falha`,
    done: 'Importação concluída.',
    doneNone: (failed: number) => `Nada foi importado — ${n(failed)} com falha.`,
    doneWithFailures: (failed: number) => `Importação concluída, mas ${n(failed)} com falha.`,
    resume: (count: number) => `Retomar (${count === 1 ? 'falta 1' : `faltam ${n(count)}`})`,
    downloadReport: 'Baixar relatório (CSV)',
    another: 'Importar outros dados',
    moreInReport: (count: number) => `Mais ${n(count)} no relatório.`,
    skippedRows: (count: number) =>
      count === 1 ? '1 linha não será importada' : `${n(count)} linhas não serão importadas`,
    rowLine: (row: number, id: string | null, reason: string) =>
      id === null ? `Linha ${n(row)}: ${reason}` : `Linha ${n(row)} (${id}): ${reason}`,
    runErrors: {
      consent: 'Você precisa permitir o acesso.',
      other: (detail: string) => `O Google retornou um erro: ${detail}`,
    },
    closeWhileRunning: 'Pare a importação antes de fechar.',
  },

  firestoreImport: {
    button: (collectionId: string) => `Importar um arquivo para ${collectionId}`,
    title: 'Importar para o Firestore',
    fileSummary: (documents: number, fields: number) =>
      `${n(documents)} ${documents === 1 ? 'documento' : 'documentos'} · ${n(fields)} ${fields === 1 ? 'campo' : 'campos'}`,
    fieldsTitle: 'Campos',
    fieldsPending: 'Depois que os dados forem lidos, escolha aqui o tipo de cada campo.',
    idSource: 'IDs dos documentos',
    idAuto: 'Novos IDs aleatórios',
    idKey: 'Chaves do objeto JSON',
    idAutoNote: 'Cada linha vira um novo documento.',
    idPathNote: 'IDs escritos como caminhos, como /users/u1, usam o último segmento.',
    field: 'Campo',
    type: 'Tipo',
    example: 'Exemplo',
    issues: 'Problemas',
    typeOf: (field: string) => `Tipo de ${field}`,
    types: {
      auto: 'Como no arquivo',
      string: 'String',
      integer: 'Inteiro',
      double: 'Número (double)',
      boolean: 'Booleano',
      timestamp: 'Carimbo de data/hora',
      reference: 'Referência',
      geopoint: 'Ponto geográfico',
      bytes: 'Bytes (base64)',
      skip: 'Não importar',
    },
    fieldNameNotAllowed: 'O Firestore não permite este nome de campo',
    usedAsId: 'Usado como ID do documento',
    invalidValues: (count: number) =>
      count === 1 ? '1 valor não corresponde a este tipo' : `${n(count)} valores não correspondem a este tipo`,
    typesNote:
      'Os tipos sugeridos vêm dos valores do arquivo. Carimbos de data/hora podem ser ISO 8601, “2026-08-24 13:16:09” ' +
      'no fuso horário deste navegador ou milissegundos. Referências podem ser caminhos ou nomes completos e apontam ' +
      'para o banco de dados de destino. Valores dentro de mapas e matrizes mantêm os tipos JSON.',
    modeTitle: 'Se um documento já existir',
    modes: {
      create: {
        label: 'Manter',
        description: 'Só cria documentos novos. Linhas cujo ID já existe falham e são listadas.',
      },
      overwrite: {
        label: 'Substituir',
        description: 'O documento fica exatamente com os campos do arquivo. Os outros campos são removidos.',
      },
      merge: {
        label: 'Mesclar',
        description: 'Grava os campos do arquivo, inclusive dentro de mapas, e mantém os outros campos do documento.',
      },
    },
    modeAutoId: 'Novos IDs aleatórios nunca coincidem com um documento existente.',
    previewTitle: (row: number) => `Documento da linha ${n(row)}`,
    previewId: 'ID do documento',
    valueKinds: {
      string: 'string',
      integer: 'inteiro',
      double: 'double',
      boolean: 'booleano',
      null: 'null',
      timestamp: 'carimbo de data/hora',
      reference: 'referência',
      geopoint: 'ponto geográfico',
      bytes: 'bytes',
      map: 'mapa',
      array: 'matriz',
    },
    problems: {
      valueInvalid: (field: string, type: string) => `${field} não é um valor válido do tipo ${type}`,
      nestedArray: (field: string) =>
        `${field} tem uma matriz diretamente dentro de outra matriz, o que o Firestore não permite`,
      idMissing: 'sem ID de documento',
      idInvalid: 'o Firestore não permite este ID de documento',
      idDuplicate: 'mesmo ID de documento de uma linha anterior',
    },
    billingNote: 'Cada documento é uma gravação do Firestore, cobrada do projeto de destino.',
    billingNoteConsole:
      'Cada documento é uma gravação do Firestore, mais algumas leituras que o console faz por conta própria para verificar o ' +
      'ID e abrir o documento novo. Leva cerca de um segundo por documento.',
    consoleLimits: {
      count: (limit: number, count: number) =>
        `Pelo console, o Firexport cria até ${n(limit)} documentos; estes dados têm ${n(count)}.`,
      mode: 'Pelo console, o Firexport só cria documentos novos.',
      value: (row: number, field: string, reason: string) =>
        `Linha ${n(row)}, ${field}: ${reason}. O console não consegue digitar isso exatamente.`,
      reasons: {
        bytes: 'bytes',
        precision: 'um horário com frações de segundo',
        number: 'NaN, Infinity ou -0',
      },
    },
    start: (count: number) => (count === 1 ? 'Importar 1 documento' : `Importar ${n(count)} documentos`),
    cancelled: (remaining: number) =>
      `Importação interrompida. ${remaining === 1 ? '1 documento não foi gravado.' : `${n(remaining)} documentos não foram gravados.`}`,
    stopped: (remaining: number) =>
      `Importação pausada. ${remaining === 1 ? '1 documento não foi gravado.' : `${n(remaining)} documentos não foram gravados.`}`,
    failedTitle: (count: number) => (count === 1 ? '1 documento com falha' : `${n(count)} documentos com falha`),
    doneToast: (count: number) =>
      `${count === 1 ? '1 documento importado' : `${n(count)} documentos importados`}. Se não aparecerem no console, recarregue a página.`,
    failures: {
      alreadyExists: 'já existe um documento com este ID',
      notFound: 'o documento não existe',
      consoleRejected: 'o console não aceitou estes valores',
    },
    runErrors: {
      permission: 'Esta conta não pode gravar neste banco de dados.',
      notFound: 'Este projeto ou banco de dados não foi encontrado.',
      consoleNoPanel: 'Esta coleção não está mais aberta no console. Abra de novo e depois retome.',
      consoleBusy: 'Há uma caixa de diálogo ou editor do console aberto. Feche e depois retome.',
      consoleDriver: (detail: string) =>
        `O Firexport não conseguiu preencher “Adicionar documento” no console (${detail}). Retome para tentar de novo.`,
      consoleIdCheck:
        'O console não terminou de verificar o ID do documento, então nada foi salvo. Retome para tentar de novo.',
      consoleWriteFailed: (detail: string): string =>
        detail
          ? `O console não conseguiu criar o documento (“${detail}”). Retome para tentar de novo.`
          : 'O console não conseguiu criar o documento. Retome para tentar de novo.',
      consoleTimeout:
        'O console não confirmou o documento novo a tempo. Retome: se ele foi criado, falha como ID existente em vez de ser ' +
        'gravado duas vezes.',
    },
    refreshNote: 'Se os novos documentos ou uma coleção nova não aparecerem no console, recarregue a página.',
  },

  authImport: {
    title: 'Importar usuários para o Authentication',
    formatMap: 'JSON com o UID como chave',
    fileSummary: (users: number, columns: number) =>
      `${n(users)} ${users === 1 ? 'usuário' : 'usuários'} · ${n(columns)} ${columns === 1 ? 'coluna' : 'colunas'}`,
    fileErrors: {
      noUsers: 'Este arquivo não tem usuários.',
      jsonShape:
        'Era esperada uma lista de usuários, um objeto de usuários com o UID como chave ou um objeto com uma lista users.',
    },
    columnsTitle: 'Colunas',
    columnsPending: 'Depois que os dados forem lidos, escolha aqui como cada coluna é importada.',
    column: 'Coluna no arquivo',
    example: 'Exemplo',
    field: 'Importada como',
    issues: 'Problemas',
    fieldOf: (column: string) => `Campo para ${column}`,
    fields: {
      uid: 'UID do usuário',
      email: 'E-mail',
      emailVerified: 'E-mail verificado',
      displayName: 'Nome de exibição',
      phoneNumber: 'Número de telefone',
      photoURL: 'URL da foto',
      disabled: 'Desativado',
      creationTime: 'Criação',
      lastSignInTime: 'Último login',
      customClaims: 'Declarações personalizadas',
      providerData: 'Provedores de login',
      multiFactor: 'Segundos fatores por telefone',
      identifier: 'E-mail ou número de telefone',
    },
    skip: 'Não importar',
    skipReasons: {
      derived: 'Definido pelo Firebase',
      password_hash: 'Hashes de senha não são importados',
      console_date: 'Data do console sem horário',
      unknown: 'Não é um campo de usuário',
    },
    foldedColumns: (count: number) => `${n(count)} ${count === 1 ? 'coluna expandida' : 'colunas expandidas'}`,
    invalidValues: (count: number) => `${n(count)} ${count === 1 ? 'valor não é válido' : 'valores não são válidos'}`,
    notices: {
      passwords:
        'As senhas não são importadas. Usuários que entravam com e-mail e senha vão precisar redefinir a senha.',
      passwordHash: 'Este arquivo tem hashes de senha. Eles não são importados.',
      droppedFactors: (count: number) =>
        `${n(count)} ${count === 1 ? 'usuário tem' : 'usuários têm'} um segundo fator por app autenticador ou e-mail. ` +
        'Só os segundos fatores por telefone são importados.',
      anonymous: (count: number) =>
        `${n(count)} ${count === 1 ? 'usuário não tem' : 'usuários não têm'} e-mail, telefone nem provedor e ` +
        `${count === 1 ? 'será criado' : 'serão criados'} como ${count === 1 ? 'anônimo' : 'anônimos'}. Dependendo das ` +
        'configurações do projeto, usuários anônimos podem ser excluídos depois de 30 dias.',
      localTime: 'Horários como “2026-08-24 13:16:09” são lidos no fuso horário deste navegador.',
      phone: (count: number) =>
        `${n(count)} ${count === 1 ? 'usuário tem' : 'usuários têm'} número de telefone. Um número que outro usuário deste ` +
        'projeto já tem não é bloqueado: a importação cria um segundo usuário com o mesmo número.',
      flattenedClaims:
        'Declarações personalizadas de um CSV expandido podem perder o tipo (“2” vira 2, “true” vira true). ' +
        'Exporte em JSON para mantê-lo.',
      missingUid: 'Escolha a coluna que contém o UID do usuário.',
    },
    previewTitle: (row: number) => `Usuário da linha ${n(row)}, do jeito que será enviado`,
    problems: {
      uidMissing: 'sem UID',
      uidInvalid: 'o UID deve ter de 1 a 128 caracteres',
      valueInvalid: (field: string) => `${field} não é válido`,
      duplicateUid: 'mesmo UID de uma linha anterior',
      duplicateEmail: 'mesmo e-mail de uma linha anterior',
      duplicatePhone: 'mesmo número de telefone de uma linha anterior',
      duplicateProvider: 'mesma conta de provedor de uma linha anterior',
      mfaNeedsVerifiedEmail: 'um segundo fator por telefone precisa de um e-mail verificado',
      claimsReserved: (claim: string) => `declarações personalizadas não podem usar o nome reservado ${claim}`,
      claimsTooLarge: 'as declarações personalizadas passam de 1.000 bytes',
    },
    createOnlyNote:
      'Só são criados usuários novos. Se um UID já existir, esse usuário é ignorado e listado como falha.',
    start: (count: number) => `Importar ${n(count)} ${count === 1 ? 'usuário' : 'usuários'}`,
    cancelled: (remaining: number) =>
      `Importação interrompida. ${n(remaining)} ${remaining === 1 ? 'usuário não foi criado' : 'usuários não foram criados'}.`,
    stopped: (remaining: number) =>
      `Importação pausada. ${n(remaining)} ${remaining === 1 ? 'usuário não foi criado' : 'usuários não foram criados'}.`,
    failedTitle: (count: number) => `${n(count)} ${count === 1 ? 'usuário falhou' : 'usuários falharam'}`,
    doneToast: (count: number) => (count === 1 ? '1 usuário criado.' : `${n(count)} usuários criados.`),
    failures: {
      uidExists: 'já existe um usuário com este UID',
      emailExists: 'outro usuário já tem este e-mail',
      providerExists: 'outro usuário já tem esta conta de provedor',
      maybeImported: 'pode ter sido criado em uma tentativa anterior',
    },
    runErrors: {
      scope: 'Esta conta não tem a permissão de Authentication.',
      permission: 'Esta conta não pode criar usuários neste projeto.',
      serviceDisabled:
        'O Google diz que a API Identity Toolkit está desativada no projeto em que esta solicitação foi cobrada.',
      userProject:
        'Esta conta não pode usar o projeto em que esta solicitação foi cobrada. Ela precisa de permissão para usar ' +
        'serviços lá (serviceusage.services.use).',
      notFound: 'Este projeto não foi encontrado, ou o Authentication não está configurado nele.',
    },
    refreshNote:
      'A lista de usuários é recarregada quando você fecha esta janela. Se os novos usuários não aparecerem, clique ' +
      'em atualizar acima da tabela.',
  },

  builder: {
    openTitle: 'Criador de consultas do Firexport',
    open: 'Criador de consultas',
    title: 'Criador de consultas',
    mongoSyntax: 'Sintaxe MongoDB',
    pipelineSyntax: 'Sintaxe de pipeline',
    source: 'Origem',
    collection: 'Coleção',
    everyCollection: 'Todas as coleções deste banco de dados',
    collectionId: 'ID da coleção',
    collectionPath: 'Caminho da coleção',
    collectionPlaceholder: 'coleção',
    collectionIdPlaceholder: 'ID da coleção',
    pathPlaceholder: 'coleção ou caminho a/b/c',
    chooseCollection: 'Escolha uma coleção',
    stages: 'Estágios',
    generatedQuery: 'Consulta gerada',
    chooseToSee: 'Escolha uma coleção para ver a consulta',
    fixToSee: (hint: string) => `${hint} — corrija acima para ver a consulta`,
    insertError: 'Não foi possível escrever no editor. Feche o criador e edite a consulta diretamente.',
    undoHint: (shortcut: string) => `Substitui a consulta no editor — desfaça com ${shortcut}`,
    insert: 'Inserir no editor',
    dragToReorder: 'Arraste para reordenar',
    moveUp: 'Mover estágio para cima',
    moveDown: 'Mover estágio para baixo',
    removeStage: 'Remover estágio',
    addStage: 'Adicionar estágio',
    match: 'Correspondência',
    matchAll: 'Atender a todas as condições',
    matchAny: 'Atender a qualquer condição',
    addCondition: 'Adicionar condição',
    sortField: 'Campo de ordenação',
    direction: 'Direção',
    ascending: 'Crescente',
    descending: 'Decrescente',
    removeSortField: 'Remover campo de ordenação',
    addSortField: 'Adicionar campo de ordenação',
    documentsToSkip: 'Documentos a pular',
    maximumDocuments: 'Máximo de documentos',
    documentsSkipped: 'documentos pulados',
    documentsAtMost: 'documentos no máximo',
    percentageOfDocuments: 'Porcentagem de documentos',
    numberOfDocuments: 'Número de documentos',
    sampleUnit: 'Unidade da amostra',
    unit: {
      documents: 'documentos',
      percent: 'por cento',
    },
    fieldsToKeep: 'Campos a manter',
    fieldsToRemove: 'Campos a remover',
    fields: 'Campos',
    summary: 'Resumo',
    allMatchingDocuments: 'Todos os documentos correspondentes',
    ofField: (fn: string) => `${fn} do campo`,
    removeSummary: 'Remover resumo',
    addSummary: 'Adicionar resumo',
    groupBy: 'Agrupar por',
    groupByFields: 'Campos para agrupar',
    arrayField: 'Campo de matriz',
    eachElementInPlace: 'cada elemento no lugar da matriz',
    as: 'como',
    elementField: 'Campo do elemento',
    elementFieldPlaceholder: 'campo do elemento',
    indexAs: 'índice como',
    indexField: 'Campo de índice (opcional)',
    optionalPlaceholder: 'opcional',
    numberPlaceholder: 'número',
    fieldPlaceholder: 'campo',
    field: 'Campo',
    operator: 'Operador',
    valueType: 'Tipo de valor',
    removeCondition: 'Remover condição',
    listRule:
      'Separe os valores com vírgulas. Coloque um valor entre aspas duplas para manter vírgulas ou espaços: "a, b", c',
    values: 'Valores',
    value: 'Valor',
    localTime: (zone: string) => `Hora local (${zone}) — gravada na consulta como UTC`,
    hexPlaceholder: '24 dígitos hexadecimais',
    emptyStringPlaceholder: 'string vazia',
    leftOutDollar: 'Fora da consulta — um nome de campo não pode começar com $',
    removeValue: (value: string) => `Remover ${value}`,
    addField: 'Adicionar campo',
    hint: {
      emptySegment: 'Parte vazia no caminho',
      documentPath: 'Isso é um caminho de documento',
      useCollectionId: 'Use um ID de coleção',
      dollar: 'Nomes de campo não podem começar com $',
      addCondition: 'Adicione uma condição',
      conditionsLeftOut: (count: number) =>
        count === 1 ? '1 condição deixada de fora' : `${n(count)} condições deixadas de fora`,
      chooseSortField: 'Escolha um campo para ordenar',
      enterNumber: 'Insira um número',
      wholeNumberFrom0: 'Use um número inteiro, 0 ou mais',
      wholeNumberFrom1: 'Use um número inteiro, 1 ou mais',
      mongoSamplesCount: 'O MongoDB amostra uma quantidade de documentos, não uma porcentagem',
      percentageRange: 'Use uma porcentagem acima de 0, até 100',
      addField: 'Adicione um campo',
      addSummary: 'Adicione um resumo',
      chooseSummaryField: 'Escolha um campo para cada resumo',
      nameElementField: 'Dê um nome ao campo do elemento',
      chooseArrayField: 'Escolha um campo de matriz',
      stagesLeftOut: (count: number) =>
        count === 1 ? '1 estágio deixado fora da consulta' : `${n(count)} estágios deixados fora da consulta`,
      partsLeftOut: (count: number) =>
        count === 1
          ? 'Parte de 1 estágio deixada fora da consulta'
          : `Partes de ${n(count)} estágios deixadas fora da consulta`,
    },
    sourceKind: {
      collection: 'Coleção',
      collection_group: 'Grupo de coleções',
      database: 'Todas as coleções',
    },
    aggregate: {
      count: 'Contagem',
      sum: 'Soma',
      avg: 'Média',
      min: 'Mínimo',
      max: 'Máximo',
    },
    stage: {
      where: 'Onde',
      sort: 'Ordenar',
      offset: 'Deslocamento',
      limit: 'Limite',
      select: 'Selecionar campos',
      remove: 'Remover campos',
      summarize: 'Resumir',
      distinct: 'Distintos',
      sample: 'Amostra',
      unnest: 'Desaninhar matriz',
    },
    stageDescription: {
      where: 'Mantém os documentos que atendem às condições',
      sort: 'Ordena os documentos por campos',
      offset: 'Pula uma quantidade de documentos',
      limit: 'Mantém no máximo uma quantidade de documentos',
      select: 'Mantém somente os campos escolhidos',
      remove: 'Descarta os campos escolhidos',
      summarize: 'Contagem, soma, média, mínimo ou máximo, opcionalmente por grupo',
      distinct: 'Uma linha por combinação única de campos',
      sample: 'Escolhe documentos aleatórios, por quantidade ou porcentagem',
      sampleMongo: 'Escolhe documentos aleatórios',
      unnest: 'Uma linha por elemento da matriz, como um novo campo',
      unnestMongo: 'Um documento por elemento da matriz, no lugar da matriz',
    },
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
      not_exists: 'não existe',
      starts_with: 'começa com',
      ends_with: 'termina com',
      contains: 'contém',
      regex: 'corresponde a regex',
    },
  },
  jsQuery: {
    entry: 'Script',
    readOnly: 'Somente leitura',
    run: 'Executar',
    stop: 'Parar',
    allowAndRun: 'Permitir acesso e executar',
    status: {
      running: 'Executando',
      done: 'Concluído',
      stopped: 'Interrompido',
      elapsed: (value: number) =>
        `${value.toLocaleString(INTL, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`,
      took: (value: number) =>
        `${value.toLocaleString(INTL, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} s`,
      reads: (count: number): string => `${n(count)} ${count === 1 ? 'leitura' : 'leituras'}`,
      readUnits: (count: number): string => `${n(count)} ${count === 1 ? 'unidade de leitura' : 'unidades de leitura'}`,
      writes: (count: number): string => `${n(count)} ${count === 1 ? 'gravação' : 'gravações'}`,
      writesUnknown: 'gravações desconhecidas',
    },
    errors: {
      syntax: 'Erro de sintaxe',
      line: (line: number) => `linha ${n(line)}`,
      error: 'Erro',
      index: 'É necessário um índice',
      createIndex: 'Criar índice',
      permission: 'Sem permissão',
      readOnly: 'Somente leitura: nada foi gravado',
      rerunWritable: 'Desativar somente leitura e executar de novo',
      unavailable: (name: string) => `${name} não está disponível`,
      fix: 'Corrigir',
      unsettled: 'Há um await que nunca termina',
      outdated: 'A extensão foi atualizada. Recarregue a página',
      unreachable: 'Não foi possível conectar ao Google',
      inactiveProject: 'Não é o projeto ativo',
      crashed: 'O executor de scripts parou',
      indexBuilding: 'O índice está sendo criado',
      viewIndex: 'Ver índice',
    },
    change: {
      lines: (count: number): string => `${n(count)} ${count === 1 ? 'linha alterada' : 'linhas alteradas'}`,
      isNew: 'Código novo',
      undo: 'Desfazer',
    },
    sources: {
      documents: (count: number): string => `${n(count)} ${count === 1 ? 'documento' : 'documentos'}`,
      matching: (count: number): string =>
        `${n(count)} ${count === 1 ? 'documento corresponde' : 'documentos correspondem'}`,
      aggregates: (count: number): string => `${n(count)} ${count === 1 ? 'agregação' : 'agregações'}`,
    },
    tabs: {
      result: 'Resultado',
      log: 'Logs',
      explain: 'Explicação da consulta',
    },
    // The Query explain tab (jsQuery/JsQueryExplain.tsx). The names of the fields and the words of the expanded content
    // come from queryExplain and pipelineExplain.
    explain: {
      title: 'Explicação da consulta',
      requests: (count: number) => `${n(count)} ${count === 1 ? 'solicitação' : 'solicitações'}`,
      none: 'Nenhuma consulta enviada',
      query: 'Consulta',
      total: 'Total',
      omitted: (count: number) => `mais ${n(count)} ${count === 1 ? 'omitida' : 'omitidas'}`,
      entriesScanned: (count: number) =>
        `${n(count)} ${count === 1 ? 'entrada de índice verificada' : 'entradas de índice verificadas'}`,
      times: (count: number) => `×${n(count)}`,
      copy: 'Copiar a explicação da consulta',
      kinds: {
        query: 'Consulta',
        count: 'Contagem',
        aggregate: 'Agregação',
        pipeline: 'Pipeline',
        document: 'Documento',
        documentList: 'Lista de documentos',
        collectionList: 'Lista de coleções',
      },
    },
    count: (count: number) => n(count),
    resultTitle: 'Resultado da execução',
    rows: (count: number): string => `${n(count)} ${count === 1 ? 'linha' : 'linhas'}`,
    rowsCut: (shown: number, total: number) => `${n(shown)} / ${n(total)} linhas`,
    views: {
      table: 'Tabela',
    },
    documentId: 'ID do documento',
    missingDocument: 'Documento inexistente',
    noValue: 'Sem valor retornado',
    noLogs: 'Sem logs',
    droppedLogs: (count: number): string => `mais ${n(count)} ${count === 1 ? 'linha omitida' : 'linhas omitidas'}`,
    gemini: {
      placeholder: 'O que ele deve fazer?',
      tooLong: 'O código é longo demais para enviar ao Gemini',
      failed: 'Não foi possível escrever o código',
      lines: (from: number, to: number): string => (from === to ? `Linha ${n(from)}` : `Linhas ${n(from)}–${n(to)}`),
      clearLines: 'Limpar linhas selecionadas',
      declined: 'Respondeu sem código',
      same: 'Nenhuma linha alterada',
      structure: 'Lendo a estrutura…',
      prompt: {
        intro:
          'Escreva código com o SDK Admin do Firestore para Node.js (@google-cloud/firestore) que faça o pedido abaixo.',
        body: 'Escreva só o corpo de uma função async. db (o banco de dados atual), FieldValue, FieldPath, Filter, AggregateField, Timestamp e GeoPoint podem ser usados diretamente.',
        pipeline: 'É um banco de dados Enterprise, então db.pipeline() também pode ser usado.',
        result: 'Retorne com return o valor a mostrar.',
        parents:
          'Para percorrer subcoleções pai por pai, obtenha a lista de pais com listDocuments(), não com get(). get() ignora os IDs sem documento que só têm subcoleções. Inclua com 0 os pais sem subdocumentos.',
        absent:
          'where e orderBy deixam de fora os documentos que não têm o campo, e != e not-in também deixam de fora os documentos cujo valor é null. Para contar o que algo não é, ou ordenar ou agrupar tudo por um campo marcado como "falta em alguns documentos", leia os documentos e faça isso no código; a menos que o pedido diga para deixá-los de fora, mantenha os documentos sem o campo, no fim da ordenação ou num grupo próprio.',
        types:
          'Um campo com mais de um tipo (por exemplo integer|string) só corresponde a um tipo em where, orderBy e nas agregações sum e average. Leia os documentos e converta para um tipo no código (texto com forma de número com Number; datas de Timestamp, texto ou número, todas para Date). Deixe fora de somas, médias e seus denominadores os documentos sem valor ou com null.',
        keyedMaps:
          'Um mapa escrito com {key} na estrutura tem chaves que são valores, como regiões, datas ou IDs, e mudam de documento para documento. Não fixe as chaves; percorra-as com Object.entries.',
        copies:
          'A mesma coisa pode estar copiada em vários lugares (coleção de nível superior, subcoleções sob outros documentos, campos de mapa). Para contá-la, conte uma só coleção; ao juntar vários lugares, remova as duplicatas pelo ID. collectionGroup mistura todos os caminhos com o mesmo ID.',
        objects:
          'Timestamps e referências são objetos. Para comparar, subtrair ou usar como chaves de objeto ou num Set, converta com toMillis(), ref.id ou ref.path.',
        timeZone: (zone: string) =>
          `O código roda no navegador do usuário, no fuso horário ${zone}. Monte os limites de data e os grupos por dia neste fuso (new Date(2026, 10, 1), getDate()). Não monte nem corte datas com uma hora Z, um texto só de data ou toISOString().`,
        index:
          'Consultas que precisam de índice composto (várias condições de igualdade mais ordenação por outro campo, condições em collectionGroup) falham sem ele. Leia com uma condição de igualdade e faça as demais condições e a ordenação no código.',
        blocked: 'require, import, fetch e onSnapshot não podem ser usados.',
        answer: 'Responda só com um bloco de código JavaScript.',
        change:
          'Se o pedido for sobre o código atual, altere só as linhas necessárias, deixe as outras exatamente como estão e escreva o código completo. Se for outra coisa, escreva código novo.',
        selectedOnly:
          'Altere só as linhas selecionadas do código atual e escreva o código completo, mantendo as outras linhas como estão.',
        decline:
          'Se o resultado da última execução estiver certo e não houver nada a corrigir, responda só com o motivo, sem bloco de código.',
        current: 'Código atual:',
        selected: 'Linhas selecionadas:',
        lastRun: 'Última execução (só para corrigir o código atual):',
        asked: (text: string) => `Pedido anterior: ${text}`,
        returned: (text: string) => `Resultado: ${text}`,
        failed: (text: string) => `Erro: ${text}`,
        read: (text: string) => `Lido: ${text}`,
        wrote: (count: number): string => `Gravado: ${n(count)} ${count === 1 ? 'documento' : 'documentos'}`,
        fixError: 'Corrija o erro',
        shapes: {
          emptyText: 'texto vazio',
          value: (type: string) => `um valor (${type})`,
          noRows: 'tabela com 0 linhas',
          rows: (count: number): string => `tabela com ${n(count)} ${count === 1 ? 'linha' : 'linhas'}`,
          emptyArray: 'array vazio',
          array: (count: number, types: string): string =>
            `array com ${n(count)} ${count === 1 ? 'item' : 'itens'} (${types})`,
          emptyObject: 'objeto vazio',
          object: (count: number, types: string): string =>
            `objeto com ${n(count)} ${count === 1 ? 'chave' : 'chaves'} (valores: ${types})`,
        },
        request: (text: string) => `Pedido: ${text}`,
        structure:
          'Estrutura deste banco de dados (cada linha é caminho da coleção: campo(tipo); {id} indica um ID de documento, {key} uma chave de mapa que muda entre documentos, a[] um elemento do array a; vista em poucos documentos, então podem faltar campos):',
        groups: (ids: string) => `Grupos de coleções com caminho desconhecido: ${ids}`,
        noDocuments: 'sem documentos, só subcoleções',
        missing: 'falta em alguns documentos',
        keyedMap: (keys: string) => `as chaves são valores, ex.: ${keys}`,
      },
    },
    scan: {
      name: 'Escanear',
      grant: 'Permitir acesso e escanear',
      what: 'Lê alguns documentos de cada coleção para informar a estrutura ao Gemini',
      last: (count: number, time: string) => `${n(count)} ${count === 1 ? 'coleção' : 'coleções'} · ${time}`,
      scanning: (count: number) => `Escaneando ${n(count)}`,
      stop: 'Parar escaneamento',
    },
  },
  // Perguntar ao Gemini sobre a explicação da consulta (firestore/explainGemini/) — o ✦ de cada explicação da consulta.
  explainGemini: {
    asking: 'Aguardando a resposta',
    fix: 'Corrigir assim',
    fixed: 'Corrigido',
    index: {
      create: 'Criar índice',
      allowCreate: 'Permitir acesso e criar índice',
      building: 'Criando índice',
      buildingPercent: (percent: number) => `Criando índice · ${percent}%`,
      built: 'Índice criado',
      rerun: 'Executar de novo',
      exists: 'Já existe',
      used: 'Usou o novo índice',
      unused: 'Não usou o novo índice',
      remove: 'Excluir índice',
      removing: 'Excluindo índice',
      removed: 'Índice excluído',
      openTab: 'Abrir a guia Índices',
      array: 'Array',
      notAllowed: 'É preciso permitir o acesso. Nada foi criado.',
      notAllowedRemove: 'É preciso permitir o acesso. Nada foi excluído.',
      noRole: 'Esta conta do Google não tem permissão para criar índices neste projeto. Nada foi criado.',
      noRoleRemove: 'Esta conta do Google não tem permissão para excluir índices deste projeto. Nada foi excluído.',
    },
    more: 'Continuar perguntando',
    noAnswer: 'Não foi possível ler a resposta',
    prompt: {
      heads: {
        script: 'Abaixo está a explicação da consulta de uma solicitação do Firestore enviada pelo código.',
        builder: 'Abaixo está a explicação da consulta de uma consulta do criador de consultas.',
        editor: 'Abaixo está a explicação da consulta de uma consulta do editor de consultas.',
      },
      easy: 'Explique de forma bem simples, para que até quem vê uma explicação de consulta pela primeira vez entenda.',
      first:
        'Sem preâmbulo. Primeiro, em até três frases, o que foi feito e por que as leituras e o tempo deram esse valor. Explique os termos técnicos e inclua os números.',
      reduce: 'Se der para reduzir, depois como, em uma frase.',
      fixes: {
        script:
          'Se o código puder reduzir, anexe o código inteiro com só as linhas necessárias alteradas, em um único bloco de código JavaScript.',
        editor: 'Se a consulta puder reduzir, anexe a consulta corrigida inteira em um único bloco de código.',
      },
      enough: 'Se já lê só o necessário, diga apenas isso.',
      index: 'Se criar um índice reduzir, anexe esse índice em uma linha de JSON: só coleção, campos e direções.',
      indexShape:
        'Formato: {"indexes":[{"collectionGroup":"ID da coleção","fields":[{"fieldPath":"campo","order":"ASCENDING"}]}]} — order é ASCENDING ou DESCENDING; para um campo filtrado por valores dentro de uma matriz, "arrayConfig":"CONTAINS" no lugar de order.',
      sdk: 'O código é o corpo de uma função async escrita com o Firestore Node.js Admin SDK (@google-cloud/firestore).',
      code: 'Código atual:',
      query: 'Consulta:',
      request: (text: string) => `Solicitação perguntada: ${text}`,
      explain: (text: string) => `Explicação da consulta do Google: ${text}`,
      firstRun: (text: string) => `primeira execução: ${text}`,
      times: (count: number) => (count === 1 ? '1 vez' : `${n(count)} vezes`),
      sum: (label: string) => `${label} no total`,
    },
  },
}
