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

type Settings = {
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

const PROTECTED =
  /```[\s\S]*?```|`[^`\n]*`|\[[^\]]+\]\(https?:\/\/[^)]+\)|https?:\/\/[^\s<]+|<a?:[A-Za-z0-9_]+:\d+>|<@!?\d+>|<@&\d+>|<#\d+>/g

const FALLBACK: Record<Mood, string[]> = {
  greeting: [
    'Oh, look who decided to show up. Not that I wasn’t expecting you or anything.',
    'H-Hey! I was just doing my own thing. What do you want?',
    'Well, hello there. Took you long enough.',
  ],
  affection: [
    'Y-You can’t just say things like that out of nowhere… You’re making me blush.',
    'Honestly, you’re pretty important to me too. D-Don’t make me repeat that.',
    'I care about you, alright? It’s not something I say to just anyone.',
  ],
  praised: [
    'W-Well, obviously I did a good job! But… thanks.',
    'You really think so? Hmph. Maybe you have decent taste after all.',
    'S-Stop making me smile like an idiot. I’m trying to act cool here.',
  ],
  gratitude: [
    'I-It was nothing! Don’t go making a big deal out of it.',
    'You’re welcome. Just… don’t think I did it for the praise.',
    'Hmph, finally some appreciation. You’re welcome!',
  ],
  apology: [
    '…It’s alright. Just try not to do that again, okay?',
    'I’m not holding it against you. We all mess up sometimes.',
    'Fine, I forgive you. But you’d better mean it.',
  ],
  support: [
    'Hey… don’t be so hard on yourself, alright? You’re doing better than you think.',
    'You don’t have to handle everything alone. I’m here, okay?',
    'I wish you’d give yourself a little more credit. You deserve it.',
  ],
  teased: [
    'E-Excuse me?! You’re one to talk!',
    'Hmph! Keep laughing. I’ll remember this.',
    'You’re seriously impossible… Not that it isn’t entertaining.',
  ],
  irritated: [
    'Okay, hold on. Let’s not make this worse than it needs to be.',
    'I’m trying to be patient here, so please hear me out.',
    'You’re getting on my nerves, but I still want to sort this out.',
  ],
  question: [
    'H-Huh? You want my opinion? Well, since you asked…',
    'That’s actually a good question. Don’t look so surprised.',
    'Let me think about that for a second, alright?',
  ],
  ordinary: [
    'Well, that’s certainly something. Not that I’m particularly interested…',
    'I see. You really do keep things interesting, don’t you?',
    'Hmph. I suppose that makes sense.',
  ],
}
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
    '…I suppose that’s enough from me for now.',
  ],
}

function choose<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)]
}

function chooseFresh(items: string[], recent: string[]): string {
  const fresh = items.filter(item => !recent.includes(item))
  return choose(fresh.length ? fresh : items)
}

function rememberChoice(value: string, history: string[], limit = 12) {
  history.push(value)
  while (history.length > limit) history.shift()
}

function cleanForAnalysis(text: string): string {
  return text
    .replace(PROTECTED, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function hasMeaningfulWords(text: string): boolean {
  return /[\p{L}\p{N}]{2,}/u.test(cleanForAnalysis(text))
}

function classify(text: string): Mood {
  const s = cleanForAnalysis(text).toLowerCase()
  if (!s) return 'ordinary'

  if (/\b(sorry|my bad|forgive me|i apologize|i didn't mean|i did not mean|that was my fault|i messed up)\b/.test(s)) return 'apology'
  if (/\b(i love you|love you|miss you|missed you|care about you|adore you|i need you|you mean a lot)\b/.test(s) || /[❤️💕💗💖😘🥰😍]/u.test(s)) return 'affection'
  if (/\b(thank you|thanks|thank u|thx|appreciate it|much appreciated|you're the best|you are the best)\b/.test(s)) return 'gratitude'
  if (/\b(cute|beautiful|pretty|handsome|adorable|amazing|proud of you|sweet|gorgeous|wonderful|brilliant|talented|you look good)\b/.test(s)) return 'praised'
  if (/\b(hello|hey|hi there|good morning|good afternoon|good evening|good night|hiii|heyyy|yo)\b/.test(s)) return 'greeting'
  if (/\b(sad|lonely|depressed|upset|anxious|scared|worried|exhausted|overwhelmed|having a hard time|rough day|bad day|i feel awful|i feel terrible|i'm struggling)\b/.test(s)) return 'support'
  if (/\b(annoying|dummy|baka|idiot|loser|stupid|shut up|nerd|dork|fool)\b/.test(s)) return 'teased'
  if (/\b(leave me alone|stop it|whatever|hate you|don't care|do not care|back off|seriously stop)\b/.test(s)) return 'irritated'
  if (s.includes('?') || /^(who|what|when|where|why|how|can|could|would|will|is|are|do|does|did|should)\b/.test(s)) return 'question'
  return 'ordinary'
}

function getMessage(payload: unknown): Record<string, any> | undefined {
  if (!payload || typeof payload !== 'object') return
  const outer = payload as Record<string, any>
  if (outer.message && typeof outer.message === 'object') return outer.message
  return outer
}

function rememberMessage(payload: unknown) {
  const outer = payload as Record<string, any> | undefined
  if (!outer || outer.type !== 'MESSAGE_CREATE') return

  const message = getMessage(outer)
  if (!message) return

  const content = message.content
  const channelId = message.channel_id ?? message.channelId ?? outer.channelId
  const authorId = message.author?.id ?? message.author_id ?? message.authorId

  if (
    typeof content !== 'string' ||
    !content.trim() ||
    !channelId ||
    !authorId ||
    String(authorId) === selfId
  ) return

  if (/^\/tsun(?:dere)?(?:\s|$)/i.test(content.trim())) return

  memories.set(String(channelId), {
    mood: classify(content),
    text: cleanForAnalysis(content).slice(0, 450),
    at: Date.now(),
  })

  for (const [id, memory] of memories) {
    if (Date.now() - memory.at > MEMORY_TIME) memories.delete(id)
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

function fallbackRewrite(text: string, channelId: string): string {
  if (!hasMeaningfulWords(text)) return text

  const mood = classify(text)
  const memory = getMemory(channelId)
  let effectiveMood = mood

  if (mood === 'ordinary' && memory) {
    if (memory.mood === 'affection' || memory.mood === 'support' || memory.mood === 'praised') {
      effectiveMood = memory.mood
    }
  }

  const line = chooseFresh(FALLBACK[effectiveMood], recentFallbacks)
  rememberChoice(line, recentFallbacks)
    const endings = FALLBACK_ENDINGS[effectiveMood]
  const useEnding = Boolean(endings && text.length > 85 && Math.random() < 0.22)
  const ending = useEnding && endings ? choose(endings) : ''

  // Keep the user's original words, links, names, and mentions unchanged.
  return `${line}\n${text}${ending ? `\n${ending}` : ''}`
}

function protectTokens(text: string): { protectedText: string; tokens: string[] } {
  if (/⟪KEEP_\d+⟫/.test(text)) {
    throw new TokenIntegrityError('Original message already contains a reserved protection marker.')
  }

  const tokens: string[] = []
  const protectedText = text.replace(PROTECTED, token => {
    const marker = `⟪KEEP_${tokens.length}⟫`
    tokens.push(token)
    return marker
  })
  return { protectedText, tokens }
}

function restoreTokens(generated: string, tokens: string[]): string {
  let result = generated.trim()

  for (let i = 0; i < tokens.length; i++) {
    const marker = `⟪KEEP_${i}⟫`
    const count = result.split(marker).length - 1
    if (count !== 1) {
      throw new TokenIntegrityError(`Protected marker ${i} was missing or duplicated.`)
    }
    result = result.replace(marker, tokens[i])
  }

  if (/⟪KEEP_\d+⟫/.test(result) || /KEEP_\d*/.test(result) || /⟪|⟫/.test(result)) {
    throw new TokenIntegrityError('Gemini returned an altered or unexpected protection marker.')
  }

  return result
}

function buildPrompt(protectedText: string, channelId: string): string {
  const memory = getMemory(channelId)
  const mood = classify(protectedText)

  const context = memory
    ? [
        `Recent message from the other person: ${memory.text}`,
        `Their recent conversational mood: ${memory.mood}.`,
        `Current message mood estimate: ${mood}.`,
        'Use this context subtly. Do not invent relationship details.',
      ].join('\n')
    : 'There is no recent conversation context. Respond naturally to the message itself.'

  const previousReplies = recentReplies
    .slice(-MAX_HISTORY)
    .map(reply => `- ${reply}`)
    .join('\n')

  return `
Rewrite the user's entire message as a natural, believable anime tsundere character.

CHARACTER:
- A witty, expressive person with a guarded exterior and a genuinely caring side.
- Emotionally nuanced: confident, playful, sarcastic, flustered, affectionate, sincere, or mildly annoyed as the moment calls for.
- Sounds like a real person in an ongoing conversation, not a catchphrase generator.
- Has a distinct voice and can show warmth without becoming clingy or romantic in every message.

WRITING RULES:
- Rewrite the whole message naturally; do not merely add a catchphrase to the beginning.
- Preserve every fact, question, instruction, name, and intended meaning.
- Do not invent details, promises, relationship history, or emotional claims.
- Use moderate tsundere mannerisms. Avoid repetitive "baka", stuttering, "hmph", and exaggerated embarrassment.
- Vary sentence structure, vocabulary, rhythm, and emotional intensity.
- Keep serious, technical, or sensitive messages clear and respectful.
- Be sincerely apologetic when appropriate and supportive when the message calls for it.
- Do not force romance into ordinary conversation.
- Do not mention AI, prompts, translation, or rewriting.
- Return only the rewritten message, with no quotation marks or explanation.
- Every ⟪KEEP_n⟫ marker is a protected literal. Preserve it exactly once, with the same number and spelling. Never translate, alter, omit, duplicate, or move it in a way that changes message meaning.

CONVERSATION CONTEXT:
${context}

RECENT OUTPUTS TO AVOID REPEATING:
${previousReplies || 'No recent outputs.'}

MESSAGE:
${protectedText}`
}
.trim()
}

async function rewriteWithGemini(
  text: string,
  channelId: string,
  settings: Settings
): Promise<string> {
  const apiKey = settings?.apiKey?.trim()
  if (!apiKey) throw new Error('Gemini API key is missing from plugin storage.')

  const { protectedText, tokens } = protectTokens(text)
  const prompt = buildPrompt(protectedText, channelId)
  const model = settings?.model?.trim() || DEFAULT_MODEL
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`

  let lastError: unknown

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.88,
            topP: 0.95,
            maxOutputTokens: 900,
          },
        }),
      })

      if (!response.ok) {
        const retryable = response.status === 408 || response.status === 429 || response.status >= 500
        const detail = `Gemini HTTP ${response.status} ${response.statusText || ''}`.trim()
        if (retryable && attempt < 3) {
          lastError = new Error(detail)
          await new Promise(resolve => setTimeout(resolve, 500 * attempt))
          continue
        }
        throw new Error(detail)
      }

      const data = await response.json()
      const generated = data?.candidates?.[0]?.content?.parts
        ?.map((part: any) => typeof part.text === 'string' ? part.text : '')
        .join('')
        .trim()

      if (!generated) {
        const reason = data?.promptFeedback?.blockReason
        throw new Error(reason
          ? `Gemini returned no text. Block reason: ${reason}`
          : 'Gemini returned an empty response.')
      }

      const restored = restoreTokens(generated, tokens)
      recentReplies.push(restored)
      while (recentReplies.length > MAX_HISTORY) recentReplies.shift()
      return restored
    } catch (error) {
      if (error instanceof TokenIntegrityError) throw error
      lastError = error
      const retryableNetwork = attempt < 3
      if (retryableNetwork) {
        await new Promise(resolve => setTimeout(resolve, 500 * attempt))
        continue
      }
    }
  }

  const detail = lastError instanceof Error
    ? `${lastError.name}: ${lastError.message}`
    : String(lastError ?? 'Unknown Gemini error')
  throw new Error(`Gemini request failed after retries: ${detail}`)
}

function readMessage(args: unknown[]) {
  for (let i = 1; i < args.length; i++) {
    const value = args[i]

    if (typeof value === 'string') {
      return {
        index: i,
        content: value,
        object: false,
        channelId: String(args[0] ?? ''),
      }
    }

    if (value && typeof value === 'object' && 'content' in value) {
      const object = value as Record<string, any>
      if (typeof object.content === 'string') {
        return {
          index: i,
          content: object.content,
          object: true,
          channelId: String(object.channel_id ?? object.channelId ?? args[0] ?? ''),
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
      channelId: String((first as any).channel_id ?? (first as any).channelId ?? ''),
    }
  }

  return undefined
}

function shouldSkip(text: string): boolean {
  const trimmed = text.trim()
  return (
    !trimmed ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('!') ||
    /^https?:\/\//i.test(trimmed) ||
    !hasMeaningfulWords(trimmed)
  )
}

function createTsunCommand(logger: any): any {
  return {
    name: 'tsun',
    displayName: 'tsun',
    description: 'Control Tsundereify',
    displayDescription: 'Control Tsundereify',
    shouldHide: () => false,
    options: [
      {
        name: 'toggle',
        description: 'Turn Tsundereify on or off',
        displayName: 'toggle',
        displayDescription: 'Turn Tsundereify on or off',
        type: SUB_COMMAND,
      },
      {
        name: 'status',
        description: 'Check whether Tsundereify is enabled',
        displayName: 'status',
        displayDescription: 'Check whether Tsundereify is enabled',
        type: SUB_COMMAND,
      },
    ],
    execute: (args: any[]) => {
      const first = args?.[0]
      const selected = first?.name ?? first?.value ?? first?.option?.name ?? 'toggle'

      if (selected === 'status') {
        return { content: `Tsundereify is currently ${enabled ? 'enabled 💗' : 'disabled'}.` }
      }

      enabled = !enabled
      logger?.log('Tsundereify ' + (enabled ? 'enabled' : 'disabled'))
      return { content: `Tsundereify has been ${enabled ? 'enabled 💗' : 'disabled'}.` }
    },
  }
}

function registerTsunCommand(
  api: any,
  logger: any,
  cleanup: (callback: () => void) => void
) {
  let stopped = false
  let attempts = 0
  let verifyAttempts = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const tryRegister = () => {
    if (stopped || attempts++ > 20) return

    try {
      const commandModule = getModules(m => {
        return Boolean(
          m &&
          typeof m === 'object' &&
          (
            typeof m.registerCommand === 'function' ||
            typeof m.addCommand === 'function' ||
            typeof m.register === 'function'
          )
        )
      })?.[0]

      if (!commandModule) {
        timer = setTimeout(tryRegister, 1500)
        return
      }

      const command = createTsunCommand(logger)

      if (typeof commandModule.registerCommand === 'function') {
        commandModule.registerCommand(command)
      } else if (typeof commandModule.addCommand === 'function') {
        commandModule.addCommand(command)
      } else {
        commandModule.register(command)
      }

      logger?.log('Registered /tsun command')
    } catch (error) {
      logger?.error('Could not register /tsun command', error)
      timer = setTimeout(tryRegister, 2000)
    }
  }

  tryRegister()

  cleanup(() => {
    stopped = true
    if (timer) clearTimeout(timer)
  })
    }
export default plugin<{ jsonStorage: Settings }>({
  jsonStorage: {
    load: true,
    default: {
      apiKey: '',
      model: DEFAULT_MODEL,
    },
    file: 'storage.json',
  },

  start(api: any) {
    const { cleanup, logger, jsonStorage } = api

    logger?.log('Tsundereify starting...')

    const currentUser = Stores.UserStore?.getCurrentUser?.()
    selfId = String(currentUser?.id ?? '')

    registerTsunCommand(api, logger, cleanup)

    cleanup(
      onAnyFluxEventDispatched((event: unknown) => {
        try {
          rememberMessage(event)
        } catch (error) {
          logger?.error('Tsundereify memory listener failed', error)
        }
      })
    )

    getModules(
      withProps('sendMessage'),
      (messageActions: any) => {
        cleanup(
          instead(
            messageActions,
            'sendMessage',
            async (args: any[], original: Function, self: any) => {
              if (!enabled) {
                return original.apply(self, args)
              }

              const message = readMessage(args)
              if (!message || shouldSkip(message.content)) {
                return original.apply(self, args)
              }

              try {
                const settings = await jsonStorage.get()
                let rewritten: string

                try {
                  rewritten = await rewriteWithGemini(
                    message.content,
                    message.channelId,
                    settings
                  )
                } catch (error) {
                  logger?.error('Gemini rewrite failed; using fallback', error)

                  if (error instanceof TokenIntegrityError) {
                    return original.apply(self, args)
                  }

                  rewritten = fallbackRewrite(
                    message.content,
                    message.channelId
                  )
                }

                const nextArgs = [...args]

                if (message.object) {
                  nextArgs[message.index] = {
                    ...args[message.index],
                    content: rewritten,
                  }
                } else {
                  nextArgs[message.index] = rewritten
                }

                return original.apply(self, nextArgs)
              } catch (error) {
                logger?.error('Tsundereify message processing failed', error)
                return original.apply(self, args)
              }
            }
          )
        )

        logger?.log('Tsundereify message rewriting enabled')
      }
    )

    logger?.log('Tsundereify started 💗')
  },
    SettingsComponent({ api }: { api: any }) {
    const settings = api.jsonStorage.use()

    return React.createElement(
      Design.TableRowGroup,
      { title: 'Tsundereify — Gemini' },
      React.createElement(Design.TextInput, {
        value: settings?.apiKey ?? '',
        placeholder: 'Paste your Gemini API key',
        secureTextEntry: true,
        onChange: (value: string) => {
          api.jsonStorage.set({ apiKey: value })
        },
      }),
      React.createElement(Design.TextInput, {
        value: settings?.model ?? DEFAULT_MODEL,
        placeholder: DEFAULT_MODEL,
        onChange: (value: string) => {
          api.jsonStorage.set({ model: value })
        },
      })
    )
  },
})
