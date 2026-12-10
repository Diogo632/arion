# Guia completo do A.RION

Para instalar, comece pelo [README](../README.md). Este guia explica cada parte em detalhe.

Assistente pessoal de IA que usa a API gratuita do Gemini, guarda a memória no seu cofre do Obsidian, aprende com o seu feedback (machine learning local), pesquisa e lê páginas na internet, e conversa com você por um app no celular.

```
 Celular (app A.RION, Expo)
        │  HTTPS + token
        ▼
 PC: servidor A.RION (Python, FastAPI)  ── pesquisa e páginas ──► internet
        │            │
        │            ├── Gemini (camada gratuita): conversa, embeddings, extração de memórias
        │            └── Groq (camada gratuita, opcional): reserva de texto quando o Gemini falha
        ▼
 Cofre do Obsidian (memória legível)  +  server/data (banco SQLite e modelos de ML)
```

## Usar no navegador (PC e celular)

O próprio servidor entrega o app web. Sempre que o PC estiver ligado, ele está no ar, sem terminal aberto:

- **No PC:** abra **`http://127.0.0.1:8000`**. O endereço do servidor já vem preenchido nas Configurações; cole o token (`AIRON_TOKEN` do `server/.env`) uma vez.
- **No celular (ou outro aparelho com Tailscale):** abra **`https://<nome-do-pc>.<sua-rede>.ts.net`**, o mesmo endereço do Tailscale, e cole o token.
- **Instalar como aplicativo (PWA):**
  - **No Chrome ou Edge do PC:** use o ícone "Instalar" na barra de endereço.
  - **No Chrome do Android:** menu ⋮ → "Instalar app" ou "Adicionar à tela inicial".

  O A.RION ganha ícone próprio (a cabeça do robozinho Rion) e abre em janela própria. Se o PC estiver desligado, aparece uma tela "O A.RION está fora do ar" com um botão para tentar de novo.
- **Depois de mudar o código do app**, rode `atualizar-web.bat` (pasta do A.RION). Ele roda `npx expo export --platform web`, que gera `mobile/dist`. Depois é só recarregar a página, sem reiniciar o servidor.
- **Para desenvolver com recarga automática**, continua valendo `cd mobile; npx expo start --web` e abrir `http://localhost:8081`, com o endereço `http://127.0.0.1:8000` nas Configurações.

No navegador o token fica guardado no armazenamento do próprio navegador; no celular, no armazenamento seguro do aparelho. O servidor aceita páginas do próprio PC e da rede de casa (`localhost`, `192.168…`); sites da internet são barrados e o token é sempre obrigatório.

### Saúde, modelos e backup

- **Saúde do A.RION** (em Configurações) mostra:
  - os modelos na ordem em que são tentados: 🟢 pronto, 🟠 sem cota (até quando volta), ⚪ desligado;
  - quantas respostas cada modelo deu hoje e quantos pedidos ainda restam no Groq;
  - o tempo médio de resposta e o último backup, com o botão **Fazer backup agora**;
  - a voz e o app web.

  Cada resposta também mostra, discretamente, qual modelo respondeu e quanto levou, por exemplo "GPT-OSS 120B (Groq) · 0,9 s".
- **Log em arquivo:** `server/data/logs/airon.log`, um arquivo por dia (troca à meia-noite), guardando os últimos 14 dias. Cada resposta registra o tempo total, quando saiu o primeiro texto, a rota e as ferramentas usadas. A **Saúde do A.RION** lê esse log e mostra os **últimos 7 dias**: respostas, tempo médio (e o das mais lentas), quando começa a escrever, quantas vezes caiu no modelo reserva e as falhas de cada modelo (sem cota, 504, fora do ar), com as últimas três.
- **Perguntas simples vão primeiro para modelos rápidos:** curtas, sem anexo e sem pedir pesquisa, explicação, código, lista etc. Mensagens sobre lembretes, agenda, tarefas, horários ou apagar e mudar algo **nunca** contam como simples: elas usam ferramentas, e um modelo fraco chegou a dizer que tinha apagado sem apagar. A ordem é `AIRON_SIMPLE_MODELS`, padrão: `groq:openai/gpt-oss-120b, gemini-3.5-flash-lite, groq:openai/gpt-oss-20b, gemini-3.6-flash`. O Groq responde em ~1 s e tem 1.000 pedidos por dia. O resto segue `AIRON_MODELS` e começa pelo `gemini-3.6-flash`, que tem só 20 pedidos por dia; assim ele fica para o que é difícil.
- **Backup diário:**
  - **O que entra:** o banco (`server/data/airon.db`: conversas, projetos, lembretes, anexos registrados, sinais de aprendizado, índice da busca), os modelos de ML (`estilo.joblib`, `memory_ranker.joblib`), a personalidade (`perfil.json`) e a voz escolhida, compactados em `<cofre>/.arion-backup/airon-AAAAMMDD-HHMMSS.zip`. Se o cofre estiver numa pasta de nuvem, a cópia sobe junto; o Obsidian ignora a pasta.
  - **Quando:** ficam as 7 últimas cópias. O servidor confere de hora em hora e faz um novo backup quando o último tem mais de 20 h.
  - **Para restaurar:** feche o servidor e extraia o zip em `server/data`.
  - **Outra pasta:** `AIRON_BACKUP_DIR`.

## Celular (o A.RION roda no próprio aparelho)

No celular o A.RION tem **cérebro próprio**: fala direto com o Gemini (e o Groq de reserva) e guarda conversas, memórias, projetos, lembretes, anexos e o aprendizado no banco do aparelho. Funciona com o PC desligado. O PC só entra na **sincronização**, nos dois sentidos.

### 1. Instalar o app (APK)

Precisa de uma conta gratuita na [Expo](https://expo.dev/signup). No PC:

```powershell
cd mobile; npx eas-cli@latest login
```

Na primeira vez, crie o seu projeto na Expo (o comando grava o seu `projectId` no `app.json`):

```powershell
cd mobile; npx eas-cli@latest init
```

Para receber atualizações sem APK novo, configure também o EAS Update antes da build:

```powershell
cd mobile; npx eas-cli@latest update:configure
```

```powershell
cd mobile; npx eas-cli@latest build -p android --profile preview
```

A build roda na nuvem da Expo (uns 10 a 20 minutos) e termina com um link e um QR code do arquivo `.apk`. Abra o link no celular, baixe e instale (o Android pede para permitir a instalação desse arquivo). Com o celular ligado no PC por USB (depuração USB ativa), dá para instalar direto: `adb install -r arquivo.apk`.

**Atualizar sem APK novo (EAS Update).** Depois de instalado, o app se atualiza sozinho: mudanças de código (telas, textos, o cérebro do celular) são publicadas com

```powershell
mobile\publicar-atualizacao.bat "o que mudou"
```

O app procura a versão nova ao abrir e ao voltar para ele (no máximo a cada 30 min), baixa em segundo plano e mostra **Nova versão do A.RION pronta · Reiniciar**. Quem tocar em **Depois** recebe na próxima vez que abrir. Em **Configurações → Atualizações do app** aparece a versão que está rodando e o botão **Procurar agora**. Não gasta build (o plano grátis da Expo tem 15 builds por mês).

- **Quando ainda precisa de APK novo:** pacote novo com código nativo, mudança no `app.json` ou nova versão do Expo. O `runtimeVersion` usa a política `fingerprint` (uma impressão digital das partes nativas), então uma atualização só chega a um APK com as mesmas partes nativas: nunca quebra o app instalado; se for preciso APK novo, a atualização simplesmente não aparece nele.
- **Canal:** as builds do perfil `preview` escutam o canal `preview` (`eas.json`).

A barra dos botões do Android (voltar, início) fica transparente sobre o fundo do app, com os ícones na cor certa para cada tema. O `app.json` desliga a faixa de contraste que o Android desenhava (`expo-navigation-bar` com `enforceContrast: false`), e o `App.tsx` escolhe a cor dos ícones.

Compilar no próprio PC (`expo prebuild` + `gradlew`) pode falhar no Windows por causa do limite de 260 caracteres nos caminhos; pela nuvem da Expo não há esse problema.

### 2. Configurar no celular

Na primeira abertura o app vai para **Configurações**:

1. **Onde o A.RION pensa:** deixe **Neste aparelho**.
2. **PC para sincronizar:** o endereço do Tailscale (passo abaixo) e o token (`AIRON_TOKEN` do `server/.env`).
3. **Chave do Gemini:** deixe vazia. Com o PC ligado, as chaves do Gemini e do Groq são copiadas dele na primeira sincronização e ficam só no cofre seguro do celular. Sem PC, cole uma chave criada em [aistudio.google.com/apikey](https://aistudio.google.com/apikey).
4. Toque em **Testar e salvar**. Na primeira vez o PC precisa estar ligado: o app copia as chaves e traz todo o histórico.

### 3. Sincronização com o PC

- **Botão:** "Sincronizar com o PC" no rodapé da barra lateral (e em Configurações). Mostra quando foi a última e quantos itens faltam enviar.
- **Automática:** todo dia depois das 3h. O Android não deixa agendar horário exato: a tarefa roda a cada ~30 minutos quando o sistema permite (com bateria e internet) e só sincroniza se ainda não houve sincronização desde as 3h. O app também confere sempre que é aberto.
- **PC desligado:** nada se perde. O que falta enviar fica guardado no celular e vai na próxima tentativa, assim que o PC estiver ligado com o A.RION aberto.
- **No PC:** conversas entram no registro do dia em `Conversas/` (marcadas com 📱 e no horário em que aconteceram), memórias em `Memorias/` (sem duplicar) e anexos em `Anexos/`. As conversas do celular também aparecem no histórico do A.RION no PC. Reenviar o mesmo conteúdo nunca duplica nada.
- **Do PC para o celular:** a cada sincronização o celular recebe o que mudou no PC: conversas, memórias (inclusive as que você editar ou apagar no Obsidian), projetos, lembretes, personalidade, avaliações e sinais.
- **Sem duplicar:** cada item tem um ID. Se o mesmo item mudou dos dois lados, vale a mudança mais recente, e apagar de um lado apaga do outro.

Para a sincronização chegar no PC, o servidor do A.RION precisa estar rodando (`iniciar-arion.bat`).

### Ligar o celular ao PC

O servidor só aceita conexões do próprio PC (`AIRON_HOST=127.0.0.1`). O jeito recomendado de chegar nele pelo celular, em casa ou na rua, é o [Tailscale](https://tailscale.com) (VPN gratuita, sem abrir portas no roteador):

1. Instale o Tailscale no PC e no celular e entre com a mesma conta nos dois.
2. No PC, com o servidor rodando:

   ```powershell
   tailscale serve --bg 8000
   ```

   O comando mostra um endereço `https://<nome-do-pc>.<sua-rede>.ts.net`. Esse é o **endereço do servidor** no app.

Alternativa só para a rede de casa: mude `AIRON_HOST=0.0.0.0` no `.env`, libere a porta 8000 no Firewall do Windows e use `http://<IP-do-PC>:8000` no app.

### Testar sem instalar (Expo Go)

```powershell
cd mobile; npx expo start
```

Escaneie o QR code com o **Expo Go**. Serve para testes rápidos, mas o app só abre com o PC ligado e a sincronização automática em segundo plano não funciona no Expo Go: para uso diário, instale o APK.

### Testar o cérebro do celular no PC

O mesmo código do celular pode ser testado em Node, sobre o SQLite do próprio Node, com as IAs de verdade (as chaves são lidas do `server/.env` e nunca impressas) e um servidor de teste (nunca o principal):

```powershell
cd mobile; npx tsx scripts/phone-brain-test.ts http://127.0.0.1:8766 <token-do-servidor-de-teste>
```

## Como ele aprende

| Mecanismo | O que faz | Onde fica |
|---|---|---|
| Memória de longo prazo | Grava fatos, preferências e lições como notas. Quando você pede ("lembra que..."), na hora; e a cada 4 mensagens relê a conversa e extrai o que vale guardar (só o que **você** disse, nunca o que veio de páginas ou que ele lembrou de notas). | `Memorias/` no cofre |
| Busca híbrida | Pesquisa tudo o que ele sabe, cortado em trechos: memórias, notas do cofre, PDFs, arquivos enviados e conversas antigas. Junta a busca por significado (embeddings do Gemini, com cache) com a busca por palavras (BM25, que acha nomes, placas e números exatos). Se a cota acabar, a parte por significado vira TF-IDF local. | `server/data/airon.db` |
| Arrumação diária | Uma vez por dia (30 min depois que o PC liga), junta memórias repetidas ou que se completam (a IA decide; as antigas vão para `.trash/`) e refaz a nota **Sobre mim**, cujo resumo vai em toda conversa. | `Memorias/` e `Sobre-mim.md` |
| Faxina do histórico | Na mesma arrumação: trocas parecidas vão para a IA, e as antigas **repetidas** ou **desatualizadas** (uma mais nova corrige o que elas dizem) saem da busca; conversas paradas há mais de `AIRON_SUMMARY_DAYS` dias (padrão 90) entram na busca como um **resumo**; vetores que sobraram são apagados e o banco é compactado uma vez por semana. **Nada do histórico é apagado**: as conversas continuam inteiras no app e no Obsidian. O cartão de Memórias mostra o que a faxina fez. | tabelas `search_hidden` e `conversation_summaries` |
| Estilo de resposta (ML) | Um "bandido contextual" com **amostragem de Thompson** escolhe entre 6 estilos (curta/média/longa × texto/tópicos). Ele estima quanto você aprova cada estilo em cada situação e o quanto ainda não sabe: testa mais o que é incerto e cada vez menos conforme ganha confiança. A situação inclui: pergunta ou não, tamanho, tipo de pedido (código, conselho, papo, planejamento, explicação), falada no microfone, celular ou PC, de noite, dentro de um projeto. Avaliações antigas pesam menos com o tempo. Se você fixou o tamanho em Personalidade, ele só aprende o formato. | `server/data/estilo.joblib` |
| Sinais automáticos | Ele aprende também sem você clicar em 👍/👎: **copiar** a resposta, mandar **ler em voz alta**, escolher um **botão de opção** e **agradecer** contam a favor; **refazer**, **editar a pergunta**, **apertar Parar**, dizer **"não foi isso"** ou pedir **mais curto / mais detalhes** contam contra (e "mais curto" também ensina que o estilo mais curto teria sido melhor). 👍/👎 pesam mais que os automáticos. Cada sinal conta uma vez por resposta. | tabela `signals` do banco |
| Ranking de memórias (ML) | Uma regressão logística aprende quais memórias ajudam de verdade. **Só as memórias que a resposta realmente usou** levam o crédito (ou a culpa); as que foram buscadas e ignoradas perdem um pouco. Em "Consultou N memórias", cada item mostra "usada na resposta" e tem o botão **Não tem a ver**, que ensina direto. | `server/data/memory_ranker.joblib` |
| Lições | Um comentário no 👎 (ou 👍) vira uma nota de lição, que entra em todas as respostas seguintes. | `Memorias/` (tipo `licao`) |

Para ver o que ele já aprendeu: abra **Memórias** na barra lateral (com o servidor do PC), toque em **Ver o que o A.RION aprendeu** em Configurações → Aprendizado (mostra o estilo preferido em cada situação e quantos sinais de cada tipo ele já aprendeu), ou abra `Memorias/INDEX.md` no Obsidian. Você pode editar ou apagar qualquer memória no Obsidian; o A.RION relê as notas alteradas.

### Painel de memórias

Em **Memórias** (barra lateral) aparecem todas as notas de `Memorias/`, das mais novas para as mais antigas, com tipo, data e origem (aprendida na conversa, criada por você, do seu feedback ou vinda do celular).

- **Buscar** por título ou texto (sem diferenciar acentos) e **filtrar** por tipo: Fatos, Preferências, Lições, Pesquisas, Notas.
- **Nova** cria uma memória à mão. Se já existir uma igual, o A.RION avisa e não duplica.
- ✏️ **edita** título, texto e tipo (a nota no Obsidian é reescrita e o índice atualizado).
- 🗑 **apaga**: a nota vai para a lixeira do cofre (`.trash/`), de onde dá para recuperar, e o A.RION deixa de usá-la.

### O que ele pesquisa (memória em trechos)

Antes de cada resposta o A.RION procura, além das memórias:

- **notas do cofre** que você escreveu no Obsidian (as longas são cortadas por seção, então ele acha a parte certa de uma nota grande);
- **PDFs** guardados no cofre, inclusive os que você mandou pelo app (lidos no PC com `pypdf`; PDFs escaneados, sem texto, ficam de fora);
- **arquivos de texto** enviados (Word, Excel, PowerPoint, código, TXT...);
- **conversas antigas** do app ("o que eu te perguntei sobre o Canadá aquele dia?"). A conversa atual não entra, porque já está no histórico.

Embaixo de cada resposta aparece **"Consultou N memórias"**: toque para ver o título e o trecho de cada uma. Uma conversa antiga abre ao tocar; uma memória leva para esta tela.

Na tela de Memórias, o cartão **"O que ele pesquisa antes de responder"** mostra quantas memórias, notas, PDFs, arquivos e conversas estão na busca. Os vetores (busca por significado) de trechos novos são calculados aos poucos em segundo plano, até `AIRON_INDEX_PER_DAY` por dia (padrão 1000), para caber na cota grátis; enquanto isso, eles já são achados pelas palavras. Memórias novas entram na hora.

O cartão também mostra a última **arrumação** e tem o botão **Arrumar agora** (normalmente ela roda sozinha uma vez por dia, 30 min depois que o PC liga). A arrumação junta memórias repetidas (por exemplo "gosta de café sem açúcar" + "toma café puro"), refaz a nota `Sobre-mim.md` na raiz do cofre e faz a **faxina do histórico** (veja a tabela em [Como ele aprende](#como-ele-aprende)); o cartão lista as trocas que saíram da busca e quanto espaço foi liberado. Se você apagar a linha de marcação do começo dessa nota, o A.RION para de reescrevê-la e passa a usar o seu texto.

## Arquivos

Toque no **+** para anexar até 10 arquivos por mensagem (até `AIRON_MAX_UPLOAD_MB`, 50 MB por padrão). No PC também dá para **arrastar** arquivos para a janela (aparece "Solte para anexar") ou **colar** com Ctrl+V (um print colado vira `imagem-colada-HHMMSS.png`). Imagens mostram miniatura na caixa de mensagem e na conversa; clique para ampliar. Todos ficam guardados na pasta `Anexos/` do cofre e são citados no registro da conversa do dia.

| Tipo | Como o A.RION lê |
|---|---|
| Imagens, PDF, áudio, vídeo | Enviados à Files API do Gemini, que enxerga e ouve o conteúdo (GIF, BMP e TIFF viram PNG antes). A Files API apaga após 48 h; o A.RION reenvia do cofre se você voltar ao assunto. |
| Word, Excel, PowerPoint, ZIP | O texto é extraído no PC (planilhas até 2.000 linhas por aba; ZIP lista os itens e lê os de texto). |
| Texto, código, CSV, JSON, Markdown, HTML… | Lidos direto como texto. |
| Outros (executáveis etc.) | O A.RION recebe só nome, tipo e tamanho, e avisa que não consegue ler o conteúdo. |

Os anexos continuam no contexto da conversa: dá para perguntar sobre eles nas mensagens seguintes.

## Botões de opção

Quando houver alternativas ou próximos passos, o A.RION mostra botões abaixo da resposta (ferramenta `mostrar_opcoes`). Toque em um para responder; quando ele permite escolher várias, marque e toque em **Enviar escolhas**. Se você digitar outra coisa, os botões antigos se apagam.

## Interface

No estilo do Claude, com tema **claro** (bege, texto marrom-escuro, detalhes em preto) e **escuro** (cinza-escuro quente, texto creme, botões pretos com borda cinza e destaques em branco). Em Configurações → Aparência escolha Automático (segue o tema do aparelho), Claro ou Escuro; o botão ☀/☾ no rodapé da barra lateral troca na hora. A fonte é a do sistema, sem serifa: Segoe UI no Windows, San Francisco no iPhone e Roboto no Android.

- **Barra lateral** com o histórico de conversas (Hoje, Ontem, Últimos 7 dias, Anteriores), **Nova conversa**, **busca** (procura no título e no texto das mensagens, sem diferenciar acentos), **Memórias** e, embaixo, as configurações. No PC ela fica fixa (dá para recolher); no celular abre como gaveta pelo botão ☰.
- **Menu ⋯ de cada conversa** (aparece ao passar o mouse; no celular, segure o dedo): **Fixar no topo**, **Renomear** (Enter salva, Esc cancela), **Mover para projeto**, **Exportar (Markdown)** e **Apagar** (some do histórico; o registro em `Conversas/` no Obsidian continua).
- **Fixadas** ficam no topo da barra lateral, mesmo as antigas.
- **Projetos** agrupam conversas sobre o mesmo assunto e têm **instruções próprias**, que o A.RION segue em todas as conversas do projeto (ex.: "os preços são em reais, o apartamento tem 68 m²"). Crie no **+** ao lado de "Projetos"; no ⋯ do projeto mudam o nome e as instruções; o **+** do projeto começa uma conversa nova já dentro dele. Apagar um projeto não apaga as conversas.
- **Exportar** baixa a conversa como `.md` (no celular, o texto vai para a área de transferência).
- **Editar mensagem**: passe o mouse na sua mensagem e toque no ✏️ (ou aperte ↑ com a caixa vazia). A mensagem e tudo o que veio depois são refeitos com o texto novo; se der erro, a conversa antiga volta.
- **Código com cores** (Python, JavaScript/TypeScript, SQL, Bash, PowerShell, Java, C, Go, Rust, JSON, HTML/CSS...) e botão **Copiar** em cada bloco; **tabelas de verdade** (com rolagem lateral no celular), listas numeradas, citações, itálico e riscado.
- **Atalhos de teclado** (no PC; **Ctrl+/** mostra a lista): Ctrl+Shift+O nova conversa, Ctrl+K buscar, Ctrl+B barra lateral, Shift+Esc caixa de mensagem, ↑ editar a última mensagem, Esc parar a resposta ou cancelar a edição, Ctrl+Shift+C copiar a última resposta.
- **Rion, o robozinho**: o personagem do ícone aparece grande na tela inicial e pequeno embaixo da última fala. Os olhos seguem o mouse (no celular ele olha em volta), ele pisca e flutua. Ele reage a cada situação:
  - **Enquanto trabalha:**
    - **pensa** (olha para cima, antena piscando) enquanto você espera;
    - **pesquisa** (olhos varrendo de um lado a outro, antena piscando rápido) quando está na web ou vendo o clima;
    - **lembra** (olha para o alto, brilhinhos subindo) quando mexe nas memórias ou nos lembretes.
  - **Falando e ouvindo:**
    - **fala** (boca mexendo e balançando no ritmo) enquanto a resposta chega ou é lida em voz alta;
    - **ouve** (olhos grandes, ondas de som saindo das orelhas) no microfone;
    - **lê junto** (olha para baixo) enquanto você digita.
  - **Reações:**
    - **comemora** (pulinho e explosão de brilhos) quando a resposta fica pronta;
    - **coração** (olhos de coração e coraçõezinhos) quando você dá 👍 ou agradece;
    - fica **confuso** ("?" e cabeça inclinada) quando não entendeu o que você falou;
    - fica **surpreso** (olhos redondos, boca em "o") quando chega um arquivo;
    - fica **triste** num erro.
  - **Quando está parado:**
    - de vez em quando faz um truque: pulinho, mexe a antena, inclina a cabeça, pisca duas vezes, dá uma voltinha ou boceja;
    - **dorme** (zzz) depois de um minuto e meio.
  - **Tocar nele:** ele acena. Com 5 toques rápidos ele fica **tonto** (olhos rodando e estrelinhas).
- **Resposta em tempo real**: o texto chega aos pedaços enquanto o Gemini escreve, e acima dele aparece o que o A.RION está fazendo ("Pesquisando na web: …", "Lendo site…", "Guardando na memória…"). O botão de enviar vira **Parar** (■): o que já foi escrito fica salvo, marcado como "(resposta interrompida)".
- **Tela inicial** com saudação ("Boa noite, [seu nome]"; o nome fica nas configurações), a caixa de mensagem no centro e sugestões para começar.
- **Conversa** numa coluna central: suas mensagens em balões bege à direita; as do A.RION sem balão. Embaixo de cada resposta: **copiar**, **gostei**, **não gostei** (com comentário opcional) e, na última, **refazer**.
- **Caixa de mensagem** branca com **+** para anexar, o **modo conversa** (🎧), o **microfone** e o botão de enviar em preto. No PC, **Enter** envia e **Shift+Enter** quebra a linha.

As animações usam a API `Animated` do React Native (JavaScript): botões mudam de fundo e sobem ao passar o mouse e encolhem ao tocar; falas entram deslizando; a resposta aparece sendo "digitada" (toque nela para mostrar tudo); o robozinho reage à conversa; a gaveta desliza no celular.

**Ícone**: a cabeça do Rion (creme, antena, viseira escura e olhos ciano) num quadrado grafite. É desenhado em `server/airon/brand.py`, que serve os ícones do app web e gera os do celular (`python -m airon.brand` reescreve `mobile/assets`).

O histórico vem do servidor (`GET /conversations` e `GET /conversations/{id}/messages`), então as mesmas conversas aparecem no PC e no celular. Outras rotas usadas pela web: `POST /chat/stream` (resposta em tempo real, uma linha JSON por evento; `edit_of` edita uma mensagem, `projeto` começa a conversa num projeto), `PATCH /conversations/{id}` (título, `fixada`, `projeto`), `DELETE /conversations/{id}`, `GET /conversations/{id}/export`, `GET/PUT/DELETE /projetos…`, `GET /attachments/{id}`, `GET/POST/PUT/DELETE /memories…`, `GET /memorias/indice`, `POST /memorias/arrumar`, `POST /memorias/irrelevante` ("não tem a ver") e `POST /sinais` (copiou, ouviu). Busca, renomear, apagar, Memórias e tempo real funcionam com o cérebro no PC; no modo "Neste aparelho" o app continua respondendo de uma vez.

## Agenda do Google e widget

- **Agenda do Google (só leitura):** em **Configurações → Agenda do Google**, cole o "Endereço secreto no formato iCal" (Google Agenda no computador → Configurações → sua agenda → Integrar agenda). Esse endereço só permite **ler**: o A.RION não consegue criar, mudar nem apagar nada. Ele fica só no PC (`server/data/agenda.json`), nunca volta para o app nem aparece nos logs. A cada 30 min o PC baixa a agenda (com os eventos que se repetem) e guarda os próximos 14 dias, que vão para o celular na sincronização. Os compromissos entram no resumo do dia, nas conversas ("o que tenho amanhã?" usa `ver_agenda`) e num aviso 15 min antes (na tela e, no celular, como notificação, mesmo com o PC desligado). Código: `server/airon/calendar_ics.py`.
- **Widget "Tarefas de hoje" (Android):** na tela inicial do celular, segure num espaço vazio → Widgets → A.RION → **Tarefas de hoje**. Mostra o progresso do dia, as tarefas (✓ feitas, ○ pendentes, ! atrasadas) e o próximo compromisso da agenda. O app atualiza o widget ao abrir, quando as tarefas mudam e na tarefa de fundo (~15 min). Ele é só para ver: marcar continua no app (o Android não garante que um toque no widget rode o app fechado). Usa o `expo-widgets` oficial (`src/widgets/`); precisou de APK novo.

## Check-in da noite e modo foco

- **Check-in da noite:** às 22h aparece "Como foi o seu dia?" com 5 carinhas (de péssimo a ótimo), uma nota opcional e as tarefas de hoje que ficaram sem resposta, para marcar ali mesmo. No celular chega uma notificação às 22h (some quando você responde). **Agora não** esconde até amanhã. Pela conversa também vale: "hoje foi puxado, dormi mal" vira check-in (`registrar_checkin`). O resumo semanal das tarefas cruza o humor com as tarefas ("nos dias de humor baixo, a academia não deu"). Um check-in por dia, sincronizado (`server/airon/checkins.py`).
- **Modo foco (pomodoro):** na tela de Tarefas, o botão **Foco** de uma tarefa de hoje abre um cronômetro em tela cheia (15, 25 ou 50 min) com o robozinho concentrado. Dá para pausar, retomar e parar; fechar o app no meio não perde o foco. No fim toca um bipe, o robô comemora e um toque marca a tarefa como feita (ou **+5 min**). No celular, uma notificação avisa no fim mesmo com o app fechado, com os botões Feito / Não deu / Adiar.

## Pensar mais (🧠)

Para uma pergunta difícil (planejar, comparar, conta, código), peça para o A.RION **pensar mais antes de responder**:

- **Botão 🧠** ao lado do campo de mensagem: toque para ligar (aparece "Pensar mais") e envie. Vale só para aquela mensagem; depois desliga sozinho.
- **Ou comece a mensagem com** `pense bem:` (também `pensa com calma`, `pense com cuidado`, `pense profundamente` ou `/pensar`). O gatilho é tirado do texto antes de ir para a IA.
- **O que muda:** a pergunta nunca vai para os modelos rápidos, o Gemini usa raciocínio alto (`thinking_level="high"`) e o Groq gpt-oss usa `reasoning_effort="high"`. A resposta leva mais tempo e gasta mais cota grátis. Ela aparece com **🧠 pensou mais** ao lado do modelo. Funciona igual no PC e no celular sem o PC (`server/airon/thinking.py`).
- **Modelos do 🧠:** `AIRON_THINK_MODELS` (padrão: gemini-3.6-flash, Groq gpt-oss-120b, gemini-3.8-flash e o Flash-Lite só no fim). Um modelo que está só instável é tentado de novo, e o prazo para começar a responder sobe para 60 s.

## Pensar mais com o Claude (✳️)

Com o cérebro do PC (app web, ou o celular ligado ao PC), o botão 🧠 abre um menu: **Pensar mais** (Gemini com raciocínio alto) ou **Claude**.

- **Como funciona:** primeiro um modelo rápido do A.RION (com ferramentas só de leitura: memórias, tarefas, lembretes, agenda, clima, cotação, calculadora e pesquisa na web) junta o contexto da pergunta. Depois o A.RION roda o **Claude Code do PC** no modo não interativo (`claude -p`, como se fosse digitado no PowerShell), com o seu login e o seu plano, sem API. O Claude recebe o contexto, a conversa recente e as suas preferências, e responde. A resposta aparece com **🧠 pensou mais · Claude …**.
- **Segurança:** o Claude roda **sem nenhuma ferramenta** (`--tools ""`), sem servidores MCP, sem hooks nem configurações (`--setting-sources ""`), sem salvar a sessão e numa pasta vazia (`server/data/claude`). Ele não lê nem muda arquivos, não roda comandos e não abre a internet; só devolve texto. A chave `ANTHROPIC_API_KEY` é tirada do ambiente, para nunca usar a API.
- **Manter ligado (📌):** no menu do 🧠, marque **Manter ligado até eu desligar** antes de escolher Pensar mais ou Claude. O botão mostra 📌 e o modo vale para todas as mensagens, mesmo depois de fechar e abrir o app (fica guardado no aparelho), até você tocar no botão para desligar. Sem o 📌, vale só para a próxima mensagem.
- **Ações:** no modo Claude o A.RION só responde. Para criar lembrete, tarefa ou memória, mande sem o Claude.
- **Uso:** gasta o limite do seu plano do Claude (o mesmo do app Claude) e leva mais tempo que o Gemini.
- **Instalação:** o A.RION acha o `claude` no PATH ou, se não houver, o Claude Code que vem com o app Claude para Windows. É preciso fazer login uma vez (`claude`, depois `/login`). Opções no `.env`: `AIRON_CLAUDE_PATH` (caminho do executável) e `AIRON_CLAUDE_MODEL` (ex.: `opus`, `sonnet`; vazio = padrão do Claude Code). `GET /claude` diz se está disponível e qual foi o último erro (`server/airon/claude_cli.py`).

## Contas, cotações e preferências

- **`calcular`:** toda conta passa por uma calculadora de verdade (`server/airon/calc.py`, `mobile/src/brain/calcquotes.ts`). Ela aceita o formato brasileiro ("1.234,56", "27%", "3 × 4") e só faz aritmética. Antes o Flash-Lite errava quando você pedia "só o resultado".
- **`cotacao`:** dólar, euro etc. vêm de APIs públicas, não de pesquisa na web: o mercado pela AwesomeAPI e a PTAX oficial pelo Banco Central, com o valor exato, a fonte e o horário de cada um, mais os fechamentos dos últimos dias (`server/airon/quotes.py`).
- **Preferências sempre no prompt:** as memórias do tipo `preferencia` (como traduzir inglês, como explicar código) entram em toda conversa, com o texto inteiro, sem depender da busca.
- **Regras de resposta:** sem LaTeX, sem frase de abertura sobre de onde veio a informação, sem "você tem razão" quando ele mantém a resposta, e regra fiscal ou legal conferida na web antes de afirmar.
- **Rolagem:** a conversa acompanha o fim enquanto a resposta chega; se você sobe para reler, ela para de puxar.

## Estudo de alemão e inglês

Na barra lateral, **Estudo**: um treino diário com cartões e **revisão espaçada** (o que você erra volta mais vezes, o que acerta volta cada vez mais espaçado: 1, 2, 4, 7, 15, 30 e 60 dias).

- **O treino:** escolha **Alemão** ou **Inglês** e toque em **Começar treino**. Cada cartão mostra a palavra em português; escreva a tradução (ou só pense), toque em **Mostrar resposta**, ouça a pronúncia na voz nativa do idioma (🔊) e diga se **acertou** ou **errou**. A correção aceita errinho de digitação ("quase"), acentos e o artigo opcional ("Hund" vale para "der Hund"). Os errados voltam no fim da sessão.
- **Por dia:** as revisões que venceram e até 5 palavras novas. Quando acabam as novas, a IA cria mais 10 no seu nível (alemão iniciante, inglês básico/intermediário), sem repetir; dá para pedir um tema ("viagem", "trabalho") no botão **+10 palavras**.
- **Sequência 🔥, aprendidas e para hoje** no topo. No fim do treino, um botão marca a tarefa de hoje ("Estudar alemão", "Inglês") como feita.
- **Pela conversa:** "anota Fahrrad = bicicleta pra eu estudar" vira cartão (`adicionar_cartoes`).
- **Meus cartões:** a lista de cada idioma, para incluir ou apagar. Tudo sincroniza entre o PC e o celular (`server/airon/study.py`, `mobile/src/brain/study.ts`).

## Radar de vagas

Crie uma rotina **Radar de vagas** (ex.: todo dia às 19h30, com o seu perfil nas instruções) e ela traz vagas novas de Analista de Dados, BI, Engenharia de Dados e Automação/IA que combinam com o perfil descrito na rotina (cidade, remoto, nível), com empresa, local, por que combina e o **link direto da vaga**.

- **De onde vêm:** a ferramenta `buscar_vagas` (`server/airon/jobs.py`) lê as fontes direto, sem depender da IA navegar: Gupy e Remotar pelo navegador próprio (as páginas montam a lista com JavaScript) e a lista pública do Arbeitnow (Alemanha). LinkedIn e Indeed bloqueiam acesso automático e ficam de fora. Vagas sênior/liderança já são descartadas.
- **Só as novas:** as vagas mostradas ficam guardadas, e cada busca marca com [nova] o que você ainda não viu.
- **Na conversa:** "procura vagas de dados pra mim" também usa a ferramenta (só no cérebro do PC).

## Tendências da Shopee

Crie uma rotina **Tendências da Shopee** (ex.: toda segunda às 19h30) e ela monta um relatório: o que está em alta (com faixa de preço), o que mudou desde a semana anterior, as datas comemorativas que vêm aí, 3 ideias de produto para testar e as buscas em alta no Google Trends ligadas a compras.

- **De onde vêm os dados:** a ferramenta `pesquisar_tendencias` (`server/airon/trends.py`) faz buscas fixas do mês ("produtos mais vendidos Shopee novembro 2026", "o que vender na Shopee", "datas comemorativas dezembro"), abre os artigos e junta com o Google Trends do Brasil. A Shopee e o Mercado Livre bloqueiam acesso automático (verificação de robô; a API exige login) e o A.RION não tenta contornar isso, então os números vêm de artigos públicos.
- **Na conversa:** "o que está vendendo na Shopee?" ou "tendências de camisetas estampadas" também usam a ferramenta (cérebro do PC).

## Rotinas

Tarefas que o A.RION faz sozinho em horários marcados. Exemplo: "todo dia às 16h, entre no site X e veja o preço de Y".

- **Onde ficam:** na barra lateral, na seção **Rotinas**, logo abaixo de Projetos.
  - **Criar:** o **+** abre a janela da rotina, com nome, o que fazer (com detalhes), quando, projeto (opcional) e ligada/desligada.
  - **Quando:** num horário, em certos dias da semana (atalhos "Todo dia" e "Seg a sex"), ou a cada 1 a 12 horas a partir de um horário. No máximo 12 rotinas, porque cada execução gasta cota das IAs.
  - **Tela da rotina:** mostra o próximo horário, o botão de ligar/desligar, **Rodar agora**, **Editar** e o histórico. Cada resultado vem com data, quem rodou (PC ou celular), as fontes e o caminho no navegador.
- **Quem roda (automático, nunca duas vezes):**
  - **O PC**, na hora marcada (até 10 min depois), com todas as ferramentas, inclusive o navegador.
  - **Se o PC estava desligado**, o celular roda no lugar, sem o navegador, quando o Android deixar (a tarefa em segundo plano acorda a cada ~15 min).
  - **Se o PC está ligado mas deixou passar** (por exemplo, foi ligado depois do horário), o celular pede ao PC para rodar.
  - Cada execução tem o ID "rotina|horário", igual nos dois lados, então nunca vira duas.
- **Para onde vai o resultado:**
  - **Nota no Obsidian:** `Rotinas/<nome>.md`, com uma seção por execução, a mais nova no topo. As execuções do celular entram na sincronização, marcadas com 📱.
  - **Resumo do dia:** a seção **Rotinas de hoje** mostra o que cada uma fez; tocar abre a rotina.
  - **Comparação:** a rotina recebe o resultado da última vez, para destacar o que mudou ("ontem R$ 4.200, hoje R$ 3.990").
- **Avisos (sempre que termina):**
  - **Na web:** aviso no topo da tela (com **Ver**), mais a notificação do navegador, se você permitiu.
  - **No celular:** notificação do Android no canal "Rotinas do A.RION". Se a rotina rodou no próprio celular, avisa na hora; se rodou no PC, avisa quando o celular conferir (até ~15 min, ou na hora com o app aberto).
- **Segurança:** as instruções contam como palavras suas, então a rotina pode salvar memórias se você pedir isso nelas. O conteúdo dos sites continua sendo só informação, e o navegador segue as regras da fase 1 (não preenche nem compra).
- **API:** `GET/POST /rotinas`, `PUT/DELETE /rotinas/{id}`, `POST /rotinas/{id}/rodar`, `GET /rotinas/{id}/execucoes`, `GET /rotinas/execucoes?desde=` e `GET /rotinas/hoje`.
- **Testes:**
  - **Servidor:** `tests/test_routines.py`.
  - **Celular:** `npx tsx scripts/routines-test.ts <url-de-teste> <token-de-teste>`, com a IA de verdade e o servidor de teste.

## Personalidade, lembretes, clima e resumo do dia

- **Personalidade** (Configurações → Personalidade do A.RION, salva em `server/data/perfil.json`):
  - como ele te chama;
  - tom: **Amigável** (padrão, paciente, nunca ríspido), **Direto**, **Divertido** ou **Formal**;
  - tamanho das respostas: **Automático** (segue o que aprendeu com seu 👍/👎 e com os sinais automáticos), Curtas, Médias ou Detalhadas (fixando o tamanho, ele só aprende o formato);
  - **sua cidade** (para o clima e o resumo do dia);
  - instruções livres que ele segue sempre. Tudo vale a partir da próxima mensagem.
- **Lembretes de verdade:** "me lembra de pagar a luz sexta às 9h" ou "daqui a 20 minutos" viram um lembrete com data e hora (sem hora, 9:00).
  - **Que repetem:** "me lembra de beber água todo dia às 10h" ou "seg a sex às 18h". Depois de avisar (ou de você marcar feito), o lembrete passa para a próxima vez em vez de acabar. Na tela, marque os dias em **Repetir** (D S T Q Q S S).
  - **Mudar e apagar vários:** o lápis muda texto, hora e dias; **Selecionar** apaga vários de uma vez. Pela conversa: "muda o lembrete do remédio para as 9h", "apaga esses lembretes" (o A.RION usa `editar_lembrete` e `apagar_lembretes`, em vez de criar outro ou "concluir" para apagar).
  - **Na hora:** aparece um aviso no topo da tela (**Feito** conclui, **Ok** fecha), uma notificação do navegador (se você permitiu) e ele lê o lembrete em voz alta. O app confere a cada 30 s, e o aviso sai num aparelho só.
  - **Na barra lateral, "Lembretes"** mostra quantos estão pendentes. A tela tem os pendentes (atrasados em vermelho), os concluídos, um jeito rápido de criar (texto + data e hora) e o botão para ativar as notificações.
  - **Pela conversa:** "o que tenho de lembrete?" e "já paguei a luz" também funcionam.
  - **No Obsidian:** a nota `Lembretes.md` na raiz do cofre é reescrita a cada mudança, com os pendentes em caixinha e os concluídos.
- **Tarefas com cobrança** (barra lateral → **Tarefas**, com o número das que estão sem resposta): coisas que você **precisa** fazer e depois responder se fez.
  - **Criar:** pela tela (**+ Nova**: título, hora, dias da semana ou uma data só, notas, "avisar e cobrar") ou pela conversa: "me cobra academia às 5h de seg a sex", "quero estudar alemão hoje às 18h, me cobra".
  - **A cobrança:** na hora, um aviso "Hora de: Academia"; se você não marcar, umas 2 h depois vem a cobrança "Você fez Academia?" (tarefa sem hora: cobra às 20h). No PC, aviso no topo da tela, notificação do navegador e a voz; no celular, notificação do Android (canal "Tarefas e cobranças do A.RION") com os botões **Feito** e **Não deu**, mesmo com o app fechado.
  - **Responder:** **Feito**, ou **Não deu** com o motivo (opcional), na tela, no aviso, no resumo do dia ou pela conversa ("fiz a academia", "hoje não deu o alemão, cheguei tarde"). Errou? **Desfazer**. Ainda não dá? **Adiar 30 min** (no aviso da tela e na notificação do celular): o aviso volta meia hora depois.
  - **Sequência 🔥:** cada tarefa que repete mostra quantas vezes seguidas foi feita ("🔥 5 seguidas"); um "não deu" ou um dia sem resposta zera. O robozinho comemora a sequência.
  - **Esta semana:** a tela de Tarefas mostra, por tarefa, feitas / não deu / sem resposta da semana (segunda a domingo) numa barrinha, e o total.
  - **Resumo semanal:** domingo a partir das 19h (ou na segunda/terça, se o PC estava desligado), o A.RION fecha a semana: um comentário curto da IA (o que funcionou, o que mais falhou e por quê, uma sugestão de ajuste) e a nota `Tarefas/Semana de 23-11 a 29-11.md` no Obsidian, com a tabela e os motivos do "não deu". Na segunda, o resumo do dia comenta a semana passada.
  - **O A.RION cobra também na conversa e no resumo do dia:** ele vê as tarefas de hoje e as de ontem sem resposta e pergunta, sem repetir em toda mensagem.
  - **Gerenciar:** mudar, pausar (sem apagar), tirar a cobrança ou apagar, pela tela ou pela conversa. O histórico de feito / não deu fica (últimos 14 dias na tela).
  - **No Obsidian:** a nota `Tarefas.md` mostra o dia de hoje em caixinhas, todas as tarefas e os últimos 14 dias. Tudo sincroniza com o celular.
- **Clima:** "vai chover amanhã?" usa o [Open-Meteo](https://open-meteo.com) (grátis, sem chave), não a pesquisa na web. Responde com agora, hoje e os próximos dias, para a sua cidade ou a que você disser.
- **Esquecer e corrigir pela conversa:** "esquece que eu disse X" apaga a memória (ela vai para a lixeira `.trash` do Obsidian, dá para recuperar) e "não, meu time é outro" corrige a memória.
- **Resumo do dia:** na tela inicial, um cartão com saudação de acordo com a hora, clima da sua cidade, lembretes e tarefas de hoje (com a lista para marcar **feito** ali mesmo), com 🔊 para ouvir e ↻ para refazer. É feito uma vez por dia por um modelo rápido e fica guardado. **Não traz notícias.**
- **Notícias de hoje:** só quando você toca no botão **Notícias de hoje**, embaixo do resumo (`GET /noticias-de-hoje`). Ele mostra as 5 principais notícias em uma frase cada, com as fontes (links) e o 🔊 para ouvir.
  - **De onde vêm:** do feed público do Google Notícias em português (manchetes do Brasil, sem chave). Se ele falhar, usa a pesquisa na web.
  - **Quando são feitas:** uma vez por dia; o ↻ refaz.

## Voz

Na versão web (com o cérebro no PC) dá para **falar** com o A.RION e **ouvir** as respostas. Tudo de graça: a voz vem das vozes neurais do Microsoft Edge (com o Piper no PC de reserva) e a transcrição usa a cota gratuita do Groq.

- **Escolher a voz:** em **Configurações → Voz do A.RION**, toque no ▶ para ouvir cada uma e marque a que preferir; fica salva no servidor (`server/data/voz.json`) e vale para o PC e o celular. Opções: **Antonio** (masculina, padrão), **Francisca** e **Thalita** (femininas), da Microsoft, e **Faber** (Piper, no seu PC, sem internet).

- **Falar:** toque no 🎤 da caixa de mensagem e fale. O microfone fica preto e pulsa (mais rápido quando percebe sua voz). Quando você para de falar por quase 1 segundo, o A.RION transcreve e envia sozinho. Tocar no 🎤 no meio da fala envia o que já foi dito; sem falar nada por 9 segundos, ele desiste. Na primeira vez o navegador pede permissão para usar o microfone.
- **Modo conversa (🎧):** para conversar sem as mãos. Toque no 🎧 da caixa de mensagem e a caixa vira um painel com o robozinho do A.RION num orbe animado:
  - **Ciclo:** você fala → ele entende → responde falando → volta a ouvir sozinho. Dois bipes subindo avisam que é sua vez.
  - **O que o orbe mostra:** ondas lentas (pode falar), ondas rápidas (ouvindo você), anel girando (entendendo/pensando, com "Pesquisando na web…" etc.) e a marca "falando" no ritmo da voz. Embaixo aparece o que ele entendeu ("Você: …").
  - **Tocar no robozinho** faz a ação do momento: enviar agora (enquanto você fala), parar a resposta (pensando) ou interromper a voz e já ouvir você (falando).
  - **Falar por cima:** enquanto ele fala, um segundo microfone, mais exigente, continua ouvindo:
    - Quando você começa a falar, a voz dele **abaixa para 25%** e o orbe mostra "Ouvindo você…".
    - Quando você termina, o que você disse é transcrito e comparado com o que ele estava falando. Se for **você**, ele para (de falar e de escrever) e responde ao que você disse. "Para", "espera" ou "chega" só o fazem calar e escutar. Se for só o **eco** da própria voz voltando pelo microfone, o volume volta ao normal e ele continua; daí até o fim dessa resposta, não abaixa mais o volume à toa.
    - O navegador já liga o cancelamento de eco do microfone. Com **fone de ouvido** funciona melhor, porque não há eco nenhum.
  - **Para encerrar:** diga "tchau", "pode encerrar", "até mais"… (só frases curtas; "como se diz tchau em inglês?" é pergunta), aperte **Esc** ou toque no ✕. Também encerra sozinho depois de 30 s sem ninguém falar. Dois bipes descendo avisam que acabou.
  - Precisa da detecção de fala (Silero), que carrega da internet; sem ela, o modo conversa avisa e não abre.
- **Ouvir:** o 🔊 no topo da conversa liga/desliga "ler respostas em voz alta" (fica salvo). Quando você pergunta falando, a resposta é falada mesmo com ele desligado. A leitura começa na primeira frase, enquanto o resto ainda está chegando. Cada resposta tem o botão 🔊 **Ler em voz alta**, que vira ■ **Parar leitura**. Enviar outra mensagem, tocar em Parar ou no 🎤 também para a voz.
- **Como funciona:**
  - **Detecção de fala:** [Silero VAD](https://github.com/snakers4/silero-vad), pela biblioteca `@ricky0123/vad-web`, carregada da CDN jsDelivr só quando você toca no 🎤. Se ela não carregar, o 🎤 vira gravação simples: toque de novo para enviar.
  - **Transcrição:** `whisper-large-v3` no Groq (`POST /transcribe`), em português, ~0,8 s por fala. Se a cota acabar, usa o `whisper-large-v3-turbo`; cada um permite 2.000 transcrições por dia na conta grátis. Sem Groq, o Gemini transcreve (só WAV/MP3/OGG/FLAC). Para entender melhor:
    - **Contexto:** a última fala do A.RION vai como "texto anterior" para o Whisper, o que ajuda com nomes e assuntos da conversa ("Gol" em vez de "Go"). O nome "A.RION" sozinho não vai mais como dica: com ele, o Whisper transformava qualquer ruído em "A.RION.".
    - **Grau de certeza:** o Whisper diz o quanto confia no que ouviu (`verbose_json`), e as regras foram calibradas com fala, ruído e silêncio:
      - **Barulho, silêncio e fala afogada no barulho** são descartados em silêncio. Isso vale também para o nome sozinho, para créditos de legenda inventados ("Legenda por…", "Amara.org") e para repetições ("Obrigado. Obrigado. Obrigado.").
      - **Frases curtas** ("Sim", "Tchau", "E aí?") só valem se ele tiver certeza de que houve fala.
      - **Frases duvidosas:**
        - no modo conversa, ele pergunta "Desculpa, não entendi direito. Pode repetir?";
        - no 🎤, o texto vai para a caixa de mensagem para você conferir e enviar;
        - falando por cima, ele não interrompe por algo duvidoso.
    - **Pausas:** espera 1,2 s de silêncio (antes 0,9 s) para considerar que você terminou de falar. Quem para para pensar no meio da frase não tem mais a frase cortada ao meio. Falando por cima continua 0,9 s, para interromper rápido.
    - **Aviso para a IA:** mensagens faladas chegam ao modelo com a observação de que foram transcritas e podem ter palavras trocadas. Ele entende pelo sentido e, se algo não fizer sentido, pergunta em vez de adivinhar. A conversa guarda o que você disse, sem a observação.
  - **Voz (`POST /speak`):**
    - Principal: vozes neurais do "Ler em voz alta" do Microsoft Edge, pela biblioteca [edge-tts](https://github.com/rany2/edge-tts), em MP3. Leva 1,2 a 2,6 s por frase, mas as frases são pedidas em paralelo enquanto a anterior toca. É grátis e sem chave, porém é um **uso não oficial** do serviço da Microsoft: pode parar de funcionar um dia.
    - Reserva automática: [Piper](https://github.com/OHF-Voice/piper1-gpl) no PC (WAV), voz `pt_BR-faber-medium` (~63 MB, em `server/data/voices`; baixa sozinha se faltar). Leva 0,1 a 0,5 s por frase e entra sozinho se o Edge falhar (sem internet, Microsoft fora do ar).
    - Em ambas, markdown, links, código e emojis não são lidos, e "A.RION" é lido como "Arion".
- **Configurações** (`server/.env`, opcionais):
  - `AIRON_EDGE_TTS=0` desliga as vozes da Microsoft (só Piper; nada sai do PC).
  - `AIRON_EDGE_VOICE`: voz padrão até você escolher no app (padrão `pt-BR-AntonioNeural`).
  - `AIRON_TTS_VOICE`: voz do Piper (outras pt-BR: `pt_BR-cadu-medium`, `pt_BR-jeff-medium`, `pt_BR-edresson-low`; baixa ao reiniciar o servidor).
  - `AIRON_TTS_SPEED`: velocidade da fala nas duas (1.0 normal; 1.2 mais rápida).
  - `AIRON_STT_MODEL`: modelo de transcrição (padrão `whisper-large-v3`; o `whisper-large-v3-turbo` fica de reserva).
  - `AIRON_VOICE_DEBUG=1`: guarda as últimas falas em `server/data/voz-diagnostico`, só para investigar transcrições erradas.
- O `python -m airon check` testa a voz e a transcrição.

### Voz no app do celular

O app instalado tem a mesma voz da web, rodando no próprio celular, sem o PC. Os mesmos botões funcionam: 🎤, 🎧 modo conversa, falar por cima, 🔊 ler em voz alta e escolher a voz nas Configurações.

- **Ouvir:** o microfone grava em AAC (`.m4a`) pelo `expo-audio`, e o Whisper do Groq transcreve direto do celular. Usa os mesmos modelos, contexto e regras de certeza do PC (`src/voice/voiceText.ts`). Na primeira vez o Android pede permissão para usar o microfone.
- **Perceber quando você para de falar:** no lugar do Silero (que é do navegador), o app lê o medidor de volume do microfone a cada 0,1 s (`src/voice/vad.ts`):
  - **Ruído:** é o nível típico do ambiente enquanto ninguém fala (percentil 30), não o mais baixo.
  - **Começo e fim da fala:** fala é o que passa do ruído por uma margem. Ela termina quando o volume fica 1,2 s abaixo dos picos do ruído; um estalo isolado não conta. Uma fala muito longa termina sozinha em 20 s.
  - **Calibrado num celular Android comum:** com o ganho automático do microfone, o ruído fica em torno de −14 dB e a voz chega a −3 dB.
- **Diagnóstico do microfone** (Configurações, só no celular): mostra as últimas escutas, com o ruído, o pico da voz, se percebeu a fala e como terminou, e o que o Whisper entendeu. Alguns Androids (como a MIUI) não guardam o registro do app, então o diagnóstico fica visível aqui.
- **Detalhes técnicos que causaram falhas no aparelho:**
  - No Android, o medidor de volume do `expo-audio` só liga se `isMeteringEnabled` vier na criação do gravador.
  - O `fetch` do Expo só aceita arquivo no `FormData` como o `File` do expo-file-system; o formato `{ uri, name, type }` do React Native dá "Unsupported FormDataPart implementation".
- **Falar por cima:** enquanto ele fala, o microfone usa o modo de chamada do Android, que cancela o eco da própria voz, e uma margem maior. A conferência de eco pelo texto continua igual à da web.
- **Falar:** as vozes da Microsoft (Antonio, Francisca, Thalita) vêm direto do celular (`src/voice/edgeTts.ts`). É o mesmo serviço que a biblioteca edge-tts usa no PC, com o token da Microsoft reescrito em TypeScript; o teste confere que o token é igual ao da biblioteca Python. Se a voz do Edge falhar, a frase é lida pela **voz do próprio Android** (`expo-speech`), sem aviso.
- **Voz escolhida:** fica no celular. Enquanto você não escolher uma no celular, ele usa a mesma escolhida no PC, que chega na sincronização.
- **Modo "No servidor do PC":** o microfone e a voz do app também funcionam, usando o PC para transcrever e falar.
- **Teste em Node, com os serviços de verdade:** `npx tsx scripts/voice-test.ts`. O teste faz a ida e volta: a voz do Edge fala uma frase, o Whisper transcreve e o resultado é comparado com a frase.

## Internet

- **Pesquisa:** DuckDuckGo e outros buscadores, via biblioteca `ddgs`, sem chave. A busca do Google embutida no Gemini não faz parte da camada gratuita.
- **Leitura de páginas:** o A.RION abre só links que vieram da sua mensagem, de uma pesquisa ou de uma página já aberta, e nunca endereços internos (seu PC, sua rede, o Tailscale). Isso impede que uma página maliciosa use o A.RION para vazar suas memórias ou acessar sua rede.
- **Navegador próprio (fase 1: navegar e ler, só no cérebro do PC):** um Chromium sem janela (Playwright, `server/airon/browser.py`), separado do seu navegador e sem os seus logins. Ele entra quando a leitura simples não basta, como em site que monta a página com JavaScript, abas, "ver mais" ou navegar pelo site.
  - **Mais rápido:** abrir o Chromium do zero leva ~11 s; já aberto, menos de 1 s. Quando a mensagem fala de site, loja, link, preço ou cinema, ele já abre o Chromium enquanto a IA pensa, e mantém a página aberta por 10 min entre as perguntas.
  - **Ferramentas:** `navegador_abrir` (mesma regra de links da leitura de páginas), `navegador_ler`, `navegador_clicar` (pelo número do elemento), `navegador_rolar`, `navegador_voltar` e `navegador_ver`. O `navegador_ver` tira foto da tela e o Gemini descreve; serve para mapas, gráficos e tabelas desenhadas.
  - **Assistir ao vivo:** enquanto ele navega, aparece embaixo do robozinho a janelinha **"A.RION está navegando"** com a tela do site. Ela atualiza a cada passo (abriu, clicou, rolou, voltou) e abre grande ao tocar. As fotos chegam junto com a resposta em tempo real (evento `tela`) e não vão para a IA, então não gastam cota.
  - **Depois da resposta:** fica o **"Caminho no navegador · N telas"**, com miniaturas que rolam para o lado (`GET /navegador/telas/{nome}`, com o token; as últimas 400 fotos ficam em `server/data/navegador`).
  - **O que ele não faz nesta fase:** não preenche campos, não envia formulários, não faz login nem compras. Quando a tarefa precisar disso, ele explica o passo a passo para você fazer.
  - **Segurança:** toda requisição da página (inclusive imagens, scripts e redirecionamentos) passa por um filtro que bloqueia a sua rede. Downloads são recusados, e o texto e as imagens do site são tratados como informação, nunca como ordem, com a mesma proteção contra instruções escondidas. Cada conversa tem a sua aba, e o navegador fecha sozinho depois de 3 minutos parado.
  - **Instalar em outro PC:** `pip install playwright` e `python -m playwright install chromium` (uns 120 MB).

## Segurança

- **Quem chega no servidor:** ele só escuta no próprio PC (`127.0.0.1`). De fora, só pelo Tailscale (`tailnet only`, sem Funnel), ou seja, só os seus aparelhos. Toda rota com dados exige o token do `.env`; as páginas automáticas de documentação da API (`/docs`, `/openapi.json`) ficam desligadas.
- **Instruções escondidas (prompt injection):** depois de ler uma página, uma pesquisa ou um arquivo anexado, o A.RION **não consegue** salvar, apagar ou corrigir memórias nem criar ou concluir lembretes, a menos que a sua própria mensagem peça isso ("guarda isso", "me lembra..."). A extração automática de memórias só vê um resumo curto das respostas dele.
- **Leitura de páginas:** endereços internos (o PC, a rede de casa, a VPN) são bloqueados em cada redirecionamento, e a conexão vai exatamente no IP conferido (contra DNS rebinding), com o certificado checado contra o nome do site.
- **App web:** não pode ser aberto dentro de outro site (contra cliques enganados). Anexos que não são imagem são entregues só como download, sem poder rodar nada.
- **Arquivos no PC:** a pasta do projeto guarda o `.env` (chaves) e o banco (conversas). Deixe-a acessível só à sua conta do sistema e nunca publique `server/.env`, `server/data` nem o cofre.
- **Se perder o celular:** remova-o no painel do Tailscale e troque o `AIRON_TOKEN` no `.env` (depois reinicie o servidor e coloque o token novo nos outros aparelhos).

## Privacidade e limites

- **O que sai do PC:** Google (Gemini: conversas, memórias, anexos por 48 h na Files API e os trechos usados na busca), Groq (texto das conversas e a sua voz, para transcrever), Microsoft (texto lido pelas vozes do Edge), DuckDuckGo (pesquisas) e Open-Meteo (sua cidade). Se o cofre estiver numa pasta de nuvem (OneDrive, Google Drive), as notas e os backups sobem para lá: ative a verificação em duas etapas nessa conta.
- Na camada gratuita, o Google pode usar o que é enviado ao Gemini para melhorar os produtos dele. As memórias relevantes vão junto com cada pergunta. Se isso incomodar, ative o faturamento no AI Studio (camada paga não usa os dados).
- As cotas gratuitas mudam com frequência e são por modelo. Em 20/11/2026 o `gemini-3.6-flash` tinha só **20 pedidos por dia**, e cada uso de ferramenta conta como um pedido. Quando um modelo esgota, o A.RION passa para o próximo de `AIRON_MODELS`. Se todos esgotarem, o app avisa.
  - **Modelo sem cota fica de molho:** o erro 429 diz quando a cota volta (a diária volta às 05:00, horário de Brasília). Até lá o modelo é pulado na hora, sem perder tempo; isso aparece na janela "A.RION" do PC como `sem cota; volto a usar em 21/11 05:00`.
  - **Cota que acaba no meio da resposta:** o texto que já tinha aparecido some, aparece "Trocando de modelo…", e a resposta recomeça no próximo modelo (evento `reset` do `/chat/stream`). Memórias já salvas não se repetem.
  - **Modelo travado:** se o Gemini ficar `AIRON_FIRST_TEXT_TIMEOUT` segundos (padrão 20) sem escrever nada nem usar uma ferramenta, ele é abandonado e a pergunta vai para o próximo modelo. No plano grátis ele às vezes fica quase 1 minuto parado.
- O Groq diz não guardar o que é enviado a ele; mesmo assim, quando ele responde, a pergunta, as memórias relevantes e o texto dos anexos vão para os servidores dele. O áudio do microfone também vai para o Groq ser transcrito. Com as vozes da Microsoft, o texto das respostas lidas em voz alta vai para a Microsoft; para que nada saia do PC, escolha a voz Faber (Piper) ou use `AIRON_EDGE_TTS=0`.

## Modelo reserva (Groq)

Com `GROQ_API_KEY` no `server/.env`, o A.RION usa o [Groq](https://console.groq.com) (gratuito e muito rápido) quando os modelos do Gemini antes dele na lista não respondem: cota esgotada (erro 429), serviço fora do ar ou demora maior que `AIRON_MODEL_TIMEOUT`.

- A ordem fica numa lista só, em `AIRON_MODELS`; nomes com `groq:` vão para o Groq. O padrão é `gemini-3.6-flash, gemini-3.5-flash-lite, groq:openai/gpt-oss-120b, groq:openai/gpt-oss-20b, groq:qwen/qwen3.8-27b, gemini-3.8-flash`: o Groq entra antes do 3.8-flash, que é lento. A extração de memórias (`AIRON_REFLECT_MODELS`) também cai no Groq quando o Gemini falha.
- As ferramentas funcionam igual (memória, pesquisa, leitura de páginas, botões de opção) e a resposta também chega em tempo real.
- **Filtro do Gemini:** às vezes o filtro de segurança do Gemini bloqueia um pedido inocente (`PROHIBITED_CONTENT`; em 21/11/2026 bloqueava "a história do violão"). Nesse caso a pergunta vai direto para o Groq, sem tentar os outros Gemini, que usam o mesmo filtro. Se nem o Groq responder, o app avisa que o filtro bloqueou e sugere escrever de outro jeito. Antes, a resposta vinha vazia ("Não consegui gerar uma resposta"). Vale no PC e no celular.
- **Só texto:** Word, Excel, PowerPoint, CSV, código e outros arquivos de texto entram normalmente. Perguntas sobre **imagem, áudio, vídeo ou PDF** não vão para o Groq: o app avisa para tentar de novo quando o Gemini voltar. Se a imagem foi enviada numa mensagem anterior, o Groq continua a conversa sabendo só o nome do arquivo.
- **Limites gratuitos** (medidos em 20/11/2026): 1.000 pedidos por dia e 8.000 tokens por minuto **em cada modelo**, contando o que vai e o que volta. Uma resposta com ferramentas faz várias idas de 2 a 4 mil tokens, então:
  - ele recebe uma conversa mais enxuta (até 8 mensagens antigas e 6.000 caracteres; textos longos cortados) e é orientado a fazer no máximo 2 pesquisas e 1 página por resposta;
  - se a cota por minuto de um modelo acaba no meio da resposta, o próximo modelo do Groq continua a mesma conversa de onde parou;
  - se os três estouraram e a cota volta em até 20 s, ele espera e tenta de novo.
- Medido no teste: pesquisa do tempo com leitura de página em ~7 s; resposta sem ferramentas em 1–2 s.
- Embeddings (busca nas memórias) e envio de arquivos continuam no Gemini; sem cota, a busca usa TF-IDF e palavras-chave.
- Na janela "A.RION" do PC aparece `Resposta pelo modelo reserva groq:…` quando o Groq responde. O `python -m airon check` testa a chave e os modelos do Groq.
- Sem a chave, os nomes `groq:` são ignorados e tudo funciona como antes, só com o Gemini.

## Estrutura

- [server/](../server/): servidor Python (`airon/`: `agent.py` agente e ferramentas, `routing.py` perguntas simples x normais, `profile.py` personalidade, `reminders.py` lembretes, `tasks.py` tarefas com cobrança, `weather.py` clima, `health.py` painel de saúde, `backup.py` backup diário, `webapp.py` app web e PWA, `llm.py` Gemini, `groq.py` Groq, `router.py` ordem dos modelos entre os dois, `voice.py` transcrição e voz, `files.py` anexos, `memory.py` busca híbrida e índice, `knowledge.py` trechos, PDFs e BM25, `housekeeping.py` arrumação diária e Sobre mim, `brand.py` ícone, `learning.py` modelos de ML, `vault.py` cofre do Obsidian, `web.py` internet, `sync.py` sincronização com o celular, `server.py` API) e testes (`tests/`).
- [mobile/src/brain/](../mobile/src/brain/): cérebro do celular:
  - **Agente e IAs:** `phoneBrain.ts` (agente, ferramentas, conversas, projetos, lembretes, anexos), `prompts.ts` (instruções e ferramentas, iguais às do PC), `llm.ts` (ordem dos modelos e tempo real), `gemini.ts` e `groq.ts` (as APIs).
  - **Busca e aprendizado:** `recall.ts` (busca híbrida), `knowledge.ts` (trechos e BM25), `ml.ts` (aprendizado por reforço e ranking).
  - **Banco e sincronização:** `docstore.ts` e `sqlite.native.ts` (banco do aparelho), `syncEngine.ts` (sincronização), `backgroundSync.native.ts` (tarefa das 3h).
  - **Apoio:** `assist.ts` (clima, datas, personalidade), `notify.native.ts` (avisos dos lembretes e das tarefas, com os botões Feito / Não deu), `tasks.ts` (regras das tarefas e dos dias da semana), `webtools.ts` (internet), `office.ts` (Word, Excel e PowerPoint).
- [mobile/src/voice/](../mobile/src/voice/): voz do app:
  - **Fala do A.RION:** `speech.ts` (fila de frases), `edgeTts.ts` (vozes da Microsoft direto do celular), `player.ts` / `player.native.ts` (tocar áudio), `deviceVoice.native.ts` (voz do Android de reserva).
  - **Ouvir você:** `listen.ts` (microfone no navegador, com Silero), `listen.native.ts` e `vad.ts` (microfone no celular e detector de fala pelo volume), `voiceText.ts` (limpeza do texto e certeza do Whisper).
  - **Modo conversa:** `echo.ts`, `goodbye.ts` e `earcon.ts` / `earcon.native.ts`.
- [mobile/](../mobile/): app Expo/React Native (`src/ChatScreen.tsx` conversa, `src/MemoryScreen.tsx` painel de memórias, `src/RemindersScreen.tsx` lembretes, `src/TasksScreen.tsx` tarefas, `src/voice/` microfone e leitura em voz alta, `src/Shell.tsx` estrutura, barra lateral e atalhos gerais, `src/components/` barra lateral com projetos e fixadas, robozinho (`Robot.tsx`), memórias consultadas (`UsedMemories.tsx`), cartão do índice e da arrumação (`MemoryIndexCard.tsx`), projeto (`ProjectDialog.tsx`), atalhos (`ShortcutsHelp.tsx`), botões animados, falas, opções, anexos e prévias de imagem, `src/RichText.tsx` e `src/highlight.ts` Markdown com código colorido e tabelas, `src/theme.ts` cores).
- [iniciar-arion.bat](../iniciar-arion.bat): inicia o servidor (que também entrega o app web em http://127.0.0.1:8000).
- [atualizar-web.bat](../atualizar-web.bat): gera de novo o app web (`mobile/dist`) depois de mudar o código do app.

Testes do servidor (não usam rede nem chave):

```powershell
cd server; .\.venv\Scripts\python -m pytest -q
```

Verificação do app:

```powershell
cd mobile; npx tsc --noEmit; npx expo lint
```
