# personalWhats

Envia mensagens de WhatsApp para as minhas automações pessoais. Não conhece nenhum projeto: cada
projeto enfileira a mensagem (texto, destinatário, anexos) no MongoDB usando a
[interface-personal-whats](https://github.com/grodrigues04/interface-personal-whats), e o
personalWhats só valida e envia.

```
projeto ──interface──▶ MongoDB: received
                           │
        validator ─────────┤── senha errada / dados inválidos ──▶ rejected
                           ▼
                       validated
                           │
        whatsapp ──────────┴──▶ sending ──▶ sent
                                   └──────▶ validated de novo (erro temporário, até 5 tentativas)
                                   └──────▶ failed
```

| Container                   | O que faz                                                                 |
|-----------------------------|---------------------------------------------------------------------------|
| `personal-whats-validator`  | Python. Descriptografa e valida cada mensagem `received` com a interface. Cria a verificação da senha (`settings.key_check`) e os índices, inclusive o TTL que apaga mensagens 30 dias após o status final. |
| `personal-whats-whatsapp`   | Node (Baileys). Mantém a sessão do WhatsApp, envia só mensagens `validated`, guarda a resposta das mensagens com `expect_unique_reply` e os comandos dos chats com escuta ativa. |

Nenhum dos dois expõe porta, exceto a página do QR code em `http://localhost:3010`.

## Configuração

```bash
cp .env.example .env   # MONGO_URI, ENCRYPTION_PASSWORD, DEFAULT_RECIPIENT, PRIVATE_COMMANDS_NUMBER
docker compose up -d --build
docker compose logs -f
```

- `ENCRYPTION_PASSWORD` é a mesma em todos os projetos que enviam mensagens e é a senha do botão
  "Descriptografar" do frontend. Se mudar, apague `personal_whats.settings` `key_check` antes de
  subir de novo: mensagens criptografadas com a senha antiga serão rejeitadas.
- `DEFAULT_RECIPIENT`: número (DDI + DDD + número) ou JID de grupo (`...@g.us`) usado quando a
  mensagem não tem destinatário.
- `PRIVATE_COMMANDS_NUMBER`: único número cuja conversa privada pode ser escutada por comandos
  (o número pessoal do Gustavo). Vazio: nenhuma conversa privada é escutada.
- Primeira conexão: abra `http://localhost:3010` e escaneie o QR code em *Aparelhos conectados*.
  A sessão fica em `whatsapp-auth/` (nunca commitar).
- Nova versão da interface: `docker compose build --no-cache validator && docker compose up -d`.

## Mensagens enviadas

- Só texto: uma mensagem de texto.
- Com anexos: o texto vira a legenda do primeiro anexo; se ele já tiver legenda, o texto vai antes
  numa mensagem separada. `image/*` e `video/*` vão como mídia, o resto como documento.
- Erros permanentes (número sem WhatsApp, sem destinatário) viram `failed` na hora; os demais são
  tentados de novo a cada 60s, até 5 vezes.
- Com `quoted` no payload, a primeira mensagem enviada responde ("Responder") à mensagem citada.
- Com `reaction`, só a reação (emoji) à mensagem citada é enviada.

## Respostas

Só para mensagens enviadas com `expect_unique_reply` (`replies.js`):

- O container escuta apenas o chat para onde a mensagem foi (pelo JID e, em contatos, também pelo
  LID), por 10 minutos após o envio. Mensagens de outros chats são descartadas antes de o conteúdo
  ser lido; nada é guardado nem logado sobre elas.
- A primeira mensagem escrita ali depois do envio é gravada, criptografada, em `reply`. Reações,
  edições e mensagens enviadas pela própria sessão não contam (`emitOwnEvents: false`).
- Depois de gravada, a resposta ganha a reação ✅ (`REPLY_REACTION`). Se a reação falhar, só é
  logada: a resposta já está guardada.
- Várias mensagens esperando resposta no mesmo chat ao mesmo tempo: se a resposta citar uma delas
  (`contextInfo.stanzaId` igual ao id de uma mensagem enviada), vai para a citada; sem citação,
  vai para a última enviada. Cada resposta conta para uma mensagem só:

  ```
  13:37  envia (A) "(RESPOSTA ÚNICA) ..."   → espera até 13:47
  13:38  envia (B) "(RESPOSTA ÚNICA) ..."   → espera até 13:48
  13:39  chega "sim", sem citar nada        → resposta de (B); (A) segue esperando
  13:40  chega "não", citando (A)           → resposta de (A)
  ```
- O chat esperado fica criptografado em `reply_chat`: ao reiniciar dentro dos 10 minutos, a espera
  continua. Respostas recebidas enquanto o container estava desconectado também contam.

## Escutas de comandos

Para projetos que recebem comandos pelo WhatsApp (interface `watch_chat`, `watches.js`; hoje o
`prompt_automator`):

- A cada 5 segundos o container lê as escutas ativas da coleção `watches` (sem `stopped_at` e com
  `until` no futuro ou vazio) e descriptografa o chat de cada uma. Sem chat, usa o
  `DEFAULT_RECIPIENT`.
- Num chat com escuta, só mensagens que começam com `/` são olhadas, e com `command` só esse
  comando. Elas são gravadas, criptografadas, em `incoming` (uma vez por mensagem e escuta,
  TTL de 30 dias). Todo o resto é descartado sem ser lido nem logado.
- Mensagens enviadas pelo próprio personalWhats nunca são comandos.
- **Conversa privada:** só a do `PRIVATE_COMMANDS_NUMBER` (o número pessoal do Gustavo) pode ser
  escutada; uma escuta de qualquer outro contato não é ativada. Outras pessoas podem mandar
  mensagem para o número do personalWhats, mas nada da conversa delas é lido, nem comandos. Ali,
  o que for digitado no celular do chip do personalWhats (`from_me`) também não conta.
- **Grupos:** contam os comandos de qualquer participante, inclusive os digitados no celular do
  chip (`from_me`). O número do personalWhats precisa estar no grupo.
- Um comando gravado por uma escuta não é usado como resposta de `expect_unique_reply`.
- Edições (evento `messages.update` do Baileys) só valem para escutas com `include_edits`: se o
  texto novo ainda é comando da escuta, ele é gravado como uma mensagem nova em `incoming`, com
  `edited_message_id` (id da mensagem original) e `whatsapp_message_id` =
  `edit:<id original>:<segundo da edição>`. Nas outras escutas, edições são descartadas.

## Desenvolvimento

```bash
cd validator && uv sync && uv run pytest     # usa ../../interface-personal-whats local
cd whatsapp && npm install && npm test       # inclui os vetores de criptografia da interface
```

`whatsapp/test/vectors/v1.json` é uma cópia de `interface-personal-whats/tests/vectors/v1.json`:
atualize junto quando a criptografia mudar.
