import { moduleE2eConfig } from '@shadestack/e2e/module-config'

// The admin, against SHADE's test instance with this module installed as a package (SHADE's e2e/module-config.ts), and
// the website module (decision 0012), whose redirects follow the shop when it is switched off.
export default moduleE2eConfig(new URL('..', import.meta.url), { plugins: [new URL('../../payments', import.meta.url), new URL('../../website', import.meta.url)] })
