# Alertas do SmartWater no Telegram

O [index.mjs](index.mjs) contém o código completo da Lambda `smartwater-telegram-alert` consultada em São Paulo. Apenas o exemplo numérico do grupo no comentário foi mascarado. O comentário inicial menciona Node.js 20, mas a função publicada usa Node.js 24.x, com o manipulador `index.handler`.

## Recursos necessários

- A regra do AWS IoT Core entrega o JSON da leitura diretamente ao manipulador. O tópico utilizado é `smartwater/telemetry`. Ao recriar a integração, restrinja a origem ao dispositivo autorizado e permita que somente a regra correspondente invoque a função.
- A tabela de estado tem chave de partição `id` do tipo String. O perfil de execução da Lambda precisa de `dynamodb:GetItem` e `dynamodb:PutItem` nessa tabela. O bot usa o item `state` para a instalação atual.
- A função `measurementLimits` precisa de `dynamodb:GetItem` na tabela de medições, limitado à partição `CONFIG#aquaponia-utfpr`. A chave de ordenação é `esp32-smartwater`. Ao migrar de ambiente, ajuste o nome da tabela e as chaves no código e na política IAM.
- O bot precisa ter permissão para enviar mensagens ao grupo e a Lambda precisa alcançar a API HTTPS do Telegram.

## Variáveis de ambiente da Lambda

| Variável | Uso |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Token obrigatório do bot. Mantenha o valor na AWS. |
| `TELEGRAM_CHAT_ID` | Destino obrigatório das mensagens. Mantenha o valor na AWS. |
| `STATE_TABLE` | Tabela de estado, por padrão `SmartWaterAlertState`. |
| `COOLDOWN_MIN` | Intervalo mínimo entre alertas de um mesmo sensor, por padrão 30 minutos. |
| `SEND_RECOVERY` | Use `false` para desativar avisos de normalização. |
| `DO_CRIT`, `TURBIDITY_CRIT` | Limites de reserva de OD e turbidez, por padrão 3 mg/L e 30 NTU. |
| `PH_LOW_CRIT`, `PH_HIGH_CRIT` | Limites de reserva de pH, por padrão 5,5 e 9,5. |

Os limites do painel têm prioridade. Se o registro não existir, estiver inválido ou a consulta falhar, o bot usa os valores de reserva. Leituras ausentes não encerram um alerta.

## Manutenção

A implantação desta Lambda é separada da pilha principal. Na AWS, mantenha `index.mjs` na raiz do pacote. O código importa `@aws-sdk/client-dynamodb` e `@aws-sdk/lib-dynamodb` do ambiente Lambda. Para conferir a sintaxe sem executar a função, use `node --check backend/telegram/index.mjs` na raiz do repositório. Invocar o manipulador real pode enviar mensagens e modificar o estado dos alertas.

Não ative simultaneamente o fluxo alternativo de [alerts.py](../alerts.py) para a mesma telemetria.
