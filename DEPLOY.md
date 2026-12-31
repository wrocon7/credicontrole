# CrediControle web: como rodar e publicar

App Node.js + Express. Banco **PostgreSQL** quando existe `DATABASE_URL`. Sem ela, usa um Postgres
embutido (PGlite) que grava na pasta `PGLITE_DIR` (padrão `./dados`).

O que tem:
- `/`: o sistema (pede login).
- `/login`: entrada.
- `/usuarios`: só para administradores. Cadastrar operadores, desativar, trocar senha.
- `/cadastro`: **formulário público de pré-cadastro**. O que a pessoa envia cai em *Pré-cadastro* com origem "Link". Use `/cadastro?f=GC12` para registrar de qual franquia veio.

A tela principal é `app/credicontrole.html`, a mesma da versão do claude.ai. Daqui para frente, **esta é a versão
oficial**: o link do claude.ai fica só como protótipo.

## Rodar no computador

```bash
npm install
cp .env.example .env      # ajuste os valores; sem DATABASE_URL usa o banco embutido em ./dados
npm run dev               # http://localhost:3300
npm test                  # testes da API (sobe um servidor com banco em memória)
```

O primeiro administrador é criado no início, a partir de `ADMIN_EMAIL` e `ADMIN_SENHA`, **só se ainda não
existir nenhum usuário**.

## Publicar (Render, como o CLAUDIM)

1. Crie um repositório no GitHub só com esta pasta (`web/`):
   ```bash
   git init && git add . && git commit -m "CrediControle web"
   ```
   O `.gitignore` já deixa de fora `.env`, `dados/` e `node_modules/`.
2. **Banco**: crie um PostgreSQL. O Render Postgres grátis **expira em 30 dias**. Para não perder dados, use um
   plano pago ou o **Neon** (grátis, não expira). Copie a *connection string*.
3. Na Render: **New → Web Service** a partir do repositório. Ela detecta o `Dockerfile`.
4. Variáveis de ambiente:

   | Variável | Valor |
   |---|---|
   | `DATABASE_URL` | connection string do Postgres. No Neon, troque `sslmode=require` por `sslmode=verify-full` |
   | `PGSSL` | deixe vazio se a string já tem `sslmode=verify-full` (Neon); `1` só se o banco exige SSL e a string não diz nada |
   | `SESSION_SECRET` | texto longo e aleatório (trocar derruba todas as sessões) |
   | `ADMIN_EMAIL` / `ADMIN_SENHA` | primeiro administrador (senha com 8+ caracteres) |

5. Deploy. Teste em `https://seu-app.onrender.com/saude` (deve responder `{"ok":true}`).

> A Render grátis "dorme" depois de ~15 min sem acesso, e o primeiro acesso demora uns segundos. Para não
> dormir: plano pago, ou **Koyeb** (mesmos passos).

### Servidor próprio (VPS)

```bash
docker build -t credicontrole .
docker run -d --restart=always -p 3300:3300 --env-file .env credicontrole
```

Coloque **HTTPS** na frente (Caddy ou Nginx). Em produção o cookie de login só trafega por HTTPS.

Para não manter um Postgres, deixe `DATABASE_URL` vazio e aponte `PGLITE_DIR` para um disco persistente
(`-v /srv/credicontrole:/dados -e PGLITE_DIR=/dados`). Serve para uma carteira pequena. Para fazer backup, copie
a pasta com o app parado.

## Primeiro acesso

1. Entre com o administrador. O sistema pede para trocar a senha inicial (a das variáveis do servidor) antes de continuar.
2. Cadastre os operadores em **Usuários** com uma senha provisória. Cada um troca a dele no primeiro acesso.
3. Em **Configurações**, preencha **"Nome da empresa no formulário público"** e, se quiser, o texto de
   privacidade. A LGPD exige que a pessoa saiba quem recebe os dados.
4. **Copiar mensagem do pré-cadastro** fica no rodapé do menu: copia o texto pronto com o link. Para registrar a
   franquia, acrescente `?f=NOME` no fim do link.
5. Apague os dados de teste, se tiver usado o banco embutido para testar.

## Rotas, operadores e confirmação do Pix

- **Rotas:** cadastre os nomes em **Configurações → Rotas** (ex.: `Rota 1, Rota 2, Rota 3`). Em **Usuários**, ligue cada
  operador a uma rota. Na ficha do cliente, o administrador escolhe a rota; cliente criado pelo operador cai na rota dele.
- **O que o operador vê:** só os clientes, contratos e pagamentos da própria rota. Das outras rotas, só nome, CPF, rota e situação dos clientes (Clientes geral); o resto não sai
  do servidor.
- **Administrador com rota:** em Usuários, o administrador também pode ter uma rota. Ele continua vendo tudo; a rota dele
  vale para o link de pré-cadastro que ele copia e para os clientes que ele cadastra.
- **Caixa por rota:** cada lançamento guarda a rota do cliente (lançamentos antigos usam a rota atual do cliente; despesa
  manual escolhe a rota). Em Caixa há abas por rota e o fechamento do mês por rota.
- **Período:** o caixa e os relatórios abrem no mês atual; dá para escolher outro mês, "Mês passado", "Este ano" ou
  datas de/até. Metas mensais são proporcionais ao período (ex.: 15 dias de um mês de 30 = meia meta).
- **Relatórios** (só administrador), por rota e período, com "Gerar PDF" (impressão → "Salvar como PDF"):
  - Resumo: vendas, recebido, despesas, resultado, metas, a receber, em atraso, listas do período.
  - Fechamento de caixa: saldo anterior, entradas e saídas por categoria, por rota, por forma de pagamento e por dia.
  - Atingimento de metas: por rota e por operador, com quanto falta e a projeção no ritmo atual.
  - Carteira e inadimplência: atraso por faixa de dias, contratos por situação, carteira por rota, maiores saldos.
  - Rentabilidade: emprestado, ticket médio, taxa média, juros (parcelas divididas na proporção do contrato; multa e
    mora contam como juros), descontos, despesas, lucro, capital recuperado.
  - Comparativo mensal: 12 meses com gráficos de vendas e recebido.
- **Metas do operador:** em Usuários, cada pessoa pode ter meta mensal de vendas e de recebimento (em branco = sem meta).
  Vendas = contratos que a pessoa lançou; recebido = pagamentos desses contratos. O sistema grava quem lançou cada
  contrato e lançamento (`criadoPor`); contratos antigos contam para o operador da rota quando a rota tem um só.
- **Baixa com juros e capital escolhidos** (saldo devedor): no pagamento, marque "Escolher quanto vai para juros e quanto
  vai para capital". Se os juros pagos forem menores que os do período, escolha se o resto fica no saldo ou vira desconto.
- **Contrato novo** começa como **Simulação** (fora de todas as contas), seja de quem for. Quando o cliente confirma, a rota ou
  o administrador aprova e ele fica **Aguardando Pix**; o administrador clica em **Confirmar Pix** (informa a data) e o
  contrato passa a valer nessa data, com a saída no caixa.
- **Baixa:** por padrão só o administrador registra recebimentos. Para liberar os operadores, marque
  "Operadores podem registrar recebimentos" em Configurações. Excluir e estornar continuam só do administrador.
- **Link de pré-cadastro por rota:** o operador copia a mensagem com `?f=<rota>` no link, e o pré-cadastro já cai na rota.
- **Valor da parcela:** no novo contrato (parcelado, Price e só juros) dá para digitar o valor da parcela; a taxa é
  recalculada e fica gravada no contrato.

## Recuperação de senha

No login há o link **"Esqueci minha senha"**. A pessoa informa o e-mail e:

- **Com e-mail configurado**, recebe um link que vale 30 minutos e serve uma vez só. Cadastre na Render:

  | Variável | Valor |
  |---|---|
  | `APP_URL` | endereço do sistema, sem barra no fim (ex.: `https://credicontrole.onrender.com`) |
  | `SMTP_HOST` / `SMTP_PORT` | ex.: `smtp.gmail.com` / `465` |
  | `SMTP_USER` / `SMTP_PASS` | a conta e uma **senha de app** (no Gmail: Conta Google → Segurança → Senhas de app; exige verificação em duas etapas) |
  | `SMTP_FROM` | opcional, ex.: `CrediControle <sua-conta@gmail.com>` |

- **Sem e-mail configurado**, o pedido aparece em **Usuários** ("pediu nova senha em…") e o administrador define uma
  senha provisória com **Nova senha**. A pessoa troca no primeiro acesso.

A resposta da tela é a mesma exista o e-mail ou não, para não revelar quem tem conta.

## Segurança

- **Papéis:** o *operador* cadastra clientes, cria contratos, acrescenta pagamentos, renegocia vencimento e marca
  inadimplência. Só o *administrador* exclui, estorna, cancela contrato, muda valor, taxa ou datas de um contrato,
  altera um pagamento ou lançamento de caixa já gravado, dá baixa como perda (ou desfaz), mexe em Configurações, gerencia usuários, vê a auditoria e
  baixa a cópia de segurança. O servidor recusa essas ações (regras em `regras.js`), não só a tela.
- **Gravações juntas:** pagamento no contrato e lançamento no caixa entram na mesma transação (`/api/lote`): ou
  entram os dois, ou nenhum. O mesmo vale para criar contrato, estornar e excluir.
- **Duas pessoas no mesmo registro:** cada gravação leva a versão em que a tela se baseou. Se outra pessoa gravou
  antes, o servidor recusa (erro 409), a tela se atualiza e a pessoa refaz. Ninguém apaga o lançamento do outro sem ver.
- **Formato:** o servidor confere valores, datas e tipos antes de gravar contratos e lançamentos.
- **IP de quem acessa:** os limites de tentativas (login, troca de senha, pré-cadastro) e a auditoria usam o IP real.
  Na Render ele vem do cabeçalho `CF-Connecting-IP` (automático). Em outro servidor, ajuste `TRUST_PROXY` (quantos
  proxies há na frente; padrão 1) ou `IP_HEADER` (nome do cabeçalho em que o seu proxy entrega o IP).
- **Outros sites:** pedidos que alteram dados só são aceitos quando vêm das páginas do próprio sistema.
- **Auditoria** (menu → Auditoria): quem criou, alterou ou excluiu o quê, quando e de qual IP, com o valor antes e
  depois. Também registra logins (inclusive os recusados), trocas de senha, cópias baixadas e pré-cadastros pelo link.
- **Senhas:** guardadas com scrypt (o custo vai junto do hash e é atualizado no login). Trocar a senha (menu →
  Minha senha) derruba os logins abertos nos outros aparelhos, assim como desativar o usuário ou mudar o papel dele.
  Senha definida pelo administrador é provisória: a pessoa troca no próximo acesso. Login: 10 tentativas por
  aparelho e e-mail e 40 por aparelho, a cada 15 minutos.
- **Navegador:** HTTPS obrigatório (HSTS), scripts só do próprio servidor (CSP com nonce), sem moldura de outros
  sites e sem cache nas respostas da API.
- **Ao atualizar para esta versão** todos precisam entrar de novo, e os usuários que já existiam são obrigados a
  trocar a senha.

## Lembretes de vencimento no WhatsApp

**Sem configurar nada:** em **Cobranças → Lembretes de hoje** aparecem os clientes a avisar no dia (por padrão,
quem vence amanhã e hoje). O botão **"Abrir conversa"** abre o WhatsApp de quem está usando, no celular ou no
WhatsApp Web, com a mensagem pronta (o texto de Configurações → Mensagem de cobrança). A lista marca quem já
foi avisado, por quem e a que horas, para duas pessoas não mandarem o mesmo aviso. O menu mostra quantos faltam.

**Automático (opcional):** o servidor manda sozinho. Atenção: um número ligado à API oficial da Meta, em geral,
deixa de funcionar no aplicativo do WhatsApp e no WhatsApp Web, e as respostas dos clientes passam a chegar só pela
API. Por isso vale usar um número separado só para os avisos, ou ficar com a lista acima.

Todo dia, às 9h, o sistema avisa os clientes dos vencimentos (por padrão, um dia antes e no dia) pela **API oficial
do WhatsApp (Meta)**. Cada aviso sai uma vez só, e quem não quer receber fica de fora. A tela é **menu → Lembretes
no WhatsApp** (só administrador): mostra o que sai hoje e o histórico, e tem um botão para enviar na hora.

1. **Número na API oficial.** No Meta Business (o mesmo processo do CLAUDIM), ligue um número à WhatsApp Cloud
   API e anote o **Phone Number ID**. Gere um **token permanente** (usuário do sistema com permissão
   `whatsapp_business_messaging`).
2. **Mensagem modelo.** Para mandar mensagem sem o cliente ter escrito antes, a Meta exige um modelo aprovado. No
   WhatsApp Manager → *Modelos de mensagem* → *Criar*:
   - Categoria **Utilidade**, idioma **Português (BR)**, nome `lembrete_vencimento`.
   - Corpo com **3 variáveis, nesta ordem**: primeiro nome, valor e data. Exemplo:
     > Olá {{1}}, passando para lembrar que o seu pagamento de {{2}} vence em {{3}}. Se já pagou, desconsidere.
   - O valor é o da parcela. Nos contratos de saldo devedor, é o total para quitar na data do vencimento.
3. **Variáveis na Render** (Environment):

   | Variável | Valor |
   |---|---|
   | `WHATSAPP_PHONE_NUMBER_ID` | o Phone Number ID |
   | `WHATSAPP_TOKEN` | o token permanente |
   | `WHATSAPP_TEMPLATE` | `lembrete_vencimento` (o nome do modelo) |
   | `WHATSAPP_TEMPLATE_LANG` | `pt_BR` (opcional; é o padrão) |
   | `CRON_TOKEN` | texto longo e aleatório (o mesmo do passo 4) |

4. **Agendamento diário** (GitHub Actions, já está no repositório em `.github/workflows/lembretes.yml`). No GitHub
   → *Settings → Secrets and variables → Actions*, crie os secrets `APP_URL` (ex.: `https://credicontrole.onrender.com`)
   e `CRON_TOKEN` (o mesmo valor da Render). Para testar, vá em *Actions → Lembretes de vencimento → Run workflow*.
5. **Ligar** em menu → Lembretes no WhatsApp: marque "Enviar os lembretes automaticamente" e escolha os dias
   (`1, 0` = véspera e dia; acrescente `-3` para avisar três dias depois do vencimento).

### WhatsApp das rotas pelo WhatsGW (dez/2026)

Com o WhatsGW, cada rota manda do seu próprio número de trabalho (números comuns, conectados por QR Code na conta do
WhatsGW). Quando `WHATSGW_APIKEY` existe, ele substitui a Meta nos lembretes automáticos.

1. No WhatsGW, conecte os números das rotas e copie a **API Key** da conta (uma chave serve para todos os números).
2. Na Render (Environment): `WHATSGW_APIKEY` = a chave. Opcional: `WHATSGW_PAUSA_MS` (pausa entre lembretes automáticos,
   padrão 4000; cada pausa sorteia entre 1× e 2× esse valor) e `WHATSGW_URL` (padrão `https://app.whatsgw.com.br/api`).
3. No sistema, Configurações → **WhatsApp das rotas**: o número de cada rota e o **Padrão** (clientes sem rota e rota sem
   número). A coluna Situação chama `PhoneState` do WhatsGW para cada número.

O que muda: `whatsgw.js` (`/WhatsGw/Send`, texto e arquivo em base64, `simule_typing`); `lembretes.js` monta o texto da
Mensagem de cobrança (`{nome} {parcela} {valor} {vencimento} {atraso}`) e escolhe o número pela rota do contrato (ou do
cliente), gravando `de` na tabela `lembretes`; sem número para a rota, o lembrete fica "pulado" com o motivo.
`POST /api/whats/enviar` (`{contratoId, texto, comprovante}`, qualquer usuário que enxerga o contrato, 80 envios por hora
por usuário) é o que os botões "Enviar pelo WhatsApp da rota" usam; vai para a auditoria (`whatsapp_enviado`/`whatsapp_erro`).
`GET /api/whats` diz se está ligado; `GET /api/whats/estado` (admin) mostra a situação dos números.

Risco: número comum (modo Flexível do WhatsGW) pode ser bloqueado pelo WhatsApp se mandar em massa para quem não conhece.
Só clientes que aceitaram lembretes recebem os automáticos.

**Consentimento:** a Meta exige que o cliente tenha aceitado receber mensagens. O formulário público pergunta, e quem
não marcar fica como "não quer lembretes". Para os clientes antigos, use a caixa *"Não mandar lembretes de
vencimento pelo WhatsApp"* na ficha do cliente.

## Backup

Pelo próprio sistema: menu → **Baixar cópia de segurança** (só administrador) gera um arquivo JSON com a carteira
inteira. Guarde num lugar seguro, porque ele tem dados pessoais.

No Postgres:
```bash
pg_dump "$DATABASE_URL" > backup-$(date +%F).sql
```
Faça isso pelo menos uma vez por semana. Os planos pagos da Render e do Neon também têm backup automático.

## Teste de volume

Medido em 10/11/2026 num banco local de teste com dados fictícios (o banco embutido, não o Postgres de produção):

| Carteira | Abrir uma tela | Buscar na lista | Uma alteração (redesenho) | Carga completa dos dados |
|---|---|---|---|---|
| 350 contratos (1.900 registros) | 6 a 34 ms | — | 28 ms | 0,8 MB em 0,16 s |
| 3.500 contratos (20.500 registros) | 12 a 41 ms | 15 ms | 114 ms | 8,4 MB em 1 s |

As listas de Contratos e Clientes mostram 200 linhas por vez ("Mostrar mais"). A tela busca mudanças a cada 4
segundos (12 ms quando não há nada novo) e confere tudo a cada 10 minutos.

Para repetir, com o servidor apontando para a mesma pasta:

```bash
PGLITE_DIR=/caminho/de/teste/banco node testes/semeia-volume.js 350 2800   # ativos e quitados; recusa rodar com DATABASE_URL
```

O script cria o usuário `volume@teste.local` e grava a senha em `login-volume.txt`, ao lado da pasta do banco.

## Ainda não feito

- **Restaurar a cópia de segurança:** o sistema baixa a cópia, mas ainda não tem como carregá-la de volta.
- **Importador CSV** do sistema atual (aguardando os arquivos exportados).
- Envio de foto do documento no pré-cadastro.
- Franquias com permissão separada (hoje todo usuário vê a carteira inteira).

- **Pagamento a menor (parcelados):** quando o valor recebido é menor que o devido, o sistema pede um **motivo (opcional)** e
  pergunta o que fazer com o que faltou: somar na próxima parcela em aberto (a parcela atual fica "Paga a menor") ou
  deixar em aberto na mesma parcela. O campo **Juros por atraso** (em % ou R$) só aparece nesse caso e soma os juros
  junto com o que faltou. O estorno desfaz o repasse; se a parcela que recebeu o valor já tiver pagamento, estorne
  ela antes. O servidor só aceita mudança no valor de uma parcela quando ela vem junto com o pagamento que a causou.

- **Juros e capital em cada pagamento (parcelados):** a tela de receber parcela traz "Quanto é juros" e "Quanto é
  capital", já divididos na proporção do contrato; mudando um, o outro completa o valor. Fica gravado no pagamento
  (`juros`, `capital`) e no lançamento do caixa. A ficha do contrato mostra capital e juros recebidos e o capital em
  aberto; a ficha do cliente ganhou o quadro **Pagamentos** com os totais e cada pagamento separado. Pagamentos antigos
  sem divisão usam a proporção do contrato.

- **Foto no pré-cadastro:** o formulário público tem "Abrir a câmera" → "Tirar foto" (obrigatória: sem foto o envio é recusado). Só abre a câmera ao
  vivo (não existe campo de arquivo, então não dá para escolher da galeria). A página `/cadastro` é a única com
  permissão de câmera (`Permissions-Policy`). O servidor aceita só JPEG de até 400 KB e grava na tabela `fotos`
  (fora de `docs`); a ficha do cliente mostra a foto com data e hora. Abre para o administrador e para o operador da
  rota do cliente; é apagada junto com o cliente. A cópia de segurança (JSON) **não** inclui as fotos.
- **Parcelas e lista de contratos (nov/2026):** a tabela de parcelas troca "Encargos" por **Capital** e **Juros** (em cinza, a
  previsão pela proporção do contrato; depois do pagamento, o que foi lançado). Multa e mora aparecem como nota sob o valor.
  Receber **mais** que o devido é aceito: o que passa entra como juros e a parcela fica paga. Contratos tem só as abas
  **Geral** e **Aguardando Pix**; Geral agrupa pelo vencimento da próxima parcela (Atrasados, Vencem hoje, Próximos 7 dias,
  Restante do mês, Mais adiante), com Quitados e Cancelados fechados no fim, e mostra a coluna "Próx. vencimento".
  Para o administrador, uma linha de botões filtra por **rota** (Todas, cada rota, Sem rota), com a contagem de cada uma;
  vale a rota guardada no contrato (a do cliente quando foi lançado) ou, nos antigos, a rota atual do cliente.
- **Contrato do administrador também aguarda o Pix (nov/2026):** "Novo contrato" grava sempre `pendente: true` e
  `lancadoPor`, sem lançar a saída no caixa; a saída entra em "Confirmar Pix", igual ao contrato do operador.
- **Rota do link de pré-cadastro:** o link copiado pelo operador leva `?f=<rota dele>`; o servidor aceita a rota se ela
  estiver em Configurações **ou** for a rota de um usuário ativo (sem diferença de maiúsculas). Rota desconhecida fica vazia.
- **Clientes geral (dez/2026, substitui a consulta de fichas de outras rotas):** `visaoDoOperador` manda ao operador, dos
  clientes aprovados de outras rotas, só `{ nome, cpf, rota, status, resumo: true, situacao }` (`situacaoCliente`: bloqueado,
  sumido, ativo = contrato em aberto inclusive aguardando Pix, inativo). Quando um contrato de outra rota muda, a busca por
  mudanças reenvia o resumo do cliente (sem o contrato). A foto de outra rota dá 404. Na tela, Clientes mostra só a rota do
  operador e o menu ganhou **Clientes geral** (`VIEWS.geral`), com nome, CPF, rota e situação; resumo não abre ficha.
- **CPF único:** gravar cliente novo, ou trocar o CPF de uma ficha, com um CPF que já existe dá 409 com o nome e a rota
  do dono ("Este CPF já está cadastrado: NOME (Rota 2)"). O pré-cadastro público continua entrando, com o aviso na
  observação (agora com a rota). Fichas antigas duplicadas continuam salvando enquanto o CPF não mudar.
- **Remarcar parcela (dez/2026):** botão "Remarcar" na tabela de parcelas e nas abas de Cobranças (no saldo devedor abre
  "Renegociar vencimento"). Muda só o `venc` da parcela e acrescenta `remarcacoes: [{de, para, em, por, motivo}]`.
  O operador pode, desde que a parcela esteja em aberto e a nova remarcação tenha `de` = data antiga e `para` = data
  nova; as remarcações anteriores não podem ser alteradas.
- **Comprovante do Pix e chave Pix (dez/2026):** tabela nova `comprovantes` (criada sozinha ao subir). `POST
  /api/comprovante/:id` recebe o próprio arquivo (JPEG, PNG ou PDF, conferido pelos primeiros bytes, até 3 MB) e grava
  `comprovante: {tipo, tamanho, em, por}` no contrato; `GET` devolve o arquivo (`?baixar=1` para download; o PDF tem
  CSP própria para abrir no visualizador). Vê e anexa quem vê o contrato; trocar, só o administrador (auditado). O campo
  `comprovante` não muda pela API de documentos. Excluir o contrato apaga o comprovante. A cópia de segurança (JSON)
  **não** inclui os comprovantes, como as fotos. Clientes ganham `chavePix` (opcional, também no pré-cadastro público).
- **Resumo do contrato (dez/2026):** "Enviar resumo" monta o texto de `config/geral.msgResumo` (vazio = `MSG_RESUMO` no
  HTML) com a chave `pixEmpresa`. O administrador edita antes de enviar.
- **Chave Pix por rota (dez/2026):** `config/geral.pixRotas` = `{ rota: chave }`; `pixRota(rota)` usa a da rota do contrato
  (`rotaDoc`) e, vazia, a `pixEmpresa`. É o que entra em `{pixempresa}` no resumo.
- **Cobranças por rota, cartões no celular e recuperado dos sumidos (dez/2026):** Cobranças ganhou abas de rota só para o
  administrador (`ui.cobRota`, filtra `abertas()` e `viewLembretes(R)`). No celular (≤760px) cada linha de `.tbl` vira um
  cartão separado, com o primeiro campo numa faixa de título; linhas `.grp` ficam como rótulo. O lucro já somava o
  recuperado inteiro no mês do pagamento (juros em `jurosTot` + `recCap`); só os textos mudaram: "Resultado dos sumidos"
  = recuperado − perdas, no lugar de "Perda líquida" = perdas − capital recuperado.
- **Quitar com desconto nos juros e abas de rota (dez/2026):** no Receber parcela, o administrador tem "Quitar o contrato
  (desconto nos juros)" na última parcela em aberto, com o capital todo pago: o pagamento ganha `desconto` (o que faltou) e
  `descontoPor`, a parcela fica quitada e o caixa recebe só o valor pago. `regras.js` recusa `desconto` vindo do operador e
  desconto em parcela não quitada. "Descontos concedidos" (Rentabilidade) soma o `perdao` dos contratos de saldo e o
  `desconto` dos parcelados. `tabs()` separa o "(n)" do nome (`.tab-n` menor) e, nas abas `*Rota`, põe o nome em negrito.
- **Comprovante junto com a mensagem (dez/2026):** o resumo e o "Enviar ao cliente" terminam com um link público assinado,
  `/comprovante/:id/:vence/:assinatura` (HMAC com `SESSION_SECRET`, 30 dias, 150 pedidos por IP a cada 15 min). Trocar ou apagar o
  comprovante, ou trocar o `SESSION_SECRET`, derruba os links. No celular, `navigator.share` manda o arquivo sem o link; no
  computador a imagem é copiada (PNG) para colar. Anexo sem nenhum toque exigiria a API oficial do WhatsApp.
  O link abre `public/comprovante.html` com **Baixar em PDF** (`?baixar=1`; `pdf.js` põe a foto numa página A4, sem biblioteca;
  formato incomum baixa no original) e o arquivo original em `?ver=1`.
- **Multa por atraso (dez/2026):** receber ou cobrar parcela atrasada abre os campos R$, % e, se a mora do contrato é 0, juros
  por dia (`config/geral.multaFixa` e `mora` são só a sugestão). "Atrelar ao contrato" grava `parcela.multaFixa = {valor (total
  em R$), reais, pct, em, por}` e `parcela.moraDia`, que `encargos` **soma** com a multa em %. Sem atrelar, o valor vai só para
  aquele recebimento ou mensagem. O operador escolhe o valor, mas só acrescenta, em parcela vencida; só o administrador tira.
  Saldo devedor não tem. O pagamento e a transação guardam `multa` (parte dos juros que é multa/atraso), usada no fechamento;
  recebimentos anteriores não têm esse campo e contam como 0.
- **Janelas (dez/2026):** `openModal` não põe o foco em data, lista nem arquivo (no iPhone, a data focada abre o calendário
  grande sozinha). Confirmar Pix fecha tudo e volta para Contratos > Aguardando Pix.
- **Ficha do contrato (dez/2026):** título só com o nome; `blocoAcoes` junta Confirmar Pix (admin), Copiar chave Pix,
  Anexar/Ver/Enviar comprovante e Enviar resumo, sem a faixa amarela; modalidade e "Lançado por" foram para o quadro de
  valores, que abre com o valor emprestado em destaque (`.dest`, também na lista). A aba Aguardando Pix agrupa por rota na
  ordem de Configurações. Confirmar Pix mostra só data, forma e comprovante.
- **CPF repetido no pré-cadastro (dez/2026):** o formulário público aceita (só avisa em `obs`), mas aprovar (status `pre` →
  outro) confere o CPF contra os clientes já aprovados (`clientePorCpf(..., { semPre: true })`) e recusa com 409. A lista de
  Pré-cadastro troca Aprovar por "Abrir cadastro existente".
- **Painel com filtros (dez/2026):** `ui.dRota` (abas de rota, só admin) e `ui.dPer` (período próprio, começa em "tudo";
  `periodo(k)` e `seletorPeriodo(k, tudo)` aceitam a chave do estado). O período só muda Total emprestado e Total recebido.
  No pré-cadastro repetido, `difDup` mostra chave Pix e telefone novos e "Atualizar no cadastro" grava no cliente aprovado.
- **Arquivo morto, aviso de baixa e anotações (dez/2026):** "Sumidos" passou a se chamar **Arquivo morto** na tela (no código
  continuam `perda`, `perdido` e `sumidos`). `paraBaixa(R)` lista ao administrador os contratos atrasados e sem pagamento há
  `config/geral.diasBaixa` dias (padrão 90), no Painel e em Inadimplentes; "Manter na cobrança" grava
  `baixaAviso = { ate, em, por }` e cala o aviso por 30 dias. Nada é baixado sozinho. `arquivoNotas = [{ texto, em, por }]` e
  `arquivoVisto = { em, por }` guardam as anotações e a última olhada (destaque com 15 dias ou mais); o operador só acrescenta.
  Inadimplentes e Arquivo morto têm abas de rota para o administrador (`ui.inadRota`).
- **Sumidos / baixa como perda (dez/2026):** `contrato.perda = { em, motivo, por, capital, txs }` — `capital` é o capital em
  aberto na baixa (`capPerda`: `capAberto` no parcelado; valor − capital pago no saldo devedor) e `txs` os ids das
  transações do contrato que já existiam; o que entrar depois é "recuperado" (`depoisPerda`, `recDe`; a parte de capital,
  `capTx`, reduz a perda). `statusC` devolve `perdido` ("Sumido") enquanto não quita; `abertas()` e `lembretes.js` pulam
  contratos com `perda`, então saem de Inadimplentes, Cobranças, lembretes, Saldo a receber e Taxa de inadimplência.
  `numsRel` traz `baixas/perdas` (pela data da baixa) e `recSum/recuperado/recCap`; o lucro de Resumo, Rentabilidade e
  Comparativo é `lucroDe` = juros − despesas − perdas + capital recuperado. Nada vai para o caixa. "Voltar para
  inadimplentes" grava `perda: null` e `inad`. Só o administrador muda `perda` (`regras.js`). Alerta vermelho de CPF
  (`alertaSumido`) no Pré-cadastro e no Novo contrato.
- **Abrir como app (dez/2026):** `/assets/manifest.webmanifest` (standalone) e ícones `icone-180/192/512.png`; o servidor
  injeta as tags (`APP_HEAD`) em todas as páginas menos `/cadastro`. Cada gaveta/janela aberta empilha um
  `history.pushState`: o voltar do celular fecha a de cima (`popstate` → `closeTop(true)`); fechar pelo botão desfaz o
  estado empilhado (`ignoraVolta`). A sessão continua de 12 h (`DURACAO_SESSAO` em `auth.js`).
- **Datas gravadas em UTC** (`criadoEm`, `fotoEm`, `comprovante.em`): mostre com `diaDe`/`horaDe` (horário de Brasília),
  nunca com `slice(0,10)`, que adianta um dia depois das 21h.
- **Capital pela tabela do contrato (nov/2026):** o capital previsto de cada parcela segue a tabela Price (amortização
  crescente; a última fecha o valor emprestado), "só juros" põe todo o capital na última e juros simples divide igual.
  Na janela Receber, o **capital vem preenchido e fixo**, o juros é digitado e o **valor recebido é a soma** (campo só de
  leitura). Pagamento a menor leva para a próxima parcela também o capital que faltou (`acrescimos[].capital`, validado
  no servidor: ≥ 0 e ≤ valor levado); a parcela paga fica com o valor que foi pago dela (multa e mora que faltaram vão só
  para a próxima). Pagamentos antigos sem divisão lançada usam o capital previsto primeiro e o resto como juros.
- **Simulação antes do contrato (dez/2026):** documento em `contratos` com `simulacao: true` **e** `pendente: true` (por isso já
  fica fora de tudo que ignora pendentes). `controlaSimulacao` (`regras.js`) preenche `aprovadoEm` e `aprovadoPor` no servidor.
  Aprovar = `simulacao: false`, pelo operador da rota ou pelo administrador. O operador edita e exclui só simulações. O link
  público para o cliente aceitar (`/aceite`) existiu por um dia e foi retirado a pedido do cliente. Contratos que já estavam
  aguardando Pix não mudam. Gravação de contrato devolve `dados` (como ficou no servidor), e `web.js` usa essa versão.
- **Mensagens por rota (dez/2026):** em `config/geral`, `textosRotas {rota: {resumo, cobranca}}`, `encargosRotas {rota: {multaFixa,
  multa, mora}}` e `pixRotas`. `modeloRota`, `pixRota`, `encRota`, `multaTxt` e `jurosTxt` ficam no bloco `calculo:inicio`, usado
  também pelos lembretes. `modeloGeral` troca o antigo "multa de R$ 50 + juros diários" pelos códigos {multa} e {juros}.
- **Chave Pix trocada na mensagem (dez/2026):** `conferePix` roda no envio pelo WhatsGW e em `POST /api/mensagem-aberta`
  (copiar, abrir no WhatsApp, compartilhar). Sem a chave da rota no texto: auditoria `pix_diferente_na_mensagem` e, se foi
  operador, `pixDiferente` no contrato, que aparece no Painel do administrador.
- **Parcela nova com o resto (dez/2026):** na última parcela em aberto paga a menor, "Criar nova parcela" grava uma parcela
  `extra: true` no fim (n = última + 1, vencimento um período depois), com `acrescimos[0]` = o que faltou + os juros e
  `capital` = o capital que faltou; a parcela paga leva `repasse.para`. Parcelas extra ficam fora da tabela de amortização
  (`amortBase` conta só as originais). O operador pode criar (`parcelaNovaOk` em `regras.js`); o estorno apaga a extra vazia.
- **Confirmação ao quitar (dez/2026):** `confirmaQuitar` antes de gravar o pagamento que deixa todas as parcelas pagas ou zera
  o saldo devedor. Só na tela.
- **Sino de quitados (dez/2026):** só o administrador. `quitacao(c)` = último pagamento (dia, `criadoEm` da transação e
  `criadoPorNome`). A última olhada de cada administrador fica em `config/sino` (`visto {idUsuario: ISO}`), separada de
  `config/geral` porque salvar Configurações regrava o documento inteiro.
- **Quitar antes e antecipar parcelas (dez/2026):** só o administrador (`formAntecipar`). Cada parcela escolhida recebe um
  pagamento com `antecipado: true`, o capital que falta dela e a parte do juros cobrado (distribuído das primeiras para as
  últimas); o resto vira `desconto`. Pagamento de R$ 0 é aceito só quando tem `desconto > 0` (`invalido` em `regras.js`) e
  não gera lançamento no caixa.
- **Desconto com motivo e limite (dez/2026):** `config/geral.descontoLimite` (% dos juros, padrão 50). Todo desconto grava
  `motivo` e `descontoBase` (o juros cheio daquela operação) no pagamento da parcela ou no movimento do saldo devedor; acima
  do limite só marca no relatório (não bloqueia). Pagamentos antecipados guardam `descontoBase` mesmo sem desconto, para a
  porcentagem do relatório sair sobre a operação inteira.
- **Relatórios novos (dez/2026):** Fechamento do dia (`ui.relDia`, por forma e rota), Fluxo de caixa previsto (`abertas()`
  nas próximas 8 semanas) e Descontos. `SEM_PER` lista os relatórios que não usam o período.
- **Cobrança (dez/2026):** coleção nova `contatos` (histórico do cliente): `{clienteId, contratoId?, quando, tipo
  (lembrete|cobranca|resumo|comprovante|contato), canal, resultado?, promessa?, valorPrometido?, obs?, por}`. O servidor grava
  sozinho os envios pela rota (`/api/whats/enviar` com tipo) e os lembretes automáticos que deram certo; a tela grava o que
  foi aberto no WhatsApp e os contatos à mão. O operador cria e não altera. Promessa em pé (`promessa >= hoje`) faz o lembrete
  automático do contrato pular. Régua: `textosRotas[rota].lembrete` e `config/geral.msgLembrete`; sem eles, o lembrete
  usa a cobrança. Lembrete = vencimento hoje ou no futuro; cobrança = já vencido.
- **Pix enviados (dez/2026):** aba em Contratos que lista as saídas "Empréstimo concedido" do caixa (criadas ao confirmar o
  Pix), por data do Pix e hora da confirmação (`confirmadoEm`), da mais recente para a mais antiga; mostra até 200.
