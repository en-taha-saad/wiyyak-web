// Only public model files are fetched. PCM arrives by transferable buffer and is never persisted.
import { phrasePair, uncertainSpeech } from './phrases.mjs'
import { env, pipeline } from './transformers.min.js'
const root = new URL('./', import.meta.url).href
env.allowRemoteModels = false
env.allowLocalModels = true
env.localModelPath = root
env.useBrowserCache = false
env.backends.onnx.wasm.wasmPaths = root
env.backends.onnx.wasm.numThreads = 1
env.backends.onnx.wasm.proxy = false
let recognizer
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'prepare') {
      const model = data.language === 'en' ? 'tiny' : 'base'
      recognizer ??= await pipeline('automatic-speech-recognition', model, {
        quantized: true,
        local_files_only: true,
      })
      self.postMessage({ type: 'ready' })
    } else if (
      data.type === 'transcribe' &&
      recognizer &&
      data.pcm instanceof Float32Array &&
      data.pcm.length <= 16_000 * 22
    ) {
      const language = ['ar', 'en'].includes(data.language) ? data.language : undefined
      const decode = async (audio, hint) =>
        (
          await recognizer(audio, {
            language: hint,
            task: 'transcribe',
            max_new_tokens: 72,
            do_sample: false,
          })
        ).text.trim()
      const pieces = phrasePair(data.pcm)
      if (pieces) {
        const first = await decode(pieces[0], undefined)
        const second = await decode(pieces[1], undefined)
        const mixed =
          /[a-z]/i.test(first) !== /[a-z]/i.test(second) &&
          /[ء-ي]/u.test(first) !== /[ء-ي]/u.test(second)
        const text = [first.replace(/[.,،。]+$/u, ''), second].filter(Boolean).join(', ')
        self.postMessage({
          type: 'transcript',
          text,
          uncertain: mixed || uncertainSpeech(first) || uncertainSpeech(second),
        })
      } else {
        const text = await decode(data.pcm, language)
        self.postMessage({ type: 'transcript', text, uncertain: uncertainSpeech(text) })
      }
    }
  } catch {
    self.postMessage({ type: 'failure' })
  }
}
