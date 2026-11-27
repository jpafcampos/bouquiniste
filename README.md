# Estante

App pessoal (PWA) para organizar livros e leituras: o que você tem, leu, quer ler, quer ter e emprestou.
Os dados ficam só no celular (IndexedDB). Não há servidor.

## Publicar no GitHub Pages

1. Crie um repositório novo, por exemplo `estante`, e envie todos os arquivos desta pasta para a raiz dele.
   ```bash
   git init && git add . && git commit -m "Estante v0.1.0"
   git branch -M main
   git remote add origin git@github.com:SEU_USUARIO/estante.git
   git push -u origin main
   ```
2. No GitHub: **Settings → Pages → Build and deployment → Source: Deploy from a branch → `main` / `(root)`**.
3. Em um ou dois minutos o app estará em `https://SEU_USUARIO.github.io/estante/`.
   Se o seu site de usuário tem domínio próprio, o app aparece em `https://seudominio/estante/`.

## Instalar no Android

1. Abra o endereço no **Chrome** do celular.
2. Menu ⋮ → **Instalar app** (ou "Adicionar à tela inicial").
3. Abra pelo ícone. Na primeira vez que usar a câmera, permita o acesso.

## Como usar

- **Por autor**: digite o nome, veja as obras com as edições brasileiras e marque *Tenho*, *Quero ter*, *Li* ou *Quero ler*. Depois toque em **Salvar**.
- **Escanear**: aponte a câmera para o código de barras (ISBN). Com o **Modo estante** ligado, cada livro escaneado entra direto como *Tenho*. Dá para desfazer pelo aviso que aparece embaixo.
- **Estante**: filtros, busca, e o detalhe de cada obra (status de leitura, nota, datas, exemplares, tradutor, empréstimos, notas).
- **Mais**: backup (.json), exportação para planilha (.csv), restauração e chave opcional do Google Books.

**Faça backup de vez em quando** (Mais → Salvar backup) e guarde o arquivo fora do celular. Se você limpar os dados do Chrome ou desinstalar o app, a biblioteca é apagada.

## Fontes de dados

| Fonte | Uso |
|---|---|
| Google Books | Busca por autor (`inauthor:` + `langRestrict=pt`) e fallback de ISBN |
| Open Library | Busca por autor agrupada por obra (`/works/…/editions.json`) |
| BrasilAPI | Busca por ISBN (agrega CBL, Mercado Editorial, Open Library e Google Books) |

O filtro de "edição brasileira" usa o prefixo do ISBN: 978-85 e 978-65.
Sem chave, o Google Books tem um limite baixo de buscas por dia. Para criar uma chave: Google Cloud Console → APIs e serviços → ativar "Books API" → Credenciais → Criar chave de API. Depois cole a chave em Mais → Fontes de dados.

## Arquivos

- `index.html`, `styles.css`, `app.js`: interface
- `db.js`: banco local (Dexie/IndexedDB) e backup
- `sources.js`: buscas e normalização (ISBN, agrupamento de edições em obras)
- `sw.js`: funcionamento offline
- `lib/dexie.min.js`: Dexie 4 (licença Apache 2.0)

## Atualizar o app

Depois de mudar qualquer arquivo, aumente `VERSION` em `sw.js` (por exemplo, `estante-v0.1.1`) e faça o push.
O celular pega a versão nova na segunda vez que o app for aberto.
