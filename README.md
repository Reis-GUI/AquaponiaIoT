#  SmartWater (Sistema de Monitoramento para Aquaponia com IoT)
### Instituição: UTFPR


## Visão Geral

Este projeto tem como objetivo desenvolver um sistema inteligente de monitoramento para um ambiente de aquaponia, utilizando conceitos de Internet das Coisas (IoT).

A solução busca resolver problemas reais enfrentados no sistema atual, como:

* Monitoramento manual e esporádico
* Sensibilidade a variações de parâmetros da água
* Perda de animais por falta de detecção precoce
* Alto consumo energético de equipamentos operando continuamente

---

## Objetivos

### Objetivo Principal

Desenvolver um sistema capaz de:

* Monitorar parâmetros da água em tempo real
* Armazenar e visualizar dados remotamente
* Evoluir para controle automatizado do sistema

---

## Conceito-Chave: Arquitetura Modular

O projeto é baseado em modularidade, onde cada sensor é tratado como um device driver independente.

### Vantagens:

* Facilidade de manutenção
* Escalabilidade (adição de novos sensores)
* Código organizado e reutilizável

---

## Arquitetura do Sistema
### Arquitetura AWS

| Serviço | Função no SmartWater |
|---|---|
| **AWS IoT Core** | Recebe do ESP32 as mensagens JSON publicadas via MQTT no tópico `smartwater/telemetry`. |
| **Regras do IoT Core** | Selecionam as mensagens do tópico e acionam os fluxos de armazenamento e alerta. |
| **Amazon DynamoDB** | Armazena as medições consultadas pela API. Uma tabela separada guarda o estado dos alertas. |
| **Amazon API Gateway** | Expõe ao dashboard os endpoints HTTP `/latest` e `/history`. |
| **AWS Lambda** | Executa as consultas ao DynamoDB para a API. Uma função separada analisa as leituras críticas e envia as notificações. |

### Fluxo de Dados

```text
Sensores → ESP32 → Armazenamento (SD/Nuvem AWS) → Dashboard Web
```

### Componentes principais:

* Microcontrolador: ESP32
* Sensores:

  * Temperatura da água
  * Temperatura do ar
  * Umidade
  * Turbidez
  * TDS (Total Dissolved Solids)
  * PH
  * Dissolved Oxygen

---

## Estrutura do Projeto

```text
├── lib/
│   ├── SensorsDriver/
│   │   ├── SensorsDriver.h
│   │   ├── SensorsDriver.cpp
│   │
│   ├── SDDriver/
│   │   ├── SDDriver.h
│   │   ├── SDDriver.cpp
│   │
│   ├── WiFiDriver/
│   │   ├── WiFiDriver.h
│   │   ├── WiFiDriver.cpp
│   │
│   ├── TimeService/
│       ├── TimeService.h
│       ├── TimeService.cpp
│
├── src/
│   ├── main.cpp
│
├── data/
│   ├── index.html (futuro)
│
├── platformio.ini
```

---

## Funcionalidades Atuais

### Monitoramento

* Leitura periódica dos sensores
* Conversão e padronização dos dados

### Armazenamento

* Salvamento em arquivo CSV no cartão SD
* Salvamento em nuvem 
* Estrutura:

```csv
Data_Hora;Turbidez;Umidade;Temp_ar;Temp_agua;TDS
```

### Interface Web (local)

* Envio de dados para a nuvem (AWS)
* Dashboard externo (não rodando no ESP)
* Dashboard com:

  * Última leitura
  * Gráficos (Chart.js)
  * Tabela completa
  * Download do CSV

O sistema atualmente usa uma arquitetura baseada em nuvem utilizando AWS:

```text
ESP32 → API (HTTP/MQTT) → Banco de Dados → Dashboard Web
```

### Sistema de alerta

O sistema de alerta consiste no envio automático de mensagens via Telegram, um bot recebe os dados da Lambda e envia uma mensagem de nível crítico com o valor, o dispositivo e o horário de Brasília.

A função Lambda compara os valores recebidos com os limites configurados e usa a tabela `SmartWaterAlertState` para acompanhar o estado de cada sensor.

| Parâmetro | Condição crítica padrão |
|---|---|
| Turbidez | Maior ou igual a 30 NTU |
| Oxigênio dissolvido | Abaixo de 3 mg/L |
| pH | Abaixo de 5,5 ou acima de 9,5 |

A Lambda envia o alerta pela API do Telegram para o grupo configurado, mesmo com o dashboard fechado. A mensagem informa o parâmetro, o valor medido, o dispositivo e o horário de Brasília. Por padrão, a função espera pelo menos 30 minutos entre alertas críticos do mesmo sensor. Se o valor voltar à faixa normal depois de um alerta enviado, o bot também pode publicar um aviso de normalização.

### Planejado:

* Integração com atuadores

---

## Impacto

Este sistema busca:

* Reduzir perdas na aquaponia
* Otimizar uso de recursos
* Promover agricultura sustentável com tecnologia

---

#### Desenvolvido por: Guilherme Santos Reis
