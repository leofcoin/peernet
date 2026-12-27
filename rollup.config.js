import resolve from '@rollup/plugin-node-resolve'
import commonjs from '@rollup/plugin-commonjs'
import json from '@rollup/plugin-json'
import wasm from '@rollup/plugin-wasm'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { extname, relative, sep, join, dirname, resolve as resolvePath } from 'node:path'
import { existsSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { builtinModules } from 'node:module'
import esbuild from 'rollup-plugin-esbuild'

// Never silently produce a browser bundle with the old unscoped Swarm client.
// The opt-in local path is for cross-repository verification before publication.
const localSwarmDir = process.env.PEERNET_LOCAL_SWARM_DIR ? resolvePath(process.env.PEERNET_LOCAL_SWARM_DIR) : undefined
const {default: BuildSwarm} = await import(localSwarmDir ? pathToFileURL(join(localSwarmDir,'client.js')).href : '@netpeer/swarm/client')
if (BuildSwarm.discoveryProtocolVersion !== 3) throw new Error('Publish/install the app-ID Star-enabled Swarm release before building Peernet (or set PEERNET_LOCAL_SWARM_DIR for local verification)')
const localSwarmBrowser = localSwarmDir ? [{name:'local-swarm-browser-verification',resolveId(id) {
  if (id === '@netpeer/swarm/client' || id === '@netpeer/swarm/browser') return join(localSwarmDir,'browser/client.js')
  if (id === '@netpeer/swarm/namespace') return join(localSwarmDir,'namespace.js')
}}] : []
const browserCrypto = {name:'browser-wallet-crypto',resolveId(id) {
  if (id === 'crypto' || id === 'node:crypto') return fileURLToPath(new URL('./src/browser-crypto.ts',import.meta.url))
}}

// A supplied identity must not evaluate the default classical wallet module.
// Check the actual emitted static chunk closure, including bundled modules.
// Dynamic imports may still implement the explicitly classical path.
const assertNoEagerLegacyIdentity = () => ({
  name: 'assert-no-eager-legacy-identity',
  generateBundle(_output, bundle) {
    const roots=Object.values(bundle).filter(chunk=>chunk.type==='chunk'&&chunk.isEntry&&chunk.facadeModuleId?.endsWith('/src/peernet.ts'))
    if(roots.length!==1)this.error('Expected Peernet entry for static wallet isolation check')
    const forbidden=id=>/(?:^|\/)(?:@leofcoin\/(?:multi-wallet|generate-account|identity-utils)|multi-signature)(?:\/|$)/.test(id)||
      id.endsWith('/src/identity.ts')||id.endsWith('/src/identity.js')
    const seen=new Set()
    const visit=name=>{
      if(seen.has(name))return
      seen.add(name)
      const chunk=bundle[name]
      if(!chunk||chunk.type!=='chunk') {
        if(forbidden(name))this.error('Eager classical wallet import in Peernet: '+name)
        return
      }
      for(const module of Object.keys(chunk.modules))if(forbidden(module))this.error('Eager classical wallet module in Peernet: '+module)
      for(const dependency of chunk.imports)visit(dependency)
    }
    visit(roots[0].fileName)
  }
})

const toPosix = (value) => value.split(sep).join('/')
const nodeOnlyTransports = new Set(['@vandeurenglenn/wrtc', '@koush/wrtc', '@fails-components/webtransport', '@netpeer/swarm/pq-tls'])
const nodeBuiltins = new Set(builtinModules)

const walk = async (dir) => {
  const entries = await readdir(dir, { withFileTypes: true })
  const files = []

  for (const entry of entries) {
    const fullPath = `${dir}/${entry.name}`
    if (entry.isDirectory()) {
      files.push(...(await walk(fullPath)))
      continue
    }
    files.push(fullPath)
  }

  return files
}

const isHashedChunk = (runtimePath) => /-[A-Za-z0-9_-]{8,}\.js$/.test(runtimePath)

const isPromptImport = (id) =>
  id === './prompts/password.js' || id === './src/prompts/password.js' || id.endsWith('/src/prompts/password.js')

const typescriptExtensionResolver = {
  name: 'typescript-extension-resolver',
  resolveId(source, importer) {
    if (!importer || !source.startsWith('.') || !source.endsWith('.js')) return null

    const resolved = resolvePath(dirname(importer), source)
    if (existsSync(resolved)) return null

    const typescriptPath = `${resolved.slice(0, -'.js'.length)}.ts`
    return existsSync(typescriptPath) ? typescriptPath : null
  }
}

const runtimeFirstExports = ({ exportsDir = 'exports', declarationsDir = 'exports/types' } = {}) => ({
  name: 'runtime-first-exports',
  buildStart: () => {
    const tsc = fileURLToPath(new URL('./node_modules/typescript/bin/tsc', import.meta.url))
    execFileSync(process.execPath, [
      tsc,
      '--project', 'tsconfig.json',
      '--emitDeclarationOnly',
      '--noCheck',
      '--outDir', exportsDir,
      '--declarationDir', declarationsDir
    ], { stdio: 'inherit' })
  },
  writeBundle: async () => {
    const runtimeFiles = (await walk(exportsDir))
      .map((file) => toPosix(relative(exportsDir, file)))
      .filter((file) => extname(file) === '.js')
      .filter((file) => !file.startsWith('types/'))
      .filter((file) => !isHashedChunk(file))
      .sort((a, b) => a.localeCompare(b))

    const declarationFiles = (await walk(declarationsDir))
      .map((file) => toPosix(relative(declarationsDir, file)))
      .filter((file) => extname(file) === '.ts' && file.endsWith('.d.ts'))

    const declarationByRuntime = new Map(declarationFiles.map((file) => [file.slice(0, -'.d.ts'.length), file]))

    const declarationAliases = {
      'prompts/password': 'prompts/password/node',
      'browser/prompts/password': 'prompts/password/browser',
      'browser/peernet': 'peernet',
      'browser/identity': 'identity'
    }

    const packageExports = {
      '.': { import: './exports/peernet.js', types: './exports/types/peernet.d.ts' },
      './browser': { import: './exports/browser/peernet.js', types: './exports/types/peernet.d.ts' },
      './browser.js': { import: './exports/browser/peernet.js', types: './exports/types/peernet.d.ts' },
      './node': { import: './exports/prompts/password.js', types: './exports/types/prompts/password/node.d.ts' },
      './node.js': { import: './exports/prompts/password.js', types: './exports/types/prompts/password/node.d.ts' }
    }

    for (const runtimeFile of runtimeFiles) {
      const runtimeKey = runtimeFile.slice(0, -'.js'.length)
      const exportKey = `./${runtimeKey}`
      const exportJsKey = `./${runtimeKey}.js`
      const importPath = `./${exportsDir}/${runtimeFile}`
      const declarationKey = declarationAliases[runtimeKey] || runtimeKey
      const declarationPath = declarationByRuntime.get(declarationKey)
      const typesPath = declarationPath ? `./${declarationsDir}/${declarationPath}` : undefined

      packageExports[exportKey] = typesPath ? { import: importPath, types: typesPath } : { import: importPath }
      packageExports[exportJsKey] = typesPath ? { import: importPath, types: typesPath } : { import: importPath }
    }

    const packageJson = JSON.parse(await readFile('./package.json', 'utf8'))
    packageJson.exports = packageExports
    await writeFile('./package.json', `${JSON.stringify(packageJson, null, '  ')}\n`)
  }
})

// rimraf's glob expansion is opt-in; a literal "exports/**" left stale hashed
// bundles in subsequent npm packs. Only remove this known generated directory.
rmSync(fileURLToPath(new URL('./exports', import.meta.url)), { recursive: true, force: true })

export default [
  {
    input: ['./src/peernet.ts', './src/identity.ts', './src/app-kit.ts', './node_modules/@leofcoin/storage/exports/browser-store.js'],
    // Swarm loads these lazily only in Node. Never resolve native bindings
    // while producing browser bundles, even when their package browser map is
    // missing or broken. Browsers use their platform WebRTC/WebTransport APIs.
    external: id => nodeOnlyTransports.has(id) || (id !== 'crypto' && id !== 'node:crypto' && (nodeBuiltins.has(id) || id.startsWith('node:'))),
    output: {
      format: 'es',
      dir: 'exports/browser',
      chunkFileNames: (chunkInfo) =>
        chunkInfo.name === 'prompts/password' ? 'prompts/password.js' : '[name]-[hash].js',
      manualChunks: (id) => (id.endsWith('/src/prompts/password.js') ? 'prompts/password' : undefined)
    },
    plugins: [
      browserCrypto,
      ...localSwarmBrowser,
      typescriptExtensionResolver,
      json(),
      wasm(),
      resolve({
        browser: true,
        preferBuiltins: false,
        mainFields: ['browser', 'module', 'main']
      }),
      commonjs({
        mainFields: ['browser', 'module', 'main']
      }),

      esbuild({ target: 'esnext' }),
      assertNoEagerLegacyIdentity()
    ]
  },
  {
    input: ['./src/peernet.ts', './src/identity.ts', './src/app-kit.ts', './node_modules/@leofcoin/storage/exports/store.js'],
    output: {
      format: 'es',
      dir: 'exports',
      paths: (id) => (isPromptImport(id) ? './prompts/password.js' : id)
    },
    plugins: [
      typescriptExtensionResolver,
      esbuild({ target: 'esnext' }),
      assertNoEagerLegacyIdentity()
    ],
    external: (id) =>
      isPromptImport(id) || id === './prompts/password/browser.js' || id === './prompts/password/node.js' || id.startsWith('@netpeer/swarm/')
  },
  {
    input: ['./src/prompts/password/browser.js'],
    output: {
      format: 'es',
      file: 'exports/browser/prompts/password.js'
    }
  },
  {
    input: ['./src/prompts/password/node.js'],
    output: {
      format: 'es',
      file: 'exports/prompts/password.js'
    },
    plugins: [runtimeFirstExports()]
  }
]
