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
