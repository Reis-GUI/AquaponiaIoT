# Configuração de medições pelo painel

O painel, a API e o firmware trabalham com a configuração atual e a última confirmação do ESP32. Consulte o [README](../README.md) para instalação e publicação.

## Uso da interface

O botão **Configurar parâmetros de medição** fica entre “Última leitura” e os cartões de sensores. Ele abre um diálogo modal: o fundo escurece, fica bloqueado para cliques e sai da navegação por teclado. O formulário possui rolagem própria; o cabeçalho com **×** e o rodapé com **Salvar configurações**, à direita, permanecem acessíveis.

Ao clicar no **×** ou pressionar Escape, a janela oferece **Salvar configurações**, **Sair sem salvar** e **Continuar editando**. Clicar fora da janela não a fecha. Um erro de validação ou de gravação mantém os dados digitados no formulário.

As configurações incluem:

- Aquisição/envio do ESP32: de 5 segundos a 24 horas, com valor e unidade de tempo. O mínimo reserva tempo para as conversões das sondas.
- Atualização do painel: de 1 segundo a 1 hora.
- Prazo para indicar telemetria desatualizada: de 1 segundo a 7 dias. O prazo efetivo nunca é menor que o maior intervalo de envio conhecido, acrescido de uma margem: o maior entre 60 segundos, duas consultas do painel e 10% do intervalo de envio. Enquanto uma mudança estiver pendente, considera também o intervalo anteriormente confirmado pela placa.
- Limites de atenção e crítico de OD; limites inferiores e superiores de atenção e crítico de pH; limite de atenção de TDS; limites de atenção e crítico de turbidez.
- Duas referências de pH e as tensões correspondentes, em mV; tensão e temperatura de referência de OD.

O painel diferencia configuração salva na nuvem e configuração confirmada pelo ESP32. Salvar com a placa desconectada mantém a configuração pendente. Alterações de calibração afetam as próximas leituras, sem recalcular ou sobrescrever o histórico.

Os valores iniciais refletem os arquivos locais: envio de 30 segundos, consulta de 10 segundos, prazo de 1 hora, referências de pH de 7/2211,2 mV e 4/2353 mV, e referência de OD de 193,7 mV a 23,94 °C. **Conferir esses valores com a versão instalada e os registros de calibração antes do primeiro envio remoto.**

## Contrato da API

As rotas usam a autenticação Cognito existente:

- `GET /settings`: retorna `version`, `settings`, `canEdit`, `reported`, `deviceSynced` e `device`.
- `POST /settings`: recebe `{"baseVersion": 0, "settings": {...}}`, incluindo todos os parâmetros. Valida os dados e grava uma nova versão com condição de concorrência. Responde 409 se outra sessão tiver atualizado os parâmetros.

Visitantes consultam os parâmetros. Operadores e administradores também podem gravá-los. A API lê o vínculo `MEMBERSHIP` e o perfil em `ROLES#<local>`, com chave de ordenação igual ao identificador Cognito. Na ausência de perfil explícito, o vínculo legado `CONFIG_ACCESS` concede edição. O valor `role=owner` nesse vínculo protege os administradores iniciais, independentemente do perfil comum.

Somente administradores acessam `GET /users` (lista paginada do local) e `POST /users` (alteração individual com `id`, `role` e `previous`). A API confere o perfil anterior e impede alterar a própria conta e os administradores protegidos. Para mudar perfis, prefira **Gerenciar usuários**. Não execute `grant-config` sobre um administrador inicial, pois esse comando substitui o item de acesso legado.

No DynamoDB, a configuração desejada usa `pk=CONFIG#<local>` e `sk=<dispositivo>`, com versão, parâmetros, data e operador da atualização. A confirmação da placa usa uma linha separada `CONFIG_STATE#<local>`. O estado do ESP32 só é considerado sincronizado quando a versão e os valores de hardware correspondem aos desejados.

## Comunicação com o ESP32

Para a instalação atual, os tópicos de configuração são:

```text
smartwater/v2/aquaponia-utfpr/esp32-smartwater/config/set
smartwater/v2/aquaponia-utfpr/esp32-smartwater/config/get
smartwater/v2/aquaponia-utfpr/esp32-smartwater/config/state
```

O servidor envia no tópico `set` um comando compacto, versionado:

```text
SW1,versao,intervalo_ms,pH_ref1,pH_mV1,pH_ref2,pH_mV2,OD_mV,OD_temperatura_C
```

O firmware rejeita mensagens incompletas, valores inválidos, versões antigas e alterações conflitantes na mesma versão. Grava a configuração completa em um único valor NVS e só confirma depois de a escrita ter sucesso. Mensagens repetidas com a mesma configuração não causam novas gravações.

A placa solicita a configuração ao conectar e periodicamente a cada minuto; publica também sua configuração aplicada. Isso permite recuperar uma alteração salva enquanto a placa estava offline ou uma publicação de comando perdida. O LED continua com seu canal separado. O processamento MQTT e o filtro de OD seguem funcionando entre os ciclos de aquisição, mesmo com envio a cada 24 horas.

A regra `LegacyAquaponiaRule` mantém o tópico `smartwater/telemetry` com verificação do cliente e do vínculo do certificado. A regra `IoTRule` aceita também telemetria no formato `smartwater/v2/<local>/<dispositivo>/telemetry`.

## Alertas do Telegram

A Lambda Node.js `smartwater-telegram-alert` usa a função `measurementLimits` em [index.mjs](../backend/telegram/index.mjs) para obter os limites críticos de OD, pH e turbidez a cada leitura. A função mantém as regras de repetição e recuperação do bot. Se não conseguir ler a configuração, usa os valores originais. O nome da tabela no auxiliar corresponde à instalação atual e precisa ser ajustado em outra pilha.

A alternativa Python em `backend/alerts.py` inclui níveis de atenção e TDS. Ela permanece desativada com `TelegramSecretArn` vazio. Evite ativar dois fluxos de alerta para a mesma leitura.

## Acessos para manutenção

| Ambiente | Acesso necessário | Objetivo |
| --- | --- | --- |
| AWS / identificação | Sessão autenticada na conta correta; consulta aos recursos existentes | Conferir API, tabelas, funções, tópicos e certificados realmente em uso |
| AWS / API e persistência | CloudFormation, Lambda, API Gateway, DynamoDB e permissões dos papéis envolvidos | Publicar rotas, persistência e sincronização |
| AWS IoT Core | Configurar regras e permissões do certificado do ESP32 | Receber comandos e enviar solicitações/confirmações |
| AWS / Telegram | Consultar a Lambda/regra existente e sua configuração; acesso ao segredo, se adotado | Fazer o bot respeitar os novos limites sem duplicar alertas |
| ESP32 | Placa conectada por USB e porta serial disponível | Compilar, gravar uma vez e executar os ensaios |
| Calibração física | Sondas, soluções/condições de referência e medições aferidas | Confirmar as referências de pH e OD |
| Netlify | Sessão da equipe já utilizada no deploy anterior | Publicar os novos arquivos do painel após integrar a API |

Não é necessário enviar senhas, tokens de bot ou chaves privadas pelo chat. Pode-se utilizar sessões autenticadas e as credenciais já configuradas nos serviços.

## Implantação

`backend/manage.py` inclui `grant-config EMAIL` para autorizar um operador e `bind-config CAMINHO_CERTIFICADO` para vincular os tópicos de configuração ao certificado existente. O vínculo adiciona uma política específica, preservando as políticas de telemetria e LED; não cria novo certificado.

O comando `template` gera a infraestrutura a partir de `template.yaml` e dos módulos Python, incluindo os auxiliares compartilhados. `cloudformation.yaml` foi atualizado pelo mesmo gerador.

Como o template gerado ultrapassa 51.200 bytes, `deploy` aceita `--template-bucket` com um bucket privado de artefatos. O bucket não deve ser o conteúdo público do site. O parâmetro opcional `--telegram-secret-arn` habilita a nova integração Telegram após a revisão do fluxo existente. O comando de deploy já existente também publica o painel no S3/CloudFront; conferir os recursos e essa opção antes de executá-lo no ambiente que usa Netlify.

Exemplos de comandos, a executar apenas com a instalação identificada e credenciais locais configuradas:

```powershell
python backend/manage.py template
python backend/manage.py --stack NOME_DA_STACK deploy DOMINIO_COGNITO --template-bucket BUCKET_PRIVADO_DE_ARTEFATOS
python backend/manage.py --stack NOME_DA_STACK grant-config EMAIL_DO_OPERADOR
python backend/manage.py --stack NOME_DA_STACK bind-config CAMINHO_DO_CERTIFICADO_PUBLICO
```

É possível implantar primeiro a API, depois conferir as permissões e gravar o firmware. Só então publicar os novos arquivos web e realizar a primeira configuração. O certificado da instalação atual já tem os tópicos de configuração na política do dispositivo. Não é preciso vinculá-lo novamente.

## Roteiro de aceitação em campo

1. Conferir a versão gravada, as referências de calibração e o vínculo do certificado.
2. Abrir a janela com uma conta autorizada, salvar envio de 5 minutos e aguardar confirmação da placa.
3. Observar registros novos com intervalo próximo de 300 segundos.
4. Alterar para 10 minutos e conferir registros novos com intervalo próximo de 600 segundos. Usar vários registros; o navegador consultar a API com outra frequência não prova mudança no ESP32.
5. Reiniciar a placa e verificar persistência dos parâmetros e retomada da comunicação.
6. Salvar com a placa desconectada, confirmar o estado pendente e verificar aplicação após reconexão.
7. Testar os limites com dados controlados identificados como simulação, conferindo painel e Telegram. Testar também ausência de leitura e retorno real à faixa esperada.
8. Aferir as sondas com referências físicas e conferir as próximas leituras após modificar os pontos pelo painel.
