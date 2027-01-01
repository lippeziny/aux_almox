# Decisões – Fase 1 (App de Almoxarifado)

Registro das decisões tomadas durante a construção, incluindo as opções padrão da seção 11 da spec.

## Spike Excel (T1)
- **fflate** (síncrono, roda no Hermes sem polyfill de `Buffer`) no lugar de ExcelJS/JSZip.
- Edição direta do XML do `.xlsx`: copia o modelo, altera apenas as células/partes necessárias e preserva estilos, mesclagens e bordas.
- Paginação: copia a aba do modelo (preservando estilos) para novas folhas (`Romaneio 2`, etc.), ajusta `F3`/nome da página e mantém a numeração de linhas; romaneio continua a coluna A (31, 32…), requisição mantém 20 linhas por página.
- Assinaturas: PNG transparente (`react-native-svg` + `toDataURL`) inserido como `twoCellAnchor` esticado em caixas fixas:
  - romaneio: A39:B39 e A41:B41;
  - requisição: A27:C27 (solicitante), D27 (autorizada por), E27:F27 (almoxarife).

## Modelo de dados
- Coluna extra `operation.stock_effect_json` guarda as alterações de estoque aplicadas (saldo antes/depois, nome do depósito) e a data de reversão, para histórico/detalhe e reversão.
- `import_log.column_mapping_json` guarda o mapeamento usado; o mapeamento também fica em `setting` (`import_mapping_stock`/`import_mapping_sap`) para a próxima importação.
- `warehouse` é única por nome (comparação sem diferenciar maiúsculas). Renomear um depósito atualiza também `origin_warehouse`/`destination_warehouse` dos rascunhos; operações já finalizadas mantêm o nome da época.
- Renomear/desativar depósito reflete nas buscas (busca faz join em `warehouse`); desativado não aparece em buscas/seleções de novos itens, mas o estoque é mantido.
- Reimportar estoque cria backup (`reason = reimport_stock`) quando já existe estoque e não apaga o histórico.

## Serviços
- Backups de estoque em JSON (`backups/stock_<timestamp>_<motivo>.json`), mantendo os 20 mais recentes (`stock_backup` + arquivo); backups de documentos gerados em `backups/` (cópia do `.xlsx`).
- Assinatura opcional para finalizar (padrão da seção 11).
- Baixa: bloqueia quantidade maior que o saldo com aviso grande no editor.
- Valores do romaneio: total por página, somando só as linhas da página (padrão da seção 11).
- Transferência: sempre saldo inteiro do item na origem; destino pode ser qualquer texto. Na requisição, se a Aplicação estiver vazia, escreve `Transf. para <destino>`.
- Transferência para destino externo: quantidade do item no estoque local vai a zero (permanece com saldo zero).
- Reversão de operação aplicada: restaura o saldo anterior (`before`) de cada alteração; se o saldo atual não for o `after` original, restaura mesmo assim e mostra aviso com o saldo encontrado.
- Cancelar operação não aplicada: só muda o status para `cancelled`. Cancelar operação aplicada pergunta se deve voltar o estoque; se voltar, gera backup antes (`revert_operation`).
- Romaneio confirmado como enviado/impresso não altera o estoque; apenas registra `stock_applied = 1` para indicar que a etapa de estoque foi concluída sem alteração.
- `stock_applied` é zerado quando a reversão é feita, para impedir dupla atualização.

## Importação
- Leitura via `expo-document-picker` (`copyToCacheDirectory: true`) + `File(uri).bytes()`.
- Sugestão de colunas por nome de cabeçalho (código, descrição, material, qtd, saldo, depósito, unidade, preço); usuário pode ajustar tudo. Código sempre lido como texto (zeros à esquerda preservados).
- Base SAP exige código e descrição; preço é opcional (aviso, não bloqueia).
- Estoque exige código, descrição, quantidade e depósito; quantidade inválida/negativa = linha ignorada.

## Navegação e UI
- React Navigation (native stack) + `react-native-screens`/`safe-area-context`; `RuntimeProvider` carrega banco, migrações e modelos na abertura.
- Tema próprio (papel osso, tinta, verde, âmbar, vermelho), alvos ≥ 56 dp, texto ≥ 18 sp, respeito a `useReduceMotion`.
- Sem chamadas de rede: nenhuma biblioteca de rede é usada; fontes do sistema.

## Pendências / limitações do ambiente
- **APK não gerado nem instalado**: ambiente sem Android SDK/emulador/EAS. Validação feita com `tsc --noEmit`, 20 testes Node e bundle Android (`expo export --platform android --no-bytecode`, 1044 módulos, modelos `.xlsx` incluídos).
- `expo export` com bytecode Hermes falha neste ambiente porque o binário `hermesc` recebe `SIGILL` (questão de CPU/ambiente); o bundle JS é gerado normalmente.
- Verificação visual/toque em aparelho Android e o critério “APK instalado e usado de ponta a ponta” (T12) ficam pendentes de um ambiente com dispositivo/emulador.

## Importação de arquivo grande e arquivo único (estoque + Base SAP)
- O leitor .xlsx passou a abrir o arquivo de forma preguiçosa: ao escolher o arquivo lê apenas `workbook.xml`/relações; cada aba é descompactada e lida só quando selecionada, em blocos assíncronos com barra de progresso (evita travar a interface em arquivos grandes, como a aba BASE SAP com ~39 mil linhas).
- O parser de células foi reescrito com varredura direta (sem regex por linha/célula), mantendo o mesmo resultado do parser anterior (validado por teste de equivalência).
- Fluxo "Importar estoque + Base SAP": quando as duas abas estão no mesmo arquivo, o app sugere automaticamente as abas ESTOQUE e BASE SAP, mapeia as colunas pelos cabeçalhos reais e importa as duas com uma única confirmação e um único backup do estoque.
- Sinônimos de cabeçalho ampliados para reconhecer `Item`, `Nº do item`, `EmEstoque`, `Descrição do item`, `Unidade de medida de compra` e `Último preço de compra`.

## Fase 1.1 – Ajustes (adendo)
- O modelo de requisição passou a ser o novo `assets/modelos/requisicao_interna.xlsx` (aba única `Requisição Interna`, 15 linhas de item, datas em `Q3`/`T3`, logotipo preservado). `ensureTemplates` restaura esse modelo ao detectar `templates_phase !== '1.1'`.
- Requisição não é mais paginada: itens acima de 15 geram linhas extras copiadas da última linha de item, deslocando rodapé, mesclagens, fórmulas e âncoras de assinatura; o logotipo original é mantido na mesma drawing. Romaneio também usa página única, com total único (`SUM` expandido) e `1 de 1`.
- **Depósitos sob responsabilidade** (`warehouse.managed`): novos depósitos entram marcados; a seleção é lembrada entre importações; busca, contagens, editor e exportação consideram apenas depósitos marcados. A seleção pode ser alterada em Configurações.
- **Transferência**: quantidade livre (`0 < qtd <= saldo`), sem exigir saldo inteiro; exige centro de custo/obra ou depósito destino; destino é opcional. Crédito no destino só ocorre para depósito gerenciado diferente da origem; destino livre/fora do controle apenas baixa a origem. Aplicação padrão vazia vira `Dep. destino: <nome>`.
- **Solicitante** (baixa/transferência) em três modos: assinatura na tela, obra/centro de custo (tabela `cost_center`, editável em Configurações) ou nome digitado. Autorizada por e Almoxarife são registrados somente por assinatura. Nomes deixam de bloquear a finalização; campos vazios geram avisos exibidos antes de gerar, permitindo continuar. Romaneio mantém nomes obrigatórios.
- **Excluir rascunho**: disponível em Início, Histórico e Detalhe, remove de verdade operação e itens; operações não-rascunho são recusadas.
- **Baixar estoque atualizado**: guarda uma cópia do arquivo original na importação (`import_log.original_file_path`), altera a quantidade apenas das linhas de depósitos gerenciados (por aba/linha de origem) e anexa linhas novas de itens criados no destino, copiando estilos da última linha. O arquivo vai para `backups/estoque/estoque_atualizado_YYYYMMDD_HHMM.xlsx`; a aba BASE SAP não é alterada.
- Validação local desta fase: `tsc --noEmit`, 26 testes Node e bundle Android (`expo export --platform android --no-bytecode`).

## Fase 1.2 – Correções e ajustes (Adendo 2)

### B1 – Geração confiável de XLSX
- A geração grava apenas as partes necessárias do `.xlsx`, preserva namespaces e o restante do arquivo original.
- Sempre remove `xl/calcChain.xml`, sua relação e o `Override` em `[Content_Types].xml`, marca `fullCalcOnLoad="1"` e garante o tipo padrão `png` em `[Content_Types].xml` quando há imagens.
- Desenhos existentes são reutilizados com novos `rId`s e IDs/names de imagem sem colisão; âncoras existentes são deslocadas ao inserir linhas.
- `src/core/xlsx/validate.ts` valida a estrutura do ZIP e dos XMLs, relações, folhas, mesclagens, desenhos, imagens e ausência de `calcChain` antes de devolver o arquivo.
- Em falha de geração, o rascunho é preservado, o usuário recebe `Não foi possível gerar o arquivo` e o detalhe técnico é salvo em `backups/logs/generation_error_<timestamp>_op<id>.log`.

### Modelo de dados – migração v3 (`phase-1-2-sites-labels`)
- Novas tabelas/colunas: `site`; `cost_center.code/description/site_id`; `warehouse.site_id/source` (`imported`/`manual`); `operation.origin_scope/header_snapshot_json`; `doc_template.header_values_json`; `custom_template`.
- Migração legada: centros de custo existentes viram obras e continuam disponíveis como centros de custo (`code = name`, vinculados à obra); `warehouse.source` existente fica `imported`; operações com `requester_mode = cost_center` viram `site`; `origin_scope` existente vira `all`; `requester_mode` legado continua aceito no domínio para compatibilidade.
- Métodos legados de centros de custo (`addCostCenter`, `listCostCenters().name`, `renameCostCenter`) foram mantidos como compatibilidade. Os modelos antigos com mapeamento fixo continuam funcionando como fallback; os modelos embutidos novos usam etiquetas.

### B2 – Obras, centros de custo e depósitos
- Nova tela `SitesScreen` (Configurações → Obras, centros de custo e depósitos) com CRUD de obra, centro de custo por obra (código + descrição opcional), vínculo/cadastro manual de depósito por obra, indicador importado/manual e responsabilidade pelo estoque.
- Exportação `obras_centros_depositos_AAAAMMDD.xlsx`, uma aba, colunas `Obra`, `Centro de custo`, `Depósitos da obra` (um depósito por obra separado por `; `), sem perder obras sem centros de custo.
- No editor de operação, sugestões de centro de custo mostram código + obra/descrição e priorizam a obra do solicitante; texto livre continua permitido. Destino de transferência/romaneio sugere todos os depósitos, priorizando os da obra do solicitante e mantendo texto livre para transferência. Ao escolher centro de custo ligado a uma obra e com solicitante vazio, aparece o atalho `Definir solicitante como <obra>`.
- No fechamento, o modo solicitante `Escolher obra` usa a lista de obras cadastradas; obras legadas no modo `cost_center` são normalizadas para `site`.

### B3 – Origem “Todos” e depósito por linha
- O seletor de origem ganhou `Todos` como padrão (`originScope = 'all'`), além dos depósitos sob responsabilidade. `Todos` busca em todos os depósitos gerenciados e mostra o nome do depósito no resultado/linha; cada linha guarda seu `warehouseId`.
- Em origem específica, a busca continua limitada àquele depósito. A baixa/transferência aplica o estoque pelo depósito de cada linha; o resumo/fechamento e a descrição exibem o depósito de cada linha (ou `Todos os depósitos`).
- `{deposito_origem}` usa os depósitos realmente usados nas linhas, separados por ` / ` (ou o depósito emissor informado).

### B4 – Modelos personalizados com etiquetas
- Motor em `src/core/xlsx/labels.ts`: procura etiquetas em todas as abas/células; normaliza maiúsculas/minúsculas, acentos, espaços, hífens e aliases (`qtd/quantidade`, `und/unidade`, `cod/código`, `desc/descrição`, `cc/centro_custo`, `valor_total/total`, `data_revisao→data_emissao`, etc.); preenche cabeçalho, operação, nomes/assinaturas e linhas de item.
- Linhas de item seguem a ordem do modelo; ao faltar linhas, clona a última linha com formato, mesclagens, altura, fórmulas e âncoras deslocadas; ao sobrar, deixa as linhas restantes vazias; nunca reduz o modelo. Números (`{item}`, `{qtd}`, `{preco_unit}`, `{preco_total}`, `{total}`) são gravados como números respeitando o estilo da célula. Fórmulas existentes são preservadas e têm intervalos ajustados.
- Assinaturas: imagem centralizada em ~90% da célula/área mesclada, sem distorcer (âncora com proporção preservada), com a etiqueta removida; se houver linha de `____`, os sublinhados permanecem e a imagem fica sobre eles. No modo texto/obra do solicitante, o texto substitui os sublinhados, fica centralizado e a fonte reduz até caber (mínimo 8 pt).
- Etiqueta vazia ou desconhecida deixa a célula vazia; nenhum `{...}` de etiqueta permanece no arquivo final. Etiquetas de cabeçalho: `{codigo_formulario}`, `{revisao}`, `{data_emissao}` (alias `{data_revisao}`), com valores padrão iniciais: romaneio `FOR ALM 012`/`001`; requisição `FOR ALM 01`/`000`/`12/07/2025`.
- Se o modelo não tiver configuração de página, o arquivo gerado sai em A4 com `fitToWidth="1"` e `fitToHeight="0"`, preservando a orientação existente; `sheetPr/pageSetUpPr fitToPage` também é garantido.
- Valores de cabeçalho são editáveis por modelo em Configurações → Modelos → Cabeçalho do formulário; cada operação guarda uma cópia em `header_snapshot_json` ao finalizar. A tela de Modelos oferece importar/adicionar modelo personalizado com escolha de tipo, análise de etiquetas reconhecidas/desconhecidas (com sugestão), avisos de ausência de tags de item e célula pequena para assinatura, teste com dados de exemplo que abre o arquivo, salvar/ativar/excluir/restaurar, baixar exemplos com etiquetas e tela `Lista de etiquetas` com copiar.
- Modelos embutidos convertidos para etiquetas: `assets/modelos/requisicao_interna_etiquetas.xlsx` e `assets/modelos/romaneio_fora_de_estoque_etiquetas.xlsx`; exemplos `exemplo_requisicao_com_etiquetas.xlsx` e `exemplo_romaneio_com_etiquetas.xlsx`. O runtime restaura os modelos novos na fase `templates_phase = 1.2`.

### Testes e validação
- Novos testes em `tests/fase12.test.ts`: migração v3 com dados legados e compatibilidade, CRUD de obras/centros/depósitos/exportação xlsx, motor de etiquetas (aliases, avisos, rolagem de linhas, números, assinaturas, fontes, página, ausência de etiquetas remanescentes), finalização com etiquetas + snapshot + aplicação de estoque por linha + log de erro técnico e modelos embutidos.
- Suíte completa Node (`node --import tsx --test tests/*.test.ts`) com 31 testes passando e `npx tsc --noEmit` sem erros; verificações de build/bundle Android conforme ambiente disponível.

## Fase 1.3 – Assinaturas, nomes e tela de etiquetas (Adendo 3)

### C1 – Assinatura na tela
- A tela de assinatura passou a ser um modal de tela cheia sem rolagem (`gestureEnabled: false`), com bloqueio de rolagem/gestos enquanto o dedo ou caneta está sobre o canvas.
- O traço termina na borda quando sai da área e recomeça ao entrar novamente; nada é desenhado fora da área e a tela não rola.
- Botões grandes: `Concluir`, `Limpar`, `Desfazer último traço` e `Cancelar`; cada traço é mantido separado para permitir desfazer.
- No desenho, o PanResponder captura o toque no início e recusa liberação para a rolagem (`onPanResponderTerminationRequest: false`); no WebView, o canvas usa `touch-action: none` e `overscroll-behavior: none`.

### C2 – Nomes e regras de finalização
- Modos do solicitante: **Pessoa** (`requesterMode = 'signature'`) exige nome legível **e** assinatura; **Obra** (`requesterMode = 'site'`) exige a obra escolhida/cadastrada. O antigo `text`/`cost_center` é normalizado para `signature`/`site`.
- **Autorizada por** é opcional: aceita nome e/ou assinatura, inclusive vazia.
- **Almoxarife** exige ao menos um: nome digitado ou assinatura.
- Erros exatos: `Solicitante: falta o nome.`, `Solicitante: falta a assinatura.`, `Solicitante: falta a obra.`, `Almoxarife: falta o nome ou a assinatura.`
- A assinatura do solicitante não apaga mais o nome digitado (`saveOperationSignature` preserva `requesterName`).
- Novo campo `Seu nome (almoxarife)` em Configurações (`setting user_name`) pré-preenche o nome do almoxarife nas operações; o valor é editável por operação.
- A tela de fechamento mostra primeiro o campo de nome e logo abaixo o botão grande `Assinar` para solicitante (Pessoa), autorizada por e almoxarife. No modo Obra, o solicitante escolhe uma obra cadastrada ou cadastra uma nova.
- `operationWarnings` deixou de gerar avisos de campos opcionais; as regras obrigatórias ficam em `validateForFinalize`.

### C3 – Etiquetas de nome e posição das assinaturas
- Novas etiquetas: `{solicitante_nome}`, `{autorizador_nome}` e `{almoxarife_nome}`. Elas substituem apenas a etiqueta, preservando o rótulo `Nome legível:`; no modo Obra, `{solicitante_nome}` fica vazio. `{solicitante}`, `{autorizador}` e `{almoxarife}` continuam recebendo a imagem da assinatura (e `{solicitante}` recebe o texto da obra no modo Obra).
- Migração v4 (`phase-1-3-signatures-layout`) adiciona `signature_boxes_json` em `doc_template` e `custom_template`.
- A posição de cada assinatura é guardada por etiqueta (`solicitante`, `autorizador`, `almoxarife`, `entregue_por`, `retirador`) como caixa percentual `{xPct, yPct, wPct, hPct}` dentro da célula/área mesclada da etiqueta, com padrão centralizado em 90% (`5,5,90,90`). A imagem é ajustada sem distorcer dentro dessa caixa.
- Nova tela `SignatureLayout` (Configurações → Modelos → `Ajustar posição das assinaturas` e por modelo personalizado em `Posição`) lista cada etiqueta encontrada, mostra a prévia na proporção real da célula, permite arrastar a caixa ou ajustar X/Y/Largura/Altura, restaurar o padrão e salvar no modelo ativo ou personalizado. A posição salva vale para todas as ocorrências da mesma etiqueta.
- Os modelos embutidos e exemplos de requisição foram atualizados para usar `{solicitante_nome}`, `{autorizador_nome}` e `{almoxarife_nome}` na linha `Nome legível`, mantendo as células de assinatura com `{tag}` e sublinhados.
- O runtime restaura os modelos embutidos na fase `templates_phase = 1.3`.

### C4 – Tela de etiquetas disponíveis
- `LabelsListScreen` foi reescrita: grupos `Cabeçalho do formulário`, `Operação`, `Itens`, `Assinaturas e nomes` e `Totais`; cada etiqueta mostra descrição, exemplo e botão `Copiar`.
- Inclui mini-planilha de exemplo com uma linha completa de itens e a linha de assinaturas/nomes. `Ver exemplo` executa a sequência destacar etiqueta → indicador de reconhecimento → substituir pelos valores de exemplo; `Repetir` refaz. Com redução de movimento ativa, mostra apenas o antes e o depois, sem animação.
- A tela é acessível por Configurações → Modelos → `Etiquetas disponíveis` e também dentro do diálogo de importação/análise de modelo.

### Testes e validação
- Novos testes em `tests/fase13.test.ts`: schema v4 e persistência de `signature_boxes_json` em modelo ativo/personalizado, regras C2 (pessoa/obra/almoxarife/autorizada opcional), preservação do nome ao assinar, etiquetas de nome em modo Pessoa/Obra e caixa de assinatura personalizada alterando a âncora/extensão da imagem no XLSX.
- Suíte completa Node (`node --import tsx --test tests/*.test.ts`) com 36 testes passando e `npx tsc --noEmit` sem erros. O APK de teste (U5) não pôde ser gerado neste ambiente por ausência do projeto Android nativo, `adb` e SDK Android.

## Atualização automática via GitHub Releases

- O app Android verifica a cada abertura a release prévia `apk-latest` em `https://api.github.com/repos/lippeziny/aux_almox/releases/tags/apk-latest` (a release estável `latest` não é usada porque a distribuição é uma prerelease).
- A release publica o APK com nome fixo `almoxarife-latest.apk`; o corpo traz `Versão: 1.0.<run> · Build: #<1000+run>` e o commit. O workflow estampa `expo.version`, `android.versionCode` e `expo.extra.buildCode` com o mesmo build antes do `expo prebuild`, e atualiza a release `apk-latest` a cada push em `main`/`master` (assets antigos removidos).
- `src/core/update.ts` faz o parse puro da release (aceita release legada com `Build: #7` entre crases, escolhe `almoxarife-latest.apk` e ignora rascunhos/sem APK) e compara `build` (ou versão como fallback).
- `src/services/updater.ts` resolve o build instalado por `expo.extra.buildCode`, depois `android.versionCode`; só roda em Android fora do Expo Go. Quando há build maior, baixa o APK para o cache (`expo-file-system/legacy`), converte para `content://` e abre o instalador do sistema via `expo-intent-launcher` (`ACTION_VIEW`, `application/vnd.android.package-archive`, flags de permissão temporária + nova tarefa). O Android exige confirmação do usuário e permissão de instalar apps desconhecidos; falhas de rede são silenciosas para não incomodar no uso offline.
- `App.tsx` dispara a verificação uma vez na montagem e mostra um overlay com progresso enquanto baixa/abre o instalador; erro após achar atualização mostra um alerta explicando a permissão/instalação.
- `app.json` declara `INTERNET` e `REQUEST_INSTALL_PACKAGES` e `extra.buildCode = 1` para builds locais. `expo-constants` passou a dependência direta (`~58.0.16`, mesma versão já presente no lock).
- Primeira instalação desta versão com atualizador precisa ser manual (o APK antigo não tinha o código); depois dela, cada abertura busca e instala builds mais novos publicados pela CI.
- Testes puros em `tests/update.test.ts`: parse de release com versão/build, release legada com crase, escolha de APK canônico, rejeição de release inválida e comparação de build/versão.

## Adendo 4 – Tela de Documento estilo SAP (Fase 1.4)

### Tela única e navegação
- `DocumentScreen` substitui `OperationEditorScreen`, `ClosingScreen` e `OperationDetailScreen` (arquivos removidos). A rota `Operation` abre a Tela de Documento; um rascunho é editável e finalizado/enviado/impresso/estornado abre em modo exibição. `Result` continua separado para o pós-finalização.
- A folha fiel ao arquivo (etapa 2, `cellMap`/`SheetRenderer`) fica para entrega separada, conforme o padrão da spec (§12).
- Layout de colunas e campos derivado das etiquetas do modelo ativo via `analyzeTemplate` + `documentLayout.deriveDocumentLayout`, com fallback pelo tipo. O modelo é lido ao abrir a tela; se ausente/corrompido, cai no padrão do tipo.

### Estrutura e tabela
- Barra superior fixa: título `Baixa · Rascunho` / `Baixa · BX-2026-000123` (também `Transferência · …` e `Romaneio · …`), indicador `Salvo`/`Salvando…` para rascunho e menu (Item manual no romaneio, Consulta de estoque, Excluir rascunho).
- Barra de ações: `Verificar` e `Finalizar` no rascunho; `Compartilhar`, `Ver arquivo` e `Estornar` em modo exibição.
- Tabela com `#` e `Descrição` fixas à esquerda e demais colunas em rolagem horizontal; zoom por pinça (0,75× a 1,6×) que escala larguras, altura de linha e fontes; funciona no celular deitado.
- Cabeçalho e rodapé da tabela com linhas em branco permitidas: linhas em branco não acendem semáforo, são ignoradas por `checkDocument`/`validateForFinalize` e removidas/renumeradas em `finalizeOperation`.
- `Aplicar a todas as linhas` aparece ao editar o Centro de custo em transferência.

### Semáforo, barra de status e Verificar
- Semáforo por linha em `#`: vermelho para erro, amarelo para aviso, nenhum para linha em branco.
- Barra de status fixa acima da barra de edição/linhas com ícone e cor (erro/aviso/ok/info): mostra o problema da célula selecionada, o saldo `Saldo X UN em <depósito>` (ou preço no romaneio), resumo de seleção múltipla e resumo do documento (`N pendências para finalizar.` / `Tudo certo para finalizar.`).
- `Verificar` lista todas as pendências (`checkDocument`); tocar em uma leva à célula/campo alvo. `Finalizar` roda a verificação e, havendo erro, abre a lista em vez de finalizar.

### Nomes, assinaturas e finalização
- Nomes e assinaturas no rodapé da folha em áreas de toque separadas (≥56 dp); solicitante Pessoa/Obra (Pessoa exige nome + assinatura; Obra escolhe ou cadastra obra, com chips). Almoxarife pré-preenchido por `user_name`. Romaneio usa `Entregue por` / `Retirado por`.
- Número do documento (`BX-`/`TR-`/`RM-AAAA-NNNNNN`) é atribuído no `Finalizar`; o ano vem da data da operação. Rascunho não tem número. Relatórios de erro não consomem sequência.
- `Estornar` substitui `Cancelar` na ação de cancelamento; histórico e selos mostram `Estornado`. O comportamento de reverter estoque é o mesmo de antes.

### Romaneio e itens
- Item só da Base SAP (`source = 'sap'`) só é permitido em romaneio; em baixa/transferência é erro de linha. No romaneio, item manual é permitido pelo menu (`Item manual`) e o preço vem da Base SAP (editável). Código sem correspondência no estoque gera `Item não encontrado no estoque`; no romaneio a lupa/consulta procura na Base SAP ou permite digitação manual.
- Lupa em Código/Descrição abre a busca avançada (estoque local ou Base SAP, com filtro de depósito) e devolve o item à célula. Ao escolher sugestão, Descrição/Und/Preço/Saldo são preenchidos e o foco vai para Qtd.
- Linha em branco no fim + `＋ Linha`; ações de linha: Duplicar, Inserir acima, Inserir abaixo, Mover ↑/↓, Excluir (com desfazer de 6 s).
- Excluir rascunho direto pela Tela de Documento e pelo Histórico (toque longo em rascunho).

### Histórico
- `HistoryScreen` virou tabela ordenável (Nº, Tipo, Data, Status, Itens, Solicitante/Obra; toque no título alterna crescente/decrescente) com filtros de tipo, status, período e busca por número (`documentNumber`), filtro rápido `Pendentes` e selo `Estornado`. Abrir leva à Tela de Documento em modo exibição. Helpers puros em `src/core/history.ts`.

### Consulta de estoque e Valores padrão
- Botão `Consulta de estoque` no Início: busca item e agrupa o saldo por depósito (só os sob responsabilidade via `repo.searchStock`), tocar abre os dados da Base SAP (descrição, unidade, preço). Componente `StockConsultModal`/`consult.ts`.
- Configurações → `Valores padrão`: depósito de origem (`default_origin_scope`: `all` ou id do depósito), unidade padrão (`default_unit`) e centro de custo padrão opcional (`default_cost_center`). Aplicados em `createOperationWithDefaults` e nas linhas novas da Tela de Documento; o depósito de origem não é aplicado a romaneio. Trocar o depósito de origem no documento não limpa os itens (apenas a consulta de saldo é atualizada).

### Dependências e testes
- `jszip` removido de `package.json` e `package-lock.json` (o projeto usa `fflate`).
- Novos testes em `tests/fase14.test.ts`: layout/numeração/migração v5, etiqueta `{numero_documento}`, semáforo e Verificar, ordenação/filtros do histórico, agrupamento da consulta de estoque e aplicação dos valores padrão.
- Suíte completa (`npx tsx --test tests/*.test.ts`) com 59 testes passando e `npx tsc --noEmit` sem erros. O APK de teste continua dependendo da CI (sem projeto Android nativo/SDK neste ambiente).

### Ajustes pós-entrega (teclado, centros de custo, arquivo)
- `KeyboardAvoidingView` com `behavior="padding"` também no Android (edge-to-edge não redimensiona a janela); ao abrir o teclado, a tabela rola até a célula selecionada.
- Teclado numérico: `code` usa `number-pad`; `quantity` e `unitPrice` usam `decimal-pad`.
- Centro de custo: ao focar a célula já aparece a lista do setup (até 12, rolável); digitar filtra por código ou nome com o melhor match no topo (código exato > prefixo > trecho > nome); Enter/OK escolhe a primeira sugestão; a coluna grava/sempre mostra o código (`resolveCostCenterValue` converte nome exato para o código; texto livre é preservado). "Aplicar a todas as linhas" também resolve nome → código.
- Enter/OK na barra de edição: com sugestões visíveis, escolhem a primeira; sem sugestões, Enter avança e OK fecha.
- Pasta do app: `documentos/` na raiz do armazenamento privado, com `documentos/rascunhos/` (snapshot JSON a cada salvamento de rascunho) e `documentos/realizadas/` (cópia do xlsx ao finalizar). Nome padrão `tipo_assunto_id_data.ext` (`baixa|transferencia|romaneio`), assunto = slug do solicitante/obra, senão destino, primeiro item, depósito de origem, senão `documento`. Ao finalizar/excluir/estornar, a cópia de rascunho é limpa; assunto alterado apaga a cópia antiga do mesmo id. Código em `src/core/costCenter.ts`, `src/core/text.ts` (`slugify`) e `src/services/docArchive.ts`; testes em `tests/ajustes.test.ts`.

### Barras de navegação (insets inferiores)
- `SheetModal` aplica `insets.bottom` no corpo e no rodapé (folhas de seleção, data, nomes, assinatura, verificar, consulta de estoque).
- `Dialog` respeita `insets.top`/`insets.bottom` no contêiner.
- `KeyboardAvoidingView` do `Screen` usa `behavior="padding"` também no Android (formulários das Configurações/Importação/Posição de assinatura).

### Configuração inicial (Setup) e apelidos de depósito
- No primeiro uso o app abre a rota `Setup` enquanto o setting `initial_setup_done` não for `'1'`. Passos (`src/core/setup.ts`, `src/screens/SetupScreen.tsx`): Boas-vindas (com "Configurar depois" → Início, setup fica pendente e o Início mostra o card "Configuração inicial pendente") → Seu nome (obrigatório, grava `user_name`) → Assinatura padrão (opcional) → Estoque e depósitos (obrigatório: importar planilha ou cadastrar depósito manual, marcar ao menos um "sob minha responsabilidade", cada um com apelido único, e escolher o depósito de origem padrão) → Obras (opcional, cadastro rápido + atalho para `Sites`) → Base SAP (opcional) → Modelos Excel (status + atalho) → Valores padrão (`default_unit`, `default_cost_center`) → Revisão e "Concluir configuração" (grava `initial_setup_done = '1'` e vai ao Início). Configurações ganhou "Rodar configuração inicial" (abre `Setup` com `fromSettings`).
- Assinatura padrão do almoxarife: PNG em `signatures/almoxarife_padrao.png`, setting `default_clerk_signature`. `SignatureScreen` ganhou o modo `defaultSignature` (sem operação) e grava por `saveDefaultClerkSignature`; `createOperationWithDefaults` aplica `signatures.clerk` nas novas operações quando o arquivo existe. O arquivo é compartilhado: `removeOperationSignature`, `deleteDraftOperation` e `clearDefaultClerkSignature` nunca o apagam enquanto houver operação referenciando.
- Apelido de depósito: migração v6 adiciona `warehouse.nickname` (vazio por padrão). `Repo.addWarehouse` aceita `nickname` e há `setWarehouseNickname`; `warehouseLabel` (apelido ou nome) é usado em chips/listas; `searchStock` devolve `COALESCE(NULLIF(nickname,''), name)` em `warehouseName`, então buscas e consultas mostram o apelido. Editável em Configurações → Depósitos e no passo de estoque do Setup.

### Releases versionadas no GitHub (APK por versão)
- O workflow `Build APK Android` agora publica, a cada push em `main`/`master`/`workflow_dispatch`, uma release versionada com tag `v${APP_VERSION}` (`1.0.<run>`), nome `Almoxarife v<versão>`, asset `almoxarife-v<versão>.apk` e `make_latest: true`; continua atualizando a prerelease `apk-latest` com `almoxarife-latest.apk` para aparelhos com atualizador antigo. O evento `release` usa a tag do evento como versão (sem o `v`) e anexa `dist/*.apk`. O corpo da release mantém `Versão: … · Build: #… · Commit: …`.
- O atualizador (`src/services/updater.ts`) consulta `releases/latest` e cai para `releases/tags/apk-latest` se a última release não tiver APK ou falhar. `parseGithubRelease` lê versão/build do corpo, do nome da release ou da tag `vX.Y.Z`.
