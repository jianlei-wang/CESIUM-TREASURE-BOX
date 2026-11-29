// reader.js -- load the WebAssembly OSGB reader and expose a small async API.
//
// The wasm binary is imported as a Vite asset and handed to the module through
// the `wasmBinary` option, so the module never has to resolve a sibling file
// path on its own.

import createGenericOSG from '../wasm/generic_osg_wasm.js'
import wasmUrl from '../wasm/generic_osg_wasm.wasm?url'

let factoryPromise = null

async function createFactory() {
  const response = await fetch(wasmUrl)
  if (!response.ok) throw new Error(`${response.status} ${response.statusText} for ${wasmUrl}`)
  const wasmBinary = await response.arrayBuffer()
  return createGenericOSG({ wasmBinary })
}

function loadFactory() {
  if (!factoryPromise) factoryPromise = createFactory()
  return factoryPromise
}

export class Reader {
  constructor(module) {
    this.module = module
  }

  static async create() {
    return new Reader(await loadFactory())
  }

  read(bytes) {
    return this.module.readOSG(bytes)
  }

  async readUrl(url) {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${response.status} ${response.statusText} for ${url}`)
    const buffer = await response.arrayBuffer()
    return this.read(new Uint8Array(buffer))
  }
}
