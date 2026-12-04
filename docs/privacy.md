# Privacidade — ferramenta "Foto → Story" (StoryCraft)

Decisões tomadas para cumprir a seção B6 do [AGENTS.md](../AGENTS.md).

## Nível da Gemini API

- **Produção usa o nível pago** da Gemini API. No nível gratuito, os termos permitem que o Google use os dados enviados para melhorar produtos, o que não serve para fotos de usuários.
- A chave (`GEMINI_API_KEY`) deve ser de um projeto com faturamento ativo.
- Antes de cada troca de modelo, confira os termos e a política de dados de cada nível na documentação oficial.

## O que é enviado ao Google

- Só a foto, já **recodificada do zero** pelo servidor:
  - sem EXIF, XMP, IPTC, GPS nem perfil ICC;
  - reduzida a no máximo 1024 px no lado maior.
- Só o prompt fixo `prompts/analyze.v1.txt`.
- Nunca é enviado: nome, e-mail, IP, conta, token, o texto digitado pelo usuário nem o nome original do arquivo.
- O modelo **não gera nem edita pixels**. Ele só devolve um JSON com escolhas de uma lista fechada:
  - foco (x, y);
  - tipo de cena;
  - duas cores de uma paleta fixa;
  - estilo de fundo;
  - luminosidade.
- O story é montado pelo nosso código só com os pixels da foto do usuário.
- Por isso o story não carrega SynthID e não precisa do rótulo "editado com IA". A interface informa quando o enquadramento e as cores foram sugeridos pela Gemini.

## Retenção

- **Nada é gravado em disco.** O upload fica só na memória (`multer.memoryStorage`) durante a requisição.
- O story volta na própria resposta HTTP (`no-store`). Por isso não existem URLs de arquivo nem TTL a gerenciar.
- Quando a requisição termina, a foto e o story somem do servidor. O cache do `sharp` está desligado.
- O texto do story é desenhado no navegador do usuário e nunca vai para o servidor.
- As fotos não são usadas para treinar, avaliar nem fazer demonstrações.

## Logs

Cada geração registra uma linha `[storycraft]` com estes campos, e só estes (lista fechada em `server/storycraft/log.js`):

| Campo | Conteúdo |
|---|---|
| `reqId` | id aleatório da requisição |
| `sha256` | hash da entrada |
| `model`, `modelVersion` | modelo e versão |
| `latencyMs` | latência |
| `finishReason`, `blockReason` | motivos devolvidos pela API |
| `checks`, `similarity` | resultado das checagens B5 |
| `outcome`, `source`, `reason`, `style`, `attempts` | resultado, origem e caminho da geração |

Bytes, base64, legendas, respostas do modelo e a chave nunca são registrados. Há testes para isso em `test/pipeline.test.js` e `test/http.test.js`.

## Consentimento e isolamento

- Antes de gerar, o usuário declara que tem direito de usar a imagem. Sem isso, o servidor recusa.
- Cada chamada à API leva uma única foto. Fotos de usuários diferentes nunca são misturadas.

## Limites conhecidos

- Sem `GEMINI_API_KEY`, no teto diário (`STORY_DAILY_AI_CAP`) ou com a concorrência cheia, o serviço entra em **modo degradado**: só composição determinística.
- Nesse modo a foto não passa pelos filtros de segurança da Gemini. O story é só a foto do próprio usuário reenquadrada, entregue ao próprio usuário, e o servidor não publica nada.
