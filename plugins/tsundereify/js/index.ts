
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
  | 'teased'
  | 'praised'
  | 'affection'
  | 'apology'
  | 'irritated'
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

const DEFAULT_MODEL = 'gemini-2.5-flash'
const MEMORY_TIME = 5 * 60 * 1000
const MAX_HISTORY = 8
const SUB_COMMAND = 1

let enabled = true
let selfId = ''

const memories = new Map<string, Memory>()
const recentReplies: string[] = []

const PROTECTED =
  /```[\s\S]*?```|`[^`\n]*`|\[[^\]]+\]\(https?:\/\/[^)]+\)|https?:\/\/[^\s<]+|<a?:[A-Za-z0-9_]+:\d+>|<@!?\d+>|<@&\d+>|<#\d+>/g

const FALLBACK: Record<Mood, string[]> = {
  teased: [
    'You really are impossible, you know that?',
    'Honestly, you never make things easy for me.',
    'Don’t get too pleased with yourself.',
    'You really enjoy testing my patience, huh?',
  ],
  praised: [
    'W-well, I suppose that was rather nice of you.',
    'You can’t just say things like that out of nowhere.',
    'I wasn’t expecting such a sweet comment.',
    'Not that I’m flattered or anything... but thank you.',
  ],
  affection: [
    'You really do make it difficult to act indifferent.',
    'I might have missed you. Just a little.',
    'Don’t make me say something embarrassing twice.',
    'I’m glad you’re here. There, happy?',
  ],
  apology: [
    '...Alright. I appreciate you saying that.',
    'I was upset, but I don’t want us arguing.',
    'Fine, I forgive you. Just be a little more careful.',
    'Thank you for being honest with me.',
  ],
  irritated: [
    'You are seriously testing my patience right now.',
    'Could you please think before saying things like that?',
    'I’m annoyed, not unreasonable. There’s a difference.',
    'Ugh. Give me a moment to collect myself.',
  ],
  ordinary: [
    'Well, I suppose that makes sense.',
    'I’m listening, so go on.',
    'You certainly know how to keep a conversation interesting.',
    'Not bad. I’ll give you that.',
  ],
}

function choose<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)]
}

function classify(text: string): Mood {
  const s = text.toLowerCase()

  if (/\b(sorry|my bad|forgive me|i apologize|i didn't mean)\b/.test(s)) {
    return 'apology'
  }

  if (
    /\b(i love you|love you|miss you|missed you|care about you|adore you)\b/.test(s) ||
    /[❤️💕💗😘🥰]/u.test(s)
  ) {
    return 'affection'
  }

  if (
    /\b(cute|beautiful|pretty|handsome|adorable|amazing|proud of you|sweet|gorgeous)\b/.test(s)
  ) {
    return 'praised'
  }

  if (
    /\b(annoying|dummy|baka|idiot|loser|stupid|shut up|nerd)\b/.test(s)
  ) {
    return 'teased'
  }

  if (
    /\b(leave me alone|stop it|whatever|hate you|don't care)\b/.test(s)
  ) {
    return 'irritated'
  }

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
    text: content.slice(0, 350),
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

function fallbackRewrite(text: string, mood: Mood): string {
  const reaction = choose(FALLBACK[mood])

  if (text.length < 55 && Math.random() < 0.45) {
    return `${reaction} ${text}`
  }

  return text
}

function protectTokens(text: string) {
  const tokens: string[] = []

  const protectedText = text.replace(PROTECTED, token => {
    const marker = `⟪KEEP_${tokens.length}⟫`
    tokens.push(token)
    return marker
  })

  return { protectedText, tokens }
}

function restoreTokens(text: string, tokens: string[]): string | undefined {
  let result = text

  for (let i = 0; i < tokens.length; i++) {
    const marker = `⟪KEEP_${i}⟫`

    if (!result.includes(marker)) {
      return undefined
    }

    result = result.replace(marker, tokens[i])
  }

  return result.trim()
}

async function rewriteWithGemini(
  text: string,
  channelId: string,
  settings: Settings
): Promise<string> {
  const apiKey = settings.apiKey?.trim()

  if (!apiKey) {
    throw new Error('Gemini API key is missing from plugin storage.')
  }

  const { protectedText, tokens } = protectTokens(text)
  const memory = getMemory(channelId)
  const mood = memory?.mood ?? 'ordinary'

  const previousReplies = recentReplies
    .slice(-MAX_HISTORY)
    .map(reply => `- ${reply}`)
    .join('\n')

  const context = memory
    ? `The other person recently said: "${memory.text}"\nTheir conversational tone is: ${mood}.`
    : 'There is no recent conversation context.'

  const prompt = `
Rewrite the user's entire message as a natural, believable anime tsundere character.

PERSONALITY:
- Self-aware, witty, expressive, and emotionally nuanced.
- Has a guarded exterior but can be genuinely caring.
- Sometimes flustered, sometimes teasing, sometimes sincere.
- Can be confident, playful, sarcastic, embarrassed, affectionate, or mildly annoyed.
- Sounds like a real character speaking naturally, not a catchphrase generator.

IMPORTANT RULES:
- Rewrite the entire message, not just its opening words.
- Preserve the original meaning, details, intent, and questions.
- Do not invent facts or change what the user is trying to say.
- Use moderate tsundere mannerisms. Avoid excessive "baka", stuttering, "hmph", and repeated catchphrases.
- Do not make every sentence sound embarrassed or angry.
- Use varied sentence structures and natural vocabulary.
- Be affectionate when appropriate, but do not force romance into ordinary messages.
- Be capable of sincere apologies and serious conversations.
- Do not mention that you are an AI or that you are rewriting text.
- Return only the rewritten message. No explanation, quotation marks, or commentary.
- Keep every ⟪KEEP_n⟫ marker exactly as written. Never remove or alter these markers.

CONVERSATION:
${context}

RECENT REWRITES TO AVOID REPEATING:
${previousReplies || 'No recent rewrites.'}

MESSAGE TO REWRITE:
${protectedText}
`.trim()

  const model = settings.model?.trim() || DEFAULT_MODEL

  let response: Response

  try {
    response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [{ text: prompt }],
            },
          ],
          generationConfig: {
            temperature: 0.85,
            topP: 0.95,
            maxOutputTokens: 700,
          },
        }),
      }
    )
  } catch (error) {
    const detail = error instanceof Error
      ? `${error.name}: ${error.message}`
      : String(error)

    throw new Error(`Gemini network request failed: ${detail}`)
  }

  if (!response.ok) {
    throw new Error(
      `Gemini HTTP ${response.status} ${response.statusText || ''}`.trim()
    )
  }

  const data = await response.json()

  const generated = data?.candidates?.[0]?.content?.parts
    ?.map((part: any) => part.text ?? '')
    .join('')
    .trim()

  if (!generated) {
    const reason = data?.promptFeedback?.blockReason
    throw new Error(
      reason
        ? `Gemini returned no text. Block reason: ${reason}`
        : 'Gemini returned an empty response.'
    )
  }

  const restored = restoreTokens(generated, tokens)

  if (!restored) {
    throw new Error('Gemini changed a protected message token.')
  }

  recentReplies.push(restored)

  if (recentReplies.length > MAX_HISTORY) {
    recentReplies.shift()
  }

  return restored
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
          ),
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
      ),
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
    /^https?:\/\//i.test(trimmed)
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
      const selected =
        first?.name ??
        first?.value ??
        first?.option?.name ??
        'toggle'

      if (selected === 'status') {
        return {
          content: `Tsundereify is currently ${enabled ? 'enabled 💗' : 'disabled'}.`,
        }
      }

      enabled = !enabled

      logger?.log(
        'Tsundereify ' + (enabled ? 'enabled' : 'disabled')
      )

      return {
        content: `Tsundereify has been ${enabled ? 'enabled 💗' : 'disabled'}.`,
      }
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
  let unregister: (() => void) | undefined

  const command = createTsunCommand(logger)

  const stop = () => {
    stopped = true
    if (timer) clearTimeout(timer)
    unregister?.()
  }

  cleanup(stop)

  const verifyRegistration = () => {
    if (stopped) return

    if (command.id) {
      logger?.log(
        'Tsundereify /tsun command registered successfully.'
      )
      return
    }

    verifyAttempts += 1

    if (verifyAttempts >= 40) {
      logger?.warn(
        'Coco Command Lib was found, but Discord did not provide its command module. Check that Discord has finished loading.'
      )
      return
    }

    timer = setTimeout(verifyRegistration, 250)
  }

  const attemptRegistration = () => {
    if (stopped) return

    const registerCommand =
      api.commands?.commands?.registerCommand

    if (typeof registerCommand !== 'function') {
      attempts += 1

      if (attempts >= 40) {
        logger?.warn(
          'Coco Command Lib API was not available after 10 seconds. Make sure Coco’s Command Lib is enabled, then restart Discord.'
        )
        return
      }

      timer = setTimeout(attemptRegistration, 250)
      return
    }

    try {
      const result = registerCommand(command)

      if (typeof result === 'function') {
        unregister = result
      }

      verifyRegistration()
    } catch (error) {
      logger?.warn('Tsundereify could not register /tsun.', error)
    }
  }

  attemptRegistration()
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

    registerTsunCommand(api, logger, cleanup)

    try {
      selfId = String(
        Stores.UserStore.getCurrentUser()?.id ?? ''
      )
    } catch {
      selfId = ''
    }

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

    logger?.log('Tsundereify Gemini personality started')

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
              async (args, original, self) => {
                const message = readMessage(args)

                if (!message) {
                  return original.apply(self, args)
                }

                if (!enabled || shouldSkip(message.content)) {
                  return original.apply(self, args)
                }

                const nextArgs = args.slice()

                try {
                  // IMPORTANT: jsonStorage.get() is asynchronous.
                  // Always await it before reading the saved API key.
                  const settings = await jsonStorage.get()

                  logger?.log(
                    `Tsundereify: attempting Gemini rewrite (key present: ${Boolean(settings?.apiKey?.trim())}; model: ${settings?.model?.trim() || DEFAULT_MODEL}).`
                  )

                  let transformed: string

                  try {
                    transformed = await rewriteWithGemini(
                      message.content,
                      message.channelId,
                      settings
                    )

                    logger?.log(
                      'Tsundereify: Gemini rewrite succeeded.'
                    )
                  } catch (error) {
                    const detail = error instanceof Error
                      ? `${error.name}: ${error.message}`
                      : String(error)

                    logger?.warn(
                      `Tsundereify: Gemini rewrite failed; using fallback. ${detail}`
                    )

                    transformed = fallbackRewrite(
                      message.content,
                      getMemory(message.channelId)?.mood ?? 'ordinary'
                    )
                  }

                  if (message.object) {
                    const originalPayload =
                      args[message.index] as Record<string, any>

                    nextArgs[message.index] = {
                      ...originalPayload,
                      content: transformed,
                    }
                  } else {
                    nextArgs[message.index] = transformed
                  }

                  return original.apply(self, nextArgs)
                } catch (error) {
                  logger?.warn(
                    'Tsundereify could not rewrite this message.',
                    error
                  )

                  return original.apply(self, args)
                }
              }
            )
          )
        }
      )
    )
  },

  SettingsComponent({ api }) {
    const settings = api.jsonStorage.use()

    return React.createElement(
      Design.TableRowGroup,
      { title: 'Tsundereify — Gemini' },

      React.createElement(
        Design.TextInput,
        {
          value: settings?.apiKey ?? '',
          placeholder: 'Paste your Gemini API key',
          secureTextEntry: true,
          onChange: (value: string) => {
            void api.jsonStorage.set({
              apiKey: value,
            })
          },
        }
      ),

      React.createElement(
        Design.TextInput,
        {
          value: settings?.model ?? DEFAULT_MODEL,
          placeholder: DEFAULT_MODEL,
          onChange: (value: string) => {
            void api.jsonStorage.set({
              model: value,
            })
          },
        }
      )
    )
  },
})
