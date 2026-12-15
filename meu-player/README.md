# Meu Player

PWA local e offline para importar, organizar e reproduzir músicas no iPhone. Os arquivos são copiados para o IndexedDB do próprio aplicativo; não há backend, conta ou assinatura.

## Recursos da versão 1.1.0

- Importação múltipla de MP3, M4A, AAC, WAV e FLAC (quando o Safari decodificar o formato).
- Biblioteca pesquisável, detecção de duplicados e leitura de título, artista e álbum em tags ID3v2 de MP3.
- Playlists locais, inclusão/remoção de músicas, renomeação e exclusão.
- Reprodução, pausa, anterior/próxima, progresso, volume, aleatório, repetição e fila.
- Integração progressiva com Media Session e alvo de compartilhamento.
- Funcionamento offline após o primeiro carregamento.
- Indicador online/offline, confirmação do cache e restauração da última faixa e posição.
- Backup e restauração em JSON, incluindo os arquivos de áudio.

## Testar localmente

Service workers exigem HTTPS ou `localhost`. Na pasta `meu-player`, inicie qualquer servidor estático, por exemplo:

```bash
npx serve .
```

Abra o endereço mostrado. A abertura direta de `index.html` por `file://` não ativa a instalação/offline.

Para conferir o modo avião: abra uma vez com internet, aguarde a mensagem **Aplicativo pronto para uso offline**, instale a PWA, ative o modo avião, feche e abra o aplicativo pelo ícone. A interface e as músicas já importadas devem continuar disponíveis.

## Publicar gratuitamente com HTTPS

### GitHub Pages

1. Crie um repositório no GitHub e envie o conteúdo desta pasta, com `index.html` na raiz publicada.
2. Em **Settings > Pages**, escolha **Deploy from a branch**.
3. Selecione a branch principal e a pasta raiz.
4. Aguarde o endereço HTTPS fornecido pelo GitHub.

Também é possível arrastar esta pasta para Cloudflare Pages ou Netlify. O aplicativo básico não usa os servidores dessas plataformas para guardar ou reproduzir as músicas; eles servem somente os arquivos HTML/CSS/JS da PWA.

## Instalar no iPhone

1. Abra o endereço HTTPS no **Safari**.
2. Toque no botão **Compartilhar**.
3. Escolha **Adicionar à Tela de Início** e confirme.
4. Abra **Meu Player** pelo ícone criado e importe músicas do app Arquivos.

## Limitações reais do iOS

- O Safari decide quais codecs pode reproduzir. FLAC, AAC ou WAV podem variar com a versão, o contêiner e a codificação.
- O manifesto contém `share_target` e `file_handlers`, mas o iOS/Safari não oferece esses recursos de forma uniforme. Se o app não aparecer no menu Compartilhar, salve o anexo em **Arquivos** e use **Importar músicas**.
- A Media Session API é usada quando presente, mas controles na tela bloqueada e áudio em segundo plano dependem do iOS. O sistema pode suspender a PWA.
- O controle de volume por JavaScript pode ser ignorado no iPhone; nesse caso, use os botões físicos ou a Central de Controle.
- IndexedDB é armazenamento local, não um cofre permanente. O iOS pode remover dados por falta de espaço, limpeza manual ou políticas do sistema. Exporte backups regularmente.
- A solicitação de armazenamento persistente pode não ser oferecida ou concedida pelo Safari.
- A exportação monta um JSON em memória; bibliotecas muito grandes podem exceder a memória disponível. Para coleções grandes, faça backups menores e mantenha os originais no app Arquivos.
- ID3v2 é lido de forma básica. Capas, ID3v1 e metadados específicos de M4A/FLAC não são interpretados nesta versão.

## Estrutura

- `index.html` — interface acessível e telas.
- `style.css` — tema escuro responsivo para toque.
- `app.js` — banco local, importação, biblioteca, playlists, player e backup.
- `sw.js` — cache offline, atualização do aplicativo e recebimento progressivo por compartilhamento.
- `manifest.webmanifest` — instalação da PWA.
- `icons/` — ícones da tela inicial.

Todo o processamento e armazenamento básico ocorre no aparelho.
