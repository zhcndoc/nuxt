import { kv } from 'hub:kv'
import type { ModuleStats } from '#shared/types'
import { supportsNuxt3OrLater } from '#shared/utils/modules'

export default defineCachedEventHandler(async (event) => {
  const registry = await fetchModules(event)
  const modules = registry.filter(module =>
    module.type === 'official' && supportsNuxt3OrLater(module.compatibility.nuxt)
  )

  // Render the module carousel even when the external statistics cache is cold.
  return await Promise.all(modules.map(async (module) => ({
    ...module,
    stats: await kv.get<ModuleStats>(`module:stats:${module.name}`) ?? undefined
  })))
}, {
  name: 'home-official-modules',
  maxAge: 10 * 60
})
