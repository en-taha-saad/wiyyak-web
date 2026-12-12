// Preserve a trailing spoken correction when a speaker pauses and changes language.
// At most two chunks are decoded, each with speech on both sides of the boundary.
export function phrasePair(pcm) {
  const frame = 320
  let quiet = 0,
    voiced = 0
  for (let i = 0; i + frame <= pcm.length; i += frame) {
    let power = 0
    for (let j = i; j < i + frame; j++) power += pcm[j] ** 2
    if (power / frame < 0.004 ** 2) {
      quiet++
      continue
    }
    if (quiet >= 10 && voiced >= 24 && pcm.length - i >= 12000) {
      const boundary = i - Math.floor((quiet * frame) / 2)
      // Some microphones report a brief final noise. Require actual trailing speech.
      let remaining = 0
      for (let j = i; j < pcm.length; j += 8) if (Math.abs(pcm[j]) > 0.015) remaining++
      if (remaining >= 200) return [pcm.slice(0, boundary), pcm.slice(boundary)]
    }
    quiet = 0
    voiced++
  }
  return null
}
export function uncertainSpeech(text) {
  return !text.trim() || /(?:^|\s)(.{3,42}?)\s+(?:\1\s+){2}\1(?:\s|$)/iu.test(text)
}
