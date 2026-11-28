import { instead } from '@valenced/patcher'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'

let isEnabled = true

const recentHistory: string[] = []
const MAX_HISTORY = 12

function pickUnique(pool: string[]): string {
  const available = pool.filter(item => !recentHistory.includes(item))
  const source = available.length ? available : pool
  const choice = source[Math.floor(Math.random() * source.length)]

  recentHistory.push(choice)
  if (recentHistory.length > MAX_HISTORY) recentHistory.shift()
  return choice
}

const POOLS = {
  openersCalm: [
    'Hmph.', 'Listen closely,', 'Look,', 'For the record,',
    'Tch.', 'Seriously...', 'Don’t get the wrong idea,',
    'I suppose', 'Honestly,'
  ],
  openersFlustered: [
    'W-what?! Look,', 'D-don’t stare at me like that!',
    'S-shut up, okay?!', 'I-it’s not like that! Anyway,',
    'U-ugh, fine—', 'W-wait a second—', 'B-baka! Listen,'
  ],
  greetings: [
    'O-oh, it’s just you. Hey, I guess.',
    'Took you long enough to show up! ...H-hi.',
    'Hmph. Don’t act like I was waiting around for you or anything! Hey.',
    'W-what are you looking at? Hi!',
    'Tch, there you are. Not that I noticed you were gone!'
  ],
  shortReplies: [
    'Hmph, fine.', 'W-whatever you say!',
    'Don’t look at me like that—okay.',
    'Tch, sure, I guess.', 'I-I already knew that!',
    'D-don’t push your luck, okay? Fine.', 'Ugh, whatever!'
  ],
  thanks: [
    'I-I’m only saying thanks because it’s polite, not because you helped or anything!',
    'Don’t let it go to your head, dummy... thanks.',
    'I could’ve handled it myself, you know! ...Thank you, though.',
    'Hmph. Good job, I guess. Not that I’m impressed!',
    'I-it’s not like I needed your help, b-but... thank you.'
  ],
  apology: [
    'I-it wasn’t totally my fault, okay?! ...Sorry.',
    'Don’t make a big deal out of it! I said I’m sorry!',
    'Ugh, fine, maybe I messed up a tiny bit. Happy now?',
    'S-sorry... just forget it already!',
    'I-I didn’t mean to, okay?! Don’t make me say sorry twice!'
  ],
  questionEndings: [
    'not that I actually care, obviously!',
    'only asking because nobody else will!',
    'd-don’t make it weird, just answer!',
    'hurry up and tell me already!',
    'and don’t lie to me either!',
    'n-not like I’m curious or anything!'
  ],
  closers: [
    '...n-not like I care what you think!',
    '...b-baka!', '...don’t read too much into it!',
    '...hmph!', '...it’s not for your sake or anything!',
    '...j-just so we’re clear!',
    '...idiots like you wouldn’t get it anyway.',
    '...w-whatever!', '...s-so don’t get ahead of yourself!',
    '...not that it matters to me!'
  ],
  closersFlustered: [
    '...s-stop smiling like that, dummy!',
    '...m-my face isn’t red, it’s just hot in here!',
    '...d-don’t say stuff like that out of nowhere!',
    '...b-b-baka!!',
    '...I-I’m leaving if you keep acting like that!'
  ]
}

// These parts are left untouched during transformation.
const PROTECTED_TOKEN =
  /```[\s\S]*?```|`[^`\n]*`|\[[^\]]+\]\(https?:\/\/[^)]+\)|https?:\/\/[^\s<]+|<a?:[A-Za-z0-9_]+:\d+>|<@!?\d+>|<@&\d+>|<#\d+>/g

function stutterWord(text: string): string {
  return text.replace(
    /\b([b-df-hj-np-tv-z][a-z]{2,})\b/i,
    (match, word: string) => word + '-' + word.toLowerCase()
  )
}

function softReplacements(text: string) {
  let flustered = false

  const updated = text
    .replace(/\bthank you\b|\bthanks\b|\bthx\b|\bty\b/gi, () => {
      flustered = true
      return pickUnique(POOLS.thanks)
    })
    .replace(/\bi'm sorry\b|\bim sorry\b|\bsorry\b|\bmy bad\b/gi, () => {
      flustered = true
      return pickUnique(POOLS.apology)
    })
    .replace(/\bi love you\b|\blove you\b|\bly\b/gi, () => {
      flustered = true
      return 'I-I definitely do NOT like you or anything—shut up!'
    })
    .replace(/\blove\b/gi, () => {
      flustered = true
      return 'd-don’t completely hate'
    })
    .replace(/\bmiss you\b|\bmissed you\b/gi, () => {
      flustered = true
      return 'barely even noticed you were gone'
    })
    .replace(/\bcute\b|\badorable\b|\bpretty\b/gi, () => {
      flustered = true
      return 'n-not completely awful looking'
    })
    .replace(/\bgoodnight\b|\bgn\b/gi,
      'G-go to sleep already, dummy! Night')
    .replace(/\bgood morning\b|\bgm\b/gi,
      'Y-you’re finally awake? Morning, I guess')

  return { text: updated, flustered }
}

function tsundereify(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('/')) return raw

  const parts = trimmed.split(PROTECTED_TOKEN)
  const plainOnly = parts.filter((_, i) => i % 2 === 0).join('').trim()

  if (!plainOnly) return raw

  if (/^(hi|hey|hello|yo|sup|hiya|heya)[.!?]*$/i.test(plainOnly)) {
    return pickUnique(POOLS.greetings)
  }

  if (/^(ok|okay|k|yes|yeah|yep|sure|fine|no|nah|idk|maybe)[.!?]*$/i.test(plainOnly)) {
    return pickUnique(POOLS.shortReplies)
  }

  const isShouting =
    (plainOnly.length >= 4 &&
      plainOnly === plainOnly.toUpperCase() &&
      /[A-Z]/.test(plainOnly)) ||
    /!{2,}/.test(plainOnly)

  let isFlustered = isShouting

  let transformed = parts.map((segment, i) => {
    if (i % 2 === 1) return segment
    const result = softReplacements(segment)
    if (result.flustered) isFlustered = true
    return result.text
  }).join('')

  if (POOLS.thanks.includes(transformed) || POOLS.apology.includes(transformed)) {
    return transformed
  }

  const isQuestion = /\?+$/.test(transformed)

  if (Math.random() < 0.4) {
    const pool = isFlustered ? POOLS.openersFlustered : POOLS.openersCalm
    const opener = pickUnique(pool)
    const first = isShouting
      ? transformed.charAt(0)
      : transformed.charAt(0).toLowerCase()
    transformed = opener + ' ' + first + transformed.slice(1)
  }

  if (Math.random() < (isFlustered ? 0.5 : 0.35)) {
    transformed = transformed.split(PROTECTED_TOKEN)
      .map((segment, i) => i === 0 ? stutterWord(segment) : segment)
      .join('')
  }

  if (isQuestion) {
    if (Math.random() < 0.7) {
      transformed = transformed.replace(/\?+$/, '') +
        '—' + pickUnique(POOLS.questionEndings)
    }
  } else if (Math.random() < 0.7) {
    const cleanEnd = transformed.replace(/[.!]+$/, '')
    const pool = isFlustered ? POOLS.closersFlustered : POOLS.closers
    transformed = cleanEnd + pickUnique(pool)
  }

  return transformed
}

function readMessage(args: unknown[]) {
  // Discord actions commonly pass the message after the channel ID.
  for (let i = 1; i < args.length; i++) {
    const value = args[i]

    if (typeof value === 'string') {
      return { index: i, content: value, isObject: false }
    }

    if (value && typeof value === 'object' && 'content' in value) {
      const content = (value as { content?: unknown }).content
      if (typeof content === 'string') {
        return { index: i, content, isObject: true }
      }
    }
  }

  // Also support a single object argument.
  const first = args[0]
  if (first && typeof first === 'object' && 'content' in first) {
    const content = (first as { content?: unknown }).content
    if (typeof content === 'string') {
      return { index: 0, content, isObject: true }
    }
  }

  return undefined
}

export default plugin({
  start({ cleanup }) {
    cleanup(
      getModules(withProps('sendMessage'), messageActions => {
        if (!messageActions || typeof messageActions !== 'object') return
        if (typeof messageActions.sendMessage !== 'function') return

        cleanup(
          instead(messageActions, 'sendMessage', (args, original, self) => {
            const message = readMessage(args)

            if (!message) return original.apply(self, args)

            const command = message.content.trim().toLowerCase()

            if (command === '!tsun' || command === '!tsundere') {
              isEnabled = !isEnabled
              console.info('[Tsundereify] ' + (isEnabled ? 'ON' : 'OFF'))
              return undefined
            }

            if (!isEnabled) return original.apply(self, args)

            const nextArgs = args.slice()
            const transformed = tsundereify(message.content)

            if (message.isObject) {
              const payload = args[message.index] as Record<string, unknown>
              nextArgs[message.index] = { ...payload, content: transformed }
            } else {
              nextArgs[message.index] = transformed
            }

            return original.apply(self, nextArgs)
          })
        )
      })
    )
  }
})
      
