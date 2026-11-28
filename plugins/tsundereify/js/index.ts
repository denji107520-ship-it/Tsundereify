
import { instead } from '@valenced/patcher'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import {
  onAnyFluxEventDispatched,
  Stores,
} from '@valenced/discord/flux'

type Mood =
  | 'teased'
  | 'praised'
  | 'affection'
  | 'apology'
  | 'irritated'
  | 'ordinary'

type Memory = {
  mood: Mood
  text: string
  at: number
  authorId: string
}

let enabled = true
let selfId = ''

const memories = new Map<string, Memory>()
const phraseHistory: string[] = []

const MEMORY_TIME = 5 * 60 * 1000
const MAX_HISTORY = 35

const PROTECTED =
  /```[\s\S]*?```|`[^`\n]*`|\[[^\]]+\]\(https?:\/\/[^)]+\)|https?:\/\/[^\s<]+|<a?:[A-Za-z0-9_]+:\d+>|<@!?\d+>|<@&\d+>|<#\d+>/g

const PERSONALITY: Record<Mood, string[]> = {
  teased: [
    'Oh, you think you’re hilarious, don’t you?',
    'You really have a talent for getting on my nerves.',
    'Keep that attitude up. See if I care.',
    'You’re lucky I find arguing with you entertaining.',
    'I was perfectly peaceful before you showed up.',
    'You always have something to say, huh?',
    'Honestly, you’re impossible.',
    'I’m not giving you the satisfaction of a reaction.',
    'You enjoy pushing your luck a little too much.',
    'There you go again, trying to get under my skin.'
  ],

  praised: [
    'W-well, I suppose you have good taste.',
    'You could at least warn me before saying things like that.',
    'I wasn’t expecting you to say something so nice.',
    '...That was actually rather sweet.',
    'You’re making it difficult to act unimpressed.',
    'I heard you. I’m just choosing not to react.',
    'Don’t look so happy with yourself. I’m only a little flattered.',
    'You really mean that? ...I mean, obviously you do.',
    'I’m not blushing. Stop looking.',
    'That compliment is going to stay in my head all day, isn’t it?'
  ],

  affection: [
    'You can’t just say things like that and expect me to be normal.',
    '...I might have missed you. A little.',
    'You make it really difficult to keep my guard up.',
    'I don’t mind having you around. There, happy?',
    'You’re becoming rather important to me. Don’t make me regret admitting that.',
    'I was hoping you’d show up, actually.',
    'You always know how to catch me off guard.',
    'I like talking to you. Not that this is news.',
    '...Stay a little longer, would you?',
    'You’re lucky I have a soft spot for you.'
  ],

  apology: [
    '...Alright. I appreciate you saying that.',
    'I was upset, but I don’t want us to keep arguing.',
    'You don’t need to make a huge speech. Just be honest with me.',
    'Fine. We’re okay. Just don’t do it again.',
    'I can forgive you, you know.',
    '...Thank you for actually listening.',
    'I’m still a little annoyed, but I’m not holding it against you.',
    'Come on. Let’s move on, alright?'
  ],

  irritated: [
    'Could you please be serious for two seconds?',
    'You are genuinely testing my patience.',
    'I’m trying very hard not to argue with you right now.',
    'That was not what I meant, and you know it.',
    'Ugh. Why are you like this?',
    'I need a moment before I say something unnecessarily mean.',
    'You’re being ridiculous. Just so we’re clear.',
    'I’m annoyed, not heartless. There’s a difference.'
  ],

  ordinary: [
    'Anyway, what were you saying?',
    'I suppose I can entertain this conversation.',
    'You really do keep me occupied.',
    'I was going to disagree, but you make a surprisingly good point.',
    'Not bad. I’ll give you that.',
    'I’m listening. Go on.',
    'You always manage to make things interesting.',
    'I have a feeling you’re going to be trouble.',
    'Well, that’s one way to look at it.',
    'I suppose you have my attention.'
  ]
}

const OPENERS = [
  'Look, ',
  'Honestly, ',
  'I mean, ',
  'Well, ',
  'For the record, ',
  'You know what? ',
  'Okay, listen. ',
  'Not that it matters, but ',
  'I suppose ',
  'Tch, '
]

const FLUSTERED = [
  'W-wait, ',
  'H-hey, ',
  'I-I mean, ',
  'D-don’t say it like that. ',
  'You can’t just— ',
  'S-seriously, ',
  'Ugh, give me a second. '
]

const ENDINGS = [
  '...not that I was worried.',
  '...so don’t get the wrong idea.',
  '...there, I said it.',
  '...anyway, moving on.',
  '...you’re impossible.',
  '...don’t make me repeat myself.',
  '...hmph.',
  '...if you must know.'
]

function choose(pool: string[]): string {
  const available = pool.filter(
    phrase => !phraseHistory.includes(phrase)
  )

  const source = available.length ? available : pool
  const result = source[
    Math.floor(Math.random() * source.length)
  ]

  phraseHistory.push(result)

  if (phraseHistory.length > MAX_HISTORY) {
    phraseHistory.shift()
  }

  return result
}

function classify(text: string): Mood {
  const s = text.toLowerCase()

  if (
    /\b(sorry|my bad|forgive me|i apologize|i didn't mean)\b/.test(s)
  ) return 'apology'

  if (
    /\b(i love you|love you|miss you|missed you|care about you|adore you)\b/.test(s) ||
    /[❤️💕💗😘🥰]/u.test(s)
  ) return 'affection'

  if (
    /\b(cute|beautiful|pretty|handsome|adorable|amazing|proud of you|sweet|gorgeous)\b/.test(s)
  ) return 'praised'

  if (
    /\b(annoying|dummy|baka|idiot|loser|stupid|shut up|nerd)\b/.test(s)
  ) return 'teased'

  if (
    /\b(leave me alone|stop it|whatever|hate you|don't care)\b/.test(s)
  ) return 'irritated'

  return 'ordinary'
}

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

  if (/^!tsun(?:dere)?$/i.test(content.trim())) return

  memories.set(String(channelId), {
    mood: classify(content),
    text: content.slice(0, 250),
    at: Date.now(),
    authorId: String(authorId)
  })

  for (const [id, memory] of memories) {
    if (Date.now() - memory.at > MEMORY_TIME) {
      memories.delete(id)
    }
  }
}

function getMood(channelId: string): Mood {
  const memory = memories.get(channelId)

  if (!memory) return 'ordinary'

  if (Date.now() - memory.at > MEMORY_TIME) {
    memories.delete(channelId)
    return 'ordinary'
  }

  return memory.mood
}

function transformSentence(
  sentence: string,
  mood: Mood
): string {
  if (!sentence.trim()) return sentence

  let result = sentence
  const lower = result.toLowerCase()

  // Natural emotional phrasing.
  if (/\bthank you\b|\bthanks\b/i.test(lower)) {
    result = result.replace(
      /\bthank you\b|\bthanks\b/i,
      'I-I appreciate it'
    )
  } else if (/\bi love you\b/i.test(lower)) {
    result = result.replace(
      /\bi love you\b/i,
      'you mean a lot to me'
    )
  } else if (/\bi miss you\b/i.test(lower)) {
    result = result.replace(
      /\bi miss you\b/i,
      'I noticed you weren’t around'
    )
  } else if (/\bi'm sorry\b|\bi am sorry\b/i.test(lower)) {
    result = result.replace(
      /\bi'm sorry\b|\bi am sorry\b/i,
      'I didn’t mean to upset you'
    )
  }

  const roll = Math.random()

  // Only use a reaction when the context warrants it.
  if (
    (mood === 'praised' || mood === 'affection') &&
    roll < 0.30
  ) {
    result = choose(FLUSTERED) +
      result.charAt(0).toLowerCase() +
      result.slice(1)
  } else if (
    mood === 'teased' &&
    roll < 0.26
  ) {
    result = choose(FLUSTERED) +
      result.charAt(0).toLowerCase() +
      result.slice(1)
  } else if (
    roll < 0.13
  ) {
    result = choose(OPENERS) +
      result.charAt(0).toLowerCase() +
      result.slice(1)
  }

  // A reaction is optional. Most sentences remain natural.
  if (Math.random() < 0.14) {
    result += ' ' + choose(ENDINGS)
  }

  return result
}

function transformText(
  raw: string,
  channelId: string
): string {
  const trimmed = raw.trim()

  if (
    !trimmed ||
    trimmed.startsWith('/') ||
    /^https?:\/\//i.test(trimmed) ||
    /^!tsun(?:dere)?$/i.test(trimmed)
  ) return raw

  const mood = getMood(channelId)

  // Split protected Markdown and Discord tokens away
  // so they remain exactly as the user typed them.
  return raw.split(PROTECTED).map((part, index) => {
    if (index % 2 === 1) return part

    const sentences = part.match(/[^.!?\n]+[.!?]*|\n+/g)

    if (!sentences) return part

    return sentences.map(sentence =>
      transformSentence(sentence, mood)
    ).join('')
  }).join('')
}

function readMessage(args: unknown[]) {
  for (let i = 1; i < args.length; i++) {
    const value = args[i]

    if (typeof value === 'string') {
      return {
        index: i,
        content: value,
        object: false,
        channelId: String(args[0] ?? '')
      }
    }

    if (
      value &&
      typeof value === 'object' &&
      'content' in value
    ) {
      const object = value as Record<string, any>

      if (typeof object.content === 'string') {
        return {
          index: i,
          content: object.content,
          object: true,
          channelId: String(
            object.channel_id ??
            object.channelId ??
            args[0] ??
            ''
          )
        }
      }
    }
  }

  const first = args[0]

  if (
    first &&
    typeof first === 'object' &&
    'content' in first &&
    typeof (first as any).content === 'string'
  ) {
    return {
      index: 0,
      content: (first as any).content,
      object: true,
      channelId: String(
        (first as any).channel_id ??
        (first as any).channelId ??
        ''
      )
    }
  }

  return undefined
}

export default plugin({
  start({ cleanup, logger }) {
    try {
      selfId = String(
        Stores.UserStore.getCurrentUser()?.id ?? ''
      )
    } catch {
      selfId = ''
    }

    // Observe incoming Discord messages without modifying them.
    cleanup(
      onAnyFluxEventDispatched(payload => {
        try {
          rememberMessage(payload)
        } catch (error) {
          logger?.warn('Could not read conversation event', error)
        }

        return payload
      })
    )

    logger?.log('Tsundereify 3.0 personality started')

    // Intercept outgoing messages.
    cleanup(
      getModules(
        withProps('sendMessage'),
        messageActions => {
          if (
            !messageActions ||
            typeof messageActions !== 'object' ||
            typeof messageActions.sendMessage !== 'function'
          ) return

          cleanup(
            instead(
              messageActions,
              'sendMessage',
              (args, original, self) => {
                const message = readMessage(args)

                if (!message) {
                  return original.apply(self, args)
                }

                const command = message.content
                  .trim()
                  .toLowerCase()

                if (
                  command === '!tsun' ||
                  command === '!tsundere'
                ) {
                  enabled = !enabled

                  logger?.log(
                    'Tsundereify ' +
                    (enabled ? 'enabled' : 'disabled')
                  )

                  return undefined
                }

                if (!enabled) {
                  return original.apply(self, args)
                }

                const nextArgs = args.slice()

                const transformed = transformText(
                  message.content,
                  message.channelId
                )

                if (message.object) {
                  const originalPayload =
                    args[message.index] as Record<string, any>

                  nextArgs[message.index] = {
                    ...originalPayload,
                    content: transformed
                  }
                } else {
                  nextArgs[message.index] = transformed
                }

                return original.apply(self, nextArgs)
              }
            )
          )
        }
      )
    )
  }
})
