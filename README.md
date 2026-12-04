# Autostory tool v1.1.0

Monte stories 1080×1920 e compartilhe no app que quiser (Instagram, WhatsApp, Facebook, TikTok...). Não precisa fazer login no site.

O site tem duas ferramentas, escolhidas na barra superior:

- **Produto**: cole o link de um produto do Mercado Livre, OLX, Shopee ou Amazon.
- **Foto → Story**: envie uma foto e o site a adapta para o formato de story com ajuda da Google Gemini API, seguindo as regras do [AGENTS.md](AGENTS.md).

## Como funciona

### Produto

1. **Background**: escolha um fundo pronto ou envie uma imagem. A imagem enviada fica salva no navegador e vira o fundo padrão.
2. **Link**: cole a URL para extrair as fotos e escolha quais usar. Com mais de uma foto, escolha entre **Colagem** e **Vários stories**. Se a extração falhar, use **Adicionar fotos do dispositivo**.
3. **Preço em destaque**: defina o preço, a condição de pagamento ou um texto (ex.: "12x sem juros").
4. **Preview**:
   - **Gerar novamente** troca o estilo.
   - **Editar disposição** permite arrastar os elementos.
   - **Postar** abre o menu de compartilhamento do sistema, onde você escolhe o app.

### Foto → Story

1. Envie uma foto (JPEG, PNG ou WebP, até 10 MB) e confirme que tem direito de usá-la.
2. Opcional: escreva um texto. Ele é desenhado no story exatamente como foi digitado.
3. Toque em **Gerar story**.
   - O servidor valida e limpa a foto, pede à Gemini só uma análise (foco, tipo de cena, cores, estilo de fundo) e monta o story em código, com os pixels da sua foto.
   - Nada é inventado ou gerado por IA dentro da imagem.
4. No preview:
   - **Gerar novamente** troca o fundo e as cores sem nova chamada à IA.
   - **Postar** abre o menu de compartilhamento.

### Compartilhar

No celular, **Postar** abre o menu nativo do sistema (Web Share API) com a imagem pronta. Onde o navegador não oferece esse menu (por exemplo, no desktop), abre uma janela para **baixar** ou **copiar** a imagem.

Outros detalhes:
- O tema claro ou escuro segue o do dispositivo.
- O layout se adapta a desktop e celular.
- O site pode ser instalado como app (PWA).
- No Android, depois de instalado, o Autostory aparece em **Compartilhar** nos apps das lojas.

## Estrutura

```
server/index.js            API: extração, proxy de imagens das lojas, /api/story
server/extract.js          extração de produtos (Amazon em Node; demais lojas via robô)
server/pyscraper.js        ponte para o robô em Python
scraper/                   robô em Python: foto principal de Mercado Livre, OLX e Shopee
server/storycraft/         pipeline Foto → Story (AGENTS.md parte B)
  upload.js                B2: magic bytes, tamanho, dimensões, animação
  sanitize.js              B2/B6: decodificação segura, recodificação sem metadados
  gemini.js                B3/B7/B8: chamada REST, saída estruturada, filtros, novas tentativas
  schema.js                B1.4/B4: schema fechado e validador
  compose.js               B1.5: composição determinística com sharp
  verify.js                B5: formato, metadados, fidelidade
  limits.js, log.js        B9 e B6: limites, teto diário, concorrência, logs restritos
  pipeline.js              orquestra tudo, com fallback determinístico (B8)
config/models.toml         modelo, versão e parâmetros (B9)
prompts/analyze.v1.txt     instrução de sistema fixa e versionada (B4)
public/                    site (HTML/CSS/JS puros), manifest e service worker
test/                      testes (node:test) com imagens sintéticas e API mockada
docs/privacy.md            decisões de privacidade (B6)
```

## Rodando

Requer Node.js 20.12 ou mais recente. Instale as dependências:

```bash
npm install
```

Crie o arquivo de configuração:

```bash
cp .env.example .env
```

Inicie o servidor:

```bash
npm start
```

O site abre em http://localhost:3000.

- Defina `GEMINI_API_KEY` no `.env` com uma chave do **nível pago** (veja [docs/privacy.md](docs/privacy.md)).
- Sem chave, **Foto → Story** funciona em modo degradado: composição automática sem IA.
- A ferramenta **Produto** não usa a chave da Gemini.

### Robô de fotos (Mercado Livre, OLX, Shopee)

Links dessas três lojas são enviados ao robô em Python da pasta `scraper/`. Instale as dependências dele (Python 3.10+):

```bash
cd scraper
python -m venv .venv
.venv/bin/python -m pip install -r requirements.txt      # Windows: .venv\Scripts\python.exe -m pip install -r requirements.txt
```

No `.env`, aponte `PYTHON_BIN` para esse Python e, para o Mercado Livre, preencha `ML_CLIENT_ID` e `ML_CLIENT_SECRET` com um app gratuito criado em https://developers.mercadolivre.com.br. Detalhes em [scraper/README.md](scraper/README.md).

## Testes

Roda os testes sem a API real (o cliente Gemini é mockado):

```bash
npm test
```

O teste de integração com a API real é separado, custa dinheiro e só roda com `STORY_LIVE=1` e `GEMINI_API_KEY` definidos:

```bash
npm run test:live
```

## Modelo da Gemini

- O modelo fica em `config/models.toml`.
- Hoje é `gemini-3.5-flash-lite` (estável), conferido em https://aistudio.google.com/docs/models/gemini-3.5-flash-lite em 2026-12-04.
- Trocar o modelo exige conferir a documentação oficial e rodar a bateria de testes completa (AGENTS.md B9/B10).
- O carregador da configuração recusa `BLOCK_NONE`/`OFF`, temperatura acima de 0,4 e qualquer ferramenta (busca, execução de código, URL context, function calling).

## Observações sobre a extração

- **Mercado Livre**: a foto vem da API oficial. Ler o site direto não funciona: ele manda acessos automáticos para uma tela de login.
- **OLX** e **Shopee**: o robô lê o HTML uma vez, como um navegador comum. Em teste real (2026-12-04), a OLX bloqueou o robô (Cloudflare) e a Shopee entregou a página sem a foto, porque ela é montada por JavaScript. Nesses casos o site cai em **Adicionar fotos do dispositivo**. O robô não tenta se disfarçar para driblar bloqueios.
- **Amazon** continua no extrator em Node (`server/extract.js`), com Open Graph e JSON-LD.
- Links curtos (`amzn.to`, `meli.la`, `s.shopee.com.br`) são seguidos automaticamente.
