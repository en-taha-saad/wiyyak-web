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

const publicPackFile = /^(?:(?:base|tiny)\/[\w./-]+\.(?:onnx|json)|ort-wasm(?:-simd)?\.wasm)$/i
const request = self.fetch.bind(self)
const retryFiles = new Set()
const failedFiles = new Set()
let recognizer

self.fetch = async (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input, root)
  const path = url.href.startsWith(root) ? url.href.slice(root.length) : ''
  if (!publicPackFile.test(path)) return request(input, options)
  // A different CDN cache key can recover a response that stalled or returned a partial body.
  url.searchParams.set('v', 'speech-retry-2')
  const target = retryFiles.has(path)
    ? input instanceof Request
      ? new Request(url, input)
      : url
    : input
  // A successful alternate download is a usable offline copy even when the usual URL failed.
  const savedRetry = async () => self.caches?.match(url.href).catch(() => undefined)
  try {
    const response = await request(target, options)
    if (response.status === 200) return response
    const saved = await savedRetry()
    if (saved) return saved
    failedFiles.add(path)
    return response
  } catch (error) {
    const saved = await savedRetry()
    if (saved) return saved
    failedFiles.add(path)
    throw error
  }
}

async function prepare(data) {
  const model = data.language === 'en' ? 'tiny' : 'base'
  retryFiles.clear()
  failedFiles.clear()
  for (const name of Array.isArray(data.retryFiles) ? data.retryFiles.slice(0, 12) : []) {
    if (typeof name === 'string' && publicPackFile.test(name)) retryFiles.add(name)
  }
  return pipeline('automatic-speech-recognition', model, {
    quantized: true,
    local_files_only: true,
    ...(data.reportProgress && {
      progress_callback: ({ status, file, loaded }) => {
        const path = model + '/' + file
        if (publicPackFile.test(path) && ['initiate', 'progress', 'done'].includes(status)) {
          self.postMessage({ type: 'progress', status, file: path, loaded })
        }
      },
    }),
  })
}
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'prepare') {
      recognizer ??= await prepare(data)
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
          split: true,
        })
      } else {
        const text = await decode(data.pcm, language)
        self.postMessage({ type: 'transcript', text, uncertain: uncertainSpeech(text) })
      }
    }
  } catch {
    self.postMessage({ type: 'failure', files: [...failedFiles] })
  }
}
