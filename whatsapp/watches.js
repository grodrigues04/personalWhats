// Decides which received WhatsApp message is a command for a chat watch (see the interface:
// watch_chat / read_new_messages).
//
// Privacy rule, same as replies.js: only the watched chat is looked at, and only messages that
// start with "/" (and, when the watch names a command, only that command). Every other message is
// discarded unread: nothing is stored or logged about it.
//
// Edits only count for watches with include_edits: the new text is stored as a new command with
// `edited_message_id` (the id of the original message), when it is still a command of the watch.
const { chatJidsOf, readReply } = require('./replies')

const COMMAND_PREFIX = '/'

// `command`: null for every command, or "/prompt" for only that one (case-insensitive, first word)
function matchesCommand(text, command) {
  const trimmedText = (text || '').trim()
  if (!trimmedText.startsWith(COMMAND_PREFIX)) {
    return false
  }
  if (!command) {
    return true
  }
  const [firstWord] = trimmedText.split(/\s+/, 1)
  return firstWord.toLowerCase() === command
}

function isGroupChat(chatJids) {
  return chatJids.some((jid) => jid.endsWith('@g.us'))
}

// `watches`: Map of watch id -> {chatJids: Set, command, createdAt: Date, until: Date | null,
// includeEdits: bool}.
// `ownMessageIds`: ids of the messages this session sent, which are never commands.
// Returns [{watchId, incoming}], empty when the message is not a command of any watch.
function matchCommands(watches, webMessage, ownMessageIds, now = new Date()) {
  const messageKey = webMessage.key || {}
  const chatJids = chatJidsOf(messageKey)
  const candidates = [...watches.entries()].filter(([, watch]) =>
    (!watch.until || now <= watch.until) && chatJids.some((jid) => watch.chatJids.has(jid)))
  if (!candidates.length || ownMessageIds.has(messageKey.id)) {
    return []
  }
  // In a private chat only the contact (PRIVATE_COMMANDS_NUMBER) sends commands: what is typed on
  // the phone of the personalWhats account is discarded
  if (messageKey.fromMe && !isGroupChat(chatJids)) {
    return []
  }
  const content = readReply(webMessage)
  if (!content?.text || !content.text.trim().startsWith(COMMAND_PREFIX)) {
    return []
  }
  // WhatsApp timestamps are in seconds: compare with the second the watch started
  const messageTimeMs = Number(webMessage.messageTimestamp || 0) * 1000
  const text = content.text.trim()
  return candidates
    .filter(([, watch]) => messageTimeMs >= Math.floor(watch.createdAt.getTime() / 1000) * 1000
      && (!watch.until || messageTimeMs <= watch.until.getTime())
      && matchesCommand(text, watch.command))
    .map(([watchId]) => ({ watchId, incoming: buildIncoming(webMessage, text) }))
}

// `messageUpdate`: an item of the Baileys event "messages.update". An edit comes as
// {key: key of the original message, update: {message: {editedMessage: {message}},
// messageTimestamp: second of the edit}}. Returns [{watchId, incoming}] like matchCommands, only
// for watches with includeEdits; anything else (status, reactions, deletions) gives [].
function matchEdits(watches, messageUpdate, ownMessageIds, now = new Date()) {
  const updatedMessage = messageUpdate?.update?.message
  if (!updatedMessage?.editedMessage || !messageUpdate.key?.id) {
    return []
  }
  const editWatches = new Map([...watches].filter(([, watch]) => watch.includeEdits))
  const webMessage = {
    key: messageUpdate.key,
    message: updatedMessage,
    messageTimestamp: messageUpdate.update.messageTimestamp,
  }
  return matchCommands(editWatches, webMessage, ownMessageIds, now)
    .map(({ watchId, incoming }) => ({
      watchId,
      incoming: { ...incoming, edited_message_id: messageUpdate.key.id },
    }))
}

// Unique per watch in "incoming": the same edit can arrive twice, two edits of one message cannot
function buildEditMessageId(messageUpdate) {
  return `edit:${messageUpdate.key.id}:${Number(messageUpdate.update.messageTimestamp || 0)}`
}

// A contact chat can arrive by LID; the interface only accepts the phone number as recipient, so
// replies and reactions to the command go to remoteJidAlt when there is one
function findQuoteChatJid(messageKey) {
  if (messageKey.remoteJid?.endsWith('@lid') && messageKey.remoteJidAlt) {
    return messageKey.remoteJidAlt
  }
  return messageKey.remoteJid
}

function buildIncoming(webMessage, text) {
  const messageKey = webMessage.key
  const senderJid = messageKey.participant || messageKey.participantAlt || messageKey.remoteJid
  return {
    text,
    sender_name: webMessage.pushName || null,
    sender_jid: senderJid || null,
    from_me: Boolean(messageKey.fromMe),
    quote: {
      chat_jid: findQuoteChatJid(messageKey),
      message_id: messageKey.id,
      participant: messageKey.participant || null,
      from_me: Boolean(messageKey.fromMe),
      text,
    },
  }
}

module.exports = { COMMAND_PREFIX, matchesCommand, matchCommands, matchEdits, buildEditMessageId }
