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
