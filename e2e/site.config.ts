import { pluginSiteE2eConfig } from '@shadestack/e2e/plugin-config'

// SHADE's built site with this plugin installed and e2e/site-seed.ts's content (SHADE's e2e/plugin-config.ts).
export default pluginSiteE2eConfig(new URL('..', import.meta.url))
