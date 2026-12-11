# A.RION

Assistente pessoal de IA em português, que roda no seu computador com as camadas gratuitas do Gemini e do Groq. A memória dele são notas em Markdown, que você pode ler e editar no [Obsidian](https://obsidian.md), e ele aprende com o seu 👍/👎.

> Projeto pessoal, aberto para quem quiser testar. Cada pessoa roda a própria cópia, com as próprias chaves: não há servidor central nem conta para criar.

![Conversa no A.RION, tema escuro: plano de estudos de SQL montado com base nas memórias do usuário](docs/imagens/conversa-escuro.png)

## O que ele faz

- **Conversa com memória:** lembra de fatos, preferências e conversas antigas, e mostra quais memórias usou em cada resposta.
- **Voz:** fala e ouve, com um modo conversa sem as mãos.
- **Organização:** lembretes, tarefas com cobrança, agenda do Google (só leitura), check-in da noite e modo foco.
- **Internet:** pesquisa, lê páginas e navega com um navegador próprio, separado do seu.
- **Rotinas:** tarefas que ele faz sozinho em horários marcados.
- **Arquivos:** lê imagens, PDF, áudio, Word, Excel, PowerPoint e código.
- **Estudo:** cartões de alemão e inglês com revisão espaçada.
- **Pensar mais:** raciocínio mais longo para perguntas difíceis; opcionalmente com o Claude Code instalado no seu PC.
- **Celular:** app Android que funciona com o PC desligado e sincroniza depois.

## Imagens

As telas abaixo são de uma instalação de demonstração, com dados fictícios.

| Tela inicial | Tarefas com cobrança |
|---|---|
| ![Tela inicial com saudação, sugestões e as tarefas de hoje](docs/imagens/inicio-claro.png) | ![Tela de tarefas: hoje, a semana e todas as tarefas que repetem](docs/imagens/tarefas.png) |
| **Memórias** | **Pensar mais (Gemini ou Claude)** |
| ![Painel de memórias: fatos e preferências, cada um uma nota do Obsidian](docs/imagens/memorias.png) | ![Menu do botão Pensar mais, com as opções Gemini e Claude](docs/imagens/pensar-mais.png) |

No celular:

<p>
  <img src="docs/imagens/celular-inicio.png" alt="Tela inicial no celular, tema escuro" width="260">
  &nbsp;
  <img src="docs/imagens/celular-conversa.png" alt="Previsão do tempo pela conversa no celular, tema claro" width="260">
</p>

```
 Navegador ou app Android
        │  token
        ▼
 Seu PC: servidor A.RION (Python, FastAPI) ── pesquisa e páginas ──► internet
        │            ├── Gemini: conversa, busca por significado, imagens
        │            └── Groq (opcional): reserva rápida e microfone
        ▼
 Cofre de notas (memória legível)  +  server/data (banco SQLite e modelos de ML)
```

## Instalar

Você precisa de:

- [Python 3.12+](https://www.python.org/downloads/) e [Node.js 24 LTS](https://nodejs.org) (22.13 ou mais novo também serve)
- uma chave gratuita do Gemini: [aistudio.google.com/apikey](https://aistudio.google.com/apikey)
- opcional: uma chave gratuita do Groq: [console.groq.com/keys](https://console.groq.com/keys)

Baixe o projeto (botão **Code → Download ZIP**, ou `git clone`) e, dentro da pasta:

**Windows:** dê dois cliques em `instalar.bat` e, no fim, em `iniciar-arion.bat`.

**Linux e macOS** (ainda não testado nesses sistemas):

```bash
python3 instalar.py
sh iniciar-arion.sh
```

Depois abra **http://127.0.0.1:8000** e cole o token, que é o valor de `AIRON_TOKEN` no arquivo `server/.env`. Em **Configurações → Personalidade**, diga como ele deve te chamar e a sua cidade.

O instalador cria o `server/.env` com um token aleatório, a pasta `cofre` para as memórias e o app web. Para usar um cofre do Obsidian que você já tem, troque `AIRON_VAULT` no `.env`.

### Se algo não funcionar

Este comando testa as chaves, os modelos, a voz e a internet:

```powershell
cd server; .\.venv\Scripts\python -m airon check
```

- **Modelo aparece como `FALTA`:** os modelos gratuitos mudam. Troque a lista `AIRON_MODELS` no `.env` por modelos que a sua chave tenha.
- **"Sem cota":** as camadas gratuitas têm limite por dia. A chave do Groq ajuda bastante.
- **Porta 8000 em uso:** mude `AIRON_PORT` no `.env`.

## Usar no celular

Com o [Tailscale](https://tailscale.com) (VPN gratuita) no PC e no celular, rode `tailscale serve --bg 8000` e abra no celular o endereço que ele mostrar. Para o app Android, que também funciona com o PC desligado, você gera o seu próprio APK com uma conta gratuita da Expo: veja [o guia](docs/GUIA.md#celular-o-arion-roda-no-próprio-aparelho).

## Privacidade e segurança

- **O que fica no seu PC:** conversas, memórias, chaves e o que ele aprendeu. `server/.env`, `server/data` e `cofre` estão no `.gitignore`; nunca publique essas pastas.
- **O que sai do seu PC:** as mensagens, as memórias relevantes e os anexos vão para o Google (Gemini); texto e áudio do microfone, para o Groq; o texto lido em voz alta, para a Microsoft (a voz Piper lê sem internet). **Na camada gratuita, o Google pode usar o que você envia para melhorar os produtos dele.**
- **Quem acessa:** o servidor só aceita conexões do próprio PC e sempre pede o token. Não o exponha direto na internet; para usar de fora, prefira o Tailscale.

As vozes do Edge são um uso não oficial do serviço da Microsoft e podem parar de funcionar. `AIRON_EDGE_TTS=0` desliga.

## Desenvolver

```powershell
cd server; .\.venv\Scripts\python -m pytest -q
```

```powershell
cd mobile; npx tsc --noEmit; npx expo lint
```

Os testes do servidor não usam rede nem chaves. Depois de mudar o app, rode `atualizar-web.bat`. O [guia completo](docs/GUIA.md) explica cada parte e a estrutura do código.

## Licença

Este projeto não tem licença de código aberto. O código está aqui para você ver, baixar e testar no seu computador, mas todos os direitos são reservados ao autor: para reutilizar ou redistribuir alguma parte, peça autorização. As bibliotecas usadas seguem as licenças delas; o arquivo `mobile/LICENSE` é do modelo de app da Expo.
