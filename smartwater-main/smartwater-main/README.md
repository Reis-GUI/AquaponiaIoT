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

### Fluxo de Dados

```text
Sensores → ESP32 → Armazenamento (SD/Nuvem) → Dashboard Web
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

* Envio de dados para a nuvem
* Dashboard externo (não rodando no ESP)
* Dashboard com:

  * Última leitura
  * Gráficos (Chart.js)
  * Tabela completa
  * Download do CSV

O sistema evoluirá para uma arquitetura baseada em nuvem:

```text
ESP32 → API (HTTP/MQTT) → Banco de Dados → Dashboard Web
```

### Planejado:

* Sistema de alertas automáticos
* Integração com atuadores

---

## Impacto

Este sistema busca:

* Reduzir perdas na aquaponia
* Otimizar uso de recursos
* Promover agricultura sustentável com tecnologia

---
