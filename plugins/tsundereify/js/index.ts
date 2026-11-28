
import { instead } from '@valenced/patcher'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import {
  onAnyFluxEventDispatched,
  Stores,
} from '@valenced/discord/flux'
import { Design } from '@valenced/discord/design'
import React from 'react'

type Mood =
  | 'greeting'
  | 'affection'
  | 'praised'
  | 'gratitude'
  | 'apology'
  | 'support'
  | 'teased'
  | 'irritated'
  | 'question'
  | 'ordinary'

interface Settings {
  apiKey: string
  model: string
}

type Memory = {
  mood: Mood
  text: string
  at: number
}

class TokenIntegrityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TokenIntegrityError'
  }
}

const DEFAULT_MODEL = 'gemini-3.5-flash-lite'
const MEMORY_TIME = 5 * 60 * 1000
const MAX_HISTORY = 10
const SUB_COMMAND = 1

let enabled = true
let selfId = ''

const memories = new Map<string, Memory>()
const recentReplies: string[] = []
const recentFallbacks: string[] = []

// These parts of a message must never be rewritten.
const PROTECTED =
  /```[\s\S]*?```|`[^`\n]*`|\[[^\]]+\]\(https?:\/\/[^)]+\)|https?:\/\/[^\s<]+|<a?:[A-Za-z0-9_]+:\d+>|<@!?\d+>|<@&\d+>|<#\d+>/g

// -----------------------------------------------------------------------------
// GENERAL HELPERS
// -----------------------------------------------------------------------------

function choose<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)]
}

function chooseFresh(
  items: string[],
  recent: string[],
  limit = 8
): string {
  const fresh = items.filter(item => !recent.includes(item))
  return choose(fresh.length ? fresh : items)
}

function rememberChoice(
  value: string,
  history: string[],
  limit = 12
) {
  history.push(value)

  while (history.length > limit) {
    history.shift()
  }
}

function cleanForAnalysis(text: string): string {
  return text
    .replace(PROTECTED, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function hasMeaningfulWords(text: string): boolean {
  const visible = cleanForAnalysis(text)

  // Avoid adding personality to code, links, emoji-only messages,
  // or messages that contain no actual words.
  return /[\p{L}\p{N}]{2,}/u.test(visible)
}

function isOnlyProtectedContent(text: string): boolean {
  const visible = cleanForAnalysis(text)
  return !/[\p{L}\p{N}]{2,}/u.test(visible)
}

// -----------------------------------------------------------------------------
// CONVERSATION MOOD DETECTION
// -----------------------------------------------------------------------------

function classify(text: string): Mood {
  const s = cleanForAnalysis(text).toLowerCase()

  if (!s) return 'ordinary'

  if (
    /\b(sorry|my bad|forgive me|i apologize|i didn't mean|i did not mean|that was my fault|i messed up)\b/.test(s)
  ) {
    return 'apology'
  }

  if (
    /\b(i love you|love you|miss you|missed you|care about you|adore you|i need you|you mean a lot)\b/.test(s) ||
    /[❤️💕💗💖😘🥰😍]/u.test(s)
  ) {
    return 'affection'
  }

  if (
    /\b(thank you|thanks|thank u|thx|appreciate it|much appreciated|you're the best|you are the best)\b/.test(s)
  ) {
    return 'gratitude'
  }

  if (
    /\b(cute|beautiful|pretty|handsome|adorable|amazing|proud of you|sweet|gorgeous|wonderful|brilliant|talented|you look good)\b/.test(s)
  ) {
    return 'praised'
  }

  if (
    /\b(hello|hey|hi there|good morning|good afternoon|good evening|good night|hiii|heyyy|yo)\b/.test(s)
  ) {
    return 'greeting'
  }

  if (
    /\b(sad|lonely|depressed|upset|anxious|scared|worried|exhausted|overwhelmed|having a hard time|rough day|bad day|i feel awful|i feel terrible|i'm struggling)\b/.test(s)
  ) {
    return 'support'
  }

  if (
    /\b(annoying|dummy|baka|idiot|loser|stupid|shut up|nerd|dork|fool)\b/.test(s)
  ) {
    return 'teased'
  }

  if (
    /\b(leave me alone|stop it|whatever|hate you|don't care|do not care|back off|seriously stop)\b/.test(s)
  ) {
    return 'irritated'
  }

  if (
    s.includes('?') ||
    /^(who|what|when|where|why|how|can|could|would|will|is|are|do|does|did|should)\b/.test(s)
  ) {
    return 'question'
  }

  return 'ordinary'
}

// -----------------------------------------------------------------------------
// OFFLINE TSUNDERE PERSONALITY
// -----------------------------------------------------------------------------
//
// The fallback deliberately does not rewrite the user's words.
// It adds a short character reaction around the original message.
// This keeps links, mentions, names, code, punctuation, and wording intact.
//

const FALLBACK: Record<Mood, string[]> = {
  greeting: [
    'O-oh. You’re here.',
    'Well, look who decided to show up.',
    'H-hello. Not that I was waiting or anything.',
    'Oh, hi. I was just doing my own thing.',
    'You could at least give me a warning before appearing like that.',
    'It’s you. I mean… obviously it’s you.',
    'Hmph. Took you long enough.',
    'I was perfectly occupied, you know. But hello.',
    'Oh! Not that I’m particularly excited to see you.',
    'There you are. I was wondering when you’d turn up.',
    'Ahem. Hello. Don’t make this awkward.',
    'Well, this is a pleasant surprise. Don’t let it go to your head.',
  ],

  affection: [
    'W-well, you can’t just say things like that so casually.',
    'You really do make it difficult to act indifferent.',
    'I might be a little happy to hear that. A little.',
    'Don’t make me get all embarrassed. It’s your fault.',
    'I… appreciate you too, okay? There. I said it.',
    'You have absolutely no idea what that does to me.',
    'Hmph. You’re lucky I happen to like you.',
    'I was trying to keep my composure, you know.',
    'You’re making my heart do something terribly inconvenient.',
    'I’m not blushing. It’s warm in here.',
    'Honestly, how am I supposed to respond to something that sweet?',
    'You can’t just catch me off guard like that.',
    'I’m glad you told me. Not that I was waiting to hear it.',
    'Fine. You’re important to me too. Don’t make me repeat it.',
    'You’re surprisingly good at making me smile. It’s annoying.',
    'I’ll treasure that. Quietly. Where you can’t tease me about it.',
  ],

  praised: [
    'W-well, I suppose you have decent taste.',
    'You can’t just compliment me out of nowhere!',
    'I wasn’t expecting that. Th-thank you.',
    'Not that I’m flattered or anything… but thank you.',
    'Hmph. Keep talking like that and I might start believing you.',
    'You really know how to catch someone off guard.',
    'I’ll accept that compliment. Just this once.',
    'Stop making me smile at my screen. It’s embarrassing.',
    'You’re being awfully sweet today. What’s the occasion?',
    'I worked hard for that, so… I’m glad you noticed.',
    'Don’t think a compliment is going to make me go easy on you.',
    'That was… actually rather nice to hear.',
    'I’m choosing to believe you mean that. So don’t take it back.',
    'You’re making it very difficult to play the unimpressed role.',
    'Ahem. Compliment received. I’ll be keeping it.',
    'You have no idea how much I needed to hear that.',
  ],

  gratitude: [
    'I-it’s nothing. Really. You don’t have to make a big deal of it.',
    'You’re welcome. Obviously I was going to help.',
    'Hmph. Just don’t get used to me being this nice.',
    'You don’t need to thank me that much. I’m glad I could help.',
    'Well… I’m happy it worked out. There, happy?',
    'You’re welcome. And don’t forget it was my brilliant idea.',
    'I only did what anyone would have done. Probably.',
    'You’re making me feel all appreciated. How inconvenient.',
    'Of course I helped. What kind of person would I be otherwise?',
    'Fine, fine. You’re welcome. Now stop being so sincere.',
    'I’m glad I could do something useful for you.',
    'You really don’t have to thank me, but… I liked hearing it.',
    'Hmph. Seeing you happy is reward enough. I suppose.',
    'Anytime. Not that I’m offering unlimited favors or anything.',
  ],

  apology: [
    '…Alright. Thank you for saying that.',
    'I was a little upset, but I don’t want us arguing.',
    'Fine. I forgive you. Just try to be more careful next time.',
    'It’s okay. I appreciate you being honest with me.',
    'You don’t have to keep beating yourself up. I heard you.',
    'I’m still sorting out how I feel, but I appreciate the apology.',
    'Hmph. I can’t stay mad when you’re being sincere like that.',
    'We’re okay. Just… don’t make a habit of it.',
    'I appreciate you owning up to it. That matters.',
    'Alright. Let’s put it behind us, okay?',
    'I was hurt, but I’d rather talk things through than stay angry.',
    'You apologized. I believe you. Now let’s move forward.',
    'Don’t look so worried. I’m not going anywhere over one mistake.',
    'I’m not saying it didn’t bother me. I’m saying we can work through it.',
  ],

  support: [
    'Hey… you don’t have to pretend you’re fine with me.',
    'I’m listening. And I’m not going to make fun of you for this.',
    'You don’t have to handle everything by yourself, you know.',
    'I wish I could make things a little easier for you.',
    'Take your time. I’m not going to rush you.',
    'That sounds genuinely difficult. I’m sorry you’re dealing with it.',
    'You’re allowed to have a rough day. It doesn’t make you weak.',
    'I know I tease you, but I do want you to be okay.',
    'One step at a time, alright? You don’t need to solve everything tonight.',
    'You can talk to me. I’ll try not to interrupt. No promises.',
    'I’m proud of you for getting through today, even if it didn’t feel like much.',
    'Please be a little kinder to yourself. You deserve that much.',
    'I might not have the perfect answer, but I can listen.',
    'You matter, okay? Don’t let one awful day convince you otherwise.',
    'You don’t have to earn the right to rest. Go easy on yourself.',
    'I’m rooting for you. Quietly. Very quietly.',
  ],

  teased: [
    'You really do enjoy testing my patience, don’t you?',
    'Honestly, you’re impossible. Absolutely impossible.',
    'Don’t get too pleased with yourself.',
    'You say that like you’re particularly clever.',
    'Hmph. Look at you, acting all smug.',
    'You’re lucky you’re amusing. Occasionally.',
    'I should be annoyed. Somehow, I’m not surprised anymore.',
    'You really woke up and chose to be a nuisance today.',
    'Oh, very funny. I’m sure you’re proud of that one.',
    'You’re such a dork. It’s almost impressive.',
    'I refuse to encourage this behavior. …Much.',
    'You’re having far too much fun with this.',
    'I’d argue with you, but I suspect that’s exactly what you want.',
    'Don’t mistake my patience for approval.',
    'You’re a handful. A particularly troublesome handful.',
    'I can’t believe I’m entertaining this conversation. And yet, here we are.',
  ],

  irritated: [
    'Ugh. You are seriously testing my patience right now.',
    'Could you please think before saying things like that?',
    'I’m annoyed, not unreasonable. There’s a difference.',
    'Give me a moment. I’d rather not say something I regret.',
    'Hmph. I’m going to need you to explain yourself.',
    'I’m trying very hard to be patient with you.',
    'That was not quite the response I was hoping for.',
    'I’m not angry just for the sake of it. Listen to me.',
    'You’re making this considerably more difficult than it needs to be.',
    'I need a second to collect my thoughts.',
    'Don’t push your luck. I’m being serious.',
    'I’d appreciate it if you took me seriously for a moment.',
    'I’m not going to pretend that didn’t bother me.',
    'Let’s slow down before this turns into an argument.',
  ],

  question: [
    'Hmph. Asking me questions now? Fine, I’m listening.',
    'That’s actually a fair question. Don’t look so surprised.',
    'You really do keep me on my toes with these questions.',
    'Let me think about that before you accuse me of guessing.',
    'Well, now you’ve got my attention.',
    'I’ll answer. Just don’t expect me to make it easy.',
    'You’re curious today, aren’t you?',
    'That’s worth thinking about. Give me a moment.',
    'I suppose I can entertain that question.',
    'You know, you could just ask me normally. …Not that I mind.',
    'Interesting question. I wasn’t expecting that one.',
    'I’ll give you an honest answer. Try not to look so shocked.',
  ],

  ordinary: [
    'Well, I suppose that makes sense.',
    'I’m listening, so go on.',
    'You certainly know how to keep a conversation interesting.',
    'Not bad. I’ll give you that.',
    'Hmph. I suppose I can agree with that.',
    'You have a point. Don’t look so surprised.',
    'I was going to say the same thing. Probably.',
    'Well, that’s certainly one way of looking at it.',
    'You’re surprisingly interesting to talk to. Sometimes.',
    'I suppose I don’t mind hearing more.',
    'Oh? Go on, I’m curious.',
    'I’ll admit, that caught my attention.',
    'You make a compelling argument. Annoyingly compelling.',
    'I’m not disagreeing. I’m just considering my options.',
    'That’s fair enough. I can work with that.',
    'Hmph. You might actually be onto something.',
    'I’ll give you the benefit of the doubt this time.',
    'You know, talking to you is rarely boring.',
  ],
}

// Optional endings make longer messages feel less like a repeated prefix.
const FALLBACK_ENDINGS: Partial<Record<Mood, string[]>> = {
  greeting: [
    '…So, what are you up to?',
    'Anyway, what’s going on?',
    'Not that I’m asking because I’m curious. Go on.',
  ],
  affection: [
    '…And don’t you dare tease me about saying that.',
    'Just thought you should know.',
    'There. That’s all you’re getting out of me for now.',
  ],
  praised: [
    'I’ll pretend that didn’t make my day.',
    '…You can say it again, though. If you want.',
    'Don’t expect me to get used to it.',
  ],
  gratitude: [
    'Now, what were we talking about?',
    'Just don’t make me say it twice.',
    'And that’s the end of my very generous service.',
  ],
  apology: [
    'Let’s be alright, okay?',
    'We can figure it out together.',
    'Just be honest with me next time.',
  ],
  support: [
    'I’m here to listen, alright?',
    'And please remember to take care of yourself.',
    'You don’t have to face it all at once.',
  ],
  teased: [
    '…Not that I’m having fun or anything.',
    'Try not to let that go to your head.',
    'You’re still on thin ice, you know.',
  ],
  irritated: [
    'I’d rather we sort this out calmly.',
    'Please don’t make me repeat myself.',
    'I’m giving you the chance to explain.',
  ],
  question: [
    'So? What do you think?',
    'And don’t just say “I don’t know.”',
    'I’m waiting for your answer, obviously.',
  ],
  ordinary: [
    'Anyway, don’t let that distract you.',
    'Not that I’m particularly invested. Obviously.',
    '…I suppose that’s enough from me.',
  ],
}

function fallbackRewrite(
  text: string,
  channelId: string
): string {
  // Never add personality to code-only, link-only, or empty messages.
  if (!hasMeaningfulWords(text) || isOnlyProtectedContent(text)) {
    return text
  }

  const mood = classify(text)
  const memory = getMemory(channelId)

  // A recent affectionate or supportive exchange can gently influence
  // an otherwise ordinary response without forcing romance.
  let effectiveMood = mood

  if (mood === 'ordinary' && memory) {
    if (
      memory.mood === 'affection' ||
      memory.mood === 'support' ||
      memory.mood === 'praised'
    ) {
      effectiveMood = memory.mood
    }
  }

  const line = chooseFresh(
    FALLBACK[effectiveMood],
    recentFallbacks
  )

  rememberChoice(line, recentFallbacks)

  const endings = FALLBACK_ENDINGS[effectiveMood]
  const useEnding = Boolean(
    endings &&
    text.length > 85 &&
    Math.random() < 0.22
  )

  const ending = useEnding && endings
    ? choose(endings)
    : ''

  // Keep the original message byte-for-byte intact.
  // Only add a separate character reaction around it.
  const prefix = `${line}\n`
  const suffix = ending ? `\n${ending}` : ''

  return `${prefix}${text}${suffix}`
}

// -----------------------------------------------------------------------------
// CONVERSATION MEMORY
// -----------------------------------------------------------------------------

function getMessage(payload: unknown): Record<string, any> | undefined {
  if (!payload || typeof payload !== 'object') return

  const outer = payload as Record<string, any>

  if (outer.message && typeof outer.message === 'object') {
    return outer.message
  }

  return outer
}

function rememberMessage(payload: unknown) {
  const outer = payload as Record<string, any> | undefined

  if (!outer || outer.type !== 'MESSAGE_CREATE') return

  const message = getMessage(outer)
  if (!message) return

  const content = message.content
  const channelId =
    message.channel_id ??
    message.channelId ??
    outer.channelId

  const authorId =
    message.author?.id ??
    message.author_id ??
    message.authorId

  if (
    typeof content !== 'string' ||
    !content.trim() ||
    !channelId ||
    !authorId ||
    String(authorId) === selfId
  ) return

  if (/^\/tsun(?:dere)?$/i.test(content.trim())) return

  memories.set(String(channelId), {
    mood: classify(content),
    text: cleanForAnalysis(content).slice(0, 450),
    at: Date.now(),
  })

  for (const [id, memory] of memories) {
    if (Date.now() - memory.at > MEMORY_TIME) {
      memories.delete(id)
    }
  }
}

function getMemory(channelId: string): Memory | undefined {
  const memory = memories.get(channelId)

  if (!memory) return undefined

  if (Date.now() - memory.at > MEMORY_TIME) {
    memories.delete(channelId)
    return undefined
  }

  return memory
}

// -----------------------------------------------------------------------------
// PROTECTED TOKEN HANDLING
// -----------------------------------------------------------------------------

function protectTokens(text: string) {
  if (/⟪KEEP_\d+⟫/.test(text)) {
    throw new TokenIntegrityError(
      'Original message already contains a reserved protection marker.'
    )
  }

  const tokens: string[] = []

  const protectedText = text.replace(PROTECTED, token => {
    const marker = `⟪KEEP_${tokens.length}⟫`
    tokens.push(token)
    return marker
  })

  return { protectedText, tokens }
}

function restoreTokens(
  generated: string,
  tokens: string[]
): string {
  let result = generated.trim()

  // Every expected marker must appear exactly once.
  for (let i = 0; i < tokens.length; i++) {
    const marker = `⟪KEEP_${i}⟫`
    const count = result.split(marker).length - 1

    if (count !== 1) {
      throw new TokenIntegrityError(
        `Protected marker ${i} was missing or duplicated.`
      )
    }

    result = result.replace(marker, tokens[i])
  }

  // Reject invented markers, partial markers, or damaged placeholders.
  if (
    /⟪KEEP_\d+⟫/.test(result) ||
    /KEEP_\d*/.test(result) ||
    /⟪|⟫/.test(result)
  ) {
    throw new TokenIntegrityError(
      'Gemini returned an altered or unexpected protection marker.'
    )
  }

  return result
}

// -----------------------------------------------------------------------------
// GEMINI REQUEST
// -----------------------------------------------------------------------------

function buildPrompt(
  protectedText: string,
  channelId: string
): string {
  const memory = getMemory(channelId)
  const mood = classify(protectedText)

  const context = memory
    ? [
        `Recent message from the other person: ${memory.text}`,
        `Their recent conversational mood: ${memory.mood}.`,
        `Current message mood estimate: ${mood}.`,
        'Use this context subtly. Do not invent relationship details.',
      ].join('\n')
    : 'There is no recent conversation contex
