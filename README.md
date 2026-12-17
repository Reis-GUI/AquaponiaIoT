# SmartWater • Monitoramento de aquaponia com IoT

Projeto da Universidade Tecnológica Federal do Paraná (UTFPR). O ESP32 mede as condições da água e do ambiente, registra leituras no cartão SD e envia dados à AWS. O [painel SmartWater](https://smartwater-iot.netlify.app/) permite consultar o histórico, comparar sensores e ajustar as medições conforme o perfil da conta.

## O que precisa estar funcionando

| Objetivo | Requisitos |
| --- | --- |
| Consultar o histórico existente | Navegador com internet, painel publicado, conta vinculada ao local e serviços AWS ativos. A placa pode estar desligada. |
| Receber novas leituras | ESP32 com firmware, alimentação, sensores, RTC DS3231, cartão SD, Wi-Fi de 2,4 GHz com internet e certificado autorizado no AWS IoT Core. |
| Alterar parâmetros | Conta de operador ou administrador. A nuvem salva os dados mesmo com a placa offline. A placa precisa se reconectar para aplicar o intervalo e a calibração. |
| Receber alertas pelo Telegram | Regra do IoT Core, Lambda de alertas, tabela de estado e bot configurados. O painel pode estar fechado. |
| Compilar e gravar o ESP32 | PlatformIO, credenciais locais e cabo USB de dados. O computador pode ser desconectado depois da gravação, mantendo a alimentação da placa. |

O painel é estático. O uso normal dispensa servidor local, Node.js, Python, VS Code e acesso ao console da AWS. O navegador carrega o Chart.js pelo CDN jsDelivr.

## Painel e permissões

- Ao selecionar um sensor, o painel preenche o primeiro gráfico com espaço ou cria outro. Cada gráfico admite dois sensores, com escalas e unidades independentes à esquerda e à direita. O eixo horizontal mostra o tempo.
- O painel oferece filtros de período, exportação CSV, temas claro e escuro e indicação de leituras ausentes ou desatualizadas.
- **Configurar parâmetros de medição** reúne intervalos, limites de alerta e referências de calibração de pH e oxigênio dissolvido (OD). Os valores iniciais são 30 segundos entre envios, 10 segundos entre consultas e 1 hora para sinalizar atraso.
- **Gerenciar usuários** permite pesquisar por e-mail e mudar o perfil de contas do mesmo local. A API valida as permissões. Os dois administradores iniciais são protegidos e ninguém pode alterar o próprio perfil pelo painel.

| Perfil | Consultar dados e parâmetros | Salvar parâmetros | Gerenciar usuários |
| --- | :---: | :---: | :---: |
| Visitante | Sim | Não | Não |
| Operador | Sim | Sim | Não |
| Administrador | Sim | Sim | Sim |

O comando do LED tem autorização independente (`LED_ACCESS`). Ao salvar parâmetros, o sistema substitui a configuração desejada e mantém separadamente a última confirmação da placa. A revisão interna evita conflitos e comandos antigos. Não há histórico de versões de configuração. O histórico de medições é preservado.

## Arquitetura

```text
Sensores → ESP32 ┬→ cartão SD (/data.csv)
                 └→ MQTT/TLS → AWS IoT Core ┬→ Lambda Ingest → DynamoDB
                                            └→ Lambda de alertas → Telegram

Painel (Netlify) → Cognito → API Gateway → Lambda Read ↔ DynamoDB
                                                  └→ IoT Core → ESP32
ESP32 → IoT Core → Lambda ConfigSync ↔ DynamoDB
```

A instalação atual usa a pilha `smartwater-v2` em `sa-east-1`. A placa publica em `smartwater/telemetry` e recebe configurações em `smartwater/v2/aquaponia-utfpr/esp32-smartwater/config/set`. Os tópicos irmãos `get` e `state` servem para solicitar a configuração e informar o estado aplicado.

A função Node.js `smartwater-telegram-alert` consulta os limites críticos de OD, pH e turbidez. Na falta de configuração, usa os limites originais do bot. O TDS gera indicação de atenção no painel. A sonda de turbidez está desativada no firmware e o valor é enviado como `null`. A vazão aparece na telemetria da nuvem, mas não no CSV do cartão.

Consulte [Configuração das medições](docs/configuracao-medicoes.md) para detalhes da API, sincronização e calibração.

## Como atualizar cada parte

### Painel no Netlify

Para mudar apenas a interface, publique o conteúdo de [smartwater_dashboard](smartwater_dashboard/). O ZIP deve conter `index.html`, `css/` e `js/` diretamente na raiz. Para gerar o pacote no PowerShell a partir da raiz deste repositório, execute

```powershell
New-Item -ItemType Directory -Force output/deploy | Out-Null
Compress-Archive -Path smartwater_dashboard/index.html,smartwater_dashboard/css,smartwater_dashboard/js -DestinationPath output/deploy/smartwater-painel.zip -Force
```

Encaminhe somente `smartwater-painel.zip` ao responsável pela publicação. O arquivo `js/config.js` contém os endereços públicos da API e do Cognito e o identificador público do cliente. Se o domínio mudar, ajuste também os URLs de retorno e saída do Cognito e as origens CORS da API em `backend/template.yaml`. Abrir o HTML diretamente do disco não completa a autenticação.

### ESP32 com PlatformIO

A placa usa o ambiente `esp32dev`, Arduino e a plataforma `espressif32@6.12.0`. O PlatformIO instala as bibliotecas declaradas em [platformio.ini](SmartWater_v5/platformio.ini).

| Componente | GPIO |
| --- | --- |
| RTC DS3231 | SDA 16, SCL 17 |
| Cartão SD | SCK 18, MISO 21, MOSI 19, CS 5 |
| DHT11 (temperatura e umidade do ar) | 15 |
| DS18B20 (temperatura da água) | 14 |
| TDS, pH e OD | 34, 36 e 33, respectivamente |
| Vazão e turbidez | 35 e 32, respectivamente |
| LED | 13 |

**O firmware atual interrompe a inicialização se o RTC ou o cartão SD falhar.** A temperatura da água participa do cálculo de OD. Confira as referências das sondas antes de alterar a calibração.

Em um clone novo, abra `SmartWater_v5` no PlatformIO e prepare os dois arquivos locais em `include/`. Se já existirem, preserve-os.

1. Copie `WiFiPortal.h.example` para `WiFiPortal.h` e defina a senha do ponto de acesso `SmartWater-Config`. A rede Wi-Fi do local é escolhida no portal da placa.
2. Gere `AwsDeviceCredentials.h` com a chave privada correspondente ao certificado público da placa. O script usa `certificados/esp32-led.pem.crt` por padrão. Para outro certificado, informe `--certificado CAMINHO` e configure os vínculos e políticas no IoT Core e no DynamoDB. O certificado público sozinho não autentica o dispositivo.

```powershell
Set-Location SmartWater_v5
Copy-Item include/WiFiPortal.h.example include/WiFiPortal.h -Confirm
# Edite a senha no arquivo local antes de compilar.
python preparar_credenciais.py "C:\caminho\chave-privada.pem"
pio run -e esp32dev
pio device list
# Substitua COM7 pela porta USB identificada.
pio run -e esp32dev -t upload --upload-port COM7
pio device monitor --port COM7 --baud 115200
```

Sem rede salva, conecte-se a `SmartWater-Config` e selecione a rede no portal. Se ele não abrir automaticamente, consulte o endereço mostrado no monitor serial. A placa mantém a configuração de medição em memória não volátil.

### Backend na AWS

Edite os módulos Python e [template.yaml](backend/template.yaml). O arquivo [cloudformation.yaml](backend/cloudformation.yaml) é gerado com o código das funções incorporado. Mantenha-o atualizado para uso pelo console. Na raiz do repositório, gere o arquivo em UTF-8 sem alterar recursos na AWS com

```powershell
python -c "import sys,pathlib; sys.path.insert(0,'backend'); import manage; pathlib.Path('backend/cloudformation.yaml').write_text(manage.build(),encoding='utf-8')"
```

No CloudFormation, crie um conjunto de alterações na pilha existente, revise os recursos afetados e só então execute a atualização. Os comandos administrativos de `backend/manage.py` usam AWS CLI autenticada. Os comandos `deploy` e `publish` também atualizam o site S3/CloudFront e reescrevem `js/config.js`. A publicação no Netlify segue o processo separado acima.

A pilha sozinha não reproduz todos os serviços atuais. Os vínculos das contas e certificados, as políticas específicas da placa e o bot Node.js existente são administrados separadamente. O [código completo do bot](backend/telegram/index.mjs) inclui o envio ao Telegram, a consulta dos limites e o controle de alertas repetidos. Consulte as [instruções da Lambda](backend/telegram/README.md) para configurar os recursos externos e as variáveis de ambiente. O arquivo `alerts.py` é uma alternativa opcional incluída pelo gerador. Deixe `TelegramSecretArn` vazio enquanto o bot atual estiver ativo para evitar mensagens duplicadas.

## O que versionar no Git

| Caminho | Tratamento |
| --- | --- |
| `SmartWater_v5/src/`, `lib/`, `platformio.ini`, `preparar_credenciais.py`, `include/*.h.example` e certificado público | Manter os fontes e exemplos para recompilar a placa. |
| `backend/`, `smartwater_dashboard/`, `docs/`, README e regras do Git | Manter para desenvolvimento, implantação e manutenção. |
| `backend/tests/` e `tests/dashboard/*.test.cjs` | Manter os testes locais. Não participam da execução em produção. |
| [PCB 1](imagemPCB.png) e [PCB 2](imagemPCB2.png) | Documentação opcional do hardware. |
| `relatorio/` | Material acadêmico separado, dispensável para executar a aplicação. Ignorado por padrão. |
| `.pio/`, `.vscode/`, caches, dependências instaladas, ZIPs e capturas em `output/` | Gerados localmente e ignorados. |
| `include/AwsDeviceCredentials.h`, `include/WiFiPortal.h`, chaves privadas, tokens e binários do firmware | Manter fora do Git e do pacote web. O binário da placa incorpora credenciais. |

Antes do commit, revise `git status --short` e `git diff --cached --stat`. Guarde uma cópia segura das credenciais fora do repositório. Adicionar um arquivo ao `.gitignore` não remove dados de commits anteriores.

### Testes locais opcionais

```powershell
python -m pip install boto3 PyYAML
python -m unittest discover -s backend/tests
```

Os testes Python simulam os clientes AWS. Os testes do painel em `tests/dashboard/` usam Node.js, Playwright, Chrome no Windows e Chart.js via CDN, com API simulada. As capturas são gravadas em `output/validation/`, fora do Git.

---

### Desenvolvido por: 
- Guilherme Santos Reis
- Pedro Augusto Merisio
- Hélio G. S. Gomes

Universidade Tecnológica Federal do Paraná - Campus Pato Branco