import type { Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'
// The fonts of the interface, served by the site itself.
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import Shot from './Shot.vue'
import './style.css'

export default {
  extends: DefaultTheme,
  enhanceApp: ({ app }) => void app.component('Shot', Shot),
} satisfies Theme
